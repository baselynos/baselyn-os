// Family → Kitchen round four, fix pass 1: the product pictures' own rules, with no server (server/kitchen-pics.ts, the
// picture half of server/kitchen-lookup.ts and the address check in server/public-ip.ts). Each test here failed on the
// code before its fix (the review's ids in the names): the home network written in IPv6's other spellings (A-H1), the
// name request going through the same fence as the picture (A-M2), links and leftovers in the folder (A-M3), what a
// copy keeps (A-M4, A-L11), a batch at a time read once (S-M5), a batch whose kitchen was taken back (A-M6), removals
// counted only when they worked (A-L10) and the square picture (N5). Every picture here is made on the spot.
import { test, before, after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

const dir = mkdtempSync(join(tmpdir(), "bwos-kitchen-r4f1-"));
const folder = join(dir, "kitchen-pics");
type Pics = typeof import("../server/kitchen-pics.ts");
type Lookup = typeof import("../server/kitchen-lookup.ts");
let pics: Pics, lookup: Lookup, blockedIp: (ip: string) => boolean;
let fake: Server, fakeHits = 0, fakePort = 0;
const MILK = "0012345678905", OATS = "4006381333931", RICE = "0036000291452", TEA = "96385074";
const code = (n: number) => String(n).padStart(12, "0");
before(async () => {
  fake = createServer((_q, res) => { fakeHits++; res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ status: 1, product: { product_name: "Made-up oats" } })); });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  fakePort = (fake.address() as { port: number }).port;
  // (a lookup pointed at this machine by name, and the fence that's on for the real hosts on for it too: A-M2)
  Object.assign(process.env, { BWOS_DATA: dir, NODE_ENV: "test", BWOS_KITCHEN_LOOKUP_URL: `http://localhost:${fakePort}`, BWOS_KITCHEN_FENCE_ALWAYS: "1", BWOS_KITCHEN_PICS_MAX: "200" });
  pics = await import("../server/kitchen-pics.ts");
  lookup = await import("../server/kitchen-lookup.ts");
  ({ blockedIp } = await import("../server/public-ip.ts"));
});
after(() => { fake?.close(); rmSync(dir, { recursive: true, force: true }); });

const plain = (w: number, h: number, colour = "#2e86c1") => sharp({ create: { width: w, height: h, channels: 3, background: colour } }).png().toBuffer();
/** A picture as the owner's OS keeps it. */
const kept = async (colour = "#2e86c1") => (await pics.remake(await plain(400, 300, colour)))!;
const vOf = (b: Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 12);
const noisy = async (seed: number) => {
  const raw = Buffer.alloc(320 * 320 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919 + seed * 104729) % 251;
  return sharp(raw, { raw: { width: 320, height: 320, channels: 3 } }).webp({ quality: 90 }).toBuffer();
};
/** fs.readFileSync and fs.unlinkSync watched (or made to fail) for one test, as the server's own imports see them. */
function spyFs(t: TestContext, fail?: (p: string) => boolean) {
  const read = fs.readFileSync, open = fs.openSync, unlink = fs.unlinkSync;
  const seen = { reads: 0 };
  // (a picture read either way: whole, or opened to read)
  t.mock.method(fs, "readFileSync", (...a: Parameters<typeof fs.readFileSync>) => { if (typeof a[0] === "string" && a[0].endsWith(".webp")) seen.reads++; return read(...a); });
  t.mock.method(fs, "openSync", (...a: Parameters<typeof fs.openSync>) => { if (typeof a[0] === "string" && a[0].endsWith(".webp")) seen.reads++; return open(...a); });
  t.mock.method(fs, "unlinkSync", (p: fs.PathLike) => { if (fail?.(String(p))) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); return unlink(p); });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return seen;
}

test("A-H1: the home network in IPv6's other spellings is still the home network (Kitchen's picture connection)", async () => {
  // 192.168.50.13 and 127.0.0.1 as an IPv4-mapped address in hex, in full, and through NAT64; link-local; documentation
  const inside = ["::ffff:c0a8:320d", "0:0:0:0:0:ffff:c0a8:320d", "::ffff:7f00:1", "64:ff9b::c0a8:320d", "64:ff9b::7f00:1", "[::ffff:c0a8:320d]", "::c0a8:320d", "fe80::1", "2001:db8::1", "fd7a:115c:a1e0::53", "::", "::1"];
  for (const ip of inside) assert.equal(blockedIp(ip), true, ip);
  // the stricter IPv4 ranges the picture check had stay: all of 192.0/16, benchmarking, multicast
  for (const ip of ["192.0.5.1", "198.18.0.1", "198.19.200.1", "224.0.0.1", "0.1.2.3", "100.64.0.1"]) assert.equal(blockedIp(ip), true, ip);
  for (const ip of ["8.8.8.8", "142.250.72.14", "2607:f8b0:4005:80a::200e"]) assert.equal(blockedIp(ip), false, ip);
  // where the connection is made: a name that answers with one of those is refused
  for (const ip of inside.filter((i) => !i.startsWith("["))) {
    const look = lookup.pictureLookup((_h, _o, cb) => cb(null, [{ address: ip, family: 6 }]), blockedIp);
    const err = await new Promise<any>((r) => look("images.openfoodfacts.org", {}, (e: unknown) => r(e)));
    assert.equal(err?.code, "EPRIVATE", ip);
  }
});

