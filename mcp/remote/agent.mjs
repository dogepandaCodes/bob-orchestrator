import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adoptShellEnv, keyFromOtherShells, shellProfile } from "../shellenv.mjs";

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

// Bob's key. Without it Bob waits for a browser sign-in, which can't finish on a host with no
// browser, so a key exported only in another shell's profile (~/.zshrc on a bash host, say) is
// taken from there, and the app is told whether there is one and where it came from.
const loginShell = basename(process.env.SHELL || "") || "sh";
let keyFrom = process.env.BOB_API_KEY ? loginShell : null;
if (!keyFrom) {
  const found = await keyFromOtherShells({ log: (line) => note(`[remote] ${line}`) });
  if (found) {
    process.env.BOB_API_KEY = found.key;
    keyFrom = found.shell;
  } else note(`[remote] BOB_API_KEY is not exported in ${shellProfile(loginShell)} (the login shell is ${loginShell}): Bob can't sign in here`);
}
say("bobKey", { set: Boolean(keyFrom), shell: loginShell, from: keyFrom });
// The bridge, the terminal host and Bob's panes inherit this: they run on a remote host.
process.env.ORCHESTRATOR_REMOTE = "1";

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

const PTY = join(SERVER_DIR, "node_modules", "node-pty");
const BUILT = join(PTY, "build", "Release", "pty.node");
const ptyVersion = (dir) => {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  } catch {
    return null;
  }
};

/**
 * A pty.node an earlier copy of the server built on this host, for the same
 * node-pty: a Node-API build loads in any Node, so an update needn't rebuild.
 */
function reuseBuild() {
  const servers = dirname(SERVER_DIR);
  const mine = ptyVersion(PTY);
  let others = [];
  try {
    others = readdirSync(servers)
      .map((name) => join(servers, name))
      .filter((dir) => dir !== SERVER_DIR && existsSync(join(dir, "node_modules", "node-pty", "build", "Release", "pty.node")))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  } catch {
    return false;
  }
  for (const dir of others) {
    if (ptyVersion(join(dir, "node_modules", "node-pty")) !== mine) continue;
    try {
      mkdirSync(dirname(BUILT), { recursive: true });
      copyFileSync(join(dir, "node_modules", "node-pty", "build", "Release", "pty.node"), BUILT);
    } catch {
      continue;
    }
    if (!ptyError()) return true;
    rmSync(BUILT, { force: true });
  }
  return false;
}

/** The newest Python 3.8 or later on the PATH (node-gyp's minimum; RHEL 8's python3 is 3.6), or null. */
function python() {
  for (const name of ["python3.14", "python3.13", "python3.12", "python3.11", "python3.10", "python3.9", "python3.8", "python3"]) {
    if (!has(name)) continue;
    const ok = spawnSync(name, ["-c", "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)"], { env: process.env });
    if (ok.status === 0) return name;
  }
  return null;
}

/** The bin folder of the newest gcc toolset installed (RHEL's gcc-toolset-N), or null. */
function gccToolset() {
  let names = [];
  try {
    names = readdirSync("/opt/rh").filter((n) => /^gcc-toolset-\d+$/.test(n));
  } catch {
    return null;
  }
  const bins = names
    .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()))
    .map((n) => join("/opt/rh", n, "root", "usr", "bin"))
    .filter((bin) => existsSync(join(bin, "g++")));
  return bins[0] ?? null;
}

/** npm's own node-gyp, beside this Node or the npm on the PATH, or null. */
function nodeGyp() {
  const candidates = [join(dirname(dirname(process.execPath)), "lib", "node_modules", "npm", "node_modules", "node-gyp", "bin", "node-gyp.js")];
  const npm = spawnSync("/bin/sh", ["-c", "command -v npm"], { env: process.env, encoding: "utf8" }).stdout?.trim();
  if (npm) {
    try {
      candidates.push(join(dirname(dirname(realpathSync(npm))), "node_modules", "node-gyp", "bin", "node-gyp.js"));
    } catch {
      // not a link into an npm install
    }
  }
  return candidates.find((c) => existsSync(c)) ?? null;
}

/**
 * Node's headers from this Node's own install, copied with the C++ standard
 * lowered to C++17: node-pty uses only Node-API (C headers), and Node 24's
 * gnu++20 is unknown to older compilers such as RHEL 8's gcc 8. Building
 * against them also needs no download from nodejs.org. → the folder, or null.
 */
function nodeHeaders() {
  const include = join(dirname(dirname(process.execPath)), "include");
  if (!existsSync(join(include, "node", "node_api.h")) || !existsSync(join(include, "node", "common.gypi"))) return null;
  const dir = join(SERVER_DIR, "nodedir");
  try {
    rmSync(dir, { recursive: true, force: true });
    cpSync(include, join(dir, "include"), { recursive: true });
    const gypi = join(dir, "include", "node", "common.gypi");
    writeFileSync(gypi, readFileSync(gypi, "utf8").replace(/-std=(gnu|c)\+\+2[0-9a-z]+/g, "-std=$1++17"));
    return dir;
  } catch {
    return null;
  }
}

