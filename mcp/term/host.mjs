#!/usr/bin/env node
/**
 * Dev mode's terminal host: the orchestrator's CLI and its Bob team, each in
 * a real terminal, drawn by the web app (xterm.js) instead of a separate
 * terminal app.
 *
 *   ┌───────────┬────────────────────────────────────────────┐
 *   │ Knowledge │ ★ Orchestrator — Claude Code / Codex / …    │
 *   │ tree      ├──────────┬──────────┬─────────────┬────────┤
 *   │ (page)    │ Explorer │ Verifier │ Implementer │Reviewer│
 *   └───────────┴──────────┴──────────┴─────────────┴────────┘
 *
 * A long-lived process of its own, so the terminals outlive a dev-server
 * restart and a page reload. It listens on a Unix socket only this user can
 * open (~/.orchestrator/term.sock):
 *
 *   GET  /health              { ok, version, pid, session }
 *   GET  /session             the open session, its panes, and how full the
 *                             orchestrator's context window is
 *   POST /session/open        { repo, cli, auth, appearance?, resume? } — auth
 *                             { kind: "login", model?, effort? } or
 *                             { kind: "ica", key, gateway, model?, effort? };
 *                             appearance the page's terminal colours (see
 *                             pane.mjs); resume the id of a dev-mode
 *                             conversation record (../devsessions.mjs): the
 *                             CLI reopens that Claude Code or Codex
 *                             conversation instead of starting a new one,
 *                             refused unless the record is in this repo and
 *                             CLI and the CLI still has the conversation
 *   POST /session/model       { model?, effort? } — restart the orchestrator's
 *                             CLI on another model and/or reasoning effort
 *                             (null: none), in the same conversation
 *   POST /session/close
 *   POST /team/run            { role, prompt, workspace, resume, readOutside }
 *                             — from the MCP server under the CLI; answers
 *                             when Bob does. readOutside: what the run may
 *                             read outside its workspace (../outside.mjs)
 *                             With accept: application/x-ndjson, a { status }
 *                             line as the run moves on and every 30 s, then
 *                             { result }
 *   POST /shutdown
 *   WS   /ws                  the page: screens out; typing, sizes and its
 *                             colours ({ t: "appearance", ... }) in
 *
 * The dev server proxies the page's WebSocket here after its own local-only
 * checks. An ICA key lives in this process's memory and the CLI's
 * environment; it is never written to disk. What is written is a record of
 * each conversation typed into (~/.orchestrator/sessions, devsessions.mjs).
 */
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { CLIS, SERVER_SCRIPT, claudeConversationExists, claudeTiers, codexThread, defaultModel, icaEfforts, invocation, ownModels, usableModels } from "./clis.mjs";
import { defaultLevel, modelLabel } from "./modelInfo.mjs";
import { providerOfCli } from "./shellTheme.mjs";
import { BobSlot, tabTitle } from "./bobslot.mjs";
import { createStream } from "./stream.mjs";
import { contextReader } from "./context.mjs";
import { C, Pane, setAppearance } from "./pane.mjs";
import { HACKER_HOME, SOCK, codeVersion, hostHealth } from "./client.mjs";
import { parseGrants } from "../outside.mjs";
import { NODE, NODE_ENV } from "../node.mjs";
import { SESSION_ID, claudeTranscript, createSession, loadSession, newSessionId, updateSession } from "../devsessions.mjs";

const VERSION = codeVersion();
const MAX_SLOTS = { explorer: 3, verifier: 2, implementer: 2, reviewer: 2 };
const MAX_PARALLEL = Math.max(1, Number(process.env.BOB_MAX_PARALLEL) || 3);
const ROLES = ["explorer", "verifier", "implementer", "reviewer"];
const log = (...a) => console.log(new Date().toISOString(), ...a);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/* ----------------------------------------------------------------- clients */

// Batched output and snapshots for the pages (stream.mjs).
const { clients, broadcast, emit, snapshotFor, reset: resetStream } = createStream();

// The output of a session's panes. Panes of a session that has ended (still
// dying, or late with a last word) share their ids with the next session's, so
// what they write must not reach the pages as the new panes' output.
const emitFor = (owner) => (id, data) => {
  if (session === owner) emit(id, data);
};

/* ------------------------------------------------------------------ models */

