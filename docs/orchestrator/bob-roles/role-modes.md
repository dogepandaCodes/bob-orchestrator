<!-- title: Bob Role Modes -->
<!-- keywords: orch-explorer, orch-verifier, orch-implementer, orch-reviewer, custom modes -->
<!-- summary: The four Bob custom modes the orchestrator ships, their limits, and how they are installed. -->
# Bob Role Modes

The roles are Bob custom modes shipped with the app. They differ by stance and permission, not
by topic: the orchestrator's task text says what to look at.

## Roles

| Role | Slug | Groups (ceiling) | Edits |
|---|---|---|---|
| Explorer | `orch-explorer` | `read`, `skill` | no |
| Verifier | `orch-verifier` | `read`, `skill` | no |
| Implementer | `orch-implementer` | `read`, `skill`, `edit` | yes |
| Reviewer | `orch-reviewer` | `read`, `skill` | no |

No role has a turn or time limit by default: Bob is passed `--max-turns 1000000` (Bob applies 100
when the option is missing) and no timer runs. The chat's Stop and Esc in dev mode's panes end a
run. `ORCHESTRATOR_MAX_TURNS` and `ORCHESTRATOR_RUN_TIMEOUT` (seconds) set optional caps. A run
that reaches a cap keeps its Bob task, and the implementer's edits, so the same agent can
continue; see [team tools, change tools](../team-tools/change-tools.md). The implementer
cannot delete or rename files: that takes the `execute` group, which every run disables.

The `skill` group is in every ceiling, but the boundary flags remove it unless the roles-use-skills
switch is on. See [running Bob, boundary flags](running-bob.md).

## What each role is told

| Role | Instructions in short | Ends with |
|---|---|---|
| Explorer | Start from named files and any named knowledge-graph pages (the code wins; a wrong page goes in `unknowns`), read definitions, cover an endpoint's full contract, stop when answered, never quote secrets, cite file, line and a short exact quote | `summary`, `findings` with `evidence`, `unknowns` |
| Verifier | Assume each claim may be wrong, look for proof and contradiction, treat documentation as a claim, rule `confirmed`, `refuted` or `unclear` | `results` with `verdict`, `evidence`, `note` |
| Implementer | Read before editing, smallest change, no refactors or new dependencies, cannot run commands, address every blocker and major issue, update the knowledge-graph pages describing changed code, never write secrets | `summary`, `files_changed`, `decisions`, `open_questions`, `addressed` |
| Reviewer | Check correctness, contracts, scope, fit, safety, tests and knowledge-graph pages; approve only with no blocker or major issue | `verdict` (`approve` or `changes_requested`), `summary`, `issues` with `severity` |

Every role is also told to stay inside its workspace except for paths its task lists (the
implementer never writes outside it), and that a call refused outside it comes back cancelled,
sometimes saying the user wants to say something: nobody is waiting, so carry on and name what it
could not read. See [dev mode, approval prompts](../dev-mode/approval-prompts.md).

## Installation

- The shipped definitions are copied to `~/.bob/plugins/orchestrator/custom_modes.yaml`, so the
  user's own Bob mode file is never edited.
- The copy is written when it is missing or differs from the shipped file: through a temporary
  file named after the process id, then renamed into place.
- It happens when the server starts (if Bob is installed) and again before every role run.
- `orchestrator/status` reports `roles` with `path`, `installed`, `current` (identical to the
  shipped file) and the role names.

## Known gaps

- The definitions file's comments state Bob's loader rules (ASCII only, unique slugs, exact group
  names); those rules belong to Bob and are not shown in this repository.

## See Also

- [running Bob, boundary](running-bob.md) -- the flags that enforce the ceiling
- [reports, citations](reports.md) -- the JSON block each role ends with
- [team tools, delegate](../team-tools/delegate.md) -- the tools that run these roles
