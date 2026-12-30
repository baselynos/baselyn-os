// What a profile's `sessions` table says, kept in memory and caught up a few rows at a time.
// A Hermes session row carries the whole system prompt and more, so reading every row to learn what changed costs tens
// of milliseconds on a fast disk and half a second on a slow one, and the OS has one thread: nothing else is answered
// meanwhile. The Crew list's marks asked that every time a message was saved (2026-12-26). So: read whole once, in
// slices, and after that only the rows that can have changed.
//   catch up   on every ask: the sessions added since, and the ones active last (Hermes' own index), exactly.
//   sweep      every row again, in slices, behind the answers, at most every SWEEP_MS while the file changes: what
//              changes without the chat becoming active (an old chat hidden, ended or rewound).
// A small table (a new OS, a test's) is read whole on every ask: that's as quick, and always exact.
// On a serving OS all of this happens on a thread of its own (server/hermes-worker.ts), and the OS answers from its copy
// (server/hermes-mirror.ts): a busy database, or a first reading of a big one, holds nobody up. A script, or a test in
// its own process, reads here directly. Everybody asks tableOf().
// Read-only, like every reader of Hermes' files here.
import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as breathe } from "node:timers/promises";
import { HIDDEN_SOURCES as own } from "./hermes-chains.ts"; // (they come and go all day, and no chat's chain is made of them)

export type Sess = {
  id: string; source: string; title: string | null; display_name: string | null; parent_session_id: string | null; end_reason: string | null;
  started_at: number | null; last_activity_at: number | null; ended_at: number | null; message_count: number | null; rewind_count: number | null;
  hidden: number | null; archived: number | null; dl: number; title_source: string | null; last_activity_description: string | null;
};
export type Row = Sess & { at: number };
/** `version` moves when a row the chats' chains are made of changes (never for an agent's own runs: `own`). `epoch`: which
 *  database this is a reading of; it moves when another is put in the file's place, and nothing read before then holds. */
export type Table = { rows: Map<string, Sess>; version: number; epoch: number };
/** What changed in a table since it was last asked: the thread that reads for the OS sends only that (hermes-worker.ts). */
export type Log = { rows: Set<string>; gone: Set<string> };
type Kept = Table & { log?: Log; same: string; last: number; id: string; columns: string; recent: string; swept: { at: number; stamp: string }; sweeping: Promise<void> | null };

const SMALL = 2000, RECENT = 200, SLICE = 100, SWEEP_MS = 30_000;
const kept = new Map<string, Kept>();
let epochs = 0;

/** Which database this is, whatever its newest ids say: the file itself, Hermes' own number for it, and its first session
 *  and message (a backup put back into the same file keeps the file, not those). A restored one can end on the very
 *  message id the last one did. */
function identity(file: string, db: DatabaseSync) {
  let ino = "";
  try { const s = statSync(file, { bigint: true }); ino = `${s.dev}:${s.ino}`; } catch {}
  const first = (sql: string) => { try { return JSON.stringify(db.prepare(sql).get() ?? null); } catch (e) { if (busy(e)) throw e; return ""; } };
  return [ino, first("select value from state_meta where key = 'db_file_generation'"), first("select rowid as n, id, started_at from sessions order by rowid limit 1"),
    first("select id, session_id, role, timestamp from messages order by id limit 1")].join("|");
}
/** SQLite saying the database is in use or can't be got at just now, as against one with another shape. */
export const busy = (e: unknown) => [5, 6, 10, 14, 15, 261, 262, 266, 517].includes((e as { errcode?: number })?.errcode ?? 0) || /locked|busy/i.test(String((e as Error)?.message));
const stampOf = (file: string) => [file, `${file}-wal`].map((f) => { try { const s = statSync(f, { bigint: true }); return `${s.ino}:${s.size}:${s.mtimeNs}`; } catch { return "-"; } }).join("|");
const fresh = (file: string, db: DatabaseSync): Kept => {
  const have = new Set((db.prepare("select name from pragma_table_info('sessions')").all() as { name: string }[]).map((r) => r.name));
  const pick = (c: string) => (have.has(c) ? c : `null as ${c}`);
  const id = have.has("id") ? "id" : "cast(rowid as text)";
  const columns = `rowid as at, ${id} as id, source, ${["title", "display_name", "parent_session_id", "end_reason", "started_at", "last_activity_at", "ended_at",
    "message_count", "rewind_count", "hidden", "archived", "title_source", "last_activity_description"].map(pick).join(", ")}, ${have.has("model_config") ? "instr(coalesce(model_config, ''), '_delegate_from') > 0" : "0"} as dl`;
  // the newest activity by Hermes' index; without that index (an older Hermes) the newest rows, and the sweep does the rest
  const active = `select ${columns} from sessions order by coalesce(last_activity_at, started_at) desc, started_at desc limit ${RECENT}`;
  let indexed = false;
  if (have.has("last_activity_at")) try { indexed = !(db.prepare(`explain query plan ${active}`).all() as { detail: string }[]).some((r) => /TEMP B-TREE/.test(r.detail)); } catch {}
  return { rows: new Map(), version: 1, epoch: ++epochs, same: identity(file, db), last: 0, id, columns, recent: indexed ? active : `select ${columns} from sessions order by rowid desc limit ${RECENT}`,
    swept: { at: 0, stamp: "" }, sweeping: null };
};
// what a chain, a mark or a list's membership goes by (a title only as far as it makes a session a group's own chat)
const shape = (s: Sess) => `${s.source}|${s.parent_session_id}|${s.end_reason}|${s.started_at}|${s.rewind_count}|${s.hidden}|${s.dl}|${(s.title ?? "").startsWith("Group: ")}`;
const differs = (a: Row, b: Row) => { for (const f in b) if (a[f as keyof Row] !== b[f as keyof Row]) return true; return false; };
function put(k: Kept, r: Row) {
  const was = k.rows.get(r.id);
  if (k.log && (!was || differs(was as Row, r))) { k.log.rows.add(r.id); k.log.gone.delete(r.id); }
  k.rows.set(r.id, r);
  if (r.at > k.last) k.last = r.at;
  if (!own.has(r.source) && (!was || shape(was) !== shape(r))) k.version++;
}
function dropGone(k: Kept, db: DatabaseSync) {
  const there = new Set((db.prepare(`select ${k.id} as id from sessions`).all() as { id: string }[]).map((r) => r.id)); // (from the id index alone)
  for (const [id, r] of k.rows) if (!there.has(id)) { k.rows.delete(id); k.log?.rows.delete(id); k.log?.gone.add(id); if (!own.has(r.source)) k.version++; }
}
const whole = (k: Kept, db: DatabaseSync) => {
  for (const r of db.prepare(`select ${k.columns} from sessions`).all() as Row[]) put(k, r);
  dropGone(k, db);
  k.swept = { at: Date.now(), stamp: "" };
};

