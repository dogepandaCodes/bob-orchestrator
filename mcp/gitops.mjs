import { AsyncLocalStorage } from "node:async_hooks";
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { askUser } from "./approvals.mjs";
import { findRepo, repoTop, workspaceRepos } from "./multirepo.mjs";
import { isForbiddenPath } from "./redact.mjs";
import { repoRoot } from "./workspace.mjs";

/**
 * git for the team lead, in the repository the user chose: its state, and
 * when the user asks, a commit, a branch, a pull, a push or a pull request.
 * The team lead has no shell (mcp/term/clis.mjs), so these are the only git it
 * can run, and only these operations.
 *
 * What stays on this machine (commit, branch, pull) runs when called; the
 * playbook allows it only when the user asked. What leaves it (push, pull
 * request) also waits for the user to allow it in the app (approvals.mjs),
 * shown exactly what will go where. Nothing is ever force-pushed, and pushing
 * to the default branch needs the user to have named it.
 *
 * git runs with the user's own configuration and credentials, with no
 * terminal to ask on: a credential it would have to ask for fails at once
 * with git's reason, rather than waiting for ever. Work is scoped to the
 * chosen folder, which may be part of a larger repository.
 *
 * `repository` on any tool names one of the repository's submodules, such as
 * the shared docs repository (sc-dev-docs) holding its knowledge graph: the
 * tool then works in that repository instead, its own branch, commits,
 * remote and pull requests. A commit in the outer repository leaves a
 * submodule's pointer out unless it is named in `files`, so docs committed
 * on a branch of the docs repository don't get pinned by accident.
 *
 * In a multi-repo workspace (multirepo.mjs), a folder of git checkouts side by
 * side, `repository` names one of them by folder name (lsfcli), or a
 * submodule of one (lsfcli/sc-dev-docs), and every tool but git_status needs
 * it: each repository has its own branch, commits and pull requests.
 * git_status without it reports on each repository in turn.
 */

const GH = () => process.env.ORCHESTRATOR_GH || "gh";
const LIST_MAX = 30;
const DIFF_MAX = 40_000;
const NET_TIMEOUT = 3 * 60_000;

const env = () => ({
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  GIT_OPTIONAL_LOCKS: "0",
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  // ssh asking for a passphrase would wait on a terminal nobody sees.
  GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes",
  LC_ALL: "C",
  LANG: "C",
});

// A refusal comes back as the tool's result, for the model to read and act on (create a branch, pull first).
const refuse = (message) => new Error(message);

/** One run of `cmd`. → { code, stdout, stderr }; never rejects for a non-zero exit. */
function run(cmd, args, { cwd, input, timeout = 30_000, signal } = {}) {
  return new Promise((done, fail) => {
    const proc = spawn(cmd, args, { cwd, env: env(), stdio: ["pipe", "pipe", "pipe"], signal });
    let stdout = "";
    let stderr = "";
    proc.stdout.setEncoding("utf8").on("data", (d) => (stdout += d));
    proc.stderr.setEncoding("utf8").on("data", (d) => (stderr = (stderr + d).slice(-20_000)));
    const timer = setTimeout(() => proc.kill(), timeout);
    proc.on("error", (e) => {
      clearTimeout(timer);
      if (e.name === "AbortError") fail(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      else if (e.code === "ENOENT") done({ code: 127, stdout: "", stderr: `${cmd} isn't installed or isn't on the PATH.` });
      else fail(e);
    });
    proc.on("close", (code, sig) => {
      clearTimeout(timer);
      done({ code: code ?? (sig ? 128 : 1), stdout, stderr: sig === "SIGTERM" && code === null ? `${stderr}\n(stopped after ${timeout / 1000} s)` : stderr });
    });
    proc.stdin.on("error", () => {});
    proc.stdin.end(input);
  });
}

// The folder a tool call works in: the chosen one, or the repository named by `repository`,
// as { dir, kind: "submodule" | "repo" }; a "repo" is one of a multi-repo workspace's.
const scope = new AsyncLocalStorage();
const here = () => scope.getStore()?.dir ?? repoRoot();
// How `repository` names a submodule of the repository in scope: under that repository's folder in a multi-repo workspace.
const repoPrefix = () => (scope.getStore()?.kind === "repo" ? `${scope.getStore().name}/` : "");

const git = (args, opts = {}) => run("git", ["-c", "core.quotepath=off", "-c", "color.ui=false", ...args], { cwd: here(), ...opts });

/** The repository's submodules from .gitmodules, as paths relative to its top level. */
function submodulePaths(top) {
  let text = "";
  try {
    text = readFileSync(join(top, ".gitmodules"), "utf8");
  } catch {
    return [];
  }
  return [...text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]).filter((p) => !isAbsolute(p) && !p.split("/").includes(".."));
}

const clean = (name) => String(name).trim().replace(/^\.\/+/, "").replace(/\/+$/, "");

