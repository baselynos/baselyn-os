// Family → Kitchen round three: a family copy's scans get looked up (server/kitchen.ts actFromCopy, lookupWaiting).
// Her copy never calls out; when her parked scan reaches the owner's OS and the owner's lookup switch is on, the owner's
// OS asks Open Food Facts itself (only the digits, the family's share of the hour) and adds the thing by name; her copy
// shows it named on its next pass. One the lookup doesn't know waits for a name as before. The barcodes already waiting
// are looked up when the switch is turned on, and on the owner's "Look up the ones waiting" (the owner's only), inside
// the hourly limits, saying how many were named and how many still wait. Two real OS servers and a fake Open Food Facts
// on this machine: nothing reaches the network. Everything here is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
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
// made-up barcodes with right check digits
const OATS = "4006381333931", RICE = "0036000291452", BEANS = "0041196910759", SOUP = "0012345678905", TEA = "96385074";
let bruceBox: Box, copyBox: Box, bruceOs: ChildProcess, copy: ChildProcess, fake: Server;
const asked: string[] = [];
let names: Record<string, string> = {};
let failing = false;
// a reply held until the test lets it go (the off switch pressed while a call is out)
let hold: Promise<void> | null = null;
let slow = 0;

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
const hers = async () => (await kira("GET", "/os/api/family/kitchen")).data;
const sync = async () => { const r = await bruce("POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };
const bruceStore = () => JSON.parse(readFileSync(join(bruceBox.dir, "data", "kitchen.json"), "utf8"));
/** The owner's page once the lookup worker has nothing left to do. */
async function settle() {
  let v: any;
  for (let i = 0; i < 100; i++) { v = (await bruce("GET", "/os/api/family/kitchen")).data; if (!v.asked?.going) return v; await new Promise((r) => setTimeout(r, 50)); }
  return v;
}

before(async () => {
  fake = createServer((req, res) => {
    const code = /\/product\/(\d+)\.json/.exec(req.url ?? "")?.[1] ?? "";
    asked.push(code);
    const answer = () => {
      if (failing) { res.writeHead(500); res.end(); return; }
    const name = names[code];
    res.writeHead(name ? 200 : 404, { "content-type": "application/json" });
      res.end(name ? JSON.stringify({ status: 1, product: { product_name: name } }) : "");
    };
    if (hold) void hold.then(answer); else setTimeout(answer, slow);
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  const port = (fake.address() as { port: number }).port;
  bruceBox = await sandbox();
  copyBox = await sandbox();
  const state = join(bruceBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(copyBox, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
    c.family = { replica: true };
  });
  // (her copy is pointed at the fake too: it must never call it)
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000", BWOS_KITCHEN_LOOKUP_URL: `http://127.0.0.1:${port}` });
  configure(bruceBox, (c) => {
    c.instance = { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } };
  });
  bruceOs = await start(bruceBox, {
    BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
    BWOS_KITCHEN_LOOKUP_URL: `http://127.0.0.1:${port}`,
  });
  // two barcodes already waiting before the switch is on (scanned on the phone with the lookup off)
  await bruceDo({ kind: "scan", code: OATS, park: true });
  await bruceDo({ kind: "scan", code: RICE, park: true, place: "pantry" });
  await sync();
});
after(async () => { if (bruceOs) await stop(bruceOs); if (copy) await stop(copy); fake?.close(); });

test("the waiting ones are looked up when the owner turns the switch on, in the background, and the page says how many were named", async () => {
  names = { [OATS]: "Rolled oats" };
  asked.length = 0;
  await bruceDo({ kind: "settings", settings: { lookup: true } });
  const v = await settle();
  assert.deepEqual(v.asked && [v.asked.named, v.asked.wait, v.asked.limited], [1, 1, false]);
  assert.deepEqual(asked.sort(), [RICE, OATS].sort(), "only the digits, one call each");
  const s = bruceStore();
  assert.deepEqual(s.unnamed.map((u: any) => u.code), [RICE], "the one not known there still waits");
  const oats = s.house.find((h: any) => h.code === OATS);
  assert.deepEqual([oats.name, s.codes[OATS].from], ["Rolled oats", "lookup"]);
});

test("Look up the ones waiting: the owner's button answers at once and the page shows how it's going; a family sign-in and her copy can't", async () => {
  const no = await kiraSignin("POST", "/os/api/family/kitchen/do", { kind: "unnamed.lookup" });
  assert.equal(no.status, 403);
  assert.equal(no.data.error, "Only the owner can look up waiting barcodes.");
  const notHers = await kira("POST", "/os/api/family/kitchen/do", { kind: "unnamed.lookup" });
  assert.equal(notHers.status, 403);
  assert.match(notHers.data.error, /Bruce's OS/);
  hold = new Promise(() => {}); // (a reply that never comes: the button still answers at once)
  let let_go!: () => void;
  hold = new Promise((r) => { let_go = r; });
  const started = Date.now();
  const r = await bruceDo({ kind: "unnamed.lookup" });
  assert.ok(Date.now() - started < 1500, "it doesn't wait on the outside service");
  assert.equal(r.note, "Looking up 1 barcode. Names show here as they're found.");
  let_go(); hold = null;
  const v = await settle();
  // (RICE's "not known" was kept for a day: nothing new, it still waits)
  assert.deepEqual([v.asked.named, v.asked.wait], [0, 1]);
});

test("the switch off ends a run at once: no more barcodes go out; a name from before an off and on again is never saved", async () => {
  // four more waiting, from the phone, while the switch is off
  await bruceDo({ kind: "settings", settings: { lookup: false } });
  const more = ["0012000161155", "0074312345678", "0049000028911", "0028400090858"];
  for (const code of more) await bruceDo({ kind: "scan", code, park: true });
  names = Object.fromEntries(more.map((c, i) => [c, `Thing ${i}`]));
  let let_go!: () => void;
  hold = new Promise((r) => { let_go = r; });
  asked.length = 0;
  await bruceDo({ kind: "settings", settings: { lookup: true } });
  for (let i = 0; i < 40 && !asked.length; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(asked.length, 1, "one call out");
  // off, then on again, while that one is out: its answer isn't saved, and the rest of the first run never go out
  await bruceDo({ kind: "settings", settings: { lookup: false } });
  let_go(); hold = null;
  await settle();
  assert.equal(asked.length, 1, "nothing more went out once the switch was off");
  assert.ok(!bruceStore().house.some((h: any) => /^Thing /.test(h.name)), "the answer from before the off isn't saved");
  // (on again: a fresh run looks them up)
  await bruceDo({ kind: "settings", settings: { lookup: true } });
  await settle();
  assert.ok(bruceStore().house.filter((h: any) => /^Thing /.test(h.name)).length >= 1);
});

test("her copy's scan, with the owner's switch on: her phone says it's being looked up; the Family pass doesn't wait on the outside service; the owner's OS names it later", async () => {
  names = { [BEANS]: "Black beans" };
  await sync(); // (her copy hears the switch is on)
  asked.length = 0;
  const r = await herDo({ kind: "scan", code: BEANS, park: true, place: "pantry" });
  assert.equal(r.note, "New one. Looking up its name. If none is found, it waits for a name.");
  assert.deepEqual(asked, [], "her copy never calls out");
  assert.deepEqual(r.view.copy.asking, [BEANS], "waiting here, said to be looked up");
  slow = 800;
  const started = Date.now();
  const done = await sync();
  assert.ok(Date.now() - started < 700, "the pass ran her scan without waiting on the lookup");
  assert.equal(done.refused, 0, JSON.stringify(done));
  await settle();
  slow = 0;
  assert.deepEqual(asked, [BEANS], "Bruce's OS asked, once");
  const b = bruceStore().house.find((h: any) => h.code === BEANS);
  assert.deepEqual([b.name, b.place, b.added.by, b.added.role], ["Black beans", "pantry", "kira", "family"]);
  await sync();
  const v = await hers();
  assert.ok(v.house.some((h: any) => h.name === "Black beans" && h.id === b.id), "named on her copy on the next pass, the same thing");
  assert.ok(!v.unnamed.some((u: any) => u.code === BEANS));
  assert.equal(v.copy.pending, 0);
});

test("a copy's scan that isn't one spends no lookup", async () => {
  asked.length = 0;
  const log = JSON.parse(readFileSync(join(copyBox.dir, "data", "family-copy.json"), "utf8"));
  const c = { id: "bad0000000c1", at: new Date().toISOString(), kind: "kitchen", kv: 2, action: { kind: "scan", code: "4006381333931", park: true, place: "garage", did: { parked: true }, when: new Date().toISOString() }, seq: log.seq + 1 };
  writeFileSync(join(copyBox.dir, "data", "family-copy.json"), JSON.stringify({ seq: c.seq, changes: [...log.changes, c] }));
  const r = await sync();
  assert.equal(r.refused, 1);
  await settle();
  assert.deepEqual(asked, [], "nothing went out for a scan that was refused");
});

test("her name and details for a scan the owner's OS looked up meanwhile go on that same thing, and her later move of it lands", async () => {
  names = { [TEA]: "Grn tea" };
  const scanned = await herDo({ kind: "scan", code: TEA, park: true, place: "pantry" });
  const wait = scanned.wait;
  assert.ok(wait, "her copy names the scan by its identity");
  const r1 = await sync();
  assert.equal(r1.refused, 0, JSON.stringify(r1));
  await settle();
  const s1 = bruceStore(), looked = s1.house.find((h: any) => h.code === TEA);
  // she names it with every detail before her copy hears it was looked up, then moves it
  const named = await herDo({ kind: "house.add", name: "Green tea", code: TEA, unnamed: true, wait, how: "level", level: "quarter", place: "freezer", useBy: "2026-12-20", note: "Top shelf" });
  const mine = named.view.house.find((h: any) => h.name === "Green tea");
  await herDo({ kind: "house.move", id: mine.id, rev: mine.rev, place: "fridge" });
  const r = await sync();
  assert.equal(r.refused, 0, JSON.stringify(r));
  const s = bruceStore(), teas = s.house.filter((h: any) => h.code === TEA && !h.gone);
  assert.equal(teas.length, 1, "one thing");
  const t = teas[0];
  assert.ok(looked, "the owner's OS looked it up first");
  assert.equal(t.id, looked.id, "the thing the lookup made");
  assert.equal(t.id, mine.id, "the same id on both OSes");
  assert.deepEqual([t.name, t.how, t.level, t.place, t.useBy, t.dated, t.note], ["Green tea", "level", "quarter", "fridge", "2026-12-20", "typed", "Top shelf"]);
  assert.deepEqual([s.codes[TEA].name, s.codes[TEA].from], ["Green tea", "person"]);
});

test("one the lookup doesn't know (or a lookup that fails) waits for a name as today; naming it from her copy names that very scan", async () => {
  asked.length = 0;
  failing = true;
  await herDo({ kind: "scan", code: SOUP, park: true });
  const r = await sync();
  assert.equal(r.refused, 0, JSON.stringify(r));
  await settle();
  failing = false;
  assert.ok(bruceStore().unnamed.some((u: any) => u.code === SOUP), "a failure isn't kept: it waits");
  await sync();
  const waiting = (await hers()).unnamed.find((u: any) => u.code === SOUP);
  assert.ok(waiting && waiting.id, "it has its own identity on her copy");
  assert.equal(waiting.id, bruceStore().unnamed.find((u: any) => u.code === SOUP).id, "the same one on Bruce's OS");
  await herDo({ kind: "house.add", name: "Tomato soup", code: SOUP, unnamed: true, wait: waiting.id });
  assert.equal((await sync()).refused, 0);
  assert.equal(bruceStore().codes[SOUP].name, "Tomato soup");
});

test("fix 1 (Astra M4): a whole batch or batch Undo sent from a copy is refused at the sync door; a copy sends single changes", async () => {
  const s = bruceStore(), h = s.house.find((x: any) => !x.gone);
  const log = JSON.parse(readFileSync(join(copyBox.dir, "data", "family-copy.json"), "utf8"));
  const forged = [
    { kind: "house.batch", do: "used", items: [{ id: h.id, rev: h.rev }] },
    { kind: "house.unbatch", batch: "owner:anything", items: [{ id: h.id, mark: "x" }] },
  ].map((action, i) => ({ id: `bad0000000b${i}`, at: new Date().toISOString(), kind: "kitchen", kv: 2, action, seq: log.seq + 1 + i }));
  writeFileSync(join(copyBox.dir, "data", "family-copy.json"), JSON.stringify({ seq: log.seq + forged.length, changes: [...log.changes, ...forged] }));
  const r = await sync();
  assert.equal(r.refused, 2, JSON.stringify(r));
  assert.ok(!bruceStore().house.find((x: any) => x.id === h.id).gone, "nothing done");
});
