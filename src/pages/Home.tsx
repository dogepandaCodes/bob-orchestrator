import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { PROVIDERS, type ProviderId } from "../lib/themes";
import type { Turn } from "../lib/useChat";
import { useHacker, type BobChange, type BobRepo, type DevResumeRequest, type DevSession, type Fact, type HackerActResult, type HackerAuth, type HackerCliId } from "../lib/bob";
import { currentSessionId, isStored, saveSession, titleOf, trailOf } from "../lib/sessions";
import { EFFORT_LABEL, type Effort, type ModelOption } from "../lib/providers";
import { ProviderBadge, ProviderMark } from "../components/Logos";
import { CornerMark } from "../components/CornerMark";
import { AccountDial } from "../components/AccountDial";
import { ModelSelector } from "../components/ModelSelector";
import HackerWorkspace from "../components/HackerWorkspace";
import { providerOfSession } from "../lib/sessionProvider";
import HackerLaunch from "../components/HackerLaunch";
import CloseDevModal from "../components/CloseDevModal";
import SessionLock from "../components/SessionLock";
import { chooseSession, termSocket, useTermSession, workspaceKey } from "../lib/term";
import type { AuthState } from "../lib/auth";
import { termAppearance, termThemes } from "../lib/termTheme";
import { loadAgentKeys, rememberChoice } from "../lib/agentKeys";
import { cachedKeys } from "../lib/keys";
import { providerOfCli } from "../../mcp/term/shellTheme.mjs";
import { isResumeRefusal, resumeAuth, whyNotResumable } from "../lib/resumeAuth";
import ModalPresence from "../components/ModalPresence";

/** A chat as autosave will write it: the conversation, under the id it belonged to when it changed. */
interface Unsaved {
  id: string;
  turns: Turn[];
  repo?: { path: string; name: string };
}

function Thinking() {
  return (
    // One line of reply text tall (15px at leading-relaxed), so the reply's card
    // keeps its height when the first words replace the dots.
    <div className="flex gap-1.5 items-center h-6" aria-label="Thinking">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="w-1.5 h-1.5 rounded-full inline-block"
          style={{
            background: "var(--muted)",
            animation: `pulse-bar 1.1s ease-in-out infinite ${i * 0.18}s`,
          }}
        />
      ))}
    </div>
  );
}

/** Compact token counts — 1240 reads as "1.2k". */
function fmtTokens(n?: number): string {
  if (!n) return "0";
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/**
 * Gateways spell one model several ways — `claude-opus-5-5`,
 * `us.anthropic.claude-opus-5-5-20261001-v1:0`, `vertex/claude-opus-5.5@20261001`.
 * Strip what doesn't change which model it is, so only a real swap stands out.
 */
function modelKey(id: string): string {
  return id
    .toLowerCase()
    .replace(/-v\d+(:\d+)?$/, "")
    .replace(/^.*\//, "")
    .replace(/^(?:[a-z_]+\.)+/, "")
    .replace(/@.*$/, "")
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2})$/, "")
    .replace(/\./g, "-");
}

/** The model as the response named it, set against what was asked for. */
function ServedModel({ turn, live }: { turn: Turn; live: boolean }) {
  const { model, served } = turn;
  if (!model) return null;
  if (!served) {
    return live ? <span>{model}</span> : (
      <span title="The response didn't name the model that produced it.">{model} · unconfirmed</span>
    );
  }
  if (modelKey(served) === modelKey(model)) {
    return <span title={`The response names ${served}.`}>{model} ✓</span>;
  }
  return (
    <span style={{ color: "#d97706" }} title="The response names a different model from the one selected.">
      asked for {model} · answered by {served}
    </span>
  );
}

function UsageLine({ turn, live }: { turn: Turn; live: boolean }) {
  const u = turn.usage;
  const counted = Boolean(u && (u.input || u.output));
  if (!counted && !turn.model) return null;
  return (
    <div className="mono text-[10.5px] -mt-0.5 flex flex-wrap gap-x-2" style={{ color: "var(--muted)" }}>
      <ServedModel turn={turn} live={live} />
      {turn.effort && <span>{EFFORT_LABEL[turn.effort].toLowerCase()} effort</span>}
      {counted && u && <span>{fmtTokens(u.input)} in · {fmtTokens(u.output)} out</span>}
      {u?.cacheRead ? <span>{fmtTokens(u.cacheRead)} cached</span> : null}
    </div>
  );
}

/** The one argument worth reading at a glance — `route: "/api/login"`. */
function argsSummary(raw: string): string {
  try {
    const args = JSON.parse(raw || "{}");
    const parts = Object.entries(args).map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
    return parts.join(", ");
  } catch {
    return raw;
  }
}

function prettyArgs(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw || "{}"), null, 2);
  } catch {
    return raw;
  }
}

