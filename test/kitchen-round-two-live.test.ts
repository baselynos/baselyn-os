// Family → Kitchen round three against what live main (0b62f5cd, round two) wrote: test/fixtures/kitchen-round-two-live,
// made by that code run from an untouched checkout of it (made.json says how). The owner's kitchen.json loads and keeps
// working; the six changes her copy queued with the round-two code are carried to the owner's OS with nothing lost or
// done twice (her parked scan now named by the owner's lookup, her fix of the lookup's name now the family's). With
// BWOS_OLD_OS pointing at a checkout of 0b62f5cd, also: her copy on the old code against this owner's OS, and her copy
// on this code against an owner's OS on the old code (Pick several and Let it go go through as changes it knows).
// A fake Open Food Facts on this machine; nothing reaches the network. Everything here is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { storeFrom, waitOf } from "../src/lib/kitchen.ts";

const FIX = join(import.meta.dirname, "fixtures", "kitchen-round-two-live");
const MADE = JSON.parse(readFileSync(join(FIX, "made.json"), "utf8")) as { kitchen_clock: string };
const NOW = MADE.kitchen_clock, TZ = "America/Los_Angeles", FAM = "family@test.example";
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const OLD = process.env.BWOS_OLD_OS && existsSync(join(process.env.BWOS_OLD_OS, "server", "index.ts")) ? process.env.BWOS_OLD_OS : null;
let fake: Server, port = 0;
const running: ChildProcess[] = [];

