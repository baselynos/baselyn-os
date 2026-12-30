// Pages on an iPad (the iPad pass, 2026-12-07; AGENTS.md §5b: a finger's size, buttons that appear on hover, the width
// rule). test/ipad-layout-browser.test.ts walks each kind of page with a finger at every iPad size; this holds what it
// can't see:
// - every control in each of Pages' own menus (a block's, a column's, the filter and sort editors, a select's choices
//   and one choice's name and colour, a date, a new property, the icon picker, a view's, a page's in the tree) is a real
//   36 tall where a finger lands, and the menu is wholly in the window;
// - a table's cells and headings, and a row's properties, are 36 tall too: a finger taps them to edit;
// - what a mouse finds on hover (a block's grip, a row's Open, a day's +, a page's buttons in the tree) is there from
//   the start with a finger, and one tap does it; a block's menu then moves the block and adds a line below it, since a
//   finger can't drag it and has no + beside it;
// - a desktop with a mouse (1440) and a phone (390) measure exactly as they did before.
// The built UI on a throwaway OS, demo mode's made-up workspace (src/lib/demo-pages.ts), in Chrome as a touch iPad.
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
// BWOS_TEST_DIST=<a folder vite built from this checkout>: use it instead of building again (as the layout test does)
const KEEP_DIST = process.env.BWOS_TEST_DIST ?? "";

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null;
before(async () => {
  if (SKIP) return;
  if (KEEP_DIST) dist = KEEP_DIST;
  else {
    dist = mkdtempSync(join(tmpdir(), "bwos-pages-ipad-dist-"));
    const { build } = await import("vite");
    await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  }
  box = await sandbox();
  configure(box, (c) => { c.features = { ...(c.features ?? {}), pages: true }; }); // (Pages starts off)
  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && !KEEP_DIST && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, "Cleanup failed");
});

type Size = { name: string; width: number; height: number; side: boolean; touch: boolean; fit?: boolean };
const IPADS: Size[] = [
  { name: "13-inch upright", width: 1032, height: 1376, side: true, touch: true },
  { name: "13-inch sideways", width: 1376, height: 1032, side: true, touch: true },
  { name: "11-inch upright", width: 820, height: 1180, side: true, touch: true },
  { name: "mini upright", width: 744, height: 1133, side: true, touch: true },
  { name: "mini upright, fit on", width: 744, height: 1133, side: true, touch: true, fit: true },
];
const DESKTOP: Size = { name: "desktop 1440 with a mouse", width: 1440, height: 900, side: true, touch: false };
const PHONE: Size = { name: "phone 390 with a finger", width: 390, height: 844, side: false, touch: true };

const START = "dmstart00001", ASSIGN = "dmassign0001", CLASSES = "dmclasses001";
/** Pages in demo mode at one size, the start page loaded; `id`: a page opened in its tab (as a mention opens it). */
async function openPages(z: Size, id?: string) {
  const page = await chrome!.newPage({ width: z.width, height: z.height }, { mobile: z.touch });
  if (z.touch) await page.touchOnly();
  await page.smallIpadFit(!!z.fit);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.demo = true; v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
  await page.goto(`${box.base}/?view=pages&demo`);
  await page.waitFor(`document.querySelector(".titlebar") && document.querySelector(".pg-home .pg-home-card")`, "Pages' start page", 30_000);
  if (z.width > 700) {
    await page.eval(`(() => { if (document.querySelector(".main").classList.contains("side-hidden") === ${z.side}) document.querySelector('.titlebar button[title*="side panel"]').click(); return true; })()`);
    await page.waitFor(`document.querySelector(".main").classList.contains("side-hidden") === ${!z.side}`, `the side panel ${z.side ? "open" : "closed"}`);
  }
  // (the throwaway OS's own notices slide in over the top: not the page's)
  await page.eval(`document.head.appendChild(Object.assign(document.createElement("style"), { textContent: ".nb-banners { display: none !important; }" })) && true`);
  if (id) {
    await page.eval(`(window.dispatchEvent(new CustomEvent("pg:open", { detail: ${JSON.stringify(id)} })), true)`);
    await page.waitFor(`document.querySelector(".pg-page .pg-blocks, .pg-page .pg-dbv")`, `the page ${id}`, 15_000);
  }
  await page.eval(`document.fonts.ready.then(() => true)`);
  await page.settle();
  return page;
}
const js = (s: string) => JSON.stringify(s);
const first = (s: string) => `document.querySelector(${js(s)})`;
const byText = (s: string, text: string) => `[...document.querySelectorAll(${js(s)})].find((x) => x.innerText.includes(${js(text)}))`;
/** Something pressed: a finger's tap, or el.click() for a control that opens a menu (a menu's own tests measure it). */
async function act(page: Page, expr: string, done: string, what: string) {
  const ok = await page.eval<boolean>(`(() => { const el = ${expr}; if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); return true; })()`);
  assert.ok(ok, `nothing to press: ${what}`);
  await page.waitFor(done, what);
  await page.settle();
}

