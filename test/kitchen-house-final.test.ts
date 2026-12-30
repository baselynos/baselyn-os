// Family → Kitchen, round two's final fix pass (the house list's second review: docs/FAMILY-KITCHEN.md), the rules
// alone, with no server. Each test here was seen failing on the code before its fix. All data here is made up.
// - Speed: the page and the weekly draft look the house up once, however long the recipes and the history are.
// - Undo: a cooked mark's id never depends on what cooking used; Undo always names its mark; a round-one mark with no
//   versions saved unmarks the night and puts nothing back.
// - Ticks: an untick names the tick it reverses; a running-low purchase can be unticked; an old running-low tick never
//   lands on a recipe row.
// - Have it, the trip and put away: "Yes, we have it" names what the person saw; packages are shared out once across
//   every row; the trip's token has each row's amount; a carried row comes off the next list only as it was carried.
// - Dates: a round-one file with an impossible shopping day still opens; a new day has to be a real one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays } from "../src/lib/family.ts";
import {
  apply, draft, emptyStore, ensure, itemKey, KitchenError, listFor, MAX, seededIds, storeFrom, view,
  type Action, type CalRead, type Ingredient, type Store, type Who,
} from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const OWNER: Who = { name: "owner", role: "owner" };
const SAM: Who = { name: "sam", role: "family" };
const SAT = "2026-12-05";
const at = (day: string, h = 10) => { const [y, m, d] = day.split("-").map(Number); return +zoned(y, m, d, h, 0, TZ); };
let n = 0;
const ctx = (day = SAT, h = 10, once?: string) => ({ today: day, nowMs: at(day, h), tz: TZ, newId: () => `f${String(++n).padStart(9, "0")}`, ...(once ? { once } : {}) });
const run = (s: Store, a: Action, who: Who = OWNER, day = SAT) => apply(s, a, who, ctx(day));
const ing = (name: string, price: number | null = 3, staple = false): Ingredient => ({ name, amount: "1", store: "Corner Market", price, staple });
const FREE: CalRead = { busy: [] };
const item = (s: Store, name: string) => s.house.find((h) => h.name === name && !h.gone)!;
const changed = (e: unknown) => e instanceof KitchenError && e.code === 409;
function store(dishes: [string, Ingredient[], string[]?][] = []) {
  const s = emptyStore();
  for (const [name, ingredients, methods] of dishes) run(s, { kind: "dish.add", dish: { name, ingredients, methods: methods ?? ["stove"] } });
  return s;
}
const idOf = (s: Store, name: string) => s.dishes.find((d) => d.name === name)!.id;
const dish = (s: Store, name: string) => ({ kind: "dish" as const, dish: idOf(s, name) });

// ── speed (Astra, new high) ────────────────────────────
/** The kitchen at the allowed limits, with the history a busy one keeps: 300 dishes of 40 ingredients, 400 things in
 *  the house, 2,000 gone in the last weeks, 200 remembered names with ten matches each. */
function biggest() {
  const s = emptyStore();
  for (let d = 0; d < MAX.dishes; d++) s.dishes.push({ id: `d${d}`, name: `Dish ${d}`, cook: "", methods: ["grill", "stove"], ingredients: Array.from({ length: MAX.ingredients }, (_, i) => ing(`Thing ${(d * 7 + i) % 500} part ${i}`)), note: "", retired: null, rev: 1, added: { by: "owner", role: "owner", at: new Date(at(SAT)).toISOString() }, changed: null });
  for (let h = 0; h < MAX.house; h++) apply(s, { kind: "house.add", name: `Thing ${h} part ${h % 40}`, useBy: addDays(SAT, h % 5) }, OWNER, ctx());
  const like = s.house[0];
  for (let g = 0; g < 2000; g++) s.house.push({ ...structuredClone(like), id: `g${g}`, name: `Gone thing ${g}`, gone: { how: "used", by: "owner", role: "owner", at: new Date(at(SAT) - (g % 40) * 86_400_000).toISOString(), id: `m${g}` } });
  s.same = {};
  for (let k = 0; k < MAX.same; k++) s.same[itemKey(`Thing ${k} part ${k % 40}`)] = Array.from({ length: 10 }, (_, j) => itemKey(`Alias ${k} ${j}`));
  ensure(s, SAT, at(SAT), FREE, TZ);
  return s;
}
test("the whole page and the weekly draft at the allowed limits, with the history a busy kitchen keeps, are worked out quickly", () => {
  const s = biggest();
  const t0 = performance.now();
  view(s, SAT, TZ);
  const page = performance.now() - t0;
  assert.ok(page < 700, `the page took ${Math.round(page)} ms`);
  const w = s.weeks.length - 1;
  for (const k of Object.keys(s.days)) if (k >= s.weeks[w].start) delete s.days[k];
  const t1 = performance.now();
  draft(s, w, SAT, TZ);
  const drafting = performance.now() - t1;
  assert.ok(drafting < 700, `the draft took ${Math.round(drafting)} ms`);
});

