import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import TermView from "./TermView";
import KnowledgeTree from "./KnowledgeTree";
import KnowledgeReader from "./KnowledgeReader";
import { loadKgCollapsed, saveKgCollapsed } from "../lib/kgPane";
import { loadPaneLayout, savePaneLayout, type PaneLayout } from "../lib/paneLayout";
import { holdTerm, releaseTerm } from "../lib/termHold";
import { ProviderMark } from "./Logos";
import { providerOfCli } from "../../mcp/term/shellTheme.mjs";
import type { ProviderId } from "../lib/themes";
import type { ContextUsage, PaneInfo, TermSession } from "../lib/term";
import { leadLook, type TermThemes } from "../lib/termTheme";

/**
 * Dev mode's workspace: the orchestrator's CLI on top — the main pane, the
 * one you talk to — its Bob team below, one pane per role (more tabs when a
 * role runs in parallel), and the knowledge graph on the left. In the focus
 * layout the team's panes shrink to their title bars, a click away.
 */
const ROLES = [
  { role: "explorer", label: "Explorer" },
  { role: "verifier", label: "Verifier" },
  { role: "implementer", label: "Implementer" },
  { role: "reviewer", label: "Reviewer" },
];

// xterm cells at 12.5px with line height 1 are about twice as tall as wide (about 7.5px by 15px), which stretches Codex's
// block-character logo vertically. This many px of letter spacing widen each cell by about 13% (to about 8.5px), so it reads closer to square.
const CODEX_LETTER_SPACING = 1;

// Brightness multiplier (about +18%) for Codex's welcome logo while it sits idle (TermView's `logoLift`).
const CODEX_LOGO_LIFT = 1.18;

// Codex's screen is drawn this many px in from its box (equal left and right, the top as the other panes have it), and the fit
// measures inside it, so the last column and row never touch the pane's edge. The bottom leaves room for the expand button in the
// corner (24 px, 8 px up from the edge, 4 px clear above it), so no terminal text or cell goes under it. It is the same
// whether or not the button shows (the orchestrator off the top has none): the box then keeps its size through a swap, and the
// held box and its fit stay as they were. These are the host box's insets: xterm's own scrollbar space and the sub-cell remainder
// of the fit add to the right and bottom gaps, and are not measured or compensated.
const CODEX_TERM_INSET = { x: 14, top: 4, bottom: 36 };

