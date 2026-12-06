import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi } from "./api.mjs";
import { createSignInHandoff } from "./signin.mjs";

/**
 * The app's own server, for the built page (`vite build` → dist/): the desktop
 * app starts it (desktop/main.mjs), and `node mcp/web/serve.mjs` runs it alone.
 * It serves dist/ and mounts the bridge (mcp/web/api.mjs), on 127.0.0.1 only.
 * The dev server does the same for the source, with hot reload.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
export const DIST = resolve(HERE, "..", "..", "dist");
export const DEFAULT_PORT = 8444;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

const fileAt = (path) => {
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
};

/**
 * A file under `dist` for this request, or the page itself for a route of the
 * app (a path with no extension). → { file, status } or null for a 404.
 */
export function staticFile(dist, url) {
  let path;
  try {
    path = decodeURIComponent(new URL(url ?? "/", "http://localhost").pathname);
  } catch {
    return null;
  }
  const target = resolve(dist, `.${path}`);
  if (target !== dist && !target.startsWith(dist + sep)) return null;
  const file = fileAt(target);
  if (file) return { file, status: 200 };
  if (path.endsWith("/") || !extname(path)) {
    const index = fileAt(join(dist, "index.html"));
    return index ? { file: index, status: 200 } : null;
  }
  return null;
}

function serveStatic(dist, req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.statusCode = 405;
    res.setHeader("allow", "GET, HEAD");
    return res.end();
  }
  const found = staticFile(dist, req.url);
  res.setHeader("x-content-type-options", "nosniff");
  if (!found) {
    res.statusCode = 404;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    return res.end("Not found");
  }
  const type = TYPES[extname(found.file).toLowerCase()] ?? "application/octet-stream";
  res.statusCode = found.status;
  res.setHeader("content-type", type);
  // Vite names its built assets by content hash, so they never change; the page itself always might.
  const hashed = found.file.startsWith(join(dist, "assets") + sep);
  res.setHeader("cache-control", hashed ? "public, max-age=31536000, immutable" : "no-cache");
  if (req.method === "HEAD") return res.end();
  createReadStream(found.file)
    .on("error", () => res.destroy())
    .pipe(res);
}

/**
 * Starts the server. `cwd`: the MCP server's working directory, its repository
 * until the user chooses one. `onSignIn()`: the browser came back from a
 * GitHub or Google sign-in (signin.mjs). → { url, port, openedDevMode(), close() };
 * rejects with the listen error (EADDRINUSE: the port is taken).
 */
export function startServer({ port = DEFAULT_PORT, host = "127.0.0.1", dist = DIST, cwd, log = () => {}, onSignIn } = {}) {
  const api = createApi({ cwd, log });
  const signIn = createSignInHandoff({ onDone: onSignIn });
  const server = createServer((req, res) => {
    if (!signIn.handle(req, res) && !api.handle(req, res)) serveStatic(dist, req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    if (!api.upgrade(req, socket, head)) socket.destroy();
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, host, () => {
      server.off("error", fail);
      const actual = server.address().port;
      done({
        url: `http://localhost:${actual}`,
        port: actual,
        // Whether the page opened a dev-mode session through this server and hasn't closed it.
        openedDevMode: api.openedDevMode,
        // Retires the MCP server and ends a remote connection, then stops serving.
        close: () =>
          new Promise((closed) => {
            void api.shutdown().finally(() => {
              server.close(() => closed());
              server.closeAllConnections();
            });
          }),
      });
    });
  });
}

// `node mcp/web/serve.mjs`: the built app in any browser, at http://localhost:8444 (PORT to change it).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stamp = () => new Date().toISOString();
  startServer({ port: Number(process.env.PORT) || DEFAULT_PORT, log: (line) => console.log(stamp(), line) }).then(
    ({ url }) => console.log(`Orchestrator is at ${url}`),
    (e) => {
      console.error(e.code === "EADDRINUSE" ? `Port ${Number(process.env.PORT) || DEFAULT_PORT} is taken; set PORT to another.` : e.message);
      process.exit(1);
    },
  );
}
