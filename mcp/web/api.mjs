import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { decide, listApprovals } from "../approvals.mjs";
import { NODE, NODE_ENV } from "../node.mjs";
import { createRemote } from "../remote/connection.mjs";
import { proxyHttp, proxyUpgrade } from "../remote/proxy.mjs";
import { closeHacker, hackerStatus, openHacker, pipeUpgrade, setHackerModel } from "../term/bridge.mjs";
import { keyPrint } from "../term/client.mjs";

/**
 * The bridge from the page to this machine: the Orchestrator MCP server
 * (mcp/server.mjs) and dev mode's terminal host. The dev server mounts it
 * (vite.config.ts) and so does the app's own server (mcp/web/serve.mjs).
 *
 * A page cannot spawn processes, so the bridge runs one copy of the MCP server
 * and speaks MCP to it over stdio — the same server Claude Code runs from
 * .mcp.json, reading the same security settings.
 *
 *   GET  /bob-api/status     repo, security level, Bob Shell state
 *   GET  /bob-api/tools      tools/list
 *   POST /bob-api/call       { name, arguments, session? } -> tools/call (session: the chat's or dev-mode conversation's id, passed as _meta)
 *   POST /bob-api/security   { level }            -> orchestrator/setSecurity
 *   GET  /bob-api/changes                         -> orchestrator/changes
 *   POST /bob-api/changes/apply    { id }         -> orchestrator/applyChange
 *   POST /bob-api/changes/discard  { id }         -> orchestrator/discardChange
 *   POST /bob-api/repos/choose                    -> orchestrator/chooseFolder (native dialog)
 *   POST /bob-api/repos/select     { path }       -> orchestrator/setRepo
 *   POST /bob-api/repos/browse     { path? }      -> orchestrator/listFolder (a folder's subfolders, for picking one on a remote host)
 *   GET  /bob-api/skills                          -> orchestrator/skills
 *   POST /bob-api/skills/read      { path }       -> orchestrator/readSkill
 *   POST /bob-api/skills/auto      { path, auto } -> orchestrator/setSkillAuto
 *   POST /bob-api/skills/create    { scope, name, description, body } -> orchestrator/createSkill
 *   POST /bob-api/skills/update    { path, description, body }        -> orchestrator/updateSkill
 *   POST /bob-api/skills/roles     { enabled }    -> orchestrator/setRolesUseSkills
 *   GET  /bob-api/knowledge?repo=…                -> orchestrator/knowledge (the repo's knowledge graphs)
 *   POST /bob-api/knowledge/read   { repo, path } -> orchestrator/readKnowledge (one page's Markdown)
 *   POST /bob-api/knowledge/approve { repo, id? } -> orchestrator/approveKnowledge (one update, or all)
 *   POST /bob-api/knowledge/pin { repo, root, value } -> orchestrator/pinKnowledge (show a graph as used, or not)
 *   GET  /bob-api/sessions                        -> orchestrator/sessions (dev-mode conversation history, and the changes each led to)
 *   POST /bob-api/sessions/excerpt { id }         -> orchestrator/sessionExcerpt (the conversation's text, through the security filter)
 *   POST /bob-api/sessions/summary { id, title, text } -> orchestrator/setSessionSummary
 *   POST /bob-api/sessions/delete  { id }         -> orchestrator/deleteSession (this app's record only)
 *   GET  /bob-api/approvals                       -> { approvals }: pushes and pull requests waiting for the user (mcp/approvals.mjs)
 *   POST /bob-api/approvals/decide { id, allow }  -> the user's answer to one
 *   GET  /bob-api/dev                             -> { bridgeStale }: bridge code changed since it was loaded (always false outside the dev server)
 *   POST /bob-api/dev/restart                     -> restart the dev server (reloads the page); the dev server only
 *   GET  /bob-api/hacker                          -> dev mode: CLIs installed, the open session
 *   POST /bob-api/hacker/open      { cli, auth, appearance?, resume? } -> open it in the current repo (mcp/term/host.mjs); resume: a conversation record's id to reopen
 *   POST /bob-api/hacker/close                    -> close it
 *   POST /bob-api/hacker/model     { model?, effort? } -> the orchestrator's CLI on another model and/or effort (Claude Code switches in place; Codex and OpenCode restart)
 *   WS   /bob-api/term                            -> dev mode's terminals, proxied to the host
 *   GET  /bob-api/remote                          -> the remote connection's state (mcp/remote/connection.mjs)
 *   GET  /bob-api/remote/hosts                    -> the hosts in ~/.ssh/config, and the recently used ones
 *   POST /bob-api/remote/connect   { host }       -> connect over ssh; poll GET /bob-api/remote for progress
 *   POST /bob-api/remote/answer    { id, answer } -> answer what ssh asked (answer null: cancel)
 *   POST /bob-api/remote/disconnect               -> back to this machine
 *   *    /ica-gw/<gateway>/<path>                 -> an ICA server (icaForward)
 *
 * While connected to a remote host, every /bob-api route but /remote and /dev
 * (and the terminals' WebSocket) goes to the bridge on that host, which runs
 * this same file (mcp/remote/agent.mjs). /ica-gw stays here: the chat's
 * providers are this machine's.
 *
 * This reads the user's repository, so it answers this machine only: a
 * loopback peer, a localhost Host header (DNS rebinding), and no page from
 * another origin (any site open in another tab could otherwise POST here).
 */

