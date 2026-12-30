// Family → Kitchen on a family copy, review round 1 (2026-11-28): the reviewers' repros against two real OS servers
// (the owner's OS and Kira's copy, as in test/kitchen-copy.test.ts). Each one failed on the code before its fix:
// - B1 a copy's second queued edit of a dish, built on its first, never matches an unrelated edit made on the owner's OS
// - B2 a queued Cooked it carries the dinner she saw, and is refused when the owner changed tonight before it got there
// - B5 a full queue refuses the next tap in plain words, and never drops a change the owner's OS hasn't taken
// - B6 an id worked out from her change that's already in use on the owner's OS refuses the change
// - B7 a kitchen her copy didn't keep shows her copy as not in step on the owner's OS
// - B8 a change that already ran, pulled again the next day, is reported as having gone through
// - B9 a refusal's words never reach the owner's OS's journal, only a fixed code
// - A2 a file that can't be read, on either side, is never written over; a change waits rather than being refused
// - D6 a refusal goes away by itself once a later change of the same thing has gone through
// The calendars are the fake helper; the kitchen's clock on both is Monday Dec 7 2026, 6:30 PM. Everything is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { TOKEN, configure, fakeDist, logOf, sandbox, start, stop, type Box } from "./helpers.ts";
import { seededIds, upgradeHouse } from "../src/lib/kitchen.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const SYNC_KEY = "bruceos-family-key-" + "r".repeat(24);
const NOW = zoned(2026, 12, 7, 18, 30, TZ).toISOString();
const TODAY = "2026-12-07";
let bruceBox: Box, copyBox: Box, bruceOs: ChildProcess, copy: ChildProcess;

