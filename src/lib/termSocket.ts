import type { TermSession } from "./term";
import type { TermAppearance } from "./termTheme";

/**
 * The page's one WebSocket to the terminal host, and what it has heard of the
 * session. Kept apart from lib/term.ts (the React hook) so it loads, and can
 * be tested, without React.
 */

type Listener = { snap: (data: string) => void; out: (data: string) => void };

export class TermSocket {
  private ws: WebSocket | null = null;
  private listeners = new Map<string, Set<Listener>>();
  private sessionListeners = new Set<(s: TermSession) => void>();
  private retry = 0;
  private wanted = 0;
  /**
   * The size each pane's view wants, kept while a view shows it. `confirmed`: a session frame has since
   * reported that size, so the host has it and the page stops resending it on a mismatch.
   */
  private sizes = new Map<string, { cols: number; rows: number; confirmed: boolean }>();
  /**
   * What the host last said of the session, closed (`{ open: false }`) included: that is its word, and
   * it stands until the next frame, over a dropped connection too. Null: nothing heard since the
   * socket was last wanted, so the session is unknown, not closed.
   */
  session: TermSession | null = null;
  /** The page's terminal colours, for the host to answer programs' colour queries with. */
  appearance: TermAppearance | null = null;

  /** Connect while anything is watching; reconnect after a drop. */
  hold(): () => void {
    this.wanted++;
    if (!this.ws) this.connect();
    return () => {
      this.wanted--;
      if (this.wanted === 0) {
        this.ws?.close();
        this.ws = null;
        // Nobody watches, so nobody keeps this current: the next watcher must not start from it.
        this.session = null;
      }
    };
  }

  private connect() {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/bob-api/term`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      if (this.appearance) this.send({ t: "appearance", ...this.appearance });
      for (const [id, want] of this.sizes) {
        want.confirmed = false;
        this.sendSize(id);
      }
    };
    ws.onmessage = (e) => {
      // A socket let go of (the last watcher left) may still deliver what was on its way.
      if (this.ws !== ws) return;
      let m: { t: string; id?: string; d?: string; session?: TermSession };
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.t === "session" && m.session) {
        this.session = m.session;
        // A pane the host has not yet sized as its view wants has missed the size: send it again. Once the host
        // has confirmed it, a mismatch is another page's doing, and resending would only make the two fight.
        for (const p of m.session.panes ?? []) {
          const want = this.sizes.get(p.id);
          if (!want) continue;
          if (want.cols === p.cols && want.rows === p.rows) want.confirmed = true;
          else if (!want.confirmed) this.sendSize(p.id);
        }
        for (const fn of this.sessionListeners) fn(m.session);
      } else if (m.id && typeof m.d === "string") {
        for (const l of this.listeners.get(m.id) ?? []) (m.t === "snap" ? l.snap : l.out)(m.d);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      // A drop keeps the session and the sizes: the reconnect's first frame replaces the one, and the sizes go again.
      if (this.wanted > 0) {
        const delay = Math.min(5000, 300 * 2 ** this.retry++);
        setTimeout(() => {
          if (this.wanted > 0 && !this.ws) this.connect();
        }, delay);
      }
    };
  }

  private send(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** Sends the size wanted for a pane; a closed socket drops it, and the next open sends it again. */
  private sendSize(id: string) {
    const want = this.sizes.get(id);
    if (want) this.send({ t: "size", id, cols: want.cols, rows: want.rows });
  }

  subscribe(id: string, l: Listener): () => void {
    if (!this.listeners.has(id)) this.listeners.set(id, new Set());
    this.listeners.get(id)!.add(l);
    // A view mounted mid-stream starts from the screen as it stands.
    this.send({ t: "snap", id });
    return () => {
      const set = this.listeners.get(id);
      set?.delete(l);
      // The last view gone, the size it wanted is no longer wanted.
      if (!set?.size) this.sizes.delete(id);
    };
  }

  onSession(fn: (s: TermSession) => void): () => void {
    this.sessionListeners.add(fn);
    return () => this.sessionListeners.delete(fn);
  }

  /** The app switched light or dark (or theme): the host answers with the new colours from now on. */
  setAppearance(a: TermAppearance) {
    if (JSON.stringify(a) === JSON.stringify(this.appearance)) return;
    this.appearance = a;
    this.send({ t: "appearance", ...a });
  }

  /** Signed out with dev mode on screen: nothing typed reaches a pane until sign-in. */
  private locked = false;
  setLocked(locked: boolean) {
    this.locked = locked;
  }

  input(id: string, d: string) {
    if (this.locked) return;
    this.send({ t: "in", id, d });
  }

  resize(id: string, cols: number, rows: number) {
    const want = this.sizes.get(id);
    if (want?.cols === cols && want.rows === rows) return;
    this.sizes.set(id, { cols, rows, confirmed: false });
    this.sendSize(id);
  }
}

export const termSocket = new TermSocket();

/**
 * The session the page shows. The host's word over the WebSocket (`live`) is
 * the truth once it is known, a closed session included; the HTTP status
 * (`http`) is only refreshed now and then, so it speaks only before that.
 */
export function chooseSession(live: TermSession | null, http: TermSession | undefined): TermSession {
  return live ?? http ?? { open: false };
}

/**
 * What tells one open session from the next. The workspace is keyed by it, so
 * a new session gets new terminals, sized and snapshotted afresh, instead of
 * the last session's screens under the same pane ids. A model switch keeps it.
 */
export function workspaceKey(session: TermSession): string {
  return `${session.opened ?? ""}|${session.cli ?? ""}|${session.repo ?? ""}`;
}
