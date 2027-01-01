// A song's row, changed in Pages, and the MP3 behind it (server/songs-write-back.ts), over a real server and a made-up
// Library of six songs on two lists. Each test starts where the one before it left off.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fieldsOf, readTag, setText, type TextFields } from "../server/id3.ts";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

// ── the Library ──
const size = (n: number, bits: number) => Buffer.from([3, 2, 1, 0].map((i) => (n >> (bits * i)) & ((1 << bits) - 1)));
const frame = (id: string, body: Buffer) => Buffer.concat([Buffer.from(id), size(body.length, 8), Buffer.alloc(2), body]);
/** What another player wrote in it, which has to come through every change: a rating, a note, a picture. */
const THEIRS = { POPM: Buffer.from("player\0\xc4\0\0\0\x11", "latin1"), COMM: Buffer.from("\0engnote\0for the drive home", "latin1"), APIC: Buffer.from("\0image/jpeg\0\x03\0\xff\xd8\xff\xdb picture \xff\xd9", "latin1") };
function mp3(words: TextFields, sound: number, flags = 0) {
  const frames = Buffer.concat(Object.entries(THEIRS).map(([id, body]) => frame(id, body)));
  const plain = (f: number) => Buffer.concat([Buffer.from("ID3\x03\0"), Buffer.from([f]), size(frames.length, 7), frames, ...[1, 2, 3, 4].flatMap(() => [Buffer.from([0xff, 0xfb, 0xb0, 0x40]), Buffer.alloc(622, sound)])]);
  return flags ? plain(flags) : setText(plain(0), words);
}
const ROAD = "Music/Harbor Lights/Northbound", COPY = "Music/For the Car/Harbor Lights/Northbound";
const FILES: Record<string, Buffer> = {
  [`${ROAD}/Signal.mp3`]: mp3({ title: "Signal", artist: "Harbor Lights", album: "Northbound" }, 1),
  [`${COPY}/Signal.mp3`]: mp3({ title: "Signal", artist: "Harbor Lights", album: "Northbound" }, 2),
  [`${ROAD}/04. Signal.mp3`]: mp3({ title: "Somebody else's file" }, 3), // in the way of the name it will want
  "Music/Quill/Singles/Signal.mp3": mp3({ title: "Signal", artist: "Quill", album: "Singles", genre: "Folk" }, 4),
  "Music/Twin Stars/Duet/Both Sides.mp3": mp3({ title: "Both Sides", artist: "Twin Stars", album: "Duet" }, 5),
  "Music/Old Tape/Scrambled.mp3": mp3({}, 6, 0x80), // a tag Music doesn't edit
};
const [SIGNAL, CAR, TAKEN, OTHER, TWIN, SCRAMBLED] = Object.keys(FILES), LOST = "Music/Nobody Home/Lost Song.mp3";

let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, songsDb = "";
const inLibrary = (rel: string) => join(box.library, rel), bytes = (rel: string) => readFileSync(inLibrary(rel));
const put = (rel: string, b: Buffer) => { mkdirSync(dirname(inLibrary(rel)), { recursive: true }); writeFileSync(inLibrary(rel), b); };
const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 500)); return r.data; };
const again = async (between?: () => void) => { await stop(srv); between?.(); srv = await start(box); api = client(box); };

