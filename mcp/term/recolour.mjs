/**
 * Claude Code draws its warning text, "auto mode on" in the footer among it,
 * in the `warning` colour of its theme. On the `auto` theme that is gold, and
 * which gold tells the theme: 255;193;7 on its dark one, 150;108;30 on its
 * light one (its daltonized themes use 255;204;0 and 255;153;0). Its spinner
 * message shimmers from that colour toward the theme's `warningShimmer`, when
 * it stalls blends from its own `claude` orange toward the warning colour,
 * and a notice that fades in or out passes through every shade between the
 * warning colour and the pane's background or text. The host rewrites the
 * foreground colours on that line to Claude orange, the one the orchestrator
 * pane's palette uses (shellTheme.mjs), and the shimmer to Claude's own
 * `claudeShimmer`, shade for shade, the dark or the light set to match the
 * theme Claude Code believes it is on; a fade from a warning colour toward an
 * anchor (the pane's background and text in both looks, and white) becomes the
 * same fade from its orange. A colour it leaves alone is reported to the
 * optional `log`, so a miss can be found.
 * Only truecolor foregrounds are rewritten: basic and 256-colour yellows, and
 * backgrounds, are not (they are only reported). Imports only the palette.
 */
import { shellPalette } from "./shellTheme.mjs";

// Claude Code's own `claude` orange, the same in both of its themes, as [r, g, b]; it stays as it is.
const CLAUDE = [215, 119, 87];
// Per theme, the triangle claude -> warning -> warningShimmer of Claude Code (and the same for its daltonized
// pair) and the one it maps onto, claude -> Claude orange (#d97757 dark, #c96442 light) -> `claudeShimmer`, as [r, g, b].
const THEMES = [
  {
    name: "dark",
    warning: [255, 193, 7],
    shimmer: [255, 223, 57],
    daltonizedWarning: [255, 204, 0],
    daltonizedShimmer: [255, 234, 50],
    orange: [217, 119, 87],
    orangeShimmer: [235, 159, 127],
  },
  {
    name: "light",
    warning: [150, 108, 30],
    shimmer: [200, 158, 80],
    daltonizedWarning: [255, 153, 0],
    daltonizedShimmer: [255, 183, 50],
    orange: [201, 100, 66],
    orangeShimmer: [245, 149, 117],
  },
];
// The triangles to test a colour against: each theme's own pair, then its daltonized pair.
const TRIANGLES = THEMES.flatMap((theme) => [
  { theme, warning: theme.warning, shimmer: theme.shimmer },
  { theme, warning: theme.daltonizedWarning, shimmer: theme.daltonizedShimmer },
]);
// Every warning-family colour, with the orange it becomes: the start of a fade.
const WARNING_FAMILY = THEMES.flatMap((t) => [
  { colour: t.warning, orange: t.orange },
  { colour: t.shimmer, orange: t.orangeShimmer },
  { colour: t.daltonizedWarning, orange: t.orange },
  { colour: t.daltonizedShimmer, orange: t.orangeShimmer },
]);

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
// What a warning colour fades to or from: the Claude orchestrator pane's background and text in both looks
// (the provider palette), and white. Pure black is not one: Solarized's yellow rgb(181,137,0) lies 5 from
// the segment between the dark warning colour and black, and would turn orange.
const ANCHORS = [
  ...[true, false].flatMap((dark) => {
    const { background, foreground } = shellPalette("claude", dark).terminal;
    return [hexRgb(background), hexRgb(foreground)];
  }),
  [255, 255, 255],
];

// Colours of Claude Code's that are not warnings, however near a warning colour or a fade they lie: never rewritten,
// within EXCLUDED_MARGIN per channel. The ultrathink rainbow's yellow and orange and their shimmers, fast mode's, chrome's.
const EXCLUDED = [
  [250, 195, 95],
  [255, 225, 155],
  [245, 139, 87],
  [255, 185, 137],
  [255, 106, 0],
  [255, 150, 50],
  [251, 188, 4],
];
const EXCLUDED_MARGIN = 2;

