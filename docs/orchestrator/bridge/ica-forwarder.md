<!-- title: ICA Gateway Forwarder -->
<!-- keywords: /ica-gw, ICA gateway, forwarder, LiteLLM headers, CORS -->
<!-- summary: How the bridge forwards the page's ICA requests to IBM hosts, and what it logs. -->
# ICA Gateway Forwarder

The bridge's `/ica-gw` route (`mcp/web/api.mjs`) lets the page call an ICA server through the dev
server or the desktop app's server. The code
comment says ICA allows cross-origin calls only from IBM domains, so the browser cannot call it
directly; that is ICA's behavior and is not shown here. The page picks the server, so the target
is part of the path. The chat no longer uses it: its ICA requests go through the
[provider proxy](../accounts/proxy.md), and nothing in the page calls `/ica-gw` now.

## Request

```
<method> /ica-gw/<encodeURIComponent(gateway base URL)>/<path>
```

| Rule | Result if broken |
|---|---|
| The decoded base parses as a URL | `400` |
| Its protocol is `https:` and its host is `ibm.com` or ends with `.ibm.com` | `403` |
| The upstream answers | `502` naming the host |

- Forwarded: the method, the body (except for `GET`, `HEAD` or an empty body), and only the
  `authorization`, `content-type` and `accept` headers.
- Redirects are not followed (`redirect: 'manual'`).
- When the page closes the request, the upstream request is aborted.

## Response

The upstream status and headers come back, except `content-encoding`, `content-length`,
`transfer-encoding`, `connection`, `keep-alive`, `set-cookie`, `strict-transport-security` and
`alt-svc`. The body is streamed through as it arrives.

## Log line

For a path ending `/chat/completions`, the bridge logs one line (in the dev server's output, or the
desktop app's log): the model the request asked
for, the upstream status, the first `"model"` the response stream names, and any `x-litellm-*`
response header whose name mentions model, fallback, retries or api-base. Keys and message text
are not logged.

## Known defects

- The forwarder has none of the [local-only checks](local-only-checks.md). With the default
  host of `0.0.0.0`, any machine that can reach the dev server's port can send requests through
  this machine to any `https` host under `ibm.com`, including hosts reachable only from this
  machine's network. The `https`-only and `ibm.com` host rules, the three-header allow-list, and
  manual redirects limit it; the forwarder adds no credentials of its own. The desktop app's
  server listens on `127.0.0.1` only, so this applies to the dev server.

These are security-sensitive; route follow-up through the security process.

## See Also

- [chat, ICA connection](../chat/ica.md) -- the page side of these requests
- [local-only checks](local-only-checks.md) -- what the `/bob-api` routes apply
- [vite config, host](../build/vite-config.md) -- where the listen address is set
