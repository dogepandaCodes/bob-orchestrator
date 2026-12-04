// Run with `pnpm test`. Covers what a role run may read outside its workspace (mcp/outside.mjs):
// the credential stores, the one file open inside ~/.orchestrator, and paths spelled in
// another case. Works in a throwaway home folder; nothing under the real one is touched.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { isSecretPath, mayReadOutside, parseGrants } from "../mcp/outside.mjs";

// os.homedir() reads $HOME on every call. Resolved, so macOS's /var -> /private/var link plays no part.
const HOME = realpathSync(mkdtempSync(join(tmpdir(), "outside-home-")));
const realHome = process.env.HOME;
process.env.HOME = HOME;
after(() => {
  process.env.HOME = realHome;
  rmSync(HOME, { recursive: true, force: true });
});

const LOG = join(HOME, ".orchestrator", "hacker", "host.log");
mkdirSync(join(HOME, ".orchestrator", "hacker", "cli"), { recursive: true });
mkdirSync(join(HOME, ".orchestrator", "sessions"), { recursive: true });
mkdirSync(join(HOME, ".config", "gh"), { recursive: true });
writeFileSync(LOG, "terminal host listening\n");
writeFileSync(join(HOME, ".orchestrator", "hacker", "cli", "claude-mcp.json"), "{}");
writeFileSync(join(HOME, ".config", "gh", "hosts.yml"), "token\n");

const refusal = (path) => {
  try {
    parseGrants([path]);
  } catch (e) {
    return e.message;
  }
  return null;
};

test("the terminal host's log may be granted, by its exact path", () => {
  assert.deepEqual(parseGrants(["~/.orchestrator/hacker/host.log"]), [LOG]);
  assert.deepEqual(parseGrants([LOG]), [LOG]);
  assert.equal(isSecretPath(LOG), false);
  assert.equal(mayReadOutside(LOG, [LOG]), true);
});

test("the rest of ~/.orchestrator stays refused, and the refusal names the file that may be listed", () => {
  for (const path of ["~/.orchestrator", "~/.orchestrator/hacker", "~/.orchestrator/sessions", "~/.orchestrator/hacker/cli/claude-mcp.json", "~/.orchestrator/term.sock"]) {
    const message = refusal(path);
    assert.match(message ?? "", /credentials store or key/, path);
    assert.match(message ?? "", /only ~\/\.orchestrator\/hacker\/host\.log \(the terminal host's log\) may be listed/, path);
  }
  // Granting the log opens nothing beside it.
  assert.equal(mayReadOutside(join(HOME, ".orchestrator", "hacker", "cli", "claude-mcp.json"), [LOG]), false);
  assert.equal(mayReadOutside(join(HOME, ".orchestrator", "sessions", "d1.json"), [LOG]), false);
});

test("other stores' refusals don't mention the log", () => {
  const message = refusal("~/.ssh");
  assert.match(message ?? "", /credentials store or key/);
  assert.doesNotMatch(message, /host\.log/);
});

test("a store spelled in another case is still a store", () => {
  for (const path of ["~/.ORCHESTRATOR/sessions", "~/.Orchestrator/hacker/cli", "~/.SSH", "~/.CONFIG/GH/hosts.yml", "~/.Aws/config", "~/library/keychains"]) {
    assert.match(refusal(path) ?? "", /credentials store or key/, path);
  }
  assert.equal(isSecretPath(join(HOME, ".CONFIG", "GH", "hosts.yml")), true);
  // The open file only as spelled: another spelling is the store again.
  assert.match(refusal("~/.ORCHESTRATOR/hacker/host.log") ?? "", /credentials store or key/);
});

test("a log replaced by a link to a store is not readable through the grant", () => {
  rmSync(LOG);
  symlinkSync(join(HOME, ".config", "gh", "hosts.yml"), LOG);
  try {
    assert.equal(mayReadOutside(LOG, [LOG]), false);
  } finally {
    rmSync(LOG);
    writeFileSync(LOG, "terminal host listening\n");
  }
});
