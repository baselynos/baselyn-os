// Family → Kitchen round four, fix pass 1 (src/lib/kitchen.ts, no server): the review's two-OS findings, each on the
// rules themselves. S-H2 a parked scan of hers that meets one the owner's OS has is a thing of its own (its details and
// later changes land), S-H3 Let it go of one scan keeps the other person's, S-H4 the last rename is the one made last
// (not the one that arrived last), S-M1 a rename remembers that thing's name, place, count and kind together, S-M2 an
// older envelope runs exactly the older matching. Every product and person here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { apply, emptyStore, itemIdFor, seededIds, waitOf, type Action, type Store, type Who } from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const OWNER: Who = { name: "owner", role: "owner" };
const KIRA: Who = { name: "kira", role: "family" };
const SAT = "2026-12-05";
const at = (day: string, h = 10, m = 0) => { const [y, mo, d] = day.split("-").map(Number); return +zoned(y, mo, d, h, m, TZ); };
let n = 0;
const ctx = (extra: Record<string, unknown> = {}) => ({ today: SAT, nowMs: at(SAT), tz: TZ, newId: () => `r${String(++n).padStart(9, "0")}`, owner: "Nadia", ...extra });
const run = (s: Store, a: Action, who: Who = OWNER, extra: Record<string, unknown> = {}) => apply(s, a, who, ctx(extra));
/** A change from Kira's copy (its id), by round four's rules unless `older`; `made`: when it was made there. */
const fromCopy = (s: Store, a: Action, id: string, o: { older?: boolean; made?: number; now?: number } = {}) =>
  apply(s, a, KIRA, ctx({ once: `kira:${id}`, newId: seededIds(id), ...(o.older ? { older: true } : {}), ...(o.made !== undefined ? { madeAt: o.made } : {}), ...(o.now !== undefined ? { nowMs: o.now } : {}) }));
const herWait = (id: string) => seededIds(`wait:kira:${id}`)();
const live = (s: Store, code: string) => s.house.filter((h) => !h.gone && h.code === code);
const CEREAL = "0036000291452", OATS = "4006381333931";
const changed = (e: unknown) => (e as { code?: number }).code === 409;
const scanned = (when = at(SAT)) => ({ kind: "scan", code: CEREAL, park: true, place: "pantry", did: { parked: true }, when: new Date(when).toISOString() }) as Action;

test("S-H2: her parked scan that meets a counted thing here is a thing of its own; her name, note and date land on it, and a later edit by its id works", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Owner cereal", code: CEREAL, place: "pantry", count: 2 });
  fromCopy(s, scanned(), "aaaaaaaaaaa1");
  const mine = s.house.find((h) => h.id === itemIdFor(herWait("aaaaaaaaaaa1")));
  assert.ok(mine && !mine.gone, "her scan is its own thing, under the id her copy showed");
  assert.equal(live(s, CEREAL).reduce((t, h) => t + h.count, 0), 3, "one more in all, never more");
  fromCopy(s, { kind: "house.add", name: "Family cereal", code: CEREAL, unnamed: true, wait: herWait("aaaaaaaaaaa1"), place: "pantry", note: "The blue box", useBy: "2027-01-10" } as Action, "aaaaaaaaaaa2");
  assert.deepEqual([mine!.name, mine!.note, mine!.useBy], ["Family cereal", "The blue box", "2027-01-10"]);
  // her copy's next change of it, built on her naming (still on its way when she made it): lands
  fromCopy(s, { kind: "house.change", id: mine!.id, after: "aaaaaaaaaaa2", note: "Top shelf" } as Action, "aaaaaaaaaaa3");
  assert.equal(mine!.note, "Top shelf");
  assert.equal(live(s, CEREAL).find((h) => h.name === "Owner cereal")!.count, 2, "the owner's thing is untouched");
});

