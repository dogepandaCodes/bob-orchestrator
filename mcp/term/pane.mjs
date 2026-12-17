import { chmodSync, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { shellPalette } from "./shellTheme.mjs";
import { ptyCommand } from "../which.mjs";
import { createRecolour } from "./recolour.mjs";

/**
 * One terminal pane in dev mode: a real pseudo-terminal running a program,
 * plus a headless copy of its screen kept here. The copy is what lets the
 * host read the screen (to know when Bob is ready) and hand a page that
 * connects — or reconnects — the screen as it stands, scrollback included.
 * Pages only render; this is where the terminal lives.
 */
const require = createRequire(import.meta.url);
const pty = require("node-pty");
const WIN = process.platform === "win32";
const { Terminal } = require("@xterm/headless");
const { SerializeAddon } = require("@xterm/addon-serialize");

// node-pty's prebuilt spawn-helper loses its execute bit when npm skips the
// package's postinstall; spawning then fails with "posix_spawnp failed".
try {
  const helper = join(dirname(require.resolve("node-pty/package.json")), "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper");
  if (existsSync(helper) && !(statSync(helper).mode & 0o111)) chmodSync(helper, 0o755);
} catch {
  // a source build keeps its own helper
}

// A dev server started from inside an agent session (Claude Code, say) hands
// that session's markers down to everything it starts. A CLI that inherits
// them takes itself for the parent's child: it reports to the parent's socket
// and keeps no conversation of its own. User settings such as
// CLAUDE_CODE_USE_BEDROCK pass; the session's own variables don't. Nor does
// ELECTRON_RUN_AS_NODE, from the desktop app (mcp/node.mjs) or an editor such
// as VS Code: an Electron program started in a pane would run as plain Node.
const INHERITED = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_[A-Z0-9_]*|CLAUDE_CODE_(?!USE_|MAX_|DISABLE_)[A-Z0-9_]*|ELECTRON_RUN_AS_NODE)$/;
const ownEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !INHERITED.test(k)));

/** The mouse report formats xterm.js takes, by mode: SGR (1006) and SGR in pixels (1016). Any other is the default. */
const MOUSE_ENCODINGS = [1006, 1016];

