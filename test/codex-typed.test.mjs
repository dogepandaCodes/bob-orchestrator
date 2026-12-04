// Run with `pnpm test`. Covers the pure parts of following `/model` and `/effort` typed into Codex's
// pane (mcp/term/codexSwitch.mjs): reading Codex's config.toml, parsing thread rollout entries,
// and the helpers that gate config changes and select the newest valid rollout setting.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  advanceConfigState,
  baselineConfig,
  codexConfigFile,
  configModel,
  decideRolloutTail,
  diffConfigValues,
  isTypedGated,
  latestRolloutSettings,
  mayHoldRolloutSettings,
  rolloutSettings,
} from "../mcp/term/codexSwitch.mjs";

/* ----------------------------------------------------------------- configModel */

test("configModel reads top-level model and model_reasoning_effort", () => {
  const text = `
model = "gpt-6.2-astra"
model_reasoning_effort = "xhigh"
`;
  assert.deepEqual(configModel(text), { model: "gpt-6.2-astra", effort: "xhigh" });
});

test("configModel handles single-quoted values, whitespace, and trailing comments", () => {
  const text = `
model   =   'gpt-6.1-sol'   # active model
model_reasoning_effort = 'medium' # reasoning level
`;
  assert.deepEqual(configModel(text), { model: "gpt-6.1-sol", effort: "medium" });
});

test("configModel handles double-quoted values followed by a comment", () => {
  const text = `
model = "gpt-6.2-astra" # current active model
model_reasoning_effort = "xhigh" # reasoning level
`;
  assert.deepEqual(configModel(text), { model: "gpt-6.2-astra", effort: "xhigh" });
});

test("configModel reads profile tables with dot-identifier header", () => {
  const text = `
profile = "fast"
model = "gpt-5"
model_reasoning_effort = "low"

[profiles.fast]
model = "gpt-6.2-astra"
model_reasoning_effort = "xhigh"
`;
  assert.deepEqual(configModel(text), { model: "gpt-6.2-astra", effort: "xhigh" });
});

test("configModel reads profile tables with quoted header form [profiles.\"name\"]", () => {
  const text = `
profile = "my.special-profile"

[profiles."my.special-profile"]
model = "gpt-6.2-sol"
model_reasoning_effort = "high"
`;
  assert.deepEqual(configModel(text), { model: "gpt-6.2-sol", effort: "high" });
});

test("configModel falls back to top-level keys if active profile omits a key", () => {
  const text = `
profile = "custom"
model = "gpt-6.2-astra"

[profiles.custom]
model_reasoning_effort = "high"
`;
  assert.deepEqual(configModel(text), { model: "gpt-6.2-astra", effort: "high" });
});

test("configModel falls back to top-level keys if profile names a missing table", () => {
  const text = `
profile = "nonexistent"
model = "gpt-6.2-astra"
model_reasoning_effort = "high"

[profiles.other]
model = "gpt-5"
`;
  assert.deepEqual(configModel(text), { model: "gpt-6.2-astra", effort: "high" });
});

test("configModel treats array-of-tables headers as other sections so keys do not count as top-level", () => {
  const text = `
[[skills.config]]
model = "gpt-5"
model_reasoning_effort = "low"

[[notice.items]]
name = "welcome"
`;
  assert.deepEqual(configModel(text), {});
});

test("configModel ignores keys inside other unrelated tables", () => {
  const text = `
model = "gpt-6.1-sol"
model_reasoning_effort = "medium"

[tui.model_availability_nux]
count = 5
model = "ignored-model"
model_reasoning_effort = "low"

[notice.migration]
model = "other-ignored"
`;
  assert.deepEqual(configModel(text), { model: "gpt-6.1-sol", effort: "medium" });
});

test("configModel returns empty object when keys exist only inside other tables", () => {
  const text = `
[tui.model_availability_nux]
model = "gpt-6.2-astra"
model_reasoning_effort = "xhigh"
`;
  assert.deepEqual(configModel(text), {});
});

test("configModel returns empty object for empty or missing text", () => {
  assert.deepEqual(configModel(""), {});
  assert.deepEqual(configModel(null), {});
  assert.deepEqual(configModel(undefined), {});
  assert.deepEqual(configModel("# only comments\n# nothing else\n"), {});
});

/* -------------------------------------------------------------- baselineConfig */

test("baselineConfig parses config text and returns initial model and effort", () => {
  const text = `
model = "gpt-6.2-astra"
model_reasoning_effort = "high"
`;
  assert.deepEqual(baselineConfig(text), { model: "gpt-6.2-astra", effort: "high" });
  assert.deepEqual(baselineConfig(""), {});
  assert.deepEqual(baselineConfig(null), {});
});

