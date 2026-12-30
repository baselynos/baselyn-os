// Family → Kitchen, round two's fix pass (the house list's first review: docs/FAMILY-KITCHEN.md), the rules alone, with
// no server. Each test here was seen failing on the code before its fix. All data here is made up.
// - Out of date: every press that depends on what the person saw carries it (a house thing's version, the dish's
//   version on Cooked it, the row's thing on a running-low tick, the list's own token on Trip done) and is refused when
//   it changed; a missing version is refused, never waved through.
// - Undo: a use-up mark has an id of its own, and Undo checks it; Undo Cooked it is refused whole when something it
//   used changed since.
// - Barcodes: the scanner's format (UPC-E expanded), a scan never joining an old or elsewhere lot, a full waiting list
//   said plainly, a copy's scan carrying what it did there.
// - Have it: packages counted, a same-name match only, "Might have it" for the rest, WIC from the ingredient and trip.
// - Put the trip away by each row's own key; dates and files checked before anything is written; text cleaned.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addDays } from "../src/lib/family.ts";
import {
  apply, tickOf, codeOf, emptyStore, ensure, KitchenError, listFor, MAX, roughTotal, storeFrom, view,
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
const MILK = "0012345678905", PASTA = "0036000291452";

// ── 1. out of date ─────────────────────────────────────
test("a house change with no version is refused, never waved through (move, level, thrown out, one more)", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Chicken thighs", place: "freezer" });
  run(s, { kind: "house.add", name: "Ketchup", how: "level" });
  const c = item(s, "Chicken thighs"), k = item(s, "Ketchup");
  assert.throws(() => run(s, { kind: "house.move", id: c.id, place: "fridge" } as Action), changed);
  assert.throws(() => run(s, { kind: "house.level", id: k.id, level: "low" } as Action), changed);
  assert.throws(() => run(s, { kind: "house.gone", id: c.id, how: "tossed" } as Action), changed);
  assert.throws(() => run(s, { kind: "house.more", id: c.id } as Action), changed);
  assert.equal(item(s, "Chicken thighs").place, "freezer");
  run(s, { kind: "house.more", id: c.id, rev: c.rev });
  assert.equal(item(s, "Chicken thighs").count, 2);
});

