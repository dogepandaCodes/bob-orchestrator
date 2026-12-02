// Run with `pnpm test` (node's built-in test runner; the page's TypeScript is read with
// --experimental-strip-types, so nothing is built or installed).
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { TermSocket, chooseSession, workspaceKey } from "../src/lib/termSocket.ts";

/** Just enough of a browser WebSocket for TermSocket: the test opens it, feeds it frames, and drops it. */
class FakeWS {
  static OPEN = 1;
  static instances = [];
  readyState = 0;
  sent = [];
  constructor(url) {
    this.url = url;
    FakeWS.instances.push(this);
  }
  send(text) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen();
  }
  frame(msg) {
    this.onmessage({ data: JSON.stringify(msg) });
  }
  drop() {
    this.readyState = 3;
    this.onclose();
  }
}

const globals = {};
beforeEach(() => {
  FakeWS.instances = [];
  for (const [k, v] of Object.entries({ WebSocket: FakeWS, location: { protocol: "http:", host: "localhost" } })) {
    globals[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
});
afterEach(() => {
  for (const [k, d] of Object.entries(globals)) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete globalThis[k];
  }
});

const claude = { open: true, cli: "claude", repo: "/r", opened: 1, panes: [{ id: "orchestrator", cols: 100, rows: 30 }] };
const codex = { open: true, cli: "codex", repo: "/r", opened: 2, panes: [{ id: "orchestrator", cols: 100, rows: 30 }] };
const closed = { open: false };

test("the WebSocket's closed session beats a stale HTTP open one", () => {
  assert.deepEqual(chooseSession(closed, claude), closed);
});

test("HTTP speaks only before the WebSocket has", () => {
  assert.deepEqual(chooseSession(null, claude), claude);
  assert.deepEqual(chooseSession(null, undefined), { open: false });
  assert.deepEqual(chooseSession(codex, claude), codex);
});

test("a socket nobody has heard from has an unknown session, not a closed one", () => {
  const s = new TermSocket();
  assert.equal(s.session, null);
  s.hold();
  assert.equal(s.session, null);
  FakeWS.instances[0].open();
  FakeWS.instances[0].frame({ t: "session", session: closed });
  assert.deepEqual(s.session, closed);
});

test("the last release forgets the session; the next watcher starts unknown", () => {
  const s = new TermSocket();
  const release = s.hold();
  const [first] = FakeWS.instances;
  first.open();
  first.frame({ t: "session", session: claude });
  assert.deepEqual(s.session, claude);
  release();
  assert.equal(s.session, null);
  // A frame still on its way from the socket let go of must not bring the old session back.
  first.frame({ t: "session", session: claude });
  assert.equal(s.session, null);
  s.hold();
  assert.equal(FakeWS.instances.length, 2);
  assert.equal(s.session, null);
  FakeWS.instances[1].open();
  FakeWS.instances[1].frame({ t: "session", session: codex });
  assert.deepEqual(s.session, codex);
});

test("another watcher keeps the session through a release", () => {
  const s = new TermSocket();
  const releaseA = s.hold();
  s.hold();
  FakeWS.instances[0].open();
  FakeWS.instances[0].frame({ t: "session", session: claude });
  releaseA();
  assert.deepEqual(s.session, claude);
});

test("a dropped connection keeps the session, the colours and the sizes, and sends them again on reconnect", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const s = new TermSocket();
  s.hold();
  const [first] = FakeWS.instances;
  first.open();
  first.frame({ t: "session", session: claude });
  s.setAppearance({ dark: true, panes: {} });
  s.subscribe("orchestrator", { snap() {}, out() {} });
  s.resize("orchestrator", 90, 25);

  first.drop();
  assert.deepEqual(s.session, claude);
  assert.equal(FakeWS.instances.length, 1);
  t.mock.timers.tick(300);
  assert.equal(FakeWS.instances.length, 2);

  const second = FakeWS.instances[1];
  second.open();
  assert.deepEqual(
    second.sent.map((m) => m.t),
    ["appearance", "size"],
  );
  assert.deepEqual(second.sent[1], { t: "size", id: "orchestrator", cols: 90, rows: 25 });
  assert.deepEqual(s.session, claude); // until the host's first frame replaces it
  second.frame({ t: "session", session: closed });
  assert.deepEqual(s.session, closed);
});

test("a view mounted for a new session asks for its snapshot", () => {
  const s = new TermSocket();
  s.hold();
  FakeWS.instances[0].open();
  s.subscribe("orchestrator", { snap() {}, out() {} });
  assert.deepEqual(FakeWS.instances[0].sent.at(-1), { t: "snap", id: "orchestrator" });
});

test("the workspace is keyed by session identity, not by a model switch", () => {
  assert.notEqual(workspaceKey(claude), workspaceKey(codex));
  assert.notEqual(workspaceKey(claude), workspaceKey({ ...claude, opened: 3 }));
  assert.notEqual(workspaceKey(claude), workspaceKey({ ...claude, repo: "/other" }));
  assert.equal(workspaceKey(claude), workspaceKey({ ...claude, auth: { kind: "login", model: "m2" }, switching: true }));
});
