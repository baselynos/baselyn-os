// The 5-field cron behind Crew → Schedules (server/cron.ts): parsing, the next runs in a zone across day, month and DST
// boundaries (America/Los_Angeles, the way Hermes reads a profile's `timezone:`), and the schedule in words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { describe, everyWords, instants, nextRun, parseCron, runs } from "../server/cron.ts";

const LA = "America/Los_Angeles";
const Z = (s: string) => Date.parse(s);
const isoRuns = (expr: string, tz: string, from: string, to: string, max?: number) => runs(parseCron(expr), tz, Z(from), Z(to), max).map((t) => new Date(t).toISOString());

test("parses fields, names, steps, ranges and macros", () => {
  const c = parseCron("*/15 9-17/4 1,15 JAN-MAR mon-fri");
  assert.deepEqual(c.minute, [0, 15, 30, 45]);
  assert.deepEqual(c.hour, [9, 13, 17]);
  assert.deepEqual(c.dom, [1, 15]);
  assert.deepEqual(c.month, [1, 2, 3]);
  assert.deepEqual(c.dow, [1, 2, 3, 4, 5]);
  assert.equal(c.domStar, false);
  assert.deepEqual(parseCron("0 0 * * 7").dow, [0], "7 is Sunday too");
  assert.deepEqual(parseCron("0 0 * * 5-7").dow, [0, 5, 6]);
  assert.deepEqual(parseCron("5/20 * * * *").minute, [5, 25, 45], "a/n runs from a to the end");
  assert.deepEqual(parseCron("@daily"), { ...parseCron("0 0 * * *"), expr: "@daily" });
  assert.equal(parseCron("@hourly").minute.join(), "0");
  for (const bad of ["* * * *", "* * * * * *", "60 * * * *", "0 24 * * *", "0 0 0 * *", "5-1 * * * *", "0 0 * * fri-mon", "*/0 * * * *", "@reboot", "x * * * *"]) {
    assert.throws(() => parseCron(bad), `"${bad}" should be refused`);
  }
});

test("next runs cross the day, month and year in the schedule's zone", () => {
  // 8 AM Pacific every day, stored the way Mira's store has it (UTC)
  assert.deepEqual(isoRuns("0 15 * * *", "UTC", "2026-09-28T16:00:00Z", "2026-10-01T00:00:00Z"),
    ["2026-09-29T15:00:00.000Z", "2026-09-30T15:00:00.000Z"]);
  // late evening in LA is the next UTC day
  assert.deepEqual(isoRuns("30 23 * * *", LA, "2026-09-30T00:00:00Z", "2026-10-02T12:00:00Z"),
    ["2026-09-30T06:30:00.000Z", "2026-10-01T06:30:00.000Z", "2026-10-02T06:30:00.000Z"]);
  // the 1st of every 2nd month (Hermes job 9eeca3e228a0's shape)
  assert.deepEqual(isoRuns("0 9 1 */2 *", "UTC", "2026-09-01T09:00:00Z", "2027-02-01T00:00:00Z"),
    ["2026-11-01T09:00:00.000Z", "2027-01-01T09:00:00.000Z"]);
  // New Year's Eve at 11 PM Pacific rolls into the next UTC year
  assert.deepEqual(isoRuns("0 23 31 12 *", LA, "2026-12-01T00:00:00Z", "2027-01-02T00:00:00Z"), ["2027-01-01T07:00:00.000Z"]);
  // strictly after: a run exactly at `after` is the one that just happened
  assert.equal(new Date(nextRun(parseCron("0 15 * * *"), "UTC", Z("2026-09-29T15:00:00Z"))!).toISOString(), "2026-09-30T15:00:00.000Z");
  // weekdays only; Sunday is 0
  assert.deepEqual(isoRuns("0 18 * * 0", LA, "2026-09-28T02:00:00Z", "2026-10-12T00:00:00Z"), ["2026-10-05T01:00:00.000Z"], "Sunday 6 PM PT is Monday 01:00Z");
  assert.equal(isoRuns("30 23 * * 1-5", "UTC", "2026-10-02T23:30:00Z", "2026-10-06T00:00:00Z").join(), "2026-10-05T23:30:00.000Z", "Fri → Mon");
  // both day fields restricted: either one (croniter / vixie)
  assert.deepEqual(isoRuns("0 12 13 * 5", "UTC", "2026-11-01T00:00:00Z", "2026-11-16T00:00:00Z"),
    ["2026-11-06T12:00:00.000Z", "2026-11-13T12:00:00.000Z"], "Friday the 6th, then the 13th (also a Friday)");
  assert.deepEqual(isoRuns("0 12 10 * 5", "UTC", "2026-11-01T00:00:00Z", "2026-11-14T00:00:00Z"),
    ["2026-11-06T12:00:00.000Z", "2026-11-10T12:00:00.000Z", "2026-11-13T12:00:00.000Z"]);
  // a leap-day schedule waits for the leap year; an impossible date never runs
  assert.equal(new Date(nextRun(parseCron("0 0 29 2 *"), "UTC", Z("2026-03-01T00:00:00Z"))!).toISOString(), "2028-02-29T00:00:00.000Z");
  assert.equal(nextRun(parseCron("0 0 31 2 *"), "UTC", Z("2026-01-01T00:00:00Z")), null);
  // the cap
  assert.equal(runs(parseCron("* * * * *"), "UTC", Z("2026-01-01T00:00:00Z"), Z("2026-01-08T00:00:00Z"), 400).length, 400);
});

