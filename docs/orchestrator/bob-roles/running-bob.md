<!-- title: Running Bob -->
<!-- keywords: bob run, boundary flags, disable-tool-groups, BOB_MAX_PARALLEL, shadowed modes -->
<!-- summary: How the MCP server starts one headless Bob run, the flags that bound it, and the run queue. -->
# Running Bob

Every role call outside dev mode is one headless Bob run.

## Command

The server runs `BOB_BIN` (default `bob`) with no shell, except on Windows, where npm's
`bob.cmd` can only start through `cmd.exe`, its arguments quoted:

```
bob run --format json --workspace <workspace> --mode <role slug> --max-turns <n> [--resume <task id>] <boundary flags>
```

- The working directory is the workspace; the prompt is written to stdin, not passed in argv.
- `--resume` continues an earlier task: a `follow_up`, or a change's implementer or reviewer.
- A run is killed with `SIGTERM` when the caller aborts or the role's time limit passes; on Windows
  its whole process tree is ended (`taskkill /T /F`).
- stdout is kept up to 4 MiB and stderr up to 64,000 characters.

## Boundary flags

Every run, headless or in a dev-mode pane, gets the same flags:

| Flag | Value |
|---|---|
| `--disable-tool-groups` | `execute`, `mcp`, `mode`, `subtask`, `subagent`, `workflow` always; `edit` for every role but the implementer; `skill` unless the roles-use-skills switch is on |
| `--disable-mcp` | Always |
| `--disable-subagents` | Always |

The code comment says these flags, not the role modes, are the hard limit, because headless Bob
pre-approves the tools it calls; that is Bob's behavior and is not shown in this repository.

## Result

The server tries the whole trimmed stdout first, then each line from last to first. A candidate
must start with `{`, parse as JSON and have `type: "result"`. Success needs exit code 0,
`status: "success"` and a string `last_message`: the text is `last_message`, the task id is
`stats.task_id` (or the resumed id), and the trace gets `source: "bob"`, Bob's `stats` and
`wall_ms`.

Otherwise the error is prefixed `Bob: `. The result's `last_message` is used only when its
`status` is `error`; if not, the last stderr line, the last stdout line or the exit code. A
missing binary is reported as Bob Shell not being installed.

A run that exits without a success result fails with `taskId` and a `turnLimit` flag, true when
Bob stopped at its turn limit. For a `turnLimit` failure with a task id, `delegate` tells the
caller to continue with `follow_up`. The time cap fails separately with "Bob did not answer
within N s"; that failure, like a spawn error, carries neither.

## Availability

Bob counts as installed when `BOB_BIN` names an existing file, or when no `BOB_BIN` is set and a
`bob` file exists in a `PATH` folder (on Windows, `bob` with one of the PATHEXT extensions, such as
`bob.cmd`). The check does not run Bob. Without it, `tools/list` drops
`delegate` and the change tools. `tools/list` also drops the change tools when the repository is
not under git. The status report gives the Bob version and whether `BOB_API_KEY` is set.

A Bob run inherits the `BOB_API_KEY` of the process that starts it: a headless run, that of the MCP
server; a dev-mode pane, that of the terminal host. A key changed in the user's shell profile
reaches the desktop app when dev mode opens, which re-reads the login shell, and the terminal host
is replaced when its key differs and no session is open; see [processes](../architecture/processes.md).

## Queue

At most `BOB_MAX_PARALLEL` runs (default `3`) run at once in one server process; the rest wait in
order. A caller that aborts while waiting leaves the queue.

Dev-mode panes run `bob chat ... --auto-approve` with the same boundary flags. They queue
separately in the terminal host, with the same `BOB_MAX_PARALLEL` default of `3`. The headless
queue does not cover panes.

A headless run cannot read outside its workspace: Bob cancels any such call itself unless the
user's global settings enable it per tool group. A tool's `read_outside` is honoured only in
panes; see [dev mode, approval prompts](../dev-mode/approval-prompts.md).

## Shadowed role modes

Before a run, the server reads the workspace's `.bob/custom_modes.yaml` and each
`.bob/plugins/<name>/custom_modes.yaml`. If any defines a slug starting `orch-`, the run is
refused with a message to rename it, so a repository cannot replace a role's prompt.

## See Also

- [role modes, slugs, limits](role-modes.md) -- what each role is allowed and how long it runs
- [reports, citations](reports.md) -- how the answer is read
- [dev mode, Bob panes](../dev-mode/bob-panes.md) -- the same run in a terminal
