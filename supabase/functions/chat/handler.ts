import type { Env } from "../_shared/env.ts";
import { userOf } from "../_shared/auth.ts";
import { problem, serve } from "../_shared/http.ts";
import { open, sealContext } from "../_shared/crypto.ts";
import { store } from "../_shared/store.ts";
import { allowed, baseProblem, forward, isProvider } from "../_shared/upstream.ts";

/** Larger than any conversation the page sends; anything bigger is refused before it is read in full. */
const MAX_BODY = 10 * 1024 * 1024;

/**
 * Forwards one provider request with the user's saved key:
 *
 *   GET|POST ?provider=claude&path=/messages   body: the provider's own request
 *
 * The answer is the provider's, passed through with `x-upstream`.
 */
export function chatHandler(env: Env) {
  const db = store(env);

  return serve(env, async (req) => {
    if (req.method !== "GET" && req.method !== "POST") return problem(405, "Method not allowed.");
    const user = await userOf(req, env);
    if (!user) return problem(401, "Sign in to continue.");

    const params = new URL(req.url).searchParams;
    const provider = params.get("provider");
    const path = params.get("path") ?? "";
    if (!isProvider(provider)) return problem(400, "Unknown provider.");

    const row = await db.get(user.id, provider);
    if (!row) return problem(404, "There's no key saved for this provider. Connect it on the Dashboard.");
    if (!allowed(row.wire, req.method, path, false)) return problem(403, "The proxy doesn't forward that request.");
    // Checked again on every call: the allowlist may have narrowed since the key was saved.
    if (row.base_url) {
      const why = baseProblem(row.base_url, env.gatewayHosts);
      if (why) return problem(403, `${why} Connect this provider again.`);
    }

    let body: ArrayBuffer | null = null;
    if (req.method === "POST") {
      if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return problem(413, "That request is too large.");
      body = await req.arrayBuffer();
      if (body.byteLength > MAX_BODY) return problem(413, "That request is too large.");
    }

    let key: string;
    try {
      key = await open(env.sealKey!, row.key_ciphertext, sealContext(user.id, provider));
    } catch {
      return problem(500, "The saved key couldn't be read. Connect this provider again.");
    }
    return forward(
      { key, wire: row.wire, baseUrl: row.base_url, workspaceId: row.workspace_id },
      req.method,
      path,
      body,
      req.signal,
      env.fetch,
    );
  });
}
