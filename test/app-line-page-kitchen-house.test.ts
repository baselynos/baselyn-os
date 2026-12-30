// The Kitchen phone page's house (server/app-line/pages/kitchen.ts, round two) against throwaway OSes with a made-up
// family's kitchen (test/phone-pages/kitchen.ts): the house by place, use soon, one thing's page with how full it is in
// six steps, used up and its Undo, adding by name or description, the printed date, and barcodes: the scan button only for
// an app that says it draws one (build 6 gets the typed way in), each code its own short line, the same code twice
// from the camera done once, a new one kept to be named. Every page checked by the app's own rules. Nothing here is real.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { problems } from "./phone-pages/check.ts";
import { copyDemo, demo, TZ } from "./phone-pages/kitchen.ts";
import { dayOf } from "../src/lib/family.ts";
import { printedDate } from "../server/app-line/pages/kitchen.ts";

let os: Phone, copy: Phone;
before(async () => { [os, copy] = await Promise.all([phone(demo), phone(copyDemo)]); });
after(async () => { await Promise.all([os?.stop(), copy?.stop()]); });
const CAN = ["scan"];
const store = () => JSON.parse(readFileSync(join(os.box.dir, "data", "kitchen.json"), "utf8"));
const thing = (name: string) => store().house.find((h: any) => h.name === name && !h.gone);
const refused = (run: Promise<unknown>, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === "failed" && (!say || say.test(error.message)));
/** What a person reads: no dates as codes, no ids, no barcodes, no raw states. And the app draws it whole. */
const plain = (page: any) => {
  assert.deepEqual(problems(page), [], "the app draws it whole");
  const shown = wordsOf({ ...page, blocks: page.blocks.map((b: any) => ({ ...b, id: undefined, act: undefined, open: undefined, actions: b.actions?.map((a: any) => ({ ...a, id: undefined })), lead: undefined })), tabs: page.tabs?.map((t: any) => t.label), actions: page.actions?.map((a: any) => a.label) });
  for (const line of shown) assert.doesNotMatch(line, /\d{4}-\d\d-\d\d|\b[0-9a-f]{10}\b|\b\d{8,14}\b|\berror\b|undefined|null|NaN|\bhouse\.|_/i, line);
};

test("the house page: an app that draws a scan button gets one; build 6 gets the typed way in, and nothing it can't draw", async () => {
  const old = await os.page("kitchen", { path: "house" });
  assert.ok(!old.blocks.some((b) => b.kind === ("scan" as string)), "build 6 says nothing: no scan block");
  const ways = blocksOf(old, "buttons")[0].actions.map((a) => [a.id, a.label]);
  assert.deepEqual(ways, [["code", "Type a barcode"], ["add", "Add something"], ["describe", "Describe something"]]);
  plain(old);
  const now = await os.page("kitchen", { path: "house", can: CAN });
  const sc = now.blocks.find((b) => b.kind === ("scan" as string)) as any;
  assert.deepEqual(sc, { kind: "scan", act: "scan", label: "Scan barcodes", hint: "Point the camera at a barcode. Each one is counted or added, one after another." });
  plain(now);
  // what goes bad first is on top; a place's line says what in it goes bad first, plainly when it's past
  assert.equal(blocksOf(now, "section")[0].label, "Use Soon");
  assert.equal(blocksOf(now, "row").find((r) => r.id === "place-fridge")!.sub, "Lettuce: past its date (yesterday)");
  assert.ok(blocksOf(now, "row").some((r) => r.title === "Broccoli" && /use by about/.test(r.sub!)));
});

