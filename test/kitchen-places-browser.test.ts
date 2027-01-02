// Family → Kitchen's drawn kitchen in a real browser (views/kitchen-places.tsx; docs/FAMILY-KITCHEN.md "The places,
// drawn"): every place is there to press with what it holds; the fridge opens with the house's own things on their
// shelves and in its door; a bottle is drawn as full as it is and its bar says it's less; what goes bad soon wears its
// sticker; a packed shelf says how much is on it and opens on its own page; a thing is used up from its shelf and put
// back with Undo; Add Food opens the house's form for that place; and at a phone's width nothing hangs off the side and
// a pressed thing's buttons are in view. The made-up kitchen of
// test/phone-pages/kitchen.ts. Skipped without a Chrome, like test/kitchen-browser.test.ts. Everything here is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { demo, TZ } from "./phone-pages/kitchen.ts";
import { addDays, dayOf } from "../src/lib/family.ts";
import { clockScript } from "./clock.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, desk: Page, phone: Page;
const house = async (place: string): Promise<any[]> => (await client(box).get("/os/api/family/kitchen")).data.house.filter((h: any) => h.place === place);
const soonDay = (n: number) => addDays(dayOf(Date.now(), TZ), n);
const button = (label: string) => `[...document.querySelectorAll(".kit-drawn button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent).startsWith(${JSON.stringify(label)}))`;
const press = async (page: Page, label: string) => { await page.waitFor(`${button(label)} && !${button(label)}.disabled`, label, 10_000); await page.eval(`${button(label)}.click()`); };
const things = (page: Page) => page.eval(`[...document.querySelectorAll(".kit-thing")].map((b) => b.getAttribute("aria-label").split(",")[0]).sort()`) as Promise<string[]>;

