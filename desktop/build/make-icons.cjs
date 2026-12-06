// Makes the app's icons from desktop/build/icon-source.png (the art, on white):
//   icon.icns  macOS: the art on a white rounded tile with a soft shadow, at Apple's icon grid
//              (an 824-point tile in 1024, so it sits with the system's own icons in the Dock)
//   icon.ico   Windows: a fuller tile, at 16 to 256 pixels
//   icon.png   1024 pixels, the macOS tile, for anything that wants one picture
// electron-builder finds icon.icns and icon.ico in desktop/build by itself.
//
// Run: npx electron desktop/build/make-icons.cjs   (macOS: uses sips and iconutil)
const { app, BrowserWindow } = require("electron");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const DIR = __dirname;

// Draws the art in a rounded tile on a 1024 canvas: `inset` around the tile, `radius` of its corners.
const DRAW = `async ({ src, inset, radius, shadow }) => {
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
  g.drawImage(img, inset, inset, size, size);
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

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL("data:text/html,<!doctype html><title>icons</title>");
  const src = `data:image/png;base64,${readFileSync(join(DIR, "icon-source.png")).toString("base64")}`;
  const draw = async (opts) => Buffer.from((await win.webContents.executeJavaScript(`(${DRAW})(${JSON.stringify({ src, ...opts })})`)).split(",")[1], "base64");

  const tmp = mkdtempSync(join(tmpdir(), "icons-"));
  try {
    const mac = await draw({ inset: 100, radius: 185, shadow: true });
    const win32 = await draw({ inset: 24, radius: 190, shadow: false });
    writeFileSync(join(DIR, "icon.png"), mac);
    writeFileSync(join(tmp, "mac.png"), mac);
    writeFileSync(join(tmp, "win.png"), win32);
    const resized = (from, size, to) => {
      execFileSync("sips", ["-z", String(size), String(size), from, "--out", to], { stdio: "ignore" });
      return readFileSync(to);
    };

    const set = join(tmp, "icon.iconset");
    require("node:fs").mkdirSync(set);
    for (const size of [16, 32, 128, 256, 512]) {
      resized(join(tmp, "mac.png"), size, join(set, `icon_${size}x${size}.png`));
      resized(join(tmp, "mac.png"), size * 2, join(set, `icon_${size}x${size}@2x.png`));
    }
    execFileSync("iconutil", ["-c", "icns", set, "-o", join(DIR, "icon.icns")]);

    const sizes = [16, 24, 32, 48, 64, 128, 256];
    writeFileSync(join(DIR, "icon.ico"), ico(sizes.map((size) => ({ size, data: resized(join(tmp, "win.png"), size, join(tmp, `w${size}.png`)) }))));
    console.log("wrote icon.icns, icon.ico and icon.png");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  app.exit(0);
});
