// Family → Kitchen's own screen with product pictures (round four, fix pass 1: Neon's N2, N3, N6, N7, N9) in a real
// browser: a 12-digit UPC-A typed into the barcode box shows its picture on the add form; a house row's picture sits
// on its right, before …, so every name starts at the same left edge (44 px at a phone's width); a waiting row's
// picture sits on its right too, the barcode numbers flush left across rows with and without one, and its time never
// breaks before AM or PM; the add form's picture sits beside its help line; and the house card and the lookup switch
// both say the lookup fetches pictures too. The made-up kitchen of test/phone-pages/kitchen.ts, pictures made on the
// spot. Each was seen failing on the code before its fix. Skipped without a Chrome, like test/kitchen-browser.test.ts.
// Everything here is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import sharp from "sharp";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { demo } from "./phone-pages/kitchen.ts";
import { clockScript } from "./clock.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

// Whole milk's code (in the made-up house), a waiting bag of oats with a picture, a waiting tin without one, and a
// made-up UPC-A nobody has scanned yet with a picture kept (its 12 digits are the 13 the house keeps, less the 0)
const MILK = "0012345678905", OATS = "4006381333931", TIN = "0074312345678", NEW_UPCA = "088123456706", NEW = `0${NEW_UPCA}`;
let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, desk: Page, phone: Page;
const other = async (a: unknown) => { const r = await client(box).post("/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const box4 = (el: string) => `(() => { const r = (${el})?.getBoundingClientRect(); return r ? { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height), width: Math.round(r.width) } : null; })()`;
const item = (name: string) => `[...document.querySelectorAll(".kit-hitem")].find((r) => r.querySelector(".kit-hitem-top b")?.textContent === ${JSON.stringify(name)})`;
const waiting = (printed: string) => `[...document.querySelectorAll(".kit-waiting")].find((r) => r.querySelector(".kit-barcode")?.textContent === ${JSON.stringify(printed)})`;
const pic = (color: string, w = 240, h = 320) => sharp({ create: { width: w, height: h, channels: 3, background: color } }).webp({ quality: 70 }).toBuffer();

async function open(width: number, height: number, mobile: boolean) {
  const page = await chrome!.newPage({ width, height }, { mobile });
  await page.init(clockScript());
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?family=kitchen`);
  await page.waitFor(`document.querySelector(".kit-tonight")`, "the kitchen page", 20_000);
  return page;
}

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => demo.config!(c, box));
  await demo.seed!(box);
  const dir = join(box.dir, "data", "kitchen-pics");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const [code, color] of [[MILK, "#f4f1ea"], [OATS, "#d9c7a3"], [NEW, "#c94f3d"]] as const) writeFileSync(join(dir, `${code}.webp`), await pic(color), { mode: 0o600 });
  srv = await start(box, { BWOS_DIST: dist, ...demo.env!(box) } as NodeJS.ProcessEnv);
  await other({ kind: "scan", code: OATS, park: true, place: "pantry" });
  await other({ kind: "scan", code: TIN, park: true, place: "pantry" });
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  [desk, phone] = await Promise.all([open(1280, 1600, false), open(375, 812, true)]);
});
after(async () => {
  for (const p of [desk, phone]) await p?.close().catch(() => {});
  await chrome?.close().catch(() => {});
  if (srv) await stop(srv);
  for (const dir of [dist, box?.dir]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test("N3: a house row's picture is on its right, before …, so the names in a place start at one left edge", { skip: SKIP }, async () => {
  await desk.waitFor(`${item("Whole milk")}?.querySelector(".kit-pic")`, "Whole milk's picture");
  const name = (n: string) => desk.eval(box4(`${item(n)}.querySelector(".kit-hitem-top b")`));
  const [milk, lettuce] = await Promise.all([name("Whole milk"), name("Lettuce")]);
  assert.ok(milk && lettuce, JSON.stringify({ milk, lettuce }));
  assert.equal(milk.left, lettuce.left, "Whole milk's name starts where Lettuce's does");
  const p = await desk.eval(box4(`${item("Whole milk")}.querySelector(".kit-pic")`)), more = await desk.eval(box4(`${item("Whole milk")}.querySelector(".kit-more")`));
  assert.ok(p.left > milk.right && p.right <= more.left, `the picture after the name, before …: ${JSON.stringify({ milk, p, more })}`);
  // (a phone's width: 44 px, as tall as … beside it)
  await phone.click(`[...document.querySelectorAll(".kit-place-head button")].find((b) => b.textContent.includes("Fridge"))`, "the Fridge");
  await phone.waitFor(`${item("Whole milk")}?.querySelector(".kit-pic")`, "Whole milk's picture on a phone");
  const small = await phone.eval(box4(`${item("Whole milk")}.querySelector(".kit-pic")`));
  assert.deepEqual([small.width, small.height], [44, 44]);
});

test("N7: a waiting row's picture is on its right; the barcode numbers line up with and without one; no AM alone", { skip: SKIP }, async () => {
  await desk.waitFor(`${waiting("4 006381 333931")}?.querySelector(".kit-pic")`, "the oats' picture");
  const oats = await desk.eval(box4(`${waiting("4 006381 333931")}.querySelector(".kit-barcode")`)), tin = await desk.eval(box4(`${waiting("0 74312 34567 8")}.querySelector(".kit-barcode")`));
  assert.equal(oats.left, tin.left, "the numbers start at one left edge");
  const what = await desk.eval(box4(`${waiting("4 006381 333931")}.querySelector(".kit-waiting-what")`)), p = await desk.eval(box4(`${waiting("4 006381 333931")}.querySelector(".kit-pic")`));
  assert.ok(p.left >= what.right, `the picture after the words: ${JSON.stringify({ what, p })}`);
  const words: string = await desk.eval(`${waiting("4 006381 333931")}.querySelector(".kit-waiting-what .kit-block").textContent`);
  assert.match(words, /\d [AP]M\b/, "a no-break space before AM or PM");
});

test("N2: a 12-digit UPC-A typed into the barcode box shows its picture on the add form", { skip: SKIP }, async () => {
  await desk.fill(`document.querySelector('input[aria-label="Barcode"]')`, NEW_UPCA, "the barcode box");
  await desk.press("Enter");
  await desk.waitFor(`document.querySelector(".kit-add")`, "the add form");
  await desk.waitFor(`document.querySelector(".kit-add .kit-pic")`, "the product's picture on the add form", 5000);
  const src: string = await desk.eval(`document.querySelector(".kit-add .kit-pic").getAttribute("src")`);
  assert.ok(src.includes(`/pic/${NEW}?`), src);
});

test("N6: the add form's picture sits beside its help line, not on a row of its own", { skip: SKIP }, async () => {
  const p = await desk.eval(box4(`document.querySelector(".kit-add .kit-pic")`));
  const help = await desk.eval(box4(`[...document.querySelectorAll(".kit-add .kit-small")].find((e) => /barcode/.test(e.textContent))`));
  assert.ok(p && help, JSON.stringify({ p, help }));
  assert.ok(help.left >= p.right && help.top < p.bottom && help.bottom > p.top, `side by side: ${JSON.stringify({ p, help })}`);
  assert.ok(p.width >= 72 && p.width <= 80, `72 to 80 px: ${p.width}`);
  await desk.click(`document.querySelector('.kit-add button[title="Close"]')`, "Close");
});

test("N9: the house card and the lookup switch say the lookup fetches product pictures too", { skip: SKIP }, async () => {
  const card: string = await desk.eval(`[...document.querySelectorAll("#kit-house .help, #kit-house .kit-small")].map((e) => e.textContent).find((t) => /Open Food Facts/.test(t)) ?? ""`);
  assert.match(card, /picture/, card);
  await desk.click(`[...document.querySelectorAll("#kit-budget button")].find((b) => b.textContent.trim() === "Change")`, "Food budget's Change");
  await desk.waitFor(`[...document.querySelectorAll("#kit-budget span")].find((e) => /Open Food Facts/.test(e.textContent))`, "the lookup switch");
  const sw: string = await desk.eval(`[...document.querySelectorAll("#kit-budget span")].find((e) => /Open Food Facts/.test(e.textContent)).textContent`);
  assert.match(sw, /picture/, sw);
});
