import { test } from "node:test";
import assert from "node:assert/strict";
import { codexLevelsFrom, icaEfforts } from "../mcp/term/clis.mjs";

// The shape `codex debug models --bundled` prints (Codex 0.177), cut down.
const level = (effort) => ({ effort, description: `${effort} reasoning` });
const CATALOG = JSON.stringify({
  models: [
    { slug: "gpt-6.3-astra", visibility: "list", default_reasoning_level: "low", supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"].map(level) },
    { slug: "gpt-6.2-sol", visibility: "list", default_reasoning_level: "low", supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max", "ultra"].map(level) },
    { slug: "gpt-6-luna", visibility: "list", default_reasoning_level: "medium", supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max"].map(level) },
    { slug: "gpt-5.5", visibility: "list", default_reasoning_level: "medium", supported_reasoning_levels: ["low", "medium", "high", "xhigh"].map(level) },
    { slug: "gpt-daybreak-red-latest", visibility: "hide", default_reasoning_level: "medium", supported_reasoning_levels: ["low", "secret"].map(level) },
    { slug: "bad slug; rm -rf", visibility: "list", supported_reasoning_levels: [level("low")] },
    { slug: "gpt-odd", visibility: "list", supported_reasoning_levels: [level("high"), level("$(boom)"), level("high"), { effort: 5 }] },
  ],
});

test("a Codex model on ICA takes the levels Codex's own catalog lists for it, max and ultra included", () => {
  const catalog = codexLevelsFrom(CATALOG);
  assert.deepEqual(icaEfforts("codex", "gpt-6.2-sol", catalog), ["low", "medium", "high", "xhigh", "max", "ultra"]);
  assert.deepEqual(icaEfforts("codex", "gpt-6-luna", catalog), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(icaEfforts("codex", "gpt-5.5", catalog), ["low", "medium", "high", "xhigh"]);
  // A gateway's provider prefix or capitals don't hide a model.
  assert.deepEqual(icaEfforts("codex", "openai/GPT-6.2-Sol", catalog), ["low", "medium", "high", "xhigh", "max", "ultra"]);
  // A hidden model is still known: ICA may serve it.
  assert.deepEqual(icaEfforts("codex", "gpt-daybreak-red-latest", catalog), ["low", "secret"]);
});

test("before a model is picked, every level Codex's listed models take is offered, in Codex's order", () => {
  assert.deepEqual(icaEfforts("codex", undefined, codexLevelsFrom(CATALOG)), ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
});

test("a model the catalog doesn't name, or no catalog at all, falls back to low/medium/high for GPT models", () => {
  const catalog = codexLevelsFrom(CATALOG);
  assert.deepEqual(icaEfforts("codex", "gpt-6.9-nova", catalog), ["low", "medium", "high"]);
  assert.deepEqual(icaEfforts("codex", "llama-4", catalog), []);
  const none = codexLevelsFrom("not json");
  assert.equal(none.models.size, 0);
  assert.deepEqual(icaEfforts("codex", "gpt-6.2-sol", none), ["low", "medium", "high"]);
  assert.deepEqual(icaEfforts("codex", undefined, none), ["low", "medium", "high"]);
});

test("ids and levels that don't look like ids are dropped, and each level is kept once", () => {
  const catalog = codexLevelsFrom(CATALOG);
  assert.equal(catalog.models.has("bad slug; rm -rf"), false);
  assert.deepEqual(catalog.models.get("gpt-odd").efforts, ["high"]);
  assert.equal(catalog.models.get("gpt-6.2-sol").defaultEffort, "low");
});

test("the other CLIs keep their own levels", () => {
  const catalog = codexLevelsFrom(CATALOG);
  assert.deepEqual(icaEfforts("claude", "claude-opus-5-5", catalog), ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(icaEfforts("claude", "claude-haiku-5-5", catalog), []);
  assert.deepEqual(icaEfforts("opencode", "gpt-6.2-sol", catalog), []);
});
