import { useCallback, useEffect, useState } from "react";
import { useRef } from "react";
import type { ProviderId } from "./themes";
import {
  EFFORT_LABEL,
  adapterFor,
  type Credential,
  isEffortRejection,
  learnRejection,
  modelsFor,
  type ChatMessage,
  type Effort,
  type ModelOption,
  type StreamResult,
  type ToolRound,
  type ToolSpec,
  type Usage,
} from "./providers";
import type { KeyMap } from "./keys";
import { groundingPrompt, runTool, type Fact, type ToolOutcome } from "./bob";
import { markStored } from "./sessions";

export interface Turn {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Which provider produced this turn — drives the avatar, not the theme. */
  provider: ProviderId;
  /** What was asked for. */
  model?: string;
  /** What the response says answered — absent when it named no model. */
  served?: string;
  /** The effort actually applied — absent when the model's default was used. */
  effort?: Effort;
  usage?: Usage;
  /** Something the user should know about how this reply was produced. */
  note?: string;
  error?: boolean;
  /** What Bob was asked while producing this reply, in order. */
  facts?: Fact[];
}

// Time-stamped as well as counted: a hot reload of this module restarts the
// counter while the turns it numbered are still on screen, and a reused id
// would patch the wrong turn. So would turns restored from a saved session.
let seq = 0;
const nextId = () => `t${Date.now().toString(36)}${(++seq).toString(36)}`;

/* ------------------------------------------------------------------ models */

const CACHE_KEY = "orchestrator.models.v2";
const CACHE_TTL = 60 * 60 * 1000;

interface CacheEntry {
  fp: string;
  at: number;
  models: ModelOption[];
}
type Cache = Partial<Record<ProviderId, CacheEntry>>;

/** Enough to notice the saved key changed: its last four characters and when it was saved. */
const fingerprint = (cred: Credential) => `${cred.hint ?? ""}|${cred.updated ?? ""}`;

function readCache(): Cache {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === "object" ? (parsed as Cache) : {};
  } catch {
    return {};
  }
}

function writeCache(cache: Cache): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Non-fatal: the catalog is just re-resolved next load.
  }
}

/**
 * Resolving a catalog can be expensive — Gemini probes every candidate to find
 * out what the key may actually call. Seed the cache from whoever paid that
 * cost first (key verification) so it is not paid twice.
 */
export function primeModelCache(provider: ProviderId, cred: Credential, models: ModelOption[]): void {
  if (models.length === 0) return;
  const cache = readCache();
  cache[provider] = { fp: fingerprint(cred), at: Date.now(), models };
  writeCache(cache);
}

export function useModels(keys: KeyMap) {
  const [catalog, setCatalog] = useState<Partial<Record<ProviderId, ModelOption[]>>>({});

  useEffect(() => {
    const ctl = new AbortController();
    const cache = readCache();

    for (const id of Object.keys(keys) as ProviderId[]) {
      const cred = keys[id];
      if (!cred) continue;

      const hit = cache[id];
      const fresh =
        hit &&
        hit.fp === fingerprint(cred) &&
        Date.now() - hit.at < CACHE_TTL &&
        hit.models.length > 0;

      if (fresh) {
        setCatalog((c) => ({ ...c, [id]: hit.models }));
        continue;
      }

      adapterFor(id, cred)
        .listModels(cred, ctl.signal)
        // A gateway returns every vendor's models; keep only this provider's.
        .then((all) => (cred.via ? modelsFor(id, all) : all))
        .then((models) => {
          if (models.length === 0) return;
          setCatalog((c) => ({ ...c, [id]: models }));
          primeModelCache(id, cred, models);
        })
        .catch(() => {
          // A failed catalog is not fatal — the fallback list still sends.
        });
    }
    return () => ctl.abort();
  }, [keys]);

  /**
   * Removes a model the provider rejected at call time. The probe cannot be
   * perfect, so a model that slips through is retired on first refusal rather
   * than offered again.
   */
  const dropModel = useCallback((provider: ProviderId, modelId: string) => {
    setCatalog((c) => {
      const list = c[provider];
      if (!list) return c;
      const next = list.filter((m) => m.id !== modelId);
      if (next.length === list.length) return c;

      // Keep the cache in step, or a reload resurrects it.
      const cache = readCache();
      const hit = cache[provider];
      if (hit) {
        cache[provider] = { ...hit, models: next };
        writeCache(cache);
      }
      return { ...c, [provider]: next };
    });
  }, []);

  return { catalog, dropModel };
}

/* -------------------------------------------------------------------- chat */

/** A refusal of the model itself, not of the request or the key. */
function isModelRejected(message: string): boolean {
  return (
    /\b404\b/.test(message) ||
    /no longer available|is not found|not found for|is not supported|does not exist/i.test(message)
  );
}

/** A refusal of the tools parameter — this model, through this gateway, can't call functions. */
function isToolsRejection(message: string): boolean {
  return /\b(400|422)\b/.test(message) && /\btools?\b|function[_ ]?call|tool_choice/i.test(message);
}

