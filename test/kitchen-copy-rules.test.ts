// Family → Kitchen's rules for a family copy (src/lib/kitchen.ts), with no server: the store a copy is sent
// (slimStore) gives exactly the page the owner's OS shows, and the same page again after the same change, with far less
// history in it; the ids a change makes are worked out from its id the same way on both sides; the weekly note's hour
// is a setting (6 PM unless changed) and the note is due only the evening before the shopping day, from that hour.
// All data here is made up (lib/demo-kitchen.ts and the made-up history below).
import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, dayOf } from "../src/lib/family.ts";
import { demoKitchenStore } from "../src/lib/demo-kitchen.ts";
import { ACTION_KINDS, ACTION_LABEL, apply, DEFAULT_SETTINGS, emptyStore, ensure, idsIn, noteDue, seededIds, slimStore, storeFrom, upgradeHouse, view, type Action, type Store, type Who } from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const SAM: Who = { name: "sam", role: "family" };
// Mon Dec 7 2026, 10 AM: the made-up kitchen shops tomorrow
const NOW = +zoned(2026, 12, 7, 10, 0, TZ);
const TODAY = dayOf(NOW, TZ);
const iso = (day: string) => `${day}T19:00:00.000Z`;

/** The made-up kitchen with half a year of history before it: nights, done trips, things used up and tossed. */
function withHistory(): Store {
  const s = demoKitchenStore(NOW);
  const ids = s.dishes.map((d) => d.id);
  for (let k = 200, n = 0; k >= 41; k--, n++) {
    const day = addDays(TODAY, -k), a = ids[n % ids.length], b = ids[(n + 3) % ids.length];
    // some nights a dish was planned and another one made
    s.days[day] = n % 5 === 0
      ? { dinner: { kind: "dish", dish: a }, set: null, cooked: { dish: b, by: "sam", role: "family", at: iso(day) } }
      : { dinner: { kind: "dish", dish: a }, set: null, cooked: { dish: a, by: "owner", role: "owner", at: iso(day) } };
  }
  // one dish only ever planned, long ago, then something else made: it still has a history, and was never "made"
  s.days[addDays(TODAY, -300)] = { dinner: { kind: "dish", dish: ids[9] }, set: null, cooked: { words: "Pizza", by: "sam", role: "family", at: iso(addDays(TODAY, -300)) } };
  const old = Array.from({ length: 20 }, (_, k) => addDays(TODAY, -20 - 7 * k)).reverse().map((start) => ({
    id: `wk-${start}`, start, picked: null, why: "free" as const, drafted: iso(start), checked: {}, moved: {}, own: [], cleanout: { seen: [], done: null }, reminded: null,
    trip: { done: iso(start), by: null, paid: 80, rough: 75, items: [{ name: "Milk", amount: "", store: "Corner Market", price: 4, got: true }] },
  }));
  s.weeks = [...old, ...s.weeks];
  for (let k = 0; k < 50; k++) s.house.push(upgradeHouse({ id: `old${String(k).padStart(7, "0")}`, name: `Old thing ${k}`, kind: "bought", added: { by: "owner", role: "owner", at: iso(addDays(TODAY, -100 - k)) }, useBy: null, from: null, gone: { how: k % 2 ? "tossed" : "used", by: "owner", role: "owner", at: iso(addDays(TODAY, -60 - k)) } }, TZ));
  s.copied = { "sam:aaaaaaaaaaaa": iso(TODAY) };
  return s;
}

test("the store a copy is sent shows exactly the page the owner's OS shows, with much less history in it", () => {
  const full = withHistory(), slim = slimStore(full, TODAY, TZ);
  assert.deepEqual(view(slim, TODAY, TZ), view(full, TODAY, TZ));
  assert.ok(Object.keys(slim.days).length < Object.keys(full.days).length / 2, "old nights left out");
  assert.ok(slim.weeks.length <= 6 && full.weeks.length > 20, "old weeks left out");
  assert.ok(slim.house.length < full.house.length - 40, "long-gone things left out");
  assert.equal(slim.copied, undefined, "which copy changes ran stays on the owner's OS");
  // and it reads back as a store (what the copy keeps)
  assert.deepEqual(view(storeFrom(JSON.parse(JSON.stringify(slim)))!, TODAY, TZ), view(full, TODAY, TZ));
});

test("the same change on the copy's store and the owner's gives the same page", () => {
  const changes: Action[] = [
    { kind: "fill" },
    { kind: "day.set", day: addDays(TODAY, 3), dinner: { kind: "words", text: "Soup night" } },
    { kind: "day.uncook", day: addDays(TODAY, -1) },
    { kind: "leftover", what: "Fried rice" },
    { kind: "list.add", week: `wk-${addDays(TODAY, 1)}`, name: "Napkins", store: "Corner Market", price: 4 },
    { kind: "trip.paid", week: `wk-${addDays(TODAY, -6)}`, paid: 150 },
    { kind: "settings", settings: { remindHour: 19 } },
  ];
  for (const said of changes) {
    // (as sent: a copy of its own, never the owner's objects)
    const full = withHistory(), slim = structuredClone(slimStore(full, TODAY, TZ));
    // (an Undo names the mark it undoes)
    const mark = said.kind === "day.uncook" ? full.days[said.day]?.cooked : null, a: Action = mark ? { ...said, saw: mark.id ?? mark.at } as Action : said;
    const ctx = () => ({ today: TODAY, nowMs: NOW, tz: TZ, newId: seededIds("bbbbbbbbbbbb") });
    apply(full, a, SAM, ctx());
    apply(slim, a, SAM, ctx());
    assert.deepEqual(view(slim, TODAY, TZ), view(full, TODAY, TZ), a.kind);
  }
});

