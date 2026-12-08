<!-- title: Server-Side State Files -->
<!-- keywords: ~/.orchestrator, settings.json, repos.json, term.sock, host.log -->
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
| `knowledge-pins.json` | Any server copy, when the user pins or unpins a graph in the pane | The knowledge graph pane and every graph lookup | Kept; a cleared pin is removed |
| `kg-updates/<id>.json` | Any server copy, when an applied change touched knowledge-graph pages | The knowledge graph pane and reader; approval rewrites it | Kept after approval, marked `approved` |
| `term.sock` | The terminal host on start, mode `0o600` (on Windows a named pipe instead, no file) | The bridge, the MCP server under the CLI | Removed by the host that bound it, on exit |
| `hacker/host.log` | The terminal host's output, appended | People; a Bob run that lists it in `read_outside`, the one file here it may ([approval prompts](../dev-mode/approval-prompts.md)) | Grows; never rotated in code |
| `hacker/cli/claude-mcp.json` | The host, before starting Claude Code | Claude Code | Rewritten on each start |
| `hacker/cli/opencode.json`, `hacker/cli/team-lead.md` | The host, before starting OpenCode | OpenCode | Rewritten on each start |
| `settings.json` | `orchestrator/setSecurity`, `orchestrator/setRolesUseSkills`: `security`, `rolesUseSkills` | Every server copy, on every call | Rewritten on each change; see [MCP server, settings](../mcp-server/settings.md) |
| `repos.json` | `orchestrator/setRepo`: `current`, `recent` | Every server copy, at startup and for the repo list | Rewritten on each choice; see [repositories, selection](../repositories/selection.md) |
| `approvals/<id>.json`, `approvals/<id>.decision` | A server copy running `git_push` or `create_pull_request`, mode `0o600`; the bridge writes the decision | The bridge, for the page; the asking copy | Removed once answered, withdrawn or 10 minutes old; a request whose process is gone is removed when listed |
| `remote.json` | The bridge, on each successful remote connect: `recent`, up to 8 hosts | The remote dialog's host list | Rewritten on each connect |
| `ssh/askpass.sh`, `ssh/<id>.ctl`, `ssh/<id>.sock`, `ssh/<id>.ask` | The bridge, while connecting to or connected to a host (folder `0o700`; a private `/tmp` folder when this path is too long for a socket) | ssh, the askpass program, the bridge | The sockets are removed on disconnect; the script is rewritten on each connect |
| `server/<version>/` | A remote connect, on the host: the copied server, and on Linux `pty-build.log` and `.pty-build-failed` | The remote agent | Kept; earlier versions are not removed |
| `remote/<id>.sock` | The remote agent, on the host, mode `0o600` | ssh's forwarding | Removed when the agent stops |
| `Choose a project/` | The remote agent, on the host (the desktop app's is in `~/Library/Application Support/Orchestrator`) | The MCP server there, until a project is chosen | Kept; empty |

None of these files holds a key: agent keys reach the CLI only as environment variables.

## Next to the server's code

Earlier versions kept the two settings files here, as `settings.local.json` and
`repos.local.json`. Nothing writes them now: each is read only while its `~/.orchestrator`
counterpart doesn't exist. Both stay in `.gitignore`, and the desktop app never ships them.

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
