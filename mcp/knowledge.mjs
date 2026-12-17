import { execFile, execFileSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isForbiddenPath } from "./redact.mjs";
import { addUpdate, pendingUpdates } from "./kgupdates.mjs";
import { workspaceRepos } from "./multirepo.mjs";

/**
 * The repo's knowledge graph, for dev mode's knowledge graph pane: code-traced
 * documentation in a fixed shape. Every folder has an overview.md that lists
 * its pages and subfolders as `- [keywords](target.md) -- summary`; every page
 * opens with `<!-- title: … -->`, `<!-- keywords: … -->` and `<!-- summary: … -->`;
 * a graph's root also holds master_doc_plan.md.
 *
 * A root is found two ways:
 *   - a folder holding both overview.md and master_doc_plan.md;
 *   - a link to `<folder>/overview.md` in the repo's AGENTS.md, or in an
 *     AGENTS.md that one names (a product repo's AGENTS.md sends agents to
 *     sc-dev-docs/AGENTS.md, whose Documentation Index links each component).
 *
 * Docs often live in a git submodule shared by several product repos, one
 * component folder per repo (sc-dev-docs/lsf/<repo>/), and a repo may use
 * more than its own (pac builds on cuf). Each root gets a role:
 *   own    outside every submodule, or named after the repo: its plan maps
 *          the repo's code to pages (every plan's paths are relative to its
 *          own repo, so only these, and a used one in a submodule, map code);
 *   used   linked from the repo's own AGENTS.md or its own docs, named after
 *          one of the repo's submodules (whose folder its plan then maps), or
 *          pinned by the user in the pane;
 *   other  the rest of a shared docs repository.
 * Own and used roots are trees in the pane; other ones are grouped, closed.
 * The user's pins (~/.orchestrator/knowledge-pins.json) add a root as used or
 * move one to other. A docs submodule that isn't checked out is fetched in
 * the background (git submodule update --init); that, a failed fetch, and a
 * pinned commit behind its branch are reported in `notes`.
 *
 * Read-only, and only Markdown inside the repo. The tree and pages go to the
 * page; the orchestrator reads the same graph through the read_knowledge tool.
 *
 * Its lifecycle: the implementer updates the pages that describe the code it
 * changes, in the same change. When a change is applied, each page it touched
 * gets a pending update record (kgupdates.mjs) that the page highlights until
 * the user approves it.
 */
const SKIP_DIRS = new Set(["node_modules", "submodules", "dist", "build", "coverage", "vendor", "target"]);
const MAX_SCAN_DEPTH = 6;
const MAX_SCAN_DIRS = 10_000;
const MAX_TREE_DEPTH = 8;
const MAX_NODES = 3000;
const MAX_PAGE_BYTES = 1_000_000;
const HEAD_BYTES = 4096;

const posix = (p) => p.split(sep).join("/");
const refuse = (message) => Object.assign(new Error(message), { code: -32602 });

function realInside(repo, abs) {
  try {
    const real = realpathSync(abs);
    return real === repo || real.startsWith(repo + sep) ? real : null;
  } catch {
    return null;
  }
}

/** The first few kilobytes of a page: enough for its header comments and H1. */
function head(file) {
  let fd;
  try {
    fd = openSync(file, "r");
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const HEADER = /^<!--\s*(title|keywords|summary)\s*:\s*(.*?)\s*-->\s*$/;
const H1 = /^#\s+(.+?)\s*$/;
// `- [keywords](target) -- summary`, the line every overview.md lists its entries with.
const ENTRY = /^\s*[-*]\s+\[([^\]]*)\]\(([^)\s]+)\)\s*(?:--|—|-)?\s*(.*)$/;

function pageInfo(text) {
  const info = {};
  for (const line of String(text ?? "").split(/\r?\n/).slice(0, 12)) {
    const h = HEADER.exec(line);
    if (h) info[h[1]] = h[2];
    else if (!info.h1 && H1.test(line)) info.h1 = H1.exec(line)[1];
  }
  return info;
}

