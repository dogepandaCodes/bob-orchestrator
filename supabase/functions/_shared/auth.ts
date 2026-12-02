import type { Env } from "./env.ts";

/**
 * Who is calling, from the user's access token, checked by asking Supabase
 * Auth. That works with both legacy and asymmetric JWT signing keys, and
 * refuses a session that was signed out even if its token hasn't expired.
 *
 * Answers are kept for 30 seconds: a Gemini model listing fans out into
 * dozens of calls, each of which would otherwise ask again. A signed-out
 * session therefore keeps working for at most that long.
 */
const TTL_MS = 30_000;
const MAX_CACHED = 500;
const seen = new Map<string, { id: string; until: number }>();

export async function userOf(req: Request, env: Env): Promise<{ id: string } | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "");
  if (!m) return null;
  const token = m[1];
  const now = Date.now();
  const hit = seen.get(token);
  if (hit && hit.until > now) return { id: hit.id };

  const res = await env.fetch(`${env.supabaseUrl}/auth/v1/user`, {
    headers: { apikey: env.publicKey, authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    await res.body?.cancel();
    seen.delete(token);
    return null;
  }
  const user = (await res.json().catch(() => null)) as { id?: unknown } | null;
  if (typeof user?.id !== "string" || !user.id) return null;

  if (seen.size >= MAX_CACHED) {
    for (const [k, v] of seen) if (v.until <= now) seen.delete(k);
    if (seen.size >= MAX_CACHED) seen.clear();
  }
  seen.set(token, { id: user.id, until: now + TTL_MS });
  return { id: user.id };
}
