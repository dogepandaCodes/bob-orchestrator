// Run with `pnpm test`. Covers the pure parts of following `/model` and `/effort` typed into Claude
// Code's pane (mcp/term/claudeSwitch.mjs, and the transcript's expected path in mcp/devsessions.mjs):
// reading Claude Code's transcript for what it reported, mapping a reported model name to one of the
// session's models, and the helpers that keep the 100 ms look cheap. No terminal program is started.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { claudeExpectedTranscript, claudeProjectsDir } from "../mcp/devsessions.mjs";
import { completeLines, distinctErrors, mayHoldCommandOutput, modelForName, scanDue, typedChange } from "../mcp/term/claudeSwitch.mjs";

const command = (name) => JSON.stringify({ type: "user", message: { role: "user", content: `<command-name>${name}</command-name>\n<command-message>${name.slice(1)}</command-message>\n<command-args></command-args>` } });
const stdout = (text) => JSON.stringify({ type: "user", message: { role: "user", content: `<local-command-stdout>${text}</local-command-stdout>` } });
const blocks = (text) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: `<local-command-stdout>${text}</local-command-stdout>` }] } });

test("a model command's answer, with the label in backticks, names the model", () => {
  assert.deepEqual(typedChange([command("/model"), stdout("Set model to `Sonnet 5.5` and saved as your default for new sessions")]), { modelName: "Sonnet 5.5" });
});

test("Kept model as names the model too", () => {
  assert.deepEqual(typedChange([stdout("Kept model as `Opus 5.5`")]), { modelName: "Opus 5.5" });
});

test("an effort command's answer gives the level", () => {
  const xhigh = "Set effort level to xhigh (saved as your default for new sessions): Deeper reasoning than high, just below maximum (on supported models)";
  const high = "Set effort level to high (saved as your default for new sessions): Comprehensive implementation with extensive testing and documentation";
  assert.deepEqual(typedChange([command("/effort"), stdout(xhigh)]), { effort: "xhigh" });
  assert.deepEqual(typedChange([stdout(high)]), { effort: "high" });
});

// Exact texts Claude Code wrote, each as a string and as a text block.
const REAL = [
  ["Set model to `Sonnet 5.5` and saved as your default for new sessions", { modelName: "Sonnet 5.5" }],
  ["Set model to `Opus 5.5` and saved as your default for new sessions", { modelName: "Opus 5.5" }],
  ["Kept model as `Opus 5.5`", { modelName: "Opus 5.5" }],
  ["Kept model as `Opus 5.5` ", { modelName: "Opus 5.5" }],
  ["Set effort level to high (saved as your default for new sessions): Comprehensive implementation with extensive testing and documentation", { effort: "high" }],
  ["Set effort level to xhigh (saved as your default for new sessions): Deeper reasoning than high, just below maximum (on supported models)", { effort: "xhigh" }],
  [
    "Set effort level to max (this session only): Maximum capability with deepest reasoning. May use excessive tokens resulting in long response times or overthinking. Use sparingly for the hardest tasks.",
    { effort: "max" },
  ],
  ["Set model to `Opus 5.5` (this session only)", { modelName: "Opus 5.5" }],
];

test("the texts Claude Code really wrote parse, as a string and as text blocks", () => {
  for (const [text, expected] of REAL) {
    assert.deepEqual(typedChange([stdout(text)]), expected, `string: ${text}`);
    assert.deepEqual(typedChange([blocks(text)]), expected, `blocks: ${text}`);
    assert.deepEqual(typedChange([command("/model"), stdout(text)]), expected, `after a command: ${text}`);
    assert.ok(mayHoldCommandOutput(stdout(text)), `pre-filter: ${text}`);
  }
});

test("content as an array of text blocks reads the same as a string", () => {
  assert.deepEqual(typedChange([blocks("Set model to `Haiku 5.5` and saved as your default for new sessions")]), { modelName: "Haiku 5.5" });
  assert.deepEqual(typedChange([blocks("Set effort level to high (saved as your default for new sessions): x")]), { effort: "high" });
});

test("ANSI bold codes around the label are stripped", () => {
  assert.deepEqual(typedChange([stdout("Set model to \x1b[1mSonnet 5.5\x1b[22m and saved as your default for new sessions")]), { modelName: "Sonnet 5.5" });
  assert.deepEqual(typedChange([stdout("Set model to \x1b[1m`Sonnet 5.5`\x1b[0m")]), { modelName: "Sonnet 5.5" });
});

test("a model line that names an effort gives it too", () => {
  assert.deepEqual(typedChange([stdout("Set model to `Opus 5.5` with xhigh effort and saved as your default for new sessions")]), { modelName: "Opus 5.5", effort: "xhigh" });
  assert.deepEqual(typedChange([stdout("Set model to Opus 5.5 with high effort")]), { modelName: "Opus 5.5", effort: "high" });
});

