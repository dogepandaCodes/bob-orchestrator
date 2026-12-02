import { sealKeyFrom } from "./crypto.ts";

/**
 * What the functions need from their environment, read once per worker. The
 * handlers take it as an argument, so tests can run them without Deno.
 */
export interface Env {
  /** The project's API URL, e.g. https://abcd.supabase.co. */
  supabaseUrl: string;
  /** Sent as `apikey` when checking a user's token with Supabase Auth. */
  publicKey: string;
  /** Bypasses row-level security: only these functions read the credentials table. */
  secretKey: string;
  /** Seals and opens stored API keys; null when CREDENTIALS_KEY is missing or malformed. */
  sealKey: CryptoKey | null;
  /** Origins the browser may call from; null allows any (every call needs a user's token anyway). */
  origins: string[] | null;
  /** Hosts a saved base URL may point at, each with its subdomains. */
  gatewayHosts: string[];
  /** Why the functions can't serve, said on every request until it is fixed. */
  problem: string | null;
  fetch: typeof fetch;
}

type DenoLike = { env: { get(name: string): string | undefined } };

/** The first value of a JSON dictionary of keys, as Supabase injects SUPABASE_SECRET_KEYS and SUPABASE_PUBLISHABLE_KEYS. */
function firstKey(json: string): string {
  try {
    const value = Object.values(JSON.parse(json) as Record<string, unknown>)[0];
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

const list = (raw: string) =>
  raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export async function readEnv(): Promise<Env> {
  const deno = (globalThis as unknown as { Deno: DenoLike }).Deno;
  const get = (name: string) => deno.env.get(name) ?? "";

  const supabaseUrl = get("SUPABASE_URL").replace(/\/+$/, "");
  // The new keys when the project has them, else the legacy JWT keys.
  const secretKey = firstKey(get("SUPABASE_SECRET_KEYS")) || get("SUPABASE_SERVICE_ROLE_KEY");
  const publicKey = firstKey(get("SUPABASE_PUBLISHABLE_KEYS")) || get("SUPABASE_ANON_KEY");

  let sealKey: CryptoKey | null = null;
  let problem: string | null = null;
  try {
    sealKey = await sealKeyFrom(get("CREDENTIALS_KEY"));
  } catch (e) {
    problem = (e as Error).message;
  }
  if (!supabaseUrl || !secretKey || !publicKey) problem = "The function is missing its Supabase URL or keys.";

  const origins = list(get("ALLOWED_ORIGINS"));
  const hosts = list(get("GATEWAY_HOSTS").toLowerCase());
  return {
    supabaseUrl,
    publicKey,
    secretKey,
    sealKey,
    origins: origins.length ? origins : null,
    gatewayHosts: hosts.length ? hosts : ["ibm.com"],
    problem,
    fetch: globalThis.fetch.bind(globalThis),
  };
}
