// Site previews in a real browser (server/project-sites.ts, src/views/project-sites.tsx): one throwaway OS opened at
// http://localhost:<port>, its sites on http://<name>.sites.localhost:<port> (this machine's own names: no certificate,
// nothing leaves it). Two made-up sites modelled on real builds: one that expects to sit at the root of its own address
// (root-relative files, a module, a strict 'self' policy, storage, a part of an audio file, its own router; it also
// tries to register a service worker, which a preview refuses) and one whose own headers refuse to be shown inside another page. The site reports what it could do with a
// message to the page around it; the test also asks it to reach the OS, which must fail.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CODE_TALK = /ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|\/home\/|[0-9a-f]{20}|Error:|HTTP \d{3}|__bwos|sites\.localhost/;

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess, os = "";
const P = "/os/api/projects/harbor";

/** What the made-up site does when it loads, and what it tells the page around it. `OS` is filled in with the OS's address. */
const APP = `
const report = { bwosSite: true, title: document.title, origin: location.origin, framed: window !== window.top };
const tell = () => { try { window.parent.postMessage(report, "*"); } catch {} window.__report = report; };
(async () => {
  try { localStorage.setItem("harbor.visits", String(Number(localStorage.getItem("harbor.visits") || 0) + 1)); report.storage = localStorage.getItem("harbor.visits"); } catch (e) { report.storage = "refused"; }
  report.cookie = document.cookie;
  try { const r = await fetch("/data/menu.json"); report.data = (await r.json()).dish; } catch (e) { report.data = "failed"; }
  try { const r = await fetch("/media/tune.mp3", { headers: { range: "bytes=10-19" } }); report.range = r.status + " " + r.headers.get("content-range") + " " + (await r.arrayBuffer()).byteLength; } catch (e) { report.range = "failed"; }
  try { history.pushState({}, "", "/menu/specials"); report.route = location.pathname; history.replaceState({}, "", "/"); } catch (e) { report.route = "refused"; }
  try { const reg = await navigator.serviceWorker.register("/sw.js"); report.worker = reg.scope; } catch (e) { report.worker = "refused: " + e.name; }
  try { report.parentTitle = window.parent.document.title; } catch (e) { report.parentTitle = "blocked"; }
  // reaching for the OS: with the owner's sign-in in the same browser, and as plain as a picture tag
  try { const r = await fetch("OS/os/api/me", { credentials: "include" }); report.osRead = "read " + r.status; } catch (e) { report.osRead = "blocked"; }
  try { const r = await fetch("OS/os/api/me", { credentials: "include", mode: "no-cors" }); report.osBlind = r.type + " " + r.status; } catch (e) { report.osBlind = "blocked"; }
  try { const r = await fetch("OS/os/api/projects/harbor/sites/run", { method: "PUT", credentials: "include", headers: { "content-type": "text/plain" }, body: JSON.stringify({ folder: "nourish", hours: 2000 }) }); report.osWrite = "sent " + r.status; } catch (e) { report.osWrite = "blocked"; }
  report.done = true;
  tell();
})();
`;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-sites-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  os = `http://localhost:${box.port}`;
  const harbor = join(box.dir, "Projects", "Harbor"), web = join(harbor, "Web"), one = join(web, "nourish"), two = join(web, "ledger-app");
  for (const dir of [join(one, "assets"), join(one, "data"), join(one, "media"), join(two, "assets"), join(harbor, "Shared")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(harbor, "project.json"), JSON.stringify({ name: "Harbor", notes: "Two sites for the bakery." }));
  writeFileSync(join(one, "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' ${os}; img-src 'self' data:"><title>Nourish</title>
<link rel="manifest" href="/site.webmanifest"><link rel="stylesheet" href="/assets/site.css"></head>
<body><header><strong>Nourish</strong><nav><a href="/menu/">Menu</a></nav></header><main><h1>Fresh bread, every morning</h1><p id="size"></p><p>Order by 8 PM for pickup the next day.</p></main>
<script type="module" src="/assets/app.mjs"></script></body></html>`);
  writeFileSync(join(one, "assets", "site.css"), "body{margin:0;font:16px/1.5 system-ui,sans-serif;background:#f3fbf4;color:#12331b}header{display:flex;justify-content:space-between;padding:16px 20px;background:#1f7a3a;color:#fff}header a{color:#fff}main{padding:28px 20px}h1{font-size:clamp(1.6rem,6vw,3rem);margin:0 0 12px}");
  writeFileSync(join(one, "assets", "app.mjs"), `document.getElementById("size").textContent = innerWidth + " wide";\n${APP.replaceAll("OS/", `${os}/`)}`);
  writeFileSync(join(one, "data", "menu.json"), JSON.stringify({ dish: "sourdough" }));
  writeFileSync(join(one, "media", "tune.mp3"), Buffer.alloc(400, 7));
  writeFileSync(join(one, "site.webmanifest"), JSON.stringify({ name: "Nourish", start_url: "/" }));
  writeFileSync(join(one, "sw.js"), "self.addEventListener('fetch', () => {});");
  writeFileSync(join(one, "_headers"), "/*\n  Referrer-Policy: no-referrer\n");
  writeFileSync(join(two, "index.html"), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ledger</title></head>
<body><h1>Ledger</h1><p id="size"></p><script src="/assets/guard.js"></script></body></html>`);
  writeFileSync(join(two, "assets", "guard.js"), `if (window.top !== window.self) document.documentElement.innerHTML = ""; else document.getElementById("size").textContent = innerWidth + " by " + innerHeight;`);
  writeFileSync(join(two, "_headers"), "/*\n  Content-Security-Policy: default-src 'self'; frame-ancestors 'none'\n  X-Frame-Options: DENY\n");
  configure(box, (c) => { c.projects = { roots: [{ path: join(box.dir, "Projects"), kind: "client" }], siteAddresses: { [`localhost:${box.port}`]: `*.sites.localhost:${box.port}` } }; });
  srv = await start(box, { BWOS_DIST: dist });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.front(); // (with two tabs open, only the one in front draws)
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};
const listen = (page: Page) => page.init(`window.__got = []; addEventListener("message", (e) => { if (e.data && e.data.bwosSite) window.__got.push(e.data); });`);
const report = (page: Page, what: string) => page.waitFor<any>(`window.__got.find((m) => m.done)`, what, 30_000);
const button = (words: string, inside = "document") => `[...${inside}.querySelectorAll("button, a.btn")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
const noSideways = async (page: Page, where: string) =>
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);
/** What a site that ran as itself reports; and that it got nothing from the OS or the page around it. */
function ranAsItself(got: any, where: string) {
  assert.equal(got.title, "Nourish", where);
  assert.match(got.origin, /^http:\/\/[a-f0-9]{20}\.sites\.localhost:\d+$/, where);
  assert.equal(got.data, "sourdough", `${where}: a root-relative file`);
  assert.equal(got.range, "206 bytes 10-19/400 10", `${where}: a part of an audio file`);
  assert.equal(got.route, "/menu/specials", `${where}: its own router`);
  assert.match(String(got.storage), /^\d+$/, `${where}: its own storage`);
  // (a preview registers no service worker: one could keep serving the site from the browser's own copy after Stop)
  assert.match(String(got.worker), /^refused/, `${where}: no service worker in a preview`);
  assert.equal(got.cookie, "", `${where}: the pass is not the page's to read`);
  if (got.framed) assert.equal(got.parentTitle, "blocked", `${where}: nothing of the page around it`);
  assert.equal(got.osRead, "blocked", `${where}: nothing read from the OS`);
  assert.doesNotMatch(String(got.osBlind), /200/, `${where}: nothing fetched blind from the OS`);
  assert.doesNotMatch(String(got.osWrite), /sent 200/, `${where}: nothing written to the OS`);
}

