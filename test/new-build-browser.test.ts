// A window left open across an update says so (src/lib/new-build.ts, src/shell/RefreshButton.tsx). It went on with the
// screens from before and looked like an old OS (2027-01-01, a Mac mini "outdated" with the newest app on it). The built
// UI on a real OS server, in Chrome; `npm test` skips it, saying why, where there's none.
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { compare } from "../src/lib/new-build.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

const page = (js: string, css: string) => `<html><head><script type="module" crossorigin src="/assets/${js}"></script><link rel="modulepreload" href="/assets/react-1.js"><link rel="stylesheet" crossorigin href="/assets/${css}"></head></html>`;
test("the page the server gives out now, against the files this window started with", () => {
  const mine = ["/assets/index-a.js", "/assets/index-a.css"];
  assert.equal(compare(mine, page("index-a.js", "index-a.css")), "same");
  assert.equal(compare(mine, page("index-b.js", "index-a.css")), "new", "another program");
  assert.equal(compare(mine, page("index-a.js", "index-b.css")), "new", "only the look changed");
  assert.equal(compare(mine, "<html><body><form action='/os/login'></form></body></html>"), "else", "the sign-in page isn't an update");
  assert.equal(compare(mine, ""), "else");
  assert.equal(compare([], page("index-b.js", "index-b.css")), "same", "a development window has no built files");
});

