// Family → Kitchen drawn as the real places (src/lib/kitchen-scene.ts): which stock picture stands for a thing, which
// shelf it goes on, and what the phone's page hands an app that draws the kitchen itself.
import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { after, before, test } from "node:test";
import { sortOf, type HouseItem, type Place } from "../src/lib/kitchen.ts";
import { ARTS, artOf, cutSize, DOOR_NAMES, fitAcross, frontsOf, fullness, goodFor, PLATE_ARTS, plateOf, planShelf, SHELF_NAMES, shelve, spanWords, stickerOf, tagWide, tallOf, wideOf } from "../src/lib/kitchen-scene.ts";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { copyDemo, demo } from "./phone-pages/kitchen.ts";

let os: Phone, copy: Phone;
before(async () => { [os, copy] = await Promise.all([phone(demo), phone(copyDemo)]); });
after(async () => { await Promise.all([os?.stop(), copy?.stop()]); });
const DIR = new URL("../public/kitchen/", import.meta.url).pathname;
const thing = (name: string, place: Place = "fridge", kind: "bought" | "leftover" = "bought") => ({ name, place, kind, sort: kind === "leftover" ? "leftovers" as const : sortOf(name) });

test("every stock picture is there, small, and none is left over", () => {
  const want = new Set([...ARTS, ...PLATE_ARTS, ...["room", "fridge", "door", "freezer", "cabinet", "sink"].map((p) => `place-${p}`)].map((a) => `${a}.webp`));
  for (const file of want) assert.ok(existsSync(DIR + file) && statSync(DIR + file).size < 60_000, file);
  assert.deepEqual(readdirSync(DIR).filter((f) => !f.startsWith(".") && !want.has(f)), []);
  for (const art of ARTS) assert.ok(tallOf(art) > 0.2 && tallOf(art) <= 0.75, `${art}: room for its tag under it`);
});

test("a thing gets the picture its name says, not a word inside another food's name", () => {
  const said: [string, string][] = [
    ["Whole milk", "milk"], ["Orange juice", "juice"], ["Oranges", "oranges"], ["Peanut butter", "pb"], ["Butter", "butter"], ["Cream cheese", "cheese"], ["Sour cream", "yogurt"], ["Ice cream", "icecream"],
    ["Chicken broth", "broth"], ["Chicken nuggets", "nuggets"], ["Chicken thighs", "chicken"], ["Potato chips", "chips"], ["Potatoes", "potatoes"], ["Corn tortillas", "tortillas"], ["Corn", "corn"],
    ["Black pepper", "spices"], ["Bell peppers", "peppers"], ["Dr Pepper", "soda"], ["Pepper jack cheese", "cheese"], ["Hot dog buns", "bread"], ["Hot dogs", "hotdogs"], ["Spaghetti sauce", "sauce"], ["Spaghetti", "spaghetti"],
    ["Hot sauce", "ketchup"], ["Canned black beans", "cans"], ["Black beans", "beans"], ["Green beans", "frozenveg"], ["Frozen peas", "frozenveg"], ["Frozen pizza", "frozenpizza"], ["Ground beef", "beef"], ["Eggs", "eggs"],
    ["Dish soap", "dishsoap"], ["Paper towels", "papertowels"], ["Toilet paper", "toiletpaper"], ["Baby wipes", "wipes"], ["Diapers size 1", "diapers"], ["Cat food", "catfood"], ["Cat litter", "litter"], ["TOMATOES", "tomatoes"],
    ["Oat milk", "milk"], ["Rolled oats", "oats"], ["Dill pickles", "jar"], ["Olives", "jar"], ["Olive oil", "oil"],
  ];
  for (const [name, art] of said) assert.equal(artOf(thing(name)), art, name);
  // nothing in the name says: its kind of food, and never a cardboard box in the cold
  assert.equal(artOf({ ...thing("Tia's special"), sort: "meat" }), "beef");
  assert.equal(artOf(thing("Tia's special")), "tub");
  assert.equal(artOf(thing("Tia's special", "pantry")), "box");
  // leftovers are leftovers, whatever's in them
  assert.equal(artOf(thing("Turkey tacos", "fridge", "leftover")), "leftovers");
  assert.equal(artOf(thing("Turkey chili", "fridge", "leftover")), "chili");
});