function BusyDot({ on }: { on: boolean }) {
  return (
    <span
      className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${on ? "animate-pulse" : ""}`}
      style={{ background: on ? "#30a46c" : "transparent", boxShadow: on ? "0 0 6px #30a46c" : "none" }}
    />
  );
}

/**
 * The provider behind the orchestrator's CLI: Claude Code is Claude and Codex is
 * ChatGPT; OpenCode serves any model, so the model it runs on decides. Null when
 * that is not known. The terminal host works it out the same way (shellTheme.mjs).
 */
export function providerOfSession(session: TermSession): ProviderId | null {
  return providerOfCli(session.cli, session.auth?.model);
}

/** Tokens as people say them: 950, 9.5k, 160k, 1M, 1.05M. */
function tokenCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 999_500) return n < 9_950 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

/**
 * How full the orchestrator's context window is: used of the window and the
 * share left, with a bar that turns amber at 70% used and red at 90%. Just the
 * tokens used when the CLI doesn't know the model's window.
 */
function ContextMeter({ context, cliName, chrome, compact = false }: { context: ContextUsage; cliName?: string; chrome: TermThemes["chrome"]; compact?: boolean }) {
  const { used, window, model } = context;
  const on = model ? ` on ${model}` : "";
  if (!window) {
    return (
      <span className={`ml-auto shrink-0 mono text-[11px]`} style={{ color: chrome.leadText }} title={`${used.toLocaleString()} tokens in context${on}, as ${cliName} counts them. It doesn't say how large this model's window is.`}>
        {compact ? "" : "Context "}
        {tokenCount(used)} used
      </span>
    );
  }
  const pct = Math.min(100, Math.round((used / window) * 100));
  const fill = pct >= 90 ? chrome.danger : pct >= 70 ? chrome.warn : chrome.meterFill;
  return (
    <span
      className="ml-auto shrink-0 flex items-center gap-2 mono text-[11px]"
      style={{ color: pct >= 70 ? fill : chrome.leadText }}
      title={`${used.toLocaleString()} of ${window.toLocaleString()} tokens in context (${pct}%)${on}, as ${cliName} counts them. Type /compact in the pane to make room.`}
    >
      {!compact && <span style={{ color: chrome.leadDim }}>Context</span>}
      <span className="w-14 h-1 rounded-full overflow-hidden" style={{ background: chrome.meterTrack }}>
        <span className="block h-full rounded-full" style={{ width: `${Math.max(pct, used ? 2 : 0)}%`, background: fill, transition: "width 400ms ease" }} />
      </span>
      {!compact && (
        <span>
          {tokenCount(used)} / {tokenCount(window)}
        </span>
      )}
      <span style={{ color: pct >= 70 ? fill : chrome.leadDim }}>· {100 - pct}% left</span>
    </span>
  );
}

/** Enlarge (arrows out) or make small again (arrows in): a pane swaps places with the orchestrator. */
function SizeButton({ big, title, color, onClick }: { big: boolean; title: string; color: string; onClick: () => void }) {
  return (
    <button
      onClick={(e) => {
        // A shrunk pane's whole bar opens it too: one click, one swap.
        e.stopPropagation();
        onClick();
      }}
      title={title}
      aria-label={title}
      className="shrink-0 w-5 h-5 rounded flex items-center justify-center opacity-75 hover:opacity-100 hover:bg-[rgba(127,127,127,0.18)]"
      style={{ color }}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        {big ? <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" /> : <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />}
      </svg>
    </button>
  );
}

// Eased in and out: no jump at the start, a soft landing.
const MOVE_MS = 450;
const MOVE_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";

/** Where a pane was before a change, and the size its terminals were drawn at. */
type Snapshot = { rect: DOMRect; term: { w: number; h: number } };

/** A pane's terminal boxes, one per tab (TermView's outer box). */
const termBoxes = (slot: HTMLElement) => [...slot.querySelectorAll<HTMLElement>("[data-term-box]")];

/** The size a pane's terminals are drawn at; 0 by 0 when shrunk to its bar. */
function termSize(slot: HTMLElement) {
  let w = 0;
  let h = 0;
  for (const box of termBoxes(slot)) {
    w = Math.max(w, box.offsetWidth);
    h = Math.max(h, box.offsetHeight);
  }
  return { w, h };
}

/**
 * Moves a pane from where it was into its new slot by animating its real box,
 * position and size, rather than a stretched picture of it, so text never
 * distorts. Its terminals hold one size meanwhile, the larger of before and
 * after, pinned to the pane's bottom as xterm keeps its last lines on a
 * resize: a growing pane refits at the start and is uncovered as it grows,
 * prompt in view all along; a shrinking one is cut down from the top and, at
 * the end, hides as a bar or refits once the program has redrawn for its new
 * size (lib/termHold). Returns how to stop it early.
 */
function glide(slot: HTMLElement, from: Snapshot): (() => void) | null {
  const to = slot.getBoundingClientRect();
  const a = from.rect;
  if (!to.width || !to.height) return null;
  if (Math.abs(a.left - to.left) < 1 && Math.abs(a.top - to.top) < 1 && Math.abs(a.width - to.width) < 1 && Math.abs(a.height - to.height) < 1) return null;
  const body = slot.querySelector<HTMLElement>("[data-pane-body]");
  const now = termSize(slot);
  // Shrinking to its bar: the terminal stays in sight until the bar is reached.
  if (body?.hidden && from.term.h) body.hidden = false;
  const boxes = termBoxes(slot);
  const w = Math.max(from.term.w, now.w);
  const h = Math.max(from.term.h, now.h);
  if (w && h) for (const box of boxes) holdTerm(box, w, h);
  // Out of the flow, in its new grid area, from the old place and size to the new.
  slot.style.position = "absolute";
  // The pane growing into the large slot passes over the others.
  slot.style.zIndex = to.width * to.height > a.width * a.height ? "3" : "2";
  const move = slot.animate(
    [
      { left: `${a.left - to.left}px`, top: `${a.top - to.top}px`, width: `${a.width}px`, height: `${a.height}px` },
      { left: "0px", top: "0px", width: `${to.width}px`, height: `${to.height}px` },
    ],
    { duration: MOVE_MS, easing: MOVE_EASE, fill: "forwards" },
  );
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    if (body) body.hidden = body.dataset.collapsed === "true";
    slot.style.position = "";
    slot.style.zIndex = "";
    move.cancel();
    // In place: the terminals take the pane's size (a smaller one once the program has redrawn for it).
    for (const box of boxes) releaseTerm(box);
  };
  move.onfinish = stop;
  return stop;
}

/** Props that make a header the handle that drags its whole pane. */
type DragHandle = { onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void };

/**
 * A pane's place in the grid: it carries the slot, and it is what moves, both
 * in the swap animation and under the pointer while dragged. While another
 * pane is dragged it shows where a drop would land; the hits are worked out
 * from the slots' boxes, so nothing has to sit over the terminal.
 */
function PaneSlot({
  id,
  area,
  register,
  dragging,
  target,
  children,
}: {
  id: string;
  area: string;
  register: (id: string, el: HTMLDivElement | null) => void;
  dragging: string | null;
  target: string | null;
  children: ReactNode;
}) {
  const over = target === id;
  return (
    <div ref={(el) => register(id, el)} className="relative min-w-0 min-h-0" style={{ gridArea: area }}>
      {children}
      {dragging && dragging !== id && (
        <div
          className="pointer-events-none absolute inset-0 z-20 rounded-lg flex items-center justify-center"
          style={{
            background: over ? "rgba(69,137,255,0.16)" : "transparent",
            outline: over ? "2px dashed #4589ff" : "1.5px dashed rgba(69,137,255,0.45)",
            outlineOffset: -2,
            transition: "background 120ms ease",
          }}
        >
          {over && (
            <span className="ui rounded-md px-2.5 py-1 text-[12px] font-medium" style={{ background: "#4589ff", color: "#ffffff" }}>
              Swap here
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A shrunk pane's title bar opens it on a click anywhere on the bar (a tab
 * also picks that tab). Its terminal stays running, out of sight at the size
 * it had: drawn into a sliver, the program would redraw for one row.
 */
function shrunkBar(collapsed: boolean, open: () => void, label: string) {
  return collapsed ? { onClick: open, title: `Open the ${label}` } : {};
}

/** One role's pane: its tabs, and a terminal per tab. Enlarged, it takes the top slot. */
function RolePane({
  label,
  tabs,
  theme,
  chrome,
  big,
  collapsed,
  onSize,
  handle,
}: {
  label: string;
  tabs: PaneInfo[];
  theme: TermThemes["panes"]["bob"];
  chrome: TermThemes["chrome"];
  big: boolean;
  /** Only the tab bar shows (the focus layout). */
  collapsed: boolean;
  onSize: () => void;
  /** Makes the tab bar the pane's drag handle. */
  handle: DragHandle;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const wasBusy = useRef(new Set<string>());
  // Show the tab that just started working.
  useEffect(() => {
    for (const t of tabs) {
      if (t.busy && !wasBusy.current.has(t.id)) setSelected(t.id);
    }
    wasBusy.current = new Set(tabs.filter((t) => t.busy).map((t) => t.id));
  }, [tabs]);
  const current = tabs.find((t) => t.id === selected) ?? tabs[0];

  return (
    <div
      className="h-full min-w-0 min-h-0 flex flex-col rounded-lg overflow-hidden"
      style={{ border: `1.5px solid ${chrome.blue}`, boxShadow: `0 0 0 3px ${chrome.blueRing}`, background: theme.background }}
    >
      <div
        {...handle}
        {...shrunkBar(collapsed, onSize, label)}
        className={`ui shrink-0 flex items-center gap-1 px-2 h-7 text-[11.5px] ${collapsed ? "cursor-pointer" : "cursor-grab"} active:cursor-grabbing select-none touch-none`}
        style={{ background: chrome.tabBar, color: chrome.tabText }}
      >
        <div className="min-w-0 flex-1 flex items-center gap-1 overflow-x-auto">
          {tabs.length <= 1 ? (
            <span className="flex items-center gap-1.5 font-medium" style={{ color: chrome.tabLabel }}>
              {label}
              <BusyDot on={Boolean(current?.busy)} />
            </span>
          ) : (
            tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => setSelected(t.id)}
                className="flex items-center gap-1.5 rounded px-1.5 py-0.5 shrink-0"
                style={t.id === current?.id ? { background: chrome.tabActive, color: chrome.tabActiveText } : {}}
              >
                {t.title}
                <BusyDot on={t.busy} />
              </button>
            ))
          )}
        </div>
        <SizeButton
          big={big}
          color={chrome.tabText}
          title={big ? "Make small again: the orchestrator goes back on top" : `Enlarge the ${label}: it swaps places with the pane on top`}
          onClick={onSize}
        />
      </div>
      <div className="relative flex-1 min-h-0 overflow-hidden" hidden={collapsed} data-pane-body data-collapsed={collapsed}>
        {tabs.map((t) => (
          <TermView key={t.id} id={t.id} theme={theme} visible={t.id === current?.id} />
        ))}
      </div>
    </div>
  );
}

/**
 * A toolbar menu: a button naming the current pick, and a list under it. Picking
 * restarts the orchestrator's CLI, in the same conversation, so the menu is
 * shut while that runs and while the team is working.
 */
function Menu({
  caption,
  items,
  current,
  session,
  switching,
  onPick,
  width,
  footer,
  footerTitle,
}: {
  caption: string;
  items: { id: string; label: string; title?: string }[];
  current: string;
  session: TermSession;
  switching: boolean;
  onPick: (id: string) => void;
  width: string;
  footer: ReactNode;
  footerTitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  // Only a pick made here is shown as the one switching to.
  useEffect(() => {
    if (!switching) setTarget(null);
  }, [switching]);

  const labelOf = (id: string) => items.find((i) => i.id === id)?.label ?? id;
  // Restarting the CLI ends its tool calls, and with them the Bob runs.
  const teamBusy = (session.panes ?? []).some((p) => p.kind === "bob" && p.busy);
  const shown = labelOf(switching && target !== null ? target : current);

  return (
    <div className="relative shrink-0" ref={ref}>
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={switching}
        className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] disabled:opacity-60"
        style={{ border: "0.5px solid var(--border)", color: "var(--fg)" }}
      >
        <span style={{ color: "var(--muted)" }}>{switching && target !== null ? "Switching to" : caption}</span>
        <span className="mono truncate max-w-[220px]">{shown}</span>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ opacity: 0.6 }}>
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div
          className={`absolute right-0 top-full mt-1.5 z-30 ${width} max-h-[60vh] overflow-y-auto rounded-xl p-1 flex flex-col`}
          style={{ background: "var(--bg)", border: "0.5px solid var(--border)", boxShadow: "0 8px 30px rgba(0,0,0,0.25)" }}
        >
          {teamBusy && (
            <p className="px-2.5 py-1.5 text-[11.5px] leading-snug" style={{ color: "#d97706" }}>
              The team is working. Change this when it's done, or its runs would stop.
            </p>
          )}
          {items.map((m) => (
            <button
              key={m.id}
              title={m.title}
              disabled={teamBusy}
              onClick={() => {
                setOpen(false);
                if (m.id === current) return;
                setTarget(m.id);
                onPick(m.id);
              }}
              className="w-full text-left rounded-md px-2.5 py-1.5 text-[12px] mono flex items-center justify-between gap-3 disabled:opacity-50"
              style={{ color: "var(--fg)", background: m.id === current ? "var(--surface)" : "transparent" }}
            >
              <span className="truncate">{m.label}</span>
              {m.id === current && (
                <svg className="shrink-0" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
              )}
            </button>
          ))}
          <p
            className="mx-1 mt-1 px-1.5 pt-1.5 pb-1 text-[11px] leading-snug"
            style={{ color: "var(--muted)", borderTop: "0.5px solid var(--border)" }}
            title={footerTitle}
          >
            {footer}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * The orchestrator's model. With an ICA key only the models it can use with this
 * CLI are offered; with the CLI's own account, the CLI's own list.
 */
function ModelPicker({ session, switching, onModel }: { session: TermSession; switching: boolean; onModel: (model: string) => void }) {
  const refused = session.refused ?? [];
  // The raw id stays in the tooltip, beside the readable name.
  const items = (session.models ?? []).map((id) => ({ id, label: session.labels?.[id] ?? id, title: id }));
  return (
    <Menu
      caption="Model"
      items={items}
      current={session.auth?.model ?? ""}
      session={session}
      switching={switching}
      onPick={onModel}
      width="min-w-[280px]"
      footerTitle={refused.map((r) => `${r.model}: ${r.reason}`).join("\n") || undefined}
      footer={
        <>
          Picking one restarts {session.cliName} on it; the conversation carries over.
          {session.auth?.kind === "ica" &&
            refused.length > 0 &&
            ` Hidden, since this key can't use ${refused.length === 1 ? "it" : "them"}: ${refused.map((r) => r.model).join(", ")}.`}
        </>
      }
    />
  );
}

