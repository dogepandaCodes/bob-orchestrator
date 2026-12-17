<!-- title: Dev Mode Workspace -->
<!-- keywords: dev mode, launcher, workspace, agent keys, TermView -->
<!-- summary: The page side of dev mode: the switch, the launcher, the workspace layout, and stored agent keys. -->
# Dev Mode Workspace

The page labels the feature Dev mode; its routes and code call it hacker mode.

## Switch and launcher

The Dev mode switch sits beside the chat box, and at the bottom of the empty screen. It is
disabled until a CLI is installed. Signed out, it asks for sign-in first; then it opens the launcher:

| Field | Behavior |
|---|---|
| Orchestrator | Claude Code, Codex or OpenCode; defaults to the last choice, else the CLI matching the chat's provider |
| Sign in | ICA agent key, or the CLI's own account (OpenCode: key only), then one read-only line naming the model and effort the session starts on, taken from the chat's composer when they apply to the CLI; no Model or Effort menus, the toolbar switches them once running; see [effort levels](effort.md), [starting model](models.md) |
| ICA server | Defaults to the server the chat's ICA connection uses, else Global |
| Key | Masked once saved, with Replace |
| Start | Disabled until the CLI is installed and, for ICA, a key and server are set; with the own account, until the CLI lists a model |
| On Windows | None of the above: only why dev mode isn't available there yet, with Start disabled; see [Windows app](../build/windows-app.md) |

## Agent keys

Agent keys, the ICA server, the last CLI and sign-in, and the models and efforts a toolbar switch or a command typed into Claude Code's pane
left are kept in `localStorage` under `orchestrator.agentKeys.v1`. Start saves the CLI, sign-in,
server and key, not the models or efforts, and sends the key to the bridge for the terminal host.

## Resume mode

Resume on a dev row starts the overlay at the click and reopens directly with stored credentials.
If credentials are missing or unusable, the launcher opens in sign-in-only mode titled
"Sign in to resume", fixed to the conversation's CLI with cards omitted. An ICA key's gateway
defaults to the record's, then stored. The model and effort follow the record when valid;
otherwise they fall back as last used. Once open, the app wears the session provider's theme
and, if connected, makes it active. Another open session is closed first, after a confirm.
Any other ending fades the overlay out first. See [session history](session-history.md).

## Layout

| Area | Content |
|---|---|
| Toolbar | Repo, CLI, sign-in; error text; Model menu; Effort menu when the model has levels; `Changes` with the open count; `Turn off` (asks to confirm) |
| Left | The repo's knowledge graph, headed `KNOWLEDGE GRAPH`, with a hide button beside refresh; hidden, it is a slim rail with a show button, and the choice persists across reloads; see [knowledge graph](knowledge-graph.md) |
| Top | The orchestrator pane, bordered in its provider's accent (gold when none is known), labeled team lead; its header shows how full the context window is ([context meter](context-meter.md)), reads `starting` while its CLI waits for the page's size, and `exited` once the CLI has ended |
| Bottom | Explorer, Verifier, Implementer and Reviewer: a 2x2 grid, or in focus only their title bars in one row; tabs when a role has several; a pulsing dot on busy tabs; a tab that turns busy is shown |

The orchestrator's expand button (the terminal's bottom-right corner) shrinks the Bob panes to their title bars (focus) and back. Any pane can take the top slot: an enlarge button, a click on a shrunk pane's bar, or a drag by its header. See [pane layout](pane-layout.md).

The toolbar opens with the orchestrator's provider mark, the same 14 px mark the Dev mode switch
shows, then the Dev mode label. Claude Code shows the Claude mark and Codex the ChatGPT mark.
OpenCode shows the mark of the provider its current model belongs to. When the provider is not
known, such as OpenCode with no model or a model of none of the three, a `>_` badge shows instead.

The Model and Effort menus show the pick of each `session` frame as it arrives; the page holds no frame back. A `/model` or `/effort` typed into the Claude Code or Codex pane shows there as soon as the host has read it from the transcript (Claude Code) or `config.toml` and the rollout file (Codex), which it looks at every 100 ms, and is remembered as for a toolbar pick; see [models, typed into the pane](models.md).

`Changes` opens a drawer listing open changes with Apply and Discard; the list is read as it opens, then every 4 s while dev mode is on.

## Terminals in the page