// ---- a finger's size, measured where it lands (as fingerSize in test/ipad-layout-browser.test.ts) ----
// (els: an expression for the list of controls to measure; each is scrolled to the middle of its scroller, then what
// the browser hits at its middle and 2px inside the top and bottom of its 36px must be the control itself)
const FINGER = (els: string) => `(() => {
  const name = (el) => { if (!el) return "nothing"; let s = el.tagName.toLowerCase(); const c = typeof el.className === "string" ? el.className.trim() : ""; if (c) s += "." + c.split(/\\s+/).slice(0, 2).join("."); const t = (el.innerText || el.ariaLabel || el.title || "").trim().replace(/\\s+/g, " ").slice(0, 30); return t ? s + ' "' + t + '"' : s; };
  const shown = (el) => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
  const claim = (el) => Math.max(el.getBoundingClientRect().height, ...["::before", "::after"].map((ps) => { const cs = getComputedStyle(el, ps); return cs.content !== "none" && cs.position === "absolute" ? parseFloat(cs.height) || 0 : 0; }));
  const all = (${els}).filter(shown), out = [], seen = new Set();
  const say = (el, why) => { const k = name(el).replace(/ ".*/, "") + why.replace(/[0-9]+/g, ""); if (!seen.has(k)) { seen.add(k); out.push(why + ": " + name(el)); } };
  if (!all.length) out.push("nothing to measure");
  for (const el of all) {
    const h = claim(el);
    if (h < 35.5) { say(el, "under 36 at " + Math.round(h)); continue; }
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const r = el.getBoundingClientRect(), mid = (r.top + r.bottom) / 2, x = Math.min(Math.max((r.left + r.right) / 2, 1), innerWidth - 1);
    for (const [where, y] of [["middle", mid], ["top", mid - Math.min(h, 36) / 2 + 2], ["bottom", mid + Math.min(h, 36) / 2 - 2]]) {
      const at = document.elementFromPoint(x, y);
      if (at && (at === el || el.contains(at))) continue;
      say(el, "its " + where + " goes to " + name(at) + " (" + Math.round(h) + " tall)");
    }
  }
  return out;
})()`;
const CONTROLS = "button, select, textarea, input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), a[href], [role=button], [role=tab], [role=option], [role=checkbox]";
/** The menu opened last (Pages' popovers): every control in it a finger's size, and the menu wholly in the window. */
const MENU = `(() => {
  const pop = [...document.querySelectorAll(".pg-pop")].at(-1);
  if (!pop) return ["no menu open"];
  const r = pop.getBoundingClientRect(), out = [];
  if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out.push("the menu runs out of the window (" + [r.left, r.top, r.right, r.bottom].map(Math.round).join(", ") + " in " + innerWidth + "×" + innerHeight + ")");
  return out.concat(${FINGER(`[...pop.querySelectorAll(${js(CONTROLS)})]`)});
})()`;

// Each of Pages' menus: how it's opened (from a page opened in its tab), and what says it's open
type Menu = { name: string; page: string; steps: [string, string][] };
const MENUS: Menu[] = [
  { name: "a block's menu (its grip)", page: START, steps: [[`document.querySelectorAll(".pg-page .pg-grip")[2]`, `document.querySelector(".pg-pop .pg-list-i")`]] },
  { name: "a column's menu", page: ASSIGN, steps: [[`document.querySelectorAll(".pg-page .pg-table thead th")[1]`, `document.querySelector(".pg-pop .pg-list-i")`]] },
  { name: "the filter editor, with a filter in it", page: ASSIGN, steps: [[byText(".pg-db-tools .btn", "Filter"), first(".pg-pop .pg-rules")], [byText(".pg-pop .btn", "Add a filter"), first(".pg-pop .pg-rule")]] },
  { name: "the sort editor", page: ASSIGN, steps: [[byText(".pg-db-tools .btn", "Sort"), first(".pg-pop .pg-rule")]] },
  // Status's column menu → Filter by this puts a chip over the rows; the chip opens its choices as tick boxes
  { name: "a filter chip's choices", page: ASSIGN, steps: [[byText(".pg-page .pg-table thead th", "Status"), first(".pg-pop .pg-list-i")], [byText(".pg-pop .pg-list-i", "Filter by this"), first(".pg-page .pg-chip:not(.add)")],
    [first(".pg-page .pg-chip:not(.add)"), first(".pg-pop .pg-tick")]] },
  { name: "a status's choices", page: ASSIGN, steps: [[first(".pg-page td.t-status"), first(".pg-pop .pg-pick-head")]] },
  { name: "one choice's name and colour", page: ASSIGN, steps: [[first(".pg-page td.t-status"), first(".pg-pop .pg-pop-foot button.pg-opt")], [first(".pg-pop .pg-pop-foot button.pg-opt"), first(".pg-pop.pg-opt-edit .pg-colors")]] },
  { name: "a date", page: ASSIGN, steps: [[first(".pg-page td.t-date"), first(".pg-pop .pg-date-pop")]] },
  { name: "a row linked from another database", page: ASSIGN, steps: [[first(".pg-page td.t-relation"), first(".pg-pop .pg-pick-head")]] },
  { name: "a new property", page: ASSIGN, steps: [[first(".pg-page .pg-th-add .icon-btn"), first(".pg-pop .pg-type")]] },
  // (the toolbar keeps Search, Filter, New and a sort that's on; the rest is behind its ⋯)
  { name: "the properties shown", page: ASSIGN, steps: [[first(".pg-db-tools .pg-db-more button"), byText(".ctx-menu .ctx-item", "Properties")], [byText(".ctx-menu .ctx-item", "Properties"), first(".pg-pop .pg-list-i")]] },
  { name: "the icon picker", page: START, steps: [[first(".pg-page .pg-head .pg-icon"), first(".pg-pop .pg-emoji-grid button")]] },
  { name: "a view's menu (its tab, tapped again)", page: ASSIGN, steps: [[first(".pg-page .pg-view-tab.on"), first(".pg-pop .pg-list-i")]] },
  { name: "a new view", page: ASSIGN, steps: [[first(".pg-page .pg-views > .icon-btn"), first(".pg-pop .pg-list-i")]] },
  { name: "a page's menu in the tree", page: START, steps: [[`document.querySelector(".pg-tree-row .pg-tree-acts .icon-btn")`, `document.querySelector(".pg-pop .pg-list-i")`]] },
];

