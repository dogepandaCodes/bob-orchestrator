// Run with `pnpm test`. Covers terminal pane buffer behavior on exit vs intentional restart
// and model label resolution.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Pane } from "../mcp/term/pane.mjs";
import { displayLabel, modelLabel } from "../mcp/term/modelInfo.mjs";

const sync = (pane) => new Promise((done) => pane.whenParsed(done));

test("a new pane starts in the normal buffer", async () => {
  const pane = new Pane({ id: "test", title: "Test", kind: "orchestrator", emit: () => {} });
  assert.equal(pane.term.buffer.active.type, "normal");
  pane.print("Intro banner line");
  await sync(pane);
  assert.ok(pane.screen().includes("Intro banner line"));
});

test("Pane.spawn with restarting=true keeps alternate buffer when stopped", async () => {
  const pane = new Pane({ id: "test", title: "Test", kind: "orchestrator", emit: () => {} });
  pane.print("Intro banner line");
  await sync(pane);
  assert.equal(pane.term.buffer.active.type, "normal");

  pane.spawn("/bin/sh", ["-c", 'printf "\\033[?1049h"; sleep 5'], { cwd: process.cwd(), env: {} });
  await new Promise((r) => setTimeout(r, 100));
  await sync(pane);
  assert.equal(pane.term.buffer.active.type, "alternate");

  pane.restarting = true;
  await pane.stop(1000);
  await sync(pane);

  // The exit handler respected restarting=true and skipped \x1b[?1049l
  assert.equal(pane.term.buffer.active.type, "alternate");
});

test("Pane.spawn without restarting flag exits alternate screen and triggers onExit", async () => {
  const pane = new Pane({ id: "test", title: "Test", kind: "orchestrator", emit: () => {} });
  pane.print("Intro banner line");
  await sync(pane);
  assert.equal(pane.term.buffer.active.type, "normal");

  let exitFired = false;
  pane.onExit = () => {
    exitFired = true;
  };

  pane.spawn("/bin/sh", ["-c", 'printf "\\033[?1049h"; sleep 5'], { cwd: process.cwd(), env: {} });
  await new Promise((r) => setTimeout(r, 100));
  await sync(pane);
  assert.equal(pane.term.buffer.active.type, "alternate");

  await pane.stop(1000);
  await sync(pane);

  // Normal exit returned to normal buffer and onExit fired
  assert.equal(pane.term.buffer.active.type, "normal");
  assert.equal(exitFired, true);
  assert.ok(pane.screen().includes("Intro banner line"));
});

test("a restart writes nothing visible to the pane before the new CLI spawns", async () => {
  const written = [];
  const pane = new Pane({ id: "test", title: "Test", kind: "orchestrator", emit: (id, data) => written.push(data) });
  pane.print("★ ORCHESTRATOR · TEAM LEAD · Claude Code\nICA · Opus 5.5\nPlans the work and hands it to the Bob team below...\n");
  pane.print("Claude Code initial conversation output...\n");
  await sync(pane);
  assert.equal(pane.term.buffer.active.type, "normal");
  assert.ok(pane.screen().includes("TEAM LEAD"));

  pane.spawn("/bin/sh", ["-c", "sleep 5"], { cwd: process.cwd(), env: {} });
  await new Promise((r) => setTimeout(r, 100));

  const before = pane.screen();
  written.length = 0;

  pane.restarting = true;
  await pane.stop(1000);
  await sync(pane);

  // Only the invisible cursor and attribute reset: no clear, no alternate-screen exit, no text.
  assert.deepEqual(written, ["\x1b[?25h\x1b[0m"]);
  assert.equal(pane.term.buffer.active.type, "normal");
  assert.equal(pane.screen(), before);
  assert.ok(pane.screen().includes("TEAM LEAD"));
  assert.ok(!pane.screen().includes("Switching"));
});

test("Pane.spawn with recolour draws Claude Code's warning colour orange, in the stream and in the snapshot", async () => {
  const written = [];
  const pane = new Pane({ id: "test", title: "Test", kind: "orchestrator", emit: (id, data) => written.push(data) });
  pane.spawn("/bin/sh", ["-c", 'printf "\\033[38;2;255;193;7mhi\\033[0m"; sleep 5'], { cwd: process.cwd(), env: {}, recolour: true });
  await new Promise((r) => setTimeout(r, 300));
  await sync(pane);
  const live = written.join("");
  assert.ok(live.includes("38;2;217;119;87"), live);
  assert.ok(!live.includes("38;2;255;193;7"), live);
  assert.ok(pane.snapshot().includes("38;2;217;119;87"));
  assert.ok(!pane.snapshot().includes("38;2;255;193;7"));
  await pane.stop(1000);
});

test("Pane.spawn without recolour leaves the program's colours as they are", async () => {
  const written = [];
  const pane = new Pane({ id: "test", title: "Test", kind: "orchestrator", emit: (id, data) => written.push(data) });
  pane.spawn("/bin/sh", ["-c", 'printf "\\033[38;2;255;193;7mhi\\033[0m"; sleep 5'], { cwd: process.cwd(), env: {} });
  await new Promise((r) => setTimeout(r, 300));
  await sync(pane);
  assert.ok(written.join("").includes("38;2;255;193;7"));
  await pane.stop(1000);
});

test("modelLabel formats Claude models and leaves other model ids as-is", () => {
  assert.equal(modelLabel("claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelLabel("claude-sonnet-4-5-20250929"), "Sonnet 4.5");
  assert.equal(modelLabel("anthropic/claude-sonnet-5"), "Sonnet 5");
  assert.equal(modelLabel("gpt-6-luna"), "gpt-6-luna");
  assert.equal(modelLabel("gemini-2.5-pro"), "gemini-2.5-pro");
});

test("displayLabel prefers catalog label and falls back to modelLabel", () => {
  const catalog = [{ id: "gpt-6-luna", label: "GPT-6 Luna (Preview)" }];
  assert.equal(displayLabel("gpt-6-luna", catalog), "GPT-6 Luna (Preview)");
  assert.equal(displayLabel("claude-opus-5-5", catalog), "Opus 5.5");
  assert.equal(displayLabel("gemini-2.5-pro", null), "gemini-2.5-pro");
});
