// A Songs row's YouTube video (server/pages-music.ts row / others / retry, server/music.ts retryTrack / othersFor; Kira can say "not that one" from Pages): each row shows the video its song came from, the other
// videos she can pick from, and Retry downloads it again from the one she picked, pasted, or Music's next best, first in
// line, without starting the rest of a paused list. The old MP3 goes to Replaced songs, never deleted, and the row's
// Download Status and YouTube video follow. Against the real server with the fake yt-dlp; nothing reaches YouTube
// (BWOS_PREVIEWS=off: no link preview or thumbnail is fetched).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const at = "2026-11-06T00:00:00.000Z";
const track = (id: string, x: Record<string, unknown>) => ({
  id, url: null, query: null, found: "search", videoId: null, videoTitle: null, title: "", artist: "", album: "", albumArtist: "", track: null, disc: null, year: "", genre: "",
  isrc: null, spotifyId: null, state: "done", stage: null, progress: null, error: null, file: null, duration: null, check: null, tried: [], replacing: null,
  addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at, ...x,
});
const check = (state: string) => ({ state, reason: state === "look" ? "It's 72 s longer than the song (a music video's intro?)" : "x", by: "shazam", at, heard: null, expected: null, length: null, trimmed: null, exact: false });
// the videos the fake YouTube knows: "Good Band - Real Song" has its music video (what Music took), the official audio,
// a lyric upload, a live take and one Music turned down before
const SPEC: Record<string, any> = {
  musicVidAa1: { title: "Good Band - Real Song (Official Music Video)", channel: "Good Band", duration: 287 },
  topicAudio1: { title: "Real Song", channel: "Good Band - Topic", duration: 2, probeMs: 1500 }, // held a moment, so the row can be read while it's on its way
  lyricVideo1: { title: "Good Band - Real Song (Lyrics)", channel: "Lyric Vibes", duration: 2 },
  liveTakeCc1: { title: "Good Band - Real Song (Live in Paris)", channel: "Fan Uploads", duration: 2 },
  turnedDown1: { title: "Good Band - Real Song (Sped Up)", channel: "Speed Songs", duration: 2 },
  pastedLink1: { title: "Good Band - Real Song (Audio)", channel: "Good Band", duration: 2 },
  slowProbe01: { title: "Good Band - Real Song (2024 Remaster)", channel: "Good Band", duration: 2, probeMs: 4000 }, // holds the queue a few seconds
  _search: { "Good Band - Real Song": ["musicVidAa1", "topicAudio1", "lyricVideo1", "liveTakeCc1", "turnedDown1"] },
};

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, env: Record<string, string>;
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.features = { pages: true, music: true }; c.music = { gapSeconds: 0 }; });
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "spec.json"), JSON.stringify(SPEC));
  mkdirSync(join(box.library, "Music", "Good Band"), { recursive: true });
  writeFileSync(join(box.library, "Music", "Good Band", "Real Song.mp3"), Buffer.alloc(4096, 1)); // the MP3 from the music video
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([{ id: "mlist00001", name: "Liked songs", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at, tracks: [
    track("t000000001", { title: "Real Song", artist: "Good Band", query: "Good Band - Real Song", spotifyId: "4sPmO7WMQUAf45kwMOtONw", url: "https://www.youtube.com/watch?v=musicVidAa1", videoId: "musicVidAa1",
      videoTitle: "Good Band - Real Song (Official Music Video)", duration: 287, file: "Music/Good Band/Real Song.mp3", check: check("look"), tried: ["turnedDown1"] }),
    // on the same paused list: a song still waiting to download (Retry on the first must not start it)
    track("t000000002", { title: "Still Waiting", artist: "Slow Band", query: "Slow Band - Still Waiting", state: "waiting", doneAt: null }),
    // moved out of its folder by hand: left alone
    track("t000000003", { title: "Moved Away", artist: "Gone Band", url: "https://www.youtube.com/watch?v=movedAway01", videoId: "movedAway01", videoTitle: "Moved Away <3", channel: "Gone & Co", duration: 200,
      file: "Music/Gone Band/Moved Away.mp3", check: check("moved") }),
  ] }]));
  if (hasFfmpeg) spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(box.dir, "tiny.mp4")]);
  env = { BWOS_YTDLP: join(FIX, "fake-ytdlp.mjs"), FAKE_YTDLP_LOG: join(box.dir, "ytdlp.log"), FAKE_YTDLP_SPEC: join(box.dir, "spec.json"), FAKE_YTDLP_MP4: join(box.dir, "tiny.mp4"), BWOS_PREVIEWS: "off" };
  srv = await start(box, env);
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

