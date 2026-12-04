import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Dev mode's conversation history: one record per orchestrator conversation,
 * written by the terminal host (mcp/term/host.mjs) and read, titled and
 * summarised by the MCP server (mcp/server.mjs).
 *
 *   ~/.orchestrator/sessions/<id>.json   { id, kind: "dev", repo, cli, cliName,
 *                                          auth: { kind, model, effort, gateway? },
 *                                          conversation, created, updated, title, summary }
 *
 * `conversation` is the id the CLI itself keeps the conversation under: Claude
 * Code's uuid, Codex's thread id, OpenCode's session id. The record only points
 * at it; the CLI's own files are read here and never written. No key is ever
 * stored. Both processes write, so an update re-reads the file and merges.
 */
const HOME = process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator");
const SESSIONS = join(HOME, "sessions");

export const SESSION_ID = /^d[a-z0-9]{6,24}$/;

export const newSessionId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/* ------------------------------------------------------------------- records */

// Only these reach the file, whatever the caller passes: a key can't get in.
const cleanAuth = (auth) => ({
  kind: auth?.kind === "ica" ? "ica" : "login",
  model: auth?.model ?? null,
  effort: auth?.effort ?? null,
  ...(auth?.gateway ? { gateway: String(auth.gateway) } : {}),
});

