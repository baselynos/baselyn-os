// School: classes and assignments, from Canvas (an access token), from a Canvas calendar feed (no token: due dates
// only) or added by hand. Off unless the `school` feature is on (Settings → Features); this file loads the first time
// School is used, so an OS without it never opens the database.
//   data/school.sqlite  courses, assignments, events (calendar items), files (what was downloaded), sent (what was
//                       submitted from here), sync_log, notices (which reminders already went out). App-owned.
//   settings + secrets  server/school-settings.ts (the token never leaves it except into the Canvas client).
// Folders on disk, under the School folder (config school.root, or the one picked in Settings):
//   <Term>/<Course code — Course name>/
//     Course files/                      Canvas's course Files, when that's switched on
//     Week 05 (Sep 28 – Oct 4)/          Monday–Sunday, counted from the term's first week, in the instance's time zone
//       <Assignment name>/
//         From Canvas/                   Instructions.html + Instructions.md, Rubric.md, the files the instructions link
//         My work/                       the student's own files: sync never writes here
//     No due date/<Assignment name>/…
// Folders are only ever made (mkdir, one level at a time, never through a link out of the School folder). Files are only
// ever added, under a name that's free: nothing is overwritten, moved or deleted. Each assignment's folder is remembered
// here, so a due date that moves leaves its folder (and her work) where it is. A School folder that isn't there (the
// NAS isn't mounted) means nothing is made anywhere; the next sync makes what's missing.
// Submitting is the owner's, from the browser, after a confirm step: never automatic, never an agent (server/school-routes.ts).
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { DATA } from "./config.ts";
import * as S from "./school-settings.ts";
import { assertPublic, canvas, canvasOrigin, CanvasError, feedAddress, fetchFeed, type Canvas } from "./school-canvas.ts";
import { cleanHtml, fileLinks, htmlDoc, textToHtml, toMarkdown, type FileLink } from "./school-html.ts";
import { fromCanvasFeed, parseIcs } from "./school-ics.ts";
import * as files from "./files.ts";
import * as projects from "./projects.ts";
import * as features from "./features.ts";
import { notify } from "./notify.ts";
import { OWNER } from "./instance.ts";
import {
  addDays, COURSE_COLORS, courseFolderName, extOf, fmtDue, isDone, NO_DUE, safeName, seasonOf, SUBMIT_LABEL, SUBMIT_TYPES, timeLeft, weekOf, ymdKey, ymdOf,
  type Assignment, type AssignmentDetail, type Course, type RubricRow, type SchoolEvent, type SchoolFile, type SchoolMode, type SchoolOverview, type SchoolRoot, type SchoolSettings,
  type SentRow, type Source, type Status, type SubmitPreview, type SubmitType,
} from "../src/lib/school.ts";

type Row = Record<string, any>;
const TZ = S.TZ;
const fail = (code: number, message: string, extra?: Record<string, unknown>) => Object.assign(new Error(message), { code, extra });
// Tests only: BWOS_SCHOOL_CLOCK names a file holding an offset in ms (so a test can stand the clock two hours before a due date)
const CLOCK = process.env.NODE_ENV === "test" ? process.env.BWOS_SCHOOL_CLOCK ?? "" : "";
const nowMs = () => { if (!CLOCK) return Date.now(); try { return Date.now() + (Number(readFileSync(CLOCK, "utf8")) || 0); } catch { return Date.now(); } };
const iso = (t = nowMs()) => new Date(t).toISOString();
const sha = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 24);
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const WORK = "My work", COURSE_FILES = "Course files";
const materialsOf = (source: string) => (source === "manual" ? "From class" : "From Canvas");
const MB = 1024 * 1024, UPLOAD_MAX = 5 * 1024 * MB;

// ── storage ──────────────────────────────────────────────
mkdirSync(DATA, { recursive: true });
const FILE = join(DATA, "school.sqlite");
if (!existsSync(FILE)) writeFileSync(FILE, "", { mode: 0o600 }); else chmodSync(FILE, 0o600);
const db = new DatabaseSync(FILE);
db.exec("pragma journal_mode = wal; pragma busy_timeout = 5000;");
db.exec(`
  create table if not exists courses (
    id text primary key, source text not null, canvas_id text, name text not null, code text not null default '',
    term text not null default '', term_start text, start_at text, end_at text, color text not null, color_set integer not null default 0,
    folder text, score real, grade text, url text, hidden integer not null default 0, gone_at text, created_at text not null, updated_at text not null);
  create table if not exists assignments (
    id text primary key, course_id text not null, source text not null, canvas_id text, name text not null, description text not null default '',
    links text not null default '[]', rubric text not null default '[]', due_at text, all_day integer not null default 0, unlock_at text, lock_at text,
    points real, submission_types text not null default '[]', allowed_extensions text not null default '[]', allowed_attempts integer, url text,
    locked integer not null default 0, lock_note text, sub_state text, submitted_at text, attempt integer, score real, grade text, graded_at text,
    late integer not null default 0, missing integer not null default 0, excused integer not null default 0,
    done_at text, notes text not null default '', folder text, folder_due text, written_desc text, written_rubric text,
    gone_at text, first_seen_at text not null, updated_at text not null);
  create index if not exists assignments_course on assignments(course_id);
  create index if not exists assignments_due on assignments(due_at);
  create table if not exists events (
    id text primary key, course_id text, source text not null, kind text not null, title text not null, start_at text not null, end_at text,
    all_day integer not null default 0, location text not null default '', url text, updated_at text not null);
  create table if not exists files (
    key text primary key, course_id text not null, assignment_id text, canvas_id text, kind text not null, name text not null, rel text,
    size integer, canvas_updated_at text, state text not null, note text, checked_at text, saved_at text);
  create table if not exists sent (
    id integer primary key autoincrement, assignment_id text not null, at text not null, type text not null, ok integer not null, attempt integer,
    files text not null default '[]', error text, confirmation text);
  create table if not exists sync_log (id integer primary key autoincrement, at text not null, ended_at text not null, mode text not null, ok integer not null, note text not null, detail text not null default '{}');
  create table if not exists notices (assignment_id text not null, kind text not null, ref text not null, at text not null, primary key (assignment_id, kind, ref));
`);
const q = (sql: string) => db.prepare(sql);
const json = <T,>(v: unknown, d: T): T => { try { const x = JSON.parse(String(v ?? "")); return (x ?? d) as T; } catch { return d; } };
const tx = <T,>(fn: () => T): T => { db.exec("begin"); try { const r = fn(); db.exec("commit"); return r; } catch (e) { db.exec("rollback"); throw e; } };

// ── who, where, which way ────────────────────────────────
const canvasBase = () => S.get().canvas?.baseUrl ?? "";
export function mode(): SchoolMode {
  if (canvasBase() && S.token()) return "token";
  if (S.feedUrl()) return "feed";
  return Number((q("select count(*) n from courses where source = 'manual'").get() as Row).n) ? "manual" : "none";
}
const client = (): Canvas => {
  if (!canvasBase() || !S.token()) throw fail(409, "Canvas isn't connected. Add your Canvas address and an access token in Settings → School.");
  return canvas(canvasBase(), S.token());
};

// the School folder as the rest of the OS sees it: where it is, whether it's there, and its number in the Files view
function rootInfo(): SchoolRoot & { abs: string | null } {
  const r = S.root();
  if (!r) return { set: false, online: false, label: "", path: null, from: null, message: S.OFFLINE(null), ws: null, abs: null };
  const ws = r.online && features.on("files") ? files.workspaces().find((w) => w.path === r.abs)?.index ?? null : null;
  return { set: true, online: r.online, label: r.label, path: r.abs, from: r.from, message: r.online ? null : S.OFFLINE(r), ws, abs: r.abs };
}
const onlineRoot = () => { const r = S.root(); if (!r?.online) throw fail(503, S.OFFLINE(r)); return { abs: r.abs, real: realpathSync(r.abs) }; };

// ── shapes ───────────────────────────────────────────────
const termStartOf = (c: Row): string | null => c.term_start ?? c.start_at ?? (S.term().start || null);
const termNameOf = (c: Row): string => {
  const own = String(c.term ?? "").trim();
  if (own && !/^default term$/i.test(own)) return own;
  return S.term().name || seasonOf(termStartOf(c) ?? nowMs(), TZ) || "School";
};
const courseShape = (c: Row): Course => ({
  id: c.id, source: c.source as Source, name: c.name, code: c.code, term: termNameOf(c), termStart: termStartOf(c), color: c.color,
  folder: c.folder, score: c.score, grade: c.grade, url: c.url, hidden: !!c.hidden || !!c.gone_at,
});
// how many files are in My work (a folder listing per assignment, so it's remembered for a few seconds)
const counted = new Map<string, { at: number; n: number }>();
function workCount(a: Row, root: string | null): number {
  if (!root || !a.folder) return 0;
  const hit = counted.get(a.id);
  if (hit && Date.now() - hit.at < 20_000) return hit.n;
  const n = listFiles(join(root, a.folder, WORK), null, 60).filter((f) => !f.dir).length;
  counted.set(a.id, { at: Date.now(), n });
  return n;
}
function statusOf(a: Row, work: number): Status {
  if (a.excused) return "excused";
  if (a.sub_state === "graded" && (a.score !== null || a.grade)) return "graded";
  if (a.submitted_at || a.sub_state === "submitted" || a.sub_state === "pending_review") return "submitted";
  if (a.done_at) return "done";
  return work > 0 ? "in-progress" : "not-started";
}
function shape(a: Row, c: Row | undefined, root: string | null): Assignment {
  const early = isDone(statusOf(a, 0));
  const work = early ? 0 : workCount(a, root);
  const week = a.folder ? basename(dirname(a.folder)) : a.due_at && c ? weekOf(a.due_at, termStartOf(c), TZ)?.label ?? null : a.due_at ? null : NO_DUE;
  return {
    id: a.id, courseId: a.course_id, source: a.source as Source, name: a.name, dueAt: a.due_at, allDay: !!a.all_day, points: a.points,
    submissionTypes: json<string[]>(a.submission_types, []), status: statusOf(a, work), submittedAt: a.submitted_at, score: a.score, grade: a.grade,
    late: !!a.late, missing: !!a.missing, doneAt: a.done_at, workFiles: work, folder: a.folder, week,
    movedFrom: a.folder && (a.folder_due ?? null) !== (a.due_at ?? null) ? a.folder_due ?? "" : null, url: a.url, locked: !!a.locked, gone: !!a.gone_at,
  };
}
const eventShape = (e: Row): SchoolEvent => ({ id: e.id, courseId: e.course_id, kind: e.kind, title: e.title, startAt: e.start_at, endAt: e.end_at, allDay: !!e.all_day, location: e.location, url: e.url });
const courseRow = (id: string) => q("select * from courses where id = ?").get(id) as Row | undefined;
const assignmentRow = (id: string) => {
  const a = /^[a-z0-9]{1,40}$/.test(id) ? (q("select * from assignments where id = ?").get(id) as Row | undefined) : undefined;
  if (!a) throw fail(404, "That assignment isn't here any more.");
  return a;
};

