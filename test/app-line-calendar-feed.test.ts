// The calendars are read once for every phone and every screen (server/app-line/calendar-feed.ts): many asks at the
// same moment run the helper once, a read that failed is left alone for a minute, and a family copy reads the month
// on its own disk and never runs the helper at all. A throwaway OS, with a stand-in for the helper's Python that
// writes down every time it is run.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { ServerAddon } from "../server/addon-kit.ts";
import { sandbox, useSandbox, type Box } from "./helpers.ts";
import { addDays } from "../src/lib/family.ts";
import { demo, today } from "./phone-pages/calendar.ts";
import { blocksOf, phone, wordsOf, type Demo } from "./phone-pages/demo.ts";

// a Python that notes each run, waits a moment (so asks made together really overlap), then is Python
function counting(box: Box) {
  const script = join(box.dir, "counting-python");
  writeFileSync(script, `#!/bin/sh\necho run >> "${join(box.dir, "runs.txt")}"\nsleep 0.4\nexec python3 "$@"\n`, { mode: 0o755 });
  return script;
}
const runs = (box: Box) => existsSync(join(box.dir, "runs.txt")) ? readFileSync(join(box.dir, "runs.txt"), "utf8").split("\n").filter(Boolean).length : 0;
const withCounter = (base: Demo): Demo => ({ ...base, env: (box) => ({ ...base.env?.(box), BWOS_FAMILY_PYTHON: counting(box) }) });

test("Today, the Calendar page and the Family page asked at the same moment, by two phones: the calendars are read once", { timeout: 120_000 }, async () => {
  const os = await phone(withCounter(demo));
  try {
    const second = await os.another();
    const asked = await Promise.all([
      ...[os, second].flatMap((who) => [who.call("today.get", { v: 2 }), who.call("today.get", {}), who.page("calendar"), who.page("family"), who.page("family", { path: "ideas" })]),
    ]);
    assert.equal(runs(os.box), 1, "ten asks, one run of the helper");
    const todays = asked.filter((got): got is { ok: true; r: { events: { title: string }[] } } => "ok" in (got as object));
    assert.equal(todays.length, 4);
    for (const got of todays) assert.deepEqual(got.r.events.map((event) => event.title), ["Swim lesson"]);
    assert.ok(wordsOf(asked[2]).includes("Swim lesson") && wordsOf(asked[3]).includes("Swim lesson"));
    // asked again within the minute: what was read serves everyone, whichever part they show
    await Promise.all([os.call("today.get", {}), second.page("calendar"), os.page("family"), second.page("calendar", { path: "event/f%3Aswim" })]);
    assert.equal(runs(os.box), 1);
  } finally { await os.stop(); }
});

test("Today keeps the last events while a stale calendar is being read again", { timeout: 120_000 }, async () => {
  const clock = (box: Box) => join(box.dir, "clock-offset");
  const os = await phone(withCounter({
    ...demo,
    env(box) {
      const preload = join(box.dir, "calendar-clock.cjs");
      writeFileSync(clock(box), "0");
      writeFileSync(preload, `const fs = require("node:fs"); const now = Date.now; Date.now = () => now() + Number(fs.readFileSync(${JSON.stringify(clock(box))}, "utf8"));`);
      return { ...demo.env?.(box), NODE_OPTIONS: `--require=${preload}` };
    },
  }));
  const titles = async () => {
    const reply = await os.call("today.get", {});
    assert.ok(reply.ok);
    return reply.r.events.map((event) => event.title);
  };
  try {
    assert.deepEqual(await titles(), ["Swim lesson"]);
    const file = join(os.box.dir, "sample-calendar.json");
    writeFileSync(file, readFileSync(file, "utf8").replace("Swim lesson", "Music lesson"));
    writeFileSync(clock(os.box), "61000");
    assert.deepEqual(await titles(), ["Swim lesson"], "the first phone to ask for a refresh still gets the last events");
    assert.ok(wordsOf(await os.page("calendar")).includes("Music lesson"), "the Calendar page joins the refresh already under way");
    assert.deepEqual(await titles(), ["Music lesson"]);
    assert.equal(runs(os.box), 2);
  } finally { await os.stop(); }
});

test("Today says which entries take whole days, so a phone in another time zone never reads one as a meeting", { timeout: 120_000 }, async () => {
  const os = await phone({
    ...demo,
    async seed(box) {
      await demo.seed?.(box);
      const file = join(box.dir, "sample-calendar.json");
      const to = (n: number) => addDays(today(), n);
      writeFileSync(file, readFileSync(file, "utf8").replaceAll(JSON.stringify({ date: to(2) }), JSON.stringify({ date: to(1) })).replace(`"start":${JSON.stringify({ date: to(1) })}`, `"start":${JSON.stringify({ date: today() })}`));
    },
  });
  try {
    const reply = await os.call("today.get", {});
    assert.ok(reply.ok);
    assert.deepEqual(reply.r.events.map((event) => [event.title, event.allDay]), [["Harbor Street fair", true], ["Swim lesson", false]]);
  } finally { await os.stop(); }
});

