import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ProviderId } from "../lib/themes";
import { deleteSession, listSessions, saveSessionSummary, type SavedSession } from "../lib/sessions";
import {
  deleteDevSession,
  devSessionExcerpt,
  listDevSessions,
  setDevSessionSummary,
  useHacker,
  type DevSession,
  type DevSessionList,
  type SessionChange,
} from "../lib/bob";
import { chatExcerpt, type Summarizer } from "../lib/summarize";
import { ProviderBadge, ProviderMark } from "../components/Logos";
import { providerOfSession } from "../lib/sessionProvider";
import { CornerMark } from "../components/CornerMark";
import CloseDevModal from "../components/CloseDevModal";
import ModalPresence from "../components/ModalPresence";
import { modelLabel } from "../../mcp/term/modelInfo.mjs";
import { whyNotResumable } from "../lib/resumeAuth";

/** One line of the list: a browser chat or a dev-mode conversation, with what the row shows of it. */
type Row = {
  id: string;
  /** The summary's title when there is one, else the conversation's own. */
  title: string;
  summary: string | null;
  repoName: string | null;
  updated: number;
  changes: SessionChange[];
} & (
  | { kind: "chat"; record: SavedSession; messages: number; bobCalls: number; bobTokens: number; trail: ProviderId[] }
  | { kind: "dev"; record: DevSession }
);

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Summaries made in one visit to the page, so opening it never turns into a long run of requests. */
const MAX_PER_VISIT = 10;
/** A conversation used this recently may still be going on; it is summarized on a later visit. */
const RECENT_MS = 60_000;

/** `empty`: nothing to read. `private`: the security level holds the text back. */
type Outcome = "done" | "empty" | "private";

function chatRow(s: SavedSession, changes: SessionChange[]): Row {
  const facts = s.turns.flatMap((t) => t.facts ?? []);
  return {
    id: s.id,
    kind: "chat",
    record: s,
    title: s.summary?.title ?? s.title,
    summary: s.summary?.text || null,
    repoName: s.repo?.name ?? null,
    updated: s.updated,
    changes,
    messages: s.turns.length,
    bobCalls: facts.length,
    bobTokens: facts.reduce((n, f) => n + (f.trace?.total_tokens ?? 0), 0),
    trail: s.trail,
  };
}

function devRow(s: DevSession, changes: SessionChange[]): Row {
  return {
    id: s.id,
    kind: "dev",
    record: s,
    title: s.summary?.title ?? s.title ?? `${s.cliName} · ${s.repoName}`,
    summary: s.summary?.text || null,
    repoName: s.repoName,
    updated: s.updated,
    changes,
  };
}

function ago(ms: number): string {
  const minutes = Math.floor(Math.max(0, Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  return days < 7 ? `${days}d ago` : new Date(ms).toLocaleDateString();
}

const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function ProviderTrail({ trail }: { trail: ProviderId[] }) {
  return (
    <div className="flex items-center gap-1.5">
      {trail.map((id, i) => {
        const isLast = i === trail.length - 1;
        return (
          <ProviderBadge
            key={i}
            id={id}
            size={isLast ? 30 : 26}
            faded={!isLast}
            ring={isLast}
          />
        );
      })}
    </div>
  );
}

/** The CLI behind a dev conversation: its provider's mark, as the dev-mode toolbar shows it, and its model. */
function CliLabel({ s, dark }: { s: DevSession; dark: boolean }) {
  const provider = providerOfSession({ open: true, cli: s.cli, auth: s.auth });
  // Records from before dev mode named its models may hold `default`; they show as the id they hold.
  const model = s.auth.model ? modelLabel(s.auth.model) : "default model";
  return (
    <div className="flex items-center gap-1.5 text-[12px] min-w-0" style={{ color: "var(--muted)" }} title={`${s.cliName} · ${s.auth.model ?? model}`}>
      {provider ? (
        <span className="shrink-0 inline-flex items-center" style={{ color: "var(--fg)" }}>
          <ProviderMark id={provider} size={14} dark={dark} />
        </span>
      ) : (
        <span className="mono text-[11px] font-semibold rounded-md px-1.5 py-px shrink-0" style={{ background: "var(--fg)", color: "var(--bg)" }}>
          &gt;_
        </span>
      )}
      <span className="truncate max-w-[180px]">{model}</span>
    </div>
  );
}

function BranchIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="inline-block -mt-0.5">
      <circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" /><circle cx="18" cy="9" r="2.5" />
      <path d="M6 8.5v7M8.5 6H14a2 2 0 0 1 2 2v0" />
    </svg>
  );
}

