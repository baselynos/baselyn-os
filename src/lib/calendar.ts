// Shared civil-date and wire contract. Date-only values are never parsed in the host timezone.
export const CALENDAR_TZ = "America/Los_Angeles";
export type CalendarEvent = {
  id: string;
  title: string;
  start: string;
  end?: string;
  allDay: boolean;
  completionKey?: string;
  priority?: "high" | "required";
  milestone?: "birthday";
  sourceId: string;
  sourceLabel: string;
  kind: "google-calendar" | "email" | "task" | "school-upload" | "os";
  category: "confirmed" | "deadline" | "optional" | "needs-review" | "reference";
  busy: boolean;
  description?: string;
  sourceUrl?: string;
};
export type CalendarSource = {
  id: string;
  label: string;
  kind: string;
  status: "connected" | "pending" | "error" | "uploaded" | "awaiting-upload";
  lastSyncAt?: string;
  detail?: string;
  itemCount?: number;
};
export type CalendarFeed = {
  generatedAt: string;
  timeZone: string;
  range: { from: string; to: string };
  events: CalendarEvent[];
  sources: CalendarSource[];
  errors: { sourceId: string; code: string; message: string }[];
  capabilities: { readOnly: true; googleWrites: false; mailScanned: false; emailMode: string };
};

export function civil(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= "1900-01-01" && v <= "2200-12-31" && Number.isFinite(Date.parse(v + "T12:00:00Z")) && new Date(v + "T12:00:00Z").toISOString().slice(0, 10) === v;
}
export function pacificDay(at: Date = new Date()): string {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: CALENDAR_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  return ["year", "month", "day"].map((k) => p.find((x) => x.type === k)!.value).join("-");
}
export const addDays = (v: string, n: number) => new Date(Date.parse(v + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
export function rangeOf(from: unknown, to: unknown) {
  if (!civil(from) || !civil(to) || from < "2000-01-01" || to > "2101-01-01") throw Error("Use valid civil dates (YYYY-MM-DD), years 2000–2100.");
  const days = (Date.parse(to) - Date.parse(from)) / 86400000;
  if (days < 1 || days > 93) throw Error("Use a forward range of 1–93 days (end exclusive).");
  return { from, to };
}
export function pacificMidnight(day: string): string {
  if (!civil(day)) throw Error("Invalid date");
  let t = Date.parse(day + "T00:00:00Z");
  for (let i = 0; i < 3; i++) {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: CALENDAR_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t));
    const g = (k: string) => p.find((x) => x.type === k)!.value;
    const local = Date.parse(`${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}:${g("second")}Z`);
    t += Date.parse(day + "T00:00:00Z") - local;
  }
  return new Date(t).toISOString();
}
export function eventOn(e: CalendarEvent, day: string) {
  if (e.allDay) return e.start <= day && (e.end ? e.end > day : e.start === day);
  const lo = Date.parse(pacificMidnight(day)), hi = Date.parse(pacificMidnight(addDays(day, 1)));
  const start = Date.parse(e.start), end = e.end ? Date.parse(e.end) : start;
  return start < hi && (end > lo || start >= lo);
}
/** The last day it's on, by eventOn's rule: what ends at midnight isn't on the day that starts then. */
export function lastDayOf(e: CalendarEvent) {
  if (e.allDay) return e.end ? addDays(e.end, -1) : e.start;
  const start = Date.parse(e.start), end = e.end ? Date.parse(e.end) : start;
  return pacificDay(new Date(Math.max(start, end - 1)));
}
export const isCalendarPriority = (e: CalendarEvent) => e.priority === "required" || e.priority === "high";
export const isCalendarRequired = (e: CalendarEvent) => e.priority === "required";
export const isCalendarBirthday = (e: CalendarEvent) => e.milestone === "birthday";
/** Something due whose time has passed and that isn't ticked off (an appointment that's over isn't late). */
export function isCalendarLate(e: CalendarEvent, done: boolean, today: string, now: number) {
  if (done || e.category !== "deadline") return false;
  return e.allDay ? (e.end ? e.end <= today : e.start < today) : Date.parse(e.end ?? e.start) < now;
}
/** On every day of a break or a term: a day's own things go before it. */
const isCalendarLong = (e: CalendarEvent) => e.allDay && !!e.end && e.end > addDays(e.start, 3);
/** A day's things in the order they're read: what matters most, all day, then by the clock (a break or a term last). */
export function dayOrder(events: CalendarEvent[]) {
  const at = (e: CalendarEvent) => (e.allDay ? 0 : Date.parse(e.start)); // (never as text: one calendar writes its times in UTC, another with an offset)
  return calendarPriority([...events].sort((a, b) => Number(isCalendarLong(a)) - Number(isCalendarLong(b)) || Number(b.allDay) - Number(a.allDay) || at(a) - at(b)));
}
/** How many of a day's things its cell names when it has `room` lines, at most three: the "+2" for the rest takes a line too. */
export function namedInCell(count: number, room: number) {
  const most = Math.max(0, Math.min(3, room));
  return count <= most ? count : Math.min(3, Math.max(0, room - 1));
}
export function calendarPriority(events: CalendarEvent[]) {
  return [...events].sort((a, b) => Number(isCalendarPriority(b)) - Number(isCalendarPriority(a)) || Number(isCalendarBirthday(b)) - Number(isCalendarBirthday(a)));
}
export function inWindow(e: CalendarEvent, r: { from: string; to: string }) {
  if (e.allDay) return e.start < r.to && (e.end ? e.end > r.from : e.start >= r.from);
  const start = Date.parse(e.start), end = e.end ? Date.parse(e.end) : start;
  return start < Date.parse(pacificMidnight(r.to)) && (end > Date.parse(pacificMidnight(r.from)) || start >= Date.parse(pacificMidnight(r.from)));
}
export function monthCells(day: string) {
  const first = day.slice(0, 7) + "-01";
  const date = new Date(first + "T12:00:00Z");
  const week = date.getUTCDay();
  date.setUTCMonth(date.getUTCMonth() + 1);
  const days = (date.getTime() - Date.parse(first + "T12:00:00Z")) / 86400000;
  const start = addDays(first, -week);
  return Array.from({ length: Math.ceil((week + days) / 7) * 7 }, (_, i) => addDays(start, i));
}
export function calendarNav<T extends string>(top: T[], bottom: T[], calendar: T, home: T, crew: T) {
  if (top.includes(calendar) || bottom.includes(calendar)) return { top, bottom };
  const next = [...top];
  const h = next.indexOf(home), c = next.indexOf(crew);
  next.splice(h >= 0 ? h + 1 : c >= 0 ? c : 0, 0, calendar);
  return { top: next, bottom };
}
