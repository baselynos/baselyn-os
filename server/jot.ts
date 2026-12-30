// Jot — the owner's quick capture: sticky notes, tasks, a daily "don't forget" routine, "remind me"s, and a copy/paste
// stash his two phones share (iPhone ⇄ Android). App-owned: data/jot.sqlite (mode 600: the stash can hold anything).
//   items       one row per jot: kind, text, pinned; a note's spot on the board (x, y, w, h, z, color); a task's done_at
//               (done = archived); a don't-forget's time of day, weekdays and ping switch; a reminder's due time + delivery
//   checks      a don't-forget ticked off on one local date — tomorrow has no row, so the list starts over at 12:00 AM
//               with no nightly job (a server that was down at midnight still shows the right day)
//   pings       "it's not done yet" pings, one row per item per local date: claimed before sending, so at most one a day
//   files       images on an item, stored as data/jot-files/<id>.<ext> — names are generated, never the upload's own
//   share_keys  per-device keys (the iPhone Shortcut) that can only ADD jots; stored hashed, shown once, revocable
//   items.project  optional: the project (server/projects.ts) a jot belongs to; a scoped Jot shows that project's
// Delete is a hard delete, files included — the owner asked for a real way to get rid of things. Reminders and pings are
// claimed in the database before they're sent (server/remind.ts), so each goes out at most once, restarts included.
// Each one that fires is also raised as a notification (server/notify.ts, category reminders): the bell, and a push to
// the devices the owner turned on. That rides alongside Discord and doesn't wait on it; a retry is the same notification.
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage } from "node:http";
import sharp from "sharp";
import { config, DATA } from "./config.ts";
import * as remind from "./remind.ts";
import { notify } from "./notify.ts";
import { said, sorry } from "./spoken.ts";
import { peakDb, SILENT_DB } from "./talk.ts";
import { clockOn, dailyState, dayKey, EVERY_DAY, fmtClock, fmtWhen, kindHint, parseClock, parseWhen, shiftDay, tidy, weekday } from "../src/lib/when.ts";
import * as features from "./features.ts";
import { OWNER } from "./instance.ts";

export const KINDS = ["note", "task", "dont-forget", "remind", "clip"] as const;
export const SOURCES = ["typed", "voice", "share", "agent"] as const;
export const COLORS = ["amber", "bone", "olive", "sky", "rose"] as const;
type Kind = (typeof KINDS)[number];
type Row = Record<string, any>;
const TZ = config.jot.timezone;
const R = config.jot.remind;
const MAX_TEXT = 50_000, MAX_IMAGE = 25 * 1024 ** 2, MAX_FILES = 10;
// the notes board: a new sticky's size, the gap kept around it, and how far the field goes
const NOTE_W = 220, NOTE_H = 170, GAP = 16, FIELD_W = 960, FIELD_MAX = 20_000;

const fail = (code: number, m: string) => Object.assign(new Error(m), { code });
// Tests only: BWOS_JOT_CLOCK names a file holding an offset in ms, so a test can stand the clock at 11:59 PM or on a DST day.
const CLOCK = process.env.NODE_ENV === "test" ? process.env.BWOS_JOT_CLOCK ?? "" : "";
const nowMs = () => { if (!CLOCK) return Date.now(); try { return Date.now() + (Number(readFileSync(CLOCK, "utf8")) || 0); } catch { return Date.now(); } };
const now = () => new Date(nowMs()).toISOString();
const newId = () => randomUUID().replace(/-/g, "").slice(0, 12);

// ── storage ──────────────────────────────────────────────
mkdirSync(DATA, { recursive: true });
export const FILES = join(DATA, "jot-files");
mkdirSync(FILES, { recursive: true, mode: 0o700 });
const FILE = join(DATA, "jot.sqlite");
if (!existsSync(FILE)) writeFileSync(FILE, "", { mode: 0o600 }); else chmodSync(FILE, 0o600);
const db = new DatabaseSync(FILE);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000; pragma foreign_keys = on;");
db.exec(`
  create table if not exists items (
    id text primary key, kind text not null, text text not null default '', source text not null default 'typed',
    by text not null default 'bruce', pinned integer not null default 0, done_at text,
    -- reminders: scheduled → sending (claimed) → sent | retrying (next_try_at) | failed (gave up, or unsure it went out)
    due_at text, remind_status text, reminded_at text, remind_error text, remind_attempts integer not null default 0,
    next_try_at text, claim text, claimed_at text,
    created_at text not null, updated_at text not null);
  create index if not exists items_kind on items(kind, created_at);
  create index if not exists items_due on items(remind_status, due_at);
  create table if not exists files (
    id text primary key, item_id text not null references items(id) on delete cascade, name text not null, stored text not null,
    type text not null, size integer not null, width integer, height integer, thumb text, created_at text not null);
  create index if not exists files_item on files(item_id);
  create table if not exists share_keys (
    id text primary key, name text not null, key_hash text not null unique, created_at text not null,
    last_used_at text, uses integer not null default 0, revoked_at text);
`);

// ── v2: sticky board, archive, daily don't-forgets ───────
// user_version 0 is the first Jot (4de0dc9). The move is one transaction, after a copy of the database when it has rows.
// Existing rows keep working: notes get a spot on the board (in list order), done tasks are the archive. A don't-forget
// was a one-off before, so a done one becomes an archived task (it would otherwise come back every day) and one an agent
// filed becomes an open task (agents file one-offs); the owner's open ones become his daily list (any time, every day, no ping).
if (Number((db.prepare("pragma user_version").get() as Row).user_version) < 2) {
  if (Number((db.prepare("select count(*) n from items").get() as Row).n)) {
    const copy = join(DATA, `jot.sqlite.pre-v2-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    db.exec(`vacuum into '${copy.replace(/'/g, "''")}'`);
    chmodSync(copy, 0o600);
  }
  const have = new Set((db.prepare("pragma table_info(items)").all() as Row[]).map((c) => c.name as string));
  const add = (col: string, def: string) => { if (!have.has(col)) db.exec(`alter table items add column ${col} ${def}`); };
  db.exec("begin");
  try {
    for (const c of ["x", "y", "w", "h"]) add(c, "real");
    add("z", "integer"); add("color", "text");
    add("time", "text"); add("days", `integer not null default ${EVERY_DAY}`); add("ping", "integer not null default 0");
    db.exec(`
      create table if not exists checks (
        item_id text not null references items(id) on delete cascade, day text not null, done_at text not null, primary key (item_id, day));
      create table if not exists pings (
        item_id text not null references items(id) on delete cascade, day text not null,
        -- skipped (the time had already passed when it was set) | sending (claimed) → sent | retrying (next_try_at) | failed
        status text not null, claim text, claimed_at text, sent_at text, error text, attempts integer not null default 0, next_try_at text,
        primary key (item_id, day));
      update items set kind = 'task' where kind = 'dont-forget' and (done_at is not null or by != 'bruce');
    `);
    for (const r of db.prepare("select id from items where kind = 'note' and x is null order by pinned desc, created_at desc").all() as Row[]) placeNote(r.id as string);
    db.exec("pragma user_version = 2; commit");
  } catch (e) { db.exec("rollback"); throw e; }
}

