// Family → Kitchen round two on a family copy (Kira OS keeping the owner's; server/kitchen-copy.ts there, family-sync.ts
// and kitchen.ts here): the house list travels to her copy, her house changes come back through the same queue with the
// same trust checks (run here as her family sign-in, never what the change claims; a barcode's outside name never
// taken from her copy; the lookup switch never hers), and the shape guard both ways: her copy reads a round-one
// kitchen from an older owner's OS and refuses house changes until that OS is up to date, and refuses a kitchen of a
// newer shape whole, leaving what it had. Two real OS servers. Everything here is made up.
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
  await bruceDo({ kind: "house.add", name: "Whole milk", how: "level", level: "half", code: MILK });
  await bruceDo({ kind: "house.add", name: "Ground beef", place: "freezer", how: "words", words: "about 2 lb" });
  await bruceDo({ kind: "settings", settings: { lookup: true } });
});
after(async () => { if (bruceOs) await stop(bruceOs); if (copy) await stop(copy); });

test("the house list travels to her copy and reads there exactly as her family sign-in reads it on Bruce's OS", async () => {
  const r = await sync();
  assert.deepEqual([r.ok, r.sent, r.error], [true, true, null]);
  const v = await hers(), signin = (await kiraSignin("GET", "/os/api/family/kitchen")).data;
  assert.deepEqual(withoutCopy(v), signin);
  assert.deepEqual(v.house.map((h: any) => [h.name, h.place, h.how]).sort(), [["Ground beef", "freezer", "words"], ["Whole milk", "fridge", "level"]]);
  assert.equal(v.codes, 1, "the barcodes the house knows came too (a scan there is the same as here)");
  assert.equal(JSON.parse(readFileSync(copyFile("kitchen-feed.json"), "utf8")).kv, 2);
});

test("her house changes show at once, go back in order, and run as her family sign-in; an id she made lines up on both sides", async () => {
  const added = await herDo({ kind: "house.add", name: "Yogurt cups", count: 6 });
  const id = added.id;
  assert.ok(added.view.house.some((h: any) => h.id === id && h.name === "Yogurt cups"), "shown at once");
  const one = await herDo({ kind: "house.more", id, rev: added.view.house.find((h: any) => h.id === id).rev });
  assert.equal(one.view.house.find((h: any) => h.id === id).count, 7);
  const milk = (await hers()).house.find((h: any) => h.name === "Whole milk");
  await herDo({ kind: "house.level", id: milk.id, level: "quarter", rev: milk.rev });
  // a known barcode on her copy: the same rule as on the owner's OS (its level opens), nothing outside asked
  const sc = await herDo({ kind: "scan", code: MILK });
  assert.equal(sc.open, milk.id);
  assert.equal((await hers()).copy.pending, 3);
  const r = await sync();
  assert.equal(r.refused, 0, JSON.stringify(r));
  const s = bruceStore(), y = s.house.find((h: any) => h.id === id);
  assert.deepEqual([y.name, y.count, y.added.by, y.added.role], ["Yogurt cups", 7, "kira", "family"]);
  assert.equal(s.house.find((h: any) => h.id === milk.id).level, "quarter");
  assert.equal((await hers()).copy.pending, 0);
});

test("trust: a barcode name her copy claims is never taken for the lookup's, and the lookup switch is never hers", async () => {
  const no = await kira("POST", "/os/api/family/kitchen/do", { kind: "settings", settings: { lookup: false } });
  assert.equal(no.status, 403, "refused on her copy at once, in plain words");
  assert.match(no.data.error, /Only the owner/);
  // someone with the run of her VM writes a scan with a name straight into her list of changes
  forge({ kind: "kitchen", action: { kind: "scan", code: JUICE, park: true, found: "Something her copy made up", did: { parked: true } } });
  forge({ kind: "kitchen", action: { kind: "settings", settings: { lookup: false } } });
  const r = await sync();
  assert.equal(r.refused, 1, JSON.stringify(r));
  assert.match(results().at(-1).why, /Only the owner/);
  const s = bruceStore();
  assert.ok(!s.house.some((h: any) => /made up/.test(h.name)), "no name from her copy");
  assert.deepEqual(s.unnamed.map((u: any) => [u.code, u.by, u.role]), [[JUICE, "kira", "family"]], "parked to be named, as hers");
  assert.equal(s.settings.lookup, true, "still the owner's choice");
});

test("an older owner's OS (a round-one kitchen) still reads on her copy; house changes wait for that OS's update", async () => {
  const old = JSON.parse(readFileSync(new URL("./fixtures/kitchen-round-one.json", import.meta.url), "utf8"));
  const r = await sendFeed(feedWith({ v: 1, tz: TZ, owner: "Bruce", store: old }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.kitchen, true);
  const v = await hers();
  assert.ok(v.house.some((h: any) => h.name === "Chicken thighs" && h.place === "fridge"), "brought up to round two to read");
  const no = await kira("POST", "/os/api/family/kitchen/do", { kind: "house.add", name: "Eggs" });
  assert.equal(no.status, 409);
  assert.match(no.data.error, /^Bruce's OS needs its update before the house list can be changed from here/);
  assert.equal((await kira("POST", "/os/api/family/kitchen/do", { kind: "leftover", what: "Soup" })).status, 200, "round one's changes still go");
});

test("a kitchen of a newer shape is refused whole on her copy, never half-read; what she had stays", async () => {
  const before = readFileSync(copyFile("kitchen-feed.json"), "utf8");
  const r = await sendFeed(feedWith({ v: 3, tz: TZ, owner: "Bruce", store: { ...bruceStore(), v: 3 } }));
  assert.equal(r.status, 200);
  assert.equal(r.data.kitchen, false, "Bruce's OS is told, and shows her copy as not in step");
  assert.equal(readFileSync(copyFile("kitchen-feed.json"), "utf8"), before);
  // and the next real one from the owner's OS puts her back in step
  const s = await sync();
  assert.deepEqual([s.ok, s.sent], [true, true]);
  assert.equal(JSON.parse(readFileSync(copyFile("kitchen-feed.json"), "utf8")).kv, 2);
});
