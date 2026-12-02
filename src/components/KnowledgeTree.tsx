import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { approveKnowledge, flattenPages, loadKnowledge, type KnowledgeGraphs, type KnowledgeNode } from "../lib/knowledge";

/**
 * Dev mode's left pane: the knowledge graph of the repo the session works in,
 * as a tree of its folders and pages. Pages an applied change updated are
 * marked until the user approves them; opening a page shows it in the reader,
 * with what the changes wrote
 * highlighted, beside the code change behind it.
 */
const HIGHLIGHT = "var(--accent)";
const POLL_MS = 15_000;

function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" className="shrink-0" style={{ transform: open ? "rotate(90deg)" : "none", transition: "transform 120ms ease" }}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function PendingDot({ count }: { count?: number }) {
  if (count === undefined) {
    return (
      <span
        className="shrink-0 rounded-full w-1.5 h-1.5"
        style={{ background: HIGHLIGHT }}
        title="Updates from applied changes, waiting for your review"
      />
    );
  }
  return (
    <span
      className="shrink-0 rounded-full px-1.5 text-[10px] font-semibold leading-[16px]"
      style={{ background: HIGHLIGHT, color: "var(--accent-fg)" }}
      title={`${count} update${count === 1 ? "" : "s"} from applied changes, waiting for your review`}
    >
      {count}
    </span>
  );
}

