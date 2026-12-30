// Music's Now Playing player on an iPad (AGENTS.md §5b: a finger's size, the width rule, one element moved by CSS).
// Two real MP3s made with ffmpeg, as test/music-player-browser.test.ts makes them. Holds:
// - every control of the card (playing, the 3-dots menu, Edit song details, Song info, trim with its handles at their
//   closest, a trimmed song's pill and Restore) and of the mini bar is a real 36 tall where a finger lands, at every
//   iPad size, and with the small-iPad fit on at 820 and 744, and the page never slides sideways;
// - the rail beside the songs or the mini bar above them goes by the Music page's own room, not the window's: the rail
//   while the page is 760 or wider (356 wide from 960, 324 below), and a 1440 desktop measured to the pixel;
// - the card is one card, moved: a half-typed Edit song details and an open trim survive the rail turning into the mini
//   bar and its sheet and back, and the sheet is a dialog only while it's open (hidden and out of reach while closed).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";
import sharp from "sharp";
import { configure, sandbox, start, stop, TOKEN, type Box } from "./helpers.ts";
import { findChrome, launch, type Browser, type Page } from "./cdp.ts";

const REPO = join(import.meta.dirname, "..");
const found = findChrome();
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const SKIP = !hasFfmpeg ? "ffmpeg not installed" : "bin" in found ? undefined : `browser tests skipped: ${found.why}`;
if (SKIP && process.env.BWOS_REQUIRE_CHROME === "1" && hasFfmpeg) throw new Error(SKIP);

function ffmpeg(args: string[]) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
  assert.equal(r.status, 0, String(r.stderr));
}

const at = "2026-12-06T12:00:00.000Z";
const track = (id: string, x: Record<string, unknown>) => ({
  id, url: null, query: null, found: "search", videoId: null, videoTitle: null, title: "", artist: "", album: "", albumArtist: "",
  track: null, disc: null, year: "", genre: "", isrc: null, spotifyId: null, state: "done", stage: null, progress: null,
  error: null, file: null, duration: null, check: null, tried: [], replacing: null, addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at, ...x,
});

