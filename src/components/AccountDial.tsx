import { useRef, useState } from "react";
import type { ProviderId } from "../lib/themes";
import { ProviderBadge } from "./Logos";

// Account dial: connected providers as circular badges. Hold a circle and
// swipe left/right to move the selection; releasing commits and fires the
// theme transition. Desktop gets a visual "tick" pulse in place of haptics.
//
// `locked` holds the dial while an assistant reply is streaming — see
// "No switching mid-reply" in context/CLAUDE.md.
export function AccountDial({
  connected,
  active,
  locked = false,
  onSwitch,
  onAdd,
}: {
  connected: ProviderId[];
  active: ProviderId;
  locked?: boolean;
  onSwitch: (id: ProviderId) => void;
  onAdd: () => void;
}) {
  const startX = useRef<number | null>(null);
  // Index of the badge the pointer went down on; a drag steps from it.
  const pressedIdx = useRef(-1);
  // Set once the pointer has moved past the click threshold.
  const dragged = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<ProviderId | null>(null);
  const [tick, setTick] = useState<ProviderId | null>(null);

  function move(clientX: number) {
    if (locked || startX.current === null) return;
    const step = 44;
    const dx = clientX - startX.current;
    // Under the threshold this is still a click: preview stays on the pressed badge.
    if (!dragged.current && Math.abs(dx) <= 6) return;
    dragged.current = true;
    let next = pressedIdx.current + Math.round(dx / step);
    next = Math.max(0, Math.min(connected.length - 1, next));
    const target = connected[next];
    if (target !== preview) {
      setPreview(target);
      setTick(target);
      setTimeout(() => setTick(null), 180);
    }
  }

  function reset() {
    startX.current = null;
    pressedIdx.current = -1;
    dragged.current = false;
    setDragging(false);
    setPreview(null);
  }

  // Commit happens here for both a click and a drag — a separate onClick would
  // double-fire with this on a plain click, scheduling two transitions.
  function end() {
    if (!locked && preview && preview !== active) onSwitch(preview);
    reset();
  }

  return (
    <div className="flex items-center gap-2.5 ui select-none">
      {connected.map((id) => {
        const isActive = id === (preview ?? active);
        const isBusy = locked && id === active;
        return (
          <button
            key={id}
            aria-label={locked ? `Locked while replying — ${id}` : `Switch to ${id}`}
            aria-disabled={locked}
            title={locked ? "Wait for the reply to finish" : undefined}
            onKeyDown={(e) => {
              if (locked) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                if (id !== active) onSwitch(id);
              }
            }}
            onPointerDown={(e) => {
              if (locked) return;
              startX.current = e.clientX;
              pressedIdx.current = connected.indexOf(id);
              dragged.current = false;
              setDragging(true);
              setPreview(id);
              e.currentTarget.setPointerCapture?.(e.pointerId);
            }}
            onPointerMove={(e) => dragging && move(e.clientX)}
            onPointerUp={end}
            // An aborted gesture (touch cancelled, capture lost) switches nothing.
            onPointerCancel={reset}
            onLostPointerCapture={reset}
            // Sized to the badge and laid out as flex: left to inline layout, the
            // button took its height from the text line, and ChatGPT's image mark
            // sits on that line differently from the SVG marks — its button came
            // out 34x37, so the drag ring drawn around it was an oval.
            className="relative w-[34px] h-[34px] shrink-0 inline-flex items-center justify-center rounded-full transition-all touch-none"
            style={{
              transform: dragging && isActive && !locked ? "scale(1.12)" : "scale(1)",
              opacity: locked && !isBusy ? 0.35 : 1,
              cursor: locked ? "not-allowed" : "pointer",
            }}
          >
            <span
              className="flex rounded-full"
              style={{
                background: isActive ? "color-mix(in srgb, var(--accent) 16%, transparent)" : "transparent",
                boxShadow: isActive ? "0 0 0 2px var(--accent)" : "0 0 0 0.5px var(--border)",
                borderRadius: 999,
                // Reduced motion suppresses this globally, so the dim and the
                // cursor have to carry the lock on their own.
                animation: isBusy ? "pulse-bar 1.4s ease-in-out infinite" : undefined,
              }}
            >
              <ProviderBadge id={id} size={34} />
            </span>
            {tick === id && !locked && (
              <span
                className="absolute -inset-1 rounded-full pointer-events-none"
                style={{ boxShadow: "0 0 0 2px var(--accent)", opacity: 0.5, animation: "fade-in 120ms ease" }}
              />
            )}
          </button>
        );
      })}

      {/* Stays live while locked — connecting a provider does not switch to it. */}
      <button
        onClick={onAdd}
        aria-label="Connect another AI"
        className="w-[34px] h-[34px] rounded-full inline-flex items-center justify-center transition-colors hover:opacity-80"
        style={{ border: "1.5px dashed var(--border)", color: "var(--muted)" }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
      </button>
    </div>
  );
}
