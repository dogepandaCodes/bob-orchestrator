import { useMemo, useState } from "react";
import type { ProviderId } from "../lib/themes";
import type { Effort } from "../lib/providers";
import { cachedKeys, maskKey } from "../lib/keys";
import { modelLabel } from "../../mcp/term/modelInfo.mjs";
import { loadAgentKeys, saveAgentKeys, type AgentKeyId } from "../lib/agentKeys";
import type { DevSession, HackerActResult, HackerAuth, HackerCliId, useHacker } from "../lib/bob";
import { useModalPresence } from "../lib/useModalPresence";
import { resolveStartChoice } from "../lib/resumeAuth";

type Hacker = ReturnType<typeof useHacker>;

const ORDER: HackerCliId[] = ["claude", "codex", "opencode"];
const BLURB: Record<HackerCliId, string> = {
  claude: "Anthropic's CLI. Claude models.",
  codex: "OpenAI's CLI. GPT models.",
  opencode: "Open-source CLI. Any model ICA serves, Gemini included.",
};
/** The CLI that matches the provider selected in the chat. */
const FOR_PROVIDER: Record<ProviderId, HackerCliId> = { claude: "claude", chatgpt: "codex", gemini: "opencode" };

/**
 * Starting dev mode: which CLI leads the team, and how it signs in — an ICA
 * Coding Agents key through ICA's gateway, or the CLI's own account. The
 * session starts on the model and effort picked in the chat's composer when
 * they apply to the CLI; the toolbar switches them once it runs.
 *
 * With `resume` it reopens a past conversation instead: the CLI is the one it
 * ran in, the sign-in starts on the way it signed in, and its model and effort
 * are the ones it used, where they still apply.
 */
