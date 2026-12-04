<!-- title: Orchestrator Context Meter -->
<!-- keywords: context window, tokens used, status line, token_count, opencode.db, models.dev -->
<!-- summary: How the orchestrator's tab shows how full its context window is, and where each CLI's count comes from. -->
# Orchestrator Context Meter

The orchestrator pane's header shows how full the CLI's context window is, as the CLI itself
counts it: `Context`, a bar, `<used> / <window>` and `<n>% left`. The terminal host reads the
count; the page only draws it.

## Where each count comes from

| CLI | Source | Used | Window |
|---|---|---|---|
| Claude Code | Its status-line input, saved by the command dev mode gives it | `context_window.total_input_tokens` | `context_window.context_window_size` |
| Codex | The thread's rollout file (`rollout_path` in `state_N.sqlite`): the newest `token_count` event | `info.last_token_usage.total_tokens` | `info.model_context_window` |
| OpenCode | `opencode.db`: the newest answer in the session for this folder updated since the CLI started | `tokens.total`, else the sum of its parts | `limit.context` from OpenCode's models.dev cache, `~/.cache/opencode/models.json` |

- Claude Code: `invocation` writes `claude-settings.json` with a `statusLine` command, passed with
  `--settings` for that run only. Claude Code runs the command whenever its count changes; the
  command saves its input to `context/claude-<conversation id>.json` under
  `~/.orchestrator/hacker/cli` and prints nothing, so no status line is drawn. The numbers are
  the ones Claude Code uses itself, so the window follows the model (1,000,000 tokens for
  `claude-sonnet-5-5`).
- Codex: the thread is the conversation's id when known, else the newest thread in this repo
  from the session's provider (`ica`, or `openai` for an own sign-in) created since the CLI
  started. It is looked up again every 5 seconds until it exists. The rollout is searched from
  its end: the last 256 KiB, then 4 MiB, then the whole file.
- OpenCode: the cache is searched for the model id under `anthropic`, `openai` and `google`
  first, then any provider. ICA-only names such as `gemini-pro-ica` are not there, so the window
  stays unknown.

## Reading and sending

- Every 2 seconds, while a page is connected and no model switch is under way, the host reads
  the count. A file is parsed again only when its size or time changed; for OpenCode the key also
  holds the database's write-ahead log.
- A changed reading is stored as the session's `context` (`{ used, window, model }`) and sent
  with the next `session` frame. A failed read is skipped.
- A new conversation clears the reading and deletes the previous Claude Code file. A model
  switch keeps both, since the conversation carries over. Closing the session deletes the file.
- The Codex and OpenCode readers also keep the id of the thread or session they found. The host
  saves it in the conversation's history record when a read finds it, and at close looks once
  more, even within 5 seconds of an empty Codex lookup; see [session history](session-history.md).
  The Codex reader also exposes its thread's rollout path (`rolloutPath`) for tracking typed model
  and effort changes. Claude Code's id is known up front.

## On the page

| Reading | Shows |
|---|---|
| None yet | Nothing. Codex and OpenCode have none until the first answer |
| Window known | Bar and text; grey below 70% used, amber from 70%, red from 90% |
| Window unknown | `Context <used> used` |

Counts read as `950`, `9.5k`, `160k`, `1M`, `1.05M`. The tooltip gives exact numbers, the model,
and that typing `/compact` in the pane makes room.

## Known gaps

- Codex and OpenCode readings depend on their own file formats, which have no documented
  contract; a changed format reads as no reading.
- A Codex thread is told apart from the user's own Codex sessions in the same repo only by
  provider and start time.

## See Also

- [CLIs, start flags](clis.md) -- the `--settings` flag among Claude Code's others
- [terminal host, session](terminal-host.md) -- the session object and its frames
- [session history, record](session-history.md) -- where the conversation ids found here are kept
- [workspace, layout](workspace.md) -- where the orchestrator pane sits