// Which models a key can use with a CLI. Finding out takes a request per
// model, and the answer holds for a while. Keyed by a hash: the key itself
// stays in memory only.
const checks = new Map();
async function checkModels(cli, gateway, key) {
  const id = createHash("sha256").update(`${cli}\n${gateway}\n${key}`).digest("hex");
  const hit = checks.get(id);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.result;
  const result = await usableModels(cli, gateway, key);
  checks.set(id, { at: Date.now(), result });
  return result;
}

/* ----------------------------------------------------------------- session */

// { repo, cli, auth, opened, panes: Map, slots: { role: BobSlot[] }, orchestrator,
//   chat: the orchestrator's conversation { id?, since, resume, typed }, switching,
//   record: its history record { id, written, bumped, conversation } — the file
//     is written at the first Enter typed into the CLI (typedInto),
//   readContext: that conversation's context reader, context: its last reading }
let session = null;

const publicAuth = (auth) =>
  auth?.kind === "ica"
    ? { kind: "ica", gateway: auth.gateway, model: auth.model ?? null, effort: auth.effort ?? null }
    : { kind: "login", model: auth?.model ?? null, effort: auth?.effort ?? null };

/**
 * One model's reasoning-effort levels, and its default level where the CLI has
 * one. ICA: by name. Own account: from `catalog` (see ownModels), the one the
 * session holds unless a fresher one is given.
 */
const modelEntry = (cli, auth, model, catalog = auth.catalog) =>
  auth.kind === "ica" ? { efforts: icaEfforts(cli, model) } : (catalog.find((m) => m.id === model) ?? { efforts: [] });

/**
 * The effort a model runs on: the one asked for if it takes it, else its
 * default level (see defaultLevel). Null for a model with no levels.
 */
const effortFor = (entry, asked) => (asked && entry.efforts.includes(asked) ? asked : defaultLevel(entry.efforts, entry.defaultEffort));

function sessionInfo() {
  if (!session) return { open: false };
  return {
    open: true,
    repo: session.repo,
    cli: session.cli,
    cliName: CLIS[session.cli].name,
    auth: publicAuth(session.auth),
    // The models to pick from: with ICA the ones this key can use with the CLI,
    // and the ones it can't; with its own account the CLI's list. Each has a name.
    models: session.auth.choices ?? [],
    refused: session.auth.refused ?? [],
    labels: Object.fromEntries((session.auth.choices ?? []).map((id) => [id, session.auth.catalog?.find((m) => m.id === id)?.label ?? modelLabel(id)])),
    // The effort levels each of those models takes.
    efforts: Object.fromEntries((session.auth.choices ?? []).map((m) => [m, modelEntry(session.cli, session.auth, m).efforts])),
    switching: Boolean(session.switching),
    opened: session.opened,
    // How full the orchestrator's context window is, as its CLI counts it: { used, window, model }.
    context: session.context ?? null,
    // The id of this conversation's history record; its file exists once something was typed.
    record: session.record?.id ?? null,
    // The orchestrator's pane, while its CLI waits for the page's first size.
    panes: [...session.panes.values()].map((p) => ({ ...p.info(), busy: working(session.slotOf.get(p.id)), starting: p === session.orchestrator && Boolean(session.starting) })),
  };
}

const announce = () => broadcast({ t: "session", session: sessionInfo() });

// The CLI's MCP server copy learns which history record it serves, so a change
// it makes can say where it came from. NODE_ENV: the CLI's own pane drops the
// desktop app's run-as-Node flag, so the server's entry carries it.
function mcpServer() {
  const env = { ORCHESTRATOR_REPO: session.repo, ORCHESTRATOR_TEAM: SOCK, ORCHESTRATOR_SESSION: session.record.id, ...NODE_ENV };
  if (process.env.ORCHESTRATOR_HOME) env.ORCHESTRATOR_HOME = process.env.ORCHESTRATOR_HOME;
  return { command: NODE, args: [SERVER_SCRIPT], env };
}

/* ------------------------------------------------- conversation history record */

const RECORD_BUMP_MS = 30_000;

/** Merges into the conversation's record. A disk problem is logged, never raised into the terminal. */
function saveRecord(s, patch) {
  try {
    updateSession(s.record.id, { auth: publicAuth(s.auth), ...patch });
  } catch (e) {
    log(`conversation record not saved: ${e.message}`);
  }
}

