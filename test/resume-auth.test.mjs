// Run with `pnpm test`. Covers resumeAuth pure helper logic.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resumeAuth, resolveStartChoice, isResumeRefusal, whyNotResumable } from "../src/lib/resumeAuth.ts";

const sampleSession = (overrides = {}) => ({
  id: "d12345678",
  kind: "dev",
  repo: "/Users/test/repo",
  repoName: "repo",
  cli: "claude",
  cliName: "Claude Code",
  auth: { kind: "ica", model: "anthropic/claude-sonnet-5", effort: "high", gateway: "https://rec-gateway.example.com" },
  conversation: "c123",
  created: 1000,
  updated: 2000,
  title: "Test session",
  summary: null,
  resumable: true,
  ...overrides,
});

test("ICA resume: succeeds with stored key and prefers record gateway", () => {
  const rec = sampleSession();
  const stored = {
    gateway: "https://stored-gateway.example.com",
    keys: { "claude-code": "sk-ica-12345" },
  };
  const cli = {
    name: "Claude Code",
    installed: true,
    install: "npm i -g @anthropic-ai/claude-code",
    auth: ["ica", "login"],
    agentKey: "claude-code",
    icaEfforts: ["low", "medium", "high"],
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.auth, {
      kind: "ica",
      key: "sk-ica-12345",
      gateway: "https://rec-gateway.example.com",
      model: "anthropic/claude-sonnet-5",
      effort: "high",
    });
  }
});

test("ICA resume: falls back to stored gateway when record has none", () => {
  const rec = sampleSession({
    auth: { kind: "ica", model: "anthropic/claude-sonnet-5", effort: "high" },
  });
  const stored = {
    gateway: "https://stored-gateway.example.com",
    keys: { "claude-code": "sk-ica-12345" },
  };
  const cli = {
    name: "Claude Code",
    installed: true,
    install: "npm i -g @anthropic-ai/claude-code",
    auth: ["ica", "login"],
    agentKey: "claude-code",
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.auth.gateway, "https://stored-gateway.example.com");
  }
});

test("ICA resume: returns no-key when key is not stored", () => {
  const rec = sampleSession();
  const stored = {
    gateway: "https://stored-gateway.example.com",
    keys: {},
  };
  const cli = {
    name: "Claude Code",
    installed: true,
    install: "npm i -g @anthropic-ai/claude-code",
    auth: ["ica", "login"],
    agentKey: "claude-code",
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "no-key");
    assert.match(res.message, /Claude Code's ICA key isn't saved/);
  }
});

test("ICA resume: returns no-gateway when gateway is missing", () => {
  const rec = sampleSession({
    auth: { kind: "ica", model: "anthropic/claude-sonnet-5", effort: "high" },
  });
  const stored = {
    gateway: "",
    keys: { "claude-code": "sk-ica-12345" },
  };
  const cli = {
    name: "Claude Code",
    installed: true,
    install: "npm i -g @anthropic-ai/claude-code",
    auth: ["ica", "login"],
    agentKey: "claude-code",
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "no-gateway");
    assert.match(res.message, /ICA gateway isn't configured/);
  }
});

test("Login resume: returns no-models when own account models list is empty", () => {
  const rec = sampleSession({
    cli: "codex",
    cliName: "Codex",
    auth: { kind: "login", model: "o3", effort: "high" },
  });
  const stored = { gateway: "", keys: {} };
  const cli = {
    name: "Codex",
    installed: true,
    install: "npm i -g @openai/codex",
    auth: ["ica", "login"],
    agentKey: "codex",
    own: [],
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "no-models");
    assert.match(res.message, /Codex isn't signed in: its models couldn't be read/);
  }
});

