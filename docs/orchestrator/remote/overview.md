<!-- title: Remote Machines -->
<!-- keywords: remote, ssh, VM, Remote-SSH, agent, tunnel -->
<!-- summary: Working on another machine over ssh: what runs where, and where each part is described. -->
# Remote Machines

Orchestrator can work on a repository on another machine, over ssh, the way VS Code's Remote-SSH
does. The page stays on this machine; the bridge sends its repository routes to a copy of the
bridge on the host, so the MCP server, the Bob runs, the worktrees and dev mode's terminals all run
there, with the host's files and tools.

| Stays on this machine | Runs on the host |
|---|---|
| The page, sign-in and the account's keys | The MCP server and every Bob run |
| The chat's providers and the ICA forwarder (`/ica-gw`) | The repository, its worktrees and changes |
| ssh, its config, keys and agent | Dev mode's terminal host, the orchestrator CLI and the role panes |
| The dev server's own routes (`/bob-api/dev`) | Skills, knowledge graphs, conversation records, `~/.orchestrator` |

- [connection, ssh, askpass](connection.md) -- how the app connects, asks the user what ssh asks, and routes requests
- [host, agent, install](host.md) -- what is copied to the host, what it needs, and how the agent runs there

## See Also

- [bridge, routes](../bridge/routes.md) -- the `/bob-api/remote` routes and which routes go to the host
- [repositories, selection](../repositories/selection.md) -- choosing a folder on the host
