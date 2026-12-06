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
| The user's environment | As Windows gives it to a program started from the desktop; no login shell is read |
| Tool check | git, and Bob (npm's `bob.cmd`), found on the PATH by their PATHEXT extensions; no coding CLI is asked for |
| Bob runs | `bob.cmd` starts through `cmd.exe`, the program and each argument quoted when it holds a space or a character `cmd.exe` acts on; the prompt still goes on stdin. Stopping a run ends its process tree (`taskkill /T /F`), since `cmd.exe`'s children outlive a plain kill |
| Folder dialog | PowerShell's folder browser |
| Refused folders | Besides the usual ones, the Windows folder, `Program Files`, `ProgramData` and the user's `AppData` |
| The log | `%APPDATA%\Orchestrator\logs\main.log` |

## Left off for now

| Part | Why | What the user sees |
|---|---|---|
| Dev mode | Its terminals use node-pty and a Unix socket, and its CLIs take long multi-line arguments that `cmd.exe` can't pass | The launcher says dev mode runs on macOS for now, with no fields and Start disabled; an open is refused with the same words |
| Remote machines | Windows' OpenSSH can't share one login between connections (`ControlMaster`) | No remote button: the bridge has no `/bob-api/remote` routes |

## Package

| Setting | Value |
|---|---|
| Installer | NSIS, `release/Orchestrator-Setup-x64.exe`: one click, for the current user only, no administrator rights; a Start-menu entry |
| Contents | As on the Mac, without node-pty's native builds or its Windows console helpers (removed after packing) |
| Icon | `icon.ico`, 16 to 256 pixels, a fuller tile than the Mac's; set on the program by electron-builder. The installer and its progress window show `installer.ico`, IBM Bob's hard-hat mark |
| Signing | None: there is no code-signing certificate |

## Installing

SmartScreen stops an unsigned installer the first time: **More info**, then **Run anyway**. A
browser may first say the file isn't commonly downloaded: **Keep**. A new environment variable
(such as `BOB_API_KEY`, set as a user variable) reaches the app only once it is started again.

## See Also

- [desktop app](desktop-app.md) -- what both builds share
- [download site](download-site.md) -- the Windows download and setup steps
- [Bob roles, running Bob](../bob-roles/running-bob.md) -- how a run starts
