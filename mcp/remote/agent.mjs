import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adoptShellEnv } from "../shellenv.mjs";

/**
 * The remote end of a connection over ssh (mcp/remote/connection.mjs). The app
 * copies this code to the host and starts it there as
 * `node mcp/remote/agent.mjs <id>`, in an ssh session whose input stays open.
 *
 * It serves the same bridge as the app's own server (mcp/web/api.mjs) on a
 * Unix socket in ~/.orchestrator/remote/, mode 0600 in a 0700 folder: only
 * this user can reach it, and the app reaches it through ssh's forwarding of
 * that socket. So the MCP server, the Bob runs, the worktrees and dev mode's
 * terminals all run on the host, with its files and its tools.
 *
 * It tells the app how it is getting on in `__ORCH__ <key>=<json>` lines on
 * its output. It stops when its input closes (the app disconnected, or the
 * connection dropped); the terminal host it started stays, as it does
 * locally, so dev mode carries on after a reconnect.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = resolve(HERE, "..", "..");
const say = (key, value) => process.stdout.write(`__ORCH__ ${key}=${JSON.stringify(value)}\n`);
const note = (line) => process.stderr.write(`${line}\n`);

const id = process.argv[2] ?? "";
if (!/^[a-f0-9]{8,32}$/.test(id)) {
  say("error", "The agent needs its connection id.");
  process.exit(2);
}

// ssh runs this from a non-interactive shell, which skips ~/.bashrc: nvm, Bob and BOB_API_KEY usually live there.
await adoptShellEnv({ log: note });

const HOME = process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator");

/* ------------------------------------------------------------- node-pty */

const require = createRequire(import.meta.url);

function ptyError() {
  try {
    require("node-pty");
    return null;
  } catch (e) {
    return String(e?.message ?? e).split("\n")[0];
  }
}

const has = (cmd) => spawnSync("/bin/sh", ["-c", 'command -v "$1"', "sh", cmd], { env: process.env }).status === 0;

/**
 * node-pty ships builds for macOS and Windows only, so on Linux it is built
 * here, once per copy of the server. That needs a C++ compiler, make and
 * Python; without them, chat and the Bob page still work, and dev mode says
 * what to install. A build that failed with the tools present is not tried
 * again for an hour.
 */
function ensurePty() {
  let error = ptyError();
  if (!error) return null;
  const missing = [["c++", "g++"], ["make"], ["python3"]].filter((alts) => !alts.some(has)).map((alts) => alts.at(-1));
  if (!has("npm")) missing.push("npm");
  const log = join(SERVER_DIR, "pty-build.log");
  const failed = join(SERVER_DIR, ".pty-build-failed");
  if (missing.length) {
    return (
      `Dev mode's terminals need node-pty built on this host, which needs ${missing.join(", ")}. ` +
      "Install them (Debian or Ubuntu: sudo apt install build-essential python3; RHEL or Fedora: sudo dnf install gcc-c++ make python3), then reconnect."
    );
  }
  let recent = false;
  try {
    recent = Date.now() - statSync(failed).mtimeMs < 60 * 60_000;
  } catch {
    // never failed
  }
  if (!recent) {
    say("step", "Building terminal support on this host (first time only, about a minute)…");
    const run = spawnSync("npm", ["rebuild", "node-pty", "--foreground-scripts", "--no-audit", "--no-fund"], {
      cwd: SERVER_DIR,
      env: process.env,
      encoding: "utf8",
      timeout: 10 * 60_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    try {
      writeFileSync(log, `${run.stdout ?? ""}\n${run.stderr ?? ""}\n${run.error ? run.error.message : ""}`);
    } catch {
      // the log is a convenience
    }
    error = ptyError();
    if (!error) {
      rmSync(failed, { force: true });
      return null;
    }
    try {
      writeFileSync(failed, `${new Date().toISOString()} ${error}\n`);
    } catch {
      // tried again on the next connect
    }
  }
  return `Dev mode's terminals need node-pty, and building it on this host failed (${error}). The build's output is in ${log}. Orchestrator tries again on a connect an hour after the last try.`;
}

const ptyMissing = ensurePty();
if (ptyMissing) {
  process.env.ORCHESTRATOR_PTY_MISSING = ptyMissing;
  note(`[remote] ${ptyMissing}`);
}
say("pty", !ptyMissing);

/* --------------------------------------------------------------- serving */

// A socket's path must fit in 104 bytes (108 on Linux), and ssh checks the same: a long home gets a private folder in /tmp.
let runDir = join(HOME, "remote");
if (Buffer.byteLength(join(runDir, `${id}.sock`)) > 100) runDir = mkdtempSync("/tmp/orchestrator-remote-");
mkdirSync(runDir, { recursive: true, mode: 0o700 });
chmodSync(runDir, 0o700);
const sock = join(runDir, `${id}.sock`);
const ownTmp = runDir.startsWith("/tmp/");

// Until the user chooses a project, the MCP server works in an empty folder named for what to do.
const start = join(HOME, "Choose a project");
mkdirSync(start, { recursive: true });

const { createApi } = await import("../web/api.mjs");
// The socket's mode is the check: only this user can connect, through their own ssh login.
const api = createApi({ cwd: start, log: note, trusted: () => true, remote: false });
const server = http.createServer((req, res) => {
  if (api.handle(req, res)) return;
  res.statusCode = 404;
  res.end();
});
server.on("upgrade", (req, socket, head) => {
  if (!api.upgrade(req, socket, head)) socket.destroy();
});

let stopping = false;
function stop(why) {
  if (stopping) return;
  stopping = true;
  note(`[remote] stopping: ${why}`);
  api.retire();
  server.close();
  server.closeAllConnections?.();
  rmSync(ownTmp ? runDir : sock, { recursive: true, force: true });
  // The MCP server finishes what it has in hand on its own once its input closes.
  setTimeout(() => process.exit(0), 500).unref();
}

if (existsSync(sock)) rmSync(sock, { force: true });
server.on("error", (e) => {
  say("error", `The server could not listen on ${sock}: ${e.message}`);
  process.exit(1);
});
const oldMask = process.umask(0o077);
server.listen(sock, () => {
  process.umask(oldMask);
  chmodSync(sock, 0o600);
  say("ready", { socket: sock, pty: !ptyMissing, node: process.version, platform: process.platform });
});

process.stdin.on("data", () => {});
process.stdin.on("end", () => stop("the connection closed"));
process.stdin.on("error", () => stop("the connection broke"));
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGHUP", () => stop("SIGHUP"));
