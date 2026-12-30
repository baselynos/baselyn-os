// Crew → Schedules, a day at a time (src/views/schedules-day.tsx): what the agents still do today and tomorrow, what went
// wrong, what's done, and what runs so often it would bury the rest. And a job's time the way a person sets it: which
// days and what time, or every so often (Change Time, New Schedule). Pure: test/schedule-day.test.ts.
import type { SchedItem } from "./api.ts";

const MIN = 60_000, DAY = 24 * 60 * MIN;
/** More runs than this in the next day and it's a check, not an event. */
const OFTEN = 4;

// A shortened list (upcomingCut) of a fixed-step schedule goes on by everyMs: the server sends only its first runs
export function runsUntil(i: SchedItem, until: number) {
  const list = i.upcoming.map(Date.parse);
  if (!i.upcomingCut || !i.everyMs || !list.length) return list;
  for (let t = list.at(-1)! + i.everyMs; t <= until && list.length < 20_000; t += i.everyMs) list.push(t);
  return list;
}
const midnight = (now: number, days: number) => { const d = new Date(now); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + days); return +d; };

export type Run = { item: SchedItem; at: number };
export type DayPlan = {
  /** the agents' jobs that need a look: failing, late, or an answer that couldn't be sent */ wrong: SchedItem[];
  /** the computer's own that are failing (nothing on this page can run them again) */ machine: SchedItem[];
  today: Run[]; tomorrow: Run[]; /** newest first */ done: Run[];
  /** runs many times a day */ often: SchedItem[];
  /** the agents' jobs that don't run by themselves right now */ paused: SchedItem[];
};
/** Something for the owner to look at: an agent's job that failed, is late or couldn't send its answer, or one of the
 *  computer's own that's failing. (The tab's count and the page say the same.) */
export const needsLook = (i: SchedItem) => (i.source !== "hermes" ? i.health === "failing" : i.state === "active" && (i.health === "failing" || i.late || !!i.deliveryError));
export function dayPlan(items: readonly SchedItem[], now: number): DayPlan {
  const out: DayPlan = { wrong: [], machine: [], today: [], tomorrow: [], done: [], often: [], paused: [] };
  const today = midnight(now, 0), tomorrow = midnight(now, 1), after = midnight(now, 2);
  for (const item of items) {
    if (item.source !== "hermes") { if (needsLook(item)) out.machine.push(item); else if (item.state === "active") out.often.push(item); continue; }
    if (item.state === "paused" || item.state === "disabled") { out.paused.push(item); continue; }
    if (needsLook(item)) out.wrong.push(item);
    const runs = runsUntil(item, after).filter((t) => t > now), often = runs.filter((t) => t <= now + DAY).length > OFTEN;
    if (often) { out.often.push(item); continue; }
    const last = Date.parse(item.lastRunAt ?? "");
    if (last >= today && last <= now) out.done.push({ item, at: last });
    for (const at of runs) if (at < tomorrow) out.today.push({ item, at }); else if (at < after) out.tomorrow.push({ item, at });
  }
  out.today.sort((a, b) => a.at - b.at); out.tomorrow.sort((a, b) => a.at - b.at); out.done.sort((a, b) => b.at - a.at);
  return out;
}

/** A job's name as the list says it: the agent's own name in front goes (the face says it), and so does a time in
 *  brackets at the end (the row says that too, and Change Time would make it wrong). The whole name is in its panel. */
export function jobName(name: string, agent: string) {
  let n = name.trim();
  const a = agent.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (a) n = n.replace(new RegExp(`^${a}\\s*[—–:|-]\\s*(?=\\S)`, "i"), "").replace(new RegExp(`^${a}\\s+(?=\\S+\\s+\\S)`, "i"), "");
  n = n.replace(/\s*\([^()]*(?:\b\d{1,2}(?::\d\d)?\s*(?:AM|PM)\b|\b\d{1,2}:\d\d\b|\bevery \d+)[^()]*\)\s*$/i, "").replace(/:\s*\d{1,2}(?::\d\d)?\s*(?:AM|PM)\b[^:]*$/i, "");
  if (/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/.test(n)) n = n.replace(/[-_]+/g, " ");
  n = n.trim() || name.trim();
  return n[0].toUpperCase() + n.slice(1);
}

