// The Calendar's reader: dates from wherever the OS keeps them, put together for one range. It only reads, for the owner.
//   · a DateSource is a list of dated things (a to-do with a due date, a ship date). The OS's own are in
//     server/calendar-dates.ts; an add-on gives its own with `calendar` (server/addon-kit.ts).
//   · a DateFeed is a calendar an add-on reads by itself (another service's, say), with its own sources and its own word
//     on what it couldn't read: `calendarFeed` there.
// One that fails is named in the answer and the rest still come. Why it failed is never in the answer (a path or a
// provider's words could be).
import { createHash } from "node:crypto";
import { CATEGORY, inRange, isDay, type CalendarEvent, type CalendarFeed, type CalendarPart, type CalendarRange, type CalendarSource, type Category } from "../src/lib/calendar.ts";
import { INSTANT } from "../src/lib/family.ts";
import { TZ } from "../src/lib/when.ts";
import { calendarCheckoffKey } from "./calendar-checkoffs.ts";

/** A dated thing as its source has it. `start`: a day, or an instant with its zone. */
export type DatedRow = { id: string; title: string; start: string | null | undefined; end?: string | null; allDay?: boolean; category?: string; busy?: boolean; priority?: string; milestone?: string; description?: string | null; sourceUrl?: string | null };
export type DateSource = { id: string; label: string; enabled: boolean; detail?: string; read: () => Promise<DatedRow[]> | DatedRow[] };
export type DateFeed = { id: string; label: string; read: (range: CalendarRange) => Promise<CalendarPart> };

const MAX = { title: 500, words: 1500, url: 2048, from: 5000 };
const WAIT = 30_000; // the longest one source may take; it's named as not read, and the rest are shown
const line = (v: unknown, most: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, most) : "");
const webPage = (v: unknown) => {
  if (typeof v !== "string" || v.length > MAX.url || !URL.canParse(v)) return undefined;
  const url = new URL(v);
  return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
};

/** A start or an end that's really one: a day, or an instant with its zone, and on a day there is. */
const isWhen = (v: unknown, allDay: boolean): v is string => allDay ? isDay(v) : typeof v === "string" && INSTANT.test(v) && isDay(v.slice(0, 10)) && !Number.isNaN(Date.parse(v));
/** One row as the page shows it, or null for a row without a real date (never a guess at one). */
export function datedEvent(row: DatedRow, source: Pick<CalendarSource, "id" | "label">): CalendarEvent | null {
  const allDay = !!row.allDay;
  if (!row.id || !isWhen(row.start, allDay)) return null;
  const end = row.end ?? undefined;
  if (end !== undefined && (!isWhen(end, allDay) || Date.parse(end) <= Date.parse(row.start))) return null;
  const category = (Object.hasOwn(CATEGORY, row.category ?? "") ? row.category : "needs-review") as Category;
  const event: CalendarEvent = {
    // (made from the source's own id, and never changed: ticks already saved are kept under it)
    id: createHash("sha256").update(`${source.id}\0${row.id}`).digest("hex").slice(0, 32),
    sourceId: source.id, sourceLabel: source.label, title: line(row.title, MAX.title) || "Untitled",
    start: row.start, ...(end && { end }), allDay, category, busy: category === "confirmed" && !!row.busy,
    ...((row.priority === "high" || row.priority === "required") && { priority: row.priority }),
    ...(row.milestone === "birthday" && { milestone: "birthday" as const }),
    description: line(row.description, MAX.words) || undefined, sourceUrl: webPage(row.sourceUrl),
  };
  return { ...event, completionKey: calendarCheckoffKey(event) };
}

async function fromSource(source: DateSource, range: CalendarRange): Promise<CalendarPart> {
  const about: CalendarSource = { id: source.id, label: source.label, status: "off", ...(source.detail && { detail: source.detail }) };
  if (!source.enabled) return { sources: [about], events: [], errors: [] };
  const rows = await source.read();
  if (rows.length > MAX.from) throw new Error("too many dates");
  const events = rows.flatMap((row) => datedEvent(row, source) ?? []).filter((e) => inRange(e, range));
  return { sources: [{ ...about, status: "connected", lastSyncAt: new Date().toISOString() }], events, errors: [] };
}

async function fromFeed(feed: DateFeed, range: CalendarRange): Promise<CalendarPart> {
  const { sources, events, errors } = await feed.read(range);
  return { sources: [...sources], errors: [...errors], events: events.filter((e) => isWhen(e.start, e.allDay) && (e.end === undefined || isWhen(e.end, e.allDay)) && inRange(e, range)) };
}
function inTime<T>(read: Promise<T>, most: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([read, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("too slow")), most); })]).finally(() => clearTimeout(timer));
}

/** Everything dated in the range, earliest first. `sources` and `feeds` are read at the same time. */
export async function readCalendar(range: CalendarRange, sources: readonly DateSource[], feeds: readonly DateFeed[] = [], wait = WAIT): Promise<CalendarFeed> {
  const asks = [...sources.map((s) => ({ of: s, read: () => fromSource(s, range) })), ...feeds.map((f) => ({ of: f, read: () => fromFeed(f, range) }))];
  const parts = await Promise.all(asks.map(async ({ of, read }): Promise<CalendarPart> => {
    try { return await inTime(read(), wait); } catch {
      return { sources: [{ id: of.id, label: of.label, status: "error", detail: "Couldn't be read." }], events: [], errors: [{ sourceId: of.id, message: `${of.label} couldn't be read.` }] };
    }
  }));
  // the same thing twice from one source (a reminder that's also a to-do) is there once; the same thing on another day isn't the same one
  const once = new Map(parts.flatMap((p) => p.events).map((e) => [calendarCheckoffKey(e), e]));
  const events = [...once.values()].sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || a.id.localeCompare(b.id));
  const counts = Map.groupBy(events, (e) => e.sourceId);
  return {
    generatedAt: new Date().toISOString(), timeZone: TZ, range, events, errors: parts.flatMap((p) => p.errors),
    sources: parts.flatMap((p) => p.sources).map((s) => (s.status === "off" || s.status === "error" ? s : { ...s, itemCount: counts.get(s.id)?.length ?? 0 })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}
