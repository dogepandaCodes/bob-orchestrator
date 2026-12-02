<!-- title: Dev Session History -->
<!-- keywords: conversation record, sessions folder, resume, title, excerpt, origin -->
<!-- summary: How dev mode records each orchestrator conversation, titles and excerpts it, reopens it, and links changes to it. -->
# Dev Session History

Every dev-mode conversation that was typed into leaves one small record, kept on disk so the
conversation can be listed, summarized, reopened and tied to the changes it caused. The record
points at the CLI's own conversation; it does not copy it.

## Record

`~/.orchestrator/sessions/<id>.json`, written through a temporary file and a rename:

| Field | Content |
|---|---|
| `id` | `d`, the time in base 36 and four random characters; an id must match `d` and 6 to 24 lowercase letters or digits before any file is touched |
| `kind` | `dev` |
| `repo`, `cli`, `cliName` | Where, which CLI (`claude`, `codex`, `opencode`), its display name |
| `auth` | `{ kind, model, effort }` and for ICA the `gateway`; the key is never stored |
| `conversation` | Claude Code's uuid, Codex's thread id or OpenCode's session id; `null` until known |
| `created`, `updated` | Milliseconds since the epoch |
| `title` | The first user message, or `null` |
| `summary` | `null`, or `{ title, text, at }` saved from the page, written by the chat's model; see [context summaries](../web-app/context-summaries.md) |

The host and the MCP server both write a record. An update reads the file again and merges its
patch, so neither drops the other's fields, and an update of a missing record does nothing.
Records are listed for every repo, newest `updated` first; a file that does not parse is skipped.

## Lifecycle

- Each new conversation, the first start and Enter after the CLI exited, gets an id in the host's
  memory. It reaches the CLI's MCP server copy as `ORCHESTRATOR_SESSION`, in all three CLIs'
  configs. A model or effort switch keeps the conversation and the id.
- The file is written at the first Enter typed into the live orchestrator pane, so a session
  opened and closed without typing leaves nothing. Claude Code's `conversation` is known then.
- Codex's and OpenCode's ids are taken from the [context meter](context-meter.md) reader once it
  finds the thread or session, checked every 2 s while a page watches, and once more at close
  (a forced lookup, not held back by the reader's 5 s pause).
- `updated` moves on Enter at most every 30 s, when the CLI exits, on a model or effort switch
  (which also saves the new `auth` model and effort) and at close.
- The session info carries `record`, the live id, or `null`.
- Deleting a record removes only this file, never the CLI's own data. Nothing deletes records
  by age.

## Titles

A Claude Code record with no title reads its transcript for the first real user message and keeps
the title in the record. Lines of type `user` count when `message.content` is a string or has
`text` blocks; `isMeta` and `isSidechain` lines, `tool_result` blocks, text starting `<command-`
or `<local-command`, and `<system-reminder>` blocks are skipped, and a malformed line is ignored.
Whitespace collapses, and a title over 80 characters becomes 77 plus an ellipsis. Codex and
OpenCode records keep a `null` title.

## Excerpts

The text a model summarizes, by record id: `User:` and `Assistant:` paragraphs in order, at most
12,000 characters, cut to the start and the end around a marker line holding an ellipsis in
square brackets.

| CLI | Source |
|---|---|
| Claude Code | The transcript's user text (rules above) and assistant `text` blocks; `tool_use`, `tool_result` and `thinking` blocks are left out |
| Codex | The thread's rollout file, found by thread id: `response_item` messages by the user or assistant, from `input_text` and `output_text` parts, without messages starting `<environment_context>` or `<user_instructions>`; any mismatch gives no text |
| OpenCode | None |

The security level then applies as for tool results: `restricted` redacts, and `private` blocks
the excerpt, sending no text, when a redaction marker remains. The Context page sends an excerpt
to the chat's model; see [context summaries](../web-app/context-summaries.md).

## Resume

`resume` on opening dev mode names a record. It is refused, with a plain message, when:

| Case | Message |
|---|---|
| No such record | The conversation is no longer in the history |
| Another repo (real paths compared) | `This conversation was in <repo>. Switch to that repo first.` |
| Another CLI | Names the CLI it was in |
| Claude Code's transcript is gone | Claude Code no longer has it |
| A Codex record without a thread id | It has no thread to resume |
| An OpenCode record | `OpenCode conversations can't be resumed yet.` |

Otherwise the first start resumes it: Claude Code with `--resume <uuid>`, Codex with
`codex resume <thread id>`. The session uses the same record, with `updated` and `auth` brought
up to date. Enter after the CLI exits starts a new conversation and a new record.

## Origin link

A change made through `implement_change` stores `origin`, `{ kind, id }` with `kind` `dev` for a
`d` id and `chat` for an `s` id, or `null`. The id comes from the call's
`orchestrator/session` metadata, else `ORCHESTRATOR_SESSION`; a revision keeps the first origin.
The page's chat sends its browser session id with every tool call.

## See Also

- [terminal host, session](terminal-host.md) -- where the record is written and the open route
- [CLIs, conversation on restart](clis.md) -- the flags a resume uses
- [MCP server, page methods](../mcp-server/page-methods.md) -- the methods that list and edit records
- [changes, lifecycle](../changes/lifecycle.md) -- the change record's `origin`