// ── v3: a jot can belong to a project (the OS scoped to a client or venture). Same pattern: a copy first when it has rows,
// then one transaction. Every existing jot stays unassigned (null), so nothing moves out of the global lists.
if (Number((db.prepare("pragma user_version").get() as Row).user_version) < 3) {
  if (Number((db.prepare("select count(*) n from items").get() as Row).n)) {
    const copy = join(DATA, `jot.sqlite.pre-v3-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    db.exec(`vacuum into '${copy.replace(/'/g, "''")}'`);
    chmodSync(copy, 0o600);
  }
  const have = new Set((db.prepare("pragma table_info(items)").all() as Row[]).map((c) => c.name as string));
  db.exec("begin");
  try {
    if (!have.has("project")) db.exec("alter table items add column project text");
    db.exec("create index if not exists items_project on items(project, kind); pragma user_version = 3; commit");
  } catch (e) { db.exec("rollback"); throw e; }
}
const PROJECT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const cleanProject = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string" || !PROJECT.test(v)) throw fail(400, "project must be a project id");
  return v;
};

// ── shapes ───────────────────────────────────────────────
const fShape = (f: Row) => ({
  id: f.id as string, name: f.name as string, type: f.type as string, size: Number(f.size), width: f.width as number | null, height: f.height as number | null,
  url: `/os/api/jot/files/${f.id}`, thumb: f.thumb ? `/os/api/jot/files/${f.id}?thumb=1` : null,
});
function shape(r: Row, at = new Date(nowMs())) {
  const files = (db.prepare("select * from files where item_id = ? order by created_at").all(r.id) as Row[]).map(fShape);
  const day = r.kind === "dont-forget" ? daily(r, at) : null;
  return {
    id: r.id as string, kind: r.kind as Kind, text: r.text as string, source: r.source as string, by: r.by as string, pinned: !!r.pinned, project: (r.project ?? null) as string | null,
    // a don't-forget is done when it's ticked off today; a task is done when it's archived
    doneAt: (day ? day.doneAt : r.done_at) as string | null, dueAt: r.due_at as string | null,
    remind: r.kind === "remind" ? {
      status: r.remind_status as "scheduled" | "sending" | "sent" | "retrying" | "failed", remindedAt: r.reminded_at as string | null,
      error: r.remind_error as string | null, attempts: Number(r.remind_attempts), nextTryAt: r.next_try_at as string | null,
    } : null,
    board: r.kind === "note" && r.x !== null ? {
      x: Number(r.x), y: Number(r.y), w: Number(r.w), h: Number(r.h), z: Number(r.z ?? 0), color: (r.color ?? "amber") as (typeof COLORS)[number],
    } : null,
    daily: day,
    files, createdAt: r.created_at as string, updatedAt: r.updated_at as string,
  };
}
export type Item = ReturnType<typeof shape>;
function row(id: string) {
  const r = db.prepare("select * from items where id = ?").get(id) as Row | undefined;
  if (!r) throw fail(404, "that jot is gone");
  return r;
}
export const get = (id: string) => shape(row(id));

/** Recovery uses every check, while the screen shows only the last seven days. */
export const checkHistory = (id: string) => db.prepare(
  "select day, done_at as doneAt from checks where item_id = ? order by day",
).all(id) as { day: string; doneAt: string }[];

// ── the notes board ──────────────────────────────────────
// Positions live here, not in the browser, so the board looks the same on every screen. A new sticky takes the first
// open spot, top-left first, inside the width the capturing screen shows (a phone's is one column), never on another.
function topZ() { return Number((db.prepare("select coalesce(max(z), 0) + 1 z from items where kind = 'note'").get() as Row).z); }
function openSpot(w: number, h: number, fieldW: number, skip: string) {
  const taken = (db.prepare("select x, y, w, h from items where kind = 'note' and x is not null and id != ?").all(skip) as Row[])
    .map((t) => ({ x: Number(t.x), y: Number(t.y), w: Number(t.w), h: Number(t.h) }));
  const below = Math.max(GAP, ...taken.map((t) => t.y + t.h + GAP));
  if (taken.length > 200) return { x: GAP, y: below };
  const clear = (x: number, y: number) => taken.every((t) => x + w + GAP <= t.x || t.x + t.w + GAP <= x || y + h + GAP <= t.y || t.y + t.h + GAP <= y);
  const xs = [...new Set([GAP, ...taken.map((t) => t.x), ...taken.map((t) => t.x + t.w + GAP)])].filter((x) => x === GAP || (x > GAP && x + w + GAP <= fieldW)).sort((a, b) => a - b);
  const ys = [...new Set([GAP, ...taken.map((t) => t.y), ...taken.map((t) => t.y + t.h + GAP)])].filter((y) => y >= GAP).sort((a, b) => a - b);
  for (const y of ys) for (const x of xs) if (clear(x, y)) return { x, y };
  return { x: GAP, y: below };
}
function placeNote(id: string, fieldW = FIELD_W, color?: string) {
  const r = db.prepare("select w, h from items where id = ?").get(id) as Row;
  const w = Number(r.w) || NOTE_W, h = Number(r.h) || NOTE_H, at = openSpot(w, h, fieldW, id);
  db.prepare("update items set x = ?, y = ?, w = ?, h = ?, z = ?, color = coalesce(?, color, 'amber') where id = ?").run(at.x, at.y, w, h, topZ(), color ?? null, id);
}
const clamp = (v: unknown, lo: number, hi: number, what: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw fail(400, `${what} must be a number`);
  return Math.round(Math.min(hi, Math.max(lo, n)));
};

