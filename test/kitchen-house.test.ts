// Family → Kitchen, round two: the house list (src/lib/kitchen.ts), with no server. What's in the house by place, and
// how much (counted, by level, in words); use-by days typed by a person or guessed from the keep-time table (a typed one
// never replaced); barcodes checked and remembered; the round-one file brought up to round two; and the house tied
// into the plan: "Have it" on the shopping list, Put the trip away, Cooked it using up counted things only, use-soon
// first in Fill the empty days and Quick dinner, the clean-out with level things. All data here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addDays } from "../src/lib/family.ts";
import {
  amountWords, apply, tickOf, cleanoutItems, codeOf, emptyStore, ensure, FILL_ORDER, fillIs, fillOf, KEEP, keepUntil, LEFTOVER_DAYS, listFor, quick, roughTotal, sortOf, storeFrom, STORE_V, view,
  type Action, type CalRead, type Ctx, type Ingredient, type Store, type Who,
} from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const OWNER: Who = { name: "owner", role: "owner" };
const SAM: Who = { name: "sam", role: "family" };
const SAT = "2026-12-05";
const at = (day: string, h = 10) => { const [y, m, d] = day.split("-").map(Number); return +zoned(y, m, d, h, 0, TZ); };
let n = 0;
const ctx = (day = SAT, h = 10) => ({ today: day, nowMs: at(day, h), tz: TZ, newId: () => `h${String(++n).padStart(9, "0")}` });
const run = (s: Store, a: Action, who: Who = OWNER, day = SAT) => apply(s, a, who, ctx(day));
const ing = (name: string, price: number | null = 3, staple = false): Ingredient => ({ name, amount: "1", store: "Corner Market", price, staple });
const FREE: CalRead = { busy: [] };
const item = (s: Store, name: string) => s.house.find((h) => h.name === name && !h.gone)!;
function store(dishes: [string, Ingredient[], string[]?][] = []) {
  const s = emptyStore();
  for (const [name, ingredients, methods] of dishes) run(s, { kind: "dish.add", dish: { name, ingredients, methods: methods ?? ["stove"] } });
  return s;
}
const idOf = (s: Store, name: string) => s.dishes.find((d) => d.name === name)!.id;
const dinnerOn = (s: Store, day: string) => { const d = s.days[day]?.dinner; return d?.kind === "dish" ? s.dishes.find((x) => x.id === d.dish)!.name : d?.kind ?? null; };
// (made-up barcodes with right check digits)
const MILK = "0012345678905", PASTA = "0036000291452", JUICE = "4006381333931";

test("the keep-time table: small, plain, in one place; leftovers keep round one's 4 days", () => {
  assert.equal(KEEP.leftovers.fridge, LEFTOVER_DAYS, "leftovers: 4 days, as round one");
  assert.equal(KEEP.meat.fridge, 2, "fresh meat in the fridge: a couple of days");
  assert.ok(KEEP.meat.freezer! >= 90, "in the freezer: months");
  assert.equal(KEEP.milk.fridge, 7, "milk: about a week");
  assert.ok(KEEP.cans.pantry! >= 365, "pantry cans: a long time");
  assert.equal(keepUntil("meat", "pantry", SAT), null, "no number for it there: no guess");
  assert.equal(keepUntil("milk", "fridge", SAT), "2026-12-12");
  assert.deepEqual(["Ground beef", "Frozen chicken nuggets", "Peanut butter", "Chicken broth", "Strawberries", "Whole milk", "Paper towels", "Orange juice"].map(sortOf),
    ["meat", "frozen", "sauce", "cans", "produce", "milk", "other", "drink"], "the kind of food from the words in its name, first match in order");
  assert.ok(Object.keys(KEEP).length <= 14, "kept small");
});

