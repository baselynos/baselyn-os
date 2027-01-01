// Music in Pages (server/pages-music.ts) against the real server: her Notion rows become the Songs database once (a seed),
// matched to Music's songs by Spotify id or by artist and title; Music's columns (Download Status, Shazam, MP3, ISRC,
// Spotify ID) are locked and refreshed on read; her own columns are hers and a sync or a second seed never changes them;
// a Music song no row has gets a row of its own.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const at = "2026-11-02T00:00:00.000Z";
const track = (id: string, x: Record<string, unknown>) => ({
  id, url: null, query: null, found: "search", videoId: null, videoTitle: null, title: "", artist: "", album: "", albumArtist: "", track: null, disc: null, year: "", genre: "",
  isrc: null, spotifyId: null, state: "done", stage: null, progress: null, error: null, file: null, duration: null, check: null, tried: [], replacing: null,
  addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at, ...x,
});
const check = (state: string, by = "shazam") => ({ state, reason: "x", by, at, heard: null, expected: null, length: null, trimmed: null, exact: false });
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.features = { pages: true, music: true }; });
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([{ id: "mlist00001", name: "Catalog", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at, tracks: [
    track("t000000001", { title: "Hello", artist: "Adele", album: "25", spotifyId: "4sPmO7WMQUAf45kwMOtONw", isrc: "GBBKS1500214", file: "Music/Adele/25/Hello.mp3", check: check("verified") }),
    track("t000000002", { title: "Despacito", artist: "Luis Fonsi", file: "Music/Luis Fonsi/Despacito.mp3", check: check("look") }),
    track("t000000003", { title: "Lost One", artist: "Nobody Yet", state: "failed", doneAt: null, error: "gone" }),
    track("t000000004", { title: "New Song", artist: "New Band", album: "Fresh", track: 2, file: "Music/New Band/Fresh/02 New Song.mp3" }),
  ] }]));
  srv = await start(box); api = client(box);
});
after(async () => { await stop(srv); });

