// A made-up family's two weeks for the Calendar phone page, in the stand-in Google calendar the tests use
// (test/fixtures/fake-gcal.py). Days are counted from today in the OS's zone, so the page always has a today.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, dayOf } from "../../src/lib/family.ts";
import type { Demo } from "./demo.ts";

export const TZ = "America/Los_Angeles";
export const FAKE_KEY = "sk-ant-api03-MADEUPmadeupMADEUPmadeup0000";
export const today = () => dayOf(Date.now(), TZ);
const day = (n: number) => addDays(today(), n);
// a clock time on a day, in winter Pacific time (the made-up OS's zone)
const at = (n: number, clock: string) => `${day(n)}T${clock}:00-08:00`;
const timed = (id: string, summary: string, n: number, from: string, to: string, more: object = {}) => ({ id, summary, start: { dateTime: at(n, from) }, end: { dateTime: at(n, to) }, ...more });
const allDay = (id: string, summary: string, n: number, days = 1, more: object = {}) => ({ id, summary, start: { date: day(n) }, end: { date: day(n + days) }, ...more });

export const demo: Demo = {
  config(cfg) {
    cfg.family = { calendar: "sample-family", work: "sample-work" };
    cfg.jot = { timezone: TZ };
  },
  seed(box) {
    writeFileSync(join(box.dir, "sample-calendar.json"), JSON.stringify({ calendars: {
      "sample-family": [
        timed("swim", "Swim lesson", 0, "15:00", "15:45", { location: "Millbrook Pool", description: `Bring the blue towel. Door code is password: ${FAKE_KEY}`,
          htmlLink: "https://calendar.example/event?eid=swim" }),
        allDay("fair", "Harbor Street fair", 1),
        allDay("trip", "Visit Priya", 3, 3, { location: "Lantern Bay" }),
        timed("checkup", "Check-up with Dr. Nadia", 10, "09:30", "10:15"),
        timed("later", "Far-off recital", 20, "18:00", "19:00"),
        timed("past", "Yesterday's dinner", -1, "18:00", "19:00"),
      ],
      "sample-work": [timed("walk", "Site walk at Harbor Street Bakery", 1, "14:00", "15:00")],
    } }));
  },
  env: (box) => ({ BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: join(box.dir, "sample-calendar.json"), TZ: "UTC" }),
};