async function openWebTab(page: Page) {
  await page.cookie({ name: "bwos", value: TOKEN, url: os });
  await listen(page);
  await page.goto(`${os}/?view=projects`);
  await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Harbor")`, "the project card", 20_000);
  await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
  await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Harbor")`, "Harbor");
  await page.waitFor(`[...document.querySelectorAll(".ptabs button")].find((b) => b.textContent.trim().startsWith("Web"))`, "the Web tab", 20_000);
  await page.click(`[...document.querySelectorAll(".ptabs button")].find((b) => b.textContent.trim().startsWith("Web"))`, "Web");
  await page.waitFor(`document.querySelectorAll(".ps-row").length === 2`, "the two sites", 20_000);
}
/** A site's row has Preview and a ⋯ menu; pick one of the menu's rows. */
const pick = async (page: Page, name: string, words: string) => {
  await page.click(`${row(name)}.querySelector('[aria-haspopup="menu"]')`, `${name}'s ⋯ menu`);
  const item = `[...document.querySelectorAll('.ctx-menu [role="menuitem"]')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(words)}))`;
  await page.waitFor(item, words);
  await page.click(item, words);
};
const row = (name: string) => `[...document.querySelectorAll(".ps-row")].find((r) => r.querySelector(".ps-name").textContent === ${JSON.stringify(name)})`;

