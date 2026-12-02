import { hostStream } from "./term/client.mjs";
import { runError } from "./bob.mjs";
import { progress } from "./progress.mjs";

/**
 * Dev mode, server side. When this server runs under the orchestrator's CLI
 * in dev mode (ORCHESTRATOR_TEAM = the terminal host's socket), each role
 * runs in its pane in the web app — Bob's own UI, where the user can watch and
 * type — instead of as a hidden `bob run`. The host (mcp/term/host.mjs) picks
 * or opens the role's tab, does the run, and answers with the same
 * { text, taskId, meta } runBob returns, so report parsing and citation checks
 * are unchanged. The host also holds the cap on Bob runs at once.
 *
 * The host streams where the run stands (queued, starting Bob, working) and
 * this passes each line on as the call's progress, so the client sees it and
 * never takes a long run for a hung one.
 *
 * Bob's own UI asks a person before any read outside its workspace. The host
 * answers for the orchestrator from `readOutside` (mcp/outside.mjs) and
 * reports what it refused in meta.outside_reads.
 */
export const panesWorkspace = () => process.env.ORCHESTRATOR_TEAM || null;

/** Dev mode was turned off: the caller falls back to a hidden run. */
export class PanesGone extends Error {}

/** One role's run, in its pane. Resolves like runBob: { text, taskId, meta }. */
export async function runInPane(role, { prompt, workspace, resume, readOutside = [], signal }) {
  let reply;
  try {
    reply = await hostStream("/team/run", { role, prompt, workspace, resume, readOutside }, { signal, socket: panesWorkspace(), onStatus: progress });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    if (e.code === "ENOENT" || e.code === "ECONNREFUSED") throw new PanesGone("The dev-mode panes are closed.");
    throw e;
  }
  if (reply?.gone) throw new PanesGone(reply.error);
  if (reply?.cancelled) throw Object.assign(new Error("Cancelled"), { name: "AbortError" });
  if (!reply?.ok) throw runError(reply?.error || "The pane's Bob run failed.", { taskId: reply?.taskId ?? null, turnLimit: Boolean(reply?.turnLimit) });
  return { text: reply.text, taskId: reply.taskId, meta: reply.meta };
}
