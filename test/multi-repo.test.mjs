// Run with `pnpm test`. Covers a multi-repo workspace: a folder that isn't a git repository but
// holds git checkouts side by side (mcp/multirepo.mjs), against real repositories in a temporary
// folder: finding its repositories, how the page describes it (mcp/workspace.mjs), and each
// repository's knowledge graph found as if it were opened alone (mcp/knowledge.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "multi-repo-")));
const saved = { ...process.env };
Object.assign(process.env, {
  ORCHESTRATOR_HOME: join(TMP, "home"),
  GIT_CONFIG_GLOBAL: join(TMP, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  ORCHESTRATOR_GH: join(TMP, "no-gh"),
});
writeFileSync(join(TMP, "gitconfig"), "[init]\n\tdefaultBranch = main\n");
after(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  rmSync(TMP, { recursive: true, force: true });
});

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
const write = (file, text) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const repo = (dir, files) => {
  mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q");
  for (const [name, text] of Object.entries(files)) write(join(dir, name), text);
  sh(dir, "add", "-A");
  sh(dir, "commit", "-qm", "init");
};

// The workspace: two repositories that work together, a script and the tools they need.
const WS = join(TMP, "director-1047");
const SVC = join(WS, "svc");
const CLI = join(WS, "cli");
repo(SVC, {
  "src/server.go": "package main\n\nfunc serve() {}\n",
  "docs/overview.md": "# Svc Overview\nThe service.\n- [core](core/overview.md) -- Core\n",
  "docs/core/overview.md": "# Core Overview\n- [serving](serving.md) -- How it serves\n",
  "docs/core/serving.md": "<!-- title: Serving -->\n<!-- keywords: serve -->\n<!-- summary: How it serves. -->\n# Serving\nIt serves.\n",
  "docs/master_doc_plan.md":
    "# Plan\n| Chunk | Area | Source | Scope | Target | Status |\n|---|---|---|---|---|---|\n| CHUNK-01 | Core | `src/*` | serving | `core` | COMPLETED |\n",
});
repo(CLI, { "cmd/logon.go": "package cmd\n\nfunc logon() { callSvc() }\n" });
write(join(WS, "env.sh"), "export PATH=$PATH\n");
repo(join(WS, ".tools", "go"), { "VERSION": "go1\n" }); // hidden: not one of the workspace's repositories
mkdirSync(join(WS, "notes")); // a plain folder
repo(join(TMP, "elsewhere"), { "x.txt": "x\n" });
symlinkSync(join(TMP, "elsewhere"), join(WS, "linked")); // a symlink could lead anywhere: left out
process.env.ORCHESTRATOR_REPO = WS;

const { childRepos, findRepo, workspaceRepos } = await import("../mcp/multirepo.mjs");
const { listFolder, listRepos, selectRepo } = await import("../mcp/workspace.mjs");
const { knowledgeCoverage, knowledgeGraphs, knowledgeIndexText, ownGraphRoots, readKnowledgePage, setKnowledgePin } = await import("../mcp/knowledge.mjs");
const names = (repos) => repos?.map((r) => r.name) ?? null;

/* -------------------------------------------------------- finding the repositories */

test("a folder of checkouts is a multi-repo workspace; hidden folders, symlinks and plain folders aren't its repositories", () => {
  assert.deepEqual(names(workspaceRepos(WS)), ["cli", "svc"]);
  assert.deepEqual(childRepos(WS).map((r) => r.path), [CLI, SVC]);
  assert.equal(findRepo(workspaceRepos(WS), "./svc/").path, SVC);
  assert.equal(findRepo(workspaceRepos(WS), "linked"), null);
});

test("a repository itself, a folder inside one, and a folder with no checkouts aren't multi-repo workspaces", () => {
  assert.equal(workspaceRepos(SVC), null);
  assert.equal(workspaceRepos(join(SVC, "docs")), null);
  assert.equal(workspaceRepos(join(WS, "notes")), null);
});

