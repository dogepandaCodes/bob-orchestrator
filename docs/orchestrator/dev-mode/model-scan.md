<!-- title: Model Scan -->
<!-- keywords: model scan, early start, probe queue, background scan, aliases -->
<!-- summary: How an ICA start takes its model before every probe has answered, and how the scan then finishes. -->
# Model Scan

Checking an ICA key tries each model of the CLI's family once (see [models](models.md)). A start,
new or resumed, does not wait for all of them: it takes its model as soon as the order below
settles it, and the same scan goes on in the background for that session.

## Order

Models are tried in the order a start would take them:

1. Each requested model (the chat's or the last used), by exact id, then any id that differs only
   by a vendor prefix (the part before the last `/`).
2. The CLI's default patterns, in their usual order (see [starting model](models.md)).
3. The rest, in the menu order (Opus, Sonnet, Haiku, then others, newest first).

## Queue

- At most six probes of a scan run at once. A worker that finishes takes the first model in the
  order that has not been started, so higher-ranked models are asked first and no model is asked
  twice. Each probe keeps its request and its 30-second limit; none waits for another.
- One scan serves every open of the same CLI, gateway and key. An open that finds one running
  joins it, and its requested model moves ahead of the models not yet started.

## Early start

The start takes the first model in the order that answered usable, once every model ahead of it
has been refused. A lower-ranked model that answers sooner never takes the start: it waits for
the ones ahead. The failures stay as they were: the gateway refusing the key, no family models
listed, and every model refused (which names the first refusal). The session opens with `models`
and `refused` holding what has answered so far.

## Finishing

When the scan ends, one `session` frame on the existing WebSocket carries the full `models`,
`refused`, `labels` and `efforts`, for that session only. A scan ending after its session closed
or was replaced changes nothing. The current model, the effort and the running CLI are not
changed, and nothing restarts.

## What the CLI is given

| CLI | At start | After the scan |
|---|---|---|
| Claude Code | The `opus`, `sonnet` and `haiku` aliases map to verified models only; a tier with none yet uses the start's model | The full mapping is kept for the next restart; the running CLI's environment is not rewritten, so after a switch inside the running session the aliases keep their start mapping until the next restart |
| OpenCode | Its config sets `model: "ica/<id>"` and lists verified models; help detection adds `--standalone` and older `--model ica/<id>` if supported | A restart or switch writes it again from the latest list; the running config is not rewritten |
| Codex | Only the start's model | Nothing changes |

## Remembering

- Only a complete, successful scan is remembered, for 30 minutes. An early partial result and a
  failed scan are not.
- Results are handed out as copies, so a session's lists never change the remembered ones, and a
  scan finishing late cannot alter another session's lists.
- While an open is under way, before its session exists, a second open is refused with "Dev mode
  is already starting. Try again in a moment." and cannot overwrite it.

## Tradeoff

Until the scan ends, the Model menu offers only verified models, and a model not yet answered is
in neither `models` nor `refused`. A Claude Code alias may point at the start's model until the
next restart. The wait is bounded by the remaining probes, 30 seconds each at most.

## See Also

- [models, usable, switching](models.md) -- the checks, the order and the model menu
- [CLIs, ICA sign-in](clis.md) -- where the verified models reach each CLI
- [terminal host, session](terminal-host.md) -- the open route and the session frame
