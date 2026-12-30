// School: what the server (server/school*.ts) and the UI (views/school) share. Pure: no DOM, no Node, so both sides and
// the tests import it. Weeks, folder names and "what's due when" are worked out here once, in the instance's time zone,
// so the folder on disk, the list on screen and the notification all agree.
import { partsIn } from "./when.ts";

export type SchoolMode = "token" | "feed" | "manual" | "none";
export type Source = "canvas" | "feed" | "manual";
// where an assignment stands: Canvas's word when there is one (submitted, graded, excused), else what the folder and the
// owner say (files in My work = in progress, ticked off here = done)
export type Status = "not-started" | "in-progress" | "submitted" | "graded" | "done" | "excused";
export type Bucket = "today" | "week" | "upcoming" | "overdue" | "done";
export type SchoolFile = {
  name: string; rel: string; size: number; mtime: string; dir?: boolean;
  // its address in the Files view (the School workspace), when Files can reach it
  files: { ws: number; path: string } | null;
};
export type Course = {
  id: string; source: Source; name: string; code: string; term: string; termStart: string | null; color: string;
  folder: string | null; score: number | null; grade: string | null; url: string | null; hidden: boolean;
};
export type Assignment = {
  id: string; courseId: string; source: Source; name: string; dueAt: string | null; allDay: boolean; points: number | null;
  submissionTypes: string[]; status: Status; submittedAt: string | null; score: number | null; grade: string | null;
  late: boolean; missing: boolean; doneAt: string | null; workFiles: number;
  folder: string | null; week: string | null; movedFrom: string | null; // movedFrom: the due date its folder was filed under, when it has moved since
  url: string | null; locked: boolean; gone: boolean;
};
export type SchoolEvent = { id: string; courseId: string | null; kind: "event" | "todo"; title: string; startAt: string; endAt: string | null; allDay: boolean; location: string; url: string | null };
export type SchoolRoot = { set: boolean; online: boolean; label: string; path: string | null; from: "config" | "picked" | null; message: string | null; ws: number | null };
export type SchoolOverview = {
  mode: SchoolMode; tz: string; now: string;
  canvas: { host: string; user: string | null } | null; feed: { host: string } | null;
  root: SchoolRoot; syncing: boolean; lastSyncAt: string | null; lastOkAt: string | null; lastError: string | null; nextSyncAt: string | null;
  courses: Course[]; assignments: Assignment[]; events: SchoolEvent[];
};
export type SubmitType = "online_upload" | "online_text_entry" | "online_url";
export const SUBMIT_TYPES: SubmitType[] = ["online_upload", "online_text_entry", "online_url"];
export const SUBMIT_LABEL: Record<string, string> = {
  online_upload: "File upload", online_text_entry: "Text entry", online_url: "Website link", online_quiz: "Quiz", external_tool: "External tool",
  on_paper: "On paper", discussion_topic: "Discussion", media_recording: "Media recording", student_annotation: "Annotation", none: "No submission", not_graded: "Not graded",
};
export type AssignmentDetail = {
  assignment: Assignment; course: Course; tz: string; description: string; notes: string; rubric: RubricRow[];
  allowedExtensions: string[]; allowedAttempts: number | null; attempt: number | null; lockAt: string | null; unlockAt: string | null;
  folderAbs: string | null; folderFiles: { ws: number; path: string } | null; materials: string; // materials: the folder the class's files are in ("From Canvas")
  fromCanvas: SchoolFile[]; myWork: SchoolFile[]; skipped: { name: string; note: string }[];
  canSubmit: SubmitType[]; submitNote: string | null; // why it can't be handed in from here, when it can't
  submissions: SentRow[];
};
export type RubricRow = { description: string; long: string; points: number | null; ratings: { description: string; points: number | null }[] };
export type SentRow = { id: number; at: string; type: string; ok: boolean; attempt: number | null; files: { name: string; size: number }[]; error: string | null; confirmation: { id: string | null; submittedAt: string | null; url: string | null } | null };
export type SubmitPreview = {
  type: SubmitType; course: { name: string; code: string }; assignment: { name: string; dueAt: string | null; points: number | null };
  files: { name: string; rel: string; size: number; ext: string; allowed: boolean }[]; text: { chars: number; words: number } | null; url: string | null;
  attempt: number; attemptsAllowed: number | null; late: boolean; allowedExtensions: string[];
  warnings: string[]; blocks: string[]; check: string; host: string;
};
export type SchoolSettings = {
  mode: SchoolMode; canvas: { host: string; baseUrl: string; user: string | null; connectedAt: string | null } | null;
  feed: { host: string; addedAt: string | null; items: number | null } | null;
  root: SchoolRoot & { pick: { base: string; path: string } | null; bases: { id: string; label: string; path: string }[] };
  sync: SyncOptions; term: { name: string; start: string }; notify: NotifyOptions; tz: string;
  lastSyncAt: string | null; lastOkAt: string | null; lastError: string | null; syncing: boolean;
  log: { at: string; ok: boolean; mode: string; note: string; took: number }[];
};
export type SyncOptions = { minutes: number; attachments: boolean; courseFiles: boolean; maxFileMB: number; maxSyncMB: number };
export type NotifyOptions = { posted: boolean; tomorrow: boolean; soon: boolean; graded: boolean; tomorrowAt: string };
export const SYNC_DEFAULTS: SyncOptions = { minutes: 30, attachments: true, courseFiles: false, maxFileMB: 50, maxSyncMB: 500 };
export const NOTIFY_DEFAULTS: NotifyOptions = { posted: true, tomorrow: true, soon: true, graded: true, tomorrowAt: "18:00" };
export const COURSE_COLORS = ["#5b7bd6", "#3fa37a", "#d9734a", "#c97fb0", "#8a7fd6", "#46a6b8", "#b8a04a", "#d1594e"];

