// Run with `pnpm test`. Covers a knowledge graph kept in a shared docs repository that product repos
// pull in as a git submodule (sc-dev-docs/lsf/<repo>/), against real repositories in a temporary
// folder: finding the repo's own component and the ones it uses (pac uses cuf), the user's pins,
// fetching an unfetched submodule, notes on an out-of-date one, a change whose page edits live in
// the submodule, and the git tools working in it (mcp/knowledge.mjs, mcp/changes.mjs, mcp/gitops.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "kg-submodule-")));
const saved = { ...process.env };
Object.assign(process.env, {
  ORCHESTRATOR_HOME: join(TMP, "home"),
  GIT_CONFIG_GLOBAL: join(TMP, "gitconfig"),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
});
writeFileSync(join(TMP, "gitconfig"), "[init]\n\tdefaultBranch = main\n[protocol \"file\"]\n\tallow = always\n");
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

// sc-dev-docs with two components, each with a plan mapping src/auth/ to its auth folder.
const DOCS = join(TMP, "org", "sc-dev-docs");
mkdirSync(DOCS, { recursive: true });
sh(DOCS, "init", "-q");
for (const c of ["cuf", "pac"]) {
  write(join(DOCS, "lsf", c, "overview.md"), `# ${c} Overview\nThe ${c} component.\n- [auth](auth/overview.md) -- Authentication\n`);
  write(join(DOCS, "lsf", c, "auth", "overview.md"), "# Auth Overview\n- [login](login.md) -- How login works\n");
  write(join(DOCS, "lsf", c, "auth", "login.md"), `<!-- title: ${c} login -->\n# Login\nl1\nl2\nl3\nl4\nl5\nl6\n`);
  write(
    join(DOCS, "lsf", c, "master_doc_plan.md"),
    "# Plan\n| Alias | Prefix |\n|---|---|\n| `{s}` | `src/` |\n\n| Chunk | Area | Source | Scope | Target | Status |\n|---|---|---|---|---|---|\n| CHUNK-01 | Auth | `{s}auth/*` | login | `auth` | COMPLETED |\n",
  );
}
write(join(DOCS, "AGENTS.md"), "# sc-dev-docs\n## Documentation Index\n- [CUF](lsf/cuf/overview.md)\n- [PAC](lsf/pac/overview.md)\n");
sh(DOCS, "add", "-A");
sh(DOCS, "commit", "-qm", "docs");

// The cuf product repo, with sc-dev-docs as a submodule the way the org sets it up.
const CUF = join(TMP, "org", "cuf");
mkdirSync(CUF);
sh(CUF, "init", "-q");
write(join(CUF, "src", "auth", "login.ts"), "x\n");
write(join(CUF, "AGENTS.md"), "Read sc-dev-docs/AGENTS.md before doing anything.\n");
sh(CUF, "submodule", "add", "-q", "-b", "main", "../sc-dev-docs", "sc-dev-docs");
sh(CUF, "add", "-A");
sh(CUF, "commit", "-qm", "init");

// The pac product repo: its docs link to cuf's, and it pulls in the cuf repo's code as a submodule.
write(join(DOCS, "lsf", "pac", "overview.md"), `${readFileSync(join(DOCS, "lsf", "pac", "overview.md"), "utf8")}- [CUF framework](../cuf/overview.md) -- What pac builds on\n`);
write(join(DOCS, "lsf", "rtm", "overview.md"), "# rtm Overview\nRTM.\n");
write(join(DOCS, "AGENTS.md"), `${readFileSync(join(DOCS, "AGENTS.md"), "utf8")}- [RTM](lsf/rtm/overview.md)\n`);
sh(DOCS, "add", "-A");
sh(DOCS, "commit", "-qm", "pac uses cuf; rtm");
const PAC = join(TMP, "org", "pac");
mkdirSync(PAC);
sh(PAC, "init", "-q");
write(join(PAC, "src", "auth", "login.ts"), "p\n");
write(join(PAC, "AGENTS.md"), "Read sc-dev-docs/AGENTS.md before doing anything.\n");
sh(PAC, "submodule", "add", "-q", "-b", "main", "../sc-dev-docs", "sc-dev-docs");
sh(PAC, "add", "-A");
sh(PAC, "commit", "-qm", "init");
process.env.ORCHESTRATOR_REPO = PAC;

