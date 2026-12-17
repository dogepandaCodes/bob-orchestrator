import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { childRepos, repoTop } from "./multirepo.mjs";
import { stateFile } from "./statefile.mjs";

/**
 * Which repository this copy of the server works in, and how the user picks it.
 *
 * Claude Code's copy is pinned by .mcp.json (ORCHESTRATOR_REPO=".") to the
 * project Claude Code has open. The web app's copy starts where the user last
 * chose and switches at runtime from the Bob page — no restart.
 *
 * At startup: ORCHESTRATOR_REPO > the last choice saved here > cwd.
 */
// ~/.orchestrator/repos.json; before, repos.local.json next to this file.
const STATE = stateFile("repos.json", join(dirname(fileURLToPath(import.meta.url)), "repos.local.json"));
const MAX_RECENT = 8;

const readFile = () => STATE.read();
const save = (state) => STATE.write(state);

const initial = () => {
  if (process.env.ORCHESTRATOR_REPO) return resolve(process.env.ORCHESTRATOR_REPO);
  const saved = readFile().current;
  return typeof saved === "string" && existsSync(saved) ? saved : process.cwd();
};

let current = initial();

/** The repository every tool works in right now. */
export const repoRoot = () => current;

/* --------------------------------------------------------------- checking */

const HOME = (() => {
  try {
    return realpathSync(homedir());
  } catch {
    return homedir();
  }
})();

// Bob reads a workspace as freely as source code, so these are never one, nor
// anything inside them: credentials, the agents' own state, and the system.
const NEVER = [
  ...[".ssh", ".aws", ".gnupg", ".kube", ".docker", ".config", ".bob", ".claude", ".orchestrator", "Library"].map((d) =>
    join(HOME, d),
  ),
  "/System",
  "/Library",
  "/usr",
  "/bin",
  "/sbin",
  "/etc",
  "/private/etc",
  "/dev",
  "/Applications",
  // Windows: the system, installed programs, and the user's application data.
  ...(platform() === "win32"
    ? [process.env.SystemRoot, process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.ProgramData, join(HOME, "AppData")].filter(Boolean)
    : []),
];

const refuse = (message) => Object.assign(new Error(message), { code: -32602 });

/** The folder as a real path, or why it can't be a workspace. */
export function checkRepo(input) {
  let raw = String(input ?? "").trim();
  if (!raw) throw refuse("Choose a folder first.");
  if (raw === "~" || raw.startsWith("~/")) raw = join(HOME, raw.slice(1));
  if (!isAbsolute(raw)) throw refuse("Give the folder's full path, like ~/code/my-site.");

  let path;
  try {
    path = realpathSync(raw);
  } catch {
    throw refuse(`${raw} doesn't exist.`);
  }
  if (!statSync(path).isDirectory()) throw refuse(`${display(path)} is a file, not a folder.`);
  if (parse(path).root === path || path === HOME) {
    throw refuse("That's a whole drive or your home folder. Choose the project's own folder.");
  }
  const blocked = NEVER.find((d) => path === d || path.startsWith(d + sep));
  if (blocked) throw refuse(`${display(path)} holds credentials or system files, so Bob won't work in it.`);
  return path;
}

const display = (path) => (path === HOME || path.startsWith(HOME + sep) ? `~${path.slice(HOME.length)}` : path);

/* ------------------------------------------------------------------ state */

/**
 * A folder as the page shows it. `git`: changes and the git tools work there,
 * as it is inside a git repository or is a multi-repo workspace (multirepo.mjs),
 * whose repositories `repos` names.
 */
function describe(path) {
  const exists = existsSync(path);
  const inside = exists && repoTop(path) !== null;
  const repos = exists && !inside ? childRepos(path).map((r) => r.name) : [];
  return {
    path,
    display: display(path),
    name: basename(path),
    exists,
    git: inside || repos.length > 0,
    ...(repos.length ? { repos } : {}),
  };
}

