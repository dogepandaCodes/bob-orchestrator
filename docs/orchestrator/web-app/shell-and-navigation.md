<!-- title: App Shell and Navigation -->
<!-- keywords: pages, sidebar, themes, provider switch, sign in -->
<!-- summary: The app's pages, the per-provider themes, how switching providers works, and the sign-in button. -->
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

- The first provider connected becomes active; later connections do not change the selection.
- Connecting through ICA overwrites only the providers the ICA key has a model for, direct keys
  included. Providers with no model keep their direct connection. The ICA dialog names the direct
  connections it replaces before connecting.
- The account dial and the Dashboard selector are blocked while a reply streams. With turns on
  screen they ask first, unless the user chose not to be asked again this session. The selector's
  menu stays open and dims the other providers with the same tooltip as the dial.
- The account dial commits on release. A press that moves 6 px or less is a click on the pressed
  badge; a longer drag steps from the pressed badge, one provider per 44 px, within the connected
  list. A cancelled touch switches nothing. While locked, the dial's badges show the tooltip
  "Wait for the reply to finish" and ignore presses and keys.
- Resuming a chat from the Context page skips both the lock and the confirm. It switches only if
  the chat's last provider is connected and not active. Resumed while a signed-in user's connections
  load, it switches, animated, once they have, and the load's own pick does not override it; signed
  out, it does nothing more. A dev conversation reopens inside an overlay begun at the click.
- An open dev session moves the active provider, without the confirm, when its provider becomes
  known or changes (start, resume, reload, an OpenCode model switch) and is connected. The switch
  is quiet, with no fade or "Restoring conversation", as the theme changed with the session. It
  happens once per change, so a later Dashboard pick stays, and turning the session off resets it.
  It waits for the connections to load and for a streaming reply to end.
- A switch fades to the incoming provider's badge for 300 ms, swaps, holds 250 ms, and fades out
  for 300 ms. A plain 400 ms timer shows "Restoring conversation", so every animated switch shows
  it. With reduced motion, or a dev session open, it swaps at once, with no overlay (except a dev
  resume's held overlay).
- The conversation stays: the next provider gets the flattened history and Bob's facts. See
  [chat, turn loop](../chat/turn-loop.md).
- Model and effort choices are kept per provider for the session.

## Sign in

The sidebar's button above the dark-mode toggle opens the sign-in dialog (an emailed code, and
GitHub or Google when the project offers them), or, when signed in, a sign-out confirmation. Its
tooltip names the account. See [accounts, sign-in](../accounts/sign-in.md).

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
- [runtime files, browser storage](../runtime-files/overview.md) -- what persists