/** Enter was typed into the live CLI: the first one writes the record, later ones bump `updated` at most every 30 s. */
function typedInto(s) {
  const rec = s.record;
  if (!rec) return;
  if (!rec.written) {
    try {
      createSession({ id: rec.id, repo: s.repo, cli: s.cli, cliName: CLIS[s.cli].name, auth: publicAuth(s.auth), conversation: rec.conversation });
      rec.written = true;
      rec.bumped = Date.now();
    } catch (e) {
      log(`conversation record not written: ${e.message}`);
    }
  } else if (Date.now() - rec.bumped >= RECORD_BUMP_MS) {
    bumpRecord(s);
  }
}

/** The conversation was used just now (and its model and effort are as they are now). */
function bumpRecord(s) {
  if (!s.record?.written) return;
  s.record.bumped = Date.now();
  saveRecord(s, { updated: s.record.bumped });
}

/** Codex's thread and OpenCode's session are known only once the CLI has made them; the context reader finds them. */
function learnConversation(s) {
  const rec = s.record;
  const id = s.readContext?.conversation?.();
  if (!rec || !id || id === rec.conversation) return;
  rec.conversation = id;
  if (rec.written) saveRecord(s, { conversation: id });
}

/**
 * The conversation record a first start would reopen, or why it can't. The
 * folder is compared by real path; the id reaches an argument, so it must look
 * like an id.
 */
function storedConversation(resume, repo, cli) {
  if (typeof resume !== "string" || !SESSION_ID.test(resume)) throw new Error("That isn't a conversation id.");
  const rec = loadSession(resume);
  if (!rec) throw new Error("That conversation is no longer in the history.");
  const real = (p) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  if (real(rec.repo) !== real(repo)) throw new Error(`This conversation was in ${rec.repo}. Switch to that repo first.`);
  if (rec.cli !== cli) throw new Error(`That conversation was in ${CLIS[rec.cli]?.name ?? rec.cli}. Open that CLI to resume it.`);
  if (rec.cli === "opencode") throw new Error("OpenCode conversations can't be resumed yet.");
  if (rec.cli === "claude" && !claudeTranscript(rec.conversation)) throw new Error("Claude Code no longer has that conversation.");
  if (rec.cli === "codex" && !/^[A-Za-z0-9][\w.-]{0,99}$/.test(String(rec.conversation ?? ""))) throw new Error("That Codex conversation has no thread to resume.");
  return rec;
}

/**
 * The conversation the CLI starts in: a new one, the one a stored record
 * points at, or — when only the model changes — the one it was in.
 */
async function nextChat(resume, stored = null) {
  const prev = session.chat;
  const since = Date.now();
  if (session.cli === "claude") {
    const id = stored?.conversation ?? (resume && prev?.id ? prev.id : randomUUID());
    return { id, since, resume: Boolean(stored) || (resume && claudeConversationExists(id)) };
  }
  if (session.cli === "codex") {
    if (stored) return { id: stored.conversation, since, resume: true };
    const provider = session.auth.kind === "ica" ? "ica" : "openai";
    const id = resume && prev ? ((await codexThread(session.repo, prev.since, provider)) ?? (prev.resume ? prev.id : null)) : null;
    return { id, since, resume: Boolean(id) };
  }
  // OpenCode continues the latest conversation in this folder: only worth it
  // once there is one of ours.
  return { since, resume: Boolean(resume && prev && (prev.typed || prev.resume)) };
}

// The CLI starts at the size a page reports for the orchestrator's pane. A page
// reports it once it has mounted the pane, which it does on hearing of the
// session, so the pane is announced before the CLI starts. The wait ends after
// SIZE_WAIT_MS when no page answers; the CLI then starts at the size kept last.
const SIZE_WAIT_MS = 1500;
let sizeWait = null; // ends the wait for the orchestrator's first size
let orchestratorSize = null; // the last size a page reported for the orchestrator's pane

/** Waits for a pane's first size from a page, or for SIZE_WAIT_MS. */
function awaitFirstSize(pane) {
  if (pane.sized) return Promise.resolve();
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      sizeWait = null;
      done();
    };
    const timer = setTimeout(finish, SIZE_WAIT_MS);
    sizeWait = finish;
  });
}

