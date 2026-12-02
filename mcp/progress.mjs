import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Where a tool call stands, for the client to show and to know it's alive.
 * server.mjs sets a reporter for each tools/call that carries a progress
 * token; code anywhere under that call says what it's doing with progress().
 * Outside a call, or for a client that asked for no progress, it does nothing.
 */
const current = new AsyncLocalStorage();

/** Runs `fn` with `report` as the reporter for everything it calls. */
export const withProgress = (report, fn) => (report ? current.run(report, fn) : fn());

/** Says where the current call stands: one short line, such as "Bob is working in the Reviewer tab". */
export const progress = (message) => current.getStore()?.(message);

/**
 * Which conversation a tool call came from: a browser chat (`s…`) or a dev-mode
 * conversation (`d…`). server.mjs sets it for every tools/call, null when the
 * caller didn't say; a change made under the call records it as its origin.
 */
const conversation = new AsyncLocalStorage();

/** Runs `fn` as a call from the conversation `id` (or none). */
export const withConversation = (id, fn) => conversation.run(id ?? null, fn);

/** Where the current call came from: { kind: "chat" | "dev", id }, or null. */
export function callOrigin() {
  const id = conversation.getStore();
  return id ? { kind: id.startsWith("d") ? "dev" : "chat", id } : null;
}
