/**
 * Starting this code's own Node programs: the MCP server and the terminal host.
 *
 * Under Node, process.execPath is `node`. In the desktop app (desktop/main.mjs)
 * it is the app's own executable, which would open another copy of the app;
 * ELECTRON_RUN_AS_NODE=1 makes it run the script as plain Node instead. A
 * program started that way still sees process.versions.electron, so it passes
 * the flag on to its own Node programs. Terminals never inherit it
 * (mcp/term/pane.mjs): an Electron program started from one would run as Node.
 */
export const NODE = process.execPath;
export const NODE_ENV = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {};
