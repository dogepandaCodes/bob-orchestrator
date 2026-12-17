<!-- title: Read Knowledge Tool -->
<!-- keywords: read_knowledge, knowledge graph, index, pages, orchestrator -->
<!-- summary: How the orchestrator reads the repo's knowledge graph: the index first, then single pages. -->
# Read Knowledge Tool

`read_knowledge` gives the orchestrator the repo's knowledge graph, found the same way as the
knowledge graph pane; see [dev mode, knowledge graph](../dev-mode/knowledge-graph.md). It needs
neither Bob nor git, so it is always offered. Its trace `source` is `knowledge`, shown in the
chat as `docs`.

## Arguments

| Argument | Required | Returns |
|---|---|---|
| none | | The index of every graph in the repo |
| `path` | no | One page, by its path relative to the repo |

Both answers are cut at 60,000 characters. A page path follows the same rules as the reader:
Markdown only, inside the repo, not protected, at most 1,000,000 bytes. A page read adds
`page: <path>` to the trace meta.

## Index

- A first line naming the repo and saying the code wins where a page disagrees.
- In a [multi-repo workspace](../repositories/multi-repo.md), a line naming its repositories;
  each graph's `#` line, and each other component's, adds `[repository <name>]`, and paths start
  with the repository's folder. With no graph, it names the repositories it searched.
- Per docs submodule, a line giving the commit its pages are from and saying edits to them land
  in the user's checkout of it; then each of the pane's notes, as `Note: ...`.
- Per own graph, a `#` line with its title and root `overview.md`, then its description.
- Per folder, `- <title>/ (<overview path>) -- <description>`, indented by depth.
- Per page, `- <path> -- <title>: <summary>`, marked `(missing)` when listed but absent.
- At most 500 entries, with a note to read a folder's `overview.md` for the rest.
- Other components (other repos' docs in a shared submodule) last, under one heading, one line
  each with its root `overview.md`, to read when a task crosses into them.
- With no graph: a line saying none was found and how graphs are recognized, then the notes.

## Why an index and not every page

The orchestrator reads the index at the start of a task and then only the pages the task
touches. The playbook tells it to do so, and to name those page paths in each teammate's task;
see [playbook](playbook.md). The index stays small as a graph grows, where every page would not.

## See Also

- [playbook, knowledge graph](playbook.md) -- when the orchestrator calls it
- [changes, knowledge updates](../changes/knowledge-updates.md) -- how the graph stays true
- [dev mode, knowledge graph](../dev-mode/knowledge-graph.md) -- the same graph for people
