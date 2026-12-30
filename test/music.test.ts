// Music (server/music.ts, server/music-parse.ts) against the real server, with the fake yt-dlp (test/fixtures) and the
// real ffmpeg: a CSV becomes a list, Download all saves each song as a tagged MP3 with its cover in <Artist>/<Album>/,
// a song with no link is found by search, changing tags retags and moves the file, and agents add and tag but never
// take anything off.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { linkOf, rowsFromCsv, splitTitle } from "../server/music-parse.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const SPEC: Record<string, any> = {
  musicSong01: { title: "Test Artist - Song One (Official Video)", channel: "Test Artist", duration: 3 },
  musicSrch03: { title: "Lost Song", channel: "Some Artist - Topic", duration: 3, music: { track: "Lost Song", artist: "Some Artist", album: "Found Things", release_year: 2019 } },
  musicLong04: { title: "A Whole Concert", duration: 7200 },
  musicAgnt05: { title: "Agent Pick", channel: "Alix Picks", duration: 3 },
  _search: { "Some Artist - Lost Song": "musicSrch03" },
};

before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.features = { music: true }; c.music = { gapSeconds: 0 }; });
  writeFileSync(join(box.dir, "spec.json"), JSON.stringify(SPEC));
  if (hasFfmpeg) spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(box.dir, "tiny.mp4")]);
  srv = await start(box, { BWOS_YTDLP: join(FIX, "fake-ytdlp.mjs"), FAKE_YTDLP_LOG: join(box.dir, "ytdlp.log"), FAKE_YTDLP_SPEC: join(box.dir, "spec.json"), FAKE_YTDLP_MP4: join(box.dir, "tiny.mp4") });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300)); return r.data; };
const agent = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
};
const until = async (fn: () => Promise<any>, good: (v: any) => boolean, ms = 30_000) => {
  const t = Date.now();
  for (;;) { const v = await fn(); if (good(v)) return v; if (Date.now() - t > ms) throw new Error("timed out: " + JSON.stringify(v).slice(0, 800)); await new Promise((r) => setTimeout(r, 100)); }
};
const tags = (abs: string) => {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format_tags:stream=codec_name,codec_type:stream_disposition=attached_pic", "-of", "json", abs], { encoding: "utf8" });
  return JSON.parse(r.stdout);
};

// Music's note under the buttons ended "(the Shazam check is off on this machine (music.check.python))".
// What the page is told is what it shows (the note, and the Check button's hint), so it's plain words: no settings name,
// no file path, no raw error. The detail goes to the server's log.
test("why the Shazam check isn't there is said in plain words: no settings name, path or raw error reaches the page", async () => {
  const sh = ok(await api.get("/os/api/music")).status.shazam;
  assert.equal(sh.ready, false);
  assert.equal(sh.error, "the Shazam check is turned off on this machine");
  assert.doesNotMatch(sh.error, /[()\/]|music\.check|install\.sh|exit \d/);
});

test("the pure half: CSV columns by many names, no header at all, links in any cell, and video titles split", () => {
  const rows = rowsFromCsv('Song Title,Artist,Album,Track #,Year,YouTube Link\nSong One,Test Artist,Test Album,3,2021,https://youtu.be/musicSong01\n"Two, with a comma",Band,,,,\n');
  assert.deepEqual(rows[0], { title: "Song One", artist: "Test Artist", album: "Test Album", track: "3", year: "2021", url: "https://youtu.be/musicSong01" });
  assert.equal(rows[1].title, "Two, with a comma");
  const bare = rowsFromCsv("https://www.youtube.com/watch?v=musicSong01,Song One,Test Artist\nHalo,Somebody\n");
  assert.deepEqual(bare.map((r) => [r.url ?? null, r.title, r.artist]), [["https://www.youtube.com/watch?v=musicSong01", "Song One", "Test Artist"], [null, "Halo", "Somebody"]]);
  assert.equal(linkOf("watch here: https://youtu.be/musicSong01 !")?.id, "musicSong01");
  assert.equal(linkOf("https://example.com/x"), null);
  assert.deepEqual(splitTitle("Test Artist - Song One (Official Video)"), { artist: "Test Artist", title: "Song One" });
  assert.deepEqual(splitTitle("Just A Title [Lyrics]"), { artist: "", title: "Just A Title" });
});

