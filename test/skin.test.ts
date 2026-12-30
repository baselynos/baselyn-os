// Skins (server/skin.ts, docs/SKINS.md): a folder outside the repo with skin.json + skin.css + art. It's validated
// strictly, served read-only under /os/skin/ (only real files inside the folder, only the types a skin needs), written
// into the shell after the app's stylesheet, and worn by the login page, the manifest and push notifications. A skin
// that's missing or wrong is never half applied: the log says why and the OS keeps its built-in look.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { request } from "node:http";
import { TOKEN, client, configure, fakeDist, logOf, sandbox, start, stop, type Box } from "./helpers.ts";
import { browser, decrypt, fakePush } from "./push-fake.ts";

const REPO = resolve(import.meta.dirname, "..");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>`;
const JSON_OK = {
  name: "Test Soft", themeColor: { dark: "#1d1a22", light: "#f4efea" }, defaultTheme: "light", logo: "logo.svg", logoDark: "logo-dark.svg", mascot: "mascot.svg",
  loader: "mascot", favicon: "favicon.svg", icons: { "192": "icon-192.png", "512": "icon-512.png", maskable: "icon-maskable.png", badge: "badge-96.png" },
  fonts: [{ family: "Soft Sans", file: "fonts/soft.woff2", weight: "400 800", style: "normal" }], radius: { sm: "10px", md: 16, lg: "20px", pill: "999px" },
  portraits: { alix: "mascot.svg" },
  someFutureKey: { ignored: true },
};
function makeSkin(dir: string, json: unknown = JSON_OK) {
  mkdirSync(join(dir, "fonts"), { recursive: true });
  writeFileSync(join(dir, "skin.json"), typeof json === "string" ? json : JSON.stringify(json));
  writeFileSync(join(dir, "skin.css"), ":root { --signal: #7561e6; --radius-md: 18px; }\n");
  for (const f of ["logo.svg", "logo-dark.svg", "mascot.svg", "favicon.svg"]) writeFileSync(join(dir, f), SVG);
  for (const f of ["icon-192.png", "icon-512.png", "icon-maskable.png", "badge-96.png"]) writeFileSync(join(dir, f), PNG);
  writeFileSync(join(dir, "fonts", "soft.woff2"), Buffer.from("wOF2fake"));
  return dir;
}

const REPO_ROOT = resolve(import.meta.dirname, "..");
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, skinDir = "", push: Awaited<ReturnType<typeof fakePush>>;
const servers: ChildProcess[] = [];
const cookie = { cookie: `bwos=${TOKEN}` };
const page = async (b: Box, path = "/") => (await fetch(b.base + path, { headers: cookie })).text();

before(async () => {
  push = await fakePush();
  box = await sandbox();
  skinDir = makeSkin(join(box.dir, "my skin"));
  // things a skin folder must never give away
  writeFileSync(join(box.dir, "secret.css"), "body { --token: leaked; }");
  writeFileSync(join(box.dir, "secret.svg"), SVG);
  mkdirSync(join(box.dir, "outside"));
  writeFileSync(join(box.dir, "outside", "art.svg"), SVG);
  symlinkSync(join(box.dir, "secret.css"), join(skinDir, "escape.css"));
  symlinkSync(join(box.dir, "outside"), join(skinDir, "out"));
  symlinkSync(join(skinDir, "logo.svg"), join(skinDir, "alias.svg"));
  symlinkSync(join(skinDir, "skin.json"), join(skinDir, "sneaky.css")); // a .css name pointing at a file of another type
  writeFileSync(join(skinDir, "notes.txt"), "not served");
  writeFileSync(join(skinDir, ".hidden.css"), "x{}");
  configure(box, (c) => { c.skin = skinDir; c.instance = { product: "Kira OS", owner: "Kira" }; });
  srv = await start(box, { BWOS_DIST: fakeDist(box), BWOS_PUSH_ANY: "1" });
  servers.push(srv);
  api = client(box);
});
after(async () => { for (const s of servers) await stop(s); await push?.close(); });

test("skin.json is validated strictly: wrong values are errors, unknown keys are ignored, every file stays inside the folder", async () => {
  Object.assign(process.env, { BWOS_CONFIG: join(box.dir, "config.json"), BWOS_DATA: join(box.dir, "data-inproc") });
  const S = await import("../server/skin.ts");
  const ok = S.parseSkin(skinDir, JSON_OK);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual([ok.skin!.name, ok.skin!.defaultTheme, ok.skin!.loader, ok.skin!.radius.md, ok.skin!.fonts[0].weight, ok.skin!.css], ["Test Soft", "light", "mascot", "16px", "400 800", true]);
  assert.deepEqual(S.parseSkin(skinDir, { name: "Bare" }).errors, [], "only a name is required");
  assert.equal(S.parseSkin(skinDir, { name: "Bare" }).skin!.loader, "logo", "no mascot: the loader is the logo (or the built-in mark)");

  const bad = (json: unknown, re: RegExp) => { const r = S.parseSkin(skinDir, json); assert.equal(r.skin, null, JSON.stringify(json)); assert.match(r.errors.join("; "), re); };
  bad([], /must be an object/);
  bad({}, /name/);
  bad({ name: "x", themeColor: { dark: "red" } }, /themeColor\.dark/);
  bad({ name: "x", themeColor: { light: "#12345" } }, /themeColor\.light/);
  bad({ name: "x", defaultTheme: "sepia" }, /defaultTheme/);
  bad({ name: "x", loader: "spinner" }, /loader/);
  bad({ name: "x", loader: "mascot" }, /needs a mascot/);
  bad({ name: "x", logo: "../secret.svg" }, /logo: .*inside the skin folder/);
  bad({ name: "x", logo: join(box.dir, "secret.svg") }, /logo/);
  bad({ name: "x", logo: "out/art.svg" }, /logo/);
  bad({ name: "x", logo: "missing.svg" }, /logo/);
  bad({ name: "x", logo: "skin.css" }, /logo: .*svg\/png/);
  bad({ name: "x", mascot: 7 }, /mascot/);
  bad({ name: "x", icons: { "192": "logo.svg" } }, /icons\.192: .*png/);
  bad({ name: "x", icons: [] }, /icons/);
  bad({ name: "x", fonts: [{ family: "Soft", file: "logo.svg" }] }, /fonts\[0\]\.file/);
  bad({ name: "x", fonts: [{ family: `x"; } body { display: none`, file: "fonts/soft.woff2" }] }, /fonts\[0\]\.family/);
  bad({ name: "x", fonts: [{ family: "Soft", file: "fonts/soft.woff2", weight: "heavy" }] }, /weight/);
  bad({ name: "x", fonts: [{ family: "Soft", file: "fonts/soft.woff2", style: "oblique 10deg" }] }, /style/);
  bad({ name: "x", radius: { md: "16px; } body { display: none" } }, /radius\.md/);
  bad({ name: "x", radius: { sm: "calc(1px)" } }, /radius\.sm/);
  bad({ name: "x", portraits: { "Alix!": "mascot.svg" } }, /portraits: .*isn't an agent id/);
  bad({ name: "x", portraits: { alix: "../secret.svg" } }, /portraits\.alix/);

  assert.ok(S.resolveIn(skinDir, "logo.svg"));
  assert.ok(S.resolveIn(skinDir, "fonts/soft.woff2"));
  assert.ok(S.resolveIn(skinDir, "alias.svg"), "a link to another file in the folder is fine");
  for (const rel of ["../secret.css", "/etc/hosts", "escape.css", "out/art.svg", "sneaky.css", "notes.txt", ".hidden.css", "skin.json", "fonts/../../secret.css", "fonts//soft.woff2", "", "logo.svg\0.css", "fonts\\soft.woff2", "nope.svg", "fonts"])
    assert.equal(S.resolveIn(skinDir, rel), null, JSON.stringify(rel));

  // the example skin in the repo stays a valid one
  const ex = join(REPO, "skins", "example-soft");
  const parsed = S.parseSkin(ex, JSON.parse(readFileSync(join(ex, "skin.json"), "utf8")));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.skin!.css, true);
});

