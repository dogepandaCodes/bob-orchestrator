// Run with `pnpm test`. Covers the team lead's git tools (mcp/gitops.mjs) and the user's say on a
// push or pull request (mcp/approvals.mjs), against real repositories in a temporary folder: a bare
// one stands in for GitHub. The user's own git configuration is kept out.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "gitops-")));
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
const BARE = join(TMP, "remote.git");
const WORK = join(TMP, "work");
const OTHER = join(TMP, "other");
sh(TMP, "init", "--bare", "-b", "main", BARE);
sh(TMP, "clone", BARE, join(TMP, "seed"));
writeFileSync(join(TMP, "seed", "app.txt"), "one\ntwo\nthree\n");
sh(join(TMP, "seed"), "add", ".");
sh(join(TMP, "seed"), "commit", "-m", "First");
sh(join(TMP, "seed"), "push", "-u", "origin", "main");
sh(TMP, "clone", BARE, WORK);
sh(TMP, "clone", BARE, OTHER);
process.env.ORCHESTRATOR_REPO = WORK;

const { runGitTool, parseRemoteUrl, pullRequestLink, safeUrl } = await import("../mcp/gitops.mjs");
const { setClient, listApprovals, decide } = await import("../mcp/approvals.mjs");
const { listTools } = await import("../mcp/repo.mjs");

const tool = (name, args = {}, signal) => runGitTool(name, args, signal).then((r) => r.text);
const fails = (name, args, pattern) => assert.rejects(runGitTool(name, args), pattern);
const remoteLog = (ref) => sh(BARE, "log", "--format=%s", ref);

test("the git tools are offered in a git repository", () => {
  const names = listTools().map((t) => t.name);
  for (const t of ["git_status", "git_commit", "git_branch", "git_pull", "git_push", "create_pull_request"]) assert.ok(names.includes(t), t);
});