const ok = (r: { status: number; data: any }, what = "") => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data; };
const until = async (fn: () => Promise<any>, good: (v: any) => boolean, ms = 60_000) => {
  const t = Date.now();
  for (;;) { const v = await fn(); if (good(v)) return v; if (Date.now() - t > ms) throw new Error("timed out: " + JSON.stringify(v).slice(0, 1200)); await new Promise((r) => setTimeout(r, 150)); }
};
let dbId = "";
const songs = async () => { const r = ok(await api.get(`/os/api/pages/${dbId}`)); return { db: r, rows: r.rows as any[] }; };
const prop = (db: any, name: string) => db.schema.props.find((p: any) => p.name === name);
const val = (db: any, row: any, name: string) => { const p = prop(db, name), v = row.values[p.id]; return p.options && typeof v === "string" ? p.options.find((o: any) => o.id === v)?.name : v; };
const rowOf = async (song: string) => { const { db, rows } = await songs(); return rows.find((r) => val(db, r, "Song") === song); };
const listOf = () => api.get("/os/api/music/lists/mlist00001").then((r) => r.data);

test("each Songs row shows the YouTube video its song came from: a column, and the row's own panel", async () => {
  const r = ok(await api.post("/os/api/pages/music", { seed: [{ no: 1, song: "Real Song", artist: "Good Band", spotifyId: "4sPmO7WMQUAf45kwMOtONw" }] }));
  dbId = r.page.body.find((b: any) => b.type === "dbview").db;
  const { db, rows } = await songs();
  const names = db.schema.props.map((p: any) => p.name);
  assert.equal(names[names.indexOf("Shazam") + 1], "YouTube video", "right after Shazam");
  assert.equal(prop(db, "YouTube video").locked, true);
  const real = rows.find((x) => x.title === "1");
  assert.equal(val(db, real, "YouTube video"), "Good Band - Real Song (Official Music Video) · 4:47", "an older download has no channel kept: title and length");
  assert.equal(val(db, rows.find((x) => val(db, x, "Song") === "Moved Away"), "YouTube video"), "Moved Away &lt;3 · Gone &amp; Co · 3:20", "stored as text, so a <3 stays a <3");
  assert.equal(val(db, rows.find((x) => val(db, x, "Song") === "Still Waiting"), "YouTube video") ?? null, null, "no video before it's downloaded");
  const v = ok(await api.get(`/os/api/pages/music/rows/${real.id}`));
  assert.equal(v.songs.length, 1);
  const s = v.songs[0];
  assert.deepEqual([s.track, s.list.name, s.list.running, s.state, s.check.state, s.retry.ok], ["t000000001", "Liked songs", false, "done", "look", true]);
  assert.deepEqual(s.video, { id: "musicVidAa1", url: "https://www.youtube.com/watch?v=musicVidAa1", title: "Good Band - Real Song (Official Music Video)", channel: null, duration: 287, thumb: "/os/api/pages/music/thumb/musicVidAa1" });
  assert.equal(v.pending, false, "previews are off here, so nothing is on its way");
  assert.equal((await api.get("/os/api/pages/music/thumb/musicVidAa1")).status, 404, "no picture fetched in tests");
  // a moved song is left alone; a row that isn't in the Songs database isn't one
  const moved = ok(await api.get(`/os/api/pages/music/rows/${(await rowOf("Moved Away")).id}`)).songs[0];
  assert.deepEqual([moved.retry.ok, moved.video.channel], [false, "Gone & Co"]);
  assert.match(moved.retry.why, /moved out of its folder by hand/);
  assert.equal((await api.get(`/os/api/pages/music/rows/${r.page.id}`)).status, 404);
  assert.equal((await api.get("/os/api/pages/music/rows/nosuchrow000")).status, 404);
});

