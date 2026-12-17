import { ROLES, installRoles, maxTurnsFlag, timeCap } from "../roles.mjs";
import { assertOwnRoles, bobBin, boundary, isTurnLimit, runError } from "../bob.mjs";
import { rolesUseSkills } from "../settings.mjs";
import { askedTask, tasksSince, turnState } from "../bobstore.mjs";
import { approvalBox, mayReadOutside, readTarget } from "../outside.mjs";
import { C } from "./pane.mjs";

/**
 * One role's tab in dev mode: Bob's own UI (`bob chat`) in a pane, under the
 * same tool-group flags as a hidden run, with --auto-approve. The orchestrator's
 * runs arrive here; the user can type to the same Bob at any time. During a
 * run the orchestrator also answers what --auto-approve leaves to a person:
 * Bob's approval prompts (answerPrompt).
 *
 * `bob chat` has no JSON result, so a run reports back through Bob's task store
 * (mcp/bobstore.mjs), in the same { text, taskId, meta } shape runBob returns.
 */
export const ROLE_LABEL = { explorer: "Explorer", verifier: "Verifier", implementer: "Implementer", reviewer: "Reviewer" };
const ROLE_LINE = {
  explorer: "Finds and explains code. Read-only.",
  verifier: "Rules on the orchestrator's claims. Read-only.",
  implementer: "Makes changes in their own git worktree, never in your checkout.",
  reviewer: "Critiques the Implementer's change in its worktree. Read-only.",
};
export const tabTitle = (role, slot) => (slot > 1 ? `${ROLE_LABEL[role]} ${slot}` : ROLE_LABEL[role]);

// Bob's UI takes a prompt when its input box shows: a rule, the ❯ line (and
// any lines typed under it), a rule, and under that the mode footer, which
// starts with the mode's name: "Orchestrator - Explorer Mode (auto-approve) ·
// 95.8k (35% · 270.0k) · …". Matched by that shape and the footer's first
// letters only. A narrow pane wraps the footer's columns, and once the context
// count is long (any resumed task) it breaks the name itself: "Orchestra" over
// "or -". Matching "Orchestrator -" whole left every resumed tab waiting
// forever for a prompt that was already there.
const RULE = /^\s*─{8,}\s*$/;
export function READY(screen) {
  const lines = String(screen).split("\n");
  for (let i = 1; i < lines.length - 1; i++) {
    if (!/^\s*❯/.test(lines[i]) || !RULE.test(lines[i - 1])) continue;
    const end = lines.findIndex((l, j) => j > i && j <= i + 8 && RULE.test(l));
    if (end > 0 && /^\s*Orch/.test(lines[end + 1] ?? "")) return true;
  }
  return false;
}
/** Bob 2.1.0 takes about 40 s to show its prompt; this is how long a start may take before the run gives up. */
const START_LIMIT_MS = 3 * 60_000;
/** How long a task may sit not running, its turn unanswered, before the run calls it stopped. */
const STOPPED_MS = 60_000;
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const flat = (s) => String(s ?? "").replace(/\s+/g, "");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const abortError = () => Object.assign(new Error("Cancelled"), { name: "AbortError" });

export class BobSlot {
  /** @param {{ pane: import("./pane.mjs").Pane, role: string, slot: number, repo: string, claimed: () => Set<string> }} o */
  constructor({ pane, role, slot, repo, claimed }) {
    Object.assign(this, { pane, role, slot, repo, claimed });
    this.spec = ROLES[role];
    this.label = tabTitle(role, slot);
    this.bob = null; // { workspace, startedAt, taskId, exited, done }
    this.busy = false;
    /** When this tab last finished a run: the host hands a fresh task to the tab idle longest. */
    this.lastUsed = 0;
    /** The current run's read_outside, and what its prompts were answered. */
    this.grants = [];
    this.outside = { allowed: [], refused: [] };
    this.answered = null;
    installRoles();
    pane.print(`\n${C.cyan}${C.bold} ${this.label.toUpperCase()} · Bob ${C.reset}\n  ${C.dim}${ROLE_LINE[role]}${C.reset}\n  ${C.dim}Type to Bob here at any time; the orchestrator's tasks arrive here too.${C.reset}\n\n`);
  }

  get taskId() {
    return this.bob && !this.bob.exited ? this.bob.taskId : null;
  }
  get workspace() {
    return this.bob && !this.bob.exited ? this.bob.workspace : null;
  }

