# Orchestrator MCP server

Gives Claude grounded facts about a repo, so it plans against real contracts
instead of guessing. Runs as an MCP server, which means **inference is billed to
the user's own Claude plan** — no API key, no second bill.

Zero dependencies. Plain `node`, nothing to install.

## Connect it to Claude Code

`.mcp.json` in the repo root already declares it:

```json
{
  "mcpServers": {
    "orchestrator-bob": {
      "command": "node",
      "args": ["mcp/server.mjs"],
      "env": { "ORCHESTRATOR_REPO": ".", "ORCHESTRATOR_SECURITY": "restricted" }
    }
  }
}
```

Restart Claude Code in this directory and approve the server when prompted.
Verify with `/mcp`, then ask something like *"which endpoints does this repo
call?"* After editing `mcp/*.mjs`, reconnect with `/mcp` — Claude Code keeps
the old copy running until you do.

To point it at a different repo, set `ORCHESTRATOR_REPO` to that path.

The server inherits its environment from whoever spawns it, so `BOB_API_KEY`
has to be exported in the shell that starts Claude Code (and the dev server).

## The web app's copy

The dev server runs a second copy of the same server and exposes it to the page
at `/bob-api` (`bobBridge` in `vite.config.ts`). That is how models connected
through ICA call these tools — see "Bob in the chat" in `context/CLAUDE.md`.

