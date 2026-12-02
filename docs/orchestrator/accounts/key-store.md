<!-- title: Key Store -->
<!-- keywords: credentials table, sealed keys, AES-GCM, keys function, CREDENTIALS_KEY -->
<!-- summary: Where each user's provider keys are kept, how they are sealed, and the keys function. -->
# Key Store

Each user's provider keys live in the `public.credentials` table, sealed. The page sends a key
once, to save it; afterwards it knows only the connection's shape and the key's last four
characters.

## Table

| Column | Meaning |
|---|---|
| `user_id`, `provider` | The key: one row per user and provider (`claude`, `chatgpt`, `gemini`); deleted with the user |
| `wire` | `anthropic`, `openai` or `gemini` |
| `base_url` | A gateway's base (ICA), or null for the provider's own endpoint |
| `via` | `ica` or null |
| `workspace_id` | Anthropic organization-scoped keys only |
| `key_ciphertext` | The sealed key |
| `key_hint` | The key's last four characters |
| `created_at`, `updated_at` | Timestamps |

Row-level security is on with no policies, and the browser's roles (`anon`, `authenticated`)
hold no privileges on the table. Only the two functions, with the project's secret key, read or
write it, and every query names one user.

## Sealing

Keys are encrypted with AES-256-GCM under `CREDENTIALS_KEY`, a secret only the functions hold.
Each is bound to its user and provider, so a ciphertext copied to another row does not open.
The format is `v1.<iv>.<ciphertext>`, base64; the version leaves room to rotate the secret.

## The keys function

| Request | Does |
|---|---|
| `GET` | Lists the user's connections, without keys |
| `POST {action: "test", cred, method, path, body}` | Sends one request with a key not yet saved: only listing models, or Gemini's `countTokens`; the provider's answer comes back as is |
| `POST {action: "save", providers, cred}` | Seals the key once per provider named and saves it; answers with the list |
| `DELETE ?provider=<id>` | Removes that connection; answers with the list |

A key must be 8 to 1000 printable characters with no spaces. Without a base URL the wire must be
the provider's own; a base URL must pass the [proxy's rule](proxy.md); a workspace id goes with
the `anthropic` wire only; `via: "ica"` needs a base URL.

## Connecting

1. The connect dialog lists models with the key through `test`, as the adapter would.
2. On success it saves; ICA saves its one key for every provider it serves, each sealed alone.
3. The page keeps the answer: per provider the wire, base URL, `via`, workspace, last four
   characters and `updated_at`. A cached model list notices a new key by the last two.

The Dashboard shows a saved key as twelve dots and its last four characters. Changing a key means
disconnecting and connecting again.

## Keys from before sign-in

Keys the browser kept itself (`localStorage`, `orchestrator.keys.v1`) are offered once signed in:

- Move saves each key the account has no key for yet, one save per distinct key, then deletes
  the browser's copy; a gateway path of the old dev-server forwarder becomes the gateway's URL.
- Delete removes the browser's copy. Not now asks again at the next sign-in.

## Known defects

- No tool rotates `CREDENTIALS_KEY`; changing it makes every saved key unreadable until each
  provider is connected again.

These are security-sensitive; route follow-up through the security process.

## See Also

- [provider proxy](proxy.md) -- how a saved key is used
- [chat, keys](../chat/keys.md) -- the credential the page holds
- [setup, secrets](setup.md) -- `CREDENTIALS_KEY`
