<!-- title: Orchestrator Request Flows -->
<!-- keywords: request flow, chat turn, tool call, dev mode, role run -->
<!-- summary: A chat turn with team tools, and a dev-mode role run, traced step by step. -->
# Orchestrator Request Flows

## Chat turn with team tools

1. The page loads the tool list from `GET /bob-api/tools` and the playbook from the `instructions`
   field of `GET /bob-api/status`.
2. On send, the chat offers the tools only when the provider's credential came through ICA
   (`via` is `ica`) and the model is not on the browser's list of models that refused tools.
3. The provider adapter streams the reply through the `chat` function, which adds the user's saved
   key and sends the request to the vendor's API or the ICA gateway; see
   [accounts, provider proxy](../accounts/proxy.md).
4. When the reply asks for tools, the page runs every call of that round at once, each as
   `POST /bob-api/call` with `{ name, arguments, session }`, where `session` is the tab's chat id.
5. The bridge sends `tools/call` to its MCP server copy, with no time limit, and forwards the
   `session` as `_meta["orchestrator/session"]` when it looks like a conversation id.
6. The server runs the tool, filters the text by the current security level, and returns it with
   an `orchestrator/trace` block in `_meta` (source, repo, level, redactions, role details).
7. The page sends the results back as the next round. There is no cap on rounds: the loop ends
   when the model stops asking for tools, or when the user presses Stop.
8. Stop aborts every call in flight; the bridge then sends `notifications/cancelled`, and the
   server aborts the Bob run.

## Code change through the team

1. `implement_change` cuts a git worktree and runs the implementer in it.
2. `review_change` runs the reviewer on the diff and records its verdict and the commit it saw.
3. `apply_change` writes the change into the user's checkout, but only after an approving review
   of exactly the current commit. The page's Apply button can apply an open change at any time.
   See [changes, apply](../changes/overview.md).

`implement_change` stores the call's `session` (or, in dev mode, the CLI's `ORCHESTRATOR_SESSION`)
as the change's `origin`; see [dev mode, session history](../dev-mode/session-history.md).

## Dev-mode role run

1. The page opens a session with `POST /bob-api/hacker/open`; the bridge passes the repo from
   `orchestrator/status` and the chosen CLI and sign-in to the terminal host.
2. The host greets a Bob pane per role, then starts the CLI in a pty with the team-lead brief and
   only the team's tools, at the size the page reports for the orchestrator's pane (see
   [CLIs, starts](../dev-mode/clis.md)).
3. When the CLI calls a team tool, its own MCP server copy posts the run to the host's
   `/team/run` instead of starting a headless `bob`.
4. The host picks a tab for the role, pastes the prompt into Bob's interface, and reads the
   answer back from Bob's task database when the turn ends.
5. The page draws every pane from the `/bob-api/term` WebSocket and sends typing back on it.

## See Also

- [components, layers](components.md) -- the parts named here
- [team tools, playbook](../team-tools/overview.md) -- what each tool does
- [chat, providers](../chat/overview.md) -- the browser side of a turn
- [dev mode, terminals](../dev-mode/overview.md) -- panes and the host
