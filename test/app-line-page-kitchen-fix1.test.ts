// The Kitchen phone page (server/app-line/pages/kitchen.ts), for the fix pass, against a throwaway OS with a made-up
// family's kitchen (test/phone-pages/kitchen.ts): every press names what it was drawn for (the clean-out card the
// thing's version, Trip done the list's own token), "Have it" rows aren't rows to tick and aren't counted, the printed
// date box is filled with words it takes back, days in a sentence read as words, the "other" place in plain English,
// and typed words sent twice add once only when the first went through. Nothing here is real.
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
const thing = (name: string) => store().house.find((h: any) => h.name === name && !h.gone);
const refused = (run: Promise<unknown>, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === "failed" && (!say || say.test(error.message)));
const osDo = async (a: unknown) => { const r = await os.owner.post("/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

test("a clean-out card names the thing's version: an old answer after someone changed it is refused", async () => {
  const page = await os.page("kitchen", { path: "cleanout" });
  const card = blocksOf(page, "card").find((c) => c.title === "Orange juice")!;
  assert.ok(card, page.blocks.map((b: any) => b.title).join(", "));
  const oj = thing("Orange juice");
  await osDo({ kind: "house.level", id: oj.id, level: "full", rev: oj.rev });
  await refused(os.page("kitchen", { path: "cleanout", act: { id: "tossed", row: card.id! } }));
  assert.equal(thing("Orange juice").level, "full", "not tossed");
  // the card as it stands now goes through
  const fresh = blocksOf(await os.page("kitchen", { path: "cleanout" }), "card").find((c) => c.title === "Orange juice")!;
  const ok = await os.page("kitchen", { path: "cleanout", act: { id: "good", row: fresh.id! } });
  assert.equal(ok.say, "Orange juice: still good.");
});

test("Have it rows aren't rows to tick, and the List tab and the store counts leave them out", async () => {
  const v = (await os.owner.get("/os/api/family/kitchen")).data;
  const have = v.shop.items.filter((i: any) => i.have);
  assert.ok(have.length, "the made-up kitchen has some");
  const list = await os.page("kitchen", { path: "list" });
  const rows = blocksOf(list, "row");
  for (const h of have) {
    const r = rows.find((x) => x.title === h.name)!;
    assert.ok(!r.lead || !("check" in r.lead), `${h.name} has no tick box`);
    assert.deepEqual(r.actions?.map((a) => a.label), ["Buy anyway"]);
  }
  const tab = list.tabs!.find((t) => t.label === "List")!;
  assert.equal(tab.count, v.shop.items.filter((i: any) => !i.checked && !i.have).length);
});

test("one thing's page: the printed date box is filled with words it takes back, the level shows by its look, the other place in plain words", async () => {
  const milk = thing("Whole milk");
  await osDo({ kind: "house.change", id: milk.id, rev: milk.rev, useBy: store().weeks.at(-1).start });
  const page = await os.page("kitchen", { path: `house/item/${milk.id}` });
  const date = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => /printed date/.test(a.label))!;
  const shown = date.ask!.value!;
  assert.doesNotMatch(shown, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|Today|Tomorrow/, "a date as a box prints it");
  const r = await os.page("kitchen", { path: `house/item/${milk.id}`, act: { id: date.id, text: shown } });
  assert.match(r.say!, /use by/);
  const again = await os.page("kitchen", { path: `house/item/${milk.id}` });
  const levels = blocksOf(again, "buttons")[0].actions;
  assert.ok(!levels.some((a) => /^Now:/.test(a.label)), levels.map((a) => a.label).join(", "));
  assert.deepEqual(levels.filter((a) => a.look === "yellow").map((a) => a.label), ["Half"]);
  const moves = blocksOf(again, "buttons").flatMap((b) => b.actions).filter((a) => a.id.startsWith("move~")).map((a) => a.label);
  assert.ok(moves.includes("Somewhere else") && !moves.some((m) => /the other/.test(m)), moves.join(", "));
});

test("days inside a sentence are words in small letters: past its date (yesterday)", async () => {
  const house = await os.page("kitchen", { path: "house" });
  assert.equal(blocksOf(house, "row").find((r) => r.id === "place-fridge")!.sub, "Lettuce: past its date (yesterday)");
  assert.ok(!wordsOf(house).some((w) => /on your OS|this OS/.test(w)));
});

test("typed words sent twice add once, but only once the first went through: a refused add is tried again", async () => {
  const before = store().house.filter((h: any) => !h.gone).length;
  const page = await os.page("kitchen", { path: "house" });
  const add = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.id === "add")!;
  // (only control and direction characters: nothing is left of the name once it's cleaned, so it's refused)
  await refused(os.page("kitchen", { path: "house", act: { id: add.id, text: "‮⁦" } }), /Say what it is/);
  await refused(os.page("kitchen", { path: "house", act: { id: add.id, text: "‮⁦" } }), /Say what it is/);
  assert.equal(store().house.filter((h: any) => !h.gone).length, before);
  const ok = await os.page("kitchen", { path: "house", act: { id: add.id, text: "Yogurt 4" } });
  const again = await os.page("kitchen", { path: "house", act: { id: add.id, text: "Yogurt 4" } });
  assert.equal(again.say, ok.say);
  assert.equal(store().house.filter((h: any) => h.name === "Yogurt" && !h.gone).length, 1, "once");
});

