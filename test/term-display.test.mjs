// Run with `pnpm test`. Covers the pure parts of Codex's terminal display handling in TermView:
// the wheel fallback (src/lib/termWheel.ts), the underline taken off a row's trailing blanks
// (src/lib/termUnderline.ts) and the shape that tells the welcome logo from other text
// (src/lib/termLogo.ts). Stand-in spans are used: no xterm.js, no browser, so how xterm
// draws the rows and how the browser treats the inline style are not exercised here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { programOwnsWheel, takeLines, wheelLines, wheelPixels, takePageKeys } from "../src/lib/termWheel.ts";
import { quietTrailingUnderline } from "../src/lib/termUnderline.ts";
import { isLogoText, logoRows } from "../src/lib/termLogo.ts";

const NBSP = "\u00a0";

test("only the mouse modes that report the wheel own it", () => {
  assert.equal(programOwnsWheel("none"), false);
  assert.equal(programOwnsWheel("x10"), false);
  for (const mode of ["vt200", "drag", "any"]) assert.equal(programOwnsWheel(mode), true);
});

test("pixel, line and page deltas become lines, signed", () => {
  assert.equal(wheelLines(30, 0, 15, 24), 2);
  assert.equal(wheelLines(-7.5, 0, 15, 24), -0.5);
  assert.equal(wheelLines(-3, 1, 15, 24), -3);
  assert.equal(wheelLines(1, 2, 15, 24), 24);
  assert.equal(wheelLines(30, 0, 0, 24), 0); // row height not known yet
});

test("small deltas add up to a line instead of being lost", () => {
  let carried = 0;
  let scrolled = 0;
  for (let i = 0; i < 10; i++) {
    const step = takeLines(carried, 0.25);
    carried = step.carried;
    scrolled += step.whole;
  }
  assert.equal(scrolled, 2);
  assert.equal(carried, 0.5);
  assert.equal(takeLines(0, 2.6).whole, 2);
  assert.equal(takeLines(0, -2.6).whole, -2);
});

test("a reversal of direction drops what was carried", () => {
  const back = takeLines(0.75, -0.5);
  assert.ok(back.whole === 0); // (not -0 versus 0)
  assert.equal(back.carried, -0.5);
});

test("wheel pixels normalization works across modes", () => {
  assert.equal(wheelPixels(100, 0, 15, 24), 100);
  assert.equal(wheelPixels(3, 1, 15, 24), 45);
  assert.equal(wheelPixels(1, 2, 15, 24), 360);
  assert.equal(wheelPixels(100, 0, 0, 24), 100); // uses default rowHeight
  assert.equal(wheelPixels(2, 1, 0, 24), 30); // uses default rowHeight
});

test("takePageKeys accumulates, divides, and caps keys properly", () => {
  // basic threshold: 45px (3 * 15px)
  let state = takePageKeys(0, 100, 15);
  assert.equal(state.keys, 2); // rawKeys is 2 (2 * 45 = 90)
  assert.equal(state.carried, 10);

  // cap of 3 keys per event
  state = takePageKeys(0, 300, 15, 3);
  assert.equal(state.keys, 3); // rawKeys is 6, capped to 3
  assert.equal(state.carried, 45); // remaining 165 clamped to threshold 45

  // reversal of direction drops previous carried
  state = takePageKeys(10, -50, 15);
  assert.equal(state.keys, -1);
  assert.equal(state.carried, -5);
});

// A span as the DOM renderer makes it, with the bits of the DOM that quietTrailingUnderline uses.
function span(text, className = "", textDecorationLine = "") {
  const s = {
    textContent: text,
    className,
    style: { textDecorationLine },
    row: null,
    cloneNode() {
      return span("", this.className, this.style.textDecorationLine);
    },
    after(node) {
      this.row.splice(this.row.indexOf(this) + 1, 0, node);
      node.row = this.row;
    },
  };
  return s;
}
const rowOf = (...spans) => {
  const row = [...spans];
  for (const s of row) s.row = row;
  return row;
};
const shape = (row) => row.map((s) => [s.textContent, s.style.textDecorationLine]);

test("a span of only underlined blanks is switched off, the text before it keeps its underline", () => {
  const row = rowOf(span("Show details", "xterm-underline-1"), span(NBSP.repeat(5), "xterm-underline-1 xterm-fg-4"));
  quietTrailingUnderline(row);
  assert.deepEqual(shape(row), [
    ["Show details", ""],
    [NBSP.repeat(5), "none"],
  ]);
});

test("a merged span of text and blanks is split at the first blank, with its classes copied", () => {
  const row = rowOf(span("plain"), span("Show details" + NBSP.repeat(4), "xterm-bold xterm-underline-1"));
  quietTrailingUnderline(row);
  assert.deepEqual(shape(row), [
    ["plain", ""],
    ["Show details", ""],
    [NBSP.repeat(4), "none"],
  ]);
  assert.equal(row[2].className, "xterm-bold xterm-underline-1");
  assert.equal(row.map((s) => s.textContent).join(""), "plainShow details" + NBSP.repeat(4)); // same characters, same order
});

