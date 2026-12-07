import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { tarGz } from "./tar.mjs";

/**
 * What a remote host gets: this code's server side (mcp/), and the packages
 * it loads at run time: ws (the terminal host's WebSocket), node-pty (its
 * terminals), node-addon-api (to build node-pty there), and @xterm/headless
 * with @xterm/addon-serialize (each pane's screen, kept for a reconnect).
 * test/remote.test.mjs checks every package mcp/ imports is here. node-pty goes
 * as source plus the Mac builds; on Linux it is built on the host, since it
 * ships no Linux build. The page is not sent: it stays on this machine.
 *
 * The version is a hash of every file sent, so a host gets a fresh copy
 * exactly when the code changed, in its own folder.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..", "..");
const require = createRequire(import.meta.url);

const slash = (p) => p.split(sep).join("/");

function walk(dir, keep, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walk(path, keep, out);
    else if (entry.isFile() && keep(path)) out.push(path);
  }
  return out;
}

function packageDir(name, from = require) {
  return dirname(from.resolve(`${name}/package.json`));
}

/** What each package contributes: its folder, and which of its files (relative paths) go. */
function sources() {
  const mcp = join(ROOT, "mcp");
  const pty = packageDir("node-pty");
  const ptyRequire = createRequire(join(pty, "package.json"));
  return [
    {
      dir: mcp,
      as: "mcp",
      keep: (rel) => !/\.local\.json/.test(rel) && rel !== "README.md" && !rel.endsWith(".DS_Store"),
    },
    { dir: packageDir("ws"), as: "node_modules/ws", keep: (rel) => !/\.md$/i.test(rel) },
    {
      dir: pty,
      as: "node_modules/node-pty",
      keep: (rel) =>
        rel === "package.json" ||
        rel === "binding.gyp" ||
        rel === "LICENSE" ||
        rel.startsWith("scripts/") ||
        rel.startsWith("src/unix/") ||
        rel.startsWith("prebuilds/darwin-") ||
        (rel.startsWith("lib/") && rel.endsWith(".js") && !rel.endsWith(".test.js")),
    },
    { dir: packageDir("node-addon-api", ptyRequire), as: "node_modules/node-addon-api", keep: (rel) => !/\.md$/i.test(rel) },
    // Plain JavaScript, no dependencies: the package file, the licence and the built code.
    ...["@xterm/headless", "@xterm/addon-serialize"].map((name) => ({
      dir: packageDir(name),
      as: `node_modules/${name}`,
      keep: (rel) => rel === "package.json" || rel === "LICENSE" || /^lib[^/]*\/[^/]+\.m?js$/.test(rel),
    })),
  ];
}

const pkgVersion = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;

let cached = null;

/**
 * → { version, files: [{ name, data, mode }] }, read once per process: the
 * code a host runs is the code this process started with.
 */
export function serverBundle() {
  if (cached) return cached;
  const files = [];
  for (const s of sources()) {
    for (const path of walk(s.dir, (p) => s.keep(slash(relative(s.dir, p))))) {
      const st = statSync(path);
      files.push({ name: `${s.as}/${slash(relative(s.dir, path))}`, data: readFileSync(path), mode: st.mode & 0o111 ? 0o755 : 0o644 });
    }
  }
  // A package.json naming the two native-or-not packages, so `npm rebuild node-pty` finds them.
  const manifest = {
    name: "orchestrator-remote-server",
    private: true,
    type: "module",
    dependencies: { "node-pty": pkgVersion(packageDir("node-pty")), ws: pkgVersion(packageDir("ws")) },
  };
  files.push({ name: "package.json", data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`), mode: 0o644 });
  files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const h = createHash("sha256");
  for (const f of files) h.update(`${f.name}\0${f.mode}\0${f.data.length}\0`).update(f.data);
  cached = { version: h.digest("hex").slice(0, 16), files };
  return cached;
}

/** The bundle as a gzipped tar, for `tar -xzf -` on the host. */
export function serverArchive() {
  return tarGz(serverBundle().files);
}