test("the page is told the workspace's repositories, and that changes and git work there", () => {
  const ws = selectRepo(WS);
  assert.equal(ws.git, true);
  assert.deepEqual(ws.repos, ["cli", "svc"]);
  assert.deepEqual(listRepos().current.repos, ["cli", "svc"]);
  const one = selectRepo(SVC);
  assert.equal(one.git, true);
  assert.equal(one.repos, undefined);
  selectRepo(WS);
});

test("the folder browser says how many checkouts a folder holds", () => {
  const listing = listFolder(TMP);
  const ws = listing.folders.find((f) => f.name === "director-1047");
  assert.equal(ws.git, false);
  assert.equal(ws.repos, 2);
  assert.equal(listing.folders.find((f) => f.name === "elsewhere").repos, undefined);
  const inside = listFolder(WS).folders;
  assert.equal(inside.find((f) => f.name === "svc").git, true);
  assert.equal(inside.find((f) => f.name === "svc").repos, undefined);
});

/* -------------------------------------------------------------------- knowledge */

test("each repository's graph is found as if it were opened alone, with paths from the workspace and its repository named", () => {
  const data = knowledgeGraphs(WS);
  assert.deepEqual(data.repos, ["cli", "svc"]);
  assert.equal(data.graphs.length, 1);
  const [g] = data.graphs;
  assert.equal(g.repo, "svc");
  assert.equal(g.role, "own");
  assert.equal(g.root, "svc/docs");
  assert.equal(g.path, "svc/docs/overview.md");
  assert.deepEqual(g.children.map((c) => c.path), ["svc/docs/core/overview.md"]);
  assert.equal(g.children[0].children[0].path, "svc/docs/core/serving.md");
  // The same graph, opened alone, has its usual paths.
  assert.equal(knowledgeGraphs(SVC).graphs[0].path, "docs/overview.md");
});

