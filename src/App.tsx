import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PROVIDERS,
  resolveVars,
  varsToStyle,
  type ProviderId,
} from "./lib/themes";
import { Sidebar, type Page } from "./components/Sidebar";
import { Dashboard } from "./pages/Dashboard";
import { Home } from "./pages/Home";
import { Context } from "./pages/Context";
import { Bob } from "./pages/Bob";
import { ConnectModal } from "./components/ConnectModal";
import { LoginModal } from "./components/LoginModal";
import { SignOutModal } from "./components/SignOutModal";
import { SwitchConfirmModal } from "./components/SwitchConfirmModal";
import MoveKeysModal from "./components/MoveKeysModal";
import BridgeStaleBanner from "./components/BridgeStaleBanner";
import { RemoteBanner, RemoteModal } from "./components/RemoteModal";
import { ApprovalPrompt } from "./components/ApprovalPrompt";
import { useRemote } from "./lib/remote";
import { IcaConnectModal } from "./components/IcaConnectModal";
import type { IcaConnection } from "./lib/ica";
import { ProviderBadge } from "./components/Logos";
import { ADAPTERS, defaultEffort, effortLevels, type Effort, type ModelOption } from "./lib/providers";
import { type Credential } from "./lib/providers";
import { deleteKey, fetchKeys, forgetKeys, localKeys, saveKey, type KeyMap } from "./lib/keys";
import { signOut, useAuth } from "./lib/auth";
import { loadDark, saveDark } from "./lib/theme";
import { primeModelCache, useChat, useModels } from "./lib/useChat";
import { useBob, type DevResumeRequest, type DevSession } from "./lib/bob";
import { adoptSessionId, currentSessionId, loadSession, startSessionId, type SavedSession } from "./lib/sessions";
import { makeDrafter } from "./lib/skillDraft";
import { makeSummarizer } from "./lib/summarize";
import { providerOfCli } from "../mcp/term/shellTheme.mjs";

const PROGRESS_THRESHOLD = 400;
const MIN_HOLD = 250;
const ACTIVE_KEY = "orchestrator.active.v1";

