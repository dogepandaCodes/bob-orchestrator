import { Fragment, useEffect, useMemo, useState, type ReactNode } from "react";
import { approveKnowledge, readKnowledgePage, resolveLink, type KnowledgePage } from "../lib/knowledge";

/**
 * Reads one knowledge-graph page over dev mode's terminals. The pages are
 * plain Markdown in a narrow shape (headings, lists, tables, code, links), so
 * a small renderer covers them — and it builds React elements, never HTML, so
 * nothing in a page can run.
 *
 * What an applied change wrote into the page is highlighted until the user
 * approves it; hovering a highlight shows, beside the page, the code diff of
 * the change that caused it.
 */

const HIGHLIGHT = "var(--accent)";
const MARK = "color-mix(in srgb, var(--accent) 16%, transparent)";

type Block =
  | { t: "h"; level: number; text: string; raw: string[] }
  | { t: "p"; text: string; raw: string[] }
  | { t: "list"; ordered: boolean; items: { text: string; indent: number; raw: string[] }[] }
  | { t: "code"; text: string; raw: string[] }
  | { t: "table"; head: string[]; headRaw: string; rows: { cells: string[]; raw: string }[] };

interface Parsed {
  meta: { title?: string; keywords?: string; summary?: string };
  metaRaw: { keywords?: string; summary?: string };
  blocks: Block[];
}

const LIST = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
const cells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

function parse(md: string): Parsed {
  const meta: Parsed["meta"] = {};
  const metaRaw: Parsed["metaRaw"] = {};
  const blocks: Block[] = [];
  const lines = md.split(/\r?\n/);
  let i = 0;
  const startsBlock = (l: string) => /^#{1,6}\s/.test(l) || l.startsWith("```") || l.trim().startsWith("|") || LIST.test(l) || l.startsWith("<!--");
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("<!--")) {
      const m = /^<!--\s*(title|keywords|summary)\s*:\s*(.*?)\s*-->/.exec(line);
      if (m) {
        meta[m[1] as keyof Parsed["meta"]] = m[2];
        if (m[1] !== "title") metaRaw[m[1] as keyof Parsed["metaRaw"]] = line;
      }
      while (i < lines.length && !lines[i].includes("-->")) i++;
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const raw: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) raw.push(lines[i++]);
      i++;
      blocks.push({ t: "code", text: raw.join("\n"), raw });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push({ t: "h", level: h[1].length, text: h[2], raw: [line] });
      i++;
      continue;
    }
    if (line.trim().startsWith("|")) {
      const rows: { cells: string[]; raw: string }[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        if (!/^\|?[\s:|-]+$/.test(lines[i].trim())) rows.push({ cells: cells(lines[i]), raw: lines[i] });
        i++;
      }
      blocks.push({ t: "table", head: rows[0]?.cells ?? [], headRaw: rows[0]?.raw ?? "", rows: rows.slice(1) });
      continue;
    }
    if (LIST.test(line)) {
      const first = LIST.exec(line)!;
      const items: { text: string; indent: number; raw: string[] }[] = [];
      while (i < lines.length && lines[i].trim()) {
        const m = LIST.exec(lines[i]);
        if (m) items.push({ text: m[3], indent: Math.floor(m[1].length / 2), raw: [lines[i]] });
        else if (/^\s+/.test(lines[i]) && items.length) {
          items[items.length - 1].text += ` ${lines[i].trim()}`;
          items[items.length - 1].raw.push(lines[i]);
        } else break;
        i++;
      }
      blocks.push({ t: "list", ordered: /\d/.test(first[2]), items });
      continue;
    }
    const raw: string[] = [];
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) raw.push(lines[i++]);
    if (raw.length) blocks.push({ t: "p", text: raw.map((l) => l.trim()).join(" "), raw });
    else i++;
  }
  return { meta, metaRaw, blocks };
}

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))/g;

