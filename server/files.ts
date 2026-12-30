// Files: an explorer over the configured code workspaces (read-only), plus the owner's NAS share, which is
// writable within the NAS filing contract (the share's own AGENTS.md):
//   • never write to the share root or directly into a category root ("20 - Business/x.md" → no; one level deeper → yes)
//   • never touch the top-level folders in nas.protected
//   • never edit the agents' hourly Skills/ and Memory/ mirrors
//   • uploads and new files never overwrite: a clash gets a " 2", " 3"… suffix
// Saving an existing text file you opened (a note you're editing) replaces it; nothing is ever deleted here.
// A project folder (server/projects.ts) is a workspace too, addressed "p:<id>" rather than by number: the Files view
// opens it while the OS is scoped to that project. Writable anywhere inside it except project.json (the OS keeps that).
import {
  closeSync, constants, createReadStream, createWriteStream, existsSync, fstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, readlinkSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, type BigIntStats, type ReadStream,
} from "node:fs";
import { readlink } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { CONFIG_PATH, config, DATA, ENV_FILE, UNIT } from "./config.ts";
import { extraBlockedPaths, fileIdentity } from "./blocked.ts";
import { STORE_PATHS as CONNECTOR_STORE, storeIdentities as connectorIdentities } from "./connectors.ts";
import * as projects from "./projects.ts";
import { hung, openNoFollow, readdir, realpath as realpathAside, ShareAway, streamOf, unlessAway } from "./share-fs.ts";
import * as features from "./features.ts";
import { root as schoolRoot } from "./school-settings.ts";