/** A checked-out submodule `want` (its path) of the repository at `top`. */
function submoduleIn(top, want, label = top) {
  const paths = submodulePaths(top);
  if (!paths.includes(want)) {
    throw refuse(`${want} isn't a submodule of ${label}.${paths.length ? ` Its submodules: ${paths.join(", ")}.` : " It has none."}`);
  }
  const abs = resolve(top, want);
  if (!existsSync(join(abs, ".git"))) throw refuse(`The ${want} submodule isn't checked out. It is fetched with git submodule update --init ${want}.`);
  return abs;
}

/**
 * The folder `repository` names → { dir, kind }: a checked-out submodule of the
 * chosen repository; in a multi-repo workspace, one of its repositories by
 * folder name, or a submodule of one as <repository>/<submodule path>.
 */
function namedFolder(name) {
  const want = clean(name);
  const top = repoTop(repoRoot());
  if (top) return { dir: submoduleIn(top, want), kind: "submodule" };
  const repos = workspaceRepos(repoRoot());
  if (!repos) throw refuse(`${repoRoot()} isn't in a git repository.`);
  const [first, ...rest] = want.split("/");
  const repo = findRepo(repos, first);
  if (!repo) throw refuse(`${want} isn't one of this workspace's repositories: ${repos.map((r) => r.name).join(", ")}.`);
  if (!rest.length) return { dir: repo.path, kind: "repo", name: repo.name };
  return { dir: submoduleIn(repo.path, rest.join("/"), repo.name), kind: "submodule" };
}

/** git's output, or an error with git's own reason. */
async function gitOk(args, opts) {
  const r = await git(args, opts);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed (exit ${r.code})`);
  return r.stdout;
}

/** A remote's URL without a password or token in it. */
export const safeUrl = (url) => String(url ?? "").replace(/\/\/[^/@\s]+@/, "//");

/**
 * Where a remote URL points: { host, path, owner, name } or null.
 * Takes https://host/owner/name(.git), ssh://user@host[:port]/owner/name, and user@host:owner/name.
 */
export function parseRemoteUrl(url) {
  const u = String(url ?? "").trim();
  let host;
  let path;
  let m = /^(?:https?|ssh|git):\/\/(?:[^/@]+@)?([^/:]+)(?::\d+)?\/(.+)$/.exec(u);
  if (m) [, host, path] = m;
  else if ((m = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(u))) [, host, path] = m;
  else return null;
  path = path.replace(/\.git$/, "").replace(/\/+$/, "");
  const parts = path.split("/");
  if (parts.length < 2) return null;
  return { host: host.toLowerCase(), path, owner: parts.slice(0, -1).join("/"), name: parts.at(-1) };
}

/** An ssh alias's real host name (`ssh -G`), for remotes written with a Host from ~/.ssh/config. */
async function realHost(host) {
  if (host.includes(".")) return host;
  const r = await run("ssh", ["-G", host], { timeout: 5_000 });
  const m = /^hostname\s+(\S+)/m.exec(r.stdout);
  return m ? m[1].toLowerCase() : host;
}

/** The page that opens a pull request with these fields filled in, where the host is one whose form is known. */
export function pullRequestLink(remote, { base, head, title, body }) {
  if (!remote) return null;
  const q = (s) => encodeURIComponent(s);
  const text = String(body ?? "").slice(0, 3_000);
  if (remote.host === "github.com" || /^github\./.test(remote.host)) {
    return `https://${remote.host}/${remote.path}/compare/${q(base)}...${q(head)}?expand=1&title=${q(title)}&body=${q(text)}`;
  }
  if (/gitlab/.test(remote.host)) {
    const mr = (k, v) => `merge_request%5B${k}%5D=${q(v)}`;
    return `https://${remote.host}/${remote.path}/-/merge_requests/new?${mr("source_branch", head)}&${mr("target_branch", base)}&${mr("title", title)}&${mr("description", text)}`;
  }
  return null;
}

/* ------------------------------------------------------------------ state */