  /** The readers start ready in the repo; the implementer and reviewer wait for a change's worktree. */
  greet() {
    if (!this.spec.edit && this.role !== "reviewer") this.start(this.repo);
    else this.pane.print(`${C.dim}Waiting for the orchestrator's first ${this.role === "reviewer" ? "change to review" : "change"}…${C.reset}\n`);
  }

  start(workspace, resume) {
    assertOwnRoles(workspace);
    const args = [
      "chat",
      "--workspace", workspace,
      "--mode", this.spec.mode,
      "--max-turns", maxTurnsFlag(),
      ...(resume ? ["--resume", resume] : []),
      "--auto-approve",
      ...boundary(this.spec.edit, rolesUseSkills()),
    ];
    // On a remote host (mcp/remote/agent.mjs) with no key, Bob waits for a browser sign-in that can't finish there.
    if (process.env.ORCHESTRATOR_REMOTE && !process.env.BOB_API_KEY) {
      this.pane.print(
        `${C.red}BOB_API_KEY isn't set on this host, so Bob asks for a browser sign-in it can't complete here.${C.reset}\n` +
          `${C.dim}Export it in your login shell's profile on this host (~/.bashrc for bash, ~/.zshrc for zsh), then disconnect, reconnect and reopen dev mode.${C.reset}\n`,
      );
    }
    const b = { workspace, startedAt: Date.now(), taskId: resume ?? null, exited: false };
    b.done = this.pane.spawn(bobBin(), args, { cwd: workspace, env: {} }).then(() => {
      b.exited = true;
      if (this.bob === b && !this.busy) {
        this.pane.print(`\n${C.dim}Bob exited. The orchestrator starts it again when it next needs the ${this.label}.${C.reset}\n`);
      }
    });
    this.bob = b;
  }

  async stop() {
    const b = this.bob;
    if (!b || b.exited) return;
    this.pane.kill("SIGTERM");
    const t = setTimeout(() => this.pane.kill("SIGKILL"), 4000);
    await b.done;
    clearTimeout(t);
  }

  /**
   * Waits for Bob's prompt. Its start-up alone takes about 40 s (Bob 2.1.0,
   * nearly all of it waiting on IBM's servers, in any folder), so the limit is
   * generous: 3 minutes, or the run's time cap if that comes first. It is
   * never left open: the orchestrator's CLI may give up on the call without
   * cancelling it (Claude Code's idle timeout does), and a wait with no end
   * held its run slot, and every run queued behind it, until the host stopped.
   */
  async ready(deadline, signal) {
    const limit = Math.min(deadline, Date.now() + START_LIMIT_MS);
    for (;;) {
      if (this.bob.exited) throw new Error("Bob exited before it was ready.");
      if (signal?.aborted) throw abortError();
      if (READY(this.pane.screen())) return pause(600); // let its input settle before the paste
      if (Date.now() > limit) {
        throw new Error(
          limit === deadline
            ? "Bob's UI didn't come up within the run's time cap (ORCHESTRATOR_RUN_TIMEOUT)."
            : `Bob's prompt didn't show in the ${this.label} tab within ${START_LIMIT_MS / 60_000} minutes of starting it (it usually takes about 40 s). Look at the tab: Bob may be stuck starting, or asking something.`,
        );
      }
      await pause(400);
    }
  }

  /** Waits until Bob's input box shows the end of `prompt`: Bob takes a paste a
   * chunk at a time, and an Enter sent straight after it submitted only the
   * first 64 characters. Whether the end showed. */
  async pasteSettled(prompt) {
    const tail = flat(prompt).slice(-40);
    const deadline = Date.now() + 1000 + Math.min(15_000, prompt.length * 3);
    while (Date.now() < deadline) {
      if (flat(this.pane.screen()).includes(tail)) {
        await pause(300);
        return true;
      }
      await pause(200);
    }
    return false;
  }

  /** Whether someone typed into this Bob session: one of its tasks has a message. */
  async userSpokeTo() {
    const others = this.claimed();
    const mine = (await tasksSince(this.bob.workspace, this.bob.startedAt - 5000)).filter((t) => !others.has(t.id));
    return mine.some((t) => t.messages > 0 || squash(t.first_message ?? t.title).length > 0);
  }