/** The lines of a build's output that say what went wrong, without node-gyp's boilerplate. */
function buildError(output) {
  const lines = String(output)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /\berror\b[:!]|gyp ERR!/i.test(l) && !/gyp ERR! (stack|System|command|cwd|node -v|node-gyp -v|not ok)\b/.test(l));
  return lines.slice(0, 2).join(" / ").slice(0, 400);
}

/**
 * node-pty ships builds for macOS and Windows only, so on Linux it is built
 * here, once per host: an earlier copy's build is reused when it loads. The
 * build runs npm's node-gyp directly (no npm install scripts, no registry),
 * against this Node's headers at C++17, with the newest Python 3.8+ and RHEL
 * gcc toolset there are. It needs a C++ compiler, make and Python; without
 * them, chat and the Bob page still work, and dev mode says what to install.
 * A build that failed with the tools present is not tried again for an hour.
 */
function ensurePty() {
  let error = ptyError();
  if (!error) return null;
  if (reuseBuild()) return null;
  const log = join(SERVER_DIR, "pty-build.log");
  const failed = join(SERVER_DIR, ".pty-build-failed");
  if (!existsSync(join(PTY, "binding.gyp")) || !existsSync(join(PTY, "src", "unix", "pty.cc"))) {
    return "Dev mode's terminals need node-pty built on this host, but this copy of Orchestrator didn't send node-pty's source to build it from. Update Orchestrator on your computer, then reconnect.";
  }
  const toolset = gccToolset();
  const py = python();
  const gyp = nodeGyp();
  const missing = [];
  if (!toolset && !["c++", "g++"].some(has)) missing.push("g++");
  if (!has("make")) missing.push("make");
  if (!py) missing.push(has("python3") ? "Python 3.8 or later (python3 here is older)" : "python3");
  if (!gyp && !has("npm")) missing.push("npm");
  if (missing.length) {
    return (
      `Dev mode's terminals need node-pty built on this host, which needs ${missing.join(", ")}. ` +
      "Install them (Debian or Ubuntu: sudo apt install build-essential python3; RHEL or Fedora: sudo dnf install gcc-c++ make python3.12), then reconnect."
    );
  }
  let recent = false;
  try {
    recent = Date.now() - statSync(failed).mtimeMs < 60 * 60_000;
  } catch {
    // never failed
  }
  let why = "";
  if (!recent) {
    say("step", "Building terminal support on this host (first time only, about a minute)…");
    const headers = nodeHeaders();
    const env = { ...process.env, PYTHON: py, npm_config_python: py, ...(headers ? { npm_config_nodedir: headers } : {}) };
    if (toolset) Object.assign(env, { PATH: `${toolset}:${env.PATH ?? ""}`, CC: join(toolset, "gcc"), CXX: join(toolset, "g++") });
    const args = gyp ? [gyp, "rebuild", ...(headers ? [`--nodedir=${headers}`] : []), `--python=${py}`] : null;
    const run = args
      ? spawnSync(process.execPath, args, { cwd: PTY, env, encoding: "utf8", timeout: 10 * 60_000, maxBuffer: 32 * 1024 * 1024 })
      : spawnSync("npm", ["rebuild", "node-pty", "--foreground-scripts", "--no-audit", "--no-fund"], { cwd: SERVER_DIR, env, encoding: "utf8", timeout: 10 * 60_000, maxBuffer: 32 * 1024 * 1024 });
    const output = `${run.stdout ?? ""}\n${run.stderr ?? ""}\n${run.error ? run.error.message : ""}`;
    try {
      writeFileSync(log, `$ ${args ? `node ${args.join(" ")}` : "npm rebuild node-pty"}\n${toolset ? `compiler: ${toolset}\n` : ""}headers: ${headers ?? "downloaded by node-gyp"}\n\n${output}`);
    } catch {
      // the log is a convenience
    }
    error = ptyError();
    if (!error) {
      rmSync(failed, { force: true });
      return null;
    }
    why = buildError(output);
    try {
      writeFileSync(failed, `${new Date().toISOString()} ${why || error}\n`);
    } catch {
      // tried again on the next connect
    }
  } else {
    try {
      why = readFileSync(failed, "utf8").replace(/^\S+ /, "").trim();
    } catch {
      // no reason kept
    }
  }
  return `Dev mode's terminals need node-pty, and building it on this host failed (${why || error}). The build's output is in ${log}. Orchestrator tries again on a connect an hour after the last try; deleting ${failed} makes the next connect try at once.`;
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