test("adding to the house: counted, by level or in words; a guessed use-by says so; a typed one is the person's", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Ground beef", place: "freezer", how: "words", words: "about 2 lb" });
  run(s, { kind: "house.add", name: "Whole milk", how: "level" });
  run(s, { kind: "house.add", name: "Yogurt cups", count: 6, useBy: "2026-12-19" }, SAM);
  run(s, { kind: "house.add", name: "Paper towels", place: "pantry" });
  const beef = item(s, "Ground beef"), milk = item(s, "Whole milk"), yog = item(s, "Yogurt cups"), towels = item(s, "Paper towels");
  assert.deepEqual([beef.place, beef.how, beef.words, beef.sort, beef.useBy, beef.dated], ["freezer", "words", "about 2 lb", "meat", addDays(SAT, 120), "guess"]);
  assert.deepEqual([milk.place, milk.how, milk.level, milk.useBy, milk.dated], ["fridge", "level", "full", "2026-12-12", "guess"], "milk goes in the fridge by itself, a week");
  assert.deepEqual([yog.count, yog.useBy, yog.dated, yog.added.by], [6, "2026-12-19", "typed", "sam"]);
  assert.deepEqual([towels.useBy, towels.dated], [null, "none"], "nothing to guess for paper towels");
  // a typed date is never replaced: not by moving it, not by changing its kind
  run(s, { kind: "house.move", id: yog.id, place: "freezer", rev: yog.rev });
  run(s, { kind: "house.change", id: yog.id, rev: item(s, "Yogurt cups").rev, sort: "other" });
  assert.deepEqual([item(s, "Yogurt cups").useBy, item(s, "Yogurt cups").dated], ["2026-12-19", "typed"]);
  // a guessed one follows where it's kept: the beef out of the freezer to thaw keeps two days from today
  run(s, { kind: "house.move", id: beef.id, place: "fridge", rev: beef.rev }, SAM, "2026-12-09");
  assert.deepEqual([item(s, "Ground beef").useBy, item(s, "Ground beef").dated], ["2026-12-11", "guess"]);
  // and "Guess it again" takes a typed date off
  run(s, { kind: "house.change", id: yog.id, rev: item(s, "Yogurt cups").rev, sort: "milk", place: "fridge", useBy: null });
  assert.deepEqual([item(s, "Yogurt cups").useBy, item(s, "Yogurt cups").dated], ["2026-12-12", "guess"]);
  // what people type is checked
  assert.throws(() => run(s, { kind: "house.add", name: "Eggs", count: 0 }), /whole number from 1/);
  assert.throws(() => run(s, { kind: "house.add", name: "Eggs", place: "garage" as never }), /where it's kept/);
  assert.throws(() => run(s, { kind: "house.add", name: "Eggs", useBy: "12/9" }), /as it's printed/);
  assert.throws(() => run(s, { kind: "house.add", name: "Eggs", useBy: "2026-02-30" }), /as it's printed/);
  assert.throws(() => run(s, { kind: "house.add", name: " " }), /Say what it is/);
});

test("one more, level, used up, thrown out, moved, and undo of the last use-up; a change made on an older look is refused", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Tortillas", count: 2, place: "pantry" });
  run(s, { kind: "house.add", name: "Ketchup", how: "level" });
  const t = item(s, "Tortillas"), k = item(s, "Ketchup");
  assert.match(run(s, { kind: "house.more", id: t.id, rev: t.rev }).note!, /^Tortillas, 3 now\. In the pantry\.$/);
  assert.throws(() => run(s, { kind: "house.more", id: k.id, rev: k.rev }), /Set its level instead/);
  run(s, { kind: "house.level", id: k.id, level: "quarter", rev: k.rev }, SAM);
  assert.equal(item(s, "Ketchup").level, "quarter");
  assert.throws(() => run(s, { kind: "house.level", id: k.id, level: "half", rev: 1 }), (e: any) => e.code === 409 && /changed Ketchup since you opened it/.test(e.message));
  assert.throws(() => run(s, { kind: "house.change", id: k.id, rev: 1, name: "Mustard" }), (e: any) => e.code === 409);
  assert.throws(() => run(s, { kind: "house.change", id: k.id, name: "Mustard" } as never), (e: any) => e.code === 409, "a form always says what it saw");
  run(s, { kind: "house.gone", id: t.id, how: "used", rev: t.rev });
  const v = view(s, SAT, TZ);
  assert.equal(v.lastUsed?.name, "Tortillas", "the newest use-up today, for its Undo");
  run(s, { kind: "house.back", id: t.id, mark: v.lastUsed!.gone!.id });
  assert.equal(item(s, "Tortillas").count, 3, "back as it was");
  assert.throws(() => run(s, { kind: "house.back", id: t.id, mark: v.lastUsed!.gone!.id }), /nothing to undo/, "once");
});

test("how full in six steps: three quarters is saved as full and a bit less, so an OS from before still reads the file", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Ketchup", how: "level", ...fillIs("most") });
  let k = item(s, "Ketchup");
  assert.deepEqual([k.level, k.most, fillOf(k), amountWords(k)], ["full", true, "most", "Three quarters"]);
  assert.equal(run(s, { kind: "house.level", id: k.id, rev: k.rev, ...fillIs("half") }).note, "Ketchup: half.");
  k = item(s, "Ketchup");
  assert.deepEqual([k.level, "most" in k], ["half", false], "only ever beside full");
  assert.equal(run(s, { kind: "house.level", id: k.id, rev: k.rev, ...fillIs("most") }).note, "Ketchup: three quarters.");
  run(s, { kind: "house.level", id: k.id, rev: item(s, "Ketchup").rev, ...fillIs("full") });
  assert.equal(fillOf(item(s, "Ketchup")), "full");
  assert.throws(() => run(s, { kind: "house.level", id: k.id, rev: item(s, "Ketchup").rev, level: "full", most: "yes" as never }), /how full/);
  // a bottle that was counted, kept by how full from now on; counted again, it holds no level
  run(s, { kind: "house.add", name: "Mustard", count: 1 });
  run(s, { kind: "house.change", id: item(s, "Mustard").id, rev: 1, how: "level", ...fillIs("most") });
  assert.deepEqual([item(s, "Mustard").how, fillOf(item(s, "Mustard"))], ["level", "most"]);
  run(s, { kind: "house.change", id: item(s, "Mustard").id, rev: item(s, "Mustard").rev, how: "count", count: 2 });
  assert.deepEqual([item(s, "Mustard").count, item(s, "Mustard").level, "most" in item(s, "Mustard")], [2, null, false]);
  assert.ok(storeFrom(JSON.parse(JSON.stringify(s))), "and the file reads back");
  assert.deepEqual(FILL_ORDER.map((f) => fillOf({ level: null, most: undefined, ...fillIs(f) })), FILL_ORDER);
});

