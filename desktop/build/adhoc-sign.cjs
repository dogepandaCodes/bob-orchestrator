// electron-builder's afterPack hook: an ad-hoc signature for the Mac app, before the dmg is made.
//
// Without an Apple Developer ID the app is unsigned, and building it changes Electron's own
// bundle, which breaks the signature it came with. A downloaded app with a broken signature is
// refused as "damaged", with no way past it; an ad-hoc signed one gets macOS's usual
// "Open Anyway" in System Settings > Privacy & Security. Native code inside the app is signed
// first (node-pty's addon and its spawn helper), then the bundle around it.
const { execFileSync } = require("node:child_process");
const { readdirSync, statSync } = require("node:fs");
const { join } = require("node:path");

function nativeFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isDirectory()) nativeFiles(path, out);
    else if (name.endsWith(".node") || name.endsWith(".dylib") || name === "spawn-helper") out.push(path);
  }
  return out;
}

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const sign = (path) => execFileSync("codesign", ["--force", "--sign", "-", path], { stdio: "pipe" });
  const resources = join(app, "Contents", "Resources", "app");
  for (const file of nativeFiles(join(resources, "node_modules"))) sign(file);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
};
