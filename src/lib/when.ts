// "Remind me tomorrow at 9 to call the bank" → Tomorrow 9:00 AM + "call the bank". Shared by the Jot box (live preview)
// and the server (agent API, share keys, anything sent without an explicit time). Pure: every function takes `now` and
// the time zone, so the server, the browser and the tests agree. Wall-clock times are resolved in the zone (the owner's is
// America/Los_Angeles), so "tomorrow at 9" is 9:00 on the clock even across a DST change; "in 1 h" is 60 real minutes.

export const TZ = "America/Los_Angeles";

// ── Zone math (Intl only, no libraries) ────────────────
const fmts = new Map<string, Intl.DateTimeFormat>();
const fmt = (tz: string) => {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, (f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", weekday: "short" })));
  return f;
};
const WD_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export type Parts = { y: number; m: number; d: number; h: number; mi: number; s: number; wd: number };
/** The wall clock in `tz` at instant `t`. */
export function partsIn(t: Date | number, tz = TZ): Parts {
  const p: Record<string, string> = {};
  for (const x of fmt(tz).formatToParts(new Date(t))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second, wd: WD_SHORT.indexOf(p.weekday) };
}
const offsetAt = (ms: number, tz: string) => {
  const p = partsIn(ms, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
};
/** The instant the clock in `tz` shows y-m-d h:mi. Day overflow (d = 32) rolls into the next month. A time the clock
 *  skips (2:30 on the spring-forward night) lands an hour off; a repeated one (1:30 in November) takes the first. */
export function zoned(y: number, m: number, d: number, h: number, mi: number, tz = TZ): Date {
  const want = Date.UTC(y, m - 1, d, h, mi);
  const first = want - offsetAt(want, tz);
  return new Date(want - offsetAt(first, tz));
}
const addDays = (p: Parts, n: number) => { const x = new Date(Date.UTC(p.y, p.m - 1, p.d + n)); return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate() }; };
const at = (p: Parts, days: number, h: number, mi: number, tz: string) => { const x = addDays(p, days); return zoned(x.y, x.m, x.d, h, mi, tz); };

// ── One-tap shortcuts (the when-field) ────────────────
export const SHORTCUTS = [
  { id: "10m", label: "In 10 min" }, { id: "1h", label: "In 1 h" }, { id: "tonight", label: "Tonight 8 PM" }, { id: "tomorrow", label: "Tomorrow 9 AM" },
] as const;
export function shortcut(id: string, now = new Date(), tz = TZ): Date {
  const p = partsIn(now, tz);
  if (id === "10m") return new Date(+now + 10 * 60_000);
  if (id === "1h") return new Date(+now + 3600_000);
  if (id === "tonight") { const t = at(p, 0, 20, 0, tz); return t > now ? t : new Date(+now + 3600_000); } // after 8 PM: an hour from now
  return at(p, 1, 9, 0, tz);
}

// ── Parsing ───────────────────────────────────────────
export type When = { at: Date; phrase: string; rest: string };

const WEEKDAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const PART = "morning|afternoon|evening|night";
const WD = "sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tues?|weds?|thu(?:rs?)?|fri|sat";
const MON = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
// a time: 9 · 9am · 9a · 9:30 · 9:30 p.m. · 17:30 · noon · midnight
const TIME = "noon|midnight|\\d{1,2}(?::\\d{2})?(?:\\s*[ap]\\.?m\\.?|[ap])?";
const DAY = `(?<today>today)|(?<tonight>tonight)|(?<tom>tomorrow|tmrw|tmr)(?:\\s+(?<tompart>${PART}))?|this\\s+(?<thispart>${PART})`
  + `|(?:(?<wdmod>on|next|this)\\s+)?(?<wd>${WD})(?:\\s+(?<wdpart>${PART}))?`
  + `|(?:on\\s+)?(?<mon>${MON})\\s+(?<mday>\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(?<myear>\\d{4}))?`
  + `|(?:on\\s+)?(?<sm>\\d{1,2})/(?<sd>\\d{1,2})(?:/(?<sy>\\d{2,4}))?|(?<iy>\\d{4})-(?<im>\\d{2})-(?<id>\\d{2})`;
const REL = /\bin\s+(an?|one|two|three|a\s+couple(?:\s+of)?|half\s+an?|\d+(?:\.\d+)?)\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)\b/i;
// day then optional time ("tomorrow at 9", "fri 3pm"), time then day ("at 9 tomorrow"), or a lone marked time ("at 5", "5pm")
const DAY_TIME = new RegExp(`\\b(?:${DAY})(?:\\s*,?\\s*(?:at|@)?\\s*(?<time>${TIME}))?(?![\\w:])`, "i");
const TIME_DAY = new RegExp(`(?<at>(?:\\bat|@)\\s*)?(?<![\\w:])(?<time>${TIME})\\s+(?:on\\s+)?(?:${DAY})(?![\\w:])`, "i");
const LONE_TIME = new RegExp(`(?:(?:\\bat|@)\\s*(?<t1>${TIME})|(?<![\\w:])(?<t2>noon|midnight|\\d{1,2}:\\d{2}(?:\\s*[ap]\\.?m\\.?)?|\\d{1,2}\\s*[ap]\\.?m\\.?|\\d{1,2}[ap]))(?![\\w:])`, "i");