/** Everything the tools decide on: branch, upstream, remotes, the default branch, the folder's changes. */
async function state(signal) {
  const cwd = here();
  const top = repoTop(cwd);
  if (!top) throw refuse(`${cwd} isn't in a git repository.`);
  const st = await gitOk(["status", "--porcelain=v2", "--branch", "--untracked-files=all", "--", "."], { signal });
  const s = { top, cwd, sub: relative(top, cwd) || null, branch: null, oid: null, upstream: null, ahead: 0, behind: 0, files: [] };
  for (const line of st.split("\n")) {
    if (line.startsWith("# branch.oid ")) s.oid = line.slice(13);
    else if (line.startsWith("# branch.head ")) s.branch = line.slice(14) === "(detached)" ? null : line.slice(14);
    else if (line.startsWith("# branch.upstream ")) s.upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) [s.ahead, s.behind] = [Number(m[1]), Number(m[2])];
    } else if (line.startsWith("1 ")) {
      const f = line.split(" ");
      s.files.push({ xy: f[1], path: f.slice(8).join(" ") });
    } else if (line.startsWith("2 ")) {
      const f = line.split(" ");
      s.files.push({ xy: f[1], path: f.slice(9).join(" ").split("\t")[0] });
    } else if (line.startsWith("u ")) {
      s.files.push({ xy: "UU", path: line.split(" ").slice(10).join(" ") });
    } else if (line.startsWith("? ")) {
      s.files.push({ xy: "??", path: line.slice(2) });
    }
  }
  const remotes = (await git(["remote", "-v"], { signal })).stdout;
  s.remotes = [];
  for (const line of remotes.split("\n")) {
    const m = /^(\S+)\t(\S+) \(push\)$/.exec(line);
    if (m) s.remotes.push({ name: m[1], url: m[2] });
  }
  // The remote a push goes to: the upstream's, else origin, else the only one.
  const upRemote = s.upstream ? s.upstream.split("/")[0] : null;
  s.remote = s.remotes.find((r) => r.name === upRemote) ?? s.remotes.find((r) => r.name === "origin") ?? (s.remotes.length === 1 ? s.remotes[0] : null);
  s.defaultBranch = null;
  if (s.remote) {
    const head = await git(["symbolic-ref", "--quiet", "--short", `refs/remotes/${s.remote.name}/HEAD`], { signal });
    if (head.code === 0) s.defaultBranch = head.stdout.trim().slice(s.remote.name.length + 1);
    else {
      for (const name of ["main", "master"]) {
        if ((await git(["rev-parse", "--verify", "--quiet", `refs/remotes/${s.remote.name}/${name}`], { signal })).code === 0) {
          s.defaultBranch = name;
          break;
        }
      }
    }
  }
  // A submodule's .git is a file pointing at its real git folder.
  s.gitDir = (await git(["rev-parse", "--absolute-git-dir"], { signal })).stdout.trim() || join(top, ".git");
  s.inProgress = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"].find((f) =>
    existsSync(join(s.gitDir, f)),
  ) ?? null;
  s.submodules = submodulePaths(top);
  return s;
}

const short = (oid) => (oid && oid !== "(initial)" ? oid.slice(0, 8) : "no commits yet");

function describeBranch(s) {
  if (!s.branch) return `detached HEAD at ${short(s.oid)}`;
  if (!s.upstream) return `${s.branch} (not pushed yet: no upstream)`;
  const parts = [s.ahead && `${s.ahead} ahead`, s.behind && `${s.behind} behind`].filter(Boolean);
  return `${s.branch} → ${s.upstream}${parts.length ? `, ${parts.join(", ")}` : ", up to date"}`;
}

/** Whether gh can open pull requests on this host. */
async function ghReady(host, signal) {
  const r = await run(GH(), ["auth", "status", "--hostname", host], { timeout: 15_000, signal });
  return r.code === 0;
}

/** The commits `range` holds, newest first, as "sha subject" lines (at most LIST_MAX) and their count. */
async function commitsIn(range, signal) {
  const count = Number((await git(["rev-list", "--count", range], { signal })).stdout.trim()) || 0;
  const list = (await git(["log", `--max-count=${LIST_MAX}`, "--format=%h %s", range], { signal })).stdout.trim();
  return { count, list: list ? list.split("\n") : [] };
}

/** What a push of the current branch would send. → { target, upstreamSet, commits } */
async function pushPlan(s, signal) {
  if (!s.branch) throw refuse("HEAD is detached: switch to a branch first (git_branch).");
  if (!s.remote) throw refuse("This repository has no remote to push to.");
  const upstreamBranch = s.upstream && s.upstream.startsWith(`${s.remote.name}/`) ? s.upstream.slice(s.remote.name.length + 1) : null;
  const target = upstreamBranch ?? s.branch;
  let base = s.upstream;
  if (!base && s.defaultBranch) base = `${s.remote.name}/${s.defaultBranch}`;
  const commits = base ? await commitsIn(`${base}..HEAD`, signal) : await commitsIn("HEAD", signal);
  return { target, upstreamSet: Boolean(upstreamBranch), commits };
}

