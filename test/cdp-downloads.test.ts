// A file a page saves in a test stays with that test's Chrome: never in the Downloads folder of whoever runs the suite.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findChrome, launch } from "./cdp.ts";

const chrome = findChrome();

test("a saved file lands in the test Chrome's own folder and goes when it closes", { skip: "why" in chrome ? chrome.why : false }, async () => {
  if ("why" in chrome) return;
  const name = `bwos-test-${randomUUID()}.txt`;
  const site = createServer((req, res) => {
    if (req.url === "/file") res.writeHead(200, { "content-type": "text/plain", "content-disposition": `attachment; filename="${name}"` }).end("made up");
    else res.writeHead(200, { "content-type": "text/html" }).end(`<a id="save" href="/file">Save</a>`);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const browser = await launch(chrome.bin!);
  const real = [...new Set([homedir(), userInfo().homedir])].map((home) => join(home, "Downloads", name));
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(site.address() as { port: number }).port}/`);
    await page.eval(`document.getElementById("save").click()`);
    const saved = join(browser.downloads, name);
    const until = Date.now() + 10_000;
    while (!existsSync(saved) && !real.some((f) => existsSync(f)) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(real.filter((f) => existsSync(f)), [], "nothing in the real Downloads folder");
    assert.equal(readFileSync(saved, "utf8"), "made up");
  } finally {
    for (const f of real) rmSync(f, { force: true });
    await browser.close();
    site.close();
  }
  assert.equal(existsSync(browser.downloads), false, "gone with its Chrome");
});
