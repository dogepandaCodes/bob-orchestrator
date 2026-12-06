// Run with `pnpm test`. The download site (site/) links to installers that electron-builder.yml names
// and states which macOS the app needs; these checks fail when either side changes alone.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const SITE = join(ROOT, "site");
const html = readFileSync(join(SITE, "index.html"), "utf8");
const builder = readFileSync(join(ROOT, "electron-builder.yml"), "utf8");

/** A top-level or nested `key: value` line's value, from the packaging config. */
const yamlValue = (key) => builder.match(new RegExp(`^\\s*${key}:\\s*(.+)$`, "m"))?.[1].trim();

test("each download button names an installer the build makes", () => {
  const product = yamlValue("productName");
  const pattern = yamlValue("artifactName");
  const arches = yamlValue("arch").replace(/[[\]\s]/g, "").split(",");
  assert.deepEqual(arches, ["arm64", "x64"]);

  for (const arch of arches) {
    const file = pattern.replace("${productName}", product).replace("${arch}", arch).replace("${ext}", "dmg");
    const link = html.match(new RegExp(`data-arch="${arch}" href="([^"]+)"`))?.[1];
    assert.ok(link, `no download button for ${arch}`);
    assert.match(link, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/latest\/download\//);
    assert.equal(link.split("/").pop(), file);
  }
});

test("the Windows button names the installer the build makes", () => {
  const product = yamlValue("productName");
  const nsis = builder.match(/^nsis:\n((?:[ \t]+.*\n?)+)/m)?.[1] ?? "";
  const pattern = nsis.match(/artifactName:\s*(.+)/)?.[1].trim();
  const win = builder.match(/^win:\n((?:[ \t]+.*\n?)+)/m)?.[1] ?? "";
  assert.deepEqual(win.match(/arch:\s*\[([^\]]*)\]/)?.[1].split(",").map((a) => a.trim()), ["x64"]);
  assert.ok(pattern, "electron-builder.yml names the Windows installer");
  const file = pattern.replace("${productName}", product).replace("${arch}", "x64").replace("${ext}", "exe");
  const link = html.match(/data-platform="win" href="([^"]+)"/)?.[1];
  assert.ok(link, "no Windows download button");
  assert.match(link, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/latest\/download\//);
  assert.equal(link.split("/").pop(), file);
});

test("the page's own files exist", () => {
  const local = [...html.matchAll(/(?:href|src)="([^"#:]+)"/g)].map((m) => m[1]);
  assert.ok(local.length >= 3, "expected the stylesheet, script and icon");
  for (const path of local) assert.ok(existsSync(join(SITE, path)), `site/${path} is missing`);
});

test("every in-page link has a target", () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(id), `#${id} has no target`);
});

// Electron sets the app's minimum macOS; a newer Electron can raise it.
const plist = join(ROOT, "node_modules/electron/dist/Electron.app/Contents/Info.plist");
test("the macOS version the page asks for is Electron's minimum", { skip: !existsSync(plist) && "Electron isn't downloaded" }, () => {
  const min = execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :LSMinimumSystemVersion", plist], { encoding: "utf8" }).trim();
  const major = min.split(".")[0];
  assert.match(html, new RegExp(`macOS ${major} \\w+ or later`), `Electron needs macOS ${min}`);
});
