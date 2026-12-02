<!-- title: Provider Adapters -->
<!-- keywords: adapters, Anthropic, OpenAI, Gemini, wire format -->
<!-- summary: The three provider adapters, the wire each speaks, and how each lists models and streams. -->
# Provider Adapters

The app knows three providers, `claude`, `chatgpt` and `gemini`. A credential names the wire
format it speaks; without one, each provider uses its own. The adapter is chosen by wire, so
Gemini served over an OpenAI-compatible gateway uses the OpenAI adapter while still showing as
Gemini.

## Adapters

| Wire | Default base | Auth headers | Stream request |
|---|---|---|---|
| `anthropic` | `https://api.anthropic.com/v1` | `x-api-key`, `anthropic-version: 2023-06-01`, `anthropic-workspace-id` when a workspace is set | `POST /messages`, `max_tokens` 16000 |
| `openai` | `https://api.openai.com/v1` | `Authorization: Bearer <key>` | `POST /chat/completions` |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `x-goog-api-key` | `POST /models/<model>:streamGenerateContent?alt=sse` |

A credential's `baseUrl` replaces the default base. The adapters send each request through the
[provider proxy](../accounts/proxy.md), which adds the base and the auth headers above. All
three read server-sent events and report text, token usage and the model the response names.

## Differences

| Topic | `anthropic` | `openai` | `gemini` |
|---|---|---|---|
| Tools | Not sent | Sent as functions; tool rounds replayed as assistant and tool messages | Not sent |
| Effort | `output_config.effort` | `reasoning_effort` | `generationConfig.thinkingConfig.thinkingLevel` |
| System prompt | `system` | A `system` message | `systemInstruction` |
| History | Leading assistant turns dropped | As is | Assistant role sent as `model` |
| Usage | Input at `message_start`, output at `message_delta` | Final chunk; `stream_options.include_usage` only without a `baseUrl` | `usageMetadata`, last value wins |

## Listing models

| Wire | Request | Kept |
|---|---|---|
| `anthropic` | `GET /models?limit=100` | All, labeled by `display_name` |
| `openai`, direct | `GET /models` | `gpt`, `o<digit>` and `chatgpt` ids, minus ids naming embed, audio, `tts`, `whisper`, `transcribe`, image, realtime, moderation, search or instruct, and snapshots (ids ending in a date or a four-digit number) |
| `openai`, with a `baseUrl` | `GET /models` | Everything except ids naming embed, audio, `tts`, `whisper`, `transcribe`, image, realtime, moderation, rerank or guard; labeled by `name` |
| `gemini` | `GET /models?pageSize=200` | Models with `generateContent`, without retirement wording in `displayName`, then each probed with a `countTokens` call, six at a time |

A Gemini model is dropped only when the probe's answer says it is no longer available or
deprecated; if every probe fails, the full list is kept. Lists are sorted newest version first.

## Errors

A non-2xx answer becomes `<Provider> <status>: <detail>` with a hint: out of API credit, check
the key (`401`, `403`), model not available to this key (`404`), or rate limited (`429`). The
detail is cut to 400 characters. The app server's own refusals (not signed in, no key saved) are
shown as it words them; a request that got no answer says so.

## See Also

- [ICA connection, gateway](ica.md) -- the gateway credential
- [turn loop, tools](turn-loop.md) -- how the adapters are driven
- [effort, model catalogs](effort-and-models.md) -- effort levels per model
