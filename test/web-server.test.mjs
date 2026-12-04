// Run with `pnpm test`. Covers the app's own server (mcp/web/serve.mjs), the bridge it shares with
// the dev server (mcp/web/api.mjs) and the settings files' move to ~/.orchestrator
// (mcp/statefile.mjs). The bridge talks to a stand-in MCP server; Bob is never started.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "web-server-")));
// statefile.mjs reads ORCHESTRATOR_HOME when it loads, so it is set before the imports below.
const realHome = process.env.ORCHESTRATOR_HOME;
process.env.ORCHESTRATOR_HOME = join(TMP, "home");
after(() => {
  if (realHome === undefined) delete process.env.ORCHESTRATOR_HOME;
  else process.env.ORCHESTRATOR_HOME = realHome;
  rmSync(TMP, { recursive: true, force: true });
});

const { createApi, isLocalRequest } = await import("../mcp/web/api.mjs");
const { staticFile, startServer } = await import("../mcp/web/serve.mjs");
const { stateFile } = await import("../mcp/statefile.mjs");
const { NODE_ENV } = await import("../mcp/node.mjs");

// A stand-in for mcp/server.mjs: answers initialize, status (with its working directory) and one refusal.
const FAKE = join(TMP, "fake-server.mjs");
writeFileSync(
  FAKE,
  `import { createInterface } from "node:readline";
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const msg = JSON.parse(line);
    if (msg.id === undefined) return;
    const answer = (body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, ...body }) + "\\n");
    if (msg.method === "initialize") return answer({ result: { protocolVersion: "2025-06-18", capabilities: {} } });
    if (msg.method === "orchestrator/status") return answer({ result: { repo: process.cwd() } });
    if (msg.method === "orchestrator/setSecurity") return answer({ error: { code: -32602, message: "security must be one of none, restricted, private" } });
    answer({ error: { code: -32601, message: "no such method" } });
  })
  .on("close", () => process.exit(0));
`,
);

const DIST = join(TMP, "dist");
mkdirSync(join(DIST, "assets"), { recursive: true });
writeFileSync(join(DIST, "index.html"), "<!doctype html><title>Orchestrator</title>");
writeFileSync(join(DIST, "assets", "index-abc123.js"), "console.log(1)");
writeFileSync(join(TMP, "secret.txt"), "outside dist");