/* ------------------------------------------------------------ diffConfigValues */

test("diffConfigValues extracts only changed fields", () => {
  // Model only
  assert.deepEqual(
    diffConfigValues({ model: "gpt-6.2-astra", effort: "high" }, { model: "gpt-6.1-sol", effort: "high" }),
    { model: "gpt-6.2-astra" },
  );

  // Effort only
  assert.deepEqual(
    diffConfigValues({ model: "gpt-6.2-astra", effort: "xhigh" }, { model: "gpt-6.2-astra", effort: "high" }),
    { effort: "xhigh" },
  );

  // Both changed
  assert.deepEqual(
    diffConfigValues({ model: "gpt-6.2-astra", effort: "xhigh" }, { model: "gpt-6.1-sol", effort: "medium" }),
    { model: "gpt-6.2-astra", effort: "xhigh" },
  );

  // Neither changed
  assert.equal(
    diffConfigValues({ model: "gpt-6.2-astra", effort: "xhigh" }, { model: "gpt-6.2-astra", effort: "xhigh" }),
    null,
  );

  // Missing or null parsed (e.g. read error)
  assert.equal(diffConfigValues(null, { model: "gpt-6.2-astra" }), null);
  assert.equal(diffConfigValues(undefined, { model: "gpt-6.2-astra" }), null);

  // Initial read when lastSeen is empty
  assert.deepEqual(
    diffConfigValues({ model: "gpt-6.2-astra", effort: "high" }, {}),
    { model: "gpt-6.2-astra", effort: "high" },
  );
});

/* ---------------------------------------------------------- advanceConfigState */

test("advanceConfigState keeps previous lastSeen and stat on read error", () => {
  const current = { configSize: 100, configMtime: 5000, lastSeen: { model: "gpt-6.1-sol", effort: "medium" } };
  const stat = { size: 120, mtimeMs: 6000 };

  // Read error (text === null)
  const res = advanceConfigState(current, stat, null);
  assert.deepEqual(res.nextState, current);
  assert.equal(res.diff, null);
});

test("advanceConfigState ignores empty parse when lastSeen already has values", () => {
  const current = { configSize: 100, configMtime: 5000, lastSeen: { model: "gpt-6.1-sol", effort: "medium" } };
  const stat = { size: 120, mtimeMs: 6000 };

  // Transient empty parse (e.g. file mid-write)
  const res = advanceConfigState(current, stat, "");
  assert.deepEqual(res.nextState, current);
  assert.equal(res.diff, null);
});

test("advanceConfigState advances size, mtime, and merges lastSeen on successful read", () => {
  const current = { configSize: 100, configMtime: 5000, lastSeen: { model: "gpt-6.1-sol", effort: "medium" } };
  const stat = { size: 120, mtimeMs: 6000 };
  const text = 'model = "gpt-6.2-astra"\nmodel_reasoning_effort = "xhigh"\n';

  const res = advanceConfigState(current, stat, text);
  assert.deepEqual(res.nextState, {
    configSize: 120,
    configMtime: 6000,
    lastSeen: { model: "gpt-6.2-astra", effort: "xhigh" },
  });
  assert.deepEqual(res.diff, { model: "gpt-6.2-astra", effort: "xhigh" });
});

test("advanceConfigState preserves omitted keys from lastSeen", () => {
  const current = { configSize: 100, configMtime: 5000, lastSeen: { model: "gpt-6.1-sol", effort: "medium" } };
  const stat = { size: 120, mtimeMs: 6000 };
  const text = 'model = "gpt-6.2-astra"\n'; // effort omitted

  const res = advanceConfigState(current, stat, text);
  assert.deepEqual(res.nextState, {
    configSize: 120,
    configMtime: 6000,
    lastSeen: { model: "gpt-6.2-astra", effort: "medium" },
  });
  assert.deepEqual(res.diff, { model: "gpt-6.2-astra" });
});

test("advanceConfigState returns no diff when stat has not changed", () => {
  const current = { configSize: 100, configMtime: 5000, lastSeen: { model: "gpt-6.1-sol", effort: "medium" } };
  const stat = { size: 100, mtimeMs: 5000 };

  const res = advanceConfigState(current, stat, 'model = "gpt-6.2-astra"\n');
  assert.deepEqual(res.nextState, current);
  assert.equal(res.diff, null);
});

test("advanceConfigState handles missing file", () => {
  const current = { configSize: 100, configMtime: 5000, lastSeen: { model: "gpt-6.1-sol" } };
  const res = advanceConfigState(current, null, null);
  assert.deepEqual(res.nextState, { configSize: -1, configMtime: -1, lastSeen: { model: "gpt-6.1-sol" } });
  assert.equal(res.diff, null);
});