/** One folder of a graph, from its overview.md, with its pages and subfolders. */
function folderNode(repo, dir, depth, state) {
  const overview = join(dir, "overview.md");
  const text = (() => {
    try {
      return statSync(overview).size <= MAX_PAGE_BYTES ? readFileSync(overview, "utf8") : "";
    } catch {
      return "";
    }
  })();
  state.folders.add(dir);
  const lines = text.split(/\r?\n/);
  const h1 = lines.map((l) => H1.exec(l)?.[1]).find(Boolean) ?? basename(dir);
  const description = lines.find((l) => l.trim() && !H1.test(l) && !ENTRY.test(l) && !l.startsWith("<!--"))?.trim() ?? "";
  const node = {
    kind: "folder",
    path: posix(relative(repo, overview)),
    title: h1.replace(/\s+Overview$/i, ""),
    description,
    children: [],
  };
  state.nodes++;

  for (const line of lines) {
    if (state.nodes >= MAX_NODES) {
      state.truncated = true;
      break;
    }
    const m = ENTRY.exec(line);
    if (!m) continue;
    const [, linkText, rawTarget, entrySummary] = m;
    const target = rawTarget.split("#")[0];
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || !target.endsWith(".md")) continue;
    const abs = resolve(dir, target);
    const real = realInside(repo, abs);
    const rel = posix(relative(repo, real ?? abs));
    if (rel.startsWith("..")) continue;
    state.nodes++;
    if (!real) {
      node.children.push({ kind: "page", path: rel, title: linkText || basename(target), summary: entrySummary, missing: true });
      continue;
    }
    if (basename(real) === "overview.md") {
      // A folder's own index pointing at itself, a cycle, too deep, or another graph's root
      // (pac's docs linking to cuf's): nothing new to show here.
      if (dirname(real) === dir || depth >= MAX_TREE_DEPTH || state.folders.has(dirname(real)) || state.roots?.has(dirname(real))) continue;
      const child = folderNode(repo, dirname(real), depth + 1, state);
      if (!child.description && entrySummary) child.description = entrySummary;
      node.children.push(child);
      continue;
    }
    const info = pageInfo(head(real));
    const pending = state.pending.get(real) ?? 0;
    node.children.push({
      kind: "page",
      path: rel,
      title: info.title || info.h1 || linkText || basename(target, ".md"),
      keywords: info.keywords || linkText,
      summary: info.summary || entrySummary,
      ...(pending ? { pending } : {}),
    });
  }
  const pending = node.children.reduce((n, c) => n + (c.pending ?? 0), 0);
  if (pending) node.pending = pending;
  return node;
}

/** Folders that hold both overview.md and master_doc_plan.md. */
function scanRoots(repo) {
  const found = [];
  let visited = 0;
  const walk = (dir, depth) => {
    if (depth > MAX_SCAN_DEPTH || visited >= MAX_SCAN_DIRS) return;
    visited++;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const names = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
    if (names.has("overview.md") && names.has("master_doc_plan.md")) found.push(dir);
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
      walk(join(dir, e.name), depth + 1);
    }
  };
  walk(repo, 0);
  return found;
}