const SKIP = new Set(["node_modules", ".git", ".next", "dist", ".DS_Store", ".turbo", ".cache", "__pycache__", ".venv"]);
const TEXT_MAX = 512 * 1024;
const EDIT_MAX = 2 * 1024 * 1024;
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif"]);
const EDITABLE = new Set([".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".csv"]);

// The owner's NAS share (config nas.root), offered as a writable workspace when it's mounted and not already one of the
// workspaces; its top-level folders in nas.protected can't be written from here (the owner's: the NAS filing rules' own).
const NAS_ROOT = config.nas.root;
const PROTECTED = config.nas.protected;

type WS = { name: string; path: string; writable?: boolean; project?: string; school?: boolean };
export type WsId = number | `p:${string}`;
/** A workspace id from a query string or body: a number, or "p:<project id>". */
export const wsOf = (v: unknown): WsId => (typeof v === "string" && v.startsWith("p:") ? (v as WsId) : Number(v));
function all(): WS[] {
  const list: WS[] = config.workspaces.map((w) => ({ name: w.name, path: w.path }));
  // (a share that isn't answering keeps its place in the list, and nothing asks it here: server/share-fs.ts)
  if (NAS_ROOT && (hung(NAS_ROOT) || existsSync(NAS_ROOT)) && !list.some((w) => w.path === NAS_ROOT)) list.push({ name: config.nas.name || `NAS · ${config.instance.owner}`, path: NAS_ROOT, writable: true });
  // the School folder (server/school.ts), while School is on and the folder is there: last, so the others keep their numbers
  const school = features.on("school") ? schoolRoot() : null;
  if (school?.online && !list.some((w) => w.path === school.abs)) list.push({ name: "School", path: school.abs, writable: true, school: true });
  return list;
}

const realpath = realpathSync.native;
const realOrSelf = (path: string) => { try { return realpath(path); } catch { return path; } };
const within = (path: string, base: string) => path === base || path.startsWith(base.endsWith(sep) ? base : base + sep);
const settings = join(homedir(), ".config", "bruce-works-os");
const unitDirs = [
  join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user"),
  join(homedir(), ".config", "systemd", "user"),
  join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "systemd", "user"),
  "/etc/systemd/user", "/etc/systemd/system", "/usr/local/lib/systemd/user", "/usr/local/lib/systemd/system",
  "/usr/lib/systemd/user", "/usr/lib/systemd/system", "/lib/systemd/user", "/lib/systemd/system",
];
if (process.env.XDG_RUNTIME_DIR) unitDirs.push(join(process.env.XDG_RUNTIME_DIR, "systemd", "user"));
const units = [...new Set([UNIT, "bwos", "bruce-works-os"].map((name) => name.endsWith(".service") ? name : name + ".service"))]
  .flatMap((name) => unitDirs.map((dir) => join(dir, name)));
// (Connect an AI's store holds the connected AIs' keys: the file, and the folder its temp files are made in)
const [connectorFile, connectorTmp] = CONNECTOR_STORE;
const privateDirs = [settings, connectorTmp, ...units.map((unit) => unit + ".d")];
// The data folder's key stores: project access keys and share secrets (server/project-collab.ts), and the keys this OS
// holds for projects other OSes share with it (server/connected-projects.ts); and the tasks given to the owner's agents
// with the words each was handed, which are the owner's alone (server/project-give.ts)
const STORES = ["project-collab.json", "connected-projects.json", "project-gives.json"];
const privateFiles = [
  CONFIG_PATH, join(dirname(CONFIG_PATH), "env"), ENV_FILE, ...STORES.map((name) => join(DATA, name)), connectorFile, config.desktopLine.keysFile,
  ...units.flatMap((unit) => [unit, unit + ".new"]),
].filter((path): path is string => !!path).map((path) => resolve(path));

const privateError = () => Object.assign(new Error("This file is private to the OS service."), { code: 403 });
const privateNames = new Set(privateFiles.flatMap((path) => [path, realOrSelf(path)]));
const privateDirNames = [...new Set(privateDirs.flatMap((dir) => [dir, realOrSelf(dir)]))];
const dataDirs = [...new Set([resolve(DATA), realOrSelf(resolve(DATA))])];
/** One of the key stores in the OS's data folder, or one of the temp files a save writes beside it and renames into
 *  place ("connected-projects.json.<hex>.tmp"): they hold project keys and remote OS keys. */
const isStoreFile = (path: string) =>
  dataDirs.includes(dirname(path)) && STORES.some((name) => basename(path) === name || (basename(path).startsWith(name + ".") && basename(path).endsWith(".tmp")));

/** A copy of an env file kept when it changed ("env.bak-…", sign-in.sh's and server/env-file.ts's), a save's temp file
 *  (".env.tmp-bwos-…", or the Python rewriters' ".env.<random>") or its lock (".env.lock"), beside it: each holds the
 *  same keys or names the file. Both env files by the one path config.ts gives (ENV_FILE), as written and as they really
 *  are. */
const envFiles = [...new Set([join(dirname(CONFIG_PATH), "env"), ENV_FILE].flatMap((path) => [resolve(path), realOrSelf(resolve(path))]))];
const envDirs = [...new Set(envFiles.map((path) => dirname(path)))];
const isEnvCopy = (path: string) => envDirs.includes(dirname(path)) && envFiles.some((env) => basename(path).startsWith(basename(env) + ".bak-") || basename(path).startsWith(`.${basename(env)}.`));

// Check both the requested and the real path. Hidden-name filtering only affects listings.
export function assertWorkspacePathPublic(path: string) {
  if (privateNames.has(path) || privateDirNames.some((dir) => within(path, dir)) || isStoreFile(path) || isEnvCopy(path)) throw privateError();
  for (const dir of extraBlockedPaths()) if (within(path, dir)) throw privateError(); // (each as given and as it really is)
}

const identity = fileIdentity;
function* privateIdentities(): Generator<string> {
  function* inDir(dir: string): Generator<string> {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) yield* inDir(path);
      else yield* fileIdentity(path);
    }
  }
  function* fileIdentity(path: string) {
    let st;
    try { st = statSync(path, { bigint: true }); } catch { return; }
    if (st.isFile()) yield identity(st);
  }
  for (const path of privateFiles) yield* fileIdentity(path);
  for (const dir of envDirs) {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch {}
    for (const name of names) if (isEnvCopy(join(dir, name))) yield* fileIdentity(join(dir, name));
  }
  for (const dir of privateDirs) yield* inDir(dir);
  // Connect an AI's store as it was at every save since the OS started: a hard link made to an older copy keeps its keys
  yield* connectorIdentities();
}
// Remember files used at boot as well as current service files, which may be replaced while the OS is running.
const bootPrivateIdentities = new Set(privateIdentities());
// The files in the registered private folders (server/blocked.ts: Channels' folder, the add-ons' own), by what they are.
// A file outside them can only be one of them through a second name for it (a hard link), so they're only walked for a
// file that has more than one name.
function* registeredIdentities(): Generator<string> {
  function* inDir(dir: string, depth: number): Generator<string> {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (depth < 6) yield* inDir(path, depth + 1); continue; }
      try { const st = statSync(path, { bigint: true }); if (st.isFile()) yield identity(st); } catch {}
    }
  }
  for (const path of extraBlockedPaths()) {
    let st;
    try { st = statSync(path, { bigint: true }); } catch { continue; }
    if (st.isFile()) yield identity(st); else if (st.isDirectory()) yield* inDir(path, 0);
  }
}
/** The opened file is not one of the OS's own private files under another name (also used by the phone line's fence). */
export function assertPublicIdentity(st: BigIntStats) {
  const id = identity(st);
  if (bootPrivateIdentities.has(id)) throw privateError();
  for (const blocked of privateIdentities()) if (blocked === id) throw privateError();
  if (st.nlink > 1n) for (const blocked of registeredIdentities()) if (blocked === id) throw privateError();
}

