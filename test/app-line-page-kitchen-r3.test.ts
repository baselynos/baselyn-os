// The Kitchen phone page, round three (server/app-line/pages/kitchen.ts), against throwaway OSes with a made-up family's
// kitchen (test/phone-pages/kitchen.ts). On today's app (build 9: `can: ["scan"]`): the hold menu on a house thing
// (Rename, Move to…, One more, Used up, Thrown out), Rename on one thing's page, the waiting scans told apart by the
// number under their barcode and let go with no name (A5), Pick several then act once (each by the version seen, the
// changed ones named, one Undo), and the waiting pile page (one place for all, the next one on top). For the next
// build: a form after a scan ("details") and a slide on a row ("slide"), and none of it to build 9. Every page checked
// by the app's own rules. Nothing here is real.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { problems } from "./phone-pages/check.ts";
import { copyDemo, demo } from "./phone-pages/kitchen.ts";
import { picksFor } from "../server/app-line/pages/kitchen.ts";

let os: Phone, copy: Phone;
before(async () => { [os, copy] = await Promise.all([phone(demo), phone(copyDemo)]); });
after(async () => { await Promise.all([os?.stop(), copy?.stop()]); });
const B9 = ["scan"], NEXT = ["scan", "details", "slide"];
const store = () => JSON.parse(readFileSync(join(os.box.dir, "data", "kitchen.json"), "utf8"));
const thing = (name: string) => store().house.find((h: any) => h.name === name && !h.gone);
const refused = (run: Promise<unknown>, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === "failed" && (!say || say.test(error.message)));
const plain = (page: any, can: string[] = []) => {
  assert.deepEqual(problems(page, false, can), [], "the app draws it whole");
  const shown = wordsOf({ ...page, form: undefined, blocks: page.blocks.map((b: any) => ({ ...b, id: undefined, act: undefined, open: undefined, slide: undefined, actions: b.actions?.map((a: any) => ({ ...a, id: undefined })), lead: undefined })), tabs: page.tabs?.map((t: any) => t.label), actions: page.actions?.map((a: any) => a.label) });
  for (const line of shown) assert.doesNotMatch(line, /\d{4}-\d\d-\d\d|\b[0-9a-f]{10}\b|\b\d{8,14}\b|\berror\b|undefined|null|NaN|\bhouse\.|_| - /i, line);
};
const row = (page: any, title: string) => blocksOf(page, "row").find((r) => r.title === title)!;
const path = (r: any) => (r.open && "path" in r.open ? r.open.path : "");

test("A1: press and hold a house thing for Rename, Move to the other places, One more, Used up, Thrown out", async () => {
  const pantry = await os.page("kitchen", { path: "house/pantry", can: B9 });
  plain(pantry);
  const beans = row(pantry, "Kidney beans");
  assert.deepEqual(beans.actions!.map((a) => a.label), ["One more", "Used up", "Rename", "Move to the fridge", "Move to the freezer", "Move to somewhere else", "Thrown out"], "(fix 1, Neon S5: Thrown out last, the safe ones between)");
  assert.equal(pantry.sub, "Press and hold a thing to rename, move, or mark it");
  // the camera and the typed ways first, then Pick several (Neon M9)
  const kinds = pantry.blocks.map((b: any) => (b.kind === "row" && b.title === "Pick several" ? "pick" : b.kind)).filter((k: string) => k === "pick" || k === "buttons");
  assert.deepEqual(kinds.slice(0, 2), ["buttons", "pick"]);
  assert.deepEqual(beans.actions!.find((a) => a.label === "Rename")!.ask, { hint: "What is it called?", value: "Kidney beans" });
  const renamed = await os.page("kitchen", { path: "house/pantry", act: { id: "rename", row: beans.id!, text: "Red kidney beans" } });
  assert.equal(renamed.say, "Renamed.");
  // the same press from the page as it was: by the version it showed, refused
  await refused(os.page("kitchen", { path: "house/pantry", act: { id: "rename", row: beans.id!, text: "Beans" } }));
  const now = row(await os.page("kitchen", { path: "house/pantry" }), "Red kidney beans");
  const moved = await os.page("kitchen", { path: "house/pantry", act: { id: "moveto~fridge", row: now.id! } });
  assert.equal(moved.say, "Red kidney beans, moved. In the fridge.");
  assert.equal(thing("Red kidney beans").place, "fridge");
  // Use soon's rows and the house page's carry the same menu
  const house = await os.page("kitchen", { path: "house", can: B9 });
  plain(house);
  const soon = blocksOf(house, "row").find((r) => r.id?.startsWith("item|"))!;
  assert.ok(soon.actions!.some((a) => a.label === "Rename"));
});

