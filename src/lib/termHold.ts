/**
 * How dev mode's pane animation talks to the terminals in a moving pane
 * (HackerWorkspace's glide, TermView). For the move a terminal holds one size,
 * pinned to the pane's bottom; released, it takes the pane's size again, and
 * a smaller one only once the program in it has redrawn for it, so the old
 * screen is never shown rewrapped.
 */
export interface TermHold {
  /** Hold the terminal's box at this size (px), pinned to the bottom of its pane. */
  hold(width: number, height: number): void;
  /** The move is over: take the pane's size again. */
  release(): void;
}

const holds = new WeakMap<HTMLElement, TermHold>();

/** A terminal view registers its box; the returned function unregisters it. */
export function registerHold(box: HTMLElement, hold: TermHold): () => void {
  holds.set(box, hold);
  return () => holds.delete(box);
}

export function holdTerm(box: HTMLElement, width: number, height: number): void {
  holds.get(box)?.hold(width, height);
}

export function releaseTerm(box: HTMLElement): void {
  holds.get(box)?.release();
}
