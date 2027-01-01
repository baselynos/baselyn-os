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
    const page = await browser.newPage(), other = await browser.newPage();
    const began = Date.now(), waiting = assert.rejects(page.eval("new Promise(() => {})"), /the page crashed/, "what it was already asked");
    await page.goto("chrome://crash").catch(() => {}); // (Chrome's own address for it; it answers "aborted", then the page is gone)
    await waiting;
    await assert.rejects(page.eval("1 + 1"), /the page crashed/, "and whatever it is asked next");
    assert.ok(Date.now() - began < 15_000, "at once, not at a time limit");
    assert.equal(await other.eval("1 + 1"), 2);
  } finally { await browser.close(); }
});