function save(record) {
  mkdirSync(SESSIONS, { recursive: true });
  const file = join(SESSIONS, `${record.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, file);
  return record;
}

/** Writes a new record. `id` is the one the host allocated, else a fresh one. */
export function createSession({ id = newSessionId(), repo, cli, cliName, auth, conversation = null }) {
  if (!SESSION_ID.test(String(id))) throw new Error(`Not a conversation id: ${id}`);
  const now = Date.now();
  return save({
    id,
    kind: "dev",
    repo: String(repo),
    cli: String(cli),
    cliName: String(cliName),
    auth: cleanAuth(auth),
    conversation: conversation ? String(conversation) : null,
    created: now,
    updated: now,
    title: null,
    summary: null,
  });
}

/** The record, or null when the id is malformed, there is no such record, or its file doesn't parse. */
export function loadSession(id) {
  if (!SESSION_ID.test(String(id ?? ""))) return null;
  try {
    const record = JSON.parse(readFileSync(join(SESSIONS, `${id}.json`), "utf8"));
    return record && record.id === id ? record : null;
  } catch {
    return null;
  }
}

/** Merges `patch` into the record as it is on disk now. A missing record stays missing: null. */
export function updateSession(id, patch) {
  const current = loadSession(id);
  if (!current) return null;
  const next = { ...current, ...patch, id: current.id, kind: "dev" };
  if (patch.auth) next.auth = cleanAuth({ ...current.auth, ...patch.auth });
  return save(next);
}

/** Every record, any repo, newest `updated` first. A file that doesn't parse is skipped. */
export function listSessions() {
  let files = [];
  try {
    files = readdirSync(SESSIONS).filter((f) => /^d[a-z0-9]{6,24}\.json$/.test(f));
  } catch {
    return [];
  }
  return files
    .map((f) => loadSession(f.slice(0, -".json".length)))
    .filter(Boolean)
    .sort((a, b) => (Number(b.updated) || 0) - (Number(a.updated) || 0));
}

/** Removes this app's record only; the CLI's own conversation files are never touched. */
export function removeSession(id) {
  if (!SESSION_ID.test(String(id ?? ""))) return;
  rmSync(join(SESSIONS, `${id}.json`), { force: true });
}

/* ------------------------------------------------------------ CLI transcripts */

/** The folder Claude Code keeps its conversations in, one subfolder per working folder. */
export function claudeProjectsDir(env = process.env, home = homedir()) {
  return join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
}

// The id comes from a record on disk and becomes part of a path.
const TRANSCRIPT_ID = /^[\w-]{1,100}$/;

/**
 * Where Claude Code puts the conversation `id` when it runs in `cwd`: the
 * working folder's name, every character that isn't a letter or a digit
 * replaced by "-", as a subfolder of `projects`. A guess, for one existence
 * check: long or symlinked folders may be named otherwise (see
 * claudeTranscript). Null when `id` or `cwd` can't make a path.
 */
export function claudeExpectedTranscript(id, cwd, projects = claudeProjectsDir()) {
  if (typeof id !== "string" || !TRANSCRIPT_ID.test(id) || typeof cwd !== "string" || !cwd) return null;
  return join(projects, cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
}

/** The file Claude Code saved the conversation `id` in, or null. */
export function claudeTranscript(id) {
  if (typeof id !== "string" || !TRANSCRIPT_ID.test(id)) return null;
  const projects = claudeProjectsDir();
  try {
    for (const dir of readdirSync(projects)) {
      const file = join(projects, dir, `${id}.jsonl`);
      if (existsSync(file)) return file;
    }
  } catch {
    // no projects folder
  }
  return null;
}

/** Whether `--resume`/`resume` could reopen the conversation: Claude Code's transcript is there; Codex's thread id is known; OpenCode's can't be. */
export function isResumable(record) {
  if (record.cli === "claude") return claudeTranscript(record.conversation) !== null;
  if (record.cli === "codex") return Boolean(record.conversation);
  return false;
}

/** Calls `fn(line)` for each line of a file, stopping when it returns false. An unreadable file has no lines. */
function eachLine(file, fn) {
  let fd;
  try {
    fd = openSync(file, "r");
  } catch {
    return;
  }
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    let rest = Buffer.alloc(0);
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n <= 0) break;
      const data = Buffer.concat([rest, chunk.subarray(0, n)]);
      let start = 0;
      let nl;
      while ((nl = data.indexOf(10, start)) >= 0) {
        if (fn(data.toString("utf8", start, nl)) === false) return;
        start = nl + 1;
      }
      rest = data.subarray(start);
    }
    if (rest.length) fn(rest.toString("utf8"));
  } catch {
    // unreadable partway: what was read stands
  } finally {
    closeSync(fd);
  }
}

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

/** The words a Claude Code transcript line carries: a user's own, or an assistant's text blocks. Null for anything else. */
function claudeText(o) {
  if (!o || (o.type !== "user" && o.type !== "assistant") || o.isMeta === true || o.isSidechain === true) return null;
  const content = o.message?.content;
  const blocks = typeof content === "string" ? [content] : Array.isArray(content) ? content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text) : [];
  const texts = blocks
    .map((t) => (o.type === "user" ? t.replace(REMINDER, "") : t).trim())
    .filter((t) => t && !(o.type === "user" && (t.startsWith("<command-") || t.startsWith("<local-command"))));
  return texts.length ? texts.join("\n") : null;
}

/** Calls `visit(role, text)` for each user and assistant message of a Claude Code transcript, in order; false stops. */
function claudeWalk(file, visit) {
  eachLine(file, (line) => {
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      return undefined; // a malformed line is skipped
    }
    const text = claudeText(o);
    return text ? visit(o.type, text) : undefined;
  });
}

/**
 * The record, with its title if it can have one. A Claude Code conversation's
 * title is its first real user message, found once in the transcript and then
 * kept in the record. Codex and OpenCode records stay without (null).
 */
export function withTitle(record) {
  if (record.title || record.cli !== "claude") return record;
  const file = claudeTranscript(record.conversation);
  if (!file) return record;
  let title = null;
  claudeWalk(file, (role, text) => {
    if (role !== "user") return undefined;
    const flat = text.replace(/\s+/g, " ").trim();
    if (!flat) return undefined;
    title = flat.length > 80 ? `${flat.slice(0, 77)}…` : flat;
    return false;
  });
  if (!title) return record;
  try {
    return updateSession(record.id, { title }) ?? { ...record, title };
  } catch {
    return { ...record, title };
  }
}

/* ------------------------------------------------------------------ excerpts */

const EXCERPT_MAX = 12_000;
const GAP = "\n[…]\n";

/** At most EXCERPT_MAX characters: the start and the end, with a marker where the middle was. */
function capped(text) {
  if (text.length <= EXCERPT_MAX) return text;
  const keep = Math.floor((EXCERPT_MAX - GAP.length) / 2);
  return text.slice(0, keep) + GAP + text.slice(-keep);
}

function claudeExcerpt(record) {
  const file = claudeTranscript(record.conversation);
  if (!file) return null;
  const parts = [];
  claudeWalk(file, (role, text) => {
    parts.push(`${role === "user" ? "User" : "Assistant"}: ${text}`);
    return undefined;
  });
  return parts.length ? parts.join("\n\n") : null;
}

/** Best effort: Codex's rollout file is its own format. Anything that doesn't fit reads as no text. */
async function codexExcerpt(record) {
  if (!record.conversation) return null;
  // Loaded when needed: clis.mjs imports this module.
  const { codexThreadRow } = await import("./term/clis.mjs");
  const row = await codexThreadRow(record.repo, { id: record.conversation });
  if (!row?.rolloutPath?.endsWith(".jsonl")) return null;
  const parts = [];
  eachLine(row.rolloutPath, (line) => {
    let o;
    try {
      o = JSON.parse(line);
    } catch {
      return undefined;
    }
    const p = o?.type === "response_item" ? o.payload : null;
    if (p?.type !== "message" || (p.role !== "user" && p.role !== "assistant") || !Array.isArray(p.content)) return undefined;
    const text = p.content
      .filter((c) => (c?.type === "input_text" || c?.type === "output_text") && typeof c.text === "string")
      .map((c) => c.text.trim())
      .filter((t) => t && !(p.role === "user" && (t.startsWith("<environment_context>") || t.startsWith("<user_instructions>"))))
      .join("\n");
    if (text) parts.push(`${p.role === "user" ? "User" : "Assistant"}: ${text}`);
    return undefined;
  });
  return parts.length ? parts.join("\n\n") : null;
}

/**
 * The conversation's text for a model to summarise: user and assistant words
 * in order, tool calls and results left out, cut to the start and the end when
 * long. Not yet through the security filter — the caller applies it. Null when
 * there is no text to give (OpenCode's is never read).
 */
export async function sessionExcerpt(record) {
  try {
    const text = record.cli === "claude" ? claudeExcerpt(record) : record.cli === "codex" ? await codexExcerpt(record) : null;
    return text ? capped(text) : null;
  } catch {
    return null;
  }
}
