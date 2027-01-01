// The Calendar's rules, for the server and the page: which days a dated thing is on, what goes first, and how a month is
// laid out. A day is YYYY-MM-DD on the owner's clock (lib/when.ts); a time is an ISO instant that carries its zone.
import { dayKey, shiftDay, weekday } from "./when.ts";

/** What a date asks of the owner, and how the page says it. */
export const CATEGORY = { confirmed: "Confirmed", deadline: "Due", optional: "Optional", "needs-review": "Needs your review", reference: "For reference" } as const;
export type Category = keyof typeof CATEGORY;

export type CalendarEvent = {
  id: string; sourceId: string; sourceLabel: string;
  title: string; description?: string; sourceUrl?: string;
  /** All day: a day, and `end` is the day after its last. Otherwise an instant. */
  start: string; end?: string; allDay: boolean;
  category: Category; busy: boolean;
  priority?: "high" | "required"; milestone?: "birthday";
  /** What a tick is kept under (server/calendar-checkoffs.ts); without one it can't be ticked. */
  completionKey?: string;
};
/** One calendar this is made of. An add-on's feed can have states of its own: anything but these two is fine to show. */
export type CalendarSource = { id: string; label: string; status: "connected" | "off" | "error" | (string & {}); detail?: string; lastSyncAt?: string; itemCount?: number };
export type CalendarRange = { from: string; to: string }; // `to` is the day after the last
export type CalendarPart = { sources: CalendarSource[]; events: CalendarEvent[]; errors: { sourceId: string; message: string }[] };
export type CalendarFeed = CalendarPart & { generatedAt: string; timeZone: string; range: CalendarRange };

// ── days ──
export const FIRST_DAY = "2000-01-01", LAST_DAY = "2100-12-31", MOST_DAYS = 93;
/** A day there is: 2026-02-30 isn't one. */
export const isDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(+t) && t.toISOString().startsWith(v);
};
export const inYears = (day: string) => day >= FIRST_DAY && day <= LAST_DAY;
/** The first of the month `n` months from this day's. */
export const monthStart = (day: string, n = 0) => { const [y, m] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };

/** The range someone asked for, or null when it isn't one this answers: two real days, in order, three months at most. */
export function asRange(from: unknown, to: unknown): CalendarRange | null {
  if (!isDay(from) || !isDay(to) || from >= to) return null;
  return inYears(from) && inYears(shiftDay(to, -1)) && to <= shiftDay(from, MOST_DAYS) ? { from, to } : null;
}

/** Which one it is, on a page: something that comes back every week has one id, and a start for each time. */
export const whichOne = (e: CalendarEvent) => e.completionKey ?? [e.sourceId, e.id, e.start].join("/");

// ── which days it's on ──
export type Days = { first: string; last: string };
const known = new WeakMap<object, Days>(); // (a month asks each date about 42 days)
/** The first and last day something is on. What ends at midnight isn't on the day that starts then. */
export function daysOf(e: Pick<CalendarEvent, "start" | "end" | "allDay">): Days {
  const had = known.get(e);
  if (had) return had;
  const began = Date.parse(e.start), days = e.allDay
    ? { first: e.start, last: e.end ? shiftDay(e.end, -1) : e.start }
    : { first: dayKey(began), last: dayKey(Math.max(began, (e.end ? Date.parse(e.end) : began) - 1)) };
  known.set(e, days);
  return days;
}
export const isOn = (e: CalendarEvent, day: string) => { const { first, last } = daysOf(e); return first <= day && day <= last; };
export const inRange = (e: CalendarEvent, r: CalendarRange) => { const { first, last } = daysOf(e); return first < r.to && last >= r.from; };

// ── what goes first ──
export const isImportant = (e: CalendarEvent) => !!e.priority;
export const isBirthday = (e: CalendarEvent) => e.milestone === "birthday";
/** Due, past its time and not ticked. An appointment that's over isn't late. */
export const isLate = (e: CalendarEvent, done: boolean, today: string, now: number) =>
  e.category === "deadline" && !done && (e.allDay ? daysOf(e).last < today : Date.parse(e.end ?? e.start) < now);

const LONG = 4; // days: a break or a term, on every day of the month, so a day's own things go above it
const place = (e: CalendarEvent) => {
  const { first, last } = daysOf(e);
  return [isImportant(e) ? 0 : isBirthday(e) ? 1 : 2, e.allDay && last >= shiftDay(first, LONG - 1) ? 1 : 0, e.allDay ? 0 : 1, e.allDay ? 0 : Date.parse(e.start)];
};
/** A day's things in the order they're read: what matters, all day, by the clock, and a break or a term last. */
export function inDayOrder(events: readonly CalendarEvent[]): CalendarEvent[] {
  return events.map((e) => ({ e, at: place(e) })).sort((a, b) => a.at.reduce((d, n, i) => d || n - b.at[i], 0)).map((x) => x.e);
}

// ── the month ──
/** Whole weeks, Sunday first, with every day of this day's month in them. */
export function monthGrid(day: string): string[] {
  const first = monthStart(day), next = monthStart(day, 1), days: string[] = [];
  for (let at = shiftDay(first, -weekday(first)); at < next || weekday(at) !== 0; at = shiftDay(at, 1)) days.push(at);
  return days;
}
/** How many of a day's `count` things its cell names in `room` lines: three at most, and "+2" for the rest needs a line. */
export function namesThatFit(count: number, room: number) {
  const lines = Math.min(3, Math.max(0, room));
  if (count <= lines) return count;
  return room > 3 ? 3 : Math.max(0, lines - 1);
}
