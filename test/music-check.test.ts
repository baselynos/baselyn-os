// Music's Shazam check (server/music-match.ts, server/music-check.ts, server/music.ts) against the real server, with the
// fake yt-dlp, a fake Shazam (test/fixtures/fake-shazam.mjs) and a stand-in for Deezer's lengths: the picker tries the
// best results and keeps the first one Shazam says is the song; Check with Shazam marks what a list already has without
// downloading; Fix replaces a flagged song (the old MP3 kept in Replaced songs); a Spotify export fills in ISRC codes.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { judge, norm, parseSearch, rankCandidates, sameArtist, sameTitle, silenceEnds, versionOf } from "../server/music-match.ts";
import { looseKey, rowsFromCsv, spotifyIdOf } from "../server/music-parse.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;

// ── the rules on their own ──────────────────────────────
test("names match loosely: accents, feat., brackets and any script", () => {
  assert.equal(norm("Pegaíto (feat. Someone) [Official Video]"), "pegaito");
  assert.ok(sameTitle("Club Can't Handle Me (feat. David Guetta)", "Club Can't Handle Me"));
  assert.ok(sameTitle("Con Otra", "CON OTRA"));
  assert.ok(!sameTitle("Hello", "Hello Goodbye Forever"), "a short title inside a different song isn't it");
  assert.ok(sameTitle("사랑", "사랑"), "Korean");
  assert.ok(sameArtist("Daddy Yankee, Bad Bunny", "Bad Bunny & Daddy Yankee"));
  assert.ok(sameArtist("David Guetta Feat. Nicki Minaj", "David Guetta"));
  assert.ok(!sameArtist("Adele", "Adelitas Way"));
  assert.equal(versionOf("Hello (Live at the NRJ Awards)", "Hello"), "a live version");
  assert.equal(versionOf("Hello (Live)", "Hello (Live)"), null, "a live song on the list stays live");
  assert.equal(versionOf("Hello [Lyrics]", "Hello"), null, "lyrics are the record");
  assert.equal(versionOf("Hello (sped up)", "Hello"), "a sped-up or slowed version");
  // brackets: release notes go, anything else is part of the title (Codex review round 1)
  assert.ok(!sameTitle("Song (Part 2)", "Song (Part 1)"));
  assert.ok(sameTitle("Ya Supérame (En Vivo)", "Ya Supérame - En Vivo"));
  assert.ok(sameTitle("Despacito [Official Video]", "Despacito"));
  assert.ok(sameTitle("Rumour Has It (2011 Remaster)", "Rumour Has It"));
  assert.ok(sameTitle("Song (From \"A Movie\")", "Song"));
});

test("the picker: official audio of the right length first, live and covers out, nothing tried twice", () => {
  const out = rankCandidates(parseSearch([
    "liveLiveLiv\t308\tAdele\tAdele - Hello (Live at the NRJ Awards)",
    "videoVideoV\t367\tAdele\tAdele - Hello (Official Music Video)",
    "topicTopicT\t296\tAdele - Topic\tHello",
    "coverCoverC\t300\tGrace Davies\tHello - Adele (cover)",
    "lyricLyricL\t295\tRare Vibes\tAdele - Hello (Lyrics)",
    "not an id\t1\tx\ty",
  ].join("\n")), { title: "Hello", artist: "Adele", length: 295 });
  assert.deepEqual(out.map((c) => c.id), ["topicTopicT", "lyricLyricL", "videoVideoV"], "live and the cover dropped; the music video's 72 s intro ranks it last");
  assert.ok(out[0].why.includes("official audio") && out[0].why.includes("the right length"));
  assert.deepEqual(rankCandidates(parseSearch("topicTopicT\t296\tAdele - Topic\tHello"), { title: "Hello", artist: "Adele", length: 295 }, ["topicTopicT"]), []);
});