const OVERVIEW_LINK = /\]\(([^)\s#]+\/overview\.md)\)/g;
// A mention of another AGENTS.md, as a link, in backticks or bare: "read sc-dev-docs/AGENTS.md".
const AGENTS_REF = /(?:^|[\s(`'"[])((?:\.{1,2}\/)?[\w.-]+(?:\/[\w.-]+)*\/AGENTS\.md)(?=$|[\s)`'".,;:])/gm;

const readText = (file) => {
  try {
    return statSync(file).size <= MAX_PAGE_BYTES ? readFileSync(file, "utf8") : "";
  } catch {
    return "";
  }
};

/**
 * Folders whose overview.md an AGENTS.md links to: the repo's, every AGENTS.md
 * it names, and each submodule's. Links resolve from the file that holds them.
 * Also returns the AGENTS.md files read, relative to the repo.
 */
function indexedRoots(repo, subs) {
  const out = [];
  const read = [];
  const queue = [join(repo, "AGENTS.md"), ...subs.map((s) => join(s.abs, "AGENTS.md"))];
  const seen = new Set();
  while (queue.length && seen.size < 20) {
    const real = realInside(repo, queue.shift());
    if (!real || seen.has(real)) continue;
    seen.add(real);
    const text = readText(real);
    if (!text) continue;
    read.push(posix(relative(repo, real)));
    const dir = dirname(real);
    const direct = !subs.some((s) => inside(real, s.abs));
    for (const m of text.matchAll(OVERVIEW_LINK)) {
      const target = realInside(repo, resolve(dir, m[1]));
      if (target) out.push({ dir: dirname(target), direct });
    }
    for (const m of text.matchAll(AGENTS_REF)) queue.push(resolve(dir, m[1]));
  }
  return { roots: out, agents: read };
}

/* ------------------------------------------------------------ submodules */

const gitOut = (args, cwd) => {
  try {
    return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};

/** The repo's submodules, from .gitmodules: { name, path, abs, branch, checkedOut }. */
function submodules(repo) {
  const text = readText(join(repo, ".gitmodules"));
  const subs = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const head = /^\s*\[submodule\s+"([^"]+)"\s*\]/.exec(line);
    if (head) {
      cur = { name: head[1] };
      subs.push(cur);
      continue;
    }
    const kv = /^\s*(path|branch)\s*=\s*(.+?)\s*$/.exec(line);
    if (cur && kv) cur[kv[1]] = kv[2];
  }
  return subs
    .filter((s) => s.path && !isAbsolute(s.path))
    .map((s) => {
      const abs = resolve(repo, s.path);
      return { ...s, abs, branch: s.branch || "main", checkedOut: existsSync(join(abs, ".git")) && Boolean(realInside(repo, abs)) };
    })
    .filter((s) => !relative(repo, s.abs).startsWith(".."));
}

const inside = (dir, parent) => dir === parent || dir.startsWith(parent + sep);
const short = (sha) => sha.slice(0, 7);

/** The names this repository goes by: its folder (the main checkout's, from a worktree too) and its origin's. */
function repoNames(repo) {
  const names = new Set([basename(repo)]);
  const common = gitOut(["rev-parse", "--path-format=absolute", "--git-common-dir"], repo);
  if (common) names.add(basename(dirname(common)));
  const origin = gitOut(["remote", "get-url", "origin"], repo);
  if (origin) names.add(basename(origin.replace(/\/+$/, "")).replace(/\.git$/, ""));
  return [...names].filter(Boolean).map((n) => n.toLowerCase());
}

/** Whether a component folder in a docs submodule is this repo's: named after it, or its plan names it. */
function ownComponent(root, names) {
  const folder = basename(root).toLowerCase();
  if (names.some((n) => n === folder || n.endsWith(`-${folder}`) || n.endsWith(`_${folder}`))) return true;
  const plan = readText(join(root, "master_doc_plan.md")).split(/\r?\n/).slice(0, 40).join("\n");
  const named = /Repository\s+`([^`]+)`/i.exec(plan)?.[1]?.toLowerCase();
  return Boolean(named && names.includes(basename(named).replace(/\.git$/, "")));
}

/** Where a graph's index files (each overview.md, and master_doc_plan.md) link: real paths of their .md targets. */
function docLinks(root) {
  const out = new Set();
  let files = 0;
  const walk = (dir, depth) => {
    if (depth > MAX_SCAN_DEPTH || files > 400) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith(".")) walk(join(dir, e.name), depth + 1);
      else if (e.isFile() && (e.name === "overview.md" || e.name === "master_doc_plan.md")) {
        files++;
        for (const m of readText(join(dir, e.name)).matchAll(/\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/g)) {
          if (!/^[a-z][a-z0-9+.-]*:/i.test(m[1])) out.add(resolve(dir, m[1]));
        }
      }
    }
  };
  walk(root, 0);
  return out;
}

/* ------------------------------------------------------------- user pins */

const PINS = join(process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator"), "knowledge-pins.json");

function readPins() {
  try {
    const pins = JSON.parse(readFileSync(PINS, "utf8"));
    return pins && typeof pins === "object" ? pins : {};
  } catch {
    return {};
  }
}

/**
 * The user's say on a root in a repo: true shows it as a graph the repo uses,
 * false moves it to the other components, null goes back to what the rules say.
 * `root` is the root folder's path relative to the repo.
 */
export function setKnowledgePin(repoPath, root, value) {
  const workspace = realpathSync(repoPath);
  const asked = String(root ?? "").trim();
  const found = asked ? graphInfo(workspace).roots.find((r) => r.rel === asked) : null;
  if (!found) throw refuse(`${asked} isn't a knowledge graph root in this repository.`);
  if (value !== true && value !== false && value !== null) throw refuse("value must be true, false or null.");
  // In a multi-repo workspace the pin is the repository's own, kept as if it were opened alone.
  const repo = found.repoPath ?? workspace;
  const rel = found.repoRel ?? asked;
  const pins = readPins();
  const mine = { ...(pins[repo] ?? {}) };
  if (value === null) delete mine[rel];
  else mine[rel] = value;
  if (Object.keys(mine).length) pins[repo] = mine;
  else delete pins[repo];
  mkdirSync(dirname(PINS), { recursive: true });
  const tmp = `${PINS}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(pins, null, 2)}\n`);
  renameSync(tmp, PINS);
  return knowledgeGraphs(workspace);
}

/* ------------------------------------------------- fetching a docs submodule */

const FETCH_TIMEOUT = 3 * 60_000;
const RETRY_AFTER = 5 * 60_000;
// `${repo}\0${path}` -> { running } | { error, at }: one fetch at a time per submodule, in this process.
const fetches = new Map();

/**
 * Starts `git submodule update --init` for a docs submodule that isn't checked
 * out, unless one is running or failed in the last few minutes. git runs with
 * the user's credentials and no terminal to ask on. → the fetch's state.
 */
function fetchSubmodule(repo, path) {
  const key = `${repo}\0${path}`;
  const cur = fetches.get(key);
  if (cur?.running || (cur?.error && Date.now() - cur.at < RETRY_AFTER)) return cur;
  const state = { running: true };
  fetches.set(key, state);
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes" };
  execFile("git", ["-c", "core.hooksPath=/dev/null", "submodule", "update", "--init", "--", path], { cwd: repo, env, timeout: FETCH_TIMEOUT }, (err, _out, stderr) => {
    if (!err) fetches.delete(key);
    else {
      const why = String(stderr || err.message).trim().split("\n").filter(Boolean).slice(-2).join(" ");
      fetches.set(key, { error: why || "git exited with an error", at: Date.now() });
    }
  });
  return state;
}

/**
 * What the repo's docs submodules say about the docs: one per submodule that
 * holds a graph, an AGENTS.md names, or is named like docs. Where it is
 * pinned, and notes for the user and the agents, each { key, text, fetching? }:
 * the key names the situation, so the pane can keep one dismissed until it
 * changes. One not checked out is fetched.
 */
function docsSources(repo, subs, roots, agentsText) {
  const sources = [];
  const notes = [];
  for (const s of subs) {
    const rel = posix(relative(repo, s.abs));
    const holds = roots.some((r) => inside(r.dir, s.abs));
    const named = new RegExp(`(?:^|[\\s(\`'"[])(?:\\./)?${rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/`, "m").test(agentsText);
    if (!holds && !named && !/docs?\b/i.test(rel)) continue;
    if (!s.checkedOut || !readdirSync(s.abs).length) {
      const fetch = fetchSubmodule(repo, rel);
      notes.push(
        fetch.running
          ? { key: `fetching:${rel}`, fetching: true, text: `Fetching the ${rel} submodule (\`git submodule update --init ${rel}\`); its pages appear here when it finishes.` }
          : {
              key: `fetch-failed:${rel}`,
              text: `${rel} is a git submodule that isn't checked out, and fetching it failed: ${fetch.error}. git runs without a terminal, so it needs credentials it can use unasked (an ssh key in the ssh agent, or a credential helper). Orchestrator tries again in a few minutes; or run \`git submodule update --init ${rel}\` in the repository.`,
            },
      );
      continue;
    }
    const head = gitOut(["rev-parse", "HEAD"], s.abs);
    if (!head) continue;
    const pinned = gitOut(["ls-tree", "HEAD", "--", rel], repo).split(/\s+/)[2] ?? "";
    const date = gitOut(["log", "-1", "--format=%cs", head], s.abs);
    const upstream = `origin/${s.branch}`;
    const behind = Number(gitOut(["rev-list", "--count", `${head}..${upstream}`], s.abs)) || 0;
    sources.push({ path: rel, commit: short(head), date, pinned: pinned ? short(pinned) : null, behind, branch: s.branch });
    if (pinned && pinned !== head) {
      notes.push({
        key: `checkout:${rel}:${short(head)}:${short(pinned)}`,
        text:
          `${rel} is checked out at ${short(head)}, not at the commit this repository pins (${short(pinned)}), and the pages shown are from ${short(head)}. ` +
          `Commit the new ${rel} pointer to keep it, or run \`git submodule update ${rel}\` to go back.`,
      });
    }
    if (behind) {
      // Keyed by the commit, not the count: dismissed, it stays away until the submodule moves.
      notes.push({
        key: `behind:${rel}:${short(head)}`,
        text:
          `${rel} is at ${short(head)}${date ? ` (${date})` : ""}, ${behind} commit${behind === 1 ? "" : "s"} behind ${upstream} as of its last fetch, so newer pages aren't here. ` +
          `\`git submodule update --remote ${rel}\`, then committing the new pointer, brings them in.`,
      });
    }
    if (holds && !roots.some((r) => inside(r.dir, s.abs) && r.role !== "other")) {
      notes.push({
        key: `none-own:${rel}`,
        text: `None of ${rel}'s components is named after this repository or linked from it, so they are all under other components. Pin the ones this repository uses to show them as graphs.`,
      });
    }
  }
  return { sources, notes };
}

const ROLE_ORDER = { own: 0, used: 1, other: 2 };

/**
 * The repo's graphs and where they come from: roots as { dir, rel, sub, role,
 * why, pinned, codeAt } (codeAt: the folder, relative to the repo, whose code
 * the root's plan maps, or null), own first, then used, then other; the docs
 * submodules; and notes.
 */
function repoGraphInfo(repo) {
  const subs = submodules(repo);
  const indexed = indexedRoots(repo, subs);
  const names = repoNames(repo);
  const pins = readPins()[repo] ?? {};
  const direct = new Set(indexed.roots.filter((r) => r.direct).map((r) => r.dir));
  const dirs = [...new Set([...scanRoots(repo), ...indexed.roots.map((r) => r.dir)])].filter((root) => existsSync(join(root, "overview.md")));
  const roots = dirs.map((dir) => {
    const sub = subs.find((s) => inside(dir, s.abs));
    const rel = posix(relative(repo, dir)) || ".";
    const own = !sub || ownComponent(dir, names);
    // A code submodule named like the component: its plan's paths start at that submodule's folder.
    const codeSub = !own ? subs.find((s) => s !== sub && basename(s.abs).toLowerCase() === basename(dir).toLowerCase()) : null;
    let role = own ? "own" : codeSub || direct.has(dir) ? "used" : "other";
    let why = own ? (sub ? "named after this repository" : "in this repository") : codeSub ? `named after the ${posix(relative(repo, codeSub.abs))} submodule` : direct.has(dir) ? "linked from this repository's AGENTS.md" : "";
    return { dir, rel, sub: sub ? posix(relative(repo, sub.abs)) : null, role, why, codeAt: own ? "" : codeSub ? `${posix(relative(repo, codeSub.abs))}/` : null };
  });
  // Components the repo's own docs link to are ones it uses.
  const linked = roots.filter((r) => r.role === "own").flatMap((r) => [...docLinks(r.dir)]);
  for (const r of roots) {
    if (r.role === "other" && linked.some((f) => inside(f, r.dir))) Object.assign(r, { role: "used", why: "linked from this repository's own docs" });
  }
  for (const r of roots) {
    if (pins[r.rel] === true && r.role !== "own") Object.assign(r, { role: "used", why: "pinned by you", pinned: true });
    else if (pins[r.rel] === false) Object.assign(r, { role: "other", why: "unpinned by you", pinned: false, codeAt: null });
  }
  roots.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.dir.length - b.dir.length || a.dir.localeCompare(b.dir));
  const agentsText = indexed.agents.map((f) => readText(join(repo, f))).join("\n");
  return { roots, ...docsSources(repo, subs, roots, agentsText) };
}