test("desktop: the Web tab lists the sites; Preview runs one at a phone's, a tablet's and a desktop's size", { skip: SKIP, timeout: 180_000 }, async () => {
  const page = await chrome!.newPage({ width: 1440, height: 900 });
  try {
    await openWebTab(page);
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll(".ps-row .ps-name")].map((n) => n.textContent)`), ["Ledger app", "Nourish"]);
    assert.doesNotMatch(await page.eval<string>(`document.querySelector(".ps-block").innerText`), CODE_TALK);
    await shot(page, "desktop-web-tab");
    await noSideways(page, "the Web tab");

    await page.click(button("Preview", row("Nourish")), "Preview");
    await page.waitFor(`document.querySelector(".ps-preview iframe")`, "the preview's frame");
    ranAsItself(await report(page, "the site's report from inside the frame"), "framed");
    // the owner is still signed in, and nothing the site sent changed anything
    assert.equal((await client(box).get(`${P}/sites`)).data.sites.find((s: any) => s.folder === "nourish").state, "off");
    // desktop first (1440 × 900, shrunk to fit the room), then a tablet, then a phone: the site sees each width
    const frame = async () => page.eval<{ w: number; h: number; shown: number; scale: string }>(`(() => { const f = document.querySelector(".ps-preview iframe"), r = f.getBoundingClientRect(); return { w: f.offsetWidth, h: f.offsetHeight, shown: Math.round(r.width), scale: f.style.transform }; })()`);
    let f = await frame();
    assert.deepEqual([f.w, f.h], [1440, 900]);
    assert.ok(f.shown <= 1440 - 20, `the desktop screen is shrunk to fit: ${f.shown}`);
    await shot(page, "desktop-preview-desktop");
    for (const [label, w, h] of [["Tablet", 820, 1180], ["Phone", 390, 844]] as const) {
      await page.eval(`window.__got.length = 0`);
      await page.click(`[...document.querySelectorAll(".ps-devices button")].find((b) => b.title.startsWith(${JSON.stringify(label)}))`, label);
      await page.waitFor(`document.querySelector(".ps-preview iframe").offsetWidth === ${w}`, `${label}'s width`);
      f = await frame();
      assert.deepEqual([f.w, f.h], [w, h], label);
      const box2 = await page.eval<{ right: number; bottom: number; top: number }>(`(() => { const r = document.querySelector(".ps-device").getBoundingClientRect(); return { right: r.right, bottom: r.bottom, top: r.top }; })()`);
      assert.ok(box2.right <= 1440 && box2.bottom <= 900 && box2.top >= 0, `${label}: the whole screen is in view`);
      await shot(page, `desktop-preview-${label.toLowerCase()}`);
    }
    // turned on its side, loaded again, and nothing slides
    await page.click(`document.querySelector('.ps-preview [aria-label="Turn the screen"]')`, "Turn");
    await page.waitFor(`document.querySelector(".ps-preview iframe").offsetWidth === 844`, "the phone on its side");
    await page.eval(`window.__got.length = 0`);
    await page.click(`document.querySelector('.ps-preview [aria-label="Load the site again"]')`, "Load again");
    const again = await report(page, "the site after loading again");
    assert.ok(Number(again.storage) >= 2, "its storage is kept between loads");
    await noSideways(page, "the preview");
    assert.doesNotMatch(await page.eval<string>(`document.querySelector(".ps-preview").innerText`), CODE_TALK);
    // Open Full Tab: the same site as the top page, at its own address
    const href = await page.eval<string>(`${button("Open full tab", 'document.querySelector(".ps-preview")')}.href`);
    const tab = await chrome!.newPage({ width: 1280, height: 800 });
    try {
      await tab.cookie({ name: "bwos", value: TOKEN, url: os });
      await tab.goto(href);
      const got = await tab.waitFor<any>(`window.__report && window.__report.done && window.__report`, "the site in a tab of its own", 30_000);
      ranAsItself(got, "full tab");
      assert.equal(got.framed, false);
      assert.match(await tab.eval<string>(`location.href`), /^http:\/\/[a-f0-9]{20}\.sites\.localhost:\d+\/$/);
    } finally { await tab.close(); }
    // Esc closes it
    await page.press("Escape");
    await page.waitFor(`!document.querySelector(".ps-preview")`, "the preview closed");
  } finally { await page.close(); }
});

