// Run with `pnpm test`. Covers the mouse report format in a pane's snapshot (snapshot in
// mcp/term/pane.mjs): xterm's serializer restores mouse tracking but not the format, so a page
// that took a snapshot of Codex (any-motion tracking, SGR reports, as Codex sets them in its
// alternate screen) sent old-style reports Codex misreads, and its wheel and drag selection broke.
// The page's terminal is stood in for by xterm's headless one, whose parser is the same.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { Pane } from "../mcp/term/pane.mjs";

const { Terminal } = createRequire(import.meta.url)("@xterm/headless");

const sync = (pane) => new Promise((done) => pane.whenParsed(done));
const write = (t, d) => new Promise((done) => t.write(d, done));
// xterm's own record of the format: private, so read only here, to check the pane agrees with it.
const encoding = (t) => t._core.coreMouseService.activeEncoding;

/** A page's terminal after loading the pane's snapshot, as TermView does (reset, then write). */
async function page(pane) {
  const t = new Terminal({ cols: 120, rows: 30, allowProposedApi: true });
  t.reset();
  await write(t, pane.snapshot());
  return t;
}

const pane = () => new Pane({ id: "test", title: "Test", kind: "orchestrator", emit: () => {} });

// What Codex writes as it opens its alternate screen (recorded from codex-cli 0.174.0).
const CODEX_OPEN = "\x1b[?2004h\x1b[?1004h\x1b[?1049h\x1b[?1007l\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h";

test("a snapshot of Codex keeps its SGR mouse reports as well as its tracking", async () => {
  const p = pane();
  p.output(`${CODEX_OPEN}welcome`);
  await sync(p);
  assert.equal(encoding(p.term), "SGR");
  const t = await page(p);
  assert.equal(t.modes.mouseTrackingMode, "any");
  assert.equal(encoding(t), "SGR");
  assert.equal(t.buffer.active.type, "alternate");
  assert.match(t.buffer.active.getLine(0).translateToString(true), /welcome/);
});

test("the page then sends a wheel and a drag past column 95 as SGR reports", async () => {
  const p = pane();
  p.output(CODEX_OPEN);
  await sync(p);
  const t = await page(p);
  const sent = [];
  t.onData((d) => sent.push(d));
  // xterm's mouse service, as the page's DOM handlers drive it: a wheel up and a left drag at column 110, row 5.
  const mouse = t._core.coreMouseService;
  mouse.triggerMouseEvent({ col: 109, row: 4, x: 0, y: 0, button: 4, action: 0, ctrl: false, alt: false, shift: false });
  mouse.triggerMouseEvent({ col: 109, row: 4, x: 0, y: 0, button: 0, action: 32, ctrl: false, alt: false, shift: false });
  assert.deepEqual(sent, ["\x1b[<64;110;5M", "\x1b[<32;110;5M"]);
});

test("turning the format off, a later format, and a full reset are followed", async () => {
  const p = pane();
  p.output("\x1b[?1003h\x1b[?1006h\x1b[?1006l");
  await sync(p);
  assert.ok(!p.snapshot().includes("\x1b[?1006h"));
  assert.equal(encoding(await page(p)), "DEFAULT");

  p.output("\x1b[?1006h\x1b[?1016h");
  await sync(p);
  assert.equal(encoding(p.term), "SGR_PIXELS");
  assert.equal(encoding(await page(p)), "SGR_PIXELS");

  p.output("\x1bc");
  await sync(p);
  assert.equal(encoding(p.term), "DEFAULT");
  assert.ok(!p.snapshot().includes("\x1b[?1016h"));
});

test("a program that never asks for a format adds nothing to the snapshot", async () => {
  const p = pane();
  p.output("\x1b[?1000hplain");
  await sync(p);
  assert.equal(p.snapshot(), p.serializer.serialize({ scrollback: 2000 }));
});