/**
 * As repoGraphInfo, for any workspace. In a multi-repo workspace (multirepo.mjs)
 * each repository's graphs are found as if it were opened alone, then given
 * paths from the workspace (lsfcli/docs/...) and `repo`, the repository's
 * folder name: its plan's code paths start there (codeAt), its sources and
 * notes say which repository they are about.
 */
function graphInfo(dir) {
  const repos = workspaceRepos(dir);
  if (!repos) return repoGraphInfo(dir);
  const roots = [];
  const sources = [];
  const notes = [];
  for (const r of repos) {
    const info = repoGraphInfo(r.path);
    for (const root of info.roots) {
      roots.push({
        ...root,
        rel: posix(relative(dir, root.dir)),
        sub: root.sub ? `${r.name}/${root.sub}` : null,
        codeAt: root.codeAt === null ? null : `${r.name}/${root.codeAt}`,
        repo: r.name,
        repoPath: r.path,
        // A root's own rel in its repository: what the user's pins are kept by.
        repoRel: root.rel,
      });
    }
    sources.push(...info.sources.map((src) => ({ ...src, path: `${r.name}/${src.path}`, repo: r.name })));
    notes.push(...info.notes.map((n) => ({ ...n, key: `${r.name}:${n.key}`, text: `In ${r.name}: ${n.text}` })));
  }
  roots.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.repo.localeCompare(b.repo) || a.dir.length - b.dir.length);
  return { roots, sources, notes, repos: repos.map((r) => r.name) };
}

