<!-- title: Orchestrator Processes -->
<!-- keywords: processes, spawning, stdio, Unix socket, lifetime -->
<!-- summary: Which Orchestrator process starts which, how they connect, and when each stops. -->
# Orchestrator Processes

## Process table

| Process | Started by | Connection | Stops when |
|---|---|---|---|
| `vite` dev server | The `dev` script | HTTP on `PORT` (default `8443`), host `FIGMA_DEV_SERVER_HOST` (default `0.0.0.0`), `strictPort` | Stopped by hand |
| MCP server, web copy | The bridge, on the first `/bob-api` request that needs it | `node` with the dev server's environment; JSON-RPC over stdin and stdout; stderr lines logged as `[bob]` | The dev server's HTTP server closes, or an `.mjs` file in the server's folder changes |
| MCP server, client copy | An MCP client from `.mcp.json` | The client's stdio | The client closes stdin |
| Terminal host | The bridge, on `/bob-api/hacker/open` or the `/bob-api/term` WebSocket | Unix socket `~/.orchestrator/term.sock`, mode `0o600` | `POST /shutdown`, `SIGTERM`, or ten minutes with no session and no page connected |
| Orchestrator CLI | The terminal host, in a pty | Working directory is the chosen repo | It exits; Enter in its pane restarts it |
| MCP server, dev-mode copy | The orchestrator CLI, from the MCP config the host writes | The CLI's stdio; `ORCHESTRATOR_REPO`, `ORCHESTRATOR_TEAM` and `ORCHESTRATOR_SESSION` set | The CLI exits |
| Bob runs | The MCP server for each role call | A headless `bob` child, or a pane in the terminal host when `ORCHESTRATOR_TEAM` is set | The run ends or is cancelled |

## Web copy of the MCP server

- The bridge starts it lazily and sends `initialize` with protocol version `2025-06-18` and
  client name `orchestrator-web`, then `notifications/initialized`.
- A crash rejects every waiting request; the next request starts a fresh copy.
- Changing a server `.mjs` file kills the running copy, so the next request runs the new code.
- An aborted page request sends `notifications/cancelled` for that request id, which aborts the
  Bob run behind it.

## Terminal host

- The bridge starts it detached, so it survives a dev-server restart, with its output appended
  to `~/.orchestrator/hacker/host.log`.
- A host whose code version differs from the files on disk is replaced, but only while no
  session is open in it.
- Simultaneous start requests share one start, a new host binds the socket only if no live host
  answers on it, and a host removes the socket file on exit only if it is still its own.
- The MCP server under the CLI posts each role run to the host's `/team/run`; if the socket is
  gone it falls back to a headless `bob` run. See [dev mode](../dev-mode/overview.md).
- The host writes a record of each dev-mode conversation that was typed into, and the MCP server
  copies read and title them; see [session history](../dev-mode/session-history.md).

## Environment variables

| Variable | Read by | Effect |
|---|---|---|
| `ORCHESTRATOR_REPO` | MCP server | The repository at startup |
| `ORCHESTRATOR_SECURITY` | MCP server | Security level when no saved level exists |
| `ORCHESTRATOR_HOME` | MCP server, terminal host | State folder, with its changes and conversation records; default `~/.orchestrator` |
| `ORCHESTRATOR_TEAM` | MCP server | Terminal host socket; turns on role runs in panes |
| `ORCHESTRATOR_SESSION` | MCP server | The dev-mode conversation's record id, set by the host; the origin of changes made without one in the call |
| `BOB_BIN` | MCP server | The Bob command; default `bob` |
| `BOB_MAX_PARALLEL` | MCP server, terminal host | Bob runs at once; default `3`, minimum `1` |
| `ORCHESTRATOR_MAX_TURNS` | MCP server, terminal host | Optional turn cap per Bob run; none by default |
| `ORCHESTRATOR_RUN_TIMEOUT` | MCP server, terminal host | Optional time cap per Bob run, in seconds; none by default |
| `BOB_API_KEY` | MCP server | Only whether it is set, for the status report |

## See Also

- [components, layers](components.md) -- what each process is for
- [MCP server, lifecycle](../mcp-server/overview.md) -- protocol and methods
- [runtime files, state](../runtime-files/overview.md) -- the files these processes share