const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3 };
const UNIT_MS = (u: string) => (/^m/i.test(u) ? 60_000 : /^h/i.test(u) ? 3600_000 : /^d/i.test(u) ? 864e5 : 7 * 864e5);

// fixed: the hour can't mean anything else (it had am/pm, or it's 24-hour: 17:30, 0:15, 09:00)
type Clock = { h: number; mi: number; fixed: boolean };
function clock(s: string): Clock | null {
  const t = s.toLowerCase().replace(/[\s.]+/g, "");
  if (t === "noon") return { h: 12, mi: 0, fixed: true };
  if (t === "midnight") return { h: 0, mi: 0, fixed: true };
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)?$/);
  if (!m) return null;
  let h = +m[1];
  const mi = m[2] ? +m[2] : 0, ap = m[3]?.[0];
  if (mi > 59 || h > 23 || (ap && (h < 1 || h > 12))) return null;
  if (ap === "p" && h < 12) h += 12;
  if (ap === "a" && h === 12) h = 0;
  return { h, mi, fixed: !!ap || h >= 13 || h === 0 || (m[1].length === 2 && m[1][0] === "0") };
}
// A bare hour ("at 9") on a named day: 7–11 read as morning, 12 as noon, 1–6 as afternoon. A part of day decides it.
function settle(c: Clock, part: string | null): { h: number; mi: number } {
  if (c.fixed) return { h: c.h, mi: c.mi };
  if (part === "morning") return { h: c.h === 12 ? 0 : c.h, mi: c.mi };
  if (part && c.h < 12) return { h: c.h + 12, mi: c.mi }; // afternoon / evening / night / tonight
  return { h: c.h >= 1 && c.h <= 6 ? c.h + 12 : c.h, mi: c.mi };
}
const PART_DEFAULT: Record<string, [number, number]> = { morning: [9, 0], afternoon: [14, 0], evening: [18, 0], night: [20, 0], tonight: [20, 0] };
const low = (s: string | undefined) => (s ? s.toLowerCase() : null);