/** The folders where the repo's knowledge graphs start: its own first, then shortest path first. */
export function graphRoots(repoPath) {
  return graphInfo(realpathSync(repoPath)).roots.map((r) => r.dir);
}

/** The folders of the repo's own graphs: what its code maps to and its implementer keeps true. */
export function ownGraphRoots(repoPath) {
  return graphInfo(realpathSync(repoPath)).roots.filter((r) => r.role === "own").map((r) => r.dir);
}

/** The folders of the graphs the repo uses besides its own: for reading, and kept true when their code changes. */
export function usedGraphRoots(repoPath) {
  return graphInfo(realpathSync(repoPath)).roots.filter((r) => r.role === "used").map((r) => r.dir);
}

/**
 * Every knowledge graph in `repo`, each as a tree of folders and pages with
 * its `role` (own, used, other; other ones also `other: true`), `root` (its
 * folder, relative to the repo), `why` and the user's `pin` if any; own first. `sources`: the docs submodules and the commit their pages
 * are from; `notes`: what the user should know about them.
 */
export function knowledgeGraphs(repoPath) {
  const repo = realpathSync(repoPath);
  const info = graphInfo(repo);
  const pending = new Map();
  for (const u of pendingUpdates(repo)) pending.set(u.file, (pending.get(u.file) ?? 0) + 1);
  const state = { nodes: 0, truncated: false, folders: new Set(), pending, roots: new Set(info.roots.map((r) => r.dir)) };
  const graphs = [];
  for (const root of info.roots) {
    // A root another graph already reaches is shown there, not twice.
    if (state.folders.has(root.dir)) continue;
    const node = folderNode(repo, root.dir, 0, state);
    graphs.push({
      ...node,
      role: root.role,
      root: root.rel,
      ...(root.repo ? { repo: root.repo } : {}),
      ...(root.why ? { why: root.why } : {}),
      ...(root.pinned !== undefined ? { pinned: root.pinned } : {}),
      ...(root.role === "other" ? { other: true } : {}),
    });
    if (state.nodes >= MAX_NODES) {
      state.truncated = true;
      break;
    }
  }
  return {
    repo,
    graphs,
    truncated: state.truncated,
    pending: graphs.reduce((n, g) => n + (g.pending ?? 0), 0),
    sources: info.sources,
    notes: info.notes,
    // A multi-repo workspace: its repositories, by folder name; each graph's `repo` is one of them.
    ...(info.repos ? { repos: info.repos } : {}),
  };
}

