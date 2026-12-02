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
  /** Marks a browser chat among the dev-mode records the Context page lists beside it. */
  kind?: "chat";
  /** The first thing the user asked, shortened. */
  title: string;
  created: number;
  updated: number;
  /** Providers in the order the conversation used them. */
  trail: ProviderId[];
  /** The repo Bob was working in. */
  repo?: { path: string; name: string };
  /** A model's summary of the conversation, as dev-mode records have it. Autosave never writes it. */
  summary?: { title: string; text: string; at: number } | null;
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

// Turn lists that match what is stored: restored from a record, or written to
// one. Saving such a list again would only move the record's `updated`.
const stored = new WeakSet<Turn[]>();

export const markStored = (turns: Turn[]) => void stored.add(turns);

export const isStored = (turns: Turn[]) => stored.has(turns);

/**
 * Autosave rebuilds the whole record, so what it doesn't know is kept from the
 * stored one: when the chat began, the repo it was begun in, and its summary.
 */
export async function saveSession(session: SavedSession): Promise<void> {
  const store = (await db()).transaction(STORE, "readwrite").objectStore(STORE);
  await new Promise<void>((ok, fail) => {
    const read = store.get(session.id);
    read.onerror = () => fail(read.error ?? new Error("IndexedDB request failed."));
    read.onsuccess = () => {
      const old = read.result as SavedSession | undefined;
      const write = store.put(
        old ? { ...session, created: old.created, repo: old.repo ?? session.repo, summary: old.summary ?? session.summary } : session,
      );
      write.onsuccess = () => {
        markStored(session.turns);
        ok();
      };
      write.onerror = () => fail(write.error ?? new Error("IndexedDB request failed."));
    };
  });
}

/**
 * Writes only the summary onto the stored record. `updated`, `turns` and the
 * rest stay as they are, and no turn list is marked or unmarked, so a summary
 * never reads as the chat having been used. Nothing happens when the record is gone.
 */
export async function saveSessionSummary(id: string, summary: NonNullable<SavedSession["summary"]>): Promise<void> {
  const store = (await db()).transaction(STORE, "readwrite").objectStore(STORE);
  await new Promise<void>((ok, fail) => {
    const read = store.get(id);
    read.onerror = () => fail(read.error ?? new Error("IndexedDB request failed."));
    read.onsuccess = () => {
      const old = read.result as SavedSession | undefined;
      if (!old) return ok();
      const write = store.put({ ...old, summary });
      write.onsuccess = () => ok();
      write.onerror = () => fail(write.error ?? new Error("IndexedDB request failed."));
    };
  });
}

export const loadSession = (id: string) => run<SavedSession | undefined>("readonly", (s) => s.get(id));

/** Newest first. */
export const listSessions = () =>
  run<SavedSession[]>("readonly", (s) => s.getAll()).then((all) => all.sort((a, b) => b.updated - a.updated));

export const deleteSession = (id: string) => run("readwrite", (s) => s.delete(id)).then(() => undefined);

/* ----------------------------------------------------------------- helpers */

// The tab's current session survives reloads of the same tab, so a reload
// keeps writing to one record instead of starting a duplicate.
const CURRENT = "orchestrator.session";
// Where the id lives when sessionStorage is blocked: until the page reloads.
let memory: string | null = null;

export function currentSessionId(): string {
  try {
    const id = sessionStorage.getItem(CURRENT);
    if (id) return id;
  } catch {
    // private windows; the id then lasts until the page is reloaded
    if (memory) return memory;
  }
  return startSessionId();
}

/** Makes `id` the tab's current session: a resumed chat keeps saving to its own record. */
export function adoptSessionId(id: string): void {
  memory = id;
  try {
    sessionStorage.setItem(CURRENT, id);
  } catch {
    // as above
  }
}

export function startSessionId(): string {
  const id = `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  adoptSessionId(id);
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
