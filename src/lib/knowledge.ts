/**
 * The repo's knowledge graph, as dev mode's knowledge graph pane shows it: folders
 * and pages from each overview.md, read by the server (mcp/knowledge.mjs).
 * Paths are relative to the repo, with forward slashes.
 */
export interface KnowledgeNode {
  kind: "folder" | "page";
  path: string;
  title: string;
  /** Folders: the line under the overview's heading. */
  description?: string;
  keywords?: string;
  summary?: string;
  /** Listed in an overview, but the file isn't there. */
  missing?: boolean;
  /** Updates from applied changes still waiting for the user's approval (a folder sums its pages). */
  pending?: number;
  /** A top folder: another repository's component in a shared docs submodule. */
  other?: boolean;
  /** A top folder: the repo's own graph, one it uses (pac uses cuf), or another component. */
  role?: "own" | "used" | "other";
  /** A top folder: its folder relative to the repo, what a pin names. */
  root?: string;
  /** A top folder: why it has its role. */
  why?: string;
  /** A top folder: the user's pin, when there is one (true: used, false: other). */
  pinned?: boolean;
  /** A top folder in a multi-repo workspace: the repository it belongs to, by folder name. */
  repo?: string;
  children?: KnowledgeNode[];
}

/** A docs submodule and the commit its pages are from. */
export interface KnowledgeSource {
  path: string;
  commit: string;
  date: string;
  /** The commit the repository pins, when it differs from the checked-out one it is still shown. */
  pinned: string | null;
  /** Commits its origin branch has beyond the checked-out one, as of its last fetch. */
  behind: number;
  branch: string;
}

export interface KnowledgeGraphs {
  repo: string;
  graphs: KnowledgeNode[];
  /** The graph had more nodes than the server lists. */
  truncated: boolean;
  /** Pending updates across every graph. */
  pending: number;
  sources: KnowledgeSource[];
  /** What the user should know about the docs: a submodule being fetched, not checked out, or behind. */
  notes: KnowledgeNote[];
  /** A multi-repo workspace: its git repositories, by folder name, each searched for graphs as if opened alone. */
  repos?: string[];
}

export interface KnowledgeNote {
  /** Names the situation (behind:<path>:<commit>, …): dismissed, a note stays away until its key changes. */
  key: string;
  text: string;
  /** A fetch of the submodule is running: the note clears itself, and the pane checks often. */
  fetching?: boolean;
}

/** One applied change's update to one page, highlighted until the user approves it. */
export interface KnowledgeUpdate {
  id: string;
  changeId: string;
  task: string;
  applied: string;
  /** The change created the page. */
  isNew: boolean;
  /** The lines the change added to the page, trimmed: what the page highlights. */
  added: string[];
  pageDiff: string;
  /** The change's diff for every file outside the knowledge graph. */
  codeDiff: string;
  /** The paths of the files the change touched outside the knowledge graph. */
  codeFiles: string[];
}

export interface KnowledgePage {
  path: string;
  text: string;
  updates: KnowledgeUpdate[];
}

const API = "/bob-api";

async function parse<T>(res: Response): Promise<T> {
  const body = await res.json().catch((e) => {
    // A request cancelled while its body streams is a cancel, not a missing bridge.
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    return null;
  });
  if (!res.ok) throw new Error(body?.error ?? `Bob bridge ${res.status}`);
  if (!body || typeof body !== "object") throw new Error("The Bob bridge isn't running — it lives in the dev server.");
  return body as T;
}

export const loadKnowledge = (repo: string, signal?: AbortSignal) =>
  fetch(`${API}/knowledge?repo=${encodeURIComponent(repo)}`, { signal }).then((r) => parse<KnowledgeGraphs>(r));

export const readKnowledgePage = (repo: string, path: string, signal?: AbortSignal) =>
  fetch(`${API}/knowledge/read`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo, path }),
    signal,
  }).then((r) => parse<KnowledgePage>(r));

/** Approves one update by id, or every pending update in the repo. */
export const approveKnowledge = (repo: string, id?: string) =>
  fetch(`${API}/knowledge/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo, ...(id ? { id } : {}) }),
  }).then((r) => parse<KnowledgeGraphs & { approved: number }>(r));

/** Pins a graph as one the repo uses (true), moves it to the other components (false), or clears the pin (null). */
export const pinKnowledge = (repo: string, root: string, value: boolean | null) =>
  fetch(`${API}/knowledge/pin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ repo, root, value }),
  }).then((r) => parse<KnowledgeGraphs>(r));

/** `from`'s folder joined with a relative link: ("a/b/c.md", "../d.md") -> "a/d.md". */
export function resolveLink(from: string, link: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const seg of link.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/** Every page under a node, with the folder titles above it. */
export function flattenPages(node: KnowledgeNode, trail: string[] = []): { page: KnowledgeNode; trail: string[] }[] {
  if (node.kind === "page") return [{ page: node, trail }];
  const here = [...trail, node.title];
  return (node.children ?? []).flatMap((c) => flattenPages(c, here));
}