async function push(s, plan, signal) {
  const args = plan.upstreamSet ? ["push", "--porcelain", s.remote.name, `HEAD:refs/heads/${plan.target}`] : ["push", "--porcelain", "-u", s.remote.name, "HEAD"];
  const r = await git(args, { timeout: NET_TIMEOUT, signal });
  const remoteLines = r.stderr
    .split("\n")
    .filter((l) => l.startsWith("remote:") && l.slice(7).trim())
    .map((l) => l.slice(7).trim());
  if (r.code !== 0) {
    const why = (r.stderr || r.stdout).trim();
    if (/\[rejected\]|non-fast-forward|fetch first/i.test(`${r.stdout}\n${r.stderr}`)) {
      throw new Error(`${s.remote.name}/${plan.target} has commits this branch doesn't. Pull first (git_pull), then push again.\n\n${why}`);
    }
    if (/Authentication failed|could not read Username|Permission denied|terminal prompts disabled/i.test(why)) {
      throw new Error(
        `git couldn't sign in to ${s.remote.name}. It runs without a terminal, so it needs credentials it can use unasked: an ssh key loaded in the ssh agent, or a credential helper (gh auth setup-git, or the macOS keychain).\n\n${why}`,
      );
    }
    throw new Error(why || `git push failed (exit ${r.code})`);
  }
  return remoteLines;
}

/* ------------------------------------------------------------------ tools */

const ONLY_WHEN_ASKED = "Only when the user asked for it in this conversation; never as a step of your own.";
const REPOSITORY = {
  type: "string",
  description:
    "Optional: a submodule's path, such as the shared docs repository holding the knowledge graph, to work in that repository instead. " +
    "In a workspace of several repositories side by side, which one: its folder name (lsfcli), or a submodule of it (lsfcli/sc-dev-docs); every tool but git_status needs it there.",
};

export const GIT_TOOLS = [
  {
    name: "git_status",
    title: "git status",
    description:
      "The repository's git state: the branch and how it stands against its upstream, the uncommitted files in the project folder, the remotes, the default branch, the latest commits, and whether pull requests can be opened directly. Read-only and instant. " +
      "Use it before committing, pushing or opening a pull request, and to answer the user's questions about the branch. Pass diff: true for the uncommitted diff itself. " +
      "Every git tool takes repository, a submodule's path, to work in that repository instead: knowledge-graph pages in a shared docs submodule are committed, pushed and proposed there, on a branch of the docs repository, with a pull request to it. " +
      "In a workspace that holds several repositories side by side, git_status without repository reports on each of them, and the other git tools need repository to say which one.",
    inputSchema: {
      type: "object",
      properties: { diff: { type: "boolean", description: "Optional: also the diff of the uncommitted changes against HEAD" }, repository: REPOSITORY },
      additionalProperties: false,
    },
  },
  {
    name: "git_commit",
    title: "Commit the user's changes",
    description:
      `Commits the uncommitted changes in the project folder (new files included), or only the files named, with the message given. ${ONLY_WHEN_ASKED} ` +
      "Write the message the way the repository's recent commits are written (git_status shows them): a short summary line, then a blank line and what changed and why when it helps. The user's own git identity and hooks apply. To commit onto a new branch, call git_branch first.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "The commit message" },
        files: { type: "array", items: { type: "string" }, description: "Optional: only these paths, relative to the project folder" },
        repository: REPOSITORY,
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
  {
    name: "git_branch",
    title: "Switch or create a branch",
    description:
      `Switches to a branch, creating it from the current commit when it doesn't exist here or on the remote. Uncommitted changes come along. ${ONLY_WHEN_ASKED} ` +
      "A pull request from the default branch needs one: name it after the work, such as fix/negative-amounts.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "The branch name" }, repository: REPOSITORY },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "git_pull",
    title: "Pull from the upstream",
    description:
      `Fetches the branch's upstream and brings its new commits in. ${ONLY_WHEN_ASKED} ` +
      'By default only a fast-forward: if the branch and its upstream have both moved, nothing changes and the result says so; ask the user whether to rebase or merge, and call again with strategy "rebase" or "merge". A conflict is backed out, leaving the branch as it was, and the conflicting files are named.',
    inputSchema: {
      type: "object",
      properties: { strategy: { type: "string", enum: ["ff-only", "rebase", "merge"], description: 'Optional: "ff-only" (default), "rebase" or "merge"' }, repository: REPOSITORY },
      additionalProperties: false,
    },
  },
  {
    name: "git_push",
    title: "Push the branch",
    description:
      `Pushes the current branch to its upstream, or to a new branch of the same name on the remote, never with force. ${ONLY_WHEN_ASKED} ` +
      "It waits until the user allows it in the Orchestrator app, which shows them the commits and where they go: tell the user that is what you are waiting for. " +
      "Pushing to the repository's default branch is refused unless to_default_branch is true, which you set only when the user named that branch.",
    inputSchema: {
      type: "object",
      properties: { to_default_branch: { type: "boolean", description: "Optional: the user asked to push to the default branch itself" }, repository: REPOSITORY },
      additionalProperties: false,
    },
  },
  {
    name: "create_pull_request",
    title: "Open a pull request",
    description:
      `Opens a pull request from the current branch into the default branch (or base), pushing the branch first when it has commits the remote lacks. ${ONLY_WHEN_ASKED} ` +
      "It waits until the user allows it in the Orchestrator app, which shows them the title, the description and the commits: tell the user that is what you are waiting for. " +
      "With the GitHub CLI signed in, the pull request is opened and its link returned; otherwise the branch is pushed and the result is a link that opens the form already filled in, for the user to submit. " +
      "From the default branch itself, create a branch first with git_branch. Write the title like a commit summary, and a description of what changed, why, and how it was checked.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "The pull request's title" },
        body: { type: "string", description: "Its description, in Markdown" },
        base: { type: "string", description: "Optional: the branch to merge into; default: the repository's default branch" },
        draft: { type: "boolean", description: "Optional: open it as a draft" },
        repository: REPOSITORY,
      },
      required: ["title", "body"],
      additionalProperties: false,
    },
  },
];

