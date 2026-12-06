<!-- title: Switching Providers -->
<!-- keywords: active provider, account dial, provider switch, Restoring conversation -->
<!-- summary: Which provider is active, how the dial and the Dashboard switch it, and what a switch keeps. -->
# Switching Providers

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

## See Also

- [shell, pages, themes](shell-and-navigation.md) -- the theme each provider brings
- [chat, turn loop](../chat/turn-loop.md) -- what the next provider receives
- [dashboard, context](dashboard-and-context.md) -- the Dashboard selector and resuming