const NO_TOOLS_KEY = "orchestrator.noTools.v1";

function toolsRefused(model: string): boolean {
  try {
    const list = JSON.parse(localStorage.getItem(NO_TOOLS_KEY) ?? "[]");
    return Array.isArray(list) && list.includes(model);
  } catch {
    return false;
  }
}

function learnToolsRefusal(model: string): void {
  try {
    const list = JSON.parse(localStorage.getItem(NO_TOOLS_KEY) ?? "[]");
    const next = Array.isArray(list) ? list : [];
    if (!next.includes(model)) localStorage.setItem(NO_TOOLS_KEY, JSON.stringify([...next, model]));
  } catch {
    // Non-fatal: the next reply just asks again.
  }
}

// No ceiling on rounds or calls: a reply runs until the model stops calling
// tools, however many Bob runs the task takes. Stop is the user's control —
// it aborts every call in flight, which kills the Bob runs behind them.

/** What the chat needs to offer Bob to a model. */
export interface BobTools {
  specs: ToolSpec[];
  repo?: string;
  /** The server's playbook for leading the roles. */
  instructions?: string;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isAbort = (e: unknown) => e instanceof Error && e.name === "AbortError";

function addUsage(a: Usage, b: Usage): Usage {
  const out: Usage = { ...a };
  for (const [k, v] of Object.entries(b)) {
    if (typeof v === "number") out[k as keyof Usage] = (out[k as keyof Usage] ?? 0) + v;
  }
  return out;
}

export function useChat(
  keys: KeyMap,
  onModelRejected?: (provider: ProviderId, model: string) => void,
  bob?: BobTools | null,
) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const stop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  }, []);

  const clear = useCallback(() => {
    stop();
    setTurns([]);
  }, [stop]);

  /**
   * Puts a saved conversation on screen in place of the one there. A call that
   * was in flight when it was saved will never finish: it shows as stopped, and
   * a reply that never produced anything is dropped, as when Stop ends a send.
   */
  const load = useCallback(
    (saved: Turn[]) => {
      stop();
      const next = saved
        .filter((t) => !(t.role === "assistant" && t.text.length === 0 && !t.facts?.length))
        .map((t): Turn =>
          t.facts?.some((f) => f.status === "running")
            ? { ...t, facts: t.facts.map((f) => (f.status === "running" ? { ...f, status: "stopped" } : f)) }
            : t,
        );
      markStored(next);
      setTurns(next);
    },
    [stop],
  );

  const send = useCallback(
    async (text: string, provider: ProviderId, model: string, effort?: Effort) => {
      const cred = keys[provider];
      if (!cred) return;

      const userTurn: Turn = { id: nextId(), role: "user", text, provider };
      const replyId = nextId();

      // The history sent upstream is everything before this reply, flattened to
      // the canonical shape — no vendor objects cross the boundary. What Bob
      // found earlier travels beside it as facts, for whichever model is next.
      let history: ChatMessage[] = [];
      let known: Fact[] = [];
      setTurns((prev) => {
        const next = [...prev, userTurn];
        history = next
          .filter((t) => !t.error && t.text.trim().length > 0)
          .map((t) => ({ role: t.role, text: t.text }));
        // Verbatim results stay true even if the reply around them failed.
        known = next.flatMap((t) => t.facts ?? []);
        return [...next, { id: replyId, role: "assistant", text: "", provider, model, effort }];
      });

      // Bob is offered through the ICA connection only, which always speaks the
      // OpenAI wire — the one adapter that implements tools.
      let useTools = Boolean(bob?.specs.length) && cred.via === "ica" && !toolsRefused(model);

      const ctl = new AbortController();
      abortRef.current = ctl;
      setStreaming(true);

      // Stop (and clear and load, through it) aborts this controller; a newer
      // send only takes over abortRef. An aborted run is a stopped one: it must
      // not write into anything but the clean-up of its own reply.
      const live = () => !ctl.signal.aborted;

      const patch = (fn: (t: Turn) => Turn) =>
        setTurns((prev) => prev.map((t) => (t.id === replyId ? fn(t) : t)));
      const addNote = (note: string) => patch((t) => ({ ...t, note: t.note ? `${t.note} ${note}` : note }));

      let written = 0; // characters of reply text so far — where the next trace sits
      let roundText = ""; // this round's words, replayed with its tool calls
      let newParagraph = false;
      const append = (chunk: string) => {
        if (!chunk || !live()) return;
        roundText += chunk;
        // Words after a tool call answer something new; don't run them on.
        if (newParagraph && written > 0) chunk = `\n\n${chunk}`;
        newParagraph = false;
        written += chunk.length;
        patch((t) => ({ ...t, text: t.text + chunk }));
      };

      // Each round is its own exchange with its own token count, and the reply
      // costs all of them. Within a round, fields land at different points in
      // the stream — merge, and skip undefined so a partial can't erase a total.
      let spent: Usage = {};
      let round: Usage = {};
      const mergeUsage = (u: Usage) => {
        if (!live()) return;
        for (const [k, v] of Object.entries(u)) {
          if (typeof v === "number") round[k as keyof Usage] = v;
        }
        const total = addUsage(spent, round);
        patch((t) => ({ ...t, usage: total }));
      };

      /** Throws away a refused first attempt, before anything was built on it. */
      const restart = () => {
        written = 0;
        roundText = "";
        spent = {};
        round = {};
        patch((t) => ({ ...t, text: "", usage: undefined }));
      };

      let applied = effort;
      const rounds: ToolRound[] = [];
      const request = () =>
        adapterFor(provider, cred).stream({
          cred,
          model,
          messages: history,
          system: groundingPrompt(known, { repo: bob?.repo, tools: useTools, instructions: bob?.instructions }),
          effort: applied,
          tools: useTools ? bob?.specs : undefined,
          rounds: useTools ? rounds : undefined,
          onText: append,
          onUsage: mergeUsage,
          onModel: (id) => {
            if (live()) patch((t) => (t.served === id ? t : { ...t, served: id }));
          },
          signal: ctl.signal,
        });

      // The first request finds out what this model accepts; later rounds
      // inherit the answer.
      const opening = async (): Promise<StreamResult | void> => {
        for (;;) {
          try {
            return await request();
          } catch (e) {
            // A stopped run learns nothing from the failure it was cut off by.
            if (!live()) throw e;
            const message = errorText(e);
            // A refused effort level must not cost the reply: remember the
            // refusal so the selector stops offering it, and answer at the
            // model's default instead. Checked before the model-rejection test
            // below, whose "is not supported" would otherwise match OpenAI's
            // effort wording and delete the whole model from the catalog.
            if (applied && /\b400\b/.test(message) && isEffortRejection(message)) {
              learnRejection(provider, model, applied, message);
              addNote(`${EFFORT_LABEL[applied]} effort isn't accepted by ${model}, so this reply used the model's default.`);
              applied = undefined;
              restart();
              patch((t) => ({ ...t, effort: undefined }));
              continue;
            }
            // Likewise a model that can't take tools still gets to answer.
            if (useTools && isToolsRejection(message)) {
              learnToolsRefusal(model);
              addNote(`${model} can't call tools through ICA, so Bob wasn't consulted for this reply.`);
              useTools = false;
              restart();
              continue;
            }
            throw e;
          }
        }
      };

      try {
        let result = await opening();
        for (;;) {
          const calls = useTools ? (result?.toolCalls ?? []) : [];
          if (calls.length === 0 || !live()) break;

          // All at once: a model asks for several in one turn when they are
          // independent — that is the fan-out. The server queues Bob runs past
          // its own limit, so this never floods the machine.
          const pending = calls.map(
            (call): Fact => ({ id: nextId(), tool: call.name, args: call.args, at: written, status: "running" }),
          );
          patch((t) => ({ ...t, facts: [...(t.facts ?? []), ...pending] }));
          const results: ToolRound["results"] = await Promise.all(
            calls.map(async (call, i) => {
              const fact = pending[i];
              const started = performance.now();
              let outcome: ToolOutcome;
              try {
                outcome = await runTool(call, ctl.signal);
              } catch (e) {
                if (isAbort(e)) throw e;
                // The model hears about a broken bridge and can answer without it.
                outcome = { text: errorText(e), isError: true };
              }
              const settled: Fact = {
                ...fact,
                status: outcome.isError ? "error" : "done",
                result: outcome.text,
                ms: Math.round(performance.now() - started),
                trace: outcome.trace,
              };
              if (live()) {
                patch((t) => ({ ...t, facts: (t.facts ?? []).map((f) => (f.id === fact.id ? settled : f)) }));
              }
              return { id: call.id, content: outcome.isError ? `Error: ${outcome.text}` : outcome.text };
            }),
          );

          rounds.push({ text: roundText, calls, results });
          roundText = "";
          newParagraph = true;
          spent = addUsage(spent, round);
          round = {};
          if (!live()) break;
          result = await request();
        }
      } catch (e) {
        if (!isAbort(e) && live()) {
          const message = errorText(e);
          if (!isEffortRejection(message) && !isToolsRejection(message) && isModelRejected(message)) {
            onModelRejected?.(provider, model);
          }
          patch((t) => ({ ...t, text: message, error: true }));
        }
      } finally {
        // A call cut short by Stop never returned anything — it is not a fact.
        patch((t) =>
          t.facts?.some((f) => f.status === "running")
            ? { ...t, facts: t.facts.map((f) => (f.status === "running" ? { ...f, status: "stopped" } : f)) }
            : t,
        );
        // Drop an assistant turn that never produced anything (a clean abort).
        setTurns((prev) =>
          prev.filter((t) => !(t.id === replyId && t.text.length === 0 && !t.facts?.length)),
        );
        // Only the run that still owns the controller clears it: after Stop and
        // a new send, abortRef and streaming belong to the new run.
        if (abortRef.current === ctl) {
          abortRef.current = null;
          setStreaming(false);
        }
      }
    },
    [keys, onModelRejected, bob],
  );

  return { turns, streaming, send, stop, clear, load };
}
