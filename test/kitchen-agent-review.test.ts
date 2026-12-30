// Family → Kitchen, the household agent's look: the security review of 2026-11-29 (agent-look-astra.md) and its four
// fixes (server/kitchen-agent.ts, src/lib/kitchen-agent.ts). Each test here was seen failing on the code before its fix.
// 1. On her copy with round-one changes still on their way, the agent sees exactly what her screen shows (those changes
//    carried over in memory), and nothing of hers is written.
// 2. A refused key writes nothing: a connected computer's key on the look is refused before it's looked up, so its
//    last-used record (data/connect-keys.json) stays byte for byte.
// 3. The answer is bounded (AGENT_BYTES, each part's rows, every typed string) and every typed string is plain text:
//    no control or direction characters, even from a dinner saved before the text rule.
// 4. On the owner's OS a look never reads the calendar itself: with nothing read lately it says so, and the helper
//    (test/fixtures/fake-gcal.py, which logs every op) isn't started.
// Real OS servers on this machine, as in test/kitchen-agent.test.ts. Everything here is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { AGENT_BYTES, AGENT_CAP, AGENT_DATA, CALENDAR_UNREAD, forAgent } from "../src/lib/kitchen-agent.ts";
import { emptyStore, MAX, view, type Store } from "../src/lib/kitchen.ts";
import { addDays } from "../src/lib/family.ts";

const FAM = "family@test.example";
const SYNC_KEY = "bruceos-family-key-" + "r".repeat(24);
const ALIX_KEY = "alix-agent-key-" + "q".repeat(24);
const LAPTOP_KEY = "f".repeat(64); // a connected computer's own key (server/connect.ts keeps only its hash)
const FIX = join(import.meta.dirname, "fixtures", "kitchen-round-one-queue");
const NOW = (JSON.parse(readFileSync(join(FIX, "made.json"), "utf8")) as { kitchen_clock: string }).kitchen_clock;
const TODAY = "2026-12-07", TZ = "America/Los_Angeles";
const LOOK = "/os/api/agent/family/kitchen";
let ownerBox: Box, copyBox: Box, owner: ChildProcess, copy: ChildProcess;

async function as(base: string, method: string, path: string, h: Record<string, string>) {
  const r = await fetch(base + path, { method, redirect: "manual", headers: h });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text };
}
const cookie = { cookie: `bwos=${encodeURIComponent(TOKEN)}` };
const bearer = (k: string) => ({ authorization: `Bearer ${k}` });
const print = (f: string) => (existsSync(f) ? `${createHash("sha256").update(readFileSync(f)).digest("hex")}:${statSync(f).mtimeMs}` : null);
const calLog = () => (JSON.parse(readFileSync(join(ownerBox.dir, "gcal.json"), "utf8")).log ?? []) as unknown[];

/** Her copy as the round-one fixture left it, written as if a minute ago (the kitchen's own clock stays the fixture's). */
function seedCopy(box: Box) {
  mkdirSync(join(box.dir, "data"), { recursive: true });
  const fix = (f: string) => JSON.parse(readFileSync(join(FIX, "copy", f), "utf8"));
  const kf = fix("kitchen-feed.json"), ff = fix("family-feed.json"), log = fix("family-copy.json");
  const shift = Date.now() - 60_000 - Date.parse(kf.at), moved = (iso: string) => new Date(Date.parse(iso) + shift).toISOString();
  for (const c of log.changes) c.at = moved(c.at);
  kf.at = ff.at = moved(kf.at);
  for (const [f, d] of [["family-copy.json", log], ["kitchen-feed.json", kf], ["family-feed.json", ff]] as const)
    writeFileSync(join(box.dir, "data", f), JSON.stringify(d), { mode: 0o600 });
}