test("Not this one: the other videos, Music's best first, the one it has now left out, one turned down before marked", async () => {
  const real = await rowOf("Real Song");
  const o = ok(await api.get(`/os/api/pages/music/rows/${real.id}/others?track=t000000001`));
  const ids = o.videos.map((v: any) => v.id);
  assert.ok(!ids.includes("musicVidAa1"), "not the video it has now");
  assert.equal(ids[0], "topicAudio1", "the official audio first");
  const first = o.videos[0];
  assert.deepEqual([first.channel, first.topic, first.pick, first.duration, first.thumb], ["Good Band", true, true, 2, "/os/api/pages/music/thumb/topicAudio1"]);
  assert.ok(first.why.includes("official audio"));
  const live = o.videos.find((v: any) => v.id === "liveTakeCc1");
  assert.ok(live && !live.pick && live.why.includes("a live version"), "a live take is there to pick, said for what it is");
  assert.equal(o.videos.find((v: any) => v.id === "turnedDown1")?.tried, true);
  assert.equal((await api.get(`/os/api/pages/music/rows/${real.id}/others?track=t000000002`)).status, 404, "a song on another row");
});

test("Retry with the video she picked: only that song, first in line, the old MP3 kept, the row follows", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const real = await rowOf("Real Song");
  assert.equal((await api.post(`/os/api/pages/music/rows/${real.id}/retry`, { track: "t000000001", url: "https://www.youtube.com/watch?v=musicVidAa1" })).status, 409, "the video it has already");
  assert.equal((await api.post(`/os/api/pages/music/rows/${real.id}/retry`, { track: "t000000001", url: "https://example.com/not-youtube" })).status, 400);
  assert.equal((await api.post(`/os/api/pages/music/rows/${real.id}/retry`, { track: "t000000003" })).status, 404, "a song that isn't this row's");
  const moved = await rowOf("Moved Away");
  assert.equal((await api.post(`/os/api/pages/music/rows/${moved.id}/retry`, { track: "t000000003" })).status, 409, "a moved song is left alone");
  const r = ok(await api.post(`/os/api/pages/music/rows/${real.id}/retry`, { track: "t000000001", url: "https://youtu.be/topicAudio1" }));
  const s = r.songs[0];
  assert.ok(s.state === "waiting" || s.state === "downloading", s.state);
  assert.equal(s.fixing, true);
  assert.equal(s.video.id, "musicVidAa1", "the video it has until the new one is in");
  assert.deepEqual(s.picked, { id: "topicAudio1", url: "https://www.youtube.com/watch?v=topicAudio1" });
  // the row says so straight away
  let { db, rows } = await songs();
  assert.equal(val(db, rows.find((x) => x.id === real.id), "Download Status"), "Waiting to download");
  assert.equal(val(db, rows.find((x) => x.id === real.id), "MP3"), "Music/Good Band/Real Song.mp3", "its MP3 is still there until the new one is in");
  assert.equal(val(db, rows.find((x) => x.id === real.id), "YouTube video"), "Good Band - Real Song (Official Music Video) · 4:47", "the video it has until the new one is in");
  const l = await until(listOf, (x) => x.tracks[0].state === "done" && !x.tracks[0].replacing);
  const t = l.tracks[0];
  assert.deepEqual([t.videoId, t.found, t.channel, t.rush ?? false], ["topicAudio1", "link", "Good Band - Topic", false]);
  assert.ok(t.tried.includes("musicVidAa1"), "the music video isn't picked again");
  assert.equal(t.file, "Music/Good Band/Real Song.mp3", "the new one takes the old one's name");
  assert.ok(readFileSync(join(box.library, t.file)).length > 4096, "a real MP3 now");
  assert.deepEqual(readFileSync(join(box.library, "Replaced songs/Good Band/Real Song.mp3")), Buffer.alloc(4096, 1), "the old MP3 is kept, not deleted");
  assert.equal(l.running, false, "the paused list stays paused");
  assert.equal(l.tracks[1].state, "waiting", "and its other waiting song didn't start");
  assert.ok(!readFileSync(join(box.dir, "ytdlp.log"), "utf8").includes("Still Waiting"));
  // the panel and the row
  const v = ok(await api.get(`/os/api/pages/music/rows/${real.id}`)).songs[0];
  assert.deepEqual([v.state, v.video.id, v.video.channel, v.video.duration, v.next, v.picked, v.check], ["done", "topicAudio1", "Good Band - Topic", 2, null, null, null]);
  ({ db, rows } = await songs());
  const row = rows.find((x) => x.id === real.id);
  assert.deepEqual([val(db, row, "Download Status"), val(db, row, "YouTube video"), val(db, row, "Shazam")], ["Downloaded", "Real Song · Good Band - Topic · 0:02", "Not checked"]);
});

