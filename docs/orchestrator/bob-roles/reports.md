<!-- title: Role Reports and Citation Checks -->
<!-- keywords: report, json block, citation, evidence, verified -->
<!-- summary: How a role's answer is parsed, how each citation is checked, and how the report is rendered. -->
# Role Reports and Citation Checks

## Parsing

A role's answer is searched for fenced `json` blocks; the last one is the report and the prose
before it is kept as the role's notes. With no block, or a block that does not parse, the whole
answer is kept as prose and the report has no structure.

## Citation check

Every citation is checked: each `evidence` entry under `findings` and `results`, and each entry
in `issues`. The result is written onto the citation as `check`.

| Result | When |
|---|---|
| `verified` | The quote, compared lowercase with whitespace collapsed, appears within three lines either side of the cited line |
| `line exists` | The line exists and no quote was given |
| `quote not found near that line` | The quote is not in that window |
| `no line <n> (file has <m>)` | The line number is out of range |
| `file not found` | The file cannot be read |
| `file too large to check` | Over 2 MiB |
| `protected file, not checked` | A path the server never reads; see [security filter](../mcp-server/security-filter.md) |
| `outside the workspace` | The path resolves outside the workspace and outside the run's `read_outside` (files inside it are checked like the workspace's) |
| `no file named` | The citation has a `file` key, but it is empty |

An entry with no `file` key is skipped: it is neither checked nor counted.

`cited` counts the citations; `verified` counts those whose result is `verified` or
`line exists`. Both go into the call's trace.

## Rendering

The model receives a plain-text report:

1. A head line: `Role: <role>` and extra fields (such as `task_id`, or `change_id` and `round`),
   joined by a middle dot with a space either side.
2. `Verdict:` and the summary, when present.
3. `Findings:`, `Rulings:` and `Issues:` lists; every citation whose check is not `verified`
   carries its result in brackets after `file:line`. A ruling prints as `[verdict] claim`, with
   an optional note line. `Issues:` appears only when the report has a verdict, and reads
   `Issues: none` when the list is empty.
4. `Files changed`, `Decisions`, `Open questions`, `Unknowns` and `Addressed` lists.
5. `Notes from the role:` with the prose.

A report with no structure is sent as a note that the role returned none, followed by its
answer.

## See Also

- [role modes, report fields](role-modes.md) -- which fields each role returns
- [team tools, delegate](../team-tools/delegate.md) -- where the counts surface
- [web app, traces](../web-app/overview.md) -- how the page shows them
