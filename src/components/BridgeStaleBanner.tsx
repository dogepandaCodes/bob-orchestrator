import { useBridgeStale } from "../lib/bridgeStale";

/** A small notice that the dev server's code changed under it, with a restart the user chooses. */
export default function BridgeStaleBanner() {
  const { stale, restarting, error, restart, dismiss } = useBridgeStale();
  if (!stale) return null;
  return (
    <div
      role="status"
      className="ui fixed bottom-3 left-1/2 -translate-x-1/2 z-50 rounded-lg px-3 py-1.5 text-[12px] flex items-center gap-3 max-w-[90vw]"
      style={{ background: "var(--card)", color: "var(--fg)", border: "0.5px solid var(--border)", boxShadow: "0 8px 30px rgba(0,0,0,0.18)" }}
    >
      <span>{error ?? "Server code changed. Restart the dev server to use it."}</span>
      <button onClick={() => void restart()} disabled={restarting} className="font-medium disabled:opacity-60" style={{ color: "var(--accent)" }}>
        {restarting ? "Restarting…" : "Restart now"}
      </button>
      <button onClick={dismiss} aria-label="Dismiss" style={{ color: "var(--muted)" }}>
        ✕
      </button>
    </div>
  );
}
