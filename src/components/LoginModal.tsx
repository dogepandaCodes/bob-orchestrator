import { useEffect, useState, type JSX } from "react";
import { EMAIL_UNSENT, cancelBrowserSignIn, inDesktopApp, reopenBrowserSignIn, sendCode, signInWith, verifyCode, type AuthState } from "../lib/auth";

// Sign-in dialog: GitHub and Google when the project has turned them on, and
// always an emailed code. The first sign-in either way creates the account.
// Signing in closes it (the App watches the session).
function GoogleIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9 3.6l6.7-6.7C35.6 2.6 30.2 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.3 17.7 9.5 24 9.5Z" />
      <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.5 3-2.2 5.5-4.7 7.2l7.3 5.7c4.3-3.9 6.8-9.7 6.8-17.4Z" />
      <path fill="#FBBC05" d="M10.5 28.7c-.5-1.4-.8-2.9-.8-4.7s.3-3.3.8-4.7l-7.9-6.1C1 16.3 0 20 0 24s1 7.7 2.6 10.8l7.9-6.1Z" />
      <path fill="#34A853" d="M24 48c6.2 0 11.4-2 15.2-5.5l-7.3-5.7c-2 1.4-4.6 2.2-7.9 2.2-6.3 0-11.6-3.8-13.5-9.3l-7.9 6.1C6.5 42.6 14.6 48 24 48Z" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </svg>
  );
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_AFTER_S = 60;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const buttonClass =
  "flex items-center justify-center gap-2.5 rounded-lg py-2.5 text-[13px] font-medium transition-colors hover:opacity-90 disabled:opacity-50";
const buttonStyle = { background: "var(--surface)", color: "var(--fg)", border: "0.5px solid var(--border)" };
const fieldClass = "w-full rounded-lg px-3 py-2 text-[13px] outline-none";
const fieldStyle = { background: "var(--surface)", color: "var(--fg)", border: "0.5px solid var(--border)" };

