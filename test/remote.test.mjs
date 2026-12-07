// Run with `pnpm test`. Covers working on a remote host over ssh (mcp/remote/): reading the ssh
// config, checking a typed host, the archive the server is copied in, the agent's progress lines,
// ssh's questions passed through askpass, and the bridge sending requests to the host. ssh itself
// is never run.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

const HERE = dirname(fileURLToPath(import.meta.url));
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "remote-")));
const realHome = process.env.ORCHESTRATOR_HOME;
process.env.ORCHESTRATOR_HOME = join(TMP, "home");
after(() => {
  if (realHome === undefined) delete process.env.ORCHESTRATOR_HOME;
  else process.env.ORCHESTRATOR_HOME = realHome;
  rmSync(TMP, { recursive: true, force: true });
});

const { parseHosts, parseDestination } = await import("../mcp/remote/sshconfig.mjs");
const { tarGz } = await import("../mcp/remote/tar.mjs");
const { ROOT, serverBundle } = await import("../mcp/remote/bundle.mjs");
const { explainSshFailure, nodeIsRecent, parseMarks, promptKind } = await import("../mcp/remote/connection.mjs");
const { createApi } = await import("../mcp/web/api.mjs");
const { listFolder } = await import("../mcp/workspace.mjs");

test("the ssh config gives each named host once, follows Include, and skips patterns", () => {
  const home = join(TMP, "sshhome");
  mkdirSync(join(home, ".ssh", "conf.d"), { recursive: true });
  writeFileSync(join(home, ".ssh", "conf.d", "work.conf"), "Host build-box\n  HostName 10.0.0.5\n  User ci\n");
  const config = [
    "# comment",
    "Host *",
    "  ServerAliveInterval 30",
    "Host dev-vm dev",
    "  HostName dev.example.com",
    "  User randy",
    "  User ignored",
    "  Port=2222",
    "Host !bastion *.internal",
    "Match host foo",
    "  User nobody",
    "Include conf.d/*.conf",
    "Host dev-vm",
    "  HostName other.example.com",
  ].join("\n");
  const hosts = parseHosts(config, { home });
  assert.deepEqual(hosts, [
    { alias: "dev-vm", hostName: "dev.example.com", user: "randy", port: "2222" },
    { alias: "dev", hostName: "dev.example.com", user: "randy", port: "2222" },
    { alias: "build-box", hostName: "10.0.0.5", user: "ci", port: null },
  ]);
});

test("a typed host is checked before it reaches ssh's arguments", () => {
  assert.deepEqual(parseDestination("dev-vm"), { destination: "dev-vm", port: null });
  assert.deepEqual(parseDestination(" randy@dev.example.com:2222 "), { destination: "randy@dev.example.com", port: 2222 });
  assert.deepEqual(parseDestination("me@[fe80::1]:22"), { destination: "me@fe80::1", port: 22 });
  assert.deepEqual(parseDestination("Randy-Yangs.Khx7GoCaZ3@host.fyre.ibm.com"), { destination: "Randy-Yangs.Khx7GoCaZ3@host.fyre.ibm.com", port: null });
  for (const bad of ["", "-oProxyCommand=touch /tmp/x", "host; rm -rf ~", "a b", "user@", "host:99999", "$(whoami)@host", "x`y`"]) {
    assert.throws(() => parseDestination(bad), Error, bad);
  }
});

test("the archive unpacks with the system's tar, modes and long paths intact", () => {
  const longDir = `${"deep/".repeat(25)}end`;
  const files = [
    { name: "a.txt", data: Buffer.from("hello\n"), mode: 0o644 },
    { name: "bin/run", data: Buffer.from("#!/bin/sh\necho hi\n"), mode: 0o755 },
    { name: `${longDir}/file.mjs`, data: Buffer.alloc(1300, 120), mode: 0o644 },
  ];
  const out = join(TMP, "untar");
  mkdirSync(out);
  writeFileSync(join(TMP, "x.tgz"), tarGz(files));
  execFileSync("tar", ["-xzf", join(TMP, "x.tgz"), "-C", out]);
  assert.equal(readFileSync(join(out, "a.txt"), "utf8"), "hello\n");
  assert.equal(statSync(join(out, "bin/run")).mode & 0o111, 0o111);
  assert.equal(readFileSync(join(out, longDir, "file.mjs")).length, 1300);
  assert.throws(() => tarGz([{ name: "../escape", data: Buffer.alloc(1) }]));
});