test("tonight's dinner gets its plate; one no word says is a pot with its lid on", () => {
  for (const [dinner, plate] of [["Turkey tacos", "tacos"], ["Chicken alfredo pasta", "pasta"], ["Baked chicken", "roast"], ["Chicken soup", "chilibowl"], ["Salmon and rice", "fishplate"], ["Grandma's surprise", "pot"]]) assert.equal(plateOf(dinner), plate, dinner);
});

type Bit = Partial<HouseItem> & { name: string };
let ids = 0;
const item = (h: Bit, place: Place = "fridge") => ({ id: `t${++ids}`, how: "count" as const, count: 1, level: null, useBy: null, dated: "none" as const, ...thing(h.name, place, h.kind), ...h });
const at = (names: string[], place: Place = "fridge", soon: string[] = []) => {
  const items = names.map((name) => item({ name }, place)), out = shelve(place, items, new Set(items.filter((x) => soon.includes(x.name)).map((x) => x.id)));
  return out.map((x) => (x.door ? DOOR_NAMES[x.shelf] : SHELF_NAMES[place][x.shelf]));
};

test("things stand where that kind of food goes, always on the same shelf; what goes bad soon is on Eat First", () => {
  assert.deepEqual(at(["Whole milk", "Leftover rice", "Ground beef", "Lettuce", "Strawberries"]), ["Drinks & Dairy", "Meat & Leftovers", "Meat & Leftovers", "Veggies", "Fruit"]);
  assert.deepEqual(at(["Whole milk", "Lettuce", "Ketchup"], "fridge", ["Lettuce", "Ketchup"]), ["Drinks & Dairy", "Eat First", "Eat First"]);
  assert.deepEqual(at(["Ice cream", "Frozen peas", "Ground beef"], "freezer"), ["Ice Cream & Treats", "Veggies & Frozen Meals", "Meat & Fish"]);
  assert.deepEqual(at(["Milk", "Juice", "Soda", "Water", "Tea", "Lemonade"]), Array(6).fill("Drinks & Dairy"), "however many there are: a full shelf opens on its own page");
  // nothing soon in the freezer or the cabinets: Eat First is the fridge's
  assert.ok(!at(["Bread"], "pantry", ["Bread"]).includes("Eat First"));
  for (const place of ["fridge", "freezer", "pantry", "other"] as Place[]) {
    const lots = shelve(place, Array.from({ length: 120 }, (_, i) => item({ name: `Milk ${i}` }, place)), new Set());
    assert.equal(lots.length, 120, "nothing left off");
    assert.ok(lots.every((x) => x.shelf >= 0 && x.shelf < (x.door ? DOOR_NAMES : SHELF_NAMES[place]).length));
  }
  assert.deepEqual(shelve("fridge", [], new Set()), []);
});

test("sauces go in the door, each in its own bin; the same sauce in a cabinet doesn't", () => {
  const said: [string, string][] = [["Ranch", "Dressings & Dips"], ["Mayo", "Dressings & Dips"], ["Ketchup", "Ketchup & Mustard"], ["Dijon mustard", "Ketchup & Mustard"], ["BBQ sauce", "Ketchup & Mustard"],
    ["Hot sauce", "Hot & Soy Sauces"], ["Soy sauce", "Hot & Soy Sauces"], ["Salsa", "Jars"], ["Pasta sauce", "Jars"], ["Whole milk", "Drinks & Dairy"], ["Eggs", "Drinks & Dairy"]];
  for (const [name, bin] of said) assert.deepEqual(at([name]), [bin], name);
  assert.ok(!(DOOR_NAMES as readonly string[]).includes(at(["Ketchup"], "pantry")[0]));
});

