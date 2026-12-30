// A window made smaller (with a picture of his OS in a short window): the icon rail was taller than the window, the row grew to fit it, and the side panel and the page
// ran down over the status bar. And in a narrow window the search box shrank to a sliver while the Spotify bar slid
// under the buttons beside it. Now the row is never taller than the window leaves, the rail's icons move closer and
// then the last of the top group go behind More, and the title bar's parts keep to their own room at every width.
// The built UI on a real OS server, in Chrome. `npm test` runs it when Chrome is there and skips it, saying why, when
// it isn't.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null;
const pages: Page[] = [];
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  // a long rail, like the owner's own: the three areas that start off, and the terminal's button
  // and Jot reminders to a stand-in Discord (test/fixtures/fake-hermes.mjs): the notices of the short-window cases below
  const hermesHome = join(box.dir, "fake-hermes-home");
  mkdirSync(hermesHome, { recursive: true });
  configure(box, (c) => {
    c.features = { ...(c.features ?? {}), school: true, pages: true, music: true }; c.terminals = true;
    c.jot = { remind: { via: "hermes", hermes: resolve(import.meta.dirname, "fixtures/fake-hermes.mjs"), hermesHome, to: "discord", everySeconds: 1, retrySeconds: 1, maxAttempts: 3 } };
  });
  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin);
});
// (each open page holds the notice stream, and Chrome gives one address six connections in all: a seventh page waits for ever)
afterEach(async () => { for (const p of pages.splice(0)) await p.close().catch(() => {}); });
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  for (const p of pages) await step(() => p.close());
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

const open = async (width: number, height: number, demo = false, touch = false, notices = false, fit = false) => {
  const page = await chrome!.newPage({ width, height }, { mobile: touch });
  pages.push(page);
  if (touch) await page.touchOnly(); // a tablet: bigger buttons (pointer: coarse)
  await page.smallIpadFit(fit); // the natural iPad size, unless a case is about the small-iPad fit (its own test: ipad-fit-browser)
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  // demo mode is remembered by the browser (the layout it saves), and every page here shares one: a page that isn't
  // meant to be in it starts with it off, whatever an earlier page left
  await page.init(`window.__hello = 0; addEventListener("notify-hello", () => { window.__hello++; });`);
  if (!demo) await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "null"); if (v?.demo) { v.demo = false; localStorage.setItem(k, JSON.stringify(v)); } } catch {}`);
  // a button for every area: the longest rail there is, which is what these cases squeeze (the grouped one is in nav-groups-browser)
  await page.init(`localStorage.setItem("bwos.prefs.v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("bwos.prefs.v1") || "{}"), navGrouped: false }))`);
  await page.goto(`${box.base}/?view=command${demo ? "&demo" : ""}`);
  await page.waitFor(`document.querySelector(".titlebar") && document.querySelector(".activity .act-btn") && document.querySelector(".titlebar .tb-clock") && document.querySelector(${demo ? `".sp-ctrl"` : `".sp-connect"`})`, `the OS shell, its Spotify bar loaded (${width}×${height}${demo ? ", demo" : ""}${touch ? ", touch" : ""})`, 30_000);
  // the bare shell's cases: any notice of the throwaway OS's is not the shell's (hidden, band and all; one that stays sits
  // in a band above the tabs). The cases with notices, at the end, keep them.
  if (!notices) await page.eval(`document.head.appendChild(Object.assign(document.createElement("style"), { textContent: ".nb-banners { display: none !important; }" })) && true`);
  else await page.waitFor(`window.__hello > 0`, "the notification stream connected", 20_000);
  await page.settle();
  return page;
};

type Shell = { inner: [number, number]; doc: [number, number]; statusTop: number; bottoms: Record<string, number>; rail: { top: number; bottom: number }; buttons: { label: string; top: number; bottom: number; height: number }[]; more: boolean; over: string[] };
/** Where the shell's parts are: the row's three columns against the status bar, the rail's buttons, and what's on top
 *  along the status bar's middle line (the bar itself, unless something covers it). */
