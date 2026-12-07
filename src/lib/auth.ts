import { useEffect, useState } from "react";
import type { AuthError, User } from "@supabase/supabase-js";
import { onSessionRefused, publishableKey, supabase, supabaseUrl } from "./supabase";

/**
 * Who is signed in, for the whole page. Sign-in is an emailed code, or GitHub
 * or Google when the Supabase project has turned them on. Supabase keeps the
 * session in this browser and refreshes it.
 *
 * A session ended elsewhere (signed out on another device, a time limit set on
 * the project) only shows here once the server turns it away: at the next
 * call to the app's server, or when the page asks Supabase, which it does on
 * returning to the tab and every five minutes. Without that, a refused refresh
 * leaves the session standing until its access token expires, up to an hour.
 */
export type AuthStatus = "unconfigured" | "loading" | "signedOut" | "signedIn";

export interface AuthUser {
  id: string;
  email: string | null;
  name: string | null;
}

export interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  /** The session ended without the user signing out here: expired, revoked, or signed out elsewhere. */
  lost: boolean;
  /** Sign-in providers the project has turned on, besides email. */
  providers: { github: boolean; google: boolean };
  /** Why the last OAuth sign-in failed, as the provider sent the page back. */
  error: string | null;
}

let state: AuthState = {
  status: supabase ? "loading" : "unconfigured",
  user: null,
  lost: false,
  providers: { github: false, google: false },
  error: null,
};
const listeners = new Set<(s: AuthState) => void>();
let signingOut = false;
const CHECK_EVERY_MS = 5 * 60_000;
const CHECK_GAP_MS = 15_000;

function set(patch: Partial<AuthState>) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn(state);
}

function toUser(u: User): AuthUser {
  const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
  const name = [meta.full_name, meta.name, meta.user_name].find((v) => typeof v === "string" && v) as string | undefined;
  return { id: u.id, email: u.email ?? null, name: name ?? null };
}

/** Asks Supabase whether the session still stands after the server refused it; ends it here if not. */
async function checkSession() {
  if (!supabase || state.status !== "signedIn") return;
  const { error } = await supabase.auth.getUser();
  if (error && (error.status === 401 || error.status === 403)) await supabase.auth.signOut({ scope: "local" });
}

if (supabase) {
  // A refused OAuth sign-in comes back with the reason in the address; show it and tidy the address.
  const params = new URLSearchParams(`${location.search.slice(1)}&${location.hash.slice(1)}`);
  const refusedWhy = params.get("error_description");
  if (refusedWhy) {
    // An emailed link works once, only the newest one, and only in the browser that asked for it.
    state.error =
      params.get("error_code") === "otp_expired"
        ? "That sign-in link was already used or replaced by a newer one. A link works once, in the browser where you asked for it: send a new one and open it here."
        : refusedWhy.replace(/\+/g, " ");
    history.replaceState(null, "", location.pathname);
  }

  supabase.auth.onAuthStateChange((_event, session) => {
    if (session?.user) {
      // Token refreshes arrive here too; only a change of user is news.
      if (state.status !== "signedIn" || state.user?.id !== session.user.id) {
        set({ status: "signedIn", user: toUser(session.user), lost: false, error: null });
      }
    } else if (state.status !== "signedOut") {
      set({ status: "signedOut", user: null, lost: state.status === "signedIn" && !signingOut });
      signingOut = false;
    }
  });
  onSessionRefused(() => void checkSession());

  let lastCheck = 0;
  const checkSoon = () => {
    if (Date.now() - lastCheck < CHECK_GAP_MS) return;
    lastCheck = Date.now();
    void checkSession();
  };
  window.addEventListener("focus", checkSoon);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkSoon();
  });
  window.setInterval(checkSoon, CHECK_EVERY_MS);

  fetch(`${supabaseUrl}/auth/v1/settings`, { headers: { apikey: publishableKey } })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (j?.external) set({ providers: { github: Boolean(j.external.github), google: Boolean(j.external.google) } });
    })
    .catch(() => {
      // Offline: email still works.
    });
}

/**
 * The project's email sender refused the address: Supabase says "Error sending confirmation email"
 * (a new account) or "... magic link email". A test sender such as Resend's onboarding@resend.dev
 * reaches only its own account's address, so every new address fails until a domain is verified.
 */
export const EMAIL_UNSENT = "Orchestrator couldn't email a code to this address: its email sender doesn't reach new addresses yet.";

/** Supabase's wording, made into something a person can act on. */
function friendly(error: AuthError): string {
  const m = error.message;
  if (/token has expired or is invalid|otp.*(expired|invalid)/i.test(m)) {
    return "That code is wrong or has expired. Check it, or send a new one.";
  }
  if (/email address not authorized/i.test(m)) {
    return "This app can only email its own team members until it has an email sender set up (see supabase/README.md).";
  }
  if (/error sending .*email/i.test(m)) return EMAIL_UNSENT;
  if (/signups? not allowed/i.test(m)) return "New sign-ups are turned off for this app.";
  if (/invalid.*email|unable to validate email/i.test(m)) return "That email address doesn't look right.";
  if (error.status === 429 && !/after \d+ seconds/i.test(m)) return "Too many attempts. Wait a minute, then try again.";
  return m;
}