// ── Weeks (Monday–Sunday, counted from the week the term starts in) ──
export type Ymd = { y: number; m: number; d: number };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const utc = (p: Ymd) => Date.UTC(p.y, p.m - 1, p.d);
const fromUtc = (ms: number): Ymd => { const x = new Date(ms); return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() }; };
const z2 = (n: number) => String(n).padStart(2, "0");
export const ymdKey = (p: Ymd) => `${p.y}-${z2(p.m)}-${z2(p.d)}`;
/** The calendar day in `tz`: of an instant, or of a plain "YYYY-MM-DD" (which is that day wherever you are). */
export function ymdOf(t: string | number | Date, tz: string): Ymd | null {
  if (typeof t === "string") {
    const m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return { y: +m[1], m: +m[2], d: +m[3] };
  }
  const at = new Date(t);
  if (isNaN(+at)) return null;
  const p = partsIn(at, tz);
  return { y: p.y, m: p.m, d: p.d };
}
export const addDays = (p: Ymd, n: number) => fromUtc(utc(p) + n * 86_400_000); // calendar days, so a DST change never shifts it
/** The Monday of the Monday–Sunday week this day is in. */
export const mondayOf = (p: Ymd) => addDays(p, -((new Date(utc(p)).getUTCDay() + 6) % 7));
const short = (p: Ymd) => `${MONTHS[p.m - 1]} ${p.d}`;
/** The day a term starts. Canvas gives an instant (midnight where the school is), so the day is the one whose midnight
 *  is nearest: a school one time zone to the east doesn't start "the evening before". A plain YYYY-MM-DD is that day. */
export function termDay(start: string | null | undefined, tz: string): Ymd | null {
  if (!start) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(start)) return ymdOf(start, tz);
  const t = Date.parse(start);
  return Number.isFinite(t) ? ymdOf(t + 12 * 3_600_000, tz) : null;
}
export type Week = { n: number | null; monday: Ymd; sunday: Ymd; label: string };
/** The week a due date falls in. `termStart` (an instant or a YYYY-MM-DD) makes it "Week 05 (Sep 28 – Oct 4)"; with no
 *  term start there's no number: "Week of Sep 28 – Oct 4". Before the term's first week: "Before week 1 (…)". */