export const GIT_TOOL_NAMES = new Set(GIT_TOOLS.map((t) => t.name));

const META = { source: "git" };

async function gitStatus(args, signal) {
  const s = await state(signal);
  const kind = scope.getStore()?.kind;
  const inSub = kind === "submodule";
  const where = inSub ? " (a submodule of the chosen repository)" : kind === "repo" ? " (one of the workspace's repositories)" : s.sub ? ` (project folder ${s.sub})` : "";
  const lines = [`Repository: ${s.top}${where}`, `Branch: ${describeBranch(s)}`];
  if (s.inProgress) lines.push(`In progress: ${s.inProgress} (a merge, rebase or cherry-pick isn't finished; the user settles it)`);
  lines.push(`Default branch: ${s.defaultBranch ?? "unknown"}`);
  if (inSub && s.remote && s.defaultBranch) {
    const behind = Number((await git(["rev-list", "--count", `HEAD..${s.remote.name}/${s.defaultBranch}`], { signal })).stdout.trim()) || 0;
    if (behind) lines.push(`HEAD is ${behind} commit(s) behind ${s.remote.name}/${s.defaultBranch} as of the last fetch.`);
  }
  lines.push(s.remotes.length ? `Remotes: ${s.remotes.map((r) => `${r.name} ${safeUrl(r.url)}`).join("; ")}` : "Remotes: none");
  if (s.files.length) {
    const stat = new Map();
    if (s.oid && s.oid !== "(initial)") {
      for (const l of (await git(["diff", "--numstat", "HEAD", "--", "."], { signal })).stdout.split("\n")) {
        const [a, d, ...p] = l.split("\t");
        if (p.length) stat.set(p.join("\t"), a === "-" ? "binary" : `+${a} −${d}`);
      }
    }
    const subPrefix = s.sub ? `${s.sub}/` : "";
    lines.push(`Uncommitted in the project folder (${s.files.length}):`);
    for (const f of s.files.slice(0, 80)) {
      const kind = f.xy === "??" ? "new" : f.xy === "UU" ? "conflict" : f.xy.includes("D") ? "deleted" : f.xy.includes("A") ? "added" : f.xy.includes("R") ? "renamed" : "modified";
      const shown = f.path.startsWith(subPrefix) ? f.path.slice(subPrefix.length) : f.path;
      lines.push(`  ${kind.padEnd(8)} ${shown}${stat.has(f.path) ? `  (${stat.get(f.path)})` : ""}`);
    }
    if (s.files.length > 80) lines.push(`  … and ${s.files.length - 80} more`);
  } else {
    lines.push("Uncommitted in the project folder: nothing");
  }
  if (!inSub && s.submodules.length) {
    const changed = new Set(s.files.map((f) => f.path));
    lines.push(
      `Submodules (separate repositories; pass repository${repoPrefix() ? ` as ${repoPrefix()}<path>` : ""} to work in one): ${s.submodules
        .map((p) => `${p}${existsSync(join(s.top, p, ".git")) ? (changed.has(p) ? " (has changes or new commits)" : "") : " (not checked out)"}`)
        .join(", ")}`,
    );
  }
  const log = (await git(["log", "--max-count=8", "--format=%h %s (%an, %cr)"], { signal })).stdout.trim();
  lines.push("Latest commits:", ...(log ? log.split("\n").map((l) => `  ${l}`) : ["  none yet"]));
  if (s.remote) {
    const where = parseRemoteUrl(s.remote.url);
    if (where) {
      const host = await realHost(where.host);
      lines.push(
        (await ghReady(host, signal))
          ? `Pull requests: the GitHub CLI is signed in to ${host}; create_pull_request opens them directly.`
          : `Pull requests: the GitHub CLI isn't signed in to ${host}; create_pull_request pushes the branch and returns a link to the form.`,
      );
    }
  }
  if (args.diff) {
    const diff = s.oid && s.oid !== "(initial)" ? (await git(["diff", "HEAD", "--", "."], { signal })).stdout : "";
    const untracked = s.files.filter((f) => f.xy === "??").map((f) => f.path);
    lines.push("", diff ? (diff.length > DIFF_MAX ? `${diff.slice(0, DIFF_MAX)}\n… (${diff.length - DIFF_MAX} more characters not shown)` : diff) : "(no diff against HEAD)");
    if (untracked.length) lines.push(`New files, not in the diff: ${untracked.slice(0, 40).join(", ")}`);
  }
  return { text: lines.join("\n"), meta: { ...META, branch: s.branch } };
}

