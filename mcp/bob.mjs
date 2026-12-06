import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { progress } from "./progress.mjs";
import { command, killTree, which } from "./which.mjs";

/**
 * Bob is a CLI, not an MCP server — this leg is process invocation (Bob Shell's
 * `bob run`) and has no protocol guarantees beyond its --format json result.
 */
export const bobBin = () => process.env.BOB_BIN || "bob";
const BOB_MAX_OUTPUT = 4 * 1024 * 1024;

// Each run is a full agent with its own model calls; past a few at once the
// machine and the bill both suffer, and Bob gains nothing from the crowd.
const MAX_PARALLEL = Math.max(1, Number(process.env.BOB_MAX_PARALLEL) || 3);

// Headless Bob pre-approves every tool it calls, so what a run may do has to be
// imposed from outside. A role's mode sets its ceiling; these flags are the
// hard boundary, and hold even when a repository shadows the role's slug with a
// mode of its own. Nothing executes, reaches other servers, switches mode (which
// could hop back to Agent and take the pre-approval with it) or delegates.
// Editing is the implementer's alone; skills only when the user allowed them.
// Dev mode's panes run Bob's own UI under the same flags (mcp/term/bobslot.mjs).
const NEVER = ["execute", "mcp", "mode", "subtask", "subagent", "workflow"];
export const boundary = (edit, skills) => [
  "--disable-tool-groups",
  [...(edit ? [] : ["edit"]), ...(skills ? [] : ["skill"]), ...NEVER].join(","),
  "--disable-mcp",
  "--disable-subagents",
];

export function bobAvailable() {
  const bin = process.env.BOB_BIN;
  if (bin) return existsSync(bin);
  // Walk PATH rather than shelling out: a subprocess here is slower. On Windows it finds npm's bob.cmd.
  return which("bob") !== null;
}

/** Bob Shell reads its key from the environment and fails fast without one. */
export const bobKeySet = () => Boolean(process.env.BOB_API_KEY);

let version = null;
export function bobVersion() {
  if (version || !bobAvailable()) return Promise.resolve(version);
  return new Promise((done) => {
    const run = command(bobBin(), ["--version"]);
    execFile(run.file, run.args, { timeout: 10_000, ...run.options }, (err, stdout) => {
      if (!err) version = String(stdout).trim().split("\n")[0] || null;
      done(version);
    });
  });
}

export const abortError = () => Object.assign(new Error("Cancelled"), { name: "AbortError" });

/** Bob stopped because the run used its --max-turns, not because something broke. */
export const isTurnLimit = (text, name) =>
  name === "MaxTurnsReachedError" || /task limit reached|max(imum)?\s+(configured\s+)?turns/i.test(String(text ?? ""));

/**
 * A failed run, carrying what a retry needs: the Bob task id (resuming it keeps
 * the agent's context) and whether it only ran out of turns.
 */
export const runError = (message, { taskId = null, turnLimit = false } = {}) => Object.assign(new Error(message), { taskId, turnLimit });
const lastLine = (text) =>
  String(text).trim().split("\n").filter(Boolean).pop()?.replace(/^Error:\s*/, "") ?? "";

/** The --format json result; tolerant of log lines printed ahead of it. */
function parseResult(stdout) {
  const candidates = [stdout.trim(), ...stdout.trim().split("\n").reverse()];
  for (const candidate of candidates) {
    if (!candidate.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed?.type === "result") return parsed;
    } catch {
      // not this one
    }
  }
  return null;
}

/**
 * Bob merges workspace modes over global ones, so a repository can define its
 * own `orch-explorer` and the run would take that persona instead of ours. The
 * flags above still bound what it may do, but the role would no longer be ours
 * — refuse rather than run someone else's prompt under our name.
 */
