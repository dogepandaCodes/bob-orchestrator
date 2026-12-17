import { useCallback, useEffect, useState } from "react";
import type { ToolCall, ToolSpec } from "./providers";
import { currentSessionId } from "./sessions";
import type { TermSession } from "./term";
import { termSocket } from "./term";

/**
 * The page's way to Bob: the dev server's /bob-api bridge, which speaks MCP to
 * the same Orchestrator server Claude Code runs (mcp/server.mjs). See
 * `bobBridge` in vite.config.ts.
 */
const API = "/bob-api";

export type SecurityLevel = "none" | "restricted" | "private";

/** A change the Implementer made in its own worktree — mcp/changes.mjs. */
export interface BobChange {
  id: string;
  status: "open" | "applied" | "discarded";
  task: string;
  /** The conversation that asked for it: a browser chat's id or a dev-mode conversation's. Null for older changes. */
  origin: { kind: "chat" | "dev"; id: string } | null;
  created: string;
  updated: string;
  rounds: number;
  review: { round: number; verdict: "approve" | "changes_requested" | null; blocker: number; major: number; minor: number } | null;
  branch: string;
  worktree: string;
}

/** A skill Bob sees for the current repo — mcp/skills.mjs. */
export interface BobSkill {
  name: string;
  description: string;
  /** repo = this repo's .bob/.agents/.claude skills; plugin = came with a Bob plugin. */
  scope: "repo" | "global" | "plugin";
  path: string;
  display: string;
  /** Bob may use it on its own — its `metadata.disable-model-invocation` is off. */
  auto: boolean;
  /** It can be run as a /command. */
  command: boolean;
  /** Bob silently skips a skill whose folder name breaks its rule. */
  valid: boolean;
  editable: boolean;
  /** Set when this skill hides another of the same name in that scope. */
  overrides?: "repo" | "global" | "plugin";
}

export interface BobSkills {
  repo: string;
  /** Whether the orchestrator's roles may use skills at all. */
  rolesUseSkills: boolean;
  skills: BobSkill[];
}

export interface SkillInput {
  scope?: "repo" | "global";
  name?: string;
  description: string;
  body: string;
}

/** A folder Bob can work in — mcp/workspace.mjs. */
export interface BobRepo {
  path: string;
  /** The path with the home folder shown as ~. */
  display: string;
  name: string;
  exists: boolean;
  /** Changes and the git tools work here: it is inside a git repository, or a folder of them. */
  git: boolean;
  /** A multi-repo workspace: the git checkouts it holds side by side, by folder name. */
  repos?: string[];
}

/** The server's own report — `orchestrator/status` in mcp/server.mjs. */
export interface BobStatus {
  server: { name: string; version: string };
  repo: string;
  /** Changes need git: the Implementer works in a worktree. */
  git: boolean;
  /** The current repo and the recently used ones, newest first. */
  repos: { current: BobRepo; recent: BobRepo[] };
  security: SecurityLevel;
  levels: SecurityLevel[];
  bob: { installed: boolean; version: string | null; keySet: boolean };
  /** The Bob plugin holding the roles, installed by the server from mcp/roles/. */
  roles: { path: string; installed: boolean; current: boolean; roles: string[] };
  tools: string[];
  /** How the orchestrator should lead the roles — the server's MCP instructions. */
  instructions: string;
  changes: BobChange[];
}

/** `_meta["orchestrator/trace"]`: who answered, and what the filter did. */
export interface BobTrace {
  source?: "bob" | "scanner" | "git" | "knowledge";
  /** The repo the call read — fixed when it started, whatever happened after. */
  repo?: string;
  security?: SecurityLevel;
  blocked?: boolean;
  redactions?: number;
  duration_ms?: number;
  /** Bob Shell 2.0.5 reports cost and tool calls, not tokens; tokens kept for later versions. */
  tool_calls?: number;
  /** Cumulative for the task — a resumed agent's cost includes its earlier rounds. */
  session_costs?: number;
  total_tokens?: number;
  role?: "explorer" | "verifier" | "implementer" | "reviewer";
  task_id?: string;
  change_id?: string;
  round?: number;
  /** Where the call left the change — apply_change says "applied". */
  change_status?: "open" | "applied" | "discarded";
  verdict?: "approve" | "changes_requested" | null;
  /** Citations in the report, and how many held up against the code. */
  cited?: number;
  verified?: number;
  files?: number;
  insertions?: number;
  deletions?: number;
}

