// Run with `pnpm test`. Covers the rewrite of Claude Code's warning colour (which draws
// "auto mode on"), its shimmer, its daltonized pairs and the fades between them and the
// pane's colours to Claude orange and Claude's shimmer (mcp/term/recolour.mjs).
// No terminal program is started.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRecolour, recolourWarning } from "../mcp/term/recolour.mjs";
import { shellPalette } from "../mcp/term/shellTheme.mjs";

const DARK_GOLD = "\x1b[38;2;255;193;7m";
const LIGHT_GOLD = "\x1b[38;2;150;108;30m";
const DARK_ORANGE = "\x1b[38;2;217;119;87m";
const LIGHT_ORANGE = "\x1b[38;2;201;100;66m";

const fg = (c) => `\x1b[38;2;${c.join(";")}m`;
const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** The point a share t of the way from a to b, as it would be drawn (rounded) or, unrounded, as it is expected. */
const mix = (a, b, t) => a.map((v, k) => v + (b[k] - v) * t);
const drawn = (c) => c.map(Math.round);
const WHITE = [255, 255, 255];

// The two looks of Claude Code's theme and of the Claude orchestrator pane: warning and shimmer colours,
// the oranges they become, and the pane's own background and text.
const LOOKS = [
  { name: "dark", dark: true, warning: [255, 193, 7], shimmer: [255, 223, 57], orange: [217, 119, 87], orangeShimmer: [235, 159, 127] },
  { name: "light", dark: false, warning: [150, 108, 30], shimmer: [200, 158, 80], orange: [201, 100, 66], orangeShimmer: [245, 149, 117] },
].map((look) => {
  const { background, foreground } = shellPalette("claude", look.dark).terminal;
  return { ...look, background: hexRgb(background), foreground: hexRgb(foreground) };
});

/** Asserts that a faded input colour comes out as `expected`, give or take 2 per channel (the input is rounded). */
function assertFade(input, expected, label) {
  const out = recolourWarning(fg(input));
  const m = /^\x1b\[38;2;(\d+);(\d+);(\d+)m$/.exec(out);
  assert.ok(m, `${label}: ${JSON.stringify(out)}`);
  const got = m.slice(1).map(Number);
  assert.notDeepEqual(got, input, `${label}: left as it was`);
  expected.forEach((v, k) => assert.ok(Math.abs(got[k] - v) <= 2, `${label}: got rgb(${got}), expected about rgb(${drawn(expected)})`));
}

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
  // The light theme's: 40% of the way from (150,108,30) to (200,158,80) is 40% of the way from (201,100,66) to (245,149,117).
  assert.equal(recolourWarning("\x1b[38;2;170;128;50m"), "\x1b[38;2;219;120;86m");
});