// ── Cooked it and its Undo (Sol, new high 2; round one H2, M2, M5) ──
/** The same change run on two kitchens (a family copy's and the owner's), with the ids worked out from its own id. */
const twice = (a: Store, b: Store, act: Action, change: string, day = SAT) => [a, b].map((s) => apply(s, act, SAM, { ...ctx(day, 18, `sam:${change}`), newId: seededIds(change) }));
test("a cooked mark's id never depends on what cooking used: a restock before her Cooked it arrives leaves her Undo good, and each use-up's id stays its own", () => {
  const copy = store([["Soup night", [ing("Tomato soup"), ing("Beans")]]]);
  run(copy, { kind: "house.add", name: "Tomato soup", place: "pantry" });
  run(copy, { kind: "house.add", name: "Beans", place: "pantry" });
  run(copy, { kind: "day.set", day: SAT, dinner: dish(copy, "Soup night") });
  // her copy had one tin of each; on the owner's OS someone had put a second tin of soup in before it got there
  const owner = structuredClone(copy), soup = item(owner, "Tomato soup");
  run(owner, { kind: "house.more", id: soup.id, rev: soup.rev });
  twice(copy, owner, { kind: "day.cooked", day: SAT, saw: dish(copy, "Soup night"), rev: 1 }, "ccccccccccc1");
  assert.equal(owner.days[SAT].cooked!.id, copy.days[SAT].cooked!.id, "the same mark on both");
  const beans = (s: Store) => s.house.find((h) => h.name === "Beans")!;
  assert.equal(beans(owner).gone!.id, beans(copy).gone!.id, "the beans' use-up is the same mark on both");
  apply(owner, { kind: "day.uncook", day: SAT, saw: copy.days[SAT].cooked!.id! }, SAM, ctx(SAT, 19, "sam:ccccccccccc2"));
  assert.equal(owner.days[SAT].cooked, null, "her Undo went through");
  assert.deepEqual([item(owner, "Tomato soup").count, item(owner, "Beans").count], [2, 1], "and put back what cooking took there");
});

test("Made something else gets a mark of its own, the same on both sides whether or not a dish was saved, and its Undo names it", () => {
  const copy = store([["Tacos", [ing("Tortillas")]]]), owner = store([["Tacos", [ing("Tortillas")]], ["Fish sticks", []]]);
  twice(copy, owner, { kind: "day.cooked", day: SAT, other: "Fish sticks", save: true }, "ddddddddddd1");
  const mark = copy.days[SAT].cooked!.id;
  assert.equal(typeof mark, "string");
  assert.equal(owner.days[SAT].cooked!.id, mark, "the dish was new on her copy and there already on the owner's: one mark");
  run(owner, { kind: "day.uncook", day: SAT, saw: mark! });
  assert.equal(owner.days[SAT].cooked, null);
});

test("Undo Cooked it with no mark named is refused, and Cooked it with no dinner named is refused; nothing is used or put back", () => {
  const s = store([["Toast", [ing("Bread")]], ["Soup", [ing("Broth")]]]);
  run(s, { kind: "house.add", name: "Bread" });
  run(s, { kind: "house.add", name: "Broth" });
  run(s, { kind: "day.set", day: SAT, dinner: dish(s, "Toast") });
  assert.throws(() => run(s, { kind: "day.cooked", day: SAT, rev: 1 } as Action), changed, "no dinner named");
  assert.ok(item(s, "Bread"), "nothing used");
  run(s, { kind: "day.cooked", day: SAT, saw: dish(s, "Toast"), rev: 1 });
  assert.throws(() => run(s, { kind: "day.uncook", day: SAT } as Action), changed, "no mark named");
  assert.ok(s.days[SAT].cooked, "still marked");
  assert.ok(!item(s, "Bread"), "the bread stays used");
});

