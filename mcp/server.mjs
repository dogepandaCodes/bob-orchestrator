#!/usr/bin/env node
/**
 * Orchestrator MCP server — stdio transport.
 *
 * Protocol: JSON-RPC 2.0, newline-delimited UTF-8, one message per line
 * (MCP spec 2026-07-28). stdout carries protocol traffic ONLY — every
 * diagnostic goes to stderr, because a stray console.log corrupts the stream
 * and the failure looks like a client bug.
 *
 * Run:  node mcp/server.mjs
 * Env:  ORCHESTRATOR_REPO=/path/to/repo   (at startup; default: the Bob page's last
 *         choice, then cwd. The page switches it at runtime.)
 *       ORCHESTRATOR_SECURITY=none|restricted|private   (default: restricted;
 *         ~/.orchestrator/settings.json, written by the Bob page, overrides it)
 *       BOB_API_KEY=…                     (Bob Shell's own; an Inference key)
 *       BOB_BIN=/path/to/bob              (optional; scanner is used without it)
 *       BOB_MAX_PARALLEL=3                (Bob runs at once; more queue)
 *       ORCHESTRATOR_HOME=~/.orchestrator (where the implementer's changes live)
 *       ORCHESTRATOR_SESSION=d…           (set by the terminal host: the dev-mode
 *         conversation this copy serves; changes made under it record it)
 */
import { createInterface } from "node:readline";
import { basename } from "node:path";
import { PLAYBOOK, listTools, runTool } from "./repo.mjs";
import { checkRepo, chooseFolder, listFolder, listRepos, repoRoot, selectRepo, warmFolderDialog } from "./workspace.mjs";
import { knowledgeGraphs, readKnowledgePage, setKnowledgePin } from "./knowledge.mjs";
import { approveUpdates } from "./kgupdates.mjs";
import { bobAvailable, bobKeySet, bobVersion } from "./bob.mjs";
import { installRoles, rolesStatus } from "./roles.mjs";
import { applyChange, discardChange, listAllChanges, listChanges, tidyChanges } from "./changes.mjs";
import { applySecurity } from "./redact.mjs";
import { setClient } from "./approvals.mjs";
import { LEVELS, rolesUseSkills, securityLevel, setRolesUseSkills, setSecurityLevel } from "./settings.mjs";
import { createSkill, listSkills, readSkillContent, setSkillAuto, updateSkill } from "./skills.mjs";
import { withConversation, withProgress } from "./progress.mjs";
import { SESSION_ID, isResumable, listSessions, loadSession, removeSession, sessionExcerpt, updateSession, withTitle } from "./devsessions.mjs";

// Clients lag the spec. Pinning the newest revision and offering it to a client
// that has never heard of it gets the connection refused outright, which is how
// this server first failed to load in Claude Code. Only the basic tools flow is
// implemented here, and that is stable across every revision below, so the safe
// move is to speak whatever the client asks for.
const PREFERRED_VERSION = "2025-06-18";
const VERSION_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const SERVER_INFO = { name: "orchestrator-bob", version: "0.3.0" };

// A client that disconnects mid-write raises EPIPE on stdout. Unhandled, it
// takes the process down with a stack trace — which reads like a server crash
// when it is just a closed pipe.
process.stdout.on("error", (e) => {
  if (e?.code === "EPIPE") process.exit(0);
  throw e;
});

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const log = (...parts) => process.stderr.write(`${parts.join(" ")}\n`);

const ok = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

function initialize(params) {
  const requested = params?.protocolVersion;
  // Echo the client's revision rather than imposing ours. A server that names a
  // version the client does not know is rejected; one that agrees to the
  // client's is not.
  const version =
    typeof requested === "string" && VERSION_SHAPE.test(requested) ? requested : PREFERRED_VERSION;
  log(`initialize: client asked for ${requested ?? "(none)"} -> agreeing to ${version}`);
  // Which client this is decides who approves a push or a pull request (approvals.mjs).
  setClient(params?.clientInfo?.name);
  return {
    protocolVersion: version,
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
    // How to lead the Bob agents — Claude Code reads this as the server's
    // standing instructions; the web app puts the same text in its system prompt.
    instructions: PLAYBOOK,
  };
}

const countRedactions = (text) => (String(text).match(/«redacted/g) ?? []).length;

// The most a tool result may carry. The CLIs cap what a tool returns (Claude
// Code at 25,000 tokens; dev mode pins that) and save the rest to a file, which
// the team lead, without file tools, can't open. A diff or a long report runs
// near 3 characters a token, so this stays clear of it.
const MAX_RESULT_CHARS = 48_000;