/** The orchestrator's reasoning effort: the levels the current model takes. */
function EffortPicker({ session, switching, levels, onEffort }: { session: TermSession; switching: boolean; levels: string[]; onEffort: (effort: string) => void }) {
  return (
    <Menu
      caption="Effort"
      items={levels.map((l) => ({ id: l, label: l }))}
      current={session.auth?.effort ?? ""}
      session={session}
      switching={switching}
      onPick={onEffort}
      width="min-w-[180px]"
      footer={`Picking a level restarts ${session.cliName}; the conversation carries over.`}
    />
  );
}

/**
 * The button on the orchestrator: expand it (the team shrinks to its title
 * bars), or bring the team back. It floats over the terminal's bottom-right
 * corner, faint until pointed at, so it hides little of the terminal.
 */
function ExpandButton({ expanded, chrome, onClick }: { expanded: boolean; chrome: TermThemes["chrome"]; onClick: () => void }) {
  const title = expanded ? "Show the team again" : "Expand the orchestrator: the team shrinks to its title bars";
  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={title}
      className="absolute bottom-2 right-3 z-10 w-6 h-6 rounded-md flex items-center justify-center opacity-55 hover:opacity-100 focus-visible:opacity-100 transition-opacity"
      style={{ background: chrome.leadBar, color: chrome.leadTitle }}
    >
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        {expanded ? <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" /> : <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />}
      </svg>
    </button>
  );
}