test("desktop: a site that refuses frames is never framed: a sized window or a full tab", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await chrome!.newPage({ width: 1440, height: 900 });
  try {
    await openWebTab(page);
    await page.click(button("Preview", row("Ledger app")), "Preview");
    await page.waitFor(`document.querySelector(".ps-preview .ps-solo")`, "the window-of-its-own card");
    assert.equal(await page.eval<number>(`document.querySelectorAll(".ps-preview iframe").length`), 0);
    assert.equal(await page.eval<number>(`document.querySelectorAll(".ps-preview .ps-devices").length`), 0);
    const words = await page.eval<string>(`document.querySelector(".ps-preview .ps-solo").innerText`);
    for (const want of [/its own window/i, /Phone size window/, /Tablet size window/, /Open full tab/]) assert.match(words, want);
    assert.doesNotMatch(words, CODE_TALK);
    await shot(page, "desktop-preview-guarded");
    // in a tab of its own it runs, with its guard as it wrote it
    const href = await page.eval<string>(`${button("Open full tab", 'document.querySelector(".ps-solo")')}.href`);
    const tab = await chrome!.newPage({ width: 390, height: 844 });
    try {
      await tab.cookie({ name: "bwos", value: TOKEN, url: os });
      await tab.goto(href);
      await tab.waitFor(`document.getElementById("size") && document.getElementById("size").textContent === "390 by 844"`, "the guarded site running at a phone's size", 20_000);
    } finally { await tab.close(); }
  } finally { await page.close(); }
});

