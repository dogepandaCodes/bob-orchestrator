import type { IDisposable } from "@xterm/xterm";

/**
 * A program's request to copy text (OSC 52), carried out on the page's clipboard.
 *
 * A CLI that cannot reach a clipboard of its own, as on a remote machine over
 * SSH, hands the text to the terminal instead: `ESC ] 52 ; <targets> ; <base64> BEL`.
 * Codex does this when text is selected ("copy sent to terminal"), as do Claude
 * Code and tmux. xterm.js drops the request unless the page handles it.
 *
 * Only writes are carried out. A query (`?`) would hand the program whatever is
 * on the user's clipboard, so it is never answered; an empty payload (a request
 * to clear it) is ignored too. Every target (clipboard, primary, cut buffers)
 * means the one clipboard the page has.
 */

/** Largest payload taken, in base64 characters: about 3 MiB of text. */
export const OSC52_MAX = 4 * 1024 * 1024;

const TARGETS = /^[cpqs0-7]*$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** The text an OSC 52 request (what follows `52;`) asks to copy, or null for a query, a clear, or anything malformed. */
export function osc52Text(data: string): string | null {
  const semi = data.indexOf(";");
  if (semi < 0) return null;
  const payload = data.slice(semi + 1);
  if (!TARGETS.test(data.slice(0, semi)) || payload.length > OSC52_MAX || !BASE64.test(payload)) return null;
  try {
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** Puts text on the clipboard: the async Clipboard API, else a copy command from a hidden text area (no secure context). */
export async function writeClipboard(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // no clipboard API, or the write was refused: try the older way
  }
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  document.body.appendChild(area);
  area.select();
  try {
    if (!document.execCommand("copy")) console.warn("[term] copy request not carried out");
  } catch (e) {
    console.warn("[term] copy request not carried out", e);
  } finally {
    area.remove();
    focused?.focus();
  }
}

/** Carries out the program's copy requests on this terminal. Dispose to stop. */
export function copyOnRequest(
  t: { parser: { registerOscHandler(ident: number, callback: (data: string) => boolean | Promise<boolean>): IDisposable } },
  write: (text: string) => Promise<void> | void = writeClipboard,
): IDisposable {
  return t.parser.registerOscHandler(52, (data) => {
    const text = osc52Text(data);
    if (text !== null) void Promise.resolve(write(text)).catch((e) => console.warn("[term] copy request not carried out", e));
    return true;
  });
}
