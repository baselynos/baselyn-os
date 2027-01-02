// The Market's words and pictures (server/catalog-shop.ts): read leniently, never able to add something to install or to
// stop the catalog, and a picture is only ever the one the catalog names.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MAX_PICTURE_BYTES, parseShop, picture, shopView } from "../server/catalog-shop.ts";
import { computeBundleSha256, parseCatalogDocument } from "../server/catalog.ts";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop } from "./helpers.ts";

const servers: ChildProcess[] = [], cleanups: (() => void)[] = [];
after(async () => { for (const s of servers) await stop(s); for (const f of cleanups) f(); });

const COMMIT = "50d3aa21b4f8c9e0123456789abcdef012345678";
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const webp = (body: string) => Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 "), Buffer.from(body.padEnd(20))]);
const HOME = webp("home"), PHONE = webp("phone");
const pic = (path: string, b: Buffer, more = {}) => ({ path, sha256: sha256(b), label: "Home", ...more });
const shop = (items: Record<string, unknown>, more = {}) => ({ commit: COMMIT, picks: ["skin:sea", "skin:sea", "skin:gone", "x", 4], items, ...more });
const all = () => true, folder = () => { const d = mkdtempSync(join(tmpdir(), "bwos-shop-")); cleanups.push(() => rmSync(d, { recursive: true, force: true })); return d; };

test("it keeps what it understands and drops the rest, without ever failing the catalog", () => {
  const s = parseShop(shop({
    "skin:sea": { line: "Green\nwater\u202e", about: "a".repeat(900), can: ["One", 4, "", "Two"], icon: "clock", script: "x", pictures: [pic("pictures/sea/home.webp", HOME), pic("pictures/sea/phone.webp", PHONE, { tall: true })] },
    "skin:gone": { line: "Not in the catalog" }, "addon:../x": { line: "no" }, __proto__: { line: "no" }, "setup:x": 4,
  }), (kind, id) => kind === "skin" && id === "sea");
  assert.deepEqual(Object.keys(s.items), ["skin:sea"]);
  assert.deepEqual(s.picks, ["skin:sea"]);
  const sea = s.items["skin:sea"];
  assert.deepEqual([sea.line, sea.about.length, sea.can, sea.icon, sea.pictures.length, sea.pictures[1].tall], ["Green water", 400, ["One", "Two"], "clock", 2, true]);
  for (const bad of [null, undefined, 4, "x", [], { items: [] }, { items: { "skin:sea": null }, picks: 4 }]) assert.deepEqual(parseShop(bad, all).items, {});
  // reading its own saved copy gives the same thing (the catalog kept on disk is read through here too)
  assert.deepEqual(parseShop(JSON.parse(JSON.stringify(s)), all), s);
});

test("a picture that isn't pinned, or points anywhere else, isn't there", () => {
  const paths = ["pictures/../catalog.webp", "/etc/x.webp", "pictures/sea/home.png", "https://bad.example/a.webp", "skins/sea/a.webp", "pictures/sea/a/b.webp"];
  for (const path of paths) assert.equal(parseShop(shop({ "skin:sea": { pictures: [pic(path, HOME)] } }), all).items["skin:sea"].pictures.length, 0, path);
  assert.equal(parseShop(shop({ "skin:sea": { pictures: [{ ...pic("pictures/sea/home.webp", HOME), sha256: "x" }] } }), all).items["skin:sea"].pictures.length, 0);
  assert.equal(parseShop({ ...shop({ "skin:sea": { pictures: [pic("pictures/sea/home.webp", HOME)] } }), commit: "main" }, all).items["skin:sea"].pictures.length, 0, "a branch isn't a pin");
});