test("Login resume: succeeds with record model when offered", () => {
  const rec = sampleSession({
    cli: "codex",
    cliName: "Codex",
    auth: { kind: "login", model: "o3", effort: "high" },
  });
  const stored = { gateway: "", keys: {} };
  const cli = {
    name: "Codex",
    installed: true,
    install: "npm i -g @openai/codex",
    auth: ["ica", "login"],
    agentKey: "codex",
    own: [
      { id: "gpt-5", label: "GPT-5", efforts: [] },
      { id: "o3", label: "o3", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
    ],
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.deepEqual(res.auth, {
      kind: "login",
      model: "o3",
      effort: "high",
    });
  }
});

test("Login resume: falls back when record model is no longer offered", () => {
  const rec = sampleSession({
    cli: "codex",
    cliName: "Codex",
    auth: { kind: "login", model: "old-model-no-longer-offered", effort: "high" },
  });
  const stored = {
    gateway: "",
    keys: {},
    last: {
      cli: "codex",
      auth: "login",
      loginModel: { codex: "gpt-5" },
      effort: { login: { codex: "" } },
    },
  };
  const cli = {
    name: "Codex",
    installed: true,
    install: "npm i -g @openai/codex",
    auth: ["ica", "login"],
    agentKey: "codex",
    own: [
      { id: "gpt-5", label: "GPT-5", efforts: [] },
      { id: "o3", label: "o3", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
    ],
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.auth.model, "gpt-5");
  }
});

test("resolveStartChoice: applies chat model when connected for that CLI", () => {
  const stored = { gateway: "", keys: {} };
  const cli = {
    name: "Claude Code",
    installed: true,
    install: "npm i -g @anthropic-ai/claude-code",
    auth: ["login"],
    agentKey: "claude-code",
    own: [
      { id: "claude-sonnet-4-5", label: "Sonnet 4.5", efforts: [] },
      { id: "claude-opus-4-1", label: "Opus 4.1", efforts: [] },
    ],
  };

  const choice = resolveStartChoice({
    cli: "claude",
    spec: cli,
    kind: "login",
    stored,
    chatModel: "anthropic/claude-opus-4-1-20250805",
    active: "claude",
  });

  assert.equal(choice.chatApplies, true);
  assert.equal(choice.model, "claude-opus-4-1");
});

test("Uninstalled CLI: returns not-installed", () => {
  const rec = sampleSession();
  const stored = { gateway: "https://gateway.example.com", keys: { "claude-code": "key" } };
  const cli = {
    name: "Claude Code",
    installed: false,
    install: "npm i -g @anthropic-ai/claude-code",
    auth: ["ica", "login"],
    agentKey: "claude-code",
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "not-installed");
    assert.match(res.message, /Claude Code is not installed/);
  }
});

test("Unsupported auth kind: returns kind-unsupported", () => {
  const rec = sampleSession({
    cli: "opencode",
    cliName: "OpenCode",
    auth: { kind: "login", model: "gpt-5", effort: null },
  });
  const stored = { gateway: "https://gateway.example.com", keys: {} };
  const cli = {
    name: "OpenCode",
    installed: true,
    install: "npm i -g opencode",
    auth: ["ica"],
    agentKey: "opencode",
  };

  const res = resumeAuth(rec, stored, cli);
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "kind-unsupported");
    assert.match(res.message, /OpenCode does not support signing in with its own account/);
  }
});

test("isResumeRefusal identifies host resume refusals", () => {
  assert.equal(isResumeRefusal("That conversation is no longer in the history."), true);
  assert.equal(isResumeRefusal("This conversation was in /foo. Switch to that repo first."), true);
  assert.equal(isResumeRefusal("That conversation was in Claude Code. Open that CLI to resume it."), true);
  assert.equal(isResumeRefusal("OpenCode conversations can't be resumed yet."), true);
  assert.equal(isResumeRefusal("Claude Code no longer has that conversation."), true);
  assert.equal(isResumeRefusal("That Codex conversation has no thread to resume."), true);
  assert.equal(isResumeRefusal("That isn't a conversation id."), true);

  // Auth or other host failures are not resume refusals
  assert.equal(isResumeRefusal("ICA refused the key: 401 Unauthorized"), false);
  assert.equal(isResumeRefusal("Codex's models cache couldn't be read, so there are no models to start it on."), false);
  assert.equal(isResumeRefusal("Add your ICA claude-code key first."), false);
});

test("whyNotResumable produces standard blocked descriptions", () => {
  assert.equal(whyNotResumable(sampleSession({ cli: "opencode", cliName: "OpenCode" })), "OpenCode conversations can't be resumed yet");
  assert.equal(whyNotResumable(sampleSession({ cli: "claude", cliName: "Claude Code" })), "Claude Code no longer has this conversation");
  assert.equal(whyNotResumable(sampleSession({ cli: "codex", cliName: "Codex" })), "Codex has no conversation to resume");
});
