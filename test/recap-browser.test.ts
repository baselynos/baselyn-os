// Crew → Year Recap in a real browser (src/views/recap.tsx, src/lib/recap/), on throwaway OSes with a made-up summer in
// their agents' databases (test/recap-kit.ts): the show and its keys, taps and small pictures, the picture and the video
// made and read back, money kept out until it's switched on, one agent's own set, someone who asked for less motion, a
// phone, an OS with nothing to look back on, and demo mode.
// `npm test` runs it when Chrome is there and skips it, saying why, when it isn't. BWOS_SHOTS=<folder> keeps pictures.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";
import { demoWith } from "./phone-pages/recap.ts";
import { page as packed } from "../scripts/recap-page.ts";
import { demoRecap } from "../src/lib/demo-recap.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const SKIP = "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1") throw new Error(SKIP);
const SHOTS = process.env.BWOS_SHOTS === "off" ? "" : process.env.BWOS_SHOTS ?? "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let dist = "", chrome: Browser | null = null;
const up: { box: Box; srv: ChildProcess }[] = [];
async function os(o: Parameters<typeof demoWith>[0]) {
  const demo = demoWith(o), box = await sandbox();
  configure(box, (cfg) => demo.config!(cfg, box));
  await demo.seed!(box);
  const srv = await start(box, { ...demo.env!(box), BWOS_DIST: dist });
  up.push({ box, srv });
  // the first count of all is done before anybody looks
  const api = client(box);
  for (let i = 0; i < 100; i++) { const a = (await api.get("/os/api/recap")).data; if (a.counting === null) break; await sleep(100); }
  return box;
}
let crew: Box, solo: Box;
before(async () => {
  if (SKIP) return;
  dist = process.env.BWOS_TEST_DIST || mkdtempSync(join(tmpdir(), "bwos-dist-"));
  if (!process.env.BWOS_TEST_DIST) {
    const { build } = await import("vite");
    await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
    cpSync(join(REPO, "public", "bots"), join(dist, "bots"), { recursive: true });
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  // One after the other: a Chrome that won't start (a busy machine) fails here with no OS up yet. Started side by side,
  // theirs came up after the clean-up had been by, and kept this file, and the whole suite, waiting (2026-12-29).
  chrome = await launch((found as { bin: string }).bin);
  crew = await os({});
  solo = await os({ crew: false });
});
after(async () => {
  await chrome?.close().catch(() => {});
  for (const u of up) { await stop(u.srv).catch(() => {}); rmSync(u.box.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
  if (dist && !process.env.BWOS_TEST_DIST) rmSync(dist, { recursive: true, force: true });
});

// every file the page hands over is caught on its way to the downloads, and read back in the page
const CATCH = `{ const make = URL.createObjectURL.bind(URL); window.__files = []; URL.createObjectURL = (b) => { if (b instanceof File) window.__files.push(b); return make(b); };
  HTMLAnchorElement.prototype.click = new Proxy(HTMLAnchorElement.prototype.click, { apply: (f, me, a) => (me.download ? undefined : Reflect.apply(f, me, a)) }); }`;
type Look = { mobile?: boolean; finger?: boolean; still?: boolean };
async function open(box: Box, link = "?crew=recap", size = { width: 1440, height: 900 }, look: Look = {}) {
  const page = await chrome!.newPage(size, { scale: SHOTS ? 2 : 1, mobile: look.mobile });
  if (look.finger) await page.touchOnly();
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(`try { localStorage.removeItem("bwos.layout.v1"); } catch {}`);
  await page.init(CATCH);
  if (look.still) await page.init(`{ const real = window.matchMedia.bind(window); window.matchMedia = (q) => (/reduced-motion/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : real(q)); }`);
  await page.goto(`${box.base}/${link}`);
  return page;
}
const shot = async (page: Page, name: string) => { if (SHOTS) { await sleep(150); writeFileSync(join(SHOTS, `${name}.png`), await page.shot()); } };
const stage = `document.querySelector(".recap-stage .recap-canvas")`;
const words = (page: Page) => page.eval<string>(`document.querySelector(".recap-words").textContent`);
const button = (text: string, inside = "document") => `[...${inside}.querySelectorAll("button")].find((b) => b.textContent.trim() === ${JSON.stringify(text)} && b.offsetParent !== null)`;
const ids = (page: Page, of = ".recap-side .recap-strip") => page.eval<number>(`document.querySelectorAll(${JSON.stringify(of + " button")}).length`);
const key = (page: Page, k: string) => page.eval(`document.querySelector(".recap-stage").dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true }))`);
/** How many different colours are in the drawing: a blank one has one. */
const colours = (page: Page, canvas: string) => page.eval<number>(`(() => { const c = ${canvas}, x = c.getContext("2d"), d = x.getImageData(0, 0, c.width, c.height).data, s = new Set(); for (let i = 0; i < d.length; i += 4 * 97) s.add(d[i] << 16 | d[i + 1] << 8 | d[i + 2]); return s.size; })()`);

test("the show: it plays by itself, and the keys, the sides and the small pictures move it", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(crew);
  await page.waitFor(stage, "the first screen");
  assert.match(await words(page), /^You sent your crew \d+.messages\./);
  assert.equal(await ids(page), 12, "a small picture of every screen");
  await sleep(1800); await shot(page, "crew-desktop");
  assert.ok(await colours(page, stage) > 3, "something is drawn");
  await key(page, "ArrowRight"); assert.match(await words(page), /is your hour\./);
  await key(page, "ArrowLeft"); assert.match(await words(page), /^You sent your crew/);
  await page.click(`document.querySelector(".recap-tap.next")`, "the right side"); assert.match(await words(page), /is your hour\./);
  await page.click(`document.querySelector(".recap-tap.back")`, "the left side"); assert.match(await words(page), /^You sent your crew/);
  await page.click(`[...document.querySelectorAll(".recap-side .recap-strip button")].at(-1)`, "the last small picture");
  assert.match(await words(page), /^[A-Z][A-Za-z ]+\. .*messages/, "the card, with the title");
  assert.equal(await page.eval(`document.querySelector(".recap-side .recap-strip button.on")?.getAttribute("aria-current")`), "true");
  await page.click(button("Play Again"), "Play Again"); assert.match(await words(page), /^You sent your crew/);
  // it goes on by itself, once this screen's few seconds are up
  await page.waitFor(`/is your hour/.test(document.querySelector(".recap-words").textContent)`, "the second screen, by itself", 9000);
  assert.deepEqual(page.errors, []);
});

test("sharing a picture: the card or a screen, and money only when it's switched on", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(crew);
  await page.waitFor(stage, "the first screen");
  await page.click(button("Share"), "Share");
  await page.waitFor(button("Download Picture"), "the share window");
  await sleep(200); await shot(page, "crew-share-picture");
  assert.ok(await page.eval(`(() => { const b = document.querySelector(".recap-share .modal-body"); return b.scrollWidth <= b.clientWidth; })()`), "nothing in the window runs off its side");
  await page.click(button("Download Picture"), "Download Picture");
  const file = await page.waitFor<{ name: string; type: string; w: number; h: number }>(`window.__files[0] && createImageBitmap(window.__files[0]).then((b) => ({ name: window.__files[0].name, type: window.__files[0].type, w: b.width, h: b.height }))`, "the picture");
  // (opened on the first screen, so that's the picture picked)
  assert.deepEqual(file, { name: "Baselyn 2025 Recap Screen.png", type: "image/png", w: 1080, h: 1920 });
  const strip = ".recap-share .recap-strip", had = await ids(page, strip);
  await page.click(`document.querySelector("${strip} button")`, "the card"); await page.click(button("Download Picture"), "Download Picture");
  assert.deepEqual(await page.waitFor(`window.__files[1] && createImageBitmap(window.__files[1]).then((b) => [window.__files[1].name, b.width, b.height])`, "the card's picture"), ["Baselyn 2025 Recap.png", 1080, 1350]);
  assert.ok(!(await page.eval<string>(`[...document.querySelectorAll("${strip} button")].map((b) => b.getAttribute("aria-label")).join(" ")`)).includes("$"), "no money to pick");
  await page.click(`document.querySelector('.recap-money [role="switch"]')`, "the money switch");
  await page.waitFor(`document.querySelectorAll("${strip} button").length === ${had + 1}`, "the money screen to pick");
  assert.deepEqual(page.errors, []);
});

test("sharing a video: made here, phone-shaped, fifteen seconds, and it plays", { skip: SKIP, timeout: 110_000 }, async () => {
  const page = await open(crew);
  await page.waitFor(stage, "the first screen");
  await page.click(button("Share"), "Share");
  await page.click(`[...document.querySelectorAll('.recap-share [role="radio"], .recap-share .seg button')].find((b) => b.textContent.trim() === "Video")`, "Video");
  await page.waitFor(`${button("Make Video")} && !${button("Make Video")}.disabled || /can't make a video/.test(document.querySelector(".recap-share").textContent)`, "a way to make one");
  await sleep(300); await shot(page, "crew-share-video");
  const can = await page.eval<boolean>(`typeof VideoEncoder !== "undefined" && VideoEncoder.isConfigSupported({ codec: "avc1.640028", width: 1080, height: 1920 }).then((x) => x.supported, () => false)`);
  if (!can) return; // (this Chrome has no H.264 encoder: the page offers the slow way or the picture, tested by hand)
  await page.click(button("Make Video"), "Make Video");
  await page.waitFor(`document.querySelector(".recap-share progress")`, "how far along");
  await page.waitFor(button("Download Video"), "the video", 80_000);
  await page.click(button("Download Video"), "Download Video");
  const film = await page.waitFor<{ name: string; type: string; w: number; h: number; long: number }>(`window.__files[0] && new Promise((yes) => { const v = document.createElement("video"); v.muted = true; v.onloadeddata = () => { v.currentTime = 7; v.onseeked = () => yes({ name: window.__files[0].name, type: window.__files[0].type, w: v.videoWidth, h: v.videoHeight, long: v.duration }); }; v.onerror = () => yes({ name: "broken: " + v.error?.message }); v.src = URL.createObjectURL(new Blob([window.__files[0]], { type: "video/mp4" })); })`, "the video, read back", 15_000);
  assert.deepEqual({ ...film, long: Math.round(film.long) }, { name: "Baselyn 2025 Recap.mp4", type: "video/mp4", w: 1080, h: 1920, long: 15 });
  assert.deepEqual(page.errors, []);
});

test("one agent on a phone: a set of its own, everything within reach, nothing wider than the screen", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(solo, "?crew=recap", { width: 390, height: 844 }, { mobile: true, finger: true });
  await page.waitFor(stage, "the first screen");
  assert.match(await words(page), /^You sent Juno \d+.messages\./);
  assert.equal(await ids(page), 13);
  await sleep(1800); await shot(page, "solo-phone");
  const fits = await page.eval<{ wide: number; share: number; seen: boolean; stage: number[] }>(`(() => { const s = document.querySelector(".recap-stage").getBoundingClientRect(), b = ${button("Share")}.getBoundingClientRect(); const at = document.elementFromPoint(b.left + b.width / 2, b.bottom - 2); return { wide: document.documentElement.scrollWidth, share: b.bottom, seen: ${button("Share")}.contains(at), stage: [s.left, s.right, s.width / s.height] }; })()`);
  assert.ok(fits.wide <= 390, `${fits.wide} wide`); assert.ok(fits.stage[0] >= 0 && fits.stage[1] <= 390 && Math.abs(fits.stage[2] - 9 / 16) < 0.01, JSON.stringify(fits));
  assert.ok(fits.share <= 844 && fits.seen, "all of Share is on the screen without scrolling, and nothing lies over it");
  await page.tap(`document.querySelector(".recap-tap.next")`, "the right side"); assert.match(await words(page), /is your hour\./);
  await page.tap(button("Share"), "Share");
  await page.waitFor(`${button("Share Picture")} || ${button("Download Picture")}`, "the share window");
  await sleep(300); await shot(page, "solo-phone-share");
  assert.ok(await page.eval<number>(`document.documentElement.scrollWidth`) <= 390);
  assert.equal(await page.eval(`!!document.querySelector(".recap-money")`), false, "no ledger, no money to switch on");
  assert.deepEqual(page.errors, []);
});

