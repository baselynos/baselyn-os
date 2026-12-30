// The phone line's remote files (server/app-line/files.ts pageRemote): a file on another machine a phone page offers (a
// connected project's shared file), read a window at a time through the page's own reader. In process, with a made-up
// reader standing in for the other OS: how often it is asked, what a switch or a changed file does, and what never leaves.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox();
configure(box, (cfg) => { cfg.features = { appLine: true, files: true }; });
useSandbox(box);
after(() => rmSync(box.dir, { recursive: true, force: true }));

const { makeFiles, CHUNK, dropRemote } = await import("../server/app-line/files.ts");
const { ContentError } = await import("../server/content-files.ts");
const files = makeFiles(() => { throw new Error("unexpected"); }, () => true);
const PHONE = "phone-1";
const FILE = Buffer.from(Array.from({ length: 2_500_000 }, (_, i) => (i * 7 + (i >> 11)) & 0xff));

function reader(bytes = FILE) {
  const asked: [number, number][] = [];
  let total = bytes.length, body = bytes;
  const read = async (from: number, size: number) => {
    asked.push([from, size]);
    return { bytes: body.subarray(from, from + size), total };
  };
  return { read, asked, change(next: Buffer) { body = next; total = next.length; } };
}
const refused = async (run: () => unknown, kind: string, say?: RegExp) =>
  assert.rejects(async () => run(), (error: any) => error.kind === kind && (!say || say.test(error.message)) || assert.fail(`${error.kind}: ${error.message}`));
async function pullAll(transfer: string, owner = PHONE) {
  const parts: Buffer[] = [];
  for (let seq = 0; seq < 200; seq++) {
    const part = await files.chunk(owner, transfer, seq);
    parts.push(part.bytes);
    if (part.last) break;
  }
  return Buffer.concat(parts);
}

test("a remote file opens as media and comes over in 1 MiB windows, not one fetch per part", async () => {
  const r = reader(), ref = files.pageRemote("projects:a", "clip.mp4", "clip.mp4", FILE.length, r.read, PHONE, () => true, "Robin — Blue Anchor · Shared files")!;
  assert.deepEqual([ref.name, ref.fileName, ref.kind, ref.mime, ref.size, ref.where], ["clip", "clip.mp4", "video", "video/mp4", FILE.length, "Robin — Blue Anchor · Shared files"]);
  const opened = await files.open(ref.ref, PHONE) as any;
  assert.deepEqual([opened.view.as, opened.view.mime, opened.file.size], ["media", "video/mp4", FILE.length]);
  assert.ok((await pullAll(opened.view.transfer)).equals(FILE));
  assert.ok(Math.ceil(FILE.length / CHUNK) > 30);
  assert.ok(r.asked.length <= 4, `asked the other OS ${r.asked.length} times`);
  assert.ok(r.asked.every(([, size]) => size <= 1024 * 1024));
  // a seek reads from where it lands
  const seek = await files.range(PHONE, opened.view.transfer, 2_000_001, 5000);
  assert.ok(seek.bytes.equals(FILE.subarray(2_000_001, 2_005_001)));
  assert.equal(seek.total, FILE.length);
});

test("a short note opens in place, covered by the OS's redaction; another phone, an export or an oversized file never", async () => {
  const words = Buffer.from("Deploy notes\nkey: sk-ant-api03-MADEUPmadeupMADEUPmadeup0000\n");
  const ref = files.pageRemote("projects:n", "notes.md", "notes.md", words.length, reader(words).read, PHONE, () => true, "Shared")!;
  const opened = await files.open(ref.ref, PHONE) as any;
  assert.equal(opened.view.as, "markdown");
  assert.ok(!opened.view.text.includes("MADEUPmadeup") && opened.view.text.startsWith("Deploy notes"));
  await refused(() => files.open(ref.ref, "phone-2"), "not-found");
  await refused(() => files.export(ref.ref, new AbortController().signal), "off", /only available on this page/);
  assert.equal(files.pageRemote("projects:big", "x.mp4", "x.mp4", 5 * 1024 ** 3, reader().read, PHONE, () => true, ""), null);
  assert.equal(files.pageRemote("projects:neg", "x.mp4", "x.mp4", -1, reader().read, PHONE, () => true, ""), null);
});

