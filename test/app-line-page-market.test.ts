// The Market's phone page against a throwaway OS and a made-up list (test/phone-pages/market.ts). See the same pages
// with: node scripts/phone-page.ts market [skins|addons|setups|yours|skin/harbor]
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { blocksOf, phone, wordsOf, type Phone } from "./phone-pages/demo.ts";
import { madeUpMarket, PICTURES } from "./phone-pages/market.ts";

const market = madeUpMarket();
let os: Phone;
before(async () => { os = await phone(market.demo); });
after(async () => { await os?.stop(); });
const refused = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (e: any) => e.kind === kind && (!say || say.test(e.message)));
const page = (path = "", more: object = {}) => os.page("market", { path, ...more });
const names = (p: Awaited<ReturnType<Phone["page"]>>) => blocksOf(p, "row").map((r) => r.title);
const press = (p: Awaited<ReturnType<Phone["page"]>>, label: string) => { const a = blocksOf(p, "buttons").flatMap((b) => b.actions).find((x) => x.label === label); assert.ok(a, `a button "${label}"`); return a; };
const active = async () => (await os.owner.get("/os/api/catalog")).data.activeSkin;

test("a look asks nobody for anything; a press brings the list in", async () => {
  const row = (await os.areas()).find((a) => a.id === "market")!;
  assert.deepEqual([row.name, row.group, row.page, row.icon, row.fact], ["Market", "More", true, "store", "Skins, add-ons and setups"]);
  const empty = await page();
  assert.deepEqual([empty.title, empty.blocks, empty.empty], ["Market", [], "Press Look for New to bring the list in."]);
  assert.deepEqual(market.asked, [], "nothing was asked for by looking");
  const got = await page("", { act: { id: "look" } });
  assert.equal(got.say, "That's everything there is right now.");
  assert.deepEqual(market.asked, ["catalog.json"]);
  assert.equal((await os.areas()).find((a) => a.id === "market")!.fact, "2 skins, 1 setup");
});

test("the shelves: the pick first, then each kind, and who made each thing", async () => {
  const all = await page();
  assert.deepEqual(blocksOf(all, "section").map((s) => [s.label, s.count]), [["Picked for You", undefined], ["Skins", "2"], ["Add-ons", "1"], ["Setups", "1"]]);
  assert.deepEqual(names(all), ["Harbor", "Harbor", "Bakery", "Tide Clock", "Front Desk", "Made Something Good?"]);
  assert.equal(blocksOf(all, "row")[2].sub, "Warm like bread. · Sent in by Priya N.");
  assert.deepEqual(blocksOf(all, "row").at(-1)!.open, { url: "https://baselynos.app/market/#/send" });
  assert.deepEqual(all.tabs!.map((t) => [t.label, t.on]), [["All", true], ["Skins", false], ["Add-ons", false], ["Setups", false], ["Yours", false]]);
  assert.deepEqual(names(await page("setups")).slice(0, 1), ["Front Desk"]);
  assert.deepEqual(names(await page("addons")).slice(0, 1), ["Tide Clock"]);
  assert.deepEqual(names(await page("", { q: "bread" })).slice(0, 1), ["Bakery"]);
  assert.equal((await page("", { q: "zebra" })).empty, "Nothing matches that.");
  const ref = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/; // (what the app asks for a picture by: never on screen)
  for (const line of wordsOf(all)) if (!ref.test(line)) assert.doesNotMatch(line, /[0-9a-f]{12}|sha|commit|undefined|\bnull\b|builtin/i, line);
  await refused(page("nope"), "not-found"); await refused(page("skin/gone"), "not-found"); await refused(page("skin/harbor/x"), "not-found");
});