test("Pages' menus on an iPad (a finger, 744 to 1376 wide, the fit on at 744): every control in each a real 36 tall where it lands, the menu wholly in the window", { skip: SKIP, timeout: 900_000 }, async () => {
  const bad: string[] = [];
  for (const z of IPADS) for (const m of MENUS) {
    const page = await openPages(z, m.page);
    try {
      for (const [expr, done] of m.steps) await act(page, expr, done, `${z.name}, ${m.name}`);
      for (const p of await page.eval<string[]>(MENU)) bad.push(`${z.name}, ${m.name}: ${p}`);
    } finally { await page.close(); }
  }
  assert.deepEqual(bad, []);
});

// what a finger taps to edit in a database: each cell (the row's name too), each heading (a column's menu), each of a
// row's properties in the peek: 36 tall, and a tap anywhere in it is that cell's
const CELLS = `[...document.querySelectorAll(".pg-page .pg-table td.pg-td, .pg-page .pg-table td.pg-td-title .pg-row-name, .pg-page .pg-table thead th, .pg-peek .pg-prop-v.edit")]`;
test("Pages' table cells, headings and a row's properties on an iPad (a finger): each a real 36 tall where it lands", { skip: SKIP, timeout: 300_000 }, async () => {
  const bad: string[] = [];
  for (const z of IPADS) {
    const page = await openPages(z, ASSIGN);
    try {
      await page.waitFor(`document.querySelectorAll(".pg-page .pg-table tbody tr").length >= 8`, "the rows");
      for (const p of await page.eval<string[]>(FINGER(CELLS))) bad.push(`${z.name}, the table: ${p}`);
      await act(page, first(".pg-page .pg-open"), `document.querySelector(".pg-peek .pg-prop-v.edit") && !document.querySelector(".pg-peek").getAnimations().length`, "a row opened beside the table");
      for (const p of await page.eval<string[]>(FINGER(`[...document.querySelectorAll(".pg-peek .pg-prop-v.edit")]`))) bad.push(`${z.name}, the row's properties: ${p}`);
    } finally { await page.close(); }
  }
  assert.deepEqual(bad, []);
});

// what shows on hover, shown with a finger from the start (and opaque enough to see), and still inside the page
const REVEALS: [string, string, string][] = [
  [START, ".pg-page .pg-blk > .pg-handle", "a block's grip"],
  [ASSIGN, ".pg-page .pg-table .pg-open", "a row's Open"],
  [START, ".pg-tree-row .pg-tree-acts", "a page's buttons in the tree"],
];
const SEEN = (s: string) => `(() => {
  const all = [...document.querySelectorAll(${js(s)})], c = document.querySelector(".center").getBoundingClientRect(), side = document.querySelector(".side")?.getBoundingClientRect();
  if (!all.length) return ["none on the page"];
  const out = [];
  for (const el of all) {
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    if (cs.display === "none" || !r.width) { out.push("not shown (display " + cs.display + ")"); break; }
    if (parseFloat(cs.opacity) < 0.5) { out.push("see-through until hovered (opacity " + cs.opacity + ")"); break; }
    const box = el.closest(".side") ? side : c;
    if (r.left < box.left - 1 || r.right > box.right + 1) { out.push("outside its panel (" + Math.round(r.left) + " to " + Math.round(r.right) + ", the panel " + Math.round(box.left) + " to " + Math.round(box.right) + ")"); break; }
  }
  return out;
})()`;
test("Pages with a finger (744 to 1376 wide): what a mouse finds on hover is there from the start, and one tap on a block's grip opens its menu, with Move up, Move down and Add a line below", { skip: SKIP, timeout: 300_000 }, async () => {
  const bad: string[] = [];
  for (const z of IPADS) {
    for (const [id, s, what] of REVEALS) {
      const page = await openPages(z, id);
      try { for (const p of await page.eval<string[]>(SEEN(s))) bad.push(`${z.name}, ${what}: ${p}`); } finally { await page.close(); }
    }
    // a day's + in a calendar
    const cal = await openPages(z, ASSIGN);
    try {
      await act(cal, byText(".pg-page .pg-view-tab", "Calendar"), first(".pg-page .pg-cal .pg-day-add"), "the calendar");
      for (const p of await cal.eval<string[]>(SEEN(".pg-page .pg-cal .pg-day-add"))) bad.push(`${z.name}, a day's +: ${p}`);
    } finally { await cal.close(); }
    // one real tap on the third block's grip: its menu, with what a finger can't do by dragging or by the + a mouse sees
    const page = await openPages(z, START);
    try {
      const items = await page.tap(`document.querySelectorAll(".pg-page .pg-grip")[2]`, "a block's grip")
        .then(() => page.waitFor<string[]>(`(() => { const l = [...document.querySelectorAll(".pg-pop .pg-list-i b")].map((b) => b.textContent); return l.length ? l : false; })()`, "a block's menu", 3000))
        .catch(() => null);
      if (!items) { bad.push(`${z.name}: one tap on a block's grip doesn't open its menu`); continue; }
      for (const want of ["Add a line below", "Move up", "Move down"]) if (!(items || []).includes(want)) bad.push(`${z.name}, a block's menu: no ${want} (${(items || []).join(", ")})`);
      if (await page.eval<boolean>(`document.querySelectorAll(".pg-page .pg-grip")[2].draggable`)) bad.push(`${z.name}: a block's grip is draggable with a finger (Safari lifts it instead of opening its menu)`);
    } finally { await page.close(); }
  }
  assert.deepEqual(bad, []);
});

