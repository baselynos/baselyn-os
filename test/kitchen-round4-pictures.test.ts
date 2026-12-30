// Family → Kitchen round four: the product's own picture after a scan (server/kitchen.ts, server/kitchen-pics.ts, the
// picture half of server/kitchen-lookup.ts, the family sync's pictures in server/family-sync.ts and family-copy.ts).
// The owner's OS fetches it only while the owner's lookup switch is on, through the same door as the name (only the
// digits leave, the same hourly share, the same quiet after a failure, no cookies, a plain client name); keeps a fresh
// small copy; serves it by barcode; sends it to the family copy over the family sync, which never calls out itself;
// fills in pictures for barcodes remembered before, a few at a time, only while the switch is on; and keeps nothing
// that isn't a picture or that moved to another host. Two real OS servers and a fake Open Food Facts on this machine
// whose pictures are made on the spot: nothing reaches the network. Every product, picture and person is made up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";

const TZ = "America/Los_Angeles";
const FAM = "family@test.example";
const KIRA = "kira-family-token-" + "f".repeat(24);
const SYNC_KEY = "bruceos-family-key-" + "s".repeat(24);
const NOW = zoned(2026, 12, 7, 11, 0, TZ).toISOString();
// made-up barcodes with right check digits
const MILK = "0012345678905", RICE = "0036000291452", OATS = "4006381333931", SOUP = "0041196910759", TEA = "96385074", BEANS = "5012345678900";
let bruceBox: Box, copyBox: Box, bruceOs: ChildProcess, copy: ChildProcess, fake: Server, elsewhere: Server;
let fakeOrigin = "", elsewhereHits = 0;
type Hit = { path: string; ua: string; cookie: boolean; auth: boolean };
const hits: Hit[] = [];
let names: Record<string, string> = {};
/** What each made-up product's picture address answers: a picture (default), a page that says it's a JPEG, or a move. */
const odd: Record<string, "html" | "moved"> = {};
const pictureOf = (code: string) => `/images/products/${code.slice(0, 3)}/${code.slice(3, 6)}/${code.slice(6)}/front_en.4.400.jpg`;
const madeUp = (colour: string) => sharp({ create: { width: 900, height: 1200, channels: 3, background: colour } })
  .withExif({ IFD0: { Make: "MadeUpCam", Copyright: "Made up for a test" } }).jpeg().toBuffer();

