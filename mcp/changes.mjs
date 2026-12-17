import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { recordAppliedChange } from "./knowledge.mjs";
import { repoTop, workspaceRepos } from "./multirepo.mjs";

/**
 * Where the Implementer works: a git worktree per change, cut from the user's
 * working state, never from their files themselves. A change reaches the
 * user's checkout only through applyChange: from the app's Apply button, or by
 * the orchestrator's apply_change once the reviewer approved exactly the
 * version being applied (mcp/repo.mjs).
 *
 *   ~/.orchestrator/changes/<id>.json    what the change is and where it stands
 *   ~/.orchestrator/worktrees/<id>/      the Implementer's copy
 *
 * A submodule the user has checked out, such as a shared docs repository
 * (sc-dev-docs) that holds the knowledge graph, gets a worktree of its own
 * inside the copy, cut from the user's checkout of it: a new worktree's
 * submodules are otherwise empty folders. Its edits are committed, diffed and
 * applied in that repository, with paths shown from the outer repository's
 * root, and land in the user's checkout of the submodule.
 *
 * In a multi-repo workspace (multirepo.mjs: a folder of git checkouts side by
 * side), ~/.orchestrator/worktrees/<id>/ is a plain folder holding a worktree
 * of each repository under its folder name, each with its submodules as above,
 * so the Implementer sees the layout the user has. Every repository's part of
 * the change is committed, diffed and applied in that repository, with paths
 * shown from the workspace (lsfcli/main.go). Files left outside the
 * repositories' folders are no part of the change (strayFiles says which).
 *
 * State is on disk, not in memory, so every copy of this server — Claude
 * Code's and the web app's — sees the same changes.
 */
const HOME = process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator");
const CHANGES = join(HOME, "changes");
const WORKTREES = join(HOME, "worktrees");
const ID = /^c[a-z0-9]{6,24}$/;

// Hooks are shared by every worktree of a repository, so a post-checkout or
// post-commit hook would run on our behalf with nobody having asked for it.
const GIT = ["-c", "core.hooksPath=/dev/null"];

