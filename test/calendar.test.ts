// The Calendar: its rules (src/lib/calendar.ts), its reader (server/calendar.ts), its route and the OS's own dates
// (server/calendar-dates.ts) on a throwaway OS, and what an add-on can bring. The page itself: calendar-browser.test.ts.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { ChildProcess } from "node:child_process";
import { SERVER_ADDONS } from "../addons/server.ts";
import type { ServerAddon } from "../server/addon-kit.ts";
import { datedEvent, readCalendar, type DateSource, type DatedRow } from "../server/calendar.ts";
import { asRange, daysOf, inDayOrder, inRange, isBirthday, isDay, isImportant, isLate, isOn, monthGrid, monthStart, namesThatFit, whichOne, type CalendarEvent } from "../src/lib/calendar.ts";
import { featureOff, resolveFeatures } from "../src/lib/instance-defs.ts";
import { seedAfter } from "../src/lib/navigation.ts";
import { dayKey, shiftDay } from "../src/lib/when.ts";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";

const NOVEMBER = { from: "2026-11-01", to: "2026-12-01" };
const thing = (title: string, more: Partial<CalendarEvent> = {}): CalendarEvent => ({ id: title, title, start: "2026-11-10", allDay: true, sourceId: "s", sourceLabel: "S", category: "confirmed", busy: false, ...more });

// ── the rules ──
test("a day is a real one, and a range is two of them in order, three months at most", () => {
  for (const day of ["2028-02-29", "2026-11-01"]) assert.ok(isDay(day), day);
  for (const day of ["2027-02-29", "2026-02-30", "2026-1-01", "2026-11-01T00:00", "", null, 20261101]) assert.ok(!isDay(day), String(day));
  assert.deepEqual(asRange("2026-01-01", "2026-04-04"), { from: "2026-01-01", to: "2026-04-04" }, "93 days");
  for (const [from, to] of [["2026-01-01", "2026-04-05"], ["2026-11-01", "2026-11-01"], ["2026-11-02", "2026-11-01"], ["2026-02-30", "2026-03-05"], ["1999-12-31", "2000-01-05"], ["2100-12-20", "2101-01-02"], [null, "2026-11-01"]]) assert.equal(asRange(from, to), null, `${from} to ${to}`);
  assert.ok(asRange("2100-12-20", "2101-01-01"), "the last day there is, whole");
});

test("which days a thing is on: an all-day end is the day after, and what ends at midnight isn't on the next day", () => {
  const timed = (start: string, end?: string) => thing("Shift", { allDay: false, start, end });
  for (const [e, first, last] of [
    [thing("One day"), "2026-11-10", "2026-11-10"],
    [thing("Two days", { end: "2026-11-12" }), "2026-11-10", "2026-11-11"],
    [timed("2026-12-24T23:00:00-08:00", "2026-12-25T00:00:00-08:00"), "2026-12-24", "2026-12-24"],
    [timed("2026-12-25T07:00:00Z", "2026-12-25T08:00:00Z"), "2026-12-24", "2026-12-24"], // (that same hour, written in UTC)
    [timed("2026-12-24T23:00:00-08:00", "2026-12-25T00:30:00-08:00"), "2026-12-24", "2026-12-25"],
    [timed("2026-12-25T00:00:00-08:00", "2026-12-25T00:00:00-08:00"), "2026-12-25", "2026-12-25"], // (no length)
    [timed("2026-12-25T00:00:00-08:00"), "2026-12-25", "2026-12-25"],
    [timed("2026-11-01T22:00:00-08:00", "2026-11-02T00:00:00-08:00"), "2026-11-01", "2026-11-01"], // (the night the clocks go back: 25 hours)
    [timed("2026-03-08T00:30:00-08:00", "2026-03-08T23:30:00-07:00"), "2026-03-08", "2026-03-08"], // (and forward: 23)
  ] as const) {
    assert.deepEqual(daysOf(e), { first, last }, `${e.start} to ${e.end}`);
    assert.ok(isOn(e, first) && isOn(e, last) && !isOn(e, shiftDay(first, -1)) && !isOn(e, shiftDay(last, 1)));
  }
  const two = thing("Two days", { end: "2026-11-12" });
  assert.ok(inRange(two, { from: "2026-11-11", to: "2026-11-20" }), "its last day is the range's first");
  assert.ok(!inRange(two, { from: "2026-11-12", to: "2026-11-20" }) && !inRange(two, { from: "2026-11-01", to: "2026-11-10" }));
});