/** The provider chosen last time if it is still connected, else the first connected one. */
function pickActive(keys: KeyMap): ProviderId | null {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(ACTIVE_KEY);
  } catch {
    // blocked storage: fall through to the first one
  }
  if (saved && keys[saved as ProviderId]) return saved as ProviderId;
  return (Object.keys(keys) as ProviderId[])[0] ?? null;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function App() {
  const [page, setPage] = useState<Page>("home");
  // The signed-in user's connections: provider, gateway and the key's last
  // four characters. The keys themselves stay on the app's server.
  const auth = useAuth();
  const signedIn = auth.status === "signedIn";
  const userId = auth.user?.id ?? null;
  const [keys, setKeys] = useState<KeyMap>({});
  const [keysReady, setKeysReady] = useState(false);
  const [keysError, setKeysError] = useState<string | null>(null);
  const connected = useMemo(() => (Object.keys(keys) as ProviderId[]).filter((id) => !!keys[id]), [keys]);

  // Null until something is connected — seeding a provider here would show a
  // selection the user never made, and would defeat the `?? id` in connect().
  const [active, setActive] = useState<ProviderId | null>(null);
  useEffect(() => {
    try {
      if (active) localStorage.setItem(ACTIVE_KEY, active);
    } catch {
      // blocked storage: the choice lasts this visit
    }
  }, [active]);
  // The provider behind the open dev session, reported by Home. It sets the
  // theme while the session is open; `active` follows it once, quietly.
  const [devProvider, setDevProvider] = useState<ProviderId | null>(null);
  const [dark, setDark] = useState(loadDark);
  // Persist the raw choice (not `dark || darkDisabled`) so a reload keeps it.
  useEffect(() => saveDark(dark), [dark]);
  const [connectOpen, setConnectOpen] = useState(false);
  const [icaOpen, setIcaOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  // Working on another machine over ssh. ssh's questions (a passphrase, a new host's key) bring the dialog back.
  const remote = useRemote();
  const [remoteOpen, setRemoteOpen] = useState(false);
  const remotePrompt = remote?.prompt?.id ?? null;
  useEffect(() => {
    if (remotePrompt) setRemoteOpen(true);
  }, [remotePrompt]);

  // Sign-in, asked for with a reason; what the user was doing carries on once signed in.
  const [login, setLogin] = useState<{ reason?: string } | null>(null);
  const afterSignIn = useRef<(() => void) | null>(null);
  const requireSignIn = useCallback(
    (reason?: string, then?: () => void) => {
      if (signedIn) {
        then?.();
        return;
      }
      afterSignIn.current = then ?? null;
      setLogin({ reason });
    },
    [signedIn],
  );
  useEffect(() => {
    if (!signedIn || !login) return;
    setLogin(null);
    const then = afterSignIn.current;
    afterSignIn.current = null;
    then?.();
  }, [signedIn, login]);
  // A refused OAuth sign-in comes back with the reason: show it in the dialog.
  useEffect(() => {
    if (auth.error) setLogin((l) => l ?? {});
  }, [auth.error]);

  const { catalog, dropModel } = useModels(keys);
  const bob = useBob();
  // Stable across re-renders, so the chat only re-plans when the tools change.
  const bobTools = useMemo(
    () => (bob.specs.length ? { specs: bob.specs, repo: bob.status?.repo, instructions: bob.status?.instructions } : null),
    [bob.specs, bob.status?.repo, bob.status?.instructions],
  );
  const { turns, streaming, send, stop, clear, load } = useChat(keys, dropModel, bobTools);

  // A reload continues the chat the tab was on: its saved turns come back, if
  // nothing was typed meanwhile and the tab is still on that chat.
  const turnsRef = useRef(turns);
  turnsRef.current = turns;
  useEffect(() => {
    const id = currentSessionId();
    let gone = false;
    loadSession(id)
      .then((saved) => {
        if (gone || !saved?.turns.length || turnsRef.current.length > 0 || currentSessionId() !== id) return;
        load(saved.turns);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [load]);

  // The chat on screen stays saved; the next message starts a record of its own.
  const newChat = useCallback(() => {
    clear();
    startSessionId();
  }, [clear]);

  // Context asks to reopen a dev conversation; Home takes the request once it has the host's status.
  const [devResume, setDevResume] = useState<DevResumeRequest | null>(null);
  // A resumed chat's provider, asked for while a signed-in user's connections load.
  const pendingResume = useRef<ProviderId | null>(null);
  const resumeChat = (s: SavedSession) => {
    load(s.turns);
    adoptSessionId(s.id);
    setPage("home");
    pendingResume.current = null;
    const target = s.trail[s.trail.length - 1];
    if (!target) return;
    if (signedIn && !keysReady) {
      pendingResume.current = target;
      return;
    }
    if (target !== active && connected.includes(target)) switchTo(target);
  };

  // The account's connections, loaded at sign-in (again for another user).
  const loadKeys = useCallback(() => {
    if (!userId) return () => {};
    let gone = false;
    setKeysReady(false);
    setKeysError(null);
    fetchKeys()
      .then((next) => {
        if (gone) return;
        setKeys(next);
        setActive((cur) => (cur && next[cur] ? cur : pickActive(next)));
      })
      .catch((e) => {
        if (!gone) setKeysError(`Couldn't load your saved keys: ${errorText(e)}`);
      })
      .finally(() => {
        if (!gone) setKeysReady(true);
      });
    return () => {
      gone = true;
    };
  }, [userId]);
  useEffect(() => loadKeys(), [loadKeys]);

  // Signing out here clears the connections and the chat on screen, and moves
  // to a new chat id so the next message can't overwrite the saved one. A
  // session that ends on its own keeps both, locked until the user signs in again.
  useEffect(() => {
    if (auth.status !== "signedOut" || auth.lost) return;
    forgetKeys();
    setKeys({});
    setKeysReady(false);
    pendingResume.current = null;
    setActive(null);
    newChat();
  }, [auth.status, auth.lost, newChat]);

  // Keys this browser kept before sign-in existed, offered for moving once.
  const [localOffer, setLocalOffer] = useState<KeyMap | null>(null);
  useEffect(() => {
    if (!signedIn || !keysReady || keysError) return;
    const local = localKeys();
    if (Object.keys(local).length) setLocalOffer((o) => o ?? local);
  }, [signedIn, keysReady, keysError]);

  // Model is tracked per provider — a single value would leak the previous
  // provider's model into the selector after a switch.
  const [modelByProvider, setModelByProvider] = useState<Partial<Record<ProviderId, string>>>({});

  const modelsFor = useCallback(
    (id: ProviderId) => {
      const live = catalog[id];
      return live && live.length > 0 ? live : ADAPTERS[id].fallbackModels;
    },
    [catalog],
  );

  const resolveModel = useCallback(
    (id: ProviderId) => {
      const chosen = modelByProvider[id];
      const list = modelsFor(id);
      if (chosen && list.some((m) => m.id === chosen)) return chosen;
      // Prefer the adapter's headline model when the live catalog carries it.
      const preferred = ADAPTERS[id].fallbackModels[0]?.id;
      if (preferred && list.some((m) => m.id === preferred)) return preferred;
      return list[0]?.id ?? "";
    },
    [modelByProvider, modelsFor],
  );

  // Effort, like model, is remembered per provider, starting at Medium.
  const [effortByProvider, setEffortByProvider] = useState<Partial<Record<ProviderId, Effort>>>({});

  /**
   * The chosen effort if the current model still accepts it, else Medium (or
   * its nearest accepted level). Undefined only for models that take no
   * effort setting at all — then nothing is sent.
   */
  // Skills are drafted by the model the chat has selected, so the user knows
  // who wrote one — and pays for it where they already pay for the chat.
  const skillDrafter = useMemo(() => {
    if (!active) return null;
    const cred = keys[active];
    const model = resolveModel(active);
    if (!cred || !model) return null;
    const label = modelsFor(active).find((m) => m.id === model)?.label ?? model;
    return makeDrafter(active, cred, model, label);
  }, [active, keys, resolveModel, modelsFor]);

  // The Context page has the chat's selected model title and summarize
  // conversations, one request each.
  const summarizer = useMemo(() => {
    if (!active) return null;
    const cred = keys[active];
    const model = resolveModel(active);
    if (!cred || !model) return null;
    return makeSummarizer(active, cred, model);
  }, [active, keys, resolveModel]);

  const resolveEffort = (id: ProviderId): Effort | undefined => {
    const levels = effortLevels(id, resolveModel(id));
    if (!levels) return undefined;
    const chosen = effortByProvider[id];
    return chosen && levels.includes(chosen) ? chosen : defaultEffort(levels);
  };

  // Theme transition state
  const [transitioning, setTransitioning] = useState(false);
  const [incoming, setIncoming] = useState<ProviderId | null>(null);
  const [showProgress, setShowProgress] = useState(false);
  // The overlay held at a dev-resume click fades in over the page; the others cut in.
  const [fadeIn, setFadeIn] = useState(false);

  // Switch confirm state
  const [pendingSwitch, setPendingSwitch] = useState<ProviderId | null>(null);
  const [skipConfirm, setSkipConfirm] = useState(false);

  const reduceMotion =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** A concrete provider for styling — the app always renders some theme. The open dev session's wins. */
  const theme: ProviderId = devProvider ?? active ?? "claude";

  const switchTimers = useRef<number[]>([]);
  const clearSwitchTimers = useCallback(() => {
    switchTimers.current.forEach(window.clearTimeout);
    switchTimers.current = [];
  }, []);
  const addSwitchTimer = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      switchTimers.current = switchTimers.current.filter((t) => t !== id);
      fn();
    }, ms);
    switchTimers.current.push(id);
    return id;
  }, []);
  useEffect(() => () => clearSwitchTimers(), [clearSwitchTimers]);

  const transitionToken = useRef(0);
  const transitionTimers = useRef<number[]>([]);
  const transitionWaits = useRef<Array<() => void>>([]);
  const safetyTimerRef = useRef<number | null>(null);
  const workspaceShownRef = useRef<(() => void) | null>(null);
  const shownForToken = useRef<number>(0);
  // The overlay begun at a dev-resume click, until Home adopts it (the first
  // `runTransition` with its token) or releases it.
  const holdRef = useRef<{ token: number; start: number } | null>(null);

  const clearTransitionTimers = useCallback(() => {
    transitionTimers.current.forEach(window.clearTimeout);
    transitionTimers.current = [];
    transitionWaits.current.forEach((res) => res());
    transitionWaits.current = [];
    if (safetyTimerRef.current) {
      window.clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
    if (workspaceShownRef.current) {
      workspaceShownRef.current();
      workspaceShownRef.current = null;
    }
  }, []);
  useEffect(() => () => clearTransitionTimers(), [clearTransitionTimers]);

  const handleWorkspaceShown = useCallback(() => {
    shownForToken.current = transitionToken.current;
    if (workspaceShownRef.current) {
      workspaceShownRef.current();
      workspaceShownRef.current = null;
    }
  }, []);
  // A workspace that closes is no longer shown: a session opened next, in the
  // same transition, is the one to wait for.
  const handleWorkspaceHidden = useCallback(() => {
    shownForToken.current = 0;
  }, []);

  /**
   * Makes `id` the active provider, with the fade and the "Restoring conversation"
   * overlay. `animate: false` swaps at once; so does a dev session, whose theme
   * the switch would not change.
   */
  const switchTo = useCallback(
    (id: ProviderId, opts?: { animate?: boolean }) => {
      if (id === active) return;
      if (reduceMotion || opts?.animate === false || devProvider) {
        setActive(id);
        if (!PROVIDERS[id].supportsLight) setDark(true);
        return;
      }
      clearSwitchTimers();
      setIncoming(id);
      setTransitioning(true);
      setShowProgress(false);

      addSwitchTimer(() => setShowProgress(true), PROGRESS_THRESHOLD);

      addSwitchTimer(() => {
        setActive(id);
        if (!PROVIDERS[id].supportsLight) setDark(true);
      }, 300);

      addSwitchTimer(() => {
        setTransitioning(false);
        setShowProgress(false);
        setIncoming(null);
      }, 300 + MIN_HOLD + 300);
    },
    [active, reduceMotion, devProvider, clearSwitchTimers, addSwitchTimer],
  );

  /** A wait that `clearTransitionTimers` ends early, so nothing is left hanging on it. */
  const waitTransition = useCallback((ms: number): Promise<void> => {
    return new Promise((resolve) => {
      let resFn: (() => void) | null = null;
      const id = window.setTimeout(() => {
        transitionTimers.current = transitionTimers.current.filter((t) => t !== id);
        if (resFn) {
          transitionWaits.current = transitionWaits.current.filter((w) => w !== resFn);
        }
        resolve();
      }, ms);
      resFn = () => {
        window.clearTimeout(id);
        resolve();
      };
      transitionTimers.current.push(id);
      transitionWaits.current.push(resFn);
    });
  }, []);

  /** Puts up the overlay with `provider`'s badge and returns its token; it ends with `endHold`. */
  const startHold = useCallback(
    (provider: ProviderId, fade: boolean): number => {
      const token = ++transitionToken.current;
      clearTransitionTimers();
      holdRef.current = null;
      setIncoming(provider);
      setTransitioning(true);
      setShowProgress(false);
      setFadeIn(fade);

      const progId = window.setTimeout(() => {
        if (transitionToken.current === token) setShowProgress(true);
      }, PROGRESS_THRESHOLD);
      transitionTimers.current.push(progId);

      // Safety timeout (130s, past bridge's 120s ICA limit) so overlay never gets permanently stuck
      safetyTimerRef.current = window.setTimeout(() => {
        if (transitionToken.current === token) {
          setTransitioning(false);
          setShowProgress(false);
          setIncoming(null);
        }
      }, 130_000);
      return token;
    },
    [clearTransitionTimers],
  );

  /** Fades the overlay of hold `token` out, unless another has taken over. */
  const endHold = useCallback(
    async (token: number): Promise<void> => {
      if (transitionToken.current !== token) return;
      if (safetyTimerRef.current) {
        window.clearTimeout(safetyTimerRef.current);
        safetyTimerRef.current = null;
      }
      setTransitioning(false);
      setShowProgress(false);
      await waitTransition(300);
      if (transitionToken.current === token) {
        setIncoming(null);
      }
    },
    [waitTransition],
  );

  /**
   * Holds the transition overlay with `provider`'s badge while `task` runs.
   * Resolves the task's boolean result. With the `token` of the hold begun at a
   * dev-resume click, it carries on that hold: no second fade-in, and the
   * minimum hold and the safety cap count from the click.
   */
  const runTransition = useCallback(
    async (provider: ProviderId, task: () => Promise<boolean>, opts?: { token?: number }): Promise<boolean> => {
      if (reduceMotion) {
        return await task();
      }
      const held = holdRef.current;
      const adopted = held && held.token === opts?.token && held.token === transitionToken.current ? held : null;
      holdRef.current = null;
      const token = adopted ? adopted.token : startHold(provider, false);
      const start = adopted ? adopted.start : Date.now();

      let ok = false;
      try {
        ok = await task();
      } catch {
        ok = false;
      }

      if (transitionToken.current !== token) return false;

      const elapsed = Date.now() - start;
      const remaining = Math.max(0, 300 + MIN_HOLD - elapsed);
      if (remaining > 0) {
        await waitTransition(remaining);
      }

      if (transitionToken.current !== token) return false;

      if (ok) {
        // Wait until Home signals the workspace is shown, or at most 2s safety
        if (shownForToken.current !== token) {
          await Promise.race([
            new Promise<void>((resolve) => {
              workspaceShownRef.current = resolve;
            }),
            waitTransition(2000),
          ]);
        }
      }

      if (transitionToken.current !== token) return false;

      await endHold(token);
      return ok;
    },
    [reduceMotion, startHold, endHold, waitTransition],
  );

  /**
   * Starts the dev-resume overlay at the click: the page fades into the
   * conversation's provider badge, and only then does Home take the page over,
   * so the swap is never seen. Home carries the hold on with `runTransition`.
   */
  const resumeDev = useCallback(
    (rec: DevSession, opts: { closeFirst: boolean }) => {
      const hand = (token: number) => {
        setDevResume({ rec, closeFirst: opts.closeFirst, token });
        setPage("home");
      };
      if (reduceMotion) {
        hand(0);
        return;
      }
      const token = startHold(providerOfCli(rec.cli, rec.auth.model) ?? theme, true);
      holdRef.current = { token, start: Date.now() };
      void waitTransition(300).then(() => {
        if (transitionToken.current === token && holdRef.current?.token === token) hand(token);
      });
    },
    [reduceMotion, startHold, waitTransition, theme],
  );

  /** Fades out a hold nobody has adopted yet, and drops its request. Resolves once it is gone. */
  const releaseHold = useCallback(
    async (token: number): Promise<void> => {
      if (holdRef.current?.token !== token) return;
      holdRef.current = null;
      setDevResume((r) => (r?.token === token ? null : r));
      await endHold(token);
    },
    [endHold],
  );

  // Leaving for another page before Home has taken the hold ends it: while it
  // still waits for the page swap, and once the request is handed to a Home
  // that goes away before it has the host's status.
  const navigate = useCallback(
    (next: Page) => {
      if (holdRef.current) void releaseHold(holdRef.current.token);
      setPage(next);
    },
    [releaseHold],
  );
  useEffect(() => {
    if (page !== "home" && devResume && holdRef.current?.token === devResume.token) void releaseHold(devResume.token);
  }, [page, devResume, releaseHold]);

  // A chat resumed before the connections loaded switches once they have, if
  // its provider is connected by then. Done after the load has picked `active`,
  // so the pick cannot override it.
  useEffect(() => {
    if (!keysReady) return;
    const target = pendingResume.current;
    if (!target) return;
    pendingResume.current = null;
    if (target !== active && connected.includes(target)) switchTo(target);
  }, [keysReady, active, connected, switchTo]);

  // The dev session's provider becomes the active one when it is connected,
  // once per change: picking another provider on the Dashboard stays picked.
  // Waits for the connections, and for a streaming reply to end.
  const syncedDev = useRef<ProviderId | null>(null);
  useEffect(() => {
    if (!devProvider) {
      syncedDev.current = null;
      return;
    }
    if (syncedDev.current === devProvider || !keysReady || streaming) return;
    syncedDev.current = devProvider;
    if (devProvider !== active && connected.includes(devProvider)) switchTo(devProvider, { animate: false });
  }, [devProvider, keysReady, streaming, active, connected, switchTo]);

  /** Gate every switch: locked while streaming, confirmed when context exists. */
  const requestSwitch = useCallback(
    (id: ProviderId) => {
      if (id === active || streaming) return;
      if (turns.length > 0 && !skipConfirm) {
        setPendingSwitch(id);
        return;
      }
      switchTo(id);
    },
    [active, streaming, turns.length, skipConfirm, switchTo],
  );

  /** Saves a checked key to the account; a failure is the modal's to show. */
  const connect = useCallback(async (id: ProviderId, cred: Credential, models: ModelOption[]) => {
    const next = await saveKey([id], cred);
    setKeys(next);
    // Seed the catalog the check already resolved, keyed to the key as saved.
    const saved = next[id];
    if (saved) primeModelCache(id, saved, models);
    // First connection becomes active; later ones do not steal the selection.
    setActive((cur) => cur ?? id);
    setConnectOpen(false);
  }, []);

  /** Saves the ICA key for every provider it serves; the rest keep their connections. */
  const connectIca = useCallback(async (result: IcaConnection) => {
    const ids = Object.keys(result.keys) as ProviderId[];
    const cred = ids.length ? result.keys[ids[0]] : undefined;
    if (!cred) return;
    const next = await saveKey(ids, cred);
    setKeys(next);
    for (const id of ids) {
      const saved = next[id];
      const models = result.catalogs[id];
      if (saved && models) primeModelCache(id, saved, models);
    }
    setActive((cur) => cur ?? ids[0]);
  }, []);

  const disconnect = useCallback(async (id: ProviderId) => {
    try {
      const next = await deleteKey(id);
      setKeys(next);
      // Dropping the active provider falls back to another, or to no selection.
      setActive((cur) => (cur === id ? pickActive(next) : cur));
    } catch (e) {
      setKeysError(`Couldn't disconnect: ${errorText(e)}`);
    }
  }, []);

  const askConnect = () => requireSignIn("Sign in to connect a provider. Its key is saved to your account.", () => setConnectOpen(true));
  const askConnectIca = () => requireSignIn("Sign in to connect through ICA. The key is saved to your account.", () => setIcaOpen(true));

  const vars = resolveVars(theme, dark);
  const darkDisabled = !PROVIDERS[theme].supportsLight;

  return (
    <div
      className="app-surface h-screen w-screen flex overflow-hidden"
      style={{ ...varsToStyle(vars), background: vars.bg }}
    >
      <Sidebar
        page={page}
        onNavigate={navigate}
        dark={dark || darkDisabled}
        onToggleDark={() => setDark((d) => !d)}
        darkDisabled={darkDisabled}
        loggedIn={signedIn}
        account={auth.user?.email ?? auth.user?.name ?? null}
        onToggleAuth={() => (signedIn ? setSignOutOpen(true) : requireSignIn())}
        remote={remote}
        onRemote={() => setRemoteOpen(true)}
      />

      <main className="flex-1 min-w-0 h-full relative">
        <div style={{ opacity: transitioning ? 0 : 1, transition: "opacity 300ms ease", height: "100%" }}>
          {page === "dashboard" && (
            <Dashboard
              active={active}
              theme={theme}
              connected={connected}
              keys={keys}
              dark={dark || darkDisabled}
              onSetActive={requestSwitch}
              onConnect={askConnect}
              onConnectIca={askConnectIca}
              onDisconnect={disconnect}
              signedIn={signedIn}
              locked={streaming}
            />
          )}
          {page === "home" && (
            <Home
              active={active}
              theme={theme}
              connected={connected}
              dark={dark || darkDisabled}
              turns={turns}
              streaming={streaming}
              models={modelsFor(theme)}
              model={resolveModel(theme)}
              onModelChange={(id) => active && setModelByProvider((m) => ({ ...m, [active]: id }))}
              efforts={effortLevels(theme, resolveModel(theme))}
              effort={resolveEffort(theme)}
              onEffortChange={(e) => active && setEffortByProvider((m) => ({ ...m, [active]: e }))}
              onSend={(text) => active && send(text, active, resolveModel(active), resolveEffort(active))}
              onStop={stop}
              onSwitch={requestSwitch}
              onConnect={askConnect}
              onConnectIca={askConnectIca}
              changes={bob.status?.changes}
              onReloadChanges={bob.reloadChanges}
              onDecideChange={bob.decideChange}
              repo={bob.status?.repos.current}
              onOpenRepo={() => setPage("bob")}
              onSelectRepo={bob.selectRepo}
              onNewChat={newChat}
              devResume={devResume}
              onDevResumeHandled={() => setDevResume(null)}
              onDevProvider={setDevProvider}
              onTransition={runTransition}
              onReleaseHold={releaseHold}
              onWorkspaceShown={handleWorkspaceShown}
              onWorkspaceHidden={handleWorkspaceHidden}
              auth={auth}
              keysReady={keysReady}
              onSignIn={requireSignIn}
              signingIn={login !== null && !signedIn}
            />
          )}
          {page === "context" && (
            <Context
              active={theme}
              dark={dark || darkDisabled}
              summarizer={summarizer}
              keysReady={auth.status === "loading" ? false : !signedIn || keysReady}
              onResumeChat={resumeChat}
              onResumeDev={resumeDev}
              onChatDeleted={(id) => {
                if (id === currentSessionId()) newChat();
              }}
            />
          )}
          {page === "bob" && (
            <Bob
              active={theme}
              dark={dark || darkDisabled}
              status={bob.status}
              error={bob.error}
              checking={bob.checking}
              onRefresh={() => void bob.refresh()}
              onSecurity={bob.setSecurity}
              onDecideChange={bob.decideChange}
              onChooseRepo={bob.chooseRepo}
              onSelectRepo={bob.selectRepo}
              skillDrafter={skillDrafter}
            />
          )}
        </div>

        {/* Theme transition overlay */}
        {transitioning && incoming && (
          <div
            className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-4"
            style={{
              background: resolveVars(incoming, dark || !PROVIDERS[incoming].supportsLight).bg,
              animation: fadeIn ? "modal-backdrop-in 300ms ease" : undefined,
            }}
          >
            <div style={{ animation: "fade-in 200ms ease" }}>
              <ProviderBadge id={incoming} size={72} />
            </div>
            {showProgress && (
              <div className="flex flex-col items-center gap-1.5" style={{ animation: "fade-in 160ms ease" }}>
                <div className="w-[140px] h-[3px] rounded-full overflow-hidden" style={{ background: "color-mix(in srgb, var(--muted) 40%, transparent)" }}>
                  <div style={{ height: "100%", width: "80%", background: resolveVars(incoming, true).accent, borderRadius: 999, transition: "width 600ms ease" }} />
                </div>
                <span className="text-[11px] ui" style={{ color: resolveVars(incoming, true).muted }}>Restoring conversation</span>
              </div>
            )}
          </div>
        )}
      </main>

      {pendingSwitch && active && (
        <SwitchConfirmModal
          from={active}
          to={pendingSwitch}
          messageCount={turns.length}
          onCancel={() => setPendingSwitch(null)}
          onConfirm={() => {
            switchTo(pendingSwitch);
            setPendingSwitch(null);
          }}
          onDontAsk={() => {
            setSkipConfirm(true);
            switchTo(pendingSwitch);
            setPendingSwitch(null);
          }}
        />
      )}

      {login && !signedIn && (
        <LoginModal
          auth={auth}
          reason={login.reason}
          onClose={() => {
            afterSignIn.current = null;
            setLogin(null);
          }}
        />
      )}

      {signOutOpen && (
        <SignOutModal
          onClose={() => setSignOutOpen(false)}
          onConfirm={() => {
            setSignOutOpen(false);
            signOut().catch((e) => setKeysError(`Couldn't sign out: ${errorText(e)}`));
          }}
        />
      )}

      {localOffer && signedIn && (
        <MoveKeysModal
          local={localOffer}
          saved={keys}
          onMoved={(next) => {
            setKeys(next);
            setActive((cur) => cur ?? pickActive(next));
          }}
          onClose={() => setLocalOffer(null)}
        />
      )}

      {keysError && (
        <div
          role="alert"
          className="ui fixed top-3 left-1/2 -translate-x-1/2 z-50 rounded-lg px-3.5 py-2 text-[12.5px] flex items-center gap-3 max-w-[90vw]"
          style={{ background: "var(--card)", color: "var(--fg)", border: "0.5px solid #e5484d", boxShadow: "0 8px 30px rgba(0,0,0,0.18)" }}
        >
          <span>{keysError}</span>
          {signedIn && /load your saved keys/.test(keysError) && (
            <button onClick={() => loadKeys()} className="font-medium" style={{ color: "var(--accent)" }}>
              Retry
            </button>
          )}
          <button onClick={() => setKeysError(null)} aria-label="Dismiss" style={{ color: "var(--muted)" }}>
            ✕
          </button>
        </div>
      )}

      <BridgeStaleBanner />

      {!remoteOpen && <RemoteBanner state={remote} onOpen={() => setRemoteOpen(true)} />}
      {remoteOpen && remote && <RemoteModal state={remote} onClose={() => setRemoteOpen(false)} />}

      {/* A push or pull request the orchestrator is waiting for the user to allow, from the chat or dev mode. */}
      <ApprovalPrompt />

      {icaOpen && <IcaConnectModal keys={keys} onClose={() => setIcaOpen(false)} onConnect={connectIca} />}

      {connectOpen && (
        <ConnectModal connected={connected} onClose={() => setConnectOpen(false)} onConnect={connect} />
      )}
    </div>
  );
}
