// Family → Kitchen's barcodes through the server (server/kitchen.ts scan, server/kitchen-lookup.ts): a barcode the house
// knows needs nothing outside; one it doesn't is looked up on Open Food Facts only while the owner has that switched on,
// by the server, with only the digits; what comes back is cleaned; a slow, failing or redirecting answer is given up on
// quickly and no more calls go out for a while; a name a request carries is never taken for the lookup's. The "Open Food
// Facts" here is a fake on this machine: no test reaches the network. Everything is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, client, configure, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const SAM = "sam-family-token-" + "f".repeat(24);
const NOW = zoned(2026, 12, 7, 11, 0, TZ).toISOString();
// made-up barcodes with right check digits
const BEANS = "0041196910759", OATS = "4006381333931", RICE = "0036000291452", SOUP = "0012345678905";

type Seen = { url: string; headers: IncomingMessage["headers"] };
const seen: Seen[] = [];
let answer: (url: string) => { status: number; body?: string; wait?: number; location?: string } = () => ({ status: 404 });
let fake: Server, box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const sam = (method: string, path: string, body?: unknown) => api.raw(method, path, body, { cookie: `bwos=${SAM}` });
const doIt = (a: unknown) => api.raw("POST", "/os/api/family/kitchen/do", a);

before(async () => {
  fake = createServer((req, res) => {
    seen.push({ url: req.url ?? "", headers: req.headers });
    const a = answer(req.url ?? "");
    setTimeout(() => {
      if (res.destroyed) return;
      res.writeHead(a.status, { "content-type": "application/json", ...(a.location ? { location: a.location } : {}) });
      res.end(a.body ?? "");
    }, a.wait ?? 0);
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  const port = (fake.address() as { port: number }).port;
  box = await sandbox();
  const state = join(box.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(box, (c) => {
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true };
  });
  srv = await start(box, { BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW,
    BWOS_USERS: `sam:family:${SAM}`, BWOS_KITCHEN_LOOKUP_URL: `http://127.0.0.1:${port}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); fake?.close(); });

test("off until the owner turns it on: an unknown barcode asks nobody, and a name in the request isn't taken", async () => {
  const r = await doIt({ kind: "scan", code: BEANS, park: true, found: "Something a request made up" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.unknown, true);
  assert.match(r.data.note, /Type its name on the Kitchen page/);
  assert.deepEqual(r.data.view.unnamed.map((u: any) => u.code), [BEANS], "kept to be named");
  assert.ok(!r.data.view.house.length, "nothing named from the request's words");
  assert.equal(seen.length, 0, "nothing went out");
  // typed wrong: plain words, nothing saved
  const bad = await doIt({ kind: "scan", code: "12ab" });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.kitchen, true);
  assert.match(bad.data.error, /numbers under the lines/);
});

test("the switch is the owner's: a family sign-in can't turn it on", async () => {
  const no = await sam("POST", "/os/api/family/kitchen/do", { kind: "settings", settings: { lookup: true } });
  assert.equal(no.status, 403);
  assert.match(no.data.error, /Only the owner/);
  const yes = await doIt({ kind: "settings", settings: { lookup: true } });
  assert.equal(yes.status, 200);
  assert.equal(yes.data.view.settings.lookup, true);
  // (round three: turning it on looks up the one already waiting, after the answer; it isn't known there)
  let v: any;
  for (let i = 0; i < 50 && !(v?.asked && !v.asked.going); i++) { v = (await api.raw("GET", "/os/api/family/kitchen")).data; if (!(v.asked && !v.asked.going)) await new Promise((r) => setTimeout(r, 100)); }
  assert.deepEqual([v.asked.named, v.asked.wait], [0, 1]);
  assert.deepEqual(seen.map((x) => x.url.includes(BEANS)), [true], "the waiting one, by its digits");
  seen.length = 0;
});

test("on: the server asks with the digits only; the name is cleaned; on the screen it fills in the form, on the phone it's added", async () => {
  answer = () => ({ status: 200, body: JSON.stringify({ status: 1, product: { product_name: "<b>Rolled</b> oats‮\u0007 with a name far too long to be a sensible product name at all here" } }) });
  const r = await sam("POST", "/os/api/family/kitchen/do", { kind: "scan", code: OATS });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(seen.length, 1);
  const q = seen[0];
  // (round four also asks which picture it has: still only the digits, nothing about the family)
  assert.match(q.url, new RegExp(`^/api/v2/product/${OATS}\\.json\\?fields=product_name,product_name_en,image_front_url,image_front_small_url,image_url$`), "the digits, nothing else");
  assert.equal(q.headers.cookie, undefined);
  assert.equal(q.headers.authorization, undefined);
  assert.equal(q.headers["user-agent"], "OS-Kitchen/1.0", "a plain client name, never the owner's");
  assert.deepEqual([r.data.unknown, r.data.found], [true, "Rolled oats with a name far too long to be a sensible"], "no markup, no hidden characters, 60 at most, cut at a word");
  assert.ok(!r.data.view.house.length, "the screen's form waits for a person to add it");
  // the phone's camera: the same code is added straight away, from what was kept (nothing asked again)
  const p = await doIt({ kind: "scan", code: OATS, park: true, place: "pantry" });
  assert.equal(seen.length, 1, "kept, not asked twice");
  assert.equal(p.data.view.house[0].name, "Rolled oats with a name far too long to be a sensible");
  assert.match(p.data.note, /Fix the name if it's wrong/);
  // once the house knows it, the next scan needs nothing outside
  const again = await doIt({ kind: "scan", code: OATS, park: true });
  assert.match(again.data.note, /one more/);
  assert.equal(seen.length, 1);
});

test("not known there: said plainly, kept as not known for a while", async () => {
  answer = () => ({ status: 404 });
  const r = await doIt({ kind: "scan", code: SOUP });
  assert.deepEqual([r.data.unknown, r.data.found], [true, undefined]);
  assert.match(r.data.note, /Type its name once and it will remember it/);
  await doIt({ kind: "scan", code: SOUP });
  assert.equal(seen.filter((s) => s.url.includes(SOUP)).length, 1, "asked once");
});

test("a redirect isn't followed, and after an answer that fails nothing goes out for a while (no storm of retries)", async () => {
  answer = (url) => (url.startsWith("/elsewhere") ? { status: 200, body: JSON.stringify({ status: 1, product: { product_name: "Followed" } }) } : { status: 302, location: `http://127.0.0.1:${(fake.address() as { port: number }).port}/elsewhere` });
  const before = seen.length;
  const r = await doIt({ kind: "scan", code: RICE });
  assert.equal(r.status, 200);
  assert.equal(r.data.unknown, true);
  assert.equal(seen.length, before + 1, "asked once, the redirect not followed");
  answer = () => ({ status: 200, body: JSON.stringify({ status: 1, product: { product_name: "Rice" } }) });
  const quiet = await doIt({ kind: "scan", code: BEANS });
  assert.equal(quiet.data.unknown, true);
  assert.equal(seen.length, before + 1, "quiet for a while after a failure");
});

test("too slow: given up on in about three seconds", async () => {
  const { lookupName } = await loadFresh();
  answer = () => ({ status: 200, wait: 6000, body: JSON.stringify({ status: 1, product: { product_name: "Slow" } }) });
  const t = Date.now();
  assert.equal(await lookupName(BEANS), null);
  const took = Date.now() - t;
  assert.ok(took >= 2500 && took < 5000, `gave up after ${took} ms`);
  // and an answer far too long is cut off and not used
  const { lookupName: again } = await loadFresh();
  answer = () => ({ status: 200, body: JSON.stringify({ status: 1, product: { product_name: "Big" }, pad: "x".repeat(200_000) }) });
  assert.equal(await again(OATS), null);
});

/** The lookup module on its own, in this test's process, pointed at the fake (a fresh copy each time: its own memory). */
let fresh = 0;
async function loadFresh(): Promise<typeof import("../server/kitchen-lookup.ts")> {
  process.env.NODE_ENV = "test";
  process.env.BWOS_KITCHEN_LOOKUP_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  return import(`../server/kitchen-lookup.ts?fresh=${++fresh}`);
}
