<!-- title: Provider Proxy -->
<!-- keywords: chat function, proxy, allowlist, x-upstream, streaming, gateway hosts -->
<!-- summary: How the chat function forwards a provider request with the user's saved key. -->
# Provider Proxy

Every provider request goes through the `chat` function. The page still builds each request in
the provider's format and reads the answer itself; the function adds the key and base URL.

## Request

```
GET|POST <project>/functions/v1/chat?provider=<id>&path=<path relative to the base>
```

The body is the provider's own request. The page sends the user's access token as the bearer.

## Steps

1. The caller is checked with Supabase Auth's user endpoint; an answer is kept 30 seconds.
2. The user's row for the provider is loaded, and the path checked against the allowlist.
3. A saved base URL is checked again against the gateway rule.
4. A body over 10 MB is refused. The key is unsealed.
5. The request goes out with the wire's headers and `redirect: "manual"`.
6. The answer comes back with its status and body, streams included, marked `x-upstream`.

| Wire | Headers added | Default base |
|---|---|---|
| `anthropic` | `x-api-key`, `anthropic-version: 2023-06-01`, `anthropic-workspace-id` when saved | `https://api.anthropic.com/v1` |
| `openai` | `Authorization: Bearer <key>` | `https://api.openai.com/v1` |
| `gemini` | `x-goog-api-key` | `https://generativelanguage.googleapis.com/v1beta` |

Passed back: `content-type`, `retry-after` and rate-limit headers; nothing else. When the page
stops (the chat's Stop), the provider's stream is cancelled too.

## Allowlist

| Wire | Forwarded |
|---|---|
| `anthropic` | `GET /models`, `POST /messages` |
| `openai` | `GET /models`, `POST /chat/completions` |
| `gemini` | `GET /models`, `POST /models/<id>:countTokens`, `POST /models/<id>:streamGenerateContent` |

A query may hold only letters, digits and `_ . ~ = & -`. A model id starts with a letter or
digit and holds letters, digits, `.`, `_` and `-`.

A base URL must be `https` on a host in `GATEWAY_HOSTS` (default `ibm.com`, subdomains included),
with no credentials, port, query or fragment. The proxy holds keys inside Supabase's network, so
it never calls an address of the user's choosing.

## Errors

| Status | Cause |
|---|---|
| 401 | No valid session; the page then checks whether the session ended |
| 400 | Unknown provider |
| 403 | A request or saved base URL the proxy does not forward |
| 404 | No key saved for the provider |
| 413 | Body over 10 MB |
| 500 | The saved key cannot be unsealed |
| 502 | The provider could not be reached, or answered with a redirect |
| 503 | The function is missing a secret; the message names it |

These are JSON `{ error }` without `x-upstream`; the page shows their message as is.

## Known defects

- Supabase stops a function after 150 seconds on its free plan (400 on paid plans), which cuts
  off a longer reply.
- Whether ICA's gateways answer from Supabase's network is untested.

## See Also

- [key store, keys function](key-store.md) -- saving and testing keys
- [chat, providers](../chat/providers.md) -- the adapters that build each request
- [chat, ICA](../chat/ica.md) -- the gateway base URLs
