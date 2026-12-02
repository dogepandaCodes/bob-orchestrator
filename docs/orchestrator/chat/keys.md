<!-- title: Provider Keys -->
<!-- keywords: provider keys, credential, account, key hint, workspace id -->
<!-- summary: The provider credential the page holds, and how it is loaded, saved and removed. -->
# Provider Keys

Provider keys belong to the signed-in account and live on the app's server, sealed; see
[accounts, key store](../accounts/key-store.md). The page holds each connection's shape, never a
saved key.

## Credential

| Field | Meaning |
|---|---|
| `provider` | Names the saved connection a request uses |
| `key` | Present only while a key is being checked and saved, then dropped |
| `hint` | The saved key's last four characters |
| `workspaceId` | Anthropic only: the workspace an organization-scoped key runs in |
| `baseUrl` | A gateway's base (ICA), in place of the provider's own |
| `wire` | `anthropic`, `openai` or `gemini`; defaults to the provider's own |
| `via` | `ica` for a gateway connection |
| `updated` | When the saved key last changed |

## Loading and saving

- Signing in loads the account's connections; signing out here forgets them. A session that ends
  on its own keeps them on screen until the next sign-in.
- Connecting checks the key by listing models through the server, then saves it; the answer
  replaces the page's list. Disconnecting deletes the saved key.
- The provider chosen in the chat is remembered in `localStorage` (`orchestrator.active.v1`) and
  chosen again while it stays connected; else the first connected one is.
- A failure to load, disconnect or sign out shows in a dismissable banner, with Retry for loading.

## Display

A saved key is shown as twelve dots and its last four characters.

## Keys from before sign-in

Keys this browser kept itself under `orchestrator.keys.v1` are offered for moving to the account
once signed in; see [accounts, key store](../accounts/key-store.md).

## See Also

- [accounts, key store](../accounts/key-store.md) -- where the keys are kept
- [ICA connection](ica.md) -- the gateway credential
- [dev mode, agent keys](../dev-mode/workspace.md) -- the separate agent-key store
- [runtime files, browser storage](../runtime-files/overview.md) -- every storage key
