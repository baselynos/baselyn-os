// A page that crashes in a browser test fails the test at once, in words: until 2027-01-01 whatever it was asked next was
// never answered, and the test sat until its own time limit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { findChrome, launch } from "./cdp.ts";

const chrome = findChrome();

test("a page that crashes says so at once, and the browser's other pages go on", { skip: "why" in chrome ? chrome.why : false, timeout: 60_000 }, async () => {
  if ("why" in chrome) return;
  const browser = await launch(chrome.bin!);
  try {
    const other = await browser.newPage(), page = await browser.newPage();
    // The page's own program is the one that works while the page does. It is stopped the way Linux stops one when memory
    // runs out. Chrome's own address for a crash leaves a crash report to the machine first, and GitHub's
    // machines take over a minute to save one before the page counts as gone (2027-01-01).
    const programs = async () => new Map<number, number>((await browser.send("SystemInfo.getProcessInfo")).processInfo.filter((p: any) => p.type === "renderer").map((p: any) => [p.id, p.cpuTime]));
    const before = await programs();
    await page.eval("{ const t = performance.now(); while (performance.now() - t < 600); }");
    const [pid, worked] = [...(await programs())].map(([id, cpu]): [number, number] => [id, cpu - (before.get(id) ?? 0)]).sort((a, b) => b[1] - a[1])[0];
    assert.ok(worked > 0.2, `the page's program is the one that worked (${worked} s)`);
    const began = Date.now(), waiting = assert.rejects(page.eval("new Promise(() => {})"), /the page crashed/, "what it was already asked");
    process.kill(pid, "SIGKILL");
    await waiting;
    await assert.rejects(page.eval("1 + 1"), /the page crashed/, "and whatever it is asked next");
    assert.ok(Date.now() - began < 15_000, "at once, not at a time limit");
    assert.equal(await other.eval("1 + 1"), 2);
  } finally { await browser.close(); }
});