/** Delete takes two clicks, like Discard on a change: the first asks. */
function DeleteButton({ title, disabled, onDelete }: { title: string; disabled: boolean; onDelete: () => Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      setConfirm(false);
    }
  };

  return (
    <>
      <button
        onClick={() => (confirm ? void run() : setConfirm(true))}
        onBlur={() => setConfirm(false)}
        disabled={disabled || busy}
        title={title}
        className="rounded-md px-2 py-0.5 text-[11.5px] disabled:opacity-50"
        style={{ border: "0.5px solid var(--border)", color: confirm ? "#e5484d" : "var(--fg)" }}
      >
        {busy ? "Deleting…" : confirm ? "Delete for good?" : "Delete"}
      </button>
      {error && <span className="w-full text-right text-[11px]" style={{ color: "#e5484d" }}>{error}</span>}
    </>
  );
}

function ContextRow({
  r,
  live,
  summarizing,
  summaryError,
  privateNote,
  canSummarize,
  dark,
  onResume,
  onDelete,
  onSummarize,
}: {
  r: Row;
  /** The dev conversation running now: it can be shown but not deleted. */
  live: boolean;
  /** A model is writing this row's summary. */
  summarizing: boolean;
  /** Why the last summary failed, shown as the row's tooltip. */
  summaryError: string | null;
  /** The security level kept this dev conversation's text from the model. */
  privateNote: boolean;
  canSummarize: boolean;
  dark: boolean;
  onResume: (r: Row) => void;
  onDelete: (r: Row) => Promise<void>;
  onSummarize: (r: Row) => void;
}) {
  const applied = r.changes.filter((c) => c.status === "applied").length;
  const bits: ReactNode[] = [];
  if (r.repoName) bits.push(r.repoName);
  bits.push(ago(r.updated));
  if (r.kind === "chat") {
    bits.push(plural(r.messages, "message"));
    bits.push(
      <span className="inline-flex items-center gap-1">
        <BranchIcon /> Bob {plural(r.bobCalls, "call")}
        {r.bobTokens > 0 ? ` · ${tokens(r.bobTokens)} tokens` : ""}
      </span>,
    );
  }
  if (r.changes.length) bits.push(`${plural(r.changes.length, "change")}${applied ? ` · ${applied} applied` : ""}`);

  const blocked = r.kind === "dev" && !r.record.resumable ? whyNotResumable(r.record) : null;
  const deleteTitle =
    r.kind === "chat"
      ? "Deletes this chat from this browser."
      : live
        ? "This conversation is open in dev mode now. Turn dev mode off first."
        : "Removes this conversation from the list. The CLI's own transcript is kept.";

  return (
    <div
      className="w-full rounded-xl p-3.5 flex items-start gap-4 ui"
      style={{ background: "var(--card)", border: "0.5px solid var(--border)" }}
      title={summaryError ? `Couldn't summarize this conversation: ${summaryError}` : undefined}
    >
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[14px] font-medium truncate" style={{ color: "var(--fg)" }} title={r.title}>{r.title}</span>
          <span className="shrink-0 rounded px-1.5 py-px text-[10.5px]" style={{ background: "var(--surface)", border: "0.5px solid var(--border)", color: "var(--muted)" }}>
            {r.kind === "chat" ? "Chat" : "Dev"}
          </span>
        </div>
        {summarizing ? (
          <div className="mt-2 space-y-1.5 animate-pulse" aria-hidden="true">
            <div className="h-2.5 w-full rounded" style={{ background: "var(--border)" }} />
            <div className="h-2.5 w-2/3 rounded" style={{ background: "var(--border)" }} />
          </div>
        ) : (
          r.summary && (
            <p className="text-[13px] mt-1 leading-normal" style={{ color: "var(--muted)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{r.summary}</p>
          )
        )}
        {privateNote && !summarizing && (
          <p className="text-[11.5px] mt-1" style={{ color: "var(--muted)" }}>Summaries are off in Private mode</p>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-2 text-[11px]" style={{ color: "var(--muted)" }}>
          {bits.map((b, i) => (
            <Fragment key={i}>
              {i > 0 && <span>·</span>}
              <span>{b}</span>
            </Fragment>
          ))}
        </div>
        {summarizing && (
          <div className="mt-1.5 text-[11px]" style={{ color: "var(--muted)" }} role="status">Summarizing…</div>
        )}
      </div>
      <div className="shrink-0 pt-0.5 flex flex-col items-end gap-2">
        {r.kind === "chat" ? <ProviderTrail trail={r.trail} /> : <CliLabel s={r.record} dark={dark} />}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            onClick={() => onResume(r)}
            disabled={blocked !== null}
            title={blocked ?? (r.kind === "chat" ? "Put this chat back on screen" : "Reopen this conversation in dev mode")}
            className="rounded-md px-2 py-0.5 text-[11.5px] font-medium disabled:opacity-50"
            style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
          >
            Resume
          </button>
          {r.record.summary && (
            <button
              onClick={() => onSummarize(r)}
              disabled={summarizing || !canSummarize}
              title={canSummarize ? "Have the model write this title and summary again" : "Connect a model to summarize conversations."}
              className="rounded-md px-2 py-0.5 text-[11.5px] disabled:opacity-50"
              style={{ border: "0.5px solid var(--border)", color: "var(--fg)" }}
            >
              Summarize again
            </button>
          )}
          <DeleteButton title={deleteTitle} disabled={live} onDelete={() => onDelete(r)} />
        </div>
        {blocked && <span className="text-[11px] text-right max-w-[220px]" style={{ color: "var(--muted)" }}>{blocked}</span>}
      </div>
    </div>
  );
}

export function Context({
  active,
  dark,
  summarizer,
  keysReady,
  onResumeChat,
  onResumeDev,
  onChatDeleted,
}: {
  active: ProviderId;
  dark: boolean;
  /** The chat's selected model, for titling and summarizing conversations; null with no model to ask. */
  summarizer: Summarizer | null;
  /** The sign-in check and the account's saved keys have settled. */
  keysReady: boolean;
  /** Puts the chat back on screen. */
  onResumeChat: (s: SavedSession) => void;
  /** Reopens the conversation in dev mode, turning the open session off first when `closeFirst`. */
  onResumeDev: (s: DevSession, opts: { closeFirst: boolean }) => void;
  /** A chat's record was deleted; the tab's current chat may be it. */
  onChatDeleted: (id: string) => void;
}) {
  const [q, setQ] = useState("");
  const [chats, setChats] = useState<SavedSession[]>([]);
  const [dev, setDev] = useState<DevSessionList | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [devError, setDevError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  // The record of the dev session running now, which must not be deleted from under it.
  const hacker = useHacker();
  const liveRecord = hacker.status?.session.open ? hacker.status.session.record : null;
  // The conversation waiting for the user to agree to turn the open dev session off first.
  const [pendingDev, setPendingDev] = useState<DevSession | null>(null);
  // Read by the dialog's buttons, which keep working for the moment it fades out.
  const pendingDevRef = useRef(pendingDev);
  pendingDevRef.current = pendingDev;
  const resumeDev = (s: DevSession) => {
    if (hacker.status?.session.open && liveRecord !== s.id) setPendingDev(s);
    else onResumeDev(s, { closeFirst: false });
  };

  useEffect(() => {
    let gone = false;
    void Promise.allSettled([listSessions(), listDevSessions()]).then(([c, d]) => {
      if (gone) return;
      if (c.status === "fulfilled") setChats(c.value);
      else setChatError(errorText(c.reason));
      if (d.status === "fulfilled") setDev(d.value);
      else setDevError(errorText(d.reason));
      setReady(true);
    });
    return () => {
      gone = true;
    };
  }, []);

  const rows = useMemo(() => {
    const changesOf = (id: string) => dev?.changesBySession[id] ?? [];
    return [...chats.map((s) => chatRow(s, changesOf(s.id))), ...(dev?.sessions ?? []).map((s) => devRow(s, changesOf(s.id)))].sort(
      (a, b) => b.updated - a.updated,
    );
  }, [chats, dev]);

  // Summaries. The page's own lifetime: its requests stop when it closes.
  const [busy, setBusy] = useState<string[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [privateIds, setPrivateIds] = useState<string[]>([]);
  const lifeRef = useRef<AbortController | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const liveRef = useRef(liveRecord);
  liveRef.current = liveRecord;
  const summarizerRef = useRef(summarizer);
  summarizerRef.current = summarizer;
  // Rows tried, or skipped, in this visit: none is tried twice, whatever came of it.
  const handled = useRef(new Set<string>());
  // Rows that went to the model so far, against the limit for a visit.
  const requested = useRef(0);

  useEffect(() => {
    const ctl = new AbortController();
    lifeRef.current = ctl;
    return () => ctl.abort();
  }, []);

  /** Reads the row's text, has the model summarize it, and saves the result on the row's record. */
  const summarize = async (r: Row, signal: AbortSignal): Promise<Outcome> => {
    const make = summarizerRef.current;
    if (!make) throw new Error("No model is connected.");
    let excerpt: string;
    if (r.kind === "chat") {
      excerpt = chatExcerpt(r.record.turns);
    } else {
      const got = await devSessionExcerpt(r.id);
      if (got.blocked) return "private";
      excerpt = got.text ?? "";
    }
    if (!excerpt) return "empty";
    const { title, text } = await make(excerpt, signal);
    if (signal.aborted) return "done";
    if (r.kind === "chat") {
      const summary = { title, text, at: Date.now() };
      await saveSessionSummary(r.id, summary);
      setChats((all) => all.map((s) => (s.id === r.id ? { ...s, summary } : s)));
    } else {
      const { session } = await setDevSessionSummary(r.id, title, text);
      setDev((d) => d && { ...d, sessions: d.sessions.map((s) => (s.id === session.id ? session : s)) });
    }
    return "done";
  };

  /** One row's summary, with the row's states around it. A failure stays on the row, not on the page. */
  const attempt = async (r: Row, signal: AbortSignal, manual: boolean): Promise<Outcome | "failed"> => {
    setBusy((b) => [...b, r.id]);
    setErrors((all) => ({ ...all, [r.id]: "" }));
    setPrivateIds((p) => p.filter((id) => id !== r.id));
    try {
      const outcome = await summarize(r, signal);
      if (signal.aborted) return outcome;
      if (outcome === "private") setPrivateIds((p) => [...p, r.id]);
      else if (outcome === "empty" && manual) setErrors((all) => ({ ...all, [r.id]: "There is no conversation text to summarize." }));
      return outcome;
    } catch (e) {
      if (!signal.aborted) setErrors((all) => ({ ...all, [r.id]: errorText(e) }));
      return "failed";
    } finally {
      // One mark off: a stopped run and the next may overlap on the same row.
      setBusy((b) => {
        const at = b.indexOf(r.id);
        return at < 0 ? b : [...b.slice(0, at), ...b.slice(at + 1)];
      });
    }
  };

  // After the list loads, and once a model is connected: the stale or unsummarized
  // rows, newest first, one at a time. The live dev conversation waits for the
  // dev status, which says which one it is.
  const canSummarize = summarizer !== null;
  const liveKnown = hacker.status !== null || hacker.error !== null;
  useEffect(() => {
    if (!ready || !keysReady || !canSummarize || !liveKnown) return;
    const ctl = new AbortController();
    const wanted = (r: Row) => {
      if (handled.current.has(r.id) || Date.now() - r.updated < RECENT_MS) return false;
      if (r.kind === "dev" && r.id === liveRef.current) return false;
      if (r.kind === "chat" && !r.record.turns.some((t) => t.role === "user")) return false;
      const s = r.record.summary;
      return !s || r.updated > s.at;
    };
    void (async () => {
      while (!ctl.signal.aborted && requested.current < MAX_PER_VISIT) {
        const r = rowsRef.current.find(wanted);
        if (!r) return;
        handled.current.add(r.id);
        const outcome = await attempt(r, ctl.signal, false);
        if (ctl.signal.aborted) {
          // Stopped, not failed: a later run may take it.
          handled.current.delete(r.id);
          return;
        }
        if (outcome === "done" || outcome === "failed") requested.current++;
      }
    })();
    return () => ctl.abort();
  }, [ready, keysReady, canSummarize, liveKnown]);

  const summarizeAgain = (r: Row) => {
    const ctl = lifeRef.current;
    if (ctl) void attempt(r, ctl.signal, true);
  };

  const needle = q.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      !needle ||
      r.title.toLowerCase().includes(needle) ||
      (r.summary ?? "").toLowerCase().includes(needle) ||
      (r.repoName ?? "").toLowerCase().includes(needle),
  );

  const remove = async (r: Row) => {
    if (r.kind === "chat") {
      await deleteSession(r.id);
      setChats((all) => all.filter((s) => s.id !== r.id));
      onChatDeleted(r.id);
    } else {
      setDev(await deleteDevSession(r.id));
    }
  };

  return (
    <div className="relative h-full overflow-y-auto p-6">
      <CornerMark active={active} dark={dark} />
      <div className="relative max-w-[880px] mx-auto">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-[22px] font-semibold ui" style={{ color: "var(--fg)" }}>Context</h1>
          <div className="relative">
            <svg className="absolute left-2.5 top-1/2 -translate-y-1/2" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m21 21-4-4" /></svg>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search conversations" className="w-[180px] rounded-lg pl-8 pr-3 py-1.5 text-[12.5px] ui outline-none" style={{ background: "var(--surface)", color: "var(--fg)", border: "0.5px solid var(--border)" }} />
          </div>
        </div>
        <p className="text-[12px] mt-1.5 mb-5 ui" style={{ color: "var(--muted)" }}>Providers shown oldest to most recent · resumes on the last one used</p>
        {keysReady && !summarizer && (
          <p className="text-[12px] mb-3 ui" style={{ color: "var(--muted)" }}>Connect a model to summarize conversations.</p>
        )}
        {chatError && (
          <p className="text-[12px] mb-3 ui" style={{ color: "var(--muted)" }}>Chats saved in this browser aren't shown: {chatError}</p>
        )}
        {devError && (
          <p className="text-[12px] mb-3 ui" style={{ color: "var(--muted)" }}>Dev mode conversations aren't shown: {devError}</p>
        )}

        <div className="space-y-2.5">
          {filtered.map((r) => (
            <ContextRow
              key={r.id}
              r={r}
              live={r.kind === "dev" && r.id === liveRecord}
              summarizing={busy.includes(r.id)}
              summaryError={errors[r.id] || null}
              privateNote={privateIds.includes(r.id)}
              canSummarize={canSummarize}
              dark={dark}
              onResume={(row) => (row.kind === "chat" ? onResumeChat(row.record) : resumeDev(row.record))}
              onDelete={remove}
              onSummarize={summarizeAgain}
            />
          ))}
          {ready && rows.length === 0 && (
            <div className="text-center py-16 text-[13px] ui" style={{ color: "var(--muted)" }}>No conversations yet.</div>
          )}
          {rows.length > 0 && filtered.length === 0 && (
            <div className="text-center py-16 text-[13px] ui" style={{ color: "var(--muted)" }}>No conversations match “{q}”.</div>
          )}
        </div>
      </div>
      <ModalPresence open={Boolean(pendingDev)}>
        <CloseDevModal
          closing={false}
          onCancel={() => setPendingDev(null)}
          onConfirm={() => {
            const rec = pendingDevRef.current;
            setPendingDev(null);
            if (rec) onResumeDev(rec, { closeFirst: true });
          }}
        />
      </ModalPresence>
    </div>
  );
}