test("Pages with a finger: a block's menu moves it up and down and adds a line under it, and the page shows it (an 11-inch upright)", { skip: SKIP }, async () => {
  const page = await openPages(IPADS[2], "dmthumbs0001"); // (the study plan: a line, three numbered steps, a to-do)
  try {
    const lines = () => page.eval<string[]>(`[...document.querySelectorAll(".pg-page .pg-blocks > .pg-blk")].map((b) => b.querySelector(".pg-txt")?.textContent ?? b.className)`);
    const was = await lines();
    const menu = async (i: number, item: string) => {
      await page.tap(`document.querySelectorAll(".pg-page .pg-blocks > .pg-blk > .pg-handle .pg-grip")[${i}]`, `block ${i}'s grip`);
      await page.waitFor(byText(".pg-pop .pg-list-i", item), `${item} in block ${i}'s menu`);
      await page.tap(byText(".pg-pop .pg-list-i", item), item);
      await page.waitFor(`!document.querySelector(".pg-pop")`, "the menu closed");
      await page.settle();
    };
    await menu(2, "Move up");
    assert.deepEqual(await lines(), [was[0], was[2], was[1], ...was.slice(3)], "Move up");
    await menu(1, "Move down");
    assert.deepEqual(await lines(), was, "Move down puts it back");
    await menu(0, "Add a line below");
    const now = await lines();
    assert.equal(now.length, was.length + 1, "a line added");
    assert.deepEqual([now[0], ...now.slice(2)], was, "under the first block");
    assert.equal(now[1], "", "an empty line");
  } finally { await page.close(); }
});

// ---- a mouse and a phone, exactly as before ----
// Heights (and a few widths) of what this pass changes for a finger, measured on the code before it: a desktop with a
// mouse and a phone must come out the same to the pixel.
// ---- a thin control's tap area is its own (the review of this pass, 2026-12-07) ----
// The first hit areas were 36 wide too, so a tap on the start of a toggle's words closed it, and one on a page's icon in
// the tree opened the row's arrow; a linked row's chip, 20 tall with a 36 hit area, reached out of its property into the
// one above when its chips wrapped; a card's linked name (a plain chip, no button) lost its cut and ran out of the chip;
// and a picked choice's remove was 34.
const BESIDE = `(() => {
  const out = [], name = (el) => !el ? "nothing" : el.tagName.toLowerCase() + (typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : "");
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
  for (const [sel, least] of [[".pg-page .pg-tog", 1], [".pg-page .pg-check", 1], [".pg-tree-row .pg-tw", 1]]) {
    const all = [...document.querySelectorAll(sel)].filter(shown);
    if (all.length < least) { out.push("none to measure: " + sel); continue; }
    for (const el of all) {
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      const r = el.getBoundingClientRect(), mid = (r.top + r.bottom) / 2;
      for (const y of [mid - 14, mid, mid + 14]) {
        const at = document.elementFromPoint(r.right + 3, y);
        if (at && (at === el || el.contains(at))) { out.push("a tap 3px to the right of " + name(el) + " is its own"); break; }
      }
    }
  }
  return out;
})()`;
const CHIPS = `(() => {
  const chips = [...document.querySelectorAll(".pg-peek .pg-prop-v button.pg-rel")], out = [];
  if (chips.length < 2) return ["no linked rows to measure (" + chips.length + ")"];
  // (told apart below: on a mini the row takes the whole window and its three fit on one line)
  if (new Set(chips.map((c) => Math.round(c.getBoundingClientRect().top))).size > 1) out.push("wrapped");
  for (const c of chips) {
    const r = c.getBoundingClientRect(), mid = (r.top + r.bottom) / 2, p = c.closest(".pg-prop").getBoundingClientRect();
    if (mid - 18 < p.top - 0.5 || mid + 18 > p.bottom + 0.5) out.push("a linked row's 36 runs out of its property by " + Math.round(Math.max(p.top - (mid - 18), mid + 18 - p.bottom)) + "px: " + c.innerText.trim());
  }
  return out;
})()`;
const PLAIN_CHIP = `(() => {
  // a card's linked row, as a board draws it: a plain chip in a card (made up here: the sample boards show none)
  const card = Object.assign(document.createElement("div"), { className: "pg-card", id: "made-up-card" });
  card.style.width = "200px";
  card.innerHTML = '<span class="pg-card-props"><span class="pg-tags"><span class="pg-rel">📄 A made-up linked row with a very long name that cannot fit in the card it sits on</span></span></span>';
  document.querySelector(".pg-page").appendChild(card);
  const chip = card.querySelector(".pg-rel"), cs = getComputedStyle(chip), c = card.getBoundingClientRect(), r = chip.getBoundingClientRect();
  const out = [];
  if (cs.overflowX !== "hidden") out.push("a card's linked name isn't cut (overflow " + cs.overflowX + ")");
  if (r.right > c.right + 1) out.push("a card's linked row runs " + Math.round(r.right - c.right) + "px out of its card");
  card.remove();
  return out;
})()`;
const PICKED = `(() => {
  // a picked choice in its editor, with its remove (made up here: the samples have no field that takes several)
  const pop = Object.assign(document.createElement("div"), { className: "pg-pop", id: "made-up-pick" });
  pop.style.cssText = "position: fixed; left: 40px; top: 200px;";
  pop.innerHTML = '<div class="pg-pick-head"><span class="pg-tags"><span class="pg-tag c-blue">Made-up choice<button type="button" aria-label="Remove">×</button></span></span></div>';
  document.body.appendChild(pop);
  const h = pop.querySelector("button").getBoundingClientRect().height;
  pop.remove();
  return h < 35.5 ? ["a picked choice's remove is " + Math.round(h) + " tall"] : [];
})()`;
test("Pages with a finger: a thin control's tap area is its own: not the words beside a toggle, a to-do's box or a tree's arrow, not the property above a linked row, a card's linked name still cut, a picked choice's remove 36", { skip: SKIP, timeout: 300_000 }, async () => {
  const bad: string[] = [];
  let wrapped = 0;
  for (const z of IPADS) {
    let page = await openPages(z, START);
    try {
      // the tree's Fall term opened, so a row with an arrow has its icon right beside it
      await page.eval(`(() => { const r = [...document.querySelectorAll(".pg-tree-row")].find((x) => x.innerText.includes("Fall term")); if (r && !r.querySelector(".pg-tw.open")) r.querySelector(".pg-tw").click(); return true; })()`);
      await page.settle();
      for (const p of await page.eval<string[]>(BESIDE)) bad.push(`${z.name}: ${p}`);
      for (const p of await page.eval<string[]>(PLAIN_CHIP)) bad.push(`${z.name}: ${p}`);
      for (const p of await page.eval<string[]>(PICKED)) bad.push(`${z.name}: ${p}`);
    } finally { await page.close(); }
    // a class's row beside Classes: its Assignments (the rows that link to it) wrap onto several lines
    page = await openPages(z, CLASSES);
    try {
      await act(page, first(".pg-page .pg-open"), `document.querySelector(".pg-peek .pg-prop-v button.pg-rel") && !document.querySelector(".pg-peek").getAnimations().length`, "a class opened beside Classes");
      for (const p of await page.eval<string[]>(CHIPS)) if (p === "wrapped") wrapped++; else bad.push(`${z.name}: ${p}`);
    } finally { await page.close(); }
  }
  assert.ok(wrapped >= 3, `a class's linked rows wrapped onto a second line at ${wrapped} of ${IPADS.length} sizes: too few to say anything`);
  assert.deepEqual(bad, []);
});

