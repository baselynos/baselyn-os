// The sidebar's groups and Settings' groups on screen (Settings "looks like too much"): one button for areas that belong together, a tab for each at the top
// of the page, the last one you used, Music and Web behind More, and the switch that puts every button back; Settings in
// six groups, with Find a setting. The built UI on a real OS server, in Chrome (lib/nav-groups.ts has its own unit test).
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

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null;
const pages: Page[] = [];
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => { c.features = { ...(c.features ?? {}), school: true, pages: true, music: true, spaces: false }; c.terminals = true; });
  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin);
});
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

const q = JSON.stringify;
const open = async (link: string, size = { width: 1280, height: 1000 }, prefs: Record<string, unknown> = {}, touch = false) => {
  const page = await chrome!.newPage(size, { mobile: touch });
  pages.push(page);
  await page.init(`if (!sessionStorage.getItem("t")) { sessionStorage.setItem("t", "1"); localStorage.clear(); localStorage.setItem("bwos.prefs.v1", ${q(JSON.stringify(prefs))}); }`);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?${link}`);
  await page.waitFor(`document.querySelector(".app .activity .act-btn")`, "the OS on screen", 20_000);
  await page.settle();
  return page;
};
const bar = (p: Page) => p.eval<string[]>(`[...document.querySelectorAll(".activity .act-btn")].filter((b) => b.offsetParent !== null).map((b) => b.getAttribute("aria-label"))`);
const act = (label: string) => `document.querySelector('.activity .act-btn[aria-label=${q(label)}]')`;
const tabs = (p: Page) => p.eval<string[]>(`[...document.querySelectorAll(".area-tabs button")].map((b) => b.textContent.trim())`);
const areaTab = (label: string) => `[...document.querySelectorAll(".area-tabs button")].find((b) => b.textContent.trim() === ${q(label)})`;
const view = (p: Page, id: string) => p.waitFor(`document.querySelector(".app").dataset.view === ${q(id)}`, `${id} open`);

test("one button for areas that belong together: its tabs, the one you used last, and one press to close the side panel", { skip: SKIP }, async () => {
  const p = await open("view=command");
  const names = await bar(p);
  for (const gone of ["Calendar", "Studio", "Library", "Office", "Jot", "Memory", "Pages", "Music", "Web"]) assert.ok(!names.includes(gone), `${gone} is inside a group (${names.join(", ")})`);
  for (const there of ["Command", "Projects", "Content", "Files", "Notes", "More", "Settings", "Terminal"]) assert.ok(names.includes(there), `${there} is on the bar (${names.join(", ")})`);
  assert.ok(names.length <= 16, `a short bar (${names.length})`);

  await p.click(act("Files"), "Files");
  await view(p, "files");
  assert.deepEqual(await tabs(p), ["Files", "Library", "Office", "Artifacts"]);
  await p.click(areaTab("Library"), "the Library tab");
  await view(p, "library");
  assert.equal(await p.eval(`${act("Files")}.classList.contains("active")`), true, "Files stays lit in Library");
  assert.equal(await p.eval(`${areaTab("Library")}.classList.contains("on")`), true);
  await p.click(act("Projects"), "Projects");
  await view(p, "projects");
  await p.click(act("Files"), "Files again");
  await view(p, "library");
  assert.equal(await p.eval(`!!document.querySelector(".main.side-hidden")`), false);
  await p.click(act("Files"), "Files, already open");
  await p.waitFor(`document.querySelector(".main.side-hidden")`, "the side panel closed");
  await view(p, "library");
  // the number keys follow the bar's buttons
  const at = names.filter((n) => n !== "More").indexOf("Content") + 1;
  await p.eval(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "${at}", metaKey: true, bubbles: true, cancelable: true }))`);
  await view(p, "content");
  assert.deepEqual(p.errors, []);
});