| Route | Does |
|---|---|
| `GET /bob-api/status` | `orchestrator/status` — server, repo and whether it is under git, security level, Bob Shell, roles, playbook, changes |
| `GET /bob-api/tools` | `tools/list` |
| `POST /bob-api/call` | `tools/call` with `{ name, arguments, session? }`; `session` is the conversation's id (a chat's `s…` or a dev-mode `d…`), kept as the `origin` of a change it creates; closing the request cancels the call |
| `POST /bob-api/security` | `orchestrator/setSecurity` with `{ level }` |
| `GET /bob-api/changes` | `orchestrator/changes` — the implementer's changes for this repo |
| `POST /bob-api/changes/apply` | `orchestrator/applyChange` with `{ id }` — the user's decision, from the app's buttons |
| `POST /bob-api/changes/discard` | `orchestrator/discardChange` with `{ id }` |
| `POST /bob-api/repos/choose` | `orchestrator/chooseFolder` — opens the OS's folder dialog; `{ path }`, or `null` if cancelled |
| `POST /bob-api/repos/select` | `orchestrator/setRepo` with `{ path }` — switches every tool to that folder |
| `GET /bob-api/skills` | `orchestrator/skills` — the skills Bob sees in the current repo, and the roles switch |
| `POST /bob-api/skills/{read,auto,create,update,roles}` | read one skill, set whether Bob uses it on its own, create, edit, and the roles switch |
| `GET /bob-api/hacker` | dev mode: which CLIs are installed, and the open session with its panes |
| `POST /bob-api/hacker/open` | `{ cli, auth, resume? }` — open it in the current repo; `auth` is `{ kind: "login" }` or `{ kind: "ica", key, gateway, model? }`; `resume` is a past conversation's record id (Claude Code or Codex), and the host's refusals of it answer 400 |
| `POST /bob-api/hacker/close` | close it, stopping every pane |
| `POST /bob-api/hacker/model` | `{ model }` — restart the orchestrator's CLI on another of the key's usable models, in the same conversation |
| `GET /bob-api/dev` | `{ bridgeStale }` — the bridge's own code (`mcp/term/bridge.mjs` and what it imports) changed after it was loaded |
| `POST /bob-api/dev/restart` | restart the dev server, which reloads the page; the stale-server banner's button |
| `GET /bob-api/knowledge?repo=…` | the repo's knowledge graphs, as a tree (`mcp/knowledge.mjs`) |
| `POST /bob-api/knowledge/read` | `{ repo, path }` — one Markdown page of the repo, with its pending updates, for the knowledge graph's reader |
| `POST /bob-api/knowledge/approve` | `{ repo, id? }` — approve one knowledge update, or every pending one in the repo |
| `GET /bob-api/sessions` | `orchestrator/sessions` — the dev-mode conversation records, and the changes each conversation made |
| `POST /bob-api/sessions/excerpt` | `orchestrator/sessionExcerpt` with `{ id }` — the conversation's text, filtered by the security level |
| `POST /bob-api/sessions/summary` | `orchestrator/setSessionSummary` with `{ id, title, text }` — save a summary on the record |
| `POST /bob-api/sessions/delete` | `orchestrator/deleteSession` with `{ id }` — remove the record (never the CLI's own copy) |
| `WS /bob-api/term` | the terminals: screens out, typing and pane sizes in, piped to the terminal host |

Local only: the peer must be loopback, `Host` must be localhost, and any
`Origin` must match `Host` — a page on another site, or a DNS-rebinding
attack, cannot drive a tool that reads your repo. POSTs must be
`application/json`, which a cross-site form cannot send. The bridge starts the
server on first use, restarts it if it dies, and reloads it when `mcp/*.mjs`
changes.

## Tools

| Tool | Answers | Answered by |
|---|---|---|
| `list_endpoints` | every route, its methods, where it is defined, who calls it | scanner |
| `get_endpoint_contract` | one route's methods, definition sites and callers, plus its request/response contract | scanner facts, then a Bob explorer |
| `search_endpoints` | routes matching a keyword in path or filename | scanner |
| `diff_route` | what changed between an old route and its replacement, and who still calls the old one | scanner |
| `delegate` | one task for a read-only role: `explorer` (find and explain code) or `verifier` (rule on claims); `follow_up` resumes the same agent; `read_outside` lists what it may read outside the repo | Bob |
| `implement_change` | a code change made in its own git worktree; with `change_id`, a revision of it | Bob implementer |
| `review_change` | a critique of a change: `approve` or `changes_requested`, issues by severity | Bob reviewer |
| `apply_change` | writes an approved change into the user's checkout, and records its knowledge-graph page updates | git |
| `read_knowledge` | the repo's knowledge graph: without `path`, the index of every page with its summary; with `path`, one page | knowledge.mjs |

The Bob tools are listed only when `bob` is installed, and the change tools
only when the repo is under git. The listing tools stay on the scanner even
with Bob present: they are exhaustive, instant and free, where Bob would be a
slow paraphrase of the same facts.

The server's `initialize` result carries `instructions` — the playbook for
leading the roles (fan out explorers in one turn, verify what decides the next
step, implement → review → revise until approved, never claim a
change is applied). The web app puts the same text in its system prompt.

Every result carries `_meta["orchestrator/trace"]`: `source` (`"bob"` or
`"scanner"` — a scanner answer is never passed off as Bob's), Bob's own stats
when it ran (`session_costs`, `duration_ms`, `tool_calls`, `task_id`), the
role's own fields (`role`, `change_id`, `round`, `verdict`, `cited` and
`verified` citation counts, `files`/`insertions`/`deletions`), and what the
filter did (`security`, `blocked`, `redactions`).

Non-standard methods beside the MCP ones, for the web app: `orchestrator/status`,
`orchestrator/setSecurity`, `orchestrator/changes`, `orchestrator/applyChange`,
`orchestrator/discardChange`, `orchestrator/chooseFolder`, `orchestrator/setRepo`
and the skill methods (`orchestrator/skills`, `readSkill`, `setSkillAuto`,
`createSkill`, `updateSkill`, `setRolesUseSkills`). `orchestrator/applyChange` is the
app's own Apply button.

**Applying a change.** The orchestrator applies a change itself with the
`apply_change` tool once the reviewer approves it, so the user doesn't apply
by hand. The approval is the gate, checked by the server, not the model:
- the change's latest review must be `approve` with no blocker issues;
- that review must have seen exactly the current version. Each review
  records the worktree's commit (`head`), and a round of edits after the
  approval means another review first.

It lands as uncommitted edits in the user's checkout. When the user's files
changed in the same places since the change was cut, `git apply` refuses and
the change stays open for the user to merge by hand from the app.
`notifications/cancelled` is honored — it kills the Bob run behind that request.

## Choosing the repo

Each copy of the server works in one folder at a time (`mcp/workspace.mjs`).

- **Claude Code's copy** is pinned by `.mcp.json` (`ORCHESTRATOR_REPO=.`) to
  the project Claude Code has open, and never switches.
- **The web app's copy** switches at runtime from the Bob page: **Choose
  folder…** opens the operating system's own dialog (`osascript` on macOS,
  `zenity` on Linux, PowerShell on Windows), run by the server so it returns a
  real path — a browser's folder picker hands the page a handle, never a path
  a Bob process can work in. Recent folders and a pasted path work too.