const ok = (r: { status: number; data: any }, what = "") => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data).slice(0, 400)}`); return r.data; };
const prop = (db: any, name: string) => db.schema.props.find((p: any) => p.name === name);
const val = (db: any, row: any, name: string) => { const p = prop(db, name), v = row.values[p.id]; return p.options && typeof v === "string" ? p.options.find((o: any) => o.id === v)?.name : v; };
const SEED = [
  { no: 2, song: "Despacito", artist: "Luis Fonsi", albums: "Vida", confidence: "replace to audio", downloaded: true, spotify: "https://open.spotify.com/search/despacito" },
  { no: 1, song: "Hello", artist: "Adele", albums: "25", track: 1, confidence: "Extreme", duplicate: "No", genre: ["Pop"], spotifyId: "4sPmO7WMQUAf45kwMOtONw", youtube: "https://www.youtube.com/results?search_query=hello" },
  { no: 3, song: "Someday", artist: "Somebody", confidence: "Likely" },
];
let page: any, dbId = "";
const songs = async () => { const r = ok(await api.get(`/os/api/pages/${dbId}`)); return { db: r, rows: r.rows as any[] }; };
const row = (rows: any[], title: string) => rows.find((r) => r.title === title);

test("Bring Music into Pages: her Notion rows as the Songs database, in Song # order, matched to Music", async () => {
  const r = ok(await api.post("/os/api/pages/music", { seed: SEED }));
  page = r.page;
  dbId = page.body.find((b: any) => b.type === "dbview").db;
  assert.deepEqual([r.seeded, r.added, r.rows], [3, 2, 5], "three from the seed, and Music's two songs no row has (one didn't download) get rows of their own");
  assert.equal(page.title, "Music");
  const { db, rows } = await songs();
  assert.equal(db.title, "Songs");
  assert.deepEqual(rows.map((x) => x.title), ["1", "2", "3", "M1", "M2"], "Music's own rows never take a number her Notion might use");
  const columns = "Song # | Song | Artist | Albums | Track # | Year | Match Confidence | Download Status | Shazam | YouTube video | Downloaded | Duplicate | Duplicate of Song # | Genre | Link to Spotify | Link to YouTube | Link to lyrics | MP3 | ISRC | Spotify ID";
  assert.equal(db.schema.props.map((p: any) => p.name).join(" | "), columns);
  assert.deepEqual(prop(db, "Match Confidence").options.slice(0, 3).map((o: any) => [o.name, o.color]), [["Extreme", "pink"], ["Confirmed", "green"], ["Likely", "yellow"]]);
  // Hello: by its Spotify id
  const hello = row(rows, "1");
  assert.deepEqual([val(db, hello, "Song"), val(db, hello, "Match Confidence"), val(db, hello, "Duplicate"), val(db, hello, "Track #"), val(db, hello, "Genre")?.length], ["Hello", "Extreme", "No", 1, 1]);
  assert.deepEqual([val(db, hello, "Download Status"), val(db, hello, "Shazam"), val(db, hello, "MP3"), val(db, hello, "ISRC")], ["Downloaded", "Verified", "Music/Adele/25/Hello.mp3", "GBBKS1500214"]);
  // Despacito: by artist and title (its Notion link is a search link, no Spotify id)
  const desp = row(rows, "2");
  assert.deepEqual([val(db, desp, "Shazam"), val(db, desp, "Download Status"), val(db, desp, "Downloaded"), val(db, desp, "Match Confidence")], ["Needs a look", "Downloaded", true, "replace to audio"]);
  // Someday: on no Music list
  const some = row(rows, "3");
  assert.deepEqual([val(db, some, "Download Status"), val(db, some, "Shazam") ?? null, val(db, some, "MP3") ?? null], ["Not in Music", null, null]);
  // Lost One: on a Music list, didn't download
  assert.deepEqual([val(db, row(rows, "M1"), "Song"), val(db, row(rows, "M1"), "Download Status")], ["Lost One", "Didn't download"]);
  // New Song: Music's own row
  const fresh = row(rows, "M2");
  assert.deepEqual([val(db, fresh, "Song"), val(db, fresh, "Artist"), val(db, fresh, "Albums"), val(db, fresh, "Track #"), val(db, fresh, "Shazam")], ["New Song", "New Band", "Fresh", 2, "Not checked"]);
});

test("her columns are hers: a sync or a second seed never changes them; Music's are locked and follow Music", async () => {
  let { db, rows } = await songs();
  const hello = row(rows, "1");
  const extreme = prop(db, "Match Confidence"), shazam = prop(db, "Shazam");
  // she relabels Hello and adds her own column value
  ok(await api.patch(`/os/api/pages/${hello.id}`, { values: { [extreme.id]: extreme.options.find((o: any) => o.name === "Check match").id } }));
  // Music's columns can't be set here, and a synced row keeps its Song #
  assert.equal((await api.patch(`/os/api/pages/${hello.id}`, { values: { [shazam.id]: shazam.options[0].id } })).status, 403);
  assert.equal((await api.patch(`/os/api/pages/${hello.id}`, { title: "99" })).status, 403);
  // a newer seed: the row she changed here stays hers; one she hasn't touched catches up with Notion
  const again = ok(await api.post("/os/api/pages/music", { seed: [{ ...SEED[1], confidence: "Confirmed", song: "Changed" }, { ...SEED[2], confidence: "Extreme" }] }));
  assert.deepEqual([again.seeded, again.caught, again.added, again.page.id], [0, 1, 0, page.id]);
  // Music changes: she says Despacito is right, and the row follows on the next read
  ok(await api.post("/os/api/music/lists/mlist00001/tracks/t000000002/ok", {}));
  ({ db, rows } = await songs());
  // a Music refresh touched Despacito's row, but its columns are still the seed's: a newer seed still catches it up;
  // Hello, which she changed, stays hers even after Music refreshes it
  const later = ok(await api.post("/os/api/pages/music", { seed: [{ ...SEED[0], albums: "VIDA (Deluxe)" }, { ...SEED[1], confidence: "Likely" }] }));
  assert.deepEqual([later.caught, later.seeded], [1, 0]);
  ({ db, rows } = await songs());
  assert.deepEqual([val(db, row(rows, "1"), "Match Confidence"), val(db, row(rows, "1"), "Song")], ["Check match", "Hello"]);
  assert.equal(val(db, row(rows, "3"), "Match Confidence"), "Extreme");
  assert.equal(val(db, row(rows, "2"), "Albums"), "VIDA (Deluxe)");
  assert.equal(val(db, row(rows, "2"), "Shazam"), "You said it's right");
});

test("one row per song, kept: two lists, an untitled song, a fixed spelling, the trash, and a seed taking over Music's row (Codex review)", async () => {
  const count = async () => (await songs()).rows.length;
  const before = await count();
  // the same song on two lists (no Spotify id), and a song that's only a link so far
  const two = ok(await api.post("/os/api/music/import", { csv: "title,artist\nTwice,Same Band\n", name: "Second" }));
  ok(await api.post("/os/api/music/import", { csv: "title,artist\nTwice,Same Band\n", list: "mlist00001" }));
  ok(await api.post(`/os/api/music/lists/${two.list.id}/tracks`, { url: "https://youtu.be/abcdefghijk" }));
  let { db, rows } = await songs();
  assert.equal(rows.length, before + 2, "Twice is one row however many lists it's on; the untitled song is one row");
  for (let i = 0; i < 3; i++) assert.equal(await count(), before + 2, "and reading again never adds more");
  const twice = rows.find((r) => val(db, r, "Song") === "Twice");
  assert.match(twice.title, /^M\d+$/);
  // she fixes the spelling on a row matched by name: it keeps its song
  const desp = row(rows, "2");
  ok(await api.patch(`/os/api/pages/${desp.id}`, { values: { [prop(db, "Artist").id]: "Luis Fonsi & Daddy Yankee" } }));
  ({ db, rows } = await songs());
  assert.equal(rows.length, before + 2);
  assert.equal(val(db, row(rows, "2"), "Shazam"), "You said it's right");
  // a row in the trash stays there, and its song gets no new row
  const fresh = row(rows, "M2");
  ok(await api.del(`/os/api/pages/${fresh.id}`));
  ({ db, rows } = await songs());
  assert.equal(rows.length, before + 1);
  assert.ok(!rows.some((r) => val(db, r, "Song") === "New Song"));
  // her Notion has Twice as "12a": it takes over Music's row; a genre the database hadn't seen comes with it
  const r = ok(await api.post("/os/api/pages/music", { seed: [{ no: "12a", song: "Twice", artist: "Same Band", confidence: "Extreme", genre: ["Latin"] }, { no: "12.5", song: "Odd", artist: "Numbers" }] }));
  assert.deepEqual([r.seeded, r.caught], [1, 1]);
  ({ db, rows } = await songs());
  assert.equal(rows.length, before + 2, "12a took over Twice's row; 12.5 is a row of its own");
  const taken = row(rows, "12a");
  assert.equal(taken.id, twice.id);
  assert.deepEqual([val(db, taken, "Match Confidence"), val(db, taken, "Genre")?.length, prop(db, "Genre").options.some((o: any) => o.name === "Latin")], ["Extreme", 1, true]);
  assert.ok(row(rows, "12.5"));
});

test("a fixed spelling still finds the next copy; the trash wins over a seed; a row made by hand isn't Music's (second review)", async () => {
  let { db, rows } = await songs();
  const n0 = rows.length;
  // a song only Music has; she fixes its artist; the same song comes again on another list: still one row
  const three = ok(await api.post("/os/api/music/import", { csv: "title,artist\nSolo Run,Typo Band\n", name: "Third" }));
  ({ db, rows } = await songs());
  const solo = rows.find((r) => val(db, r, "Song") === "Solo Run");
  ok(await api.patch(`/os/api/pages/${solo.id}`, { values: { [prop(db, "Artist").id]: "Type Band" } }));
  ok(await api.post("/os/api/music/import", { csv: "title,artist\nSolo Run,Typo Band\n", list: "mlist00001" }));
  assert.equal((await songs()).rows.length, n0 + 1);
  // she trashes it; her Notion has it as 77: the trash wins
  ok(await api.del(`/os/api/pages/${solo.id}`));
  const r = ok(await api.post("/os/api/pages/music", { seed: [{ no: 77, song: "Solo Run", artist: "Typo Band" }] }));
  assert.equal(r.seeded, 0);
  ({ db, rows } = await songs());
  assert.ok(!rows.some((x) => x.title === "77"));
  // a row she makes by hand isn't kept up to date by Music, so a Music song with its name gets a row of its own
  const mine = ok(await api.post(`/os/api/pages/${dbId}/rows`, { title: "by hand", values: { [prop(db, "Song").id]: "Hand Made", [prop(db, "Artist").id]: "Me" } }));
  ok(await api.post(`/os/api/music/lists/${three.list.id}/tracks`, { title: "Hand Made", artist: "Me" }));
  ({ db, rows } = await songs());
  const hand = rows.filter((x) => val(db, x, "Song") === "Hand Made");
  assert.equal(hand.length, 2);
  assert.ok(hand.some((x) => x.id === mine.id && !val(db, x, "Download Status")) && hand.some((x) => /^M\d+$/.test(x.title) && val(db, x, "Download Status") === "Waiting to download"));
});

test("names with & still match after she edits the row (third review)", async () => {
  let { db, rows } = await songs();
  ok(await api.post("/os/api/pages/music", { seed: [{ no: 500, song: "September", artist: "Earth, Wind & Fire" }] }));
  ({ db, rows } = await songs());
  const n0 = rows.length, ewf = row(rows, "500");
  ok(await api.patch(`/os/api/pages/${ewf.id}`, { values: { [prop(db, "Match Confidence").id]: prop(db, "Match Confidence").options[0].id } }));
  ok(await api.post("/os/api/music/import", { csv: "title,artist\nSeptember,\"Earth, Wind & Fire\"\n", list: "mlist00001" }));
  ({ db, rows } = await songs());
  assert.equal(rows.length, n0, "no second September");
  assert.equal(val(db, row(rows, "500"), "Download Status"), "Waiting to download");
});

test("Music in Pages needs Music on", async () => {
  ok(await api.put("/os/api/features", { music: false }));
  assert.equal((await api.post("/os/api/pages/music", {})).status, 409);
  ok(await api.put("/os/api/features", { music: true }));
});