test("status names the branch, its upstream, the default branch and what is uncommitted", async () => {
  let text = await tool("git_status");
  assert.match(text, /Branch: main → origin\/main, up to date/);
  assert.match(text, /Default branch: main/);
  assert.match(text, /Uncommitted in the project folder: nothing/);
  assert.match(text, /First \(Test, /);
  writeFileSync(join(WORK, "app.txt"), "one\nTWO\nthree\n");
  writeFileSync(join(WORK, "new.txt"), "hello\n");
  text = await tool("git_status", { diff: true });
  assert.match(text, /modified +app\.txt +\(\+1 −1\)/);
  assert.match(text, /new +new\.txt/);
  assert.match(text, /-two\n\+TWO/);
  assert.match(text, /New files, not in the diff: new\.txt/);
});

test("a commit takes every change in the folder, new files included, with the message as given", async () => {
  const text = await tool("git_commit", { message: "Shout the second line\n\nAnd add a greeting." });
  assert.match(text, /Committed on main: [0-9a-f]+ Shout the second line/);
  assert.equal(sh(WORK, "log", "-1", "--format=%B").trim(), "Shout the second line\n\nAnd add a greeting.");
  assert.equal(sh(WORK, "status", "--porcelain"), "");
  assert.match(await tool("git_commit", { message: "again" }), /Nothing to commit/);
  assert.match(await tool("git_status"), /main → origin\/main, 1 ahead/);
});

test("credential-looking files are left out of a commit unless named", async () => {
  writeFileSync(join(WORK, ".env.local"), "TOKEN=x\n");
  writeFileSync(join(WORK, "server.pem"), "key\n");
  writeFileSync(join(WORK, "notes.txt"), "notes\n");
  const text = await tool("git_commit", { message: "Notes" });
  assert.match(text, /Left out, as they look like credentials: \.env\.local, server\.pem/);
  assert.equal(sh(WORK, "show", "--name-only", "--format=", "HEAD"), "notes.txt");
  assert.match(await tool("git_commit", { message: "Only secrets" }), /Nothing to commit in the project folder\.\nLeft out/);
  assert.match(await tool("git_commit", { message: "The pem, on purpose", files: ["server.pem"] }), /server\.pem/);
  assert.equal(sh(WORK, "show", "--name-only", "--format=", "HEAD"), "server.pem");
  rmSync(join(WORK, ".env.local"));
});

test("a push to the default branch needs the user to have named it, and never forces", async () => {
  await fails("git_push", {}, /straight to main.*to_default_branch: true/s);
  assert.match(await tool("git_push", { to_default_branch: true }), /Pushed 3 commit\(s\) from main to origin\/main/);
  assert.deepEqual(remoteLog("main").split("\n").slice(0, 3), ["The pem, on purpose", "Notes", "Shout the second line"]);
  assert.match(await tool("git_push", { to_default_branch: true }), /Nothing to push/);
});

test("a new branch carries uncommitted work, and its first push sets the upstream", async () => {
  writeFileSync(join(WORK, "feature.txt"), "feature\n");
  assert.match(await tool("git_branch", { name: "feat/greeting" }), /Created feat\/greeting from main.*came along/);
  await tool("git_commit", { message: "Add the feature" });
  assert.match(await tool("git_push"), /Pushed 1 commit\(s\) from feat\/greeting to origin\/feat\/greeting/);
  assert.equal(sh(WORK, "rev-parse", "--abbrev-ref", "@{u}"), "origin/feat/greeting");
  await fails("git_branch", { name: "bad name..x" }, /isn't a branch name/);
  await fails("git_branch", { name: "-x" }, /isn't a branch name/);
});

test("pull fast-forwards, says so when both sides moved, and backs a conflicting rebase out", async () => {
  await tool("git_branch", { name: "main" });
  sh(OTHER, "pull", "-q");
  writeFileSync(join(OTHER, "other.txt"), "from the other clone\n");
  sh(OTHER, "add", ".");
  sh(OTHER, "commit", "-q", "-m", "From elsewhere");
  sh(OTHER, "push", "-q");
  assert.match(await tool("git_pull"), /Pulled 1 commit\(s\) from origin\/main into main \(ff-only\)/);
  assert.match(await tool("git_pull"), /already up to date/);

  // Both sides change the same line: a fast-forward is refused, a rebase conflicts and is undone.
  writeFileSync(join(OTHER, "app.txt"), "one\nTheirs\nthree\n");
  sh(OTHER, "commit", "-q", "-am", "Theirs");
  sh(OTHER, "push", "-q");
  writeFileSync(join(WORK, "app.txt"), "one\nOurs\nthree\n");
  await tool("git_commit", { message: "Ours" });
  const before = sh(WORK, "rev-parse", "HEAD");
  await fails("git_pull", {}, /both moved \(1 commits here, 1 there\).*nothing changed/s);
  await fails("git_pull", { strategy: "rebase" }, /conflicts in app\.txt, so it was backed out/);
  assert.equal(sh(WORK, "rev-parse", "HEAD"), before);
  assert.ok(!existsSync(join(WORK, ".git", "rebase-merge")) && !existsSync(join(WORK, ".git", "rebase-apply")));
  sh(WORK, "reset", "-q", "--hard", "origin/main");
});

test("a pull request needs a branch of its own, and without the GitHub CLI the branch is still pushed", async () => {
  await fails("create_pull_request", { title: "T", body: "B" }, /Create a branch for the work with git_branch first/);
  await tool("git_branch", { name: "feat/pr" });
  await fails("create_pull_request", { title: "T", body: "B" }, /no commits that main lacks/);
  writeFileSync(join(WORK, "pr.txt"), "pr\n");
  await tool("git_commit", { message: "For the PR" });
  const text = await tool("create_pull_request", { title: "Add pr.txt", body: "Why and how." });
  assert.match(text, /Pushed feat\/pr to origin\/feat\/pr\. Orchestrator can't open pull requests on origin/);
  assert.equal(remoteLog("feat/pr").split("\n")[0], "For the PR");
});

test("in the app, a push waits for the user: Don't allow sends nothing, Allow pushes, and Stop withdraws the request", async () => {
  setClient("orchestrator-web");
  try {
    writeFileSync(join(WORK, "asked.txt"), "asked\n");
    await tool("git_commit", { message: "Asked for" });
    const answerWith = async (allow) => {
      for (let i = 0; i < 100 && listApprovals().length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      const [req] = listApprovals();
      assert.equal(req.action, "push");
      assert.match(req.summary, /1 commit\(s\) from feat\/pr to origin\/feat\/pr/);
      assert.deepEqual(req.items.list.map((l) => l.replace(/^\S+ /, "")), ["Asked for"]);
      assert.equal(req.pid, undefined, "the page isn't told the process id");
      assert.ok(decide(req.id, allow));
    };
    let [text] = await Promise.all([tool("git_push"), answerWith(false)]);
    assert.match(text, /Not pushed: The user didn't allow it/);
    assert.equal(remoteLog("feat/pr").split("\n")[0], "For the PR");
    [text] = await Promise.all([tool("git_push"), answerWith(true)]);
    assert.match(text, /Pushed 1 commit\(s\)/);
    assert.equal(remoteLog("feat/pr").split("\n")[0], "Asked for");

    writeFileSync(join(WORK, "stopped.txt"), "x\n");
    await tool("git_commit", { message: "Stopped" });
    const ctl = new AbortController();
    const pushing = runGitTool("git_push", {}, ctl.signal);
    for (let i = 0; i < 100 && listApprovals().length === 0; i++) await new Promise((r) => setTimeout(r, 50));
    ctl.abort();
    await assert.rejects(pushing, { name: "AbortError" });
    assert.deepEqual(listApprovals(), []);
    assert.equal(decide("0123456789abcdef", true), false);
  } finally {
    setClient(null);
  }
});

test("remote URLs are read for their host and repository, and shown without credentials", () => {
  assert.deepEqual(parseRemoteUrl("git@github.com:dogepandaCodes/bob-orchestrator.git"), { host: "github.com", path: "dogepandaCodes/bob-orchestrator", owner: "dogepandaCodes", name: "bob-orchestrator" });
  assert.deepEqual(parseRemoteUrl("https://github.ibm.com/team/sub/app"), { host: "github.ibm.com", path: "team/sub/app", owner: "team/sub", name: "app" });
  assert.equal(parseRemoteUrl("ssh://git@gitlab.example.com:2222/g/p.git").host, "gitlab.example.com");
  assert.equal(parseRemoteUrl("/srv/git/remote.git"), null);
  assert.equal(safeUrl("https://user:ghp_secret@github.com/o/r.git"), "https://github.com/o/r.git");
  const gh = pullRequestLink(parseRemoteUrl("git@github.com:o/r.git"), { base: "main", head: "feat/x", title: "Fix it", body: "Because" });
  assert.equal(gh, "https://github.com/o/r/compare/main...feat%2Fx?expand=1&title=Fix%20it&body=Because");
  assert.match(pullRequestLink(parseRemoteUrl("https://gitlab.com/g/p"), { base: "main", head: "b", title: "T", body: "" }), /^https:\/\/gitlab\.com\/g\/p\/-\/merge_requests\/new\?merge_request%5Bsource_branch%5D=b/);
  assert.equal(pullRequestLink(parseRemoteUrl("https://example.org/o/r"), { base: "main", head: "b", title: "T", body: "" }), null);
});

test("the bridge lists waiting requests for the page and takes the answer", async () => {
  const { createApi } = await import("../mcp/web/api.mjs");
  const { createServer, request } = await import("node:http");
  const dir = join(process.env.ORCHESTRATOR_HOME, "approvals");
  mkdirSync(dir, { recursive: true });
  const id = "00112233445566ff";
  writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, action: "push", title: "Push?", summary: "s", pid: process.pid, created: Date.now(), expires: Date.now() + 60_000 }));
  writeFileSync(join(dir, "0000000000000000.json"), JSON.stringify({ id: "0000000000000000", pid: 999999, created: 0, expires: Date.now() + 60_000 }));
  const api = createApi({ cwd: TMP, remote: false, serverScript: join(TMP, "never.mjs") });
  const server = createServer((req, res) => api.handle(req, res) || res.end());
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const send = (method, path, body) =>
    new Promise((done, fail) => {
      const payload = body && JSON.stringify(body);
      const req = request({ host: "127.0.0.1", port, method, path, headers: { host: `localhost:${port}`, ...(payload ? { "content-type": "application/json" } : {}) } }, (res) => {
        let t = "";
        res.on("data", (c) => (t += c));
        res.on("end", () => done({ status: res.statusCode, body: JSON.parse(t) }));
      });
      req.on("error", fail);
      req.end(payload);
    });
  try {
    const listed = await send("GET", "/bob-api/approvals");
    assert.deepEqual(listed.body.approvals.map((a) => a.id), [id], "a request whose asker has gone is cleared");
    assert.equal((await send("POST", "/bob-api/approvals/decide", { id, allow: true })).status, 200);
    assert.equal(JSON.parse(readFileSync(join(dir, `${id}.decision`), "utf8")).allow, true);
    assert.equal((await send("POST", "/bob-api/approvals/decide", { id: "ffffffffffffffff", allow: true })).status, 404);
  } finally {
    server.close();
  }
});
