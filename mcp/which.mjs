import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/**
 * Finding and starting the user's programs (Bob, git, the coding CLIs) the
 * same way on macOS, Linux and Windows.
 *
 * On Windows the PATH is split on `;`, a program is found by its PATHEXT
 * extensions (git.exe, and the bob.cmd that npm installs), and a .cmd or .bat
 * can only start through cmd.exe, so its arguments are quoted for it.
 */

const WIN = process.platform === "win32";

/** The file `bin` names on the PATH, or `bin` itself when it is a path that exists; else null. */
export function which(bin, env = process.env) {
  const exists = (p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (isAbsolute(bin) || bin.includes("/") || (WIN && bin.includes("\\"))) return exists(bin) ? bin : null;
  const exts = WIN ? ["", ...(env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  for (const dir of (env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const path = join(dir, `${bin}${ext}`);
      if (exists(path)) return path;
    }
  }
  return null;
}

/** One argument for cmd.exe: quoted when it holds a space or a character cmd.exe would act on. */
export const cmdQuote = (arg) => (/^[A-Za-z0-9_\-./:=@,+\\]+$/.test(arg) ? arg : `"${String(arg).replace(/"/g, '""')}"`);

/**
 * How to start `bin` with `args`: { file, args, options } for spawn or execFile.
 * A Windows .cmd or .bat goes through cmd.exe (Node refuses to start one
 * directly), with the program and its arguments quoted.
 */
export function command(bin, args = [], env = process.env) {
  const file = which(bin, env) ?? bin;
  if (WIN && /\.(cmd|bat)$/i.test(file)) return { file: cmdQuote(file), args: args.map(cmdQuote), options: { shell: true, windowsHide: true } };
  return { file, args, options: WIN ? { windowsHide: true } : {} };
}

/** Ends a child and, on Windows, the processes under it (cmd.exe's own children outlive a plain kill there). */
export function killTree(child, signal = "SIGTERM") {
  if (WIN && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    return;
  }
  child.kill(signal);
}
