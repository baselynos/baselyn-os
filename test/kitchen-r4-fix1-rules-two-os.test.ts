// Family → Kitchen round four, fix pass 1, across two real OS servers (the review's repros, Sol): S-H1 a scan that only
// brought up the one already waiting adds nothing, S-H2 her naming and the edit after it land, S-H4 the rename made last
// wins whichever arrives last, S-M2 a real round-three copy's scan and name land as a round-three owner lands them.
// Below, the shared shape of the round-four mixed tests. Whoever renames last sets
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
  running.push(await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_TICK_MS: "3600000" }, copyOn));
  configure(ownerBox, (c) => { c.instance = { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } }; });
  const ownerEnv = {
    BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000", BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py",
    BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_TICK_MS: "3600000",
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

const NEW = "0036000291452";
const park = { kind: "scan", code: NEW, park: true, place: "pantry" };
const nameIt = (wait: string, name = "Family cereal") => ({ kind: "house.add", code: NEW, unnamed: true, wait, name, place: "pantry" });

test("S-H1: a second scan of hers that only brought up the one already waiting adds nothing on the owner's OS", async () => {
  const { herDo, ownerDo, sync, ownerStore } = await pair(undefined, undefined);
  const first = await herDo(park), second = await herDo(park);
  assert.equal(second.wait, first.wait);
  assert.match(second.note, /already waiting/i);
  await ownerDo({ kind: "house.add", code: NEW, name: "Owner cereal", place: "pantry" });
  const r = await sync();
  assert.equal(r.refused, 0, JSON.stringify(r));
  const units = ownerStore().house.filter((h: any) => h.code === NEW && !h.gone).reduce((t: number, h: any) => t + h.count, 0);
  assert.equal(units, 2, "the owner's one and her one scanned box");
});

test("S-H2: her naming with a note and a date, and her note after it, land on the owner's OS when the owner added the same product first", async () => {
  const { herDo, ownerDo, sync, ownerStore, hers } = await pair(undefined, undefined);
  const { wait } = await herDo(park);
  const named = await herDo({ ...nameIt(wait), note: "The blue box", useBy: "2027-12-01" });
  const row = named.view.house.find((h: any) => h.id === named.id);
  await herDo({ kind: "house.change", id: row.id, rev: row.rev, note: "Keep in the small bin" });
  await ownerDo({ kind: "house.add", code: NEW, name: "Owner cereal", place: "pantry" });
  const r = await sync();
  assert.deepEqual([r.pulled, r.refused], [3, 0], JSON.stringify(r));
  const mine = ownerStore().house.find((h: any) => h.id === row.id);
  assert.deepEqual([mine?.name, mine?.note, mine?.useBy], ["Family cereal", "Keep in the small bin", "2027-12-01"]);
  assert.equal((await hers()).house.find((h: any) => h.id === row.id)?.note, "Keep in the small bin", "her copy shows the same");
});

test("S-H4: her rename of one lot, made before the owner's rename of another, doesn't replace it when it arrives after", async () => {
  const { herDo, ownerDo, sync, ownerStore, herThing } = await pair(undefined, undefined);
  const b = await ownerDo({ kind: "house.add", code: OATS, name: "Second lot", place: "other" });
  await sync();
  const a = await herThing("Made-up rolled oats");
  await herDo({ kind: "house.change", id: a.id, rev: a.rev, name: "Earlier family name" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const row = b.view.house.find((h: any) => h.id === b.id);
  await ownerDo({ kind: "house.change", id: row.id, rev: row.rev, name: "Later owner name" });
  await sync();
  assert.equal(ownerStore().codes[OATS].name, "Later owner name");
});

test("S-M2: a real round-three copy's queued scan and name land on this owner's OS as on a round-three one", { skip: OLD_SKIP }, async () => {
  async function each(ownerOn: string | undefined) {
    const { herDo, ownerDo, ownerStore, sync, copyBox } = await pair(OLD!, ownerOn);
    await ownerDo(park);
    const { wait } = await herDo(park);
    await herDo(nameIt(wait));
    const result = await sync();
    return { pulled: result.pulled, refused: result.refused, name: ownerStore().codes[NEW]?.name ?? null, kv: queued(copyBox).map((c: any) => c.kv) };
  }
  const old = await each(OLD!), fresh = await each(undefined);
  assert.deepEqual(fresh, old);
});
