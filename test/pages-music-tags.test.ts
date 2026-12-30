// Her edits on a Music Songs row go into its MP3s (server/pages-music.ts ownerUpdate): only the Music songs matched to
// that row (never another with the same title), only the shared columns she changed (Song, Artist, Albums, Track #,
// Year, Genre), each MP3 retagged and moved as an edit in Music would (every other frame and the audio kept, never over
// another MP3; a year never moves it; named "01. Title.mp3"); a seed, a sync and an agent never write into Music; a value
// an MP3 can't take is refused before it's saved; a write that fails says so, and the row keeps her value; an older Songs
// database gets the Year column once, blank. The MP3s are real ID3v2.3 files built here (no ffmpeg needed).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";
import { fieldsOf, readTag } from "../server/id3.ts";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>;
const at = "2026-11-24T00:00:00.000Z";
const track = (id: string, x: Record<string, unknown>) => ({
  id, url: null, query: null, found: "search", videoId: null, videoTitle: null, title: "", artist: "", album: "", albumArtist: "", track: null, disc: null, year: "", genre: "",
  isrc: null, spotifyId: null, state: "done", stage: null, progress: null, error: null, file: null, duration: null, check: null, tried: [], replacing: null,
  addedBy: "owner", createdAt: at, updatedAt: at, doneAt: at, ...x,
});
const verified = { state: "verified", reason: "Shazam heard it", by: "shazam", at, heard: null, expected: null, length: null, trimmed: null, exact: true };

// ── a real MP3's tag: text frames, her rating and play count, a comment, the ISRC and a cover, then the audio ──
const ss = (n: number) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const frame = (id: string, data: Buffer) => Buffer.concat([Buffer.from(id, "latin1"), u32(data.length), Buffer.alloc(2), data]);
const utf16 = (s: string) => Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(s, "utf16le")]);
const POPM = Buffer.concat([Buffer.from("kira@player\0", "latin1"), Buffer.from([255, 0, 0, 0, 42])]);
const COMM = Buffer.concat([Buffer.from([0]), Buffer.from("eng", "latin1"), Buffer.from("\0her own note", "latin1")]);
const APIC = Buffer.concat([Buffer.from([0]), Buffer.from("image/jpeg\0", "latin1"), Buffer.from([3, 0]), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 9, 8, 7, 6, 0xff, 0xd9])]);
const KEEP = ["POPM", "COMM", "APIC", "TSRC"];
function mp3(tags: Record<string, string>, salt: number, flags = 0) {
  const frames = [...Object.entries(tags).map(([id, v]) => frame(id, utf16(v))), frame("TSRC", utf16("USRC12600001")), frame("POPM", POPM), frame("COMM", COMM), frame("APIC", APIC)];
  const body = Buffer.concat([...frames, Buffer.alloc(256)]);
  const audio = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(3000, salt), Buffer.from("TAG"), Buffer.alloc(125, salt)]);
  return Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([3, 0, flags]), ss(body.length), body, audio]);
}
const lib = (rel: string) => join(box.library, rel);
const put = (rel: string, buf: Buffer) => { mkdirSync(dirname(lib(rel)), { recursive: true }); writeFileSync(lib(rel), buf); };
const read = (rel: string) => readFileSync(lib(rel));
const audioOf = (buf: Buffer) => buf.subarray(readTag(buf)!.end);
const kept = (buf: Buffer) => Object.fromEntries(KEEP.map((id) => [id, readTag(buf)!.frames.find((f) => f.id === id)?.data.toString("hex")]));

const SID = { a: "0RoninNovaKai000000001", j: "0RoninJuiceWrld0000002", s: "0SameSongShared0000003" };
const F = {
  a: "Music/Nova Kai/Ronin Tape/RØNIN.mp3", a2: "Music/Copies/Nova Kai/Ronin Tape/RØNIN.mp3", j: "Music/Juice WRLD/Singles/RØNIN.mp3",
  s: "Music/Shared Band/Same/Same Song.mp3", x: "Music/Lost Band/Gone Song.mp3", u: "Music/Odd Band/Odd Tag.mp3",
  decoy: "Music/Nova Kai/Ronin Tape/01. RØNIN.mp3",
};
const original: Record<string, Buffer> = {};