const fmtMs = (ms?: number) => (ms === undefined ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** The page's view of the Implementer's changes, and the user's two decisions on them. */
interface Changes {
  list: BobChange[];
  reload: () => Promise<void>;
  decide: (id: string, decision: "apply" | "discard") => Promise<void>;
}
const ChangesContext = createContext<Changes | null>(null);

const ROLE_TOOLS: Record<string, string> = { implement_change: "implementer", review_change: "reviewer" };

/** The Bob role behind a call, for the calls that have one. */
function roleOf(fact: Fact): string | null {
  if (fact.trace?.role) return fact.trace.role;
  if (ROLE_TOOLS[fact.tool]) return ROLE_TOOLS[fact.tool];
  if (fact.tool !== "delegate") return null;
  try {
    return String(JSON.parse(fact.args || "{}").role ?? "") || null;
  } catch {
    return null;
  }
}

/** A role call's one argument worth reading — its task, or the change it reviews. */
function taskOf(fact: Fact): string {
  try {
    const args = JSON.parse(fact.args || "{}");
    if (typeof args.task === "string") return args.task;
    if (typeof args.change_id === "string") return `change ${args.change_id}`;
  } catch {
    // fall through
  }
  return argsSummary(fact.args);
}

type Tone = "good" | "warn" | null;
const TONE: Record<string, string> = { good: "#30a46c", warn: "#d97706" };

/** What the role came back with, in a few words. */
function outcomeOf(fact: Fact): { text: string; tone: Tone } | null {
  const t = fact.trace;
  if (!t || fact.status !== "done") return null;
  if (t.change_status === "applied") return { text: "applied to your files", tone: "good" };
  if (t.role === "reviewer" && t.verdict) {
    return t.verdict === "approve" ? { text: "approved", tone: "good" } : { text: "changes requested", tone: "warn" };
  }
  if (t.role === "implementer" && t.files !== undefined) {
    return {
      text: t.files ? `+${t.insertions} −${t.deletions} in ${t.files} file${t.files === 1 ? "" : "s"}` : "no changes",
      tone: null,
    };
  }
  if (t.cited) {
    const failing = t.cited - (t.verified ?? 0);
    return failing
      ? { text: `${failing} of ${t.cited} citations don't hold`, tone: "warn" }
      : { text: `${t.cited} citation${t.cited === 1 ? "" : "s"} checked`, tone: "good" };
  }
  return null;
}

/**
 * The user's decision on a change: it lives only in its own worktree until
 * they apply it. No model can press these — applying is not a tool.
 */
function ChangeActions({ id, round, expect }: { id: string; round?: number; expect?: BobChange["status"] }) {
  const ctx = useContext(ChangesContext);
  const change = ctx?.list.find((c) => c.id === id);
  const [busy, setBusy] = useState<"apply" | "discard" | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef("");

  // A change made, or applied by the orchestrator, moments ago isn't in the
  // list the page last fetched.
  useEffect(() => {
    const key = `${id}:${round}:${expect ?? ""}`;
    if (!ctx || asked.current === key) return;
    if (!change || (round ?? 0) > change.rounds || (expect && change.status !== expect)) {
      asked.current = key;
      void ctx.reload().catch(() => {});
    }
  }, [ctx, id, round, expect, change]);

  if (!ctx) return null;
  const status = change?.status ?? "open";

  const decide = async (decision: "apply" | "discard") => {
    setBusy(decision);
    setError(null);
    try {
      await ctx.decide(id, decision);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(null);
    setConfirmDiscard(false);
  };

  return (
    <div className="ui text-[11.5px] flex flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5" style={{ borderTop: "0.5px solid var(--border)", color: "var(--muted)" }}>
      {status === "applied" ? (
        <span>Applied to your files as uncommitted edits. Review them, then commit.</span>
      ) : status === "discarded" ? (
        <span>Discarded.</span>
      ) : (
        <>
          <span className="mr-auto">
            Change {id} is only in its own worktree. The orchestrator applies it once the reviewer approves, or you can apply it now.
          </span>
          <button
            onClick={() => void decide("apply")}
            disabled={busy !== null}
            className="rounded-md px-2 py-0.5 font-medium disabled:opacity-60"
            style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {busy === "apply" ? "Applying…" : "Apply to my files"}
          </button>
          <button
            onClick={() => (confirmDiscard ? void decide("discard") : setConfirmDiscard(true))}
            onBlur={() => setConfirmDiscard(false)}
            disabled={busy !== null}
            className="rounded-md px-2 py-0.5 disabled:opacity-60"
            style={{ border: "0.5px solid var(--border)", color: confirmDiscard ? "#e5484d" : "var(--fg)" }}
          >
            {busy === "discard" ? "Discarding…" : confirmDiscard ? "Discard for good?" : "Discard"}
          </button>
        </>
      )}
      {error && <span className="w-full" style={{ color: "#e5484d" }}>{error}</span>}
    </div>
  );
}

/**
 * One Bob call, rendered as a tool call rather than as prose. Collapsed it
 * reads as a single line; open, it shows exactly what the model sent and got
 * back — the same bytes that now ground every later reply.
 */
function BobTrace({ fact, actions = false }: { fact: Fact; actions?: boolean }) {
  const [open, setOpen] = useState(false);
  const running = fact.status === "running";
  const failed = fact.status === "error";
  const role = roleOf(fact);
  const outcome = outcomeOf(fact);
  const round = fact.trace?.round;
  const SOURCE: Record<string, string> = { bob: "Bob", scanner: "scanner", git: "git", knowledge: "docs" };
  const who = SOURCE[fact.trace?.source ?? ""] ?? null;
  const state = running
    ? "running…"
    : fact.status === "stopped"
      ? "stopped"
      : [who, failed ? "failed" : null, fmtMs(fact.ms)].filter(Boolean).join(" · ");
  const redactions = fact.trace?.redactions ?? 0;

  return (
    <div
      className="mono text-[11.5px] rounded-lg overflow-hidden"
      style={{ background: "var(--surface)", border: "0.5px solid var(--border)", color: "var(--fg)" }}
    >
      <button
        onClick={() => setOpen((o) => !o)}
        disabled={running}
        aria-expanded={open}
        className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left disabled:cursor-default"
      >
        {running ? (
          <span
            className="w-3 h-3 shrink-0 rounded-full"
            style={{ border: "1.5px solid var(--muted)", borderTopColor: "transparent", animation: "spin-slow 0.9s linear infinite" }}
          />
        ) : (
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={failed ? "#e5484d" : "var(--muted)"} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
            <path d="M8 6l-6 6 6 6M16 6l6 6-6 6" />
          </svg>
        )}
        <span className="font-semibold shrink-0">
          {role ? `Bob · ${role}` : fact.tool}
          {role && round && round > 1 ? ` · round ${round}` : ""}
        </span>
        <span className="truncate min-w-0" style={{ color: "var(--muted)" }}>{role ? taskOf(fact) : argsSummary(fact.args)}</span>
        {outcome && (
          <span className="ml-auto shrink-0 pl-2" style={{ color: outcome.tone ? TONE[outcome.tone] : "var(--muted)" }}>{outcome.text}</span>
        )}
        <span className={`${outcome ? "" : "ml-auto "}shrink-0 pl-2`} style={{ color: failed ? "#e5484d" : "var(--muted)" }}>{state}</span>
        {!running && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" strokeWidth="2.4" strokeLinecap="round" className="shrink-0" style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 150ms ease" }}>
            <path d="M6 9l6 6 6-6" />
          </svg>
        )}
      </button>
      {open && (
        <div className="px-2.5 pb-2.5 pt-2 flex flex-col gap-2" style={{ borderTop: "0.5px solid var(--border)" }}>
          <div>
            <div className="ui text-[10px] uppercase tracking-wide mb-1" style={{ color: "var(--muted)" }}>Arguments</div>
            <pre className="whitespace-pre-wrap break-words">{prettyArgs(fact.args)}</pre>
          </div>
          <div>
            <div className="ui text-[10px] uppercase tracking-wide mb-1" style={{ color: "var(--muted)" }}>Result</div>
            <pre className="whitespace-pre-wrap break-words max-h-[280px] overflow-y-auto" style={{ color: failed ? "#e5484d" : "var(--fg)" }}>
              {fact.result ?? "(none)"}
            </pre>
          </div>
          {fact.trace && (
            <div className="ui text-[10.5px] flex flex-wrap gap-x-2" style={{ color: "var(--muted)" }}>
              {fact.trace.security && <span>{fact.trace.security} security</span>}
              {redactions > 0 && <span>{redactions} value{redactions === 1 ? "" : "s"} redacted</span>}
              {fact.trace.blocked && <span>blocked</span>}
              {fact.trace.source === "bob" && fact.trace.tool_calls !== undefined && (
                <span>{fact.trace.tool_calls} Bob tool call{fact.trace.tool_calls === 1 ? "" : "s"}</span>
              )}
              {fact.trace.session_costs !== undefined && (
                <span>
                  Bob cost {fact.trace.session_costs.toFixed(3)}
                  {fact.trace.round && fact.trace.round > 1 ? " so far" : ""}
                </span>
              )}
              {fact.trace.total_tokens ? <span>{fmtTokens(fact.trace.total_tokens)} Bob tokens</span> : null}
              {fact.trace.task_id && <span>task {fact.trace.task_id.slice(0, 8)}</span>}
            </div>
          )}
        </div>
      )}
      {actions && fact.trace?.change_id && <ChangeActions id={fact.trace.change_id} round={round} expect={fact.trace.change_status} />}
    </div>
  );
}