const day = "2026-12-01T08:00:00.000Z";
const song = (id: string, title: string, artist: string, more: object) => ({ id, title, artist, album: "", state: "done", addedBy: "owner", createdAt: day, updatedAt: day, tried: [], ...more });
before(async () => {
  box = await sandbox();
  configure(box, (c) => { c.features = { music: true, pages: true }; });
  for (const [rel, b] of Object.entries(FILES)) put(rel, b);
  const list = (id: string, name: string, folder: string, tracks: object[]) => ({ id, name, folder, tracks, by: "owner", createdAt: day, updatedAt: day });
  mkdirSync(join(box.dir, "data"), { recursive: true });
  writeFileSync(join(box.dir, "data", "music.json"), JSON.stringify([
    list("everything", "Everything", "Music", [
      song("signal0001", "Signal", "Harbor Lights", { album: "Northbound", file: SIGNAL, spotifyId: "4SignalHarborLights000", check: { state: "verified", by: "shazam", reason: "heard", at: day } }),
      song("signal0002", "Signal", "Quill", { album: "Singles", genre: "Folk", file: OTHER }),
      song("bothsides1", "Both Sides", "Twin Stars", { album: "Duet", file: TWIN }),
      song("scrambled1", "Scrambled", "Old Tape", { file: SCRAMBLED }),
      song("lostsong01", "Lost Song", "Nobody Home", { file: LOST }),
      song("notyet0001", "Not Yet", "Slow Coach", { query: "Slow Coach - Not Yet", state: "waiting" }),
    ]),
    list("forthecar1", "For the Car", "Music/For the Car", [
      song("signalcar1", "Signal", "Harbor Lights", { album: "Northbound", file: CAR, spotifyId: "4SignalHarborLights000" }),
      song("bothcar001", "Both Sides", "Twin Stars", { album: "Duet", file: TWIN }), // the very file of the other list
    ]),
  ]));
  srv = await start(box); api = client(box);
});
after(async () => { if (srv) await stop(srv); });

// ── what the owner does and sees ──
type Look = { id: string; cell: (column: string) => any; column: (name: string) => any; columns: any[]; rev: number };
const column = (db: any, name: string) => db.schema.props.find((p: any) => p.name === name);
async function look(title: string, artist?: string): Promise<Look> {
  const db = ok(await api.get(`/os/api/pages/${songsDb}`));
  const row = db.rows.find((r: any) => r.values[column(db, "Song").id] === title && (!artist || r.values[column(db, "Artist").id] === artist));
  assert.ok(row, `no row for ${title}`);
  return { id: row.id, rev: row.rev, columns: db.schema.props, column: (n) => column(db, n), cell: (n) => row.values[column(db, n).id] ?? null };
}
const send = (r: Look, cells: Record<string, unknown>) => api.patch(`/os/api/pages/${r.id}`, { values: Object.fromEntries(Object.entries(cells).map(([n, v]) => [r.column(n).id, v])) });
const type = async (r: Look, cells: Record<string, unknown>) => ok(await send(r, cells)).music as { saved: any[]; missed: any[]; message: string | null } | undefined;
const inMusic = async (list: string, id: string) => ok(await api.get(`/os/api/music/lists/${list}`)).tracks.find((t: any) => t.id === id);
const signal = async () => [await inMusic("everything", "signal0001"), await inMusic("forthecar1", "signalcar1")];
/** Only these words changed in it; what the other player wrote and the sound are what they were. */
function onlyChanged(now: Buffer, was: Buffer, words: TextFields) {
  assert.deepEqual(fieldsOf(now), { ...fieldsOf(was), ...words });
  const a = readTag(now)!, b = readTag(was)!;
  for (const id of Object.keys(THEIRS)) assert.deepEqual(a.frames.find((f) => f.id === id)?.data, b.frames.find((f) => f.id === id)?.data, id);
  assert.ok(now.subarray(a.end).equals(was.subarray(b.end)), "the sound");
}

test("bringing songs in and keeping them in step only reads Music", async () => {
  const made = ok(await api.post("/os/api/pages/music", { seed: [
    { no: 1, song: "Signal", artist: "Harbor Lights", albums: "Northbound (Deluxe)", track: 9, genre: ["Rock", "Live"], spotifyId: "4SignalHarborLights000" },
    { no: 2, song: "Never Owned", artist: "Passing By" },
  ] }));
  songsDb = made.page.body.find((b: any) => b.type === "dbview").db;
  const r = await look("Signal", "Harbor Lights");
  assert.deepEqual([r.cell("Albums"), r.cell("Track #")], ["Northbound (Deluxe)", 9], "the row has what it was brought in with");
  for (const [rel, b] of Object.entries(FILES)) assert.ok(bytes(rel).equals(b), rel);
  const [t] = await signal();
  assert.deepEqual([t.album, t.track ?? null], ["Northbound", null]);
});

