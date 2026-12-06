import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The environment of the user's login shell, for a process that was not
 * started from one: the desktop app (opened from the Dock, with a bare PATH)
 * and the remote agent (started by ssh, which runs a non-interactive shell
 * that skips ~/.bashrc, where nvm and BOB_API_KEY usually live). Without it,
 * `bob`, `claude` or Homebrew's `git` would not be found, and settings a shell
 * profile exports would be missing.
 */

// Variables a login shell sets that belong to that shell, not to the programs started from it.
const SHELL_OWN = new Set(["_", "PWD", "OLDPWD", "SHLVL", "ELECTRON_RUN_AS_NODE"]);

/** → the login shell's variables, or {} when the shell could not be read (`log` says why). */
export function loginShellEnv({ log = () => {} } = {}) {
  const shellPath = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  const mark = "__ORCHESTRATOR_ENV__";
  return new Promise((done) => {
    execFile(
      shellPath,
      ["-ilc", `printf '${mark}'; /usr/bin/env -0; printf '${mark}'`],
      { timeout: 10_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, DISABLE_AUTO_UPDATE: "true", ZSH_TMUX_AUTOSTARTED: "true" } },
      (error, stdout) => {
        const text = String(stdout ?? "");
        const start = text.indexOf(mark);
        const end = text.lastIndexOf(mark);
        if (start === -1 || end <= start) {
          log(`shell environment not read from ${shellPath}${error ? `: ${error.message}` : ""}`);
          return done({});
        }
        const env = {};
        for (const entry of text.slice(start + mark.length, end).split("\0")) {
          const eq = entry.indexOf("=");
          if (eq > 0 && !SHELL_OWN.has(entry.slice(0, eq))) env[entry.slice(0, eq)] = entry.slice(eq + 1);
        }
        done(env);
      },
    );
  });
}

/**
 * Takes on the login shell's environment: its PATH first, then what this
 * process had, then the usual install places. Not on Windows, where a program
 * started from the desktop already has the user's PATH and variables.
 */
export async function adoptShellEnv({ log } = {}) {
  if (process.platform === "win32") return;
  const env = await loginShellEnv({ log });
  const before = process.env.PATH ?? "";
  Object.assign(process.env, env);
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const parts = [...(env.PATH ?? "").split(":"), ...before.split(":"), ...extra].filter(Boolean);
  process.env.PATH = [...new Set(parts)].join(":");
  delete process.env.ELECTRON_RUN_AS_NODE;
}
