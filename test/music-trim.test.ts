// Trim and Restore as the owner uses them: a real server, real MP3s in a made-up Library, and the sound listened to after.
// (The cutting itself, and what it won't cut: test/mp3-cut.test.ts.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { pictureOf } from "../server/id3.ts";
import { sumOf, tagsAround } from "../server/mp3-cut.ts";
import { AGENT_KEY, client, configure, sandbox, start, stop, TOKEN } from "./helpers.ts";
import { toneAt } from "./helpers-sound.ts";

const NO_FFMPEG = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status !== 0 && "no ffmpeg here";
const ffmpeg = (args: string[]) => { const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args]); assert.equal(r.status, 0, `ffmpeg: ${r.stderr}`); };
const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };

test("a long intro comes off: the song starts where the owner said, looks the same everywhere else, and is never cut twice, not even when the server stops halfway", { skip: NO_FFMPEG }, async () => {
  const box = await sandbox();
  configure(box, (c) => { c.features = { music: true }; });
  const inLibrary = (rel: string) => join(box.library, rel), folder = "Music/Juno Vale/First Light";
  const SONG = `${folder}/04. Long Way In.mp3`, NEXT = `${folder}/05. Short Way Out.mp3`;
  mkdirSync(inLibrary(folder), { recursive: true });
  // three seconds of talking (a low tone), then eight of the song (a high one), with a picture and both kinds of tag
  const picture = join(box.dir, "front.jpg");
  await sharp({ create: { width: 24, height: 24, channels: 3, background: "#2f7d5b" } }).jpeg().toFile(picture);
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=260:duration=3", "-f", "lavfi", "-i", "sine=frequency=1040:duration=8", "-i", picture,
    "-filter_complex", "[0][1]concat=n=2:v=0:a=1[song]", "-map", "[song]", "-map", "2", "-c:v", "copy", "-disposition:v", "attached_pic",
    "-c:a", "libmp3lame", "-b:a", "256k", "-id3v2_version", "3", "-write_id3v1", "1", "-metadata", "title=Long Way In", "-metadata", "comment=from the radio", inLibrary(SONG)]);
  const whole = readFileSync(inLibrary(SONG));
  writeFileSync(inLibrary(NEXT), whole);
  const day = "2026-12-20T09:00:00.000Z", heard = { state: "look", reason: "three seconds longer than the song", by: "shazam", at: day };
  const saved = (id: string, title: string, file: string, more: object) => ({ id, title, artist: "Juno Vale", album: "First Light", state: "done", file, updatedAt: day, ...more });
  const store = join(box.dir, "data", "music.json"); mkdirSync(dirname(store), { recursive: true });
  writeFileSync(store, JSON.stringify([{ id: "radiolist1", name: "From the Radio", folder: "Music", createdAt: day, updatedAt: day, tracks: [
    saved("longwayin1", "Long Way In", SONG, { track: 4, duration: 11, url: "https://www.youtube.com/watch?v=aaaaaaaaaaa", check: heard }),
    saved("shortway01", "Short Way Out", NEXT, { track: 5, check: { ...heard, state: "verified", by: "owner" } }),
  ] }]));
  const LIST = "/os/api/music/lists/radiolist1", TRIM = `${LIST}/tracks/longwayin1/trim`, ask = { file: SONG, version: day, start: "0:03" };
  const leftovers = () => readdirSync(inLibrary(folder)).filter((n) => n.startsWith("."));
  let srv = await start(box);
  try {
    const api = client(box);
    // who and what is turned away, with the song as it was
    const agent = await fetch(box.base + TRIM, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${AGENT_KEY}` }, body: JSON.stringify(ask) });
    assert.equal(agent.status, 403, "an agent never cuts a song");
    for (const start of ["the chorus", "-3", 0, "", 7]) assert.equal((await api.post(TRIM, { ...ask, start })).status, 400, `start: ${start}`);
    for (const old of [{ version: "2026-12-19T09:00:00.000Z" }, { file: NEXT }]) assert.equal((await api.post(TRIM, { ...ask, ...old })).status, 409, "the song isn't how the owner last saw it");
    assert.ok(readFileSync(inLibrary(SONG)).equals(whole));
    assert.ok(!existsSync(inLibrary("Replaced songs")), "and no copy of it was made");

    const t = ok(await api.post(TRIM, ask));
    assert.deepEqual([t.file, t.url, t.trim.start, t.trim.end ?? null, t.duration], [SONG, "https://www.youtube.com/watch?v=aaaaaaaaaaa", 3, null, 8]);
    assert.deepEqual([t.check, t.trim.check], [null, "look"], "what Shazam said was about the longer one; it's kept with the trim");
    assert.ok(Math.abs(toneAt(inLibrary(SONG), 0) - 1040) < 15, "it opens on the song");
    const cut = readFileSync(inLibrary(SONG)), tagsNow = tagsAround(cut), tagsThen = tagsAround(whole);
    assert.ok(tagsNow.front.equals(tagsThen.front) && tagsNow.back.equals(tagsThen.back) && tagsThen.back.length === 128, "name, picture and comment, byte for byte");
    assert.ok(pictureOf(cut), "the picture is still in it");
    assert.ok(t.trim.original.startsWith("Replaced songs/Trim originals/") && readFileSync(inLibrary(t.trim.original)).equals(whole), "the whole song is kept");
    assert.ok(readFileSync(inLibrary(NEXT)).equals(whole), "the song after it isn't touched");
    assert.equal(ok(await api.get(LIST)).tracks[1].check.by, "owner");
    assert.deepEqual(leftovers(), []);

    // the server stops after the new MP3 is in and before the list says so; the next start finishes the job
    await stop(srv);
    const lists = JSON.parse(readFileSync(store, "utf8")), row = lists[0].tracks[0], { start: from, original, before, length } = row.trim;
    delete row.trim;
    Object.assign(row, { check: heard, trimming: { job: "halfway", staging: join(inLibrary(folder), ".music-trim-longwayin1-halfway"), sha: sumOf(whole), made: sumOf(cut), start: from, original, before, length } });
    writeFileSync(store, JSON.stringify(lists));
    srv = await start(box);
    const back = ok(await api.get(LIST)).tracks[0];
    assert.deepEqual([back.trim?.start, back.trimming, back.check], [3, null, null]);
    assert.equal((await api.post(TRIM, { ...ask, version: back.updatedAt })).status, 409, "a trimmed song isn't trimmed again");
    assert.ok(readFileSync(inLibrary(SONG)).equals(cut));
  } finally { await stop(srv); }
});

test("Start + end trim, restore original, folder-list trim, and cover art endpoint", { skip: NO_FFMPEG }, async () => {
  const box = await sandbox();
  const folderRoot = join(box.dir, "kira-music-folder");
  mkdirSync(join(folderRoot, "Fav Artist", "Fav Album"), { recursive: true });
  configure(box, (cfg) => {
    cfg.features = { music: true };
    cfg.workspaces = [{ name: "Kira Folder", path: folderRoot }];
  });

  const pic = join(box.dir, "cover.jpg");
  await sharp({ create: { width: 32, height: 32, channels: 3, background: "#e0a030" } }).jpeg().toFile(pic);
  const pic2 = join(box.dir, "folder-cover.jpg");
  await sharp({ create: { width: 32, height: 32, channels: 3, background: "#4080e0" } }).jpeg().toFile(pic2);

  // Download-list track: 2s @ 350 Hz + 6s @ 850 Hz + 2s @ 1400 Hz = 10s total, with embedded cover art
  const dlFile = "Music/Aria/Solstice/01. Three Tones.mp3", dlAbs = join(box.library, dlFile);
  mkdirSync(dirname(dlAbs), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=350:duration=2", "-f", "lavfi", "-i", "sine=frequency=850:duration=6", "-f", "lavfi", "-i", "sine=frequency=1400:duration=2", "-i", pic,
    "-filter_complex", "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]", "-map", "[a]", "-map", "3:v:0", "-disposition:v:0", "attached_pic",
    "-c:a", "libmp3lame", "-b:a", "256k", "-c:v", "copy", "-id3v2_version", "3", "-write_id3v1", "1",
    "-metadata", "title=Three Tones", "-metadata", "artist=Aria", "-metadata", "album=Solstice", dlAbs]);
  const dlOrig = readFileSync(dlAbs);

  // Folder-list track: untagged audio with a folder cover.jpg beside it
  const flAbs = join(folderRoot, "Fav Artist", "Fav Album", "01. Keepers.mp3");
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=400:duration=7", "-f", "lavfi", "-i", "sine=frequency=1200:duration=2",
    "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1[a]", "-map", "[a]",
    "-c:a", "libmp3lame", "-b:a", "256k", "-id3v2_version", "3", "-metadata", "title=Keepers", "-metadata", "artist=Fav Artist", flAbs]);
  const flOrig = readFileSync(flAbs);
  writeFileSync(join(folderRoot, "Fav Artist", "Fav Album", "cover.jpg"), readFileSync(pic2));

  // Track with no cover at all
  const noCoverFile = "Music/Bare/01. Plain.mp3", noCoverAbs = join(box.library, noCoverFile);
  mkdirSync(dirname(noCoverAbs), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:duration=6", "-c:a", "libmp3lame", "-b:a", "192k", noCoverAbs]);

  const at = "2026-12-06T12:00:00.000Z";
  const data = join(box.dir, "data"); mkdirSync(data, { recursive: true });
  writeFileSync(join(data, "music.json"), JSON.stringify([{
    id: "dl01", name: "Downloads", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at,
    tracks: [
      { id: "tr1", title: "Three Tones", artist: "Aria", album: "Solstice", albumArtist: "Aria", track: 1, disc: null, year: "2026", genre: "", state: "done", file: dlFile, duration: 10, check: null, tried: [], replacing: null, isrc: null, spotifyId: null, url: null, query: null, found: null, videoId: null, videoTitle: null, stage: null, progress: null, error: null, addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at },
      { id: "tr2", title: "Plain", artist: "Bare", album: "", albumArtist: "", track: 1, disc: null, year: "", genre: "", state: "done", file: noCoverFile, duration: 6, check: null, tried: [], replacing: null, isrc: null, spotifyId: null, url: null, query: null, found: null, videoId: null, videoTitle: null, stage: null, progress: null, error: null, addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at },
    ],
  }]));

  const srv = await start(box);
  const api = client(box);
  try {
    // 1. Cover art: embedded APIC returns JPEG with nosniff; no-cover track returns 404
    const covRes = await fetch(`${box.base}/os/api/music/lists/dl01/tracks/tr1/cover`, { headers: { cookie: `bwos=${TOKEN}` } });
    assert.equal(covRes.status, 200);
    assert.equal(covRes.headers.get("content-type"), "image/jpeg");
    assert.equal(covRes.headers.get("x-content-type-options"), "nosniff");
    const covBytes = Buffer.from(await covRes.arrayBuffer());
    assert.equal(covBytes[0], 0xff); assert.equal(covBytes[1], 0xd8);
    const noCovRes = await fetch(`${box.base}/os/api/music/lists/dl01/tracks/tr2/cover`, { headers: { cookie: `bwos=${TOKEN}` } });
    assert.equal(noCovRes.status, 404);

    // 1b. Song info endpoint: owner-only, returns real audio specs + ID3 version + embedded cover flag
    const agentInfo = await fetch(`${box.base}/os/api/music/lists/dl01/tracks/tr1/info`, { headers: { authorization: `Bearer ${AGENT_KEY}` } });
    assert.equal(agentInfo.status, 403);
    const info = ok(await api.get("/os/api/music/lists/dl01/tracks/tr1/info"));
    assert.equal(info.codec, "MP3");
    assert.equal(info.id3Version, "ID3v2.3");
    assert.equal(info.hasEmbeddedCover, true);
    assert.ok(info.size > 1000 && info.bitrate > 100 && info.sampleRate >= 44100);
    assert.equal(info.path, dlFile);

    // 2. Start + End trim on download track: keep [2.0, 8.0] = 6s of 850 Hz
    const trimRoute = "/os/api/music/lists/dl01/tracks/tr1/trim";
    const restoreRoute = "/os/api/music/lists/dl01/tracks/tr1/trim/restore";
    assert.equal((await api.post(trimRoute, { start: 2, end: 6, file: dlFile, version: at })).status, 400, "less than 5s kept refused");
    assert.equal((await api.post(trimRoute, { start: 0, end: 10, file: dlFile, version: at })).status, 400, "no-op trim refused");
    const trimmed = ok(await api.post(trimRoute, { start: 2, end: 8, file: dlFile, version: at }));
    assert.equal(trimmed.trim.start, 2);
    assert.equal(trimmed.trim.end, 8);
    assert.ok(Math.abs(trimmed.trim.length - 6) < 0.15, `expected ~6s, got ${trimmed.trim.length}`);
    assert.equal(trimmed.duration, 6);
    assert.ok(Math.abs(toneAt(dlAbs, 0.05) - 850) < 12, "starts on middle 850 Hz tone");
    assert.ok(Math.abs(toneAt(dlAbs, 5.2) - 850) < 12, "ends on middle 850 Hz tone, 1400 Hz outro cut");
    assert.deepEqual(readFileSync(join(box.library, trimmed.trim.original)), dlOrig, "untrimmed original preserved byte for byte");

    // 3. Agent cannot restore; owner restores original byte for byte and backup stays in Trim originals
    const agentRestore = await fetch(box.base + restoreRoute, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ file: dlFile, version: trimmed.updatedAt }) });
    assert.equal(agentRestore.status, 403);
    const restored = ok(await api.post(restoreRoute, { file: dlFile, version: trimmed.updatedAt }));
    assert.equal(restored.trim, null);
    assert.equal(restored.duration, 10);
    assert.deepEqual(readFileSync(dlAbs), dlOrig, "restored MP3 is byte-identical to original");
    assert.equal(existsSync(join(box.library, trimmed.trim.original)), true, "backup in Trim originals is kept");

    // Can re-trim after restoring (end-only trim: cut last 2 seconds)
    const endOnly = ok(await api.post(trimRoute, { start: 0, end: 8, file: dlFile, version: restored.updatedAt }));
    assert.equal(endOnly.trim.start, 0);
    assert.equal(endOnly.trim.end, 8);
    assert.ok(Math.abs(endOnly.trim.length - 8) < 0.15);
    assert.ok(Math.abs(toneAt(dlAbs, 0.05) - 350) < 12, "end-only trim keeps original intro");

    // 4. Folder list: cover fallback from cover.jpg + end-only trim works on folder list songs too
    const added = ok(await api.post("/os/api/music/folders", { ws: 0, path: "" }));
    const flId = added.list.id;
    const flTrack = added.list.tracks[0];
    assert.ok(flTrack, "folder list scanned Keepers.mp3");
    const flCov = await fetch(`${box.base}/os/api/music/lists/${flId}/tracks/${flTrack.id}/cover`, { headers: { cookie: `bwos=${TOKEN}` } });
    assert.equal(flCov.status, 200);
    assert.equal(flCov.headers.get("content-type"), "image/jpeg");

    const flTrimmed = ok(await api.post(`/os/api/music/lists/${flId}/tracks/${flTrack.id}/trim`, { start: 0, end: 7, file: flTrack.file, version: flTrack.updatedAt }));
    assert.equal(flTrimmed.trim.start, 0);
    assert.equal(flTrimmed.trim.end, 7);
    assert.ok(Math.abs(flTrimmed.trim.length - 7) < 0.15);
    assert.match(flTrimmed.trim.original, /^Replaced songs\/Trim originals\//);
    assert.deepEqual(readFileSync(join(box.library, flTrimmed.trim.original)), flOrig, "folder track original backed up to Library Trim originals");
    assert.equal(readdirSync(dirname(flAbs)).some((n) => n.startsWith(".music-trim-")), false);
  } finally { await stop(srv); }
});

test("Hardening: 8.7-3.7 exact 5s cut, restore rejects post-trim edits, restore crash recovery, grouped APIC, and symlink sidecar refusal", { skip: NO_FFMPEG }, async () => {
  // 1. Grouped ID3v2.3 APIC frame (1-byte group id before encoding byte)
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const apicPayload = Buffer.concat([Buffer.from([0x01, 0x00]), Buffer.from("image/jpeg\0", "latin1"), Buffer.from([3, 0]), fakeJpeg]);
  const frameHdr = Buffer.alloc(10);
  frameHdr.write("APIC", 0, "latin1");
  frameHdr.writeUInt32BE(apicPayload.length, 4);
  frameHdr[9] = 0x20; // v2.3 grouping identity flag
  const tagSize = frameHdr.length + apicPayload.length;
  const tagHdr = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, (tagSize >> 21) & 0x7f, (tagSize >> 14) & 0x7f, (tagSize >> 7) & 0x7f, tagSize & 0x7f]);
  const extracted = pictureOf(Buffer.concat([tagHdr, frameHdr, apicPayload]));
  assert.ok(extracted, "grouped APIC frame extracted");
  assert.equal(extracted.mime, "image/jpeg");
  assert.deepEqual(extracted.data, fakeJpeg);

  const box = await sandbox();
  configure(box, (cfg) => { cfg.features = { music: true }; });
  const file = "Music/Edge/Exact/01. FiveSec.mp3", abs = join(box.library, file);
  mkdirSync(dirname(abs), { recursive: true });
  ffmpeg(["-f", "lavfi", "-i", "sine=frequency=500:duration=10", "-c:a", "libmp3lame", "-b:a", "256k", "-id3v2_version", "3", "-metadata", "title=FiveSec", abs]);
  const origBytes = readFileSync(abs);

  // Symlink cover.jpg pointing outside Library must be ignored by coverFor
  const outsidePic = join(box.dir, "secret.jpg");
  await sharp({ create: { width: 16, height: 16, channels: 3, background: "#ff0000" } }).jpeg().toFile(outsidePic);
  symlinkSync(outsidePic, join(dirname(abs), "cover.jpg"));

  const at = "2026-12-06T14:00:00.000Z";
  const data = join(box.dir, "data"); mkdirSync(data, { recursive: true });
  const statePath = join(data, "music.json");
  writeFileSync(statePath, JSON.stringify([{
    id: "edge01", name: "Edge", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at,
    tracks: [{ id: "e1", title: "FiveSec", artist: "Edge", album: "Exact", albumArtist: "Edge", track: 1, disc: null, year: "", genre: "", state: "done", file, duration: 10, check: null, tried: [], replacing: null, isrc: null, spotifyId: null, url: null, query: null, found: null, videoId: null, videoTitle: null, stage: null, progress: null, error: null, addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at }],
  }]));

  let srv = await start(box);
  const api = client(box);
  try {
    // Symlink sidecar cover returns 404
    const symCov = await fetch(`${box.base}/os/api/music/lists/edge01/tracks/e1/cover`, { headers: { cookie: `bwos=${TOKEN}` } });
    assert.equal(symCov.status, 404, "symlink cover.jpg is never served");

    // Exact 5.0s float-boundary trim: 8.7 - 3.7 (4.999999999999999 in IEEE 754)
    const trimmed = ok(await api.post("/os/api/music/lists/edge01/tracks/e1/trim", { start: 3.7, end: 8.7, file, version: at }));
    assert.equal(trimmed.trim.start, 3.7);
    assert.equal(trimmed.trim.end, 8.7);
    assert.ok(trimmed.trim.sha && trimmed.trim.made, "trim persists both original and trimmed checksums");
    const trimmedBytes = readFileSync(abs);

    // Editing a tag after trimming changes the MP3 bytes -> restore must refuse (409) instead of clobbering the edit
    const retagged = ok(await api.patch("/os/api/music/lists/edge01/tracks/e1", { year: "2026" }));
    const retaggedBytes = readFileSync(abs);
    assert.notDeepEqual(retaggedBytes, trimmedBytes, "retagging changed the MP3 on disk");
    const refused = await api.post("/os/api/music/lists/edge01/tracks/e1/trim/restore", { file, version: retagged.updatedAt });
    assert.equal(refused.status, 409, "restore refuses to clobber post-trim tag edits");
    assert.deepEqual(readFileSync(abs), retaggedBytes, "retagged MP3 left intact");

    // Simulate crash right after restore rename (file on disk is origBytes, row still has trim + restoring journal)
    await stop(srv);
    writeFileSync(abs, origBytes);
    const raw = JSON.parse(readFileSync(statePath, "utf8"));
    raw[0].tracks[0].restoring = { job: "rec1", staging: join(dirname(abs), ".music-restore-e1-rec1"), sha: sumOf(origBytes), fromSha: sumOf(retaggedBytes), before: 10 };
    writeFileSync(statePath, JSON.stringify(raw));
    srv = await start(box);
    const recovered = ok(await api.get("/os/api/music/lists/edge01")).tracks[0];
    assert.equal(recovered.trim, null, "startup recovery cleared trim after completed restore swap");
    assert.equal(recovered.restoring, null, "startup recovery cleared restoring journal");
    assert.equal(recovered.duration, 10, "startup recovery restored original duration");
  } finally { await stop(srv); }
});
