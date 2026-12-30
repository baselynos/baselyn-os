// Family → Kitchen on a family copy (Kira OS keeping the owner's; server/kitchen-copy.ts there, server/family-sync.ts and
// server/kitchen.ts here; AGENTS.md §6t, docs/FAMILY-KITCHEN.md). Two real OS servers, as in test/family-copy.test.ts.
// What it guards:
// - The kitchen rides the family sync: it reaches her copy only while Kitchen is on at the owner's OS, and reads there
//   exactly as her family sign-in reads it on the owner's OS. Absent until the first one arrives; gone when Kitchen is off.
// - Her changes show at once, go back in the order she made them, run as her family sign-in (the name from the sync
//   key, never what the change claims), and run once however often they're pulled. The ids a change makes line up on
//   both sides, so a change naming one (that leftover: used up) works before the sync and after.
// - What the owner's OS refuses (a dish edit made on an older version, Quick dinner from last night, anything that isn't a
//   Kitchen change) shows on her screen in plain words. A copy not heard from for 15 minutes says it's catching up and
//   still takes her taps. Loading dishes from a file stays the owner's. Agents get nothing.
// - Her own OS raises the weekly note, from the hour the owner's settings say, once.
// The calendars are the fake helper (test/fixtures/fake-gcal.py); the kitchen's clock on both is fixed with
// BWOS_KITCHEN_NOW (Monday Dec 7 2026, 6:30 PM: shopping tomorrow). Everything here is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const KIRA = "kira-family-token-" + "f".repeat(24);
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const NOW = zoned(2026, 12, 7, 18, 30, TZ).toISOString();
const TODAY = "2026-12-07";
let bruceBox: Box, copyBox: Box, bruceOs: ChildProcess, copy: ChildProcess;

