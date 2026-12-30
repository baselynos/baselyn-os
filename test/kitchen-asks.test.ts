// Family → Kitchen, the shopping list by asking the household's own agent (server/kitchen-asks.ts, docs/FAMILY-KITCHEN.md "Asking for the shopping list"). A real OS server with the switch on,
// one with it off, and what it guards:
// - Only the household's own agent, by its own env key; nobody else is offered it, and off it isn't there at all.
// - Each item is saved as the person who asked, by Kitchen's own rules; a name this OS doesn't know is refused.
// - Only what a person added by hand comes off. A dinner's ingredient stays, a ticked item stays.
// - Nothing but the week's own list moves: dinners, dishes, the house, ticks and settings stay as they were.
// - A bad ask changes nothing, whatever else is in it. The look still writes nothing.
// The kitchen's clock is fixed (Monday Dec 7 2026, 6:30 PM). Everything here is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const FAM = "family@test.example", KIRA = "kira-family-token-" + "f".repeat(24), OTTO_KEY = "otto-agent-key-" + "o".repeat(24);
const LAPTOP_KEY = "f".repeat(64), LIST = "/os/api/agent/family/kitchen/list", LOOK = "/os/api/agent/family/kitchen";
const NOW = zoned(2026, 12, 7, 18, 30, "America/Los_Angeles").toISOString(), TODAY = "2026-12-07";
let onBox: Box, offBox: Box, on: ChildProcess, off: ChildProcess;

async function call(base: string, headers: Record<string, string>, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, { method, redirect: "manual", headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const text = await r.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text };
}
const bearer = (k: string) => ({ authorization: `Bearer ${k}` });
const person = (token: string) => ({ cookie: `bwos=${encodeURIComponent(token)}` });
const mira = (m: string, p: string, b?: unknown) => call(onBox.base, bearer(AGENT_KEY), m, p, b);
const bruce = (m: string, p: string, b?: unknown) => call(onBox.base, person(TOKEN), m, p, b);
const ask = async (b: unknown) => { const r = await mira("POST", LIST, b); assert.equal(r.status, 200, r.text); return r.data; };
const screen = async () => (await bruce("GET", "/os/api/family/kitchen")).data;
const doIt = async (a: unknown) => { const r = await bruce("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, r.text); return r.data; };
const file = () => JSON.parse(readFileSync(join(onBox.dir, "data", "kitchen.json"), "utf8"));
const bytes = () => readFileSync(join(onBox.dir, "data", "kitchen.json"), "utf8");
/** The kitchen without the lists people add to by hand: what an ask may never move. */
const rest = () => { const s = file(); return { ...s, weeks: s.weeks.map((w: any) => ({ ...w, own: null })) }; };

const keysOf = (box: Box) => join(box.dir, "data", "connect-keys.json");
async function os(listAsks: boolean) {
  const box = await sandbox();
  const state = join(box.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(box, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }, { id: "otto", name: "Otto" }] };
    c.family = { calendar: FAM, kitchen: true, noteAgent: "mira", ...(listAsks ? { listAsks: true } : {}) };
  });
  // a computer the owner connected (Settings → Sign-ins), never used yet: a use would be written down
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(keysOf(box), JSON.stringify([{ id: "a1b2c3d4e5f6", agent: "claude", label: "Kira's laptop", createdAt: "2026-11-20T10:00:00.000Z", lastUsedAt: null,
    hash: createHash("sha256").update(LAPTOP_KEY).digest("hex") }]), { mode: 0o600 });
  const child = await start(box, {
    BWOS_DIST: fakeDist(box), BWOS_USERS: `kira:family:${KIRA}`, BWOS_AGENT_KEYS: `mira:${AGENT_KEY},otto:${OTTO_KEY}`,
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
  });
  return { box, child };
}
before(async () => {
  const [a, b] = await Promise.all([os(true), os(false)]);
  onBox = a.box; on = a.child; offBox = b.box; off = b.child;
});
after(async () => { for (const c of [on, off]) if (c) await stop(c); });

test("a person asks: it goes on the list under their name, once, with what they said", async () => {
  await screen();
  const r = await ask({ for: "kira", add: [{ name: "Milk", amount: "2 gallons" }, "Bread", { name: "milk" }] });
  assert.deepEqual([r.added, r.already, r.removed, r.refused], [["Milk", "Bread"], ["Milk"], [], []]);
  assert.deepEqual((await ask({ for: "bruce", add: [{ name: "Coffee", store: "Corner Market" }] })).added, ["Coffee"]);
  const items = (await screen()).shop.items;
  const milk = items.filter((x: any) => x.name === "Milk");
  assert.deepEqual([milk.length, milk[0].amount, milk[0].from], [1, "2 gallons", "own"]);
  const own = file().weeks.flatMap((w: any) => w.own);
  assert.deepEqual(own.map((x: any) => [x.name, x.added.by, x.added.role]), [["Milk", "kira", "family"], ["Bread", "kira", "family"], ["Coffee", "owner", "owner"]]);
});

