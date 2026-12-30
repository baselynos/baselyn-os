// Reading the shared folders (the projects' roots and the Library, which on most setups are on a NAS) without the OS ever
// waiting on them. Node reads files on a few threads (server/start.ts asks for POOL of them), shared by everything the OS
// does: a share that stops answering keeps each thread that asked it until it answers again, and a few asks would stop
// every other file, picture and password check with it. So what goes to a share goes through here, whoever asks:
//   · each shared folder has a line of its own, with EACH reads of it out at once: one that's stuck never keeps another
//     folder from being read, and one thread is never given to a share at all;
//   · an ask that has no answer in time (LIMIT_MS from when it was asked, its wait in line included) is an error for its
//     asker (ShareAway), but keeps its place until it really is back, because its thread is still held;
//   · while one of a folder's reads is overdue, that folder is asked nothing more: its askers are told at once.
// `hung(path)` is for the code that still reads a share on the OS's one thread (the owner's own saves and moves): it asks
// first, and says the share can't be reached instead of stopping the OS with it.
// The functions below stand in for node:fs/promises' own. A path that isn't on a share goes straight through.
import * as fsp from "node:fs/promises";
import { close as closeFd, constants, open as openFd, read as readFd } from "node:fs";
import { dirname, sep } from "node:path";
import { config } from "./config.ts";
import { oneRun } from "./one-run.ts";

/** Node's file threads, as this process has them. */
const POOL = Number(process.env.UV_THREADPOOL_SIZE) || 4;
/** How many reads of one shared folder may be out at once: three with the eight threads a serving OS has. */
export const EACH = Math.max(2, (POOL - 1) >> 1), LIMIT_MS = 5000, LOOK_MS = 1000;
/** Words for a person: what the pages show as they are. */
export const AWAY = "The shared folder isn't answering right now. The NAS may be off or busy. Try again in a moment.";
/** The share didn't answer (in time, or at all). Never the same as a file that isn't there. */
export class ShareAway extends Error {
  code = 503;
  constructor(cause?: unknown) { super(AWAY, { cause }); }
}
// the share itself failing, as against an answer about one file (it isn't there, it may not be read)
const DOWN = new Set(["EIO", "ETIMEDOUT", "ESTALE", "EHOSTDOWN", "EHOSTUNREACH", "ENOTCONN", "ENETDOWN", "ENETUNREACH", "ECONNRESET", "ECONNABORTED", "ENODEV", "ENXIO", "EREMOTEIO"]);
/** For `.catch`: an answer about the file is `value`; a share that didn't answer stays an error. */
export const unlessAway = <T>(value: T) => (e: unknown): T => { if (e instanceof ShareAway) throw e; return value; };

// ── which paths ──
const within = (path: string, root: string) => path === root || path.startsWith(root + sep);
const reals = new Map<string, string>(); // where a shared folder really is, when its path is a link or goes through one → that folder
const roots = () => [...config.projects.roots.map((r) => r.path), config.library.root, config.nas.root, config.nas.share].filter(Boolean);
/** The shared folder this is in (the nearest one), or beside a folder above one (looked at on the way up from it). */
function rootOf(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  let near: string | undefined, long = 0;
  for (const root of roots()) if (root.length > long && within(path, root)) { near = root; long = root.length; }
  for (const [real, root] of reals) if (real.length > long && within(path, real)) { near = root; long = real.length; }
  if (near) return near;
  const above = dirname(path);
  return above === sep || above === "." ? undefined : [...roots(), ...reals.keys()].find((root) => within(root, above));
}
export const shared = (path: unknown): path is string => rootOf(path) !== undefined;

