<!-- title: Git Tools -->
<!-- keywords: git_status, git_commit, git_push, create_pull_request, approval -->
<!-- summary: The team lead's git tools, what each runs, and how a push or pull request waits for the user. -->
# Git Tools

The team lead has no shell, so these tools are the only git it runs. They are offered wherever
the current repo is in a git repository or is a [multi-repo workspace](../repositories/multi-repo.md),
run in the chosen folder (which may be part of a larger repository), and return their result
through the [security filter](../mcp-server/security-filter.md) like every tool.

| Tool | Arguments | Runs | Waits for the user |
|---|---|---|---|
| `git_status` | `diff?` | `git status`, the remotes, the default branch, the last 8 commits, whether `gh` is signed in for the remote's host; with `diff`, the uncommitted diff against `HEAD` (up to 40,000 characters) | No |
| `git_commit` | `message`, `files?` | `git add -A` then `git commit -F -`, for the folder or only the named paths | No |
| `git_branch` | `name` | `git switch` to an existing local or remote branch, else `git switch -c` from the current commit | No |
| `git_pull` | `strategy?`: `ff-only` (default), `rebase`, `merge` | `git pull` against the upstream | No |
| `git_push` | `to_default_branch?` | `git push` to the upstream, or `-u` to a branch of the same name; never with force | Yes |
| `create_pull_request` | `title`, `body`, `base?`, `draft?` | Pushes the branch when the remote lacks commits, then `gh pr create`, or builds a link to the filled-in form | Yes |

The playbook allows every tool but `git_status` only when the user asked for it in the
conversation; see [playbook](playbook.md).

## Submodules

Every tool also takes `repository`, the path of one of the repository's submodules (from
`.gitmodules`), such as the shared docs repository holding the knowledge graph (`sc-dev-docs`).
The tool then runs in that checked-out submodule: its branch, commits, remote, default branch
and pull requests, with the same refusals and the same approval, and its trace meta carries
`repository`. A name that isn't a submodule is refused with the list of them; one not checked
out, with the `git submodule update --init` that fetches it. In a submodule, `git_status` adds
how far `HEAD` is behind the remote's default branch; in the outer repository it lists the
submodules, marking ones with changes or new commits and ones not checked out. A commit of the
whole outer folder leaves submodule pointers out and names them, like credentials files; a
pointer is committed only when named in `files`. So docs committed on a branch of the docs
repository are never pinned by accident before their pull request merges. In a multi-repo
workspace, `repository` names one repository by folder name (`lsfcli`), or a submodule of one
(`lsfcli/sc-dev-docs`); every tool but `git_status` refuses without it, naming them, and
`git_status` without it reports on each repository in turn, under `## <name>`.

## What each refuses

| Situation | Result |
|---|---|
| A merge, rebase or cherry-pick not finished | `git_commit` and `git_pull` refuse; the user settles it |
| Nothing staged after `git add` | "Nothing to commit" |
| A changed file that looks like credentials (`.env*`, keys, `.pem`, `node_modules/`, and the rest the server never reads) | Left out of a commit of the whole folder, and named; committed only when named in `files` |
| A branch name `git check-ref-format` refuses, or one starting with `-` | Refused |
| Detached `HEAD`, or no remote | Push and pull request refuse |
| The branch and its upstream both moved, `ff-only` | Nothing changes; the result gives both counts and says to ask the user whether to rebase or merge |
| A rebase or merge that conflicts | Backed out (`--abort`), the conflicting files named; the branch is as it was |
| No commits the upstream lacks | "Nothing to push" |
| The push goes to the default branch without `to_default_branch` | Refused, pointing to `git_branch` for a pull request |
| A push rejected as non-fast-forward | Says to pull first |
| A pull request from the base branch itself, or with no commits beyond it | Refused, pointing to `git_branch` or a commit |

Refusals come back as the tool's failed result, for the model to read and act on.

## The user's say

`git_push` and `create_pull_request` ask before anything leaves the machine, through
`~/.orchestrator/approvals/` (`mcp/approvals.mjs`):

1. The tool writes a request: what, where, the commits (up to 30), a pull request's title and
   description, and a warning when the target is the default branch.
2. The page asks the bridge every 1.5 s while visible (6 s hidden) and shows the oldest request in
   a dialog over any page, with **Don't allow** and **Push** or **Open pull request**.
3. The answer is written beside the request; the tool, polling every 400 ms, goes on or returns
   "Not pushed: The user didn't allow it." No answer within 10 minutes counts as no.
4. The chat's Stop (or the request's process ending) withdraws it.

Only clients the app drives wait for the app: the web copy of the server (client
`orchestrator-web`) and dev mode's (`ORCHESTRATOR_TEAM` set), whose CLI runs the team's tools
without asking. Any other MCP client asks its user itself before calling a tool, so the call
goes ahead. On a [remote host](../remote/overview.md) the requests live on the host and reach the
page through the forwarded bridge.

## Pull requests

- With the GitHub CLI signed in for the remote's host (`gh auth status --hostname`), `gh pr create`
  opens the pull request in the repository the remote names, and the result is its link. One that
  already exists is linked instead.
- Without it, the branch is pushed and the result is a link to the host's form with the title
  and description filled in (GitHub, GitHub Enterprise and GitLab), for the user to submit.
  Other hosts get a sentence saying to open one there.
- A remote written with an ssh `Host` alias is resolved with `ssh -G` to find the real host.

## Credentials

git runs with the user's configuration, identity and hooks, and with no terminal to ask on:
`GIT_TERMINAL_PROMPT=0`, and ssh in batch mode unless `GIT_SSH_COMMAND` is set. A credential git
would have to ask for fails at once, with git's reason and the ways to fix it (a key in the ssh
agent, or a credential helper such as `gh auth setup-git`). Remote URLs are shown without any
user name, password or token in them.

## See Also

- [change tools](change-tools.md) -- the changes a commit usually follows
- [playbook, team lead](playbook.md) -- when the model may use these
- [bridge, routes](../bridge/routes.md) -- the approval routes