test("a clean-out answer carries the thing's version: an old Empty after someone set it Full, or an old Toss after it was changed, is refused", () => {
  const s = store([["Tacos", [ing("Tortillas")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0];
  run(s, { kind: "house.add", name: "Milk", how: "level", level: "half" });
  run(s, { kind: "house.add", name: "Eggs", count: 1, useBy: "2026-12-07" });
  const milk = item(s, "Milk"), eggs = item(s, "Eggs"), sawMilk = milk.rev, sawEggs = eggs.rev;
  run(s, { kind: "house.level", id: milk.id, level: "full", rev: milk.rev }, SAM);
  assert.throws(() => run(s, { kind: "cleanout", week: w.id, id: milk.id, answer: "level", level: "empty", rev: sawMilk }), changed);
  assert.throws(() => run(s, { kind: "cleanout", week: w.id, id: milk.id, answer: "level", level: "empty" } as Action), changed, "no version: refused");
  assert.equal(item(s, "Milk").level, "full");
  run(s, { kind: "house.change", id: eggs.id, rev: eggs.rev, count: 12, useBy: "2026-12-20" }, SAM);
  assert.throws(() => run(s, { kind: "cleanout", week: w.id, id: eggs.id, answer: "tossed", rev: sawEggs }), changed);
  assert.equal(item(s, "Eggs").count, 12, "the dozen is still there");
  const now = item(s, "Milk");
  run(s, { kind: "cleanout", week: w.id, id: now.id, answer: "level", level: "half", rev: now.rev });
  assert.equal(item(s, "Milk").level, "half");
});

test("a family copy's house edit that follows her own change names that change: one built on a refused change is refused too", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Milk", how: "level", level: "full" });
  const m = item(s, "Milk");
  // on the owner's OS meanwhile: renamed to Soy milk (version 2)
  run(s, { kind: "house.change", id: m.id, rev: 1, name: "Soy milk" });
  const kira = (a: Action, once: string) => apply(s, a, { name: "kira", role: "family" }, ctx(SAT, 10, `kira:${once}`));
  // her level change at version 1 is refused; her rename that followed it names it and is refused too
  assert.throws(() => kira({ kind: "house.level", id: m.id, level: "half", rev: 1 }, "aaaaaaaaaaa1"), changed);
  assert.throws(() => kira({ kind: "house.change", id: m.id, after: "aaaaaaaaaaa1", name: "Oat milk" } as Action, "aaaaaaaaaaa2"), changed);
  assert.equal(item(s, "Soy milk").name, "Soy milk", "Bruce's edit stands");
  // one that names her change still standing goes through
  kira({ kind: "house.level", id: m.id, level: "half", rev: 2 }, "aaaaaaaaaaa3");
  kira({ kind: "house.change", id: m.id, after: "aaaaaaaaaaa3", name: "Oat milk" } as Action, "aaaaaaaaaaa4");
  assert.equal(item(s, "Oat milk").level, "half");
});

test("Cooked it carries the dish's version: a recipe changed since uses nothing up", () => {
  const s = store([["Tacos", [ing("Chicken")]]]);
  run(s, { kind: "house.add", name: "Chicken" });
  run(s, { kind: "house.add", name: "Beef" });
  run(s, { kind: "day.set", day: SAT, dinner: dish(s, "Tacos") });
  const d = s.dishes[0];
  run(s, { kind: "dish.edit", id: d.id, rev: d.rev, dish: { name: "Tacos", ingredients: [ing("Beef")] } }, SAM);
  assert.throws(() => run(s, { kind: "day.cooked", day: SAT, saw: dish(s, "Tacos"), rev: 1 }), changed);
  assert.throws(() => run(s, { kind: "day.cooked", day: SAT, saw: dish(s, "Tacos") } as Action), changed, "no version: refused");
  assert.ok(item(s, "Beef") && item(s, "Chicken"), "nothing used up");
  run(s, { kind: "day.cooked", day: SAT, saw: dish(s, "Tacos"), rev: 2 });
  assert.ok(!item(s, "Beef"), "the beef it uses now");
});

test("a running-low tick names the thing on the row and its version: a replacement container is never used up by an old tick", () => {
  const s = store([["Toast", [ing("Bread")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].id;
  run(s, { kind: "house.add", name: "Milk", how: "level", level: "low" });
  const old = item(s, "Milk");
  const row = listFor(s, 0, SAT).find((x) => x.name === "Milk")!;
  assert.equal(row.rev, old.rev, "the row says which version it shows");
  // the other person used that one up and put a new, low one in
  run(s, { kind: "house.gone", id: old.id, how: "used", rev: old.rev }, SAM);
  run(s, { kind: "house.add", name: "Milk", how: "level", level: "low" }, SAM);
  const now = item(s, "Milk");
  assert.throws(() => run(s, { kind: "list.check", week: wk, key: row.key, done: true, item: old.id, rev: old.rev }), changed);
  assert.throws(() => run(s, { kind: "list.check", week: wk, key: row.key, done: true }), changed, "a tick with no thing named: refused");
  assert.equal(item(s, "Milk").id, now.id, "the replacement is untouched");
  run(s, { kind: "list.check", week: wk, key: row.key, done: true, item: now.id, rev: now.rev });
  assert.equal(item(s, "Milk").level, "full");
});

test("Trip done carries the list's own token: a different basket with the same total is refused", () => {
  const s = store([["Pancakes", [{ ...ing("Milk", 5), wic: true }, ing("Chicken", 10)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0], day = w.start;
  const token = view(s, day, TZ).shop!.token;
  assert.equal(typeof token, "string");
  // the other person: Milk's WIC mark off, Chicken already in the house, $5 Eggs added: still $10
  run(s, { kind: "list.wic", week: w.id, key: "milk", wic: false }, SAM, day);
  run(s, { kind: "house.add", name: "Chicken" }, SAM, day);
  run(s, { kind: "list.add", week: w.id, name: "Eggs", price: 5 }, SAM, day);
  assert.equal(view(s, day, TZ).shop!.total, 10);
  assert.throws(() => run(s, { kind: "trip.done", week: w.id, list: token }, OWNER, day), changed);
  assert.throws(() => run(s, { kind: "trip.done", week: w.id } as Action, OWNER, day), changed, "no token: refused");
  assert.equal(s.weeks[0].trip, null);
  run(s, { kind: "trip.done", week: w.id, list: view(s, day, TZ).shop!.token }, OWNER, day);
  assert.ok(s.weeks[0].trip);
});

test("unticking a purchase is refused when what it put in the house has changed since; untouched, it's taken back", () => {
  const s = store([["Cereal", [ing("Milk")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].id;
  run(s, { kind: "list.check", week: wk, key: "milk", done: true });
  const m = item(s, "Milk");
  run(s, { kind: "house.change", id: m.id, rev: m.rev, count: 2, useBy: "2026-12-11" }, SAM);
  assert.throws(() => run(s, { kind: "list.check", week: wk, key: "milk", done: false, tick: tickOf(s.weeks.find((w) => w.id === wk)!.checked["milk"]) }), changed);
  assert.equal(item(s, "Milk").count, 2, "her count and date stay");
  const t = store([["Cereal", [ing("Milk")]]]);
  ensure(t, SAT, at(SAT), FREE, TZ);
  run(t, { kind: "list.check", week: t.weeks[0].id, key: "milk", done: true });
  run(t, { kind: "list.check", week: t.weeks[0].id, key: "milk", done: false, tick: tickOf(t.weeks[0].checked.milk) });
  assert.equal(t.house.filter((h) => !h.gone).length, 0);
});

// ── 2. undo ────────────────────────────────────────────
test("Undo of a use-up checks the mark's own id, never its time", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Eggs", count: 1 });
  const e = item(s, "Eggs");
  run(s, { kind: "house.gone", id: e.id, how: "used", rev: e.rev });
  const v = view(s, SAT, TZ), mark = v.lastUsed!.gone!.id!;
  assert.equal(typeof mark, "string");
  // the same mark, stamped again a second later (a copy rebuilding its pending changes): the id still matches
  s.house.find((h) => h.id === e.id)!.gone!.at = new Date(at(SAT) + 1000).toISOString();
  run(s, { kind: "house.back", id: e.id, mark });
  assert.ok(item(s, "Eggs"));
  const e2 = item(s, "Eggs");
  run(s, { kind: "house.gone", id: e2.id, how: "used", rev: e2.rev });
  assert.throws(() => run(s, { kind: "house.back", id: e2.id, mark }), changed, "an older mark: marked again since");
  assert.throws(() => run(s, { kind: "house.back", id: e2.id } as Action), changed, "no mark: refused");
  // a mark made on a copy is the change's own (seeded) id on both sides
  const t = emptyStore();
  run(t, { kind: "house.add", name: "Eggs" });
  const te = item(t, "Eggs");
  apply(t, { kind: "house.gone", id: te.id, how: "used", rev: te.rev }, SAM, { ...ctx(SAT, 10, "sam:bbbbbbbbbbb1"), newId: () => "seeded0001" });
  assert.equal(t.house.find((h) => h.id === te.id)!.gone!.id, "seeded0001");
  // Thrown out has an Undo too (same as Used up)
  const u = emptyStore();
  run(u, { kind: "house.add", name: "Lettuce" });
  const l = item(u, "Lettuce");
  run(u, { kind: "house.gone", id: l.id, how: "tossed", rev: l.rev });
  const lu = view(u, SAT, TZ).lastUsed!;
  assert.equal(lu.name, "Lettuce");
  run(u, { kind: "house.back", id: l.id, mark: lu.gone!.id! });
  assert.ok(item(u, "Lettuce"));
});

test("Undo Cooked it is refused whole when something it used changed since; the cooked mark stays", () => {
  // two boxes, two nights cooked from them; undo the first before the second: refused, nothing lost
  const s = store([["Spaghetti night", [ing("Spaghetti")]], ["Pasta bake", [ing("Spaghetti")]]]);
  run(s, { kind: "house.add", name: "Spaghetti", count: 2, place: "pantry" });
  run(s, { kind: "day.set", day: "2026-12-04", dinner: dish(s, "Spaghetti night") }, OWNER, "2026-12-04");
  run(s, { kind: "day.cooked", day: "2026-12-04", saw: dish(s, "Spaghetti night"), rev: 1 }, OWNER, "2026-12-04");
  run(s, { kind: "day.set", day: SAT, dinner: dish(s, "Pasta bake") });
  run(s, { kind: "day.cooked", day: SAT, saw: dish(s, "Pasta bake"), rev: 1 });
  assert.equal(s.house.filter((h) => !h.gone).length, 0);
  const mark = s.days["2026-12-04"].cooked!.id!;
  assert.throws(() => run(s, { kind: "day.uncook", day: "2026-12-04", saw: mark }), changed);
  assert.ok(s.days["2026-12-04"].cooked, "the cooked mark stays");
  // the later night undoes as it was; the box it brings back isn't as the first night left it, so that one stays
  // marked (the smallest safe rule: nothing is lost or made up)
  run(s, { kind: "day.uncook", day: SAT, saw: s.days[SAT].cooked!.id! });
  assert.equal(item(s, "Spaghetti").count, 1);
  assert.throws(() => run(s, { kind: "day.uncook", day: "2026-12-04", saw: mark }), changed);
  // the last box used, put back by the house's Undo, then used up by someone else: Undo Cooked it can't bring it back
  const t = store([["Spaghetti night", [ing("Spaghetti")]]]);
  run(t, { kind: "house.add", name: "Spaghetti", place: "pantry" });
  run(t, { kind: "day.set", day: SAT, dinner: dish(t, "Spaghetti night") });
  run(t, { kind: "day.cooked", day: SAT, saw: dish(t, "Spaghetti night"), rev: 1 });
  const box = t.house[0];
  run(t, { kind: "house.back", id: box.id, mark: box.gone!.id! });
  run(t, { kind: "house.gone", id: box.id, how: "used", rev: t.house[0].rev }, SAM);
  assert.throws(() => run(t, { kind: "day.uncook", day: SAT, saw: t.days[SAT].cooked!.id! }), changed);
  assert.equal(t.house[0].gone?.by, "sam", "her use-up stands");
});

// ── 3. barcodes ────────────────────────────────────────
test("the scanner's format: UPC-E is expanded first; UPC-A and EAN-13 with a leading 0 are one; an 8-digit code is EAN-8 when its check digit is right", () => {
  assert.equal(codeOf("04252614", "upce"), codeOf("042100005264"));
  assert.equal(codeOf("01234565", "upce"), codeOf("012345000065"), "UPC-E is the UPC-A it stands for");
  assert.equal(codeOf("01234565"), "01234565", "no format: a right EAN-8 check digit is EAN-8");
  assert.equal(codeOf("04252614"), codeOf("042100005264"), "no format, not an EAN-8: read as UPC-E");
  assert.equal(codeOf("036000291452", "upca"), codeOf("0036000291452", "ean13"));
  assert.equal(codeOf("96385074", "ean8"), "96385074");
  assert.throws(() => codeOf("036000291452", "ean8"), /length/);
  assert.throws(() => codeOf("04252615", "upce"), /add up/);
  assert.throws(() => codeOf("0036000291452", "qr" as never), /barcode/);
});

test("a scan never joins a lot past its date, or one kept somewhere else than the page it was scanned into", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Milk", code: MILK, useBy: "2026-12-07" }, OWNER, "2026-12-01");
  run(s, { kind: "scan", code: MILK }, OWNER, "2026-12-08");
  const lots = s.house.filter((h) => !h.gone && h.code === MILK);
  assert.deepEqual(lots.map((h) => h.count), [1, 1], "a new entry, the old one keeps its date");
  assert.equal(lots[0].useBy, "2026-12-07");
  run(s, { kind: "house.add", name: "Spaghetti", code: PASTA, place: "pantry" });
  run(s, { kind: "scan", code: PASTA, place: "freezer" });
  assert.deepEqual(s.house.filter((h) => !h.gone && h.code === PASTA).map((h) => [h.place, h.count]).sort(), [["freezer", 1], ["pantry", 1]]);
});

test("a full waiting list refuses a new unknown code in plain words; nothing is dropped", () => {
  const s = emptyStore();
  // (made-up codes with a right check digit: try each last digit)
  const right = (stem: string) => { for (let d = 0; d < 10; d++) { try { return codeOf(stem + d); } catch { /* next */ } } throw new Error("none"); };
  const list = Array.from({ length: MAX.unnamed + 1 }, (_, i) => right(`2000000${String(i).padStart(5, "0")}`));
  for (const c of list.slice(0, MAX.unnamed)) run(s, { kind: "scan", code: c, park: true });
  assert.equal(s.unnamed.length, MAX.unnamed);
  assert.throws(() => run(s, { kind: "scan", code: list[MAX.unnamed], park: true }), (e: any) => e.code === 429 && /Name one/.test(e.message));
  assert.equal(s.unnamed[0].code, list[0], "the oldest is still there");
  run(s, { kind: "scan", code: list[0], park: true });
  assert.equal(s.unnamed.length, MAX.unnamed, "a code already waiting is fine");
});

test("a scan from a copy carries what it did there; Bruce's OS refuses it when that's no longer true (round four: a parked one is a thing of its own, and a name with no identity is refused)", () => {
  const s = emptyStore();
  const kira = (a: Action, once: string, older = false) => apply(s, a, { name: "kira", role: "family" }, { ...ctx(SAT, 10, `kira:${once}`), ...(older ? { older: true } : {}) });
  // on her copy it was parked as unknown; meanwhile the owner added the same code
  run(s, { kind: "house.add", name: "Bruce pasta", code: PASTA, place: "pantry" });
  // by the rules before round four (an older copy's envelope): refused, as before
  assert.throws(() => kira({ kind: "scan", code: PASTA, park: true, did: { parked: true } }, "ccccccccccc0", true), changed);
  // round four: a thing of its own, one more in all (fix pass 1, S-H2; test/kitchen-r4-fix1-rules.test.ts has the rest)
  kira({ kind: "scan", code: PASTA, park: true, did: { parked: true } }, "ccccccccccc1");
  assert.throws(() => kira({ kind: "house.add", name: "Kira pasta", code: PASTA, unnamed: true }, "ccccccccccc2"), changed, "a name that names no scan");
  assert.deepEqual(s.house.filter((h) => !h.gone).map((h) => [h.name, h.count]), [["Bruce pasta", 1], ["Bruce pasta", 1]]);
  assert.equal(s.codes[PASTA].name, "Bruce pasta");
  // one that did here what it did there goes through
  kira({ kind: "scan", code: PASTA, did: { more: item(s, "Bruce pasta").id } }, "ccccccccccc3");
  assert.equal(item(s, "Bruce pasta").count, 2);
  assert.throws(() => kira({ kind: "scan", code: PASTA } as Action, "ccccccccccc4"), changed, "a copy's scan that says nothing about what it did");
});

test("a name from the family is the house's for that barcode, as the owner's is (round four; before it, the owner's alone)", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Whole milk", code: MILK, how: "level" });
  run(s, { kind: "house.add", name: "Something else", code: MILK }, SAM);
  assert.equal(s.codes[MILK].name, "Something else");
  const m = item(s, "Whole milk");
  run(s, { kind: "house.change", id: m.id, rev: m.rev, name: "Skim" }, SAM);
  assert.deepEqual([item(s, "Skim").name, s.codes[MILK].name], ["Skim", "Skim"]);
  run(s, { kind: "house.add", name: "Spaghetti", code: PASTA }, SAM);
  assert.equal(s.codes[PASTA].name, "Spaghetti", "one the house hadn't seen: hers fills it in");
  // the older rules: a family name never replaces one a person gave
  const k = item(s, "Skim");
  apply(s, { kind: "house.change", id: k.id, rev: k.rev, name: "Whole" }, SAM, { ...ctx(SAT, 10), older: true });
  assert.equal(s.codes[MILK].name, "Skim");
});

// ── 4. Have it ─────────────────────────────────────────
test("Have it counts packages: one box covers one dinner, only one on or before its use-by; the rest stays on the list and in the total", () => {
  const s = store([["Spaghetti night", [ing("Spaghetti", 5)]], ["Pasta bake", [ing("Spaghetti", 5)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0], [n1, n2] = [w.start, addDays(w.start, 1)];
  run(s, { kind: "day.set", day: n1, dinner: dish(s, "Spaghetti night") });
  run(s, { kind: "day.set", day: n2, dinner: dish(s, "Pasta bake") });
  run(s, { kind: "house.add", name: "Spaghetti", place: "pantry" });
  const row = () => listFor(s, 0, SAT).find((x) => x.name === "Spaghetti")!;
  assert.equal(row().have, null, "one box, two dinners: still to get");
  assert.equal(row().price, 5, "only the second dinner's box is counted");
  assert.equal(roughTotal(listFor(s, 0, SAT)), 5);
  assert.ok(row().part, "and it says the house has some");
  run(s, { kind: "house.more", id: item(s, "Spaghetti").id, rev: item(s, "Spaghetti").rev });
  assert.ok(row().have, "two boxes: Have it");
  // a box that goes bad before the second dinner covers only the first
  const t = store([["Spaghetti night", [ing("Spaghetti", 5)]], ["Pasta bake", [ing("Spaghetti", 5)]]]);
  ensure(t, SAT, at(SAT), FREE, TZ);
  run(t, { kind: "day.set", day: n1, dinner: dish(t, "Spaghetti night") });
  run(t, { kind: "day.set", day: n2, dinner: dish(t, "Pasta bake") });
  run(t, { kind: "house.add", name: "Spaghetti", count: 2, useBy: n1 });
  assert.equal(listFor(t, 0, SAT).find((x) => x.name === "Spaghetti")!.price, 5);
});

test("only the same name is Have it; every word in a longer name is Might have it, counted until someone says yes, and the yes is remembered", () => {
  const s = store([["Spaghetti night", [ing("Spaghetti", 5)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0];
  run(s, { kind: "day.set", day: w.start, dinner: dish(s, "Spaghetti night") });
  run(s, { kind: "house.add", name: "Spaghetti squash" });
  let row = listFor(s, 0, SAT).find((x) => x.name === "Spaghetti")!;
  assert.deepEqual([row.have, row.might?.name, roughTotal(listFor(s, 0, SAT))], [null, "Spaghetti squash", 5]);
  // not used by Cooked it before a yes
  run(s, { kind: "day.set", day: SAT, dinner: dish(s, "Spaghetti night") });
  run(s, { kind: "day.cooked", day: SAT, saw: dish(s, "Spaghetti night"), rev: 1 });
  assert.ok(item(s, "Spaghetti squash"), "the squash isn't spaghetti until someone says so");
  run(s, { kind: "day.uncook", day: SAT, saw: s.days[SAT].cooked!.id! });
  // a yes: Have it, remembered for that ingredient and that name
  run(s, { kind: "list.same", week: w.id, key: row.key, item: row.might!.id, saw: row.might!.name }, SAM);
  row = listFor(s, 0, SAT).find((x) => x.name === "Spaghetti")!;
  assert.deepEqual([!!row.have, row.might ?? null], [true, null]);
  run(s, { kind: "house.add", name: "Spaghetti squash" });
  assert.equal(listFor(s, 0, SAT).find((x) => x.name === "Spaghetti")!.might ?? null, null, "not asked again");
});

test("a running-low row's WIC mark comes from the ingredient and this trip's mark, never from the last purchase", () => {
  const s = store([["Cereal", [ing("Bread")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0];
  run(s, { kind: "house.add", name: "Milk", how: "level", level: "low" });
  run(s, { kind: "list.wic", week: w.id, key: "milk", wic: true });
  const m = item(s, "Milk");
  run(s, { kind: "list.check", week: w.id, key: "milk", done: true, item: m.id, rev: m.rev });
  run(s, { kind: "trip.done", week: w.id, list: view(s, w.start, TZ).shop!.token }, OWNER, w.start);
  const n2 = item(s, "Milk");
  run(s, { kind: "house.level", id: n2.id, level: "low", rev: n2.rev }, OWNER, w.start);
  const i = s.weeks.findIndex((x) => !x.trip);
  assert.equal(listFor(s, i, w.start).find((x) => x.name === "Milk")!.wic, false);
});

// ── 5. put the trip away ───────────────────────────────
test("Put the trip away: same-name rows stay apart, what came home untouched comes off the next list, the rough total is what was bought", () => {
  const s = store([["Cereal", [ing("Milk", 5)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0], day = w.start;
  run(s, { kind: "day.set", day, dinner: dish(s, "Cereal") });
  run(s, { kind: "list.add", week: w.id, name: "Apples", price: 4 }, OWNER, day);
  run(s, { kind: "list.add", week: w.id, name: "Bread", price: 3 }, OWNER, day);
  run(s, { kind: "list.check", week: w.id, key: "milk", done: true }, OWNER, day);
  run(s, { kind: "trip.done", week: w.id, list: view(s, day, TZ).shop!.token }, OWNER, day);
  const t = s.weeks[0].trip!;
  assert.equal(t.rough, 5);
  const apples = t.items.find((x) => x.name === "Apples")!;
  assert.ok(apples.key, "each row keeps its own key");
  assert.ok(s.weeks[1].own.some((o) => o.name === "Apples"), "carried to the next list");
  run(s, { kind: "trip.stow", week: w.id, add: [apples.key!] }, OWNER, day);
  assert.ok(!s.weeks[1].own.some((o) => o.name === "Apples"), "it came home: off the next list");
  assert.ok(s.weeks[1].own.some((o) => o.name === "Bread"), "the bread didn't");
  assert.equal(s.weeks[0].trip!.rough, 9, "milk and apples");
  // two rows with one name: each its own
  const u = store();
  ensure(u, SAT, at(SAT), FREE, TZ);
  const uw = u.weeks[0];
  run(u, { kind: "list.add", week: uw.id, name: "Milk", price: 5, wic: true }, OWNER, uw.start);
  run(u, { kind: "dish.add", dish: { name: "Cereal", ingredients: [ing("Milk", 4)] } });
  run(u, { kind: "day.set", day: uw.start, dinner: dish(u, "Cereal") }, OWNER, uw.start);
  run(u, { kind: "trip.done", week: uw.id, list: view(u, uw.start, TZ).shop!.token }, OWNER, uw.start);
  const rows = u.weeks[0].trip!.items.filter((x) => x.name.trim() === "Milk");
  assert.equal(rows.length, 2);
  const wicOne = rows.find((x) => x.wic)!;
  run(u, { kind: "trip.stow", week: uw.id, add: [wicOne.key!] }, OWNER, uw.start);
  assert.deepEqual(u.house.filter((h) => !h.gone).map((h) => h.wic === true), [true], "the WIC one, once");
});

// ── 6. dates and files ─────────────────────────────────
test("one rule for a move, on the screen's form too: a guessed date starts again from today; a typed one stays", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Chicken thighs", place: "freezer" }, OWNER, "2026-12-08");
  const c = item(s, "Chicken thighs");
  run(s, { kind: "house.change", id: c.id, rev: c.rev, place: "fridge" }, OWNER, "2026-12-20");
  assert.equal(item(s, "Chicken thighs").useBy, "2026-12-22", "two days in the fridge, from the day it moved");
});

test("a file whose times or days the rules read aren't real is never read (so it's never rewritten half-way)", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Eggs" });
  const e = item(s, "Eggs");
  run(s, { kind: "house.gone", id: e.id, how: "used", rev: e.rev });
  const good = JSON.parse(JSON.stringify(s));
  assert.ok(storeFrom(good));
  const badTime = JSON.parse(JSON.stringify(s));
  badTime.house[0].gone.at = "not a time";
  assert.equal(storeFrom(badTime), null);
  const badDay = JSON.parse(JSON.stringify(s));
  badDay.house[0].since = "2026-13-45";
  assert.equal(storeFrom(badDay), null);
});

// ── 7. limits ──────────────────────────────────────────
test("what's gone is kept within bounds (what Undo and the budget need stays); restoring checks the house limit", () => {
  const s = emptyStore();
  const old = new Date(at("2026-06-01")).toISOString();
  for (let i = 0; i < MAX.gone + 50; i++) s.house.push({ ...structuredClone(emptyHouse()), id: `old${i}`, gone: { how: "used", by: "owner", role: "owner", at: old } });
  run(s, { kind: "house.add", name: "Eggs" });
  assert.ok(s.house.filter((h) => h.gone).length <= MAX.gone, "the oldest are let go past the count");
  // Undo Cooked it can't put the house over its limit
  const t = store([["Toast", [ing("Bread")]]]);
  run(t, { kind: "house.add", name: "Bread" });
  run(t, { kind: "day.set", day: SAT, dinner: dish(t, "Toast") });
  run(t, { kind: "day.cooked", day: SAT, saw: dish(t, "Toast"), rev: 1 });
  for (let i = 0; i < MAX.house; i++) t.house.push({ ...structuredClone(emptyHouse()), id: `full${i}` });
  assert.throws(() => run(t, { kind: "day.uncook", day: SAT, saw: t.days[SAT].cooked!.id! }), (e: any) => e.code === 429);
});
function emptyHouse() {
  const s = emptyStore();
  apply(s, { kind: "house.add", name: "Filler" }, OWNER, ctx());
  return s.house[0];
}

// ── 8. speed ───────────────────────────────────────────
test("the page at the allowed limits (300 dishes, 40 ingredients each, 400 things in the house) is worked out quickly", () => {
  const s = emptyStore();
  for (let d = 0; d < MAX.dishes; d++) s.dishes.push({ id: `d${d}`, name: `Dish ${d}`, cook: "", methods: ["grill", "stove"], ingredients: Array.from({ length: MAX.ingredients }, (_, i) => ing(`Thing ${(d * 7 + i) % 500} part ${i}`)), note: "", retired: null, rev: 1, added: { by: "owner", role: "owner", at: new Date(at(SAT)).toISOString() }, changed: null });
  for (let h = 0; h < MAX.house; h++) apply(s, { kind: "house.add", name: `Thing ${h} part ${h % 40}`, useBy: addDays(SAT, h % 5) }, OWNER, ctx());
  ensure(s, SAT, at(SAT), FREE, TZ);
  const t0 = performance.now();
  view(s, SAT, TZ);
  const ms = performance.now() - t0;
  assert.ok(ms < 1500, `the page took ${Math.round(ms)} ms`);
});

// ── 9. text ────────────────────────────────────────────
test("typed names lose control and direction characters, on the way in and when an old one is shown", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Milk\u202e\u0007 2%", how: "words", words: "about\u2066 1 gal" });
  const m = s.house[0];
  assert.equal(m.name, "Milk 2%");
  assert.equal(m.words, "about 1 gal");
  s.house.push({ ...m, id: "old0000001", name: "Old\u202ename" });
  assert.ok(view(s, SAT, TZ).house.some((h) => h.name === "Oldname"));
  assert.throws(() => run(s, { kind: "house.more", id: "old0000001", rev: 99 }), (e: any) => !/\u202e/.test(e.message));
});
