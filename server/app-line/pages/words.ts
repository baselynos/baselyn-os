// Dates, times and counts in words, in the OS's own time zone. A page never sends an ISO time or a raw number of
// seconds for a person to read: it sends what these return. kit.ts exports them bound to this OS's zone as `say`.
import { addDays, dayOf } from "../../../src/lib/family.ts";

const WEEK = 7 * 86_400_000;
const instant = (value: string | number | Date) => (value instanceof Date ? value.getTime() : typeof value === "number" ? value : Date.parse(value));

export function makeWords(tz: string, clockNow: () => number = Date.now) {
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...options });
  const time = part({ hour: "numeric", minute: "2-digit" });
  const weekday = part({ weekday: "short" }), date = part({ weekday: "short", month: "short", day: "numeric" });
  const dated = part({ weekday: "short", month: "short", day: "numeric", year: "numeric" });
  const noon = (ymd: string) => Date.parse(ymd + "T12:00:00Z");
  const plain = (format: Intl.DateTimeFormat, ymd: string) => format.format(noon(ymd)).replace(/,/g, "");
  const utc = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options });
  const dayNames = { week: utc({ weekday: "short" }), date: utc({ weekday: "short", month: "short", day: "numeric" }),
    dated: utc({ weekday: "short", month: "short", day: "numeric", year: "numeric" }) };

  /** A calendar day ("YYYY-MM-DD") in words: "Today", "Tomorrow", "Yesterday", "Fri" (the next six days), "Mon Nov 30". */
  function day(ymd: string) {
    const today = dayOf(clockNow(), tz);
    if (ymd === today) return "Today";
    if (ymd === addDays(today, 1)) return "Tomorrow";
    if (ymd === addDays(today, -1)) return "Yesterday";
    if (ymd > today && ymd < addDays(today, 7)) return plain(dayNames.week, ymd);
    return plain(ymd.slice(0, 4) === today.slice(0, 4) ? dayNames.date : dayNames.dated, ymd);
  }
  /** The clock time of an instant: "3:00 PM". */
  const clock = (at: string | number | Date) => time.format(instant(at));
  /** An instant in words: "Today 3:00 PM", "Tomorrow 9:00 AM", "Fri 3:00 PM", "Mon Nov 30 3:00 PM". Empty for no time. */
  function when(at: string | number | Date | null | undefined) {
    if (at === null || at === undefined || !Number.isFinite(instant(at))) return "";
    return `${day(dayOf(instant(at), tz))} ${clock(at)}`;
  }
  /** Only the day of an instant: "Today", "Mon Nov 30". */
  const dayOfInstant = (at: string | number | Date) => day(dayOf(instant(at), tz));
  /** How long ago, for something recent: "just now", "5 min ago", "3 hr ago", then the day. */
  function ago(at: string | number | Date | null | undefined) {
    if (at === null || at === undefined || !Number.isFinite(instant(at))) return "";
    const gone = clockNow() - instant(at);
    if (gone < 0 || gone > WEEK) return when(at);
    if (gone < 60_000) return "just now";
    if (gone < 3_600_000) return `${Math.floor(gone / 60_000)} min ago`;
    if (gone < 86_400_000) return `${Math.floor(gone / 3_600_000)} hr ago`;
    return when(at);
  }
  /** When something last changed: how long ago while that says something ("3 hr ago"), then only the day
   *  ("Yesterday", "Mon Nov 2"). Empty for no time. */
  function lately(at: string | number | Date | null | undefined) {
    if (at === null || at === undefined || !Number.isFinite(instant(at))) return "";
    const gone = clockNow() - instant(at);
    return gone >= 0 && gone < 86_400_000 ? ago(at) : dayOfInstant(at);
  }
  /** The heading of a day in a list by day: "Today · Fri Nov 27", "Tomorrow · Sat Nov 28", "Mon Nov 30". */
  function dayHeading(ymd: string) {
    const name = day(ymd), full = plain(dayNames.date, ymd);
    return name === "Today" || name === "Tomorrow" || name === "Yesterday" ? `${name} · ${full}` : full;
  }
  return { tz, day, clock, when, dayOfInstant, ago, lately, dayHeading, today: () => dayOf(clockNow(), tz), weekday: (at: string | number | Date) => weekday.format(instant(at)),
    date: (at: string | number | Date) => date.format(instant(at)).replace(/,/g, ""), dated: (at: string | number | Date) => dated.format(instant(at)).replace(/,/g, "") };
}
export type Words = ReturnType<typeof makeWords>;

/** "1 job", "3 jobs", "No jobs" (pass `none` for other words). */
export const count = (n: number, one: string, many = one + "s", none = `No ${many}`) => n === 0 ? none : `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** A long line cut at a word, with an ending mark. */
export function cut(words: string, limit: number) {
  const line = words.replace(/\s+/g, " ").trim();
  return line.length <= limit ? line : line.slice(0, limit - 1).replace(/\s+\S*$/, "") + "…";
}
/** An amount of money in words: cents while they matter ("$0.90", "$6.00"), whole dollars from ten up ("$51", "$1,235"). */
export function money(usd: number) {
  if (!Number.isFinite(usd)) return "";
  return "$" + usd.toLocaleString("en-US", Math.abs(usd) < 9.995 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 });
}
/** A file size in words: "820 KB", "1.4 MB". */
export function size(bytes: number) {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value >= 100 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
