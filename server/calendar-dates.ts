// The Calendar's route, and the dates the OS has of its own: Jot's reminders, when a video ships, and what's
// due at school. The owner's own sign-in only, never an agent's key. Nothing here writes: a tick is kept by
// server/calendar-checkoffs.ts, and what it's about isn't touched.
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SERVER_ADDONS } from "../addons/server.ts";
import { asRange, isDay, MOST_DAYS, type CalendarFeed, type CalendarRange } from "../src/lib/calendar.ts";
import { dayKey } from "../src/lib/when.ts";
import { readCalendar, type DateFeed, type DateSource, type DatedRow } from "./calendar.ts";
import { registerCalendarCheckoffs } from "./calendar-checkoffs.ts";
import { DATA } from "./config.ts";
import * as content from "./content.ts";
import * as features from "./features.ts";
import * as jot from "./jot.ts";

const due = (id: string, title: string, start: string | null | undefined, more: Partial<DatedRow> = {}): DatedRow => ({ id, title, start, allDay: isDay(start), category: "deadline", ...more });

/** What the OS itself has a date for. The ids are what ticks are saved under: never change one. */
export const ownDates = (): DateSource[] => [
  {
    id: "os-jot", label: "Reminders", enabled: features.on("jot"), detail: "Your reminders, and the daily don't-forgets still to do today.",
    read: () => [
      ...jot.summary().reminders.map((i) => due(i.id, i.text, i.dueAt)),
      ...jot.list({ kind: "dont-forget", limit: 2000 }).items.flatMap((i) => (i.daily?.on && !i.daily.doneToday && i.daily.dueAt ? [due(i.id, i.text, i.daily.dueAt)] : [])),
    ],
  },
  {
    id: "os-content", label: "Content due dates", enabled: features.on("content"), detail: "The ship date of each video that isn't out yet.",
    read: () => content.list().filter((p) => p.status !== "published" && p.fields.shipDate).map((p) => due(p.id, p.title, p.fields.shipDate)),
  },
  {
    id: "os-school", label: "School due dates", enabled: features.on("school") && existsSync(join(DATA, "school.sqlite")), detail: "Assignments you haven't handed in.",
    read: async () => (await import("./school.ts")).overview().assignments.filter((a) => a.dueAt && !a.submittedAt && !a.doneAt)
      .map((a) => due(a.id, a.name, a.allDay ? dayKey(a.dueAt!) : a.dueAt, { allDay: a.allDay, sourceUrl: a.url })),
  },
];
/** The add-ons' dates, as they give them (server/addon-kit.ts). One that can't even say what it has is a calendar that
 *  couldn't be read, beside everyone else's. */
export function addonDates(): { sources: DateSource[]; feeds: DateFeed[] } {
  const broken = (id: string) => ({ id, label: "An add-on's calendar", enabled: true, read(): never { throw new Error("it couldn't say what it has"); } });
  const from = <T>(id: string, give: () => T[]): (T | ReturnType<typeof broken>)[] => {
    try { return give(); } catch (e: any) { console.error(`bwos: the add-on ${id} gave the Calendar nothing: ${e?.message ?? e}`); return [broken(id)]; }
  };
  return { sources: SERVER_ADDONS.flatMap((a) => from(a.id, () => a.calendar?.() ?? [])), feeds: SERVER_ADDONS.flatMap((a) => from(a.id, () => a.calendarFeed?.() ?? [])) };
}

const FRESH = 60_000, KEPT = 8; // (a few windows open on the same month share one read)
type Kit = {
  on: (method: string, path: string, run: (req: IncomingMessage, res: ServerResponse, url: URL) => unknown) => void;
  json: (res: ServerResponse, status: number, body: unknown) => void;
  /** The owner, signed in: an OS with no sign-in has no one to show a calendar to. */
  owner: (req: IncomingMessage) => boolean;
};
export function registerCalendar({ on, json, owner }: Kit) {
  const reads = new Map<string, { at: number; feed: Promise<CalendarFeed> }>();
  const read = (range: CalendarRange) => {
    const { sources, feeds } = addonDates(), all = [...ownDates(), ...sources];
    const key = [range.from, range.to, ...all.map((s) => +s.enabled)].join(); // (a switch turned on or off is a new read)
    const had = reads.get(key);
    if (had && Date.now() - had.at < FRESH) return had.feed;
    const feed = readCalendar(range, all, feeds);
    reads.delete(key);
    reads.set(key, { at: Date.now(), feed });
    if (reads.size > KEPT) reads.delete([...reads.keys()][0]);
    return feed;
  };
  const enabled = () => features.on("calendar");
  registerCalendarCheckoffs({ on, json, owner, enabled, dir: join(DATA, "calendar-checkoffs") });
  on("GET", "/os/api/calendar", async (req, res, url) => {
    res.setHeader("cache-control", "private, no-store");
    if (!owner(req)) return json(res, 403, { error: "Only the owner can see this calendar." });
    if (!enabled()) return json(res, 404, { error: "Calendar is off." });
    const asked = [...url.searchParams.keys()].sort().join() === "from,to";
    const range = asked ? asRange(url.searchParams.get("from"), url.searchParams.get("to")) : null;
    if (!range) return json(res, 400, { error: `Ask for from and to, each YYYY-MM-DD, ${MOST_DAYS} days at most.` });
    return json(res, 200, await read(range));
  });
}