test("A-M2: the product-name request goes through the same connect-time fence as the picture", async () => {
  fakeHits = 0;
  lookup.resetForTests();
  assert.equal(await lookup.lookupName(OATS), null);
  assert.equal(fakeHits, 0, "a name that leads to this machine is never asked");
  lookup.resetForTests();
  const got = await lookup.fetchPicture(`http://localhost:${fakePort}/images/products/400/638/1333931/front_en.4.400.jpg`);
  assert.ok(!Buffer.isBuffer(got), "nor is the picture");
  assert.equal(fakeHits, 0);
  lookup.resetForTests();
});

test("N5: the kept picture is a 320 square, the product whole on a soft light square", async () => {
  for (const [w, h] of [[1200, 900], [90, 300], [40, 30]]) {
    const out = (await pics.remake(await plain(w, h, "#7d3c98")))!;
    const m = await sharp(out).metadata();
    assert.deepEqual([m.width, m.height, m.format], [320, 320, "webp"], `${w}×${h}`);
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    // (a corner is the square's own colour, about #f4f3ef; the middle is the product's)
    assert.ok(Math.abs(data[0] - 0xf4) < 8 && Math.abs(data[1] - 0xf3) < 8 && Math.abs(data[2] - 0xef) < 8, `corner ${w}×${h}: ${[...data.subarray(0, 3)]}`);
    const mid = (160 * 320 + 160) * 3;
    assert.ok(Math.abs(data[mid] - 0x7d) < 16 && Math.abs(data[mid + 2] - 0x98) < 16, `middle ${w}×${h}`);
  }
  // (a transparent product lies on the square, never on black)
  const clear = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const { data } = await sharp((await pics.remake(clear))!).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[(160 * 320 + 160) * 3] > 0xe0, "no black where it was clear");
});

test("N5: pictures kept before this are made square once, and get a new version", async () => {
  mkdirSync(folder, { recursive: true });
  const old = await sharp(await plain(320, 240, "#1abc9c")).webp({ quality: 74 }).toBuffer();
  writeFileSync(join(folder, `${TEA}.webp`), old);
  pics.resetForTests();
  assert.equal(pics.read(TEA)?.v, vOf(old));
  assert.equal(await pics.squareOld(), 1);
  const now = pics.read(TEA)!;
  assert.notEqual(now.v, vOf(old));
  const m = await sharp(now.bytes).metadata();
  assert.deepEqual([m.width, m.height], [320, 320]);
  assert.equal(await pics.squareOld(), 0, "once");
});

test("A-M3: a link in the folder is never a picture, and nothing writes through one", async () => {
  mkdirSync(folder, { recursive: true });
  const outside = join(dir, "outside.webp");
  writeFileSync(outside, await kept("#e67e22"));
  symlinkSync(outside, join(folder, `${OATS}.webp`));
  pics.resetForTests();
  assert.equal(pics.index().has(OATS), false, "a link isn't listed");
  assert.equal(pics.read(OATS), null, "nor read");
  // a leftover temp file from a write that stopped part-way goes at the start, and a write never follows a link left
  // where a temp file could be
  writeFileSync(join(folder, `${MILK}.webp.4242.tmp`), "half");
  pics.resetForTests();
  assert.equal(await pics.store(MILK, await plain(300, 300)), true);
  assert.ok(!readdirSync(folder).some((n) => n.endsWith(".tmp")), readdirSync(folder).join(","));
  assert.equal(fs.readFileSync(outside).length > 0 && vOf(fs.readFileSync(outside)) !== pics.read(MILK)!.v, true);
  rmSync(join(folder, `${OATS}.webp`));
});