test("skin files are public and read-only under /os/skin/: only what's really inside the folder, only the allowed types", async () => {
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${box.base}/os/skin/${path}`, { headers, redirect: "manual" });
  const css = await get("skin.css"); // no cookie: the login page needs it
  assert.equal(css.status, 200);
  assert.equal(css.headers.get("content-type"), "text/css; charset=utf-8");
  assert.equal(css.headers.get("x-content-type-options"), "nosniff");
  assert.equal(css.headers.get("cache-control"), "no-cache", "without a version it's asked for every time");
  assert.match(await css.text(), /--radius-md: 18px/);
  const v = (await api.get("/os/api/config")).data.skin.v as string;
  assert.equal((await get(`skin.css?v=${v}`)).headers.get("cache-control"), "public, max-age=31536000, immutable", "with the current version it's kept for good");
  assert.equal((await get("skin.css?v=stale")).headers.get("cache-control"), "no-cache");

  const svg = await get("logo.svg");
  assert.equal(svg.headers.get("content-type"), "image/svg+xml; charset=utf-8");
  assert.match(svg.headers.get("content-security-policy")!, /default-src 'none'/, "an SVG opened by itself can't run script here");
  assert.equal((await get("icon-192.png")).headers.get("content-type"), "image/png");
  assert.equal((await get("fonts/soft.woff2")).headers.get("content-type"), "font/woff2");
  assert.equal((await get("alias.svg")).status, 200);

  for (const p of ["skin.json", "notes.txt", ".hidden.css", "escape.css", "out/art.svg", "sneaky.css", "%2e%2e%2fsecret.css", "..%2fsecret.css", "fonts%2F..%2F..%2Fsecret.css", "fonts%2F%2e%2e%2F%2e%2e%2Fsecret.css", "%2Fetc%2Fhosts", "nope.svg", "fonts", "%00.css", "logo.svg%00.css"]) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    assert.ok(!(await r.text()).includes("leaked"), p);
  }
  // a name this server doesn't answer to (DNS rebinding) gets nothing; fetch won't send a made-up Host, node:http will
  const foreign = await new Promise<number>((done, fail) => request({ host: "127.0.0.1", port: box.port, path: "/os/skin/skin.css", headers: { host: "evil.example" } }, (r) => { r.resume(); done(r.statusCode ?? 0); }).on("error", fail).end());
  assert.equal(foreign, 403, "an unknown host is refused before the sign-in page, never the file");
  for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await fetch(`${box.base}/os/skin/skin.css`, { method, headers: { ...cookie, origin: box.base } })).status, 405, `${method}: a skin is read-only`);
});

test("the shell wears it: skin.css after the app's stylesheet, fonts and radius before it, the payload, the icons, the theme", async () => {
  const html = await page(box);
  const v = (await api.get("/os/api/config")).data.skin.v as string;
  const app = html.indexOf(`href="/assets/index-test.css"`), vars = html.indexOf(`<style id="bwos-skin-vars">`), link = html.indexOf(`<link rel="stylesheet" id="bwos-skin" href="/os/skin/skin.css?v=${v}">`), end = html.indexOf("</head>");
  assert.ok(app > 0 && vars > app && link > vars && end > link, "app stylesheet, then the skin's fonts and radius, then skin.css, all in <head>");
  assert.match(html, /@font-face\{font-family:"Soft Sans";src:url\("\/os\/skin\/fonts\/soft\.woff2\?v=\w+"\) format\("woff2"\);font-weight:400 800;font-style:normal;font-display:swap\}/);
  assert.match(html, /:root\{--radius-sm:10px;--radius-md:16px;--radius-lg:20px;--radius-pill:999px\}/);
  assert.match(html, /<title>Kira OS<\/title>/);
  assert.match(html, /name="theme-color" content="#f4efea"/, "the light-first skin's bar colour");
  assert.match(html, new RegExp(`<link rel="icon" href="/os/skin/favicon\\.svg\\?v=${v}" />`));
  assert.match(html, new RegExp(`rel="apple-touch-icon" href="/os/skin/icon-192\\.png\\?v=${v}"`));
  assert.match(html, /document\.documentElement\.dataset\.theme=t/, "the theme is set before the first paint");
  const p = JSON.parse(html.match(/window\.__BWOS_INSTANCE__=(\{.*?\});/s)![1]);
  assert.deepEqual(p.skin, {
    name: "Test Soft", v, defaultTheme: "light", themeColor: { dark: "#1d1a22", light: "#f4efea" },
    logo: `/os/skin/logo.svg?v=${v}`, logoDark: `/os/skin/logo-dark.svg?v=${v}`, mascot: `/os/skin/mascot.svg?v=${v}`, loader: "mascot",
    portraits: { alix: `/os/skin/mascot.svg?v=${v}` },
  });
  assert.ok(!html.includes(skinDir), "the folder's path on disk never reaches the page");

  const man = await (await fetch(`${box.base}/manifest.webmanifest`)).json();
  assert.deepEqual([man.name, man.theme_color, man.background_color], ["Kira OS", "#f4efea", "#f4efea"]);
  assert.deepEqual(man.icons, [
    { src: `/os/skin/icon-192.png?v=${v}`, sizes: "192x192", type: "image/png" }, { src: `/os/skin/icon-512.png?v=${v}`, sizes: "512x512", type: "image/png" },
    { src: `/os/skin/icon-maskable.png?v=${v}`, sizes: "512x512", type: "image/png", purpose: "maskable" },
  ]);
  assert.equal(man.share_target.action, "/os/jot/share-target");
  assert.equal(man.shortcuts[0].icons[0].src, `/os/skin/icon-192.png?v=${v}`);

  const login = await (await fetch(`${box.base}/os/login`)).text();
  assert.match(login, /<title>Kira OS<\/title>/);
  assert.match(login, new RegExp(`<img src="/os/skin/logo\\.svg\\?v=${v}"`));
  assert.match(login, new RegExp(`href="/os/skin/skin\\.css\\?v=${v}"`));
  assert.match(login, /<h1>Kira OS<\/h1>/);
  assert.match(login, /dataset\.theme="light"/);
  assert.match(login, /border-radius:var\(--radius-sm,0\)/);
  assert.ok(!/bruce/i.test(login));

  // editing the skin changes its version without a restart, so browsers fetch the new file
  const later = new Date(Date.now() + 5000);
  utimesSync(join(skinDir, "skin.css"), later, later);
  const v2 = (await api.get("/os/api/config")).data.skin.v as string;
  assert.notEqual(v2, v);
  assert.match(await page(box), new RegExp(`/os/skin/skin\\.css\\?v=${v2}`));
});

test("another person's OS never shows the Bruce Works icon: /icons/… and /favicon.ico answer with the skin's pictures, before login too", async () => {
  const svg = readFileSync(join(skinDir, "favicon.svg")), png = readFileSync(join(skinDir, "icon-192.png"));
  for (const [path, want, type] of [
    ["/icons/favicon.svg", svg, "image/svg+xml"], ["/favicon.ico", png, "image/png"], ["/icons/icon-192.png", png, "image/png"],
    ["/icons/apple-touch-icon.png", png, "image/png"], ["/icons/favicon-64.png", png, "image/png"], ["/icons/maskable-512.png", png, "image/png"],
    ["/apple-touch-icon.png", png, "image/png"], ["/apple-touch-icon-precomposed.png", png, "image/png"],
  ] as const) {
    const r = await fetch(box.base + path); // no cookie: a browser asks for icons before anyone logs in
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get("content-type")?.split(";")[0], type, path);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(want), `${path} is the skin's picture`);
  }
  const v = (await api.get("/os/api/config")).data.skin.v as string;
  assert.match(await page(box), new RegExp(`<link rel="icon" type="image/png" sizes="192x192" href="/os/skin/icon-192\\.png\\?v=${v}" />`), "a PNG icon too, for browsers that don't take SVG");
  assert.match(await (await fetch(`${box.base}/os/login`)).text(), /<link rel=icon type=image\/png sizes=192x192 href="\/os\/skin\/icon-192\.png/);
});