test("a colour slightly off the range still maps; one far from it is untouched", () => {
  // 2 off the dark midpoint (255,208,32) in red: within tolerance, same t of 0.5.
  assert.equal(recolourWarning("\x1b[38;2;253;208;32m"), "\x1b[38;2;226;139;107m");
  // Past the shimmer end, clamped to it and still within tolerance: (255,223,60) is 3 from (255,223,57).
  assert.equal(recolourWarning("\x1b[38;2;255;223;60m"), "\x1b[38;2;235;159;127m");
  // Adjusted for this change: (255,193,100) is no longer "far", it lies on the light-daltonized warning's fade
  // to white, which is now followed; (255,255,100) lies on no triangle and no fade.
  for (const sgr of ["\x1b[38;2;255;255;0m", "\x1b[38;2;255;255;100m", "\x1b[38;2;255;193;40m", "\x1b[38;2;175;133;100m"]) {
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

test("a blend of Claude Code's own orange and the warning colour maps to the same blend of the oranges", () => {
  // Midpoint of claude (215,119,87) and dark warning (255,193,7) is (235,156,47): half of (215,119,87) and (217,119,87).
  assert.equal(recolourWarning("\x1b[38;2;235;156;47m"), "\x1b[38;2;216;119;87m");
  assert.equal(recolourWarning("\x1b[38:2::235:156:47m"), "\x1b[38:2::216:119:87m");
  // Claude's own orange stays as it is.
  assert.equal(recolourWarning("\x1b[38;2;215;119;87m"), "\x1b[38;2;215;119;87m");
});

test("the centre of the dark triangle maps to the centre of the oranges", () => {
  // (242,178,50) is within 1 of the centroid of (215,119,87), (255,193,7), (255,223,57); weights 0.333, 0.341, 0.326.
  // Centroid of (215,119,87), (217,119,87), (235,159,127) is (222.3,132.3,100.3).
  assert.equal(recolourWarning("\x1b[38;2;242;178;50m"), "\x1b[38;2;222;132;100m");
});

test("a point on the light theme's claude-to-warning side maps between Claude's orange and the light orange", () => {
  // (183,114,59) is in the light triangle, at weights 0.5 of claude (215,119,87), 0.49 of warning (150,108,30), 0.01 of shimmer.
  // 0.5 (215,119,87) + 0.49 (201,100,66) + 0.01 (245,149,117) = (208.4,110.0,77.0).
  assert.equal(recolourWarning("\x1b[38;2;183;114;59m"), "\x1b[38;2;208;110;77m");
});

test("a colour far from both triangles is untouched", () => {
  for (const sgr of ["\x1b[38;2;30;60;200m", "\x1b[38;2;0;0;0m", "\x1b[38;2;255;255;255m"]) assert.equal(recolourWarning(sgr), sgr);
});

test("the daltonized warning and shimmer colours map to the dark or light orange and shimmer, exactly", () => {
  // Dark-daltonized (255,204,0) and (255,234,50) onto the dark orange (217,119,87) and shimmer (235,159,127).
  assert.equal(recolourWarning("\x1b[38;2;255;204;0m"), DARK_ORANGE);
  assert.equal(recolourWarning("\x1b[38;2;255;234;50m"), "\x1b[38;2;235;159;127m");
  // Light-daltonized (255,153,0) and (255,183,50) onto the light orange (201,100,66) and shimmer (245,149,117).
  assert.equal(recolourWarning("\x1b[38;2;255;153;0m"), LIGHT_ORANGE);
  assert.equal(recolourWarning("\x1b[38;2;255;183;50m"), "\x1b[38;2;245;149;117m");
});

test("a shade between a daltonized warning and its shimmer maps to the same point between the oranges", () => {
  // Midpoint (255,219,25): the midpoint of (217,119,87) and (235,159,127).
  assert.equal(recolourWarning("\x1b[38;2;255;219;25m"), "\x1b[38;2;226;139;107m");
});

test("the daltonized colours are rewritten in a combined SGR and in the colon form, not as a background", () => {
  assert.equal(recolourWarning("\x1b[1;38;2;255;204;0;4m"), "\x1b[1;38;2;217;119;87;4m");
  assert.equal(recolourWarning("\x1b[38:2::255:153:0m"), "\x1b[38:2::201:100:66m");
  assert.equal(recolourWarning("\x1b[38:2:255:234:50m"), "\x1b[38:2:235:159:127m");
  for (const sgr of ["\x1b[48;2;255;204;0m", "\x1b[48;2;255;153;0m", "\x1b[48:2::255:183:50m"]) assert.equal(recolourWarning(sgr), sgr);
});

// --- Fades toward the pane's colours and white ---

test("a fade from the pane's background to the warning colour lands on the same fade from the orange", () => {
  for (const look of LOOKS) {
    for (const share of [0.25, 0.5, 0.75]) {
      assertFade(drawn(mix(look.background, look.warning, share)), mix(look.background, look.orange, share), `${look.name} background to warning, ${share}`);
    }
  }
});

test("a fade from the warning colour to the pane's text lands on the same fade from the orange", () => {
  for (const look of LOOKS) {
    for (const share of [0.25, 0.5, 0.75]) {
      assertFade(drawn(mix(look.warning, look.foreground, share)), mix(look.orange, look.foreground, share), `${look.name} warning to text, ${share}`);
    }
  }
});

test("a fade of the shimmer colour to or from the pane's colours uses the shimmer orange", () => {
  for (const look of LOOKS) {
    assertFade(drawn(mix(look.background, look.shimmer, 0.5)), mix(look.background, look.orangeShimmer, 0.5), `${look.name} background to shimmer`);
    assertFade(drawn(mix(look.shimmer, look.foreground, 0.5)), mix(look.orangeShimmer, look.foreground, 0.5), `${look.name} shimmer to text`);
  }
});

test("a fade of the dark warning colour to white is followed while a fair share of the warning colour is left", () => {
  const [warning, orange] = [LOOKS[0].warning, LOOKS[0].orange];
  for (const t of [0.2, 0.5, 0.8]) assertFade(drawn(mix(warning, WHITE, t)), mix(orange, WHITE, t), `dark warning to white, ${t}`);
  // 90% of the way to white leaves 10% of the warning colour: below the share a fade needs. White, the pane's
  // background and its text are not fades at all.
  for (const c of [drawn(mix(warning, WHITE, 0.9)), WHITE, LOOKS[0].background, LOOKS[0].foreground]) assert.equal(recolourWarning(fg(c)), fg(c));
});

test("a fade is rewritten in a combined SGR and in the colon form", () => {
  const plain = recolourWarning(fg([248, 215, 116]));
  assert.notEqual(plain, fg([248, 215, 116]));
  const inner = plain.slice(2, -1); // 38;2;r;g;b
  const [r, g, b] = inner.split(";").slice(2);
  assert.equal(recolourWarning("\x1b[1;38;2;248;215;116;4m"), `\x1b[1;${inner};4m`);
  assert.equal(recolourWarning("\x1b[38:2::248:215:116m"), `\x1b[38:2::${r}:${g}:${b}m`);
  assert.equal(recolourWarning("\x1b[48;2;248;215;116m"), "\x1b[48;2;248;215;116m");
});

test("a fade split across chunks is rewritten, at any cut", () => {
  const whole = `before ${fg([255, 224, 131])}fading\x1b[39m after`;
  const want = recolourWarning(whole);
  assert.notEqual(want, whole);
  for (let cut = 0; cut <= whole.length; cut++) {
    const r = createRecolour();
    const out = r.write(whole.slice(0, cut)) + r.write(whole.slice(cut)) + r.flush();
    assert.equal(out, want, `cut at ${cut}`);
  }
});

// --- Exclusions and syntax-highlight yellows ---

test("Claude Code's non-warning colours are never rewritten, give or take 2 per channel", () => {
  // The ultrathink rainbow's yellow and orange and their shimmers, fast mode and its shimmer, chrome yellow.
  const excluded = [[250, 195, 95], [255, 225, 155], [245, 139, 87], [255, 185, 137], [255, 106, 0], [255, 150, 50], [251, 188, 4]];
  for (const colour of excluded) {
    for (const dr of [-2, 0, 2]) {
      for (const dg of [-2, 0, 2]) {
        for (const db of [-2, 0, 2]) {
          const c = colour.map((v, k) => Math.max(0, Math.min(255, v + [dr, dg, db][k])));
          assert.equal(recolourWarning(fg(c)), fg(c), `rgb(${c}) near rgb(${colour})`);
        }
      }
    }
  }
});

test("common syntax-highlighting yellows are untouched", () => {
  // One Dark, Monokai, GitHub dark, Solarized, Dracula, and one of Gruvbox's. Gruvbox's other yellow, (250,189,47),
  // is not here: it lies 3.9 inside the dark triangle itself (tolerance 6), which this change leaves as it was.
  for (const c of [[229, 192, 123], [230, 219, 116], [227, 179, 65], [181, 137, 0], [241, 250, 140], [215, 153, 33]]) {
    assert.equal(recolourWarning(fg(c)), fg(c), `rgb(${c})`);
    const colon = `\x1b[38:2::${c.join(":")}m`;
    assert.equal(recolourWarning(colon), colon, `rgb(${c}), colon form`);
  }
});

test("basic and 256-colour yellows are untouched", () => {
  for (const sgr of ["\x1b[33m", "\x1b[93m", "\x1b[1;33m", "\x1b[38;5;3m", "\x1b[38;5;11m", "\x1b[38;5;178m", "\x1b[38;5;214m", "\x1b[38;5;220m", "\x1b[38;5;226m", "\x1b[38:5:220m"]) {
    assert.equal(recolourWarning(sgr), sgr);
  }
});

// --- Diagnostics ---

test("a near miss is reported once per colour; a background, a far colour and a rewritten colour are not", () => {
  const lines = [];
  const r = createRecolour({ log: (line) => lines.push(line) });
  // (255,193,60) is 9.7 from the dark triangle, off the warning colour by 53 in blue.
  const near = "\x1b[38;2;255;193;60m";
  r.write(`${near}a`);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith("recolour: left rgb(255,193,60), 9.7 from the dark triangle"), lines[0]);
  // A second write of the same colour: not logged again.
  r.write(`${near}b`);
  assert.equal(lines.length, 1);
  // A far colour, a rewritten colour and a background are not logged.
  r.write("\x1b[38;2;30;60;200m");
  r.write(DARK_GOLD);
  r.write("\x1b[48;2;255;193;61m");
  assert.equal(lines.length, 1);
});

test("a warm, saturated colour that is left alone is reported once, with its hue, and no text", () => {
  const lines = [];
  const r = createRecolour({ log: (line) => lines.push(line) });
  // (190,104,0) is 49 from the nearest triangle (past a near miss): hue 33 degrees, saturation 1, value 0.75.
  r.write("\x1b[38;2;190;104;0msecret\x1b[0m");
  r.write("\x1b[38:2::190:104:0msecret\x1b[0m");
  assert.deepEqual(lines, ["recolour: left rgb(190,104,0), warm, hue 33"]);
  // Not warm (blue, green, red, grey), too dark, an excluded colour, a rewritten colour and a background: not logged.
  for (const c of ["30;60;200", "100;200;0", "200;30;30", "200;190;180", "60;40;0", "255;106;0", "255;193;7"]) r.write(`\x1b[38;2;${c}m`);
  r.write("\x1b[48;2;190;105;0m");
  assert.equal(lines.length, 1);
  assert.ok(!lines.join("\n").includes("secret"));
});

test("at most 60 distinct colours are reported per start", () => {
  const lines = [];
  const r = createRecolour({ log: (line) => lines.push(line) });
  // Each of these is warm and saturated, and none lies on a triangle or a fade.
  for (let red = 100; red < 200; red++) r.write(`\x1b[38;2;${red};${Math.round(red * 0.55)};0m`);
  assert.equal(lines.length, 60);
  assert.equal(new Set(lines).size, 60);
  for (const line of lines) assert.match(line, /triangle$|, warm, hue \d+$/);
});

test("a basic or 256-colour yellow foreground is reported once per start, without its text", () => {
  for (const sgr of ["\x1b[33m", "\x1b[93m", "\x1b[1;33;4m", "\x1b[38;5;3m", "\x1b[38;5;11m", "\x1b[38;5;178m", "\x1b[38;5;214m", "\x1b[38;5;220m", "\x1b[38;5;226m", "\x1b[38:5:220m"]) {
    const lines = [];
    const r = createRecolour({ log: (line) => lines.push(line) });
    r.write(`${sgr}secret\x1b[0m`);
    r.write(`${sgr}secret\x1b[0m\x1b[93mmore\x1b[0m\x1b[38;5;178mmore\x1b[0m`);
    assert.equal(lines.length, 1, JSON.stringify(sgr));
    assert.ok(lines[0].includes("yellow foreground"), lines[0]);
    assert.ok(!lines[0].includes("secret"));
  }
});

test("numbers that only look like a yellow code, and other colours, are not reported", () => {
  const lines = [];
  const r = createRecolour({ log: (line) => lines.push(line) });
  for (const sgr of ["\x1b[38;2;33;93;3m", "\x1b[48;2;33;93;3m", "\x1b[38:2::33:93:3m", "\x1b[38;5;196m", "\x1b[48;5;220m", "\x1b[48;5;3m", "\x1b[43m", "\x1b[0m"]) r.write(sgr);
  assert.deepEqual(lines, []);
});

test("without a logger a near miss and a warm colour are just left alone", () => {
  assert.equal(createRecolour().write("\x1b[38;2;255;193;60m"), "\x1b[38;2;255;193;60m");
  assert.equal(createRecolour().write("\x1b[38;2;190;104;0m"), "\x1b[38;2;190;104;0m");
  assert.equal(createRecolour().write("\x1b[33m"), "\x1b[33m");
});

test("other colours and other text are untouched", () => {
  for (const text of [
    "\x1b[38;2;255;193;60m",
    "\x1b[38;2;215;119;87m",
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
