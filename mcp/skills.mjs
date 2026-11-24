import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

/**
 * Bob Shell's skills, as Bob itself finds them. A skill is a folder holding a
 * SKILL.md: YAML frontmatter (`name`, `description`, optional `metadata`) and
 * a body Bob follows when the skill activates.
 *
 * Where Bob looks, first match by name wins (workspace > global > plugin):
 *   <repo>/.bob/skills, then <repo>/.agents/skills, then <repo>/.claude/skills
 *   <repo>/.bob/<prefix>/skills (nested roots)
 *   ~/.bob/skills
 *   ~/.bob/plugins/<plugin>/skills
 *
 * The one switch Bob honours per skill is `metadata.disable-model-invocation`:
 * true means Bob never uses it on its own, only as a /command. Skills that came
 * with a plugin are listed but not edited — an update would overwrite the edit.
 */
const HOME = (() => {
  try {
    return realpathSync(homedir());
  } catch {
    return homedir();
  }
})();

// Bob skips a skill whose folder name breaks this, silently.
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const validName = (name) => NAME.test(name) && name.length <= 64;

const refuse = (message) => Object.assign(new Error(message), { code: -32602 });
const display = (path) => (path.startsWith(HOME + sep) ? `~${path.slice(HOME.length)}` : path);

const subdirs = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(dir, e.name));
  } catch {
    return [];
  }
};

/** Skill folders in Bob's order of precedence. */
function roots(repo) {
  const bob = join(repo, ".bob");
  return [
    ...[".bob", ".agents", ".claude"].map((root) => ({ dir: join(repo, root, "skills"), scope: "repo" })),
    ...subdirs(bob)
      .flatMap((d) => [join(d, "skills"), ...subdirs(d).map((dd) => join(dd, "skills"))])
      .filter((d) => d !== join(bob, "skills"))
      .map((dir) => ({ dir, scope: "repo" })),
    { dir: join(HOME, ".bob", "skills"), scope: "global" },
    ...subdirs(join(HOME, ".bob", "plugins")).map((d) => ({ dir: join(d, "skills"), scope: "plugin" })),
  ];
}

/* ------------------------------------------------------------ frontmatter */

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function split(text) {
  const m = FRONT.exec(text);
  return m ? { front: m[1], body: text.slice(m[0].length) } : { front: null, body: text };
}

