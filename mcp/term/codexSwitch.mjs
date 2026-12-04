/**
 * Parsing model and reasoning effort choices typed into the Codex orchestrator
 * pane, from Codex's `config.toml` and thread rollout files.
 */
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Where Codex keeps its configuration file: `$CODEX_HOME/config.toml` or
 * `~/.codex/config.toml`.
 */
export const codexConfigFile = (env = process.env, home = homedir()) =>
  join(env.CODEX_HOME || join(home, ".codex"), "config.toml");

/**
 * Reads the model and reasoning effort from Codex's `config.toml` text.
 * Line-based without external dependencies.
 * Top-level keys are those before the first `[table]` or `[[array]]` header.
 * If top-level `profile = "<name>"` is set, reads `[profiles.<name>]` (or `[profiles."<name>"]`),
 * falling back to top-level keys.
 */
export function configModel(text) {
  if (!text) return {};
  const lines = String(text).split("\n");
  const topLevel = {};
  const profiles = new Map();
  let currentSection = { type: "top" };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    // Array of tables header: [[array.table]]
    const arrayMatch = /^\[\[\s*([^\]]+?)\s*\]\](?:\s*#.*)?$/.exec(line);
    if (arrayMatch) {
      currentSection = { type: "other", name: arrayMatch[1].trim() };
      continue;
    }

    // Standard table header: [table_name] or [profiles."name"]
    const tableMatch = /^\[\s*([^\]]+?)\s*\](?:\s*#.*)?$/.exec(line);
    if (tableMatch) {
      const header = tableMatch[1].trim();
      const profMatch = /^profiles\.(?:"([^"]+)"|'([^']+)'|([^\s.]+))$/.exec(header);
      if (profMatch) {
        const profName = profMatch[1] ?? profMatch[2] ?? profMatch[3];
        currentSection = { type: "profile", name: profName };
      } else {
        currentSection = { type: "other", name: header };
      }
      continue;
    }

    const kvMatch = /^\s*([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^#\s]+))/.exec(line);
    if (kvMatch) {
      const key = kvMatch[1];
      const val = kvMatch[2] ?? kvMatch[3] ?? kvMatch[4];
      if (currentSection.type === "top") {
        topLevel[key] = val;
      } else if (currentSection.type === "profile") {
        let prof = profiles.get(currentSection.name);
        if (!prof) {
          prof = {};
          profiles.set(currentSection.name, prof);
        }
        prof[key] = val;
      }
    }
  }

  const profileName = topLevel.profile;
  const activeProfile = profileName ? profiles.get(profileName) : null;

  const model = activeProfile?.model ?? topLevel.model;
  const effort =
    activeProfile?.model_reasoning_effort ??
    activeProfile?.effort ??
    topLevel.model_reasoning_effort ??
    topLevel.effort;

  const out = {};
  if (typeof model === "string" && model.trim()) out.model = model.trim();
  if (typeof effort === "string" && effort.trim()) out.effort = effort.trim();
  return out;
}

/**
 * Baselines the config tracking state from config.toml text.
 */
export function baselineConfig(text) {
  if (!text) return {};
  return configModel(text);
}

/**
 * Compares parsed config values against `lastSeen`.
 * Returns `{ model?, effort? }` holding only the values that actually changed,
 * or `null` if nothing changed or parsed is invalid.
 */
export function diffConfigValues(parsed, lastSeen) {
  if (!parsed || typeof parsed !== "object") return null;
  const out = {};
  if (parsed.model !== undefined && parsed.model !== lastSeen?.model) {
    out.model = parsed.model;
  }
  if (parsed.effort !== undefined && parsed.effort !== lastSeen?.effort) {
    out.effort = parsed.effort;
  }
  if (out.model === undefined && out.effort === undefined) return null;
  return out;
}

/**
 * Advances the config tracking state when `config.toml` changes.
 * On read error (text is null), keeps `lastSeen`, `configSize` and `configMtime` intact.
 * If a read yields an empty parse while `lastSeen` already holds values (e.g. truncated mid-write),
 * keeps the previous state and retries on the next tick.
 * On success, updates size/mtime, updates `lastSeen` (preserving keys the parse omitted), and returns any field diff.
 */
export function advanceConfigState({ configSize, configMtime, lastSeen }, stat, text) {
  if (!stat) {
    return { nextState: { configSize: -1, configMtime: -1, lastSeen }, diff: null };
  }
  if (stat.size === configSize && stat.mtimeMs === configMtime) {
    return { nextState: { configSize, configMtime, lastSeen }, diff: null };
  }
  if (text === null || text === undefined) {
    // Read or parse failure: keep previous state so next tick retries
    return { nextState: { configSize, configMtime, lastSeen }, diff: null };
  }
  const parsed = configModel(text);
  if (!parsed.model && !parsed.effort && (lastSeen?.model || lastSeen?.effort)) {
    // Transient empty/truncated read: keep previous state
    return { nextState: { configSize, configMtime, lastSeen }, diff: null };
  }
  const nextSeen = { ...lastSeen, ...parsed };
  const diff = diffConfigValues(parsed, lastSeen);
  return {
    nextState: { configSize: stat.size, configMtime: stat.mtimeMs, lastSeen: nextSeen },
    diff,
  };
}

