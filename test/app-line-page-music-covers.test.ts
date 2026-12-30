// Music on the phone, Build 33: each song row offers a SMALL cover (160 px JPEG, made here from the song's own picture)
// to a phone that says it draws it (`can: ["songcover"]`), so a song list never pulls full-size art. Nothing is read or
// made until the phone opens one; a song with no cover answers "not there" and the phone keeps its plain tile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
const dir = box.dir;
const musicDir = join(dir, "mp3-folder");
mkdirSync(musicDir, { recursive: true });
configure(box, (cfg) => {
  cfg.instance = { product: "Sample OS", owner: "Kira" };
  cfg.features = { appLine: true, music: true, files: true };
  cfg.workspaces = [{ name: "MusicRoot", path: musicDir }];
  cfg.jot = { timezone: "America/Los_Angeles" };
});
useSandbox(box);
after(() => rmSync(dir, { recursive: true, force: true }));

// One song with a big embedded cover (1200 px, about the size real album art comes in), one with none.
const art = join(dir, "art.jpg");
writeFileSync(art, await sharp({ create: { width: 1200, height: 1200, channels: 3, background: { r: 200, g: 60, b: 40 } } }).jpeg({ quality: 95 }).toBuffer());
const tone = ["-f", "lavfi", "-i", "sine=frequency=440:duration=6"];
execFileSync("ffmpeg", ["-v", "error", "-y", ...tone, "-i", art, "-map", "0:a", "-map", "1:v", "-c:a", "libmp3lame", "-b:a", "64k", "-c:v", "copy",
  "-id3v2_version", "3", "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)", "-metadata", "title=With Cover", "-metadata", "artist=Nadia Cole", join(musicDir, "a.mp3")]);
execFileSync("ffmpeg", ["-v", "error", "-y", ...tone, "-c:a", "libmp3lame", "-b:a", "64k", "-metadata", "title=No Cover", "-metadata", "artist=Rory Lane", join(musicDir, "b.mp3")]);

