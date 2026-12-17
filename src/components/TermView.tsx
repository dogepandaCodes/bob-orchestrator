import { useEffect, useRef } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { termSocket } from "../lib/term";
import { keepPlace } from "../lib/keepPlace";
import { registerHold } from "../lib/termHold";
import { programOwnsWheel, takeLines, wheelLines, wheelPixels, takePageKeys } from "../lib/termWheel";
import { quietTrailingUnderline, type SpanLike } from "../lib/termUnderline";
import { isLogoText, logoRows } from "../lib/termLogo";
import { copyOnRequest } from "../lib/termClipboard";

/**
 * One dev-mode pane, drawn with xterm.js. The terminal itself lives in the
 * host; this mirrors its screen, sends what the user types, and tells the host
 * the size it has to draw in. Its colours are the app's (lib/termTheme.ts).
 * Output goes through keepPlace, so a reader scrolled up stays where they are
 * when Bob redraws its whole history.
 *
 * While its pane moves, the workspace holds the box at one size, pinned to
 * the pane's bottom (lib/termHold). Released into a smaller pane, it sends the
 * host the new size but keeps the old screen, as it was, until the program
 * has redrawn for that size; then it resizes and draws the redraw at once.
 * Resized on the spot, xterm would first show the old lines rewrapped.
 * With `deferShrink`, an ordinary shrink of a visible box (the browser window
 * resized) goes the same way; its first fit and any growth are immediate.
 */

// xterm.js answers a program's terminal queries itself; so does the host's
// headless copy, which is always there, colours included (from the page's
// colours, which it is sent). Drop the page's answers so a program never gets
// two: cursor position, device attributes, mode reports, and colours.
const HOST_ANSWERS = /^(\x1b\[(\?|>)?[\d;]*(\$y|[Rnc])|\x1b\]1[01];rgb:[0-9a-fA-F/]+(\x07|\x1b\\))$/;

// How long the logo's rows must stay as drawn before it counts as idle and is lifted. Longer than a frame of Codex's animation, so playing it never lifts.
const LOGO_IDLE_MS = 400;