test("less motion asked for: each screen stands still, finished, and waits", { skip: SKIP, timeout: 60_000 }, async () => {
  const page = await open(solo, "?crew=recap", undefined, { still: true });
  await page.waitFor(stage, "the first screen");
  const look = `${stage}.toDataURL().length + ":" + ${stage}.toDataURL().slice(-400)`, a = await page.eval(look);
  await sleep(7000);
  assert.match(await words(page), /^You sent Juno/, "still the first one after its seconds are up");
  assert.equal(await page.eval(look), a, "nothing moved");
  await key(page, "ArrowRight"); assert.match(await words(page), /is your hour\./);
});

/** The page the phone's app carries, as the app opens it. */
async function carried() {
  const dir = mkdtempSync(join(tmpdir(), "bwos-recap-page-")), page = await chrome!.newPage({ width: 402, height: 874 }, { scale: 1, mobile: true });
  writeFileSync(join(dir, "show.ts"), await packed());
  const { SHOW } = await import(join(dir, "show.ts")) as { SHOW: { made: string; knows: { habits: string[]; laughs: string[]; kinds: string[] }; css: string; js: string } };
  writeFileSync(join(dir, "show.html"), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${SHOW.css}</style><script>window.said = []; window.ReactNativeWebView = { postMessage: (m) => said.push(JSON.parse(m)) };</script><body><div id="show"></div><script>${SHOW.js}</script>`);
  await page.goto(`file://${join(dir, "show.html")}`);
  return { page, SHOW, done: async () => { await page.close(); rmSync(dir, { recursive: true, force: true }); } };
}
test("the page the phone's app carries: it plays, says what it's showing, and hands a picture and a video over in parts", { skip: SKIP, timeout: 110_000 }, async () => {
  const { page, SHOW, done } = await carried();
  try {
    assert.ok(SHOW.knows.habits.includes("sooo") && SHOW.knows.laughs.includes("lol") && SHOW.knows.kinds.includes("other"), "the words this copy can draw go with it");
    const heard = <T>(what: string, more = "true", ms = 10_000) => page.waitFor<T>(`said.find((m) => m.do === ${JSON.stringify(what)} && ${more})`, what, ms);
    const whole = async (job: number) => {
      const f = await heard<{ name: string; type: string; size: number; parts: number }>("file", `m.job === ${job}`, 80_000);
      for (let n = 0; n < f.parts; n++) { await page.eval(`recap.part(${job}, ${n})`); await heard("part", `m.job === ${job} && m.n === ${n}`); }
      const at = await page.eval<{ size: number; head: string }>(`(() => { const b = said.filter((m) => m.do === "part" && m.job === ${job}).map((m) => atob(m.data)).join(""); return { size: b.length, head: b.slice(0, 12) }; })()`);
      assert.equal(at.size, f.size, "every part came over");
      return { ...f, head: at.head };
    };
    const year = demoRecap().recap!;
    await page.eval(`recap.start(${JSON.stringify(year)}, { still: false, top: 110, bottom: 90, bars: 60 })`);
    const up = await heard<{ of: number; short: number }>("up");
    assert.equal(up.short, 15);
    assert.equal((await heard<{ id: string; bg: string; dark: boolean }>("scene")).id, "messages");
    await page.eval(`recap.go("habit")`);
    assert.deepEqual(await heard("scene", `m.id === "habit"`), { do: "scene", at: 8, id: "habit", bg: "#0A1C5C", fg: "#FBFCFF", dark: true });
    await sleep(1800); await shot(page, "packed-word");
    assert.deepEqual(await page.eval(`(() => { const b = document.querySelector(".recap-canvas").getBoundingClientRect(); return [b.width, b.height]; })()`), [402, 874], "it fills the screen, whatever its shape");
    await page.eval(`recap.looks(false)`);
    const looks = await heard<{ looks: { id: string; words: string; src: string }[] }>("looks");
    assert.equal(looks.looks[0].id, "card"); assert.equal(looks.looks.length, up.of - 1);
    assert.ok(looks.looks.every((l) => l.src.startsWith("data:image/jpeg") && !l.words.includes("$")), "no money unless it's asked for");
    await page.eval(`recap.picture(1, "card", false)`);
    const card = await whole(1);
    // a picture with money in it isn't made because it was named: the yes has to come with it
    for (const [job, yes] of [[20, "false"], [21, "undefined"], [22, `"true"`]] as const) { await page.eval(`recap.picture(${job}, "money", ${yes})`); await heard("failed", `m.job === ${job}`); }
    await page.eval(`recap.picture(23, "money", true)`); assert.equal((await heard<{ type: string }>("file", "m.job === 23")).type, "image/png");
    assert.deepEqual([card.name, card.type, card.head.slice(1, 4)], ["Baselyn 2026 Recap.png", "image/png", "PNG"]);
    const films = await heard<{ how: string | null }>("films");
    if (films.how === "fast") {
      await page.eval(`recap.film(2, "short", false)`); await heard("way", "m.job === 2");
      await page.eval(`recap.stop()`); await page.eval(`recap.film(3, "short", false)`);
      const film = await whole(3);
      assert.deepEqual([film.name, film.type, film.head.slice(4, 8)], ["Baselyn 2026 Recap.mp4", "video/mp4", "ftyp"]);
      assert.equal(await page.eval(`said.some((m) => m.do === "file" && m.job === 2)`), false, "one that was stopped never comes");
    }
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test("a video: Stop at the very last moment still stops it, and one whose encoder gives out starts over the other way", { skip: SKIP, timeout: 110_000 }, async () => {
  const { page, done } = await carried();
  try {
    await page.eval(`recap.start(${JSON.stringify(demoRecap().recap!)}, { still: false, top: 110, bottom: 90, bars: 60 })`);
    await page.eval(`recap.looks(false)`);
    if ((await page.waitFor<{ how: string | null }>(`said.find((m) => m.do === "films")`, "how it makes one")).how !== "fast") return; // (no H.264 encoder in this Chrome)
    // every frame is in and the encoder is done: Stop comes in that moment
    await page.eval(`{ const flush = VideoEncoder.prototype.flush; window.flushed = 0; VideoEncoder.prototype.flush = async function () { await flush.call(this); VideoEncoder.prototype.flush = flush; recap.stop(); window.flushed++; }; }`);
    await page.eval(`recap.film(1, "short", false)`);
    await page.waitFor(`window.flushed`, "the end of it", 60_000);
    await sleep(600);
    assert.deepEqual(await page.eval(`said.filter((m) => m.job === 1 && m.do !== "way")`), [], "no file, and nothing said to have failed");
    // the encoder gives out part of the way
    await page.eval(`{ const encode = VideoEncoder.prototype.encode; let n = 0; VideoEncoder.prototype.encode = function (...a) { if (++n > 90) throw new Error("gone"); return encode.apply(this, a); }; }`);
    await page.eval(`recap.film(2, "short", false)`);
    await page.waitFor(`said.some((m) => (m.do === "file" || m.do === "failed") && m.job === 2)`, "the video, the slow way", 45_000);
    const ways = await page.eval<number[]>(`said.filter((m) => m.do === "way" && m.job === 2).map((m) => m.part)`), again = ways.indexOf(0, 1);
    assert.ok(again > 5 && ways[again - 1] > 0.1, `it says it started over: ${ways.slice(0, again + 3)}`);
    assert.ok(ways.slice(again).length > 20 && ways.at(-1)! > 0.9 && ways.slice(again).every((w, i, all) => !i || w > all[i - 1]), "and how far along it is from there");
    assert.match(await page.eval<string>(`said.find((m) => m.do !== "way" && m.job === 2).type ?? "failed"`), /^video\//);
    assert.deepEqual(page.errors, []);
  } finally { await done(); }
});

test("nothing to look back on yet, and demo mode's own year", { skip: SKIP, timeout: 60_000 }, async () => {
  const none = await os({ empty: true }), page = await open(none);
  await page.waitFor(`/Not Much to Look Back On Yet/.test(document.querySelector(".recap")?.textContent)`, "the empty page");
  await shot(page, "empty");
  const demo = await open(none, "?demo&crew=recap");
  await demo.waitFor(`document.querySelector(".app.demo") && ${stage}`, "demo mode's recap", 20_000);
  assert.match(await words(demo), /messages\./);
  assert.ok(!demo.sent.some((s) => /\/os\/api\/recap/.test(s)), "demo mode never asks the OS");
  assert.deepEqual([...page.errors, ...demo.errors], []);
});
