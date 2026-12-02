// Run with `pnpm test`. Covers what the page and the terminal host must agree on for the
// orchestrator's shell colours (mcp/term/shellTheme.mjs): which provider a CLI and model
// stand for, and the colours the host reports to a CLI that asks (OSC 10 and 11) from it.
// pane.mjs is loaded for its colour answers only: no terminal program is started.
import assert from "node:assert/strict";
import { test } from "node:test";
import { providerOfCli, shellPalette } from "../mcp/term/shellTheme.mjs";
import { providerOfModel } from "../src/lib/providers/classify.ts";
import { Pane, setAppearance } from "../mcp/term/pane.mjs";

const MODELS = ["anthropic/claude-sonnet-5", "claude-opus-4-1", "openai/gpt-5.1", "o3", "google/gemini-2.5-pro", "gpt-oss-120b", "gemma-3", "ibm/granite-3", "llama-4"];

test("Claude Code and Codex are fixed identities, whatever model they run", () => {
  assert.equal(providerOfCli("claude", "gpt-5.1"), "claude");
  assert.equal(providerOfCli("claude", null), "claude");
  assert.equal(providerOfCli("codex", "claude-opus-4-1"), "chatgpt");
  assert.equal(providerOfCli("codex"), "chatgpt");
});

test("OpenCode takes the provider of its model, and none when that is not known", () => {
  assert.equal(providerOfCli("opencode", "anthropic/claude-sonnet-5"), "claude");
  assert.equal(providerOfCli("opencode", "openai/gpt-5.1"), "chatgpt");
  assert.equal(providerOfCli("opencode", "google/gemini-2.5-pro"), "gemini");
  assert.equal(providerOfCli("opencode", "gpt-oss-120b"), null);
  assert.equal(providerOfCli("opencode", "ibm/granite-3"), null);
  assert.equal(providerOfCli("opencode", null), null);
  assert.equal(providerOfCli("something-else", "claude-opus-4-1"), null);
  assert.equal(providerOfCli(undefined), null);
});

test("the chat's model classifier and the shell's agree on every model", () => {
  for (const id of MODELS) assert.equal(providerOfModel({ id, label: id }), providerOfCli("opencode", id), id);
});

test("each provider has a dark and a light palette of #rrggbb colours; others have none", () => {
  const hex = /^#[0-9a-f]{6}$/i;
  for (const provider of ["claude", "chatgpt", "gemini"]) {
    for (const dark of [true, false]) {
      const p = shellPalette(provider, dark);
      for (const c of [p.terminal.background, p.terminal.foreground, p.terminal.cursor, p.terminal.selectionBackground, p.accent, p.bar, p.title, p.text, p.dim]) assert.match(c, hex);
    }
    assert.notEqual(shellPalette(provider, true).terminal.background, shellPalette(provider, false).terminal.background);
  }
  assert.equal(shellPalette("llama", true), null);
  assert.equal(shellPalette(null, false), null);
});

const page = (dark) => ({
  dark,
  panes: { orchestrator: { background: "#141a29", foreground: "#e6e9f0" }, bob: { background: "#161616", foreground: "#dcdcdc" } },
});
const rgb = (hex) => `rgb:${[1, 3, 5].map((i) => hex.slice(i, i + 2).repeat(2)).join("/")}`;
const reply = (code, hex) => `\x1b]${code};${rgb(hex)}\x1b\\`;

/** What the pane writes to its program when the program asks for a colour (OSC 10 foreground, 11 background). */
async function ask(pane, code) {
  const sent = [];
  pane.proc = { write: (d) => sent.push(d) };
  await new Promise((done) => pane.term.write(`\x1b]${code};?\x07`, done));
  pane.proc = null;
  return sent.at(-1);
}

