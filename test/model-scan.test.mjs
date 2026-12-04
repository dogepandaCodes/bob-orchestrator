// Run with `pnpm test`. Covers the ICA model scan (mcp/term/clis.mjs): a start's model is settled
// before the other probes have answered, in the usual priority, while one scan goes on to the end.
// The gateway is a mock whose probes the test answers one by one; no ICA request is made.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { familyModels, modelPriority, pickModel, scanModels } from "../mcp/term/clis.mjs";

const GATEWAY = "https://ica.example.ibm.com/v1";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const flush = () => new Promise((done) => setImmediate(done));
const watch = (p) => {
  let settled = false;
  p.then(
    () => (settled = true),
    () => (settled = true),
  );
  return () => settled;
};

/** A gateway listing `listed`; each probe waits until the test answers it with a status. */
function mockGateway(listed) {
  const waiting = new Map();
  const probes = [];
  let running = 0;
  let peak = 0;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/v1/models")) return Response.json({ data: listed.map((id) => ({ id })) });
    const model = JSON.parse(init.body).model;
    probes.push(model);
    running++;
    peak = Math.max(peak, running);
    const status = await new Promise((resolve) => waiting.set(model, resolve));
    running--;
    return new Response(status === 200 ? "{}" : JSON.stringify({ error: { message: "no access" } }), { status });
  };
  return {
    probes,
    peak: () => peak,
    answer: (model, status = 200) => waiting.get(model)(status),
    answerAll: (status = 200) => waiting.forEach((resolve) => resolve(status)),
  };
}

test("a start takes its model while the other probes are still pending, and the scan then finishes", async () => {
  const gw = mockGateway(["claude-haiku-5", "claude-opus-5", "claude-sonnet-5"]);
  const scan = scanModels("claude", GATEWAY, "key-early");
  const done = watch(scan.done);
  const ready = scan.ready([]);
  await flush();
  assert.deepEqual(gw.probes, ["claude-opus-5", "claude-sonnet-5", "claude-haiku-5"]);

  gw.answer("claude-opus-5");
  const early = await ready;
  assert.equal(pickModel("claude", early.models), "claude-opus-5");
  assert.deepEqual(early.models, ["claude-opus-5"]);
  assert.equal(early.complete, false);
  assert.equal(done(), false);

  // The same scan is joined, not started again, and the early result is not remembered as a finished one.
  const joined = scanModels("claude", GATEWAY, "key-early");
  assert.equal((await joined.ready([])).complete, false);
  await flush();
  assert.equal(gw.probes.length, 3);

  gw.answer("claude-sonnet-5", 403);
  gw.answer("claude-haiku-5");
  const full = await scan.done;
  assert.deepEqual(full.models, ["claude-opus-5", "claude-haiku-5"]);
  assert.equal(full.refused.length, 1);
  assert.equal(full.refused[0].model, "claude-sonnet-5");
  assert.match(full.refused[0].reason, /^403 — no access/);

  // Complete and successful: remembered, and every answer is a copy.
  full.models.push("changed");
  const cached = scanModels("claude", GATEWAY, "key-early");
  assert.deepEqual((await cached.ready([])).models, ["claude-opus-5", "claude-haiku-5"]);
  assert.equal((await cached.done).models.length, 2);
  assert.equal(gw.probes.length, 3);
});

test("a lower-priority model that answers first does not take the start; the next in priority does", async () => {
  const gw = mockGateway(["claude-haiku-5", "claude-opus-5", "claude-sonnet-5"]);
  const scan = scanModels("claude", GATEWAY, "key-priority");
  const ready = scan.ready([]);
  const readyDone = watch(ready);
  await flush();

  gw.answer("claude-haiku-5");
  await flush();
  assert.equal(readyDone(), false); // Opus and Sonnet are still ahead of it
  gw.answer("claude-opus-5", 404);
  await flush();
  assert.equal(readyDone(), false); // Sonnet is still ahead
  gw.answer("claude-sonnet-5");

  const early = await ready;
  assert.deepEqual(early.models, ["claude-sonnet-5", "claude-haiku-5"]);
  assert.equal(pickModel("claude", early.models), "claude-sonnet-5");
  assert.equal(early.refused.length, 1);
  assert.equal(early.complete, true);
});

test("the asked-for model is tried first, six probes run at a time, and none runs twice", async () => {
  const listed = [1, 2, 3, 4].flatMap((n) => [`claude-opus-${n}`, `claude-sonnet-${n}`, `claude-haiku-${n}`]);
  const gw = mockGateway(listed);
  const scan = scanModels("claude", GATEWAY, "key-queue");
  const ready = scan.ready(["anthropic/claude-haiku-2"]);
  await flush();
  assert.deepEqual(gw.probes, ["claude-haiku-2", "claude-opus-4", "claude-opus-3", "claude-opus-2", "claude-opus-1", "claude-sonnet-4"]);

  gw.answer("claude-haiku-2");
  const early = await ready;
  assert.equal(pickModel("claude", early.models, ["anthropic/claude-haiku-2"]), "claude-haiku-2");
  assert.equal(early.complete, false);
  await flush();
  assert.equal(gw.probes.length, 7); // the freed worker took the next one

  for (let i = 0; i < 12; i++) {
    gw.answerAll();
    await flush();
  }
  const full = await scan.done;
  assert.equal(full.models.length, 12);
  assert.equal(new Set(gw.probes).size, 12);
  assert.equal(gw.probes.length, 12);
  assert.ok(gw.peak() <= 6);
});

