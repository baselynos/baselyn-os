// Crew → Schedules' day view (src/lib/schedule-day.ts): what's left today and tomorrow, what's wrong, what runs so often
// it's folded away, a job's name without what the row already says, and a time as days + a clock time, both ways.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SchedItem } from "../src/lib/api.ts";
import { dayPlan, jobName, needsLook, scheduleOf, whenOf, whenWords } from "../src/lib/schedule-day.ts";

// The times below are one reader's clock, so it's the same clock wherever this runs.
process.env.TZ = "America/Los_Angeles";
const MIN = 60_000, H = 60 * MIN, iso = (t: number) => new Date(t).toISOString();
const NOON = +new Date(2026, 11, 30, 12, 0), at = (day: number, h: number, m = 0) => +new Date(2026, 11, day, h, m);
const job = (id: string, p: Partial<SchedItem>): SchedItem => ({ source: "hermes", id, name: id, agent: "Mira", profile: "default", store: "default", kind: "agent", schedule: { kind: "cron", text: "0 9 * * *", human: "", tz: "UTC" },
  state: "active", pausedAt: null, pausedReason: null, health: "ok", nextRunAt: null, lastRunAt: null, late: false, lateBySec: null, lastStatus: null, lastError: null, deliveryError: null, failureStreak: 0, note: null, deliver: [], onFailure: [],
  model: null, provider: null, modelNote: null, script: null, skills: [], toolsets: [], prompt: null, workdir: null, createdAt: null, runsDone: null, runsLimit: null, outputs: null, upcoming: [], upcomingCut: false, everyMs: null, ...p });
const ids = (l: ({ item: SchedItem } | SchedItem)[]) => l.map((x) => ("item" in x ? x.item.id : x.id));

test("a day: what's left today by time, tomorrow's, what's done, and the checks that run all day kept out of it", () => {
  const plan = dayPlan([
    job("evening", { upcoming: [at(30, 20), at(31, 20)].map(iso) }),
    job("twice", { upcoming: [at(30, 14, 30), at(30, 22, 30), at(31, 14, 30)].map(iso), lastRunAt: iso(at(29, 22, 30)) }),
    job("morning", { upcoming: [iso(at(31, 8))], lastRunAt: iso(at(30, 8)) }),
    job("guard", { upcoming: [1, 2, 3].map((n) => iso(NOON + n * 5 * MIN)), upcomingCut: true, everyMs: 5 * MIN, lastRunAt: iso(NOON - MIN) }),
    job("off", { state: "paused", upcoming: [] }),
    job("os loop", { source: "os", upcoming: [iso(NOON + MIN)] }),
    job("logs", { source: "system", health: "failing", upcoming: [iso(at(30, 17))] }),
    job("gone", { state: "done", lastRunAt: iso(at(1, 9)) }),
  ], NOON);
  assert.deepEqual(plan.today.map((r) => [r.item.id, r.at]), [["twice", at(30, 14, 30)], ["evening", at(30, 20)], ["twice", at(30, 22, 30)]]);
  assert.deepEqual(ids(plan.tomorrow), ["morning", "twice", "evening"]);
  assert.deepEqual(ids(plan.done), ["morning"]);
  assert.deepEqual(ids(plan.often), ["guard", "os loop"]);
  assert.deepEqual(ids(plan.paused), ["off"]);
  assert.deepEqual(ids(plan.machine), ["logs"], "a timer of the computer's that fails is said apart: it can't be run again from here");
  assert.deepEqual(ids(plan.wrong), []);
});

test("what's wrong comes first: a failed run, a late one, an answer that wasn't sent; never a paused job's old failure", () => {
  const plan = dayPlan([
    job("failed", { health: "failing", upcoming: [iso(at(31, 5))] }), job("late", { late: true }), job("unsent", { deliveryError: "no channel" }),
    job("paused", { state: "paused", health: "failing" }), job("fine", {}),
    job("often and failing", { health: "failing", upcoming: [iso(NOON + MIN)], upcomingCut: true, everyMs: MIN }),
  ], NOON);
  assert.deepEqual(ids(plan.wrong), ["failed", "late", "unsent", "often and failing"]);
});

test("a job's name without what its row already says", () => {
  assert.equal(jobName("Apollo weekday shoot card (8 PM PT)", "Apollo"), "Weekday shoot card");
  assert.equal(jobName("Mira — connect the dots (email + calendar → past work)", "Mira"), "Connect the dots (email + calendar → past work)");
  assert.equal(jobName("Mira — meeting prep (90–150 min before)", "Mira"), "Meeting prep (90–150 min before)");
  assert.equal(jobName("Daily AI usage snapshot: 8 AM Pacific", "Mira"), "Daily AI usage snapshot");
  assert.equal(jobName("Staged Hermes update prep (daily 4:15 PM PT)", "Otto"), "Staged Hermes update prep");
  assert.equal(jobName("otto-weekly-home-lab-update-audit", "Otto"), "Weekly home lab update audit");
  assert.equal(jobName("Otto", "Otto"), "Otto");
  assert.equal(jobName("Codex quota check: 3 days before reset", "Mira"), "Codex quota check: 3 days before reset");
});