/** Is this one of the OS's own private files, by its path or under another name (a hard link to it)? For the files a
 *  chat links and the agent folders (server/linked.ts, server/media.ts), which can name any path on the machine. */
export function isPrivateFile(path: string, known?: BigIntStats): boolean {
  try { assertWorkspacePathPublic(path); } catch { return true; }
  let st: BigIntStats;
  try { st = known ?? statSync(path, { bigint: true }); } catch { return false; }
  try { assertPublicIdentity(st); return false; } catch { return true; }
}

function pathIn(ws: WS | undefined, rel: string) {
  if (!ws) throw new Error("unknown workspace");
  const abs = resolve(ws.path, rel || ".");
  if (!within(abs, ws.path)) throw new Error("path escapes workspace");
  assertWorkspacePathPublic(abs);
  return { ws, abs };
}
/** For what still reads on the OS's one thread (the owner's own saves, folders, uploads): never while its share isn't answering. */
function workspacePath(wsIndex: WsId, rel: string) {
  const at = pathIn(typeof wsIndex === "string" ? projects.workspace(wsIndex.slice(2)) : all()[wsIndex], rel);
  if (hung(at.abs)) throw new ShareAway();
  return at;
}
const pathAside = async (wsIndex: WsId, rel: string) => pathIn(typeof wsIndex === "string" ? await projects.workspaceAside(wsIndex.slice(2)) : all()[wsIndex], rel);

export function resolveIn(wsIndex: WsId, rel: string) {
  const { ws, abs } = workspacePath(wsIndex, rel);
  let real = abs;
  if (existsSync(abs)) {
    real = realpath(abs);
    if (!within(real, realpath(ws.path))) throw new Error("path escapes workspace");
    assertWorkspacePathPublic(real);
  }
  return { ws, abs, real };
}

/** `resolveIn` without blocking: the same rules, for a request that only reads. */
export async function resolveInAsync(wsIndex: WsId, rel: string) {
  const { ws, abs } = await pathAside(wsIndex, rel);
  const real = await realpathAside(abs).catch(unlessAway(null));
  if (real === null) return { ws, abs, real: abs };
  if (!within(real, await realpathAside(ws.path))) throw new Error("path escapes workspace");
  assertWorkspacePathPublic(real);
  return { ws, abs, real };
}

