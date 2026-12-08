// electron-builder's afterPack hook: trims node-pty to the system being built for, then, for the
// Mac, gives the app its ad-hoc signature (adhoc-sign.cjs) before the dmg is made.
//
// node-pty ships native builds for every system. Each app keeps only its own, for dev mode's
// terminals: the Mac app its darwin builds, the Windows app win32-x64 (ConPTY's conpty.node, the
// console-list helper its kill uses, and winpty for Windows older than 1809), without their .pdb
// debug symbols. Removing them here keeps electron-builder.yml to one list of files: a platform's
// own `files` list would replace the common one rather than add to it.
//
// The Mac app also carries node-pty's build files (binding.gyp, src/unix/), which electron-builder
// leaves out: it copies node-pty to a remote Linux host (mcp/remote/bundle.mjs), where node-pty has
// no prebuilt binary and is compiled from them. Without them the host has nothing to build.
const { cpSync, existsSync, readdirSync, rmSync } = require("node:fs");
const { join } = require("node:path");
const adhocSign = require("./adhoc-sign.cjs").default;

exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName;
  const resources =
    platform === "darwin"
      ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources")
      : join(context.appOutDir, "resources");
  const pty = join(resources, "app", "node_modules", "node-pty");
  // Windows' console helpers (winpty, conpty), used by no build here.
  for (const dir of ["deps", "third_party"]) rmSync(join(pty, dir), { recursive: true, force: true });
  const prebuilds = join(pty, "prebuilds");
  let names = [];
  try {
    names = readdirSync(prebuilds);
  } catch {
    // none shipped
  }
  const own = platform === "darwin" ? (name) => name.startsWith("darwin-") : (name) => name === "win32-x64";
  for (const name of names) {
    if (!own(name)) rmSync(join(prebuilds, name), { recursive: true, force: true });
  }
  if (platform === "win32") {
    const win = join(prebuilds, "win32-x64");
    for (const f of readdirSync(win)) if (f.endsWith(".pdb")) rmSync(join(win, f), { force: true });
    if (!existsSync(join(win, "conpty.node"))) throw new Error("node-pty's win32-x64 build is missing; dev mode's terminals couldn't start on Windows.");
  }
  if (platform === "darwin") {
    const source = join(context.packager.projectDir, "node_modules", "node-pty");
    for (const rel of ["binding.gyp", join("src", "unix")]) {
      if (!existsSync(join(source, rel))) throw new Error(`node-pty's ${rel} is missing from node_modules; a remote host couldn't build it.`);
      cpSync(join(source, rel), join(pty, rel), { recursive: true });
    }
  }
  await adhocSign(context);
};
