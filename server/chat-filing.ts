// Chat filing: one record per Crew chat, kept by the OS (never in Hermes' files), and the one place read / unread / done
// live for both the Crew list on the web (server/chat-marks.ts) and the phone line (server/app-line/talks.ts):
//   seen          the newest Hermes message id (that profile's state.db) the owner has had on a screen in this chat. Every
//                 answer above it is unread, wherever the turn started (an OS tab, the phone, Discord). Only ever moves up,
//                 and only to what a screen showed (chat-marks.ts read()).
//   unread        an unread mark the owner set ("Mark unread" on either side): at least this many, whatever `seen` says.
//   unreadAt      the profile's newest message id when that mark was set: a screen acknowledging nothing newer keeps it.
//   settled       done: put away. An answer above `doneUpTo` brings it back.
//   pin           pinned to the top of the web's list (the owner's pick; not the phone's "main line" talk).
//   title, group, snoozedUntil, continued   the phone line's own, as before.
// Keyed by the phone line's talk id, `h:<profile>:<root session>` (rooms are `room:<id>`): a chat Hermes continued after
// compressing it is one record, under the session it started as. The file is data/chat-filing.json; the phone line kept
// the same records in data/app-line/talk-filing.json until 2026-12, and that file is taken over once, as it is, when this
// one doesn't exist yet. Two server processes can run for a moment during a deploy (and the phone line and the web write
// the same records): every write holds a lock file beside the data file (`chat-filing.json.lock`, made with O_EXCL) from
// reading the file to renaming the new one in, so neither can write over a change the other made in between. The lock is
// held for a few milliseconds; a writer that can't get it within LOCK_WAIT_MS fails with the same "try again" answer as
// a busy database (503, retry), never waits longer, never drops the change quietly. A lock older than STALE_MS was left
// by a process that died mid-write and is taken over.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA } from "./config.ts";

export type Filing = {
  group?: string | null; title?: string; unread?: number; unreadAt?: number; continued?: string; snoozedUntil?: string | null;
  settled?: boolean; seen?: number; doneUpTo?: number; pin?: boolean;
};
/** Where a change came from: the phone line tells its phones itself; a change from the web is told to them by the line. */
export type Origin = "phone" | "web";
export type Change = { id: string; before: Filing | undefined; after: Filing | undefined };
type Listener = (id: string, before: Filing | undefined, after: Filing | undefined, origin: Origin) => void;
type BatchListener = (changes: Change[], origin: Origin) => void;
type Store = Record<string, Filing>;

const FILE = join(DATA, "chat-filing.json"), OLD = join(DATA, "app-line", "talk-filing.json"), LOCK = `${FILE}.lock`;
const LOCK_WAIT_MS = 250, LOCK_STEP_MS = 5, STALE_MS = 5000;
// Reserved key: each profile's newest Hermes message id when the OS first looked (answers up to it count as read, so the
// chats that were there before this shipped don't all light up). Not a talk; nothing keyed `h:` or `room:` collides.
const START = "~start";

export const talkId = (profile: string, session: string) => `h:${profile}:${session}`;

let cache: Store | null = null, stamp = ""; // what this process last read or wrote, and the file's mtime and size then
let version = 0; // bumps on every change this process sees (chat-marks.ts keys its memo on it)
const listeners = new Set<Listener>(), batches = new Set<BatchListener>();

