// A long press on an iPad (with the Pencil): on what opens an OS menu (data-ctx: a tab, a sidebar
// entry, a file, a page in the tree…), a finger's or the Pencil's long press opens the menu and nothing else: no text
// selection, no callout, no drag lift. Text elsewhere (a chat reply, a Music note) still selects, and a mouse keeps
// every menu element exactly as before. The built UI on a real OS server, in Chrome as a touch screen and as a computer.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

const at = "2026-11-07T00:00:00.000Z";
let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null;
const pages: Page[] = [];
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => { c.features = { ...(c.features ?? {}), music: true, pages: true }; });
  mkdirSync(join(box.dir, "data"), { recursive: true });
  // one made-up song whose note is long enough to be cut (an opened note stays selectable)
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([{ id: "mlist00001", name: "Liked songs", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at, tracks: [{
    id: "t000000001", url: null, query: null, found: "search", videoId: null, videoTitle: null, title: "Midnight Lanterns", artist: "Coral Avenue", album: "", albumArtist: "", track: null, disc: null, year: "", genre: "",
    isrc: null, spotifyId: null, state: "done", stage: null, progress: null, error: null, file: "Music/Coral Avenue/Midnight Lanterns.mp3", duration: null, tried: [], replacing: null,
    check: { state: "look", reason: "Tried 3 others; none was the song (Shazam heard a different song: The Made Up Orchestra - A Much Longer Song Title Than This One, and the length is 72 s longer than the song)", by: "shazam", at, heard: null, expected: null, length: null, trimmed: null, exact: false },
    addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at,
  }] }]));
  srv = await start(box, { BWOS_DIST: dist });
  // two made-up pages in the tree, to move with the menu
  const api = client(box);
  for (const title of ["First made-up page", "Second made-up page"]) assert.ok((await api.post("/os/api/pages", { title })).data?.id, `made ${title}`);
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

const open = async (touch: boolean) => {
  const page = await chrome!.newPage(touch ? { width: 820, height: 1180 } : { width: 1280, height: 860 }, { mobile: touch });
  pages.push(page);
  if (touch) await page.touchOnly();
  await page.smallIpadFit(false); // the natural iPad size: the small-iPad fit has its own test (ipad-fit-browser)
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(`localStorage.setItem("bwos.prefs.v1", JSON.stringify({ ...JSON.parse(localStorage.getItem("bwos.prefs.v1") || "{}"), navGrouped: false }))`); // a button for every area, so Music has its own
  await page.goto(`${box.base}/?view=music`);
  await page.waitFor(`document.querySelector(".mu-song .mu-state") && document.querySelector(".act-btn[data-ctx]")`, "the OS with its sidebar", 30_000);
  return page;
};
const style = (sel: string, prop: string) => `(() => { const el = ${sel}; return el ? getComputedStyle(el).getPropertyValue(${JSON.stringify(prop)}) : null; })()`;
const musicEntry = `document.querySelector('.act-btn[data-ctx][aria-label="Music"]')`;
const menuTitle = `document.querySelector(".ctx-menu .ctx-title")?.textContent ?? null`;

test("on a touch screen, a long press on a sidebar entry opens its menu and selects nothing", { skip: SKIP }, async () => {
  const page = await open(true);
  assert.equal(await page.eval(`document.documentElement.dataset.input ?? null`), null, "nothing pressed yet: the computer's styles");
  await page.longPress(musicEntry, 700, "the Music entry in the sidebar");
  await page.waitValue(menuTitle, "Music", "the sidebar entry's menu");
  assert.equal(await page.eval(`document.documentElement.dataset.input`), "touch");
  assert.equal(await page.eval(`window.getSelection().toString()`), "", "no text selected");
  assert.equal(await page.eval(style(musicEntry, "user-select")), "none");
  assert.equal(await page.eval(style(musicEntry, "-webkit-user-drag")), "none", "a long press is the menu, not a drag");
  assert.equal(await page.eval(`${musicEntry}.getAttribute("draggable")`), "false", "not draggable while a finger is in use");
  await page.press("Escape");
  await page.waitValue(menuTitle, null, "the menu closed");
  // text people copy stays selectable: a note in Music (and a chat reply, which has no OS menu)
  await page.tap(`document.querySelector(".mu-song .mu-state")`, "a song's Needs a look");
  await page.waitFor(`document.querySelector(".mu-open .mu-why")`, "why, under the song");
  assert.notEqual(await page.eval(style(`document.querySelector(".mu-open .mu-why")`, "user-select")), "none");
  assert.notEqual(await page.eval(style(`document.querySelector(".editor .page")`, "user-select")), "none", "the page's own text selects");
  // a name with words behind it (the page's title) is the exception: a hold shows them, so it selects nothing
  const title = `document.querySelector(".editor .page h1")`, words = `${title}.closest(":has(> .help)")?.querySelector(":scope > .help")`;
  assert.equal(await page.eval(`!!${words}?.textContent.trim()`), true, "the title has words behind it");
  assert.equal(await page.eval(style(title, "user-select")), "none");
  await page.longPress(title, 700, "the page's title");
  await page.waitFor(`document.querySelector(".help-pop")?.textContent === ${words}.textContent`, "the title's words, on a hold");
  assert.equal(await page.eval(`window.getSelection().toString()`), "", "a hold on the title selects nothing");
  assert.deepEqual(page.errors, []);
});

