// Run with `pnpm test`. Covers what the terminal host sends the pages (mcp/term/stream.mjs):
// output and snapshots of one session's panes never reach the next session's, whose pane ids
// are the same. host.mjs itself starts a socket server and real terminals, so it is not loaded.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createStream } from "../mcp/term/stream.mjs";

/** A pane whose parse is finished by the test, as the headless terminal finishes it a tick later. */
function fakePane(id, screen) {
  const waiting = [];
  return {
    id,
    whenParsed: (cb) => waiting.push(cb),
    snapshot: () => screen,
    parse: () => waiting.splice(0).forEach((cb) => cb()),
  };
}

function fakePage(stream) {
  const ws = { readyState: 1, holds: new Map(), sent: [], send: (text) => ws.sent.push(JSON.parse(text)) };
  stream.clients.add(ws);
  return ws;
}

const later = () => new Promise((r) => setTimeout(r, 15));

test("output written while a snapshot is on its way follows the snapshot", async () => {
  const stream = createStream({ batchMs: 1 });
  const ws = fakePage(stream);
  const pane = fakePane("orchestrator", "screen");
  stream.snapshotFor(ws, pane);
  stream.emit("orchestrator", "late");
  await later();
  assert.deepEqual(ws.sent, []); // held for the snapshot
  stream.snapshotFor(ws, pane); // a second request is covered by the first
  assert.equal(ws.holds.size, 1);
  pane.parse();
  assert.deepEqual(ws.sent, [
    { t: "snap", id: "orchestrator", d: "screen" },
    { t: "out", id: "orchestrator", d: "late" },
  ]);
});

test("a session that ended takes its snapshots in flight with it", () => {
  const stream = createStream();
  const ws = fakePage(stream);
  const old = fakePane("orchestrator", "claude screen");
  stream.snapshotFor(ws, old);
  stream.reset(); // the session closes
  const next = fakePane("orchestrator", "codex screen");
  stream.snapshotFor(ws, next); // the new session's pane, same id
  old.parse();
  assert.deepEqual(ws.sent, []);
  next.parse();
  assert.deepEqual(ws.sent, [{ t: "snap", id: "orchestrator", d: "codex screen" }]);
});

test("a pane replacing another under the same id is not covered by the old one's snapshot", () => {
  const stream = createStream();
  const ws = fakePage(stream);
  const old = fakePane("explorer-1", "old");
  const next = fakePane("explorer-1", "new");
  stream.snapshotFor(ws, old);
  stream.snapshotFor(ws, next);
  old.parse();
  next.parse();
  assert.deepEqual(ws.sent, [{ t: "snap", id: "explorer-1", d: "new" }]);
});

test("output the old session had not yet sent is dropped when it ends", async () => {
  const stream = createStream({ batchMs: 1 });
  const ws = fakePage(stream);
  stream.emit("orchestrator", "claude's last words");
  stream.reset();
  await later();
  assert.deepEqual(ws.sent, []);
  stream.emit("orchestrator", "codex");
  await later();
  assert.deepEqual(ws.sent, [{ t: "out", id: "orchestrator", d: "codex" }]);
});

test("a page that went away is sent nothing", async () => {
  const stream = createStream({ batchMs: 1 });
  const ws = fakePage(stream);
  ws.readyState = 3;
  stream.emit("orchestrator", "x");
  stream.broadcast({ t: "session" });
  await later();
  assert.deepEqual(ws.sent, []);
});
