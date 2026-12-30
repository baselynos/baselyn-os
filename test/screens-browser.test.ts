// Screens on demand (src/screens.tsx, src/lib/pieces.tsx, src/lib/warm.ts): the page opens with the shell and the screen in
// front only; a pointer, the focus or a finger on the way to an area fetches it before the press; the rest comes by
// itself once the page is quiet, and never on a connection that asks to be spared. A piece that's gone (a window from
// before an update) says so in its own panel, comes back when it's there again, and never reloads over typed words.
// Built UI, real OS server, headless Chrome.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const BUILT = existsSync(join(process.env.BWOS_TEST_DIST ?? "", "index.html")) ? process.env.BWOS_TEST_DIST! : "";

let box: Box, srv: ChildProcess | undefined, chrome: Browser | null = null, assets = "", kept = "";
const dist = mkdtempSync(join(tmpdir(), "bwos-dist-")), pages: Page[] = [];
before(async () => {
  if (SKIP) return;
  if (BUILT) cpSync(BUILT, dist, { recursive: true }); // (a copy: this test takes files out of it)
  else await (await import("vite")).build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  srv = await start(box, { BWOS_DIST: dist });
  assets = join(dist, "assets"); kept = join(box.dir, "data", "ui-pieces", "files");
  chrome = await launch((found as { bin: string }).bin);
});
afterEach(async () => { for (const p of pages.splice(0)) await p.close().catch(() => {}); });
after(async () => {
  await chrome?.close();
  if (srv && srv.exitCode === null) await stop(srv);
  for (const d of [dist, box?.dir]) if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const SPARE = `Object.defineProperty(navigator, "connection", { value: { saveData: true, effectiveType: "4g" }, configurable: true })`;
/** `spare`: a connection that says Save-Data, so nothing comes that wasn't asked for (and the tests can see what was). */
async function open(o: { spare?: boolean } = {}) {
  const page = await chrome!.newPage({ width: 1280, height: 860 });
  pages.push(page);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.clearCache();
  if (o.spare) await page.init(SPARE);
  await page.init(`try { if (!sessionStorage.__set) { sessionStorage.__set = 1; localStorage.removeItem("bwos.layout.v1"); } } catch {}`); // (Command, not where the last test left off)
  await page.goto(`${box.base}/`);
  await page.waitFor(`document.querySelector(".center .page-title, .center h1")`, "Command", 20_000);
  return page;
}
const pieceOf = (view: string) => new RegExp(`/assets/${view}-[A-Za-z0-9_-]+\\.js`);
/** How often the OS was asked for it (a piece is fetched, then run out of the browser's own cache: that's once). */
const asked = (page: Page, view: string) => page.served.filter((x) => pieceOf(view).test(x)).length;
/** The bar's button that opens this area (a group's button says where it goes in data-warm too). */
const bar = (view: string) => `document.querySelector('.activity [data-warm="view:${view}"]')`;
const until = async (ok: () => boolean, what: string, ms = 10_000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (ok()) return; throw new Error(`Waited for ${what}`); };
const quiet = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("the page opens with the shell and the screen in front; an area comes on hover, on focus and on a press, once", { skip: SKIP }, async () => {
  const page = await open({ spare: true });
  await quiet(1500);
  for (const v of ["calendar", "library", "settings", "studio", "pages"]) assert.equal(asked(page, v), 0, `${v} isn't fetched before it's wanted`);
  assert.equal(asked(page, "command"), 1, "the screen in front, named in the page and asked for once");

  const areas = await page.eval<string[]>(`[...document.querySelectorAll('.activity [data-warm^="view:"]')].map((b) => b.dataset.warm.slice(5))`);
  const [one, two] = areas.filter((v) => !["command", "agents", "projects"].includes(v) && readdirSync(assets).some((f) => pieceOf(v).test(`/assets/${f}`)));
  assert.ok(one && two, `areas on the bar: ${areas}`);
  const over = (v: string) => page.eval(`${bar(v)}.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }))`);
  await over(one);
  await quiet(400);
  assert.equal(asked(page, one), 0, "a connection that asks to be spared: nothing on a guess, a pointer passing over included");
  await page.eval(`document.body.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })); navigator.connection.saveData = false`); // (the quiet lot has stopped for good by now)
  await over(one);
  await until(() => asked(page, one) === 1, `${one} on hover`);
  await page.eval(`${bar(two)}.focus()`);
  await until(() => asked(page, two) === 1, `${two} on focus`);
  await quiet(300);
  // it's there already: the press draws it in the same turn, with no "Loading" in between
  assert.equal(await page.eval(`(() => { ${bar(one)}.click(); return new Promise((r) => requestAnimationFrame(() => r([...document.querySelectorAll(".center .empty")].some((e) => /Loading/.test(e.textContent)) || !document.querySelector(".editor").children.length))); })()`), false);
  await page.waitFor(`document.querySelector('.app[data-view="${one}"]')`, one);
  assert.equal(asked(page, one), 1, "asked for once in all");
  assert.deepEqual(page.errors, []);
});

test("once the first screen is up the rest comes by itself, one at a time", { skip: SKIP }, async () => {
  const page = await open();
  await until(() => ["calendar", "library", "settings", "pages"].every((v) => asked(page, v) > 0), "the other areas", 20_000);
  await quiet(1500);
  const files = page.served.filter((x) => x.includes("/assets/"));
  assert.equal(new Set(files).size, files.length, "no file twice");
  assert.deepEqual(page.errors, []);
});

test("on a slow line only the page says it's loading; the side panel stays empty until it's there", { skip: SKIP }, async () => {
  const page = await open({ spare: true });
  await page.link({ ms: 1500, mbps: 5 });
  await page.click(bar("settings"), "Settings");
  await page.waitFor(`/Loading/.test(document.querySelector(".center").textContent)`, "the page says so", 5000);
  await quiet(300);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll('.main [title="Loading…"], .main .empty[role=status]')].filter((e) => e.offsetParent).map((e) => e.closest("aside") ? "side" : "page").filter((x, i, a) => a.indexOf(x) === i)`), ["page"]);
  assert.ok(await page.eval(`document.querySelector("aside.side").offsetParent !== null`), "the side panel is open");
  await page.link({ ms: 0, mbps: 1000 });
  await page.waitFor(`document.querySelector(".center h1")`, "Settings", 20_000);
});

/** This area's piece out of the build and out of what's kept, as after an update from long ago; put back by what's returned. */
function without(view: string) {
  const files = readdirSync(assets).filter((f) => new RegExp(`^${view}-[A-Za-z0-9_-]+\\.(js|css)`).test(f));
  assert.ok(files.length, `${view} has a piece`);
  const all = [assets, kept].flatMap((d) => files.map((f) => join(d, f)).filter((f) => existsSync(f)));
  for (const f of all) renameSync(f, `${f}.away`);
  return () => { for (const f of all) if (existsSync(`${f}.away`)) renameSync(`${f}.away`, f); };
}
const inCenter = (words: string) => `document.querySelector(".center").textContent.includes(${JSON.stringify(words)})`;
const press = (text: string) => `[...document.querySelectorAll("button")].filter((b) => b.textContent.trim() === ${JSON.stringify(text)} && b.offsetParent).at(-1)`;

test("what comes by itself leaves room for a press: two files at a time once Crew is here, and one that's wanted meanwhile comes at full speed", { skip: SKIP }, async () => {
  const page = await open({ spare: true }); // (nothing quiet on this load: the slow line is put on first)
  const now = new Map<string, string>();
  let crew = false, most = 0;
  page.hear("Network.requestWillBeSent", (p) => {
    if (/\/comms\/profiles$/.test(p.request.url)) crew = true; // (asked for right after Crew's own files)
    if (/\/assets\//.test(p.request.url) && /^(Fetch|Stylesheet)$/.test(p.type)) { now.set(p.requestId, p.request.url); if (crew) most = Math.max(most, now.size); }
  });
  for (const over of ["Network.loadingFinished", "Network.loadingFailed"]) page.hear(over, (p) => { now.delete(p.requestId); });
  await page.init(`Object.defineProperty(navigator, "connection", { value: { saveData: false, effectiveType: "4g" }, configurable: true })`);
  await page.clearCache();
  await page.link({ ms: 150, mbps: 20 });
  await page.goto(`${box.base}/`);
  await until(() => crew, "Crew's own files", 20_000);
  now.clear(); most = 0;
  const seen = () => [...now.values()];
  await until(() => seen().some((u) => pieceOf("content").test(u)), "Content, on its way by itself", 20_000);
  assert.ok(most <= 2, `at most two at once (${most})`);
  await page.eval(`${bar("content")}.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);
  await until(() => most > 2, "the rest of Content, all at once", 1000);
  assert.deepEqual(page.errors, []);
});