test("its switch is asked at the tap and at every part; a file that changes on the other OS ends the transfer", async () => {
  let on = true;
  const r = reader(), ref = files.pageRemote("projects:s", "clip.mp4", "clip.mp4", FILE.length, r.read, PHONE, () => on, "")!;
  const opened = await files.open(ref.ref, PHONE) as any;
  await files.chunk(PHONE, opened.view.transfer, 0);
  on = false;
  await refused(() => files.chunk(PHONE, opened.view.transfer, 1), "off");
  await refused(() => files.open(ref.ref, PHONE), "off");
  on = true;
  r.change(Buffer.concat([FILE, Buffer.from("more")]));
  // (a part past the first window, so the other OS is asked again)
  await refused(() => files.chunk(PHONE, opened.view.transfer, 20), "not-found", /changed while it was being sent/);
  await refused(() => files.chunk(PHONE, opened.view.transfer, 0), "not-found");
});

test("what the reader refuses reaches the phone as its own plain words, or as plain words of the OS's: never a raw error", async () => {
  const gone = files.pageRemote("projects:g", "a.pdf", "a.pdf", 10, async () => { throw new ContentError(404, "That file isn’t shared anymore."); }, PHONE, () => true, "")!;
  await refused(() => files.open(gone.ref, PHONE), "not-found", /isn’t shared anymore/);
  const big = files.pageRemote("projects:b", "a.pdf", "a.pdf", 10, async () => { throw new ContentError(413, "That file is too big to open here."); }, PHONE, () => true, "")!;
  await refused(() => files.open(big.ref, PHONE), "too-big");
  const raw = files.pageRemote("projects:r", "a.pdf", "a.pdf", 10, async () => { throw new Error("connect ECONNREFUSED Bearer bwp_0123456789abcdef0123456789abcdef"); }, PHONE, () => true, "")!;
  await assert.rejects(files.open(raw.ref, PHONE), (error: any) => error.kind === "failed" && !/bwp_|ECONNREFUSED/.test(error.message));
  const pdf = files.pageRemote("projects:p", "plan.pdf", "plan.pdf", 4, reader(Buffer.from("%PDF")).read, PHONE, () => true, "")!;
  assert.equal(((await files.open(pdf.ref, PHONE)) as any).view.as, "download");
});

const MiB = 1024 * 1024;
/** A reader that holds each read until it is let go (`release()`), counting how many are going at once. */
function gated(bytes = FILE, etagOf: (n: number) => string | null = () => null) {
  let going = 0, most = 0, calls = 0;
  const waiting: (() => void)[] = [], signals: AbortSignal[] = [];
  const read = async (from: number, size: number, signal?: AbortSignal) => {
    const n = ++calls;
    going++; most = Math.max(most, going);
    if (signal) signals.push(signal);
    try {
      await new Promise<void>((go, stop) => {
        waiting.push(go);
        signal?.addEventListener("abort", () => stop(signal.reason), { once: true });
      });
      return { bytes: bytes.subarray(from, from + size), total: bytes.length, etag: etagOf(n) };
    } finally { going--; }
  };
  return { read, release: () => { for (const go of waiting.splice(0)) go(); }, get most() { return most; }, get calls() { return calls; }, signals, get waiting() { return waiting.length; } };
}
const tick = () => new Promise((done) => setTimeout(done, 5));

test("a disconnect ends the group's transfers at once: a read on its way is aborted, nothing more is sent, nothing is held", async () => {
  const files = makeFiles(() => { throw new Error("unexpected"); }, () => true);
  const r = reader(), g = gated();
  const ref = files.pageRemote("projects:d1", "clip.mp4", "clip.mp4", FILE.length, async (from, size, signal) => (from === 0 ? r.read(from, size) : g.read(from, size, signal)), PHONE, () => true, "", "conn:abc")!;
  const opened = await files.open(ref.ref, PHONE) as any;
  assert.ok((await files.chunk(PHONE, opened.view.transfer, 0)).bytes.length > 0);
  assert.ok(files.remoteLine().bytes > 0, "the first window is held");
  // a part past the first window: the read to the other OS is on its way when the connection is dropped
  const pending = files.chunk(PHONE, opened.view.transfer, 20);
  await tick();
  assert.equal(g.waiting, 1);
  dropRemote("conn:other");
  assert.equal(g.signals[0].aborted, false, "another group's drop touches nothing");
  dropRemote("conn:abc");
  await refused(() => pending, "not-found", /Open this file again/);
  assert.equal(g.signals[0].aborted, true, "the read to the other OS was stopped");
  await refused(() => files.chunk(PHONE, opened.view.transfer, 0), "not-found");
  await refused(() => files.open(ref.ref, PHONE), "not-found");
  assert.deepEqual([files.remoteLine().bytes, files.remoteLine().transfers], [0, 0]);
});