test("a track number goes into every copy of that song, which is then named by it, and into nothing else", async () => {
  const r = await look("Signal", "Harbor Lights"), went = await type(r, { "Track #": 4 });
  assert.deepEqual([went!.message, went!.missed, went!.saved.map((x) => x.track).sort()], [null, [], ["signal0001", "signalcar1"]]);
  const [t, car] = await signal();
  assert.deepEqual([t.file, car.file], [`${ROAD}/04. Signal (2).mp3`, `${COPY}/04. Signal.mp3`], "beside the file that had the name already, and where the name was free");
  assert.ok(bytes(TAKEN).equals(FILES[TAKEN]));
  assert.ok(!existsSync(inLibrary(SIGNAL)) && !existsSync(inLibrary(CAR)), "moved, no second copy");
  onlyChanged(bytes(t.file), FILES[SIGNAL], { track: "4" }); // not the row's own album and genres, which weren't what changed
  onlyChanged(bytes(car.file), FILES[CAR], { track: "4" });
  assert.deepEqual([t.track, t.album, t.check.state, t.check.by], [4, "Northbound", "verified", "shazam"]);
  const other = await inMusic("everything", "signal0002");
  assert.deepEqual([other.updatedAt, bytes(OTHER).equals(FILES[OTHER])], [day, true], "another artist's Signal");
  const now = await look("Signal", "Harbor Lights");
  assert.deepEqual([now.cell("MP3"), now.cell("Track #"), now.cell("Albums")], [t.file, 4, "Northbound (Deluxe)"], "the row says where it is now");
});

test("a cell left as it was writes nothing; a number entered again puts right an MP3 that went its own way", async () => {
  const r = await look("Signal", "Harbor Lights"), was = (await signal()).map((t) => bytes(t.file));
  assert.equal(await type(r, { Albums: "Northbound (Deluxe)" }), undefined);
  assert.equal(await type(r, { "Match Confidence": r.column("Match Confidence").options[1].id }), undefined, "not something an MP3 has");
  assert.equal((await type(r, { "Track #": 4 }))!.message, null);
  (await signal()).forEach((t, i) => assert.ok(bytes(t.file).equals(was[i])));
  ok(await api.patch("/os/api/music/lists/everything/tracks/signal0001", { track: 12 })); // changed in Music: the row still says 4
  assert.equal((await signal())[0].file, `${ROAD}/12. Signal.mp3`);
  assert.equal((await type(r, { "Track #": 4 }))!.message, null);
  const [t, car] = await signal();
  assert.deepEqual([t.track, t.file], [4, `${ROAD}/04. Signal (2).mp3`]);
  onlyChanged(bytes(t.file), FILES[SIGNAL], { track: "4" });
  assert.ok(bytes(car.file).equals(was[1]), "the copy that was right isn't written again");
});

test("a year goes in and comes out without moving the file, and what isn't a year is turned down before anything is saved", async () => {
  const r = await look("Signal", "Harbor Lights"), places = (await signal()).map((t) => t.file), names = [ROAD, COPY].map((d) => readdirSync(inLibrary(d)));
  assert.deepEqual([r.column("Year").type, !!r.column("Year").locked, r.columns.findIndex((p) => p.name === "Year") - r.columns.findIndex((p) => p.name === "Track #")], ["number", false, 1]);
  assert.equal((await type(r, { Year: 1999 }))!.saved.length, 2);
  onlyChanged(bytes(places[0]), FILES[SIGNAL], { track: "4", year: "1999" });
  onlyChanged(bytes(places[1]), FILES[CAR], { track: "4", year: "1999" });
  for (const not of [99, 1799, 2100, 1999.5, "last summer", true]) {
    const no = await send(r, { Year: not });
    assert.equal(no.status, 400, String(not));
    assert.equal(no.data.error, "Year goes into the MP3, so it has to be a year from 1800 to 2099, or empty.");
  }
  assert.equal((await look("Signal", "Harbor Lights")).cell("Year"), 1999);
  assert.deepEqual((await signal()).map((t) => [t.year, t.file]), places.map((f) => ["1999", f]));
  await type(r, { Year: null });
  assert.deepEqual([...(await signal()).map((t) => t.year), ...places.map((f) => fieldsOf(bytes(f)).year)], ["", "", "", ""]);
  assert.deepEqual([ROAD, COPY].map((d) => readdirSync(inLibrary(d))), names);
});

