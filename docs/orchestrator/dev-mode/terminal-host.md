<!-- title: Terminal Host -->
<!-- keywords: terminal host, term.sock, WebSocket, session, team/run -->
<!-- summary: The detached process that owns dev mode's terminals, its socket routes, and its session. -->
# Terminal Host

A long-lived Node process owns every terminal, so terminals survive a dev-server restart and a
page reload. It listens only on the Unix socket `~/.orchestrator/term.sock` (mode `0o600`); on
Windows on the named pipe `\\.\pipe\orchestrator-term-<12 hex of the home folder's sha1>`.

## Routes on the socket

| Route | Body | Does |
|---|---|---|
| `GET /health` | none | `{ ok, version, pid, session, key }`; `key` is a fingerprint of the `BOB_API_KEY` the host started with (12 hex characters of its SHA-256), `""` when unset, never the key |
| `GET /session` | none | The session info below, or `{ open: false }` |
| `POST /session/open` | `{ repo, cli, auth, appearance?, resume? }` | Opens the session, answering once the CLI is started, or reopens a past conversation (`resume`, see [session history](session-history.md)); see [CLIs](clis.md) and [models](models.md) |
| `POST /session/model` | `{ model?, effort? }` | Claude Code switches model or effort in its running session; Codex and OpenCode restart on it; see [models](models.md) |
| `POST /session/close` | none | Ends every pane (`SIGTERM`, then `SIGKILL` after 1.5 s); a second close waits for the first |
| `POST /team/run` | `{ role, prompt, workspace, resume, readOutside }` | One role run in a pane; answers when Bob does, or streams (below) |
| `POST /shutdown` | none | Closes the session and exits |
| `WS /ws` | Frames | The page's connection, through the bridge |

Errors come back as `400` with `{ error }`; an open while a close is still under way is refused with "Dev mode is still turning off. Try again in a moment.", so two sessions' CLIs never run together, and an open while another is still starting with "Dev mode is already starting. Try again in a moment." `/team/run` has no time limit; closing the request cancels it.

With `accept: application/x-ndjson`, `/team/run` streams JSON lines: a `{ status }` line as the
run moves on (queued, starting Bob, giving it the task, Bob working) and every 30 seconds, then
one `{ result }`. The MCP server asks for this, passes each status on as the call's progress,
and gives up on a stream silent for 120 seconds.

## WebSocket frames

| Direction | Frame |
|---|---|
| Host to page | `{ t: "session", session }` on connect and on every change |
| Host to page | `{ t: "snap", id, d }`: a pane's screen and up to 2000 lines of scrollback, on connect and on request. It holds only the output written before it; later output follows it, and a request while one is pending is ignored |
| Host to page | `{ t: "out", id, d }`: output, batched every 8 ms |
| Page to host | `{ t: "in", id, d }` typing; `{ t: "size", id, cols, rows }`; `{ t: "snap", id }` |
| Page to host | `{ t: "appearance", dark, panes }`: the page's terminal colours, on connect and on change |

A snapshot is xterm's serialization of the pane, which restores the screen, the alternate buffer and
the input modes, mouse tracking among them, but not the mouse report format. The pane follows the
format the program sets (`?1006` SGR or `?1016` SGR in pixels, the last one turned on; turning it
off or a full reset `ESC c` returns to the default) and adds it after the serialization. Codex turns
on any-motion tracking with SGR reports in its alternate screen; without the format a page that took
a snapshot sent old-style reports, which Codex misreads past column 95, so its wheel and drag
selection stopped working.

Frames are at most 4 MiB. Sizes are clamped to 20 to 500 columns and 5 to 300 rows; a `size` frame with a non-finite value is ignored. Each session's panes reuse the pane ids, so once a session has closed, its panes' late output, the output not yet sent, and the snapshots on their way to a page are dropped, and a snapshot held for one pane is not taken for another's with the same id.

## Colours

`appearance` is `{ dark, panes: { orchestrator, bob: { background, foreground } } }`, colours as `#rrggbb`; anything else is ignored. The page sends only the neutral base, never a
provider's colours. The host keeps the latest (dark until a page sends one) and each pane answers from it. Before each start of the orchestrator's CLI, a model switch included, the host picks
its provider from the session's CLI and model: Claude Code is Claude, Codex ChatGPT, OpenCode its model's provider (none if unrecognised). The pane then answers from that provider's palette, as the
page draws it ([workspace, colours](workspace.md)), in the current `dark`; with none, from the base. A host open from before this change keeps old code until its session closes: turn Dev mode off and on.

| Program asks | Pane answers |
|---|---|
| `OSC 10 ; ?` / `OSC 11 ; ?` | Its foreground / background as `rgb:rrrr/gggg/bbbb` |
| `CSI ? 996 n` | `CSI ? 997 ; 1 n` (dark) or `2 n` (light) |
| `CSI ? 2031 $ p` | Whether it subscribed to scheme reports |
| `CSI ? 2031 h` / `l` | Subscribes or unsubscribes; a change then sends that same report |

