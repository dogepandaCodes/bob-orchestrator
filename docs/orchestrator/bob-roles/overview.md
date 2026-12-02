# Bob Roles Overview

How Orchestrator runs IBM Bob: the role modes it ships, the flags that bound every run, the reports roles return, Bob's skills, and the task store dev mode reads.

- [running Bob, boundary, queue](running-bob.md) -- the headless command, boundary flags, result parsing, run queue, shadowed modes
- [role modes, slugs, limits](role-modes.md) -- the four roles, their ceilings and limits, installation into Bob
- [reports, citation checks](reports.md) -- report parsing, the citation check results, rendering for the model
- [skills, SKILL.md, switch](skills.md) -- where skills are found, what can be changed, the roles' skills switch
- [task store, bob.db](task-store.md) -- reading Bob's SQLite task store for dev-mode answers
