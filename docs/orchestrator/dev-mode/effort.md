<!-- title: Effort Levels -->
<!-- keywords: reasoning effort, launcher start line, toolbar menus, remembered choices, default level -->
<!-- summary: Which reasoning-effort levels each model takes, how the launcher takes one from the chat and the toolbar switches it. -->
# Effort Levels

Both sign-ins can start the CLI at a reasoning effort, and it can change mid-session. A level is
used only if it is in the list for the session's model. A model with levels always runs on one;
a model with none (Haiku, some Codex and ICA models) gets no flag and no Effort menu.

## Levels per model

| Sign-in | CLI | Levels |
|---|---|---|
| Own account | Claude Code | `low`, `medium`, `high`, `xhigh`, `max`, with default level `high`; none for Haiku |
| Own account | Codex | The model's supported levels in Codex's models cache, with its default level |
| ICA key | Claude Code | The same five; none when the model name contains `haiku` |
| ICA key | Codex | The levels Codex's built-in catalog lists for the model (`codex debug models --bundled`), matched by name without case or a `provider/` prefix, such as `low` to `max` and `ultra` for `gpt-6.2-sol`; no default level is taken from it. A model the catalog doesn't name, or a Codex without the command: `low`, `medium`, `high` for `gpt-5`, `gpt-6` and `o<digit>` names; else none |
| ICA key | OpenCode | none |

Before a model is chosen, the status route gives the launcher the general ICA set per CLI; for
Codex that is every level its listed catalog models take, in Codex's order.

Codex's catalog is read by running the installed Codex once (offline, 5 s limit, levels and ids
that don't look like ids dropped) and kept until the Codex binary changes, so an update is
picked up without a restart. A failed read is kept the same way, and the fallback list is used.
`ultra` is Codex's level for "maximum reasoning with automatic task delegation"; dev mode starts
Codex with its own sub-agents off (`features.multi_agent=false`), so its delegation part may not
apply.

## Default level

When no level is asked for, or the one asked for is not taken, a model with levels runs on its
default level if the list has one, else `high` if offered, else the middle level (the lower of
two). This holds when a session opens and when the model changes, and a `null` or empty `effort`
on a switch asks for it. A level the model does not take is otherwise refused on a switch.

## How the CLI gets them

- Claude Code: `--model <id>` always for the own account, and `--effort <level>`.
- Codex: `-c model=<id>` always for the own account, and `-c model_reasoning_effort=<level>`,
  each value quoted for TOML.
- Every value comes from a checked list and is a separate argument; no shell is involved.

## Launcher

The launcher has no Model or Effort menu; one read-only line says what the session starts on,
the model's name and the effort that will actually be used. With a key and no model it reads
"the first model the key can use", and its effort adds "if the model takes it".

- The chat's pick applies when the chat is connected and the CLI is OpenCode, Claude Code with
  the `claude` provider, or Codex with the `chatgpt` provider. Its effort is used when it is set
  and not `none`.
- Own account: the chat's model must map to one of the CLI's own models, else the first is used.
  The effort is used only if that model takes it, else its default level.
- ICA key: the chat's effort goes as it is, and the host replaces one the model does not take
  with the model's default level.
- When the chat's pick does not apply, the launcher uses the remembered model and effort below,
  each only if still offered.
- Start sends them inside `auth`.

## Toolbar

The Effort menu sits beside the Model menu and shows only when the current model has levels; it
lists those levels and nothing else. It shares the Model menu's rules: both are shut while a
switch runs or any Bob tab is busy. The Model menu shows when there is more than one model, for
both sign-ins. Both menus show the session's current model and effort, so a `/model` or `/effort`
typed into the Claude Code or Codex pane shows there within 100 ms of the CLI recording it. See [models, switching](models.md).

## Remembered

In `orchestrator.agentKeys.v1`, per CLI: the ICA model (`model`), the own-account model
(`loginModel`) and the effort for each sign-in (`effort`). A switch from the toolbar updates
them, and so does a model or effort that changes between two frames of the same open session,
such as one typed into the Claude Code or Codex pane. A session's first frame, a new session and a resume
write nothing. Start leaves them as stored. The launcher uses each one that is still offered when the
chat's pick does not apply, else the first model and the default level. A stored `default` model
or an empty effort counts as not offered.

## See Also

- [models, switching](models.md) -- the switch and its refusals
- [CLIs, model and effort](clis.md) -- the flags in context
- [workspace, launcher](workspace.md) -- the launcher's fields
- [browser storage, localStorage](../runtime-files/browser-storage.md) -- the stored shape