test("A1: one thing's page has Rename too, its box starting with the name; a barcode's rename says which name changed", async () => {
  const spaghetti = thing("Spaghetti");
  const page = await os.page("kitchen", { path: `house/item/${spaghetti.id}` });
  plain(page);
  const rename = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Rename")!;
  assert.deepEqual(rename.ask, { hint: "What is it called?", value: "Spaghetti" });
  const r = await os.page("kitchen", { path: `house/item/${spaghetti.id}`, act: { id: rename.id, text: "Thin spaghetti" } });
  assert.equal(r.say, "Renamed. The house will call this barcode Thin spaghetti from now on.");
});

test("A5: the waiting scans read as the number under the barcode, where and when, in the order scanned; Let it go needs no name", async () => {
  for (const code of ["4006381333931", "0041196910759"]) await os.page("kitchen", { path: "house/fridge", can: B9, act: { id: "scan", text: code } });
  const house = await os.page("kitchen", { path: "house", can: B9 });
  plain(house);
  const waiting = blocksOf(house, "row").filter((r) => r.id?.startsWith("unnamed|"));
  assert.deepEqual(waiting.map((r) => r.title), ["4 006381 333931", "0 41196 91075 9"], "the number as printed under the bars, in the order scanned");
  assert.match(waiting[0].sub!, /^Scanned into the fridge today at \d{1,2}:\d\d [AP]M, first$/);
  assert.ok(blocksOf(house, "text").some((t) => t.text === "Each shows the number printed under its barcode."), "said once");
  assert.ok(waiting.every((r) => r.id!.split("|")[2] === store().unnamed.find((u: any) => u.code === r.id!.split("|")[1]).id), "each names its scan");
  assert.match(waiting[1].sub!, /, second$/);
  assert.deepEqual(waiting[0].actions!.map((a) => a.label), ["Name it", "Let it go"]);
  const go = waiting[0].actions!.find((a) => a.label === "Let it go")!;
  assert.match(go.confirm!, /scan it again/i);
  assert.equal(go.look, "red");
  const r = await os.page("kitchen", { path: "house", act: { id: go.id, row: waiting[0].id! } });
  assert.equal(r.say, "Let go. Scan it again any time to add it.");
  assert.deepEqual(store().unnamed.map((u: any) => u.code), ["0041196910759"]);
  await refused(os.page("kitchen", { path: "house", act: { id: go.id, row: waiting[0].id! } }), /no longer there|changed since/);
});

test("A5: scanning a barcode that's already waiting brings that one up, and never a second waiting row", async () => {
  const again = await os.page("kitchen", { path: "house/pantry", can: B9, act: { id: "scan", text: "0041196910759" } });
  assert.match(again.say!, /^Already waiting for a name: the one scanned into the fridge today at \d{1,2}:\d\d [AP]M\. Name it on the house page, or let it go\.$/);
  assert.equal(store().unnamed.length, 1);
});