/** Pre-filter for rollout lines that may contain thread settings or turn context. */
export const mayHoldRolloutSettings = (line) =>
  typeof line === "string" && (line.includes("thread_settings_applied") || line.includes("turn_context"));

/**
 * Extracts `{ model?, effort?, at }` from a Codex rollout event line
 * (`thread_settings_applied` or `turn_context`), or null if not applicable.
 */
export function rolloutSettings(line) {
  if (!mayHoldRolloutSettings(line)) return null;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }

  const rawTime = entry?.timestamp;
  const at = typeof rawTime === "string" ? Date.parse(rawTime) : typeof rawTime === "number" ? rawTime : NaN;
  if (!Number.isFinite(at)) return null;

  const payload = entry?.payload ?? {};
  let model = null;
  let effort = null;

  if (entry?.type === "event_msg" && payload?.type === "thread_settings_applied") {
    const ts = payload.thread_settings ?? {};
    if (ts.model) model = ts.model;
    if (ts.reasoning_effort || ts.effort) effort = ts.reasoning_effort ?? ts.effort;
  } else if (entry?.type === "turn_context" || payload?.type === "turn_context") {
    if (payload.model) model = payload.model;
    effort =
      payload.collaboration_mode?.settings?.reasoning_effort ??
      payload.collaboration_mode?.settings?.effort ??
      payload.reasoning_effort ??
      payload.effort ??
      null;
  } else if (payload.type === "thread_settings_applied") {
    const ts = payload.thread_settings ?? {};
    if (ts.model) model = ts.model;
    if (ts.reasoning_effort || ts.effort) effort = ts.reasoning_effort ?? ts.effort;
  }

  if (!model && !effort) return null;

  const out = { at };
  if (typeof model === "string" && model.trim()) out.model = model.trim();
  if (typeof effort === "string" && effort.trim()) out.effort = effort.trim();
  return out;
}

/** Whether a config.toml change is within the user-typing gate window (~5 s). */
export const isTypedGated = (lastInputAt, now, windowMs = 5000) =>
  Boolean(lastInputAt && now - lastInputAt >= 0 && now - lastInputAt <= windowMs);

/**
 * Returns the newest valid model/effort setting from an array of rollout lines,
 * considering only entries at or after `sinceMs` and strictly after `lastAppliedAt`.
 */
export function latestRolloutSettings(lines, { sinceMs = 0, lastAppliedAt = 0 } = {}) {
  let best = null;
  for (const line of lines) {
    const s = rolloutSettings(line);
    if (!s) continue;
    if (s.at < sinceMs) continue;
    if (s.at <= lastAppliedAt) continue;
    if (!best || s.at >= best.at) {
      best = s;
    }
  }
  return best;
}

/**
 * Fast extraction of an ISO timestamp from a JSON line without full JSON parsing.
 */
function fastTimestamp(line) {
  const match = /"timestamp"\s*:\s*(?:"([^"]+)"|([0-9]+))/.exec(line);
  if (!match) return NaN;
  const raw = match[1] ?? match[2];
  return typeof raw === "string" ? Date.parse(raw) : Number(raw);
}

/**
 * Examines scanned rollout lines in reverse order (newest first).
 * Returns:
 * - `{ action: "apply", setting }` if a qualifying setting is found (at >= sinceMs && at > lastAppliedAt)
 * - `{ action: "stop" }` if an entry older than sinceMs is encountered, or no more lines exist
 * - `{ action: "widen" }` if no qualifying entry or stop condition was found and earlier lines remain in the file
 */
export function decideRolloutTail(lines, { sinceMs = 0, lastAppliedAt = 0, hasMore = false } = {}) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !line.trim()) continue;

    // Check settings entry first
    if (mayHoldRolloutSettings(line)) {
      const s = rolloutSettings(line);
      if (s) {
        if (s.at >= sinceMs && s.at > lastAppliedAt) {
          return { action: "apply", setting: s };
        }
        if (s.at < sinceMs) {
          return { action: "stop" };
        }
        // s.at >= sinceMs && s.at <= lastAppliedAt: already applied; continue backward
      }
    }

    // Cheap timestamp check to stop if line is older than sinceMs
    const time = fastTimestamp(line);
    if (Number.isFinite(time) && time < sinceMs) {
      return { action: "stop" };
    }
  }

  return hasMore ? { action: "widen" } : { action: "stop" };
}
