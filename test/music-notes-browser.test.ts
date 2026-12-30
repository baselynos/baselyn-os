// Music's notes on an iPad: the built UI on a real OS server, in Chrome made into a touch screen with no hover and no mouse. A song's
// row says one word (Needs a look, Didn't download, Album found); a tap on it opens the song's details under the row
// with every word of the reason, what Shazam heard and what the album would change, and Done (or another tap) folds
// them. A song that's fine says nothing: its details are in its … menu. The hover title stays for a computer. `npm test` runs it when Chrome is there and skips it, saying why, when it isn't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);

const at = "2026-11-07T00:00:00.000Z";
const track = (id: string, x: Record<string, unknown>) => ({
  id, url: null, query: null, found: "search", videoId: null, videoTitle: null, title: "", artist: "", album: "", albumArtist: "", track: null, disc: null, year: "", genre: "",
  isrc: null, spotifyId: null, state: "done", stage: null, progress: null, error: null, file: null, duration: null, check: null, tried: [], replacing: null,
  addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at, ...x,
});
const check = (state: string, reason: string, x: Record<string, unknown> = {}) => ({ state, reason, by: "shazam", at, heard: null, expected: null, length: null, trimmed: null, exact: false, ...x });
// made-up songs; the first note is as long as the one Kira couldn't read
const LOOK = "Tried 3 others; none was the song (Shazam heard a different song: The Made Up Orchestra - A Much Longer Song Title Than This One (Extended Club Remix), and the length is 72 s longer than the song)";
const FAILED = "This video is unavailable: the uploader has not made this video available in your country, and no other upload of it could be found on YouTube";

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null, page: Page | null = null;
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  // her OS's names and Music on, as her config has them
  configure(box, (c) => { c.features = { ...(c.features ?? {}), music: true }; c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" }; });
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([{ id: "mlist00001", name: "Liked songs", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at, tracks: [
    track("t000000001", { title: "Midnight Lanterns", artist: "Coral Avenue", file: "Music/Coral Avenue/Midnight Lanterns.mp3",
      check: check("look", LOOK, { heard: { title: "A Much Longer Song Title Than This One (Extended Club Remix)", artist: "The Made Up Orchestra", isrc: null }, expected: 211, length: 283, trimmed: 283 }) }),
    track("t000000002", { title: "Lost in Bloom", artist: "Sunny Okafor", state: "failed", doneAt: null, error: FAILED }),
    track("t000000003", { title: "Short One", artist: "Quick Band", state: "failed", doneAt: null, error: "gone" }),
    track("t000000004", { title: "Slow Tide", artist: "Marisol Vega", file: "Music/Marisol Vega/Slow Tide.mp3",
      check: check("verified", "Shazam heard it", { heard: { title: "Slow Tide", artist: "Marisol Vega", isrc: "QZFAK2600003" }, expected: 224, length: 225, trimmed: 224 }) }),
    track("t000000005", { title: "Velvet Morning", artist: "Ava Monroe", file: "Music/Ava Monroe/Velvet Morning.mp3", check: check("verified", "Shazam heard it", { heard: { title: "Velvet Morning", artist: "Ava Monroe", isrc: null }, expected: 205, length: 205, trimmed: 205 }),
      details: { title: "Velvet Morning", artist: "Ava Monroe", album: "The Very Long Name Of A Deluxe Anniversary Edition Album With Bonus Tracks And Live Recordings", albumArtist: "Ava Monroe", track: 3, trackOf: 14, disc: 1, year: "2024", genre: "Soul", cover: null, source: "spotify", sure: true },
      detailsAt: at }),
  ] }]));
  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin);
  // an iPad in portrait: a touch screen, no hover, no mouse
  page = await chrome.newPage({ width: 820, height: 1180 }, { scale: 1, mobile: true });
  await page.touchOnly();
  await page.smallIpadFit(false); // the natural iPad size: the small-iPad fit has its own test (ipad-fit-browser)
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=music`);
  await page.waitFor(`document.querySelector(".mu-song .mu-state")`, "the Music list with its notes", 30_000);
});
after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => page?.close());
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, `Cleanup ran every step, and these failed: ${failed.map((e) => (e as Error)?.message ?? String(e)).join("; ")}`);
});

const q = JSON.stringify;
/** A song's row, and its details under it while they're open. */
const song = (name: string) => `[...document.querySelectorAll(".mu-song")].find((r) => r.querySelector(".list-row-title")?.textContent === ${q(name)})`;
const details = (name: string) => `(() => { const n = ${song(name)}?.nextElementSibling; return n?.classList.contains("mu-open") ? n : null; })()`;
const inDetails = (name: string, sel: string) => `${details(name)}?.querySelector(${q(sel)})`;
const cut = (el: string) => `((e) => !!e && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1))(${el})`;

test("it's a touch screen with no hover, as her iPad is", { skip: SKIP }, async () => {
  assert.equal(await page!.eval(`matchMedia("(hover: none)").matches && matchMedia("(pointer: coarse)").matches`), true);
  assert.ok((await page!.eval<number>(`navigator.maxTouchPoints`)) > 0);
});

test("Needs a look: the row says it in one word; a tap opens every word of why with what Shazam heard, another folds it", { skip: SKIP }, async () => {
  const state = `${song("Midnight Lanterns")}.querySelector(".mu-state")`, line = `${song("Midnight Lanterns")}.querySelector(".list-row-meta")`;
  assert.equal(await page!.eval(`${state}.innerText.trim()`), "Needs a look");
  assert.equal(await page!.eval(`${state}.getAttribute("aria-expanded")`), "false");
  assert.ok((await page!.eval<number>(`${state}.getBoundingClientRect().height`)) >= 36, "the word is a finger's size");
  assert.equal(await page!.eval(cut(line)), true, "the reason is cut on the row");
  assert.match(await page!.eval<string>(`${line}.getAttribute("title")`), /Tried 3 others/, "the hover title stays for a computer");
  assert.equal(await page!.eval(`!!${details("Midnight Lanterns")}`), false, "the evidence waits until it's opened");
  await page!.tap(state, "Needs a look");
  await page!.waitFor(details("Midnight Lanterns"), "the song's details");
  const words = await page!.eval<string>(`${details("Midnight Lanterns")}.innerText`);
  assert.ok(words.includes(LOOK), "every word of it");
  assert.equal(await page!.eval(cut(inDetails("Midnight Lanterns", ".mu-why"))), false, "nothing cut off");
  assert.match(words, /Shazam heard: The Made Up Orchestra - A Much Longer Song Title/);
  assert.match(words, /Length: 4:43, the song is 3:31/);
  for (const b of ["It's right", "Find another", "Use a link"]) assert.ok(words.includes(b), `${b} is under it`);
  await page!.tap(state, "Needs a look");
  await page!.waitValue(`!!${details("Midnight Lanterns")}`, false, "the details folded");
  // Done folds them too
  await page!.tap(state, "Needs a look");
  await page!.waitFor(inDetails("Midnight Lanterns", ".mu-done"), "Done");
  await page!.tap(inDetails("Midnight Lanterns", ".mu-done"), "Done");
  await page!.waitValue(`!!${details("Midnight Lanterns")}`, false, "folded by Done");
});

test("Didn't download: a long reason and a short one open the same way, whole", { skip: SKIP }, async () => {
  for (const [name, why] of [["Lost in Bloom", FAILED], ["Short One", "Gone"]] as const) {
    const state = `${song(name)}.querySelector(".mu-state")`;
    assert.equal(await page!.eval(`${state}.innerText.trim()`), "Didn't download");
    await page!.tap(state, `${name}'s state`);
    await page!.waitFor(inDetails(name, ".mu-why"), `${name}'s reason`);
    assert.equal(await page!.eval<string>(`${inDetails(name, ".mu-why")}.innerText`), why);
    assert.equal(await page!.eval(cut(inDetails(name, ".mu-why"))), false);
    await page!.tap(state, `${name}'s state`);
    await page!.waitValue(`!!${details(name)}`, false, `${name} folded`);
  }
});

