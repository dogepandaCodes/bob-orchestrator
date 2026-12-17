import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NODE, NODE_ENV } from "../node.mjs";

/**
 * Talking to dev mode's terminal host (mcp/term/host.mjs) over its Unix
 * socket, a named pipe on Windows — from the dev server (the page's routes
 * and WebSocket) and from the MCP server under the orchestrator's CLI (role
 * runs).
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const HOST_SCRIPT = join(HERE, "host.mjs");
const HOME = process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator");
export const HACKER_HOME = join(HOME, "hacker");
/**
 * Where the host listens. A Unix socket, its path short on purpose (it must
 * fit in 104 bytes on macOS); on Windows a named pipe, one per Orchestrator
 * home (so a test's own home gets its own host), which Node's http and net
 * reach like a socket path. A pipe goes away with the process that made it.
 */
export const pipeName = (home) => `\\\\.\\pipe\\orchestrator-term-${createHash("sha1").update(home.toLowerCase()).digest("hex").slice(0, 12)}`;
export const SOCK = process.platform === "win32" ? pipeName(HOME) : join(HOME, "term.sock");

/** A hash of the code the host runs, so a stale host is replaced when nothing is open in it. */
export function codeVersion() {
  const h = createHash("sha1");
  const files = [...readdirSync(HERE).filter((f) => f.endsWith(".mjs")).map((f) => join(HERE, f))];
  for (const f of ["bob.mjs", "bobstore.mjs", "devsessions.mjs", "multirepo.mjs", "node.mjs", "outside.mjs", "playbook.mjs", "progress.mjs", "roles.mjs", "settings.mjs"]) files.push(join(HERE, "..", f));
  for (const f of files.sort()) {
    try {
      h.update(readFileSync(f));
    } catch {
      // missing file: still a version
    }
  }
  return h.digest("hex").slice(0, 12);
}

/** A short fingerprint of an API key, to tell whether two processes hold the same one without ever carrying it: "" when the key is unset or empty. */
export function keyPrint(key) {
  return key ? createHash("sha256").update(String(key)).digest("hex").slice(0, 12) : "";
}

/** One JSON request to the host. Aborting `signal` closes it, which cancels a role run. */
export function hostRequest(method, path, body, { signal, timeout = 20_000, socket = SOCK } = {}) {
  return new Promise((done, fail) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      { socketPath: socket, path, method, headers: payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {} },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (raw += c));
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = JSON.parse(raw);
          } catch {
            // fall through
          }
          if (res.statusCode >= 400) return fail(Object.assign(new Error(parsed?.error ?? `Terminal host ${res.statusCode}`), { status: res.statusCode }));
          done(parsed);
        });
      },
    );
    const timer = timeout ? setTimeout(() => req.destroy(new Error(`The terminal host didn't answer ${path} in ${timeout / 1000} s.`)), timeout) : null;
    const onAbort = () => req.destroy(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", (e) => fail(e));
    req.on("close", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });
    req.end(payload);
  });
}

/**
 * A request the host answers as a stream of JSON lines (see /team/run):
 * each { status } line goes to `onStatus`; resolves with the { result } line.
 * The host writes a line at least every 30 s, so `idle` without one means it
 * is gone or wedged, and the request fails rather than waiting for ever.
 */
export function hostStream(path, body, { signal, socket = SOCK, onStatus = () => {}, idle = 120_000 } = {}) {
  return new Promise((done, fail) => {
    const payload = JSON.stringify(body);
    let result;
    let timer = null;
    const req = http.request(
      {
        socketPath: socket,
        path,
        method: "POST",
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(payload), accept: "application/x-ndjson" },
      },
      (res) => {
        let buf = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          arm();
          buf += chunk;
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const text = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!text) continue;
            let msg;
            try {
              msg = JSON.parse(text);
            } catch {
              continue;
            }
            if (typeof msg.status === "string") onStatus(msg.status);
            if ("result" in msg) result = msg.result;
          }
        });
        res.on("end", () => {
          if (res.statusCode >= 400) return fail(new Error(`Terminal host ${res.statusCode}`));
          // A host older than the stream answers with one plain JSON body.
          if (result === undefined) {
            try {
              result = JSON.parse(buf);
            } catch {
              return fail(new Error(`The terminal host's answer to ${path} ended before its result.`));
            }
          }
          done(result);
        });
        res.on("error", fail);
      },
    );
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => req.destroy(new Error(`The terminal host went quiet on ${path} for ${idle / 1000} s.`)), idle);
    };
    const onAbort = () => req.destroy(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("error", fail);
    req.on("close", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    });
    arm();
    req.end(payload);
  });
}

