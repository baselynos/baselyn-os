// The Kitchen phone page (server/app-line/pages/kitchen.ts) against two throwaway OSes with a made-up family's kitchen
// (test/phone-pages/kitchen.ts): the owner's OS, where the page reads and changes the kitchen itself, and a family copy,
// where it reads what came over and queues each change for the owner's OS. The same page code on both, through
// server/kitchen-side.ts. See the pages with: node scripts/phone-page.ts kitchen [path]
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { addDays, dayOf } from "../src/lib/family.ts";
import { partsIn, zoned } from "../src/lib/when.ts";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { client } from "./helpers.ts";
import { copyDemo, demo, TZ } from "./phone-pages/kitchen.ts";
import { upgradeHouse } from "../src/lib/kitchen.ts";

let os: Phone, copy: Phone;
before(async () => { [os, copy] = await Promise.all([phone(demo), phone(copyDemo)]); });
after(async () => { await Promise.all([os?.stop(), copy?.stop()]); });
const today = () => dayOf(Date.now(), TZ);
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
/** What a person reads: no times as codes, no ids, no raw states or errors. */
const plain = (page: unknown) => {
  const shown = wordsOf({ ...(page as object), blocks: (page as any).blocks.map((b: any) => ({ ...b, id: undefined, open: undefined, actions: b.actions?.map((a: any) => ({ ...a, id: undefined })), lead: b.lead && "act" in b.lead ? undefined : b.lead })), tabs: (page as any).tabs?.map((t: any) => t.label), actions: (page as any).actions?.map((a: any) => a.label) });
  for (const line of shown) assert.doesNotMatch(line, /\d{4}-\d\d-\d\d|\b[0-9a-f]{10}\b|\berror\b|undefined|null|NaN|\bdish\.|\bowner\b/i, line);
};
const kitchenFile = () => join(os.box.dir, "data", "kitchen.json");

test("Kitchen is a place on the phone, with tonight's dinner or 'Shopping tomorrow' the evening before as its line", async () => {
  const areas = await os.areas(), ids = areas.map((a) => a.id), k = areas.find((a) => a.id === "kitchen")!;
  assert.deepEqual([k.name, k.group, k.page, k.open], ["Kitchen", "Family and School", true, "page"]);
  assert.equal(ids.indexOf("kitchen"), ids.indexOf("family") + 1, "right after Family");
  // the made-up kitchen shops tomorrow: from 6 PM the line says so
  const evening = partsIn(new Date(), TZ).h >= 18;
  assert.equal(k.fact, evening ? "Shopping tomorrow" : "Tonight: Turkey tacos");
});

