<!-- title: Desktop App -->
<!-- keywords: desktop app, Electron, electron-builder, dmg, Windows installer, app icon -->
<!-- summary: The Mac app: what it runs, how it finds the user's tools, how it is packaged and opened. -->
# Desktop App

The desktop app is the same page and bridge as the `dev` script, in a window of its own, for
people who install Orchestrator rather than run it from a checkout. Only macOS is built.

## What runs

`desktop/main.mjs` is Electron's entry (`main` in `package.json`). On launch it:

1. Reads the environment of the user's login shell (`$SHELL -ilc`, 10 s limit) and adopts it, PATH
   first. An app opened from the Dock gets a bare PATH, so `bob`, `claude` or Homebrew's `git`
   would not be found, and variables a shell profile exports, such as `BOB_API_KEY`, would be
   missing. It adds `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin` after the shell's
   own PATH.
2. Checks for `git` and Bob (`BOB_BIN`, else `bob`), and for Claude Code, Codex or OpenCode. A
   missing tool gets a dialog naming it, with **Continue**, **Open setup guide** and **Quit**; no
   coding CLI alone gets a notice that can be turned off.
3. Starts the app's server (`mcp/web/serve.mjs`) in its own process on `127.0.0.1:8444`
   (`ORCHESTRATOR_PORT` to change it). A port in use gives an error dialog and quits.
4. Opens one window on `http://localhost:8444`.

The server serves `dist/` (hashed assets cached for good, the page itself never) and mounts the
bridge. Until the user chooses a project, the MCP server works in an empty folder,
`~/Library/Application Support/Orchestrator/Choose a project`, never the home folder.

## Node inside the app

The MCP server, the terminal host and the MCP entry handed to the orchestrator CLI all start with
`process.execPath`, which in the app is the app itself. `mcp/node.mjs` adds
`ELECTRON_RUN_AS_NODE=1` to their environment so they run as Node. Panes drop the variable, so a
program started in a terminal never inherits it.

## The window

- `contextIsolation`, `sandbox`, no Node in the page.
- A link that opens a new window goes to the user's browser.
- The window itself stays on the app; anything else opens in the browser. GitHub and Google
  sign-in open there too, and come back through the app's server (see
  [sign-in](../accounts/sign-in.md)), which then brings the window forward.
- Closing the window quits the app. Quitting retires the MCP server, and closes a dev-mode
  session only if this app opened it: the terminal host is shared by every copy on the machine.
- The log is `~/Library/Logs/Orchestrator/main.log` (Windows: `%APPDATA%\Orchestrator\logs\main.log`).

## On Windows

The same app, built for Windows (x64), with what does not run there yet turned off:

| Part | On Windows |
|---|---|
| Chat, the Bob page, changes, the git tools, sign-in | As on the Mac |
| The user's environment | Taken as Windows gives it to a program started from the desktop; no login shell is read |
| Tool check | git, and Bob (npm's `bob.cmd`), found on the PATH by their PATHEXT extensions; no coding CLI is asked for |
| Bob runs | `bob.cmd` starts through `cmd.exe` with its arguments quoted; stopping one ends its process tree (`taskkill /T`) |
| Dev mode | Off: the launcher says it is Mac only for now, and opening it is refused. Its terminals use node-pty and a Unix socket, and its CLIs take long multi-line arguments that `cmd.exe` can't pass |
| Remote machines | Off: Windows' OpenSSH can't share one login between connections (`ControlMaster`), so the sidebar has no remote button |
| Folder dialog | PowerShell's folder browser |

## Packaging

`npm run desktop:mac` and `npm run desktop:win` build the page, then `electron-builder` reads
`electron-builder.yml`. Both build on a Mac; Windows' needs no Wine.

| Setting | Value |
|---|---|
| Output | `release/Orchestrator-arm64.dmg` (Apple silicon), `release/Orchestrator-x64.dmg` (Intel), `release/Orchestrator-Setup-x64.exe` (Windows); no version in the names |
| Contents | `package.json`, `desktop/main.mjs`, `dist/`, `mcp/` and the runtime dependencies; never `mcp/*.local.json` |
| `afterPack` | `desktop/build/after-pack.cjs`: keeps node-pty's builds for the Mac only on the Mac app and none on Windows, removes its Windows console helpers, then signs the Mac app. A platform's own `files` list would replace the common one, not add to it |
| Icon | `desktop/build/icon.icns` and `icon.ico`, made from `icon-source.png` by `make-icons.cjs` (`npx electron desktop/build/make-icons.cjs`): the art on a white rounded tile, at Apple's icon grid for the Mac, fuller for Windows |
| Windows installer | NSIS, one click, for the current user only: no administrator rights; a Start-menu entry |
| `asar` | Off: the app starts its own scripts with its Node and runs node-pty's helper from disk |
| `npmRebuild` | Off: node-pty's Node-API build loads in Electron's Node as is |
| Signing | No Apple Developer ID; `desktop/build/adhoc-sign.cjs` gives the native files and then the Mac app an ad-hoc signature. No Windows code-signing certificate |

The page is built with the `.env.local` of the machine that builds it, so the installers carry that
Supabase project's URL and publishable key.

## Opening a downloaded copy

macOS refuses a downloaded app with no Developer ID at first. On macOS 15 and later: open it once,
then **System Settings > Privacy & Security > Open Anyway**. An app whose signature is broken is
reported as damaged with no way past it, which is why the build signs it ad hoc.

On Windows, SmartScreen stops an unsigned installer the first time: **More info**, then **Run
anyway**. A browser may first say the file isn't commonly downloaded: **Keep**.

## Known gaps

- No updates: a new version is a new download.
- The Windows build is untested on Windows itself: it was built and inspected on a Mac.
- Dev mode and remote machines are Mac only (remote hosts may be Linux or macOS).
- Sign-in with GitHub or Google returns the browser to `http://localhost:8444`, which the Supabase
  project must list as a redirect URL; emailed codes need nothing extra.
- Closing the app's server with a page connected waits out the 4 s limit on quitting: `server.close`
  does not finish while the window is open.
- The app and a checkout's dev server on the same machine share `~/.orchestrator` and one
  terminal host.

## See Also

- [scripts, toolchain](scripts-and-toolchain.md) -- the `desktop` scripts
- [download site](download-site.md) -- the page that links to the installers and walks through setup
- [bridge](../bridge/overview.md) -- what the app's server mounts
- [accounts, setup](../accounts/setup.md) -- redirect URLs and allowed origins
- [architecture, processes](../architecture/processes.md) -- the app among the other processes