const procFd = (fd: number) => `/proc/self/fd/${fd}`;
function openCanonical(path: string) {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  // macOS: O_NOFOLLOW_ANY refuses a link anywhere in the path, the last part included. It replaces O_NOFOLLOW rather
  // than joining it: macOS 27 refuses the two together (EINVAL), which broke every file preview on a Mac.
  if (process.platform === "darwin") return openSync(path, (flags & ~constants.O_NOFOLLOW) | 0x20000000); // O_NOFOLLOW_ANY
  if (process.platform !== "linux") throw new Error("Safe file reads require Linux or macOS.");
  const parts = path.slice(1).split("/");
  const leaf = parts.pop()!;
  const dir = openFolderNoFollow(`/${parts.join("/")}`);
  try { return openSync(join(procFd(dir), leaf || "."), flags); } finally { closeSync(dir); }
}

/** A small plain file's text, by a path whose folder is already its real one: opened once with no link anywhere and
 *  without waiting on a pipe, then checked on what was opened (a plain file, one name, at most `max` bytes). Null for
 *  anything else, or when it can't be read. */
export function readSmallFile(path: string, max: number): string | null {
  let fd: number;
  try { fd = openCanonical(path); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || st.size > max) return null;
    const buf = Buffer.alloc(st.size);
    let at = 0;
    while (at < buf.length) { const n = readSync(fd, buf, at, buf.length - at, at); if (n <= 0) break; at += n; }
    return buf.subarray(0, at).toString("utf8");
  } catch { return null; } finally { closeSync(fd); }
}

/** Linux only: a folder by its real absolute path, opened part by part from "/" following no link on the way (a link
 *  anywhere in it makes the open fail), as an O_PATH descriptor. Node has no openat: work relative to it through
 *  `/proc/self/fd/<fd>/<name>`. O_PATH permits traversal through search-only directories. The caller closes it. */
export function openFolderNoFollow(path: string) {
  if (process.platform !== "linux" || !path.startsWith("/")) throw new Error("Safe folder opens need Linux.");
  const dirFlags = 0o10000000 | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let dir = openSync("/", dirFlags);
  try {
    for (const part of path.slice(1).split("/").filter(Boolean)) {
      const next = openSync(join(procFd(dir), part), dirFlags);
      closeSync(dir);
      dir = next;
    }
    const out = dir;
    dir = -1;
    return out;
  } finally { if (dir >= 0) closeSync(dir); }
}

/** Validate the file we actually opened. A preview ticket or a resolved document supplies an already canonical root. */
export function openPublicFile(abs: string, base: string, canonicalBase = false) {
  assertWorkspacePathPublic(abs);
  const root = realpath(base), real = realpath(abs);
  if ((canonicalBase && base !== root) || !within(real, root)) throw new Error("path escapes workspace");
  return openReal(real);
}

/** A file by its real path (no link anywhere in it), opened once and checked on what was opened, not on the path: a
 *  file, still at that path, and not one of the OS's own private files under any name (Connect an AI's store or one of
 *  its temp files as a hard link included). Read it and stream it from the descriptor this returns, never by reopening
 *  the path, so nothing can be swapped in between the check and the read. */
