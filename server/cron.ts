// A small 5-field cron (minute hour day-of-month month day-of-week) for Crew → Schedules: parse it, list its runs in a
// window, and say it in words. Semantics follow croniter, which is what Hermes runs: 0 and 7 are Sunday, names (JAN,
// MON) and @daily-style macros work, and when both day fields are restricted a day matching EITHER one runs.
// Times are wall clock in the schedule's zone. Across DST a time the clocks skip runs an hour later (2:30 → 3:30) and a
// time that happens twice runs once, the first time: the same choice Hermes makes (cron/jobs.py compute_next_run).
// Pure: no config, no I/O (test/cron.test.ts imports it directly).

export type Cron = { expr: string; minute: number[]; hour: number[]; dom: number[]; month: number[]; dow: number[]; domStar: boolean; dowStar: boolean };

const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *",
};
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const FIELDS = [
  { name: "minute", min: 0, max: 59 }, { name: "hour", min: 0, max: 23 }, { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTHS, base: 1 }, { name: "day of week", min: 0, max: 7, names: DAYS, base: 0 },
] as const;
const MIN = 60_000, DAY = 86_400_000;

function field(text: string, f: (typeof FIELDS)[number]): number[] {
  const bad = () => new Error(`bad ${f.name} "${text}"`);
  const val = (s: string) => {
    const i = "names" in f ? (f.names as readonly string[]).indexOf(s) : -1;
    const n = i >= 0 ? i + ("base" in f ? f.base : 0) : /^\d+$/.test(s) ? Number(s) : NaN;
    if (!Number.isInteger(n) || n < f.min || n > f.max) throw bad();
    return n;
  };
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const m = part.match(/^(\*|\?|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d+))?$/);
    if (!m) throw bad();
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) throw bad();
    let lo: number, hi: number;
    if (m[1] === "*" || m[1] === "?") { lo = f.min; hi = f.max; }
    else { const [a, b] = m[1].split("-"); lo = val(a); hi = b !== undefined ? val(b) : m[2] ? f.max : lo; }
    if (lo > hi) throw bad(); // wrap-around ranges (FRI-MON) aren't cron
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return [...out].sort((a, b) => a - b);
}

/** Parse "m h dom mon dow" (or a macro). Throws on anything cron wouldn't accept; @reboot has no times, so it throws too. */
export function parseCron(expr: string): Cron {
  const src = expr.trim().toLowerCase();
  const parts = (MACROS[src] ?? src).split(/\s+/);
  if (parts.length !== 5) throw new Error(`cron needs 5 fields, got ${parts.length}: "${expr}"`);
  const [minute, hour, dom, month, dowRaw] = parts.map((p, i) => field(p, FIELDS[i]));
  const dow = [...new Set(dowRaw.map((d) => d % 7))].sort((a, b) => a - b);
  const star = (p: string) => p === "*" || p === "?";
  return { expr: expr.trim(), minute, hour, dom, month, dow, domStar: star(parts[2]), dowStar: star(parts[4]) };
}

function dayMatches(c: Cron, y: number, mo: number, d: number) {
  if (!c.month.includes(mo)) return false;
  const domOk = c.dom.includes(d), dowOk = c.dow.includes(new Date(Date.UTC(y, mo - 1, d)).getUTCDay());
  return !c.domStar && !c.dowStar ? domOk || dowOk : domOk && dowOk;
}

