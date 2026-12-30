// A test's tap lands on what it was aimed at, also on a page whose fonts are still on their way (test/cdp.ts `tap`).
// A page is drawn in a stand-in font first and laid out again when its own arrives, which moves what's under it: the
// Music tests tapped one song and opened the next, now and then, on a busy machine (2026-12-25 and 12-27).
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

const FONT = readFileSync(join(import.meta.dirname, "..", "node_modules/@fontsource/big-shoulders-display/files/big-shoulders-display-latin-900-normal.woff2"));
const LATE = 600; // ms the font takes: long after a tap that doesn't wait would have landed

let web: Server, base = "", chrome: Browser | null = null;
before(async () => {
  if (SKIP) return;
  web = createServer((req, res) => {
    if (req.url === "/late.woff2") { setTimeout(() => { res.writeHead(200, { "content-type": "font/woff2" }); res.end(FONT); }, LATE); return; }
    if (req.url === "/never.woff2") return; // asked for and never answered
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"></body>`);
  });
  await new Promise<void>((r) => web.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  chrome = await launch((found as { bin: string }).bin);
});
after(async () => {
  try { await chrome?.close(); } finally {
    web?.closeAllConnections();
    await new Promise<void>((r) => (web ? web.close(() => r()) : r()));
  }
});

/** A heading in `font` over two buttons, put on the page after it has loaded, as the OS draws its screens. */
async function open(font: string): Promise<Page> {
  const page = await chrome!.newPage({ width: 400, height: 800 }, { scale: 1, mobile: true });
  await page.touchOnly();
  await page.goto(base);
  await page.eval(`(() => {
    const css = document.createElement("style");
    css.textContent = '@font-face { font-family: Own; src: url(/${font}.woff2) format("woff2"); font-display: swap } h1 { font: 40px/50px Own, monospace; width: 300px; margin: 0 } button { display: block; height: 50px; width: 200px }';
    document.head.append(css);
    document.body.innerHTML = "<h1>Everything that needs a look today</h1><button>First</button><button>Second</button>";
    window.hits = [];
    for (const b of document.querySelectorAll("button")) b.onclick = () => window.hits.push([b.textContent, document.fonts.status, document.querySelector("h1").offsetHeight]);
    window.tall = document.querySelector("h1").offsetHeight;
  })()`);
  return page;
}
const second = `[...document.querySelectorAll("button")].find((b) => b.textContent === "Second")`;

test("a tap waits for the page's fonts, so what it's aimed at is where it was measured", { skip: SKIP }, async () => {
  const page = await open("late");
  await page.tap(second, "Second");
  await page.waitFor(`window.hits.length`, "the tap");
  const [[name, fonts, height]] = await page.eval<[string, string, number][]>(`window.hits`);
  assert.equal(name, "Second");
  assert.equal(fonts, "loaded", "the tap came after the fonts");
  assert.ok(height < (await page.eval<number>(`window.tall`)), "the font really moved the buttons: the heading takes fewer lines in it");
  await page.close();
});

test("a font that never comes doesn't stop the tap", { skip: SKIP }, async () => {
  const page = await open("never");
  await page.tap(second, "Second");
  await page.waitFor(`window.hits.length`, "the tap");
  assert.deepEqual(await page.eval(`window.hits.map((h) => h[0])`), ["Second"]);
  await page.close();
});
