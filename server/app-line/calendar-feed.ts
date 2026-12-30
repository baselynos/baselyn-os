// The calendars, read ONCE for every phone and every screen that shows them (Today, the Calendar page, the Family
// page). Reading the Family calendar runs a helper that asks Google, so:
//   · one read is in flight at a time, and everyone who asks while it runs is given that same read;
//   · what it found is good for a minute, for everyone, whatever part of it they show (one window covers them all:
//     the two weeks behind today and the month ahead);
//   · a read that failed is not tried again for a minute (the last good one is shown meanwhile, if it is of today);
//   · a read may take 30 seconds at most, and answers no more than 2,000 events;
//   · a phone that stops waiting stops only its own wait, never the read the others are waiting on.
// A family copy (config family.replica) has no calendar of its own to ask: it reads the month that came over from
// the other OS, from this OS's own disk, and never the network.
import { SERVER_ADDONS } from "../../addons/server.ts";
import type { CalendarEvent } from "../../src/lib/calendar.ts";
import { addDays, dayOf, type Month } from "../../src/lib/family.ts";
import { aggregateCalendar, savedImports } from "../atlas-calendar.ts";
import { config, DATA } from "../config.ts";
import * as family from "../family.ts";
import * as copy from "../family-copy.ts";
import { CALENDAR } from "./limits.ts";

/** How far the one window reaches: the Family page shows the two weeks behind today and 30 days ahead. */
export const BACK = 14, AHEAD = 30;
const today = () => dayOf(Date.now(), config.jot.timezone);

function shared<T>(read: (day: string, signal: AbortSignal) => Promise<T>) {
  let last: { at: number; day: string; value: T } | null = null, failed: { at: number; error: unknown } | null = null, going: Promise<T> | null = null;
  function current() { return last?.day === today() ? last : null; }
  function get(useLast = false): Promise<T> {
    const day = today(), have = current();
    if (have && Date.now() - have.at < CALENDAR.freshMs) return Promise.resolve(have.value);
    if (failed && Date.now() - failed.at < CALENDAR.coolMs) return have ? Promise.resolve(have.value) : Promise.reject(failed.error);
    going ??= read(day, AbortSignal.timeout(CALENDAR.ms)).then(
      (value) => { last = { at: Date.now(), day, value }; failed = null; return value; },
      (error) => { failed = { at: Date.now(), error }; if (have) return have.value; throw error; },
    ).finally(() => { going = null; });
    // Today can show the last events immediately while the shared refresh runs.
    if (have && useLast) return Promise.resolve(have.value);
    return going;
  }
  return { get, last: () => current()?.value ?? null };
}

const familyFeed = shared(async (day, signal): Promise<{ from: string; month: Month }> => {
  const since = addDays(day, -BACK), until = addDays(day, AHEAD + 1);
  const month = config.family.replica ? copy.month(since, until) : await family.monthToRead(since, until, signal);
  return { from: day, month: { ...month, events: month.events.slice(0, CALENDAR.events) } };
});
// The Calendar view's own sources (an OS with that view). They are asked for a day more on each side than is shown:
// that reader counts its days in its own fixed zone, and the days shown here are this OS's.
const viewFeed = shared(async (day): Promise<{ from: string; events: CalendarEvent[]; partial: boolean }> => {
  // The Family feed above is the only calendar source a copy offers to a phone, even on the Atlas layout.
  if (config.family.replica) return { from: day, events: [], partial: false };
  const feed = await aggregateCalendar({ from: addDays(day, -1), to: addDays(day, AHEAD + 2) }, () => savedImports(DATA), SERVER_ADDONS.flatMap((addon) => addon.calendar?.() ?? []));
  return { from: day, events: feed.events.slice(0, CALENDAR.events), partial: feed.errors.length > 0 };
});

// a caller's own wait: it ends when the caller goes, and the read goes on for the others
function waited<T>(read: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return read;
  signal.throwIfAborted();
  return new Promise<T>((done, fail) => {
    const gone = () => fail(signal.reason);
    signal.addEventListener("abort", gone, { once: true });
    read.then(done, fail).finally(() => signal.removeEventListener("abort", gone));
  });
}

/** The Family month around today (`from` is today): the calendar's events, the ideas, what is coming up. */
export const familyMonth = (signal?: AbortSignal, { useLast = false } = {}) => {
  signal?.throwIfAborted();
  return waited(familyFeed.get(useLast), signal);
};
/** The last Family read, if already available for the current day. */
export const lastFamilyMonth = familyFeed.last;
/** The Calendar view's events around today. */
export const viewEvents = (signal?: AbortSignal) => waited(viewFeed.get(), signal);
