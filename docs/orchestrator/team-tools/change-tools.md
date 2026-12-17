<!-- title: Change Tools -->
<!-- keywords: implement_change, review_change, apply_change, show_change, change_id, rounds -->
<!-- summary: The tools that make, review, apply and show a code change, and when each is offered. -->
# Change Tools

`implement_change`, `review_change` and `apply_change` are offered only when Bob is installed and
the current repo is inside a git repository or is a
[multi-repo workspace](../repositories/multi-repo.md); `show_change` needs only the latter. Both
conditions are checked on every `tools/list`.

## implement_change

| Argument | Required | Meaning |
|---|---|---|
| `task` | yes | What to change and why; on a revision, the issues to address |
| `change_id` | no | Revise this open change instead of starting a new one |
| `read_outside` | no | Folders or files outside the worktree this run may read; see [approval prompts](../dev-mode/approval-prompts.md) |

1. A new change cuts a git worktree from the user's working state; a revision reopens the
   change, which must still be `open`.
2. The implementer runs in the worktree, resuming its earlier Bob task on a revision.
3. Whatever it left is committed as `Implementer round <n>`.
4. The result is the implementer's report, the knowledge-graph coverage line when the repo has a
   graph, git's list of the changed files (each with lines added and removed, up to 80, then a
   count), and a pointer to `review_change`. With an empty diff, the last line instead says "The
   Implementer changed nothing; read its notes above." The diff itself comes along only when it
   is at most 6,000 characters; a longer one is left out with a line naming `show_change`. The
   team lead's context is for leading: it checks the report against git's list and its plan,
   the reviewer reads every line (given the diff, cut at 60,000 characters), and the user sees
   the diff in the app. A whole diff also overran the team lead's tool-result limit; see
   [MCP protocol](../mcp-server/protocol.md).

In a multi-repo workspace the first-round task says the workspace is a copy of the user's
repositories side by side, named, and that only files inside them are part of the change; the
result adds a line naming files left outside them, which no apply carries. The reviewer's first
prompt names the repositories too.

With a knowledge graph, the first-round task also tells the implementer to update the pages
that describe the code it changes; see [changes, knowledge updates](../changes/knowledge-updates.md).

If the implementer reaches a turn limit (only with `ORCHESTRATOR_MAX_TURNS` set), the round is still committed and recorded with
`stopped`, the change and its Bob task are kept, and the result says to call `implement_change`
again with the same `change_id`; that round tells the same agent to continue where it stopped.
Until a round finishes, `review_change` and `apply_change` refuse the change. A reviewer that
reaches its limit is kept too (`reviewStopped`), and the next `review_change` asks it to finish.

If the first round fails any other way, the new change is discarded. The trace adds `change_id`, `round`,
`files`, `insertions` and `deletions`. A line names what Bob asked for and was refused.

## review_change

| Argument | Required | Meaning |
|---|---|---|
| `change_id` | yes | The change to review |
| `focus` | no | Something specific to scrutinize |
| `read_outside` | no | As for `implement_change` |

- An empty diff fails: there is nothing to review.
- The first review is given the task and the diff; later ones resume the same reviewer with the
  feedback the implementer was given and ask it to check its earlier issues.
- With a knowledge graph, the prompt adds the coverage line and treats a stale or contradicting
  page as a major issue.
- The review is recorded with its round, the worktree commit it saw, the verdict, and its counts
  of `blocker`, `major` and `minor` issues.
- The result ends with the next step: `apply_change` when the verdict is `approve` with no
  blocker, otherwise `implement_change` with the issues.
- The trace adds `change_id`, `round`, `verdict`, `cited` and `verified`.

## apply_change

`change_id` is required. It writes the change into the user's checkout as uncommitted edits, but
only when the latest review approved exactly the current version. See
[changes, apply](../changes/apply.md) for every refusal. The result says how many knowledge-graph
pages it highlighted for the user's review.

## show_change

`change_id` is required; `files` (paths as the change lists them, or folders) and `part` (from 1)
are optional. It reads an open change's diff from its worktree with git, all of it or only those
files, in parts of at most 40,000 characters cut at line ends, each headed with the file count,
lines added and removed, and `part n of m`, and ending with the call for the next part. Named
files the change doesn't touch are listed as such. No Bob agent runs. An applied change has no
worktree left; the error says its edits are in the user's files. Offered wherever the other
change tools are, with or without Bob.

## See Also

- [changes, lifecycle](../changes/overview.md) -- worktrees, records, apply and discard
- [Bob roles, modes](../bob-roles/role-modes.md) -- what the implementer and reviewer may do
- [playbook, team lead](playbook.md) -- the order the model is told to follow
- [git tools](git-tools.md) -- committing, pushing and opening a pull request when the user asks
