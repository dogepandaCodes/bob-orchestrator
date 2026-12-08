<!-- title: Bridge Routes -->
<!-- keywords: /bob-api, routes, timeouts, status codes, WebSocket -->
<!-- summary: Every /bob-api route, the server method behind it, its time limit, and its error codes. -->
# Bridge Routes

`mcp/web/api.mjs` serves `/bob-api`, mounted by the `vite` dev server (plugin `bob-bridge`) and by
the [desktop app](../build/desktop-app.md)'s own server. Every request first passes the
[local-only checks](local-only-checks.md).

## Routes

| Method and path | Body | Calls | Time limit |
|---|---|---|---|
| `GET /bob-api/status` | none | `orchestrator/status` | 15 s |
| `GET /bob-api/tools` | none | `tools/list` | 15 s |
| `POST /bob-api/call` | `{ name, arguments, session? }` | `tools/call`, with `_meta["orchestrator/session"]` set to `session` when it matches `s` or `d` and 6 to 24 lowercase letters or digits, else ignored | None |
| `POST /bob-api/security` | `{ level }` | `orchestrator/setSecurity` | 15 s |
| `GET /bob-api/changes` | none | `orchestrator/changes` | 15 s |
| `POST /bob-api/changes/apply` | `{ id }` | `orchestrator/applyChange` | 60 s |
| `POST /bob-api/changes/discard` | `{ id }` | `orchestrator/discardChange` | 60 s |
| `POST /bob-api/repos/choose` | `{}` | `orchestrator/chooseFolder` | 5 minutes |
| `POST /bob-api/repos/select` | `{ path }` | `orchestrator/setRepo` | 15 s |
| `POST /bob-api/repos/browse` | `{ path? }` | `orchestrator/listFolder` | 15 s |
| `GET /bob-api/skills` | none | `orchestrator/skills` | 15 s |
| `POST /bob-api/skills/read`, `auto`, `create`, `update`, `roles` | The method's params | `orchestrator/readSkill`, `setSkillAuto`, `createSkill`, `updateSkill`, `setRolesUseSkills` | 15 s |
| `GET /bob-api/knowledge?repo=<path>` | none | `orchestrator/knowledge` | 15 s |
| `POST /bob-api/knowledge/read` | `{ repo, path }` | `orchestrator/readKnowledge` | 15 s |
| `POST /bob-api/knowledge/approve` | `{ repo, id? }` | `orchestrator/approveKnowledge` | 15 s |
| `POST /bob-api/knowledge/pin` | `{ repo, root, value }` | `orchestrator/pinKnowledge` | 15 s |
| `GET /bob-api/sessions` | none | `orchestrator/sessions` | 15 s |
| `POST /bob-api/sessions/excerpt` | `{ id }` | `orchestrator/sessionExcerpt` | 15 s |
| `POST /bob-api/sessions/summary` | `{ id, title, text }` | `orchestrator/setSessionSummary` | 15 s |
| `POST /bob-api/sessions/delete` | `{ id }` | `orchestrator/deleteSession` | 15 s |
| `GET /bob-api/hacker` | none | Installed CLIs, each with its own-account models and ICA effort levels, and the host's session, without starting the host | 3 s health check, then 20 s |
| `POST /bob-api/hacker/open` | `{ cli, auth, resume? }`; `auth` may carry `model` and `effort`; a `resume` that is not a conversation id is `400` | `orchestrator/status` for the repo, then, in the desktop app on macOS, a re-read of `BOB_API_KEY` from the login shell (5 s at most; a failure changes nothing), then the host's `/session/open` on a host started with that key (an idle host with another key or version is replaced first); a host answer in the `4xx` range is `400` | 120 s |
| `POST /bob-api/hacker/close` | `{}` | The host's `/session/close` | 20 s |
| `POST /bob-api/hacker/model` | `{ model?, effort? }` | The host's `/session/model` | 30 s |
| `GET /bob-api/dev` | none | Nothing: answers `{ bridgeStale }`, always `false` outside the dev server | None |
| `POST /bob-api/dev/restart` | `{}` | Nothing: answers `{ restarting: true }`, then restarts the dev server about 100 ms later; `404` outside the dev server | None |
| WebSocket `/bob-api/term` | Frames | Piped byte for byte to the host's `/ws` | None |
| `GET /bob-api/approvals` | none | Reads `~/.orchestrator/approvals/` directly, not through the MCP server: the pushes and pull requests waiting for the user | None |
| `POST /bob-api/approvals/decide` | `{ id, allow }` | Writes the user's answer; a request no longer waiting is `404` | None |
| `GET /bob-api/remote` | none | The remote connection's state | None |
| `GET /bob-api/remote/hosts` | none | Hosts from `~/.ssh/config` and recent ones | None |
| `POST /bob-api/remote/connect` | `{ host }` | Starts connecting and answers the state at once; a host ssh can't use, or a connect already under way, is `400` | None |
| `POST /bob-api/remote/answer` | `{ id, answer }` | Answers what ssh asked; `answer: null` cancels; a question no longer open is `409` | None |
| `POST /bob-api/remote/disconnect` | `{}` | Back to this machine | None |

`tools/call` has no limit because Bob runs have none; the chat's Stop button cancels one.

While connected to a remote host, every route above but `/bob-api/remote*` and `/bob-api/dev*` goes
to the bridge on the host, and the WebSocket with them; while the host can't be reached they answer
`503`. See [remote, connection](../remote/connection.md).

## Request handling

- A POST must have a `content-type` starting `application/json`, else `415`.
- The body is at most 1,000,000 bytes and must be a JSON object, else `400`.
- An unknown method and path is `404`.
- Errors with code `-32602` become `400`; every other error becomes `502` with `{ error }`. The one
  exception is the host's own `4xx` refusal of an open, such as another repo or a missing
  transcript, which is `400` with the host's message.
- When the page closes a request, the bridge stops waiting, sends `notifications/cancelled` to
  the server, and writes no reply.
- Every reply is JSON with `cache-control: no-store`.

## The server connection

The bridge starts one MCP server copy on first use, reuses it, and starts a new one after a crash.
When a server `.mjs` file changes (under the dev server) or the server closes, it retires the copy: later requests
start a fresh one, and the old one has its input closed, so it finishes and answers the work in
hand (its Bob runs stop) and exits, killed only if still there after 2 minutes. A kill used to stop
an apply that edits the server's own code halfway, its files written but its record not. See
[architecture, processes](../architecture/processes.md).

Under the dev server, the bridge itself is code it loads on first use. After that code's files
change, `bridgeStale` is `true` until the dev server restarts. See
[build, dev server config](../build/vite-config.md).

## See Also

- [local-only checks, Known defects](local-only-checks.md) -- who may call these routes
- [MCP server, page methods](../mcp-server/page-methods.md) -- what each method does
- [dev mode, terminal host](../dev-mode/terminal-host.md) -- the host's own routes
- [dev mode, session history](../dev-mode/session-history.md) -- what `resume` and the session routes act on
- [ICA forwarder](ica-forwarder.md) -- the bridge's other route
- [remote, connection](../remote/connection.md) -- the `/bob-api/remote` routes and forwarding
- [team tools, git](../team-tools/git-tools.md) -- what asks for an approval
