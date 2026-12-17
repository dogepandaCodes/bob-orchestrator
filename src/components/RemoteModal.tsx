import { useEffect, useRef, useState, type FormEvent } from "react";
import { answerRemote, connectRemote, disconnectRemote, sshHosts, type RemoteInfo, type RemoteState, type SshHost } from "../lib/remote";

/** The remote mark, two chevrons facing apart, as in an editor's remote button. */
export function RemoteIcon({ size = 17 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 5 3.5 10.5 9 16" />
      <path d="M15 8l5.5 5.5L15 19" />
    </svg>
  );
}

const card = { background: "var(--card)", border: "0.5px solid var(--border)", animation: "fade-in 200ms ease" } as const;
const quiet = { color: "var(--muted)" } as const;
const field = { background: "var(--surface)", color: "var(--fg)", border: "0.5px solid var(--border)" } as const;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="inline-block w-3.5 h-3.5 rounded-full shrink-0 animate-spin"
      style={{ border: "2px solid color-mix(in srgb, var(--accent) 25%, transparent)", borderTopColor: "var(--accent)" }}
    />
  );
}

/** What ssh is asking, answered here: a password or passphrase, or whether to trust a host it hasn't seen. */
function PromptView({ state }: { state: RemoteState }) {
  const prompt = state.prompt!;
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setValue("");
    setError(null);
    input.current?.focus();
  }, [prompt.id]);

  const send = async (answer: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await answerRemote(prompt.id, answer);
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  const lines = prompt.text.split("\n");
  const question = lines.at(-1) ?? "";
  const context = lines.slice(0, -1).join("\n");
  return (
    <div className="mt-4 text-left">
      {context && (
        <pre className="mono text-[11px] leading-relaxed whitespace-pre-wrap break-all rounded-lg px-3 py-2 mb-2 max-h-40 overflow-auto" style={{ ...field, color: "var(--muted)" }}>
          {context}
        </pre>
      )}
      <p className="text-[13px] break-words" style={{ color: "var(--fg)" }}>
        {question}
      </p>
      {prompt.kind === "secret" && (
        <form
          className="mt-2.5 flex gap-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void send(value);
          }}
        >
          <input
            ref={input}
            type="password"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="flex-1 min-w-0 rounded-lg px-2.5 py-1.5 text-[13px] outline-none"
            style={field}
          />
          <button type="submit" disabled={busy} className="rounded-lg px-3 py-1.5 text-[12.5px] font-medium disabled:opacity-60" style={{ background: "var(--accent)", color: "var(--accent-fg)" }}>
            Continue
          </button>
        </form>
      )}
      {(prompt.kind === "yesno" || prompt.kind === "confirm") && (
        <div className="mt-3 flex gap-2">
          <button onClick={() => void send(prompt.kind === "yesno" ? "no" : null)} disabled={busy} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium disabled:opacity-60" style={{ background: "var(--surface)", color: "var(--fg)" }}>
            {prompt.kind === "yesno" ? "Don't connect" : "Deny"}
          </button>
          <button onClick={() => void send("yes")} disabled={busy} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium disabled:opacity-60" style={{ background: "var(--accent)", color: "var(--accent-fg)" }}>
            {prompt.kind === "yesno" ? "Trust and connect" : "Allow"}
          </button>
        </div>
      )}
      {prompt.kind === "secret" && (
        <p className="text-[11.5px] mt-2" style={quiet}>
          Sent to ssh on this Mac, never stored. To skip this next time, add the key to your ssh agent (ssh-add --apple-use-keychain).
        </p>
      )}
      {error && <p className="text-[12px] mt-2" style={{ color: "#e5484d" }}>{error}</p>}
    </div>
  );
}

function HostRow({ title, sub, onPick, disabled }: { title: string; sub?: string | null; onPick: () => void; disabled: boolean }) {
  return (
    <button
      onClick={onPick}
      disabled={disabled}
      className="w-full text-left rounded-lg px-2.5 py-1.5 flex items-baseline gap-2 transition-colors disabled:opacity-50 hover:bg-[var(--surface)]"
    >
      <span className="mono text-[12.5px] truncate" style={{ color: "var(--fg)" }}>
        {title}
      </span>
      {sub && (
        <span className="mono text-[11px] truncate" style={quiet}>
          {sub}
        </span>
      )}
    </button>
  );
}

const hostSub = (h: SshHost) => {
  const at = [h.user ? `${h.user}@` : "", h.hostName && h.hostName !== h.alias ? h.hostName : h.user ? h.alias : "", h.port ? `:${h.port}` : ""].join("");
  return at || null;
};

/**
 * Connecting to another machine over ssh: pick a host from ~/.ssh/config or a
 * recent one, or type one; answer what ssh asks; see each step. Once
 * connected, the page reloads on that machine.
 */