// How far, as a Euclidean distance in RGB, a colour may lie from a triangle or a fade and still count as on it.
const TOLERANCE = 6;
// A fade is only followed while at least this share of the warning colour is left in the blend.
const MIN_WARNING_SHARE = 0.15;
// How far a colour may lie from a triangle and, left alone, still be reported as a near miss; and how many colours are reported.
const NEAR_MISS = 40;
const MAX_REPORTED = 60;
// A colour left alone that reads as a warning at a glance: warm hue (degrees), saturated, not dark.
const WARM_HUE = [25, 65];
const WARM_MIN_SATURATION = 0.35;
const WARM_MIN_VALUE = 0.3;
// 256-colour palette entries (as written in `38;5;n`) that are yellow or amber, and the basic yellow foregrounds.
const YELLOW_256 = new Set(["3", "11", "178", "214", "220", "226"]);
const YELLOW_BASIC = new Set(["33", "93"]);

const sub = (x, y) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]];
const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
/** The point a share t of the way from a to b. */
const lerp = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);

/** Whether c is one of Claude Code's non-warning colours (EXCLUDED), give or take EXCLUDED_MARGIN per channel. */
const isExcluded = (c) => EXCLUDED.some((e) => e.every((v, k) => Math.abs(c[k] - v) <= EXCLUDED_MARGIN));

/** The weights [a, b, c] of the corners of triangle a, b, c at the point of it closest to p. */
function closestWeights(p, a, b, c) {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [1 - v, v, 0];
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [1 - w, 0, w];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [0, 1 - w, w];
  }
  const denominator = 1 / (va + vb + vc);
  const v = vb * denominator;
  const w = vc * denominator;
  return [1 - v - w, v, w];
}

/**
 * How far p lies from the segment a to b, how far along it (0 at a, 1 at b) its closest point is, and how far
 * from a that point is: { t, distance, along }.
 */
function onSegment(p, a, b) {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / dot(ab, ab)));
  return { t, distance: Math.hypot(...sub(p, lerp(a, b, t))), along: t * Math.hypot(...ab) };
}

/**
 * The fade a colour is on: within TOLERANCE of the segment from a warning-family colour to an anchor, with at
 * least MIN_WARNING_SHARE of the warning colour in it and its closest point more than TOLERANCE from the warning
 * colour itself (nearer than that is the triangle's business). The orange is the same share of the way along the
 * segment from that colour's orange to the anchor. The nearest segment if several fit. Undefined if none:
 * { orange, distance }.
 */
function fadeOrange(c) {
  let best;
  for (const { colour, orange } of WARNING_FAMILY) {
    for (const anchor of ANCHORS) {
      const { t, distance, along } = onSegment(c, colour, anchor);
      if (distance > TOLERANCE || t > 1 - MIN_WARNING_SHARE || along <= TOLERANCE) continue;
      if (!best || distance < best.distance) best = { distance, t, orange, anchor };
    }
  }
  return best && { orange: lerp(best.orange, best.anchor, best.t), distance: best.distance };
}

/** Hue (degrees), saturation and value of an [r, g, b]; the hue is 0 for a grey. */
function hsv([r, g, b]) {
  const max = Math.max(r, g, b);
  const span = max - Math.min(r, g, b);
  let hue = 0;
  if (span > 0) {
    if (max === r) hue = ((g - b) / span + 6) % 6;
    else if (max === g) hue = (b - r) / span + 2;
    else hue = (r - g) / span + 4;
  }
  return { hue: hue * 60, saturation: max === 0 ? 0 : span / max, value: max / 255 };
}

const isWarm = (c) => {
  const { hue, saturation, value } = hsv(c);
  return hue >= WARM_HUE[0] && hue <= WARM_HUE[1] && saturation >= WARM_MIN_SATURATION && value >= WARM_MIN_VALUE;
};