test("off the list: only what a person added, never a dinner's ingredient or something ticked off", async () => {
  await doIt({ kind: "dish.add", dish: { name: "Turkey tacos", methods: ["stove"], ingredients: [{ name: "Tortillas", store: "Corner Market", price: 3 }] } });
  const v = await screen();
  await doIt({ kind: "day.set", day: v.shop.day, dinner: { kind: "dish", dish: v.dishes[0].id } });
  const bread = (await screen()).shop.items.find((x: any) => x.name === "Bread");
  await doIt({ kind: "list.check", week: v.shop.week, key: bread.key, done: true });
  const before = rest();
  const r = await ask({ for: "bruce", remove: ["milk", "Tortillas", "Bread", "Caviar"] });
  assert.deepEqual([r.removed, r.refused.map((x: any) => x.name)], [["Milk"], ["Tortillas", "Bread", "Caviar"]]);
  assert.match(r.refused[0].why, /Kitchen page/);
  assert.deepEqual(r.refused.slice(1).map((x: any) => x.why), ["It's already checked off.", "It isn't on the list."]);
  assert.deepEqual(rest(), before, "nothing but the hand-made list moved");
  const names = (await screen()).shop.items.map((x: any) => x.name);
  assert.ok(names.includes("Tortillas") && names.includes("Bread") && !names.includes("Milk"));
});

test("adding never moves a dinner, a dish, the house, a tick or a setting, and no other change gets through", async () => {
  const before = rest();
  await ask({ for: "kira", add: ["Apples"], remove: ["Apples"], kind: "day.set", day: TODAY, dinner: null, settings: { budget: 1 } });
  assert.deepEqual(rest(), before);
  assert.ok((await screen()).shop.items.some((x: any) => x.name === "Apples"), "off first, then on");
});

test("a bad ask changes nothing", async () => {
  await screen();
  const before = bytes();
  for (const b of [{ add: ["Milk"] }, { for: "mira", add: ["Milk"] }, { for: "constructor", add: ["Milk"] }, { for: ["kira"], add: ["Milk"] }, { for: "kira" }, { for: "kira", add: "Milk" },
    { for: "kira", add: ["Milk", ""] }, { for: "kira", add: ["Milk", { name: 7 }] }, { for: "kira", add: ["Milk", null] }, { for: "kira", add: ["Milk", "x".repeat(61)] },
    { for: "kira", add: ["Milk", { name: "Rice", amount: "x".repeat(41) }] }, { for: "kira", add: Array.from({ length: 13 }, (_, n) => `Thing ${n}`) }, { for: "kira", add: ["Milk"], remove: [{}] }, { for: "kira", add: ["Milk"], remove: [" "] }, "nonsense", "null"])
    assert.equal((await mira("POST", LIST, b)).status, 400, JSON.stringify(b));
  assert.equal(bytes(), before);
});

test("only the household's own agent, by its own key; the rest of Kitchen still refuses it", async () => {
  await screen();
  const before = bytes(), keys = readFileSync(keysOf(onBox), "utf8");
  assert.equal((await call(onBox.base, bearer(LAPTOP_KEY), "POST", LIST, { for: "bruce", add: ["Milk"] })).status, 403, "a connected computer's key");
  for (const h of [bearer(OTTO_KEY), bearer(LAPTOP_KEY), person(TOKEN), person(KIRA), {}] as Record<string, string>[]) {
    const r = await call(onBox.base, h, "POST", LIST, { for: "bruce", add: ["Milk"] });
    assert.ok([401, 403].includes(r.status), `${JSON.stringify(h)}: ${r.status}`);
  }
  for (const m of ["PUT", "PATCH", "DELETE", "GET"]) assert.ok([404, 405].includes((await mira(m, LIST, m === "GET" ? undefined : { for: "bruce", add: ["Milk"] })).status), m);
  assert.equal((await mira("POST", "/os/api/family/kitchen/do", { kind: "leftover", what: "Soup" })).status, 403);
  assert.equal(bytes(), before);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(readFileSync(keysOf(onBox), "utf8"), keys, "the refused key's last use isn't even written down");
  const offered = async (k: string) => (await call(onBox.base, bearer(k), "GET", "/os/api/agent/actions")).data.actions.map((a: any) => a.name);
  assert.ok((await offered(AGENT_KEY)).includes("family.groceries") && !(await offered(OTTO_KEY)).includes("family.groceries"));
  const look = await mira("GET", LOOK);
  assert.match(look.data.note, /family\.groceries, when a person asked you to\. For anything else, tell them where to tap\./);
  assert.equal(bytes(), before, "the look still writes nothing");
});

test("Kitchen switched off: the same plain refusal a person gets", async () => {
  assert.equal((await bruce("PUT", "/os/api/features", { kitchen: false })).status, 200);
  assert.equal((await mira("POST", LIST, { for: "bruce", add: ["Milk"] })).status, 404);
  assert.ok(!(await mira("GET", "/os/api/agent/actions")).data.actions.some((a: any) => a.name === "family.groceries"));
  assert.equal((await bruce("PUT", "/os/api/features", { kitchen: true })).status, 200);
});

test("without the config's switch there's no such route and no such action, and the look says look only", async () => {
  const theirs = (m: string, p: string, b?: unknown) => call(offBox.base, bearer(AGENT_KEY), m, p, b);
  assert.equal((await theirs("POST", LIST, { for: "bruce", add: ["Milk"] })).status, 404);
  const kitchen = (await theirs("GET", "/os/api/agent/actions")).data.actions.filter((a: any) => /kitchen/.test(a.path));
  assert.deepEqual(kitchen.map((a: any) => a.name), ["family.kitchen"]);
  assert.match(kitchen[0].summary, /Look only\. You cannot change Kitchen\./);
  assert.match((await theirs("GET", LOOK)).data.note, /^Look only\. You cannot change Kitchen\./);
});