test("a test run: the owner opens it, the share page shows it with the screen sizes, Stop ends it", { skip: SKIP, timeout: 180_000 }, async () => {
  const owner = client(box);
  const share = (await owner.put(`${P}/share`, { enabled: true, showFiles: true, showTasks: true })).data;
  const page = await chrome!.newPage({ width: 1440, height: 900 });
  const guest = await chrome!.newPage({ width: 1280, height: 900 });
  try {
    await openWebTab(page);
    // Share for Testing, for a day, from the row's menu
    await pick(page, "Nourish", "Share for testing");
    await page.waitFor(`[...document.querySelectorAll(".ctx-menu button, .ctx-menu [role=menuitem]")].find((b) => b.textContent.includes("Open for 1 day"))`, "the time choices");
    await shot(page, "desktop-run-menu");
    await page.click(`[...document.querySelectorAll(".ctx-menu button, .ctx-menu [role=menuitem]")].find((b) => b.textContent.includes("Open for 1 day"))`, "Open for 1 day");
    await page.waitFor(`${row("Nourish")}.querySelector(".ps-run.live")`, "the row saying it's shared");
    assert.match(await page.eval<string>(`${row("Nourish")}.innerText`), /Shared for testing until /);
    await shot(page, "desktop-web-tab-live");

    // the share page, for someone signed in to nothing (another browser tab with no OS cookie on this path's page)
    await listen(guest);
    await guest.goto(`${os}/share/p/${share.token}`);
    await guest.waitFor(`document.querySelector("#sites")`, "Sites to Test on the share page");
    assert.match(await guest.eval<string>(`document.querySelector("#sites").innerText`), /Sites to Test[\s\S]*nourish[\s\S]*Open until/i);
    assert.doesNotMatch(await guest.eval<string>(`document.querySelector("#sites").innerText`), /ledger/i);
    await shot(guest, "share-page-sites");
    await guest.click(`document.querySelector("#sites a.btn")`, "Open Preview");
    await guest.waitFor(`document.querySelector(".site-stage iframe")`, "the share page's preview frame");
    ranAsItself(await report(guest, "the shared site's report"), "shared, framed");
    // the preview page's one script is the link's own static review script (Share Portal Phase 2), nothing inline
    assert.deepEqual(await guest.eval<string[]>(`[...document.scripts].map((s) => s.src.replace(location.origin, "") + (s.textContent ? " inline" : ""))`),
      [`/share/p/${share.token}/preview.js`], "the share page runs no script but its own static one");
    // the screen sizes are plain radio buttons
    const width = () => guest.eval<number>(`document.querySelector(".site-stage iframe").offsetWidth`);
    assert.ok(await width() > 900, "desktop: the room there is");
    await shot(guest, "share-preview-desktop");
    await guest.click(`document.querySelector('label[for="dev-phone"]')`, "Phone");
    await guest.waitFor(`document.querySelector(".site-stage iframe").offsetWidth === 390`, "a phone's width");
    await shot(guest, "share-preview-phone");
    await guest.click(`document.querySelector('label[for="dev-tablet"]')`, "Tablet");
    await guest.waitFor(`document.querySelector(".site-stage iframe").offsetWidth === 820`, "a tablet's width");
    await noSideways(guest, "the share preview");
    assert.doesNotMatch(await guest.eval<string>(`document.querySelector("main").innerText`), CODE_TALK);
    // on a phone the page offers the site in a tab of its own
    await guest.resize({ width: 390, height: 844 }, { mobile: true });
    await guest.waitFor(`getComputedStyle(document.querySelector(".site-stage")).display === "none" && document.querySelector(".site-narrow").offsetParent`, "the phone layout");
    await noSideways(guest, "the share preview on a phone");
    await shot(guest, "share-preview-on-a-phone");

    // Stop: the share page's preview says it has ended, and the share page stops listing the site (the site's own
    // address closing to a browser that was in is test/project-sites.test.ts: this browser also holds the owner's pass)
    const view = await guest.eval<string>(`location.pathname`);
    await pick(page, "Nourish", "Stop test run");
    // the OS's own question first (src/components/Dialog.tsx): stopping takes the site away from the share link
    await page.waitFor(`document.querySelector(".dlg-confirm")?.textContent.includes("can’t open the site any more")`, "asked first");
    await page.click(`[...document.querySelectorAll(".dlg-confirm button")].find((b) => b.textContent.trim() === "Stop test run")`, "Stop test run (the question)");
    await page.waitFor(`!${row("Nourish")}.querySelector(".ps-run.live")`, "the row no longer shared");
    await guest.resize({ width: 1280, height: 900 });
    await guest.goto(`${os}${view}`);
    assert.match(await guest.eval<string>(`document.body.innerText`), /This preview has ended/i);
    assert.equal(await guest.eval<number>(`document.querySelectorAll("iframe").length`), 0);
    await shot(guest, "share-preview-ended");
    await guest.goto(`${os}/share/p/${share.token}`);
    await guest.waitFor(`document.querySelector("main")`, "the share page again");
    assert.equal(await guest.eval<boolean>(`!!document.querySelector("#sites")`), false);
  } finally { await page.close(); await guest.close(); }
});

test("phone: the Web tab's sites and the preview fit a phone", { skip: SKIP, timeout: 120_000 }, async () => {
  const page = await chrome!.newPage({ width: 390, height: 844 }, { mobile: true });
  try {
    await openWebTab(page);
    await noSideways(page, "the Web tab on a phone");
    await shot(page, "phone-web-tab");
    await page.click(button("Preview", row("Nourish")), "Preview");
    await page.waitFor(`document.querySelector(".ps-preview iframe")`, "the preview's frame");
    ranAsItself(await report(page, "the site's report on a phone"), "phone");
    // no pretend devices on a phone: the site fills what there is
    assert.equal(await page.eval<boolean>(`!!document.querySelector(".ps-devices")?.offsetParent`), false);
    const f = await page.eval<{ w: number; left: number; right: number }>(`(() => { const r = document.querySelector(".ps-preview iframe").getBoundingClientRect(); return { w: Math.round(r.width), left: r.left, right: r.right }; })()`);
    assert.equal(f.w, 390);
    await noSideways(page, "the preview on a phone");
    await shot(page, "phone-preview");
    await page.click(`document.querySelector('.ps-preview [aria-label="Close the preview"]')`, "Close");
    await page.waitFor(`!document.querySelector(".ps-preview")`, "the preview closed");
  } finally { await page.close(); }
});
