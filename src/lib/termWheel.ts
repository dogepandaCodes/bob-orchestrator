/**
 * Wheel scrolling for a terminal whose own is out of reach (TermView's `wheelFallback`):
 * the margin around its screen takes no wheel into xterm, and while the program has
 * mouse reporting on, xterm sends the wheel to the program instead of scrolling.
 */

/** xterm's mouse tracking modes (`Terminal.modes.mouseTrackingMode`). */
export type MouseMode = "none" | "x10" | "vt200" | "drag" | "any";

/** Whether xterm hands the wheel to the program, and so does not scroll: only the modes that report it (not none, nor x10, which reports presses alone). */
export function programOwnsWheel(mode: MouseMode): boolean {
  return mode === "vt200" || mode === "drag" || mode === "any";
}

/** The lines a wheel event asks for, signed like `deltaY`: pixels over the row height, lines as they are, pages as the screen's rows. */
export function wheelLines(deltaY: number, deltaMode: number, rowHeight: number, rows: number): number {
  if (deltaMode === 1) return deltaY;
  if (deltaMode === 2) return deltaY * rows;
  return rowHeight > 0 ? deltaY / rowHeight : 0;
}

/**
 * Adds a wheel's lines to what earlier events left over, and splits the sum into the
 * whole lines to scroll now and the rest to carry on, so small trackpad deltas add up
 * instead of each being lost. A reversal of direction drops what was left over.
 */
export function takeLines(carried: number, lines: number): { whole: number; carried: number } {
  const sum = (carried * lines < 0 ? 0 : carried) + lines;
  const whole = Math.trunc(sum);
  return { whole, carried: sum - whole };
}

/** Normalizes any wheel delta (pixels, lines, pages) to a pixel delta. */
export function wheelPixels(deltaY: number, deltaMode: number, rowHeight: number, rows: number): number {
  const actualRowHeight = rowHeight > 0 ? rowHeight : 15;
  if (deltaMode === 1) {
    return deltaY * actualRowHeight;
  }
  if (deltaMode === 2) {
    return deltaY * actualRowHeight * rows;
  }
  return deltaY;
}

/**
 * Adds a wheel's pixel delta to what earlier events left over, and splits the sum into the
 * Page Up/Down keys to send now (capped per event) and the rest to carry on.
 */
export function takePageKeys(
  carried: number,
  pixels: number,
  rowHeight: number,
  cap: number = 3
): { keys: number; carried: number } {
  const actualRowHeight = rowHeight > 0 ? rowHeight : 15;
  const threshold = 3 * actualRowHeight;

  // A reversal of direction drops what was left over.
  const sum = (carried * pixels < 0 ? 0 : carried) + pixels;

  const rawKeys = Math.trunc(sum / threshold);
  const keys = Math.max(-cap, Math.min(cap, rawKeys));

  let nextCarried = sum - keys * threshold;

  // If we capped the keys due to a fast flick, clamp the remaining carried value
  // to avoid flooding on subsequent small events.
  if (nextCarried > threshold) {
    nextCarried = threshold;
  } else if (nextCarried < -threshold) {
    nextCarried = -threshold;
  }

  return { keys, carried: nextCarried };
}
