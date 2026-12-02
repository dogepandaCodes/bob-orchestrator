import { defaultLevel } from "../../mcp/term/modelInfo.mjs";
import type { AgentKeys } from "./agentKeys";
import type { DevSession, HackerAuth, HackerCli, HackerCliId } from "./bob";
import type { Effort } from "./providers";
import type { ProviderId } from "./themes";

const tierOf = (id: string) => /opus|sonnet|haiku/i.exec(id)?.[0].toLowerCase();
const bare = (id: string) => id.slice(id.lastIndexOf("/") + 1);

export interface StartChoiceInput {
  cli: HackerCliId;
  spec?: HackerCli;
  kind: "ica" | "login";
  stored: AgentKeys;
  resume?: DevSession;
  chatModel?: string;
  chatEffort?: Effort;
  active?: ProviderId | null;
}

export interface StartChoice {
  chatApplies: boolean;
  fromRecord: boolean;
  loginModel?: string;
  pickedLogin?: string;
  icaModel?: string;
  effort: string;
  chosenEffort: string;
  model?: string;
}

/**
 * Shared model and effort resolution for HackerLaunch and direct resume.
 */
export function resolveStartChoice({
  cli,
  spec,
  kind,
  stored,
  resume,
  chatModel,
  chatEffort,
  active = null,
}: StartChoiceInput): StartChoice {
  const model = stored.last?.model ?? {};
  const loginModels = stored.last?.loginModel ?? {};
  const efforts = stored.last?.effort ?? {};
  const own = spec?.own ?? [];

  // The chat's pick applies when the chat is connected and its provider is this CLI's own, or the CLI is OpenCode.
  // A conversation being reopened goes by its own record instead.
  const chatApplies =
    !resume &&
    Boolean(chatModel) &&
    active !== null &&
    (cli === "opencode" || (cli === "claude" && active === "claude") || (cli === "codex" && active === "chatgpt"));

  // With the CLI's own account the model must be one it offers: the one of the chat model's tier for Claude Code
  // (a Fable or any other id maps to none), Codex's slug as it is.
  const chatLogin = (() => {
    if (!chatModel) return undefined;
    const id = bare(chatModel);
    if (cli === "codex") return own.find((m) => m.id === id)?.id;
    const tier = cli === "claude" ? tierOf(id) : undefined;
    return tier ? own.find((m) => tierOf(m.id) === tier)?.id : undefined;
  })();

  // A stored or recorded model the CLI no longer offers (an old `default`) is as if none was stored.
  const storedLogin = own.find((m) => m.id === loginModels[cli])?.id;

  // The record's own model, when signing in the way it did: an own account's must still be one the CLI offers.
  const rec = resume && resume.auth.kind === kind ? resume.auth : null;
  const recModel = rec?.model ?? undefined;
  const recLogin = kind === "login" && recModel && own.some((m) => m.id === recModel) ? recModel : undefined;
  const fromRecord = rec !== null && (kind === "ica" || recLogin !== undefined);

  // The model came from the chat, the record or the last start; else it is the CLI's first.
  const pickedLogin = chatApplies ? chatLogin : (recLogin ?? storedLogin);
  const loginModel = pickedLogin ?? own[0]?.id;
  const icaModel = chatApplies ? chatModel : fromRecord ? recModel : model[cli];
  const loginEntry = own.find((m) => m.id === loginModel);
  const levels = kind === "login" ? (loginEntry?.efforts ?? []) : (spec?.icaEfforts ?? []);
  const stale = efforts[kind]?.[cli] ?? "";
  const recEffort = fromRecord ? (rec?.effort ?? "") : "";

  // From the chat: its effort, if the own account's model takes it (the host checks an ICA key's). Else the stored one.
  const chosenEffort: string = chatApplies
    ? chatEffort && chatEffort !== "none" && (kind === "ica" || levels.includes(chatEffort))
      ? chatEffort
      : ""
    : fromRecord
      ? recEffort && (kind === "ica" || levels.includes(recEffort))
        ? recEffort
        : ""
      : levels.includes(stale)
        ? stale
        : "";

  // None chosen, or not taken: the model's default level, as the host picks it. Empty for a model with no levels.
  const effort = chosenEffort || (defaultLevel(levels, loginEntry?.defaultEffort) ?? "");

  return {
    chatApplies,
    fromRecord,
    loginModel,
    pickedLogin,
    icaModel,
    effort,
    chosenEffort,
    model: kind === "ica" ? icaModel : loginModel,
  };
}

