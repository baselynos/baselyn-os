// Family → Kitchen's own screen (src/views/kitchen.tsx) in a real browser: the built UI on a throwaway OS with the
// made-up kitchen (test/phone-pages/kitchen.ts, shopping tomorrow), while "someone else" changes things through the
// OS's own route underneath it, the way the other person's screen would. The page then has its data refreshed by one
// of its own changes (adding leftovers), never reloaded, so a form already open keeps what it had.
// - final round, item 6: a form saves what it was opened on, never an older copy over a newer change.
// - item 10: a WIC row shows no price (it's not counted), and shows it again once the mark is taken off.
// - item 11: something bought this evening says the day it was bought in the kitchen's own time zone.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. Everything here is made up.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { demo, TZ } from "./phone-pages/kitchen.ts";
import { clockScript } from "./clock.ts";
import { upgradeHouse } from "../src/lib/kitchen.ts";
import { addDays, dayLabel, dayOf } from "../src/lib/family.ts";
import { zoned } from "../src/lib/when.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, page: Page;
const other = async (a: unknown) => { const r = await client(box).post("/os/api/family/kitchen/do", a); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
const store = async () => (await client(box).get("/os/api/family/kitchen")).data;
/** Open a … menu and press one of its lines. */
const HOUSE_MENU = `document.querySelector('#kit-house button[aria-label="More for the house"]')`;
const line = (words: string) => `[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => (b.querySelector(".ctx-two > span") ?? b).textContent.trim() === ${JSON.stringify(words)})`;
async function pick(menu: string, words: string) {
  await page.click(menu, `the menu with ${words}`);
  await page.waitFor(line(words), `${words} in the menu`);
  await page.click(line(words), words);
}
/** The page's own change (Leftovers), so its data is what the server has now; open forms stay open. */
let bumps = 0;
async function bump() {
  const name = `Leftover ${++bumps}`;
  await pick(HOUSE_MENU, "Add leftovers");
  await page.waitFor(`document.querySelector("dialog[open] input")`, "what is it?");
  await page.fill(`document.querySelector("dialog[open] input")`, name, "the leftovers box");
  await page.click(button(`document.querySelector("dialog[open]")`, "Add"), "Add");
  await page.waitFor(`[...document.querySelectorAll(".kit-hitem")].some((l) => l.textContent.includes(${JSON.stringify(name)}))`, `${name} on the page`);
}
const button = (inside: string, words: string) => `[...(${inside})?.querySelectorAll("button") ?? []].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
const card = (label: string) => `document.querySelector('.kit-card[aria-label="${label}"]')`;
/** Wait for the page's toast to say this (each change says how it went in one). */
const said = (words: string) => page.waitFor(`document.querySelector(".toast")?.textContent.includes(${JSON.stringify(words)})`, `the toast "${words}"`);

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => demo.config!(c, box));
  await demo.seed!(box);
  srv = await start(box, { BWOS_DIST: dist, ...demo.env!(box) } as NodeJS.ProcessEnv);
  chrome = await launch((found as { bin: string }).bin, process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []);
  page = await chrome.newPage({ width: 1280, height: 2400 });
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

test("final round 6: a dish opened for editing saves on the version it was opened on, never over the other person's newer edit", { skip: SKIP }, async () => {
  const dish = (await store()).dishes.find((d: any) => d.name === "Turkey tacos");
  await page.click(`[...document.querySelectorAll(".kit-dish .kit-name")].find((d) => d.textContent === "Turkey tacos")`, "Turkey tacos (its name opens it)");
  const form = `document.querySelector('.kit-form[aria-label="Edit Turkey tacos"]')`;
  await page.waitFor(form, "the dish form");
  // meanwhile the other person changes who makes it; the page's data catches up while the form stays open
  await other({ kind: "dish.edit", id: dish.id, rev: dish.rev, dish: { ...dish, cook: "Sam" } });
  await bump();
  await page.fill(`${form}.querySelector('input[aria-label="Note"]')`, "Extra lime", "the note");
  await page.click(button(form, "Save"), "Save");
  await said("Someone changed Turkey tacos since you opened it.");
  const now = (await store()).dishes.find((d: any) => d.name === "Turkey tacos");
  assert.deepEqual([now.cook, now.note], ["Sam", dish.note], "the other person's edit stays; the old form's is refused");
  await page.click(button(form, "Cancel"), "Cancel");
});

test("final round 6: the budget form opens on the settings as they are, and saves only what was changed in it", { skip: SKIP }, async () => {
  const budget = card("Food budget"), form = `${budget}?.querySelector("form")`;
  await other({ kind: "settings", settings: { budget: 950 } });
  await bump();
  await page.click(button(budget, "Change"), "Change");
  assert.equal(await page.eval(`${form}.querySelector("input").value`), "950", "the form shows the amount as it is now");
  // while it's open the other person changes the tight-week level; this form changes only the amount
  await other({ kind: "settings", settings: { tight: 70 } });
  await bump();
  await page.fill(`${form}.querySelector("input")`, "1000", "the amount");
  await page.click(button(form, "Save"), "Save");
  await page.waitValue(`!!(${form})`, false, "the form closed");
  await said("Saved");
  const st = (await store()).settings;
  assert.deepEqual([st.budget, st.tight], [1000, 70], "the other person's change stays");
});

test("final round 6: the last trip's amount opens on the amount as it is now", { skip: SKIP }, async () => {
  const v = await store();
  await other({ kind: "trip.paid", week: v.lastTrip.week, paid: 150 });
  await bump();
  const last = `document.querySelector(".kit-last")`;
  await page.click(button(last, "Change total"), "Change total");
  assert.equal(await page.eval(`${last}.querySelector("input").value`), "150");
  await page.click(button(last, "Save"), "Save");
  await page.waitValue(`!!${last}.querySelector("form")`, false, "the form closed");
  assert.equal((await store()).lastTrip.trip.paid, 150);
});

test("final round 6: moving an item to another store opens on the store it's in now", { skip: SKIP }, async () => {
  const row = `[...document.querySelectorAll(".kit-item")].find((r) => r.querySelector(".kit-item-name")?.textContent === "Paper towels")`;
  const towels = (await store()).shop.items.find((i: any) => i.name === "Paper towels");
  await other({ kind: "list.move", week: (await store()).shop.week, key: towels.key, store: "Corner Market" });
  await bump();
  await pick(`${row}.querySelector(".kit-more")`, "Another store");
  assert.equal(await page.eval(`${row}.querySelector('input[aria-label="Store"]').value`), "Corner Market");
  await page.click(button(row, "Move"), "Move");
  await page.waitValue(`!!${row}.querySelector("form")`, false, "the form closed");
  assert.equal((await store()).shop.items.find((i: any) => i.name === "Paper towels").store, "Corner Market");
});

test("final round 10: a WIC item on the list shows no price, only its WIC tag; taking the mark off brings the price back", { skip: SKIP }, async () => {
  const row = (name: string) => `[...document.querySelectorAll(".kit-item")].find((r) => r.querySelector(".kit-item-name")?.textContent === ${JSON.stringify(name)})`;
  const look = (name: string) => page.eval(`(() => { const r = ${row(name)}; return [r.querySelector(".kit-tag")?.textContent ?? null, r.querySelector(".kit-price")?.textContent ?? null]; })()`);
  assert.deepEqual(await look("Milk"), ["WIC", null]);
  assert.deepEqual(await look("Paper towels"), [null, "$18"]);
  await pick(`${row("Milk")}.querySelector(".kit-more")`, "Not WIC");
  await said("Milk: not WIC, counted in the total.");
  assert.deepEqual(await look("Milk"), [null, "$4"]);
  assert.equal(await page.eval(`document.querySelectorAll(".kit-price.kit-wic").length`), 0, "no faded prices");
});

test("final round 11: something bought this evening says it was bought today, not tomorrow", { skip: SKIP }, async () => {
  const file = join(box.dir, "data", "kitchen.json"), s = JSON.parse(readFileSync(file, "utf8"));
  const today = dayOf(Date.now(), TZ), [y, m, d] = today.split("-").map(Number), tomorrow = addDays(today, 1);
  // 7 PM here is the next day in UTC (a round-one item, brought up to round two in the kitchen's own time zone, with a
  // date near the shopping day so the clean-out asks about it)
  s.house.push({ ...upgradeHouse({ id: "fe00000002", name: "Strawberries", kind: "bought", added: { by: "owner", role: "owner", at: zoned(y, m, d, 19, 0, TZ).toISOString() }, useBy: null, from: null, gone: null }, TZ), useBy: tomorrow, dated: "typed" });
  writeFileSync(file, JSON.stringify(s), { mode: 0o600 });
  await bump();
  const words = await page.waitFor(`[...document.querySelectorAll(".kit-clean-line")].find((l) => l.querySelector(".list-row-title")?.textContent === "Strawberries")?.querySelector(".list-row-meta")?.textContent`, "Strawberries in the clean-out");
  const year = tomorrow.slice(0, 4) === today.slice(0, 4) ? "" : `, ${tomorrow.slice(0, 4)}`; // a day in another year says which: this ran red all of New Year's Eve
  assert.equal(words, `Fridge · in since ${dayLabel(today)} · use by ${dayLabel(tomorrow)}${year}`);
});

// ── round two: in the house ──
const hitem = (name: string) => `[...document.querySelectorAll(".kit-hitem")].find((r) => r.querySelector("b")?.textContent === ${JSON.stringify(name)})`;
const house = card("In the house");

test("round two: the walk through the kitchen stays open, thing after thing, and each lands in its place with a guessed date", { skip: SKIP }, async () => {
  await pick(HOUSE_MENU, "Walk the kitchen");
  const form = `document.querySelector('form.kit-add')`;
  await page.waitFor(form, "the walk form");
  await page.fill(`${form}.querySelector('input[aria-label="What it is"]')`, "Greek yogurt", "the name");
  assert.match(await page.eval(`${form}.textContent`), /Keeps about 7 days in the fridge, so use by about/, "the guess, said before it's added");
  await page.click(button(form, "Add, then the next"), "Add, then the next");
  await said("Greek yogurt, added. In the fridge.");
  assert.equal(await page.eval(`!!${form}`), true, "still open");
  assert.equal(await page.eval(`${form}.querySelector('input[aria-label="What it is"]').value`), "", "ready for the next one");
  // freezer meat: described by hand
  await page.click(button(form, "Freezer"), "Freezer");
  await page.click(button(form, "Describe it"), "Describe it");
  await page.fill(`${form}.querySelector('input[aria-label="What it is"]')`, "Pork chops", "the name");
  await page.fill(`${form}.querySelector('input[aria-label="About how much"]')`, "4 chops", "how much");
  await page.click(button(form, "Add, then the next"), "Add, then the next");
  await said("Pork chops, added. In the freezer.");
  assert.match(await page.eval(`${form}.textContent`), /2 added: Greek yogurt, Pork chops/);
  await page.click(button(form, "Done walking"), "Done walking");
  const v = await store(), chops = v.house.find((h: any) => h.name === "Pork chops"), yog = v.house.find((h: any) => h.name === "Greek yogurt");
  assert.deepEqual([chops.place, chops.how, chops.words, chops.dated], ["freezer", "words", "4 chops", "guess"]);
  assert.deepEqual([yog.place, yog.how, yog.count], ["fridge", "count", 1]);
  assert.match(await page.eval(`${hitem("Pork chops")}.textContent`), /4 chops.*Use by about/);
});

test("round two: the barcode box (a handheld scanner types and presses Enter): new, named once, then one more", { skip: SKIP }, async () => {
  const box = `${house}.querySelector('input[aria-label="Barcode"]')`;
  await page.fill(box, "4006381333931", "the barcode");
  await page.press("Enter");
  const form = `document.querySelector('form.kit-add')`;
  await page.waitFor(form, "the add form for a new barcode");
  assert.match(await page.eval(`${form}.textContent`), /New barcode: what is it\?/);
  await page.fill(`${form}.querySelector('input[aria-label="What it is"]')`, "Sparkling water", "the name");
  await page.click(button(form, "Pantry"), "Pantry");
  await page.click(button(form, "Add"), "Add");
  await said("Sparkling water, added. In the pantry. The house will know it next time.");
  await page.fill(box, "4006381333931", "the barcode again");
  await page.press("Enter");
  await said("Sparkling water, one more. In the pantry.");
  assert.equal((await store()).house.find((h: any) => h.name === "Sparkling water").count, 2);
  // a level thing: its level opens
  await page.fill(box, "012345678905", "the milk's barcode");
  await page.press("Enter");
  await said("Whole milk is here, half. Set how full it is.");
  await page.waitFor(`${hitem("Whole milk")}.classList.contains("opened")`, "the milk's row opened");
  // wrong digits: plain words, nothing saved
  await page.fill(box, "012345678906", "a wrong barcode");
  await page.press("Enter");
  await said("Those numbers don't add up to a barcode.");
});

test("round two: how full a thing is shows on its row and has six steps in its menu; used up has an Undo, and so does thrown out", { skip: SKIP }, async () => {
  await page.click(`${hitem("Ketchup")}.querySelector(".kit-level")`, "how full the ketchup is");
  await page.waitFor(line("Quarter"), "the steps");
  assert.equal(await page.eval(`document.querySelectorAll('.ctx-menu [role="menuitemradio"]').length`), 6);
  await page.click(line("Quarter"), "Quarter");
  await said("Ketchup: quarter.");
  assert.match(await page.eval(`${hitem("Ketchup")}.querySelector(".kit-level").textContent`), /^Quarter/);
  await pick(`${hitem("Broccoli")}.querySelector(".kit-more")`, "Used up");
  await said("Broccoli: used up.");
  await page.click(button(`document.querySelector(".kit-undo")`, "Undo"), "Undo");
  await said("Broccoli is back in the house.");
  await page.waitFor(hitem("Broccoli"), "Broccoli back");
  // (fix pass, Neon 2: Thrown out has the same Undo, no confirm box)
  await pick(`${hitem("Broccoli")}.querySelector(".kit-more")`, "Thrown out");
  await said("Broccoli: thrown out.");
  assert.match(await page.eval(`document.querySelector(".kit-undo").textContent`), /Broccoli: thrown out/);
  await page.click(button(`document.querySelector(".kit-undo")`, "Undo"), "Undo");
  await said("Broccoli is back in the house.");
});

test("round two: the shopping list says Have it for what the house has, with no price, out of the total; Buy anyway counts it", { skip: SKIP }, async () => {
  const row = (name: string) => `[...document.querySelectorAll(".kit-item")].find((r) => r.querySelector(".kit-item-name")?.textContent === ${JSON.stringify(name)})`;
  const v = await store(), have = v.shop.items.find((i: any) => i.have);
  assert.ok(have, "the made-up kitchen has something the list needs");
  const look = () => page.eval(`(() => { const r = ${row(have.name)}; return [[...r.querySelectorAll(".kit-tag")].map((t) => t.textContent), r.querySelector(".kit-price")?.textContent ?? null]; })()`);
  assert.deepEqual(await look(), [["Have it"], null]);
  // no tick box on it, and Buy anyway in its menu
  assert.equal(await page.eval(`${row(have.name)}.querySelector('input[type="checkbox"]')`), null);
  await pick(`${row(have.name)}.querySelector(".kit-more")`, "Buy anyway");
  await said("buying it anyway");
  const after = (await store()).shop;
  assert.equal(after.total, v.shop.total + Math.round(have.price ?? 0), "counted again");
  assert.equal((await look())[0].includes("Have it"), false);
});

// ── round three, the final fix pass ──
const waitingRows = () => page.eval<{ code: string; draft: string }[]>(`[...document.querySelectorAll("form.kit-waiting")].map((f) => ({ code: f.querySelector(".kit-barcode").textContent, draft: f.querySelector('input[aria-label^="Name for"]').value }))`);
test("final pass (Astra M5): a name typed for a waiting scan stays with that scan; when it's let go and scanned again, the new one starts empty", { skip: SKIP }, async () => {
  const code = "0012000161155";
  await other({ kind: "scan", code, park: true, place: "pantry" });
  await bump();
  const row = `[...document.querySelectorAll("form.kit-waiting")].find((f) => f.querySelector(".kit-barcode").textContent === "0 12000 16115 5")`;
  await page.waitFor(row, "the waiting scan");
  await page.fill(`${row}.querySelector('input[aria-label^="Name for"]')`, "Seltzer", "a name, not saved yet");
  // someone else lets that scan go and scans the same barcode again
  const u = (await store()).unnamed.find((x: any) => x.code === code);
  await other({ kind: "unnamed.drop", code, wait: u.id });
  await other({ kind: "scan", code, park: true, place: "fridge" });
  await bump();
  const rows = await waitingRows();
  assert.deepEqual(rows.filter((r) => r.code === "0 12000 16115 5").map((r) => r.draft), [""], "the new scan starts with an empty box");
});

test("final pass (Neon S4): a picked thing someone else used up is said once; Clear takes the words away, and your own batch never says it", { skip: SKIP }, async () => {
  await pick(HOUSE_MENU, "Pick several");
  const pickBox = (name: string) => `${hitem(name)}.querySelector("input.kit-pick")`;
  const note = `document.querySelector(".kit-pickbar")?.textContent.includes("came off your picks")`;
  await page.click(pickBox("Lettuce"), "pick Lettuce");
  await page.click(pickBox("Ketchup"), "pick Ketchup");
  const lettuce = (await store()).house.find((h: any) => h.name === "Lettuce" && !h.gone);
  await other({ kind: "house.gone", id: lettuce.id, rev: lettuce.rev, how: "used" });
  await bump();
  await page.waitFor(note, "the picks notice");
  await page.click(button(`document.querySelector(".kit-pickbar")`, "Clear"), "Clear");
  assert.equal(await page.eval(note), false, "Clear takes the notice away");
  // two of your own, used up in one press: nothing "came off your picks"
  await page.click(pickBox("Broccoli"), "pick Broccoli");
  await page.click(pickBox("Tortillas"), "pick Tortillas");
  await page.click(button(`document.querySelector(".kit-pickbar")`, "Used up"), "Used up");
  await said("2 used up.");
  await pick(HOUSE_MENU, "Pick several");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await page.eval(note), false, "your own batch isn't a thing that came off your picks");
  await page.click(button(house, "Done picking"), "Done picking");
});
