# Chat Overview

The browser-side chat: how a reply is produced, the provider adapters, the ICA connection, effort and model catalogs, and stored keys.

- [turn loop, tool rounds, prompt](turn-loop.md) -- sending, the system prompt with playbook and facts, tool rounds, retries, stop
- [providers, adapters, wire formats](providers.md) -- Anthropic, OpenAI and Gemini adapters, model listing, errors
- [ICA connection, gateway, catalog](ica.md) -- servers, connecting with one key, sorting the catalog into providers
- [effort, model catalogs, learned refusals](effort-and-models.md) -- effort levels per model, what is learned, catalog cache
- [keys, credentials, storage](keys.md) -- credential fields, browser storage, migration, Known defects
