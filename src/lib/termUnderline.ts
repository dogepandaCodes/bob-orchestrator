/**
 * Keeps the blank end of a terminal row from being underlined (TermView's `quietUnderline`).
 *
 * A program that leaves the underline attribute on while it pads a line (Codex, as an
 * MCP call's "Show details" is toggled) fills the row to its right edge with underlined
 * cells. xterm's DOM renderer draws those spaces as non-breaking spaces in a span with
 * an `xterm-underline-N` class, merged into the span of the text before them when the
 * attributes match, and a hovered link as an inline `text-decoration: underline`.
 * Either way the line runs the full width. Here the trailing blanks of a row are taken
 * out of the underline: a span of only blanks is switched off, a span of text and
 * blanks is split in two at the first of them. Nothing else changes: the characters,
 * their widths, classes, colours and the cursor stay as xterm drew them, and the
 * terminal's buffer, selection and copy are not touched.
 */

/** The part of an element this needs, so a stand-in can do in tests. */
export interface SpanLike {
  textContent: string | null;
  className: string;
  style: { textDecorationLine: string };
  /** A copy without children: the same classes and inline style. */
  cloneNode(deep: false): SpanLike;
  /** Inserts a node right after this one. */
  after(node: SpanLike): void;
}

const BLANKS = /[ \u00a0]*$/;
const UNDERLINE_CLASS = /(?:^|\s)xterm-underline-\d+(?:\s|$)/;

/** Whether the span draws an underline: the inline value, set by a link hover (or by this), wins over the class. */
function underlined(span: SpanLike): boolean {
  const inline = span.style.textDecorationLine;
  return inline ? inline.includes("underline") : UNDERLINE_CLASS.test(span.className);
}

/** What the span's decoration is without the underline: the classes' overline and line-through stay. */
function withoutUnderline(span: SpanLike): string {
  const kept = [/(?:^|\s)xterm-overline(?:\s|$)/.test(span.className) && "overline", /(?:^|\s)xterm-strikethrough(?:\s|$)/.test(span.className) && "line-through"];
  return kept.filter(Boolean).join(" ") || "none";
}

/**
 * Takes the underline off the blanks that end a row, walking its spans from the right
 * until one holds text. The cursor's span is left as it is. Safe to run again on a
 * row it has done.
 */
export function quietTrailingUnderline(spans: ArrayLike<SpanLike>): void {
  for (let i = spans.length - 1; i >= 0; i--) {
    const span = spans[i];
    const text = span.textContent ?? "";
    const start = text.length - (BLANKS.exec(text)?.[0].length ?? 0);
    if (start < text.length && underlined(span) && !/(?:^|\s)xterm-cursor(?:\s|$)/.test(span.className)) {
      const plain = withoutUnderline(span);
      if (start === 0) {
        span.style.textDecorationLine = plain;
      } else {
        // The text keeps its span and underline; the blanks go to a copy that has none.
        const blanks = span.cloneNode(false);
        blanks.textContent = text.slice(start);
        blanks.style.textDecorationLine = plain;
        span.textContent = text.slice(0, start);
        span.after(blanks);
      }
    }
    if (start > 0) return;
  }
}
