<!-- title: Bob Task Store Reader -->
<!-- keywords: bob.db, task store, node:sqlite, turn state, BOB_HOME -->
<!-- summary: How dev mode reads Bob's own SQLite task store to get an answer back from Bob's interface. -->
# Bob Task Store Reader

The code comment says Bob's interactive interface prints no machine-readable result, so dev
mode reads the answer from Bob's own SQLite files. The reader opens them read-only.

## Files

| File | Default path |
|---|---|
| Main | `~/.bob/db/bob.db` |
| Second | `~/.bob/dev-db/bob.db` |

Both are read, because runs were seen landing in either (the comment says). `BOB_HOME` replaces
`~/.bob`. A file that is missing is skipped; one that is locked or has another schema is skipped
for that poll.

## Driver

The reader imports `node:sqlite` on first use, so the server still starts on an older Node.
Without it, dev mode fails with a message asking for Node 22.13 or newer.

## Queries

| Function | Reads |
|---|---|
| Task by id | `id`, `status`, `title`, `first_message`, `created_at`, `updated_at` from `tasks`, plus the message count (the same columns as Tasks since) |
| Tasks since | Tasks whose `env` JSON has `workspace` equal to the repo and `created_at` at or after a time, newest first, each with its message count |
| Asked task | The task a prompt went into: among the given ids and the tasks for the workspace created since a time, minus those held by another tab, the one with a `user` message since a time whose text contains the prompt's start. Failing that, a given id with any new `user` message; with no ids given, the one such task with any new `user` message. With ids given, a workspace task is taken only on an exact match, since parallel tabs share a folder. An exact match in either database is preferred |
| Turn state | The task's `status`, `costs`, `last_error`, `updated_at`, and its `messages` since the turn started |

## When a turn is over

- Still working: no message yet, the newest message is not from the assistant, or it carries
  tool calls. The state says so and carries the task's `status`, which the pane uses to tell a
  turn that ended without an answer (see [Bob panes, one run](../dev-mode/bob-panes.md)).
- Failed: the task's `status` is `error` and it was updated after the turn began; the reason is
  `last_error`, or "Bob stopped with an error." when it has none. The state also returns
  `errorName`, the name in `last_error` when that is an object.
- Done: the newest message is an assistant message with no tool calls. Its content is the
  answer. The state also carries the turn's first user message (to check the whole prompt
  arrived), the count of tool messages, and `costs`.

## Known limits

- Table and column names are Bob's internal schema; the comment records them as seen in Bob 2.0.5
  and 2.0.7. A Bob release that changes them would leave panes waiting.
- Bob 2.1.0 opens a task when its interface starts, stores the `user` message and sets the task
  `running` the moment a prompt is submitted, and leaves `first_message` empty until the turn is
  over. So a run finds its task by that message, never by `first_message`.
- Bob 2.1.0 writes a turn's messages at its end, the user message included again, all with one
  timestamp (129 messages in one second, seen on 2026-11-26). So the store shows no progress
  during a turn; only the `running` status does.

## See Also

- [dev mode, Bob panes](../dev-mode/bob-panes.md) -- the caller
- [running Bob, headless](running-bob.md) -- the path that does not need the store
- [runtime files, Bob](../runtime-files/overview.md) -- other files read outside the repo