/** One request to 127.0.0.1:port. → { status, headers, body }. */
function send(port, method, path, { headers = {}, body } = {}) {
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => done({ status: res.statusCode, headers: res.headers, body: text }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { port: server.address().port, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

test("the page's files are served from dist, and any app route gets the page", () => {
  assert.equal(staticFile(DIST, "/")?.file, join(DIST, "index.html"));
  assert.equal(staticFile(DIST, "/settings")?.file, join(DIST, "index.html"));
  assert.equal(staticFile(DIST, "/assets/index-abc123.js?v=1")?.file, join(DIST, "assets", "index-abc123.js"));
  assert.equal(staticFile(DIST, "/assets/missing.js"), null);
});

test("nothing outside dist is served, however the path is spelled", () => {
  for (const path of ["/../secret.txt", "/..%2fsecret.txt", "/assets/..%2f..%2fsecret.txt", "/%2e%2e/secret.txt", "/%E0%A4%A"]) {
    const found = staticFile(DIST, path);
    assert.ok(!found || found.file === join(DIST, "index.html"), path);
  }
});

test("the same-machine check: loopback peer, localhost Host, and an Origin of this page or none", () => {
  const req = (peer, host, origin) => ({ socket: { remoteAddress: peer }, headers: { host, ...(origin ? { origin } : {}) } });
  assert.equal(isLocalRequest(req("127.0.0.1", "localhost:8444")), true);
  assert.equal(isLocalRequest(req("::1", "127.0.0.1:8444", "http://127.0.0.1:8444")), true);
  assert.equal(isLocalRequest(req("192.168.1.20", "localhost:8444")), false);
  assert.equal(isLocalRequest(req("127.0.0.1", "evil.example:8444")), false);
  assert.equal(isLocalRequest(req("127.0.0.1", "localhost:8444", "http://evil.example")), false);
  assert.equal(isLocalRequest(req("127.0.0.1", "localhost:8444", "http://localhost:8443")), false);
});

test("the bridge routes to the MCP server, which runs in the given folder", async () => {
  const work = join(TMP, "work");
  mkdirSync(work, { recursive: true });
  const api = createApi({ cwd: work, serverScript: FAKE });
  const srv = await listen((req, res) => {
    if (!api.handle(req, res)) (res.statusCode = 418), res.end();
  });
  try {
    const status = await send(srv.port, "GET", "/bob-api/status");
    assert.equal(status.status, 200);
    assert.equal(JSON.parse(status.body).repo, work);
    assert.equal(status.headers["cache-control"], "no-store");

    assert.equal((await send(srv.port, "GET", "/bob-api/nope")).status, 404);
    assert.equal((await send(srv.port, "GET", "/somewhere-else")).status, 418);
    assert.equal((await send(srv.port, "GET", "/bob-apis")).status, 418);
    const json = { "content-type": "application/json" };
    assert.equal((await send(srv.port, "POST", "/bob-api/security", { headers: { "content-type": "text/plain" }, body: "{}" })).status, 415);
    const refused = await send(srv.port, "POST", "/bob-api/security", { headers: json, body: '{"level":"x"}' });
    assert.equal(refused.status, 400);
    assert.match(JSON.parse(refused.body).error, /security must be one of/);
    assert.equal((await send(srv.port, "POST", "/bob-api/security", { headers: json, body: "[1]" })).status, 400);
    assert.equal((await send(srv.port, "GET", "/bob-api/status", { headers: { origin: "http://evil.example" } })).status, 403);
    // Outside the dev server there is nothing to restart.
    assert.deepEqual(JSON.parse((await send(srv.port, "GET", "/bob-api/dev")).body), { bridgeStale: false });
    assert.equal((await send(srv.port, "POST", "/bob-api/dev/restart", { headers: json, body: "{}" })).status, 404);
    assert.equal(api.openedDevMode(), false);
  } finally {
    api.retire();
    await srv.close();
  }
});

test("under the dev server, the bridge reports stale code and restarts on request", async () => {
  let restarted = false;
  const api = createApi({ cwd: TMP, serverScript: FAKE, dev: { stale: () => true, restart: () => (restarted = true) } });
  const srv = await listen((req, res) => void api.handle(req, res));
  try {
    assert.deepEqual(JSON.parse((await send(srv.port, "GET", "/bob-api/dev")).body), { bridgeStale: true });
    const r = await send(srv.port, "POST", "/bob-api/dev/restart", { headers: { "content-type": "application/json" }, body: "{}" });
    assert.deepEqual(JSON.parse(r.body), { restarting: true });
    await new Promise((d) => setTimeout(d, 200));
    assert.equal(restarted, true);
  } finally {
    api.retire();
    await srv.close();
  }
});

test("the ICA forwarder only reaches https hosts under ibm.com", async () => {
  const api = createApi({ cwd: TMP, serverScript: FAKE });
  const srv = await listen((req, res) => void api.handle(req, res));
  try {
    for (const base of ["https://evil.example.com", "http://api.ibm.com", "https://ibm.com.evil.example"]) {
      const r = await send(srv.port, "GET", `/ica-gw/${encodeURIComponent(base)}/v1/models`);
      assert.equal(r.status, 403, base);
    }
    assert.equal((await send(srv.port, "GET", "/ica-gw/%E0%A4%A/v1")).status, 400);
  } finally {
    await srv.close();
  }
});

test("the app's server serves dist on 127.0.0.1, with hashed assets cached for good", async () => {
  const server = await startServer({ port: 0, dist: DIST, cwd: TMP });
  try {
    const page = await send(server.port, "GET", "/projects/x");
    assert.equal(page.status, 200);
    assert.match(page.headers["content-type"], /^text\/html/);
    assert.equal(page.headers["cache-control"], "no-cache");
    const asset = await send(server.port, "GET", "/assets/index-abc123.js");
    assert.match(asset.headers["content-type"], /^text\/javascript/);
    assert.match(asset.headers["cache-control"], /immutable/);
    assert.equal((await send(server.port, "HEAD", "/")).body, "");
    assert.equal((await send(server.port, "POST", "/")).status, 405);
    assert.equal((await send(server.port, "GET", "/assets/gone.js")).status, 404);
    assert.equal(server.url, `http://localhost:${server.port}`);
    assert.equal(server.openedDevMode(), false);
  } finally {
    await server.close();
  }
});

test("a settings file moves to ~/.orchestrator: the old one is read until the first write", () => {
  const legacy = join(TMP, "settings.local.json");
  writeFileSync(legacy, JSON.stringify({ security: "none" }));
  const state = stateFile("settings.json", legacy);
  assert.equal(state.file, join(TMP, "home", "settings.json"));
  assert.deepEqual(state.read(), { security: "none" });
  state.write({ ...state.read(), rolesUseSkills: true });
  assert.deepEqual(JSON.parse(readFileSync(state.file, "utf8")), { security: "none", rolesUseSkills: true });
  // The old file is left as it was, and no longer read.
  writeFileSync(legacy, JSON.stringify({ security: "private" }));
  assert.equal(state.read().security, "none");
});

test("a damaged settings file reads as empty, not as the old file", () => {
  const legacy = join(TMP, "repos.local.json");
  writeFileSync(legacy, JSON.stringify({ current: "/old" }));
  const state = stateFile("repos.json", legacy);
  mkdirSync(join(TMP, "home"), { recursive: true });
  writeFileSync(state.file, "{ half a fi");
  assert.deepEqual(state.read(), {});
});

test("under plain Node, Node programs start without the desktop app's flag", () => {
  assert.deepEqual(NODE_ENV, {});
});
