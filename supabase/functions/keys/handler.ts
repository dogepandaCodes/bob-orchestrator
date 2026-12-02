import type { Env } from "../_shared/env.ts";
import { userOf } from "../_shared/auth.ts";
import { json, problem, readJson, serve } from "../_shared/http.ts";
import { seal, sealContext } from "../_shared/crypto.ts";
import { store, type SealedRow } from "../_shared/store.ts";
import { allowed, forward, isProvider, parseCandidate, PROVIDERS, type Provider } from "../_shared/upstream.ts";

/**
 * A user's saved connections. Keys go in and never come out:
 *
 *   GET                       → { keys }: provider, format, base URL, workspace, last four characters
 *   POST { action: "test" }   → one listing request with a key not yet saved, the provider's answer passed through
 *   POST { action: "save" }   → seals the key for each provider named, then { keys }
 *   DELETE ?provider=…        → forgets that provider's key, then { keys }
 */
export function keysHandler(env: Env) {
  const db = store(env);

  return serve(env, async (req) => {
    const user = await userOf(req, env);
    if (!user) return problem(401, "Sign in to continue.");

    if (req.method === "GET") return json({ keys: await db.list(user.id) });

    if (req.method === "DELETE") {
      const provider = new URL(req.url).searchParams.get("provider");
      if (!isProvider(provider)) return problem(400, "Unknown provider.");
      await db.remove(user.id, provider);
      return json({ keys: await db.list(user.id) });
    }

    if (req.method !== "POST") return problem(405, "Method not allowed.");
    const body = (await readJson(req)) as Record<string, unknown> | null;
    if (!body) return problem(400, "Expected a JSON body.");

    if (body.action === "test") {
      const parsed = parseCandidate(body.cred, null, env.gatewayHosts);
      if ("error" in parsed) return problem(400, parsed.error);
      const method = body.method === "POST" ? "POST" : "GET";
      const path = typeof body.path === "string" ? body.path : "";
      if (!allowed(parsed.ok.wire, method, path, true)) {
        return problem(403, "A key that isn't saved can only be used to list models.");
      }
      const payload = typeof body.body === "string" ? body.body : null;
      return forward(parsed.ok, method, path, payload, req.signal, env.fetch);
    }

    if (body.action === "save") {
      const providers = Array.isArray(body.providers) ? [...new Set(body.providers)] : [];
      if (providers.length === 0 || !providers.every(isProvider)) return problem(400, "Name the providers to save the key for.");
      const sealKey = env.sealKey!;
      const rows: SealedRow[] = [];
      for (const provider of providers as Provider[]) {
        const parsed = parseCandidate(body.cred, provider, env.gatewayHosts);
        if ("error" in parsed) return problem(400, parsed.error);
        const c = parsed.ok;
        rows.push({
          provider,
          wire: c.wire,
          base_url: c.baseUrl,
          via: c.via,
          workspace_id: c.workspaceId,
          key_hint: c.key.slice(-4),
          key_ciphertext: await seal(sealKey, c.key, sealContext(user.id, provider)),
          updated_at: new Date().toISOString(),
        });
      }
      await db.put(user.id, rows);
      return json({ keys: await db.list(user.id) });
    }

    return problem(400, `Unknown action. Expected one of: test, save (providers: ${PROVIDERS.join(", ")}).`);
  });
}