test("the first page: tonight with Cooked it and Made something else, Quick dinner, the clean-out's line when it's due, the week shopping tomorrow first", async () => {
  const before = statSync(kitchenFile()).mtimeMs;
  const page = await os.page("kitchen");
  assert.deepEqual([page.title, page.sub, page.every], ["Kitchen", "Shopping tomorrow", 60]);
  assert.deepEqual(page.tabs!.map((t) => [t.label, t.path, !!t.on]), [["Tonight", "", true], ["List", "list", false], ["House", "house", false], ["Budget", "budget", false]]);
  const tonight = blocksOf(page, "card")[0];
  assert.deepEqual([tonight.title, tonight.label, tonight.body], ["Turkey tacos", "Tonight · Today", "Picked by Alex\nAlex usually makes it · Stove"]);
  assert.match(tonight.id!, new RegExp(`^tonight\\|${today()}\\|\\d+\\|dish:[0-9a-f]+$`), "the card names its night, the dish's version and the dinner on it");
  assert.deepEqual(tonight.actions!.map((a) => [a.id, a.label]), [["cooked", "Cooked it"], ["other", "Made something else"]]);
  assert.deepEqual(tonight.actions![1].ask, { hint: "What did you make?" });
  const rows = blocksOf(page, "row");
  assert.deepEqual(rows.slice(0, 3).map((r) => [r.title, r.open]), [["Quick Dinner", { path: "quick" }], ["Change tonight", { path: `day/${today()}` }], ["Fridge Clean-Out", { path: "cleanout" }]]);
  assert.match(rows[2].sub!, /^\d+ things to check before shopping tomorrow$/);
  assert.equal(blocksOf(page, "card").length, 1, "the clean-out's things are on its own page, not here");
  // the evening before shopping, the week starting tomorrow comes first; of this week only tonight is left
  const sections = blocksOf(page, "section").map((s) => s.label);
  assert.deepEqual(sections, ["Next Week", "This Week"]);
  assert.equal(blocksOf(page, "section")[0].count, "Shopping tomorrow");
  const nights = rows.filter((r) => r.id?.startsWith("night-"));
  const at = page.blocks.findIndex((b) => b.kind === "section" && b.label === "This Week");
  const next = page.blocks.slice(0, at).filter((b: any) => b.id?.startsWith("night-")) as any[], left = page.blocks.slice(at).filter((b: any) => b.id?.startsWith("night-")) as any[];
  assert.equal(next[0].id, `night-${addDays(today(), 1)}`, "next week's nights first, from its shopping day");
  assert.ok(next.length >= 4 && next.length <= 10, `next week runs to the following Tuesday (${next.length})`);
  assert.deepEqual(left.map((r) => r.id), [`night-${today()}`], "of this week, only tonight is left");
  const tonightRow = nights.find((r) => r.value === "Tonight")!;
  assert.deepEqual([tonightRow.title, tonightRow.lead], ["Turkey tacos", { time: "Today" }]);
  assert.ok(!nights.some((r) => r.tone === "quiet"), "the nights gone by are left off");
  assert.deepEqual(page.actions!.map((a) => a.label), ["Add leftovers"]);
  assert.equal(blocksOf(page, "text").at(-1)!.text, "To change dishes or the budget, open Family, then Kitchen, on the OS.");
  plain(page);
  assert.equal(statSync(kitchenFile()).mtimeMs, before, "a look writes nothing");
});

test("Cooked it marks tonight, as the OS's own button does; Undo puts it back", async () => {
  const row = blocksOf(await os.page("kitchen"), "card")[0].id!;
  const done = await os.page("kitchen", { act: { id: "cooked", row } });
  assert.equal(done.say, "Marked as cooked.");
  const card = blocksOf(done, "card")[0];
  assert.equal(card.body, "Cooked, marked by you");
  assert.deepEqual(card.actions!.map((a) => a.id), ["uncook"]);
  const store = JSON.parse(readFileSync(kitchenFile(), "utf8"));
  assert.deepEqual([store.days[today()].cooked.by, store.days[today()].cooked.role], ["owner", "owner"]);
  // a second press of the same button is out of date (the page no longer has it)
  await refused(os.page("kitchen", { act: { id: "cooked", row } }), "failed", /changed since you opened it/);
  const back = await os.page("kitchen", { act: { id: "uncook", row: card.id! } });
  assert.deepEqual([back.say, blocksOf(back, "card")[0].actions!.map((a) => a.id)], ["Unmarked.", ["cooked", "other"]]);
});