// ── files in a folder ────────────────────────────────────
/** What's in a folder (two levels deep), newest first; dotfiles and half-written downloads are left out. */
function listFiles(abs: string, at: { root: string; ws: number | null } | null, cap = 200): SchoolFile[] {
  const out: SchoolFile[] = [];
  const walk = (dir: string, depth: number) => {
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const name of names.sort((a, b) => a.localeCompare(b))) {
      if (out.length >= cap || name.startsWith(".") || name.endsWith(".part")) continue;
      const full = join(dir, name);
      let st; try { st = statSync(full); } catch { continue; }
      const rel = relative(abs, full).split(sep).join("/");
      if (st.isDirectory()) { if (depth < 2) walk(full, depth + 1); continue; }
      if (!st.isFile()) continue;
      out.push({ name, rel, size: st.size, mtime: st.mtime.toISOString(), files: at && at.ws !== null ? { ws: at.ws, path: relative(at.root, full).split(sep).join("/") } : null });
    }
  };
  walk(abs, 0);
  return out;
}
/** A free name in `dir`: "Essay.docx" → "Essay (2).docx". */
function freeName(dir: string, name: string) {
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  let n = name;
  for (let i = 2; existsSync(join(dir, n)); i++) n = `${stem} (${i})${ext}`;
  return n;
}
/** A file name from Canvas or from the browser → one the disk takes, with its extension kept. */
function safeFile(name: unknown, fallback: string) {
  const base = basename(String(name ?? "").replace(/\\/g, "/"));
  const m = base.match(/^(.*?)(\.[A-Za-z0-9]{1,12})?$/s)!;
  const stem = safeName(m[1], 140, ""), ext = m[2] ?? "";
  return stem ? `${stem}${ext}` : ext ? `${fallback}${ext}` : fallback;
}
/** Is `abs` really inside the School folder (no link on the way leads out)? */
function inside(real: string, rootReal: string) { return real === rootReal || real.startsWith(rootReal + sep); }
/** mkdir, one level: the parent must exist and must really be inside the School folder. True when it was made. */
function mk(rootReal: string, abs: string): boolean {
  const parent = realpathSync(dirname(abs));
  if (!inside(parent, rootReal)) throw fail(400, "that folder leads outside the School folder");
  const target = join(parent, basename(abs));
  try { mkdirSync(target); return true; }
  catch (e: any) { if (e?.code === "EEXIST" && isDir(target)) return false; throw e; }
}
/** Every missing folder on the way to root/<rel>, each made one level at a time. */
function mkPath(root: { abs: string; real: string }, rel: string): number {
  let made = 0, at = root.abs;
  for (const seg of rel.split("/").filter(Boolean)) { at = join(at, seg); if (mk(root.real, at)) made++; }
  return made;
}
/** Write a new file (never over one). False when that name is taken. */
function writeNew(rootReal: string, abs: string, content: string): boolean {
  if (!inside(realpathSync(dirname(abs)), rootReal)) throw fail(400, "that folder leads outside the School folder");
  try { writeFileSync(abs, content, { flag: "wx", mode: 0o644 }); return true; }
  catch (e: any) { if (e?.code === "EEXIST") return false; throw e; }
}

// ── folders ──────────────────────────────────────────────
const claimed = (table: "courses" | "assignments", rel: string, id: string) => !!q(`select 1 from ${table} where folder = ? and id != ? limit 1`).get(rel, id);
function courseDir(root: { abs: string; real: string }, c: Row, log: SyncLog): string {
  if (c.folder) { log.folders += mkPath(root, c.folder); return c.folder; }
  const term = safeName(termNameOf(c), 60, "School"), base = courseFolderName(c.code, c.name);
  let name = base;
  for (let n = 2; claimed("courses", `${term}/${name}`, c.id); n++) name = `${base} (${n})`;
  const rel = `${term}/${name}`;
  log.folders += mkPath(root, rel);
  q("update courses set folder = ? where id = ?").run(rel, c.id);
  c.folder = rel;
  return rel;
}
function assignmentDir(root: { abs: string; real: string }, a: Row, c: Row, log: SyncLog): string {
  const mat = materialsOf(a.source);
  if (!a.folder) {
    const course = courseDir(root, c, log);
    const week = a.due_at ? weekOf(a.due_at, termStartOf(c), TZ)?.label ?? NO_DUE : NO_DUE;
    const base = safeName(a.name, 80, "Assignment");
    // a name that's free: not another assignment's, and not some other folder that happens to be there (one laid out
    // like ours and nobody's is this assignment's own, e.g. after the database was rebuilt)
    const taken = (name: string) => {
      const rel = `${course}/${week}/${name}`, abs = join(root.abs, rel);
      return claimed("assignments", rel, a.id) || (existsSync(abs) && !(isDir(join(abs, mat)) && isDir(join(abs, WORK))));
    };
    let name = base;
    for (let n = 2; taken(name); n++) name = `${base} (${n})`;
    a.folder = `${course}/${week}/${name}`;
    a.folder_due = a.due_at ?? null;
    q("update assignments set folder = ?, folder_due = ? where id = ?").run(a.folder, a.folder_due, a.id);
  }
  log.folders += mkPath(root, `${a.folder}/${mat}`) + mkPath(root, `${a.folder}/${WORK}`);
  return a.folder;
}
const dueLine = (a: Row) => (a.due_at ? fmtDue(a.due_at, TZ, !!a.all_day) : NO_DUE);
const stampShort = (t: number) => new Date(t).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
/** Instructions.html + Instructions.md (and Rubric.md) in From Canvas/. Written once; when the text changes in Canvas a
 *  dated copy is added beside it, and the first one stays. */
function writeMaterials(root: { abs: string; real: string }, a: Row, c: Row, log: SyncLog) {
  const dir = join(root.abs, a.folder, materialsOf(a.source));
  const types = json<string[]>(a.submission_types, []).map((t) => SUBMIT_LABEL[t] ?? t).join(", ");
  const facts: [string, string][] = [["Class", [c.code, c.name].filter(Boolean).join(" — ")], ["Due", dueLine(a)]];
  if (a.points !== null) facts.push(["Points", String(+Number(a.points).toFixed(2))]);
  if (types) facts.push(["Hand in", types]);
  if (a.url) facts.push(["In Canvas", a.url]);
  const descHash = sha(`${a.name}\n${a.description}`);
  if (a.written_desc !== descHash) {
    const md = `# ${a.name}\n\n${facts.map(([k, v]) => `- **${k}:** ${v}`).join("\n")}\n\n${toMarkdown(a.description) || "_No instructions were posted._"}\n`;
    const html = htmlDoc(a.name, facts, a.description);
    // the pair goes under one name that's free for both, so the .html and the .md always match. The first time, a pair
    // that's already there (an adopted folder) is left as it is.
    const free = (stem: string) => !existsSync(join(dir, `${stem}.html`)) && !existsSync(join(dir, `${stem}.md`));
    let stem: string | null = "Instructions";
    if (!a.written_desc) { if (!free(stem)) stem = null; }
    else { const base = `Instructions (updated ${stampShort(nowMs())})`; stem = base; for (let n = 2; !free(stem); n++) stem = `${base} (${n})`; }
    if (stem) { writeNew(root.real, join(dir, `${stem}.html`), html); writeNew(root.real, join(dir, `${stem}.md`), md); log.written += 2; }
    q("update assignments set written_desc = ? where id = ?").run(descHash, a.id);
    a.written_desc = descHash;
  }
  const rubric = json<RubricRow[]>(a.rubric, []);
  const rubricHash = rubric.length ? sha(a.rubric) : null;
  if (rubricHash && a.written_rubric !== rubricHash) {
    const md = `# Rubric — ${a.name}\n\n${rubric.map((r) => `## ${r.description}${r.points !== null ? ` (${r.points} pts)` : ""}\n\n${r.long ? `${r.long}\n\n` : ""}${r.ratings.map((x) => `- ${x.points !== null ? `**${x.points}** — ` : ""}${x.description}`).join("\n")}`).join("\n\n")}\n`;
    const name = a.written_rubric ? freeName(dir, `Rubric (updated ${stampShort(nowMs())}).md`) : existsSync(join(dir, "Rubric.md")) ? null : "Rubric.md";
    if (name) { writeNew(root.real, join(dir, name), md); log.written++; }
    q("update assignments set written_rubric = ? where id = ?").run(rubricHash, a.id);
    a.written_rubric = rubricHash;
  }
}
/** Make the folders that are missing, for every assignment that should have one. Nothing when the School folder is away. */
function ensureFolders(log: SyncLog, only?: string) {
  const r = S.root();
  if (!r?.online) { if (r || only) log.warnings.push(S.OFFLINE(r)); return; }
  const root = { abs: r.abs, real: realpathSync(r.abs) };
  const rows = q(`select a.* from assignments a join courses c on c.id = a.course_id where a.gone_at is null and c.hidden = 0 and c.gone_at is null ${only ? "and a.id = ?" : ""} order by a.due_at`).all(...(only ? [only] : [])) as Row[];
  for (const a of rows) {
    const c = courseRow(a.course_id)!;
    try { assignmentDir(root, a, c, log); writeMaterials(root, a, c, log); }
    catch (e: any) { log.warnings.push(`${a.name}: its folder couldn't be made (${e?.code ?? e?.message ?? e})`); }
  }
}

// ── sync ─────────────────────────────────────────────────
type SyncLog = { courses: number; assignments: number; added: number; events: number; folders: number; written: number; downloaded: number; bytes: number; waiting: number; warnings: string[]; calls: number };
export type SyncResult = { ok: boolean; mode: SchoolMode; note: string; at: string; detail: SyncLog };
const newLog = (): SyncLog => ({ courses: 0, assignments: 0, added: 0, events: 0, folders: 0, written: 0, downloaded: 0, bytes: 0, waiting: 0, warnings: [], calls: 0 });
type News = { posted: Map<string, Row[]>; graded: Row[] };
let running: Promise<SyncResult> | null = null;
export const syncing = () => running !== null;

