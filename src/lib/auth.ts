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

/** Supabase's wording, made into something a person can act on. */
function friendly(error: AuthError): string {
  const m = error.message;
  if (/token has expired or is invalid|otp.*(expired|invalid)/i.test(m)) {
    return "That code is wrong or has expired. Check it, or send a new one.";
  }
  if (/email address not authorized/i.test(m)) {
    return "This app can only email its own team members until it has an email sender set up (see supabase/README.md).";
  }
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

/** Leaves the page for the provider, which sends the browser back here signed in. */
export async function signInWith(provider: "github" | "google"): Promise<void> {
  if (!supabase) throw new Error("Sign-in isn't set up for this app yet.");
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