test("the same thing more than once is one stack, its front one the first to go bad, and every one is counted", () => {
  const some = [item({ name: "Yogurt", count: 6 }), item({ name: "Milk" }), item({ name: "yogurt", count: 2 }), item({ name: "Yogurts" })];
  const fronts = frontsOf(shelve("fridge", some, new Set()));
  assert.deepEqual(fronts.map((f) => [f.front.item.id, f.n]), [[some[0].id, 9], [some[1].id, 1]]);
  // names in letters the word list doesn't read are still names of their own; one with none is only ever itself
  const far = [item({ name: "Кефир" }), item({ name: "Сметана" }), item({ name: "кефир" }), item({ name: "牛奶" }), item({ name: "豆腐" }), item({ name: "🥛" }), item({ name: "🧀" }), item({ name: "Jalapeño dip" }), item({ name: "jalapeño  dip" })];
  assert.deepEqual(shelve("fridge", far, new Set()).map((x) => x.like && far.findIndex((i) => i.id === x.like)), [null, null, 0, null, null, null, null, null, 7]);
  const signs = [item({ name: "চাল" }), item({ name: "চিলি" }), item({ name: "दाल" }), item({ name: "दिल" }), item({ name: "চাল" })];
  assert.deepEqual(shelve("pantry", signs, new Set()).map((x) => x.like && signs.findIndex((i) => i.id === x.like)), [null, null, null, null, 0], "vowel signs count");
  // one of them on Eat First stands there on its own
  assert.deepEqual(shelve("fridge", some, new Set([some[2].id])).map((x) => [x.shelf, x.like]), [[1, null], [1, null], [0, null], [1, some[0].id]]);
});

test("how full shows on what's used a bit at a time: a level, or one single bottle; six of something are six", () => {
  const full = (h: Bit) => { const x = item(h); return fullness(x as never, artOf(x)); };
  assert.equal(full({ name: "Ketchup" }), "full", "one bottle nobody said anything about is full");
  assert.equal(full({ name: "Ketchup", count: 2 }), null);
  assert.equal(full({ name: "Lettuce" }), null);
  assert.equal(full({ name: "Milk", how: "level", level: "half" }), "half");
  assert.equal(full({ name: "Milk", how: "level", level: "full", most: true }), "most");
  assert.equal(full({ name: "Lettuce", how: "level", level: "low" }), "low", "a person said it's kept by how full");
  assert.equal(full({ name: "Chili", kind: "leftover" }), null);
});

test("the day sticker: the package's date when there is one, else about how many days; only within a week", () => {
  const today = "2026-12-29", say = (useBy: string | null, dated: "typed" | "guess" | "none") => { const s = stickerOf({ useBy, dated }, today); return s && `${s.say} ${s.tone}`; };
  assert.deepEqual([say("2027-01-04", "typed"), say("2027-01-01", "typed"), say("2026-12-30", "typed"), say("2026-12-29", "typed"), say("2026-12-20", "typed")], ["Jan 4 green", "Jan 1 amber", "Dec 30 red", "Today red", "Dec 20 red"]);
  assert.deepEqual([say("2027-01-04", "guess"), say("2027-01-01", "guess"), say("2026-12-31", "guess"), say("2026-12-30", "guess"), say("2026-12-29", "guess"), say("2026-12-28", "guess")], ["6 green", "3 amber", "2 amber", "1 red", "Today red", "Check It red"]);
  assert.deepEqual([say("2027-01-05", "typed"), say("2027-01-06", "typed"), say("2027-06-27", "guess"), say(null, "none")], ["Jan 5 green", null, null, null]);
  const good = (useBy: string | null, dated: "typed" | "guess" | "none") => goodFor({ useBy, dated }, today);
  assert.deepEqual([good("2027-01-04", "typed"), good("2028-03-02", "typed"), good("2026-12-20", "typed"), good("2027-01-04", "guess"), good("2027-06-27", "guess"), good("2026-12-29", "guess"), good("2026-12-01", "guess"), good(null, "none")],
    ["Until Jan 4", "Until Mar 2028", "Past Dec 20", "About 6 days", "About 6 months", "Today", "Check it", ""]);
  assert.deepEqual([1, 6, 21, 60, 180, 365, 730].map(spanWords), ["1 day", "6 days", "3 weeks", "2 months", "6 months", "1 year", "2 years"]);
});

test("a shelf with room names everything on it; a packed one shows what fits and how many more", () => {
  const names = ["Milk", "Orange juice", "Eggs"], wide = 340;
  assert.deepEqual(planShelf([40, 44, 60], names.map(tagWide), [1, 1, 1], wide), { name: 150, show: 3 });
  const lots = Array.from({ length: 12 }, () => 40), plan = planShelf(lots, lots.map(() => 90), lots.map(() => 1), wide);
  assert.equal(plan.name, 0);
  assert.ok(plan.show >= 5 && plan.show * 48 <= wide - 48, JSON.stringify(plan));
  assert.deepEqual([fitAcross([10, 10], 20, 48), fitAcross([500], 100, 48), fitAcross([500, 10], 100, 48), fitAcross([], 100, 48)], [2, 1, 1, 0]);
});

