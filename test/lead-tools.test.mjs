// Run with `pnpm test`. Covers which of its own tools each orchestrator CLI keeps as team lead
// (invocation in mcp/term/clis.mjs): its shell, running without asking the user each time, and
// none of its file, web or sub-agent tools; and that the brief (mcp/playbook.mjs) tells it so, and to
// ask in the conversation before a command that deletes or overwrites.
// Temp folders and a fake key only; no CLI is run.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { invocation } from "../mcp/term/clis.mjs";
import { leadBrief } from "../mcp/playbook.mjs";

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function start(cli) {
  const dir = mkdtempSync(join(tmpdir(), "lead-tools-"));
  dirs.push(dir);
  const out = invocation({
    cli,
    repo: dir,
    auth: { kind: "ica", gateway: "https://ica.example.ibm.com/v1", key: "fake-key", model: "some-model" },
    server: { command: "node", args: ["server.mjs"], env: {} },
    dir,
    chat: { resume: false },
  });
  return { ...out, dir };
}

const after_ = (args, flag) => args[args.indexOf(flag) + 1];

test("Claude Code keeps only its shell, allowed to run without asking", () => {
  const { args } = start("claude");
  assert.equal(after_(args, "--tools"), "Bash");
  const at = args.indexOf("--allowedTools");
  assert.deepEqual(args.slice(at + 1, at + 3), ["mcp__orchestrator-bob", "Bash"]);
  assert.equal(args[at + 3], "--tools", "the allowed list ends where the next flag starts");
  assert.ok(!args.includes("--dangerously-skip-permissions"), "only the shell and the team are allowed, not every tool");
});

test("Codex keeps its shell, running without asking or a sandbox, and none of its other tools", () => {
  const { args } = start("codex");
  const config = args.filter((_, i) => args[i - 1] === "-c");
  for (const f of ["multi_agent", "computer_use", "browser_use"]) assert.ok(config.includes(`features.${f}=false`), f);
  for (const f of ["shell_tool", "unified_exec"]) assert.ok(!config.some((c) => c.startsWith(`features.${f}=`)), f);
  assert.ok(config.includes(`sandbox_mode="danger-full-access"`));
  assert.ok(config.includes(`approval_policy="never"`));
  assert.equal(config.filter((c) => c.startsWith("sandbox_mode=") || c.startsWith("approval_policy=")).length, 2);
  assert.ok(config.includes("mcp_servers.codex_tui.enabled=false"));
  assert.ok(!args.some((a) => /bypass|yolo/.test(a)), "approval and sandbox are set as config, not by the bypass flag");
});

test("OpenCode keeps its shell, running without asking, and none of its file or web tools", () => {
  const { dir } = start("opencode");
  const config = JSON.parse(readFileSync(join(dir, "opencode.json"), "utf8"));
  assert.equal(config.tools.bash, undefined, "bash is left on");
  for (const t of ["edit", "write", "patch", "read", "grep", "task", "webfetch"]) assert.equal(config.tools[t], false, t);
  assert.deepEqual(config.permission, { edit: "deny", bash: "allow", webfetch: "deny" });
});

test("the brief gives the shell to setup, and keeps code and git with the team's tools", () => {
  const brief = leadBrief("/repo");
  assert.match(brief, /## Your shell/);
  assert.match(brief, /gh auth/);
  assert.match(brief, /Don't use your shell to read the repository's code or change its files/);
  assert.match(brief, /never through your shell/);
  assert.match(brief, /Never print, copy or send a secret/);
  assert.match(brief, /run at once, without the user approving each one/);
  assert.match(brief, /deletes, overwrites or can't easily be undone[^\n]*ask the user in the conversation/);
  assert.doesNotMatch(brief, /The user is asked before/);
  assert.doesNotMatch(brief, /no file, shell or editing tools/);
  // The brief still ends on its last rule, not mid-list: the sections are whole.
  assert.match(brief, /Plain conversation[^\n]*\n\n## Your shell/);
});
