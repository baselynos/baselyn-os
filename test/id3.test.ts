// server/id3.ts: Music's tag editor changes only the text fields it's given and keeps every other frame byte for byte
// (ratings, play counts, comments, pictures, "3/12"), and the audio after the tag; tags it won't edit are refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Id3Error, readTag, setText, textOf } from "../server/id3.ts";

const ss = (n: number) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const frame = (major: 3 | 4, id: string, data: Buffer) => Buffer.concat([Buffer.from(id, "latin1"), major === 4 ? ss(data.length) : u32(data.length), Buffer.alloc(2), data]);
const latin = (s: string) => Buffer.concat([Buffer.from([0]), Buffer.from(s, "latin1")]);
function file(major: 3 | 4, frames: Buffer[], flags = 0) {
  const body = Buffer.concat([...frames, Buffer.alloc(64)]);
  return Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([major, 0, flags]), ss(body.length), body, Buffer.from("AUDIO-FRAMES-AND-ID3V1")]);
}
const POPM = Buffer.concat([Buffer.from("kira@player\0", "latin1"), Buffer.from([255, 0, 0, 0, 42])]); // five stars, played 42 times
const COMM = Buffer.concat([Buffer.from([0]), Buffer.from("eng", "latin1"), Buffer.from("\0my own note", "latin1")]);
const get = (buf: Buffer, id: string) => readTag(buf)!.frames.find((f) => f.id === id);

test("only the fields given change: ratings, play counts, comments and \"3/12\" stay byte for byte, and the audio", () => {
  const before = file(3, [frame(3, "TIT2", latin("Love - Hate")), frame(3, "TRCK", latin("3/12")), frame(3, "POPM", POPM), frame(3, "COMM", COMM), frame(3, "TYER", latin("2019"))]);
  const after = setText(before, { genre: "Rock" });
  assert.equal(textOf(get(after, "TCON")!), "Rock");
  assert.deepEqual(get(after, "POPM")!.data, POPM);
  assert.deepEqual(get(after, "COMM")!.data, COMM);
  assert.equal(textOf(get(after, "TRCK")!), "3/12");
  assert.equal(textOf(get(after, "TIT2")!), "Love - Hate");
  assert.equal(after.subarray(after.length - 22).toString("latin1"), "AUDIO-FRAMES-AND-ID3V1");
  assert.equal(readTag(after)!.major, 3, "a v2.3 tag stays v2.3 (what older iPods read)");
  // a title in UTF-16 (v2.3) comes back as written; an empty value takes the field off
  const t2 = setText(after, { title: "Beyoncé — Halo", genre: "" });
  assert.equal(textOf(get(t2, "TIT2")!), "Beyoncé — Halo");
  assert.equal(get(t2, "TCON"), undefined);
  assert.deepEqual(get(t2, "POPM")!.data, POPM);
});

test("v2.4 keeps v2.4 (UTF-8, the year in TDRC); a file with no tag gets a v2.3 one", () => {
  const v4 = setText(file(4, [frame(4, "TIT2", latin("Song")), frame(4, "PCNT", Buffer.from([0, 0, 0, 7]))]), { year: "2021", artist: "Kira" });
  assert.equal(readTag(v4)!.major, 4);
  assert.equal(textOf(get(v4, "TDRC")!), "2021");
  assert.equal(textOf(get(v4, "TPE1")!), "Kira");
  assert.deepEqual(get(v4, "PCNT")!.data, Buffer.from([0, 0, 0, 7]));
  const bare = setText(Buffer.from("JUST-AUDIO"), { title: "New" });
  assert.equal(readTag(bare)!.major, 3);
  assert.equal(textOf(get(bare, "TIT2")!), "New");
  assert.ok(bare.toString("latin1").endsWith("JUST-AUDIO"));
});

