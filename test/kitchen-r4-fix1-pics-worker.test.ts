// Family → Kitchen round four, fix pass 1: the picture worker on the owner's OS (server/kitchen.ts with the lookup and the
// pictures loaded in this process; every call out is a stand-in fetch, nothing reaches the network). Each failed on the
// code before its fix: the switch turned off while a picture was being made, or off and on while a name was being asked
// (S-M3, A-L8); a picture that didn't come waiting a month, a known barcode never asking for its missing picture, and a
// page instead of a picture not starting the quiet spell (S-M4, A-L13); pictures with their own hourly count and their
// own quiet, so they never cost a name (L1). From Sol's review repros (review-r4-worker.test.ts).
import { after, test, mock } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
configure(box, (c) => { c.family = { kitchen: true }; });
useSandbox(box);
process.env.BWOS_KITCHEN_LOOKUP_URL = "http://127.0.0.1:9";
const kitchen = await import("../server/kitchen.ts");
const pics = await import("../server/kitchen-pics.ts");
const lookup = await import("../server/kitchen-lookup.ts");
const owner = kitchen.OWNER_WHO;
const photo = await sharp({ create: { width: 24, height: 24, channels: 3, background: "#123456" } }).jpeg().toBuffer();
const fresh = (body: Buffer | string) => new Response(typeof body === "string" ? body : new Uint8Array(body));
const imgOf = (code: string) => `http://127.0.0.1:9/images/products/${code.slice(0, 3)}/${code.slice(3, 6)}/${code.slice(6)}/front.400.jpg`;
const product = (code: string, img = true) => Response.json({ status: 1, product: { product_name: `Made-up product ${code.slice(-4)}`, ...(img ? { image_front_url: imgOf(code) } : {}) } });
const codeIn = (url: string) => /product\/(\d+)\.json/.exec(url)?.[1] ?? "";
const settings = (on: boolean) => kitchen.act({ kind: "settings", settings: { lookup: on } }, owner);
const defer = () => { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; };
const isPic = (url: string) => String(url).includes("/images/products/");
after(() => mock.restoreAll());

test("S-M3/A-L8: turning the lookup off while a picture is being made keeps nothing", async (t) => {
  const code = "0012345678905";
  const entered = defer(), release = defer();
  const encode = sharp.prototype.toBuffer;
  t.mock.method(sharp.prototype, "toBuffer", async function (this: any, ...args: any[]) {
    entered.resolve();
    await release.promise;
    return encode.apply(this, args);
  });
  t.mock.method(globalThis, "fetch", async (url: string) => isPic(url) ? fresh(photo) : product(code));
  await settings(true);
  const scan = kitchen.scan({ code, park: true }, owner);
  await entered.promise;
  await settings(false);
  release.resolve();
  await scan;
  await kitchen.lookupsDone();
  assert.equal(pics.read(code), null, "kept after the switch went off");
});

test("S-M3: a name asked before an off and on starts no fresh call for a product or a picture", async (t) => {
  lookup.resetForTests();
  const code = "4006381333931";
  const entered = defer(), release = defer();
  const hits: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    hits.push(String(url));
    if (hits.length === 1) { entered.resolve(); await release.promise; }
    return isPic(url) ? fresh(photo) : product(code);
  });
  await settings(true);
  const scan = kitchen.scan({ code, park: true }, owner);
  await entered.promise;
  await settings(false);
  await settings(true);
  release.resolve();
  const done = await scan;
  await kitchen.lookupsDone();
  assert.ok(done.wait, "the old name was let go");
  assert.deepEqual(hits.length, 1, JSON.stringify(hits));
});

test("S-M4/A-L13: a picture that didn't come is asked again after about an hour, not a month; one that isn't there waits the month", async (t) => {
  lookup.resetForTests();
  await settings(false);
  const flaky = "0036000291452", none = "5012345678900";
  // the house remembers both from before the lookup was on
  for (const c of [flaky, none]) await kitchen.act({ kind: "house.add", name: `Made-up ${c.slice(-4)}`, code: c, place: "pantry", how: "count", count: "1" } as any, owner);
  let pictureCalls = 0, productCalls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (!isPic(url)) { productCalls++; return product(codeIn(String(url)), codeIn(String(url)) !== none); }
    return ++pictureCalls === 1 ? new Response("", { status: 503 }) : fresh(photo);
  });
  await settings(true);
  kitchen.fillIn(); await kitchen.lookupsDone();
  assert.equal(pictureCalls, 1);
  assert.equal(pics.read(flaky), null);
  const at = Date.now();
  t.mock.method(Date, "now", () => at + 30 * 60_000);
  kitchen.fillIn(); await kitchen.lookupsDone();
  assert.equal(pics.read(flaky), null, "not inside the hour");
  t.mock.method(Date, "now", () => at + 61 * 60_000);
  const before = productCalls;
  kitchen.fillIn(); await kitchen.lookupsDone();
  assert.ok(pics.read(flaky), "asked again after the hour");
  assert.equal(productCalls, before, "and the one with no picture listed wasn't asked about again");
});