test("S-H2: …the same when the thing here is kept by how full it is: hers is its own, nothing of the owner's changes", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Owner oat drink", code: OATS, place: "fridge", how: "level", level: "half" });
  fromCopy(s, { ...scanned(), code: OATS, place: "fridge" } as Action, "bbbbbbbbbbb1");
  const mine = s.house.find((h) => h.id === itemIdFor(herWait("bbbbbbbbbbb1")));
  assert.ok(mine, "her scan is its own thing");
  fromCopy(s, { kind: "house.add", name: "Oat drink", code: OATS, unnamed: true, wait: herWait("bbbbbbbbbbb1"), place: "fridge", how: "level", note: "Opened Sunday" } as Action, "bbbbbbbbbbb2");
  assert.deepEqual([mine!.name, mine!.note], ["Oat drink", "Opened Sunday"]);
  assert.equal(live(s, OATS).find((h) => h.name === "Owner oat drink")!.level, "half");
});

test("S-H2: both parked, the owner named the one row first: her name, note and date still land on it, and her next edit by her own id is found, with its version checked", () => {
  const s = emptyStore();
  run(s, { kind: "scan", code: CEREAL, park: true, place: "pantry" });
  const his = waitOf(s.unnamed[0]);
  fromCopy(s, scanned(), "ccccccccccc1");
  run(s, { kind: "house.add", name: "Cereal", code: CEREAL, unnamed: true, wait: his, place: "pantry" } as Action);
  fromCopy(s, { kind: "house.add", name: "Honey cereal", code: CEREAL, unnamed: true, wait: herWait("ccccccccccc1"), place: "pantry", note: "Kids' one", useBy: "2027-02-01" } as Action, "ccccccccccc2");
  const t = live(s, CEREAL)[0];
  assert.deepEqual([t.name, t.note, t.useBy, live(s, CEREAL).length], ["Honey cereal", "Kids' one", "2027-02-01", 1]);
  fromCopy(s, { kind: "house.change", id: itemIdFor(herWait("ccccccccccc1")), after: "ccccccccccc2", note: "Kids' one, top shelf" } as Action, "ccccccccccc3");
  assert.equal(t.note, "Kids' one, top shelf");
  // one built on an older look at it (the owner changed it since): refused in plain words, nothing changed
  run(s, { kind: "house.change", id: t.id, rev: t.rev, note: "Owner's note" });
  assert.throws(() => fromCopy(s, { kind: "house.change", id: itemIdFor(herWait("ccccccccccc1")), after: "ccccccccccc3", note: "Late" } as Action, "ccccccccccc4"), (e: any) => changed(e) && /since you opened it/.test(e.message));
  assert.equal(t.note, "Owner's note");
});

test("S-H3: Let it go of the owner's scan keeps hers waiting, with her own place and time, and she can still name it", () => {
  const s = emptyStore();
  run(s, { kind: "scan", code: CEREAL, park: true, place: "pantry" });
  const his = waitOf(s.unnamed[0]);
  const hersAt = at(SAT, 9, 30);
  fromCopy(s, { ...scanned(hersAt), place: "other" } as Action, "ddddddddddd1");
  run(s, { kind: "unnamed.drop", code: CEREAL, wait: his } as Action);
  assert.equal(s.unnamed.length, 1, "hers still waits");
  const u = s.unnamed[0];
  assert.deepEqual([waitOf(u), u.place, u.at, u.by], [herWait("ddddddddddd1"), "other", new Date(hersAt).toISOString(), "kira"]);
  fromCopy(s, { kind: "house.add", name: "Granola", code: CEREAL, unnamed: true, wait: herWait("ddddddddddd1"), place: "other" } as Action, "ddddddddddd2");
  assert.equal(live(s, CEREAL)[0]?.name, "Granola");
  assert.equal(s.unnamed.length, 0);
  // a row nobody else scanned goes as before
  const v = emptyStore();
  run(v, { kind: "scan", code: CEREAL, park: true, place: "pantry" });
  run(v, { kind: "unnamed.drop", code: CEREAL, wait: waitOf(v.unnamed[0]) } as Action);
  assert.equal(v.unnamed.length, 0);
});

