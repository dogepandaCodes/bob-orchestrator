import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

/**
 * Knowledge-graph updates waiting for the user's review. When a change is
 * applied, every knowledge-graph page it touched gets one record here: the
 * page's own diff, the lines it added (what the page highlights), and the
 * change's code diff (what the user reviews beside the page). The highlight
 * stays until the user approves the record, one at a time or all at once.
 *
 *   ~/.orchestrator/kg-updates/<id>.json
 *
 * On disk rather than in memory, so every copy of the server sees the same
 * records, like the changes themselves.
 */
const HOME = process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator");
const DIR = join(HOME, "kg-updates");
const ID = /^k[a-z0-9]{6,24}$/;

const refuse = (message) => Object.assign(new Error(message), { code: -32602 });

function save(record) {
  mkdirSync(DIR, { recursive: true });
  const file = join(DIR, `${record.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, file);
  return record;
}

export function addUpdate(fields) {
  const id = `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return save({ id, status: "pending", created: new Date().toISOString(), ...fields });
}

function all() {
  let files = [];
  try {
    files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  return files
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(DIR, f), "utf8"));
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** Pending records whose page lies inside `repo` (a real path), oldest first. */
export function pendingUpdates(repo) {
  return all()
    .filter((r) => r.status === "pending" && typeof r.file === "string" && (r.file === repo || r.file.startsWith(repo + sep)))
    .sort((a, b) => String(a.created).localeCompare(String(b.created)));
}

/** Approves one record by id, or every pending one inside `repo`. Returns how many. */
export function approveUpdates({ id, repo }) {
  const now = new Date().toISOString();
  if (id !== undefined) {
    if (!ID.test(String(id))) throw refuse(`No such knowledge update: ${id}`);
    const record = all().find((r) => r.id === id);
    if (!record) throw refuse(`No such knowledge update: ${id}`);
    if (record.status !== "pending") return 0;
    save({ ...record, status: "approved", approved: now });
    return 1;
  }
  const pending = pendingUpdates(repo);
  for (const r of pending) save({ ...r, status: "approved", approved: now });
  return pending.length;
}