export default function HackerWorkspace({
  session,
  themes,
  closing,
  onTurnOff,
  switching,
  onChange,
  error,
  changes,
  changeCount,
}: {
  session: TermSession;
  /** The terminals' colours, light or dark like the app. */
  themes: TermThemes;
  closing: boolean;
  onTurnOff: () => void;
  switching: boolean;
  /** Restart the orchestrator's CLI on another model and/or effort (null: none). */
  onChange: (change: { model?: string; effort?: string | null }) => void;
  error: string | null;
  /** The Implementer's changes: applied ones, and open ones with Apply and Discard. The orchestrator applies what the reviewer approves. */
  changes: ReactNode;
  changeCount: number;
}) {
  const [confirmOff, setConfirmOff] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  // The knowledge page open over the terminals, and the ones before it (for Back).
  const [doc, setDoc] = useState<string[]>([]);
  const openDoc = (path: string) => setDoc((d) => (d.at(-1) === path ? d : [...d, path]));
  // Bumped when knowledge updates are approved or arrive, so the tree and the reader both reload.
  const [kgVersion, setKgVersion] = useState(0);
  const bumpTree = useRef(0);
  const [treeVersion, setTreeVersion] = useState(0);
  const panes = session.panes ?? [];
  const lead = panes.find((p) => p.kind === "orchestrator");
  const repoName = session.repo?.split("/").filter(Boolean).pop();
  const via = session.auth?.kind === "ica" ? "ICA" : "own sign-in";
  const provider = providerOfSession(session);
  // The orchestrator's terminal and frame wear its provider's colours, following the session through a model switch.
  const leadStyle = useMemo(() => leadLook(themes, provider), [themes, provider]);
  // The effort levels the current model takes; none hides the Effort menu.
  const levels = session.efforts?.[session.auth?.model ?? ""] ?? [];
  const { chrome } = themes;
  // Whether the knowledge graph is a slim rail; the choice survives a reload.
  const [kgCollapsed, setKgCollapsed] = useState(loadKgCollapsed);
  const toggleKg = () => {
    setKgCollapsed(!kgCollapsed);
    saveKgCollapsed(!kgCollapsed);
  };
  // Which pane is in which slot: the first in the large slot on top, the rest
  // below, left to right then top to bottom: in a 2x2 grid, or (focus) as
  // title bars in one row. Enlarging, minimizing and dragging all swap two.
  const [order, setOrder] = useState<string[]>(() => ["orchestrator", ...ROLES.map((r) => r.role)]);
  const [layout, setLayout] = useState<PaneLayout>(loadPaneLayout);
  const focus = layout === "focus";
  const top = order[0];
  const leadSmall = top !== "orchestrator";
  const area = (id: string) => {
    const i = order.indexOf(id);
    if (focus) return i <= 0 ? "1 / 1 / 2 / 5" : `2 / ${i} / 3 / ${i + 1}`;
    if (i <= 0) return "1 / 1 / 2 / 3";
    const row = 2 + Math.floor((i - 1) / 2);
    const col = 1 + ((i - 1) % 2);
    return `${row} / ${col} / ${row + 1} / ${col + 1}`;
  };

  // The swap animation: panes slide and resize from where they were to their
  // new slot (measured before and after; see glide).
  const slots = useRef(new Map<string, HTMLDivElement>());
  const register = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) slots.current.set(id, el);
    else slots.current.delete(id);
  }, []);
  const before = useRef<Map<string, Snapshot> | null>(null);
  const running = useRef(new Map<string, () => void>());
  // Where each pane is on screen now, mid-animation included, and the size its terminals are drawn at.
  const measure = useCallback(() => {
    before.current = new Map([...slots.current].map(([id, el]) => [id, { rect: el.getBoundingClientRect(), term: termSize(el) }]));
  }, []);
  const swap = useCallback((a: string, b: string) => {
    if (a === b) return;
    measure();
    setOrder((o) => {
      const i = o.indexOf(a);
      const j = o.indexOf(b);
      if (i < 0 || j < 0) return o;
      const next = [...o];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }, [measure]);
  // The pane brought on top takes the keyboard: its visible tab's terminal.
  const focusNext = useRef<string | null>(null);
  // The orchestrator's expand button, in its terminal's corner: expand it, or bring the team back. Its terminal keeps the keyboard.
  const toggleLayout = () => {
    const next: PaneLayout = focus ? "grid" : "focus";
    measure();
    focusNext.current = "orchestrator";
    setLayout(next);
    savePaneLayout(next);
  };
  const bringUp = (id: string) => {
    focusNext.current = id;
    swap(id, top);
  };
  useLayoutEffect(() => {
    const up = focusNext.current;
    focusNext.current = null;
    if (up) {
      requestAnimationFrame(() => {
        const inputs = slots.current.get(up)?.querySelectorAll<HTMLElement>(".xterm-helper-textarea") ?? [];
        [...inputs].find((t) => getComputedStyle(t).visibility !== "hidden")?.focus();
      });
    }
    const from = before.current;
    before.current = null;
    if (!from) return;
    // A move still under way ends where it was headed; the new one starts from where it got to.
    for (const stop of running.current.values()) stop();
    running.current.clear();
    for (const [, el] of slots.current) {
      el.style.transition = "";
      el.style.transform = "";
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const [id, el] of slots.current) {
      const was = from.get(id);
      const stop = was && glide(el, was);
      if (stop) running.current.set(id, stop);
    }
  }, [order, layout]);

  // Dragging a pane by its header onto another swaps the two. The whole pane
  // follows the pointer; a drag starts after 5 px, so clicks on the tabs and
  // buttons in the header still work. Esc, or a drop on no pane, sends it back.
  const [dragging, setDragging] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const handle = (id: string): DragHandle => ({
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      const header = e.currentTarget;
      const el = slots.current.get(id);
      if (!el) return;
      const x0 = e.clientX;
      const y0 = e.clientY;
      let started = false;
      let over: string | null = null;
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - x0;
        const dy = ev.clientY - y0;
        if (!started) {
          if (Math.hypot(dx, dy) < 5) return;
          started = true;
          // From here the pointer belongs to the drag: the terminals under it see nothing.
          header.setPointerCapture(ev.pointerId);
          document.body.style.userSelect = "none";
          el.style.transition = "";
          el.style.zIndex = "30";
          el.style.borderRadius = "0.5rem";
          el.style.boxShadow = "0 18px 44px rgba(0,0,0,0.28)";
          setDragging(id);
        }
        el.style.transform = `translate(${dx}px, ${dy}px) scale(0.985)`;
        over = null;
        for (const [other, box] of slots.current) {
          if (other === id) continue;
          const r = box.getBoundingClientRect();
          if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) over = other;
        }
        setTarget(over);
      };
      const finish = (dropped: boolean) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        if (!started) return;
        // The click that ends a drag isn't one: it would open a shrunk pane's bar.
        const swallow = (ev: MouseEvent) => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        window.addEventListener("click", swallow, true);
        setTimeout(() => window.removeEventListener("click", swallow, true), 0);
        document.body.style.userSelect = "";
        el.style.boxShadow = "";
        el.style.borderRadius = "";
        setDragging(null);
        setTarget(null);
        // Dropped on a pane: the two swap, this one flying in from where it was let go.
        if (dropped && over) return swap(id, over);
        el.style.transition = "transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1)";
        el.style.transform = "";
        const back = (ev: TransitionEvent) => {
          if (ev.target !== el || ev.propertyName !== "transform") return;
          el.style.transition = "";
          el.style.zIndex = "";
          el.removeEventListener("transitionend", back);
        };
        el.addEventListener("transitionend", back);
      };
      const up = () => finish(true);
      const cancel = () => finish(false);
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !started) return;
        // Caught before the terminal, which would otherwise get the Esc.
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
    },
  });
  const slotProps = (id: string) => ({ id, area: area(id), register, dragging, target });

  return (
    <div className="h-full flex flex-col gap-2 p-3">
      <div className="ui shrink-0 flex items-center gap-3 px-1">
        {provider ? (
          <span className="shrink-0 inline-flex items-center" style={{ color: "var(--fg)" }}>
            <ProviderMark id={provider} size={14} dark={themes.dark} />
          </span>
        ) : (
          <span className="mono text-[12px] font-semibold rounded-md px-1.5 py-0.5" style={{ background: "var(--fg)", color: "var(--bg)" }}>
            &gt;_
          </span>
        )}
        <span className="text-[13.5px] font-semibold" style={{ color: "var(--fg)" }}>Dev mode</span>
        <span className="text-[12px] truncate" style={{ color: "var(--muted)" }} title={session.repo}>
          {repoName} · {session.cliName} · {via}
        </span>
        <div className="ml-auto flex items-center gap-2 relative min-w-0">
          {error && (
            <span className="text-[12px] truncate max-w-[360px]" style={{ color: "#e5484d" }} title={error}>
              {error}
            </span>
          )}
          {(session.models?.length ?? 0) > 1 && (
            <ModelPicker session={session} switching={switching || Boolean(session.switching)} onModel={(model) => onChange({ model })} />
          )}
          {levels.length > 0 && (
            <EffortPicker session={session} switching={switching || Boolean(session.switching)} levels={levels} onEffort={(effort) => onChange({ effort })} />
          )}
          <button
            onClick={() => setShowChanges((v) => !v)}
            className="rounded-lg px-2.5 py-1 text-[12px]"
            style={{ border: "0.5px solid var(--border)", color: changeCount ? "var(--fg)" : "var(--muted)" }}
          >
            Changes{changeCount ? ` · ${changeCount}` : ""}
          </button>
          <button
            onClick={() => (confirmOff ? onTurnOff() : setConfirmOff(true))}
            onBlur={() => setConfirmOff(false)}
            disabled={closing}
            className="rounded-lg px-2.5 py-1 text-[12px] disabled:opacity-60"
            style={{ border: "0.5px solid var(--border)", color: confirmOff ? "#e5484d" : "var(--fg)" }}
          >
            {closing ? "Turning off…" : confirmOff ? "Stop every agent and close?" : "Turn off"}
          </button>
          {showChanges && (
            <div
              className="absolute right-0 top-full mt-1.5 z-20 w-[440px] max-h-[60vh] overflow-y-auto rounded-xl p-3 flex flex-col gap-2"
              style={{ background: "var(--bg)", border: "0.5px solid var(--border)", boxShadow: "0 8px 30px rgba(0,0,0,0.25)" }}
            >
              {changes}
            </div>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 grid gap-2" style={{ gridTemplateColumns: `${kgCollapsed ? "30px" : "minmax(200px, 18%)"} 1fr` }}>
        <KnowledgeTree
          repo={session.repo}
          current={doc.at(-1) ?? null}
          version={treeVersion}
          collapsed={kgCollapsed}
          onToggleCollapsed={toggleKg}
          onOpen={openDoc}
          onChanged={() => setKgVersion((v) => v + 1)}
        />

        <div
          className="relative min-w-0 min-h-0 grid gap-2"
          style={
            focus
              ? // The bar row is fixed (a 28 px bar in a 1.5 px border): panes lifted out to move mustn't collapse it.
                { gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gridTemplateRows: "minmax(0, 1fr) 31px" }
              : { gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gridTemplateRows: "minmax(0, 0.9fr) minmax(0, 0.55fr) minmax(0, 0.55fr)" }
          }
        >
          {doc.length > 0 && session.repo && (
            <KnowledgeReader
              repo={session.repo}
              path={doc[doc.length - 1]}
              version={kgVersion}
              canGoBack={doc.length > 1}
              onNavigate={openDoc}
              onBack={() => setDoc((d) => d.slice(0, -1))}
              onClose={() => setDoc([])}
              onApproved={() => setTreeVersion(++bumpTree.current)}
            />
          )}
          {lead && (
            <PaneSlot {...slotProps("orchestrator")}>
              <div
                className="h-full min-w-0 min-h-0 flex flex-col rounded-lg overflow-hidden"
                style={{ border: `1.5px solid ${leadStyle.chrome.leadBorder}`, boxShadow: `0 0 0 3px ${leadStyle.chrome.leadRing}` }}
              >
                <div
                  {...handle("orchestrator")}
                  {...shrunkBar(focus && leadSmall, () => bringUp("orchestrator"), "orchestrator")}
                  className={`ui shrink-0 flex items-center gap-2 px-2.5 h-7 text-[12px] whitespace-nowrap overflow-hidden ${focus && leadSmall ? "cursor-pointer" : "cursor-grab"} active:cursor-grabbing select-none touch-none`}
                  style={{ background: leadStyle.chrome.leadBar, color: leadStyle.chrome.leadTitle }}
                >
                  <span className="font-semibold shrink-0">★ Orchestrator</span>
                  {!leadSmall && <span style={{ color: leadStyle.chrome.leadText }}>· team lead</span>}
                  {!leadSmall && <span style={{ color: leadStyle.chrome.leadText }}>· {session.cliName}</span>}
                  {lead.starting && <span style={{ color: leadStyle.chrome.leadDim }}>{leadSmall ? "· starting" : "· starting…"}</span>}
                  {!lead.alive && !lead.starting && <span style={{ color: leadStyle.chrome.leadDim }}>{leadSmall ? "· exited" : "· exited — press Enter in it to start again"}</span>}
                  {session.context ? (
                    <ContextMeter context={session.context} cliName={session.cliName} chrome={leadStyle.chrome} compact={leadSmall} />
                  ) : (
                    <span className="ml-auto" />
                  )}
                  {leadSmall && (
                    <SizeButton big={false} color={leadStyle.chrome.leadText} title="Bring the orchestrator back on top" onClick={() => bringUp("orchestrator")} />
                  )}
                </div>
                <div className="relative flex-1 min-h-0 overflow-hidden" hidden={focus && leadSmall} data-pane-body data-collapsed={focus && leadSmall}>
                  {/* Codex's animation is drawn in block characters: its rows are as tall as the font, with no gap between them.
                      Its submitted prompts can come out dark on a dark fill; in light mode xterm lifts text to the WCAG AA ratio for normal text.
                      Its frame reflows at once when the terminal is made narrower, so a smaller box keeps the old screen until Codex has redrawn.
                      Its screen has margins, outside xterm's wheel handling, and it may turn mouse reporting on: the wheel is scrolled here (normal-buffer history), and translated to Page Up/Down keys in the alternate buffer when mouse tracking is off.
                      After an MCP call's details are toggled it can leave underlined blanks to the row's end: those are drawn without the underline.
                      Its welcome logo, once it has sat still, is brightened a little in the dark look. Fresh means the host has read no context count yet, which Codex has until
                      its first answer; the host's record id exists from the start, so it says nothing of freshness. The logo is recognised by its shape alone, and the light look is left as drawn. */}
                  <TermView
                    id={lead.id}
                    theme={leadStyle.pane}
                    visible
                    focusOnMount
                    lineHeight={session.cli === "codex" ? 1 : undefined}
                    letterSpacing={session.cli === "codex" ? CODEX_LETTER_SPACING : undefined}
                    minContrast={session.cli === "codex" && !themes.dark ? 4.5 : undefined}
                    deferShrink={session.cli === "codex"}
                    inset={session.cli === "codex" ? CODEX_TERM_INSET : undefined}
                    wheelFallback={session.cli === "codex"}
                    quietUnderline={session.cli === "codex"}
                    logoLift={session.cli === "codex" && !session.context && themes.dark ? CODEX_LOGO_LIFT : undefined}
                  />
                  {!leadSmall && <ExpandButton expanded={focus} chrome={leadStyle.chrome} onClick={toggleLayout} />}
                </div>
              </div>
            </PaneSlot>
          )}
          {ROLES.map(({ role, label }) => (
            <PaneSlot key={role} {...slotProps(role)}>
              <RolePane
                label={label}
                theme={themes.panes.bob}
                chrome={chrome}
                big={top === role}
                collapsed={focus && top !== role}
                // Minimizing puts the orchestrator back on top; enlarging swaps with whichever pane is there.
                onSize={() => bringUp(top === role ? "orchestrator" : role)}
                handle={handle(role)}
                tabs={panes.filter((p) => p.role === role).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))}
              />
            </PaneSlot>
          ))}
        </div>
      </div>
    </div>
  );
}
