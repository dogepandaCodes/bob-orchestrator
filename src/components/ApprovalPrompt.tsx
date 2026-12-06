import { useState } from "react";
import { answerApproval, useApprovals } from "../lib/approvals";

const quiet = { color: "var(--muted)" } as const;
const box = { background: "var(--surface)", border: "0.5px solid var(--border)", color: "var(--fg)" } as const;

/**
 * Asks the user before the orchestrator pushes or opens a pull request: what
 * goes where, the commits, and the pull request's text. The tool waits for this
 * answer; nothing leaves the machine without it.
 */
export function ApprovalPrompt() {
  const approvals = useApprovals();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = approvals[0];
  if (!a) return null;

  const answer = async (allow: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await answerApproval(a.id, allow);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
  };

  const allowLabel = a.action === "push" ? "Push" : a.action === "pull_request" ? (a.title.startsWith("Open") ? "Open pull request" : "Push") : "Allow";

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.45)" }}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="approval-title"
        aria-describedby="approval-summary"
        className="ui rounded-xl p-6 w-[480px] max-w-full flex flex-col"
        style={{ background: "var(--card)", border: "0.5px solid var(--border)", animation: "fade-in 200ms ease", maxHeight: "86vh" }}
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="approval-title" className="text-[16px] font-semibold" style={{ color: "var(--fg)" }}>
            {a.title}
          </h2>
          {approvals.length > 1 && (
            <span className="text-[11.5px] shrink-0" style={quiet}>
              1 of {approvals.length}
            </span>
          )}
        </div>
        <p id="approval-summary" className="text-[13px] mt-1.5 leading-relaxed" style={{ color: "var(--fg)" }}>
          The orchestrator asks to {a.action === "push" ? "push" : "open a pull request"}: <span className="font-medium">{a.summary}</span>
        </p>

        <div className="mt-3 overflow-y-auto min-h-0 flex flex-col gap-3">
          {a.warning && (
            <p className="text-[12.5px] rounded-lg px-3 py-2" style={{ border: "0.5px solid #e2a336", color: "var(--fg)" }}>
              {a.warning}
            </p>
          )}
          {a.details && a.details.length > 0 && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[12.5px]">
              {a.details.map((d) => (
                <div key={d.label} className="contents">
                  <dt style={quiet}>{d.label}</dt>
                  <dd className="break-words min-w-0" style={{ color: "var(--fg)" }}>
                    {d.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {a.items && a.items.list.length > 0 && (
            <div>
              <div className="text-[12px] mb-1" style={quiet}>
                {a.items.label}
              </div>
              <pre className="mono text-[11.5px] leading-relaxed rounded-lg px-3 py-2 whitespace-pre-wrap break-all max-h-40 overflow-auto" style={box}>
                {a.items.list.join("\n")}
              </pre>
            </div>
          )}
          {a.body && (
            <div>
              <div className="text-[12px] mb-1" style={quiet}>
                Description
              </div>
              <pre className="text-[12px] leading-relaxed rounded-lg px-3 py-2 whitespace-pre-wrap break-words max-h-48 overflow-auto" style={{ ...box, fontFamily: "inherit" }}>
                {a.body}
              </pre>
            </div>
          )}
        </div>

        <p className="text-[11.5px] mt-3" style={quiet}>
          Nothing leaves this machine unless you allow it. It runs with your own git credentials.
        </p>
        {error && <p className="text-[12px] mt-2" style={{ color: "#e5484d" }}>{error}</p>}
        <div className="mt-4 flex gap-2">
          <button onClick={() => void answer(false)} disabled={busy} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium disabled:opacity-60" style={{ background: "var(--surface)", color: "var(--fg)" }}>
            Don't allow
          </button>
          <button onClick={() => void answer(true)} disabled={busy} className="flex-1 rounded-lg py-2 text-[12.5px] font-medium disabled:opacity-60" style={{ background: "var(--accent)", color: "var(--accent-fg)" }}>
            {allowLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
