// A serving OS's copy of what Hermes' databases say, kept by threads of their own (server/hermes-worker.ts). The OS never
// waits on such a database itself: it asks the thread, gives it a moment, and answers from the copy. So a database that's
// locked, slow, or being read for the first time costs a wait at most, nobody else's, and what was last read stands
// meanwhile: never nought, never empty. Nothing read yet is null, for the caller to say so.
//   One ask at a time per database, and one more behind it that everyone who comes meanwhile shares: that one begins after
//   they asked, so it has what was saved before.
//   Two threads at most, ever. The second starts when the first has been at one database for HELD_MS, and takes the
//   others: a database that's stuck holds up nobody else's chats. One that hasn't answered in STUCK_MS is told to end, and
//   counts as one of the two until it really has (a thread the disk is holding can't be ended). With both held that way
//   the copies are what there is, until one of the two comes back.
//   After a thread died the next one starts after a pause that doubles each time (a second at first, a minute at most)
//   until one answers again. What it had read is read again; the copy stands.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { childEnv } from "./child-env.ts";
import { serveFrom, type Row, type Sess, type Table } from "./hermes-sessions.ts";
import type { Ask, Chats, Query, Told } from "./hermes-worker.ts";
import type { Root, Tip, View } from "./hermes-view.ts";

const WAIT_MS = 1000, LOOK_MS = 100, FIRST_WAIT_MS = 4000, HELD_MS = 1000, STUCK_MS = 30_000, PAUSE_MS = 1000, PAUSE_MOST = 60_000, READERS = 2;
/** One database as last read. `chats` is null until they've been read (server/chat-marks.ts asks for them). */
export type Copy = { table: Table; top: number; at: number; /** its database wasn't there at the last look */ gone?: boolean; chats: { view: View; tips: Map<string, Tip> } | null };
const copies = new Map<string, Copy>();

let on = false, pause = PAUSE_MS, again = 0, count = 0;
type Out = { ask: Ask | Query; since: number; rows: Row[]; roots: [string, Root][]; yes(v: any): void; no(e: Error): void; timer?: NodeJS.Timeout };
/** `has`: the databases it told us of last, so it sends only what changed in them. */
type Reader = { worker: Worker; now: Out | null; has: Set<string>; ending: boolean };
const readers: Reader[] = [], line: Out[] = [];
const away = (why: string) => Object.assign(new Error(`The agent's chats couldn't be read just now (${why}).`), { code: 503 });

export const serving = () => on;
/** From here on every database is read by the threads (server/index.ts, before the first request). */
export function serve() {
  on = true;
  serveFrom({ table: (file) => copies.get(file)?.table ?? null, reread: (file, id) => readers.find((r) => r.has.has(file))?.worker.postMessage({ again: { file, id } }) });
  if (!readers.length) open();
}
export const copyOf = (file: string): Copy | null => copies.get(file) ?? null;

