// Artifacts on the screen, in a real Chrome over the real server (made-up things only): the shelf, one opened in its closed
// frame, what's done in it kept after leaving it and after a reload, a link asked about first, versions, full screen, and
// the same on a phone. Skipped without a Chrome.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { AGENT_KEY, TOKEN, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { SAMPLES } from "../src/artifacts/samples.ts";

const REPO = join(import.meta.dirname, ".."), found = findChrome(), SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
let box: Box, srv: ChildProcess, chrome: Browser, second: Browser, dist = "", api: ReturnType<typeof client>;
const q = JSON.stringify, KEY = { authorization: `Bearer ${AGENT_KEY}` };
const PICK = `<!doctype html><body style="margin:0;background:#123456;color:#fff"><button id="b" style="width:300px;height:200px;font-size:30px">0</button><a id="l" href="https://example.com/more" style="position:absolute;left:0;top:220px;padding:20px;color:#fff">More</a>
  <script>const s=()=>b.textContent=localStorage.n||0;s();b.onclick=()=>{localStorage.n=+(localStorage.n||0)+1;s()}</script>`;
const make = async (json: object) => { const r = await api.raw("POST", "/os/api/agent/artifacts", json, KEY); assert.equal(r.status, 200, q(r.data)); return r.data.artifact.id as string; };
const saved = async (id: string) => (await api.raw("GET", `/os/api/agent/artifacts/${id}`, undefined, KEY)).data.saved;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => Promise<boolean>, what: string) => { for (let i = 0; i < 60; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } assert.fail(what); };

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c: any) => { c.features = { ...c.features, artifacts: true }; c.browser = { ...c.browser, chrome: join(box.dir, "none") }; });
  srv = await start(box, { BWOS_DIST: dist } as NodeJS.ProcessEnv); api = client(box);
  const run = () => launch((found as { bin: string }).bin, ["--enable-unsafe-swiftshader", ...(process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : [])]);
  [chrome, second] = await Promise.all([run(), run()]); // two: a tab behind another one takes no presses
});
after(async () => {
  await Promise.all([chrome?.close(), second?.close()]);
  if (srv) await stop(srv);
  for (const d of [box?.dir, dist]) if (d) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
async function open(link: string, phone = false, browser = chrome): Promise<Page> {
  const page = await browser.newPage(phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, { mobile: phone });
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(`window.heardAll = []; addEventListener("message", (e) => { if (typeof e.data === "string") heardAll.push(e.data); })`);
  await page.goto(`${box.base}/?${link}`);
  await page.waitFor(`document.querySelector(".app")`, "the OS on screen", 20_000);
  await page.settle();
  return page;
}
const SHELF = `[...document.querySelectorAll(".art-card .art-name")].map((x) => x.textContent)`;
/** Chrome drops a press on a page that has only just come up. */
const SOON = 1000;
/** A real press of the mouse at a point in the page inside. */
const pressIn = async (p: Page, x: number, y: number) => { const at = await p.eval<[number, number]>(`(() => { const r = document.querySelector(".art-box iframe").getBoundingClientRect(); return [r.left + ${x}, r.top + ${y}]; })()`); await p.drag(at, at); };

test("the shelf, and one opened: what's done in it is kept", { skip: SKIP, timeout: 90_000 }, async () => {
  const p = await open("view=artifacts");
  await p.waitFor(`/nothing here yet/i.test(document.body.innerText)`, "an empty shelf says so");
  const id = await make({ title: "Tap It", about: "Counts.", kind: "game", html: PICK }), island = await make({ title: "Island", kind: "world", html: SAMPLES.island });
  await p.goto(`${box.base}/?view=artifacts`);
  await p.waitFor(`${SHELF}.length === 2`, "both on the shelf");
  assert.deepEqual(await p.eval(SHELF), ["Island", "Tap It"]);
  await p.click(`[...document.querySelectorAll(".art-card")].find((x) => x.textContent.includes("Tap It"))`, "Tap It");
  await p.waitFor(`document.querySelector(".art-box iframe") && getComputedStyle(document.querySelector(".art-box")).backgroundColor === "rgb(18, 52, 86)"`, "it runs, and the screen round it takes its colour", 10_000);
  assert.deepEqual(await p.eval(`[...document.querySelectorAll('.row[aria-current="true"]')].map((x) => x.textContent)`), ["Tap It"], "the side list shows which one is open");
  assert.deepEqual(await p.eval(`(() => { const f = document.querySelector(".art-box iframe"); return [f.getAttribute("sandbox"), (() => { try { return !!f.contentDocument } catch { return false } })()]; })()`), ["allow-scripts allow-forms allow-pointer-lock", false]);
  await wait(SOON); await pressIn(p, 100, 100); await pressIn(p, 100, 100);
  await until(async () => (await saved(id)).n === "2", "two presses reach the OS by themselves");
  await pressIn(p, 100, 100); await p.waitFor(`heardAll.some((m) => m.includes('"n":"3"'))`, "the third press");
  await p.click(`document.querySelector('[aria-label="All artifacts"]')`, "back"); // before its save has gone
  await until(async () => (await saved(id)).n === "3", "leaving saves what was still waiting");
  await p.goto(`${box.base}/?artifact=${id}`);
  await p.waitFor(`document.querySelector(".art-box iframe")`, "its link opens it", 10_000);
  await p.waitFor(`getComputedStyle(document.querySelector(".art-box")).backgroundColor === "rgb(18, 52, 86)"`, "it runs", 10_000);
  await wait(SOON); await pressIn(p, 100, 100);
  await until(async () => (await saved(id)).n === "4", "it went on from three");
  // a link in it asks first
  await pressIn(p, 30, 245);
  await p.waitFor(`/open example\\.com\\?/i.test(document.body.innerText)`, "a link asks before it opens");
  await p.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), true`);
  // a new version while it's open is offered, never swapped under a thumb
  await api.raw("PUT", `/os/api/agent/artifacts/${id}`, { html: PICK.replace("#123456", "#654321") }, KEY);
  await p.goto(`${box.base}/?artifact=${id}`);
  await p.waitFor(`document.querySelector(".art-box") && getComputedStyle(document.querySelector(".art-box")).backgroundColor === "rgb(101, 67, 33)"`, "the newest opens", 10_000);
  await p.goto(`${box.base}/?artifact=a-ffffffff`);
  await p.waitFor(`/That one isn’t here any more/i.test(document.body.innerText)`, "one that's gone says so, on the shelf");
  assert.deepEqual(p.errors, []);
  await p.close();
  assert.ok(island);
});

/** Two buttons, a word each, and a link written with this OS's whole address. */
const TWO = (colour: string, link = "") => `<!doctype html><body style="margin:0;background:${colour};color:#fff"><button id="a" style="width:200px;height:120px">a</button><button id="b" style="width:200px;height:120px">b</button><a href="${link}" style="display:block;padding:20px;color:#fff">Other</a>
  <script>for(const k of ['a','b'])document.getElementById(k).onclick=()=>localStorage[k]=+(localStorage[k]||0)+1</script>`;
const COLOUR = (rgb: string) => `document.querySelector(".art-box iframe") && getComputedStyle(document.querySelector(".art-box")).backgroundColor === "${rgb}"`;
const button = (words: string) => `[...document.querySelectorAll("button, [role=menuitem]")].find((b) => b.textContent.trim() === ${q(words)})`;
/** The OS doesn't answer a save any more, until `back()`. */
const BLOCK = `(() => { const f = window.fetch; window.back = () => { window.fetch = f; }; window.fetch = (u, o) => (String(u).endsWith("/save") ? Promise.reject(new TypeError("off")) : f(u, o)); return true; })()`;
/** How often a page has opened in this tab, and what the last one started from. */
const FROMS = `heardAll.filter((m) => m.startsWith("bw:from")).map((m) => JSON.parse(m.slice(7)))`;

test("two screens keep each other's work; Start Over stays over; a save that failed goes when it can", { skip: SKIP, timeout: 90_000 }, async () => {
  const id = await make({ title: "Two", kind: "demo", html: TWO("#123456") });
  const [one, two] = await Promise.all([open(`artifact=${id}`), open(`artifact=${id}`, false, second)]);
  await Promise.all([one, two].map((p) => p.waitFor(COLOUR("rgb(18, 52, 86)"), "it runs", 10_000))); await wait(SOON);
  await pressIn(one, 50, 50); await until(async () => (await saved(id)).a === "1", "the first one's");
  await pressIn(two, 250, 50); await until(async () => (await saved(id)).b === "1", "the second one's");
  assert.deepEqual(await saved(id), { a: "1", b: "1" }, "the older page didn't undo it");
  await one.eval(`dispatchEvent(new Event("focus")), true`); // he comes back to the first one
  await one.waitFor(`${FROMS}.at(-1).saved.b === "1"`, "it opens again from what the second one did", 10_000);
  // Start Over in one, while the other still shows the page from before
  await one.click(`document.querySelector('.art-play [aria-label="More"]')`, "More"); await one.waitFor(button("Start Over"), "the menu"); await one.click(button("Start Over"), "Start Over");
  await one.waitFor(`document.querySelector("dialog, [role=dialog], [role=alertdialog]")`, "it asks first");
  await one.click(`[...document.querySelectorAll("dialog button, [role=dialog] button, [role=alertdialog] button")].find((b) => b.textContent.trim() === "Start Over")`, "yes");
  await until(async () => !Object.keys(await saved(id)).length, "all of it goes");
  await one.waitFor(`${FROMS}.at(-1).start === 1`, "it opens from the start", 10_000);
  await pressIn(two, 250, 50);
  await two.waitFor(`${FROMS}.at(-1).start === 1`, "the other one's old page opens again too", 10_000);
  assert.deepEqual(await saved(id), {}, "and nothing from before came back");
  // the OS doesn't answer; then it does, and he leaves without touching anything more
  await wait(SOON);
  await two.eval(BLOCK);
  await pressIn(two, 250, 50);
  await two.waitFor(`/isn’t saved yet/i.test(document.body.innerText)`, "it says so", 10_000);
  await two.eval(`back(), true`); await two.click(`document.querySelector('[aria-label="All artifacts"]')`, "back");
  await until(async () => (await saved(id)).b === "1", "it still gets there");
  // the same, and he opens it again before the OS answers: never from less than he did
  const card = `[...document.querySelectorAll(".art-card")].find((x) => x.querySelector(".art-name").textContent === "Two")`;
  await two.click(card, "Two"); await two.waitFor(COLOUR("rgb(18, 52, 86)"), "it runs", 10_000); await wait(SOON);
  await two.eval(BLOCK); await pressIn(two, 250, 50); await two.waitFor(`heardAll.at(-1).includes('"b":"2"')`, "the press");
  await two.click(`document.querySelector('[aria-label="All artifacts"]')`, "back"); await two.click(card, "Two again");
  await two.waitFor(`/Saving what you did last/.test(document.body.innerText)`, "it waits, and says why", 10_000);
  assert.equal(await two.eval(`!!document.querySelector(".art-box iframe")`), false, "the page isn't shown from before");
  await two.eval(`back(), true`);
  await two.waitFor(`${COLOUR("rgb(18, 52, 86)")} && ${FROMS}.at(-1).saved.b === "2"`, "then it opens with all of it", 10_000);
  assert.equal((await saved(id)).b, "2");
  assert.deepEqual([one.errors, two.errors], [[], []]);
  await one.close(); await two.close();
});

test("each new version is offered in turn, and this OS's own address in a page opens here", { skip: SKIP, timeout: 90_000 }, async () => {
  const to = await make({ title: "The Other One", kind: "demo", html: TWO("#0a0b0c") }), id = await make({ title: "Turns", kind: "demo", html: TWO("#112233", `${box.base}/?artifact=${to}`) });
  const p = await open(`artifact=${id}`), send = (colour: string) => api.raw("PUT", `/os/api/agent/artifacts/${id}`, { html: TWO(colour, `${box.base}/?artifact=${to}`) }, KEY);
  await p.waitFor(COLOUR("rgb(17, 34, 51)"), "the first", 10_000);
  for (const [colour, rgb] of [["#223344", "rgb(34, 51, 68)"], ["#334455", "rgb(51, 68, 85)"]] as const) {
    await send(colour); await p.eval(`dispatchEvent(new Event("focus")), true`);
    await p.waitFor(button("Open the New Version"), `${colour} is offered`, 10_000); assert.equal(await p.eval(`!!${button("Use This One")}`), false);
    await p.click(button("Open the New Version"), "open it"); await p.waitFor(COLOUR(rgb), `${colour} opens`, 10_000);
  }
  await wait(SOON); await pressIn(p, 30, 145);
  await p.waitFor(COLOUR("rgb(10, 11, 12)"), "the other one, here, without asking", 10_000);
  assert.deepEqual(p.errors, []);
  await p.close();
});

test("a phone: the shelf fits, one fills the screen, Full Screen leaves only the page and a way out", { skip: SKIP, timeout: 60_000 }, async () => {
  const p = await open("view=artifacts", true);
  await p.waitFor(`${SHELF}.length === 5`, "the shelf");
  assert.equal(await p.eval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll(".art-card")].every((c) => c.getBoundingClientRect().right <= innerWidth)`), true, "nothing past the edge");
  assert.equal(await p.eval(`new Set([...document.querySelectorAll(".art-card")].slice(0, 2).map((c) => c.getBoundingClientRect().top)).size`), 1, "two side by side");
  await p.click(`[...document.querySelectorAll(".art-card")].find((x) => x.textContent.includes("Island"))`, "Island");
  await p.waitFor(`document.querySelector(".art-box iframe")`, "it opens");
  const big = await p.eval<number>(`document.querySelector(".art-box").getBoundingClientRect().height / innerHeight`);
  assert.ok(big > 0.7, `most of the screen is the page (${big})`);
  await p.click(`[...document.querySelectorAll(".art-play button")].find((b) => b.textContent.includes("Full Screen"))`, "Full Screen");
  await p.waitFor(`document.querySelector(".art-box.full")?.getBoundingClientRect().height === innerHeight`, "all of the screen");
  await p.click(`document.querySelector('[aria-label="Leave full screen"]')`, "leave");
  await p.waitFor(`!document.querySelector(".art-box.full")`, "back");
  assert.deepEqual(p.errors, []);
  await p.close();
});
