// Family → Kitchen through the server (server/kitchen.ts): on only with family.kitchen (absent otherwise, 404); the
// owner and a family sign-in do the same things, the import is the owner's only, a viewer and an agent key get
// nothing; the shopping day follows the Family calendar (a busy Tuesday morning → Wednesday) and falls back to Tuesday
// when it can't be read; two people's changes on different nights both stay; the one weekly note goes out the evening
// before the shopping day, once; data/kitchen.json is 600. The calendar is test/fixtures/fake-gcal.py; the clock is
// fixed with BWOS_KITCHEN_NOW. Everything here is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, client, configure, logOf, AGENT_KEY, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const SAM = "sam-family-token-" + "f".repeat(24);
const VIEW = "viewer-token-" + "v".repeat(24);
// Monday Dec 7, 6 PM: the evening before Tuesday Dec 8
const NOW = zoned(2026, 12, 7, 18, 0, TZ).toISOString();
const at = (d: number, h: number) => zoned(2026, 12, d, h, 0, TZ).toISOString();
const ev = (id: string, s: string, e: string) => ({ id, summary: "Dentist", status: "confirmed", start: { dateTime: s }, end: { dateTime: e } });
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const sam = (method: string, path: string, body?: unknown) => api.raw(method, path, body, { cookie: `bwos=${SAM}` });
const viewer = (method: string, path: string, body?: unknown) => api.raw(method, path, body, { cookie: `bwos=${VIEW}` });
const agent = (method: string, path: string, body?: unknown) => api.raw(method, path, body, { authorization: `Bearer ${AGENT_KEY}`, cookie: "" });
const until = async (what: () => Promise<boolean>, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await what()) return; await new Promise((r) => setTimeout(r, 200)); } throw new Error("timed out waiting"); };

async function boot(b: Box, cal: unknown, kitchen = true, more: Record<string, string> = {}) {
  const state = join(b.dir, "gcal.json");
  writeFileSync(state, JSON.stringify(cal));
  configure(b, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, ...(kitchen ? { kitchen: true } : {}) };
  });
  return start(b, { BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, ...more });
}

before(async () => {
  box = await sandbox();
  // Tuesday Dec 15 has a busy morning: the second week's shopping day moves to Wednesday
  srv = await boot(box, { calendars: { [FAM]: [ev("dentist", at(15, 9), at(15, 10))] } }, true, { BWOS_USERS: `sam:family:${SAM},vic:viewer:${VIEW}`, BWOS_KITCHEN_TICK_MS: "400" });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

test("the owner reads it; the first week is Tuesday, and the next follows the calendar past a busy morning", async () => {
  const r = await api.get("/os/api/family/kitchen");
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.today, "2026-12-07");
  assert.equal(r.data.next.start, "2026-12-08", "the first week: the coming Tuesday");
  const after = r.data.next.end;
  assert.equal(after, "2026-12-15", "it runs to the day before the next shopping day: Wednesday the 16th, since Tuesday's morning is busy");
  assert.equal(r.data.shop.day, "2026-12-08");
  assert.equal(statSync(join(box.dir, "data", "kitchen.json")).mode & 0o777, 0o600);
});

test("a family sign-in does what the owner does; the import is the owner's; a viewer and an agent key get nothing", async () => {
  const add = await sam("POST", "/os/api/family/kitchen/do", { kind: "dish.add", dish: { name: "Turkey tacos", methods: ["stove"], ingredients: [{ name: "Tortillas", store: "Corner Market", price: 3 }] } });
  assert.equal(add.status, 200, JSON.stringify(add.data));
  assert.equal(add.data.view.dishes[0].added.by, "sam");
  const owner = await api.post("/os/api/family/kitchen/do", { kind: "dish.add", dish: { name: "Air fryer wings", methods: ["air-fryer"], ingredients: [{ name: "Wings", price: 9 }] } });
  assert.equal(owner.status, 200);
  // two people, two nights, one after the other: both stay
  const tue = await sam("POST", "/os/api/family/kitchen/do", { kind: "day.set", day: "2026-12-08", dinner: { kind: "out" } });
  const wed = await api.post("/os/api/family/kitchen/do", { kind: "day.set", day: "2026-12-09", dinner: { kind: "words", text: "Soup from the freezer" } });
  assert.equal(tue.status, 200); assert.equal(wed.status, 200);
  const nights = Object.fromEntries(wed.data.view.next.nights.map((n: any) => [n.day, n]));
  assert.deepEqual([nights["2026-12-08"].dinner, nights["2026-12-08"].set.by], [{ kind: "out" }, "sam"]);
  assert.deepEqual(nights["2026-12-09"].dinner, { kind: "words", text: "Soup from the freezer" });
  // the import
  const file = { dishes: [{ name: "Chili", methods: ["slow cooker"] }, { name: "turkey tacos", note: "would overwrite" }] };
  assert.equal((await sam("POST", "/os/api/family/kitchen/import", file)).status, 403, "a family sign-in can't load a file");
  const imp = await api.post("/os/api/family/kitchen/import", file);
  assert.equal(imp.status, 200, JSON.stringify(imp.data));
  assert.deepEqual([imp.data.added, imp.data.skipped], [["Chili"], ["turkey tacos"]]);
  const bad = await api.post("/os/api/family/kitchen/import", { dishes: [{ name: "x", methods: ["toaster"] }] });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /Nothing was added/);
  // nobody else
  for (const [m, p] of [["GET", "/os/api/family/kitchen"], ["POST", "/os/api/family/kitchen/do"], ["POST", "/os/api/family/kitchen/import"]]) {
    const b = m === "GET" ? undefined : {};
    assert.equal((await viewer(m, p, b)).status, 403, `viewer ${m} ${p}`);
    assert.equal((await agent(m, p, b)).status, 403, `agent ${m} ${p}`);
  }
  // a refusal is plain words
  const no = await sam("POST", "/os/api/family/kitchen/do", { kind: "day.set", day: "2027-03-01", dinner: { kind: "out" } });
  assert.equal(no.status, 400); assert.equal(no.data.error, "That day is too far off to plan here.");
  const odd = await sam("POST", "/os/api/family/kitchen/do", { kind: "drop-table" });
  assert.equal(odd.status, 400);
});

