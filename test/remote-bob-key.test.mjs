// Run with `pnpm test`. Covers how a remote host's BOB_API_KEY is found and reported: the agent reads
// the login shell's profile, and when that exports no key, another shell's (keyFromOtherShells in
// mcp/shellenv.mjs), since the key is often in ~/.zshrc on a bash host; the app is told whether there
// is one and where it came from (bobKeyInfo in mcp/remote/connection.mjs), never the key itself.
// The shells are stand-in scripts in a temp folder; no real profile is read.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { keyFromOtherShells, shellProfile } from "../mcp/shellenv.mjs";
import { bobKeyInfo, parseMarks } from "../mcp/remote/connection.mjs";

const TMP = mkdtempSync(join(tmpdir(), "remote-bob-key-"));
after(() => rmSync(TMP, { recursive: true, force: true }));

/** A stand-in shell named `name` (in its own folder) that runs `-ilc <script>` with `vars` exported, as its profile would. */
function fakeShell(name, vars = {}, { hang = false } = {}) {
  const dir = mkdtempSync(join(TMP, "shell-"));
  const path = join(dir, name);
  const exports = Object.entries(vars).map(([k, v]) => `export ${k}='${v}'`).join("\n");
  writeFileSync(path, `#!/bin/sh\n${hang ? "sleep 30\n" : ""}${exports}\nshift\nexec /bin/sh -c "$1"\n`);
  chmodSync(path, 0o755);
  return path;
}

// The stand-in shells inherit this process's environment: the user's own BOB_API_KEY must not be
// in it, or a test would find (and an assertion print) the real key.
const realKey = process.env.BOB_API_KEY;
delete process.env.BOB_API_KEY;
after(() => {
  if (realKey !== undefined) process.env.BOB_API_KEY = realKey;
});

/** What a test may show of a result: whether a key was found, from which shell, and whether it is the expected one. Never the key. */
const shown = (found, expected) => (found ? { shell: found.shell, expected: found.key === expected } : null);

async function withShell(shell, fn) {
  const was = process.env.SHELL;
  process.env.SHELL = shell;
  try {
    return await fn();
  } finally {
    if (was === undefined) delete process.env.SHELL;
    else process.env.SHELL = was;
  }
}

test("a key exported only in zsh's profile is found for a bash host, and named by shell", async () => {
  const zsh = fakeShell("zsh", { BOB_API_KEY: "key-from-zshrc", OTHER: "x" });
  const bash = fakeShell("bash", {});
  const lines = [];
  const found = await withShell("/bin/bash", () => keyFromOtherShells({ shells: [zsh, bash], log: (l) => lines.push(l) }));
  assert.deepEqual(shown(found, "key-from-zshrc"), { shell: "zsh", expected: true });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /zsh's profile; the login shell \(bash\) has none/);
  assert.ok(!lines.join("\n").includes("key-from-zshrc"), "the key is never logged");
});

test("the login shell itself is not read again, and a missing shell is skipped", async () => {
  const bashWithKey = fakeShell("bash", { BOB_API_KEY: "would-be-wrong" });
  const found = await withShell("/usr/local/bin/bash", () => keyFromOtherShells({ shells: [join(TMP, "nowhere", "zsh"), bashWithKey] }));
  assert.deepEqual(shown(found), null, "bash is the login shell, already read by adoptShellEnv; zsh isn't installed");
});

test("no shell with a key gives null; a shell that hangs is given up on", async () => {
  const zsh = fakeShell("zsh", {}, { hang: true });
  const bash = fakeShell("bash", { NOT_THE_KEY: "1" });
  const started = Date.now();
  const found = await withShell("/bin/fish", () => keyFromOtherShells({ shells: [zsh, bash], timeout: 300 }));
  assert.deepEqual(shown(found), null);
  assert.ok(Date.now() - started < 5000);
});

test("the agent's bobKey line reaches the app as status only, and odd values are dropped", () => {
  const marks = parseMarks('__ORCH__ bobKey={"set":true,"shell":"bash","from":"zsh"}\n');
  assert.deepEqual(bobKeyInfo(marks.bobKey), { set: true, shell: "bash", from: "zsh" });
  assert.deepEqual(bobKeyInfo({ set: false, shell: "bash", from: "zsh" }), { set: false, shell: "bash", from: null });
  assert.deepEqual(bobKeyInfo({ set: "yes", shell: "$(rm -rf ~)", from: "../x" }), { set: false, shell: "sh", from: null });
  assert.deepEqual(bobKeyInfo(null), { set: false, shell: "sh", from: null });
});

test("each shell is pointed to the profile it reads", () => {
  assert.equal(shellProfile("bash"), "~/.bashrc");
  assert.equal(shellProfile("zsh"), "~/.zshrc");
  assert.equal(shellProfile("tcsh"), "your shell profile");
});