export function RemoteModal({ state, onClose }: { state: RemoteState; onClose: () => void }) {
  const [hosts, setHosts] = useState<{ config: SshHost[]; recent: string[] } | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showDetail, setShowDetail] = useState(false);

  useEffect(() => {
    sshHosts()
      .then(setHosts)
      .catch(() => setHosts({ config: [], recent: [] }));
  }, []);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  const connect = (host: string) => act(() => connectRemote(host));

  const connecting = state.phase === "connecting";
  const onRemote = state.target === "remote";
  const known = new Set(hosts?.config.map((h) => h.alias));
  const recent = (hosts?.recent ?? []).filter((h) => !known.has(h));
  const recentKnown = (hosts?.recent ?? []).filter((h) => known.has(h));
  const ordered = [...recentKnown.map((a) => hosts!.config.find((h) => h.alias === a)!), ...(hosts?.config ?? []).filter((h) => !recentKnown.includes(h.alias))];

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.45)" }} onClick={connecting ? undefined : onClose}>
      <div role="dialog" aria-modal="true" aria-labelledby="remote-title" className="ui rounded-xl p-6 w-[440px] max-w-full relative" style={card} onClick={(e) => e.stopPropagation()}>
        <button onClick={onClose} aria-label="Close" className="absolute top-3 right-3 w-7 h-7 rounded-md inline-flex items-center justify-center" style={quiet}>
          ✕
        </button>
        <div className="flex items-center gap-2.5">
          <span className="w-8 h-8 rounded-lg inline-flex items-center justify-center shrink-0" style={{ background: "color-mix(in srgb, var(--accent) 16%, transparent)", color: "var(--accent)" }}>
            <RemoteIcon />
          </span>
          <h2 id="remote-title" className="text-[16px] font-semibold" style={{ color: "var(--fg)" }}>
            {connecting ? `Connecting to ${state.host}` : state.phase === "connected" ? `Connected to ${state.host}` : state.phase === "lost" ? `Lost ${state.host}` : "Work on another machine"}
          </h2>
        </div>

        {connecting && (
          <>
            <div className="mt-4 flex items-center gap-2.5 text-[13px]" style={{ color: "var(--fg)" }}>
              <Spinner />
              <span>{state.step ?? "Connecting…"}</span>
            </div>
            {state.prompt && <PromptView state={state} />}
            <button onClick={() => void act(disconnectRemote)} disabled={busy} className="mt-5 w-full rounded-lg py-2 text-[12.5px] font-medium" style={{ background: "var(--surface)", color: "var(--fg)" }}>
              Cancel
            </button>
          </>
        )}

        {state.phase === "connected" && state.info && (
          <>
            <p className="text-[13px] mt-3 leading-relaxed" style={quiet}>
              Bob, the repository and dev mode's terminals run on {state.info.hostname || state.host}. Your sign-in and chat providers stay on this Mac.
            </p>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
              <dt style={quiet}>System</dt>
              <dd className="mono" style={{ color: "var(--fg)" }}>
                {state.info.os} {state.info.arch}
              </dd>
              <dt style={quiet}>Node.js</dt>
              <dd className="mono" style={{ color: "var(--fg)" }}>
                {state.info.node}
              </dd>
              <dt style={quiet}>Bob Shell</dt>
              <dd style={{ color: state.info.bob ? "var(--fg)" : "#e2a336" }}>{state.info.bob ? "Installed" : "Not found. Install it on the host, then reconnect."}</dd>
              {state.info.bobKey && (
                <>
                  <dt style={quiet}>Bob key</dt>
                  <dd style={{ color: state.info.bobKey.set ? "var(--fg)" : "#e2a336" }}>{bobKeyLine(state.info.bobKey)}</dd>
                </>
              )}
              <dt style={quiet}>git</dt>
              <dd style={{ color: state.info.git ? "var(--fg)" : "#e2a336" }}>{state.info.git ? "Installed" : "Not found: changes need it."}</dd>
              <dt style={quiet}>Terminals</dt>
              <dd style={{ color: state.info.pty === false ? "#e2a336" : "var(--fg)" }}>
                {state.info.pty === false ? "Not available: dev mode explains what to install." : "Ready for dev mode"}
              </dd>
            </dl>
            <div className="mt-5 flex gap-2">
              <button onClick={() => void act(disconnectRemote)} disabled={busy} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium disabled:opacity-60" style={{ background: "var(--surface)", color: "var(--fg)" }}>
                Disconnect
              </button>
              <button onClick={onClose} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium" style={{ background: "var(--accent)", color: "var(--accent-fg)" }}>
                Done
              </button>
            </div>
          </>
        )}

        {!connecting && state.phase !== "connected" && (
          <>
            {(state.phase === "failed" || state.phase === "lost") && state.error && (
              <div className="mt-4 rounded-lg px-3 py-2 text-[12.5px]" style={{ border: "0.5px solid #e5484d", color: "var(--fg)" }}>
                {state.error}
                {state.detail && (
                  <>
                    <button onClick={() => setShowDetail((v) => !v)} className="block mt-1 text-[11.5px]" style={{ color: "var(--accent)" }}>
                      {showDetail ? "Hide ssh's output" : "Show ssh's output"}
                    </button>
                    {showDetail && (
                      <pre className="mono text-[11px] whitespace-pre-wrap break-all mt-1.5 max-h-40 overflow-auto" style={quiet}>
                        {state.detail}
                      </pre>
                    )}
                  </>
                )}
              </div>
            )}
            {onRemote && state.host && (
              <div className="mt-3 flex gap-2">
                <button onClick={() => void connect(state.host!)} disabled={busy} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium disabled:opacity-60" style={{ background: "var(--accent)", color: "var(--accent-fg)" }}>
                  Reconnect
                </button>
                <button onClick={() => void act(disconnectRemote)} disabled={busy} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium disabled:opacity-60" style={{ background: "var(--surface)", color: "var(--fg)" }}>
                  Use this Mac
                </button>
              </div>
            )}
            {!onRemote && (
              <>
                <p className="text-[13px] mt-3 leading-relaxed" style={quiet}>
                  Run Bob on a remote machine over ssh: the repository, Bob and dev mode's terminals live there, and this window drives them.
                </p>
                <form
                  className="mt-4 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (typed.trim()) void connect(typed.trim());
                  }}
                >
                  <input
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    placeholder="user@host, or a host from ~/.ssh/config"
                    spellCheck={false}
                    autoCapitalize="off"
                    autoFocus
                    className="mono flex-1 min-w-0 rounded-lg px-2.5 py-1.5 text-[12.5px] outline-none"
                    style={field}
                  />
                  <button type="submit" disabled={busy || !typed.trim()} className="rounded-lg px-3 py-1.5 text-[12.5px] font-medium disabled:opacity-50" style={{ background: "var(--accent)", color: "var(--accent-fg)" }}>
                    Connect
                  </button>
                </form>
                {(ordered.length > 0 || recent.length > 0) && (
                  <div className="mt-3 max-h-56 overflow-auto -mx-1 px-1">
                    {recent.map((h) => (
                      <HostRow key={`r:${h}`} title={h} sub="recent" onPick={() => void connect(h)} disabled={busy} />
                    ))}
                    {ordered.map((h) => (
                      <HostRow key={h.alias} title={h.alias} sub={recentKnown.includes(h.alias) ? `${hostSub(h) ?? ""}${hostSub(h) ? " · " : ""}recent` : hostSub(h)} onPick={() => void connect(h.alias)} disabled={busy} />
                    ))}
                  </div>
                )}
                {hosts && ordered.length === 0 && recent.length === 0 && (
                  <p className="text-[12px] mt-3" style={quiet}>
                    Hosts in ~/.ssh/config show up here.
                  </p>
                )}
                <p className="text-[11.5px] mt-4 leading-relaxed" style={quiet}>
                  The host needs Node.js 24 or newer, git and Bob Shell. The first connect copies Orchestrator's server (about 300 KB) into ~/.orchestrator there.
                </p>
              </>
            )}
          </>
        )}
        {error && <p className="text-[12px] mt-3" style={{ color: "#e5484d" }}>{error}</p>}
      </div>
    </div>
  );
}

