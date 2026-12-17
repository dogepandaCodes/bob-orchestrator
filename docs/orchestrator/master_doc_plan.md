<!-- title: Orchestrator Master Documentation Plan -->
<!-- keywords: orchestrator, documentation plan, chunks, source mapping -->
<!-- summary: Chunk map from the bob-orchestrator source tree to the Orchestrator documentation folders. -->
# Orchestrator Master Documentation Plan

Repository `bob-orchestrator` (local checkout), product Orchestrator: a local web app whose chosen
model leads a team of IBM Bob agents against a repository on the same machine, plus the
`orchestrator-bob` MCP server behind it. Source: branch `bob-skills-and-saved-chats` at commit
`91003adc52602b710fab8b3c333b6c81dcfceed8`, plus uncommitted working-tree changes as of 2026-11-24
(dev mode, model filtering, team-lead brief, `apply_change`). Static review; nothing was run.

## Path Conventions

Source paths are relative to the repository root. Aliases:

| Alias | Prefix |
|---|---|
| `{m}` | `mcp/` |
| `{t}` | `mcp/term/` |
| `{l}` | `src/lib/` |
| `{c}` | `src/components/` |
| `{p}` | `src/pages/` |

## Chunk Decomposition and Source Mapping

| Chunk | Component / Area | Source | Documentation Scope | Target | Status |
|---|---|---|---|---|---|
| CHUNK-01 | Architecture | `package.json`, `index.html`, `src/main.tsx`, `src/App.tsx`, `vite.config.ts` (plugin list), `{m}server.mjs` (entry), `.mcp.json` | Parts, processes, how they talk | `architecture` | COMPLETED |
| CHUNK-02 | Build and toolchain | `package.json`, `pnpm-lock.yaml`, `vite.config.ts`, `tsconfig.json`, `.mise.toml`, `src/index.css`, `.figma/make/*`, `desktop/main.mjs`, `desktop/build/*.cjs`, `desktop/build/icon*`, `electron-builder.yml`, `{m}which.mjs`, `{m}web/serve.mjs`, `{m}node.mjs`, `site/*` | Scripts, dependencies, plugins, versions, the desktop app, the download site | `build` | COMPLETED |
| CHUNK-03 | MCP server | `{m}server.mjs`, `{m}redact.mjs`, `{m}settings.mjs`, `{m}statefile.mjs`, `.mcp.json` | Protocol, methods, security filter, settings | `mcp-server` | COMPLETED |
| CHUNK-04 | Team tools and playbook | `{m}repo.mjs`, `{m}playbook.mjs` (incl. `read_knowledge`), `{m}gitops.mjs`, `{m}approvals.mjs`, `{l}approvals.ts`, `{c}ApprovalPrompt.tsx` | Every model-facing tool, route scanner, playbook | `team-tools` | COMPLETED |
| CHUNK-05 | Bob roles | `{m}bob.mjs`, `{m}roles.mjs`, `{m}roles/custom_modes.yaml`, `{m}bobstore.mjs`, `{m}skills.mjs` | Running Bob, role modes, reports, skills | `bob-roles` | COMPLETED |
| CHUNK-06 | Changes and worktrees | `{m}changes.mjs`, `{m}kgupdates.mjs` | Change lifecycle, apply, discard | `changes` | COMPLETED |
| CHUNK-07 | Repositories | `{m}workspace.mjs`, `{m}multirepo.mjs`, `{m}folder-dialog.js` | Repo list, selection, folder dialog | `repositories` | COMPLETED |
| CHUNK-08 | Bridge | `{m}web/api.mjs`, `vite.config.ts` (`bobBridge`), `{l}bridgeStale.ts`, `{c}BridgeStaleBanner.tsx` | `/bob-api` routes, local-only checks, ICA forwarder | `bridge` | COMPLETED |
| CHUNK-09 | Dev mode | `{t}*`, `{m}panes.mjs`, `{m}outside.mjs`, `{m}devsessions.mjs`, `{m}knowledge.mjs`, `{c}HackerLaunch.tsx`, `{c}HackerWorkspace.tsx`, `{c}TermView.tsx`, `{c}KnowledgeTree.tsx`, `{c}KnowledgeReader.tsx`, `{l}term.ts`, `{l}termSocket.ts`, `{l}keepPlace.ts`, `{l}termWheel.ts`, `{l}termUnderline.ts`, `{l}agentKeys.ts`, `{l}resumeAuth.ts`, `{l}knowledge.ts`, `{l}kgPane.ts` | Terminal host, CLIs, panes, models | `dev-mode` | COMPLETED |
| CHUNK-10 | Chat and providers | `{l}useChat.ts`, `{l}providers/*`, `{l}keys.ts`, `{l}ica.ts` | Chat loop, provider adapters, keys, ICA | `chat` | COMPLETED |
| CHUNK-11 | Web app pages | `src/App.tsx`, `{p}*`, `{c}*` (non-dev-mode), `{l}themes.ts`, `{l}bob.ts`, `{l}sessions.ts`, `{l}skillDraft.ts`, `{l}summarize.ts`, `{l}data.ts`, `{l}useModalPresence.ts`, `{l}sessionProvider.ts` | Screens, Bob page, sessions | `web-app` | COMPLETED |
| CHUNK-13 | Accounts | `supabase/config.toml`, `supabase/migrations/*`, `supabase/functions/*`, `supabase/templates/*`, `{l}supabase.ts`, `{l}auth.ts`, `{l}keys.ts`, `{l}providers/transport.ts`, `{c}LoginModal.tsx`, `{c}SessionLock.tsx`, `{c}MoveKeysModal.tsx` | Sign-in, sessions, the key store, the provider proxy, setup | `accounts` | COMPLETED |
| CHUNK-14 | Remote machines | `{m}remote/*`, `{m}shellenv.mjs`, `{m}web/api.mjs` (forwarding), `{l}remote.ts`, `{c}RemoteModal.tsx`, `{c}FolderBrowser.tsx` | Connecting over ssh, the agent on the host, what is copied there | `remote` | COMPLETED |
| CHUNK-12 | Runtime files | Every reader and writer of `~/.orchestrator`, `{m}*.local.json` (read only before the move), browser storage, Bob's databases | State files, owners, lifetimes | `runtime-files` | COMPLETED |

