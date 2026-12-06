// electron-builder's afterPack hook: trims node-pty to the system being built for, then, for the
// Mac, gives the app its ad-hoc signature (adhoc-sign.cjs) before the dmg is made.
//
// node-pty ships native builds for every system. The Mac app needs only its own (dev mode's
// terminals); the Windows app needs none, since dev mode is Mac only for now. Removing them here
// keeps electron-builder.yml to one list of files: a platform's own `files` list would replace the
// common one rather than add to it.
const { readdirSync, rmSync } = require("node:fs");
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
  for (const name of names) {
    if (platform !== "darwin" || !name.startsWith("darwin-")) rmSync(join(prebuilds, name), { recursive: true, force: true });
  }
  await adhocSign(context);
};