/** One page's Markdown, by its path relative to the repo. */
export function readKnowledgePage(repoPath, relPath) {
  const repo = realpathSync(repoPath);
  const rel = String(relPath ?? "").trim();
  if (!rel.endsWith(".md")) throw refuse("Only Markdown pages can be opened here.");
  const real = realInside(repo, resolve(repo, rel));
  if (!real) throw refuse(`${rel} isn't a file in this repository.`);
  const path = posix(relative(repo, real));
  if (isForbiddenPath(path)) throw refuse(`${path} is a protected file.`);
  const size = statSync(real).size;
  if (size > MAX_PAGE_BYTES) throw refuse(`${path} is too large to show (${size} bytes).`);
  // What the page highlights: each applied change's update to it the user hasn't approved.
  const updates = pendingUpdates(repo)
    .filter((u) => u.file === real)
    .map(({ id, changeId, task, applied, isNew, added, pageDiff, codeDiff, codeFiles }) => ({ id, changeId, task, applied, isNew, added, pageDiff, codeDiff, codeFiles }));
  return { path, text: readFileSync(real, "utf8"), updates };
}

/* ------------------------------------------------------------- for models */

const MAX_INDEX_ENTRIES = 500;

/**
 * The graph as the orchestrator reads it first: every folder and page of the
 * repo's own graphs, with summaries, then each other component's entry page.
 */
