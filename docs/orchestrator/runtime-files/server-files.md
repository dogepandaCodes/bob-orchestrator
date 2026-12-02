<!-- title: Server-Side State Files -->
<!-- keywords: ~/.orchestrator, settings.local.json, repos.local.json, term.sock, host.log -->
<!-- summary: Every file and folder the server side writes, who reads it, and when it changes. -->
# Server-Side State Files

`~/.orchestrator` can be moved with `ORCHESTRATOR_HOME`. Change records, dev-mode conversation
records and the two settings files are written through a temporary file named after the process
id and a rename; the CLI config files are written in place.

## Under ~/.orchestrator

| Path | Written by | Read by | Lifetime |
|---|---|---|---|
| `changes/<id>.json` | Any server copy, on each change step | Every server copy (change list, apply, discard) | Kept after apply or discard, with the final status |
| `worktrees/<id>/` | `git worktree add` when a change is created | The implementer and reviewer, the diff | Removed on apply or discard |
| `sessions/<id>.json` | The terminal host, at a dev-mode conversation's first Enter and as it goes on; any server copy for a title or summary | Every server copy (the history list, excerpts, resume) and the host | Until a delete request removes it; see [session history](../dev-mode/session-history.md) |
| `kg-updates/<id>.json` | Any server copy, when an applied change touched knowledge-graph pages | The knowledge graph pane and reader; approval rewrites it | Kept after approval, marked `approved` |
| `term.sock` | The terminal host on start, mode `0o600` | The bridge, the MCP server under the CLI | Removed by the host that bound it, on exit |
| `hacker/host.log` | The terminal host's output, appended | People | Grows; never rotated in code |
| `hacker/cli/claude-mcp.json` | The host, before starting Claude Code | Claude Code | Rewritten on each start |
| `hacker/cli/opencode.json`, `hacker/cli/team-lead.md` | The host, before starting OpenCode | OpenCode | Rewritten on each start |

None of these files holds a key: agent keys reach the CLI only as environment variables.

## Next to the server's code

| File | Keys | Written by | Read |
|---|---|---|---|
| `settings.local.json` | `security`, `rolesUseSkills` | `orchestrator/setSecurity`, `orchestrator/setRolesUseSkills` | On every call, by every copy |
| `repos.local.json` | `current`, `recent` | `orchestrator/setRepo` | At startup, and for the repo list |

Both are in `.gitignore` and ignored by the dev server's file watcher. See
[MCP server, settings](../mcp-server/settings.md) and
[repositories, selection](../repositories/selection.md).

## In the user's repository

| Item | Created by | Removed by |
|---|---|---|
| Branch `orchestrator/<id>` | A new change | Apply or discard |
| Worktree registration | A new change | Apply or discard (`git worktree remove --force`, or delete and `git worktree prune`) |
| Uncommitted edits | Applying a change | The user |

## Known gaps

- A change record stays in `changes/` forever, and an approved update stays in `kg-updates/`;
  nothing in the code deletes old records. A `sessions/` record goes only on a delete request.
- `host.log` is appended to and never trimmed.

## See Also

- [outside files, Bob, CLIs](outside-files.md) -- files that belong to other programs
- [browser storage, keys](browser-storage.md) -- the page's own state
- [changes, lifecycle](../changes/lifecycle.md) -- the change record fields