type Day = { days?: number; date?: { y: number; m: number; d: number }; part: string | null; weekday?: number };
function resolveDay(g: Record<string, string | undefined>, p: Parts, hasTime: boolean): Day | null {
  if (g.today) return { days: 0, part: null };
  if (g.tonight) return { days: 0, part: "tonight" };
  if (g.tom) return { days: 1, part: low(g.tompart) };
  if (g.thispart) return { days: 0, part: low(g.thispart) };
  if (g.wd) {
    const w = g.wd.toLowerCase();
    // "sun", "sat", "wed"… alone are too often plain words: a short weekday needs "on"/"next" or a time
    if (w.length <= 4 && !g.wdmod && !hasTime && !g.wdpart) return null;
    const target = WEEKDAYS[w.slice(0, 3)];
    let days = (target - p.wd + 7) % 7;
    if (days === 0 && low(g.wdmod) === "next") days = 7;
    return { days, part: low(g.wdpart), weekday: target };
  }
  let y = p.y, m: number, d: number, fixedYear = false;
  if (g.mon) { m = MONTHS[g.mon.toLowerCase().slice(0, 3)]; d = +g.mday!; if (g.myear) { y = +g.myear; fixedYear = true; } }
  else if (g.sm) { m = +g.sm; d = +g.sd!; if (g.sy) { y = g.sy.length === 2 ? 2000 + +g.sy : +g.sy; fixedYear = true; } }
  else if (g.iy) { y = +g.iy; m = +g.im!; d = +g.id!; fixedYear = true; }
  else return null;
  if (!m || m > 12 || d < 1 || d > 31) return null;
  // a date already past this year means next year ("jan 3" said in December)
  if (!fixedYear && Date.UTC(y, m - 1, d) < Date.UTC(p.y, p.m - 1, p.d)) y++;
  return { date: { y, m, d }, part: null };
}

/** Finds the first time phrase in `text` and returns when it means plus the text without it. Null when there's none. */
export function parseWhen(text: string, now = new Date(), tz = TZ): When | null {
  const p = partsIn(now, tz);
  const rel = text.match(REL);
  if (rel) {
    const q = rel[1].toLowerCase().replace(/\s+/g, " ");
    const n = q.startsWith("half") ? 0.5 : q.startsWith("a couple") ? 2 : NUM[q] ?? parseFloat(q);
    if (n > 0 && n <= 1000) return done(text, rel.index!, rel[0], new Date(+now + Math.round(n * UNIT_MS(rel[2]))));
  }
  // a named day, with or without a time
  const cands = [{ c: text.match(DAY_TIME), timeFirst: false }, { c: text.match(TIME_DAY), timeFirst: true }]
    .filter((x): x is { c: RegExpMatchArray; timeFirst: boolean } => !!x.c).sort((a, b) => a.c.index! - b.c.index! || b.c[0].length - a.c[0].length);
  for (const { c, timeFirst } of cands) {
    const g = c.groups ?? {};
    const cl = g.time ? clock(g.time) : null;
    if (g.time && !cl) continue;
    // "buy 2 tomorrow" isn't 2 PM: a time before the day needs "at", am/pm or a colon
    if (timeFirst && !g.at && !/[:ap]|noon|midnight/i.test(g.time!)) continue;
    const day = resolveDay(g, p, !!cl);
    if (!day) continue;
    const base = day.date ?? addDays(p, day.days ?? 0);
    const pd = day.part ? PART_DEFAULT[day.part] : null;
    const hm = cl ? settle(cl, day.part) : pd ? { h: pd[0], mi: pd[1] } : { h: day.days === 0 ? 18 : 9, mi: 0 };
    let t = zoned(base.y, base.m, base.d, hm.h, hm.mi, tz);
    // "friday 9am" said on a Friday after 9 means next week; "today at 9" after 9 AM means 9 PM, after that an hour from now
    if (t <= now && day.weekday !== undefined) t = at(p, (day.days ?? 0) + 7, hm.h, hm.mi, tz);
    if (t <= now && day.days === 0) {
      const pm = cl && !cl.fixed && !day.part && cl.h < 12 ? zoned(base.y, base.m, base.d, cl.h + 12, cl.mi, tz) : null;
      t = pm && pm > now ? pm : new Date(+now + 3600_000);
    }
    return done(text, c.index!, c[0], t);
  }
  // a lone time: the next time the clock shows it ("at 9" at 10 AM → 9 PM; "5pm" at 6 PM → tomorrow)
  const lt = text.match(LONE_TIME);
  const cl = lt ? clock(lt.groups!.t1 ?? lt.groups!.t2 ?? "") : null;
  if (lt && cl) {
    const hours = cl.fixed ? [cl.h] : [cl.h, cl.h + 12].filter((h) => h < 24);
    for (const days of [0, 1]) for (const h of hours) { const t = at(p, days, h, cl.mi, tz); if (t > now) return done(text, lt.index!, lt[0], t); }
  }
  return null;
}

