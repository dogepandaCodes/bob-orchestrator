<!-- title: Knowledge Graph -->
<!-- keywords: knowledge graph, overview.md, master_doc_plan.md, reader, updates -->
<!-- summary: How dev mode finds the session repo's knowledge graph, lists it on the left, and opens its pages. -->
# Knowledge Graph

Dev mode's left pane, headed `KNOWLEDGE GRAPH`, shows the knowledge graph of the session's repo:
documentation in this graph's own shape, a folder per topic with an `overview.md` index, pages
with title, keywords and summary header comments, and a `master_doc_plan.md` at each graph's root.

## Finding graphs

`orchestrator/knowledge` (route `GET /bob-api/knowledge?repo=<path>`) finds roots two ways:

| Way | Rule |
|---|---|
| Scan | A folder holding both `overview.md` and `master_doc_plan.md`, up to 6 levels below the repo and 10,000 folders |
| Index | A link to `<folder>/overview.md` in the repo's `AGENTS.md` |

The scan skips folders whose names start with a dot and `node_modules`, `submodules`, `dist`,
`build`, `coverage`, `vendor` and `target`. A root that another graph already reaches is shown
only inside that graph.

## Building the listing

Each folder's `overview.md` gives its title (the first heading, without a trailing `Overview`),
its description (the first line after it), and its entries: list lines holding a Markdown link
(keywords as the text, a `.md` target) followed by `--` and a summary.

- A target that is another folder's `overview.md` becomes a subfolder, up to 8 levels deep.
- Any other `.md` target becomes a page, titled from its `title` header, else its first heading,
  else the link text; its summary comes from the `summary` header, else the entry's text. Only
  the first 4096 bytes of a page are read for this.
- A target that does not exist is listed as missing; one outside the repo or with a URL scheme
  is ignored.

At most 3000 entries are returned; past that the answer is marked truncated.

## Reading a page

`orchestrator/readKnowledge` (route `POST /bob-api/knowledge/read` with `{ repo, path }`) returns
one page's Markdown. It refuses, with code `-32602`, a path that does not end `.md`, does not
resolve (symlinks followed) to a file inside the repo, is a protected path, or is over 1,000,000
bytes. A `repo` passes the same checks as choosing a repo; see
[repositories, refused folders](../repositories/selection.md). Nothing here goes to a model.

## In the page

- The pane opens each graph one level; a folder shows its entry count and toggles open.
- A hide button beside refresh collapses the pane to a slim rail with a show button, and the
  `KNOWLEDGE GRAPH` label and an accent dot while updates wait. The choice is kept in the browser
  and survives a reload; the pane is expanded when nothing is stored.
- The filter matches page titles, keywords and summaries, and lists up to 200 pages with their
  folder.
- The refresh button reads the repo again.
- A page opens in a reader over the terminals: header keywords, the summary under the title,
  headings, lists, tables, code and links. A link to another `.md` page opens it there, with
  Back; an `http` or `https` link opens a new tab. Close or Escape returns to the terminals.
- The reader builds page elements itself and never inserts a page's HTML.

## Reviewing updates

Each graph's top folder shows the summed count of its pending updates, category folders show
an accent dot, and updated pages show their title in medium-weight text with an accent dot
beside it, with no row fill and no number, both in the tree and in the filter results. The dot
hangs in the left margin, so titles stay aligned with their siblings. Folders holding updates
open by themselves. A banner counts the updates with Approve all, which asks once to confirm.
Once Approve all succeeds, the pane collapses back to the category folders. The pane reloads
every 15 seconds, so updates from the orchestrator appear on their own. While dev mode is open,
the page also re-reads the Changes list every 4 seconds, drawer or not, except while hidden.
Within a few seconds of an apply, whether the user's Apply or the orchestrator's, the list shows
one more applied change, and the pane reloads and the open page is read again.

In the reader, every block, list item or table row holding a line a pending update added is
highlighted. A panel beside the page shows the update under the pointer, or the first one: its
change id, applied time and task, the change's code diff or the page's own diff, and Approve.
With several updates on a page it also offers Approve page. Approving reloads both the page and
the pane. See [changes, knowledge updates](../changes/knowledge-updates.md).

Highlights match by line text, so an unchanged line identical to an added one is highlighted
too.

The highlights use the active provider's accent, so they follow the session's theme (Claude
orange, ChatGPT green, Gemini blue, light or dark): the dots, the count badge, the bar beside
a highlighted block, the Update chips and the approve buttons take the accent, with the theme's
text-on-accent colour on filled ones. The banner and block tints are the accent at low
strength. Page titles stay in the normal text colour, since the accent can be too pale to read
as text on the light themes.

## See Also

- [workspace, layout](workspace.md) -- where the pane sits
- [bridge, routes](../bridge/routes.md) -- the knowledge routes
- [Orchestrator overview](../overview.md) -- this graph's own root
