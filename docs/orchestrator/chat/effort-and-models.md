<!-- title: Effort and Model Catalogs -->
<!-- keywords: reasoning effort, model catalog, cache, learned refusals, noTools -->
<!-- summary: Which effort levels each model is offered, what the browser learns, and how catalogs are cached. -->
# Effort and Model Catalogs

## Effort levels offered

Levels: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. A vendor prefix such as
`anthropic/` is ignored when matching the model id.

| Provider | Model id contains | Levels |
|---|---|---|
| `claude` | `haiku` | None offered |
| `claude` | `opus-4-6`, `sonnet-4-6` | `low` to `high`, `max` |
| `claude` | `opus-5`, `sonnet-5`, `fable`, `mythos`, `opus-4-7`, `opus-4-8` | `low`, `medium`, `high`, `xhigh`, `max` |
| `gemini` | `3.6-flash`, `3.5-flash-lite` | `minimal` to `high` |
| `gemini` | `gemini-3`, `gemini-2.5` | `low` to `high` |
| `chatgpt` | Starts with `o<digit>`, `gpt-5` or `gpt-6` | `minimal` to `max` |
| Any other | | None offered; nothing is sent |

The default is `medium`, or the middle of what remains. The choice is kept per provider.

## Learned refusals

| Storage key | Holds | Written when |
|---|---|---|
| `orchestrator.effort.v1` | Levels still offered per `<provider>:<model>` | A model refuses a level: the levels the error lists as supported, else all but the refused one |
| `orchestrator.noTools.v1` | Models that refused tools | A tools refusal |

## Model catalogs

- Each connected provider's catalog loads when the keys change. Through a gateway, only the
  models sorted to that provider are kept.
- Catalogs are cached in `orchestrator.models.v2` for one hour, per provider, with the last eight
  characters of the key to notice a changed key. An empty list is never cached.
- Until a catalog loads, the adapter's short fallback list is offered.
- A model the provider refuses at send time is dropped from the catalog and the cache.
- The selected model is kept per provider; if it leaves the list, the first fallback model is
  preferred when the catalog has it, else the first in the list.

## See Also

- [turn loop, retries](turn-loop.md) -- where refusals are detected
- [providers, listing models](providers.md) -- how each catalog is fetched
- [keys, storage](keys.md) -- the other browser storage keys
