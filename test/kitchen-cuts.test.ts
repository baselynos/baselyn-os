// Family → Kitchen's product pictures cut out of their background (server/kitchen-cuts.ts, the worker in server/kitchen.ts,
// and their way to a family copy in server/family-sync.ts and family-copy.ts). A photo this OS keeps goes to the owner's
// own image service and nowhere else, comes back without its background, and is kept only when it's a whole thing: one
// cropped by its photo, with a side missing, or next to nothing isn't, and the stock picture stands there as before. The
// plain picture picked for a barcode takes its cut-out off the page everywhere. Two real OS servers and a fake image
// service on this machine; every picture is drawn on the spot. Nothing here is real and nothing reaches the network.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { TOKEN, configure, fakeDist, sandbox, start, stop, type Box } from "./helpers.ts";
import { zoned } from "../src/lib/when.ts";
import { trimmed, store, withPictures } from "../server/kitchen-cuts.ts";

const TZ = "America/Los_Angeles", FAM = "family@test.example", SYNC_KEY = "bruceos-family-key-" + "s".repeat(24), KIRA = "kira-family-token-" + "f".repeat(24);
const NOW = zoned(2026, 12, 7, 11, 0, TZ).toISOString();
const MILK = "0012345678905", RICE = "0036000291452", SAUCE = "4006381333931";
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- made-up cut-outs, as the image service answers them: a PNG, see-through around the thing ----
const png = (inside: string, w = 400, h = 400) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${inside}</svg>`)).png().toBuffer();
const bottle = (color: string) => `<rect x="180" y="40" width="40" height="70" fill="#ffffff"/><rect x="140" y="110" width="120" height="250" rx="14" fill="${color}"/>`;
const shapeOf = (code: string) => withPictures({ house: [{ code }], unnamed: [], plain: [] } as never).cuts?.[code];

test("a clean cut is trimmed to the thing itself, small, with where its food starts and ends and its own color", async () => {
  const out = (await trimmed(await png(bottle("#c83220"))))!;
  const m = await sharp(out).metadata();
  assert.deepEqual([m.format, m.width, m.height, m.hasAlpha, !!m.exif], ["webp", 120, 320, true, false]);
  store("0000000000017", out);
  const cut = shapeOf("0000000000017")!;
  assert.deepEqual([cut.w, cut.h], [120, 320]);
  assert.ok(cut.from <= .06 && cut.to > .7 && cut.to < .82, `the neck and the cap hold no food: ${JSON.stringify(cut)}`);
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(cut.color.slice(i, i + 2), 16));
  assert.ok(r > 170 && g < 80 && b < 70, `the sauce's own color, not the cap's: ${cut.color}`);
  // a big one is made small
  const big = (await trimmed(await png(`<rect x="300" y="100" width="600" height="1500" fill="#123456"/>`, 1200, 1700)))!;
  assert.equal((await sharp(big).metadata()).height, 480);
});

test("the bar is never white: a white bottle's is the color printed on it, and an all-white one's is cream", async () => {
  const rgb = async (inside: string, code: string) => { store(code, (await trimmed(await png(inside)))!); const { color } = shapeOf(code)!; return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)); };
  const [r, g, b] = await rgb(bottle("#f4f2ee") + `<rect x="170" y="200" width="60" height="70" fill="#1f7a3c"/>`, "0000000000024");
  assert.ok(g > r + 50 && g > b + 30, `the label's green: ${[r, g, b]}`);
  const [r2, g2, b2] = await rgb(bottle("#f4f2ee"), "0000000000031");
  assert.ok(r2 > 200 && b2 < 180 && g2 > b2, `cream: ${[r2, g2, b2]}`);
  // a speck of color (a printed date) isn't its color
  const [r3, , b3] = await rgb(bottle("#f4f2ee") + `<rect x="190" y="200" width="12" height="12" fill="#2030d0"/>`, "0000000000048");
  assert.ok(r3 > 200 && b3 < 180, `still cream: ${[r3, b3]}`);
});

test("a cut that isn't of a whole thing isn't kept: a hand's bite, cropped by the photo, a haze, next to nothing, not a picture", async () => {
  const bitten = await sharp(await png(bottle("#c83220"))).composite([{ input: Buffer.from(`<svg width="400" height="400"><rect x="205" y="180" width="60" height="110" fill="#000"/></svg>`), blend: "dest-out" }]).png().toBuffer();
  assert.equal(await trimmed(bitten), null, "a side missing");
  assert.equal(await trimmed(await png(`<ellipse cx="200" cy="200" rx="230" ry="230" fill="#c83220"/>`)), null, "off the photo on every side");
  assert.equal(await trimmed(await png(`<rect x="100" y="60" width="200" height="280" fill="#c83220" fill-opacity=".5"/>`)), null, "see-through");
  assert.equal(await trimmed(await png(`<rect x="190" y="190" width="30" height="30" fill="#c83220"/>`)), null, "a speck");
  assert.equal(await trimmed(await png("")), null, "nothing");
  assert.equal(await trimmed(Buffer.from("not a picture")), null);
  // a box that fills its photo is whole
  assert.ok(await trimmed(await png(`<rect width="400" height="400" fill="#2244aa"/>`)));
});

