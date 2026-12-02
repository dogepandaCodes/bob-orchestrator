/**
 * Laid over dev mode when the session ends. The workspace stays on screen,
 * and its terminals keep running in the host, but nothing in it takes input
 * until the user signs in again (the page marks it inert and drops typing).
 */
export default function SessionLock({ lost, onSignIn }: { lost: boolean; onSignIn: () => void }) {
  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center p-6"
      style={{ background: "color-mix(in srgb, var(--bg) 45%, transparent)" }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="session-lock-title"
        className="ui rounded-xl p-6 w-[360px] max-w-full text-center"
        style={{ background: "var(--card)", border: "0.5px solid var(--border)", boxShadow: "0 12px 40px rgba(0,0,0,0.28)", animation: "fade-in 200ms ease" }}
      >
        <div
          className="w-10 h-10 rounded-full mx-auto mb-3 inline-flex items-center justify-center"
          style={{ background: "var(--surface)", color: "var(--muted)" }}
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="4" y="11" width="16" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
        </div>
        <h2 id="session-lock-title" className="text-[16px] font-semibold" style={{ color: "var(--fg)" }}>
          {lost ? "Your session ended" : "You're signed out"}
        </h2>
        <p className="text-[12.5px] mt-1.5 mb-5 leading-relaxed" style={{ color: "var(--muted)" }}>
          Dev mode is still running: the orchestrator and its Bob team carry on with what they were doing. Sign in again to
          continue working with them.
        </p>
        <button
          onClick={onSignIn}
          autoFocus
          className="w-full rounded-lg py-2.5 text-[13px] font-medium transition-opacity hover:opacity-90"
          style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
        >
          Sign in
        </button>
      </div>
    </div>
  );
}