const { graphRoots, knowledgeCoverage, knowledgeGraphs, knowledgeIndexText, ownGraphRoots, setKnowledgePin, usedGraphRoots } = await import("../mcp/knowledge.mjs");
const { applyChange, commitRound, createChange, diffChange, discardChange } = await import("../mcp/changes.mjs");
const { runGitTool } = await import("../mcp/gitops.mjs");
const rel = (dirs, top = CUF) => dirs.map((d) => d.slice(top.length + 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const roles = (repo) => knowledgeGraphs(repo).graphs.map((g) => `${g.title}:${g.role}`);

test("the repo's own component comes first and is the only one its code maps to", () => {
  assert.deepEqual(rel(graphRoots(CUF)), ["sc-dev-docs/lsf/cuf", "sc-dev-docs/lsf/pac"]);
  assert.deepEqual(rel(ownGraphRoots(CUF)), ["sc-dev-docs/lsf/cuf"]);
  const graphs = knowledgeGraphs(CUF);
  assert.deepEqual(graphs.graphs.map((g) => [g.title, Boolean(g.other)]), [["cuf", false], ["pac", true]]);
  assert.deepEqual(graphs.notes, []);
  const cov = knowledgeCoverage(CUF, ["src/auth/login.ts"]);
  assert.deepEqual(cov.stale, ["sc-dev-docs/lsf/cuf/auth"]);
  const index = knowledgeIndexText(CUF);
  assert.match(index, /sc-dev-docs\/lsf\/cuf\/auth\/login\.md/);
  assert.doesNotMatch(index, /lsf\/pac\/auth\/login\.md/);
  assert.match(index, /Other components[^\n]*\n- pac \(sc-dev-docs\/lsf\/pac\/overview\.md\)/);
});

test("a component only the Documentation Index links to is found through the AGENTS.md chain", () => {
  const sub = join(CUF, "sc-dev-docs");
  sh(sub, "fetch", "-q", "origin");
  assert.match(knowledgeGraphs(CUF).notes.map((n) => n.text).join(" "), /1 commit behind origin\/main.*git submodule update --remote sc-dev-docs/);
  // Keyed by the commit the docs are at, so a dismissal holds until the submodule moves.
  const head = sh(sub, "rev-parse", "--short=7", "HEAD");
  assert.deepEqual(knowledgeGraphs(CUF).notes.map((n) => n.key), [`behind:sc-dev-docs:${head}`]);
  sh(sub, "checkout", "-q", "origin/main");
  const graphs = knowledgeGraphs(CUF);
  assert.ok(graphs.graphs.some((g) => g.title === "rtm" && g.other));
  assert.match(graphs.notes.map((n) => n.text).join(" "), /not at the commit this repository pins/);
  sh(CUF, "submodule", "update", "-q", "sc-dev-docs");
});

test("a fresh clone fetches its docs submodule in the background, and says so", async () => {
  const fresh = join(TMP, "org", "cuf-fresh");
  sh(TMP, "clone", "-q", CUF, fresh);
  let graphs = knowledgeGraphs(fresh);
  assert.equal(graphs.graphs.length, 0);
  assert.match(graphs.notes[0].text, /Fetching the sc-dev-docs submodule/);
  assert.equal(graphs.notes[0].fetching, true);
  assert.match(knowledgeIndexText(fresh), /git submodule update --init sc-dev-docs/);
  for (let i = 0; i < 100 && !graphs.graphs.length; i++) {
    await sleep(100);
    graphs = knowledgeGraphs(fresh);
  }
  assert.deepEqual(roles(fresh).slice(0, 1), ["cuf:own"]);
  // Checked out at the commit cuf pins, older than the docs' main now.
  assert.doesNotMatch(graphs.notes.map((n) => n.text).join(" "), /Fetching|isn't checked out/);
  assert.match(graphs.notes.map((n) => n.text).join(" "), /behind origin\/main/);
});

test("a fetch that fails says why and what to run", async () => {
  const broken = join(TMP, "org", "cuf-broken");
  sh(TMP, "clone", "-q", CUF, broken);
  write(join(broken, ".gitmodules"), readFileSync(join(broken, ".gitmodules"), "utf8").replace(/url = .*/, "url = ../no-such-docs"));
  assert.match(knowledgeGraphs(broken).notes[0].text, /Fetching/);
  let notes = [];
  for (let i = 0; i < 100 && !/failed/.test(notes.join("")); i++) {
    await sleep(100);
    notes = knowledgeGraphs(broken).notes.map((n) => n.text);
  }
  assert.match(notes[0], /fetching it failed: .+tries again in a few minutes; or run `git submodule update --init sc-dev-docs`/);
});

test("pac gets two trees: its own graph and cuf, which its docs link to; the rest are other components", () => {
  assert.deepEqual(roles(PAC), ["pac:own", "cuf:used", "rtm:other"]);
  const pac = knowledgeGraphs(PAC).graphs[0];
  assert.ok(!JSON.stringify(pac).includes("lsf/cuf/auth"), "cuf isn't nested inside pac's tree");
  assert.equal(knowledgeGraphs(PAC).graphs[1].why, "linked from this repository's own docs");
  assert.deepEqual(rel(ownGraphRoots(PAC), PAC), ["sc-dev-docs/lsf/pac"]);
  assert.deepEqual(rel(usedGraphRoots(PAC), PAC), ["sc-dev-docs/lsf/cuf"]);
  // cuf's plan maps the cuf repo's paths, not pac's: pac's src/auth is pac's alone.
  assert.deepEqual(knowledgeCoverage(PAC, ["src/auth/login.ts"]).stale, ["sc-dev-docs/lsf/pac/auth"]);
  assert.match(knowledgeIndexText(PAC), /# cuf \(sc-dev-docs\/lsf\/cuf\/overview\.md\) -- a graph this repository uses/);
});

test("the user's pins add a graph, move one to other components, and clear", () => {
  setKnowledgePin(PAC, "sc-dev-docs/lsf/rtm", true);
  setKnowledgePin(PAC, "sc-dev-docs/lsf/cuf", false);
  assert.deepEqual(roles(PAC), ["pac:own", "rtm:used", "cuf:other"]);
  assert.equal(knowledgeGraphs(PAC).graphs[1].why, "pinned by you");
  setKnowledgePin(PAC, "sc-dev-docs/lsf/rtm", null);
  setKnowledgePin(PAC, "sc-dev-docs/lsf/cuf", null);
  assert.deepEqual(roles(PAC), ["pac:own", "cuf:used", "rtm:other"]);
  assert.throws(() => setKnowledgePin(PAC, "src", true), /isn't a knowledge graph root/);
});

test("a code submodule named like a component maps that component's plan to its folder", () => {
  sh(PAC, "submodule", "add", "-q", "../cuf", "cuf");
  sh(PAC, "commit", "-qm", "cuf code");
  const cuf = knowledgeGraphs(PAC).graphs.find((g) => g.title === "cuf");
  assert.equal(cuf.role, "used");
  assert.equal(knowledgeGraphs(PAC).sources.length, 1, "the code submodule isn't a docs source");
  assert.deepEqual(knowledgeCoverage(PAC, ["cuf/src/auth/login.ts", "src/auth/login.ts"]).stale.sort(), ["sc-dev-docs/lsf/cuf/auth", "sc-dev-docs/lsf/pac/auth"]);
});

test("the git tools commit, push and propose docs in the submodule, and the outer commit leaves its pointer out", async () => {
  const page = join(PAC, "sc-dev-docs", "lsf", "pac", "auth", "login.md");
  write(page, `${readFileSync(page, "utf8")}More about login.\n`);
  assert.match((await runGitTool("git_status")).text, /Submodules \(separate repositories; pass repository to work in one\): sc-dev-docs \(has changes or new commits\), cuf/);
  const docs = { repository: "sc-dev-docs" };
  assert.match((await runGitTool("git_status", docs)).text, /a submodule of the chosen repository[\s\S]*modified +lsf\/pac\/auth\/login\.md/);
  assert.match((await runGitTool("git_branch", { name: "docs/pac-login", ...docs })).text, /Created docs\/pac-login/);
  const commit = await runGitTool("git_commit", { message: "Describe more of pac login", ...docs });
  assert.match(commit.text, /Committed on docs\/pac-login/);
  assert.equal(commit.meta.repository, "sc-dev-docs");
  assert.equal(sh(join(PAC, "sc-dev-docs"), "log", "-1", "--format=%s"), "Describe more of pac login");

  write(join(PAC, "src", "auth", "login.ts"), "p2\n");
  const outer = await runGitTool("git_commit", { message: "Change pac login" });
  assert.match(outer.text, /Left out: the sc-dev-docs submodule pointer/);
  assert.deepEqual(sh(PAC, "show", "--name-only", "--format=", "HEAD").split("\n"), ["src/auth/login.ts"]);

  const pr = await runGitTool("create_pull_request", { title: "Describe more of pac login", body: "Docs.", ...docs });
  assert.match(pr.text, /Pushed docs\/pac-login to origin\/docs\/pac-login/);
  assert.equal(sh(DOCS, "log", "-1", "--format=%s", "docs/pac-login"), "Describe more of pac login");
  await assert.rejects(runGitTool("git_status", { repository: "nope" }), /nope isn't a submodule of .*Its submodules: sc-dev-docs, cuf/);
});

test("a change reads and edits pages in the submodule, and its edits land in the user's checkout of it", async () => {
  const page = "sc-dev-docs/lsf/cuf/auth/login.md";
  const c = await createChange(CUF, "edit login");
  assert.deepEqual(c.subs.map((s) => s.path), ["sc-dev-docs"]);
  assert.ok(existsSync(join(c.worktree, page)));
  write(join(c.worktree, page), readFileSync(join(c.worktree, page), "utf8").replace("l5", "CHANGE"));
  write(join(c.worktree, "src", "auth", "login.ts"), "y\n");
  assert.equal(await commitRound(c, 1), true);
  const diff = await diffChange(c);
  assert.deepEqual(diff.files.map((f) => f.file).sort(), [page, "src/auth/login.ts"]);
  assert.match(diff.patch, /diff --git a\/sc-dev-docs\/lsf\/cuf\/auth\/login\.md b\/sc-dev-docs\/lsf\/cuf\/auth\/login\.md/);
  assert.deepEqual((await diffChange(c, [page])).files.map((f) => f.file), [page]);
  assert.deepEqual(knowledgeCoverage(CUF, diff.files.map((f) => f.file)).stale, []);

  // The user edits a nearby line meanwhile: the page is merged, not refused.
  write(join(CUF, page), readFileSync(join(CUF, page), "utf8").replace("l3", "USER"));
  const done = await applyChange(c.id);
  assert.deepEqual(done.merged, [page]);
  assert.equal(done.knowledgeUpdates, 1);
  assert.deepEqual(done.inSubmodules, [{ path: "sc-dev-docs", files: [page] }]);
  assert.match(readFileSync(join(CUF, page), "utf8"), /USER\nl4\nCHANGE/);
  assert.equal(readFileSync(join(CUF, "src", "auth", "login.ts"), "utf8"), "y\n");
  assert.equal(sh(join(CUF, "sc-dev-docs"), "status", "--short"), "M lsf/cuf/auth/login.md");
  assert.equal(sh(join(CUF, "sc-dev-docs"), "worktree", "list").split("\n").length, 1);
});

test("a conflict in the submodule writes nothing anywhere, and discarding removes both worktrees", async () => {
  const page = "sc-dev-docs/lsf/pac/auth/login.md";
  const c = await createChange(CUF, "conflict");
  write(join(c.worktree, page), "THEIRS\n");
  write(join(c.worktree, "src", "auth", "login.ts"), "conflict\n");
  await commitRound(c, 1);
  write(join(CUF, page), "MINE\n");
  await assert.rejects(applyChange(c.id), /in sc-dev-docs\/ were also changed.*Nothing was written/);
  assert.equal(readFileSync(join(CUF, "src", "auth", "login.ts"), "utf8"), "y\n");
  await discardChange(c.id);
  assert.ok(!existsSync(c.worktree));
  assert.equal(sh(join(CUF, "sc-dev-docs"), "worktree", "list").split("\n").length, 1);
});