/** Fetch what's new and file it. One at a time: a second ask while one runs gets the same answer. */
export function sync(): Promise<SyncResult> {
  return (running ??= run().finally(() => { running = null; }));
}
async function run(): Promise<SyncResult> {
  const at = iso(), m = mode(), log = newLog(), news: News = { posted: new Map(), graded: [] };
  const primed = !!S.get().state?.primed;
  let error: string | null = null, cv: Canvas | null = null;
  try {
    if (m === "token") { cv = client(); await assertPublic(cv.origin); await syncCanvas(cv, log, news, primed); }
    else if (m === "feed") await syncFeed(log, news, primed);
    ensureFolders(log);
    if (cv) await downloads(cv, log);
  } catch (e: any) {
    error = e instanceof CanvasError || typeof e?.code === "number" ? e.message : `Something went wrong while syncing (${e?.message ?? e}).`;
    if (!(e instanceof CanvasError) && typeof e?.code !== "number") console.error("school sync:", e?.message ?? e);
  }
  if (cv) log.calls = cv.stats.calls;
  counted.clear();
  const bits = [`${log.courses} class${log.courses === 1 ? "" : "es"}`, `${log.assignments} assignment${log.assignments === 1 ? "" : "s"}`];
  if (log.added) bits.push(`${log.added} new`);
  if (log.folders) bits.push(`${log.folders} folder${log.folders === 1 ? "" : "s"} made`);
  if (log.downloaded) bits.push(`${log.downloaded} file${log.downloaded === 1 ? "" : "s"} downloaded`);
  if (log.waiting) bits.push(`${log.waiting} waiting for the next sync`);
  const note = error ?? (m === "manual" || m === "none" ? "Nothing to fetch: no Canvas is linked." : bits.join(" · ") + (log.warnings.length ? ` · ${log.warnings.length} thing${log.warnings.length === 1 ? "" : "s"} to look at` : ""));
  q("insert into sync_log (at, ended_at, mode, ok, note, detail) values (?,?,?,?,?,?)").run(at, iso(), m, error ? 0 : 1, note, JSON.stringify(log));
  q("delete from sync_log where id not in (select id from sync_log order by id desc limit 60)").run();
  S.setState({ lastSyncAt: iso(), ...(error ? { lastError: error } : { lastOkAt: iso(), lastError: null, primed: primed || m === "token" || m === "feed" }) });
  if (!error) try { announce(news); } catch (e: any) { console.error("school notify:", e?.message ?? e); }
  return { ok: !error, mode: m, note, at, detail: log };
}

