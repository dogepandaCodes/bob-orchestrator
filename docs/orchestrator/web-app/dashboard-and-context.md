<!-- title: Dashboard, Context and Saved Chats -->
<!-- keywords: dashboard, connect dialog, context page, saved chats, IndexedDB -->
<!-- summary: The Dashboard and Context pages, the connect dialogs, and how chats are saved, listed, resumed and deleted. -->
# Dashboard, Context and Saved Chats

## Dashboard

- The active account selector (it reads "None selected" with no active provider), "Connect via
  ICA" and "Connect AI" buttons, and a card per connected provider. While a reply streams, the
  menu's other providers are dimmed, show "Wait for the reply to finish" and do nothing when
  chosen; the menu stays open, and the active provider's item behaves as usual.
- Every card shows the provider name, "Connected" and, for ICA, the server. It shows no plan name.
- An ICA-connected card shows no usage bars. It links to that server's usage page with "View
  usage in ICA", which opens ICA's Settings > Usage.
- Any other card shows usage rows taken from sample data built into the app, not from the
  provider. Clicking a row expands its reset text. A bar turns amber at 60% and red at 85%.
- Opening a card shows twelve dots and the key's last four characters, a note that the key is
  saved to the account, and a Disconnect button. Signed out, the page has no cards and says so.

## Connect dialogs

| Dialog | Checks the key by | Saves to the account |
|---|---|---|
| Connect an AI | Listing models through the server; a key under 8 characters is not sent. An Anthropic key that needs a workspace reveals a workspace field | One provider's key, and its catalog in the cache |
| Connect via ICA | Listing the gateway's catalog and sorting it into providers; see [chat, ICA](../chat/ica.md) | The key for every provider with models |

Both open only when signed in; signed out, the sign-in dialog comes first. A failed save shows in
the dialog, and a key that lists no usable models is refused. See
[accounts, key store](../accounts/key-store.md).

- Connect an AI: an "organization-scoped key" link reveals the Workspace ID field by hand.
- Connect via ICA needs a Base API URL and a key of 8 or more characters. It names the direct
  connections it replaces. After connecting it shows each provider's model count, the total the
  key can see, and any provider with no model.

## Context page

The page lists every conversation, newest `updated` first: the chats saved in this browser, and
the dev conversations the server keeps (see [dev session history](../dev-mode/session-history.md)).
Both lists load when the page opens. When the dev list fails, with the bridge or server down,
the chats still show under a small muted note; a failed chat read gets a note too. With no
conversation it says "No conversations yet."; a search with no match says so. The search box
matches the title, the summary text and the repo name.

| Part | Chat row | Dev row |
|---|---|---|
| Title | The summary's title, else the chat's | The summary's title, else the first message, else the CLI name, a middle dot, then the repo name |
| Summary | Its text when the record has one; no line otherwise | Same |
| Badge | `Chat` | `Dev` |
| Details | Repo name, time since `updated`, message count, Bob calls, Bob tokens (hidden at 0) | Repo name, time since `updated` |
| Right side | The provider trail, oldest to latest | The CLI's mark, as the dev toolbar shows it, and the model's readable name, else its id |
| Changes | A line such as "2 changes - 1 applied" for the changes the conversation led to | Same |

A model writes the titles and summaries when the page opens, and a row can have one written again;
see [context summaries](context-summaries.md). With no model connected, rows keep their own titles.

**Resume.** A chat row stops any reply streaming, puts the record's turns on screen, makes its id the
tab's id, goes to the chat page, and switches to the trail's last provider if it is connected, without
the confirm or the streaming lock; while a signed-in user's connections load, it waits for them. A
call in flight when the chat was saved shows as stopped, and resuming leaves `updated` alone. A dev
row reopens directly, or asks for sign-in; see [dev workspace, resume](../dev-mode/workspace.md).
A row the host cannot reopen has Resume disabled: "OpenCode conversations can't be resumed yet",
"Claude Code no longer has this conversation", or that the CLI has no conversation to resume.

**Delete.** Two clicks; the first reads `Delete for good?`. A chat row deletes its record from the
browser; when it is the tab's current chat, the chat on screen clears and the tab's id changes. A
dev row removes only the app's record for it; its tooltip says the CLI's own transcript is kept.
Delete is disabled for the record of the dev session open now.

## Saved chats

| Item | Value |
|---|---|
| Database | IndexedDB `orchestrator`, version 1, object store `sessions`, key `id` |
| Record | `id`, `kind` (`chat`), `title`, `created`, `updated`, `trail` (providers in order), `repo` (`path`, `name`), `summary` (`null`, or `title`, `text`, `at`), `turns` (with facts) |
| Tab id | `sessionStorage` key `orchestrator.session`; a reload of the tab keeps the id; it also goes with each tool call as the origin of any change the call creates |
| Id | `s` followed by the time in base 36 and four random characters |

A save of an id that already has a record keeps that record's `created`, `repo` and `summary`, so
autosave never wipes them. The tab gets a new id from New chat, from a sign-out here and from
deleting the current chat, and takes a resumed chat's id. After a reload the saved turns come
back and saving continues under the same id; see [chat page, autosave](home-chat.md). When
`sessionStorage` is blocked, the id is kept in memory until the page reloads. A summary is written
alone, leaving `updated` and `turns` as they are.

Keys never enter a saved chat.

## Known gaps

- Non-ICA usage bars on the Dashboard are sample data.
- The sample data's `plan` and `keyMask` fields are never rendered.

## See Also

- [chat page, autosave](home-chat.md) -- when a chat is saved
- [context summaries](context-summaries.md) -- how titles and summaries are written
- [dev workspace, resume](../dev-mode/workspace.md) -- reopening a dev conversation
- [chat, keys](../chat/keys.md) -- where credentials are stored
- [runtime files, browser storage](../runtime-files/overview.md) -- every storage key