test("a time as days and a clock time, or every so often, and back", () => {
  assert.equal(scheduleOf({ kind: "days", days: [1, 2, 3, 4, 5], time: "16:15" }), "15 16 * * 1-5");
  assert.equal(scheduleOf({ kind: "days", days: [6, 5, 4, 3, 2, 1, 0], time: "08:00" }), "0 8 * * *");
  assert.equal(scheduleOf({ kind: "days", days: [5, 1, 3], time: "9:05" }), "5 9 * * 1,3,5");
  assert.equal(scheduleOf({ kind: "days", days: [], time: "09:00" }), null, "no day picked");
  assert.equal(scheduleOf({ kind: "days", days: [1], time: "" }), null);
  assert.equal(scheduleOf({ kind: "every", n: 2, unit: "h" }), "every 2h");
  assert.equal(scheduleOf({ kind: "every", n: 0, unit: "h" }), null);
  assert.equal(whenWords({ kind: "days", days: [1, 2, 3, 4, 5], time: "16:15" }), "weekdays at 4:15 PM");
  assert.equal(whenWords({ kind: "days", days: [0], time: "00:05" }), "Sundays at 12:05 AM");
  assert.equal(whenWords({ kind: "days", days: [1, 3], time: "12:00" }), "Mon, Wed at 12:00 PM");
  assert.equal(whenWords({ kind: "every", n: 1, unit: "h" }), "every hour");
  // a job kept in another zone: the days and time are this clock's, from the runs it has coming up
  const week = [at(30, 15, 30), at(31, 15, 30), +new Date(2027, 0, 1, 15, 30), +new Date(2027, 0, 4, 15, 30), +new Date(2027, 0, 5, 15, 30)].map(iso);
  assert.deepEqual(whenOf(job("ts", { schedule: { kind: "cron", text: "30 23 * * 1-5", human: "", tz: "UTC" }, upcoming: week })), { kind: "days", days: [1, 2, 3, 4, 5], time: "15:30" });
  assert.deepEqual(whenOf(job("iv", { schedule: { kind: "interval", text: "every 360m", human: "", tz: null }, everyMs: 6 * H })), { kind: "every", n: 6, unit: "h" });
  assert.equal(whenOf(job("two", { schedule: { kind: "cron", text: "30 14,22 * * *", human: "", tz: "UTC" }, upcoming: week })), null, "twice a day isn't one time");
  assert.equal(whenOf(job("month", { schedule: { kind: "cron", text: "0 9 1 * *", human: "", tz: "UTC" }, upcoming: week.slice(0, 1) })), null, "once a month isn't Wednesdays");
});

test("the days a job runs on are its own line's, in a week the clocks change in too, and in another zone", () => {
  const was = process.env.TZ;
  try {
    process.env.TZ = "America/Los_Angeles"; // (clocks went back on Sunday, November 1, 2026)
    const cron = (text: string, tz: string, next: string[], more = {}) => whenOf(job("c", { schedule: { kind: "cron", text, human: "", tz }, upcoming: next, ...more }));
    // Monday 9:01 AM, October 26: the next 168 hours stop an hour short of next Monday's run
    const rest = ["2026-10-27T16:00:00Z", "2026-10-28T16:00:00Z", "2026-10-29T16:00:00Z", "2026-10-30T16:00:00Z"];
    assert.deepEqual(cron("0 9 * * 1-5", "America/Los_Angeles", rest), { kind: "days", days: [1, 2, 3, 4, 5], time: "09:00" });
    assert.deepEqual(cron("0 9 * * 1", "America/Los_Angeles", [], { nextRunAt: "2026-11-02T17:00:00Z" }), { kind: "days", days: [1], time: "09:00" }, "none this week: its next run says the time");
    assert.deepEqual(cron("30 2 * * MON,thu", "UTC", ["2026-12-31T02:30:00Z"]), { kind: "days", days: [0, 3], time: "18:30" }, "early Monday in UTC is Sunday evening here");
    assert.deepEqual(cron("0 9 * * 5-7", "America/Los_Angeles", ["2027-01-01T17:00:00Z"]), { kind: "days", days: [0, 5, 6], time: "09:00" });
    for (const text of ["0 9 * * */2", "0 9 * * 5#1", "0 9 * * 6-2"]) assert.equal(cron(text, "UTC", rest), null, `${text} is shown in its own words`);
    assert.equal(cron("0 9 * * 1", "UTC", []), null, "on another clock, and no run to read the time here from");
    // on the owner's own clock the line says the time, whatever the next run does (2:30 AM isn't there on March 14, 2027)
    assert.deepEqual(cron("30 2 * * *", "America/Los_Angeles", ["2027-03-14T10:30:00Z"]), { kind: "days", days: [0, 1, 2, 3, 4, 5, 6], time: "02:30" });
  } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
});

test("the tab counts what the page says needs a look, no more and no less", () => {
  const items = [job("failed", { health: "failing" }), job("late", { late: true }), job("unsent", { deliveryError: "x" }), job("paused", { state: "paused", health: "failing" }), job("logs", { source: "system", health: "failing" }), job("fine", {})];
  const plan = dayPlan(items, NOON);
  assert.equal(items.filter(needsLook).length, plan.wrong.length + plan.machine.length);
  assert.deepEqual(items.filter(needsLook).map((i) => i.id), ["failed", "late", "unsent", "logs"]);
});
