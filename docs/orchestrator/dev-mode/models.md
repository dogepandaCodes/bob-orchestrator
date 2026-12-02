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
2. Keep the CLI's family, minus embedding, speech, image, realtime, moderation and rerank models:
   names containing `claude` and `opus`, `sonnet` or `haiku` for Claude Code; `gpt`, `codex` or
   an `o<digit>` name for Codex; every chat model for OpenCode. Claude Code recognizes only those
   three tiers: with another Claude name, such as ICA's `claude-advantage-assist`, it warns that
   it doesn't know the model and assumes a context window, so such names are not offered.
3. Try each once, six at a time, in the CLI's own format, asking for the smallest answer:

| CLI | Request |
|---|---|
| Claude Code | `POST /v1/messages`, `max_tokens: 1`, `anthropic-version: 2023-06-01` |
| Codex | `POST /v1/responses`, `max_output_tokens: 16` |
| OpenCode | `POST /v1/chat/completions`, `max_tokens: 1` |

A 2xx or a `429` answer means usable. Anything else, or no answer in 30 seconds, puts the model
in `refused` with its status and the gateway's message.

- No family models listed, or none usable: opening fails and says why.
- The result is remembered for 30 minutes, keyed by a hash of CLI, gateway and key.
- Models are ordered Opus, Sonnet, Haiku, then the rest, newest version first within each.

## Starting model

The page sends the chat's model when it applies to the CLI (OpenCode, Claude Code with the
`claude` provider, Codex with the `chatgpt` provider), else the model last used for that CLI. The
host takes an exact match first, then a usable model whose id differs only by a vendor prefix
(the part before the last `/`). If none is usable, the pick is the first
usable match: Claude Code `opus`, then `sonnet`; Codex `gpt-5` with `codex`, then `gpt-5`, then
`gpt-4.1`; OpenCode `claude` with `sonnet`, then `gemini` with `pro`, then `gpt-5`; else the first
usable model. Claude Code's opus, sonnet and haiku aliases map to the newest usable model of each.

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

The toolbar's Model menu lists the session's models, by name: with a key the usable ones, naming
the refused; with the own account the list above. It shows when there is more than one model,
for both sign-ins. An Effort menu sits beside it when the current model takes levels. Either
sends `POST /bob-api/hacker/model` with `{ model?, effort? }`, which refuses:

- a model not in the list (the own account's list is read again when a model is asked for), or
  an effort the target model does not take (an effort-only request uses the session's list);
- while a switch is already running;
- while any Bob tab is busy or reserved, because restarting the CLI ends its tool calls.

A request that changes neither model nor effort returns at once. When the model changes and no
effort is given, the current effort stays if the new model takes it, else the model's default
level (see [effort levels](effort.md)). A `null` or empty `effort` asks for that default level
too, so a model with levels always runs on one. Otherwise the CLI is stopped (`SIGTERM`, `SIGKILL` after 4 s) and
started on the new model and effort in the same conversation; see
[CLIs, conversation on restart](clis.md). The page remembers the result for the next start.

## Known gaps

- The checks spend one tiny request per listed family model at each uncached start.
- Whether ICA serves `/v1/responses` for Codex is not established by this repository.

## See Also

- [CLIs, ICA sign-in](clis.md) -- how the chosen model reaches the CLI
- [effort levels, per model](effort.md) -- what each model takes
- [workspace, toolbar](workspace.md) -- the model and effort menus
- [chat, ICA](../chat/ica.md) -- the chat's own ICA connection
