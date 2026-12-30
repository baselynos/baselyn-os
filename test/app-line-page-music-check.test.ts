// Music on the phone, Build 33: the songs the OS's Shazam check marks (Needs a look, Shazam didn't know it) carry that
// mark on their rows, in the OS's own words, and the owner can settle one from the phone: It's right (and Find another),
// through the same page acts as Edit and Trim. Only an app that says it draws the mark (`can: ["songcheck"]`) gets the
// mark or the buttons; an older phone gets the page exactly as before.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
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
// Find another's download fails at once here (no YouTube in a test): the song goes back as it was.
process.env.BWOS_YTDLP = "/usr/bin/false";
after(() => rmSync(dir, { recursive: true, force: true }));

for (const [name, title, artist] of [["a.mp3", "Midnight Drive", "Nadia Cole"], ["b.mp3", "Golden Coast", "Rory Lane"], ["c.mp3", "Velvet Rain", "Sora Kim"]]) {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=8", "-c:a", "libmp3lame", "-b:a", "64k",
    "-metadata", `title=${title}`, "-metadata", `artist=${artist}`, "-metadata", "album=Sample Album", join(musicDir, name)]);
}

const music = await import("../server/music.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
const { makePages } = await import("../server/app-line/pages/kit.ts");
const musicPage = (await import("../server/app-line/pages/music.ts")).default;

const added = await music.addFolder({ ws: 0, path: "", name: "[1] MP3 Files" }, "owner");
const listId = added.list.id;
const list = music.get(listId);
assert.equal(list.tracks.length, 3);
const byTitle = (t: string) => list.tracks.find((x) => x.title === t)!;
const at = new Date().toISOString();
const verdict = (state: "look" | "unknown" | "verified", reason: string, by: "shazam" | "owner" = "shazam") =>
  ({ state, reason, by, at, heard: null, expected: null, length: null, trimmed: null, exact: false });
byTitle("Midnight Drive").check = verdict("look", "Shazam heard another song: Some Artist - Other Song");
byTitle("Golden Coast").check = verdict("unknown", "Shazam didn't know it (the length is right)");
byTitle("Velvet Rain").check = verdict("verified", "Shazam heard it");

const files = makeFiles(() => { throw new Error("unexpected"); }, () => true);
const pages = makePages([musicPage], files);
const dev = "dev-kira";
const sig = new AbortController().signal;
const NEW = ["scan", "details", "slide", "songcheck"];
const OLD = ["scan", "details", "slide"];

async function readPage(path: string, can: string[], act?: { id: string; text?: string }) {
  const res = await pages.open({ area: "music", path, can, ...(act ? { act } : {}) }, dev, sig);
  const chunks: Buffer[] = [];
  for (let seq = 0; ; seq++) {
    const part = await files.chunk(dev, res.transfer, seq);
    chunks.push(part.bytes);
    if (part.last) break;
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
const rowOf = (doc: any, title: string) => doc.blocks.find((b: any) => b.kind === "row" && b.title === title);
const buttonsOf = (doc: any) => doc.blocks.find((b: any) => b.kind === "buttons")?.actions ?? [];

test("a phone that draws the mark sees each song that needs a look marked in the OS's own words; others are unmarked", async () => {
  const doc = await readPage(`list/${listId}`, NEW);
  assert.deepEqual(rowOf(doc, "Midnight Drive").check, { state: "look", say: "Needs a look", why: "Shazam heard another song: Some Artist - Other Song" });
  assert.deepEqual(rowOf(doc, "Golden Coast").check, { state: "unknown", say: "Shazam didn't know it", why: "Shazam didn't know it (the length is right)" });
  assert.equal(rowOf(doc, "Velvet Rain").check, undefined);
  // the search across every list carries it too
  const res = await pages.open({ area: "music", q: "Midnight", can: NEW }, dev, sig);
  const chunks: Buffer[] = [];
  for (let seq = 0; ; seq++) { const part = await files.chunk(dev, res.transfer, seq); chunks.push(part.bytes); if (part.last) break; }
  const found = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  assert.equal(rowOf(found, "Midnight Drive").check?.say, "Needs a look");
});

test("an older phone gets the list and the song page exactly as before: no mark, no new buttons", async () => {
  const doc = await readPage(`list/${listId}`, OLD);
  for (const b of doc.blocks) if (b.kind === "row") assert.equal("check" in b, false);
  const song = await readPage(`track/${listId}/${byTitle("Midnight Drive").id}`, OLD);
  assert.deepEqual(buttonsOf(song).map((a: any) => a.id.split("~")[0]), ["edit", "trim"]);
});

test("the song page offers It's right and Find another only on a song that needs a look, bound to what was shown", async () => {
  const song = await readPage(`track/${listId}/${byTitle("Midnight Drive").id}`, NEW);
  const acts = buttonsOf(song);
  const ok = acts.find((a: any) => a.id.startsWith("ok~")), another = acts.find((a: any) => a.id.startsWith("another~"));
  assert.equal(ok?.label, "It's right");
  assert.equal(another?.label, "Find another");
  assert.match(another.confirm, /\?$/);
  const facts = song.blocks.find((b: any) => b.kind === "fields").items;
  assert.ok(facts.some((f: any) => f.label === "Shazam check" && f.value === "Needs a look"));
  assert.ok(facts.some((f: any) => f.label === "Shazam note" && /another song/.test(f.value)));
  const fine = await readPage(`track/${listId}/${byTitle("Velvet Rain").id}`, NEW);
  assert.equal(buttonsOf(fine).some((a: any) => /^(ok|another)~/.test(a.id)), false);
  assert.equal(fine.blocks.find((b: any) => b.kind === "fields").items.some((f: any) => f.label === "Shazam check"), false);
});

test("It's right from the phone settles the song on the OS: the mark clears on the phone's list and in the OS's own record", async () => {
  const path = `track/${listId}/${byTitle("Midnight Drive").id}`;
  const before = await readPage(path, NEW);
  const audioOf = (d: any) => d.blocks.find((b: any) => b.kind === "file")?.file?.ref;
  const audioBefore = audioOf(before);
  assert.ok(audioBefore);
  const ok = buttonsOf(before).find((a: any) => a.id.startsWith("ok~"));
  const done = await readPage(path, NEW, { id: ok.id });
  assert.equal(done.say, "Marked right. It no longer needs a look.");
  // the song's file keeps its ref: a phone playing it never stops, and never brings the same file down again
  assert.equal(audioOf(await readPage(path, NEW)), audioBefore);
  const t = byTitle("Midnight Drive");
  assert.equal(t.check?.state, "verified");
  assert.equal(t.check?.by, "owner");
  // the OS's web page reads the same record (server/music.ts `get`), so it shows it settled too
  assert.equal(music.get(listId).tracks.find((x) => x.id === t.id)!.check!.state, "verified");
  const doc = await readPage(`list/${listId}`, NEW);
  assert.equal(rowOf(doc, "Midnight Drive").check, undefined);
  // the same press again is out of date: the song page no longer offers it
  await assert.rejects(() => readPage(path, NEW, { id: ok.id }), /changed since you opened|out of date/i);
  // and an older phone can never press it
  const fresh = buttonsOf(await readPage(`track/${listId}/${byTitle("Golden Coast").id}`, NEW)).find((a: any) => a.id.startsWith("ok~"));
  await assert.rejects(() => readPage(`track/${listId}/${byTitle("Golden Coast").id}`, OLD, { id: fresh.id }), /changed since you opened|out of date/i);
});

test("Find another from the phone asks the OS for another copy, the same as the web page's button", async () => {
  const t = byTitle("Golden Coast"), path = `track/${listId}/${t.id}`;
  const another = buttonsOf(await readPage(path, NEW)).find((a: any) => a.id.startsWith("another~"));
  const res = await pages.open({ area: "music", path, can: NEW, act: { id: another.id } }, dev, sig);
  assert.ok(res.transfer);
  assert.ok(t.replacing, "the copy she has is set aside while another is found");
  // (no YouTube here: the try fails and the song is put back as it was; wait for that so nothing runs after the test)
  for (let i = 0; i < 100 && (t.state !== "done" || t.replacing); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(t.state, "done");
});

test("the song's audio is known by the file as it is on disk, never by the song's record", async () => {
  const { audioVerOf } = await import("../server/app-line/pages/music.ts");
  const t = { file: "a.mp3", trim: null } as any;
  assert.equal(audioVerOf(t, "100.5000", "1:2:3"), audioVerOf({ ...t, updatedAt: "later", check: { state: "verified" } }, "100.5000", "1:2:3"));
  assert.notEqual(audioVerOf(t, "100.5000", "1:2:3"), audioVerOf(t, "200.5100", "1:2:3"), "new tags written in place");
  assert.notEqual(audioVerOf(t, "100.5000", "1:2:3"), audioVerOf({ ...t, trim: { at: "x" } }, "100.5000", "1:2:3"), "trimmed");
  assert.notEqual(audioVerOf(t, "100.5000", "1:2:3"), audioVerOf({ ...t, file: "b.mp3" }, "100.5000", "1:2:3"), "another file");
});
