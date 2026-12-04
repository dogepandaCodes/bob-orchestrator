/**
 * Switching Claude Code's model and effort inside the running session, with
 * its own `/model` and `/effort` commands, so the screen isn't redrawn by a
 * restart. The host types the commands into the pane and reads the screen
 * (host.mjs); what is pure lives here: the strings typed, the matchers for
 * what Claude Code says back, and the reading of `/model` and `/effort`
 * commands the user typed into the pane, from Claude Code's transcript.
 */
import { displayLabel, modelLabel } from "./modelInfo.mjs";

/** Ctrl+E then Ctrl+U: to the end of the input line, then delete back to its start. Escape and Ctrl+C could interrupt a reply or exit. */
export const CLEAR_INPUT = "\x05\x15";

/** One line of Claude Code's busy status: `✻ Thinking… (12s · ↑ 1.2k tokens · esc to interrupt)`. */
const SPINNER_ROW = /^[·✢✳✶✻✽✺✹✸✷✦*]\s+\S.*?(?:…|\.\.\.)\s*\([^)]*esc to interrupt/i;
/** The input box's row: its text starts with `>` or `❯`, after the box's border if it has one. */
const PROMPT_ROW = /^(?:│\s*)?[>❯]/;
/** A blank row, or one of box lines only: neither counts as a row above the prompt. */
const EMPTY_ROW = /^[\s─━═│┃╭╮╰╯┌┐└┘╌┄-]*$/;
/** The non-empty rows just above the prompt row that can hold the status line. */
const ROWS_ABOVE_PROMPT = 4;
/** Without a prompt row to go by: the rows at the bottom of the screen that can hold it. */
const ROWS_AT_BOTTOM = 8;

/**
 * Whether Claude Code is replying: its status line (a spinner, a word ending
 * in "…", then "(… esc to interrupt)") in the live area at the bottom of the
 * screen. That is the few rows above the last prompt row, or the bottom rows
 * when there is none. The prompt row and what is under it (the input box and
 * footer) never count, and neither does transcript text higher up that quotes
 * the phrase.
 */
export function isReplying(screen) {
  const rows = String(screen)
    .split("\n")
    .map((row) => row.trim());
  const prompt = rows.findLastIndex((row) => PROMPT_ROW.test(row));
  let live;
  if (prompt < 0) {
    live = rows.slice(-ROWS_AT_BOTTOM);
  } else {
    live = [];
    for (let i = prompt - 1; i >= 0 && live.length < ROWS_ABOVE_PROMPT; i--) {
      if (!EMPTY_ROW.test(rows[i])) live.push(rows[i]);
    }
  }
  return live.some((row) => SPINNER_ROW.test(row));
}

export const modelCommand = (model) => `/model ${model}`;
export const effortCommand = (level) => `/effort ${level}`;

/**
 * What the screen shows after the last line that echoes `command`: Claude
 * Code's answer to it. Null when the command isn't on the screen (yet), so an
 * answer to an earlier, identical command never counts.
 */
export function afterCommand(text, command) {
  const lines = String(text).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const at = lines[i].indexOf(command);
    if (at >= 0 && (at + command.length === lines[i].trimEnd().length || /\s/.test(lines[i][at + command.length]))) return lines.slice(i + 1).join("\n");
  }
  return null;
}

/** Claude Code says "Set model to …", or "Kept model as …" when it was already on it. */
export function modelConfirmed(text, model) {
  const answer = afterCommand(text, modelCommand(model));
  return answer !== null && /\b(Set model to|Kept model as)\b/i.test(answer);
}

