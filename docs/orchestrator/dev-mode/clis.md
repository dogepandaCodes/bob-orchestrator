<!-- title: Orchestrator CLIs -->
<!-- keywords: Claude Code, Codex, OpenCode, team-lead brief, MCP config -->
<!-- summary: How each orchestrator CLI is started as team lead, with the team's tools and without its own. -->
# Orchestrator CLIs

The top pane runs one CLI from the chosen repo. It gets the team's MCP server and the team-lead
brief, and its own file, web and sub-agent tools are turned off, so the team's tools are its
only way to read or change the code. It keeps its own shell, for setting up the machine (installed
tools, the project's setup, git and GitHub access), and its commands run without asking the user
each time; the brief has it say what each does first and ask in the conversation before one that
deletes or overwrites. The user's own CLI configuration is not edited.

## CLIs

| Id | Program | Sign-in | ICA agent key name |
|---|---|---|---|
| `claude` | `claude` | ICA key or own account | `claude-code` |
| `codex` | `codex` | ICA key or own account | `codex` |
| `opencode` | `opencode` | ICA key only | `opencode` |

A CLI counts as installed when its program is in a `PATH` folder, even the placeholder npm 11 leaves
when it skips Claude Code's or OpenCode's install script (`--allow-scripts` in their commands allows it).

## How each starts

The brief names the team's tools as the CLI shows them to its model: `mcp__orchestrator-bob__<tool>`
for Claude Code, `orchestrator-bob_<tool>` for OpenCode, the plain name for Codex. Every pane
drops variables a parent agent session would hand down (`CLAUDECODE`, `CLAUDE_PID`,
`CLAUDE_EFFORT`, `CLAUDE_AGENT_SDK_<name>` and `CLAUDE_CODE_<name>` other than `USE_`, `MAX_` and
`DISABLE_` settings), so a CLI never takes itself for another session's child.

| CLI | Team server | Brief | Own tools |
|---|---|---|---|
| Claude Code | `--mcp-config <file>` `--strict-mcp-config`, `--allowedTools mcp__orchestrator-bob` | `--append-system-prompt` | `--tools "Bash"`: its shell only, also in `--allowedTools`, so it runs without asking |
| Codex | `-c mcp_servers.orchestrator-bob.<key>=...`, with `tool_timeout_sec`, `startup_timeout_sec=30`, `default_tools_approval_mode="approve"` | `-c developer_instructions=...` | `features.multi_agent`, `computer_use`, `browser_use` set `false`; the `codex_tui` server disabled; its shell (`shell_tool`, `unified_exec`) left on, with `approval_policy="never"` and `sandbox_mode="danger-full-access"`: commands run without asking and outside the sandbox, which would refuse writes outside the repo and the network that setup needs |
| OpenCode | Its own config file through `OPENCODE_CONFIG` | `instructions` naming a brief file | `tools` off for files, web and sub-agents; `bash` left on; `permission` denies `edit` and `webfetch` and allows `bash` without asking |

Codex runs in its alternate screen (its welcome animation needs it) and the page translates the wheel.

The MCP server copy is `node` running the server with `ORCHESTRATOR_REPO` (the session's repo),
`ORCHESTRATOR_TEAM` (the host's socket) and `ORCHESTRATOR_SESSION` (the id of the conversation's
history record, see [session history](session-history.md)); `ORCHESTRATOR_HOME` goes along when
the host has it set. All three CLIs get the same variables in their configs, rewritten on every
start. Tool calls may take a day
(`MCP_TOOL_TIMEOUT` for Claude Code, `tool_timeout_sec` for Codex, the server `timeout` for
OpenCode): a number standing in for none, since role runs have no limit. Claude Code also gets
`MAX_MCP_OUTPUT_TOKENS=25000`, its own default, pinned so a lower limit from its settings service
can't undercut the server's cut of each result. Config files are written to
`~/.orchestrator/hacker/cli` and hold no key. Claude Code also gets `--settings claude-settings.json`,
whose status-line command saves Claude Code's count of its context window for the
[context meter](context-meter.md) (it draws no status line), and whose `theme: "auto"` makes it
pick light or dark from the background the terminal reports, which follows the app.

The orchestrator's pane is made at the size the page last reported for it, 100 by 30 before any.
A first start in a session announces the pane to the page, then waits up to 1.5 seconds for the
page's first size of it, and starts the CLI at that size, so its first screen is drawn at the
page's size. With no page answering, it starts at the size the pane was made at. A restart after
an exit, or a model switch that restarts the CLI, starts at once at the pane's current size. A start that finds its session closed or replaced while it waits does nothing.

## ICA sign-in

| CLI | Configured with |
|---|---|
| Claude Code | `ANTHROPIC_BASE_URL` (gateway root), `ANTHROPIC_AUTH_TOKEN` (the key), `ANTHROPIC_MODEL`, the `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL` and `ANTHROPIC_SMALL_FAST_MODEL` variables; a tier maps to the newest model verified at start, else to the model itself, and to the full mapping from the next restart; a switch inside the running Claude Code keeps the start's mapping |
| Codex | A `model_providers.ica` provider: `base_url` `<root>/v1`, `env_key` `ICA_AGENT_KEY`, `wire_api` `responses`; `model_provider` and `model` |
| OpenCode | Provider `ica` on `@ai-sdk/openai-compatible`, `baseURL` `<root>/v1`, `apiKey` `{env:ICA_AGENT_KEY}`, config `model: "ica/<id>"`, every model verified when it starts listed, all of them from the next restart or switch. Help detection (`<bin> --help`, 5 s timeout, cached per binary once read) adds `--standalone` when supported so it runs a private server that inherits this environment; on failure neither flag is passed and config `model` carries the model |

The gateway root is the ICA server URL without a trailing `/v1`, and must be `https` on
`ibm.com` or a subdomain. The key reaches the CLI only as an environment variable. A start does
not wait for every model to be verified and a running CLI is not rewritten: see [model scan](model-scan.md).

## Model and effort

| CLI | Model | Effort, both sign-ins |
|---|---|---|
| Claude Code | ICA: the environment variables above. Own account: `--model <id>`, always | `--effort <level>` |
| Codex | `-c model=<id>`, with ICA or with the own account | `-c model_reasoning_effort=<level>` |
| OpenCode | ICA only: `model: "ica/<id>"` in its config file; `--model ica/<id>` passed only if detected from help | none |

Each value is checked against the model lists first, passed as its own argument, and quoted for
TOML when it goes in a `-c` override. See [models](models.md) and [effort levels](effort.md).

## Conversation on restart

| CLI | First start | Model or effort switch |
|---|---|---|
| Claude Code | `--session-id <new uuid>` | None while it runs: `/model` and `/effort` switch it in its session. A restart, when a command is not confirmed or it has exited, uses `--resume <uuid>` if that conversation file exists |
| Codex | Plain start | `codex resume <id>` with the thread found in Codex's own state database: this repo, provider `ica` (`openai` with the own account), created since the CLI started |
| OpenCode | `--standalone` (if supported), `--model ica/<id>` (if supported) | Same flags and `--continue` once something was typed |

When the CLI exits on its own, it leaves the alternate screen and Enter in its pane starts a new conversation (reprinting the intro banner). A Claude Code model switch types `/model` and `/effort` in its session and does not restart the CLI. A restart for a switch (Codex, OpenCode, a Claude Code that exited, or a Claude Code switch whose command was not confirmed) does not leave the alternate screen or reprint the banner. A CLI of a closed session that exits late writes nothing into a newer session's pane.

A past conversation reopened from the history starts the same way as a model switch: Claude Code
with `--resume <uuid>`, Codex with `codex resume <thread id>` using the id the record holds.
OpenCode's conversations can't be resumed. See [session history](session-history.md).

## See Also

- [models, usable, switching](models.md) -- which model each start uses
- [effort levels, per model](effort.md) -- which levels each start can set
- [team tools, playbook](../team-tools/playbook.md) -- the brief's content
- [terminal host, session](terminal-host.md) -- where the CLI runs
- [session history, resume](session-history.md) -- the record a conversation leaves and how it is reopened