test("no date on it: about how many days a person says is a guess, theirs, and what that barcode starts at next time", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Salsa", code: JUICE, place: "fridge", days: "6" });
  let h = item(s, "Salsa");
  assert.deepEqual([h.useBy, h.dated], [addDays(SAT, 6), "guess"]);
  assert.equal(s.codes[JUICE].keep, 6);
  run(s, { kind: "house.gone", id: h.id, how: "used", rev: h.rev });
  run(s, { kind: "scan", code: JUICE });
  h = item(s, "Salsa");
  assert.deepEqual([h.useBy, h.dated], [addDays(SAT, 6), "guess"], "the next jar starts at the same");
  run(s, { kind: "house.change", id: h.id, rev: h.rev, days: 0 }, SAM, addDays(SAT, 2));
  assert.deepEqual([item(s, "Salsa").useBy, item(s, "Salsa").dated], [addDays(SAT, 2), "guess"], "eat it today");
  // a printed date said with it wins
  run(s, { kind: "house.change", id: h.id, rev: item(s, "Salsa").rev, days: 3, useBy: "2026-12-19" });
  assert.deepEqual([item(s, "Salsa").useBy, item(s, "Salsa").dated], ["2026-12-19", "typed"]);
  for (const days of [-1, 1.5, "soon", 100_000]) assert.throws(() => run(s, { kind: "house.change", id: h.id, rev: item(s, "Salsa").rev, days }), /whole number/, String(days));
});

test("days a family copy says late count from the day they were said, and so does what the barcode learns", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Milk", code: MILK, place: "fridge" });
  run(s, { kind: "house.change", id: item(s, "Milk").id, rev: 1, days: 0, said: SAT }, SAM, addDays(SAT, 3));
  assert.deepEqual([item(s, "Milk").useBy, item(s, "Milk").dated], [SAT, "guess"], "eat it today, said on Saturday");
  run(s, { kind: "house.add", name: "Salsa", code: JUICE, days: 9, said: SAT }, SAM, addDays(SAT, 4));
  assert.deepEqual([item(s, "Salsa").useBy, item(s, "Salsa").since, s.codes[JUICE].keep], [addDays(SAT, 9), SAT, 9]);
  // a day to come, one from long ago, or no day at all: from today
  for (const said of [addDays(SAT, 9), "2020-01-01", "soon", 5 as never]) {
    run(s, { kind: "house.change", id: item(s, "Milk").id, rev: item(s, "Milk").rev, days: 2, said });
    assert.equal(item(s, "Milk").useBy, addDays(SAT, 2), String(said));
  }
});

