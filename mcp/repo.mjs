import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { isForbiddenPath } from "./redact.mjs";
import { bobAvailable, runBob } from "./bob.mjs";
import { ROLES, checkEvidence, installRoles, maxTurnsFlag, parseReport, renderReport, timeCap, turnCap } from "./roles.mjs";
import { applyChange, changeHead, changeSubmodules, commitRound, createChange, diffChange, discardChange, openChange, repoTop, strayFiles, updateChange } from "./changes.mjs";
import { workspaceRepos } from "./multirepo.mjs";
import { repoRoot } from "./workspace.mjs";
import { rolesUseSkills } from "./settings.mjs";
import { PanesGone, panesWorkspace, runInPane } from "./panes.mjs";
import { coverageText, knowledgeCoverage, knowledgeIndexText, ownGraphRoots, readKnowledgePage, usedGraphRoots } from "./knowledge.mjs";
import { implementerKnowledgeNote } from "./playbook.mjs";
import { grantNote, parseGrants } from "./outside.mjs";
import { callOrigin } from "./progress.mjs";
import { GIT_TOOLS, GIT_TOOL_NAMES, runGitTool } from "./gitops.mjs";

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", ".cache", ".vite", "coverage", ".figma",
]);
const SOURCE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|java|php|rs)$/i;
const MAX_FILES = 4000;
const MAX_BYTES = 400_000;


/* ----------------------------------------------------------------- scanning */

function* walk(root, dir = root, depth = 0) {
  if (depth > 12) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    if (entry.isDirectory() && entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    const rel = relative(root, full).split(sep).join("/");
    if (isForbiddenPath(rel)) continue;
    if (entry.isDirectory()) {
      yield* walk(root, full, depth + 1);
    } else if (SOURCE_EXT.test(entry.name)) {
      yield { full, rel };
    }
  }
}

