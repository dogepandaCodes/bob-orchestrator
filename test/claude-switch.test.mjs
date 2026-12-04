// Run with `pnpm test`. Covers the pure parts of switching Claude Code's model and effort inside
// its running session (mcp/term/claudeSwitch.mjs): the commands typed, the mid-reply check and the
// matchers for what Claude Code says back. No terminal program is started.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLEAR_INPUT, afterCommand, effortCommand, effortConfirmed, isReplying, modelCommand, modelConfirmed, rejected, switchSteps } from "../mcp/term/claudeSwitch.mjs";

test("the commands typed: model only, effort only, and both in that order", () => {
  assert.equal(modelCommand("claude-opus-5-5"), "/model claude-opus-5-5");
  assert.equal(effortCommand("high"), "/effort high");
  assert.deepEqual(switchSteps({ model: "claude-opus-5-5" }).map((s) => s.command), ["/model claude-opus-5-5"]);
  assert.deepEqual(switchSteps({ effort: "low" }).map((s) => s.command), ["/effort low"]);
  assert.deepEqual(switchSteps({ model: "claude-opus-5-5", effort: "low" }).map((s) => [s.name, s.command]), [
    ["model", "/model claude-opus-5-5"],
    ["effort", "/effort low"],
  ]);
  assert.deepEqual(switchSteps({ model: null, effort: null }), []);
});

test("half-typed input is cleared with Ctrl+E then Ctrl+U, never Escape or Ctrl+C", () => {
  assert.equal(CLEAR_INPUT, "\x05\x15");
});

test("a screen with esc to interrupt is mid-reply; one without is not", () => {
  const replying = "Thinking...\n\n  ✻ Working… (12s · esc to interrupt)\n> ";
  const idle = "Done.\n\n> \n  ? for shortcuts";
  assert.equal(isReplying(replying), true);
  assert.equal(isReplying(idle), false);
});

const BOX_TOP = "╭" + "─".repeat(40) + "╮";
const BOX_BOTTOM = "╰" + "─".repeat(40) + "╯";

test("an idle screen whose transcript quotes esc to interrupt is not mid-reply", () => {
  const reply = ["> what does the busy check look at?", "", "⏺ It looks for `esc to interrupt` on the screen.", "", "⏺ The status reads ✻ Thinking… (12s · esc to interrupt) while it works.", "", BOX_TOP, "│ >                                        │", BOX_BOTTOM, "  ? for shortcuts"].join("\n");
  assert.equal(isReplying(reply), false);
  assert.equal(isReplying("⏺ Pressing esc to interrupt stops a reply.\n\n> \n"), false);
});

test("the phrase typed into the prompt box does not count", () => {
  assert.equal(isReplying("⏺ Done.\n\n> esc to interrupt"), false);
  assert.equal(isReplying(["⏺ Done.", "", BOX_TOP, "│ > … esc to interrupt                     │", BOX_BOTTOM, "  ? for shortcuts"].join("\n")), false);
  // Not even typed in the shape of the status line: what is at or below the prompt row never counts.
  assert.equal(isReplying("⏺ Done.\n\n> ✻ Thinking… (esc to interrupt)"), false);
  assert.equal(isReplying("⏺ Done.\n\n> \n  ✻ Thinking… (esc to interrupt)"), false);
});

test("a spinner line above the prompt is mid-reply, with the box or a blank row between", () => {
  assert.equal(isReplying("⏺ Reading the file.\n\n✻ Thinking… (12s · ↑ 1.2k tokens · esc to interrupt)\n> "), true);
  assert.equal(isReplying("✢ Pondering… (esc to interrupt)\n> \n  ? for shortcuts"), true);
  assert.equal(isReplying("⏺ Reading the file.\n\n  ✶ Pondering... (3s · esc to interrupt)\n\n\n> "), true);
  assert.equal(isReplying(["⏺ Reading the file.", "", "✻ Thinking… (12s · esc to interrupt)", "", BOX_TOP, "│ >                                        │", BOX_BOTTOM, "  ? for shortcuts"].join("\n")), true);
});

