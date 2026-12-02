# Runtime Files Overview

Everything Orchestrator writes or reads at run time: its own state folder, other programs' files, and the browser's storage.

- [server files, ~/.orchestrator, settings](server-files.md) -- change records, worktrees, socket, log, CLI configs, the two settings files, branches in the repo
- [outside files, Bob, Claude Code, Codex](outside-files.md) -- Bob's plugin and skills, task databases, resume lookups, programs started
- [browser storage, localStorage, IndexedDB](browser-storage.md) -- every storage key, saved chats, failure behavior
