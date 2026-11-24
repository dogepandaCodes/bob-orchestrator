import type { ProviderId } from "./themes";
import type { Turn } from "./useChat";

/**
 * Chat sessions, kept in this browser's IndexedDB until there is a server to
 * hold them (Supabase is planned — this module is the seam: swap these five
 * functions and nothing else changes).
 *
 * IndexedDB rather than localStorage: a session carries Bob's results
 * verbatim — reports, diffs — and localStorage's few megabytes would run out
 * after a handful. Keys never enter a session; they stay in localStorage.
 */
export interface SavedSession {
  id: string;
  /** The first thing the user asked, shortened. */
  title: string;
  created: number;
  updated: number;
  /** Providers in the order the conversation used them. */
  trail: ProviderId[];
  /** The repo Bob was working in. */
  repo?: { path: string; name: string };
  turns: Turn[];
}

const DB = "orchestrator";
const STORE = "sessions";

let opened: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  return (opened ??= new Promise((ok, fail) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => {
      opened = null;
      fail(req.error ?? new Error("IndexedDB is unavailable."));
    };
  }));
}

async function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const store = (await db()).transaction(STORE, mode).objectStore(STORE);
  return new Promise((ok, fail) => {
    const req = op(store);
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error ?? new Error("IndexedDB request failed."));
  });
}

export const saveSession = (session: SavedSession) => run("readwrite", (s) => s.put(session)).then(() => undefined);

export const loadSession = (id: string) => run<SavedSession | undefined>("readonly", (s) => s.get(id));

/** Newest first. */
export const listSessions = () =>
  run<SavedSession[]>("readonly", (s) => s.getAll()).then((all) => all.sort((a, b) => b.updated - a.updated));

export const deleteSession = (id: string) => run("readwrite", (s) => s.delete(id)).then(() => undefined);

/* ----------------------------------------------------------------- helpers */

// The tab's current session survives reloads of the same tab, so a reload
// keeps writing to one record instead of starting a duplicate.
const CURRENT = "orchestrator.session";

export function currentSessionId(): string {
  try {
    const id = sessionStorage.getItem(CURRENT);
    if (id) return id;
  } catch {
    // private windows; a fresh id per load is the fallback
  }
  return startSessionId();
}

export function startSessionId(): string {
  const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    sessionStorage.setItem(CURRENT, id);
  } catch {
    // as above
  }
  return id;
}

export function titleOf(turns: Turn[]): string {
  const first = turns.find((t) => t.role === "user")?.text.replace(/\s+/g, " ").trim() ?? "";
  return first.length > 80 ? `${first.slice(0, 77)}…` : first || "Untitled chat";
}

/** Which providers answered, in order, with repeats folded. */
export function trailOf(turns: Turn[]): ProviderId[] {
  const trail: ProviderId[] = [];
  for (const t of turns) if (t.role === "assistant" && trail.at(-1) !== t.provider) trail.push(t.provider);
  return trail;
}
