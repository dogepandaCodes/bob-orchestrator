// Run with `pnpm test`. Covers the rewrite of Claude Code's warning colour (which draws
// "auto mode on") and its shimmer to Claude orange and Claude's shimmer (mcp/term/recolour.mjs).
// No terminal program is started.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRecolour, recolourWarning } from "../mcp/term/recolour.mjs";

const DARK_GOLD = "\x1b[38;2;255;193;7m";
const LIGHT_GOLD = "\x1b[38;2;150;108;30m";
const DARK_ORANGE = "\x1b[38;2;217;119;87m";
const LIGHT_ORANGE = "\x1b[38;2;201;100;66m";

test("the dark theme's warning colour becomes #d97757 and the light theme's #c96442", () => {
  assert.equal(recolourWarning(`${DARK_GOLD}auto mode on\x1b[39m`), `${DARK_ORANGE}auto mode on\x1b[39m`);
  assert.equal(recolourWarning(`${LIGHT_GOLD}auto mode on\x1b[39m`), `${LIGHT_ORANGE}auto mode on\x1b[39m`);
});

test("the shimmer colours map to Claude's shimmer, the ends of each range exactly", () => {
  assert.equal(recolourWarning("\x1b[38;2;255;223;57m"), "\x1b[38;2;235;159;127m");
  assert.equal(recolourWarning("\x1b[38;2;200;158;80m"), "\x1b[38;2;245;149;117m");
});

test("a shade between warning and shimmer maps to the same point between the oranges", () => {
  assert.equal(recolourWarning("\x1b[38;2;255;208;32m"), "\x1b[38;2;226;139;107m");
  assert.equal(recolourWarning("\x1b[38:2::255:208:32m"), "\x1b[38:2::226:139:107m");
  assert.equal(recolourWarning("\x1b[1;38;2;255;208;32;4m"), "\x1b[1;38;2;226;139;107;4m");
});

test("a colour slightly off the range still maps; one far from it is untouched", () => {
  // 2 off the dark midpoint (255,208,32) in red: within tolerance, same t of 0.5.
  assert.equal(recolourWarning("\x1b[38;2;253;208;32m"), "\x1b[38;2;226;139;107m");
  // Past the shimmer end, clamped to it and still within tolerance: (255,223,60) is 3 from (255,223,57).
  assert.equal(recolourWarning("\x1b[38;2;255;223;60m"), "\x1b[38;2;235;159;127m");
  for (const sgr of ["\x1b[38;2;255;255;0m", "\x1b[38;2;255;193;100m", "\x1b[38;2;255;193;40m", "\x1b[38;2;175;133;100m"]) {
    assert.equal(recolourWarning(sgr), sgr);
  }
});

test("a background in the shimmer range is untouched", () => {
  for (const sgr of ["\x1b[48;2;255;223;57m", "\x1b[48;2;255;208;32m", "\x1b[48:2::200:158:80m"]) assert.equal(recolourWarning(sgr), sgr);
});

test("a colour inside a combined SGR is rewritten, the other parameters kept", () => {
  assert.equal(recolourWarning("\x1b[1;38;2;255;193;7m"), "\x1b[1;38;2;217;119;87m");
  assert.equal(recolourWarning("\x1b[38;2;150;108;30;4;48;5;236m"), "\x1b[38;2;201;100;66;4;48;5;236m");
  assert.equal(recolourWarning("\x1b[2;38;2;255;193;7;1m"), "\x1b[2;38;2;217;119;87;1m");
});

test("the colon form is rewritten, with or without the colour-space slot", () => {
  assert.equal(recolourWarning("\x1b[38:2::255:193:7m"), "\x1b[38:2::217:119:87m");
  assert.equal(recolourWarning("\x1b[38:2:150:108:30m"), "\x1b[38:2:201:100:66m");
});

test("a background of the same colour is untouched", () => {
  for (const sgr of ["\x1b[48;2;255;193;7m", "\x1b[48;2;150;108;30m", "\x1b[1;48;2;255;193;7m", "\x1b[48:2::255:193:7m"]) assert.equal(recolourWarning(sgr), sgr);
  // A foreground after a background keeps being found; a background's numbers are not read as codes.
  assert.equal(recolourWarning("\x1b[48;2;38;2;255m"), "\x1b[48;2;38;2;255m");
  assert.equal(recolourWarning("\x1b[48;2;1;2;3;38;2;255;193;7m"), "\x1b[48;2;1;2;3;38;2;217;119;87m");
});

test("other colours and other text are untouched", () => {
  for (const text of [
    "\x1b[38;2;255;193;20m",
    "\x1b[38;2;217;119;87m",
    "\x1b[38;5;214m",
    "\x1b[33m",
    "\x1b[0m",
    "\x1b[?25h",
    "\x1b[2;193;7m",
    "255;193;7 plain text, 38;2;255;193;7 too",
    "\x1b[38;2;255;193m",
  ]) {
    assert.equal(recolourWarning(text), text);
  }
});

test("a sequence split across chunks is rewritten, at any cut", () => {
  const whole = `before ${DARK_GOLD}auto mode on\x1b[39m after`;
  const want = `before ${DARK_ORANGE}auto mode on\x1b[39m after`;
  for (let cut = 0; cut <= whole.length; cut++) {
    const r = createRecolour();
    const out = r.write(whole.slice(0, cut)) + r.write(whole.slice(cut)) + r.flush();
    assert.equal(out, want, `cut at ${cut}`);
  }
});

test("only an incomplete trailing sequence is held; complete output goes out at once", () => {
  const r = createRecolour();
  assert.equal(r.write("plain text"), "plain text");
  assert.equal(r.write(`${DARK_GOLD}x`), `${DARK_ORANGE}x`);
  assert.equal(r.write("done\x1b[38;2;255;"), "done");
  assert.equal(r.write("193;7mrest"), `${DARK_ORANGE}rest`);
  assert.equal(r.write("a\x1b"), "a");
  assert.equal(r.write("[0mb"), "\x1b[0mb");
  assert.equal(r.flush(), "");
});

test("flush hands back a held tail, once, and the next chunk starts clean", () => {
  const r = createRecolour();
  assert.equal(r.write("a\x1b[38;2;255"), "a");
  assert.equal(r.flush(), "\x1b[38;2;255");
  assert.equal(r.flush(), "");
  assert.equal(r.write("193;7m"), "193;7m");
});