const shell = (page: Page) => page.eval<Shell>(`(() => {
  const box = (sel) => document.querySelector(sel)?.getBoundingClientRect();
  const bar = box(".statusbar"), status = bar ?? { top: innerHeight, height: 0 }, rail = box(".activity"); // (the bar is there in demo mode or when it's switched on)
  const buttons = [...document.querySelectorAll(".activity .act-btn")].map((b) => ({ label: b.getAttribute("aria-label"), r: b.getBoundingClientRect() })).filter((b) => b.r.height > 0)
    .map((b) => ({ label: b.label, top: b.r.top, bottom: b.r.bottom, height: b.r.height }));
  const over = [];
  if (bar) for (let x = 10; x < innerWidth; x += 40) { const el = document.elementFromPoint(x, status.top + status.height / 2); if (!el?.closest(".statusbar")) over.push(x + ": " + (el?.className || el?.tagName)); }
  return { inner: [innerWidth, innerHeight], doc: [document.documentElement.scrollWidth, document.documentElement.scrollHeight], statusTop: status.top,
    bottoms: Object.fromEntries([".main", ".activity", ".side", ".center"].map((s) => [s, box(s).bottom])), rail: { top: rail.top, bottom: rail.bottom }, buttons,
    more: buttons.some((b) => b.label === "More"), over };
})()`);

test("a tall window: the rail as it always was, every icon at its full size, no More", { skip: SKIP }, async () => {
  const page = await open(1280, 1100);
  const s = await shell(page);
  assert.equal(s.more, false, "no More button");
  assert.ok(s.buttons.length >= 14, `a long rail (${s.buttons.length} icons)`);
  for (const b of s.buttons) assert.equal(b.height, 44, `${b.label} is 44 px tall`);
  assert.deepEqual(s.over, [], "nothing over the status bar");
});