test("one note, the evening before the shopping day, and only once", async () => {
  const notes = async () => ((await api.get("/os/api/notify?limit=50")).data?.items ?? []) as any[];
  await until(async () => JSON.stringify(await notes()).includes("Fridge clean-out tonight"));
  const all = (await notes()).filter((n: any) => /Fridge clean-out tonight/.test(n.title));
  assert.equal(all.length, 1);
  assert.equal(all[0].title, "Fridge clean-out tonight. Next week's dinners and the shopping list are ready.");
  assert.equal(all[0].url, "/?family=kitchen");
  const k = await api.get("/os/api/family/kitchen");
  assert.equal(k.data.cleanout.due, true, "and the clean-out is up on the page");
});

test("the calendar can't be read: Tuesday, and it says why; without family.kitchen Kitchen isn't on the OS at all", async () => {
  const b = await sandbox();
  let s = await boot(b, { fail: { [FAM]: "no access" }, calendars: {} });
  try {
    const a = client(b);
    const r = await a.get("/os/api/family/kitchen");
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual([r.data.next.start, r.data.next.why], ["2026-12-08", "no-calendar"]);
    await stop(s);
    s = await boot(b, { calendars: {} }, false);
    const off = await a.get("/os/api/family/kitchen");
    assert.equal(off.status, 404);
    assert.ok((await a.get("/os/api/features")).data.absent.includes("kitchen"));
    assert.equal((await a.get("/os/api/family/month?from=2026-12-01&to=2026-12-31")).status, 200, "Family itself is still there");
  } finally { await stop(s); }
});

// ── review round 1 (2026-11-28): the reviewers' repros, each failing on the code before the fix ──

test("changes made at the same moment, while the calendar read is still on its way, are all kept", async () => {
  const b = await sandbox();
  const s = await boot(b, { calendars: { [FAM]: [] } });
  try {
    const a = client(b);
    // the very first requests on a fresh server: each one waits on the same calendar read
    const names = ["Soup", "Rice", "Curry", "Pasta", "Stew", "Beans"];
    const all = await Promise.all(names.map((what) => a.post("/os/api/family/kitchen/do", { kind: "leftover", what })));
    assert.deepEqual(all.map((r) => r.status), names.map(() => 200));
    const kept = JSON.parse(readFileSync(join(b.dir, "data", "kitchen.json"), "utf8")).house.map((h: any) => h.name).sort();
    assert.deepEqual(kept, [...names].sort(), "every one of them, not only the last to save");
  } finally { await stop(s); }
});