test("every app gets the square covers at the head of a row, and a picture opens only if it's the right one", async () => {
  const rows = blocksOf(await page("skins"), "row").slice(0, 2), face = (r: (typeof rows)[number]) => (r.lead && "picture" in r.lead ? r.lead.picture : undefined);
  assert.deepEqual(rows.map((r) => [r.title, face(r)?.kind]), [["Harbor", "picture"], ["Bakery", "picture"]]);
  assert.deepEqual(blocksOf(await page("skins", { can: ["cardpicture"] }), "card"), [], "a cover never goes where it would be cut to a wide shape");
  const before = market.asked.length;
  const opened = await os.open(face(rows[0])!);
  assert.ok(opened.ok);
  const view = opened.r.view as { as: string; mime: string; transfer: string };
  assert.deepEqual([view.as, view.mime], ["media", "image/webp"]);
  assert.ok((await os.pull(view.transfer)).equals(PICTURES["pictures/harbor/small.webp"]));
  assert.deepEqual(market.asked.slice(before), ["pictures/harbor/small.webp"], "fetched when it's opened, and no sooner");
  assert.deepEqual(blocksOf(await page("skin/harbor"), "pictures")[0].items.map((i) => i.label), ["Cover", "Home", "Phone"]);
  for (const [block, file] of [[blocksOf(await page("", { can: ["cardpicture"] }), "card")[0].picture!, "wide"], [blocksOf(await page("skin/harbor"), "pictures")[0].items[0].file, "cover"]] as const) {
    const got = await os.open(block);
    assert.ok(got.ok);
    assert.ok((await os.pull((got.r.view as { transfer: string }).transfer)).equals(PICTURES[`pictures/harbor/${file}.webp`]));
  }
});

test("a paid skin is absent from picks, shelves, search and direct links on the phone", async () => {
  assert.ok((await os.owner.get("/os/api/catalog")).data.skins.some((s: { id: string }) => s.id === "meadow"));
  for (const path of ["", "skins", "yours"]) assert.doesNotMatch(JSON.stringify(await page(path)), /meadow|price|buy|\$5/i);
  assert.deepEqual(names(await page("", { q: "Meadow" })), []);
  await refused(page("skin/meadow"), "not-found");
});

test("getting a skin and putting it on, then going back", async () => {
  const one = await page("skin/harbor"), get = press(one, "Get and Use");
  assert.equal(get.owner, true, "asks for a face or a fingerprint");
  assert.ok(wordsOf(one).includes("It can't read your files or messages"));
  await refused(page("skin/harbor", { act: { id: "get" } }), "failed", /changed since/);
  await refused(page("skin/bakery", { act: { id: get.id } }), "failed", /changed since/);
  const on = await page("skin/harbor", { act: { id: get.id } });
  assert.match(on.say!, /^Harbor is on\./);
  assert.equal(await active(), "harbor");
  assert.match(on.sub!, /In Use$/);
  assert.deepEqual(names(await page("yours")).slice(0, 1), ["Harbor"]); // (a branch's own add-ons come after it)
  const back = await page("skin/harbor", { act: { id: press(on, "Go Back to the Look It Came With").id } });
  assert.equal(await active(), null);
  assert.ok(press(back, "Use"));
});

test("a press is only for the version that was on screen", async () => {
  const old = press(await page("skin/bakery"), "Get and Use");
  const harbor = press(await page("skin/harbor"), "Use");
  market.newVersion();
  await page("", { act: { id: "look" } });
  await refused(page("skin/harbor", { act: { id: harbor.id } }), "failed", /changed since/);
  assert.ok(press(await page("skin/harbor"), "Update"));
  assert.equal(press(await page("skin/bakery"), "Get and Use").id, old.id, "the one that didn't change still works");
});

test("a setup and an add-on say where to install them, with no button to do it here", async () => {
  for (const [path, say] of [["setup/front-desk", /You see every piece/], ["addon/tide-clock", /An add-on runs there/]] as const) {
    const one = await page(path);
    assert.equal(blocksOf(one, "buttons").length, 0);
    assert.ok(wordsOf(one).some((w) => say.test(w)), wordsOf(one).join("\n"));
  }
  assert.ok(wordsOf(await page("setup/front-desk")).includes("Puts on Harbor"));
  assert.ok(!wordsOf(await page("setup/front-desk")).some((w) => /Standard layout/.test(w)));
});

test("switched off, it's gone from the phone and the OS doesn't serve the list; Skin Studio stays", async () => {
  await os.feature("market", false);
  assert.equal((await os.areas()).some((a) => a.id === "market"), false);
  await assert.rejects(page());
  assert.equal((await os.owner.get("/os/api/catalog")).status, 404);
  assert.equal((await os.owner.post("/os/api/catalog/studio/default", { skin: null })).status, 200);
  await os.feature("market", true);
  assert.ok((await page()).blocks.length);
});
