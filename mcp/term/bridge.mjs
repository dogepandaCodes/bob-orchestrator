import { icaEfforts, installedClis, ownModels } from "./clis.mjs";
import { refreshShellKey } from "../shellenv.mjs";
import { ensureHost, hostHealth, hostRequest, pipeUpgrade } from "./client.mjs";

/**
 * Dev mode for the bridge's /bob-api routes (mcp/web/api.mjs): status,
 * open, close, and the orchestrator's model and effort. The terminals themselves
 * reach the page over the WebSocket that pipeUpgrade hands to the host.
 */
export { pipeUpgrade };

/** Why dev mode can't run on this system, or null. Its terminals use node-pty and a Unix socket, built for macOS and Linux so far. */
export const devModeUnsupported = () =>
  process.platform === "win32" ? "Dev mode runs on macOS for now. Chat, the Bob page, changes and git work on Windows." : null;

export async function hackerStatus() {
  const unsupported = devModeUnsupported();
  if (unsupported) {
    const clis = Object.fromEntries(Object.entries(installedClis()).map(([id, c]) => [id, { name: c.name, installed: c.installed, install: c.install, auth: c.auth, agentKey: c.agentKey, own: [], icaEfforts: [] }]));
    return { clis, session: { open: false }, unsupported };
  }
  const clis = Object.fromEntries(
    Object.entries(installedClis()).map(([id, c]) => [
      id,
      {
        name: c.name,
        installed: c.installed,
        install: c.install,
        auth: c.auth,
        agentKey: c.agentKey,
        // What the launcher offers before a session exists: the models this CLI has with its
        // own account, and the effort levels a key's models generally take.
        own: ownModels(id),
        icaEfforts: icaEfforts(id),
      },
    ]),
  );
  const health = await hostHealth();
  const session = health?.session ? await hostRequest("GET", "/session").catch(() => ({ open: false })) : { open: false };
  return { clis, session };
}

/** `resume`: the id of a dev-mode conversation record to reopen instead of starting a new conversation. */
export async function openHacker(repo, { cli, auth, appearance, resume }) {
  // On a remote host where node-pty couldn't be built (mcp/remote/agent.mjs): say what to install, rather than time out starting the host.
  if (process.env.ORCHESTRATOR_PTY_MISSING) throw Object.assign(new Error(process.env.ORCHESTRATOR_PTY_MISSING), { status: 400 });
  if (devModeUnsupported()) throw Object.assign(new Error(devModeUnsupported()), { status: 400 });
  // The desktop app read the login shell once, at launch; a key changed in the profile since is picked up here.
  // Not on a remote host (plain Node), where the agent read it when ssh started it.
  if (process.versions.electron) await refreshShellKey({ log: (line) => console.log(line) });
  await ensureHost();
  // An ICA key is checked first, with a one-token request per model it lists.
  return hostRequest("POST", "/session/open", { repo, cli, auth, appearance, resume }, { timeout: 120_000 });
}

export async function closeHacker() {
  if (!(await hostHealth())) return { open: false };
  return hostRequest("POST", "/session/close", {});
}

export async function setHackerModel({ model, effort }) {
  if (!(await hostHealth())) throw new Error("Dev mode is off.");
  return hostRequest("POST", "/session/model", { model, effort }, { timeout: 30_000 });
}
