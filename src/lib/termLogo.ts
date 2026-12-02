/**
 * Tells Codex's block-character welcome logo from ordinary screen text (TermView's `logoLift`).
 *
 * Inferred, not read from Codex: the native CLI is known to draw its welcome logo in block
 * elements (U+2580 to U+259F) in the alternate buffer, but its frames could not be extracted,
 * so the logo is recognised by shape alone. Colour is not looked at. A logo is a group of
 * consecutive rows that each hold several block glyphs, with each row's glyphs overlapping the
 * row above's columns, and enough glyphs in all. A separator, a progress bar or one row of
 * shading is a single row and never counts; neither does any text without block glyphs.
 * The thresholds are conservative guesses: a smaller logo is left as drawn, not lifted.
 */

const BLOCK = /[\u2580-\u259f]/;
const ONLY_BLOCKS = /^[\u2580-\u259f \u00a0]+$/;

/** Block glyphs a row needs to be part of a logo. */
const MIN_PER_ROW = 4;
/** Consecutive rows a logo spans at least. */
const MIN_ROWS = 5;
/** Block glyphs in all of those rows at least. */
const MIN_TOTAL = 48;

/** Whether a span's text is logo glyphs: block elements and blanks only, with at least one block. */
export function isLogoText(text: string): boolean {
  return BLOCK.test(text) && ONLY_BLOCKS.test(text);
}

interface Row {
  y: number;
  first: number;
  last: number;
  count: number;
}

/** The indexes of the rows (one string per screen row) that hold a logo, in order; none when there is no logo. */
export function logoRows(lines: readonly string[]): number[] {
  const found: number[] = [];
  let group: Row[] = [];
  const close = () => {
    if (group.length >= MIN_ROWS && group.reduce((n, r) => n + r.count, 0) >= MIN_TOTAL) found.push(...group.map((r) => r.y));
    group = [];
  };
  lines.forEach((line, y) => {
    const row: Row = { y, first: -1, last: -1, count: 0 };
    for (let x = 0; x < line.length; x++) {
      if (!BLOCK.test(line[x])) continue;
      if (row.first < 0) row.first = x;
      row.last = x;
      row.count++;
    }
    const above = group[group.length - 1];
    if (row.count < MIN_PER_ROW || (above && (row.first > above.last || row.last < above.first))) close();
    if (row.count >= MIN_PER_ROW) group.push(row);
  });
  close();
  return found;
}