before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.features = { pages: true, music: true }; });
  original.a = mp3({ TIT2: "RØNIN", TPE1: "Nova Kai", TALB: "Ronin Tape" }, 1);
  original.a2 = mp3({ TIT2: "RØNIN", TPE1: "Nova Kai", TALB: "Ronin Tape" }, 2);
  original.j = mp3({ TIT2: "RØNIN", TPE1: "Juice WRLD", TALB: "Singles", TCON: "Hip-Hop" }, 3);
  original.s = mp3({ TIT2: "Same Song", TPE1: "Shared Band", TALB: "Same" }, 4);
  original.u = mp3({ TIT2: "Odd Tag", TPE1: "Odd Band" }, 5, 0x80); // unsynchronised: Music won't edit it
  original.decoy = mp3({ TIT2: "Another song that took the name" }, 6);
  for (const k of ["a", "a2", "j", "s", "u", "decoy"] as const) put(F[k], original[k]);
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([
    { id: "mlist00001", name: "Catalog", folder: "Music", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at, tracks: [
      track("ta00000001", { title: "RØNIN", artist: "Nova Kai", album: "Ronin Tape", spotifyId: SID.a, file: F.a, check: verified }),
      track("tj00000001", { title: "RØNIN", artist: "Juice WRLD", album: "Singles", genre: "Hip-Hop", spotifyId: SID.j, file: F.j, check: verified }),
      track("ts00000001", { title: "Same Song", artist: "Shared Band", album: "Same", spotifyId: SID.s, file: F.s }),
      track("tw00000001", { title: "Waiting Song", artist: "Slow Band", query: "Slow Band - Waiting Song", state: "waiting", doneAt: null }),
      track("tx00000001", { title: "Gone Song", artist: "Lost Band", file: F.x }),
      track("tu00000001", { title: "Odd Tag", artist: "Odd Band", file: F.u }),
    ] },
    { id: "mlist00002", name: "Copies", folder: "Music/Copies", running: false, checking: false, by: "owner", createdAt: at, updatedAt: at, tracks: [
      track("ta00000002", { title: "RØNIN", artist: "Nova Kai", album: "Ronin Tape", spotifyId: SID.a, file: F.a2 }),
      // the same MP3 as Catalog's Same Song (one file, two lists)
      track("ts00000002", { title: "Same Song", artist: "Shared Band", album: "Same", spotifyId: SID.s, file: F.s }),
    ] },
  ]));
  srv = await start(box); api = client(box);
});
after(async () => { if (srv) await stop(srv); });

const ok = (r: { status: number; data: any }, what = "") => { assert.equal(r.status, 200, `${what} ${JSON.stringify(r.data).slice(0, 600)}`); return r.data; };
const prop = (db: any, name: string) => db.schema.props.find((p: any) => p.name === name);
const val = (db: any, row: any, name: string) => row.values[prop(db, name).id];
let dbId = "";
const songs = async () => { const r = ok(await api.get(`/os/api/pages/${dbId}`)); return { db: r, rows: r.rows as any[] }; };
const rowOf = async (song: string, artist?: string) => {
  const { db, rows } = await songs();
  const r = rows.find((x) => val(db, x, "Song") === song && (artist === undefined || val(db, x, "Artist") === artist));
  assert.ok(r, `a row for ${song}`);
  return { db, row: r };
};
const set = async (rowId: string, db: any, values: Record<string, unknown>) =>
  api.patch(`/os/api/pages/${rowId}`, { values: Object.fromEntries(Object.entries(values).map(([k, v]) => [prop(db, k).id, v])) });
const listTracks = async (id: string) => ok(await api.get(`/os/api/music/lists/${id}`)).tracks as any[];
const trackOf = async (list: string, id: string) => (await listTracks(list)).find((t) => t.id === id);

