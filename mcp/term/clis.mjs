import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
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

const HERE = dirname(fileURLToPath(import.meta.url));
export const SERVER_SCRIPT = join(HERE, "..", "server.mjs");

export const CLIS = {
  claude: { name: "Claude Code", bin: "claude", install: "npm install -g @anthropic-ai/claude-code", auth: ["ica", "login"], agentKey: "claude-code" },
  codex: { name: "Codex", bin: "codex", install: "npm install -g @openai/codex", auth: ["ica", "login"], agentKey: "codex" },
  opencode: { name: "OpenCode", bin: "opencode", install: "npm install -g opencode-ai", auth: ["ica"], agentKey: "opencode" },
};

export const onPath = (bin) => (process.env.PATH || "").split(":").some((dir) => dir && existsSync(join(dir, bin)));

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
 * any chat model.
 */
const NOT_CHAT = /embed|whisper|tts|dall-?e|image|audio|realtime|transcri|moderation|rerank/i;
const FAMILY = {
  claude: { name: "Claude", fits: (m) => /claude/i.test(m) && /opus|sonnet|haiku/i.test(m) },
  codex: { name: "GPT", fits: (m) => /gpt|codex|(^|[/._-])o\d/i.test(m) },
  opencode: { name: "chat", fits: () => true },
};

/** Opus, Sonnet, Haiku, then the rest; newest first within each: claude-opus-4-5 before claude-opus-4-1. */
const TIER = [/opus/i, /sonnet/i, /haiku/i];
const tier = (m) => {
  const i = TIER.findIndex((re) => re.test(m));
  return i < 0 ? TIER.length : i;
};
const newestFirst = (a, b) => tier(a) - tier(b) || b.localeCompare(a, "en", { numeric: true });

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