export function knowledgeIndexText(repoPath) {
  const { repo, graphs, sources, notes, repos } = knowledgeGraphs(repoPath);
  const about = [
    ...(repos
      ? [`${repo} is a folder of ${repos.length} git repositories side by side: ${repos.join(", ")}. Each one's graphs are its own; their paths start with the repository's folder.`]
      : []),
    ...sources.map((s) => `Pages under ${s.path}/ come from the ${s.path} submodule at ${s.commit}${s.date ? ` (${s.date})` : ""}, a separate repository; edits to them land in the user's checkout of it.`),
    ...notes.map((n) => `Note: ${n.text}`),
  ];
  if (!graphs.length) {
    const where = repos ? `any of ${repos.join(", ")}` : repo;
    return [`No knowledge graph in ${where}: no folder holds overview.md with master_doc_plan.md, and no AGENTS.md links to one.`, ...about].join("\n");
  }
  const lines = [];
  let entries = 0;
  const walk = (node, depth) => {
    for (const c of node.children ?? []) {
      if (entries++ >= MAX_INDEX_ENTRIES) return;
      const pad = "  ".repeat(depth);
      if (c.kind === "folder") {
        lines.push(`${pad}- ${c.title}/ (${c.path})${c.description ? ` -- ${c.description}` : ""}`);
        walk(c, depth + 1);
      } else {
        lines.push(`${pad}- ${c.path} -- ${c.title}${c.summary ? `: ${c.summary}` : ""}${c.missing ? " (missing)" : ""}`);
      }
    }
  };
  for (const g of graphs.filter((g) => !g.other)) {
    const role = g.role === "used" ? ` -- a graph this repository uses (${g.why}), not its own: edit it only when changing the code it documents` : "";
    const owner = g.repo ? ` [repository ${g.repo}]` : "";
    lines.push(`# ${g.title} (${g.path})${owner}${role}${g.description ? `\n${g.description}` : ""}`);
    walk(g, 0);
  }
  if (entries > MAX_INDEX_ENTRIES) lines.push(`(Only the first ${MAX_INDEX_ENTRIES} entries are listed; read a folder's overview.md for the rest.)`);
  const others = graphs.filter((g) => g.other);
  if (others.length) {
    lines.push("", "# Other components (other repositories' docs; read their overview.md when a task crosses into them)");
    for (const g of others) lines.push(`- ${g.title} (${g.path})${g.repo ? ` [repository ${g.repo}]` : ""}${g.description ? ` -- ${g.description}` : ""}`);
  }
  return [
    `Knowledge graph of ${repo}: code-traced documentation. Read the pages a task touches with read_knowledge and a path; the code wins where they disagree.`,
    ...about,
    "",
    ...lines,
  ].join("\n");
}

/* ------------------------------------------------------- code -> pages map */

/**
 * Which graph folders document a file, from each root's master_doc_plan.md:
 * its Path Conventions table (`{m}` -> `mcp/`) and its chunk table, whose
 * Source cell lists the files and folders (backticked, `*` for a prefix) a
 * chunk covers and whose Target cell names the chunk's folder. Source paths
 * are relative to the repository root.
 */