- One WebSocket to `/bob-api/term` serves every pane; it reconnects after a drop (300 ms, doubled each time up to 5 s) while anything still watches. Once the host has reported the session on it, closed included, that report decides what the page shows; the status fetched over HTTP counts only until then. A drop keeps the last report, the sizes and the colours until the reconnect; when nothing watches any more, the report is forgotten, and the next watcher starts without one.
- A new session (another open time, CLI or repo) mounts the whole workspace and its terminals anew, so each reports its size and asks for its snapshot afresh and none shows the last session's screen; a model switch keeps them.
- Each xterm.js pane fits its box; a view reports its first size only once cells are measured (retrying on animation frames rather than sending an unmeasured default size), refits when fonts load, then asks for the snapshot. The page resends a view's size on reconnect, and on a host mismatch until the host confirms it. A hidden tab keeps its size; showing it refits and redraws it.
- A row is 1.15 times the font's height, and a cell is as wide as the font makes it. Codex's orchestrator pane uses a row of 1 and adds 1 px of `letterSpacing` to every cell, both set when its terminal is made, for its block-character animation: cells at that height are about twice as tall as wide, which stretches its logo vertically, and the spacing widens them by about 13% so it reads closer to square. The fit counts the wider cells, so the pane reports fewer columns to the host; output and snapshots work as before. When the window makes its box smaller, it keeps its old screen until Codex has redrawn, as a shrinking pane does ([pane layout](pane-layout.md)). In the dark look, while the host has read no context count yet (before Codex's first answer, see [context meter](context-meter.md)), its welcome logo is brightened by 18% once it sits still. The logo is found by shape alone, in the alternate buffer: at least 5 consecutive rows, each with 4 or more block-element glyphs (U+2580 to U+259F) over the columns of the row above, 48 or more in all, whatever their colour. A separator, a progress bar or text never matches. The shape is an inference, as Codex's own frames were not available, so a logo smaller than that is left as drawn. After 400 ms with no change to the screen's rows, the spans of only block glyphs and blanks on those rows get a brightness filter. A redraw of them drops it at once and it returns after the next pause, so the animation plays as Codex draws it. The buffer, snapshots, colours and other rows are untouched. A new snapshot, a resize, leaving the alternate buffer, the light look, the first answer and turning the pane off each end it, with no timer left.
  The pane's screen is inset 14 px left and right, 4 px top, 36 px bottom, and fitted inside; xterm's own scroll bar is hidden in all dev-mode terminals, and the fit still reserves its width. The bottom strip keeps the expand button's corner clear of text and is the same when the orchestrator is off the top, so a swap does not change the screen's size.
- Two display fixes apply to Codex's orchestrator pane only. The wheel: over its margins, and over the screen while Codex has mouse reporting on, it scrolls the normal-buffer history by whole lines (pixel, line and page deltas alike; small trackpad deltas add up) when scrollback exists, and the page keeps the event from reaching Codex. Over the screen with no mouse reporting (or presses only), xterm scrolls as usual; in the alternate buffer (no history), mouse reports are sent when Codex tracks the mouse wheel, otherwise the page translates wheel events to Page Up/Down keys (`\x1b[5~` / `\x1b[6~`) with pixel deltas accumulated and keys per event capped. With Ctrl held or on a sideways swipe the wheel is left as it is. Underline: after each redraw of a row (a render, a focus change, a link hover) the blanks that end it are drawn without underline, so a line Codex padded with underlined spaces, as when an MCP call's details are shown or hidden, no longer runs full width. Text, widths, colours, the cursor, selection and copy are unchanged, and the program's output is not rewritten.
- Codex's orchestrator pane in light mode sets xterm's `minimumContrastRatio` to 4.5, the WCAG AA ratio for normal text, so text on a dark fill of its own, such as a submitted prompt, is lifted to stay readable. Dark mode, Bob and the other CLIs keep xterm's default of 1, which leaves colours as the program set them. The option is set when the terminal is made and changed in place when the app switches light or dark (a theme with no light version counts as dark), so the screen is not reopened or replayed; the palettes and the program's background are not touched.
- A program that takes the mouse, as Codex does in its alternate screen, gets the wheel and drags as mouse reports and scrolls and selects itself; holding Option while dragging (`macOptionClickForcesSelection`) selects the terminal's own text instead, in every pane.
- Keystrokes go to the host, except the terminal's own replies to queries, which the host already answers: cursor position, device attributes, mode reports, and colours.
- A program's copy request (`OSC 52`) puts its text on the page's clipboard, in every pane (`src/lib/termClipboard.ts`). This is how a CLI with no clipboard of its own copies, as Codex does on a selection over SSH ("copy sent to terminal"), so a copy on a remote machine lands on the local one. The async Clipboard API is tried first, then a copy command from a hidden text area. Only writes are carried out: a query (`?`), which would hand the program the user's clipboard, gets no answer, and a clear, a malformed request or one over 4 MiB of base64 is ignored. Requests reach the page only in live output, never in a snapshot, so a reconnect does not copy again. The host's headless copy ignores them.
- A reader scrolled up keeps their place: Bob clears the scrollback and redraws its whole history whenever its live area fills the pane, and the page puts the reader back on their lines before xterm draws.
- Bob also clears and redraws on every resize, the clear written apart from the history that follows. From a clear to the end of its redraw the page holds the output, so the pane keeps its old screen instead of flashing empty, then draws the redraw at once (held at most until the output pauses 400 ms, or 1 s).
- Signed out (the session ended, or the user signed out here), the workspace stays on screen but
  inert under a card asking to sign in; typing is dropped and the terminals keep running. See
  [accounts, sign-in](../accounts/sign-in.md).

## Colours

Two things are coloured apart: the workspace page around the terminals, and the terminals.

The workspace sets no theme of its own: while a session is open, the whole app wears the theme of the session's provider (Claude for Claude Code, ChatGPT for Codex, for OpenCode its current model's provider; with none known, the active provider's), in the app's dark or light mode. The toolbar, menus, drawers, lock card, sidebar and other pages all read it, from the first render on launch, reconnect and resume, and it returns to the active provider's theme when the session is turned off. See [app shell, themes](../web-app/shell-and-navigation.md).

The terminals are plain terminals, dark or light with the app, never tinted with the app's colours, whichever provider's theme the app wears: the programs keep their own design and only switch between their dark and light versions. Dark is the original look (orchestrator `#141a29`, Bob panes `#161616`, xterm's ANSI colours, dark tab bars, a navy orchestrator header); light is its counterpart (Bob panes `#ffffff`, orchestrator `#f6f8fc`, GitHub Light's ANSI colours, light grey tab bars, a pale blue orchestrator header). The orchestrator's gold border goes with that look; the Bob panes have an IBM blue one (`#4589ff` dark, `#0f62fe` light) with a soft ring and blue tab labels, so they stand out as Bob's. The app counts as dark in its dark mode, or with a theme that has no light version (Gemini).

The orchestrator takes its provider's look instead when the provider is known: Claude for Claude Code, ChatGPT for Codex, and for OpenCode the provider of its current model, sorted by the rules the chat sorts models by (none for any other model, or none chosen). Its pane, border, soft ring and header then use one accent: Claude orange (`#d97757` dark, `#c96442` light), GPT green (`#19c37d`, `#0d8f6f`) or Gemini blue (`#8ab4f8`, `#1a73e8`). The pane and its text: Claude warm near-black `#1f1d1a` with `#f0ece0`, or cream `#f5f1e6` with `#2b2a27`; ChatGPT neutral near-black `#101010` with `#ececec`, or off-white `#fafafa` with `#1a1a1a`; Gemini `#131314` with `#e3e3e3`, or `#f8fafd` with `#1f1f1f`. Only the pane's background, text, cursor and selection change: ANSI colours stay as above, and the program's own output is untouched, except that Claude Code's warning-coloured text, its fades and shimmer included, is drawn Claude orange (see [terminal host, colours](terminal-host.md)). With no known provider the navy pane and gold frame above stay. The look follows the session the host reports, so open, resume, reconnect and a model switch recolour it in place; the Bob panes do not change.

Switching recolours the terminals in place, and the page sends the colours to the host whenever they change (and with the open request); the host answers programs' colour queries with them. The page sends only the neutral base colours, never a provider's: a host that knows the orchestrator's provider overrides them for it, and a host already open from before this change answers with the base until Dev mode is turned off and reopened.
Claude Code (on its `auto` theme), Bob, Codex and OpenCode ask once, at start, and pick their own palette from the answer. A running program keeps it until it restarts, unless it subscribed to colour-scheme reports; on a switch, an orchestrator CLI using focus reports is nudged with a focus out/in, which makes Codex re-read its colours and redraw its live area. Lines already printed to scrollback keep their old colours; output colours are left as drawn, apart from Claude Code's warning colours. See [terminal host, colours](terminal-host.md).

## Known defects

- Agent keys are stored unencrypted in `localStorage`, readable by any script that runs on the page's origin. The terminal host keeps the key in memory and never writes it to disk.

These are security-sensitive; route follow-up through the security process.

## See Also

- [session history, resume](session-history.md) -- the records and refusals behind Resume
- [pane layout, grid and focus](pane-layout.md) -- how the five terminals are arranged
- [models, menus](models.md) -- the toolbar's model and effort menus
- [terminal host, frames](terminal-host.md) -- what the WebSocket carries
- [changes, apply](../changes/apply.md) -- what the drawer's buttons do