test("S-H4: the last rename is the one made last: her earlier rename of another lot, arriving after the owner's later one, renames her lot only", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Rolled oats", code: OATS, place: "pantry" }, OWNER, { nowMs: at(SAT, 8) });
  run(s, { kind: "house.add", name: "Rolled oats", code: OATS, place: "other" }, OWNER, { nowMs: at(SAT, 8) });
  const [a, b] = live(s, OATS);
  run(s, { kind: "house.change", id: b.id, rev: b.rev, name: "Later owner name" }, OWNER, { nowMs: at(SAT, 10) });
  const r = fromCopy(s, { kind: "house.change", id: a.id, rev: a.rev, name: "Earlier family name" } as Action, "eeeeeeeeeee1", { made: at(SAT, 9), now: at(SAT, 11) });
  assert.equal(s.codes[OATS].name, "Later owner name");
  assert.equal(a.name, "Earlier family name", "her lot is renamed");
  assert.match(r.note ?? "", /^Renamed this one only\./);
  assert.doesNotMatch(r.note ?? "", /update/, "not the older-OS line");
  // a rename made later than the owner's still wins
  const c = live(s, OATS).find((h) => h.id === a.id)!;
  fromCopy(s, { kind: "house.change", id: c.id, rev: c.rev, name: "Newest family name" } as Action, "eeeeeeeeeee2", { made: at(SAT, 10, 30), now: at(SAT, 11) });
  assert.equal(s.codes[OATS].name, "Newest family name");
  // a note or a date changes nothing the house remembers about the order
  const d = live(s, OATS).find((h) => h.id === b.id)!;
  run(s, { kind: "house.change", id: d.id, rev: d.rev, note: "Behind the rice" }, OWNER, { nowMs: at(SAT, 12) });
  const e = live(s, OATS).find((h) => h.id === a.id)!;
  fromCopy(s, { kind: "house.change", id: e.id, rev: e.rev, name: "Made at 10:45" } as Action, "eeeeeeeeeee3", { made: at(SAT, 10, 45), now: at(SAT, 12, 5) });
  assert.equal(s.codes[OATS].name, "Made at 10:45", "the owner's 12:00 note was no rename");
});

test("S-H4: two renames made at the same moment settle the same way whichever arrives first", () => {
  const settle = (order: "owner-first" | "copy-first") => {
    const s = emptyStore();
    run(s, { kind: "house.add", name: "Oats", code: OATS, place: "pantry" }, OWNER, { nowMs: at(SAT, 8) });
    run(s, { kind: "house.add", name: "Oats", code: OATS, place: "other" }, OWNER, { nowMs: at(SAT, 8) });
    const [a, b] = live(s, OATS);
    const mine = () => run(s, { kind: "house.change", id: b.id, rev: b.rev, name: "Owner oats" }, OWNER, { nowMs: at(SAT, 10) });
    const hers = () => fromCopy(s, { kind: "house.change", id: a.id, rev: a.rev, name: "Family oats" } as Action, "fffffffffff1", { made: at(SAT, 10), now: at(SAT, 10) });
    if (order === "owner-first") { mine(); hers(); } else { hers(); mine(); }
    return s.codes[OATS].name;
  };
  assert.equal(settle("owner-first"), settle("copy-first"));
});