// ── the lines ──
type Ask = { go(): void; no(e: Error): void };
type Line = { out: number; late: Set<{ since: number }>; asks: Ask[] };
const lines = new Map<string, Line>(); // by shared folder; the one served last is at the end
let out = 0;
const LOST_MS = 10 * 60_000; // (one that never comes back, after a forced unmount say, doesn't speak for the share for ever)
const stuck = (l: Line) => l.late.size >= EACH || [...l.late].some((x) => Date.now() - x.since < LOST_MS);
/** This shared folder isn't answering: something asked of it is overdue. Without a path: any of them. */
export function hung(path?: string) {
  if (path === undefined) return [...lines.values()].some(stuck);
  const root = rootOf(path), l = root === undefined ? undefined : lines.get(root);
  return root !== undefined && (full() || (!!l && stuck(l))); // (or every place is held by the others: nobody can say)
}
const full = () => [...lines.values()].reduce((n, l) => n + l.late.size, 0) >= POOL - 1;
function next() {
  for (let went = true; went;) {
    went = false;
    for (const [root, l] of [...lines]) {
      if (stuck(l)) { for (const ask of l.asks.splice(0)) ask.no(new ShareAway()); continue; }
      if (!l.asks.length || l.out >= EACH || out >= POOL - 1) continue;
      lines.delete(root); lines.set(root, l); // (a turn each)
      l.asks.shift()!.go();
      went = true;
    }
  }
}
/** One read of a share, in its turn. `at`: the path asked about. `ms`: how long until its asker is told no, from now.
 *  `tidy`: what to do with an answer that came after that (close what was opened). */
export function onShare<T>(run: () => Promise<T>, { at = "", ms = LIMIT_MS, tidy }: { at?: string; ms?: number; tidy?: (value: T) => void } = {}): Promise<T> {
  const root = rootOf(at) ?? at, l = lines.get(root) ?? { out: 0, late: new Set(), asks: [] };
  lines.set(root, l);
  if (stuck(l)) return Promise.reject(new ShareAway());
  if (l.late.size) ms = Math.min(ms, LOOK_MS);
  return new Promise<T>((yes, no) => {
    let told = false;
    const ask: Ask = {
      no: (e) => { told = true; clearTimeout(timer); no(e); },
      go() {
        l.out++; out++;
        const mine = { since: 0 };
        let back = false;
        // (setImmediate: an answer that came while the OS itself was busy is taken in before it's called late)
        const overdue = setTimeout(() => setImmediate(() => { if (back) return; mine.since = Date.now(); l.late.add(mine); if (!told) ask.no(new ShareAway()); next(); }), ms);
        const ended = () => { back = true; clearTimeout(overdue); l.out--; out--; l.late.delete(mine); };
        let work: Promise<T>;
        try { work = run(); } catch (e) { work = Promise.reject(e); }
        work.then((value) => { ended(); if (told) tidy?.(value); else { clearTimeout(timer); yes(value); } next(); },
          (e) => { ended(); if (!told) ask.no(DOWN.has(e?.code) ? new ShareAway(e) : e); next(); });
      },
    };
    const timer = setTimeout(() => setImmediate(() => {
      if (told) return;
      const i = l.asks.indexOf(ask);
      if (i >= 0) l.asks.splice(i, 1);
      ask.no(new ShareAway());
    }), ms);
    l.asks.push(ask);
    next();
  });
}
const via = <T>(path: unknown, run: () => Promise<T>, opts?: Parameters<typeof onShare<T>>[1]) => (shared(path) ? onShare(run, { ...opts, at: path }) : run());

// ── node:fs/promises, in turn ──
export const stat = ((p: any, o?: any) => via(p, () => fsp.stat(p, o))) as typeof fsp.stat;
export const lstat = ((p: any, o?: any) => via(p, () => fsp.lstat(p, o))) as typeof fsp.lstat;
export const readdir = ((p: any, o?: any) => via(p, () => fsp.readdir(p, o))) as typeof fsp.readdir;
export const mkdir = ((p: any, o?: any) => via(p, () => fsp.mkdir(p, o))) as typeof fsp.mkdir;
// (a whole file: longer, it may be a big picture on a slow line)
export const readFile = ((p: any, o?: any) => via(p, () => fsp.readFile(p, o), { ms: LIMIT_MS * 4 })) as typeof fsp.readFile;
export const realpath = (async (p: any, o?: any) => {
  const root = rootOf(p);
  if (root === undefined) return fsp.realpath(p, o);
  const real = await onShare(() => fsp.realpath(p, o), { at: p }) as unknown as string;
  if (typeof real === "string" && !shared(real) && reals.size < 200) reals.set(real, root);
  return real;
}) as typeof fsp.realpath;
export const access = ((p: any, m?: any) => via(p, () => fsp.access(p, m))) as typeof fsp.access;
/** Is it there? (A share that doesn't answer is an error, never "no".) */
export const there = (path: string) => stat(path).then(() => true, unlessAway(false));