test("a place and one thing: rows to press and hold, how full in six steps, a stale press refused", async () => {
  const fridge = await os.page("kitchen", { path: "house/fridge", can: CAN });
  plain(fridge);
  assert.equal((fridge.blocks.find((b) => b.kind === ("scan" as string)) as any).label, "Scan into the fridge");
  const milkRow = blocksOf(fridge, "row").find((r) => r.title === "Whole milk")!;
  assert.deepEqual([milkRow.value, milkRow.actions!.map((a) => a.label)], ["Half", ["Used up", "Rename", "Move to the freezer", "Move to the pantry", "Move to somewhere else", "Thrown out"]], "round three: Used up, then Rename and Move to… as a buffer, Thrown out last");
  const milk = thing("Whole milk");
  const page = await os.page("kitchen", { path: milkRow.open && "path" in milkRow.open ? milkRow.open.path : "" });
  plain(page);
  const levels = blocksOf(page, "buttons")[0].actions;
  assert.deepEqual(levels.map((a) => [a.label, a.look ?? ""]), [["Full", ""], ["Three quarters", ""], ["Half", "yellow"], ["Quarter", ""], ["Almost empty", ""], ["Empty", ""]], "the level it's at now is the yellow one");
  const quarter = levels.find((a) => a.label === "Quarter")!;
  const set = await os.page("kitchen", { path: `house/item/${milk.id}`, act: { id: quarter.id } });
  assert.equal(set.say, "Whole milk: quarter.");
  assert.equal(thing("Whole milk").level, "quarter");
  // the same press again, from the page as it was: it names the version it showed, so it's refused, nothing done
  await refused(os.page("kitchen", { path: `house/item/${milk.id}`, act: { id: quarter.id } }), /changed since you opened it|no longer there/);
  // a counted thing: One more on a long press, by the version the row showed
  const pantry = await os.page("kitchen", { path: "house/pantry" });
  const beans = blocksOf(pantry, "row").find((r) => r.title === "Kidney beans")!;
  assert.equal(beans.value, "4");
  const more = await os.page("kitchen", { path: "house/pantry", act: { id: "more", row: beans.id! } });
  assert.equal(more.say, "Kidney beans, 5 now. In the pantry.");
  await refused(os.page("kitchen", { path: "house/pantry", act: { id: "more", row: beans.id! } }));
  assert.equal(thing("Kidney beans").count, 5, "once");
});

