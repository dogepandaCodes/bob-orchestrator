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
 *   GET  /health              { ok, version, pid, session, key } — key: a
 *                             fingerprint of the BOB_API_KEY this host holds
 *                             (never the key), "" when unset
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
 *   POST /session/model       { model?, effort? } — the orchestrator's CLI on
 *                             another model and/or reasoning effort (null:
 *                             none), in the same conversation: Claude Code
 *                             switches in the running session with its own
 *                             /model and /effort, Codex and OpenCode restart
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
import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { CLIS, SERVER_SCRIPT, claudeConversationExists, claudeTiers, codexThread, detectOpencode, icaEfforts, invocation, ownModels, pickModel, scanModels } from "./clis.mjs";
import { CLEAR_INPUT, completeLines, distinctErrors, isReplying, modelForName, scanDue, switchSteps, typedChange } from "./claudeSwitch.mjs";
import { advanceConfigState, baselineConfig, codexConfigFile, decideRolloutTail, isTypedGated, latestRolloutSettings } from "./codexSwitch.mjs";
import { defaultLevel, displayLabel, modelLabel } from "./modelInfo.mjs";
import { providerOfCli } from "./shellTheme.mjs";
import { BobSlot, tabTitle } from "./bobslot.mjs";
import { createStream } from "./stream.mjs";
import { contextReader } from "./context.mjs";
import { C, Pane, setAppearance } from "./pane.mjs";
import { HACKER_HOME, SOCK, codeVersion, hostHealth, keyPrint } from "./client.mjs";
import { parseGrants } from "../outside.mjs";
import { NODE, NODE_ENV } from "../node.mjs";
import { SESSION_ID, claudeExpectedTranscript, claudeTranscript, createSession, loadSession, newSessionId, updateSession } from "../devsessions.mjs";

const VERSION = codeVersion();
const KEY = keyPrint(process.env.BOB_API_KEY);
const MAX_SLOTS = { explorer: 3, verifier: 2, implementer: 2, reviewer: 2 };
const MAX_PARALLEL = Math.max(1, Number(process.env.BOB_MAX_PARALLEL) || 3);
// How long Claude Code has to confirm one of its /model or /effort commands; the bridge gives the whole switch 30 s.
const CLAUDE_COMMAND_MS = 5000;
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

/* ----------------------------------------------------------------- session */

// { repo, cli, auth, opened, panes: Map, slots: { role: BobSlot[] }, orchestrator,
//   chat: the orchestrator's conversation { id?, since, resume, typed }, switching,
//   lastInputAt: when the user last typed into the orchestrator pane (for gating Codex config.toml picks),
//   typedSwitch: state for following /model and /effort typed into the pane (see checkTyped):
//     Claude: { id, file, offset, seen, scanned }
//     Codex:  { configFile, configSize, configMtime, lastSeen, sinceMs, lastAppliedAt, file, offset, seen }
//     (a new one is made at every start and after the host's own switch),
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
    labels: Object.fromEntries((session.auth.choices ?? []).map((id) => [id, displayLabel(id, session.auth.catalog)])),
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
  if (!s || s.launching) return false;
  s.launching = true;
  try {
    const pane = session.orchestrator;
    const cli = CLIS[session.cli];
    const { kind, model, effort } = session.auth;
    const via = [kind === "ica" ? "ICA" : "your own sign-in", model, effort && `${effort} effort`].filter(Boolean).join(" · ");
    if (!resume) {
      pane.print(
        `\n${C.hi} ★ ORCHESTRATOR · TEAM LEAD · ${cli.name} ${C.reset}  ${C.dim}${via}${C.reset}\n` +
          `  ${C.dim}Plans the work and hands it to the Bob team below, in ${session.repo}. Explorers read the code, the implementer\n` +
          `  changes it, the reviewer checks it; its own shell runs setup commands, such as tools and GitHub access, without asking.\n` +
          `  Ask here; type into any pane to steer an agent.${C.reset}\n\n`,
      );
    }
    const flags = session.cli === "opencode" ? await detectOpencode(CLIS.opencode.bin) : null;
    const chat = await nextChat(resume, stored);
    // Another session may be open by now (it only awaited a Codex lookup or OpenCode help): this start isn't its.
    if (session !== s) return false;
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
      run = invocation({ cli: session.cli, repo: session.repo, auth: session.auth, server: mcpServer(), dir: join(HACKER_HOME, "cli"), chat, flags });
    } catch (e) {
      pane.print(`${C.red}${e.message}${C.reset}\n`);
      return false;
    }
    // The page hears of the pane now, mounts it and reports its size; a first start waits for that.
    s.starting = first;
    pane.starting = first;
    announce();
    if (first) {
      await awaitFirstSize(pane);
      s.starting = false;
      pane.starting = false;
      if (session !== s) return false;
    }
    // The colours the CLI will be told, from the CLI and model it starts on now (a model switch included), not the ones of an earlier start.
    pane.shell = providerOfCli(session.cli, session.auth.model);
    // Commands in the conversation before this start (a resumed one's, the ones the host typed) aren't the user's to apply.
    if (session.cli === "claude") session.typedSwitch = baselineTranscript(chat.id);
    if (session.cli === "codex") session.typedSwitch = baselineCodexTyped(chat.since);
    try {
      // Claude Code's warning colours are drawn Claude orange; near misses go to the host log (see recolour.mjs).
      pane.spawn(run.bin, run.args, { cwd: session.repo, env: run.env, recolour: session.cli === "claude" ? { log } : false });
    } catch (e) {
      pane.print(`${C.red}${cli.name} didn't start (${e.message}). Install it with: ${cli.install}${C.reset}\n`);
      return false;
    }
    announce();
    return true;
  } finally {
    s.launching = false;
  }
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

