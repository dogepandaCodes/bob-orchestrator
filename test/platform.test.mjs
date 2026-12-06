// Run with `pnpm test`. Covers finding and starting the user's programs the same way on each system
// (mcp/which.mjs): the PATH walk, and the quoting cmd.exe needs for an npm .cmd shim on Windows. The
// Windows branch itself can only run there; its quoting is checked here.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";

const { cmdQuote, command, which } = await import("../mcp/which.mjs");

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "which-")));
after(() => rmSync(TMP, { recursive: true, force: true }));

test("a program is found on the PATH, in order, and a path is taken as it is", () => {
  const a = join(TMP, "a");
  const b = join(TMP, "b");
  mkdirSync(a);
  mkdirSync(b);
  writeFileSync(join(b, "tool"), "#!/bin/sh\n");
  chmodSync(join(b, "tool"), 0o755);
  mkdirSync(join(a, "tool-dir"));
  const env = { PATH: [a, "", b].join(delimiter) };
  assert.equal(which("tool", env), join(b, "tool"));
  assert.equal(which("tool-dir", env), null, "a folder is not a program");
  assert.equal(which("missing", env), null);
  assert.equal(which(join(b, "tool"), env), join(b, "tool"));
  assert.equal(which(join(b, "nope"), env), null);
  assert.equal(command("tool", ["x"], env).file, join(b, "tool"));
  assert.deepEqual(command("tool", ["a b"], env).args, ["a b"], "arguments pass untouched outside cmd.exe");
});

test("arguments for cmd.exe are quoted when they hold spaces or its own characters", () => {
  assert.equal(cmdQuote("run"), "run");
  assert.equal(cmdQuote("--workspace"), "--workspace");
  assert.equal(cmdQuote("C:\\Users\\Randy\\code\\app"), "C:\\Users\\Randy\\code\\app");
  assert.equal(cmdQuote("C:\\Users\\Randy Yang\\code"), '"C:\\Users\\Randy Yang\\code"');
  assert.equal(cmdQuote("a&b"), '"a&b"');
  assert.equal(cmdQuote('say "hi"'), '"say ""hi"""');
  assert.equal(cmdQuote(""), '""');
});