## Gaps and Open Questions

- The Windows build has not been run on Windows; dev mode there would need node-pty on a named
  pipe and a way to hand the CLIs their multi-line arguments.
- The git tools' push and pull request were tested against a local bare repository, not GitHub;
  remote machines against a local sshd, not a Linux host (node-pty's build there is untested).
- Whether ICA serves `/v1/responses`, which Codex needs in dev mode.
- Bob's own formats the code depends on (task database schema, interface markers, flag
  semantics such as `--auto-approve`) are described only by comments; Claude Code's projects
  folder and Codex's state database likewise.
- Dashboard usage bars for non-ICA connections are sample data (`src/lib/data.ts`).
- The accounts functions were tested against a fake Supabase, not a real project; whether ICA's
  gateways answer from Supabase's network is untested.
- Change records under `~/.orchestrator/changes` and `hacker/host.log` are never cleaned up.
- Nothing checks that installed packages match the lockfile.

## Excluded From Documentation

- `archive/` (two earlier copies of the app), `node_modules/`: cataloged only.
- `src/imports/` images and pasted design notes, `context/ica-openapi.yaml` (ICA's API description):
  cataloged only.
- `context/CLAUDE.md`, `context/PROJECT_CONTEXT.md`, `mcp/README.md`, `AGENTS.md`, `CLAUDE.md`: the
  project's own notes, used only as labeled secondary sources.
- `.claude/`, `.bob/`: local tool settings, not product source. `.codex/config.toml` registers the
  server for Codex and is covered in `architecture`.
- Secrets (agent keys, provider keys, `CREDENTIALS_KEY`) are described by purpose only.

## See Also

- [orchestrator, overview](overview.md) -- product overview and chunk index
