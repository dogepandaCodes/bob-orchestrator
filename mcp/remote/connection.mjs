import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { NODE, NODE_ENV } from "../node.mjs";
import { serverArchive, serverBundle } from "./bundle.mjs";
import { parseDestination, sshHosts } from "./sshconfig.mjs";

/**
 * Working on another machine over ssh, the way VS Code's Remote-SSH does: the
 * page stays here, and everything that touches the repository runs on the
 * host. The bridge (mcp/web/api.mjs) sends its /bob-api requests there once a
 * connection is up; sign-in and the chat's providers stay on this machine.
 *
 * A connection is the system's own `ssh`, so ~/.ssh/config, keys, the agent,
 * ProxyJump and known_hosts all apply as they do in a terminal:
 *
 * 1. A master connection (`ssh -M -S <control socket> -N`). Anything ssh asks
 *    (password, passphrase, an unknown host's key) goes through
 *    mcp/remote/askpass.mjs to the page. Everything after it reuses this login.
 * 2. A probe (`sh -s`): the host's system, home, and the Node.js, git and Bob
 *    its login shell finds.
 * 3. The first time for this version of the code: the server is copied to
 *    ~/.orchestrator/server/<version> (mcp/remote/bundle.mjs).
 * 4. The agent (mcp/remote/agent.mjs), started in a session whose input stays
 *    open, serves the bridge on a Unix socket on the host.
 * 5. That socket is forwarded to one here (`ssh -O forward -L`), and the bridge
 *    sends the page's requests to it (mcp/remote/proxy.mjs).
 *
 * Disconnecting ends the agent and the master. Dev mode's terminal host on the
 * host outlives them, as it outlives a restart here, so a reconnect finds its
 * session again.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ASKPASS = join(HERE, "askpass.mjs");
const MIN_NODE = [22, 15];
// The agent starts on 22.15, but Bob Shell needs 24, so that is what to install. nvm's default is
// what a new login shell (and so the agent) gets; `nvm install` alone changes only the current one.
const NODE_ADVICE = "Install Node.js 24 or newer there, which Bob Shell needs (with nvm: nvm install 24, then nvm alias default 24), then connect again.";
const MARK = "__ORCH__ ";
const RECENT_MAX = 8;
// A path that may sit inside a double-quoted remote command: no quote, backslash, $, backtick or !.
const SAFE_PATH = /^[A-Za-z0-9_\-./+@~%:, ]+$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tail = (text, n = 1200) => (text.length > n ? `…${text.slice(-n)}` : text).trim();

/** What ssh's own stderr says, made into something to act on. */
export function explainSshFailure(stderr, host) {
  const s = String(stderr ?? "");
  if (/Could not resolve hostname/i.test(s)) return `Couldn't find ${host}. Check the name, or your VPN.`;
  if (/Host key verification failed/i.test(s)) return `${host}'s key wasn't accepted, so ssh stopped. If the host was rebuilt, remove its old key with: ssh-keygen -R ${host}`;
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(s)) return `${host}'s key has changed since you last connected. If you expected that, remove the old key with: ssh-keygen -R ${host}`;
  if (/Permission denied/i.test(s)) return `${host} refused the login. Check the user name and your key or password.`;
  if (/Connection refused/i.test(s)) return `${host} refused the connection: no ssh server is listening on that port.`;
  if (/timed out/i.test(s)) return `${host} didn't answer. Check the name, the port, and your VPN.`;
  if (/No route to host|Network is unreachable/i.test(s)) return `There's no network route to ${host}. Check your connection or VPN.`;
  if (/forwarding.*(disabled|prohibited)|administratively prohibited|open failed/i.test(s)) {
    return `${host} doesn't allow forwarding a socket over ssh, which Orchestrator needs (AllowStreamLocalForwarding in its sshd_config).`;
  }
  return null;
}