test("a day's things in order: what matters, a birthday, all day, by the clock in any zone, and a break last", () => {
  const given = [
    thing("Break", { start: "2026-11-08", end: "2026-11-20" }),
    thing("Noon", { allDay: false, start: "2026-11-10T20:00:00Z" }),
    thing("Nine", { allDay: false, start: "2026-11-10T09:00:00-08:00" }),
    thing("Visit", { end: "2026-11-12" }),
    thing("Sam turns six", { milestone: "birthday" }),
    thing("Must", { allDay: false, start: "2026-11-10T17:00:00-08:00", priority: "required" }),
  ];
  const was = given.map((e) => e.title);
  assert.deepEqual(inDayOrder(given).map((e) => e.title), ["Must", "Sam turns six", "Visit", "Nine", "Noon", "Break"]);
  assert.deepEqual(given.map((e) => e.title), was, "the list it was given is left alone");
  assert.ok(isImportant(given[5]) && !isImportant(given[4]) && isBirthday(given[4]));
});

test("late: due, past its time and not ticked; an appointment that's over isn't", () => {
  const now = Date.parse("2026-11-10T12:00:00-08:00"), late = (e: CalendarEvent, done = false) => isLate(e, done, "2026-11-10", now);
  const due = (more: Partial<CalendarEvent>) => thing("Due", { category: "deadline", ...more });
  assert.ok(late(due({ start: "2026-11-09" })));
  assert.ok(!late(due({ start: "2026-11-09" }), true), "ticked");
  assert.ok(!late(due({})), "due today isn't late yet");
  assert.ok(!late(due({ start: "2026-11-08", end: "2026-11-11" })), "its last day is today");
  assert.ok(late(due({ allDay: false, start: "2026-11-10T11:59:00-08:00" })));
  assert.ok(!late(due({ allDay: false, start: "2026-11-10T20:01:00Z" })));
  assert.ok(!late(thing("Call", { allDay: false, start: "2026-11-09T09:00:00-08:00" })));
});

test("the month: whole weeks with every day of it, and a cell names what fits with a line kept for the rest", () => {
  for (const [day, first, last, weeks] of [["2026-11-16", "2026-11-01", "2026-12-05", 5], ["2026-02-10", "2026-02-01", "2026-02-28", 4], ["2026-08-31", "2026-07-26", "2026-09-05", 6]] as const) {
    const grid = monthGrid(day);
    assert.deepEqual([grid[0], grid.at(-1), grid.length], [first, last, weeks * 7], day);
    assert.equal(new Set(grid).size, grid.length);
  }
  assert.deepEqual([monthStart("2026-11-30"), monthStart("2026-11-30", 2), monthStart("2026-01-31", -1)], ["2026-11-01", "2027-01-01", "2025-12-01"]);
  assert.deepEqual([0, 1, 3, 4, 6].map((n) => namesThatFit(n, 5)), [0, 1, 3, 3, 3]);
  assert.deepEqual([1, 3, 4].map((n) => namesThatFit(n, 3)), [1, 3, 2], "three fit; four are two and +2");
  assert.deepEqual([1, 2, 3].map((n) => namesThatFit(n, 2)), [1, 2, 1]);
  assert.deepEqual([0, 1, 3].map((n) => namesThatFit(n, 0)), [0, 0, 0]);
});