/**
 * A tool result, kept verbatim — the handoff record's groundedFacts[]. It
 * rides on the reply that fetched it and is replayed to whichever model
 * answers next, so a switch mid-thread keeps what Bob found. See "Provider
 * handoff" in context/CLAUDE.md.
 */
export interface Fact {
  id: string;
  tool: string;
  args: string;
  /** How much of the reply's text came before the call — where its trace sits. */
  at: number;
  status: "running" | "done" | "error" | "stopped";
  result?: string;
  ms?: number;
  trace?: BobTrace;
}

export interface ToolOutcome {
  text: string;
  isError: boolean;
  trace?: BobTrace;
}

/**
 * Facts replay on every later request. A diff or a long report is worth having
 * once, not resent in full forever after — the agent can always be asked again.
 */
const MAX_REPLAYED_FACT = 12_000;
const clipFact = (text: string) =>
  text.length <= MAX_REPLAYED_FACT
    ? text
    : `${text.slice(0, MAX_REPLAYED_FACT)}\n… (${text.length - MAX_REPLAYED_FACT} more characters, not repeated here — call the tool again for them)`;

/** Bob is ready to answer, not merely reachable. */
export const bobReady = (s: BobStatus | null) => Boolean(s?.bob.installed && s.bob.keySet);

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `Bob bridge ${res.status}`);
  // A build without the dev server answers with the app's HTML, not JSON.
  if (!body || typeof body !== "object") throw new Error("The Bob bridge isn't running — it lives in the dev server.");
  return body as T;
}

const post = <T>(path: string, body: unknown, signal?: AbortSignal) =>
  fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  }).then((r) => parse<T>(r));

/**
 * MCP schemas are written for MCP clients. Models behind a gateway are pickier:
 * Gemini's function declarations reject `additionalProperties`, and an object
 * with no `properties` at all. Neither changes what the tool accepts.
 */
function forModel(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return { type: "object", properties: {} };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "additionalProperties" || k === "title" || k === "$schema") continue;
    if (k === "properties" && v && typeof v === "object") {
      out[k] = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, forModel(sub)]));
    } else {
      out[k] = v;
    }
  }
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}

export async function fetchTools(signal?: AbortSignal): Promise<ToolSpec[]> {
  const res = await parse<{ tools?: any[] }>(await fetch(`${API}/tools`, { signal }));
  return (res.tools ?? []).map((t) => ({
    name: String(t.name),
    description: String(t.description ?? ""),
    parameters: forModel(t.inputSchema),
  }));
}

export async function runTool(call: ToolCall, signal?: AbortSignal): Promise<ToolOutcome> {
  let args: unknown;
  try {
    args = call.args.trim() ? JSON.parse(call.args) : {};
  } catch {
    return { text: `The arguments were not valid JSON: ${call.args.slice(0, 200)}`, isError: true };
  }
  // The chat's id goes along, so a change this call makes records which conversation asked for it.
  const result = await post<any>("/call", { name: call.name, arguments: args, session: currentSessionId() }, signal);
  const text =
    (result?.content ?? [])
      .filter((c: any) => c?.type === "text")
      .map((c: any) => String(c.text))
      .join("\n") || "(no output)";
  return { text, isError: Boolean(result?.isError), trace: result?._meta?.["orchestrator/trace"] };
}

/**
 * The system prompt that carries Bob into a request: an introduction when the
 * tools are on offer, and every fact gathered so far — whether or not this
 * model can call tools itself, which is what lets a fact survive a switch.
 */
export function groundingPrompt(
  facts: Fact[],
  { repo, tools, instructions }: { repo?: string | null; tools: boolean; instructions?: string },
): string | undefined {
  const parts: string[] = [];
  if (tools) {
    parts.push(
      `The user's repository is ${repo ?? "the open project"}. When a question depends on that code, use the tools rather than guessing. ` +
        "Results have already passed the user's security filter; text marked «redacted» was removed on purpose.",
    );
    // The server's playbook, so the chat leads the roles the way Claude Code does.
    if (instructions) parts.push(instructions);
  }

  // The latest answer to the same question wins; older ones are just noise.
  // A fact about another repo isn't a fact about this one — after a switch on
  // the Bob page, only what was read here still applies.
  const latest = new Map<string, Fact>();
  for (const f of facts) {
    if (f.status !== "done" || !f.result) continue;
    if (repo && f.trace?.repo && f.trace.repo !== repo) continue;
    latest.set(`${f.tool} ${f.args}`, f);
  }
  if (latest.size) {
    parts.push(
      "Facts Bob returned earlier in this conversation, verbatim. They held when fetched; " +
        "call again if the user says the code has changed.\n\n" +
        [...latest.values()].map((f) => `### ${f.tool} ${f.args || "{}"}\n${clipFact(f.result ?? "")}`).join("\n\n"),
    );
  }
  return parts.length ? parts.join("\n\n") : undefined;
}