async function as(base: string, headers: Record<string, string>, method: string, path: string, body?: unknown) {
  const r = await fetch(base + path, { method, redirect: "manual", headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  let data: any = buf.toString("utf8");
  try { data = JSON.parse(data); } catch {}
  return { status: r.status, data, buf, type: r.headers.get("content-type") ?? "" };
}
const owner = { cookie: `bwos=${TOKEN}` };
const bruce = (m: string, p: string, b?: unknown) => as(bruceBox.base, owner, m, p, b);
const kiraSignin = (m: string, p: string) => as(bruceBox.base, { cookie: `bwos=${encodeURIComponent(KIRA)}` }, m, p);
const kira = (m: string, p: string, b?: unknown) => as(copyBox.base, owner, m, p, b);
const bruceDo = async (a: unknown) => { const r = await bruce("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const sync = async () => { const r = await bruce("POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };
const page = async () => (await bruce("GET", "/os/api/family/kitchen")).data;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: () => Promise<T>, ok: (v: T) => boolean, tries = 120) {
  let v!: T;
  for (let i = 0; i < tries; i++) { v = await what(); if (ok(v)) return v; await wait(50); }
  return v;
}

before(async () => {
  elsewhere = createServer((_q, res) => { elsewhereHits++; res.writeHead(200, { "content-type": "image/jpeg" }); res.end("x"); });
  await new Promise<void>((r) => elsewhere.listen(0, "127.0.0.1", r));
  fake = createServer(async (req: IncomingMessage, res) => {
    const path = req.url ?? "";
    hits.push({ path, ua: String(req.headers["user-agent"] ?? ""), cookie: "cookie" in req.headers, auth: "authorization" in req.headers });
    const code = /\/product\/(\d+)\.json/.exec(path)?.[1];
    if (code) {
      const name = names[code];
      res.writeHead(name ? 200 : 404, { "content-type": "application/json" });
      res.end(name ? JSON.stringify({ status: 1, product: { product_name: name, image_front_url: fakeOrigin + pictureOf(code) } }) : "");
      return;
    }
    const pic = Object.keys(names).find((c) => pictureOf(c) === path);
    if (!pic) { res.writeHead(404); res.end(); return; }
    if (odd[pic] === "moved") { res.writeHead(302, { location: `http://127.0.0.1:${(elsewhere.address() as { port: number }).port}${pictureOf(pic)}` }); res.end(); return; }
    if (odd[pic] === "html") { res.writeHead(200, { "content-type": "image/jpeg" }); res.end("<html><body>a page, not a picture</body></html>"); return; }
    res.writeHead(200, { "content-type": "image/jpeg" });
    res.end(await madeUp(pic === MILK ? "#f4f1ea" : pic === RICE ? "#d9c7a3" : "#8e44ad"));
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  fakeOrigin = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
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
  copy = await start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000", BWOS_KITCHEN_LOOKUP_URL: fakeOrigin });
  configure(bruceBox, (c) => {
    c.instance = { product: "Bruce Works OS", owner: "Bruce", pronoun: "he" };
    c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] };
    c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } };
  });
  bruceOs = await start(bruceBox, {
    BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000",
    BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py", BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000",
    BWOS_KITCHEN_LOOKUP_URL: fakeOrigin, BWOS_KITCHEN_PIC_WAIT_MS: "4000",
  });
  // a barcode a person named before the lookup was on (no picture then), and the month sent once
  await bruceDo({ kind: "house.add", name: "Long grain rice", code: RICE, place: "pantry", how: "count", count: "2" });
  await sync();
});
after(async () => { if (bruceOs) await stop(bruceOs); if (copy) await stop(copy); fake?.close(); elsewhere?.close(); });

test("the switch off: a scan asks nobody for a name or a picture, and nothing is drawn", async () => {
  names = { [MILK]: "Made-up whole milk", [RICE]: "Made-up long grain rice" };
  hits.length = 0;
  const r = await bruceDo({ kind: "scan", code: MILK });
  assert.equal(r.unknown, true);
  assert.equal(r.view.pics, undefined, "no picture: nothing for the page to draw");
  assert.deepEqual(hits, [], "nothing went out");
  assert.equal((await bruce("GET", `/os/api/family/kitchen/pic/${MILK}`)).status, 404);
});

test("switched on: a scan the lookup knows comes back with the product's own picture, a fresh small copy with nothing else in it", async () => {
  await bruceDo({ kind: "settings", settings: { lookup: true } });
  // (turning it on fills in the barcode a person named before: let that finish first)
  assert.ok((await until(page, (v) => !!v.pics?.[RICE])).pics?.[RICE], "filled in once the switch is on");
  hits.length = 0;
  const r = await bruceDo({ kind: "scan", code: MILK });
  assert.deepEqual([r.unknown, r.found], [true, "Made-up whole milk"]);
  assert.match(r.view.pics?.[MILK] ?? "", /^[a-f0-9]{12}$/, "the add form has the picture to show");
  // only the digits went out, then the picture's own address; no cookie, no sign-in, a plain client name
  assert.deepEqual(hits.map((h) => h.path.split("?")[0]), [`/api/v2/product/${MILK}.json`, pictureOf(MILK)]);
  assert.ok(hits.every((h) => h.ua === "OS-Kitchen/1.0" && !h.cookie && !h.auth), JSON.stringify(hits));
  const pic = await bruce("GET", `/os/api/family/kitchen/pic/${MILK}`);
  assert.equal(pic.status, 200);
  assert.equal(pic.type, "image/webp");
  const m = await sharp(pic.buf).metadata();
  assert.deepEqual([m.format, m.width, m.height, !!m.exif, !!m.icc, !!m.xmp], ["webp", 320, 320, false, false, false], "made here, small, the camera's details gone (a 320 square since fix pass 1: N5)");
  // added by name: its house row has the picture; a family sign-in sees it too
  await bruceDo({ kind: "house.add", name: "Made-up whole milk", code: MILK, how: "level", place: "fridge" });
  assert.equal((await page()).pics?.[MILK], r.view.pics[MILK]);
  assert.equal((await kiraSignin("GET", `/os/api/family/kitchen/pic/${MILK}`)).status, 200);
});

