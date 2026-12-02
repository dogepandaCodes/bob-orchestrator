// Run with `pnpm test`. Covers the contract TermView leans on when a smaller size is deferred
// (src/lib/keepPlace.ts resizeWhenRedrawn): the terminal keeps its old size until the program's
// redraw for the new one is whole, sizes asked for meanwhile end up as the latest one alone, and
// every caller's `done` runs once. A stand-in terminal is used: no xterm.js, no browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { keepPlace } from "../src/lib/keepPlace.ts";

function fakeTerm() {
  const log = [];
  return {
    log,
    rows: 24,
    buffer: { active: { type: "normal", viewportY: 0, baseY: 0, length: 0, getLine: () => undefined } },
    write(data, done) {
      log.push(["write", data]);
      done?.();
    },
    resize(cols, rows) {
      log.push(["resize", cols, rows]);
    },
    scrollToLine() {},
  };
}

// A whole redraw as the program sends it for the new size: the clear, then one synchronized update.
const REDRAW = "\x1b[2J\x1b[3J\x1b[?2026hhistory\x1b[?2026l";
const resizes = (term) => term.log.filter((e) => e[0] === "resize");

test("a smaller size waits for the redraw, then applies once and calls done", () => {
  const term = fakeTerm();
  const place = keepPlace(term);
  let done = 0;
  place.resizeWhenRedrawn(100, 30, () => done++);
  place.write("old frame still being drawn");
  assert.deepEqual(resizes(term), []);
  assert.equal(done, 0);
  place.write(REDRAW);
  assert.deepEqual(resizes(term), [["resize", 100, 30]]);
  assert.equal(done, 1);
  place.dispose();
});

test("sizes asked for while one waits: the latest is applied, every done runs once", () => {
  const term = fakeTerm();
  const place = keepPlace(term);
  const order = [];
  place.resizeWhenRedrawn(100, 30, () => order.push("first"));
  place.resizeWhenRedrawn(90, 28, () => order.push("second"));
  place.write(REDRAW);
  assert.deepEqual(resizes(term), [["resize", 90, 28]]);
  assert.deepEqual(order, ["first", "second"]);
  place.dispose();
});

test("a fresh snapshot ends a waiting shrink at once and calls done", () => {
  const term = fakeTerm();
  const place = keepPlace(term);
  let done = 0;
  place.resizeWhenRedrawn(100, 30, () => done++);
  place.reset();
  assert.deepEqual(resizes(term), [["resize", 100, 30]]);
  assert.equal(done, 1);
  place.dispose();
});

test("a terminal disposed while a shrink waits drops it: no resize, no done", () => {
  const term = fakeTerm();
  const place = keepPlace(term);
  let done = 0;
  place.resizeWhenRedrawn(100, 30, () => done++);
  place.dispose();
  place.write(REDRAW);
  assert.deepEqual(resizes(term), []);
  assert.equal(done, 0);
});