/**
 * A model scan was still going when the session started (see scanModels): its
 * full lists replace the early ones, for the model menu and the next restart or
 * switch. The running CLI, the model and the effort stay as they are.
 */
function publishScan(s, done) {
  done
    .then((full) => {
      if (session !== s) return; // closed, or another session since
      s.auth.choices = full.models;
      s.auth.refused = full.refused;
      if (s.cli === "claude") s.auth.tiers = claudeTiers(full.models);
      announce();
    })
    .catch((e) => log(`model scan did not finish: ${e.message}`));
}

// An open under way, before its session exists: a second one must not open beside it or overwrite it.
let opening = false;

async function openSession(request) {
  // The last session's CLIs may still be ending; a new one beside them would share their config files and pane ids.
  if (closing) throw new Error("Dev mode is still turning off. Try again in a moment.");
  if (session) throw new Error("Dev mode is already open. Turn it off first.");
  if (opening) throw new Error("Dev mode is already starting. Try again in a moment.");
  opening = true;
  try {
    return await startSession(request);
  } finally {
    opening = false;
  }
}

async function startSession({ repo, cli, auth, appearance, resume }) {
  // Before anything starts: the programs ask for the background as they do.
  if (appearance) appearanceFrom(appearance);
  if (!CLIS[cli]) throw new Error(`No CLI called ${cli}.`);
  if (cli === "opencode") void detectOpencode(CLIS.opencode.bin);
  const kind = auth?.kind === "ica" ? "ica" : "login";
  if (!CLIS[cli].auth.includes(kind)) throw new Error(`${CLIS[cli].name} can't sign in with ${kind === "ica" ? "an ICA key" : "its own login"} here.`);
  if (!repo || !existsSync(repo) || !statSync(repo).isDirectory()) throw new Error(`No folder at ${repo}.`);
  // Before the key is checked or anything starts: a conversation that can't be reopened is refused outright.
  const stored = resume === undefined || resume === null ? null : storedConversation(resume, repo, cli);

  const a = { kind };
  let scanning = null; // the rest of a model scan that has found the start's model but not finished
  if (kind === "ica") {
    if (!auth.key) throw new Error(`Add your ICA ${CLIS[cli].agentKey} key first.`);
    a.key = String(auth.key);
    a.gateway = String(auth.gateway ?? "");
    // Checks the key now, and which models it can use with this CLI, rather
    // than leaving the CLI to fail in its pane. The start doesn't wait for every
    // model: the asked-for one (exact id, else one that differs only by a vendor
    // prefix), else the default in its usual order, is taken as soon as it has
    // answered and everything ahead of it in that order was refused. The rest of
    // the scan goes on and is published when it ends (publishScan).
    const wants = auth.model ? [String(auth.model)] : [];
    const scan = scanModels(cli, a.gateway, a.key);
    const found = await scan.ready(wants);
    a.choices = found.models;
    a.refused = found.refused;
    a.model = pickModel(cli, found.models, wants);
    // Only verified models are mapped; a tier with none yet runs on the model itself (see invocation).
    if (cli === "claude") a.tiers = claudeTiers(found.models);
    if (!found.complete) scanning = scan.done;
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
  if (scanning) publishScan(opened, scanning);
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
    if (session.switching || session.starting || session.launching) return false;
    if (session.orchestrator.alive) {
      session.lastInputAt = Date.now();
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
 * Types one of Claude Code's own commands into its pane and waits for it to
 * say what it did. True when it confirmed; false when it turned the command
 * down, said nothing in time, or the pane or session is gone.
 */
async function runClaudeStep(s, step) {
  const pane = s.orchestrator;
  const parsed = () => new Promise((done) => pane.whenParsed(done));
  await parsed();
  const before = pane.tail();
  pane.paste(step.command);
  await pause(150);
  pane.key("enter");
  const deadline = Date.now() + CLAUDE_COMMAND_MS;
  while (Date.now() < deadline) {
    await pause(100);
    await parsed();
    if (session !== s || !pane.alive) return false;
    const text = pane.tail();
    // Nothing new on the screen yet: an answer to an earlier command isn't this one's.
    if (text === before) continue;
    if (step.confirmed(text)) return true;
    if (step.rejected(text)) return false;
  }
  return false;
}

/**
 * Switches the running Claude Code with its `/model` and `/effort` commands:
 * `change` has the model and/or effort to type (null: none). True when each
 * command was confirmed. False when one wasn't (logged), and the caller
 * restarts the CLI instead.
 */
async function switchInClaude(s, change) {
  // Half-typed input would be part of the command.
  s.orchestrator.key(CLEAR_INPUT);
  await pause(100);
  for (const step of switchSteps(change)) {
    if (!(await runClaudeStep(s, step))) {
      if (session === s) log(`claude ${step.name} command not confirmed (${step.command}); restarting instead`);
      return false;
    }
  }
  return session === s;
}

/**
 * Another model and/or effort for the orchestrator, in the same conversation.
 * Claude Code switches in the running session, with its `/model` and
 * `/effort` commands, so its screen isn't redrawn; if one isn't confirmed, its
 * CLI restarts on them instead, as do a Claude Code that has exited, Codex
 * and OpenCode. `model` absent keeps the model; `effort` absent keeps the
 * effort where the model takes it, else the model's default level. A null or
 * empty `effort` asks for the default level too: a model with levels always
 * runs on one.
 */
async function switchModel({ model: asked, effort: askedEffort } = {}) {
  if (!session) throw new Error("Dev mode is off.");
  // The screen is read below for a reply under way: once everything the CLI wrote is parsed, as runClaudeStep does.
  if (session.cli === "claude" && session.orchestrator.alive) await new Promise((done) => session.orchestrator.whenParsed(done));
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
  if (session.starting || session.launching) throw new Error("The orchestrator is still starting.");
  // Restarting the CLI ends its tool calls, and with them the Bob runs.
  if (allSlots().some(working)) throw new Error("The team is working. Switch models when it's done, or its runs would stop.");
  const s = session;
  const inSession = s.cli === "claude" && s.orchestrator.alive;
  // Read at once, with no wait in between: a second switch must not slip past the checks above.
  if (inSession && isReplying(s.orchestrator.screen())) throw new Error("The orchestrator is still replying. Switch when it has finished.");
  s.switching = true;
  announce();
  try {
    // What the CLI is started on from now on; the label of the change.
    const apply = () => {
      s.auth.model = model;
      s.auth.effort = effort;
      if (catalog) {
        s.auth.catalog = catalog;
        s.auth.choices = choices;
      }
      bumpRecord(s);
      return `${displayLabel(model, catalog ?? s.auth.catalog)}${effort ? `, ${effort} effort` : ""}`;
    };
    if (inSession) {
      // The effort is typed when it changes, and after every model change: Claude Code may reset it on a model switch, and s.auth.effort must be what runs.
      const modelChanged = model !== a.model;
      const switched = await switchInClaude(s, { model: modelChanged ? model : null, effort: effort && (modelChanged || effort !== (a.effort ?? null)) ? effort : null });
      if (session !== s) return sessionInfo();
      if (switched) {
        log(`model switched to ${apply()}`);
        return sessionInfo();
      }
    }
    s.orchestrator.restarting = true;
    await s.orchestrator.stop();
    if (session !== s) return sessionInfo();
    const to = apply();
    const ok = await startOrchestrator({ resume: true });
    if (!ok && session === s) {
      s.orchestrator.output("\x1b[?1049l");
      throw new Error(`Couldn't restart ${name} on ${to}.`);
    }
    if (ok) log(`model switched to ${to}`);
  } finally {
    s.orchestrator.restarting = false;
    // The commands the host typed are in the transcript now: they aren't the user's.
    if (s.cli === "claude" && s.typedSwitch) s.typedSwitch = baselineTranscript(s.typedSwitch.id);
    if (s.cli === "codex" && s.typedSwitch) s.typedSwitch = baselineCodexTyped(s.chat?.since ?? Date.now());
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

/* ------------------------------------------------ model and effort typed into Claude Code or Codex */

// How often the transcript is looked at (one stat when nothing changed), and how often, while its file isn't at the
// expected place, every folder of Claude Code's is searched for it.
const TYPED_POLL_MS = 100;
const TRANSCRIPT_SCAN_MS = 1000;

/**
 * Where to start reading the conversation's transcript: at its end now, or at
 * its start when Claude Code hasn't written the file yet (a new conversation).
 * The file's path is cached in what is returned, so a new start, conversation
 * or switch drops it.
 */
function baselineTranscript(id) {
  const file = claudeTranscript(id);
  let offset = 0;
  try {
    if (file) offset = statSync(file).size;
  } catch {
    // gone again: read from the start of whatever comes
  }
  return { id, file, offset, seen: offset, scanned: Date.now() };
}

/**
 * The transcript's file, or null while there is none: first where Claude Code
 * puts it for the session's folder (one check), else, at most once every
 * TRANSCRIPT_SCAN_MS, in every folder of its projects.
 */
function findTranscript(s, t) {
  const expected = claudeExpectedTranscript(t.id, s.repo);
  if (expected && existsSync(expected)) return expected;
  const now = Date.now();
  if (!scanDue(t.scanned, now, TRANSCRIPT_SCAN_MS)) return null;
  t.scanned = now;
  return claudeTranscript(t.id);
}

/**
 * The model and effort a `/model` or `/effort` typed into the orchestrator pane
 * reported, applied to the session as switchModel's apply() does, but without
 * typing anything or restarting: the toolbar shows what the CLI is on.
 */
function applyTyped(s, { modelName, effort: reportedEffort }) {
  const a = s.auth;
  let model = a.model;
  if (modelName) {
    const id = modelForName(modelName, a.choices ?? [], a.catalog ?? null, s.context?.model ?? null);
    if (id) model = id;
    else log(`${s.cli} model typed into the pane (${modelName}) isn't one of this session's models; the toolbar keeps ${a.model}`);
  }
  const entry = modelEntry(s.cli, a, model);
  if (reportedEffort && !entry.efforts.includes(reportedEffort)) log(`${s.cli} effort typed into the pane (${reportedEffort}) isn't a level ${model} takes; ignored`);
  // The reported level if the model takes it; else the current one if it does, else the model's default level.
  const effort = effortFor(entry, reportedEffort && entry.efforts.includes(reportedEffort) ? reportedEffort : a.effort);
  if (model === a.model && effort === (a.effort ?? null)) return;
  a.model = model;
  a.effort = effort;
  bumpRecord(s);
  announce();
  log(`model switched in the pane to ${displayLabel(model, a.catalog)}${effort ? `, ${effort} effort` : ""}`);
}

/** One look at the transcript: nothing but a stat unless the file has grown. */
function readTyped(s, t) {
  t.file ??= findTranscript(s, t);
  if (!t.file) return;
  let size;
  try {
    size = statSync(t.file).size;
  } catch (e) {
    // Gone or moved: found again, and the offset checked against its size, at a later look.
    t.file = null;
    t.seen = -1;
    throw e;
  }
  // Nothing written since the last look (a partial last line included): nothing to read again.
  if (size === t.seen) return;
  if (size <= t.offset) {
    t.offset = size;
    t.seen = size;
    return;
  }
  const buf = Buffer.alloc(size - t.offset);
  const fd = openSync(t.file, "r");
  let read;
  try {
    read = readSync(fd, buf, 0, buf.length, t.offset);
  } finally {
    closeSync(fd);
  }
  const { lines, used } = completeLines(buf.subarray(0, read));
  t.seen = t.offset + read;
  t.offset += used;
  const change = typedChange(lines);
  if (change.modelName || change.effort) applyTyped(s, change);
}

/**
 * Baselining state for tracking `/model` typed into Codex's pane:
 * - instant path: config.toml mtime/size and current parsed values
 * - correction path: rollout offset and timestamp bounds
 */
function baselineCodexTyped(sinceMs = Date.now()) {
  const configFile = codexConfigFile();
  let lastSeen = {};
  let configSize = -1;
  let configMtime = -1;
  try {
    const st = statSync(configFile);
    configSize = st.size;
    configMtime = st.mtimeMs;
    lastSeen = baselineConfig(readFileSync(configFile, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT" && e.code !== "EACCES" && e.code !== "ENOTDIR") {
      if (typedErrors.shouldLog(e.message)) log(`codex baseline error: ${e.message}`);
    }
  }
  return {
    configFile,
    configSize,
    configMtime,
    lastSeen,
    file: null,
    offset: 0,
    seen: 0,
    sinceMs,
    lastAppliedAt: 0,
  };
}

const MAX_TAIL_SPAN = 2 * 1024 * 1024; // 2 MiB cap

/**
 * Scans the tail of a Codex rollout file for the newest qualifying setting at or after `sinceMs` and after `lastAppliedAt`.
 * Bounded to 256 KiB then 2 MiB (stops immediately upon encountering entries older than sinceMs).
 */
function scanRolloutTail(file, { sinceMs = 0, lastAppliedAt = 0 } = {}) {
  let size;
  try {
    size = statSync(file).size;
  } catch {
    return { setting: null, offset: 0, seen: 0 };
  }
  if (size <= 0) return { setting: null, offset: 0, seen: 0 };

  for (const span of [256 * 1024, MAX_TAIL_SPAN]) {
    const start = Math.max(0, size - span);
    const buf = Buffer.alloc(size - start);
    const fd = openSync(file, "r");
    let read;
    try {
      read = readSync(fd, buf, 0, buf.length, start);
    } finally {
      closeSync(fd);
    }
    const chunk = buf.subarray(0, read);
    const lastNl = chunk.lastIndexOf(10);
    const offset = lastNl >= 0 ? start + lastNl + 1 : (start === 0 ? 0 : start);
    const lines = (lastNl >= 0 ? chunk.subarray(0, lastNl) : chunk).toString("utf8").split("\n");
    if (start > 0) lines.shift(); // drop partial first line

    const hasMore = start > 0 && span < MAX_TAIL_SPAN;
    const decision = decideRolloutTail(lines, { sinceMs, lastAppliedAt, hasMore });
    if (decision.action === "apply") {
      return { setting: decision.setting, offset, seen: size };
    }
    if (decision.action === "stop") {
      return { setting: null, offset, seen: size };
    }
    if (start === 0) break;
  }
  return { setting: null, offset: size, seen: size };
}

/**
 * One look at Codex's config.toml (instant path) and thread rollout (correction path).
 */
function readTypedCodex(s, t) {
  // 1. Instant path: config.toml
  let stat;
  try {
    stat = statSync(t.configFile, { throwIfNoEntry: false });
  } catch {
    stat = null;
  }

  let text = null;
  if (stat && (stat.size !== t.configSize || stat.mtimeMs !== t.configMtime)) {
    try {
      text = readFileSync(t.configFile, "utf8");
    } catch {
      text = null;
    }
  }

  const { nextState, diff } = advanceConfigState(
    { configSize: t.configSize, configMtime: t.configMtime, lastSeen: t.lastSeen },
    stat,
    text,
  );
  t.configSize = nextState.configSize;
  t.configMtime = nextState.configMtime;
  t.lastSeen = nextState.lastSeen;

  const now = Date.now();
  if (diff && isTypedGated(s.lastInputAt, now)) {
    t.lastAppliedAt = now;
    applyTyped(s, { modelName: diff.model, effort: diff.effort });
  }

  // 2. Correction path: rollout file
  const rollout = s.readContext?.rolloutPath?.();
  if (!rollout) return;
  if (t.file !== rollout) {
    t.file = rollout;
    const { setting, offset, seen } = scanRolloutTail(t.file, { sinceMs: t.sinceMs, lastAppliedAt: t.lastAppliedAt });
    t.offset = offset;
    t.seen = seen;
    if (setting && (setting.model || setting.effort)) {
      t.lastAppliedAt = setting.at || Date.now();
      applyTyped(s, { modelName: setting.model, effort: setting.effort });
    }
    return;
  }
  let size;
  try {
    size = statSync(t.file).size;
  } catch (e) {
    t.file = null;
    t.seen = -1;
    throw e;
  }
  if (size === t.seen) return;
  if (size <= t.offset) {
    t.offset = size;
    t.seen = size;
    return;
  }
  const buf = Buffer.alloc(size - t.offset);
  const fd = openSync(t.file, "r");
  let read;
  try {
    read = readSync(fd, buf, 0, buf.length, t.offset);
  } finally {
    closeSync(fd);
  }
  const { lines, used } = completeLines(buf.subarray(0, read));
  t.seen = t.offset + read;
  t.offset += used;
  const change = latestRolloutSettings(lines, { sinceMs: t.sinceMs, lastAppliedAt: t.lastAppliedAt });
  if (change && (change.model || change.effort)) {
    t.lastAppliedAt = change.at || Date.now();
    applyTyped(s, { modelName: change.model, effort: change.effort });
  }
}

// A fault that lasts is logged once, not at every look.
const typedErrors = distinctErrors();

/**
 * Every TYPED_POLL_MS: the `/model` and `/effort` commands the user typed into
 * Claude Code's or Codex's pane since the last look, so the toolbar follows
 * within a poll of the CLI writing them. The host's own switch is skipped (it
 * re-baselines when done). It does all its work before it returns, so looks
 * never overlap, and the one timer below serves every session.
 */
function checkTyped() {
  const s = session;
  const t = s?.typedSwitch;
  if (!t || s.switching || s.starting || s.launching || !s.orchestrator?.alive) return;
  if (s.cli === "claude") {
    try {
      readTyped(s, t);
      typedErrors.clear();
    } catch (e) {
      if (typedErrors.shouldLog(e.message)) log(`claude transcript not read: ${e.message}`);
    }
  } else if (s.cli === "codex") {
    try {
      readTypedCodex(s, t);
      typedErrors.clear();
    } catch (e) {
      if (typedErrors.shouldLog(e.message)) log(`codex settings not read: ${e.message}`);
    }
  }
}
setInterval(checkTyped, TYPED_POLL_MS).unref();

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
    if (req.method === "GET" && url === "/health") return reply(200, { ok: true, version: VERSION, pid: process.pid, session: Boolean(session), key: KEY });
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

// The socket file this host bound, so it never removes another host's. On Windows
// the named pipe has no file: it goes away with this process.
const WIN = process.platform === "win32";
let boundSocket = null;

function shutdown() {
  log("host exiting");
  try {
    if (!WIN && boundSocket && statSync(SOCK).ino === boundSocket) rmSync(SOCK, { force: true });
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
 * exists, and a file nobody answers on is a crashed host's, so it goes. A
 * Windows pipe in use belongs to a running process, so it is never removed;
 * one that doesn't answer leaves this host unable to start, and says so.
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
    if (WIN) {
      log(`${SOCK} is held by a process that doesn't answer; end the old terminal host (node or Orchestrator in Task Manager) and try again`);
      process.exit(1);
    }
    rmSync(SOCK, { force: true });
    listen(true);
  };
  server.once("error", onError);
  server.listen(SOCK, () => {
    server.off("error", onError);
    // Only this user may connect: a socket file's mode. A named pipe's default access already
    // limits writing to its creator (and administrators and the system).
    if (!WIN) {
      chmodSync(SOCK, 0o600);
      boundSocket = statSync(SOCK).ino;
    }
    log(`terminal host ${VERSION} listening on ${SOCK} (pid ${process.pid})`);
  });
}

mkdirSync(HACKER_HOME, { recursive: true });
listen();
