// Music Now Playing card + inline start/end trimmer in headless Chrome (desktop, portrait iPad, and phone).
// Verifies Kira's player layout (artwork, title/artist, scissors, AirPlay, seek, prev/play/next, volume),
// inline dual-handle trimming with real ffmpeg MP3s, restoring original, and zero horizontal overflow on touch devices.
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

const SHOTS = process.env.BWOS_MUSIC_SHOTS || "";
function ffmpeg(args: string[]) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
  assert.equal(r.status, 0, String(r.stderr));
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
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
  dist = mkdtempSync(join(tmpdir(), "bwos-music-player-dist-"));
  const { build } = await import("vite");
  await build({ root: REPO, configFile: join(REPO, "vite.config.ts"), logLevel: "error", build: { outDir: dist, emptyOutDir: true, copyPublicDir: false } });
  box = await sandbox();
  configure(box, (c) => { c.features = { ...(c.features ?? {}), music: true }; c.instance = { product: "Kira OS", owner: "Kira", pronoun: "she" }; });

  // Generate 2 real MP3s: first with lush gradient cover art (12s), second without cover art (8s)
  const artPath = join(box.dir, "art.jpg");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#3a1c71"/><stop offset="50%" stop-color="#d76d77"/><stop offset="100%" stop-color="#ffaf7b"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="185" r="90" fill="rgba(255,255,255,0.16)"/><text x="200" y="340" text-anchor="middle" font-family="sans-serif" font-size="26" font-weight="700" fill="rgba(255,255,255,0.9)">SOLSTICE</text></svg>`;
  await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toFile(artPath);

  const file1 = "Music/Coral Avenue/Solstice/01. Midnight Lanterns.mp3", abs1 = join(box.library, file1);
  mkdirSync(dirname(abs1), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=350:duration=2", "-f", "lavfi", "-i", "sine=frequency=660:duration=8", "-f", "lavfi", "-i", "sine=frequency=1100:duration=2", "-i", artPath,
    "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]", "-map", "[a]", "-map", "3:v:0", "-disposition:v:0", "attached_pic",
    "-c:a", "libmp3lame", "-b:a", "256k", "-c:v", "copy", "-id3v2_version", "3", "-write_id3v1", "1",
    "-metadata", "title=Midnight Lanterns", "-metadata", "artist=Coral Avenue", "-metadata", "album=Solstice", abs1]);

  const file2 = "Music/Marisol Vega/Slow Tide/02. Slow Tide.mp3", abs2 = join(box.library, file2);
  mkdirSync(dirname(abs2), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=520:duration=8", "-c:a", "libmp3lame", "-b:a", "192k", "-id3v2_version", "3",
    "-metadata", "title=Slow Tide", "-metadata", "artist=Marisol Vega", abs2]);

  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([{
    id: "mlist00001", name: "Liked songs", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at,
    tracks: [
      track("t000000001", { title: "Midnight Lanterns", artist: "Coral Avenue", album: "Solstice", track: 1, year: "2026", genre: "Indie", file: file1, duration: 12 }),
      track("t000000002", { title: "Slow Tide", artist: "Marisol Vega", album: "Evening", track: 2, year: "2025", genre: "Soul", file: file2, duration: 8 }),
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

async function openMusic(width: number, height: number, touch: boolean) {
  const page = await chrome!.newPage({ width, height }, { scale: 1, mobile: touch });
  if (touch) await page.touchOnly();
  await page.cookie({ name: "bwos", value: TOKEN, url: box.base });
  await page.goto(`${box.base}/?view=music`);
  await page.waitFor(`document.querySelectorAll(".mu-song").length === 2`, "two songs in the list", 30_000);
  await page.settle();
  return page;
}

const sel = (s: string) => `document.querySelector(${JSON.stringify(s)})`;

test("Desktop: Now Playing card shows cover art, switches Next/Prev, trims start+end inline, and restores original", { skip: SKIP }, async () => {
  const page = await openMusic(1440, 900, false);
  try {
    // Click Play on Midnight Lanterns
    await page.click(sel(`.mu-song button[aria-label="Play"]`), "Play row 1");
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-player-card")`, "desktop Now Playing rail");
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-player-art img")?.complete && document.querySelector(".mu-player-rail .mu-player-art img")?.naturalWidth > 0`, "embedded album art loaded", 15_000);
    await page.waitFor(`Number(document.querySelector(".mu-player-rail .mu-seek-input")?.max) >= 11`, "audio metadata loaded", 15_000);
    await page.settle();
    await shot(page, "01-desktop-now-playing");

    const info = await page.eval<{ title: string; artist: string; hasScissors: boolean; hasMenu: boolean }>(`(() => {
      const c = document.querySelector(".mu-player-rail .mu-player-card");
      return {
        title: c.querySelector(".mu-player-title")?.textContent ?? "",
        artist: c.querySelector(".mu-player-artist")?.textContent ?? "",
        hasScissors: !!c.querySelector('button[aria-label="Trim song"]'),
        hasMenu: !!c.querySelector('button[aria-label="Song options"]'),
      };
    })()`);
    assert.deepEqual(info, { title: "Midnight Lanterns", artist: "Coral Avenue", hasScissors: true, hasMenu: true });

    // Open 3-dots menu -> inspect menu, then open Song info -> verify real audio + tag metadata
    await page.click(sel(`.mu-player-rail button[aria-label="Song options"]`), "3-dots menu");
    await page.waitFor(`document.querySelector('.ctx-menu[aria-label="Song options"]')`, "3-dots menu open");
    await page.settle();
    await shot(page, "07-desktop-menu");
    await page.click(sel(`.ctx-menu[aria-label="Song options"] [role=menuitem]:nth-of-type(2)`), "Song info");
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-song-info") && /kbps/.test(document.querySelector(".mu-player-rail .mu-song-info").innerText)`, "Song info loaded with audio specs", 15_000);
    await page.settle();
    await shot(page, "08-desktop-song-info");
    const infoText = await page.eval<string>(`document.querySelector(".mu-player-rail .mu-song-info").innerText`);
    assert.match(infoText, /Solstice/);
    assert.match(infoText, /ID3v2\.3/);
    assert.match(infoText, /Embedded cover/);

    // Switch to Edit details from Song info, update title & track #, save, verify card + table update
    await page.click(sel(`.mu-player-rail .mu-song-info .mu-trim-restore`), "Edit details");
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-song-edit")`, "Edit song details form open");
    await page.settle();
    await shot(page, "09-desktop-edit-song");
    await page.fill(sel(`.mu-player-rail .mu-song-edit input[placeholder="Song title"]`), "Midnight Lanterns (Edit)");
    await page.fill(sel(`.mu-player-rail .mu-song-edit input[placeholder="1"]`), "4");
    await page.click(sel(`.mu-player-rail .mu-song-edit .mu-trim-save`), "Save details");
    await page.waitValue(`document.querySelector(".mu-player-rail .mu-player-title")?.textContent`, "Midnight Lanterns (Edit)", "card title updated after save", 15_000);
    // Rename back so later assertions match original title
    await page.click(sel(`.mu-player-rail button[aria-label="Song options"]`), "3-dots menu");
    await page.waitFor(`document.querySelector('.ctx-menu[aria-label="Song options"]')`, "3-dots menu open");
    await page.click(sel(`.ctx-menu[aria-label="Song options"] [role=menuitem]:nth-of-type(1)`), "Edit song details");
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-song-edit")`, "Edit form open");
    await page.fill(sel(`.mu-player-rail .mu-song-edit input[placeholder="Song title"]`), "Midnight Lanterns");
    await page.fill(sel(`.mu-player-rail .mu-song-edit input[placeholder="1"]`), "1");
    await page.click(sel(`.mu-player-rail .mu-song-edit .mu-trim-save`), "Save details back");
    await page.waitValue(`document.querySelector(".mu-player-rail .mu-player-title")?.textContent`, "Midnight Lanterns", "card title restored", 15_000);

    // Next switches to Slow Tide (no cover -> fallback note icon), Previous switches back
    await page.click(sel(`.mu-player-rail button[aria-label="Next"]`), "Next");
    await page.waitValue(`document.querySelector(".mu-player-rail .mu-player-title")?.textContent`, "Slow Tide", "switched to Slow Tide");
    await page.waitFor(`!!document.querySelector(".mu-player-rail .mu-player-art-empty")`, "fallback note icon for track without cover");
    await page.click(sel(`.mu-player-rail button[aria-label="Previous"]`), "Previous");
    await page.waitValue(`document.querySelector(".mu-player-rail .mu-player-title")?.textContent`, "Midnight Lanterns", "back to Midnight Lanterns");
    await page.waitFor(`Number(document.querySelector(".mu-player-rail .mu-seek-input")?.max) >= 11`, "Midnight Lanterns duration ready");

    const yellowScissors = async (when: string) => {
      const colours = await page.eval(`(() => {
        const b = document.querySelector('.mu-player-rail button[aria-label="Trim song"]'), s = getComputedStyle(b);
        return [getComputedStyle(b.querySelector("svg")).color, s.backgroundColor, s.borderTopColor, s.borderTopStyle, s.borderTopWidth];
      })()`);
      assert.deepEqual(colours, ["rgb(245, 197, 24)", "rgba(245, 197, 24, 0.16)", "rgba(245, 197, 24, 0.4)", "solid", "1px"], "yellow scissors, fill and border " + when);
    };
    // Open inline trim mode by clicking Scissors
    await page.click(sel(`.mu-player-rail button[aria-label="Trim song"]`), "Scissors");
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-trim-panel")`, "inline trim panel open");
    assert.equal(await page.eval<boolean>(`document.querySelector('.mu-player-rail button[aria-label="Trim song"]').getAttribute("aria-pressed") === "true"`), true, "scissors is pressed in trim mode");
    assert.equal(await page.eval<boolean>(`!!document.querySelector(".mu-player-rail .mu-player-controls")`), false, "transport controls replaced by Cancel/Save trim");

    // Move start handle right (+2s via 4x ArrowRight) and end handle left (-2s via 4x ArrowLeft)
    await page.eval(`document.querySelector('.mu-player-rail button[aria-label="Trim start"]').focus()`);
    for (let i = 0; i < 4; i++) await page.press("ArrowRight");
    await page.eval(`document.querySelector('.mu-player-rail button[aria-label="Trim end"]').focus()`);
    for (let i = 0; i < 4; i++) await page.press("ArrowLeft");
    await page.settle();
    await yellowScissors("while trimming");
    await shot(page, "02-desktop-trim-mode");

    // Save trim -> real ffmpeg cut -> Trimmed pill appears, scissors marks the saved trim
    await page.click(sel(`.mu-player-rail .mu-trim-save`), "Save trim");
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-trimmed-pill")`, "Trimmed pill visible after save", 20_000);
    await page.settle();
    await shot(page, "03-desktop-trimmed");
    const pill = await page.eval<string>(`document.querySelector(".mu-player-rail .mu-trimmed-pill")?.textContent ?? ""`);
    assert.match(pill, /Trimmed · 0:08/);
    assert.equal(await page.eval<boolean>(`document.querySelector('.mu-player-rail button[aria-label="Trim song"]').matches('.is-trimmed[aria-pressed="false"]')`), true, "scissors marks the saved trim outside edit mode");
    await yellowScissors("after saving");

    // Tap yellow scissors again -> Restore original strip -> Restore original
    await page.click(sel(`.mu-player-rail button[aria-label="Trim song"]`), "open restore strip");
    await page.waitFor(`document.querySelector(".mu-player-rail .mu-trim-restore")`, "Restore original button visible");
    await page.click(sel(`.mu-player-rail .mu-trim-restore`), "Restore original");
    await page.waitFor(`!document.querySelector(".mu-player-rail .mu-trimmed-pill") && !document.querySelector(".mu-player-rail .mu-restore-box")`, "original restored", 20_000);
    assert.equal(await page.eval(`document.querySelector('.mu-player-rail button[aria-label="Trim song"]').classList.contains("is-trimmed")`), false);
    assert.deepEqual(page.errors, [], "zero page errors on desktop");
  } finally { await page.close(); }
});

test("iPad portrait (820×1180) and iPhone (390×844): mini bar expands into full Now Playing sheet with inline trimmer and no overflow", { skip: SKIP }, async () => {
  const ipad = await openMusic(820, 1180, true);
  try {
    await ipad.tap(sel(`.mu-song button[aria-label="Play"]`), "Play on iPad");
    await ipad.waitFor(`document.querySelector(".mu-mini")`, "mini player visible on portrait iPad");
    await ipad.settle();
    await shot(ipad, "04-ipad-mini-bar");
    const overflow1 = await ipad.eval<boolean>(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
    assert.equal(overflow1, false, "no horizontal overflow on portrait iPad with mini bar");

    await ipad.tap(sel(`.mu-mini-open`), "expand mini bar");
    // (the card is one card, kept hidden while the sheet is closed: the sheet open is its backdrop shown, a dialog)
    await ipad.waitFor(`document.querySelector(".mu-sheet-backdrop[role=dialog]:not([hidden]) .mu-sheet .mu-player-card")`, "full Now Playing sheet opened on iPad");
    await ipad.settle();
    await shot(ipad, "05-ipad-sheet-player");
    assert.deepEqual(ipad.errors, [], "zero page errors on iPad");
  } finally { await ipad.close(); }

  const phone = await openMusic(390, 844, true);
  try {
    // Trim in a song's own menu opens the full Now Playing sheet straight in Trim mode
    await phone.tap(sel(`.mu-song .row-acts button`), "the first song's menu on iPhone");
    await phone.waitFor(`[...document.querySelectorAll(".ctx-menu .ctx-item")].some((b) => b.innerText.trim() === "Trim")`, "the song's menu");
    await phone.tap(`[...document.querySelectorAll(".ctx-menu .ctx-item")].find((b) => b.innerText.trim() === "Trim")`, "Trim");
    await phone.waitFor(`document.querySelector(".mu-sheet-backdrop[role=dialog]:not([hidden]) .mu-sheet .mu-trim-panel")`, "full Now Playing sheet opens directly in Trim mode on phone", 15_000);
    await phone.settle();
    await shot(phone, "06-phone-trim-sheet");
    const boxCheck = await phone.eval<{ fits: boolean }>(`(() => {
      const r = document.querySelector(".mu-sheet .mu-player-card").getBoundingClientRect();
      return { fits: r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 };
    })()`);
    assert.equal(boxCheck.fits, true, "Now Playing sheet fits inside iPhone viewport");
    assert.deepEqual(phone.errors, [], "zero page errors on iPhone");
  } finally { await phone.close(); }
});