test("a piece that's gone: its own panel says so, the rest works, and Try again brings it once it's there", { skip: SKIP }, async () => {
  const page = await open({ spare: true });
  const back = without("settings");
  try {
    await page.eval(`window.__same = 1`);
    await page.click(bar("settings"), "Settings");
    await page.waitFor(inCenter("This screen didn't load"), "the words");
    // it was asked for as a file, never as a part of the program: every Chrome to 151 remembers a part that failed until
    // the page is reloaded, and Try again never brought it (this Mac's asks again, so it's said here for every browser)
    assert.deepEqual(await page.eval(`[...document.querySelectorAll('link[href*="/assets/settings-"]')].map((l) => l.rel + " " + l.href)`), [], "nothing of the piece that failed is left behind, its styles included");
    assert.equal(await page.eval(`!!document.querySelector(".activity")`), true, "the shell is still there");
    await quiet(1200);
    assert.equal(await page.eval(`window.__same`), 1, "nothing reloaded by itself");
  } finally { back(); }
  await page.click(press("Try again"), "Try again");
  await page.waitFor(`!${inCenter("This screen didn't load")} && document.querySelector(".center h1")`, "Settings");
  assert.ok(await page.eval(`[...document.styleSheets].some((s) => s.href?.includes("/assets/settings-"))`), "with its styles");
});

