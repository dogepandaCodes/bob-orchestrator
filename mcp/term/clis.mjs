import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The orchestrator's CLI in dev mode: which one, how it signs in, and how
 * it gets this repo's MCP server — without editing the user's own CLI config.
 *
 * Two ways to sign in:
 *   login  the CLI's own account (Claude, ChatGPT), as if run by hand
 *   ica    an ICA Coding Agents key, through ICA's gateway: a LiteLLM proxy at
 *          the gateway's root serving /v1/messages, /v1/chat/completions and
 *          (for Codex, unconfirmed) /v1/responses.
 *
 * Gemini CLI isn't offered: it ignores a settings file outside a root-owned
 * folder, so it couldn't get the team's tools without editing ~/.gemini.
 *          The key reaches the CLI only as an environment variable; it is
 *          never written to disk.
 */
import { leadBrief } from "../playbook.mjs";
import { claudeTranscript } from "../devsessions.mjs";
import { modelLabel } from "./modelInfo.mjs";
import { command, which } from "../which.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SERVER_SCRIPT = join(HERE, "..", "server.mjs");

export const CLIS = {
  claude: { name: "Claude Code", bin: "claude", install: "npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code", auth: ["ica", "login"], agentKey: "claude-code" },
  codex: { name: "Codex", bin: "codex", install: "npm install -g @openai/codex", auth: ["ica", "login"], agentKey: "codex" },
  opencode: { name: "OpenCode", bin: "opencode", install: "npm install -g opencode-ai --allow-scripts=opencode-ai", auth: ["ica"], agentKey: "opencode" },
};

export const onPath = (bin) => which(bin) !== null;

export const installedClis = () =>
  Object.fromEntries(Object.entries(CLIS).map(([id, c]) => [id, { ...c, installed: onPath(c.bin) }]));

/** The gateway root from an ICA server URL: https://api.servicesessentials.ibm.com/v1 → https://api.servicesessentials.ibm.com */
export function gatewayRoot(url) {
  const u = new URL(String(url));
  if (u.protocol !== "https:" || !(u.hostname === "ibm.com" || u.hostname.endsWith(".ibm.com"))) {
    throw new Error("The ICA gateway must be an https://…ibm.com address.");
  }
  return `${u.origin}${u.pathname.replace(/\/+$/, "").replace(/\/v1$/, "")}`;
}