/** The current repository and the recent ones, newest first. */
export function listRepos() {
  const recent = (readFile().recent ?? []).filter((p) => typeof p === "string" && p !== current);
  return {
    current: describe(current),
    recent: recent.map(describe).filter((r) => r.exists),
  };
}

/** Switches every tool to `input`, after checking it, and remembers it. */
export function selectRepo(input) {
  const path = checkRepo(input);
  const state = readFile();
  const recent = [current, ...(state.recent ?? [])].filter((p, i, all) => typeof p === "string" && p !== path && all.indexOf(p) === i);
  current = path;
  save({ current: path, recent: recent.slice(0, MAX_RECENT) });
  return describe(path);
}

/* ---------------------------------------------------------- folder browser */

const MAX_LISTED = 500;

/**
 * A folder's subfolders, for choosing one in the page where no folder dialog
 * can open: on a remote host (mcp/remote/). Hidden folders and the ones Bob
 * never works in are left out; each says whether it is a git checkout, and how
 * many checkouts a folder that isn't one holds (a multi-repo workspace). With
 * no path: the current repository's parent, or the home folder.
 * → { path, display, parent, home, folders: [{ name, path, git, repos? }], more }
 */
export function listFolder(input) {
  let raw = String(input ?? "").trim();
  if (!raw) {
    const parent = dirname(current);
    const inState = current.split(sep).includes(".orchestrator");
    raw = !inState && existsSync(parent) ? parent : HOME;
  }
  if (raw === "~" || raw.startsWith("~/")) raw = join(HOME, raw.slice(1));
  if (!isAbsolute(raw)) throw refuse("Give the folder's full path, like ~/code.");
  let path;
  try {
    path = realpathSync(raw);
  } catch {
    throw refuse(`${raw} doesn't exist.`);
  }
  if (!statSync(path).isDirectory()) throw refuse(`${display(path)} is a file, not a folder.`);
  if (NEVER.some((d) => path === d || path.startsWith(d + sep))) throw refuse(`${display(path)} holds credentials or system files.`);
  let entries;
  try {
    entries = readdirSync(path, { withFileTypes: true });
  } catch (e) {
    throw refuse(`${display(path)} can't be read (${e.code ?? e.message}).`);
  }
  const folders = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = join(path, entry.name);
    let dir = entry.isDirectory();
    if (!dir && entry.isSymbolicLink()) {
      try {
        dir = statSync(full).isDirectory();
      } catch {
        dir = false;
      }
    }
    if (!dir || NEVER.includes(full)) continue;
    const git = existsSync(join(full, ".git"));
    // A folder of checkouts side by side opens as a multi-repo workspace: say how many it holds.
    const repos = git ? 0 : childRepos(full).length;
    folders.push({ name: entry.name, path: full, git, ...(repos ? { repos } : {}) });
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  const parent = dirname(path);
  return {
    path,
    display: display(path),
    parent: parent === path ? null : parent,
    home: HOME,
    folders: folders.slice(0, MAX_LISTED),
    more: Math.max(0, folders.length - MAX_LISTED),
  };
}

/* ---------------------------------------------------------- native dialog */

const PROMPT = "Choose the repository Bob should work in";
const quote = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

// The dialog runs on this machine, so it returns a real path — which a
// browser's own folder picker never hands to the page.
function dialogCommand(start) {
  switch (platform()) {
    case "darwin":
      // `activate` brings osascript's own dialog to the front without asking
      // to script another app, which would need an Automation permission.
      return [
        "osascript",
        ["-e", "activate", "-e", `POSIX path of (choose folder with prompt "${PROMPT}" default location (POSIX file "${quote(start)}"))`],
      ];
    case "linux":
      return ["zenity", ["--file-selection", "--directory", `--title=${PROMPT}`, `--filename=${start}/`]];
    case "win32":
      return [
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; " +
            `$d.Description = '${PROMPT}'; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }`,
        ],
      ];
    default:
      return null;
  }
}

