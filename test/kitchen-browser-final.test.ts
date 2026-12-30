// Family → Kitchen's own screen (src/views/kitchen.tsx, kitchen-house.tsx, kitchen.css) at a phone's width (375 px) in
// a real browser, for round two's final fix pass (Neon's must-fix list): the "Might have it" row keeps its price and
// "…" on the first line with "Yes, we have it" under the name; the Week button goes to the week; a Use soon tap opens
// the place and brings the thing into view, marked; the shopping list's rows and the add form's − and + are 44 px; the
// text the review measured reads at 4.5:1 or better in the dark and light themes. The made-up kitchen of
// test/phone-pages/kitchen.ts. Each was seen failing on the code before its fix. Skipped without a Chrome, like
// test/kitchen-browser.test.ts. Everything here is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { demo } from "./phone-pages/kitchen.ts";
import { clockScript } from "./clock.ts";
import { addDays } from "../src/lib/family.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, page: Page;
const other = async (a: unknown) => { const r = await client(box).post("/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const store = async () => (await client(box).get("/os/api/family/kitchen")).data;
const rowOf = (name: string) => `[...document.querySelectorAll(".kit-item")].find((r) => r.querySelector(".kit-item-name")?.textContent === ${JSON.stringify(name)})`;
const box4 = (el: string) => `(() => { const r = (${el})?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height), width: Math.round(r.width) } : null; })()`;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => demo.config!(c, box));
  await demo.seed!(box);
  srv = await start(box, { BWOS_DIST: dist, ...demo.env!(box) } as NodeJS.ProcessEnv);
  // the trip's first two nights are pasta (one box of spaghetti for two: part of it), and a jar the house "might" have
  const v = await store(), pasta = v.dishes.find((d: any) => d.name === "Pasta with meat sauce").id;
  for (const day of [v.shop.day, addDays(v.shop.day, 1)]) await other({ kind: "day.set", day, dinner: { kind: "dish", dish: pasta } });
  await other({ kind: "house.add", name: "Pasta sauce jar", place: "pantry" });
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  page = await chrome.newPage({ width: 375, height: 812 }, { mobile: true });
  await page.init(clockScript()); // (the page reads the test clock too: the made-up kitchen is today's, test/clock.ts)
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?family=kitchen`);
  await page.waitFor(`document.querySelector(".kit-tonight")`, "the kitchen page", 20_000);
});
after(async () => {
  await page?.close().catch(() => {});
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv);
  for (const dir of [dist, box?.dir]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("Neon 1: a Might have it row keeps its price and … on the first line, with Yes, we have it under the name", { skip: SKIP }, async () => {
  await page.waitFor(rowOf("Pasta sauce"), "the Pasta sauce row");
  const row = rowOf("Pasta sauce");
  const name = await page.eval(box4(`${row}.querySelector(".kit-item-name")`)), price = await page.eval(box4(`${row}.querySelector(".kit-price")`));
  const more = await page.eval(box4(`${row}.querySelector(".kit-more")`)), yes = await page.eval(box4(`[...${row}.querySelectorAll("button")].find((b) => b.textContent.trim() === "Yes, we have it")`));
  assert.ok(name && price && more && yes, JSON.stringify({ name, price, more, yes }));
  assert.ok(price.top < yes.top && more.top < yes.top, `price and … on the first line: ${JSON.stringify({ price, more, yes })}`);
  const main = await page.eval(box4(`${row}.querySelector(".kit-item-main")`));
  assert.ok(price.top >= main.top && price.bottom <= main.bottom && price.right > main.right - 30, `the price at the end of the first line: ${JSON.stringify({ main, price })}`);
  assert.ok(Math.abs(yes.left - name.left) <= 2, `Yes, we have it under the name: ${yes.left} vs ${name.left}`);
});

test("Neon 2: the Week button goes to the week, below tonight, with no extra gap above tonight", { skip: SKIP }, async () => {
  const week = await page.eval(`(() => { const w = document.getElementById("kit-week"); return w ? { tag: w.tagName, card: w.classList.contains("kit-card") } : null; })()`);
  assert.deepEqual(week, { tag: "SECTION", card: true }, "the week card itself");
  const tonight = await page.eval(box4(`document.querySelector(".kit-tonight")`)), at = await page.eval(box4(`document.getElementById("kit-week")`));
  assert.ok(at.top > tonight.bottom, `the week is below tonight: ${JSON.stringify({ tonight, at })}`);
  const gaps = await page.eval(`(() => { const kids = [...document.querySelectorAll(".kit > *, .kit-col > *")].filter((e) => e.getBoundingClientRect().height > 0).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top); const t = kids.findIndex((e) => e.classList.contains("kit-tonight")); return { gap: parseFloat(getComputedStyle(document.querySelector(".kit")).rowGap), above: Math.round(kids[t].getBoundingClientRect().top - kids[t - 1].getBoundingClientRect().bottom) }; })()`);
  assert.ok(gaps.above <= gaps.gap + 1, `one gap above tonight: ${JSON.stringify(gaps)}`);
});

test("Neon 3: a Use soon tap on a phone opens the folded place and brings that thing into view, marked", { skip: SKIP }, async () => {
  await page.eval(`window.scrollTo(0, 0)`);
  // a thing in Use soon whose place starts folded on a phone
  const name = await page.eval(`(() => { const b = [...document.querySelectorAll(".kit-soon-top .kit-soon-line")].find((l) => !/leftovers/i.test(l.textContent)); return b?.querySelector("b")?.textContent ?? null; })()`);
  assert.ok(name, "the made-up kitchen has one");
  assert.ok(!(await page.eval(`[...document.querySelectorAll(".kit-hitem")].some((i) => i.querySelector("b")?.textContent === ${JSON.stringify(name)})`)), "its place starts folded");
  await page.click(`[...document.querySelectorAll(".kit-soon-top .kit-soon-line")].find((l) => l.querySelector("b")?.textContent === ${JSON.stringify(name)})`, `Use soon: ${name}`);
  const item = `[...document.querySelectorAll(".kit-hitem")].find((i) => i.querySelector("b")?.textContent === ${JSON.stringify(name)})`;
  await page.waitFor(`${item}?.classList.contains("opened")`, `${name} marked`);
  await page.waitFor(`(() => { const r = ${item}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`, `${name} in view`, 4000);
});

test("Neon 8: on a phone the shopping list's rows and the add form's − and + are 44 px", { skip: SKIP }, async () => {
  const rows = await page.eval<number[]>(`[...document.querySelectorAll(".kit-item-main")].map((l) => Math.round(l.getBoundingClientRect().height))`);
  assert.ok(rows.length && rows.every((h) => h >= 44), `row heights ${rows.join(", ")}`);
  await page.click(`[...document.querySelectorAll(".kit-card button")].find((b) => b.textContent.trim() === "Add")`, "Add to the house");
  await page.waitFor(`document.querySelector('.kit-add button[aria-label="One more"]')`, "the add form");
  const steps = await page.eval<number[]>(`[...document.querySelectorAll('.kit-add button[aria-label="One less"], .kit-add button[aria-label="One more"]')].map((b) => Math.round(b.getBoundingClientRect().width))`);
  assert.ok(steps.length === 2 && steps.every((w) => w >= 44), `− and + widths ${steps.join(", ")}`);
  await page.click(`document.querySelector('.kit-add .kit-head button[title="Close"]')`, "close the add form");
});

/** The contrast of each element's text on what's under it (each colour as the browser draws it, see-through layers and
 *  opacity blended in), the lowest for each kind. */
const contrast = (selectors: string[]) => page.eval<Record<string, number>>(`(() => {
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (s) => { c.clearRect(0, 0, 1, 1); c.fillStyle = "#000"; c.fillStyle = s; c.fillRect(0, 0, 1, 1); const d = c.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (f, b, a) => [0, 1, 2].map((i) => f[i] * a + b[i] * (1 - a));
  const lum = (x) => { const [r, g, b] = x.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const ratio = (el) => {
    const layers = []; let fade = 1;
    for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); fade *= Number(s.opacity); const bg = rgba(s.backgroundColor); if (bg[3] > 0) layers.push(bg); if (bg[3] >= 1) break; }
    let bg = [0, 0, 0];
    for (const l of layers.reverse()) bg = over(l, bg, l[3]);
    const fg = rgba(getComputedStyle(el).color), text = over(fg, bg, fg[3] * fade);
    const [a, b] = [lum(text), lum(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };
  const out = {};
  for (const sel of ${JSON.stringify(selectors)}) { const els = [...document.querySelectorAll(sel)].filter((e) => e.getClientRects().length && e.textContent.trim()); if (els.length) out[sel] = Math.round(Math.min(...els.map(ratio)) * 100) / 100; }
  return out;
})()`);
test("Neon 7: Thrown out, a past date and the heading in Use soon, and Have it rows read at 4.5:1 or better, dark and light", { skip: SKIP }, async () => {
  // a place opened, then one thing's menu, so Thrown out is drawn
  await page.click(`document.querySelector('.kit-place-head button[aria-expanded="false"]')`, "a folded place");
  await page.click(`document.querySelector(".kit-hitem .kit-more")`, "a thing's menu");
  await page.waitFor(`document.querySelector(".ctx-menu .ctx-item.danger")`, "Thrown out");
  const SELS = [".ctx-menu .ctx-item.danger", ".kit-soon .kit-late", ".kit-soon .kit-store-name", ".kit-item.have .kit-small", ".kit-item.have .kit-item-name"];
  for (const theme of ["dark", "light"]) {
    await page.eval(`document.documentElement.dataset.theme = ${JSON.stringify(theme)}`);
    const seen = await contrast(SELS);
    assert.deepEqual(Object.keys(seen).sort(), [...SELS].sort(), `each is on the page (${theme})`);
    for (const [sel, r] of Object.entries(seen)) assert.ok(r >= 4.5, `${sel} in the ${theme} theme: ${r}:1`);
  }
  await page.eval(`document.documentElement.dataset.theme = "dark"`);
});