/** A page reported a size for a pane: the pane takes it, and the orchestrator's is kept for its next session. */
function sized(pane, cols, rows) {
  // A malformed frame must not reach the pane, nor the size kept for later sessions.
  if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
  pane.resize(cols, rows);
  pane.sized = true;
  if (pane !== session?.orchestrator) return;
  orchestratorSize = { cols: pane.cols, rows: pane.rows };
  sizeWait?.();
}

async function startOrchestrator({ resume = false, first = false, stored = null } = {}) {
  const s = session;
  const pane = session.orchestrator;
  const cli = CLIS[session.cli];
  const { kind, model, effort } = session.auth;
  const via = [kind === "ica" ? "ICA" : "your own sign-in", model, effort && `${effort} effort`].filter(Boolean).join(" · ");
  pane.print(
    `\n${C.hi} ★ ORCHESTRATOR · TEAM LEAD · ${cli.name} ${C.reset}  ${C.dim}${via}${C.reset}\n` +
      `  ${C.dim}Plans the work and hands it to the Bob team below, in ${session.repo}. It has no file or shell tools of its own:\n` +
      `  explorers read the code, the implementer changes it, the reviewer checks it. Ask here; type into any pane to steer an agent.${C.reset}\n\n`,
  );
  const chat = await nextChat(resume, stored);
  // Another session may be open by now (it only awaited a Codex lookup): this start isn't its.
  if (session !== s) return;
  session.chat = chat;
  // A stored conversation brings its record, a model switch keeps its own, and any other start is a new conversation with a new one.
  if (stored) {
    session.record = { id: stored.id, written: true, bumped: Date.now(), conversation: stored.conversation };
    saveRecord(session, { updated: session.record.bumped });
  } else if (!(resume && session.record)) {
    session.record = { id: newSessionId(), written: false, bumped: 0, conversation: session.cli === "claude" ? chat.id : null };
  }
  // A new conversation starts with an empty context; a model switch carries it over.
  if (!chat.resume) {
    session.readContext?.drop();
    session.context = null;
  }
  session.readContext = contextReader({ cli: session.cli, repo: session.repo, chat, auth: session.auth, dir: join(HACKER_HOME, "cli") });
  let run;
  try {
    run = invocation({ cli: session.cli, repo: session.repo, auth: session.auth, server: mcpServer(), dir: join(HACKER_HOME, "cli"), chat });
  } catch (e) {
    pane.print(`${C.red}${e.message}${C.reset}\n`);
    return;
  }
  // The page hears of the pane now, mounts it and reports its size; a first start waits for that.
  s.starting = first;
  pane.starting = first;
  announce();
  if (first) {
    await awaitFirstSize(pane);
    s.starting = false;
    pane.starting = false;
    if (session !== s) return;
  }
  // The colours the CLI will be told, from the CLI and model it starts on now (a model switch included), not the ones of an earlier start.
  pane.shell = providerOfCli(session.cli, session.auth.model);
  try {
    pane.spawn(run.bin, run.args, { cwd: session.repo, env: run.env, cli: session.cli });
  } catch (e) {
    pane.print(`${C.red}${cli.name} didn't start (${e.message}). Install it with: ${cli.install}${C.reset}\n`);
  }
  announce();
}

function addSlot(role) {
  const taken = new Set(session.slots[role].map((s) => s.slot));
  let n = 1;
  while (taken.has(n)) n++;
  const id = `${role}-${n}`;
  const pane = new Pane({ id, title: tabTitle(role, n), kind: "bob", role, slot: n, emit: emitFor(session) });
  const slot = new BobSlot({
    pane,
    role,
    slot: n,
    repo: session.repo,
    claimed: () => new Set(allSlots().filter((s) => s !== slot && s.taskId).map((s) => s.taskId)),
  });
  pane.onExit = () => announce();
  session.panes.set(id, pane);
  session.slotOf.set(id, slot);
  session.slots[role].push(slot);
  return slot;
}

const allSlots = () => (session ? Object.values(session.slots).flat() : []);
/**
 * A tab is working from the moment a run claims it until the run is over.
 * `busy` alone starts a beat later, inside the run, with no session update of
 * its own: the page, told at the claim, showed a run that reused an open Bob
 * as idle throughout.
 */
function working(slot) {
  return Boolean(slot && (slot.busy || slot.reserved));
}

/** The page's terminal colours changed: programs that subscribed hear of it. */
function appearanceFrom(page) {
  if (!setAppearance(page)) return;
  for (const pane of session?.panes.values() ?? []) pane.schemeChanged();
}