test("a bar saved before a view came along gets it beside the one it belongs with; where the owner put it wins", () => {
  const bar = { top: ["command", "agents", "files"], bottom: ["settings"] };
  assert.deepEqual(seedAfter(bar, ["calendar"], "command"), { top: ["command", "calendar", "agents", "files"], bottom: ["settings"] });
  assert.deepEqual(seedAfter(bar, ["web", "notes"], "files").top, ["command", "agents", "files", "web", "notes"]);
  assert.deepEqual(seedAfter(bar, ["help"], "settings"), { top: bar.top, bottom: ["settings", "help"] });
  assert.deepEqual(seedAfter(bar, ["web"], "gone").top.at(-1), "web", "the one it belongs with isn't there: at the end");
  const own = { top: ["agents"], bottom: ["calendar", "settings"] };
  assert.equal(seedAfter(own, ["calendar"], "command"), own);
});

// ── the reader ──
const from = (id: string, rows: DatedRow[], more: Partial<DateSource> = {}): DateSource => ({ id, label: id.toUpperCase(), enabled: true, read: () => rows, ...more });
const row = (id: string, start: string, more: Partial<DatedRow> = {}): DatedRow => ({ id, title: id, start, allDay: isDay(start), category: "deadline", ...more });

test("a saved tick is still on the same thing: its key never changes", () => {
  const jot = { id: "os-jot", label: "Reminders" };
  const allDay = datedEvent(row("task-1", "2026-11-10"), jot)!, timed = datedEvent(row("task-1", "2026-11-10T09:00:00-08:00"), jot)!;
  // (what the OS wrote in marks.json before 2026-12-31, when this reader was rewritten)
  assert.equal(allDay.id, "ed7ac9da5fcdef59817345b7d9d5f6b9");
  assert.equal(allDay.completionKey, "4d6afb080907f180ae8feb401bbc2f5c4eb11c405894cd8dce654ca965867ddc/2026-11-10");
  assert.equal(timed.completionKey, "4d6afb080907f180ae8feb401bbc2f5c4eb11c405894cd8dce654ca965867ddc/2026-11-10T17:00:00.000Z");
});

test("a row without a real date isn't shown, and nothing odd in one gets through", () => {
  const about = { id: "s", label: "S" };
  for (const bad of [row("", "2026-11-10"), row("a", "2026-02-30"), row("a", "soon"), row("a", "2026-11-10T09:00:00", { allDay: false }), row("a", "2026-02-30T09:00:00Z"), row("a", "2026-02-28T09:00:00Z", { end: "2026-02-30T09:00:00Z" }), { ...row("a", "x"), start: null },
    row("a", "2026-11-10", { end: "2026-11-10" }), row("a", "2026-11-10T09:00:00Z", { end: "2026-11-10T08:00:00Z" }), row("a", "2026-11-10", { end: "2026-11-10T08:00:00Z" })]) assert.equal(datedEvent(bad, about), null, JSON.stringify(bad));
  const e = datedEvent(row("a", "2026-11-10", { title: "  Two\n\n words  ", category: "toString", busy: true, priority: "loud", milestone: "party", sourceUrl: "javascript:alert(1)", description: "x".repeat(9000) }), about)!;
  assert.deepEqual([e.title, e.category, e.busy, e.priority, e.milestone, e.sourceUrl, e.description!.length], ["Two words", "needs-review", false, undefined, undefined, undefined, 1500]);
  for (const url of ["http://example.com/a", "https://me:pass@example.com/a", "file:///etc/hosts", "not a page"]) assert.equal(datedEvent(row("a", "2026-11-10", { sourceUrl: url }), about)!.sourceUrl, undefined, url);
  assert.equal(datedEvent(row("a", "2026-11-10", { sourceUrl: "https://example.com/a?b=1" }), about)!.sourceUrl, "https://example.com/a?b=1");
  assert.equal(datedEvent(row("a", "2026-11-10", { title: " " }), about)!.title, "Untitled");
  assert.equal(datedEvent(row("a", "2026-11-10", { category: "confirmed", busy: true }), about)!.busy, true);
});