async function eachLimited(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * The models this key can use with this CLI: the gateway's list, cut to the
 * CLI's family, each then tried once.
 * → { models: newest first, refused: [{ model, reason }], otherFamily: count }
 */
export async function usableModels(cli, gateway, key) {
  const family = FAMILY[cli];
  if (!family) throw new Error(`${CLIS[cli]?.name ?? cli} doesn't sign in with an ICA key.`);
  const root = gatewayRoot(gateway);
  const listed = [...new Set(await gatewayModels(gateway, key))];
  const candidates = listed.filter((m) => family.fits(m) && !NOT_CHAT.test(m)).sort(newestFirst);
  if (!candidates.length) {
    throw new Error(`ICA accepted the key, but lists no ${family.name} models for it, so ${CLIS[cli].name} has nothing to run on.`);
  }
  const reasons = await eachLimited(candidates, 6, (m) => probe(cli, root, key, m));
  const models = candidates.filter((_, i) => !reasons[i]);
  const refused = candidates.flatMap((model, i) => (reasons[i] ? [{ model, reason: reasons[i] }] : []));
  if (!models.length) {
    throw new Error(
      `ICA lists ${candidates.length} ${family.name} model${candidates.length === 1 ? "" : "s"} for this key, but none answered ${CLIS[cli].name}'s kind of request. ` +
        `${refused[0].model}: ${refused[0].reason}`,
    );
  }
  return { models, refused, otherFamily: listed.length - candidates.length };
}

/** A sensible default model per CLI, from the usable ones (newest first). */
export function defaultModel(cli, models) {
  const pick = (...patterns) => {
    for (const p of patterns) {
      const hit = models.find((m) => p.test(m));
      if (hit) return hit;
    }
    return null;
  };
  if (cli === "claude") return pick(/opus/i, /sonnet/i) ?? models[0] ?? null;
  if (cli === "codex") return pick(/gpt-5.*codex/i, /gpt-5/i, /gpt-4\.1/i) ?? models[0] ?? null;
  return pick(/claude.*sonnet/i, /gemini.*pro/i, /gpt-5/i) ?? models[0] ?? null;
}

/**
 * Reasoning-effort levels. Claude Code takes `--effort`, Codex the config key
 * model_reasoning_effort; both are set only from the lists below, so nothing
 * unchecked reaches an argument.
 */
const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const CODEX_ICA_EFFORTS = ["low", "medium", "high"];

/**
 * The levels a model on ICA's gateway takes, or with no `model` the CLI's
 * general set (what the launcher offers before a model is chosen). Claude Code:
 * all of them, none for Haiku. Codex: the GPT-5, GPT-6 and o-series models.
 * OpenCode: none.
 */
export function icaEfforts(cli, model) {
  if (cli === "claude") return model && /haiku/i.test(model) ? [] : [...CLAUDE_EFFORTS];
  if (cli === "codex") return !model || /(^|[/._-])(gpt-[56]|o\d)/i.test(model) ? [...CODEX_ICA_EFFORTS] : [];
  return [];
}

/** Ids and levels read from another program's file reach an argument, so they must look like ids. */
const SAFE_ID = /^[\w.:/-]{1,100}$/;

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
        const levels = Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : [];
        const efforts = [...new Set(levels.map((l) => l?.effort).filter((e) => typeof e === "string" && SAFE_ID.test(e)))];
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

/** The CLIs' own file, shell, web and sub-agent tools, turned off for the team lead. */
const OWN_TOOLS = {
  opencode: ["bash", "edit", "write", "patch", "multiedit", "read", "grep", "glob", "list", "lsp", "task", "webfetch", "websearch", "codesearch"],
};

/**
 * How to start the CLI: { bin, args, env }. `repo` is where the team works;
 * `server` this repo's MCP server ({ command, args, env }); `dir` a folder for
 * the CLI's config files (no secrets); `chat` which conversation — { id?, resume }
 * — so a model switch carries it over.
 *
 * Every CLI starts as the team lead: the brief in mcp/playbook.mjs is added to
 * its own system prompt, and its own file, shell and sub-agent tools are off,
 * so the team's tools are the only way it can get work done.
 */
export function invocation({ cli, repo, auth, server, dir, chat = { resume: false } }) {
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
      // The team lead: told so, and without Codex's own shell, command and
      // sub-agent tools. The read-only sandbox stops any write that remains.
      "-c", `developer_instructions=${toml(brief)}`,
      ...["shell_tool", "unified_exec", "multi_agent", "computer_use", "browser_use"].flatMap((f) => ["-c", `features.${f}=false`]),
      // Codex's interactive UI adds a built-in MCP server whose tools start and
      // message other Codex tasks, which have every tool. Off too.
      "-c", `mcp_servers.codex_tui.command="true"`,
      "-c", "mcp_servers.codex_tui.enabled=false",
      "-c", `sandbox_mode="read-only"`,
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
          ...(model ? { model: `ica/${model}` } : {}),
          mcp: {
            "orchestrator-bob": { type: "local", command: [server.command, ...server.args], environment: server.env, enabled: true, timeout: TOOL_TIMEOUT_S * 1000 },
          },
          // The team lead: its brief, and none of OpenCode's own tools.
          instructions: [lead],
          tools: Object.fromEntries(OWN_TOOLS.opencode.map((t) => [t, false])),
          permission: { edit: "deny", bash: "deny", webfetch: "deny" },
        },
        null,
        2,
      ),
    );
    return { bin: "opencode", args: chat.resume ? ["--continue"] : [], env: { OPENCODE_CONFIG: file, ICA_AGENT_KEY: auth?.key ?? "" } };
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
    // The Bob tools only read, or write inside a change's own worktree.
    "--allowedTools", "mcp__orchestrator-bob",
    // The team lead: none of Claude Code's own tools (files, shell, its own
    // sub-agents), so the team's are the only way to get work done.
    "--tools", "",
    "--append-system-prompt", brief,
  );
  if (own) args.push("--model", own);
  if (effort) args.push("--effort", effort);
  // Claude Code takes the conversation's id up front, so a restart resumes exactly that one.
  if (chat.id) args.push(chat.resume ? "--resume" : "--session-id", chat.id);
  return { bin: "claude", args, env };
}
