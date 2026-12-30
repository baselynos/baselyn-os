// The Calendar phone page against a throwaway OS with a made-up family's calendar (test/phone-pages/calendar.ts),
// read through the stand-in Google helper. See the same pages with: node scripts/phone-page.ts calendar
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { addDays } from "../src/lib/family.ts";
import { makeWords } from "../server/app-line/pages/words.ts";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo, FAKE_KEY, today, TZ } from "./phone-pages/calendar.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const say = makeWords(TZ);

test("Calendar is a place where a Family calendar is connected, even with no Calendar view on this OS", async () => {
  const before = (await os.areas()).find((area) => area.id === "calendar")!;
  assert.deepEqual([before.name, before.group, before.page, before.locked, before.open], ["Calendar", "Work", true, false, "page"]);
  assert.equal(before.fact, "Upcoming events", "the row never reads a calendar itself");
  await os.page("calendar");
  const row = (await os.areas()).find((area) => area.id === "calendar")!;
  assert.deepEqual([row.fact, row.count, row.alert], ["1 event today", undefined, false]);
});

test("today and the next 14 days, by day, with times written out in the OS's zone", async () => {
  const page = await os.page("calendar"), day = today();
  assert.deepEqual([page.v, page.title, page.sub, page.every], [1, "Calendar", "Today and the next 14 days", 300]);
  const shape = page.blocks.map((block) => block.kind === "section" ? `# ${block.label} (${block.count})` : block.kind === "row" ? `${(block.lead as { time: string }).time} | ${block.title} | ${block.sub ?? ""}` : block.kind);
  assert.deepEqual(shape, [
    `# ${say.dayHeading(day)} (1)`, "3:00 PM | Swim lesson | to 3:45 PM · Millbrook Pool",
    `# ${say.dayHeading(addDays(day, 1))} (2)`, "All day | Harbor Street fair | ", "2:00 PM | Site walk at Harbor Street Bakery | to 3:00 PM · Work calendar",
    `# ${say.dayHeading(addDays(day, 3))} (1)`, `All day | Visit Priya | through ${say.day(addDays(day, 5))} · Lantern Bay`,
    `# ${say.dayHeading(addDays(day, 4))} (1)`, `All day | Visit Priya | through ${say.day(addDays(day, 5))} · Lantern Bay`,
    `# ${say.dayHeading(addDays(day, 5))} (1)`, "All day | Visit Priya | Lantern Bay",
    `# ${say.dayHeading(addDays(day, 10))} (1)`, "9:30 AM | Check-up with Dr. Nadia | to 10:15 AM",
  ]);
  assert.match(blocksOf(page, "section")[0].label, /^Today · [A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2}$/);
  assert.match(blocksOf(page, "section")[1].label, /^Tomorrow · /);
  const words = wordsOf(page).join("\n");
  assert.ok(!/Far-off recital|Yesterday's dinner/.test(words), "nothing before today or past the 14 days");
  assert.doesNotMatch(words, /\d{4}-\d\d-\d\d|T\d\d:\d\d|sample-family|sample-work/);
});

test("one event: when, where, its notes with a secret taken out, and a link only to https", async () => {
  const page = await os.page("calendar");
  const swim = blocksOf(page, "row").find((row) => row.title === "Swim lesson")!;
  assert.deepEqual(swim.open, { path: "event/f%3Aswim" });
  const event = await os.page("calendar", { path: "event/f%3Aswim" });
  assert.deepEqual([event.title, event.sub], ["Swim lesson", say.dayHeading(today())]);
  assert.deepEqual(blocksOf(event, "fields")[0].items, [{ label: "When", value: "Today 3:00 PM to 3:45 PM" }, { label: "Where", value: "Millbrook Pool" }]);
  assert.deepEqual(blocksOf(event, "text").map((block) => block.text), ["Bring the blue towel. Door code is password: [redacted]"]);
  assert.deepEqual(blocksOf(event, "row").map((row) => [row.title, row.open]), [["Open it in your browser", { url: "https://calendar.example/event?eid=swim" }]]);
  assert.ok(!JSON.stringify(event).includes(FAKE_KEY));
  const trip = await os.page("calendar", { path: "event/f%3Atrip" });
  assert.equal(blocksOf(trip, "fields")[0].items[0].value, `${say.day(addDays(today(), 3))} through ${say.day(addDays(today(), 5))}, all day`);
  const work = await os.page("calendar", { path: "event/f%3Awalk" });
  assert.deepEqual(blocksOf(work, "fields")[0].items.map((item) => item.label), ["When", "Calendar"]);
  await refused(os.page("calendar", { path: "event/f%3Alater" }), "not-found", /no longer on the calendar/);
  await refused(os.page("calendar", { path: "event/f%3Aswim/more" }), "not-found");
  await refused(os.page("calendar", { path: "month" }), "not-found");
  await refused(os.page("calendar", { act: { id: "add" } }), "failed", /out of date/);
});

test("with Family switched off there is no Calendar place and no page", async () => {
  await os.feature("family", false);
  try {
    assert.equal((await os.areas()).some((area) => area.id === "calendar"), false);
    await refused(os.page("calendar"), "off", /Calendar is turned off on your OS/);
  } finally { await os.feature("family", true); }
  assert.equal((await os.page("calendar")).title, "Calendar");
});

test("a Calendar transfer with Family events closes when Family is switched off", async () => {
  const sample = await phone({ ...demo, config(cfg, box) { demo.config!(cfg, box); cfg.features.calendar = true; } });
  try {
    const replies = await Promise.all(["", "event/f%3Aswim"].map((path) => sample.call("os.page", { area: "calendar", path })));
    for (const reply of replies) assert.ok(reply.ok);
    await sample.feature("family", false);
    assert.equal((await sample.page("calendar")).title, "Calendar");
    for (const reply of replies) if (reply.ok) await assert.rejects(sample.part(reply.r.transfer, 0), { kind: "off" });
  } finally { await sample.stop(); }
});
