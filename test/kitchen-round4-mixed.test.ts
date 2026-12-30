// Family → Kitchen round four across versions: her copy and the owner's OS on different code. Whoever renames last sets
// the barcode's name now; a change made under that rule travels in round four's envelope (kv 4), which only an owner's
// OS that says "names" is sent, and an older one leaves waiting with everything after it (nothing lost on a rollback).
// A copy whose owner's OS is older keeps the older rule and says so; an older copy's change is taken by the older rule,
// as that copy showed it. Two real OS servers on this code; with BWOS_OLD_OS pointing at a checkout of round three's
// main (e4b350c0), also each side on the old code. A fake Open Food Facts on this machine; nothing reaches the network.
// Every product and person here is made up.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles", FAM = "family@test.example";
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const NOW = zoned(2026, 12, 7, 11, 0, TZ).toISOString();
const OLD = process.env.BWOS_OLD_OS && existsSync(join(process.env.BWOS_OLD_OS, "server", "index.ts")) ? process.env.BWOS_OLD_OS : null;
const OLD_SKIP = !OLD && "set BWOS_OLD_OS to a checkout of round three's main (e4b350c0)";
const MILK = "0012345678905", OATS = "4006381333931";
const running: ChildProcess[] = [];
after(async () => { for (const c of running) await stop(c); });

