<!-- title: Bridge Local-Only Checks -->
<!-- keywords: isLocalRequest, loopback, Host header, Origin, DNS rebinding -->
<!-- summary: The checks that limit /bob-api to this machine and this page, and what they leave open. -->
# Bridge Local-Only Checks

The dev server listens on every interface by default (the desktop app's server on `127.0.0.1`
only), but the `/bob-api` routes read and change the user's repository, so each request must
pass three checks.

## Checks

| Check | Passes when | Failing gives |
|---|---|---|
| Peer address | The TCP peer is `127.0.0.1`, `::1` or `::ffff:127.0.0.1` | `403` |
| Host header | Its hostname is `localhost`, `127.0.0.1` or `[::1]`, against DNS rebinding | `403` |
| Origin header | Absent, or its host and port equal the `Host` header | `403` |

The WebSocket `/bob-api/term` passes the same checks and must also carry an `Origin` header;
otherwise the socket is destroyed. A request forwarded to a remote host passes them here first; the
bridge on the host (`createApi` with `trusted`) accepts every request on its Unix socket, whose mode
`0600` limits it to the user. See [remote, host](../remote/host.md). A cross-site form cannot reach the POST routes, because they
also require a JSON content type.

## What the checks establish

- A web page from another site, open in the same browser, cannot call the routes: its `Origin`
  does not match.
- A request that arrives over the network is refused.
- Nothing identifies the user: there is no token, cookie or session.

## Known defects

- Any local process, under any operating-system account on the machine, can call every
  `/bob-api` route by connecting over loopback with a localhost `Host` and no `Origin`. That
  includes running Bob in the user's repository, applying changes to the checkout, and opening
  dev mode. The peer and `Host` checks limit it to the same machine.
- The `/bob-api/term` WebSocket requires an `Origin`, but a non-browser client sets that header
  itself. The connection is piped to the terminal host, whose own Unix socket is limited to the
  owner (mode `0o600`; a Windows pipe's default access lets only its creator write), so the HTTP path gives other local accounts the input and output of the
  user's terminals, including the orchestrator CLI. The peer and `Host` checks limit it to the
  same machine.

These are security-sensitive; route follow-up through the security process.

## See Also

- [routes, timeouts](routes.md) -- what these checks guard
- [ICA forwarder](ica-forwarder.md) -- the route that does not apply them
- [dev mode, terminal host](../dev-mode/terminal-host.md) -- the socket behind the WebSocket
