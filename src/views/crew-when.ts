// A time as the Crew's pages say it: "Today 3:16 AM", "Tomorrow 9:00 AM", "Fri 3:00 PM", "Dec 12, 9:00 AM", on this
// browser's clock (lib/when.ts has the owner's zone as its default, for the server).
import { fmtWhen } from "../lib/when";

/** This browser's own time zone. */
export const HERE = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } })();
export const when = (t: string | number | Date | null | undefined, none = "") => {
  if (t === null || t === undefined || t === "" || isNaN(+new Date(t))) return none;
  return fmtWhen(t, new Date(), HERE);
};

/** "3:16 AM" */
export const whenClock = (t: string | number | Date) => new Intl.DateTimeFormat("en-US", { timeZone: HERE, hour: "numeric", minute: "2-digit" }).format(new Date(t));

/** The same, short enough for a row in a list: "3:16 AM" today, "Sat" this week, "Dec 12" before that. */
export const whenShort = (t: string | number | Date | null | undefined, now = new Date()) => {
  const at = new Date(t ?? NaN);
  if (!t || isNaN(+at)) return "";
  const day = (x: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: HERE }).format(x), days = Math.round((Date.parse(day(now)) - Date.parse(day(at))) / 86_400_000);
  const as = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: HERE, ...o }).format(at);
  if (days <= 0) return as({ hour: "numeric", minute: "2-digit" });
  return days < 7 ? as({ weekday: "short" }) : as({ month: "short", day: "numeric", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
};