test("the list: by store with the rough total, a tick per row, Trip done (what was paid is optional)", async () => {
  const page = await os.page("kitchen", { path: "list" });
  assert.match(page.sub!, /^Shopping tomorrow · \d+ items to get · about \$\d+$/);
  const stores = blocksOf(page, "section").map((s) => s.label);
  assert.deepEqual(stores, [...stores].sort((a, b) => a.localeCompare(b)));
  assert.ok(stores.includes("Club Warehouse") && stores.includes("Corner Market"));
  const towels = blocksOf(page, "row").find((r) => r.title === "Paper towels")!;
  assert.deepEqual([towels.sub, towels.value, towels.lead], ["Added to the list", "$18", { check: false, act: "tick" }]);
  const ticked = await os.page("kitchen", { path: "list", act: { id: "tick", row: towels.id!, on: true } });
  assert.equal(ticked.say, "Got it.");
  const now = blocksOf(ticked, "row").find((r) => r.title === "Paper towels")!;
  assert.deepEqual([now.lead, now.tone], [{ check: true, act: "tick" }, "quiet"]);
  // the same tick again is never done twice: the ticked row names its tick now (its untick takes back that tick only),
  // so the old press is out of date
  await refused(os.page("kitchen", { path: "list", act: { id: "tick", row: towels.id!, on: true } }), "failed", /changed since you opened it/);
  assert.equal(JSON.parse(readFileSync(kitchenFile(), "utf8")).house.filter((h: any) => h.name === "Paper towels" && !h.gone).length, 1, "one pack of towels");
  const week = `wk-${addDays(today(), 1)}`; // (the made-up kitchen's trip tomorrow, by its own name)
  assert.equal(towels.id, `${week}|18|paid|-|own:${towels.id!.split("|own:")[1]}`, "a row names its trip, and the price and WIC mark it shows");
  const store = JSON.parse(readFileSync(kitchenFile(), "utf8")), got = store.weeks.find((w: any) => w.id === week).checked[`own:${towels.id!.split("|own:")[1]}`];
  assert.deepEqual([got.price, got.wic], [18, undefined], "kept as the row showed it");
  assert.deepEqual(page.actions!.map((a) => [a.label, a.ask?.hint]), [["Trip done", "What you paid, leaving out what WIC paid for (or leave it empty)"]]);
  assert.match(page.actions![0].id, new RegExp(`^trip~${week}~[0-9a-z]+$`), "Trip done names its trip and the list as it showed it");
  // (the towels are ticked now, so the trip counts something else: Trip done as the list stands now)
  await refused(os.page("kitchen", { path: "list", act: { id: ticked.actions![0].id, text: "about forty" } }), "failed", /a dollar amount/);
  await refused(os.page("kitchen", { path: "list", act: { id: page.actions![0].id } }), "failed", /changed since you opened it/);
  plain(page);
});

test("WIC items on the phone: WIC where the price would be, a quiet line under the total, and no way to set the mark", async () => {
  for (const p of [os, copy]) {
    const page = await p.page("kitchen", { path: "list" });
    const rows = blocksOf(page, "row"), milk = rows.find((r) => r.title === "Milk")!, eggs = rows.find((r) => r.title === "Eggs")!, bacon = rows.find((r) => r.title === "Bacon")!;
    assert.deepEqual([milk.sub, milk.value], ["1 gallon · Added to the list", "WIC"]);
    assert.equal(eggs.value, "WIC", "marked on both of its dishes");
    assert.doesNotMatch(eggs.sub!, /WIC/);
    assert.deepEqual([/WIC/.test(bacon.sub!), /^\$\d/.test(bacon.value!)], [false, true], "an item that isn't WIC shows its price");
    // (how many: the WIC rows the list shows, which depend on which dinners fall in this week, so on today's date)
    const wic = rows.filter((r) => r.value === "WIC").length;
    assert.ok(wic >= 2, "Milk and Eggs at least");
    assert.ok(blocksOf(page, "text").some((t) => t.text === `${wic} WIC items aren't counted in the total.`));
    // tick-only: a row's one action is its tick (one the house has: Buy anyway, no tick), and the page's only action is
    // Trip done
    assert.ok(rows.filter((r) => r.id !== "shop-day").every((r) => r.value === "Have it" ? r.actions?.map((a) => a.id).join() === "anyway" && !r.lead : !r.actions && (r.lead as any)?.act === "tick"));
    assert.deepEqual(page.actions!.map((a) => a.label), ["Trip done"]);
    await refused(p.page("kitchen", { path: "list", act: { id: "wic", row: milk.id!, on: false } }), "failed");
    plain(page);
  }
});

test("Quick dinner: up to three picks; pressing one sets tonight", async () => {
  const page = await os.page("kitchen", { path: "quick" });
  const picks = blocksOf(page, "card");
  assert.ok(picks.length >= 1 && picks.length <= 3);
  assert.ok(picks.every((p) => /Air fryer|Griddle|Grill/.test(p.label!)));
  const salmon = picks.find((p) => p.title === "Air fryer salmon bites")!;
  assert.equal(salmon.body, "Everything's in the house.");
  const set = await os.page("kitchen", { path: "quick", act: { id: "quick", row: salmon.id! } });
  assert.equal(set.say, "Tonight: Air fryer salmon bites.");
  assert.equal(blocksOf(await os.page("kitchen"), "card")[0].title, "Air fryer salmon bites");
  assert.equal(blocksOf(await os.page("kitchen"), "card")[0].body!.split("\n")[0], "Your pick");
  assert.equal(salmon.id, `${today()}|${salmon.id!.split("|")[1]}`, "a pick names the night it's for");
  plain(page);
});

