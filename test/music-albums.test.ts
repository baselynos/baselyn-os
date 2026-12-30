// Music's album details (server/music-albums.ts, music.ts startDetails/startApply) with stand-ins for Spotify (client
// credentials: the app's id and secret, no sign-in) and Deezer: each song's album as Spotify has it by its Spotify id,
// one track a call (Spotify took the batch lookups from apps in development mode in February 2026; a 429 is waited
// out by its Retry-After), Deezer for one without, marked to check, waits as a preview; Apply writes only the tags the
// MP3 doesn't already have that way (every other one kept), files it as Album Artist/Album/03. Title.mp3 ("2-01." on a
// second disc), and removes the album and artist folders it leaves empty, never one of her "[NN]" filing folders; a song
// that can't be written keeps its details and says why; Leave as is drops a song's details.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, fake: Server, nas = "";
const KEEP = "[3] Music/[1] MP3 Files";
const asked: string[] = [];
function mp3(rel: string, tags: Record<string, string>) {
  const abs = join(nas, KEEP, rel);
  mkdirSync(dirname(abs), { recursive: true });
  const meta = Object.entries(tags).flatMap(([k, v]) => ["-metadata", `${k}=${v}`]);
  assert.equal(spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100", "-t", "1", "-c:a", "libmp3lame", "-b:a", "64k", "-id3v2_version", "3", ...meta, abs]).status, 0);
}
const tagsOf = (rel: string) => JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format_tags", "-of", "json", join(nas, KEEP, rel)], { encoding: "utf8" }).stdout).format.tags;
const SP = {
  "0aaaaaaaaaaaaaaaaaaaaa": { id: "0aaaaaaaaaaaaaaaaaaaaa", name: "Est-ce que tu m'aimes ?", track_number: 3, disc_number: 1, artists: [{ id: "gimsgimsgimsgimsgimsgi", name: "GIMS" }],
    album: { name: "Subliminal", release_date: "2015-08-21", total_tracks: 20, artists: [{ name: "GIMS" }], images: [{ url: "https://i.scdn.co/image/abc", width: 640 }] } },
  "0bbbbbbbbbbbbbbbbbbbbb": { id: "0bbbbbbbbbbbbbbbbbbbbb", name: "Dead Inside", track_number: 1, disc_number: 2, artists: [{ id: "xxxtentacionxxxtentaci", name: "XXXTENTACION" }],
    album: { name: "Skins (Deluxe)", release_date: "2018-12-07", total_tracks: 14, artists: [{ name: "XXXTENTACION" }], images: [] } },
  "0ccccccccccccccccccccc": { id: "0ccccccccccccccccccccc", name: "Gone", track_number: 2, disc_number: 1, artists: [{ id: "gimsgimsgimsgimsgimsgi", name: "GIMS" }],
    album: { name: "Subliminal", release_date: "2015-08-21", total_tracks: 20, artists: [{ name: "GIMS" }], images: [] } },
};
let slowedDown = false;

before(async () => {
  fake = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    const u = new URL(req.url ?? "/", "http://x");
    if (u.pathname === "/api/token") return res.end(req.headers.authorization === `Basic ${Buffer.from("appid:appsecret").toString("base64")}` ? JSON.stringify({ access_token: "t", expires_in: 3600 }) : (res.statusCode = 400, JSON.stringify({ error: "invalid_client" })));
    // one at a time; the first ask for Dead Inside is told to wait a second
    const tr = /^\/v1\/tracks\/(\w{22})$/.exec(u.pathname), ar = /^\/v1\/artists\/(\w{22})$/.exec(u.pathname);
    if (tr && tr[1].startsWith("0b") && !slowedDown) { slowedDown = true; res.statusCode = 429; res.setHeader("retry-after", "1"); return res.end(JSON.stringify({ error: { status: 429, message: "API rate limit exceeded" } })); }
    if (tr) return (SP as any)[tr[1]] ? res.end(JSON.stringify((SP as any)[tr[1]])) : (res.statusCode = 404, res.end(JSON.stringify({ error: { status: 404, message: "Non existing id" } })));
    if (ar) return res.end(JSON.stringify({ id: ar[1], genres: ar[1].startsWith("gims") ? ["french pop", "rap francais"] : ["emo rap"] }));
    // Deezer (a search for "Nobody Broken" fails: Deezer down for that one, so it waits and the rest go on)
    if (u.pathname === "/search" && /Broken/.test(u.searchParams.get("q") ?? "")) return (res.statusCode = 502, res.end("{}"));
    if (u.pathname === "/search") return res.end(JSON.stringify({ data: [{ id: 77, title: "Halo", artist: { name: "Beyoncé" }, album: { title: "I Am...Sasha Fierce" } }] }));
    if (u.pathname === "/track/77") return res.end(JSON.stringify({ id: 77, title: "Halo", track_position: 7, disk_number: 1, contributors: [{ name: "Beyoncé" }], album: { id: 5 } }));
    if (u.pathname === "/album/5") return res.end(JSON.stringify({ id: 5, title: "I Am...Sasha Fierce", artist: { name: "Beyoncé" }, nb_tracks: 11, release_date: "2008-11-14", genres: { data: [{ name: "Pop" }] } }));
    res.statusCode = 404; res.end("{}");
  });
  await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
  const port = (fake.address() as any).port;
  box = await sandbox();
  nas = join(box.dir, "kimnas");
  if (hasFfmpeg) {
    mp3("[99] Needs Review/7clouds/[Unknown Album]/00. Est-ce Que Tu M'aimes.mp3", { title: "Est-ce Que Tu M'aimes", artist: "7clouds", comment: "keep me" });
    mp3("XXXTENTACION/Skins/Dead Inside.mp3", { title: "Dead Inside", artist: "XXXTENTACION", album: "Skins" });
    mp3("Beyonce/Halo.mp3", { title: "Halo", artist: "Beyoncé" });
    mp3("GIMS/Gone.mp3", { title: "Gone", artist: "GIMS" });
    mp3("Nobody/Broken.mp3", { title: "Broken", artist: "Nobody" });
  }
  configure(box, (c) => { c.features = { music: true }; c.workspaces = [{ name: "Kira", path: nas }]; });
  srv = await start(box, { SPOTIFY_CLIENT_ID: "appid", SPOTIFY_CLIENT_SECRET: "appsecret", BWOS_SPOTIFY_ACCOUNTS: `http://127.0.0.1:${port}`, BWOS_SPOTIFY_API: `http://127.0.0.1:${port}/v1`, BWOS_DEEZER: `http://127.0.0.1:${port}` });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); fake?.close(); });