async function as(base: string, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, { method, headers: { cookie: `bwos=${encodeURIComponent(TOKEN)}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const read = (box: Box, f: string) => JSON.parse(readFileSync(join(box.dir, "data", f), "utf8"));
const write = (box: Box, f: string, data: unknown) => writeFileSync(join(box.dir, "data", f), JSON.stringify(data), { mode: 0o600 });

/** Her copy and the owner's OS, each on this code (undefined) or another checkout; the owner's kitchen has made-up oat
 *  milk and oats by barcode, named by the owner, and the month has gone over once. */
async function pair(copyOn: string | undefined, ownerOn: string | undefined) {
  const ownerBox = await sandbox(), copyBox = await sandbox();
  const state = join(ownerBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(copyBox, (c) => { c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] }; c.family = { replica: true }; });
  running.push(await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000" }, copyOn));
  configure(ownerBox, (c) => { c.instance = { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } }; });
  const ownerEnv = {
    BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000", BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py",
    BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  };
  let owner = await start(ownerBox, ownerEnv, ownerOn);
  running.push(owner);
  const restartOwner = async (on: string | undefined) => { await stop(owner); running.splice(running.indexOf(owner), 1); owner = await start(ownerBox, ownerEnv, on); running.push(owner); };
  const sync = async () => { const r = await as(ownerBox.base, "POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };
  const hers = async () => { const r = await as(copyBox.base, "GET", "/os/api/family/kitchen"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const herDo = async (a: unknown) => { const r = await as(copyBox.base, "POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const ownerDo = async (a: unknown) => { const r = await as(ownerBox.base, "POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  await ownerDo({ kind: "house.add", name: "Made-up oat milk", code: MILK, place: "fridge", how: "level" });
  await ownerDo({ kind: "house.add", name: "Made-up rolled oats", code: OATS, place: "pantry", how: "count", count: "1" });
  assert.equal((await sync()).ok, true);
  const ownerStore = () => read(ownerBox, "kitchen.json");
  const herThing = async (name: string) => (await hers()).house.find((h: any) => h.name === name && !h.gone);
  return { ownerBox, copyBox, sync, hers, herDo, ownerDo, ownerStore, herThing, restartOwner };
}
/** Her queued changes as the copy keeps them (server/family-copy.ts). */
const queued = (box: Box) => read(box, "family-copy.json").changes.filter((c: any) => c.kind === "kitchen");

test("both on this code: her rename sets the barcode's name for the house, then the owner's rename sets it back: whoever renames last", async () => {
  const { sync, herDo, ownerDo, ownerStore, herThing, copyBox } = await pair(undefined, undefined);
  const milk = await herThing("Made-up oat milk");
  const r = await herDo({ kind: "house.change", id: milk.id, rev: milk.rev, name: "Made-up barista oat milk", place: "pantry" });
  assert.equal(r.note, "Renamed. The house will call this barcode Made-up barista oat milk from now on.", "her copy says what it will be, before it's sent");
  assert.equal(queued(copyBox).at(-1).kv, 4, "in round four's envelope");
  const s1 = await sync();
  assert.deepEqual([s1.ok, s1.pulled, s1.refused], [true, 1, 0], JSON.stringify(s1));
  let s = ownerStore();
  assert.deepEqual([s.codes[MILK].name, s.codes[MILK].place, s.codes[MILK].by.role], ["Made-up barista oat milk", "pantry", "family"], "the name and the usual place are hers now");
  // a scan of that barcode on the owner's OS adds it by her name
  const scanned = await ownerDo({ kind: "scan", code: MILK });
  assert.equal(scanned.view.house.filter((h: any) => h.code === MILK && !h.gone).length >= 1, true);
  // and the owner renaming last sets it back
  const now = ownerStore().house.find((h: any) => h.code === MILK && !h.gone);
  await ownerDo({ kind: "house.change", id: now.id, rev: now.rev, name: "Made-up oat milk" });
  s = ownerStore();
  assert.equal(s.codes[MILK].name, "Made-up oat milk");
  await sync();
  assert.ok(await herThing("Made-up oat milk"), "her copy shows the owner's last word");
});

test("her copy, told by an owner's OS not yet updated (no \"names\"): a rename is hers only, it says why, goes in an older envelope and lands that way", async () => {
  const { sync, herDo, ownerStore, herThing, copyBox, hers } = await pair(undefined, undefined);
  // (the month as an owner's OS from before round four sent it: no "names", no "pictures")
  const feed = read(copyBox, "kitchen-feed.json");
  write(copyBox, "kitchen-feed.json", { ...feed, has: feed.has.filter((h: string) => h !== "names" && h !== "pictures") });
  const milk = await herThing("Made-up oat milk");
  const r = await herDo({ kind: "house.change", id: milk.id, rev: milk.rev, name: "Made-up barista oat milk" });
  assert.equal(r.note, "Renamed this one only. The house still calls this barcode Made-up oat milk until Bruce's OS updates.");
  assert.ok(queued(copyBox).at(-1).kv <= 3, "an envelope the older owner's OS takes");
  const done = await sync();
  assert.deepEqual([done.ok, done.pulled, done.refused], [true, 1, 0]);
  const s = ownerStore();
  assert.equal(s.house.find((h: any) => h.id === milk.id).name, "Made-up barista oat milk");
  assert.equal(s.codes[MILK].name, "Made-up oat milk", "landed as her copy showed it: the barcode's name stays");
  assert.equal((await hers()).copy.pending, 0);
});

test("a change newer than the owner's OS knows (kv above 5) waits, with everything after it; nothing is lost, and it goes once the owner's OS knows it", async () => {
  const { sync, herDo, ownerStore, herThing, copyBox } = await pair(undefined, undefined);
  const milk = await herThing("Made-up oat milk"), oats = await herThing("Made-up rolled oats");
  await herDo({ kind: "house.change", id: milk.id, rev: milk.rev, name: "Made-up barista oat milk" });
  await herDo({ kind: "house.more", id: oats.id, rev: oats.rev });
  // (her first change as a newer copy would send it: an envelope this owner's OS doesn't know yet)
  const log = read(copyBox, "family-copy.json"), first = log.changes.findIndex((c: any) => c.kind === "kitchen" && c.action?.kind === "house.change");
  log.changes[first] = { ...log.changes[first], kv: 6 };
  write(copyBox, "family-copy.json", log);
  const waiting = await sync();
  assert.match(String(waiting.waiting ?? waiting.note ?? JSON.stringify(waiting)), /needs its update/);
  let s = ownerStore();
  assert.deepEqual([s.codes[MILK].name, s.house.find((h: any) => h.id === oats.id).count], ["Made-up oat milk", 1], "neither taken: the one after waits too");
  log.changes[first] = { ...log.changes[first], kv: 4 };
  write(copyBox, "family-copy.json", log);
  const went = await sync();
  assert.deepEqual([went.ok, went.pulled], [true, 2], JSON.stringify(went));
  s = ownerStore();
  assert.deepEqual([s.codes[MILK].name, s.house.find((h: any) => h.id === oats.id).count], ["Made-up barista oat milk", 2]);
  assert.equal((await sync()).pulled, 0, "nothing done twice");
});

test("three quarters full, a number of days and the plain picture go in an envelope of their own, so an owner's OS from before them leaves them waiting whole", async () => {
  const { sync, herDo, ownerStore, herThing, copyBox } = await pair(undefined, undefined);
  const milk = await herThing("Made-up oat milk");
  await herDo({ kind: "house.change", id: milk.id, rev: milk.rev, days: 3 });
  const day = ownerStore() && read(copyBox, "family-copy.json").changes.at(-1).action.said;
  await herDo({ kind: "house.change", id: milk.id, rev: (await herThing("Made-up oat milk")).rev, look: "plain" });
  await herDo({ kind: "house.add", name: "Made-up ketchup", how: "level", level: "full", most: true });
  await herDo({ kind: "house.add", name: "Made-up rice" });
  assert.deepEqual(queued(copyBox).map((c: any) => c.kv === 5), [true, true, true, false]);
  assert.match(day, /^\d{4}-\d{2}-\d{2}$/, "and the days say which day they count from");
  const r = await sync();
  assert.deepEqual([r.ok, r.pulled, r.refused], [true, 4, 0], JSON.stringify(r));
  const s = ownerStore(), now = s.house.find((h: any) => h.id === milk.id), k = s.house.find((h: any) => h.name === "Made-up ketchup");
  assert.deepEqual([(Date.parse(now.useBy) - Date.parse(day)) / 86_400_000, now.dated, s.codes[MILK].look, k.level, k.most], [3, "guess", "plain", "full", true]);
});

test("an older copy's rename (round three's envelope) is taken by the older rule, as that copy showed it: the barcode keeps its name", async () => {
  const { sync, herDo, ownerStore, herThing, copyBox } = await pair(undefined, undefined);
  const milk = await herThing("Made-up oat milk");
  await herDo({ kind: "house.change", id: milk.id, rev: milk.rev, name: "Made-up barista oat milk" });
  const log = read(copyBox, "family-copy.json"), last = log.changes.length - 1;
  log.changes[last] = { ...log.changes[last], kv: 2 };
  write(copyBox, "family-copy.json", log);
  const r = await sync();
  assert.deepEqual([r.ok, r.pulled, r.refused], [true, 1, 0]);
  const s = ownerStore();
  assert.deepEqual([s.house.find((h: any) => h.id === milk.id).name, s.codes[MILK].name], ["Made-up barista oat milk", "Made-up oat milk"]);
});

test("her copy on round three's code against this owner's OS: her rename lands as her copy showed it, the month and pictures don't trip it", { skip: OLD_SKIP }, async () => {
  const { sync, herDo, ownerStore, herThing, ownerBox, hers } = await pair(OLD!, undefined);
  // (a picture the owner's OS keeps: an older copy isn't sent it, and the pass still goes)
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(ownerBox.dir, "data", "kitchen-pics"), { recursive: true, mode: 0o700 });
  const sharp = (await import("sharp")).default;
  writeFileSync(join(ownerBox.dir, "data", "kitchen-pics", `${MILK}.webp`), await sharp({ create: { width: 100, height: 100, channels: 3, background: "#eee" } }).webp().toBuffer(), { mode: 0o600 });
  const milk = await herThing("Made-up oat milk");
  const r = await herDo({ kind: "house.change", id: milk.id, rev: milk.rev, name: "Made-up barista oat milk" });
  assert.match(r.note, /this one only/i, "the older copy says the barcode keeps its name");
  const done = await sync();
  assert.deepEqual([done.ok, done.pulled, done.refused], [true, 1, 0], JSON.stringify(done));
  const s = ownerStore();
  assert.deepEqual([s.house.find((h: any) => h.id === milk.id).name, s.codes[MILK].name], ["Made-up barista oat milk", "Made-up oat milk"]);
  const v = await hers();
  assert.deepEqual([v.copy.pending, v.copy.refused?.length ?? 0, v.pics], [0, 0, undefined]);
});

test("her copy on this code against an owner's OS on round three's code: the older rule, said plainly; nothing waits for ever", { skip: OLD_SKIP }, async () => {
  const { sync, herDo, ownerStore, herThing, hers } = await pair(undefined, OLD!);
  const milk = await herThing("Made-up oat milk");
  const r = await herDo({ kind: "house.change", id: milk.id, rev: milk.rev, name: "Made-up barista oat milk" });
  assert.equal(r.note, "Renamed this one only. The house still calls this barcode Made-up oat milk until Bruce's OS updates.");
  const done = await sync();
  assert.deepEqual([done.ok, done.pulled, done.refused], [true, 1, 0], JSON.stringify(done));
  assert.deepEqual([ownerStore().codes[MILK].name, (await hers()).copy.pending], ["Made-up oat milk", 0]);
  assert.equal((await hers()).pics, undefined, "an older owner's OS sends no pictures: nothing is drawn");
});

test("her rename made under round four's rule, then the owner's OS rolled back to round three's: it waits, and goes once the owner's OS is back", { skip: OLD_SKIP }, async () => {
  const { sync, herDo, ownerStore, herThing, restartOwner } = await pair(undefined, undefined);
  const milk = await herThing("Made-up oat milk");
  await herDo({ kind: "house.change", id: milk.id, rev: milk.rev, name: "Made-up barista oat milk" });
  await restartOwner(OLD!);
  const waiting = await sync();
  assert.match(JSON.stringify(waiting), /needs its update/);
  assert.equal(ownerStore().codes[MILK].name, "Made-up oat milk", "the older owner's OS takes none of it");
  await restartOwner(undefined);
  const went = await sync();
  assert.deepEqual([went.ok, went.pulled], [true, 1], JSON.stringify(went));
  assert.equal(ownerStore().codes[MILK].name, "Made-up barista oat milk");
});