// ── the daily list (don't forget) ────────────────────────
function daily(r: Row, at: Date) {
  const today = dayKey(at, TZ);
  const done = new Map((db.prepare("select day, done_at from checks where item_id = ? and day >= ?").all(r.id, shiftDay(today, -6)) as Row[]).map((c) => [c.day as string, c.done_at as string]));
  const s = dailyState({ time: r.time, days: Number(r.days), createdAt: r.created_at }, done, at, TZ);
  const p = db.prepare("select status, error, sent_at from pings where item_id = ? and day = ?").get(r.id, today) as Row | undefined;
  return {
    time: r.time as string | null, days: Number(r.days), ping: !!r.ping, today: s.today, on: s.on, doneToday: s.doneToday,
    doneAt: done.get(s.today) ?? null, dueAt: s.dueAt?.toISOString() ?? null, late: s.late, history: s.history,
    pinged: p && p.status !== "skipped" ? { status: p.status as "sending" | "sent" | "retrying" | "failed", error: p.error as string | null, sentAt: p.sent_at as string | null } : null,
  };
}
const cleanTime = (v: unknown) => {
  if (v === null || v === "") return null;
  const m = typeof v === "string" ? v.trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/) : null;
  if (!m) throw fail(400, "time must be HH:MM (24-hour), like 09:00");
  return `${m[1].padStart(2, "0")}:${m[2]}`;
};
const cleanDays = (v: unknown) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > EVERY_DAY) throw fail(400, "pick at least one day of the week");
  return n;
};
// Setting a time that has already gone by today (or turning the ping on after it) doesn't ping right away: today's
// slot is marked skipped. A ping already sent or on its way today stays — one a day, whatever the edits.
function reslot(id: string) {
  const r = row(id), at = nowMs(), today = dayKey(at, TZ);
  db.prepare("delete from pings where item_id = ? and day = ? and status = 'skipped'").run(id, today);
  if (r.kind === "dont-forget" && r.time && r.ping && ((Number(r.days) >> weekday(today)) & 1) && +clockOn(today, r.time, TZ) <= at)
    db.prepare("insert or ignore into pings (item_id, day, status) values (?, ?, 'skipped')").run(id, today);
}
function checkToday(id: string, done: boolean) {
  const today = dayKey(nowMs(), TZ);
  if (done) db.prepare("insert or ignore into checks (item_id, day, done_at) values (?, ?, ?)").run(id, today, now());
  else db.prepare("delete from checks where item_id = ? and day = ?").run(id, today);
}

