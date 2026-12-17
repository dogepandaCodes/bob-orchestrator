<!-- title: Change Lifecycle -->
<!-- keywords: change, worktree, working state, rounds, change record -->
<!-- summary: How a change gets its own git worktree, records each round, and is listed. -->
# Change Lifecycle

A change is the implementer's work on one task, kept in a git worktree of its own until it is
applied or discarded. Records live on disk, so every server copy sees the same changes.

## Creating a change

1. The repo's top level comes from `git rev-parse --show-toplevel`. Outside a repository, a
   [multi-repo workspace](../repositories/multi-repo.md) gets a change of its own kind (below);
   any other folder fails.
2. The base is a commit of the whole working state: `HEAD`'s tree, staged and unstaged edits,
   and untracked files git does not ignore. It is built with `git add -A` into a temporary index
   file (`GIT_INDEX_FILE`), `git write-tree` and `git commit-tree`, so the user's checkout and
   staging area stay as they are. With nothing different the base is `HEAD`; in a repository
   with no commits it has no parent.
3. The id is `c` followed by the time in base 36 and four random characters.
4. `git worktree add -q -b orchestrator/<id> <worktree> <base>` creates the copy under
   `~/.orchestrator/worktrees/<id>`.
5. Each submodule the user has checked out (from `git submodule status`, not nested ones) gets
   a worktree of its own at its path in the copy, `git worktree add --detach`, run in the user's
   checkout of it, at a commit of that checkout's working state built as in step 2. A new
   worktree's submodules are otherwise empty folders, so a knowledge graph kept in a shared docs
   submodule (`sc-dev-docs`) would be missing. One that fails is left empty and logged.
6. If any symlink in the copy or a submodule worktree points outside it, the worktrees and branch
   are removed and the change is refused, since edits could escape the copy.
7. The implementer's workspace is the folder in the copy that matches where the server is
   pointed (a subfolder of the repo stays a subfolder).

Ignored files are not carried into the copy.

## In a multi-repo workspace

The worktree root is a plain folder. Each repository gets steps 2, 4 and 5 at
`<root>/<folder name>`, its own `orchestrator/<id>` branch in its own repository; one that fails
removes what was made. Step 6 covers every worktree, and the implementer's workspace is the root.
The record's `repo` is the workspace itself, and `repos` holds `{ path, worktree, base, subs }` per
repository (`path` its folder name) instead of the top-level `base` and `subs`. Rounds, diffs and
heads go through each repository and its submodules in order, paths prefixed with the folder name
(`cli/cmd/logon.go`). `strayFiles` names what the implementer left in the root outside them.

## Rounds

After each implementer run, everything in the worktree but its submodule paths is staged and, if
anything changed, committed as `Implementer round <n>` with the identity `Orchestrator` and
`--no-verify`; each submodule worktree likewise, in its own repository. The change's diff is
`git diff --binary <base> HEAD` in the worktree, then each submodule worktree's against its own
base, its paths prefixed with the submodule's path, with a per-file line count. A review's
`head` is the worktree's commit, followed by each submodule worktree's, comma-separated.
Every git command here except the top-level lookup passes `core.hooksPath=/dev/null`, so the
repository's hooks do not run on its behalf.

## Record

`~/.orchestrator/changes/<id>.json`, written through a temporary file and a rename:

| Field | Content |
|---|---|
| `id`, `branch`, `base` | Identity, branch name, base commit |
| `subs` | `{ path, worktree, base }` per submodule worktree |
| `repos` | In a multi-repo workspace: `{ path, worktree, base, subs }` per repository |
| `repo`, `workspace`, `worktree` | Repo top level, the implementer's folder, the worktree root |
| `task` | The original task |
| `status` | `open`, `applied` or `discarded` |
| `created`, `updated` | ISO timestamps |
| `origin` | `{ kind, id }` of the conversation that asked for it, `kind` being `chat` (an `s` id) or `dev` (a `d` id), or `null`; a revision keeps it |
| `rounds` | `{ round, at, feedback, summary }` per implementer round; a round stopped at the turn limit also has `stopped: "turn limit"` and `summary: null` |
| `reviews` | `{ round, head, at, verdict, blocker, major, minor }` per review |
| `implementerTask`, `reviewerTask` | Bob task ids to resume |
| `reviewStopped` | `true` when the reviewer stopped at its turn limit; cleared by the next finished review |
| `applied` | Files written, once applied |
| `knowledgeUpdates` | How many knowledge-graph page records the apply made |
| `inSubmodules` | `{ path, files }` per submodule the apply wrote into (`<repo>/<path>` in a multi-repo workspace) |
| `inRepos` | In a multi-repo workspace: `{ path, files }` per repository the apply wrote into |

An id must match `c` and 6 to 24 lowercase letters or digits; anything else is
`No such change`, code `-32602`. Revising, reviewing, applying or discarding needs status `open`.

## Listing

Changes are listed for the current repo's top level, or a multi-repo workspace's own folder,
newest first. The conversation history reads
every change in every repo to find the ones each conversation led to; see
[session history](../dev-mode/session-history.md). Records made before `origin` existed have none.

## See Also

- [apply, discard](apply.md) -- how a change leaves its worktree
- [team tools, change tools](../team-tools/change-tools.md) -- the tools that drive a change
- [runtime files, state](../runtime-files/overview.md) -- the folders involved