const music = await import("../server/music.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
const { makePages } = await import("../server/app-line/pages/kit.ts");
const musicPage = (await import("../server/app-line/pages/music.ts")).default;

const added = await music.addFolder({ ws: 0, path: "", name: "[1] MP3 Files" }, "owner");
const listId = added.list.id;
const files = makeFiles(() => { throw new Error("unexpected"); }, () => true);
const pages = makePages([musicPage], files);
const dev = "dev-kira";
const sig = new AbortController().signal;
const NEW = ["scan", "details", "slide", "songcover"];
const OLD = ["scan", "details", "slide"];

async function bytesOf(transfer: string) {
  const chunks: Buffer[] = [];
  for (let seq = 0; ; seq++) { const part = await files.chunk(dev, transfer, seq); chunks.push(part.bytes); if (part.last) break; }
  return Buffer.concat(chunks);
}
async function readPage(path: string, can: string[], q = "") {
  const res = await pages.open({ area: "music", path, can, ...(q ? { q } : {}) }, dev, sig);
  return JSON.parse((await bytesOf(res.transfer)).toString("utf8"));
}
const rowOf = (doc: any, title: string) => doc.blocks.find((b: any) => b.kind === "row" && b.title === title);

test("a phone that draws song covers gets a small cover on every song row: 160 px, a few KB, never the full picture", async () => {
  const doc = await readPage(`list/${listId}`, NEW);
  const row = rowOf(doc, "With Cover");
  assert.ok(row.cover?.file?.ref, "the row offers its cover");
  assert.equal(typeof row.cover.v, "string");
  assert.ok(row.cover.v.length > 0);
  const opened = await files.open(row.cover.file.ref, dev, sig);
  assert.equal(opened.view.as, "media");
  assert.equal(opened.view.mime, "image/jpeg");
  const bytes = await bytesOf(opened.view.transfer);
  const meta = await sharp(bytes).metadata();
  assert.equal(meta.width, music.THUMB_EDGE);
  assert.equal(meta.height, music.THUMB_EDGE);
  assert.ok(bytes.length < 20_000, `small enough for a list (${bytes.length} bytes)`);
  // the search across every list offers it too
  const found = await readPage("", NEW, "With Cover");
  assert.ok(rowOf(found, "With Cover").cover?.file?.ref);
});

test("a song with no cover answers 'not there', so the phone keeps its plain tile", async () => {
  const row = rowOf(await readPage(`list/${listId}`, NEW), "No Cover");
  assert.ok(row.cover?.file?.ref, "offered, and found to have none only when opened (nothing is read for a row)");
  await assert.rejects(() => files.open(row.cover.file.ref, dev, sig), /no longer available|not/i);
});

test("an older phone's list is exactly as before: no covers", async () => {
  const doc = await readPage(`list/${listId}`, OLD);
  for (const b of doc.blocks) if (b.kind === "row") assert.equal("cover" in b, false);
});

test("the version changes when the song does, so a phone draws the new cover rather than its kept one", async () => {
  const t = music.get(listId).tracks.find((x) => x.title === "With Cover")!;
  const before = rowOf(await readPage(`list/${listId}`, NEW), "With Cover").cover.v;
  await music.updateTrack(listId, t.id, { year: "2026" });
  const after = rowOf(await readPage(`list/${listId}`, NEW), "With Cover").cover.v;
  assert.notEqual(after, before);
});

test("a cover replaced in place on the NAS is made again: the version follows the real cover's file, not the song's record", async () => {
  const side = join(musicDir, "side-folder");
  mkdirSync(side, { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", ...tone, "-c:a", "libmp3lame", "-b:a", "64k", "-metadata", "title=Beside Cover", "-metadata", "artist=Sora Kim", join(side, "c.mp3")]);
  const red = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 220, g: 30, b: 30 } } }).jpeg().toBuffer();
  const blue = await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 30, g: 30, b: 220 } } }).jpeg().toBuffer();
  writeFileSync(join(side, "cover.jpg"), red);
  const sideList = (await music.addFolder({ ws: 0, path: "side-folder", name: "Beside" }, "owner")).list.id;
  const t = music.get(sideList).tracks[0];
  const v1 = rowOf(await readPage(`list/${sideList}`, NEW), "Beside Cover").cover.v;
  const thumb1 = await music.coverThumb(sideList, t.id);
  // the cover beside the song replaced, same name (a later time, so the change shows on any disk)
  writeFileSync(join(side, "cover.jpg"), blue);
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(side, "cover.jpg"), later, later);
  await new Promise((r) => setTimeout(r, 5_100)); // the folder's covers are looked at again after a few seconds
  const v2 = rowOf(await readPage(`list/${sideList}`, NEW), "Beside Cover").cover.v;
  assert.notEqual(v2, v1, "the phone is told the cover changed");
  const thumb2 = await music.coverThumb(sideList, t.id);
  assert.ok(thumb1 && thumb2);
  const [p1, p2] = await Promise.all([thumb1, thumb2].map((b) => sharp(b).resize(1, 1).raw().toBuffer()));
  assert.ok(p1[0] > p1[2] && p2[2] > p2[0], "the small cover is made from the new picture");
  // marking a song right changes only its record: the cover stays as it was kept
  const before = rowOf(await readPage(`list/${sideList}`, NEW), "Beside Cover").cover.v;
  t.updatedAt = new Date(Date.now() + 120_000).toISOString();
  assert.equal(rowOf(await readPage(`list/${sideList}`, NEW), "Beside Cover").cover.v, before);
});

test("several phones or rows asking for the same small cover at once share one job, and only a few are made at a time", async () => {
  const t = music.get(listId).tracks.find((x) => x.title === "With Cover")!;
  // a fresh one to make: the MP3 rewritten in place (new time), so the kept one is not used
  const later = new Date(Date.now() + 180_000);
  utimesSync(join(musicDir, "a.mp3"), later, later);
  const asks = Array.from({ length: 6 }, () => music.coverThumb(listId, t.id));
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(music.thumbsBusy().making <= 1, "one job for the one cover");
  const got = await Promise.all(asks);
  assert.ok(got.every((b) => b && b.equals(got[0]!)), "every ask gets the same small cover");
  assert.ok(music.THUMBS_AT_ONCE <= 2);
  assert.deepEqual(music.thumbsBusy(), { running: 0, waiting: 0, making: 0 });
});