type Piece = { kind: "text"; key: string; text: string } | { kind: "fact"; key: string; fact: Fact };

/** The reply's text cut at each call, so every trace sits where it happened. */
function interleave(text: string, facts: Fact[]): Piece[] {
  const out: Piece[] = [];
  const push = (from: number, to: number) => {
    const chunk = text.slice(from, to).replace(/^\n+|\n+$/g, "");
    if (chunk) out.push({ kind: "text", key: `t${from}`, text: chunk });
  };
  let from = 0;
  for (const fact of facts) {
    const at = Math.min(Math.max(fact.at, from), text.length);
    push(from, at);
    out.push({ kind: "fact", key: fact.id, fact });
    from = at;
  }
  push(from, text.length);
  return out;
}

function Bubble({ turn, streaming }: { turn: Turn; streaming: boolean }) {
  if (turn.role === "assistant") {
    const facts = turn.facts ?? [];
    // Waiting on the model, not on Bob: nothing written since the last call.
    const since = facts.length ? facts[facts.length - 1].at : 0;
    const waiting = streaming && !facts.some((f) => f.status === "running") && turn.text.length <= since;
    // A change's buttons sit on its latest trace — after the last review, not between rounds.
    const latest = new Map<string, string>();
    for (const f of facts) if (f.status === "done" && f.trace?.change_id) latest.set(f.trace.change_id, f.id);
    const actionsFor = (f: Fact) => Boolean(f.trace?.change_id) && latest.get(f.trace!.change_id!) === f.id;
    return (
      <div className="flex gap-2.5 items-start" style={{ maxWidth: "82%" }}>
        <div className="mt-0.5"><ProviderBadge id={turn.provider} size={28} /></div>
        <div className="min-w-0 flex flex-col gap-2">
          {turn.error ? (
            <>
              {facts.map((f) => <BobTrace key={f.id} fact={f} actions={actionsFor(f)} />)}
              <div
                className="ui text-[12.5px] leading-relaxed rounded-lg px-3 py-2"
                style={{ background: "color-mix(in srgb, #e5484d 12%, transparent)", color: "#e5484d", border: "0.5px solid color-mix(in srgb, #e5484d 35%, transparent)" }}
              >
                {turn.text}
              </div>
            </>
          ) : (
            // The reply gets a card of its own, as the user's message has its
            // bubble: a lighter shade than the page, so it reads as a unit, with
            // Bob's traces a tint darker inside it. self-start sizes it to what
            // it holds — stretched, it took the width of the model line below.
            <div
              className="self-start max-w-full rounded-2xl px-3.5 py-2.5 flex flex-col gap-2"
              style={{ background: "var(--card)", border: "0.5px solid var(--border)" }}
            >
              {interleave(turn.text, facts).map((p) =>
                p.kind === "fact" ? (
                  <BobTrace key={p.key} fact={p.fact} actions={actionsFor(p.fact)} />
                ) : (
                  <div key={p.key} className="conv text-[15px] leading-relaxed whitespace-pre-wrap" style={{ color: "var(--fg)" }}>
                    {p.text}
                  </div>
                ),
              )}
              {waiting && <Thinking />}
            </div>
          )}
          {!turn.error && <UsageLine turn={turn} live={streaming} />}
          {turn.note && (
            <div className="ui text-[11px] -mt-1 italic" style={{ color: "var(--muted)" }}>{turn.note}</div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-2.5 items-start self-end flex-row-reverse" style={{ maxWidth: "78%" }}>
      <div className="mt-0.5 w-7 h-7 rounded-full inline-flex items-center justify-center text-[11px] font-semibold ui shrink-0" style={{ background: "var(--surface)", color: "var(--fg)" }}>You</div>
      <div className="conv text-[15px] leading-relaxed rounded-2xl px-3.5 py-2 whitespace-pre-wrap" style={{ background: "var(--user-bubble)", color: "var(--user-bubble-fg)" }}>
        {turn.text}
      </div>
    </div>
  );
}

// Neutral placeholder — showing a real provider mark here would imply a
// selection the user has not made.
function EmptyConnect({ onConnect, onConnectIca }: { onConnect: () => void; onConnectIca: () => void }) {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center ui">
      <div
        className="w-16 h-16 rounded-full mb-5 inline-flex items-center justify-center"
        style={{ border: "1.5px dashed var(--border)", color: "var(--muted)" }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
      </div>
      <h2 className="text-[19px] font-semibold conv" style={{ color: "var(--fg)" }}>No AI connected yet</h2>
      <p className="text-[13px] mt-2 mb-5 max-w-[320px]" style={{ color: "var(--muted)" }}>
        Add an API key to start. You can connect more than one and switch between
        them without losing the thread.
      </p>
      <div className="flex items-center gap-2">
        <button onClick={onConnectIca} className="rounded-lg px-4 py-2 text-[13px] font-medium" style={{ background: "var(--surface)", color: "var(--fg)", border: "0.5px solid var(--border)" }}>Connect via ICA</button>
        <button onClick={onConnect} className="rounded-lg px-4 py-2 text-[13px] font-medium" style={{ background: "var(--accent)", color: "var(--accent-fg)" }}>Connect an AI</button>
      </div>
    </div>
  );
}

/** Signed out, with nothing on screen: chat needs an account, since the keys live there. */
function SignInScreen({ loading, onSignIn }: { loading: boolean; onSignIn: () => void }) {
  // While the stored session is being checked, show nothing rather than a sign-in prompt that may vanish.
  if (loading) return <div className="h-full" />;
  return (
    <div className="h-full flex flex-col items-center justify-center text-center ui">
      <div
        className="w-16 h-16 rounded-full mb-5 inline-flex items-center justify-center"
        style={{ border: "1.5px dashed var(--border)", color: "var(--muted)" }}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" /><path d="M10 17l5-5-5-5" /><path d="M15 12H3" /></svg>
      </div>
      <h2 className="text-[19px] font-semibold conv" style={{ color: "var(--fg)" }}>Sign in to chat</h2>
      <p className="text-[13px] mt-2 mb-5 max-w-[340px]" style={{ color: "var(--muted)" }}>
        Your API keys are saved to your account, encrypted, and used from the app's server, so the chat needs you signed in.
      </p>
      <button onClick={onSignIn} className="rounded-lg px-4 py-2 text-[13px] font-medium" style={{ background: "var(--accent)", color: "var(--accent-fg)" }}>
        Sign in
      </button>
    </div>
  );
}

function EmptyThread({ active }: { active: ProviderId }) {
  return (
    <div className="h-full flex flex-col items-center justify-center text-center ui">
      <div className="opacity-30 mb-4"><ProviderBadge id={active} size={52} /></div>
      <p className="text-[13.5px]" style={{ color: "var(--muted)" }}>
        Talking to {PROVIDERS[active].name}. Ask anything.
      </p>
    </div>
  );
}

type Hacker = ReturnType<typeof useHacker>;

/** The switch beside the composer that hands the conversation to terminals. */
function DevToggle({ hacker, provider, dark, onOpen }: { hacker: Hacker; provider: ProviderId; dark: boolean; onOpen: () => void }) {
  const s = hacker.status;
  const any = s ? Object.values(s.clis).some((c) => c.installed) : false;
  const why = !s
    ? "Checking dev mode…"
    : !any
      ? "Dev mode runs a coding CLI, and none is installed: npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code"
      : "Turn on dev mode: the orchestrator's own CLI and its Bob team, each in a terminal pane";
  return (
    <button
      role="switch"
      aria-checked={false}
      title={why}
      disabled={!any || hacker.busy !== null}
      onClick={onOpen}
      className="ui shrink-0 inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors hover:opacity-90 disabled:opacity-50"
      style={{ background: "var(--surface)", border: "0.5px solid var(--border)", color: "var(--fg)" }}
    >
      <ProviderMark id={provider} size={14} dark={dark} />
      Dev mode
      <span className="text-[11.5px] font-normal" style={{ color: "var(--muted)" }}>Off</span>
      <span className="relative inline-block w-8 h-[18px] rounded-full shrink-0" style={{ background: "var(--border)" }}>
        <span className="absolute top-[3px] w-3 h-3 rounded-full" style={{ left: "3px", background: "var(--card)" }} />
      </span>
    </button>
  );
}

/**
 * The Implementer's open changes, for dev mode's Changes drawer. The
 * orchestrator applies what the reviewer approves; Apply and Discard here cover
 * the rest. It makes changes this page didn't ask for, so the page re-reads
 * the list every few seconds while dev mode is open, drawer or not.
 */
function ChangeList() {
  const ctx = useContext(ChangesContext);
  // Opens fresh; Home's poll keeps it so. Keyed on `reload`, which stays put, not on `ctx`, which changes with every list read.
  const reload = ctx?.reload;
  useEffect(() => {
    void reload?.().catch(() => {});
  }, [reload]);
  const open = (ctx?.list ?? []).filter((c) => c.status === "open");
  if (open.length === 0) {
    return (
      <p className="ui text-[12.5px] leading-relaxed" style={{ color: "var(--muted)" }}>
        No open changes. When the Implementer makes one, it waits here in its own worktree until the orchestrator applies it after review, or you apply or discard it.
      </p>
    );
  }
  return (
    <>
      {open.map((c) => (
        <div key={c.id} className="ui rounded-xl overflow-hidden" style={{ background: "var(--card)", border: "0.5px solid var(--border)" }}>
          <div className="px-3 py-2 flex items-baseline gap-2">
            <span className="text-[13px] truncate flex-1" style={{ color: "var(--fg)" }} title={c.task}>
              {c.task.replace(/\s+/g, " ")}
            </span>
            <span className="text-[11.5px] shrink-0" style={{ color: c.review?.verdict === "approve" ? TONE.good : "var(--muted)" }}>
              {c.review?.verdict === "approve" ? "approved" : c.review?.verdict ? "changes requested" : "not reviewed"} · round {c.rounds}
            </span>
          </div>
          <ChangeActions id={c.id} round={c.rounds} />
        </div>
      ))}
    </>
  );
}

export function Home({
  active,
  theme,
  connected,
  dark,
  turns,
  streaming,
  models,
  model,
  onModelChange,
  efforts,
  effort,
  onEffortChange,
  onSend,
  onStop,
  onSwitch,
  onConnect,
  onConnectIca,
  changes = [],
  onReloadChanges,
  onDecideChange,
  repo,
  onOpenRepo,
  onSelectRepo,
  onNewChat,
  devResume = null,
  onDevResumeHandled,
  onDevProvider,
  onTransition,
  onReleaseHold,
  onWorkspaceShown,
  onWorkspaceHidden,
  auth,
  keysReady,
  onSignIn,
  signingIn = false,
}: {
  /** Null until the user connects something — no provider is preselected. */
  active: ProviderId | null;
  /** Concrete provider used for styling; the app always renders some theme. */
  theme: ProviderId;
  connected: ProviderId[];
  dark: boolean;
  turns: Turn[];
  streaming: boolean;
  models: ModelOption[];
  model: string;
  onModelChange: (id: string) => void;
  /** Levels the current model accepts; null hides the picker. */
  efforts: Effort[] | null;
  /** Always one of `efforts` when the picker is shown. */
  effort: Effort | undefined;
  onEffortChange: (e: Effort) => void;
  onSend: (text: string) => void;
  onStop: () => void;
  onSwitch: (id: ProviderId) => void;
  onConnect: () => void;
  onConnectIca: () => void;
  /** The Implementer's changes, for the Apply and Discard buttons on its traces. */
  changes?: BobChange[];
  onReloadChanges?: () => Promise<void>;
  onDecideChange?: (id: string, decision: "apply" | "discard") => Promise<void>;
  /** The folder Bob works in; shown by the composer, chosen on the Bob page. */
  repo?: BobRepo;
  onOpenRepo?: () => void;
  /** Switches Bob to another folder, as the Bob page does. */
  onSelectRepo?: (path: string) => Promise<void>;
  /** Starts a fresh chat: the one on screen stays saved. */
  onNewChat: () => void;
  /** A dev-mode conversation the Context page asked to reopen, with the overlay held since its click; handed over once. */
  devResume?: DevResumeRequest | null;
  onDevResumeHandled?: () => void;
  /** The provider behind the open dev session, null once it is closed or has none; the app wears its theme. */
  onDevProvider?: (provider: ProviderId | null) => void;
  /** Holds the transition overlay during an async operation such as opening dev mode; `token` carries on the hold a resume began. */
  onTransition?: (provider: ProviderId, task: () => Promise<boolean>, opts?: { token?: number }) => Promise<boolean>;
  /** Fades out the hold a resume began, when it ends without a task; resolves once it is gone. */
  onReleaseHold?: (token: number) => Promise<void>;
  /** Notifies that the workspace is open and ready to be shown. */
  onWorkspaceShown?: () => void;
  /** Notifies that no workspace is open, so a session opened next is the one to wait for. */
  onWorkspaceHidden?: () => void;
  auth: AuthState;
  /** The account's connections have loaded (false while signed out or loading). */
  keysReady: boolean;
  /** Opens sign-in, saying why; `then` runs once signed in. */
  onSignIn: (reason?: string, then?: () => void) => void;
  /** The sign-in dialog is open: it replaces dev mode's lock card rather than stacking on it. */
  signingIn?: boolean;
}) {
  const [draft, setDraft] = useState("");

  // Saves the conversation on screen to this browser, 400 ms after each
  // change. The id is the tab's current one, read when the change happens, so
  // a reload keeps writing to the same record. A save still waiting is written
  // at once, under its own id, when the chat is cleared or replaced, when the
  // page is left, and on `pagehide` (a reload or closed tab). Turns that were
  // restored from a record, or already written, are not saved again: viewing or
  // resuming a chat leaves its `updated` and `repo` alone.
  const [saved, setSaved] = useState<{ ok: boolean; at: number; why?: string } | null>(null);
  const unsaved = useRef<Unsaved | null>(null);
  const write = useCallback((snap: Unsaved) => {
    const now = Date.now();
    saveSession({
      id: snap.id,
      kind: "chat",
      title: titleOf(snap.turns),
      created: now, // the stored record's `created` wins when there is one
      updated: now,
      trail: trailOf(snap.turns),
      repo: snap.repo,
      turns: snap.turns,
    })
      .then(() => setSaved({ ok: true, at: Date.now() }))
      .catch((e) => setSaved({ ok: false, at: Date.now(), why: e instanceof Error ? e.message : String(e) }));
  }, []);
  const flush = useCallback(() => {
    const snap = unsaved.current;
    unsaved.current = null;
    if (snap) write(snap);
  }, [write]);
  useEffect(() => {
    if (turns.length === 0) {
      flush();
      return;
    }
    const id = currentSessionId();
    if (unsaved.current && unsaved.current.id !== id) flush();
    if (isStored(turns)) return;
    const snap: Unsaved = { id, turns, repo: repo ? { path: repo.path, name: repo.name } : undefined };
    unsaved.current = snap;
    const timer = window.setTimeout(() => {
      if (unsaved.current !== snap) return;
      unsaved.current = null;
      write(snap);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [turns, repo, flush, write]);
  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  const changesCtx = useMemo<Changes | null>(
    () => (onReloadChanges && onDecideChange ? { list: changes, reload: onReloadChanges, decide: onDecideChange } : null),
    [changes, onReloadChanges, onDecideChange],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Dev mode hands the conversation to the orchestrator's own CLI, in
  // terminals on this page; the host pushes the session as it changes.
  const hacker = useHacker();
  const [launching, setLaunching] = useState(false);
  // The dev conversation the launcher is reopening, when it is.
  const [resuming, setResuming] = useState<{ rec: DevSession; reason?: string } | null>(null);
  const closeLauncher = () => {
    setLaunching(false);
    setResuming(null);
  };
  // The host's word over the WebSocket, once heard, decides; the HTTP status only until then.
  const live = useTermSession(Boolean(hacker.status?.session.open) || hacker.busy === "open" || Boolean(termSocket.session?.open));
  const session = chooseSession(live, hacker.status?.session);
  // The app wears the open session's provider. Nothing is reported until the
  // session is known, and nothing on unmount: this page is left for the others
  // while the session stays open.
  const sessionKnown = live !== null || hacker.status !== null;
  const sessionProvider = session.open ? providerOfSession(session) : null;
  useEffect(() => {
    if (sessionKnown) onDevProvider?.(sessionProvider);
  }, [sessionKnown, sessionProvider, onDevProvider]);
  useEffect(() => {
    if (session.open) onWorkspaceShown?.();
    else onWorkspaceHidden?.();
  }, [session.open, onWorkspaceShown, onWorkspaceHidden]);
  // A model or effort typed into Claude Code's or Codex's pane (`/model`, `/effort`) reaches the toolbar as a
  // new frame of the same session; it is remembered for the next start as a toolbar pick is. Not
  // the first frame of a session, nor a new session's or a resumed one's.
  const sessionKey = session.open ? workspaceKey(session) : null;
  const liveCli = session.open ? (session.cli ?? null) : null;
  const liveKind = session.open ? (session.auth?.kind ?? null) : null;
  const liveModel = session.open ? (session.auth?.model ?? null) : null;
  const liveEffort = session.open ? (session.auth?.effort ?? null) : null;
  const lastChoice = useRef<{ key: string; model: string | null; effort: string | null } | null>(null);
  useEffect(() => {
    const before = lastChoice.current;
    lastChoice.current = sessionKey ? { key: sessionKey, model: liveModel, effort: liveEffort } : null;
    if (!before || before.key !== sessionKey || !liveCli || !liveKind) return;
    if (before.model !== liveModel || before.effort !== liveEffort) {
      rememberChoice(liveCli, liveKind, { model: liveModel ?? undefined, effort: liveEffort });
    }
  }, [sessionKey, liveCli, liveKind, liveModel, liveEffort]);
  // The orchestrator applies changes on its own, and the workspace reads this list
  // for its open count and to refresh the knowledge graph at once, so re-read it
  // while dev mode is open, whether or not the Changes drawer is. Not while hidden.
  useEffect(() => {
    if (!session.open || !onReloadChanges) return;
    const tick = () => {
      if (!document.hidden) void onReloadChanges().catch(() => {});
    };
    tick();
    const t = window.setInterval(tick, 4000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [session.open, onReloadChanges]);
  // Set once this page is gone, so a flow that outlives it does not act on it.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Dev mode's terminals follow the app, light or dark. The host gets the
  // colours too, before Dev mode opens, so programs start out matching.
  const termColours = useMemo(() => termThemes(theme, dark), [theme, dark]);
  useEffect(() => termSocket.setAppearance(termAppearance(termColours)), [termColours]);
  const openChanges = (changes ?? []).filter((c) => c.status === "open").length;
  const appliedChanges = (changes ?? []).filter((c) => c.status === "applied").length;

  const signedIn = auth.status === "signedIn";
  // Dev mode needs a session whenever sign-in is set up. One that ends leaves
  // the workspace on screen, locked: inert, and typing dropped before the host.
  const devAllowed = signedIn || auth.status === "unconfigured";
  useEffect(() => termSocket.setLocked(!devAllowed), [devAllowed]);
  const openLauncher = () => {
    hacker.setError(null);
    setResuming(null);
    if (devAllowed) setLaunching(true);
    else onSignIn("Sign in to start dev mode.", () => setLaunching(true));
  };

  const runTaskWithTransition = useMemo(() => {
    return onTransition ?? ((_provider: ProviderId, task: () => Promise<boolean>, _opts?: { token?: number }) => task());
  }, [onTransition]);

  // Reopens a past dev conversation directly with its stored credentials, or prompts for sign-in.
  // With the `token` of the hold begun at the click, it runs inside that overlay. A launcher it
  // needs waits for the overlay to fade out, then fades in.
  const openDevConversation = useCallback(
    async (rec: DevSession, shouldCloseFirst = false, token?: number) => {
      hacker.setError(null);
      const provider = providerOfCli(rec.cli, rec.auth.model) ?? theme;
      const after: { signIn?: { rec: DevSession; reason: string } } = {};
      const ok = await runTaskWithTransition(provider, async () => {
        if (shouldCloseFirst) {
          const closed = await hacker.close();
          if (!closed.ok) return false;
        }
        if (repo && rec.repo !== repo.path) {
          try {
            await onSelectRepo?.(rec.repo);
          } catch (e) {
            hacker.setError(e instanceof Error ? e.message : String(e));
            return false;
          }
        }
        if (!rec.resumable) {
          hacker.setError(whyNotResumable(rec));
          return false;
        }
        const storedKeys = loadAgentKeys(cachedKeys());
        const freshStatus = await hacker.refresh();
        const cliSpec = (freshStatus ?? hacker.status)?.clis[rec.cli];
        const authRes = resumeAuth(rec, storedKeys, cliSpec);
        if (!authRes.ok) {
          hacker.setError(null);
          after.signIn = { rec, reason: authRes.message };
          return false;
        }
        const openRes = await hacker.open(rec.cli, authRes.auth, rec.id);
        if (openRes.ok) {
          return true;
        }
        const err = openRes.error ?? "";
        if (isResumeRefusal(err)) {
          hacker.setError(err);
          return false;
        }
        hacker.setError(null);
        after.signIn = { rec, reason: err || "Sign in to resume." };
        return false;
      }, { token });
      if (after.signIn && mounted.current) {
        setResuming(after.signIn);
        setLaunching(true);
      }
      return ok;
    },
    [hacker, repo, onSelectRepo, runTaskWithTransition, theme],
  );

  // Runs `next` once the hold begun at the click, if there is one, has faded out.
  const afterRelease = (token: number | undefined, next: () => void) => {
    if (!token) {
      next();
      return;
    }
    void (onReleaseHold?.(token) ?? Promise.resolve()).then(() => {
      if (mounted.current) next();
    });
  };

  const resume = (rec: DevSession, closeFirst: boolean, token?: number) => {
    if (devAllowed) void openDevConversation(rec, closeFirst, token);
    else afterRelease(token, () => onSignIn("Sign in to resume dev mode.", () => void openDevConversation(rec, closeFirst)));
  };

  const handleLaunchOpen = useCallback(
    async (cli: HackerCliId, auth: HackerAuth, resumeId?: string): Promise<HackerActResult> => {
      const provider = providerOfCli(cli, auth.model) ?? theme;
      let result: HackerActResult = { ok: true };
      await runTaskWithTransition(provider, async () => {
        result = await hacker.open(cli, auth, resumeId);
        return result.ok;
      });
      return result;
    },
    [hacker, runTaskWithTransition, theme],
  );

  // A conversation asked for from the Context page, whose overlay has been held
  // since the click. Once the host's status is known: the open session either
  // is that conversation, and the workspace shows it, or it is turned off first
  // (the user confirmed on Context) or the user is asked to close it
  // (`pendingResume`); with none open, direct resume reopens it, in its own
  // repo. Every way out but the reopen releases the hold.
  const [pendingResume, setPendingResume] = useState<DevSession | null>(null);
  const liveRecord = session.record;
  useEffect(() => {
    if (!devResume) return;
    const { rec, closeFirst, token } = devResume;
    if (!hacker.status) {
      if (hacker.error) {
        onDevResumeHandled?.();
        void onReleaseHold?.(token);
      }
      return;
    }
    onDevResumeHandled?.();
    if (session.open && liveRecord === rec.id) {
      void onReleaseHold?.(token);
      return;
    }
    if (session.open && !closeFirst) {
      afterRelease(token, () => setPendingResume(rec));
      return;
    }
    resume(rec, session.open, token);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per request, when the status arrives
  }, [devResume, hacker.status, hacker.error]);
  // A session that ends some other way leaves nothing to ask about.
  useEffect(() => {
    if (!session.open) setPendingResume(null);
  }, [session.open]);
  // Turns the open session off and resumes inside the transition overlay.
  const closeAndResume = () => {
    const rec = pendingResume;
    if (!rec || hacker.busy === "close") return;
    setPendingResume(null);
    resume(rec, true);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns]);

  // Grow the composer with its content. `rows={1}` alone pins it to one line,
  // which left the max-height below unreachable.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft]);

  function submit() {
    const text = draft.trim();
    if (!text || streaming) return;
    setDraft("");
    onSend(text);
  }

  if (session.open) {
    return (
      <ChangesContext.Provider value={changesCtx}>
        <div className="relative h-full">
        <div className="h-full" inert={!devAllowed}>
        <HackerWorkspace
          // A new session gets new terminals, not the last one's screens under the same pane ids.
          key={workspaceKey(session)}
          session={session}
          themes={termColours}
          closing={hacker.busy === "close"}
          onTurnOff={() => void hacker.close()}
          switching={hacker.busy === "model"}
          onChange={(change) =>
            void hacker.setModelEffort(change).then((now) => {
              // What the CLI is on now, since a new model can change the effort.
              if (now?.auth && session.cli) rememberChoice(session.cli, now.auth.kind, { model: now.auth.model ?? undefined, effort: now.auth.effort });
            })
          }
          error={hacker.error}
          changes={<ChangeList />}
          changeCount={openChanges}
          appliedCount={appliedChanges}
        />
        </div>
        {auth.status === "signedOut" && !signingIn && (
          <SessionLock lost={auth.lost} onSignIn={() => onSignIn("Dev mode is still running. Sign in again to continue.")} />
        )}
        <ModalPresence open={Boolean(pendingResume)}>
          <CloseDevModal
            closing={hacker.busy === "close"}
            onCancel={() => setPendingResume(null)}
            onConfirm={closeAndResume}
          />
        </ModalPresence>
        </div>
      </ChangesContext.Provider>
    );
  }

  if (!signedIn && turns.length === 0) {
    return (
      <div className="relative h-full flex flex-col">
        <CornerMark active={theme} dark={dark} />
        <div className="relative flex-1 overflow-y-auto p-6">
          <SignInScreen loading={auth.status === "loading"} onSignIn={() => onSignIn()} />
          {auth.status !== "loading" && (
            <div className="absolute bottom-6 inset-x-0 flex justify-center">
              <DevToggle hacker={hacker} provider={theme} dark={dark} onOpen={openLauncher} />
            </div>
          )}
        </div>
        {hacker.error && !launching && (
          <p className="ui text-[12px] px-6 pb-4 text-center" style={{ color: "#e5484d" }}>{hacker.error}</p>
        )}
        <ModalPresence open={launching}>
          <HackerLaunch
            hacker={hacker}
            active={null}
            resume={resuming?.rec}
            reason={resuming?.reason}
            onOpen={resuming ? handleLaunchOpen : undefined}
            onClose={closeLauncher}
          />
        </ModalPresence>
      </div>
    );
  }

  // Nothing selected — nothing to send to, and no account row to show.
  if (!active || connected.length === 0) {
    return (
      <div className="relative h-full flex flex-col">
        <CornerMark active={theme} dark={dark} />
        <div className="relative flex-1 overflow-y-auto p-6">
          {keysReady || !signedIn ? (
            <EmptyConnect onConnect={onConnect} onConnectIca={onConnectIca} />
          ) : (
            <p className="h-full flex items-center justify-center text-[13px] ui" style={{ color: "var(--muted)" }}>
              Loading your connections…
            </p>
          )}
          {/* Dev mode needs no chat provider: its CLI signs in on its own. */}
          <div className="absolute bottom-6 inset-x-0 flex justify-center">
            <DevToggle hacker={hacker} provider={active ?? theme} dark={dark} onOpen={openLauncher} />
          </div>
        </div>
        {hacker.error && !launching && (
          <p className="ui text-[12px] px-6 pb-4 text-center" style={{ color: "#e5484d" }}>{hacker.error}</p>
        )}
        <ModalPresence open={launching}>
          <HackerLaunch
            hacker={hacker}
            active={null}
            resume={resuming?.rec}
            reason={resuming?.reason}
            onOpen={resuming ? handleLaunchOpen : undefined}
            onClose={closeLauncher}
          />
        </ModalPresence>
      </div>
    );
  }

  return (
    <ChangesContext.Provider value={changesCtx}>
    <div className="relative h-full flex flex-col">
      {active === "gemini" && (
        <div className="pointer-events-none absolute inset-0" style={{ background: PROVIDERS[active].dark.glow }} />
      )}
      <CornerMark active={active} dark={dark} />
      <ModalPresence open={launching}>
        <HackerLaunch
          hacker={hacker}
          active={active}
          chatModel={model}
          chatEffort={effort}
          resume={resuming?.rec}
          reason={resuming?.reason}
          onOpen={resuming ? handleLaunchOpen : undefined}
          onClose={closeLauncher}
        />
      </ModalPresence>

      <div ref={scrollRef} className="relative flex-1 overflow-y-auto p-6">
        {turns.length === 0 ? (
          <EmptyThread active={active} />
        ) : (
          <div className="max-w-[880px] mx-auto flex flex-col gap-3.5">
            {turns.map((t, i) => (
              <div key={t.id} className="flex flex-col">
                <Bubble turn={t} streaming={streaming && i === turns.length - 1} />
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="relative px-6 py-4" style={{ borderTop: "0.5px solid var(--border)" }}>
        <div className="max-w-[880px] mx-auto">
          {!signedIn ? (
            <div
              className="rounded-2xl px-4 py-3 ui flex items-center justify-between gap-3"
              style={{ background: "var(--card)", border: "0.5px solid var(--border)" }}
            >
              <span className="text-[13.5px]" style={{ color: "var(--muted)" }}>
                {auth.lost ? "Your session ended. Sign in to keep chatting." : "Sign in to keep chatting."}
              </span>
              <button
                onClick={() => onSignIn()}
                className="shrink-0 rounded-lg px-3.5 py-1.5 text-[13px] font-medium"
                style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
              >
                Sign in
              </button>
            </div>
          ) : (
          <div
            className="rounded-2xl px-4 py-3 ui flex items-end gap-2"
            style={{
              background: active === "chatgpt" ? "var(--surface)" : "var(--card)",
              border: active === "claude" ? "none" : "0.5px solid var(--border)",
            }}
          >
            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={`Message ${PROVIDERS[active].name}`}
              className="flex-1 block bg-transparent outline-none resize-none conv text-[15px] leading-6 py-1 max-h-[160px] overflow-y-auto"
              style={{ color: "var(--fg)" }}
            />
            {streaming ? (
              <button
                onClick={onStop}
                aria-label="Stop generating"
                className="shrink-0 w-8 h-8 rounded-full inline-flex items-center justify-center transition-opacity hover:opacity-80"
                style={{ background: "var(--surface)", color: "var(--fg)", border: "0.5px solid var(--border)" }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2.5" /></svg>
              </button>
            ) : (
              <button
                onClick={submit}
                disabled={draft.trim().length === 0}
                aria-label="Send"
                className="shrink-0 w-8 h-8 rounded-full inline-flex items-center justify-center transition-opacity disabled:opacity-30"
                style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
              </button>
            )}
          </div>
          )}
          <div className="flex items-center justify-between mt-3 gap-3">
            <AccountDial
              connected={connected}
              active={active}
              locked={streaming}
              onSwitch={onSwitch}
              onAdd={onConnect}
            />
            <div className="flex items-center gap-2 min-w-0">
              {turns.length > 0 && (
                <button
                  onClick={onNewChat}
                  disabled={streaming}
                  title={streaming ? "Stop the reply first." : "Start a new chat. This one stays in Context."}
                  className="ui shrink-0 rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors hover:opacity-90 disabled:opacity-50"
                  style={{ background: "var(--surface)", border: "0.5px solid var(--border)", color: "var(--fg)" }}
                >
                  New chat
                </button>
              )}
              <DevToggle hacker={hacker} provider={active ?? theme} dark={dark} onOpen={openLauncher} />
              {saved && (
                <span
                  className="ui shrink-0 inline-flex items-center gap-1 text-[11.5px]"
                  style={{ color: saved.ok ? "var(--muted)" : "#e2a336" }}
                  title={
                    saved.ok
                      ? `Saved in this browser at ${new Date(saved.at).toLocaleTimeString()}`
                      : `Couldn't save this chat: ${saved.why}`
                  }
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                    <path d={saved.ok ? "M5 12l5 5L20 7" : "M12 8v5M12 16h.01"} />
                  </svg>
                  {saved.ok ? "Saved" : "Not saved"}
                </span>
              )}
              {repo && (
                <button
                  onClick={onOpenRepo}
                  title={`Bob works in ${repo.display}. Change it on the Bob page.`}
                  className="ui min-w-0 inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px]"
                  style={{ color: "var(--muted)" }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                  </svg>
                  <span className="truncate max-w-[160px]">{repo.name}</span>
                </button>
              )}
              {efforts && effort && (
                // Same picker as the model, fed the levels this model accepts.
                <ModelSelector
                  models={efforts.map((e) => ({ id: e, label: `${EFFORT_LABEL[e]} effort` }))}
                  value={effort}
                  onChange={(id) => onEffortChange(id as Effort)}
                  disabled={streaming}
                />
              )}
              <ModelSelector models={models} value={model} onChange={onModelChange} disabled={streaming} />
            </div>
          </div>
          {hacker.error && (
            <p className="ui text-[12px] mt-2" style={{ color: "#e5484d" }}>
              {hacker.error}
            </p>
          )}
        </div>
      </div>
    </div>
    </ChangesContext.Provider>
  );
}