/* macOS: a single-use helper (folder-dialog.js), started before the click so
   the panel opens without osascript's 2-3 s cold start. Each one shows one
   panel and exits; the server makes sure of it, since a window cannot outlive
   its process. A long-lived helper once left a cancelled panel frozen. */

const HELPER = join(dirname(fileURLToPath(import.meta.url)), "folder-dialog.js");
const GONE_WITHIN_MS = 1000; // after answering, the helper must have exited
const OPEN_AT_MOST_MS = 5 * 60_000; // a panel nobody closes is closed for them
const FALLBACK = Symbol("fallback");

let spare = null; // warm and unused
let showing = null; // the helper whose panel is on screen

function startHelper() {
  const proc = spawn("osascript", ["-l", "JavaScript", HELPER], { stdio: ["pipe", "pipe", "ignore"] });
  const h = { proc, exited: false, onAnswer: null, onExit: null };
  h.ready = new Promise((ok, no) => {
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (line === "ready") return ok();
      try {
        h.onAnswer?.(JSON.parse(line).path ?? null);
      } catch {
        h.onAnswer?.(null);
      }
    });
    const gone = () => {
      h.exited = true;
      if (spare === h) spare = null;
      no(new Error("The folder dialog helper stopped before it was ready."));
      h.onExit?.();
    };
    proc.on("exit", gone);
    proc.on("error", gone);
  });
  h.ready.catch(() => {});
  proc.stdin.on("error", () => {});
  return h;
}

const kill = (h) => {
  if (!h.exited) h.proc.kill("SIGKILL");
};

/** Has a helper ready before the next click. Cheap to call again. */
export function warmFolderDialog() {
  if (platform() !== "darwin" || spare || showing) return;
  try {
    spare = startHelper();
  } catch {
    // The cold dialog still works.
  }
}

const within = (promise, ms) =>
  Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error("timed out")), ms))]);

async function chooseWarm() {
  const h = spare ?? startHelper();
  spare = null;
  try {
    await within(h.ready, 3000);
  } catch {
    kill(h);
    return FALLBACK;
  }
  showing = h;
  let timer;
  try {
    return await new Promise((done) => {
      h.onAnswer = done;
      h.onExit = () => done(null); // killed or crashed: there is no panel any more
      timer = setTimeout(() => {
        kill(h);
        done(null);
      }, OPEN_AT_MOST_MS);
      h.proc.stdin.write(`${JSON.stringify({ prompt: PROMPT, start: dirname(current) })}\n`);
    });
  } finally {
    clearTimeout(timer);
    showing = null;
    // It exits by itself once it has answered. If it hasn't, its panel may
    // still be on screen — end it, which takes the window with it.
    setTimeout(() => kill(h), GONE_WITHIN_MS).unref();
    warmFolderDialog();
  }
}

/** Opens the OS's folder dialog. Resolves the chosen path, or null if cancelled. */
export async function chooseFolder() {
  if (showing) throw refuse("A folder dialog is already open.");
  if (platform() === "darwin") {
    const path = await chooseWarm();
    if (path !== FALLBACK) return path;
  }
  return chooseCold();
}

function chooseCold() {
  const cmd = dialogCommand(dirname(current));
  if (!cmd) return Promise.reject(new Error("This system has no folder dialog the server can open. Paste the path instead."));
  return new Promise((done, fail) => {
    execFile(cmd[0], cmd[1], { timeout: 5 * 60_000 }, (err, stdout, stderr) => {
      const path = String(stdout).trim().replace(/\/+$/, "");
      if (!err) return done(path || null);
      if (err.code === "ENOENT") return fail(new Error(`${cmd[0]} isn't available here. Paste the path instead.`));
      // Cancelling exits non-zero: osascript with "User canceled (-128)", zenity with 1.
      if (/-128|cancel/i.test(String(stderr)) || err.code === 1) return done(null);
      fail(new Error(String(stderr).trim() || err.message));
    });
  });
}