export default function HackerLaunch({
  hacker,
  active,
  chatModel,
  chatEffort,
  resume,
  reason,
  onOpen,
  onClose,
}: {
  hacker: Hacker;
  active: ProviderId | null;
  /** The model picked in the chat's composer; absent when there is no real selection. */
  chatModel?: string;
  /** The effort picked in the chat's composer; undefined when the model takes none. */
  chatEffort?: Effort;
  /** The dev-mode conversation to reopen. */
  resume?: DevSession;
  /** Why the conversation could not be opened directly, when signing in to resume. */
  reason?: string;
  /** Custom open runner (e.g. within transition overlay), defaulting to hacker.open. */
  onOpen?: (cli: HackerCliId, auth: HackerAuth, resumeId?: string) => Promise<HackerActResult>;
  onClose: () => void;
}) {
  const { isExiting } = useModalPresence();
  const clis = hacker.status?.clis;
  const unsupported = hacker.status?.unsupported ?? null;
  // The ICA server defaults to the one the chat already connects through.
  const stored = useMemo(() => loadAgentKeys(cachedKeys()), []);
  const [cli, setCli] = useState<HackerCliId>(() => {
    if (resume) return resume.cli;
    const last = stored.last?.cli as HackerCliId | undefined;
    return last && ORDER.includes(last) ? last : active ? FOR_PROVIDER[active] : "claude";
  });
  const spec = clis?.[cli];
  const [authKind, setAuthKind] = useState<"ica" | "login">(() => resume?.auth.kind ?? stored.last?.auth ?? "ica");
  const kind = spec && !spec.auth.includes(authKind) ? spec.auth[0] : authKind;
  const [gateway, setGateway] = useState(() => resume?.auth.gateway ?? stored.gateway);
  const [agentKeys, setAgentKeys] = useState(stored.keys);
  const [editing, setEditing] = useState<AgentKeyId | null>(null);
  const own = spec?.own ?? [];

  const {
    chatApplies,
    fromRecord,
    loginModel,
    pickedLogin,
    icaModel,
    effort,
    chosenEffort,
  } = resolveStartChoice({
    cli,
    spec,
    kind,
    stored,
    resume,
    chatModel,
    chatEffort,
    active,
  });

  const keyId = spec?.agentKey ?? null;
  const key = keyId ? (agentKeys[keyId] ?? "") : "";

  const last = () => ({ cli, auth: kind, model: stored.last?.model, loginModel: stored.last?.loginModel, effort: stored.last?.effort });
  const persist = (next: Partial<{ keys: typeof agentKeys; gateway: string }>) =>
    saveAgentKeys({ gateway: next.gateway ?? gateway, keys: next.keys ?? agentKeys, last: last() });

  // What the session starts on, said in place of the menus.
  const startsOn = (() => {
    const id = kind === "ica" ? icaModel : loginModel;
    const label = id ? ((kind === "login" ? own.find((m) => m.id === id)?.label : undefined) ?? modelLabel(id)) : undefined;
    const source = fromRecord ? "from the conversation" : chatApplies ? "from the chat" : "as last used";
    // With a key and no model, the host picks the first one the key can use.
    const none = "the first model the key can use";
    const hedge = kind === "ica" ? " (if the model takes it)" : "";
    const sourced = (kind === "ica" ? Boolean(icaModel) : Boolean(pickedLogin)) || Boolean(chosenEffort);
    return `Model: ${label ?? none}${effort ? ` · Effort: ${effort}${hedge}` : ""}${sourced ? `, ${source}` : ""}`;
  })();

  const start = async () => {
    const withEffort = effort ? { effort } : {};
    const auth: HackerAuth =
      kind === "ica"
        ? { kind: "ica", key, gateway, ...(icaModel ? { model: icaModel } : {}), ...withEffort }
        : { kind: "login", ...(loginModel ? { model: loginModel } : {}), ...withEffort };
    saveAgentKeys({ gateway, keys: agentKeys, last: last() });
    const runOpen = onOpen ?? ((c, a, r) => hacker.open(c, a, r));
    const res = await runOpen(cli, auth, resume?.id);
    if (res.ok) onClose();
  };

  const ready = !unsupported && Boolean(spec?.installed) && (kind === "login" ? own.length > 0 : Boolean(key && gateway));
  const opening = hacker.busy === "open";
  const field = "w-full rounded-lg px-2.5 py-1.5 text-[13px] outline-none mono";
  const fieldStyle = { background: "var(--surface)", border: "0.5px solid var(--border)", color: "var(--fg)" };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-6"
      style={{
        background: "rgba(0,0,0,0.45)",
        animation: isExiting ? "modal-backdrop-out 180ms ease forwards" : "modal-backdrop-in 180ms ease",
      }}
      onMouseDown={onClose}
    >
      <div
        className="ui w-full max-w-[560px] rounded-2xl p-5 flex flex-col gap-4 max-h-full overflow-y-auto"
        style={{
          background: "var(--bg)",
          border: "0.5px solid var(--border)",
          color: "var(--fg)",
          animation: isExiting ? "modal-out 180ms ease forwards" : "modal-in 180ms ease",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div>
          <h2 className="text-[16px] font-semibold">
            {reason ? "Sign in to resume" : resume ? "Resume dev mode conversation" : "Start dev mode"}
          </h2>
          <p className="text-[13px] mt-1 leading-relaxed" style={{ color: "var(--muted)" }}>
            {unsupported
              ? unsupported
              : reason
              ? reason
              : resume
                ? `Reopens “${resume.summary?.title ?? resume.title ?? `${resume.cliName} · ${resume.repoName}`}” in ${resume.cliName}, in ${resume.repoName}.`
                : "The orchestrator runs as its own CLI in a terminal here, with its Bob team in terminals below it. Every pane takes typing."}
          </p>
        </div>

        {!reason && !unsupported && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium" style={{ color: "var(--muted)" }}>Orchestrator</span>
            <div className="grid grid-cols-3 gap-2">
              {ORDER.map((id) => {
                const c = clis?.[id];
                const on = id === cli;
                return (
                  <button
                    key={id}
                    onClick={() => setCli(id)}
                    disabled={Boolean(resume) && !on}
                    className="text-left rounded-xl px-3 py-2.5 flex flex-col gap-0.5 disabled:opacity-40"
                    style={{ border: on ? "1.5px solid var(--accent)" : "0.5px solid var(--border)", background: on ? "var(--card)" : "transparent" }}
                  >
                    <span className="text-[13px] font-medium">{c?.name ?? id}</span>
                    <span className="text-[11.5px] leading-snug" style={{ color: "var(--muted)" }}>{BLURB[id]}</span>
                    {c && !c.installed && (
                      <span className="text-[11px] mono mt-0.5" style={{ color: "#d97706" }}>Not installed: {c.install}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {spec && !unsupported && (
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium" style={{ color: "var(--muted)" }}>Sign in</span>
            <div className="inline-flex rounded-lg p-0.5 self-start" style={{ background: "var(--surface)", border: "0.5px solid var(--border)" }}>
              {(["ica", "login"] as const).map((k) => (
                <button
                  key={k}
                  disabled={!spec.auth.includes(k)}
                  onClick={() => setAuthKind(k)}
                  className="rounded-md px-3 py-1 text-[12.5px] disabled:opacity-35"
                  style={kind === k ? { background: "var(--card)", color: "var(--fg)", boxShadow: "0 0 0 0.5px var(--border)" } : { color: "var(--muted)" }}
                >
                  {k === "ica" ? "ICA agent key" : "Its own account"}
                </button>
              ))}
            </div>
            {kind === "login" ? (
              <div className="flex flex-col gap-2.5 mt-1">
                <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--muted)" }}>
                  {spec.name} signs in with your own account the first time, in its pane — the same as running it by hand.
                </p>
                {own.length > 0 ? (
                  <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--muted)" }}>{startsOn}</p>
                ) : (
                  <p className="text-[12.5px] leading-relaxed" style={{ color: "#d97706" }}>
                    {spec.name} has no models available: its models cache couldn't be read. Run {spec.name} once and sign in, then come back here.
                  </p>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-2.5 mt-1">
                <label className="flex flex-col gap-1">
                  <span className="text-[12px]" style={{ color: "var(--muted)" }}>ICA server</span>
                  <input
                    className={field}
                    style={fieldStyle}
                    value={gateway}
                    onChange={(e) => setGateway(e.target.value)}
                    onBlur={() => persist({ gateway })}
                    spellCheck={false}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[12px]" style={{ color: "var(--muted)" }}>
                    Your <span className="mono">{keyId}</span> key — ICA → Coding Agents
                  </span>
                  {key && editing !== keyId ? (
                    <div className="flex items-center gap-2">
                      <span className={`${field} flex-1`} style={fieldStyle}>{maskKey(key)}</span>
                      <button className="text-[12px] shrink-0" style={{ color: "var(--muted)" }} onClick={() => setEditing(keyId)}>
                        Replace
                      </button>
                    </div>
                  ) : (
                    <input
                      className={field}
                      style={fieldStyle}
                      type="password"
                      autoComplete="off"
                      placeholder="sk-…"
                      autoFocus={editing === keyId}
                      onBlur={(e) => {
                        const value = e.target.value.trim();
                        if (!value || !keyId) return setEditing(null);
                        const next = { ...agentKeys, [keyId]: value };
                        setAgentKeys(next);
                        persist({ keys: next });
                        setEditing(null);
                      }}
                    />
                  )}
                </label>
                <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--muted)" }}>{startsOn}</p>
                <p className="text-[11.5px] leading-relaxed" style={{ color: "var(--muted)" }}>
                  Start checks the key and which models it can use with {spec.name}; a model it can't use falls back to the
                  first one it can, and the model can be changed from the toolbar once it's running. The key is kept in this browser
                  like your other keys, handed to {spec.name} as an environment variable, and never written to disk.
                </p>
              </div>
            )}
          </div>
        )}

        {hacker.error && <p className="text-[12.5px]" style={{ color: "#e5484d" }}>{hacker.error}</p>}

        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="rounded-lg px-3 py-1.5 text-[13px]" style={{ color: "var(--muted)" }}>
            Cancel
          </button>
          <button
            onClick={() => void start()}
            disabled={!ready || opening}
            className="rounded-lg px-3.5 py-1.5 text-[13px] font-medium disabled:opacity-50"
            style={{ background: "var(--accent)", color: "var(--accent-fg)" }}
          >
            {opening ? (kind === "ica" ? "Checking key and models…" : "Starting…") : resume ? "Resume" : "Start"}
          </button>
        </div>
      </div>
    </div>
  );
}