function Inline({ text, from, onNavigate }: { text: string; from: string; onNavigate: (path: string) => void }) {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    const [whole, code, bold, link] = m;
    if (code) {
      out.push(
        <code key={m.index} className="mono text-[0.92em] rounded px-1 py-px" style={{ background: "var(--surface)" }}>
          {code.slice(1, -1)}
        </code>,
      );
    } else if (bold) {
      out.push(<strong key={m.index}>{bold.slice(2, -2)}</strong>);
    } else if (link) {
      const [, label, href] = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(whole)!;
      const target = href.split("#")[0];
      if (/^https?:\/\//i.test(href)) {
        out.push(
          <a key={m.index} href={href} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--accent)" }}>
            {label}
          </a>,
        );
      } else if (target.endsWith(".md")) {
        const path = resolveLink(from, target);
        out.push(
          <button key={m.index} onClick={() => onNavigate(path)} title={path} className="underline" style={{ color: "var(--accent)" }}>
            {label}
          </button>,
        );
      } else {
        out.push(label);
      }
    }
    last = m.index! + whole.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return <>{out}</>;
}

/** A unified diff, colored by line: added green, removed red, each file's header set apart. */
function DiffView({ text }: { text: string }) {
  if (!text.trim()) {
    return (
      <p className="text-[12px] px-3 py-2" style={{ color: "var(--muted)" }}>
        Nothing to show.
      </p>
    );
  }
  return (
    <pre className="mono text-[11px] leading-[1.45] overflow-x-auto py-1" style={{ fontVariantLigatures: "none" }}>
      {text.split("\n").map((l, i) => {
        const file = l.startsWith("diff --git");
        const style = file
          ? { background: "var(--surface)", color: "var(--fg)", fontWeight: 600, marginTop: i ? 8 : 0 }
          : l.startsWith("@@") || l.startsWith("+++") || l.startsWith("---") || l.startsWith("index ") || l.startsWith("new file")
            ? { color: "var(--muted)" }
            : l.startsWith("+")
              ? { background: "rgba(48,164,108,0.16)" }
              : l.startsWith("-")
                ? { background: "rgba(229,72,77,0.14)" }
                : undefined;
        return (
          <div key={i} className="px-3 whitespace-pre" style={style}>
            {file ? l.replace(/^diff --git a\/(.+?) b\/.*$/, "$1") : l || " "}
          </div>
        );
      })}
    </pre>
  );
}

const HEADING = ["text-[19px]", "text-[15px]", "text-[13.5px]", "text-[13px]", "text-[13px]", "text-[13px]"];

