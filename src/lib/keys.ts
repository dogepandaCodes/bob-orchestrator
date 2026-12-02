import type { ProviderId } from "./themes";
import type { Credential, Wire } from "./providers";
import { ICA_SERVERS } from "./ica";
import { callFunction, serverError } from "./supabase";

/**
 * The signed-in user's provider connections. The keys themselves are kept by
 * the app's server, sealed, and never come back: what the page holds per
 * provider is the request format, the gateway, the workspace and the key's
 * last four characters. Saving a key is the only time it leaves the page.
 */
export type KeyMap = Partial<Record<ProviderId, Credential>>;

interface Row {
  provider: ProviderId;
  wire: Wire;
  base_url: string | null;
  via: "ica" | null;
  workspace_id: string | null;
  key_hint: string;
  updated_at: string;
}

let last: KeyMap = {};

/** The connections as last loaded, for code outside the App's state (dev mode's launcher). */
export const cachedKeys = (): KeyMap => last;

/** Forgets the loaded connections, at sign-out. */
export function forgetKeys(): void {
  last = {};
}

function toMap(rows: Row[]): KeyMap {
  const out: KeyMap = {};
  for (const r of rows) {
    out[r.provider] = {
      provider: r.provider,
      hint: r.key_hint,
      wire: r.wire,
      ...(r.base_url ? { baseUrl: r.base_url } : {}),
      ...(r.via ? { via: r.via } : {}),
      ...(r.workspace_id ? { workspaceId: r.workspace_id } : {}),
      updated: r.updated_at,
    };
  }
  last = out;
  return out;
}

async function call(init: Parameters<typeof callFunction>[1]): Promise<KeyMap> {
  const res = await callFunction("keys", init);
  if (!res.ok) throw await serverError(res);
  const j = (await res.json()) as { keys?: Row[] };
  return toMap(j.keys ?? []);
}

export function fetchKeys(): Promise<KeyMap> {
  return call({});
}

/** Saves one key for each provider named (ICA serves several with one key); answers with every connection. */
export function saveKey(providers: ProviderId[], cred: Credential): Promise<KeyMap> {
  const { key, wire, baseUrl, workspaceId, via } = cred;
  return call({ method: "POST", body: JSON.stringify({ action: "save", providers, cred: { key, wire, baseUrl, workspaceId, via } }) });
}

export function deleteKey(provider: ProviderId): Promise<KeyMap> {
  return call({ method: "DELETE", query: { provider } });
}

/* ----------------------------------------------- keys from before sign-in */

const LOCAL_KEY = "orchestrator.keys.v1";

/**
 * Keys this browser kept itself before keys moved to the account, ready to
 * save there: each gateway path the old dev-server forwarder used is turned
 * back into the gateway's URL.
 */
export function localKeys(): KeyMap {
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "null");
    if (!parsed || typeof parsed !== "object") return {};
    const out: KeyMap = {};
    for (const [id, value] of Object.entries(parsed)) {
      const cred: Credential | null =
        typeof value === "string"
          ? { key: value }
          : value && typeof value === "object" && typeof (value as Credential).key === "string"
            ? { ...(value as Credential) }
            : null;
      if (!cred?.key) continue;
      if (cred.baseUrl === "/ica/v1/chat-models") cred.baseUrl = `${ICA_SERVERS[0].url}/chat-models`;
      const m = cred.baseUrl?.match(/^\/ica-gw\/([^/]+)(\/.*)?$/);
      if (m) {
        try {
          cred.baseUrl = `${decodeURIComponent(m[1]).replace(/\/+$/, "")}${m[2] ?? "/chat-models"}`;
        } catch {
          continue;
        }
      }
      out[id as ProviderId] = cred;
    }
    return out;
  } catch {
    return {};
  }
}

export function dropLocalKeys(): void {
  try {
    localStorage.removeItem(LOCAL_KEY);
  } catch {
    // blocked storage: nothing was readable either
  }
}

/* ---------------------------------------------------------------- display */

/** A key in hand (dev mode's agent keys): its first six and last four characters. */
export function maskKey(key: string): string {
  if (key.length <= 10) return "•".repeat(Math.max(key.length, 4));
  return `${key.slice(0, 6)}${"•".repeat(12)}${key.slice(-4)}`;
}

/** A saved key, of which the page only knows the last four characters. */
export function maskHint(hint?: string): string {
  return `${"•".repeat(12)}${hint ?? ""}`;
}