function Row({
  node,
  depth,
  current,
  openFolders,
  onToggle,
  onOpen,
}: {
  node: KnowledgeNode;
  depth: number;
  current: string | null;
  openFolders: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  if (node.kind === "folder") {
    const open = openFolders.has(node.path);
    return (
      <>
        <button
          onClick={() => onToggle(node.path)}
          title={node.description || node.title}
          className="w-full flex items-center gap-1.5 rounded-md py-1 pr-1.5 text-left text-[12px] hover:opacity-80"
          style={{ paddingLeft: 6 + depth * 12, color: "var(--fg)" }}
        >
          <Chevron open={open} />
          <span className="truncate font-medium">{node.title}</span>
          <span className="ml-auto shrink-0 flex items-center gap-1">
            {node.pending ? <PendingDot count={depth === 0 ? node.pending : undefined} /> : null}
            <span className="text-[10.5px]" style={{ color: "var(--muted)" }}>{node.children?.length ?? 0}</span>
          </span>
        </button>
        {open &&
          (node.children ?? []).map((c) => (
            <Row key={c.path} node={c} depth={depth + 1} current={current} openFolders={openFolders} onToggle={onToggle} onOpen={onOpen} />
          ))}
      </>
    );
  }
  const active = node.path === current;
  return (
    <button
      onClick={() => !node.missing && onOpen(node.path)}
      disabled={node.missing}
      title={node.missing ? `${node.path} is listed but missing` : node.pending ? `Changed by an applied change; open it to review. ${node.summary ?? ""}` : node.summary || node.title}
      className="w-full flex items-center gap-1.5 rounded-md py-1 pr-1.5 text-left text-[12px] disabled:opacity-45"
      style={{
        // A pending row's dot hangs in the indent (its 6px plus the 6px gap) so titles stay aligned.
        paddingLeft: 6 + depth * 12 + (node.pending ? 4 : 16),
        color: node.pending || active ? "var(--fg)" : "var(--muted)",
        background: active ? "var(--surface)" : "transparent",
      }}
    >
      {node.pending && <span className="shrink-0 rounded-full w-1.5 h-1.5" style={{ background: HIGHLIGHT }} />}
      <span className={`truncate ${node.pending ? "font-medium" : ""}`}>{node.title}</span>
    </button>
  );
}

/** Every folder on the way to a pending page, so the marks are visible without hunting. */
function pendingFolders(node: KnowledgeNode, out = new Set<string>()): Set<string> {
  if (node.kind === "folder" && node.pending) {
    out.add(node.path);
    for (const c of node.children ?? []) pendingFolders(c, out);
  }
  return out;
}

/** The pane's default view: each graph's top folder open, so only its category folders show. */
function defaultOpen(graphs: KnowledgeNode[]): Set<string> {
  return new Set(graphs.map((g) => g.path));
}

export default function KnowledgeTree({
  repo,
  current,
  version,
  collapsed,
  onToggleCollapsed,
  onOpen,
  onChanged,
}: {
  repo?: string;
  current: string | null;
  /** Bumped when an update is approved elsewhere (the reader), so the tree reloads. */
  version: number;
  /** Shown as a slim rail; the tree keeps loading and polling so marks are fresh on expanding. */
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onOpen: (path: string) => void;
  /** The pending count changed: the reader reloads its page. */
  onChanged: () => void;
}) {
  const [data, setData] = useState<KnowledgeGraphs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [openFolders, setOpenFolders] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [confirmAll, setConfirmAll] = useState(false);
  const [approving, setApproving] = useState(false);
  const lastPending = useRef<number | null>(null);
  const repoName = repo?.split("/").filter(Boolean).pop();

  const apply = useCallback(
    (next: KnowledgeGraphs, reset = false) => {
      setData(next);
      setOpenFolders((prev) => {
        const opened = reset || !prev.size ? defaultOpen(next.graphs) : new Set(prev);
        for (const g of next.graphs) for (const p of pendingFolders(g)) opened.add(p);
        return opened;
      });
      if (lastPending.current !== null && lastPending.current !== next.pending) onChanged();
      lastPending.current = next.pending;
    },
    [onChanged],
  );

  const load = useCallback(
    async ({ quiet = false, signal }: { quiet?: boolean; signal?: AbortSignal } = {}) => {
      if (!repo) return;
      if (!quiet) {
        setLoading(true);
        setError(null);
      }
      try {
        apply(await loadKnowledge(repo, signal));
      } catch (e) {
        if (!quiet && !(e instanceof Error && e.name === "AbortError")) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!quiet) setLoading(false);
      }
    },
    [repo, apply],
  );

  useEffect(() => {
    const ctl = new AbortController();
    setOpenFolders(new Set());
    setData(null);
    lastPending.current = null;
    void load({ signal: ctl.signal });
    return () => ctl.abort();
  }, [repo]); // eslint-disable-line react-hooks/exhaustive-deps

  // A change the orchestrator applies updates pages without this page asking.
  useEffect(() => {
    const t = window.setInterval(() => void load({ quiet: true }), POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (version > 0) void load({ quiet: true });
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const approveAll = async () => {
    if (!repo) return;
    setApproving(true);
    try {
      apply(await approveKnowledge(repo), true);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApproving(false);
      setConfirmAll(false);
    }
  };

  const toggle = (path: string) =>
    setOpenFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !data) return null;
    return data.graphs
      .flatMap((g) => flattenPages(g))
      .filter(({ page }) => `${page.title} ${page.keywords ?? ""} ${page.summary ?? ""}`.toLowerCase().includes(q))
      .slice(0, 200);
  }, [query, data]);

  const pages = data ? data.graphs.reduce((n, g) => n + flattenPages(g).length, 0) : 0;
  const pending = data?.pending ?? 0;

  if (collapsed) {
    return (
      <div
        className="ui rounded-lg flex flex-col items-center gap-2 min-h-0 overflow-hidden py-2.5"
        style={{ border: "0.5px solid var(--border)", background: "var(--card)" }}
      >
        <button
          type="button"
          onClick={onToggleCollapsed}
          title="Show knowledge graph"
          aria-label="Show knowledge graph"
          className="rounded p-0.5 hover:opacity-80"
          style={{ color: "var(--muted)" }}
        >
          <Chevron open={false} />
        </button>
        {pending > 0 && <PendingDot />}
        <span
          className="text-[11px] font-semibold tracking-wide whitespace-nowrap select-none"
          style={{ color: "var(--fg)", writingMode: "vertical-rl" }}
        >
          KNOWLEDGE GRAPH
        </span>
      </div>
    );
  }

  return (
    <div className="ui rounded-lg flex flex-col min-h-0 overflow-hidden" style={{ border: "0.5px solid var(--border)", background: "var(--card)" }}>
      <div className="shrink-0 px-2.5 pt-2.5 pb-2 flex flex-col gap-2" style={{ borderBottom: "0.5px solid var(--border)" }}>
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-semibold tracking-wide" style={{ color: "var(--fg)" }}>KNOWLEDGE GRAPH</span>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading || !repo}
            title="Read the repo's knowledge graph again"
            className="ml-auto rounded p-0.5 disabled:opacity-40 hover:opacity-80"
            style={{ color: "var(--muted)" }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={loading ? "animate-spin" : undefined}>
              <path d="M21 12a9 9 0 1 1-2.64-6.36M21 4v5h-5" />
            </svg>
          </button>
          <button
            type="button"
            onClick={onToggleCollapsed}
            title="Hide knowledge graph"
            aria-label="Hide knowledge graph"
            className="rounded p-0.5 hover:opacity-80"
            style={{ color: "var(--muted)" }}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m15 6-6 6 6 6" />
            </svg>
          </button>
        </div>
        <div className="text-[11.5px] truncate" style={{ color: "var(--muted)" }} title={repo}>
          {repoName}
          {data && data.graphs.length > 0 && ` · ${pages} pages`}
        </div>
        {pending > 0 && (
          <div className="rounded-md px-2 py-1.5 flex items-center gap-2 text-[11.5px]" style={{ background: "color-mix(in srgb, var(--accent) 14%, transparent)", color: "var(--fg)" }}>
            <span className="leading-snug">
              {pending} doc update{pending === 1 ? "" : "s"} to review
            </span>
            <button
              onClick={() => (confirmAll ? void approveAll() : setConfirmAll(true))}
              onBlur={() => setConfirmAll(false)}
              disabled={approving}
              className="ml-auto shrink-0 rounded px-1.5 py-0.5 font-medium disabled:opacity-60"
              style={{ background: HIGHLIGHT, color: "var(--accent-fg)" }}
            >
              {approving ? "Approving…" : confirmAll ? "Approve all?" : "Approve all"}
            </button>
          </div>
        )}
        {data && data.graphs.length > 0 && (
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter pages"
            spellCheck={false}
            className="w-full rounded-md px-2 py-1 text-[12px] outline-none"
            style={{ background: "var(--surface)", border: "0.5px solid var(--border)", color: "var(--fg)" }}
          />
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-1 py-1.5">
        {error ? (
          <p className="px-2 text-[12px] leading-relaxed" style={{ color: "#e5484d" }}>{error}</p>
        ) : !data ? (
          <p className="px-2 text-[12px]" style={{ color: "var(--muted)" }}>{loading ? "Reading the repo…" : ""}</p>
        ) : data.graphs.length === 0 ? (
          <p className="px-2 text-[12px] leading-relaxed" style={{ color: "var(--muted)" }}>
            No knowledge graph in {repoName}. Dev mode looks for a docs folder holding <span className="mono">overview.md</span> and{" "}
            <span className="mono">master_doc_plan.md</span>, or one that the repo's <span className="mono">AGENTS.md</span> links to.
          </p>
        ) : matches ? (
          matches.length === 0 ? (
            <p className="px-2 text-[12px]" style={{ color: "var(--muted)" }}>No page matches.</p>
          ) : (
            matches.map(({ page, trail }) => (
              <button
                key={page.path}
                onClick={() => !page.missing && onOpen(page.path)}
                title={page.summary || page.title}
                className="relative w-full block rounded-md px-2 py-1 text-left hover:opacity-80"
                style={{ background: page.path === current ? "var(--surface)" : "transparent" }}
              >
                {page.pending && <span className="absolute left-0.5 top-[13px] rounded-full w-1.5 h-1.5" style={{ background: HIGHLIGHT }} />}
                <span className="flex items-center gap-1.5">
                  <span className={`block text-[12px] truncate ${page.pending ? "font-medium" : ""}`} style={{ color: "var(--fg)" }}>{page.title}</span>
                </span>
                <span className="block text-[10.5px] truncate" style={{ color: "var(--muted)" }}>{trail.slice(1).join(" / ") || trail[0]}</span>
              </button>
            ))
          )
        ) : (
          data.graphs.map((g) => (
            <Row key={g.path} node={g} depth={0} current={current} openFolders={openFolders} onToggle={toggle} onOpen={onOpen} />
          ))
        )}
        {data?.truncated && (
          <p className="px-2 pt-2 text-[11px]" style={{ color: "var(--muted)" }}>The graph is larger than the tree can list; it shows the first 3000 entries.</p>
        )}
      </div>
    </div>
  );
}