/* ------------------------------------------------------------- rolloutSettings */

test("rolloutSettings parses thread_settings_applied event_msg", () => {
  const line = JSON.stringify({
    type: "event_msg",
    timestamp: "2026-12-03T18:00:00.000Z",
    payload: {
      type: "thread_settings_applied",
      thread_settings: {
        model: "gpt-6.2-astra",
        reasoning_effort: "xhigh",
      },
    },
  });
  assert.deepEqual(rolloutSettings(line), {
    model: "gpt-6.2-astra",
    effort: "xhigh",
    at: Date.parse("2026-12-03T18:00:00.000Z"),
  });
});

test("rolloutSettings parses turn_context entry with collaboration_mode settings", () => {
  const line = JSON.stringify({
    type: "turn_context",
    timestamp: "2026-12-03T18:05:00.000Z",
    payload: {
      model: "gpt-6.1-sol",
      collaboration_mode: {
        settings: {
          reasoning_effort: "high",
        },
      },
    },
  });
  assert.deepEqual(rolloutSettings(line), {
    model: "gpt-6.1-sol",
    effort: "high",
    at: Date.parse("2026-12-03T18:05:00.000Z"),
  });
});

test("rolloutSettings parses turn_context with top-level reasoning_effort or effort", () => {
  const line = JSON.stringify({
    type: "turn_context",
    timestamp: "2026-12-03T18:10:00.000Z",
    payload: {
      model: "gpt-6.2-astra",
      reasoning_effort: "medium",
    },
  });
  assert.deepEqual(rolloutSettings(line), {
    model: "gpt-6.2-astra",
    effort: "medium",
    at: Date.parse("2026-12-03T18:10:00.000Z"),
  });
});

test("rolloutSettings handles extra unknown keys gracefully", () => {
  const line = JSON.stringify({
    type: "event_msg",
    timestamp: "2026-12-03T18:15:00.000Z",
    extra_field: 123,
    payload: {
      type: "thread_settings_applied",
      thread_settings: {
        model: "gpt-6.1-sol",
        reasoning_effort: "low",
        unknown_flag: true,
      },
      additional_info: "some text",
    },
  });
  assert.deepEqual(rolloutSettings(line), {
    model: "gpt-6.1-sol",
    effort: "low",
    at: Date.parse("2026-12-03T18:15:00.000Z"),
  });
});

test("rolloutSettings returns null for unrelated lines or malformed lines", () => {
  assert.equal(rolloutSettings(JSON.stringify({ type: "event_msg", payload: { type: "token_count" } })), null);
  assert.equal(rolloutSettings("not json at all"), null);
  assert.equal(rolloutSettings('{"broken": json'), null);
  assert.equal(rolloutSettings(""), null);
});

test("mayHoldRolloutSettings pre-filters cheaply", () => {
  assert.equal(mayHoldRolloutSettings('{"payload":{"type":"thread_settings_applied"}}'), true);
  assert.equal(mayHoldRolloutSettings('{"type":"turn_context"}'), true);
  assert.equal(mayHoldRolloutSettings('{"type":"token_count"}'), false);
  assert.equal(mayHoldRolloutSettings(""), false);
});

/* ------------------------------------------------------------- decision helpers */

test("isTypedGated checks whether input was within the 5 s window", () => {
  const now = 10000;
  assert.equal(isTypedGated(now - 1000, now), true);
  assert.equal(isTypedGated(now - 5000, now), true);
  assert.equal(isTypedGated(now - 5001, now), false);
  assert.equal(isTypedGated(now - 20000, now), false);
  assert.equal(isTypedGated(0, now), false);
  assert.equal(isTypedGated(null, now), false);
});