test("push notifications carry the skin's icon and badge, and the OS's own name", async () => {
  const phone = browser(push.base, "phone");
  const d = await api.post("/os/api/notify/devices", { name: "Kira's phone", platform: "Android", subscription: phone.sub });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal((await api.post(`/os/api/notify/devices/${d.data.id}/test`)).data.ok, true);
  const [g] = await push.take(1);
  const p = decrypt(g.body, phone.ecdh, phone.auth);
  assert.equal(p.title, "Test from Kira OS");
  assert.match(p.icon, /^\/os\/skin\/icon-192\.png\?v=\w+$/);
  assert.match(p.badge, /^\/os\/skin\/badge-96\.png\?v=\w+$/);
  assert.equal(p.app, "Kira OS");
});

test("a skin folder that isn't there: the built-in look, and a clear line in the log", async () => {
  const b = await sandbox();
  const missing = join(b.dir, "no-such-skin");
  configure(b, (c) => { c.skin = missing; });
  const s = await start(b, { BWOS_DIST: fakeDist(b) });
  servers.push(s);
  assert.match(logOf(s), /bwos: skin not loaded \(no such folder\) — using the built-in look\. Folder: .*no-such-skin/);
  assert.equal((await client(b).get("/os/api/config")).data.skin, null);
  const html = await page(b);
  assert.ok(!html.includes("/os/skin/") && !html.includes("bwos-skin"), "no skin link in the shell");
  assert.match(html, /name="theme-color" content="#101215"/);
  assert.equal((await fetch(`${b.base}/os/skin/skin.css`)).status, 404);
  assert.match(await (await fetch(`${b.base}/os/login`)).text(), /<h1>Baselyn OS<\/h1>/);
  assert.ok(Buffer.from(await (await fetch(`${b.base}/icons/favicon.svg`)).arrayBuffer()).equals(readFileSync(join(REPO_ROOT, "public", "icons", "favicon.svg"))), "no skin: the built-in icon");
});