test("A4: the waiting pile: one place for all named next, the next one on top, naming keeps you there", async () => {
  await os.page("kitchen", { path: "house", can: B9, act: { id: "scan", text: "96385074" } });
  const house = await os.page("kitchen", { path: "house", can: B9 });
  const pile = blocksOf(house, "row").find((r) => r.title === "Name the waiting ones")!;
  assert.equal(path(pile), "house/waiting");
  let page = await os.page("kitchen", { path: "house/waiting", can: B9 });
  plain(page);
  // one row of buttons, the one in use yellow (Neon M10)
  const places = blocksOf(page, "buttons").flatMap((b) => b.actions).filter((a) => a.id.startsWith("wplace~"));
  assert.deepEqual(places.map((a) => [a.label, a.look ?? ""]), [["Where scanned", "yellow"], ["Fridge", ""], ["Freezer", ""], ["Pantry", ""], ["Somewhere else", ""]]);
  page = await os.page("kitchen", { path: "house/waiting", act: { id: places[2].id } });
  assert.equal(page.say, "These go in the freezer.");
  assert.equal(page.sub, "2 scans waiting · into the freezer");
  const other = await os.page("kitchen", { path: "house/waiting", act: { id: "wplace~other" } });
  assert.deepEqual([other.say, other.sub], ["These go somewhere else.", "2 scans waiting · somewhere else"]);
  page = await os.page("kitchen", { path: "house/waiting", act: { id: "wplace~freezer" } });
  const top = blocksOf(page, "card")[0];
  assert.equal(top.title, "0 41196 91075 9");
  assert.deepEqual(top.actions!.map((a) => [a.label, a.look]), [["Name it", undefined], ["Let it go", "red"]]);
  const name = top.actions!.find((a) => a.label === "Name it")!;
  const named = await os.page("kitchen", { path: "house/waiting", act: { id: name.id, row: top.id!, text: "Frozen peas" } });
  assert.match(named.say!, /^Frozen peas, added\. In the freezer\./);
  assert.equal(named.back, undefined, "stays on the page");
  assert.equal(blocksOf(named, "card")[0].title, "9638 5074", "the next one on top");
  assert.equal(thing("Frozen peas").place, "freezer");
});

