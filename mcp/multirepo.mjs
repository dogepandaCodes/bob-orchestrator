import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

/**
 * A workspace is either inside one git repository, or a plain folder whose
 * subfolders are git checkouts meant to be worked on side by side (a product
 * and the service it calls, cloned next to each other): a multi-repo
 * workspace. There each repository keeps its own git state; a change cuts a
 * worktree of every one of them (changes.mjs), the git tools take the
 * repository's folder name (gitops.mjs), and each one's knowledge graph is
 * found as if it were opened alone (knowledge.mjs).
 *
 * Only the folder's own subfolders count, not deeper ones: hidden folders and
 * symlinks are left out (a symlink could lead outside the folder, and Bob
 * checks paths, not where they resolve). At most MAX_REPOS, by name.
 */
export const MAX_REPOS = 16;

/** The repository's top level, or null when `dir` is not inside one. */
export function repoTop(dir) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

/** The git checkouts directly inside `dir`, by name: [{ name, path }], path real. */
export function childRepos(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const path = join(dir, e.name);
    // A .git folder, or the .git file of a worktree or a submodule's checkout.
    if (!existsSync(join(path, ".git"))) continue;
    try {
      out.push({ name: e.name, path: realpathSync(path) });
    } catch {
      // gone since it was listed
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).slice(0, MAX_REPOS);
}

/**
 * The repositories of a multi-repo workspace at `dir`, or null when `dir` is
 * inside a git repository itself, or holds none.
 */
export function workspaceRepos(dir) {
  if (repoTop(dir) !== null) return null;
  const repos = childRepos(dir);
  return repos.length ? repos : null;
}

/**
 * The folder `name` names in a multi-repo workspace: one of its repositories
 * by folder name, with a trailing slash or ./ allowed. → { name, path } or null.
 */
export function findRepo(repos, name) {
  const want = String(name ?? "").trim().replace(/^\.\/+/, "").replace(/\/+$/, "");
  return repos.find((r) => r.name === want) ?? null;
}