test("a window shorter than the rail: the row stops at the status bar, the icons move closer, then More takes the rest", { skip: SKIP }, async () => {
  const tall = await shell(await open(1280, 1100));
  const n = tall.buttons.length, chrome = 36 + 24 + 8; // the title bar, the status bar, the rail's own padding
  const fits = (s: Shell, what: string) => {
    assert.deepEqual(s.doc, s.inner, `${what}: the page is the window's size, nothing to scroll to`);
    for (const [sel, bottom] of Object.entries(s.bottoms)) assert.ok(bottom <= s.statusTop + 0.5, `${what}: ${sel} ends at the status bar (${bottom} vs ${s.statusTop})`);
    assert.deepEqual(s.over, [], `${what}: nothing over the status bar`);
    for (const b of s.buttons) {
      assert.ok(b.top >= s.rail.top - 0.5 && b.bottom <= s.rail.bottom + 0.5, `${what}: ${b.label} is inside the rail`);
      assert.ok(b.height >= 32 - 0.5, `${what}: ${b.label} keeps a size to click (${b.height} px)`);
    }
  };

  // a little short (his picture: 8 px short): every icon still there, closer together
  const squeezed = await shell(await open(1280, chrome + n * 44 - 40));
  fits(squeezed, "a little short");
  assert.equal(squeezed.more, false, "a little short: no More yet");
  assert.equal(squeezed.buttons.length, n, "a little short: every icon is still on the rail");
  assert.ok(squeezed.buttons[0].height < 44, "a little short: the icons are closer together");

  // too short for all of them at their smallest: the last of the top group are behind More
  const page = await open(1280, chrome + (n - 4) * 32 + 10);
  const short = await shell(page);
  fits(short, "much too short");
  assert.equal(short.more, true, "much too short: More is on the rail");
  const gone = tall.buttons.map((b) => b.label).filter((l) => !short.buttons.some((b) => b.label === l));
  assert.ok(gone.length >= 4, `much too short: some icons left the rail (${gone.join(", ")})`);
  for (const keep of ["Settings", "Terminal"]) assert.ok(short.buttons.some((b) => b.label === keep), `much too short: ${keep} keeps its place`);
  await page.click(`document.querySelector('.activity .act-btn[aria-label="More"]')`, "More");
  await page.waitFor(`document.querySelector(".ctx-menu")`, "More's menu");
  const menu = await page.eval<string[]>(`[...document.querySelectorAll(".ctx-menu .ctx-item")].map((b) => b.textContent.trim())`);
  for (const label of gone) assert.ok(menu.some((m) => m.startsWith(label)), `much too short: ${label} is in More (${menu.join(", ")})`);
  // and one of them opens from there
  await page.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(gone[0])}))`, gone[0]);
  await page.waitFor(`document.querySelector('.activity .act-btn[aria-label="More"]')?.classList.contains("active")`, `More lit while ${gone[0]} is open`);
});

test("a very short window: More stays, the bottom group gives way last, and More's long menu fits the window", { skip: SKIP }, async () => {
  const tall = await shell(await open(1280, 1100));
  for (const height of [300, 250, 200]) {
    const page = await open(1280, height);
    const s = await shell(page), what = `${height} px tall`;
    assert.deepEqual(s.doc, s.inner, `${what}: the page is the window's size`);
    assert.deepEqual(s.over, [], `${what}: nothing over the status bar`);
    assert.equal(s.more, true, `${what}: More is on the rail`);
    for (const b of s.buttons) assert.ok(b.top >= s.rail.top - 0.5 && b.bottom <= s.rail.bottom + 0.5, `${what}: ${b.label} is inside the rail (${b.top}–${b.bottom} in ${s.rail.top}–${s.rail.bottom})`);
    assert.ok(s.buttons.some((b) => b.label === "Terminal"), `${what}: the terminal keeps its button`);
    // every view that left the rail is in More, and the whole menu can be reached inside the window
    const gone = tall.buttons.map((b) => b.label).filter((l) => !s.buttons.some((b) => b.label === l));
    await page.click(`document.querySelector('.activity .act-btn[aria-label="More"]')`, "More");
    await page.waitFor(`document.querySelector(".ctx-menu")?.style.visibility === "visible"`, "More's menu");
    // by keyboard: More hands its menu the focus, and End goes to the last entry, scrolled into the window (More gave the
    // menu no trigger, so its keys never reached the capped list)
    await page.waitFor(`document.querySelector(".ctx-menu")?.contains(document.activeElement)`, "the focus in More's menu");
    await page.press("End");
    const menu = await page.eval<{ items: string[]; top: number; bottom: number; status: number; scrolls: boolean; lastSeen: boolean; lastFocused: boolean }>(`(() => {
      const m = document.querySelector(".ctx-menu"), r = m.getBoundingClientRect(), items = [...m.querySelectorAll(".ctx-item")], status = document.querySelector(".statusbar")?.getBoundingClientRect().top ?? innerHeight;
      const last = items.at(-1).getBoundingClientRect();
      return { items: items.map((b) => b.textContent.trim()), top: r.top, bottom: r.bottom, status, scrolls: m.scrollHeight > m.clientHeight, lastSeen: last.top >= r.top - 0.5 && last.bottom <= r.bottom + 0.5 && last.bottom <= status + 0.5, lastFocused: document.activeElement === items.at(-1) };
    })()`);
    for (const label of gone) assert.ok(menu.items.some((m) => m.startsWith(label)), `${what}: ${label} is in More (${menu.items.join(", ")})`);
    assert.ok(menu.top >= 0 && menu.bottom <= height + 0.5, `${what}: More's menu is inside the window (${menu.top}–${menu.bottom})`);
    // and above the status bar: its top was kept above it, but its height was the window's, so a tall menu ran over it
    assert.ok(menu.bottom <= menu.status + 0.5, `${what}: More's menu ends above the status bar (${menu.bottom} vs ${menu.status})`);
    assert.ok(menu.lastFocused, `${what}: End focuses the menu's last entry`);
    assert.ok(menu.lastSeen, `${what}: End brings the menu's last entry into view${menu.scrolls ? " (the menu scrolls)" : ""}`);
    await page.close();
    pages.splice(pages.indexOf(page), 1);
  }
});

