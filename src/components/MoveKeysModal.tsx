import { useState } from "react";
import { PROVIDERS, type ProviderId } from "../lib/themes";
import { dropLocalKeys, maskHint, saveKey, type KeyMap } from "../lib/keys";
import { ProviderBadge } from "./Logos";

/**
 * Offered once signed in, when this browser still holds keys from before they
 * moved to the account. Moving saves each one to the account (one save per
 * key, so an ICA key serving three providers goes once), then deletes them
 * here. A provider the account already has a key for keeps the account's.
 */
export default function MoveKeysModal({
  local,
  saved,
  onMoved,
  onClose,
}: {
  local: KeyMap;
  saved: KeyMap;
  onMoved: (next: KeyMap) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = Object.keys(local) as ProviderId[];
  const moving = ids.filter((id) => !saved[id]);

  async function move() {
    setBusy(true);
    setError(null);
    try {
      const groups = new Map<string, ProviderId[]>();
      for (const id of moving) {
        const c = local[id]!;
        const group = JSON.stringify([c.key, c.baseUrl ?? "", c.wire ?? "", c.via ?? "", c.workspaceId ?? ""]);
        groups.set(group, [...(groups.get(group) ?? []), id]);
      }
      let next: KeyMap | null = null;
      for (const providers of groups.values()) next = await saveKey(providers, local[providers[0]]!);
      dropLocalKeys();
      if (next) onMoved(next);
      onClose();
    } catch (e) {
      setError(`${e instanceof Error ? e.message : String(e)} Nothing was deleted from this browser.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.45)" }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="move-keys-title"
        className="ui rounded-xl p-6 w-[380px] max-w-full"
        style={{ background: "var(--card)", border: "0.5px solid var(--border)", animation: "fade-in 200ms ease" }}
      >
        <h2 id="move-keys-title" className="text-[17px] font-semibold" style={{ color: "var(--fg)" }}>
          Move your keys to your account?
        </h2>
        <p className="text-[12.5px] mt-1.5 mb-4 leading-relaxed" style={{ color: "var(--muted)" }}>
          This browser still has API keys saved from before sign-in. Moving them stores them in your account, encrypted, and
          deletes them from this browser.
        </p>
        <div className="flex flex-col gap-2 mb-4">
          {ids.map((id) => (
            <div key={id} className="flex items-center gap-2.5 rounded-lg px-3 py-2" style={{ background: "var(--surface)" }}>
              <ProviderBadge id={id} size={22} />
              <div className="flex-1 min-w-0">
                <div className="text-[13px]" style={{ color: "var(--fg)" }}>
                  {PROVIDERS[id].name}
                  {local[id]?.via === "ica" ? <span style={{ color: "var(--muted)" }}> · via ICA</span> : null}
                </div>
                <div className="text-[11px] mono truncate" style={{ color: "var(--muted)" }}>
                  {saved[id] ? "Your account already has a key for this; it stays." : maskHint(local[id]?.key?.slice(-4))}
                </div>
              </div>
            </div>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-[12px] mb-3" style={{ color: "#e5484d" }}>
            {error}
          </p>
        )}
        <div className="flex gap-2">
          {moving.length > 0 && (
            <button
              onClick={() => {
                dropLocalKeys();
                onClose();
              }}
              disabled={busy}
              className="rounded-lg px-3 py-2 text-[13px] font-medium disabled:opacity-50"
              style={{ color: "#e5484d", border: "0.5px solid var(--border)" }}
            >
              Delete them
            </button>
          )}
          <button
            onClick={onClose}
            disabled={busy}
            className="rounded-lg px-3 py-2 text-[13px] font-medium disabled:opacity-50"
            style={{ color: "var(--fg)", background: "var(--surface)" }}
          >
            Not now
          </button>
          <button
            onClick={() => void (moving.length ? move() : (dropLocalKeys(), onClose()))}
            disabled={busy}
            className="flex-1 rounded-lg py-2 text-[13px] font-medium disabled:opacity-50"
            style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {busy ? "Moving…" : moving.length ? "Move to my account" : "Delete from this browser"}
          </button>
        </div>
      </div>
    </div>
  );
}
