<!-- title: Orchestrator Playbook and Team-Lead Brief -->
<!-- keywords: playbook, team lead, instructions, system prompt, leadBrief -->
<!-- summary: The rules every orchestrator model gets, the dev-mode team-lead brief, and where each is delivered. -->
# Orchestrator Playbook and Team-Lead Brief

## Playbook

One block of rules for every orchestrator model:

- It is the team lead: it plans, hands each piece to the right teammate, reconciles the results
  and answers the user; explorers and a verifier read code, an implementer changes it, a
  reviewer checks it.
- Work starts from the repo's knowledge graph: `read_knowledge` for the index, then the pages
  the request touches, whose paths go into each teammate's task. The code wins where they
  disagree. Pages in a shared docs submodule are committed and proposed there, with `repository`
  on every git tool: a branch, a commit, a pull request to the docs repository; the product
  repo's pointer moves only when the user asks.
- Route questions go to `list_endpoints`, `search_endpoints` and `diff_route` first.
- Code questions are split into independent parts, one `delegate` explorer call each, in the same
  turn.
- A finding that decides the next step, or two answers that disagree, go to the verifier.
- Changes go through `implement_change` then `review_change`, even a one-line change, revised
  until approved, with no limit on rounds; only an issue that survives two revisions unchanged is
  taken back to the user.
- `implement_change` returns the implementer's summary and git's list of changed files, with
  the diff only when short: the lead checks the summary against the list and its plan, leaves the
  line-by-line reading to the reviewer, and reads a file's diff with `show_change` when it needs
  the code itself (a detail the user asks about, implementer and reviewer disagreeing).
- The implementer is told which graph pages describe the code it changes, and updates them in
  the same change; the server reports coverage and the reviewer checks it.
- An approved change is applied with `apply_change`; it is called applied only after that
  succeeds, and each graph page it updated is highlighted for the user. A change that no longer
  applies cleanly is reported to the user, who can merge it by hand from the app.
- Teammates read only inside the repository or worktree; anything else on the machine they need
  (an installed package, another checkout) goes in that call's `read_outside`. A
  [multi-repo workspace](../repositories/multi-repo.md)'s paths start with a repository's folder,
  a change may span several, and each git tool takes `repository` per repository.
- A teammate that reaches its turn limit keeps its work and is continued, not restarted: the
  same `change_id` for the implementer or reviewer, or `follow_up` for `delegate`.
- Answers cite `file:line`; a citation the server marked as not holding up is not evidence.
- git: `git_status` freely; a commit, branch, pull, push or pull request only when the user asked
  for it in the conversation, never as a step of its own. A push or pull request waits for the
  user in the app, which the model says; the default branch is pushed to only when the user named
  it. A push or pull request is claimed only after the tool said so, with the link it returns.

| Delivered as | To |
|---|---|
| `instructions` in the `initialize` answer | Any MCP client, such as Claude Code |
| `instructions` in `orchestrator/status` | The web app, which puts it in the chat's system prompt |

## Team-lead brief

Dev mode adds a longer brief to the orchestrator CLI's own system prompt, naming the repo:

- It is the team lead, not a solo developer, and never does the team's work itself.
- It names each teammate and that teammate's tool, and says up to three explorers work at once.
- Seven steps: plan (starting with `read_knowledge`), find out (parallel explorers, given the
  relevant pages), settle doubts (verifier), change (implementer, even one line, with the pages
  to update), review until approved, apply, report with citations.
- A git section: `git_status` freely; commit, branch, pull, push or a pull request only when the
  user asks, never as a step of its own; a push or pull request waits for the user's Allow in the
  app; the default branch only when named. Applied changes stay uncommitted until the user asks.
- It has no file or editing tools, by design: it must not use its shell to read the code or change
  the repo's files, must not ask the user to do the work, must not paste code for the user, runs
  git through the git tools only, and says so if `implement_change` is missing (not a git repo
  nor a folder of them). Plain conversation is answered directly. In a multi-repo workspace, a
  paragraph names the repositories and says how paths, changes and the git tools work there.
- A shell section: its shell is for the machine (tools, project setup, builds or tests asked for,
  git and GitHub access), runs unapproved, so it says what each command does first, asks before
  one that deletes, overwrites or can't be undone (`rm`, forced git, `sudo`), hands typed-input
  commands such as `gh auth login` to the user, and never prints or sends a secret.

`leadBrief` rewrites each team tool name to the name the CLI shows its model, such as
`mcp__orchestrator-bob__delegate` for Claude Code, so the brief never names a tool the model
cannot call.

How each CLI receives it, and which of its own tools are removed, is in
[dev mode, CLIs](../dev-mode/clis.md).

## Implementer knowledge note

For a repository with a knowledge graph, the first round's prompt to the implementer adds
`implementerKnowledgeNote`:

- Update the pages describing the code you change, in the same change, found through the chunk
  table in `master_doc_plan.md` and the folder's `overview.md`.
- Follow the page format: three header comments, ASCII only, at most 100 lines, a `## See Also`
  section, and a new page listed in its folder's `overview.md`.
- Leave an unrelated wrong page alone and mention it in `open_questions`.
- When a root is in a submodule the change has a worktree of: that it is a shared submodule
  checked out in the workspace, and to edit only this repo's component.
- When the repo uses other graphs (see [dev mode, knowledge graph](../dev-mode/knowledge-graph.md)):
  read them for context, and edit them only when changing the code they document.

## See Also

- [read knowledge, index](read-knowledge.md) -- the graph the plan starts from
- [change tools, apply](change-tools.md) -- the change cycle the playbook describes
- [chat, system prompt](../chat/overview.md) -- where the web app uses the playbook
- [dev mode, CLIs](../dev-mode/clis.md) -- where the brief goes