test("a song that's right says nothing on its row: what Shazam heard is in its details, from its menu; Album found lists what Apply changes", { skip: SKIP }, async () => {
  assert.equal(await page!.eval(`!!${song("Slow Tide")}.querySelector(".mu-state")`), false);
  await page!.tap(`${song("Slow Tide")}.querySelector(".row-acts button")`, "Slow Tide's menu");
  await page!.waitFor(`document.querySelector(".ctx-menu .ctx-item")`, "the menu");
  await page!.tap(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.innerText.trim() === "Edit details")`, "Edit details");
  await page!.waitFor(inDetails("Slow Tide", ".mu-evidence"), "Shazam's evidence");
  const heard = await page!.eval<string>(`${inDetails("Slow Tide", ".mu-evidence")}.innerText`);
  assert.match(heard, /Shazam heard: Marisol Vega - Slow Tide\nLength: 3:45 \(3:44 without silence\), the song is 3:44/);
  assert.doesNotMatch(heard, /QZFAK2600003/, "no recording code on screen");
  await page!.tap(inDetails("Slow Tide", ".mu-done"), "Done");
  await page!.waitValue(`!!${details("Slow Tide")}`, false, "folded");
  // the album's changes were in the hover only
  const state = `${song("Velvet Morning")}.querySelector(".mu-state")`;
  assert.equal(await page!.eval(`${state}.innerText.trim()`), "Album found");
  await page!.tap(state, "Album found");
  await page!.waitFor(inDetails("Velvet Morning", ".mu-det-list"), "what Apply changes");
  const list = await page!.eval<string>(`${inDetails("Velvet Morning", ".mu-det-list")}.innerText`);
  assert.match(list, /Album: — → The Very Long Name Of A Deluxe Anniversary Edition Album With Bonus Tracks And Live Recordings/, "the long album name, whole");
  assert.match(list, /Track: — → 3 of 14/);
  assert.equal(await page!.eval(cut(inDetails("Velvet Morning", ".mu-det"))), false);
  assert.deepEqual(page!.errors, [], "no errors in the page");
});
