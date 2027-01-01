// Calendar on the phone: today and the next 14 days, day by day. Read-only.
//   ""             the days            event/<key>   one event
// It shows what the OS already reads: the Family calendar (with work meetings) where one is connected, and the
// Calendar view's own sources where this OS has that view. So the place is listed when either is here, and its
// `on` says so: the Calendar switch alone would hide it on an OS that has a Family calendar and no Calendar view.
import { addDays, dayOf, daysOf, type CalEvent } from "../../../src/lib/family.ts";
import type { CalendarEvent } from "../../../src/lib/calendar.ts";
import * as family from "../../family.ts";
import { familyMonth, lastFamilyMonth, viewEvents } from "../calendar-feed.ts";
import * as features from "../../features.ts";
import { count, cut, definePage, doc, fail, fields, lookup, pathTo, row, say, section, text, to, type PageBlock, type PageCtx } from "./kit.ts";

const DAYS_AHEAD = 14, FACT_AGE = 15 * 60_000;
type Entry = { key: string; title: string; allDay: boolean; start: number; end: number; days: string[]; where: string; from: string; notes: string; link: string | null; due: boolean };
type Feed = { at: number; from: string; entries: Entry[]; partial: boolean; family: boolean; view: boolean };

const familyOn = () => features.on("family") && !!family.configured();
const viewOn = () => features.on("calendar");

function ofFamily(event: CalEvent): Entry {
  const start = event.allDay ? Date.parse(event.start + "T12:00:00Z") : Date.parse(event.start);
  return { key: "f:" + event.id, title: event.title, allDay: event.allDay, start, end: event.allDay ? start : Date.parse(event.end), days: daysOf(event, say.tz),
    where: event.location ?? "", from: event.cal === "work" ? "Work calendar" : "", notes: event.notes ?? "", link: event.link, due: false };
}
// the Calendar view's sources: only what is settled. (What comes back every week has one id: the start says which one.)
// What still needs the owner's review, and reference dates, stay on the OS.
function ofView(event: CalendarEvent): Entry | null {
  if (event.category === "needs-review" || event.category === "reference") return null;
  const start = event.allDay ? Date.parse(event.start + "T12:00:00Z") : Date.parse(event.start);
  const end = event.end ? (event.allDay ? Date.parse(event.end + "T12:00:00Z") : Date.parse(event.end)) : start;
  const days = event.allDay ? daysOf({ start: event.start, end: event.end ?? addDays(event.start, 1), allDay: true }, say.tz) : [dayOf(start, say.tz)];
  return { key: `v:${event.id}@${event.start}`, title: event.title, allDay: event.allDay, start, end, days, where: "", from: event.sourceLabel, notes: event.description ?? "",
    link: event.sourceUrl ?? null, due: event.category === "deadline" };
}

let last: Feed | null = null;
/** The days ahead, from the one read of the calendars every phone and page shares (../calendar-feed.ts): at most one
 *  a minute however many ask, and a phone's hang-up stops only its own wait. */
async function feed(signal: AbortSignal): Promise<Feed> {
  const from = say.today(), until = addDays(from, DAYS_AHEAD + 1), shown = (entry: Entry) => entry.days.some((day) => day >= from && day < until);
  const entries: Entry[] = [];
  let partial = false;
  const withFamily = familyOn(), withView = viewOn(), fromView = withView ? viewEvents(signal) : null; // (both at once: a phone waits for the two together)
  fromView?.catch(() => {}); // (said below)
  if (withFamily) {
    try {
      const { month } = await familyMonth(signal);
      partial ||= month.errors.length > 0;
      entries.push(...month.events.map(ofFamily).filter(shown));
    } catch { signal.throwIfAborted(); partial = true; }
  }
  if (fromView) {
    try {
      const view = await fromView;
      partial ||= view.partial;
      entries.push(...view.events.flatMap((event) => ofView(event) ?? []).filter(shown));
    } catch { signal.throwIfAborted(); partial = true; }
  }
  // one event read from two places shows once
  const seen = new Set<string>(), once = entries.filter((entry) => {
    const same = `${entry.title.trim().toLowerCase()}|${entry.allDay ? entry.days[0] : entry.start}`;
    return seen.has(same) ? false : (seen.add(same), true);
  });
  once.sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start || a.title.localeCompare(b.title));
  return last = { at: Date.now(), from, entries: once, partial, family: withFamily, view: withView };
}

