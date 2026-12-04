<!-- title: Dev Mode Models -->
<!-- keywords: usable models, ICA key check, probe, model switch, own-account models -->
<!-- summary: How an ICA key is checked, which models each sign-in offers, and how a model or effort switch works. -->
# Dev Mode Models

With an ICA key, opening a session first checks the key and finds which models it can use with
the chosen CLI. With the CLI's own account, the page offers the CLI's own list (below). Either
sign-in can also set a reasoning effort; see [effort levels](effort.md).

## Finding usable models

1. `GET <root>/v1/models` with the key as a bearer token. A non-2xx answer fails with
   `ICA refused the key` and the gateway's message.
2. Keep the CLI's family, minus embedding, speech, image, realtime, moderation and rerank models
   (case and vendor prefix ignored): `claude` with `opus`, `sonnet` or `haiku` for Claude Code;
   `gpt`, `codex` or an `o<digit>` name for Codex; for OpenCode, those Claude tiers, `gpt` or
   `o<digit>` names without `codex` (they need `/v1/responses`), and `gemini`. ICA's advantage
   and assist models, such as `gpt-advantage-assist` and `claude-advantage-assist`, are offered
   to none of the three; nor are Llama, Mistral, Granite and the like.
3. Try each once, six at a time, in the CLI's own format, for the smallest answer ([model scan](model-scan.md)):

| CLI | Request |
|---|---|
| Claude Code | `POST /v1/messages`, `max_tokens: 1`, `anthropic-version: 2023-06-01` |
| Codex | `POST /v1/responses`, `max_output_tokens: 16` |
| OpenCode | `POST /v1/chat/completions`, `max_tokens: 1` |

A 2xx or a `429` answer means usable. Anything else, or no answer in 30 seconds, puts the model
in `refused` with its status and the gateway's message.

- No family models listed, or none usable: opening fails and says why.
- A complete, successful scan is remembered for 30 minutes, keyed by a hash of CLI, gateway and key.
- Models are ordered Opus, Sonnet, Haiku, then the rest, newest version first within each.

## Starting model

The page sends the chat's model when it applies to the CLI (OpenCode, Claude Code with the
`claude` provider, Codex with the `chatgpt` provider), else the model last used for that CLI. The
host takes an exact match first, then a usable model whose id differs only by a vendor prefix
(the part before the last `/`). If none is usable, the pick is the first
usable match: Claude Code `opus`, then `sonnet`; Codex `gpt-5` with `codex`, then `gpt-5`, then
`gpt-4.1`; OpenCode `claude` with `sonnet`, then `gemini` with `pro`, then `gpt-5`; else the first
usable model. With a key it starts as soon as that pick has answered; see [model scan](model-scan.md).

## Own-account models

The status route lists them per CLI before any session, as `{ id, label, efforts, defaultEffort }`.
There is no `default` entry; the first is the start when none is named:

| CLI | List |
|---|---|
| Claude Code | `claude-opus-5-5` (Opus 5.5), `claude-sonnet-5-5` (Sonnet 5.5), `claude-haiku-5-5` (Haiku 5.5); `defaultEffort` is `high` for Opus and Sonnet |
| Codex | The models in Codex's models cache that it lists as visible, by priority, named by display name |
| OpenCode | none: it signs in with a key only |

The Codex cache is read afresh each time, and ids that do not look like plain ids are skipped. A
missing or unreadable cache gives an empty list: the launcher says the CLI has no models
available and Start stays off, and opening fails saying the models cache could not be read and
to run the CLI once and sign in. A model outside the list is refused. From the chat's model, the
launcher picks Claude Code's entry of the same tier (`opus`, `sonnet` or `haiku` in the id; a
`fable` id maps to none) and Codex the id without its vendor prefix, else the first. A stored or
recorded `default` is not in the list, so it counts as none.

## Names

Each session carries a name per model in `labels`: the list's label for the own account; for ICA,
one helper that reads the id, so `claude-opus-5-5` is `Opus 5.5`, `claude-sonnet-4-5-20250929`
is `Sonnet 4.5`, and a vendor prefix such as `anthropic/` is dropped. Any other id is shown as
it is. The launcher's start line and the history list use the same helper; menu items keep the
raw id as a tooltip.

## Switching

The toolbar's Model menu lists the session's models, by name: with a key the usable ones found so
far, naming the refused; with the own account the list above. It shows when there is more than
one model, for both sign-ins. An Effort menu sits beside it when the current model takes levels.
Either sends `POST /bob-api/hacker/model` with `{ model?, effort? }`, which refuses:

