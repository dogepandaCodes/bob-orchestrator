import { useCallback, useEffect, useState } from "react";

/**
 * Development only: the dev server's bridge runs code it loaded once (see
 * `bobBridge` in vite.config.ts). When that code changes the server says so,
 * by a message to the open page and by GET /bob-api/dev for a page loaded later.
 * Restarting the dev server loads it again, and reloads the page.
 */
export function useBridgeStale() {
  const [stale, setStale] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    fetch("/bob-api/dev")
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!gone && body?.bridgeStale === true) setStale(true);
      })
      .catch(() => {});
    const hot = import.meta.hot;
    const onStale = () => setStale(true);
    hot?.on("orchestrator:bridge-stale", onStale);
    return () => {
      gone = true;
      hot?.off("orchestrator:bridge-stale", onStale);
    };
  }, []);

  const restart = useCallback(async () => {
    setRestarting(true);
    setError(null);
    try {
      const res = await fetch("/bob-api/dev/restart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw new Error(`The dev server answered ${res.status}.`);
      // The server restarts and Vite reloads the page; until then, the button stays busy.
    } catch (e) {
      setRestarting(false);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  return { stale, restarting, error, restart, dismiss: () => setStale(false) };
}