// ── zones (Intl only: no tz database of our own) ─────────
const fmts = new Map<string, Intl.DateTimeFormat>();
const fmt = (tz: string) => {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, (f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" })));
  return f;
};
/** The wall clock in `tz` at instant `ms`: [year, month 1-12, day, hour, minute, second]. */
export function wall(tz: string, ms: number): number[] {
  const p: Record<string, number> = {};
  for (const x of fmt(tz).formatToParts(ms)) if (x.type !== "literal") p[x.type] = Number(x.value);
  return [p.year, p.month, p.day, p.hour % 24, p.minute, p.second];
}
/** Minutes east of UTC in `tz` at instant `ms` (PDT = -420). */
export function offsetAt(tz: string, ms: number) {
  const [y, mo, d, h, mi, s] = wall(tz, ms);
  return Math.round((Date.UTC(y, mo - 1, d, h, mi, s) - Math.floor(ms / 1000) * 1000) / MIN);
}
export const validZone = (tz: string) => { try { fmt(tz); return true; } catch { return false; } };

/** The instants a wall-clock time names in `tz`, earliest first: one normally, two in the repeated autumn hour, and
 *  for a time the spring change skips, the instant an hour on (read with the offset from before the change). */
export function instants(tz: string, y: number, mo: number, d: number, h: number, mi: number, s = 0): number[] {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const early = offsetAt(tz, guess - DAY), late = offsetAt(tz, guess + DAY);
  const ok = [...new Set([early, late])].map((o) => guess - o * MIN).filter((t) => offsetAt(tz, t) * MIN === guess - t).sort((a, b) => a - b);
  return ok.length ? ok : [guess - early * MIN];
}

/** Every run of `c` in `tz` strictly after `after` and no later than `until` (ms), at most `max` of them. */
export function runs(c: Cron, tz: string, after: number, until: number, max = 500): number[] {
  const out: number[] = [];
  const [y0, m0, d0] = wall(tz, after), [y1, m1, d1] = wall(tz, until);
  const lastDay = Date.UTC(y1, m1 - 1, d1);
  // a leap-day-only cron can be years away; stop looking after 8
  for (let day = Date.UTC(y0, m0 - 1, d0), n = 0; day <= lastDay + DAY && n < 366 * 8; day += DAY, n++) {
    const dt = new Date(day), y = dt.getUTCFullYear(), mo = dt.getUTCMonth() + 1, d = dt.getUTCDate();
    if (!dayMatches(c, y, mo, d)) continue;
    // one offset for the whole day unless the clocks change that day
    const off = offsetAt(tz, day - offsetAt(tz, day) * MIN), same = off === offsetAt(tz, day + DAY - 1 - off * MIN);
    for (const h of c.hour) for (const mi of c.minute) {
      const t = same ? day + (h * 60 + mi - off) * MIN : instants(tz, y, mo, d, h, mi).find((x) => x > after);
      if (t === undefined || t <= after) continue;
      if (t > until) return out;
      out.push(t);
      if (out.length >= max) return out;
    }
  }
  return out;
}
export const nextRun = (c: Cron, tz: string, after: number) => runs(c, tz, after, after + 366 * 8 * DAY, 1)[0] ?? null;

// ── in words ─────────────────────────────────────────────
const pad = (n: number) => String(n).padStart(2, "0");
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const ord = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
export const clock = (min: number) => { const h = Math.floor(min / 60) % 24, m = min % 60; return `${h % 12 || 12}:${pad(m)} ${h < 12 ? "AM" : "PM"}`; };
/** "PT", "ET", "UTC"… the zone as people say it. */
export function zoneLabel(tz: string, at = Date.now()) {
  if (/^(etc\/)?(utc|gmt|zulu|uct|universal)$/i.test(tz)) return "UTC";
  try { return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "shortGeneric" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? tz; }
  catch { return tz; }
}
// evenly spaced values that fill the field from their first one: 0,15,30,45 → { start: 0, step: 15 }
function spacing(v: number[], size: number, first = 0) {
  if (v.length < 2) return null;
  const step = v[1] - v[0];
  if (v.some((x, i) => x !== v[0] + i * step) || v[0] - first >= step || v.at(-1)! + step < size + first) return null;
  return { start: v[0], step };
}

/** Every N units, for intervals: "Every 30 minutes", "Every 6 hours", "Every 60 s". */
export function everyWords(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60 || s % 60) return `Every ${s} s`;
  const m = s / 60;
  if (m === 1) return "Every minute";
  if (m < 60 || m % 60) return `Every ${m} minutes`;
  const h = m / 60;
  return h === 1 ? "Every hour" : h % 24 === 0 && h > 24 ? `Every ${h / 24} days` : `Every ${h} hours`;
}

