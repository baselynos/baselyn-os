// The Canvas calendar feed (Canvas → Calendar → Calendar Feed): an .ics file with every dated thing in the student's
// courses. It's the way in without an access token: due dates and events, nothing else (no files, no submission state).
// Pure parsing, no network and no disk. What Canvas writes:
//   UID:event-assignment-<id> (or -override-<id>) · event-calendar-event-<id>
//   SUMMARY:<title> [<course code>]
//   URL:https://<host>/calendar?include_contexts=course_<id>&month=..&year=..#assignment_<id>
//   DTSTART;VALUE=DATE:20260928 (an assignment due at the end of that day) or DTSTART:20261002T170000Z
import { zoned } from "../src/lib/when.ts";

export type IcsEvent = {
  uid: string; summary: string; description: string; location: string; url: string;
  start: string | null; end: string | null; allDay: boolean; date: string | null; // date: "YYYY-MM-DD" when it's an all-day one
};

const unescape = (v: string) => v.replace(/\\([nN,;\\])/g, (_m, c: string) => (c === "n" || c === "N" ? "\n" : c));
const validZone = (tz: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

function when(value: string, params: Record<string, string>, tz: string): { at: string | null; date: string | null } {
  const v = value.trim();
  let m = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return { at: null, date: `${m[1]}-${m[2]}-${m[3]}` };
  m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!m) return { at: null, date: null };
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  if (m[7]) return { at: new Date(Date.UTC(y, mo - 1, d, h, mi, s)).toISOString(), date: null };
  const zone = params.TZID && validZone(params.TZID) ? params.TZID : tz; // a floating time is the owner's wall clock
  return { at: zoned(y, mo, d, h, mi, zone).toISOString(), date: null };
}

/** Every VEVENT in the file. Lines are unfolded, text is unescaped; anything that isn't an event is ignored. */
export function parseIcs(text: string, tz: string): { name: string; events: IcsEvent[] } {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const events: IcsEvent[] = [];
  let cur: Record<string, { value: string; params: Record<string, string> }> | null = null, name = "", depth = 0;
  for (const raw of lines) {
    if (!raw) continue;
    // NAME;PARAM=x;PARAM="y:z":VALUE — the first colon outside quotes ends the name and its parameters
    let cut = -1, q = false;
    for (let i = 0; i < raw.length; i++) { const c = raw[i]; if (c === '"') q = !q; else if (c === ":" && !q) { cut = i; break; } }
    if (cut < 0) continue;
    const [prop, ...ps] = raw.slice(0, cut).split(";");
    const key = prop.toUpperCase(), value = raw.slice(cut + 1);
    if (key === "BEGIN") { if (value.toUpperCase() === "VEVENT" && !cur) cur = {}; else if (cur) depth++; continue; } // a VALARM inside an event isn't the event
    if (key === "END") {
      if (cur && depth) { depth--; continue; }
      if (value.toUpperCase() === "VEVENT" && cur) {
        const g = (k: string) => cur![k]?.value ?? "";
        const s = cur.DTSTART ? when(cur.DTSTART.value, cur.DTSTART.params, tz) : { at: null, date: null };
        const e = cur.DTEND ? when(cur.DTEND.value, cur.DTEND.params, tz) : { at: null, date: null };
        if (g("UID") && (s.at || s.date)) events.push({
          uid: g("UID").trim(), summary: unescape(g("SUMMARY")).trim(), description: unescape(g("DESCRIPTION")).trim(), location: unescape(g("LOCATION")).trim(),
          url: g("URL").trim(), start: s.at, end: e.at, allDay: !!s.date, date: s.date,
        });
        cur = null;
      }
      continue;
    }
    if (!cur) { if (key === "X-WR-CALNAME") name = unescape(value).trim(); continue; }
    if (depth || key in cur) continue;
    const params: Record<string, string> = {};
    for (const p of ps) { const i = p.indexOf("="); if (i > 0) params[p.slice(0, i).toUpperCase()] = p.slice(i + 1).replace(/^"|"$/g, ""); }
    cur[key] = { value, params };
  }
  return { name, events };
}

export type FeedCourse = { canvasId: string; code: string };
export type FeedAssignment = { canvasId: string; courseCanvasId: string | null; name: string; dueAt: string; allDay: boolean; description: string; url: string };
export type FeedEvent = { key: string; courseCanvasId: string | null; title: string; startAt: string; endAt: string | null; allDay: boolean; location: string; url: string; description: string };

/** A Canvas feed → the courses it mentions, its assignments (with their due dates) and its calendar events. */
export function fromCanvasFeed(events: IcsEvent[], tz: string): { courses: FeedCourse[]; assignments: FeedAssignment[]; events: FeedEvent[] } {
  const courses = new Map<string, FeedCourse>(), assignments = new Map<string, FeedAssignment>(), out: FeedEvent[] = [];
  for (const e of events) {
    const course = e.url.match(/[?&]include_contexts=course_(\d+)/)?.[1] ?? null;
    const tag = e.summary.match(/\s*\[([^\]]{1,80})\]\s*$/);
    const title = (tag ? e.summary.slice(0, tag.index) : e.summary).trim() || "Untitled";
    if (course && !courses.has(course)) courses.set(course, { canvasId: course, code: tag?.[1].trim() ?? "" });
    else if (course && tag && !courses.get(course)!.code) courses.get(course)!.code = tag[1].trim();
    // an all-day one is due at the end of that day, on the owner's clock
    const [y, m, d] = (e.date ?? "").split("-").map(Number);
    const startAt = e.start ?? zoned(y, m, d, 23, 59, tz).toISOString();
    const aid = e.url.match(/#assignment_(\d+)/)?.[1] ?? e.uid.match(/^event-assignment-(\d+)$/)?.[1] ?? null;
    if (aid) {
      if (!assignments.has(aid)) assignments.set(aid, { canvasId: aid, courseCanvasId: course, name: title, dueAt: startAt, allDay: e.allDay, description: e.description, url: e.url });
      continue;
    }
    out.push({
      key: e.uid.slice(0, 200), courseCanvasId: course, title, startAt: e.start ?? zoned(y, m, d, 0, 0, tz).toISOString(), endAt: e.end && e.end !== e.start ? e.end : null,
      allDay: e.allDay, location: e.location, url: e.url, description: e.description,
    });
  }
  return { courses: [...courses.values()], assignments: [...assignments.values()], events: out };
}
