<!-- title: MCP Server Security Filter -->
<!-- keywords: security level, redaction, restricted, private, forbidden paths -->
<!-- summary: The three security levels, what redaction replaces, and when Private blocks a tool result. -->
# MCP Server Security Filter

Every `tools/call` result is filtered before it is returned, because it goes to a model outside
the machine. The level is read for each call, so a change on the Bob page applies to the next
call in every copy of the server.

## Levels

| Level | Effect on a tool result |
|---|---|
| `none` | Returned unchanged |
| `restricted` | Credential-shaped strings replaced by a redaction marker |
| `private` | Redacted as `restricted`; if any marker remains, the whole result is replaced by a "Blocked by Private mode" message and `isError` is `true` |

The level comes from the `security` key of the server's settings file, else
`ORCHESTRATOR_SECURITY`, else `restricted`. See [settings file](settings.md).

## What redaction replaces

| Shape | Kept prefix |
|---|---|
| Anthropic, OpenAI project and other `sk-` style API keys | `sk-ant-`, `sk-proj-`, `sk-` |
| Google API keys | `AIza` |
| GitHub tokens (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`) | `gh` |
| Slack tokens (`xoxa-`, `xoxb-`, `xoxp-`, `xoxr-`, `xoxs-`) | `xox` |
| `Bearer` or `Basic` credentials of 16 or more characters | `Bearer` |
| Three-part JWTs | none |
| PEM private key blocks | none |
| `<NAME>=<value>` or `<NAME>: <value>` where the name contains `SECRET`, `TOKEN`, `PASSWORD`, `PASSWD`, `API_KEY`, `APIKEY`, `PRIVATE_KEY`, `PRIVATEKEY` or `CREDENTIAL` (any case) and the value has 6 or more characters | The name |

The trace's `redactions` field counts the markers the filter added to that result.

## Files never read

The route scanner and the citation checker skip paths that name `.env` files, `.git/`,
`node_modules/`, `.ssh/`, `id_rsa`, `id_ed25519` or `id_ecdsa`, and files ending `.pem`, `.p12`,
`.pfx`, `.key`, `.keystore`, `.jks`, `.asc` or `.gpg`, at every level. Bob's own file access is
limited by its role modes, not by this list; see [Bob roles, boundary](../bob-roles/running-bob.md).

## Known limits

- Redaction recognizes only the shapes above. Other sensitive text in the repository, such as
  internal hostnames or customer data, passes at `restricted` and `private`.
- Under `private`, a result that already contains a redaction marker in the source text is
  blocked even though nothing was redacted.
- Only tool results are filtered. Text the user types and model replies are not.

## See Also

- [settings file, levels](settings.md) -- where the level is stored
- [protocol, tool results](protocol.md) -- where the filter runs
- [team tools, citations](../team-tools/overview.md) -- the citation checker that also skips files