test("a hover's inline underline on trailing blanks goes too, on the text it stays", () => {
  const row = rowOf(span("https://example.com" + " ".repeat(3), "", "underline"));
  quietTrailingUnderline(row);
  assert.deepEqual(shape(row), [
    ["https://example.com", "underline"],
    ["   ", "none"],
  ]);
});

test("overline and line-through stay on the blanks; only the underline goes", () => {
  const row = rowOf(span(NBSP.repeat(3), "xterm-overline xterm-strikethrough xterm-underline-2"));
  quietTrailingUnderline(row);
  assert.deepEqual(shape(row), [[NBSP.repeat(3), "overline line-through"]]);
});

test("blanks before the end of the row, other text, and the cursor's span are left alone", () => {
  const row = rowOf(span("a" + NBSP.repeat(2) + "b", "xterm-underline-1"), span(NBSP, "xterm-cursor xterm-cursor-block xterm-underline-1"));
  quietTrailingUnderline(row);
  assert.deepEqual(shape(row), [
    ["a" + NBSP.repeat(2) + "b", ""],
    [NBSP, ""],
  ]);
});

test("blanks that were never underlined, and a row of no spans, are not touched", () => {
  const row = rowOf(span("text   ", "xterm-bold"), span("   ", "xterm-fg-2"));
  quietTrailingUnderline(row);
  assert.deepEqual(shape(row), [
    ["text   ", ""],
    ["   ", ""],
  ]);
  quietTrailingUnderline([]);
});

test("running again on a done row changes nothing", () => {
  const row = rowOf(span("Show details" + NBSP.repeat(4), "xterm-underline-1"));
  quietTrailingUnderline(row);
  const once = shape(row);
  quietTrailingUnderline(row);
  assert.deepEqual(shape(row), once);
});

test("trailing blanks across several spans are all switched off", () => {
  const row = rowOf(span("ab", "xterm-underline-1"), span(NBSP, "xterm-underline-1 xterm-fg-1"), span(NBSP.repeat(2), "xterm-underline-1 xterm-fg-2"));
  quietTrailingUnderline(row);
  assert.deepEqual(shape(row), [
    ["ab", ""],
    [NBSP, "none"],
    [NBSP.repeat(2), "none"],
  ]);
});

// A made-up logo: the real frames are not known, so only the shape is tested.
const art = (pad, glyphs) => " ".repeat(pad) + glyphs;
const LOGO = [art(6, "▄▄▀▀██▀▀▄▄"), art(4, "▄██▀▀▀██▀▀██▄"), art(3, "██▀▄▄██▄▄▀▀██"), art(3, "██▄▀▀██▀▀▄▄██"), art(4, "▀██▄▄▄██▄▄██▀"), art(6, "▀▀██▄▄██▀▀")];

test("a grouped multi-row cluster of block glyphs is a logo, whatever sits around it", () => {
  const screen = ["Welcome", "", ...LOGO, "", "> ask Codex"];
  assert.deepEqual(logoRows(screen), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(logoRows(LOGO.map((row) => row + "  wordmark")), [0, 1, 2, 3, 4, 5]); // text beside the art does not matter
});

test("separators, progress bars and ordinary text are not a logo", () => {
  const bar = "█".repeat(30) + "░".repeat(30);
  assert.deepEqual(logoRows([bar]), []);
  assert.deepEqual(logoRows(["▀".repeat(60), "text", "▄".repeat(60)]), []);
  assert.deepEqual(logoRows(["Context ████░░░░ 40%", "Tokens ██████░░ 60%", "────────────", "plain text"]), []);
  assert.deepEqual(logoRows(["The quick brown fox", "jumps over", "the lazy dog"]), []);
  assert.deepEqual(logoRows([]), []);
});

test("a few block rows, or rows that do not line up, are too little to be a logo", () => {
  assert.deepEqual(logoRows(LOGO.slice(0, 4)), []); // too few rows
  assert.deepEqual(logoRows(LOGO.map((row, y) => (y === 2 ? "text" : row))), []); // broken into two short groups
  const apart = ["█".repeat(10) + " ".repeat(60), " ".repeat(60) + "█".repeat(10)];
  assert.deepEqual(logoRows([...apart, ...apart, ...apart]), []); // no row meets the one above
  assert.deepEqual(logoRows(Array(5).fill("████")), []); // fewer than the glyphs a logo has in all
});

test("only spans of block glyphs and blanks are logo glyphs", () => {
  assert.equal(isLogoText("▄▄██"), true);
  assert.equal(isLogoText("▀ █" + NBSP), true);
  assert.equal(isLogoText(NBSP.repeat(3)), false);
  assert.equal(isLogoText("█ Codex"), false);
  assert.equal(isLogoText(""), false);
});

