// server/mp3-cut.ts on its own: reading a time, which files and tags it won't touch, and a cut checked by ear (by what
// tone plays where), with no server in between.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutMp3, msFrom, NotCut, openMp3, soundOf, sumOf, tagsAround, toMs, writeNew, type Tools } from "../server/mp3-cut.ts";
import { toneAt } from "./helpers-sound.ts";

let dir = "";
before(() => { dir = mkdtempSync(join(tmpdir(), "bwos-mp3-cut-")); });
after(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
const here = (name: string) => join(dir, name);
const notCut = (why: RegExp, code = 409) => (e: any) => { assert.ok(e instanceof NotCut, String(e)); assert.match(e.message, why); assert.equal(e.code, code); return true; };

/** An ID3v2.3 tag of these frames, and some bytes that stand for the sound. */
const frame = (id: string, body = "\0words") => { const b = Buffer.from(body, "latin1"), h = Buffer.alloc(10); h.write(id, 0, "latin1"); h.writeUInt32BE(b.length, 4); return Buffer.concat([h, b]); };
const tag = (...frames: Buffer[]) => { const body = Buffer.concat(frames), h = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, body.length >> 7, body.length & 0x7f]); return Buffer.concat([h, body]); };
const SOUND = Buffer.alloc(900, 0x55);
const oldTag = Buffer.concat([Buffer.from("TAG", "latin1"), Buffer.alloc(125, 0x20)]);

test("a time is read the ways a person writes one, and nothing else is taken for a time", () => {
  const read: [unknown, number | null][] = [
    [16.5, 16_500], ["16.5", 16_500], [" 90 ", 90_000], ["0:16.5", 16_500], ["1:15", 75_000], ["61:01", 3_661_000], ["1:02:03", 3_723_000], ["4.999", 4_999], [0, 0],
    ["1:75", null], ["1:60:00", null], ["ten", null], ["", null], [null, null], ["-5", null], ["1e3", null], ["5s", null], [NaN, null], [Infinity, null], ["1:2:3:4", null],
  ];
  for (const [said, ms] of read) assert.equal(msFrom(said), ms, JSON.stringify(said));
  // 8.7 less 3.7 is a hair under 5 in a computer's seconds; in thousandths it's 5000
  assert.equal(toMs(8.7) - toMs(3.7), 5000);
});