function done(text: string, idx: number, phrase: string, t: Date): When {
  const rest = (text.slice(0, idx) + " " + text.slice(idx + phrase.length)).replace(/\s{2,}/g, " ");
  return { at: t, phrase: phrase.trim(), rest: tidy(rest) };
}
// what's left once the time is taken out: "remind me  to call the bank" → "call the bank"
export function tidy(s: string) {
  return s.replace(/^\s*(?:please\s+)?remind\s+me\b\s*(?:to\b|that\b|about\b|:|,|-)?/i, "").replace(/\s+(?:at|on|by)\s*$/i, "")
    .replace(/^\s*(?:to|at|on|about|that)\b\s+/i, "").replace(/^[\s,:;–—-]+|[\s,;:–—-]+$/g, "").replace(/\s{2,}/g, " ").trim();
}

// ── Kind hints from how the note starts ────────────────
export type Kind = "note" | "task" | "dont-forget" | "remind" | "clip";
export function kindHint(text: string): { kind: Kind; rest: string } | null {
  const t = text.trimStart();
  let m = t.match(/^(?:please\s+)?remind\s+me\b/i);
  if (m) return { kind: "remind", rest: t };
  m = t.match(/^(?:don'?t|do\s+not|dont)\s+forget\b\s*(?:to\b|that\b|about\b|:|,|-)?\s*/i);
  if (m) return { kind: "dont-forget", rest: t.slice(m[0].length) };
  m = t.match(/^(?:todo|to-do|task)\s*[:\-]\s*/i);
  if (m) return { kind: "task", rest: t.slice(m[0].length) };
  return null;
}

// ── Display ───────────────────────────────────────────
/** "Today 8:00 PM", "Tomorrow 9:00 AM", "Fri 3:00 PM" (this week), "Oct 3, 9:00 AM" — in `tz`. */
export function fmtWhen(t: Date | string | number, now = new Date(), tz = TZ) {
  const d = new Date(t), p = partsIn(d, tz), n = partsIn(now, tz);
  const time = d.toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const dayDiff = Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(n.y, n.m - 1, n.d)) / 864e5);
  if (dayDiff === 0) return `Today ${time}`;
  if (dayDiff === 1) return `Tomorrow ${time}`;
  if (dayDiff === -1) return `Yesterday ${time}`;
  if (dayDiff > 1 && dayDiff < 7) return `${WD_SHORT[p.wd]} ${time}`;
  return `${d.toLocaleDateString("en-US", { timeZone: tz, month: "short", day: "numeric", ...(p.y !== n.y ? { year: "numeric" } : {}) })}, ${time}`;
}
// ── Daily (Don't forget): the same list every day, starting over at 12:00 AM in `tz` ──
// A day is its calendar date in the zone ("2026-09-28"); a tick-off belongs to one date, so midnight needs no job.
const z2 = (n: number) => String(n).padStart(2, "0");
export const dayKey = (t: Date | string | number = new Date(), tz = TZ) => { const p = partsIn(new Date(t), tz); return `${p.y}-${z2(p.m)}-${z2(p.d)}`; };
export const shiftDay = (day: string, n: number) => { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
export const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
/** Days of the week as bits, Sunday = 1. */
export const EVERY_DAY = 127;
export const onDay = (days: number, day: string) => ((days >> weekday(day)) & 1) === 1;
/** The instant the clock in `tz` shows `hhmm` ("09:00") on `day`: 9:00 on the clock, DST or not. */
export const clockOn = (day: string, hhmm: string, tz = TZ) => { const [y, m, d] = day.split("-").map(Number); const [h, mi] = hhmm.split(":").map(Number); return zoned(y, m, d, h, mi, tz); };
export const fmtClock = (hhmm: string) => { const [h, mi] = hhmm.split(":").map(Number); return `${h % 12 || 12}:${z2(mi)} ${h < 12 ? "AM" : "PM"}`; };
export function fmtDays(days: number) {
  if ((days & EVERY_DAY) === EVERY_DAY) return "Every day";
  if (days === 62) return "Weekdays";
  if (days === 65) return "Weekends";
  return WD_SHORT.filter((_, i) => (days >> i) & 1).join(" ");
}
// "vitamins by 9am" → 09:00 + "vitamins". A bare hour reads like a named day's (7–11 morning, 1–6 afternoon).
const CLOCK_IN = new RegExp(`(?:\\b(?:by|at|before)\\s+|@\\s*)(?<t1>${TIME})(?![\\w:])|(?<![\\w:])(?<t2>noon|midnight|\\d{1,2}:\\d{2}(?:\\s*[ap]\\.?m\\.?)?|\\d{1,2}\\s*[ap]\\.?m\\.?|\\d{1,2}[ap])(?![\\w:])`, "i");
export function parseClock(text: string): { time: string; phrase: string; rest: string } | null {
  const m = text.match(CLOCK_IN);
  const c = m ? clock(m.groups!.t1 ?? m.groups!.t2 ?? "") : null;
  if (!m || !c) return null;
  const hm = c.h === 0 && c.mi === 0 && c.fixed ? { h: 23, mi: 59 } : settle(c, null); // "by midnight" is the end of the day
  return { time: `${z2(hm.h)}:${z2(hm.mi)}`, phrase: m[0].trim(), rest: tidy(text.slice(0, m.index) + " " + text.slice(m.index! + m[0].length)) };
}
export type DayMark = "done" | "missed" | "late" | "open" | "off" | "new";
/** Where one daily item stands at `now`: today's date, whether it's on today, done, due, late, and the last 7 days. */
export function dailyState(it: { time: string | null; days: number; createdAt: string }, done: { has(day: string): boolean }, now = new Date(), tz = TZ) {
  const today = dayKey(now, tz), born = dayKey(it.createdAt, tz);
  const on = onDay(it.days, today);
  const dueAt = on && it.time ? clockOn(today, it.time, tz) : null;
  const doneToday = done.has(today);
  const late = !!dueAt && !doneToday && +now >= +dueAt;
  const history = [6, 5, 4, 3, 2, 1, 0].map((n) => {
    const day = shiftDay(today, -n);
    const state: DayMark = done.has(day) ? "done" : day < born ? "new" : !onDay(it.days, day) ? "off" : n ? "missed" : late ? "late" : "open";
    return { day, state };
  });
  return { today, on, doneToday, dueAt, late, history };
}

type Delivery = { ready: boolean; target: string } | null | undefined;
export type GoesTo = { words: string; wait: boolean };
/** What anything that turns on a delivery says first: the place it goes to ("" when nothing is sent from here).
 *  `wait`: the place isn't known (not read yet, or it couldn't be), so it isn't turned on until it is. */
export function goesTo(delivery: Delivery, when = ""): GoesTo {
  if (!delivery || (delivery.ready && !delivery.target)) return { words: "Where it goes isn't known yet", wait: true };
  return { words: delivery.ready ? `Goes to ${delivery.target}${when}` : "", wait: false };
}
/** The same for a jot being written: only a reminder, and a daily one that pings at a time, are sent anywhere. */
export function jotGoesTo(kind: Kind, delivery: Delivery, time: string | null, ping: boolean): GoesTo {
  if (kind === "remind") return goesTo(delivery, " when it's due");
  if (kind === "dont-forget" && time && ping) return goesTo(delivery, " if it's late");
  return { words: kind === "dont-forget" && !time && delivery?.ready && delivery.target ? `Late ones go to ${delivery.target}` : "", wait: false };
}

/** For <input type="datetime-local">: the wall clock in `tz`, and back. */
export const toLocalInput = (t: Date | string, tz = TZ) => { const p = partsIn(new Date(t), tz); const z = (n: number) => String(n).padStart(2, "0"); return `${p.y}-${z(p.m)}-${z(p.d)}T${z(p.h)}:${z(p.mi)}`; };
export const fromLocalInput = (v: string, tz = TZ) => { const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/); return m ? zoned(+m[1], +m[2], +m[3], +m[4], +m[5], tz) : null; };
