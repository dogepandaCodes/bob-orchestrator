<!-- title: Bob Skills -->
<!-- keywords: skills, SKILL.md, disable-model-invocation, rolesUseSkills, skill roots -->
<!-- summary: Where Orchestrator finds Bob's skills, what it can change in them, and the roles' skills switch. -->
# Bob Skills

The Bob page lists and edits Bob's own skill files. A skill is a folder holding `SKILL.md`, with
frontmatter (`name`, `description`, optional `metadata`) and a body.

## Where skills are found

Searched in this order; the first skill with a given folder name wins and the later ones are
noted as overridden.

| Scope | Folders |
|---|---|
| `repo` | `<repo>/.bob/skills`, `<repo>/.agents/skills`, `<repo>/.claude/skills`, then `skills` folders one and two levels under `<repo>/.bob` |
| `global` | `~/.bob/skills` |
| `plugin` | `~/.bob/plugins/<plugin>/skills` |

The comment calls this Bob's own order of precedence; the code applies it to the listing only.

## What is listed

Each skill has `name`, `description` (or the first body line when there is none), `scope`,
`path`, `display` (home folder shown as `~`), `auto`, `command`, `valid` and `editable`. A skill
that hides a later duplicate also has `overrides`, the scope of the first hidden one. The list is
sorted by scope (`repo`, `global`, `plugin`), then by name.

- `auto` is false when `metadata.disable-model-invocation` is `true`, `yes` or `on`; the code
  comment says Bob then uses the skill only as a command.
- `command` is false only when `metadata.user-invocable` is `false`.
- `valid` needs a folder name of lowercase letters and digits in dash-separated parts, at most 64
  characters.
- `editable` needs a valid name and a scope other than `plugin`.

## Changes

| Action | Rule |
|---|---|
| Read | Only a path the current listing returns |
| Turn `auto` off or on | Writes `disable-model-invocation` under `metadata`; see below |
| Create | Valid name and non-empty description; written to `~/.bob/skills/<name>` for `global`, else `<repo>/.bob/skills/<name>`; refused if the folder exists; an empty body gets a default heading and the description is saved as one quoted line |
| Update | Replaces the description (folded lines included) and the body; refused when the description is empty |

The `auto` switch refuses only when turning `auto` off, when no `disable-model-invocation` line
exists, and when the `metadata:` line holds something other than nothing or `{}`. A missing
`metadata` block is created and an empty one is expanded. Turning `auto` on never refuses.

Every write goes through a temporary file and a rename. A refusal comes back with code `-32602`.

## Roles and skills

The `rolesUseSkills` setting (default off) decides whether the role runs keep Bob's `skill` tool
group. It is all or nothing. The Bob page can have the chat's selected model draft a new skill's
text. See [web app, Bob page](../web-app/bob-page.md). The Context page makes the same kind of
one-off request, with no tools, to title and summarize conversations; see
[context summaries](../web-app/context-summaries.md).

## See Also

- [settings file, rolesUseSkills](../mcp-server/settings.md) -- where the switch is stored
- [running Bob, boundary](running-bob.md) -- how the switch reaches Bob
- [page methods, skills](../mcp-server/page-methods.md) -- the methods behind the page