test("the latest of each is returned, among unrelated entries", () => {
  const lines = [
    JSON.stringify({ type: "summary", summary: "x" }),
    command("/model"),
    stdout("Set model to `Sonnet 5.5` and saved as your default for new sessions"),
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Sure, here is the plan." }] } }),
    "not json at all <local-command-stdout>Set model to X</local-command-stdout>",
    stdout("Set effort level to low (saved as your default for new sessions): Fast"),
    JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } }),
    command("/model"),
    stdout("Kept model as `Opus 5.5`"),
    stdout("Set effort level to xhigh (saved as your default for new sessions): Deeper"),
  ];
  assert.deepEqual(typedChange(lines), { modelName: "Opus 5.5", effort: "xhigh" });
});

test("other command output, and the model's own quotes of the tags, report nothing", () => {
  assert.deepEqual(typedChange([]), {});
  assert.deepEqual(typedChange([command("/model"), stdout("Current effort level: high"), stdout("Cleared")]), {});
  const quoted = JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "<local-command-stdout>Set model to `Opus 5.5`</local-command-stdout>" }] } });
  assert.deepEqual(typedChange([quoted]), {});
});

test("only a line with the command-output tag can hold a command's output", () => {
  assert.equal(mayHoldCommandOutput(stdout("Set model to `Opus 5.5`")), true);
  assert.equal(mayHoldCommandOutput(blocks("Set model to `Opus 5.5`")), true);
  assert.equal(mayHoldCommandOutput("not json at all <local-command-stdout>x</local-command-stdout>"), true);
  assert.equal(mayHoldCommandOutput(command("/model")), false);
  assert.equal(mayHoldCommandOutput(JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "x".repeat(1000) }] } })), false);
  assert.equal(mayHoldCommandOutput(""), false);
});

test("a line without the tag is skipped without being parsed, so the rest still count", () => {
  const huge = JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", content: "Set model to `Opus 5.5`".repeat(1000) }] } });
  assert.deepEqual(typedChange([huge, stdout("Set model to `Sonnet 5.5` and saved as your default for new sessions")]), { modelName: "Sonnet 5.5" });
  assert.deepEqual(typedChange([huge]), {});
});

test("the expected transcript path is the projects folder, the cwd with every non-alphanumeric character as a dash, and the id", () => {
  const id = "0f1e2d3c-aaaa-bbbb-cccc-1234567890ab";
  assert.equal(claudeExpectedTranscript(id, "/Users/randy/work/app", "/p"), join("/p", "-Users-randy-work-app", `${id}.jsonl`));
  assert.equal(claudeExpectedTranscript(id, "/Users/randy/my.repo_v2 beta", "/p"), join("/p", "-Users-randy-my-repo-v2-beta", `${id}.jsonl`));
  assert.equal(claudeExpectedTranscript(id, "/a/b-c/d~e@f", "/p"), join("/p", "-a-b-c-d-e-f", `${id}.jsonl`));
  assert.equal(claudeExpectedTranscript(id, "C:\\Users\\me\\app", "/p"), join("/p", "C--Users-me-app", `${id}.jsonl`));
});

test("no expected path for an id or a cwd that can't make one", () => {
  assert.equal(claudeExpectedTranscript("../x", "/a", "/p"), null);
  assert.equal(claudeExpectedTranscript("a/b", "/a", "/p"), null);
  assert.equal(claudeExpectedTranscript("", "/a", "/p"), null);
  assert.equal(claudeExpectedTranscript(null, "/a", "/p"), null);
  assert.equal(claudeExpectedTranscript("abc", "", "/p"), null);
  assert.equal(claudeExpectedTranscript("abc", undefined, "/p"), null);
});