test("the camera: each code its own line; the same code again a moment later done once; a new one kept to be named", async () => {
  // a counted thing the house knows
  const one = await os.page("kitchen", { path: "house/pantry", can: CAN, act: { id: "scan", text: "0036000291452" } });
  assert.equal(one.say, "Spaghetti, one more. In the pantry.");
  const again = await os.page("kitchen", { path: "house/pantry", can: CAN, act: { id: "scan", text: "0036000291452" } });
  assert.equal(again.say, "Spaghetti, one more. In the pantry.");
  assert.equal(thing("Spaghetti").count, 2, "the camera seeing it twice is one more, not two");
  // a level thing: its level is what to set
  const milk = await os.page("kitchen", { path: "house/fridge", can: CAN, act: { id: "scan", text: "012345678905" } });
  assert.equal(milk.say, "Whole milk is here, quarter. Set how full it is.");
  // never seen: kept to be named (no lookup here: the owner hasn't switched it on)
  const fresh = await os.page("kitchen", { path: "house/fridge", can: CAN, act: { id: "scan", text: "4006381333931" } });
  assert.equal(fresh.say, "New one. Type its name on the Kitchen page and the house will remember it.");
  const house = await os.page("kitchen", { path: "house" });
  plain(house);
  const waiting = blocksOf(house, "row").find((r) => r.id?.startsWith("unnamed|"))!;
  // (round three, A5: the number under the barcode as printed, then where and when)
  assert.equal(waiting.title, "4 006381 333931");
  assert.match(waiting.sub!, /^Scanned into the fridge today at \d{1,2}:\d\d [AP]M$/, "(fix 1: the kitchen's own clock, with at; the number line is said once above)");
  const named = await os.page("kitchen", { path: "house", act: { id: "name", row: waiting.id!, text: "Sparkling water" } });
  assert.match(named.say!, /^Sparkling water, added\. In the fridge\. The house will know it next time\.$/);
  // (from the house page: the fridge page's camera read this code a moment ago, and that's done once)
  const known = await os.page("kitchen", { path: "house", can: CAN, act: { id: "scan", text: "4006381333931" } });
  assert.equal(known.say, "Sparkling water, one more. In the fridge.");
  // build 6: typed, the same rules
  const typed = await os.page("kitchen", { path: "house/pantry", act: { id: "code", text: "0036000291452" } });
  assert.equal(typed.say, "Spaghetti, one more. In the pantry.");
  await refused(os.page("kitchen", { path: "house", act: { id: "code", text: "0036000291453" } }), /don't add up/);
  await refused(os.page("kitchen", { path: "house", can: CAN, act: { id: "scan", text: "" } }), /couldn't be read/);
});

test("adding by name (a number at the end is how many) or by description (freezer meat), in the place the page is", async () => {
  const eggs = await os.page("kitchen", { path: "house/fridge", act: { id: "add", text: "Eggs 12" } });
  assert.equal(eggs.say, "Eggs, added. In the fridge.");
  assert.deepEqual([thing("Eggs").count, thing("Eggs").place, thing("Eggs").dated], [12, "fridge", "guess"]);
  const pork = await os.page("kitchen", { path: "house/freezer", act: { id: "describe", text: "Ground pork, about 1 lb" } });
  assert.equal(pork.say, "Ground pork, added. In the freezer.");
  assert.deepEqual([thing("Ground pork").how, thing("Ground pork").words, thing("Ground pork").place], ["words", "about 1 lb", "freezer"]);
  // sent twice (an answer lost on the way): added once
  await os.page("kitchen", { path: "house/freezer", act: { id: "describe", text: "Ground pork, about 1 lb" } });
  assert.equal(store().house.filter((h: any) => h.name === "Ground pork").length, 1);
});

test("used up has an Undo on the house page; the printed date is typed as it's printed and stays the person's", async () => {
  const fridge = await os.page("kitchen", { path: "house/fridge" });
  const lettuce = blocksOf(fridge, "row").find((r) => r.title === "Lettuce")!;
  await os.page("kitchen", { path: "house/fridge", act: { id: "used", row: lettuce.id! } });
  const house = await os.page("kitchen", { path: "house" });
  const undo = blocksOf(house, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Undo: Lettuce used up")!;
  const back = await os.page("kitchen", { path: "house", act: { id: undo.id } });
  assert.equal(back.say, "Lettuce is back in the house.");
  const eggs = thing("Eggs"), page = await os.page("kitchen", { path: `house/item/${eggs.id}` });
  const date = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Type the printed date")!;
  // three weeks out, so it's always worded with its date (inside a week it's only "Thu", which a fixed Dec 31 became on Dec 25)
  const today = dayOf(Date.now(), TZ), printed = new Date(Date.parse(`${today}T12:00:00Z`) + 21 * 86_400_000), ymd = printed.toISOString().slice(0, 10);
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(printed);
  const inWords = `${part({ weekday: "short" })} ${part({ month: "short" })} ${part({ day: "numeric" })}${ymd.slice(0, 4) === today.slice(0, 4) ? "" : ` ${ymd.slice(0, 4)}`}`;
  const set = await os.page("kitchen", { path: `house/item/${eggs.id}`, act: { id: date.id, text: `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8))}` } });
  assert.equal(set.say, `Eggs: use by ${inWords}.`);
  assert.deepEqual([thing("Eggs").useBy, thing("Eggs").dated], [ymd, "typed"]);
  const after = await os.page("kitchen", { path: `house/item/${eggs.id}` });
  assert.match(blocksOf(after, "fields")[0].items.find((f) => f.label === "Use by")!.value, /\(the printed date\)$/);
  plain(after);
  assert.equal(printedDate("Jan 5", "2026-12-20"), "2027-01-05", "no year: the next one (not the one most of a year past)");
  assert.equal(printedDate("best by Dec 9", "2026-12-20"), "2026-12-09", "a little past still counts");
  assert.equal(printedDate("9 Jan 2027", "2026-12-20"), "2027-01-09");
  assert.equal(printedDate("2027-02-01", "2026-12-20"), "2027-02-01");
  assert.throws(() => printedDate("13/40", "2026-12-20"), /real date|as it's printed/);
  assert.throws(() => printedDate("soon", "2026-12-20"), /as it's printed/);
});

test("on a family copy: the same house pages from what came over; a scan or an add is queued for the owner's OS", async () => {
  const house = await copy.page("kitchen", { path: "house", can: CAN });
  plain(house);
  const r = await copy.page("kitchen", { path: "house/pantry", can: CAN, act: { id: "scan", text: "0036000291452" } });
  assert.equal(r.say, "Spaghetti, one more. In the pantry.");
  const add = await copy.page("kitchen", { path: "house/fridge", act: { id: "add", text: "Yogurt 6" } });
  assert.equal(add.say, "Yogurt, added. In the fridge.");
  const log = JSON.parse(readFileSync(join(copy.box.dir, "data", "family-copy.json"), "utf8"));
  assert.deepEqual(log.changes.filter((c: any) => c.kind === "kitchen").map((c: any) => c.action.kind).slice(-2), ["scan", "house.add"]);
  assert.match(blocksOf(add, "text")[0].text, /changes are on the way|change is on the way/);
});
