import { randomBytes } from "node:crypto";
import { extname } from "node:path";
import { isLocalRequest } from "./api.mjs";

/**
 * Signing in with GitHub or Google from the desktop app, in the user's own
 * browser. Inside the app's window the provider's page gets none of the
 * browser's sign-in help: no passkeys or Touch ID, no saved passwords, no
 * session already open, and Google refuses embedded windows outright. So the
 * page asks this server to wait, opens the provider in the default browser,
 * and the provider sends that browser back here as usual (the redirect URL,
 * http://localhost:<port>/, is the same as before).
 *
 * While a sign-in waits, a page load that carries Supabase's `code` (or its
 * `error`) is that browser coming back: it is sent on to a page saying to
 * return to the app, and the code goes to the window waiting on
 * /app-auth/wait, which trades it for a session. The trade needs the PKCE
 * verifier only that window holds, so a code arriving from anywhere else
 * signs nobody in.
 *
 *   POST /app-auth/start   -> { id }: a sign-in waits, for ten minutes at most
 *   GET  /app-auth/wait?id -> { code } | { error, description } | { cancelled } | { waiting } (after 50 s: ask again)
 *   POST /app-auth/cancel  -> {}
 *   GET  /app-auth/done    -> the page the browser is left on
 */

const TTL_MS = 10 * 60_000;
const POLL_MS = 50_000;

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
  return true;
}

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function donePage(res, ok, why) {
  const title = ok ? "You're signed in" : "Sign-in didn't finish";
  const line = ok ? "Go back to Orchestrator. You can close this tab." : `${escape(why || "The provider sent no reason.")} Go back to Orchestrator and try again.`;
  res.statusCode = 200;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'");
  res.setHeader("x-content-type-options", "nosniff");
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${title} · Orchestrator</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:Canvas;color:CanvasText}main{max-width:360px;padding:32px;text-align:center}h1{font-size:20px;margin:0 0 8px}p{margin:0;opacity:.75}.mark{width:44px;height:44px;border-radius:50%;margin:0 auto 16px;display:grid;place-items:center;font-size:22px;background:${ok ? "#2b57d122" : "#e5484d22"};color:${ok ? "#2b57d1" : "#e5484d"}}</style></head>
<body><main><div class="mark">${ok ? "✓" : "!"}</div><h1>${title}</h1><p>${line}</p></main></body></html>`);
  return true;
}

/** `onDone()`: the browser came back (the app brings its window forward). → { handle(req, res) → whether it was this one's }. */
export function createSignInHandoff({ onDone = () => {} } = {}) {
  let pending = null; // { id, expires, result, waiters: Set<() => void> }
  let lastOutcome = { ok: true, why: "" };

  const live = () => {
    if (pending && Date.now() > pending.expires) pending = null;
    return pending;
  };

  const settle = (result) => {
    const p = live();
    if (!p) return;
    p.result = result;
    for (const wake of [...p.waiters]) wake();
  };

  function wait(req, res, id) {
    const p = live();
    if (!p || p.id !== id) return json(res, 410, { error: "That sign-in is no longer waiting. Try again." });
    let timer = null;
    const answer = () => {
      clearTimeout(timer);
      p.waiters.delete(answer);
      if (res.writableEnded) return;
      if (!p.result) return json(res, 200, { waiting: true });
      if (pending === p) pending = null;
      json(res, 200, p.result);
    };
    if (p.result) {
      answer();
      return true;
    }
    timer = setTimeout(answer, POLL_MS);
    p.waiters.add(answer);
    res.on("close", () => {
      clearTimeout(timer);
      p.waiters.delete(answer);
    });
    return true;
  }

  function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (path.startsWith("/app-auth/")) {
      if (!isLocalRequest(req)) return json(res, 403, { error: "Only this machine can sign in here." });
      if (path === "/app-auth/done" && req.method === "GET") return donePage(res, lastOutcome.ok, lastOutcome.why);
      if (path === "/app-auth/wait" && req.method === "GET") return wait(req, res, url.searchParams.get("id"));
      if (path === "/app-auth/start" && req.method === "POST") {
        // A newer sign-in replaces one still waiting: only the newest PKCE verifier can trade its code.
        if (pending) settle({ cancelled: true });
        pending = { id: randomBytes(12).toString("hex"), expires: Date.now() + TTL_MS, result: null, waiters: new Set() };
        return json(res, 200, { id: pending.id });
      }
      if (path === "/app-auth/cancel" && req.method === "POST") {
        settle({ cancelled: true });
        pending = null;
        return json(res, 200, {});
      }
      return json(res, 404, { error: "No such route." });
    }

    // The browser coming back from the provider: a page load with Supabase's answer, while a sign-in waits.
    const code = url.searchParams.get("code");
    const error = url.searchParams.get("error_description") || url.searchParams.get("error");
    if (req.method !== "GET" || extname(path) || !(code || error) || !live() || pending.result || !isLocalRequest(req)) return false;
    if (code) {
      lastOutcome = { ok: true, why: "" };
      settle({ code });
    } else {
      lastOutcome = { ok: false, why: error.replace(/\+/g, " ") };
      settle({ error: url.searchParams.get("error") || "error", description: lastOutcome.why });
    }
    // On to a page without the code in its address, so the code isn't left in the browser's history.
    res.statusCode = 303;
    res.setHeader("location", "/app-auth/done");
    res.setHeader("cache-control", "no-store");
    res.end();
    onDone();
    return true;
  }

  return { handle };
}