// on the row of open tabs over the group's own.
test("no row of open tabs: something opened gets one bar with the way back to where it was opened from, and what else is open", { skip: SKIP }, async () => {
  const files = await open("view=files");
  assert.deepEqual(await files.eval(`[...document.querySelectorAll(".center-body > :not(.editor)")].map((e) => e.className)`), ["area-tabs"], "one row over an area: its group's");
  await files.close(); pages.splice(pages.indexOf(files), 1);
  const page = await open("demo&view=command");
  const shown = () => page.eval<string[]>(`[...document.querySelectorAll(".center-body > :not(.editor)")].map((e) => e.className)`);
  assert.deepEqual(await shown(), [], "demo mode has no Calendar, so Command has no row at all");
  const back = `document.querySelector(".open-bar .open-back")`, name = `document.querySelector(".open-bar .open-name")?.textContent`;
  await page.click(`document.querySelector(".fleet-row")`, "an agent on Command");
  await page.waitFor(back, "the bar over the agent");
  assert.deepEqual(await shown(), ["open-bar"], "one row over an agent too");
  const agent = await page.eval<string>(name);
  assert.equal(await page.eval(`${back}.textContent.trim()`), "Command", "back to where it was opened, not to Crew");
  await page.click(back, "Back");
  await view(page, "command");
  assert.deepEqual(await shown(), []);

  // one left open for another: the way back is still its own, and the other is in the list (and in ⌘K)
  await page.click(`document.querySelector(".fleet-row")`, "the agent again");
  await page.click(act("Projects"), "Projects");
  await view(page, "projects");
  assert.ok(!(await shown()).includes("open-bar"), "an area has no way back over it");
  await page.click(`document.querySelector(".pj-card")`, "a project");
  await page.waitFor(`${back} && ${name} !== ${q(agent)}`, "the project's bar");
  assert.equal(await page.eval(`${back}.textContent.trim()`), "Projects");
  await page.click(`document.querySelector('.open-bar [aria-haspopup="menu"]')`, "1 more open");
  await page.click(`[...document.querySelectorAll(".ctx-item")].find((b) => b.textContent.includes(${q(agent)}))`, "the agent in the list");
  await page.waitFor(`${name} === ${q(agent)}`, "the agent, from the list");
  await page.click(back, "Back");
  await view(page, "command");
  assert.deepEqual(page.errors, []);
  await page.close(); pages.splice(pages.indexOf(page), 1); // every open page holds its own connections to the server: too many and the next one waits for ever
});

test("More holds Music and Web, and a short window's last buttons too, each still reachable", { skip: SKIP }, async () => {
  const p = await open("view=command", { width: 1280, height: 420 });
  const names = await bar(p);
  assert.ok(names.includes("More"));
  await p.click(act("More"), "More");
  await p.waitFor(`document.querySelector(".ctx-menu")`, "More's menu");
  const menu = await p.eval<string[]>(`[...document.querySelectorAll(".ctx-menu .ctx-item")].map((b) => b.textContent.trim())`);
  for (const label of ["Music", "Web", ...["Finance", "Notes", "Files"].filter((x) => !names.includes(x))]) assert.ok(menu.some((m) => m.startsWith(label)), `${label} is in More (${menu.join(", ")})`);
  const rail = await p.eval<[number, number]>(`[Math.max(...[...document.querySelectorAll(".activity .act-btn")].map((b) => b.getBoundingClientRect().bottom)), document.querySelector(".statusbar")?.getBoundingClientRect().top ?? innerHeight]`);
  assert.ok(rail[0] <= rail[1] + 0.5, `the bar ends at the foot of the window (${rail})`);
  await p.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.trim() === "Music")`, "Music");
  await view(p, "music");
  assert.equal(await p.eval(`${act("More")}.classList.contains("active")`), true, "More is lit for Music");
  assert.deepEqual(await tabs(p), [], "no tabs: More isn't a group of areas");
});

test("Settings → Sidebar: hide one area, turn the groups off, and every button is back in its place", { skip: SKIP }, async () => {
  const p = await open("view=settings&section=sidebar"), notes = `document.querySelector(${JSON.stringify(`.set-nav-row button[aria-label="Show or hide what's in Notes"]`)})`;
  await p.waitFor(notes, "Settings, drawn once its own piece is there");
  await p.click(notes, "what's in Notes");
  await p.waitFor(`document.querySelector(".ctx-menu .ctx-item")`, "its areas");
  await p.click(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.textContent.trim() === "Memory")`, "Memory");
  await p.click(act("Notes"), "Notes");
  await view(p, "jot");
  assert.deepEqual(await tabs(p).then((t) => t.includes("Memory")), false);
  await p.click(act("Settings"), "Settings");
  await p.waitFor(`document.querySelector('[role="switch"][aria-label^="Group areas"]')`, "Group areas");
  await p.click(`document.querySelector('[role="switch"][aria-label^="Group areas"]')`, "Group areas");
  await p.waitFor(act("Library"), "Library has its own button");
  const names = await bar(p);
  for (const back of ["Files", "Library", "Office", "Jot", "Pages", "Music", "Web"]) assert.ok(names.includes(back) || names.includes("More"), `${back} is back`);
  assert.ok(!names.includes("Notes") && !names.includes("Memory"));
  await p.click(act("Library"), "Library");
  await view(p, "library");
  assert.deepEqual(await tabs(p), [], "no group tabs");
});