export function weekOf(due: string | number | Date, termStart: string | null | undefined, tz: string): Week | null {
  const day = ymdOf(due, tz);
  if (!day) return null;
  const monday = mondayOf(day), sunday = addDays(monday, 6);
  const range = `${short(monday)} – ${short(sunday)}`;
  const start = termDay(termStart, tz);
  if (!start) return { n: null, monday, sunday, label: `Week of ${range}` };
  const n = Math.round((utc(monday) - utc(mondayOf(start))) / (7 * 86_400_000)) + 1;
  return { n, monday, sunday, label: n < 1 ? `Before week 1 (${range})` : `Week ${z2(n)} (${range})` };
}
export const NO_DUE = "No due date";
/** "Fall 2026": what a term is called when Canvas doesn't name it and Settings doesn't either. */
export function seasonOf(t: string | number | Date | null | undefined, tz: string): string | null {
  const p = t ? ymdOf(t, tz) : null;
  if (!p) return null;
  return `${p.m <= 4 ? "Spring" : p.m <= 7 ? "Summer" : "Fall"} ${p.y}`;
}

// ── Names a folder can have ──
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
/** A title → a folder or file name every disk takes: no slashes, colons or control characters, no leading or trailing
 *  dots or spaces, never "." or "..", never longer than `max`. Nothing left: `fallback`. */
export function safeName(title: unknown, max = 80, fallback = "Untitled") {
  let s = String(title ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202f\ufeff]+/g, " ").replace(/[/\\:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/^[.\s]+|[.\s]+$/g, "");
  if (s.length > max) s = s.slice(0, max).replace(/[.\s]+$/g, "");
  if (!s) return fallback;
  return RESERVED.test(s) ? `${s}_` : s;
}
/** "BIO 110 — Intro to Biology"; just the name when it already says the code (or there isn't one). */
export function courseFolderName(code: string, name: string) {
  const c = safeName(code, 40, ""), n = safeName(name, 70, "");
  if (!c || !n) return safeName(n || c, 80, "Course");
  return n.toLowerCase().includes(c.toLowerCase()) ? n : safeName(`${c} — ${n}`, 110);
}

// ── What's due when ──
export const isDone = (s: Status) => s === "submitted" || s === "graded" || s === "done" || s === "excused";
/** Which list an assignment is on right now. Today's are also "this week"; one with no due date is "upcoming". */
export function bucketOf(a: { status: Status; dueAt: string | null }, now: number, tz: string): Bucket {
  if (isDone(a.status)) return "done";
  if (!a.dueAt) return "upcoming";
  const due = Date.parse(a.dueAt);
  if (due < now) return "overdue";
  const today = ymdOf(now, tz)!, day = ymdOf(a.dueAt, tz)!;
  if (ymdKey(day) === ymdKey(today)) return "today";
  return utc(day) <= utc(addDays(mondayOf(today), 6)) ? "week" : "upcoming";
}
export const inBucket = (b: Bucket, want: Bucket) => b === want || (want === "week" && b === "today");
/** "in 2d 4h" · "in 3h 20m" · "in 45m" · "2d late". */
export function timeLeft(dueAt: string | null, now: number): string {
  if (!dueAt) return "";
  const ms = Date.parse(dueAt) - now, m = Math.floor(Math.abs(ms) / 60_000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
  const span = d ? (d >= 7 || !h ? `${d}d` : `${d}d ${h}h`) : h ? (m % 60 ? `${h}h ${m % 60}m` : `${h}h`) : `${Math.max(1, m)}m`;
  return ms < 0 ? `${span} late` : `in ${span}`;
}
/** "Fri, Oct 2, 11:59 PM" in the instance's zone (an all-day one has no time). */
export function fmtDue(dueAt: string | null, tz: string, allDay = false): string {
  if (!dueAt) return "No due date";
  const at = new Date(dueAt);
  const day = at.toLocaleDateString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" });
  return allDay ? day : `${day}, ${at.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" })}`;
}
export const STATUS_LABEL: Record<Status, string> = { "not-started": "Not started", "in-progress": "In progress", submitted: "Submitted", graded: "Graded", done: "Done", excused: "Excused" };
export const fmtScore = (a: { score: number | null; grade: string | null; points: number | null }) =>
  a.score !== null ? `${+a.score.toFixed(2)}${a.points !== null ? ` / ${+a.points.toFixed(2)}` : ""}` : a.grade ?? "";
export const extOf = (name: string) => (name.match(/\.([A-Za-z0-9]{1,12})$/)?.[1] ?? "").toLowerCase();
