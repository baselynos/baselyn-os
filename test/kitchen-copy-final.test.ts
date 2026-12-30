// Family → Kitchen on a family copy across the round-two update (Sol, round two, new high 1): what her copy queued with
// the round-one code (test/fixtures/kitchen-round-one-queue, made by the code at 33277c99 in a sandbox) is carried over, not
// dropped: filled in from what came over and her own changes before it, with the same ids, shown at once, and taken by
// The owner's OS. What can't be carried is shown to her ("didn't go through ... do them again"). A copy still on round one
// has its Kitchen changes wait for its update on the owner's OS. Real OS servers on this machine (and a stand-in for a copy
// still on round one). Seen failing on the code before its fix. Everything is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";

const FAM = "family@test.example";
const SYNC_KEY = "bruceos-family-key-" + "v".repeat(24), NADIA_KEY = "bruceos-family-key-" + "n".repeat(24);
const FIX = join(import.meta.dirname, "fixtures", "kitchen-round-one-queue");
const MADE = JSON.parse(readFileSync(join(FIX, "made.json"), "utf8")) as { kitchen_clock: string };
const NOW = MADE.kitchen_clock, TODAY = "2026-12-07";
let bruceBox: Box, copyBox: Box, laterBox: Box, bruceOs: ChildProcess, copy: ChildProcess, later: ChildProcess | null = null, nadia: Server;