test("A3: pick several, then one press; a row that changed since is skipped and named; one Undo for the batch", async () => {
  const fridge = await os.page("kitchen", { path: "house/fridge", can: B9 });
  const pick = blocksOf(fridge, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Pick several");
  const open = blocksOf(fridge, "row").find((r) => r.title === "Pick several");
  assert.ok(pick || open);
  let page = await os.page("kitchen", { path: "house/fridge/pick", can: B9 });
  plain(page);
  for (const name of ["Lettuce", "Broccoli", "Ketchup"]) {
    const r = blocksOf(page, "row").find((x) => x.title === name)!;
    assert.ok(r.lead && "check" in r.lead && r.lead.check === false);
    page = await os.page("kitchen", { path: "house/fridge/pick", act: { id: "choose", row: r.id!, on: true } });
  }
  assert.equal(page.sub, "3 picked");
  // someone changes the ketchup meanwhile (on the OS's own screen)
  const k = thing("Ketchup");
  await os.page("kitchen", { path: `house/item/${k.id}`, act: { id: `level~${k.id}~${k.rev}~empty` } });
  page = await os.page("kitchen", { path: "house/fridge/pick" });
  plain(page);
  const toss = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Thrown out")!;
  assert.equal(toss.confirm, "Throw out 3 things (Lettuce, Broccoli and Ketchup)?", "in the order they were picked");
  // (Thrown out on a row of its own, red; Used up and Clear together above it: Neon M2)
  assert.deepEqual(blocksOf(page, "buttons").map((b) => b.actions.map((a) => a.label)).slice(-2), [["Used up", "Clear the picks"], ["Thrown out"]]);
  assert.equal(toss.look, "red");
  assert.deepEqual(blocksOf(page, "buttons").flatMap((b) => b.actions).filter((a) => a.label.startsWith("Move")).map((a) => a.label), ["Move to the freezer", "Move to the pantry", "Move to somewhere else"]);
  const done = await os.page("kitchen", { path: "house/fridge/pick", act: { id: toss.id } });
  assert.equal(done.say, "2 thrown out. Ketchup changed since you picked it. Look again.");
  assert.ok(!thing("Lettuce") && !thing("Broccoli") && thing("Ketchup"));
  // the picks are gone after the press; the house page has one Undo for the two
  assert.equal((await os.page("kitchen", { path: "house/fridge/pick" })).sub, "Nothing picked yet");
  const house = await os.page("kitchen", { path: "house" });
  const undo = blocksOf(house, "buttons").flatMap((b) => b.actions).find((a) => a.label.startsWith("Undo"))!;
  assert.equal(undo.label, "Undo: 2 thrown out");
  const back = await os.page("kitchen", { path: "house", act: { id: undo.id } });
  assert.equal(back.say, "2 back in the house.");
  assert.ok(thing("Lettuce") && thing("Broccoli"));
});

test("A3: the picks are one phone's, for one page, and go after a while", () => {
  const p = picksFor("phone-1", "house/fridge", 1000);
  p.items.set("a", 1);
  assert.equal(picksFor("phone-1", "house/fridge", 2000).items.size, 1, "asked again: still there");
  assert.equal(picksFor("phone-2", "house/fridge", 2000).items.size, 0, "another phone has its own");
  assert.equal(picksFor("phone-1", "house/pantry", 3000).items.size, 0, "another page starts afresh");
  picksFor("phone-1", "house/fridge", 4000).items.set("b", 2);
  // (fix 1, Sol L2: looking at the page doesn't keep them: only a tick or a press does)
  assert.equal(picksFor("phone-1", "house/fridge", 4000 + 20 * 60_000, false).items.size, 1);
  assert.equal(picksFor("phone-1", "house/fridge", 4000 + 31 * 60_000, false).items.size, 0, "gone after half an hour untouched, however often it was looked at");
});

test("B1: a form after a scan, only for an app that says details; Confirm saves it, a repeat is answered once, a stale one refused", async () => {
  // build 9: the line only
  const b9 = await os.page("kitchen", { path: "house/pantry", can: B9, act: { id: "scan", text: "0012345678905" } });
  assert.equal(b9.form, undefined);
  // a new barcode the house hasn't seen: kept to be named, and the form asks for the name
  const fresh = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: "0074312345678" } });
  plain(fresh, NEXT);
  const f = fresh.form!;
  assert.deepEqual(f.fields.map((x) => [x.key, x.kind]), [["name", "text"], ["how", "choice"], ["count", "count"], ["level", "choice"], ["useBy", "date"], ["place", "choice"], ["note", "text"]]);
  assert.equal((f.fields[0] as any).required, true);
  assert.deepEqual([f.confirm, f.skip], ["Confirm", "Skip"]);
  const out = new Date(Date.now() + 21 * 86_400_000), date = `${out.getMonth() + 1}/${out.getDate()}`; // (a fixed Dec 30 was past its date on Dec 31, and a past lot asks again)
  const fields = { name: "Lantern granola", how: "count", count: "2", level: "full", useBy: date, place: "pantry", note: "Top shelf" };
  const ok = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: f.act, row: f.row, fields } });
  assert.equal(ok.say, "Lantern granola: saved. Ready for the next one.");
  const g = thing("Lantern granola");
  assert.deepEqual([g.count, g.dated, g.place, g.note], [2, "typed", "pantry", "Top shelf"]);
  // the same Confirm again (an answer lost on the way): answered once, nothing added twice
  const again = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: f.act, row: f.row, fields } });
  assert.equal(again.say, ok.say);
  assert.equal(store().house.filter((h: any) => h.name === "Lantern granola" && !h.gone).length, 1);
  // a thing the house knows: the form is for that thing, by its version; a Confirm after someone changed it is refused
  const known = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: "0074312345678", format: "ean13" } });
  assert.equal(known.form, undefined, "one more of a lot that has its details: no form");
  const milk = await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: "scan", text: "0012345678905" } });
  const mf = milk.form!;
  assert.deepEqual(mf.fields.map((x) => x.key), ["name", "which", "level", "useBy", "place", "note"], "kept by how full: this one, or another one?");
  const m = thing("Whole milk");
  await os.page("kitchen", { path: `house/item/${m.id}`, act: { id: `level~${m.id}~${m.rev}~full` } });
  await refused(os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: mf.act, row: mf.row, fields: { name: "Whole milk", level: "half", useBy: "", place: "fridge", note: "" } } }), /changed it since/);
  // a Confirm from an app that doesn't draw forms is out of date
  await refused(os.page("kitchen", { path: "house/fridge", can: B9, act: { id: mf.act, row: mf.row, fields: {} } }), /out of date/);
  // a name is needed for one the house doesn't know
  const bare = await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: "scan", text: "0012000161155" } });
  await refused(os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: bare.form!.act, row: bare.form!.row, fields: { name: " " } } }), /what it is/i);
});

