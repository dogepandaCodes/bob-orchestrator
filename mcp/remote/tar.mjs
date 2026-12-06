import { gzipSync } from "node:zlib";

/**
 * A gzipped ustar archive of plain files, for copying the server to a remote
 * host (`tar -xzf -` there). Written here rather than by the system's tar: the
 * Mac's adds extended attributes that GNU tar warns about, and nothing else
 * than regular files and their modes is needed.
 */

const BLOCK = 512;

function header(name, size, mode, mtime) {
  const h = Buffer.alloc(BLOCK);
  let path = name;
  let prefix = "";
  if (Buffer.byteLength(path) > 100) {
    // ustar splits a long path at a slash: up to 155 bytes of prefix, up to 100 of name.
    const cut = path.lastIndexOf("/", path.length - 1);
    for (let i = cut; i > 0; i = path.lastIndexOf("/", i - 1)) {
      if (Buffer.byteLength(path.slice(0, i)) <= 155 && Buffer.byteLength(path.slice(i + 1)) <= 100) {
        prefix = path.slice(0, i);
        path = path.slice(i + 1);
        break;
      }
    }
    if (!prefix) throw new Error(`Path too long for the archive: ${name}`);
  }
  const put = (text, offset, length) => h.write(text, offset, length, "utf8");
  const octal = (n, length) => `${n.toString(8).padStart(length - 1, "0")}\0`;
  put(path, 0, 100);
  put(octal(mode & 0o7777, 8), 100, 8);
  put(octal(0, 8), 108, 8); // uid
  put(octal(0, 8), 116, 8); // gid
  put(octal(size, 12), 124, 12);
  put(octal(Math.floor(mtime), 12), 136, 12);
  put("        ", 148, 8); // checksum, counted as spaces
  put("0", 156, 1); // a regular file
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  put(prefix, 345, 155);
  let sum = 0;
  for (const byte of h) sum += byte;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return h;
}

/**
 * `files`: [{ name, data: Buffer, mode }] with relative, slash-separated names.
 * → the archive, gzipped. Every file's time is `mtime` (seconds), so the same
 * files give the same bytes.
 */
export function tarGz(files, { mtime = 0 } = {}) {
  const parts = [];
  for (const f of files) {
    if (f.name.startsWith("/") || f.name.split("/").includes("..")) throw new Error(`Not a relative path: ${f.name}`);
    parts.push(header(f.name, f.data.length, f.mode ?? 0o644, mtime), f.data);
    const pad = (BLOCK - (f.data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return gzipSync(Buffer.concat(parts));
}