test("the server bundle carries the agent and its packages, and never this machine's settings", () => {
  const { version, files } = serverBundle();
  const names = new Set(files.map((f) => f.name));
  assert.match(version, /^[0-9a-f]{16}$/);
  for (const need of ["package.json", "mcp/remote/agent.mjs", "mcp/web/api.mjs", "mcp/server.mjs", "mcp/term/host.mjs", "node_modules/ws/package.json", "node_modules/node-pty/binding.gyp", "node_modules/node-pty/src/unix/pty.cc", "node_modules/node-addon-api/package.json"]) {
    assert.ok(names.has(need), need);
  }
  assert.ok(![...names].some((n) => /\.local\.json|prebuilds\/win32|third_party|\.map$/.test(n)), "nothing for other systems or this machine");
});

test("the server bundle carries every package the server side imports, so the terminal host starts on a host", () => {
  const names = new Set(serverBundle().files.map((f) => f.name));
  const imported = new Set();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name)) {
        for (const m of readFileSync(p, "utf8").matchAll(/(?:from |import\(|require\()\s*["']([^"'./][^"']*)["']/g)) {
          if (m[1].startsWith("node:")) continue;
          imported.add(m[1].match(/^(@[^/]+\/[^/]+|[^/]+)/)[1]);
        }
      }
    }
  };
  walk(join(ROOT, "mcp"));
  // Names in an AppleScript-from-JavaScript string (the Mac folder dialog), not imports.
  for (const name of ["AppKit", "stdlib"]) imported.delete(name);
  assert.ok(imported.has("@xterm/headless"));
  for (const name of imported) assert.ok(names.has(`node_modules/${name}/package.json`), `${name} is imported under mcp/ but not sent to a host`);
  const main = (name) => JSON.parse(serverBundle().files.find((f) => f.name === `node_modules/${name}/package.json`).data).main;
  for (const name of ["@xterm/headless", "@xterm/addon-serialize"]) assert.ok(names.has(`node_modules/${name}/${main(name)}`), `${name}'s main file`);
});

test("the agent's progress lines and ssh's questions are read", () => {
  assert.deepEqual(parseMarks('motd text\n__ORCH__ os=Linux\n__ORCH__ ready={"socket":"/h/s.sock"}\n__ORCH__ pty=false\nnoise'), {
    os: "Linux",
    ready: { socket: "/h/s.sock" },
    pty: false,
  });
  assert.equal(promptKind("randy@dev's password: ", ""), "secret");
  assert.equal(promptKind("Enter passphrase for key '/Users/r/.ssh/id_ed25519': ", ""), "secret");
  assert.equal(promptKind("The authenticity of host 'dev' can't be established.\nAre you sure you want to continue connecting (yes/no/[fingerprint])? ", ""), "yesno");
  assert.equal(promptKind("Allow use of key?", "confirm"), "confirm");
  assert.equal(promptKind("Confirm user presence for key ED25519-SK", "none"), "notice");
  assert.ok(nodeIsRecent("v22.15.0") && nodeIsRecent("v24.1.0") && nodeIsRecent("v26.14.0"));
  assert.ok(!nodeIsRecent("v22.14.9") && !nodeIsRecent("v20.18.0") && !nodeIsRecent(""));
  assert.match(explainSshFailure("ssh: Could not resolve hostname nope: nodename nor servname provided", "nope"), /Couldn't find nope/);
  assert.match(explainSshFailure("randy@dev: Permission denied (publickey).", "dev"), /refused the login/);
  assert.equal(explainSshFailure("something new", "dev"), null);
});

test("askpass passes ssh's question to the app and prints the answer", async () => {
  const sock = join(TMP, "ask.sock");
  const asked = [];
  let reply = { answer: "s3cret" };
  const server = net.createServer((s) => {
    s.setEncoding("utf8");
    let buf = "";
    s.on("data", (d) => {
      buf += d;
      if (!buf.includes("\n")) return;
      asked.push(JSON.parse(buf));
      s.end(`${JSON.stringify(reply)}\n`);
    });
  });
  await new Promise((r) => server.listen(sock, r));
  const ask = (prompt) =>
    new Promise((done) =>
      execFile(process.execPath, [join(HERE, "..", "mcp", "remote", "askpass.mjs"), prompt], { env: { ...process.env, ORCHESTRATOR_ASKPASS_SOCK: sock, ORCHESTRATOR_ASKPASS_TOKEN: "t0k", SSH_ASKPASS_PROMPT: "" } }, (error, stdout) =>
        done({ code: error ? error.code : 0, stdout }),
      ),
    );
  assert.deepEqual(await ask("dev's password: "), { code: 0, stdout: "s3cret\n" });
  assert.deepEqual(asked[0], { token: "t0k", prompt: "dev's password: ", kind: "" });
  reply = { cancel: true };
  assert.equal((await ask("again: ")).code, 1);
  server.close();
});

/** One request to the bridge on 127.0.0.1:port. → { status, body } */
function send(port, method, path, body) {
  return new Promise((done, fail) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      { host: "127.0.0.1", port, method, path, headers: { host: `localhost:${port}`, ...(payload ? { "content-type": "application/json" } : {}) } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => done({ status: res.statusCode, body: text ? JSON.parse(text) : null }));
      },
    );
    req.on("error", fail);
    req.end(payload);
  });
}

