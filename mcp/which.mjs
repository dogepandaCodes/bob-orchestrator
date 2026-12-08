import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, win32 } from "node:path";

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

/**
 * The program an npm-style .cmd wrapper runs, from its text and folder:
 * { path, viaNode, node }, or null when the text names none. npm's cmd-shim
 * (and pnpm's) write the target as a quoted path from the wrapper's folder
 * (`"%dp0%\node_modules\@openai\codex\bin\codex.js" %*`, or `%~dp0` in older
 * ones); the last such path that isn't node.exe is the target. `viaNode`: the
 * wrapper runs it under Node (it names node.exe, `%_prog%` or `node`), which
 * a script without a .js extension needs too. `node` is the wrapper's own
 * node.exe when it names one that exists. Windows paths, so it
 * reads the same wherever it runs (the tests run it on macOS).
 */
export function shimTarget(text, dir, exists = (p) => fileExists(p)) {
  const paths = [...String(text ?? "").matchAll(/"(?:%~dp0|%dp0%)\\?([^"%]+)"/gi)].map((m) => win32.join(dir, m[1]));
  const target = paths.filter((p) => !/(^|\\)node\.exe$/i.test(p)).at(-1);
  if (!target || !exists(target)) return null;
  const node = paths.find((p) => /(^|\\)node\.exe$/i.test(p) && exists(p)) ?? null;
  const viaNode = /\.[cm]?js$/i.test(target) || /%_prog%|node\.exe"|(^|[\s()&])node\s/im.test(String(text));
  return { path: target, viaNode, node };
}

function fileExists(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * How a pseudo-terminal (node-pty) starts `bin` with `args`: { file, args }.
 * On Windows a .cmd or .bat wrapper, which is how npm installs the coding
 * CLIs and Bob, is read for the program it runs, and that program is started
 * directly: through cmd.exe, a long or multi-line argument such as dev mode's
 * brief would be mangled (cmd.exe re-reads quotes, %, ^ and line breaks) and
 * the command line capped at 8191 characters. A .js target runs under the
 * wrapper's node.exe, else node on the PATH. A wrapper that can't be read
 * still runs, through cmd.exe, as a last resort; `args` is then one string,
 * which node-pty passes as it is.
 */
export function ptyCommand(bin, args = [], env = process.env, { win = WIN, read = (p) => readFileSync(p, "utf8"), exists = fileExists } = {}) {
  if (!win) return { file: bin, args };
  const file = which(bin, env) ?? bin;
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args };
  let text = "";
  try {
    text = read(file);
  } catch {
    // unreadable: cmd.exe below
  }
  const target = shimTarget(text, win32.dirname(file), exists);
  if (target?.viaNode) return { file: target.node ?? which("node", env) ?? "node", args: [target.path, ...args] };
  if (target) return { file: target.path, args };
  const comspec = env.ComSpec || env.COMSPEC || "cmd.exe";
  return { file: comspec, args: `/d /s /c "${[file, ...args].map(cmdQuote).join(" ")}"` };
}

/** Ends a child and, on Windows, the processes under it (cmd.exe's own children outlive a plain kill there). */
export function killTree(child, signal = "SIGTERM") {
  if (WIN && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill());
    return;
  }
  child.kill(signal);
}
