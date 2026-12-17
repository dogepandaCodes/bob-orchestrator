<!-- title: Other Programs' Files -->
<!-- keywords: Bob plugin, bob.db, skills folders, Claude Code projects, Codex state -->
<!-- summary: Files belonging to Bob, Claude Code and Codex that Orchestrator reads or writes, and why. -->
# Other Programs' Files

## Written

| Path | Content | When |
|---|---|---|
| `~/.bob/plugins/orchestrator/custom_modes.yaml` | The four role modes | Server start (when Bob is installed) and before each role run, if missing or different |
| `<repo>/.bob/skills/<name>/SKILL.md` | A new or edited repo skill | Creating or editing a skill on the Bob page |
| `~/.bob/skills/<name>/SKILL.md` | A new or edited global skill | Same, with global scope |

The role modes go to a plugin folder of the app's own, so the user's own Bob mode file is not
touched. Plugin skills are listed but never written.

## Read only

| Path | Why | Override |
|---|---|---|
| `~/.bob/db/bob.db`, `~/.bob/dev-db/bob.db` | Dev mode reads Bob's answers from them | `BOB_HOME` |
| `<repo>/.bob/custom_modes.yaml`, `<repo>/.bob/plugins/<name>/custom_modes.yaml` | Refuse a run when the repo redefines an `orch-` slug | none |
| Skill folders under the repo and `~/.bob` | The Bob page's skill list | none |
| `~/.claude/projects/<folder>/<uuid>.jsonl` | Whether Claude Code saved a dev-mode conversation, so a model switch or the history can resume it; its user and assistant text, for a conversation's title and excerpt; its size every 100 ms while dev mode runs Claude Code, and the bytes added to it, for the model and effort a `/model` or `/effort` typed into the pane reported; the `<folder>` is looked up first by the session's folder, then by searching them all | `CLAUDE_CONFIG_DIR` |
| `~/.codex/state_<n>.sqlite` (highest `n`), table `threads` | Find dev mode's Codex thread to resume on a model switch or from the history, and its rollout file | `CODEX_HOME` |
| The Codex thread's rollout file (`rollout_path`) | Message text for a conversation's excerpt, context meter token count, and `/model` settings applied at turns | none |
| `~/.codex/config.toml` | The model and reasoning effort, read on change and baselined at start, resume and switch; applying is gated on recent typing | `CODEX_HOME` |
| `~/.codex/models_cache.json` (model ids, names, levels only) | The models and effort levels Codex offers with its own account | `CODEX_HOME` |
| The installed Codex's built-in catalog (`codex debug models --bundled`; model ids and levels only) | The effort levels each Codex model takes with an ICA key, read again when the Codex binary changes | none |

The role-mode plugin path and the skill folders always use the home folder; `BOB_HOME` changes
only where the task databases are read.

## Programs started

| Program | Started for |
|---|---|
| `bob` | Every role run; `--version` once for the status |
| `git` | Repo detection, changes, apply, discard |
| `claude`, `codex`, `opencode` | Dev mode's orchestrator pane |
| `osascript`, `zenity`, `powershell` | The native folder dialog, by platform |

## Known limits

- The Bob task database, Claude Code's projects folder, and Codex's state database and models
  cache are other programs' internal formats; their layout is not under this repository's control.
- Besides the rollout file and `config.toml`, nothing else in Codex's folder is read, its sign-in file included.
- Nothing is written into these programs' folders for the conversation history: its records are
  the app's own, under `~/.orchestrator/sessions`.

## See Also

- [server files, ~/.orchestrator](server-files.md) -- the app's own state
- [Bob roles, task store](../bob-roles/task-store.md) -- the database reader
- [dev mode, CLIs](../dev-mode/clis.md) -- the resume lookups
- [dev mode, session history](../dev-mode/session-history.md) -- what is read for titles and excerpts
- [dev mode, models](../dev-mode/models.md) -- how the cache feeds the model list