test("decideRolloutTail finds qualifying entry or stops when older than sinceMs", () => {
  const sinceMs = Date.parse("2026-12-03T18:05:00.000Z");
  const olderTime = "2026-12-03T18:00:00.000Z";
  const appliedTime = "2026-12-03T18:07:00.000Z";
  const newerTime = "2026-12-03T18:10:00.000Z";

  // Qualifying entry found
  const qualifying = JSON.stringify({
    type: "event_msg",
    timestamp: newerTime,
    payload: {
      type: "thread_settings_applied",
      thread_settings: { model: "gpt-6.2-astra", reasoning_effort: "xhigh" },
    },
  });
  assert.deepEqual(decideRolloutTail([qualifying], { sinceMs, lastAppliedAt: 0, hasMore: true }), {
    action: "apply",
    setting: { model: "gpt-6.2-astra", effort: "xhigh", at: Date.parse(newerTime) },
  });

  // Settings entry newer than sinceMs but at or before lastAppliedAt is skipped and continues scanning
  const alreadyApplied = JSON.stringify({
    type: "event_msg",
    timestamp: appliedTime,
    payload: {
      type: "thread_settings_applied",
      thread_settings: { model: "gpt-6.1-sol", reasoning_effort: "medium" },
    },
  });
  assert.deepEqual(
    decideRolloutTail([alreadyApplied], { sinceMs, lastAppliedAt: Date.parse(appliedTime), hasMore: true }),
    { action: "widen" },
  );
  assert.deepEqual(
    decideRolloutTail([alreadyApplied], { sinceMs, lastAppliedAt: Date.parse(appliedTime), hasMore: false }),
    { action: "stop" },
  );

  // Settings entry older than sinceMs stops immediately (does not widen)
  const olderSettings = JSON.stringify({
    type: "event_msg",
    timestamp: olderTime,
    payload: {
      type: "thread_settings_applied",
      thread_settings: { model: "gpt-5", reasoning_effort: "low" },
    },
  });
  assert.deepEqual(decideRolloutTail([olderSettings], { sinceMs, lastAppliedAt: 0, hasMore: true }), {
    action: "stop",
  });

  // Any entry with timestamp older than sinceMs stops immediately
  const olderMsg = JSON.stringify({
    type: "event_msg",
    timestamp: olderTime,
    payload: { type: "token_count" },
  });
  assert.deepEqual(decideRolloutTail([olderMsg], { sinceMs, lastAppliedAt: 0, hasMore: true }), {
    action: "stop",
  });

  // No qualifying entry and no stop condition widens when hasMore is true
  const newerMsg = JSON.stringify({
    type: "event_msg",
    timestamp: newerTime,
    payload: { type: "token_count" },
  });
  assert.deepEqual(decideRolloutTail([newerMsg], { sinceMs, lastAppliedAt: 0, hasMore: true }), {
    action: "widen",
  });
  assert.deepEqual(decideRolloutTail([newerMsg], { sinceMs, lastAppliedAt: 0, hasMore: false }), {
    action: "stop",
  });
});

test("latestRolloutSettings picks the newest entry and ignores entries older than start or lastAppliedAt", () => {
  const t1 = Date.parse("2026-12-03T18:00:00.000Z");
  const t2 = Date.parse("2026-12-03T18:05:00.000Z");
  const t3 = Date.parse("2026-12-03T18:10:00.000Z");

  const line1 = JSON.stringify({
    type: "event_msg",
    timestamp: "2026-12-03T18:00:00.000Z",
    payload: {
      type: "thread_settings_applied",
      thread_settings: { model: "gpt-5", reasoning_effort: "low" },
    },
  });
  const line2 = JSON.stringify({
    type: "turn_context",
    timestamp: "2026-12-03T18:05:00.000Z",
    payload: { model: "gpt-6.1-sol", collaboration_mode: { settings: { reasoning_effort: "medium" } } },
  });
  const line3 = JSON.stringify({
    type: "event_msg",
    timestamp: "2026-12-03T18:10:00.000Z",
    payload: {
      type: "thread_settings_applied",
      thread_settings: { model: "gpt-6.2-astra", reasoning_effort: "xhigh" },
    },
  });

  const lines = [line1, line2, line3];

  // All valid -> newest (line3)
  assert.deepEqual(latestRolloutSettings(lines, { sinceMs: t1, lastAppliedAt: 0 }), {
    model: "gpt-6.2-astra",
    effort: "xhigh",
    at: t3,
  });

  // sinceMs after line1 -> only line2 and line3 considered -> line3
  assert.deepEqual(latestRolloutSettings(lines, { sinceMs: t2, lastAppliedAt: 0 }), {
    model: "gpt-6.2-astra",
    effort: "xhigh",
    at: t3,
  });

  // lastAppliedAt equals t2 -> line2 ignored, line3 picked
  assert.deepEqual(latestRolloutSettings(lines, { sinceMs: t1, lastAppliedAt: t2 }), {
    model: "gpt-6.2-astra",
    effort: "xhigh",
    at: t3,
  });

  // lastAppliedAt equals t3 -> nothing newer
  assert.equal(latestRolloutSettings(lines, { sinceMs: t1, lastAppliedAt: t3 }), null);
});

test("codexConfigFile respects CODEX_HOME and falls back to homedir/.codex", () => {
  assert.equal(codexConfigFile({ CODEX_HOME: "/custom/codex" }, "/home/user"), "/custom/codex/config.toml");
  assert.equal(codexConfigFile({}, "/home/user"), "/home/user/.codex/config.toml");
});
