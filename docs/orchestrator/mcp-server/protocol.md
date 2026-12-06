<!-- title: MCP Server Protocol -->
<!-- keywords: MCP, JSON-RPC, stdio, initialize, tools/call, progress -->
<!-- summary: How orchestrator-bob speaks MCP over stdio, negotiates versions, and handles calls, progress and cancellation. -->
# MCP Server Protocol

`orchestrator-bob` (version `0.3.0`) is a stdio MCP server: JSON-RPC 2.0, one JSON message per
line. stdout carries protocol messages only; every diagnostic goes to stderr.

## Methods

| Method | Answer |
|---|---|
| `initialize` | `protocolVersion`, `capabilities: { tools: { listChanged: false } }`, `serverInfo`, and `instructions` (the playbook). The client's `clientInfo.name` is kept: `orchestrator-web` (the bridge) waits for the app to approve a push or pull request; see [git tools](../team-tools/git-tools.md) |
| `notifications/initialized` | None |
| `notifications/cancelled` | None; aborts the call whose id is `requestId` |
| `ping` | `{}` |
| `tools/list` | `{ resultType: "complete", tools }` -- see [team tools](../team-tools/overview.md) |
| `tools/call` | `{ resultType: "complete", content: [{ type: "text", text }], isError, _meta }` |
| `orchestrator/<name>` | The page's own methods; see [page methods](page-methods.md) |

## Version negotiation

The server agrees to whatever `protocolVersion` the client asks for when it is a date (four
digits, two, two, joined by hyphens), and answers `2025-06-18` otherwise. It implements only the
basic tools flow.

## Tool results

- Every result passes through the security filter at the level read at that moment; see
  [security filter](security-filter.md).
- A result's text is cut at 48,000 characters, with a line saying how many more were left out.
  The CLIs cap a tool result (Claude Code at 25,000 tokens) and save the rest to a file, which
  dev mode's team lead, with no file tools, cannot open; diffs and reports run near 3 characters
  a token, so the cut stays clear of that.
- `_meta["orchestrator/trace"]` carries what the tool reported (source, role, task id, change id,
  round, verdict, citation counts, diff size, Bob's cost) plus `repo`, `security`, `blocked` and
  `redactions` (markers the filter added).
- `repo` is read when the call starts, so switching repos mid-call does not relabel it.
- Every call knows which conversation it came from: `_meta["orchestrator/session"]` when it is a
  string starting `s` or `d` and then 6 to 24 lowercase letters or digits, else
  `ORCHESTRATOR_SESSION` when that matches, else none. A change created under the call stores it as its `origin`; see
  [session history](../dev-mode/session-history.md).
- A tool that throws comes back as a normal result with `isError: true` and the text
  `Tool "<name>" failed: <message>`, so the model can correct itself. A `-32602` (bad
  arguments) or an abort is not caught there.

## Errors

| Code | When |
|---|---|
| `-32700` | A line that is not JSON (`Parse error`, id `null`) |
| `-32601` | An unknown method with an id |
| `-32602` | Invalid arguments, passed through from the code that rejected them |
| `-32603` | Any other failure without its own code |

Unknown notifications are ignored. A JSON array is handled as a batch, each message on its own.

## Progress

A `tools/call` whose `_meta` carries a `progressToken` gets `notifications/progress` with that
token, a rising `progress` count and a `message` saying where the call stands: waiting for a free
Bob slot, starting Bob in a named tab, giving it the task, Bob working. The latest message is
sent again whenever 45 seconds pass without one; a dev-mode pane run repeats its own every 30
seconds (see [terminal host, routes](../dev-mode/terminal-host.md)). Nothing is sent after the
result.

Claude Code abandons a call that sends neither a result nor progress for 30 minutes (its MCP idle
timeout, `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`), and it does so without sending
`notifications/cancelled`. Before progress, a Bob run longer than that was dropped while it went
on running here and held its run slot.

## Cancellation and shutdown

- A cancelled `tools/call` gets no response at all.
- When stdin closes, the server aborts every call in flight, waits for the others to finish, and
  exits with code 0. An `EPIPE` on stdout also exits with code 0.

## Startup

When Bob is installed, the server installs or refreshes the role modes in Bob's plugin folder, then
logs one `orchestrator-bob ready` line naming the repo, security level and Bob's state. See
[Bob roles, modes](../bob-roles/overview.md).

## See Also

- [page methods, orchestrator](page-methods.md) -- the non-MCP methods
- [security filter, redaction](security-filter.md) -- what happens to every result
- [team tools, playbook](../team-tools/overview.md) -- the tools themselves
- [architecture, processes](../architecture/processes.md) -- who starts the server