test("a seed and a sync never write into Music", async () => {
  const r = ok(await api.post("/os/api/pages/music", { seed: [
    { no: 1, song: "RØNIN", artist: "Nova Kai", albums: "Notion Album", track: 7, genre: ["Hip-Hop", "Trap"], spotifyId: SID.a },
    { no: 2, song: "RØNIN", artist: "Juice WRLD", spotifyId: SID.j },
    { no: 3, song: "Someday", artist: "Nobody" },
  ] }));
  dbId = r.page.body.find((b: any) => b.type === "dbview").db;
  const { db, row } = await rowOf("RØNIN", "Nova Kai");
  assert.deepEqual([row.title, val(db, row, "Track #"), val(db, row, "Albums")], ["1", 7, "Notion Album"]);
  for (const k of ["a", "a2", "j", "s"] as const) assert.deepEqual(read(F[k]), original[k], `${k}: untouched by the seed and the sync`);
  const a = await trackOf("mlist00001", "ta00000001");
  assert.deepEqual([a.track, a.album, a.genre, a.file], [null, "Ronin Tape", "", F.a]);
});

test("Track # 1 on RØNIN by Nova Kai: both of its MP3s retagged and renamed; the Juice WRLD RØNIN and every other tag untouched", async () => {
  const { db, row } = await rowOf("RØNIN", "Nova Kai");
  const r = ok(await set(row.id, db, { "Track #": 1 }));
  assert.equal(r.music.message, null);
  assert.deepEqual(r.music.saved.map((e: any) => e.track).sort(), ["ta00000001", "ta00000002"]);
  assert.equal(r.music.failed.length, 0);
  // Catalog's copy: Kira's "01. RØNIN.mp3", which is another MP3 already, so it's never written over
  const a = await trackOf("mlist00001", "ta00000001");
  assert.equal(a.file, "Music/Nova Kai/Ronin Tape/01. RØNIN (2).mp3");
  assert.deepEqual(read(F.decoy), original.decoy, "the MP3 that had the name is as it was");
  assert.ok(!existsSync(lib(F.a)), "moved, not copied");
  const buf = read(a.file);
  assert.deepEqual(fieldsOf(buf), { ...fieldsOf(original.a), track: "1" }, "only TRCK changed: not her Notion album, not her genres");
  assert.deepEqual(kept(buf), kept(original.a), "rating, play count, comment, ISRC and cover byte for byte");
  assert.deepEqual(audioOf(buf), audioOf(original.a), "the audio isn't converted");
  assert.deepEqual([a.track, a.album, a.genre, a.check?.state, a.check?.by], [1, "Ronin Tape", "", "verified", "shazam"], "Shazam's word on it stays");
  // the copy on the other list: the same row, so the same edit
  const a2 = await trackOf("mlist00002", "ta00000002");
  assert.equal(a2.file, "Music/Copies/Nova Kai/Ronin Tape/01. RØNIN.mp3");
  assert.equal(fieldsOf(read(a2.file)).track, "1");
  // the other RØNIN: another row, never written
  assert.deepEqual(read(F.j), original.j);
  const j = await trackOf("mlist00001", "tj00000001");
  assert.deepEqual([j.track, j.file, j.updatedAt], [null, F.j, at]);
  // the row: her values as she left them, the MP3 column where the file is now, and the rev it answered with is current
  const now = await rowOf("RØNIN", "Nova Kai");
  assert.deepEqual([val(now.db, now.row, "Track #"), val(now.db, now.row, "Albums")], [1, "Notion Album"]);
  assert.equal(val(now.db, now.row, "MP3"), a.file);
  assert.equal(r.rev, ok(await api.get(`/os/api/pages/${row.id}`)).rev);
});

