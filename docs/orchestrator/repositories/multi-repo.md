<!-- title: Multi-Repo Workspaces -->
<!-- keywords: multi-repo workspace, side by side, workspaceRepos, repository argument -->
<!-- summary: A folder of git checkouts worked on together: how it is found and what each feature does there. -->
# Multi-Repo Workspaces

Some projects are several repositories cloned next to each other and meant to work together, such
as a command-line client and the service it calls. Choosing their shared folder, which is not a
git repository itself, makes it a multi-repo workspace: every feature works across all of them.

## Finding one

`workspaceRepos` decides, on each use and without caching:

1. A folder inside a git repository (`git rev-parse --show-toplevel` succeeds) is not one.
2. Otherwise its direct subfolders holding a `.git` folder or file are its repositories, by name.
   Hidden folders and symlinks are left out: a symlink could lead outside the folder. Deeper
   folders are not searched. At most `MAX_REPOS` (16) are taken, sorted by name.
3. A folder with none is a plain folder, as before.

Files in the folder outside the repositories (scripts, tools) are readable by teammates but are no
part of any change.

## What each feature does

| Feature | In a multi-repo workspace |
|---|---|
| Repo list | `git` is true and `repos` names the repositories; the Bob page shows `N repos` and the names |
| Folder browser | A folder that isn't a checkout shows how many checkouts it holds (`repos`) |
| Teammates' reads | Every repository, since all are inside the workspace |
| Knowledge graph | Each repository's graphs found as if it were opened alone, paths from the workspace |
| Changes | A worktree of each repository side by side; diffed, reviewed and applied per repository |
| Git tools | `repository` names one repository by folder name; `git_status` alone reports on each |
| Lead's brief | A paragraph naming the repositories and how paths and git work |

## Knowledge graphs

Each repository's roots, roles, pins, submodule notes and sources come from its own lookup; see
[knowledge graph](../dev-mode/knowledge-graph.md). They are then given paths from the workspace
(`svc/docs`), `repo` (the repository's folder name, a tag on each tree in the pane), and `codeAt`
prefixed with that folder, so a plan's code paths, which are relative to its own repository, map
the workspace's paths. Notes start `In <repo>:`. A pin is stored for the repository itself, so it
holds whether the workspace or the repository alone is open.

## Changes

A change's folder under `~/.orchestrator/worktrees/<id>/` is plain; each repository gets a worktree
in it under its folder name, cut from that repository's working state on `orchestrator/<id>` in
that repository, with its checked-out submodules as usual. The implementer works in the folder and
is told the repositories are side by side and that only files inside them count. Files it leaves
elsewhere are named in `implement_change`'s result as not part of the change. Every repository's
part is checked before any is written, so one that can't go in writes nothing anywhere. See
[changes, lifecycle](../changes/lifecycle.md).

## Known limits

- Only direct subfolders are found, up to 16.
- A change cuts a worktree of every repository, touched or not.
- A folder inside a git repository (a dotfiles repository at the home folder, say) is that
  repository, not a multi-repo workspace.

## See Also

- [selection, repo list](selection.md) -- how a folder is chosen and described
- [changes, apply](../changes/apply.md) -- applying a change per repository
- [git tools, repository](../team-tools/git-tools.md) -- naming one repository
