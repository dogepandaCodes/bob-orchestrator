# Bridge Overview

The bridge between the page and everything else, `mcp/web/api.mjs`: `/bob-api` to the MCP server and terminal host, and `/ica-gw` to ICA. The `vite` dev server mounts it, and so does the [desktop app](../build/desktop-app.md)'s own server. It also lists the pushes and pull requests waiting for the user's approval, and, connected to a [remote host](../remote/overview.md), sends its repository routes there.

- [routes, timeouts, errors](routes.md) -- every `/bob-api` route, its server method, limits and status codes
- [local-only checks, Known defects](local-only-checks.md) -- loopback, Host and Origin checks and what they leave open
- [ICA forwarder, /ica-gw](ica-forwarder.md) -- forwarding to IBM hosts, header rules, the model log line; no longer used by the chat