export default function KnowledgeReader({
  repo,
  path,
  version,
  canGoBack,
  onNavigate,
  onBack,
  onClose,
  onApproved,
}: {
  repo: string;
  path: string;
  /** Bumped when updates change elsewhere (the tree), so the page reloads. */
  version: number;
  canGoBack: boolean;
  onNavigate: (path: string) => void;
  onBack: () => void;
  onClose: () => void;
  onApproved: () => void;
}) {
  const [page, setPage] = useState<{ data: KnowledgePage; parsed: Parsed } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [view, setView] = useState<"code" | "page">("code");
  const [approving, setApproving] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    setFocus(null);
    setView("code");
  }, [path]);

  useEffect(() => {
    const ctl = new AbortController();
    setError(null);
    readKnowledgePage(repo, path, ctl.signal)
      .then((p) => {
        if (!ctl.signal.aborted) setPage({ data: p, parsed: parse(p.text) });
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      });
    return () => ctl.abort();
  }, [repo, path, version, reload]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const shown = page?.data.path === path ? page : null;
  const updates = shown?.data.updates ?? [];

  // Each line the pending updates added, with the update that added it (the newest wins).
  const writer = useMemo(() => {
    const m = new Map<string, string>();
    for (const u of updates) for (const l of u.added) m.set(l, u.id);
    return m;
  }, [updates]);
  const writerOf = (raw: string[]): string | null => {
    for (const l of raw) {
      const id = writer.get(l.trim());
      if (id) return id;
    }
    return null;
  };
  const focused = updates.find((u) => u.id === focus) ?? updates[0];

  const approve = async (ids: string[]) => {
    setApproving(ids.length > 1 ? "page" : ids[0]);
    try {
      for (const id of ids) await approveKnowledge(repo, id);
      setFocus(null);
      setReload((n) => n + 1);
      onApproved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setApproving(null);
    }
  };

  /** What a block holding a line of update `id` gets: the highlight, and hovering it shows that update. */
  const mark = (id: string | null) =>
    id === null
      ? {}
      : {
          onMouseEnter: () => setFocus(id),
          onClick: () => setFocus(id),
          style: {
            background: MARK,
            boxShadow: `inset 3px 0 0 ${id === focused?.id ? HIGHLIGHT : "color-mix(in srgb, var(--accent) 55%, transparent)"}`,
            cursor: "pointer",
          },
          title: "Changed by an applied change. Hover to see the code change beside the page.",
        };

  const nav = (p: string) => onNavigate(p);

  return (
    <div className="ui absolute inset-0 z-10 flex flex-col rounded-lg overflow-hidden" style={{ background: "var(--bg)", border: "0.5px solid var(--border)", boxShadow: "0 8px 30px rgba(0,0,0,0.25)" }}>
      <div className="shrink-0 flex items-center gap-2 px-3 h-9 text-[12px]" style={{ borderBottom: "0.5px solid var(--border)", color: "var(--muted)" }}>
        <button onClick={onBack} disabled={!canGoBack} className="rounded px-1.5 py-0.5 disabled:opacity-35 hover:opacity-80" title="Back">
          ←
        </button>
        <span className="mono truncate" title={path}>{path}</span>
        {updates.length > 0 && (
          <span className="shrink-0 rounded-full px-2 py-px text-[11px] font-medium" style={{ background: MARK, color: "var(--fg)" }}>
            {updates.length} update{updates.length === 1 ? "" : "s"} to review
          </span>
        )}
        <button onClick={onClose} className="ml-auto rounded px-2 py-0.5 hover:opacity-80" style={{ border: "0.5px solid var(--border)", color: "var(--fg)" }}>
          Close
        </button>
      </div>
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 overflow-y-auto">
          <div className="max-w-[780px] mx-auto px-6 py-5 flex flex-col gap-3 text-[13px] leading-relaxed" style={{ color: "var(--fg)" }}>
            {error ? (
              <p style={{ color: "#e5484d" }}>{error}</p>
            ) : !shown ? (
              <p style={{ color: "var(--muted)" }}>Opening…</p>
            ) : (
              <>
                {shown.parsed.meta.keywords && (
                  <div className="flex flex-wrap items-center gap-1.5 -mb-1 rounded" {...mark(writerOf([shown.parsed.metaRaw.keywords ?? ""]))}>
                    {shown.parsed.meta.keywords.split(",").map((k) => (
                      <span key={k} className="rounded-full px-2 py-px text-[10.5px]" style={{ background: "var(--surface)", color: "var(--muted)" }}>
                        {k.trim()}
                      </span>
                    ))}
                  </div>
                )}
                {shown.parsed.blocks.map((b, i) => {
                  const key = `${i}`;
                  if (b.t === "h") {
                    const size = HEADING[b.level - 1];
                    const sm = mark(writerOf([shown.parsed.metaRaw.summary ?? ""]));
                    return (
                      <Fragment key={key}>
                        <div className={`${size} font-semibold rounded px-1 -mx-1 ${b.level === 1 ? "" : "mt-2"}`} {...mark(writerOf(b.raw))}>
                          <Inline text={b.text} from={shown.data.path} onNavigate={nav} />
                        </div>
                        {b.level === 1 && shown.parsed.meta.summary && (
                          <p className="-mt-2 text-[12.5px] rounded px-1 -mx-1" {...sm} style={{ color: "var(--muted)", ...(sm.style ?? {}) }}>
                            {shown.parsed.meta.summary}
                          </p>
                        )}
                      </Fragment>
                    );
                  }
                  if (b.t === "p") {
                    return (
                      <p key={key} className="rounded px-1 -mx-1" {...mark(writerOf(b.raw))}>
                        <Inline text={b.text} from={shown.data.path} onNavigate={nav} />
                      </p>
                    );
                  }
                  if (b.t === "code") {
                    const id = writerOf(b.raw);
                    return (
                      <pre key={key} className="mono text-[12px] rounded-lg p-3 overflow-x-auto" {...mark(id)} style={{ background: "var(--surface)", ...(id ? mark(id).style : {}) }}>
                        {b.text}
                      </pre>
                    );
                  }
                  if (b.t === "list") {
                    const Tag = b.ordered ? "ol" : "ul";
                    return (
                      <Tag key={key} className={`${b.ordered ? "list-decimal" : "list-disc"} pl-5 flex flex-col gap-1`}>
                        {b.items.map((it, j) => {
                          const m = mark(writerOf(it.raw));
                          return (
                            <li key={j} className="rounded pr-1" {...m} style={{ marginLeft: it.indent * 16, ...(m.style ?? {}) }}>
                              <Inline text={it.text} from={shown.data.path} onNavigate={nav} />
                            </li>
                          );
                        })}
                      </Tag>
                    );
                  }
                  const hm = mark(writerOf([b.headRaw]));
                  return (
                    <div key={key} className="overflow-x-auto rounded-lg" style={{ border: "0.5px solid var(--border)" }}>
                      <table className="w-full text-[12px] border-collapse">
                        <thead>
                          <tr {...hm} style={{ background: "var(--surface)", ...(hm.style ?? {}) }}>
                            {b.head.map((c, j) => (
                              <th key={j} className="text-left font-semibold px-2.5 py-1.5 align-top">
                                <Inline text={c} from={shown.data.path} onNavigate={nav} />
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {b.rows.map((r, j) => {
                            const m = mark(writerOf([r.raw]));
                            return (
                              <tr key={j} {...m} style={{ borderTop: "0.5px solid var(--border)", ...(m.style ?? {}) }}>
                                {r.cells.map((c, k) => (
                                  <td key={k} className="px-2.5 py-1.5 align-top">
                                    <Inline text={c} from={shown.data.path} onNavigate={nav} />
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  );
                })}
              </>
            )}
          </div>
        </div>
        {focused && (
          <div className="w-[46%] max-w-[640px] shrink-0 flex flex-col min-h-0" style={{ borderLeft: "0.5px solid var(--border)", background: "var(--card)" }}>
            <div className="shrink-0 px-3 py-2.5 flex flex-col gap-1.5" style={{ borderBottom: "0.5px solid var(--border)" }}>
              <div className="flex items-baseline gap-1.5 text-[12px]">
                <span className="font-semibold" style={{ color: "var(--fg)" }}>Change {focused.changeId}</span>
                <span className="text-[11.5px]" style={{ color: "var(--muted)" }}>· applied {new Date(focused.applied).toLocaleString()}</span>
                {focused.isNew && <span className="text-[11.5px]" style={{ color: "var(--muted)" }}>· new page</span>}
              </div>
              <p className="text-[12px] leading-snug line-clamp-2" title={focused.task}>
                {focused.task}
              </p>
              {updates.length > 1 && (
                <div className="flex flex-wrap gap-1">
                  {updates.map((u, n) => (
                    <button
                      key={u.id}
                      onClick={() => setFocus(u.id)}
                      className="rounded-full px-2 py-px text-[10.5px]"
                      style={u.id === focused.id ? { background: HIGHLIGHT, color: "var(--accent-fg)" } : { background: "var(--surface)", color: "var(--muted)" }}
                    >
                      Update {n + 1}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-1 text-[11.5px]">
                {(["code", "page"] as const).map((v) => (
                  <button
                    key={v}
                    onClick={() => setView(v)}
                    className="rounded px-2 py-0.5"
                    style={v === view ? { background: "var(--surface)", color: "var(--fg)" } : { color: "var(--muted)" }}
                  >
                    {v === "code" ? `Code diff${focused.codeFiles.length ? ` · ${focused.codeFiles.length} file${focused.codeFiles.length === 1 ? "" : "s"}` : ""}` : "This page's diff"}
                  </button>
                ))}
                <span className="ml-auto flex items-center gap-1.5">
                  {updates.length > 1 && (
                    <button
                      onClick={() => void approve(updates.map((u) => u.id))}
                      disabled={approving !== null}
                      className="rounded-md px-2 py-0.5 disabled:opacity-60"
                      style={{ border: "0.5px solid var(--border)", color: "var(--fg)" }}
                    >
                      {approving === "page" ? "Approving…" : "Approve page"}
                    </button>
                  )}
                  <button
                    onClick={() => void approve([focused.id])}
                    disabled={approving !== null}
                    className="rounded-md px-2 py-0.5 font-medium disabled:opacity-60"
                    style={{ background: HIGHLIGHT, color: "var(--accent-fg)" }}
                  >
                    {approving === focused.id ? "Approving…" : "Approve"}
                  </button>
                </span>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto">
              {view === "code" ? (
                focused.codeDiff.trim() ? (
                  <DiffView text={focused.codeDiff} />
                ) : (
                  <p className="text-[12px] px-3 py-2" style={{ color: "var(--muted)" }}>
                    This change touched only documentation.
                  </p>
                )
              ) : (
                <DiffView text={focused.pageDiff} />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