test("cover sizes and wide art use the same local, pinned, bounded picture path as screens", async () => {
  const dir = folder(), key = "skin:sea", pin = pic("pictures/sea/cover.webp", HOME);
  const art = (p: typeof pin) => parseShop(shop({ [key]: { cover: { big: p, small: p }, wide: p, price: 50_000 } }), all);
  const s = art(pin), v = shopView(s).items[key];
  assert.equal(v.price, 50_000);
  assert.deepEqual(parseShop(JSON.parse(JSON.stringify(s)), all), s);
  assert.doesNotMatch(JSON.stringify(v), /pictures\/|sha256/);
  for (const [n, ref] of [["small", v.cover?.small], ["big", v.cover?.big], ["wide", v.wide]] as const) {
    assert.equal(ref?.src, `/os/api/catalog/picture/skin/sea/${n}?v=${pin.sha256.slice(0, 12)}`);
    await assert.rejects(picture(s, "skin", "sea", n, folder(), async () => PHONE), /isn't the one/);
    assert.deepEqual(await picture(s, "skin", "sea", n, dir, async (path, max, commit) => {
      assert.deepEqual([path, max, commit], [pin.path, MAX_PICTURE_BYTES, COMMIT]); return HOME;
    }), HOME);
    for (const bad of [{ ...pin, path: "pictures/../cover.webp" }, { ...pin, sha256: "bad" }]) {
      assert.equal(await picture(art(bad), "skin", "sea", n, dir, async () => assert.fail()), null);
    }
  }
  const huge = Buffer.concat([HOME, Buffer.alloc(MAX_PICTURE_BYTES)]);
  await assert.rejects(picture(art({ ...pin, sha256: sha256(huge) }), "skin", "sea", "wide", dir, async () => huge));
});

test("the day it went on the shelf comes along, and anything that isn't a day doesn't", () => {
  const on = (added: unknown) => shopView(parseShop(shop({ "skin:sea": { added } }), all)).items["skin:sea"].added;
  assert.equal(on("2026-12-31"), "2026-12-31");
  for (const bad of [undefined, 20261231, "yesterday", "2026-12-31<b>", "2026-1-1"]) assert.equal(on(bad), "");
});

test("a missing price is free, a malformed one removes the listing and its pick", () => {
  const key = "skin:sea", files = [pic("skin.json", HOME)];
  const doc = { version: 1, skins: [{ id: "sea", name: "Sea", path: "skins/sea", commit: COMMIT, files, sha256: computeBundleSha256(files) }] };
  assert.equal(parseCatalogDocument(doc).skins.length, 1);
  const old = parseCatalogDocument({ ...doc, shop: shop({ [key]: { line: "Green water" } }) });
  assert.equal(old.shop.items[key].price, 0);
  assert.equal(old.shop.items[key].cover, undefined);
  for (const price of [-1, 50_001, 2.5, null, "500", false, [], {}, NaN]) {
    const parsed = parseCatalogDocument({ ...doc, shop: shop({ [key]: { price } }) });
    assert.deepEqual([parsed.skins, parsed.shop.picks, parsed.shop.items], [[], [], {}]);
  }
});

test("the page's copy carries no pin, and its link out goes to the maker's own site or nowhere", () => {
  const raw = shop({ "skin:sea": { line: "x", pictures: [pic("pictures/sea/home.webp", HOME)] } });
  const v = shopView(parseShop({ ...raw, send: "https://baselynos.app/market/#/send" }, all));
  assert.equal(v.send, "https://baselynos.app/market/#/send");
  assert.equal(v.items["skin:sea"].pictures[0].src, `/os/api/catalog/picture/skin/sea/0?v=${sha256(HOME).slice(0, 12)}`);
  assert.ok(!JSON.stringify(v).includes(sha256(HOME)) && !JSON.stringify(v).includes(COMMIT));
  for (const send of ["http://baselynos.app/", "https://baselynos.app.bad.example/", "javascript:alert(1)", "https://a@baselynos.app/", "https://baselynos.app:8443/", 4]) assert.equal(parseShop({ ...raw, send }, all).send, "", String(send));
});

test("a picture is fetched once, checked, and kept", async () => {
  const s = parseShop(shop({ "skin:sea": { pictures: [pic("pictures/sea/home.webp", HOME), pic("pictures/sea/phone.webp", PHONE)] } }), all), dir = join(folder(), "kept");
  const asked: string[] = [];
  const get = async (path: string, max: number, commit: string) => { asked.push(path); assert.deepEqual([max, commit], [MAX_PICTURE_BYTES, COMMIT]); return HOME; };
  const both = await Promise.all([picture(s, "skin", "sea", "0", dir, get), picture(s, "skin", "sea", "0", dir, get)]);
  assert.ok(both.every((b) => b?.equals(HOME)));
  assert.deepEqual(asked, ["pictures/sea/home.webp"], "two people looking at once is one download");
  assert.ok((await picture(s, "skin", "sea", "0", dir, get))?.equals(HOME)); assert.equal(asked.length, 1);
  await assert.rejects(picture(s, "skin", "sea", "1", dir, get), /isn't the one/);
  assert.deepEqual(readdirSync(dir), [`${sha256(HOME)}.webp`], "a wrong one is never kept");
  writeFileSync(join(dir, `${sha256(HOME)}.webp`), "spoiled");
  assert.ok((await picture(s, "skin", "sea", "0", dir, get))?.equals(HOME)); assert.equal(asked.length, 3, "a spoiled copy is asked for again");
  for (const [k, i, n] of [["skin", "sea", "2"], ["skin", "sea", "-1"], ["skin", "sea", "00"], ["skin", "nope", "0"], ["__proto__", "x", "0"]]) assert.equal(await picture(s, k, i, n, dir, get), null);
});

test("on a real OS: words and pictures come with the catalog, for the owner only", async () => {
  const css = Buffer.from(":root{--bg-0:#001122}"), json = Buffer.from(JSON.stringify({ name: "Sea", defaultTheme: "dark" }));
  const files = [{ path: "skin.css", sha256: sha256(css) }, { path: "skin.json", sha256: sha256(json) }];
  const doc = {
    version: 1, skins: [{ id: "sea", name: "Sea", description: "d", author: "June P.", version: "1.0.0", path: "skins/sea", commit: COMMIT, sha256: computeBundleSha256(files), files, swatches: [], tags: [] }], addons: [], templates: [],
    shop: shop({ "skin:sea": { price: 525, line: "Green water.", pictures: [pic("pictures/sea/home.webp", HOME), pic("pictures/sea/phone.webp", PHONE)] } }),
  };
  assert.equal(parseCatalogDocument({ ...doc, shop: "broken" }).skins.length, 1, "a broken shop doesn't take the catalog down");
  let asked = 0;
  const web = createServer((q, r) => { const p = new URL(q.url!, "http://x").pathname; if (p === "/catalog.json") r.end(JSON.stringify(doc)); else if (p === "/pictures/sea/home.webp") { asked += 1; r.end(HOME); } else if (p === "/pictures/sea/phone.webp") r.end("not it"); else r.writeHead(404).end(); });
  await new Promise<void>((ok) => web.listen(0, "127.0.0.1", ok)); cleanups.push(() => web.close());
  const box = await sandbox();
  configure(box, (c: any) => { c.updates = { managed: false }; });
  servers.push(await start(box, { BWOS_CATALOG_URL: `http://127.0.0.1:${(web.address() as { port: number }).port}`, BWOS_CATALOG_ALLOW_TEST_SOURCE: "1" }));
  const r = await client(box).get("/os/api/catalog");
  assert.equal(r.data.shop.items["skin:sea"].line, "Green water.");
  assert.equal(r.data.shop.items["skin:sea"].price, 525);
  const { id, commit, sha256: hash } = doc.skins[0];
  const blocked = await client(box).post("/os/api/catalog/skins/install", { id, commit, sha256: hash });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /Selling isn't open yet/);
  const src = r.data.shop.items["skin:sea"].pictures[0].src, owner = { cookie: `bwos=${TOKEN}` };
  const got = await fetch(box.base + src, { headers: owner });
  assert.deepEqual([got.status, got.headers.get("content-type"), got.headers.get("x-content-type-options")], [200, "image/webp", "nosniff"]);
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(HOME));
  await fetch(box.base + src, { headers: owner }); assert.equal(asked, 1);
  assert.ok(existsSync(join(box.dir, "data", "catalog-pictures", `${sha256(HOME)}.webp`)));
  const wrong = await fetch(`${box.base}/os/api/catalog/picture/skin/sea/1`, { headers: owner });
  assert.equal(wrong.status, 500); assert.doesNotMatch((await wrong.json()).error, /sha|commit|webp|\bError\b/i);
  assert.equal((await fetch(`${box.base}/os/api/catalog/picture/skin/sea/7`, { headers: owner })).status, 404);
  for (const headers of [{}, { authorization: `Bearer ${AGENT_KEY}` }] as Record<string, string>[]) assert.ok([401, 403].includes((await fetch(box.base + src, { headers })).status), "nobody else");
});