test("S-M1: a rename remembers that thing's own name, place, count and kind together; a note or a date doesn't move them", () => {
  const s = emptyStore();
  const pantry = run(s, { kind: "house.add", name: "Cereal", code: CEREAL, place: "pantry", how: "count", sort: "cans" });
  run(s, { kind: "house.add", name: "Cereal in fridge", code: CEREAL, place: "fridge", how: "level", sort: "milk" });
  const p = s.house.find((h) => h.id === pantry.id)!;
  run(s, { kind: "house.change", id: p.id, rev: p.rev, name: "Family cereal" });
  const { name, place, how, sort } = s.codes[CEREAL];
  assert.deepEqual({ name, place, how, sort }, { name: "Family cereal", place: "pantry", how: "count", sort: "cans" });
  // the fridge one's note and printed date, sent with everything the edit form shows: the remembered entry stays
  const f = live(s, CEREAL).find((h) => h.place === "fridge")!;
  run(s, { kind: "house.change", id: f.id, rev: f.rev, name: f.name, place: "fridge", how: "level", sort: "milk", note: "Open", useBy: "2026-12-20" } as Action);
  const after = s.codes[CEREAL];
  assert.deepEqual({ name: after.name, place: after.place, how: after.how, sort: after.sort }, { name: "Family cereal", place: "pantry", how: "count", sort: "cans" });
});

test("S-M2: an older envelope runs the older matching: no joining her scan to the owner's waiting row, and her name for her own scan is refused as before", () => {
  const s = emptyStore();
  run(s, { kind: "scan", code: CEREAL, park: true, place: "pantry" });
  fromCopy(s, scanned(), "ggggggggggg1", { older: true });
  assert.ok(!s.unnamed[0].aka?.length, "no identity of hers kept on the row");
  assert.throws(() => fromCopy(s, { kind: "house.add", name: "Cereal", code: CEREAL, unnamed: true, wait: herWait("ggggggggggg1"), place: "pantry" } as Action, "ggggggggggg2", { older: true }), changed);
  assert.equal(s.unnamed.length, 1);
  // and a thing made of a scan, named by a person (not the lookup), isn't renamed through its scan's identity
  const t = emptyStore();
  fromCopy(t, scanned(), "hhhhhhhhhhh1");
  run(t, { kind: "house.add", name: "Owner granola", code: CEREAL, unnamed: true, wait: herWait("hhhhhhhhhhh1"), place: "pantry" } as Action);
  assert.throws(() => fromCopy(t, { kind: "house.add", name: "Granola", code: CEREAL, unnamed: true, wait: herWait("hhhhhhhhhhh1"), place: "pantry" } as Action, "hhhhhhhhhhh2", { older: true }), changed);
  assert.equal(live(t, CEREAL)[0].name, "Owner granola");
});

test("S-H4: when a copy's change was made: its own stamp, up to five minutes ahead of this clock; further ahead, when it arrived", async () => {
  const { madeWhen } = await import("../src/lib/kitchen.ts");
  const real = Date.parse("2026-12-05T18:00:00Z");
  assert.equal(madeWhen(new Date(real - 60_000).toISOString(), real), real - 60_000, "a minute ago");
  assert.equal(madeWhen(new Date(real + 120_000).toISOString(), real), real + 120_000, "two minutes ahead: as it says");
  assert.equal(madeWhen(new Date(real + 301_000).toISOString(), real), real, "over five minutes ahead: when it arrived");
  assert.equal(madeWhen("not a time", real), undefined);
  // and a rename that says it was made later than it arrived wins over one made in between only within those minutes
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Oats", code: OATS, place: "pantry" }, OWNER, { made: real - 600_000 });
  run(s, { kind: "house.add", name: "Oats", code: OATS, place: "other" }, OWNER, { made: real - 600_000 });
  const [a, b] = live(s, OATS);
  fromCopy(s, { kind: "house.change", id: a.id, rev: a.rev, name: "From far ahead" } as Action, "kkkkkkkkkkk1");
  s.codes[OATS].named = { at: new Date(madeWhen(new Date(real + 3_600_000).toISOString(), real)!).toISOString(), key: "kira:kkkkkkkkkkk1" };
  run(s, { kind: "house.change", id: b.id, rev: b.rev, name: "Made after it arrived" }, OWNER, { made: real + 60_000 });
  assert.equal(s.codes[OATS].name, "Made after it arrived");
});