test("Settings: six groups, their pages, an old link, and Find a setting", { skip: SKIP }, async () => {
  const p = await open("view=settings&section=general"); // a link from before the split
  await p.waitFor(`[...document.querySelectorAll(".set-label")].some((x) => x.textContent === "Open on")`, "Start-Up");
  const groups = await p.eval<string[]>(`[...document.querySelectorAll(".set-group")].map((b) => b.getAttribute("aria-label"))`);
  assert.deepEqual(groups, ["Look", "Areas", "Crew and AI", "Phones and Alerts", "Accounts", "System"]);
  assert.equal(await p.eval(`document.querySelector(".set-group.selected").getAttribute("aria-label")`), "System");
  await p.click(`document.querySelector('.set-group[aria-label="Look"]')`, "Look");
  assert.deepEqual(await p.eval(`[...document.querySelectorAll(".set-pages [role=tab]")].map((b) => b.textContent)`), ["Appearance", "Sidebar"]);
  await p.fill(`document.querySelector(".set-find input")`, "banner", "Find a setting");
  await p.waitFor(`document.querySelector(".set-find-list [role=option]")`, "what it found");
  await p.click(`[...document.querySelectorAll(".set-find-list [role=option]")].find((b) => b.textContent.startsWith("Banners at the top"))`, "Banners at the top");
  await p.waitFor(`document.querySelector(".set-found .set-label")?.textContent === "Banners at the top"`, "the setting marked on its page");
  assert.equal(await p.eval(`document.querySelector(".set-group.selected").getAttribute("aria-label")`), "Phones and Alerts");
  assert.deepEqual(p.errors, []);
});

test("a phone: the same groups along the bottom, the tabs a finger's size, and nothing runs off the side", { skip: SKIP }, async () => {
  const p = await open("view=files", { width: 390, height: 844 }, {}, true);
  assert.ok((await bar(p)).includes("Files"));
  const box2 = await p.eval<{ tall: number; wide: boolean }>(`({ tall: Math.min(...[...document.querySelectorAll(".area-tabs button")].map((b) => b.getBoundingClientRect().height)), wide: document.documentElement.scrollWidth <= innerWidth + 1 })`);
  assert.ok(box2.tall >= 40 && box2.wide, JSON.stringify(box2));
  await p.goto(`${box.base}/?view=settings&section=voice`);
  await p.waitFor(`document.querySelector(".set-tabs [role=tab]") && document.querySelector(".set-pages [role=tab]")`, "both rows of Settings' tabs");
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= innerWidth + 1`), true);
});

test("a section opened from a scrolled one starts at its top", { skip: SKIP }, async () => {
  const p = await open("demo&view=content", { width: 1280, height: 620 });
  const row = (label: string) => `[...document.querySelectorAll(".side .row")].find((b) => b.textContent.trim().startsWith(${q(label)}))`;
  const title = (label: string) => p.waitFor(`document.querySelector(".editor .page-title")?.textContent.trim() === ${q(label)}`, `${label} open`);
  await p.click(row("Today"), "Today");
  await title("Today");
  for (const [to, from] of [["YouTube", "Today"], ["Today", "YouTube"]]) {
    await p.waitFor(`(() => { const e = document.querySelector(".editor"); e.scrollTop = 60; return e.scrollTop === 60; })()`, `${from} scrolled down`);
    await p.click(row(to), to);
    await title(to);
    await p.settle();
    assert.equal(await p.eval(`document.querySelector(".editor").scrollTop`), 0, `${to} at its top, after ${from} was scrolled down`);
  }
});
