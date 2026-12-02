import type { Terminal } from "@xterm/xterm";

/**
 * Keeps a reader's place in a terminal while the program redraws it whole.
 *
 * Bob's interface (ink) clears the screen and the scrollback and writes its
 * whole history again whenever its live area is as tall as the pane: every few
 * seconds while it works in a short tab. Clearing the scrollback (ESC[3J) puts
 * xterm's view at line 0, and a reader who had scrolled up stays there while
 * the history is written back, so they land at the top. This writes the
 * stream in order and, when a redraw clears the scrollback under a reader
 * scrolled up, scrolls back to the lines they were reading once the redraw is
 * written.
 *
 * Ink sends each redraw as one synchronized update: ESC[?2026h, the clear, the
 * history, the live area, ESC[?2026l. xterm draws nothing in between, so the
 * view is put back before the end of the update and the reader sees no jump.
 *
 * Bob also clears on every resize, but outside an update: it writes the clear
 * itself, then ink writes the history as an update of its own, a few dozen ms
 * later. Drawn as it comes, the pane flashes empty each time it changes size
 * (moved, enlarged, the window resized). An update opened at the clear isn't
 * enough: xterm repaints every row on focus, blur and selection, update or
 * not, and the screen it holds would be the empty one. So from a clear to the
 * end of its redraw, the output is held here and xterm keeps the old screen;
 * the redraw then goes in whole, as one update. A program that never ends an
 * update gets what it wrote once its output pauses, or a second in at most.
 *
 * A pane made smaller goes further (resizeWhenRedrawn): the host has the new
 * size, but this terminal keeps the old one and its screen until the
 * program's redraw for the new size is whole, then resizes and draws it in
 * one update. Resized first, xterm would show the old lines rewrapped to the
 * narrower width until the redraw came.
 */

