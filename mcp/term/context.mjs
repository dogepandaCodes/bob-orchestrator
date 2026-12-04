import { closeSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { claudeStatusFile, codexThreadRow } from "./clis.mjs";

/**
 * How full the orchestrator's context window is, as its own CLI counts it, for
 * the orchestrator's tab. Each CLI records it in a place of its own:
 *
 *   Claude Code  hands its status-line command its count whenever it changes:
 *                the tokens in context and the window. The command dev mode
 *                gives it (clis.mjs) saves that to a file.
 *   Codex        its rollout file: the newest token_count event holds the last
 *                request's tokens and the window Codex works to.
 *   OpenCode     its database (opencode.db): the newest answer's tokens. It
 *                records no window, so that comes from OpenCode's own copy of
 *                models.dev, when the model is listed there.
 *
 * contextReader(...).read() → { used, window, model }, with window null when
 * it isn't known, or null while there is nothing to read yet. Codex's and
 * OpenCode's readers also find which conversation is theirs, and
 * .conversation() gives that id (null until found), so nobody repeats the query.
 * .find() looks for it now, without Codex's 5 s pause after an empty look.
 */
export function contextReader({ cli, repo, chat, auth, dir }) {
  if (cli === "claude") return claudeReader(claudeStatusFile(dir, chat.id));
  if (cli === "codex") return codexReader(repo, chat, auth);
  return opencodeReader(repo, chat);
}

const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 && v !== null && v !== "" ? Number(v) : null);

/** Reads `file` through `parse` again only when its size or time changed. */
function cached(parse) {
  let key = null;
  let value = null;
  return (file, ...more) => {
    const st = statSync(file, { throwIfNoEntry: false });
    if (!st) return null;
    const k = `${file}\n${st.size}\n${st.mtimeMs}\n${more.join("\n")}`;
    if (k !== key) {
      value = parse(file);
      key = k;
    }
    return value;
  };
}

function claudeReader(file) {
  const read = cached((f) => {
    const s = JSON.parse(readFileSync(f, "utf8"));
    const c = s.context_window ?? {};
    return { used: num(c.total_input_tokens) ?? 0, window: num(c.context_window_size), model: s.model?.id ?? null };
  });
  return {
    read: async () => read(file),
    // A conversation's count, once it's over. The file is per conversation, so a model switch keeps it.
    drop: () => rmSync(file, { force: true }),
  };
}

/**
 * The newest line of a file that `pick` accepts, searching back from the end:
 * the last 256 KiB first, then 4 MiB, then the whole file. Rollouts end with
 * large tool output often enough that the newest event isn't always near the end.
 */
function lastMatch(file, pick) {
  const { size } = statSync(file);
  for (const span of [256 * 1024, 4 * 1024 * 1024, size]) {
    const start = Math.max(0, size - span);
    const buf = Buffer.alloc(size - start);
    const fd = openSync(file, "r");
    try {
      readSync(fd, buf, 0, buf.length, start);
    } finally {
      closeSync(fd);
    }
    const lines = buf.toString("utf8").split("\n");
    if (start > 0) lines.shift(); // starts mid-line
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i]) continue;
      let o;
      try {
        o = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      const hit = pick(o);
      if (hit) return hit;
    }
    if (start === 0) break;
  }
  return null;
}

function codexReader(repo, chat, auth) {
  let thread = null;
  let lookedAt = 0;
  const read = cached((f) => {
    const info = lastMatch(f, (o) => (o.type === "event_msg" && o.payload?.type === "token_count" && o.payload.info ? o.payload.info : null));
    if (!info) return null;
    return { used: num(info.last_token_usage?.total_tokens) ?? 0, window: num(info.model_context_window) };
  });
  const look = async () => {
    lookedAt = Date.now();
    const provider = auth?.kind === "ica" ? "ica" : "openai";
    thread = await codexThreadRow(repo, chat.id ? { id: chat.id } : { sinceMs: chat.since, provider });
  };
  return {
    conversation: () => thread?.id ?? null,
    rolloutPath: () => thread?.rolloutPath ?? null,
    // Looks for the thread now, whatever the last look found; for the last try before the session closes.
    find: look,
    async read() {
      // The thread appears once something is typed; look again every 5 s until then.
      if (!thread?.rolloutPath && Date.now() - lookedAt >= 5000) await look();
      if (!thread?.rolloutPath) return null;
      const usage = read(thread.rolloutPath);
      return usage && { ...usage, model: thread.model ?? auth?.model ?? null };
    },
    drop() {},
  };
}

function opencodeReader(repo, chat) {
  const data = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "opencode");
  const db = join(data, "opencode.db");
  // The database changes in its write-ahead log first, so its time and size are part of the key.
  const wal = () => {
    const st = statSync(`${db}-wal`, { throwIfNoEntry: false });
    return st ? `${st.size}:${st.mtimeMs}` : "";
  };
  let DatabaseSync = null;
  let sessionId = null;
  const query = (file) => {
    const conn = new DatabaseSync(file, { readOnly: true });
    try {
      // OpenCode's --continue picks up an older conversation, so it's the one
      // updated since the CLI started, not created.
      const s = conn
        .prepare("SELECT id FROM session WHERE directory IN (?, ?) AND parent_id IS NULL AND time_updated >= ? ORDER BY time_updated DESC LIMIT 1")
        .get(repo, realpathSync(repo), chat.since);
      if (!s?.id) return null;
      sessionId = String(s.id);
      for (const row of conn.prepare("SELECT data FROM message WHERE session_id = ? ORDER BY time_created DESC LIMIT 50").all(s.id)) {
        let m;
        try {
          m = JSON.parse(String(row.data));
        } catch {
          continue;
        }
        const t = m?.role === "assistant" ? m.tokens : null;
        if (!t) continue;
        const sum = (num(t.input) ?? 0) + (num(t.output) ?? 0) + (num(t.reasoning) ?? 0) + (num(t.cache?.read) ?? 0) + (num(t.cache?.write) ?? 0);
        const used = num(t.total) || sum;
        if (!used) continue;
        const model = m.modelID ? String(m.modelID) : null;
        return { used, window: model ? knownWindow(model) : null, model };
      }
      return null;
    } finally {
      conn.close();
    }
  };
  const cachedQuery = cached(query);
  const read = async () => {
    DatabaseSync ??= (await import("node:sqlite")).DatabaseSync;
    return cachedQuery(db, wal());
  };
  // Nothing throttles it (only the database's own change keeps it from querying again), so a forced look is a read.
  return { conversation: () => sessionId, find: read, read, drop() {} };
}

/**
 * A model's context window from OpenCode's cache of models.dev
 * (~/.cache/opencode/models.json): the maker's own entry if it has one, else
 * the first provider listing the same id. Null when it isn't there; ICA's own
 * model names often aren't.
 */
let modelsDev = null;
function knownWindow(model) {
  const file = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "opencode", "models.json");
  try {
    const { mtimeMs } = statSync(file);
    if (modelsDev?.mtimeMs !== mtimeMs) {
      const all = JSON.parse(readFileSync(file, "utf8"));
      const windows = new Map();
      for (const provider of ["anthropic", "openai", "google", ...Object.keys(all)]) {
        for (const [id, m] of Object.entries(all[provider]?.models ?? {})) {
          const context = num(m?.limit?.context);
          if (context && !windows.has(id)) windows.set(id, context);
        }
      }
      modelsDev = { mtimeMs, windows };
    }
    return modelsDev.windows.get(model) ?? modelsDev.windows.get(model.split("/").pop()) ?? null;
  } catch {
    return null;
  }
}
