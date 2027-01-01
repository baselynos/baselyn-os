// The Calendar page in a real browser, on a throwaway OS with made-up dates: the month, a day, the list, the filter, a
// tick, the side panel, and a phone's width. The rules and the route: calendar.test.ts. `npm test` runs it when Chrome is
// there and skips it, saying why, when it isn't. BWOS_SHOTS=<folder> keeps pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { dayKey, shiftDay } from "../src/lib/when.ts";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS;

const today = dayKey(Date.now()), soon = shiftDay(today, 2);
let dist = "", chrome: Browser | null = null, box: Box, child: ChildProcess, api: ReturnType<typeof client>;
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => { c.features = { ...c.features, calendar: true, jot: true, content: true }; });
  [child, chrome] = await Promise.all([start(box, { BWOS_DIST: dist }), launch((found as { bin: string }).bin)]);
  api = client(box);
  const add = async (text: string, dueAt: string) => assert.equal((await api.post("/os/api/jot", { kind: "remind", text, dueAt })).status, 200);
  await add("Call the print shop", new Date(Date.parse(`${soon}T18:00:00Z`)).toISOString());
  await add("Water the lemon tree", new Date(Date.parse(`${soon}T20:30:00Z`)).toISOString());
  for (let i = 0; i < 4; i++) await add(`Box ${i + 1} to the porch`, new Date(Date.parse(`${shiftDay(today, 4)}T18:0${i}:00Z`)).toISOString());
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});
after(async () => {
  await chrome?.close().catch(() => {});
  if (child) await stop(child).catch(() => {});
  if (dist) rmSync(dist, { recursive: true, force: true });
});

async function calendar(size = { width: 1280, height: 860 }, look: { mobile?: boolean } = {}) {
  const page = await chrome!.newPage(size, look);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=calendar`);
  await page.waitFor(`document.querySelector(".cv .cv-day.today")`, "the month", 20_000);
  await page.waitFor(`!/Reading your calendars/.test(document.querySelector(".cv").textContent)`, "the dates");
  await page.settle();
  return page;
}
const shot = async (page: Page, name: string) => { if (SHOTS) writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); };
const button = (words: string, inside = ".cv") => `[...document.querySelectorAll(${JSON.stringify(`${inside} button`)})].find((b) => b.textContent.trim() === ${JSON.stringify(words)})`;
const labelled = (label: string) => `document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)})`;
const press = (page: Page, what: string) => page.eval(`(${what}).click()`);
const rows = (page: Page) => page.eval<string[]>(`[...document.querySelectorAll(".cv-list .cv-row")].map((r) => r.querySelector(".list-row-title").textContent.trim())`);
const dayCell = (day: string) => `document.querySelector('.cv-day time[datetime="${day}"]').closest("button")`;
/** The month on screen has the day: turn to it when it's in the next one. */
async function goTo(page: Page, day: string) {
  if (!await page.eval<boolean>(`!!document.querySelector('.cv-day:not(.outside) time[datetime="${day}"]')`)) {
    await press(page, labelled("Next month"));
    await page.waitFor(`document.querySelector('.cv-day:not(.outside) time[datetime="${day}"]')`, "the next month");
  }
  await page.waitFor(`/[1-9]\\d* items?/.test(${dayCell(day)}.getAttribute("aria-label"))`, "that day's things");
  await press(page, dayCell(day));
}

test("the month shows what's on a day, and the page sits still when nothing changes", { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await calendar();
  await goTo(page, soon);
  assert.deepEqual(await rows(page), ["Call the print shop", "Water the lemon tree"]);
  assert.match(await page.eval<string>(`${dayCell(soon)}.getAttribute("aria-label")`), /2 items/);
  const crowded = shiftDay(today, 4);
  assert.match(await page.eval<string>(`document.querySelector('.cv-day time[datetime="${crowded}"]')?.closest("button").textContent ?? "+1"`), /\+\d/, "a cell with more than fits says how many more");
  await shot(page, "1-month");
  // nothing on the page is being redrawn over and over
  const changes = await page.eval<number>(`new Promise((done) => { let n = 0; const seen = new MutationObserver((m) => { n += m.length; }); seen.observe(document.querySelector(".cv"), { subtree: true, childList: true, attributes: true, characterData: true }); setTimeout(() => { seen.disconnect(); done(n); }, 1500); })`);
  assert.ok(changes < 5, `${changes} changes in a second and a half`);
});

test("a tick is kept, shows at once, and is there after a reload", { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await calendar();
  await goTo(page, soon);
  const tick = labelled("Completed: Call the print shop");
  await page.waitFor(`${tick}?.getAttribute("aria-disabled") === "false"`, "the ticks");
  await press(page, tick);
  await page.waitFor(`${tick}.getAttribute("aria-checked") === "true" && ${tick}.getAttribute("aria-busy") === "false"`, "the tick saved");
  assert.equal((await api.get("/os/api/calendar/checkoffs")).data.completed.length, 1);
  const again = await calendar();
  await goTo(again, soon);
  await again.waitFor(`${tick}?.getAttribute("aria-checked") === "true"`, "the tick after a reload");
  await press(again, tick);
  await again.waitFor(`${tick}.getAttribute("aria-checked") === "false" && ${tick}.getAttribute("aria-busy") === "false"`, "the tick taken back");
  assert.deepEqual((await api.get("/os/api/calendar/checkoffs")).data.completed, []);
});

test("the list, a thing opened, and the filter; something coming up opens from the side panel", { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await calendar();
  const side = (words: string) => `[...document.querySelectorAll("button.row")].find((b) => b.textContent.includes(${JSON.stringify(words)}))`;
  await page.waitFor(side("Call the print shop"), "what's coming up");
  await press(page, side("Call the print shop"));
  await page.waitFor(`/Call the print shop/.test(document.querySelector("dialog[open]")?.textContent ?? "")`, "the thing opened");
  assert.match(await page.eval<string>(`document.querySelector("dialog[open]").textContent`), /Reminders · Due · Free/);
  await shot(page, "2-opened");
  await press(page, `document.querySelector("dialog[open] [aria-label='Close']")`);
  await page.waitFor(`!document.querySelector("dialog[open]")`, "it closed");
  await press(page, button("Agenda"));
  await page.waitFor(`document.querySelector(".cv-agenda .cv-row")`, "the list");
  assert.ok((await rows(page)).includes("Call the print shop"));
  await shot(page, "3-agenda");
  await press(page, button("Filter"));
  await page.waitFor(`document.querySelector(".cv-fields input[type='search']")`, "the filter");
  await page.fill(`document.querySelector(".cv-fields input[type='search']")`, "lemon");
  await page.waitFor(`document.querySelectorAll(".cv-agenda .cv-row").length === 1`, "one thing left");
  assert.deepEqual(await rows(page), ["Water the lemon tree"]);
  await press(page, button("Clear the filter", ".cv-fields"));
  await page.waitFor(`document.querySelectorAll(".cv-agenda .cv-row").length > 1`, "everything again");
});

test("on a phone it fits across, in the month and in the list", { skip: SKIP, timeout: 300_000 }, async () => {
  const page = await calendar({ width: 390, height: 844 }, { mobile: true });
  const across = () => page.eval<number>(`document.documentElement.scrollWidth - innerWidth`);
  assert.ok(await across() <= 0);
  await goTo(page, soon);
  await shot(page, "4-phone-month");
  await press(page, button("Agenda"));
  await page.waitFor(`document.querySelector(".cv-agenda .cv-row")`, "the list");
  assert.ok(await across() <= 0);
  await shot(page, "5-phone-agenda");
});
