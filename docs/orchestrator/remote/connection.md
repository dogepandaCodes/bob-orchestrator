<!-- title: Remote Connection -->
<!-- keywords: ssh, ControlMaster, askpass, SSH_ASKPASS, socket forwarding, proxy, remote state -->
<!-- summary: How the bridge connects to a host over ssh, passes ssh's questions to the page, and sends requests there. -->
# Remote Connection

`mcp/remote/connection.mjs` holds one connection at a time for the bridge (`mcp/web/api.mjs`), in
the dev server or the desktop app. It runs the system's own `ssh` (`ORCHESTRATOR_SSH` to name
another), so `~/.ssh/config`, keys, the ssh agent, `ProxyJump` and `known_hosts` apply as they do
in a terminal. Not on Windows, whose OpenSSH can't share one login between connections: there the
bridge has no remote routes and the page no remote button.

## Steps

| Step | ssh run | Page shows |
|---|---|---|
| 1. Master connection | `ssh -M -N` with a control socket, `ServerAliveInterval=15`, `ConnectTimeout=20`; ready once `ssh -O check` answers | Connecting to the host |
| 2. Probe | `sh -s` through the master: system, home, host name, and the Node.js, git, Bob and tar its login shell's PATH finds | Checking the host |
| 3. Copy, once per version | `tar -xzf -` into `~/.orchestrator/server/<version>` (see [host](host.md)) | Copying the server (first time for this version) |
| 4. Agent | `node mcp/remote/agent.mjs <id>` in a session whose input stays open; it answers `__ORCH__ ready` | Starting Orchestrator; on Linux, possibly building terminal support |
| 5. Forwarding | `ssh -O forward -L <local socket>:<host socket>` | Connected |

Every run after the first reuses the master's login. A failed step ends the attempt; the page shows
the reason and ssh's own output.

## The host's requirements, checked in the probe

| Missing | The attempt says |
|---|---|
| Linux or macOS | The host's system isn't one Orchestrator works on |
| Node.js 22.15 or newer on the login shell's PATH | Install it there (for example with nvm), then connect again |
| A Node.js path free of quotes, `$`, backticks or backslashes | It can't be started safely |
| `tar` | Copying the server needs it |

git and Bob are reported, not required: the Bob page and the connected dialog say what is missing.

## What ssh asks

`SSH_ASKPASS` points at a script the bridge writes, `~/.orchestrator/ssh/askpass.sh` (mode `0700`),
which runs `mcp/remote/askpass.mjs` with this app's Node; `SSH_ASKPASS_REQUIRE=force` sends every
question there. The program passes the question over a socket in the same folder (mode `0600`,
with a per-connection token) and prints the answer for ssh.

| ssh asks | Kind | The page offers |
|---|---|---|
| A password, a key's passphrase, a verification code | `secret` | A password field; the answer goes to ssh and is never stored |
| An unknown host's key, ending `(yes/no/[fingerprint])?` | `yesno` | **Trust and connect** (yes) or **Don't connect** (no) |
| `SSH_ASKPASS_PROMPT=confirm` (an agent key that needs confirming) | `confirm` | **Allow** or **Deny** |
| `SSH_ASKPASS_PROMPT=none` (touch a security key) | `notice` | The text only |

Cancelling a question ends the attempt as "You cancelled the login".

## Sockets and processes

- The control, forwarded and askpass sockets live in `~/.orchestrator/ssh/` (mode `0700`); when that
  path is too long for a socket (104 bytes on macOS, with ssh adding 17), in a private folder made
  in `/tmp`.
- Disconnecting closes the agent's input and sends `SIGTERM` to every ssh process the connection
  started; the master then removes its control socket and forwarding. Quitting the process does the
  same for every connection not yet torn down.
- The desktop app and the dev server end the connection when they close (`api.shutdown()`); the
  dev server's retiring of the MCP server on a code change does not.

## Where requests go

| State | `target` | `/bob-api` repository routes and `/bob-api/term` |
|---|---|---|
| Never connected, failed first attempt, or disconnected | `local` | This machine |
| Connected | `remote` | The host, through the forwarded socket (`mcp/remote/proxy.mjs`) |
| Lost after connecting, reconnecting, or a failed reconnect | `remote` | `503` with the reason; the WebSocket is closed |

`/bob-api/remote*`, `/bob-api/dev*` and `/ica-gw` are always answered here. A proxied request keeps
its headers and streams both ways; the page closing it closes the remote one, which cancels a Bob
run there. The master or the agent ending while connected turns the state to `lost`.

## State

`GET /bob-api/remote` answers:

| Field | Meaning |
|---|---|
| `target` | `local` or `remote`, as above |
| `phase` | `idle`, `connecting`, `connected`, `lost` or `failed` |
| `host` | As typed or picked |
| `step` | The step under way, while connecting |
| `prompt` | `{ id, text, kind }` while ssh waits for an answer |
| `error`, `detail` | Why it failed or was lost; ssh's output |
| `info` | The host's `os`, `arch`, `hostname`, `home`, `node`, `git`, `bob`, `version`, and `pty` (whether dev mode's terminals can run) |
| `connectedAt` | When it connected |

`GET /bob-api/remote/hosts` lists the `Host` aliases in `~/.ssh/config` and the files it
`Include`s (patterns with `*`, `?` or `!` left out), each with its `HostName`, `User` and `Port`, and
up to 8 recently connected hosts from `~/.orchestrator/remote.json`.

A typed host is `alias`, `host`, `user@host`, `user@host:port` or `[v6]:port`. One that starts with
`-`, or holds spaces, quotes or shell characters, is refused before it reaches ssh's arguments.

## The page

- The sidebar's **<>** button, above sign-in, opens the dialog; it is filled with the accent while on
  a host, and amber when the connection is lost.
- The dialog lists recent and configured hosts, takes a typed one, shows each step and what ssh
  asks, and once connected shows the host's system, Node.js, Bob, git and terminals, with
  **Disconnect**.
- A question from ssh opens the dialog by itself.
- The page polls the state every 0.6 s while connecting, every 4 s while on a host, else every 30 s
  and on focus. When the machine it works on changes (connected, disconnected, or reconnected after
  a drop) it reloads, so every page reads from the new one.
- While the host is unreachable, a banner at the top offers **Reconnect**.

## See Also

- [host, agent, install](host.md) -- the other end
- [bridge, local-only checks](../bridge/local-only-checks.md) -- what a request passes before it is forwarded
- [architecture, processes](../architecture/processes.md) -- the ssh processes among the others
