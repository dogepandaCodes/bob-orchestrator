<!-- title: Chat Turn Loop -->
<!-- keywords: chat turn, tool rounds, grounding prompt, facts, stop -->
<!-- summary: How one chat reply is produced: history, system prompt, tool rounds, retries and stop. -->
# Chat Turn Loop

The chat runs in the browser. One reply can take many requests to the model when the model calls
the team's tools.

## Sending

1. The history is every earlier turn without errors or empty text, flattened to `{ role, text }`:
   no vendor objects, so another provider can continue the thread.
2. Facts are every tool result gathered on earlier turns.
3. Tools are offered only when the credential came through ICA (`via` is `ica`), the tool list is
   not empty, and the model is not on the browser's list of models that refused tools.
4. The adapter for the credential's wire format streams the reply.

## System prompt

| Part | When |
|---|---|
| "The user's repository is <repo>..." and a note that results passed the security filter | Tools offered |
| The server's playbook | Tools offered and the status carried one |
| Facts Bob returned earlier, verbatim, headed `### <tool> <arguments>` | Any facts |

Only the latest result per tool and arguments is kept, only facts from the current repo, and each
is cut at 12,000 characters with a note to call the tool again for the rest. Facts travel even
when tools are not offered, so a switch to another provider keeps them.

## Tool rounds

1. When the reply stops to call tools, every call in that round runs at once through
   `POST /bob-api/call`. Arguments that are not valid JSON come back as an error result.
2. Each call shows on the page as a running fact, then as done, error or stopped. A `git_push` or
   `create_pull_request` stays running while it waits for the user to allow it in the app's
   approval dialog; see [git tools](../team-tools/git-tools.md).
3. The round's text, calls and results are appended, and the model is asked again.
4. There is no cap on rounds or calls; the loop ends when the model stops calling tools.

## Retries on the first request

| Refusal | Detected by | Then |
|---|---|---|
| Effort level | A `400` whose message names `reasoning_effort`, `output_config`, `thinking_level`, `thinkingConfig` or effort | The refusal is learned, the reply restarts at the model's default, and a note says so |
| Tools | A `400` or `422` naming tools, function calls or `tool_choice` | The model is added to the no-tools list, the reply restarts without tools, and a note says so |

## Errors and stop

- Any other failure becomes the reply's text, marked as an error. If it reads as the model being
  gone (`404`, not found, not supported, does not exist), the model is dropped from the catalog.
- Stop aborts the request and every tool call in flight; calls still running are marked
  `stopped`. An empty reply is removed only if it also has no facts; a reply with trace facts but
  no text is kept.
- Loading a saved conversation stops any stream and replaces the thread. Calls that were in
  flight when it was saved are marked `stopped`, and assistant turns with no text and no facts are
  dropped.
- Stop, clearing the thread and loading a conversation all abort the reply in flight. Each send
  owns its own abort controller, so a stopped reply is told apart from the send that follows it.

## Late completion

A stopped or superseded reply can settle after a new send has started. Its late completion is
ignored:

- Text, usage, the served model, finished tool results and failures from an aborted reply are not
  written, and no further tool round or retry starts. A failure that follows an abort teaches the
  catalog and the refusal lists nothing.
- The clean-up of the stopped reply's own turn still runs: calls still running are marked
  `stopped`, and an empty reply without facts is removed.
- The stream state and the abort handle are cleared only by the send that still owns them. A new
  send keeps the streaming flag set and stays stoppable when an older reply settles late.

## Turn fields

A reply records `provider`, `model` (asked for), `served` (the model the stream named), `effort`
(applied, absent when the default was used), `usage` (summed across rounds), `note`, `error` and
`facts`.

## See Also

- [providers, adapters](providers.md) -- the wire formats
- [effort, model catalogs](effort-and-models.md) -- what is learned and stored
- [architecture, request flow](../architecture/request-flows.md) -- the server side of a call
- [team tools, playbook](../team-tools/playbook.md) -- the instructions in the prompt
