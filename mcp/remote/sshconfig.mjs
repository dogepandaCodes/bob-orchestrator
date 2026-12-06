import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";

/**
 * The hosts named in the user's ssh config (~/.ssh/config and the files it
 * Includes), for the remote picker. Only what the picker shows is read: each
 * `Host` alias and its HostName, User and Port. Patterns (`*`, `?`, `!`) name
 * no one host, so they are left out. Connecting goes through `ssh <alias>`,
 * which applies the whole config itself (keys, ProxyJump, and the rest).
 */

const MAX_FILES = 32;

/** `~/x` and relative Include paths, the way ssh resolves them: relative to ~/.ssh. */
function resolveInclude(pattern, home) {
  const p = pattern.replace(/^~(?=\/|$)/, home);
  return isAbsolute(p) ? p : join(home, ".ssh", p);
}

/** The files a glob names (only `*` and `?` in the last part, which is all ssh configs use in practice). */
function expand(path) {
  const name = basename(path);
  if (!/[*?]/.test(name)) return [path];
  const re = new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  try {
    return readdirSync(dirname(path))
      .filter((f) => re.test(f))
      .sort()
      .map((f) => join(dirname(path), f));
  } catch {
    return [];
  }
}

/** Parses config text into `[keyword, value]` pairs: `Key value`, `Key=value`, quotes stripped, comments dropped. */
export function configLines(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^(\S+?)(?:\s*=\s*|\s+)(.*)$/.exec(line);
    if (!m) continue;
    out.push([m[1].toLowerCase(), m[2].trim()]);
  }
  return out;
}

const words = (value) => [...value.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);

/**
 * The hosts in `text` (one config file's contents), following Include through `read`.
 * → [{ alias, hostName, user, port }] in the order they appear, each alias once.
 */
export function parseHosts(text, { home = homedir(), read = (p) => readFileSync(p, "utf8"), seen = new Set() } = {}) {
  const hosts = [];
  let current = [];
  const visit = (body) => {
    for (const [key, value] of configLines(body)) {
      if (key === "host") {
        current = words(value)
          .filter((alias) => !/[*?!]/.test(alias))
          .map((alias) => ({ alias, hostName: null, user: null, port: null }));
        hosts.push(...current);
      } else if (key === "match") {
        current = [];
      } else if (key === "include") {
        for (const pattern of words(value)) {
          for (const file of expand(resolveInclude(pattern, home))) {
            if (seen.has(file) || seen.size >= MAX_FILES) continue;
            seen.add(file);
            try {
              if (!statSync(file).isFile()) continue;
              const saved = current;
              visit(read(file));
              current = saved;
            } catch {
              // an Include that names nothing is not an error to ssh either
            }
          }
        }
      } else if (current.length) {
        // The first value given wins, as in ssh.
        const field = key === "hostname" ? "hostName" : key === "user" ? "user" : key === "port" ? "port" : null;
        if (field) for (const h of current) h[field] ??= words(value)[0] ?? null;
      }
    }
  };
  visit(text);
  const byAlias = new Map();
  for (const h of hosts) if (!byAlias.has(h.alias)) byAlias.set(h.alias, h);
  return [...byAlias.values()];
}

/** The hosts in ~/.ssh/config, or [] when there is none. */
export function sshHosts(home = homedir()) {
  const file = join(home, ".ssh", "config");
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  return parseHosts(text, { home, seen: new Set([file]) });
}

/**
 * Checks what the user typed or picked before it reaches ssh's arguments:
 * `alias`, `host`, `user@host`, `user@host:port`, or `[v6]:port`. Never starts
 * with `-`, which ssh would read as an option (`-oProxyCommand=…`).
 * → { destination, port } or throws.
 */
export function parseDestination(input) {
  const text = String(input ?? "").trim();
  if (!text) throw new Error("Name a host, like my-vm or user@host.");
  if (text.startsWith("-") || /[\s'"`$;&|<>\\]/.test(text)) throw new Error(`"${text}" isn't a host name ssh can use.`);
  let destination = text;
  let port = null;
  const v6 = /^((?:[^@]+@)?)\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (v6) {
    destination = `${v6[1]}${v6[2]}`;
    port = v6[3] ?? null;
  } else {
    const m = /^([^:]+):(\d+)$/.exec(text);
    if (m) {
      destination = m[1];
      port = m[2];
    }
  }
  if (port !== null && !(Number(port) >= 1 && Number(port) <= 65535)) throw new Error(`Port ${port} is out of range.`);
  if (!/^[A-Za-z0-9._%@:+\-]+$/.test(destination) || destination.startsWith("-") || destination.endsWith("@")) {
    throw new Error(`"${text}" isn't a host name ssh can use.`);
  }
  return { destination, port: port === null ? null : Number(port) };
}