async function as(base: string, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, { method, headers: { cookie: `bwos=${encodeURIComponent(TOKEN)}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const read = (box: Box, f: string) => JSON.parse(readFileSync(join(box.dir, "data", f), "utf8"));
/** The fixture's files as if written a minute ago (the real clock only); the kitchen's own clock stays the fixture's. */
function seed(box: Box, side: "owner" | "copy") {
  mkdirSync(join(box.dir, "data"), { recursive: true });
  const feedAt = Date.parse(JSON.parse(readFileSync(join(FIX, "copy", "kitchen-feed.json"), "utf8")).at), shift = Date.now() - 60_000 - feedAt;
  const moved = (iso: string) => new Date(Date.parse(iso) + shift).toISOString();
  const put = (f: string, data: unknown) => writeFileSync(join(box.dir, "data", f), JSON.stringify(data), { mode: 0o600 });
  const fix = (f: string) => JSON.parse(readFileSync(join(FIX, side, f), "utf8"));
  if (side === "owner") {
    put("kitchen.json", fix("kitchen.json"));
    const st = fix("family-sync.json");
    for (const k of ["lastOk", "lastTry", "lastSent"] as const) if (st.kira?.[k]) st.kira[k] = moved(st.kira[k]);
    put("family-sync.json", st);
    return;
  }
  const log = fix("family-copy.json");
  for (const c of log.changes) c.at = moved(c.at);
  put("family-copy.json", log);
  const kf = fix("kitchen-feed.json"), ff = fix("family-feed.json");
  kf.at = ff.at = moved(kf.at);
  put("kitchen-feed.json", kf);
  put("family-feed.json", ff);
}
/** Her copy and the owner's OS, each on this code or on the old one, seeded from the fixture. */
async function pair(copyOn: string | undefined, ownerOn: string | undefined) {
  const ownerBox = await sandbox(), copyBox = await sandbox();
  const state = join(ownerBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(copyBox, (c) => { c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] }; c.family = { replica: true }; });
  seed(copyBox, "copy");
  running.push(await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000", BWOS_KITCHEN_LOOKUP_URL: `http://127.0.0.1:${port}` }, copyOn));
  configure(ownerBox, (c) => { c.instance = { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } }; });
  seed(ownerBox, "owner");
  const ownerEnv = {
    BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000", BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py",
    BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000", BWOS_KITCHEN_LOOKUP_URL: `http://127.0.0.1:${port}`,
  };
  let owner = await start(ownerBox, ownerEnv, ownerOn);
  running.push(owner);
  /** The owner's OS stops and starts again on the same data, on this code or the old (an update, or a rollback). */
  const restartOwner = async (on: string | undefined) => { await stop(owner); running.splice(running.indexOf(owner), 1); owner = await start(ownerBox, ownerEnv, on); running.push(owner); };
  const sync = async () => { const r = await as(ownerBox.base, "POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };
  const hers = async () => { const r = await as(copyBox.base, "GET", "/os/api/family/kitchen"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const herDoRaw = (a: unknown) => as(copyBox.base, "POST", "/os/api/family/kitchen/do", a);
  const herDo = async (a: unknown) => { const r = await herDoRaw(a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const ownerDo = async (a: unknown) => { const r = await as(ownerBox.base, "POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  return { ownerBox, copyBox, sync, hers, herDo, herDoRaw, ownerDo, restartOwner };
}
/** What her six round-two changes come to on the owner's OS. `fixed`: a round-three owner takes her fix of the lookup's
 *  name as the family's (an older one renames that one thing only). Her parked scan, queued by round-two code, isn't
 *  looked up on any owner's OS (it names no scan time): it waits for a name, as round two had it. */
function checkTaken(s: any, fixed: boolean) {
  const live = s.house.filter((h: any) => !h.gone), one = (n: string) => live.filter((h: any) => h.name === n);
  assert.equal(one("Kidney beans")[0].place, "fridge");
  assert.deepEqual([s.house.find((h: any) => h.name === "Yogurt cups").gone?.how, s.house.find((h: any) => h.name === "Yogurt cups").gone?.by], ["used", "kira"]);
  assert.equal(one("Whole milk")[0].level, "quarter");
  assert.equal(one("Rolled oats").length, 1, "her rename, once");
  // her let-go names no scan, and the one waiting is the owner's, not one her copy queued: a round-three owner can't
  // tell it from a newer scan, so it refuses it in words that send her back to the waiting list (final fix pass, A2);
  // an older owner lets go of the barcode as round two did
  if (fixed) assert.deepEqual(s.unnamed.map((u: any) => u.code).sort(), ["0036000291452", "96385074"], "her let-go refused, both still wait");
  else assert.deepEqual(s.unnamed.map((u: any) => u.code), ["96385074"], "her let-go; her parked scan waits for a name, once");
  if (fixed) assert.deepEqual([s.codes["4006381333931"].name, s.codes["4006381333931"].from], ["Rolled oats", "person"], "her fix of the lookup's name is the family's");
  assert.equal(live.length, new Set(live.map((h: any) => h.id)).size);
}

before(async () => {
  fake = createServer((req, res) => {
    const code = /\/product\/(\d+)\.json/.exec(req.url ?? "")?.[1] ?? "";
    const name = ({ "96385074": "Green tea" } as Record<string, string>)[code];
    res.writeHead(name ? 200 : 404, { "content-type": "application/json" });
    res.end(name ? JSON.stringify({ status: 1, product: { product_name: name } }) : "");
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  port = (fake.address() as { port: number }).port;
});
after(async () => { for (const c of running) await stop(c); fake?.close(); });

test("the kitchen.json live main wrote is read whole by this code, and saved again in a shape both read", () => {
  const raw = JSON.parse(readFileSync(join(FIX, "owner", "kitchen.json"), "utf8"));
  const s = storeFrom(raw, TZ);
  assert.ok(s);
  assert.equal(s.house.length, raw.house.length);
  assert.equal(s.codes["4006381333931"].from, "lookup");
});

test("this copy and this owner's OS: her six queued round-two changes go through once each; the owner's OS names her parked scan", async () => {
  const { ownerBox, sync, hers } = await pair(undefined, undefined);
  const v = await hers();
  assert.deepEqual([v.copy.pending, v.copy.refused], [6, []], "loaded and carried, nothing to do again");
  assert.equal(v.copy.asking, undefined, "a scan queued before the update isn't said to be looked up (it won't be)");
  const r = await sync();
  assert.deepEqual([r.ok, r.pulled, r.refused], [true, 5, 1], JSON.stringify(r));
  checkTaken(read(ownerBox, "kitchen.json"), true);
  assert.equal((await sync()).pulled, 0, "pulled again: nothing done twice");
  checkTaken(read(ownerBox, "kitchen.json"), true);
  const after = await hers();
  assert.deepEqual([after.copy.pending, after.unnamed.some((u: any) => u.code === "96385074")], [0, true]);
  // the batch and the rename work on the file it came from
  const beans = after.house.find((h: any) => h.name === "Kidney beans"), milk = after.house.find((h: any) => h.name === "Whole milk");
  const owner = await as(ownerBox.base, "POST", "/os/api/family/kitchen/do", { kind: "house.batch", do: "move", place: "pantry", items: [{ id: beans.id, rev: beans.rev }, { id: milk.id, rev: milk.rev }] });
  assert.equal(owner.status, 200, JSON.stringify(owner.data));
  assert.equal(owner.data.note, "2 moved to the pantry.");
  assert.ok(storeFrom(read(ownerBox, "kitchen.json"), TZ), "saved in a shape the rules read");
});

test("her copy on the old code (0b62f5cd) against this owner's OS: her queue goes through, nothing lost or doubled", { skip: !OLD && "set BWOS_OLD_OS to a checkout of 0b62f5cd" }, async () => {
  const { ownerBox, sync, hers, herDo } = await pair(OLD!, undefined);
  const r = await sync();
  assert.deepEqual([r.ok, r.pulled, r.refused], [true, 5, 1], JSON.stringify(r));
  checkTaken(read(ownerBox, "kitchen.json"), true);
  // the new owner writes what round three keeps: a note, a batch's grouped marks, a UPC-E's printed digits
  const ownerDo = async (a: unknown) => { const r = await as(ownerBox.base, "POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
  const ov = (await as(ownerBox.base, "GET", "/os/api/family/kitchen")).data;
  const g = ov.house.find((h: any) => h.name === "Ground beef"), k = ov.house.find((h: any) => h.name === "Kidney beans"), m = ov.house.find((h: any) => h.name === "Rolled oats");
  await ownerDo({ kind: "house.change", id: g.id, rev: g.rev, note: "The one on top" });
  await ownerDo({ kind: "house.batch", do: "used", items: [{ id: k.id, rev: k.rev }, { id: m.id, rev: m.rev }] });
  await ownerDo({ kind: "scan", code: "01234565", format: "upce", park: true });
  const st = read(ownerBox, "kitchen.json");
  assert.ok(st.house.some((h: any) => h.note) && st.house.some((h: any) => h.gone?.batch) && st.unnamed.some((u: any) => u.printed), "written");
  const fed = await sync();
  assert.equal(fed.ok, true);
  // the new owner's kitchen (batch marks, notes, printed digits) reads on the old copy
  const v = await hers();
  assert.ok(v.house.some((h: any) => h.name === "Ground beef"));
  assert.ok(v.unnamed.some((u: any) => u.code === "0012345000065"), "the waiting UPC-E came over");
  // and the old copy's own house change still goes
  const milk = v.house.find((h: any) => h.name === "Whole milk");
  await herDo({ kind: "house.level", id: milk.id, rev: milk.rev, level: "low" });
  const again = await sync();
  assert.equal(again.refused, 0, JSON.stringify(again));
  assert.equal(read(ownerBox, "kitchen.json").house.find((h: any) => h.id === milk.id).level, "low");
});

test("her copy on this code against an owner's OS still on the old code: Pick several and Let it go go as changes it knows", { skip: !OLD && "set BWOS_OLD_OS to a checkout of 0b62f5cd" }, async () => {
  const { ownerBox, sync, hers, herDo, herDoRaw } = await pair(undefined, OLD!);
  assert.equal((await sync()).refused, 0, "her queue, on the old owner's OS");
  checkTaken(read(ownerBox, "kitchen.json"), false);
  // Sol's first case: a note and two Used up. The old owner would drop the note and the batch's one Undo, so her copy
  // refuses the note before it shows anything, and the two go as single changes with single Undo, as that OS keeps them
  await sync();
  const v0 = await hers(), beef = v0.house.find((h: any) => h.name === "Ground beef");
  const no = await herDoRaw({ kind: "house.change", id: beef.id, rev: beef.rev, note: "The one on top" });
  assert.equal(no.status, 409);
  assert.equal(no.data.error, "Bruce's OS needs its update before a note can be saved from here. Save it without the note, or try again later.");
  const two = ["Whole milk", "Ground beef"].map((n) => v0.house.find((h: any) => h.name === n));
  const used = await herDo({ kind: "house.batch", do: "used", items: two.map((h: any) => ({ id: h.id, rev: h.rev })) });
  assert.equal(used.note, "2 used up.");
  assert.equal(used.view.lastBatch, null, "no one Undo for the two that the old OS wouldn't keep");
  // Sol's second case: Let it go from her copy can't be checked by the old OS (it could let go of a newer scan), so it's
  // refused before it's queued
  const u0 = v0.unnamed.find((x: any) => x.code === "96385074");
  const drop = await herDoRaw({ kind: "unnamed.drop", code: u0.code, wait: waitOf(u0) });
  assert.equal(drop.status, 409);
  assert.match(drop.data.error, /^Bruce's OS needs its update before a waiting scan can be let go from here/);
  const r0 = await sync();
  assert.deepEqual([r0.pulled, r0.refused], [2, 0], JSON.stringify(r0));
  assert.ok(!read(ownerBox, "kitchen.json").house.some((h: any) => h.name === "Ground beef" && !h.gone), "used up there too");
  await sync();
  const v = await hers();
  const pick = ["Kidney beans", "Rolled oats"].map((n) => v.house.find((h: any) => h.name === n));
  const moved = await herDo({ kind: "house.batch", do: "move", place: "pantry", items: pick.map((h: any) => ({ id: h.id, rev: h.rev })) });
  assert.equal(moved.note, "2 moved to the pantry.");
  const r = await sync();
  assert.deepEqual([r.pulled, r.refused], [2, 0], JSON.stringify(r));
  const s = read(ownerBox, "kitchen.json");
  assert.deepEqual(pick.map((h: any) => s.house.find((x: any) => x.id === h.id).place), ["pantry", "pantry"]);
});

// ── the final fix pass: mixed versions, against the real old code ──
const SEEN = /Open the scans waiting for a name again/;
/** Her change in the copy's list, moved `ms` into the past (it was queued that long ago, her copy offline since). */
function aged(box: Box, ms: number, which: (c: any) => boolean) {
  const f = join(box.dir, "data", "family-copy.json"), log = JSON.parse(readFileSync(f, "utf8"));
  for (const c of log.changes) if (which(c)) c.at = new Date(Date.parse(c.at) - ms).toISOString();
  writeFileSync(f, JSON.stringify(log), { mode: 0o600 });
}

test("A1: her copy on this code, the owner's on the old: naming a waiting scan, or keeping a looked-up name, is refused before anything shows as done", { skip: !OLD && "set BWOS_OLD_OS to a checkout of 0b62f5cd" }, async () => {
  const { copyBox, sync, hers, herDoRaw, ownerDo } = await pair(undefined, OLD!);
  await sync();
  await ownerDo({ kind: "scan", code: "0074312345678", park: true, place: "pantry" });
  await sync();
  const v = await hers(), u = v.unnamed.find((x: any) => x.code === "0074312345678");
  const before = JSON.parse(readFileSync(join(copyBox.dir, "data", "family-copy.json"), "utf8")).changes.length;
  // Name it (and the form after a scan's Confirm, the same change): the old OS would name whatever waits by that barcode
  const name = await herDoRaw({ kind: "house.add", name: "Spaghetti", code: u.code, unnamed: true, wait: waitOf(u), place: "pantry" });
  assert.equal(name.status, 409, JSON.stringify(name.data));
  assert.equal(name.data.error, "Bruce's OS needs its update before a waiting scan can be named from here. Try again later.");
  // That's right on a looked-up name: the old OS would keep no approval, so nothing may say it was kept
  const oats = v.house.find((h: any) => h.code === "4006381333931" && !h.gone);
  const ok = await herDoRaw({ kind: "house.change", id: oats.id, rev: oats.rev, approve: true });
  assert.equal(ok.status, 409, JSON.stringify(ok.data));
  assert.equal(ok.data.error, "Bruce's OS needs its update before a looked-up name can be kept from here. Try again later.");
  assert.equal(JSON.parse(readFileSync(join(copyBox.dir, "data", "family-copy.json"), "utf8")).changes.length, before, "nothing queued");
});

test("A2 (Sol 2): her copy on the old code, offline six minutes and six hours with a scan and its name queued: both go through", { skip: !OLD && "set BWOS_OLD_OS to a checkout of 0b62f5cd" }, async () => {
  const { ownerBox, copyBox, sync, hers, herDo } = await pair(OLD!, undefined);
  await sync(); await sync();
  for (const [code, ms, name] of [["0074312345678", 6 * 60_000, "Lantern granola"], ["0012000161155", 6 * 3_600_000, "Seltzer"]] as const) {
    await herDo({ kind: "scan", code, park: true, place: "pantry" });
    const u = (await hers()).unnamed.find((x: any) => x.code === code);
    assert.ok(u, "parked on her copy");
    await herDo({ kind: "house.add", name, code, unnamed: true, place: "pantry" });
    aged(copyBox, ms, (c) => c.action?.code === code);
    const r = await sync();
    assert.deepEqual([r.pulled, r.refused], [2, 0], JSON.stringify(r));
    const s = read(ownerBox, "kitchen.json");
    assert.ok(!s.unnamed.some((x: any) => x.code === code), "named, not waiting");
    assert.deepEqual([s.house.find((h: any) => h.code === code && !h.gone)?.name, s.codes[code]?.name], [name, name]);
  }
});

test("A2 (Sol 1): her copy on the old code names a scan the owner let go and scanned again: refused, the new one kept", { skip: !OLD && "set BWOS_OLD_OS to a checkout of 0b62f5cd" }, async () => {
  const { ownerBox, sync, hers, herDo, ownerDo } = await pair(OLD!, undefined);
  await sync();
  const code = "0074312345678";
  await ownerDo({ kind: "scan", code, park: true, place: "pantry" });
  await sync();
  assert.ok((await hers()).unnamed.some((x: any) => x.code === code), "her copy shows the owner's pantry scan");
  await herDo({ kind: "house.add", name: "Lantern granola", code, unnamed: true, place: "pantry" });
  // meanwhile on the owner's OS: that one let go, the same barcode scanned into the freezer
  const ou = read(ownerBox, "kitchen.json").unnamed.find((x: any) => x.code === code);
  await ownerDo({ kind: "unnamed.drop", code, wait: ou.id });
  await ownerDo({ kind: "scan", code, park: true, place: "freezer" });
  const r = await sync();
  assert.deepEqual([r.pulled, r.refused], [0, 1], JSON.stringify(r));
  const s = read(ownerBox, "kitchen.json");
  assert.deepEqual(s.unnamed.filter((x: any) => x.code === code).map((x: any) => x.place), ["freezer"]);
  assert.ok(!s.house.some((h: any) => h.code === code), "nothing named");
  const why = read(ownerBox, "family-sync.json").kira.results.at(-1).why;
  assert.match(why, SEEN);
});

test("A4 (Astra H6): a note, a grouped mark and a waiting scan's name go in an envelope the old owner leaves waiting: a rollback loses nothing", { skip: !OLD && "set BWOS_OLD_OS to a checkout of 0b62f5cd" }, async () => {
  const { ownerBox, copyBox, sync, hers, herDo, ownerDo, restartOwner } = await pair(undefined, undefined);
  await sync(); await sync();
  const v = await hers(), beef = v.house.find((h: any) => h.name === "Ground beef"), milk = v.house.find((h: any) => h.name === "Whole milk");
  await ownerDo({ kind: "scan", code: "0074312345678", park: true, place: "pantry" });
  await sync();
  const u = (await hers()).unnamed.find((x: any) => x.code === "0074312345678");
  await herDo({ kind: "house.change", id: beef.id, rev: beef.rev, note: "The one on top" });
  await herDo({ kind: "house.level", id: milk.id, rev: milk.rev, level: "low" });
  const beans = (await hers()).house.find((h: any) => h.name === "Kidney beans");
  await herDo({ kind: "house.batch", do: "used", items: [{ id: beans.id, rev: beans.rev }] });
  await herDo({ kind: "house.add", name: "Lantern granola", code: u.code, unnamed: true, wait: u.id, place: "pantry" });
  const queued = JSON.parse(readFileSync(join(copyBox.dir, "data", "family-copy.json"), "utf8")).changes.filter((c: any) => c.seq > JSON.parse(readFileSync(join(copyBox.dir, "data", "kitchen-feed.json"), "utf8")).cursor);
  assert.deepEqual(queued.map((c: any) => [c.action.kind, c.kv]), [["house.change", 3], ["house.level", 2], ["house.gone", 3], ["house.add", 3]], "the new meaning in its own envelope; the rest as before");
  // the owner's OS is rolled back to the old code before it pulls them: it leaves them waiting, the level behind the note
  const levelBefore = read(ownerBox, "kitchen.json").house.find((h: any) => h.id === milk.id).level;
  await restartOwner(OLD!);
  const r = await sync();
  assert.equal(r.pulled, 0, JSON.stringify(r));
  let s = read(ownerBox, "kitchen.json");
  assert.deepEqual([s.house.find((h: any) => h.id === beef.id).note, s.house.find((h: any) => h.id === milk.id).level], [undefined, levelBefore], "nothing half done, nothing behind it overtakes it");
  assert.match(r.error ?? "", /needs its update before its Kitchen changes can be taken/, "(the old OS's own words for a change it doesn't know yet)");
  assert.equal((await hers()).copy.pending, 4, "still on their way");
  // brought up to date again: all four, in order, nothing lost
  await restartOwner(undefined);
  const r2 = await sync();
  assert.deepEqual([r2.pulled, r2.refused], [4, 0], JSON.stringify(r2));
  s = read(ownerBox, "kitchen.json");
  assert.deepEqual([s.house.find((h: any) => h.id === beef.id).note, s.house.find((h: any) => h.id === milk.id).level, s.house.find((h: any) => h.id === beans.id).gone?.batch?.startsWith("kira:")], ["The one on top", "low", true]);
  assert.equal(s.house.find((h: any) => h.code === "0074312345678" && !h.gone)?.name, "Lantern granola");
});
