import { useCallback, useSyncExternalStore } from "react";
import { termSocket } from "./termSocket";

export { termSocket, chooseSession, workspaceKey } from "./termSocket";

/**
 * Dev mode's terminals, as the page sees them. They live in the terminal
 * host (mcp/term/host.mjs); one WebSocket per page (lib/termSocket.ts) carries
 * every pane's screen out and the user's typing and pane sizes in. The page
 * only draws.
 */
export interface PaneInfo {
  id: string;
  title: string;
  kind: "orchestrator" | "bob";
  role: string | null;
  slot: number | null;
  alive: boolean;
  /** The size the pane's program draws in, as the host has it. */
  cols: number;
  rows: number;
  /** The orchestrator's CLI is waiting for the page's first size before it starts. */
  starting?: boolean;
  busy: boolean;
}

export interface ContextUsage {
  /** Tokens in the conversation the model sees now. */
  used: number;
  /** The model's context window, in tokens. */
  window: number | null;
  model: string | null;
}

export interface TermSession {
  open: boolean;
  repo?: string;
  cli?: string;
  cliName?: string;
  /** `effort` is null only for a model that takes no levels. */
  auth?: { kind: "ica" | "login"; gateway?: string; model?: string | null; effort?: string | null };
  /** The models to pick from: with ICA the ones this key can use with the CLI, newest first; with its own account the CLI's list. */
  models?: string[];
  /** Each model's display name, for the menu and the toolbar; the id itself when there is no better one. */
  labels?: Record<string, string>;
  /** The reasoning-effort levels each model takes; none for a model that takes none. */
  efforts?: Record<string, string[]>;
  /** ICA only: models listed for the key that refused it, and why. */
  refused?: { model: string; reason: string }[];
  /** The orchestrator's CLI is restarting on another model. */
  switching?: boolean;
  /**
   * How full the orchestrator's context window is, as its CLI counts it.
   * `window` is null when the CLI doesn't know the model's size; the whole
   * thing is null until there is a first reading.
   */
  context?: ContextUsage | null;
  /** The id of this conversation's history record; its file exists once something was typed. Null before the CLI starts. */
  record?: string | null;
  opened?: number;
  panes?: PaneInfo[];
}

/**
 * The live session, pushed by the host as panes open, close and get busy.
 * Null while the host hasn't been heard yet, and always when disabled: a
 * disabled hook never shows the session it last saw.
 */
export function useTermSession(enabled: boolean): TermSession | null {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!enabled) return () => {};
      const release = termSocket.hold();
      const off = termSocket.onSession(notify);
      return () => {
        off();
        release();
      };
    },
    [enabled],
  );
  return useSyncExternalStore(subscribe, () => (enabled ? termSocket.session : null));
}