test("Retry with Music's choice: the next best result it hasn't tried", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const real = await rowOf("Real Song");
  ok(await api.post(`/os/api/pages/music/rows/${real.id}/retry`, { track: "t000000001" }));
  const l = await until(listOf, (x) => x.tracks[0].state === "done" && !x.tracks[0].replacing);
  assert.equal(l.tracks[0].videoId, "lyricVideo1", "the official audio and the music video were had already, so the lyric upload");
  assert.equal(l.tracks[0].found, "search");
  assert.ok(existsSync(join(box.library, "Replaced songs/Good Band/Real Song (2).mp3")), "the one before is kept too, under a free name");
  assert.equal(l.tracks[1].state, "waiting");
});

test("a second Retry waits its turn; changing her mind doesn't turn a video down; Pause in Music stops a Retry", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const real = await rowOf("Real Song"), slow = await rowOf("Still Waiting");
  ok(await api.post(`/os/api/pages/music/rows/${real.id}/retry`, { track: "t000000001", url: "https://youtu.be/slowProbe01" }));
  await until(listOf, (x) => x.tracks[0].state === "downloading");
  // the song that never downloaded: a link, then she changes her mind and lets Music choose
  let r = ok(await api.post(`/os/api/pages/music/rows/${slow.id}/retry`, { track: "t000000002", url: "https://youtu.be/pastedLink1" }));
  assert.deepEqual([r.songs[0].state, r.songs[0].next, r.songs[0].picked?.id], ["waiting", "after", "pastedLink1"]);
  r = ok(await api.post(`/os/api/pages/music/rows/${slow.id}/retry`, { track: "t000000002" }));
  assert.equal(r.songs[0].picked, null);
  let l = await listOf();
  assert.deepEqual([l.tracks[1].tried, l.tracks[1].rush, l.tracks[1].url], [[], true, null], "a link she only picked isn't turned down");
  // she pauses the list in Music: the Retry waits there too
  ok(await api.post("/os/api/music/lists/mlist00001/stop", {}));
  l = await until(listOf, (x) => x.tracks[0].state === "done" && !x.tracks[0].replacing);
  assert.equal(l.tracks[0].videoId, "slowProbe01");
  await new Promise((res) => setTimeout(res, 500));
  l = await listOf();
  assert.deepEqual([l.tracks[1].state, l.tracks[1].rush ?? false, l.running], ["waiting", false, false]);
  const v = ok(await api.get(`/os/api/pages/music/rows/${slow.id}`));
  assert.equal(v.songs[0].next, null);
  assert.equal(typeof v.page.rev, "number");
  assert.equal(v.page.by, "sync");
});

test("a Songs database made before the video column gets it on its next read, after Shazam", async () => {
  await stop(srv);
  const pdb = new DatabaseSync(join(box.dir, "data", "pages.sqlite"));
  const row = pdb.prepare("select schema from pages where id = ?").get(dbId) as { schema: string };
  const schema = JSON.parse(row.schema);
  schema.props = schema.props.filter((p: any) => p.name !== "YouTube video");
  pdb.prepare("update pages set schema = ? where id = ?").run(JSON.stringify(schema), dbId);
  pdb.close();
  srv = await start(box, env);
  const { db } = await songs();
  const names = db.schema.props.map((p: any) => p.name);
  assert.equal(names.filter((n: string) => n === "YouTube video").length, 1);
  assert.equal(names[names.indexOf("Shazam") + 1], "YouTube video");
});

test("the row's video needs Music on", async () => {
  const real = await rowOf("Real Song");
  ok(await api.put("/os/api/features", { music: false }));
  assert.equal((await api.get(`/os/api/pages/music/rows/${real.id}`)).status, 409);
  ok(await api.put("/os/api/features", { music: true }));
});