test("asked for by barcode only: anything else finds nothing, and nobody outside the house gets one", async () => {
  for (const ask of [OATS, "..%2Fkitchen.json", `${MILK}.webp`, "kitchen.json", "%2e%2e"]) {
    const r = await bruce("GET", `/os/api/family/kitchen/pic/${ask}`);
    assert.ok([400, 404].includes(r.status), `${ask}: ${r.status}`);
    assert.ok(!r.type.startsWith("image/"), ask);
  }
  const stranger = await as(bruceBox.base, {}, "GET", `/os/api/family/kitchen/pic/${MILK}`);
  assert.ok([401, 403].includes(stranger.status), String(stranger.status));
});

test("her copy gets the pictures over the family sync, the very same bytes, and never asks outside itself", async () => {
  hits.length = 0;
  const r = await sync();
  assert.equal(r.ok, true, JSON.stringify(r));
  const hers = (await kira("GET", "/os/api/family/kitchen")).data;
  const mine = await page();
  assert.deepEqual(hers.pics, mine.pics, "the same pictures, known by the same versions");
  for (const code of [MILK, RICE]) {
    const [a, b] = [await bruce("GET", `/os/api/family/kitchen/pic/${code}`), await kira("GET", `/os/api/family/kitchen/pic/${code}`)];
    assert.equal(b.status, 200, code);
    assert.ok(a.buf.equals(b.buf), code);
  }
  // (her scan of a barcode the house doesn't know waits for the owner's OS: her copy asks nobody)
  names[OATS] = "Made-up rolled oats";
  await kira("POST", "/os/api/family/kitchen/do", { kind: "scan", code: OATS, park: true });
  assert.deepEqual(hits, [], "her copy called nobody; the sync itself sent nothing outside");
  // a second pass with nothing new sends no pictures again
  const again = await sync();
  assert.equal(again.ok, true);
});

test("her parked scan reaching the owner's OS is looked up there, and its picture comes back to her copy", async () => {
  await sync(); // (her scan goes over; the owner's OS names it and fetches its picture in the background)
  assert.ok((await until(page, (v) => !!v.pics?.[OATS])).pics?.[OATS], "looked up on the owner's OS");
  assert.ok((await until(async () => { await sync(); return (await kira("GET", "/os/api/family/kitchen")).data; }, (v) => !!v.pics?.[OATS], 40)).pics?.[OATS], "and sent to her copy");
  assert.equal((await kira("GET", `/os/api/family/kitchen/pic/${OATS}`)).status, 200);
});

test("a page that says it's a JPEG is never kept: the scan is named and nothing is drawn", async () => {
  names[SOUP] = "Made-up tomato soup"; odd[SOUP] = "html";
  const r = await bruceDo({ kind: "scan", code: SOUP });
  assert.equal(r.found, "Made-up tomato soup");
  assert.equal(r.view.pics?.[SOUP], undefined);
  assert.equal((await bruce("GET", `/os/api/family/kitchen/pic/${SOUP}`)).status, 404);
});

test("a picture that moved to another host is never followed; it starts the pictures' five-minute quiet (names go on: fix pass 1, L1)", async () => {
  names[TEA] = "Made-up green tea"; odd[TEA] = "moved";
  elsewhereHits = 0;
  const r = await bruceDo({ kind: "scan", code: TEA });
  assert.equal(r.found, "Made-up green tea", "the name still came");
  assert.equal(r.view.pics?.[TEA], undefined);
  assert.equal(elsewhereHits, 0, "the move wasn't followed");
  // the quiet is the pictures' own: the next barcode's name is still asked, its picture isn't
  names[BEANS] = "Made-up baked beans";
  hits.length = 0;
  const next = await bruceDo({ kind: "scan", code: BEANS });
  assert.equal(next.found, "Made-up baked beans");
  assert.deepEqual(hits.map((h) => h.path.split("?")[0]), [`/api/v2/product/${BEANS}.json`], "no picture call inside the quiet");
});