test("B2: a slide on a house row (Thrown out) and on a waiting one (Let it go), only for an app that says slide", async () => {
  const b9 = await os.page("kitchen", { path: "house/fridge", can: B9 });
  assert.ok(blocksOf(b9, "row").every((r) => !("slide" in r)));
  const next = await os.page("kitchen", { path: "house/fridge", can: NEXT });
  plain(next, NEXT);
  const items = blocksOf(next, "row").filter((r) => r.id?.startsWith("item|"));
  assert.ok(items.length && items.every((r) => (r as any).slide === "tossed"));
  const house = await os.page("kitchen", { path: "house", can: NEXT });
  const waiting = blocksOf(house, "row").filter((r) => r.id?.startsWith("unnamed|"));
  assert.ok(waiting.length && waiting.every((r) => (r as any).slide === "drop"));
});

test("on a family copy: Pick several goes to the owner's OS one change a thing, Rename and Let it go too", async () => {
  let page = await copy.page("kitchen", { path: "house/pantry/pick", can: B9 });
  plain(page);
  for (const name of ["Spaghetti", "Kidney beans"]) {
    const r = blocksOf(page, "row").find((x) => x.title === name)!;
    page = await copy.page("kitchen", { path: "house/pantry/pick", act: { id: "choose", row: r.id!, on: true } });
  }
  const move = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Move to the fridge")!;
  const done = await copy.page("kitchen", { path: "house/pantry/pick", act: { id: move.id } });
  assert.equal(done.say, "2 moved to the fridge.");
  const queue = JSON.parse(readFileSync(join(copy.box.dir, "data", "family-copy.json"), "utf8")).changes.filter((c: any) => c.kind === "kitchen");
  assert.deepEqual(queue.map((c: any) => c.action.kind), ["house.move", "house.move"], "each its own change, kinds every owner's OS knows");
  const fridge = await copy.page("kitchen", { path: "house/fridge" });
  assert.ok(blocksOf(fridge, "row").some((r) => r.title === "Spaghetti"));
});