const SERVER_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "server.mjs");
// Tool calls get no time limit: Bob runs take as long as they take
// (mcp/roles.mjs), and the chat's Stop button cancels one.
const CALL_TIMEOUT = 0;
const QUICK_TIMEOUT = 15_000;
// How long a retired copy of the MCP server may take to finish what it was doing.
const RETIRE_MS = 120_000;

const abortError = () => Object.assign(new Error("Cancelled"), { name: "AbortError" });
const pathOf = (req) => (req.url ?? "/").split("?")[0];
const under = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

/**
 * `cwd`: the MCP server's working directory, its repository when none was
 * chosen yet. `log(line)`: where the server's stderr and the ICA forwarder's
 * notes go. `dev`: the dev server's own extras, `stale()` and `restart()`.
 * `trusted(req)`: whether a request may use the bridge; by default only this
 * machine and this page (isLocalRequest). `remote`: connecting to other hosts
 * over ssh, on by default; false on a remote host itself, and on Windows, whose
 * OpenSSH can't share one login between connections (ControlMaster).
 * → { handle(req, res), upgrade(req, socket, head), retire(), shutdown(), openedDevMode() };
 * handle and upgrade return whether the request was the bridge's.
 */
export function createApi({ cwd = process.cwd(), log = () => {}, dev, serverScript = SERVER_SCRIPT, trusted = isLocalRequest, remote: withRemote = process.platform !== "win32" } = {}) {
  // An object here stands in for the connection (the tests).
  const remote = withRemote === true ? createRemote({ log }) : withRemote || null;
  let conn = null;
  let seq = 0;
  // Whether a dev-mode session was opened through this bridge and not closed since. The terminal
  // host is shared by every bridge on this machine, so one closes only the session it opened.
  let openedDevMode = false;

  const send = (c, msg) => c.proc.stdin?.write(`${JSON.stringify(msg)}\n`);

  const call = (c, method, params, signal, timeout = QUICK_TIMEOUT) =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      const id = ++seq;
      const finish = () => {
        c.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      // Tell the server, so it kills the Bob run instead of finishing it for nobody.
      const cancel = (error, reason) => {
        finish();
        send(c, { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason } });
        reject(error);
      };
      const onAbort = () => cancel(abortError(), "The page closed the request.");
      const timer = timeout ? setTimeout(() => cancel(new Error(`${method} got no answer within ${timeout / 1000} s.`), "Timed out."), timeout) : undefined;
      signal?.addEventListener("abort", onAbort, { once: true });
      c.pending.set(id, {
        resolve: (value) => (finish(), resolve(value)),
        reject: (error) => (finish(), reject(error)),
      });
      send(c, { jsonrpc: "2.0", id, method, params });
    });

  const open = () => {
    const env = { ...process.env, ...NODE_ENV };
    const proc = spawn(NODE, [serverScript], {
      cwd,
      // ORCHESTRATOR_REPO, if set, picks the repo at startup; otherwise the
      // server resumes the user's last choice (mcp/workspace.mjs).
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    // key: a fingerprint of the BOB_API_KEY this copy started with; busy: requests inside rpc, from start to answer.
    const c = { proc, pending: new Map(), ready: Promise.resolve(), key: keyPrint(env.BOB_API_KEY), busy: 0 };

    createInterface({ input: proc.stdout }).on("line", (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      const entry = c.pending.get(msg?.id);
      if (!entry) return;
      if (msg.error) entry.reject(Object.assign(new Error(msg.error.message ?? "MCP error"), { code: msg.error.code }));
      else entry.resolve(msg.result);
    });
    proc.stderr.setEncoding("utf8").on("data", (chunk) => {
      for (const line of chunk.split("\n")) if (line.trim()) log(`[bob] ${line}`);
    });
    proc.stdin.on("error", () => {});

    // A crash rejects what was waiting; the next request starts a fresh copy.
    const gone = (why) => {
      if (conn === c) conn = null;
      for (const entry of [...c.pending.values()]) entry.reject(new Error(`The MCP server ${why}.`));
    };
    proc.on("exit", (code, signal) => gone(`exited (${signal ?? code})`));
    proc.on("error", (e) => gone(`could not start: ${e.message}`));

    c.ready = call(c, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "orchestrator-web", version: "0.1.0" },
    }).then(() => void send(c, { jsonrpc: "2.0", method: "notifications/initialized" }));
    c.ready.catch(() => proc.kill());
    return c;
  };

  const rpc = async (method, params, signal, timeout) => {
    // A key changed since this copy started (dev mode's open picks it up from the shell): a fresh copy
    // for this request, but only when this one is idle — retiring it would stop its Bob runs.
    if (conn && conn.busy === 0 && conn.pending.size === 0 && conn.key !== keyPrint(process.env.BOB_API_KEY)) retire();
    const c = (conn ??= open());
    c.busy++;
    try {
      await c.ready;
      return await call(c, method, params, signal, timeout);
    } finally {
      c.busy--;
    }
  };

  // Done with this copy: requests from here on start a fresh one, and this
  // one is told to finish (its input closed), not killed. It lets the work
  // in hand finish and answer, then exits: a kill could stop an apply
  // halfway, its files written but its record not, when the apply itself
  // edits mcp/ (which retires the copy). Its Bob runs
  // stop. Killed only if it is still there after RETIRE_MS.
  const retire = () => {
    const c = conn;
    if (!c) return;
    conn = null;
    c.proc.stdin?.end();
    setTimeout(() => c.proc.kill(), RETIRE_MS).unref();
  };

  // Dev mode's terminals: the page's WebSocket goes to the terminal host
  // after the same local-only checks as every route here. A browser always
  // sends Origin on a WebSocket, and it must be this page.
  const upgrade = (req, socket, head) => {
    if (pathOf(req) !== "/bob-api/term") return false;
    const target = remote?.target();
    if (!trusted(req) || !req.headers.origin || target?.error) socket.destroy();
    else if (target) proxyUpgrade(req, socket, head, target.socket);
    else pipeUpgrade(req, socket, head).catch(() => socket.destroy());
    return true;
  };

  const handle = (req, res) => {
    const path = pathOf(req);
    if (under(path, "/bob-api")) {
      void bobApi(req, res, path.slice("/bob-api".length) || "/");
      return true;
    }
    if (under(path, "/ica-gw")) {
      void icaForward(req, res, (req.url ?? "").slice("/ica-gw".length) || "/", log);
      return true;
    }
    return false;
  };

  async function bobApi(req, res, route) {
    const reply = (status, body) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify(body));
    };
    if (!trusted(req)) return reply(403, { error: "The Bob bridge only answers this machine." });

    if (remote && under(route, "/remote")) return remoteApi(req, reply, route);
    // On a remote host, everything about the repository is the host's; only the dev server's own routes stay.
    const target = remote?.target();
    if (target && !under(route, "/dev")) {
      if (target.socket) return proxyHttp(req, res, target.socket, { host: target.host });
      return reply(503, { error: target.error, remote: true });
    }

    const ctl = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) ctl.abort();
    });

    try {
      if (req.method === "GET" && route === "/status") return reply(200, await rpc("orchestrator/status", undefined, ctl.signal));
      if (req.method === "GET" && route === "/tools") return reply(200, await rpc("tools/list", undefined, ctl.signal));
      if (req.method === "GET" && route === "/changes") return reply(200, await rpc("orchestrator/changes", undefined, ctl.signal));
      if (req.method === "GET" && route === "/sessions") return reply(200, await rpc("orchestrator/sessions", undefined, ctl.signal));
      if (req.method === "GET" && route === "/skills") return reply(200, await rpc("orchestrator/skills", undefined, ctl.signal));
      if (req.method === "GET" && route === "/knowledge") {
        const repo = new URL(req.url ?? "/", "http://localhost").searchParams.get("repo");
        return reply(200, await rpc("orchestrator/knowledge", repo ? { repo } : undefined, ctl.signal));
      }
      // Dev mode's terminals live in their own host process
      // (mcp/term/host.mjs); these open and close its session.
      if (req.method === "GET" && route === "/hacker") return reply(200, await hackerStatus());
      // Read from their files, not the MCP server: the page asks every few seconds.
      if (req.method === "GET" && route === "/approvals") return reply(200, { approvals: listApprovals() });
      if (req.method === "GET" && route === "/dev") return reply(200, { bridgeStale: Boolean(dev?.stale()) });
      const SKILL_METHODS = {
        "/skills/read": "orchestrator/readSkill",
        "/skills/auto": "orchestrator/setSkillAuto",
        "/skills/create": "orchestrator/createSkill",
        "/skills/update": "orchestrator/updateSkill",
        "/skills/roles": "orchestrator/setRolesUseSkills",
      };
      const SESSION_METHODS = {
        "/sessions/excerpt": "orchestrator/sessionExcerpt",
        "/sessions/summary": "orchestrator/setSessionSummary",
        "/sessions/delete": "orchestrator/deleteSession",
      };
      const HACKER = ["/hacker/open", "/hacker/close", "/hacker/model"];
      const POSTS = [
        "/call", "/security", "/changes/apply", "/changes/discard", "/repos/choose", "/repos/select", "/repos/browse", "/knowledge/read", "/knowledge/approve", "/knowledge/pin", "/approvals/decide",
        ...(dev ? ["/dev/restart"] : []), ...Object.keys(SKILL_METHODS), ...Object.keys(SESSION_METHODS), ...HACKER,
      ];
      if (req.method !== "POST" || !POSTS.includes(route)) return reply(404, { error: `No such route: ${req.method} /bob-api${route}` });
      // A cross-site form can post text/plain without a preflight; never JSON.
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return reply(415, { error: "Send application/json." });
      const body = await readJson(req);
      if (route === "/dev/restart") {
        // After the answer is out: the restart closes this server.
        setTimeout(() => dev.restart(), 100);
        return reply(200, { restarting: true });
      }
      if (route === "/security") return reply(200, await rpc("orchestrator/setSecurity", { level: body.level }, ctl.signal));
      // Only this route answers a push or pull request: it is the page's Allow button, behind the local-only checks above.
      if (route === "/approvals/decide") {
        if (!decide(String(body.id ?? ""), body.allow === true)) return reply(404, { error: "That request is no longer waiting." });
        return reply(200, { approvals: listApprovals() });
      }
      // Applying writes to the user's checkout. Here it is the page's own
      // Apply button, behind the local-only checks above. The orchestrator
      // applies through apply_change instead, which only takes a change the
      // reviewer approved (mcp/repo.mjs).
      // The dialog waits for the user, so it gets minutes rather than seconds.
      if (route === "/repos/choose") return reply(200, await rpc("orchestrator/chooseFolder", undefined, ctl.signal, 5 * 60_000));
      if (SKILL_METHODS[route]) return reply(200, await rpc(SKILL_METHODS[route], body, ctl.signal));
      if (SESSION_METHODS[route]) {
        const params = { id: String(body.id ?? ""), ...(route === "/sessions/summary" ? { title: body.title, text: body.text } : {}) };
        return reply(200, await rpc(SESSION_METHODS[route], params, ctl.signal));
      }
      if (route === "/hacker/open") {
        // A conversation to reopen: only a dev-mode record's id, which the host checks further.
        const resume = body.resume ?? undefined;
        if (resume !== undefined && !(typeof resume === "string" && /^d[a-z0-9]{6,24}$/.test(resume))) {
          return reply(400, { error: "resume must be a conversation id." });
        }
        // The repo Bob works in now, so the panes and the chat agree on it.
        const status = await rpc("orchestrator/status", undefined, ctl.signal);
        const opened = await openHacker(String(status.repo), { cli: String(body.cli ?? ""), auth: body.auth, appearance: body.appearance, resume });
        openedDevMode = true;
        return reply(200, opened);
      }
      if (route === "/knowledge/approve") {
        const params = { repo: body.repo, ...(body.id ? { id: String(body.id) } : {}) };
        return reply(200, await rpc("orchestrator/approveKnowledge", params, ctl.signal));
      }
      if (route === "/knowledge/pin") {
        const value = body.value === true || body.value === false ? body.value : null;
        return reply(200, await rpc("orchestrator/pinKnowledge", { repo: body.repo, root: String(body.root ?? ""), value }, ctl.signal));
      }
      if (route === "/knowledge/read") return reply(200, await rpc("orchestrator/readKnowledge", { repo: body.repo, path: String(body.path ?? "") }, ctl.signal));
      if (route === "/hacker/close") {
        const closed = await closeHacker();
        openedDevMode = false;
        return reply(200, closed);
      }
      if (route === "/hacker/model") return reply(200, await setHackerModel({ model: body.model, effort: body.effort }));
      if (route === "/repos/select") return reply(200, await rpc("orchestrator/setRepo", { path: String(body.path ?? "") }, ctl.signal));
      if (route === "/repos/browse") return reply(200, await rpc("orchestrator/listFolder", typeof body.path === "string" ? { path: body.path } : {}, ctl.signal));
      if (route === "/changes/apply" || route === "/changes/discard") {
        const method = route === "/changes/apply" ? "orchestrator/applyChange" : "orchestrator/discardChange";
        return reply(200, await rpc(method, { id: String(body.id ?? "") }, ctl.signal, 60_000));
      }
      // The conversation the call is for (the chat's id), when it looks like one: the server records it as the origin of a change.
      const session = typeof body.session === "string" && /^[sd][a-z0-9]{6,24}$/.test(body.session) ? body.session : null;
      const toolCall = { name: body.name, arguments: body.arguments ?? {}, ...(session ? { _meta: { "orchestrator/session": session } } : {}) };
      return reply(200, await rpc("tools/call", toolCall, ctl.signal, CALL_TIMEOUT));
    } catch (e) {
      if (ctl.signal.aborted) return;
      // The host's own refusals of an open (another repo, a missing transcript) are the user's to fix, not a bad gateway.
      const refused = route === "/hacker/open" && e.status !== undefined && e.status >= 400 && e.status < 500;
      reply(e.code === -32602 || refused ? 400 : 502, { error: e.message });
    }
  }

  /** The remote connection's own routes, always answered here. */
  async function remoteApi(req, reply, route) {
    try {
      if (req.method === "GET" && route === "/remote") return reply(200, remote.state());
      if (req.method === "GET" && route === "/remote/hosts") return reply(200, remote.hosts());
      if (req.method !== "POST" || !["/remote/connect", "/remote/answer", "/remote/disconnect"].includes(route)) {
        return reply(404, { error: `No such route: ${req.method} /bob-api${route}` });
      }
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return reply(415, { error: "Send application/json." });
      const body = await readJson(req);
      if (route === "/remote/connect") {
        try {
          return reply(200, await remote.connect(String(body.host ?? "")));
        } catch (e) {
          return reply(400, { error: e.message });
        }
      }
      if (route === "/remote/answer") {
        const value = body.answer === null || body.answer === undefined ? null : String(body.answer);
        try {
          return reply(200, remote.answer(String(body.id ?? ""), value));
        } catch (e) {
          return reply(409, { error: e.message });
        }
      }
      return reply(200, await remote.disconnect());
    } catch (e) {
      reply(e.code === -32602 ? 400 : 500, { error: e.message });
    }
  }

  // Done for good (the server is closing): the MCP server retired, and a remote connection ended.
  const shutdown = async () => {
    retire();
    await remote?.shutdown();
  };

  return { handle, upgrade, retire, shutdown, openedDevMode: () => openedDevMode };
}

