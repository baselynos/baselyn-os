// Fit more on a small iPad (on an 11-inch and a mini, where the
// icon rail and the side panel left a page about 510 points). Where the window's true width is 701 to 899 points, the
// page is laid out a ninth wider (820 → 911, 744 → 827) through the viewport meta and the browser scales it to fit
// (src/lib/ipad-fit.ts, written into the page's first script by server/instance.ts). Held here:
//   - the sizes: 820 → 911, 834 → 927, 744 → 827; a 13-inch (1032), a phone (390) and an 800-wide window with a mouse
//     (a computer: its browser ignores the viewport meta) as they were, and no Settings row on those two
//   - it's in place before anything is drawn (no page drawn at 820 that then jumps)
//   - turning the iPad 820 ↔ 1180 changes it both ways, once each way, and it then stays put (no back and forth: once
//     the meta says 911 the layout reads 911, over 899, so the true width is measured from the visible area and its zoom)
//   - Settings → Appearance → Fit more on a small iPad: Off puts the natural size back at once with no reload, stays
//     off after a reload, On brings it back
//   - nothing slides sideways at 820 and 744 with it on: Command, Finance, Crew chat, Projects, Music, Studio, Settings
//   - a long press's menu opens where the finger is, and a tap on the floating chat box lands in it
// test/ipad-layout-browser.test.ts holds every page of its list at both sizes with it on too. Other tests of an iPad's
// natural layout pin it off (page.smallIpadFit(false), test/cdp.ts). The built UI on a throwaway OS, in Chrome with a
// phone's viewport rules (mobile) and a finger. `npm test` runs it when Chrome is there and skips it, saying why, when
// it isn't. BWOS_TEST_DIST=<folder>: a UI built elsewhere instead of building this one.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const GIVEN_DIST = process.env.BWOS_TEST_DIST ?? "";

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null;
before(async () => {
  if (SKIP) return;
  if (GIVEN_DIST) dist = GIVEN_DIST;
  else {
    dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
    const { build } = await import("vite");
    await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  }
  box = await sandbox();
  configure(box, (c) => { c.features = { ...c.features, music: true }; });
  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && !GIVEN_DIST && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

// what the page records from its very start: every change to the viewport meta, and the layout's width the first
// moment there is a body to draw, and on the first frame the OS's shell is there
const WATCH = `(() => {
  window.__meta = [];
  new MutationObserver((ms) => { for (const m of ms) if (m.target.getAttribute?.("name") === "viewport") window.__meta.push(m.target.getAttribute("content")); })
    .observe(document, { subtree: true, attributes: true, attributeFilter: ["content"] });
  const body = new MutationObserver(() => { if (document.body) { window.__atBody = document.documentElement.clientWidth; body.disconnect(); } });
  body.observe(document, { subtree: true, childList: true });
  const frame = () => document.querySelector(".titlebar") ? (window.__atShell = document.documentElement.clientWidth) : requestAnimationFrame(frame);
  requestAnimationFrame(frame);
})()`;

type Look = { touch?: boolean; mobile?: boolean; demo?: boolean; layout?: Record<string, unknown>; fit?: boolean };
/** A tab at a size: a finger and a phone's viewport rules unless told otherwise; the fit as the setting has it (on,
 *  the default) unless `fit` pins it. `to`: the address after the base, `ready`: what says the page is there. */
async function open(size: { width: number; height: number }, to: string, ready: string, look: Look = {}) {
  const touch = look.touch ?? true, mobile = look.mobile ?? touch;
  const page = await chrome!.newPage(size, { mobile });
  if (touch) await page.touchOnly();
  if (look.fit !== undefined) await page.smallIpadFit(look.fit);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(WATCH);
  const layout = { demo: !!look.demo, ...look.layout };
  await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; Object.assign(v, ${JSON.stringify(layout)}); v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
  try {
    await page.goto(`${box.base}/${to}`);
    await page.waitFor(`document.querySelector(".titlebar") && (${ready})`, `${to} loaded (${size.width}×${size.height})`, 30_000);
  } catch (e) { await page.close(); throw e; } // (a tab left open keeps its notice stream, and the OS waits for it at the end)
  // the throwaway OS's own notices (a sign-in it can't find) slide in over the top: not what's measured here
  await page.eval(`document.head.appendChild(Object.assign(document.createElement("style"), { textContent: ".nb-banners { display: none !important; }" })) && true`);
  await page.eval(`document.fonts.ready.then(() => true)`);
  await page.settle();
  return page;
}
const COMMAND = "?view=command&demo", COMMAND_READY = `document.querySelector(".center .page")`;
type Size = { layout: number; inner: number; fit: string | null; trueWidth: number | null; can: boolean | null; meta: string };
const sizeOf = (page: Page) => page.eval<Size>(`({ layout: document.documentElement.clientWidth, inner: innerWidth, fit: document.documentElement.dataset.fit ?? null,
  trueWidth: window.__bwosFit ? window.__bwosFit.width() : null, can: window.__bwosFit ? window.__bwosFit.can : null, meta: document.querySelector('meta[name="viewport"]').getAttribute("content") })`);
const NATURAL = "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content";
const fitRow = `[...document.querySelectorAll(".set-row")].find((r) => r.querySelector(".set-label")?.textContent === "Fit more on a small iPad")`;
const APPEARANCE = { settingsPage: "appearance" }, SETTINGS_READY = `[...document.querySelectorAll(".set-label")].some((l) => l.textContent === "Theme")`;

test("an 11-inch (820, 834) and a mini (744) held upright are laid out a ninth wider and scaled to fit, before anything is drawn", { skip: SKIP }, async () => {
  for (const [width, height, layout] of [[820, 1180, 911], [834, 1194, 927], [744, 1133, 827]] as const) {
    const page = await open({ width, height }, COMMAND, COMMAND_READY);
    try {
      const s = await sizeOf(page);
      assert.equal(s.layout, layout, `${width}: laid out ${layout} wide`);
      assert.equal(s.inner, layout, `${width}: the page's own width reads ${layout}`);
      assert.equal(s.trueWidth, width, `${width}: the true width is still the window's`);
      assert.equal(s.fit, "small-ipad");
      assert.equal(s.can, true);
      assert.match(s.meta, new RegExp(`^width=${layout}, initial-scale=0\\.(89|90)\\d*, viewport-fit=cover, interactive-widget=resizes-content$`), "the iPhone and iPad settings kept");
      // (pinch zoom stays: nothing caps the scale or turns zooming off)
      assert.doesNotMatch(s.meta, /maximum-scale|user-scalable/);
      // before the first paint: the layout was already that wide when the body began and on the shell's first frame
      assert.equal(await page.eval<number>("window.__atBody"), layout, `${width}: the width when the page began`);
      assert.equal(await page.eval<number>("window.__atShell"), layout, `${width}: the width on the first frame with the shell`);
      assert.deepEqual(await page.eval<string[]>("window.__meta"), [s.meta], `${width}: the meta set once`);
      assert.equal(await page.eval<number>("document.scrollingElement.scrollWidth"), layout, `${width}: nothing wider than the page`);
    } finally { await page.close(); }
  }
});

test("a 13-inch upright (1032), a phone (390) and an 800-wide window with a mouse are as they were, and only the iPads get the Settings row", { skip: SKIP }, async () => {
  const cases = [
    { name: "13-inch upright", size: { width: 1032, height: 1376 }, look: {}, can: true },
    { name: "phone", size: { width: 390, height: 844 }, look: {}, can: false },
    { name: "an 800-wide window with a mouse", size: { width: 800, height: 900 }, look: { touch: false, mobile: false }, can: false },
  ];
  for (const c of cases) {
    const page = await open(c.size, COMMAND, COMMAND_READY, c.look);
    try {
      const s = await sizeOf(page);
      assert.equal(s.layout, c.size.width, `${c.name}: its natural width`);
      assert.equal(s.fit, null, `${c.name}: no fit`);
      assert.equal(s.meta, NATURAL, `${c.name}: the meta as served`);
      assert.equal(s.can, c.can, `${c.name}: can it ever apply`);
      assert.deepEqual(await page.eval<string[]>("window.__meta"), [], `${c.name}: the meta never changed`);
    } finally { await page.close(); }
    // Settings → Appearance: the row only where it can ever apply
    const settings = await open(c.size, "?view=settings", SETTINGS_READY, { ...c.look, layout: APPEARANCE });
    try { assert.equal(await settings.eval<boolean>(`!!${fitRow}`), c.can, `${c.name}: the Settings row ${c.can ? "shows" : "is left out"}`); } finally { await settings.close(); }
  }
});

test("turning an 11-inch iPad (820 ↔ 1180) fits it upright and not sideways, both ways, and it then stays put", { skip: SKIP }, async () => {
  const page = await open({ width: 820, height: 1180 }, COMMAND, COMMAND_READY);
  try {
    assert.equal((await sizeOf(page)).layout, 911);
    for (let turn = 0; turn < 3; turn++) {
      const before = (await page.eval<string[]>("window.__meta")).length;
      await page.resize({ width: 1180, height: 820 });
      await page.waitValue("document.documentElement.clientWidth", 1180, `turn ${turn + 1}: sideways, its natural width`);
      await new Promise((r) => setTimeout(r, 450)); // (a turn of an iPad takes about half a second)
      await page.resize({ width: 820, height: 1180 });
      await page.waitValue("document.documentElement.clientWidth", 911, `turn ${turn + 1}: upright again, fitted`);
      await new Promise((r) => setTimeout(r, 600)); // (a back and forth would show in this time)
      const meta = await page.eval<string[]>("window.__meta");
      assert.equal(meta.length - before, 2, `turn ${turn + 1}: the meta changed once each way: ${JSON.stringify(meta.slice(before))}`);
      assert.deepEqual(meta.slice(before), [NATURAL, meta[0]], `turn ${turn + 1}: natural sideways, fitted upright`);
    }
    const s = await sizeOf(page);
    assert.equal(s.trueWidth, 820);
    assert.equal(s.fit, "small-ipad");
  } finally { await page.close(); }
});

test("Settings → Appearance → Fit more on a small iPad: Off puts the natural size back at once, stays off after a reload, On brings it back", { skip: SKIP }, async () => {
  const page = await open({ width: 820, height: 1180 }, "?view=settings", SETTINGS_READY, { layout: APPEARANCE });
  try {
    assert.equal((await sizeOf(page)).layout, 911, "on by default");
    assert.ok(await page.eval<boolean>(`!!${fitRow}`), "the row is there");
    assert.equal(await page.eval<string>(`${fitRow}.querySelector(".switch").getAttribute("aria-checked")`), "true");
    assert.match(await page.eval<string>(`${fitRow}.querySelector(".set-hint").textContent`), /11-inch iPad or an iPad mini/);
    await page.eval("window.__stayed = true");
    await page.tap(`${fitRow}.querySelector(".switch")`, "Off");
    await page.waitValue("document.documentElement.clientWidth", 820, "the natural size at once");
    assert.equal(await page.eval<boolean>("window.__stayed === true"), true, "no reload");
    let s = await sizeOf(page);
    assert.equal(s.meta, NATURAL);
    assert.equal(s.fit, null);
    assert.equal(JSON.parse(await page.eval<string>(`localStorage.getItem("bwos.prefs.v1")`)).fitSmallIpad, false, "kept in this browser");
    // a reload: off from the start, the meta never touched
    await page.goto(`${box.base}/?view=settings`);
    await page.waitFor(`document.querySelector(".titlebar") && ${SETTINGS_READY} && ${fitRow}`, "Settings again");
    s = await sizeOf(page);
    assert.equal(s.layout, 820, "still off after a reload");
    assert.deepEqual(await page.eval<string[]>("window.__meta"), [], "nothing set on the way in");
    assert.equal(await page.eval<string>(`${fitRow}.querySelector(".switch").getAttribute("aria-checked")`), "false");
    await page.tap(`${fitRow}.querySelector(".switch")`, "On");
    await page.waitValue("document.documentElement.clientWidth", 911, "fitted again at once");
  } finally { await page.close(); }
});

// the pages: nothing slides sideways with the fit on (the page and the shell's middle column are no wider than the window)
const PAGES: { name: string; to: string; ready: string; demo?: boolean }[] = [
  { name: "Command", to: COMMAND, ready: `document.querySelectorAll(".page .fleet-row").length >= 3` },
  // (Finance has no demo data: the throwaway OS's own, empty)
  { name: "Finance", to: "?view=finance", demo: false, ready: `document.querySelector(".center .page .page-title")` },
  { name: "Crew chat", to: "?demo&crew=chat&profile=default&session=demo-mira-1", ready: `document.querySelectorAll(".crew-bubble").length > 0 && document.querySelector(".crew-composer")` },
  { name: "Projects", to: "?view=projects&demo", ready: `document.querySelector(".center .page")` },
  { name: "Music", to: "?view=music&demo", ready: `document.querySelectorAll(".mu-song").length >= 8` },
  { name: "Studio", to: "?view=studio&demo", ready: `document.querySelector(".studio-top .studio-mode")` },
  { name: "Settings", to: "?view=settings&demo", ready: SETTINGS_READY },
];
test("nothing slides sideways with the fit on, at 820 and 744: Command, Finance, Crew chat, Projects, Music, Studio, Settings", { skip: SKIP, timeout: 300_000 }, async () => {
  const all: string[] = [];
  for (const [width, height, layout] of [[820, 1180, 911], [744, 1133, 827]] as const) {
    for (const p of PAGES) {
      const page = await open({ width, height }, p.to, p.ready, { demo: p.demo ?? true });
      try {
        const m = await page.eval<{ layout: number; doc: number; body: number; center: number; centerIn: number; off: string[] }>(`(() => {
          const c = document.querySelector(".center"), vw = document.documentElement.clientWidth;
          // anything shown that reaches past the right edge (and isn't inside something that scrolls sideways on purpose)
          const off = [...document.querySelectorAll(".center *, .titlebar *, .statusbar *")].filter((el) => {
            const r = el.getBoundingClientRect(); if (!r.width || !r.height || r.right <= vw + 1) return false;
            for (let a = el.parentElement; a; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if ((o === "auto" || o === "scroll" || o === "hidden" || o === "clip") && a.getBoundingClientRect().right <= vw + 1) return false; }
            return true;
          }).slice(0, 4).map((el) => (el.className || el.tagName) + " " + Math.round(el.getBoundingClientRect().right));
          return { layout: vw, doc: document.scrollingElement.scrollWidth, body: document.body.scrollWidth, center: c.scrollWidth, centerIn: c.clientWidth, off };
        })()`);
        if (m.layout !== layout) all.push(`${width} ${p.name}: laid out ${m.layout}, not ${layout}`);
        if (m.doc > m.layout || m.body > m.layout) all.push(`${width} ${p.name}: the page slides sideways (${m.doc} wide in ${m.layout})`);
        if (m.center > m.centerIn + 1) all.push(`${width} ${p.name}: the middle column slides sideways (${m.center} in ${m.centerIn})`);
        for (const o of m.off) all.push(`${width} ${p.name}: past the right edge: ${o}`);
      } finally { await page.close(); }
    }
  }
  assert.deepEqual(all, []);
});

// a finger's size: what the fit draws smaller stays 32 real points or more (36 tall before it, 32.4 after: AGENTS.md 5b).
// Not the compact shell's own buttons (the title bar's, the open tabs', the status bar's): it keeps its 34, which the
// title bar's width sums count, so they're about 31 real points with the fit on (test/shell-shrink-browser.test.ts holds
// them at 34). A pop-up opened from the shell (a dialog or a menu: the notifications here) is held like a page.
test("with the fit on, the finger's buttons stay 32 real points or more: icon buttons, a choice of two or three, small buttons, and the notifications pop-up's", { skip: SKIP }, async () => {
  const all: string[] = [];
  for (const [width, height] of [[820, 1180], [744, 1133]] as const) {
    for (const p of [{ to: "?view=settings&demo", ready: SETTINGS_READY, layout: APPEARANCE, bell: true }, { to: "?view=studio&demo", ready: `document.querySelector(".studio-top .studio-mode")`, layout: {}, bell: false }]) {
      const page = await open({ width, height }, p.to, p.ready, { demo: true, layout: p.layout });
      try {
        if (p.bell) {
          await page.click(`document.querySelector(".titlebar .nb-bell")`, "the notifications bell");
          await page.waitFor(`document.querySelector(".titlebar .nb-pop .nb-head .btn")`, "the notifications pop-up");
          await page.settle();
        }
        const m = await page.eval<{ small: string[]; inPop: number }>(`(() => { const k = visualViewport.scale; const shell = (b) => b.closest(".titlebar, .statusbar") && !b.closest("[role=dialog], [role=menu]");
          const held = [...document.querySelectorAll(".icon-btn, .seg button, .btn.sm, .btn")].filter((b) => b.getClientRects().length && getComputedStyle(b).visibility !== "hidden" && !shell(b));
          return { inPop: held.filter((b) => b.closest(".nb-pop")).length, small: held.filter((b) => b.getBoundingClientRect().height * k < 31.9).map((b) => (b.getAttribute("aria-label") || b.title || b.textContent).trim().slice(0, 30) + " " + (b.getBoundingClientRect().height * k).toFixed(1)) }; })()`);
        if (p.bell) assert.ok(m.inPop >= 2, `${width}: the notifications pop-up's buttons are held too (${m.inPop})`);
        for (const x of m.small) all.push(`${width} ${p.to}${p.bell ? " (notifications open)" : ""}: ${x}`);
        assert.ok(await page.eval<number>("visualViewport.scale") < 0.91, "the fit is on");
      } finally { await page.close(); }
    }
  }
  assert.deepEqual(all, []);
});

const CHAT = "?demo&crew=chat&profile=default&session=demo-mira-1", CHAT_READY = `document.querySelectorAll(".crew-bubble").length > 0 && document.querySelector(".crew-composer textarea") && document.querySelector(".act-btn[data-ctx]")`;
// where each finger lands, as the page sees it
const TOUCHES = `(() => { window.__touches = []; addEventListener("touchstart", (e) => { const t = e.touches[0]; window.__touches.push({ x: t.clientX, y: t.clientY, on: String((e.target.closest(".act-btn, .crew-composer textarea") ?? e.target).className || e.target.tagName) }); }, { capture: true }); return true; })()`;
type Touch = { x: number; y: number; on: string };
test("with the fit on, a long press's menu opens where the finger is, and a tap on the floating chat box lands in it", { skip: SKIP }, async () => {
  const page = await open({ width: 820, height: 1180 }, CHAT, CHAT_READY, { demo: true });
  try {
    assert.equal((await sizeOf(page)).layout, 911);
    await page.eval(TOUCHES);
    // a sidebar button's menu, by a long press on it: its corner where the finger was (or moved just enough to stay on screen)
    const tab = `document.querySelector(".act-btn[data-ctx]")`;
    const at = await page.eval<[number, number]>(`(() => { const r = ${tab}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await page.longPress(tab, 700, "a sidebar button");
    const touch = (await page.eval<Touch[]>("window.__touches"))[0];
    assert.ok(Math.abs(touch.x - at[0]) <= 2 && Math.abs(touch.y - at[1]) <= 2, `the finger lands on the button's middle (${at.map(Math.round)}): ${JSON.stringify(touch)}`);
    assert.match(touch.on, /\bact-btn\b/, "on the button");
    await page.waitFor(`document.querySelector(".ctx-menu")`, "the button's menu");
    await page.settle();
    const menu = await page.eval<{ l: number; t: number; r: number; b: number }>(`(() => { const r = document.querySelector(".ctx-menu").getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; })()`);
    const vw = await page.eval<number>("innerWidth"), vh = await page.eval<number>("innerHeight");
    assert.ok(menu.l >= 0 && menu.r <= vw + 1 && menu.t >= 0 && menu.b <= vh + 1, `the menu is on screen: ${JSON.stringify(menu)} in ${vw}×${vh}`);
    assert.ok(Math.abs(menu.t - at[1]) <= 6 && (Math.abs(menu.l - at[0]) <= 6 || menu.r >= vw - 8), `the menu opens at the finger (${at.map(Math.round)}): ${JSON.stringify(menu)}`);
  } finally { await page.close(); }
  // the floating chat box, on a page of its own (headless Chrome's emulated touch stalls after a long press in one page;
  // test/touch-menus-browser.test.ts): on screen, and a finger's tap at its middle lands in its text box
  const chat = await open({ width: 820, height: 1180 }, CHAT, CHAT_READY, { demo: true });
  try {
    await chat.eval(TOUCHES);
    const vw = await chat.eval<number>("innerWidth"), vh = await chat.eval<number>("innerHeight");
    const box = await chat.eval<{ l: number; r: number; t: number; b: number }>(`(() => { const r = document.querySelector(".crew-composer .composer-box").getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; })()`);
    assert.ok(box.l >= 0 && box.r <= vw + 1 && box.b <= vh + 1, `the chat box is on screen: ${JSON.stringify(box)} in ${vw}×${vh}`);
    const status = await chat.eval<number>(`document.querySelector(".statusbar").getBoundingClientRect().top`);
    assert.ok(box.b <= status + 1, `the chat box sits above the status bar (${box.b} vs ${status})`);
    const ta = await chat.eval<[number, number]>(`(() => { const r = document.querySelector(".crew-composer textarea").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await chat.tap(`document.querySelector(".crew-composer textarea")`, "the chat box");
    const t = (await chat.eval<Touch[]>("window.__touches")).at(-1)!;
    assert.ok(Math.abs(t.x - ta[0]) <= 2 && Math.abs(t.y - ta[1]) <= 2, `the finger lands on the text box's middle (${ta.map(Math.round)}): ${JSON.stringify(t)}`);
    await chat.waitFor(`document.activeElement === document.querySelector(".crew-composer textarea")`, "the chat box has the finger's focus");
  } finally { await chat.close(); }
});
