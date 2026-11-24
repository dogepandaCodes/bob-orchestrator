import type { ProviderId } from "./themes";
import { adapterFor, type Credential } from "./providers";

/** A drafted skill, for the user to read and correct before it is saved. */
export interface SkillDraft {
  name: string;
  description: string;
  body: string;
}

/** The chat's selected model, offered to the skill form for drafting. */
export interface SkillDrafter {
  /** "Claude Opus 5.5", shown so the user knows who is writing. */
  label: string;
  draft: (request: string, context: { repoName: string; taken: string[] }, signal?: AbortSignal) => Promise<SkillDraft>;
}

// Bob's own guidance for a good skill (its built-in "create a Bob skill"
// workflow), condensed: the model writes for Bob, not for a person.
const SYSTEM = `You write skills for IBM Bob, a coding agent. A skill is a SKILL.md that Bob loads when its description matches what it is doing, then follows step by step.

Write one skill for the user's request:
- name: the folder name. Lowercase letters, digits and single dashes only, at most 64 characters (Bob silently skips any other name). Short and specific, e.g. "api-conventions".
- description: the trigger, and the most important field. Start with "Use when" and name concrete situations and phrases, so Bob activates it at the right moments and not otherwise. One or two sentences.
- body: Markdown. A "# Title" heading, then clear numbered steps Bob should follow, naming the tools it would use (read_file, list_files, search_files, write_file, ask_followup_question). Keep it focused on one capability; if the request covers several workflows, write the core one and say in a final line what else could be its own skill. Never put secrets in it.

Answer with one JSON object and nothing else: {"name": "...", "description": "...", "body": "..."}`;

const slug = (raw: string) =>
  raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);

/** The first JSON object in a reply — models wrap it in prose or fences despite being told not to. */
function parseDraft(text: string): SkillDraft {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  let raw: unknown;
  try {
    raw = start >= 0 && end > start ? JSON.parse(text.slice(start, end + 1)) : null;
  } catch {
    raw = null;
  }
  const r = raw as Partial<SkillDraft> | null;
  if (!r || typeof r.description !== "string" || typeof r.body !== "string") {
    throw new Error("The model's draft didn't come back in the expected form. Try again, or rephrase the request.");
  }
  return { name: slug(String(r.name ?? "")), description: r.description.trim(), body: r.body.trim() };
}

export function makeDrafter(provider: ProviderId, cred: Credential, model: string, label: string): SkillDrafter {
  return {
    label,
    async draft(request, { repoName, taken }, signal) {
      let text = "";
      await adapterFor(provider, cred).stream({
        cred,
        model,
        system: SYSTEM,
        messages: [
          {
            role: "user",
            text:
              `The skill is for the repository "${repoName}".\n` +
              (taken.length ? `These skill names are already taken, so pick another: ${taken.join(", ")}.\n` : "") +
              `\nWhat it should do:\n${request.trim()}`,
          },
        ],
        onText: (chunk) => {
          text += chunk;
        },
        signal,
      });
      return parseDraft(text);
    },
  };
}