function shadowedRoles(workspace) {
  const files = [join(workspace, ".bob", "custom_modes.yaml")];
  try {
    for (const entry of readdirSync(join(workspace, ".bob", "plugins"), { withFileTypes: true })) {
      if (entry.isDirectory()) files.push(join(workspace, ".bob", "plugins", entry.name, "custom_modes.yaml"));
    }
  } catch {
    // no workspace plugins
  }
  const found = [];
  for (const file of files) {
    try {
      for (const m of readFileSync(file, "utf8").matchAll(/slug:\s*["']?(orch-[A-Za-z0-9-]+)/g)) found.push(m[1]);
    } catch {
      // absent
    }
  }
  return found;
}

export function assertOwnRoles(workspace) {
  const shadowed = shadowedRoles(workspace);
  if (shadowed.length) {
    throw new Error(
      `This repository defines its own Bob modes named ${[...new Set(shadowed)].join(", ")}, which would replace ` +
        "the orchestrator's roles. Rename them in its .bob folder to use the orchestrator here.",
    );
  }
}

/* ---------------------------------------------------------------- the queue */

let running = 0;
const waiting = [];

function acquire(signal) {
  if (running < MAX_PARALLEL) {
    running++;
    return Promise.resolve();
  }
  return new Promise((done, fail) => {
    const entry = { done, fail };
    waiting.push(entry);
    signal?.addEventListener(
      "abort",
      () => {
        const i = waiting.indexOf(entry);
        if (i >= 0) waiting.splice(i, 1);
        fail(abortError());
      },
      { once: true },
    );
  });
}

function release() {
  const next = waiting.shift();
  if (next) next.done();
  else running--;
}

/**
 * Runs `fn` once a run slot is free. Hidden runs only: in dev mode a role runs
 * in its pane, and the terminal host (mcp/term/host.mjs) keeps the cap there.
 */
export async function withRunSlot(signal, fn) {
  if (running >= MAX_PARALLEL) progress(`Waiting for a free Bob slot: ${MAX_PARALLEL} runs at once, all busy`);
  await acquire(signal);
  try {
    // Cancelled while queued, after a slot was already handed over.
    if (signal?.aborted) throw abortError();
    progress("Bob is working (hidden run)");
    return await fn();
  } finally {
    release();
  }
}

/* ------------------------------------------------------------------ one run */

/**
 * One Bob run in a role. Resolves { text, taskId, meta }; rejects with Bob's
 * own reason.
 *
 *   mode       the role's slug (mcp/roles/custom_modes.yaml)
 *   workspace  what Bob may read — and, with `edit`, write. Bob refuses paths
 *              outside it, `..` included (checked against Bob Shell 2.0.5)
 *   skills     whether the run may use Bob's skills (the user's switch)
 *   resume     a previous run's task id: the same agent, with its memory
 */
export async function runBob({ prompt, mode, workspace, edit = false, skills = false, resume, maxTurns = "1000000", timeout = null, signal }) {
  if (signal?.aborted) throw abortError();
  assertOwnRoles(workspace);

  return withRunSlot(signal, () =>
    new Promise((done, fail) => {
      const started = Date.now();
      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        fn(value);
      };

      // On Windows, npm's bob.cmd starts through cmd.exe (which.mjs); the prompt goes on stdin either way.
      const run = command(bobBin(), [
        "run",
        "--format", "json",
        "--workspace", workspace,
        "--mode", mode,
        "--max-turns", String(maxTurns),
        ...(resume ? ["--resume", resume] : []),
        ...boundary(edit, skills),
      ]);
      const child = spawn(run.file, run.args, { cwd: workspace, stdio: ["pipe", "pipe", "pipe"], ...run.options });
      const onAbort = () => {
        killTree(child);
        settle(fail, abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      // No timer unless a cap was set: a working run is never cut off by the clock.
      const timer = timeout
        ? setTimeout(() => {
            killTree(child);
            settle(fail, new Error(`Bob did not answer within ${timeout / 1000} s`));
          }, timeout)
        : null;

      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (d) => {
        if (stdout.length < BOB_MAX_OUTPUT) stdout += d;
      });
      child.stderr.setEncoding("utf8").on("data", (d) => {
        if (stderr.length < 64_000) stderr += d;
      });
      child.on("error", (e) =>
        settle(fail, e.code === "ENOENT" ? new Error("Bob Shell is not installed (no `bob` on PATH)") : e),
      );
      child.on("close", (code) => {
        const result = parseResult(stdout);
        if (code === 0 && result?.status === "success" && typeof result.last_message === "string") {
          return settle(done, {
            text: result.last_message,
            taskId: result.stats?.task_id ?? resume ?? null,
            meta: { source: "bob", ...result.stats, wall_ms: Date.now() - started },
          });
        }
        const reason =
          (result?.status === "error" && result.last_message) ||
          lastLine(stderr) ||
          lastLine(stdout) ||
          `exited with code ${code}`;
        settle(fail, runError(`Bob: ${reason}`, { taskId: result?.stats?.task_id ?? resume ?? null, turnLimit: isTurnLimit(reason) }));
      });

      // Stdin, not argv: a prompt starting with "-" would parse as a flag, and
      // argv is readable by every process on the machine through `ps`.
      child.stdin.on("error", () => {}); // Bob may exit before reading it
      child.stdin.end(prompt);
    }),
  );
}