test("a family copy's scan that gets here days later came home the day it was scanned, and teaches the barcode the right days", () => {
  const late = addDays(SAT, 2), from = (id: string, more: Partial<Ctx> = {}): Ctx => ({ ...ctx(late), once: `sam:${id}`, madeAt: at(SAT, 19), ...more });
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Salsa", code: JUICE, place: "fridge", days: 4 });
  const did = { added: true, name: "Salsa", how: "count", place: "fridge", sort: item(s, "Salsa").sort } as const;
  run(s, { kind: "house.gone", id: item(s, "Salsa").id, how: "used", rev: 1 });
  apply(s, { kind: "scan", code: JUICE, did }, SAM, from("one"));
  const live = () => item(s, "Salsa");
  assert.deepEqual([live().since, live().useBy], [SAT, addDays(SAT, 4)], "counted from the day it was scanned");
  apply(s, { kind: "house.change", id: live().id, after: "one", days: 6, said: SAT }, SAM, from("two"));
  assert.deepEqual([live().useBy, s.codes[JUICE].keep], [addDays(SAT, 6), 6]);
  // a scan made here, or run by the older rules: today, as before
  run(s, { kind: "house.gone", id: live().id, how: "used", rev: live().rev });
  apply(s, { kind: "scan", code: JUICE, did }, SAM, from("three", { older: true }));
  assert.equal(live().since, late);
  // something added there with no date and given its days after, both late: it was in the house by the day it was said
  apply(s, { kind: "house.add", name: "Milk", code: MILK, place: "fridge" }, SAM, from("four"));
  const milk = item(s, "Milk");
  assert.equal(milk.since, late);
  apply(s, { kind: "house.change", id: milk.id, after: "four", days: 6, said: SAT }, SAM, from("five"));
  assert.deepEqual([item(s, "Milk").since, item(s, "Milk").useBy, s.codes[MILK].keep], [SAT, addDays(SAT, 6), 6]);
});

test("use soon has what's almost empty too, never what's empty", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Whole milk", how: "level", level: "low", days: 1 });
  run(s, { kind: "house.add", name: "Orange juice", how: "level", level: "empty", days: 1 });
  assert.deepEqual(view(s, SAT, TZ).soon.map((h) => h.name), ["Whole milk"]);
});

test("the plain picture is the barcode's: every one of it, now and later, until its own is wanted back", () => {
  const s = emptyStore();
  run(s, { kind: "house.add", name: "Whole milk", code: MILK, how: "level" });
  run(s, { kind: "house.add", name: "Lettuce" });
  const m = item(s, "Whole milk"), l = item(s, "Lettuce");
  assert.deepEqual(view(s, SAT, TZ).plain, []);
  run(s, { kind: "house.change", id: m.id, rev: m.rev, look: "plain" });
  assert.deepEqual([s.codes[MILK].look, view(s, SAT, TZ).plain], ["plain", [MILK]]);
  run(s, { kind: "house.change", id: m.id, rev: item(s, "Whole milk").rev, name: "Milk" });
  assert.equal(s.codes[MILK].look, "plain", "a new name doesn't bring it back");
  assert.ok(storeFrom(JSON.parse(JSON.stringify(s))));
  run(s, { kind: "house.change", id: m.id, rev: item(s, "Milk").rev, look: "own" });
  assert.deepEqual(["look" in s.codes[MILK], view(s, SAT, TZ).plain], [false, []]);
  // added with it, in one change: another carton, the plain picture from now on
  run(s, { kind: "house.add", name: "Milk", code: MILK, look: "plain" });
  assert.equal(s.codes[MILK].look, "plain");
  const many = s.house.length;
  assert.throws(() => run(s, { kind: "house.add", name: "Salsa", look: "plain" }), /no barcode/);
  assert.throws(() => run(s, { kind: "house.add", name: "Milk", code: MILK, look: "fancy" as never }), /plain one/);
  assert.equal(s.house.length, many, "refused before anything changed");
  assert.throws(() => run(s, { kind: "house.change", id: l.id, rev: l.rev, look: "plain" }), /no barcode/);
  assert.throws(() => run(s, { kind: "house.change", id: m.id, rev: item(s, "Milk").rev, look: "fancy" as never }), /plain one/);
});