test("when every model is refused, the start and the scan fail with the first reason, and nothing is remembered", async () => {
  const gw = mockGateway(["claude-opus-5", "claude-sonnet-5"]);
  const scan = scanModels("claude", GATEWAY, "key-refused");
  const ready = scan.ready([]);
  const failed = Promise.allSettled([ready, scan.done]);
  await flush();
  gw.answerAll(403);
  const [a, b] = await failed;
  for (const r of [a, b]) {
    assert.equal(r.status, "rejected");
    assert.match(r.reason.message, /none answered Claude Code's kind of request\. claude-opus-5: 403/);
  }

  // A failed scan is not kept: the next start tries again.
  await flush();
  const again = scanModels("claude", GATEWAY, "key-refused");
  const second = Promise.allSettled([again.ready([]), again.done]);
  await flush();
  assert.equal(gw.probes.length, 4);
  gw.answerAll(403);
  await second;
});

test("a gateway that refuses the key fails the start", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
  const scan = scanModels("claude", GATEWAY, "key-bad");
  const [a, b] = await Promise.allSettled([scan.ready([]), scan.done]);
  assert.equal(a.status, "rejected");
  assert.equal(b.status, "rejected");
  assert.match(a.reason.message, /ICA refused the key: bad key/);
});

test("the start's model is chosen as before: exact id, then a vendor prefix, then the default in its order", () => {
  const models = ["anthropic/claude-sonnet-5", "claude-opus-5", "anthropic/claude-opus-5", "claude-haiku-5"];
  assert.equal(pickModel("claude", models, ["claude-opus-5"]), "claude-opus-5");
  assert.equal(pickModel("claude", ["anthropic/claude-opus-5", "claude-haiku-5"], ["claude-opus-5"]), "anthropic/claude-opus-5");
  assert.equal(pickModel("claude", models, ["claude-fable-9"]), "claude-opus-5");
  assert.equal(pickModel("claude", ["claude-haiku-5"], []), "claude-haiku-5");
  assert.equal(pickModel("codex", ["gpt-4.1", "gpt-5", "gpt-5-codex"], []), "gpt-5-codex");
  assert.equal(pickModel("opencode", ["gpt-5", "claude-sonnet-4"], []), "claude-sonnet-4");
  assert.equal(pickModel("claude", [], []), null);
  assert.deepEqual(modelPriority("claude", ["claude-haiku-5", "claude-opus-5"], ["claude-haiku-5"]), ["claude-haiku-5", "claude-opus-5"]);
});

test("OpenCode's family keeps Claude tiers, GPT and o-series, and Gemini, with or without a vendor prefix", () => {
  const kept = ["claude-sonnet-4-5", "anthropic/claude-opus-4-1", "Claude-Haiku-4", "gpt-5", "openai/gpt-4.1", "o3", "gemini-2.5-pro", "google/gemini-2.5-flash"];
  assert.deepEqual(familyModels("opencode", kept).sort(), [...kept].sort());
});

test("OpenCode's family drops tier-less Claude, codex, other vendors, and non-chat models", () => {
  const dropped = [
    "claude-advantage-assist",
    "gpt-advantage-assist",
    "openai/gpt-advantage-assist",
    "gemini-advantage-assist",
    "gpt-5-codex",
    "meta-llama/llama-3-3-70b-instruct",
    "mistralai/mistral-large",
    "ibm/granite-3-8b-instruct",
    "gpt-4o-mini-tts",
    "gpt-4o-speech",
    "text-embedding-3-large",
  ];
  assert.deepEqual(familyModels("opencode", dropped), []);
});

test("Claude Code's and Codex's families are unchanged", () => {
  assert.deepEqual(familyModels("claude", ["claude-advantage-assist", "claude-sonnet-4-5"]), ["claude-sonnet-4-5"]);
  assert.deepEqual(familyModels("codex", ["gpt-5-codex", "gpt-5", "o3", "gemini-2.5-pro"]).sort(), ["gpt-5", "gpt-5-codex", "o3"]);
  assert.deepEqual(familyModels("codex", ["gpt-advantage-assist", "gpt-5"]), ["gpt-5"]);
  assert.deepEqual(familyModels("claude", ["claude-opus-advantage-assist", "claude-sonnet-4-5"]), ["claude-sonnet-4-5"]);
});