// ── a time, as a person sets it ──────────────────────────
export const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const PLURAL = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
export type When = { kind: "days"; days: number[]; /** 24 hours, "16:15" */ time: string } | { kind: "every"; n: number; unit: "m" | "h" | "d" } | { kind: "own"; text: string };
const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const tidy = (days: number[]) => [...new Set(days)].sort((a, b) => a - b);

/** What Hermes is told: a five-part line for days, "every 2h" for the rest; null while it isn't a time yet. */
export function scheduleOf(w: When): string | null {
  if (w.kind === "own") return w.text.trim().replace(/\s+/g, " ") || null;
  if (w.kind === "every") return Number.isInteger(w.n) && w.n > 0 && w.n < 1000 ? `every ${w.n}${w.unit}` : null;
  const t = /^(\d{1,2}):(\d\d)$/.exec(w.time), days = tidy(w.days);
  if (!t || !days.length || Number(t[1]) > 23 || Number(t[2]) > 59) return null;
  return `${Number(t[2])} ${Number(t[1])} * * ${days.length === 7 ? "*" : same(days, [1, 2, 3, 4, 5]) ? "1-5" : days.join(",")}`;
}
export function whenWords(w: When): string {
  if (w.kind === "own") return w.text.trim();
  if (w.kind === "every") { const u = { m: "minute", h: "hour", d: "day" }[w.unit]; return w.n === 1 ? `every ${u}` : `every ${w.n} ${u}s`; }
  const days = tidy(w.days), [h, m] = w.time.split(":").map(Number);
  const on = days.length === 7 ? "every day" : same(days, [1, 2, 3, 4, 5]) ? "weekdays" : same(days, [0, 6]) ? "weekends" : days.length === 1 ? PLURAL[days[0]] : days.map((d) => DAYS[d]).join(", ");
  return `${on} at ${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
/** The weekdays a cron line's last part names, Sunday 0 (or 7); null: one this can't show (every other day). */
function weekdays(part: string): number[] | null {
  if (part === "*") return [0, 1, 2, 3, 4, 5, 6];
  const out: number[] = [], day = (x: string) => (/^\d$/.test(x) ? Number(x) : DAYS.findIndex((d) => d.toLowerCase() === x.toLowerCase()));
  for (const x of part.split(",")) {
    const m = /^(\d|[a-z]{3})(?:-(\d|[a-z]{3}))?$/i.exec(x), a = m ? day(m[1]) : -1, b = m?.[2] === undefined ? a : day(m[2]);
    if (a < 0 || b < a || b > 7) return null;
    for (let d = a; d <= b; d++) out.push(d % 7);
  }
  return tidy(out);
}
const weekdayIn = (t: Date, tz: string | null) => DAYS.indexOf(new Intl.DateTimeFormat("en-US", { timeZone: tz ?? undefined, weekday: "short" }).format(t) as (typeof DAYS)[number]);
/** The time a job has now, on this browser's clock (`here`). The days and the time are the ones its line names, never the
 *  ones it happens to run at in the next week (a week the clocks change in can miss a day, or run 2:30 at 3:30). Kept on
 *  another clock, its next run says what time that is here, and whether it's a day earlier or later. null: not a time
 *  this can show (twice a day, once a month), so it's shown in its own words. */
export function whenOf(i: SchedItem, here = Intl.DateTimeFormat().resolvedOptions().timeZone): When | null {
  if (i.schedule.kind === "interval" && i.everyMs) {
    const n = i.everyMs / MIN;
    return n % 1440 === 0 ? { kind: "every", n: n / 1440, unit: "d" } : n % 60 === 0 ? { kind: "every", n: n / 60, unit: "h" } : { kind: "every", n, unit: "m" };
  }
  const line = /^(\d{1,2}) (\d{1,2}) \* \* (\S+)$/.exec(i.schedule.kind === "cron" ? i.schedule.text.trim() : ""), days = line && weekdays(line[3]);
  if (days && i.schedule.tz === here) return { kind: "days", days, time: `${line[2].padStart(2, "0")}:${line[1].padStart(2, "0")}` };
  const next = new Date(i.upcoming[0] ?? i.nextRunAt ?? NaN);
  if (!days || Number.isNaN(+next)) return null;
  const moved = next.getDay() - weekdayIn(next, i.schedule.tz) + 7;
  return { kind: "days", days: tidy(days.map((d) => (d + moved) % 7)), time: `${String(next.getHours()).padStart(2, "0")}:${String(next.getMinutes()).padStart(2, "0")}` };
}
