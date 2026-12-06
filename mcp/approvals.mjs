import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The user's say on what the orchestrator does outside this machine (a push,
 * a pull request). A tool asks with askUser(), which writes a request to
 * ~/.orchestrator/approvals/ and waits; the bridge lists the requests for the
 * page (listApprovals) and writes the user's answer (decide). A file, because
 * the asking server may be any copy: the web copy under the chat, or a dev-mode
 * copy under the orchestrator CLI. The model never sees a way to answer.
 *
 * Only clients the app drives wait for the app: the web bridge, whose page is
 * the chat, and dev mode, whose CLI runs with its team's tools pre-allowed.
 * Any other MCP client (Claude Code from .mcp.json) asks its user itself,
 * before it calls a tool, so the call goes ahead.
 */

const HOME = process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator");
export const APPROVALS_DIR = join(HOME, "approvals");
const ID = /^[a-f0-9]{16}$/;
const WAIT_MS = 10 * 60_000;
const POLL_MS = 400;

let client = null;
/** The MCP client's name, from initialize. */
export function setClient(name) {
  client = typeof name === "string" ? name : null;
}

/** Whether the user answers in the app, rather than in the MCP client's own permission prompt. */
export const answeredInApp = () => client === "orchestrator-web" || Boolean(process.env.ORCHESTRATOR_TEAM);

const requestFile = (id) => join(APPROVALS_DIR, `${id}.json`);
const decisionFile = (id) => join(APPROVALS_DIR, `${id}.decision`);

function writeAtomic(path, data) {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data, { mode: 0o600 });
  renameSync(tmp, path);
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

const abortError = () => Object.assign(new Error("Cancelled"), { name: "AbortError" });

/**
 * Asks the user. `request`: { action, title, summary, details?: [{ label, value }],
 * items?: { label, list: string[] }, body?, warning?, repo }, all shown as text.
 * → { allowed, by: "app" | "client", reason? }. Rejects with an AbortError when
 * `signal` aborts (the chat's Stop), withdrawing the request.
 */
export async function askUser(request, { signal, waitMs = WAIT_MS } = {}) {
  if (!answeredInApp()) return { allowed: true, by: "client" };
  mkdirSync(APPROVALS_DIR, { recursive: true, mode: 0o700 });
  const id = randomBytes(8).toString("hex");
  const created = Date.now();
  writeAtomic(requestFile(id), `${JSON.stringify({ ...request, id, pid: process.pid, created, expires: created + waitMs })}\n`);
  const withdraw = () => {
    rmSync(requestFile(id), { force: true });
    rmSync(decisionFile(id), { force: true });
  };
  try {
    while (Date.now() - created < waitMs) {
      if (signal?.aborted) throw abortError();
      let decision = null;
      try {
        decision = JSON.parse(readFileSync(decisionFile(id), "utf8"));
      } catch {
        // not answered yet
      }
      if (decision) return decision.allow === true ? { allowed: true, by: "app" } : { allowed: false, by: "app", reason: "The user didn't allow it." };
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    return { allowed: false, by: "app", reason: `Nobody answered in Orchestrator within ${Math.round(waitMs / 60_000)} minutes.` };
  } finally {
    withdraw();
  }
}

/** The requests waiting for an answer, oldest first; ones whose asker has gone, or that expired, are cleared. */
export function listApprovals() {
  let names;
  try {
    names = readdirSync(APPROVALS_DIR);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const m = /^([a-f0-9]{16})\.json$/.exec(name);
    if (!m) continue;
    let req;
    try {
      req = JSON.parse(readFileSync(join(APPROVALS_DIR, name), "utf8"));
    } catch {
      continue;
    }
    if (Date.now() > Number(req.expires) || !alive(Number(req.pid))) {
      rmSync(join(APPROVALS_DIR, name), { force: true });
      rmSync(decisionFile(m[1]), { force: true });
      continue;
    }
    const { pid: _pid, ...shown } = req;
    out.push(shown);
  }
  return out.sort((a, b) => a.created - b.created);
}

/** The user's answer to request `id`. → false when no such request is waiting. */
export function decide(id, allow) {
  if (!ID.test(String(id))) return false;
  try {
    readFileSync(requestFile(id));
  } catch {
    return false;
  }
  writeAtomic(decisionFile(id), `${JSON.stringify({ allow: allow === true, at: Date.now() })}\n`);
  return true;
}
