// The one look a new artifact gets (server/artifact-shot.ts), in a real Chrome: a picture and nothing wrong for a good one,
// plain words for what's wrong with a bad one, and an end to one that never ends. Skipped without a Chrome.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { findChrome } from "./cdp.ts";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const found = findChrome(), SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const box = await sandbox();
configure(box, (c: any) => { c.browser = { ...c.browser, chrome: "bin" in found ? found.bin : "/none" }; });
useSandbox(box);
const { look } = await import("../server/artifact-shot.ts"), { boxed } = await import("../src/artifacts/box.ts"), { SAMPLES } = await import("../src/artifacts/samples.ts");
test.after(() => rmSync(box.dir, { recursive: true, force: true }));
const at = (html: string) => look(boxed(html, { saved: {}, most: 19_000 }));

test("a good one, 3D and all: its picture, and nothing wrong; more than three waiting go without", { skip: SKIP }, async () => {
  const [good, bad, loop, none] = await Promise.all([at(SAMPLES.island),
    at("<!doctype html><body><div style='width:700px;height:60px;background:#a33'>wide</div><script>confirm('hi');nothing.here()</script>"),
    at("<p>hi</p><script>while(1);</script>"), at("<p>late</p>")]);
  assert.deepEqual(good!.problems, []);
  const m = await sharp(good!.picture!).metadata();
  assert.deepEqual([m.format, m.width, m.height], ["webp", 960, 720]);
  const words = bad!.problems.join(" | ");
  for (const re of [/confirm\(\) shows nothing/, /nothing is not defined/, /70\d wide, so it scrolls sideways/]) assert.match(words, re);
  assert.match(loop!.problems.join(" | "), /loop that never ends/);
  assert.equal(none, null);
});

test("a page that measures itself once, at its first line, is seen at its full size", { skip: SKIP }, async () => {
  const seen = await at("<!doctype html><body><script>const w=innerWidth,h=innerHeight;setTimeout(()=>{throw new Error('first '+w+' by '+h)},300)</script>");
  assert.match(seen!.problems.join(" | "), /first 1200 by 900/);
});

test("a Chrome that won't start: it's left alone, and nothing here keeps looking for it", async () => {
  const none = join(box.dir, "no-chrome.sh");
  writeFileSync(none, "#!/bin/sh\nexit 1\n"); chmodSync(none, 0o755);
  const { config } = await import("../server/config.ts"), was = config.browser.chrome;
  config.browser.chrome = none;
  try { await assert.rejects(at("<p>hi</p>"), /Chrome stopped/); } finally { config.browser.chrome = was; }
  // (the wait for it to end runs out by itself, in two seconds)
  const timers = () => process.getActiveResourcesInfo().filter((x) => x === "Timeout").length;
  for (let i = 0; i < 100 && timers(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(timers(), 0, "no timer goes on for it");
});