test("barcodes: digits only, a sane length, the check digit right; UPC-A and EAN-13 are one code", () => {
  assert.equal(codeOf("012345678905"), MILK, "a 12-digit UPC-A is the EAN-13 with a 0 in front");
  assert.equal(codeOf(" 0 12345-678905 "), MILK);
  assert.equal(codeOf("96385074"), "96385074", "EAN-8");
  for (const bad of ["", "abc", "12345", "1234567890123456", "012345678906", "0123456789<5", "0x12345678905"]) assert.throws(() => codeOf(bad), /barcode|numbers/, bad);
});

test("scanning: the second scan of anything is instant and needs nothing outside; new ones wait for a name", () => {
  const s = emptyStore();
  // never seen, on the screen: nothing saved, asked for the name
  const first = run(s, { kind: "scan", code: MILK });
  assert.deepEqual([first.unknown, s.house.length, s.unnamed.length], [true, 0, 0]);
  // named once (the add form, with the code): remembered
  run(s, { kind: "house.add", name: "Whole milk", how: "level", code: MILK, useBy: "2026-12-15" }, SAM);
  assert.deepEqual([s.codes[MILK].name, s.codes[MILK].how, s.codes[MILK].place, s.codes[MILK].keep], ["Whole milk", "level", "fridge", 10]);
  // scanned again while it's there: its level opens
  const again = run(s, { kind: "scan", code: "012345678905" });
  assert.equal(again.open, item(s, "Whole milk").id);
  assert.match(again.note!, /Set how full it is/);
  // used up, then bought again: a new one straight from what the house remembers, with the keep time it had
  run(s, { kind: "house.gone", id: item(s, "Whole milk").id, how: "used", rev: item(s, "Whole milk").rev });
  const back = run(s, { kind: "scan", code: MILK }, OWNER, "2026-12-16");
  assert.equal(back.note, "Whole milk, new. In the fridge.");
  assert.deepEqual([item(s, "Whole milk").useBy, item(s, "Whole milk").dated], ["2026-12-26", "guess"]);
  // a counted thing: one more each time
  run(s, { kind: "house.add", name: "Spaghetti", place: "pantry", code: PASTA });
  assert.equal(run(s, { kind: "scan", code: PASTA }).note, "Spaghetti, one more. In the pantry.");
  assert.equal(item(s, "Spaghetti").count, 2);
  // the phone's camera parks one it doesn't know, once, until a person names it
  run(s, { kind: "scan", code: JUICE, park: true, place: "fridge" }, SAM);
  run(s, { kind: "scan", code: JUICE, park: true }, SAM);
  assert.deepEqual(s.unnamed.map((u) => [u.code, u.place]), [[JUICE, "fridge"]]);
  run(s, { kind: "house.add", name: "Orange juice", how: "level", code: JUICE });
  assert.equal(s.unnamed.length, 0, "naming it takes it off the waiting list");
  // an outside name (set by the server's lookup only) is used, marked as the lookup's, until a person names it
  const BEANS = "0041196910759";
  run(s, { kind: "scan", code: BEANS, found: "Kidney <b>Beans</b>", park: true });
  assert.deepEqual([item(s, "Kidney Beans").place, s.codes[BEANS].from], ["pantry", "lookup"]);
  run(s, { kind: "house.change", id: item(s, "Kidney Beans").id, rev: item(s, "Kidney Beans").rev, name: "Red beans" });
  assert.deepEqual([s.codes[BEANS].name, s.codes[BEANS].from], ["Red beans", "person"]);
});

