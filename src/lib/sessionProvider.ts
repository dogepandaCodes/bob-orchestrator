import { providerOfCli } from "../../mcp/term/shellTheme.mjs";
import type { ProviderId } from "./themes";
import type { TermSession } from "./term";

/**
 * The provider behind the orchestrator's CLI: Claude Code is Claude and Codex is
 * ChatGPT; OpenCode serves any model, so the model it runs on decides. Null when
 * that is not known. The terminal host works it out the same way (shellTheme.mjs).
 */
export function providerOfSession(session: TermSession): ProviderId | null {
  return providerOfCli(session.cli, session.auth?.model);
}