test("A-M4: a copy keeps only a whole WebP as the owner's OS makes it: nothing after its end, and its pixels decode", async () => {
  const pic = await kept("#c0392b");
  assert.equal(await pics.made(pic), true);
  assert.equal(await pics.made(Buffer.concat([pic, Buffer.alloc(900, 0x41)])), false, "extra bytes after the picture");
  const fib = Buffer.from(pic); fib.writeUInt32LE(fib.readUInt32LE(4) - 2, 4);
  assert.equal(await pics.made(fib), false, "a size that doesn't match");
});

test("A-L11: an addition must match its barcode and its version in the list it came with", async () => {
  pics.clearAll();
  const pic = await kept("#16a085"), v = vOf(pic);
  const r = await pics.receive({ keep: [`${RICE}:${"c".repeat(12)}`], add: [{ code: RICE, v, data: pic.toString("base64") }] });
  assert.equal(r.added, 0, "the list says another version");
  assert.equal(pics.read(RICE), null);
  const ok = await pics.receive({ keep: [`${RICE}:${v}`], add: [{ code: RICE, v, data: pic.toString("base64") }] });
  assert.equal(ok.added, 1);
});

test("S-M5: one batch reads the pictures already kept at most once, and is checked against the sender's budget before anything is written", async (t) => {
  pics.clearAll();
  mkdirSync(folder, { recursive: true });
  const p = await kept("#842733"), v = vOf(p);
  for (let n = 1; n <= 120; n++) writeFileSync(join(folder, code(n) + ".webp"), p);
  pics.resetForTests();
  const seen = spyFs(t);
  const keep = Array.from({ length: 160 }, (_, n) => code(n + 1) + ":" + v);
  const add = Array.from({ length: 40 }, (_, n) => ({ code: code(n + 121), v, data: p.toString("base64") }));
  assert.equal((await pics.receive({ keep, add })).added, 40);
  assert.ok(seen.reads <= 200, `160 pictures in all, ${seen.reads} reads`);
  t.mock.restoreAll(); syncBuiltinESMExports();
  // over the 1.5 MB a pass may carry: refused whole, nothing written
  pics.clearAll();
  const big = await noisy(1), bv = vOf(big), n = Math.min(40, Math.ceil(1_600_000 / big.length));
  const many = Array.from({ length: n }, (_, i) => ({ code: code(500 + i), v: bv, data: big.toString("base64") }));
  await assert.rejects(pics.receive({ keep: many.map((a) => `${a.code}:${bv}`), add: many }), (e: any) => e.code === 400);
  assert.deepEqual(pics.list(), []);
});

test("S-M5: batches are taken one at a time: a later list that keeps nothing is never undone by an earlier batch still decoding", async () => {
  pics.clearAll();
  const p = await kept("#5d6d7e"), v = vOf(p);
  const first = pics.receive({ keep: [`${OATS}:${v}`], add: [{ code: OATS, v, data: p.toString("base64") }] });
  const second = pics.receive({ keep: [] });
  await Promise.all([first, second]);
  assert.deepEqual(pics.list(), [], "the newer list wins");
});

test("A-M6: a batch whose kitchen was taken back while it was checked writes nothing", async () => {
  pics.clearAll();
  const p = await kept("#7b241c"), v = vOf(p);
  let sharing = true;
  const r = pics.receive({ keep: [`${OATS}:${v}`], add: [{ code: OATS, v, data: p.toString("base64") }] }, () => sharing);
  sharing = false;
  await r.then(() => {}, () => {});
  assert.equal(pics.read(OATS), null);
});

test("A-L10: only removals that worked are counted; the oldest that can't go stays and the next goes instead", async (t) => {
  pics.clearAll();
  mkdirSync(folder, { recursive: true });
  const p = await kept("#34495e"), now = Date.now() / 1000;
  for (let n = 1; n <= 200; n++) { const f = join(folder, code(1000 + n) + ".webp"); writeFileSync(f, p); utimesSync(f, now - 10_000 + n, now - 10_000 + n); }
  pics.resetForTests();
  const stuck = code(1001);
  spyFs(t, (f) => f.endsWith(`${stuck}.webp`));
  assert.equal(await pics.store(MILK, await plain(200, 200)), true);
  const all = pics.index();
  assert.ok(all.size <= 200, `${all.size} kept with a limit of 200`);
  assert.equal(all.has(stuck), true, "it couldn't go");
  assert.equal(all.has(code(1002)), false, "so the next oldest went");
  assert.equal(all.has(MILK), true);
  // and keepOnly counts what really went
  const before = all.size, gone = pics.keepOnly(new Set([MILK]), Date.now() + 2 * 86_400_000);
  assert.equal(gone, before - 2, "all but the one kept and the one that can't go");
  assert.deepEqual([...pics.index().keys()].sort(), [MILK, stuck].sort());
});