function sourceFiles() {
  const out = [];
  for (const file of walk(repoRoot())) {
    out.push(file);
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

function read(file) {
  try {
    if (statSync(file.full).size > MAX_BYTES) return "";
    return readFileSync(file.full, "utf8");
  } catch {
    return "";
  }
}

// Heuristic, and deliberately so — these are the shapes that actually appear
// in source. A miss is better than a fabricated contract.
const CALLER = /(?:fetch|axios(?:\.\w+)?|request|httpClient\.\w+)\(\s*[`'"]([^`'"]{1,200})[`'"]/g;
const DEFINITION = /\b(?:app|router|server|api)\.(get|post|put|patch|delete|all)\(\s*[`'"]([^`'"]{1,200})[`'"]/gi;

/**
 * Source rarely contains a literal URL. `fetch(`${BASE}/messages`)` is the norm,
 * so collapse interpolations: a leading one means the path is what follows it,
 * an inner one is a path parameter.
 *
 *   `${BASE}/messages`     -> /messages
 *   `/api/users/${id}`     -> /api/users/{}
 *   "https://host/v1"      -> unchanged
 */
function normalizeUrl(raw) {
  const MARK = "\u0000";
  let url = raw.replace(/\$\{[^}]*\}/g, MARK).replace(/^\u0000+/, "");
  url = url.replace(/\u0000/g, "{}");
  // A route is a path — drop the query and fragment, or `?alt=sse` disqualifies
  // an otherwise perfectly ordinary endpoint.
  return url.split(/[?#]/)[0];
}

function looksLikeRoute(url) {
  return /^\/[A-Za-z0-9._\-/:{}[\]]*$/.test(url) || /^https?:\/\//.test(url);
}

/** route -> { methods, callers, definitions } */
function index() {
  const routes = new Map();
  const touch = (route) => {
    if (!routes.has(route)) {
      routes.set(route, { route, methods: new Set(), callers: new Set(), definitions: new Set() });
    }
    return routes.get(route);
  };

  for (const file of sourceFiles()) {
    const src = read(file);
    if (!src) continue;

    for (const m of src.matchAll(CALLER)) {
      const url = normalizeUrl(m[1]);
      if (!looksLikeRoute(url)) continue;
      touch(url).callers.add(file.rel);
    }
    for (const m of src.matchAll(DEFINITION)) {
      const entry = touch(normalizeUrl(m[2]));
      entry.methods.add(m[1].toUpperCase());
      entry.definitions.add(file.rel);
    }
  }
  return routes;
}

const shape = (entry) => ({
  route: entry.route,
  methods: [...entry.methods],
  callers: [...entry.callers],
  definitions: [...entry.definitions],
});

/* ------------------------------------------------------------------- tools */

/** read_outside, on each Bob tool: what that one run may read outside its workspace (outside.mjs). */
const readOutside = (where) => ({
  type: "array",
  items: { type: "string" },
  maxItems: 20,
  description:
    `Folders or files outside ${where} that this run may read, absolute or starting with ~/: an installed package, another checkout, a config file. ` +
    "Bob is refused every other read outside it, every write there, and credential stores even if listed. " +
    "Honoured in dev mode's panes; a run without them can't read outside at all.",
});

export const TOOLS = [
  {
    name: "list_endpoints",
    title: "List HTTP endpoints",
    description:
      "Every HTTP route found in the repo, with the methods it is served with, the files that define it, and the files that call it. Source-derived, so it reflects the code as written rather than documentation.",
    inputSchema: { type: "object", additionalProperties: false },
  },
  {
    name: "get_endpoint_contract",
    title: "Get one endpoint's contract",
    description:
      "What a specific route expects and returns, plus its definition sites and callers. Use this instead of guessing a request shape from a component.",
    inputSchema: {
      type: "object",
      properties: { route: { type: "string", description: 'Route path, e.g. "/api/login"' } },
      required: ["route"],
      additionalProperties: false,
    },
  },
  {
    name: "search_endpoints",
    title: "Search endpoints",
    description: "Routes whose path, definition file or calling file matches a keyword.",
    inputSchema: {
      type: "object",
      properties: { keyword: { type: "string", description: "Substring to match" } },
      required: ["keyword"],
      additionalProperties: false,
    },
  },
  {
    name: "diff_route",
    title: "Diff two routes",
    description:
      "Compares two routes' methods and callers — the migration case: what changed between an old path and its replacement.",
    inputSchema: {
      type: "object",
      properties: {
        old: { type: "string", description: "Existing route path" },
        next: { type: "string", description: "Replacement route path" },
      },
      required: ["old", "next"],
      additionalProperties: false,
    },
  },
  {
    name: "read_knowledge",
    title: "Read the knowledge graph",
    description:
      "The repository's knowledge graph: code-traced documentation, a folder per topic with an overview.md index. " +
      "Without a path: the index of every folder and page with its summary — read it before planning. " +
      "With a path from the index: that page. Name the relevant pages in teammates' tasks so they start from them. The code wins where a page disagrees.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "A page path from the index, e.g. docs/orchestrator/changes/apply.md" } },
      additionalProperties: false,
    },
  },
  {
    name: "delegate",
    title: "Delegate to a Bob agent",
    description:
      "Hand one self-contained task to a Bob agent working read-only in the user's repository. Roles: " +
      "explorer — finds and explains code: where something lives, how it works, an endpoint's contract, its callers; " +
      "verifier — skeptically checks claims about the code and rules each confirmed, refuted or unclear (use it when a claim matters or two answers disagree). " +
      "Several delegate calls in one turn run in parallel, so split independent questions instead of asking one broad one. " +
      "Every citation in the answer is checked against the code by the server; ones marked [quote not found…] or [file not found] did not hold up. " +
      "Each call takes 15–60 s. The result carries a task_id: pass it as follow_up to ask that same agent more without it re-reading everything. " +
      "A role that reaches its turn limit reports its task_id in the error: continue it with follow_up rather than starting over. " +
      "The agent reads only inside the repository; to let it read something else on this machine, list it in read_outside.",
    inputSchema: {
      type: "object",
      properties: {
        role: { type: "string", enum: ["explorer", "verifier"], description: "Which agent" },
        task: {
          type: "string",
          description:
            "Self-contained — the agent does not see this conversation. Name files, routes or symbols you already know. For the verifier, list the claims to check.",
        },
        follow_up: { type: "string", description: "A task_id from an earlier delegate result, to continue that agent" },
        read_outside: readOutside("the repository"),
      },
      required: ["role", "task"],
      additionalProperties: false,
    },
  },
  {
    name: "implement_change",
    title: "Implement a code change",
    description:
      "A Bob Implementer makes a code change in an isolated copy of the user's repository (a git worktree cut from their current working state). " +
      "The user's own files are not touched: you get back a change_id, the Implementer's summary and the changed files with their line counts, plus the diff when it is short (read more with show_change). It reaches their files only through apply_change, after review_change approves it. " +
      "The Implementer cannot run commands or tests. Without change_id this starts a new change; with change_id the same Implementer revises that change — " +
      "pass the reviewer's blocker and major issues as the task. Always follow with review_change. Takes 1–5 minutes. " +
      "If the implementer reaches its turn limit, its edits and its agent are kept: call implement_change with the same change_id to let it continue.",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description:
            "For a new change: exactly what to change and why, with files and constraints. For a revision: the issues to address.",
        },
        change_id: { type: "string", description: "Revise this existing change instead of starting a new one" },
        read_outside: readOutside("the change's worktree (a full copy of the repository)"),
      },
      required: ["task"],
      additionalProperties: false,
    },
  },
  {
    name: "review_change",
    title: "Review a change",
    description:
      "An independent Bob Reviewer critiques a change made by implement_change against its task: correctness, callers and contracts, scope, fit with the codebase, safety, tests. " +
      "Returns approve or changes_requested with issues by severity (blocker, major, minor), each cited and checked against the code. " +
      "When changes are requested, send the blocker and major issues back with implement_change and the same change_id, then review again, until it is approved. Then apply it with apply_change. " +
      "The same Reviewer is resumed on later rounds, so it checks whether its earlier issues were addressed.",
    inputSchema: {
      type: "object",
      properties: {
        change_id: { type: "string", description: "From implement_change" },
        focus: { type: "string", description: "Optional: something specific to scrutinise" },
        read_outside: readOutside("the change's worktree (a full copy of the repository)"),
      },
      required: ["change_id"],
      additionalProperties: false,
    },
  },
  {
    name: "apply_change",
    title: "Apply an approved change",
    description:
      "Writes a change into the user's repository as uncommitted edits, for them to read and commit. Call it as soon as review_change approves the change. " +
      "Only a change whose latest review approved exactly its current version can be applied: one revised after its approval needs reviewing again. " +
      "If the user's own files changed in the same places since the change was made, it no longer applies cleanly; tell the user, who can merge it by hand from the app.",
    inputSchema: {
      type: "object",
      properties: {
        change_id: { type: "string", description: "From implement_change, approved by review_change" },
      },
      required: ["change_id"],
      additionalProperties: false,
    },
  },
  {
    name: "show_change",
    title: "Show a change's diff",
    description:
      "The diff of an open change made by implement_change: the files you name (paths as implement_change listed them), or the whole change. " +
      "implement_change returns the Implementer's summary and the changed files, not a long diff, so your context stays on leading; " +
      "call this when you need the code itself, such as to answer the user about a detail or to settle a disagreement between the Implementer and the Reviewer. " +
      "A long diff comes in parts: pass part to read the next one. Instant, and no Bob agent runs.",
    inputSchema: {
      type: "object",
      properties: {
        change_id: { type: "string", description: "From implement_change" },
        files: { type: "array", items: { type: "string" }, description: "Optional: only these files' diff" },
        part: { type: "integer", minimum: 1, description: "Optional: which part of a long diff, from 1" },
      },
      required: ["change_id"],
      additionalProperties: false,
    },
  },
];

const BOB_TOOLS = new Set(["delegate", "implement_change", "review_change", "apply_change"]);
const CHANGE_TOOLS = new Set(["implement_change", "review_change", "apply_change", "show_change"]);

// Not cached: the repo can change at runtime, and so can whether it is under git.
// A multi-repo workspace (a folder of git checkouts side by side) holds changes too.
const repoIsGit = () => repoTop(repoRoot()) !== null || workspaceRepos(repoRoot()) !== null;

/** Bob's tools only where Bob can answer, and changes and git only where git can hold them. */
export function listTools() {
  const git = repoIsGit();
  return [...TOOLS, ...GIT_TOOLS].filter(
    (t) => (!BOB_TOOLS.has(t.name) || bobAvailable()) && ((!CHANGE_TOOLS.has(t.name) && !GIT_TOOL_NAMES.has(t.name)) || git),
  );
}

// How the orchestrator leads the team: the MCP server's instructions, and the
// web app's system prompt.
export { PLAYBOOK } from "./playbook.mjs";

function findRoute(routes, route) {
  if (routes.has(route)) return routes.get(route);
  const needle = route.toLowerCase();
  for (const [key, value] of routes) {
    if (key.toLowerCase().endsWith(needle) || key.toLowerCase().includes(needle)) return value;
  }
  return null;
}

const SCANNER = { source: "scanner" };
const TASK_ID = /^[A-Za-z0-9-]{8,64}$/;
const MAX_DIFF_CHARS = 60_000;

const clip = (text, max) =>
  text.length <= max ? text : `${text.slice(0, max)}\n… (${text.length - max} more characters not shown)`;

// What implement_change returns to the team lead is the implementer's report
// and git's list of the changed files, not the diff: the lead's context is for
// leading, the reviewer reads every line, and the user sees the diff in the
// app. A diff this short is the clearest summary, so it comes along. More is
// a show_change call away. (A whole diff also overran Claude Code's 25,000-
// token cap on a tool result, which saves the rest to a file the lead, with no
// file tools, can't open.)
const INLINE_DIFF_CHARS = 6_000;
// One show_change answer: under the server's cap on any result.
const SHOW_PART_CHARS = 40_000;
const LISTED_FILES = 80;

/** git's own account of a change, file by file: what the implementer's summary is checked against. */
function changedFiles(diff, heading) {
  if (!diff.files.length) return `${heading}: no files changed.`;
  const lines = diff.files.slice(0, LISTED_FILES).map((f) => `- ${f.file} (+${f.insertions} −${f.deletions})`);
  if (diff.files.length > LISTED_FILES) lines.push(`- … and ${diff.files.length - LISTED_FILES} more`);
  return `${heading}: ${diff.files.length} file(s), +${diff.insertions} −${diff.deletions}\n${lines.join("\n")}`;
}

/** The diff itself only when it is short; otherwise where to read it. */
function leadDiff(diff, changeId) {
  const patch = diff.patch.trim();
  if (!patch) return null;
  if (patch.length <= INLINE_DIFF_CHARS) return "```diff\n" + patch + "\n```";
  return (
    `The diff (${patch.length.toLocaleString("en-US")} characters) is left out to keep your context for leading: the reviewer is given all of it, and the user sees it in the app. ` +
    `To read the code itself, call show_change with change_id ${changeId} and the files you need.`
  );
}

/**
 * One role, run to a report the orchestrator can read. `readOutside`: what the
 * run may read outside its workspace. → { text, taskId, meta, report, note },
 * `note` a line for the result about reads outside the workspace, or "".
 */
async function runRole(role, { prompt, workspace, resume, signal, readOutside = [] }) {
  if (!bobAvailable()) throw new Error("Bob Shell isn't installed on this machine. The endpoint tools still work.");
  installRoles();
  // Dev mode: the role runs in its pane in the web app, in Bob's own UI.
  if (panesWorkspace()) {
    try {
      const res = await runInPane(role, { prompt: prompt + grantNote(readOutside), workspace, resume, readOutside, signal });
      return { ...res, report: parseReport(res.text), note: refusedNote(res.meta?.outside_reads) };
    } catch (e) {
      if (!(e instanceof PanesGone)) throw e;
      process.stderr.write(`[orchestrator] ${e.message} Running the ${role} without a pane.\n`);
    }
  }
  const spec = ROLES[role];
  const res = await runBob({
    prompt,
    mode: spec.mode,
    workspace,
    edit: spec.edit,
    skills: rolesUseSkills(),
    resume,
    maxTurns: maxTurnsFlag(),
    timeout: timeCap(),
    signal,
  });
  // A hidden run's Bob refuses every read outside its workspace itself.
  const note = readOutside.length ? "read_outside wasn't honoured: this run had no dev-mode pane, and Bob can't read outside its workspace without one." : "";
  return { ...res, report: parseReport(res.text), note };
}

/** What the orchestrator should know about a pane run's approval prompts: what Bob was refused. */
function refusedNote(outside) {
  const refused = [...new Set(outside?.refused ?? [])];
  if (!refused.length) return "";
  return (
    `Bob asked for these and was refused: ${refused.join("; ")}. ` +
    "For a read outside the workspace it needed, call again with that path in read_outside (writes there are never allowed)."
  );
}

const withNote = (text, note) => (note ? `${text}\n\n${note}` : text);

async function delegate(args, signal) {
  const role = String(args.role ?? "");
  if (role !== "explorer" && role !== "verifier") {
    throw Object.assign(new Error("role must be explorer or verifier"), { code: -32602 });
  }
  const task = String(args.task ?? "").trim();
  if (!task) throw new Error("task is required");
  const resume = args.follow_up ? String(args.follow_up) : undefined;
  if (resume && !TASK_ID.test(resume)) throw new Error("follow_up must be a task_id from an earlier delegate result");
  const grants = parseGrants(args.read_outside);

  const workspace = repoRoot();
  let res;
  try {
    res = await runRole(role, { prompt: task, workspace, resume, signal, readOutside: grants });
  } catch (e) {
    if (e?.turnLimit && e.taskId) {
      throw new Error(
        `The ${role} reached its turn limit${turnCap() ? ` (${turnCap()} turns)` : ""} before reporting. Its task_id is ${e.taskId}: ` +
          `call delegate again with follow_up ${e.taskId} (and, if you can, a narrower ask) so the same agent continues with what it has already read.`,
      );
    }
    throw e;
  }
  const evidence = checkEvidence(res.report.data, workspace, grants);
  return {
    text: withNote(renderReport(role, res.report, { task_id: res.taskId }), res.note),
    meta: { ...res.meta, role, task_id: res.taskId, ...evidence },
  };
}

async function implementChange(args, signal) {
  const task = String(args.task ?? "").trim();
  if (!task) throw new Error("task is required");
  const grants = parseGrants(args.read_outside);
  const revising = Boolean(args.change_id);
  // A revision keeps the origin the change was made with.
  let change = revising ? openChange(String(args.change_id)) : await createChange(repoRoot(), task, callOrigin());
  const round = change.rounds.length + 1;

  // A repo with a knowledge graph keeps it true: the implementer updates its own pages in the same change.
  let roots = [];
  let used = [];
  try {
    roots = ownGraphRoots(change.repo).map((r) => relative(change.repo, r) || ".");
    used = usedGraphRoots(change.repo).map((r) => relative(change.repo, r));
  } catch {
    // no graph
  }
  const knowledge = roots.length ? `\n\n${implementerKnowledgeNote(roots, changeSubmodules(change), used)}` : "";
  // A multi-repo workspace: the repositories side by side, each its own git repository.
  const names = (change.repos ?? []).map((r) => r.path);
  const copy = names.length
    ? `This workspace is an isolated copy of the user's workspace: ${names.length} git repositories side by side (${names.join(", ")}), each in its own folder. ` +
      "Make the change here, in whichever of them it needs; only files inside those folders are part of it. It is reviewed before it reaches the user's files."
    : "This workspace is an isolated copy of the user's repository. Make the change here; it is reviewed before it reaches the user's files.";
  const stopped = revising && change.rounds.at(-1)?.stopped;
  const prompt = stopped
    ? `You reached your turn limit before finishing. Continue the same task in the same workspace from where you stopped; your earlier edits are still there.\n\n${task}`
    : revising
    ? `Feedback on your change, round ${round}. Address it in the same workspace:\n\n${task}${roots.length ? "\n\nKeep the knowledge graph's pages in step with your edits." : ""}`
    : `Task:\n${task}\n\n${copy}${knowledge}`;
  let res;
  try {
    res = await runRole("implementer", { prompt, workspace: change.workspace, resume: change.implementerTask, signal, readOutside: grants });
  } catch (e) {
    // Out of turns is not out of work: keep its edits and its Bob task, so the
    // same agent can carry on with everything it has read.
    if (e?.turnLimit) return stoppedRound(change, { round, revising, task, taskId: e.taskId });
    // A first round that failed any other way leaves nothing worth keeping.
    if (!revising) await discardChange(change.id).catch(() => {});
    throw e;
  }
  await commitRound(change, round);
  const diff = await diffChange(change);
  change = updateChange(change, {
    implementerTask: res.taskId,
    rounds: [
      ...change.rounds,
      { round, at: new Date().toISOString(), feedback: revising ? task : null, summary: res.report.data?.summary ?? null },
    ],
  });

  const coverage = coverageText(safeCoverage(change, diff));
  const shown = leadDiff(diff, change.id);
  const stray = strayNote(change);
  const text = [
    renderReport("implementer", res.report, { change_id: change.id, round }),
    ...(coverage ? [coverage] : []),
    changedFiles(diff, "Changed against the user's working state, as git records it"),
    ...(stray ? [stray] : []),
    ...(shown ? [shown] : []),
    diff.patch.trim()
      ? `Next: review_change with change_id ${change.id}. The user's files are untouched until the reviewer approves it and you apply it with apply_change.`
      : "The Implementer changed nothing; read its notes above.",
    ...(res.note ? [res.note] : []),
  ].join("\n\n");
  return {
    text,
    meta: {
      ...res.meta,
      role: "implementer",
      change_id: change.id,
      round,
      files: diff.files.length,
      insertions: diff.insertions,
      deletions: diff.deletions,
    },
  };
}

/** What a change's workspace is a copy of, for the reviewer. */
const copyOf = (change) =>
  change.repos
    ? `an isolated copy of the user's workspace, its git repositories side by side: ${change.repos.map((r) => r.path).join(", ")}`
    : "an isolated copy of the repository";

/** Files a multi-repo change's Implementer left outside every repository, which no apply carries: a line saying so, or "". */
function strayNote(change) {
  const stray = strayFiles(change);
  if (!stray.length) return "";
  const names = change.repos.map((r) => `${r.path}/`).join(", ");
  return `Not part of the change: ${stray.slice(0, 10).join(", ")}${stray.length > 10 ? ` and ${stray.length - 10} more` : ""}, left outside the repositories' folders (${names}). Only files inside one of them are applied; if they matter, ask the Implementer to put them in a repository.`;
}

/** An implementer round that ran out of turns: its edits committed, its agent kept for the next round. */
async function stoppedRound(change, { round, revising, task, taskId }) {
  await commitRound(change, round);
  const diff = await diffChange(change);
  change = updateChange(change, {
    implementerTask: taskId ?? change.implementerTask,
    rounds: [
      ...change.rounds,
      { round, at: new Date().toISOString(), feedback: revising ? task : null, summary: null, stopped: "turn limit" },
    ],
  });
  const coverage = coverageText(safeCoverage(change, diff));
  const shown = leadDiff(diff, change.id);
  const text = [
    `Role: implementer · change_id: ${change.id} · round: ${round}`,
    `The implementer reached its turn limit${turnCap() ? ` (${turnCap()} turns)` : ""} before it finished. Its edits so far are kept in this change, and so is its Bob task. ` +
      `Next: implement_change with change_id ${change.id} and a task such as "Continue from where you stopped" — the same agent carries on with everything it has read. ` +
      "Don't review or apply the change until a round finishes.",
    ...(coverage ? [coverage] : []),
    changedFiles(diff, "Changed so far, as git records it"),
    ...(shown ? [shown] : []),
  ].join("\n\n");
  return {
    text,
    meta: {
      source: "bob",
      role: "implementer",
      change_id: change.id,
      round,
      stopped: "turn_limit",
      task_id: taskId ?? null,
      files: diff.files.length,
      insertions: diff.insertions,
      deletions: diff.deletions,
    },
  };
}

async function reviewChange(args, signal) {
  const grants = parseGrants(args.read_outside);
  let change = openChange(String(args.change_id ?? ""));
  if (change.rounds.at(-1)?.stopped) {
    throw new Error(`Change ${change.id}'s last implementer round stopped at its turn limit before finishing. Continue it with implement_change and the same change_id first.`);
  }
  const diff = await diffChange(change);
  if (!diff.patch.trim()) throw new Error(`Change ${change.id} is empty — there is nothing to review.`);
  const round = change.rounds.length;
  const focus = args.focus ? `\n\nFocus especially on: ${String(args.focus)}` : "";
  const body = "```diff\n" + clip(diff.patch, MAX_DIFF_CHARS) + "\n```";
  // The revision may answer the orchestrator rather than this reviewer, so say
  // what the Implementer was actually asked — or it reads as unrequested scope.
  const feedback = change.rounds.at(-1)?.feedback;
  const coverage = coverageText(safeCoverage(change, diff));
  const docs = coverage
    ? `\n\n${coverage} Check that the knowledge-graph pages describing the changed code were updated and now match it, in the graph's format. A page that contradicts the changed code, or a mapped page left describing the old behavior, is a major issue.`
    : "";
  const prompt = change.reviewStopped
    ? `You reached your turn limit before giving your verdict. Finish reviewing the same change from where you stopped, then give your verdict. The diff, already applied in this workspace:\n\n${body}${focus}${docs}`
    : change.reviewerTask
    ? `The Implementer revised the change (round ${round})` +
      (feedback ? ` in response to this feedback from the orchestrator:\n\n${feedback}\n\n` : ". ") +
      `Review the whole change again, and check that each of your earlier issues was addressed. The updated diff, already applied in this workspace:\n\n${body}${focus}${docs}`
    : `The task the change was made for:\n${change.task}\n\nThe diff, already applied in this workspace (${copyOf(change)}):\n\n${body}${focus}${docs}`;

  // The version under review, so an approval covers exactly this and nothing after.
  const head = await changeHead(change);
  let res;
  try {
    res = await runRole("reviewer", { prompt, workspace: change.workspace, resume: change.reviewerTask, signal, readOutside: grants });
  } catch (e) {
    if (e?.turnLimit) {
      updateChange(change, { reviewerTask: e.taskId ?? change.reviewerTask, reviewStopped: true });
      throw new Error(
        `The reviewer reached its turn limit${turnCap() ? ` (${turnCap()} turns)` : ""} before giving a verdict. Its Bob task is kept: ` +
          `call review_change with change_id ${change.id} again so the same reviewer finishes with what it has already read.`,
      );
    }
    throw e;
  }
  const evidence = checkEvidence(res.report.data, change.workspace, grants);
  const verdict = res.report.data?.verdict ?? null;
  const issues = Array.isArray(res.report.data?.issues) ? res.report.data.issues : [];
  const count = (s) => issues.filter((i) => i.severity === s).length;
  change = updateChange(change, {
    reviewerTask: res.taskId,
    reviewStopped: false,
    reviews: [
      ...change.reviews,
      { round, head, at: new Date().toISOString(), verdict, blocker: count("blocker"), major: count("major"), minor: count("minor") },
    ],
  });
  const next =
    verdict === "approve" && count("blocker") === 0
      ? `Approved. Next: apply_change with change_id ${change.id} writes it into the user's files.`
      : `Not approved yet. Next: implement_change with change_id ${change.id} and the blocker and major issues above, then review_change again.`;
  return {
    text: withNote(`${renderReport("reviewer", res.report, { change_id: change.id, round })}\n\n${next}`, res.note),
    meta: { ...res.meta, role: "reviewer", change_id: change.id, round, verdict, ...evidence },
  };
}

/** The change's knowledge-graph coverage, or null when there is no graph or it can't be read. */
function safeCoverage(change, diff) {
  try {
    return knowledgeCoverage(change.repo, diff.files.map((f) => f.file));
  } catch {
    return null;
  }
}

/**
 * Writes a change into the user's files — only the version the reviewer
 * approved. The approval is the gate: no review, a verdict other than approve,
 * or a revision since, and nothing is written.
 */
/**
 * show_change: an open change's diff, all of it or the named files', in parts
 * of at most SHOW_PART_CHARS cut at line ends. Read from the change's worktree
 * with git; no Bob agent runs.
 */
async function showChange(args) {
  let change;
  try {
    change = openChange(String(args.change_id ?? ""));
  } catch (e) {
    const gone = /already applied/.test(e.message) ? " Its worktree is gone: its edits are in the user's files now, uncommitted." : "";
    throw new Error(e.message + gone);
  }
  const asked = Array.isArray(args.files) ? args.files.map((f) => String(f).trim()).filter(Boolean) : [];
  const diff = await diffChange(change, asked);
  const patch = diff.patch.trim();
  const touched = (f) => diff.files.some((d) => d.file === f || d.file.startsWith(f.replace(/\/*$/, "/")));
  const missing = asked.filter((f) => !touched(f));
  if (!patch) {
    return {
      text: asked.length
        ? `Change ${change.id} doesn't change ${asked.join(", ")}. implement_change's result lists the files it does change.`
        : `Change ${change.id} changes no files yet.`,
      meta: { source: "git", change_id: change.id, files: 0 },
    };
  }
  const parts = splitParts(patch, SHOW_PART_CHARS);
  const part = Math.max(1, Math.floor(Number(args.part) || 1));
  if (part > parts.length) throw new Error(`That diff has ${parts.length} part(s); part ${part} doesn't exist.`);
  const text = [
    `Change ${change.id} · ${asked.length ? asked.join(", ") : "the whole change"} · ${diff.files.length} file(s), +${diff.insertions} −${diff.deletions}` +
      (parts.length > 1 ? ` · part ${part} of ${parts.length}` : ""),
    ...(missing.length ? [`Not changed by it: ${missing.join(", ")}.`] : []),
    "```diff\n" + parts[part - 1] + "\n```",
    ...(part < parts.length ? [`Next part: show_change with change_id ${change.id}${asked.length ? ", the same files" : ""} and part ${part + 1}.`] : []),
  ].join("\n\n");
  return { text, meta: { source: "git", change_id: change.id, files: diff.files.length, part, parts: parts.length } };
}

/** Text in parts of at most `max` characters, cut at line ends where it can be. */
function splitParts(text, max) {
  const parts = [];
  let rest = text;
  while (rest.length > max) {
    const nl = rest.lastIndexOf("\n", max);
    const cut = nl > 0 ? nl : max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(nl > 0 ? cut + 1 : cut);
  }
  parts.push(rest);
  return parts;
}

async function applyApproved(args) {
  const change = openChange(String(args.change_id ?? ""));
  if (change.rounds.at(-1)?.stopped) {
    throw new Error(`Change ${change.id}'s last implementer round stopped at its turn limit before finishing. Continue it with implement_change, then review it.`);
  }
  const review = change.reviews.at(-1);
  if (!review) {
    throw new Error(`Change ${change.id} hasn't been reviewed. Run review_change first: only an approved change can be applied.`);
  }
  if (review.verdict !== "approve" || review.blocker > 0) {
    throw new Error(
      `The reviewer's latest verdict on change ${change.id} is ${review.verdict ?? "unclear"}, not approve. ` +
        "Send its issues back with implement_change, then review_change again.",
    );
  }
  if (review.round !== change.rounds.length || !review.head || review.head !== (await changeHead(change))) {
    throw new Error(`Change ${change.id} changed after the reviewer approved it. Run review_change again before applying.`);
  }
  const applied = await applyChange(change.id);
  const files = applied.applied ?? [];
  return {
    text:
      `Applied change ${change.id} to ${applied.repo}: ${files.join(", ") || "no files"}. ` +
      "They are uncommitted edits in the user's checkout, for the user to read and commit." +
      (applied.merged?.length
        ? ` Lines near its edits had changed since it was made, so it was merged into the current ${applied.merged.join(", ")}; no line was changed both ways.`
        : "") +
      (applied.knowledgeUpdates
        ? ` ${applied.knowledgeUpdates} knowledge-graph page(s) it updated are highlighted in the knowledge graph until the user approves them.`
        : "") +
      (applied.inRepos ?? [])
        .map((r) => ` Its ${r.files.length} edit(s) under ${r.path}/ are in the user's checkout of the ${r.path} repository.`)
        .join("") +
      (applied.inRepos?.length
        ? ` Each repository is committed on its own: when the user asks, use the git tools with repository set to each one's folder name (${applied.inRepos.map((r) => `"${r.path}"`).join(", ")}): a branch, a commit, then a pull request in each.`
        : "") +
      (applied.inSubmodules ?? [])
        .map(
          (s) =>
            ` Its ${s.files.length} edit(s) under ${s.path}/ are in the user's checkout of the ${s.path} submodule, a separate repository. ` +
            `When the user asks to commit them, use the git tools with repository: "${s.path}" (a branch, a commit, then a pull request to ${s.path}).`,
        )
        .join(""),
    meta: { source: "git", change_id: change.id, round: change.rounds.length, change_status: "applied", files: files.length },
  };
}

/**
 * Resolves { text, meta }. meta.source says who answered — the trace shows it,
 * so a scanner answer is never passed off as Bob's.
 *
 * The listing tools stay on the scanner even with Bob present: they are
 * exhaustive, instant and free, where Bob would be a slow paraphrase of the same
 * facts. Bob earns its latency where reading code matters — contracts,
 * questions and changes.
 */
export async function runTool(name, args = {}, signal) {
  if (GIT_TOOL_NAMES.has(name)) return runGitTool(name, args, signal);
  const text = scan(name, args);
  if (text !== undefined) return { text, meta: SCANNER };

  switch (name) {
    case "get_endpoint_contract": {
      const route = String(args.route ?? "").trim();
      if (!route) throw new Error("route is required");
      const entry = findRoute(index(), route);
      const facts = entry
        ? contractFacts(shape(entry))
        : `The source scanner found no route matching "${route}" in ${repoRoot()}.`;
      if (!bobAvailable()) {
        return {
          text: entry
            ? `${facts}\n\nDerived by scanning source. Request and response shapes are not inferred —\nread the definition sites above for the authoritative contract.`
            : facts,
          meta: SCANNER,
        };
      }

      const sites = entry ? [...entry.definitions, ...entry.callers].slice(0, 8) : [];
      try {
        const bob = await delegate(
          {
            role: "explorer",
            task:
              `What is the exact request and response contract of the HTTP route ${route}? ` +
              "Cover the method, path and query parameters, request body, response body, auth, and error responses." +
              (sites.length ? ` Start from these files: ${sites.join(", ")}.` : ""),
          },
          signal,
        );
        return { text: `${facts}\n\nBob's reading of the contract:\n${bob.text}`, meta: bob.meta };
      } catch (e) {
        if (e?.name === "AbortError") throw e;
        // The scanner's facts are still worth returning — say why Bob is missing.
        return { text: `${facts}\n\n(Bob could not add the contract: ${e.message})`, meta: SCANNER };
      }
    }

    case "read_knowledge": {
      const path = String(args.path ?? "").trim();
      const text = path ? readKnowledgePage(repoRoot(), path).text : knowledgeIndexText(repoRoot());
      return { text: clip(text, MAX_DIFF_CHARS), meta: { source: "knowledge", ...(path ? { page: path } : {}) } };
    }

    case "delegate":
      return delegate(args, signal);

    case "implement_change":
      return implementChange(args, signal);

    case "review_change":
      return reviewChange(args, signal);

    case "apply_change":
      return applyApproved(args);

    case "show_change":
      return showChange(args);

    default:
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
  }
}

function contractFacts(r) {
  return [
    `Route: ${r.route}`,
    `Methods: ${r.methods.join("/") || "unknown (no server-side definition found)"}`,
    `Defined in: ${r.definitions.join(", ") || "(not found — may be served by another service)"}`,
    `Called from: ${r.callers.join(", ") || "(no callers found)"}`,
  ].join("\n");
}

/** The scanner-only tools; undefined for anything it does not answer. */
function scan(name, args) {
  switch (name) {
    case "list_endpoints": {
      const routes = [...index().values()].map(shape).sort((a, b) => a.route.localeCompare(b.route));
      if (routes.length === 0) return "No HTTP routes found in this repo.";
      return [
        `${routes.length} route(s) in ${repoRoot()}`,
        "",
        ...routes.map((r) => {
          const methods = r.methods.length ? r.methods.join("/") : "—";
          return `${methods}  ${r.route}\n   defined: ${r.definitions.join(", ") || "(not found in source)"}\n   called:  ${r.callers.join(", ") || "(no callers found)"}`;
        }),
      ].join("\n");
    }

    case "search_endpoints": {
      const keyword = String(args.keyword ?? "").trim().toLowerCase();
      if (!keyword) throw new Error("keyword is required");
      const hits = [...index().values()]
        .map(shape)
        .filter(
          (r) =>
            r.route.toLowerCase().includes(keyword) ||
            r.callers.some((f) => f.toLowerCase().includes(keyword)) ||
            r.definitions.some((f) => f.toLowerCase().includes(keyword)),
        );
      if (hits.length === 0) return `No endpoints match "${keyword}".`;
      return hits.map((r) => `${r.methods.join("/") || "—"}  ${r.route}  (${r.callers.length} caller(s))`).join("\n");
    }

    case "diff_route": {
      const routes = index();
      const a = findRoute(routes, String(args.old ?? ""));
      const b = findRoute(routes, String(args.next ?? ""));
      const describe = (entry, label) =>
        entry
          ? `${label}: ${entry.route}\n  methods: ${[...entry.methods].join("/") || "—"}\n  callers: ${[...entry.callers].join(", ") || "none"}`
          : `${label}: not found`;
      const onlyOld = a && b ? [...a.callers].filter((f) => !b.callers.has(f)) : [];
      return [
        describe(a, "old"),
        describe(b, "new"),
        "",
        onlyOld.length
          ? `Still calling the old route only: ${onlyOld.join(", ")}`
          : "No caller references the old route exclusively.",
      ].join("\n");
    }

    default:
      return undefined;
  }
}