/** "v22.15.0" → whether it is at least MIN_NODE. */
export function nodeIsRecent(version) {
  const m = /^v?(\d+)\.(\d+)/.exec(String(version ?? ""));
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/** `__ORCH__ key=value` lines → { key: value }; a value that is JSON is parsed. */
export function parseMarks(text) {
  const out = {};
  for (const line of String(text).split("\n")) {
    const at = line.indexOf(MARK);
    if (at === -1) continue;
    const rest = line.slice(at + MARK.length);
    const eq = rest.indexOf("=");
    if (eq <= 0) continue;
    const raw = rest.slice(eq + 1).trim();
    let value = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // plain text
    }
    out[rest.slice(0, eq)] = value;
  }
  return out;
}

/** What kind of question ssh is asking (see askpass.mjs). */
export function promptKind(text, kind) {
  if (kind === "none") return "notice";
  if (kind === "confirm") return "confirm";
  if (/\(yes\/no(\/\[fingerprint\])?\)\??\s*$/i.test(String(text).trim())) return "yesno";
  return "secret";
}

/** The probe, run by `sh -s` on the host. Its login shell's PATH is taken first, where nvm and Bob usually are. */
function probeScript(version) {
  return `
D="$HOME/.orchestrator/server/${version}"
LP=$("\${SHELL:-/bin/sh}" -ilc 'echo "__ORCH_PATH__=$PATH"' </dev/null 2>/dev/null | sed -n 's/^.*__ORCH_PATH__=//p' | tail -n 1)
[ -n "$LP" ] && PATH="$LP:$PATH"
export PATH
N=$(command -v node 2>/dev/null)
echo "${MARK}os=$(uname -s)"
echo "${MARK}arch=$(uname -m)"
echo "${MARK}home=$HOME"
echo "${MARK}hostname=$(hostname 2>/dev/null)"
echo "${MARK}node=$N"
[ -n "$N" ] && echo "${MARK}nodeVersion=$("$N" -v 2>/dev/null)"
echo "${MARK}git=$(command -v git 2>/dev/null)"
echo "${MARK}bob=$(command -v bob 2>/dev/null)"
echo "${MARK}tar=$(command -v tar 2>/dev/null)"
[ -f "$D/mcp/remote/agent.mjs" ] && echo "${MARK}installed=1"
exit 0
`;
}