export function LoginModal({
  auth,
  reason,
  onClose,
}: {
  auth: AuthState;
  /** Why sign-in is asked for here, said in place of the usual line. */
  reason?: string | null;
  onClose: () => void;
}) {
  const [step, setStep] = useState<"start" | "code">("start");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<null | "send" | "verify" | "github" | "google">(null);
  const [error, setError] = useState<string | null>(auth.error);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = window.setTimeout(() => setWait((w) => w - 1), 1000);
    return () => window.clearTimeout(t);
  }, [wait]);

  async function send() {
    const to = email.trim();
    if (!EMAIL.test(to)) {
      setError("Enter your email address.");
      return;
    }
    setBusy("send");
    setError(null);
    try {
      await sendCode(to);
      setStep("code");
      setCode("");
      setWait(RESEND_AFTER_S);
    } catch (e) {
      const m = message(e);
      if (m !== EMAIL_UNSENT) return setError(m);
      // A new address the sender can't reach: GitHub or Google make the account without an email.
      const others = [auth.providers.github && "GitHub", auth.providers.google && "Google"].filter(Boolean).join(" or ");
      setError(
        others
          ? `${m} Continue with ${others} instead: it creates your account without an email.`
          : `${m} Ask whoever runs Orchestrator to finish setting up its email sender (supabase/README.md).`,
      );
    } finally {
      setBusy(null);
    }
  }

  async function verify() {
    const c = code.replace(/\s/g, "");
    if (!/^\d{6,10}$/.test(c)) {
      setError("Enter the code from the email.");
      return;
    }
    setBusy("verify");
    setError(null);
    try {
      await verifyCode(email.trim(), c);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  async function oauth(provider: "github" | "google") {
    setBusy(provider);
    setError(null);
    try {
      // In a browser the page leaves for the provider. In the app, the provider opens in the user's
      // browser and this returns once signed in (the dialog then closes) or cancelled.
      await signInWith(provider);
      if (inDesktopApp) setBusy(null);
    } catch (e) {
      setError(message(e));
      setBusy(null);
    }
  }

  // Closing the dialog stops waiting for the browser.
  useEffect(() => () => cancelBrowserSignIn(), []);

  const oauthButtons = [
    auth.providers.github && { id: "github" as const, label: "Continue with GitHub", icon: <GitHubIcon /> },
    auth.providers.google && { id: "google" as const, label: "Continue with Google", icon: <GoogleIcon /> },
  ].filter((b): b is { id: "github" | "google"; label: string; icon: JSX.Element } => Boolean(b));

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.45)" }} onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-title"
        className="ui rounded-xl p-6 w-[340px] relative text-center"
        style={{ background: "var(--card)", border: "0.5px solid var(--border)", animation: "fade-in 200ms ease" }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 w-7 h-7 rounded-full inline-flex items-center justify-center"
          style={{ background: "var(--surface)", color: "var(--muted)" }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>

        {auth.status === "unconfigured" ? (
          <>
            <h2 id="login-title" className="text-[18px] font-semibold" style={{ color: "var(--fg)" }}>Sign-in isn't set up</h2>
            <p className="text-[12.5px] mt-2 leading-relaxed text-left" style={{ color: "var(--muted)" }}>
              Add <span className="mono">VITE_SUPABASE_URL</span> and <span className="mono">VITE_SUPABASE_PUBLISHABLE_KEY</span> to{" "}
              <span className="mono">.env.local</span>, then reload. The steps are in <span className="mono">supabase/README.md</span>.
            </p>
          </>
        ) : inDesktopApp && (busy === "github" || busy === "google") ? (
          <>
            <h2 id="login-title" className="text-[18px] font-semibold" style={{ color: "var(--fg)" }}>Finish in your browser</h2>
            <p className="text-[12.5px] mt-2 leading-relaxed" style={{ color: "var(--muted)" }}>
              Sign in with {busy === "github" ? "GitHub" : "Google"} in the browser tab that just opened. Your passkey, Touch ID and saved
              passwords work there. This window carries on by itself once you're done.
            </p>
            <div className="flex flex-col gap-2.5 mt-6">
              <button onClick={reopenBrowserSignIn} className={buttonClass} style={buttonStyle}>
                {busy === "github" ? <GitHubIcon /> : <GoogleIcon />}
                Open the sign-in page again
              </button>
              <button
                onClick={() => {
                  cancelBrowserSignIn();
                  setBusy(null);
                }}
                className="text-[12px] hover:underline mt-1"
                style={{ color: "var(--muted)" }}
              >
                Cancel
              </button>
            </div>
          </>
        ) : step === "start" ? (
          <>
            <h2 id="login-title" className="text-[18px] font-semibold" style={{ color: "var(--fg)" }}>Sign in or create an account</h2>
            <p className="text-[12px] mt-1 mb-6" style={{ color: "var(--muted)" }}>
              {reason ?? "Your API keys are saved to your account, encrypted, and never sent back to this page."}
            </p>

            <div className="flex flex-col gap-2.5">
              {oauthButtons.map((b) => (
                <button key={b.id} onClick={() => void oauth(b.id)} disabled={busy !== null} className={buttonClass} style={buttonStyle}>
                  {b.icon}
                  {busy === b.id ? "Opening…" : b.label}
                </button>
              ))}
              {oauthButtons.length > 0 && (
                <div className="flex items-center gap-2 my-1 text-[11px]" style={{ color: "var(--muted)" }}>
                  <span className="flex-1 h-px" style={{ background: "var(--border)" }} />
                  or
                  <span className="flex-1 h-px" style={{ background: "var(--border)" }} />
                </div>
              )}
              <input
                type="email"
                autoComplete="email"
                autoFocus
                placeholder="you@example.com"
                aria-label="Email address"
                value={email}
                disabled={busy !== null}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void send();
                }}
                className={fieldClass}
                style={fieldStyle}
              />
              <button onClick={() => void send()} disabled={busy !== null} className={buttonClass} style={buttonStyle}>
                <MailIcon />
                {busy === "send" ? "Sending a code…" : "Continue with email"}
              </button>
              <p className="text-[11.5px] mt-1" style={{ color: "var(--muted)" }}>
                New to Orchestrator? Signing in the first time creates your account.
              </p>
            </div>
          </>
        ) : (
          <>
            <h2 id="login-title" className="text-[18px] font-semibold" style={{ color: "var(--fg)" }}>Check your email</h2>
            <p className="text-[12px] mt-1 mb-5" style={{ color: "var(--muted)" }}>
              We emailed <span style={{ color: "var(--fg)" }}>{email.trim()}</span>. Enter the code from it here, or open
              its sign-in link in this browser.
            </p>
            <div className="flex flex-col gap-2.5">
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={12}
                placeholder="123456"
                aria-label="Code from the email"
                value={code}
                disabled={busy === "verify"}
                onChange={(e) => setCode(e.target.value.replace(/[^\d\s]/g, ""))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void verify();
                }}
                className={`${fieldClass} mono text-center text-[18px] tracking-[0.4em]`}
                style={fieldStyle}
              />
              <button
                onClick={() => void verify()}
                disabled={busy !== null}
                className="rounded-lg py-2.5 text-[13px] font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
              >
                {busy === "verify" ? "Checking…" : "Sign in"}
              </button>
              <div className="flex items-center justify-between text-[12px] mt-1">
                <button
                  onClick={() => void send()}
                  disabled={wait > 0 || busy !== null}
                  className="hover:underline disabled:no-underline disabled:opacity-60"
                  style={{ color: "var(--accent)" }}
                >
                  {wait > 0 ? `Send again in ${wait}s` : busy === "send" ? "Sending…" : "Send a new code"}
                </button>
                <button
                  onClick={() => {
                    setStep("start");
                    setError(null);
                  }}
                  disabled={busy !== null}
                  className="hover:underline"
                  style={{ color: "var(--muted)" }}
                >
                  Use another email
                </button>
              </div>
            </div>
          </>
        )}

        {error && (
          <p role="alert" className="text-[12px] mt-3 text-left leading-relaxed" style={{ color: "#e5484d" }}>
            {error}
          </p>
        )}

        {auth.status !== "unconfigured" && (
          <p className="text-[10.5px] mt-5" style={{ color: "var(--muted)" }}>
            By continuing you agree to the Terms and Privacy Policy.
          </p>
        )}
      </div>
    </div>
  );
}