export function openReal(real: string, opts: { oneName?: boolean } = {}) {
  assertWorkspacePathPublic(real);
  const fd = openCanonical(real);
  try {
    const st = fstatSync(fd, { bigint: true });
    checked(st, real, () => readlinkSync(procFd(fd)), opts.oneName);
    return opened(st, real, fd, () => closeSync(fd), (range) => createReadStream("", { ...range, fd, autoClose: true, fs: streamOf(real) }));
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}
/** What must be so of a file that's open, before anything of it is given out. */
function checked(st: BigIntStats, real: string, where: () => string, oneName?: boolean) {
  if (!st.isFile()) throw new Error("That's a folder, not a file.");
  if (process.platform === "linux" && where() !== real) throw new Error("File moved while opening it.");
  // `oneName`: a file with a second name (a hard link) is refused here, before the private folders are walked for it
  if (oneName && st.nlink !== 1n) throw Object.assign(new Error("That file has another name."), { code: "EMLINK" });
  assertPublicIdentity(st);
}
function opened(st: BigIntStats, real: string, fd: number, close: () => void, read: (range?: { start: number; end: number }) => ReadStream) {
  let owned = true;
  return {
    // (exactly the share previews' own fingerprint, server/share-previews.ts fingerprintOf: a finished job is kept only
    // while the file still gives this key)
    fd, real, size: Number(st.size), mtime: st.mtime, cacheKey: `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`,
    close() {
      if (owned) { owned = false; close(); }
    },
    stream(res: ServerResponse, range?: { start: number; end: number }) {
      // whoever asked left while it was being opened: nothing to send, and the file is closed here (a stream to an answer
      // that's gone may never close it, and a file left open that way takes the OS down with it)
      if (res.destroyed) return this.close();
      const input = read(range);
      owned = false; // the stream closes the fd, including on a disconnect
      if (!range) { pipeline(input, res, () => {}); return; }
      // a part that came up short (the file shrank after its length was promised): the connection is cut, so the
      // browser sees a cut-off answer instead of waiting for bytes that will never come. (Not pipeline: it ends the
      // answer itself, and by then it's too late to cut one off.)
      const want = range.end - range.start + 1;
      input.on("error", () => res.destroy());
      res.on("close", () => input.destroy());
      input.on("end", () => (input.bytesRead < want ? res.destroy() : res.end()));
      input.pipe(res, { end: false });
    },
  };
}

/** openPublicFile for a request that only reads: the same rules on the path and on what was opened, holding nobody up
 *  while the share is asked. */
export async function openAside(abs: string, base: string, canonicalBase = false): Promise<OpenedAside> {
  assertWorkspacePathPublic(abs);
  const [root, real] = await Promise.all([realpathAside(base), realpathAside(abs)]);
  if ((canonicalBase && base !== root) || !within(real, root)) throw new Error("path escapes workspace");
  return openRealAside(real);
}
/** openReal, the same way. */
export async function openRealAside(real: string): Promise<OpenedAside> {
  assertWorkspacePathPublic(real);
  const handle = await openNoFollow(real), shut = () => { void handle.close().catch(() => {}); };
  try {
    const st = await handle.stat({ bigint: true }), at = process.platform === "linux" ? await readlink(procFd(handle.fd)) : real;
    checked(st, real, () => at);
    const file = opened(st, real, handle.fd, shut, (range) => createReadStream("", { ...range, fd: handle, autoClose: true }));
    // all of it, at most what it was when it was opened (a file growing meanwhile is cut there)
    const bytes = async () => {
      const buf = Buffer.alloc(file.size);
      let got = 0;
      while (got < buf.length) { const { bytesRead } = await handle.read(buf, got, buf.length - got, got); if (!bytesRead) break; got += bytesRead; }
      return buf.subarray(0, got);
    };
    return { ...file, bytes };
  } catch (e) {
    shut();
    throw e;
  }
}
export type OpenedFile = ReturnType<typeof openPublicFile>;
export type OpenedAside = OpenedFile & { bytes(): Promise<Buffer> };

export async function openWorkspaceFile(wsIndex: WsId, rel: string) {
  const { ws, abs } = await pathAside(wsIndex, rel);
  return { ws, abs, file: await openAside(abs, ws.path) };
}

export function workspaces() {
  return all().map((w, i) => ({ index: i, name: w.name, path: w.path, exists: !hung(w.path) && existsSync(w.path), writable: !!w.writable, ...(w.school ? { school: true } : {}) }));
}

// Why a write at `rel` isn't allowed (null = allowed). `kind` says what's being created there.
function writeBlock(ws: WS, rel: string, kind: "file" | "folder"): string | null {
  if (!ws.writable) return "This workspace is read-only.";
  const parts = rel.split("/").filter(Boolean);
  if (parts.some((p) => p.startsWith(".") || p === "..")) return "Hidden or relative names aren't allowed.";
  if (ws.project) return parts.length === 1 && parts[0] === "project.json" ? "project.json is kept by the OS: edit the project in Projects." : null;
  if (ws.school) return null; // her class folders: notes, folders and uploads anywhere inside (sync itself only ever adds)
  if (PROTECTED.some((p) => parts[0] === p)) return `${parts[0]} is protected by the NAS filing rules.`;
  if (parts[0] === "65 - AI Agents" && ["Skills", "Memory"].includes(parts[2] ?? "")) return "Agents' Skills/ and Memory/ are hourly mirrors; edit them on the VM.";
  if (kind === "folder" && parts.length < 2) return "New top-level categories aren't allowed; make the folder inside one.";
  if (kind === "file" && parts.length < 3) return "Files can't go straight into a category root; pick a folder inside it (e.g. 00 - Inbox/_drop).";
  return null;
}
const assertWritable = (ws: WS, rel: string, kind: "file" | "folder") => { const why = writeBlock(ws, rel, kind); if (why) throw new Error(why); };

export const listedName = (name: string) => !SKIP.has(name) && (!name.startsWith(".") || name === ".claude" || name === ".env.example");

export async function listDir(wsIndex: WsId, rel: string) {
  const { ws, abs } = await resolveInAsync(wsIndex, rel);
  return (await readdir(abs, { withFileTypes: true }))
    .filter((e) => listedName(e.name))
    .map((e) => ({ name: e.name, dir: e.isDirectory(), path: relative(ws.path, join(abs, e.name)).split(sep).join("/") }))
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
}

export async function readFile(wsIndex: WsId, rel: string) {
  const { ws, abs, file } = await openWorkspaceFile(wsIndex, rel);
  try {
    const ext = extname(abs).toLowerCase(), { size, mtime } = file;
    const writable = EDITABLE.has(ext) && size <= EDIT_MAX && !writeBlock(ws, rel, "file");
    if (IMAGE.has(ext)) return { kind: "image" as const, size, abs, writable: false };
    if (size > TEXT_MAX) return { kind: "binary" as const, size, abs, writable: false };
    const buf = await file.bytes();
    if (buf.subarray(0, 8000).includes(0)) return { kind: "binary" as const, size, abs, writable: false };
    return { kind: "text" as const, size, abs, content: buf.toString("utf8"), mtime: mtime.toISOString(), writable };
  } finally { file.close(); }
}

// A free name in `dir`: "Note.md" → "Note 2.md" → "Note 3.md" …
function freeName(dir: string, name: string) {
  let n = name, i = 2;
  while (existsSync(join(dir, n))) n = numberedName(name, i++);
  return n;
}
export function numberedName(name: string, number: number) {
  const ext = extname(name);
  return `${name.slice(0, name.length - ext.length)} ${number}${ext}`;
}

export const cleanName = (name: string) => basename(String(name ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ").trim()).slice(0, 180);

// Create (create=true, never overwrites) or save (replace an existing editable text file).
export function writeText(wsIndex: WsId, rel: string, content: string, create = false) {
  const { ws, abs } = resolveIn(wsIndex, rel);
  const ext = extname(abs).toLowerCase();
  if (!EDITABLE.has(ext)) throw new Error("Only text files (.md, .txt, .json, .yaml, .csv) can be written here.");
  if (Buffer.byteLength(content ?? "", "utf8") > EDIT_MAX) throw new Error("That's over 2 MB; too big to save from the editor.");
  let target = abs;
  if (create) {
    const dir = dirname(abs);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error("That folder doesn't exist.");
    target = join(dir, freeName(dir, cleanName(basename(abs))));
  } else if (!existsSync(abs)) throw new Error("The file no longer exists.");
  const relTarget = relative(ws.path, target).split(sep).join("/");
  assertWritable(ws, relTarget, "file");
  const tmp = join(dirname(target), `.bwos-${randomUUID().slice(0, 8)}.tmp`);
  writeFileSync(tmp, content ?? "");
  renameSync(tmp, target); // atomic replace: readers never see half a file
  return { ws: wsIndex, path: relTarget, size: statSync(target).size };
}

export function makeDir(wsIndex: WsId, rel: string) {
  const { ws, abs } = resolveIn(wsIndex, rel);
  const parent = dirname(abs);
  if (!existsSync(parent)) throw new Error("The parent folder doesn't exist.");
  const target = join(parent, freeName(parent, cleanName(basename(abs))));
  const relTarget = relative(ws.path, target).split(sep).join("/");
  assertWritable(ws, relTarget, "folder");
  mkdirSync(target);
  return { ws: wsIndex, path: relTarget };
}

// Stream an upload into a folder; never overwrites.
export function upload(wsIndex: WsId, folderRel: string, name: string, req: IncomingMessage): Promise<{ ws: WsId; path: string; size: number }> {
  const { ws, abs: folder } = resolveIn(wsIndex, folderRel);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error("That folder doesn't exist.");
  const clean = cleanName(name);
  if (!clean || clean.startsWith(".")) throw new Error("Bad file name.");
  const target = join(folder, freeName(folder, clean));
  const relTarget = relative(ws.path, target).split(sep).join("/");
  assertWritable(ws, relTarget, "file");
  const tmp = join(folder, `.bwos-${randomUUID().slice(0, 8)}.part`);
  return new Promise((done, fail) => {
    const out = createWriteStream(tmp, { flags: "wx" });
    const cleanup = (e: Error) => { try { unlinkSync(tmp); } catch {} fail(e); };
    req.on("error", cleanup);
    out.on("error", cleanup);
    out.on("finish", () => {
      try { renameSync(tmp, target); done({ ws: wsIndex, path: relTarget, size: statSync(target).size }); } catch (e: any) { cleanup(e); }
    });
    req.pipe(out);
  });
}

// ── Office (server/office.ts): documents, spreadsheets, decks and PDFs, under the same containment and filing rules ──
// Where one is, and why it can't be written there (null = it can). A file that doesn't exist yet is checked through the
// nearest folder that does, so neither the path nor a link on the way to it can lead out of the workspace.
export function officePath(wsIndex: WsId, rel: string) {
  const { ws, abs } = resolveIn(wsIndex, rel);
  let probe = abs;
  while (!existsSync(probe) && probe !== ws.path) probe = dirname(probe);
  const real = realpathSync(probe), base = realpathSync(ws.path);
  if (real !== base && !real.startsWith(base + sep)) throw new Error("path escapes workspace");
  return officeFacts(ws, abs);
}
/** What Office and the previews say of a place in a workspace, once it's checked (nothing is read). */
export function officeFacts(ws: WS, abs: string) {
  const clean = relative(ws.path, abs).split(sep).join("/");
  return { abs, base: ws.path, rel: clean, label: ws.project ? ws.name.replace(/^Project · /, "") : ws.name, why: writeBlock(ws, clean, "file"), mkdir: false };
}

// Settings → School picks a folder inside a workspace: on the NAS share the filing rules say where one may go (null = fine).
export function folderRule(wsIndex: WsId, rel: string): string | null {
  const ws: WS = resolveIn(wsIndex, rel).ws;
  return ws.writable && !ws.project && !ws.school ? writeBlock(ws, rel, "folder") : null;
}
