// Music on the phone, Build 33 fix pass 2: an older audio link never opens bytes rewritten since it was offered, a long
// list's next part follows the last song sent (edits before it neither skip nor repeat one), and a page of songs costs
// the NAS one folder lookup, nothing that blocks, and a bounded queue of small covers.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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
after(() => rmSync(dir, { recursive: true, force: true }));

const tone = (sec: number) => ["-f", "lavfi", "-i", `sine=frequency=440:duration=${sec}`];
const song = (name: string, title: string, sec = 4) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", ...tone(sec), "-c:a", "libmp3lame", "-b:a", "64k", "-metadata", `title=${title}`, "-metadata", "artist=Rory Lane", join(musicDir, name)]);
song("a.mp3", "First Light");
song("b.mp3", "Second Wind");

const music = await import("../server/music.ts");
const { songSlice } = await import("../server/app-line/pages/music.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
const { makePages } = await import("../server/app-line/pages/kit.ts");
const musicPage = (await import("../server/app-line/pages/music.ts")).default;

const added = await music.addFolder({ ws: 0, path: "", name: "[1] MP3 Files" }, "owner");
const listId = added.list.id;
const files = makeFiles(() => { throw new Error("unexpected"); }, () => true);
const pages = makePages([musicPage], files);
const dev = "dev-kira";
const sig = new AbortController().signal;
const NEW = ["scan", "details", "slide", "songcover", "songcheck"];

async function bytesOf(transfer: string) {
  const chunks: Buffer[] = [];
  for (let seq = 0; ; seq++) { const part = await files.chunk(dev, transfer, seq); chunks.push(part.bytes); if (part.last) break; }
  return Buffer.concat(chunks);
}
async function readPage(path: string) {
  const res = await pages.open({ area: "music", path, can: NEW }, dev, sig);
  return JSON.parse((await bytesOf(res.transfer)).toString("utf8"));
}
const audioOf = (doc: any) => doc.blocks.find((b: any) => b.kind === "file").file.ref as string;

// ---------- G. an older link never opens rewritten bytes ----------

test("an audio link offered before the MP3 was rewritten in place is refused; the page read again offers the file as it is", async () => {
  const t = music.get(listId).tracks.find((x) => x.title === "First Light")!;
  const first = audioOf(await readPage(`track/${listId}/${t.id}`));
  const opened = await files.open(first, dev);
  assert.equal(opened.view.as, "media");
  // the same file (the same name and inode), other bytes, a later time
  const before = readFileSync(join(musicDir, "a.mp3"));
  writeFileSync(join(musicDir, "a.mp3"), Buffer.concat([before, before.subarray(0, 4096)]));
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(musicDir, "a.mp3"), later, later);
  await assert.rejects(files.open(first, dev), /changed since you opened this/i);
  const now = audioOf(await readPage(`track/${listId}/${t.id}`));
  assert.notEqual(now, first, "a new link for the file as it is now");
  assert.equal((await files.open(now, dev)).view.as, "media");
  // the song's record changing alone (It's right) keeps the link: the file on disk is the same
  t.updatedAt = new Date(Date.now() + 120_000).toISOString();
  assert.equal(audioOf(await readPage(`track/${listId}/${t.id}`)), now);
  assert.equal((await files.open(now, dev)).view.as, "media");
});

// ---------- F. a long list's next part follows the last song sent ----------

const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `t${from + i}` }));
const keyOf = (x: { id: string }) => x.id;

test("the next part starts right after the last song sent, wherever it stands now", () => {
  const all = ids(130);
  const one = songSlice(all, null, keyOf, 60);
  assert.equal(one.rows.length, 60);
  assert.equal(one.next, "a.60.t59");
  // two songs taken away and one added before it while the phone read the first part: nothing skipped or repeated
  const edited = [{ id: "new" }, ...all.slice(0, 10), ...all.slice(12)];
  const two = songSlice(edited, one.next, keyOf, 60);
  assert.equal(two.rows[0].id, "t60");
  assert.equal(two.rows.at(-1)!.id, "t119");
  const three = songSlice(edited, two.next, keyOf, 60);
  assert.deepEqual(three.rows.map(keyOf), ids(10, 120).map(keyOf));
  assert.equal(three.next, null);
  // the last song sent was itself taken away: the part starts where it would have stood
  const gone = all.filter((x) => x.id !== "t59");
  assert.equal(songSlice(gone, one.next, keyOf, 60).rows[0].id, "t60");
});