test("everything in the range, earliest first; one that fails is named and never says why; one that's off is never read", async () => {
  const feed = await readCalendar(NOVEMBER, [
    from("b", [row("late", "2026-11-20"), row("before", "2026-10-31"), row("after", "2026-12-01"), row("first", "2026-11-01")]),
    from("a", [row("same", "2026-11-05"), row("same", "2026-11-05"), row("first", "2026-11-02T09:00:00-08:00")]),
    from("broken", [], { read: () => { throw new Error("/home/someone/secret.sqlite is locked"); } }),
    from("slow", [], { read: async () => { throw new Error("token abc123 refused"); } }),
    from("off", [], { enabled: false, read: () => assert.fail("a source that's off was read") }),
    from("huge", Array.from({ length: 5001 }, (_, i) => row(`n${i}`, "2026-11-10"))),
  ]);
  assert.deepEqual(feed.events.map((e) => [e.sourceId, e.title]), [["b", "first"], ["a", "first"], ["a", "same"], ["b", "late"]]);
  assert.deepEqual(feed.errors.map((e) => e.sourceId), ["broken", "slow", "huge"]);
  assert.deepEqual(Object.fromEntries(feed.sources.map((s) => [s.id, [s.status, s.itemCount]])), { a: ["connected", 2], b: ["connected", 2], broken: ["error", undefined], huge: ["error", undefined], off: ["off", undefined], slow: ["error", undefined] });
  assert.doesNotMatch(JSON.stringify(feed), /secret|abc123|locked|refused/);
  assert.deepEqual(feed.range, NOVEMBER);
});

test("a calendar an add-on reads by itself comes with its own sources and its own word on what failed", async () => {
  const asked: unknown[] = [], theirs = thing("Dentist", { sourceId: "theirs", sourceLabel: "Theirs", start: "2026-11-12" });
  const feed = await readCalendar(NOVEMBER, [from("a", [row("one", "2026-11-05")])], [
    { id: "box", label: "Their calendars", read: async (range) => { asked.push(range); return { sources: [{ id: "theirs", label: "Theirs", status: "partial" }], events: [theirs, { ...theirs, id: "x", start: "2026-12-25" }], errors: [{ sourceId: "theirs", message: "One calendar couldn't be read." }] }; } },
    { id: "down", label: "Another", read: async () => { throw new Error("no route to 10.0.0.9"); } },
  ]);
  assert.deepEqual(asked, [NOVEMBER]);
  assert.deepEqual(feed.events.map((e) => e.title), ["one", "Dentist"], "and only what's in the range");
  assert.deepEqual(feed.sources.map((s) => [s.label, s.status, s.itemCount]), [["A", "connected", 1], ["Another", "error", undefined], ["Theirs", "partial", 1]]);
  assert.deepEqual(feed.errors.map((e) => e.message), ["One calendar couldn't be read.", "Another couldn't be read."]);
});

test("a calendar that never answers, or gives a date there isn't, costs only itself", async () => {
  const read = (id: string, give: () => unknown) => ({ id, label: id.toUpperCase(), read: async () => give() as any });
  const about = (id: string) => ({ id, label: id.toUpperCase(), status: "connected" as const }), theirs = (id: string, more: object) => ({ ...thing(id), id, sourceId: "odd", sourceLabel: "ODD", ...more });
  const asked = Date.now(), feed = await readCalendar(NOVEMBER, [from("fine", [row("one", "2026-11-05")]), from("hung", [], { read: () => new Promise(() => {}) })], [
    read("silent", () => new Promise(() => {})),
    read("nothing", () => undefined),
    read("odd", () => ({ sources: [about("odd")], errors: [], events: [theirs("good", { start: "2026-11-06" }), theirs("no day", { start: "2026-02-30" }), theirs("no start", { start: undefined }),
      theirs("no time", { allDay: false, start: "soon" }), theirs("no end", { start: "2026-11-06", end: "2026-11-31" })] })),
  ], 100);
  assert.ok(Date.now() - asked < 5000);
  assert.deepEqual(feed.events.map((e) => e.title), ["one", "good"]);
  assert.deepEqual(feed.errors.map((e) => e.sourceId).sort(), ["hung", "nothing", "silent"]);
  assert.equal(feed.sources.find((s) => s.id === "odd")!.status, "connected");
});