/** Model ids the gateway lists for the key (LiteLLM's /v1/models). */
export async function gatewayModels(gateway, key) {
  const res = await fetch(`${gatewayRoot(gateway)}/v1/models`, {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`ICA refused the key: ${errorText(body, res.status)}`);
  return (body?.data ?? []).map((m) => String(m.id)).filter(Boolean);
}

function errorText(body, status) {
  const e = body?.error;
  const msg = typeof e === "string" ? e : (e?.message ?? body?.detail ?? body?.message);
  return String(msg ?? `HTTP ${status}`).replace(/\s+/g, " ").slice(0, 200);
}

/**
 * Which listed models each CLI can talk to. Claude Code speaks Anthropic's
 * Messages API, so Claude models, and only the tiers it recognizes: Opus,
 * Sonnet, Haiku. Another Claude-named model (ICA's claude-advantage-assist)
 * makes it warn that it doesn't know the model and guess its context window.
 * Codex speaks OpenAI's Responses API, so GPT and o-series models; OpenCode
 * speaks chat completions and takes the big chat families: Claude (the same
 * tiers), GPT and o-series without the codex models (those need the Responses
 * API), and Gemini.
 */
const NOT_CHAT = /embed|whisper|tts|speech|dall-?e|image|audio|realtime|transcri|moderation|rerank/i;
/** ICA's own assistant/meta models (gpt-advantage-assist, claude-advantage-assist): offered to no CLI. */
const ICA_ASSIST = /advantage|assist/i;
const isClaude = (m) => /claude/i.test(m) && /opus|sonnet|haiku/i.test(m);
const isOpenAi = (m) => /gpt|(^|[/._-])o\d/i.test(m);
const FAMILY = {
  claude: { name: "Claude", fits: isClaude },
  codex: { name: "GPT", fits: (m) => isOpenAi(m) || /codex/i.test(m) },
  opencode: { name: "Claude, GPT or Gemini", fits: (m) => isClaude(m) || (isOpenAi(m) && !/codex/i.test(m)) || /gemini/i.test(m) },
};

/** Opus, Sonnet, Haiku, then the rest; newest first within each: claude-opus-4-5 before claude-opus-4-1. */
const TIER = [/opus/i, /sonnet/i, /haiku/i];
const tier = (m) => {
  const i = TIER.findIndex((re) => re.test(m));
  return i < 0 ? TIER.length : i;
};
const newestFirst = (a, b) => tier(a) - tier(b) || b.localeCompare(a, "en", { numeric: true });

/** The listed ids a CLI's family takes, newest first (what a scan probes). */
export const familyModels = (cli, listed) =>
  listed.filter((m) => FAMILY[cli].fits(m) && !NOT_CHAT.test(m) && !ICA_ASSIST.test(m)).sort(newestFirst);

/**
 * One tiny request in the CLI's own API (a one-token answer). A model can be
 * listed for a key and still refuse it — some need ICA's special permission —
 * so only an answer shows the CLI could use it. Resolves null when it can,
 * else the reason.
 */
async function probe(cli, root, key, model) {
  const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
  const ask = [{ role: "user", content: "ping" }];
  let path, body;
  if (cli === "claude") {
    headers["anthropic-version"] = "2023-06-01";
    [path, body] = ["/v1/messages", { model, max_tokens: 1, messages: ask }];
  } else if (cli === "codex") {
    // 16 is the Responses API's smallest allowed answer.
    [path, body] = ["/v1/responses", { model, input: "ping", max_output_tokens: 16 }];
  } else {
    [path, body] = ["/v1/chat/completions", { model, max_tokens: 1, messages: ask }];
  }
  try {
    const res = await fetch(root + path, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    // 429: the key may use it; the model is only busy.
    if (res.ok || res.status === 429) {
      await res.body?.cancel();
      return null;
    }
    return `${res.status} — ${errorText(await res.json().catch(() => null), res.status)}`;
  } catch (e) {
    return e?.name === "TimeoutError" ? "no answer in 30 s" : String(e?.message ?? e);
  }
}

/** The default model per CLI, as patterns in priority order; with no hit, the first (newest) usable model. */
const DEFAULT_PRIORITY = {
  claude: [/opus/i, /sonnet/i],
  codex: [/gpt-5.*codex/i, /gpt-5/i, /gpt-4\.1/i],
  opencode: [/claude.*sonnet/i, /gemini.*pro/i, /gpt-5/i],
};

/** A sensible default model per CLI, from the usable ones (newest first). */
export function defaultModel(cli, models) {
  for (const p of DEFAULT_PRIORITY[cli] ?? DEFAULT_PRIORITY.opencode) {
    const hit = models.find((m) => p.test(m));
    if (hit) return hit;
  }
  return models[0] ?? null;
}

const bare = (id) => id.slice(id.lastIndexOf("/") + 1);

/**
 * `models` (newest first) in the order a start would take them: each asked-for
 * model (`wants`) by exact id, then by an id that differs only by a vendor
 * prefix (the part before the last `/`); then the default model's patterns in
 * order; then the rest. The first usable one in this order is the start's model.
 */
export function modelPriority(cli, models, wants = []) {
  const order = [];
  for (const want of wants.filter(Boolean).map(String)) {
    order.push(...models.filter((m) => m === want), ...models.filter((m) => bare(m) === bare(want)));
  }
  for (const p of DEFAULT_PRIORITY[cli] ?? DEFAULT_PRIORITY.opencode) order.push(...models.filter((m) => p.test(m)));
  return [...new Set([...order, ...models])];
}

/** The model a start takes from the usable `models`: the first in modelPriority's order. */
export const pickModel = (cli, models, wants = []) => modelPriority(cli, models, wants)[0] ?? null;

const SCAN_LIMIT = 6;
const SCAN_TTL_MS = 30 * 60_000;
const scanned = new Map(); // hash of CLI, gateway and key → { at, result }: complete, successful scans only
const scanning = new Map(); // the same hash → the scan under way

const copyResult = (r) => ({ models: [...r.models], refused: r.refused.map((x) => ({ ...x })), otherFamily: r.otherFamily });

/**
 * One scan of the models this key can use with this CLI: the gateway's list,
 * cut to the CLI's family, each then tried once, at most SCAN_LIMIT at a time.
 * Models not yet started are taken in modelPriority's order for the latest
 * asker, so what a start needs is tried first.
 */
function runScan(cli, gateway, key) {
  const waiters = new Set();
  let wants = [];
  let st = null; // once the list is in: { candidates: newest first, reasons: Map(model → null | reason), otherFamily }

  const snapshot = () => ({
    models: st.candidates.filter((m) => st.reasons.get(m) === null),
    refused: st.candidates.flatMap((model) => (st.reasons.get(model) ? [{ model, reason: st.reasons.get(model) }] : [])),
    otherFamily: st.otherFamily,
  });
  // The start's model is settled once the first model in priority that isn't refused has answered.
  const viable = (asked) => {
    for (const m of modelPriority(cli, st.candidates, asked)) {
      if (!st.reasons.has(m)) return false;
      if (st.reasons.get(m) === null) return true;
    }
    return false;
  };

  const done = (async () => {
    const family = FAMILY[cli];
    if (!family) throw new Error(`${CLIS[cli]?.name ?? cli} doesn't sign in with an ICA key.`);
    const root = gatewayRoot(gateway);
    const listed = [...new Set(await gatewayModels(gateway, key))];
    const candidates = familyModels(cli, listed);
    if (!candidates.length) {
      throw new Error(`ICA accepted the key, but lists no ${family.name} models for it, so ${CLIS[cli].name} has nothing to run on.`);
    }
    st = { candidates, reasons: new Map(), otherFamily: listed.length - candidates.length };
    const started = new Set();
    const worker = async () => {
      for (;;) {
        const next = modelPriority(cli, candidates, wants).find((m) => !started.has(m));
        if (next === undefined) return;
        started.add(next);
        st.reasons.set(next, (await probe(cli, root, key, next)) || null);
        for (const check of [...waiters]) check();
      }
    };
    await Promise.all(Array.from({ length: Math.min(SCAN_LIMIT, candidates.length) }, worker));
    const result = snapshot();
    if (!result.models.length) {
      throw new Error(
        `ICA lists ${candidates.length} ${family.name} model${candidates.length === 1 ? "" : "s"} for this key, but none answered ${CLIS[cli].name}'s kind of request. ` +
          `${result.refused[0].model}: ${result.refused[0].reason}`,
      );
    }
    return result;
  })();
  done.catch(() => {}); // whoever waits on it hears of a failure; the scan itself needs no listener

  /** Settles with what has answered so far once a start's model is known: `wants`, else the default, in modelPriority's order. */
  const ready = (asked = []) => {
    wants = asked;
    return new Promise((resolve, reject) => {
      const check = () => {
        if (!st || !viable(asked)) return;
        waiters.delete(check);
        resolve({ ...snapshot(), complete: st.reasons.size === st.candidates.length });
      };
      waiters.add(check);
      check();
      done.then(check, (e) => {
        waiters.delete(check);
        reject(e);
      });
    });
  };
  return { ready, done };
}

/**
 * The models this key can use with this CLI, found by one scan shared by
 * everyone asking for the same CLI, gateway and key (keyed by a hash, so the
 * key stays in memory only).
 *   ready(wants): the first usable model in priority — `wants`, then the
 *     default — as soon as it has answered, with the models usable and refused
 *     so far and `complete` (whether the scan has finished) →
 *     { models, refused, otherFamily, complete }
 *   done: the whole scan → { models: newest first, refused: [{ model, reason }], otherFamily: count }
 * Only a complete, successful scan is remembered, for 30 minutes. Every answer is a copy.
 */
export function scanModels(cli, gateway, key) {
  const id = createHash("sha256").update(`${cli}\n${gateway}\n${key}`).digest("hex");
  const hit = scanned.get(id);
  if (hit && Date.now() - hit.at < SCAN_TTL_MS) {
    return { ready: async () => ({ ...copyResult(hit.result), complete: true }), done: Promise.resolve(copyResult(hit.result)) };
  }
  let scan = scanning.get(id);
  if (!scan) {
    const own = (scan = runScan(cli, gateway, key));
    scanning.set(id, own);
    own.done
      .then((result) => scanned.set(id, { at: Date.now(), result }))
      .catch(() => {})
      .finally(() => {
        if (scanning.get(id) === own) scanning.delete(id);
      });
  }
  const done = scan.done.then(copyResult);
  done.catch(() => {});
  return { ready: scan.ready, done };
}

/** Every model this key can use with this CLI, once all have been tried (see scanModels). */
export const usableModels = (cli, gateway, key) => scanModels(cli, gateway, key).done;

/**
 * Reasoning-effort levels. Claude Code takes `--effort`, Codex the config key
 * model_reasoning_effort; both are set only from the lists below, so nothing
 * unchecked reaches an argument.
 */
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
// Codex's levels come from its own catalog (codexLevels); this is the fallback when that can't be read.
const CODEX_ICA_EFFORTS = ["low", "medium", "high"];

/**
 * The levels a model on ICA's gateway takes, or with no `model` the CLI's
 * general set (what the launcher offers before a model is chosen). Claude Code:
 * all of them, none for Haiku. Codex: the levels its built-in catalog lists for
 * the model (`codex debug models --bundled`, see codexLevels); with no model,
 * every level its listed models take. A model the catalog doesn't name, or a
 * Codex without the command, falls back to low/medium/high for the GPT-5,
 * GPT-6 and o-series models. OpenCode: none.
 */
export function icaEfforts(cli, model, catalog = codexLevels()) {
  if (cli === "claude") return model && /haiku/i.test(model) ? [] : [...CLAUDE_EFFORTS];
  if (cli !== "codex") return [];
  if (!model && catalog.all.length) return [...catalog.all];
  const known = model && (catalog.models.get(String(model).toLowerCase()) ?? catalog.models.get(String(model).toLowerCase().split("/").at(-1)));
  if (known) return [...known.efforts];
  return !model || /(^|[/._-])(gpt-[56]|o\d)/i.test(model) ? [...CODEX_ICA_EFFORTS] : [];
}

/** Ids and levels read from another program's file reach an argument, so they must look like ids. */
const SAFE_ID = /^[\w.:/-]{1,100}$/;

/** A catalog entry's levels, as Codex lists them: the ones that look like ids, once each. */
const catalogLevels = (m) => [...new Set((Array.isArray(m?.supported_reasoning_levels) ? m.supported_reasoning_levels : []).map((l) => l?.effort).filter((e) => typeof e === "string" && SAFE_ID.test(e)))];

/**
 * Codex's model catalog JSON (`codex debug models`, or its models_cache.json)
 * read for effort levels: `models` maps each slug, lower-cased, to
 * { efforts, defaultEffort? }, hidden models too (ICA may serve one); `all`
 * is every level the listed models take, in the order Codex gives them.
 */
export function codexLevelsFrom(text) {
  const models = new Map();
  const all = [];
  try {
    const list = JSON.parse(text)?.models;
    for (const m of Array.isArray(list) ? list : []) {
      if (typeof m?.slug !== "string" || !SAFE_ID.test(m.slug) || models.has(m.slug.toLowerCase())) continue;
      const efforts = catalogLevels(m);
      const defaultEffort = efforts.includes(m.default_reasoning_level) ? m.default_reasoning_level : undefined;
      models.set(m.slug.toLowerCase(), { efforts, ...(defaultEffort ? { defaultEffort } : {}) });
      if (m.visibility === "list") for (const e of efforts) if (!all.includes(e)) all.push(e);
    }
  } catch {
    // Not JSON, or not in the shape this expects: nothing is known.
  }
  return { models, all };
}

const NO_LEVELS = { models: new Map(), all: [] };
let codexLevelsCache = null;

/**
 * The installed Codex's own effort levels per model, from the catalog built into
 * it (`codex debug models --bundled`: offline, no sign-in, well under a second).
 * Read once per Codex binary, again after it is updated; nothing known when
 * Codex isn't installed or has no such command.
 */
export function codexLevels(run = (file, args, options) => execFileSync(file, args, options)) {
  const bin = which("codex");
  if (!bin) return NO_LEVELS;
  let stamp;
  try {
    stamp = `${realpathSync(bin)}:${statSync(realpathSync(bin)).mtimeMs}`;
  } catch {
    stamp = bin;
  }
  if (codexLevelsCache?.stamp === stamp) return codexLevelsCache.levels;
  let levels = NO_LEVELS;
  try {
    const call = command("codex", ["debug", "models", "--bundled"]);
    levels = codexLevelsFrom(String(run(call.file, call.args, { ...call.options, encoding: "utf8", timeout: 5_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })));
  } catch {
    // An older Codex without the command, or it failed: the fallback levels are used.
  }
  // A failed read is kept too, so a broken Codex isn't run again on every lookup.
  codexLevelsCache = { stamp, levels };
  return levels;
}

/** Codex's own catalog for the signed-in account: the listed models in its models_cache.json. */
function codexCatalog() {
  try {
    const home = process.env.CODEX_HOME || join(homedir(), ".codex");
    const cache = JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8"));
    const priority = (m) => (Number.isFinite(m.priority) ? m.priority : 1e9);
    const seen = new Set();
    return (Array.isArray(cache?.models) ? cache.models : [])
      .filter((m) => m?.visibility === "list" && typeof m.slug === "string" && SAFE_ID.test(m.slug))
      .sort((a, b) => priority(a) - priority(b))
      .flatMap((m) => {
        if (seen.has(m.slug)) return [];
        seen.add(m.slug);
        const efforts = catalogLevels(m);
        const defaultEffort = efforts.includes(m.default_reasoning_level) ? m.default_reasoning_level : undefined;
        const label = typeof m.display_name === "string" && m.display_name ? m.display_name : m.slug;
        return [{ id: m.slug, label, efforts, ...(defaultEffort ? { defaultEffort } : {}) }];
      });
  } catch {
    // No cache yet, or not in the shape this expects: no models are offered.
    return [];
  }
}

/** Claude Code's own-account models: exact model ids, passed to it as `--model <id>`. */
const CLAUDE_OWN = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

/**
 * The models a CLI offers when it signs in with the user's own account:
 * [{ id, label, efforts, defaultEffort? }]; a start that names no model uses the
 * first. Claude Code's list is fixed; Codex's is read fresh from its cache each
 * time, and is empty when the cache can't be read. OpenCode has no own account.
 */
export function ownModels(cli) {
  if (cli === "claude") {
    return CLAUDE_OWN.map((id) => {
      const efforts = icaEfforts(cli, id);
      return { id, label: modelLabel(id), efforts, ...(efforts.length ? { defaultEffort: "high" } : {}) };
    });
  }
  return cli === "codex" ? codexCatalog() : [];
}

/** Claude Code's opus/sonnet/haiku aliases, mapped to the newest usable model of each. */
export const claudeTiers = (models) => ({
  opus: models.find((m) => /opus/i.test(m)) ?? null,
  sonnet: models.find((m) => /sonnet/i.test(m)) ?? null,
  haiku: models.find((m) => /haiku/i.test(m)) ?? null,
});

/** Whether Claude Code has saved a conversation under this id (so --resume finds it). */
export const claudeConversationExists = (id) => claudeTranscript(id) !== null;

/**
 * A Codex conversation from Codex's own thread index (~/.codex/state_N.sqlite):
 * the one with this `id`, else the newest in this repo from this `provider`
 * created since `sinceMs`. Codex can't be given an id up front; the provider
 * and the time tell dev mode's apart from the user's own Codex sessions.
 * → { id, rolloutPath, model } (either may be null), or null when there is
 * none or the index changed shape.
 */
export async function codexThreadRow(repo, { id = null, sinceMs = 0, provider = "ica" } = {}) {
  try {
    const home = process.env.CODEX_HOME || join(homedir(), ".codex");
    const file = readdirSync(home)
      .filter((f) => /^state_\d+\.sqlite$/.test(f))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
      .pop();
    if (!file) return null;
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(home, file), { readOnly: true });
    try {
      // Every column, so one an older Codex lacks reads as missing instead of failing the query.
      const row = id
        ? db.prepare("SELECT * FROM threads WHERE id = ?").get(id)
        : db
            .prepare("SELECT * FROM threads WHERE cwd IN (?, ?) AND model_provider = ? AND created_at >= ? AND archived = 0 ORDER BY created_at DESC LIMIT 1")
            .get(repo, realpathSync(repo), provider, Math.floor(sinceMs / 1000) - 1);
      if (!row?.id) return null;
      return { id: String(row.id), rolloutPath: row.rollout_path ? String(row.rollout_path) : null, model: row.model ? String(row.model) : null };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** The conversation dev mode started in this repo since `sinceMs`, under `provider` (see codexThreadRow). */
export const codexThread = async (repo, sinceMs, provider = "ica") => (await codexThreadRow(repo, { sinceMs, provider }))?.id ?? null;

/** Where Claude Code's status line saves its count of the context window, per conversation (context.mjs reads it). */
export const claudeStatusFile = (dir, id) => join(dir, "context", `claude-${id}.json`);

const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

const toml = (v) => JSON.stringify(v);

/** How each CLI names the team server's tools to its model. Codex groups them under the server and keeps the plain names. */
const TOOL_NAME = {
  claude: (t) => `mcp__orchestrator-bob__${t}`,
  codex: (t) => t,
  opencode: (t) => `orchestrator-bob_${t}`,
};

/** The CLIs' own file, web and sub-agent tools, turned off for the team lead. Its shell stays (see invocation). */
const OWN_TOOLS = {
  opencode: ["edit", "write", "patch", "multiedit", "read", "grep", "glob", "list", "lsp", "task", "webfetch", "websearch", "codesearch"],
};

const opencodeFlagsCache = new Map();
const opencodeDetecting = new Map();

export function clearOpencodeCache() {
  opencodeFlagsCache.clear();
  opencodeDetecting.clear();
}

/** Pure parser for OpenCode help flags with boundary checks. */
export function opencodeFlags(helpText) {
  const text = typeof helpText === "string" ? helpText : "";
  return {
    model: /(?:^|[\s,|\[(])--model(?![\w-])/m.test(text),
    standalone: /(?:^|[\s,|\[(])--standalone(?![\w-])/m.test(text),
  };
}

async function runOpencodeHelp(bin) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 6_000);
    try {
      // command(): on Windows, opencode is npm's opencode.cmd, which only starts through cmd.exe.
      const run = command(bin, ["--help"]);
      execFile(run.file, run.args, { ...run.options, timeout: 5_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        clearTimeout(timer);
        if (err?.killed || err?.signal || (err && !stdout && !stderr)) {
          finish(null);
          return;
        }
        finish(`${stdout || ""} ${stderr || ""}`);
      });
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });
}

/** Detects flags supported by the OpenCode binary. Caches only when help text was successfully read. */
export async function detectOpencode(bin = "opencode", run = runOpencodeHelp) {
  if (opencodeFlagsCache.has(bin)) return opencodeFlagsCache.get(bin);
  if (opencodeDetecting.has(bin)) return opencodeDetecting.get(bin);

  const p = (async () => {
    try {
      const text = await run(bin);
      if (typeof text === "string") {
        const flags = opencodeFlags(text);
        opencodeFlagsCache.set(bin, flags);
        return flags;
      }
      opencodeFlagsCache.delete(bin);
      return { model: false, standalone: false };
    } catch {
      opencodeFlagsCache.delete(bin);
      return { model: false, standalone: false };
    } finally {
      opencodeDetecting.delete(bin);
    }
  })();

  opencodeDetecting.set(bin, p);
  return p;
}

/**
 * How to start the CLI: { bin, args, env }. `repo` is where the team works;
 * `server` this repo's MCP server ({ command, args, env }); `dir` a folder for
 * the CLI's config files (no secrets); `chat` which conversation — { id?, resume }
 * — so a model switch carries it over. For OpenCode, `flags` is { model?, standalone? }
 * from detectOpencode; if omitted, neither flag is passed.
 *
 * Every CLI starts as the team lead: the brief in mcp/playbook.mjs is added to
 * its own system prompt, and its own file, web and sub-agent tools are off,
 * so the team's tools are the only way it can read or change the code. It
 * keeps its shell, for setting up the machine (tools, git and GitHub access),
 * and its commands run without asking the user each time: the brief has it
 * say what each does first, and ask in the conversation before one that
 * deletes or overwrites.
 */
export function invocation({ cli, repo, auth, server, dir, chat = { resume: false }, flags }) {
  const brief = leadBrief(repo, TOOL_NAME[cli]);
  mkdirSync(dir, { recursive: true });
  // Role runs have no time limit (roles.mjs), so the CLI shouldn't impose one
  // either; these need a number, so a day stands in for none. Stopping is Esc.
  const TOOL_TIMEOUT_S = 86_400;
  const ica = auth?.kind === "ica";
  const root = ica ? gatewayRoot(auth.gateway) : null;
  const model = ica ? auth.model : null;
  // With its own account the model is always passed; the host has checked it,
  // and the effort, against the lists above.
  const own = !ica && auth?.model ? auth.model : null;
  const effort = auth?.effort ?? null;

  if (cli === "codex") {
    const key = "mcp_servers.orchestrator-bob";
    const env = `{${Object.entries(server.env).map(([k, v]) => `${k}=${toml(v)}`).join(", ")}}`;
    const args = [
      "-c", `${key}.command=${toml(server.command)}`,
      "-c", `${key}.args=${toml(server.args)}`,
      "-c", `${key}.env=${env}`,
      "-c", `${key}.tool_timeout_sec=${TOOL_TIMEOUT_S}`,
      "-c", `${key}.startup_timeout_sec=30`,
      // The team's tools run without asking each time.
      "-c", `${key}.default_tools_approval_mode="approve"`,
      // The team lead: told so, and without Codex's own sub-agent, computer
      // and browser tools. Its shell stays and runs without asking (never),
      // outside the sandbox: setting up the machine writes outside the repo
      // and reaches the network, which the sandbox would refuse.
      "-c", `developer_instructions=${toml(brief)}`,
      ...["multi_agent", "computer_use", "browser_use"].flatMap((f) => ["-c", `features.${f}=false`]),
      "-c", `approval_policy="never"`,
      // Codex's interactive UI adds a built-in MCP server whose tools start and
      // message other Codex tasks, which have every tool. Off too.
      "-c", `mcp_servers.codex_tui.command="true"`,
      "-c", "mcp_servers.codex_tui.enabled=false",
      "-c", `sandbox_mode="danger-full-access"`,
    ];
    if (ica) {
      args.push(
        "-c", `model_providers.ica.name=${toml("IBM Consulting Advantage")}`,
        "-c", `model_providers.ica.base_url=${toml(`${root}/v1`)}`,
        "-c", `model_providers.ica.env_key=${toml("ICA_AGENT_KEY")}`,
        "-c", `model_providers.ica.wire_api=${toml("responses")}`,
        "-c", `model_provider=${toml("ica")}`,
      );
    }
    if (model || own) args.push("-c", `model=${toml(model || own)}`);
    if (effort) args.push("-c", `model_reasoning_effort=${toml(effort)}`);
    if (chat.resume && chat.id) {
      args.unshift("resume");
      args.push(chat.id);
    }
    return { bin: "codex", args, env: ica ? { ICA_AGENT_KEY: auth.key } : {} };
  }

  if (cli === "opencode") {
    const f = flags ?? { model: false, standalone: false };
    const icaModel = model ? `ica/${model}` : null;
    const file = join(dir, "opencode.json");
    const lead = join(dir, "team-lead.md");
    writeFileSync(lead, brief);
    writeFileSync(
      file,
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          provider: {
            ica: {
              npm: "@ai-sdk/openai-compatible",
              name: "IBM Consulting Advantage",
              // {env:…} is OpenCode's own substitution: the key stays out of the file.
              options: { baseURL: `${root}/v1`, apiKey: "{env:ICA_AGENT_KEY}" },
              // Every usable model, so OpenCode's own model list offers them too.
              models: Object.fromEntries((auth?.choices ?? (model ? [model] : [])).map((m) => [m, { name: m }])),
            },
          },
          ...(model ? { model: icaModel } : {}),
          mcp: {
            "orchestrator-bob": { type: "local", command: [server.command, ...server.args], environment: server.env, enabled: true, timeout: TOOL_TIMEOUT_S * 1000 },
          },
          // The team lead: its brief, and none of OpenCode's own tools but its
          // shell, whose commands run without asking.
          instructions: [lead],
          tools: Object.fromEntries(OWN_TOOLS.opencode.map((t) => [t, false])),
          permission: { edit: "deny", bash: "allow", webfetch: "deny" },
        },
        null,
        2,
      ),
    );
    // OpenCode receives its model in the config file (`model`). Newer versions
    // connect to a background service unless `--standalone` is passed, and no
    // longer accept `--model`; older versions accepted `--model`. Help detection
    // determines which flags to pass.
    const args = [];
    if (f.standalone) args.push("--standalone");
    if (f.model && icaModel) args.push("--model", icaModel);
    if (chat.resume) args.push("--continue");
    return { bin: "opencode", args, env: { OPENCODE_CONFIG: file, ICA_AGENT_KEY: auth?.key ?? "" } };
  }

  const file = join(dir, "claude-mcp.json");
  writeFileSync(file, JSON.stringify({ mcpServers: { "orchestrator-bob": { type: "stdio", ...server } } }, null, 2));
  const env = {
    MCP_TOOL_TIMEOUT: String(TOOL_TIMEOUT_S * 1000),
    // Claude Code's own default, pinned: a result past it goes to a file the
    // team lead (no file tools) can't open, and the server cuts its results to
    // fit this. Left unset, Claude Code may take a lower limit from its settings service.
    MAX_MCP_OUTPUT_TOKENS: "25000",
  };
  if (ica) {
    // Claude Code's documented LLM-gateway setup: its requests go to
    // <root>/v1/messages with the key as a bearer token.
    Object.assign(env, { ANTHROPIC_BASE_URL: root, ANTHROPIC_AUTH_TOKEN: auth.key });
    if (model) {
      Object.assign(env, {
        ANTHROPIC_MODEL: model,
        ANTHROPIC_DEFAULT_OPUS_MODEL: auth.tiers?.opus ?? model,
        ANTHROPIC_DEFAULT_SONNET_MODEL: auth.tiers?.sonnet ?? model,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: auth.tiers?.haiku ?? model,
        ANTHROPIC_SMALL_FAST_MODEL: auth.tiers?.haiku ?? model,
      });
    }
  }
  const args = [];
  if (chat.id) {
    // Claude Code hands its status-line command its own count of the context
    // window whenever it changes. This one saves it for the orchestrator's tab
    // (context.mjs) and draws nothing. And its auto theme: light or dark from
    // the background the terminal reports, which follows the app (pane.mjs).
    // Both apply to this run only.
    const status = claudeStatusFile(dir, chat.id);
    mkdirSync(dirname(status), { recursive: true });
    const settings = join(dir, "claude-settings.json");
    const save = `cat > ${shellQuote(status)}.$$ && mv -f ${shellQuote(status)}.$$ ${shellQuote(status)}`;
    writeFileSync(settings, JSON.stringify({ theme: "auto", statusLine: { type: "command", command: save, padding: 0 } }, null, 2));
    args.push("--settings", settings);
  }
  args.push(
    // Only the team's MCP server, not the user's own or the repo's.
    "--mcp-config", file, "--strict-mcp-config",
    // The Bob tools only read, or write inside a change's own worktree; the
    // shell runs without asking.
    "--allowedTools", "mcp__orchestrator-bob", "Bash",
    // The team lead: of Claude Code's own tools only its shell. No file tools
    // or sub-agents: the team reads and changes the code.
    "--tools", "Bash",
    "--append-system-prompt", brief,
  );
  if (own) args.push("--model", own);
  if (effort) args.push("--effort", effort);
  // Claude Code takes the conversation's id up front, so a restart resumes exactly that one.
  if (chat.id) args.push(chat.resume ? "--resume" : "--session-id", chat.id);
  return { bin: "claude", args, env };
}