async function openSession({ repo, cli, auth, appearance, resume }) {
  // The last session's CLIs may still be ending; a new one beside them would share their config files and pane ids.
  if (closing) throw new Error("Dev mode is still turning off. Try again in a moment.");
  if (session) throw new Error("Dev mode is already open. Turn it off first.");
  // Before anything starts: the programs ask for the background as they do.
  if (appearance) appearanceFrom(appearance);
  if (!CLIS[cli]) throw new Error(`No CLI called ${cli}.`);
  const kind = auth?.kind === "ica" ? "ica" : "login";
  if (!CLIS[cli].auth.includes(kind)) throw new Error(`${CLIS[cli].name} can't sign in with ${kind === "ica" ? "an ICA key" : "its own login"} here.`);
  if (!repo || !existsSync(repo) || !statSync(repo).isDirectory()) throw new Error(`No folder at ${repo}.`);
  // Before the key is checked or anything starts: a conversation that can't be reopened is refused outright.
  const stored = resume === undefined || resume === null ? null : storedConversation(resume, repo, cli);

  const a = { kind };
  if (kind === "ica") {
    if (!auth.key) throw new Error(`Add your ICA ${CLIS[cli].agentKey} key first.`);
    a.key = String(auth.key);
    a.gateway = String(auth.gateway ?? "");
    // Checks the key now, and which models it can use with this CLI, rather
    // than leaving the CLI to fail in its pane.
    const { models, refused } = await checkModels(cli, a.gateway, a.key);
    a.choices = models;
    a.refused = refused;
    // The exact id first; else the usable model that differs only by a vendor prefix
    // (the chat's catalog and this list can spell the same model either way).
    const want = auth.model ? String(auth.model) : "";
    const bare = (id) => id.slice(id.lastIndexOf("/") + 1);
    a.model = models.includes(want) ? want : ((want && models.find((m) => bare(m) === bare(want))) || defaultModel(cli, models));
    if (cli === "claude") a.tiers = claudeTiers(models);
  } else {
    // The CLI's own list; no model asked for starts on the first.
    const catalog = ownModels(cli);
    if (!catalog.length) {
      throw new Error(`${CLIS[cli].name}'s models cache couldn't be read, so there are no models to start it on. Run ${CLIS[cli].name} once and sign in, then try again.`);
    }
    const model = auth?.model ? String(auth.model) : catalog[0].id;
    if (!catalog.some((m) => m.id === model)) throw new Error(`${model} isn't one of the models ${CLIS[cli].name} offers with its own account.`);
    a.catalog = catalog;
    a.choices = catalog.map((m) => m.id);
    a.model = model;
  }
  // An effort the model doesn't take, or none, becomes the model's default level; a model with no levels runs on none.
  a.effort = effortFor(modelEntry(cli, a, a.model), auth?.effort ? String(auth.effort) : null);

  session = { repo, cli, auth: a, opened: Date.now(), panes: new Map(), slots: {}, slotOf: new Map() };
  const opened = session;
  session.orchestrator = new Pane({ id: "orchestrator", title: `★ Orchestrator · ${CLIS[cli].name}`, kind: "orchestrator", ...orchestratorSize, emit: emitFor(opened) });
  session.panes.set("orchestrator", session.orchestrator);
  // When the CLI exits, Enter in its pane starts it again, as a new conversation.
  session.orchestrator.onExit = (code) => {
    // Only this session's own end: a CLI of a closed session ending late must not write into the next one's pane.
    if (session === opened) {
      if (!opened.switching) {
        opened.orchestrator.print(`\n${C.dim}${CLIS[cli].name} exited (${code}). Press Enter to start it again.${C.reset}\n`);
      }
      learnConversation(opened);
      bumpRecord(opened);
    }
    announce();
  };
  session.orchestrator.onInput = (data) => {
    if (session.switching || session.starting) return false;
    if (session.orchestrator.alive) {
      if (/\r/.test(data)) {
        if (session.chat) session.chat.typed = true;
        typedInto(session);
      }
      return true;
    }
    if (/\r/.test(data)) void startOrchestrator();
    return false;
  };
  for (const role of ROLES) {
    session.slots[role] = [];
    addSlot(role).greet();
  }
  await startOrchestrator({ first: true, stored });
  log(`session opened: ${cli} (${kind}) in ${repo}${stored ? `, resuming ${stored.id}` : ""}`);
  return sessionInfo();
}