function open(): Reader | null {
  if (readers.length >= READERS || Date.now() < again) return null;
  const r: Reader = { worker: new Worker(new URL("./hermes-worker.ts", import.meta.url), { env: childEnv({ bare: true }) }), now: null, has: new Set(), ending: false };
  r.worker.unref();
  r.worker.on("message", (m: Told) => { if (!r.ending) heard(r, m); });
  r.worker.on("error", (e) => end(r, String(e?.message ?? e)));
  r.worker.on("exit", () => { end(r, "it stopped"); readers.splice(readers.indexOf(r), 1); next(); });
  readers.push(r);
  return r;
}
function end(r: Reader, why: string) {
  if (r.ending) return;
  r.ending = true;
  again = Date.now() + pause;
  console.error(`Crew chats: a reader of the agents' databases ended (${why}); another can start in ${Math.round(pause / 1000)} s`);
  pause = Math.min(pause * 2, PAUSE_MOST);
  done(r)?.no(away("it's starting again"));
  void r.worker.terminate().catch(() => {});
  next();
}
function done(r: Reader) {
  const o = r.now;
  r.now = null;
  if (o) clearTimeout(o.timer);
  return o;
}
/** Each ask to a thread that's free. A database stays with the thread that has read it, unless that one's held. */
function next() {
  for (let i = 0; i < line.length;) {
    const o = line[i], file = o.ask.file, home = readers.find((r) => !r.ending && r.has.has(file));
    const held = (r: Reader) => r.ending || (!!r.now && Date.now() - r.now.since >= HELD_MS);
    let r: Reader | null | undefined;
    if (readers.some((x) => x.now?.ask.file === file)) r = null; // (one at a time each)
    else if (home && !held(home)) r = home.now ? null : home;
    else r = readers.find((x) => !x.ending && !x.now) ?? (readers.every(held) ? open() : null);
    if (!r) {
      i++;
      if (!readers.some((x) => !x.ending)) { line.splice(--i, 1); o.no(away("it's starting again")); }
      continue;
    }
    line.splice(i, 1);
    if (!("sql" in o.ask)) { if (home && home !== r) home.has.delete(file); o.ask.whole = !r.has.has(file); }
    const mine = r;
    o.since = Date.now(); mine.now = o;
    // the others get their turn elsewhere once this one's been at it for a while; and it isn't waited for for ever
    o.timer = setTimeout(() => { next(); o.timer = setTimeout(() => end(mine, "it didn't answer"), STUCK_MS - HELD_MS); o.timer.unref(); }, HELD_MS);
    o.timer.unref();
    mine.worker.postMessage(o.ask);
  }
}

function heard(r: Reader, m: Told) {
  const o = r.now;
  if (!o || o.ask.n !== m.n) return;
  if ("more" in m) { // the next lot when this one's in and everyone else has had a turn
    o.rows.push(...m.more.rows ?? []); o.roots.push(...m.more.roots ?? []);
    setImmediate(() => { if (!r.ending) r.worker.postMessage({ took: true }); });
    return;
  }
  const { file } = o.ask;
  done(r);
  if ("busy" in m) o.no(away(m.why));
  else {
    pause = PAUSE_MS;
    if ("found" in m) o.yes(m.found);
    else if ("none" in m) { // gone for a moment (a restore, a disk coming back) or for good: what was last read stands, and it's said to be away
      r.has.delete(file);
      const had = copies.get(file);
      if (had) { had.gone = true; o.no(away("its database isn't there")); } else o.yes(null);
    } else { r.has.add(file); take(o, m.done); o.yes(m.done.top); }
  }
  next();
}
function take(o: Out, d: Extract<Told, { done: unknown }>["done"]) {
  const { file } = o.ask;
  let c = copies.get(file);
  if (!c || d.all) copies.set(file, c = { table: { rows: new Map(), version: 0, epoch: c?.table.epoch ?? 0 }, top: 0, at: 0, chats: null });
  const { rows } = c.table;
  if (d.all) c.table.epoch++; // (another database, or read anew: nothing kept from before holds)
  for (const r of o.rows) rows.set(r.id, r as Sess);
  for (const id of d.gone) rows.delete(id);
  c.table.version = d.version;
  c.top = d.top ?? 0; c.at = Date.now(); c.gone = false;
  if (d.chats) c.chats = chatsFrom(c.chats, d.chats, [...o.roots, ...d.chats.roots], c.top);
}
function chatsFrom(had: Copy["chats"], d: Chats, changed: [string, Root][], top: number): Copy["chats"] {
  const { roots, rootOf } = !d.all && had ? had.view : { roots: new Map<string, Root>(), rootOf: new Map<string, string>() };
  const drop = (id: string) => { for (const p of roots.get(id)?.parts ?? []) if (rootOf.get(p) === id) rootOf.delete(p); roots.delete(id); };
  for (const id of d.gone) drop(id);
  for (const [id] of changed) if (roots.has(id)) for (const p of roots.get(id)!.parts) if (rootOf.get(p) === id) rootOf.delete(p);
  for (const [id, r] of changed) { roots.set(id, r); for (const p of r.parts) rootOf.set(p, id); }
  return { view: { top, base: d.base, roots, rootOf }, tips: new Map(d.tips) };
}