test("S-M4: scanning a barcode the house knows asks for its missing picture once the short wait is over", async (t) => {
  lookup.resetForTests();
  await settings(false); await settings(true);
  const code = "0041196910759";
  // the house knows it from before the lookup was on (no picture then)
  await settings(false);
  await kitchen.act({ kind: "house.add", name: "Made-up soup", code, place: "pantry", how: "count", count: "1" } as any, owner);
  await settings(true);
  await kitchen.lookupsDone();
  for (const c of pics.index().keys()) if (c === code) assert.fail("there already");
  let pictureCalls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => { if (isPic(url)) { pictureCalls++; return fresh(photo); } return product(code); });
  const r = await kitchen.scan({ code }, owner);
  await kitchen.lookupsDone();
  assert.equal(pictureCalls, 1, "its picture was asked for");
  assert.ok(pics.read(code));
  assert.ok(r.view.pics?.[code] || pics.read(code));
});

test("S-M4/A-L13: a page where a picture should be quiets pictures for a while; L1: names go on", async (t) => {
  lookup.resetForTests();
  await settings(false); await settings(true);
  const first = "0070662404010", second = "0070662404027";
  let pictureCalls = 0, productCalls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (isPic(url)) { pictureCalls++; return fresh("<html><body>a page, not a picture</body></html>"); }
    productCalls++; return product(codeIn(String(url)));
  });
  await kitchen.scan({ code: first, park: true }, owner);
  await kitchen.lookupsDone();
  const r = await kitchen.scan({ code: second, park: true }, owner);
  await kitchen.lookupsDone();
  assert.equal(pictureCalls, 1, "no second picture call inside the quiet");
  assert.equal(productCalls, 2, "the second name was still asked");
  assert.ok(r.wait || r.found || r.view, "the scan answered");
});

test("L1: a picture that fails never quiets the names", async (t) => {
  lookup.resetForTests();
  await settings(false); await settings(true);
  const a = "0049000006582", b = "0049000006599";
  let productCalls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (isPic(url)) return new Response("", { status: 503 });
    productCalls++; return product(codeIn(String(url)));
  });
  await kitchen.scan({ code: a, park: true }, owner);
  await kitchen.lookupsDone();
  await kitchen.scan({ code: b, park: true }, owner);
  assert.equal(productCalls, 2, "the second barcode's name was asked");
});

test("L1: pictures have their own hourly count; names keep exactly their 30 with 10 the owner's", async (t) => {
  lookup.resetForTests();
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string) => { calls++; return isPic(url) ? fresh(photo) : product(codeIn(String(url))); });
  const img = imgOf("123456789012");
  for (let n = 0; n < 20; n++) assert.ok(await lookup.fetchPicture(img, "family"), `family picture ${n}`);
  assert.equal(await lookup.fetchPicture(img, "family"), null, "the family's 20 pictures");
  for (let n = 0; n < 10; n++) assert.ok(await lookup.fetchPicture(img, "owner"), `owner picture ${n}`);
  assert.equal(await lookup.fetchPicture(img, "owner"), null, "30 pictures an hour");
  // names: untouched by any of that
  for (let n = 0; n < 20; n++) assert.ok(await lookup.lookupName(String(223456789000 + n), "family"), `family name ${n}`);
  assert.equal(await lookup.lookupName("323456789012", "family"), null, "the family's 20 names");
  for (let n = 0; n < 10; n++) assert.ok(await lookup.lookupName(String(423456789000 + n), "owner"), `owner name ${n}`);
  assert.equal(await lookup.lookupName("523456789012", "owner"), null, "30 names an hour");
  assert.equal(calls, 60);
});