test("DST in America/Los_Angeles: wall-clock times stay put, skipped times run an hour late, repeated ones run once", () => {
  // 9 AM stays 9 AM across the November change: 16:00Z (PDT) → 17:00Z (PST)
  assert.deepEqual(isoRuns("0 9 * * *", LA, "2026-10-31T00:00:00Z", "2026-11-03T00:00:00Z"),
    ["2026-10-31T16:00:00.000Z", "2026-11-01T17:00:00.000Z", "2026-11-02T17:00:00.000Z"]);
  // and across the March change: 17:00Z (PST) → 16:00Z (PDT)
  assert.deepEqual(isoRuns("0 9 * * *", LA, "2026-03-07T00:00:00Z", "2026-03-10T00:00:00Z"),
    ["2026-03-07T17:00:00.000Z", "2026-03-08T16:00:00.000Z", "2026-03-09T16:00:00.000Z"]);
  // 2:30 AM doesn't exist on 2026-03-08; it runs at 3:30 PDT (10:30Z), like Hermes (zoneinfo fold=0)
  assert.deepEqual(isoRuns("30 2 * * *", LA, "2026-03-07T00:00:00Z", "2026-03-10T00:00:00Z"),
    ["2026-03-07T10:30:00.000Z", "2026-03-08T10:30:00.000Z", "2026-03-09T09:30:00.000Z"]);
  // 1:30 AM happens twice on 2026-11-01; it runs once, the first time (PDT)
  assert.deepEqual(isoRuns("30 1 * * *", LA, "2026-10-31T00:00:00Z", "2026-11-03T00:00:00Z"),
    ["2026-10-31T08:30:00.000Z", "2026-11-01T08:30:00.000Z", "2026-11-02T09:30:00.000Z"]);
  assert.deepEqual(instants(LA, 2026, 11, 1, 1, 30).map((t) => new Date(t).toISOString()), ["2026-11-01T08:30:00.000Z", "2026-11-01T09:30:00.000Z"]);
  assert.deepEqual(instants(LA, 2026, 3, 8, 2, 30).map((t) => new Date(t).toISOString()), ["2026-03-08T10:30:00.000Z"]);
  // half-hourly through the repeated hour: each wall time once (Hermes: croniter on the wall clock, first fold)
  assert.deepEqual(isoRuns("*/30 * * * *", LA, "2026-11-01T07:45:00Z", "2026-11-01T10:40:00Z"),
    ["2026-11-01T08:00:00.000Z", "2026-11-01T08:30:00.000Z", "2026-11-01T10:00:00.000Z", "2026-11-01T10:30:00.000Z"]);
  // and if we're already in the second 1:xx (PST), the first fold is past: the next run is later that hour, not an hour back
  assert.equal(new Date(nextRun(parseCron("45 1 * * *"), LA, Z("2026-11-01T09:10:00Z"))!).toISOString(), "2026-11-01T09:45:00.000Z");
});

test("says the schedule in words, in the viewer's zone", () => {
  const sep = Z("2026-09-28T20:00:00Z"), jan = Z("2027-01-15T20:00:00Z");
  const d = (expr: string, tz: string, at = sep, show = LA) => describe(parseCron(expr), tz, show, at);
  assert.equal(d("0 15 * * *", "UTC"), "Every day at 8:00 AM PT");
  assert.equal(d("0 15 * * *", "UTC", jan), "Every day at 7:00 AM PT", "the same UTC job is 7 AM in winter");
  assert.equal(d("0 15,16 * * *", "UTC"), "Every day at 8:00 AM and 9:00 AM PT");
  assert.equal(d("30 23 * * 1-5", "UTC"), "Weekdays at 4:30 PM PT");
  assert.equal(d("0 1 * * 1", "UTC"), "Sundays at 6:00 PM PT", "Monday 01:00 UTC is Sunday evening in LA");
  assert.equal(d("0 1 * * *", "UTC"), "Every day at 6:00 PM PT");
  assert.equal(d("0 1 1 * *", "UTC"), "On the 1st at 1:00 AM UTC", "a day of the month can't move back a day: kept in its own zone");
  assert.equal(d("0 9 1 */2 *", "UTC"), "On the 1st of every 2nd month at 2:00 AM PT");
  assert.equal(d("0 11 */3 * *", "UTC"), "Every 3rd day of the month at 4:00 AM PT");
  assert.equal(d("0 18 * * 0", LA), "Sundays at 6:00 PM PT");
  assert.equal(d("0 0 * * 6,0", LA), "Weekends at 12:00 AM PT");
  assert.equal(d("0 8-17 * * 1-5", LA), "Weekdays, every hour from 8:00 AM to 5:00 PM PT");
  assert.equal(d("*/15 * * * *", "UTC"), "Every 15 minutes");
  assert.equal(d("5 * * * *", "UTC"), "Every hour at :05");
  assert.equal(d("0 */6 * * *", "UTC"), "Every 6 hours at :00");
  assert.equal(d("0 15 * * *", "UTC", sep, "UTC"), "Every day at 3:00 PM UTC");
  assert.equal(everyWords(60_000), "Every minute");
  assert.equal(everyWords(60 * 60_000), "Every hour");
  assert.equal(everyWords(1440 * 60_000), "Every 24 hours");
  assert.equal(everyWords(30 * 60_000), "Every 30 minutes");
  assert.equal(everyWords(15_000), "Every 15 s");
});