/**
 * Another model and/or effort for the orchestrator: its CLI restarts on them,
 * in the same conversation. `model` absent keeps the model; `effort` absent
 * keeps the effort where the model takes it, else the model's default level.
 * A null or empty `effort` asks for the default level too: a model with levels
 * always runs on one.
 */
async function switchModel({ model: asked, effort: askedEffort } = {}) {
  if (!session) throw new Error("Dev mode is off.");
  const name = CLIS[session.cli].name;
  const a = session.auth;
  const ica = a.kind === "ica";
  const sameModel = asked == null || asked === "";
  // With its own account and a model asked for, the list is read again: Codex's may have
  // changed since the start. Without one, the model stays and the session's list serves.
  const catalog = ica ? null : sameModel ? a.catalog : ownModels(session.cli);
  const choices = ica ? a.choices : catalog.map((m) => m.id);
  const model = sameModel ? a.model : String(asked);
  if (!sameModel && !choices.includes(model)) {
    throw new Error(ica ? `${model} isn't one of the models this key can use with ${name}.` : `${model} isn't one of the models ${name} offers with its own account.`);
  }
  const entry = modelEntry(session.cli, a, model, catalog);
  let effort;
  if (askedEffort === undefined) {
    // Kept if the model takes it; else the model's default level.
    effort = effortFor(entry, a.effort);
  } else if (askedEffort === null || askedEffort === "") {
    effort = effortFor(entry, null);
  } else {
    effort = String(askedEffort);
    if (!entry.efforts.includes(effort)) throw new Error(`${effort} isn't an effort level ${model} takes with ${name}.`);
  }
  if (model === a.model && effort === (a.effort ?? null)) return sessionInfo();
  if (session.switching) throw new Error("Already switching models.");
  // Restarting the CLI ends its tool calls, and with them the Bob runs.
  if (allSlots().some(working)) throw new Error("The team is working. Switch models when it's done, or its runs would stop.");
  const s = session;
  s.switching = true;
  announce();
  try {
    await s.orchestrator.stop();
    if (session !== s) return sessionInfo();
    s.auth.model = model;
    s.auth.effort = effort;
    if (catalog) {
      s.auth.catalog = catalog;
      s.auth.choices = choices;
    }
    bumpRecord(s);
    const to = `${model}${effort ? `, ${effort} effort` : ""}`;
    s.orchestrator.print(`\n${C.dim}Switching ${name} to ${to}…${C.reset}\n`);
    await startOrchestrator({ resume: true });
    log(`model switched to ${to}`);
  } finally {
    s.switching = false;
    announce();
  }
  return sessionInfo();
}

// The close under way. Until it is done the old CLIs may still be running, so no session opens (see openSession).
let closing = null;

function closeSession() {
  if (closing) return closing; // a second close waits for the first
  if (!session) return Promise.resolve({ open: false });
  return (closing = endSession().finally(() => {
    closing = null;
  }));
}

async function endSession() {
  const s = session;
  session = null;
  // What the old panes still say, or had yet to send a page, is nobody's now: ids are reused by the next session.
  resetStream();
  sizeWait?.(); // a start still waiting for its size stops waiting
  for (const pane of s.panes.values()) pane.kill("SIGTERM");
  await pause(1500);
  for (const pane of s.panes.values()) pane.kill("SIGKILL");
  // The conversation's record gets its last bump, and one more look (not held back by the reader's pause) for the id a Codex or OpenCode conversation has by now.
  if (s.record?.written) {
    await s.readContext?.find?.().catch(() => null);
    learnConversation(s);
    bumpRecord(s);
  }
  s.readContext?.drop();
  log("session closed");
  announce();
  return { open: false };
}

/* ----------------------------------------------------------------- context */

// The orchestrator's context window, read again every 2 s while a page is
// watching (context.mjs only re-parses a file that changed). The page hears
// of a new reading with the session.
let readingContext = false;
async function checkContext() {
  const s = session;
  if (readingContext || !s?.readContext || s.switching || !clients.size) return;
  readingContext = true;
  try {
    const next = await s.readContext.read().catch(() => null);
    if (session === s) learnConversation(s);
    if (session !== s || !next || JSON.stringify(next) === JSON.stringify(s.context)) return;
    s.context = next;
    announce();
  } finally {
    readingContext = false;
  }
}
setInterval(checkContext, 2000).unref();