// Whole SGR sequences; the colon form of a colour is one parameter, so `:` belongs to a parameter.
const SGR = /\x1b\[([0-9;:]*)m/g;
// A trailing CSI still waiting for its final byte (or an ESC waiting for its `[`): held back for the next chunk.
const OPEN = /\x1b(?:\[[0-9;:]{0,48})?$/;

/**
 * The r;g;b orange for a colour on (or within TOLERANCE of) a theme's triangle or on a fade from a warning colour,
 * else undefined, except for Claude Code's non-warning colours, which are never rewritten. A colour on both goes
 * with the triangle unless a fade is strictly nearer. A colour left alone goes to `hooks.left(c, distance, theme)`:
 * its distance from the nearest triangle, and that triangle's theme.
 */
function rgb(parts, hooks) {
  const c = parts.map(Number);
  if (isExcluded(c)) return undefined;
  let best;
  for (const { theme, warning, shimmer } of TRIANGLES) {
    const weights = closestWeights(c, CLAUDE, warning, shimmer);
    const corners = [CLAUDE, warning, shimmer];
    const distance = Math.hypot(...c.map((v, k) => v - (weights[0] * corners[0][k] + weights[1] * corners[1][k] + weights[2] * corners[2][k])));
    if (!best || distance < best.distance) best = { theme, weights, distance };
  }
  const faded = fadeOrange(c);
  if (best.distance <= TOLERANCE && !(faded && faded.distance < best.distance)) {
    const [a, b, g] = best.weights;
    const { orange, orangeShimmer } = best.theme;
    return CLAUDE.map((v, k) => Math.round(a * v + b * orange[k] + g * orangeShimmer[k])).join(";");
  }
  if (faded) return faded.orange.map(Math.round).join(";");
  hooks?.left?.(c, best.distance, best.theme.name);
  return undefined;
}

/** The parameters of one SGR sequence, with a warning-coloured foreground made orange. */
function recolourParams(text, hooks) {
  const params = text.split(";");
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p.includes(":")) {
      // 38:2::r:g:b, or 38:2:r:g:b without the colour-space slot: the last three are the colour.
      const parts = p.split(":");
      if (parts[0] === "38" && parts[1] === "5" && YELLOW_256.has(parts[2])) hooks?.yellow?.(`38;5;${parts[2]}`);
      const orange = parts[0] === "38" && parts[1] === "2" && parts.length >= 5 && rgb(parts.slice(-3), hooks);
      if (orange) params[i] = [...parts.slice(0, -3), ...orange.split(";")].join(":");
    } else if (p === "38" || p === "48") {
      // 38;2;r;g;b and 48;2;r;g;b take five parameters, 38;5;n and 48;5;n three: skip the colour's own numbers, which are not codes.
      const width = params[i + 1] === "2" ? 5 : params[i + 1] === "5" ? 3 : 1;
      if (p === "38" && width === 3 && YELLOW_256.has(params[i + 2])) hooks?.yellow?.(`38;5;${params[i + 2]}`);
      const orange = p === "38" && width === 5 && i + 4 < params.length && rgb(params.slice(i + 2, i + 5), hooks);
      if (orange) params.splice(i + 2, 3, ...orange.split(";"));
      i += width - 1;
    } else if (YELLOW_BASIC.has(p)) {
      hooks?.yellow?.(p);
    }
  }
  return params.join(";");
}

/**
 * Makes Claude Code's warning colour orange, in a stream of output cut into chunks anywhere. `hooks`, if given,
 * hears of what is left alone: `left(c, distance, theme)` for a truecolor foreground, `yellow(code)` for a basic
 * or 256-colour yellow foreground (`33`, `93`, `38;5;n`).
 */
export function recolourWarning(text, hooks) {
  return text.replace(SGR, (_, params) => `\x1b[${recolourParams(params, hooks)}m`);
}

/**
 * One program's output, chunk by chunk: write() returns the chunk recoloured. A
 * sequence cut at the end of a chunk is held back and prepended to the next;
 * everything before it goes out at once. flush() hands back what is still held.
 * `log`, if given, gets a line (colours only, never text) for each distinct colour
 * left alone that is a near miss (within NEAR_MISS of a triangle) or warm and
 * saturated, up to MAX_REPORTED, and one line the first time a basic or 256-colour
 * yellow foreground is drawn.
 */
export function createRecolour({ log } = {}) {
  let held = "";
  const reported = new Set();
  let yellowSeen = false;
  const hooks = log
    ? {
        left(c, distance, theme) {
          const key = c.join(",");
          if (reported.size >= MAX_REPORTED || reported.has(key)) return;
          if (distance <= NEAR_MISS) {
            reported.add(key);
            log(`recolour: left rgb(${key}), ${distance.toFixed(1)} from the ${theme} triangle`);
          } else if (isWarm(c)) {
            reported.add(key);
            log(`recolour: left rgb(${key}), warm, hue ${hsv(c).hue.toFixed(0)}`);
          }
        },
        yellow(code) {
          if (yellowSeen) return;
          yellowSeen = true;
          log(`recolour: Claude Code drew a basic or 256-colour yellow foreground (${code}), which is not rewritten`);
        },
      }
    : undefined;
  return {
    write(chunk) {
      const text = held + chunk;
      const open = OPEN.exec(text);
      held = open ? open[0] : "";
      return recolourWarning(open ? text.slice(0, open.index) : text, hooks);
    },
    flush() {
      const rest = held;
      held = "";
      return rest;
    },
  };
}