test("names and genres go in as plain words; a song still to be downloaded takes them for later", async () => {
  const went = await type(await look("Not Yet"), { Artist: " Slow   Coach &amp; <i>Sons</i>", Albums: "Any Day Now" });
  assert.deepEqual([went!.message, went!.saved.length], [null, 1]);
  const t = await inMusic("everything", "notyet0001");
  assert.deepEqual([t.artist, t.album, t.query, t.state, t.file ?? null], ["Slow Coach & Sons", "Any Day Now", "Slow Coach & Sons - Not Yet", "waiting", null]);
  // one file on two lists: written for the first, and both lists say so
  const r = await look("Both Sides"), id = (n: string) => r.column("Genre").options.find((o: any) => o.name === n).id;
  assert.deepEqual((await type(r, { Genre: [id("Rock"), id("Live")] }))!.missed, []);
  onlyChanged(bytes(TWIN), FILES[TWIN], { genre: "Rock; Live" });
  assert.deepEqual([(await inMusic("everything", "bothsides1")).genre, (await inMusic("forthecar1", "bothcar001")).genre], ["Rock; Live", "Rock; Live"]);
});

test("one file on two lists is moved once, and the list left behind is named", async () => {
  const went = await type(await look("Both Sides"), { "Track #": 7 });
  assert.deepEqual([went!.saved.map((x) => x.list), went!.missed.map((x) => x.list)], [["Everything"], ["For the Car"]]);
  assert.match(went!.message!, /^Saved here, but the MP3 didn't get it\. “Both Sides” \(For the Car\): it shares its MP3 with a song that just moved it to match\./);
  assert.deepEqual(readdirSync(inLibrary(dirname(TWIN))), ["07. Both Sides.mp3"]);
  assert.equal((await inMusic("forthecar1", "bothcar001")).file, TWIN, "its entry is as it was, not pointed at a guess");
});

test("an MP3 that couldn't be written: the row keeps what was typed, says so, and entering it again gets it there", async () => {
  const r = await look("Lost Song"), went = await type(r, { Artist: "Somebody Home" });
  assert.deepEqual([went!.saved, went!.missed.length], [[], 1]);
  assert.match(went!.message!, /“Lost Song” \(Everything\): .*Nobody Home\/Lost Song\.mp3.*\. Enter it again to try again\.$/);
  assert.equal((await look("Lost Song")).cell("Artist"), "Somebody Home");
  assert.equal((await inMusic("everything", "lostsong01")).artist, "Nobody Home");
  await again(); // what it's owed isn't forgotten by a restart
  put(LOST, mp3({ title: "Lost Song", artist: "Nobody Home" }, 7));
  assert.deepEqual(await type(r, { Artist: "Somebody Home" }), { saved: [{ list: "Everything", track: "lostsong01", title: "Lost Song" }], missed: [], message: null });
  assert.equal(fieldsOf(bytes("Music/Somebody Home/Lost Song.mp3")).artist, "Somebody Home");
  assert.equal(await type(r, { Artist: "Somebody Home" }), undefined, "and after that there's nothing left to send");
  // a tag Music can't edit truthfully
  const odd = await type(await look("Scrambled"), { "Track #": 3 });
  assert.equal(odd!.missed.length, 1);
  assert.ok(bytes(SCRAMBLED).equals(FILES[SCRAMBLED]));
  assert.equal((await inMusic("everything", "scrambled1")).track ?? null, null);
});

test("what an MP3 has no room for isn't saved at all, a song that isn't in Music takes anything, and an agent never gets this far", async () => {
  const r = await look("Signal", "Harbor Lights"), file = (await signal())[0].file, was = bytes(file);
  const nos: [string, unknown, RegExp][] = [["Track #", 0, /a whole number from 1 to 999, or empty/], ["Track #", 1000, /1 to 999/], ["Track #", 2.5, /1 to 999/], ["Song", "", /can't be empty/], ["Song", "<b> </b>", /can't be empty/], ["Albums", "la ".repeat(80), /up to 200 characters of Albums/]];
  for (const [name, v, why] of nos) { const no = await send(r, { [name]: v, "Duplicate of Song #": 44 }); assert.equal(no.status, 400, `${name}: ${v}`); assert.match(no.data.error, why); }
  const now = await look("Signal", "Harbor Lights");
  assert.deepEqual([now.cell("Song"), now.cell("Track #"), now.cell("Albums"), now.cell("Duplicate of Song #"), now.rev], ["Signal", 4, "Northbound (Deluxe)", null, r.rev], "not even the other cell that came with it");
  const free = await look("Never Owned");
  assert.equal(await type(free, { Song: "", "Track #": 0.5, Year: 3 }), undefined);
  assert.equal((await fetch(`${box.base}/os/api/agent/pages/${r.id}`, { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${AGENT_KEY}` }, body: JSON.stringify({ values: { [r.column("Track #").id]: 8 } }) })).ok, false);
  assert.ok(bytes(file).equals(was));
});

test("edits made one on top of another arrive in order", async () => {
  const r = await look("Signal", "Harbor Lights");
  const all = await Promise.all([11, 12, 13, 14].map((n) => type(r, { "Track #": n })));
  assert.ok(all.every((w) => w!.message === null), JSON.stringify(all));
  const shown = (await look("Signal", "Harbor Lights")).cell("Track #");
  for (const t of await signal()) assert.deepEqual([t.track, fieldsOf(bytes(t.file)).track], [shown, String(shown)], "the row and both MP3s agree");
  assert.equal(readdirSync(inLibrary(COPY)).length, 1, "one file, wherever it went in between");
});

test("a Songs database from before Year is given the column once, empty, and never beside a Year of the owner's own", async () => {
  const first = await look("Signal", "Harbor Lights"), year = first.column("Year").id, files = (await signal()).map((t) => t.file), was = files.map(bytes);
  const change = (fn: (schema: any, db: DatabaseSync) => void) => {
    const db = new DatabaseSync(join(box.dir, "data", "pages.sqlite"));
    try {
      const schema = JSON.parse(String(db.prepare("select schema from pages where id = ?").get(songsDb)!.schema));
      fn(schema, db);
      db.prepare("update pages set schema = ? where id = ?").run(JSON.stringify(schema), songsDb);
    } finally { db.close(); }
  };
  const years = async () => (await look("Signal", "Harbor Lights")).columns.filter((p) => p.name === "Year").map((p) => p.id);
  // as it was before: no such column and no word of it in the state; the owner had made one, as text
  await again(() => {
    change((schema) => { schema.props = [...schema.props.filter((p: any) => p.id !== year), { id: "ownyear00000", name: " year", type: "text" }]; });
    const state = join(box.dir, "data", "pages-music.json"), { cols, ...older } = JSON.parse(readFileSync(state, "utf8"));
    assert.deepEqual(cols, [year]);
    writeFileSync(`${state}.new`, JSON.stringify(older)); renameSync(`${state}.new`, state);
  });
  const mine = await look("Signal", "Harbor Lights");
  assert.ok(!mine.columns.some((p) => p.id === year));
  assert.equal(ok(await api.patch(`/os/api/pages/${mine.id}`, { values: { ownyear00000: "the hot one" } })).music, undefined, "the owner's column isn't the MP3's year");
  await again(() => change((schema) => { schema.props.find((p: any) => p.id === "ownyear00000").name = "Which Summer"; }));
  const given = await look("Signal", "Harbor Lights"), names = given.columns.map((p) => p.name);
  assert.deepEqual([await years(), names[names.indexOf("Track #") + 1], given.column("Year").format], [[year], "Year", "ungrouped"]);
  assert.deepEqual([given.cell("Year"), given.cell("Which Summer"), given.cell("Track #")], [null, "the hot one", first.cell("Track #")]);
  files.forEach((f, i) => assert.ok(bytes(f).equals(was[i]), "a new column writes no MP3"));
  await again(() => change((schema) => { schema.props = schema.props.filter((p: any) => p.id !== year); }));
  assert.deepEqual(await years(), [], "thrown out by the owner: it stays out");
});
