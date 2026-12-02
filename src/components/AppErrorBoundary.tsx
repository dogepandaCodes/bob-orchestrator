import { Component, type ErrorInfo, type ReactNode } from "react";
import { reloadAfterHotError } from "../lib/devReload";

/**
 * The app's last line before a blank page: a render error anywhere below
 * shows this card instead of unmounting everything (theme colours may not be
 * set yet, hence the fallbacks). In development, one right
 * after a hot update reloads the page instead (lib/devReload).
 */
export default class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null; reloading: boolean }> {
  state = { error: null as Error | null, reloading: false };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("The app stopped on a render error:", error, info.componentStack);
    if (reloadAfterHotError()) this.setState({ reloading: true });
  }

  render() {
    const { error, reloading } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="ui min-h-screen flex items-center justify-center p-6" style={{ background: "var(--bg, #ffffff)", color: "var(--fg, #1a1a1a)" }}>
        <div className="w-full max-w-md rounded-xl p-5 flex flex-col gap-3" style={{ border: "0.5px solid var(--border, #d9d9d9)", background: "var(--surface, #f6f6f6)" }}>
          <h1 className="text-[15px] font-semibold">{reloading ? "Reloading…" : "Something went wrong"}</h1>
          {!reloading && (
            <>
              <p className="text-[13px] leading-snug" style={{ color: "var(--muted, #6b6b6b)" }}>
                The page hit an error it couldn't recover from. Reloading usually fixes it; if files just changed on disk, it picks up the new code.
              </p>
              <pre className="mono text-[11.5px] whitespace-pre-wrap break-words rounded-md p-2 max-h-40 overflow-auto" style={{ background: "var(--bg, #ffffff)", color: "var(--muted, #6b6b6b)" }}>
                {error.message}
              </pre>
              <button
                onClick={() => location.reload()}
                className="self-start rounded-lg px-3 py-1.5 text-[13px] font-medium"
                style={{ background: "var(--fg, #1a1a1a)", color: "var(--bg, #ffffff)" }}
              >
                Reload
              </button>
            </>
          )}
        </div>
      </div>
    );
  }
}
