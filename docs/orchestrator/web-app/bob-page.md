<!-- title: Bob Page -->
<!-- keywords: Bob page, status, repo picker, security level, skills -->
<!-- summary: The Bob settings page: connection status, repo picker, setup steps, changes, security level and skills. -->
# Bob Page

## Status

| Row | Shows |
|---|---|
| Orchestrator server | `orchestrator-bob` and its version, and the tool count; else the bridge's error |
| Bob Shell | Not installed (questions fall to the scanner), or its version and whether `BOB_API_KEY` is set |
| Roles | Role names and the installed file's path, or out of date; before install, "Installed automatically once Bob Shell is present" |
| Repository | The current repo; notes when it is not under git, which turns the implementer off |

The header badge reads `Connected` only when Bob is installed and `BOB_API_KEY` is set in the
server's environment, `Scanner only` when the server answers otherwise, `Not connected` when it
does not answer, and `Checking...` meanwhile. Clicking the badge checks again, and the page
checks again whenever the window regains focus.

## Repo picker

Recent repos, a button that opens the native folder dialog, and a path field. Each row is tagged
`git` or `no git - read-only`; rows other than the current one have a Use button. See
[repositories, selection](../repositories/selection.md). On a [remote host](../remote/overview.md),
**Choose folder...** opens a folder browser in the page instead: one folder's subfolders at a time,
git checkouts marked, a path field, and **Use** for the folder open (never the home folder or a
drive's root). The page's subtitle, the picker and the setup steps then name the host, and the
key step says to export it in the host's shell profile and reconnect.

## Setup steps

Four steps: install Bob Shell (the page shows the installer command, PowerShell's in the app on
Windows, and says it needs Node 24 or newer; then, for when the installer fails or npm answers
`E401` or `E403`, `npm install -g @ibm/bob` from the public registry), set `BOB_API_KEY` in the user's own shell profile (a
user environment variable on Windows) and restart, accept Bob's license
once in an interactive session, and ask about the code. Steps 1, 2 and 4 show a done mark; step 3
has none. The page's text says only ICA-connected models call the tools.

## Changes

The repo's open changes, then the first five settled ones from the server's list, each with its
review state; open ones have Apply and Discard. Discard takes two clicks; the first shows
`Discard for good?`. A repo without git shows a no-git message instead.

## Security level

Three cards, `none`, `restricted` (tagged recommended) and `private`, describing the filter;
picking one calls `orchestrator/setSecurity`. The `private` card says an AST pass that strips
function bodies is planned and not built. See [MCP server, security filter](../mcp-server/security-filter.md).

## Skills

Bob's skills for the repo, grouped by scope, plus the roles' skills switch and a form to add or
edit a skill. An editable skill has an on-its-own switch and an edit button. A non-editable skill
(such as a plugin skill) has no switch: it shows `on` or `off` with `read-only`, and its group is
labeled read-only.

- Row tags: overrides another skill, invalid name, `off`, and `only as /<name>`.
- A filter box appears only above 8 skills.
- The Global group previews 6 skills, with a Show all button.

In the form, a new skill is saved to This repo or All repos. The name is forced to lowercase
letters, digits and dashes, up to 64 characters.

With a chat model selected, the form can have that model draft the name, trigger and steps.
Drafting is enabled from 8 characters of request. The model is asked for one JSON object, the
reply's first `{` to last `}` is parsed, and the name is turned into a valid folder name. The
user reviews the draft before saving. See [Bob roles, skills](../bob-roles/skills.md). The Context
page asks the same model for conversation summaries; see [context summaries](context-summaries.md).

## See Also

- [MCP server, page methods](../mcp-server/page-methods.md) -- the calls behind the page
- [changes, apply](../changes/apply.md) -- what the change buttons do
- [shell, pages](shell-and-navigation.md) -- the other pages