function planMapping(root) {
  let text = "";
  try {
    text = readFileSync(join(root, "master_doc_plan.md"), "utf8");
  } catch {
    return [];
  }
  const aliases = [];
  const rules = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    const alias = /^`(\{[^}]+\})`$/.exec(cells[0] ?? "");
    if (alias && cells[1]) {
      aliases.push([alias[1], cells[1].replace(/`/g, "")]);
      continue;
    }
    if (!/^CHUNK-\d+/.test(cells[0] ?? "") || cells.length < 5) continue;
    const target = cells[4].replace(/`/g, "").trim();
    if (!target) continue;
    for (const m of cells[2].matchAll(/`([^`]+)`/g)) {
      let pattern = m[1];
      for (const [key, value] of aliases) pattern = pattern.split(key).join(value);
      rules.push({ pattern, folder: join(root, target) });
    }
  }
  return rules;
}

const matches = (file, pattern) => {
  if (pattern.includes("*")) return file.startsWith(pattern.slice(0, pattern.indexOf("*")));
  return file === pattern || (pattern.endsWith("/") && file.startsWith(pattern));
};

/**
 * For a change's files (relative to the repository root): the graph pages it
 * updated, and the graph folders that document its code files but got no
 * page update, by the repo's own graphs' plans only. Null when the repo has
 * no graph.
 */
export function knowledgeCoverage(repoTop, files) {
  const top = realpathSync(repoTop);
  const info = graphInfo(top).roots;
  if (!info.length) return null;
  const roots = info.map((r) => r.dir);
  const inGraph = (f) => f.endsWith(".md") && roots.some((r) => join(top, f).startsWith(r + sep));
  const updated = files.filter(inGraph);
  const code = files.filter((f) => !inGraph(f));
  const rules = info
    .filter((r) => r.codeAt !== null && r.role !== "other")
    .flatMap((r) => planMapping(r.dir).map((rule) => ({ ...rule, pattern: r.codeAt + rule.pattern })));
  const folders = [...new Set(code.flatMap((f) => rules.filter((r) => matches(f, r.pattern)).map((r) => r.folder)))];
  const stale = folders.filter((folder) => !updated.some((f) => join(top, f).startsWith(folder + sep)));
  return {
    roots: info.filter((r) => r.codeAt !== null && r.role !== "other").map((r) => r.rel),
    updated,
    stale: stale.map((f) => posix(relative(top, f))),
  };
}

/** The coverage as one line for the implementer's result and the reviewer's prompt. */
export function coverageText(cov) {
  if (!cov) return "";
  const parts = [`Knowledge graph (${cov.roots.join(", ") || "no component of this repository's own"}):`];
  parts.push(cov.updated.length ? `pages updated in this change: ${cov.updated.join(", ")}.` : "no page updated in this change.");
  if (cov.stale.length) {
    parts.push(`The changed code maps (by master_doc_plan.md) to ${cov.stale.join(", ")}, where no page was updated; check whether they now describe the code wrongly.`);
  }
  return parts.join(" ");
}

/* ----------------------------------------------------------- after apply */

/** A unified diff split per file: { path, diff, added (lines), isNew }. */
function splitPatch(patch) {
  const files = [];
  let cur = null;
  for (const line of String(patch).split("\n")) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (m) {
      cur = { path: m[2], lines: [line], added: [], isNew: false };
      files.push(cur);
      continue;
    }
    if (!cur) continue;
    cur.lines.push(line);
    if (line.startsWith("new file mode")) cur.isNew = true;
    else if (line.startsWith("+") && !line.startsWith("+++")) cur.added.push(line.slice(1));
  }
  return files.map(({ lines, ...f }) => ({ ...f, diff: lines.join("\n") }));
}

const clipText = (text, max) => (text.length <= max ? text : `${text.slice(0, max)}\n... (${text.length - max} more characters not shown)`);

/**
 * Records one pending update per knowledge-graph page an applied change
 * touched, each carrying the change's code diff for the user to review.
 * Returns the records.
 */
export function recordAppliedChange(change, patch) {
  const top = realpathSync(change.repo);
  const roots = graphRoots(top);
  if (!roots.length) return [];
  const files = splitPatch(patch);
  const docOf = (f) => f.path.endsWith(".md") && roots.some((r) => join(top, f.path).startsWith(r + sep));
  const docs = files.filter(docOf);
  if (!docs.length) return [];
  const code = files.filter((f) => !docOf(f));
  const codeDiff = clipText(code.map((f) => f.diff).join("\n"), 200_000);
  const applied = new Date().toISOString();
  return docs.map((f) => {
    let file = join(top, f.path);
    try {
      file = realpathSync(file);
    } catch {
      // deleted by the change; nothing to highlight, but the record says it happened
    }
    return addUpdate({
      changeId: change.id,
      task: change.task,
      repo: top,
      file,
      page: f.path,
      applied,
      isNew: f.isNew,
      added: [...new Set(f.added.map((l) => l.trim()).filter(Boolean))],
      pageDiff: clipText(f.diff, 60_000),
      codeDiff,
      codeFiles: code.map((c) => c.path),
    });
  });
}