const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 400)); return r.data; };
const until = async (fn: () => Promise<any>, good: (v: any) => boolean, ms = 30_000) => {
  const t = Date.now();
  for (;;) { const v = await fn(); if (good(v)) return v; if (Date.now() - t > ms) throw new Error("timed out: " + JSON.stringify(v).slice(0, 800)); await new Promise((r) => setTimeout(r, 150)); }
};
let id = "";
const listOf = () => api.get(`/os/api/music/lists/${id}`).then((r) => r.data);
const song = (l: any, title: RegExp) => l.tracks.find((t: any) => title.test(t.title));

test("Find album details: Spotify by Spotify id (the app's client credentials), Deezer for the rest, marked to check; nothing written", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const r = ok(await api.post("/os/api/music/folders", { ws: 0, path: KEEP }));
  id = r.list.id;
  ok(await api.post("/os/api/music/import", { list: id, codesOnly: true, csv: "title,artist,Spotify ID\nEst-ce Que Tu M'aimes,7clouds,0aaaaaaaaaaaaaaaaaaaaa\nDead Inside,XXXTENTACION,0bbbbbbbbbbbbbbbbbbbbb\nGone,GIMS,0ccccccccccccccccccccc\n" }));
  assert.equal(ok(await api.get("/os/api/music")).status.spotify, true);
  ok(await api.post(`/os/api/music/lists/${id}/details`, {}));
  // a song whose lookup failed waits on its own, never marked looked up, and the others don't wait behind it
  let l = await until(listOf, (x) => x.tracks.filter((t: any) => t.details).length === 4);
  assert.equal(l.detailing, true);
  assert.equal(song(l, /Broken/).details ?? null, null);
  assert.equal(song(l, /Broken/).detailsAt ?? null, null, "not marked looked up: it's tried again");
  ok(await api.post(`/os/api/music/lists/${id}/details/stop`, {}));
  l = await listOf();
  const gims = song(l, /Est-ce/).details;
  assert.deepEqual([gims.album, gims.albumArtist, gims.track, gims.trackOf, gims.year, gims.genre, gims.source, gims.sure], ["Subliminal", "GIMS", 3, 20, "2015", "French Pop", "spotify", true]);
  assert.equal(song(l, /Halo/).details.source, "deezer");
  assert.equal(song(l, /Halo/).details.sure, false);
  assert.equal(tagsOf("[99] Needs Review/7clouds/[Unknown Album]/00. Est-ce Que Tu M'aimes.mp3").artist, "7clouds", "nothing written yet");
  assert.equal(song(l, /Dead Inside/).details.album, "Skins (Deluxe)", "Spotify's wait was waited out, and the song looked up after it");
  assert.ok(slowedDown);
  assert.ok(asked.some((x) => x.startsWith("POST /api/token")));
  assert.ok(asked.includes("GET /v1/tracks/0aaaaaaaaaaaaaaaaaaaaa") && !asked.some((x) => /\/v1\/(tracks|artists)\?/.test(x)), "one track a call, never the batch lookups");
  assert.equal(asked.filter((x) => x === "GET /v1/artists/gimsgimsgimsgimsgimsgi").length, 1, "an artist's genre is asked once");
});