// The clear, with the screen erase that precedes it in ink's sequence: the
// reader's lines are read before either.
const CLEAR = /(?:\x1b\[2J)?\x1b\[3J/;
const SYNC_START = "\x1b[?2026h";
const SYNC_END = "\x1b[?2026l";
// Bob writes its history once React has re-rendered it: longer for a long history.
const QUIET_MS = 400;
const MAX_MS = 1000;
// After a resize: nothing written in this long means the program won't redraw for it;
// output without a clear, quiet this long, is a program that redraws in place.
const NO_REDRAW_MS = 300;
const SETTLE_MS = 150;

type Anchor = { lines: string[]; fromBottom: number };

export function keepPlace(term: Terminal) {
  // Where the stream is: between a clear and its redraw's end. The reader's
  // lines, read and put back as the parser reaches those points, are `anchor`.
  let redrawing = false;
  let since = 0;
  let anchor: Anchor | null = null;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  // The redraw's output since its clear, held until it is whole.
  let held = "";
  // A smaller size the host already has, applied here with the program's redraw for it.
  let resizing: { cols: number; rows: number; done: () => void; since: number } | null = null;
  let waiting = "";
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  // The terminal is gone: timers and queued writes that are still to run must not touch it.
  let dead = false;

  /** The lines a reader scrolled up is looking at, or null at the bottom (xterm follows the output there). */
  const capture = (): Anchor | null => {
    const b = term.buffer.active;
    if (b.type !== "normal" || b.viewportY >= b.baseY) return null;
    const lines: string[] = [];
    for (let i = 0; i < term.rows; i++) lines.push(b.getLine(b.viewportY + i)?.translateToString(true) ?? "");
    return { lines, fromBottom: b.baseY - b.viewportY };
  };

  /**
   * Scrolls to where the anchor's lines are now. The redraw writes the same
   * history again, so they are usually there: found by the viewport's most
   * telling line, the window around each match scored by how many of its
   * lines still agree, the nearest to the old distance from the bottom on a
   * tie. Lines the redraw dropped (history from before the program started)
   * leave the reader as far from the bottom as they were.
   */
  const restore = () => {
    clearTimeout(quiet);
    const a = anchor;
    anchor = null;
    if (!a || dead) return;
    const b = term.buffer.active;
    if (b.type !== "normal") return;
    const text: string[] = [];
    for (let y = 0; y < b.length; y++) text.push(b.getLine(y)?.translateToString(true) ?? "");
    const fallback = Math.max(0, Math.min(b.baseY, b.baseY - a.fromBottom));
    let key = -1;
    a.lines.forEach((l, i) => {
      if (l.trim().length > (key < 0 ? 0 : a.lines[key].trim().length)) key = i;
    });
    let best = -1;
    let bestScore = 0;
    if (key >= 0) {
      for (let y = key; y < text.length; y++) {
        if (text[y] !== a.lines[key]) continue;
        const top = y - key;
        if (top > b.baseY) break; // the viewport can't start there
        let score = 0;
        a.lines.forEach((l, i) => {
          if (l.trim() && text[top + i] === l) score++;
        });
        const nearer = best >= 0 && Math.abs(top - fallback) < Math.abs(best - fallback);
        if (score > bestScore || (score === bestScore && nearer)) {
          best = top;
          bestScore = score;
        }
      }
    }
    const line = best >= 0 ? best : fallback;
    if (line < b.baseY) term.scrollToLine(line);
  };

  /**
   * The redraw is whole (or nothing more is coming): written in one go as one
   * synchronized update, so xterm draws it at once, then the reader is put back.
   */
  const finish = (text: string) => {
    clearTimeout(quiet);
    redrawing = false;
    held = "";
    term.write(SYNC_START + text, restore);
    term.write(SYNC_END);
  };

  /** Part of a redraw came without its end: keep holding until the output pauses, or a second in. */
  const wait = () => {
    clearTimeout(quiet);
    if (Date.now() - since > MAX_MS) finish(held);
    else quiet = setTimeout(() => finish(held), QUIET_MS);
  };

  /**
   * Writes what came for the new size, then resizes, as one synchronized
   * update (the program's own updates inside it dropped). Written first, at the
   * old size: the redraw is narrower, so it fits unwrapped, and resized after,
   * xterm keeps its bottom lines with nothing to rewrap. The other way round,
   * xterm repaints the old screen rewrapped the moment it resizes (its DOM
   * renderer redraws every row on a resize, update or not).
   */
  const applyResize = () => {
    clearTimeout(resizeTimer);
    const r = resizing;
    if (!r || dead) return;
    resizing = null;
    const text = waiting.split(SYNC_START).join("").split(SYNC_END).join("");
    waiting = "";
    term.write(SYNC_START + text, () => {
      if (dead) return;
      term.resize(r.cols, r.rows);
      r.done();
    });
    term.write(SYNC_END);
  };

  /** Writes program output, holding a redraw that clears the scrollback until it is whole. */
  const write = (data: string) => {
    if (dead) return;
    if (resizing) {
      waiting += data;
      const clear = CLEAR.exec(waiting);
      const end = clear ? waiting.indexOf(SYNC_END, clear.index) : -1;
      if (end >= 0) {
        // The redraw for the new size is whole: resize and draw it; what follows goes on as usual.
        const cut = end + SYNC_END.length;
        const after = waiting.slice(cut);
        waiting = waiting.slice(0, cut);
        applyResize();
        if (after) write(after);
        return;
      }
      clearTimeout(resizeTimer);
      if (Date.now() - resizing.since > MAX_MS) applyResize();
      // A redraw begun waits for its end; output without a clear is a program redrawing in place.
      else resizeTimer = setTimeout(applyResize, clear ? QUIET_MS : SETTLE_MS);
      return;
    }
    let rest = data;
    while (rest) {
      if (!redrawing) {
        const m = CLEAR.exec(rest);
        if (!m) {
          term.write(rest);
          return;
        }
        // Read the reader's lines once the parser reaches the clear, not now: earlier writes may still be queued.
        term.write(rest.slice(0, m.index), () => {
          if (!dead) anchor = capture();
        });
        redrawing = true;
        since = Date.now();
        held = "";
        rest = rest.slice(m.index);
        continue;
      }
      const end = rest.indexOf(SYNC_END);
      if (end < 0) {
        held += rest;
        wait();
        return;
      }
      // Up to the end of the program's update: the redraw is whole.
      finish(held + rest.slice(0, end));
      // What follows may hold another redraw.
      rest = rest.slice(end + SYNC_END.length);
    }
  };

  return {
    write,
    /**
     * The host has this smaller size: keep the old size and screen until the
     * program's redraw for it is whole (or it shows none), then apply both and
     * call `done`.
     */
    resizeWhenRedrawn(cols: number, rows: number, done: () => void) {
      if (dead) return;
      // A redraw still held goes in first, at the size it was written for.
      if (redrawing) finish(held);
      if (resizing) {
        const before = resizing.done;
        resizing = {
          ...resizing,
          cols,
          rows,
          done: () => {
            before();
            done();
          },
        };
        return;
      }
      resizing = { cols, rows, done, since: Date.now() };
      waiting = "";
      resizeTimer = setTimeout(applyResize, NO_REDRAW_MS);
    },
    /** The terminal was reset (a fresh snapshot, of the host's size): forget any redraw in progress. */
    reset() {
      if (dead) return;
      clearTimeout(quiet);
      clearTimeout(resizeTimer);
      redrawing = false;
      held = "";
      anchor = null;
      if (resizing) {
        const r = resizing;
        resizing = null;
        waiting = "";
        term.resize(r.cols, r.rows);
        r.done();
      }
    },
    /** The terminal is being disposed: drop timers and any redraw or resize in progress, without applying them or calling `done`. */
    dispose() {
      dead = true;
      clearTimeout(quiet);
      clearTimeout(resizeTimer);
      redrawing = false;
      held = "";
      anchor = null;
      resizing = null;
      waiting = "";
    },
  };
}
