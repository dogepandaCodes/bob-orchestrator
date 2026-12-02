import type { Env } from "./env.ts";
import type { Provider, Wire } from "./upstream.ts";

/** A saved connection as the page may see it: never the key, only its last four characters. */
export interface KeyRow {
  provider: Provider;
  wire: Wire;
  base_url: string | null;
  via: "ica" | null;
  workspace_id: string | null;
  key_hint: string;
  updated_at: string;
}

export interface SealedRow extends KeyRow {
  key_ciphertext: string;
}

const PUBLIC = "provider,wire,base_url,via,workspace_id,key_hint,updated_at";

/**
 * The credentials table, through the Data API with the secret key. The
 * browser's own roles have no access to the table at all; these functions are
 * its only way in, and every query here is scoped to one user.
 */
export function store(env: Env) {
  const table = `${env.supabaseUrl}/rest/v1/credentials`;
  // The new secret keys go on `apikey` only; a legacy service-role JWT also as the bearer.
  const headers: Record<string, string> = { apikey: env.secretKey, "content-type": "application/json" };
  if (!env.secretKey.startsWith("sb_")) headers.authorization = `Bearer ${env.secretKey}`;

  const call = async (url: string, init: RequestInit = {}) => {
    const res = await env.fetch(url, { ...init, headers: { ...headers, ...(init.headers as Record<string, string>) } });
    if (!res.ok) {
      // PostgREST's message names columns and constraints, never values; still, keep it out of the response.
      console.error("credentials table", res.status, (await res.text().catch(() => "")).slice(0, 300));
      throw new Error("credentials table refused the request");
    }
    return res;
  };
  const eq = (v: string) => `eq.${encodeURIComponent(v)}`;

  return {
    async list(userId: string): Promise<KeyRow[]> {
      const res = await call(`${table}?select=${PUBLIC}&user_id=${eq(userId)}&order=provider.asc`);
      return (await res.json()) as KeyRow[];
    },

    async get(userId: string, provider: Provider): Promise<SealedRow | null> {
      const res = await call(`${table}?select=${PUBLIC},key_ciphertext&user_id=${eq(userId)}&provider=${eq(provider)}`);
      const rows = (await res.json()) as SealedRow[];
      return rows[0] ?? null;
    },

    async put(userId: string, rows: SealedRow[]): Promise<void> {
      await call(`${table}?on_conflict=user_id,provider`, {
        method: "POST",
        headers: { prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(rows.map((r) => ({ ...r, user_id: userId }))),
      });
    },

    async remove(userId: string, provider: Provider): Promise<void> {
      await call(`${table}?user_id=${eq(userId)}&provider=${eq(provider)}`, {
        method: "DELETE",
        headers: { prefer: "return=minimal" },
      });
    },
  };
}
