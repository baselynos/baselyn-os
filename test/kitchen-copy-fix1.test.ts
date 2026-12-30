// Family → Kitchen on a family copy, for the fix pass (Kira OS keeping the owner's; server/kitchen-copy.ts there,
// family-sync.ts and kitchen.ts here): what her changes carry so the owner's OS can tell when what she saw is no longer
// true there (a house edit that follows her own, a parked scan, Undo by the mark's id), and her saved round-one kitchen
// still opening. Two real OS servers on this machine. Everything here is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const KIRA = "kira-family-token-" + "f".repeat(24);
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const NOW = zoned(2026, 12, 7, 11, 0, TZ).toISOString();
const JUICE = "4006381333931", MILK = "0012345678905";
let bruceBox: Box, copyBox: Box, bruceOs: ChildProcess, copy: ChildProcess;

async function as(base: string, headers: Record<string, string>, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, { method, redirect: "manual", headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const owner = { cookie: `bwos=${TOKEN}` };
const bruce = (m: string, p: string, b?: unknown) => as(bruceBox.base, owner, m, p, b);
const kiraSignin = (m: string, p: string, b?: unknown) => as(bruceBox.base, { cookie: `bwos=${encodeURIComponent(KIRA)}` }, m, p, b);
const kira = (m: string, p: string, b?: unknown) => as(copyBox.base, owner, m, p, b);
const bruceDo = async (a: unknown) => { const r = await bruce("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const herDo = async (a: unknown) => { const r = await kira("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const hers = async () => { const r = await kira("GET", "/os/api/family/kitchen"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const sync = async () => { const r = await bruce("POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };
const bruceStore = () => JSON.parse(readFileSync(join(bruceBox.dir, "data", "kitchen.json"), "utf8"));
const copyFile = (f: string) => join(copyBox.dir, "data", f);
const results = () => JSON.parse(readFileSync(join(bruceBox.dir, "data", "family-sync.json"), "utf8")).kira.results as any[];
const withoutCopy = (v: any) => { const { copy: _c, ...rest } = v; return rest; };
function forge(change: Record<string, unknown>) {
  const log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8"));
  const c = { id: Math.random().toString(16).slice(2, 14).padEnd(12, "0"), at: new Date().toISOString(), ...change, seq: log.seq + 1 };
  writeFileSync(copyFile("family-copy.json"), JSON.stringify({ seq: c.seq, changes: [...log.changes, c] }));
  return c;
}
/** What the owner's OS would send her copy, made by hand (to stand in for an older or a newer owner's OS). */
const feedWith = (kitchen: unknown) => ({ v: 1, at: new Date().toISOString(), person: "kira", owner: "Bruce", from: "2026-12-01", to: "2026-12-31", cursor: JSON.parse(readFileSync(copyFile("kitchen-feed.json"), "utf8")).cursor, results: [],
  month: { tz: TZ, bufferMinutes: 60, agent: { profile: "default", name: "Otto" }, events: [], ideas: [], comingUp: [], wishes: [], errors: [] }, kitchen });
const sendFeed = (f: unknown) => as(copyBox.base, { authorization: `Bearer ${SYNC_KEY}` }, "POST", "/os/api/family-sync/feed", f);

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
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000" });
  configure(bruceBox, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } };
  });
  bruceOs = await start(bruceBox, {
    BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  });
  await bruceDo({ kind: "house.add", name: "Whole milk", how: "level", level: "full", code: MILK });
});
after(async () => { if (bruceOs) await stop(bruceOs); if (copy) await stop(copy); });


const milkOf = (v: any) => v.house.find((h: any) => h.code === MILK);

test("her house edit that follows her own change names it: Bruce's edit meanwhile refuses both, and his stands (H1)", async () => {
  await sync();
  let m = milkOf(await hers());
  await herDo({ kind: "house.level", id: m.id, level: "half", rev: m.rev });
  m = milkOf(await hers());
  await herDo({ kind: "house.change", id: m.id, rev: m.rev, name: "Oat milk" });
  const b = milkOf(await (await bruce("GET", "/os/api/family/kitchen")).data);
  await bruceDo({ kind: "house.change", id: b.id, rev: b.rev, name: "Soy milk" });
  const r = await sync();
  assert.equal(r.refused, 2, JSON.stringify(results().slice(-2)));
  assert.equal(bruceStore().house.find((h: any) => h.code === MILK).name, "Soy milk");
});

test("Undo on her copy names the mark by its id: shown at once, still good a moment later, and on Bruce's OS (M5)", async () => {
  await sync();
  const eggs = await herDo({ kind: "house.add", name: "Eggs" });
  const e = eggs.view.house.find((h: any) => h.id === eggs.id);
  const used = await herDo({ kind: "house.gone", id: e.id, how: "used", rev: e.rev });
  const mark = used.view.lastUsed.gone.id;
  await new Promise((r) => setTimeout(r, 1100));
  const back = await kira("POST", "/os/api/family/kitchen/do", { kind: "house.back", id: e.id, mark });
  assert.equal(back.status, 200, JSON.stringify(back.data));
  const r = await sync();
  assert.equal(r.refused, 0, JSON.stringify(results().slice(-3)));
  assert.ok(bruceStore().house.some((h: any) => h.id === e.id && !h.gone));
});

test("two things used up on her copy before a sync: the answer to the second offers the second's Undo, and so does the page read after", async () => {
  await sync();
  const add = async (name: string) => { const r = await herDo({ kind: "house.add", name }); return r.id as string; };
  const ids = [await add("Zucchini"), await add("Apples")]; // (the later one is first by name and last by age, so neither order is the reason)
  const gone = async (id: string) => herDo({ kind: "house.gone", id, how: "used", rev: (await hers()).house.find((h: any) => h.id === id).rev });
  for (const id of [...ids].reverse()) assert.equal((await gone(id)).view.lastUsed.id, id);
  const v = await hers();
  assert.equal(v.lastUsed.id, ids[0]);
  assert.equal((await sync()).refused, 0);
});

test("just after midnight, a batch she used up is still one batch to undo", async () => {
  await sync();
  const ids: string[] = [];
  for (const name of ["Kira beans", "Kira corn", "Kira peas"]) ids.push((await herDo({ kind: "house.add", name })).id);
  await sync();
  const env = { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_TICK_MS: "3600000" };
  await stop(copy);
  copy = await start(copyBox, { ...env, BWOS_KITCHEN_NOW: zoned(2026, 12, 8, 0, 0, TZ).toISOString() });
  const v = await hers();
  await herDo({ kind: "house.batch", do: "used", items: ids.map((id) => ({ id, rev: v.house.find((h: any) => h.id === id).rev })) });
  const last = (await hers()).lastBatch;
  assert.deepEqual([last?.count, last?.items.length], [3, 3]);
  await stop(copy);
  copy = await start(copyBox, { ...env, BWOS_KITCHEN_NOW: NOW });
});

test("a scan she parked meets the barcode Bruce named meanwhile: a thing of its own (round four, fix pass 1 S-H2), and a name for it that names no scan is refused (M3)", async () => {
  await sync();
  const PASTA = "0036000291452";
  await herDo({ kind: "scan", code: PASTA, park: true });
  await herDo({ kind: "house.add", name: "Kira pasta", code: PASTA, unnamed: true, place: "pantry" });
  await bruceDo({ kind: "house.add", name: "Bruce pasta", code: PASTA, place: "pantry" });
  const r = await sync();
  assert.deepEqual([r.pulled, r.refused], [1, 1], JSON.stringify(results().slice(-2)));
  const s = bruceStore();
  assert.deepEqual(s.house.filter((h: any) => h.code === PASTA && !h.gone).map((h: any) => [h.name, h.count]), [["Bruce pasta", 1], ["Bruce pasta", 1]]);
  assert.equal(s.codes[PASTA].name, "Bruce pasta");
});

test("her saved round-one kitchen still opens after the update, and house changes wait for Bruce's OS (M4)", async () => {
  const old = JSON.parse(readFileSync(new URL("./fixtures/kitchen-round-one.json", import.meta.url), "utf8"));
  const was = JSON.parse(readFileSync(copyFile("kitchen-feed.json"), "utf8"));
  // the file as round one's copy wrote it: no kitchen shape (kv) beside the store
  const { kv: _kv, ...envelope } = was;
  writeFileSync(copyFile("kitchen-feed.json"), JSON.stringify({ ...envelope, store: old }));
  const v = await kira("GET", "/os/api/family/kitchen");
  assert.equal(v.status, 200, JSON.stringify(v.data));
  assert.ok(v.data.house.some((h: any) => h.name === "Chicken thighs"));
  const no = await kira("POST", "/os/api/family/kitchen/do", { kind: "house.add", name: "Eggs" });
  assert.equal(no.status, 409);
  await sync();
});