test("set again: Track # puts right a number that drifted; other columns sent back unchanged aren't pushed", async () => {
  const { db, row } = await rowOf("RØNIN", "Nova Kai");
  const before = { a: read((await trackOf("mlist00001", "ta00000001")).file), a2: read((await trackOf("mlist00002", "ta00000002")).file) };
  // the same number again, nothing drifted: nothing is written
  ok(await set(row.id, db, { "Track #": 1 }));
  assert.deepEqual(read((await trackOf("mlist00001", "ta00000001")).file), before.a);
  // her Notion album sent back as it is (a cell opened and left): no Music write at all
  const same = ok(await set(row.id, db, { Albums: "Notion Album" }));
  assert.equal(same.music, undefined);
  assert.equal(fieldsOf(read((await trackOf("mlist00001", "ta00000001")).file)).album, "Ronin Tape");
  // a column that isn't a tag: no Music write
  assert.equal(ok(await set(row.id, db, { "Match Confidence": prop(db, "Match Confidence").options[0].id })).music, undefined);
  // Catalog's copy drifts (changed in Music); Pages still says 1, and entering 1 again puts it right
  ok(await api.patch("/os/api/music/lists/mlist00001/tracks/ta00000001", { track: 3 }));
  assert.match((await trackOf("mlist00001", "ta00000001")).file, /\/03\. RØNIN\.mp3$/);
  const r = ok(await set(row.id, db, { "Track #": 1 }));
  assert.equal(r.music.message, null);
  const a = await trackOf("mlist00001", "ta00000001");
  assert.deepEqual([a.track, a.file, fieldsOf(read(a.file)).track], [1, "Music/Nova Kai/Ronin Tape/01. RØNIN (2).mp3", "1"]);
  assert.deepEqual(kept(read(a.file)), kept(original.a));
  assert.deepEqual(read((await trackOf("mlist00002", "ta00000002")).file), before.a2, "the copy that hadn't drifted isn't written");
  assert.deepEqual(read(F.j), original.j);
});

test("Year goes into the MP3's year tag and never moves or renames it; set again it puts right a year that drifted; a year an MP3 can't take is refused", async () => {
  const { db, row } = await rowOf("RØNIN", "Nova Kai");
  const yr = prop(db, "Year");
  assert.deepEqual([yr.type, yr.locked ?? false], ["number", false], "hers to change");
  const names = db.schema.props.map((p: any) => p.name);
  assert.equal(names[names.indexOf("Track #") + 1], "Year");
  const files = { a: (await trackOf("mlist00001", "ta00000001")).file, a2: (await trackOf("mlist00002", "ta00000002")).file };
  const dirs = { a: readdirSync(lib("Music/Nova Kai/Ronin Tape")), a2: readdirSync(lib("Music/Copies/Nova Kai/Ronin Tape")) };
  const was = { a: read(files.a), a2: read(files.a2) };
  const r = ok(await set(row.id, db, { Year: 2015 }));
  assert.equal(r.music.message, null);
  assert.deepEqual(r.music.saved.map((e: any) => e.track).sort(), ["ta00000001", "ta00000002"]);
  for (const k of ["a", "a2"] as const) {
    const t = await trackOf(k === "a" ? "mlist00001" : "mlist00002", k === "a" ? "ta00000001" : "ta00000002");
    assert.deepEqual([t.year, t.track, t.file], ["2015", 1, files[k]], `${k}: the year, and the file where and as it was named`);
    const buf = read(files[k]);
    assert.deepEqual(fieldsOf(buf), { ...fieldsOf(was[k]), year: "2015" }, `${k}: only the year changed`);
    assert.deepEqual(kept(buf), kept(was[k]));
    assert.deepEqual(audioOf(buf), audioOf(was[k]));
  }
  assert.deepEqual([readdirSync(lib("Music/Nova Kai/Ronin Tape")), readdirSync(lib("Music/Copies/Nova Kai/Ronin Tape"))], [dirs.a, dirs.a2], "nothing renamed, moved or left behind");
  assert.deepEqual(read(F.j), original.j, "the other RØNIN isn't written");
  assert.equal(val(db, ok(await api.get(`/os/api/pages/${row.id}`)), "Year"), 2015);
  // the same year again, nothing drifted: nothing is written
  const tagged = { a: read(files.a), a2: read(files.a2) };
  assert.equal(ok(await set(row.id, db, { Year: 2015 })).music.message, null);
  assert.deepEqual([read(files.a), read(files.a2)], [tagged.a, tagged.a2]);
  // years an MP3 can't take: refused before anything is saved, the year it had kept
  for (const v of [15, 1700, 2015.5, 10000, -2015, "nineteen"]) {
    const no = await set(row.id, db, { Year: v });
    assert.equal(no.status, 400, `Year = ${v}`);
    assert.match(no.data.error, /four-digit year/);
  }
  assert.equal(val(db, ok(await api.get(`/os/api/pages/${row.id}`)), "Year"), 2015);
  assert.deepEqual([read(files.a), read(files.a2)], [tagged.a, tagged.a2]);
  assert.equal((await trackOf("mlist00001", "ta00000001")).year, "2015");
  // Catalog's copy drifts (changed in Music); Pages still says 2015, and entering it again puts it right, in place
  ok(await api.patch("/os/api/music/lists/mlist00001/tracks/ta00000001", { year: "2001" }));
  assert.equal(fieldsOf(read(files.a)).year, "2001");
  const again = ok(await set(row.id, db, { Year: 2015 }));
  assert.equal(again.music.message, null);
  const a = await trackOf("mlist00001", "ta00000001");
  assert.deepEqual([a.year, a.file, fieldsOf(read(a.file)).year], ["2015", files.a, "2015"]);
  assert.deepEqual(read(files.a2), tagged.a2, "the copy that hadn't drifted isn't written");
  // emptied: the year tag goes, the file stays where it is
  ok(await set(row.id, db, { Year: null }));
  assert.deepEqual([(await trackOf("mlist00001", "ta00000001")).year, fieldsOf(read(files.a)).year, fieldsOf(read(files.a2)).year], ["", "", ""]);
  assert.deepEqual(readdirSync(lib("Music/Nova Kai/Ronin Tape")), dirs.a);
});