test("a CSV becomes a list; Download all saves tagged MP3s with covers in <Artist>/<Album>/, finding songs with no link", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const csv = "title,artist,album,track,year,link\nSong One,Test Artist,Test Album,3,2021,https://youtu.be/musicSong01\n" +
    "Lost Song,Some Artist,,,,\n,,,,,https://youtu.be/musicSong01\n,,,,,\nA Whole Concert,Someone,,,,https://youtu.be/musicLong04\n";
  const imp = ok(await api.post("/os/api/music/import", { csv, name: "Road trip" }));
  assert.deepEqual([imp.added, imp.doubles, imp.skipped], [3, 1, 0], "the empty row is just left out; the same link twice is one track");
  const id = imp.list.id;
  assert.equal(imp.list.folder, "Music");
  ok(await api.post(`/os/api/music/lists/${id}/start`, {}));
  const l = await until(() => api.get(`/os/api/music/lists/${id}`).then((r) => r.data), (x) => !x.running && x.tracks.every((t: any) => t.state === "done" || t.state === "failed"));
  const [one, lost, long] = l.tracks;
  assert.equal(one.state, "done", one.error);
  assert.equal(one.file, "Music/Test Artist/Test Album/03. Song One.mp3", "Kira's own layout: the number, a dot, the title");
  const abs = join(box.library, one.file);
  const t = tags(abs);
  assert.deepEqual([t.format.tags.title, t.format.tags.artist, t.format.tags.album, t.format.tags.track, t.format.tags.date], ["Song One", "Test Artist", "Test Album", "3", "2021"]);
  assert.match(t.format.tags.comment ?? "", /From https:\/\/www\.youtube\.com\/watch\?v=musicSong01/);
  const streams = t.streams.map((s: any) => [s.codec_type, s.codec_name, s.disposition?.attached_pic ?? 0]);
  assert.deepEqual(streams, [["audio", "mp3", 0], ["video", "mjpeg", 1]], "the sound as MP3 and the cover attached");
  assert.equal(readFileSync(abs).subarray(0, 3).toString(), "ID3", "ID3 tags first, as iPods read them");
  assert.ok(existsSync(join(box.library, "Music/Test Artist/Test Album/cover.jpg")), "the album's cover.jpg, for Jellyfin");
  // no link: found by search, filled in from YouTube Music's own fields, kept as a best guess
  assert.deepEqual([lost.state, lost.found, lost.videoId, lost.album, lost.year], ["done", "search", "musicSrch03", "Found Things", "2019"]);
  assert.equal(lost.file, "Music/Some Artist/Found Things/Lost Song.mp3");
  // too long for a song
  assert.equal(long.state, "failed");
  assert.match(long.error, /longer than a song/);
  assert.doesNotMatch(long.error, /music\.|maxMinutes/, "a settings name on a song's row");
  // no scratch left behind
  assert.ok(!existsSync(join(box.library, "Music", `.music-${one.id}`)));
});

test("changing tags after it's saved retags the MP3 and moves it; taking a track off the list leaves the file", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const l = (await api.get("/os/api/music")).data.lists.find((x: any) => x.name === "Road trip");
  const one = (await api.get(`/os/api/music/lists/${l.id}`)).data.tracks[0];
  const t = ok(await api.patch(`/os/api/music/lists/${l.id}/tracks/${one.id}`, { title: "Song One (Live)", album: "Live at Home", track: 7, genre: "Rock" }));
  assert.equal(t.file, "Music/Test Artist/Live at Home/07. Song One (Live).mp3");
  assert.ok(!existsSync(join(box.library, "Music/Test Artist/Test Album/03. Song One.mp3")), "moved, not copied");
  const g = tags(join(box.library, t.file));
  assert.deepEqual([g.format.tags.title, g.format.tags.album, g.format.tags.track, g.format.tags.genre], ["Song One (Live)", "Live at Home", "7", "Rock"]);
  assert.equal(g.streams.length, 2, "the cover is still in it");
  ok(await api.del(`/os/api/music/lists/${l.id}/tracks/${one.id}`));
  assert.ok(existsSync(join(box.library, t.file)), "the MP3 stays where it is");
});

test("agents import, add, tag and start a list, and never take anything off", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const imp = (await agent("POST", "/os/api/agent/music", { rows: [{ url: "https://youtu.be/musicAgnt05", title: "Agent Pick" }], name: "From Alix", folder: "Music/Alix picks" })).data;
  assert.equal(imp.added, 1);
  const tr = imp.list.tracks[0];
  assert.equal(tr.addedBy, "mira");
  const tagged = await agent("PATCH", `/os/api/agent/music/${imp.list.id}/tracks/${tr.id}`, { artist: "Alix Picks", album: "Fall Mix", track: 1 });
  assert.equal(tagged.status, 200);
  assert.equal((await agent("POST", `/os/api/agent/music/${imp.list.id}/start`, {})).status, 200);
  const l = await until(() => agent("GET", `/os/api/agent/music/${imp.list.id}`).then((r) => r.data), (x) => x.tracks[0].state === "done" || x.tracks[0].state === "failed");
  assert.equal(l.tracks[0].file, "Music/Alix picks/Alix Picks/Fall Mix/01. Agent Pick.mp3");
  // no route to take anything off, and the owner's routes stay the owner's
  assert.equal((await agent("DELETE", `/os/api/agent/music/${imp.list.id}/tracks/${tr.id}`)).status, 404);
  assert.equal((await agent("DELETE", `/os/api/music/lists/${imp.list.id}`)).status, 403);
  const names = (await agent("GET", "/os/api/agent/actions")).data.actions.map((x: any) => x.name);
  for (const n of ["music.lists", "music.get", "music.import", "music.add", "music.tag", "music.start"]) assert.ok(names.includes(n), n);
});