test("the small add: on the phone's list, add something by name, and pick the shopping day", async () => {
  const list = await os.page("kitchen", { path: "list" });
  const add = blocksOf(list, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Add to the list")!;
  assert.ok(add?.ask, "a typed way to add");
  const r = await os.page("kitchen", { path: "list", act: { id: add.id, text: "Dish soap" } });
  assert.equal(r.say, "Dish soap: on the list.");
  assert.ok(blocksOf(r, "row").some((x) => x.title === "Dish soap"));
  const v = (await os.owner.get("/os/api/family/kitchen")).data;
  const day = blocksOf(list, "row").find((x) => /^Shopping day/.test(x.title))!;
  const path = day.open && "path" in day.open ? day.open.path : "";
  const days = await os.page("kitchen", { path });
  const pick = blocksOf(days, "row").find((x) => !(x.lead as any)?.check)!;
  const done = await os.page("kitchen", { path, act: { id: "shopday", row: pick.id!, on: true } });
  assert.match(done.say!, /Shopping day set/);
  assert.notEqual((await os.owner.get("/os/api/family/kitchen")).data.shop.day, v.shop.day);
});

test("Trip done names the list as the page showed it: a different basket with the same total is refused", async () => {
  const list = await os.page("kitchen", { path: "list" });
  const trip = list.actions!.find((a) => a.label === "Trip done")!;
  // someone adds a $0 thing: the total is the same, the list isn't
  const v = (await os.owner.get("/os/api/family/kitchen")).data;
  await osDo({ kind: "list.add", week: v.shop.week, name: "Coupons" });
  await refused(os.page("kitchen", { path: "list", act: { id: trip.id, text: "" } }), /changed/);
  assert.equal(store().weeks.find((w: any) => w.id === v.shop.week).trip, null);
  const now = (await os.page("kitchen", { path: "list" })).actions!.find((a) => a.label === "Trip done")!;
  assert.equal((await os.page("kitchen", { path: "list", act: { id: now.id, text: "" } })).say, "Trip done.");
});

test("scans as the app (build 7) sends them: a 12-digit upca and its 13-digit ean13 are one product; an 8-digit upce is expanded; refusals are one short line", async () => {
  const fridge = "house/fridge", scan = (text: string, format: string) => os.page("kitchen", { path: fridge, can: ["scan"], act: { id: "scan", text, format } as any });
  const n = (code: string) => store().house.filter((h: any) => h.code === code && !h.gone).reduce((k: number, h: any) => k + h.count, 0);
  // the made-up milk's barcode: 012345678905 (UPC-A) is 0012345678905 (EAN-13); it's kept by level, so a scan opens it
  const a = await scan("012345678905", "upca");
  assert.match(a.say!, /^Whole milk is here/);
  // a parked new one, by its UPC-E, then the same product by its UPC-A: one product
  const e = await scan("04252614", "upce");
  assert.match(e.say!, /^New one\./);
  assert.ok(store().unnamed.some((u: any) => u.code === "0042100005264"), "kept as the product it is");
  const again = await scan("042100005264", "upca");
  assert.equal(again.say, e.say, "the same product a moment later: the same scan");
  assert.equal(store().unnamed.filter((u: any) => u.code === "0042100005264").length, 1);
  assert.equal(n("0042100005264"), 0);
  // a wrong check digit: one short plain line, no digits
  await refused(scan("04252615", "upce"), /^Those numbers don't add up to a barcode\. Check them and try again\.$/);
  // a full waiting list: one short plain line
  const s = store();
  const right = (stem: string) => { for (let d = 0; d < 10; d++) { const c = stem + d, x = [...c].map(Number), k = x.pop()!; const sum = x.reverse().reduce((m, v, i) => m + v * (i % 2 ? 1 : 3), 0); if ((10 - (sum % 10)) % 10 === k) return c; } throw new Error("none"); };
  for (let i = s.unnamed.length; i < 40; i++) await os.owner.post("/os/api/family/kitchen/do", { kind: "scan", code: right(`5${String(i).padStart(11, "0")}`), park: true });
  await refused(scan(right("599999999999"), "ean13"), /^40 things are waiting for a name\. Name one on the Kitchen page first\.$/);
});
