// Phone page for Music (server/app-line/pages/music.ts): lists folders + downloads,
// streams MP3 audio via pageFile, serves embedded/sidecar cover art via pageMedia,
// and executes Edit / Trim / Restore actions through the standard os.page protocol.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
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

// Create a real 12-second MP3 with ffmpeg + a tiny sidecar cover.png inside the music folder.
const mp3Path = join(musicDir, "Midnight Drive.mp3");
execFileSync("ffmpeg", [
  "-v", "error", "-y",
  "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
  "-c:a", "libmp3lame", "-b:a", "128k",
  "-metadata", "title=Midnight Drive",
  "-metadata", "artist=Nadia Cole",
  "-metadata", "album=Late Hours",
  mp3Path,
]);
// Minimal valid 1x1 PNG
const TINY_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f80f00000101000518d84e0000000049454e44ae426082",
  "hex",
);
writeFileSync(join(musicDir, "cover.png"), TINY_PNG);

const music = await import("../server/music.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
const { makePages } = await import("../server/app-line/pages/kit.ts");
const musicPage = (await import("../server/app-line/pages/music.ts")).default;

const added = await music.addFolder({ ws: 0, path: "", name: "[1] MP3 Files" }, "owner");
const listId = added.list.id;
const fullList = music.get(listId);
assert.equal(fullList.tracks.length, 1);
const trackId = fullList.tracks[0].id;

const files = makeFiles(() => { throw new Error("unexpected"); }, () => true);
const pages = makePages([musicPage], files);
const dev = "dev-kira";
const sig = new AbortController().signal;

async function readPage(path = "", q = "", act?: { id: string; text?: string }) {
  const res = await pages.open({ area: "music", ...(path ? { path } : {}), ...(q ? { q } : {}), ...(act ? { act } : {}) }, dev, sig);
  assert.ok("transfer" in res, "page should return a transfer");
  const chunks: Buffer[] = [];
  for (let seq = 0; ; seq++) {
    const part = await files.chunk(dev, res.transfer, seq);
    chunks.push(part.bytes);
    if (part.last) break;
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

test("music phone page lists folders, tracks, streams MP3 + cover, and supports edit/trim/restore", async () => {
  // 1. Area list reports music with page: true and song count fact.
  const areas = await pages.areas();
  const area = areas.areas.find((a) => a.id === "music");
  assert.ok(area, "music area should be listed");
  assert.equal(area.page, true);
  assert.equal(area.fact, "1 song");

  // 2. Root lists folders and supports search.
  const rootDoc = await readPage("");
  assert.equal(rootDoc.title, "Music");
  const folderRow = rootDoc.blocks.find((b: any) => b.kind === "row" && b.title === "[1] MP3 Files");
  assert.ok(folderRow, "folder list should appear");
  assert.equal(folderRow.open.path, `list/${listId}`);

  const searchDoc = await readPage("", "Midnight");
  assert.ok(searchDoc.blocks.some((b: any) => b.kind === "row" && b.title === "Midnight Drive"));

  // 3. Track detail streams audio + cover and exposes audio metadata.
  const trackPath = `track/${listId}/${trackId}`;
  const trackDoc = await readPage(trackPath);
  const fileBlock = trackDoc.blocks.find((b: any) => b.kind === "file");
  const picBlock = trackDoc.blocks.find((b: any) => b.kind === "pictures");
  assert.ok(fileBlock?.file?.ref, "audio FileRef should be present");
  assert.ok(picBlock?.items?.[0]?.file?.ref, "cover FileRef should be present");

  const openedAudio = await files.open(fileBlock.file.ref, dev, sig);
  assert.equal(openedAudio.view.as, "media");
  assert.equal(openedAudio.view.mime, "audio/mpeg");
  const firstChunk = await files.chunk(dev, openedAudio.view.transfer, 0);
  assert.ok(firstChunk.bytes.length > 0, "MP3 stream should yield bytes");

  const openedCover = await files.open(picBlock.items[0].file.ref, dev, sig);
  assert.equal(openedCover.view.as, "media");
  assert.equal(openedCover.view.mime, "image/png");

  // 4. Edit tags via action (must change revision token so stale trims are rejected).
  const initialTrimBtn = trackDoc.blocks.find((b: any) => b.kind === "buttons")?.actions?.find((a: any) => a.id.startsWith("trim~"));
  assert.ok(initialTrimBtn?.id, "trim button should carry revision token");
  const editedDoc = await readPage(trackPath, "", {
    id: "edit",
    text: JSON.stringify({ title: "Midnight Drive (VIP)", artist: "Nadia Cole", year: "2026" }),
  });
  assert.equal(editedDoc.say, "Song details saved.");
  assert.equal(editedDoc.title, "Midnight Drive (VIP)");

  // Stale trim ID from before the edit must be rejected.
  await assert.rejects(
    () => readPage(trackPath, "", { id: initialTrimBtn.id, text: JSON.stringify({ start: 2, end: 8 }) }),
    /out of date|changed/i,
  );

  const currentTrimBtn = editedDoc.blocks.find((b: any) => b.kind === "buttons")?.actions?.find((a: any) => a.id.startsWith("trim~"));
  assert.ok(currentTrimBtn?.id && currentTrimBtn.id !== initialTrimBtn.id, "trim revision must advance after edit");

  // Malformed trim inputs (leading minus, 3-part range, boolean JSON) must be rejected.
  for (const bad of ["-5", "1-2-3", JSON.stringify({ start: true, end: 8 }), JSON.stringify({ start: 2, end: null })]) {
    await assert.rejects(() => readPage(trackPath, "", { id: currentTrimBtn.id, text: bad }));
  }

  // 5. Trim start+end via revision-bound action (keeps 6s >= 5s minimum).
  const trimmedDoc = await readPage(trackPath, "", {
    id: currentTrimBtn.id,
    text: JSON.stringify({ start: 2, end: 8 }),
  });
  assert.match(trimmedDoc.say, /Trim saved/);
  const detailFields = trimmedDoc.blocks.find((b: any) => b.kind === "fields")?.items ?? [];
  assert.ok(detailFields.some((f: any) => f.label === "Original" && f.value === "available"));

  // 6. Restore original via revision-bound action.
  const restoreBtn = trimmedDoc.blocks.find((b: any) => b.kind === "buttons")?.actions?.find((a: any) => a.id.startsWith("restore~"));
  assert.ok(restoreBtn?.id, "restore button should carry revision token");
  const restoredDoc = await readPage(trackPath, "", { id: restoreBtn.id });
  assert.equal(restoredDoc.say, "Original MP3 restored.");
});
