import { BrowserWindow, app, dialog, shell } from "electron";
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * The desktop app: the same page and bridge as `pnpm dev`, in a window of its
 * own. It starts the app's server (mcp/web/serve.mjs) in this process, on
 * 127.0.0.1:8444, and shows it. Everything else (the MCP server, the terminal
 * host, Bob, the CLIs) runs as it does under the dev server: as programs on
 * this machine, started with this app's Node (mcp/node.mjs).
 */

const PORT = Number(process.env.ORCHESTRATOR_PORT) || 8444;
// The newest release's page: its notes carry the setup steps and a link to the download site, and
// can be edited without a new build.
const SETUP_URL = "https://github.com/dogepandaCodes/bob-orchestrator/releases/latest";

let logFile = null;
const log = (line) => {
  const text = `${new Date().toISOString()} ${line}\n`;
  process.stdout.write(text);
  try {
    if (logFile) appendFileSync(logFile, text);
  } catch {
    // logging must never stop the app
  }
};

/* ------------------------------------------------------- the user's shell */

// Variables a login shell sets that belong to that shell, not to the programs this app starts.
const SHELL_OWN = new Set(["_", "PWD", "OLDPWD", "SHLVL", "ELECTRON_RUN_AS_NODE"]);

/**
 * The environment of the user's login shell. An app opened from the Dock gets
 * only a bare PATH, so `bob`, `claude` or Homebrew's `git` wouldn't be found,
 * and settings such as BOB_API_KEY that a shell profile exports would be
 * missing. Under `pnpm dev` the terminal supplies both; here the shell is asked.
 */
function loginShellEnv() {
  const shellPath = process.env.SHELL || "/bin/zsh";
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

async function adoptShellEnv() {
  const env = await loginShellEnv();
  const before = process.env.PATH ?? "";
  Object.assign(process.env, env);
  // The shell's PATH first, then what the app had, then the usual install places.
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"), "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  const parts = [...(env.PATH ?? "").split(":"), ...before.split(":"), ...extra].filter(Boolean);
  process.env.PATH = [...new Set(parts)].join(":");
  delete process.env.ELECTRON_RUN_AS_NODE;
}

/* ------------------------------------------------------ what must be here */

const found = (cmd) =>
  new Promise((done) => execFile("/bin/sh", ["-c", 'command -v "$1"', "sh", cmd], { env: process.env, timeout: 5_000 }, (error, stdout) => done(!error && String(stdout).trim() !== "")));

// git on a Mac without the command line tools is a stub that offers to install them.
const gitWorks = () => new Promise((done) => execFile("git", ["--version"], { env: process.env, timeout: 15_000 }, (error) => done(!error)));

function prefs() {
  const file = join(app.getPath("userData"), "desktop.json");
  let data = {};
  try {
    data = JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch {
    // first launch
  }
  return {
    data,
    save: (patch) => {
      data = { ...data, ...patch };
      try {
        writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
      } catch (e) {
        log(`preferences not saved: ${e.message}`);
      }
    },
  };
}

/** Says what is missing before the window opens: Bob and git are needed; the CLIs only for dev mode. */
async function checkPrerequisites() {
  const bobCmd = process.env.BOB_BIN || "bob";
  const [bob, git, claude, codex, opencode] = await Promise.all([found(bobCmd), gitWorks(), found("claude"), found("codex"), found("opencode")]);
  log(`found: bob=${bob} git=${git} claude=${claude} codex=${codex} opencode=${opencode}`);
  const missing = [];
  if (!git) missing.push("git: every change runs in its own git worktree. Install Apple's command line tools: xcode-select --install");
  if (!bob) missing.push(`Bob Shell (the \`${bobCmd}\` command): it runs the agents. Install it and sign in, or set BOB_API_KEY in your shell profile.`);
  const noCli = !claude && !codex && !opencode;
  const p = prefs();
  if (!missing.length && (!noCli || p.data.skipCliNotice)) return;
  const lines = [...missing];
  if (noCli) lines.push("For dev mode, one of Claude Code, Codex or OpenCode. Chat works without them.");
  const { response, checkboxChecked } = await dialog.showMessageBox({
    type: missing.length ? "warning" : "info",
    message: missing.length ? "Orchestrator needs a few things installed" : "Dev mode needs a coding CLI",
    detail: `${lines.map((l) => `• ${l}`).join("\n\n")}\n\nAfter installing, quit and reopen Orchestrator.`,
    buttons: ["Continue", "Open setup guide", "Quit"],
    defaultId: 0,
    cancelId: 0,
    ...(missing.length ? {} : { checkboxLabel: "Don't show this again" }),
  });
  if (checkboxChecked) p.save({ skipCliNotice: true });
  if (response === 1) void shell.openExternal(SETUP_URL);
  if (response === 2) app.exit(0);
}

/* -------------------------------------------------------------- the window */

let win = null;
let server = null;

function openWindow(url) {
  const origin = new URL(url).origin;
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    title: "Orchestrator",
    show: false,
    backgroundColor: "#0f1115",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // ORCHESTRATOR_SMOKE=1: a check that the page renders, with no window shown; exits 0 if it did.
  if (process.env.ORCHESTRATOR_SMOKE) {
    win.webContents.once("did-finish-load", () =>
      setTimeout(async () => {
        const seen = await win.webContents.executeJavaScript(`({ title: document.title, rendered: (document.getElementById("root")?.childElementCount ?? 0) > 0, text: document.body.innerText.slice(0, 160) })`);
        log(`smoke: ${JSON.stringify(seen)}`);
        process.exitCode = seen.rendered ? 0 : 1;
        app.quit();
      }, 3_000),
    );
  } else {
    win.once("ready-to-show", () => win?.show());
  }
  win.on("closed", () => (win = null));

  const external = (target) => {
    try {
      const u = new URL(target);
      if (u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:") void shell.openExternal(target);
    } catch {
      // not a URL
    }
  };
  // A new window (a link with target=_blank) is always the user's browser.
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    external(target);
    return { action: "deny" };
  });
  // The window itself stays on the app. GitHub and Google sign-in open in the user's browser too
  // (mcp/web/signin.mjs), where passkeys, Touch ID and saved passwords work.
  win.webContents.on("will-navigate", (event, target) => {
    let u;
    try {
      u = new URL(target);
    } catch {
      return event.preventDefault();
    }
    if (u.origin === origin) return;
    event.preventDefault();
    external(target);
  });
  void win.loadURL(url);
}

/** Back from the browser after a sign-in: the app's window comes to the front. */
function bringForward() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
  win.focus();
}

