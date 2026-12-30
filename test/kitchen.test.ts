// Family → Kitchen's rules (src/lib/kitchen.ts), with no server: the weeks and their shopping days, the draft (never
// twice in a week, longest-since first, the in-the-house and tight-week boosts, deterministic, empty nights only, a
// person's pick never touched), the shopping list (merged, minus the house, by store, staples, checked items), the
// house (checking off, cooking uses up, leftovers, the clean-out), the budget month and its fair share, Quick dinner,
// the import, and the edit that would overwrite someone else's (refused). All data here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays, dayStart } from "../src/lib/family.ts";
import {
  apply, tickOf, listToken, budget, budgetMonth, roughTotal, upgradeHouse, cleanoutDue, storeFrom, cleanoutItems, draft, emptyStore, ensure, importDishes, itemKey, listFor, quick, suggestShop, upcoming, view, weekEnd, weekOf,
  type Action, type CalRead, type Ingredient, type Store, type Who,
} from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const OWNER: Who = { name: "owner", role: "owner" };
const SAM: Who = { name: "sam", role: "family" };
// a Saturday at 10 AM, and the clock on any day at any hour
const SAT = "2026-12-05";
const at = (day: string, h = 10) => { const [y, m, d] = day.split("-").map(Number); return +zoned(y, m, d, h, 0, TZ); };
let n = 0;
const ctx = (day = SAT, h = 10) => ({ today: day, nowMs: at(day, h), tz: TZ, newId: () => `t${String(++n).padStart(9, "0")}` });
// (a test names a week by its shopping day as it is at that moment; the rules name it by its own name, which `run`
// looks up, so a week that moved is still named by the day it's on now)
const named = (s: Store, a: Action): Action => "week" in a && typeof a.week === "string" && /^\d{4}-\d\d-\d\d$/.test(a.week) ? { ...a, week: s.weeks.find((w) => w.start === a.week)?.id ?? a.week } : a;
// (Trip done carries the list as the person saw it, listToken; a test about something else sends the list as it is)
// (and an untick names the tick it takes back, as it stands)
const seen = (s: Store, a: Action, day: string): Action => a.kind === "trip.done" && a.list === undefined && a.saw === undefined ? { ...a, list: listToken(String(a.week), listFor(s, s.weeks.findIndex((w) => w.id === a.week), day)) }
  : a.kind === "list.check" && !a.done && a.tick === undefined ? { ...a, ...(((c) => (c ? { tick: tickOf(c) } : {}))(s.weeks.find((w) => w.id === a.week)?.checked[a.key])) } : a;
const run = (s: Store, a: Action, who: Who = OWNER, day = SAT, h = 10) => apply(s, seen(s, named(s, a), day), who, ctx(day, h));
const ing = (name: string, store = "Corner Market", price: number | null = 3, staple = false): Ingredient => ({ name, amount: "1", store, price, staple });
const FREE: CalRead = { busy: [] };
const busyMorning = (day: string) => ({ id: day, cal: "family" as const, title: "Busy", start: at(day, 9), end: at(day, 10), allDay: false });
function store(dishes: [string, Ingredient[], string[]?][] = []) {
  const s = emptyStore();
  for (const [name, ingredients, methods] of dishes) run(s, { kind: "dish.add", dish: { name, ingredients, methods: methods ?? ["stove"] } });
  return s;
}
const idOf = (s: Store, name: string) => s.dishes.find((d) => d.name === name)!.id;
const dinnerOn = (s: Store, day: string) => { const d = s.days[day]?.dinner; return d?.kind === "dish" ? s.dishes.find((x) => x.id === d.dish)!.name : d?.kind ?? null; };

test("the shopping day: Tuesday first, never Sunday, a free morning, Tuesday when the calendar can't be read", () => {
  const st = { morningFrom: 8, morningTo: 12 };
  // the week of Sun Dec 6 – Sat Dec 12: Tuesday is the 8th
  assert.deepEqual(suggestShop("2026-12-06", "2026-12-12", "2026-12-06", FREE, TZ, st), { day: "2026-12-08", why: "free" });
  assert.deepEqual(suggestShop("2026-12-06", "2026-12-12", "2026-12-06", { busy: [busyMorning("2026-12-08")] }, TZ, st), { day: "2026-12-09", why: "free" }, "Tuesday busy: Wednesday");
  assert.deepEqual(suggestShop("2026-12-06", "2026-12-12", "2026-12-06", { busy: [busyMorning("2026-12-08"), busyMorning("2026-12-09")] }, TZ, st), { day: "2026-12-07", why: "free" }, "then Monday");
  const afternoon = { id: "x", cal: "family" as const, title: "Busy", start: at("2026-12-08", 13), end: at("2026-12-08", 15), allDay: false };
  assert.equal(suggestShop("2026-12-06", "2026-12-12", "2026-12-06", { busy: [afternoon] }, TZ, st).day, "2026-12-08", "an afternoon event leaves the morning free");
  const all = ["07", "08", "09", "10", "11", "12"].map((d) => busyMorning(`2026-12-${d}`));
  assert.deepEqual(suggestShop("2026-12-06", "2026-12-12", "2026-12-06", { busy: all }, TZ, st), { day: "2026-12-08", why: "busy" }, "nothing free: Tuesday anyway, and it says so");
  assert.deepEqual(suggestShop("2026-12-06", "2026-12-12", "2026-12-06", null, TZ, st), { day: "2026-12-08", why: "no-calendar" });
  assert.equal(suggestShop("2026-12-06", "2026-12-12", "2026-12-09", FREE, TZ, st).day, "2026-12-09", "never before the earliest day it may be");
  for (let d = "2026-12-01"; d < "2026-12-31"; d = addDays(d, 1)) assert.notEqual(new Date(`${suggestShop(d, addDays(d, 6), d, FREE, TZ, st).day}T12:00:00Z`).getUTCDay(), 0, "never a Sunday");
});