function unquote(value) {
  const v = value.trim();
  if (/^".*"$/.test(v)) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (/^'.*'$/.test(v)) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

const TOP_KEY = /^([A-Za-z0-9_-]+):\s*(.*)$/;

/** The handful of fields Bob reads. Not a YAML parser — skill frontmatter is simple. */
function readFront(front) {
  const out = { metadata: {} };
  const lines = (front ?? "").split(/\r?\n/);
  let inMetadata = false;
  for (let i = 0; i < lines.length; i++) {
    const top = TOP_KEY.exec(lines[i]);
    if (top) {
      const [, key] = top;
      let value = top[2];
      inMetadata = key === "metadata" && !value.trim();
      if (inMetadata) continue;
      if (/^[>|][+-]?$/.test(value.trim())) {
        const parts = [];
        while (i + 1 < lines.length && !TOP_KEY.test(lines[i + 1])) parts.push(lines[++i].trim());
        value = parts.join(value.trim().startsWith("|") ? "\n" : " ").trim();
      }
      out[key] = unquote(value);
      continue;
    }
    const nested = /^\s+([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i]);
    if (nested && inMetadata) out.metadata[nested[1]] = unquote(nested[2]);
  }
  return out;
}

const truthy = (v) => /^(true|yes|on)$/i.test(String(v ?? "").trim());

/* ---------------------------------------------------------------- listing */

function readSkill(path, name, scope) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const { front, body } = split(text);
  const meta = readFront(front);
  // Bob's fallback when a skill has no description: its first line of body.
  const description = meta.description || body.split(/\r?\n/).find((l) => l.trim())?.replace(/^#+\s*/, "").trim() || "";
  const valid = validName(name);
  return {
    name,
    description,
    scope,
    path,
    display: display(path),
    auto: !truthy(meta.metadata["disable-model-invocation"]),
    command: String(meta.metadata["user-invocable"] ?? "true").trim() !== "false",
    valid,
    editable: valid && scope !== "plugin",
    body,
  };
}

/** Every skill Bob would see in `repo`, after Bob's own deduplication. */
function collect(repo) {
  const seen = new Map();
  for (const { dir, scope } of roots(repo)) {
    for (const folder of subdirs(dir)) {
      const file = join(folder, "SKILL.md");
      if (!existsSync(file)) continue;
      const name = folder.slice(dir.length + 1);
      if (seen.has(name)) {
        // The first one stays in force; note what it hides.
        const winner = seen.get(name);
        winner.overrides ??= scope;
        continue;
      }
      const skill = readSkill(file, name, scope);
      if (skill) seen.set(name, skill);
    }
  }
  const order = { repo: 0, global: 1, plugin: 2 };
  return [...seen.values()].sort((a, b) => order[a.scope] - order[b.scope] || a.name.localeCompare(b.name));
}

const summary = ({ body, ...rest }) => rest;

export const listSkills = (repo) => collect(repo).map(summary);

/** Only a file the listing just returned can be read or written through here. */
function find(repo, path) {
  const skill = collect(repo).find((s) => s.path === path);
  if (!skill) throw refuse("That skill isn't one Bob sees in this repo any more. Reload the list.");
  return skill;
}

export function readSkillContent(repo, path) {
  const { name, description, body, scope, editable } = find(repo, path);
  return { name, description, body: body.trim(), scope, editable };
}

/* ---------------------------------------------------------------- writing */

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

const join_ = (front, body) => `---\n${front}\n---\n${body.startsWith("\n") ? body : `\n${body}`}`;

function editable(repo, path) {
  const skill = find(repo, path);
  if (!skill.editable) {
    throw refuse(
      skill.scope === "plugin"
        ? "This skill came with a plugin; an update would undo any edit. Change it in the plugin instead."
        : "Bob skips this skill because its folder name isn't valid, so editing it would change nothing.",
    );
  }
  return skill;
}

/**
 * Bob's own per-skill switch: whether Bob may use the skill on its own.
 * For a global skill this applies to Bob everywhere, `bob chat` included.
 */
export function setSkillAuto(repo, path, auto) {
  const skill = editable(repo, path);
  const text = readFileSync(path, "utf8");
  const { front, body } = split(text);
  const lines = (front ?? `name: ${skill.name}`).split(/\r?\n/);
  const at = lines.findIndex((l) => /^\s+disable-model-invocation\s*:/.test(l));
  if (at >= 0) {
    lines[at] = lines[at].replace(/:.*$/, `: ${!auto}`);
  } else if (!auto) {
    const meta = lines.findIndex((l) => /^metadata\s*:/.test(l));
    if (meta < 0) {
      lines.push("metadata:", "  disable-model-invocation: true");
    } else if (/^metadata\s*:\s*(\{\s*\})?\s*$/.test(lines[meta])) {
      lines[meta] = "metadata:";
      lines.splice(meta + 1, 0, "  disable-model-invocation: true");
    } else {
      throw refuse(`${skill.display} writes its metadata on one line; change it by hand.`);
    }
  }
  writeAtomic(path, join_(lines.join("\n"), body));
}

const quoteYaml = (s) => JSON.stringify(String(s).replace(/\s+/g, " ").trim());

export function createSkill(repo, { scope, name, description, body }) {
  const slug = String(name ?? "").trim();
  if (!validName(slug)) {
    throw refuse("Use lowercase letters, digits and single dashes for the name, like api-conventions. Bob skips any other name.");
  }
  if (!String(description ?? "").trim()) throw refuse("Say when Bob should use the skill; that is what makes it activate.");
  const base = scope === "global" ? join(HOME, ".bob", "skills") : join(repo, ".bob", "skills");
  const dir = join(base, slug);
  if (existsSync(dir)) throw refuse(`${display(dir)} already exists.`);
  mkdirSync(dir, { recursive: true });
  const text = String(body ?? "").trim() || `# ${slug}\n\nSteps Bob should follow when this skill applies.`;
  writeAtomic(join(dir, "SKILL.md"), `---\nname: ${slug}\ndescription: ${quoteYaml(description)}\n---\n\n${text}\n`);
  return join(dir, "SKILL.md");
}

export function updateSkill(repo, path, { description, body }) {
  editable(repo, path);
  if (!String(description ?? "").trim()) throw refuse("Say when Bob should use the skill; that is what makes it activate.");
  const { front } = split(readFileSync(path, "utf8"));
  const lines = (front ?? "").split(/\r?\n/).filter((l, i, all) => front !== null || l);
  // Drop the old description, folded continuation lines and all.
  const at = lines.findIndex((l) => /^description\s*:/.test(l));
  if (at >= 0) {
    let end = at + 1;
    while (end < lines.length && !TOP_KEY.test(lines[end])) end++;
    lines.splice(at, end - at, `description: ${quoteYaml(description)}`);
  } else {
    const nameAt = lines.findIndex((l) => /^name\s*:/.test(l));
    lines.splice(nameAt + 1, 0, `description: ${quoteYaml(description)}`);
  }
  writeAtomic(path, join_(lines.join("\n"), `\n${String(body ?? "").trim()}\n`));
}