test("Song, Artist, Albums and Genre go in too; a song not downloaded yet takes them for when it is", async () => {
  const w = await rowOf("Waiting Song");
  const r = ok(await set(w.row.id, w.db, { Albums: "Later <b>&amp;</b> Sooner", Artist: "Slower  Band " }));
  assert.equal(r.music.saved.length, 1);
  const t = await trackOf("mlist00001", "tw00000001");
  assert.deepEqual([t.album, t.artist, t.query, t.file], ["Later & Sooner", "Slower Band", "Slower Band - Waiting Song", null], "plain text, as Music cleans it");
  // genres by name, onto one MP3 that two lists share: written once, both entries follow
  const s = await rowOf("Same Song");
  const trap = prop(s.db, "Genre").options.find((o: any) => o.name === "Trap").id, hip = prop(s.db, "Genre").options.find((o: any) => o.name === "Hip-Hop").id;
  const g = ok(await set(s.row.id, s.db, { Genre: [hip, trap] }));
  assert.deepEqual([g.music.saved.length, g.music.failed.length], [2, 0]);
  assert.equal(fieldsOf(read(F.s)).genre, "Hip-Hop; Trap");
  assert.deepEqual([(await trackOf("mlist00001", "ts00000001")).genre, (await trackOf("mlist00002", "ts00000002")).genre], ["Hip-Hop; Trap", "Hip-Hop; Trap"]);
});