test("a read that failed is not tried again for a minute, whoever asks", { timeout: 120_000 }, async () => {
  const os = await phone(withCounter({ ...demo, seed(box) { writeFileSync(join(box.dir, "sample-calendar.json"), JSON.stringify({ signin: "made-up sign-in trouble" })); } }));
  try {
    const first = await os.call("today.get", {});
    assert.deepEqual(first.ok && first.r.events, [], "Today still answers, without the calendar");
    assert.equal(runs(os.box), 1);
    await assert.rejects(os.page("family"), (error: any) => error.kind === "failed" && /could not be read just now/.test(error.message));
    const page = await os.page("calendar");
    assert.ok(blocksOf(page, "text").some((block) => /could not be read just now/.test(block.text)));
    await Promise.all([os.call("today.get", {}), os.call("today.get", { v: 2 }), os.page("calendar")]);
    assert.equal(runs(os.box), 1, "six asks after a failure, and the helper was run that once");
    assert.doesNotMatch(JSON.stringify([page]), /made-up sign-in trouble/);
  } finally { await os.stop(); }
});

for (const stream of ["stdout", "stderr"]) {
  test(`a Family helper that floods ${stream} is stopped before it can return events`, async () => {
    const pidFile = (box: Box) => join(box.dir, "calendar-helper-pid");
    const os = await phone({
      ...demo,
      env(box) {
        const helper = join(box.dir, "noisy-calendar");
        writeFileSync(helper, `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(pidFile(box))}, String(process.pid));
process.stdin.resume();
process.stdin.on("end", () => {
  const bytes = Buffer.alloc(1024 * 1024, 120);
  for (let i = 0; i < 18; i++) fs.writeSync(${stream === "stdout" ? 1 : 2}, bytes);
  console.log("\\n" + JSON.stringify({ ok: true, events: {} }));
  setTimeout(() => process.exit(0), 3000);
});`, { mode: 0o700 });
        return { ...demo.env?.(box), BWOS_FAMILY_PYTHON: helper };
      },
    });
    try {
      const page = await os.page("calendar");
      assert.ok(wordsOf(page).some((line) => /could not be read just now/.test(line)), stream);
      assert.throws(() => process.kill(Number(readFileSync(pidFile(os.box), "utf8")), 0), { code: "ESRCH" }, stream);
    } finally { await os.stop(); }
  });
}

test("a family copy: Today, Calendar and Family show the month on its own disk, and nothing asks the network", { timeout: 120_000 }, async () => {
  const day = today(), at = (clock: string) => `${day}T${clock}:00-08:00`;
  const os = await phone({
    config(cfg) {
      cfg.instance = { product: "Sample OS", owner: "Alex" };
      cfg.features.calendar = true;
      cfg.family = { replica: true };
      cfg.jot = { timezone: "America/Los_Angeles" };
    },
    seed(box) {
      mkdirSync(join(box.dir, "data"), { recursive: true });
      writeFileSync(join(box.dir, "data", "family-feed.json"), JSON.stringify({ v: 1, at: new Date().toISOString(), person: "kira", owner: "Alex", from: day, to: `${Number(day.slice(0, 4)) + 1}${day.slice(4)}`, cursor: 0, results: [],
        month: { tz: "America/Los_Angeles", bufferMinutes: 60, agent: { profile: "", name: "Juno" }, ideas: [], comingUp: [], wishes: [], errors: [], notesOn: false, notes: [],
          events: [{ id: "swim", cal: "family", title: "Swim lesson", start: at("15:00"), end: at("15:45"), allDay: false, busy: true, location: "Millbrook Pool", notes: null, link: null, recurring: false, ours: null, mirror: false }] } }));
    },
    // (a helper is there to be run, and counted: a copy must never reach for it)
    env(box) {
      return { BWOS_FAMILY_SYNC_KEY: "made-up-sync-key-0000000000000000", BWOS_FAMILY_PYTHON: counting(box), BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py",
        BWOS_FAMILY_TOKEN: join(box.dir, "sample-calendar.json"), TZ: "UTC" };
    },
  });
  try {
    const got = await os.call("today.get", { v: 2 });
    assert.deepEqual(got.ok && got.r.events.map((event) => [event.title, event.where]), [["Swim lesson", "Millbrook Pool"]]);
    assert.ok(wordsOf(await os.page("family")).includes("Swim lesson"));
    const calendar = (await os.areas()).find((area) => area.id === "calendar");
    assert.equal(calendar?.page, true);
    assert.ok(wordsOf(await os.page("calendar")).includes("Swim lesson"));
    assert.equal(runs(os.box), 0, "the helper was never run");
  } finally { await os.stop(); }
});