const SNAP = `(() => {
  const h = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return r.width || r.height ? Math.round(r.height * 10) / 10 : 0; };
  const w = (s) => { const el = document.querySelector(s); return el ? Math.round(el.getBoundingClientRect().width * 10) / 10 : null; };
  const o = (s) => { const el = document.querySelector(s); return el ? getComputedStyle(el).opacity + " " + getComputedStyle(el).display : null; };
  const out = {};
  for (const s of [".pg-page .pg-crumbs button", ".pg-page .pg-crumbs", ".pg-page .pg-blk.t-text", ".pg-page .pg-blk.t-h2", ".pg-page .pg-blk.t-todo", ".pg-page .pg-blk.t-bullet", ".pg-page .pg-blk.t-callout", ".pg-page .pg-blk.t-toggle",
    ".pg-page .pg-blk.t-quote", ".pg-page .pg-blk.t-divider", ".pg-page .pg-blk.t-pagelink", ".pg-page .pg-check", ".pg-page .pg-tog", ".pg-page .pg-callout-ic", ".pg-page .pg-pagelink", ".pg-page .pg-handle", ".pg-page .pg-grip",
    ".pg-page .pg-view-tab", ".pg-page .pg-views", ".pg-page .pg-db-bar", ".pg-page .pg-table thead th", ".pg-page .pg-table tbody tr", ".pg-page td.pg-td", ".pg-page .pg-row-name", ".pg-page .pg-open", ".pg-page .pg-rel",
    ".pg-page .pg-add-row", ".pg-page .pg-cal .pg-day", ".pg-page .pg-ev", ".pg-page .pg-day-add", ".pg-page .pg-chip", ".pg-tw", ".pg-tree-row", ".pg-peek .pg-prop", ".pg-peek .pg-prop-v", ".pg-peek .pg-add-prop", ".pg-pop .pg-list-i"]) {
    const v = h(s); if (v !== null) out["h " + s] = v;
  }
  for (const s of [".pg-page .pg-views", ".pg-page .pg-db-tools", ".pg-page .pg-handle", ".pg-page .pg-blocks", ".pg-peek"]) { const v = w(s); if (v !== null) out["w " + s] = v; }
  for (const s of [".pg-page .pg-handle", ".pg-page .pg-open", ".pg-page .pg-day-add"]) { const v = o(s); if (v !== null) out["o " + s] = v; }
  // a database's title has its icon in it, an emoji as tall as the machine's own emoji font draws it (31 on a Mac, 25
  // on the suite's Linux box: the whole suite failed on that, 2026-12-07), so what's held is the rule this pass could
  // have touched, not the height it comes out at
  { const el = document.querySelector(".pg-page .pg-db-title"); if (el) out["min-height .pg-page .pg-db-title"] = getComputedStyle(el).minHeight; }
  // a block's + and grip stand beside its words: never over them (they'd take the click on the first letter), never cut off
  // at the page's or the opened row's left edge
  { const all = [...document.querySelectorAll(".pg-handle")].map((el) => [el, el.getBoundingClientRect()]).filter(([, r]) => r.width);
    const most = (f) => Math.round(Math.max(0, ...all.map(f)) * 10) / 10;
    out["px over their words, .pg-handle"] = most(([el, r]) => r.right - el.parentElement.getBoundingClientRect().left);
    // (a database's view tabs and its tools: how much of the row slides out of sight)
    for (const s of [".pg-views", ".pg-db-tools"]) { const l = [...document.querySelectorAll(".pg-page " + s)]; if (l.length) out["px cut off, " + s] = Math.max(...l.map((x) => x.scrollWidth - x.clientWidth)); }
    out["px cut off, .pg-handle"] = most(([el, r]) => el.closest(".pg-peek, .center").getBoundingClientRect().left - r.left); }
  return out;
})()`;
const SCENES: [string, string, string[]][] = [
  ["a page of blocks", START, []],
  ["a table", ASSIGN, []],
  ["a calendar", ASSIGN, [byText(".pg-page .pg-view-tab", "Calendar"), first(".pg-page .pg-cal .pg-ev")]],
  ["a page with databases in it", "dmfallterm01", []],
  ["a row opened beside its table", ASSIGN, [first(".pg-page .pg-open"), `document.querySelector(".pg-peek .pg-prop") && !document.querySelector(".pg-peek").getAnimations().length`]],
  ["a block's menu", START, [`document.querySelectorAll(".pg-page .pg-grip")[2]`, first(".pg-pop .pg-list-i")]],
];
async function snap(z: Size) {
  const all: Record<string, Record<string, unknown>> = {};
  for (const [name, id, step] of SCENES) {
    const page = await openPages(z, id);
    try {
      if (step.length) await act(page, step[0], step[1], `${z.name}, ${name}`);
      all[name] = await page.eval<Record<string, unknown>>(SNAP);
    } finally { await page.close(); }
  }
  return all;
}
// (measured first on the code before the iPad pass; measured again on 2026-12-25, when the whole OS took the clean look
// and its one spacing and type scale. What moved, each on purpose: 6, 7 and 10 of padding are 4, 8 or 12 and words of 12.5
// are 13, so a line is 32 (was 30), a table's row 39.8 (37), its heading 35.3 (32.6), a menu's entry 46 (42); a row in the
// tree is every side panel's 32 (26); an icon button is 28 (24), so a block's + and grip are 56 wide (48) and stand 56 out,
// and an opened row gives them 56 on its left (its page is 16 narrower); a database's tools past Search, Filter and New are
// behind ⋯, so its tabs and tools share one line on a desktop inside a page too (the bar 28, was 62.8) and take one line
// each on a phone (86, was 118). The tabs may never be cut for it: "px cut off".)
const DESKTOP_WAS: Record<string, Record<string, unknown>> = {
  "a page of blocks": {"h .pg-page .pg-crumbs": 22, "h .pg-page .pg-blk.t-h2": 53.7, "h .pg-page .pg-blk.t-todo": 32, "h .pg-page .pg-blk.t-bullet": 64, "h .pg-page .pg-blk.t-callout": 64, "h .pg-page .pg-blk.t-toggle": 32, "h .pg-page .pg-blk.t-quote": 35.2, "h .pg-page .pg-blk.t-divider": 33, "h .pg-page .pg-blk.t-pagelink": 28.3, "h .pg-page .pg-check": 18, "h .pg-page .pg-tog": 22, "h .pg-page .pg-callout-ic": 28, "h .pg-page .pg-pagelink": 28.3, "h .pg-page .pg-handle": 28, "h .pg-page .pg-grip": 28, "h .pg-tw": 18, "h .pg-tree-row": 32, "w .pg-page .pg-handle": 56, "w .pg-page .pg-blocks": 748, "o .pg-page .pg-handle": "0 flex", "px over their words, .pg-handle": 0, "px cut off, .pg-handle": 0},
  "a table": {"h .pg-page .pg-crumbs button": 22.8, "h .pg-page .pg-crumbs": 22.8, "h .pg-page .pg-view-tab": 28, "h .pg-page .pg-views": 28, "h .pg-page .pg-db-bar": 28, "h .pg-page .pg-table thead th": 35.3, "h .pg-page .pg-table tbody tr": 39.8, "h .pg-page td.pg-td": 39.8, "h .pg-page .pg-row-name": 20.3, "h .pg-page .pg-open": 20, "h .pg-page .pg-rel": 18.8, "h .pg-page .pg-add-row": 34.8, "h .pg-tw": 18, "h .pg-tree-row": 32, "w .pg-page .pg-views": 652.3, "w .pg-page .pg-db-tools": 345.7, "o .pg-page .pg-open": "0 block", "px over their words, .pg-handle": 0, "px cut off, .pg-views": 0, "px cut off, .pg-db-tools": 0, "px cut off, .pg-handle": 0},
  "a calendar": {"h .pg-page .pg-crumbs button": 22.8, "h .pg-page .pg-crumbs": 22.8, "h .pg-page .pg-view-tab": 28, "h .pg-page .pg-views": 28, "h .pg-page .pg-db-bar": 28, "h .pg-page .pg-cal .pg-day": 104, "h .pg-page .pg-ev": 21.4, "h .pg-page .pg-day-add": 20, "h .pg-tw": 18, "h .pg-tree-row": 32, "w .pg-page .pg-views": 706.3, "w .pg-page .pg-db-tools": 291.8, "o .pg-page .pg-day-add": "0 grid", "px over their words, .pg-handle": 0, "px cut off, .pg-views": 0, "px cut off, .pg-db-tools": 0, "px cut off, .pg-handle": 0},
  "a page with databases in it": {"h .pg-page .pg-crumbs": 22, "h .pg-page .pg-blk.t-h2": 53.7, "h .pg-page .pg-blk.t-callout": 64, "h .pg-page .pg-callout-ic": 28, "h .pg-page .pg-pagelink": 28.3, "h .pg-page .pg-handle": 28, "h .pg-page .pg-grip": 28, "h .pg-page .pg-view-tab": 28, "h .pg-page .pg-views": 28, "h .pg-page .pg-db-bar": 28, "h .pg-page .pg-table thead th": 35.3, "h .pg-page .pg-table tbody tr": 39.8, "h .pg-page td.pg-td": 39.8, "h .pg-page .pg-row-name": 20.3, "h .pg-page .pg-open": 20, "h .pg-page .pg-rel": 18.8, "h .pg-page .pg-add-row": 34.8, "h .pg-tw": 18, "h .pg-tree-row": 32, "w .pg-page .pg-views": 394.3, "w .pg-page .pg-db-tools": 345.7, "w .pg-page .pg-handle": 56, "w .pg-page .pg-blocks": 748, "o .pg-page .pg-handle": "0 flex", "o .pg-page .pg-open": "0 block", "min-height .pg-page .pg-db-title": "0px", "px over their words, .pg-handle": 0, "px cut off, .pg-views": 0, "px cut off, .pg-db-tools": 0, "px cut off, .pg-handle": 0},
  "a row opened beside its table": {"h .pg-page .pg-crumbs button": 22.8, "h .pg-page .pg-crumbs": 22.8, "h .pg-page .pg-blk.t-text": 32, "h .pg-page .pg-handle": 28, "h .pg-page .pg-grip": 28, "h .pg-page .pg-view-tab": 28, "h .pg-page .pg-views": 28, "h .pg-page .pg-db-bar": 28, "h .pg-page .pg-table thead th": 35.3, "h .pg-page .pg-table tbody tr": 39.8, "h .pg-page td.pg-td": 39.8, "h .pg-page .pg-row-name": 20.3, "h .pg-page .pg-open": 20, "h .pg-page .pg-rel": 18.8, "h .pg-page .pg-add-row": 34.8, "h .pg-tw": 18, "h .pg-tree-row": 32, "h .pg-peek .pg-prop": 36.3, "h .pg-peek .pg-prop-v": 34.8, "h .pg-peek .pg-add-prop": 34.8, "w .pg-page .pg-views": 652.3, "w .pg-page .pg-db-tools": 345.7, "w .pg-page .pg-handle": 56, "w .pg-page .pg-blocks": 543, "w .pg-peek": 640, "o .pg-page .pg-handle": "0 flex", "o .pg-page .pg-open": "0 block", "px over their words, .pg-handle": 0, "px cut off, .pg-views": 0, "px cut off, .pg-db-tools": 0, "px cut off, .pg-handle": 0},
  "a block's menu": {"h .pg-page .pg-crumbs": 22, "h .pg-page .pg-blk.t-h2": 53.7, "h .pg-page .pg-blk.t-todo": 32, "h .pg-page .pg-blk.t-bullet": 64, "h .pg-page .pg-blk.t-callout": 64, "h .pg-page .pg-blk.t-toggle": 32, "h .pg-page .pg-blk.t-quote": 35.2, "h .pg-page .pg-blk.t-divider": 33, "h .pg-page .pg-blk.t-pagelink": 28.3, "h .pg-page .pg-check": 18, "h .pg-page .pg-tog": 22, "h .pg-page .pg-callout-ic": 28, "h .pg-page .pg-pagelink": 28.3, "h .pg-page .pg-handle": 28, "h .pg-page .pg-grip": 28, "h .pg-tw": 18, "h .pg-tree-row": 32, "h .pg-pop .pg-list-i": 46, "w .pg-page .pg-handle": 56, "w .pg-page .pg-blocks": 748, "o .pg-page .pg-handle": "0 flex", "px over their words, .pg-handle": 0, "px cut off, .pg-handle": 0},
};
const PHONE_WAS: Record<string, Record<string, unknown>> = {
  "a page of blocks": {"h .pg-page .pg-crumbs": 22, "h .pg-page .pg-blk.t-h2": 53.7, "h .pg-page .pg-blk.t-todo": 56, "h .pg-page .pg-blk.t-bullet": 112, "h .pg-page .pg-blk.t-callout": 112, "h .pg-page .pg-blk.t-toggle": 32, "h .pg-page .pg-blk.t-quote": 35.2, "h .pg-page .pg-blk.t-divider": 33, "h .pg-page .pg-blk.t-pagelink": 28.3, "h .pg-page .pg-check": 18, "h .pg-page .pg-tog": 22, "h .pg-page .pg-callout-ic": 28, "h .pg-page .pg-pagelink": 28.3, "h .pg-page .pg-handle": 0, "h .pg-page .pg-grip": 0, "h .pg-tw": 0, "h .pg-tree-row": 0, "w .pg-page .pg-handle": 0, "w .pg-page .pg-blocks": 348, "o .pg-page .pg-handle": "0 none", "px over their words, .pg-handle": 0, "px cut off, .pg-handle": 0},
  "a table": {"h .pg-page .pg-crumbs button": 22.8, "h .pg-page .pg-crumbs": 22.8, "h .pg-page .pg-view-tab": 28, "h .pg-page .pg-views": 34, "h .pg-page .pg-db-bar": 86, "h .pg-page .pg-table thead th": 35.3, "h .pg-page .pg-table tbody tr": 39.8, "h .pg-page td.pg-td": 39.8, "h .pg-page .pg-row-name": 20.3, "h .pg-page .pg-open": 20, "h .pg-page .pg-rel": 18.8, "h .pg-page .pg-add-row": 34.8, "h .pg-tw": 0, "h .pg-tree-row": 0, "w .pg-page .pg-views": 348, "w .pg-page .pg-db-tools": 348, "o .pg-page .pg-open": "1 block", "px over their words, .pg-handle": 0, "px cut off, .pg-views": 0, "px cut off, .pg-db-tools": 0, "px cut off, .pg-handle": 0},
  "a calendar": {"h .pg-page .pg-crumbs button": 22.8, "h .pg-page .pg-crumbs": 22.8, "h .pg-page .pg-view-tab": 28, "h .pg-page .pg-views": 34, "h .pg-page .pg-db-bar": 86, "h .pg-page .pg-cal .pg-day": 64, "h .pg-page .pg-ev": 19.4, "h .pg-page .pg-day-add": 20, "h .pg-tw": 0, "h .pg-tree-row": 0, "w .pg-page .pg-views": 348, "w .pg-page .pg-db-tools": 348, "o .pg-page .pg-day-add": "1 grid", "px over their words, .pg-handle": 0, "px cut off, .pg-views": 0, "px cut off, .pg-db-tools": 0, "px cut off, .pg-handle": 0},
  "a page with databases in it": {"h .pg-page .pg-crumbs": 22, "h .pg-page .pg-blk.t-h2": 53.7, "h .pg-page .pg-blk.t-callout": 88, "h .pg-page .pg-callout-ic": 28, "h .pg-page .pg-pagelink": 28.3, "h .pg-page .pg-handle": 0, "h .pg-page .pg-grip": 0, "h .pg-page .pg-view-tab": 28, "h .pg-page .pg-views": 34, "h .pg-page .pg-db-bar": 86, "h .pg-page .pg-table thead th": 35.3, "h .pg-page .pg-table tbody tr": 39.8, "h .pg-page td.pg-td": 39.8, "h .pg-page .pg-row-name": 20.3, "h .pg-page .pg-open": 20, "h .pg-page .pg-rel": 18.8, "h .pg-page .pg-add-row": 34.8, "h .pg-tw": 0, "h .pg-tree-row": 0, "w .pg-page .pg-views": 348, "w .pg-page .pg-db-tools": 348, "w .pg-page .pg-handle": 0, "w .pg-page .pg-blocks": 348, "o .pg-page .pg-handle": "0 none", "o .pg-page .pg-open": "1 block", "min-height .pg-page .pg-db-title": "0px", "px over their words, .pg-handle": 0, "px cut off, .pg-views": 0, "px cut off, .pg-db-tools": 0, "px cut off, .pg-handle": 0},
  "a row opened beside its table": {"h .pg-page .pg-crumbs button": 22.8, "h .pg-page .pg-crumbs": 22.8, "h .pg-page .pg-blk.t-text": 32, "h .pg-page .pg-handle": 0, "h .pg-page .pg-grip": 0, "h .pg-page .pg-view-tab": 28, "h .pg-page .pg-views": 34, "h .pg-page .pg-db-bar": 86, "h .pg-page .pg-table thead th": 35.3, "h .pg-page .pg-table tbody tr": 39.8, "h .pg-page td.pg-td": 39.8, "h .pg-page .pg-row-name": 20.3, "h .pg-page .pg-open": 20, "h .pg-page .pg-rel": 18.8, "h .pg-page .pg-add-row": 34.8, "h .pg-tw": 0, "h .pg-tree-row": 0, "h .pg-peek .pg-prop": 36.3, "h .pg-peek .pg-prop-v": 34.8, "h .pg-peek .pg-add-prop": 34.8, "w .pg-page .pg-views": 348, "w .pg-page .pg-db-tools": 348, "w .pg-page .pg-handle": 0, "w .pg-page .pg-blocks": 357, "w .pg-peek": 390, "o .pg-page .pg-handle": "0 none", "o .pg-page .pg-open": "1 block", "px over their words, .pg-handle": 0, "px cut off, .pg-views": 0, "px cut off, .pg-db-tools": 0, "px cut off, .pg-handle": 0},
  "a block's menu": {"h .pg-page .pg-crumbs": 22, "h .pg-page .pg-blk.t-h2": 53.7, "h .pg-page .pg-blk.t-todo": 56, "h .pg-page .pg-blk.t-bullet": 112, "h .pg-page .pg-blk.t-callout": 112, "h .pg-page .pg-blk.t-toggle": 32, "h .pg-page .pg-blk.t-quote": 35.2, "h .pg-page .pg-blk.t-divider": 33, "h .pg-page .pg-blk.t-pagelink": 28.3, "h .pg-page .pg-check": 18, "h .pg-page .pg-tog": 22, "h .pg-page .pg-callout-ic": 28, "h .pg-page .pg-pagelink": 28.3, "h .pg-page .pg-handle": 0, "h .pg-page .pg-grip": 0, "h .pg-tw": 0, "h .pg-tree-row": 0, "h .pg-pop .pg-list-i": 46, "w .pg-page .pg-handle": 0, "w .pg-page .pg-blocks": 348, "o .pg-page .pg-handle": "0 none", "px over their words, .pg-handle": 0, "px cut off, .pg-handle": 0},
};
test("Pages on a desktop (1440×900, a mouse): every size this pass touches is as it was", { skip: SKIP, timeout: 300_000 }, async () => {
  assert.deepEqual(await snap(DESKTOP), DESKTOP_WAS);
});
test("Pages on a phone (390×844, a finger): every size this pass touches is as it was", { skip: SKIP, timeout: 300_000 }, async () => {
  assert.deepEqual(await snap(PHONE), PHONE_WAS);
});