async function gitCommit(args, signal) {
  const message = String(args.message ?? "").trim();
  if (!message) throw refuse("message is required.");
  if (message.length > 10_000) throw refuse("The message is too long.");
  const s = await state(signal);
  if (s.inProgress) throw new Error(`A ${s.inProgress} isn't finished in this repository; the user has to settle it first.`);
  const files = Array.isArray(args.files) ? args.files.map(String).filter(Boolean) : [];
  if (files.some((p) => p.startsWith("-") || p.startsWith(":"))) throw refuse("A path can't start with - or :.");
  // Everything in the folder, bar what looks like credentials (.env files, keys) and submodule
  // pointers: those go only when named.
  const leftOut = files.length ? [] : s.files.map((f) => f.path).filter((p) => isForbiddenPath(p));
  const pointers = files.length ? [] : s.files.map((f) => f.path).filter((p) => s.submodules.includes(p));
  const spec = files.length ? files : [".", ...[...leftOut, ...pointers].map((p) => `:(top,exclude)${p}`)];
  await gitOk(["add", "-A", "--", ...spec], { signal });
  const staged = (await git(["diff", "--cached", "--name-only", "--", ...spec], { signal })).stdout.trim();
  const leftNote =
    (leftOut.length ? `\nLeft out, as they look like credentials: ${leftOut.join(", ")}. Name one in files to commit it anyway.` : "") +
    (pointers.length
      ? `\nLeft out: the ${pointers.join(", ")} submodule pointer(s). Edits inside a submodule are committed there, with repository: "${repoPrefix()}${pointers[0]}"; name the path in files to commit the pointer itself.`
      : "");
  if (!staged) return { text: `${files.length ? `Nothing to commit in ${files.join(", ")}.` : "Nothing to commit in the project folder."}${leftNote}`, meta: META };
  const r = await git(["commit", "-F", "-", "--", ...spec], { input: `${message}\n`, timeout: 2 * 60_000, signal });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "git commit failed.");
  const head = (await git(["log", "-1", "--format=%h %s"], { signal })).stdout.trim();
  const stat = (await git(["show", "--stat", "--format=", "HEAD"], { signal })).stdout.trim();
  return {
    text: [`Committed on ${s.branch ?? "a detached HEAD"}: ${head}`, stat, leftNote.trim(), r.stderr.trim() ? `\ngit said:\n${r.stderr.trim()}` : ""].filter(Boolean).join("\n"),
    meta: { ...META, branch: s.branch, commit: head.split(" ")[0] },
  };
}

async function gitBranch(args, signal) {
  const name = String(args.name ?? "").trim();
  if (!name || name.startsWith("-") || (await git(["check-ref-format", "--branch", name], { signal })).code !== 0) throw refuse(`"${name}" isn't a branch name git accepts.`);
  const s = await state(signal);
  if (s.branch === name) return { text: `Already on ${name}.`, meta: META };
  const local = (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { signal })).code === 0;
  const remote = s.remote && (await git(["rev-parse", "--verify", "--quiet", `refs/remotes/${s.remote.name}/${name}`], { signal })).code === 0;
  const r = await git(local || remote ? ["switch", name] : ["switch", "-c", name], { signal });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
  const what = local ? `Switched to ${name}` : remote ? `Switched to ${name}, tracking ${s.remote.name}/${name}` : `Created ${name} from ${s.branch ?? short(s.oid)} and switched to it`;
  return { text: `${what}.${s.files.length ? " The uncommitted changes came along." : ""}`, meta: { ...META, branch: name } };
}

