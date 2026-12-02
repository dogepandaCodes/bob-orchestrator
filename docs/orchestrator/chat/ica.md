<!-- title: ICA Connection -->
<!-- keywords: ICA, gateway, chat-models, connectViaIca, servers -->
<!-- summary: How one ICA API key connects every provider through the gateway's OpenAI-compatible catalog. -->
# ICA Connection

IBM Consulting Advantage (ICA) serves models from several vendors behind one key. The chat
reaches it in OpenAI format through the app's [provider proxy](../accounts/proxy.md), which
accepts only `https` gateways under `ibm.com`.

## Servers

| Label | Base URL |
|---|---|
| Global | `https://api.servicesessentials.ibm.com/v1` |
| Global beta | `https://api.nextgen-beta.ica.ibm.com/ica/v1` |

Any other `https` base under `ibm.com` is accepted and named by its host. A pasted base loses a
trailing `/` and `/chat-models` or `/chat-models/models`; a bare known host gets its server's
path. A base that is not `https` or not under `ibm.com` is refused before any request.

## Connecting

1. The credential is `{ key, baseUrl: "<base>/chat-models", wire: "openai", via: "ica" }`.
2. The OpenAI adapter lists the catalog through that base, with the key not yet saved.
3. Each model is sorted into a provider by its id and label:

| Provider | Matches |
|---|---|
| `claude` | `claude` or `anthropic` |
| `gemini` | `gemini` or `google` |
| `chatgpt` | `gpt`, `o<digit>` or `chatgpt` at the start or after `/` or `:`, or the word `openai` |

   Names containing `gpt-oss` or `gemma` belong to none.
4. The key is saved once for every provider with at least one model; providers with none keep
   their existing connection and are reported as missing. Unsorted models are listed.

## Errors

- A `404` says nothing was found at that gateway, and names the paths the servers use.
- An `Unknown icaKey` answer adds that the key must come from ICA's API keys page, not a Coding
  Agents key.
- A catalog with nothing sortable fails, naming up to six of its models.

## Usage link

The ICA-connected card on the Dashboard shows a link labeled "View usage in ICA" to ICA's
Settings > Usage page, derived from the base: the host without `api.`, the path before `/v1`,
then `/settings/usage`. The Dashboard shows no budget figure.

## Tools

Only ICA credentials are offered the team's tools in the chat; see
[turn loop, sending](turn-loop.md). Dev mode's agent keys are separate; see
[dev mode, models](../dev-mode/models.md).

## See Also

- [accounts, provider proxy](../accounts/proxy.md) -- how the requests reach ICA
- [keys, storage](keys.md) -- where the credential is kept
- [providers, openai wire](providers.md) -- the adapter used