test("the verdict: Shazam's answer and the lengths", () => {
  const want = { title: "Hello", artist: "Adele", isrc: "GBBKS1500214" };
  const heard = { title: "Hello", artist: "Adele", isrc: "GBBKS1500214" };
  assert.equal(judge(want, heard, { expected: 295, length: 296, trimmed: 295 }).state, "verified");
  assert.ok(judge(want, heard, { expected: 295, length: 296, trimmed: 295 }).exact);
  // the fan concert upload Shazam took for the studio song: caught by its length
  const concert = judge(want, heard, { expected: 295, length: 388, trimmed: 386 });
  assert.equal(concert.state, "look"); assert.match(concert.reason, /91 s longer than the song/);
  // a lyric video padded with silence: the length without the silence is right
  assert.equal(judge(want, heard, { expected: 295, length: 303, trimmed: 296 }).state, "verified");
  assert.match(judge({ ...want, isrc: null }, { title: "Hello (Live)", artist: "Adele", isrc: null }, { expected: 295, length: 296, trimmed: 296 }).reason, /a live version/);
  assert.match(judge(want, { title: "Someone Like You", artist: "Adele", isrc: "GBBKS1000351" }, { expected: 295, length: 296, trimmed: 296 }).reason, /different song: Adele - Someone Like You/);
  assert.equal(judge(want, null, { expected: 295, length: 296, trimmed: 296 }).state, "unknown");
  // Shazam often names the original for a remix: said plainly, and flagged (Kira's "Sauti - Jawora Remix", 2026-11-02)
  assert.match(judge({ title: "Sauti - Jawora Remix", artist: "Francis Mercier", isrc: null }, { title: "Sauti", artist: "Francis Mercier, Faul & Wad", isrc: "NL8RL2428855" }, { expected: 217, length: 217, trimmed: 217 }).reason, /^Shazam heard Francis Mercier, Faul & Wad - Sauti, not "Sauti - Jawora Remix" \(but the length is right/);
  assert.match(judge({ title: "Sauti", artist: "Francis Mercier", isrc: null }, { title: "Sauti (Jawora Remix)", artist: "Francis Mercier", isrc: null }, { expected: 217, length: 217, trimmed: 217 }).reason, /^It's a remix: Shazam heard/);
  assert.match(judge({ title: "Song (Spanish Version)", artist: "A", isrc: null }, { title: "Song", artist: "A", isrc: null }, { expected: 200, length: 200, trimmed: 200 }).reason, /not "Song \(Spanish Version\)" \(but the length is right/);
  // within 6 s is the song (Kira's real uploads came within 5 s of Spotify's length)
  assert.equal(judge(want, heard, { expected: 189, length: 201, trimmed: 184 }).state, "verified");
  const noLen = judge({ ...want, isrc: null }, heard, { expected: null, length: 296, trimmed: 296 });
  assert.equal(noLen.state, "verified"); assert.match(noLen.reason, /couldn't be checked/);
});

test("silence at the ends, a Spotify export's columns, Spotify ids and the loose key", () => {
  assert.deepEqual(silenceEnds("silence_start: 0\nsilence_end: 1.5 | silence_duration: 1.5\nsilence_start: 200.25\n", 205), { head: 1.5, tail: 4.75 });
  assert.deepEqual(silenceEnds("silence_start: 50\nsilence_end: 51\n", 205), { head: 0, tail: 0 }, "a pause in the middle doesn't count");
  const rows = rowsFromCsv('﻿Track name,Artist name,Album,Playlist name,Type,ISRC,Spotify - id\n"Percocet","Alex Rose","Percocet","Unavailable","Playlist","QMBZ91678634","4ENaPqnz1GMmQvYKd4h8nO"\n');
  assert.deepEqual(rows[0], { title: "Percocet", artist: "Alex Rose", album: "Percocet", isrc: "QMBZ91678634", spotifyId: "4ENaPqnz1GMmQvYKd4h8nO" });
  assert.equal(rowsFromCsv("title,artist,Spotify link\nA,B,https://open.spotify.com/track/4ENaPqnz1GMmQvYKd4h8nO?si=x\n")[0].spotifyLink, "https://open.spotify.com/track/4ENaPqnz1GMmQvYKd4h8nO?si=x");
  assert.equal(spotifyIdOf("https://open.spotify.com/intl-es/track/4ENaPqnz1GMmQvYKd4h8nO?si=x"), "4ENaPqnz1GMmQvYKd4h8nO");
  assert.equal(spotifyIdOf("spotify:track:4ENaPqnz1GMmQvYKd4h8nO"), "4ENaPqnz1GMmQvYKd4h8nO");
  assert.equal(spotifyIdOf("not one"), null);
  assert.equal(looseKey("Beyoncé", "Halo!"), looseKey("beyonce", "halo"));
  assert.notEqual(looseKey("A", "Song (Live)"), looseKey("A", "Song"));
});

// ── against the server ──────────────────────────────────
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, deezer: Server;
const SPEC_YT: Record<string, any> = {
  // "Good Band - Real Song": the official audio (heard as another song), then the band's own upload (the song)
  topicWrongA: { title: "Real Song", channel: "Good Band - Topic", duration: 2 },
  bandRightBb: { title: "Good Band - Real Song (Official Audio)", channel: "Good Band", duration: 2 },
  liveTakeCcc: { title: "Good Band - Real Song (Live in Paris)", channel: "Fan Uploads", duration: 2 },
  // a song pasted as a link: Shazam hears a live take
  linkLiveDdd: { title: "Other Band - Second Song", channel: "Other Band", duration: 2 },
  // Fix for it: the next search result is right
  secondOkEee: { title: "Second Song", channel: "Other Band - Topic", duration: 2 },
  // a third song with no check yet (made with the check off… then checked); and one moved away by hand
  thirdSongFf: { title: "Third Song", channel: "Good Band - Topic", duration: 2 },
  fourthSongG: { title: "Fourth Song", channel: "Good Band - Topic", duration: 2 },
  _search: {
    "Good Band - Real Song": ["topicWrongA", "liveTakeCcc", "bandRightBb"],
    "Other Band - Second Song": ["linkLiveDdd", "secondOkEee"],
    "Good Band - Third Song": ["thirdSongFf"],
    "Good Band - Fourth Song": ["fourthSongG"],
  },
};
const SPEC_SHAZAM: Record<string, any> = {
  topicWrongA: { title: "A Different Song", artist: "Good Band", isrc: "USAAA2600099" },
  bandRightBb: { title: "Real Song", artist: "Good Band", isrc: "USAAA2600001" },
  linkLiveDdd: { title: "Second Song (Live)", artist: "Other Band", isrc: null },
  secondOkEee: { title: "Second Song", artist: "Other Band", isrc: "USAAA2600002" },
  thirdSongFf: { title: "Third Song", artist: "Good Band", isrc: "USAAA2600003" },
};
const LENGTHS: Record<string, number> = { USAAA2600001: 2, USAAA2600002: 2, USAAA2600003: 2 };
const deezerAsked: string[] = [];

before(async () => {
  deezer = createServer((req, res) => {
    deezerAsked.push(req.url ?? "");
    const m = (req.url ?? "").match(/^\/track\/isrc:([A-Z0-9]+)/);
    res.setHeader("content-type", "application/json");
    if (m && LENGTHS[m[1]]) return res.end(JSON.stringify({ id: 1, title: "x", duration: LENGTHS[m[1]] }));
    if ((req.url ?? "").startsWith("/search")) return res.end(JSON.stringify({ data: [{ title: "Fourth Song", artist: { name: "Good Band" }, duration: 2 }] }));
    res.end(JSON.stringify({ error: { type: "DataException", message: "no data", code: 800 } }));
  });
  await new Promise<void>((r) => deezer.listen(0, "127.0.0.1", r));
  box = await sandbox();
  configure(box, (c) => { c.features = { music: true }; c.music = { gapSeconds: 0, check: { gapSeconds: 1, busySeconds: 1 } }; });
  writeFileSync(join(box.dir, "spec.json"), JSON.stringify(SPEC_YT));
  writeFileSync(join(box.dir, "shazam.json"), JSON.stringify(SPEC_SHAZAM));
  // a 2 s tone with a picture: the "video" every fake download is
  if (hasFfmpeg) spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(box.dir, "tiny.mp4")]);
  srv = await start(box, {
    BWOS_YTDLP: join(FIX, "fake-ytdlp.mjs"), FAKE_YTDLP_LOG: join(box.dir, "ytdlp.log"), FAKE_YTDLP_SPEC: join(box.dir, "spec.json"), FAKE_YTDLP_MP4: join(box.dir, "tiny.mp4"),
    BWOS_SHAZAM: join(FIX, "fake-shazam.mjs"), FAKE_SHAZAM_SPEC: join(box.dir, "shazam.json"), FAKE_SHAZAM_LOG: join(box.dir, "shazam.log"),
    BWOS_DEEZER: `http://127.0.0.1:${(deezer.address() as any).port}`,
  });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); deezer?.close(); });

const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 400)); return r.data; };
const agent = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(box.base + path, { method, headers: { authorization: `Bearer ${AGENT_KEY}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
};
const until = async (fn: () => Promise<any>, good: (v: any) => boolean, ms = 60_000) => {
  const t = Date.now();
  for (;;) { const v = await fn(); if (good(v)) return v; if (Date.now() - t > ms) throw new Error("timed out: " + JSON.stringify(v).slice(0, 1200)); await new Promise((r) => setTimeout(r, 150)); }
};
const listOf = (id: string) => api.get(`/os/api/music/lists/${id}`).then((r) => r.data);
const settled = (x: any) => !x.running && x.tracks.every((t: any) => t.state === "done" || t.state === "failed");
let listId = "";

test("a download is heard before it's kept: the first result that's the song wins, and a pasted link that isn't is flagged", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const st = ok(await api.get("/os/api/music")).status;
  assert.equal(st.shazam.ready, true);
  const csv = "Track name,Artist name,Album,ISRC,Spotify - id,link\nReal Song,Good Band,The Album,USAAA2600001,4ENaPqnz1GMmQvYKd4h8nO,\nSecond Song,Other Band,,,,https://youtu.be/linkLiveDdd\n";
  const imp = ok(await api.post("/os/api/music/import", { csv, name: "Checked" }));
  listId = imp.list.id;
  assert.equal(imp.list.tracks[0].isrc, "USAAA2600001");
  assert.equal(imp.list.tracks[0].spotifyId, "4ENaPqnz1GMmQvYKd4h8nO");
  ok(await api.post(`/os/api/music/lists/${listId}/start`, {}));
  const l = await until(() => listOf(listId), settled);
  const [real, second] = l.tracks;
  assert.equal(real.state, "done", real.error);
  // the official audio was another song and the live take ranks below the band's upload: the band's upload is kept
  assert.equal(real.videoId, "bandRightBb");
  assert.equal(real.check.state, "verified");
  assert.equal(real.check.exact, true, "Shazam's ISRC is the one on the list");
  assert.deepEqual(real.tried, ["topicWrongA"]);
  assert.equal(real.file, "Music/Good Band/The Album/Real Song.mp3");
  const asked = readFileSync(join(box.dir, "shazam.log"), "utf8").trim().split("\n").map((x) => JSON.parse(x));
  assert.ok(asked.every((a) => a.exists), "Shazam only gets clips that are there");
  assert.ok(!asked.some((a) => a.video === "liveTakeCcc"), "the live take was never even downloaded");
  // a row with only a link is judged by the title and artist YouTube gives it, as the MP3 is tagged
  const solo = ok(await api.post(`/os/api/music/lists/${listId}/tracks`, { url: "https://youtu.be/bandRightBb" }));
  ok(await api.post(`/os/api/music/lists/${listId}/start`, {}));
  const lone = await until(() => listOf(listId), (x) => settled(x) && x.tracks.find((t: any) => t.id === solo.id)?.state === "done").then((x) => x.tracks.find((t: any) => t.id === solo.id));
  assert.deepEqual([lone.title, lone.artist, lone.check.state], ["Real Song", "Good Band", "verified"]);
  ok(await api.del(`/os/api/music/lists/${listId}/tracks/${solo.id}`));
  // the link given is kept whatever Shazam says, and flagged
  assert.equal(second.state, "done", second.error);
  assert.equal(second.check.state, "look");
  assert.match(second.check.reason, /a live version/);
  assert.ok(deezerAsked.some((u) => u.startsWith("/track/isrc:USAAA2600001")), "the song's length came by its ISRC");
});

test("It's right, Find another and Fix: the flagged song comes again from the next result, the old MP3 kept in Replaced songs", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  let l = await listOf(listId);
  const second = l.tracks[1];
  const oldFile = second.file;
  assert.ok(existsSync(join(box.library, oldFile)));
  const fx = ok(await api.post(`/os/api/music/lists/${listId}/fix`, {}));
  assert.equal(fx.fixing, 1);
  l = await until(() => listOf(listId), (x) => settled(x) && !x.tracks[1].replacing);
  const fixed = l.tracks[1];
  assert.equal(fixed.videoId, "secondOkEee");
  assert.equal(fixed.check.state, "verified");
  assert.ok(fixed.tried.includes("linkLiveDdd"));
  assert.equal(fixed.file, oldFile, "the right one takes the old one's name");
  assert.ok(existsSync(join(box.library, "Replaced songs/Other Band/Second Song.mp3")), "the old MP3 is kept, not deleted");
  // nothing else left to try: Find another keeps the song as it is
  ok(await api.post(`/os/api/music/lists/${listId}/tracks/${fixed.id}/fix`, {}));
  l = await until(() => listOf(listId), (x) => settled(x) && !x.tracks[1].replacing);
  assert.equal(l.tracks[1].videoId, "secondOkEee");
  assert.equal(l.tracks[1].file, oldFile);
  assert.match(l.tracks[1].check.reason, /Couldn't fix it: YouTube has nothing else/);
  // It's right: the owner's word
  const okd = ok(await api.post(`/os/api/music/lists/${listId}/tracks/${l.tracks[1].id}/ok`, {}));
  assert.deepEqual([okd.check.state, okd.check.by], ["verified", "owner"]);
});

test("Check with Shazam checks what's saved without downloading, and a song moved away by hand is left alone", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  // two songs saved while Shazam was busy (so unchecked), then one moved by hand
  writeFileSync(join(box.dir, "shazam.json"), JSON.stringify({ ...SPEC_SHAZAM, thirdSongFf: "busy", fourthSongG: "busy" }));
  ok(await api.post(`/os/api/music/lists/${listId}/tracks`, { title: "Third Song", artist: "Good Band" }));
  ok(await api.post(`/os/api/music/lists/${listId}/tracks`, { title: "Fourth Song", artist: "Good Band" }));
  ok(await api.post(`/os/api/music/lists/${listId}/start`, {}));
  let l = await until(() => listOf(listId), settled);
  const [third, fourth] = l.tracks.slice(2);
  assert.equal(third.state, "done", third.error);
  assert.equal(third.check, null, "kept unchecked while Shazam was busy");
  const moved = join(box.dir, "moved.mp3");
  renameSync(join(box.library, fourth.file), moved);
  writeFileSync(join(box.dir, "shazam.json"), JSON.stringify(SPEC_SHAZAM));
  const ytBefore = readFileSync(join(box.dir, "ytdlp.log"), "utf8").length;
  const s = ok(await api.post(`/os/api/music/lists/${listId}/check`, {}));
  assert.equal(s.checking, true);
  l = await until(() => listOf(listId), (x) => !x.checking);
  assert.equal(l.tracks[2].check.state, "verified");
  assert.equal(l.tracks[3].check.state, "moved");
  assert.equal(readFileSync(join(box.dir, "ytdlp.log"), "utf8").length, ytBefore, "nothing was downloaded");
  const sum = ok(await api.get("/os/api/music")).lists.find((x: any) => x.id === listId);
  assert.deepEqual(sum.checks, { verified: 3, look: 0, unknown: 0, moved: 1, unchecked: 0 });
  // Check again looks at a Moved song again (a NAS that was away isn't "moved"): still not there, still Moved
  ok(await api.post(`/os/api/music/lists/${listId}/check`, {}));
  l = await until(() => listOf(listId), (x) => !x.checking);
  assert.equal(l.tracks[3].check.state, "moved");
  assert.equal(l.tracks[2].check.state, "verified", "a checked song isn't checked again");
});

test("a Spotify export fills in ISRC codes on songs already on a list, and adds nothing", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const csv = "Track name,Artist name,Album,ISRC,Spotify - id\nthird song,GOOD BAND,X,USAAA2600003,1ENaPqnz1GMmQvYKd4h8nO\nNot On The List,Nobody,Y,USAAA2600777,2ENaPqnz1GMmQvYKd4h8nO\nReal Song,Good Band,The Album,USZZZ2600999,\n";
  const r = ok(await api.post("/os/api/music/import", { csv, list: listId, codesOnly: true }));
  assert.deepEqual([r.added, r.coded, r.skipped], [0, 1, 1], "one song got its codes; the one not on the list isn't added");
  const l = await listOf(listId);
  assert.equal(l.tracks.length, 4);
  assert.equal(l.tracks[2].isrc, "USAAA2600003");
  assert.equal(l.tracks[0].isrc, "USAAA2600001", "a code a song has is never changed");
  assert.equal((await api.post("/os/api/music/import", { csv, codesOnly: true })).status, 400, "codes only need a list");
  // a row with another video's link is another recording: its code never lands on a song matched only by name
  const live = ok(await api.post("/os/api/music/import", { csv: "title,artist,ISRC,link\nFourth Song,Good Band,USAAA2600444,https://youtu.be/liveTakeCcc\n", list: listId }));
  assert.deepEqual([live.added, live.coded], [1, 0]);
  assert.equal((await listOf(listId)).tracks[3].isrc, null);
  ok(await api.del(`/os/api/music/lists/${listId}/tracks/${live.list.tracks.at(-1).id}`));
  // the same Spotify track is the same song, link or not (Codex review round 2)
  const again = ok(await api.post("/os/api/music/import", { csv: "Track name,Artist name,Spotify - id\nReal Song,Good Band,4ENaPqnz1GMmQvYKd4h8nO\n", list: listId }));
  assert.deepEqual([again.added, again.doubles], [0, 1]);
  // codes that disagree with a song's own are another recording's: nothing is filled
  const first = ok(await api.post("/os/api/music/import", { csv: "title,artist,ISRC\nSecond Song,Other Band,USAAA2600002\n", list: listId, codesOnly: true }));
  assert.equal(first.coded, 1);
  const clash = ok(await api.post("/os/api/music/import", { csv: "title,artist,ISRC,Spotify ID\nSecond Song,Other Band,USQQQ2600009,3ENaPqnz1GMmQvYKd4h8nO\n", list: listId, codesOnly: true }));
  assert.equal(clash.coded, 0);
  const sec = (await listOf(listId)).tracks[1];
  assert.deepEqual([sec.isrc, sec.spotifyId], ["USAAA2600002", null]);
});

test("agents can check and fix when asked, and can't mark a song right", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  const names = (await agent("GET", "/os/api/agent/actions")).data.actions.map((x: any) => x.name);
  for (const n of ["music.check", "music.fix"]) assert.ok(names.includes(n), n);
  assert.equal((await agent("POST", `/os/api/agent/music/${listId}/check`, { again: true })).status, 200);
  await until(() => listOf(listId), (x) => !x.checking);
  assert.equal((await agent("POST", `/os/api/agent/music/${listId}/fix`, {})).status, 409, "nothing needs a look");
  const l = await listOf(listId);
  assert.equal((await agent("POST", `/os/api/music/lists/${listId}/tracks/${l.tracks[0].id}/ok`, {})).status, 403);
});