async function gitPull(args, signal) {
  const strategy = args.strategy ?? "ff-only";
  if (!["ff-only", "rebase", "merge"].includes(strategy)) throw refuse('strategy must be "ff-only", "rebase" or "merge".');
  const s = await state(signal);
  if (!s.branch) throw refuse("HEAD is detached: switch to a branch first (git_branch).");
  if (!s.upstream) throw refuse(`${s.branch} has no upstream to pull from. It gets one when it is pushed.`);
  if (s.inProgress) throw new Error(`A ${s.inProgress} isn't finished in this repository; the user has to settle it first.`);
  const before = (await gitOk(["rev-parse", "HEAD"], { signal })).trim();
  const flag = strategy === "ff-only" ? "--ff-only" : strategy === "rebase" ? "--rebase" : "--no-rebase";
  const r = await git(["pull", flag, "--no-edit"], { timeout: NET_TIMEOUT, signal });
  if (r.code !== 0) {
    const out = `${r.stdout}\n${r.stderr}`.trim();
    const conflicts = (await git(["diff", "--name-only", "--diff-filter=U"], { signal })).stdout.trim();
    // Back out of a half-done rebase or merge: the branch is left as it was.
    if (existsSync(join(s.gitDir, "rebase-merge")) || existsSync(join(s.gitDir, "rebase-apply"))) await git(["rebase", "--abort"], { signal });
    else if (existsSync(join(s.gitDir, "MERGE_HEAD"))) await git(["merge", "--abort"], { signal });
    if (conflicts) throw new Error(`The ${strategy} hit conflicts in ${conflicts.split("\n").join(", ")}, so it was backed out; nothing changed. The user resolves these by hand.`);
    if (/Not possible to fast-forward|diverg/i.test(out)) {
      await git(["fetch", "--quiet"], { timeout: NET_TIMEOUT, signal });
      const fresh = await state(signal);
      throw new Error(`${s.branch} and ${s.upstream} have both moved (${fresh.ahead} commits here, ${fresh.behind} there), so a fast-forward isn't possible and nothing changed. Ask the user whether to rebase this branch's commits onto ${s.upstream} or merge it in, then call git_pull with that strategy.`);
    }
    throw new Error(out || `git pull failed (exit ${r.code})`);
  }
  const after = (await gitOk(["rev-parse", "HEAD"], { signal })).trim();
  if (before === after) return { text: `${s.branch} is already up to date with ${s.upstream}.`, meta: META };
  const stat = (await git(["diff", "--stat", before, after], { signal })).stdout.trim();
  const commits = await commitsIn(`${before}..${after}`, signal);
  return {
    text: [`Pulled ${commits.count} commit(s) from ${s.upstream} into ${s.branch} (${strategy}).`, ...commits.list.map((l) => `  ${l}`), "", stat].join("\n"),
    meta: { ...META, branch: s.branch },
  };
}

function remoteNote(lines) {
  return lines.length ? `\n\nThe remote said:\n${lines.map((l) => `  ${l}`).join("\n")}` : "";
}

async function gitPush(args, signal) {
  const s = await state(signal);
  const plan = await pushPlan(s, signal);
  if (plan.upstreamSet && s.ahead === 0) return { text: `Nothing to push: ${s.branch} has no commits ${s.upstream} lacks.`, meta: META };
  if (s.defaultBranch && plan.target === s.defaultBranch && args.to_default_branch !== true) {
    throw refuse(
      `This would push straight to ${s.defaultBranch}, the repository's default branch. Do that only when the user named that branch: then call again with to_default_branch: true. For a pull request, create a branch with git_branch first.`,
    );
  }
  const where = `${s.remote.name}/${plan.target}`;
  const answer = await askUser(
    {
      action: "push",
      title: `Push to ${s.remote.name}?`,
      summary: `${plan.commits.count} commit(s) from ${s.branch} to ${where}${plan.upstreamSet ? "" : " (a new branch there)"}`,
      details: [
        { label: "Repository", value: s.top },
        { label: "Remote", value: `${s.remote.name}  ${safeUrl(s.remote.url)}` },
      ],
      items: { label: "Commits", list: plan.commits.list },
      ...(plan.target === s.defaultBranch ? { warning: `This pushes straight to ${plan.target}, the default branch.` } : {}),
      repo: s.top,
    },
    { signal },
  );
  if (!answer.allowed) return { text: `Not pushed: ${answer.reason}`, meta: { ...META, approved: false } };
  const said = await push(s, plan, signal);
  return {
    text: `Pushed ${plan.commits.count} commit(s) from ${s.branch} to ${where}.${remoteNote(said)}`,
    meta: { ...META, branch: s.branch, approved: answer.by },
  };
}