/** A result past the cap: its start, and a line saying how much was left out. */
function capResult(text) {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return (
    text.slice(0, MAX_RESULT_CHARS) +
    `\n\n… (${(text.length - MAX_RESULT_CHARS).toLocaleString("en-US")} more characters not shown: ` +
    "results are cut to fit your window. Ask for less at a time, such as one file, folder or route.)"
  );
}

// A browser chat's id (`s…`, from the page) or a dev-mode conversation's (`d…`).
const CONVERSATION_ID = /^[sd][a-z0-9]{6,24}$/;

/**
 * Which conversation a tools/call came from: the one the caller names in
 * _meta (the page's bridge does), else the one this copy of the server was
 * started for (the terminal host sets ORCHESTRATOR_SESSION under a dev-mode
 * CLI), else none.
 */
function conversationOf(params) {
  const named = params?._meta?.["orchestrator/session"];
  if (typeof named === "string" && CONVERSATION_ID.test(named)) return named;
  const own = process.env.ORCHESTRATOR_SESSION;
  return own && CONVERSATION_ID.test(own) ? own : null;
}

async function callTool(params, signal) {
  const name = params?.name;
  const args = params?.arguments ?? {};
  // Fixed now: a switch mid-run must not relabel what this call read.
  const repo = repoRoot();

  let raw;
  try {
    raw = await runTool(name, args, signal);
  } catch (e) {
    if (e?.code === -32602 || e?.name === "AbortError") throw e;
    // A tool failure the model can act on — reported in the result, not as a
    // protocol error, so it can correct itself and retry.
    return {
      resultType: "complete",
      content: [{ type: "text", text: `Tool "${name}" failed: ${e?.message ?? String(e)}` }],
      isError: true,
    };
  }

  // Everything leaving here goes to a model we do not control. The level is
  // read now, not at startup, so a change on the Bob page applies to the very
  // next call in every copy of this server.
  const level = securityLevel();
  const { text, blocked } = applySecurity(raw.text, level);
  return {
    resultType: "complete",
    content: [{ type: "text", text: capResult(text) }],
    isError: blocked,
    _meta: {
      "orchestrator/trace": {
        ...raw.meta,
        repo,
        security: level,
        blocked,
        redactions: blocked ? 0 : countRedactions(text) - countRedactions(raw.text),
      },
    },
  };
}

// Not MCP — the web app's dev-server bridge uses these to drive the Bob page.
// A standard client never calls them, and an unknown method is harmless.

/** What the page needs to show and act on; the record keeps more. */
const changeSummary = (c) => ({
  id: c.id,
  status: c.status,
  task: c.task,
  created: c.created,
  updated: c.updated,
  rounds: c.rounds?.length ?? 0,
  review: c.reviews?.at(-1) ?? null,
  branch: c.branch,
  worktree: c.worktree,
  origin: c.origin ?? null,
});

const changes = () => listChanges(repoRoot()).map(changeSummary);

const badConversation = (id) => Object.assign(new Error(`No such conversation: ${id}`), { code: -32602 });

/** The dev-mode conversation record with this id; a malformed or unknown id is a bad parameter. */
function knownSession(id) {
  const record = loadSession(id);
  if (!record) throw badConversation(id);
  return record;
}

/** A record as the page gets it: titled where it can be, and whether it can be reopened. */
const sessionView = (record) => {
  const titled = withTitle(record);
  return { ...titled, resumable: isResumable(titled), repoName: basename(titled.repo ?? "") };
};

/** Every change that came from a conversation, any repo, by the conversation's id. */
function changesBySession() {
  const by = {};
  for (const c of listAllChanges()) {
    const id = c.origin?.id;
    if (typeof id !== "string" || !CONVERSATION_ID.test(id)) continue;
    (by[id] ??= []).push({ id: c.id, status: c.status, task: c.task, repo: c.repo, created: c.created });
  }
  return by;
}

const sessions = () => ({ sessions: listSessions().map(sessionView), changesBySession: changesBySession() });

const skills = () => ({ repo: repoRoot(), rolesUseSkills: rolesUseSkills(), skills: listSkills(repoRoot()) });