test("the weeks: a week runs from its shopping day to the day before the next; the next one follows the calendar until it's picked", () => {
  const s = store([["Tacos", [ing("Tortillas")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  assert.equal(s.weeks[0].start, "2026-12-08", "the first week starts on the coming Tuesday");
  assert.equal(dinnerOn(s, "2026-12-08"), "Tacos", "and gets its first draft straight away");
  assert.equal(weekOf(s, SAT), -1, "today isn't in a week yet");
  assert.equal(upcoming(s, SAT), 0);
  assert.equal(s.weeks[1].start, "2026-12-15", "and the one after it");
  assert.equal(weekEnd(s, 0), "2026-12-14");
  // the calendar changes: Tuesday the 15th gets busy; the next week (not drafted, not picked) follows
  ensure(s, "2026-12-08", at("2026-12-08"), { busy: [busyMorning("2026-12-15")] }, TZ);
  assert.equal(s.weeks[1].start, "2026-12-16");
  assert.equal(weekEnd(s, 0), "2026-12-15", "this week grows by a day; nothing moves");
  // a person picks: it sticks, whatever the calendar says next
  run(s, { kind: "shop.pick", week: "2026-12-16", day: "2026-12-14" }, SAM, "2026-12-08");
  assert.equal(s.weeks[1].start, "2026-12-14");
  assert.deepEqual([s.weeks[1].picked?.by, s.weeks[1].why], ["sam", "picked"]);
  ensure(s, "2026-12-09", at("2026-12-09"), FREE, TZ);
  assert.equal(s.weeks[1].start, "2026-12-14", "a pick stays");
  assert.throws(() => run(s, { kind: "shop.pick", week: "2026-12-14", day: "2026-12-08" }, OWNER, "2026-12-09"), /today or a day ahead/);
  assert.throws(() => run(s, { kind: "shop.pick", week: "2026-12-08", day: "2026-12-15" }, OWNER, "2026-12-08"), /before it/, "never past the next shopping day");
  // the week rolls over on its shopping day, and a new next week appears
  ensure(s, "2026-12-14", at("2026-12-14"), FREE, TZ);
  assert.equal(weekOf(s, "2026-12-14"), 1);
  assert.equal(s.weeks.length, 3);
});

test("the draft: never twice in a week, longest since first, the house and tight-week boosts, only empty nights, the same answer every time", () => {
  const dishes: [string, Ingredient[]][] = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India"].map((d, k) => [d, [ing(`${d} meat`, "Corner Market", 2 + k)]]);
  const mk = () => {
    const s = store(dishes);
    // history: each cooked once, Alpha most recently, India longest ago
    dishes.forEach(([name], k) => { const day = addDays("2026-12-04", -k); s.days[day] = { dinner: { kind: "dish", dish: idOf(s, name) }, set: null, cooked: { dish: idOf(s, name), by: "owner", role: "owner", at: "" } }; });
    return s;
  };
  const a = mk();
  // Sam already set Wednesday; Thursday is Eating out
  run(a, { kind: "day.set", day: "2026-12-09", dinner: { kind: "dish", dish: idOf(a, "Alpha") } }, SAM);
  run(a, { kind: "day.set", day: "2026-12-10", dinner: { kind: "out" } }, SAM);
  ensure(a, "2026-12-06", at("2026-12-06"), FREE, TZ);
  const nights = Array.from({ length: 7 }, (_, k) => addDays("2026-12-08", k));
  assert.deepEqual(nights.map((d) => dinnerOn(a, d)), ["India", "Alpha", "out", "Hotel", "Golf", "Foxtrot", "Echo"], "longest since first; Sam's two nights untouched");
  assert.equal(a.days["2026-12-09"].set?.by, "sam", "her pick is still hers (locked)");
  const names = nights.map((d) => dinnerOn(a, d)).filter((x) => x !== "out");
  assert.equal(new Set(names).size, names.length, "no dish twice in the week");
  // the same store gives the same week
  const b = mk();
  run(b, { kind: "day.set", day: "2026-12-09", dinner: { kind: "dish", dish: idOf(b, "Alpha") } }, SAM);
  run(b, { kind: "day.set", day: "2026-12-10", dinner: { kind: "out" } }, SAM);
  ensure(b, "2026-12-06", at("2026-12-06"), FREE, TZ);
  assert.deepEqual(nights.map((d) => dinnerOn(b, d)), nights.map((d) => dinnerOn(a, d)), "deterministic");
  // the draft is made once: a second pass changes nothing, and Fill only fills nights that are empty
  const before = JSON.stringify(a.days);
  ensure(a, "2026-12-07", at("2026-12-07"), FREE, TZ);
  assert.equal(JSON.stringify(a.days), before, "made once per week");
  run(a, { kind: "day.set", day: "2026-12-12", dinner: null }, SAM, "2026-12-07");
  const r = run(a, { kind: "fill", week: "2026-12-08" }, OWNER, "2026-12-07");
  assert.match(r.note!, /Filled 1 night/);
  assert.equal(dinnerOn(a, "2026-12-12"), "Delta", "the next in line, not one already this week");
  assert.equal(dinnerOn(a, "2026-12-09"), "Alpha", "a person's pick is never changed by Fill");

  // the boosts: the house has Delta's food (+2), and a tight week puts the cheaper half first (+3)
  const c = mk();
  // (no use-by: only the +2 of having it, not the boost for something about to go bad)
  c.house.push({ ...upgradeHouse({ id: "h1", name: "Delta meat", kind: "bought", added: { by: "owner", role: "owner", at: "2026-12-01T10:00:00Z" }, useBy: null, from: null, gone: null }), useBy: null, dated: "none" });
  ensure(c, "2026-12-06", at("2026-12-06"), FREE, TZ);
  assert.equal(dinnerOn(c, "2026-12-12"), "Delta", "the house's boost lifts Delta a night earlier (it was the 13th)");
  const t = mk();
  t.settings = { ...t.settings, budget: 100, tight: 60 };
  ensure(t, "2026-12-06", at("2026-12-06"), FREE, TZ);
  // (Sunday the 6th is the old budget month's last day; the week drafted shops in the new one, so its money counts)
  assert.equal(budget(t, "2026-12-06", TZ, "2026-12-08").tight, true);
  const tight = nights.map((d) => dinnerOn(t, d));
  assert.deepEqual(tight, ["India", "Hotel", "Echo", "Golf", "Delta", "Foxtrot", "Charlie"], "the cheaper half moves up in a tight week");
});

test("planned but not cooked counts as recent, so next week doesn't repeat this week; made-something-else doesn't", () => {
  const s = store([["Alpha", [ing("A")]], ["Bravo", [ing("B")]], ["Charlie", [ing("C")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ); // the first week Dec 8 – 14
  const first = Array.from({ length: 3 }, (_, k) => dinnerOn(s, addDays("2026-12-08", k)));
  assert.deepEqual(first, ["Alpha", "Bravo", "Charlie"]);
  // the 8th: something else was made instead of Alpha
  run(s, { kind: "day.cooked", day: "2026-12-08", other: "Pizza from the freezer" }, SAM, "2026-12-08", 19);
  ensure(s, "2026-12-13", at("2026-12-13"), FREE, TZ); // the next week's draft (Dec 15)
  assert.equal(dinnerOn(s, "2026-12-15"), "Alpha", "Alpha wasn't made, so it's the longest since");
});

test("the shopping list: merged by name, minus the house, by store, with staples running low and people's own items; checking off puts it in the house", () => {
  const s = store([
    ["Tacos", [ing("Tortillas", "Corner Market", 3), ing("Ground turkey", "Club Warehouse", 6), ing("Taco seasoning", "Corner Market", 2, true)]],
    ["Burritos", [ing("tortilla", "Corner Market", 4), ing("Rice", "Club Warehouse", 2, true), ing("Beans", "Corner Market", 1)]],
  ]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].start;
  let list = listFor(s, 0, SAT);
  const tort = list.find((x) => x.key === itemKey("Tortillas"))!;
  assert.deepEqual([tort.dishes.sort(), tort.price, tort.amount], [["Burritos", "Tacos"], 7, "1"], "one line for both dishes; amounts in words joined only when they differ");
  assert.ok(!list.some((x) => /seasoning|rice/i.test(x.name)), "staples aren't counted");
  assert.deepEqual([...new Set(list.map((x) => x.store))], ["Club Warehouse", "Corner Market"]);
  // the house has beans: still on the list, as "Have it", and out of the total (round two). A staple runs low: on it.
  run(s, { kind: "list.have", week: wk, key: itemKey("Beans") });
  run(s, { kind: "staple", key: "rice", state: "out" }, SAM);
  run(s, { kind: "list.add", week: wk, name: "Paper towels", price: 9 }, SAM);
  list = listFor(s, 0, SAT);
  const beans = list.find((x) => x.name === "Beans")!;
  assert.deepEqual([beans.have?.place, beans.have?.what, beans.anyway], ["pantry", "1", false], "the house has it: shown as Have it, where and how much");
  assert.equal(roughTotal(list.filter((x) => x.name === "Beans")), 0, "and it isn't counted");
  assert.ok(list.some((x) => x.name === "Rice" && x.from === "staple"));
  assert.ok(list.some((x) => x.name === "Paper towels" && x.from === "own"));
  assert.throws(() => run(s, { kind: "list.add", week: wk, name: "paper towel" }), /already on the list/);
  // move one to another store, check two off
  run(s, { kind: "list.move", week: wk, key: itemKey("Ground turkey"), store: "Corner Market" });
  run(s, { kind: "list.check", week: wk, key: itemKey("Ground turkey"), done: true }, SAM);
  run(s, { kind: "list.check", week: wk, key: "rice", done: true }, SAM);
  list = listFor(s, 0, SAT);
  assert.equal(list.find((x) => x.name === "Ground turkey")?.store, "Corner Market");
  assert.equal(list.find((x) => x.name === "Ground turkey")?.checked?.by, "sam");
  assert.ok(s.house.some((h) => h.name === "Ground turkey" && !h.gone), "checked off: in the house");
  assert.equal(s.staples.rice, undefined, "a staple checked off is fine again");
  // uncheck puts it back the way it was
  run(s, { kind: "list.check", week: wk, key: "rice", done: false }, SAM);
  assert.equal(s.staples.rice?.state, "out");
  // trip done: the rough total of what was got, and the owner's own unchecked item moves to the next list
  assert.throws(() => run(s, { kind: "trip.done", week: s.weeks[1].start }), /hasn't come yet/);
  run(s, { kind: "trip.done", week: wk, paid: "" }, OWNER, "2026-12-08");
  assert.equal(s.weeks[0].trip?.rough, 6, "the turkey");
  assert.ok(s.weeks[1].own.some((o) => o.name === "Paper towels"), "what wasn't got goes on the next list");
  run(s, { kind: "trip.paid", week: wk, paid: "48.20" }, SAM, "2026-12-08");
  assert.equal(s.weeks[0].trip?.paid, 48.2);
  assert.equal(upcoming(s, "2026-12-08"), 1, "the next trip is next week's");
});

test("the house: cooking uses a dish's food, leftovers last four days, the clean-out the day before shopping counts what's tossed", () => {
  const s = store([["Tacos", [ing("Tortillas"), ing("Ground turkey"), ing("Taco seasoning", "Corner Market", 2, true)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].start;
  run(s, { kind: "list.check", week: wk, key: itemKey("Tortillas"), done: true }, OWNER, "2026-12-08");
  run(s, { kind: "list.check", week: wk, key: itemKey("Ground turkey"), done: true }, OWNER, "2026-12-08");
  assert.equal(dinnerOn(s, "2026-12-08"), "Tacos");
  run(s, { kind: "day.cooked", day: "2026-12-08", saw: s.days["2026-12-08"].dinner, rev: 1 }, SAM, "2026-12-08", 19);
  assert.ok(s.house.filter((h) => h.kind === "bought").every((h) => h.gone?.how === "used"), "cooking used them up");
  run(s, { kind: "day.uncook", day: "2026-12-08", saw: s.days["2026-12-08"].cooked!.id! }, SAM, "2026-12-08", 19);
  assert.ok(s.house.filter((h) => h.kind === "bought").every((h) => !h.gone), "undo puts them back");
  run(s, { kind: "day.cooked", day: "2026-12-08", saw: s.days["2026-12-08"].dinner, rev: 1 }, SAM, "2026-12-08", 19);
  assert.throws(() => run(s, { kind: "day.cooked", day: "2026-12-09" }, SAM, "2026-12-08"), /too far off/, "not a night that hasn't come");
  run(s, { kind: "leftover", what: "Taco meat" }, SAM, "2026-12-08", 20);
  const lo = s.house.find((h) => h.kind === "leftover")!;
  assert.equal(lo.useBy, "2026-12-12");
  // the clean-out: the evening before the next shopping day
  ensure(s, "2026-12-14", at("2026-12-14"), FREE, TZ);
  const up = upcoming(s, "2026-12-14");
  assert.equal(s.weeks[up].start, "2026-12-15");
  assert.equal(cleanoutDue(s, up, "2026-12-13"), false);
  assert.equal(cleanoutDue(s, up, "2026-12-14"), true);
  assert.deepEqual(cleanoutItems(s, up).map((h) => h.name), ["Taco meat"]);
  run(s, { kind: "cleanout", week: "2026-12-15", id: lo.id, answer: "tossed", rev: lo.rev }, SAM, "2026-12-14", 19);
  assert.equal(budget(s, "2026-12-14", TZ).tossed, 1, "tossed things are counted");
  run(s, { kind: "cleanout.done", week: "2026-12-15" }, SAM, "2026-12-14", 19);
  assert.equal(cleanoutDue(s, up, "2026-12-14"), false);
});

test("the budget month starts on its day (the Monday after when that's a weekend); spent is the real total, else the rough one; the share is what's left over the trips to come", () => {
  assert.deepEqual(budgetMonth("2026-12-10", 5), { from: "2026-12-07", to: "2027-01-04" }, "Sat Dec 5 → Mon Dec 7; Jan 5 is a Tuesday");
  assert.deepEqual(budgetMonth("2026-12-06", 5), { from: "2026-11-05", to: "2026-12-06" }, "the day before the month starts is last month");
  assert.deepEqual(budgetMonth("2026-08-03", 1), { from: "2026-08-03", to: "2026-08-31" }, "Sat Aug 1 → Mon Aug 3");
  assert.deepEqual(budgetMonth("2026-08-02", 1), { from: "2026-07-01", to: "2026-08-02" }, "so July's month runs to Aug 2");
  const s = store([["Tacos", [ing("Tortillas", "Corner Market", 30)]]]);
  s.settings = { ...s.settings, budget: 600, tight: 200 };
  ensure(s, "2026-12-07", at("2026-12-07"), FREE, TZ); // the first week: Tue Dec 8
  run(s, { kind: "list.check", week: "2026-12-08", key: itemKey("Tortillas"), done: true }, OWNER, "2026-12-08");
  run(s, { kind: "trip.done", week: "2026-12-08" }, OWNER, "2026-12-08");
  let b = budget(s, "2026-12-08", TZ);
  assert.equal(b.spent, 30, "no total typed: the rough price of what was got");
  run(s, { kind: "trip.paid", week: "2026-12-08", paid: 120 }, OWNER, "2026-12-08");
  b = budget(s, "2026-12-08", TZ);
  assert.deepEqual([b.from, b.to, b.spent, b.left], ["2026-12-07", "2027-01-04", 120, 480]);
  // trips to come in the month: Dec 15, 22, 29 (the next week, then one every 7 days)
  assert.equal(b.weeksLeft, 3);
  assert.equal(b.share, 160);
  assert.equal(b.tight, true, "160 is under the 200 the family set");
  const none = emptyStore();
  assert.equal(budget(none, SAT, TZ).share, null, "no amount typed: no share, nothing tight");
});

test("Quick dinner: air fryer, griddle or grill only, what the house has the food for first, three at most; picking one is tonight's locked choice", () => {
  const s = store([
    ["Wings", [ing("Wings")], ["air-fryer"]], ["Burgers", [ing("Beef"), ing("Buns")], ["griddle"]], ["Skewers", [ing("Chicken")], ["grill"]],
    ["Fish", [ing("Fish")], ["air-fryer"]], ["Soup", [ing("Broth")], ["stove"]],
  ]);
  s.house.push({ ...upgradeHouse({ id: "h", name: "Chicken", kind: "bought", added: { by: "owner", role: "owner", at: "" }, useBy: null, from: null, gone: null }), useBy: null, dated: "none" });
  const q = quick(s, SAT).map((d) => d.name);
  assert.equal(q.length, 3);
  assert.equal(q[0], "Skewers", "its food is in the house");
  assert.ok(!q.includes("Soup"));
  run(s, { kind: "quick.pick", dish: idOf(s, "Wings") }, SAM);
  assert.deepEqual([dinnerOn(s, SAT), s.days[SAT].set?.by], ["Wings", "sam"]);
});

test("dishes: checked when typed, an edit on an old copy is refused, retire keeps history, delete only without any", () => {
  const s = store();
  assert.throws(() => run(s, { kind: "dish.add", dish: { name: " " } }), /name/);
  assert.throws(() => run(s, { kind: "dish.add", dish: { name: "X", methods: ["microwave"] } }), /isn't a way of cooking/);
  assert.throws(() => run(s, { kind: "dish.add", dish: { name: "X", ingredients: [{ name: "a", price: "lots" }] } }), /dollar amount/);
  const { id } = run(s, { kind: "dish.add", dish: { name: "Chili", methods: ["Slow cooker"], ingredients: [{ name: "Beans", price: "$2.50" }] } });
  const d = s.dishes.find((x) => x.id === id)!;
  assert.deepEqual([d.methods, d.ingredients[0].price], [["slow-cooker"], 2.5]);
  assert.throws(() => run(s, { kind: "dish.add", dish: { name: "chili" } }), /already on the list/);
  // Sam and the owner both open it; Sam saves first; the owner's older copy is refused, Sam's stays
  run(s, { kind: "dish.edit", id: id!, rev: 1, dish: { name: "Chili", note: "Sam's note" } }, SAM);
  assert.throws(() => run(s, { kind: "dish.edit", id: id!, rev: 1, dish: { name: "Chili", note: "older" } }), /changed Chili since you opened it/);
  assert.equal(d.note, "Sam's note");
  // never on a night: it can be deleted; once it has been, only retired
  const { id: id2 } = run(s, { kind: "dish.add", dish: { name: "Soup" } });
  run(s, { kind: "dish.delete", id: id2! });
  run(s, { kind: "day.set", day: SAT, dinner: { kind: "dish", dish: id! } });
  assert.throws(() => run(s, { kind: "dish.delete", id: id! }), /only be retired/);
  run(s, { kind: "dish.retire", id: id! });
  assert.throws(() => run(s, { kind: "day.set", day: addDays(SAT, 1), dinner: { kind: "dish", dish: id! } }), /retired/);
  assert.equal(view(s, SAT, TZ).history[id!], true);
  run(s, { kind: "dish.retire", id: id!, back: true });
  assert.equal(d.retired, null);
  // made something else, saved as a dish
  const r = run(s, { kind: "day.cooked", day: SAT, other: "fish sticks", save: true }, SAM, SAT, 19);
  assert.match(r.note!, /Fish sticks saved as a dish/);
  assert.equal(s.days[SAT].cooked?.dish, r.id);
});

test("the import: every dish checked first, a mistake adds nothing, names already there are left alone", () => {
  const s = store([["Tacos", [ing("Tortillas")]]]);
  assert.throws(() => importDishes(s, { nope: 1 }, OWNER, ctx()), /list of dishes/);
  assert.throws(() => importDishes(s, { dishes: [{ name: "Good" }, { name: "Bad", methods: ["toaster"] }] }, OWNER, ctx()), /Nothing was added\. Dish 2 \(Bad\)/);
  assert.equal(s.dishes.length, 1, "nothing added");
  const r = importDishes(s, { dishes: [{ name: "tacos", note: "would overwrite" }, { name: "Chili", methods: ["slow cooker"], ingredients: [{ name: "Beans", store: "Corner Market", price: 2, staple: false }] }] }, OWNER, ctx());
  assert.deepEqual(r, { added: ["Chili"], skipped: ["tacos"] });
  assert.equal(s.dishes.find((d) => d.name === "Tacos")!.note, "", "the existing dish is untouched");
});

test("nothing is far off or made up: a night out of range is refused, and an unknown action too", () => {
  const s = store();
  assert.throws(() => run(s, { kind: "day.set", day: addDays(SAT, 60), dinner: { kind: "out" } }), /too far off/);
  assert.throws(() => run(s, { kind: "day.set", day: SAT, dinner: { kind: "dish", dish: "nope" } as never }), /isn't on the list/);
  assert.throws(() => run(s, { kind: "nonsense" } as never), /isn't something Kitchen does/);
  assert.equal(dayStart("2026-12-08", TZ) < at("2026-12-08"), true);
  draft(s, 0, SAT, TZ); // no week yet: nothing, no throw
});

// ── review round 1 (2026-11-28): each of these is the reviewer's repro, and fails on the code before the fix ──

test("names that are Object's own words (constructor, toString, __proto__) are ordinary items on the list", () => {
  const s = store([["Odd stew", [ing("Constructor"), ing("toString"), ing("__proto__"), ing("valueOf")]], ["Seasoned", [ing("constructor", "", null, true)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  run(s, { kind: "day.set", day: "2026-12-08", dinner: { kind: "dish", dish: idOf(s, "Odd stew") } });
  const items = listFor(s, 0, SAT);
  const names = items.map((i) => i.name).sort();
  assert.deepEqual(names, ["Constructor", "__proto__", "toString", "valueOf"].sort());
  assert.ok(items.every((i) => i.checked === null), "nothing starts checked");
  const key = items.find((i) => i.name === "Constructor")!.key;
  run(s, { kind: "list.check", week: "2026-12-08", key, done: true });
  assert.ok(listFor(s, 0, SAT).find((i) => i.key === key)!.checked, "it checks off");
  assert.ok(s.house.some((h) => h.name === "Constructor" && !h.gone), "and goes in the house");
  run(s, { kind: "list.check", week: "2026-12-08", key, done: false });
  assert.equal(listFor(s, 0, SAT).find((i) => i.key === key)!.checked, null, "and back");
  // a staple by that name runs low and is fine again
  run(s, { kind: "staple", key: "constructor", state: "out" });
  assert.equal(Object.getPrototypeOf(s.staples), Object.prototype, "the store's records keep their shape");
  run(s, { kind: "list.move", week: "2026-12-08", key, store: "Club Warehouse" });
  assert.equal(listFor(s, 0, SAT).find((i) => i.key === key)!.store, "Club Warehouse");
});

test("the budget settings: a day or an hour is a whole one in its range, on the rules themselves, not only the form", () => {
  const s = emptyStore();
  for (const [settings, why] of [[{ monthStart: 5.5 }, /day from 1 to 28/], [{ monthStart: "5.5" }, /day from 1 to 28/], [{ monthStart: 29 }, /day from 1 to 28/],
    [{ morningFrom: 8.5 }, /on the hour/], [{ morningTo: "11.5" }, /on the hour/], [{ remindHour: 18.5 }, /on the hour/], [{ remindHour: "6pm" }, /on the hour/]] as const) {
    assert.throws(() => run(s, { kind: "settings", settings }), why, JSON.stringify(settings));
  }
  assert.deepEqual(s.settings, emptyStore().settings, "nothing changed by a refused one");
  // one wrong number in a form changes nothing, the right ones included
  assert.throws(() => run(s, { kind: "settings", settings: { budget: 900, monthStart: 5.5 } }));
  assert.equal(s.settings.budget, null);
  run(s, { kind: "settings", settings: { budget: "900.50", monthStart: "12", remindHour: 19 } });
  assert.deepEqual([s.settings.budget, s.settings.monthStart, s.settings.remindHour], [900.5, 12, 19]);
  // a stored or sent store with a broken number isn't read at all (it would be saved over with the default), so no
  // budget month is ever cut in half and no setting is quietly lost
  for (const settings of [{ monthStart: 5.5 }, { morningFrom: 9, morningTo: 9 }, { remindHour: "x" }])
    assert.equal(storeFrom(JSON.parse(JSON.stringify({ ...s, settings: { ...s.settings, ...settings } }))), null, JSON.stringify(settings));
  assert.ok(storeFrom(JSON.parse(JSON.stringify(s))), "the settings as saved read back");
});

test("Cooked it is for the dinner the person saw: one changed since is refused and uses nothing up", () => {
  const s = store([["Tacos", [ing("Tortillas")]], ["Chili", [ing("Beans")]]]);
  const day = "2026-12-05";
  run(s, { kind: "day.set", day, dinner: { kind: "dish", dish: idOf(s, "Tacos") } });
  s.house.push(upgradeHouse({ id: "h-beans", name: "Beans", kind: "bought", added: { by: "owner", role: "owner", at: "2026-12-01T10:00:00Z" }, useBy: null, from: null, gone: null }));
  const saw = { kind: "dish" as const, dish: idOf(s, "Tacos") };
  // before her Cooked it gets here, someone changes the night to Chili
  run(s, { kind: "day.set", day, dinner: { kind: "dish", dish: idOf(s, "Chili") } }, SAM);
  assert.throws(() => run(s, { kind: "day.cooked", day, saw }), (e: any) => e.code === 409 && /dinner changed since you opened it/.test(e.message));
  assert.equal(s.days[day].cooked, null, "not marked");
  assert.equal(s.house[0].gone, null, "Chili's beans aren't used up");
  run(s, { kind: "day.cooked", day, saw: { kind: "dish", dish: idOf(s, "Chili") }, rev: 1 });
  assert.equal(s.days[day].cooked?.dish, idOf(s, "Chili"));
  // Quick dinner pressed for one night is refused on another
  const q = store([["Wings", [ing("Wings")], ["air-fryer"]]]);
  assert.throws(() => run(q, { kind: "quick.pick", dish: idOf(q, "Wings"), day: "2026-12-04" }), /earlier night's dinner/);
  run(q, { kind: "quick.pick", dish: idOf(q, "Wings"), day: SAT });
  assert.equal(dinnerOn(q, SAT), "Wings");
});

test("the dish cap holds on every path that makes a dish, Made something else's Save it as a dish too", () => {
  const s = emptyStore();
  for (let k = 0; k < 300; k++) s.dishes.push({ id: `d${k}`, name: `Dish ${k}`, cook: "", methods: [], ingredients: [], note: "", retired: null, rev: 1, added: { by: "owner", role: "owner", at: "" }, changed: null });
  assert.throws(() => run(s, { kind: "dish.add", dish: { name: "One more" } }), /already 300 dishes/);
  assert.throws(() => run(s, { kind: "day.cooked", day: SAT, other: "Pancakes", save: true }), (e: any) => e.code === 429 && /already 300 dishes/.test(e.message));
  assert.equal(s.dishes.length, 300);
  assert.equal(s.days[SAT]?.cooked ?? null, null, "and the night isn't marked either");
  run(s, { kind: "day.cooked", day: SAT, other: "Pancakes" });
  assert.equal(s.days[SAT].cooked?.words, "Pancakes", "without saving it as a dish it's fine");
});

test("a family copy's queued edits of one dish: built on what the owner's OS sent, never on a number the copy counted up itself", () => {
  const ctxOf = (once: string) => ({ ...ctx(), once });
  const s = store([["Tacos", [ing("Tortillas")]]]);
  const id = idOf(s, "Tacos");
  // the owner edits it (revision 2); her copy had queued two edits made on revision 1: the second on top of the first
  apply(s, { kind: "dish.edit", id, rev: 1, dish: { name: "Tacos", note: "owner's" } }, OWNER, ctx());
  assert.equal(s.dishes[0].rev, 2);
  assert.throws(() => apply(s, { kind: "dish.edit", id, rev: 1, dish: { name: "Kira tacos 1" } }, SAM, ctxOf("sam:aaaaaaaaaaa1")), /Someone changed Tacos/);
  assert.throws(() => apply(s, { kind: "dish.edit", id, rev: 1, after: "aaaaaaaaaaa1", dish: { name: "Kira tacos 2" } }, SAM, ctxOf("sam:aaaaaaaaaaa2")), /Someone changed Tacos/,
    "the second, built on the refused first, is refused too, although the owner's dish is at the revision the copy had counted to");
  assert.equal(s.dishes[0].note, "owner's");
  // with nobody else in between, her second edit goes through on top of her first
  apply(s, { kind: "dish.edit", id, rev: 2, dish: { name: "Tacos", note: "hers 1" } }, SAM, ctxOf("sam:bbbbbbbbbbb1"));
  apply(s, { kind: "dish.edit", id, rev: 2, after: "bbbbbbbbbbb1", dish: { name: "Tacos", note: "hers 2" } }, SAM, ctxOf("sam:bbbbbbbbbbb2"));
  assert.equal(s.dishes[0].note, "hers 2");
  // an `after` from anyone but a copy's change means nothing: the screen's edit is checked by its number
  assert.throws(() => apply(s, { kind: "dish.edit", id, rev: 1, after: "bbbbbbbbbbb2", dish: { name: "Tacos" } }, OWNER, ctx()), /Someone changed/);
});

test("a tick and the house entry it made stay linked when the shopping day moves", () => {
  const s = store([["Ham dinner", [ing("Ham")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  run(s, { kind: "day.set", day: "2026-12-09", dinner: { kind: "dish", dish: idOf(s, "Ham dinner") } });
  const key = itemKey("Ham");
  run(s, { kind: "list.check", week: "2026-12-08", key, done: true });
  assert.ok(s.house.some((h) => h.name === "Ham" && !h.gone));
  run(s, { kind: "shop.pick", week: "2026-12-08", day: "2026-12-07" });
  run(s, { kind: "list.check", week: "2026-12-07", key, done: false });
  assert.ok(!s.house.some((h) => h.name === "Ham" && !h.gone), "unticked after the day moved: the ham goes back out of the house");
});

test("a night keeps the dishes people took off it through every way it changes, so Fill never puts one back", () => {
  const s = store([["Alpha", [ing("A")]], ["Bravo", [ing("B")]], ["Charlie", [ing("C")]], ["Delta", [ing("D")]]]);
  const day = SAT;
  s.weeks.push({ id: `wk-${day}`, start: day, picked: null, why: "free", drafted: "x", checked: {}, moved: {}, own: [], trip: null, cleanout: { seen: [], done: null }, reminded: null });
  // tonight was Alpha; she changed it to Bravo, then pressed Quick dinner for Charlie
  run(s, { kind: "day.set", day, dinner: { kind: "dish", dish: idOf(s, "Alpha") } });
  run(s, { kind: "day.set", day, dinner: { kind: "dish", dish: idOf(s, "Bravo") } }, SAM);
  run(s, { kind: "quick.pick", dish: idOf(s, "Charlie") }, SAM);
  assert.deepEqual([...(s.days[day].cleared ?? [])].sort(), [idOf(s, "Alpha"), idOf(s, "Bravo")].sort(), "Quick dinner keeps what was taken off, and adds what it replaced");
  // Made something else, then Undo: still kept
  run(s, { kind: "day.cooked", day, other: "Pizza" });
  run(s, { kind: "day.uncook", day, saw: s.days[day].cooked!.id! });
  assert.deepEqual([...(s.days[day].cleared ?? [])].sort(), [idOf(s, "Alpha"), idOf(s, "Bravo")].sort());
  // Fill this week: Alpha and Bravo were taken off and Charlie is tonight, so only Delta goes in, on one empty night
  const r = run(s, { kind: "fill", week: day });
  assert.match(r.note!, /Filled 1 night/);
  const week = Array.from({ length: 7 }, (_, k) => dinnerOn(s, addDays(day, k)));
  assert.deepEqual(week.filter(Boolean), ["Charlie", "Delta"], "never Alpha or Bravo back");
});

test("the budget month: the screen shows the month today is in, and a trip's money is its own shopping day's", () => {
  // the 5th of December 2026 is a Saturday, so December's budget month starts Monday the 7th
  const s = store([["Tacos", [ing("Tortillas", "Corner Market", 40)]]]);
  s.settings.budget = 400;
  ensure(s, "2026-12-06", at("2026-12-06"), FREE, TZ);
  assert.equal(s.weeks[0].start, "2026-12-08");
  const b = budget(s, "2026-12-06", TZ);
  assert.deepEqual([b.from, b.to], ["2026-11-05", "2026-12-06"], "Sunday the 6th is still November's month");
  assert.deepEqual([budget(s, "2026-12-07", TZ).from, budget(s, "2026-12-07", TZ).to], ["2026-12-07", "2027-01-04"]);
  // a trip from the 1st nobody closed, closed by itself on the 9th: it's November's money (its shopping day), not December's
  const t = store([["Tacos", [ing("Tortillas", "Corner Market", 40)]]]);
  t.settings.budget = 400;
  ensure(t, "2026-11-28", at("2026-11-28"), FREE, TZ);
  assert.equal(t.weeks[0].start, "2026-12-01");
  t.days["2026-12-01"] = { dinner: { kind: "dish", dish: idOf(t, "Tacos") }, set: null, cooked: null };
  run(t, { kind: "list.check", week: "2026-12-01", key: itemKey("Tortillas"), done: true }, OWNER, "2026-12-01");
  ensure(t, "2026-12-09", at("2026-12-09"), FREE, TZ);
  assert.equal(t.weeks[0].trip?.auto, true);
  assert.equal(budget(t, "2026-12-09", TZ).spent, 0, "not December's");
  assert.equal(budget(t, "2026-12-06", TZ).spent, 40, "November's");
});

test("a ticked item keeps the price it had when it was ticked, whatever its dish says since", () => {
  const s = store([["Ham dinner", [ing("Ham", "Corner Market", 5)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  run(s, { kind: "day.set", day: "2026-12-09", dinner: { kind: "dish", dish: idOf(s, "Ham dinner") } });
  const then = listFor(s, 0, SAT).find((i) => i.name === "Ham")!.price;
  run(s, { kind: "list.check", week: "2026-12-08", key: itemKey("Ham"), done: true });
  const d = s.dishes[0];
  run(s, { kind: "dish.edit", id: d.id, rev: d.rev, dish: { name: d.name, ingredients: [{ ...d.ingredients[0], price: 9 }] } });
  assert.equal(listFor(s, 0, SAT).find((i) => i.name === "Ham")!.price, then, "the price it was ticked at");
  run(s, { kind: "trip.done", week: "2026-12-08" }, OWNER, "2026-12-07");
  assert.equal(s.weeks[0].trip!.rough, then);
});

test("after a long gap the fresh week's shopping day is picked by the same rule: never a Sunday", () => {
  const s = store([["Tacos", [ing("Tortillas")]]]);
  ensure(s, "2026-10-03", at("2026-10-03"), FREE, TZ);
  // nobody opens Kitchen for two months; the next look is Sunday, December 6
  ensure(s, "2026-12-06", at("2026-12-06"), FREE, TZ);
  const fresh = s.weeks.find((w) => w.start >= "2026-12-06")!;
  assert.notEqual(new Date(`${fresh.start}T12:00:00Z`).getUTCDay(), 0, `not a Sunday (${fresh.start})`);
  assert.equal(fresh.start, "2026-12-08", "Tuesday, as for any week");
  assert.ok(s.weeks.every((w) => new Date(`${w.start}T12:00:00Z`).getUTCDay() !== 0));
});

test("the shopping morning is that day's own hours, on a day the clocks change too", () => {
  // Cairo puts its clocks forward at midnight on the last Friday of April: Friday, April 30 2027 has no 12 AM
  const cairo = "Africa/Cairo", st = { morningFrom: 8, morningTo: 12 };
  const [y, m, d] = [2027, 4, 30];
  const eight = +zoned(y, m, d, 8, 0, cairo), half = +zoned(y, m, d, 8, 30, cairo);
  const busy = { busy: [{ id: "x", cal: "family" as const, title: "Busy", start: eight, end: half, allDay: false }] };
  // the week of Thu Apr 29 to Wed May 5; Tuesday the 4th and the others busy at 9, Friday at 8 only
  const nine = (day: string) => { const [yy, mm, dd] = day.split("-").map(Number); return { id: day, cal: "family" as const, title: "Busy", start: +zoned(yy, mm, dd, 9, 0, cairo), end: +zoned(yy, mm, dd, 10, 0, cairo), allDay: false }; };
  const cal = { busy: [...busy.busy, ...["2027-04-29", "2027-05-01", "2027-05-03", "2027-05-04", "2027-05-05"].map(nine)] };
  assert.deepEqual(suggestShop("2027-04-29", "2027-05-05", "2027-04-29", cal, cairo, st), { day: "2027-05-04", why: "busy" }, "Friday's 8 AM is busy too, so no morning is free (Tuesday anyway)");
});

// ── WIC: on the list, out of the budget ──
const wicIng = (name: string, store = "Corner Market", price: number | null = 3): Ingredient => ({ ...ing(name, store, price), wic: true });

test("WIC: an item merged from several dishes is WIC only when every dish's is marked", () => {
  const s = store([["Omelette", [wicIng("Eggs", "Corner Market", 3), wicIng("Milk", "Corner Market", 4)]], ["Pancakes", [wicIng("Eggs", "Corner Market", 2), ing("Milk", "Corner Market", 4)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  run(s, { kind: "day.set", day: "2026-12-08", dinner: { kind: "dish", dish: idOf(s, "Omelette") } });
  run(s, { kind: "day.set", day: "2026-12-09", dinner: { kind: "dish", dish: idOf(s, "Pancakes") } });
  const list = listFor(s, 0, SAT), eggs = list.find((i) => i.name === "Eggs")!, milk = list.find((i) => i.name === "Milk")!;
  assert.deepEqual([eggs.wic, eggs.price, eggs.dishes.length], [true, 5, 2], "both marked: WIC");
  assert.deepEqual([milk.wic, milk.price], [false, 8], "one of the two marked: not WIC, the whole price counts");
  assert.equal(view(s, SAT, TZ).shop!.total, 8, "only what isn't WIC is in the total");
  assert.equal(view(s, SAT, TZ).shop!.wic, 1);
  // a mark on the dish goes with it to every list (the import and the editor read it the same way)
  const imported = emptyStore();
  importDishes(imported, { dishes: [{ name: "Cereal", ingredients: [{ name: "Cereal", price: 4, wic: true }, { name: "Bananas", price: 2, wic: "yes" }] }] }, OWNER, ctx());
  assert.deepEqual(imported.dishes[0].ingredients.map((x) => x.wic === true), [true, false], "only true is a WIC mark");
});

test("WIC: left out of the list's total, the closed trip's rough total and the budget; a ticked item keeps its mark; a list mark is this trip's only", () => {
  const s = store([["Cereal night", [wicIng("Cereal", "Corner Market", 4), ing("Bread", "Corner Market", 3)]]]);
  s.settings = { ...s.settings, budget: 600 };
  ensure(s, "2026-12-07", at("2026-12-07"), FREE, TZ); // the first week: Tue Dec 8
  const wk = "2026-12-08";
  // (the first draft already put it on the 8th; next week's night set by hand)
  run(s, { kind: "day.set", day: "2026-12-16", dinner: { kind: "dish", dish: idOf(s, "Cereal night") } }, OWNER, "2026-12-07");
  // an item added by hand, marked as it's added; a dish's item marked Not WIC, and another Paid with WIC, for this trip
  run(s, { kind: "list.add", week: wk, name: "Milk", price: 5, wic: true }, SAM, "2026-12-07");
  const r = run(s, { kind: "list.wic", week: wk, key: itemKey("Bread"), wic: true }, SAM, "2026-12-07");
  assert.match(r.note!, /^Bread: paid with WIC/);
  let v = view(s, "2026-12-07", TZ).shop!;
  assert.deepEqual([v.total, v.wic], [0, 3], "Cereal (the dish's mark), Bread (this trip's) and Milk (added as WIC)");
  run(s, { kind: "list.wic", week: wk, key: itemKey("Cereal"), wic: false }, SAM, "2026-12-07");
  v = view(s, "2026-12-07", TZ).shop!;
  assert.deepEqual([v.total, v.wic], [4, 2], "Not WIC for this trip goes over the dish's mark");
  assert.equal(s.dishes[0].ingredients[0].wic, true, "the dish itself is left as it is");
  // ticked: kept as it was, and it can't be changed until it's unticked
  run(s, { kind: "list.check", week: wk, key: itemKey("Bread"), done: true }, SAM, "2026-12-08");
  run(s, { kind: "list.check", week: wk, key: itemKey("Cereal"), done: true }, SAM, "2026-12-08");
  const milk = listFor(s, 0, "2026-12-08").find((i) => i.name === "Milk")!;
  run(s, { kind: "list.check", week: wk, key: milk.key, done: true }, SAM, "2026-12-08");
  assert.throws(() => run(s, { kind: "list.wic", week: wk, key: itemKey("Bread"), wic: false }, SAM, "2026-12-08"), /Uncheck it first/);
  const d = s.dishes[0];
  run(s, { kind: "dish.edit", id: d.id, rev: d.rev, dish: { name: d.name, ingredients: d.ingredients.map((x) => ({ ...x, wic: !x.wic })) } }, OWNER, "2026-12-08");
  assert.deepEqual(listFor(s, 0, "2026-12-08").filter((i) => i.wic).map((i) => i.name).sort(), ["Bread", "Milk"], "what it was when ticked, whatever the dish says since");
  // the trip closed with no total typed: its rough total leaves WIC out, and so the budget's spent and share
  run(s, { kind: "trip.done", week: wk }, SAM, "2026-12-08");
  const t = s.weeks[0].trip!;
  assert.equal(t.rough, 4, "Cereal only (Bread and Milk were WIC)");
  assert.deepEqual(t.items.filter((x) => x.wic).map((x) => x.name).sort(), ["Bread", "Milk"]);
  const b = budget(s, "2026-12-08", TZ);
  assert.deepEqual([b.spent, b.left], [4, 596]);
  // the next week's list: this trip's marks stay with this trip; the dish's own mark (now on Bread) carries
  for (const h of s.house.filter((x) => !x.gone)) run(s, { kind: "house.gone", id: h.id, how: "used", rev: h.rev }, SAM, "2026-12-08");
  const next = listFor(s, 1, "2026-12-08");
  assert.deepEqual(next.filter((i) => i.from === "dishes").map((i) => [i.name, i.wic]).sort(), [["Bread", true], ["Cereal", false]]);
  assert.throws(() => run(s, { kind: "list.wic", week: wk, key: itemKey("Cereal"), wic: true }, SAM, "2026-12-08"), /trip is done/);
});

test("WIC: a total typed at Trip done is used as it is", () => {
  const s = store([["Cereal night", [wicIng("Cereal", "Corner Market", 40), ing("Bread", "Corner Market", 3)]]]);
  s.settings = { ...s.settings, budget: 600 };
  ensure(s, "2026-12-07", at("2026-12-07"), FREE, TZ);
  run(s, { kind: "day.set", day: "2026-12-09", dinner: { kind: "dish", dish: idOf(s, "Cereal night") } }, OWNER, "2026-12-07");
  run(s, { kind: "list.check", week: "2026-12-08", key: itemKey("Cereal"), done: true }, OWNER, "2026-12-08");
  run(s, { kind: "trip.done", week: "2026-12-08", paid: 12.5 }, OWNER, "2026-12-08");
  assert.equal(budget(s, "2026-12-08", TZ).spent, 12.5, "what they paid, nothing taken off or added for WIC");
});

test("WIC: the tight week's cheaper-dishes boost counts a WIC ingredient as costing nothing", () => {
  const four = (alphaWic: boolean) => {
    const s = store([["Alpha", [alphaWic ? wicIng("Alpha meat", "Corner Market", 10) : ing("Alpha meat", "Corner Market", 10)]], ["Bravo", [ing("Bravo meat", "Corner Market", 9)]], ["Charlie", [ing("Charlie meat", "Corner Market", 3)]], ["Delta", [ing("Delta meat", "Corner Market", 2)]]]);
    s.settings = { ...s.settings, budget: 100, tight: 60 };
    ensure(s, "2026-12-06", at("2026-12-06"), FREE, TZ);
    return ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"].map((d) => dinnerOn(s, d));
  };
  assert.deepEqual(four(false), ["Charlie", "Delta", "Alpha", "Bravo"], "the cheaper half first");
  assert.deepEqual(four(true), ["Alpha", "Delta", "Bravo", "Charlie"], "Alpha's meat is WIC: it costs nothing, so it's among the cheaper half");
});

test("a stored kitchen that parses but isn't right is refused whole, never read as an emptier kitchen and saved over", () => {
  const s = store([["Tacos", [ing("Tortillas"), ing("Salt", "Corner Market", 1, true)]], ["Soup", [ing("Broth")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  run(s, { kind: "leftover", what: "Rice" });
  run(s, { kind: "list.check", week: s.weeks[0].start, key: "tortilla", done: true }, OWNER, "2026-12-07");
  run(s, { kind: "staple", key: "Salt", state: "out" }, OWNER, SAT);
  assert.deepEqual(storeFrom(JSON.parse(JSON.stringify(s))), s, "a sound one reads back exactly as it was");
  // the reviewers' repro: two collections that aren't lists read as an empty kitchen
  assert.equal(storeFrom(JSON.parse('{"v":1,"dishes":{"unreadable":[1,2]},"house":{"unreadable":[1]}}')), null);
  const broken = (f: (x: any) => void) => { const x = JSON.parse(JSON.stringify(s)); f(x); return x; };
  const cases: [string, (x: any) => void][] = [
    ["no dishes", (x) => delete x.dishes], ["no weeks", (x) => delete x.weeks], ["the nights a list", (x) => { x.days = []; }], ["no house", (x) => delete x.house],
    ["the staples a list", (x) => { x.staples = []; }], ["no settings", (x) => delete x.settings], ["copied a list", (x) => { x.copied = []; }],
    ["a dish with no version number", (x) => delete x.dishes[0].rev], ["a dish's ingredients not a list", (x) => { x.dishes[0].ingredients = {}; }],
    ["an ingredient's price in words", (x) => { x.dishes[0].ingredients[0].price = "three"; }], ["a way of cooking nobody knows", (x) => { x.dishes[0].methods = ["microwave"]; }],
    ["a night's dinner of a kind nobody knows", (x) => { x.days[x.weeks[0].start].dinner = { kind: "pizza" }; }], ["a night under a name that isn't a day", (x) => { x.days.someday = x.days[x.weeks[0].start]; }],
    ["a week with no ticks", (x) => delete x.weeks[0].checked], ["a week whose items are a record", (x) => { x.weeks[0].own = {}; }], ["a week with no shopping day", (x) => delete x.weeks[0].start],
    ["a tick with no price", (x) => { delete Object.values(x.weeks[0].checked as Record<string, any>)[0].price; }],
    ["a house item that's neither bought nor leftovers", (x) => { x.house[0].kind = "frozen"; }], ["a house item with no id", (x) => delete x.house[0].id],
    ["a staple in no known state", (x) => { x.staples.salt.state = "gone"; }], ["no reminder hour", (x) => delete x.settings.remindHour],
  ];
  for (const [what, f] of cases) assert.equal(storeFrom(broken(f)), null, what);
});

test("a trip is named by a name that never moves to another week: an old Trip done after two shopping days moved never closes the other trip", () => {
  const s = store([["Tacos", [ing("Tortillas")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ); // weeks from Tue Dec 8 and Tue Dec 15
  ensure(s, "2026-12-14", at("2026-12-14"), FREE, TZ);
  const [early, late] = s.weeks;
  assert.equal(early.trip, null, "the earlier trip is still open");
  // the evening before the 15th, the list shows the 15th's trip: Trip done is opened for it
  const v = view(s, "2026-12-14", TZ), named = v.shop!.week;
  assert.equal(v.shop!.day, "2026-12-15");
  // then the 15th's trip moves to the 16th, and the earlier open trip moves onto the 15th
  run(s, { kind: "shop.pick", week: "2026-12-15", day: "2026-12-16" }, SAM, "2026-12-14");
  run(s, { kind: "shop.pick", week: "2026-12-08", day: "2026-12-15" }, SAM, "2026-12-14");
  assert.deepEqual([early.start, late.start], ["2026-12-15", "2026-12-16"]);
  // the old Trip done, with what was paid: it's still for the trip it was opened for (not yet due), never the earlier one
  assert.throws(() => apply(s, { kind: "trip.done", week: named, paid: "48.20" }, SAM, ctx("2026-12-14")), /hasn't come yet/);
  assert.deepEqual([early.trip, late.trip], [null, null], "neither trip closed, and no money counted");
  // each week keeps its own name, and two weeks never share one
  assert.equal(new Set(s.weeks.map((w) => w.id)).size, s.weeks.length);
  assert.notEqual(early.id, "wk-2026-12-15");
});

test("a tick keeps the price and WIC mark the person saw, whatever the list says by the time it's run", () => {
  const s = store([["Cereal", [{ ...ing("Milk", "Corner Market", 6), wic: true }]]]);
  ensure(s, SAT, at(SAT), FREE, TZ); // (the first draft puts it on Tuesday the 8th)
  const seen = listFor(s, 0, SAT).find((i) => i.name === "Milk")!;
  assert.deepEqual([seen.price, seen.wic], [6, true]);
  // the dish changes before the tick is run (a family copy's tick, pulled later)
  const d = s.dishes[0];
  run(s, { kind: "dish.edit", id: d.id, rev: d.rev, dish: { name: d.name, ingredients: [{ ...d.ingredients[0], price: 12, wic: false }] } });
  run(s, { kind: "list.check", week: "2026-12-08", key: seen.key, done: true, price: seen.price, wic: seen.wic }, SAM);
  const now = listFor(s, 0, SAT).find((i) => i.name === "Milk")!;
  assert.deepEqual([now.price, now.wic, s.weeks[0].checked.milk.price, s.weeks[0].checked.milk.wic], [6, true, 6, true]);
  run(s, { kind: "list.check", week: "2026-12-08", key: "milk", done: false }, SAM);
  assert.throws(() => run(s, { kind: "list.check", week: "2026-12-08", key: "milk", done: true, price: "six" as any }), /dollar amount/);
});

test("Trip done totals exactly the list the person was shown: closed late, it doesn't bring back the nights gone by", () => {
  const s = store([["Pancakes", [ing("Milk", "Corner Market", 4)]], ["Oatmeal", [{ ...ing("Milk", "Corner Market", 4), wic: true }]]]);
  ensure(s, SAT, at(SAT), FREE, TZ); // the week of Tue Dec 8
  for (let d = 8; d <= 14; d++) run(s, { kind: "day.set", day: `2026-12-${String(d).padStart(2, "0")}`, dinner: null });
  run(s, { kind: "day.set", day: "2026-12-08", dinner: { kind: "dish", dish: idOf(s, "Pancakes") } }); // unmarked milk, Dec 8
  run(s, { kind: "day.set", day: "2026-12-10", dinner: { kind: "dish", dish: idOf(s, "Oatmeal") } }); // WIC milk, Dec 10
  // on the 10th the list shows the WIC milk only, and $0
  const shown = view(s, "2026-12-10", TZ).shop!;
  assert.deepEqual([shown.items.map((i) => [i.name, i.wic]), shown.total], [[["Milk", true]], 0]);
  run(s, { kind: "trip.done", week: shown.week, list: shown.token, saw: shown.rough }, OWNER, "2026-12-10");
  const t = s.weeks[0].trip!;
  assert.equal(t.rough, 0, "nothing counted for what WIC pays for");
  assert.equal(shown.rough, 0, "what the screen said Trip done would count");
  assert.deepEqual(t.items.map((i) => [i.name, i.price, i.wic]), [["Milk", 4, true]], "the list as it was shown, not rebuilt from the shopping day");
});

test("Trip done is for the list the person saw: a list that changed since is refused, and nothing is closed", () => {
  const s = store([["Tacos", [ing("Tortillas", "Corner Market", 3), ing("Ground turkey", "Club Warehouse", 6)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const shown = view(s, "2026-12-07", TZ).shop!;
  assert.equal(shown.rough, 9, "nothing ticked: the whole list");
  // someone ticks the tortillas meanwhile: the trip would now count $3
  run(s, { kind: "list.check", week: shown.week, key: itemKey("Tortillas"), done: true }, SAM, "2026-12-07");
  assert.throws(() => run(s, { kind: "trip.done", week: shown.week, list: shown.token }, OWNER, "2026-12-07"), /list changed since you opened it/);
  assert.equal(s.weeks[0].trip, null);
  run(s, { kind: "trip.done", week: shown.week, list: view(s, "2026-12-07", TZ).shop!.token }, OWNER, "2026-12-07");
  assert.equal(s.weeks[0].trip!.rough, 3);
});