test("the projects folder is under CLAUDE_CONFIG_DIR when set, else the home's .claude", () => {
  assert.equal(claudeProjectsDir({ CLAUDE_CONFIG_DIR: "/cfg" }, "/home/u"), join("/cfg", "projects"));
  assert.equal(claudeProjectsDir({}, "/home/u"), join("/home/u", ".claude", "projects"));
  assert.equal(claudeProjectsDir({ CLAUDE_CONFIG_DIR: "" }, "/home/u"), join("/home/u", ".claude", "projects"));
  const was = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = "/from-env";
  try {
    assert.equal(claudeExpectedTranscript("abc", "/w", undefined), join("/from-env", "projects", "-w", "abc.jsonl"));
  } finally {
    if (was === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = was;
  }
});

test("a folder search is due once its interval has passed", () => {
  assert.equal(scanDue(1000, 1999, 1000), false);
  assert.equal(scanDue(1000, 2000, 1000), true);
  assert.equal(scanDue(1000, 5000, 1000), true);
  assert.equal(scanDue(1000, 1000, 1000), false);
});

test("a repeated error message is logged once, and again after the fault has cleared", () => {
  const errors = distinctErrors();
  assert.equal(errors.shouldLog("EACCES: permission denied"), true);
  for (let i = 0; i < 50; i++) assert.equal(errors.shouldLog("EACCES: permission denied"), false);
  assert.equal(errors.shouldLog("EIO: i/o error"), true);
  assert.equal(errors.shouldLog("EIO: i/o error"), false);
  errors.clear();
  assert.equal(errors.shouldLog("EIO: i/o error"), true);
});

test("complete lines are returned with the bytes they take; a partial last line is left", () => {
  const first = JSON.stringify({ a: 1 });
  const second = JSON.stringify({ b: "é" });
  const whole = Buffer.from(`${first}\n${second}\n`);
  assert.deepEqual(completeLines(whole), { lines: [first, second], used: whole.length });
  const partial = Buffer.from(`${first}\n{"b":"é`);
  assert.deepEqual(completeLines(partial), { lines: [first], used: Buffer.byteLength(`${first}\n`) });
  assert.deepEqual(completeLines(Buffer.from('{"b":1')), { lines: [], used: 0 });
  assert.deepEqual(completeLines(Buffer.alloc(0)), { lines: [], used: 0 });
});

test("a line cut in the middle of a character is read whole once the rest arrives", () => {
  const line = stdout("Set model to `Sonnet 5.5` — saved");
  const bytes = Buffer.from(`${line}\n`);
  const cut = bytes.indexOf(Buffer.from("—")) + 1; // inside the 3-byte dash
  const before = completeLines(bytes.subarray(0, cut));
  assert.deepEqual(before, { lines: [], used: 0 });
  const after = completeLines(bytes.subarray(before.used));
  assert.deepEqual(after.lines, [line]);
});

const OWN = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
const OWN_CATALOG = [
  { id: "claude-opus-5-5", label: "Opus 5.5", efforts: ["low", "medium", "high"] },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", efforts: ["low", "medium", "high"] },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", efforts: [] },
];

test("own-account models map by their label, case-insensitively, and by id", () => {
  assert.equal(modelForName("Sonnet 5.5", OWN, OWN_CATALOG), "claude-sonnet-5-5");
  assert.equal(modelForName("Opus 5.5", OWN, OWN_CATALOG), "claude-opus-5-5");
  assert.equal(modelForName("haiku 5.5", OWN, OWN_CATALOG), "claude-haiku-5-5");
  assert.equal(modelForName("claude-opus-5-5", OWN, OWN_CATALOG), "claude-opus-5-5");
});

test("a catalog label is matched as the catalog spells it", () => {
  const catalog = [{ id: "claude-opus-5-5", label: "Opus (latest)", efforts: [] }];
  assert.equal(modelForName("Opus (latest)", ["claude-opus-5-5"], catalog), "claude-opus-5-5");
  assert.equal(modelForName("Opus 5.5", ["claude-opus-5-5"], catalog), "claude-opus-5-5");
});

test("ICA ids match without their vendor prefix, and by label for dated ids", () => {
  const ica = ["anthropic/claude-sonnet-5-5-20261001", "anthropic/claude-opus-5-5-20261001", "vertex/claude-haiku-5-5"];
  assert.equal(modelForName("claude-opus-5-5-20261001", ica), "anthropic/claude-opus-5-5-20261001");
  assert.equal(modelForName("openai/claude-haiku-5-5", ica), "vertex/claude-haiku-5-5");
  assert.equal(modelForName("anthropic/claude-sonnet-5-5-20261001", ica), "anthropic/claude-sonnet-5-5-20261001");
  assert.equal(modelForName("Opus 5.5", ica), "anthropic/claude-opus-5-5-20261001");
  assert.equal(modelForName("Haiku 5.5", ica), "vertex/claude-haiku-5-5");
});

test("a label shared by several choices goes to the status line's model when it is one of them, else the first", () => {
  const ica = ["anthropic/claude-opus-5-5-20261101", "anthropic/claude-opus-5-5-20261001", "anthropic/claude-sonnet-5-5"];
  assert.equal(modelForName("Opus 5.5", ica, null, "anthropic/claude-opus-5-5-20261001"), "anthropic/claude-opus-5-5-20261001");
  assert.equal(modelForName("Opus 5.5", ica, null, "anthropic/claude-sonnet-5-5"), "anthropic/claude-opus-5-5-20261101");
  assert.equal(modelForName("Opus 5.5", ica, null, null), "anthropic/claude-opus-5-5-20261101");
  assert.equal(modelForName("Opus 5.5", ica), "anthropic/claude-opus-5-5-20261101");
});

test("a name that is none of the models maps to nothing", () => {
  assert.equal(modelForName("Default", OWN, OWN_CATALOG), null);
  assert.equal(modelForName("Opus 4.1", OWN, OWN_CATALOG), null);
  assert.equal(modelForName("", OWN, OWN_CATALOG), null);
  assert.equal(modelForName("Opus 5.5", [], null), null);
});