test("a plain number still works both ways: an older OS's next on a new phone, a new OS's page for an older phone", () => {
  const all = ids(130);
  assert.equal(songSlice(all, "60", keyOf, 60).rows[0].id, "t60", "a number from an OS before");
  assert.equal(songSlice(all, "120", keyOf, 60).next, null);
  assert.throws(() => songSlice(all, "a.x.t1", keyOf, 60), /out of date/);
  // a key that can't ride in a cursor: a number
  const odd = [...ids(60).map((x, i) => (i === 59 ? { id: "has space" } : x)), ...ids(5, 60)];
  assert.equal(songSlice(odd, null, keyOf, 60).next, "60");
  // the page kit follows any next as it is (a press on a later part is found there): the phones keep it as text
  const page = readFileSync(new URL("../server/app-line/pages/music.ts", import.meta.url), "utf8");
  assert.match(page, /const \{ rows, next \} = songSlice\(saved, cursor, \(t\) => t\.id, 60\);/);
  assert.match(page, /const \{ rows, next \} = songSlice\(hits, cursor, \(h\) => `\$\{h\.listId\}:\$\{h\.track\.id\}`, 60\);/);
  assert.doesNotMatch(page, /\bslice\(saved|\bslice\(hits/);
});

// ---------- H. what a page of songs costs the NAS ----------

test("small covers: a few at a time, a bounded queue, and a slot let go goes straight to the next waiting", async () => {
  const turns = music.makeTurns(2, 2);
  const gates: (() => void)[] = [];
  const order: string[] = [];
  const job = (name: string) => () => new Promise<string>((done) => gates.push(() => { order.push(name); done(name); }));
  const a = turns.run(job("a")), b = turns.run(job("b")), c = turns.run(job("c")), d = turns.run(job("d"));
  assert.deepEqual(turns.busy(), { running: 2, waiting: 2 });
  assert.equal(await turns.run(job("e")), music.FULL, "past the queue: not made");
  // a finishes: its slot goes to c, and one asked in that same moment waits behind d
  gates.shift()!();
  await a;
  const late = turns.run(job("late"));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(turns.busy(), { running: 2, waiting: 2 });
  while (gates.length) { gates.shift()!(); await new Promise((r) => setImmediate(r)); }
  await Promise.all([b, c, d, late]);
  assert.deepEqual(order, ["a", "b", "c", "d", "late"]);
  assert.deepEqual(turns.busy(), { running: 0, waiting: 0 });
  assert.equal(music.THUMBS_AT_ONCE, 2);
  assert.ok(music.THUMBS_WAITING > 0 && music.THUMBS_WAITING <= 60);
});

test("a page of songs: one folder lookup reused by its rows, and nothing on the way blocks", async () => {
  const t = music.get(listId).tracks;
  const stamps = await music.coverStamps(listId, t.map((x) => x.id));
  assert.equal(stamps.size, t.length, "every song stamped");
  assert.equal(await music.coverStamp(listId, t[0].id), stamps.get(t[0].id));
  const src = readFileSync(new URL("../server/music.ts", import.meta.url), "utf8");
  const body = (name: string) => {
    const at = src.indexOf(name);
    return src.slice(at, src.indexOf("\n}\n", at));
  };
  for (const fn of ["async function listFolder(", "async function songIn(", "export async function songFile(", "export async function coverStamps(", "export async function coverFor(", "export async function coverHint(", "export async function trackInfo("]) {
    assert.doesNotMatch(body(fn), /\b\w+Sync\(|\bfileFor\(|\blistRootReal\(/, fn);
  }
  assert.match(body("export async function coverStamps("), /f = await listFolder\(listId\)/, "the folder once for the page");
  const page = readFileSync(new URL("../server/app-line/pages/music.ts", import.meta.url), "utf8");
  assert.match(page, /music\.coverStamps\(listId, ids\)/, "one call per list on the page");
  assert.match(page, /\(\) => music\.songFile\(list\.id, track\.id\),/, "the song is found again without blocking when the phone opens it");
  assert.doesNotMatch(page, /music\.fileFor\(|music\.listRootReal\(/);
});
