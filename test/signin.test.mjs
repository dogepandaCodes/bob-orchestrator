// Run with `pnpm test`. Covers GitHub and Google sign-in from the desktop app (mcp/web/signin.mjs):
// the app's server waits for the user's browser to come back from the provider and hands the code
// to the window that asked. Supabase and the providers are never reached.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "signin-")));
const realHome = process.env.ORCHESTRATOR_HOME;
process.env.ORCHESTRATOR_HOME = join(TMP, "home");
const DIST = join(TMP, "dist");
mkdirSync(DIST, { recursive: true });
writeFileSync(join(DIST, "index.html"), "<!doctype html><title>Orchestrator</title>");

const { startServer } = await import("../mcp/web/serve.mjs");

let server;
let returned = 0;
before(async () => {
  server = await startServer({ port: 0, dist: DIST, cwd: TMP, onSignIn: () => returned++ });
});
after(async () => {
  await server.close();
  if (realHome === undefined) delete process.env.ORCHESTRATOR_HOME;
  else process.env.ORCHESTRATOR_HOME = realHome;
  rmSync(TMP, { recursive: true, force: true });
});

/** One request, as the app's window (Origin: the page) or the user's browser (a top-level load, no Origin). */
function send(method, path, { origin, body } = {}) {
  return new Promise((done, fail) => {
    const headers = { host: `localhost:${server.port}` };
    if (origin) headers.origin = origin;
    if (body !== undefined) headers["content-type"] = "application/json";
    const req = request({ host: "127.0.0.1", port: server.port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // a page
        }
        done({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on("error", fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const page = () => `http://localhost:${server.port}`;
const start = async () => (await send("POST", "/app-auth/start", { origin: page(), body: {} })).json.id;

test("the browser's return hands the code to the waiting window, and leaves the browser on a page without it", async () => {
  const id = await start();
  const waiting = send("GET", `/app-auth/wait?id=${id}`);
  await new Promise((r) => setTimeout(r, 50));
  const back = await send("GET", "/?code=abc-123");
  assert.equal(back.status, 303);
  assert.equal(back.headers.location, "/app-auth/done");
  assert.deepEqual((await waiting).json, { code: "abc-123" });
  assert.equal(returned, 1);
  const done = await send("GET", "/app-auth/done");
  assert.match(done.text, /You're signed in/);
  assert.match(done.headers["content-security-policy"], /default-src 'none'/);
  // Taken once: the same return again is the page's own load.
  assert.equal((await send("GET", "/?code=abc-123")).text, "<!doctype html><title>Orchestrator</title>");
});

test("a code that arrives before the window asks is kept for it", async () => {
  const id = await start();
  await send("GET", "/bob?code=early");
  assert.deepEqual((await send("GET", `/app-auth/wait?id=${id}`)).json, { code: "early" });
});

test("a refusal is passed on with its reason, escaped on the browser's page", async () => {
  const id = await start();
  const waiting = send("GET", `/app-auth/wait?id=${id}`);
  await new Promise((r) => setTimeout(r, 50));
  await send("GET", "/?error=access_denied&error_description=User+said+%3Cno%3E");
  assert.deepEqual((await waiting).json, { error: "access_denied", description: "User said <no>" });
  const done = await send("GET", "/app-auth/done");
  assert.match(done.text, /User said &lt;no&gt;/);
});

test("with no sign-in waiting, a code in the address is the page's own business", async () => {
  const res = await send("GET", "/?code=stray");
  assert.equal(res.status, 200);
  assert.equal(res.text, "<!doctype html><title>Orchestrator</title>");
});

test("cancelling ends the wait; a stale id and another site's page are refused", async () => {
  const id = await start();
  const waiting = send("GET", `/app-auth/wait?id=${id}`);
  await new Promise((r) => setTimeout(r, 50));
  await send("POST", "/app-auth/cancel", { origin: page(), body: {} });
  assert.deepEqual((await waiting).json, { cancelled: true });
  assert.equal((await send("GET", `/app-auth/wait?id=${id}`)).status, 410);
  assert.equal((await send("POST", "/app-auth/start", { origin: "https://evil.example", body: {} })).status, 403);
  // A newer start replaces the older one.
  const first = await start();
  const second = await start();
  assert.notEqual(first, second);
  assert.equal((await send("GET", `/app-auth/wait?id=${first}`)).status, 410);
  await send("POST", "/app-auth/cancel", { origin: page(), body: {} });
});
