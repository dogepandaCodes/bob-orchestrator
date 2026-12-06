import type { ReactElement } from "react";
import bobIcon from "../imports/bob.png";
import type { RemoteState } from "../lib/remote";
import { RemoteIcon } from "./RemoteModal";

type Page = "dashboard" | "home" | "context" | "bob";

const ICONS: Record<Page, ReactElement | null> = {
  dashboard: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></svg>
  ),
  home: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20h14V9.5" /></svg>
  ),
  context: (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
  ),
  bob: null,
};

export function Sidebar({
  page,
  onNavigate,
  dark,
  onToggleDark,
  darkDisabled,
  loggedIn,
  account,
  onToggleAuth,
  remote,
  onRemote,
}: {
  page: Page;
  onNavigate: (p: Page) => void;
  dark: boolean;
  onToggleDark: () => void;
  darkDisabled: boolean;
  loggedIn: boolean;
  /** Who is signed in (email, else name), for the button's tooltip. */
  account?: string | null;
  onToggleAuth: () => void;
  /** The ssh connection's state; null hides the button (a bridge without it). */
  remote: RemoteState | null;
  onRemote: () => void;
}) {
  const items: Page[] = ["dashboard", "home", "context", "bob"];
  return (
    <aside
      className="w-16 shrink-0 h-full flex flex-col items-center py-3"
      style={{ background: "var(--card)", borderRight: "0.5px solid var(--border)" }}
    >
      <div className="flex flex-col gap-2">
        {items.map((p) => {
          const activeItem = p === page;
          return (
            <button
              key={p}
              aria-label={p}
              aria-current={activeItem}
              onClick={() => onNavigate(p)}
              className="w-10 h-10 rounded-lg inline-flex items-center justify-center transition-colors ui"
              style={{
                background: activeItem ? "color-mix(in srgb, var(--accent) 18%, transparent)" : "transparent",
                color: activeItem ? "var(--accent)" : "var(--muted)",
                ...(p === "bob"
                  ? {
                      borderStyle: "none",
                      borderWidth: "0px",
                      borderColor: "rgba(0, 0, 0, 0)",
                    }
                  : {}),
              }}
            >
              {p === "bob" ? (
                <img
                  src={bobIcon}
                  alt="Bob"
                  width={26}
                  height={26}
                  draggable={false}
                  className="rounded-md transition-all select-none pointer-events-none"
                  style={{
                    objectFit: "contain",
                    filter: activeItem ? "none" : "grayscale(1)",
                    opacity: activeItem ? 1 : 0.6,
                  }}
                />
              ) : (
                ICONS[p]
              )}
            </button>
          );
        })}
      </div>

      {remote && <RemoteButton remote={remote} onClick={onRemote} />}

      <button
        onClick={onToggleAuth}
        aria-label={loggedIn ? "Sign out" : "Sign in"}
        title={loggedIn ? `Signed in${account ? ` as ${account}` : ""}. Sign out` : "Sign in"}
        className={`${remote ? "mt-2" : "mt-auto"} w-10 h-10 rounded-lg inline-flex items-center justify-center transition-colors`}
        style={{ color: "var(--muted)" }}
      >
        {loggedIn ? (
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="M10 17l5-5-5-5" /><path d="M15 12H3" /></svg>
        ) : (
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4" /><path d="M14 17l5-5-5-5" /><path d="M19 12H7" /></svg>
        )}
      </button>

      <button
        onClick={onToggleDark}
        disabled={darkDisabled}
        aria-label="Toggle dark mode"
        className="mt-2 w-10 h-10 rounded-lg inline-flex items-center justify-center transition-colors disabled:opacity-30"
        style={{ color: "var(--muted)" }}
      >
        {dark ? (
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
        ) : (
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" /></svg>
        )}
      </button>
    </aside>
  );
}

/** Which machine the app works on, as an editor's remote button: filled while on another one. */
function RemoteButton({ remote, onClick }: { remote: RemoteState; onClick: () => void }) {
  const on = remote.target === "remote";
  const trouble = on && (remote.phase === "lost" || remote.phase === "failed");
  const busy = remote.phase === "connecting";
  const title = busy
    ? `Connecting to ${remote.host}…`
    : on
      ? `${trouble ? "Lost" : "Working on"} ${remote.host} over ssh. Click to manage the connection`
      : "Working on this Mac. Click to work on another machine over ssh";
  return (
    <button
      onClick={onClick}
      aria-label={title}
      title={title}
      className="mt-auto w-10 h-10 rounded-lg inline-flex items-center justify-center transition-colors relative"
      style={
        on
          ? { background: trouble ? "#e2a336" : "var(--accent)", color: trouble ? "#1a1a1a" : "var(--accent-fg)" }
          : { color: busy ? "var(--accent)" : "var(--muted)" }
      }
    >
      <span className={busy ? "animate-pulse" : undefined}>
        <RemoteIcon />
      </span>
    </button>
  );
}

export type { Page };