/** A line about the effort and the level just asked for, other than the echoed command. */
export function effortConfirmed(text, level) {
  const answer = afterCommand(text, effortCommand(level));
  if (answer === null) return false;
  const named = new RegExp(`\\b${String(level).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  return answer.split("\n").some((line) => !line.includes("/effort") && /set .*effort|effort.*(set|to)|kept .*effort/i.test(line) && named.test(line));
}

/** Claude Code turning the command down: an unknown command, or a model or effort it doesn't take. */
export function rejected(text, command) {
  const answer = afterCommand(text, command);
  return answer !== null && /unknown (command|skill|model)|invalid (model|effort)|not a valid|no such (command|model)|unrecognized|(model|effort).{0,40}(not found|isn.t available|not available|isn.t supported|not supported)/i.test(answer);
}

/**
 * The commands to type, in order, for a change: the model first (the levels
 * depend on it), then the effort. A null `model` or `effort` is no change.
 * Each step: its name, the line to type and whether the screen confirms it or
 * shows it turned down.
 */
export function switchSteps({ model = null, effort = null } = {}) {
  const steps = [];
  if (model) {
    const command = modelCommand(model);
    steps.push({ name: "model", command, confirmed: (text) => modelConfirmed(text, model), rejected: (text) => rejected(text, command) });
  }
  if (effort) {
    const command = effortCommand(effort);
    steps.push({ name: "effort", command, confirmed: (text) => effortConfirmed(text, effort), rejected: (text) => rejected(text, command) });
  }
  return steps;
}

/* ------------------------------------------------ commands typed into the pane */

/**
 * The complete lines at the start of bytes read from a transcript, and how
 * many bytes they take (their line ends included). A partial last line is left
 * unread, to be read whole once the rest of it is written.
 */
export function completeLines(bytes) {
  const buf = Buffer.from(bytes);
  const end = buf.lastIndexOf(10);
  if (end < 0) return { lines: [], used: 0 };
  const lines = buf
    .subarray(0, end)
    .toString("utf8")
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter(Boolean);
  return { lines, used: end + 1 };
}

/** The text of a transcript entry: its content when that is a string, else its text blocks. */
function entryText(entry) {
  const content = entry?.message?.content ?? entry?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

/** What a command's output is wrapped in, in an entry's text: `<local-command-stdout>…</local-command-stdout>`. */
const COMMAND_OUTPUT = "local-command-stdout";

/**
 * Whether a transcript line can be a command's output entry, before it is
 * parsed. The tag is in the line as it is written (no character in it is
 * escaped in JSON), so a line without it never drives `typedChange`: a big
 * tool result is passed over without a parse.
 */
export const mayHoldCommandOutput = (line) => line.includes(COMMAND_OUTPUT);

/** Whether a look for the transcript's file that was made at `last` may be made again at `now`: at most once every `every` ms. */
export const scanDue = (last, now, every) => now - last >= every;

/**
 * Remembers the last error message so a fault that repeats on every tick is
 * logged once: `shouldLog(message)` is true for a message other than the
 * last one, and `clear()` (the fault is gone) lets the next one be logged.
 */
export function distinctErrors() {
  let last = null;
  return {
    shouldLog(message) {
      if (message === last) return false;
      last = message;
      return true;
    },
    clear() {
      last = null;
    },
  };
}

const ANSI = /\x1b\[[0-9;]*m/g;

/**
 * What one local command's output says: Claude Code's answer to `/model`
 * ("Set model to `Sonnet 5.5` and saved as your default for new sessions",
 * "Kept model as `Opus 5.5`", perhaps "… with xhigh effort") or to `/effort`
 * ("Set effort level to xhigh (saved as …): …"). `{}` for any other output.
 */
function reported(stdout) {
  const text = stdout.replace(ANSI, "").replace(/`/g, "");
  const out = {};
  const model = /\b(?:Set model to|Kept model as)\s+([^\n]+)/i.exec(text);
  if (model) {
    const [, name, effort] = /^(.+?)(?:\s+(?:and saved|for this session|with\s+([a-z][\w-]*)\s+effort)\b|\s*\(|$)/i.exec(model[1].trim()) ?? [];
    const cleaned = name?.replace(/[.\s]+$/, "");
    if (cleaned) out.modelName = cleaned;
    if (effort) out.effort = effort.toLowerCase();
  }
  const level = /\b(?:Set effort level to|Effort level set to)\s+([a-z][\w-]*)/i.exec(text);
  if (level) out.effort = level[1].toLowerCase();
  return out;
}

/**
 * The latest model name and effort level that the transcript lines (Claude
 * Code's conversation file, one JSON entry per line) report for `/model` and
 * `/effort` commands: `{ modelName?, effort? }`, a key only when reported.
 * Lines that aren't JSON entries, and entries about anything else, are skipped.
 */
export function typedChange(lines) {
  const change = {};
  for (const line of lines) {
    if (!mayHoldCommandOutput(line)) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    // The model's own text may quote the tags; only the user's and the system's entries are Claude Code's output.
    if (entry?.type !== "user" && entry?.type !== "system") continue;
    const stdout = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(entryText(entry));
    if (stdout) Object.assign(change, reported(stdout[1]));
  }
  return change;
}

const bare = (id) => id.slice(id.lastIndexOf("/") + 1).toLowerCase();

/**
 * The session's model that the name Claude Code reported stands for, or null.
 * The name may be an id (a vendor prefix doesn't matter: the part before the
 * last "/" is ignored) or the model's display name. A name several models
 * share (dated ids on ICA) is resolved to `current`, the model the status line
 * names, when that is one of them, else to the first in `choices` order.
 */
export function modelForName(name, choices, catalog = null, current = null) {
  const asked = String(name ?? "").trim().toLowerCase();
  if (!asked) return null;
  const pick = (found) => (found.includes(current) ? current : (found[0] ?? null));
  const byId = choices.filter((id) => id.toLowerCase() === asked);
  if (byId.length) return pick(byId);
  const byBareId = choices.filter((id) => bare(id) === bare(asked));
  if (byBareId.length) return pick(byBareId);
  return pick(choices.filter((id) => displayLabel(id, catalog).toLowerCase() === asked || modelLabel(id).toLowerCase() === asked));
}