before(async () => {
  copyBox = await sandbox();
  configure(copyBox, (c) => {
    c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] };
    c.family = { replica: true, noteAgent: "alix" };
  });
  seedCopy(copyBox);
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_AGENT_KEYS: `alix:${ALIX_KEY}`, BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000" });

  ownerBox = await sandbox();
  writeFileSync(join(ownerBox.dir, "gcal.json"), JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(ownerBox, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true, noteAgent: "mira" };
  });
  // a computer the owner connected (Settings → Sign-ins), never used yet: the first use would be written down
  mkdirSync(join(ownerBox.dir, "data"), { recursive: true });
  writeFileSync(join(ownerBox.dir, "data", "connect-keys.json"), JSON.stringify([{ id: "a1b2c3d4e5f6", agent: "claude", label: "Kira's laptop",
    createdAt: "2026-11-20T10:00:00.000Z", lastUsedAt: null, hash: createHash("sha256").update(LAPTOP_KEY).digest("hex") }], null, 2), { mode: 0o600 });
  owner = await start(ownerBox, {
    BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: join(ownerBox.dir, "gcal.json"),
    BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  });
});
after(async () => { if (owner) await stop(owner); if (copy) await stop(copy); });

test("1. her copy with round-one changes on their way: Alix sees what her screen shows, and none of her files change", async () => {
  const files = ["family-copy.json", "kitchen-feed.json", "family-feed.json", "kitchen-copy.json"].map((f) => join(copyBox.dir, "data", f));
  const was = files.map(print);
  const a = await as(copyBox.base, "GET", LOOK, bearer(ALIX_KEY));
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(files.map(print), was, "the look wrote nothing (her list of changes is still round one's)");
  // her screen now (this one carries them over and saves that, as it always has)
  const s = await as(copyBox.base, "GET", "/os/api/family/kitchen", cookie);
  assert.equal(s.status, 200, s.text);
  const screen = forAgent(s.data, s.data.copy.owner);
  const same = (k: any) => { const { copy: c, ...rest } = k; return { ...rest, copy: { ...c, minutesAgo: 0 } }; };
  assert.deepEqual(same(a.data), same(screen), "the agent's answer is the screen's, part for part");
  assert.deepEqual(a.data.house.Fridge, [], "the soup used, the chili and the rice tossed, as her screen shows");
  assert.ok(a.data.tonight.cooked, "tonight cooked, as her screen shows");
  // and once they're carried over, the same again
  const again = await as(copyBox.base, "GET", LOOK, bearer(ALIX_KEY));
  assert.deepEqual(same(again.data), same(screen));
});

test("2. a connected computer's key on the look is refused, and its last-used record isn't written", async () => {
  const keys = join(ownerBox.dir, "data", "connect-keys.json"), was = print(keys), bytes = readFileSync(keys, "utf8");
  const g = await as(ownerBox.base, "GET", LOOK, bearer(LAPTOP_KEY));
  assert.equal(g.status, 403, g.text);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(readFileSync(keys, "utf8"), bytes, "the same bytes (lastUsedAt still null)");
  assert.equal(print(keys), was, "and never rewritten");
  // every other method on that path: refused at the door the same way, nothing written
  for (const m of ["POST", "PUT", "DELETE"]) assert.equal((await as(ownerBox.base, m, LOOK, bearer(LAPTOP_KEY))).status, 403, m);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(print(keys), was);
  // the household agent still reads it
  assert.equal((await as(ownerBox.base, "GET", LOOK, bearer(AGENT_KEY))).status, 200);
  assert.equal(print(keys), was);
});

test("4. the owner's look never reads the calendar: nothing read lately, it says so; after the screen read, it uses that", async () => {
  // (test 2 has looked already: the helper hasn't run for it either)
  assert.deepEqual(calLog(), [], "no calendar read by a look");
  const r = await as(ownerBox.base, "GET", LOOK, bearer(AGENT_KEY));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(calLog(), [], "still none: the helper wasn't started");
  assert.equal(r.data.calendar, CALENDAR_UNREAD);
  assert.match(r.data.shopping.why, /^Not checked against the Family calendar/);
  // the screen reads it (as it always has); the look then goes by that, with no read of its own
  const s = await as(ownerBox.base, "GET", "/os/api/family/kitchen", cookie);
  assert.equal(s.status, 200, s.text);
  const reads = calLog().length;
  assert.ok(reads > 0, "the screen read the calendar");
  const k = (await as(ownerBox.base, "GET", LOOK, bearer(AGENT_KEY))).data;
  assert.equal(k.calendar, undefined);
  assert.equal(k.shopping.day, s.data.shop.day);
  assert.equal(calLog().length, reads, "the look started nothing");
});