test("Apply: tags (only what changes), Album Artist/Album/03. Title, a second disc's 2-01., emptied folders gone but never [99]", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  let l = await listOf();
  // Leave as is: Halo keeps its own tags and isn't looked up again
  ok(await api.post(`/os/api/music/lists/${id}/tracks/${song(l, /Halo/).id}/details/skip`, {}));
  // Gone is moved away by hand before Apply: it keeps its details and says why
  renameSync(join(nas, KEEP, "GIMS/Gone.mp3"), join(box.dir, "Gone.mp3"));
  const q = ok(await api.post(`/os/api/music/lists/${id}/apply`, {}));
  assert.equal(q.queued, 3);
  l = await until(listOf, (x) => !x.applying);
  const gone = song(l, /^Gone$/);
  assert.match(gone.error, /weren't applied: the MP3 isn't where it was/);
  assert.equal(gone.details.album, "Subliminal", "its details stay, to apply again");
  const gims = song(l, /Est-ce/);
  assert.equal(gims.file, "GIMS/Subliminal/03. Est-ce que tu m'aimes.mp3");
  const tg = tagsOf(gims.file);
  assert.deepEqual([tg.title, tg.artist, tg.album, tg.album_artist, tg.track, tg.date, tg.genre, tg.comment], ["Est-ce que tu m'aimes ?", "GIMS", "Subliminal", "GIMS", "3/20", "2015", "French Pop", "keep me"]);
  assert.ok(!existsSync(join(nas, KEEP, "[99] Needs Review/7clouds")), "the artist and album folders it left are gone");
  assert.ok(existsSync(join(nas, KEEP, "[99] Needs Review")), "her filing folder stays");
  assert.equal(song(l, /Dead Inside/).file, "XXXTENTACION/Skins (Deluxe)/2-01. Dead Inside.mp3");
  assert.ok(!existsSync(join(nas, KEEP, "XXXTENTACION/Skins")), "the old album folder went with its last song");
  assert.equal(song(l, /Halo/).file, "Beyonce/Halo.mp3", "left as is");
  ok(await api.post(`/os/api/music/lists/${id}/tracks/${song(l, /Broken/).id}/details/skip`, {}));
  assert.equal((await api.post(`/os/api/music/lists/${id}/details`, {})).status, 409, "nothing left to look up");
});