  /**
   * Pastes the task, presses Enter, and makes sure Bob took it: the task it
   * went into is the one that holds it as a new user message, which Bob stores
   * the moment a prompt is submitted. Until then nothing is claimed; a freshly
   * started Bob's own empty task is not taken for this one unless the prompt
   * is in it. For a resumed agent that is the resumed task or, in a Bob just
   * started with --resume, possibly the empty one it opened. A paste or an
   * Enter that Bob didn't take is tried again, three times in all, rather than
   * waiting for an answer that can't come. → { id, file, at }
   */
  async submit(prompt, resume, signal, deadline, report) {
    const head = squash(prompt).slice(0, 40);
    let inBox = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (signal?.aborted) throw abortError();
      if (this.bob.exited) throw new Error("Bob exited before it took the task.");
      const at = Date.now();
      if (!inBox) {
        this.pane.paste(prompt);
        inBox = await this.pasteSettled(prompt);
      }
      // An Enter on an approval prompt would approve whatever Bob asked.
      if (!approvalBox(this.pane.tail())) this.pane.key("enter");
      const until = Math.min(deadline, Date.now() + 15_000);
      while (Date.now() < until) {
        await pause(300);
        if (signal?.aborted) throw abortError();
        await this.answerPrompt(report);
        const task = await askedTask({
          ids: resume ? [resume] : null,
          workspace: this.bob.workspace,
          createdSince: this.bob.startedAt - 5000,
          askedSince: at - 1000,
          head,
          exclude: this.claimed(),
        });
        if (task) return { id: task.id, file: task.file, at };
      }
      if (Date.now() >= deadline) break;
      // Not taken. Still in the box: Enter again. Gone: paste it again.
      inBox = inBox && flat(this.pane.screen()).includes(flat(prompt).slice(-40));
    }
    throw new Error(`Bob didn't take the task: it was submitted three times and never reached Bob's task list. Look at the ${this.label} tab: Bob may still be starting, or waiting on something.`);
  }

  /**
   * Answers the approval prompt Bob shows, if any, for the orchestrator. A
   * read outside the workspace that the run's read_outside allows is approved
   * once; anything else is refused: other reads outside it, writes, and calls
   * Bob flagged for another reason. Refusing is Reject, never Block Outside
   * Workspace, which turns that setting off in the user's global Bob settings.
   * Bob carries on, told the call was cancelled (its role says what that means).
   */
  async answerPrompt(report) {
    const box = approvalBox(this.pane.tail());
    if (!box) return;
    // The same prompt just answered, still closing.
    if (this.answered?.key === box.key && Date.now() - this.answered.at < 3000) return;
    const ask = box.outside && !box.guarded ? readTarget(box.title, this.bob.workspace) : null;
    const allow = Boolean(ask && (box.group === null || box.group === "read") && mayReadOutside(ask.path, this.grants));
    const what = ask ? `${ask.tool} ${ask.path}` : `${box.title || "a tool call"} (${box.outside ? "outside the workspace" : "flagged by Bob"})`;
    const done = await this.choose(box.key, allow ? "Approve Once" : "Reject");
    if (done === null) return; // closed meanwhile: answered in the tab
    if (!done) {
      if (this.answered?.key !== box.key) report(`Bob is asking for approval in the ${this.label} tab and the orchestrator couldn't answer it; answer it there: ${what}`);
      this.answered = { key: box.key, at: Infinity };
      return;
    }
    this.answered = { key: box.key, at: Date.now() };
    (allow ? this.outside.allowed : this.outside.refused).push(what);
    const { allowed, refused } = this.outside;
    report(
      `Bob is working in the ${this.label} tab; the orchestrator allowed ${allowed.length} read${allowed.length === 1 ? "" : "s"} outside its workspace` +
        ` and refused ${refused.length} request${refused.length === 1 ? "" : "s"} (last: ${allow ? "allowed" : "refused"} ${what})`,
    );
  }

  /** Moves the prompt's highlight to `label` and presses Enter. → true, false when it can't, null when the prompt closed. */
  async choose(key, label) {
    for (let tries = 0; tries < 5; tries++) {
      const box = approvalBox(this.pane.tail());
      if (!box || box.key !== key) return null;
      const want = box.options.indexOf(label);
      if (want < 0 || box.selected < 0) return false;
      if (box.selected === want) {
        this.pane.key("enter");
        return true;
      }
      const step = want > box.selected ? "down" : "up";
      for (let i = Math.abs(want - box.selected); i > 0; i--) this.pane.key(step);
      await pause(300);
    }
    return false;
  }

  /**
   * One run for the orchestrator. Resolves { text, taskId, meta }. `report`
   * hears where it stands, in a line for the orchestrator's CLI to show.
   * `readOutside`: paths outside the workspace this run may read (outside.mjs).
   */
  async run({ prompt, workspace, resume, readOutside = [] }, signal, report = () => {}) {
    this.busy = true;
    this.grants = readOutside;
    this.outside = { allowed: [], refused: [] };
    this.answered = null;
    try {
      const started = Date.now();
      const cap = timeCap();
      const deadline = cap ? started + cap : Infinity;
      // Same agent, same folder: type into the session already open. A fresh
      // task gets a fresh agent, as a hidden `bob run` would — unless the open
      // session hasn't been asked anything yet, by the orchestrator or by you.
      const live = this.bob && !this.bob.exited && this.bob.workspace === workspace;
      const untouched = live && !resume && !this.bob.taskId && !(await this.userSpokeTo());
      const reuse = untouched || (live && resume && this.bob.taskId === resume);
      if (!reuse) {
        await this.stop();
        // The old Bob's last screen, prompt and all, would pass for the new
        // one being ready while it still starts (about 40 s). Scroll it up
        // into the history, so only the new Bob's prompt counts.
        await this.pane.scrollAway();
        this.pane.print(`${C.cyan}── ${this.label}: new task from the orchestrator${resume ? " (same agent, resumed)" : ""} ──${C.reset}\n`);
        report(`Starting Bob in the ${this.label} tab${resume ? ", resuming the same agent" : ""} (about 40 s)`);
        this.start(workspace, resume);
      }
      // A resumed agent sits at its prompt, its last turn done.
      const holding = reuse ? this.bob.taskId : null;
      if (!holding) {
        try {
          await this.ready(deadline, signal);
        } catch (e) {
          // A Bob that never showed its prompt is not left holding the agent:
          // the next run for it starts a fresh one rather than typing into this.
          if (e.name !== "AbortError" && !this.bob.exited) {
            await this.stop();
            this.pane.print(`\n${C.red}${e.message}${C.reset}\n${C.dim}This Bob was stopped; the orchestrator starts it again when it next needs the ${this.label}.${C.reset}\n`);
          }
          throw e;
        }
      }

      report(`Giving the task to Bob in the ${this.label} tab`);
      const asked = await this.submit(prompt, holding ?? resume ?? null, signal, deadline, report);
      const task = { id: asked.id, file: asked.file };
      const pasted = asked.at;
      this.bob.taskId = task.id;
      report(`Bob is working in the ${this.label} tab`);

      // Bob 2.1.0 keeps a task 'running' for its whole turn. Once this one was,
      // a minute of anything else with no answer means the turn ended without
      // one (Esc in the tab, say), and no answer is coming.
      let ran = false;
      let stoppedSince = null;
      for (;;) {
        if (signal?.aborted) {
          this.pane.key("escape");
          throw abortError();
        }
        if (this.bob.exited) throw new Error("Bob exited before it answered.");
        if (Date.now() > deadline) {
          this.pane.key("escape");
          throw new Error(`Bob did not answer within ${cap / 1000} s`);
        }
        await this.answerPrompt(report);
        const state = await turnState({ id: task.id, file: task.file, since: pasted - 1000 });
        if (state?.error) {
          throw runError(`Bob: ${state.error}`, { taskId: task.id, turnLimit: isTurnLimit(state.error, state.errorName) });
        }
        if (state?.pending) {
          if (state.status === "running") {
            ran = true;
            stoppedSince = null;
          } else if (ran && Date.now() - (stoppedSince ??= Date.now()) > STOPPED_MS) {
            throw runError(
              `Bob's turn in the ${this.label} tab ended without an answer (stopped or interrupted there). Its task_id is ${task.id}: continue it with follow_up, or look at the tab.`,
              { taskId: task.id },
            );
          }
        } else if (state) {
          // An answer to part of the task is worse than none: say so.
          if (state.asked !== null && flat(state.asked).length < flat(prompt).length * 0.95) {
            throw new Error(`Bob received only part of the task (${state.asked.length} of ${prompt.length} characters), so its answer was set aside.`);
          }
          return {
            text: state.text,
            taskId: task.id,
            meta: {
              source: "bob",
              via: "pane",
              pane: this.label,
              task_id: task.id,
              session_costs: state.costs?.cost,
              context_tokens: state.costs?.contextTokens,
              tool_calls: state.toolCalls,
              duration_ms: Date.now() - pasted,
              ...(this.outside.allowed.length || this.outside.refused.length ? { outside_reads: this.outside } : {}),
            },
          };
        }
        await pause(600);
      }
    } finally {
      this.busy = false;
      this.lastUsed = Date.now();
      // What you type to this Bob between runs is yours to approve.
      this.grants = [];
    }
  }
}