test("a cooked mark from the round-one file has no versions saved: its Undo unmarks the night and puts nothing back, so a later use-up is never undone", () => {
  // a round-one kitchen: Spaghetti night cooked, the box used up, no versions kept
  const v1 = {
    v: 1, dishes: [{ id: "d1", name: "Spaghetti night", cook: "", methods: ["stove"], ingredients: [ing("Spaghetti")], note: "", retired: null, rev: 1, added: { by: "owner", role: "owner", at: "2026-12-01T18:00:00.000Z" }, changed: null }],
    days: { [SAT]: { dinner: { kind: "dish", dish: "d1" }, set: null, cooked: { dish: "d1", used: ["h1"], by: "owner", role: "owner", at: "2026-12-06T02:00:00.000Z" } } },
    weeks: [], staples: {}, settings: { budget: null, monthStart: 5, tight: null, morningFrom: 8, morningTo: 12, remindHour: 18 },
    house: [{ id: "h1", name: "Spaghetti", kind: "bought", added: { by: "owner", role: "owner", at: "2026-12-01T18:00:00.000Z" }, useBy: null, from: null, gone: { how: "used", by: "owner", role: "owner", at: "2026-12-06T02:00:00.000Z" } }],
  };
  const s = storeFrom(v1, TZ)!;
  // after the update: the box put back by hand, then used up by someone else
  const box = s.house[0];
  run(s, { kind: "house.back", id: box.id, mark: `t:${box.gone!.at}` });
  run(s, { kind: "house.gone", id: box.id, how: "used", rev: s.house[0].rev }, SAM);
  const r = run(s, { kind: "day.uncook", day: SAT, saw: s.days[SAT].cooked!.at });
  assert.equal(s.days[SAT].cooked, null, "the night is unmarked");
  assert.equal(s.house[0].gone?.by, "sam", "her use-up stands");
  assert.match(r.note ?? "", /wasn't put back/);
});

// ── ticks (Sol, new high 3; round one H4, M6) ─────────
test("a running-low purchase can be unticked: the ticked row carries the purchase's own identity, never the old container's", () => {
  const s = store([["Toast", [ing("Bread")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].id;
  run(s, { kind: "house.add", name: "Chocolate milk", how: "level", level: "low" });
  const old = item(s, "Chocolate milk"), row = listFor(s, 0, SAT).find((x) => x.name === "Chocolate milk")!;
  run(s, { kind: "list.check", week: wk, key: row.key, done: true, item: row.id, rev: row.rev });
  const bought = item(s, "Chocolate milk"), ticked = listFor(s, 0, SAT).find((x) => x.key === row.key)!;
  assert.ok(ticked.checked);
  assert.equal(ticked.tick, bought.id, "the ticked row names the purchase");
  assert.equal(ticked.id, undefined, "and not the old container");
  run(s, { kind: "list.check", week: wk, key: row.key, done: false, tick: ticked.tick });
  assert.deepEqual(s.house.filter((h) => !h.gone).map((h) => [h.id, h.level]), [[old.id, "low"]], "the old one is back, the full one gone");
});

test("an untick names the tick it reverses: unticked and ticked again, the old untick is refused and the new purchase stays", () => {
  const s = store([["Cereal", [ing("Milk")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].id;
  run(s, { kind: "list.check", week: wk, key: "milk", done: true });
  const first = listFor(s, 0, SAT).find((x) => x.key === "milk")!.tick;
  run(s, { kind: "list.check", week: wk, key: "milk", done: false, tick: first });
  run(s, { kind: "list.check", week: wk, key: "milk", done: true }, SAM);
  const now = item(s, "Milk");
  assert.throws(() => run(s, { kind: "list.check", week: wk, key: "milk", done: false, tick: first }), changed, "the first tick's untick");
  assert.throws(() => run(s, { kind: "list.check", week: wk, key: "milk", done: false }), changed, "an untick naming no tick");
  assert.equal(item(s, "Milk").id, now.id, "her purchase stays");
  // a staple's tick has an identity of its own too
  const t = store([["Toast", [ing("Butter", 4, true)]]]);
  ensure(t, SAT, at(SAT), FREE, TZ);
  run(t, { kind: "staple", key: "butter", state: "out" });
  run(t, { kind: "list.check", week: t.weeks[0].id, key: "butter", done: true });
  const tick = listFor(t, 0, SAT).find((x) => x.key === "butter")!.tick;
  assert.equal(typeof tick, "string");
  run(t, { kind: "list.check", week: t.weeks[0].id, key: "butter", done: false, tick });
  assert.equal(t.staples.butter?.state, "out", "unticked: the staple is out again");
});

test("an old running-low tick never lands on a recipe row with the same name: it's refused, and nothing is bought or used up", () => {
  const s = store();
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0];
  run(s, { kind: "house.add", name: "Milk", how: "level", level: "low" });
  const low = item(s, "Milk"), row = listFor(s, 0, SAT).find((x) => x.key === "milk")!;
  assert.equal(row.from, "house");
  // someone adds Cereal and puts it on a night: Milk is a recipe row now
  run(s, { kind: "dish.add", dish: { name: "Cereal", ingredients: [ing("Milk")] } }, SAM);
  run(s, { kind: "day.set", day: w.start, dinner: dish(s, "Cereal") }, SAM);
  assert.equal(listFor(s, 0, SAT).find((x) => x.key === "milk")!.from, "dishes");
  assert.throws(() => run(s, { kind: "list.check", week: w.id, key: "milk", done: true, item: row.id, rev: row.rev }), changed);
  assert.deepEqual(s.house.filter((h) => !h.gone).map((h) => h.id), [low.id], "the low milk alone, untouched");
});

// ── Have it, the trip and put away (Sol, new highs 4 and 5; round one M8, M10, M12) ──
test("Yes, we have it names what the person saw: renamed since (still a maybe), it's refused, and nothing is remembered or used", () => {
  const s = store([["Spaghetti night", [ing("Spaghetti", 5)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0];
  run(s, { kind: "day.set", day: w.start, dinner: dish(s, "Spaghetti night") });
  run(s, { kind: "house.add", name: "Store spaghetti", place: "pantry" });
  const row = listFor(s, 0, SAT).find((x) => x.key === "spaghetti")!;
  assert.equal(row.might?.name, "Store spaghetti");
  // someone corrects that same entry: it's squash
  const h = item(s, "Store spaghetti");
  run(s, { kind: "house.change", id: h.id, rev: h.rev, name: "Spaghetti squash" }, SAM);
  assert.throws(() => run(s, { kind: "list.same", week: w.id, key: row.key, item: row.might!.id, saw: "Store spaghetti" }), changed);
  assert.throws(() => run(s, { kind: "list.same", week: w.id, key: row.key, item: row.might!.id } as Action), changed, "naming nothing seen");
  assert.equal(s.same?.spaghetti, undefined, "nothing remembered");
  assert.equal(listFor(s, 0, SAT).find((x) => x.key === "spaghetti")!.price, 5, "still to buy");
  run(s, { kind: "list.same", week: w.id, key: row.key, item: row.might!.id, saw: "Spaghetti squash" });
  assert.deepEqual(s.same?.spaghetti, ["spaghetti squash"], "a yes for what's shown now");
});

test("Put the trip away takes a carried row off the next list only as it was carried: one marked WIC there since stays", () => {
  const s = store();
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0], day = w.start;
  run(s, { kind: "list.add", week: w.id, name: "Apples", price: 4 }, OWNER, day);
  run(s, { kind: "list.add", week: w.id, name: "Bread", price: 3 }, OWNER, day);
  run(s, { kind: "trip.done", week: w.id, list: view(s, day, TZ).shop!.token }, OWNER, day);
  const next = s.weeks[1], apples = next.own.find((o) => o.name === "Apples")!;
  // on the next list, someone marks the carried Apples as paid with WIC
  run(s, { kind: "list.wic", week: next.id, key: `own:${apples.id}`, wic: true }, SAM, day);
  const rows = s.weeks[0].trip!.items;
  run(s, { kind: "trip.stow", week: w.id, add: [rows.find((x) => x.name === "Apples")!.key!, rows.find((x) => x.name === "Bread")!.key!] }, OWNER, day);
  assert.ok(item(s, "Apples"), "what came home is in the house");
  assert.deepEqual(s.weeks[1].own.map((o) => [o.name, o.wic === true]), [["Apples", true]], "her WIC row stays; the untouched bread comes off");
});

test("a trip saved before rows had keys: putting away a carried row takes it off the next list too", () => {
  const s = store();
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0], day = w.start;
  run(s, { kind: "list.add", week: w.id, name: "Apples", price: 4 }, OWNER, day);
  run(s, { kind: "trip.done", week: w.id, list: view(s, day, TZ).shop!.token }, OWNER, day);
  for (const x of s.weeks[0].trip!.items) delete x.key; // (as a trip from before keys were kept was saved)
  assert.ok(s.weeks[1].own.some((o) => o.name === "Apples"), "carried");
  const k = s.weeks[0].trip!.items.findIndex((x) => x.name === "Apples");
  run(s, { kind: "trip.stow", week: w.id, add: [`#${k}`] }, OWNER, day);
  assert.ok(item(s, "Apples"));
  assert.ok(!s.weeks[1].own.some((o) => o.name === "Apples"), "it came home: off the next list");
});

test("one package covers one dinner across every row: a box said to be the same as another ingredient isn't counted for both", () => {
  const s = store([["Spaghetti night", [ing("Spaghetti", 5)]], ["Pasta bake", [ing("Store spaghetti", 5)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0];
  run(s, { kind: "day.set", day: w.start, dinner: dish(s, "Spaghetti night") });
  run(s, { kind: "day.set", day: addDays(w.start, 1), dinner: dish(s, "Pasta bake") });
  run(s, { kind: "house.add", name: "Store spaghetti", place: "pantry" });
  const row = listFor(s, 0, SAT).find((x) => x.key === "spaghetti")!;
  run(s, { kind: "list.same", week: w.id, key: row.key, item: row.might!.id, saw: row.might!.name });
  const rows = listFor(s, 0, SAT).filter((x) => x.key === "spaghetti" || x.key === "store spaghetti");
  assert.equal(rows.filter((x) => x.have).length, 1, "one box: one of the two rows has it");
  assert.equal(rows.reduce((t, x) => t + (x.have ? 0 : x.price ?? 0), 0), 5, "the other is still $5 to get");
});

test("the trip's token has each row's amount: a row changed from one box to two at the same price refuses the old Trip done", () => {
  const s = store([["Spaghetti night", [{ ...ing("Spaghetti", 5), amount: "1 box" }]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0], day = w.start;
  run(s, { kind: "day.set", day, dinner: dish(s, "Spaghetti night") }, OWNER, day);
  const token = view(s, day, TZ).shop!.token, d = s.dishes[0];
  run(s, { kind: "dish.edit", id: d.id, rev: d.rev, dish: { name: d.name, ingredients: [{ ...ing("Spaghetti", 5), amount: "2 boxes" }] } }, SAM, day);
  assert.throws(() => run(s, { kind: "trip.done", week: w.id, list: token }, OWNER, day), changed);
  assert.equal(s.weeks[0].trip, null);
});

// ── dates (Sol, new high 6; round one M16) ─────────────
/** A round-one kitchen whose weeks' shopping days are as given (round one checked only a day's shape). */
const v1With = (starts: string[]) => ({
  v: 1, dishes: [], days: {}, staples: {}, house: [], settings: { budget: null, monthStart: 5, tight: null, morningFrom: 8, morningTo: 12, remindHour: 18 },
  weeks: starts.map((start, i) => ({ id: `wk-week${i}`, start, picked: i === 1 ? { by: "owner", role: "owner", at: "2026-02-20T18:00:00.000Z" } : null, why: i === 1 ? "picked" : "free", drafted: "2026-02-15T18:00:00.000Z",
    checked: {}, moved: {}, own: i === 1 ? [{ id: "o1", name: "Napkins", amount: "", store: "", price: 4, added: { by: "owner", role: "owner", at: "2026-02-20T18:00:00.000Z" } }] : [], trip: null, cleanout: { seen: [], done: null }, reminded: null })),
});
test("a round-one file with an impossible shopping day still opens after the update: the day is mended, the week keeps its name and all it holds", () => {
  const s = storeFrom(v1With(["2026-02-17", "2026-02-30", "2026-03-05"]), TZ);
  assert.ok(s, "it opens");
  assert.deepEqual(s.weeks.map((w) => [w.id, w.start]), [["wk-week0", "2026-02-17"], ["wk-week1", "2026-02-28"], ["wk-week2", "2026-03-05"]], "the nearest real day before it");
  assert.deepEqual([s.weeks[1].own.map((o) => o.name), s.weeks[1].why, !!s.weeks[1].picked], [["Napkins"], "picked", true], "everything in it kept");
  // the day before it is the week before's own: the first real day after it
  const t = storeFrom(v1With(["2026-02-28", "2026-02-30", "2026-03-05"]), TZ)!;
  assert.equal(t.weeks[1].start, "2026-03-01");
  // a month past December, in a late-December pick
  const u = storeFrom(v1With(["2026-12-22", "2026-13-01", "2027-01-06"]), TZ)!;
  assert.equal(u.weeks[1].start, "2026-12-31");
});

test("a new day has to be a real one: a night or a shopping day like Nov 31 is refused, and nothing changes", () => {
  const s = store([["Toast", [ing("Bread")]]]);
  ensure(s, "2026-11-27", at("2026-11-27"), FREE, TZ);
  const w = s.weeks[0], was = w.start;
  assert.throws(() => run(s, { kind: "day.set", day: "2026-11-31", dinner: { kind: "out" } }, OWNER, "2026-11-27"), (e: any) => e.code === 400);
  assert.equal(s.days["2026-11-31"], undefined);
  assert.throws(() => run(s, { kind: "shop.pick", week: w.id, day: "2026-11-31" }, OWNER, "2026-11-27"), (e: any) => e.code === 400);
  assert.equal(s.weeks[0].start, was);
});

// ── the rest of round one's partly fixed (Sol H3, M3; Astra 1, 9, 10) ──
test("a clean-out answer is refused once that clean-out is done; the thing stays as it is", () => {
  const s = store([["Toast", [ing("Bread")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0], eve = addDays(w.start, -1);
  run(s, { kind: "house.add", name: "Yogurt", useBy: eve }, OWNER, eve);
  const y = item(s, "Yogurt");
  run(s, { kind: "cleanout.done", week: w.id }, SAM, eve);
  assert.throws(() => run(s, { kind: "cleanout", week: w.id, id: y.id, rev: y.rev, answer: "tossed" }, OWNER, eve), changed);
  assert.ok(item(s, "Yogurt"), "not tossed");
});

test("a copy's scan of a barcode the house knows carries the name, the kind and the place it saw: renamed and moved since, it's refused", () => {
  const PASTA = "0036000291452";
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Penne", code: PASTA, place: "pantry" });
  const p = item(s, "Penne");
  run(s, { kind: "house.gone", id: p.id, how: "used", rev: p.rev });
  // what her copy would do with it: a new pack of Penne in the pantry
  const copy = structuredClone(s), did = apply(copy, { kind: "scan", code: PASTA }, SAM, ctx()).did!;
  assert.deepEqual(item(copy, "Penne") && [item(copy, "Penne").how, item(copy, "Penne").place], ["count", "pantry"]);
  // on the owner's OS meanwhile: the barcode is remembered as a drink kept by level in the fridge
  run(s, { kind: "house.add", name: "Iced tea", code: PASTA, how: "level", place: "fridge" });
  const t = item(s, "Iced tea");
  run(s, { kind: "house.gone", id: t.id, how: "used", rev: t.rev });
  assert.throws(() => apply(s, { kind: "scan", code: PASTA, did }, SAM, ctx(SAT, 10, "sam:eeeeeeeeeee1")), changed);
  assert.equal(s.house.filter((h) => !h.gone).length, 0, "nothing added");
});

test("the owner changing only a printed date keeps the barcode's remembered name; past the limit the oldest goes (round four: whoever named it; before, never one the owner named)", () => {
  const MILK = "0012345678905";
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Whole milk", code: MILK });
  const m = item(s, "Whole milk");
  run(s, { kind: "house.change", id: m.id, rev: m.rev, name: "Skim" }, SAM);
  assert.equal(s.codes[MILK].name, "Skim", "round four: her rename is the remembered name");
  const k = item(s, "Skim");
  run(s, { kind: "house.change", id: k.id, rev: k.rev, useBy: "2026-12-12" });
  assert.equal(s.codes[MILK].name, "Skim", "a printed date alone keeps the remembered name");
  assert.equal(s.codes[MILK].keep, 7, "the printed date is remembered");
  // the house remembers as many barcodes as it may, every one the owner's
  const fill = () => {
    const full = emptyStore();
    for (let i = 0; i < MAX.codes; i++) full.codes[`2${String(i).padStart(12, "0")}`] = { name: `Thing ${i}`, how: "count", place: "pantry", sort: "cans", keep: null, by: { by: "owner", role: "owner", at: new Date(at(SAT) - (i + 1) * 60_000).toISOString() }, from: "person" };
    return full;
  };
  const full = fill();
  run(full, { kind: "house.add", name: "Her crackers", code: "0036000291452" }, SAM);
  assert.equal(Object.keys(full.codes).length, MAX.codes);
  assert.equal(full.codes["0036000291452"].name, "Her crackers", "the oldest went to make room");
  // by the older rules her new one let go of its own instead
  const older = fill();
  apply(older, { kind: "house.add", name: "Her crackers", code: "0036000291452" }, SAM, { ...ctx(), older: true });
  assert.ok(Object.values(older.codes).every((c) => c.by.role === "owner"), "every one the owner named is still there");
});

test("what's gone is kept to 2,000 rows however many went in the last weeks, the newest first", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Filler" });
  const like = s.house[0];
  s.house = [];
  for (let g = 0; g < 2100; g++) s.house.push({ ...structuredClone(like), id: `g${g}`, gone: { how: "used", by: "owner", role: "owner", at: new Date(at(SAT) - g * 600_000).toISOString(), id: `m${g}` } });
  run(s, { kind: "house.add", name: "Eggs" });
  const gone = s.house.filter((h) => h.gone);
  assert.equal(gone.length, 2000);
  assert.ok(gone.some((h) => h.id === "g0") && !gone.some((h) => h.id === "g2099"), "the newest kept");
});

test("one plain-text rule for what's shown: a refusal, a closed trip's rows and a staple's name lose invisible characters too", () => {
  const s = store([["Toast", [ing("Bread")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  run(s, { kind: "house.add", name: "Eggs" });
  s.house.push({ ...s.house[0], id: "old0000001", name: "Old​name﻿" });
  assert.throws(() => run(s, { kind: "house.more", id: "old0000001", rev: 99 }), (e: any) => /Oldname/.test(e.message) && !/[​﻿]/.test(e.message));
  const w = s.weeks[0];
  w.trip = { done: new Date(at(SAT)).toISOString(), by: null, paid: null, rough: 0, items: [{ name: "Ap​ples‮", amount: "1⁠ bag", store: "Farm​ Stand", price: 4, got: true }] };
  s.staples["butter"] = { name: "Bu​tter", state: "out", by: "owner", role: "owner", at: new Date(at(SAT)).toISOString() };
  const v = view(s, SAT, TZ);
  assert.deepEqual([v.lastTrip!.trip.items[0].name, v.lastTrip!.trip.items[0].amount, v.lastTrip!.trip.items[0].store], ["Apples", "1 bag", "Farm Stand"]);
  assert.equal((v.week ?? v.next)!.trip!.items[0].name, "Apples");
  assert.equal(v.staples.find((x) => x.key === "butter")!.name, "Butter");
});

test("the round-one file whose shopping day the round-one code took as Feb 30 (made by that code) opens, its week and list intact", () => {
  const raw = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "kitchen-round-one-queue", "feb30-kitchen.json"), "utf8"));
  assert.equal(raw.weeks[0].start, "2027-02-30", "as round one saved it");
  const s = storeFrom(raw, TZ);
  assert.ok(s, "it opens");
  assert.deepEqual([s.weeks[0].id, s.weeks[0].start, s.weeks[0].own.map((o) => o.name)], ["wk-2027-03-02", "2027-02-28", ["Napkins"]]);
  assert.ok(s.house.some((h) => h.name === "Soup"));
  assert.ok(storeFrom(JSON.parse(JSON.stringify(s)), TZ), "and what it's saved as reads back");
});
