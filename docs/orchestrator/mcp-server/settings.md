<!-- title: MCP Server Settings File -->
<!-- keywords: settings.local.json, security level, rolesUseSkills, ORCHESTRATOR_SECURITY -->
<!-- summary: The shared settings file every server copy reads on each call, its keys, and its defaults. -->
# MCP Server Settings File

The server keeps two settings in `settings.local.json`, next to the server's own code. Every copy
of the server (the dev bridge's, Claude Code's, dev mode's) reads the same file, again on
every call, so a change made on the Bob page governs all of them.

## Keys

| Key | Values | Default | Set by |
|---|---|---|---|
| `security` | `none`, `restricted`, `private` | `ORCHESTRATOR_SECURITY` if it is one of the three, else `restricted` | `orchestrator/setSecurity` |
| `rolesUseSkills` | `true` or `false` | `false` (anything but `true` reads as off) | `orchestrator/setRolesUseSkills` |

Example:

```json
{
  "security": "restricted",
  "rolesUseSkills": false
}
```

## Behavior

- A missing or unreadable file reads as empty, so the defaults apply.
- An invalid `security` value in the file is ignored; the environment variable or default
  applies instead.
- `orchestrator/setSecurity` with any other value fails with code `-32602`.
- Writes merge the new key into what is there, write a temporary file named after the process id,
  then rename it over the file, so another copy never reads half a file.
- The file is listed in `.gitignore`, and the dev server's watcher ignores it so saving it does
  not reload the page.

## See Also

- [security filter, levels](security-filter.md) -- what the level does
- [Bob roles, skills](../bob-roles/skills.md) -- what `rolesUseSkills` changes
- [runtime files, state](../runtime-files/overview.md) -- every file Orchestrator writes
