<!-- title: Chat Page -->
<!-- keywords: chat page, composer, traces, served model, saved chats -->
<!-- summary: What the chat page shows: composer controls, replies with Bob traces, model checks, and autosave. -->
# Chat Page

## Empty states

- Signed out: "Sign in to chat" with a Sign in button, and the Dev mode switch. While the stored
  session is being checked, the page stays blank.
- Signed in, connections loading: "Loading your connections...".
- No provider connected: "Connect via ICA" and "Connect an AI" buttons, and the Dev mode switch.
- Connected but no turns: the provider's badge and an invitation to ask.

## Composer

| Control | Does |
|---|---|
| Text box | Grows with its content up to 160 px; Enter sends, Shift+Enter adds a newline; while a reply streams, Send becomes a Stop button |
| Model selector | The active provider's catalog; disabled while a reply streams |
| Effort selector | Shown only when the model accepts effort levels; disabled while a reply streams |
| Account dial | Switches provider: a click, or a press that moves 6 px or less, switches to the pressed badge; a longer horizontal drag steps from the pressed badge, one per 44 px, within the connected list, and release commits. A cancelled touch switches nothing. While a reply streams the badges are dimmed and a click does nothing; hovering shows "Wait for the reply to finish" |
| New chat | Shown once the chat has turns; clears the chat and starts a new saved record; disabled while a reply streams |
| Dev mode switch | Opens the dev-mode launcher, and is disabled when no coding CLI is installed; once a provider is connected, the launcher starts the session on the model and effort picked here when they apply to the CLI; see [dev mode, workspace](../dev-mode/workspace.md) |
| Repo | The folder Bob works in; opens the Bob page |
| Saved indicator | Whether the last autosave worked |

When the session ends with a thread on screen, the text box gives way to a bar saying so, with
Sign in; the thread stays. See [accounts, sign-in](../accounts/sign-in.md).

## Replies

Each reply interleaves its text with a trace for every tool call, placed where the call happened.
While the reply waits on the model, not on Bob, "Thinking" dots show. A failed reply is an error
card, and notes (such as a refused effort level) are small italic lines. With Gemini active, a
glow tints the page.

| Trace part | Content |
|---|---|
| Label | The Bob role (from the trace, the tool, or `delegate`'s `role`) or the tool name; a role above round 1 adds `round <n>` |
| Task | The call's task, or `change <id>` |
| Outcome | `approved` or `changes requested`; `+<n> -<m> in <k> files`, or `no changes` when the implementer touched no files; citations checked or how many did not hold; `applied to your files` |
| State | `running...`, `stopped`, or who answered (Bob, scanner, git, or `docs` for the knowledge graph), failure, duration |
| Opened | Arguments, the exact result the model saw, security level, redactions, a blocked flag, Bob's tool-call count, tokens and cost (`so far` in later rounds), and task id |

The latest trace of each change carries its actions: Apply to my files and Discard while it is
open, or a line saying it was applied or discarded. Discard takes two clicks; the first shows
`Discard for good?`. See [changes, apply](../changes/apply.md).

## Model check

Under each reply: the model asked for, with a check mark when the response named the same model,
"unconfirmed" when it named none, or "asked for <x> - answered by <y>" (amber) when it named
another; then effort, tokens in and out, and cached tokens. While the reply streams and no model
is named yet, only the model name shows; "unconfirmed" appears once the stream ends.

## Autosave

The conversation is saved to the browser 400 ms after each change, as a record of kind `chat`
under the tab's current session id, read when the change happens, with a title from the first
question, the providers used in order, and the repo. A title above 80 characters is cut to 77
plus an ellipsis. Nothing is saved while the chat is empty. A save that is still waiting is
written at once, under the id it belonged to, when the chat is cleared or replaced, when the chat
page is left, and when the browser fires `pagehide` (a reload or a closed tab). So one chat's
turns never go under another's id. See [dashboard, context](dashboard-and-context.md) for where
it is stored.

A save keeps the stored record's `created`, `repo` and `summary`. Turns restored from a record, or
already written, are not saved again, so viewing or resuming a chat does not change its `updated`
or `repo`; only a change after that does. After a reload, the app reads the record under the
tab's id and, if the chat is still empty, puts its turns back on screen; a call that was in
flight when it was saved shows as stopped. The next message continues that record. A sign-out
here, which clears the chat, also gives the tab a new id.

## New chat

The button clears the thread and gives the tab a new session id, so the next message starts a new
record and the old chat stays saved and listed on the Context page.
Resuming a chat from that page puts its turns on the thread and makes its id the tab's.

## Resuming a dev conversation

The Context page can ask the chat page to reopen a dev conversation. Once the host's status is
known: when the open dev session is that conversation, the workspace shows it; when another session
is open, a dialog asks "Close the current dev session?", saying its orchestrator and agents will be
stopped and its transcript kept. Otherwise, if the conversation's repo differs from Bob's, the page
switches Bob to it; when the switch fails, its error stays on screen and the conversation is not
opened. The conversation reopens directly under the transition overlay using stored credentials, or
opens the launcher if sign-in is needed. Signed out, sign-in comes first; see [dev mode, workspace](../dev-mode/workspace.md).

Cancel, a click outside the dialog, or Escape closes it and leaves the open session as it is.
`Close and resume` fades out the confirm dialog and old workspace under the transition overlay while
the session closes and the conversation reopens. If the close fails, its error shows on the workspace
toolbar and the conversation is not reopened.

## See Also

- [chat, turn loop](../chat/turn-loop.md) -- how a reply is produced
- [Bob roles, reports](../bob-roles/reports.md) -- what a trace's result holds
- [shell, providers](shell-and-navigation.md) -- switching providers mid-thread
