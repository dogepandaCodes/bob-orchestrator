import { ICA_SERVERS, normalizeGateway } from "./ica";
import type { KeyMap } from "./keys";

/**
 * ICA Coding Agents keys (ICA → Coding Agents), for dev mode's orchestrator
 * CLI. One per tool: ICA issues a key per agent and keeps one active per tool.
 * Unlike the chat's provider keys, which the account keeps, they live in this
 * browser's localStorage: they only ever go to this machine's terminal host. The page
 * sends one to the terminal host when dev mode opens, which hands it to the
 * CLI as an environment variable and never writes it to disk.
 */
export type AgentKeyId = "claude-code" | "codex" | "opencode";

export interface AgentKeys {
  gateway: string;
  keys: Partial<Record<AgentKeyId, string>>;
  /**
   * What the launcher started last time. `model` is the ICA model per CLI; `loginModel` the
   * model with the CLI's own account; `effort` the effort per sign-in and CLI. The toolbar's
   * switches update these three; the launcher keeps them as stored.
   */
  last?: {
    cli: string;
    auth: "ica" | "login";
    model?: Record<string, string>;
    loginModel?: Record<string, string>;
    effort?: Record<string, Record<string, string>>;
  };
}

const STORAGE_KEY = "orchestrator.agentKeys.v1";

/** The ICA server the user already connects through, else Global. */
function defaultGateway(keys: KeyMap): string {
  for (const cred of Object.values(keys)) {
    if (cred?.via === "ica" && cred.baseUrl) return normalizeGateway(cred.baseUrl);
  }
  return ICA_SERVERS[0].url;
}

export function loadAgentKeys(keys: KeyMap): AgentKeys {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (parsed && typeof parsed === "object" && typeof parsed.gateway === "string") {
      return { gateway: parsed.gateway, keys: parsed.keys ?? {}, last: parsed.last };
    }
  } catch {
    // fall through
  }
  return { gateway: defaultGateway(keys), keys: {} };
}

/** The model and effort a CLI is on after a pick in dev mode's toolbar, used again next time. */
export function rememberChoice(cli: string, kind: "ica" | "login", choice: { model?: string; effort?: string | null }): void {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object" || !parsed.last) return;
    const last = { ...parsed.last };
    if (choice.model) {
      const field = kind === "ica" ? "model" : "loginModel";
      last[field] = { ...last[field], [cli]: choice.model };
    }
    last.effort = { ...last.effort, [kind]: { ...last.effort?.[kind], [cli]: choice.effort ?? "" } };
    parsed.last = last;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // private windows: the choice lasts this session only
  }
}

export function saveAgentKeys(value: AgentKeys): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // private windows: the keys work for this session only
  }
}