/** A command for the host's login shell, whatever it is: `sh -c '<script>'`, the script free of quotes and the rest. */
function remoteSh(script) {
  if (/['\\!`]/.test(script)) throw new Error("A remote command can't hold quotes or backslashes.");
  return `sh -c '${script}'`;
}

function idle() {
  return { target: "local", phase: "idle", host: null, step: null, prompt: null, error: null, detail: null, info: null, connectedAt: null };
}

/**
 * `log(line)`: where ssh's and the host's notes go. `home`: the folder for the
 * control sockets and the recent hosts (~/.orchestrator). `ssh`: the program,
 * ORCHESTRATOR_SSH or `ssh` on the PATH.
 * → { state(), hosts(), connect(input), answer(id, value), disconnect(), target(), shutdown() }
 */
const SHELL_NAME = /^[A-Za-z0-9._-]{1,32}$/;

/** The agent's word on Bob's key: { set, shell (the login shell's name), from (the shell whose profile had it, or null) }. Never the key. */
export function bobKeyInfo(m) {
  const name = (v) => (typeof v === "string" && SHELL_NAME.test(v) ? v : null);
  return { set: m?.set === true, shell: name(m?.shell) ?? "sh", from: m?.set === true ? name(m?.from) : null };
}

export function createRemote({ log = () => {}, home = process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator"), ssh = process.env.ORCHESTRATOR_SSH || "ssh" } = {}) {
  const recentFile = join(home, "remote.json");
  // The control and forwarded sockets. A socket's path must fit in 104 bytes (macOS), and ssh adds
  // 17 to the control socket's while making it: a long home gets a private folder in /tmp instead.
  let dir = join(home, "ssh");
  let ownTmp = false;
  if (Buffer.byteLength(dir) > 60) {
    dir = mkdtempSync("/tmp/orchestrator-ssh-");
    ownTmp = true;
  }
  let state = idle();
  let conn = null;
  // Every connection not yet torn down, so quitting ends their ssh processes even mid-teardown.
  const open = new Set();
  let exitHook = null;

  const set = (patch) => {
    state = { ...state, ...patch };
  };

  const readRecent = () => {
    try {
      const list = JSON.parse(readFileSync(recentFile, "utf8"))?.recent;
      return Array.isArray(list) ? list.filter((h) => typeof h === "string").slice(0, RECENT_MAX) : [];
    } catch {
      return [];
    }
  };
  const remember = (host) => {
    try {
      mkdirSync(home, { recursive: true });
      writeFileSync(recentFile, `${JSON.stringify({ recent: [host, ...readRecent().filter((h) => h !== host)].slice(0, RECENT_MAX) }, null, 2)}\n`);
    } catch (e) {
      log(`[remote] recent hosts not saved: ${e.message}`);
    }
  };

  /* ------------------------------------------------------------ ssh runs */

  const baseArgs = (c) => [...(c.port ? ["-p", String(c.port)] : []), "-o", `ControlPath=${c.ctl}`];

  function sshEnv(c) {
    return {
      ...process.env,
      SSH_ASKPASS: c.askpass,
      // Every question goes to askpass, even with no display (OpenSSH 8.4 and later).
      SSH_ASKPASS_REQUIRE: "force",
      ORCHESTRATOR_ASKPASS_SOCK: c.askSock,
      ORCHESTRATOR_ASKPASS_TOKEN: c.token,
    };
  }

  /** One run through the master connection. → { code, stdout, stderr } */
  function run(c, args, { input, timeout = 60_000 } = {}) {
    return new Promise((done, fail) => {
      const proc = spawn(ssh, [...baseArgs(c), "-o", "ControlMaster=no", "-T", ...args], { env: sshEnv(c), stdio: ["pipe", "pipe", "pipe"] });
      c.children.add(proc);
      let stdout = "";
      let stderr = "";
      proc.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
      proc.stderr.setEncoding("utf8").on("data", (d) => (stderr = (stderr + d).slice(-8000)));
      const timer = timeout ? setTimeout(() => proc.kill(), timeout) : null;
      proc.on("error", (e) => {
        clearTimeout(timer);
        c.children.delete(proc);
        fail(e);
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        c.children.delete(proc);
        done({ code, stdout, stderr });
      });
      proc.stdin.on("error", () => {});
      proc.stdin.end(input);
    });
  }

  /* ---------------------------------------------------- the user's answers */

  function startAskpass(c) {
    c.askSock = join(dir, `${c.id}.ask`);
    c.askpass = join(dir, "askpass.sh");
    // A script, since SSH_ASKPASS names one program: this app's Node running askpass.mjs.
    const runAsNode = NODE_ENV.ELECTRON_RUN_AS_NODE ? "ELECTRON_RUN_AS_NODE=1 " : "";
    const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
    writeFileSync(c.askpass, `#!/bin/sh\n${runAsNode}exec ${q(NODE)} ${q(ASKPASS)} "$@"\n`, { mode: 0o700 });
    chmodSync(c.askpass, 0o700);
    c.prompts = new Map();
    c.askServer = net.createServer((s) => {
      let buffer = "";
      s.setEncoding("utf8");
      s.on("error", () => {});
      s.on("data", (chunk) => {
        if (buffer === null) return;
        buffer += chunk;
        const nl = buffer.indexOf("\n");
        if (nl === -1) return;
        let msg = null;
        try {
          msg = JSON.parse(buffer.slice(0, nl));
        } catch {
          // dropped below
        }
        buffer = null;
        if (!msg || msg.token !== c.token || conn !== c) return s.destroy();
        const prompt = { id: randomBytes(6).toString("hex"), text: String(msg.prompt ?? "").trim(), kind: promptKind(msg.prompt, msg.kind) };
        c.prompts.set(prompt.id, s);
        set({ prompt });
        s.on("close", () => {
          c.prompts.delete(prompt.id);
          if (state.prompt?.id === prompt.id) set({ prompt: null });
        });
      });
    });
    return new Promise((done, fail) => {
      rmSync(c.askSock, { force: true });
      c.askServer.once("error", fail);
      c.askServer.listen(c.askSock, () => {
        chmodSync(c.askSock, 0o600);
        done();
      });
    });
  }

  /* -------------------------------------------------------- the connection */

  async function establish(c) {
    // After each wait: a disconnect or a newer connect while waiting ends this one.
    const alive = () => {
      if (conn !== c) throw new Error("Cancelled.");
    };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    await startAskpass(c);

    // 1. The master connection.
    set({ step: `Connecting to ${c.host}…` });
    let masterErr = "";
    const master = spawn(
      ssh,
      [
        ...baseArgs(c),
        "-M",
        "-N",
        "-T",
        "-o", "ControlMaster=yes",
        "-o", "ControlPersist=no",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=4",
        "-o", "ConnectTimeout=20",
        "-o", "StreamLocalBindUnlink=yes",
        "-o", "ExitOnForwardFailure=no",
        "--",
        c.destination,
      ],
      { env: sshEnv(c), stdio: ["ignore", "ignore", "pipe"] },
    );
    c.master = master;
    c.children.add(master);
    master.stderr.setEncoding("utf8").on("data", (d) => (masterErr = (masterErr + d).slice(-8000)));
    let masterGone = null;
    const masterExit = new Promise((done) => {
      master.on("error", (e) => {
        masterGone = e.code === "ENOENT" ? "There's no ssh program on this machine." : e.message;
        done();
      });
      master.on("exit", (code, signal) => {
        masterGone ??= explainSshFailure(masterErr, c.host) ?? `ssh stopped (${signal ?? `exit ${code}`}).`;
        done();
      });
    });
    master.on("exit", () => {
      c.children.delete(master);
      if (conn === c && state.phase === "connected") lost(c, `The connection to ${c.host} closed. ${tail(masterErr, 300)}`.trim());
    });

    // Ready once the control socket answers; ssh makes it only after the login succeeded.
    for (;;) {
      alive();
      if (c.declined) throw new Error("You cancelled the login.");
      if (masterGone) throw Object.assign(new Error(masterGone), { detail: tail(masterErr) });
      const check = await Promise.race([run(c, ["-O", "check", "--", c.destination], { timeout: 10_000 }).catch(() => null), masterExit.then(() => null)]);
      if (check?.code === 0) break;
      await Promise.race([sleep(500), masterExit]);
    }

    // 2. What the host has.
    set({ step: `Checking ${c.host}…` });
    const { version } = serverBundle();
    const probe = await run(c, ["--", c.destination, "sh -s"], { input: probeScript(version), timeout: 45_000 });
    alive();
    const info = parseMarks(probe.stdout);
    if (!info.os) throw Object.assign(new Error(`Couldn't look around on ${c.host}.`), { detail: tail(probe.stderr || probe.stdout) });
    if (!/^(Linux|Darwin)$/.test(info.os)) throw new Error(`${c.host} runs ${info.os}; Orchestrator works on Linux and macOS hosts.`);
    if (!info.node) {
      throw new Error(`${c.host} has no Node.js. ${NODE_ADVICE}`);
    }
    if (!nodeIsRecent(info.nodeVersion)) {
      throw new Error(`${c.host} has Node.js ${info.nodeVersion || "of an unknown version"}; Orchestrator needs ${MIN_NODE.join(".")} or newer. ${NODE_ADVICE}`);
    }
    if (!SAFE_PATH.test(info.node)) throw new Error(`Node.js on ${c.host} is at a path Orchestrator can't start safely: ${info.node}`);
    if (!info.tar) throw new Error(`${c.host} has no tar, which copying the server needs.`);
    set({
      info: {
        os: info.os,
        arch: info.arch,
        hostname: info.hostname || null,
        home: info.home,
        node: info.nodeVersion,
        git: Boolean(info.git),
        bob: Boolean(info.bob),
        version,
        pty: null,
        bobKey: null,
      },
    });

    // 3. The server, once per version.
    const base = `"$HOME/.orchestrator/server"`;
    if (info.installed !== 1) {
      set({ step: `Copying Orchestrator's server to ${c.host} (first time for this version)…` });
      const install = await run(
        c,
        [
          "--",
          c.destination,
          remoteSh(
            `umask 077 && B=${base} && mkdir -p "$B" && rm -rf "$B/${version}.partial" && mkdir "$B/${version}.partial" && ` +
              `tar -xzf - -C "$B/${version}.partial" && rm -rf "$B/${version}" && mv "$B/${version}.partial" "$B/${version}"`,
          ),
        ],
        { input: serverArchive(), timeout: 5 * 60_000 },
      );
      alive();
      if (install.code !== 0) throw Object.assign(new Error(`Copying the server to ${c.host} failed.`), { detail: tail(install.stderr) });
    }

    // 4. The agent, in a session that stays open.
    set({ step: `Starting Orchestrator on ${c.host}…` });
    const agent = spawn(
      ssh,
      [...baseArgs(c), "-o", "ControlMaster=no", "-T", "--", c.destination, remoteSh(`exec "${info.node}" ${base}/${version}/mcp/remote/agent.mjs ${c.id}`)],
      { env: sshEnv(c), stdio: ["pipe", "pipe", "pipe"] },
    );
    c.agent = agent;
    c.children.add(agent);
    agent.stdin.on("error", () => {});
    let agentErr = "";
    const ready = new Promise((done, fail) => {
      createInterface({ input: agent.stdout }).on("line", (line) => {
        const m = parseMarks(line);
        if (typeof m.step === "string" && conn === c && state.phase === "connecting") set({ step: m.step.replace("this host", c.host) });
        if (typeof m.pty === "boolean") set({ info: { ...state.info, pty: m.pty } });
        if (m.bobKey && typeof m.bobKey === "object") set({ info: { ...state.info, bobKey: bobKeyInfo(m.bobKey) } });
        if (typeof m.error === "string") fail(new Error(m.error));
        if (m.ready && typeof m.ready === "object") done(m.ready);
      });
      agent.on("exit", (code, signal) =>
        fail(Object.assign(new Error(`Orchestrator stopped on ${c.host} before it was ready (${signal ?? `exit ${code}`}).`), { detail: tail(agentErr) })),
      );
      agent.on("error", fail);
    });
    createInterface({ input: agent.stderr }).on("line", (line) => {
      agentErr = `${agentErr}${line}\n`.slice(-8000);
      log(`[remote ${c.host}] ${line}`);
    });
    agent.on("exit", () => {
      c.children.delete(agent);
      if (conn === c && state.phase === "connected") lost(c, `Orchestrator stopped on ${c.host}. ${tail(agentErr, 300)}`.trim());
    });
    const remote = await ready;
    alive();
    if (typeof remote.socket !== "string" || remote.socket.includes(":")) throw new Error(`The server on ${c.host} gave a socket path ssh can't forward.`);

    // 5. Its socket, forwarded to one here.
    c.localSock = join(dir, `${c.id}.sock`);
    rmSync(c.localSock, { force: true });
    const fwd = await run(c, ["-O", "forward", "-L", `${c.localSock}:${remote.socket}`, "--", c.destination], { timeout: 20_000 });
    alive();
    if (fwd.code !== 0) throw Object.assign(new Error(explainSshFailure(fwd.stderr, c.host) ?? `Forwarding to ${c.host} failed.`), { detail: tail(fwd.stderr) });
    const answer = await ping(c.localSock);
    alive();
    if (!answer) throw new Error(`The forwarded connection to ${c.host} doesn't answer. ${explainSshFailure("forwarding prohibited", c.host)}`);
  }

  /** Whether the bridge behind `socketPath` answers. */
  function ping(socketPath) {
    return new Promise((done) => {
      const req = http.request({ socketPath, path: "/bob-api/dev", method: "GET", headers: { host: "localhost" }, timeout: 15_000 }, (res) => {
        res.resume();
        done(res.statusCode === 200);
      });
      req.on("timeout", () => req.destroy());
      req.on("error", () => done(false));
      req.end();
    });
  }

  /* ------------------------------------------------------------- endings */

  function killAll(c) {
    for (const proc of c.children) {
      try {
        proc.kill("SIGTERM");
      } catch {
        // gone
      }
    }
  }

  /**
   * Ends a connection at once: the agent's input closes, and the master, on
   * SIGTERM, closes its control socket and forwarding; the host's sshd then
   * ends the agent's session, which stops the agent.
   */
  function teardown(c) {
    for (const s of c.prompts?.values() ?? []) s.destroy();
    c.askServer?.close();
    try {
      c.agent?.stdin.end();
    } catch {
      // gone
    }
    killAll(c);
    for (const f of [c.askSock, c.localSock, c.ctl]) if (f) rmSync(f, { force: true });
    open.delete(c);
  }

  function lost(c, why) {
    log(`[remote] ${why}`);
    set({ phase: "lost", step: null, prompt: null, error: why, detail: null });
    teardown(c);
  }

  /* ----------------------------------------------------------- the API */

  async function connect(input) {
    const { destination, port } = parseDestination(input);
    if (state.phase === "connecting") throw new Error("Already connecting. Cancel that first.");
    const previous = conn;
    const wasRemote = state.target === "remote";
    if (previous) {
      conn = null;
      teardown(previous);
    }
    const host = String(input).trim();
    const c = {
      id: randomBytes(6).toString("hex"),
      token: randomBytes(16).toString("hex"),
      host,
      destination,
      port,
      ctl: join(dir, `${randomBytes(6).toString("hex")}.ctl`),
      children: new Set(),
    };
    conn = c;
    open.add(c);
    if (!exitHook) {
      // Quitting abruptly still ends the ssh processes this started.
      exitHook = () => {
        for (const o of open) killAll(o);
      };
      process.on("exit", exitHook);
    }
    // While connecting, requests keep going where they went: here, or (reconnecting) nowhere.
    set({ ...idle(), target: wasRemote ? "remote" : "local", phase: "connecting", host, step: `Connecting to ${host}…` });
    log(`[remote] connecting to ${host}`);
    establish(c).then(
      () => {
        if (conn !== c) return;
        remember(host);
        log(`[remote] connected to ${host}`);
        set({ target: "remote", phase: "connected", step: null, prompt: null, error: null, detail: null, connectedAt: Date.now() });
      },
      (e) => {
        if (conn !== c) return;
        conn = null;
        log(`[remote] ${host}: ${e.message}`);
        set({ phase: "failed", step: null, prompt: null, error: e.message, detail: e.detail || null });
        teardown(c);
      },
    );
    return state;
  }

  function answer(id, value) {
    const s = conn?.prompts?.get(String(id));
    if (!s) throw new Error("That question is no longer open.");
    const cancel = value === null || value === undefined;
    // ssh then tries the next way in, or gives up with "Permission denied": either way, the user said no.
    if (cancel && state.prompt?.kind !== "notice") conn.declined = true;
    s.end(`${JSON.stringify(cancel ? { cancel: true } : { answer: String(value) })}\n`);
    conn.prompts.delete(String(id));
    if (state.prompt?.id === id) set({ prompt: null });
    return state;
  }

  /** Back to this machine: ends the connection (or the attempt), and requests go here again. */
  async function disconnect() {
    const c = conn;
    conn = null;
    if (c) {
      log(`[remote] disconnecting from ${c.host}`);
      teardown(c);
    }
    state = idle();
    return state;
  }

  return {
    state: () => state,
    hosts: () => ({ config: sshHosts(), recent: readRecent() }),
    connect,
    answer,
    disconnect,
    /** Where the page's requests go: null for here, { socket } for the host, { error } while it can't be reached. */
    target() {
      if (state.target !== "remote") return null;
      if (state.phase === "connected" && conn?.localSock) return { socket: conn.localSock, host: conn.host };
      return { error: state.phase === "connecting" ? `Reconnecting to ${state.host}…` : `Not connected to ${state.host}. ${state.error ?? ""}`.trim() };
    },
    shutdown: async () => {
      await disconnect();
      if (ownTmp) rmSync(dir, { recursive: true, force: true });
    },
  };
}