- **On macOS the dialog is pre-started** (`mcp/folder-dialog.js`, run by
  `osascript -l JavaScript`): a cold `osascript` takes 2-3 s to become a GUI app
  before the panel shows, so a helper does that ahead of the click, warmed by
  the page's status check. Each helper shows **one** panel and exits, and the
  server force-quits any still alive a second after answering — a long-lived
  helper once left a cancelled panel frozen on screen, since a window cannot
  outlive its process but can outlive the event loop that removes it.
- At startup: `ORCHESTRATOR_REPO` > the last choice (`~/.orchestrator/repos.json`;
  `mcp/repos.local.json` until that exists) > cwd.
- **Refused:** the filesystem root, the home folder itself, anything that is
  not a folder, and anything inside `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`,
  `~/.docker`, `~/.config`, `~/.bob`, `~/.claude`, `~/.orchestrator`,
  `~/Library` or the system folders. Bob reads a workspace as freely as
  source, so these are never one.
- A folder that isn't under git is allowed; the change tools are simply not
  listed there.
- Every trace records the `repo` the call read, fixed when it started. The chat
  replays only facts from the current repo, so a switch doesn't carry another
  project's findings into the next answer.

## Dev mode

A switch on the Home page hands the conversation to terminals in the app:

```
┌───────────┬──────────────────────────────────────────────┐
│ Knowledge │ ★ Orchestrator · Claude Code / Codex / …      │
│ tree      ├───────────┬──────────┬─────────────┬─────────┤
│ (soon)    │ Explorer  │ Verifier │ Implementer │ Reviewer│
└───────────┴───────────┴──────────┴─────────────┴─────────┘
```

The top pane is a real coding CLI: Claude Code, Codex or OpenCode, picked in
the launcher. Below it, each role runs in Bob's own UI
(`bob chat`). Every pane takes typing. The orchestrator's pane is the main one:
it is the largest, starts focused, and has a gold border and a navy
background.

