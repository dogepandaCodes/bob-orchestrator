<!-- title: Context Summaries -->
<!-- keywords: summaries, summarizer, Summarize again, Private mode, excerpt -->
<!-- summary: The Context page has the chat's model title and summarize conversations; what is sent, stored, skipped and shown. -->
# Context Summaries

The Context page asks the model the chat has selected for a short title and summary of each
conversation, browser chats and dev conversations alike, and saves them so the next visit does
not redo them. The list itself is described in [dashboard, context](dashboard-and-context.md).

## Who writes them

The active provider and its resolved model, as the chat page has them. The request is the same
kind as a skill draft (see [Bob roles, skills](../bob-roles/skills.md)): one request per
conversation through the provider's adapter, with no tools and no effort, and the streamed text
is collected whole. Nothing is sent to any other model.

With no summarizer (signed out, no active provider, no key or no model), nothing is summarized,
rows keep the titles they have, and a muted line reads "Connect a model to summarize
conversations." Every `Summarize again` button is then disabled. The line waits until the
sign-in check is over and, when signed in, the account's saved keys have loaded, so it does not
flash while they load.

## What is sent

| Row | Text |
|---|---|
| Chat | The user and assistant text of the turns in order, as `User:` and `Assistant:` paragraphs. Bob's results (facts) and failed replies are left out. The security level does not apply: it is the text already sent to the chat's model |
| Dev | The server's excerpt of the conversation, which the security level has already filtered: Restricted redacts, and Private sends no text (see [dev session history](../dev-mode/session-history.md)) |

Both are cut to 12,000 characters the same way: the start and the end, around a marker line
holding an ellipsis in square brackets. The system prompt asks for only a JSON object,
`{"title": "...", "summary": "..."}`: a title of at most 60 characters naming the task, and one or
two sentences of at most 300 characters on what was asked, what was found or changed, and where it
was left.

The reply's first balanced JSON object is read. When there is none, or it has neither field, the
first non-empty line is the title and the other lines are the text (code fence lines are ignored).
The title is cut to 80 characters and the text to 600. A reply with no title is a failure.

## When

Once both lists have loaded, the saved keys have loaded, the dev status is known (it says which dev
conversation is open), and a summarizer exists, the page summarizes every row that has no summary,
or whose `updated` is later than the summary's `at`. Nothing is requested or counted before then:

- Newest first, one at a time, and at most 10 requests to the model per visit.
- Leaving the page stops the run and aborts the request in flight.
- No row is tried twice in a visit, whatever came of it. A try cut short by leaving the page or
  by the model going away is not counted.

| Skipped | Why |
|---|---|
| Updated in the last 60 seconds | It may still be going on |
| The dev conversation open now | It is still being written |
| A chat with no user turn | Nothing was asked |
| A dev row with no text | OpenCode, an unreadable transcript, a Codex format that does not match; not retried in the visit |
| A dev row under Private | The server holds its text back; the row shows a muted "Summaries are off in Private mode" |

A skipped or blocked row costs no model request and does not count toward the 10.

## Where it is kept

- **Chat.** Only the stored record's `summary` is written: `title`, `text` and `at`, the time of
  the write. `updated`, `turns` and every other field stay as they are, and no turn list is
  marked as stored. A record deleted meanwhile is left deleted. See
  [browser storage](../runtime-files/browser-storage.md).
- **Dev.** The summary is saved through the server, which trims it to 80 and 600 characters, stamps
  `at` and leaves `updated` alone (see [page methods](../mcp-server/page-methods.md)).

The row changes in place, and search matches its new title and text.

## Row states

| State | The row shows |
|---|---|
| Waiting | Its title as before, until its turn |
| Summarizing | The footer "Summarizing" with an ellipsis, and two pulsing bars in place of the summary |
| Done | The summary's title, and its text under it |
| Failed | The row as it was; the error is the row's tooltip, and no page error appears |
| Blocked | The muted Private mode note |

A row with a summary has a `Summarize again` button, disabled while that row is summarizing or
with no summarizer. It runs the same steps for that row at once, skips the recency and visit limits,
clears the row's earlier error and note, and reports a dev row with no text as an error tooltip.

## See Also

- [dashboard, context](dashboard-and-context.md) -- the list, resume and delete
- [dev session history](../dev-mode/session-history.md) -- the excerpt and the record's summary
- [Bob roles, skills](../bob-roles/skills.md) -- the other one-off model request
- [chat, providers](../chat/providers.md) -- the adapters that stream the request