const hex = (v: unknown) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : null);
const nextColor = () => COURSE_COLORS[Number((q("select count(*) n from courses").get() as Row).n) % COURSE_COLORS.length];
const text = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, max);
const when = (v: unknown): string | null => { const t = typeof v === "string" && v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const numOr = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function upsertCourse(id: string, source: Source, v: { canvasId: string | null; name: string; code: string; term?: string; termStart?: string | null; startAt?: string | null; endAt?: string | null; color?: string | null; score?: number | null; grade?: string | null; url?: string | null }) {
  const old = courseRow(id), t = iso();
  if (!old) {
    q("insert into courses (id, source, canvas_id, name, code, term, term_start, start_at, end_at, color, score, grade, url, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, source, v.canvasId, v.name, v.code, v.term ?? "", v.termStart ?? null, v.startAt ?? null, v.endAt ?? null, v.color ?? nextColor(), v.score ?? null, v.grade ?? null, v.url ?? null, t, t);
    return true;
  }
  // a calendar feed knows less than the API did: it never blanks what's already known
  const keep = source === "feed";
  q("update courses set source = ?, name = ?, code = ?, term = ?, term_start = ?, start_at = ?, end_at = ?, color = ?, score = ?, grade = ?, url = ?, gone_at = null, updated_at = ? where id = ?")
    .run(keep && old.source === "canvas" ? "canvas" : source, keep ? old.name : v.name, keep && old.code ? old.code : v.code, keep ? old.term : v.term ?? "", keep ? old.term_start : v.termStart ?? null,
      keep ? old.start_at : v.startAt ?? null, keep ? old.end_at : v.endAt ?? null, old.color_set || !v.color ? old.color : v.color, keep ? old.score : v.score ?? null, keep ? old.grade : v.grade ?? null,
      v.url ?? old.url, t, id);
  return false;
}

type Incoming = {
  canvasId: string | null; name: string; description: string; links: unknown[]; rubric: RubricRow[]; dueAt: string | null; allDay: boolean; unlockAt?: string | null; lockAt?: string | null;
  points: number | null; types: string[]; extensions: string[]; attempts: number | null; url: string | null; locked?: boolean; lockNote?: string | null;
  sub?: { state: string | null; submittedAt: string | null; attempt: number | null; score: number | null; grade: string | null; gradedAt: string | null; late: boolean; missing: boolean; excused: boolean } | null;
};
function upsertAssignment(id: string, courseId: string, source: Source, v: Incoming, news: News | null, fresh: boolean) {
  const old = q("select * from assignments where id = ?").get(id) as Row | undefined, t = iso(), s = v.sub ?? null;
  if (!old) {
    q(`insert into assignments (id, course_id, source, canvas_id, name, description, links, rubric, due_at, all_day, unlock_at, lock_at, points, submission_types, allowed_extensions, allowed_attempts, url, locked, lock_note,
        sub_state, submitted_at, attempt, score, grade, graded_at, late, missing, excused, first_seen_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, courseId, source, v.canvasId, v.name, v.description, JSON.stringify(v.links), JSON.stringify(v.rubric), v.dueAt, v.allDay ? 1 : 0, v.unlockAt ?? null, v.lockAt ?? null, v.points,
        JSON.stringify(v.types), JSON.stringify(v.extensions), v.attempts, v.url, v.locked ? 1 : 0, v.lockNote ?? null,
        s?.state ?? null, s?.submittedAt ?? null, s?.attempt ?? null, s?.score ?? null, s?.grade ?? null, s?.gradedAt ?? null, s?.late ? 1 : 0, s?.missing ? 1 : 0, s?.excused ? 1 : 0, t, t);
    const row = q("select * from assignments where id = ?").get(id) as Row;
    // worth a "new assignment" notice: it just appeared in a class that was already here, and it's still to do
    if (news && !fresh && !isDone(statusOf(row, 0)) && (!v.dueAt || Date.parse(v.dueAt) > nowMs())) news.posted.set(courseId, [...(news.posted.get(courseId) ?? []), row]);
    return true;
  }
  if (source === "feed" && old.source === "canvas") { // the feed only knows the name and the date
    q("update assignments set name = ?, due_at = ?, all_day = ?, gone_at = null, updated_at = ? where id = ?").run(v.name, v.dueAt, v.allDay ? 1 : 0, t, id);
    return false;
  }
  q(`update assignments set course_id = ?, source = ?, name = ?, description = ?, links = ?, rubric = ?, due_at = ?, all_day = ?, unlock_at = ?, lock_at = ?, points = ?, submission_types = ?, allowed_extensions = ?,
      allowed_attempts = ?, url = ?, locked = ?, lock_note = ?, gone_at = null, updated_at = ? where id = ?`)
    .run(courseId, source, v.name, v.description, JSON.stringify(v.links), JSON.stringify(v.rubric), v.dueAt, v.allDay ? 1 : 0, v.unlockAt ?? null, v.lockAt ?? null, v.points, JSON.stringify(v.types),
      JSON.stringify(v.extensions), v.attempts, v.url, v.locked ? 1 : 0, v.lockNote ?? null, t, id);
  if (s) {
    const was = statusOf(old, 0);
    q("update assignments set sub_state = ?, submitted_at = ?, attempt = ?, score = ?, grade = ?, graded_at = ?, late = ?, missing = ?, excused = ? where id = ?")
      .run(s.state, s.submittedAt, s.attempt, s.score, s.grade, s.gradedAt, s.late ? 1 : 0, s.missing ? 1 : 0, s.excused ? 1 : 0, id);
    const row = q("select * from assignments where id = ?").get(id) as Row;
    if (news && was !== "graded" && statusOf(row, 0) === "graded") news.graded.push(row);
  }
  return false;
}

async function syncCanvas(cv: Canvas, log: SyncLog, news: News, primed: boolean) {
  const me = await cv.get<Row>("/api/v1/users/self");
  const saved = S.get().canvas;
  if (saved) S.set({ canvas: { ...saved, user: text(me?.name ?? me?.short_name, 120) || saved.user, userId: me?.id != null ? String(me.id) : saved.userId } });
  const colors: Record<string, unknown> = await cv.get<Row>("/api/v1/users/self/colors").then((r) => r?.custom_colors ?? {}).catch(() => ({}));
  const list = (await cv.all<Row>("/api/v1/courses", { enrollment_state: "active", "state[]": ["available"], "include[]": ["term", "total_scores"], per_page: 100 }))
    .filter((c) => c && c.id != null && !c.access_restricted_by_date && (c.name || c.course_code));
  const seenCourses = new Set<string>(), freshCourses = new Set<string>();
  for (const c of list) {
    const id = `c${c.id}`, mine = (Array.isArray(c.enrollments) ? c.enrollments : []).find((e: Row) => e?.type === "student") ?? c.enrollments?.[0];
    seenCourses.add(id);
    if (upsertCourse(id, "canvas", {
      canvasId: String(c.id), name: text(c.name ?? c.course_code, 200), code: text(c.course_code, 80), term: text(c.term?.name, 80), termStart: when(c.term?.start_at), startAt: when(c.start_at),
      endAt: when(c.end_at ?? c.term?.end_at), color: hex(colors[`course_${c.id}`]), score: numOr(mine?.computed_current_score), grade: mine?.computed_current_grade ? text(mine.computed_current_grade, 20) : null,
      url: `${cv.origin}/courses/${encodeURIComponent(String(c.id))}`,
    })) freshCourses.add(id);
  }
  // a class that's no longer in Canvas's active list (the term ended): kept, with its folders, off the lists
  for (const c of q("select id from courses where source = 'canvas' and gone_at is null").all() as Row[]) if (!seenCourses.has(c.id)) q("update courses set gone_at = ? where id = ?").run(iso(), c.id);
  log.courses = seenCourses.size;

  for (const c of list) {
    const courseId = `c${c.id}`;
    let items: Row[];
    try { items = await cv.all<Row>(`/api/v1/courses/${encodeURIComponent(String(c.id))}/assignments`, { "include[]": ["submission"], order_by: "due_at", per_page: 100 }); }
    catch (e: any) {
      if (e instanceof CanvasError && (e.kind === "forbidden" || e.kind === "missing")) { log.warnings.push(`${text(c.course_code ?? c.name, 60)}: Canvas wouldn't list its assignments.`); continue; }
      throw e;
    }
    const seen = new Set<string>();
    tx(() => {
      for (const a of items) {
        if (!a || a.id == null || a.published === false) continue;
        const id = `a${a.id}`, s = a.submission && typeof a.submission === "object" ? a.submission : null;
        seen.add(id);
        const raw = typeof a.description === "string" ? a.description : "";
        const rubric: RubricRow[] = (Array.isArray(a.rubric) ? a.rubric : []).slice(0, 40).map((r: Row) => ({
          description: text(r?.description, 200), long: text(toMarkdown(String(r?.long_description ?? "")), 1000), points: numOr(r?.points),
          ratings: (Array.isArray(r?.ratings) ? r.ratings : []).slice(0, 12).map((x: Row) => ({ description: text(x?.description, 300), points: numOr(x?.points) })),
        }));
        if (upsertAssignment(id, courseId, "canvas", {
          canvasId: String(a.id), name: text(a.name, 300) || "Untitled assignment", description: cleanHtml(raw, cv.origin), links: fileLinks(raw, cv.origin), rubric,
          dueAt: when(a.due_at), allDay: false, unlockAt: when(a.unlock_at), lockAt: when(a.lock_at), points: numOr(a.points_possible),
          types: (Array.isArray(a.submission_types) ? a.submission_types : []).map(String).slice(0, 12), extensions: (Array.isArray(a.allowed_extensions) ? a.allowed_extensions : []).map((x: unknown) => String(x).toLowerCase().replace(/^\./, "")).slice(0, 60),
          attempts: Number(a.allowed_attempts) > 0 ? Number(a.allowed_attempts) : null, url: typeof a.html_url === "string" && a.html_url.startsWith(cv.origin + "/") ? a.html_url : `${cv.origin}/courses/${c.id}/assignments/${a.id}`,
          locked: !!a.locked_for_user, lockNote: a.lock_explanation ? text(toMarkdown(String(a.lock_explanation)), 300) : null,
          sub: s ? { state: s.workflow_state ? String(s.workflow_state) : null, submittedAt: when(s.submitted_at), attempt: numOr(s.attempt), score: numOr(s.score), grade: s.grade != null ? text(s.grade, 40) : null,
            gradedAt: when(s.graded_at), late: !!s.late, missing: !!s.missing, excused: !!s.excused } : { state: "unsubmitted", submittedAt: null, attempt: null, score: null, grade: null, gradedAt: null, late: false, missing: false, excused: false },
        }, primed ? news : null, freshCourses.has(courseId))) log.added++;
      }
      // gone from Canvas (deleted or unpublished): flagged, never removed — its folder and her work stay
      for (const r of q("select id from assignments where course_id = ? and source = 'canvas' and gone_at is null").all(courseId) as Row[]) if (!seen.has(r.id)) q("update assignments set gone_at = ? where id = ?").run(iso(), r.id);
    });
    log.assignments += seen.size;
  }

  // calendar events (class meetings, exams someone put on the calendar) and the planner's other dated things
  const from = ymdKey(addDays(ymdOf(nowMs(), TZ)!, -14)), to = ymdKey(addDays(ymdOf(nowMs(), TZ)!, 180));
  const events: Row[] = [];
  const codes = [...(me?.id != null ? [`user_${me.id}`] : []), ...list.map((c) => `course_${c.id}`)];
  for (let i = 0; i < codes.length; i += 10) {
    try {
      for (const e of await cv.all<Row>("/api/v1/calendar_events", { type: "event", start_date: from, end_date: to, "context_codes[]": codes.slice(i, i + 10), per_page: 100 }, 10)) {
        const start = when(e?.start_at) ?? (typeof e?.all_day_date === "string" ? when(`${e.all_day_date}T12:00:00Z`) : null);
        if (!e || e.id == null || !start || e.hidden || e.workflow_state === "deleted") continue;
        const course = String(e.context_code ?? "").match(/^course_(\d+)$/)?.[1];
        events.push({ id: `e${e.id}`, course_id: course ? `c${course}` : null, kind: "event", title: text(e.title, 200) || "Event", start_at: start, end_at: when(e.end_at), all_day: e.all_day ? 1 : 0, location: text(e.location_name, 200), url: typeof e.html_url === "string" ? e.html_url : null });
      }
    } catch (e: any) { if (e instanceof CanvasError && e.kind !== "rate" && e.kind !== "auth" && e.kind !== "host") log.warnings.push("Canvas wouldn't list calendar events."); else throw e; }
  }
  try {
    for (const p of await cv.all<Row>("/api/v1/planner/items", { start_date: `${from}T00:00:00Z`, end_date: `${to}T00:00:00Z`, per_page: 100 }, 10)) {
      const type = String(p?.plannable_type ?? ""), at = when(p?.plannable_date);
      if (!p || p.plannable_id == null || !at || ["assignment", "calendar_event", "announcement", "assessment_request"].includes(type)) continue;
      if (type === "quiz" && p.plannable?.assignment_id != null) continue; // a graded quiz is already an assignment
      if (type === "discussion_topic" && p.plannable?.assignment_id != null) continue;
      const href = typeof p.html_url === "string" ? p.html_url : "";
      events.push({ id: `t${type.replace(/[^a-z]/g, "")}${p.plannable_id}`, course_id: p.course_id != null ? `c${p.course_id}` : null, kind: "todo", title: text(p.plannable?.title, 200) || "To do", start_at: at, end_at: null, all_day: 0, location: "",
        url: href ? new URL(href, cv.origin).origin === cv.origin ? new URL(href, cv.origin).href : null : null });
    }
  } catch (e: any) { if (e instanceof CanvasError && e.kind !== "rate" && e.kind !== "auth" && e.kind !== "host") log.warnings.push("Canvas wouldn't list the planner."); else throw e; }
  replaceEvents("canvas", events);
  log.events = events.length;
}

function replaceEvents(source: Source, rows: Row[]) {
  tx(() => {
    q("delete from events where source = ?").run(source);
    const known = new Set((q("select id from courses").all() as Row[]).map((c) => c.id as string)), seen = new Set<string>();
    for (const e of rows) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      q("insert or replace into events (id, course_id, source, kind, title, start_at, end_at, all_day, location, url, updated_at) values (?,?,?,?,?,?,?,?,?,?,?)")
        .run(e.id, e.course_id && known.has(e.course_id) ? e.course_id : null, source, e.kind, e.title, e.start_at, e.end_at, e.all_day, e.location, e.url, iso());
    }
  });
}

async function syncFeed(log: SyncLog, news: News, primed: boolean) {
  const u = feedAddress(S.feedUrl(), canvasBase() || null);
  const feed = fromCanvasFeed(parseIcs(await fetchFeed(u), TZ).events, TZ);
  const fresh = new Set<string>();
  for (const c of feed.courses) if (upsertCourse(`c${c.canvasId}`, "feed", { canvasId: c.canvasId, name: c.code || `Class ${c.canvasId}`, code: c.code, url: `${u.origin}/courses/${c.canvasId}` })) fresh.add(`c${c.canvasId}`);
  const seen = new Set<string>();
  tx(() => {
    for (const a of feed.assignments) {
      if (!a.courseCanvasId) continue; // an assignment always belongs to a class
      const id = `a${a.canvasId}`;
      seen.add(id);
      if (upsertAssignment(id, `c${a.courseCanvasId}`, "feed", {
        canvasId: a.canvasId, name: text(a.name, 300), description: textToHtml(a.description.slice(0, 20_000)), links: [], rubric: [], dueAt: a.dueAt, allDay: a.allDay, points: null, types: [], extensions: [], attempts: null,
        url: `${u.origin}/courses/${a.courseCanvasId}/assignments/${a.canvasId}`, sub: null,
      }, primed ? news : null, fresh.has(`c${a.courseCanvasId}`))) log.added++;
    }
    // the feed always carries what's still ahead, so one that's ahead and missing was removed; what's behind just aged out of it
    for (const r of q("select id, due_at from assignments where source = 'feed' and gone_at is null").all() as Row[]) if (!seen.has(r.id) && r.due_at && Date.parse(r.due_at) > nowMs()) q("update assignments set gone_at = ? where id = ?").run(iso(), r.id);
  });
  replaceEvents("feed", feed.events.map((e) => ({ id: `f${sha(e.key)}`, course_id: e.courseCanvasId ? `c${e.courseCanvasId}` : null, kind: "event", title: text(e.title, 200), start_at: e.startAt, end_at: e.endAt, all_day: e.allDay ? 1 : 0, location: text(e.location, 200), url: e.url.startsWith(u.origin + "/") ? e.url : null })));
  log.courses = feed.courses.length; log.assignments = seen.size; log.events = feed.events.length;
  const f = S.get().feed;
  if (f) S.set({ feed: { ...f, items: seen.size + feed.events.length } });
}

// ── downloads (token mode) ───────────────────────────────
const fileRow = (key: string) => q("select * from files where key = ?").get(key) as Row | undefined;
function noteFile(key: string, v: { courseId: string; assignmentId: string | null; canvasId: string; kind: string; name: string; rel?: string | null; size?: number | null; updated?: string | null; state: string; note?: string | null }) {
  q(`insert into files (key, course_id, assignment_id, canvas_id, kind, name, rel, size, canvas_updated_at, state, note, checked_at, saved_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?)
     on conflict(key) do update set name = excluded.name, rel = coalesce(excluded.rel, rel), size = excluded.size, canvas_updated_at = excluded.canvas_updated_at, state = excluded.state, note = excluded.note, checked_at = excluded.checked_at, saved_at = coalesce(excluded.saved_at, saved_at)`)
    .run(key, v.courseId, v.assignmentId, v.canvasId, v.kind, v.name, v.rel ?? null, v.size ?? null, v.updated ?? null, v.state, v.note ?? null, iso(), v.state === "saved" ? iso() : null);
}
/** One Canvas file → a folder, under a free name. Skipped (with the reason) when it's over a limit or Canvas won't give it.
 *  `meta` is Canvas's File object; one made up from a link (no details to be had) has no size and no name yet. */
async function fetchFile(cv: Canvas, root: { abs: string; real: string }, meta: Row, key: string, dirRel: string, base: { courseId: string; assignmentId: string | null; kind: string }, budget: { left: number; max: number }, log: SyncLog) {
  const canvasId = String(meta.id), known = meta.size != null, size = Number(meta.size) || 0, updated = typeof meta.updated_at === "string" ? meta.updated_at : null;
  let name = safeFile(meta.display_name ?? meta.filename, `file-${canvasId}`);
  const old = fileRow(key), same = old?.state === "saved" && (known ? old.canvas_updated_at === updated && Number(old.size) === size : true);
  const put = (state: string, note: string | null, rel: string | null = null, bytes = size) => noteFile(key, { ...base, canvasId, name, rel, size: bytes, updated, state, note });
  if (same && old!.rel && existsSync(join(root.abs, old!.rel))) { q("update files set checked_at = ? where key = ?").run(iso(), key); return; }
  if (same && old!.rel) { name = old!.name; put("saved", "moved or removed by hand: not downloaded again", old!.rel, Number(old!.size) || 0); return; } // hers to move; it isn't fetched twice
  if (meta.locked_for_user || !meta.url) return put("skipped", "Locked in Canvas: open it there.");
  if (size > budget.max) return put("skipped", `Too big to download (${(size / MB).toFixed(0)} MB; the limit is ${Math.round(budget.max / MB)} MB). Open it in Canvas.`);
  if (size > budget.left) { log.waiting++; return put("waiting", "Waiting for the next sync (this sync's download limit was reached)."); }
  const dir = join(root.abs, dirRel);
  const tmp = join(dir, `.bwos-${randomUUID().slice(0, 8)}.part`);
  try {
    if (!inside(realpathSync(dir), root.real)) throw fail(400, "that folder leads outside the School folder");
    const got = await cv.download(String(meta.url), tmp, Math.min(budget.max, budget.left));
    if (!meta.display_name && !meta.filename && got.name) name = safeFile(got.name, name);
    const final = freeName(dir, name);
    renameSync(tmp, join(dir, final)); // freeName just said it's free; a rename never lands on her file
    budget.left -= got.size; log.downloaded++; log.bytes += got.size;
    put("saved", null, `${dirRel}/${final}`, known ? size : got.size);
  } catch (e: any) {
    try { unlinkSync(tmp); } catch {}
    if (e instanceof CanvasError && (e.kind === "rate" || e.kind === "auth")) throw e;
    // refused for good (too big, not allowed) is looked at again tomorrow; a hiccup (the network, the disk) is tried again next sync
    const final = e instanceof CanvasError && ["size", "forbidden", "missing", "host"].includes(e.kind);
    put(final ? "skipped" : "failed", e instanceof CanvasError ? (e.kind === "size" ? "Bigger than the download limit. Open it in Canvas." : e.kind === "forbidden" || e.kind === "missing" ? "Canvas wouldn't hand this file over. Open it in Canvas." : e.message) : `Couldn't be saved (${e?.code ?? e?.message ?? e}).`);
    log.warnings.push(`${name}: not downloaded.`);
  }
}
async function downloads(cv: Canvas, log: SyncLog) {
  const opts = S.syncOptions(), r = S.root();
  if (!r?.online || (!opts.attachments && !opts.courseFiles)) return;
  const root = { abs: r.abs, real: realpathSync(r.abs) }, budget = { left: opts.maxSyncMB * MB, max: opts.maxFileMB * MB };
  const recheck = nowMs() - 24 * 3_600_000;
  if (opts.attachments) {
    const rows = q("select a.*, c.canvas_id course_canvas from assignments a join courses c on c.id = a.course_id where a.source = 'canvas' and a.gone_at is null and a.folder is not null and a.links != '[]' and c.hidden = 0 and c.gone_at is null").all() as Row[];
    for (const a of rows) {
      const dirRel = `${a.folder}/${materialsOf(a.source)}`;
      if (!isDir(join(root.abs, dirRel))) continue;
      for (const l of json<FileLink[]>(a.links, [])) {
        if (!/^\d+$/.test(String(l?.fileId))) continue;
        const key = `a:${a.id}:${l.fileId}`, old = fileRow(key);
        if (old && (old.state === "saved" || old.state === "skipped") && Date.parse(old.checked_at ?? "") > recheck) continue; // looked at it today already
        let meta: Row;
        try { meta = await cv.get<Row>(`/api/v1/courses/${/^\d+$/.test(String(l.courseId)) ? l.courseId : a.course_canvas}/files/${l.fileId}`); }
        catch (e: any) {
          if (!(e instanceof CanvasError) || (e.kind !== "forbidden" && e.kind !== "missing")) throw e;
          // Canvas won't describe it (Files can be closed to students while a linked file still opens): try the link itself
          const label = /\.[A-Za-z0-9]{1,8}$/.test(l.label ?? "") ? l.label : null;
          meta = { id: l.fileId, display_name: label, size: null, updated_at: null, url: typeof l.href === "string" ? l.href : null };
          if (!meta.url) { noteFile(key, { courseId: a.course_id, assignmentId: a.id, canvasId: String(l.fileId), kind: "attachment", name: old?.name ?? label ?? `File ${l.fileId}`, state: "skipped", note: "Canvas wouldn't hand this file over. Open it in Canvas." }); continue; }
        }
        await fetchFile(cv, root, meta, key, dirRel, { courseId: a.course_id, assignmentId: a.id, kind: "attachment" }, budget, log);
      }
    }
  }
  if (opts.courseFiles) {
    for (const c of q("select * from courses where source = 'canvas' and hidden = 0 and gone_at is null and folder is not null").all() as Row[]) {
      let folders: Row[], list: Row[];
      try { folders = await cv.all<Row>(`/api/v1/courses/${c.canvas_id}/folders`, { per_page: 100 }, 20); list = await cv.all<Row>(`/api/v1/courses/${c.canvas_id}/files`, { per_page: 100 }, 30); }
      catch (e: any) { if (e instanceof CanvasError && (e.kind === "forbidden" || e.kind === "missing")) continue; throw e; } // Files is switched off for this class in Canvas
      const paths = new Map(folders.map((f) => [String(f.id), String(f.full_name ?? "").split("/").slice(1).map((s) => safeName(s, 60, "Folder")).slice(0, 8).join("/")]));
      for (const meta of list) {
        if (!meta || meta.id == null || meta.hidden_for_user) continue;
        const key = `c:${c.id}:${meta.id}`, old = fileRow(key);
        if (old && old.state === "saved" && old.canvas_updated_at === meta.updated_at && Number(old.size) === Number(meta.size)) continue;
        const sub = paths.get(String(meta.folder_id)) ?? "";
        const dirRel = `${c.folder}/${COURSE_FILES}${sub ? `/${sub}` : ""}`;
        try { log.folders += mkPath(root, dirRel); } catch { continue; }
        await fetchFile(cv, root, meta, key, dirRel, { courseId: c.id, assignmentId: null, kind: "course" }, budget, log);
      }
    }
  }
}

// ── notifications ────────────────────────────────────────
const link = (id: string) => `/?school=${encodeURIComponent(id)}`;
const once = (id: string, kind: string, ref: string) => Number(q("insert or ignore into notices (assignment_id, kind, ref, at) values (?,?,?,?)").run(id, kind, ref, iso()).changes) === 1;
const courseLabel = (c: Row | undefined) => c?.code || c?.name || "Class";
function announce(news: News) {
  const n = S.notifyOptions();
  if (n.posted) for (const [courseId, rows] of news.posted) {
    const c = courseRow(courseId);
    if (!c || c.hidden) continue;
    const first = rows[0];
    if (!once(first.id, "posted", String(rows.length))) continue;
    notify(rows.length === 1
      ? { category: "school", key: `school:posted:${first.id}`, url: link(first.id), title: `New assignment: ${first.name}`, body: `${courseLabel(c)} · ${first.due_at ? `due ${dueLine(first)}` : "no due date"}` }
      : { category: "school", key: `school:posted:${courseId}:${first.id}`, url: "/?school=upcoming", title: `${rows.length} new assignments in ${courseLabel(c)}`, body: rows.slice(0, 3).map((r) => r.name).join(" · ") });
  }
  if (n.graded) for (const a of news.graded) {
    const c = courseRow(a.course_id);
    if (!c || c.hidden || !once(a.id, "graded", String(a.graded_at ?? a.score ?? ""))) continue;
    // the score stays in the OS: a notification can show on a lock screen
    notify({ category: "school", key: `school:graded:${a.id}`, url: link(a.id), title: `Graded: ${a.name}`, body: `${courseLabel(c)} · open it to see how it went` });
  }
}
/** Due tomorrow (once, from the time set in Settings, the day before) and due in two hours (once), for work that isn't
 *  handed in or ticked off. Each goes out once per assignment and due date; a date that moves can remind again. */
export function remind(at = nowMs()) {
  const n = S.notifyOptions();
  if (!n.tomorrow && !n.soon) return 0;
  const today = ymdOf(at, TZ)!, tomorrow = ymdKey(addDays(today, 1));
  const clock = new Date(at).toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  let sent = 0;
  const rows = q("select a.* from assignments a join courses c on c.id = a.course_id where a.gone_at is null and c.hidden = 0 and c.gone_at is null and a.due_at is not null and a.due_at > ? and a.due_at < ?")
    .all(iso(at), iso(at + 49 * 3_600_000)) as Row[];
  for (const a of rows) {
    if (isDone(statusOf(a, 0))) continue;
    const left = Date.parse(a.due_at) - at, c = courseRow(a.course_id);
    const state = a.source === "canvas" ? "not submitted yet" : "not ticked off yet";
    if (n.soon && left <= 2 * 3_600_000) {
      if (!once(a.id, "soon", a.due_at)) continue;
      notify({ category: "school", urgency: "high", key: `school:soon:${a.id}:${a.due_at}`, windowMs: 86_400_000, url: link(a.id), title: `Due ${timeLeft(a.due_at, at)}: ${a.name}`, body: `${courseLabel(c)} · ${state}` });
      sent++;
    } else if (n.tomorrow && ymdKey(ymdOf(a.due_at, TZ)!) === tomorrow && clock >= n.tomorrowAt) {
      if (!once(a.id, "tomorrow", a.due_at)) continue;
      notify({ category: "school", key: `school:tomorrow:${a.id}:${a.due_at}`, windowMs: 86_400_000, url: link(a.id), title: `Due tomorrow: ${a.name}`, body: `${courseLabel(c)} · ${dueLine(a)} · ${state}` });
      sent++;
    }
  }
  return sent;
}
/** The loop's pass (once a minute): reminders, and a sync when one is due. */
export async function tick() {
  const reminded = features.on("notifications") ? remind() : 0;
  const m = mode();
  if (m !== "token" && m !== "feed") return reminded ? `${reminded} reminder${reminded === 1 ? "" : "s"} sent` : "no Canvas linked";
  const every = S.syncOptions().minutes * 60_000, last = Date.parse(S.get().state?.lastSyncAt ?? "") || 0, wait = last + every - nowMs();
  if (wait > 0) return `next sync in ${Math.max(1, Math.round(wait / 60_000))} min${reminded ? ` · ${reminded} reminder${reminded === 1 ? "" : "s"} sent` : ""}`;
  const r = await sync();
  return r.ok ? r.note : { note: r.note, warn: true };
}

// ── what the UI reads ────────────────────────────────────
export function overview(): SchoolOverview {
  const root = rootInfo(), st = S.get().state ?? {}, m = mode(), saved = S.get();
  const courses = (q("select * from courses order by gone_at is not null, hidden, code, name").all() as Row[]);
  const byId = new Map(courses.map((c) => [c.id as string, c]));
  const shown = new Set(courses.filter((c) => !c.hidden && !c.gone_at).map((c) => c.id as string));
  const abs = root.online ? root.abs : null;
  const { abs: _abs, ...rootOut } = root;
  return {
    mode: m, tz: TZ, now: iso(),
    canvas: saved.canvas && S.token() ? { host: new URL(saved.canvas.baseUrl).host, user: saved.canvas.user } : null,
    feed: saved.feed && S.feedUrl() ? { host: saved.feed.host } : null,
    root: rootOut, syncing: syncing(), lastSyncAt: st.lastSyncAt ?? null, lastOkAt: st.lastOkAt ?? null, lastError: st.lastError ?? null,
    nextSyncAt: (m === "token" || m === "feed") && st.lastSyncAt ? iso(Date.parse(st.lastSyncAt) + S.syncOptions().minutes * 60_000) : null,
    courses: courses.filter((c) => !c.gone_at).map(courseShape),
    assignments: (q("select * from assignments where gone_at is null order by due_at is null, due_at, name").all() as Row[]).filter((a) => shown.has(a.course_id)).map((a) => shape(a, byId.get(a.course_id), abs)),
    events: (q("select * from events where start_at >= ? order by start_at limit 500").all(iso(nowMs() - 14 * 86_400_000)) as Row[]).filter((e) => !e.course_id || shown.has(e.course_id)).map(eventShape),
  };
}

function submitInfo(a: Row, m: SchoolMode): { types: SubmitType[]; note: string | null } {
  const types = json<string[]>(a.submission_types, []);
  if (a.source === "manual") return { types: [], note: "You added this one by hand, so there's nothing to submit to. Tick it off when it's done." };
  if (m !== "token") return { types: [], note: "With only the calendar feed linked there's no submitting from here. Add a Canvas access token in Settings → School to hand work in from the OS." };
  if (a.source !== "canvas") return { types: [], note: "This one came from the calendar feed. It can be submitted from here after the next sync with your access token." };
  const can = SUBMIT_TYPES.filter((t) => types.includes(t));
  if (can.length) return { types: can, note: null };
  const why = types.includes("online_quiz") ? "This is a Canvas quiz: it's taken in Canvas." : types.includes("external_tool") ? "This one is handed in through another tool inside Canvas."
    : types.includes("discussion_topic") ? "This is a discussion: post your reply in Canvas." : types.includes("on_paper") ? "This one is handed in on paper."
    : types.includes("media_recording") || types.includes("student_annotation") ? "This one is recorded or annotated in Canvas itself." : "There's nothing to hand in online for this one.";
  return { types: [], note: why };
}
const sentShape = (r: Row): SentRow => ({ id: Number(r.id), at: r.at, type: r.type, ok: !!r.ok, attempt: r.attempt, files: json(r.files, []), error: r.error, confirmation: json(r.confirmation, null) });

export function detail(id: string): AssignmentDetail {
  const a = assignmentRow(id), c = courseRow(a.course_id)!, root = rootInfo(), m = mode();
  const abs = root.online && a.folder ? join(root.abs!, a.folder) : null, mat = materialsOf(a.source);
  const at = root.abs ? { root: root.abs, ws: root.ws } : null;
  const there = abs && isDir(abs) ? abs : null;
  const info = submitInfo(a, m);
  counted.delete(a.id);
  return {
    assignment: shape(a, c, root.online ? root.abs : null), course: courseShape(c), tz: TZ, description: a.description, notes: a.notes, rubric: json<RubricRow[]>(a.rubric, []),
    allowedExtensions: json<string[]>(a.allowed_extensions, []), allowedAttempts: a.allowed_attempts, attempt: a.attempt, lockAt: a.lock_at, unlockAt: a.unlock_at,
    folderAbs: there, folderFiles: there && root.ws !== null ? { ws: root.ws, path: a.folder } : null, materials: mat,
    fromCanvas: there ? listFiles(join(there, mat), at) : [], myWork: there ? listFiles(join(there, WORK), at) : [],
    skipped: (q("select name, note from files where assignment_id = ? and state != 'saved' and note is not null").all(a.id) as Row[]).map((f) => ({ name: f.name, note: f.note })),
    canSubmit: info.types, submitNote: info.note,
    submissions: (q("select * from sent where assignment_id = ? order by id desc limit 20").all(a.id) as Row[]).map(sentShape),
  };
}

/** A file in an assignment's folder ("canvas" = From Canvas, "work" = My work), and nothing outside it. */
export function fileAbs(id: string, area: string, rel: string): string {
  const a = assignmentRow(id), root = onlineRoot();
  if (!a.folder) throw fail(404, "This assignment has no folder yet.");
  const base = join(root.abs, a.folder, area === "work" ? WORK : materialsOf(a.source));
  const abs = resolve(base, String(rel ?? ""));
  if (!abs.startsWith(base + sep) || String(rel).split("/").some((p) => p.startsWith("."))) throw fail(400, "That isn't a file in this assignment's folder.");
  let real: string;
  try { real = realpathSync(abs); } catch { throw fail(404, "That file isn't there any more."); }
  if (!inside(real, root.real) || !statSync(real).isFile()) throw fail(400, "That isn't a file in this assignment's folder.");
  return real;
}

// ── the owner's changes ──────────────────────────────────
/** Make this assignment's folder now (it's normally made by the sync; this is for one added while the folder was away). */
export function makeFolder(id: string) {
  const a = assignmentRow(id), log = newLog();
  onlineRoot();
  ensureFolders(log, a.id);
  if (!assignmentRow(id).folder) throw fail(409, log.warnings[0] ?? "The folder couldn't be made.");
  return detail(id);
}
/** A file dropped into My work. Streamed to a free name there; never over another file. */
export function uploadWork(id: string, name: string, req: IncomingMessage): Promise<AssignmentDetail> {
  const a = assignmentRow(id), root = onlineRoot();
  if (!a.folder) { const log = newLog(); ensureFolders(log, a.id); if (!assignmentRow(id).folder) throw fail(409, log.warnings[0] ?? "The folder couldn't be made."); }
  const folder = assignmentRow(id).folder as string, dir = join(root.abs, folder, WORK);
  mkPath(root, `${folder}/${WORK}`);
  if (!inside(realpathSync(dir), root.real)) throw fail(400, "that folder leads outside the School folder");
  const clean = safeFile(name, "");
  if (!clean || clean.startsWith(".")) throw fail(400, "That file has no name this OS can use.");
  if (Number(req.headers["content-length"]) > UPLOAD_MAX) throw fail(413, "That file is over 5 GB: too big to add from the browser. Copy it into the folder instead.");
  const tmp = join(dir, `.bwos-${randomUUID().slice(0, 8)}.part`);
  return new Promise((done, bad) => {
    const out = createWriteStream(tmp, { flags: "wx" });
    let over = false, size = 0;
    const cleanup = (e: Error) => { out.destroy(); try { unlinkSync(tmp); } catch {} bad(e); };
    req.on("error", cleanup);
    req.on("close", () => { if (!req.complete) cleanup(new Error("The upload was cut off. Nothing was saved.")); });
    req.on("data", (c: Buffer) => { size += c.length; if (size > UPLOAD_MAX && !over) { over = true; req.unpipe(out); cleanup(fail(413, "That file is over 5 GB: too big to add from the browser.")); } });
    out.on("error", cleanup);
    out.on("finish", () => {
      if (over) return;
      try { renameSync(tmp, join(dir, freeName(dir, clean))); counted.delete(id); done(detail(id)); } catch (e: any) { cleanup(e); }
    });
    req.pipe(out);
  });
}
const dueIn = (v: unknown): string | null => {
  if (v === null || v === "" || v === undefined) return null;
  const t = when(v);
  if (!t) throw fail(400, "That due date isn't a date this OS can read.");
  return t;
};
export function patchAssignment(id: string, input: any): AssignmentDetail {
  const a = assignmentRow(id);
  if (input?.notes !== undefined) q("update assignments set notes = ?, updated_at = ? where id = ?").run(String(input.notes ?? "").replace(/\u0000/g, "").slice(0, 20_000), iso(), id);
  if (input?.done !== undefined) q("update assignments set done_at = ?, updated_at = ? where id = ?").run(input.done ? a.done_at ?? iso() : null, iso(), id);
  if (a.source === "manual") {
    if (input?.name !== undefined) { const n = text(input.name, 300); if (!n) throw fail(400, "Give the assignment a name."); q("update assignments set name = ? where id = ?").run(n, id); }
    if (input?.dueAt !== undefined) q("update assignments set due_at = ?, all_day = 0 where id = ?").run(dueIn(input.dueAt), id);
    if (input?.points !== undefined) q("update assignments set points = ? where id = ?").run(numOr(input.points), id);
    if (input?.instructions !== undefined) q("update assignments set description = ? where id = ?").run(textToHtml(String(input.instructions ?? "").slice(0, 20_000)), id);
  } else if (["name", "dueAt", "points", "instructions"].some((k) => input?.[k] !== undefined)) throw fail(409, "This one comes from Canvas: its name, date and points are changed there.");
  counted.delete(id);
  return detail(id);
}
export function createAssignment(input: any): AssignmentDetail {
  const c = courseRow(String(input?.courseId ?? ""));
  if (!c || c.gone_at) throw fail(400, "Pick the class this assignment is for.");
  const name = text(input?.name, 300);
  if (!name) throw fail(400, "Give the assignment a name.");
  const id = `ma${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  upsertAssignment(id, c.id, "manual", { canvasId: null, name, description: textToHtml(String(input?.instructions ?? "").slice(0, 20_000)), links: [], rubric: [], dueAt: dueIn(input?.dueAt), allDay: false, points: numOr(input?.points), types: [], extensions: [], attempts: null, url: null, sub: null }, null, true);
  ensureFolders(newLog(), id); // when the School folder is there; otherwise the next sync (or "Make the folder") does it
  return detail(id);
}
/** Only what was added by hand can be removed, and only its row: the folder and whatever is in it stay on disk. */
export function removeAssignment(id: string) {
  const a = assignmentRow(id);
  if (a.source !== "manual") throw fail(409, "This one comes from Canvas, so it can't be removed here. It goes when it's removed in Canvas.");
  q("delete from assignments where id = ?").run(id);
  q("delete from notices where assignment_id = ?").run(id);
  return { ok: true, folder: a.folder };
}
export function createCourse(input: any): Course {
  const name = text(input?.name, 200);
  if (!name) throw fail(400, "Give the class a name.");
  const start = input?.termStart ? String(input.termStart) : "";
  if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw fail(400, "The first day of term is a date like 2026-08-24.");
  const id = `mc${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  upsertCourse(id, "manual", { canvasId: null, name, code: text(input?.code, 80), term: text(input?.term, 80), termStart: start || null, color: hex(input?.color) });
  return courseShape(courseRow(id)!);
}
export function patchCourse(id: string, input: any): Course {
  const c = courseRow(id);
  if (!c) throw fail(404, "That class isn't here any more.");
  if (input?.color !== undefined) { const col = hex(input.color); if (!col) throw fail(400, "A colour looks like #5b7bd6."); q("update courses set color = ?, color_set = 1 where id = ?").run(col, id); }
  if (input?.hidden !== undefined) q("update courses set hidden = ? where id = ?").run(input.hidden ? 1 : 0, id);
  if (c.source === "manual") {
    if (input?.name !== undefined) { const n = text(input.name, 200); if (!n) throw fail(400, "Give the class a name."); q("update courses set name = ? where id = ?").run(n, id); }
    if (input?.code !== undefined) q("update courses set code = ? where id = ?").run(text(input.code, 80), id);
    if (input?.term !== undefined) q("update courses set term = ? where id = ?").run(text(input.term, 80), id);
    if (input?.termStart !== undefined) { const s = String(input.termStart ?? ""); if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw fail(400, "The first day of term is a date like 2026-08-24."); q("update courses set term_start = ? where id = ?").run(s || null, id); }
  } else if (["name", "code", "term", "termStart"].some((k) => input?.[k] !== undefined)) throw fail(409, "This class comes from Canvas: its name and term are changed there.");
  q("update courses set updated_at = ? where id = ?").run(iso(), id);
  return courseShape(courseRow(id)!);
}
export function removeCourse(id: string) {
  const c = courseRow(id);
  if (!c) throw fail(404, "That class isn't here any more.");
  if (c.source !== "manual") throw fail(409, "This class comes from Canvas, so it can't be removed here. Hide it instead.");
  if (Number((q("select count(*) n from assignments where course_id = ?").get(id) as Row).n)) throw fail(409, "This class still has assignments. Remove those first, or hide the class.");
  q("delete from courses where id = ?").run(id);
  return { ok: true, folder: c.folder };
}

// ── submit (token mode, the owner's, after a confirm step) ──
const MIME: Record<string, string> = {
  pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain", md: "text/markdown", rtf: "application/rtf", csv: "text/csv", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic",
  zip: "application/zip", mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", html: "text/html", json: "application/json", py: "text/x-python", odt: "application/vnd.oasis.opendocument.text", pages: "application/vnd.apple.pages", key: "application/vnd.apple.keynote",
};
const FINAL = "This is final on Canvas: once it's sent it can't be taken back from here.";
type Plan = { preview: SubmitPreview; a: Row; c: Row; abs: string[]; body: string; url: string };
function plan(id: string, input: any): Plan {
  const a = assignmentRow(id), c = courseRow(a.course_id)!, info = submitInfo(a, mode());
  if (!info.types.length) throw fail(409, info.note ?? "This one can't be submitted from here.");
  const type = info.types.find((t) => t === input?.type);
  if (!type) throw fail(400, `This assignment takes: ${info.types.map((t) => SUBMIT_LABEL[t]).join(", ")}.`);
  const allowed = json<string[]>(a.allowed_extensions, []), warnings: string[] = [], blocks: string[] = [];
  const out: SubmitPreview["files"] = [], abs: string[] = [], marks: string[] = [];
  let body = "", url = "";
  if (type === "online_upload") {
    const picked = [...new Set((Array.isArray(input?.files) ? input.files : []).map(String))] as string[];
    if (!picked.length) blocks.push("Pick at least one file from My work.");
    if (picked.length > 20) blocks.push("That's more than 20 files in one go.");
    for (const rel of picked.slice(0, 20)) {
      const real = fileAbs(id, "work", rel), st = statSync(real), ext = extOf(rel);
      const ok = !allowed.length || allowed.includes(ext);
      out.push({ name: basename(rel), rel, size: st.size, ext, allowed: ok });
      abs.push(real); marks.push(`${rel}:${st.size}:${Math.round(st.mtimeMs)}`);
      if (!ok) blocks.push(`${basename(rel)} is a .${ext || "?"} file. This assignment only takes ${allowed.map((e) => `.${e}`).join(", ")}.`);
      if (!st.size) blocks.push(`${basename(rel)} is empty.`);
    }
  } else if (type === "online_text_entry") {
    body = String(input?.body ?? "").replace(/\u0000/g, "").trim();
    if (!body) blocks.push("Write something to submit.");
    if (body.length > 200_000) blocks.push("That's too long to send as a text entry. Submit it as a file instead.");
  } else {
    url = String(input?.url ?? "").trim();
    let u: URL | null = null;
    try { u = new URL(url); } catch {}
    if (!u || (u.protocol !== "https:" && u.protocol !== "http:")) blocks.push("Type the whole web address, starting with https://");
    else url = u.href;
  }
  const attempt = (Number(a.attempt) || 0) + 1, now = nowMs();
  if (a.allowed_attempts && attempt > a.allowed_attempts) blocks.push(`Canvas allows ${a.allowed_attempts} attempt${a.allowed_attempts === 1 ? "" : "s"} for this one, and ${a.allowed_attempts === 1 ? "it has" : "they've all"} been used.`);
  if (a.gone_at) blocks.push("This assignment isn't in Canvas any more.");
  const late = !!a.due_at && Date.parse(a.due_at) < now;
  if (late) warnings.push(`The due date has passed (${dueLine(a)}): Canvas will mark this late.`);
  if (a.lock_at && Date.parse(a.lock_at) < now) warnings.push(`Canvas closed this assignment on ${fmtDue(a.lock_at, TZ)}. It may refuse the submission.`);
  else if (a.unlock_at && Date.parse(a.unlock_at) > now) warnings.push(`Canvas doesn't open this assignment until ${fmtDue(a.unlock_at, TZ)}. It may refuse the submission.`);
  else if (a.locked) warnings.push(`Canvas has this assignment locked${a.lock_note ? ` (${a.lock_note})` : ""}. It may refuse the submission.`);
  if (attempt > 1) warnings.push(`You've already submitted this (attempt ${attempt - 1}). This sends a new attempt; your instructor sees the newest one.`);
  const check = sha(JSON.stringify([id, type, marks, body, url, attempt]));
  return {
    a, c, abs, body, url,
    preview: { type, course: { name: c.name, code: c.code }, assignment: { name: a.name, dueAt: a.due_at, points: a.points }, files: out, text: type === "online_text_entry" ? { chars: body.length, words: body.split(/\s+/).filter(Boolean).length } : null,
      url: type === "online_url" ? url : null, attempt, attemptsAllowed: a.allowed_attempts, late, allowedExtensions: allowed, warnings, blocks, check, host: new URL(canvasBase()).host },
  };
}
/** The confirm step: exactly what would go where. Asks Canvas for the assignment as it is right now first. */
export async function submitPreview(id: string, input: any): Promise<SubmitPreview & { final: string }> {
  const a = assignmentRow(id);
  if (a.source === "canvas" && mode() === "token") await refreshOne(a).catch((e) => { if (e instanceof CanvasError && (e.kind === "auth" || e.kind === "host")) throw e; });
  return { ...plan(id, input).preview, final: FINAL };
}
async function refreshOne(a: Row) {
  const c = courseRow(a.course_id)!, cv = client();
  const fresh = await cv.get<Row>(`/api/v1/courses/${c.canvas_id}/assignments/${a.canvas_id}`, { "include[]": ["submission"] });
  const s = fresh?.submission && typeof fresh.submission === "object" ? fresh.submission : null;
  q("update assignments set due_at = ?, lock_at = ?, unlock_at = ?, locked = ?, allowed_attempts = ?, allowed_extensions = ?, submission_types = ?, attempt = coalesce(?, attempt), submitted_at = coalesce(?, submitted_at), sub_state = coalesce(?, sub_state) where id = ?")
    .run(when(fresh?.due_at), when(fresh?.lock_at), when(fresh?.unlock_at), fresh?.locked_for_user ? 1 : 0, Number(fresh?.allowed_attempts) > 0 ? Number(fresh.allowed_attempts) : null,
      JSON.stringify((Array.isArray(fresh?.allowed_extensions) ? fresh.allowed_extensions : []).map((x: unknown) => String(x).toLowerCase().replace(/^\./, ""))),
      JSON.stringify((Array.isArray(fresh?.submission_types) ? fresh.submission_types : []).map(String)), numOr(s?.attempt), when(s?.submitted_at), s?.workflow_state ? String(s.workflow_state) : null, a.id);
}
const sending = new Set<string>();
/** Send it. Needs `confirm: true` and the `check` from the confirm step, so what goes is exactly what was reviewed. */
export async function submit(id: string, input: any): Promise<{ ok: true; sent: SentRow; detail: AssignmentDetail }> {
  if (input?.confirm !== true) throw fail(400, "Review and confirm the submission first.");
  const p = plan(id, input);
  if (p.preview.blocks.length) throw fail(409, p.preview.blocks[0], { blocks: p.preview.blocks });
  if (String(input?.check ?? "") !== p.preview.check) throw fail(409, "Something changed since you reviewed this (a file was edited, or it was submitted elsewhere). Review it again.");
  if (sending.has(id)) throw fail(409, "This one is being submitted right now.");
  sending.add(id);
  const record = (ok: boolean, error: string | null, sentFiles: { name: string; size: number; canvasId?: string }[], conf: Row | null) => {
    const r = q("insert into sent (assignment_id, at, type, ok, attempt, files, error, confirmation) values (?,?,?,?,?,?,?,?)")
      .run(id, iso(), p.preview.type, ok ? 1 : 0, conf?.attempt ?? p.preview.attempt, JSON.stringify(sentFiles), error, conf ? JSON.stringify({ id: conf.id != null ? String(conf.id) : null, submittedAt: when(conf.submitted_at), url: typeof conf.preview_url === "string" ? conf.preview_url.split("?")[0] : p.a.url }) : null);
    return sentShape(q("select * from sent where id = ?").get(Number(r.lastInsertRowid)) as Row);
  };
  const sentFiles: { name: string; size: number; canvasId?: string }[] = [];
  try {
    const cv = client(), cid = String(p.c.canvas_id), aid = String(p.a.canvas_id), form: [string, string][] = [["submission[submission_type]", p.preview.type]];
    if (p.preview.type === "online_upload") {
      for (let i = 0; i < p.abs.length; i++) {
        const f = p.preview.files[i];
        const up = await cv.uploadForSubmission(cid, aid, { abs: p.abs[i], name: f.name, size: f.size, type: MIME[f.ext] ?? "application/octet-stream" });
        sentFiles.push({ name: f.name, size: f.size, canvasId: up.id });
        form.push(["submission[file_ids][]", up.id]);
      }
    } else if (p.preview.type === "online_text_entry") form.push(["submission[body]", textToHtml(p.body)]);
    else form.push(["submission[url]", p.url]);
    const conf = await cv.post<Row>(`/api/v1/courses/${cid}/assignments/${aid}/submissions`, form);
    const at = when(conf?.submitted_at) ?? iso();
    q("update assignments set sub_state = ?, submitted_at = ?, attempt = ?, late = ?, missing = 0, updated_at = ? where id = ?").run(String(conf?.workflow_state ?? "submitted"), at, numOr(conf?.attempt) ?? p.preview.attempt, conf?.late ? 1 : 0, iso(), id);
    const sent = record(true, null, sentFiles, conf ?? {});
    return { ok: true, sent, detail: detail(id) };
  } catch (e: any) {
    const canvasSaid = e instanceof CanvasError;
    // what Canvas refused, in plain words; the files that did upload aren't a submission until the last step works
    const msg = !canvasSaid ? `It wasn't submitted: ${e?.message ?? e}` : e.kind === "forbidden" ? `Canvas didn't accept it: you can't submit to this assignment right now (it may be closed, locked or out of attempts).${e.said ? ` Canvas said: “${e.said}”` : ""}`
      : e.kind === "missing" ? "Canvas didn't accept it: it couldn't find this assignment. It may have been removed." : e.kind === "auth" || e.kind === "network" || e.kind === "host" || e.kind === "rate" ? `It wasn't submitted. ${e.message}`
      : `Canvas didn't accept it.${e.said ? ` Canvas said: “${e.said}”` : ` (It answered ${e.status ?? "with an error"}.)`}`;
    const sent = record(false, msg, sentFiles, null);
    throw fail(canvasSaid ? e.code : 500, msg, { sent });
  } finally { sending.delete(id); }
}

// ── Settings → School ────────────────────────────────────
const bases = () => {
  const cur = S.root()?.abs;
  return [
    ...files.workspaces().filter((w) => w.exists && w.path !== cur).map((w) => ({ id: `ws:${w.name}`, label: w.name, path: w.path })),
    ...(features.on("projects") ? projects.list().map((p) => ({ id: `p:${p.id}`, label: `Project · ${p.name}`, path: p.path })) : []),
  ];
};
export function settings(): SchoolSettings {
  const saved = S.get(), st = saved.state ?? {}, root = rootInfo();
  const { abs: _abs, ...rootOut } = root;
  return {
    mode: mode(), tz: TZ,
    canvas: saved.canvas ? { host: new URL(saved.canvas.baseUrl).host, baseUrl: saved.canvas.baseUrl, user: S.token() ? saved.canvas.user : null, connectedAt: S.token() ? saved.canvas.connectedAt : null } : null,
    feed: saved.feed && S.feedUrl() ? { host: saved.feed.host, addedAt: saved.feed.addedAt, items: saved.feed.items } : null,
    root: { ...rootOut, pick: S.CONFIG_ROOT || !saved.root ? null : { base: saved.root.base, path: saved.root.path }, bases: S.CONFIG_ROOT ? [] : bases() },
    sync: S.syncOptions(), term: S.term(), notify: S.notifyOptions(),
    lastSyncAt: st.lastSyncAt ?? null, lastOkAt: st.lastOkAt ?? null, lastError: st.lastError ?? null, syncing: syncing(),
    log: (q("select * from sync_log order by id desc limit 8").all() as Row[]).map((r) => ({ at: r.at, ok: !!r.ok, mode: r.mode, note: r.note, took: Math.max(0, Date.parse(r.ended_at) - Date.parse(r.at)) })),
  };
}
function pickRoot(input: any) {
  if (S.CONFIG_ROOT) throw fail(409, "The School folder is set in this OS's config (school.root). Change it there.");
  const base = String(input?.base ?? ""), b = bases().find((x) => x.id === base);
  if (!b) throw fail(400, "Pick one of the folders listed.");
  const parts = String(input?.path ?? "").split("/").map((p) => p.trim()).filter(Boolean);
  if (parts.length > 6 || parts.some((p) => p !== safeName(p, 80, "") || p.startsWith("."))) throw fail(400, "Use plain folder names, like School or Documents/School.");
  const rel = parts.join("/");
  const wsId: files.WsId = base.startsWith("p:") ? (base as files.WsId) : files.workspaces().find((w) => `ws:${w.name}` === base)!.index;
  if (!isDir(b.path)) throw fail(503, `${b.label} isn't reachable — the share isn't mounted, or the folder was moved. Nothing was created.`);
  const { abs } = files.resolveIn(wsId, rel);
  const rule = files.folderRule(wsId, rel);
  if (rule) throw fail(400, rule);
  if (!existsSync(abs)) {
    if (!isDir(dirname(abs))) throw fail(400, `There's no ${parts.slice(0, -1).join("/") || "such"} folder in ${b.label}. Make it first, or pick one that exists.`);
    mkdirSync(abs); // one level, inside a folder that's really there
  } else if (!isDir(abs)) throw fail(400, "That's a file, not a folder.");
  S.set({ root: { base, path: rel, abs, label: rel ? `${b.label} / ${rel}` : b.label } });
  counted.clear();
}
export function saveSettings(input: any): SchoolSettings {
  if (input?.root) pickRoot(input.root);
  if (input?.sync && typeof input.sync === "object") {
    const cur = S.syncOptions(), s = input.sync;
    const n = (v: unknown, lo: number, hi: number, what: string, d: number) => { if (v === undefined) return d; const x = Math.round(Number(v)); if (!Number.isFinite(x) || x < lo || x > hi) throw fail(400, `${what} is ${lo}–${hi}`); return x; };
    S.set({ sync: { minutes: n(s.minutes, 5, 1440, "minutes between syncs", cur.minutes), attachments: typeof s.attachments === "boolean" ? s.attachments : cur.attachments, courseFiles: typeof s.courseFiles === "boolean" ? s.courseFiles : cur.courseFiles,
      maxFileMB: n(s.maxFileMB, 1, 2000, "the size limit per file (MB)", cur.maxFileMB), maxSyncMB: n(s.maxSyncMB, 1, 20000, "the size limit per sync (MB)", cur.maxSyncMB) } });
  }
  if (input?.term && typeof input.term === "object") {
    const start = String(input.term.start ?? "").trim();
    if (start && !/^\d{4}-\d{2}-\d{2}$/.test(start)) throw fail(400, "The first day of term is a date like 2026-08-24.");
    S.set({ term: { name: text(input.term.name, 60), start } });
  }
  if (input?.notify && typeof input.notify === "object") {
    const cur = S.notifyOptions(), v = input.notify;
    if (v.tomorrowAt !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v.tomorrowAt))) throw fail(400, "The time is HH:MM (24-hour), like 18:00.");
    S.set({ notify: { posted: typeof v.posted === "boolean" ? v.posted : cur.posted, tomorrow: typeof v.tomorrow === "boolean" ? v.tomorrow : cur.tomorrow, soon: typeof v.soon === "boolean" ? v.soon : cur.soon, graded: typeof v.graded === "boolean" ? v.graded : cur.graded, tomorrowAt: v.tomorrowAt ?? cur.tomorrowAt } });
  }
  return settings();
}
// Classes and assignments are known by Canvas's own ids, so what's here belongs to one Canvas address. Linking another
// one on top would mix two schools' ids up: it's refused, and says what to do.
function sameCanvas(origin: string) {
  const old = canvasBase();
  if (old && old !== origin && Number((q("select count(*) n from courses where source != 'manual'").get() as Row).n))
    throw fail(409, `School already holds classes from ${new URL(old).host}. It can't take another Canvas address on top of them: move data/school.sqlite and data/school.json out of the way (the folders and files stay) and link ${new URL(origin).host} fresh.`);
}
/** Does this address and token work? Says who it is; saves nothing. With no token given, tries the saved one. */
export async function testCanvas(input: any): Promise<{ ok: true; user: string; host: string }> {
  const origin = canvasOrigin(input?.baseUrl ?? canvasBase());
  const token = String(input?.token ?? "").trim() || (origin === canvasBase() ? S.token() : "");
  if (!token) throw fail(400, "Paste an access token (Canvas → Account → Settings → New Access Token).");
  if (/\s/.test(token) || token.length > 400) throw fail(400, "That doesn't look like a Canvas access token.");
  await assertPublic(origin);
  const me = await canvas(origin, token).get<Row>("/api/v1/users/self");
  if (!me || me.id == null) throw fail(502, `${new URL(origin).host} answered, but not the way Canvas does. Check the address.`);
  return { ok: true, user: text(me.name ?? me.short_name, 120) || "your account", host: new URL(origin).host };
}
export async function connectCanvas(input: any): Promise<SchoolSettings> {
  const origin = canvasOrigin(input?.baseUrl), token = String(input?.token ?? "").trim();
  if (!token) throw fail(400, "Paste an access token (Canvas → Account → Settings → New Access Token).");
  sameCanvas(origin);
  const who = await testCanvas({ baseUrl: origin, token });
  S.setSecrets({ token });
  S.set({ canvas: { baseUrl: origin, user: who.user, userId: null, connectedAt: iso() } });
  S.setState({ lastError: null });
  return settings();
}
/** Forget the token. Everything already fetched, and every folder and file, stays. */
export function disconnectCanvas(): SchoolSettings {
  S.setSecrets({ token: "" });
  const c = S.get().canvas;
  if (c) S.set({ canvas: { ...c, user: null, userId: null } });
  S.setState({ lastError: null });
  return settings();
}
export async function setFeed(input: any): Promise<SchoolSettings> {
  const base = input?.baseUrl ? canvasOrigin(input.baseUrl) : canvasBase() || null;
  const u = feedAddress(input?.url, base);
  sameCanvas(base ?? u.origin);
  await assertPublic(u.origin);
  const feed = fromCanvasFeed(parseIcs(await fetchFeed(u), TZ).events, TZ);
  if (input?.term) saveSettings({ term: input.term }); // the feed doesn't say when the term starts: week numbers come from this
  S.setSecrets({ feedUrl: u.href });
  S.set({ feed: { host: u.host, addedAt: iso(), items: feed.assignments.length + feed.events.length }, ...(base && !S.get().canvas ? { canvas: { baseUrl: base, user: null, userId: null, connectedAt: iso() } } : {}) });
  return settings();
}
export function removeFeed(): SchoolSettings { S.setSecrets({ feedUrl: "" }); S.set({ feed: null }); return settings(); }

