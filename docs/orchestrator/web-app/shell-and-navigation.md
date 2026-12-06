<!-- title: App Shell and Navigation -->
<!-- keywords: pages, sidebar, themes, remote button, approval dialog -->
<!-- summary: The app's pages, the per-provider themes, the sidebar's buttons, and what can ask over any page. -->
# App Shell and Navigation

The app is one React page with a sidebar and four pages. It opens on the chat.

## Pages

| Page id | Shows |
|---|---|
| `home` | The chat, or the Dev mode workspace when a session is open; see [chat page](home-chat.md) |
| `dashboard` | Connected providers; see [dashboard, context](dashboard-and-context.md) |
| `context` | The saved chats and dev conversations, each with Resume and Delete; see [dashboard, context](dashboard-and-context.md) |
| `bob` | Bob's status, repo, changes, security level and skills; see [Bob page](bob-page.md) |

## Themes

The whole app restyles to the active provider: colors, fonts and the corner mark. Claude and
ChatGPT have light and dark themes; Gemini has dark only, so selecting it turns dark on. With no
provider connected, the Claude theme is used. Claude's conversation text uses a serif font.

While a dev session is open and its CLI's provider is known, the whole app wears that provider's
theme, even when it is not connected in the chat: Claude Code is Claude, Codex is ChatGPT, and
OpenCode is its current model's provider, so a toolbar model switch can restyle the app. Gemini
forces dark and disables the toggle. Turning the session off returns the active provider's theme.
The terminals are coloured on their own, not by either theme: the orchestrator's by the provider
behind its CLI and model (Claude orange, GPT green, Gemini blue), the Bob panes' plainly; see
[dev mode workspace, colours](../dev-mode/workspace.md).

The ChatGPT logo is a raster with an opaque white background. A mark gets the dark flag: in dark
mode the logo is inverted and screen-blended, in light mode multiplied, so no box shows on the
surface behind it. The blend reads that surface, so a wrapper that isolates it does not get it.
The corner mark's fade and spin do, so there the inversion alone shows a faint box. The white
ChatGPT badge keeps its own circle.

The sidebar's dark-mode toggle is disabled for a dark-only theme. Switching away from Gemini does
not turn dark off again; the toggle does.

The dark-mode choice is saved in the browser and restored on reload, so the app reopens in the
mode the user left. It starts light until dark is first turned on. See
[browser storage](../runtime-files/browser-storage.md).

## Providers

Which provider is active, and how the account dial and the Dashboard switch it, are in
[switching providers](provider-switch.md).

## Sidebar

From the top: the four pages, then at the bottom three buttons.

| Button | Does |
|---|---|
| **<>** (not on Windows) | Opens the remote dialog; filled with the accent while the app works on a remote host, amber when that connection is lost. See [remote, connection](../remote/connection.md) |
| Sign in or out | The sign-in dialog (an emailed code, and GitHub or Google when the project offers them), or, signed in, a sign-out confirmation; its tooltip names the account. See [accounts, sign-in](../accounts/sign-in.md) |
| Dark mode | See Themes above |

## Asked over any page

- A push or pull request the orchestrator wants, from the chat or dev mode, opens a dialog over
  whatever page is showing, with the commits and where they go, until the user allows it or not.
  See [git tools](../team-tools/git-tools.md).
- A remote host that can't be reached shows a banner at the top with **Reconnect**, and a question
  ssh asks while connecting opens the remote dialog.

## Errors and reloads

The app renders inside an error boundary: a render error shows a card with the message and a
Reload button instead of a blank page. In development two more guards apply. A hot update still
unfinished after 8 s reloads the page: Vite handles its messages one at a time, so an update whose
module request hangs (the dev server restarting under it, as on an edit to its config or the Restart now button)
would also hold back the reload that follows a restart. And a render error within 15 s of a hot
update, a page half updated by a multi-file edit, reloads it, at most once in 30 s.

A small notice, "Server code changed. Restart the dev server to use it.", with Restart now and
dismiss buttons, appears when the dev server's bridge code changes; only Restart now reloads.

## Known gaps

- Model and effort choices last only for the session. The provider last chosen, catalogs, learned
  refusals and the dark-mode choice persist in browser storage; keys belong to the account.

## See Also

- [accounts, sign-in](../accounts/sign-in.md) -- what signing in does
- [chat page, traces](home-chat.md) -- the main page
- [chat, providers](../chat/providers.md) -- what a provider is underneath
- [switching providers](provider-switch.md) -- the active provider and the switch
- [runtime files, browser storage](../runtime-files/overview.md) -- what persists