test("a cut-out stands as tall as its stock picture would, in its own shape, and never wider than a shelf can take", () => {
  const tall = cutSize("ketchup", { w: 160, h: 320 }), flat = cutSize("ketchup", { w: 480, h: 160 });
  assert.ok(Math.abs(tall.wide / tall.tall - .5) < .01 && tall.tall <= .85, JSON.stringify(tall));
  assert.ok(Math.abs(flat.wide / flat.tall - 3) < .03 && flat.wide <= 1.2, JSON.stringify(flat));
  assert.ok(wideOf("ketchup") > 0);
});

test("the phone: an app that draws the kitchen gets each row's picture and shelf; any other gets the page as before", async () => {
  for (const o of [os, copy]) {
    const room: any = (await o.page("kitchen", { can: ["data"] })).data;
    assert.deepEqual([room.v, room.scene, room.dinner], [1, "kitchen", { name: "Turkey tacos", art: "tacos" }]);
    assert.deepEqual(room.places.map((p: any) => [p.place, p.name]), [["fridge", "Fridge"], ["freezer", "Freezer"], ["pantry", "Cabinets"], ["other", "Under the Sink"]]);
    const fridge = await o.page("kitchen", { path: "house/fridge", can: ["data"] }), d: any = fridge.data;
    const rows = blocksOf(fridge, "row").filter((r) => r.id?.startsWith("item|"));
    assert.deepEqual([d.v, d.scene, d.name], [1, "fridge", "Fridge"]);
    assert.deepEqual(d.stand.map((s: any) => s.id), rows.map((r) => r.id), "one picture a row, by the row's own id");
    assert.equal(room.places[0].count, rows.length);
    assert.equal(room.places[0].soon, d.stand.filter((s: any) => s.soon).length);
    assert.deepEqual([d.shelves, d.door], [[...SHELF_NAMES.fridge], [...DOOR_NAMES]]);
    for (const s of d.stand) assert.ok((ARTS as string[]).includes(s.art) && s.shelf >= 0 && s.shelf < (s.door ? 4 : 5));
    assert.equal((await o.page("kitchen", { path: "house/fridge" })).data, undefined, "an app that doesn't draw it");
    assert.equal((await o.page("kitchen")).data, undefined);
  }
});

test("the phone: used up from a place has its Undo on that same page, and Undo puts it back on its shelf", async () => {
  const page = await os.page("kitchen", { path: "house/fridge", can: ["data"] }), row = blocksOf(page, "row").find((r) => r.id?.startsWith("item|"))!;
  const after = await os.page("kitchen", { path: "house/fridge", can: ["data"], act: { id: "used", row: row.id } });
  assert.ok(!(after.data as any).stand.some((s: any) => s.id.split("|")[1] === row.id!.split("|")[1]));
  const undo = blocksOf(after, "buttons").flatMap((b) => b.actions).find((a) => a.id.startsWith("back~"))!;
  assert.equal(undo.label, `Undo: ${row.title} used up`);
  const back = await os.page("kitchen", { path: "house/fridge", can: ["data"], act: { id: undo.id } });
  assert.ok((back.data as any).stand.some((s: any) => s.id.split("|")[1] === row.id!.split("|")[1]));
});

test("a family copy: of two things used up one after the other, before the owner's OS has either, the last one is the one Undo is for", async () => {
  const label = (page: any) => blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.id.startsWith("back~"))?.label;
  const rowOf = (page: any, name: string) => blocksOf(page, "row").find((r) => r.id?.startsWith("item|") && r.title === name)!.id;
  let page = await copy.page("kitchen", { path: "house/fridge", can: ["data"] });
  // (each way round, so it isn't only the order the house keeps them in)
  for (const [first, last] of [["Lettuce", "Bell peppers"], ["Broccoli", "Ketchup"], ["Orange juice", "Whole milk"]]) for (const name of [first, last]) {
    page = await copy.page("kitchen", { path: "house/fridge", can: ["data"], act: { id: "used", row: rowOf(page, name) } });
    assert.equal(label(page), `Undo: ${name} used up`);
  }
});
