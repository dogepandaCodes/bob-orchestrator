import { useEffect } from "react";
import { useModalPresence } from "../lib/useModalPresence";

// Confirmation dialog before a dev session is closed to resume another one.
export default function CloseDevModal({
  closing,
  onCancel,
  onConfirm,
}: {
  /** The current session is being turned off; the dialog waits for it. */
  closing: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { isExiting } = useModalPresence();

  useEffect(() => {
    if (closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closing, onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{
        background: "rgba(0,0,0,0.45)",
        animation: isExiting ? "modal-backdrop-out 180ms ease forwards" : "modal-backdrop-in 180ms ease",
      }}
      onClick={closing ? undefined : onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-dev-title"
        className="ui rounded-xl p-6 w-[340px] relative text-center"
        style={{
          background: "var(--card)",
          border: "0.5px solid var(--border)",
          animation: isExiting ? "modal-out 180ms ease forwards" : "modal-in 180ms ease",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="close-dev-title" className="text-[17px] font-semibold" style={{ color: "var(--fg)" }}>
          Close the current dev session?
        </h2>
        <p className="text-[13px] mt-1.5 mb-6" style={{ color: "var(--muted)" }}>
          The current orchestrator and all its agents will be stopped so this conversation can be resumed. The
          transcript of the current one is kept, and you can resume it later.
        </p>
        <div className="flex gap-2">
          <button
            onClick={onCancel}
            disabled={closing}
            className="flex-1 rounded-lg py-2 text-[13px] font-medium transition-colors disabled:opacity-50"
            style={{ background: "var(--surface)", color: "var(--fg)" }}
          >
            Cancel
          </button>
          <button
            onClick={onConfirm}
            disabled={closing}
            className="flex-1 rounded-lg py-2 text-[13px] font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{ background: "#e5484d" }}
          >
            {closing ? "Closing…" : "Close and resume"}
          </button>
        </div>
      </div>
    </div>
  );
}
