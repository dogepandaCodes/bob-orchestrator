// Makes the app's icons from desktop/build/icon-source.png (the art, on white):
//   icon.icns  macOS: the art on a white rounded tile with a soft shadow, at Apple's icon grid
//              (an 824-point tile in 1024, so it sits with the system's own icons in the Dock)
//   icon.ico   Windows: a fuller tile, at 16 to 256 pixels
//   icon.png   1024 pixels, the macOS tile, for anything that wants one picture
// electron-builder finds icon.icns and icon.ico in desktop/build by itself.
//
// And the installers' icons from desktop/build/installer-source.svg (IBM Bob's hard-hat mark, from
// bob.ibm.com, in its light colours), on the same tiles with room around the art:
//   installer.icns  the .dmg's volume icon (dmg.icon in electron-builder.yml)
//   installer.ico   Setup.exe and its progress window (nsis.installerIcon, installerHeaderIcon)
//
// Run: npx electron desktop/build/make-icons.cjs [app|installer]   (both without one; macOS: uses
// sips and iconutil)
const { app, BrowserWindow } = require("electron");
const { execFileSync } = require("node:child_process");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const DIR = __dirname;

// Draws the art in a rounded tile on a 1024 canvas: `inset` around the tile, `radius` of its corners.
// `pad` keeps the art that far inside the tile (art that runs to its own edges needs it).
const DRAW = `async ({ src, inset, radius, shadow, pad = 0 }) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = c.height = 1024;
  const g = c.getContext("2d");
  const size = 1024 - 2 * inset;
  const tile = () => { g.beginPath(); g.roundRect(inset, inset, size, size, radius); };
  if (shadow) {
    g.save();
    g.shadowColor = "rgba(0, 0, 0, 0.30)";
    g.shadowBlur = 28;
    g.shadowOffsetY = 12;
    tile();
    g.fillStyle = "#ffffff";
    g.fill();
    g.restore();
  }
  g.save();
  tile();
  g.clip();
  g.fillStyle = "#ffffff";
  g.fillRect(inset, inset, size, size);
  g.imageSmoothingQuality = "high";
  g.drawImage(img, inset + pad, inset + pad, size - 2 * pad, size - 2 * pad);
  g.restore();
  tile();
  g.lineWidth = 2;
  g.strokeStyle = "rgba(0, 0, 0, 0.08)";
  g.stroke();
  return c.toDataURL("image/png");
}`;

/** An .ico holding PNG images (Windows Vista and later read them). */
function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

const SETS = {
  app: { source: "icon-source.png", type: "image/png", name: "icon", pad: 0, png: true },
  installer: { source: "installer-source.svg", type: "image/svg+xml", name: "installer", pad: 150 },
};
const only = process.argv.find((a) => a in SETS);

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL("data:text/html,<!doctype html><title>icons</title>");
  const tmp = mkdtempSync(join(tmpdir(), "icons-"));
  try {
    for (const [id, set] of Object.entries(SETS)) {
      if (only && only !== id) continue;
      const src = `data:${set.type};base64,${readFileSync(join(DIR, set.source)).toString("base64")}`;
      const draw = async (opts) =>
        Buffer.from((await win.webContents.executeJavaScript(`(${DRAW})(${JSON.stringify({ src, pad: set.pad, ...opts })})`)).split(",")[1], "base64");
      // The Windows tile is fuller, so its art keeps the same share of it.
      const mac = await draw({ inset: 100, radius: 185, shadow: true });
      const win32 = await draw({ inset: 24, radius: 190, shadow: false, pad: Math.round((set.pad * 976) / 824) });
      if (set.png) writeFileSync(join(DIR, `${set.name}.png`), mac);
      writeFileSync(join(tmp, `${id}-mac.png`), mac);
      writeFileSync(join(tmp, `${id}-win.png`), win32);
      const resized = (from, size, to) => {
        execFileSync("sips", ["-z", String(size), String(size), from, "--out", to], { stdio: "ignore" });
        return readFileSync(to);
      };

      const iconset = join(tmp, `${id}.iconset`);
      mkdirSync(iconset);
      for (const size of [16, 32, 128, 256, 512]) {
        resized(join(tmp, `${id}-mac.png`), size, join(iconset, `icon_${size}x${size}.png`));
        resized(join(tmp, `${id}-mac.png`), size * 2, join(iconset, `icon_${size}x${size}@2x.png`));
      }
      execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(DIR, `${set.name}.icns`)]);

      const sizes = [16, 24, 32, 48, 64, 128, 256];
      const pngs = sizes.map((size) => ({ size, data: resized(join(tmp, `${id}-win.png`), size, join(tmp, `${id}-w${size}.png`)) }));
      writeFileSync(join(DIR, `${set.name}.ico`), ico(pngs));
      console.log(`wrote ${set.name}.icns and ${set.name}.ico${set.png ? ` and ${set.name}.png` : ""}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  app.exit(0);
});