test("one MP3 on two lists: a change that moves it moves it once, and the other entry says it wasn't followed", async () => {
  const s = await rowOf("Same Song");
  const r = ok(await set(s.row.id, s.db, { "Track #": 2 }));
  assert.deepEqual([r.music.saved.length, r.music.failed.length], [1, 1]);
  assert.match(r.music.failed[0].error, /same file as another of this row's songs/);
  assert.match(r.music.message, /^Saved here, but not in Music: “Same Song” \(Copies\)/);
  assert.deepEqual(readdirSync(lib("Music/Shared Band/Same")), ["02. Same Song.mp3"], "moved once, no copy, nothing left behind");
  assert.deepEqual(audioOf(read("Music/Shared Band/Same/02. Same Song.mp3")), audioOf(original.s));
  assert.equal((await trackOf("mlist00001", "ts00000001")).file, "Music/Shared Band/Same/02. Same Song.mp3");
  assert.deepEqual([(await trackOf("mlist00002", "ts00000002")).file, (await trackOf("mlist00002", "ts00000002")).track], [F.s, null]);
});

test("what didn't reach the MP3 says so; what an MP3 can't take is refused before it's saved; an unlinked row saves anything", async () => {
  // its MP3 isn't there: Pages keeps her value, Music's entry stays as it was, and the answer says why
  const x = await rowOf("Gone Song");
  const r = ok(await set(x.row.id, x.db, { Artist: "Found Band" }));
  assert.equal(r.music.saved.length, 0);
  assert.match(r.music.failed[0].error, /isn't at Music\/Lost Band\/Gone Song\.mp3 any more/);
  assert.match(r.music.message, /^Saved here, but not in Music: “Gone Song” \(Catalog\)/);
  assert.match(r.music.message, /Set it again here to try again\.$/);
  assert.equal(val(x.db, r, "Artist"), "Found Band");
  assert.equal((await trackOf("mlist00001", "tx00000001")).artist, "Lost Band");
  // the MP3 is back: the same value set again goes in this time (it didn't before), and after that it's an ordinary resave
  put(F.x, mp3({ TIT2: "Gone Song", TPE1: "Lost Band" }, 7));
  const again = ok(await set(x.row.id, x.db, { Artist: "Found Band" }));
  assert.deepEqual([again.music?.saved.length, again.music?.message], [1, null]);
  const gx = await trackOf("mlist00001", "tx00000001");
  assert.deepEqual([gx.artist, gx.file, fieldsOf(read(gx.file)).artist], ["Found Band", "Music/Found Band/Gone Song.mp3", "Found Band"]);
  assert.equal(ok(await set(x.row.id, x.db, { Artist: "Found Band" })).music, undefined);
  // a tag Music won't edit (unsynchronised): refused, the file byte for byte as it was
  const u = await rowOf("Odd Tag");
  const bad = ok(await set(u.row.id, u.db, { "Track #": 5 }));
  assert.match(bad.music.message, /unsynchronisation/);
  assert.deepEqual(read(F.u), original.u);
  assert.equal((await trackOf("mlist00001", "tu00000001")).track, null);
  // values an MP3 can't hold: nothing saved, nothing written
  const a = await rowOf("RØNIN", "Nova Kai");
  const file = (await trackOf("mlist00001", "ta00000001")).file, bytes = read(file);
  for (const [k, v, why] of [["Track #", 1.5, /whole number from 1 to 999/], ["Track #", 0, /whole number/], ["Track #", 1000, /whole number/], ["Song", "", /can't be empty/], ["Song", null, /can't be empty/], ["Artist", "x".repeat(201), /up to 200 characters/]] as const) {
    const no = await set(a.row.id, a.db, { [k]: v });
    assert.equal(no.status, 400, `${k} = ${String(v).slice(0, 10)}`);
    assert.match(no.data.error, why);
  }
  const still = await rowOf("RØNIN", "Nova Kai");
  assert.deepEqual([val(still.db, still.row, "Track #"), val(still.db, still.row, "Song")], [1, "RØNIN"]);
  assert.deepEqual(read(file), bytes);
  // a row with no Music song saves what Pages takes, as ever
  const some = await rowOf("Someday");
  const free = ok(await set(some.row.id, some.db, { "Track #": 1.5, Song: "" }));
  assert.equal(free.music, undefined);
  assert.equal(val(some.db, free, "Track #"), 1.5);
  // an agent can't edit her rows at all, so never her MP3s
  const agent = await fetch(`${box.base}/os/api/agent/pages/${a.row.id}`, { method: "PATCH", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ values: { "Track #": 9 } }) });
  assert.notEqual(agent.status, 200);
  assert.deepEqual(read(file), bytes);
});

test("after a restart: Music, the MP3 and the row all still agree", async () => {
  await stop(srv);
  srv = await start(box); api = client(box);
  const a = await trackOf("mlist00001", "ta00000001");
  assert.deepEqual([a.track, a.file, fieldsOf(read(a.file)).track], [1, "Music/Nova Kai/Ronin Tape/01. RØNIN (2).mp3", "1"]);
  const { db, row } = await rowOf("RØNIN", "Nova Kai");
  assert.deepEqual([val(db, row, "Track #"), val(db, row, "MP3")], [1, a.file]);
  // and the match is the kept one: the next edit still reaches only Nova Kai's songs
  const r = ok(await set(row.id, db, { Genre: [prop(db, "Genre").options.find((o: any) => o.name === "Trap").id] }));
  assert.deepEqual(r.music.saved.map((e: any) => e.track).sort(), ["ta00000001", "ta00000002"]);
  assert.equal(fieldsOf(read(a.file)).genre, "Trap");
  assert.deepEqual(read(F.j), original.j);
});