let box: Box, srv: ChildProcess, dist = "", first = "", chrome: Browser | null = null;
const pages: Page[] = [];
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  first = readFileSync(join(dist, "index.html"), "utf8");
  box = await sandbox();
  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin);
});
afterEach(async () => { for (const p of pages.splice(0)) await p.close().catch(() => {}); if (first) writeFileSync(join(dist, "index.html"), first); });
after(async () => {
  await chrome?.close();
  if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv);
  for (const dir of [dist, box?.dir]) if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const ENTRY = /\/assets\/(index-[^"]+)\.js/;
/** The next version goes in, as an update puts it there: the same program under a new name, which a changed one always has. */
const update = () => {
  const was = ENTRY.exec(first)![1];
  copyFileSync(join(dist, "assets", `${was}.js`), join(dist, "assets", `${was}-next.js`));
  writeFileSync(join(dist, "index.html"), first.replace(`/assets/${was}.js`, `/assets/${was}-next.js`));
};
const ICON = `document.querySelector(".titlebar .fresh-btn")`;
const open = async (size = { width: 1280, height: 900 }, mobile = false, query = "") => {
  const p = await chrome!.newPage(size, { mobile });
  pages.push(p);
  if (mobile) await p.touchOnly();
  await p.cookie({ name: "bwos", value: TOKEN, url: box.base });
  // (an hour goes by between two looks, and the live line says each time it's back)
  await p.init(`window.__ahead = 0; { const now = Date.now.bind(Date); Date.now = () => now() + window.__ahead; } window.__hello = 0; addEventListener("notify-hello", (e) => { if (e.detail?.reconnect) window.__hello++; });`);
  await p.goto(`${box.base}/?view=command${query}`);
  await p.waitFor(`document.querySelector(".titlebar .tb-right") && document.querySelector(".activity .act-btn")`, "the OS shell");
  await p.settle();
  return p;
};
const lookBack = (p: Page) => p.eval(`window.__ahead += 3600_000, dispatchEvent(new Event("focus"))`);
const runs = (p: Page) => p.eval<string>(`document.querySelector('script[type="module"][src]').getAttribute("src")`);

test("an update while the window is open: it says so once it's looked at, and Refresh brings the new screens", { skip: SKIP }, async () => {
  const p = await open();
  await lookBack(p);
  await p.settle();
  assert.equal(await p.eval(`!!${ICON}`), false, "nothing new: no button");
  update();
  await lookBack(p);
  await p.waitFor(ICON, "the Refresh button");
  assert.deepEqual(await p.eval(`[${ICON}.getAttribute("aria-label"), ${ICON}.innerText.trim()]`), ["Refresh to update", ""], "an icon with a name");
  assert.doesNotMatch(await runs(p), /-next\.js$/, "nothing reloads by itself");
  await p.click(ICON, "Refresh");
  await p.waitFor(`document.querySelector('script[type="module"][src$="-next.js"]') && document.querySelector(".titlebar .tb-right")`, "the new screens");
  await p.settle();
  await lookBack(p);
  await p.settle();
  assert.equal(await p.eval(`!!${ICON}`), false, "up to date: no button");
  assert.deepEqual(p.errors, []);
});

test("the OS restarts on its new version: an open window hears it by itself", { skip: SKIP }, async () => {
  const p = await open();
  await stop(srv);
  update();
  srv = await start(box, { BWOS_DIST: dist });
  await p.waitFor(`window.__hello > 0`, "the live line back", 40_000);
  await p.waitFor(ICON, "the Refresh button, with nobody touching the window");
});

test("an update that's put back: the button goes again", { skip: SKIP }, async () => {
  const p = await open();
  update();
  await lookBack(p);
  await p.waitFor(ICON, "the Refresh button");
  writeFileSync(join(dist, "index.html"), first);
  await lookBack(p);
  await p.waitFor(`!${ICON}`, "the button gone");
});

test("pressed while the OS is away: it says so, and the window stays", { skip: SKIP }, async () => {
  const p = await open();
  update();
  await lookBack(p);
  await p.waitFor(ICON, "the Refresh button");
  await p.offline(true);
  await p.click(ICON, "Refresh");
  await p.waitFor(`/is restarting/.test(document.querySelector(".toast")?.textContent ?? "")`, "what's going on");
  assert.ok(await p.eval(`!!document.querySelector(".titlebar .tb-right") && !!${ICON}`), "still on the OS, the button too");
  await p.offline(false);
});

test("words typed and not sent are asked about before the refresh", { skip: SKIP }, async () => {
  const p = await open();
  update();
  await lookBack(p);
  await p.waitFor(ICON, "the Refresh button");
  await p.eval(`{ const t = document.createElement("textarea"); t.dataset.draft = ""; document.body.append(t); t.value = "half a thought"; t.dispatchEvent(new Event("input", { bubbles: true })); }`);
  await p.click(ICON, "Refresh");
  await p.waitFor(`/Keep what you typed/.test(document.body.innerText)`, "the question");
  assert.doesNotMatch(await runs(p), /-next\.js$/, "not reloaded yet");
});

test("the top bar keeps its room with the button in it, on a phone and in narrow windows", { skip: SKIP }, async () => {
  update();
  const shots = process.env.BWOS_SHOTS;
  for (const [width, height, mobile] of [[375, 740, true], [390, 844, true], [430, 932, true], [760, 900, false], [1000, 800, false], [1280, 800, false], [1680, 950, false]] as const) {
    writeFileSync(join(dist, "index.html"), first);
    const p = await open({ width, height }, mobile);
    if (shots) writeFileSync(join(shots, `refresh-${width}-before.png`), await p.shot());
    update();
    await lookBack(p);
    await p.waitFor(ICON, `the Refresh button at ${width}`);
    await p.settle();
    const is = await p.eval<{ doc: number; over: string[] }>(`(() => {
      const bar = document.querySelector(".titlebar"), icon = ${ICON}.getBoundingClientRect();
      const parts = [...bar.querySelectorAll("button, a, .brand")].filter((e) => e !== ${ICON} && !e.parentElement.closest("button")).map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 0);
      return { doc: document.documentElement.scrollWidth, 
        over: [...parts.filter(([, r]) => r.left < icon.right - 0.5 && r.right > icon.left + 0.5).map(([e]) => e.getAttribute("aria-label") ?? e.className), ...parts.filter(([, r]) => r.right > innerWidth + 0.5 || r.left < -0.5).map(([e]) => "off: " + (e.getAttribute("aria-label") ?? e.className))] };
    })()`);
    assert.equal(is.doc, width, `${width}: nothing to scroll sideways to`);
    assert.deepEqual(is.over, [], `${width}: nothing under or over the button, nothing pushed off`);
    if (shots) writeFileSync(join(shots, `refresh-${width}.png`), await p.shot());
    await p.close(); pages.pop();
  }
});

test("a family sign-in's screen, often left open for weeks, says it too", { skip: SKIP }, async () => {
  const key = "family-key-" + "f".repeat(30), fam = await sandbox();
  configure(fam, (c) => { c.family = { calendar: "family@example.com" }; });
  const other = await start(fam, { BWOS_DIST: dist, BWOS_USERS: `sam:family:${key}` });
  try {
    const p = await chrome!.newPage({ width: 390, height: 844 }, { mobile: true });
    pages.push(p);
    await p.cookie({ name: "bwos", value: key, url: fam.base });
    await p.init(`window.__ahead = 0; { const now = Date.now.bind(Date); Date.now = () => now() + window.__ahead; }`);
    await p.goto(fam.base);
    await p.waitFor(`document.querySelector(".fs-top .fs-who")`, "the family screen");
    update();
    await lookBack(p);
    await p.waitFor(`document.querySelector(".fs-top .fresh-btn")`, "the Refresh button");
    assert.ok(await p.eval<number>(`document.querySelector(".fs-who").getBoundingClientRect().right`) <= 390, "Sign out is still whole on a phone");
    if (process.env.BWOS_SHOTS) writeFileSync(join(process.env.BWOS_SHOTS, "refresh-family.png"), await p.shot());
    await p.click(`document.querySelector(".fs-top .fresh-btn")`, "Refresh");
    await p.waitFor(`document.querySelector('script[type="module"][src$="-next.js"]') && document.querySelector(".fs-top .fs-who")`, "the new screens");
  } finally { await stop(other); rmSync(fam.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test("demo mode never shows it", { skip: SKIP }, async () => {
  const p = await open(undefined, false, "&demo");
  update();
  await lookBack(p);
  await p.settle();
  assert.equal(await p.eval(`!!${ICON}`), false);
});
