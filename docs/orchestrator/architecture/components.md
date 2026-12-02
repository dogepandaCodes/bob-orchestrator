<!-- title: Orchestrator Components -->
<!-- keywords: components, web app, dev-server bridge, MCP server, terminal host -->
<!-- summary: The parts of Orchestrator, where each runs, and what each talks to. -->
# Orchestrator Components

Orchestrator is a single-page React app served by the `vite` dev server, a Node MCP server named
`orchestrator-bob` (version `0.3.0`) that runs IBM Bob for the model, for dev mode a separate
terminal host process, and a Supabase project for accounts.

## Parts

| Part | Runs in | Does | Talks to |
|---|---|---|---|
| Web app | Browser | Chat, the Bob settings page, saved sessions, the dev-mode workspace | Supabase Auth and the two functions; `/bob-api` on the dev server |
| Accounts | Supabase: Auth, the `credentials` table, Edge Functions `keys` and `chat` | Sign-in; sealed provider keys; every provider request, key attached | Provider APIs and ICA gateways over HTTPS |
| Dev-server bridge | The `vite` dev server, plugins `bob-bridge` and `ica-gateway-proxy` | Serves `/bob-api/<route>`, the `/bob-api/term` WebSocket, and the `/ica-gw` forwarder | MCP server over stdio; terminal host over a Unix socket; ICA hosts over HTTPS |
| MCP server | A Node child process | Model-facing tools, plus `orchestrator/<method>` calls for the page | `bob`, `git`, the terminal host in dev mode |
| Terminal host | A detached Node process | Real terminals (ptys) for the orchestrator CLI and each Bob role | The page through the bridge; the MCP server under the CLI |
| Bob Shell | The `bob` command | Runs each role (explorer, verifier, implementer, reviewer) as a Bob custom mode | The repository's files |
| Orchestrator CLI | A pty in the terminal host | Claude Code (`claude`), Codex (`codex`) or OpenCode (`opencode`) as team lead | Its own MCP server copy; a model provider or an ICA gateway |

## Development-only serving

`bob-bridge` and `ica-gateway-proxy` declare `apply: 'serve'`, so they exist only under `vite`
(the `dev` script). The bundle from `vite build` carries no `/bob-api` or `/ica-gw` handler; how a
built app would reach the MCP server is not established.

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