/** The cron in words, told in the `show` zone when that moves every time by the same number of days, else in its own. */
export function describe(c: Cron, tz: string, show: string, at = Date.now()): string {
  const everyDay = c.domStar && c.dowStar && c.month.length === 12;
  const shift = offsetAt(show, at) - offsetAt(tz, at);
  if (c.hour.length === 24) { // hourly-type schedules read the same in every whole-hour zone
    const sp = spacing(c.minute, 60);
    const per = c.minute.length === 60 ? "Every minute" : sp ? `Every ${sp.step} minutes${c.minute[0] ? ` from :${pad(c.minute[0])}` : ""}` : `Every hour at ${and(c.minute.map((m) => `:${pad(m)}`))}`;
    return everyDay ? per : `${per}, ${days(c, 0).toLowerCase()}${shift ? ` (${zoneLabel(tz, at)})` : ""}`;
  }
  const moved = c.hour.flatMap((h) => c.minute.map((m) => h * 60 + m + shift));
  const dayShift = [...new Set(moved.map((t) => Math.floor(t / 1440)))];
  // every day: which day a time lands on doesn't matter. Weekdays shift with the times; a day of the month can't.
  const canMove = !shift || everyDay || (dayShift.length === 1 && (dayShift[0] === 0 || (c.domStar && c.month.length === 12)));
  const [zone, ds, times] = canMove
    ? [show, everyDay ? 0 : dayShift[0], moved.map((t) => ((t % 1440) + 1440) % 1440)]
    : [tz, 0, moved.map((t) => t - shift)];
  const hs = spacing(c.hour, 24);
  if (hs && hs.step > 1 && c.hour.length > 2 && c.minute.length === 1) {
    const per = `every ${hs.step} hours at :${pad(c.minute[0])}`;
    return everyDay ? `E${per.slice(1)}` : `${days(c, ds)}, ${per} (${zoneLabel(zone, at)})`;
  }
  const run = c.minute.length === 1 && c.hour.length > 2 && c.hour.every((h, i) => !i || h === c.hour[i - 1] + 1);
  if (run) return `${days(c, ds)}, every hour from ${clock(times[0])} to ${clock(times.at(-1)!)} ${zoneLabel(zone, at)}`; // 8-17
  if (times.length > 6) return `Cron ${c.expr} (${zoneLabel(tz, at)})`;
  return `${days(c, ds)} at ${and([...new Set(times)].sort((a, b) => a - b).map(clock))} ${zoneLabel(zone, at)}`;
}

function days(c: Cron, shift: number) {
  const ms = c.month.length > 2 ? spacing(c.month, 12, 1) : null; // Jan and Jul read better as names than "every 6th month"
  const list = and(c.month.map((m) => MONTH_NAMES[m - 1]));
  const every = c.month.length === 12, stepped = ms ? `every ${ord(ms.step)} month` : "";
  const dow = c.dow.map((d) => (((d + shift) % 7) + 7) % 7).sort((a, b) => a - b);
  const dowWords = dow.join() === "1,2,3,4,5" ? "Weekdays" : dow.join() === "0,6" ? "Weekends" : dow.length === 1 ? `${DAY_NAMES[dow[0]]}s` : and(dow.map((d) => SHORT[d]));
  const ds = spacing(c.dom, 31, 1);
  const domWords = ds && ds.start === 1 ? `Every ${ord(ds.step)} day of the month` : `On the ${and(c.dom.map(ord))}`;
  if (c.domStar && c.dowStar) return every ? "Every day" : stepped ? `Every day, ${stepped}` : `Every day in ${list}`;
  const base = c.domStar ? dowWords : c.dowStar ? domWords : `${domWords} or ${dowWords.toLowerCase()}`;
  if (every) return base;
  if (!c.dowStar) return stepped ? `${base}, ${stepped}` : `${base}, in ${list}`;
  return stepped ? `${base} of ${stepped}` : `${base} of ${list}`;
}
