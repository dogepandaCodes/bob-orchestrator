/**
 * Development only: a page caught in the middle of a multi-file edit (a change
 * applied, a branch switched) reloads itself rather than staying blank.
 *
 * Vite handles its messages one at a time: a hot update waits for its new
 * module, and the "server restarted, reload" message waits behind it. When the
 * dev server restarts while an update's module is being fetched (an edit to
 * vite.config.ts, or the user's "Restart now"), that fetch can hang for good,
 * and with it the reload; the updates before it are in, the rest are not, and
 * a render error from the mix unmounts the app. So: an update that hasn't
 * finished in STUCK_MS reloads the page, and so does a render error within
 * RECENT_MS of an update (at most once in RELOAD_GAP_MS, so a real bug shows
 * its error instead of looping).
 */
const STUCK_MS = 8_000;
const RECENT_MS = 15_000;
const RELOAD_GAP_MS = 30_000;
const RELOADED_AT = "orchestrator.devReloadedAt";

let lastUpdate = 0;

/** Watches Vite's hot updates: one still unfinished after STUCK_MS reloads the page. */
export function watchHotUpdates(): void {
  const hot = import.meta.hot;
  if (!hot) return;
  let stuck: ReturnType<typeof setTimeout> | undefined;
  hot.on("vite:beforeUpdate", () => {
    lastUpdate = Date.now();
    clearTimeout(stuck);
    stuck = setTimeout(() => location.reload(), STUCK_MS);
  });
  hot.on("vite:afterUpdate", () => {
    lastUpdate = Date.now();
    clearTimeout(stuck);
  });
}

/** A render error just after a hot update: reloads the page, unless it did so moments ago. → whether it reloads. */
export function reloadAfterHotError(): boolean {
  if (!import.meta.hot || Date.now() - lastUpdate > RECENT_MS) return false;
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(RELOADED_AT)) || 0;
  } catch {
    // Blocked storage: no record of the last reload, so reload.
  }
  if (Date.now() - last < RELOAD_GAP_MS) return false;
  try {
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  } catch {
    // As above.
  }
  location.reload();
  return true;
}
