import {
  apiError,
  networkError,
  readSSE,
  byNewest,
  type Adapter,
  type ChatMessage,
  type ModelOption,
} from "./types";
import { send } from "./transport";

// The app's server adds the key, the API version and, for an organization-scoped
// key, the workspace it was saved with.
const MAX_TOKENS = 16000;

/** Anthropic requires the first message to be `user`. */
function toAnthropic(messages: ChatMessage[]) {
  const out = messages.map((m) => ({ role: m.role, content: m.text }));
  while (out.length > 0 && out[0].role !== "user") out.shift();
  return out;
}

export const anthropic: Adapter = {
  id: "claude",
  label: "Anthropic",
  keyPlaceholder: "sk-ant-…",
  keyUrl: "https://console.anthropic.com/settings/keys",
  supportsWorkspace: true,

  fallbackModels: [
    { id: "claude-opus-5", label: "Claude Opus 5" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5" },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
  ],

  async listModels(cred, signal) {
    let res: Response;
    try {
      res = await send(cred, "anthropic", "/models?limit=100", { signal });
    } catch (e) {
      throw networkError("Anthropic", e);
    }
    if (!res.ok) throw await apiError(res, "Anthropic");
    const j = await res.json();
    const models: ModelOption[] = (j?.data ?? [])
      .map((m: any) => ({ id: String(m.id), label: String(m.display_name ?? m.id) }))
      .sort(byNewest);
    return models;
  },

  async stream({ cred, model, messages, system, effort, onText, onUsage, onModel, signal }) {
    const body = {
      model,
      max_tokens: MAX_TOKENS,
      stream: true,
      ...(system ? { system } : {}),
      ...(effort ? { output_config: { effort } } : {}),
      messages: toAnthropic(messages),
    };

    let res: Response;
    try {
      res = await send(cred, "anthropic", "/messages", { body, signal });
    } catch (e) {
      throw networkError("Anthropic", e);
    }
    if (!res.ok) throw await apiError(res, "Anthropic");

    await readSSE(res, (data) => {
      let ev: any;
      try {
        ev = JSON.parse(data);
      } catch {
        return;
      }
      if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") {
        onText(String(ev.delta.text ?? ""));
      } else if (ev.type === "message_start") {
        if (ev.message?.model) onModel?.(String(ev.message.model));
        // Input is known up front; output only becomes final at message_delta.
        const u = ev.message?.usage;
        if (u) {
          onUsage?.({
            input: Number(u.input_tokens ?? 0),
            cacheRead: Number(u.cache_read_input_tokens ?? 0) || undefined,
          });
        }
      } else if (ev.type === "message_delta" && ev.usage) {
        onUsage?.({ output: Number(ev.usage.output_tokens ?? 0) });
      } else if (ev.type === "error") {
        throw new Error(`Anthropic stream error: ${ev.error?.message ?? "unknown"}`);
      }
    });
  },
};
