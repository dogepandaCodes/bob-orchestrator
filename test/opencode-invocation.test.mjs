// Run with `pnpm test`. Covers how OpenCode is started (invocation in mcp/term/clis.mjs): the model
// reaches OpenCode through the config file's `model: "ica/<id>"`, and flags are detected from `<bin> --help`.
// Temp folders and a fake key only; no CLI is run and no gateway is called.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { clearOpencodeCache, detectOpencode, invocation, opencodeFlags } from "../mcp/term/clis.mjs";

const dirs = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
beforeEach(() => clearOpencodeCache());

function start(auth, chat, flags) {
  const dir = mkdtempSync(join(tmpdir(), "opencode-invocation-"));
  dirs.push(dir);
  const out = invocation({
    cli: "opencode",
    repo: dir,
    auth: { kind: "ica", gateway: "https://ica.example.ibm.com/v1", key: "fake-key", ...auth },
    server: { command: "node", args: ["server.mjs"], env: {} },
    dir,
    chat,
    flags,
  });
  return { ...out, config: JSON.parse(readFileSync(join(dir, "opencode.json"), "utf8")) };
}

const MODERN_HELP = `
Usage: opencode [options] [command]

Options:
  --standalone       Run with a private server instead of the background service
  --server <url>     Connect to a running server
  --auto             Automatically approve commands
  -c, --continue     Continue the last session
  -s, --session <id> Resume a specific session
  --prompt <text>    Prompt to run
  -h, --help         Display help
  -v, --version      Display version

Commands:
  models             List available models
  run                Run a prompt
`;

const OLD_HELP = `
Usage: opencode [options] [command]

Options:
  -m, --model <model> Model to use
  -c, --continue      Continue the last session
  -h, --help          Display help
  -v, --version       Display version
`;

test("opencodeFlags parses flags with boundaries and ignores similar flags or subcommands", () => {
  assert.deepEqual(opencodeFlags(MODERN_HELP), { model: false, standalone: true });
  assert.deepEqual(opencodeFlags(OLD_HELP), { model: true, standalone: false });

  // Help text with --models, --model-id or --no-model-cache does not count as --model
  const similarFlagsHelp = `
    Options:
      --models           List models
      --model-id <id>    Model identifier
      --no-model-cache   Disable caching
      --standalone-mode  Special standalone mode
  `;
  assert.deepEqual(opencodeFlags(similarFlagsHelp), { model: false, standalone: false });

  assert.deepEqual(opencodeFlags(""), { model: false, standalone: false });
  assert.deepEqual(opencodeFlags(null), { model: false, standalone: false });
  assert.deepEqual(opencodeFlags(undefined), { model: false, standalone: false });
});

test("detectOpencode caches successful detections per binary path", async () => {
  let runs = 0;
  const runner = async () => {
    runs++;
    return MODERN_HELP;
  };

  const flags1 = await detectOpencode("opencode-custom", runner);
  assert.deepEqual(flags1, { model: false, standalone: true });
  assert.equal(runs, 1);

  const flags2 = await detectOpencode("opencode-custom", runner);
  assert.deepEqual(flags2, { model: false, standalone: true });
  assert.equal(runs, 1); // cached, runner not called again
});

test("detectOpencode returns no flags on failure or null and does not cache", async () => {
  let calls = 0;
  const failingRunner = async () => {
    calls++;
    return null;
  };

  const res1 = await detectOpencode("opencode-fail", failingRunner);
  assert.deepEqual(res1, { model: false, standalone: false });
  assert.equal(calls, 1);

  // Subsequent call retries because null was not cached
  const res2 = await detectOpencode("opencode-fail", async () => MODERN_HELP);
  assert.deepEqual(res2, { model: false, standalone: true });
});

test("help without --model but with --standalone gives no --model, gives --standalone, and sets config model", () => {
  const flags = opencodeFlags(MODERN_HELP);
  const { args, config } = start({ model: "claude-sonnet-5-5" }, { resume: false }, flags);
  assert.deepEqual(args, ["--standalone"]);
  assert.equal(config.model, "ica/claude-sonnet-5-5");
});

test("resumed start with modern help keeps --continue alongside --standalone", () => {
  const flags = opencodeFlags(MODERN_HELP);
  const { args, config } = start({ model: "gpt-5.1" }, { resume: true }, flags);
  assert.deepEqual(args, ["--standalone", "--continue"]);
  assert.equal(config.model, "ica/gpt-5.1");
});

test("modern help with raw id keeps vendor prefix after ica/ in config model", () => {
  const flags = opencodeFlags(MODERN_HELP);
  const { args, config } = start({ model: "anthropic/claude-sonnet-5" }, { resume: true }, flags);
  assert.deepEqual(args, ["--standalone", "--continue"]);
  assert.equal(config.model, "ica/anthropic/claude-sonnet-5");
});

test("modern help with no model gives --standalone without config model", () => {
  const flags = opencodeFlags(MODERN_HELP);
  const fresh = start({}, { resume: false }, flags);
  assert.deepEqual(fresh.args, ["--standalone"]);
  assert.equal("model" in fresh.config, false);

  const resumed = start({}, { resume: true }, flags);
  assert.deepEqual(resumed.args, ["--standalone", "--continue"]);
  assert.equal("model" in resumed.config, false);
});

test("old-style help with --model and without --standalone gives --model ica/<id> and no --standalone", () => {
  const flags = opencodeFlags(OLD_HELP);
  const fresh = start({ model: "claude-sonnet-5-5" }, { resume: false }, flags);
  assert.deepEqual(fresh.args, ["--model", "ica/claude-sonnet-5-5"]);
  assert.equal(fresh.config.model, "ica/claude-sonnet-5-5");

  const resumed = start({ model: "gpt-5.1" }, { resume: true }, flags);
  assert.deepEqual(resumed.args, ["--model", "ica/gpt-5.1", "--continue"]);
  assert.equal(resumed.config.model, "ica/gpt-5.1");
});

test("old-style help with no model gives no --model and no --standalone", () => {
  const flags = opencodeFlags(OLD_HELP);
  const fresh = start({}, { resume: false }, flags);
  assert.deepEqual(fresh.args, []);
  assert.equal("model" in fresh.config, false);

  const resumed = start({}, { resume: true }, flags);
  assert.deepEqual(resumed.args, ["--continue"]);
  assert.equal("model" in resumed.config, false);
});

test("failed detection or missing flags gives neither flag and config carries the model", () => {
  const flags = { model: false, standalone: false };
  const fresh = start({ model: "gpt-5.1" }, { resume: false }, flags);
  assert.deepEqual(fresh.args, []);
  assert.equal(fresh.config.model, "ica/gpt-5.1");

  const resumed = start({ model: "gpt-5.1" }, { resume: true }, flags);
  assert.deepEqual(resumed.args, ["--continue"]);
  assert.equal(resumed.config.model, "ica/gpt-5.1");

  const missing = start({ model: "gpt-5.1" }, { resume: false });
  assert.deepEqual(missing.args, []);
  assert.equal(missing.config.model, "ica/gpt-5.1");
});

test("the key stays out of the arguments and the config file", () => {
  const flags = opencodeFlags(MODERN_HELP);
  const { args, config, env } = start({ model: "gpt-5.1" }, { resume: false }, flags);
  assert.equal(env.ICA_AGENT_KEY, "fake-key");
  assert.equal(JSON.stringify(args).includes("fake-key"), false);
  assert.equal(JSON.stringify(config).includes("fake-key"), false);
});
