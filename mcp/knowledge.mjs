import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { isForbiddenPath } from "./redact.mjs";
import { addUpdate, pendingUpdates } from "./kgupdates.mjs";

/**
 * The repo's knowledge graph, for dev mode's knowledge graph pane: code-traced
 * documentation in a fixed shape. Every folder has an overview.md that lists
 * its pages and subfolders as `- [keywords](target.md) -- summary`; every page
 * opens with `<!-- title: … -->`, `<!-- keywords: … -->` and `<!-- summary: … -->`;
 * a graph's root also holds master_doc_plan.md.
 *
 * A root is found two ways:
 *   - a folder holding both overview.md and master_doc_plan.md;
 *   - a link to `<folder>/overview.md` in the repo's AGENTS.md, where a docs
 *     repository keeps its Documentation Index.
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
      // A folder's own index pointing at itself, a cycle, or too deep: nothing new to show.
      if (dirname(real) === dir || depth >= MAX_TREE_DEPTH || state.folders.has(dirname(real))) continue;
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

/** Folders whose overview.md the repo's AGENTS.md links to. */
function indexedRoots(repo) {
  const agents = join(repo, "AGENTS.md");
  if (!existsSync(agents)) return [];
  let text = "";
  try {
    text = readFileSync(agents, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const m of text.matchAll(/\]\(([^)\s#]+\/overview\.md)\)/g)) {
    const real = realInside(repo, resolve(repo, m[1]));
    if (real) out.push(dirname(real));
  }
  return out;
}

/** The folders where the repo's knowledge graphs start, shortest path first. */
export function graphRoots(repoPath) {
  const repo = realpathSync(repoPath);
  return [...new Set([...scanRoots(repo), ...indexedRoots(repo)])]
    .filter((root) => existsSync(join(root, "overview.md")))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
}

/** Every knowledge graph in `repo`, each as a tree of folders and pages. */
export function knowledgeGraphs(repoPath) {
  const repo = realpathSync(repoPath);
  const roots = graphRoots(repo);
  const pending = new Map();
  for (const u of pendingUpdates(repo)) pending.set(u.file, (pending.get(u.file) ?? 0) + 1);
  const state = { nodes: 0, truncated: false, folders: new Set(), pending };
  const graphs = [];
  for (const root of roots) {
    // A root another graph already reaches is shown there, not twice.
    if (state.folders.has(root) || !existsSync(join(root, "overview.md"))) continue;
    graphs.push(folderNode(repo, root, 0, state));
    if (state.nodes >= MAX_NODES) {
      state.truncated = true;
      break;
    }
  }
  return { repo, graphs, truncated: state.truncated, pending: graphs.reduce((n, g) => n + (g.pending ?? 0), 0) };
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

/** The graph as the orchestrator reads it first: every folder and page, with its summary. */
export function knowledgeIndexText(repoPath) {
  const { repo, graphs } = knowledgeGraphs(repoPath);
  if (!graphs.length) return `No knowledge graph in ${repo}: no folder holds overview.md with master_doc_plan.md, and AGENTS.md links to none.`;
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
  for (const g of graphs) {
    lines.push(`# ${g.title} (${g.path})${g.description ? `\n${g.description}` : ""}`);
    walk(g, 0);
  }
  if (entries > MAX_INDEX_ENTRIES) lines.push(`(Only the first ${MAX_INDEX_ENTRIES} entries are listed; read a folder's overview.md for the rest.)`);
  return [
    `Knowledge graph of ${repo}: code-traced documentation. Read the pages a task touches with read_knowledge and a path; the code wins where they disagree.`,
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
 * page update. Null when the repo has no graph.
 */
export function knowledgeCoverage(repoTop, files) {
  const top = realpathSync(repoTop);
  const roots = graphRoots(top);
  if (!roots.length) return null;
  const inGraph = (f) => f.endsWith(".md") && roots.some((r) => join(top, f).startsWith(r + sep));
  const updated = files.filter(inGraph);
  const code = files.filter((f) => !inGraph(f));
  const rules = roots.flatMap(planMapping);
  const folders = [...new Set(code.flatMap((f) => rules.filter((r) => matches(f, r.pattern)).map((r) => r.folder)))];
  const stale = folders.filter((folder) => !updated.some((f) => join(top, f).startsWith(folder + sep)));
  return {
    roots: roots.map((r) => posix(relative(top, r)) || "."),
    updated,
    stale: stale.map((f) => posix(relative(top, f))),
  };
}

/** The coverage as one line for the implementer's result and the reviewer's prompt. */
export function coverageText(cov) {
  if (!cov) return "";
  const parts = [`Knowledge graph (${cov.roots.join(", ")}):`];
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