test("a skin that's wrong is never half applied: every reason is logged, and the OS keeps its built-in look", async () => {
  const b = await sandbox();
  const dir = makeSkin(join(b.dir, "broken"), { ...JSON_OK, defaultTheme: "sepia", logo: "../config.json", radius: { md: "huge" } });
  configure(b, (c) => { c.skin = dir; });
  const s = await start(b, { BWOS_DIST: fakeDist(b) });
  servers.push(s);
  const log = logOf(s);
  assert.match(log, /bwos: skin not loaded \(/);
  for (const why of [/defaultTheme: must be/, /logo: "\.\.\/config\.json" must be a svg\/png/, /radius\.md: a CSS length/]) assert.match(log, why);
  assert.equal((await client(b).get("/os/api/config")).data.skin, null);
  assert.ok(!(await page(b)).includes("/os/skin/"));
  assert.equal((await fetch(`${b.base}/os/skin/skin.css`)).status, 404, "nothing from a rejected skin is served");

  // not JSON at all, no skin.json, a file instead of a folder: the same
  for (const [name, make, why] of [
    ["notjson", (d: string) => makeSkin(d, "{ name: nope"), /skin\.json isn't valid JSON/],
    ["empty", (d: string) => mkdirSync(d), /it has no skin\.json/],
    ["afile", (d: string) => writeFileSync(d, "x"), /that path isn't a folder/],
  ] as [string, (d: string) => unknown, RegExp][]) {
    const b2 = await sandbox();
    const d2 = join(b2.dir, name);
    make(d2);
    configure(b2, (c) => { c.skin = d2; });
    const s2 = await start(b2);
    servers.push(s2);
    assert.match(logOf(s2), why, name);
    assert.equal((await client(b2).get("/os/api/config")).data.skin, null, name);
  }
});
