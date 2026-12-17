// Run with `pnpm test`. Covers src/lib/termClipboard.ts: a program's copy request (OSC 52), as Codex
// sends it when text is selected and it has no clipboard of its own, reaches the page's clipboard;
// queries, clears and malformed requests do not. The terminal is xterm's headless one, whose parser
// is the same as the page's.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { OSC52_MAX, copyOnRequest, osc52Text } from "../src/lib/termClipboard.ts";

const { Terminal } = createRequire(import.meta.url)("@xterm/headless");

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const write = (t, data) => new Promise((done) => t.write(data, done));

test("osc52Text decodes the text of a copy request, UTF-8 included", () => {
  assert.equal(osc52Text(`c;${b64("hello")}`), "hello");
  assert.equal(osc52Text(`;${b64("no target")}`), "no target");
  assert.equal(osc52Text(`p;${b64("primary")}`), "primary");
  assert.equal(osc52Text(`c;${b64("naïve — ✓ 日本\nline two")}`), "naïve — ✓ 日本\nline two");
});

test("osc52Text refuses queries, clears and malformed requests", () => {
  assert.equal(osc52Text("c;?"), null, "a query would read the user's clipboard");
  assert.equal(osc52Text("c;"), null, "a clear");
  assert.equal(osc52Text(b64("no separator")), null);
  assert.equal(osc52Text(`x;${b64("bad target")}`), null);
  assert.equal(osc52Text("c;not base64!"), null);
  assert.equal(osc52Text(`c;${"A".repeat(OSC52_MAX + 4)}`), null);
});

test("a copy request in the program's output is written to the clipboard, once", async () => {
  const t = new Terminal({ allowProposedApi: true });
  const copied = [];
  const handler = copyOnRequest(t, (text) => void copied.push(text));
  await write(t, `before\x1b]52;c;${b64("selected text")}\x07after`);
  await write(t, `\x1b]52;c;${b64("second")}\x1b\\`);
  assert.deepEqual(copied, ["selected text", "second"]);
  // The request is not drawn: only the surrounding text is on screen.
  assert.equal(t.buffer.active.getLine(0).translateToString(true), "beforeafter");
  handler.dispose();
  await write(t, `\x1b]52;c;${b64("after dispose")}\x07`);
  assert.deepEqual(copied, ["selected text", "second"]);
  t.dispose();
});

test("a query gets no answer and copies nothing", async () => {
  const t = new Terminal({ allowProposedApi: true });
  const copied = [];
  const sent = [];
  copyOnRequest(t, (text) => void copied.push(text));
  t.onData((d) => sent.push(d));
  await write(t, "\x1b]52;c;?\x07");
  assert.deepEqual(copied, []);
  assert.deepEqual(sent, []);
  t.dispose();
});

test("a failed clipboard write is caught, not thrown into the terminal", async () => {
  const t = new Terminal({ allowProposedApi: true });
  const warn = console.warn;
  const warned = [];
  console.warn = (...a) => warned.push(a);
  try {
    copyOnRequest(t, () => Promise.reject(new Error("denied")));
    await write(t, `\x1b]52;c;${b64("x")}\x07`);
    await new Promise((done) => setImmediate(done));
    assert.equal(warned.length, 1);
  } finally {
    console.warn = warn;
    t.dispose();
  }
});
