import { useEffect, useRef, useState } from "react";
import type { SkillInput } from "../lib/bob";
import type { SkillDrafter } from "../lib/skillDraft";

// Bob's rule for a skill's folder name; anything else is skipped, silently.
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Turns what was typed into the form Bob accepts, as it is typed. */
const slug = (raw: string) => raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").slice(0, 64);

/**
 * Creates or edits a real Bob skill: a SKILL.md whose description decides when
 * Bob uses it and whose body is what Bob follows.
 */
export function AddSkillModal({
  repoName,
  drafter = null,
  taken = [],
  initial,
  onClose,
  onSave,
}: {
  /** The current repo, for the "This repo" choice. */
  repoName: string;
  /** The chat's selected model; drafting is offered only when there is one. */
  drafter?: SkillDrafter | null;
  /** Names already in use, so a draft doesn't pick one of them. */
  taken?: string[];
  /** Present when editing; the name and scope of an existing skill are fixed. */
  initial?: { name: string; description: string; body: string; scope: string };
  onClose: () => void;
  onSave: (input: SkillInput) => Promise<void>;
}) {
  const editing = !!initial;
  const [name, setName] = useState(initial?.name ?? "");
  const [scope, setScope] = useState<"repo" | "global">("repo");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"write" | "draft">("write");
  const [request, setRequest] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [draftedBy, setDraftedBy] = useState<string | null>(null);
  const draftCtl = useRef<AbortController | null>(null);

  // Closing the form mid-draft stops the request rather than paying for it.
  useEffect(() => () => draftCtl.current?.abort(), []);

  const draft = async () => {
    if (!drafter) return;
    const ctl = new AbortController();
    draftCtl.current = ctl;
    setDrafting(true);
    setError(null);
    try {
      const d = await drafter.draft(request, { repoName, taken }, ctl.signal);
      if (d.name) setName(d.name);
      setDescription(d.description);
      setBody(d.body);
      setDraftedBy(drafter.label);
      setMode("write");
    } catch (e) {
      if (!ctl.signal.aborted) setError(e instanceof Error ? e.message : String(e));
    }
    setDrafting(false);
  };

  const finalName = name.replace(/^-+|-+$/g, "");
  const nameOk = editing || NAME.test(finalName);
  const canSave = nameOk && description.trim().length > 0 && !saving;

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(editing ? { description, body } : { scope, name: finalName, description, body });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  const field = { background: "var(--surface)", color: "var(--fg)", border: "0.5px solid var(--border)" };
  const label = "text-[11px] font-medium block mb-1.5";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.45)" }}
      onClick={onClose}
    >
      <div
        className="ui rounded-xl p-6 w-[460px] max-w-full relative"
        style={{ background: "var(--card)", border: "0.5px solid var(--border)", animation: "fade-in 200ms ease" }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 w-7 h-7 rounded-full inline-flex items-center justify-center transition-colors"
          style={{ background: "var(--surface)", color: "var(--muted)" }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>

        <h2 className="text-[17px] font-semibold" style={{ color: "var(--fg)" }}>
          {editing ? `Edit ${initial.name}` : "Add a Bob skill"}
        </h2>
        <p className="text-[12px] mt-1 mb-4" style={{ color: "var(--muted)" }}>
          {editing
            ? "Bob reads the change from the next task it starts."
            : "Bob uses a skill when its description matches what it's doing, and follows the instructions."}
        </p>

        {!editing && (
          <div className="flex gap-1 mb-4 p-1 rounded-lg" style={{ background: "var(--surface)" }}>
            {(
              [
                ["write", "Write it"],
                ["draft", "Draft with AI"],
              ] as const
            ).map(([id, text]) => (
              <button
                key={id}
                onClick={() => setMode(id)}
                aria-pressed={mode === id}
                className="flex-1 rounded-md py-1.5 text-[12px] font-medium transition-colors"
                style={{
                  background: mode === id ? "var(--card)" : "transparent",
                  color: mode === id ? "var(--fg)" : "var(--muted)",
                  border: mode === id ? "0.5px solid var(--border)" : "0.5px solid transparent",
                }}
              >
                {text}
              </button>
            ))}
          </div>
        )}

        {!editing && mode === "draft" && (
          <div>
            {!drafter ? (
              <p className="text-[12.5px] rounded-lg px-3 py-2.5" style={{ background: "var(--surface)", color: "var(--muted)" }}>
                Connect an AI on Home first. Drafts are written by the model selected in the chat.
              </p>
            ) : (
              <>
                <label className={label} style={{ color: "var(--muted)" }}>What should this skill do?</label>
                <textarea
                  autoFocus
                  value={request}
                  onChange={(e) => setRequest(e.target.value)}
                  rows={4}
                  placeholder="Check new API routes follow our conventions: kebab-case paths, JSON errors with a code field, and pagination via cursor."
                  className="w-full rounded-lg px-3 py-2 text-[13px] outline-none resize-none"
                  style={field}
                />
                <p className="text-[11px] mt-1" style={{ color: "var(--muted)" }}>
                  {drafter.label}, the model selected in the chat, writes the name, trigger and steps. You review them before anything is saved.
                </p>
                <button
                  onClick={() => (drafting ? draftCtl.current?.abort() : void draft())}
                  disabled={!drafting && request.trim().length < 8}
                  className="mt-3 w-full rounded-lg py-2 text-[12.5px] font-medium transition-opacity disabled:opacity-40"
                  style={{ background: drafting ? "var(--surface)" : "var(--accent)", color: drafting ? "var(--fg)" : "var(--accent-fg)" }}
                >
                  {drafting ? "Drafting… click to stop" : `Draft with ${drafter.label}`}
                </button>
              </>
            )}
            {error && <p className="text-[12px] mt-3" style={{ color: "#e5484d" }}>{error}</p>}
            <div className="flex gap-2 mt-5">
              <button
                onClick={onClose}
                className="flex-1 rounded-lg py-2 text-[13px] font-medium transition-colors"
                style={{ background: "var(--surface)", color: "var(--fg)" }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {(editing || mode === "write") && (
        <>
        {draftedBy && (
          <p className="text-[12px] rounded-lg px-3 py-2 mb-4" style={{ background: "var(--surface)", color: "var(--muted)" }}>
            Drafted by {draftedBy}. Read it through and correct anything before adding it.
          </p>
        )}
        {!editing && (
          <>
            <label className={label} style={{ color: "var(--muted)" }}>Name</label>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(slug(e.target.value))}
              placeholder="api-conventions"
              spellCheck={false}
              className="w-full rounded-lg px-3 py-2 text-[13px] outline-none mono"
              style={field}
            />
            <p className="text-[11px] mt-1" style={{ color: name && !nameOk ? "#e5484d" : "var(--muted)" }}>
              Lowercase letters, digits and single dashes. Bob skips any other name without saying so.
            </p>

            <label className={`${label} mt-4`} style={{ color: "var(--muted)" }}>Where</label>
            <div className="flex gap-1 p-1 rounded-lg" style={{ background: "var(--surface)" }}>
              {(
                [
                  ["repo", `This repo · ${repoName}`],
                  ["global", "All repos"],
                ] as const
              ).map(([id, text]) => (
                <button
                  key={id}
                  onClick={() => setScope(id)}
                  aria-pressed={scope === id}
                  className="flex-1 min-w-0 truncate rounded-md py-1.5 px-2 text-[12px] font-medium transition-colors"
                  style={{
                    background: scope === id ? "var(--card)" : "transparent",
                    color: scope === id ? "var(--fg)" : "var(--muted)",
                    border: scope === id ? "0.5px solid var(--border)" : "0.5px solid transparent",
                  }}
                >
                  {text}
                </button>
              ))}
            </div>
            <p className="text-[11px] mt-1 mono" style={{ color: "var(--muted)" }}>
              {scope === "repo" ? `.bob/skills/${finalName || "<name>"}/SKILL.md, which you can commit` : `~/.bob/skills/${finalName || "<name>"}/SKILL.md`}
            </p>
          </>
        )}

        <label className={`${label} ${editing ? "" : "mt-4"}`} style={{ color: "var(--muted)" }}>When should Bob use it?</label>
        <textarea
          autoFocus={editing}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          placeholder="Use when the user asks about our API conventions — naming, errors, pagination."
          className="w-full rounded-lg px-3 py-2 text-[13px] outline-none resize-none"
          style={field}
        />

        <label className={`${label} mt-4`} style={{ color: "var(--muted)" }}>Instructions</label>
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={8}
          placeholder={"# API conventions\n\n1. Read src/api/README.md first.\n2. …"}
          className="w-full rounded-lg px-3 py-2 text-[12.5px] outline-none resize-y mono"
          style={field}
        />

        {error && <p className="text-[12px] mt-3" style={{ color: "#e5484d" }}>{error}</p>}

        <div className="flex gap-2 mt-5">
          <button
            onClick={onClose}
            className="flex-1 rounded-lg py-2 text-[13px] font-medium transition-colors"
            style={{ background: "var(--surface)", color: "var(--fg)" }}
          >
            Cancel
          </button>
          <button
            onClick={() => void save()}
            disabled={!canSave}
            className="flex-1 rounded-lg py-2 text-[13px] font-medium transition-opacity disabled:opacity-40"
            style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {saving ? "Saving…" : editing ? "Save changes" : "Add skill"}
          </button>
        </div>
        </>
        )}
      </div>
    </div>
  );
}
