// Family → Kitchen round four, the product pictures' own rules, with no server (server/kitchen-pics.ts and the picture
// half of server/kitchen-lookup.ts): what counts as a picture (by its own bytes, never what it says it is), the fresh
// metadata-free copy that's kept, the only addresses a picture is fetched from, the home network fenced off where the
// connection is made, what a family copy takes from the owner's OS, a barcode's picture going with its memory, and a
// request's barcode never being a path. Every picture here is made on the spot; nothing is a real product's.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

const dir = mkdtempSync(join(tmpdir(), "bwos-kitchen-pics-"));
process.env.BWOS_DATA = dir;
type Pics = typeof import("../server/kitchen-pics.ts");
type Lookup = typeof import("../server/kitchen-lookup.ts");
let pics: Pics, lookup: Lookup, blockedIp: (ip: string) => boolean;
const MILK = "0012345678905", OATS = "4006381333931", RICE = "0036000291452";
before(async () => {
  pics = await import("../server/kitchen-pics.ts");
  lookup = await import("../server/kitchen-lookup.ts");
  ({ blockedIp } = await import("../server/public-ip.ts"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

/** A made-up product photo: a plain colour, with a camera's details and a place in it. */
const photo = (w = 1200, h = 900, as: "jpeg" | "png" | "webp" = "jpeg") => {
  const s = sharp({ create: { width: w, height: h, channels: 3, background: "#c0392b" } }).withExif({ IFD0: { Make: "MadeUpCam", Model: "Test 1", Copyright: "Made up" } });
  return (as === "jpeg" ? s.jpeg() : as === "png" ? s.png() : s.webp()).toBuffer();
};

test("a picture is what its own first bytes say: JPEG, PNG or WebP; a page saying it's a JPEG isn't one", async () => {
  assert.equal(pics.kindOf(await photo(40, 30, "jpeg")), "jpeg");
  assert.equal(pics.kindOf(await photo(40, 30, "png")), "png");
  assert.equal(pics.kindOf(await photo(40, 30, "webp")), "webp");
  assert.equal(pics.kindOf(Buffer.from("<html><body>not a picture</body></html>")), null);
  assert.equal(pics.kindOf(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null, "a drawing that can carry script is never taken");
  assert.equal(await pics.remake(Buffer.from("GIF89a....")), null, "a GIF isn't one of the three");
});

test("what's kept is a fresh small WebP made here, with no camera, place or profile data left in it", async () => {
  const raw = await photo();
  assert.ok((await sharp(raw).metadata()).exif, "(the made-up photo does carry a camera's details)");
  const pic = (await pics.remake(raw))!;
  assert.ok(pic);
  const m = await sharp(pic).metadata();
  assert.deepEqual([m.format, m.width, m.height, !!m.exif, !!m.xmp, !!m.icc], ["webp", 320, 320, false, false, false], "(a 320 square since fix pass 1: N5)");
  assert.ok(pic.length <= pics.PIC_BYTES);
  assert.equal(await pics.made(pic), true);
  assert.equal(await pics.made(raw), false, "the bytes that came are never what's kept");
  assert.equal(await pics.made(await photo(40, 30, "webp")), false, "a WebP with a camera's details in it isn't one this OS made");
  assert.equal(await pics.made(await sharp({ create: { width: 600, height: 400, channels: 3, background: "#222" } }).webp().toBuffer()), false, "nor one bigger than it makes");
  assert.equal(await pics.remake(Buffer.alloc(2_000_001, 0xff)), null, "over 2 MB is never decoded");
  assert.equal(await pics.remake(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from("broken")])), null, "a broken one is no picture");
});

test("pictures are fetched only from Open Food Facts' own picture hosts, over https, a product picture's path and nothing else", () => {
  const ok = "https://images.openfoodfacts.org/images/products/001/234/567/8905/front_en.12.400.jpg";
  assert.equal(lookup.pictureUrl(ok), ok);
  assert.equal(lookup.pictureUrl("https://static.openfoodfacts.org/images/products/400/638/133/3931/front_de.3.200.webp") !== null, true);
  for (const bad of [
    "http://images.openfoodfacts.org/images/products/001/234/567/8905/front_en.12.400.jpg", // not https
    "https://images.openfoodfacts.org:8443/images/products/001/234/567/8905/front_en.12.400.jpg", // a port
    "https://user:pw@images.openfoodfacts.org/images/products/001/234/567/8905/front_en.12.400.jpg", // a sign-in
    "https://images.openfoodfacts.org/images/products/001/234/567/8905/front_en.12.400.jpg?x=1", // a query
    "https://images.openfoodfacts.org/images/products/001/234/567/8905/front_en.12.400.jpg#x", // a fragment
    "https://images.openfoodfacts.org.example.com/images/products/1/front.jpg", // someone else's host
    "https://example.com/images/products/1/front.jpg",
    "https://192.168.50.13/images/products/1/front.jpg",
    "https://images.openfoodfacts.org/images/products/../../etc/passwd.jpg",
    "https://images.openfoodfacts.org/images/products/001/front.svg",
    "https://images.openfoodfacts.org/api/v2/product/0012345678905.json",
    "https://images.openfoodfacts.org/images/products/" + "1/".repeat(150) + "front.jpg", // too long
    "file:///etc/passwd", "javascript:alert(1)", 42, null,
  ]) assert.equal(lookup.pictureUrl(bad), null, String(bad));
});

test("the picture's connection is refused when the host's name leads to this machine or the home network, checked as it connects", async () => {
  const via = (answer: { address: string; family: number }[]) => new Promise<string>((done) => {
    const look = lookup.pictureLookup((_h, _o, cb) => cb(null, answer), blockedIp);
    look("images.openfoodfacts.org", {}, (err: NodeJS.ErrnoException | null, address?: string) => done(err ? `refused ${err.code}` : `ok ${address}`));
  });
  assert.equal(await via([{ address: "151.101.1.1", family: 4 }]), "ok 151.101.1.1");
  for (const home of ["127.0.0.1", "192.168.50.13", "10.0.0.5", "100.101.102.103", "169.254.169.254", "::1", "fd7a:115c:a1e0::1", "::ffff:192.168.1.1"])
    assert.equal(await via([{ address: home, family: home.includes(":") ? 6 : 4 }]), "refused EPRIVATE", home);
  assert.equal(await via([{ address: "151.101.1.1", family: 4 }, { address: "192.168.1.2", family: 4 }]), "refused EPRIVATE", "any one of its addresses at home is enough");
  assert.equal(await via([]), "refused EPRIVATE", "no address is no connection");
});

test("kept by barcode; a request's barcode is only ever looked up in the folder's own list, never made into a path", async () => {
  assert.equal(await pics.store(MILK, await photo()), true);
  assert.equal(await pics.store("../../escape", await photo()), false);
  assert.equal(await pics.store(OATS, Buffer.from("<html>")), false, "not a picture: nothing kept");
  const folder = join(dir, "kitchen-pics");
  assert.equal((statSync(folder).mode & 0o777).toString(8), "700");
  assert.equal((statSync(join(folder, `${MILK}.webp`)).mode & 0o777).toString(8), "600");
  // (files that aren't a barcode's picture, whoever put them there, are never served)
  writeFileSync(join(folder, "notes.webp"), "x"); writeFileSync(join(folder, `${OATS}.webp.123.tmp`), "x");
  pics.resetForTests();
  assert.deepEqual([...pics.index().keys()], [MILK]);
  for (const ask of ["../kitchen.json", `${MILK}/../../kitchen.json`, "notes", `${OATS}.webp.123.tmp`, ""]) assert.equal(pics.read(ask), null, ask);
  assert.ok(pics.read(MILK));
  const v = { house: [{ code: MILK }, { code: RICE }], unnamed: [] } as never;
  assert.deepEqual(Object.keys(pics.withPics(v).pics ?? {}), [MILK], "the page says which barcodes have one, by version");
  assert.equal(pics.withPics({ house: [{ code: RICE }], unnamed: [] } as never).pics, undefined, "none: nothing is added, so nothing is drawn");
});

test("a barcode the house lets go of loses its picture (after a day's grace for one just looked up); the others stay", async () => {
  assert.equal(await pics.store(OATS, await photo(500, 500)), true);
  const day = 86_400_000;
  assert.equal(pics.keepOnly(new Set([MILK])), 0, "a picture fetched minutes ago waits out the day");
  assert.equal(pics.keepOnly(new Set([MILK]), Date.now() + day + 1000), 1);
  assert.deepEqual([...pics.index().keys()], [MILK]);
  pics.markTried(RICE);
  assert.equal(pics.triedLately(RICE), true);
  pics.keepOnly(new Set([MILK]), Date.now() + day + 1000);
  assert.equal(pics.triedLately(RICE), false, "what was tried for a barcode no longer remembered goes too");
});

test("a family copy takes only what the owner's OS makes, byte for byte, and lets go of what the owner's OS no longer has", async () => {
  const mine = pics.read(MILK)!;
  const keep = pics.list();
  // (as the copy: start from nothing)
  pics.clearAll();
  assert.deepEqual(pics.list(), []);
  const good = { code: MILK, v: mine.v, data: mine.bytes.toString("base64") };
  for (const bad of [null, "x", {}, { keep: "all" }, { keep: ["nope"] }, { keep: Array(pics.MAX_PICS + 1).fill(`${MILK}:${mine.v}`) }, { keep, add: Array(41).fill(good) }])
    await assert.rejects(pics.receive(bad), (e: any) => e.code === 400, JSON.stringify(bad)?.slice(0, 60));
  const raw = (await photo(60, 60, "webp")).toString("base64");
  const r = await pics.receive({ keep: [...keep, `${OATS}:${"a".repeat(12)}`, `${RICE}:${"b".repeat(12)}`], add: [
    good,
    { code: OATS, v: "a".repeat(12), data: raw }, // a WebP with a camera's details: not what the owner's OS makes
    { code: RICE, v: "b".repeat(12), data: mine.bytes.toString("base64") }, // the right picture under the wrong version
    { code: "../x", v: mine.v, data: good.data },
  ] });
  assert.deepEqual([r.added, r.removed], [1, 0]);
  assert.deepEqual(pics.list(), keep, "the same picture, known by the same version on both OSes");
  assert.equal(r.have, pics.signature(keep));
  const gone = await pics.receive({ keep: [] });
  assert.deepEqual([gone.added, gone.removed, pics.list().length], [0, 1, 0]);
  assert.ok(!readdirSync(join(dir, "kitchen-pics")).some((n) => n.endsWith(".webp") && /^\d/.test(n)));
});