export type ResumeAuthResult =
  | { ok: true; auth: HackerAuth }
  | {
      ok: false;
      reason: "not-installed" | "no-key" | "no-gateway" | "no-models" | "kind-unsupported";
      message: string;
    };

/**
 * Checks whether a dev-mode session record can be reopened directly with stored credentials,
 * resolving the auth payload or a specific sign-in reason if unavailable.
 */
export function resumeAuth(
  rec: DevSession,
  stored: AgentKeys,
  cli: HackerCli | undefined,
): ResumeAuthResult {
  const cliName = cli?.name ?? rec.cliName;
  if (!cli || !cli.installed) {
    return {
      ok: false,
      reason: "not-installed",
      message: `${cliName} is not installed.`,
    };
  }

  const kind = rec.auth.kind;
  if (!cli.auth.includes(kind)) {
    return {
      ok: false,
      reason: "kind-unsupported",
      message: `${cliName} does not support signing in with ${kind === "ica" ? "an ICA key" : "its own account"}.`,
    };
  }

  if (kind === "ica") {
    const keyId = cli.agentKey;
    const key = keyId ? stored.keys[keyId] : undefined;
    if (!key) {
      return {
        ok: false,
        reason: "no-key",
        message: `${cliName}'s ICA key isn't saved in this browser any more. Enter it to resume.`,
      };
    }

    const gateway = rec.auth.gateway ?? stored.gateway;
    if (!gateway) {
      return {
        ok: false,
        reason: "no-gateway",
        message: `${cliName}'s ICA gateway isn't configured. Set it to resume.`,
      };
    }

    const auth: HackerAuth = {
      kind: "ica",
      key,
      gateway,
      ...(rec.auth.model ? { model: rec.auth.model } : {}),
      ...(rec.auth.effort ? { effort: rec.auth.effort } : {}),
    };

    return { ok: true, auth };
  }

  // Own-account login
  const own = cli.own ?? [];
  if (own.length === 0) {
    return {
      ok: false,
      reason: "no-models",
      message: `${cliName} isn't signed in: its models couldn't be read. Sign in to resume.`,
    };
  }

  // A record model no longer offered is not a sign-in problem:
  // fall back the way the launcher does (last used, else first), and keep effort only if that model takes it.
  const choice = resolveStartChoice({
    cli: rec.cli,
    spec: cli,
    kind: "login",
    stored,
    resume: rec,
  });

  const auth: HackerAuth = {
    kind: "login",
    ...(choice.model ? { model: choice.model } : {}),
    ...(choice.effort ? { effort: choice.effort } : {}),
  };

  return { ok: true, auth };
}

/**
 * Refusals from the terminal host when validating a stored conversation (mcp/term/host.mjs storedConversation).
 * These indicate the conversation itself cannot be resumed, rather than an authentication failure.
 */
export function isResumeRefusal(message: string): boolean {
  return (
    message.includes("no longer in the history") ||
    message.includes("Switch to that repo first") ||
    message.includes("Open that CLI to resume it") ||
    message.includes("OpenCode conversations can't be resumed yet") ||
    message.includes("Claude Code no longer has that conversation") ||
    message.includes("has no thread to resume") ||
    message.includes("isn't a conversation id")
  );
}

/** Why a dev conversation can't be reopened, from what the host refuses. */
export function whyNotResumable(s: DevSession): string {
  if (s.cli === "opencode") return "OpenCode conversations can't be resumed yet";
  if (s.cli === "claude") return "Claude Code no longer has this conversation";
  return `${s.cliName} has no conversation to resume`;
}
