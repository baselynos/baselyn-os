// The Kitchen phone page's drawn half (server/app-line/pages/kitchen.ts, 2026-12-29; docs/FAMILY-KITCHEN.md "The places,
// drawn"): what an app that draws the kitchen is handed for a place, one thing and a scan (`data`, `form.drawn`), and
// the presses behind the slider and the stickers: How full in one press with its steps, no date on it, which picture
// stands on the shelf, this one or another one. An app that doesn't draw it gets the page as before. Throwaway OSes with
// a made-up family's kitchen (test/phone-pages/kitchen.ts); its one cut-out is drawn on the spot. Nothing here is real.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { addDays, dayOf } from "../src/lib/family.ts";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { copyDemo, demo, TZ } from "./phone-pages/kitchen.ts";

const MILK = "0012345678905", CAN = ["data", "choose", "details", "scan", "slide"];
let os: Phone, copy: Phone, cut: Buffer;
const withCut = (d: typeof demo) => ({ ...d, async seed(box: any) {
  await d.seed!(box);
  const pic = await sharp({ create: { width: 320, height: 320, channels: 3, background: "#f4f1ea" } }).webp({ quality: 70 }).toBuffer();
  for (const [dir, b] of [["kitchen-pics", pic], ["kitchen-cuts", cut]] as const) { mkdirSync(join(box.dir, "data", dir), { recursive: true, mode: 0o700 }); writeFileSync(join(box.dir, "data", dir, `${MILK}.webp`), b, { mode: 0o600 }); }
} });
before(async () => {
  cut = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="160" height="320"><rect x="50" width="60" height="50" fill="#fff"/><rect y="50" width="160" height="270" rx="12" fill="#3366cc"/></svg>`)).webp({ quality: 82 }).toBuffer();
  [os, copy] = await Promise.all([phone(withCut(demo)), phone(withCut(copyDemo))]);
});
after(async () => { await Promise.all([os?.stop(), copy?.stop()]); });
const today = () => dayOf(Date.now(), TZ);
const thing = (name: string) => JSON.parse(readFileSync(join(os.box.dir, "data", "kitchen.json"), "utf8")).house.find((h: any) => h.name === name && !h.gone);
const at = (path: string, act?: object, can = CAN, p = os) => p.page("kitchen", { path, can, ...(act ? { act } : {}) } as any) as Promise<any>;
const standing = async (name: string, p = os) => { const page = await at("house/fridge", undefined, CAN, p), row = blocksOf(page, "row").find((r) => r.title === name)!; return { row, s: page.data.stand.find((x: any) => x.id === row.id) }; };
const actionsOf = (page: any) => page.blocks.flatMap((b: any) => (b.kind === "buttons" ? b.actions : []));
const refused = (run: Promise<unknown>, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === "failed" && (!say || say.test(error.message)));

test("a place says how full each bottle is, its day sticker and its own cut-out; the picture opens from the page's own bytes", async () => {
  for (const p of [os, copy]) {
    const { s } = await standing("Whole milk", p);
    assert.deepEqual([s.art, s.fill.at, s.fill.color], ["milk", "half", "#0e5ac3"]);
    assert.ok(s.cut && s.cut.wide > 0 && s.cut.wide < s.cut.tall && s.cut.from < s.cut.to, JSON.stringify(s.cut));
    const got = await p.open(s.cut.file) as any;
    assert.ok(got.ok && (await p.pull(got.r.view.transfer)).equals(cut));
    const juice = (await standing("Orange juice", p)).s;
    assert.deepEqual([juice.fill.at, juice.soon, juice.day.tone], ["quarter", true, "amber"]);
    assert.match(juice.day.say, /^[A-Z][a-z]{2} \d{1,2}$/, "a date typed off the package is the date on its sticker");
    const peppers = (await standing("Bell peppers", p)).s;
    assert.deepEqual([peppers.day, peppers.n, peppers.fill, peppers.good], [{ say: "2", tone: "amber" }, 3, undefined, "About 2 days"], "no date on it: about how many days");
    const ketchup = (await standing("Ketchup", p)).s;
    assert.deepEqual([ketchup.door, ketchup.shelf, ketchup.day, ketchup.fill.at], [true, 1, undefined, "low"], "good for months: no sticker, so the door stays quiet");
  }
});

test("How full: one press with its steps, on the row and on the thing's page; three quarters is a step of its own", async () => {
  const { row } = await standing("Whole milk");
  const fill = row.actions!.find((a) => a.id === "fill")! as any;
  assert.deepEqual([fill.label, fill.choose.value, fill.choose.options.map((o: any) => o.label)], ["How full", "half", ["Full", "Three quarters", "Half", "Quarter", "Almost empty", "Empty"]]);
  const done = await at("house/fridge", { id: "fill", row: row.id, text: "most" });
  assert.deepEqual([thing("Whole milk").level, thing("Whole milk").most], ["full", true]);
  assert.match(done.say, /^Whole milk: three quarters/);
  assert.equal((await standing("Whole milk")).s.fill.at, "most");
  await refused(at("house/fridge", { id: "fill", row: row.id, text: "half" }));
  await refused(at("house/fridge", { id: "fill", row: (await standing("Whole milk")).row.id, text: "brimming" }));
  // on its own page: the one press for an app that shows steps to pick from, a button for each in one that can't
  const m = thing("Whole milk"), page = await at(`house/item/${m.id}`);
  assert.equal(actionsOf(page)[0].id, `fill~${m.id}~${m.rev}`);
  assert.deepEqual([page.data.scene, page.data.name, page.data.fill.at, page.data.date.typed], ["thing", "Whole milk", "most", false]);
  const plain = await at(`house/item/${m.id}`, undefined, ["scan"]);
  assert.equal(plain.data, undefined);
  assert.deepEqual(actionsOf(plain).slice(0, 6).map((a: any) => a.label), ["Full", "Three quarters", "Half", "Quarter", "Almost empty", "Empty"]);
  await at(`house/item/${m.id}`, { id: `fill~${m.id}~${m.rev}`, text: "half" });
  assert.deepEqual([thing("Whole milk").level, thing("Whole milk").most], ["half", undefined]);
});

test("a single bottle that was only counted shows full, and is kept by how full it is once someone says it's less", async () => {
  const add = await os.owner.post("/os/api/family/kitchen/do", { kind: "house.add", name: "Honey mustard", place: "fridge", how: "count", count: "1" });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  const { row, s } = await standing("Honey mustard");
  assert.deepEqual([s.fill.at, s.door], ["full", true]);
  const same = await at("house/fridge", { id: "fill", row: row.id, text: "full" });
  assert.equal(same.say, "Honey mustard: full.");
  assert.equal(thing("Honey mustard").how, "count", "said full: nothing to change");
  const done = await at("house/fridge", { id: "fill", row: row.id, text: "low" });
  assert.equal(done.say, "Honey mustard: almost empty.");
  assert.deepEqual([thing("Honey mustard").how, thing("Honey mustard").level], ["level", "low"]);
  // something that isn't used a bit at a time has no such press
  assert.ok(!(await standing("Lettuce")).row.actions!.some((a) => a.id === "fill"));
  await refused(at("house/fridge", { id: "fill", row: (await standing("Lettuce")).row.id, text: "half" }));
});

test("no date on it: about how long, in a person's own words, is the sticker's days; never a printed date", async () => {
  const h = thing("Honey mustard"), page = await at(`house/item/${h.id}`), lasts = actionsOf(page).find((a: any) => a.id.startsWith("lasts~"));
  assert.equal(lasts.label, "No date on it");
  const done = await at(`house/item/${h.id}`, { id: lasts.id, text: "5" });
  assert.equal(done.say, "Honey mustard: good for about 5 days.");
  const now = thing("Honey mustard");
  assert.deepEqual([now.useBy, now.dated], [addDays(today(), 5), "guess"]);
  assert.deepEqual((await standing("Honey mustard")).s.day, { say: "5", tone: "green" });
  await refused(at(`house/item/${h.id}`, { id: `lasts~${now.id}~${now.rev}`, text: "11" }));
  assert.equal(actionsOf(await at(`house/item/${h.id}`, undefined, ["scan"])).some((a: any) => a.id.startsWith("lasts~")), false, "an app that can't show steps isn't offered it");
});

test("the plain picture or its own: offered only where there are two, and it's the barcode's, so every one of them", async () => {
  const m = thing("Whole milk"), look = (page: any) => actionsOf(page).find((a: any) => a.id.startsWith("look~"));
  const a = look(await at(`house/item/${m.id}`));
  assert.equal(a.label, "Use the plain picture");
  const done = await at(`house/item/${m.id}`, { id: a.id });
  assert.equal(done.say, "Whole milk: the plain picture is on the shelf now.");
  assert.equal((await standing("Whole milk")).s.cut, undefined);
  const b = look(await at(`house/item/${m.id}`));
  assert.equal(b.label, "Use its own picture");
  await at(`house/item/${m.id}`, { id: b.id });
  assert.ok((await standing("Whole milk")).s.cut);
  const l = thing("Lettuce");
  assert.equal(look(await at(`house/item/${l.id}`)), undefined);
});

test("a scan can give it the plain picture there and then; it's asked only while its own is the one shown", async () => {
  const f = (await at("house/fridge", { id: "scan", text: MILK })).form, h = thing("Whole milk");
  const ok = await at("house/fridge", { id: f.act, row: f.row, fields: Object.fromEntries([...f.fields.map((x: any) => [x.key, x.value ?? ""]), ["look", "plain"]]) });
  assert.match(ok.say, /: saved\. Ready for the next one\.$/);
  assert.equal((await standing("Whole milk")).s.cut, undefined);
  assert.equal(thing("Whole milk").level, h.level, "nothing else changed");
  // (from another page: the same scan again a moment later gets the first one's own answer)
  const g = (await at("house/freezer", { id: "scan", text: MILK })).form;
  assert.deepEqual([g.drawn.cut, g.fields.some((x: any) => x.key === "look")], [undefined, false]);
  const back = actionsOf(await at(`house/item/${thing("Whole milk").id}`)).find((a: any) => a.id.startsWith("look~"));
  await at(`house/item/${thing("Whole milk").id}`, { id: back.id });
  assert.ok((await standing("Whole milk")).s.cut);
});

test("a scan: the drawing's own facts come with the form, for an app that draws it; this one or another one", async () => {
  const milk = await at("house/fridge", { id: "scan", text: MILK }), f = milk.form, d = f.drawn;
  assert.deepEqual([d.v, d.name, d.place, d.art, d.fill.at, !!d.cut, d.date.today], [1, "Whole milk", "Fridge", "milk", "half", true, today()]);
  assert.deepEqual(f.fields.map((x: any) => x.key), ["name", "look", "which", "level", "useBy", "place", "note"]);
  assert.equal(d.bin, undefined, "milk stands on a shelf, not in the door");
  // (from another page, as above)
  const old = (await at("house", { id: "scan", text: MILK }, ["scan", "details"])).form;
  assert.deepEqual([old.drawn, old.fields.some((x: any) => x.key === "look")], [undefined, false], "never to one that doesn't say data");
  // this one: three quarters now, and good for about six days
  const ok = await at("house/fridge", { id: f.act, row: f.row, fields: { name: "Whole milk", which: "this", level: "most", useBy: "about 6 days", place: "fridge", note: "" } });
  assert.match(ok.say, /^Whole milk: saved/);
  const now = thing("Whole milk");
  assert.deepEqual([now.level, now.most, now.useBy, now.dated], ["full", true, addDays(today(), 6), "guess"]);
  // another one: a second carton beside it, the first as it was
  const g = (await at("house/fridge", { id: "scan", text: MILK })).form;
  const two = await at("house/fridge", { id: g.act, row: g.row, fields: { name: "Whole milk", look: "plain", which: "another", level: "most", useBy: "", place: "fridge", note: "" } });
  assert.equal(two.say, "Whole milk: another one added. Ready for the next one.");
  const page = await at("house/fridge"), milks = blocksOf(page, "row").filter((r) => r.title === "Whole milk");
  assert.equal(milks.length, 2);
  const s = milks.map((r) => page.data.stand.find((x: any) => x.id === r.id));
  assert.deepEqual([s[0].fill.at, s[1].fill.at, s[1].like], ["most", "full", s[0].id], "one stack, the open one in front");
  assert.equal(thing("Whole milk").rev, now.rev);
  assert.equal(JSON.parse(readFileSync(join(os.box.dir, "data", "kitchen.json"), "utf8")).codes[MILK].look, "plain", "and the plain picture, asked with it, in the same change");
});

test("the same bottle scanned again is a scan of its own: saved with nothing changed the first time, what's said the second time is kept", async () => {
  const code = "0074312345685", first = (await at("house/pantry", { id: "scan", text: code })).form;
  await at("house/pantry", { id: first.act, row: first.row, fields: { name: "Lantern syrup", how: "level", count: "1", level: "half", useBy: "", place: "pantry", note: "" } });
  const said = (f: any, more: object = {}) => ({ id: f.act, row: f.row, fields: { ...Object.fromEntries(f.fields.map((x: any) => [x.key, x.value ?? ""])), ...more } });
  const f = (await at("house/pantry", { id: "scan", text: code })).form;
  assert.match((await at("house/pantry", said(f))).say, /nothing changed/);
  assert.match((await at("house/pantry", said(f))).say, /nothing changed/, "the same Confirm again: its one answer");
  await refused(at("house/pantry", said(f, { level: "low" })));
  const g = (await at("house/pantry", { id: "scan", text: code })).form;
  assert.notEqual(g.row, f.row, "a form of its own");
  assert.match((await at("house/pantry", said(f))).say, /nothing changed/, "the first Confirm sent once more, its answer lost: still its own answer");
  assert.match((await at("house/pantry", said(g, { level: "low" }))).say, /: saved/);
  assert.equal(thing("Lantern syrup").level, "low");
});

test("a barcode nobody has named: the form draws a plain jar and says full until told less; what's said is what's saved", async () => {
  const f = (await at("house/fridge", { id: "scan", text: "0074312345678" })).form, d = f.drawn;
  assert.deepEqual([d.name, d.art, d.fill.at, d.cut, d.date.typed], [undefined, "jar", "full", undefined, false]);
  await at("house/fridge", { id: f.act, row: f.row, fields: { name: "Lantern relish", how: "level", count: "1", level: "most", useBy: "today", place: "fridge", note: "" } });
  const h = thing("Lantern relish");
  assert.deepEqual([h.how, h.level, h.most, h.useBy, h.dated], ["level", "full", true, today(), "guess"]);
  assert.deepEqual((await standing("Lantern relish")).s.day, { say: "Today", tone: "red" });
});

test("a family copy: how full and about how long go to the owner's OS as the same changes its own page makes", async () => {
  // (the demo's owner is an OS from before the slider: it's told so, and nothing is kept that couldn't be sent)
  const { row } = await standing("Whole milk", copy);
  await refused(at("house/fridge", { id: "fill", row: row.id, text: "most" }, CAN, copy), /needs its update/);
  const done = await at("house/fridge", { id: "fill", row: row.id, text: "low" }, CAN, copy);
  assert.match(done.say, /^Whole milk: almost empty/);
  assert.equal((await standing("Whole milk", copy)).s.fill.at, "low");
  const queue = JSON.parse(readFileSync(join(copy.box.dir, "data", "family-copy.json"), "utf8")).changes.filter((c: any) => c.kind === "kitchen");
  assert.deepEqual(queue.map((c: any) => [c.action.kind, c.action.level]), [["house.level", "low"]]);
});