export const C = { reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m", cyan: "\x1b[36m", red: "\x1b[31m", hi: "\x1b[1;30;43m" };

/**
 * The page's terminal colours, light or dark like the app. Programs ask the
 * terminal for its background once, at start (OSC 11), and pick their own
 * light or dark palette from the answer: Claude Code on its auto theme, Bob,
 * Codex, OpenCode. Bob waits only 100 ms for it, too short for a round trip
 * to a page, and a program may start with no page connected; so the host
 * answers, from what the page last said. Dark, as before, until it says.
 *
 * The orchestrator's pane answers from its provider's palette (`shell`, set by
 * the host before each start; see shellTheme.mjs) in the page's current dark
 * or light, and from the page's own orchestrator colours when it has none.
 */
const HEX = /^#[0-9a-f]{6}$/i;
let appearance = {
  dark: true,
  panes: { orchestrator: { background: "#141a29", foreground: "#e6e9f0" }, bob: { background: "#161616", foreground: "#dcdcdc" } },
};

/** Takes the page's colours: { dark, panes: { orchestrator, bob: { background, foreground } } }. Whether they changed. */
export function setAppearance(next) {
  const pane = (p) => (p && HEX.test(p.background) && HEX.test(p.foreground) ? { background: p.background, foreground: p.foreground } : null);
  const orchestrator = pane(next?.panes?.orchestrator);
  const bob = pane(next?.panes?.bob);
  if (typeof next?.dark !== "boolean" || !orchestrator || !bob) return false;
  const value = { dark: next.dark, panes: { orchestrator, bob } };
  if (JSON.stringify(value) === JSON.stringify(appearance)) return false;
  appearance = value;
  return true;
}

/** #rrggbb as an OSC colour report: rgb:rrrr/gggg/bbbb. */
const oscColor = (hex) => `rgb:${[1, 3, 5].map((i) => hex.slice(i, i + 2).repeat(2)).join("/")}`;
const has = (params, n) => params.some((p) => p === n || (Array.isArray(p) && p.includes(n)));

export class Pane {
  /** @param {{ id: string, title: string, kind: "orchestrator" | "bob", role?: string, slot?: number, cols?: number, rows?: number, emit: (id: string, data: string) => void }} o */
  constructor({ id, title, kind, role = null, slot = null, cols = 100, rows = 30, emit }) {
    Object.assign(this, { id, title, kind, role, slot });
    this.emit = emit;
    this.cols = cols;
    this.rows = rows;
    // Whether a page has reported a size for the pane yet.
    this.sized = false;
    this.starting = false;
    this.restarting = false;
    // The provider the pane's program is started for; null: no provider's look, the page's colours.
    this.shell = null;
    this.term = new Terminal({ cols: this.cols, rows: this.rows, scrollback: 5000, allowProposedApi: true });
    this.serializer = new SerializeAddon();
    this.term.loadAddon(this.serializer);
    // The headless copy answers the program's terminal queries (cursor
    // position, device attributes), so a program never waits on a page.
    this.term.onData((reply) => this.proc?.write(reply));
    this.proc = null;
    this.onExit = null;
    this.onInput = null;
    this.sendFocus = false;
    this.focused = null;
    this.nudgeTimer = null;
    this.answersColours();
  }

  /**
   * Colour queries, answered from the page's colours: foreground (OSC 10) and
   * background (OSC 11). And the colour-scheme reports a program can ask for
   * (CSI ? 996 n) or subscribe to (mode 2031), so one that subscribed hears
   * when the app switches between light and dark.
   */
  answersColours() {
    const colours = () =>
      this.kind === "orchestrator" ? ((this.shell && shellPalette(this.shell, appearance.dark)?.terminal) || appearance.panes.orchestrator) : appearance.panes.bob;
    const report = (code) => (data) => {
      if (data !== "?") return false;
      this.proc?.write(`\x1b]${code};${oscColor(code === 10 ? colours().foreground : colours().background)}\x1b\\`);
      return true;
    };
    this.term.parser.registerOscHandler(10, report(10));
    this.term.parser.registerOscHandler(11, report(11));
    this.followsScheme = false;
    this.sendFocus = false;
    this.mouseEncoding = null;
    const mode = (on) => (params) => {
      if (has(params, 2031)) this.followsScheme = on;
      if (has(params, 1004)) this.sendFocus = on;
      // The mouse report format, as xterm sets it: the last one turned on wins; turning the current one off returns to the default.
      for (const code of MOUSE_ENCODINGS) {
        if (!has(params, code)) continue;
        if (on) this.mouseEncoding = code;
        else if (this.mouseEncoding === code) this.mouseEncoding = null;
      }
      return false; // the copy keeps handling the other modes in the same sequence
    };
    // A full reset (RIS) puts the format back to the default, as it does in the copy.
    this.term.parser.registerEscHandler({ final: "c" }, () => {
      this.mouseEncoding = null;
      return false;
    });
    this.term.parser.registerCsiHandler({ prefix: "?", final: "h" }, mode(true));
    this.term.parser.registerCsiHandler({ prefix: "?", final: "l" }, mode(false));
    this.term.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, (params) => {
      if (params[0] !== 2031) return false;
      this.proc?.write(`\x1b[?2031;${this.followsScheme ? 1 : 2}$y`);
      return true;
    });
    this.term.parser.registerCsiHandler({ prefix: "?", final: "n" }, (params) => {
      if (params[0] !== 996) return false;
      this.schemeReport();
      return true;
    });
  }

  /** Tells the program whether the scheme is dark (1) or light (2). */
  schemeReport() {
    this.proc?.write(`\x1b[?997;${appearance.dark ? 1 : 2}n`);
  }

  /** The app switched between light and dark: tell a program that subscribed. */
  schemeChanged() {
    if (this.followsScheme) {
      this.schemeReport();
      return;
    }
    if (this.kind === "orchestrator" && this.alive && !this.starting && this.sendFocus) {
      this.nudgeFocus();
    }
  }

  nudgeFocus() {
    this.cancelNudge();
    this.nudgeTimer = setTimeout(() => {
      this.nudgeTimer = null;
      if (!this.alive || this.starting || !this.sendFocus) return;
      const nudge = this.focused ? "\x1b[O\x1b[I" : "\x1b[I\x1b[O";
      this.proc?.write(nudge);
    }, 150);
    this.nudgeTimer.unref?.();
  }

  cancelNudge() {
    if (this.nudgeTimer) {
      clearTimeout(this.nudgeTimer);
      this.nudgeTimer = null;
    }
  }

  /** Output from the program, or a line the host writes itself. */
  output(data) {
    this.term.write(data);
    this.emit(this.id, data);
  }

  print(text) {
    this.output(text.replace(/\r?\n/g, "\r\n"));
  }

  /**
   * Scrolls everything on screen up into the history, from the bottom row so
   * lines under the cursor go too, and resolves once the host's copy has it:
   * that copy takes writes asynchronously, so screen() lags a write by a tick.
   */
  scrollAway() {
    this.output(`\x1b[${this.rows};1H` + "\r\n".repeat(this.rows));
    return new Promise((done) => this.term.write("", done));
  }

  /** Calls `done` once everything written so far is parsed: snapshot() then has all of it, and none written after. */
  whenParsed(done) {
    this.term.write("", done);
  }

  get alive() {
    return Boolean(this.proc);
  }

  /**
   * Starts the program. `recolour`, for Claude Code's orchestrator pane only,
   * is `true` or `{ log }`: its output goes through the recolour layer (see
   * recolour.mjs) on the way to the headless copy and the pages, so a
   * snapshot matches the live stream; `log` gets the layer's diagnostics.
   */
  spawn(file, args, { cwd, env, recolour = false }) {
    this.restarting = false;
    // A new program hasn't subscribed to anything yet.
    this.followsScheme = false;
    this.sendFocus = false;
    this.focused = null;
    this.cancelNudge();
    const fullEnv = { ...ownEnv(), ...env, TERM: "xterm-256color", COLORTERM: "truecolor" };
    // On Windows (ConPTY), the real program behind an npm .cmd wrapper, so its arguments arrive intact.
    const run = ptyCommand(file, args, fullEnv);
    const proc = pty.spawn(run.file, run.args, {
      name: "xterm-256color",
      cols: this.cols,
      rows: this.rows,
      cwd,
      env: fullEnv,
    });
    this.proc = proc;
    const layer = recolour ? createRecolour({ log: recolour.log }) : null;
    proc.onData((d) => {
      // The layer holds back a sequence cut at the end of a chunk, so a chunk can come out empty.
      const out = layer ? layer.write(d) : d;
      if (out) this.output(out);
    });
    return (this.exited = new Promise((done) => {
      proc.onExit(({ exitCode, signal }) => {
        this.cancelNudge();
        if (this.proc === proc) this.proc = null;
        // A sequence the layer held back, waiting for its end, goes out as it is.
        const held = layer?.flush();
        if (held) this.output(held);
        // A killed full-screen program can leave the alternate screen or a hidden cursor behind.
        if (!this.restarting) {
          this.output("\x1b[?1049l\x1b[?25h\x1b[0m");
        } else {
          this.output("\x1b[?25h\x1b[0m");
        }
        this.onExit?.(exitCode, signal);
        done(exitCode);
      });
    }));
  }

  /** Ends the program and waits until it has: politely, then by force. */
  async stop(graceMs = 4000) {
    this.cancelNudge();
    if (!this.proc) return;
    const exited = this.exited;
    this.kill("SIGTERM");
    const done = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), graceMs))]);
    if (!done) {
      this.kill("SIGKILL");
      await exited;
    }
  }

  /** Typing from a page. */
  input(data) {
    const lastIn = data.lastIndexOf("\x1b[I");
    const lastOut = data.lastIndexOf("\x1b[O");
    if (lastIn !== -1 || lastOut !== -1) {
      this.focused = lastIn > lastOut;
    }
    if (this.onInput?.(data) === false) return;
    this.proc?.write(data);
  }

  /** Pasted as the program asked for it: bracketed when it turned that on. */
  paste(text) {
    if (!this.proc) return;
    if (this.term.modes.bracketedPasteMode) this.proc.write(`\x1b[200~${text}\x1b[201~`);
    // Without bracketed paste a newline would submit; keep it one line.
    else this.proc.write(text.replace(/\r?\n/g, " "));
  }

  key(name) {
    // Arrows as the terminal sends them in the cursor-key mode the program set.
    const arrow = (c) => (this.term.modes.applicationCursorKeysMode ? `\x1bO${c}` : `\x1b[${c}`);
    const KEYS = { enter: "\r", escape: "\x1b", up: arrow("A"), down: arrow("B") };
    this.proc?.write(KEYS[name] ?? name);
  }

  resize(cols, rows) {
    cols = Math.max(20, Math.min(500, Math.floor(cols)));
    rows = Math.max(5, Math.min(300, Math.floor(rows)));
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    this.term.resize(cols, rows);
    try {
      this.proc?.resize(cols, rows);
    } catch {
      // exited between the check and the call
    }
  }

  /** The visible screen as text. */
  screen() {
    const buf = this.term.buffer.active;
    const lines = [];
    for (let i = 0; i < this.rows; i++) lines.push(buf.getLine(buf.viewportY + i)?.translateToString(true) ?? "");
    return lines.join("\n");
  }

  /** The last `n` lines of the scrollback and screen as text: a prompt taller than a short pane reads whole. */
  tail(n = 160) {
    const buf = this.term.buffer.active;
    const lines = [];
    for (let i = Math.max(0, buf.length - n); i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  }

  /**
   * The screen and scrollback as escape sequences, for a page that just connected. The
   * serializer restores mouse tracking but not the report format, so the format the program
   * chose is added: without it a page that took a snapshot of Codex (any-motion tracking, SGR
   * reports) sends old-style reports, which Codex misreads past column 95, so its wheel and
   * drag selection stop working.
   */
  snapshot() {
    const encoding = this.mouseEncoding ? `\x1b[?${this.mouseEncoding}h` : "";
    return this.serializer.serialize({ scrollback: 2000 }) + encoding;
  }

  kill(signal = "SIGTERM") {
    this.cancelNudge();
    try {
      // node-pty on Windows takes no signal (it throws, possibly later, on a deferred call): kill() ends the console's processes.
      if (WIN) this.proc?.kill();
      else this.proc?.kill(signal);
    } catch {
      // already gone
    }
  }

  info() {
    return { id: this.id, title: this.title, kind: this.kind, role: this.role, slot: this.slot, alive: this.alive, cols: this.cols, rows: this.rows };
  }
}