test("a connection that drops while the rest comes by itself shuts nothing: back, every screen opens, without a reload", { skip: SKIP }, async () => {
  const page = await open({ spare: true });
  const three = (await page.eval<string[]>(`[...document.querySelectorAll('.activity [data-warm^="view:"]')].map((b) => b.dataset.warm.slice(5))`)).filter((v) => readdirSync(assets).some((f) => pieceOf(v).test(`/assets/${f}`)) && v !== "command").slice(-3);
  assert.equal(three.length, 3);
  await page.eval(`window.__same = 1`);
  await page.offline(true);
  // (each asked for as the quiet lot asks: a finger on its way, and nothing comes)
  for (const v of three) await page.eval(`${bar(v)}.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))`);
  await quiet(1200);
  await page.offline(false);
  for (const v of three) {
    await page.click(bar(v), v);
    await page.waitFor(`document.querySelector('.app[data-view="${v}"]') && document.querySelector(".editor").children.length && !document.querySelector('.editor [aria-label="Loading"]') && !/Loading…|didn't load|Can't reach/.test(document.querySelector(".center").textContent)`, v);
  }
  assert.equal(await page.eval(`window.__same`), 1, "the page was never reloaded");
});

test("after an update it says so, and Reload never loses typed words", { skip: SKIP }, async () => {
  const page = await open({ spare: true });
  const back = without("settings");
  const index = join(dist, "index.html"), page1 = readFileSync(index, "utf8");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(index, page1.replace(/index-[A-Za-z0-9_-]+\.js/, "index-another.js")); // the server gives out another build now
  try {
    await page.eval(`window.__same = 1`);
    await page.eval(`(() => { const t = document.createElement("textarea"); t.id = "mine"; t.dataset.draft = ""; t.setAttribute("aria-label", "A note"); const k = document.createElement("textarea"); k.id = "sealed"; k.setAttribute("aria-label", "The secret"); document.querySelector(".activity").append(t, k); })()`);
    await page.fill(`document.getElementById("mine")`, "half a thought");
    await page.click(bar("settings"), "Settings");
    await page.waitFor(inCenter("The OS was updated"), "the words");
    await page.click(press("Reload"), "Reload");
    await page.waitFor(`document.querySelector("dialog[open]")?.textContent.includes("Keep what you typed?")`, "the question");
    await page.click(press("Not yet"), "Not yet");
    await quiet(300);
    assert.equal(await page.eval(`window.__same && document.getElementById("mine").value`), "half a thought");
    // a box that may hold a secret: it asks first, and says it isn't copied
    await page.fill(`document.getElementById("mine")`, "");
    await page.fill(`document.getElementById("sealed")`, "hunter2");
    await page.click(press("Reload"), "Reload");
    await page.waitFor(`document.querySelector("dialog[open]")?.textContent.includes("It isn't copied for you")`, "the other question");
    await page.click(press("Not yet"), "Not yet");
    await quiet(300);
    // nothing typed: it reloads at once
    await page.fill(`document.getElementById("sealed")`, "");
    writeFileSync(index, page1);
    await page.click(press("Reload"), "Reload");
    await page.waitFor(`!window.__same && document.querySelector(".activity")`, "the page again", 20_000);
  } finally { back(); writeFileSync(index, page1); }
});
