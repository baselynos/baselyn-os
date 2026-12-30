// Eight tabs of the OS at a plain address, as a new owner has it (http://127.0.0.1): a browser gives them six connections
// together, and a line kept open in every tab left the sixth one loading for good. In a real browser, on a throwaway OS.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let dist = "", chrome: Browser | null = null, box: Box, srv: ChildProcess;

before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  cpSync(join(REPO, "public", "bots"), join(dist, "bots"), { recursive: true });
  chrome = await launch((found as { bin: string }).bin);
  box = await sandbox();
  srv = await start(box, { BWOS_DIST: dist, BWOS_PREVIEWS: "off" });
});
after(async () => { await chrome?.close(); if (srv) await stop(srv); if (dist) rmSync(dist, { recursive: true, force: true }); });

// a page of its own is always "visible" here, so each one is told when it's behind the others
const HIDE = `window.__away = false; Object.defineProperty(document, "visibilityState", { get: () => (window.__away ? "hidden" : "visible") });
  window.__es = []; { const E = window.EventSource; window.EventSource = class extends E { constructor(u, o) { super(u, o); if (String(u).includes("/notify/stream")) window.__es.push(this); } }; }`;
const away = (p: Page, on: boolean) => p.eval(`window.__away = ${on}; document.dispatchEvent(new Event("visibilitychange"))`);
const lines = async (pages: Page[]) => (await Promise.all(pages.map((p) => p.eval<number>(`window.__es.filter((e) => e.readyState !== 2).length`))));

test("the eighth tab loads like the first, and only two keep a line", { skip: SKIP, timeout: 120_000 }, async () => {
  const pages: Page[] = [];
  for (let i = 0; i < 8; i++) {
    const last = pages.at(-1);
    if (last) { await away(last, true); await sleep(3300); }
    const page = await chrome!.newPage({ width: 1280, height: 800 });
    await page.init(HIDE);
    await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
    pages.push(page);
    await page.goto(`${box.base}/`);
    await page.waitFor(`document.querySelector(".act-btn") && window.__es[0]?.readyState === 1`, `tab ${i + 1}`, 15_000);
  }
  assert.deepEqual(await lines(pages), [1, 0, 0, 0, 0, 0, 0, 1]);
  // back to one that let go: its line is there again at once, and it says it's a reconnection, so its lists are read again
  await pages[3].eval(`addEventListener("notify-hello", (e) => { window.__back = e.detail.reconnect; })`);
  await away(pages[7], true); await away(pages[3], false);
  await pages[3].waitFor(`window.__back === true`, "the line again", 10_000);
  for (const p of pages) { assert.deepEqual(p.errors, []); await p.close(); }
});