test("fix 1 (Sol H1): on a family copy, a waiting scan keeps its identity as the copy reads it again: its form's Confirm and Let it go find it", async () => {
  const fresh = await copy.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: "0074312345678" } });
  const f = fresh.form!;
  assert.match(f.row, /^unnamed\|0074312345678\|[a-z0-9]+$/);
  await new Promise((r) => setTimeout(r, 40));
  const again = await copy.page("kitchen", { path: "house/waiting", can: B9 });
  assert.equal(blocksOf(again, "card")[0].id, f.row, "the same scan, read again a moment later");
  const ok = await copy.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: f.act, row: f.row, fields: { name: "Lantern granola", how: "count", count: "2", useBy: "", place: "pantry", note: "" } } });
  assert.equal(ok.say, "Lantern granola: saved. Ready for the next one.");
  // and Let it go of another, a moment after it was drawn
  await copy.page("kitchen", { path: "house/fridge", can: B9, act: { id: "scan", text: "0012000161155" } });
  await new Promise((r) => setTimeout(r, 40));
  const w = blocksOf(await copy.page("kitchen", { path: "house", can: B9 }), "row").find((r) => r.id?.startsWith("unnamed|0012000161155|"))!;
  await new Promise((r) => setTimeout(r, 40));
  const gone = await copy.page("kitchen", { path: "house", act: { id: "drop", row: w.id! } });
  assert.equal(gone.say, "Let go. Scan it again any time to add it.");
});

test("fix 1 (Sol M7): the owner's phone shows a waiting UPC-E as printed on its package", async () => {
  await os.page("kitchen", { path: "house/pantry", can: B9, act: { id: "scan", text: "01234565", format: "upce" } });
  const house = await os.page("kitchen", { path: "house", can: B9 });
  assert.ok(blocksOf(house, "row").some((r) => r.title === "0 123456 5"));
});

test("fix 1 (Sol M6): a Confirm with a choice the form didn't offer is refused, nothing saved", async () => {
  const milk = await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: "scan", text: "0012345678905" } });
  const before = thing("Whole milk");
  await refused(os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: milk.form!.act, row: milk.form!.row, fields: { name: "Whole milk", level: "brimming", place: "garage", note: "" } } }), /Pick one of the choices for how full/);
  assert.deepEqual(thing("Whole milk"), before);
});