- a model not in the list (the own account's list is read again when a model is asked for), or
  an effort the target model does not take (an effort-only request uses the session's list);
- while a switch is already running or the orchestrator is starting;
- while any Bob tab is busy or reserved, because restarting the CLI ends its tool calls;
- while a running Claude Code is replying: its busy line (a spinner glyph, a phrase ending in
  an ellipsis, then a parenthesis holding `esc to interrupt`) is among the few non-empty rows just above its input box, or
  in the bottom 8 rows when no input row shows. The check waits until the pane's output so far
  is parsed. Text higher up the screen, or in or under the input box, never counts, so a reply
  that quotes the phrase or half-typed input does not block a switch.

A request that changes neither model nor effort returns at once. When the model changes and no
effort is given, the current effort stays if the new model takes it, else the model's default
level (see [effort levels](effort.md)). A `null` or empty `effort` asks for that default level
too, so a model with levels always runs on one.

A running Claude Code switches in its session, with no restart and no redraw: the host clears
the half-typed input (Ctrl+E, Ctrl+U), types `/model <id>` and Enter, then `/effort <level>` and
Enter if the model changes (Claude Code may reset the effort) or the effort does, and the new
level is not none. Each has 5 s to show new output confirming it (`Set model to`,
`Kept model as`, or a line setting the effort). The CLI may save the choice in its own user
settings. A command that is turned down or not confirmed is logged, and that switch restarts the
CLI as below. On a toolbar switch, Codex, OpenCode and a Claude Code that has exited always restart: the CLI is stopped (`SIGTERM`,
`SIGKILL` after 4 s). The pane marks itself as restarting so exit cleanup skips leaving the
alternate screen, and the intro banner is not repeated. The pane keeps its screen until the
new CLI draws. It then starts on the new model and effort in the same
conversation (OpenCode sets `model: "ica/<id>"` in its config, with `--standalone` and older
`--model ica/<id>` if detected from help); see [CLIs](clis.md). The page remembers the result for the next start. A `/model` typed into the Codex pane is followed without a restart (below).

## Typed into the pane

A `/model` or `/effort` typed into the Claude Code pane switches the CLI itself, so the host
follows it in the conversation's transcript. At each CLI start (a resume included) and after its
own switch, the host marks the end of that file, so earlier commands, and the ones it typed, are
not replayed. Every 100 ms, unless a switch or start is under way, it looks at the file. A look
is one `stat` of the remembered path and ends there unless the file has grown; then it reads only
the bytes added since, up to the last complete line, and parses only the lines that hold a
command's output (`local-command-stdout`). So the toolbar follows within one look, 100 ms at
most, of Claude Code writing the answer; the frame to the page is sent at once.
Claude Code's answers there (`Set model to`, `Kept model as`, `Set effort level to`; backticks,
bold codes and a `(this session only)` note ignored) give the latest model
name and effort. A name is matched to a session model by id, ignoring any vendor prefix, else by
display name; several matches go to the status line's model if it is one, else the first listed.
A name that matches none (`Default`) changes nothing and is logged.

The file's path is found first where Claude Code keeps it for the session's folder (the folder's
path with each character that is not a letter or digit as `-`, under the `projects` folder of
`CLAUDE_CONFIG_DIR` or `~/.claude`), by one existence check per look. Failing that, every folder
under `projects` is searched, at most once a second. The path is remembered until the next CLI
start, switch or new conversation, or a failed `stat`. An error that repeats is logged once, and
again if it clears and returns.

For Codex, the host stats `config.toml` (`$CODEX_HOME/config.toml` or `~/.codex/config.toml`) every
100 ms and reads it when size or mtime changes. Values are baselined at every start, resume and
switch; a change seen without recent typing is absorbed into the last-seen values and never applied
later. If a top-level `profile = "<name>"` is set, it reads `[profiles.<name>]`, falling back to
top-level keys. It acts only when parsed values differ from `lastSeen` and the user typed into the
orchestrator pane within the last 5 s. As a correction path, when the thread's rollout file
(`rollout_path`) is first found, the host scans backward boundedly for an entry since the CLI start,
then follows appended complete lines by byte offset, taking the newest `thread_settings_applied` or
`turn_context` entry whose timestamp is at or after the CLI start and after the last typed change applied.
The rollout path is exposed by the context reader without extra queries.

The session then takes the model and the reported level if the model takes it. With no level, the
current effort stays if the model takes it, else the model's default level; a level it does not
take is ignored and logged. If nothing changed, nothing happens; else the record is bumped and
the page is told. Nothing is typed and nothing restarts. The page remembers the result as
for a toolbar switch.

## Known gaps

- The checks spend one tiny request per listed family model at each uncached start.
- Whether ICA serves `/v1/responses` for Codex is not established by this repository.
- A Codex pick equal to `config.toml`'s current values changes nothing there, showing at next turn.
- Another Codex process writing new values within 5 s of typing could be taken as the user's pick.

## See Also

- [CLIs, ICA sign-in](clis.md) -- how the chosen model reaches the CLI
- [effort levels, per model](effort.md) -- what each model takes
- [workspace, toolbar](workspace.md) -- the model and effort menus
- [chat, ICA](../chat/ica.md) -- the chat's own ICA connection