/* --------------------------------------------------------------- team runs */

// The cap on Bob runs at once. A freed slot passes straight to the next run in
// line; one cancelled while it waits leaves the line, so it can't take a slot
// handed to it and drop it (which stranded the runs behind it).
let running = 0;
const waiting = [];
const abortError = () => Object.assign(new Error("Cancelled"), { name: "AbortError" });
function acquire(signal, report) {
  if (running < MAX_PARALLEL) {
    running++;
    return Promise.resolve();
  }
  return new Promise((done, fail) => {
    const entry = { go: done, report };
    waiting.push(entry);
    queueMoved();
    signal.addEventListener(
      "abort",
      () => {
        const i = waiting.indexOf(entry);
        if (i < 0) return; // already given a slot
        waiting.splice(i, 1);
        queueMoved();
        fail(abortError());
      },
      { once: true },
    );
  });
}
function release() {
  const next = waiting.shift();
  if (next) next.go();
  else running--;
  queueMoved();
}
/** Tells each queued run where it stands. */
function queueMoved() {
  waiting.forEach((w, i) => w.report(`Waiting for a free Bob slot: ${MAX_PARALLEL} runs at once, all busy${i ? `, ${i} queued ahead` : ""}`));
}

/**
 * A tab for this run: the one holding the agent being resumed; else one whose
 * Bob is open in the right folder and not yet asked anything; else one holding
 * no agent; else a new tab, up to the role's limit; and only then the tab idle
 * longest, whose agent goes. Taking a new tab before an occupied one keeps an
 * agent where it is for a later round: a reviewer's round 2, or an explorer's
 * follow-up, then types into its open session rather than starting Bob again.
 */
async function claim(role, { workspace, resume }, signal, report) {
  let told = false;
  for (;;) {
    if (!session) throw Object.assign(new Error("Dev mode was turned off."), { gone: true });
    if (signal.aborted) throw abortError();
    const slots = session.slots[role];
    const free = slots.filter((s) => !s.busy && !s.reserved);
    let pick =
      (resume && free.find((s) => s.taskId === resume)) ||
      free.find((s) => s.workspace === workspace && !s.taskId) ||
      free.find((s) => !s.taskId);
    if (!pick && slots.length < MAX_SLOTS[role]) {
      addSlot(role);
      announce();
      continue;
    }
    pick ||= free.sort((a, b) => a.lastUsed - b.lastUsed)[0];
    if (pick) {
      pick.reserved = true;
      return pick;
    }
    if (!told) report(`All ${slots.length} ${role} tabs are busy; waiting for one`);
    told = true;
    await pause(500);
  }
}

/** One role's run in its tab. Never throws: a failure is { ok: false, error, … }. */
async function teamRun({ role, prompt, workspace, resume, readOutside }, signal, report = () => {}) {
  if (!session) return { ok: false, gone: true, error: "Dev mode is off." };
  if (!session.slots[role]) return { ok: false, error: `No ${role} role.` };
  let slot;
  let held = false;
  try {
    await acquire(signal, report);
    held = true;
    slot = await claim(role, { workspace, resume }, signal, report);
    announce();
    const res = await slot.run(
      { prompt: String(prompt), workspace: String(workspace), resume: resume || undefined, readOutside: parseGrants(readOutside) },
      signal,
      report,
    );
    return { ok: true, ...res };
  } catch (e) {
    return {
      ok: false,
      error: e.message,
      gone: Boolean(e.gone),
      cancelled: e.name === "AbortError",
      taskId: e.taskId ?? null,
      turnLimit: Boolean(e.turnLimit),
    };
  } finally {
    if (slot) slot.reserved = false;
    if (held) release();
    announce();
  }
}

/**
 * /team/run for a caller that reads a stream (accept: application/x-ndjson):
 * a { status } line whenever the run moves on and every 30 s besides, then
 * one { result } line. The MCP server passes the lines on as progress, so a
 * long run is never taken for a hung one, and the user sees where it stands.
 */