test("without a prompt row, a spinner line in the bottom rows is mid-reply", () => {
  assert.equal(isReplying("⏺ Reading the file.\n\n✻ Thinking… (12s · esc to interrupt)\n\n"), true);
  assert.equal(isReplying("✻ Thinking… (12s · esc to interrupt)\n\n\n\n\n\n\n\n\n\n\n\n"), false);
  assert.equal(isReplying("⏺ Pressing `esc to interrupt` stops a reply.\n\n"), false);
});

test("a spinner-shaped transcript line high above the prompt is not mid-reply", () => {
  const screen = ["✻ Thinking… (12s · esc to interrupt)", "⏺ one", "⏺ two", "⏺ three", "⏺ four", "", "> "].join("\n");
  assert.equal(isReplying(screen), false);
});

test("the model is confirmed by Set model to or Kept model as, after the echoed command", () => {
  const set = "> /model claude-opus-5-5\n  ⎿  Set model to Opus 5.5\n\n> ";
  const kept = "> /model claude-opus-5-5\n  ⎿  Kept model as Opus 5.5\n\n> ";
  assert.equal(modelConfirmed(set, "claude-opus-5-5"), true);
  assert.equal(modelConfirmed(kept, "claude-opus-5-5"), true);
});

test("a screen that shows only the echoed /model command is not confirmed", () => {
  assert.equal(modelConfirmed("> /model claude-opus-5-5", "claude-opus-5-5"), false);
  assert.equal(modelConfirmed("some output\n│ > /model claude-opus-5-5   │\n", "claude-opus-5-5"), false);
});

test("an earlier answer above the command, or no command on screen, is not confirmation", () => {
  const older = "> /model claude-opus-5-5\n  ⎿  Set model to Opus 5.5\n\n> /model claude-opus-5-5";
  assert.equal(modelConfirmed(older, "claude-opus-5-5"), false);
  assert.equal(modelConfirmed("  ⎿  Set model to Opus 5.5", "claude-opus-5-5"), false);
});

test("the effort is confirmed by a line setting that level, not by the echoed command", () => {
  assert.equal(effortConfirmed("> /effort high\n  ⎿  Set effort level to high\n", "high"), true);
  assert.equal(effortConfirmed("> /effort high\n  ⎿  Effort level set to high\n", "high"), true);
  assert.equal(effortConfirmed("> /effort high", "high"), false);
  // "auto" holds "to", and the echo holds "effort": still only the echo.
  assert.equal(effortConfirmed("> /effort auto", "auto"), false);
  // Another level, or the model's confirmation, is not it.
  assert.equal(effortConfirmed("> /effort high\n  ⎿  Set effort level to low\n", "high"), false);
  assert.equal(effortConfirmed("> /effort high\n  ⎿  Set model to Opus 5.5\n", "high"), false);
});

test("a model's confirmation above the effort command does not confirm the effort", () => {
  const screen = "> /model claude-opus-5-5\n  ⎿  Set model to Opus 5.5 with high effort\n> /effort high";
  assert.equal(effortConfirmed(screen, "high"), false);
});

test("an unknown command or an invalid model after the command is a rejection", () => {
  assert.equal(rejected("> /model nope\n  ⎿  Unknown command: /model\n", "/model nope"), true);
  assert.equal(rejected("> /model nope\n  ⎿  Invalid model: nope\n", "/model nope"), true);
  assert.equal(rejected("> /model nope\n  ⎿  Set model to Opus 5.5\n", "/model nope"), false);
  assert.equal(rejected("> /model nope", "/model nope"), false);
});

test("each step's matchers use its own command", () => {
  const [model, effort] = switchSteps({ model: "claude-opus-5-5", effort: "high" });
  const screen = "> /model claude-opus-5-5\n  ⎿  Set model to Opus 5.5\n> /effort high\n  ⎿  Set effort level to high\n";
  assert.equal(model.confirmed(screen), true);
  assert.equal(effort.confirmed(screen), true);
  assert.equal(effort.rejected(screen), false);
  assert.equal(effort.confirmed("> /effort high"), false);
});

test("afterCommand takes what follows the last line that echoes the command", () => {
  assert.equal(afterCommand("a\n> /model x\nb\n> /model x\nc\nd", "/model x"), "c\nd");
  assert.equal(afterCommand("> /model xy\nSet model to Y", "/model x"), null);
  assert.equal(afterCommand("nothing here", "/model x"), null);
});
