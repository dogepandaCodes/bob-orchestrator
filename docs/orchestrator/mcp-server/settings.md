<!-- title: MCP Server Settings File -->
<!-- keywords: settings.json, settings.local.json, security level, rolesUseSkills, ORCHESTRATOR_SECURITY -->
<!-- summary: The shared settings file every server copy reads on each call, its keys, and its defaults. -->
# MCP Server Settings File

The server keeps two settings in `~/.orchestrator/settings.json` (under `ORCHESTRATOR_HOME` when
set). Every copy of the server (the bridge's, Claude Code's, dev mode's, the desktop app's) reads
the same file, again on every call, so a change made on the Bob page governs all of them.

Earlier versions kept it as `settings.local.json` next to the server's code, which is read-only
inside the desktop app. While the new file doesn't exist, that old one is read; the first change
writes the new file, and the old one is no longer read.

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

- A missing file (and no old one) or a damaged file reads as empty, so the defaults apply.
- An invalid `security` value in the file is ignored; the environment variable or default
  applies instead.
- `orchestrator/setSecurity` with any other value fails with code `-32602`.
- Writes merge the new key into what is there, write a temporary file named after the process id,
  then rename it over the file, so another copy never reads half a file.
- The file is outside the repository, so saving it never reloads the page.

## See Also

- [security filter, levels](security-filter.md) -- what the level does
- [Bob roles, skills](../bob-roles/skills.md) -- what `rolesUseSkills` changes
- [runtime files, state](../runtime-files/overview.md) -- every file Orchestrator writes