test("a kitchen.json that's there but can't be read is never written over: every look and change says so plainly", async () => {
  const b = await sandbox();
  mkdirSync(join(b.dir, "data"), { recursive: true });
  const file = join(b.dir, "data", "kitchen.json");
  const s = await boot(b, { calendars: { [FAM]: [] } });
  try {
    const a = client(b);
    // (the last: it parses, but its dishes and house aren't lists, so it isn't read as an empty kitchen)
    for (const bad of ['{"v":1,"dishes":[', '{"v":2,"dishes":[]}', "[]", "", '{"v":1,"dishes":{"unreadable":[1,2]},"house":{"unreadable":[1]}}']) {
      writeFileSync(file, bad, { mode: 0o600 });
      const look = await a.get("/os/api/family/kitchen");
      assert.equal(look.status, 503, bad);
      assert.equal(look.data.error, "Kitchen couldn't be opened, so nothing was changed. What was saved is kept as it was.");
      const change = await a.post("/os/api/family/kitchen/do", { kind: "leftover", what: "Soup" });
      assert.equal(change.status, 503);
      assert.equal((await a.post("/os/api/family/kitchen/import", { dishes: [{ name: "Pie" }] })).status, 503);
      await new Promise((r) => setTimeout(r, 900)); // the weekly-note loop has had its turns too
      assert.equal(readFileSync(file, "utf8"), bad, "left exactly as it was");
    }
    // only a file that isn't there at all starts a fresh kitchen
    rmSync(file);
    assert.equal((await a.get("/os/api/family/kitchen")).status, 200);
  } finally { await stop(s); }
});

test("final round 9: a kitchen.json that can't be saved is answered with one plain line, to a family sign-in too, and the detail goes to the journal", async () => {
  const b = await sandbox();
  const s = await boot(b, { calendars: { [FAM]: [] } }, true, { BWOS_USERS: `sam:family:${SAM}` });
  const data = join(b.dir, "data");
  try {
    const a = client(b);
    assert.equal((await a.get("/os/api/family/kitchen")).status, 200); // the file is there now
    chmodSync(data, 0o500); // and the folder can't be written
    const r = await a.raw("POST", "/os/api/family/kitchen/do", { kind: "leftover", what: "Soup" }, { cookie: `bwos=${SAM}` });
    assert.equal(r.status, 503);
    assert.deepEqual(r.data, { error: "Kitchen couldn't save that just now, so nothing was changed. Try again in a moment.", kitchen: true });
    assert.doesNotMatch(JSON.stringify(r.data), /EACCES|\/tmp|data\/kitchen|permission/i);
    assert.match(logOf(s), /kitchen: data\/kitchen\.json couldn't be saved \(EACCES/);
    // and a refusal of Kitchen's own says it's Kitchen's, so the screen shows it as it is
    chmodSync(data, 0o700);
    const no = await a.post("/os/api/family/kitchen/do", { kind: "leftover", what: "" });
    assert.deepEqual([no.status, no.data], [400, { error: "Say what the leftovers are.", kitchen: true }]);
  } finally { chmodSync(data, 0o700); await stop(s); }
});

test("the weekly note is kept as sent only once it went: with notifications off it waits, and goes once they're on", async () => {
  const b = await sandbox();
  const state = join(b.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(b, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true };
    c.features = { notifications: false };
  });
  const s = await start(b, { BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "300" });
  try {
    const a = client(b);
    assert.equal((await a.get("/os/api/family/kitchen")).status, 200);
    await new Promise((r) => setTimeout(r, 1500));
    const weeks = () => JSON.parse(readFileSync(join(b.dir, "data", "kitchen.json"), "utf8")).weeks;
    assert.equal(weeks()[0].reminded, null, "not marked: nothing went out");
    assert.equal((await a.raw("PUT", "/os/api/features", { notifications: true })).status, 200);
    await until(async () => !!weeks()[0].reminded);
    const notes = ((await a.get("/os/api/notify?limit=50")).data?.items ?? []).filter((n: any) => /Fridge clean-out tonight/.test(n.title));
    assert.equal(notes.length, 1);
  } finally { await stop(s); }
});
