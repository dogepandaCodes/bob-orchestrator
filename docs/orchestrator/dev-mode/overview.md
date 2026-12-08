# Dev Mode Overview

Dev mode, called hacker mode in the code and routes, runs the orchestrator as a real CLI in a terminal with a terminal per Bob role, all drawn in the page.
It runs on macOS, on Windows (built, not yet run there; see [Windows app](../build/windows-app.md)), and on a remote Linux or macOS host.

- [workspace, launcher, agent keys](workspace.md) -- the switch, launcher, layout, stored keys and the page's terminals
- [pane layout, grid, focus](pane-layout.md) -- the two layouts, enlarging, dragging and which pane gets the keyboard
- [terminal host, socket, session](terminal-host.md) -- the detached process, its routes, frames, session and lifetime
- [CLIs, team lead, sign-in](clis.md) -- how Claude Code, Codex and OpenCode start, with ICA settings and resume
- [context meter, tokens used](context-meter.md) -- how full the orchestrator's context window is, from each CLI's own count
- [session history, resume, origin](session-history.md) -- the record kept per conversation, its title and excerpt, reopening it and the changes it caused
- [models, key check, switching](models.md) -- usable models for an ICA key, own-account models, defaults, the model switch
- [model scan, early start](model-scan.md) -- how an ICA start takes its model before every probe has answered, and the background scan
- [effort levels, start line](effort.md) -- reasoning effort per model, the launcher's start line, the toolbar menus, remembered choices
- [Bob panes, runs, fallback](bob-panes.md) -- Bob's interface in a tab and how a run comes back
- [approval prompts, read_outside](approval-prompts.md) -- how a tab answers Bob's prompts for reads outside its workspace
- [knowledge graph, reader](knowledge-graph.md) -- finding the repo's knowledge graph, the left pane, the page reader