export const hostHealth = () => hostRequest("GET", "/health", undefined, { timeout: 3000 }).catch(() => null);

/**
 * The host, started if it isn't running. A host running older code, or holding
 * another BOB_API_KEY than this process now has (its Bob panes inherit the
 * key it started with), is replaced — but only when nothing is open in it, so
 * a session survives edits.
 *
 * One start at a time: opening dev mode asks for the host twice at once
 * (the open request, and the page's WebSocket), and two starts once left two
 * hosts running, one of them unreachable with a session of its own.
 */
let starting = null;
export function ensureHost() {
  starting ??= startHost().finally(() => {
    starting = null;
  });
  return starting;
}

/** Whether a running host can be kept: it has a session (never touched), or it runs this code with this key. A host too old to report `key` doesn't match. */
export function reusable(health, version, key) {
  return Boolean(health && (health.session || (health.version === version && health.key === key)));
}

/** How long a replaced host has to stop answering before the new one is started. */
export const STOP_WAIT_MS = 5000;

/** Whether the old host has stopped: nothing answers, or another process does. */
export function hostStopped(health, old) {
  return !health || health.pid !== old.pid;
}

/** Whether `health` is the new host and not the old one: another process, or one with the wanted version and key. */
export function isNewHost(health, old, version, key) {
  return Boolean(health && (health.pid !== old?.pid || (health.version === version && health.key === key)));
}

async function startHost() {
  const want = codeVersion();
  const env = { ...process.env, ...NODE_ENV };
  const wantKey = keyPrint(env.BOB_API_KEY);
  const health = await hostHealth();
  if (reusable(health, want, wantKey)) return health;
  if (health) {
    await hostRequest("POST", "/shutdown", {}).catch(() => {});
    // Until the old host has stopped answering (or another one has taken over), so it isn't taken for the new one and the new one finds the socket free.
    // By the clock: each health check can itself take up to 3 s.
    for (const deadline = Date.now() + STOP_WAIT_MS; Date.now() < deadline; ) {
      if (hostStopped(await hostHealth(), health)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  mkdirSync(HACKER_HOME, { recursive: true });
  const logFd = openSync(join(HACKER_HOME, "host.log"), "a");
  // Detached: the terminals outlive a dev-server restart.
  // windowsHide: detached on Windows would otherwise open a console window for it.
  const child = spawn(NODE, [HOST_SCRIPT], { detached: true, windowsHide: true, stdio: ["ignore", logFd, logFd], env });
  closeSync(logFd);
  // A Node that can't be started (removed by an upgrade while this process ran) is reported, not thrown at the server.
  let failed = null;
  child.on("error", (e) => (failed = e));
  child.unref();
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (failed) throw new Error(`The terminal host didn't start: ${failed.message}`);
    const h = await hostHealth();
    if (isNewHost(h, health, want, wantKey)) return h;
  }
  throw new Error(`The terminal host didn't start — see ${join(HACKER_HOME, "host.log")}.`);
}

/**
 * Hands a page's WebSocket upgrade to the host, byte for byte. The caller has
 * already checked the request is local and from this page.
 */
export async function pipeUpgrade(req, socket, head) {
  await ensureHost();
  const upstream = net.connect(SOCK);
  upstream.on("connect", () => {
    const lines = [`GET /ws HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket);
    socket.pipe(upstream);
  });
  const close = () => {
    upstream.destroy();
    socket.destroy();
  };
  upstream.on("error", close);
  socket.on("error", close);
  upstream.on("close", close);
  socket.on("close", close);
}
