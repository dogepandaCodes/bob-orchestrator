// Run with `pnpm test` (node's built-in test runner).
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { refreshShellKey } from "../mcp/shellenv.mjs";
import { hostStopped, isNewHost, keyPrint, reusable } from "../mcp/term/client.mjs";

test("keyPrint is empty for no key, and a short hash that never contains the key", () => {
  assert.equal(keyPrint(undefined), "");
  assert.equal(keyPrint(""), "");
  const print = keyPrint("sk-secret-key");
  assert.match(print, /^[0-9a-f]{12}$/);
  assert.ok(!print.includes("secret"));
  assert.equal(keyPrint("sk-secret-key"), print);
  assert.notEqual(keyPrint("sk-other-key"), print);
});

test("a host is kept when it has a session, or runs this code with this key; an older host without a key is not", () => {
  const key = keyPrint("a");
  assert.equal(reusable(null, "v1", key), false);
  assert.equal(reusable({ version: "v1", key, session: false }, "v1", key), true);
  assert.equal(reusable({ version: "v1", key: keyPrint("b"), session: false }, "v1", key), false);
  assert.equal(reusable({ version: "v0", key, session: false }, "v1", key), false);
  assert.equal(reusable({ version: "v1", session: false }, "v1", key), false);
  // never touched with a session, whatever its version or key
  assert.equal(reusable({ version: "v0", key: keyPrint("b"), session: true }, "v1", key), true);
  // no key on either side matches
  assert.equal(reusable({ version: "v1", key: "", session: false }, "v1", ""), true);
});

test("a replaced host has stopped when nothing answers or another process does", () => {
  const old = { pid: 10, version: "v0", key: "" };
  assert.equal(hostStopped(null, old), true);
  assert.equal(hostStopped({ pid: 11 }, old), true);
  assert.equal(hostStopped({ pid: 10 }, old), false);
});

test("only another process, or one with the wanted version and key, is taken for the new host", () => {
  const old = { pid: 10, version: "v0", key: "" };
  assert.equal(isNewHost(null, old, "v1", "k"), false);
  assert.equal(isNewHost({ pid: 10, version: "v0", key: "" }, old, "v1", "k"), false);
  assert.equal(isNewHost({ pid: 10, version: "v1", key: "other" }, old, "v1", "k"), false);
  assert.equal(isNewHost({ pid: 11, version: "v1", key: "k" }, old, "v1", "k"), true);
  // no old host: whatever answers is the new one
  assert.equal(isNewHost({ pid: 11, version: "v1", key: "k" }, undefined, "v1", "k"), true);
});

const skip = process.platform === "win32";
const MARK = "__ORCHESTRATOR_ENV__";
let dir;
let saved;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "shellenv-"));
  saved = { SHELL: process.env.SHELL, BOB_API_KEY: process.env.BOB_API_KEY };
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in login shell that prints `vars` the way `env -0` would. */
function fakeShell(vars) {
  const file = join(dir, "shell");
  const body = Object.entries(vars).map(([k, v]) => `${k}=${v}\\0`).join("");
  writeFileSync(file, `#!/bin/sh\nprintf '${MARK}'; printf '${body}'; printf '${MARK}'\n`);
  chmodSync(file, 0o755);
  return file;
}

test("refreshShellKey takes the key the login shell has now", { skip }, async () => {
  process.env.SHELL = fakeShell({ BOB_API_KEY: "new-key", PATH: "/x" });
  process.env.BOB_API_KEY = "old-key";
  const lines = [];
  assert.equal(await refreshShellKey({ log: (l) => lines.push(l) }), true);
  assert.equal(process.env.BOB_API_KEY, "new-key");
  assert.deepEqual(lines, ["refreshed BOB_API_KEY from login shell"]);
});

test("refreshShellKey gives up on a shell that ignores SIGTERM and hangs, within its bound", { skip }, async () => {
  const file = join(dir, "shell");
  writeFileSync(file, "#!/bin/sh\ntrap '' TERM\nsleep 2\n");
  chmodSync(file, 0o755);
  process.env.SHELL = file;
  process.env.BOB_API_KEY = "old-key";
  const lines = [];
  const started = Date.now();
  assert.equal(await refreshShellKey({ log: (l) => lines.push(l), timeout: 200 }), false);
  assert.ok(Date.now() - started < 1500, "answered within the bound, not when the shell ended");
  assert.equal(process.env.BOB_API_KEY, "old-key");
  assert.deepEqual(lines, ["shell env unavailable"]);
});

test("refreshShellKey keeps the current key when the shell has none", { skip }, async () => {
  process.env.SHELL = fakeShell({ PATH: "/x" });
  process.env.BOB_API_KEY = "old-key";
  assert.equal(await refreshShellKey(), false);
  assert.equal(process.env.BOB_API_KEY, "old-key");
});

test("refreshShellKey keeps the current key, and doesn't throw, when the shell can't be read", { skip }, async () => {
  process.env.SHELL = join(dir, "missing");
  process.env.BOB_API_KEY = "old-key";
  const lines = [];
  assert.equal(await refreshShellKey({ log: (l) => lines.push(l) }), false);
  assert.equal(process.env.BOB_API_KEY, "old-key");
  assert.deepEqual(lines, ["shell env unavailable"]);
});
