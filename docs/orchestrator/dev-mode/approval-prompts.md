<!-- title: Approval Prompts -->
<!-- keywords: approval prompt, outside the workspace, read_outside, Approve Once, Reject, Block Outside Workspace -->
<!-- summary: How a role tab answers Bob's approval prompts for the orchestrator, from the run's read_outside. -->
# Approval Prompts

`--auto-approve` does not cover a call outside Bob's workspace. In a pane, Bob 2.1.0 stops on a
prompt instead, "This operation affects files outside the workspace", and asks again for every
such call; "Approve read tools for task" doesn't stop the next one. During an orchestrator run
the tab answers these prompts itself, so nobody has to.

## What decides

Each Bob tool (`delegate`, `implement_change`, `review_change`) takes `read_outside`: folders or
files outside the workspace that this one run may read. The server checks the list before
anything runs, and refuses (`-32602`):

| Entry | Refused because |
|---|---|
| Not absolute and not starting with `~/` | Relative to what is unclear |
| `/`, the home folder, or any folder above it | Too broad |
| A credentials store or key file | Never readable |
| More than 20 entries | Limit |

The credentials stores are `.ssh`, `.gnupg`, `.aws`, `.azure`, `.kube`, `.docker`,
`.config/gcloud`, `.config/gh`, `.password-store`, `.netrc`, `.npmrc`, `.pypirc`,
`.git-credentials`, `.orchestrator`, `.bob` and `Library/Keychains` under the home folder, plus
any `.env` file, `id_rsa`-style key, `credentials` file or key extension (`.pem`, `.key`, ...).
A store matches in any case, as macOS's disk does: `~/.SSH` is `~/.ssh`. A folder that only
holds one, such as `~/.config`, may be listed; the store inside it is still refused.

One file inside a store holds nothing secret and may be listed by its exact path:
`~/.orchestrator/hacker/host.log`, the terminal host's log (colour near misses, model switches).
Granting it opens nothing beside it, and a refusal of anything else in `~/.orchestrator` names it.

The server adds a line to Bob's task naming the paths it may read outside the workspace.

## Answering a prompt

The run looks at the last 160 lines of the tab (scrollback included, so a prompt taller than the
pane reads whole) every time it polls, about every 600 ms while Bob works and every 300 ms
while it waits for Bob to take the task. A prompt is the box ending in "Press Enter to confirm".
Its title is the call with its arguments filled in, such as `Read File <path> (14-23)` or
`Search Files in <path> for "<pattern>"`. A narrow pane wraps it; the title is read with its
whitespace taken out, so a wrapped path reads whole.

| The prompt | Answer |
|---|---|
| Bob's read tool (read, list, search or find files, an Office file, a file's symbols) outside the workspace, on a path inside a `read_outside` entry, not a credentials store | Approve Once |
| Anything else: other reads outside, any write, a call Bob also flags as a command risk or as touching its own files | Reject |

The path is resolved as Bob resolves it: `~/` expanded, relative to the workspace. It must pass
both as written and with symlinks resolved, so a link inside a granted folder can't lead out of
it; a grant counts by either spelling (macOS's `/tmp` is `/private/tmp`). The tab moves
the highlight with the arrow keys, checks on screen that it landed, then presses Enter. It never
picks "Block Outside Workspace": that turns `approval.outsideWorkspaceAllowed` off in the user's
global Bob settings. Bob then carries on, told the call was cancelled. Bob's note on a Reject says
"User wants to say something", so every role's instructions say that nobody is waiting and to
name what it could not read.

The submit step doesn't press Enter again while a prompt shows, which would approve whatever
Bob asked. A prompt the tab can't read (a Bob in another language, say) is left to the user,
and the run says so in its progress line once.

## What the orchestrator sees

The progress line counts the reads allowed and the requests refused, naming the last one. The
result's trace has `outside_reads: { allowed, refused }`. When something was refused, the result
ends with a line naming it and saying to call again with the paths in `read_outside`. Citations
into a file the run was let read are checked like the workspace's; see
[Bob roles, reports](../bob-roles/reports.md).

A run without a pane gets no prompt: headless Bob refuses every call outside its workspace by
itself. There, `read_outside` is not honoured, and the result says so.

Between runs the tab answers nothing: a prompt from what the user typed is theirs to answer.

## See Also

- [Bob panes, one run](bob-panes.md) -- the run these prompts arrive in
- [delegate tool](../team-tools/delegate.md) -- `read_outside` on a read-only role
- [change tools](../team-tools/change-tools.md) -- `read_outside` on the implementer and reviewer