test("a narrow window: the title bar's parts keep to their own room", { skip: SKIP }, async () => {
  // demo mode: a song in the Spotify bar and the wide DEMO badge, the fullest the bar gets
  // and a tablet's sizes with a finger's bigger buttons
  // 1300, 1194, 1101 and 1001 with a song: the widths where a long project name left the least room
  const cases = [...[true, false].flatMap((demo) => [1280, 1100, 1000, 900, 861, 800, 720].map((width) => ({ demo, width, touch: false }))), ...[1300, 1194, 1101, 1001].map((width) => ({ demo: true, width, touch: false })), ...[1376, 1366, 1180, 1112, 1032, 1024, 834, 820, 768, 744].map((width) => ({ demo: true, width, touch: true })),
    // an 11-inch and a mini upright with the small-iPad fit on (laid out 911 and 827 wide): the title bar is the compact
    // shell and keeps its 34px buttons, which its width sums count (they grew to 36 under the fit's own rule)
    ...[820, 744].map((width) => ({ demo: true, width, touch: true, fit: true }))]; // 1376 and 1032: a 13-inch iPad, sideways and upright
  for (const { demo, width, touch, fit } of cases as { demo: boolean; width: number; touch: boolean; fit?: boolean }[]) {
    const page = await open(width, fit ? 1180 : 800, demo, touch, false, !!fit);
    if (demo) { await page.waitFor(`document.querySelector(".sp[data-track]")`, "the demo's song"); await page.settle(); } // (the demo's own program comes after the shell)
    const what = `${width} px${demo ? ", a song playing" : ""}${touch ? ", a touch screen" : ""}${fit ? ", the small-iPad fit on" : ""}`;
    if (fit) {
      assert.equal(await page.eval<number>("innerWidth"), Math.round(width / 0.9), `${what}: laid out a ninth wider`);
      const sizes = await page.eval<string[]>(`[...document.querySelectorAll(".titlebar .icon-btn, .statusbar .icon-btn")].filter((b) => b.getBoundingClientRect().height > 0 && !b.closest(".nb-pop"))
        .map((b) => (b.getAttribute("aria-label") || b.title || b.className) + " " + Math.round(b.getBoundingClientRect().width) + "×" + Math.round(b.getBoundingClientRect().height)).filter((x) => !x.endsWith(" 34×34"))`);
      assert.deepEqual(sizes, [], `${what}: the title bar's and the status bar's buttons keep 34×34`);
    }
    const read = () => page.eval<{ parts: { name: string; left: number; right: number }[]; inner: number; sp: { name: string; left: number; right: number }[]; search: number; searchWords: number; song: number | null; projectCut: number; project: string | null; track: boolean }>(`(() => {
      const r = (el) => { const b = el.getBoundingClientRect(); return { name: String(el.className || el.tagName).split(" ")[0], left: b.left, right: b.right }; };
      const shown = (el) => el.getBoundingClientRect().width > 0 && !el.classList.contains("pj-stripe") && !el.classList.contains("grow");
      const words = document.querySelector(".search-trigger span")?.getBoundingClientRect().width ?? 0;
      return { parts: [...document.querySelectorAll(".titlebar > *")].filter(shown).map(r), inner: innerWidth, sp: [...document.querySelectorAll(".sp, .sp > .sp-now, .sp > .sp-ctrl, .sp > .sp-connect")].map(r),
        search: document.querySelector(".search-trigger").getBoundingClientRect().width, searchWords: words, song: document.querySelector(".sp-now .sp-title")?.getBoundingClientRect().width ?? null,
        projectCut: (() => { const n = document.querySelector(".sp-pick-proj"); return n && n.getBoundingClientRect().width > 0 ? n.scrollWidth - n.clientWidth : 0; })(),
        project: (() => { const n = document.querySelector(".sp-pick-proj"); return n && n.getBoundingClientRect().width > 0 ? n.textContent : null; })(), track: !!document.querySelector(".sp[data-track]") };
    })()`);
    const inPlace = (m: Awaited<ReturnType<typeof read>>, what: string) => {
      for (let i = 0; i < m.parts.length; i++) {
        const p = m.parts[i], next = m.parts[i + 1];
        assert.ok(p.left >= 0 && p.right <= m.inner + 0.5, `${what}: ${p.name} is inside the window (${p.left}–${p.right})`);
        if (next) assert.ok(p.right <= next.left + 0.5, `${what}: ${p.name} ends before ${next.name} starts (${p.right} vs ${next.left})`);
      }
    };
    const held = (m: Awaited<ReturnType<typeof read>>, what: string) => { // the Spotify bar holds what's in it (the buttons ran out of it, over the panel buttons)
      const [bar, ...inside] = m.sp;
      if (bar) for (const p of inside) assert.ok(p.left >= bar.left - 0.5 && p.right <= bar.right + 0.5, `${what}: ${p.name} is inside the Spotify bar (${p.left}–${p.right} in ${bar.left}–${bar.right})`);
    };
    const t = await read();
    inPlace(t, what);
    held(t, what);
    if (demo) { // the rules that make room for a song's name hang on this mark, and the project's name is there to be measured
      assert.ok(t.track, `${what}: the Spotify bar says a song is on`);
      const chipAlone = touch && (fit ? Math.round(width / 0.9) : width) <= 760; // a narrow touch screen (the width it's laid out at): the chip is its space's name alone, as on a phone
      assert.equal(t.project !== null, !chipAlone, `${what}: the project's name is ${chipAlone ? "put away" : "shown"} in the chip`);
    }
    // a project name that fits by itself is shown whole: only a long one is cut short
    assert.ok(t.projectCut <= 0, `${what}: the project's name isn't cut (${t.projectCut} px of it hidden)`);
    // the search box is a box with words in it or its icon, never a sliver
    assert.ok(t.search >= 30 - 0.5, `${what}: the search box keeps a size to click (${t.search} px)`);
    assert.ok(t.searchWords === 0 || t.searchWords >= 40, `${what}: the search box shows its words or none (${t.searchWords} px of them)`);
    // and a song keeps enough of its name to read (on an iPad it was down to one letter, the search box beside it wide)
    if (demo) assert.ok(t.song !== null && t.song >= 48, `${what}: the song's name has room to read (${t.song} px)`);
    if (demo && t.project !== null) { // the fullest bar there is: the same again with a long project name in the chip
      const long = "Lakeside Dental Group website rebuild and booking";
      await page.eval(`document.querySelector(".sp-pick-proj").textContent = ${JSON.stringify(long)}`);
      await page.settle();
      const l = await read(), lwhat = `${what}, a long project name`;
      assert.equal(l.project, long, `${lwhat}: the chip took the long name`);
      assert.ok(l.projectCut > 0, `${lwhat}: it's the long name that's cut short (${l.projectCut} px hidden)`);
      inPlace(l, lwhat);
      held(l, lwhat);
      assert.ok(l.song !== null && l.song >= 40, `${lwhat}: the song's name still has room to read (${l.song} px)`);
    }
    await page.close();
    pages.splice(pages.indexOf(page), 1);
  }
});