test("a change's ids are worked out from its own id: the same on both sides, new for every change", () => {
  const a = seededIds("0123456789ab"), b = seededIds("0123456789ab"), c = seededIds("ba9876543210");
  const first = [a(), a(), a()];
  assert.deepEqual([b(), b(), b()], first);
  assert.notDeepEqual([c(), c(), c()], first);
  // 16 hex characters, from the whole change id (review round 1: two seeds gave the same first id at 10)
  for (const id of first) assert.match(id, /^[0-9a-f]{16}$/);
  assert.equal(new Set(first).size, 3);
  const many = new Set<string>();
  for (let k = 0; k < 20_000; k++) many.add(seededIds(k.toString(16).padStart(12, "0"))());
  assert.equal(many.size, 20_000, "no two of 20,000 change ids give the same first id");
  // what's already in use is known, so the owner's OS can refuse a change whose id is taken
  const s = withHistory();
  assert.ok(idsIn(s).has(s.dishes[0].id) && idsIn(s).has(s.house[0].id));
});

test("the weekly note's hour is a setting, 6 PM unless changed; it's due only the evening before the shopping day", () => {
  assert.equal(DEFAULT_SETTINGS.remindHour, 18);
  assert.equal(emptyStore().settings.remindHour, 18);
  const s = demoKitchenStore(NOW); // shops tomorrow
  const at = (h: number) => +zoned(2026, 12, 7, h, 0, TZ);
  assert.equal(noteDue(s, TODAY, at(17), TZ), null, "not before 6 PM");
  assert.equal(noteDue(s, TODAY, at(18), TZ)?.start, addDays(TODAY, 1));
  assert.equal(noteDue(s, addDays(TODAY, 1), +zoned(2026, 12, 8, 19, 0, TZ), TZ), null, "not on the shopping day itself");
  apply(s, { kind: "settings", settings: { remindHour: 20 } }, SAM, { today: TODAY, nowMs: NOW, tz: TZ, newId: () => "x" });
  assert.equal(s.settings.remindHour, 20);
  assert.equal(noteDue(s, TODAY, at(19), TZ), null);
  assert.equal(noteDue(s, TODAY, at(20), TZ)?.start, addDays(TODAY, 1));
  assert.throws(() => apply(s, { kind: "settings", settings: { remindHour: 23 } }, SAM, { today: TODAY, nowMs: NOW, tz: TZ, newId: () => "x" }), /between noon and 10 PM/);
  // a store without the hour isn't one this OS reads (it would be saved over at 6 PM)
  const before = JSON.parse(JSON.stringify(s));
  delete before.settings.remindHour;
  assert.equal(storeFrom(before), null);
});

test("the weekly note is named by its week, not its shopping day: moving the day doesn't make it due a second time", () => {
  const s = demoKitchenStore(NOW); // shops tomorrow, Tuesday the 8th
  const first = noteDue(s, TODAY, +zoned(2026, 12, 7, 18, 0, TZ), TZ)!;
  assert.equal(first.start, "2026-12-08");
  // the note went (on her copy it's kept under first.key); on the 8th the trip moves to the 9th
  const tue = "2026-12-08", w = s.weeks.find((x) => x.start === tue)!;
  apply(s, { kind: "shop.pick", week: w.id, day: "2026-12-09" }, SAM, { today: tue, nowMs: +zoned(2026, 12, 8, 9, 0, TZ), tz: TZ, newId: () => "x" });
  assert.equal(w.start, "2026-12-09");
  const again = noteDue(s, tue, +zoned(2026, 12, 8, 18, 0, TZ), TZ)!;
  assert.equal(again.start, "2026-12-09", "due again by the day");
  assert.equal(again.key, first.key, "but it's the same week's note, so it isn't sent twice");
});

test("two weeks never share a weekly note: a trip moved earlier, then the next week made on the day it was first given", () => {
  const s = emptyStore(), cal = { busy: [] };
  const day = (d: number, h = 10) => +zoned(2026, 12, d, h, 0, TZ);
  const who = { today: "2026-12-02", nowMs: day(2), tz: TZ, newId: () => "x" };
  ensure(s, "2026-11-30", +zoned(2026, 11, 30, 10, 0, TZ), cal, TZ); // Mon Nov 30: the first week Tue Dec 1, the next Tue Dec 8
  assert.deepEqual(s.weeks.map((w) => w.start), ["2026-12-01", "2026-12-08"]);
  // the 8th's trip moves to Friday the 4th: its note goes the evening of the 3rd
  apply(s, { kind: "shop.pick", week: s.weeks[1].id, day: "2026-12-04" }, SAM, who);
  const first = noteDue(s, "2026-12-03", day(3, 18), TZ)!;
  assert.equal(first.start, "2026-12-04");
  // on the 4th the week after is made, its shopping day the coming Tuesday: the 8th again
  ensure(s, "2026-12-04", day(4), cal, TZ);
  assert.equal(s.weeks[2].start, "2026-12-08");
  const second = noteDue(s, "2026-12-07", day(7, 18), TZ)!;
  assert.equal(second.start, "2026-12-08");
  assert.notEqual(second.key, first.key, "its own note, not the moved week's");
});

test("every change has plain words for a copy's line about it", () => {
  for (const k of ACTION_KINDS) assert.match(ACTION_LABEL[k], /^[A-Z][a-z ,'A-Z-]+$/, k);
});
