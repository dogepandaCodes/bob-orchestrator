/**
 * What the terminal host (host.mjs) sends its pages: batched pane output and
 * pane snapshots. Kept apart so the rules that keep one session's screens out
 * of the next can be tested without starting a host.
 *
 * `clients` are WebSocket-like objects with `readyState`, `send` and `holds`
 * (pane id -> the snapshot on its way to that page and the output held for it).
 */
export function createStream({ batchMs = 8 } = {}) {
  const clients = new Set();
  const pending = new Map(); // pane id -> output not yet sent
  let flushTimer = null;

  function broadcast(msg) {
    const text = JSON.stringify(msg);
    for (const ws of clients) if (ws.readyState === 1) ws.send(text);
  }

  // Programs write in small pieces; a few milliseconds of batching keeps the
  // page from drawing every one.
  function emit(id, data) {
    pending.set(id, (pending.get(id) ?? "") + data);
    flushTimer ??= setTimeout(() => {
      flushTimer = null;
      for (const pid of [...pending.keys()]) flushPane(pid);
    }, batchMs);
  }

  function flushPane(id) {
    const d = pending.get(id);
    if (d === undefined) return;
    pending.delete(id);
    deliver(id, d);
  }

  // A page whose snapshot of the pane is on its way gets the output held, to be
  // sent after the snapshot; any other page gets it as it is.
  function deliver(id, d) {
    for (const ws of clients) {
      if (ws.readyState !== 1) continue;
      const hold = ws.holds.get(id);
      if (hold) hold.out.push(d);
      else ws.send(JSON.stringify({ t: "out", id, d }));
    }
  }

  /**
   * Sends a page the pane's screen. The screen is read once everything written
   * so far is parsed, so it holds all of that and none written after. Output
   * already written goes out first, and the snapshot holds it too: sent after,
   * it would be drawn twice. Output written later waits for the snapshot, so the
   * page's reset() can't wipe it.
   *
   * A hold belongs to the pane it was made for: a session that ended and one
   * that began since reuse pane ids, and a snapshot of the old pane must
   * neither stand in for the new one's nor reach the page.
   */
  function snapshotFor(ws, pane) {
    // A snapshot of this pane already on its way covers this request: the output held after it completes the screen.
    if (ws.holds.get(pane.id)?.pane === pane) return;
    flushPane(pane.id);
    const hold = { pane, out: [] };
    ws.holds.set(pane.id, hold);
    pane.whenParsed(() => {
      if (ws.holds.get(pane.id) !== hold) return; // dropped, or the id's pane has been replaced
      ws.holds.delete(pane.id);
      if (ws.readyState !== 1) return;
      ws.send(JSON.stringify({ t: "snap", id: pane.id, d: pane.snapshot() }));
      if (hold.out.length) ws.send(JSON.stringify({ t: "out", id: pane.id, d: hold.out.join("") }));
    });
  }

  /** A session ended: output not yet sent and snapshots on their way belong to panes that are gone. */
  function reset() {
    pending.clear();
    for (const ws of clients) ws.holds.clear();
  }

  return { clients, broadcast, emit, snapshotFor, reset };
}