// ---- two OSes, and the owner's own image service ----
let ownerBox: Box, copyBox: Box, ownerOs: ChildProcess, copy: ChildProcess, service: Server;
let away = false;
const asked: { path: string; bytes: number; words: string }[] = [];
async function as(base: string, method: string, path: string, body?: unknown, cookie = `bwos=${TOKEN}`) {
  const r = await fetch(base + path, { method, headers: { cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const buf = Buffer.from(await r.arrayBuffer());
  let data: any = null;
  try { data = JSON.parse(buf.toString("utf8")); } catch {}
  return { status: r.status, data, buf, type: r.headers.get("content-type") ?? "" };
}
const owner = (m: string, p: string, b?: unknown) => as(ownerBox.base, m, p, b);
const kira = (m: string, p: string, b?: unknown) => as(copyBox.base, m, p, b);
const doIt = async (who: typeof owner, a: unknown) => { const r = await who("POST", "/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const page = async (who = owner) => (await who("GET", "/os/api/family/kitchen")).data;
const sync = async () => { const r = await owner("POST", "/os/api/family/sync"); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data.results[0]; };
async function until(ok: (v: any) => boolean, who = owner) { let v: any; for (let i = 0; i < 100; i++) { v = await page(who); if (ok(v)) return v; await wait(50); } return v; }
const thing = (v: any, name: string) => v.house.find((h: any) => h.name === name);

before(async () => {
  const [good, bad] = await Promise.all([png(bottle("#c83220")), png(`<ellipse cx="200" cy="200" rx="230" ry="230" fill="#c83220"/>`)]);
  service = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (d) => parts.push(d)).on("end", () => {
      const got = Buffer.concat(parts);
      asked.push({ path: req.url ?? "", bytes: got.length, words: got.toString("latin1").slice(0, 300) + JSON.stringify(req.headers) });
      if (away) { res.writeHead(503); res.end(); return; }
      res.writeHead(200, { "content-type": "image/png" });
      res.end(got.includes(Buffer.from(photos[RICE])) ? bad : good);
    });
  });
  await new Promise<void>((r) => service.listen(0, "127.0.0.1", r));
  const photos: Record<string, Buffer> = {};
  for (const [code, color] of [[MILK, "#f4f1ea"], [RICE, "#d9c7a3"], [SAUCE, "#aa3322"]]) photos[code] = await sharp({ create: { width: 320, height: 320, channels: 3, background: color } }).webp({ quality: 74 }).toBuffer();
  [ownerBox, copyBox] = [await sandbox(), await sandbox()];
  const d = join(ownerBox.dir, "data", "kitchen-pics");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  for (const [code, b] of Object.entries(photos)) writeFileSync(join(d, `${code}.webp`), b, { mode: 0o600 });
  const state = join(ownerBox.dir, "gcal.json");
  writeFileSync(state, JSON.stringify({ calendars: { [FAM]: [] } }));
  configure(copyBox, (c) => { c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" }; c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Alix" }] }; c.family = { replica: true }; });
  configure(ownerBox, (c) => { c.hermes = { api: "http://127.0.0.1:9", profiles: [{ id: "default", name: "Mira" }] }; c.family = { calendar: FAM, kitchen: true, remotes: { kira: copyBox.base } }; });
  const at = `http://127.0.0.1:${(service.address() as { port: number }).port}`;
  [copy, ownerOs] = await Promise.all([
    start(copyBox, { BWOS_DIST: fakeDist(copyBox), BWOS_FAMILY_SYNC_KEY: SYNC_KEY, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000" }),
    start(ownerBox, { BWOS_USERS: `kira:family:${KIRA}`, BWOS_FAMILY_KEYS: `kira:${SYNC_KEY}`, BWOS_FAMILY_SYNC_MS: "3600000", BWOS_FAMILY_SYNC_SOON_MS: "3600000", BWOS_FAMILY_PYTHON: "python3", BWOS_FAMILY_HELPER: "test/fixtures/fake-gcal.py",
      BWOS_FAMILY_TOKEN: state, BWOS_KITCHEN_NOW: NOW, BWOS_KITCHEN_TICK_MS: "3600000", BWOS_KITCHEN_CUT_MS: "120", BWOS_IMAGETOOLS_URL: at }),
  ]);
});
after(async () => { if (ownerOs) await stop(ownerOs); if (copy) await stop(copy); service?.close(); });

test("the service away: nothing is cut out, the page is as it was, and it isn't asked over and over", async () => {
  away = true;
  await doIt(owner, { kind: "house.add", name: "Whole milk", code: MILK, place: "fridge", how: "level", level: "half" });
  for (let i = 0; i < 60 && !asked.length; i++) await wait(50);
  await wait(500);
  assert.equal(asked.length, 1, "asked once, then left alone for a while");
  const v = await page();
  assert.deepEqual([!!v.pics?.[MILK], v.cuts], [true, undefined]);
  away = false;
});

test("a thing in the house whose photo this OS has is cut out in the background, by its own service, with only the photo sent", async () => {
  asked.length = 0;
  await doIt(owner, { kind: "house.add", name: "Hot sauce", code: SAUCE, place: "fridge", how: "count", count: "1" });
  await doIt(owner, { kind: "house.add", name: "Long grain rice", code: RICE, place: "pantry", how: "count", count: "1" });
  const v = await until((x) => !!x.cuts?.[SAUCE]);
  assert.deepEqual([v.cuts[SAUCE].w, v.cuts[SAUCE].h], [120, 320]);
  await wait(400);
  assert.equal((await page()).cuts[RICE], undefined, "a bad cut isn't kept");
  assert.equal(asked.length, 2, "each photo once: one that can't be cut well isn't tried over and over");
  assert.ok(asked.every((a) => a.path === "/remove-bg" && !a.words.includes(SAUCE) && !a.words.includes(RICE) && !/sauce|rice|cookie/i.test(a.words)), "the photo alone: no barcode, no name, no sign-in");
  const got = await owner("GET", `/os/api/family/kitchen/cut/${SAUCE}`);
  assert.deepEqual([got.status, got.type], [200, "image/webp"]);
  assert.equal((await owner("GET", `/os/api/family/kitchen/cut/${RICE}`)).status, 404);
  assert.notEqual((await as(ownerBox.base, "GET", `/os/api/family/kitchen/cut/${SAUCE}`, undefined, "")).status, 200, "signed out");
});

test("the family copy gets the same cut-outs over the family sync, and never asks an image service itself", async () => {
  asked.length = 0;
  await sync();
  await sync();
  const mine = await page(), hers = await page(kira);
  assert.deepEqual(hers.cuts?.[SAUCE], mine.cuts[SAUCE]);
  const [a, b] = await Promise.all([owner("GET", `/os/api/family/kitchen/cut/${SAUCE}`), kira("GET", `/os/api/family/kitchen/cut/${SAUCE}`)]);
  assert.ok(b.status === 200 && a.buf.equals(b.buf));
  assert.equal(asked.length, 0);
});

test("a person who wants the plain picture gets it, on both, until they want its own back", async () => {
  let h = thing(await page(kira), "Hot sauce");
  const first = await doIt(kira, { kind: "house.change", id: h.id, rev: h.rev, look: "plain" });
  assert.deepEqual([first.view.cuts?.[SAUCE], first.view.plain], [undefined, [SAUCE]], "at once on her own page");
  await sync();
  const v = await page();
  assert.deepEqual([v.cuts?.[SAUCE], v.plain], [undefined, [SAUCE]]);
  assert.ok(v.pics[SAUCE], "the photo in the list stays");
  h = thing(v, "Hot sauce");
  const back = await doIt(owner, { kind: "house.change", id: h.id, rev: h.rev, look: "own" });
  assert.ok(back.view.cuts[SAUCE] && !back.view.plain.length);
});

test("a copy whose owner's OS is older says so in plain words, and nothing is lost", async () => {
  const file = join(copyBox.dir, "data", "kitchen-feed.json"), feed = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...feed, has: feed.has.filter((x: string) => x !== "fills") }), { mode: 0o600 });
  const milk = thing(await page(kira), "Whole milk"), sauce = thing(await page(kira), "Hot sauce");
  for (const a of [{ kind: "house.level", id: milk.id, rev: milk.rev, level: "full", most: true }, { kind: "house.change", id: milk.id, rev: milk.rev, days: 6 }, { kind: "house.change", id: sauce.id, rev: sauce.rev, look: "plain" }, { kind: "house.add", name: "Salsa", days: 5 }]) {
    const r = await kira("POST", "/os/api/family/kitchen/do", a);
    assert.equal(r.status, 409, JSON.stringify(a));
    assert.match(r.data.error, /OS needs its update/);
  }
  // the steps every OS knows still work
  await doIt(kira, { kind: "house.level", id: milk.id, rev: milk.rev, level: "quarter" });
  assert.equal(thing(await page(kira), "Whole milk").level, "quarter");
});
