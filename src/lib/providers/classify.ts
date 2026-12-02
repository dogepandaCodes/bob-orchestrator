import type { ProviderId } from "../themes";
import type { ModelOption } from "./types";
import { providerOfText } from "../../../mcp/term/shellTheme.mjs";

/**
 * A gateway serves one mixed catalog — Anthropic, OpenAI, Google, watsonx and
 * more, side by side. The app is built around three providers, so each model
 * has to be sorted into one of them or left out.
 *
 * Matches anywhere in the id or label, so vendor-prefixed ids like
 * `anthropic/claude-sonnet-5` or `openai/gpt-5.1` sort the same as bare ones.
 * Anything that fits none — IBM Granite, Llama, Mistral on watsonx — returns
 * null and is dropped: there is no fourth provider for it to live under.
 *
 * The rules live in mcp/term/shellTheme.mjs, which the terminal host shares.
 */
export function providerOfModel(model: ModelOption): ProviderId | null {
  return providerOfText(`${model.id} ${model.label}`);
}

/** The slice of a mixed catalog that belongs to one provider. */
export function modelsFor(provider: ProviderId, catalog: ModelOption[]): ModelOption[] {
  return catalog.filter((m) => providerOfModel(m) === provider);
}
