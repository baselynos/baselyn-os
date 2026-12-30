// A made-up family's month for the Family phone page: the stand-in Google calendar the tests use
// (test/fixtures/fake-gcal.py) and the ideas, coming-up notes and want-to-do list the OS keeps itself (data/family.json).
// Days are counted from today in the OS's zone, so the page always has a today. Nothing here is real.
import "../clock-on.ts"; // (first: its made-up times are on the test clock, test/clock.ts)
import { mkdirSync, writeFileSync } from "node:fs";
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

export const IDEA = { patch: "aaaaaaaaa1", dinner: "aaaaaaaaa2", clash: "aaaaaaaaa3", zoo: "aaaaaaaaa4", passed: "aaaaaaaaa5", done: "aaaaaaaaa6" };
const idea = (id: string, title: string, n: number, from: string, to: string, more: object = {}) => ({
  id, kind: "family", title, start: at(n, from), end: at(n, to), where: "", price: "", total: "", drive: "", weather: "", why: [], tags: [], links: [], note: "",
  by: "juno", at: at(-3, "08:00"), status: "idea", answer: null, hold: null, plan: null, agent: null, ...more,
});

export const demo: Demo = {
  config(cfg) {
    cfg.family = { calendar: "sample-family", work: "sample-work" };
    cfg.jot = { timezone: TZ };
    cfg.hermes = { api: "", profiles: [{ id: "default", name: "Juno" }] };
  },
  seed(box) {
    writeFileSync(join(box.dir, "sample-calendar.json"), JSON.stringify({ calendars: {
      "sample-family": [
        timed("swim", "Swim lesson", 0, "15:00", "15:45", { location: "Millbrook Pool", description: `Bring the blue towel. Door code is password: ${FAKE_KEY}`, htmlLink: "https://calendar.example/event?eid=swim" }),
        allDay("fair", "Harbor Street fair", 1),
        timed("zoo-hold", "Family morning out", 3, "09:00", "13:00", { extendedProperties: { private: { bwosIdea: IDEA.zoo } } }),
        timed("checkup", "Check-up with Dr. Nadia", 10, "09:30", "10:15"),
        timed("recital", "Winter recital", 20, "18:00", "19:00"),
        timed("far", "Far-off trip", 45, "18:00", "19:00"),
      ],
      "sample-work": [timed("walk", "Site walk at Harbor Street Bakery", 1, "14:00", "15:00")],
    } }));
    mkdirSync(join(box.dir, "data"), { recursive: true });
    writeFileSync(join(box.dir, "data", "family.json"), JSON.stringify({
      ideas: [
        idea(IDEA.patch, "Pumpkin patch morning", 5, "09:15", "13:00", { where: "Lantern Farm, Millbrook", price: "$12 each", total: "$36", drive: "25 min each way", weather: "Sunny, 68",
          why: ["The hay ride runs until noon", "Nothing else is on that day"], tags: ["outdoors"], note: `Bring boots. The gate code is token=${FAKE_KEY}`,
          links: [{ label: "The farm's page", url: "https://farm.example/visit" }, { label: "An old link", url: "http://farm.example/old" }] }),
        idea(IDEA.dinner, "Dinner at Harbor Street", 9, "18:00", "20:30", { kind: "date", where: "Harbor Street Bakery", price: "About $60", total: "$60", why: ["The sitter is free that night"] }),
        idea(IDEA.clash, "Morning at the pool", 10, "09:00", "11:00", { where: "Millbrook Pool" }),
        idea(IDEA.zoo, "Zoo morning", 3, "09:00", "13:00", { where: "Millbrook Zoo", status: "planned", answer: { by: "owner", role: "owner", at: at(-1, "09:00") },
          hold: { calendar: "sample-family", eventId: "zoo-hold", link: null },
          plan: { steps: ["Leave by 9:00 AM", "Park in the north lot"], links: [{ label: "Map", url: "https://zoo.example/map" }], checkout: { label: "Pay for tickets", url: "https://zoo.example/pay" }, note: "Pay by Friday.", by: "juno", at: at(-1, "09:30") },
          agent: { profile: "default", session: "20261126_090000_aa11bb", startedAt: at(-1, "09:01"), finishedAt: at(-1, "09:30"), error: null, reply: "Planned." } }),
        idea(IDEA.passed, "Trampoline park", 6, "10:00", "12:00", { status: "passed", answer: { by: "owner", role: "owner", at: at(-1, "10:00"), reason: "crowded" } }),
        idea(IDEA.done, "Beach walk", -2, "09:00", "11:00", { status: "accepted", answer: { by: "priya", role: "family", at: at(-4, "10:00") }, hold: { calendar: "sample-family", eventId: "gone", link: null },
          agent: { profile: "default", session: null, startedAt: at(-4, "10:00"), finishedAt: at(-4, "10:05"), error: null, reply: null } }),
      ],
      comingUp: [{ id: "bbbbbbbbb1", title: "Lantern festival", from: day(12), to: day(13), where: "Lantern Bay", price: "Free", note: "Two nights of lights on the water.", tags: ["evening"], links: [{ label: "The festival's page", url: "https://lantern.example/festival" }], by: "juno", at: at(-2, "08:00") }],
      wishes: [{ id: "ccccccccc1", title: "Bake bread together", where: "Home", note: "", by: day(14), kind: null, added: { by: "owner", role: "owner", at: at(-1, "08:00") }, dropped: null, agent: null }],
      notes: [],
    }));
  },
  env: (box) => ({ BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: join(box.dir, "sample-calendar.json"), TZ: "UTC" }),
};
