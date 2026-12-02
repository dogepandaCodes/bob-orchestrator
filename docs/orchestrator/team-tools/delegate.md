<!-- title: Delegate Tool -->
<!-- keywords: delegate, explorer, verifier, follow_up, read_outside, citations -->
<!-- summary: How delegate hands one task to a read-only explorer or verifier and checks its citations. -->
# Delegate Tool

`delegate` gives one self-contained task to a Bob agent that works read-only in the current repo.
It is offered only when Bob is installed.

## Arguments

| Argument | Required | Rule |
|---|---|---|
| `role` | yes | `explorer` or `verifier`; anything else fails with `-32602` |
| `task` | yes | Non-empty text; the agent does not see the conversation |
| `follow_up` | no | A `task_id` from an earlier result: 8 to 64 letters, digits or hyphens; continues that agent |
| `read_outside` | no | Up to 20 absolute (or `~/`) folders or files outside the repo this run may read; see [approval prompts](../dev-mode/approval-prompts.md) |

## What happens

1. The role modes are installed or refreshed in Bob's plugin folder.
2. In dev mode the run goes to that role's terminal pane; otherwise the server starts a
   headless Bob run in the repo root. If the role's pane is gone, the run falls back to a
   headless run and logs `Running the <role> without a pane.` See
   [Bob roles, running Bob](../bob-roles/running-bob.md).
3. The agent's answer is parsed as a JSON report; see [Bob roles, reports](../bob-roles/reports.md).
4. Every citation in the report is checked against the repository's files.
5. The result is the rendered report plus the `task_id`; the trace carries `role`, `task_id`,
   Bob's cost figures, and the citation counts `cited` and `verified`. A line after the report
   names what Bob asked for and was refused, or says `read_outside` wasn't honoured because the
   run had no pane.

Several `delegate` calls in one model turn run at once. The server allows `BOB_MAX_PARALLEL`
Bob runs at a time (default `3`); later ones wait their turn.

## Turn limit

A role that reaches its turn limit fails with a message naming its `task_id`; calling `delegate`
again with that `follow_up` continues the same agent with what it has read.

## Roles

| Role | Asked to | Report |
|---|---|---|
| `explorer` | Find and explain code | A summary and findings with evidence |
| `verifier` | Rule each claim confirmed, refuted or unclear | One result per claim with evidence |

The tool description tells the model a call takes 15 to 60 seconds; that figure is a description,
not a limit the code enforces. Each role's own turn and time limits are in
[Bob roles, modes](../bob-roles/role-modes.md).

## Citations

A citation that does not hold up is marked in the rendered report; the trace's `verified` is
lower than `cited`, and the page shows how many citations did not hold. A citation into a
protected file is reported as not checked.

## See Also

- [change tools, implement, review](change-tools.md) -- the roles that change code
- [Bob roles, reports](../bob-roles/reports.md) -- report format and citation checks
- [playbook, team lead](playbook.md) -- when to delegate and how to split work
