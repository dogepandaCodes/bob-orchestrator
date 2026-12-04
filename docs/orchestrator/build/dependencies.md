<!-- title: Orchestrator Dependencies -->
<!-- keywords: dependencies, versions, lockfile, xterm, node-pty -->
<!-- summary: Every package Orchestrator declares, the version the lockfile pins, and the code that uses it. -->
# Orchestrator Dependencies

Ranges come from `package.json`; pinned versions from `pnpm-lock.yaml`.

## Runtime dependencies

| Package | Range | Locked | Used by |
|---|---|---|---|
| `react`, `react-dom` | `^19.0.0` | `19.2.4` | The web app |
| `@supabase/supabase-js` | `2.119.0` (exact) | `2.119.0` | Sign-in and the session in the page; see [accounts](../accounts/overview.md) |
| `@xterm/xterm` | `^6.0.0` | `6.0.0` | The page's terminal view in hacker mode |
| `@xterm/addon-fit` | `^0.11.0` | `0.11.0` | Sizes the page's terminal to its box |
| `@xterm/headless` | `^6.0.0` | `6.0.0` | The terminal host's copy of each screen |
| `@xterm/addon-serialize` | `^0.14.0` | `0.14.0` | Snapshots a host screen for a page that connects |
| `node-pty` | `^1.1.0` | `1.1.0` | The terminal host's pseudo-terminals |
| `ws` | `^8.23.0` | `8.23.0` | The terminal host's WebSocket server |

## Development dependencies

| Package | Range | Locked |
|---|---|---|
| `vite` | `^8.0.5` | `8.0.5` |
| `electron` | `45.3.4` (exact) | Not in `pnpm-lock.yaml`; the [desktop app](desktop-app.md)'s runtime |
| `electron-builder` | `26.18.1` (exact) | Not in `pnpm-lock.yaml`; packages the desktop app |
| `@vitejs/plugin-react` | `^6.0.0` | `6.0.1` |
| `tailwindcss`, `@tailwindcss/vite` | `^4.0.0` | `4.2.2` |
| `typescript` | `^5.7.0` | `5.9.3` |
| `@types/node` | `^22.0.0` | `22.19.17` |
| `@types/react` | `^19.0.0` | `19.2.14` |
| `@types/react-dom` | `^19.0.0` | `19.2.3` |
| `@types/ws` | `^8.18.2` | `8.18.2` |
| `oxfmt` | `^0.2.0` | `0.2.0` |

## No server dependencies

The MCP server imports only Node built-ins (`node:fs`, `node:child_process`, `node:readline`,
`node:sqlite` and others); the npm packages above serve the page and the terminal host. The dev
bridge loads the terminal host's client code into the `vite` process.

## External programs

| Program | Needed for | Found as |
|---|---|---|
| `bob` (Bob Shell) | Every role call; without it the route tools still work from a source scanner | `BOB_BIN`, else `bob` on `PATH` |
| `git` | Change worktrees, repo detection | `git` on `PATH` |
| `claude`, `codex`, `opencode` | Hacker mode's orchestrator pane | On `PATH`; the launcher shows each one's install command |
| `osascript` | The macOS folder dialog | See [repositories, folder dialog](../repositories/overview.md) |

## Fonts

The global stylesheet imports Inter, Lora and JetBrains Mono from Google Fonts at load time, then
`tailwindcss`, and excludes the server folder and the download site (`site/`) from Tailwind's class
scan with `@source not`.

## See Also

- [scripts, toolchain](scripts-and-toolchain.md) -- how they are installed and run
- [vite config, TypeScript](vite-config.md) -- the build settings
- [dev mode, terminal host](../dev-mode/overview.md) -- the terminal packages at work
