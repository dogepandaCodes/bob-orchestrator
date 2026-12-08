// Run with `pnpm test`. Covers what dev mode does differently on Windows that can be checked on any
// system: starting the program behind an npm .cmd wrapper so dev mode's long, multi-line arguments
// arrive intact (mcp/which.mjs), and the terminal host's named pipe (mcp/term/client.mjs). ConPTY
// itself, and the pipe in use, only run on Windows.
import assert from "node:assert/strict";
import { test } from "node:test";

const { ptyCommand, shimTarget } = await import("../mcp/which.mjs");
const { pipeName } = await import("../mcp/term/client.mjs");

const NPM = "C:\\Users\\r\\AppData\\Roaming\\npm";

// npm's cmd-shim for a package whose bin is a Node script (Codex, OpenCode, Bob).
const NODE_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  "",
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ") ELSE (",
  '  SET "_prog=node"',
  "  SET PATHEXT=%PATHEXT:;.JS;=;%",
  ")",
  "",
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  "",
].join("\r\n");

// npm's cmd-shim for a package whose bin is a native program (Claude Code's claude.exe).
const EXE_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*',
  "",
].join("\r\n");

// An older cmd-shim: %~dp0 throughout, node.exe beside the wrapper checked first.
const OLD_SHIM = [
  "@IF EXIST \"%~dp0\\node.exe\" (",
  '  "%~dp0\\node.exe"  "%~dp0\\..\\lib\\node_modules\\opencode-ai\\bin\\opencode" %*',
  ") ELSE (",
  "  @SETLOCAL",
  "  @SET PATHEXT=%PATHEXT:;.JS;=;%",
  '  node  "%~dp0\\..\\lib\\node_modules\\opencode-ai\\bin\\opencode" %*',
  ")",
].join("\r\n");

const notNodeExe = (p) => !/node\.exe$/i.test(p);

test("a wrapper's target is the last path from its folder that isn't node.exe", () => {
  assert.deepEqual(shimTarget(NODE_SHIM, NPM, notNodeExe), { path: `${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`, viaNode: true, node: null });
  assert.deepEqual(shimTarget(EXE_SHIM, NPM, () => true), { path: `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`, viaNode: false, node: null });
  assert.deepEqual(shimTarget(OLD_SHIM, `${NPM}\\bin`, () => true), { path: `${NPM}\\lib\\node_modules\\opencode-ai\\bin\\opencode`, viaNode: true, node: `${NPM}\\bin\\node.exe` });
  assert.equal(shimTarget(EXE_SHIM, NPM, () => false), null, "a target that isn't there");
  assert.equal(shimTarget("@echo off\r\necho hi", NPM, () => true), null, "no target named");
});

test("on Windows a Node-script wrapper runs under node, with every argument intact", () => {
  const brief = 'You lead a team.\nUse "read_knowledge" first; 100% of the work goes to Bob ^ never cmd.';
  const run = ptyCommand(`${NPM}\\codex.cmd`, ["-c", `developer_instructions=${JSON.stringify(brief)}`], { PATH: "" }, { win: true, read: () => NODE_SHIM, exists: notNodeExe });
  assert.equal(run.file, "node");
  assert.deepEqual(run.args, [`${NPM}\\node_modules\\@openai\\codex\\bin\\codex.js`, "-c", `developer_instructions=${JSON.stringify(brief)}`]);
  // The wrapper's own node.exe, when it has one.
  const own = ptyCommand(`${NPM}\\bin\\opencode.cmd`, ["run"], { PATH: "" }, { win: true, read: () => OLD_SHIM, exists: () => true });
  assert.equal(own.file, `${NPM}\\bin\\node.exe`);
  assert.deepEqual(own.args, [`${NPM}\\lib\\node_modules\\opencode-ai\\bin\\opencode`, "run"], "a script without .js still runs under node");
});

test("on Windows a native-program wrapper starts that program directly", () => {
  const run = ptyCommand(`${NPM}\\claude.cmd`, ["--append-system-prompt", "line one\nline two"], { PATH: "" }, { win: true, read: () => EXE_SHIM, exists: () => true });
  assert.deepEqual(run, { file: `${NPM}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`, args: ["--append-system-prompt", "line one\nline two"] });
});

test("an unreadable wrapper still runs, through cmd.exe, as one command line", () => {
  const run = ptyCommand(`${NPM}\\odd.cmd`, ["a b", "c"], { PATH: "", ComSpec: "C:\\Windows\\system32\\cmd.exe" }, { win: true, read: () => "echo hi", exists: () => true });
  assert.equal(run.file, "C:\\Windows\\system32\\cmd.exe");
  assert.equal(run.args, `/d /s /c "${NPM}\\odd.cmd "a b" c"`);
});

test("off Windows, and for a program that isn't a wrapper, nothing changes", () => {
  assert.deepEqual(ptyCommand("claude", ["--x"], {}, { win: false }), { file: "claude", args: ["--x"] });
  assert.deepEqual(ptyCommand("C:\\Tools\\claude.exe", ["--x"], { PATH: "" }, { win: true }), { file: "C:\\Tools\\claude.exe", args: ["--x"] });
});

test("the terminal host's pipe is a Windows pipe name, one per Orchestrator home, case aside", () => {
  const a = pipeName("C:\\Users\\Randy\\.orchestrator");
  assert.match(a, /^\\\\\.\\pipe\\orchestrator-term-[0-9a-f]{12}$/);
  assert.equal(pipeName("c:\\users\\randy\\.orchestrator"), a);
  assert.notEqual(pipeName("C:\\Users\\Randy\\AppData\\Local\\Temp\\test-home"), a);
});
