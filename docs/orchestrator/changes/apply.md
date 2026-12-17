<!-- title: Applying and Discarding Changes -->
<!-- keywords: apply_change, applyChange, git apply, approval gate, discard -->
<!-- summary: How a change reaches the user's checkout, the approval gate on the model's apply, and discard. -->
# Applying and Discarding Changes

## Applying

Applying writes the change's diff into the user's checkout with `git apply --whitespace=nowarn`,
as uncommitted edits. Every knowledge-graph page the change touched is recorded for the user's
review; see [knowledge updates](knowledge-updates.md). The record's status then becomes `applied`,
with the written files in `applied` and the number of page records in `knowledgeUpdates`, and
only after that are the worktree and the `orchestrator/<id>` branch removed. A process stopped
mid-cleanup leaves them behind; the server removes such leftovers of finished changes when it
starts. Submodule worktrees are removed first, each in its own repository. An open change whose
worktree is gone can't be applied, reviewed or shown: the error says
so (git alone would say `spawn git ENOENT`), and the change can be discarded.

If the diff no longer applies because lines near its edits changed since the change was cut (the
user's edits, another change applied first), each file is merged with `git merge-file` against the
change's base, and only if every file merges is anything written; `merged` lists the files that
needed it, and `apply_change` says so. The index is left alone (`git apply --3way` would refuse
files with unstaged edits). Lines changed both ways, a file added or deleted on one side and edited
on the other, or a binary edited both ways: nothing is written, and the error says so. Mode
changes aren't carried by a merge. An empty diff cannot be applied.

A change with submodule worktrees is applied per repository: the outer one's part in the user's
checkout, each submodule's part in the user's checkout of that submodule. Every part is checked
(`git apply --check`, else a merge planned) before any is written, so a part that can't go in,
or a submodule no longer checked out, writes nothing anywhere. Its edits stay uncommitted in the
submodule, on whatever commit it has checked out; `inSubmodules` lists them.

A change in a [multi-repo workspace](../repositories/multi-repo.md) is applied the same way, one
part per repository and per submodule of one, each in the user's checkout of it, all checked
before any is written. A repository gone from the workspace stops it with nothing written.
`inRepos` lists each repository's files; the worktrees, the root folder and each repository's
branch are removed after.

## Two ways in

| Caller | Route | Condition |
|---|---|---|
| The page's Apply button | `POST /bob-api/changes/apply` to `orchestrator/applyChange` | The change is `open` |
| The model | The `apply_change` tool | The approval gate below |

## Approval gate for apply_change

The server refuses, writing nothing, when:

- the last implementer round stopped at its turn limit (checked first);
- the change has no review;
- the latest review's verdict is not `approve`, or it has a `blocker` issue;
- the latest review's round is not the change's current round, it recorded no commit, or that
  commit is not the worktree's commit now (the change moved after the approval).

On success the trace has `source: "git"`, `change_id`, `round`, `change_status: "applied"` and
`files`, and the text names the files and says they are uncommitted. When the apply recorded
knowledge-graph pages, the text adds a sentence saying N page(s) are highlighted until the user
approves them. Edits in a submodule add one saying they are committed in that repository, on a
branch of it, and reach other repositories through a pull request there; the git tools act on
the outer repository only. In a multi-repo workspace the text names each repository's edits and
says to commit each with the git tools' `repository` set to its folder name.

## Discarding

`orchestrator/discardChange` (the page's Discard button) removes the worktree and branch and
sets status `discarded`. Removal uses `git worktree remove --force`; if that fails, the folder
is deleted and `git worktree prune` runs. There is no discard tool for the model.

## Known limits

- The page's Apply button applies an open change whether or not it was reviewed or approved.
- Applied edits are not committed; the user reads and commits them.

## See Also

- [lifecycle, worktree](lifecycle.md) -- how a change is made
- [team tools, change tools](../team-tools/change-tools.md) -- review verdicts and hints
- [bridge, routes](../bridge/routes.md) -- the page's routes
