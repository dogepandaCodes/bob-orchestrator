<!-- title: MCP Server Page Methods -->
<!-- keywords: orchestrator/status, page methods, changes, skills, repos -->
<!-- summary: The non-MCP orchestrator methods the web app calls through the bridge, and what each returns. -->
# MCP Server Page Methods

Besides MCP, the server answers `orchestrator/<name>` methods. The bridge calls them for the web
app. They are not tools, so an MCP client does not offer them to a model; any local process can
still reach them through the bridge (see [local-only checks](../bridge/local-only-checks.md)).
Their results are not passed through the security filter, except a conversation's excerpt.

## Methods

| Method | Params | Does | Returns |
|---|---|---|---|
| `orchestrator/status` | none | Also keeps a folder-dialog helper ready | The status object below |
| `orchestrator/setSecurity` | `level` | Saves the level | Status |
| `orchestrator/changes` | none | Lists this repo's changes | `{ changes }` |
| `orchestrator/applyChange` | `id` | Writes an open change into the checkout | `{ change, changes }` |
| `orchestrator/discardChange` | `id` | Removes the change's worktree and branch | `{ change, changes }` |
| `orchestrator/sessions` | none | Lists dev-mode conversations in every repo, and the changes each led to | `{ sessions, changesBySession }` |
| `orchestrator/sessionExcerpt` | `id` | Reads the conversation's text, through the security filter; `text` is `null` when there is nothing to read (OpenCode, an unreadable transcript or rollout, a Codex format that does not match) | `{ id, text }`, or `{ id, text: null, blocked: true }`, which only Private gives |
| `orchestrator/setSessionSummary` | `id`, `title`, `text` | Saves a summary, trimmed to 80 and 600 characters, without changing `updated` | `{ session }` |
| `orchestrator/deleteSession` | `id` | Removes the conversation's record, and only that file | `{ sessions, changesBySession }` |
| `orchestrator/chooseFolder` | none | Opens the OS folder dialog | `{ path }` |
| `orchestrator/listFolder` | `path?` | Lists a folder's subfolders, hidden and refused ones left out, at most 500; no path: the current repo's parent, or home | `{ path, display, parent, home, folders: [{ name, path, git }], more }` |
| `orchestrator/setRepo` | `path` | Switches every tool to that repo | Status |
| `orchestrator/skills` | none | Lists Bob's skills for the repo | `{ repo, rolesUseSkills, skills }` |
| `orchestrator/readSkill` | `path` | Reads one skill file | Its content |
| `orchestrator/setSkillAuto` | `path`, `auto` | Lets Bob use a skill on its own, or not | Skills |
| `orchestrator/createSkill` | `scope`, `name`, `description`, `body` | Writes a new skill | Skills |
| `orchestrator/updateSkill` | `path`, `description`, `body` | Rewrites a skill | Skills |
| `orchestrator/setRolesUseSkills` | `enabled` | Lets the roles use skills, or not | Skills |
| `orchestrator/knowledge` | `repo` (optional) | Finds the repo's knowledge graphs, starting a fetch of an unfetched docs submodule | `{ repo, graphs, truncated, pending, sources, notes }` |
| `orchestrator/readKnowledge` | `repo` (optional), `path` | Reads one Markdown page of the repo, with its pending updates | `{ path, text, updates }` |
| `orchestrator/pinKnowledge` | `repo` (optional), `root`, `value` (`true`, `false` or `null`) | Shows a graph as one the repo uses, moves it to the other components, or clears the pin | As `orchestrator/knowledge` |
| `orchestrator/approveKnowledge` | `repo` (optional), `id` (optional) | Approves one knowledge update, or every pending one in the repo | `{ approved, repo, graphs, truncated, pending }` |

`orchestrator/applyChange` applies any open change, reviewed or not: it is the page's Apply
button. The model's `apply_change` tool requires an approval; see [changes, apply](../changes/apply.md).

## Status object

| Field | Content |
|---|---|
| `server` | `{ name: "orchestrator-bob", version: "0.3.0" }` |
| `repo`, `git`, `repos` | The current repo path, whether it is a git repo, and the repo list |
| `security`, `levels` | The level now, and `none`, `restricted`, `private` |
| `bob` | `installed`, `version` (first line of `bob --version`), `keySet` (whether `BOB_API_KEY` is set) |
| `roles` | Whether the role modes are installed |
| `tools` | The names `tools/list` would return now |
| `instructions` | The playbook |
| `changes` | Change summaries |

## Change summary

Each change in `changes` has `id`, `status` (`open`, `applied` or `discarded`), `task`,
`created`, `updated`, `rounds` (a count), `review` (the latest review record or `null`),
`branch`, `worktree` and `origin` (`{ kind, id }` of the conversation that asked for it, or `null`).

## Conversation history

- Each entry of `sessions` is a record (see [session history](../dev-mode/session-history.md)) with
  its `title` filled in where a Claude Code transcript gives one, `resumable` (a Claude Code
  transcript exists; a Codex thread id is known; never for OpenCode) and `repoName`, the folder's name.
- `changesBySession` maps every origin id found in any change record, a chat's `s` id or a dev
  conversation's `d` id, in any repo, to `{ id, status, task, repo, created }` for each change.
- `sessionExcerpt` and `setSessionSummary` take only an id that has a record. A malformed or
  unknown id is error `-32602`, which the bridge answers as `400`; so is a malformed id for
  `deleteSession`, while one with no record is removed as nothing.

## See Also

- [bridge, routes](../bridge/routes.md) -- the HTTP routes that call these
- [repositories, selection](../repositories/overview.md) -- `chooseFolder` and `setRepo`
- [Bob roles, skills](../bob-roles/skills.md) -- the skill methods
- [changes, lifecycle](../changes/overview.md) -- apply and discard
- [dev mode, session history](../dev-mode/session-history.md) -- the records behind the conversation methods