test("while connected, the bridge sends repository routes to the host and keeps its own here", async () => {
  // The host's bridge: a stand-in on a Unix socket, saying which path it was asked for.
  const hostSock = join(TMP, "host.sock");
  const host = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ from: "host", path: req.url, method: req.method, body: body ? JSON.parse(body) : null }));
    });
  });
  await new Promise((r) => host.listen(hostSock, r));

  let target = { socket: hostSock, host: "dev-vm" };
  const fake = {
    state: () => ({ target: "remote", phase: "connected", host: "dev-vm" }),
    hosts: () => ({ config: [{ alias: "dev-vm" }], recent: [] }),
    connect: async (h) => ({ phase: "connecting", host: h }),
    answer: () => ({}),
    disconnect: async () => ({ phase: "idle" }),
    target: () => target,
    shutdown: async () => {},
  };
  const api = createApi({ cwd: TMP, remote: fake, serverScript: join(TMP, "never-started.mjs") });
  const server = createServer((req, res) => {
    if (!api.handle(req, res)) res.end("static");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  try {
    assert.deepEqual((await send(port, "GET", "/bob-api/status")).body, { from: "host", path: "/bob-api/status", method: "GET", body: null });
    const posted = await send(port, "POST", "/bob-api/repos/select", { path: "/home/randy/app" });
    assert.deepEqual(posted.body.body, { path: "/home/randy/app" });
    // The connection's own routes and the dev server's are answered here.
    assert.equal((await send(port, "GET", "/bob-api/remote")).body.host, "dev-vm");
    assert.deepEqual((await send(port, "GET", "/bob-api/remote/hosts")).body.config, [{ alias: "dev-vm" }]);
    assert.deepEqual((await send(port, "GET", "/bob-api/dev")).body, { bridgeStale: false });
    // A host that can't be reached is said so, not silently swapped for this machine.
    target = { error: "Not connected to dev-vm." };
    const down = await send(port, "GET", "/bob-api/status");
    assert.equal(down.status, 503);
    assert.equal(down.body.error, "Not connected to dev-vm.");
  } finally {
    server.close();
    host.close();
  }
});

test("dev mode's terminal socket goes to the host's bridge, and nowhere while the host is unreachable", async () => {
  const { WebSocketServer, WebSocket } = await import("ws");
  const hostSock = join(TMP, "host-ws.sock");
  const host = createServer();
  const wss = new WebSocketServer({ noServer: true });
  host.on("upgrade", (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => ws.on("message", (m) => ws.send(`host got ${m} at ${req.url}`)));
  });
  await new Promise((r) => host.listen(hostSock, r));
  let target = { socket: hostSock, host: "dev-vm" };
  const api = createApi({ cwd: TMP, remote: { target: () => target, state: () => ({}), shutdown: async () => {} } });
  const server = createServer((req, res) => res.end());
  server.on("upgrade", (req, socket, head) => api.upgrade(req, socket, head) || socket.destroy());
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const open = () => new WebSocket(`ws://localhost:${port}/bob-api/term?pane=1`, { origin: `http://localhost:${port}` });
  try {
    const ws = open();
    const reply = await new Promise((done, fail) => {
      ws.on("open", () => ws.send("ls"));
      ws.on("message", (m) => done(String(m)));
      ws.on("error", fail);
    });
    assert.equal(reply, "host got ls at /bob-api/term?pane=1");
    ws.close();
    target = { error: "Not connected to dev-vm." };
    const refused = await new Promise((done) => {
      const w = open();
      w.on("open", () => done("opened"));
      w.on("error", () => done("refused"));
    });
    assert.equal(refused, "refused");
  } finally {
    server.close();
    wss.close();
    host.close();
  }
});

test("the folder browser lists subfolders, not hidden ones, and marks git checkouts", () => {
  const root = join(TMP, "browse");
  mkdirSync(join(root, "beta", ".git"), { recursive: true });
  mkdirSync(join(root, "alpha"));
  mkdirSync(join(root, ".hidden"));
  writeFileSync(join(root, "file.txt"), "x");
  const listed = listFolder(root);
  assert.equal(listed.path, root);
  assert.equal(listed.parent, dirname(root));
  assert.deepEqual(
    listed.folders.map((f) => [f.name, f.git]),
    [
      ["alpha", false],
      ["beta", true],
    ],
  );
  assert.throws(() => listFolder("relative/path"), /full path/);
  assert.throws(() => listFolder(join(root, "file.txt")), /is a file/);
});
