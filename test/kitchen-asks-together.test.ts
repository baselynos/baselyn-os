// Family → Kitchen, the shopping list by asking (server/kitchen-asks.ts), in this process, for what only shows between
// two asks or two saves (review of 2026-12-29): one ask is one change, saved once and whole.
// - Two at once, or one beside a press on the screen: what each answer says is what the list is.
// - A save that fails changes nothing, however much was asked; an ask that changes nothing writes nothing.
// - Two names Kitchen can't tell apart ("牛奶", "米") are refused by name, never taken for each other.
// Everything here is made up.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { configure, sandbox, useSandbox } from "./helpers.ts";
import type { Action } from "../src/lib/kitchen.ts";

const box = await sandbox();
configure(box, (c) => { c.family = { kitchen: true }; c.jot = { timezone: "America/Los_Angeles" }; });
process.env.BWOS_USERS = `kira:family:kira-family-token-${"f".repeat(24)}`;
useSandbox(box);
const K = await import("../server/kitchen.ts");
const { asked } = await import("../server/kitchen-asks.ts");
const FILE = join(box.dir, "data", "kitchen.json"), TMP = `${FILE}.${process.pid}.tmp`;
const list = async () => (await K.read()).shop!.items;
const names = async () => (await list()).map((x) => x.name).sort();
let saves = 0;
K.onChange(() => { saves++; });
after(() => rmSync(box.dir, { recursive: true, force: true }));
beforeEach(() => { rmSync(FILE, { force: true }); rmSync(TMP, { recursive: true, force: true }); });

test("a name Kitchen can't tell from another is refused, and nothing else comes off or goes on for it", async () => {
  const shop = (await K.read()).shop!;
  await K.act({ kind: "list.add", week: shop.week, name: "牛奶" } as Action, K.OWNER_WHO);
  const r = await asked({ for: "bruce", add: ["米", "Rice", "Jalapeños"], remove: ["米", "молоко"] });
  assert.deepEqual([r.added, r.already, r.removed, r.refused.map((x) => x.name)], [["Rice", "Jalapeños"], [], [], ["米", "молоко", "米"]]);
  assert.match(r.refused[0].why, /can't tell that name/);
  assert.deepEqual(await names(), ["Jalapeños", "Rice", "牛奶"]);
  // a name on the list that's half in another alphabet is never taken for the plain one, and hides none of the ask
  await K.act({ kind: "list.add", week: shop.week, name: "米 Milk" } as Action, K.OWNER_WHO);
  const m = await asked({ for: "bruce", add: ["Milk"], remove: ["Milk", "米 Rice", "Rice"] });
  assert.deepEqual([m.added, m.already, m.removed, m.refused.map((x) => x.name)], [[], [], ["Rice"], ["Milk", "米 Rice", "Milk"]]);
  assert.deepEqual(await names(), ["Jalapeños", "牛奶", "米 Milk"]);
});

test("something that would still be on the list isn't said to be off it", async () => {
  await asked({ for: "bruce", add: ["Tortillas", "Eggs"] });
  const v = await K.read(), shop = v.shop!;
  await K.act({ kind: "dish.add", dish: { name: "Tacos", methods: ["stove"], ingredients: [{ name: "Tortillas", store: "", price: 3 }] } } as unknown as Action, K.OWNER_WHO);
  await K.act({ kind: "day.set", day: shop.day, dinner: { kind: "dish", dish: (await K.read()).dishes[0].id } } as unknown as Action, K.OWNER_WHO);
  // eggs: ticked, asked for again, then unticked, so there are two
  const eggs = (await list()).find((x) => x.name === "Eggs")!;
  await K.act({ kind: "list.check", week: shop.week, key: eggs.key, done: true } as Action, K.OWNER_WHO);
  await asked({ for: "bruce", add: ["Eggs"] });
  const ticked = (await list()).find((x) => x.key === eggs.key)!;
  await K.act({ kind: "list.check", week: shop.week, key: eggs.key, done: false, tick: ticked.tick } as unknown as Action, K.OWNER_WHO);
  const before = await names();
  assert.equal(before.filter((n) => n === "Eggs").length, 2);
  const r = await asked({ for: "bruce", remove: ["Tortillas", "Eggs"] });
  assert.deepEqual([r.removed, r.refused.map((x) => x.name)], [[], ["Tortillas", "Eggs"]]);
  assert.match(r.refused[0].why, /for a dinner/);
  assert.match(r.refused[1].why, /more than once/);
  assert.deepEqual(await names(), before);
});

test("two asks at once: each answer is what the list was when it ran", async () => {
  await asked({ for: "bruce", add: ["Milk"] });
  const [a, b] = await Promise.all([asked({ for: "bruce", remove: ["Milk"] }), asked({ for: "kira", add: ["Milk"], remove: ["Milk"] })]);
  assert.deepEqual([a.removed, b.already, b.added], [["Milk"], [], ["Milk"]]);
  assert.deepEqual(await names(), ["Milk"]);
});

test("beside a press on the screen: \"it's there already\" was true when the ask ran", async () => {
  await asked({ for: "bruce", add: ["Milk"] });
  const shop = (await K.read()).shop!, milk = shop.items.find((x) => x.name === "Milk")!;
  const [r, press] = await Promise.all([asked({ for: "kira", add: ["Milk", "Bread"] }), K.act({ kind: "list.remove", week: shop.week, id: milk.id! } as Action, K.OWNER_WHO)]);
  // one of them ran first, whole: the ask (Milk was there, and the press sees Bread too) or the press (Milk goes on again)
  const askFirst = press.view.shop!.items.some((x) => x.name === "Bread");
  assert.deepEqual([r.already, r.added], askFirst ? [["Milk"], ["Bread"]] : [[], ["Milk", "Bread"]]);
  assert.deepEqual(await names(), askFirst ? ["Bread"] : ["Bread", "Milk"]);
});

test("one ask is one save, and a save that fails changes nothing", async () => {
  await asked({ for: "bruce", add: [{ name: "Peaches", amount: "2" }, "Bread"] });
  const was = readFileSync(FILE, "utf8");
  mkdirSync(TMP); // the file it writes first can't be written
  await assert.rejects(asked({ for: "bruce", remove: ["Peaches"], add: [{ name: "Peaches", amount: "6" }] }), (e: any) => e.code === 503);
  assert.equal(readFileSync(FILE, "utf8"), was);
  rmSync(TMP, { recursive: true });
  saves = 0;
  const r = await asked({ for: "bruce", remove: ["Peaches", "Bread"], add: [{ name: "Peaches", amount: "6" }, "Milk"] });
  assert.deepEqual([r.removed, r.added, saves], [["Peaches", "Bread"], ["Peaches", "Milk"], 1]);
  assert.equal((await list()).find((x) => x.name === "Peaches")!.amount, "6");
});

test("an ask that changes nothing writes nothing, a kitchen nobody opened yet included", async () => {
  assert.equal((await asked({ for: "bruce", remove: ["Jam"] })).refused.length, 1);
  assert.ok(!existsSync(FILE));
  await asked({ for: "bruce", add: ["Milk"] });
  const was = readFileSync(FILE, "utf8");
  assert.deepEqual((await asked({ for: "kira", add: ["milk"], remove: ["Jam"] })).already, ["Milk"]);
  assert.equal(readFileSync(FILE, "utf8"), was);
});
