<!-- title: Orchestrator Components -->
<!-- keywords: components, web app, dev-server bridge, MCP server, terminal host -->
<!-- summary: The parts of Orchestrator, where each runs, and what each talks to. -->
# Orchestrator Components

Orchestrator is a single-page React app served by the `vite` dev server or, built, by the
[desktop app](../build/desktop-app.md), a Node MCP server named
`orchestrator-bob` (version `0.3.0`) that runs IBM Bob for the model, for dev mode a separate
terminal host process, and a Supabase project for accounts.

## Parts

| Part | Runs in | Does | Talks to |
|---|---|---|---|
| Web app | Browser, or the desktop app's window | Chat, the Bob settings page, saved sessions, the dev-mode workspace | Supabase Auth and the two functions; `/bob-api` on the server that served it |
| Accounts | Supabase: Auth, the `credentials` table, Edge Functions `keys` and `chat` | Sign-in; sealed provider keys; every provider request, key attached | Provider APIs and ICA gateways over HTTPS |
| Bridge | `mcp/web/api.mjs`, in the `vite` dev server (plugin `bob-bridge`) or the app's server | Serves `/bob-api/<route>`, the `/bob-api/term` WebSocket, and the `/ica-gw` forwarder; lists approvals; connects to a remote host over ssh and forwards to it | MCP server over stdio; terminal host over a Unix socket; ICA hosts over HTTPS; a remote agent through ssh |
| Desktop app | Electron (`desktop/main.mjs`), with the app's server (`mcp/web/serve.mjs`) in the same process; macOS and Windows | Serves the built page and the bridge on `127.0.0.1:8444`, shows the page in a window, and takes the browser back after a GitHub or Google sign-in | The page; everything the bridge talks to |
| MCP server | A Node child process | Model-facing tools (git's among them), plus `orchestrator/<method>` calls for the page | `bob`, `git`, `gh`, the terminal host in dev mode |
| Remote agent | `mcp/remote/agent.mjs` in an ssh session on a remote host | The bridge again, for that host, on a Unix socket there | The bridge here, through ssh's forwarding; its own MCP server and terminal host |
| Terminal host | A detached Node process | Real terminals (ptys) for the orchestrator CLI and each Bob role | The page through the bridge; the MCP server under the CLI |
| Bob Shell | The `bob` command | Runs each role (explorer, verifier, implementer, reviewer) as a Bob custom mode | The repository's files |
| Orchestrator CLI | A pty in the terminal host | Claude Code (`claude`), Codex (`codex`) or OpenCode (`opencode`) as team lead | Its own MCP server copy; a model provider or an ICA gateway |

## Two ways to serve

- The `dev` script: `vite` serves the source with hot reload and mounts the bridge.
- The desktop app, or `node mcp/web/serve.mjs`: the app's server serves the `vite build` bundle
  from `dist/` and mounts the same bridge, on `127.0.0.1` only.

The bundle alone, on a static host such as Figma Make's deploy, has no bridge: chat could sign
in, but nothing that needs this machine would work.

## Two kinds of client

- The web app reaches the MCP server only through the bridge, which starts its own copy.
- Claude Code (or any MCP client) can start another copy from `.mcp.json`, which registers
  `orchestrator-bob` with `ORCHESTRATOR_REPO` set to `.` and `ORCHESTRATOR_SECURITY` set to
  `restricted`. `.codex/config.toml` registers the same server, with the same two values, for
  Codex.
- Copies share state on disk: the security level and skills switch file, the chosen-repo file,
  and change records under `~/.orchestrator`. See
  [runtime files, state](../runtime-files/overview.md).

## Outside services

| Service | Reached from | Base URL in code |
|---|---|---|
| Supabase | Browser | The project URL in `VITE_SUPABASE_URL` |
| Anthropic | The `chat` function | `https://api.anthropic.com/v1` |
| OpenAI | The `chat` function | `https://api.openai.com/v1` |
| Google Gemini | The `chat` function | `https://generativelanguage.googleapis.com/v1beta` |
| ICA gateways | The `chat` function; dev-mode CLIs directly | `https://api.servicesessentials.ibm.com/v1`, `https://api.nextgen-beta.ica.ibm.com/ica/v1` |

## See Also

- [processes, spawning](processes.md) -- which process starts which
- [request flow, chat turn](request-flows.md) -- a request end to end
- [bridge, routes](../bridge/overview.md) -- the dev-server side
- [MCP server, protocol](../mcp-server/overview.md) -- the tool server