test("tags it won't edit are refused, never guessed at", () => {
  assert.throws(() => setText(file(3, [frame(3, "TIT2", latin("x"))], 0x80), { genre: "Rock" }), Id3Error, "unsynchronisation");
  assert.throws(() => setText(file(3, [frame(3, "TIT2", latin("x"))], 0x40), { genre: "Rock" }), Id3Error, "extended header");
  assert.throws(() => setText(Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([2, 0, 0]), ss(10), Buffer.alloc(10)]), { genre: "Rock" }), Id3Error, "v2.2");
  const squeezed = Buffer.concat([Buffer.from("TCON", "latin1"), u32(3), Buffer.from([0, 0x80]), Buffer.from("abc")]);
  const withIt = Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([3, 0, 0]), ss(squeezed.length + 8), squeezed, Buffer.alloc(8), Buffer.from("A")]);
  assert.throws(() => setText(withIt, { genre: "Rock" }), Id3Error, "a compressed frame being replaced");
  assert.doesNotThrow(() => setText(withIt, { title: "fine" }), "a compressed frame that isn't touched is kept as it is");
});

test("older iTunes v2.4 tags (plain frame sizes) keep every frame; the audio stays at the same byte when the edit fits", () => {
  // a 323-byte picture: as a synchsafe size those bytes read 195, which would cut it short and lose what follows
  const pic = Buffer.concat([Buffer.from([0]), Buffer.from("image/jpeg\0", "latin1"), Buffer.from([3, 0]), Buffer.alloc(323 - 14, 7)]);
  const plain = (id: string, data: Buffer) => Buffer.concat([Buffer.from(id, "latin1"), u32(data.length), Buffer.alloc(2), data]);
  const itunes = file(4, [plain("APIC", pic), plain("COMM", COMM), plain("TIT2", latin("Old"))]);
  const out = setText(itunes, { genre: "Pop" });
  assert.deepEqual(get(out, "APIC")!.data, pic);
  assert.deepEqual(get(out, "COMM")!.data, COMM);
  // the edit fits the old tag's padding: same size, so the audio starts at the same byte
  const small = file(3, [frame(3, "TIT2", latin("Song"))]);
  const same = setText(small, { genre: "Pop" });
  assert.equal(same.length, small.length);
  assert.equal(same.indexOf("AUDIO-FRAMES"), small.indexOf("AUDIO-FRAMES"));
});

test("a tag with chapter markers that would have to grow is refused (their byte offsets would go wrong)", () => {
  const chap = Buffer.concat([Buffer.from("ch1\0", "latin1"), u32(0), u32(1000), u32(0xffffffff), u32(0xffffffff)]);
  const tight = Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([3, 0, 0]), ss(10 + chap.length), frame(3, "CHAP", chap), Buffer.from("AUDIO")]);
  assert.throws(() => setText(tight, { title: "A long title that makes the tag grow" }), Id3Error);
  assert.throws(() => setText(Buffer.concat([Buffer.from("ID3", "latin1"), Buffer.from([3, 0, 0]), ss(20), frame(3, "TIT2", latin("x")), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9]), Buffer.from("A")]), { genre: "Rock" }), Id3Error, "junk after the frames");
});

test("a cover is added only to a file that has no picture; one it has is never replaced", async () => {
  const { addCover, hasPicture } = await import("../server/id3.ts");
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
  const bare = file(3, [frame(3, "TIT2", latin("Song")), frame(3, "POPM", POPM)]);
  const withArt = addCover(bare, jpeg);
  assert.ok(hasPicture(withArt));
  const apic = get(withArt, "APIC")!.data;
  assert.equal(apic.subarray(1, 11).toString("latin1"), "image/jpeg");
  assert.equal(apic[12], 3, "front cover");
  assert.deepEqual(apic.subarray(apic.length - jpeg.length), jpeg);
  assert.deepEqual(get(withArt, "POPM")!.data, POPM);
  const other = Buffer.from([0xff, 0xd8, 9, 9, 0xff, 0xd9]);
  assert.equal(addCover(withArt, other), withArt, "it has one: untouched");
});