test("a page opens by its path from the workspace", () => {
  const page = readKnowledgePage(WS, "svc/docs/core/serving.md");
  assert.equal(page.path, "svc/docs/core/serving.md");
  assert.match(page.text, /It serves\./);
  assert.throws(() => readKnowledgePage(WS, "../elsewhere/x.md"), /isn't a file in this repository/);
});

test("the orchestrator's index names the repositories and which one each graph is in", () => {
  const text = knowledgeIndexText(WS);
  assert.match(text, /a folder of 2 git repositories side by side: cli, svc/);
  assert.match(text, /# Svc \(svc\/docs\/overview\.md\) \[repository svc\]/);
  assert.match(text, /- svc\/docs\/core\/serving\.md -- Serving: How it serves\./);
  const none = join(TMP, "bare-ws");
  repo(join(none, "a"), { "a.txt": "a\n" });
  repo(join(none, "b"), { "b.txt": "b\n" });
  assert.match(knowledgeIndexText(none), /^No knowledge graph in any of a, b:/);
});

test("a plan's code paths start at its own repository's folder", () => {
  assert.deepEqual(ownGraphRoots(WS), [join(SVC, "docs")]);
  const cov = knowledgeCoverage(WS, ["svc/src/server.go", "cli/cmd/logon.go"]);
  assert.deepEqual(cov.roots, ["svc/docs"]);
  assert.deepEqual(cov.stale, ["svc/docs/core"]);
  assert.deepEqual(knowledgeCoverage(WS, ["svc/src/server.go", "svc/docs/core/serving.md"]).stale, []);
});

test("a pin is the repository's own, the same whether the workspace or the repository is open", () => {
  const pins = join(process.env.ORCHESTRATOR_HOME, "knowledge-pins.json");
  const data = setKnowledgePin(WS, "svc/docs", false);
  assert.equal(data.graphs[0].role, "other");
  assert.deepEqual(JSON.parse(readFileSync(pins, "utf8")), { [SVC]: { docs: false } });
  assert.equal(knowledgeGraphs(SVC).graphs[0].role, "other");
  assert.equal(setKnowledgePin(WS, "svc/docs", null).graphs[0].role, "own");
  assert.throws(() => setKnowledgePin(WS, "docs", true), /isn't a knowledge graph root/);
});

/* ---------------------------------------------------------------------- changes */

const { applyChange, changeHead, commitRound, createChange, diffChange, discardChange, listChanges, strayFiles } = await import("../mcp/changes.mjs");
const { runGitTool } = await import("../mcp/gitops.mjs");
const { listTools } = await import("../mcp/repo.mjs");
const { leadBrief } = await import("../mcp/playbook.mjs");
const { existsSync } = await import("node:fs");
const branches = (dir) => sh(dir, "branch", "--list", "orchestrator/*", "--format=%(refname:short)");
const tool = (name, args = {}) => runGitTool(name, args).then((r) => r.text);

test("the change and git tools are offered in a multi-repo workspace", () => {
  const offered = listTools().map((t) => t.name);
  for (const t of ["implement_change", "review_change", "apply_change", "show_change", "git_status", "git_commit", "create_pull_request"]) assert.ok(offered.includes(t), t);
});

test("a change copies every repository side by side, each from the user's working state", async () => {
  write(join(CLI, "cmd", "draft.go"), "package cmd // not committed yet\n");
  const change = await createChange(WS, "Rename serve to run in svc and its caller in cli");
  try {
    assert.equal(change.repo, WS);
    assert.equal(change.workspace, change.worktree);
    assert.deepEqual(change.repos.map((r) => r.path), ["cli", "svc"]);
    assert.ok(existsSync(join(change.worktree, "svc", "src", "server.go")));
    assert.ok(existsSync(join(change.worktree, "cli", "cmd", "draft.go")), "the user's new, uncommitted file comes along");
    assert.ok(!existsSync(join(change.worktree, "env.sh")), "only the repositories are copied");
    assert.equal(branches(CLI), `orchestrator/${change.id}`);
    assert.equal(branches(SVC), `orchestrator/${change.id}`);
    assert.deepEqual(listChanges(WS).map((c) => c.id), [change.id]);
    assert.deepEqual(listChanges(SVC), []);
  } finally {
    await discardChange(change.id);
    rmSync(join(CLI, "cmd", "draft.go"));
  }
  assert.ok(!existsSync(change.worktree));
  assert.equal(branches(CLI), "");
  assert.equal(branches(SVC), "");
});

test("edits in several repositories are diffed with paths from the workspace and applied to each", async () => {
  const change = await createChange(WS, "Rename serve to run");
  const wt = change.worktree;
  write(join(wt, "svc", "src", "server.go"), "package main\n\nfunc run() {}\n");
  write(join(wt, "svc", "docs", "core", "serving.md"), "<!-- title: Serving -->\n<!-- keywords: serve -->\n<!-- summary: How it serves. -->\n# Serving\nIt runs.\n");
  write(join(wt, "cli", "cmd", "logon.go"), "package cmd\n\nfunc logon() { callSvcRun() }\n");
  write(join(wt, "NOTES.md"), "stray\n");
  assert.equal(await commitRound(change, 1), true);
  assert.equal((await changeHead(change)).split(",").length, 2);
  assert.deepEqual(strayFiles(change), ["NOTES.md"]);

  const diff = await diffChange(change);
  assert.deepEqual(diff.files.map((f) => f.file).sort(), ["cli/cmd/logon.go", "svc/docs/core/serving.md", "svc/src/server.go"]);
  assert.match(diff.patch, /diff --git a\/cli\/cmd\/logon\.go b\/cli\/cmd\/logon\.go/);
  assert.match(diff.patch, /\+func run\(\) \{\}/);
  assert.deepEqual((await diffChange(change, ["svc/src/server.go"])).files.map((f) => f.file), ["svc/src/server.go"]);

  const done = await applyChange(change.id);
  assert.equal(done.status, "applied");
  assert.deepEqual(done.inRepos, [
    { path: "cli", files: ["cli/cmd/logon.go"] },
    { path: "svc", files: ["svc/docs/core/serving.md", "svc/src/server.go"] },
  ]);
  assert.equal(done.knowledgeUpdates, 1);
  assert.equal(knowledgeGraphs(WS).pending, 1);
  assert.equal(readFileSync(join(SVC, "src", "server.go"), "utf8"), "package main\n\nfunc run() {}\n");
  assert.match(readFileSync(join(CLI, "cmd", "logon.go"), "utf8"), /callSvcRun/);
  assert.ok(!existsSync(join(WS, "NOTES.md")), "a file outside the repositories isn't applied");
  // Uncommitted edits in each of the user's checkouts; the change's worktrees and branches are gone.
  assert.equal(sh(SVC, "diff", "--name-only"), "docs/core/serving.md\nsrc/server.go");
  assert.equal(sh(CLI, "diff", "--name-only"), "cmd/logon.go");
  assert.equal(sh(SVC, "diff", "--cached", "--name-only"), "", "nothing is staged");
  assert.ok(!existsSync(change.worktree));
  assert.equal(branches(SVC), "");
  assert.equal(branches(CLI), "");
});

test("an apply is all or nothing across the repositories", async () => {
  const change = await createChange(WS, "Touch both");
  write(join(change.worktree, "cli", "cmd", "logon.go"), "package cmd\n\nfunc logon() { callSvcRun(1) }\n");
  write(join(change.worktree, "svc", "src", "server.go"), "package main\n\nfunc run(n int) {}\n");
  await commitRound(change, 1);
  // The user changes the same line in svc meanwhile.
  write(join(SVC, "src", "server.go"), "package main\n\nfunc runAll() {}\n");
  await assert.rejects(applyChange(change.id), /no longer applies: lines it changes in svc\/ were also changed/);
  assert.match(readFileSync(join(CLI, "cmd", "logon.go"), "utf8"), /callSvcRun\(\) \}/, "cli was left as it was");
  await discardChange(change.id);
  write(join(SVC, "src", "server.go"), "package main\n\nfunc run() {}\n");
});

/* ----------------------------------------------------------------------- git */

test("git_status reports on each repository and says to name one", async () => {
  const text = await tool("git_status");
  assert.match(text, /^This workspace holds 2 git repositories side by side: cli, svc\./);
  assert.match(text, /## cli\nRepository: .*\/cli \(one of the workspace's repositories\)\nBranch: main/);
  assert.match(text, /## svc\n[\s\S]*modified +src\/server\.go/);
  assert.match(await tool("git_status", { repository: "svc" }), /^Repository: .*\/svc \(one of the workspace's repositories\)/);
});

test("the other git tools need the repository, and work in it alone", async () => {
  await assert.rejects(runGitTool("git_commit", { message: "x" }), /holds several repositories side by side \(cli, svc\).*pass repository/);
  await assert.rejects(runGitTool("git_status", { repository: "nope" }), /nope isn't one of this workspace's repositories: cli, svc/);
  await assert.rejects(runGitTool("git_status", { repository: "svc/docs" }), /docs isn't a submodule of svc\. It has none\./);
  assert.match(await tool("git_branch", { name: "feature/run", repository: "cli" }), /Created feature\/run/);
  assert.match(await tool("git_commit", { message: "Call run", repository: "cli/" }), /Committed on feature\/run: [0-9a-f]+ Call run/);
  assert.equal(sh(CLI, "log", "-1", "--format=%s"), "Call run");
  assert.equal(sh(SVC, "log", "-1", "--format=%s"), "init", "svc's edits stay uncommitted");
  assert.equal(sh(SVC, "branch", "--show-current"), "main");
});

/* ------------------------------------------------------------------ the lead */

test("the lead's brief says the folder holds several repositories, and only then", () => {
  assert.match(leadBrief(WS), /holds 2 git repositories side by side, meant to work together: cli, svc\. Paths start with a repository's folder \(cli\/\.\.\.\)/);
  assert.doesNotMatch(leadBrief(SVC), /side by side/);
});
