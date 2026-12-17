import { useEffect, useState } from "react";

/**
 * Working on another machine over ssh (mcp/remote/connection.mjs). The bridge
 * does the connecting; the page shows its state, answers what ssh asks, and
 * reloads when the machine it works on changes, so every page reads from the
 * new one at once.
 */

const API = "/bob-api/remote";

export type RemotePhase = "idle" | "connecting" | "connected" | "lost" | "failed";

/** Something ssh asks: a password or passphrase, yes or no to a new host's key, or a notice. */
export interface RemotePrompt {
  id: string;
  text: string;
  kind: "secret" | "yesno" | "confirm" | "notice";
}

export interface RemoteInfo {
  os: string;
  arch: string;
  hostname: string | null;
  home: string;
  node: string;
  git: boolean;
  bob: boolean;
  version: string;
  /** Whether dev mode's terminals can run there; null until the host has said. */
  pty: boolean | null;
  /** Whether Bob's key is set there: `shell` is the login shell's name, `from` the shell whose profile had it. Null until the host has said. */
  bobKey: { set: boolean; shell: string; from: string | null } | null;
}

export interface RemoteState {
  /** Where the bridge's requests go now. */
  target: "local" | "remote";
  phase: RemotePhase;
  host: string | null;
  step: string | null;
  prompt: RemotePrompt | null;
  error: string | null;
  detail: string | null;
  info: RemoteInfo | null;
  connectedAt: number | null;
}

export interface SshHost {
  alias: string;
  hostName: string | null;
  user: string | null;
  port: string | null;
}

let state: RemoteState | null = null;
/** False when the bridge has no remote routes (an older one): the page then shows nothing of this. */
let available = true;
const listeners = new Set<(s: RemoteState | null) => void>();
let timer: number | undefined;
let loadedOn: string | null = null;
let sawLost = false;

const machineOf = (s: RemoteState) => (s.target === "remote" ? `remote:${s.host}` : "local");

function publish(next: RemoteState) {
  state = next;
  if (loadedOn === null) loadedOn = machineOf(next);
  if (next.phase === "lost" || next.phase === "failed") sawLost = sawLost || next.target === "remote";
  // The machine changed under this page (connected, back to this one, or reconnected after a drop): start afresh on it.
  const settled = next.phase === "connected" || next.target === "local";
  if (settled && (machineOf(next) !== loadedOn || (sawLost && next.phase === "connected"))) {
    window.location.reload();
    return;
  }
  for (const fn of listeners) fn(state);
  schedule();
}

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `The bridge answered ${res.status}.`);
  return body as T;
}

export async function refreshRemote(): Promise<void> {
  try {
    const res = await fetch(API, { cache: "no-store" });
    if (res.status === 404) {
      available = false;
      return;
    }
    publish(await parse<RemoteState>(res));
  } catch {
    // The bridge is restarting; the next poll asks again.
    schedule();
  }
}

/** Often while something is happening, rarely otherwise: a dropped connection still shows within seconds. */
function schedule() {
  window.clearTimeout(timer);
  if (!available) return;
  const ms = !state ? 5_000 : state.phase === "connecting" ? 600 : state.target === "remote" ? 4_000 : 30_000;
  timer = window.setTimeout(() => void refreshRemote(), ms);
}

const post = <T>(path: string, body: unknown) =>
  fetch(`${API}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => parse<T>(r));

export async function connectRemote(host: string): Promise<void> {
  publish(await post<RemoteState>("/connect", { host }));
}

/** `answer` null cancels the question (ssh then gives up, or asks the next way in). */
export async function answerRemote(id: string, answer: string | null): Promise<void> {
  publish(await post<RemoteState>("/answer", { id, answer }));
}

/** Back to this machine: ends the connection or the attempt. */
export async function disconnectRemote(): Promise<void> {
  publish(await post<RemoteState>("/disconnect", {}));
}

export async function sshHosts(): Promise<{ config: SshHost[]; recent: string[] }> {
  return parse(await fetch(`${API}/hosts`, { cache: "no-store" }));
}

if (typeof window !== "undefined") {
  void refreshRemote();
  window.addEventListener("focus", () => void refreshRemote());
}

/** The connection's state, or null before the first answer (or with no remote support). */
export function useRemote(): RemoteState | null {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    setS(state);
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}

/** The host the page works on, when it is a remote one. */
export const remoteHost = (s: RemoteState | null) => (s?.target === "remote" ? s.host : null);