test("switches and the connection are asked again after the read from the other OS, before a byte goes to the phone", async () => {
  const files = makeFiles(() => { throw new Error("unexpected"); }, () => true);
  let on = true;
  const g = gated();
  const ref = files.pageRemote("projects:g1", "clip.mp4", "clip.mp4", FILE.length, g.read, PHONE, () => on, "")!;
  const opening = files.open(ref.ref, PHONE);
  await tick();
  on = false;
  g.release();
  await refused(() => opening, "off");
  on = true;
  const second = files.open(ref.ref, PHONE);
  await tick(); g.release();
  const opened = await second as any;
  const pending = files.chunk(PHONE, opened.view.transfer, 20);
  await tick();
  on = false;
  g.release();
  await refused(() => pending, "off");
  // a note read in place is asked again too
  on = true;
  const note = gated(Buffer.from("# Plan\n"));
  const noteRef = files.pageRemote("projects:g2", "plan.md", "plan.md", 7, note.read, PHONE, () => on, "")!;
  const reading = files.open(noteRef.ref, PHONE);
  await tick(); on = false; note.release();
  await refused(() => reading, "off");
  assert.equal(files.remoteLine().bytes, 0, "nothing is held after the refusals");
});

test("a file version change of the same length (another ETag) ends the transfer instead of splicing two files", async () => {
  let version = "\"v1\"";
  const read = async (from: number, size: number) => ({ bytes: FILE.subarray(from, from + size), total: FILE.length, etag: version });
  const ref = files.pageRemote("projects:e1", "clip.mp4", "clip.mp4", FILE.length, read, PHONE, () => true, "")!;
  const opened = await files.open(ref.ref, PHONE) as any;
  assert.ok((await files.chunk(PHONE, opened.view.transfer, 0)).bytes.equals(FILE.subarray(0, CHUNK)));
  version = "\"v2\"";
  await refused(() => files.chunk(PHONE, opened.view.transfer, 20), "not-found", /changed while it was being sent/);
  await refused(() => files.chunk(PHONE, opened.view.transfer, 0), "not-found");
  // one with no ETag that starts sending one is a change too
  let tagged: string | null = null;
  const read2 = async (from: number, size: number) => ({ bytes: FILE.subarray(from, from + size), total: FILE.length, etag: tagged });
  const ref2 = files.pageRemote("projects:e2", "clip.mp4", "clip.mp4", FILE.length, read2, PHONE, () => true, "")!;
  const opened2 = await files.open(ref2.ref, PHONE) as any;
  tagged = "\"x\"";
  await refused(() => files.range(PHONE, opened2.view.transfer, 2_000_000, 100), "not-found", /changed/);
  // a reader that hands back the wrong length for the part is refused, never passed on
  const short = files.pageRemote("projects:e3", "clip.mp4", "clip.mp4", FILE.length, async (from, size) => ({ bytes: FILE.subarray(from, from + size - 1), total: FILE.length }), PHONE, () => true, "")!;
  await refused(() => files.open(short.ref, PHONE), "failed");
});

test("every remote window together stays within 16 MiB, a finished transfer lets go of its own, and one phone has two reads going at most", async () => {
  const BIG = Buffer.alloc(3 * MiB, 7), transfers: string[] = [];
  const many = makeFiles(() => { throw new Error("unexpected"); }, () => true);
  for (let i = 0; i < 24; i++) {
    const ref = many.pageRemote(`projects:b${i}`, "clip.mp4", "clip.mp4", BIG.length, async (from, size) => ({ bytes: BIG.subarray(from, from + size), total: BIG.length }), `phone-${i}`, () => true, "")!;
    transfers.push(((await many.open(ref.ref, `phone-${i}`)) as any).view.transfer);
    assert.ok(many.remoteLine().bytes <= 16 * MiB, `after ${i + 1}: ${many.remoteLine().bytes}`);
  }
  assert.equal(many.remoteLine().bytes, 16 * MiB, "the oldest windows went to make room");
  // each still reads (its window is read again when it was let go)
  assert.ok((await many.range("phone-0", transfers[0], 10, 10)).bytes.equals(BIG.subarray(10, 20)));
  // a transfer pulled to its end lets go of its window
  const before = many.remoteLine().bytes;
  const end = await many.range("phone-5", transfers[5], BIG.length - 100, 100);
  assert.equal(end.last, true);
  assert.ok(many.remoteLine().bytes < before);

  // one phone: four seeks at once into four files, at most two reads from the other OS going together
  const g = gated(BIG), seeks: Promise<unknown>[] = [], mine: string[] = [];
  const first = async (from: number, size: number, signal?: AbortSignal) => from === 0 ? { bytes: BIG.subarray(0, size), total: BIG.length } : g.read(from, size, signal);
  for (let i = 0; i < 4; i++) {
    const ref = many.pageRemote(`projects:c${i}`, "clip.mp4", "clip.mp4", BIG.length, first, "phone-x", () => true, "")!;
    mine.push(((await many.open(ref.ref, "phone-x")) as any).view.transfer);
  }
  for (const id of mine) seeks.push(many.range("phone-x", id, 2 * MiB + 5, 1000));
  for (let i = 0; i < 20 && g.calls < 4; i++) { await tick(); g.release(); }
  const got = await Promise.all(seeks) as { bytes: Buffer }[];
  assert.ok(got.every((part) => part.bytes.equals(BIG.subarray(2 * MiB + 5, 2 * MiB + 1005))));
  assert.ok(g.most <= 2, `${g.most} reads went at once`);
  assert.equal(many.remoteLine().reading, 0);
});

