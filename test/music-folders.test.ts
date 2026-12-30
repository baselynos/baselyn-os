// Music folder lists (server/music.ts "Add a folder"): a folder of MP3s she already has, inside a Files workspace (even a
// read-only one), becomes a list of its songs with their own tags; the Shazam check, Fix and tag edits work in place
// (a replaced MP3 goes to the Library's Replaced songs); "Look for new songs" takes in new files and marks gone ones
// Moved; the Songs list in Pages shows the folder copy; agents can't add a folder.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync, type ChildProcess } from "node:child_process";
import { AGENT_KEY, client, configure, sandbox, start, stop, type Box } from "./helpers.ts";

const FIX = resolve(import.meta.dirname, "fixtures");
const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
let box: Box, srv: ChildProcess, api: ReturnType<typeof client>, nas = "";
const KEEP = "[3] Music/[1] MP3 Files";
/** A 2 s MP3 with these tags, at a path inside her folder. */
function mp3(rel: string, tags: Record<string, string | number>) {
  const abs = join(nas, KEEP, rel);
  mkdirSync(dirname(abs), { recursive: true });
  const meta = Object.entries(tags).flatMap(([k, v]) => ["-metadata", `${k}=${v}`]);
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100", "-t", "2", "-c:a", "libmp3lame", "-b:a", "64k", "-id3v2_version", "3", ...meta, abs]);
  assert.equal(r.status, 0, String(r.stderr));
  return abs;
}
const tagsOf = (abs: string) => JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format_tags", "-of", "json", abs], { encoding: "utf8" }).stdout).format.tags;

before(async () => {
  box = await sandbox();
  nas = join(box.dir, "kimnas");
  mkdirSync(nas, { recursive: true });
  if (hasFfmpeg) {
    mp3("Adele/21/01. Rolling in the Deep.mp3", { title: "Rolling in the Deep", artist: "Adele", album: "21", album_artist: "Adele", track: "1/11", date: "2011", TSRC: "GBBKS1000335" });
    mp3("Outkast/Speakerboxxx/00. Hey Ya!.mp3", { title: "Hey Ya!", artist: "Outkast", album: "Speakerboxxx" });
    mp3("[99] Needs Review/Somebody/No Tags Here.mp3", {});
    mp3("Love - Hate.mp3", { title: "Love - Hate", comment: "my own note", track: "3/12", date: "2019-05-01" });
    mkdirSync(join(nas, KEEP, ".music-scratch"), { recursive: true });
    writeFileSync(join(nas, KEEP, ".music-scratch", "half.mp3"), "x");
    spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=160x90:rate=10", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(box.dir, "tiny.mp4")]);
  }
  configure(box, (c) => {
    c.features = { music: true, pages: true };
    c.workspaces = [{ name: "Kira", path: nas }]; // read-only in Files, as hers is
    c.music = { gapSeconds: 0, check: { gapSeconds: 1, busySeconds: 1 } };
  });
  writeFileSync(join(box.dir, "spec.json"), JSON.stringify({
    heyYaAudio1: { title: "Hey Ya!", channel: "Outkast - Topic", duration: 2 },
    _search: { "Outkast - Hey Ya!": ["heyYaAudio1"] },
  }));
  writeFileSync(join(box.dir, "shazam.json"), JSON.stringify({
    file: { title: "Rolling in the Deep", artist: "Adele", isrc: "GBBKS1000335" },
    heyYaAudio1: { title: "Hey Ya!", artist: "Outkast", isrc: "USAR10300924" },
  }));
  srv = await start(box, {
    BWOS_YTDLP: join(FIX, "fake-ytdlp.mjs"), FAKE_YTDLP_SPEC: join(box.dir, "spec.json"), FAKE_YTDLP_MP4: join(box.dir, "tiny.mp4"),
    BWOS_SHAZAM: join(FIX, "fake-shazam.mjs"), FAKE_SHAZAM_SPEC: join(box.dir, "shazam.json"), BWOS_DEEZER: "http://127.0.0.1:9",
  });
  api = client(box);
});
after(async () => { if (srv) await stop(srv); });