const span = (entry: Entry) => entry.allDay
  ? entry.days.length > 1 ? `${say.day(entry.days[0])} through ${say.day(entry.days.at(-1)!)}, all day` : `${say.dayHeading(entry.days[0])}, all day`
  : `${say.when(entry.start)} to ${dayOf(entry.end, say.tz) === dayOf(entry.start, say.tz) ? say.clock(entry.end) : say.when(entry.end)}`;

function line(entry: Entry, day: string, now: number): PageBlock {
  const until = entry.allDay ? (entry.days.length > 1 && entry.days.at(-1) !== day ? `through ${say.day(entry.days.at(-1)!)}` : "") : entry.end > entry.start ? `to ${say.clock(entry.end)}` : "";
  return row(cut(entry.title, 120), {
    lead: { time: entry.allDay ? "All day" : say.clock(entry.start) },
    sub: [entry.due ? "Due" : "", until, cut(entry.where, 60), entry.from].filter(Boolean).join(" · "),
    ...(!entry.allDay && entry.end < now ? { tone: "quiet" as const } : {}),
    open: to.path(pathTo("event", entry.key)),
  });
}

async function days(ctx: PageCtx) {
  const { from, entries, partial } = await feed(ctx.signal), now = Date.now();
  if (entries.some((entry) => entry.key.startsWith("f:"))) ctx.requireOnPull("family");
  const blocks: PageBlock[] = [];
  for (let i = 0; i <= DAYS_AHEAD; i++) {
    const day = addDays(from, i), mine = entries.filter((entry) => entry.days.includes(day));
    if (!mine.length && (i > 0 || !entries.length)) continue;
    blocks.push(section(say.dayHeading(day), mine.length || undefined), ...(mine.length ? mine.map((entry) => line(entry, day, now)) : [text("Nothing on today.", "quiet")]));
  }
  return doc("Calendar", [partial ? text("One of your calendars could not be read just now, so something may be missing.", "quiet") : null, ...blocks],
    { sub: "Today and the next 14 days", empty: "Nothing on the calendar for the next two weeks.", every: 300 });
}

async function one(key: string, ctx: PageCtx) {
  const entry = lookup((await feed(ctx.signal)).entries.find((item) => item.key === key), "That event is no longer on the calendar.");
  if (entry.key.startsWith("f:")) ctx.requireOnPull("family");
  return doc(cut(entry.title, 120), [
    fields({ label: "When", value: span(entry) }, { label: "Where", value: entry.where }, { label: "Calendar", value: entry.from }, { label: "What it is", value: entry.due ? "A due date" : "" }),
    ...(entry.notes.trim() ? [section("Notes"), text(cut(entry.notes, 4000))] : []),
    entry.link && to.url(entry.link) ? row("Open it in your browser", { open: to.url(entry.link) }) : null,
  ], { sub: say.dayHeading(entry.days[0] ?? dayOf(entry.start, say.tz)) });
}

export default definePage({
  area: "calendar",
  on: () => viewOn() || familyOn(),
  // never reads a calendar, and starts no read either: it tells what the page's last read found, while that is fresh
  fact() {
    const today = say.today();
    const known = last && Date.now() - last.at <= FACT_AGE && last.from === today && last.family === familyOn() && last.view === viewOn() ? last.entries : null;
    const family = familyOn() && !viewOn() ? lastFamilyMonth() : null;
    const until = addDays(today, DAYS_AHEAD + 1);
    const entries = known ?? family?.month.events.map(ofFamily).filter((entry) => entry.days.some((day) => day >= today && day < until));
    if (!entries) return { fact: "Upcoming events" };
    const now = entries.filter((entry) => entry.days.includes(today)).length;
    return { fact: now ? count(now, "event") + " today" : count(entries.length, "upcoming event") };
  },
  page(ctx) {
    const [kind, key, more] = ctx.parts;
    if (!kind) return days(ctx);
    if (kind === "event" && key && !more) return one(key, ctx);
    return fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
