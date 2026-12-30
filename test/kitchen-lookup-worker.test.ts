// Family → Kitchen round three, the final fix pass: the owner's OS's lookup worker (server/kitchen.ts) by itself, in
// this process, against a fake Open Food Facts on this machine (nothing reaches the network). Each job is its own:
// the switch's generation it was queued under and whose share of the hour it spends (a copy's scan spends the
// family's, never the owner's ten); an off and on never lets an old run take a new run's job or an old answer stand; a
// family row at its share is skipped and the owner's go on; an unreadable kitchen ends the run quietly; the backlog is
// never more than the scans waiting, and a pause is taken once. Everything here is made up.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configure, sandbox, start, stop, useSandbox } from "./helpers.ts";
import type { Action } from "../src/lib/kitchen.ts";

const box = await sandbox();
configure(box, (c) => { c.family = { kitchen: true }; c.jot = { timezone: "America/Los_Angeles" }; });
// the fake: answers with the name it has when a request arrives; while `holding`, each answer waits to be let go
const names: Record<string, string> = {};
const asked: string[] = [];
let holding = false;
const held: (() => void)[] = [];
let fake: Server;
await new Promise<void>((r) => {
  fake = createServer((req, res) => {
    const code = /\/product\/(\d+)\.json/.exec(req.url ?? "")?.[1] ?? "";
    asked.push(code);
    const name = names[code];
    const answer = () => { res.writeHead(name ? 200 : 404, { "content-type": "application/json" }); res.end(name ? JSON.stringify({ status: 1, product: { product_name: name } }) : ""); };
    if (holding) held.push(answer); else setImmediate(answer);
  }).listen(0, "127.0.0.1", () => r());
});
process.env.BWOS_KITCHEN_LOOKUP_URL = `http://127.0.0.1:${(fake!.address() as { port: number }).port}`;
useSandbox(box);
const K = await import("../server/kitchen.ts");
const L = await import("../server/kitchen-lookup.ts");
const FILE = join(box.dir, "data", "kitchen.json");
const OWNER = K.OWNER_WHO, KIRA = { name: "priya", role: "family" as const };
const act = (a: unknown, who = OWNER) => K.act(a as Action, who);
const store = () => JSON.parse(readFileSync(FILE, "utf8"));
const waiting = (code: string) => store().unnamed.find((u: any) => u.code === code);
const named = (code: string) => store().house.find((h: any) => h.code === code && !h.gone)?.name;
const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 200; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail(`waited for ${what}`); };
const release = () => { holding = false; for (const go of held.splice(0)) go(); };
/** Codes with right check digits: 0 + eleven digits + the check digit. */
function code(n: number) {
  const body = `0${String(n).padStart(11, "0")}`, d = [...body].map(Number);
  const sum = d.reverse().reduce((t, x, i) => t + x * (i % 2 === 0 ? 3 : 1), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}
/** Park a scan without asking anyone (the switch off), as the owner or a family sign-in. */
async function park(c: string, who = OWNER, place = "pantry") { await act({ kind: "scan", code: c, park: true, place }, who); }
/** A copy's scan as it reaches the owner's OS (a round-three copy: it says when it was scanned). */
let nth = 0;
const fromCopy = (c: string) => {
  const id = (++nth).toString(16).padStart(12, "0"), at = new Date().toISOString();
  return K.actFromCopy({ kind: "scan", code: c, park: true, place: "pantry", did: { parked: true }, when: at } as Action, KIRA, { once: `priya:${id}`, seed: id, at });
};
/** The family's share of the hour, used up (20 calls for barcodes nobody knows). */
async function useFamilyShare() { for (let i = 0; i < 20; i++) await L.lookupName(code(900 + i), "family"); }
const on = (yes: boolean) => act({ kind: "settings", settings: { lookup: yes } });

before(() => {});
after(() => { fake.close(); rmSync(box.dir, { recursive: true, force: true }); });
beforeEach(async () => {
  await K.lookupsDone();
  release();
  rmSync(FILE, { force: true });
  L.resetForTests();
  asked.length = 0;
  for (const k of Object.keys(names)) delete names[k];
});

test("C1 (Sol 6): off and on while a lookup is out: the new run's jobs all go, and the old answer is never used", async () => {
  const [x, y] = [code(1), code(2)];
  await park(x); await park(y);
  Object.assign(names, { [x]: "Oats A", [y]: "Milk A" });
  await on(true);
  holding = true;
  K.lookupWaiting();
  await until(() => asked.includes(x), "the first lookup");
  await on(false); await on(true);
  K.lookupWaiting();
  names[x] = "Oats B";
  release();
  await K.lookupsDone();
  assert.deepEqual([named(x), named(y), store().unnamed.length], ["Oats B", "Milk A", 0], "the new run named both, the old answer wasn't used");
});

test("C1 (Sol 6): a scan after an off and on never takes the answer to a request from before", async () => {
  const z = code(3);
  await park(z);
  names[z] = "Zed old";
  await on(true);
  holding = true;
  K.lookupWaiting();
  await until(() => asked.includes(z), "the worker's lookup");
  await on(false); await on(true);
  names[z] = "Zed new";
  const direct = K.scan({ code: z, park: true, place: "pantry" }, OWNER);
  await until(() => asked.filter((c) => c === z).length === 2, "a second request");
  release();
  await direct;
  await K.lookupsDone();
  assert.equal(asked.filter((c) => c === z).length, 2, "the scan asked again");
  assert.equal(named(z), "Zed new");
});

test("C1 (Astra H2): a copy's repeat scan of the owner's waiting row spends the family's share, never the owner's ten", async () => {
  const x = code(4);
  await park(x);
  names[x] = "Lantern tea";
  await on(true);
  await useFamilyShare();
  asked.length = 0;
  await fromCopy(x);
  await K.lookupsDone();
  assert.deepEqual(asked, [], "the family's share is used up: nobody was asked");
  assert.ok(waiting(x));
});

test("C2 (Sol 8): a family row at its share is skipped, the owner's still go, and the page says which wait", async () => {
  const [f, o] = [code(5), code(6)];
  await park(f, KIRA); await park(o);
  Object.assign(names, { [f]: "Family tea", [o]: "Owner oats" });
  await on(true);
  await useFamilyShare();
  asked.length = 0;
  K.lookupWaiting();
  await K.lookupsDone();
  assert.deepEqual(asked, [o]);
  assert.deepEqual([named(o), !!waiting(f)], ["Owner oats", true]);
  const v = K.peek();
  assert.equal(v.asked?.family, 1, "one scan from a family sign-in waits for the next hour");
});

test("C3 (Sol 9): an unreadable kitchen ends the run: no spin, no flood; the next run goes on", async () => {
  const [a, b] = [code(7), code(8)];
  await park(a); await park(b);
  Object.assign(names, { [a]: "Apple sauce", [b]: "Bean dip" });
  await on(true);
  const good = readFileSync(FILE);
  holding = true;
  K.lookupWaiting();
  await until(() => asked.includes(a), "the first lookup");
  writeFileSync(FILE, "not a kitchen");
  const err = console.error;
  let lines = 0;
  console.error = (...x: unknown[]) => { if (String(x[0]).includes("looking up waiting barcodes")) { lines++; if (lines === 50) writeFileSync(FILE, good); } else err(...x); };
  try {
    release();
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(lines <= 1, `${lines} lines in the journal`);
  } finally { console.error = err; writeFileSync(FILE, good); }
  K.lookupWaiting();
  await K.lookupsDone();
  assert.deepEqual([named(a), named(b)], ["Apple sauce", "Bean dip"]);
});

test("C4 (Astra M3): the backlog is never more than the scans waiting", async () => {
  const codes = Array.from({ length: 40 }, (_, i) => code(100 + i));
  for (const c of codes) await park(c);
  await on(true);
  holding = true;
  K.lookupWaiting();
  await until(() => asked.length === 1, "the first lookup");
  // thirty times: one waiting scan let go, a new one from the copy (queued as it arrives)
  for (let i = 0; i < 30; i++) {
    const u = waiting(codes[39 - i]);
    await act({ kind: "unnamed.drop", code: u.code, wait: u.id ?? `t:${u.code}:${u.at}` });
    await fromCopy(code(200 + i));
  }
  const going = K.peek().asked?.going ?? 0;
  assert.ok(going <= 41, `${going} to go, with ${store().unnamed.length} waiting`);
  release();
  await K.lookupsDone();
});

test("C4 (Astra M3): a pause between lookups is taken once, never again for each scan that's gone", async () => {
  const codes = Array.from({ length: 16 }, (_, i) => code(300 + i));
  for (const c of codes) await park(c);
  for (const c of codes.slice(0, 6)) names[c] = `Thing ${c.slice(-3)}`;
  await on(true);
  holding = true;
  K.lookupWaiting();
  await until(() => asked.length === 1, "the first lookup");
  for (const c of codes.slice(6)) { const u = waiting(c); await act({ kind: "unnamed.drop", code: c, wait: u.id ?? `t:${u.code}:${u.at}` }); }
  const t0 = Date.now();
  release();
  await K.lookupsDone();
  assert.ok(Date.now() - t0 < 300, `took ${Date.now() - t0} ms for 6 lookups and 10 scans let go`);
  assert.equal(codes.slice(0, 6).filter((c) => named(c)).length, 6);
});

test("C5 (Sol 7): at start-up, with the switch on, the scans waiting are looked up again (inside the limits)", async () => {
  const os = await sandbox();
  const cal = join(os.dir, "gcal.json");
  writeFileSync(cal, JSON.stringify({ calendars: { "family@test.example": [] } }));
  configure(os, (c) => { c.family = { calendar: "family@test.example", kitchen: true }; c.jot = { timezone: "America/Los_Angeles" }; });
  const [a, b] = [code(400), code(401)];
  Object.assign(names, { [a]: "Owner oats", [b]: "Family tea" });
  // what was saved before the restart: the switch on, one scan of the owner's and one a copy sent, both still waiting
  const { emptyStore } = await import("../src/lib/kitchen.ts");
  const s = emptyStore();
  s.settings.lookup = true;
  s.unnamed = [{ code: a, place: "pantry", by: "owner", role: "owner", at: new Date(Date.now() - 60_000).toISOString(), id: "aaaa1111" }, { code: b, place: "fridge", by: "priya", role: "family", at: new Date(Date.now() - 30_000).toISOString(), id: "bbbb2222" }];
  const { mkdirSync } = await import("node:fs");
  mkdirSync(join(os.dir, "data"), { recursive: true });
  writeFileSync(join(os.dir, "data", "kitchen.json"), JSON.stringify(s), { mode: 0o600 });
  const srv = await start(os, { BWOS_KITCHEN_LOOKUP_URL: process.env.BWOS_KITCHEN_LOOKUP_URL, BWOS_KITCHEN_RESUME_MS: "200", BWOS_KITCHEN_TICK_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: cal });
  try {
    const read = () => JSON.parse(readFileSync(join(os.dir, "data", "kitchen.json"), "utf8"));
    for (let i = 0; i < 100 && read().unnamed.length; i++) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(read().house.map((h: any) => h.name).sort(), ["Family tea", "Owner oats"]);
  } finally { await stop(srv); rmSync(os.dir, { recursive: true, force: true }); }
});

test("C1 (Astra M2): turning the switch off when that can't be saved changes nothing: the run goes on and saves its names", async () => {
  const [x, y] = [code(500), code(501)];
  await park(x); await park(y);
  Object.assign(names, { [x]: "Rice cakes", [y]: "Soup mix" });
  await on(true);
  holding = true;
  K.lookupWaiting();
  await until(() => asked.includes(x), "the first lookup");
  const { chmodSync } = await import("node:fs");
  const dir = join(box.dir, "data");
  chmodSync(dir, 0o500);
  try { await assert.rejects(on(false), (e: any) => e.code === 503); }
  finally { chmodSync(dir, 0o700); }
  assert.equal(store().settings.lookup, true, "the switch is still on");
  release();
  await K.lookupsDone();
  assert.deepEqual([named(x), named(y)], ["Rice cakes", "Soup mix"]);
});
