// The line service can create, rename and replace anything in the folders it shares with the OS (the hand-off and the
// private sockets folder) at any time. So the OS never resolves a name there twice: it opens the folder it was configured
// with, checks that handle, and reaches everything below it one name at a time from an open directory handle, never
// following a link. Node has no openat, so `/proc/self/fd/<fd>/<name>` stands in for it: the kernel looks the name up in
// the directory that handle holds, whatever has since been renamed or replaced around it. Linux only (HANDOFF): elsewhere
// every open here is refused, and the phone file features say they aren't set up. Every handle is owned by one scope and
// closed only after its last use, so no number is ever used after its handle closed. No imports from the rest of the
// server, so tests can call it.
import { randomBytes } from "node:crypto";
import { closeSync, constants as c, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, rmdirSync, unlinkSync, type Stats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";

export const HANDOFF = process.platform === "linux";
export const O_PATH = 0o10000000; // Linux's value; Node doesn't name it. A handle that names a file without opening it.
const DIR = c.O_RDONLY | c.O_DIRECTORY | c.O_NOFOLLOW;
const TOKEN = /^[a-f0-9]{32}$/;
export const at = (fd: number, name?: string) => `/proc/self/fd/${fd}` + (name === undefined ? "" : "/" + name);
export const refused = () => Object.assign(new Error("The hand-off changed under the OS"), { code: "EHANDOFF" });
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;
const part = (name: string) => !!name && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0");
/** This account's, with no access for anyone else and no setuid, setgid or sticky bit. */
export const owned = (info: Stats) => info.uid === process.getuid?.() && !(info.mode & 0o7077);

/** Keep an open handle only when `ok` accepts what it really is; otherwise close it and refuse. */
export function check(fd: number, ok: (info: Stats) => boolean) {
  try {
    const info = fstatSync(fd);
    if (ok(info)) return info;
    throw refused();
  } catch (error) { closeSync(fd); throw error; }
}

/** The configured folder itself: a private directory of this account, at exactly that path with no link on the way. */
export function openRoot(path: string) {
  if (!HANDOFF) throw refused();
  const root = resolve(path), fd = openSync(root, DIR);
  check(fd, (info) => info.isDirectory() && owned(info) && readlinkSync(at(fd)) === root);
  return fd;
}

/** A private directory below an open one, made (0700) first when `make` says so. */
export function openDir(parent: number, name: string, make = false) {
  if (!part(name)) throw refused();
  if (make) try { mkdirSync(at(parent, name), { mode: 0o700 }); } catch (error) { if (errno(error) !== "EEXIST") throw error; }
  const fd = openSync(at(parent, name), DIR);
  check(fd, (info) => info.isDirectory() && owned(info));
  return fd;
}

/** Open a file the line named under the hand-off, once, for reading. Each folder on the way is opened from the one above
 *  without following a link, and the file is first only named (O_PATH, so a FIFO or a device is never really opened):
 *  it must be a private regular file of this account with one link. The returned handle is the only way to its bytes;
 *  the caller never uses the path again, and copies from it (copy-handle.ts) rather than linking it. */
export async function openSource(spool: string, source: string) {
  const root = resolve(spool), names = source.slice(root.length + 1).split(sep);
  if (resolve(source) !== source || !source.startsWith(root + sep) || !names.every(part)) throw refused();
  const leaf = names.pop()!;
  let dir = openRoot(root);
  try {
    for (const name of names) { const next = openDir(dir, name); closeSync(dir); dir = next; }
    return await openFile(dir, leaf, root);
  } finally { closeSync(dir); }
}
/** The last step of openSource: name the file from its folder's handle, check it, then open that very file. */
export async function openFile(dir: number, name: string, root: string) {
  if (!part(name)) throw refused();
  const named = openSync(at(dir, name), O_PATH | c.O_NOFOLLOW);
  const found = check(named, (info) => info.isFile() && info.nlink === 1 && owned(info) && readlinkSync(at(named)).startsWith(root + sep));
  try {
    const handle = await open(at(named), c.O_RDONLY | c.O_NONBLOCK | c.O_NOCTTY);
    try {
      const info = await handle.stat();
      if (info.dev === found.dev && info.ino === found.ino) return { handle, info };
    } catch (error) { await handle.close(); throw error; }
    await handle.close();
    throw refused();
  } finally { closeSync(named); }
}

/** Remove one export folder the OS made: its entries (a link itself, never what it points to; a folder the line put there
 *  stays), then the folder if that empties it. */
function clear(exports: number, token: string) {
  let dir: number;
  try { dir = openDir(exports, token); } catch { return; }
  try {
    for (const name of readdirSync(at(dir))) try { unlinkSync(at(dir, name)); } catch { /* left for the line */ }
  } finally { closeSync(dir); }
  try { rmdirSync(at(exports, token)); } catch { /* not empty, or already gone */ }
}
/** Run `use` with the open exports folder, synchronously: both handles are closed when it returns. */
function inExports(spool: string, use: (exports: number) => void) {
  const root = openRoot(spool);
  try {
    let exports: number;
    try { exports = openDir(root, "exports"); } catch (error) { if (errno(error) === "ENOENT") return; throw error; }
    try { use(exports); } finally { closeSync(exports); }
  } finally { closeSync(root); }
}

/** Make <hand-off>/exports/<new 32 hex>/<name> and write it only through its own handle; nothing there is opened by
 *  name. The path returned is for the line, which moves the file out. On failure, what was made is removed. Every
 *  handle here stays open, in this one scope, until the cleanup that needs it is done. */
export async function writeExport(spool: string, name: string, write: (file: FileHandle) => Promise<void>) {
  if (!part(name)) throw refused();
  const token = randomBytes(16).toString("hex"), root = openRoot(spool);
  let exports: number | undefined, dir: number | undefined, file: FileHandle | undefined, made = false;
  try {
    exports = openDir(root, "exports", true);
    mkdirSync(at(exports, token), { mode: 0o700 }); // exclusive: a name already there is refused
    made = true;
    dir = openDir(exports, token);
    file = await open(at(dir, name), c.O_WRONLY | c.O_CREAT | c.O_EXCL | c.O_NOFOLLOW, 0o600);
    await write(file);
    await file.sync();
    const { size } = await file.stat();
    const done = file;
    file = undefined;
    await done.close();
    return { path: join(resolve(spool), "exports", token, name), size };
  } catch (error) {
    await file?.close().catch(() => {});
    file = undefined;
    if (made) clear(exports!, token);
    throw error;
  } finally {
    for (const fd of [dir, exports, root]) if (fd !== undefined) closeSync(fd);
  }
}

/** Remove the export folder of a path writeExport returned. */
export function removeExport(spool: string, path: string) {
  const token = basename(dirname(path));
  if (!TOKEN.test(token) || dirname(dirname(path)) !== join(resolve(spool), "exports")) return;
  inExports(spool, (exports) => clear(exports, token));
}

/** Remove export folders last changed before `before`. */
export function sweepExports(spool: string, before: number) {
  inExports(spool, (exports) => {
    for (const token of readdirSync(at(exports))) {
      if (!TOKEN.test(token)) continue;
      const entry = lstatSync(at(exports, token), { throwIfNoEntry: false });
      if (entry?.isDirectory() && entry.mtimeMs < before) clear(exports, token);
    }
  });
}