test("a Songs database made before the Year column gets it once, after Track #, blank; never beside a Year of her own; nothing else changes", async () => {
  const { db, row } = await rowOf("RØNIN", "Nova Kai");
  const yearId = prop(db, "Year").id, songId = prop(db, "Song").id;
  const files = [(await trackOf("mlist00001", "ta00000001")).file, (await trackOf("mlist00002", "ta00000002")).file, F.j];
  const bytes = files.map((f) => read(f));
  const tracksWere = JSON.stringify(await listTracks("mlist00001"));
  const edit = (fn: (schema: any, pdb: DatabaseSync) => void) => {
    const pdb = new DatabaseSync(join(box.dir, "data", "pages.sqlite"));
    try {
      const schema = JSON.parse((pdb.prepare("select schema from pages where id = ?").get(dbId) as { schema: string }).schema);
      fn(schema, pdb);
      pdb.prepare("update pages set schema = ? where id = ?").run(JSON.stringify(schema), dbId);
    } finally { pdb.close(); }
  };
  // as a database (and a data/pages-music.json) from before Year: no Year column and no record of one, a view of her own,
  // and a Year column she made herself, with a value in it
  await stop(srv);
  edit((schema, pdb) => {
    schema.props = schema.props.filter((p: any) => p.id !== yearId);
    schema.props.push({ id: "heryear00000", name: "Year", type: "text" });
    schema.views.push({ id: "mskimview000", name: "Kira's", type: "table", widths: { [songId]: 300 } });
    const vals = JSON.parse((pdb.prepare("select vals from pages where id = ?").get(row.id) as { vals: string }).vals);
    delete vals[yearId]; vals.heryear00000 = "summer '15";
    pdb.prepare("update pages set vals = ? where id = ?").run(JSON.stringify(vals), row.id);
  });
  const stateFile = join(box.dir, "data", "pages-music.json");
  const st = JSON.parse(readFileSync(stateFile, "utf8"));
  delete st.cols;
  writeFileSync(stateFile, JSON.stringify(st));
  srv = await start(box); api = client(box);
  let s = await songs();
  assert.deepEqual(s.db.schema.props.filter((p: any) => p.name === "Year").map((p: any) => [p.id, p.type]), [["heryear00000", "text"]], "hers, and no second Year beside it");
  assert.equal(s.rows.find((x) => x.id === row.id).values.heryear00000, "summer '15");
  // hers isn't the MP3's year: saved in Pages only
  assert.equal(ok(await api.patch(`/os/api/pages/${row.id}`, { values: { heryear00000: "2016?" } })).music, undefined);
  // she renames hers: the database's own Year comes in on the next read, after Track #, blank, hers kept as it was
  await stop(srv);
  edit((schema) => { schema.props.find((p: any) => p.id === "heryear00000").name = "Released"; });
  srv = await start(box); api = client(box);
  s = await songs();
  const names = s.db.schema.props.map((p: any) => p.name);
  assert.equal(names.filter((n: string) => n === "Year").length, 1);
  assert.equal(names[names.indexOf("Track #") + 1], "Year");
  assert.deepEqual([prop(s.db, "Year").id, prop(s.db, "Year").type, prop(s.db, "Year").format, prop(s.db, "Year").locked ?? false], [yearId, "number", "ungrouped", false]);
  assert.ok(s.db.schema.views.some((v: any) => v.id === "mskimview000" && v.widths?.[songId] === 300), "her view as she left it");
  const r = s.rows.find((x) => x.id === row.id);
  assert.equal(val(s.db, r, "Year") ?? null, null, "every row starts blank");
  assert.deepEqual([val(s.db, r, "Track #"), val(s.db, r, "Albums"), val(s.db, r, "Released")], [1, "Notion Album", "2016?"]);
  assert.ok(s.rows.every((x) => (val(s.db, x, "Year") ?? null) === null), "nothing filled in");
  files.forEach((f, i) => assert.deepEqual(read(f), bytes[i], `${f}: not written by the new column`));
  assert.equal(JSON.stringify(await listTracks("mlist00001")), tracksWere, "Music's entries as they were");
  // given once: deleted by her, it isn't put back
  await stop(srv);
  edit((schema) => { schema.props = schema.props.filter((p: any) => p.id !== yearId); });
  srv = await start(box); api = client(box);
  s = await songs();
  assert.equal(s.db.schema.props.some((p: any) => p.name === "Year"), false);
});
