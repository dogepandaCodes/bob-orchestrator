<!-- title: Knowledge Graph -->
<!-- keywords: knowledge graph, overview.md, master_doc_plan.md, reader, updates -->
<!-- summary: How dev mode finds the session repo's knowledge graph, lists it on the left, and opens its pages. -->
# Knowledge Graph

Dev mode's left pane, headed `KNOWLEDGE GRAPH`, shows the session repo's knowledge graphs: a
folder per topic with an `overview.md` index, pages with title, keywords and summary header
comments, and a `master_doc_plan.md` at each graph's root.

## Finding graphs

`orchestrator/knowledge` (route `GET /bob-api/knowledge?repo=<path>`) finds roots two ways:

| Way | Rule |
|---|---|
| Scan | A folder holding both `overview.md` and `master_doc_plan.md`, up to 6 levels below the repo and 10,000 folders |
| Index | A link to `<folder>/overview.md` in the repo's `AGENTS.md`, in an `AGENTS.md` it names (such as `sc-dev-docs/AGENTS.md`), or in a submodule's `AGENTS.md`; links resolve from the file holding them |

The scan skips dot folders, `node_modules`, `submodules`, `dist`, `build`, `coverage`, `vendor`
and `target`. A root another graph reaches is shown only there. [Multi-repo](../repositories/multi-repo.md): each repository alone.

## Docs in a submodule

Shared docs (`sc-dev-docs/lsf/<repo>/`) arrive as `.gitmodules` submodules, maybe several. Roles:

| Role | Rule | Maps code |
|---|---|---|
| own | Outside every submodule; or named after the repo (its main checkout's folder or `origin` URL, also as a `name-` or `name_` suffix), or its plan's first 40 lines say Repository `` `name` `` | From the repo root |
| used | Linked from an `AGENTS.md` outside every submodule, or from an own graph's `overview.md` or plan (pac's docs linking cuf's), or named after another submodule of the repo | Only when named after a submodule: from that submodule's folder |
| other | The rest | No |

Own and used roots are each a tree, own first, a used one tagged `USES`, and a link from one root
into another isn't followed as a subfolder. Other roots sit under a closed `OTHER COMPONENTS (n)`
toggle. A pin moves a used or other root between the two (`~/.orchestrator/knowledge-pins.json`).

A docs submodule (one holding a root, named in an `AGENTS.md` as `<path>/`, or with `doc` or
`docs` in its path) that isn't checked out is fetched in the background with `git submodule
update --init`, credentials as for the [git tools](../team-tools/git-tools.md); a failed fetch
is retried after 5 minutes. `notes` (`{ key, text, fetching? }`, amber boxes) say it is being
fetched or why it failed, when its `origin/<branch>` is ahead as of its last fetch (keyed by its
commit), when it is checked out off the pin, and when no root in it is own or used. All but a
running fetch's can be closed; a closed key stays hidden for that repo (in the browser) until the
situation, and so the key, changes. `sources` gives each one's commit and date.

## Building the listing

Each folder's `overview.md` gives its title (the first heading, without a trailing `Overview`),
its description (the first line after it), and its entries: list lines holding a Markdown link
(keywords as the text, a `.md` target) followed by `--` and a summary.

- A target that is another folder's `overview.md` becomes a subfolder, up to 8 levels deep.
- Any other `.md` target becomes a page, titled from its `title` header, else its first heading,
  else the link text; its summary comes from the `summary` header, else the entry's text. Only
  the first 4096 bytes of a page are read for this.
- A target that does not exist is listed as missing; one outside the repo or with a URL scheme
  is ignored. At most 3000 entries are returned; past that the answer is marked truncated.

## Reading a page

`orchestrator/readKnowledge` (route `POST /bob-api/knowledge/read` with `{ repo, path }`) returns
one page's Markdown. It refuses, with code `-32602`, a path that does not end `.md`, does not
resolve (symlinks followed) to a file inside the repo, is a protected path, or is over 1,000,000
bytes. A `repo` passes the same checks as choosing a repo; see
[repositories, refused folders](../repositories/selection.md).

## In the page

- The pane opens each own graph one level; a folder shows its entry count and toggles open.
- A hide button beside refresh collapses the pane to a slim rail with a show button, the
  `KNOWLEDGE GRAPH` label and an accent dot while updates wait. The choice is kept in the
  browser; the pane is expanded when nothing is stored. Refresh reads the repo again.
- The filter matches page titles, keywords and summaries, listing up to 200 pages.
- A page opens in a reader over the terminals, built element by element (never a page's HTML):
  a link to another `.md` page opens it there, with Back; an `http` or `https` link opens a new
  tab. Close or Escape returns to the terminals.

## Reviewing updates

Each graph's top folder shows the summed count of its pending updates, category folders an
accent dot, and updated pages a medium-weight title with an accent dot hanging in the left
margin, in the tree and the filter results. Folders holding updates open by themselves. A banner counts the updates with Approve all, which asks once to confirm.
Once Approve all succeeds, the pane collapses back to the category folders. The pane reloads
every 15 seconds, every 3 while a fetch runs; dev mode also re-reads Changes every 4 seconds
(not while hidden), so within seconds of any apply the pane and open page reload.

In the reader, every block, list item or table row holding a line a pending update added is
highlighted. A panel beside the page shows the update under the pointer, or the first one: its
change id, applied time and task, the change's code diff or the page's own diff, and Approve.
With several updates on a page it also offers Approve page. Approving reloads both the page and
the pane. See [changes, knowledge updates](../changes/knowledge-updates.md).

Highlights match by line text, so an unchanged line identical to an added one is highlighted
too. They use the active provider's accent, following the session's theme (tints at low
strength); page titles keep the normal text colour, as the accent can be too pale to read.

## See Also

- [workspace, layout](workspace.md) -- where the pane sits
- [bridge, routes](../bridge/routes.md) -- the knowledge routes
- [Orchestrator overview](../overview.md) -- this graph's own root