// Three notices that stay, opened, in a short window (the second review, 2026-12-05): at 200 px the page column has 140,
// and three rows plus the tabs ran past the status bar with nothing to scroll. Now the opened list is capped to what
// leaves the tabs and the page their room, and scrolls inside the band; a very short window shows one line of it.
test("a short window with three notices opened: a page stays above the status bar, and every notice is reached inside the band", { skip: SKIP, timeout: 120_000 }, async () => {
  let n = 0;
  for (const { width, height, touch } of [{ width: 1280, height: 200, touch: false }, { width: 1280, height: 300, touch: false }, { width: 1280, height: 480, touch: false }, { width: 834, height: 400, touch: true }]) {
    const page = await open(width, height, false, touch, true);
    const what = `${width}×${height}${touch ? ", a finger" : ""}`;
    for (let i = 1; i <= 3; i++) {
      const r = await client(box).post("/os/api/jot", { kind: "remind", text: `Short window check ${++n}`, dueAt: new Date(Date.now() + 300).toISOString() });
      assert.equal(r.status, 200, JSON.stringify(r.data));
      await page.waitFor(`(Number((document.querySelector(".nb-strip")?.innerText.match(/(\\d+) notices/i) ?? [])[1]) || document.querySelectorAll(".nb-strip .nb-banner").length) === ${i}`, `${what}: ${i} notices`, 20_000);
    }
    await page.click(`document.querySelector(".nb-strip .nb-more")`, "the notices' count");
    await page.waitFor(`document.querySelector(".nb-strip .nb-more")?.getAttribute("aria-expanded") === "true"`, `${what}: opened`);
    await page.settle();
    if (process.env.BWOS_SHOTS) { const { writeFileSync } = await import("node:fs"); writeFileSync(join(process.env.BWOS_SHOTS, `short-${width}x${height}-three-opened.png`), await page.shot()); }
    const s = await shell(page);
    assert.deepEqual(s.doc, s.inner, `${what}: the page is the window's size, nothing to scroll to`);
    for (const [sel, bottom] of Object.entries(s.bottoms)) assert.ok(bottom <= s.statusTop + 0.5, `${what}: ${sel} ends at the status bar (${bottom} vs ${s.statusTop})`);
    assert.deepEqual(s.over, [], `${what}: nothing over the status bar`);
    const m = await page.eval<{ center: number; strip: { top: number; bottom: number }; row: number; tabs: { top: number; bottom: number; height: number }; editor: number; reached: string[]; more: boolean }>(`(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const strip = r(".nb-strip"), tabs = { top: strip.bottom, bottom: strip.bottom, height: 0 }, rows = [...document.querySelectorAll(".nb-strip .nb-banner")];
      const reached = rows.map((b, i) => {
        const x = b.querySelector('button[aria-label="Dismiss"]'); x.scrollIntoView({ block: "nearest" });
        const xr = x.getBoundingClientRect(), s2 = document.querySelector(".nb-strip").getBoundingClientRect();
        const hit = document.elementFromPoint(xr.left + xr.width / 2, xr.top + xr.height / 2);
        return (hit === x || x.contains(hit)) && xr.top >= s2.top - 0.5 && xr.bottom <= s2.bottom + 0.5 ? "" : "row " + (i + 1);
      }).filter(Boolean);
      const more = document.querySelector(".nb-strip .nb-more"), mr = more.getBoundingClientRect(), mh = document.elementFromPoint(mr.left + mr.width / 2, mr.top + mr.height / 2);
      return { center: r(".center").height, strip: { top: strip.top, bottom: strip.bottom }, row: rows[0].getBoundingClientRect().height, tabs: { top: tabs.top, bottom: tabs.bottom, height: tabs.height },
        editor: r(".editor").height, reached, more: mh === more || more.contains(mh) };
    })()`);
    assert.ok(m.tabs.top >= m.strip.bottom - 0.5 && m.tabs.bottom <= s.statusTop + 0.5, `${what}: the band ends above the status bar (${JSON.stringify(m.tabs)}, status ${s.statusTop})`);
    const room = Math.min(120, m.center - m.row - m.tabs.height);
    assert.ok(m.editor >= room - 1, `${what}: the page keeps its room (${m.editor} px, wanted ${room})`);
    assert.deepEqual(m.reached, [], `${what}: every notice's Dismiss can be reached inside the band`);
    assert.ok(m.more, `${what}: the count is on screen and on top`);
    await page.close();
    pages.splice(pages.indexOf(page), 1);
  }
});
