// Family → Kitchen round four, the final fix pass (review round 2, Sol S-H1 and S-H2), across two real OSes on this
// code: a re-scan on her copy that only brought up the one already waiting there never makes a row on the owner's OS
// (it names that very scan, and does nothing once the owner let it go or named it), and her change of a thing that came
// from a parked scan goes in round four's envelope, so the owner's OS finds that thing by the identity her copy showed.
// Built from the reviewer's reproductions. A fake Open Food Facts on this machine; every product and person is made up.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles", FAM = "family@test.example";
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const NOW = zoned(2026, 12, 7, 11, 0, TZ).toISOString();
const MILK = "0012345678905", OATS = "4006381333931";
const running: ChildProcess[] = [];
const proxies: ReturnType<typeof createServer>[] = [];
after(async () => { for (const c of running) await stop(c); for (const proxy of proxies) proxy.close(); });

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
async function pair(copyOn: string | undefined, ownerOn: string | undefined, interruptFeed = false, lookupUrl?: string) {
  const ownerBox = await sandbox(), copyBox = await sandbox();
  let blockFeed = false;
  let remote = copyBox.base;
  if (interruptFeed) {
    const proxy = createServer(async (req, res) => {
      if (blockFeed && req.url === "/os/api/family-sync/feed") { res.writeHead(503).end(); return; }
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = new Headers();
        for (const name of ["authorization", "content-type"]) {
          const value = req.headers[name];
          if (typeof value === "string") headers.set(name, value);
        }
        const fromCopy = await fetch(copyBox.base + req.url, {
          method: req.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
        });
        res.writeHead(fromCopy.status, { "content-type": fromCopy.headers.get("content-type") ?? "text/plain" });
        res.end(Buffer.from(await fromCopy.arrayBuffer()));
      } catch { res.writeHead(502).end(); }
    });
    proxies.push(proxy);
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const addr = proxy.address();
    if (addr && typeof addr === "object") remote = "http://127.0.0.1:" + addr.port;
  }
  const state = join(ownerBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(copyBox, (c) => { c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] }; c.family = { replica: true }; });
  running.push(await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_TICK_MS: "3600000" }, copyOn));
  configure(ownerBox, (c) => { c.instance = { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; c.family = { calendar: FAM, kitchen: true, remotes: { kira: remote } }; });
  const ownerEnv = {
    ...(lookupUrl ? { BWOS_KITCHEN_LOOKUP_URL: lookupUrl } : {}),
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
  return { ownerBox, copyBox, sync, hers, herDo, ownerDo, ownerStore, herThing, restartOwner, block: (state: boolean) => { blockFeed = state; } };
}
/** Her queued changes as the copy keeps them (server/family-copy.ts). */
const queued = (box: Box) => read(box, "family-copy.json").changes.filter((c: any) => c.kind === "kitchen");

const NEW = "0036000291452";
const park = { kind: "scan", code: NEW, park: true, place: "pantry" };
const nameIt = (wait: string, name = "Family cereal") => ({ kind: "house.add", code: NEW, unnamed: true, wait, name, place: "pantry" });


test("S-H1 (round 2): a re-scan of hers after the owner let that scan go makes no row there", async () => {
  const { herDo, ownerDo, sync, ownerStore, copyBox, hers } = await pair(undefined, undefined);
  const { wait } = await herDo(park);
  assert.equal((await sync()).ok, true);
  const second = await herDo(park);
  assert.equal(second.wait, wait);
  assert.match(second.note, /already waiting/i);
  assert.deepEqual(queued(copyBox).at(-1).action.did, { parked: true, again: true, wait });
  await ownerDo({ kind: "unnamed.drop", code: NEW, wait });
  assert.equal(ownerStore().unnamed.some((u: any) => u.code === NEW), false);
  const result = await sync();
  const revived = ownerStore().unnamed.find((u: any) => u.code === NEW);
  assert.equal(revived, undefined, "the owner's Let it go was reversed by a reopen");
});

test("S-H2 (round 2): her note after naming a parked scan goes as round four and lands on the named thing", async () => {
  const { herDo, ownerDo, sync, ownerStore, copyBox, block } = await pair(undefined, undefined, true);
  const his = await ownerDo(park);
  const mine = await herDo(park);
  assert.notEqual(mine.wait, his.wait);
  block(true);
  const partial = await sync();
  assert.equal(partial.pulled, 1, JSON.stringify(partial));
  assert.equal(partial.ok, false);
  assert.ok(ownerStore().unnamed.find((u: any) => u.id === his.wait)?.aka?.includes(mine.wait));
  await ownerDo(nameIt(his.wait, "Owner cereal"));
  const named = await herDo({ ...nameIt(mine.wait), note: "Original note", useBy: "2027-12-01" });
  const row = named.view.house.find((h: any) => h.id === named.id);
  await herDo({ kind: "house.change", id: row.id, rev: row.rev, note: "New note" });
  const q = queued(copyBox).slice(-2);
  block(false);
  const result = await sync();
  const rows = ownerStore().house.filter((h: any) => h.code === NEW);
  assert.deepEqual([result.pulled, result.refused, rows[0]?.note], [2, 0, "New note"]);
});

test("S-H1 (round 2): with the lookup on, a re-scan of a scan let go adds nothing to the house", async () => {
  const fake = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url?.includes("/product/" + NEW + ".json")) {
      res.end(JSON.stringify({ status: 1, product: { product_name: "Ghost cereal" } }));
    } else { res.writeHead(404).end(); }
  });
  proxies.push(fake);
  fake.listen(0, "127.0.0.1");
  await once(fake, "listening");
  const addr = fake.address();
  assert.ok(addr && typeof addr === "object");
  const { herDo, ownerDo, sync, ownerStore } = await pair(undefined, undefined, false, "http://127.0.0.1:" + addr.port);
  const { wait } = await herDo(park);
  assert.equal((await sync()).ok, true);
  assert.equal((await herDo(park)).wait, wait);
  await ownerDo({ kind: "unnamed.drop", code: NEW, wait });
  await ownerDo({ kind: "settings", settings: { lookup: true } });
  assert.equal(ownerStore().house.some((h: any) => h.code === NEW), false);
  assert.equal((await sync()).ok, true);
  let row: any;
  for (let n = 0; n < 20; n++) {
    row = ownerStore().house.find((h: any) => h.code === NEW && !h.gone);
    if (row) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(row, undefined, "lookup added one unit of a scan that had been let go");
});
