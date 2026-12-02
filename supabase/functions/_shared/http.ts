import type { Env } from "./env.ts";

/**
 * Our own errors are JSON `{ error }` and never carry `x-upstream`; a
 * provider's answer, passed through, always does. The page tells them apart
 * by that header.
 */
export function problem(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get("origin");
  const allow = !env.origins ? "*" : origin && env.origins.includes(origin) ? origin : null;
  return {
    ...(allow ? { "access-control-allow-origin": allow } : {}),
    "access-control-allow-headers": "authorization, apikey, content-type, x-client-info",
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    // The page reads these: which answers are the provider's, and when to retry.
    "access-control-expose-headers": "x-upstream, retry-after",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

/**
 * Answers preflights, refuses every request while the function is
 * misconfigured, turns a crash into a plain 500 (no detail: it could hold a
 * key), and adds CORS headers to whatever the handler returns.
 */
export function serve(env: Env, handle: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    const cors = corsHeaders(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    let res: Response;
    if (env.problem) {
      res = problem(503, env.problem);
    } else {
      try {
        res = await handle(req);
      } catch (e) {
        if (req.signal?.aborted) return new Response(null, { status: 499 });
        console.error("unhandled", e instanceof Error ? e.name : typeof e);
        res = problem(500, "Something went wrong on the server.");
      }
    }
    for (const [name, value] of Object.entries(cors)) res.headers.set(name, value);
    return res;
  };
}

/** Reads a JSON body, or null when it isn't JSON (or is larger than `limit` bytes). */
export async function readJson(req: Request, limit = 64 * 1024): Promise<unknown | null> {
  const text = await req.text();
  if (text.length > limit) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
