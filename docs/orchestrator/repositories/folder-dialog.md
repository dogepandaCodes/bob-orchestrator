<!-- title: Native Folder Dialog -->
<!-- keywords: folder dialog, osascript, zenity, powershell, chooseFolder -->
<!-- summary: How the server opens the operating system's folder dialog and returns a real path. -->
# Native Folder Dialog

`orchestrator/chooseFolder` opens the folder dialog on the machine running the server, so the
page gets a real path. It returns `{ path }`, with `null` when the user cancels; the page then
selects that path with `orchestrator/setRepo`. The bridge gives this call five minutes. On a
[remote host](../remote/overview.md), whose screen nobody sees, the page browses its folders itself
instead, through `orchestrator/listFolder`; see [selection](selection.md).

## Commands by platform

| Platform | Program | Notes |
|---|---|---|
| macOS | `osascript` | A pre-started helper first; the one-shot AppleScript command if the helper fails |
| Linux | `zenity` | `--file-selection --directory` |
| Windows | `powershell` | `System.Windows.Forms.FolderBrowserDialog` |
| Other | none | Fails: paste the path instead |

The dialog starts in the folder above the current repo and shows the prompt "Choose the
repository Bob should work in".

## macOS helper

A JavaScript for Automation script, run with `osascript -l JavaScript`, keeps a panel ready so it
opens without the cold-start delay.

1. `orchestrator/status` starts one spare helper when none is waiting or showing.
2. The helper prints `ready`, then waits for one line of JSON: `{ "prompt", "start" }`.
3. It shows one panel (folders only, can create folders) and prints `{"path": "<dir>"}` or
   `{"path": null}`, then exits.

| Limit | Value |
|---|---|
| Helper must be ready | 3 s, else the one-shot command is used |
| Panel open at most | 5 minutes, then the helper is killed |
| Helper must exit after answering | 1 s, else it is killed |

Only one dialog at a time: a second request while one is showing fails with code `-32602`. After
each dialog a new spare helper is started.

## Errors

- A missing program fails with a message to paste the path instead.
- A non-zero exit whose stderr mentions `-128` or `cancel`, or exit code 1, counts as cancel.
- The one-shot command times out after five minutes.

## See Also

- [selection, refused folders](selection.md) -- what happens to the chosen path
- [bridge, routes](../bridge/routes.md) -- `POST /bob-api/repos/choose`
- [web app, Bob page](../web-app/bob-page.md) -- the button that opens it
