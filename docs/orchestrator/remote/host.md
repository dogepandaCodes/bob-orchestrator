<!-- title: Remote Host -->
<!-- keywords: agent.mjs, server bundle, node-pty build, ~/.orchestrator/server, Unix socket -->
<!-- summary: What the app copies to a remote host, what the host needs, and how the agent runs there. -->
# Remote Host

## What is copied

`mcp/remote/bundle.mjs` gathers, once per process:

| Part | Files |
|---|---|
| `mcp/` | Everything but `*.local.json*`, `README.md` and `.DS_Store` |
| `node_modules/ws` | All but Markdown |
| `node_modules/node-pty` | `package.json`, `binding.gyp`, `LICENSE`, `scripts/`, `src/unix/`, `lib/**/*.js` (no tests), and the macOS builds |
| `node_modules/node-addon-api` | All but Markdown, to build node-pty |
| `node_modules/@xterm/headless`, `node_modules/@xterm/addon-serialize` | `package.json`, `LICENSE` and the built `lib*/` code: each pane's screen, which the terminal host loads as it starts |
| `package.json` | Written for the copy: names node-pty and ws, so `npm rebuild node-pty` finds them |

The version is the first 16 hex digits of a SHA-256 over every file's name, mode and bytes, so the
same code gives the same folder. The archive is a gzipped ustar written by `mcp/remote/tar.mjs`
(about 280 KB), unpacked with the host's `tar` into `~/.orchestrator/server/<version>.partial`
under `umask 077`, then renamed into place. A probe that finds `mcp/remote/agent.mjs` there skips
the copy. Earlier versions are left on the host.

## The agent

`mcp/remote/agent.mjs` starts, in order:

1. Takes the login shell's environment (`$SHELL -ilc`, as the desktop app does, through
   `mcp/shellenv.mjs`): ssh starts it from a non-interactive shell, which skips `~/.bashrc`, where nvm,
   Bob and `BOB_API_KEY` usually are. The key is read this once, when the agent starts; it is not
   read again when dev mode opens (that refresh is the desktop app's only). A reconnect with a
   changed key replaces an idle terminal host there, which keeps one with a session open.
   When the login shell's profile exports no key, the agent tries zsh's and bash's, whichever is
   installed and isn't `$SHELL`, as interactive login shells (5 s each), and takes only
   `BOB_API_KEY` from them: a key kept in `~/.zshrc` on a host whose login shell is bash is found.
   It prints `__ORCH__ bobKey={ set, shell, from }`: whether there is a key, the login shell's name,
   and the shell whose profile had it; never the key. With none, its log names the profile to add
   it to. It sets `ORCHESTRATOR_REMOTE=1`, which the bridge, the terminal host and Bob's panes inherit.
2. Checks node-pty loads (below).
3. Serves the bridge (`createApi` with `remote: false`) on `~/.orchestrator/remote/<id>.sock`, mode
   `0600` in a `0700` folder, or in a private `/tmp` folder when that path is too long. The socket's
   mode is the access check: `trusted` accepts every request on it.
4. Prints `__ORCH__ ready={ socket, pty, node, platform }`.

Until the user picks a project, its MCP server works in `~/.orchestrator/Choose a project`. It stops
when its input closes (a disconnect or a dropped connection), `SIGTERM` or `SIGHUP`: it retires its MCP
server, which finishes the work in hand, and removes its socket. The terminal host it started stays,
as it does locally, so dev mode carries on after a reconnect.

## node-pty on Linux

node-pty ships builds for macOS and Windows only, so on Linux the agent builds it once per host,
before it serves. The build runs npm's own `node-gyp rebuild` in the copy's node-pty (no install
scripts, no registry), against this Node's headers (`<prefix>/include`) copied to `nodedir/` with
`-std=gnu++20` lowered to `gnu++17`: node-pty uses only Node-API, and older compilers such as RHEL
8's gcc 8 don't know C++20; nothing is downloaded. It uses the newest Python 3.8 or later on the
PATH and the newest `/opt/rh/gcc-toolset-N` when one is installed.

| Situation | What happens |
|---|---|
| node-pty loads | Nothing |
| An earlier copy's folder holds a `pty.node` for the same node-pty that loads | Copied in; no build |
| The copy has no `binding.gyp` or `src/unix/pty.cc` | No build; dev mode says to update Orchestrator |
| A C++ compiler, `make`, Python 3.8+ or node-gyp (or `npm`) is missing | No build; dev mode says which to install |
| The tools are there | Build, with the page's step reading "Building terminal support"; the output goes to `pty-build.log` in the copy |
| The build failed less than an hour ago (`.pty-build-failed`) | No build; dev mode gives the saved reason, the log, and that deleting the marker retries at once |

A failure's reason is the build output's first two error lines, not node-pty's load error.

When node-pty is missing, `ORCHESTRATOR_PTY_MISSING` holds the reason and `/bob-api/hacker/open`
answers `400` with it, rather than waiting for a terminal host that cannot start. Chat and the Bob
page work either way.

## Needed on the host

| Tool | For |
|---|---|
| Node.js 24 or newer, on the login shell's PATH | Bob Shell (24); the agent and the MCP server start on 22.15, which the probe checks |
| git | Changes, in worktrees |
| Bob Shell, with `BOB_API_KEY` exported in the login shell's profile (`echo $SHELL`: `~/.bashrc` for bash, `~/.zshrc` for zsh; another shell's is a fallback) and the license accepted once | Every role run; without the key Bob waits for a browser sign-in that can't finish there, and each Bob pane says so before it starts |
| A coding CLI | Dev mode |
| A C++ compiler, `make`, `python3` (Linux) | Dev mode's terminals, once |
| `tar` | The copy |
| sshd allowing socket forwarding (`AllowStreamLocalForwarding`, on by default) | Reaching the agent |

## See Also

- [connection, ssh, askpass](connection.md) -- the steps that start the agent
- [dev mode, terminal host](../dev-mode/terminal-host.md) -- what runs on the host in dev mode
- [runtime files, server files](../runtime-files/server-files.md) -- `~/.orchestrator` on either machine
