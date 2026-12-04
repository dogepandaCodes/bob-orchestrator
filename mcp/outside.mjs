import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/**
 * Reading outside a role's workspace. Bob keeps each run to its workspace (the
 * repository, or a change's worktree). In its own UI, which dev mode's panes
 * run, a read outside it stops the run on an approval prompt — "This
 * operation affects files outside the workspace" — that --auto-approve doesn't
 * cover, and a hidden `bob run` refuses it outright.
 *
 * The orchestrator decides instead of the user: a role tool's read_outside
 * names the folders and files outside the workspace that one run may read
 * (parseGrants), and the terminal host answers each prompt in the tab from
 * that list (approvalBox, readTarget, mayReadOutside). Anything else is
 * refused: reads not on the list, every write, and credential stores even
 * when listed (bar OPEN_IN_STORES, named one file at a time).
 */

const MAX_GRANTS = 20;
const home = () => homedir();
const expandHome = (p) => (p === "~" ? home() : p.startsWith("~/") ? join(home(), p.slice(2)) : p);
const under = (path, root) => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
const flat = (s) => String(s ?? "").replace(/\s+/g, "");

// Where credentials live. Never readable through a grant, however it is worded.
const SECRET_DIRS = [
  ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config/gcloud", ".config/gh",
  ".password-store", ".netrc", ".npmrc", ".pypirc", ".git-credentials", ".orchestrator",
  ".bob", "Library/Keychains",
];
const SECRET_NAME = /(^|\/)(\.env(\.[^/]*)?|id_(rsa|ed25519|ecdsa|dsa)[^/]*|\.?credentials(\.json)?)$/i;
const SECRET_EXT = /\.(pem|p12|pfx|key|keystore|jks|asc|gpg)$/i;
// Inside a store, files that hold nothing secret: grantable by this exact path, nothing around it.
const OPEN_IN_STORES = [{ store: ".orchestrator", file: "hacker/host.log", what: "the terminal host's log" }];
const openFiles = () => OPEN_IN_STORES.map((o) => ({ ...o, abs: join(home(), o.store, o.file) }));

/**
 * A credential store or key file: refused outside the workspace whatever was
 * granted. Stores match in any case (macOS's disk ignores it: ~/.SSH is
 * ~/.ssh); an open file only as spelled in OPEN_IN_STORES.
 */
export function isSecretPath(abs) {
  const p = flat(abs);
  if (openFiles().some((o) => p === flat(o.abs))) return false;
  const lower = p.toLowerCase();
  return SECRET_DIRS.some((d) => under(lower, flat(join(home(), d)).toLowerCase())) || SECRET_NAME.test(p) || SECRET_EXT.test(p);
}

/** For a refused store: the files in it that may be listed instead, as a clause of the error. */
function openNote(abs) {
  const lower = flat(abs).toLowerCase();
  const open = openFiles().filter((o) => under(lower, flat(join(home(), o.store)).toLowerCase()));
  return open.length ? `; of ~/${open[0].store}, only ${open.map((o) => `~/${o.store}/${o.file} (${o.what})`).join(", ")} may be listed` : "";
}

const badGrant = (message) => Object.assign(new Error(`read_outside: ${message}`), { code: -32602 });

/**
 * A tool call's read_outside: absolute paths (or ~/…), each a folder or a
 * file. → normalized absolute paths. Refuses the filesystem root, the home
 * folder and anything above it (name what Bob needs, not everything), and
 * credential stores themselves.
 */
export function parseGrants(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw badGrant("must be a list of paths");
  if (list.length > MAX_GRANTS) throw badGrant(`at most ${MAX_GRANTS} paths`);
  const out = [];
  for (const raw of list) {
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) throw badGrant("each entry must be a path");
    const expanded = expandHome(text);
    if (!isAbsolute(expanded)) throw badGrant(`${text} is not absolute; give the full path or start it with ~/`);
    const abs = resolve(expanded);
    if (abs === "/" || under(home(), abs)) throw badGrant(`${text} is too broad; name the folders or files Bob needs`);
    // A folder that only holds one (~/.config, say) is fine: mayReadOutside still refuses the store.
    if (isSecretPath(abs)) throw badGrant(`${text} is a credentials store or key, which Bob may never read${openNote(abs)}`);
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p; // not there (yet): only the path as written can be judged
  }
};

/**
 * Whether a run holding `grants` may read `abs`, a path outside its
 * workspace: inside a grant and not a credentials store, both as written and
 * with symlinks resolved, so a link inside a granted folder can't lead out of
 * it. A grant counts by either spelling (macOS's /tmp is /private/tmp).
 */
export function mayReadOutside(abs, grants) {
  const roots = grants.flatMap((g) => [g, real(g)]);
  const ok = (p) => !isSecretPath(p) && roots.some((g) => under(flat(p), flat(g)));
  return ok(abs) && ok(real(abs));
}

