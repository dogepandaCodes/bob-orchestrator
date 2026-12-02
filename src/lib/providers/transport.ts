import { callFunction, serverError } from "../supabase";
import type { Credential, Wire } from "./types";

/**
 * Every provider request goes through the app's server, which holds the
 * keys. The adapters still build each request in the provider's own format
 * and read the answer themselves; this only sends it with the path relative to
 * the provider's base URL (`/messages`, `/models?limit=100`), and the server
 * attaches the key and the base URL.
 *
 * A saved connection is named by its provider. A key not yet saved (`key`
 * set: being checked before it is stored) may only list models.
 *
 * The answer comes back as the provider sent it, marked `x-upstream`; the
 * server's own refusals (not signed in, no key saved) are thrown here.
 */
export async function send(
  cred: Credential,
  wire: Wire,
  path: string,
  init: { body?: unknown; signal?: AbortSignal } = {},
): Promise<Response> {
  const method = init.body === undefined ? "GET" : "POST";
  const body = init.body === undefined ? undefined : JSON.stringify(init.body);
  const res = cred.key
    ? await callFunction("keys", {
        method: "POST",
        body: JSON.stringify({
          action: "test",
          cred: { key: cred.key, wire: cred.wire ?? wire, baseUrl: cred.baseUrl, workspaceId: cred.workspaceId },
          method,
          path,
          body,
        }),
        signal: init.signal,
      })
    : await callFunction("chat", { method, query: { provider: cred.provider ?? "", path }, body, signal: init.signal });
  if (res.headers.has("x-upstream")) return res;
  throw await serverError(res);
}
