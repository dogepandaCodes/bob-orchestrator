<!-- title: Browser Storage -->
<!-- keywords: localStorage, sessionStorage, IndexedDB, Supabase session, saved chats -->
<!-- summary: Every browser storage key the web app uses, what it holds, and who writes it. -->
# Browser Storage

All page state is per browser and per origin (the dev server's host and port).

## localStorage

| Key | Holds | Written when |
|---|---|---|
| `sb-<project ref>-auth-token` | The Supabase session: access and refresh tokens and the user | Supabase Auth, at sign-in, refresh and sign-out |
| `orchestrator.active.v1` | The provider last chosen in the chat | The active provider changes: a pick, a resumed chat's provider, or an open dev session's connected provider |
| `orchestrator.keys.v1` | Keys saved before keys moved to the account; read only to offer moving them | Nothing writes it now; moving or deleting the keys removes it |
| `orchestrator.agentKeys.v1` | ICA server, agent keys per CLI (`claude-code`, `codex`, `opencode`), and `last`: CLI, sign-in, ICA `model`, own-account `loginModel`, and `effort` per sign-in, each per CLI | The dev-mode launcher writes the keys, server, CLI and sign-in; a toolbar model or effort switch, or a change between two frames of the same open session (one typed into Claude Code's pane), writes `model`, `loginModel` and `effort` |
| `orchestrator.models.v2` | Model catalog per provider, with time and the saved key's last four characters and save time | A catalog loads or a model is dropped; connecting also writes it once the key is saved |
| `orchestrator.effort.v1` | Effort levels still offered per provider and model | A model refuses an effort level |
| `orchestrator.noTools.v1` | Models that refused tools | A tools refusal |
| `orchestrator.dark.v1` | The dark-mode flag | Dark mode changes: the sidebar toggle, or switching to a dark-only provider such as Gemini |
| `orchestrator.kgCollapsed.v1` | Whether dev mode's knowledge graph pane is a slim rail (`1`) or expanded (`0`); expanded when absent | The pane's hide or show button |
| `orchestrator.paneLayout.v1` | Dev mode's terminal layout, `grid` or `focus`; the grid when absent ([pane layout](../dev-mode/pane-layout.md)) | The orchestrator's expand button |

## sessionStorage

| Key | Holds |
|---|---|
| `orchestrator.session` | The tab's current chat id, so a reload brings the chat back and keeps saving to the same record; New chat, a sign-out here and deleting the current chat replace it, and resuming a chat sets it to that record's id; it also goes with each tool call as the origin of any change the call creates |

## IndexedDB

Database `orchestrator`, version 1, object store `sessions` keyed by `id`: one record per saved
chat, of kind `chat`, with its turns and Bob's results and an optional `summary`. A save keeps
the stored record's `created`, `repo` and `summary`. The Context page lists, resumes and deletes these
records, and writes a chat's `summary` alone, a model's title and text with the time, leaving
`updated` and `turns` as they are. See [web app, saved chats](../web-app/dashboard-and-context.md)
and [context summaries](../web-app/context-summaries.md).

## Behavior when storage fails

Every read and write is wrapped: a blocked or full storage leaves the app working for the current
page, without persistence. A failed IndexedDB save shows on the composer's saved indicator. With
`sessionStorage` blocked, the chat id is kept in memory until the page reloads.

## Known defects

- `orchestrator.agentKeys.v1`, and `orchestrator.keys.v1` until moved, hold credentials
  unencrypted, readable by any script on the origin; so is the Supabase session. See
  [accounts, sign-in](../accounts/sign-in.md) and [dev mode, workspace](../dev-mode/workspace.md).

These are security-sensitive; route follow-up through the security process.

## See Also

- [server files, ~/.orchestrator](server-files.md) -- the server side's state
- [chat, effort and catalogs](../chat/effort-and-models.md) -- the learned entries
- [web app, chat page](../web-app/home-chat.md) -- the saved indicator
