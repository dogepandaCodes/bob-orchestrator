<!-- title: Orchestrator Processes -->
<!-- keywords: processes, spawning, stdio, Unix socket, lifetime -->
<!-- summary: Which Orchestrator process starts which, how they connect, and when each stops. -->
# Orchestrator Processes

## Process table

| Process | Started by | Connection | Stops when |
|---|---|---|---|
| `vite` dev server | The `dev` script | HTTP on `PORT` (default `8443`), host `FIGMA_DEV_SERVER_HOST` (default `0.0.0.0`), `strictPort` | Stopped by hand |
| Desktop app | The user, from the Dock or Finder | An Electron window on the app's server; reads the login shell's environment first, and again for `BOB_API_KEY` when dev mode opens (not on Windows) | Its window closes, or the user quits |
| App's server | The desktop app, in its own process (or `node mcp/web/serve.mjs`) | HTTP on `127.0.0.1:8444` (`ORCHESTRATOR_PORT`, or `PORT` when run alone): the built page and the bridge | The app quits |
| MCP server, web copy | The bridge (dev server or app's server), on the first `/bob-api` request that needs it | Node with the bridge's environment; JSON-RPC over stdin and stdout; stderr lines logged as `[bob]` | The server closes, or (dev server) an `.mjs` file in the server's folder changes |
| MCP server, client copy | An MCP client from `.mcp.json` | The client's stdio | The client closes stdin |
| Terminal host | The bridge, on `/bob-api/hacker/open` or the `/bob-api/term` WebSocket | Unix socket `~/.orchestrator/term.sock`, mode `0o600`; a named pipe on Windows | `POST /shutdown`, `SIGTERM`, or ten minutes with no session and no page connected |
| Orchestrator CLI | The terminal host, in a pty | Working directory is the chosen repo | It exits; Enter in its pane restarts it |
| MCP server, dev-mode copy | The orchestrator CLI, from the MCP config the host writes | The CLI's stdio; `ORCHESTRATOR_REPO`, `ORCHESTRATOR_TEAM` and `ORCHESTRATOR_SESSION` set | The CLI exits |
| Bob runs | The MCP server for each role call | A headless `bob` child, or a pane in the terminal host when `ORCHESTRATOR_TEAM` is set | The run ends or is cancelled |
| ssh master | The bridge, on `POST /bob-api/remote/connect` | `ssh -M -N` with a control socket in `~/.orchestrator/ssh/`; every later ssh run reuses its login | Disconnect, the bridge closing, or the connection dropping |
| Remote agent | The bridge, through the master, on the remote host | `node ~/.orchestrator/server/<version>/mcp/remote/agent.mjs` in an ssh session; serves the bridge on a Unix socket there, forwarded to one here | Its input closes, `SIGTERM` or `SIGHUP`; its terminal host stays |

## Web copy of the MCP server

- The bridge starts it lazily and sends `initialize` with protocol version `2025-06-18` and
  client name `orchestrator-web`, then `notifications/initialized`.
- A crash rejects every waiting request; the next request starts a fresh copy.
- A copy remembers a fingerprint of the `BOB_API_KEY` it started with. A request that finds the bridge's key changed, and the copy with no request in flight, retires it and starts a fresh copy; a busy copy is left alone.
- Changing a server `.mjs` file kills the running copy, so the next request runs the new code.
- An aborted page request sends `notifications/cancelled` for that request id, which aborts the
  Bob run behind it.

## Dev server

- An edit to the MCP server's files or to the bridge's code does not restart the dev server or
  reload the page.
- The web copy of the MCP server runs the new code on its next request, as above.
- The bridge's code runs inside the dev server and is loaded once, so after an edit the page
  offers a restart in a small notice. Choosing it restarts the dev server, which reloads the page.
  See [build, dev server config](../build/vite-config.md).

## Terminal host

- The bridge starts it detached, so it survives a dev-server restart, with its output appended
  to `~/.orchestrator/hacker/host.log`.
- A host whose code version, or `BOB_API_KEY` fingerprint (its `key` in `/health`), differs from what the bridge would start one with is replaced, but only while no session is open in it. A host too old to report `key` is replaced the same way.
- A replacement asks the old host to shut down and waits up to about five seconds, until nothing answers or another process does. It then starts the new host, and accepts as ready only a host with another `pid`, or with the right version and key. The page's WebSocket to the old host drops and reconnects.
- A host's panes inherit its environment, so a key changed after it started reaches them only through such a replacement. In the desktop app on macOS, opening dev mode first reads the login shell again, bounded to 5 s, and takes a non-empty `BOB_API_KEY` from it; a shell that can't be read, or has no key, leaves the current one. The key is never logged.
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
| `BOB_API_KEY` | MCP server, terminal host | Whether it is set, for the status report; the host's panes and the MCP server's Bob runs inherit it; only a fingerprint of it is compared or reported |
| `ELECTRON_RUN_AS_NODE` | The desktop app's own executable | Set by `mcp/node.mjs` on the MCP server and terminal host it starts, so they run as Node; panes drop it |
| `ORCHESTRATOR_PORT` | Desktop app | Its server's port; default `8444` |
| `ORCHESTRATOR_SMOKE` | Desktop app | Loads the page with no window, logs whether it rendered, and quits |
| `ORCHESTRATOR_SSH` | Bridge | The ssh program for remote connections; default `ssh` on the PATH |
| `ORCHESTRATOR_GH` | MCP server | The GitHub CLI the git tools use for pull requests; default `gh` on the PATH |
| `ORCHESTRATOR_PTY_MISSING` | Bridge on a remote host | Set by the agent when node-pty could not be built; dev mode's open answers it as an error |

## See Also

- [components, layers](components.md) -- what each process is for
- [MCP server, lifecycle](../mcp-server/overview.md) -- protocol and methods
- [runtime files, state](../runtime-files/overview.md) -- the files these processes share
- [remote machines](../remote/overview.md) -- the ssh master and the agent on a host
