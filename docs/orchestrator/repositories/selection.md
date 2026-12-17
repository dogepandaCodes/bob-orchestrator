<!-- title: Repository Selection -->
<!-- keywords: repository, ORCHESTRATOR_REPO, repos.json, recent repos, refused folders -->
<!-- summary: How each server copy picks its repository, which folders it refuses, and what it remembers. -->
# Repository Selection

Every tool works in one folder, the current repo. Each server copy holds its own; the web app's
copy switches at runtime from the Bob page, without a restart.

## At startup

1. `ORCHESTRATOR_REPO`, resolved against the server's working directory. `.mcp.json` sets it to
   `.`, and the dev-mode copy gets the session's repo.
2. Otherwise the saved `current` path, if that folder still exists.
3. Otherwise the server's working directory.

## Switching

`orchestrator/setRepo` with a `path` checks it, makes it current, and saves it. A `~` or `~/`
prefix means the home folder. The check refuses, with code `-32602`:

| Refused | Reason given |
|---|---|
| Empty input or a relative path | Asks for a full path |
| A path that does not exist, or a file | Says so |
| A drive's root (`/`, `C:\`) or the home folder itself | A whole drive or home folder |
| `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.docker`, `~/.config`, `~/.bob`, `~/.claude`, `~/.orchestrator`, `~/Library`, or anything inside them | Holds credentials or system files |
| `/System`, `/Library`, `/usr`, `/bin`, `/sbin`, `/etc`, `/private/etc`, `/dev`, `/Applications`, or anything inside them | Same |
| On Windows: the Windows folder, `Program Files`, `Program Files (x86)`, `ProgramData`, `~\AppData`, or anything inside them | Same |

The comparison uses the folder's real path, so a symlink into a refused folder is refused too.

On a [remote host](../remote/overview.md), **Choose folder...** opens a folder browser in the page
instead of the OS dialog, which would open on the host's own screen. It lists one folder's
subfolders at a time through `orchestrator/listFolder`, marks git checkouts and says how many
checkouts a folder that isn't one holds (`repos`), takes a typed path,
and does not offer the home folder or `/` themselves. Pasting a path works too.

## Saved state

`~/.orchestrator/repos.json` (under `ORCHESTRATOR_HOME` when set) holds `current` and `recent` (up
to 8 earlier choices, newest first, no duplicates). It is written through a temporary file and a
rename. While it doesn't exist, `repos.local.json` next to the server's code, where earlier
versions kept it, is read instead.

## Repo list

`orchestrator/status` returns `repos` with `current` and `recent`. Each entry has `path`,
`display` (home shown as `~`), `name`, `exists` and `git`: whether `git rev-parse` finds a
repository, or the folder is a [multi-repo workspace](multi-repo.md), whose repositories `repos`
names. Recent entries that no longer exist are left out.

## Effects of the repo

- The route scanner, delegate runs and skill listing read it.
- The change tools are offered only when it is inside a git repository or is a multi-repo
  workspace.
- A change's worktree mirrors the same subfolder of the repository.
- A tool call records the repo it started in, in its trace.

## See Also

- [folder dialog, native picker](folder-dialog.md) -- how a folder is chosen
- [multi-repo workspace](multi-repo.md) -- a folder of git checkouts side by side
- [changes, worktree](../changes/lifecycle.md) -- how the repo's git state is used
- [runtime files, state](../runtime-files/overview.md) -- where the choice is saved