- **The terminal host** (`mcp/term/host.mjs`). The terminals run in a process
  of their own, not in the page or the dev server, so they survive a page
  reload and a dev-server restart:
  - Each pane is a real pseudo-terminal (`node-pty`) plus a headless copy of
    its screen (`@xterm/headless`). The copy lets the host read the screen,
    answer a program's terminal queries, and give a page that connects late
    the screen as it stands.
  - The page draws the panes with xterm.js (`src/components/TermView.tsx`).
  - The host listens on `~/.orchestrator/term.sock`, which only this user can
    open. The dev server starts it on demand, detached, and replaces it when
    its code changed but only while nothing is open in it.
  - One host at a time. Opening dev mode asks for the host twice at once
    (the open request and the page's WebSocket); the dev server shares one
    start between them. A host binds the socket only if no live host answers
    on it, and removes the socket file on exit only if it's still its own.
    Before this, two starts once left a second host running a session nobody
    could reach.
  - The page's WebSocket (`/bob-api/term`) passes the bridge's local-only
    checks and is then piped to the host byte for byte.
  - With nothing open and nobody watching for ten minutes, the host exits.
- **The knowledge graph** (left pane, `mcp/knowledge.mjs`). It shows the
  session repo's knowledge graph: Markdown docs with an `overview.md` index in
  every folder and a `master_doc_plan.md` at the root (the shape of
  `docs/orchestrator/`). Roots are folders holding both files, found up to six
  levels down (dot folders, `node_modules`, `submodules`, `dist`, `build`,
  `coverage`, `vendor` and `target` skipped), plus any `<folder>/overview.md`
  the repo's `AGENTS.md` links to. The tree comes from each overview's
  `- [keywords](target.md) -- summary` lines; page titles and summaries from
  their header comments. Reading is read-only and limited to `.md` files that
  resolve inside the repo, not protected, at most 1 MB. The page renders them
  itself (no HTML is inserted), and links between pages open in the reader.
- **The knowledge graph's lifecycle.** The orchestrator reads the graph's
  index with `read_knowledge` before planning (not every page: the index stays
  small as a graph grows) and names the relevant pages in teammates' tasks.
  With a graph, `implement_change` tells the implementer to update the pages
  describing the code it changes, in the same change and the graph's format;
  after each round the server reports coverage: pages updated, and graph
  folders that document the changed files (by `master_doc_plan.md`'s chunk
  table) but got no update. The reviewer gets the same line and treats a stale
  or contradicting page as major. Applying a change records one pending update
  per graph page it touched, in `~/.orchestrator/kg-updates/<id>.json`, with the
  page's added lines, its diff, and the change's code diff. The tree marks those
  pages (polling every 15 s); the reader highlights the blocks holding added
  lines and shows the code diff beside the page; Approve, Approve page and
  Approve all mark records approved and clear the highlights.
- **The orchestrator is the team lead.** A coding CLI's own system prompt
  tells it to do the work itself, and with its usual tools it will: asked for
  a change, it edited the files instead of delegating. So every CLI starts
  with the team-lead brief (`leadBrief` in `mcp/playbook.mjs`) added to its
  system prompt, and without its own file, web and sub-agent tools. The
  team's tools are the only way it can read or change the code. It keeps its
  shell, for setting up the machine (tools, git and GitHub access), whose
  commands run without asking each time. The brief names the
  team, the tool for each role, and the order: plan, explore in parallel,
  verify, implement, review until approved, report.
- **The orchestrator's tools.** The CLI starts with this server attached, with
  `ORCHESTRATOR_TEAM` set to the host's socket and `ORCHESTRATOR_SESSION` to the
  id of the conversation's record (`mcp/devsessions.mjs`), which the server keeps
  as the `origin` of the changes it makes. The user's own CLI config is
  never edited (`mcp/term/clis.mjs`). Checked against a stand-in gateway that
  records what each CLI offers its model:

  | CLI | Team server | Brief | Its own tools |
  |---|---|---|---|
  | Claude Code | `--mcp-config <file> --strict-mcp-config`, `--allowedTools mcp__orchestrator-bob` | `--append-system-prompt` | `--tools "Bash"`, also in `--allowedTools`: its shell only, running without asking. Besides it the model sees only the team's tools |
  | Codex | `-c mcp_servers.orchestrator-bob.*`, `tool_timeout_sec` raised from 60 s, `default_tools_approval_mode="approve"` so team calls don't ask | `-c developer_instructions` | `features.{multi_agent,computer_use,browser_use}=false`; the interactive UI's own `codex_tui` server (it starts other Codex tasks) disabled; `approval_policy="never"` with `sandbox_mode="danger-full-access"`. Left: its shell (runs without asking, unsandboxed), web search, image viewing, goals |
  | OpenCode | its own config file through `OPENCODE_CONFIG` | `instructions: [<brief file>]` | `tools` off for files, web and sub-agents; `permission` denies edit and webfetch, allows bash. Left: its shell, to-dos, skills |

  Gemini CLI isn't offered: it ignores a settings file (`GEMINI_CLI_SYSTEM_SETTINGS_PATH`)
  whose folder root doesn't own, so it never got the team's tools, and
  attaching them otherwise would mean editing `~/.gemini`.
- **Signing in.** Each CLI signs in one of two ways:
  - **Its own account**, the same as running it by hand.
  - **An ICA Coding Agents key**, through ICA's gateway. The gateway's root,
    the ICA server URL without `/v1`, is a LiteLLM proxy. The key lives in the
    host's memory and reaches the CLI only as an environment variable; it is
    never written to disk. Config files refer to it as `{env:ICA_AGENT_KEY}`.

  **Which models a key can use** (`usableModels` in `mcp/term/clis.mjs`).
  `<root>/v1/models` lists more than a key can run: every family, and models
  that need ICA's special permission. So at Start the host:
  1. Keeps the CLI's own family: Claude Opus, Sonnet and Haiku models for
     Claude Code (another Claude name, such as ICA's `claude-advantage-assist`,
     makes Claude Code warn it doesn't know the model and guess its context
     window), GPT and o-series for Codex, any chat model for OpenCode.
  2. Tries each once, in the CLI's own API, asking for a one-token answer.
     Only a model that answers (or is merely rate-limited, 429) is offered;
     the rest come back as `refused` with ICA's reason.
  3. Remembers the answer for 30 minutes per key, by the key's hash.

  If none answers, Start fails with the first reason. With a key the model is
  switched from the toolbar at the top right, next to Changes. The launcher
  starts on the chat composer's model and effort when they apply to the CLI
  (otherwise the last-used or default choice), shows one read-only line saying
  which, and has no Model or Effort picker. Claude Code's opus/sonnet/haiku
  aliases map to the newest usable model of each.

  **Switching models** restarts the CLI in the same conversation:
  - Claude Code is started with `--session-id <uuid>` and comes back with
    `--resume <uuid>` once that conversation is saved.
  - Codex can't be given an id, so the host finds the thread in Codex's own
    index (`~/.codex/state_N.sqlite`): this repo, the `ica` provider (`openai`
    for the own account), created since the CLI started. It comes back with
    `codex resume <id>`.
  - OpenCode comes back with `--continue` once something was said in it.

  The switch is refused while a Bob agent is working: restarting the CLI ends
  its tool calls, and with them the runs.

  How each CLI talks to the gateway, checked against a stand-in gateway:

  | CLI | Configured with | Sends | ICA status |
  |---|---|---|---|
  | Claude Code | `ANTHROPIC_BASE_URL=<root>`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL` and the `ANTHROPIC_DEFAULT_*_MODEL` variables | `POST <root>/v1/messages`, bearer key | `/v1/messages` is confirmed |
  | Codex | a `model_providers.ica` provider, `wire_api="responses"` | `POST <root>/v1/responses` | **not confirmed.** Codex 0.172 refuses `wire_api="chat"` |
  | OpenCode | `@ai-sdk/openai-compatible` at `<root>/v1` | `POST <root>/v1/chat/completions` | confirmed; any model ICA serves, Gemini included |

- **Roles in panes** (`mcp/panes.mjs` → host → `mcp/term/bobslot.mjs`). With
  `ORCHESTRATOR_TEAM` set, `runRole` posts the run to the host instead of
  starting a hidden `bob run`:
  1. The host picks a tab: the one holding the agent being resumed, then one
     whose Bob is open in the right folder and not yet asked anything, then
     one holding no agent. Failing those it opens a tab ("Explorer 2", up to
     three explorers and two of each other role) before taking the one idle
     longest, so an agent stays put for its next round. It holds the cap of
     three Bob runs at once; a run cancelled while queued leaves the line.
  2. It starts `bob chat --mode orch-<role> --auto-approve` in the right
     folder: the repo, or for the implementer and reviewer, the change's
     worktree. It runs under the same `--disable-tool-groups` flags as before.
  3. It waits for Bob's input box on the screen, matched by its shape (rule,
     `❯` line, rule, a footer starting `Orch`) because narrow tabs wrap the
     footer mid-word. It gives up after 3 minutes and stops that Bob. Then it
     pastes the task, bracketed if Bob turned bracketed paste on.
  4. It waits until the end of the task shows in Bob's input box, then
     presses Enter. Bob takes a paste a chunk at a time, and an Enter sent
     straight after it submitted only the first 64 characters.
  5. It reads the answer from Bob's task store and answers with the same
     `{ text, taskId, meta }` as `runBob`. Report parsing and citation checks
     are unchanged, and traces add `via: "pane"` and the pane's name.
  6. If Bob's stored prompt is shorter than the task, the answer is set
     aside with an error rather than passed on. A turn whose task stops being
     `running` for a minute with no answer fails, with its task id.
  7. Each stage streams back as a status line, which the server sends the CLI
     as MCP progress (`notifications/progress`), with a repeat every 30 s. No
     stage waits without an end: Claude Code's idle timeout drops a call
     without cancelling it, so the run has to end on its own.
  8. `--auto-approve` doesn't cover calls outside the workspace: Bob's UI
     stops on "This operation affects files outside the workspace". While a
     run lasts, the tab answers it (`mcp/outside.mjs`): Approve Once for a
     read inside the run's `read_outside` (never a credentials store),
     Reject for everything else. Never "Block Outside Workspace", which turns
     the setting off in the user's global Bob settings. The result names
     what was refused, so the orchestrator can ask again with a grant.
- **Fresh agent or the same one.** A new task gets a fresh agent, as a hidden
  run would. A follow-up types into the session that is already open. A pane
  nobody has typed into yet is reused, not restarted. Typing into a pane
  steers that agent, and its next round resumes the same task. Turning dev
  mode off mid-run makes runs fall back to hidden `bob run`.
- **Bob's task store** (`mcp/bobstore.mjs`). `bob chat` has no JSON result,
  so the answer is read from Bob's SQLite store, read-only, with `node:sqlite`
  (Node 22.13+):
  - The store is `~/.bob/db/bob.db` and `~/.bob/dev-db/bob.db`, and both are
    read: runs were seen in each.
  - A task's workspace is in its `env` JSON; the `directory` column is empty.
  - Bob opens a task when its UI starts, and writes a turn's messages when the
    turn ends.
  - The turn is over when its newest message is an assistant message with no
    tool calls. That message's content is the answer.
- **Bob updates itself** when its UI starts (`bobShell.autoUpdate`, on by
  default), and that stays on. When a new version is out, the first pane to
  start installs it in the background; other panes report that the update is
  already running, and running panes keep the old version until restarted.
  The "Another Bob Shell session is running" error seen once came from Bob's
  one-time move from the `bobshell` npm package to `@ibm/bob`, which is done
  and can't happen again. A new version that drops a flag the roles depend on
  stops the run: Bob rejects flags it doesn't know ("unexpected argument").
- **node-pty** ships prebuilt binaries. When npm skips its postinstall, the
  binaries' `spawn-helper` loses its execute bit, and every spawn then fails
  with `posix_spawnp failed`. `mcp/term/pane.mjs` restores the bit.
  `package.json` approves node-pty's install script for npm (`allowScripts`)
  and for pnpm (`onlyBuiltDependencies`).

## Security levels

One filter gates everything on the way out, because every result leaves this
machine for a model we do not control.

The level lives in `~/.orchestrator/settings.json` (`mcp/settings.local.json`
until that exists), which the Bob page writes and
every copy of this server re-reads on every call — so the level chosen in the
web app also governs Claude Code's copy. Precedence: that file >
`ORCHESTRATOR_SECURITY` > `restricted`. The file is written atomically
(write, then rename), so a concurrent read never sees half of it and falls back
to a laxer default.

- **`none`** — no filtering.
- **`restricted`** (default) — API keys, bearer tokens, JWTs, private key blocks
  and `*SECRET*`/`*PASSWORD*` assignments are redacted from every result.
- **`private`** — as above, but a result that needed any redaction is
  **blocked** whole rather than sent scrubbed. Fails closed. The planned AST
  pass is not built.

The scanner never reads `.env*`, `.git/`, `.ssh/`, `node_modules/`, or
`*.pem|p12|key|keystore` files at any level. Bob has its own, narrower guard:
it always refuses `.env`, and refuses whatever the workspace's `.gitignore` and
`.bobignore` list, for reads, writes and listings alike. Anything else Bob can
read, so for Bob answers the output filter is the guard that matters.

## Bob

Bob Shell (`bob`, 2.0.5 at the time of writing) is found on `PATH`, or at
`BOB_BIN`. Without it the server answers from the source scanner alone, so it
stays useful and testable before Bob is set up.

Setup: install with `curl -fsSL https://bob.ibm.com/download/bobshell.sh | bash`
(Node 24+), or, if that fails, `npm install -g @ibm/bob --registry=https://registry.npmjs.org/`;
create an **Inference** key at bob.ibm.com and export it as
`BOB_API_KEY`, then run `bob chat` once to accept IBM's license — a headless
run cannot show it.

### Roles

Four roles, defined in `roles/custom_modes.yaml` and installed by the server as
a Bob plugin at `~/.bob/plugins/orchestrator/custom_modes.yaml` — rewritten
whenever the shipped file changes, and never touching the user's own
`~/.bob/settings/custom_modes.yaml`. Uninstalling is deleting that folder.

| Role | Bob mode | Groups | Works in |
|---|---|---|---|
| explorer | `orch-explorer` | read | the repo |
| verifier | `orch-verifier` | read | the repo |
| implementer | `orch-implementer` | read, edit | the change's worktree |
| reviewer | `orch-reviewer` | read | the change's worktree |

They differ by stance and permission, not topic — the orchestrator's task text
says what to look at, so the same four serve any codebase. Each ends its answer
with one fenced json block; the server parses it, **checks every `file:line`
citation against the code** (the line must exist and hold the quoted fragment,
give or take three lines), marks the ones that fail, and renders the report
for the orchestrator. A role that forgets the block still returns its prose.

### Each run

```
bob run --format json --workspace <dir> --mode orch-<role> --max-turns <n> \
  [--resume <task_id>] \
  --disable-tool-groups [edit,][skill,]execute,mcp,mode,subtask,subagent,workflow \
  --disable-mcp --disable-subagents
```

- **The flags are the hard boundary; the mode is the ceiling.** Headless Bob
  pre-approves every tool it calls. Nothing may execute, reach other servers,
  switch mode (which could hop back to Agent and take the pre-approval with it)
  or spawn Bob's own subagents — orchestration has one owner. Only the
  implementer keeps `edit`. `skill` is in every role's ceiling and disabled
  here unless the user turned skills on for roles (see Skills).
- **Bob refuses paths outside the workspace**, absolute or via `..` (verified
  against 2.0.5), so the implementer's edits stay in its worktree. Headless,
  it cancels such a call itself. In a pane (Bob's UI) it asks instead, and
  the tab answers from the tool call's `read_outside`: reads it names are
  approved once, everything else rejected, writes always.
- **A repository can shadow a role.** Bob merges workspace modes over global
  ones, so a repo's own `.bob/custom_modes.yaml` defining `orch-explorer` would
  replace ours. The flags still bound it, but the server refuses to run rather
  than run someone else's prompt under the role's name.
- **Up to three runs at once** (`BOB_MAX_PARALLEL`); more queue. The web app
  runs a turn's tool calls together, so a fan-out is real parallelism.
- **`--resume`** continues the same agent with its memory: `delegate`'s
  `follow_up`, and every implementer and reviewer round after the first.
  `session_costs` is cumulative across a resumed task.
- **The prompt goes on stdin**, not argv: argv is visible to every process
  through `ps`, and a prompt starting with `-` would parse as a flag.
- The answer is `last_message` from the single `--format json` result; `stats`
  rides along into the trace. In 2.0.5 that is `task_id`, `session_costs`,
  `max_cost`, `tool_calls` and `duration_ms` — no token counts.
- No turn or time limit by default. Fixed limits (first 16/30/20 turns, then
  more) kept cutting off runs that were working; Bob compacts an agent's context
  on its own, so a long run doesn't overflow it. Bob gets `--max-turns 1000000`
  (it applies 100 when the option is missing), no timer runs, and the bridge's
  and CLIs' tool timeouts are none or a day. The user stops a run: the chat's
  Stop, or Esc in dev mode. Optional caps: `ORCHESTRATOR_MAX_TURNS`,
  `ORCHESTRATOR_RUN_TIMEOUT` (seconds). A run that reaches a cap keeps its Bob task, and
  the implementer's edits: the change stays open with the round marked
  `stopped`, review and apply refuse it, and `implement_change` (or
  `review_change`, or `delegate` with `follow_up`) continues the same agent.
  Cancelling the request kills the run.

### Skills

`mcp/skills.mjs` lists the skills Bob itself would load for the current repo,
in Bob's order — first match by name wins:

```
<repo>/.bob/skills, <repo>/.agents/skills, <repo>/.claude/skills, <repo>/.bob/<prefix>/skills
~/.bob/skills
~/.bob/plugins/<plugin>/skills          (listed read-only)
```

- A skill is `<name>/SKILL.md`: frontmatter `name`, `description` (what makes
  Bob use it) and optional `metadata`, then the body Bob follows. Bob skips a
  folder name outside `^[a-z0-9]+(-[a-z0-9]+)*$` without saying so; the list
  flags those.
- **On/off is Bob's own setting**, `metadata.disable-model-invocation`, written
  into that SKILL.md: off means Bob never uses it on its own, only as
  `/name`. For a global skill this applies to Bob everywhere, `bob chat`
  included.
- **Writes only to files the listing just returned**, never to plugin skills
  (an update would undo the edit). New skills go to `<repo>/.bob/skills` or
  `~/.bob/skills`.
- **Roles and skills.** `rolesUseSkills` in `~/.orchestrator/settings.json`, off by
  default. When on, the `skill` group stays enabled for every role, which may
  then use any skill Bob would use on its own — Bob has no per-mode skill list,
  so the per-skill switch is the only filter. Verified with a repo skill that
  marks its answers: absent with the switch off, present with it on.

### Changes

The implementer never works in the user's checkout. `implement_change` cuts a
git worktree from the **working state**: HEAD's tree plus staged and unstaged
edits plus untracked files git doesn't ignore, committed through a temporary
index file (`GIT_INDEX_FILE`, `git add -A`, `write-tree`, `commit-tree`) so the
user's checkout and staging area are untouched. (`git stash create` left out
untracked files, so a request about a file not yet committed found nothing to
edit.) It goes on a branch `orchestrator/<id>`:

```
~/.orchestrator/changes/<id>.json     task, base, rounds, reviews, status
~/.orchestrator/worktrees/<id>/       the implementer's copy
```

(`ORCHESTRATOR_HOME` moves both.) State is on disk so every copy of the server
sees the same changes. Each round is committed on the branch; the diff is
always against the base. A checkout with a symlink pointing outside it is
refused, since an edit through it would land outside the copy. Every git call
runs with `core.hooksPath=/dev/null`: hooks are shared by every worktree of a
repository, and none should run on the orchestrator's behalf.

`orchestrator/applyChange` applies the diff to the user's checkout as
uncommitted edits, then removes the worktree and branch. If the files it
touches changed since, it refuses and gives the command to merge by hand.
`orchestrator/discardChange` removes them without applying.

That leg is process invocation, not MCP — the one hop in the chain with no
protocol guarantees. `bob acp` (Agent Client Protocol) is the structured
alternative if it proves too loose.

## Not yet

Streamable HTTP transport. **ChatGPT connects only to remote HTTPS MCP servers**
— no stdio — so that transport plus the outbound tunnel is what unlocks it.
stdio first because it needs no tunnel and gives the fastest loop.
