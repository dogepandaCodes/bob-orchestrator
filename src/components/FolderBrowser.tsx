import { useCallback, useEffect, useState } from "react";

/** One folder's subfolders, from the bridge (orchestrator/listFolder in mcp/workspace.mjs). */
interface Listing {
  path: string;
  display: string;
  parent: string | null;
  home: string;
  /** repos: how many git checkouts a folder that isn't one holds (a multi-repo workspace). */
  folders: { name: string; path: string; git: boolean; repos?: number }[];
  more: number;
}

async function browse(path?: string): Promise<Listing> {
  const res = await fetch("/bob-api/repos/browse", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(path ? { path } : {}),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `The bridge answered ${res.status}.`);
  return body as Listing;
}

const field = { background: "var(--surface)", color: "var(--fg)", border: "0.5px solid var(--border)" } as const;

/**
 * Choosing a folder on a remote host, where the operating system's dialog
 * would open on the host's screen (it has none). Opens one folder at a time;
 * git checkouts are marked.
 */
export function FolderBrowser({ host, onPick, onClose }: { host: string; onPick: (path: string) => Promise<void>; onClose: () => void }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");

  const open = useCallback(async (path?: string) => {
    setBusy(true);
    setError(null);
    try {
      const l = await browse(path);
      setListing(l);
      setTyped(l.display);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  }, []);

  useEffect(() => {
    void open();
  }, [open]);

  const atTop = !listing || listing.path === listing.home || listing.parent === null;

  const pick = async (path: string) => {
    setBusy(true);
    setError(null);
    try {
      await onPick(path);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.45)" }} onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="browse-title"
        className="ui rounded-xl p-5 w-[480px] max-w-full flex flex-col"
        style={{ background: "var(--card)", border: "0.5px solid var(--border)", animation: "fade-in 200ms ease", maxHeight: "80vh" }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="browse-title" className="text-[15px] font-semibold" style={{ color: "var(--fg)" }}>
          Choose a folder on {host}
        </h2>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) void open(typed.trim());
          }}
        >
          <button
            type="button"
            onClick={() => listing?.parent && void open(listing.parent)}
            disabled={busy || !listing?.parent}
            aria-label="Up one folder"
            title="Up one folder"
            className="shrink-0 w-8 rounded-lg inline-flex items-center justify-center disabled:opacity-40"
            style={field}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} className="mono flex-1 min-w-0 rounded-lg px-2.5 py-1.5 text-[12px] outline-none" style={field} />
          <button type="submit" disabled={busy} className="shrink-0 rounded-lg px-3 py-1.5 text-[12px] disabled:opacity-50" style={{ border: "0.5px solid var(--border)", color: "var(--fg)" }}>
            Go
          </button>
        </form>
        <div className="mt-2 flex-1 min-h-[180px] overflow-auto rounded-lg py-1" style={{ border: "0.5px solid var(--border)" }}>
          {listing?.folders.length === 0 && (
            <p className="text-[12px] px-3 py-2" style={{ color: "var(--muted)" }}>
              No folders here.
            </p>
          )}
          {listing?.folders.map((f) => (
            <button
              key={f.path}
              onClick={() => void open(f.path)}
              disabled={busy}
              className="w-full text-left px-3 py-1.5 flex items-center gap-2 text-[12.5px] hover:bg-[var(--surface)] disabled:opacity-60"
              style={{ color: "var(--fg)" }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: "var(--muted)" }}>
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
              </svg>
              <span className="truncate flex-1">{f.name}</span>
              {f.git && (
                <span className="text-[10.5px] rounded px-1.5 py-px" style={{ background: "color-mix(in srgb, var(--accent) 14%, transparent)", color: "var(--accent)" }}>
                  git
                </span>
              )}
              {!f.git && (f.repos ?? 0) > 0 && (
                <span
                  className="text-[10.5px] rounded px-1.5 py-px"
                  style={{ background: "color-mix(in srgb, var(--accent) 14%, transparent)", color: "var(--accent)" }}
                  title="A folder of git checkouts, worked on side by side"
                >
                  {f.repos} repos
                </span>
              )}
            </button>
          ))}
          {listing && listing.more > 0 && (
            <p className="text-[11.5px] px-3 py-1.5" style={{ color: "var(--muted)" }}>
              …and {listing.more} more. Type a path to go straight there.
            </p>
          )}
        </div>
        {error && <p className="text-[12px] mt-2" style={{ color: "#e5484d" }}>{error}</p>}
        <div className="mt-3 flex gap-2">
          <button onClick={onClose} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium" style={{ background: "var(--surface)", color: "var(--fg)" }}>
            Cancel
          </button>
          {/* The home folder and the root are never a workspace (mcp/workspace.mjs): open a folder inside them first. */}
          <button
            onClick={() => listing && void pick(listing.path)}
            disabled={busy || !listing || atTop}
            className="flex-1 rounded-lg py-2 text-[12.5px] font-medium disabled:opacity-50"
            style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {atTop ? "Open a project folder" : `Use ${listing!.display.split("/").filter(Boolean).at(-1) ?? listing!.display}`}
          </button>
        </div>
      </div>
    </div>
  );
}