test("fix 1 (Neon S10): a note on one thing's page, on today's app", async () => {
  const beef = thing("Ground beef");
  const page = await os.page("kitchen", { path: `house/item/${beef.id}` });
  const add = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Add a note")!;
  assert.deepEqual(add.ask, { hint: "A short note, like: the spicy one" });
  const r = await os.page("kitchen", { path: `house/item/${beef.id}`, act: { id: add.id, text: "The one on top" } });
  assert.equal(r.say, "Saved.");
  assert.equal(thing("Ground beef").note, "The one on top");
  const change = blocksOf(r, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Change the note")!;
  assert.equal(change.ask!.value, "The one on top");
});

test("fix 1 (Sol M4, Neon S4): a press does the picks it was drawn for and keeps the ones made meanwhile; a picked thing that left the page comes off, said once", async () => {
  let page = await os.page("kitchen", { path: "house/freezer/pick", can: B9 });
  assert.equal(page.title, "Pick in the freezer");
  const names = blocksOf(page, "row").filter((r) => r.lead && "check" in r.lead).map((r) => r.title);
  assert.ok(names.length >= 3, names.join(", "));
  const tick = async (title: string) => { const r = blocksOf(page, "row").find((x) => x.title === title)!; page = await os.page("kitchen", { path: "house/freezer/pick", act: { id: "choose", row: r.id!, on: true } }); };
  await tick(names[0]);
  await tick(names[1]);
  // someone else uses the second one up
  const second = thing(names[1]);
  await os.page("kitchen", { path: `house/item/${second.id}`, act: { id: `used~${second.id}~${second.rev}` } });
  page = await os.page("kitchen", { path: "house/freezer/pick" });
  assert.equal(page.sub, "1 picked");
  assert.ok(blocksOf(page, "text").some((t) => t.text === "1 thing you picked isn't here any more, so it came off your picks."));
  // the press for the first, and a pick of the third made while it's on its way
  const used = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Used up")!;
  const going = os.page("kitchen", { path: "house/freezer/pick", act: { id: used.id } });
  const third = blocksOf(page, "row").find((x) => x.title === names[2])!;
  await os.page("kitchen", { path: "house/freezer/pick", act: { id: "choose", row: third.id!, on: true } });
  assert.equal((await going).say, "1 used up.");
  page = await os.page("kitchen", { path: "house/freezer/pick" });
  assert.equal(page.sub, "1 picked", "the pick made meanwhile stays");
  assert.ok(blocksOf(page, "row").find((x) => x.title === names[2])!.lead);
  const other = await os.page("kitchen", { path: "house/other/pick", can: B9 });
  assert.equal(other.title, "Pick in Other");
});

test("fix 1 (Neon M8): only looked-up names to check: the house row and the page say so, with no place choice", async () => {
  // name every waiting one, so only looked-up names would be left (none here: the page says Nothing waiting)
  for (const u of store().unnamed) await os.page("kitchen", { path: "house", act: { id: "drop", row: `unnamed|${u.code}|${u.id ?? `t:${u.code}:${u.at}`}` } });
  const page = await os.page("kitchen", { path: "house/waiting", can: B9 });
  assert.ok(!blocksOf(page, "section").some((x) => x.label === "These go in"), "no place choice with nothing waiting");
  assert.equal(page.sub, "Nothing waiting");
});

test("fix 1 (Sol M3): on a family copy a batch's Undo is all or nothing: a house too full for all of it refuses it whole and queues nothing", async () => {
  const feedFile = join(copy.box.dir, "data", "kitchen-feed.json"), queueFile = join(copy.box.dir, "data", "family-copy.json");
  const feed = JSON.parse(readFileSync(feedFile, "utf8"));
  const active = feed.store.house.filter((h: any) => !h.gone).length, base = feed.store.house[0];
  // the house filled to its 400 (made-up filler), then two used up together and one more added
  for (let i = 0; i < 400 - active - 1; i++) feed.store.house.push({ ...base, id: `f${String(i).padStart(9, "0")}`, name: `Filler ${i}`, kind: "bought", place: "other", how: "count", count: 1, level: null, words: "", sort: "other", useBy: null, dated: "none", gone: null, code: null, rev: 1, edit: null });
  writeFileSync(feedFile, JSON.stringify(feed));
  let page = await copy.page("kitchen", { path: "house/other/pick", can: B9 });
  for (const title of ["Filler 0", "Filler 1"]) {
    const r = blocksOf(page, "row").find((x) => x.title === title)!;
    page = await copy.page("kitchen", { path: "house/other/pick", act: { id: "choose", row: r.id!, on: true } });
  }
  const used = blocksOf(page, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Used up")!;
  assert.equal((await copy.page("kitchen", { path: "house/other/pick", act: { id: used.id } })).say, "2 used up.");
  await copy.page("kitchen", { path: "house", act: { id: "add", text: "Napkins" } });
  await copy.page("kitchen", { path: "house", act: { id: "add", text: "Foil" } });
  const queued = JSON.parse(readFileSync(queueFile, "utf8")).changes.length;
  const house = await copy.page("kitchen", { path: "house" });
  const undo = blocksOf(house, "buttons").flatMap((b) => b.actions).find((a) => a.label === "Undo: 2 used up")!;
  await refused(copy.page("kitchen", { path: "house", act: { id: undo.id } }), /The house list is full/);
  assert.equal(JSON.parse(readFileSync(queueFile, "utf8")).changes.length, queued, "nothing half done");
  assert.ok(!blocksOf(await copy.page("kitchen", { path: "house/other" }), "row").some((r) => r.title === "Filler 0"), "both still used up");
});

test("fix 1 (Sol L1): a fast-mode scan, then the same code with details a moment later: done once, and the form comes", async () => {
  const fast = await os.page("kitchen", { path: "house/fridge", can: B9, act: { id: "scan", text: "0012345678905" } });
  assert.equal(fast.form, undefined);
  const withForm = await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: "scan", text: "0012345678905" } });
  assert.equal(withForm.say, fast.say);
  assert.ok(withForm.form, "the form, from the first read's answer");
});