test("the Calendar area reads what an add-on brings, and a family copy never asks an add-on", async () => {
  useSandbox(await sandbox());
  const { config } = await import("../server/config.ts"), { SERVER_ADDONS } = await import("../addons/server.ts");
  const day = today(), asked: { from: string; to: string }[] = [];
  const sample: ServerAddon = { id: "sample", calendarFeed: () => [{ id: "sample", label: "Sample", read: async (range) => {
    asked.push(range);
    return { sources: [{ id: "sample", label: "Sample", status: "connected" }], errors: [], events: [{ id: "dentist", sourceId: "sample", sourceLabel: "Sample", title: "Dentist", start: day, allDay: true, category: "confirmed", busy: true }] };
  } }] };
  // (a fresh copy of the feed each time: it keeps what it read for a minute)
  const view = async (fresh: string) => (await import(`../server/app-line/calendar-feed.ts?${fresh}`)).viewEvents();
  const was = config.family.replica;
  (SERVER_ADDONS as ServerAddon[]).push(sample);
  try {
    config.family.replica = true;
    assert.deepEqual([(await view("copy")).events, asked], [[], []]);
    config.family.replica = false;
    assert.deepEqual((await view("own")).events.map((e: { title: string }) => e.title), ["Dentist"]);
    assert.equal(asked.length, 1);
    assert.ok(asked[0].from < day && asked[0].to > day);
  } finally { config.family.replica = was; (SERVER_ADDONS as ServerAddon[]).pop(); }
});

test("an add-on that never answers doesn't keep a phone waiting, and the rest is there", async () => {
  const { SERVER_ADDONS } = await import("../addons/server.ts"), fresh = (n: string) => import(`../server/app-line/calendar-feed.ts?${n}`);
  let stuck = true, answer = () => {};
  const day = today(), event = { id: "dentist", sourceId: "slow", sourceLabel: "Slow", title: "Dentist", start: day, allDay: true, category: "confirmed" as const, busy: true };
  const slow: ServerAddon = { id: "slow", calendarFeed: () => [{ id: "slow", label: "Slow", read: async () => { if (stuck) await new Promise<void>((done) => { answer = done; }); return { sources: [], errors: [], events: [event] }; } }] };
  (SERVER_ADDONS as ServerAddon[]).push(slow);
  try {
    const { viewEvents } = await fresh("slow"), { CALENDAR } = await import("../server/app-line/limits.ts");
    assert.ok(CALENDAR.soonMs < 4500, "a phone gives up on a page after five seconds");
    assert.deepEqual(await viewEvents(undefined, 50), { from: day, events: [], partial: true }, "it's told some are missing");
    answer();
    const now = await viewEvents();
    assert.deepEqual([now.events.map((e: { title: string }) => e.title), now.partial], [["Dentist"], false], "and the read it didn't wait for went on");
    stuck = false;
    assert.equal((await (await fresh("quick")).viewEvents(undefined, 5000)).partial, false);
  } finally { (SERVER_ADDONS as ServerAddon[]).pop(); }
});

test("something that comes back every week opens on the day it was pressed", async () => {
  const { SERVER_ADDONS } = await import("../addons/server.ts"), features = await import("../server/features.ts"), { default: page } = await import("../server/app-line/pages/calendar.ts");
  const weeks = [1, 8].map((n) => addDays(today(), n));
  const weekly: ServerAddon = { id: "weekly", calendarFeed: () => [{ id: "weekly", label: "Weekly", read: async () => ({ sources: [], errors: [],
    events: weeks.map((start) => ({ id: "practice", sourceId: "weekly", sourceLabel: "Weekly", title: "Practice", start, allDay: true, category: "confirmed" as const, busy: true })) }) }] };
  const open = (path: string) => page.page({ parts: path.split("/").filter(Boolean).map(decodeURIComponent), signal: new AbortController().signal, requireOnPull() {} } as any) as Promise<any>;
  features.set({ calendar: true });
  (SERVER_ADDONS as ServerAddon[]).push(weekly);
  try {
    const rows = (await open("")).blocks.filter((b: any) => b.kind === "row" && b.title === "Practice");
    assert.equal(rows.length, 2);
    const days = await Promise.all(rows.map(async (r: any) => (await open(r.open.path)).sub));
    assert.equal(new Set(days).size, 2, days.join(" and "));
  } finally { features.set({ calendar: false }); (SERVER_ADDONS as ServerAddon[]).pop(); }
});