/** The line Bob reads in its task, so it asks only for what it may have. */
export const grantNote = (grants) =>
  grants.length ? `\n\nOutside the workspace you may read only these paths: ${grants.join(", ")}.` : "";

/* ------------------------------------------------------ Bob's approval prompt */

// Bob 2.1.0's approval prompt, at the bottom of its screen:
//
//    ────────────────────────────
//    Search Files in /opt/x for "--effort"        the call, its arguments filled in
//    ────────────────────────────
//
//    ⚠ This operation affects files outside the workspace
//    → Approve Once
//      Approve read tools for task
//      Reject
//      Block Outside Workspace
//
//      ↑↓ (1/4)
//
//    Wait for input after execution: No (Tab to toggle)
//
//    Press Enter to confirm
//
// A narrow pane wraps the title and the warning; nothing here truncates. The
// options always start with Approve Once; "Approve <group> tools for task"
// names the tool's group. "Block Outside Workspace" turns the user's global
// Bob setting off, so the host never picks it.
const RULE = /^\s*─{8,}\s*$/;
const OPTION = /^(Approve Once|Approve \S+ tools for task|Approve for task|Always Allow Command for task|Reject|Block Outside Workspace|Modify with external editor)/;

/**
 * The approval prompt Bob is showing, if any, from the last lines of its
 * screen. → { title, options, selected, outside, guarded, group, key } or null.
 * `guarded`: Bob flagged the call for another reason too (a command's
 * security warning, or its own protected files). `key` names this prompt.
 */
export function approvalBox(text) {
  const lines = String(text).split("\n");
  let end = lines.length;
  while (end && !lines[end - 1].trim()) end--;
  let enter = -1;
  for (let i = end - 1, seen = 0; i >= 0 && seen < 4; i--) {
    if (!lines[i].trim()) continue;
    seen++;
    if (/^\s*Press Enter to confirm\s*$/.test(lines[i])) {
      enter = i;
      break;
    }
  }
  if (enter < 0) return null;
  let wait = enter - 1;
  while (wait > enter - 6 && wait >= 0 && !/Wait for input after/.test(lines[wait])) wait--;
  if (wait < 0 || !/Wait for input after/.test(lines[wait])) return null;
  let first = wait - 1;
  while (first > wait - 16 && first >= 0 && !/^\s*(→\s*)?Approve Once\s*$/.test(lines[first])) first--;
  if (first < 0 || !/^\s*(→\s*)?Approve Once\s*$/.test(lines[first])) return null;

  const options = [];
  let selected = -1;
  for (let i = first; i < wait; i++) {
    let t = lines[i].trim();
    if (!t || t.startsWith("↑↓")) continue;
    const on = t.startsWith("→");
    if (on) t = t.replace(/^→\s*/, "");
    if (on || OPTION.test(t) || !options.length) {
      if (on) selected = options.length;
      options.push(t);
    } else {
      options[options.length - 1] += ` ${t}`; // a long label wrapped
    }
  }
  let close = first - 1;
  while (close >= 0 && !RULE.test(lines[close])) close--;
  let open = close - 1;
  while (open >= 0 && !RULE.test(lines[open])) open--;
  if (open < 0) return null;
  const title = lines.slice(open + 1, close).map((l) => l.trim()).filter(Boolean).join(" ");
  const notes = flat(lines.slice(close + 1, first).join(" "));
  return {
    title,
    options,
    selected,
    outside: notes.includes("Thisoperationaffectsfilesoutsidetheworkspace"),
    guarded: notes.includes("SecurityWarning") || notes.includes("protectedBobfiles"),
    group: options.map((o) => /^Approve (\S+) tools for task$/.exec(o)?.[1]).find(Boolean) ?? null,
    key: `${flat(title)}|${options.join("|")}`,
  };
}

// Bob's read tools, as their approval titles read with the whitespace taken
// out (a wrapped path then reads whole): [tool, pattern with the path first].
const READ_TITLES = [
  ["Read File", /^ReadFile(.+?)(?:\([\d,-]+\))?$/],
  ["Read Office file", /^ReadOfficefile(.+)$/],
  ["List Files", /^ListFilesin(.+)$/],
  ["Search Files", /^SearchFilesin(.+?)(?:for".*")?$/],
  ["Find Files", /^FindFilesin(.+?)(?:withpattern".*")?$/],
  ["Get Symbols Overview", /^GetSymbolsOverviewfor(.+)$/],
];

/**
 * The file or folder a read prompt is about, resolved the way Bob resolves it
 * (~/ expanded, relative to the workspace). → { tool, path } or null when the
 * title isn't one of Bob's read tools. Whitespace inside the path is lost:
 * mayReadOutside compares without it.
 */
export function readTarget(title, workspace) {
  const t = flat(title);
  for (const [tool, pattern] of READ_TITLES) {
    const m = pattern.exec(t);
    if (m) return { tool, path: resolve(workspace, expandHome(m[1])) };
  }
  return null;
}