let box: Box, srv: ChildProcess, dist = "", chrome: Browser | null = null;
before(async () => {
  if (SKIP) return;
  dist = mkdtempSync(join(tmpdir(), "bwos-music-ipad-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => { c.features = { ...(c.features ?? {}), music: true }; });

  const artPath = join(box.dir, "art.jpg");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#3a1c71"/><circle cx="200" cy="200" r="90" fill="#d76d77"/></svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toFile(artPath);
  const file1 = "Music/Coral Avenue/Solstice/01. Midnight Lanterns.mp3", abs1 = join(box.library, file1);
  mkdirSync(dirname(abs1), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=12", "-i", artPath, "-map", "0:a", "-map", "1:v:0", "-disposition:v:0", "attached_pic",
    "-c:a", "libmp3lame", "-b:a", "192k", "-c:v", "copy", "-id3v2_version", "3", "-metadata", "title=Midnight Lanterns", "-metadata", "artist=Coral Avenue", abs1]);
  const file2 = "Music/Marisol Vega/Slow Tide/02. Slow Tide.mp3", abs2 = join(box.library, file2);
  mkdirSync(dirname(abs2), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=520:duration=8", "-c:a", "libmp3lame", "-b:a", "192k", "-id3v2_version", "3",
    "-metadata", "title=Slow Tide", "-metadata", "artist=Marisol Vega", abs2]);

  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([{
    id: "mlist00001", name: "Liked songs", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at,
    tracks: [
      // (a source link, so Song info has its link to measure)
      track("t000000001", { title: "Midnight Lanterns", artist: "Coral Avenue", album: "Solstice", track: 1, year: "2026", genre: "Indie", file: file1, duration: 12,
        url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", videoTitle: "Midnight Lanterns (sample)" }),
      // (already trimmed, so its pill and the Restore strip are there to measure; never restored here)
      track("t000000002", { title: "Slow Tide", artist: "Marisol Vega", album: "Evening", track: 2, year: "2025", genre: "Soul", file: file2, duration: 8,
        trim: { start: 2, end: null, at, original: "Replaced songs/Trim originals/Slow Tide.mp3", before: 10, length: 8, check: null } }),
      track("t000000003", { title: "Kite Weather", artist: "Odessa Park", album: "Small Hours", track: 3, year: "2023", genre: "Pop", state: "waiting", doneAt: null }),
    ],
  }]));

  srv = await start(box, { BWOS_DIST: dist });
  chrome = await launch((found as { bin: string }).bin);
});

after(async () => {
  const failed: unknown[] = [];
  const step = async (f: () => unknown) => { try { await f(); } catch (e) { failed.push(e); } };
  await step(() => chrome?.close());
  await step(async () => { if (srv && srv.exitCode === null && srv.signalCode === null) await stop(srv); });
  const rm = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await step(() => dist && rm(dist));
  await step(() => box && rm(box.dir));
  if (failed.length) throw new AggregateError(failed, "Cleanup failed");
});

type Size = { name: string; width: number; height: number; side: boolean | null; touch: boolean; fit?: boolean };
const sel = (s: string) => `document.querySelector(${JSON.stringify(s)})`;
const shownJs = `(el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden"`;

async function openMusic(z: Size) {
  const page = await chrome!.newPage({ width: z.width, height: z.height }, { mobile: z.touch });
  if (z.touch) await page.touchOnly();
  await page.smallIpadFit(!!z.fit);
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.init(`try { const k = "bwos.layout.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.demo = false; v.tabs = []; delete v.active; localStorage.setItem(k, JSON.stringify(v)); } catch {}`);
  await page.goto(`${box.base}/?view=music`);
  await page.waitFor(`document.querySelectorAll(".mu-song").length === 3`, "the songs", 30_000);
  if (z.side !== null) await side(page, z.side);
  // (the throwaway OS's own notices slide in over the top: not the page's)
  await page.eval(`document.head.appendChild(Object.assign(document.createElement("style"), { textContent: ".nb-banners { display: none !important; }" })) && true`);
  await page.eval(`document.fonts.ready.then(() => true)`);
  await page.settle();
  return page;
}
async function side(page: Page, open: boolean) {
  await page.eval(`(() => { if (document.querySelector(".main").classList.contains("side-hidden") === ${open}) document.querySelector('.titlebar button[title*="side panel"]').click(); return true; })()`);
  await page.waitFor(`document.querySelector(".main").classList.contains("side-hidden") === ${!open}`, `the side panel ${open ? "open" : "closed"}`);
}
const press = (page: Page, z: Size, element: string, what: string) => (z.touch ? page.tap(element, what) : page.click(element, what));
async function play(page: Page, z: Size, row = 1) {
  await press(page, z, `document.querySelectorAll(".mu-song")[${row - 1}].querySelector('button[aria-label="Play"]')`, `Play song ${row}`);
  await page.waitFor(`document.querySelector(".mu-player-rail .mu-player-card") || document.querySelector(".mu-mini")`, "the player");
  await page.waitFor(`(() => { const c = document.querySelector(".mu-player-card"); return !c || Number(c.querySelector(".mu-seek-input")?.max) > 0 || c.innerText; })()`, "the song's length known", 15_000);
  await page.settle();
}
const where = (page: Page) => page.eval<{ rail: boolean; mini: boolean; railBox: { x: number; w: number } | null; col: number; title: number; overflow: boolean }>(`(() => {
  const shown = ${shownJs};
  const rail = document.querySelector(".mu-player-rail"), b = rail && shown(rail) ? rail.getBoundingClientRect() : null;
  const title = document.querySelector(".mu-song .list-row-main");
  return { rail: !!b && shown(rail.querySelector(".mu-player-card")), mini: shown(document.querySelector(".mu-mini")), railBox: b ? { x: Math.round(b.left), w: Math.round(b.width) } : null,
    col: Math.round(document.querySelector(".mu-main-col").getBoundingClientRect().width), title: Math.round(title.getBoundingClientRect().width),
    overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 };
})()`);


// The rail's own scrollbar must not undo it. The rail makes the page taller; where that brings the page's scrollbar, the
// workspace is 10 narrower, and just over 760 that read as under it: the mini bar came back, the page got shorter, the
// scrollbar went, and the rail came back, about sixty times a second for ever (a window 1136 to 1145 wide,
// the side panel open). Going down now takes a scrollbar's width more than going up.
test("the rail never flips with the mini bar when the page's scrollbar moves the width across 760 (a 1140-wide window at every height)", { skip: SKIP, timeout: 300_000 }, async () => {
  const z: Size = { name: "a 1140 window with a mouse", width: 1140, height: 600, side: true, touch: false };
  const page = await openMusic(z);
  try {
    await play(page, z);
    await page.eval(`(() => { window.__flips = 0; new MutationObserver(() => window.__flips++).observe(document.querySelector(".mu-workspace"), { attributes: true, attributeFilter: ["class"] }); return true; })()`);
    const widths = new Set<number>(), bad: string[] = [];
    for (let height = 600; height <= 1300; height += 20) {
      await page.resize({ width: 1140, height });
      await page.eval(`(window.__flips = 0, true)`);
      await new Promise((r) => setTimeout(r, 350));
      const r = await page.eval<{ flips: number; w: number }>(`({ flips: window.__flips, w: Math.round(document.querySelector(".mu-workspace").getBoundingClientRect().width) })`);
      widths.add(r.w);
      if (r.flips > 2) bad.push(`${height} tall: the rail and the mini bar changed places ${r.flips} times in a third of a second (workspace ${r.w})`);
    }
    // (the test only means something if the scrollbar really came and went across the line on the way)
    assert.ok([...widths].some((w) => w >= 760) && [...widths].some((w) => w < 760), `the workspace was on both sides of 760 on the way: ${[...widths].join(", ")}`);
    assert.deepEqual(bad, []);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

// ---- the room rule ----

// the page's own room (the Music workspace) at each size: rail from 760, 356 wide from 960
const ROOM: (Size & { want: "rail" | "mini"; railW?: number })[] = [
  { name: "desktop 1440, side panel open (1064)", width: 1440, height: 900, side: true, touch: false, want: "rail", railW: 356 },
  { name: "13-inch sideways (1016)", width: 1376, height: 1032, side: true, touch: true, want: "rail", railW: 356 },
  { name: "11-inch sideways (820)", width: 1180, height: 820, side: true, touch: true, want: "rail", railW: 324 },
  { name: "13-inch upright, side panel closed (936)", width: 1032, height: 1376, side: false, touch: true, want: "rail", railW: 324 },
  { name: "13-inch upright, side panel open (672)", width: 1032, height: 1376, side: true, touch: true, want: "mini" },
  { name: "11-inch upright (460)", width: 820, height: 1180, side: true, touch: true, want: "mini" },
  { name: "mini upright (384)", width: 744, height: 1133, side: true, touch: true, want: "mini" },
  { name: "a 1060 window with a mouse, side panel open (684)", width: 1060, height: 800, side: true, touch: false, want: "mini" },
  { name: "a phone (390×844)", width: 390, height: 844, side: null, touch: true, want: "mini" },
];

test("the player's rail goes by the Music page's own room, not the window's: the rail from 760, the mini bar below, a phone as it was", { skip: SKIP, timeout: 300_000 }, async () => {
  const problems: string[] = [];
  for (const z of ROOM) {
    const page = await openMusic(z);
    try {
      await play(page, z);
      const w = await where(page);
      if (w.rail === w.mini) problems.push(`${z.name}: rail ${w.rail}, mini bar ${w.mini} (one of them, not ${w.rail ? "both" : "neither"})`);
      else if ((z.want === "rail") !== w.rail) problems.push(`${z.name}: the ${w.rail ? "rail" : "mini bar"}, not the ${z.want === "rail" ? "rail" : "mini bar"}`);
      else if (z.railW && w.railBox?.w !== z.railW) problems.push(`${z.name}: the rail ${w.railBox?.w} wide, not ${z.railW}`);
      if (w.overflow) problems.push(`${z.name}: the page slides sideways`);
      if (z.width === 1060) { if (w.title <= 150) problems.push(`${z.name}: the title column ${w.title} wide (150 or less)`); }
      if (z.width === 1440) {
        // the desktop guard, pixel for pixel: the page's 32 px edges, the 356 rail 20 from the songs
        assert.deepEqual({ rail: w.railBox, col: w.col }, { rail: { x: 1052, w: 356 }, col: 688 }, "1440 desktop: the rail and the songs column where they belong");
      }
      assert.deepEqual(page.errors, [], `${z.name}: no page errors`);
    } finally { await page.close(); }
  }
  assert.deepEqual(problems, []);
});

// ---- a finger's size ----

// every control in the card and the mini bar (the range sliders and the trim handles too): its tap 36 tall, and what the
// browser hits 2px inside the top and bottom of that 36, and at its middle, is the control (fingerSize's approach,
// test/ipad-layout-browser.test.ts, with the sliders counted). The open 3-dots menu is over the buttons under it on
// purpose: what it covers isn't a finger's while it's open (its own items are measured).
const FINGER = `((where) => {
  const ctl = "button, select, textarea, input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), a[href], [role=button], [role=slider]";
  const shown = ${shownJs};
  const name = (el) => { if (!el) return "nothing"; let s = el.tagName.toLowerCase(); const c = typeof el.className === "string" ? el.className.trim() : ""; if (c) s += "." + c.split(/\\s+/).slice(0, 2).join("."); const l = el.getAttribute?.("aria-label") || (el.innerText || "").trim().slice(0, 30); return l ? s + ' "' + l + '"' : s; };
  const claim = (el) => Math.max(el.getBoundingClientRect().height, ...["::before", "::after"].map((ps) => { const cs = getComputedStyle(el, ps); return cs.content !== "none" && cs.position === "absolute" ? parseFloat(cs.height) || 0 : 0; }));
  const all = [...document.querySelectorAll(".mu-player-card, .mu-mini")].filter(shown).flatMap((r) => [...r.querySelectorAll(ctl)]).filter((el) => shown(el) && !el.closest("[hidden], [inert], [aria-hidden=true]"));
  const out = [];
  if (!all.length) out.push(where + ": nothing to measure");
  const mine = (el, at) => !!at && (at === el || el.contains(at));
  const menu = (el, at) => !!at?.closest(".ctx-menu") && !el.closest(".ctx-menu");
  for (const el of all) {
    const h = claim(el);
    if (h < 35.5) { out.push(where + ": " + name(el) + " under 36 for a finger at " + Math.round(h)); continue; }
    el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const r = el.getBoundingClientRect(), mid = (r.top + r.bottom) / 2, x = Math.min(Math.max((r.left + r.right) / 2, 1), innerWidth - 1);
    const atMid = document.elementFromPoint(x, mid);
    if (menu(el, atMid)) continue;
    if (!mine(el, atMid)) { out.push(where + ": " + name(el) + "'s middle is covered by " + name(atMid)); continue; }
    for (const [edge, y] of [["top", mid - Math.min(h, 36) / 2 + 2], ["bottom", mid + Math.min(h, 36) / 2 - 2]]) {
      const at = document.elementFromPoint(x, y);
      if (!mine(el, at) && !menu(el, at)) out.push(where + ": " + name(el) + "'s 36px tap " + edge + " goes to " + name(at) + " (" + Math.round(r.height) + " tall)");
    }
  }
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1) out.push(where + ": the page slides sideways");
  return out;
})`;

const FINGERS: Size[] = [
  { name: "13-inch upright", width: 1032, height: 1376, side: true, touch: true },
  { name: "13-inch upright, side panel closed", width: 1032, height: 1376, side: false, touch: true },
  { name: "13-inch sideways", width: 1376, height: 1032, side: true, touch: true },
  { name: "11-inch upright", width: 820, height: 1180, side: true, touch: true },
  { name: "11-inch sideways", width: 1180, height: 820, side: true, touch: true },
  { name: "mini upright", width: 744, height: 1133, side: true, touch: true },
  { name: "11-inch upright, fit on", width: 820, height: 1180, side: true, touch: true, fit: true },
  { name: "mini upright, fit on", width: 744, height: 1133, side: true, touch: true, fit: true },
];

async function fingerProblems(z: Size) {
  const page = await openMusic(z);
  const out: string[] = [];
  const measure = async (what: string) => { await page.settle(); out.push(...await page.eval<string[]>(`${FINGER}(${JSON.stringify(`${z.name}, ${what}`)})`)); };
  const card = (s: string) => sel(`.mu-player-card ${s}`);
  try {
    const laidOut = await page.eval<number>("document.documentElement.clientWidth"), want = z.fit ? Math.round(z.width / 0.9) : z.width;
    if (laidOut !== want) return [`${z.name}: laid out ${laidOut} wide, not ${want}`];
    await play(page, z);
    if (await page.eval<boolean>(`!!document.querySelector(".mu-mini")`)) {
      await measure("the mini bar");
      await page.tap(sel(".mu-mini-open"), "open the sheet");
      await page.waitFor(`document.querySelector(".mu-sheet .mu-player-card")?.getClientRects().length > 0`, "the sheet open");
    }
    await measure("playing");
    await page.tap(card(`button[aria-label="Song options"]`), "3-dots");
    await page.waitFor(sel('.ctx-menu[aria-label="Song options"]'), "the menu open");
    await measure("the 3-dots menu open");
    await page.tap(sel(`.ctx-menu[aria-label="Song options"] [role=menuitem]:nth-of-type(1)`), "Edit song details");
    await page.waitFor(card(".mu-song-edit"), "Edit song details open");
    await measure("Edit song details");
    await page.tap(card(".mu-song-edit .mu-trim-cancel"), "Cancel");
    await page.tap(card(`button[aria-label="Song options"]`), "3-dots");
    await page.waitFor(sel('.ctx-menu[aria-label="Song options"]'), "the menu open");
    await page.tap(sel(`.ctx-menu[aria-label="Song options"] [role=menuitem]:nth-of-type(2)`), "Song info");
    await page.waitFor(`${card(".mu-song-info")} && /kbps/.test(${card(".mu-song-info")}.innerText)`, "Song info read", 15_000);
    await measure("Song info");
    await page.tap(card(".mu-song-info .mu-trim-cancel"), "Done");
    await page.tap(card(`button[aria-label="Trim song"]`), "Scissors");
    await page.waitFor(card(".mu-trim-panel"), "trim open");
    await measure("trim open");
    // the two handles at their closest (5 s apart): the start as far right as it goes
    await page.eval(`${card(`button[aria-label="Trim start"]`)}.focus(); true`);
    for (let i = 0; i < 3; i++) await page.press("ArrowRight", { shift: true });
    await page.waitFor(`${card(`button[aria-label="Trim start"]`)}.getAttribute("aria-valuenow") === "7"`, "the start handle 5 s from the end");
    await measure("trim, the handles at their closest");
    await page.tap(card(".mu-trim-panel .mu-trim-cancel"), "Cancel trim");
    // a trimmed song: its pill, then the Restore strip
    await page.tap(card(`button[aria-label="Next"]`), "Next");
    await page.waitValue(`${card(".mu-player-title")}?.textContent`, "Slow Tide", "Slow Tide playing");
    await page.waitFor(card(".mu-trimmed-pill"), "the Trimmed pill");
    await measure("a trimmed song");
    await page.tap(card(".mu-trimmed-pill"), "the Trimmed pill");
    await page.waitFor(card(".mu-restore-box"), "the Restore strip");
    await measure("a trimmed song's Restore strip");
    if (page.errors.length) out.push(`${z.name}: page errors ${page.errors.join("; ")}`);
    return out;
  } finally { await page.close(); }
}

test("every control of the Now Playing card and the mini bar is a finger's 36 at every iPad size, the fit on too, and nothing slides sideways", { skip: SKIP, timeout: 600_000 }, async () => {
  const all: string[] = [];
  for (const z of FINGERS) all.push(...await fingerProblems(z));
  assert.deepEqual(all, []);
});

test("a phone and a mouse keep the card's own sizes (the finger's sizes are for an iPad only)", { skip: SKIP, timeout: 120_000 }, async () => {
  const sizes = `(() => { const h = (s) => { const e = document.querySelector(".mu-player-card " + s); return e ? Math.round(e.getBoundingClientRect().height) : null; };
    return { close: h('button[aria-label="Close player"]'), seek: h(".mu-seek-input"), vol: h(".mu-vol-input"), seekWrap: h(".mu-seek-wrap") }; })()`;
  const phone = await openMusic({ name: "phone", width: 390, height: 844, side: null, touch: true });
  try {
    await play(phone, { name: "phone", width: 390, height: 844, side: null, touch: true });
    await phone.tap(sel(".mu-mini-open"), "open the sheet");
    await phone.waitFor(`document.querySelector(".mu-sheet .mu-player-card")?.getClientRects().length > 0`, "the sheet open");
    assert.deepEqual(await phone.eval(sizes), { close: 32, seek: 22, vol: 26, seekWrap: 22 }, "a phone: as on main");
  } finally { await phone.close(); }
  const desk = await openMusic({ name: "desktop", width: 1440, height: 900, side: true, touch: false });
  try {
    await play(desk, { name: "desktop", width: 1440, height: 900, side: true, touch: false });
    assert.deepEqual(await desk.eval(sizes), { close: 32, seek: 22, vol: 26, seekWrap: 22 }, "a mouse: as on main");
  } finally { await desk.close(); }
});

// ---- one card, moved ----

test("one Now Playing card: a half-typed Edit song details and an open trim survive the rail becoming the mini bar's sheet and back (13-inch turned, a finger)", { skip: SKIP, timeout: 180_000 }, async () => {
  const z: Size = { name: "13-inch sideways", width: 1376, height: 1032, side: true, touch: true };
  const page = await openMusic(z);
  const card = (s: string) => sel(`.mu-player-card ${s}`);
  const state = () => page.eval<{ same: boolean; shown: boolean; railShown: boolean; mini: boolean; dialog: boolean; modal: string | null; hiddenOrInert: boolean; title: string | null; trimStart: string | null; inRail: boolean }>(`(() => {
    const shown = ${shownJs}, c = document.querySelector(".mu-player-card"), d = c?.closest("[role=dialog]");
    return { same: window.__card === c, shown: shown(c), railShown: shown(document.querySelector(".mu-player-rail")), mini: shown(document.querySelector(".mu-mini")),
      dialog: !!d, modal: d?.getAttribute("aria-modal") ?? null, hiddenOrInert: !!c?.closest("[hidden], [inert]"),
      title: c?.querySelector('.mu-song-edit input[placeholder="Song title"]')?.value ?? null,
      trimStart: c?.querySelector('button[aria-label="Trim start"]')?.getAttribute("aria-valuenow") ?? null, inRail: !!c?.closest(".mu-player-rail") };
  })()`);
  try {
    await play(page, z);
    assert.equal((await where(page)).rail, true, "13-inch sideways: the rail");
    await page.eval(`window.__card = document.querySelector(".mu-player-card"); true`);
    await page.tap(card(`button[aria-label="Song options"]`), "3-dots");
    await page.waitFor(sel('.ctx-menu[aria-label="Song options"]'), "the menu");
    await page.tap(sel(`.ctx-menu[aria-label="Song options"] [role=menuitem]:nth-of-type(1)`), "Edit song details");
    await page.waitFor(card(".mu-song-edit"), "Edit song details");
    await page.fill(card(`.mu-song-edit input[placeholder="Song title"]`), "Half-typed new title");
    let s = await state();
    assert.equal(s.dialog, false, "the rail is not a dialog");

    // turned upright: no room for the rail (the page 648 wide): the mini bar, the card hidden and out of reach
    await page.resize({ width: 1032, height: 1376 });
    await page.waitFor(`document.querySelector(".mu-mini")`, "the mini bar after turning upright");
    await page.settle();
    s = await state();
    assert.equal(s.same, true, "upright: the same card, not a new one");
    assert.equal(s.shown, false, "upright, the sheet closed: the card isn't on screen");
    assert.equal(s.hiddenOrInert, true, "upright, the sheet closed: the card is hidden (no taps, no focus)");
    assert.equal(s.dialog, false, "a closed sheet is no dialog");
    const ax = await page.ax();
    assert.ok(!ax.includes("Save details") && !ax.includes("Now Playing"), "a closed sheet isn't read by a screen reader");
    assert.equal(await page.eval<boolean>(`(() => { const i = document.querySelector('.mu-player-card .mu-song-edit input'); i?.focus(); return document.activeElement === i; })()`), false, "a closed sheet takes no focus");

    await page.tap(sel(".mu-mini-open"), "open the sheet");
    await page.waitFor(`document.querySelector(".mu-player-card")?.getClientRects().length > 0`, "the sheet open");
    s = await state();
    assert.deepEqual({ same: s.same, shown: s.shown, dialog: s.dialog, modal: s.modal, title: s.title }, { same: true, shown: true, dialog: true, modal: "true", title: "Half-typed new title" }, "the sheet: the same card, a dialog, the typed title kept");
    // Escape closes the sheet (the mini bar back), the typed title still kept. (Sent from the page: an Escape through
    // the browser's own input, Input.dispatchKeyEvent, stops headless Chrome drawing frames on a page with a touch
    // screen, the rail alone too, and every tap after it hangs)
    await page.eval(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`);
    await page.waitFor(`document.querySelector(".mu-mini")`, "the mini bar after Escape");
    s = await state();
    assert.deepEqual({ same: s.same, shown: s.shown, title: s.title }, { same: true, shown: false, title: "Half-typed new title" }, "Escape: closed, the card kept");
    // the backdrop's tap closes it too
    await page.tap(sel(".mu-mini-open"), "open the sheet again");
    await page.waitFor(`document.querySelector(".mu-player-card")?.getClientRects().length > 0`, "the sheet open again");
    await page.tapAt(6, 1370);
    await page.waitFor(`document.querySelector(".mu-mini")`, "the mini bar after a tap on the backdrop");

    // turned back: the rail, the same card, the typed title still there
    await page.resize({ width: 1376, height: 1032 });
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-player-card")`, "the rail after turning back");
    await page.settle();
    s = await state();
    assert.deepEqual({ same: s.same, shown: s.shown, inRail: s.inRail, dialog: s.dialog, mini: s.mini, title: s.title }, { same: true, shown: true, inRail: true, dialog: false, mini: false, title: "Half-typed new title" }, "back in the rail: the same card and the typed title");

    // an open trim with its start moved survives the same trip
    await page.tap(card(".mu-song-edit .mu-trim-cancel"), "Cancel the edit");
    await page.tap(card(`button[aria-label="Trim song"]`), "Scissors");
    await page.waitFor(card(".mu-trim-panel"), "trim open");
    await page.eval(`${card(`button[aria-label="Trim start"]`)}.focus(); true`);
    await page.press("ArrowRight", { shift: true });
    await page.waitFor(`${card(`button[aria-label="Trim start"]`)}.getAttribute("aria-valuenow") === "5"`, "the start at 5 s");
    await page.resize({ width: 1032, height: 1376 });
    await page.waitFor(`document.querySelector(".mu-mini")`, "the mini bar");
    await page.tap(sel(".mu-mini-open"), "open the sheet");
    await page.waitFor(`document.querySelector(".mu-player-card")?.getClientRects().length > 0`, "the sheet open");
    s = await state();
    assert.deepEqual({ same: s.same, trimStart: s.trimStart }, { same: true, trimStart: "5" }, "the sheet: the open trim, its start kept");
    await page.resize({ width: 1376, height: 1032 });
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-player-card")`, "the rail");
    s = await state();
    assert.deepEqual({ same: s.same, inRail: s.inRail, dialog: s.dialog, trimStart: s.trimStart }, { same: true, inRail: true, dialog: false, trimStart: "5" }, "back in the rail: the open trim, its start kept");

    // the X still stops the song and takes the card away
    await page.tap(card(`button[aria-label="Close player"]`), "Close player");
    await page.waitFor(`!document.querySelector(".mu-player-card") && !document.querySelector(".mu-mini")`, "the player gone");
    assert.deepEqual(page.errors, [], "no page errors");
  } finally { await page.close(); }
});
