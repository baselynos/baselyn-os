// Shelf → Builds and the share page's App Builds card on screen: the OS at a desktop (1280), an iPad (768) and a phone
// (390), and the share page locked (before the collaborator PIN) and open (after it) at 1280 and 390. One throwaway OS,
// signed in. Nothing on screen shows a path from the disk, a key or a raw error, and nothing slides sideways.
// BWOS_REQUIRE_CHROME=1 makes a missing Chrome a failure; BWOS_SHOTS=<folder> saves pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;
const CODE_TALK = /ENOENT|EACCES|errno|\/var\/|\/tmp\/|\/private\/|\/home\/|[0-9a-f]{32}|Error:|HTTP \d{3}|SHA-?256|sha256|undefined|null/;
const PIN = "harbor-4821";
const P = "/os/api/projects/alpha";

let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess, token = "";
let bundles = new Set<string>(); // this build's own files under /assets/ (row 17: only these are let through by name)
const apk = (kb: number) => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), randomBytes(kb * 1024)]);

// The random base-36 notification tab id can include "qr". Ignore just that field on
// our two presence requests. Still check every other part of those requests.
function looksLikeQr(request: string, origin: string) {
  if (request.startsWith(`GET ${origin}/os/api/notify/stream?`))
    request = request.replace(/([?&]tab=)t[a-z0-9]{1,10}(?=[& ])/g, "$1");
  if (request.startsWith(`POST ${origin}/os/api/notify/presence `))
    request = request.replace(/"tab":"t[a-z0-9]{1,10}"/, '"tab":""');
  return /qr|chart\.googleapis|quickchart/i.test(request);
}

test("a notification tab id containing qr is harmless, but QR requests are still detected", () => {
  const origin = "https://test.invalid";
  const stream = `GET ${origin}/os/api/notify/stream?tab=tqr12345678`;
  const presence = `POST ${origin}/os/api/notify/presence `;
  assert.equal(looksLikeQr(stream + "&presence=1 ", origin), false);
  assert.equal(looksLikeQr(presence + '{"tab":"tqr12345678","focused":true}', origin), false);
  assert.equal(looksLikeQr(stream + "&qr=image ", origin), true);
  assert.equal(looksLikeQr(presence + '{"tab":"tqr12345678","qr":true}', origin), true);
  assert.equal(looksLikeQr("GET https://other.invalid/os/api/notify/stream?tab=tqr12345678 ", origin), true);
  assert.equal(looksLikeQr(`GET ${origin}/os/api/qr.svg `, origin), true);
  assert.equal(looksLikeQr("GET https://quickchart.io/code ", origin), true);
});

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-builds-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  bundles = new Set(readdirSync(join(dist, "assets")));
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  const projects = join(box.dir, "Projects"), alpha = join(projects, "Alpha"), builds = join(alpha, "Builds");
  for (const folder of ["Assets", "Docs", "Shared", "Builds"]) mkdirSync(join(alpha, folder), { recursive: true });
  writeFileSync(join(alpha, "project.json"), JSON.stringify({ name: "Harbor Light", notes: "The booking app for Harbor Light Plumbing." }));
  const put = (name: string, kb: number, daysAgo: number) => {
    writeFileSync(join(builds, name), apk(kb));
    const when = new Date(Date.now() - daysAgo * 86_400_000);
    utimesSync(join(builds, name), when, when);
  };
  put("harbor-light-1.0.10.apk", 900, 9);
  put("harbor-light-1.0.11.apk", 940, 4);
  put("harbor-light-1.0.12.apk", 980, 1);
  put("harbor-light-1.1.0-beta.apk", 990, 0); // found in Builds, nobody logged it yet
  configure(box, (c) => { c.projects = { roots: [{ path: projects, kind: "mine" }] }; c.allowedHosts = ["os.example.test"]; });
  srv = await start(box, { BWOS_DIST: dist });
  const owner = client(box);
  const agent = (body: unknown) => fetch(box.base + "/os/api/agent/projects/alpha/builds", {
    method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify(body),
  }).then(async (r) => { assert.equal(r.status, 200, await r.clone().text()); return r.json(); });
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toLocaleDateString("en-CA");
  await agent({ platform: "android", file: "Builds/harbor-light-1.0.10.apk", label: "1.0 (Build 10)", date: day(9), notes: "First tester build." });
  await agent({ platform: "android", file: "Builds/harbor-light-1.0.11.apk", label: "1.0 (Build 11)", date: day(4), notes: "Fixed the booking calendar on small phones." });
  const latest = await agent({ platform: "android", file: "Builds/harbor-light-1.0.12.apk", label: "1.0 (Build 12)", date: day(1),
    notes: "New: book a visit in two taps.\nFixed: the login screen froze on older Android phones.\nTest: book, cancel and rebook a visit." });
  const ios = await agent({ platform: "ios", label: "1.0 (Build 12)", testflight: "https://testflight.apple.com/join/HbLt2026", date: day(1), notes: "Same build as Android. Book a visit and check the reminder text." });
  await agent({ platform: "ios", label: "1.0 (Build 11)", testflight: "https://testflight.apple.com/join/HbLt2026", date: day(4), notes: "Calendar fix." });
  assert.equal((await owner.patch(`${P}/builds/${latest.id}`, { shared: true })).status, 200);
  assert.equal((await owner.patch(`${P}/builds/${ios.id}`, { shared: true })).status, 200);
  const share = await owner.put(P + "/share", { enabled: true, pin: PIN, collaboratorEnabled: true, showFiles: true });
  assert.equal(share.status, 200);
  token = share.data.token;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv).catch(() => {});
  if (box) rmSync(box.dir, { recursive: true, force: true });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