/**
 * Bob's skills for the current repo, re-read whenever the repo changes —
 * a repo brings its own skills, and they override global ones of the same name.
 */
export function useSkills(repo?: string) {
  const [data, setData] = useState<BobSkills | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setData(await fetch(`${API}/skills`).then((r) => parse<BobSkills>(r)));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (repo) void reload();
  }, [repo, reload]);

  const act = useCallback(async (route: string, body: unknown) => setData(await post<BobSkills>(route, body)), []);
  const setAuto = useCallback((path: string, auto: boolean) => act("/skills/auto", { path, auto }), [act]);
  const setRolesUseSkills = useCallback((enabled: boolean) => act("/skills/roles", { enabled }), [act]);
  const create = useCallback((input: SkillInput) => act("/skills/create", input), [act]);
  const update = useCallback((path: string, input: SkillInput) => act("/skills/update", { path, ...input }), [act]);
  const read = useCallback(
    (path: string) => post<{ name: string; description: string; body: string }>("/skills/read", { path }),
    [],
  );

  return { data, error, reload, setAuto, setRolesUseSkills, create, update, read };
}

/** Dev mode — the orchestrator's CLI and its Bob team in terminals in this page (mcp/term/). */
export type HackerCliId = "claude" | "codex" | "opencode";

export interface HackerCli {
  name: string;
  installed: boolean;
  install: string;
  auth: ("ica" | "login")[];
  agentKey: "claude-code" | "codex" | "opencode" | null;
  /** What the CLI offers with its own account, the first being the start. Empty for OpenCode, and for Codex when its models cache can't be read. */
  own?: OwnModel[];
  /** The effort levels a key's models generally take with this CLI. */
  icaEfforts?: string[];
}

export interface OwnModel {
  id: string;
  label: string;
  /** The reasoning-effort levels the model takes; none when it takes none. */
  efforts: string[];
  defaultEffort?: string;
}

export type HackerAuth =
  | { kind: "login"; model?: string; effort?: string }
  | { kind: "ica"; key: string; gateway: string; model?: string; effort?: string };

export interface HackerStatus {
  clis: Record<HackerCliId, HackerCli>;
  session: TermSession;
  /** Why dev mode can't run on this system (Windows, for now); absent where it can. */
  unsupported?: string;
}

export type HackerActResult = { ok: true } | { ok: false; error: string };

/** One dev-mode conversation — mcp/devsessions.mjs, as `orchestrator/sessions` lists it. */
export interface DevSession {
  id: string;
  kind: "dev";
  repo: string;
  /** The repo folder's name. */
  repoName: string;
  cli: HackerCliId;
  cliName: string;
  auth: { kind: "ica" | "login"; model: string | null; effort: string | null; gateway?: string };
  /** The id the CLI keeps the conversation under; null until known. */
  conversation: string | null;
  created: number;
  updated: number;
  /** A Claude Code conversation's first message, shortened; null for the others, and until found. */
  title: string | null;
  summary: { title: string; text: string; at: number } | null;
  /** The conversation can be reopened with `open`'s `resume`. */
  resumable: boolean;
}

/** A dev conversation the Context page asked to reopen, with the transition overlay held for it. */
export interface DevResumeRequest {
  rec: DevSession;
  /** The user confirmed turning off the open session first. */
  closeFirst: boolean;
  /** The overlay held since the click; 0 when none was started (reduced motion). */
  token: number;
}

/** A change a conversation led to. */
export interface SessionChange {
  id: string;
  status: BobChange["status"];
  task: string;
  repo: string;
  created: string;
}

export interface DevSessionList {
  /** Newest used first, every repo. */
  sessions: DevSession[];
  /** By conversation id — browser chats' (`s…`) and dev-mode ones (`d…`), any repo. */
  changesBySession: Record<string, SessionChange[]>;
}

export const listDevSessions = () => fetch(`${API}/sessions`).then((r) => parse<DevSessionList>(r));

/** The conversation's text for a model to summarise; `blocked` when Private mode held it back. */
export const devSessionExcerpt = (id: string) => post<{ id: string; text: string | null; blocked?: true }>("/sessions/excerpt", { id });

export const setDevSessionSummary = (id: string, title: string, text: string) =>
  post<{ session: DevSession }>("/sessions/summary", { id, title, text });

