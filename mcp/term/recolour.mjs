/**
 * Claude Code draws its warning text, "auto mode on" in the footer among it,
 * in the `warning` colour of its theme. On the `auto` theme that is gold, and
 * which gold tells the theme: 255;193;7 on its dark one, 150;108;30 on its
 * light one. Its spinner message shimmers from that colour toward the theme's
 * `warningShimmer`, through blended shades. The host rewrites the foreground
 * colours on that line to Claude orange, the one the orchestrator pane's
 * palette uses (shellTheme.mjs), and the shimmer to Claude's own
 * `claudeShimmer`, shade for shade, the dark or the light pair to match the
 * theme Claude Code believes it is on.
 * No imports: pure text in, text out.
 */

// Per theme, the warning -> warningShimmer segment of Claude Code and the Claude orange (#d97757 dark,
// #c96442 light) -> `claudeShimmer` segment it maps onto, as [r, g, b].
const SEGMENTS = [
  { from: [255, 193, 7], to: [255, 223, 57], orange: [217, 119, 87], orangeTo: [235, 159, 127] },
  { from: [150, 108, 30], to: [200, 158, 80], orange: [201, 100, 66], orangeTo: [245, 149, 117] },
];
// How far, as a Euclidean distance in RGB, a colour may lie from a segment and still count as on it.
const TOLERANCE = 6;

// Whole SGR sequences; the colon form of a colour is one parameter, so `:` belongs to a parameter.
const SGR = /\x1b\[([0-9;:]*)m/g;
// A trailing CSI still waiting for its final byte (or an ESC waiting for its `[`): held back for the next chunk.
const OPEN = /\x1b(?:\[[0-9;:]{0,48})?$/;

/** The r;g;b orange for a colour on (or within TOLERANCE of) a warning segment, else undefined. */
function rgb(r, g, b) {
  const c = [Number(r), Number(g), Number(b)];
  let best;
  let bestDistance = Infinity;
  for (const seg of SEGMENTS) {
    const d = seg.to.map((v, k) => v - seg.from[k]);
    const t = Math.min(1, Math.max(0, d.reduce((sum, v, k) => sum + v * (c[k] - seg.from[k]), 0) / d.reduce((sum, v) => sum + v * v, 0)));
    const distance = Math.hypot(...c.map((v, k) => v - (seg.from[k] + t * d[k])));
    if (distance <= TOLERANCE && distance < bestDistance) {
      bestDistance = distance;
      best = seg.orange.map((v, k) => Math.round(v + t * (seg.orangeTo[k] - v))).join(";");
    }
  }
  return best;
}

/** The parameters of one SGR sequence, with a warning-coloured foreground made orange. */
function recolourParams(text) {
  const params = text.split(";");
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p.includes(":")) {
      // 38:2::r:g:b, or 38:2:r:g:b without the colour-space slot: the last three are the colour.
      const parts = p.split(":");
      const orange = parts[0] === "38" && parts[1] === "2" && parts.length >= 5 && rgb(...parts.slice(-3));
      if (orange) params[i] = [...parts.slice(0, -3), ...orange.split(";")].join(":");
    } else if (p === "38" || p === "48") {
      // 38;2;r;g;b and 48;2;r;g;b take five parameters, 38;5;n and 48;5;n three: skip the colour's own numbers, which are not codes.
      const width = params[i + 1] === "2" ? 5 : params[i + 1] === "5" ? 3 : 1;
      const orange = p === "38" && width === 5 && i + 4 < params.length && rgb(...params.slice(i + 2, i + 5));
      if (orange) params.splice(i + 2, 3, ...orange.split(";"));
      i += width - 1;
    }
  }
  return params.join(";");
}

/** Makes Claude Code's warning colour orange, in a stream of output cut into chunks anywhere. */
export function recolourWarning(text) {
  return text.replace(SGR, (_, params) => `\x1b[${recolourParams(params)}m`);
}

/**
 * One program's output, chunk by chunk: write() returns the chunk recoloured. A
 * sequence cut at the end of a chunk is held back and prepended to the next;
 * everything before it goes out at once. flush() hands back what is still held.
 */
export function createRecolour() {
  let held = "";
  return {
    write(chunk) {
      const text = held + chunk;
      const open = OPEN.exec(text);
      held = open ? open[0] : "";
      return recolourWarning(open ? text.slice(0, open.index) : text);
    },
    flush() {
      const rest = held;
      held = "";
      return rest;
    },
  };
}
