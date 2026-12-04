/**
 * Model names and effort defaults for dev mode, in one place for the terminal
 * host and the launcher (which imports this file). No imports: it runs in both.
 */

const CLAUDE_NEW = /^(?:.*[/.])?claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?=$|[-@:._])/i;
const CLAUDE_OLD = /^(?:.*[/.])?claude-(\d+)(?:-(\d{1,2}))?-(opus|sonnet|haiku)(?=$|[-@:._])/i;

/**
 * A readable name for a model id: claude-opus-5-5 → "Opus 5.5",
 * claude-sonnet-4-5-20250929 → "Sonnet 4.5", anthropic/claude-opus-5-5 too.
 * Any other id (gpt-5, gemini-2.5-pro) is returned as it is.
 */
export function modelLabel(id) {
  const s = String(id);
  let tier, major, minor;
  const now = CLAUDE_NEW.exec(s);
  if (now) [, tier, major, minor] = now;
  else {
    // The older spelling puts the version first: claude-3-5-sonnet-20241022.
    const old = CLAUDE_OLD.exec(s);
    if (old) [, major, minor, tier] = old;
  }
  if (!tier) return s;
  return `${tier[0].toUpperCase()}${tier.slice(1).toLowerCase()} ${major}${minor ? `.${minor}` : ""}`;
}

/** A model's display name from its catalog entry if given, else from modelLabel. */
export function displayLabel(id, catalog = null) {
  return catalog?.find((m) => m.id === id)?.label ?? modelLabel(id);
}

/**
 * The effort a model runs on when none was chosen (or the one chosen isn't
 * taken): its own default level if it has one, else "high" if offered, else the
 * middle level (the lower of two). Null for a model with no levels.
 */
export function defaultLevel(levels, preferred) {
  if (!levels.length) return null;
  if (preferred && levels.includes(preferred)) return preferred;
  return levels.includes("high") ? "high" : levels[Math.floor((levels.length - 1) / 2)];
}
