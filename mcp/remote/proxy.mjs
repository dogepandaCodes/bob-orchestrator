import http from "node:http";
import net from "node:net";

/**
 * Passing the page's bridge requests to a remote host's bridge, through the
 * local end of ssh's socket forwarding (mcp/remote/connection.mjs). The bridge
 * here has already checked the request is local and from this page.
 */

/** One HTTP request, streamed both ways; closing the page's request closes the remote one, which cancels a Bob run there. */
export function proxyHttp(req, res, socketPath, { host = "the remote host" } = {}) {
  const up = http.request({ socketPath, method: req.method, path: req.url, headers: req.headers }, (upRes) => {
    res.writeHead(upRes.statusCode ?? 502, upRes.headers);
    upRes.pipe(res);
    upRes.on("error", () => res.destroy());
  });
  up.on("error", (e) => {
    if (res.headersSent) return res.destroy();
    res.statusCode = 502;
    res.setHeader("content-type", "application/json");
    res.setHeader("cache-control", "no-store");
    res.end(JSON.stringify({ error: `Couldn't reach Orchestrator on ${host}: ${e.message}`, remote: true }));
  });
  res.on("close", () => {
    if (!res.writableFinished) up.destroy();
  });
  req.pipe(up);
}

/** A WebSocket upgrade (dev mode's terminals), handed over byte for byte. */
export function proxyUpgrade(req, socket, head, socketPath) {
  const up = net.connect(socketPath);
  up.on("connect", () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    up.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head?.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  const close = () => {
    up.destroy();
    socket.destroy();
  };
  up.on("error", close);
  socket.on("error", close);
  up.on("close", close);
  socket.on("close", close);
}