function git(args, cwd, input, env) {
  return new Promise((done, fail) => {
    const opts = { cwd, maxBuffer: 64 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) };
    const child = execFile("git", [...GIT, ...args], opts, (err, stdout, stderr) => {
      if (err) fail(new Error(String(stderr || err.message).trim().split("\n").slice(-3).join(" ")));
      else done(String(stdout));
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

// Where a folder's git repositories are: the one it is in, or, in a multi-repo workspace, its subfolders'.
export { repoTop };

/* ------------------------------------------------------------------- record */

function save(change) {
  mkdirSync(CHANGES, { recursive: true });
  const file = join(CHANGES, `${change.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(change, null, 2)}\n`);
  renameSync(tmp, file);
  return change;
}

export function loadChange(id) {
  if (!ID.test(String(id ?? ""))) throw Object.assign(new Error(`No such change: ${id}`), { code: -32602 });
  try {
    return JSON.parse(readFileSync(join(CHANGES, `${id}.json`), "utf8"));
  } catch {
    throw Object.assign(new Error(`No such change: ${id}`), { code: -32602 });
  }
}

export function openChange(id) {
  const change = loadChange(id);
  if (change.status !== "open") throw new Error(`Change ${id} was already ${change.status}.`);
  return change;
}

export const updateChange = (change, patch) => save({ ...change, ...patch, updated: new Date().toISOString() });

/** Every change in every repo, newest first. */
export function listAllChanges() {
  let files = [];
  try {
    files = readdirSync(CHANGES).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return files
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(CHANGES, f), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

/** The folder a workspace's changes are kept under: its repository's top level, or a multi-repo workspace itself. */
function changeRoot(dir) {
  const top = repoTop(dir);
  if (top) return top;
  try {
    return workspaceRepos(dir) ? realpathSync(dir) : null;
  } catch {
    return null;
  }
}

/** The changes in one repo, or one multi-repo workspace, newest first. */
export function listChanges(repo) {
  const root = changeRoot(repo);
  return root ? listAllChanges().filter((c) => c.repo === root) : [];
}

/* ---------------------------------------------------------------- lifecycle */

/**
 * A symlink in the checkout that points outside it would let an edit "inside
 * the workspace" land anywhere the link leads. Bob checks paths, not where
 * they resolve, so refuse such a checkout up front.
 */
async function escapingLinks(worktree) {
  const out = await git(["ls-files", "-s"], worktree);
  const root = realpathSync(worktree);
  const escaping = [];
  for (const line of out.split("\n")) {
    if (!line.startsWith("120000")) continue;
    const file = line.split("\t")[1];
    const target = readlinkSync(join(worktree, file));
    const where = resolve(dirname(join(root, file)), target);
    const rel = relative(root, where);
    if (isAbsolute(target) || rel.startsWith("..") || isAbsolute(rel)) escaping.push(file);
  }
  return escaping;
}

/**
 * The working state at `top` as a commit, without touching the checkout or
 * the user's index: HEAD's tree, plus staged and unstaged edits, plus untracked
 * files git doesn't ignore — new files the user hasn't committed are often
 * exactly the ones a change is about. Built in an index file of its own. HEAD
 * itself when nothing differs; a parentless commit in a repo with no commits.
 */
async function workingState(top) {
  const index = join(tmpdir(), `orchestrator-index-${process.pid}-${Date.now().toString(36)}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    let head = null;
    try {
      head = (await git(["rev-parse", "--verify", "HEAD"], top)).trim();
    } catch {
      // no commits yet
    }
    if (head) await git(["read-tree", head], top, undefined, env);
    await git(["add", "-A"], top, undefined, env);
    const tree = (await git(["write-tree"], top, undefined, env)).trim();
    if (head && tree === (await git(["rev-parse", `${head}^{tree}`], top)).trim()) return head;
    const commit = ["-c", "user.name=Orchestrator", "-c", "user.email=orchestrator@localhost", "commit-tree", tree, ...(head ? ["-p", head] : []), "-m", "Working state for an orchestrator change"];
    return (await git(commit, top)).trim();
  } finally {
    rmSync(index, { force: true });
  }
}

/** The paths of the submodules checked out at `top` (not nested ones): the user's own checkouts. */
async function checkedOutSubmodules(top) {
  let out = "";
  try {
    out = await git(["submodule", "status"], top);
  } catch {
    return [];
  }
  return out
    .split("\n")
    .map((l) => /^[ +U]([0-9a-f]{7,}) (.+?)(?: \(.*\))?$/.exec(l)?.[2])
    .filter((p) => p && !isAbsolute(p) && !p.split("/").includes("..") && existsSync(join(top, p, ".git")));
}

/**
 * Where a change's edits are, one entry per repository: the outer one, then
 * each submodule worktree. `prefix` is the submodule's path, which its paths
 * are shown under; the outer repository's diff leaves submodule paths out.
 */
const repoParts = (r, prefix, repo) => [
  { kind: prefix ? "repo" : "top", prefix, worktree: r.worktree, repo, base: r.base, skip: (r.subs ?? []).map((s) => `:(exclude,top)${s.path}`) },
  ...(r.subs ?? []).map((s) => ({ kind: "submodule", prefix: `${prefix}${s.path}/`, worktree: s.worktree, repo: join(repo, s.path), base: s.base, skip: [] })),
];
// In a multi-repo workspace, each repository and its submodules, under the repository's folder name.
const parts = (change) =>
  change.repos ? change.repos.flatMap((r) => repoParts(r, `${r.path}/`, join(change.repo, r.path))) : repoParts(change, "", change.repo);

/** The submodules of a change's repositories, by their paths in the change: what applies to them lands in separate repositories. */
export const changeSubmodules = (change) =>
  change.repos ? change.repos.flatMap((r) => (r.subs ?? []).map((s) => `${r.path}/${s.path}`)) : (change.subs ?? []).map((s) => s.path);

/**
 * What the Implementer left in a multi-repo change's folder outside its
 * repositories' folders: no repository holds it, so it is no part of the
 * change. Names at the top of the folder; none for a one-repository change.
 */
export function strayFiles(change) {
  if (!change.repos) return [];
  let names = [];
  try {
    names = readdirSync(change.worktree);
  } catch {
    return [];
  }
  const repos = new Set(change.repos.map((r) => r.path));
  return names.filter((n) => !repos.has(n)).sort();
}

/**
 * Cuts a worktree from the working state at `repo`, untracked files included
 * (see workingState). `origin` is the conversation that asked for it,
 * { kind: "chat" | "dev", id }, or null when the caller didn't say.
 */
const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * A worktree of the repository at `top` at `worktree`, on `branch`, cut from
 * its working state, and one of each submodule checked out in it. → { base, subs }
 */
async function cutRepo(top, worktree, branch, id) {
  const base = await workingState(top);
  await git(["worktree", "add", "-q", "-b", branch, worktree, base], top);
  const subs = [];
  for (const path of await checkedOutSubmodules(top)) {
    const wt = join(worktree, path);
    try {
      const subBase = await workingState(join(top, path));
      await git(["worktree", "add", "-q", "--detach", wt, subBase], join(top, path));
      subs.push({ path, worktree: wt, base: subBase });
    } catch (e) {
      process.stderr.write(`[orchestrator] submodule ${path} left empty in change ${id}: ${e.message}\n`);
    }
  }
  return { base, subs };
}

/** Symlinks in any of a change's worktrees that point outside it: none, or the change is removed and refused. */
async function refuseEscapingLinks(change) {
  const links = (await Promise.all(parts(change).map((p) => escapingLinks(p.worktree)))).flat();
  if (!links.length) return;
  await removeWorktree(change);
  const what = change.repos ? "A repository in the workspace has" : "The repository has";
  throw new Error(`${what} symlinks that point outside it (${links.slice(0, 3).join(", ")}), so edits could escape the copy. Not running the Implementer here.`);
}

const record = (fields) => {
  const now = new Date().toISOString();
  return save({ ...fields, status: "open", created: now, updated: now, rounds: [], reviews: [] });
};

export async function createChange(repo, task, origin = null) {
  const top = repoTop(repo);
  if (!top) {
    const repos = workspaceRepos(repo);
    if (repos) return createMultiChange(realpathSync(repo), repos, task, origin);
    throw new Error(`${repo} is not a git repository, nor a folder of them, and the Implementer needs one to work in a copy of it.`);
  }
  const id = newId();
  const branch = `orchestrator/${id}`;
  const worktree = join(WORKTREES, id);
  mkdirSync(WORKTREES, { recursive: true });
  const { base, subs } = await cutRepo(top, worktree, branch, id);
  await refuseEscapingLinks({ repo: top, worktree, branch, base, subs });
  return record({
    id,
    repo: top,
    // Where the Implementer works, matching where the server was pointed.
    workspace: join(worktree, relative(top, realpathSync(repo))),
    worktree,
    branch,
    base,
    subs,
    task,
    origin,
  });
}

/**
 * A change in a multi-repo workspace `ws` (real path): a folder with a worktree
 * of each of `repos` under its folder name, each on the branch orchestrator/<id>
 * in its own repository. `repo` is the workspace; `repos` holds each
 * repository's part as { path (its folder name), worktree, base, subs }.
 */
async function createMultiChange(ws, repos, task, origin) {
  const id = newId();
  const branch = `orchestrator/${id}`;
  const worktree = join(WORKTREES, id);
  mkdirSync(worktree, { recursive: true });
  const cut = [];
  for (const r of repos) {
    try {
      cut.push({ path: r.name, worktree: join(worktree, r.name), ...(await cutRepo(r.path, join(worktree, r.name), branch, id)) });
    } catch (e) {
      await removeWorktree({ repo: ws, worktree, branch, repos: cut }).catch(() => {});
      throw new Error(`Couldn't make a copy of ${r.name} for the Implementer: ${e.message}`);
    }
  }
  const fields = { id, repo: ws, workspace: worktree, worktree, branch, repos: cut, task, origin };
  await refuseEscapingLinks(fields);
  return record(fields);
}

/** Commits whatever the Implementer left, so each round is its own step on the branch. */
export async function commitRound(change, round) {
  let committed = false;
  for (const p of parts(change)) {
    await git(["add", "-A", "--", ".", ...p.skip], p.worktree);
    if (!(await git(["diff", "--cached", "--name-only"], p.worktree)).trim()) continue;
    await git(
      ["-c", "user.name=Orchestrator", "-c", "user.email=orchestrator@localhost", "commit", "-q", "--no-verify", "-m", `Implementer round ${round}`],
      p.worktree,
    );
    committed = true;
  }
  return committed;
}

/** The commit the change is at now: what a review saw, and what an apply must match. */
export const changeHead = async (change) => (await Promise.all(parts(change).map((p) => git(["rev-parse", "HEAD"], p.worktree)))).map((h) => h.trim()).join(",");

/** The whole change against the state it was cut from. */
export async function diffChange(change, paths = []) {
  // git run in a folder that is gone says only "spawn git ENOENT".
  if (!existsSync(change.worktree)) {
    throw new Error(
      `Change ${change.id}'s worktree is gone (${change.worktree}), so its diff can't be read: an apply may have been cut short after writing its files. ` +
        "Check whether its edits are already in the files; either way, discard it from the app's Changes.",
    );
  }
  // `paths`: only these files (show_change); none, the whole change.
  const all = parts(change);
  const owner = (path) => all.findLast((p) => !p.prefix || `${path.replace(/\/*$/, "")}/`.startsWith(p.prefix));
  const results = await Promise.all(
    all.map(async (p) => {
      const mine = paths.filter((f) => owner(f) === p).map((f) => f.slice(p.prefix.length) || ".");
      if (paths.length && !mine.length) return { patch: "", numstat: "" };
      const only = ["--", ...(mine.length ? mine : ["."]), ...p.skip];
      const prefixes = p.prefix ? [`--src-prefix=a/${p.prefix}`, `--dst-prefix=b/${p.prefix}`] : [];
      const [patch, numstat] = await Promise.all([
        git(["diff", "--binary", ...prefixes, p.base, "HEAD", ...only], p.worktree),
        git(["diff", "--numstat", p.base, "HEAD", ...only], p.worktree),
      ]);
      return { patch, numstat: numstat.replace(/^(\S+\t\S+\t)/gm, `$1${p.prefix}`) };
    }),
  );
  const patch = results.map((r) => r.patch).filter(Boolean).join("");
  const files = results
    .map((r) => r.numstat)
    .join("\n")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [add, del, ...name] = l.split("\t");
      return { file: name.join("\t"), insertions: Number(add) || 0, deletions: Number(del) || 0 };
    });
  return {
    patch,
    files,
    insertions: files.reduce((n, f) => n + f.insertions, 0),
    deletions: files.reduce((n, f) => n + f.deletions, 0),
  };
}

async function removeWorktree(change) {
  if (change.repos) {
    for (const r of change.repos) await removeRepoWorktree({ repo: join(change.repo, r.path), worktree: r.worktree, branch: change.branch, subs: r.subs });
    rmSync(change.worktree, { recursive: true, force: true });
    return;
  }
  await removeRepoWorktree(change);
}

/** One repository's worktree of a change, its submodules' and its branch. */
async function removeRepoWorktree(change) {
  // Submodule worktrees first: git won't remove a worktree with one inside.
  for (const s of change.subs ?? []) {
    const src = join(change.repo, s.path);
    try {
      await git(["worktree", "remove", "--force", s.worktree], src);
    } catch {
      rmSync(s.worktree, { recursive: true, force: true });
      await git(["worktree", "prune"], src).catch(() => {});
    }
  }
  try {
    await git(["worktree", "remove", "--force", change.worktree], change.repo);
  } catch {
    rmSync(change.worktree, { recursive: true, force: true });
    await git(["worktree", "prune"], change.repo).catch(() => {});
  }
  await git(["branch", "-D", change.branch], change.repo).catch(() => {});
}

/**
 * Applies the change to the user's checkout as uncommitted edits, for them to
 * read and commit themselves. Called from the app's Apply button, or by
 * apply_change after an approval — which checks the approval first.
 */
/** git, its output as bytes (file contents exactly as stored). A failure keeps git's exit code as `code`. */
function gitBytes(args, cwd) {
  return new Promise((done, fail) => {
    execFile("git", [...GIT, ...args], { cwd, encoding: "buffer", maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) fail(Object.assign(new Error(String(stderr || err.message).trim().split("\n").slice(-3).join(" ")), { code: err.code }));
      else done(stdout);
    });
  });
}

/** git merge-file on three versions of a file: the merge, or null when the same lines changed both ways. */
async function mergeFile(mine, base, theirs) {
  const dir = mkdtempSync(join(tmpdir(), "orchestrator-merge-"));
  try {
    const [m, b, t] = ["mine", "base", "theirs"].map((n) => join(dir, n));
    writeFileSync(m, mine);
    writeFileSync(b, base);
    writeFileSync(t, theirs);
    try {
      return await gitBytes(["merge-file", "-p", m, b, t], dir);
    } catch (e) {
      // merge-file exits with the number of conflicts; below 0 is an error.
      if (typeof e.code === "number" && e.code > 0) return null;
      throw e;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The change merged into the user's files one file at a time, against the
 * change's base, for when its patch no longer applies because lines near its
 * edits changed since it was made (the user's own edits, another change
 * applied first). All or nothing: a file whose same lines changed both ways,
 * added or deleted on one side and edited on the other, or binary and edited
 * both ways, and nothing is written. Unlike `git apply --3way` it leaves the
 * index alone, so unstaged edits in those files don't stop it. Content only:
 * a mode change is not carried. One repository of the change (see parts) →
 * { writes, merged: the paths that needed merging }, or null. Writes nothing:
 * writeMerge does, once every repository's part can go in.
 */
async function planMerge(part) {
  const change = part;
  const listing = await git(["diff", "--name-status", "--no-renames", "-z", change.base, "HEAD", "--", ".", ...part.skip], change.worktree);
  const fields = listing.split("\0").filter(Boolean);
  const blob = (rev, path) => gitBytes(["show", `${rev}:${path}`], change.worktree);
  const same = (a, b) => (a === null ? b === null : b !== null && a.equals(b));
  const writes = [];
  const merged = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [status, path] = [fields[i], fields[i + 1]];
    const target = join(change.repo, path);
    const mine = existsSync(target) ? readFileSync(target) : null;
    const base = status === "A" ? null : await blob(change.base, path);
    const theirs = status === "D" ? null : await blob("HEAD", path);
    if (same(mine, theirs)) continue; // already as the change has it
    if (same(mine, base)) {
      writes.push([target, theirs]); // not touched here since: the change's version
      continue;
    }
    if (mine === null || base === null || theirs === null) return null;
    if ([mine, base, theirs].some((b) => b.includes(0))) return null;
    const out = await mergeFile(mine, base, theirs);
    if (!out) return null;
    writes.push([target, out]);
    merged.push(part.prefix + path);
  }
  return { writes, merged };
}

function writeMerge({ writes }) {
  for (const [target, content] of writes) {
    if (content === null) rmSync(target, { force: true });
    else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
  }
}

export async function applyChange(id) {
  const change = openChange(id);
  const { patch, files } = await diffChange(change);
  if (!patch.trim()) throw new Error("The change is empty — there is nothing to apply.");
  // Each repository's part (the outer one, each submodule) is checked first,
  // so a part that can't go in stops the apply before anything is written.
  const steps = [];
  for (const p of parts(change)) {
    const own = await git(["diff", "--binary", p.base, "HEAD", "--", ".", ...p.skip], p.worktree);
    if (!own.trim()) continue;
    if (p.prefix && !existsSync(join(p.repo, ".git"))) {
      const gone = p.kind === "repo" ? "that repository isn't in the workspace anymore" : "that submodule isn't checked out in the repository anymore";
      throw new Error(`Its edits to ${p.prefix} can't be applied: ${gone}. Nothing was written.`);
    }
    try {
      await git(["apply", "--check", "--whitespace=nowarn", "-"], p.repo, own);
      steps.push({ patch: own, repo: p.repo });
    } catch (e) {
      // Merging file by file goes through unless the same lines changed.
      const plan = await planMerge(p).catch(() => null);
      if (!plan) {
        throw new Error(
          `It no longer applies: lines it changes${p.prefix ? ` in ${p.prefix}` : ""} were also changed since it was made (${e.message}). ` +
            "Nothing was written. It stays under Changes in the app to merge by hand, or the team can redo it on top of the current files.",
        );
      }
      steps.push({ plan });
    }
  }
  const merged = [];
  for (const step of steps) {
    if (step.plan) {
      writeMerge(step.plan);
      merged.push(...step.plan.merged);
    } else await git(["apply", "--whitespace=nowarn", "-"], step.repo, step.patch);
  }
  // Every knowledge-graph page the change touched waits, highlighted, for the user's review.
  let knowledgeUpdates = 0;
  try {
    knowledgeUpdates = recordAppliedChange(change, patch).length;
  } catch (e) {
    process.stderr.write(`[orchestrator] knowledge updates not recorded for ${change.id}: ${e.message}\n`);
  }
  // The change is in the user's files: say so before the cleanup, which an
  // interrupted process could leave half done (tidyChanges finishes it).
  // Edits in a submodule are uncommitted in the user's checkout of that repository, to commit there;
  // in a multi-repo workspace, each repository's in the user's checkout of it.
  const names = files.map((f) => f.file);
  const subPaths = changeSubmodules(change);
  const inSub = (f) => subPaths.some((p) => f.startsWith(`${p}/`));
  const inSubmodules = subPaths.map((path) => ({ path, files: names.filter((f) => f.startsWith(`${path}/`)) })).filter((s) => s.files.length);
  const inRepos = change.repos
    ? change.repos.map((r) => ({ path: r.path, files: names.filter((f) => f.startsWith(`${r.path}/`) && !inSub(f)) })).filter((r) => r.files.length)
    : undefined;
  const done = updateChange(change, { status: "applied", applied: names, merged, knowledgeUpdates, inSubmodules, ...(inRepos ? { inRepos } : {}) });
  await removeWorktree(change).catch((e) => process.stderr.write(`[orchestrator] worktree of ${change.id} left for later: ${e.message}\n`));
  return done;
}

/**
 * Removes what applied and discarded changes left behind: a worktree or an
 * orchestrator/<id> branch, from a process stopped mid-cleanup. Run once when
 * the server starts; quiet, and never throws.
 */
export async function tidyChanges() {
  const finished = new Map();
  for (const c of listAllChanges()) {
    if (c.status === "open" || !c.repo || !c.branch) continue;
    if (c.repos) {
      // A multi-repo change: a worktree folder or a branch left in any of its repositories.
      const branchLeft = async (r) => (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${c.branch}`], join(c.repo, r.path)).catch(() => "")).trim() !== "";
      const left = existsSync(c.worktree) || (await Promise.all(c.repos.map(branchLeft))).some(Boolean);
      if (left) await removeWorktree(c).catch(() => {});
      continue;
    }
    if (!finished.has(c.repo)) finished.set(c.repo, []);
    finished.get(c.repo).push(c);
  }
  for (const [repo, changes] of finished) {
    let branches;
    try {
      branches = new Set((await git(["branch", "--list", "orchestrator/*", "--format=%(refname:short)"], repo)).split("\n").filter(Boolean));
    } catch {
      continue; // the repo moved or is gone
    }
    for (const c of changes) {
      if (existsSync(c.worktree) || branches.has(c.branch)) await removeWorktree(c).catch(() => {});
    }
  }
}

export async function discardChange(id) {
  const change = openChange(id);
  await removeWorktree(change);
  return updateChange(change, { status: "discarded" });
}