/* ------------------------------------------------------------------- start */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });

  app.whenReady().then(async () => {
    try {
      mkdirSync(app.getPath("logs"), { recursive: true });
      logFile = join(app.getPath("logs"), "main.log");
    } catch {
      // stdout only
    }
    log(`Orchestrator ${app.getVersion()} starting (Electron ${process.versions.electron}, Node ${process.versions.node})`);
    await adoptShellEnv();
    if (!process.env.ORCHESTRATOR_SMOKE) await checkPrerequisites();

    // Until the user chooses a project, the MCP server works in an empty folder
    // named for what to do; never the home folder, which Bob would read.
    const start = join(app.getPath("userData"), "Choose a project");
    mkdirSync(start, { recursive: true });

    const { startServer } = await import("../mcp/web/serve.mjs");
    try {
      server = await startServer({ port: PORT, cwd: start, log, onSignIn: bringForward });
    } catch (e) {
      log(`server did not start: ${e.message}`);
      await dialog.showMessageBox({
        type: "error",
        message: "Orchestrator couldn't start",
        detail:
          e.code === "EADDRINUSE"
            ? `Port ${PORT} is in use by another program. Quit it, or start Orchestrator with ORCHESTRATOR_PORT set to a free port.`
            : e.message,
      });
      return app.exit(1);
    }
    log(`serving ${server.url}`);
    openWindow(server.url);
  });

  // One window is the app: closing it quits, so no server lingers unseen.
  app.on("window-all-closed", () => app.quit());

  // Quitting ends what this app started: the MCP server, and a dev-mode session
  // it opened (its conversation can be reopened from the history later). The
  // terminal host is shared, so a session another copy opened is left alone.
  let stopping = false;
  app.on("before-quit", (event) => {
    if (stopping || !server) return;
    stopping = true;
    event.preventDefault();
    const timeout = new Promise((done) => setTimeout(done, 4_000));
    const stop = (async () => {
      if (server.openedDevMode()) {
        try {
          const { closeHacker } = await import("../mcp/term/bridge.mjs");
          await closeHacker();
        } catch (e) {
          log(`dev mode not closed: ${e.message}`);
        }
      }
      await server.close();
    })();
    void Promise.race([stop, timeout]).finally(() => app.exit(process.exitCode ?? 0));
  });
}