async function streamTeamRun(body, signal, res) {
  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
  const line = (o) => {
    if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(o)}\n`);
  };
  let last = "Queued";
  const report = (status) => {
    if (status === last) return;
    last = status;
    line({ status });
  };
  const beat = setInterval(() => line({ status: last, beat: true }), 30_000);
  try {
    line({ status: last });
    line({ result: await teamRun(body, signal, report) });
  } finally {
    clearInterval(beat);
    res.end();
  }
}

/* ------------------------------------------------------------------ server */

function readBody(req) {
  return new Promise((done, fail) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 2_000_000) req.destroy();
    });
    req.on("end", () => {
      try {
        done(raw ? JSON.parse(raw) : {});
      } catch {
        fail(new Error("Bad JSON."));
      }
    });
    req.on("error", fail);
  });
}

const server = http.createServer(async (req, res) => {
  const reply = (status, body) => {
    if (res.writableEnded || res.headersSent) return;
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const ctl = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) ctl.abort();
  });
  try {
    const url = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && url === "/health") return reply(200, { ok: true, version: VERSION, pid: process.pid, session: Boolean(session) });
    if (req.method === "GET" && url === "/session") return reply(200, sessionInfo());
    if (req.method !== "POST") return reply(404, { error: "Not found." });
    const body = await readBody(req);
    if (url === "/session/open") return reply(200, await openSession(body));
    if (url === "/session/close") return reply(200, await closeSession());
    if (url === "/session/model") return reply(200, await switchModel(body));
    if (url === "/team/run") {
      if (/application\/x-ndjson/.test(req.headers.accept ?? "")) return await streamTeamRun(body, ctl.signal, res);
      return reply(200, await teamRun(body, ctl.signal));
    }
    if (url === "/shutdown") {
      reply(200, { ok: true });
      await closeSession();
      return shutdown();
    }
    reply(404, { error: "Not found." });
  } catch (e) {
    reply(400, { error: e.message });
  }
});
server.requestTimeout = 0;
server.timeout = 0;

const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
server.on("upgrade", (req, socket, head) => {
  if ((req.url ?? "").split("?")[0] !== "/ws") return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    clients.add(ws);
    ws.holds = new Map(); // pane id -> { pane, out }: output held until that pane's snapshot has gone
    ws.send(JSON.stringify({ t: "session", session: sessionInfo() }));
    for (const pane of session?.panes.values() ?? []) snapshotFor(ws, pane);
    ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      const pane = session?.panes.get(msg.id);
      if (msg.t === "in" && pane) pane.input(String(msg.d));
      else if (msg.t === "size" && pane) sized(pane, Number(msg.cols), Number(msg.rows));
      else if (msg.t === "snap" && pane) snapshotFor(ws, pane);
      else if (msg.t === "appearance") appearanceFrom(msg);
    });
    ws.on("close", () => clients.delete(ws));
    ws.on("error", () => clients.delete(ws));
  });
});

// The socket file this host bound, so it never removes another host's.
let boundSocket = null;

function shutdown() {
  log("host exiting");
  try {
    if (boundSocket && statSync(SOCK).ino === boundSocket) rmSync(SOCK, { force: true });
  } catch {
    // already gone
  }
  process.exit(0);
}

// Nothing open and nobody watching for ten minutes: step aside.
let lastActive = Date.now();
setInterval(() => {
  if (session || clients.size) lastActive = Date.now();
  else if (Date.now() - lastActive > 10 * 60_000) shutdown();
}, 30_000).unref();

process.on("SIGTERM", async () => {
  await closeSession();
  shutdown();
});
process.on("uncaughtException", (e) => log("uncaught:", e.stack ?? e.message));

/**
 * Takes the socket only if no live host holds it: binding fails while the file
 * exists, and a file nobody answers on is a crashed host's, so it goes.
 */
function listen(retried = false) {
  const onError = async (e) => {
    if (e.code !== "EADDRINUSE" || retried) {
      log(`can't listen on ${SOCK}: ${e.message}`);
      process.exit(1);
    }
    if (await hostHealth()) {
      log(`another terminal host already answers on ${SOCK}; this one (pid ${process.pid}) exits`);
      process.exit(0);
    }
    rmSync(SOCK, { force: true });
    listen(true);
  };
  server.once("error", onError);
  server.listen(SOCK, () => {
    server.off("error", onError);
    chmodSync(SOCK, 0o600);
    boundSocket = statSync(SOCK).ino;
    log(`terminal host ${VERSION} listening on ${SOCK} (pid ${process.pid})`);
  });
}

mkdirSync(HACKER_HOME, { recursive: true });
listen();