const out = <T>(a: Omit<Ask, "n"> | Omit<Query, "n">, first = false) => new Promise<T>((yes, no) => {
  const o: Out = { ask: { ...a, n: ++count }, since: Date.now(), rows: [], roots: [], yes, no };
  if (first) line.unshift(o); else line.push(o);
  next();
});
const ask = (file: string, a: Omit<Ask, "n" | "file">) => out<number | null>({ ...a, file });
/** How long this database has kept someone waiting by now (0: nobody is). */
const waited = (file: string) => { const o = readers.find((r) => r.now?.ask.file === file)?.now ?? line.find((x) => x.ask.file === file); return o ? Date.now() - o.since : 0; };
/** A few rows of an agent's database for a request, read by a thread of the readers' (on a serving OS): nobody else waits
 *  for it, and whoever asked waits QUERY_MS at most. Throws when it couldn't be read in that time. */
const QUERY_MS = 3000;
export async function rowsOf(file: string, sql: string, args: (string | number)[]): Promise<Record<string, any>[]> {
  if (!on) {
    const db = new DatabaseSync(file, { readOnly: true });
    try { return db.prepare(sql).all(...args) as Record<string, any>[]; } finally { db.close(); }
  }
  if (waited(file) >= QUERY_MS) throw away("it isn't answering");
  let t: NodeJS.Timeout | undefined;
  const found = out<Record<string, any>[]>({ file, sql, args }, true);
  found.catch(() => {}); // (nobody may be waiting any more when it fails)
  try { return await Promise.race([found, new Promise<never>((_, no) => { t = setTimeout(() => no(away("it isn't answering")), QUERY_MS); })]); } finally { clearTimeout(t); }
}

/** One reading of a database: `run` asks as often as it must (it's told the newest message id, or null for no database, or none with messages). */
type Asker = (file: string, a: Omit<Ask, "n" | "file">) => Promise<number | null>;
type Lane = { now: Promise<void>; next: Promise<void> | null };
const lanes = new Map<string, Lane>();
/** A reading of this kind that begins after this moment. Throws when it couldn't be made; what was last read stands. */
export function reading(file: string, kind: string, run: (ask: Asker) => Promise<unknown>): Promise<void> {
  const key = `${kind}\n${file}`, lane = lanes.get(key), go = () => Promise.resolve().then(() => run(ask)).then(() => {});
  if (!lane) {
    const mine: Lane = { now: go(), next: null };
    lanes.set(key, mine);
    const done = () => { if (lanes.get(key) !== mine) return; if (!mine.next) lanes.delete(key); };
    mine.now.then(done, done);
    return mine.now;
  }
  return (lane.next ??= lane.now.catch(() => {}).then(() => {
    const mine: Lane = { now: go(), next: null };
    lanes.set(key, mine);
    const done = () => { if (lanes.get(key) === mine && !mine.next) lanes.delete(key); };
    mine.now.then(done, done);
    return mine.now;
  }));
}
/** Waits a moment for a reading of each (`look`: a shorter one, for a page that would rather come), longer for one there's
 *  nothing to answer from yet, and for none that's overdue already: what was last read of it is the answer. Never throws. */
export async function settle(files: string[], read: (file: string) => Promise<unknown>, look = false) {
  if (!on) return;
  await Promise.all(files.map(async (file) => {
    const none = !copies.has(file) && existsSync(file); // (no database at all: there's nothing to wait for)
    const late = waited(file) > (none ? FIRST_WAIT_MS : WAIT_MS) * 0.9; // (whoever comes as the first one stops waiting)
    const done = read(file).catch(() => {});
    if (late) return;
    let t: NodeJS.Timeout | undefined;
    await Promise.race([done, new Promise((r) => { t = setTimeout(r, none ? FIRST_WAIT_MS : look ? LOOK_MS : WAIT_MS); })]);
    clearTimeout(t);
  }));
}
/** Only the sessions, for what needs no answers counted. */
export const settleSessions = (files: string[]) => settle(files, (file) => reading(file, "sessions", (askFor) => askFor(file, { seen: 0, rooms: [], now: Date.now() })));
/** For a test: the threads end here and now, as a crash would end them. */
export const endReader = () => Promise.all(readers.map((r) => r.worker.terminate()));