test("only a plain file with one name is read, and a new file never lands on another", () => {
  writeFileSync(here("song.mp3"), SOUND); chmodSync(here("song.mp3"), 0o640);
  const song = openMp3(here("song.mp3"));
  assert.deepEqual([song.bytes.equals(SOUND), song.sum, song.mode], [true, sumOf(SOUND), 0o640]);
  assert.equal(openMp3(here("song.mp3")).mark, song.mark, "the same file, untouched: the same mark");
  writeFileSync(here("song.mp3"), Buffer.concat([SOUND.subarray(1), Buffer.from([1])]));
  assert.notEqual(openMp3(here("song.mp3")).mark, song.mark, "as long as before, other bytes: another mark");

  symlinkSync(here("song.mp3"), here("link.mp3"));
  assert.throws(() => openMp3(here("link.mp3")), notCut(/a link to another file/));
  mkdirSync(here("folder.mp3"));
  assert.throws(() => openMp3(here("folder.mp3")), notCut(/isn't a plain file/));
  linkSync(here("song.mp3"), here("twin.mp3"));
  assert.throws(() => openMp3(here("song.mp3")), notCut(/under another name too/));

  const was = readFileSync(here("song.mp3"));
  assert.throws(() => writeNew(here("song.mp3"), SOUND, 0o600), /EEXIST/);
  assert.deepEqual(readFileSync(here("song.mp3")), was);
  writeNew(here("new.mp3"), SOUND, 0o604);
  assert.deepEqual([readFileSync(here("new.mp3")).equals(SOUND), statSync(here("new.mp3")).mode & 0o777], [true, 0o604]);
});

test("both tags are found to the byte; a tag that a cut would make wrong, or that can't be carried over, is a no", () => {
  const front = tag(frame("TIT2"), frame("POPM", "me@home\0\xff\0\0\0\x07"));
  const around = tagsAround(Buffer.concat([front, SOUND, oldTag]));
  assert.deepEqual([around.front.equals(front), around.back.equals(oldTag)], [true, true]);
  assert.deepEqual(Object.values(tagsAround(SOUND)).map((b) => b.length), [0, 0], "no tags at all is fine");
  for (const id of ["CHAP", "SYLT", "TLEN", "ETCO"]) assert.throws(() => tagsAround(Buffer.concat([tag(frame("TIT2"), frame(id)), SOUND])), notCut(new RegExp(`keeps times in the song \\(${id}\\)`)));
  assert.throws(() => tagsAround(Buffer.concat([front, front, SOUND])), notCut(/two tags in front/));
  const ape = Buffer.concat([Buffer.from("APETAGEX", "latin1"), Buffer.alloc(24)]), lyrics = Buffer.from("000012LYRICS200", "latin1");
  const extended = Buffer.concat([Buffer.from("TAG+", "latin1"), Buffer.alloc(223)]);
  for (const end of [ape, lyrics, Buffer.concat([ape, oldTag]), Buffer.concat([lyrics, oldTag]), Buffer.concat([extended, oldTag])]) assert.throws(() => tagsAround(Buffer.concat([front, SOUND, end])), notCut(/another kind of tag at its end/));
});

const ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const ran = (bin: string, args: string[]) => { const r = spawnSync(bin, args); return Promise.resolve({ code: r.status, out: String(r.stdout), err: String(r.stderr) }); };
const TOOLS: Tools = { ffprobe: (a) => ran("ffprobe", ["-v", "error", ...a]), ffmpeg: (a) => ran("ffmpeg", ["-v", "error", "-y", ...a]) };

test("a cut keeps exactly the part asked for, with both tags as they were; a cut that leaves nothing out, or too little in, is refused", { skip: !ffmpeg && "no ffmpeg here" }, async () => {
  // three seconds each of a low, a middle and a high tone, in one channel at 48 kHz
  execFileSync("ffmpeg", ["-v", "error", "-y", ...[300, 900, 1800].flatMap((hz) => ["-f", "lavfi", "-i", `sine=frequency=${hz}:duration=3:sample_rate=48000`]),
    "-filter_complex", "[0][1][2]concat=n=3:v=0:a=1", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "192k", "-id3v2_version", "3", "-metadata", "title=Three Tones", "-write_id3v1", "1", here("tones.mp3")]);
  const song = openMp3(here("tones.mp3")), at = tagsAround(song.bytes);
  const cut = async (from: number, to: number | null, longest = 60_000) => { const work = mkdtempSync(here("work-")); return cutMp3(TOOLS, work, song, { from, to }, longest); };

  const mid = await cut(2_500, 8_000), bytes = readFileSync(mid.path);
  assert.deepEqual([mid.from, mid.to, mid.sum], [2_500, 8_000, sumOf(bytes)]);
  assert.ok(Math.abs(mid.length - 5_500) < 60 && Math.abs(mid.before - 9_000) < 60, `${mid.length} of ${mid.before}`);
  const now = tagsAround(bytes);
  assert.ok(now.front.equals(at.front) && at.front.length > 20, "the tag in front, byte for byte");
  assert.ok(now.back.equals(at.back) && at.back.length === 128, "and the one behind");
  for (const [second, hz] of [[0.1, 300], [1.5, 900], [4.5, 1800]]) assert.ok(Math.abs(toneAt(mid.path, second) - hz) < 15, `${hz} Hz at ${second} s`);
  assert.deepEqual(await soundOf(TOOLS, mid.path), { length: mid.length, rate: 48_000, mono: true, pictures: 0 });

  // an end a whisker from the song's own end is the song's own end
  const tail = await cut(3_000, 8_980);
  assert.equal(tail.to, null);
  assert.ok(Math.abs(toneAt(tail.path, 0.1) - 900) < 15);
  await assert.rejects(cut(0, null), notCut(/move the start or the end/, 400));
  await assert.rejects(cut(0, 9_000), notCut(/move the start or the end/, 400));
  await assert.rejects(cut(4_500, null), notCut(/keep at least 5 seconds/, 400));
  await assert.rejects(cut(0, 20_000), notCut(/the song is 0:09\.\d long/, 400));
  await assert.rejects(cut(1_000, null, 5_000), notCut(/longer than Music downloads/));
  assert.ok(readFileSync(here("tones.mp3")).equals(song.bytes), "the song itself is only ever read");
  // a file that isn't an MP3, whatever it's called
  writeFileSync(here("words.mp3"), "just some words, over and over. ".repeat(60));
  const work = mkdtempSync(here("work-"));
  await assert.rejects(cutMp3(TOOLS, work, openMp3(here("words.mp3")), { from: 1_000, to: null }, 60_000), notCut(/doesn't read as a plain MP3/));
  assert.deepEqual(readdirSync(work), ["source.mp3"], "nothing made of it");
});