async function as(base: string, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, { method, headers: { cookie: `bwos=${encodeURIComponent(TOKEN)}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data };
}
const bruce = (m: string, p: string, b?: unknown) => as(bruceBox.base, m, p, b);
const hers = async (box = copyBox) => { const r = await as(box.base, "GET", "/os/api/family/kitchen"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const sync = async () => { const r = await bruce("POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results as any[]; };
const read = (box: Box, f: string) => JSON.parse(readFileSync(join(box.dir, "data", f), "utf8"));
/** The fixture's files as they'd be if they were written a minute ago (the real clock only: a change's age, when the
 *  kitchen came over); the kitchen's own clock stays the fixture's. `feedAfter`: the kitchen came over after that many
 *  of her changes instead (so what it shows is newer than what she saw when she made them). */
function seed(box: Box, side: "owner" | "copy", feedAfter = 0) {
  mkdirSync(join(box.dir, "data"), { recursive: true });
  const feedAt = Date.parse(JSON.parse(readFileSync(join(FIX, "copy", "kitchen-feed.json"), "utf8")).at), shift = Date.now() - 60_000 - feedAt;
  const moved = (iso: string) => new Date(Date.parse(iso) + shift).toISOString();
  const put = (f: string, data: unknown) => writeFileSync(join(box.dir, "data", f), JSON.stringify(data), { mode: 0o600 });
  const fix = (f: string) => JSON.parse(readFileSync(join(FIX, side, f), "utf8"));
  if (side === "owner") {
    put("kitchen.json", fix("kitchen.json"));
    const st = fix("family-sync.json");
    for (const k of ["lastOk", "lastTry", "lastSent"] as const) if (st.kira[k]) st.kira[k] = moved(st.kira[k]);
    put("family-sync.json", st);
    return;
  }
  const log = fix("family-copy.json");
  for (const c of log.changes) c.at = moved(c.at);
  put("family-copy.json", log);
  const kf = fix("kitchen-feed.json"), ff = fix("family-feed.json");
  kf.at = ff.at = feedAfter ? new Date(Date.parse(log.changes[feedAfter - 1].at) + 1).toISOString() : moved(kf.at);
  put("kitchen-feed.json", kf);
  put("family-feed.json", ff);
}
// a family copy still on round one, as the owner's OS reaches it: its changes as round one keeps them (no shape said)
let nadiaChanges: unknown[] = [];
before(async () => {
  nadia = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url?.startsWith("/os/api/family-sync/changes")) res.end(JSON.stringify({ latest: nadiaChanges.length, items: nadiaChanges }));
    else { req.resume(); res.end(JSON.stringify({ ok: true, events: 0, ideas: 0, kitchen: false })); }
  });
  await new Promise<void>((r) => nadia.listen(0, "127.0.0.1", r));
  bruceBox = await sandbox();
  copyBox = await sandbox();
  const state = join(bruceBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(copyBox, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
    c.family = { replica: true };
  });
  seed(copyBox, "copy");
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000" });
  configure(bruceBox, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base, nadia: `http://127.0.0.1:${(nadia.address() as { port: number }).port}` } };
  });
  seed(bruceBox, "owner");
  bruceOs = await start(bruceBox, {
    BWOS_FAMILY_KEYS: `kira:${SYNC_KEY},nadia:${NADIA_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  });
});
after(async () => { if (bruceOs) await stop(bruceOs); if (copy) await stop(copy); if (later) await stop(later); nadia?.close(); });

test("what her copy queued with the round-one code is carried over: shown at once, the same changes with the same ids, and Bruce's OS takes them all", async () => {
  const queued = JSON.parse(readFileSync(join(FIX, "copy", "family-copy.json"), "utf8")).changes as any[];
  const v = await hers();
  assert.equal(v.copy.pending, queued.length);
  assert.deepEqual(v.copy.refused, [], "nothing to do again");
  assert.ok(v.tonight.cooked, "tonight shows as cooked");
  assert.ok(v.lastTrip?.trip, "the trip shows as done");
  assert.deepEqual(v.house.map((h: any) => h.name).sort(), ["Spaghetti"], "the soup used, the chili and the rice tossed; the spaghetti she ticked is in");
  const log = read(copyBox, "family-copy.json").changes as any[];
  assert.deepEqual(log.map((c) => [c.seq, c.id]), queued.map((c) => [c.seq, c.id]), "the same changes, the same ids, in order");
  // The owner's OS takes every one of them, as her family sign-in
  const r = (await sync())[0];
  assert.deepEqual([r.ok, r.pulled, r.refused], [true, queued.length, 0], JSON.stringify(r));
  const s = read(bruceBox, "kitchen.json");
  assert.ok(s.days[TODAY].cooked, "tonight is cooked on Bruce's OS");
  const gone = (name: string) => s.house.find((h: any) => h.name === name)?.gone;
  assert.deepEqual([gone("Soup")?.how, gone("Soup")?.by, gone("Chili")?.how, gone("Rice")?.how], ["used", "kira", "tossed", "tossed"]);
  assert.ok(s.weeks.find((w: any) => w.id === "wk-2026-12-08").trip, "the trip is closed there too");
  assert.equal((await hers()).copy.pending, 0);
});

test("what can't be carried over is shown to her to do again, never dropped silently; Bruce's OS refuses it in the same words", async () => {
  // a second copy of hers whose kitchen came over after her first seven changes: what she saw then can't be known
  laterBox = await sandbox();
  configure(laterBox, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
    c.family = { replica: true };
  });
  seed(laterBox, "copy", 7);
  later = await start(laterBox, { BWOS_DIST: fakeDist(laterBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000" });
  const v = await hers(laterBox);
  assert.equal(v.copy.refused.length, 1, JSON.stringify(v.copy.refused));
  const line = v.copy.refused[0];
  assert.equal(line.what, "Ticking off the list, marking a dinner as cooked, undoing a cooked dinner, marking something used up or tossed and closing the shopping trip");
  assert.match(line.why, /^They were made just before the update and couldn't be carried over\. Do them again\.$/);
  assert.doesNotMatch(`${line.what} ${line.why}`, /sync|\d{4}-\d\d-\d\d|[a-f0-9]{12}/);
  const lost = (read(laterBox, "family-copy.json").changes as any[]).filter((c) => c.lost);
  // everything made before that kitchen came over, and Trip done, whose total she saw can't be rebuilt without them
  assert.deepEqual(lost.map((c) => c.seq), [1, 2, 3, 4, 5, 6, 7, 11]);
  assert.equal(v.copy.pending, 11 - lost.length, "and they aren't counted as on their way");
  assert.equal(v.tonight.cooked, null, "nor shown as done");
});

test("a copy still on round one: its Kitchen changes wait on Bruce's OS for its update, then go through; one it couldn't carry is refused in plain words", async () => {
  const at = new Date().toISOString();
  nadiaChanges = [{ seq: 1, id: "a1a1a1a1a1a1", at, kind: "kitchen", action: { kind: "leftover", what: "Beans" } }];
  const [, waits] = await sync();
  assert.equal(waits.ok, false);
  assert.match(waits.error, /needs its update/);
  assert.ok(!read(bruceBox, "kitchen.json").house.some((h: any) => h.name === "Beans"), "nothing run yet");
  // updated: the same change, now in round two's shape, and one it couldn't carry over
  nadiaChanges = [{ seq: 1, id: "a1a1a1a1a1a1", at, kind: "kitchen", kv: 2, action: { kind: "leftover", what: "Beans" } },
    { seq: 2, id: "b2b2b2b2b2b2", at, kind: "kitchen", kv: 2, lost: at, action: { kind: "house.gone", id: "x", how: "used" } }];
  const [, taken] = await sync();
  assert.deepEqual([taken.pulled, taken.refused], [1, 1], JSON.stringify(taken));
  assert.ok(read(bruceBox, "kitchen.json").house.some((h: any) => h.name === "Beans"));
  const why = read(bruceBox, "family-sync.json").nadia.results.find((x: any) => x.id === "b2b2b2b2b2b2").why;
  assert.equal(why, "It was made just before the update and couldn't be carried over. Do it again.");
});
