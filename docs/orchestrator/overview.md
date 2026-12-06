# Orchestrator Overview

Orchestrator is a local web app in which a chosen model, through ICA or a provider's own API, leads a team of IBM Bob agents (explorers, a verifier, an implementer and a reviewer) against a repository on the same machine. It ships as a React page served by the `vite` dev server, the `orchestrator-bob` MCP server that the dev server and MCP clients such as Claude Code start, a terminal host for dev mode, and a Supabase project that signs users in and keeps their provider keys.

- [architecture, components, processes](architecture/overview.md) -- the parts, who starts whom, and how a request flows
- [build, dependencies, vite config](build/overview.md) -- scripts, toolchain, packages, dev-server and compiler settings
- [MCP server, protocol, security filter](mcp-server/overview.md) -- stdio protocol, page methods, redaction levels, settings file
- [team tools, delegate, playbook](team-tools/overview.md) -- route scanner, delegate, change tools, the team-lead rules
- [Bob roles, modes, reports](bob-roles/overview.md) -- running Bob, role modes, reports and citations, skills, task store
- [changes, worktrees, apply](changes/overview.md) -- change lifecycle, the approval gate, discard
- [repositories, selection, folder dialog](repositories/overview.md) -- choosing the repo and the native folder picker
- [bridge, routes, local-only checks](bridge/overview.md) -- `/bob-api` routes, who may call them, the ICA forwarder
- [dev mode, terminals, CLIs](dev-mode/overview.md) -- the terminal host, orchestrator CLIs, models, Bob panes, workspace
- [remote machines, ssh](remote/overview.md) -- working on a repository on another machine over ssh
- [accounts, sign-in, key store, proxy](accounts/overview.md) -- signing in, the sealed keys, the provider proxy, setup
- [chat, providers, ICA](chat/overview.md) -- the browser chat loop, adapters, ICA connection, effort, keys
- [web app, pages, Bob page](web-app/overview.md) -- shell and themes, chat page, Bob page, Dashboard and saved chats
- [runtime files, state, storage](runtime-files/overview.md) -- server state files, other programs' files, browser storage
- [master doc plan, chunks](master_doc_plan.md) -- source mapping, gaps and exclusions