/** Said at the top of the window while the remote machine can't be reached: the page shows nothing until it can. */
export function RemoteBanner({ state, onOpen }: { state: RemoteState | null; onOpen: () => void }) {
  if (!state || state.target !== "remote" || state.phase === "connected" || state.phase === "connecting") return null;
  return (
    <div
      role="alert"
      className="ui fixed top-3 left-1/2 -translate-x-1/2 z-50 rounded-lg px-3.5 py-2 text-[12.5px] flex items-center gap-3 max-w-[90vw]"
      style={{ background: "var(--card)", color: "var(--fg)", border: "0.5px solid #e2a336", boxShadow: "0 8px 30px rgba(0,0,0,0.18)" }}
    >
      <span>Lost the connection to {state.host}.</span>
      <button onClick={() => void connectRemote(state.host!)} className="font-medium" style={{ color: "var(--accent)" }}>
        Reconnect
      </button>
      <button onClick={onOpen} style={{ color: "var(--muted)" }}>
        Details
      </button>
    </div>
  );
}

const PROFILE: Record<string, string> = { bash: "~/.bashrc", zsh: "~/.zshrc", fish: "~/.config/fish/config.fish", ksh: "~/.kshrc" };
const profileOf = (shell: string) => PROFILE[shell] ?? "your shell profile";

/** What the panel says of BOB_API_KEY on the host (mcp/remote/agent.mjs found it, or didn't). */
function bobKeyLine(k: NonNullable<RemoteInfo["bobKey"]>): string {
  if (!k.set) return `Not set. Bob can't sign in on this host without it: add export BOB_API_KEY="your-key" to ${profileOf(k.shell)} there (the login shell is ${k.shell}), then reconnect.`;
  if (k.from && k.from !== k.shell) return `Set, from ${profileOf(k.from)}. The login shell, ${k.shell}, doesn't export it; adding it to ${profileOf(k.shell)} makes it apply everywhere.`;
  return "Set";
}