test("something that comes back every week is there each week, and the same one said twice is there once", async () => {
  const weekly = (start: string) => thing("Practice", { id: "practice", sourceId: "theirs", sourceLabel: "Theirs", allDay: false, start });
  const feed = await readCalendar(NOVEMBER, [], [{ id: "box", label: "Theirs", read: async () => ({ sources: [], errors: [],
    events: [weekly("2026-11-04T17:00:00-08:00"), weekly("2026-11-11T17:00:00-08:00"), weekly("2026-11-12T01:00:00Z")] }) }]);
  assert.deepEqual(feed.events.map((e) => dayKey(Date.parse(e.start))), ["2026-11-04", "2026-11-11"], "(the last two are one moment, in two zones)");
  assert.equal(new Set(feed.events.map(whichOne)).size, 2, "and a page tells the two apart");
});

test("the add-ons on this OS are asked each time, for their lists and for the calendars they read", async () => {
  const { addonDates } = await import("../server/calendar-dates.ts");
  const had = addonDates(), mine: ServerAddon = { id: "sample", calendar() { return [from(this.id, [])]; }, calendarFeed: () => [{ id: "sample-feed", label: "Sample", read: async () => ({ sources: [], events: [], errors: [] }) }] };
  (SERVER_ADDONS as ServerAddon[]).push(mine);
  try {
    const now = addonDates();
    assert.deepEqual([now.sources.length - had.sources.length, now.feeds.length - had.feeds.length], [1, 1]);
    assert.deepEqual([now.sources.at(-1)!.label, now.feeds.at(-1)!.id], ["SAMPLE", "sample-feed"]);
  } finally { (SERVER_ADDONS as ServerAddon[]).pop(); }
  const broken: ServerAddon = { id: "broken", calendar: () => { throw new Error("no such table: shifts"); }, calendarFeed: () => { throw new Error("no such table: shifts"); } };
  (SERVER_ADDONS as ServerAddon[]).push(broken, mine);
  try {
    const now = addonDates(), feed = await readCalendar(NOVEMBER, now.sources.slice(had.sources.length), now.feeds.slice(had.feeds.length));
    assert.ok(now.sources.some((x) => x.id === "sample") && now.feeds.some((x) => x.id === "sample-feed"), "one that breaks doesn't take the next one with it");
    assert.ok(feed.errors.length && feed.errors.every((e) => e.message === "An add-on's calendar couldn't be read."), JSON.stringify(feed.errors));
  } finally { (SERVER_ADDONS as ServerAddon[]).splice(-2); }
});

// ── the route ──
const ROLES = { viewer: "sample-viewer-00000000000000000000", family: "sample-family-00000000000000000000" };
const API = "/os/api/calendar", ASK = `${API}?from=${NOVEMBER.from}&to=${NOVEMBER.to}`;
let box: Box, child: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.features = { ...c.features, calendar: true, jot: true }; });
  child = await start(box, { BWOS_USERS: Object.entries(ROLES).map(([role, key]) => `${role}:${role}:${key}`).join() });
  api = client(box);
});
after(async () => { await stop(child); });

test("the switch covers the Calendar and its ticks, whatever Crew is", () => {
  const off = resolveFeatures({ calendar: false }), on = resolveFeatures({ calendar: true, crew: false });
  for (const path of [API, `${API}/checkoffs`]) { assert.ok(featureOff(path, off), path); assert.ok(!featureOff(path, on), path); }
});