test("the orchestrator answers colour queries from its provider's palette, in the page's current mode", async () => {
  const lead = new Pane({ id: "orchestrator", title: "o", kind: "orchestrator", emit() {} });
  setAppearance(page(true));
  const dark = shellPalette("claude", true).terminal;
  const light = shellPalette("claude", false).terminal;

  lead.shell = "claude";
  assert.equal(await ask(lead, 11), reply(11, dark.background));
  assert.equal(await ask(lead, 10), reply(10, dark.foreground));
  // The page switches to light: the next answer follows, with no new start.
  setAppearance(page(false));
  assert.equal(await ask(lead, 11), reply(11, light.background));
  assert.equal(await ask(lead, 10), reply(10, light.foreground));
  // Another model's start sets another provider.
  lead.shell = "chatgpt";
  assert.equal(await ask(lead, 11), reply(11, shellPalette("chatgpt", false).terminal.background));
  // A start on a model of no known provider falls back to the page's stable base, not to the provider before it.
  lead.shell = null;
  assert.equal(await ask(lead, 11), reply(11, "#141a29"));
  assert.equal(await ask(lead, 10), reply(10, "#e6e9f0"));
  setAppearance(page(true));
});

test("an orchestrator with no provider, and the Bob panes, answer from the page's colours", async () => {
  setAppearance(page(true));
  const lead = new Pane({ id: "orchestrator", title: "o", kind: "orchestrator", emit() {} });
  assert.equal(await ask(lead, 11), reply(11, "#141a29"));
  assert.equal(await ask(lead, 10), reply(10, "#e6e9f0"));

  const bob = new Pane({ id: "explorer-1", title: "b", kind: "bob", role: "explorer", slot: 1, emit() {} });
  bob.shell = "claude";
  assert.equal(await ask(bob, 11), reply(11, "#161616"));
  assert.equal(await ask(bob, 10), reply(10, "#dcdcdc"));
});

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test("the orchestrator pane nudges focus on appearance change when mode 1004 is active", async () => {
  const lead = new Pane({ id: "orchestrator", title: "o", kind: "orchestrator", emit() {} });
  const sent = [];
  lead.proc = { write: (d) => sent.push(d) };

  // Program turns on focus reporting (mode 1004)
  await new Promise((done) => lead.term.write("\x1b[?1004h", done));

  // Default focus is unknown: nudge sends \x1b[I\x1b[O after debounce
  setAppearance(page(false));
  lead.schemeChanged();
  assert.equal(sent.length, 0); // debounced

  await pause(180);
  assert.deepEqual(sent, ["\x1b[I\x1b[O"]);

  // Page input sets focus state to focused (\x1b[I)
  lead.input("\x1b[I");
  sent.length = 0;

  setAppearance(page(true));
  lead.schemeChanged();
  await pause(180);
  assert.deepEqual(sent, ["\x1b[O\x1b[I"]);

  // Burst of appearance changes triggers only one debounced nudge
  sent.length = 0;
  setAppearance(page(false));
  lead.schemeChanged();
  await pause(50);
  setAppearance(page(true));
  lead.schemeChanged();
  await pause(100);
  assert.equal(sent.length, 0);
  await pause(80);
  assert.deepEqual(sent, ["\x1b[O\x1b[I"]);

  // Subscribing to mode 2031 disables focus nudge and uses scheme report instead
  sent.length = 0;
  await new Promise((done) => lead.term.write("\x1b[?2031h", done));
  setAppearance(page(false));
  lead.schemeChanged();
  assert.deepEqual(sent, ["\x1b[?997;2n"]);
  await pause(180);
  assert.deepEqual(sent, ["\x1b[?997;2n"]); // no nudge followed

  // Without mode 1004 (turned off), no nudge is sent
  await new Promise((done) => lead.term.write("\x1b[?2031l\x1b[?1004l", done));
  sent.length = 0;
  setAppearance(page(true));
  lead.schemeChanged();
  await pause(180);
  assert.deepEqual(sent, []);

  // Starting pane does not nudge
  sent.length = 0;
  await new Promise((done) => lead.term.write("\x1b[?1004h", done));
  lead.starting = true;
  setAppearance(page(false));
  lead.schemeChanged();
  await pause(180);
  assert.deepEqual(sent, []);
  lead.starting = false;

  // Bob panes never nudge focus
  const bob = new Pane({ id: "explorer-1", title: "b", kind: "bob", role: "explorer", slot: 1, emit() {} });
  const bobSent = [];
  bob.proc = { write: (d) => bobSent.push(d) };
  await new Promise((done) => bob.term.write("\x1b[?1004h", done));
  setAppearance(page(true));
  bob.schemeChanged();
  await pause(180);
  assert.deepEqual(bobSent, []);
});