// ── agents: read-only (GET /os/api/agent/school) ─────────
/** What's due and where its folder is, so an agent can help find things. Agents never submit, tick off or change anything. */
export function agentView() {
  const root = rootInfo(), now = nowMs();
  const courses = new Map((q("select * from courses where hidden = 0 and gone_at is null").all() as Row[]).map((c) => [c.id as string, c]));
  const due = (q("select * from assignments where gone_at is null order by due_at is null, due_at").all() as Row[])
    .filter((a) => courses.has(a.course_id)).map((a) => ({ a, s: shape(a, courses.get(a.course_id), root.online ? root.abs : null) }))
    .filter(({ s }) => !isDone(s.status) && (!s.dueAt || (Date.parse(s.dueAt) > now - 30 * 86_400_000 && Date.parse(s.dueAt) < now + 45 * 86_400_000)))
    .slice(0, 200).map(({ a, s }) => {
      const c = courses.get(a.course_id)!, dir = root.online && a.folder ? join(root.abs!, a.folder) : null;
      return { id: s.id, course: c.name, courseCode: c.code, name: s.name, dueAt: s.dueAt, due: s.dueAt ? `${fmtDue(s.dueAt, TZ, s.allDay)} (${timeLeft(s.dueAt, now)})` : NO_DUE, points: s.points, status: s.status, late: !!s.dueAt && Date.parse(s.dueAt) < now,
        submissionTypes: s.submissionTypes, week: s.week, folder: dir, fromCanvas: dir ? join(dir, materialsOf(a.source)) : null, myWork: dir ? join(dir, WORK) : null, url: s.url };
    });
  return {
    owner: OWNER, timezone: TZ, now: iso(now), mode: mode(), root: { path: root.path, online: root.online, message: root.message },
    courses: [...courses.values()].map((c) => ({ name: c.name, code: c.code, term: termNameOf(c), folder: root.online && c.folder ? join(root.abs!, c.folder) : null })),
    due,
    rules: `Read-only. ${OWNER}'s own files are in each assignment's "My work"; "From Canvas" is what the class handed out. Agents never submit, tick off or change anything here: only ${OWNER} does, from the OS.`,
  };
}