test("the shopping list: what the house has shows as Have it, out of the rough total; Buy anyway counts it again", () => {
  const s = store([["Spaghetti night", [ing("Spaghetti", 2), ing("Pasta sauce", 3), ing("Ground beef", 6)]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].id;
  run(s, { kind: "house.add", name: "Store brand spaghetti", place: "pantry", count: 2 });
  run(s, { kind: "house.add", name: "Ground beef", place: "freezer", how: "words", words: "about 2 lb" });
  let list = listFor(s, 0, SAT);
  const by = (name: string) => list.find((x) => x.name === name)!;
  assert.deepEqual([by("Spaghetti").have, by("Spaghetti").might?.name], [null, "Store brand spaghetti"], "every word in a longer name: Might have it, until a person says yes");
  run(s, { kind: "list.same", week: wk, key: by("Spaghetti").key, item: by("Spaghetti").might!.id, saw: by("Spaghetti").might!.name }, SAM);
  list = listFor(s, 0, SAT);
  assert.deepEqual(by("Spaghetti").have, { place: "pantry", what: "2" }, "said to be the same: Have it");
  assert.deepEqual(by("Ground beef").have, { place: "freezer", what: "about 2 lb" });
  assert.equal(by("Pasta sauce").have, null, "the sauce is needed");
  assert.equal(roughTotal(list), 3, "only what's needed is counted");
  assert.equal(view(s, SAT, TZ).shop!.total, 3);
  run(s, { kind: "list.anyway", week: wk, key: by("Ground beef").key, on: true }, SAM);
  list = listFor(s, 0, SAT);
  assert.deepEqual([by("Ground beef").have, by("Ground beef").anyway, roughTotal(list)], [null, true, 9], "Buy anyway: counted again");
  assert.throws(() => run(s, { kind: "list.anyway", week: wk, key: by("Pasta sauce").key, on: true }), /on the list already/);
  // ticking a "Have it" item still works (bought anyway in the store): it's checked, not Have it
  run(s, { kind: "list.check", week: wk, key: by("Spaghetti").key, done: true });
  list = listFor(s, 0, SAT);
  assert.deepEqual([!!by("Spaghetti").checked, by("Spaghetti").have], [true, null]);
  // past its date, or a level at almost empty, isn't something the house has
  const t = store([["Toast", [ing("Bread", 3), ing("Jam", 4)]]]);
  ensure(t, SAT, at(SAT), FREE, TZ);
  run(t, { kind: "house.add", name: "Bread", useBy: "2026-12-04" });
  run(t, { kind: "house.add", name: "Jam", how: "level", level: "low" });
  assert.deepEqual(listFor(t, 0, SAT).filter((x) => x.from === "dishes").map((x) => [x.name, x.have]), [["Bread", null], ["Jam", null]]);
});

test("a level thing running low goes on the list; ticking it off puts a full one in its place, unticking brings it back", () => {
  const s = store([["Tacos", [ing("Tortillas")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].id;
  run(s, { kind: "house.add", name: "Ketchup", how: "level", level: "half" });
  const k = item(s, "Ketchup");
  assert.ok(!listFor(s, 0, SAT).some((x) => x.name === "Ketchup"));
  run(s, { kind: "house.level", id: k.id, level: "low", rev: k.rev }, SAM);
  const row = listFor(s, 0, SAT).find((x) => x.name === "Ketchup")!;
  assert.deepEqual([row.from, row.amount], ["house", "Almost empty"]);
  run(s, { kind: "list.check", week: wk, key: row.key, done: true, item: row.id, rev: row.rev });
  assert.deepEqual(s.house.filter((h) => h.name === "Ketchup").map((h) => [h.level, !!h.gone]), [["low", true], ["full", false]]);
  run(s, { kind: "list.check", week: wk, key: row.key, done: false, tick: tickOf(s.weeks.find((w) => w.id === wk)!.checked[row.key]) });
  assert.deepEqual(s.house.filter((h) => h.name === "Ketchup").map((h) => [h.level, !!h.gone]), [["low", false]]);
});

test("Cooked it uses up counted things (one less, or gone with the last); level and staple things aren't touched; Undo puts them back", () => {
  const s = store([["Spaghetti night", [ing("Spaghetti", 2), ing("Pasta sauce", 3), ing("Olive oil", 8, true), ing("Ground beef", 6)]]]);
  run(s, { kind: "house.add", name: "Spaghetti", place: "pantry" });
  run(s, { kind: "house.add", name: "Pasta sauce", count: 2, place: "pantry" });
  run(s, { kind: "house.add", name: "Olive oil", how: "level", level: "half" });
  run(s, { kind: "house.add", name: "Ground beef", place: "freezer", how: "words", words: "about 2 lb" });
  run(s, { kind: "day.set", day: SAT, dinner: { kind: "dish", dish: idOf(s, "Spaghetti night") } });
  run(s, { kind: "day.cooked", day: SAT, saw: { kind: "dish", dish: idOf(s, "Spaghetti night") }, rev: 1 });
  assert.equal(s.house.find((h) => h.name === "Spaghetti")!.gone?.how, "used", "a whole box of spaghetti: gone");
  assert.equal(item(s, "Pasta sauce").count, 1, "two jars: one left");
  assert.equal(item(s, "Olive oil").level, "half", "a level thing isn't guessed at: asked at the clean-out");
  assert.ok(item(s, "Ground beef"), "words aren't guessed at either");
  run(s, { kind: "day.uncook", day: SAT, saw: s.days[SAT].cooked!.id! });
  assert.deepEqual([item(s, "Spaghetti").count, item(s, "Pasta sauce").count], [1, 2], "Undo puts them back");
});

test("Fill the empty days and Quick dinner prefer what's about to go bad, and still never twice in a week, never over a pick", () => {
  // three dishes never made: the draft goes by name; the house's chicken goes bad in two days
  const mk = () => store([["Alpha", [ing("Lentils")]], ["Beta", [ing("Tofu")]], ["Chicken bake", [ing("Chicken thighs")]]]);
  const plain = mk();
  ensure(plain, SAT, at(SAT), FREE, TZ);
  const first = plain.weeks[0].start;
  assert.equal(dinnerOn(plain, first), "Alpha");
  const s = mk();
  run(s, { kind: "house.add", name: "Chicken thighs" }); // fresh meat: two days
  ensure(s, SAT, at(SAT), FREE, TZ);
  assert.equal(dinnerOn(s, first), "Chicken bake", "the dish that uses what goes bad first is on the first night");
  const week = s.weeks[0], nights = Array.from({ length: 7 }, (_, i) => addDays(week.start, i));
  assert.equal(new Set(nights.map((d) => dinnerOn(s, d)).filter(Boolean)).size, nights.map((d) => dinnerOn(s, d)).filter(Boolean).length, "never twice");
  // a pick stays
  const p = mk();
  run(p, { kind: "house.add", name: "Chicken thighs" });
  run(p, { kind: "day.set", day: "2026-12-08", dinner: { kind: "dish", dish: idOf(p, "Beta") } }, SAM);
  ensure(p, SAT, at(SAT), FREE, TZ);
  assert.equal(dinnerOn(p, "2026-12-08"), "Beta");
  // Quick dinner: the one with something about to go bad, first
  const q = store([["Burgers", [ing("Buns")], ["griddle"]], ["Wings", [ing("Chicken wings")], ["air-fryer"]]]);
  run(q, { kind: "house.add", name: "Buns", place: "pantry" });
  assert.equal(quick(q, SAT)[0].name, "Burgers", "the house has the buns");
  run(q, { kind: "house.add", name: "Chicken wings" });
  assert.equal(quick(q, SAT)[0].name, "Wings", "the wings go bad in two days");
});

test("the clean-out: real things past or near their date, soonest first, then the level things to say how full", () => {
  const s = store([["Tacos", [ing("Tortillas")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const w = s.weeks[0]; // shops Tuesday Dec 8
  run(s, { kind: "house.add", name: "Chicken thighs" }, OWNER, "2026-12-06"); // Dec 8
  run(s, { kind: "house.add", name: "Kidney beans", place: "pantry" }); // a year
  run(s, { kind: "house.add", name: "Milk", useBy: "2026-12-10" }); // two days after shopping: near
  run(s, { kind: "house.add", name: "Ketchup", how: "level" });
  run(s, { kind: "leftover", what: "Chili" }, SAM, "2026-12-04"); // Dec 8
  assert.deepEqual(cleanoutItems(s, 0).map((h) => h.name), ["Chili", "Chicken thighs", "Milk", "Ketchup"], "the beans aren't asked about");
  const k = item(s, "Ketchup");
  run(s, { kind: "cleanout", week: w.id, id: k.id, answer: "level", level: "low", rev: k.rev }, SAM);
  assert.equal(item(s, "Ketchup").level, "low");
  assert.ok(!cleanoutItems(s, 0).some((h) => h.name === "Ketchup"), "answered");
  assert.throws(() => run(s, { kind: "cleanout", week: w.id, id: item(s, "Milk").id, answer: "level", level: "low", rev: item(s, "Milk").rev }), /isn't kept by how full/);
});

test("Put the trip away: what was ticked is already in the house; what wasn't ticked but was bought goes in, each with a guessed date", () => {
  const s = store([["Tacos", [ing("Tortillas"), ing("Ground turkey"), ing("Lettuce")]]]);
  ensure(s, SAT, at(SAT), FREE, TZ);
  const wk = s.weeks[0].id, day = s.weeks[0].start;
  run(s, { kind: "list.check", week: wk, key: "tortilla", done: true }, OWNER, day);
  run(s, { kind: "trip.done", week: wk, list: view(s, day, TZ).shop!.token }, OWNER, day);
  assert.throws(() => run(s, { kind: "trip.stow", week: wk, add: ["paper towel"] }, OWNER, day), /isn't on the trip/);
  run(s, { kind: "trip.stow", week: wk, add: ["ground turkey"] }, SAM, day);
  assert.deepEqual(s.house.filter((h) => !h.gone).map((h) => [h.name, h.useBy, h.dated]).sort(), [["Ground turkey", addDays(day, 2), "guess"], ["Tortillas", addDays(day, 5), "guess"]]);
  assert.equal(s.weeks[0].trip!.stowed?.by, "sam");
  assert.throws(() => run(s, { kind: "trip.stow", week: wk }, OWNER, day), /already put away/);
});

test("leftovers are house items too: in the fridge, 4 days, as before", () => {
  const s = emptyStore();
  const r = run(s, { kind: "leftover", what: "Fried rice" }, SAM);
  const h = item(s, "Fried rice");
  assert.deepEqual([h.kind, h.place, h.sort, h.useBy, h.how], ["leftover", "fridge", "leftovers", addDays(SAT, 4), "words"]);
  assert.match(r.note!, /Use them by/);
  // a leftover never stands in for an ingredient
  const t = store([["Rice bowl", [ing("Fried rice")]]]);
  ensure(t, SAT, at(SAT), FREE, TZ);
  run(t, { kind: "leftover", what: "Fried rice" });
  assert.equal(listFor(t, 0, SAT).find((x) => x.name === "Fried rice")!.have, null);
});

test("the outside lookup is the owner's switch, off until turned on", () => {
  const s = emptyStore();
  assert.equal(s.settings.lookup, false);
  assert.throws(() => run(s, { kind: "settings", settings: { lookup: true } }, SAM), (e: any) => e.code === 403 && /Only the owner/.test(e.message));
  run(s, { kind: "settings", settings: { lookup: true } });
  assert.equal(s.settings.lookup, true);
  assert.throws(() => run(s, { kind: "settings", settings: { lookup: "yes" } }), /on or off/);
});

test("a round-one kitchen file (live today) still loads, brought up to round two; a file from a newer OS isn't read at all", () => {
  const old = JSON.parse(readFileSync(new URL("./fixtures/kitchen-round-one.json", import.meta.url), "utf8"));
  assert.equal(old.v, 1);
  const s = storeFrom(old)!;
  assert.ok(s, "it loads");
  assert.equal(s.v, STORE_V);
  assert.equal(s.dishes.length, old.dishes.length, "nothing dropped");
  assert.equal(s.house.length, old.house.length);
  const chicken = s.house.find((h) => h.name === "Chicken thighs")!, rice = s.house.find((h) => h.name === "Fried rice")!, towels = s.house.find((h) => h.name === "Paper towels")!;
  assert.deepEqual([chicken.how, chicken.count, chicken.place, chicken.sort, chicken.dated, chicken.useBy], ["count", 1, "fridge", "meat", "guess", "2026-11-30"], "one of it, where its kind lives, a guessed date from the day it came in");
  assert.deepEqual([rice.kind, rice.place, rice.useBy, rice.dated], ["leftover", "fridge", old.house.find((h: any) => h.name === "Fried rice").useBy, "guess"], "a leftover keeps its last good day");
  assert.deepEqual([towels.useBy, towels.dated], [null, "none"]);
  assert.equal(s.settings.lookup, false, "the outside lookup starts off");
  assert.deepEqual([s.codes, s.unnamed], [{}, []]);
  assert.ok(storeFrom(JSON.parse(JSON.stringify(s))), "and what it becomes reads back");
  // the rules run on it as on any other
  const v = view(s, "2026-11-29", TZ);
  assert.ok(v.house.length >= 2);
  // a file from a newer OS, or a damaged one, isn't read
  assert.equal(storeFrom({ ...s, v: 3 }), null);
  assert.equal(storeFrom({ ...old, house: [{ ...old.house[0], kind: "jar" }] }), null, "a round-one file that's damaged is still never read");
  assert.equal(storeFrom({ ...s, house: [...s.house, { ...s.house[0] }] }), null, "two house items with one id");
});
