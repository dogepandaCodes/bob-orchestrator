<!-- title: Bob Panes -->
<!-- keywords: Bob pane, bob chat, auto-approve, paste, turn state, ready check, start-up limit, approval prompt -->
<!-- summary: How a role tab runs Bob's own interface and turns a pasted task into a report. -->
# Bob Panes

Each role tab runs Bob's interactive interface, where the user can watch and type. The
orchestrator's runs arrive in the same session.

## Starting Bob in a tab

```
bob chat --workspace <workspace> --mode <role slug> --max-turns <n> [--resume <task id>] --auto-approve <boundary flags>
```

The boundary flags are the same as a headless run's; see
[Bob roles, running Bob](../bob-roles/running-bob.md). A workspace that redefines an `orch-` slug
is refused. When a session opens, the explorer and verifier tabs start Bob in the repo; the
implementer and reviewer tabs wait for a change's worktree.

Bob 2.1.0 takes about 40 seconds to show its prompt, in any folder and with any Bob setup: its
process is idle most of that time while it calls IBM's `/admin/v1/profile` again and again. The
explorer and verifier pay this when the session opens, so their first task starts at once; the
implementer and reviewer pay it inside their first run, and every tab pays it again for each
fresh agent.

## One run

1. Reuse or restart: the open Bob is reused when it is in the same folder and either nobody has
   asked it anything yet (no message in its tasks), or the run resumes the task it holds.
   Otherwise it is stopped (`SIGTERM`, `SIGKILL` after 4 s), its last screen is scrolled up into
   the history, and it is started again, resuming if asked. Without the scroll, the old prompt
   still on screen passed for the new Bob being ready while it was still starting, so the task
   was typed into a Bob that could not take it.
2. Wait until Bob's screen shows its input box: a rule, the prompt-arrow line (U+276F), a rule, and under it the
   mode footer, whose first line starts with `Orch`. The shape is matched, not the words. A
   narrow pane wraps the footer's columns, and once the context count is long (any resumed
   task) the mode's name itself breaks: `Orchestra` on one line, `or -` on the next. The old
   check looked for `Orchestrator -` whole and never saw a resumed Bob's prompt. The wait ends
   after 3 minutes (a run time cap, if one is set and sooner, ends it first); Bob is then
   stopped, and the run fails saying the prompt didn't show. Cancelling the call also ends it.
3. Paste the task (bracketed paste when the program turned it on, else newlines become spaces;
   Bob 2.1.0 does not turn it on), wait until the end of the task shows on screen, then press
   Enter.
4. Confirm Bob took it: the task that holds it is the one, among the resumed task and the
   tasks this Bob opened for the folder that no other tab holds, with a new user message
   containing the task's first 40 characters. Both are looked at when resuming, because a Bob
   started with `--resume` also opens an empty task of its own. Failing an exact match: the
   resumed task if it has any new user message, or for a fresh task the one such task with a
   new user message at all. Bob stores that message the moment a prompt is submitted. Nothing found within 15 seconds: press Enter
   again if the task is still in the input box, else paste it again; after three tries the run
   fails, saying Bob didn't take the task.
5. Poll the task store every 600 ms until the turn is over; see
   [Bob roles, task store](../bob-roles/task-store.md). Bob 2.1.0 keeps the task `running` for
   the whole turn. Once it has been, a minute of any other status with no answer means the turn
   ended without one (Escape in the tab, say): the run fails with the task id, so the
   orchestrator can continue the same agent with `follow_up`. Each poll also answers any
   approval prompt Bob shows; see [approval prompts](approval-prompts.md).
6. If Bob received less than 95 percent of the task's characters, the answer is set aside with an
   error.

Abort or the role's time limit sends Escape to Bob and fails the run.

No step waits without an end of its own. The orchestrator's CLI may give up on a call without
cancelling it (Claude Code's idle timeout does), and a wait with no end held the run's slot, and
every run queued behind it, until the host stopped.

## Where a run stands

The run reports each stage to the host as one line: starting Bob in the named tab (and whether
it resumes the same agent), giving it the task, Bob working. The host streams these to the MCP
server, which shows them in the orchestrator's CLI as the call's progress; see
[MCP server, progress](../mcp-server/protocol.md).

## Result

The same shape as a headless run, with trace fields `source: "bob"`, `via: "pane"`, `pane` (tab
title), `task_id`, `session_costs`, `context_tokens`, `tool_calls`, `duration_ms`, and
`outside_reads` when a prompt was answered.

## Fallback

The MCP server under the CLI posts each run to the host. If the socket is missing or refuses the
connection, or the host says the session is gone, the server runs the role headless instead and
logs why.

## Security model

- Every pane passes `--auto-approve`; what that flag permits is Bob's behavior and is not shown
  here. The boundary flags still remove execute, MCP, mode switching and delegation, and editing
  for every role but the implementer.
- A call outside the workspace still prompts. During a run the tab approves only reads the
  run's `read_outside` allows and rejects the rest; see [approval prompts](approval-prompts.md).
- Anyone who can type into a pane drives that Bob session directly.

## See Also

- [terminal host, role runs](terminal-host.md) -- tab choice and limits
- [approval prompts](approval-prompts.md) -- reads outside the workspace
- [Bob roles, reports](../bob-roles/reports.md) -- what happens to the answer
- [workspace, panes](workspace.md) -- how the page shows the tabs
