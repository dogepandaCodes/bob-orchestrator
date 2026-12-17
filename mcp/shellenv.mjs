import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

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

/**
 * → the login shell's variables, or {} when the shell could not be read (`log` says why).
 * `timeout`: ms the shell has to answer, then it is killed outright (an interactive shell ignores
 * SIGTERM); without it, 10 s and SIGTERM. `shell`: another shell to read than `$SHELL`.
 */
export function loginShellEnv({ log = () => {}, timeout, shell } = {}) {
  const shellPath = shell || process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/sh");
  const mark = "__ORCHESTRATOR_ENV__";
  return new Promise((done) => {
    execFile(
      shellPath,
      ["-ilc", `printf '${mark}'; /usr/bin/env -0; printf '${mark}'`],
      { timeout: timeout ?? 10_000, killSignal: timeout === undefined ? "SIGTERM" : "SIGKILL", maxBuffer: 8 * 1024 * 1024, env: { ...process.env, DISABLE_AUTO_UPDATE: "true", ZSH_TMUX_AUTOSTARTED: "true" } },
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

/**
 * Takes on a BOB_API_KEY the user changed in their shell profile since this
 * process read the shell (adoptShellEnv, at launch). Only a key the shell has
 * replaces the current one: a shell that can't be read, or has none, leaves
 * what came from launchctl or the app's own environment. Never throws, and
 * never logs the key. → whether the key was taken. It answers within `timeout`
 * ms whatever the shell does: a shell that hangs, or whose child keeps its
 * output open after the kill, is given up on, not waited for.
 */
export async function refreshShellKey({ log = () => {}, timeout = 5000 } = {}) {
  let timer;
  try {
    const env = await Promise.race([loginShellEnv({ timeout }), new Promise((done) => (timer = setTimeout(() => done({}), timeout)))]);
    if (Object.keys(env).length === 0) {
      log("shell env unavailable");
      return false;
    }
    if (!env.BOB_API_KEY) return false;
    process.env.BOB_API_KEY = env.BOB_API_KEY;
    log("refreshed BOB_API_KEY from login shell");
    return true;
  } catch {
    log("shell env unavailable");
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The profile a shell reads, by the shell's name, for telling the user where a variable goes. */
export const shellProfile = (shell) => ({ bash: "~/.bashrc", zsh: "~/.zshrc", fish: "~/.config/fish/config.fish", ksh: "~/.kshrc" })[shell] ?? "your shell profile";

/**
 * BOB_API_KEY from another shell's profile, for a host whose login shell has none. The key is
 * often exported in ~/.zshrc on a machine whose login shell is bash, or the other way round, and
 * the remote agent reads only `$SHELL`'s. Tries zsh and bash, whichever is installed and isn't
 * `$SHELL`, as an interactive login shell, each within `timeout` ms. Only the key is taken from
 * it, nothing else of that shell's environment. Never throws, and never logs the key.
 * → { key, shell: the shell's name } or null.
 */
export async function keyFromOtherShells({ shells = ["/bin/zsh", "/usr/bin/zsh", "/bin/bash", "/usr/bin/bash"], log = () => {}, timeout = 5000 } = {}) {
  const own = basename(process.env.SHELL || "");
  const tried = new Set([own]);
  for (const path of shells) {
    const name = basename(path);
    if (tried.has(name) || !existsSync(path)) continue;
    tried.add(name);
    let timer;
    try {
      const env = await Promise.race([loginShellEnv({ shell: path, timeout }), new Promise((done) => (timer = setTimeout(() => done({}), timeout)))]);
      if (env.BOB_API_KEY) {
        log(`BOB_API_KEY found in ${name}'s profile${own ? `; the login shell (${own}) has none` : ""}`);
        return { key: env.BOB_API_KEY, shell: name };
      }
    } catch {
      // the next shell
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