async function status() {
  // Only the web app asks for status, so only its copy keeps a dialog ready —
  // Claude Code's copy never starts one.
  warmFolderDialog();
  const repos = listRepos();
  return {
    server: SERVER_INFO,
    repo: repos.current.path,
    git: repos.current.git,
    repos,
    security: securityLevel(),
    levels: LEVELS,
    bob: { installed: bobAvailable(), version: await bobVersion(), keySet: bobKeySet() },
    roles: rolesStatus(),
    tools: listTools().map((t) => t.name),
    instructions: PLAYBOOK,
    changes: changes(),
  };
}

/** requestId -> controller, so notifications/cancelled can stop a Bob run. */
const inflight = new Map();

/**
 * Progress for one tools/call whose client asked for it (a progressToken in
 * _meta): each line the call reports (mcp/progress.mjs), and the latest again
 * whenever 45 s pass without one (a pane run's host repeats its own every
 * 30 s, so this covers hidden runs). Claude Code drops a call that sends nothing
 * for 30 minutes (its MCP idle timeout) and does not cancel it here, so a Bob
 * run that was only long was abandoned while it still held its run slot.
 */
function progressFor(token) {
  if (token === undefined || token === null) return null;
  let n = 0;
  let last = "Working";
  let sentAt = Date.now();
  let stopped = false;
  const say = (message) => {
    if (stopped) return;
    if (message) last = String(message);
    sentAt = Date.now();
    send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: ++n, message: last } });
  };
  const beat = setInterval(() => {
    if (Date.now() - sentAt >= 45_000) say();
  }, 15_000);
  return {
    say,
    stop: () => {
      stopped = true;
      clearInterval(beat);
    },
  };
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isNotification = id === undefined || id === null;

  try {
    switch (method) {
      case "initialize":
        return ok(id, initialize(params));

      case "notifications/initialized":
        return; // notifications take no response

      case "notifications/cancelled":
        inflight.get(params?.requestId)?.abort();
        return;

      case "ping":
        return ok(id, {});

      case "tools/list":
        return ok(id, { resultType: "complete", tools: listTools() });

      case "tools/call": {
        const ctl = new AbortController();
        inflight.set(id, ctl);
        const reporter = progressFor(params?._meta?.progressToken);
        try {
          const result = await withConversation(conversationOf(params), () => withProgress(reporter?.say, () => callTool(params, ctl.signal)));
          reporter?.stop(); // no progress after the result
          return ok(id, result);
        } catch (e) {
          // A cancelled request gets no response at all, per the spec.
          if (e?.name === "AbortError") return;
          throw e;
        } finally {
          reporter?.stop();
          inflight.delete(id);
        }
      }

      case "orchestrator/status":
        return ok(id, await status());

      case "orchestrator/setSecurity":
        setSecurityLevel(params?.level);
        log(`security set to ${params.level}`);
        return ok(id, await status());

      case "orchestrator/changes":
        return ok(id, { changes: changes() });

      // Dev mode's conversation history (mcp/devsessions.mjs), whatever repo it was in.
      case "orchestrator/sessions":
        return ok(id, sessions());

      // The conversation's text for a model to summarise, through the security filter.
      case "orchestrator/sessionExcerpt": {
        const record = knownSession(params?.id);
        const raw = await sessionExcerpt(record);
        if (raw === null) return ok(id, { id: record.id, text: null });
        const { text, blocked } = applySecurity(raw, securityLevel());
        return ok(id, blocked ? { id: record.id, text: null, blocked: true } : { id: record.id, text });
      }

      // The summary a model wrote. Keeps `updated`: that is when the conversation was last used.
      case "orchestrator/setSessionSummary": {
        const record = knownSession(params?.id);
        const summary = {
          title: String(params?.title ?? "").trim().slice(0, 80),
          text: String(params?.text ?? "").trim().slice(0, 600),
          at: Date.now(),
        };
        const saved = updateSession(record.id, { summary });
        if (!saved) throw badConversation(record.id);
        return ok(id, { session: sessionView(saved) });
      }

      // Only this app's record: the CLI's own conversation stays where it is.
      case "orchestrator/deleteSession": {
        if (!SESSION_ID.test(String(params?.id ?? ""))) throw badConversation(params?.id);
        removeSession(params.id);
        log(`conversation ${params.id} removed from the history`);
        return ok(id, sessions());
      }

      // Bob's own skills for the current repo; edits go to the skill files.
      case "orchestrator/skills":
        return ok(id, skills());

      case "orchestrator/readSkill":
        return ok(id, readSkillContent(repoRoot(), String(params?.path ?? "")));

      case "orchestrator/setSkillAuto":
        setSkillAuto(repoRoot(), String(params?.path ?? ""), Boolean(params?.auto));
        log(`skill ${params.path} ${params.auto ? "may" : "may not"} be used by Bob on its own`);
        return ok(id, skills());

      case "orchestrator/createSkill": {
        const path = createSkill(repoRoot(), params ?? {});
        log(`skill created at ${path}`);
        return ok(id, skills());
      }

      case "orchestrator/updateSkill":
        updateSkill(repoRoot(), String(params?.path ?? ""), params ?? {});
        log(`skill ${params.path} updated`);
        return ok(id, skills());

      case "orchestrator/setRolesUseSkills":
        log(`roles ${setRolesUseSkills(params?.enabled) ? "may" : "may not"} use skills`);
        return ok(id, skills());

      // The repo's knowledge graph, for dev mode's knowledge graph pane. `repo` is the
      // dev-mode session's, checked like any repo the page picks; default the current one.
      case "orchestrator/knowledge":
        return ok(id, knowledgeGraphs(params?.repo ? checkRepo(params.repo) : repoRoot()));

      case "orchestrator/readKnowledge":
        return ok(id, readKnowledgePage(params?.repo ? checkRepo(params.repo) : repoRoot(), params?.path));

      // The user's review of a knowledge-graph update: one by id, or every one in the repo.
      case "orchestrator/approveKnowledge": {
        const repo = params?.repo ? checkRepo(params.repo) : repoRoot();
        const approved = params?.id ? approveUpdates({ id: String(params.id) }) : approveUpdates({ repo });
        log(`${approved} knowledge update(s) approved`);
        return ok(id, { approved, ...knowledgeGraphs(repo) });
      }

      // The user's pin on a graph in the pane: shown as one the repo uses (true), moved to the
      // other components (false), or back to what the rules say (null).
      case "orchestrator/pinKnowledge": {
        const repo = params?.repo ? checkRepo(params.repo) : repoRoot();
        const graphs = setKnowledgePin(repo, params?.root, params?.value ?? null);
        log(`knowledge graph ${params?.root} ${params?.value === true ? "pinned" : params?.value === false ? "unpinned" : "back to automatic"}`);
        return ok(id, graphs);
      }

      // Which repo every tool works in. The page's picker drives these; a
      // client that never calls them keeps the repo it started with.
      case "orchestrator/chooseFolder":
        return ok(id, { path: await chooseFolder() });

      // The page's own folder browser, where no dialog can open (a remote host).
      case "orchestrator/listFolder":
        return ok(id, listFolder(params?.path));

      case "orchestrator/setRepo": {
        const repo = selectRepo(params?.path);
        log(`repo set to ${repo.path}`);
        return ok(id, await status());
      }

      // The app's own Apply button. The orchestrator applies through the
      // apply_change tool instead, which only takes a change the reviewer approved.
      case "orchestrator/applyChange": {
        const change = await applyChange(params?.id);
        log(`change ${change.id} applied to ${change.repo}`);
        return ok(id, { change: changeSummary(change), changes: changes() });
      }

      case "orchestrator/discardChange": {
        const change = await discardChange(params?.id);
        log(`change ${change.id} discarded`);
        return ok(id, { change: changeSummary(change), changes: changes() });
      }

      default:
        if (isNotification) return;
        return fail(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    if (isNotification) return;
    return fail(id, e?.code ?? -32603, e?.message ?? "Internal error");
  }
}

// The roles ship with the app; keep Bob's copy of them current.
if (bobAvailable()) {
  try {
    const { path, changed } = installRoles();
    if (changed) log(`roles installed to ${path}`);
  } catch (e) {
    log(`roles not installed: ${e.message}`);
  }
}

log(
  `orchestrator-bob ready · repo=${repoRoot()} · security=${securityLevel()} · ` +
    `bob=${bobAvailable() ? (bobKeySet() ? "present" : "present, BOB_API_KEY not set") : "absent (using source scanner)"}`,
);
// What a copy stopped mid-cleanup left of finished changes: worktrees, branches.
void tidyChanges();

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return fail(null, -32700, "Parse error");
  }
  // Batches are legal JSON-RPC; handle each independently.
  const items = Array.isArray(msg) ? msg : [msg];
  for (const item of items) {
    const work = handle(item);
    running.add(work);
    void work.finally(() => running.delete(work));
  }
});
const running = new Set();
rl.on("close", () => {
  // End of input is a shutdown request, not a crash: stop any Bob run rather
  // than orphan it, but let quick answers already in progress go out first.
  for (const ctl of inflight.values()) ctl.abort();
  void Promise.allSettled([...running]).then(() => process.exit(0));
});