const ok = (r: { status: number; data: any }) => { assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 400)); return r.data; };
const until = async (fn: () => Promise<any>, good: (v: any) => boolean, ms = 60_000) => {
  const t = Date.now();
  for (;;) { const v = await fn(); if (good(v)) return v; if (Date.now() - t > ms) throw new Error("timed out: " + JSON.stringify(v).slice(0, 800)); await new Promise((r) => setTimeout(r, 150)); }
};
let id = "";
const listOf = () => api.get(`/os/api/music/lists/${id}`).then((r) => r.data);
const byTitle = (l: any, t: string) => l.tracks.find((x: any) => x.title === t);

test("Add a folder: her MP3s become a list with their own tags; nothing is downloaded; hidden scratch is left out", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  assert.equal((await api.post("/os/api/music/folders", { ws: 0, path: "../.." })).status, 400, "a path out of the workspace");
  const agent = await fetch(`${box.base}/os/api/music/folders`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" }, body: JSON.stringify({ ws: 0, path: KEEP }) });
  assert.equal(agent.status, 403, "agents can't add a folder");
  const r = ok(await api.post("/os/api/music/folders", { ws: 0, path: KEEP }));
  id = r.list.id;
  assert.equal(r.added, 4);
  assert.deepEqual([r.list.source.ws, r.list.source.path, r.list.source.name], [0, KEEP, "[1] MP3 Files"]);
  assert.equal(r.list.source.abs, join(nas, KEEP), "the exact folder is remembered, so a reordered workspace can't point it elsewhere");
  assert.equal((await api.post("/os/api/music/folders", { ws: 0, path: KEEP })).status, 409, "the same folder twice");
  const l = await listOf();
  const adele = byTitle(l, "Rolling in the Deep");
  assert.deepEqual([adele.state, adele.file, adele.artist, adele.album, adele.albumArtist, adele.track, adele.year, adele.isrc],
    ["done", "Adele/21/01. Rolling in the Deep.mp3", "Adele", "21", "Adele", 1, "2011", "GBBKS1000335"]);
  const bare = byTitle(l, "No Tags Here");
  assert.equal(bare.file, "[99] Needs Review/Somebody/No Tags Here.mp3", "no tags: the file's own name");
  assert.equal(bare.artist, "Somebody", "and the artist folder above it, not the [99] Needs Review folder it's in");
  const lh = byTitle(l, "Love - Hate");
  assert.deepEqual([lh.title, lh.artist], ["Love - Hate", ""], "her own title tag isn't split into artist and title");
  // it plays through Files (a read-only workspace still serves files)
  const raw = await fetch(`${box.base}/os/api/files/raw?ws=0&path=${encodeURIComponent(`${KEEP}/${adele.file}`)}`, { headers: { cookie: (api as any).cookie ?? `bwos=${"test-token-" + "x".repeat(24)}` } });
  assert.equal(raw.status, 200);
});

test("the check, Fix and tag edits work where the songs are; a replaced MP3 goes to the Library's Replaced songs", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  ok(await api.post(`/os/api/music/lists/${id}/check`, {}));
  let l = await until(listOf, (x) => !x.checking);
  assert.equal(byTitle(l, "Rolling in the Deep").check.state, "verified");
  assert.equal(byTitle(l, "Hey Ya!").check.state, "look", "the stand-in hears every folder file as Adele: Hey Ya! is flagged");
  // Find another for Hey Ya!: downloaded into her folder, her way of naming ("NN. Title" once it has a track number)
  const hey = byTitle(l, "Hey Ya!");
  ok(await api.post(`/os/api/music/lists/${id}/tracks/${hey.id}/fix`, {}));
  l = await until(listOf, (x) => !x.running && byTitle(x, "Hey Ya!")?.state === "done" && !byTitle(x, "Hey Ya!").replacing);
  const fixed = byTitle(l, "Hey Ya!");
  assert.equal(fixed.check.state, "verified");
  assert.equal(fixed.file, "Outkast/Speakerboxxx/00. Hey Ya!.mp3".replace("00. ", ""), "no track number: just the title");
  assert.ok(existsSync(join(nas, KEEP, fixed.file)));
  assert.ok(existsSync(join(box.library, "Replaced songs/Outkast/Speakerboxxx/00. Hey Ya!.mp3")), "the old one is kept, in the Library");
  // a tag edit: written into the MP3 in her folder and moved to match, her way
  const t = ok(await api.patch(`/os/api/music/lists/${id}/tracks/${fixed.id}`, { track: 4, album: "Speakerboxxx/The Love Below" }));
  assert.equal(t.file, "Outkast/SpeakerboxxxThe Love Below/04. Hey Ya!.mp3");
  assert.equal(tagsOf(join(nas, KEEP, t.file)).track, "4");
  // only what she changed is written: her comment, "3/12" and the full date stay as they were
  let l2 = await listOf();
  const lh = byTitle(l2, "Love - Hate");
  ok(await api.patch(`/os/api/music/lists/${id}/tracks/${lh.id}`, { genre: "Rock" }));
  const tg = tagsOf(join(nas, KEEP, "Love - Hate.mp3"));
  assert.deepEqual([tg.genre, tg.comment, tg.track, tg.date, tg.title], ["Rock", "my own note", "3/12", "2019-05-01", "Love - Hate"]);
  // a link inside her folder that points out of it: nothing is written through it
  mkdirSync(join(box.dir, "elsewhere"), { recursive: true });
  const { symlinkSync } = await import("node:fs");
  renameSync(join(nas, KEEP, "Adele"), join(box.dir, "elsewhere", "Adele"));
  symlinkSync(join(box.dir, "elsewhere", "Adele"), join(nas, KEEP, "Adele"));
  l2 = await listOf();
  const adele = byTitle(l2, "Rolling in the Deep");
  const bad = await api.patch(`/os/api/music/lists/${id}/tracks/${adele.id}`, { genre: "Soul" });
  assert.notEqual(bad.status, 200);
  assert.notEqual(tagsOf(join(box.dir, "elsewhere", "Adele/21/01. Rolling in the Deep.mp3")).genre, "Soul");
  rmSync(join(nas, KEEP, "Adele"));
  renameSync(join(box.dir, "elsewhere", "Adele"), join(nas, KEEP, "Adele"));
});