async function as(base: string, token: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, {
    method, redirect: "manual",
    headers: { ...(token ? { cookie: `bwos=${encodeURIComponent(token)}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const bruce = (m: string, p: string, b?: unknown) => as(bruceBox.base, TOKEN, m, p, b);
const kiraSignin = (m: string, p: string, b?: unknown) => as(bruceBox.base, KIRA, m, p, b);
/** Kira on her own OS: she's its owner. */
const kira = (m: string, p: string, b?: unknown) => as(copyBox.base, TOKEN, m, p, b);
const bruceDo = async (a: unknown) => { const r = await bruce("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const herDo = async (a: unknown) => { const r = await kira("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const hers = async () => { const r = await kira("GET", "/os/api/family/kitchen"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const sync = async () => { const r = await bruce("POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };
const monthPath = "/os/api/family/month?from=2026-12-01&to=2026-12-31";
const bruceStore = () => JSON.parse(readFileSync(join(bruceBox.dir, "data", "kitchen.json"), "utf8"));
const copyFile = (f: string) => join(copyBox.dir, "data", f);
const dishId = (v: any, name: string) => v.dishes.find((d: any) => d.name === name).id;
const until = async (what: () => Promise<boolean>, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await what()) return; await new Promise((r) => setTimeout(r, 150)); } throw new Error("timed out waiting"); };
/** Write straight into the copy's own list of changes, the way someone with the run of Kira's VM could. */
function forge(change: Record<string, unknown>) {
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  // (as her copy keeps a change since round two: kv 2)
  const c = { id: Math.random().toString(16).slice(2, 14).padEnd(12, "0"), at: new Date().toISOString(), kv: 2, ...change, seq: log.seq + 1 };
  writeFileSync(copyFile("family-copy.json"), JSON.stringify({ seq: c.seq, changes: [...log.changes, c] }));
  return c;
}
const withoutCopy = (v: any) => { const { copy: _c, ...rest } = v; return rest; };
const herNotes = async () => ((await kira("GET", "/os/api/notify?limit=50")).data.items ?? []).filter((n: any) => /Fridge clean-out/.test(n.title));

before(async () => {
  bruceBox = await sandbox();
  copyBox = await sandbox();
  const state = join(bruceBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(copyBox, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
    c.family = { replica: true };
  });
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "300" });
  configure(bruceBox, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } };
  });
  // the passes run when a test says so (Sync now), so what each one takes is known
  bruceOs = await start(bruceBox, {
    BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  });
});
after(async () => { if (bruceOs) await stop(bruceOs); if (copy) await stop(copy); });

test("before a kitchen comes over, her copy has Kitchen switched on but nothing to show, and says so", async () => {
  const shell = JSON.parse(String((await kira("GET", "/")).data).match(/window\.__BWOS_INSTANCE__=(\{.*?\});/)![1]);
  assert.ok(!shell.absent.includes("kitchen") && shell.features.kitchen, "the switch is there on a copy");
  const r = await kira("GET", "/os/api/family/kitchen");
  assert.equal(r.status, 409);
  assert.match(r.data.error, /hasn't come over/);
  assert.equal((await kira("POST", "/os/api/family/kitchen/do", { kind: "leftover", what: "Soup" })).status, 409);
  // The owner's kitchen, made up: three dishes, and the evening note at 8 PM for now
  for (const [name, methods, ingredients] of [["Turkey tacos", ["stove"], [{ name: "Tortillas", store: "Corner Market", price: 3 }, { name: "Ground turkey", store: "Corner Market", price: 6 }]],
    ["Salmon bites", ["air-fryer"], [{ name: "Salmon fillets", store: "Club Warehouse", price: 12 }]], ["Slow cooker chili", ["slow-cooker"], [{ name: "Kidney beans", store: "Corner Market", price: 2 }]]] as const)
    await bruceDo({ kind: "dish.add", dish: { name, methods, ingredients } });
  await bruceDo({ kind: "settings", settings: { remindHour: 20 } });
});

test("a sync sends the kitchen as her family sign-in sees it on Bruce's OS, and keeps it on her disk 600, with no more than it needs", async () => {
  const r = await sync();
  assert.deepEqual([r.ok, r.sent, r.error], [true, true, null]);
  const v = await hers(), signin = (await kiraSignin("GET", "/os/api/family/kitchen")).data;
  assert.deepEqual(withoutCopy(v), signin, "the same page");
  assert.equal(v.today, TODAY);
  assert.deepEqual([v.copy.person, v.copy.owner, v.copy.stale, v.copy.pending, v.copy.refused], ["kira", "Bruce", false, 0, []]);
  assert.equal((await kira("GET", monthPath)).data.copy.kitchen, true, "the Family screen shows Month | Kitchen");
  assert.equal(statSync(copyFile("kitchen-feed.json")).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(copyFile("kitchen-feed.json"), "utf8"), /"copied"/);
});

let leftoverId = "";
test("her changes show at once, go back in the order she made them, as her, and the ids they make line up", async () => {
  const v0 = await hers();
  await herDo({ kind: "day.set", day: TODAY, dinner: { kind: "dish", dish: dishId(v0, "Slow cooker chili") } });
  await herDo({ kind: "day.set", day: TODAY, dinner: { kind: "dish", dish: dishId(v0, "Turkey tacos") } });
  const added = await herDo({ kind: "leftover", what: "Fried rice" });
  leftoverId = added.view.house.find((h: any) => h.name === "Fried rice").id;
  const used = await herDo({ kind: "house.gone", id: leftoverId, how: "used", rev: added.view.house.find((h: any) => h.id === leftoverId).rev }); // names what she just made
  const listed = await herDo({ kind: "list.add", week: v0.shop.week, name: "Napkins", store: "Corner Market", price: 4 });
  assert.equal(used.pending, true);
  // at once, on her screen; nothing on the owner's yet
  assert.equal(listed.view.tonight.dinner.dish, dishId(v0, "Turkey tacos"));
  assert.ok(listed.view.shop.items.some((i: any) => i.name === "Napkins"));
  assert.ok(!listed.view.house.some((h: any) => h.id === leftoverId), "used up already, here");
  assert.equal((await hers()).copy.pending, 5);
  assert.equal((await bruce("GET", "/os/api/family/kitchen")).data.tonight.dinner?.dish ?? null, (await kiraSignin("GET", "/os/api/family/kitchen")).data.tonight.dinner?.dish ?? null);
  assert.notEqual((await bruce("GET", "/os/api/family/kitchen")).data.tonight.dinner?.dish, dishId(v0, "Turkey tacos"));

  const r = await sync();
  assert.deepEqual([r.ok, r.pulled, r.refused], [true, 5, 0], JSON.stringify(r));
  const b = (await bruce("GET", "/os/api/family/kitchen")).data;
  assert.equal(b.tonight.dinner.dish, dishId(v0, "Turkey tacos"), "the later one wins: they ran in order");
  assert.deepEqual([b.tonight.set.by, b.tonight.set.role], ["kira", "family"]);
  const rice = bruceStore().house.find((h: any) => h.name === "Fried rice");
  assert.equal(rice.id, leftoverId, "the same id on both sides");
  assert.deepEqual([rice.gone?.how, rice.gone?.by, rice.added.by], ["used", "kira", "kira"]);
  assert.ok(b.shop.items.some((i: any) => i.name === "Napkins"));
  const after = await hers();
  assert.equal(after.copy.pending, 0);
  assert.deepEqual(withoutCopy(after), (await kiraSignin("GET", "/os/api/family/kitchen")).data, "her screen is Bruce's OS's again");
});

test("a change pulled twice (Bruce's OS stopped halfway through a pass) is run once", async () => {
  const st = JSON.parse(readFileSync(join(bruceBox.dir, "data", "family-sync.json"), "utf8"));
  st.kira.cursor = 0; st.kira.results = [];
  writeFileSync(join(bruceBox.dir, "data", "family-sync.json"), JSON.stringify(st));
  const r = await sync();
  assert.equal(r.refused, 0, JSON.stringify(r));
  const s = bruceStore();
  assert.equal(s.house.filter((h: any) => h.name === "Fried rice").length, 1);
  assert.equal(s.weeks.flatMap((w: any) => w.own).filter((o: any) => o.name === "Napkins").length, 1);
});

test("WIC marks set on her copy show at once, go through as her ordinary changes, and read the same on Bruce's OS", async () => {
  // Salmon bites on Wednesday puts its salmon on tomorrow's list
  const v0 = (await herDo({ kind: "day.set", day: "2026-12-09", dinner: { kind: "dish", dish: dishId(await hers(), "Salmon bites") } })).view;
  const napkins = v0.shop.items.find((i: any) => i.name === "Napkins");
  const dishItem = v0.shop.items.find((i: any) => i.name === "Salmon fillets");
  assert.ok(napkins && dishItem && !napkins.wic && !dishItem.wic, "the list has an item she added and one from a dish");
  const chili = v0.dishes.find((d: any) => d.name === "Slow cooker chili");
  await herDo({ kind: "list.wic", week: v0.shop.week, key: napkins.key, wic: true });
  await herDo({ kind: "list.wic", week: v0.shop.week, key: dishItem.key, wic: true });
  const edited = await herDo({ kind: "dish.edit", id: chili.id, rev: chili.rev, dish: { ...chili, ingredients: chili.ingredients.map((i: any) => ({ ...i, wic: true })) } });
  // at once on her screen: the two marks, left out of the total
  const shown = edited.view.shop;
  assert.deepEqual(shown.items.filter((i: any) => i.wic).map((i: any) => i.key).sort(), [napkins.key, dishItem.key].sort());
  assert.equal(shown.wic, 2);
  assert.equal(shown.total, Math.round(v0.shop.total - (napkins.price ?? 0) - (dishItem.price ?? 0)));
  assert.equal(edited.view.dishes.find((d: any) => d.id === chili.id).ingredients[0].wic, true);
  assert.equal(edited.view.copy.pending, 4);
  const r = await sync();
  assert.deepEqual([r.pulled, r.refused], [4, 0], JSON.stringify(r));
  const b = (await bruce("GET", "/os/api/family/kitchen")).data;
  assert.deepEqual([b.shop.wic, b.shop.total], [shown.wic, shown.total], "the same on Bruce's OS");
  const st = bruceStore(), wk = st.weeks.find((w: any) => w.id === v0.shop.week);
  assert.equal(wk.own.find((o: any) => o.name === "Napkins").wic, true, "her own item carries its mark");
  assert.equal(wk.wic[dishItem.key], true, "a dish's item: this trip's mark");
  assert.deepEqual([st.dishes.find((d: any) => d.id === chili.id).ingredients[0].wic, st.dishes.find((d: any) => d.id === chili.id).changed.by], [true, "kira"]);
  assert.deepEqual(withoutCopy(await hers()), (await kiraSignin("GET", "/os/api/family/kitchen")).data, "her screen is Bruce's OS's again");
});

test("whoever a change claims, it's hers; anything that isn't a Kitchen change, and Quick dinner from last night, are refused", async () => {
  const v = await hers();
  forge({ kind: "kitchen", action: { kind: "leftover", what: "Soup" }, by: "bruce", role: "owner", name: "bruce" });
  const bogus = forge({ kind: "kitchen", action: { kind: "import", dishes: [] } });
  const late = forge({ kind: "kitchen", action: { kind: "quick.pick", dish: dishId(v, "Salmon bites") }, at: new Date(Date.now() - 86_400_000).toISOString() });
  const r = await sync();
  assert.deepEqual([r.pulled, r.refused], [1, 2], JSON.stringify(r));
  const soup = bruceStore().house.find((h: any) => h.name === "Soup");
  assert.deepEqual([soup.added.by, soup.added.role], ["kira", "family"]);
  const results = JSON.parse(readFileSync(join(bruceBox.dir, "data", "family-sync.json"), "utf8")).kira.results;
  assert.match(results.find((x: any) => x.id === bogus.id).why, /isn't something Kitchen does/);
  assert.match(results.find((x: any) => x.id === late.id).why, /earlier night's dinner/);
  assert.notEqual((await bruce("GET", "/os/api/family/kitchen")).data.tonight.dinner.dish, dishId(v, "Salmon bites"));
});

test("a dish edit made on an older version is refused on Bruce's OS, and her screen says why in plain words", async () => {
  const v = await hers(), tacos = v.dishes.find((d: any) => d.name === "Turkey tacos");
  await bruceDo({ kind: "dish.edit", id: tacos.id, rev: tacos.rev, dish: { ...tacos, note: "Bruce's change" } });
  const mine = await herDo({ kind: "dish.edit", id: tacos.id, rev: tacos.rev, dish: { ...tacos, name: "Kira's tacos" } });
  assert.ok(mine.view.dishes.some((d: any) => d.name === "Kira's tacos"), "shown at once on her copy");
  const r = await sync();
  assert.equal(r.refused, 1);
  const after = await hers(), no = after.copy.refused.find((x: any) => x.what === "Editing a dish");
  assert.ok(after.copy.refused.length <= 3, "the last few, from the last hour");
  assert.match(no.why, /^Someone changed Turkey tacos since you opened it\. Look again/);
  assert.ok(after.dishes.some((d: any) => d.name === "Turkey tacos" && d.note === "Bruce's change") && !after.dishes.some((d: any) => d.name === "Kira's tacos"));
});

test("loading dishes from a file stays Bruce's; agents get nothing of her copy's Kitchen", async () => {
  const r = await kira("POST", "/os/api/family/kitchen/import", { dishes: [{ name: "Pie" }] });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Loading dishes from a file is done on Bruce's own OS/);
  const agent = await as(copyBox.base, null, "GET", "/os/api/family/kitchen", undefined, { authorization: `Bearer ${AGENT_KEY}` });
  assert.equal(agent.status, 403);
  // a change her copy can't take is refused there, at once, in the same words
  const bad = await kira("POST", "/os/api/family/kitchen/do", { kind: "house.gone", id: "0000000000", how: "used" });
  assert.equal(bad.status, 404);
  assert.match(bad.data.error, /isn't in the house list/);
});

test("not heard from Bruce's OS for 15 minutes: it says it's catching up, and her taps still queue", async () => {
  const f = JSON.parse(readFileSync(copyFile("kitchen-feed.json"), "utf8"));
  f.at = new Date(Date.now() - 20 * 60_000).toISOString();
  writeFileSync(copyFile("kitchen-feed.json"), JSON.stringify(f), { mode: 0o600 });
  const v = await hers();
  assert.equal(v.copy.stale, true);
  const r = await herDo({ kind: "staple", key: "salt", state: "out" }).catch(() => null);
  assert.equal(r, null, "a staple no dish uses isn't one (refused here, as there)");
  const ok = await herDo({ kind: "leftover", what: "Pasta" });
  assert.equal(ok.view.copy.pending, 1);
  await sync();
  assert.equal((await hers()).copy.stale, false);
  assert.ok(bruceStore().house.some((h: any) => h.name === "Pasta"));
});

test("her own OS raises the weekly note the evening before the shopping day, from Bruce's hour, once", async () => {
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal((await herNotes()).length, 0, "Bruce's hour is 8 PM; it's 6:30");
  await bruceDo({ kind: "settings", settings: { remindHour: 18 } });
  await sync();
  await until(async () => (await herNotes()).length > 0);
  await new Promise((r) => setTimeout(r, 1200));
  const notes = await herNotes();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, "Fridge clean-out tonight. Next week's dinners and the shopping list are ready.");
});

test("Kitchen switched off at Bruce's OS: her Kitchen goes, and what she'd queued is refused; switched on, it's back", async () => {
  await herDo({ kind: "leftover", what: "Curry" });
  assert.equal((await bruce("PUT", "/os/api/features", { kitchen: false })).status, 200);
  const r = await sync();
  assert.equal(r.refused, 1);
  assert.equal((await kira("GET", "/os/api/family/kitchen")).status, 409);
  assert.equal((await kira("GET", monthPath)).data.copy.kitchen, false);
  assert.doesNotMatch(readFileSync(copyFile("kitchen-feed.json"), "utf8"), /Turkey tacos/, "what came over is gone from her disk");
  const why = JSON.parse(readFileSync(join(bruceBox.dir, "data", "family-sync.json"), "utf8")).kira.results.at(-1).why;
  assert.match(why, /Kitchen is switched off on Bruce's OS/);
  assert.equal((await bruce("PUT", "/os/api/features", { kitchen: true })).status, 200);
  await sync();
  assert.ok((await hers()).dishes.length >= 3);
  assert.ok(!bruceStore().house.some((h: any) => h.name === "Curry"));
});