test("one night: a dish, leftovers or eating out as a tick, something else in typed words, or clear it", async () => {
  const day = addDays(today(), 2), path = `day/${day}`;
  const page = await os.page("kitchen", { path });
  assert.deepEqual(page.search, { hint: "Find a dish" });
  const rows = blocksOf(page, "row");
  assert.deepEqual(rows.slice(0, 2).map((r) => [r.title, r.id]), [["Leftovers", "leftovers"], ["Eating out", "out"]]);
  const chili = rows.find((r) => r.title === "Slow cooker chili")!;
  assert.match(chili.sub!, /^(Last made|Planned|Not made yet)/);
  // a night ahead: no Made something else (that's for tonight or before); Clear this night when there's a dinner
  assert.deepEqual(blocksOf(page, "buttons")[0].actions.map((a) => a.label), page.sub!.startsWith("Now:") ? ["Something else", "Clear this night"] : ["Something else"]);
  const picked = await os.page("kitchen", { path, act: { id: "pick", row: chili.id!, on: true } });
  assert.match(picked.say!, /: Slow cooker chili\.$/);
  assert.deepEqual((blocksOf(picked, "row").find((r) => r.id === chili.id)!.lead as any).check, true);
  const out = await os.page("kitchen", { path, act: { id: "pick", row: "out", on: true } });
  assert.equal((blocksOf(out, "row").find((r) => r.id === "out")!.lead as any).check, true);
  const words = await os.page("kitchen", { path, act: { id: "words", text: "Soup and bread" } });
  assert.match(words.say!, /: Soup and bread\.$/);
  assert.equal(blocksOf(words, "card")[0].title, "Soup and bread");
  const clear = blocksOf(words, "buttons")[0].actions.find((a) => a.label === "Clear this night")!;
  const cleared = await os.page("kitchen", { path, act: { id: clear.id } });
  assert.deepEqual([cleared.say, cleared.sub], ["Cleared.", "Nothing planned yet"]);
  const found = await os.page("kitchen", { path, q: "TACOS" });
  assert.deepEqual(blocksOf(found, "row").map((r) => r.title), ["Turkey tacos"]);
  await refused(os.page("kitchen", { path: `day/${addDays(today(), 90)}` }), "not-found", /isn't one this page plans/);
  await refused(os.page("kitchen", { path: "day/not-a-day" }), "not-found");
  await refused(os.page("kitchen", { path, act: { id: "pick", row: "ffffffffff", on: true } }), "failed", /changed since you opened it/);
  plain(page);
});

test("the house and the budget: use soon, the places, staples running low; Add leftovers; where the rest is done", async () => {
  const house = await os.page("kitchen", { path: "house" });
  assert.deepEqual(blocksOf(house, "section").map((s) => s.label), ["Use Soon", "By Place", "Staples Running Low"]);
  // (paper towels, ticked off the list by an earlier test, are kept somewhere else)
  assert.deepEqual(blocksOf(house, "row").filter((r) => r.id?.startsWith("place-")).map((r) => [r.title, r.open]),
    [["Fridge", { path: "house/fridge" }], ["Freezer", { path: "house/freezer" }], ["Pantry", { path: "house/pantry" }], ["Other", { path: "house/other" }]]);
  assert.ok(blocksOf(house, "row").some((r) => r.title === "Soy sauce" && r.value === "Almost out"));
  const added = await os.page("kitchen", { path: "house", act: { id: "leftover", text: "Fried rice" } });
  assert.match(added.say!, /^Leftovers saved\. Use them by [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}\.$/);
  assert.ok(blocksOf(await os.page("kitchen", { path: "house/fridge" }), "row").some((r) => r.title === "Fried rice"), "in the fridge");
  // the same words sent twice (an answer lost on the way) add once
  await os.page("kitchen", { path: "house", act: { id: "leftover", text: "Fried rice" } });
  assert.equal(JSON.parse(readFileSync(kitchenFile(), "utf8")).house.filter((h: any) => h.name === "Fried rice").length, 1);
  const budget = await os.page("kitchen", { path: "budget" });
  assert.deepEqual(blocksOf(budget, "stats")[0].items.map((i) => i.label), ["This month", "Spent", "Left", "This week"]);
  assert.equal(blocksOf(budget, "stats")[0].items[0].value, "$900");
  assert.equal(blocksOf(budget, "text").at(-1)!.text, "To change the budget or the dishes, open Family, then Kitchen, on the OS.");
  assert.equal(blocksOf(house, "text").at(-1)!.text, "To change a thing's kind of food, or mark a staple running low, open Family, then Kitchen, on the OS.");
  assert.equal(budget.actions, undefined);
  plain(house); plain(budget);
});

test("on a family copy: the same pages from what came over, a change shows at once and goes to the owner's OS", async () => {
  const areas = await copy.areas();
  assert.ok(areas.some((a) => a.id === "kitchen"));
  const page = await copy.page("kitchen");
  assert.equal(blocksOf(page, "text")[0].text, "From Nadia's OS, 1 min ago.");
  const tonight = blocksOf(page, "card")[0];
  assert.deepEqual([tonight.title, tonight.body!.split("\n")[0]], ["Turkey tacos", "Picked by Alex"]);
  const added = await copy.page("kitchen", { act: { id: "leftover", text: "Curry" } });
  assert.match(added.say!, /^Leftovers saved\. Use them by [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}\.$/, "the line at the top says it's on its way; every tap doesn't");
  assert.equal(blocksOf(added, "text")[0].text, "From Nadia's OS, 1 min ago. 1 change is on the way.");
  assert.equal(added.every, 10, "looks again soon while something's on the way");
  const log = JSON.parse(readFileSync(join(copy.box.dir, "data", "family-copy.json"), "utf8"));
  assert.deepEqual(log.changes.map((c: any) => [c.kind, c.action.kind, c.action.what]), [["kitchen", "leftover", "Curry"]]);
  const house = await copy.page("kitchen", { path: "house/fridge" });
  assert.ok(blocksOf(house, "row").some((r) => r.title === "Curry"));
  // her own pick reads as hers
  const set = await copy.page("kitchen", { path: "quick", act: { id: "quick", row: blocksOf(await copy.page("kitchen", { path: "quick" }), "card")[0].id! } });
  assert.equal(set.say, "Tonight: Air fryer salmon bites.");
  assert.equal(blocksOf(await copy.page("kitchen"), "card")[0].body!.split("\n")[0], "Your pick");
  const budget = await copy.page("kitchen", { path: "budget" });
  assert.equal(blocksOf(budget, "text").at(-1)!.text, "To change the budget or the dishes, open Family, then Kitchen, on the OS.");
  plain(page);
});

// ── review round 1 (2026-11-28) ──

test("the fridge clean-out on its own page: each thing with Still good, Used up and Tossed (set apart), and Done with the clean-out", async () => {
  const page = await os.page("kitchen", { path: "cleanout" });
  assert.equal(page.title, "Fridge Clean-Out");
  const cards = blocksOf(page, "card");
  assert.ok(cards.length >= 5);
  const week = `wk-${addDays(today(), 1)}`;
  assert.ok(cards.every((c) => c.id!.startsWith(`${week}|`)), "each one names the trip it's before");
  assert.deepEqual(cards[0].actions!.map((a) => [a.label, a.look]), [["Still good", undefined], ["Used up", undefined], ["Tossed", "red"]]);
  assert.ok(cards.some((c) => c.title === "Chili" && c.label!.startsWith("Leftovers · use by ")));
  const good = await os.page("kitchen", { path: "cleanout", act: { id: "good", row: cards[0].id! } });
  assert.match(good.say!, /: still good\.$/);
  assert.equal(blocksOf(good, "card").length, cards.length - 1);
  const done = blocksOf(page, "buttons").at(-1)!.actions[0];
  assert.deepEqual([done.id, done.label], [`cleanoutdone~${week}`, "Done with the clean-out"]);
  const finished = await os.page("kitchen", { path: "cleanout", act: { id: done.id } });
  assert.equal(finished.say, "Clean-out done.");
  assert.match(blocksOf(finished, "text").at(-1)!.text, /isn't due now/);
  assert.ok(!blocksOf(await os.page("kitchen"), "row").some((r) => r.title === "Fridge Clean-Out"), "and its line leaves the first page");
  plain(page);
});

test("a press left open across a moved shopping day reaches the same trip or nothing, and one left past midnight is refused, never done to the next night", async () => {
  const list = await os.page("kitchen", { path: "list" });
  const milk = blocksOf(list, "row").find((r) => r.title === "Milk")!;
  const trip = list.actions![0].id;
  // the shopping day moves a day later (on the OS's own screen): it's the same trip, by its own name
  const week = `wk-${addDays(today(), 1)}`, later = addDays(today(), 2);
  const moved = await client(os.box).post("/os/api/family/kitchen/do", { kind: "shop.pick", week, day: later });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  // Trip done isn't offered two days ahead, so the old press is out of date; a tick still goes to that trip
  await refused(os.page("kitchen", { path: "list", act: { id: trip } }), "failed", /changed since you opened it/);
  const ticked = await os.page("kitchen", { path: "list", act: { id: "tick", row: milk.id!, on: true } });
  assert.equal(ticked.say, "Got it.");
  const store = JSON.parse(readFileSync(kitchenFile(), "utf8")), w = store.weeks.find((x: any) => x.id === week);
  assert.deepEqual([w.start, Object.keys(w.checked).includes(milk.id!.split("|").at(-1)), w.trip], [later, true, null], "ticked on its own trip, now on the later day; nothing closed");
  // (unticked from the row as it shows now: it names its tick)
  assert.equal((await os.page("kitchen", { path: "list", act: { id: "tick", row: blocksOf(ticked, "row").find((r) => r.title === "Milk")!.id!, on: false } })).say, "Back on the list.");
  // last night's card, pressed today
  await refused(os.page("kitchen", { act: { id: "cooked", row: `tonight|${addDays(today(), -1)}|-|none` } }), "failed", /changed since you opened it/);
  await refused(os.page("kitchen", { path: "quick", act: { id: "quick", row: `${addDays(today(), -1)}|${JSON.parse(readFileSync(kitchenFile(), "utf8")).dishes[0].id}` } }), "failed", /changed since you opened it/);
  assert.equal((await client(os.box).post("/os/api/family/kitchen/do", { kind: "shop.pick", week, day: addDays(today(), 1) })).status, 200);
});

test("a kitchen that can't be opened says so in plain words on the phone, and its file is left as it is", async () => {
  const kept = readFileSync(kitchenFile(), "utf8");
  writeFileSync(kitchenFile(), "{not a kitchen", { mode: 0o600 });
  try {
    await refused(os.page("kitchen"), "failed", /^Kitchen couldn't be opened, so nothing was changed\. What was saved is kept as it was\.$/);
    await refused(os.page("kitchen", { path: "house", act: { id: "leftover", text: "Soup" } }), "failed");
    assert.equal(readFileSync(kitchenFile(), "utf8"), "{not a kitchen");
    assert.ok((await os.areas()).some((a) => a.id === "kitchen"), "the OS tab still lists it (without a line)");
  } finally { writeFileSync(kitchenFile(), kept, { mode: 0o600 }); }
});

// ── the final round (2026-11-28) ──

test("final round 2: an old Cooked it after tonight changed is refused and marks nothing; Undo and Clear this night name what they undo", async () => {
  const kitchen = (a: unknown) => client(os.box).post("/os/api/family/kitchen/do", a);
  const store = () => JSON.parse(readFileSync(kitchenFile(), "utf8"));
  const was = store().days[today()].dinner;
  const shown = blocksOf(await os.page("kitchen"), "card")[0];
  assert.deepEqual(shown.actions!.map((a) => a.id), ["cooked", "other"]);
  // tonight changes on the OS's own screen to another dish, then the old Cooked it is pressed
  const other = store().dishes.find((d: any) => !d.retired && d.id !== was.dish)!;
  assert.equal((await kitchen({ kind: "day.set", day: today(), dinner: { kind: "dish", dish: other.id } })).status, 200);
  await refused(os.page("kitchen", { act: { id: "cooked", row: shown.id! } }), "failed", /changed since you opened it/);
  assert.equal(store().days[today()].cooked, null, "the new dinner isn't marked as cooked");
  // Undo names the cooked record it undoes: one marked again since isn't undone, on the first page or the night's own
  const marked = blocksOf(await os.page("kitchen", { act: { id: "cooked", row: blocksOf(await os.page("kitchen"), "card")[0].id! } }), "card")[0];
  const nightUndo = blocksOf(await os.page("kitchen", { path: `day/${today()}` }), "buttons")[0].actions[0];
  assert.equal(nightUndo.label, "Undo Cooked it");
  assert.equal((await kitchen({ kind: "day.uncook", day: today(), saw: store().days[today()].cooked.id })).status, 200);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal((await kitchen({ kind: "day.cooked", day: today(), saw: { kind: "dish", dish: other.id }, rev: other.rev })).status, 200); // marked again, on the OS's own screen
  const again = store().days[today()].cooked;
  await refused(os.page("kitchen", { act: { id: "uncook", row: marked.id! } }), "failed", /changed since you opened it/);
  await refused(os.page("kitchen", { path: `day/${today()}`, act: { id: nightUndo.id } }), "failed", /changed since you opened it/);
  assert.deepEqual(store().days[today()].cooked, again, "the newer mark stays");
  assert.equal((await kitchen({ kind: "day.uncook", day: today(), saw: store().days[today()].cooked.id })).status, 200);
  // Clear this night names the dinner it clears
  const day = addDays(today(), 3), path = `day/${day}`;
  assert.equal((await kitchen({ kind: "day.set", day, dinner: { kind: "out" } })).status, 200);
  const clear = blocksOf(await os.page("kitchen", { path }), "buttons")[0].actions.find((a) => a.label === "Clear this night")!;
  assert.equal((await kitchen({ kind: "day.set", day, dinner: { kind: "leftovers" } })).status, 200);
  await refused(os.page("kitchen", { path, act: { id: clear.id } }), "failed", /changed since you opened it/);
  assert.deepEqual(store().days[day].dinner, { kind: "leftovers" }, "the night as it is now isn't cleared");
  assert.equal((await kitchen({ kind: "day.set", day: today(), dinner: was })).status, 200);
});

test("final round 12: Trip done asks what was paid in plain words when nothing on the list is WIC", async () => {
  const kitchen = (a: unknown) => client(os.box).post("/os/api/family/kitchen/do", a);
  const list = await os.page("kitchen", { path: "list" }), week = list.actions![0].id.split("~")[1];
  const wic = blocksOf(list, "row").filter((r) => r.value === "WIC" || /WIC/.test(r.sub ?? "")).map((r) => r.id!.split("|").at(-1)!);
  assert.ok(wic.length >= 1);
  for (const key of wic) assert.equal((await kitchen({ kind: "list.wic", week, key, wic: false })).status, 200);
  try {
    const page = await os.page("kitchen", { path: "list" });
    assert.equal(page.actions![0].ask!.hint, "What you paid, if you have it. You can leave it empty.");
  } finally { for (const key of wic) await kitchen({ kind: "list.wic", week, key, wic: true }); }
});

test("final round 11: something bought this evening says it was bought today, in the kitchen's own time zone", async () => {
  const kept = readFileSync(kitchenFile(), "utf8"), s = JSON.parse(kept);
  const [y, m, d] = today().split("-").map(Number);
  // 7 PM here is the next day in UTC
  s.weeks.find((w: any) => w.id === `wk-${addDays(today(), 1)}`).cleanout.done = null; // (an earlier test finished the clean-out)
  // (a round-one item, brought up to round two on the kitchen's own clock, with a date near shopping so the clean-out asks)
  s.house.push({ ...upgradeHouse({ id: "fe00000001", name: "Strawberries", kind: "bought", added: { by: "owner", role: "owner", at: zoned(y, m, d, 19, 0, TZ).toISOString() }, useBy: null, from: null, gone: null }, TZ), useBy: addDays(today(), 1), dated: "typed" });
  writeFileSync(kitchenFile(), JSON.stringify(s), { mode: 0o600 });
  try {
    const one = await os.page("kitchen", { path: "house/item/fe00000001" });
    assert.equal(blocksOf(one, "fields")[0].items.find((f) => f.label === "In the house since")!.value, "Today");
    const clean = await os.page("kitchen", { path: "cleanout" });
    assert.equal(blocksOf(clean, "card").find((c) => c.title === "Strawberries")!.label, "Fridge, in since today · use by tomorrow");
  } finally { writeFileSync(kitchenFile(), kept, { mode: 0o600 }); }
});