// ids come from URLs and from Hermes' database: records live in prototype-free objects, so "__proto__" is just a key
const bare = (o: object | null | undefined): Store => Object.assign(Object.create(null) as Store, o ?? {});
const stampOf = (file: string) => { try { const s = statSync(file); return `${s.mtimeMs}:${s.size}`; } catch { return ""; } };
function readFile(file: string): Store | null {
  try { return bare(JSON.parse(readFileSync(file, "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
function load(): Store {
  if (cache) return cache;
  stamp = stampOf(FILE);
  return cache = readFile(FILE) ?? readFile(OLD) ?? bare({});
}
/** The records as they are now on disk: re-read when another process wrote the file since this one last did. */
function fresh(): Store {
  if (cache && stampOf(FILE) !== stamp) { cache = null; version++; }
  return load();
}
function save(next: Store, token: string) {
  const tmp = `${FILE}.${randomUUID()}`;
  try {
    writeFileSync(tmp, JSON.stringify(next) + "\n", { mode: 0o600, flag: "wx", flush: true });
    if (!holds(token)) busy(); // taken over as stale while this write was under way: nothing is written over theirs
    renameSync(tmp, FILE);
  } finally { rmSync(tmp, { force: true }); }
  cache = next;
  stamp = stampOf(FILE);
  version++;
}

// ── the lock across processes ─────────────────────────────
const busy = (): never => { throw Object.assign(new Error("The chat list couldn't be saved just now. Try again in a moment."), { code: 503, extra: { retry: true } }); };
const nap = new Int32Array(new SharedArrayBuffer(4));
const holds = (token: string) => { try { return readFileSync(LOCK, "utf8") === token; } catch { return false; } };
function takeStale() {
  let age: number;
  try { age = Date.now() - statSync(LOCK).mtimeMs; } catch { return true; } // gone already: try again at once
  if (age < STALE_MS) return false;
  // moved aside under a name of its own, so two processes taking it over can't both delete a fresh one
  const aside = `${LOCK}.${randomUUID()}`;
  try { renameSync(LOCK, aside); } catch { return true; }
  rmSync(aside, { force: true });
  return true;
}
/** Run `fn` holding the lock, with the records read again from disk first. */
function locked<T>(fn: (prior: Store, token: string) => T): T {
  mkdirSync(dirname(FILE), { recursive: true, mode: 0o700 });
  const token = `${process.pid}:${randomUUID()}`, until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { writeFileSync(LOCK, token, { mode: 0o600, flag: "wx" }); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    if (takeStale()) continue;
    if (Date.now() >= until) busy();
    Atomics.wait(nap, 0, 0, LOCK_STEP_MS);
  }
  try {
    cache = null; // the file's stamp can miss a write in the same millisecond: inside the lock it's always read again
    version++;
    return fn(load(), token);
  } finally { if (holds(token)) rmSync(LOCK, { force: true }); }
}

/** Every chat's record (rooms and talks alike). Don't change what comes back: use update(). */
export const all = (): Readonly<Record<string, Filing>> => fresh();
export const get = (id: string): Filing | undefined => (id === START ? undefined : fresh()[id]);
/** A number that changes whenever any record does (here or, once noticed, in another process). */
export const stampNow = () => { fresh(); return version; };

const PHONE_SEES: (keyof Filing)[] = ["unread", "settled", "snoozedUntil", "title", "group", "seen", "doneUpTo"];
/** Whether the phone line could show a difference between two records (pins are the web's alone). */
export const phoneVisible = (a: Filing | undefined, b: Filing | undefined) => PHONE_SEES.some((k) => (a?.[k] ?? null) !== (b?.[k] ?? null));

function merged(before: Filing | undefined, change: Filing): Filing {
  const after = { ...before, ...change };
  for (const k of Object.keys(after) as (keyof Filing)[]) if (after[k] === undefined) delete after[k];
  return after;
}
function tellAll(changes: Change[], origin: Origin) {
  for (const c of changes) for (const fn of listeners) { try { fn(c.id, c.before, c.after, origin); } catch {} }
  if (changes.length) for (const fn of batches) { try { fn(changes, origin); } catch {} }
}

/** Merge a change into a chat's record (a key set to undefined is dropped). Returns whether anything changed. */
export function update(id: string, change: Filing, origin: Origin): boolean {
  return updateMany([[id, change]], origin).length > 0;
}

/** Several chats' changes in one write, heard as one batch. Returns the ids that changed. With `still`, the write is
 *  made only if it says yes to the records as they are under the lock (read again from disk, so another process's
 *  write since is seen): when it says no, nothing is written and null comes back. */
export function updateMany(changes: [string, Filing][], origin: Origin): string[];
export function updateMany(changes: [string, Filing][], origin: Origin, still: (get: (id: string) => Filing | undefined) => boolean): string[] | null;
export function updateMany(changes: [string, Filing][], origin: Origin, still?: (get: (id: string) => Filing | undefined) => boolean): string[] | null {
  if (changes.some(([id]) => id === START)) throw new Error("not a chat");
  const done = locked((prior, token) => {
    if (still && !still((id) => (id === START ? undefined : prior[id]))) return null;
    const next = bare(prior), done: Change[] = [];
    for (const [id, change] of changes) {
      const before = next[id], after = merged(before, change);
      if (JSON.stringify(before ?? {}) === JSON.stringify(after)) continue;
      next[id] = after;
      done.push({ id, before, after });
    }
    if (done.length) save(next, token);
    return done;
  });
  if (!done) return null;
  if (!done.length) return [];
  tellAll(done, origin);
  return done.map((c) => c.id);
}

/** Hear every change, one call per chat (server/chat-marks.ts tells the Crew list). */
export function onChange(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn); }; }
/** Hear every write once, with all the chats it changed (the phone line tells its phones about the web's in one go). */
export function onBatch(fn: BatchListener) { batches.add(fn); return () => { batches.delete(fn); }; }

const startsIn = (store: Store): Record<string, number> => bare(store[START] as Record<string, number>) as unknown as Record<string, number>;
const starts = () => startsIn(fresh());
/** A profile's starting point, if it has one. */
export const startOf = (profile: string): number | undefined => { const s = starts()[profile]; return typeof s === "number" ? s : undefined; };
/** A profile's starting point: answers at or below it count as read until the owner marks otherwise. Set on first ask. */
export function start(profile: string, current: () => number): number {
  const s = startOf(profile);
  if (s !== undefined) return s;
  const id = current();
  return locked((prior, token) => {
    const had = startsIn(prior)[profile];
    if (typeof had === "number") return had; // another process set it first: theirs stands
    save(bare({ ...prior, [START]: { ...startsIn(prior), [profile]: id } as Filing }), token);
    return id;
  });
}

/** A profile whose database went back (restored from a backup: its newest id is below what was stored). Start it over
 *  at `top`, all read: its starting point and every mark above `top` come down to it, in one write. */
export function rebase(profile: string, top: number): string[] {
  const head = `h:${profile}:`;
  const done = locked((prior, token) => {
    const next = bare(prior), done: Change[] = [];
    next[START] = { ...startsIn(prior), [profile]: top } as Filing;
    for (const [id, row] of Object.entries(prior)) {
      if (!id.startsWith(head)) continue;
      const fix: Filing = {};
      if ((row.seen ?? -1) > top) fix.seen = top;
      if ((row.doneUpTo ?? -1) > top) fix.doneUpTo = top;
      if ((row.unreadAt ?? -1) > top) fix.unreadAt = top;
      if (!Object.keys(fix).length) continue;
      next[id] = merged(row, fix);
      done.push({ id, before: row, after: next[id] });
    }
    save(next, token);
    return done;
  });
  tellAll(done, "web");
  return done.map((c) => c.id);
}

/** For tests: forget what was read from disk. */
export function _reset() { cache = null; stamp = ""; }
export const _paths = () => ({ file: FILE, old: OLD, lock: LOCK, exists: existsSync(FILE) });
