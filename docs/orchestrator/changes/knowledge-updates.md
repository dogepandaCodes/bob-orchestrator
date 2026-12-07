<!-- title: Knowledge Graph Updates -->
<!-- keywords: knowledge updates, kg-updates, coverage, master_doc_plan.md, approve -->
<!-- summary: How a change keeps the knowledge graph true, and how its page updates wait for the user. -->
# Knowledge Graph Updates

When the repo has a knowledge graph, a change carries its documentation with it, and every page
it updated stays highlighted for the user until they approve it.

## During a change

- `implement_change`'s first-round task names the repo's own graph roots and tells the
  implementer to update, in the same change and in the graph's format, every page that describes
  code it changes. When a root is in a shared docs submodule, it adds that the submodule is
  checked out in the workspace and that only this repo's component is to be edited. A revision's
  task asks it to keep the pages in step.
- After each round the server computes the coverage: the graph pages the change updated, in any
  graph, and the own graphs' folders that document its code files but got no page update. The implementer's result
  and the reviewer's prompt both carry it as a `Knowledge graph (...)` line.
- The reviewer is told a page that contradicts the changed code, or a mapped page left
  describing the old behavior, is a major issue.

## Mapping code to folders

Each root's `master_doc_plan.md` supplies the map. Its Path Conventions table gives aliases,
such as `{m}` for the server folder. Its chunk table rows (`CHUNK-<n>`) give the files and folders
a chunk covers, backticked in the Source column. A pattern with `*` marks a prefix, and a pattern
ending in `/` matches as a folder prefix. The Target column names the chunk's folder. Source
paths are read relative to the repository root. Only the repo's own roots' plans are used: in
shared docs every component's plan uses paths relative to its own repository.

## When a change is applied

Applying (the page's button or `apply_change`) splits the change's diff per file. Every changed
`.md` file inside a graph root gets one record in `~/.orchestrator/kg-updates/<id>.json`:

| Field | Content |
|---|---|
| `id`, `status`, `created` | `k` plus time and random characters; `pending`; ISO time |
| `changeId`, `task`, `repo` | The change it came from |
| `file`, `page` | The page's real path, and its path in the repo |
| `applied`, `isNew` | When, and whether the change created the page |
| `added` | The page's added lines, trimmed and without duplicates |
| `pageDiff` | The page's own diff, cut at 60,000 characters |
| `codeDiff`, `codeFiles` | The diff of every file outside the graph, cut at 200,000 characters, and their paths |

The change record keeps `knowledgeUpdates`, the number of records made. A failure to record is
logged and does not undo the apply. A page the change deletes still gets a record, with `file`
left as the unresolved path.

## Approval

`orchestrator/approveKnowledge` with an `id` approves one record; with only `repo`, every
pending record whose page lies in that repo. Approving by id ignores `repo`. A malformed or
unknown id fails with `-32602`. Approved records keep their data with
`status: "approved"` and an `approved` time; only pending ones are shown.

## Known limits

- Only changes made through the change tools are recorded; edits made any other way are not.
- A change that updates no page records nothing, even when its coverage named stale folders.

## See Also

- [apply, approval gate](apply.md) -- the apply step that records updates
- [dev mode, knowledge graph](../dev-mode/knowledge-graph.md) -- where the highlights show
- [team tools, change tools](../team-tools/change-tools.md) -- the prompts that carry the coverage