test("an empty file, seeks at once into one file, and the 4 GiB edge", async () => {
  const empty = files.pageRemote("projects:z", "empty.mp4", "empty.mp4", 0, reader(Buffer.alloc(0)).read, PHONE, () => true, "")!;
  const opened = await files.open(empty.ref, PHONE) as any;
  assert.deepEqual([opened.view.as, opened.file.size], ["media", 0]);
  const part = await files.chunk(PHONE, opened.view.transfer, 0);
  assert.deepEqual([part.bytes.length, part.last, part.total], [0, true, 0]);
  const emptyNote = files.pageRemote("projects:zn", "empty.md", "empty.md", 0, reader(Buffer.alloc(0)).read, PHONE, () => true, "")!;
  assert.deepEqual(((await files.open(emptyNote.ref, PHONE)) as any).view, { as: "markdown", text: "" });

  const r = reader(), ref = files.pageRemote("projects:many", "clip.mp4", "clip.mp4", FILE.length, r.read, PHONE, () => true, "")!;
  const clip = await files.open(ref.ref, PHONE) as any;
  const at = [1_100_000, 2_400_000, 5, 1_900_000, 2_499_990];
  const parts = await Promise.all(at.map((offset) => files.range(PHONE, clip.view.transfer, offset, 4000)));
  for (const [i, offset] of at.entries()) assert.ok(parts[i].bytes.equals(FILE.subarray(offset, offset + 4000)), String(offset));

  // a file of exactly 4 GiB is offered and read at its very end; one byte more is not offered
  const GiB4 = 4 * 1024 ** 3, tail = Buffer.from("0123456789");
  const huge = async (from: number, size: number) => ({ bytes: from >= GiB4 - 10 ? tail.subarray(from - (GiB4 - 10), from - (GiB4 - 10) + size) : Buffer.alloc(Math.min(size, GiB4 - from)), total: GiB4 });
  const four = files.pageRemote("projects:4g", "big.mp4", "big.mp4", GiB4, huge, PHONE, () => true, "")!;
  const big = await files.open(four.ref, PHONE) as any;
  assert.equal(big.file.size, GiB4);
  const last = await files.range(PHONE, big.view.transfer, GiB4 - 10, 10);
  assert.deepEqual([last.bytes.toString(), last.last, last.total], ["0123456789", true, GiB4]);
  const past = await files.range(PHONE, big.view.transfer, GiB4, 10);
  assert.deepEqual([past.bytes.length, past.last], [0, true]);
  assert.equal(files.pageRemote("projects:4g1", "big.mp4", "big.mp4", GiB4 + 1, huge, PHONE, () => true, ""), null);
  // a reader that says the file is over 4 GiB once it is open is refused
  const grows = files.pageRemote("projects:4g2", "big.mp4", "big.mp4", 10, async () => ({ bytes: Buffer.alloc(0), total: GiB4 + 1 }), PHONE, () => true, "")!;
  await refused(() => files.open(grows.ref, PHONE), "failed");
});

test("a page's secret goes out in a transfer with a fixed end: pulling it doesn't keep it alive", async () => {
  const words = Buffer.from("x".repeat(100_000));
  const fixed = files.download(PHONE, () => words, words.length, Date.now() + 150);
  await files.chunk(PHONE, fixed, 0);
  await new Promise((done) => setTimeout(done, 100));
  await files.chunk(PHONE, fixed, 1);
  await new Promise((done) => setTimeout(done, 80));
  await refused(() => files.chunk(PHONE, fixed, 0), "not-found");
  const plain = files.download(PHONE, () => words, words.length);
  await new Promise((done) => setTimeout(done, 200));
  assert.equal((await files.chunk(PHONE, plain, 0)).bytes.length, CHUNK);
});