export async function sendCode(email: string): Promise<void> {
  if (!supabase) throw new Error("Sign-in isn't set up for this app yet.");
  // The email's link (when its template has one) comes back to this page, if the project allows the address.
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: { shouldCreateUser: true, emailRedirectTo: `${location.origin}${location.pathname}` },
  });
  if (error) throw new Error(friendly(error));
}

export async function verifyCode(email: string, code: string): Promise<void> {
  if (!supabase) throw new Error("Sign-in isn't set up for this app yet.");
  const { error } = await supabase.auth.verifyOtp({ email, token: code, type: "email" });
  if (error) throw new Error(friendly(error));
}

/**
 * The desktop app (desktop/main.mjs), whose window is Electron's. There the
 * provider's page would get none of a browser's sign-in help (passkeys, Touch
 * ID, saved passwords, a session already open), so it opens in the user's own
 * browser instead.
 */
export const inDesktopApp = typeof navigator !== "undefined" && /\bElectron\//.test(navigator.userAgent);

let browserSignIn: { ctl: AbortController; url: string } | null = null;

/** Opens the waiting provider page in the browser again (the tab was closed, or went behind). */
export function reopenBrowserSignIn(): void {
  if (browserSignIn) window.open(browserSignIn.url, "_blank");
}

/** Stops waiting for the browser. */
export function cancelBrowserSignIn(): void {
  if (!browserSignIn) return;
  browserSignIn.ctl.abort();
  browserSignIn = null;
  void fetch("/app-auth/cancel", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => {});
}

/**
 * Sign-in in the user's browser, for the desktop app: the app's server waits
 * for the provider to send the browser back to it (mcp/web/signin.mjs) and
 * hands the code to this page, which trades it for a session with the PKCE
 * verifier only it holds. Resolves once signed in, or when cancelled.
 */
async function signInInBrowser(provider: "github" | "google"): Promise<void> {
  const sb = supabase!;
  cancelBrowserSignIn();
  const started = await fetch("/app-auth/start", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).catch(() => null);
  if (!started?.ok) throw new Error("This copy of the app can't sign in through your browser. Use the emailed code instead.");
  const { id } = (await started.json()) as { id: string };
  const { data, error } = await sb.auth.signInWithOAuth({
    provider,
    options: { redirectTo: `${location.origin}${location.pathname}`, skipBrowserRedirect: true },
  });
  if (error) throw new Error(friendly(error));
  const ctl = new AbortController();
  browserSignIn = { ctl, url: data.url };
  window.open(data.url, "_blank");
  try {
    for (;;) {
      let res: Response;
      try {
        res = await fetch(`/app-auth/wait?id=${encodeURIComponent(id)}`, { signal: ctl.signal, cache: "no-store" });
      } catch (e) {
        if (ctl.signal.aborted) return;
        throw new Error(`Lost touch with the app's server while waiting: ${e instanceof Error ? e.message : String(e)}`);
      }
      const answer = (await res.json().catch(() => null)) as { code?: string; error?: string; description?: string; cancelled?: boolean; waiting?: boolean } | null;
      if (!res.ok) throw new Error(answer?.error ?? `The app's server answered ${res.status}.`);
      if (!answer || answer.cancelled) return;
      if (answer.waiting) continue;
      if (answer.code) {
        const { error: exchange } = await sb.auth.exchangeCodeForSession(answer.code);
        if (exchange) {
          // No flow state: the code expired or was used. A verifier mismatch: a newer sign-in began meanwhile.
          throw new Error(
            /code verifier|code challenge/i.test(exchange.message)
              ? "That sign-in was started again in the meantime. Use the newest browser tab, or try once more."
              : /flow state/i.test(exchange.message)
                ? "That sign-in expired or was already used. Try once more."
                : friendly(exchange),
          );
        }
        return;
      }
      throw new Error(answer.description || answer.error || "The provider didn't finish the sign-in.");
    }
  } finally {
    if (browserSignIn?.ctl === ctl) browserSignIn = null;
  }
}

/**
 * Signs in with GitHub or Google. In a browser, the page leaves for the
 * provider, which sends it back here signed in; in the desktop app, the
 * provider opens in the user's browser and this resolves once signed in.
 */
export async function signInWith(provider: "github" | "google"): Promise<void> {
  if (!supabase) throw new Error("Sign-in isn't set up for this app yet.");
  if (inDesktopApp) return signInInBrowser(provider);
  const { error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: `${location.origin}${location.pathname}` },
  });
  if (error) throw new Error(friendly(error));
}

/** Signs out of this browser only; other devices stay signed in. */
export async function signOut(): Promise<void> {
  if (!supabase) return;
  signingOut = true;
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) {
    signingOut = false;
    throw new Error(friendly(error));
  }
}

export function useAuth(): AuthState {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    setS(state);
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}