test("with a mouse nothing changes: the same entry selects and drags as before", { skip: SKIP }, async () => {
  const page = await open(false);
  await page.mouse(`document.querySelector("main h1, h1")`, "the page title");
  assert.equal(await page.eval(`document.documentElement.dataset.input`), "mouse");
  assert.notEqual(await page.eval(style(musicEntry, "-webkit-user-drag")), "none");
  assert.equal(await page.eval(`${musicEntry}.getAttribute("draggable")`), "true", "a mouse still drags it to reorder");
  // right-click still opens the same menu
  const at = await page.eval<[number, number]>(`(() => { const r = ${musicEntry}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  await page.eval(`${musicEntry}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: ${at[0]}, clientY: ${at[1]} }))`);
  await page.waitValue(menuTitle, "Music", "the right-click menu");
  assert.deepEqual(page.errors, []);
});

// Pages: a page in the tree drags to reorder with a mouse; with a finger the long press is its menu, so the menu moves it
const openPages = async (touch: boolean) => {
  const page = await chrome!.newPage(touch ? { width: 820, height: 1180 } : { width: 1280, height: 860 }, { mobile: touch });
  pages.push(page);
  if (touch) await page.touchOnly();
  await page.smallIpadFit(false); // the natural iPad size: the small-iPad fit has its own test (ipad-fit-browser)
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=pages`);
  await page.waitFor(`document.querySelectorAll(".pg-tree-row[data-ctx]").length >= 2`, "the page tree", 30_000);
  return page;
};
const treeRow = (title: string) => `[...document.querySelectorAll(".pg-tree-row[data-ctx]")].find((r) => r.textContent.includes(${JSON.stringify(title)}))`;
const order = `[...document.querySelectorAll(".pg-tree-row[data-ctx] .ellipsis")].map((r) => r.textContent.trim()).filter((t) => t.includes("made-up page")).join(" | ")`;
const items = `[...document.querySelectorAll(".pg-list-i .pg-list-t b")].map((b) => b.textContent)`;

test("on a touch screen, a page in the tree isn't dragged: its long-press menu has Move up and Move down, which move it", { skip: SKIP }, async () => {
  const page = await openPages(true);
  assert.equal(await page.eval(order), "First made-up page | Second made-up page");
  await page.longPress(treeRow("Second made-up page"), 700, "the second page in the tree");
  await page.waitFor(`${items}.includes("Move up")`, "the page's menu with Move up");
  assert.equal(await page.eval(`window.getSelection().toString()`), "", "no text selected");
  assert.ok((await page.eval<string[]>(items)).includes("Move down"));
  assert.equal(await page.eval(`${treeRow("Second made-up page")}.getAttribute("draggable")`), "false", "a long press is the menu, not a drag");
  await page.tap(`[...document.querySelectorAll(".pg-list-i")].find((b) => b.textContent.includes("Move up"))`, "Move up");
  await page.waitValue(order, "Second made-up page | First made-up page", "the page moved up");
  assert.deepEqual(page.errors, []);
});

test("with a mouse the page tree is as before: drag to reorder, and the right-click menu has no Move up", { skip: SKIP }, async () => {
  const page = await openPages(false);
  await page.mouse(treeRow("First made-up page"), "a page in the tree");
  assert.equal(await page.eval(`document.documentElement.dataset.input`), "mouse");
  assert.equal(await page.eval(`${treeRow("First made-up page")}.getAttribute("draggable")`), "true");
  const at = await page.eval<[number, number]>(`(() => { const r = ${treeRow("First made-up page")}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
  await page.eval(`${treeRow("First made-up page")}.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: ${at[0]}, clientY: ${at[1]} }))`);
  await page.waitFor(`${items}.includes("Rename")`, "the page's right-click menu");
  assert.ok(!(await page.eval<string[]>(items)).includes("Move up"), "no Move up for a mouse: it drags");
  assert.deepEqual(page.errors, []);
});