The host answers because a program asks once at start and may not wait for a page: Bob waits 100 ms, and may start with no page connected. When colours change, the orchestrator pane nudges a live CLI that uses focus reports (mode 1004) but did not subscribe to 2031 with a debounced focus cycle (`\x1b[O\x1b[I` when focused, `\x1b[I\x1b[O` when not), leaving it in its focus state so it re-queries `OSC 10`/`11` and redraws. Claude Code's pane alone is started with `recolour`: its output passes through a recolour layer before the headless copy and the pages see it, so snapshots match the live stream. The layer rewrites only truecolor foregrounds, in plain, colon and combined `SGR` forms. Claude Code's warning and shimmer colours (dark, light and daltonized) and the shades between them and its own orange become Claude orange and its shimmer; a fade from a warning colour toward the pane's background or foreground, or white, becomes the same fade from the orange. Its other yellows and oranges (rainbow, fast mode, chrome) and most common syntax-highlight yellows stay as drawn, as do backgrounds, basic `SGR` 33 and 93, and 256-colour yellows. A sequence cut at a chunk's end is held for the next chunk and released when the CLI exits. Into the host log go, once per colour and at most 60 per start, foregrounds left alone that lie near a warning colour or are warm and saturated, and once per start a basic or 256-colour yellow foreground; never any text.

## Session

| Field | Content |
|---|---|
| `repo`, `cli`, `cliName`, `opened` | Where, which CLI, its display name, when |
| `record` | The id of the conversation's history record, or `null`; its file is written at the first Enter typed into the CLI, see [session history](session-history.md) |
| `auth` | `kind` (`ica` or `login`), `model` and `effort` (`null` only for a model with no levels), and for ICA the `gateway`; never the key |
| `models`, `labels`, `efforts`, `refused`, `switching` | Models to pick, each one's name, each model's levels, ICA's refused; with a key the first frames hold only what the scan has answered, and one frame carries the full lists when it ends; see [models](models.md), [model scan](model-scan.md) |
| `context` | `{ used, window, model }` for the orchestrator's conversation, or `null`; read every 2 s while a page is connected, see [context meter](context-meter.md) |
| `panes` | `id`, `title`, `kind`, `role`, `slot`, `alive`, `starting`, `cols`, `rows`, `busy` (a run holds the tab, from its claim to its end, as the model switch counts it; not set by what is typed to Bob directly) |

Panes are `orchestrator` and `<role>-<n>` for `explorer`, `verifier`, `implementer` and
`reviewer`. Each role starts with one tab and grows to at most 3 explorers, 2 verifiers, 2
implementers and 2 reviewers. The orchestrator's CLI starts on its first `size` frame, or after 1.5 seconds without one; while it waits, `starting` is `true` and typing into it is ignored. On an exit, Enter starts afresh; a model switch that restarts the CLI marks the pane as restarting, keeps the pane's screen until the new CLI draws, and does not repeat the intro banner. A Claude Code switch in its session types `/model` and `/effort` into the pane from the host, which the page's typing record does not see, and leaves the pane as it is. A `/model` or `/effort` the user types into Claude Code's or Codex's pane is read from the transcript or `config.toml` and rollout file, which the host polls every 100 ms, and changes `auth` without a restart; the new `session` frame is sent at once, not batched; see [models](models.md). See [CLIs](clis.md) for the size it starts at.

## Role runs

- At most `BOB_MAX_PARALLEL` runs at once (default `3`); the rest wait in line. A freed slot
  passes straight to the next run, and a run cancelled while waiting leaves the line (it could
  once take a freed slot and drop it, stranding the runs behind it).
- A run takes, among the role's idle tabs: the one holding the resumed task; else one whose Bob
  is open in the same folder and not yet asked anything; else one holding no agent; else a new
  tab while under the role's limit; and only then the tab idle longest, whose agent goes. This
  keeps an agent in its tab for a later round: Claude Code runs these calls one at a time, so two
  reviews meant as parallel ran in turn and the second used to take the first one's tab.
- Nothing in a run waits without an end of its own; see [Bob panes, one run](bob-panes.md).
  Claude Code's idle timeout drops a call without sending `notifications/cancelled`, so a run
  that waited for ever held its slot, and every run queued behind it, until the host stopped.
- The reply is `{ ok, text, taskId, meta }`, or `{ ok: false, error }` with `gone` or `cancelled`.

## Lifetime and version

- The bridge starts it detached, output to `~/.orchestrator/hacker/host.log`; a Node that can't start fails the open.
- Its version is a hash of its own `.mjs` files and eight shared server modules; its `key` fingerprints the `BOB_API_KEY` its panes inherit. The bridge replaces a host when either differs from what it would start now (one too old to report `key` differs), and only when no session is open: a host with a session is never touched. See [processes, terminal host](../architecture/processes.md).
- It binds the socket only if no live host answers there, removes the socket file only if it is
  still its own, and exits after ten minutes with no session and no page connected.

## See Also

- [Bob panes, runs](bob-panes.md) -- what a role run does in its pane
- [CLIs, orchestrator pane](clis.md) -- the top pane
- [context meter, readings](context-meter.md) -- what fills `context`
- [bridge, local-only checks](../bridge/local-only-checks.md) -- how the page reaches the socket