/** Forgets the conversation in this app; the CLI's own copy stays. */
export const deleteDevSession = (id: string) => post<DevSessionList>("/sessions/delete", { id });

/**
 * Dev mode: which CLIs are installed, whether a session is open, and
 * opening and closing it. The terminals themselves stream over the WebSocket
 * in lib/term.ts; this is the slow, request-shaped part.
 */
export function useHacker() {
  const [status, setStatus] = useState<HackerStatus | null>(null);
  const [busy, setBusy] = useState<"open" | "close" | "model" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await fetch(`${API}/hacker`).then((r) => parse<HackerStatus>(r));
      setStatus(next);
      return next;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  /** Resolves the outcome of the action with its error message on failure. */
  const act = useCallback(
    async (kind: "open" | "close" | "model", run: () => Promise<unknown>): Promise<HackerActResult> => {
      setBusy(kind);
      setError(null);
      let outcome: HackerActResult;
      try {
        await run();
        outcome = { ok: true };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        outcome = { ok: false, error: msg };
      } finally {
        try {
          await refresh();
        } finally {
          setBusy(null);
        }
      }
      return outcome;
    },
    [refresh],
  );

  // The page's terminal colours go along, so the programs start out matching the app.
  // `resume`: the id of a past dev-mode conversation to reopen instead of starting a new one.
  const open = useCallback(
    (cli: HackerCliId, auth: HackerAuth, resume?: string) =>
      act("open", () => post("/hacker/open", { cli, auth, appearance: termSocket.appearance ?? undefined, resume })),
    [act],
  );
  const close = useCallback(() => act("close", () => post("/hacker/close", {})), [act]);
  /**
   * Restarts the orchestrator's CLI on another model and/or effort (null: none), in
   * the same conversation. Resolves the session as it is then, or null when it failed.
   */
  const setModelEffort = useCallback(
    async (change: { model?: string; effort?: string | null }) => {
      let session = null as TermSession | null;
      await act("model", async () => {
        session = await post<TermSession>("/hacker/model", change);
      });
      return session;
    },
    [act],
  );

  return { status, busy, error, setError, open, close, setModelEffort, refresh };
}

export function useBob() {
  const [status, setStatus] = useState<BobStatus | null>(null);
  const [specs, setSpecs] = useState<ToolSpec[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setChecking(true);
    try {
      const [s, t] = await Promise.all([
        fetch(`${API}/status`, { signal }).then((r) => parse<BobStatus>(r)),
        fetchTools(signal),
      ]);
      setStatus(s);
      setSpecs(t);
      setError(null);
    } catch (e) {
      if (signal?.aborted) return;
      setStatus(null);
      setSpecs([]);
      setError(e instanceof Error ? e.message : String(e));
    }
    setChecking(false);
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    void refresh(ctl.signal);
    // Installing Bob Shell or exporting a key happens in another window, so
    // look again whenever the user comes back to this one.
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      ctl.abort();
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const setSecurity = useCallback(async (level: SecurityLevel) => {
    setStatus(await post<BobStatus>("/security", { level }));
  }, []);

  // Changes move on their own — every implement_change makes or advances one —
  // so they are fetched apart from the rest of the status.
  const reloadChanges = useCallback(async () => {
    const { changes } = await fetch(`${API}/changes`).then((r) => parse<{ changes: BobChange[] }>(r));
    setStatus((s) => (s ? { ...s, changes } : s));
  }, []);

  /** The user's own Apply and Discard. The orchestrator applies approved changes itself, through apply_change. */
  const decideChange = useCallback(async (id: string, decision: "apply" | "discard") => {
    const { changes } = await post<{ changes: BobChange[] }>(`/changes/${decision}`, { id });
    setStatus((s) => (s ? { ...s, changes } : s));
  }, []);

  /**
   * Switches every tool to another folder. The tool list follows, since the
   * change tools exist only where git does.
   */
  const selectRepo = useCallback(async (path: string) => {
    setStatus(await post<BobStatus>("/repos/select", { path }));
    setSpecs(await fetchTools());
  }, []);

  /** The OS's own folder dialog, opened by the server. Null when the user cancels. */
  const chooseRepo = useCallback(async () => {
    const { path } = await post<{ path: string | null }>("/repos/choose", {});
    if (path) await selectRepo(path);
    return path;
  }, [selectRepo]);

  return { status, specs, error, checking, refresh, setSecurity, reloadChanges, decideChange, selectRepo, chooseRepo };
}
