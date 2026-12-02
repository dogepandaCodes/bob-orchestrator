import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Bob's own task store, read-only. Dev mode runs each role in Bob's
 * interactive UI, which has no --format json result, so this is how a run
 * reports back: Bob keeps every task and message in SQLite.
 *
 *   tasks     id, status ('active' | 'running' | 'error' …), env (JSON with the
 *             workspace — the `directory` column is left empty), costs (JSON
 *             { cost, contextTokens }), last_error, created_at/updated_at (ms)
 *   messages  task_id, role (system | user | assistant | tool), data (JSON:
 *             content, toolCalls, _meta.timestamp), created_at (ms)
 *
 * A turn is over when its newest message is an assistant message with no tool
 * calls; its content is the answer, report block included. Bob 2.0.5/2.0.7
 * write a turn's messages together at its end. Bob 2.1.0 opens a task when its
 * UI starts, stores the user message (and sets the task running) the moment a
 * prompt is submitted, and leaves first_message empty until the turn is over.
 *
 * Bob keeps two databases, and runs land in either (interactive and headless
 * runs were seen in different ones), so both are read.
 */
const BOB_HOME = process.env.BOB_HOME || join(homedir(), ".bob");
const DATABASES = ["db", "dev-db"].map((d) => join(BOB_HOME, d, "bob.db"));

let sqlite = null;
async function driver() {
  if (sqlite) return sqlite;
  try {
    // Built into Node since 22.13; imported lazily so the server still starts
    // on an older Node and only dev mode asks for a newer one.
    sqlite = (await import("node:sqlite")).DatabaseSync;
  } catch {
    throw new Error(`Dev mode reads Bob's task store with node:sqlite, which needs Node 22.13 or newer (this is ${process.version}).`);
  }
  return sqlite;
}

async function withEach(fn) {
  const DatabaseSync = await driver();
  const out = [];
  for (const file of DATABASES) {
    if (!existsSync(file)) continue;
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const value = fn(db, file);
      if (value) out.push(value);
    } catch {
      // Locked mid-checkpoint, or not Bob's schema: the next poll tries again.
    } finally {
      db?.close();
    }
  }
  return out;
}

const parse = (text, fallback = null) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};

const COLUMNS = "id, status, title, first_message, created_at, updated_at, (select count(*) from messages m where m.task_id = tasks.id) as messages";

const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
/** A message's text, whether Bob stored it as a string or as content parts. */
const textOf = (content) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((p) => p?.text ?? "").join(" ") : JSON.stringify(content ?? "");

/** A task by id — a resumed run continues one. */
export async function taskById(id) {
  const found = await withEach((db, file) => {
    const row = db.prepare(`select ${COLUMNS} from tasks where id = ?`).get(id);
    return row ? { ...row, file } : null;
  });
  return found[0] ?? null;
}

/**
 * Tasks Bob opened for `workspace` since `since`, newest first. Bob opens one
 * when its UI starts and fills in the title and first message on the first
 * prompt, which is how a pane tells its task from a parallel pane's.
 */
export async function tasksSince(workspace, since) {
  const found = await withEach((db, file) =>
    db
      .prepare(`select ${COLUMNS} from tasks where json_extract(env, '$.workspace') = ? and created_at >= ? order by created_at desc`)
      .all(workspace, since)
      .map((row) => ({ ...row, file })),
  );
  return found.flat().sort((a, b) => b.created_at - a.created_at);
}

/**
 * The task a prompt went into: one of `ids` (a resumed task) or a task Bob
 * opened for `workspace` since `createdSince`, that no other tab holds
 * (`exclude`), with a user message from `askedSince` on holding `head`, the
 * prompt's start. Both are looked at for a resumed task: Bob started with
 * --resume opens an empty task of its own as well, and the prompt may land in
 * either. If no message holds `head`, as when Bob stores the prompt
 * differently: the resumed task if it has a new user message; for a fresh
 * prompt, the one new task with one. Never a new task for a resumed prompt
 * without `head` in it: parallel tabs share a folder, and that task could be
 * another tab's. → { id, file, status } or null while Bob hasn't taken it.
 */
export async function askedTask({ ids = null, workspace, createdSince = 0, askedSince, head, exclude = new Set() }) {
  const found = await withEach((db, file) => {
    const byId = (ids ?? []).map((id) => db.prepare("select id, status from tasks where id = ?").get(id)).filter(Boolean);
    const opened = workspace
      ? db.prepare("select id, status from tasks where json_extract(env, '$.workspace') = ? and created_at >= ?").all(workspace, createdSince)
      : [];
    const seen = new Set();
    const tasks = [...byId, ...opened].filter((t) => !exclude.has(t.id) && !seen.has(t.id) && seen.add(t.id));
    const resumed = new Set(byId.map((t) => t.id));
    const asked = [];
    for (const t of tasks) {
      const users = db.prepare("select data from messages where task_id = ? and role = 'user' and created_at >= ?").all(t.id, askedSince);
      if (users.some((u) => squash(textOf(parse(u.data, {}).content)).includes(head))) return { ...t, file, exact: true };
      if (users.length) asked.push({ ...t, file });
    }
    return asked.find((t) => resumed.has(t.id)) ?? (!ids && asked.length === 1 ? asked[0] : null);
  });
  return found.find((t) => t.exact) ?? found[0] ?? null;
}

/**
 * Where a turn started at `since` stands: { pending, status } while Bob is
 * still at it (status: the task's, 'running' during a turn in Bob 2.1.0),
 * { text, toolCalls, costs } once its answer is in, { error } if it failed,
 * or null when the task can't be read.
 */
export async function turnState({ id, file, since }) {
  const [state] = await withEach((db, f) => {
    if (f !== file) return null;
    const task = db.prepare("select status, costs, last_error, updated_at from tasks where id = ?").get(id);
    if (!task) return null;
    const rows = db.prepare("select role, data from messages where task_id = ? and created_at >= ? order by created_at, rowid").all(id, since);
    const costs = parse(task.costs, {}) ?? {};
    const lastError = parse(task.last_error, task.last_error);
    if (task.status === "error" && task.updated_at >= since) {
      return {
        error: (typeof lastError === "object" ? lastError?.message : lastError) || "Bob stopped with an error.",
        errorName: typeof lastError === "object" ? (lastError?.name ?? null) : null,
      };
    }
    const last = rows.at(-1);
    const pending = { pending: true, status: task.status };
    if (!last || last.role !== "assistant") return pending;
    const data = parse(last.data, {});
    if ((data.toolCalls ?? []).length) return pending;
    const text = typeof data.content === "string" ? data.content : JSON.stringify(data.content ?? "");
    // What Bob was asked this turn, to check the whole prompt arrived.
    const user = rows.find((r) => r.role === "user");
    const content = user ? parse(user.data, {}).content : null;
    const asked = content == null ? null : typeof content === "string" ? content : JSON.stringify(content);
    return { text, asked, toolCalls: rows.filter((r) => r.role === "tool").length, costs };
  });
  return state ?? null;
}
