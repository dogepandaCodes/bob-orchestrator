# Bridge Overview

The two dev-server plugins between the page and everything else: `/bob-api` to the MCP server and terminal host, and `/ica-gw` to ICA.

- [routes, timeouts, errors](routes.md) -- every `/bob-api` route, its server method, limits and status codes
- [local-only checks, Known defects](local-only-checks.md) -- loopback, Host and Origin checks and what they leave open
- [ICA forwarder, /ica-gw](ica-forwarder.md) -- forwarding to IBM hosts, header rules, the model log line; no longer used by the chat
