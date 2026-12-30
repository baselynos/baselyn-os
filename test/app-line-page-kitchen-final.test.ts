// The Kitchen phone page (server/app-line/pages/kitchen.ts), for round two's final fix pass, against a throwaway OS
// with a made-up family's kitchen (test/phone-pages/kitchen.ts): a running-low purchase unticked from the row the page
// gives back, Thrown out with no false "can't be undone", the amount and "1 of 2 dinners" on list rows, and days in
// small letters inside a sentence. Each test was seen failing on the code before its fix. Nothing here is real.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { demo } from "./phone-pages/kitchen.ts";

let os: Phone;
before(async () => { os = await phone(demo); });
after(async () => { await os?.stop(); });
const store = () => JSON.parse(readFileSync(join(os.box.dir, "data", "kitchen.json"), "utf8"));
const listRow = async (name: string) => blocksOf(await os.page("kitchen", { path: "list" }), "row").find((r) => r.title === name)!;

test("a running-low purchase is unticked from the row the page gives back: the old container comes back, the full one goes", async () => {
  const low = store().house.find((h: any) => h.name === "Ketchup" && !h.gone);
  const row = await listRow("Ketchup");
  assert.ok(row, "the made-up kitchen has ketchup running low");
  const got = await os.page("kitchen", { path: "list", act: { id: "tick", row: row.id!, on: true } });
  assert.equal(got.say, "Got it.");
  const ticked = await listRow("Ketchup");
  assert.equal(ticked.lead?.check, true);
  const back = await os.page("kitchen", { path: "list", act: { id: "tick", row: ticked.id!, on: false } });
  assert.equal(back.say, "Back on the list.");
  assert.deepEqual(store().house.filter((h: any) => h.name === "Ketchup" && !h.gone).map((h: any) => [h.id, h.level]), [[low.id, "low"]]);
});

test("the camera seeing one code twice is one scan however the shelf's address is spelled", async () => {
  const CAN = ["scan"] as const;
  const count = () => store().house.filter((h: any) => h.code === "0036000291452" && !h.gone).reduce((n: number, h: any) => n + h.count, 0);
  const was = count();
  const one = await os.page("kitchen", { path: "house/pantry", can: [...CAN], act: { id: "scan", text: "0036000291452" } });
  const two = await os.page("kitchen", { path: "house//pantry/", can: [...CAN], act: { id: "scan", text: "0036000291452" } });
  assert.equal(two.say, one.say);
  assert.equal(count(), was + 1, "one more, not two");
});

const osDo = async (a: unknown) => { const r = await os.owner.post("/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

test("Neon 4: Thrown out on the phone asks once, and no longer says it can't be undone (it has an Undo)", async () => {
  const house = await os.page("kitchen", { path: "house/fridge" });
  const row = blocksOf(house, "row").find((r) => r.actions?.some((a) => a.id === "tossed"))!;
  assert.equal(row.actions!.find((a) => a.id === "tossed")!.confirm, `Throw out ${row.title}?`);
  const id = row.id!.split("|")[1], item = await os.page("kitchen", { path: `house/item/${id}` });
  const button = blocksOf(item, "buttons").flatMap((b) => b.actions).find((a) => a.id.startsWith("tossed~"))!;
  assert.equal(button.confirm, `Throw out ${row.title}?`);
  assert.ok(!wordsOf(house).concat(wordsOf(item)).some((w) => /can't be undone/.test(w)));
});

test("Neon 5: a list row on the phone shows how much to get, and how far what's at home goes, in plain words", async () => {
  const v = (await os.owner.get("/os/api/family/kitchen")).data, pasta = v.dishes.find((d: any) => d.name === "Pasta with meat sauce").id;
  // three pasta dinners from the shopping day on, set here: more than the boxes at home whatever the made-up week's
  // own draft holds (it changes with the date: on 2026-12-10 two set days were all the pasta there was, the boxes
  // covered both, and the row said "Have it")
  const { addDays } = await import("../src/lib/family.ts");
  for (const day of [0, 1, 2].map((n) => addDays(v.shop.day, n))) await osDo({ kind: "day.set", day, dinner: { kind: "dish", dish: pasta } });
  await osDo({ kind: "house.add", name: "Pasta sauce jar", place: "pantry" });
  assert.equal((await listRow("Pasta sauce")).sub, "1 jar · Might have it: Pasta sauce jar · Pasta with meat sauce");
  // (how many boxes and dinners: what earlier tests here left, so the words are what's checked)
  assert.match((await listRow("Spaghetti")).sub!, /^1 box · Have \d+ at home, enough for \d+ of \d+ dinners · Pasta with meat sauce$/);
});

test("Neon 6: tomorrow inside a sentence is in small letters: the list, the shopping day, a thing's use-by and its new printed date", async () => {
  const list = await os.page("kitchen", { path: "list" });
  assert.match(list.sub!, /^Shopping tomorrow · /);
  assert.equal((await os.page("kitchen", { path: "list/day" })).sub, "Now tomorrow");
  const first = await os.page("kitchen");
  assert.match(first.sub!, /^Shopping tomorrow$/);
  assert.ok(blocksOf(first, "section").some((s) => s.count === "Shopping tomorrow"), "a week's line too");
  const milk = store().house.find((h: any) => h.name === "Whole milk" && !h.gone);
  const page = await os.page("kitchen", { path: `house/item/${milk.id}` });
  const useBy = blocksOf(page, "fields").flatMap((f: any) => f.items).find((f: any) => f.label === "Use by");
  assert.equal(useBy.value, "about tomorrow (a guess)");
  const v = (await os.owner.get("/os/api/family/kitchen")).data, tomorrow = (await import("../src/lib/family.ts")).addDays(v.today, 1);
  const date = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => /printed date/.test(a.label))!;
  const said = await os.page("kitchen", { path: `house/item/${milk.id}`, act: { id: date.id, text: `${MONTHS[Number(tomorrow.slice(5, 7)) - 1]} ${Number(tomorrow.slice(8))}` } });
  assert.equal(said.say, "Whole milk: use by tomorrow.");
});

test("Astra 10: something added to the list from the phone is named back as the list keeps it, invisible characters out", async () => {
  const list = await os.page("kitchen", { path: "list" });
  const add = blocksOf(list, "buttons").flatMap((b) => b.actions).find((a) => a.id.startsWith("listadd~"))!;
  const r = await os.page("kitchen", { path: "list", act: { id: add.id, text: "Dish​ soap﻿" } });
  assert.equal(r.say, "Dish soap: on the list.");
});