/** One short look at every shared folder: each one's facts, or null when it isn't there or doesn't say in LOOK_MS. For a
 *  request, before its handler: `hung` then says of each how it is now (some still read a share on the OS's one thread).
 *  Shared by everyone asking at once. */
export const look = oneRun(async () => new Map(await Promise.all([...new Set(roots())].map(async (r) =>
  [r, await onShare(() => fsp.stat(r), { at: r, ms: LOOK_MS }).catch(() => null)] as const))));

type Dir = Pick<Awaited<ReturnType<typeof fsp.opendir>>, "read" | "close">;
/** opendir's read() and close(), each in its turn. */
export async function opendir(p: string): Promise<Dir> {
  if (!shared(p)) return fsp.opendir(p);
  const dir = await onShare(() => fsp.opendir(p), { at: p, tidy: (d) => { void d.close().catch(() => {}); } });
  return { read: () => onShare(() => dir.read(), { at: p }), close: () => shut(p, () => dir.close()) } as Dir;
}
// nobody waits for a close the share is holding up
const shut = async (at: string, close: () => Promise<void>) => { const done = close(); if (hung(at)) done.catch(() => {}); else await done; };

/** open(), and what's read through what it opened. `at`: what `p` really is, when it goes by an open folder's number
 *  (openNoFollow): a name like that says nothing of the share it's on. */
export async function open(p: string, flags?: string | number, mode?: number, at = p): Promise<fsp.FileHandle> {
  if (!shared(at)) return fsp.open(p, flags, mode);
  const handle = await onShare(() => fsp.open(p, flags, mode), { at, tidy: (h) => { void h.close().catch(() => {}); } });
  for (const name of ["read", "stat", "readFile"] as const) {
    const real = (handle[name] as (...a: any[]) => Promise<any>).bind(handle);
    (handle as any)[name] = (...a: any[]) => onShare(() => real(...a), { at, ...(name === "readFile" && { ms: LIMIT_MS * 4 }) });
  }
  const close = handle.close.bind(handle);
  handle.close = () => shut(at, close);
  return handle;
}

const O_PATH = 0o10000000, READ = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
/** Opens the file at a path that is already its real one, one folder at a time, following no link on the way (as
 *  files.ts openCanonical does on the OS's one thread). A link anywhere in it makes the open fail. */
export async function openNoFollow(at: string): Promise<fsp.FileHandle> {
  // macOS: O_NOFOLLOW_ANY refuses a link anywhere in the path, the last part included. It replaces O_NOFOLLOW rather
  // than joining it: macOS 27 turns the two together down (EINVAL) for every file, as files.ts found.
  if (process.platform === "darwin") return open(at, (READ & ~constants.O_NOFOLLOW) | 0x20000000); // O_NOFOLLOW_ANY
  if (process.platform !== "linux" || !at.startsWith("/")) throw new Error("Safe file reads need Linux or macOS.");
  const parts = at.slice(1).split("/"), leaf = parts.pop()!, into = O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let dir = await open("/", into), here = "";
  try {
    for (const part of parts) {
      here += `/${part}`;
      const next = await open(`/proc/self/fd/${dir.fd}/${part}`, into, undefined, here);
      await dir.close();
      dir = next;
    }
    return await open(`/proc/self/fd/${dir.fd}/${leaf || "."}`, READ, undefined, at);
  } finally { await dir.close(); }
}

/** For createReadStream's `fs`: a file on a share that's being sent to someone, each piece in its turn. Undefined for
 *  any other file. */
export function streamOf(path: string) {
  if (!shared(path)) return undefined;
  let last: Promise<unknown> = Promise.resolve();
  return {
    open: openFd,
    read(fd: number, buf: Buffer, at: number, length: number, from: number | null, done: (e: Error | null, n?: number, b?: Buffer) => void) {
      const run = () => { const piece = new Promise<number>((yes, no) => readFd(fd, buf, at, length, from, (e, n) => (e ? no(e) : yes(n)))); last = piece.catch(() => {}); return piece; };
      onShare(run, { at: path }).then((n) => done(null, n, buf), (e) => done(e));
    },
    // never while a read of it is still out: the number could be another file's by then
    close(fd: number, done: (e?: Error | null) => void) { void last.then(() => closeFd(fd, () => {})); done(null); },
  };
}
