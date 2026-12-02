# MCP Server Overview

The `orchestrator-bob` stdio server: its protocol, the page's extra methods, the security filter on every result, and its settings.

- [protocol, JSON-RPC, cancellation](protocol.md) -- methods, version negotiation, tool results, errors, shutdown
- [page methods, orchestrator/status](page-methods.md) -- the non-MCP methods the web app uses, and the status object
- [security filter, redaction, levels](security-filter.md) -- none, restricted and private, redaction shapes, files never read
- [settings file, security, skills switch](settings.md) -- the shared settings file and its defaults