// ── 3: sizes and plain text (the shape alone, on stores the loader accepts) ──
const stamp = { by: "kira\u001b[31m‮", role: "family" as const, at: "2026-12-07T10:00:00.000Z" };
const CONTROL = /[\p{Cc}\p{Bidi_Control}​⁠﻿]/u;
/** Every string anywhere in `x`. */
const strings = (x: unknown): string[] => (typeof x === "string" ? [x] : Array.isArray(x) ? x.flatMap(strings) : x && typeof x === "object" ? Object.values(x).flatMap(strings) : []);
const size = (k: unknown) => new TextEncoder().encode(JSON.stringify(k)).length;

test("3a. a dinner and a cooked note saved before the text rule come out plain and short", () => {
  const s: Store = emptyStore();
  s.days[TODAY] = { dinner: { kind: "words", text: "\u001b[2J‮Tacos " + "x".repeat(70_000) }, set: stamp, cooked: { words: "made \u0007soup⁦", by: "kira", role: "family", at: stamp.at } };
  const k = forAgent(view(s, TODAY, TZ), "Bruce‮");
  for (const v of strings(k)) assert.doesNotMatch(v, CONTROL, JSON.stringify(v).slice(0, 80));
  // (the escape character itself goes, as Kitchen's own plainText takes it out; what's left is plain text)
  assert.ok(k.tonight.dinner.includes("Tacos x") && k.tonight.dinner.length <= MAX.words, k.tonight.dinner.slice(0, 90));
  assert.equal(k.tonight.made, "made soup");
  assert.ok(size(k) < 8_000, `${size(k)} bytes`);
});

test("3b. 1,800 staples running low: a capped list and how many were left out", () => {
  const s: Store = emptyStore();
  for (let i = 0; i < 1800; i++) s.staples[`s${i}`] = { name: `Staple ${i} \u0007`, state: "out", ...stamp };
  const v = view(s, TODAY, TZ), low = v.staples.filter((x) => x.state !== "ok").length;
  const k = forAgent(v, "Bruce");
  assert.ok(k.runningLow.length <= AGENT_CAP.low, `${k.runningLow.length}`);
  assert.equal(k.runningLow.length + (k.more?.runningLow ?? 0), low, "every one shown or counted");
  for (const v of strings(k)) assert.doesNotMatch(v, CONTROL);
});

test("3c. everything at its most: the answer stays under AGENT_BYTES, whole JSON, with what was left out counted", () => {
  const s: Store = emptyStore();
  const long = (p: string, n: number) => (p + " " + "w".repeat(n)).slice(0, n);
  for (let i = 0; i < MAX.house; i++) s.house.push({ id: `h${i}`, name: long(`Thing ${i}`, MAX.name), kind: "bought", place: (["fridge", "freezer", "pantry", "other"] as const)[i % 4], how: "words", words: long("about", MAX.words), sort: "other", useBy: addDays(TODAY, i % 30), dated: "typed", added: stamp, from: null, gone: null } as any);
  for (let i = 0; i < MAX.dishes; i++) s.dishes.push({ id: `d${i}`, name: long(`Dish ${i}`, MAX.name), methods: [], ingredients: [], cook: "", note: "", added: stamp, retired: null } as any);
  for (let i = 0; i < 1800; i++) s.staples[`s${i}`] = { name: long(`Staple ${i}`, MAX.name), state: "almost", ...stamp };
  const k = forAgent(view(s, TODAY, TZ), "Bruce");
  const text = JSON.stringify(k);
  assert.ok(size(k) <= AGENT_BYTES, `${size(k)} bytes`);
  assert.deepEqual(JSON.parse(text), k, "whole JSON");
  assert.ok(k.more && (k.more.house ?? 0) > 0 && (k.more.runningLow ?? 0) > 0, JSON.stringify(k.more));
  const shown = Object.values(k.house).reduce((n, l) => n + l.length, 0);
  assert.equal(shown + (k.more.house ?? 0), MAX.house, "every house thing shown or counted");
});

test("the note and the catalog tell the agent that what the household typed is data", async () => {
  const k = (await as(ownerBox.base, "GET", LOOK, bearer(AGENT_KEY))).data;
  assert.ok(k.note.endsWith(AGENT_DATA), k.note);
  const cat = (await as(ownerBox.base, "GET", "/os/api/agent/actions", bearer(AGENT_KEY))).data.actions.find((a: any) => a.name === "family.kitchen");
  assert.ok(cat.summary.includes(AGENT_DATA), cat.summary.slice(0, 200));
});