async function createPullRequest(args, signal) {
  const title = String(args.title ?? "").trim();
  const body = String(args.body ?? "").trim();
  if (!title) throw refuse("title is required.");
  const s = await state(signal);
  const plan = await pushPlan(s, signal);
  const base = String(args.base ?? "").trim() || s.defaultBranch;
  if (!base) throw refuse("The repository's default branch isn't known here: name the base branch.");
  if (s.branch === base || plan.target === base) {
    throw refuse(`The branch is ${base}, the one the pull request would merge into. Create a branch for the work with git_branch first (its commits come along), then call create_pull_request.`);
  }
  const baseRef = `${s.remote.name}/${base}`;
  if ((await git(["rev-parse", "--verify", "--quiet", `refs/remotes/${baseRef}`], { signal })).code !== 0) throw refuse(`${baseRef} doesn't exist here. Fetch, or name another base.`);
  const commits = await commitsIn(`${baseRef}..HEAD`, signal);
  if (commits.count === 0) throw refuse(`${s.branch} has no commits that ${base} lacks, so there is nothing to open a pull request for. Commit first.`);
  const needsPush = !plan.upstreamSet || s.ahead > 0;
  const where = parseRemoteUrl(s.remote.url);
  const remote = where ? { ...where, host: await realHost(where.host) } : null;
  const gh = remote ? await ghReady(remote.host, signal) : false;
  const repoName = remote ? `${remote.host}/${remote.path}` : s.remote.name;
  const answer = await askUser(
    {
      action: "pull_request",
      title: gh ? "Open a pull request?" : "Push and prepare a pull request?",
      summary: `${s.branch} → ${base} on ${repoName}${needsPush ? `, pushing ${plan.upstreamSet ? s.ahead : commits.count} commit(s) first` : ""}`,
      details: [
        { label: "Title", value: title },
        { label: "Repository", value: s.top },
        ...(gh ? [] : [{ label: "Then", value: "The GitHub CLI isn't signed in for this host, so you get a link to the filled-in form to submit" }]),
        ...(args.draft ? [{ label: "Draft", value: "yes" }] : []),
      ],
      items: { label: "Commits", list: commits.list },
      body,
      repo: s.top,
    },
    { signal },
  );
  if (!answer.allowed) return { text: `No pull request: ${answer.reason}`, meta: { ...META, approved: false } };
  let said = [];
  if (needsPush) said = await push(s, plan, signal);
  const head = plan.target;
  if (gh && remote) {
    const r = await run(
      GH(),
      ["pr", "create", "--repo", `${remote.host}/${remote.path}`, "--base", base, "--head", head, "--title", title, "--body", body || " ", ...(args.draft ? ["--draft"] : [])],
      { cwd: here(), timeout: NET_TIMEOUT, signal },
    );
    const url = /https?:\/\/\S+/.exec(`${r.stdout}\n${r.stderr}`)?.[0];
    if (r.code === 0 && url) return { text: `Pull request opened: ${url}${needsPush ? `\n(${s.branch} was pushed first.)` : ""}`, meta: { ...META, url, approved: answer.by } };
    if (/already exists/i.test(r.stderr) && url) return { text: `A pull request from ${head} already exists: ${url}`, meta: { ...META, url } };
    throw new Error(`The branch is pushed, but the GitHub CLI couldn't open the pull request:\n${(r.stderr || r.stdout).trim()}`);
  }
  const link = pullRequestLink(remote, { base, head, title, body });
  const pushedNote = needsPush ? `Pushed ${s.branch} to ${s.remote.name}/${head}. ` : "";
  if (link) {
    return {
      text: `${pushedNote}The pull request isn't open yet: give the user this link, which opens the form with the title and description filled in, to check and submit:\n${link}${remoteNote(said)}`,
      meta: { ...META, url: link, approved: answer.by },
    };
  }
  return {
    text: `${pushedNote}Orchestrator can't open pull requests on ${remote?.host ?? s.remote.name}; the user opens one from ${head} into ${base} there.${remoteNote(said)}`,
    meta: { ...META, approved: answer.by },
  };
}

/**
 * Runs a git tool, in the repository `args.repository` names if any (see
 * namedFolder). In a multi-repo workspace without one: git_status on each of
 * its repositories, any other tool refused. → { text, meta }
 */
export async function runGitTool(name, args = {}, signal) {
  const repository = typeof args.repository === "string" ? clean(args.repository) : "";
  if (!repository) {
    const repos = repoTop(repoRoot()) ? null : workspaceRepos(repoRoot());
    if (!repos) return dispatch(name, args, signal);
    const list = repos.map((r) => r.name).join(", ");
    if (name !== "git_status") {
      throw refuse(`This workspace holds several repositories side by side (${list}), each with its own branch and commits: pass repository with the one to work in.`);
    }
    const each = [];
    for (const r of repos) {
      const res = await scope.run({ dir: r.path, kind: "repo", name: r.name }, () => gitStatus(args, signal)).catch((e) => ({ text: `Repository: ${r.path}\n${e.message}` }));
      each.push(`## ${r.name}\n${res.text}`);
    }
    const head = `This workspace holds ${repos.length} git repositories side by side: ${list}. Each has its own branch, commits and remote: pass repository (its folder name) to the other git tools.`;
    return { text: [head, ...each].join("\n\n"), meta: { ...META, repositories: repos.length } };
  }
  const folder = namedFolder(repository);
  return scope.run(folder, async () => {
    const res = await dispatch(name, args, signal);
    return { ...res, meta: { ...res.meta, repository } };
  });
}

function dispatch(name, args, signal) {
  switch (name) {
    case "git_status":
      return gitStatus(args, signal);
    case "git_commit":
      return gitCommit(args, signal);
    case "git_branch":
      return gitBranch(args, signal);
    case "git_pull":
      return gitPull(args, signal);
    case "git_push":
      return gitPush(args, signal);
    case "create_pull_request":
      return createPullRequest(args, signal);
    default:
      throw refuse(`Unknown tool: ${name}`);
  }
}