async function as(base: string, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, { method, headers: { cookie: `bwos=${encodeURIComponent(TOKEN)}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const bruce = (m: string, p: string, b?: unknown) => as(bruceBox.base, m, p, b);
const kira = (m: string, p: string, b?: unknown) => as(copyBox.base, m, p, b);
const bruceDo = async (a: unknown) => { const r = await bruce("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const herDo = async (a: unknown) => { const r = await kira("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const hers = async () => { const r = await kira("GET", "/os/api/family/kitchen"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const sync = async () => { const r = await bruce("POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };
const bruceFile = (f: string) => join(bruceBox.dir, "data", f);
const copyFile = (f: string) => join(copyBox.dir, "data", f);
const bruceStore = () => JSON.parse(readFileSync(bruceFile("kitchen.json"), "utf8"));
const results = () => JSON.parse(readFileSync(bruceFile("family-sync.json"), "utf8")).kira.results as any[];
const dishOf = (v: any, name: string) => v.dishes.find((d: any) => d.name === name);
const herNotes = async () => ((await kira("GET", "/os/api/notify?limit=50")).data.items ?? []).filter((n: any) => /Fridge clean-out/.test(n.title));
function forge(change: Record<string, unknown>) {
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  // (as her copy keeps a change since round two: kv 2)
  const c = { id: Math.random().toString(16).slice(2, 14).padEnd(12, "0"), at: new Date().toISOString(), kv: 2, ...change, seq: log.seq + 1 };
  writeFileSync(copyFile("family-copy.json"), JSON.stringify({ seq: c.seq, changes: [...log.changes, c] }));
  return c;
}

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
  // her note-sent file can't be read from the start: the note must wait, and the file must stay as it is
  mkdirSync(join(copyBox.dir, "data"), { recursive: true });
  writeFileSync(copyFile("kitchen-copy.json"), "{not json", { mode: 0o600 });
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "300" });
  configure(bruceBox, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } };
  });
  bruceOs = await start(bruceBox, {
    BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  });
  for (const [name, methods, ingredients] of [["Turkey tacos", ["stove"], [{ name: "Tortillas", store: "Corner Market", price: 3 }]],
    ["Salmon bites", ["air-fryer"], [{ name: "Salmon fillets", store: "Club Warehouse", price: 12 }]], ["Slow cooker chili", ["slow-cooker"], [{ name: "Kidney beans", price: 2 }]]] as const)
    await bruceDo({ kind: "dish.add", dish: { name, methods, ingredients } });
  const r = await sync();
  assert.deepEqual([r.ok, r.error], [true, null]);
});
after(async () => { if (bruceOs) await stop(bruceOs); if (copy) await stop(copy); });

test("A2: her note-sent file can't be read, so the weekly note waits and the file is left as it is", async () => {
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal((await herNotes()).length, 0);
  assert.equal(readFileSync(copyFile("kitchen-copy.json"), "utf8"), "{not json");
  rmSync(copyFile("kitchen-copy.json"));
  const end = Date.now() + 10_000;
  while (!(await herNotes()).length && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  await new Promise((r) => setTimeout(r, 900));
  assert.equal((await herNotes()).length, 1, "it goes once the file is gone, once");
});

test("B1 and D6: her second queued edit of a dish, built on her first, is refused with it when Bruce edited it meanwhile; a later edit that goes through clears the line", async () => {
  const v = await hers(), tacos = dishOf(v, "Turkey tacos");
  const one = await herDo({ kind: "dish.edit", id: tacos.id, rev: tacos.rev, dish: { ...tacos, note: "Kira 1" } });
  const shown = dishOf(one.view, "Turkey tacos");
  assert.equal(shown.rev, tacos.rev + 1, "her screen counts up as she edits");
  await herDo({ kind: "dish.edit", id: tacos.id, rev: shown.rev, dish: { ...shown, note: "Kira 2" } });
  // meanwhile, on the owner's OS: an edit of his own takes the dish to the revision her copy had counted up to
  await bruceDo({ kind: "dish.edit", id: tacos.id, rev: tacos.rev, dish: { ...tacos, note: "Bruce's" } });
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8")).changes.filter((c: any) => c.action?.kind === "dish.edit");
  assert.deepEqual([log[0].action.rev, log[0].action.after, log[1].action.after], [tacos.rev, undefined, log[0].id], "sent as made on what Bruce's OS sent, the second on top of the first");
  const r = await sync();
  assert.equal(r.refused, 2, JSON.stringify(r));
  assert.equal(dishOf((await bruce("GET", "/os/api/family/kitchen")).data, "Turkey tacos").note, "Bruce's", "Bruce's edit stands");
  const after = await hers();
  assert.equal(after.copy.refused.filter((x: any) => x.what === "Editing a dish").length, 2);
  // she looks again and makes her edit on the dish as it is now: it goes through, and the two lines go
  const now = dishOf(after, "Turkey tacos");
  await herDo({ kind: "dish.edit", id: now.id, rev: now.rev, dish: { ...now, note: "Kira 3" } });
  assert.equal((await sync()).refused, 0);
  assert.equal(dishOf((await bruce("GET", "/os/api/family/kitchen")).data, "Turkey tacos").note, "Kira 3");
  assert.deepEqual((await hers()).copy.refused, [], "the refusals went away by themselves");
});

test("B1: with nobody else in between, her two queued edits both go through, in order", async () => {
  const v = await hers(), chili = dishOf(v, "Slow cooker chili");
  const one = await herDo({ kind: "dish.edit", id: chili.id, rev: chili.rev, dish: { ...chili, note: "first" } });
  const shown = dishOf(one.view, "Slow cooker chili");
  await herDo({ kind: "dish.edit", id: chili.id, rev: shown.rev, dish: { ...shown, note: "second" } });
  assert.equal((await sync()).refused, 0);
  assert.equal(dishOf((await bruce("GET", "/os/api/family/kitchen")).data, "Slow cooker chili").note, "second");
});

test("B2: a queued Cooked it carries the dinner she saw; Bruce changed tonight before it got there, so it's refused and nothing is used up", async () => {
  const v = await hers(), tacos = dishOf(v, "Turkey tacos"), salmon = dishOf(v, "Salmon bites");
  await herDo({ kind: "day.set", day: TODAY, dinner: { kind: "dish", dish: tacos.id } });
  await sync();
  await herDo({ kind: "day.cooked", day: TODAY, saw: { kind: "dish", dish: tacos.id }, rev: tacos.rev });
  await bruceDo({ kind: "day.set", day: TODAY, dinner: { kind: "dish", dish: salmon.id } });
  const r = await sync();
  assert.equal(r.refused, 1, JSON.stringify(r));
  assert.match(results().at(-1).why, /dinner changed since you opened it/);
  assert.equal(bruceStore().days[TODAY].cooked, null, "Salmon bites isn't marked as cooked");
});

test("B6: an id worked out from her change that's already in use on Bruce's OS refuses the change, in plain words", async () => {
  const id = "c0ffee000001";
  const s = bruceStore();
  s.house.push(upgradeHouse({ id: seededIds(id)(), name: "Something already here", kind: "bought", added: { by: "owner", role: "owner", at: new Date().toISOString() }, useBy: null, from: null, gone: null }));
  writeFileSync(bruceFile("kitchen.json"), JSON.stringify(s), { mode: 0o600 });
  forge({ id, kind: "kitchen", action: { kind: "leftover", what: "Lentil soup" } });
  const r = await sync();
  assert.equal(r.refused, 1, JSON.stringify(r));
  assert.match(results().at(-1).why, /^That clashed with something already on Bruce's OS, so it wasn't saved\. Make the change again\.$/);
  assert.ok(!bruceStore().house.some((h: any) => h.name === "Lentil soup"), "not saved under another id either");
});

test("B8: a change that already ran, pulled again the next day, is reported as having gone through", async () => {
  const v = await hers(), salmon = dishOf(v, "Salmon bites");
  await bruceDo({ kind: "day.set", day: TODAY, dinner: null });
  const c = forge({ kind: "kitchen", action: { kind: "quick.pick", dish: salmon.id, day: TODAY } });
  assert.equal((await sync()).refused, 0);
  // The owner's OS stopped before keeping how it went; by the time it's pulled again, the day has turned
  const st = JSON.parse(readFileSync(bruceFile("family-sync.json"), "utf8"));
  st.kira.cursor = c.seq - 1; st.kira.results = st.kira.results.filter((x: any) => x.id !== c.id);
  writeFileSync(bruceFile("family-sync.json"), JSON.stringify(st));
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  log.changes.find((x: any) => x.id === c.id).at = new Date(Date.now() - 86_400_000).toISOString();
  writeFileSync(copyFile("family-copy.json"), JSON.stringify(log));
  const r = await sync();
  assert.deepEqual([r.refused, r.pulled], [0, 1], JSON.stringify(r));
  assert.equal(results().find((x: any) => x.id === c.id).ok, true);
});

test("B9: a refusal's words never reach Bruce's OS's journal, only a fixed reason code", () => {
  const log = logOf(bruceOs);
  assert.match(log, /a change from kira's copy was refused \(kitchen [0-9a-f]{12}\): kitchen-409/);
  assert.doesNotMatch(log, /Someone changed|Turkey tacos|dinner changed|Lentil soup|clashed/);
});

test("final round 12: a change of a kind Bruce's OS doesn't know never puts its kind in the journal, nor an id that isn't one", async () => {
  forge({ kind: "Kira wants pancakes" });
  forge({ id: "my secret words", kind: "Or this one" });
  const r = await sync();
  assert.equal(r.refused, 2, JSON.stringify(r));
  const log = logOf(bruceOs);
  assert.match(log, /a change from kira's copy was refused \(unknown [0-9a-f]{12}\): unknown-kind/);
  assert.match(log, /a change from kira's copy was refused \(unknown \?\): not-an-answer/);
  assert.doesNotMatch(log, /pancakes|Or this one|secret words/);
});

test("B7: a kitchen her copy didn't keep shows her copy as not in step on Bruce's OS, and it's sent again", async () => {
  renameSync(copyFile("kitchen-feed.json"), copyFile("kitchen-feed.json.kept"));
  mkdirSync(copyFile("kitchen-feed.json")); // her OS can't write it now
  await bruceDo({ kind: "leftover", what: "Tamales" });
  const r = await sync();
  assert.deepEqual([r.ok, r.sent], [false, true]);
  assert.match(r.error, /^Kira's OS didn't take the kitchen it was sent, so it isn't in step\./);
  const copies = (await bruce("GET", "/os/api/family/copies")).data.copies;
  assert.deepEqual([copies[0].behind, !!copies[0].lastError], [true, true]);
  rmSync(copyFile("kitchen-feed.json"), { recursive: true });
  renameSync(copyFile("kitchen-feed.json.kept"), copyFile("kitchen-feed.json"));
  const again = await sync();
  assert.deepEqual([again.ok, again.error], [true, null]);
  assert.ok((await hers()).house.some((h: any) => h.name === "Tamales"), "sent again, though the kitchen hadn't changed since");
  assert.equal((await bruce("GET", "/os/api/family/copies")).data.copies[0].lastError, null);
});

test("A2: what came over can't be read on her OS: the page says so plainly, and the next kitchen from Bruce's OS replaces it", async () => {
  writeFileSync(copyFile("kitchen-feed.json"), "{oops", { mode: 0o600 });
  const r = await kira("GET", "/os/api/family/kitchen");
  assert.equal(r.status, 503);
  assert.equal(r.data.error, "Kitchen couldn't be opened, so nothing was changed. What was saved is kept as it was.");
  assert.equal((await kira("POST", "/os/api/family/kitchen/do", { kind: "leftover", what: "x" })).status, 503);
  await bruceDo({ kind: "leftover", what: "Enchiladas" }); // the next kitchen (one that hasn't changed goes once a minute)
  await sync();
  assert.equal((await kira("GET", "/os/api/family/kitchen")).status, 200);
});

test("A2: her list of changes can't be read: a tap is refused plainly and the list is left as it is", async () => {
  const kept = readFileSync(copyFile("family-copy.json"), "utf8");
  writeFileSync(copyFile("family-copy.json"), "{broken", { mode: 0o600 });
  const r = await kira("POST", "/os/api/family/kitchen/do", { kind: "leftover", what: "Dumplings" });
  assert.equal(r.status, 503);
  assert.match(r.data.error, /couldn't be opened, so nothing was changed/);
  assert.equal(readFileSync(copyFile("family-copy.json"), "utf8"), "{broken");
  writeFileSync(copyFile("family-copy.json"), kept, { mode: 0o600 });
});

test("final round 1: her list of changes that parses but isn't right is refused like a broken one, never given a tap that wouldn't show", async () => {
  const kept = readFileSync(copyFile("family-copy.json"), "utf8");
  for (const bad of ['{"seq":-1,"changes":[]}', '{"seq":2,"changes":[{"seq":3,"id":"aaaaaaaaaaaa","kind":"pass","at":"2026-12-07T00:00:00Z"}]}', '{"seq":4,"changes":[{"seq":2,"id":"aaaaaaaaaaaa","kind":"pass","at":"x"},{"seq":2,"id":"bbbbbbbbbbbb","kind":"pass","at":"x"}]}', '{"seq":1,"changes":[null]}']) {
    writeFileSync(copyFile("family-copy.json"), bad, { mode: 0o600 });
    const r = await kira("POST", "/os/api/family/kitchen/do", { kind: "leftover", what: "Dumplings" });
    assert.equal(r.status, 503, bad);
    assert.match(r.data.error, /couldn't be opened, so nothing was changed/);
    assert.equal(readFileSync(copyFile("family-copy.json"), "utf8"), bad, "left as it is");
  }
  writeFileSync(copyFile("family-copy.json"), kept, { mode: 0o600 });
});

test("final round 1: what came over parses but isn't a kitchen: the page says so plainly instead of failing", async () => {
  const kept = readFileSync(copyFile("kitchen-feed.json"), "utf8");
  const feed = JSON.parse(kept);
  writeFileSync(copyFile("kitchen-feed.json"), JSON.stringify({ ...feed, store: { v: 1, dishes: { unreadable: [1] }, house: { unreadable: [1] } } }), { mode: 0o600 });
  const r = await kira("GET", "/os/api/family/kitchen");
  assert.equal(r.status, 503);
  assert.equal(r.data.error, "Kitchen couldn't be opened, so nothing was changed. What was saved is kept as it was.");
  writeFileSync(copyFile("kitchen-feed.json"), kept, { mode: 0o600 });
});

test("A2: Bruce's kitchen.json can't be read: her change waits for the next pass instead of being refused", async () => {
  await herDo({ kind: "leftover", what: "Pho" });
  const kept = readFileSync(bruceFile("kitchen.json"), "utf8");
  writeFileSync(bruceFile("kitchen.json"), "{broken", { mode: 0o600 });
  const r = await sync();
  assert.deepEqual([r.ok, r.pulled, r.refused], [false, 0, 0], JSON.stringify(r));
  assert.match(r.error, /Kitchen couldn't be opened on Bruce's OS, so kira's changes wait/);
  assert.equal(readFileSync(bruceFile("kitchen.json"), "utf8"), "{broken");
  writeFileSync(bruceFile("kitchen.json"), kept, { mode: 0o600 });
  const again = await sync();
  assert.deepEqual([again.ok, again.pulled, again.refused], [true, 1, 0], JSON.stringify(again));
  assert.ok(bruceStore().house.some((h: any) => h.name === "Pho"));
});

test("final round 4: her tick keeps the price and WIC mark she saw, though Bruce changed the dish before it got there", async () => {
  await bruceDo({ kind: "dish.add", dish: { name: "Cereal bowl", methods: ["no-cook"], ingredients: [{ name: "Milk", store: "Corner Market", price: 6, wic: true }] } });
  const cereal = dishOf((await bruce("GET", "/os/api/family/kitchen")).data, "Cereal bowl");
  await bruceDo({ kind: "day.set", day: "2026-12-09", dinner: { kind: "dish", dish: cereal.id } });
  await sync();
  const v = await hers(), milk = v.shop.items.find((i: any) => i.name === "Milk");
  assert.deepEqual([milk.price, milk.wic], [6, true], "she sees $6 milk, paid with WIC");
  // she ticks it as her screen sends a tick, then closes the trip with no amount typed in
  await herDo({ kind: "list.check", week: v.shop.week, key: milk.key, done: true });
  await herDo({ kind: "trip.done", week: v.shop.week, list: (await hers()).shop.token });
  // before the owner's OS takes them, the owner makes the milk $12 and not WIC
  const now = dishOf((await bruce("GET", "/os/api/family/kitchen")).data, "Cereal bowl");
  await bruceDo({ kind: "dish.edit", id: now.id, rev: now.rev, dish: { ...now, ingredients: [{ ...now.ingredients[0], price: 12, wic: false }] } });
  const r = await sync();
  assert.deepEqual([r.ok, r.refused], [true, 0], JSON.stringify(r));
  const w = bruceStore().weeks.find((x: any) => x.id === v.shop.week);
  assert.deepEqual([w.checked.milk.price, w.checked.milk.wic], [6, true], "the tick is as she saw it");
  assert.equal(w.trip.rough, 0, "and nothing is counted for what WIC paid");
  assert.deepEqual(w.trip.items.filter((i: any) => i.name === "Milk").map((i: any) => [i.price, i.wic, i.got]), [[6, true, true]]);
});

test("B5: a full list of changes on their way refuses the next tap in plain words and drops none of them; once taken, there's room again", async () => {
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  const cursor = JSON.parse(readFileSync(copyFile("family-feed.json"), "utf8")).cursor;
  const waiting = log.changes.filter((c: any) => c.seq > cursor).length;
  // fill it to 500 waiting (the 300 Kitchen allows of its own, and Family answers past them)
  const more: any[] = [];
  for (let k = 0, seq = log.seq; waiting + more.length < 500; k++) more.push({ id: (k + 1).toString(16).padStart(12, "a"), seq: ++seq, at: new Date().toISOString(), kind: "pass", idea: "0000000000" });
  const full = { seq: more.at(-1).seq, changes: [...log.changes, ...more] };
  writeFileSync(copyFile("family-copy.json"), JSON.stringify(full), { mode: 0o600 });
  const before = readFileSync(copyFile("family-copy.json"), "utf8");
  const r = await kira("POST", "/os/api/family/kitchen/do", { kind: "leftover", what: "One too many" });
  assert.equal(r.status, 429);
  assert.equal(r.data.error, "500 changes are already waiting to go to Bruce's OS. Wait until it catches up, then make this one again.");
  assert.equal(readFileSync(copyFile("family-copy.json"), "utf8"), before, "nothing dropped, nothing added");
  // The owner's OS takes a page of them (refused there, as no such idea; what matters is that they're taken)
  await sync();
  const ok = await herDo({ kind: "leftover", what: "Now there's room" });
  assert.equal(ok.pending, true);
  const after = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  const taken = JSON.parse(readFileSync(copyFile("family-feed.json"), "utf8")).cursor;
  const untaken = full.changes.filter((c: any) => c.seq > taken).map((c: any) => c.id);
  assert.ok(untaken.every((id: string) => after.changes.some((c: any) => c.id === id)), "every change not taken yet is still there");
  assert.ok(after.changes.length <= 500);
});