async function open(width: number, height: number, mobile: boolean) {
  const page = await chrome!.newPage({ width, height }, { mobile });
  if (mobile) await page.touchOnly(); // a finger: the shared 44 px buttons
  await page.init(clockScript());
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?family=kitchen`);
  await page.waitFor(`document.querySelector(".kit-room")`, "the drawn kitchen", 20_000);
  return page;
}

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
  box = await sandbox();
  configure(box, (c) => demo.config!(c, box));
  await demo.seed!(box);
  srv = await start(box, { BWOS_DIST: dist, ...demo.env!(box) } as NodeJS.ProcessEnv);
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  [desk, phone] = await Promise.all([open(1280, 1000, false), open(375, 812, true)]);
});
after(async () => {
  await chrome?.close();
  if (srv) await stop(srv);
  if (box) rmSync(box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (dist) rmSync(dist, { recursive: true, force: true });
});

test("the kitchen: every place to press, with what it holds, and tonight's plate", { skip: SKIP }, async () => {
  const tags = await desk.eval(`[...document.querySelectorAll(".kit-spot")].map((b) => [...b.querySelectorAll("b, .kit-tag > span")].map((x) => x.textContent))`) as string[][];
  assert.deepEqual(tags.map((t) => t[0]), ["Fridge", "Freezer", "Cabinets", "Under the Sink", "Tonight"]);
  assert.match(tags[0][1], /^Eat \d+ soon$/);
  assert.equal(tags[4][1], "Turkey tacos");
  await desk.waitFor(`[...document.querySelectorAll(".kit-room img")].every((i) => i.complete && i.naturalWidth > 0)`, "every picture", 10_000);
});

test("the fridge: the house's own things on its shelves; used up comes off, Undo puts it back", { skip: SKIP }, async () => {
  await press(desk, "Fridge");
  const names = (await house("fridge")).map((h) => h.name).filter((n) => n !== "Ketchup").sort();
  await desk.waitFor(`document.querySelectorAll(".kit-thing").length === ${names.length}`, "the fridge", 10_000);
  assert.deepEqual(await things(desk), names, "the ketchup is in the door");
  const eatFirst = (await house("fridge")).length;
  assert.ok(eatFirst > names.length);
  await desk.waitFor(`[...document.querySelectorAll(".kit-place-pic img")].every((i) => i.complete && i.naturalWidth > 0)`, "every picture", 10_000);
  await press(desk, "Lettuce");
  await press(desk, "Used up");
  await desk.waitFor(`document.querySelectorAll(".kit-thing").length === ${names.length - 1}`, "one fewer", 10_000);
  assert.deepEqual(await things(desk), names.filter((n) => n !== "Lettuce"));
  assert.ok(!(await house("fridge")).some((h) => h.name === "Lettuce"));
  await press(desk, "Undo");
  await desk.waitFor(`document.querySelectorAll(".kit-thing").length === ${names.length}`, "it back on its shelf", 10_000);
  assert.ok((await house("fridge")).some((h) => h.name === "Lettuce"));
});

test("stickers: the package's own date, or about how many days; the first shelf says Eat First", { skip: SKIP }, async () => {
  const stickers = await desk.eval(`Object.fromEntries([...document.querySelectorAll(".kit-thing")].map((b) => [b.getAttribute("aria-label").split(",")[0], [b.querySelector(".kit-sticker")?.textContent ?? "", b.querySelector(".kit-times")?.textContent ?? ""]]))`) as Record<string, string[]>;
  assert.match(stickers["Orange juice"][0], /^[A-Z][a-z]{2} \d{1,2}$/, "typed off the package");
  assert.deepEqual(stickers["Bell peppers"], ["2", "×3"], "a guess: about two days, three of them");
  assert.deepEqual(stickers["Lettuce"], ["Check It", ""], "past its guessed day");
  assert.match(await desk.eval(`document.querySelector(".kit-shelf-name.first").textContent`) as string, /^Eat First( · \d+)?$/);
});

test("how full: the milk is drawn half full in its own picture; its bar, by a press or the arrow keys, says it's less", { skip: SKIP }, async () => {
  const milk = async () => (await house("fridge")).find((h) => h.name === "Whole milk");
  const drawn = (sel: string) => desk.eval(`document.querySelector('.kit-thing[aria-label^="Whole milk"] ${sel}')?.getAttribute("src") ?? ""`) as Promise<string>;
  assert.equal(await drawn(".kit-ghost"), await drawn(".kit-food"), "what's left and what's gone are the same picture, so it's never another color");
  await press(desk, "Whole milk");
  const bar = `document.querySelector(".kit-fill-bar")`;
  await desk.waitFor(bar, "its bar", 10_000);
  assert.deepEqual(await desk.eval(`[${bar}.getAttribute("role"), ${bar}.getAttribute("aria-valuetext"), document.querySelectorAll(".kit-picked .kit-level").length]`), ["slider", "Half", 0], "and the line above doesn't say it twice");
  await desk.eval(`${bar}.scrollIntoView({ block: "center" })`);
  const at = await desk.eval(`(() => { const r = ${bar}.getBoundingClientRect(); return { x: r.left + 23 + (r.width - 46) * .73, y: r.top + r.height / 2 }; })()`) as { x: number; y: number };
  await desk.front();
  await desk.clickAt(at.x, at.y);
  await desk.waitFor(`${bar}?.getAttribute("aria-valuetext") === "Three quarters"`, "the nearest step", 10_000);
  await until(async () => (await milk()).most === true, "saved");
  assert.equal((await milk()).level, "full");
  await desk.waitFor(`!document.querySelector(".kit-fill-bar[aria-disabled=true]")`, "done", 10_000);
  await desk.eval(`${bar}.focus(); ${bar}.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))`);
  await until(async () => (await milk()).level === "half", "one step less");
  // the bottle itself, dragged up, says the same
  await desk.waitFor(`document.querySelector(".kit-thing.drag") && !document.querySelector(".kit-fill-bar[aria-disabled=true]")`, "ready to drag", 10_000);
  await desk.eval(`document.querySelector(".kit-thing.drag").scrollIntoView({ block: "center" })`);
  const b = await desk.eval(`(() => { const r = document.querySelector(".kit-thing.drag .kit-thing-pic").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height }; })()`) as { x: number; y: number; h: number };
  await desk.drag([b.x, b.y], [b.x, b.y + b.h * .32]);
  await until(async () => (await milk()).level === "low", "almost empty, by dragging it down");
  assert.ok(await desk.eval(`!!document.querySelector(".kit-fill-bar")`), "and it's still the one picked");
  assert.equal(await desk.eval(`document.querySelector('.kit-thing[aria-label^="Whole milk"] .kit-sticker').textContent`), "1");
  await press(desk, "Whole milk");
});

test("the door: sauces stand in its bins, and one single bottle can be said to be less than full", { skip: SKIP }, async () => {
  await doIt({ kind: "house.add", name: "Ranch", place: "fridge", how: "count", count: "1" });
  await desk.eval(`[...document.querySelectorAll(".kit-door-seg button")].at(-1).click()`);
  await readAgain(desk, `document.querySelectorAll(".kit-door-pic .kit-thing").length === 2`, "the ketchup and the ranch");
  assert.deepEqual(await things(desk), ["Ketchup", "Ranch"]);
  await press(desk, "Ranch");
  await desk.waitFor(`document.querySelector(".kit-fill-bar")?.getAttribute("aria-valuetext") === "Full"`, "full until someone says", 10_000);
  await desk.eval(`document.querySelector(".kit-fill-bar").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))`);
  await until(async () => { const h = (await house("fridge")).find((x) => x.name === "Ranch"); return h.how === "level" && h.most === true; }, "kept by how full from now on");
  await desk.eval(`[...document.querySelectorAll(".kit-door-seg button")][0].click()`);
  await desk.waitFor(`document.querySelector('.kit-thing[aria-label^="Lettuce"]')`, "the shelves", 10_000);
});

/** The card says there are `n` of it: its own number, not any "4" on it (on January 2 its guess was "Jan 4"). */
const shows = (n: number) => `document.querySelector(".kit-picked .kit-amount")?.textContent === " · ${n}"`;

test("a thing changed by someone else while its card is open isn't used up by the old card; pressed again, it is", { skip: SKIP }, async () => {
  const at = async () => (await house("fridge")).find((h) => h.name === "Bell peppers");
  await press(desk, "Bell peppers");
  await desk.waitFor(`document.querySelector(".kit-picked")?.textContent.includes("Bell peppers")`, "its card", 10_000);
  const was = await at();
  assert.equal((await client(box).post("/os/api/family/kitchen/do", { kind: "house.more", id: was.id, rev: was.rev })).status, 200);
  await press(desk, "Used up");
  await desk.waitFor(shows(was.count + 1), "the card shows the one more", 10_000);
  assert.equal((await at())?.count, was.count + 1, "nothing was used up by the old card");
  await press(desk, "Used up");
  await desk.waitFor(`!document.querySelector(".kit-picked .btn.primary")`, "the card gone", 10_000);
  assert.equal(await at(), undefined);
  await press(desk, "Undo");
  await desk.waitFor(`[...document.querySelectorAll(".kit-thing")].some((b) => b.getAttribute("aria-label").startsWith("Bell peppers"))`, "back", 10_000);
});

/** Have the page read the kitchen again now (a scan of the milk that's there changes nothing: it only opens its level). */
const readAgain = async (page: Page, seen: string, what: string) => {
  await page.fill(`document.querySelector(".kit-barcode-in")`, "0012345678905");
  await page.click(`[...document.querySelectorAll(".kit-scan button")].find((b) => b.textContent.includes("Add barcode"))`, "Add barcode");
  await page.waitFor(seen, what, 10_000);
};
const doIt = async (a: unknown) => { const r = await client(box).post("/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

async function until(ok: () => Promise<boolean>, what: string) { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail(`never: ${what}`); }

test("the card's own More menu is for the thing as it was pressed, too: one more added meanwhile isn't used up with it", { skip: SKIP }, async () => {
  const at = async () => (await house("fridge")).find((h) => h.name === "Bell peppers");
  await press(desk, "Bell peppers");
  await desk.waitFor(`document.querySelector(".kit-picked")?.textContent.includes("Bell peppers")`, "its card", 10_000);
  const was = await at();
  await doIt({ kind: "house.more", id: was.id, rev: was.rev });
  await readAgain(desk, shows(was.count + 1), "the card shows the one more");
  const usedUp = async () => {
    await desk.click(`document.querySelector(".kit-picked .kit-more")`, "More");
    await desk.click(`[...document.querySelectorAll("[role=menuitem]")].find((b) => b.textContent.includes("Used up"))`, "Used up");
  };
  await usedUp();
  await desk.waitFor(`document.body.textContent.includes("Someone changed Bell peppers")`, "the refusal", 10_000);
  assert.equal((await at())?.count, was.count + 1, "nothing was used up by the old card");
  await new Promise((r) => setTimeout(r, 500)); // (the page reads the kitchen again after a refusal, and the card is for that)
  await usedUp();
  await desk.waitFor(`document.querySelector(".kit-picked[role=status]")?.textContent.includes("used up")`, "used up, with its Undo", 10_000);
  assert.equal(await at(), undefined);
  await press(desk, "Undo");
  await desk.waitFor(`[...document.querySelectorAll(".kit-thing")].some((b) => b.getAttribute("aria-label").startsWith("Bell peppers"))`, "back", 10_000);
});

test("Undo is for this screen's own marking: put back and used up again by someone else, it isn't offered", { skip: SKIP }, async () => {
  await press(desk, "Lettuce");
  await press(desk, "Used up");
  await desk.waitFor(`document.querySelector(".kit-picked[role=status]")?.textContent.includes("Lettuce")`, "its Undo", 10_000);
  const mine = (await client(box).get("/os/api/family/kitchen")).data.lastUsed;
  await doIt({ kind: "house.back", id: mine.id, mark: mine.gone.id });
  const again = (await house("fridge")).find((h) => h.id === mine.id);
  const theirs = (await doIt({ kind: "house.gone", id: again.id, how: "used", rev: again.rev })).view.lastUsed;
  assert.notEqual(theirs.gone.id, mine.gone.id);
  await readAgain(desk, `!document.querySelector(".kit-picked[role=status]")`, "no Undo here");
  assert.ok(!(await house("fridge")).some((h) => h.id === mine.id));
  await doIt({ kind: "house.back", id: theirs.id, mark: theirs.gone.id });
});

test("a packed shelf says how much is on it and how many more; it opens on its own page, with every one of them", { skip: SKIP }, async () => {
  const drinks = ["Lemonade", "Iced tea", "Sparkling water", "Oat milk", "Chocolate milk", "Apple juice", "Kefir", "Grape juice", "Root beer", "Cheese", "Butter", "Eggs"];
  for (const name of drinks) await doIt({ kind: "house.add", name, place: "fridge", count: name === "Root beer" ? 6 : 1, useBy: soonDay(30) });
  await readAgain(desk, `[...document.querySelectorAll(".kit-shelf-name")].some((b) => b.textContent === "Drinks & Dairy · 17")`, "its label");
  const more = Number((await desk.eval(`document.querySelector('.kit-shelf-more[aria-label$="on Drinks & Dairy"]').textContent`) as string).slice(1));
  assert.ok(more > 0 && more < drinks.length);
  const wide = await desk.eval(`(() => { const p = document.querySelector(".kit-place-pic").getBoundingClientRect(); return [...document.querySelectorAll(".kit-thing-pic, .kit-shelf-more")].every((e) => { const r = e.getBoundingClientRect(); return r.left >= p.left - 1 && r.right <= p.right + 1; }); })()`);
  assert.equal(wide, true, "nothing hangs off the fridge");
  await press(desk, "Open Drinks & Dairy");
  await desk.waitFor(`document.querySelectorAll(".kit-shelf-page .kit-thing").length === ${drinks.length}`, "every one of them", 10_000);
  assert.ok((await things(desk)).includes("Kefir"));
  await press(desk, "Back to the shelves");
  await desk.waitFor(`document.querySelector(".kit-place-pic")`, "the fridge", 10_000);
});

test("Add Food opens the house's own form, set to that place, and a barcode typed then goes into that place", { skip: SKIP }, async () => {
  await press(desk, "Back to the kitchen");
  await press(desk, "Freezer");
  await press(desk, "Add Food");
  await desk.waitFor(`document.querySelector(".kit-add .kit-places")`, "the form", 10_000);
  assert.equal(await desk.eval(`document.querySelector(".kit-add .kit-places :is([aria-pressed=true], [aria-checked=true], [aria-selected=true])")?.textContent`), "Freezer");
  const before = { freezer: (await house("freezer")).length, fridge: await house("fridge") };
  await desk.fill(`document.querySelector(".kit-barcode-in")`, "0012345678905"); // the whole milk that's in the fridge
  await desk.click(`[...document.querySelectorAll(".kit-scan button")].find((b) => b.textContent.includes("Add barcode"))`, "Add barcode");
  await desk.waitFor(`document.querySelector(".kit-place-pic")?.textContent.includes("Whole milk")`, "milk in the freezer", 10_000);
  assert.equal((await house("freezer")).length, before.freezer + 1);
  assert.deepEqual(await house("fridge"), before.fridge, "the fridge's own milk is as it was");
});

test("at a phone's width: nothing hangs off the side, and a pressed thing's buttons are in view", { skip: SKIP }, async () => {
  await press(phone, "Fridge");
  await phone.waitFor(`document.querySelector(".kit-thing")`, "the fridge", 10_000);
  await phone.eval(`document.querySelector("#kit-places").scrollIntoView()`);
  await phone.eval(`document.querySelector(".kit-thing").click()`);
  await phone.waitFor(`document.querySelector(".kit-picked .btn.primary")`, "its card", 10_000);
  const at = await phone.eval(`(() => { const r = document.querySelector(".kit-picked .btn.primary").getBoundingClientRect(), p = document.querySelector(".kit-place-pic").getBoundingClientRect(); return { bottom: r.bottom, tall: r.height, left: p.left, right: p.right, wide: document.documentElement.scrollWidth }; })()`) as Record<string, number>;
  assert.ok(at.bottom <= 812 && at.tall >= 44, JSON.stringify(at));
  assert.ok(at.left >= 0 && at.right <= 375 && at.wide <= 375, JSON.stringify(at));
});