export default function TermView({
  id,
  theme,
  visible,
  focusOnMount = false,
  lineHeight = 1.15,
  letterSpacing = 0,
  minContrast = 1,
  deferShrink = false,
  inset,
  wheelFallback = false,
  quietUnderline = false,
  logoLift,
}: {
  id: string;
  theme: ITheme & { background: string };
  visible: boolean;
  focusOnMount?: boolean;
  /** Row height as a multiple of the font's; fixed for the pane's life. Codex's lead pane takes 1, for its block-character animation. */
  lineHeight?: number;
  /** Extra width in px added to every character cell (xterm's letterSpacing; its default 0 adds none). Fixed for the pane's life; the fit counts the wider cells, so the host is told the matching cols. Codex's lead pane widens its cells to draw its logo square. */
  letterSpacing?: number;
  /** xterm's minimumContrastRatio: text is nudged to at least this contrast against its cell's background. 1 (xterm's default) leaves colours as the program set them; follows the prop live. */
  minContrast?: number;
  /** Opt-in: a visible box made smaller by its own layout (not by a hold) keeps its old screen until the program has redrawn for the new size. Codex's lead pane, whose animation shows the rewrapped old lines at once. */
  deferShrink?: boolean;
  /** Opt-in margin in px around the screen, inside the measured box (`data-term-box`). The fit measures the screen's own host box, so the margin is excluded from cols and rows; without it the box keeps its padding. It sets the host box's geometry only: xterm's scrollbar space and the fit's sub-cell remainder add to the right and bottom gaps. Fixed for the pane's life. Codex's lead pane. */
  inset?: { x: number; top: number; bottom: number };
  /** Opt-in: the wheel scrolls the history over the margin (outside xterm's reach) and, in the normal buffer with scrollback, also over the screen while the program has mouse reporting on (xterm would send it to the program). In the alternate buffer, mouse reports are sent if the program tracks the wheel, else the wheel is translated to Page Up/Down keys. Codex's lead pane. */
  wheelFallback?: boolean;
  /** Opt-in: the blanks that end a row are never drawn underlined, however the program left the underline attribute (lib/termUnderline). Codex's lead pane. */
  quietUnderline?: boolean;
  /** Opt-in: brightness multiplier (such as 1.18) for the block-character logo while it sits idle in the alternate buffer (lib/termLogo); unset or 0 leaves it as drawn. Only the logo's glyph spans change, never the buffer; follows the prop live. Codex's lead pane while its welcome is fresh. */
  logoLift?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  // With `inset`: the box the screen is drawn and fitted in, inside `box`.
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  // A smaller size sent to the host, waiting for the program's redraw before it is applied here.
  const deferring = useRef(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const t = new Terminal({
      fontFamily: "'JetBrains Mono', ui-monospace, Menlo, monospace",
      fontSize: 12.5,
      lineHeight,
      letterSpacing,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: true,
      macOptionIsMeta: true,
      // Option-drag selects the terminal's own text even while the program takes the mouse (Codex does).
      macOptionClickForcesSelection: true,
      minimumContrastRatio: minContrast,
      theme,
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current ?? el);
    term.current = t;
    fit.current = f;

    const place = keepPlace(t);
    // A program's copy request (OSC 52), such as Codex's on a selection, goes to the page's clipboard. Snapshots are
    // serialized screens with no such requests in them, so a reconnect never copies again.
    const copying = copyOnRequest(t);
    let disposed = false;

    // The wheel: scrolls the normal-buffer history over the margin or when the program has mouse reporting on.
    // In the alternate buffer, sends mouse reports if the program tracks the wheel, else Page Up/Down keys.
    // Captured on the outer box, which covers the margin; normal-buffer lines go to the public scrollLines.
    let carried = 0;
    let altCarried = 0;
    const onWheel = (e: WheelEvent) => {
      // Ignore zoom, sideways swipes, and zero delta
      if (e.defaultPrevented || e.ctrlKey || e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;

      const b = t.buffer.active;
      const screen = t.element?.querySelector<HTMLElement>(".xterm-screen");
      const rowHeight = screen ? screen.offsetHeight / t.rows : 0;

      if (b.type === "normal" && b.baseY > 0) {
        // Over xterm's scrolling area with the program not owning the wheel: xterm's own handling does it.
        const area = t.element?.querySelector(".xterm-scrollable-element");
        if (e.target instanceof Node && area?.contains(e.target) && !programOwnsWheel(t.modes.mouseTrackingMode)) return;
        e.preventDefault();
        e.stopPropagation(); // not on to xterm, which would send it to the program
        const step = takeLines(carried, wheelLines(e.deltaY, e.deltaMode, rowHeight, t.rows));
        carried = step.carried;
        if (step.whole) t.scrollLines(step.whole);
      } else if (b.type !== "normal") {
        // Codex alternate buffer wheel handling:
        // If the program owns the wheel, leave the event to xterm so Codex gets wheel reports.
        if (programOwnsWheel(t.modes.mouseTrackingMode)) return;

        e.preventDefault();
        e.stopPropagation();

        const pixels = wheelPixels(e.deltaY, e.deltaMode, rowHeight, t.rows);
        const step = takePageKeys(altCarried, pixels, rowHeight);
        altCarried = step.carried;

        if (step.keys !== 0) {
          const key = step.keys < 0 ? "\x1b[5~" : "\x1b[6~";
          const count = Math.abs(step.keys);
          for (let i = 0; i < count; i++) {
            termSocket.input(id, key);
          }
        }
      }
    };
    if (wheelFallback) el.addEventListener("wheel", onWheel, { capture: true, passive: false });

    // Rows xterm redraws (a render, a focus change, a link hover) get their trailing blanks' underline taken off.
    // Only the rows it replaced are looked at; the changes made here are dropped from the queue, so there is no loop.
    let rowWatch: MutationObserver | undefined;
    const rows = quietUnderline ? t.element?.querySelector(".xterm-rows") : null;
    if (rows) {
      rowWatch = new MutationObserver((records) => {
        const done = new Set<Node>();
        for (const r of records) {
          if (r.target.parentNode !== rows || done.has(r.target)) continue;
          done.add(r.target);
          quietTrailingUnderline((r.target as HTMLElement).children as unknown as ArrayLike<SpanLike>);
        }
        rowWatch?.takeRecords();
      });
      rowWatch.observe(rows, { childList: true, subtree: true });
    }

    // The box the screen was last fitted to (null before the first fit): what a smaller box is held at while its redraw is awaited.
    let screenBox: { w: number; h: number } | null = null;
    let frame = 0;
    let fitRetries = 0;
    const MAX_FIT_RETRIES = 5;

    // Fit and report the size before asking for the screen: the host's snapshot is then of the pane at this size.
    const resize = () => {
      if (disposed) return;
      if (deferring.current) return; // the box stays as it was until the redraw is in
      if (!el.offsetWidth || !el.offsetHeight) return; // hidden tab: keep the size it had
      // Ordinary shrink, opted in: not before the first fit, nor while a hold has the box (a larger box fits as usual below).
      // (`screenBox` is checked first: `held` and `shrink` are declared further down.)
      if (deferShrink && screenBox && !held && shrink(screenBox)) return;
      const dims = f.proposeDimensions();
      if (!dims || !Number.isFinite(dims.cols) || !Number.isFinite(dims.rows) || dims.cols <= 0 || dims.rows <= 0) {
        if (fitRetries < MAX_FIT_RETRIES) {
          fitRetries++;
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(resize);
        }
        return;
      }
      fitRetries = 0;
      try {
        f.fit();
      } catch {
        return;
      }
      screenBox = { w: el.offsetWidth, h: el.offsetHeight };
      termSocket.resize(id, t.cols, t.rows);
    };
    resize();

    if (document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!disposed) {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(resize);
        }
      });
    }

    const pin = (w: number, h: number) => Object.assign(el.style, { top: "auto", right: "auto", width: `${w}px`, height: `${h}px` });
    const unpin = () => Object.assign(el.style, { top: "", right: "", width: "", height: "" });
    let held: { w: number; h: number } | null = null;
    // A release that came while a smaller size was still being applied: the box it left, to settle once that is done.
    let missed: { w: number; h: number } | null = null;

    /** The box is smaller than the screen: true if the smaller size was started (see release). */
    const shrink = (was: { w: number; h: number }) => {
      // Hidden (shrunk to a bar) keeps its size; as large or larger is fitted as usual.
      if (!el.offsetWidth || !el.offsetHeight) return false;
      const d = f.proposeDimensions();
      if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows) || (d.cols >= t.cols && d.rows >= t.rows)) return false;
      // Nothing reads this while deferring (resize returns early); once applied, the screen is fitted to this box.
      screenBox = { w: el.offsetWidth, h: el.offsetHeight };
      // Smaller: back as it was (no paint in between) until the program has redrawn for the new size.
      pin(was.w, was.h);
      deferring.current = true;
      termSocket.resize(id, d.cols, d.rows);
      place.resizeWhenRedrawn(d.cols, d.rows, applied);
      return true;
    };

    // The smaller size is in. Moves that came meanwhile were dropped (resize ignores them while deferring): catch up with the latest.
    const applied = () => {
      if (disposed) return;
      deferring.current = false;
      const again = missed;
      missed = null;
      if (held) {
        // A newer hold is still on: its pin stays until its own release; fit to it as the dropped observer would have.
        resize();
        return;
      }
      unpin();
      if (!again || !shrink(again)) resize();
    };

    const unhold = registerHold(el, {
      hold(w, h) {
        held = { w, h };
        pin(w, h); // a larger box fits now (ResizeObserver), the pane uncovering it as it grows
      },
      release() {
        const was = held;
        held = null;
        unpin();
        if (!was) return;
        // A smaller size is still being applied: settle this move when it is done.
        if (deferring.current) {
          missed = was;
          return;
        }
        shrink(was);
      },
    });

    const off = termSocket.subscribe(id, {
      snap: (d) => {
        place.reset();
        t.reset();
        t.write(d);
      },
      out: (d) => place.write(d),
    });
    const typed = t.onData((d) => {
      if (!HOST_ANSWERS.test(d)) termSocket.input(id, d);
    });

    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    ro.observe(el);
    if (focusOnMount) t.focus();

    return () => {
      disposed = true;
      deferring.current = false;
      cancelAnimationFrame(frame);
      el.removeEventListener("wheel", onWheel, { capture: true });
      rowWatch?.disconnect();
      place.dispose();
      unhold();
      ro.disconnect();
      typed.dispose();
      copying.dispose();
      off();
      t.dispose();
      term.current = null;
    };
    // Created once per pane with the theme, line height, letter spacing and contrast of the moment; a later theme or contrast is applied in place below.
  }, [id, focusOnMount]);

  // The app switched light or dark: recolour without redrawing from scratch.
  useEffect(() => {
    if (term.current) term.current.options.theme = theme;
  }, [theme]);

  // The contrast floor changed with it: xterm repaints the cells already on screen.
  useEffect(() => {
    if (term.current) term.current.options.minimumContrastRatio = minContrast;
  }, [minContrast]);

  // Codex's welcome logo, brightened while it sits still. The logo is found by its shape (lib/termLogo) in the rows xterm drew, once
  // no row has changed for LOGO_IDLE_MS, and only in the alternate buffer; its glyph spans get a brightness filter, nothing else does.
  // A row xterm redraws brings new spans, so the lift is dropped at once and, a pause later, put back if the logo is still there:
  // playback is as authored, and a paint that leaves the logo's rows alone leaves its lift alone. The buffer, the host's snapshot and
  // the colours are never touched. A new terminal, a resize, a snapshot, a buffer switch and the prop changing all end up here.
  useEffect(() => {
    const t = term.current;
    const rows = logoLift ? t?.element?.querySelector<HTMLElement>(".xterm-rows") : null;
    if (!t || !rows || !logoLift) return;
    const lifted = new Set<HTMLElement>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clear = () => {
      for (const s of lifted) s.style.filter = "";
      lifted.clear();
    };
    const settle = () => {
      clear();
      if (t.buffer.active.type !== "alternate") return;
      const rowEls = Array.from(rows.children);
      for (const y of logoRows(rowEls.map((r) => r.textContent ?? ""))) {
        for (const s of Array.from(rowEls[y].children) as HTMLElement[]) {
          if (!isLogoText(s.textContent ?? "")) continue;
          s.style.filter = `brightness(${logoLift})`;
          lifted.add(s);
        }
      }
    };
    const rearm = () => {
      clearTimeout(timer);
      timer = setTimeout(settle, LOGO_IDLE_MS);
    };
    // Only the rows' children are watched, not styles: setting the filter here does not wake it.
    const watch = new MutationObserver(() => {
      if ([...lifted].some((s) => !s.isConnected)) clear();
      rearm();
    });
    watch.observe(rows, { childList: true, subtree: true });
    const switched = t.buffer.onBufferChange(() => {
      clear();
      rearm();
    });
    rearm();
    return () => {
      clearTimeout(timer);
      watch.disconnect();
      switched.dispose();
      clear();
    };
  }, [logoLift, id, focusOnMount]);

  // A tab shown again: fit it to its pane and repaint.
  useEffect(() => {
    if (!visible || !term.current) return;
    requestAnimationFrame(() => {
      if (deferring.current) return;
      try {
        fit.current?.fit();
        termSocket.resize(id, term.current!.cols, term.current!.rows);
        term.current!.refresh(0, term.current!.rows - 1);
      } catch {
        // disposed in between
      }
    });
  }, [visible, id]);

  return (
    <div
      ref={box}
      // The workspace holds this box at one size while its pane moves (lib/termHold).
      data-term-box
      className={`absolute inset-0 ${inset ? "" : "px-1.5 py-1"}`}
      style={{ background: theme.background, visibility: visible ? "visible" : "hidden" }}
      onMouseDown={() => term.current?.focus()}
    >
      {inset && <div ref={host} className="absolute" style={{ left: inset.x, right: inset.x, top: inset.top, bottom: inset.bottom }} />}
    </div>
  );
}