test("Look for new songs: a new file comes in, a gone one is Moved; the Songs list shows the folder copy", { skip: !hasFfmpeg && "no ffmpeg here" }, async () => {
  mp3("Beyonce/4/02. Halo.mp3", { title: "Halo", artist: "Beyoncé", album: "4", track: 2 });
  renameSync(join(nas, KEEP, "[99] Needs Review/Somebody/No Tags Here.mp3"), join(box.dir, "away.mp3"));
  // a folder the NAS doesn't let it read: nothing is marked gone on a partial look
  const locked = join(nas, KEEP, "Outkast");
  chmodSync(locked, 0o000);
  const partial = ok(await api.post(`/os/api/music/lists/${id}/scan`, {}));
  chmodSync(locked, 0o755);
  if (process.getuid?.() !== 0) assert.deepEqual([partial.complete, partial.missing], [false, 0]);
  const r = ok(await api.post(`/os/api/music/lists/${id}/scan`, {}));
  assert.equal(r.missing, 1);
  assert.ok(r.added <= 1);
  const l = await listOf();
  assert.equal(byTitle(l, "No Tags Here").check.state, "moved");
  assert.equal(byTitle(l, "Halo").file, "Beyonce/4/02. Halo.mp3");
  // the Songs list: Adele's row points at her folder
  const p = ok(await api.post("/os/api/pages/music", { seed: [{ no: 1, song: "Rolling in the Deep", artist: "Adele" }] }));
  const db = ok(await api.get(`/os/api/pages/${p.page.body.find((b: any) => b.type === "dbview").db}`));
  const mp3Col = db.schema.props.find((x: any) => x.name === "MP3").id;
  assert.equal(db.rows.find((x: any) => x.title === "1").values[mp3Col], "[1] MP3 Files/Adele/21/01. Rolling in the Deep.mp3");
  // adding the same folder again while the list still has it is refused; an untagged "7 Years.mp3" keeps its 7
  mp3("7 Years.mp3", {});
  const songs = (await listOf()).tracks.length;
  const again = await api.post("/os/api/music/folders", { ws: 0, path: KEEP });
  assert.equal(again.status, 409, "still hers: it's a list already");
  const r2 = ok(await api.post(`/os/api/music/lists/${id}/scan`, {}));
  assert.equal(r2.added, 1);
  assert.ok((await listOf()).tracks.some((x: any) => x.title === "7 Years"));
  assert.equal((await listOf()).tracks.length, songs + 1);
  // an agent can look for new songs, but not add a folder
  const scan = await fetch(`${box.base}/os/api/agent/music/${id}/scan`, { method: "POST", headers: { authorization: `Bearer ${AGENT_KEY}` } });
  assert.equal(scan.status, 200);
});