/** A picture of the page as tall as `height` (the OS's shell fills the window, so a taller window shows more of it). */
const shot = async (page: Page, name: string, size: { width: number; height: number }, mobile: boolean, height = size.height) => {
  if (!SHOTS) return;
  if (height !== size.height) await page.resize({ width: size.width, height }, { mobile });
  await page.settle();
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
  if (height !== size.height) await page.resize(size, { mobile });
};
const noSideways = async (page: Page, where: string) =>
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth - innerWidth`) <= 0, `${where}: no sideways scroll`);
const insideWidth = async (page: Page, sel: string, where: string) => {
  const over = await page.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((el) => el.offsetParent).map((el) => {
    const r = el.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1 ? (el.className + ": " + Math.round(r.left) + "–" + Math.round(r.right)) : null; }).filter(Boolean)`);
  assert.deepEqual(over, [], `${where}: everything inside the screen`);
};

const OS_SIZES = [
  { name: "desktop-1280", size: { width: 1280, height: 900 }, mobile: false, tall: 1300 },
  { name: "ipad-768", size: { width: 768, height: 1024 }, mobile: true, tall: 1700 },
  { name: "phone-390", size: { width: 390, height: 844 }, mobile: true, tall: 2300 },
];
for (const { name, size, mobile, tall } of OS_SIZES) {
  test(`OS ${name}: Shelf → Builds, Android and iPhone cards, the latest on top, older folded`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    if (name === "phone-390") await page.touchOnly();
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    if (name === "ipad-768") await page.smallIpadFit(false);
    try {
      await page.goto(`${box.base}/?view=projects`);
      await page.waitFor(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Harbor Light")`, "the project card", 20_000);
      await page.eval(`document.querySelectorAll('.nb-banner button[aria-label="Dismiss"]').forEach((b) => b.click())`);
      await page.click(`[...document.querySelectorAll(".pj-card-name")].find((n) => n.textContent === "Harbor Light")`, "the project");
      await page.click(`[...document.querySelectorAll(".ptabs button")].find((b) => b.textContent.trim() === "Shelf")`, "Shelf");
      const sentBefore = page.sent.length;
      await page.click(`[...document.querySelectorAll(".shelf-seg button")].find((b) => b.textContent === "Builds")`, "Builds");
      await page.waitFor(`document.querySelectorAll(".bq-card").length === 2 && document.querySelectorAll(".bq-build.latest").length === 2`, "both platform cards", 20_000);
      const text = await page.eval<string>(`document.querySelector(".bq").innerText`);
      // Android: the newest logged build is the latest (the one the share page shows too); the file nobody logged yet
      // waits in its own list, never as Latest
      const android = await page.eval<string>(`document.querySelector('.bq-card[aria-label="Android builds"] .bq-build.latest').innerText`);
      assert.match(android, /1\.0 \(Build 12\)/);
      assert.match(android, /Share on link/);
      assert.equal(await page.eval<boolean>(`document.querySelector('.bq-card[aria-label="Android builds"] .bq-build.latest [role="switch"]').getAttribute("aria-checked") === "true"`), true, "its switch says it's on the link");
      assert.match(android, /Visitors download it after signing in with the collaborator PIN/);
      assert.doesNotMatch(android, /harbor-light-1\.1\.0-beta/);
      const fresh = await page.eval<string>(`document.querySelector('.bq-card[aria-label="Android builds"] .bq-new').innerText`);
      assert.match(fresh, /New in Builds folder/i);
      assert.match(fresh, /harbor-light-1\.1\.0-beta\.apk/);
      assert.match(fresh, /Add details/);
      assert.match(await page.eval<string>(`document.querySelector('.bq-card[aria-label="Android builds"] .bq-older > button').innerText`), /Older builds\s*2/);
      const ios = await page.eval<string>(`document.querySelector('.bq-card[aria-label="iPhone builds"] .bq-build.latest').innerText`);
      assert.match(ios, /1\.0 \(Build 12\)/);
      assert.equal(await page.eval<boolean>(`document.querySelector('.bq-card[aria-label="iPhone builds"] .bq-build.latest [role="switch"]').getAttribute("aria-checked") === "true"`), true, "its switch says it's on the link");
      assert.match(ios, /Open TestFlight/);
      // how to install it, the file and its fingerprint are folded away under Details (no long code on the card)
      assert.match(text, /Details/);
      assert.doesNotMatch(text, /File fingerprint|[0-9a-f]{4} [0-9a-f]{4} [0-9a-f]{4}/i);
      assert.ok(!(await page.eval<boolean>(`[...document.querySelectorAll(".bq [title]")].some((el) => /SHA/i.test(el.title))`)), "plain words in every tooltip");
      // Android and iPhone each with their own glyph
      assert.notEqual(await page.eval<string>(`document.querySelector('.bq-card[aria-label="Android builds"] .bq-icon svg').innerHTML`),
        await page.eval<string>(`document.querySelector('.bq-card[aria-label="iPhone builds"] .bq-icon svg').innerHTML`));
      // the iPhone build's Details: how it opens
      const iosDetails = `document.querySelector('.bq-card[aria-label="iPhone builds"] .bq-build.latest .bq-details')`;
      await page.click(`${iosDetails}.querySelector("button")`, "the iPhone build's Details");
      await page.waitFor(`${iosDetails}.innerText.includes("Opens in Apple’s TestFlight app")`, "how it installs");
      // Add build and its ⋯ (Upload APK) stay together on one line, whatever the width (a file can only be sent to an OS
      // on Linux: elsewhere there's no ⋯)
      const tops = await page.eval<number[]>(`[...document.querySelectorAll(".shelf-bar-acts button")].map((b) => { const r = b.getBoundingClientRect(); return Math.round(r.top + r.height / 2); })`);
      if (process.platform === "linux") {
        assert.equal(tops.length, 2);
        assert.ok(Math.abs(tops[0] - tops[1]) <= 1, "the two buttons side by side");
        await page.click(`document.querySelector('.shelf-bar-acts [aria-label="More"]')`, "the builds' ⋯ menu");
        await page.waitFor(`document.querySelector(".ctx-menu")?.innerText.includes("Upload APK")`, "Upload APK");
        await page.press("Escape");
        await page.waitFor(`!document.querySelector(".ctx-menu")`, "the menu closed");
      } else assert.equal(tops.length, 1);
      // a finger's size on a phone
      if (name === "phone-390") {
        const small = await page.eval<string[]>(`[...document.querySelectorAll(".shelf-bar-acts button, .bq-actions .btn, .bq-actions .icon-btn, .bq-new-actions .btn, .bq-new-actions .icon-btn")]
          .filter((el) => el.getClientRects().length).filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent.trim())`);
        assert.deepEqual(small, [], "every control 44 tall on a phone");
      }
      // the QR code: drawn in the page beside the latest build (not on a phone, which can't scan itself), 152 wide
      const qrShown = await page.eval<boolean>(`!!document.querySelector(".bq-build.latest .bq-svg")?.getClientRects().length`);
      assert.equal(qrShown, name !== "phone-390");
      if (qrShown) assert.equal(await page.eval<number>(`Math.round(document.querySelector(".bq-build.latest .bq-svg").getBoundingClientRect().width)`), 152);
      // no picture is fetched for it (row 17): only this build's own bundles, from this OS, are let through by name
      // (their names are content hashes, and one can spell "QR" by chance); nothing else may even look like a QR fetch
      const own = (s: string) => { const m = /^GET (\S+) $/.exec(s); if (!m) return false; const u = new URL(m[1]);
        return u.origin === new URL(box.base).origin && u.pathname.startsWith("/assets/") && bundles.has(u.pathname.slice("/assets/".length)); };
      assert.ok(!page.sent.some((s) => !own(s) && looksLikeQr(s, new URL(box.base).origin)), "nothing fetched for a QR code");
      // from opening Builds until the QR shows, the page asks this OS only: its own routes, or its own bundles
      const since = page.sent.slice(sentBefore);
      const strays = since.filter((s) => { const m = /^\w+ (\S+)/.exec(s); if (!m) return true; const u = new URL(m[1]);
        return u.origin !== new URL(box.base).origin || !(u.pathname.startsWith("/os/") || own(s)); });
      assert.deepEqual(strays, [], "the QR code appears with no request of its own");
      // and once it's on screen, nothing more is sent for it
      if (qrShown) { const at = page.sent.length; await new Promise((r) => setTimeout(r, 800));
        assert.deepEqual(page.sent.slice(at).filter((s) => { const m = /^\w+ (\S+)/.exec(s); const u = m ? new URL(m[1]) : null;
          return !u || u.origin !== new URL(box.base).origin || !(u.pathname.startsWith("/os/") || own(s)); }), [], "no request after the QR code appears, beyond the OS's own"); } // (its other screens are fetched quietly while the page is idle)
      assert.doesNotMatch(text, CODE_TALK, "no paths, keys, codes or raw errors on screen");
      await page.eval(`document.querySelector(".shelf")?.scrollIntoView({ block: "start" })`);
      await shot(page, `os-builds-${name}`, size, mobile);
      await noSideways(page, "Builds");
      await insideWidth(page, ".bq-card, .bq-build, .bq-actions .btn, .bq-share, .bq-qr, .bq-new-row, .shelf-bar-acts", "Builds");

      // the older builds unfolded: the shared one marked, each with its own buttons
      await page.click(`document.querySelector('.bq-card[aria-label="Android builds"] .bq-older > button')`, "Older builds");
      await page.waitFor(`document.querySelector('.bq-card[aria-label="Android builds"] .bq-older > button[aria-expanded="true"]')`, "the older builds open");
      const older = await page.eval<string>(`document.querySelector('.bq-card[aria-label="Android builds"] .bq-older').innerText`);
      assert.match(older, /1\.0 \(Build 11\)[\s\S]*Share on link[\s\S]*1\.0 \(Build 10\)/i);
      assert.doesNotMatch(older, /Visitors download it after signing in/, "the PIN sentence once, on the latest");
      await page.eval(`document.querySelector('.bq-card[aria-label="Android builds"]')?.scrollIntoView({ block: "start" })`);
      await shot(page, `os-builds-${name}-older`, size, mobile, tall);
      await noSideways(page, "older builds");

      // Add details on the file nobody logged: that file, no platform to switch, the version to type first
      await page.click(`[...document.querySelectorAll(".bq-new-actions button")].find((b) => b.textContent.includes("Add details"))`, "Add details");
      await page.waitFor(`document.querySelector(".bq-form")`, "the form for one file");
      assert.equal(await page.eval<number>(`document.querySelectorAll(".bq-form [role=radio]").length`), 0, "no platform switch for one file");
      assert.equal(await page.eval<string>(`document.querySelector(".bq-form select").value`), "harbor-light-1.1.0-beta.apk");
      assert.equal(await page.eval<string>(`document.activeElement?.getAttribute("placeholder") ?? ""`), "1.0 (Build 12)", "the version has the focus");
      await page.click(`[...document.querySelectorAll(".bq-form button")].find((b) => b.textContent.trim() === "Cancel")`, "Cancel");
      await page.waitFor(`!document.querySelector(".bq-form")`, "the form closed");

      // Add build: the form, the file first; then iPhone, the TestFlight link first, checked as it's typed
      await page.click(`[...document.querySelectorAll(".shelf-bar-acts button")].find((b) => b.textContent.trim() === "Add build")`, "Add build");
      await page.waitFor(`document.querySelector(".bq-form")`, "the form");
      assert.equal(await page.eval<string>(`document.activeElement?.tagName ?? ""`), "SELECT", "the app file has the focus");
      await page.click(`[...document.querySelectorAll(".bq-form [role=radio]")].find((b) => b.textContent === "iPhone")`, "iPhone");
      await page.waitFor(`document.activeElement?.getAttribute("placeholder")?.startsWith("https://testflight")`, "the TestFlight link has the focus");
      await page.fill(`document.querySelector('.bq-form input[placeholder^="https://testflight"]')`, "http://example.com/join/x");
      await page.waitFor(`document.querySelector(".bq-form [role=alert]")?.innerText.includes("Use the public TestFlight link")`, "the TestFlight note");
      assert.ok(await page.eval<boolean>(`[...document.querySelectorAll(".bq-form button")].find((b) => b.textContent.includes("Add build")).disabled`));
      // said in the alert red, never a dim grey
      const [border, words] = await page.eval<string[]>(`[getComputedStyle(document.querySelector('.bq-form input[aria-invalid="true"]')).borderColor, getComputedStyle(document.querySelector(".bq-form [role=alert]")).color]`);
      assert.notEqual(border, await page.eval<string>(`getComputedStyle(document.querySelector('.bq-form input[type=date]')).borderColor`));
      assert.match(words, /^rgb\((2\d\d|1[5-9]\d), \d{1,2}, \d{1,2}\)$|^rgb\((2\d\d|1[5-9]\d), (\d|[1-9]\d|10\d), (\d|[1-9]\d)\)$/, `a red: ${words}`);
      await page.eval(`document.querySelector(".bq-form")?.scrollIntoView({ block: "start" })`);
      await shot(page, `os-builds-${name}-form`, size, mobile);
      await noSideways(page, "the form");
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}

const SHARE_SIZES = [
  { name: "desktop-1280", size: { width: 1280, height: 900 }, mobile: false },
  { name: "phone-390", size: { width: 390, height: 844 }, mobile: true },
];
for (const { name, size, mobile } of SHARE_SIZES) {
  test(`share page ${name}: App Builds locked before the PIN, a download after it`, { skip: SKIP, timeout: 120_000 }, async () => {
    const page = await chrome!.newPage(size, { mobile });
    try {
      await page.goto(`${box.base}/share/p/${token}`);
      await page.waitFor(`document.querySelector("#builds .build-card")`, "the App Builds card", 20_000);
      // (the browser keeps an earlier test's sign-in: sign out first, as a tester on a shared computer would)
      if (await page.eval<boolean>(`!!document.querySelector('#access form[action$="/sign-out"] button')`)) {
        await page.click(`document.querySelector('#access form[action$="/sign-out"] button')`, "Sign Out");
        await page.waitFor(`document.querySelector('#access input[name=pin]') && document.querySelector("#builds .lock-note")`, "signed out", 20_000);
      }
      const locked = await page.eval<string>(`document.querySelector("#builds").innerText`);
      assert.match(locked, /App Builds/i);
      assert.match(locked, /Sign in with the collaborator PIN on this page to download the Android build/);
      assert.match(locked, /Open TestFlight/);
      assert.ok(!(await page.eval<boolean>(`!!document.querySelector('#builds a[href*="/build/"]')`)), "no download link before the PIN");
      assert.ok(!(await page.eval<boolean>(`!!document.querySelector("#builds .build-verify")`)), "no fingerprint before the PIN");
      assert.doesNotMatch(locked, CODE_TALK);
      assert.equal(await page.eval<boolean>(`!!document.querySelector("#builds .qr")?.getClientRects().length`), name !== "phone-390");
      await page.eval(`document.querySelector("#builds").scrollIntoView({ block: "start" })`);
      await shot(page, `share-builds-${name}-locked`, size, mobile, name === "phone-390" ? 1500 : 1000);
      await noSideways(page, "the locked share page");
      await insideWidth(page, "#builds .build-card, #builds .btn, #builds .lock-note", "the locked card");

      // sign in with the PIN, as a tester does
      await page.fill(`document.querySelector('#access input[name=name]')`, "Robin");
      await page.fill(`document.querySelector('#access input[name=pin]')`, PIN);
      await page.click(`[...document.querySelectorAll("#access button")].find((b) => b.textContent.trim() === "Sign In")`, "Sign In");
      await page.waitFor(`document.querySelector('#builds a[href*="/build/"]')`, "the download link", 20_000);
      const open = await page.eval<string>(`document.querySelector("#builds").innerText`);
      assert.match(open, /Download for Android/);
      // the fingerprint folded under Verify download, for whoever checks a download
      assert.match(open, /Verify download/i);
      assert.doesNotMatch(open, /[0-9a-f]{64}/, "folded: no long code on the card");
      assert.match(open, /On Android, allow installing from your browser when asked/);
      assert.doesNotMatch(open, /Sign in with the collaborator PIN/);
      // the download link is this link's own, and a plain download (the page itself can't fetch anything: its policy;
      // the file's bytes and headers are checked in test/project-builds.test.ts)
      const href = await page.eval<string>(`document.querySelector('#builds a[href*="/build/"]').getAttribute("href")`);
      assert.match(href, new RegExp(`^/share/p/${token}/build/[a-f0-9-]{36}$`));
      assert.ok(await page.eval<boolean>(`document.querySelector('#builds a[href*="/build/"]').hasAttribute("download")`));
      await page.eval(`document.querySelector("#builds").scrollIntoView({ block: "start" })`);
      await shot(page, `share-builds-${name}-unlocked`, size, mobile, name === "phone-390" ? 1500 : 1000);
      await noSideways(page, "the open share page");
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  });
}
