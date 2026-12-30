// Family → Kitchen on a family copy whose person's sign-in on the owner's OS is a viewer now (Astra 3): the owner's OS
// sends her copy no kitchen, runs none of her Kitchen changes and sends no Kitchen refusal back, even with a family
// sign-in of the same name beside the viewer one (round two). Two real OS servers on this machine. Made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const KIRA = "kira-family-token-" + "f".repeat(24), OLD = "kira-older-token-" + "o".repeat(24);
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
  let log = { seq: 0, changes: [] as unknown[] };
  try { log = JSON.parse(readFileSync(copyFile("family-copy.json"), "utf8")); } catch { /* none yet */ }
  // (as her copy keeps a change since round two: kv 2)
  const c = { id: Math.random().toString(16).slice(2, 14).padEnd(12, "0"), at: new Date().toISOString(), kv: 2, ...change, seq: log.seq + 1 };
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
    // (her name on a family sign-in too, made before she was made a viewer: a viewer sign-in of hers wins)
    BWOS_USERS: `kira:viewer:${KIRA},kira:family:${OLD}`, BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  });
  await bruceDo({ kind: "house.add", name: "Whole milk", how: "level", level: "half", code: MILK });
});
after(async () => { if (bruceOs) await stop(bruceOs); if (copy) await stop(copy); });


test("a family member whose sign-in is now a viewer gets no kitchen on her copy, and none of her Kitchen changes are run", async () => {
  const r = await sync();
  assert.equal(r.sent, true);
  const no = await kira("GET", "/os/api/family/kitchen");
  assert.equal(no.status, 409, "Kitchen hasn't come over: it isn't shared with her");
  assert.match(no.data.error, /hasn't come over/);
  forge({ kind: "kitchen", action: { kind: "leftover", what: "Soup" } });
  const again = await sync();
  assert.equal(again.refused, 1, JSON.stringify(again));
  assert.match(results().at(-1).why, /isn't shared/);
  assert.ok(!bruceStore().house.some((h: any) => h.name === "Soup"));
  // and her copy is sent no Kitchen refusal's words
  const sent = JSON.parse(readFileSync(copyFile("family-feed.json"), "utf8"));
  assert.deepEqual(sent.results.filter((x: any) => x.kind === "kitchen"), []);
});
