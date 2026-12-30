// The thread that reads Hermes' databases for a serving OS (started and asked by server/hermes-mirror.ts). SQLite in Node
// holds whoever asks until it's done, and some of these can't be hurried: a first reading of thousands of sessions, a
// database someone has locked, a disk that's busy. Here they hold nobody. It keeps what it read (server/hermes-sessions.ts,
// server/hermes-view.ts) and sends the OS only what changed since the last time, a few hundred rows at a time, the next
// lot when the OS says it has taken in the one before.
// Read-only, and it never writes anything of the OS's either: what a reading means for the owner's own records (a
// starting point, a restored database) is for the OS to say.
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parentPort } from "node:worker_threads";
import { busy, reread, sessionTable, type Row } from "./hermes-sessions.ts";
import { chatsOf, shapeOf, tipsOf, topOf, type Read, type Root, type Tip } from "./hermes-view.ts";

/** `base`: the profile's starting point (without one, or with `seen` above the database's newest id, only the sessions are
 *  read: the OS puts its records right and asks again). `rooms`: the sessions rooms made for this agent. */
export type Ask = { n: number; file: string; base?: number; seen: number; rooms: string[]; now: number;
  /** The OS has nothing of this database from this thread: it's told everything. */ whole?: boolean };
/** A few rows, for a request (hermes-mirror.ts rowsOf). */
export type Query = { n: number; file: string; sql: string; args: (string | number)[] };
/** What changed: whole (`all`) when it's the first the OS hears of this database, else only the rows and chats that did. */
export type Chats = { all: boolean; base: number; roots: [string, Root][]; gone: string[]; tips: [string, Tip][] };
export type Told =
  | { n: number; more: { rows?: Row[]; roots?: [string, Root][] } }
  | { n: number; found: Record<string, unknown>[] } | { n: number; none: true } | { n: number; busy: true; why: string }
  | { n: number; done: { all: boolean; version: number; epoch: number; /** null: this Hermes has no messages yet, only sessions */ top: number | null; gone: string[]; chats: Chats | null } };

const WAIT_MS = 250, LOT = 400; // how long a locked database is waited for (the next agent's waits behind it); rows sent at once
type Sent = { epoch: number; read?: Read; chats?: { epoch: number; base: number; roots: Map<string, Root> } };
const files = new Map<string, Sent>();
const port = parentPort!;

let taken: (() => void) | null = null;
const tell = (m: Told) => port.postMessage(m);
const lot = async (n: number, more: { rows?: Row[]; roots?: [string, Root][] }) => { const ok = new Promise<void>((r) => { taken = r; }); tell({ n, more }); await ok; };
const equal = (a: unknown[], b: unknown[]) => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));

function find({ n, file, sql, args }: Query) {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec(`pragma busy_timeout = ${WAIT_MS}`);
    tell({ n, found: db.prepare(sql).all(...args) });
  } catch (e) { tell({ n, busy: true, why: busy(e) ? "in use" : String((e as Error)?.message ?? e) }); } finally { db?.close(); }
}
async function answer(a: Ask) {
  if (a.whole) files.delete(a.file);
  if (!existsSync(a.file)) { files.delete(a.file); return tell({ n: a.n, none: true }); }
  let db: DatabaseSync | null = null, sent = files.get(a.file);
  try {
    db = new DatabaseSync(a.file, { readOnly: true });
    db.exec(`pragma busy_timeout = ${WAIT_MS}`);
    const table = sessionTable(a.file, db), top = db.prepare("select 1 from sqlite_master where name = 'messages'").get() ? topOf(db) : null;
    const all = sent?.epoch !== table.epoch;
    if (!sent || all) files.set(a.file, sent = { epoch: table.epoch });
    // everything below is read before anything is sent: a database that turns out busy half-way has told the OS nothing
    let chats: Chats | null = null, roots: [string, Root][] = [];
    let keep: (() => void) | null = null;
    if (a.base !== undefined && top !== null && top >= a.seen) {
      const sh = shapeOf(db), read = sent.read = chatsOf(sent.read, db, sh, table, top, a.base, new Set(a.rooms));
      const tips = [...tipsOf(db, sh, read.view, a.now)];
      const had = sent.chats?.epoch === table.epoch && sent.chats.base === a.base ? sent.chats.roots : null, now = new Map<string, Root>();
      for (const [id, r] of read.view.roots) {
        const was = had?.get(id);
        if (!was || was.eligible !== r.eligible || !equal(was.parts, r.parts) || !equal(was.answers, r.answers)) roots.push([id, { ...r }]);
        now.set(id, { ...r });
      }
      chats = { all: !had, base: a.base, roots: [], gone: had ? [...had.keys()].filter((id) => !now.has(id)) : [], tips };
      const base = a.base, into = sent;
      keep = () => { into.chats = { epoch: table.epoch, base, roots: now }; };
    }
    const log = table.log, ids = all || !log ? [...table.rows.keys()] : [...log.rows], gone = all || !log ? [] : [...log.gone];
    table.log = { rows: new Set(), gone: new Set() };
    const rows = ids.flatMap((id) => { const r = table.rows.get(id); return r ? [r as Row] : []; }), version = table.version;
    db.close(); db = null; // (nothing more is read: the OS takes these in at its own pace)
    for (let i = 0; i < rows.length; i += LOT) await lot(a.n, { rows: rows.slice(i, i + LOT) });
    for (; roots.length > LOT; roots = roots.slice(LOT)) await lot(a.n, { roots: roots.slice(0, LOT) });
    keep?.();
    if (chats) chats.roots = roots;
    tell({ n: a.n, done: { all, version, epoch: table.epoch, top, gone, chats } });
  } catch (e) {
    if (sent) sent.read = undefined; // (it may have stopped half-way through what it keeps: the chats are read from their start next time)
    tell({ n: a.n, busy: true, why: busy(e) ? "in use" : String((e as Error)?.message ?? e) });
  } finally { db?.close(); }
}

// one at a time, in the order they were asked
let line: Promise<unknown> = Promise.resolve();
port.on("message", (m: Ask | Query | { took: true } | { again: { file: string; id: string } }) => {
  if ("took" in m) { const ok = taken; taken = null; ok?.(); }
  else if ("again" in m) line = line.then(() => reread(m.again.file, m.again.id));
  else if ("sql" in m) line = line.then(() => find(m));
  else line = line.then(() => answer(m));
});