/**
 * The forwarder for ICA servers.
 *
 * ICA sends access-control-allow-origin only to IBM domains, so the browser
 * cannot call it directly. And which server a user is on (Global, Global beta…)
 * is chosen in the page, which a fixed proxy target cannot follow.
 *
 * The page calls `/ica-gw/<encodeURIComponent(gateway base URL)>/<path>`.
 * Only https hosts under ibm.com are forwarded: the dev server listens on every
 * interface by default, and an unrestricted forwarder would be an open relay
 * for anyone on the network. `raw` is the URL after /ica-gw.
 */
async function icaForward(req, res, raw, log) {
  const fail = (status, message) => {
    res.statusCode = status;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: message }));
  };

  const slash = raw.indexOf("/", 1);
  const encoded = slash === -1 ? raw.slice(1) : raw.slice(1, slash);
  const rest = slash === -1 ? "" : raw.slice(slash);

  let base;
  try {
    base = new URL(decodeURIComponent(encoded));
  } catch {
    return fail(400, "The gateway is not a valid URL.");
  }
  const host = base.hostname.toLowerCase();
  if (base.protocol !== "https:" || !(host === "ibm.com" || host.endsWith(".ibm.com"))) {
    return fail(403, "Only https://*.ibm.com gateways can be reached through the proxy.");
  }

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const headers = {};
  for (const name of ["authorization", "content-type", "accept"]) {
    const value = req.headers[name];
    if (typeof value === "string") headers[name] = value;
  }

  // Stop the upstream stream when the page aborts (the chat's stop button).
  const ctl = new AbortController();
  res.on("close", () => ctl.abort());

  let upstream;
  try {
    upstream = await fetch(base.href.replace(/\/+$/, "") + rest, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" || chunks.length === 0 ? undefined : Buffer.concat(chunks),
      signal: ctl.signal,
      redirect: "manual",
    });
  } catch (e) {
    if (!ctl.signal.aborted) fail(502, `Could not reach ${base.host}: ${e.message}`);
    return;
  }

  // What was asked for against what answered, so a gateway quietly serving
  // another model shows in this log. ICA's gateway is LiteLLM, which names
  // its routing and fallbacks in x-litellm-* headers. Model names only —
  // never the key or the conversation.
  const chat = /\/chat\/completions$/.test(rest.split("?")[0]);
  let report = () => {};
  if (chat) {
    let asked = "?";
    try {
      asked = String(JSON.parse(Buffer.concat(chunks).toString("utf8")).model ?? "?");
    } catch {
      // not JSON; the gateway will say so
    }
    const routing = [];
    upstream.headers.forEach((value, name) => {
      if (/^x-litellm-.*(model|fallback|retries|api-base)/.test(name)) routing.push(`${name}=${value}`);
    });
    let logged = false;
    report = (served) => {
      if (logged) return;
      logged = true;
      log(`[ica] asked ${asked} · ${upstream.status} · answered ${served || "(not named)"}` + (routing.length ? ` · ${routing.join(" ")}` : ""));
    };
  }

  res.statusCode = upstream.status;
  // Pass the upstream's headers through — gateways often report credit or
  // rate-limit state there, and same-origin means the page can read them.
  // Except: content-encoding/length (fetch already decompressed the body,
  // so they would corrupt it), hop-by-hop headers, and set-cookie (an IBM
  // cookie has no business landing on localhost).
  const DROP = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive", "set-cookie", "strict-transport-security", "alt-svc"]);
  upstream.headers.forEach((value, name) => {
    if (!DROP.has(name)) res.setHeader(name, value);
  });
  if (!upstream.body) {
    report("");
    return res.end();
  }
  // Piped, not buffered — chat replies are SSE and must arrive as they stream.
  const body = Readable.fromWeb(upstream.body);
  if (chat) {
    // Every chunk names its model; the first one is enough.
    let seen = "";
    body.on("data", (chunk) => {
      seen = (seen + chunk.toString("utf8")).slice(-8192);
      const m = /"model"\s*:\s*"([^"]+)"/.exec(seen);
      if (m) report(m[1]);
    });
    body.on("end", () => report(""));
  }
  body.on("error", () => res.end()).pipe(res);
}

/** Whether a request comes from this machine and this page (see the top of this file). */
export function isLocalRequest(req) {
  const peer = req.socket.remoteAddress ?? "";
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer)) return false;
  const hostOf = (value) => {
    try {
      return new URL(value).hostname;
    } catch {
      return "";
    }
  };
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostOf(`http://${req.headers.host ?? ""}`))) return false;
  // Browsers send Origin on every POST; it must be this very page.
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw Object.assign(new Error("Request body too large."), { code: -32602 });
    chunks.push(chunk);
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // fall through
  }
  throw Object.assign(new Error("The body is not a JSON object."), { code: -32602 });
}