test("only the owner's own sign-in: no one else's, never an agent's key, and never a write", async () => {
  for (const headers of [{}, { cookie: `bwos=${ROLES.viewer}` }, { cookie: `bwos=${ROLES.family}` }, { authorization: `Bearer ${AGENT_KEY}` }, { cookie: `bwos=${TOKEN}`, authorization: `Bearer ${AGENT_KEY}` }] as Record<string, string>[]) {
    for (const path of [ASK, `${API}/checkoffs`]) assert.ok([401, 403].includes((await fetch(box.base + path, { headers })).status), `${path} ${Object.keys(headers)}`);
  }
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) assert.notEqual((await api.raw(method, API)).status, 200, method);
  const u = new URL(box.base);
  for (const path of ["/os/api/%63alendar", "/os/api/calendar/", "/os/api/agent/calendar"]) {
    const status = await new Promise<number>((done, fail) => request({ hostname: u.hostname, port: u.port, path: path + ASK.slice(API.length), headers: { cookie: `bwos=${TOKEN}` } }, (r) => { r.resume(); done(r.statusCode!); }).on("error", fail).end());
    assert.notEqual(status, 200, path);
  }
});

test("what it's asked is exactly a range", async () => {
  for (const q of ["", "?from=2026-11-01", "?from=2026-02-30&to=2026-03-20", "?from=2026-01-01&to=2026-12-01", `${ASK.slice(API.length)}&source=os-jot`, `${ASK.slice(API.length)}&from=2026-11-01`]) assert.equal((await api.get(API + q)).status, 400, q);
});

test("the OS's own dates come back, and a tick is kept without touching what it's about", async () => {
  const day = shiftDay(dayKey(Date.now()), 5), ask = `${API}?from=${shiftDay(day, -1)}&to=${shiftDay(day, 2)}`;
  const made = await api.post("/os/api/jot", { kind: "remind", text: "Send the signed form", dueAt: `${day}T20:00:00.000Z` });
  assert.equal(made.status, 200, JSON.stringify(made.data));
  const r = await api.get(ask);
  assert.equal(r.status, 200);
  const e = r.data.events.find((x: CalendarEvent) => x.title === "Send the signed form");
  assert.deepEqual([e?.sourceId, e?.category, e?.allDay, e?.start, r.data.errors], ["os-jot", "deadline", false, `${day}T20:00:00.000Z`, []]);
  assert.deepEqual(r.data.sources.find((x: any) => x.id === "os-jot").itemCount, 1);
  assert.ok(!JSON.stringify(r.data).includes(box.dir));
  const save = (body: unknown, origin = box.base) => api.raw("POST", `${API}/checkoffs`, body, { "content-type": "application/json", origin });
  assert.deepEqual((await api.get(`${API}/checkoffs`)).data.completed, []);
  assert.equal((await save({ key: e.completionKey, done: true }, "https://elsewhere.example")).status, 403);
  assert.equal((await save({ key: "../../x", done: true })).status, 400);
  assert.equal((await save({ key: e.completionKey, done: true })).status, 200);
  assert.deepEqual((await api.get(`${API}/checkoffs`)).data.completed, [e.completionKey]);
  const still = (await api.get("/os/api/jot")).data.items.find((i: any) => i.text === "Send the signed form");
  assert.equal(still.doneAt, null, "the reminder itself isn't done");
  assert.equal((await save({ key: e.completionKey, done: false })).status, 200);
  assert.deepEqual((await api.get(`${API}/checkoffs`)).data.completed, []);
  // a switch turned off is a new read, not last minute's
  assert.equal((await api.put("/os/api/features", { jot: false })).status, 200);
  assert.deepEqual((await api.get(ask)).data.sources.find((x: any) => x.id === "os-jot").status, "off");
});