/** The table as it is now, through the caller's open connection. */
export function sessionTable(file: string, db: DatabaseSync): Table & { log?: Log } {
  let k = kept.get(file);
  const top = (db.prepare("select max(rowid) as n from sessions").get() as { n: number | null }).n ?? 0;
  // another database put in this one's place (a restore), or one whose newest row went backwards: start over
  if (!k || k.same !== identity(file, db) || top < k.last) {
    const next = fresh(file, db);
    next.version = (k?.version ?? 0) + 1;
    whole(next, db); // (kept only once it's whole)
    kept.set(file, k = next);
    return k;
  }
  if (top <= SMALL) { whole(k, db); return k; }
  const parents = new Set<string>();
  const take = (rows: Row[]) => { for (const r of rows) { put(k, r); if (r.parent_session_id && !own.has(r.source)) parents.add(r.parent_session_id); } };
  if (top > k.last) take(db.prepare(`select ${k.columns} from sessions where rowid > ?`).all(k.last) as Row[]);
  take(db.prepare(k.recent).all() as Row[]);
  const one = db.prepare(`select ${k.columns} from sessions where ${k.id} = ?`); // a chat continued: what it was continued from has ended
  for (const id of parents) { const r = one.get(id) as Row | undefined; if (r) put(k, r); }
  if ((db.prepare("select count(*) as n from sessions").get() as { n: number }).n !== k.rows.size) dropGone(k, db);
  if (!k.sweeping && Date.now() - k.swept.at > SWEEP_MS) void sweep(file);
  return k;
}

/** Every row again, a slice at a time with everyone else answered between them. One at a time per file. */
export function sweep(file: string): Promise<void> {
  const had = kept.get(file);
  if (had?.sweeping) return had.sweeping;
  let db: DatabaseSync, k: Kept;
  try { db = new DatabaseSync(file, { readOnly: true }); } catch { return Promise.resolve(); }
  try { k = had ?? fresh(file, db); } catch { db.close(); return Promise.resolve(); }
  const run = async () => {
    try {
      db.exec("pragma busy_timeout = 50");
      const stamp = stampOf(file);
      if (k.swept.stamp !== stamp) {
        const slice = db.prepare(`select ${k.columns} from sessions where rowid > ? order by rowid limit ${SLICE}`);
        for (let from = 0; ;) {
          const rows = slice.all(from) as Row[];
          for (const r of rows) put(k, r);
          if (rows.length < SLICE) break;
          from = rows.at(-1)!.at;
          await breathe();
        }
        k.swept.stamp = stamp;
      }
      // (a first reading is kept only once it's whole: a table half read would look like chats that aren't there)
      if (!had && !kept.has(file)) kept.set(file, k);
    } catch { /* busy or being restored: the next one tries again */ } finally { k.swept.at = Date.now(); db.close(); }
  };
  // let go by what follows it, never from inside: with nothing to read it's over before it's put down here, and a
  // finished one left standing would mean no sweep ever again
  const going: Promise<void> = run().finally(() => { if (k.sweeping === going) k.sweeping = null; });
  return (k.sweeping = going);
}

/** Where a serving OS has its tables from (server/hermes-mirror.ts); null while everything's read here. */
let served: { table(file: string): Table | null; reread(file: string, id: string): void } | null = null;
export const serveFrom = (from: typeof served) => { served = from; };
/** One profile's sessions (its state.db), or null when there's no saying: never read yet, and it can't be just now. On a
 *  serving OS as they were last read, which whoever needs them newest has asked for first (server/hermes-mirror.ts). */
export function tableOf(file: string): Table | null {
  if (served) return served.table(file);
  if (!existsSync(file)) return null;
  let db: DatabaseSync | null = null;
  try { db = new DatabaseSync(file, { readOnly: true }); return sessionTable(file, db); } catch { return null; } finally { db?.close(); }
}

/** A session the OS itself just changed (its name): read again by the next ask, however old the chat. */
export function reread(file: string, id: string) {
  if (served) return served.reread(file, id);
  const k = kept.get(file);
  if (!k) return;
  let db: DatabaseSync | null = null;
  try { db = new DatabaseSync(file, { readOnly: true }); const r = db.prepare(`select ${k.columns} from sessions where ${k.id} = ?`).get(id) as Row | undefined; if (r) put(k, r); }
  catch { k.swept = { at: 0, stamp: "" }; } finally { db?.close(); }
}
