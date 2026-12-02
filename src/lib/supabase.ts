import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * The app's account server: Supabase Auth for sign-in, and two Edge Functions
 * (supabase/functions) that hold the provider keys. `keys` saves and lists
 * them, never returning a key; `chat` forwards each provider request with the
 * saved key attached. Without VITE_SUPABASE_URL and a publishable key in
 * .env.local, `supabase` is null and sign-in is off.
 */
const url = (import.meta.env.VITE_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
const key = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY || "").trim();

export const supabaseUrl = url;
export const publishableKey = key;

export const supabase: SupabaseClient | null =
  url && key
    ? createClient(url, key, {
        auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      })
    : null;

/** A refusal from the app's own server, as opposed to a provider's answer passed through it. */
export class ServerError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ServerError";
    this.status = status;
  }
}

let refused: (() => void) | null = null;
/** Called when the server turns the session away, so the page can find out whether it has ended. */
export function onSessionRefused(fn: () => void): void {
  refused = fn;
}

const isAbort = (e: unknown) => e instanceof Error && e.name === "AbortError";

/** Calls one of the app's functions as the signed-in user. */
export async function callFunction(
  name: "keys" | "chat",
  init: { method?: "GET" | "POST" | "DELETE"; query?: Record<string, string>; body?: string; signal?: AbortSignal } = {},
): Promise<Response> {
  if (!supabase) throw new ServerError("Sign-in isn't set up for this app yet.", 0);
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ServerError("Sign in to continue.", 401);

  const qs = init.query ? `?${new URLSearchParams(init.query)}` : "";
  let res: Response;
  try {
    res = await fetch(`${url}/functions/v1/${name}${qs}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${token}`,
        apikey: key,
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: init.body,
      signal: init.signal,
    });
  } catch (e) {
    if (isAbort(e)) throw e;
    throw new ServerError(
      `Couldn't reach the app's server. Check your connection. (${e instanceof Error ? e.message : String(e)})`,
      0,
    );
  }
  if (res.status === 401 && !res.headers.has("x-upstream")) refused?.();
  return res;
}

/** The server's refusal as an error, from its `{ error }` body (or the platform's `{ message }`). */
export async function serverError(res: Response): Promise<ServerError> {
  let message = `The app's server answered ${res.status}.`;
  try {
    const j = await res.json();
    const said = j?.error ?? j?.message ?? j?.msg;
    if (typeof said === "string" && said) message = said;
  } catch {
    // not JSON: keep the status
  }
  return new ServerError(message, res.status);
}
