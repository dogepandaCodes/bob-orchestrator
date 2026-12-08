<!-- title: Windows App -->
<!-- keywords: Windows, NSIS installer, SmartScreen, cmd.exe, PATHEXT -->
<!-- summary: What the Windows build of the desktop app runs, what it leaves off, and how it is installed. -->
# Windows App

The same [desktop app](desktop-app.md), built for Windows 10 and 11 (x64) with
`npm run desktop:win`, on a Mac, with no Wine. It is untested on Windows itself: built and
inspected on a Mac.

## What runs

| Part | On Windows |
|---|---|
| Chat, the Bob page, changes, the git tools, sign-in | As on the Mac |
| Dev mode | As on the Mac, built but not yet run on Windows; see below |
| The user's environment | As Windows gives it to a program started from the desktop; no login shell is read |
| Tool check | git, Bob (npm's `bob.cmd`) and the coding CLIs, found on the PATH by their PATHEXT extensions |
| Bob runs | `bob.cmd` starts through `cmd.exe`, the program and each argument quoted when it holds a space or a character `cmd.exe` acts on; the prompt still goes on stdin. Stopping a run ends its process tree (`taskkill /T /F`), since `cmd.exe`'s children outlive a plain kill |
| Folder dialog | PowerShell's folder browser |
| Refused folders | Besides the usual ones, the Windows folder, `Program Files`, `ProgramData` and the user's `AppData` |
| The log | `%APPDATA%\Orchestrator\logs\main.log` |

## Left off for now

| Part | Why | What the user sees |
|---|---|---|
| Remote machines | Windows' OpenSSH can't share one login between connections (`ControlMaster`) | No remote button: the bridge has no `/bob-api/remote` routes |

## Dev mode

| Part | On Windows |
|---|---|
| Terminals | node-pty on ConPTY (winpty before Windows 10 1809); a pane is stopped with `kill()`, which takes no signal there and ends the console's processes |
| Terminal host | Started hidden (`windowsHide`), listening on a named pipe instead of `~/.orchestrator/term.sock`; a pipe in use by a process that doesn't answer is never taken over, and the host says to end the old one |
| Starting a CLI or Bob in a pane | `ptyCommand` (`mcp/which.mjs`) finds it on the PATH; an npm `.cmd` wrapper is read for the program it runs (the last quoted `%dp0%` or `%~dp0` path that isn't `node.exe`), which starts directly: a native `.exe` as it is, a script under the wrapper's `node.exe` or `node` on the PATH. cmd.exe would mangle the brief's quotes, `%`, `^` and line breaks and cap the line at 8191 characters. A wrapper it can't read runs through `cmd.exe /d /s /c` |
| OpenCode's `--help` probe | Through `cmd.exe`, as `command()` starts any `.cmd` |
| Startup notice | Names the coding CLIs when none is installed, as on the Mac |

Untested on Windows itself: the wrapper reading and the pipe's name are unit-tested on a Mac
(`test/windows-dev-mode.test.mjs`). Claude Code on Windows may need Git for Windows' bash.

## Package

| Setting | Value |
|---|---|
| Installer | NSIS, `release/Orchestrator-Setup-x64.exe`: one click, for the current user only, no administrator rights; a Start-menu entry |
| Contents | As on the Mac, with node-pty's `win32-x64` build only (ConPTY, its console-list helper, and winpty for Windows older than 1809), no `.pdb` files, and no console-helper sources (removed after packing) |
| Icon | `icon.ico`, 16 to 256 pixels, a fuller tile than the Mac's; set on the program by electron-builder |
| Signing | None: there is no code-signing certificate |

## Installing

SmartScreen stops an unsigned installer the first time: **More info**, then **Run anyway**. A
browser may first say the file isn't commonly downloaded: **Keep**. A new environment variable
(such as `BOB_API_KEY`, set as a user variable) reaches the app only once it is started again.

## See Also

- [desktop app](desktop-app.md) -- what both builds share
- [download site](download-site.md) -- the Windows download and setup steps
- [Bob roles, running Bob](../bob-roles/running-bob.md) -- how a run starts
