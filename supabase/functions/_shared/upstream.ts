import { problem } from "./http.ts";

/**
 * Calling a provider on a user's behalf. The page builds each request in the
 * provider's own format and reads the answer itself; the proxy only attaches
 * the key and the base URL, checks the request is one it forwards, and
 * passes the answer back unchanged, streams included.
 */

export type Provider = "claude" | "chatgpt" | "gemini";
export type Wire = "anthropic" | "openai" | "gemini";

export const PROVIDERS: Provider[] = ["claude", "chatgpt", "gemini"];
const WIRES: Wire[] = ["anthropic", "openai", "gemini"];
export const NATIVE: Record<Provider, Wire> = { claude: "anthropic", chatgpt: "openai", gemini: "gemini" };

export const isProvider = (v: unknown): v is Provider => PROVIDERS.includes(v as Provider);

/** Each wire's own endpoint, used when a connection names no base URL. */
const BASE: Record<Wire, string> = {
  anthropic: "https://api.anthropic.com/v1",
  openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
};

/**
 * The only requests forwarded, relative to the base URL. `test` marks what a
 * key not yet saved may be used for: listing models and Gemini's free
 * countTokens probe, never a generation.
 */
const RULES: Record<Wire, { method: string; path: RegExp; test?: true }[]> = {
  anthropic: [
    { method: "GET", path: /^\/models$/, test: true },
    { method: "POST", path: /^\/messages$/ },
  ],
  openai: [
    { method: "GET", path: /^\/models$/, test: true },
    { method: "POST", path: /^\/chat\/completions$/ },
  ],
  gemini: [
    { method: "GET", path: /^\/models$/, test: true },
    { method: "POST", path: /^\/models\/[A-Za-z0-9][A-Za-z0-9._-]*:countTokens$/, test: true },
    { method: "POST", path: /^\/models\/[A-Za-z0-9][A-Za-z0-9._-]*:streamGenerateContent$/ },
  ],
};
const QUERY = /^(\?[A-Za-z0-9_.~=&-]*)?$/;

export function allowed(wire: Wire, method: string, path: string, testing: boolean): boolean {
  const q = path.indexOf("?");
  const pathname = q < 0 ? path : path.slice(0, q);
  if (!QUERY.test(q < 0 ? "" : path.slice(q))) return false;
  return RULES[wire].some((r) => r.method === method && r.path.test(pathname) && (!testing || r.test));
}

/**
 * Why a base URL can't be used, or null. Only https hosts on the allowlist
 * (GATEWAY_HOSTS, default ibm.com: the ICA gateways): the proxy holds keys
 * and runs inside Supabase's network, so it must never be pointed at an
 * address of the user's choosing.
 */
export function baseProblem(url: string, hosts: string[]): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "The base URL isn't a valid URL.";
  }
  if (u.protocol !== "https:") return "The base URL must use https://.";
  if (u.username || u.password || u.search || u.hash || u.port) {
    return "The base URL must be a plain https address: no credentials, port, query or fragment.";
  }
  const host = u.hostname.toLowerCase();
  if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
    return `Only gateways under ${hosts.join(", ")} can be saved.`;
  }
  return null;
}

/** What the proxy needs to call a provider. */
export interface Upstream {
  key: string;
  wire: Wire;
  baseUrl: string | null;
  workspaceId: string | null;
}

/** A connection as the page describes it when saving or testing a key. */
export interface Candidate extends Upstream {
  via: "ica" | null;
}

/**
 * Checks what the page sent. `provider` is null when testing, where only the
 * wire matters; when saving, a connection without a base URL must use its
 * provider's own wire.
 */
export function parseCandidate(
  input: unknown,
  provider: Provider | null,
  hosts: string[],
): { ok: Candidate } | { error: string } {
  const c = (input ?? {}) as Record<string, unknown>;
  const key = typeof c.key === "string" ? c.key.trim() : "";
  if (key.length < 8 || key.length > 1000 || !/^[\x21-\x7e]+$/.test(key)) {
    return { error: "That doesn't look like an API key." };
  }
  const wire = c.wire === undefined || c.wire === null ? (provider ? NATIVE[provider] : null) : c.wire;
  if (!WIRES.includes(wire as Wire)) return { error: "Unknown request format." };

  let baseUrl: string | null = null;
  if (c.baseUrl !== undefined && c.baseUrl !== null && c.baseUrl !== "") {
    if (typeof c.baseUrl !== "string") return { error: "The base URL isn't a valid URL." };
    const why = baseProblem(c.baseUrl.trim(), hosts);
    if (why) return { error: why };
    baseUrl = c.baseUrl.trim().replace(/\/+$/, "");
  }
  if (!baseUrl && provider && wire !== NATIVE[provider]) {
    return { error: "A connection without a base URL must use the provider's own format." };
  }

  let workspaceId: string | null = null;
  if (typeof c.workspaceId === "string" && c.workspaceId.trim()) {
    if (wire !== "anthropic" || !/^[A-Za-z0-9_-]{1,128}$/.test(c.workspaceId.trim())) {
      return { error: "That workspace ID isn't valid." };
    }
    workspaceId = c.workspaceId.trim();
  }

  const via = c.via === "ica" ? "ica" : null;
  if (via && !baseUrl) return { error: "An ICA connection needs its gateway URL." };
  return { ok: { key, wire: wire as Wire, baseUrl, workspaceId, via } };
}

function headersFor(u: Upstream): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (u.wire === "anthropic") {
    h["x-api-key"] = u.key;
    h["anthropic-version"] = "2023-06-01";
    // An organization-scoped key has to name the workspace it runs in.
    if (u.workspaceId) h["anthropic-workspace-id"] = u.workspaceId;
  } else if (u.wire === "openai") {
    h.authorization = `Bearer ${u.key}`;
  } else {
    h["x-goog-api-key"] = u.key;
  }
  return h;
}

/** Response headers worth passing on: the body's type and the provider's rate-limit advice. */
const PASSED = /^(content-type|retry-after|x-ratelimit-.*|anthropic-ratelimit-.*)$/;

/**
 * Sends one request to the provider and returns its answer as the page's
 * response, body streamed through, marked with `x-upstream`. A redirect is
 * reported, never followed. `signal` is the page's request: when the page
 * stops (the chat's Stop button), the provider's stream is cancelled too.
 */
export async function forward(
  u: Upstream,
  method: string,
  path: string,
  body: ArrayBuffer | string | null,
  signal: AbortSignal | undefined,
  fetchFn: typeof fetch,
): Promise<Response> {
  const base = (u.baseUrl ?? BASE[u.wire]).replace(/\/+$/, "");
  const host = new URL(base).host;
  let res: Response;
  try {
    res = await fetchFn(base + path, {
      method,
      headers: headersFor(u),
      body: method === "GET" ? undefined : body,
      signal,
      redirect: "manual",
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    return problem(502, `Couldn't reach ${host}.`);
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    return problem(502, `${host} answered with a redirect, which the proxy doesn't follow.`);
  }

  const headers = new Headers({ "cache-control": "no-store", "x-upstream": String(res.status) });
  res.headers.forEach((value, name) => {
    if (PASSED.test(name.toLowerCase())) headers.set(name, value);
  });
  const empty = res.status === 204 || res.status === 205;
  return new Response(empty ? null : res.body, { status: res.status, headers });
}