// ── reading ──────────────────────────────────────────────
type ListOpts = { kind?: string; q?: string; limit?: number; project?: string; unassigned?: boolean };
// one list's rows, in its order: `what` is the columns to read
function listed(opts: ListOpts, what: string) {
  const where: string[] = [], args: (string | number)[] = [];
  const project = cleanProject(opts.project);
  if (project) { where.push(opts.unassigned ? "(project = ? or project is null)" : "project = ?"); args.push(project); }
  const words = (opts.q ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (opts.kind === "archive") where.push("kind = 'task' and done_at is not null");
  else if (opts.kind === "task") where.push("kind = 'task' and done_at is null");
  else if (opts.kind && (KINDS as readonly string[]).includes(opts.kind)) { where.push("kind = ?"); args.push(opts.kind); }
  else if (!words.length) where.push("not (kind = 'task' and done_at is not null)");
  for (const t of words) {
    where.push("(instr(lower(text), ?) > 0 or exists (select 1 from files f where f.item_id = items.id and instr(lower(f.name), ?) > 0))");
    args.push(t, t);
  }
  const rows = db.prepare(`select ${what} from items ${where.length ? `where ${where.join(" and ")}` : ""} order by ${opts.kind === "archive" ? "done_at desc" : "pinned desc, created_at desc"}, rowid desc limit ?`)
    .all(...args, Math.min(opts.limit ?? 500, 2000)) as Row[];
  return { rows, project };
}
/** Newest first, pinned on top. `q` matches every word against the text and image names. Done tasks are the archive
 *  (kind "archive", most recently done first): they leave Tasks and All, but a search still finds them.
 *  `project`: only that project's jots (plus the unassigned ones with `unassigned`); the counts follow. */
export function list(opts: ListOpts = {}) {
  const { rows, project } = listed(opts, "*");
  const at = new Date(nowMs());
  return { items: rows.map((r) => shape(r, at)), counts: counts(project, !!opts.unassigned), delivery: remind.describe(), shareUrl, timezone: TZ, today: dayKey(at, TZ) };
}
/** The same list as `list`, as ids and kinds only, in the same order: for a caller that shows a long list in parts
 *  and reads each jot (`get`) only when its part is asked for. */
export const listIds = (opts: ListOpts = {}) => listed(opts, "id, kind").rows.map((r) => ({ id: r.id as string, kind: r.kind as string }));
/** Open jots in board order, without loading text or attachments. The clipboard is excluded before the limit. */
export const listOpenRows = (limit: number) => db.prepare(
  "select id, kind, done_at as doneAt from items where kind in ('note', 'task', 'dont-forget', 'remind') and not (kind = 'task' and done_at is not null) order by pinned desc, created_at desc, rowid desc limit ?",
).all(limit) as { id: string; kind: Item["kind"]; doneAt: string | null }[];
/** How many open tasks each project has, by project id. */
export const openTasksByProject = () => new Map((db.prepare("select project, count(*) n from items where kind = 'task' and done_at is null and project is not null group by project").all() as Row[])
  .map((r) => [r.project as string, Number(r.n)]));
// Don't forget counts what's still to do today; Tasks, the open ones.
function counts(project: string | null = null, unassigned = false) {
  const scope = project ? (unassigned ? " and (i.project = ? or i.project is null)" : " and i.project = ?") : "";
  const n = (sql: string, ...a: (string | number)[]) => Number((db.prepare(`select count(*) n from items i where (${sql})${scope}`).get(...a, ...(project ? [project] : [])) as Row).n);
  const today = dayKey(nowMs(), TZ);
  return {
    all: n("not (kind = 'task' and done_at is not null)"), note: n("kind = 'note'"), task: n("kind = 'task' and done_at is null"),
    archive: n("kind = 'task' and done_at is not null"),
    "dont-forget": n("kind = 'dont-forget' and ((days >> ?) & 1) = 1 and not exists (select 1 from checks c where c.item_id = i.id and c.day = ?)", weekday(today), today),
    remind: n("kind = 'remind' and done_at is null"), clip: n("kind = 'clip'"),
  };
}
/** For Command, the calendar and the sidebar badge: every open reminder, today's don't-forgets, and the counts. */
export function summary() {
  const reminders = (db.prepare("select * from items where kind = 'remind' and done_at is null and due_at is not null order by due_at").all() as Row[])
    .map((r) => ({ id: r.id as string, text: r.text as string, dueAt: r.due_at as string, status: r.remind_status as string, error: r.remind_error as string | null }));
  const at = new Date(nowMs());
  const today = (db.prepare("select * from items where kind = 'dont-forget'").all() as Row[]).map((r) => ({ r, d: daily(r, at) })).filter((x) => x.d.on);
  return {
    counts: counts(), reminders, delivery: remind.describe(),
    daily: {
      today: dayKey(at, TZ), total: today.length, done: today.filter((x) => x.d.doneToday).length,
      late: today.filter((x) => x.d.late).sort((a, b) => (a.d.dueAt ?? "").localeCompare(b.d.dueAt ?? "")).map((x) => ({ id: x.r.id as string, text: x.r.text as string, time: x.d.time!, dueAt: x.d.dueAt! })),
    },
  };
}

// ── writing ──────────────────────────────────────────────
const cleanText = (v: unknown) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").slice(0, MAX_TEXT) : "");
// A reminder's time: an explicit dueAt, a phrase in `when` ("tomorrow 9am"), or one inside the text itself.
function dueFrom(input: any, text: string): { at: string; text: string } | null {
  if (input?.dueAt) {
    const t = Date.parse(String(input.dueAt));
    if (!Number.isFinite(t)) throw fail(400, "dueAt isn't a date");
    return { at: new Date(t).toISOString(), text: unRemind(text) };
  }
  const phrase = typeof input?.when === "string" ? input.when.trim() : "";
  if (phrase) {
    const w = parseWhen(phrase, new Date(nowMs()), TZ);
    if (!w) throw fail(400, `couldn't read "${phrase.slice(0, 60)}" as a time — try "in 10 min", "tomorrow 9am" or "fri 3pm"`);
    return { at: w.at.toISOString(), text: unRemind(text) };
  }
  const w = parseWhen(text, new Date(nowMs()), TZ);
  return w ? { at: w.at.toISOString(), text: w.rest || text } : null;
}
// "remind me to call the bank" + a picked time → "call the bank"
const unRemind = (t: string) => (/^\s*(?:please\s+)?remind\s+me\b/i.test(t) ? tidy(t) || t : t);
const checkFuture = (at: string) => { if (Date.parse(at) < nowMs() - 60_000) throw fail(400, "that time has already passed"); };

export function create(input: any, by = "bruce") {
  let kind = (KINDS as readonly string[]).includes(input?.kind) ? (input.kind as Kind) : null;
  let text = cleanText(input?.text).trim();
  const hint = kindHint(text);
  if (!kind) kind = hint?.kind ?? "note";
  // "Don't forget: milk" / "todo: call Sam" keep the words that matter
  if (hint && hint.kind === kind && kind !== "remind") text = hint.rest.trim() || text;
  const source = (SOURCES as readonly string[]).includes(input?.source) ? input.source : by === "bruce" ? "typed" : "agent";
  if (!text && !input?.allowEmpty) throw fail(400, "nothing to save — type something first");
  let due: { at: string; text: string } | null = null;
  if (kind === "remind") {
    due = dueFrom(input, text);
    if (!due) throw fail(400, "when should I remind you? Add a time like \"in 1 h\" or \"tomorrow 9am\"");
    checkFuture(due.at);
    text = due.text;
  }
  // a don't-forget: an explicit time ("09:00", or null for any time), else one in the words ("vitamins by 9am")
  let time: string | null = null, days = EVERY_DAY, ping = 0;
  if (kind === "dont-forget") {
    if (input?.time !== undefined) time = cleanTime(input.time);
    else { const c = parseClock(text); if (c) { time = c.time; text = c.rest || text; } }
    if (input?.days !== undefined) days = cleanDays(input.days);
    ping = (typeof input?.ping === "boolean" ? input.ping : !!time) ? 1 : 0;
  }
  const id = newId(), t = now(), project = cleanProject(input?.project);
  db.prepare(`insert into items (id, kind, text, source, by, pinned, due_at, remind_status, time, days, ping, project, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, kind, text, source, by, input?.pinned ? 1 : 0, due?.at ?? null, due ? "scheduled" : null, time, days, ping, project, t, t);
  if (kind === "note") placeNote(id, input?.fieldW ? clamp(input.fieldW, NOTE_W + 2 * GAP, 4000, "fieldW") : FIELD_W, (COLORS as readonly string[]).includes(input?.color) ? input.color : undefined);
  if (kind === "dont-forget") reslot(id);
  if (due || ping) arm();
  return get(id);
}

export function update(id: string, input: any, expectedText?: string) {
  const r = row(id);
  const changed = () => fail(409, "This jot changed while you were editing it.");
  if (expectedText !== undefined && r.text !== expectedText) throw changed();
  const sets: string[] = [], args: (string | number | null)[] = [];
  const set = (col: string, v: string | number | null) => { sets.push(`${col} = ?`); args.push(v); };
  let kind = r.kind as Kind;
  if (typeof input.kind === "string" && input.kind !== r.kind) {
    if (!(KINDS as readonly string[]).includes(input.kind)) throw fail(400, "unknown kind");
    kind = input.kind;
    set("kind", kind);
  }
  let text = r.text as string;
  if (typeof input.text === "string") { text = cleanText(input.text).trim(); set("text", text); }
  if (typeof input.pinned === "boolean") set("pinned", input.pinned ? 1 : 0);
  if ("project" in input) set("project", cleanProject(input.project));
  // done: a task goes to the archive (and back); a don't-forget is ticked off for today only
  let ticked: boolean | null = null;
  if (typeof input.done === "boolean") { if (kind === "dont-forget") ticked = input.done; else set("done_at", input.done ? (r.done_at ?? now()) : null); }
  // the board: where a sticky sits, its size and colour; "front" puts it on top of the others
  if (kind === "note") {
    if ("x" in input) set("x", clamp(input.x, 0, FIELD_MAX, "x"));
    if ("y" in input) set("y", clamp(input.y, 0, FIELD_MAX, "y"));
    if ("w" in input) set("w", clamp(input.w, 140, 900, "w"));
    if ("h" in input) set("h", clamp(input.h, 100, 900, "h"));
    if ("color" in input) { if (!(COLORS as readonly string[]).includes(input.color)) throw fail(400, `color must be one of ${COLORS.join(", ")}`); set("color", input.color); }
    if (input.front === true) set("z", topZ());
  }
  let resched = false;
  if (kind === "dont-forget") {
    if ("time" in input) { const t = cleanTime(input.time); set("time", t); resched = true; if (t && !r.time && typeof input.ping !== "boolean") set("ping", 1); }
    if ("days" in input) { set("days", cleanDays(input.days)); resched = true; }
    if (typeof input.ping === "boolean") { set("ping", input.ping ? 1 : 0); resched = true; }
    if (r.kind !== "dont-forget") { set("done_at", null); resched = true; }
  }
  // a new time (a snooze, an edit, or becoming a reminder) starts delivery over
  if (kind === "remind" && ("dueAt" in input || "when" in input || r.kind !== "remind")) {
    const due = dueFrom(input, text);
    if (!due) throw fail(400, "when should I remind you?");
    checkFuture(due.at);
    set("due_at", due.at); set("remind_status", "scheduled"); set("reminded_at", null); set("remind_error", null);
    set("remind_attempts", 0); set("next_try_at", null); set("claim", null);
    if (input.done === undefined) set("done_at", null);
  }
  if (kind !== "remind" && r.kind === "remind") { set("due_at", null); set("remind_status", null); set("remind_error", null); set("next_try_at", null); }
  if (!sets.length && ticked === null) return get(id);
  set("updated_at", now());
  if (expectedText === undefined) db.prepare(`update items set ${sets.join(", ")} where id = ?`).run(...args, id);
  else if (!db.prepare(`update items set ${sets.join(", ")} where id = ? and text = ?`).run(...args, id, expectedText).changes) throw changed();
  if (ticked !== null) checkToday(id, ticked);
  if (kind === "note" && r.x === null && !("x" in input)) placeNote(id);
  if (resched) reslot(id);
  arm();
  return get(id);
}

/** Try a failed reminder again (the owner pressed Retry): back in the queue now. */
export function retry(id: string) {
  const r = row(id);
  if (r.kind !== "remind") throw fail(400, "not a reminder");
  if (r.remind_status === "sending") throw fail(409, "it's being sent right now");
  db.prepare("update items set remind_status = 'scheduled', remind_error = null, remind_attempts = 0, next_try_at = null, claim = null, done_at = null, updated_at = ? where id = ?").run(now(), id);
  arm();
  return get(id);
}

function dropFiles(itemId: string) {
  for (const f of db.prepare("select stored, thumb from files where item_id = ?").all(itemId) as Row[]) {
    rmSync(join(FILES, f.stored), { force: true });
    if (f.thumb) rmSync(join(FILES, f.thumb), { force: true });
  }
}
export function remove(id: string) {
  row(id);
  dropFiles(id);
  db.prepare("delete from items where id = ?").run(id);
  return { ok: true };
}
/** Empty the clipboard: every clip that isn't pinned, files and all. */
export function clearClips() {
  const ids = (db.prepare("select id from items where kind = 'clip' and pinned = 0").all() as Row[]).map((r) => r.id as string);
  for (const id of ids) { dropFiles(id); db.prepare("delete from items where id = ?").run(id); }
  return { deleted: ids.length };
}
export function removeFile(itemId: string, fileId: string) {
  const f = db.prepare("select * from files where id = ? and item_id = ?").get(fileId, itemId) as Row | undefined;
  if (!f) throw fail(404, "that image is gone");
  rmSync(join(FILES, f.stored), { force: true });
  if (f.thumb) rmSync(join(FILES, f.thumb), { force: true });
  db.prepare("delete from files where id = ?").run(fileId);
  return get(itemId);
}

// ── images ───────────────────────────────────────────────
// Only images, recognised by their bytes (never the name or the claimed type): png, jpeg, gif, webp, heic/heif, avif.
export function sniff(b: Buffer): { ext: string; type: string } | null {
  if (b.length < 12) return null;
  if (b[0] === 0x89 && b.toString("latin1", 1, 4) === "PNG") return { ext: "png", type: "image/png" };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (b.toString("latin1", 0, 4) === "GIF8") return { ext: "gif", type: "image/gif" };
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return { ext: "webp", type: "image/webp" };
  if (b.toString("latin1", 4, 8) === "ftyp") {
    const brand = b.toString("latin1", 8, 12);
    if (/^avi[fs]$/.test(brand)) return { ext: "avif", type: "image/avif" };
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return { ext: "heic", type: "image/heic" };
  }
  return null;
}
const safeName = (n: string, ext: string) => (n.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f<>:"|?*]+/g, "").trim().slice(0, 120) || `image.${ext}`;

export async function attach(itemId: string, buf: Buffer, name = "") {
  row(itemId);
  if (buf.length > MAX_IMAGE) throw fail(413, "images over 25 MB aren't kept");
  const kind = sniff(buf);
  if (!kind) throw fail(415, "only images can be attached (png, jpg, gif, webp, heic, avif)");
  if (Number((db.prepare("select count(*) n from files where item_id = ?").get(itemId) as Row).n) >= MAX_FILES) throw fail(400, `up to ${MAX_FILES} images per jot`);
  const id = newId(), stored = `${id}.${kind.ext}`;
  writeFileSync(join(FILES, stored), buf, { mode: 0o600 });
  let width: number | null = null, height: number | null = null, thumb: string | null = null;
  try {
    const img = sharp(buf, { failOn: "none", animated: false });
    const m = await img.metadata();
    const turned = (m.orientation ?? 1) >= 5;
    width = (turned ? m.height : m.width) ?? null; height = (turned ? m.width : m.height) ?? null;
    thumb = `${id}.thumb.webp`;
    await sharp(buf, { failOn: "none", animated: false }).rotate().resize(640, 640, { fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toFile(join(FILES, thumb));
  } catch { thumb = null; } // e.g. HEIC without a decoder: the original is still kept and served
  db.prepare("insert into files (id, item_id, name, stored, type, size, width, height, thumb, created_at) values (?,?,?,?,?,?,?,?,?,?)")
    .run(id, itemId, safeName(name, kind.ext), stored, kind.type, buf.length, width, height, thumb, now());
  db.prepare("update items set updated_at = ? where id = ?").run(now(), itemId);
  return get(itemId);
}
/** A new jot with one image (a paste, a share): a clip unless another kind is asked for. */
export async function createWithImage(buf: Buffer, input: any, by = "bruce") {
  if (!sniff(buf)) throw fail(415, "only images can be attached (png, jpg, gif, webp, heic, avif)");
  const item = create({ ...input, kind: input?.kind ?? "clip", allowEmpty: true }, by);
  try { return await attach(item.id, buf, input?.name ?? ""); } catch (e) { remove(item.id); throw e; }
}
/** The stored path for a file id — from the database row, never from anything in the request. */
export function fileAbs(fileId: string, thumb: boolean) {
  const f = db.prepare("select * from files where id = ?").get(fileId) as Row | undefined;
  if (!f) throw fail(404, "that image is gone");
  const stored = thumb && f.thumb ? f.thumb : f.stored;
  return { abs: join(FILES, stored), name: f.name as string, type: thumb && f.thumb ? "image/webp" : (f.type as string) };
}

export async function readRaw(req: IncomingMessage, max: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw fail(413, `too large (over ${Math.round(max / 1024 ** 2)} MB)`); chunks.push(c); }
  return Buffer.concat(chunks);
}

// ── voice ────────────────────────────────────────────────
// A voice jot: the recording goes to Whisper (the Talk it out client, content.whisper.url) and comes back as text for the box.
// The audio isn't kept — it's written to a temp file only because Whisper takes a file, and removed right after.
export async function transcribe(req: IncomingMessage) {
  if (!config.content.whisper.url) throw fail(503, "no Whisper service is configured on this server (content.whisper.url)");
  const buf = await readRaw(req, 60 * 1024 ** 2);
  if (buf.length < 200) throw fail(400, "that recording is empty");
  const ct = String(req.headers["content-type"] ?? "");
  const ext = /mp4|m4a|aac/.test(ct) ? "m4a" : /ogg/.test(ct) ? "ogg" : /wav/.test(ct) ? "wav" : /mpeg|mp3/.test(ct) ? "mp3" : "webm";
  const tmp = join(FILES, `.voice-${randomBytes(8).toString("hex")}.${ext}`);
  writeFileSync(tmp, buf, { mode: 0o600 });
  try {
    const peak = await peakDb(tmp);
    if (peak !== null && peak < SILENT_DB) throw fail(422, "that recording is silent — the browser got no sound from the mic");
    const d = await said(tmp, 5 * 60_000);
    return { text: d.text, duration: d.duration ?? null, language: d.language ?? null };
  } catch (e: any) {
    throw typeof e?.code === "number" ? e : fail(502, sorry(e));
  } finally { rmSync(tmp, { force: true }); }
}

// ── share keys (iPhone Shortcut) ─────────────────────────
const hashKey = (k: string) => createHash("sha256").update(k).digest("hex");
const kShape = (r: Row) => ({ id: r.id as string, name: r.name as string, createdAt: r.created_at as string, lastUsedAt: r.last_used_at as string | null, uses: Number(r.uses), revokedAt: r.revoked_at as string | null });
export const keys = () => (db.prepare("select * from share_keys order by created_at desc").all() as Row[]).map(kShape);
export function createKey(input: any) {
  const name = (typeof input?.name === "string" ? input.name.trim() : "").slice(0, 60);
  if (!name) throw fail(400, `name the device (e.g. "${config.instance.owner}'s iPhone")`);
  const key = `bwj_${randomBytes(24).toString("base64url")}`;
  const id = newId();
  db.prepare("insert into share_keys (id, name, key_hash, created_at) values (?,?,?,?)").run(id, name, hashKey(key), now());
  // the key is only ever returned here; the database keeps its hash
  return { key, row: kShape(db.prepare("select * from share_keys where id = ?").get(id) as Row) };
}
export function revokeKey(id: string) {
  const r = db.prepare("select * from share_keys where id = ?").get(id) as Row | undefined;
  if (!r) throw fail(404, "no such key");
  if (!r.revoked_at) db.prepare("update share_keys set revoked_at = ? where id = ?").run(now(), id);
  return kShape(db.prepare("select * from share_keys where id = ?").get(id) as Row);
}
/** The device behind "Authorization: Bearer bwj_…", or null. Revoked keys are nobody. */
export function keyFrom(req: IncomingMessage): { id: string; name: string } | null {
  const m = (req.headers.authorization ?? "").match(/^Bearer\s+(bwj_[A-Za-z0-9_-]{20,60})$/);
  if (!m) return null;
  const r = db.prepare("select * from share_keys where key_hash = ? and revoked_at is null").get(hashKey(m[1])) as Row | undefined;
  return r ? { id: r.id, name: r.name } : null;
}

// Where the iPhone Shortcut posts: the first HTTPS domain the OS answers on (like Talk it out's recorder link).
const httpsDomain = config.allowedHosts.find((h) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(h) && !/^\d+(\.\d+){3}$/.test(h));
const shareUrl = httpsDomain ? `https://${httpsDomain}/os/api/jot/share` : null;

// ── shares (phones → a jot) ──────────────────────────────
// Whatever a phone sends becomes one jot: the iPhone Shortcut posts raw text, a raw image or JSON {"text"}; Android's
// share target posts a multipart form (title, text, url, files). Images are recognised by their bytes. A share is a
// clip unless the phone asks for another kind — the quick-jot button sends {"text", "kind": "note"}, and a reminder
// its time in "when" ("tomorrow 9am"). kind / when can also ride in the address (?kind=task) for a raw-text post.
export async function readShare(req: IncomingMessage) {
  const buf = await readRaw(req, MAX_IMAGE * 2);
  const rawType = String(req.headers["content-type"] ?? ""), ct = rawType.toLowerCase(); // the boundary is case-sensitive
  const texts: string[] = [], images: { buf: Buffer; name: string }[] = [];
  const addText = (v: unknown) => { if (typeof v === "string" && v.trim()) texts.push(v.trim()); };
  const q = new URL(req.url ?? "/", "http://x").searchParams;
  let kind: unknown = q.get("kind") ?? undefined, when: unknown = q.get("when") ?? undefined;
  // an image body is an image whatever it claims to be (curl --data-binary says form-urlencoded; Shortcuts may too)
  if (sniff(buf)) images.push({ buf, name: "" });
  else if (ct.startsWith("multipart/form-data")) {
    const form = await new Response(new Uint8Array(buf), { headers: { "content-type": rawType } }).formData().catch(() => { throw fail(400, "unreadable form"); });
    for (const k of ["title", "text", "url", "note"]) for (const v of form.getAll(k)) addText(v);
    kind = form.get("kind") ?? kind; when = form.get("when") ?? when;
    for (const [, v] of form) {
      if (typeof v === "string") continue;
      const b = Buffer.from(await v.arrayBuffer());
      if (sniff(b)) images.push({ buf: b, name: v.name });
      else if (/^text\//.test(v.type) && b.length < MAX_TEXT * 4) addText(b.toString("utf8"));
    }
  } else if (ct.startsWith("application/json")) {
    let j: any;
    try { j = JSON.parse(buf.toString("utf8")); } catch { throw fail(400, "that isn't JSON"); }
    for (const k of ["title", "text", "url", "note"]) addText(typeof j?.[k] === "string" ? j[k] : undefined);
    kind = j?.kind ?? kind; when = j?.when ?? when;
  } else if (ct.startsWith("application/x-www-form-urlencoded")) {
    const f = new URLSearchParams(buf.toString("utf8"));
    for (const k of ["title", "text", "url", "note"]) for (const v of f.getAll(k)) addText(v);
    kind = f.get("kind") ?? kind; when = f.get("when") ?? when;
    if (!texts.length && !buf.includes(0)) addText(buf.toString("utf8")); // plain text posted with a form type
  } else if (buf.length) {
    if (buf.includes(0)) throw fail(415, "only text and images can be saved");
    addText(buf.toString("utf8"));
  }
  // Android sends the page title and the link separately (and often the link again inside the text): keep each once
  const seen: string[] = [];
  for (const t of texts) if (!seen.some((s) => s.includes(t))) { for (let i = seen.length - 1; i >= 0; i--) if (t.includes(seen[i])) seen.splice(i, 1); seen.push(t); }
  return { text: seen.join("\n").slice(0, MAX_TEXT), images: images.slice(0, MAX_FILES), kind, when };
}
// what the phone shows once it's saved (the Shortcut puts it in a notification)
const SAVED_AS: Record<Kind, string> = { note: "Saved as a note", task: "Task added", "dont-forget": "Added to Don't forget", remind: "Reminder set", clip: "Saved to your clipboard stash" };
export async function saveShare(got: { text: string; images: { buf: Buffer; name: string }[]; kind?: unknown; when?: unknown }, by: string) {
  // a Shortcut menu's own words work too: "Note", "Reminder", "Don't forget"
  const asked = typeof got.kind === "string" ? got.kind.trim().toLowerCase().replace(/['’]/g, "").replace(/[\s_]+/g, "-") : "";
  const kind = (asked === "dontforget" ? "dont-forget" : asked === "reminder" ? "remind" : asked || "clip") as Kind;
  if (!(KINDS as readonly string[]).includes(kind)) throw fail(400, `kind must be one of ${KINDS.join(", ")}`);
  if (!got.text && !got.images.length) throw fail(400, kind === "clip" ? "nothing to save — share some text, a link or an image" : "nothing to save — type something first");
  const when = typeof got.when === "string" && got.when.trim() ? got.when.trim() : undefined;
  const item = create({ kind, text: got.text, when, source: "share", allowEmpty: true }, by);
  try { for (const im of got.images) await attach(item.id, im.buf, im.name); } catch (e) { remove(item.id); throw e; }
  return get(item.id);
}
export async function shareWithKey(req: IncomingMessage, device: { id: string; name: string }) {
  const item = await saveShare(await readShare(req), `device:${device.name}`);
  db.prepare("update share_keys set last_used_at = ?, uses = uses + 1 where id = ?").run(now(), device.id);
  const kind = item.kind as Kind;
  const message = kind === "remind" && item.dueAt ? `Reminder set for ${fmtWhen(item.dueAt, new Date(nowMs()), TZ)}` : SAVED_AS[kind];
  return { ok: true, id: item.id, kind, message, saved: item.files.length ? `${item.files.length} image${item.files.length > 1 ? "s" : ""}${item.text ? " + text" : ""}` : "text" };
}

// ── agents (Mira filing a task or a reminder for the owner) ─
// Agents add, and keep up what they filed: its words, its time, its project, ticking it off. They never see the owner's
// own jots or the stash, never delete, and never send anything themselves. A reminder they file is delivered like
// The owner's own, by the scheduler below. Don't forget is the owner's own daily routine now, so a "dont-forget" an agent
// files is a one-off: it's filed as a task. `project` is a project id (server/agent-routes.ts resolves a name to one),
// so a jot shows up when the OS is scoped to that project.
const AGENT_KINDS = ["note", "task", "dont-forget", "remind"];
const agentShape = (r: Row) => ({ id: r.id as string, kind: r.kind as string, text: r.text as string, project: (r.project ?? null) as string | null, dueAt: r.due_at ?? null, done: !!r.done_at, createdAt: r.created_at as string });
export function agentCreate(input: any, agent: string) {
  const asked = typeof input?.kind === "string" ? input.kind : "task";
  if (!AGENT_KINDS.includes(asked)) throw fail(400, `kind must be one of ${AGENT_KINDS.join(", ")}`);
  const kind = asked === "dont-forget" ? "task" : asked;
  const it = create({ kind, text: input?.text, dueAt: input?.dueAt, when: input?.when, project: input?.project ?? null, source: "agent" }, agent);
  return agentShape(row(it.id));
}
/** What this agent filed, newest first: all of it, one project's (`project`), or what has none (`project: null`). */
export function agentList(agent: string, opts: { project?: string | null; kind?: string; done?: boolean } = {}) {
  const where = ["by = ?", "kind != 'clip'"], args: (string | number)[] = [agent];
  if (opts.project === null) where.push("project is null");
  else if (opts.project) { where.push("project = ?"); args.push(cleanProject(opts.project)!); }
  if (opts.kind) { if (!AGENT_KINDS.includes(opts.kind)) throw fail(400, `kind must be one of ${AGENT_KINDS.join(", ")}`); where.push("kind = ?"); args.push(opts.kind); }
  if (opts.done !== undefined) where.push(opts.done ? "done_at is not null" : "done_at is null");
  return (db.prepare(`select * from items where ${where.join(" and ")} order by created_at desc limit 500`).all(...args) as Row[]).map(agentShape);
}
const mine = (id: string, agent: string) => {
  const r = db.prepare("select * from items where id = ?").get(id) as Row | undefined;
  if (!r || r.kind === "clip") throw fail(404, "no such jot");
  if (r.by !== agent) throw fail(403, `agents only change what they filed; this one is ${OWNER}'s`);
  return r;
};
/** { text?, when?/dueAt? (a reminder), project? (id or null), done? } on a jot this agent filed. */
export function agentUpdate(id: string, input: any, agent: string) {
  mine(id, agent);
  const x = input && typeof input === "object" ? input : {};
  const change: Record<string, unknown> = {};
  for (const k of ["text", "when", "dueAt", "project", "done"]) if (k in x) change[k] = x[k];
  if (!Object.keys(change).length) throw fail(400, "send what to change: text, when, project or done");
  update(id, change);
  return agentShape(row(id));
}
/** Put several of this agent's jots in a project (or take them out with project: null): by id, or every one whose
 *  words contain `contains`. All or nothing. */
export function agentTag(input: any, agent: string) {
  const x = input && typeof input === "object" ? input : {};
  if (!("project" in x)) throw fail(400, "send the project: its id or name, or \"none\" to take them out of one");
  const project = x.project === null ? null : cleanProject(x.project);
  let ids: string[];
  if (Array.isArray(x.ids)) ids = x.ids.map(String).slice(0, 500);
  else if (typeof x.contains === "string" && x.contains.trim()) {
    ids = (db.prepare("select id from items where by = ? and kind != 'clip' and instr(lower(text), lower(?)) > 0").all(agent, x.contains.trim()) as Row[]).map((r) => r.id as string);
  } else throw fail(400, "say which: ids, or contains (words in the jot)");
  for (const id of ids) mine(id, agent);
  const t = now();
  db.exec("begin");
  try { for (const id of ids) db.prepare("update items set project = ?, updated_at = ? where id = ?").run(project, t, id); db.exec("commit"); }
  catch (e) { db.exec("rollback"); throw e; }
  return { tagged: ids.length, project, items: ids.map((id) => agentShape(row(id))) };
}

// ── reminder scheduler ───────────────────────────────────
// Every ~30 s (and exactly at the next due time): claim each due reminder with a conditional update, send it, then
// record sent / retrying (backoff) / failed. A claim left over from a crash mid-send is never re-sent automatically.
// The same pass pings a don't-forget that isn't ticked off by its time (below).
const interrupted = db.prepare("update items set remind_status = 'failed', claim = null, remind_error = ? where remind_status = 'sending'")
  .run("interrupted while sending (the server restarted) — it may or may not have reached Discord. Press Retry to send it again.");
if (Number(interrupted.changes)) console.warn(`jot: ${interrupted.changes} reminder(s) were mid-send at shutdown; marked failed, not re-sent`);
const cutOff = db.prepare("update pings set status = 'failed', claim = null, error = ? where status = 'sending'")
  .run("interrupted while sending (the server restarted) — it may or may not have reached Discord. Not sent again today.");
if (Number(cutOff.changes)) console.warn(`jot: ${cutOff.changes} don't-forget ping(s) were mid-send at shutdown; marked failed, not re-sent`);

let timer: ReturnType<typeof setTimeout> | undefined, ticking = false;
const lateNote = (dueAt: string, at: Date) => (at.getTime() - Date.parse(dueAt) > 3 * 60_000 ? ` (due ${fmtWhen(dueAt, at, TZ)})` : "");

export async function tick() {
  if (ticking || R.via === "off") return;
  if (!features.on("jot")) return arm(); // Jot is switched off: nothing is sent; checked again at the next tick
  ticking = true;
  try {
    const due = db.prepare(`select * from items where kind = 'remind' and done_at is null and remind_status in ('scheduled', 'retrying')
      and coalesce(next_try_at, due_at) <= ? order by due_at limit 25`).all(now()) as Row[];
    for (const r of due) {
      const claim = randomUUID();
      const got = db.prepare(`update items set remind_status = 'sending', claim = ?, claimed_at = ? where id = ? and done_at is null
        and remind_status in ('scheduled', 'retrying') and coalesce(next_try_at, due_at) <= ?`).run(claim, now(), r.id, now());
      if (Number(got.changes) !== 1) continue; // someone else has it, or it changed under us
      notify({ category: "reminders", urgency: "high", title: "Reminder", body: r.text || "(no text)", url: "/?jot=remind", key: `jot:remind:${r.id}:${r.due_at}`, windowMs: 86_400_000 });
      const res = await remind.send(remind.message(r.text, lateNote(r.due_at, new Date(nowMs()))), `jot${r.id}`).catch((e: any): remind.Sent => ({ ok: false, error: String(e?.message ?? e), retry: true }));
      const attempts = Number(r.remind_attempts) + 1;
      if (res.ok) {
        db.prepare("update items set remind_status = 'sent', reminded_at = ?, remind_error = null, remind_attempts = ?, next_try_at = null, claim = null where id = ? and claim = ?").run(now(), attempts, r.id, claim);
      } else if (res.retry && !res.uncertain && attempts < R.maxAttempts) {
        const wait = Math.min(R.retryMs * 2 ** (attempts - 1), 60 * 60_000);
        db.prepare("update items set remind_status = 'retrying', remind_error = ?, remind_attempts = ?, next_try_at = ?, claim = null where id = ? and claim = ?")
          .run(res.error, attempts, new Date(nowMs() + wait).toISOString(), r.id, claim);
      } else {
        db.prepare("update items set remind_status = 'failed', remind_error = ?, remind_attempts = ?, next_try_at = null, claim = null where id = ? and claim = ?")
          .run(attempts >= R.maxAttempts && res.retry ? `${res.error} (gave up after ${attempts} tries)` : res.error, attempts, r.id, claim);
      }
    }
    await pingDaily();
  } catch (e) { console.error("jot reminders:", e); }
  finally { ticking = false; arm(); }
}

// ── "not done yet" pings (don't forget) ──────────────────
// A don't-forget with a time and its ping on, on one of its days, not ticked off by then: Mira pings once for that
// local date. The claim is the insert of today's pings row — only if there's no row yet and no tick-off — so a second
// server, a restart or a tick-off racing it can't make a second one. A server that was down at the time pings when it's
// back, the same day only; tomorrow is a new date and a new chance. A retry re-checks the tick-off before it sends.
const wantsPing = `kind = 'dont-forget' and ping = 1 and time is not null and ((days >> ?) & 1) = 1
  and not exists (select 1 from checks c where c.item_id = i.id and c.day = ?)`;
function pingQueue(at: number) {
  const today = dayKey(at, TZ), wd = weekday(today);
  const fresh = (db.prepare(`select * from items i where ${wantsPing} and not exists (select 1 from pings p where p.item_id = i.id and p.day = ?)`).all(wd, today, today) as Row[])
    .map((r) => ({ r, at: +clockOn(today, r.time, TZ), retry: null as Row | null }));
  const again = (db.prepare(`select i.*, p.attempts p_attempts, p.next_try_at p_next from items i join pings p on p.item_id = i.id and p.day = ?
    where p.status = 'retrying' and ${wantsPing}`).all(today, wd, today) as Row[]).map((r) => ({ r, at: Date.parse(r.p_next), retry: r }));
  return { today, all: [...fresh, ...again] };
}
// unchanged since it was read: still a don't-forget, still pinging, same time
const still = "exists (select 1 from items s where s.id = ? and s.kind = 'dont-forget' and s.ping = 1 and s.time = ?)";
async function pingDaily() {
  const t = nowMs(), { today, all } = pingQueue(t);
  for (const { r, at, retry } of all.filter((x) => x.at <= t).slice(0, 25)) {
    const claim = randomUUID();
    const got = retry
      ? db.prepare(`update pings set status = 'sending', claim = ?, claimed_at = ? where item_id = ? and day = ? and status = 'retrying' and next_try_at <= ?
          and not exists (select 1 from checks c where c.item_id = pings.item_id and c.day = pings.day) and ${still}`).run(claim, now(), r.id, today, now(), r.id, r.time)
      : db.prepare(`insert or ignore into pings (item_id, day, status, claim, claimed_at) select ?, ?, 'sending', ?, ?
          where not exists (select 1 from checks c where c.item_id = ? and c.day = ?) and ${still}`).run(r.id, today, claim, now(), r.id, today, r.id, r.time);
    if (Number(got.changes) !== 1) continue;
    notify({ category: "reminders", urgency: "normal", title: "Don't forget", body: `${r.text} — not ticked off yet (by ${fmtClock(r.time)})`, url: "/?jot=dont-forget", key: `jot:daily:${r.id}:${today}`, windowMs: 86_400_000 });
    const res = await remind.send(remind.message(r.text, ` — not ticked off yet (by ${fmtClock(r.time)})`, "📌 Don't forget"), `jd${r.id}${today.replace(/-/g, "")}`)
      .catch((e: any): remind.Sent => ({ ok: false, error: String(e?.message ?? e), retry: true }));
    const attempts = Number(retry?.p_attempts ?? 0) + 1;
    if (res.ok) {
      db.prepare("update pings set status = 'sent', sent_at = ?, error = null, attempts = ?, next_try_at = null, claim = null where item_id = ? and day = ? and claim = ?").run(now(), attempts, r.id, today, claim);
    } else if (res.retry && !res.uncertain && attempts < R.maxAttempts) {
      db.prepare("update pings set status = 'retrying', error = ?, attempts = ?, next_try_at = ?, claim = null where item_id = ? and day = ? and claim = ?")
        .run(res.error, attempts, new Date(nowMs() + Math.min(R.retryMs * 2 ** (attempts - 1), 60 * 60_000)).toISOString(), r.id, today, claim);
    } else {
      db.prepare("update pings set status = 'failed', error = ?, attempts = ?, next_try_at = null, claim = null where item_id = ? and day = ? and claim = ?")
        .run(attempts >= R.maxAttempts && res.retry ? `${res.error} (gave up after ${attempts} tries)` : res.error, attempts, r.id, today, claim);
    }
  }
}

function arm() {
  clearTimeout(timer);
  if (R.via === "off") return;
  const next = (db.prepare(`select min(coalesce(next_try_at, due_at)) t from items where kind = 'remind' and done_at is null and remind_status in ('scheduled', 'retrying')`).get() as Row)?.t as string | null;
  const t = nowMs(), pings = pingQueue(t).all.map((x) => x.at);
  const soonest = Math.min(next ? Date.parse(next) : Infinity, ...pings);
  const wait = Number.isFinite(soonest) ? Math.min(Math.max(soonest - t, 200), R.everyMs) : R.everyMs;
  timer = setTimeout(tick, wait);
  timer.unref?.();
}
setTimeout(tick, 1500).unref?.();
