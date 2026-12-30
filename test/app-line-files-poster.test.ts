// A video's small version (its poster frame, server/app-line/poster.ts) and random-access reads of a transfer
// (`range`, what the home's direct route plays a video from). Made-up clips made by ffmpeg in a throwaway Library;
// no server is started. Without ffmpeg on this machine the poster tests are skipped; the range tests still run.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox(), dir = box.dir;
configure(box, (cfg) => { cfg.instance = { product: "Sample OS", owner: "Alex" }; cfg.features = { appLine: true }; });
useSandbox(box);
after(() => rmSync(dir, { recursive: true, force: true }));

const features = await import("../server/features.ts");
const { makeFiles, MAX_RANGE_CHUNK } = await import("../server/app-line/files.ts");
const files = makeFiles(() => { throw new Error("no talk attachments here"); });
const lib = (name: string) => join(box.library, name);
const offer = async (name: string, device = "phone-1") => (await files.catalogReference({ path: lib(name), root: box.library, area: "library", where: "Library" }, device))!;
const rejects = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
const transferOf = (view: { as: string }) => (view as { transfer: string }).transfer;

let ffmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { ffmpeg = false; }
const clip = (name: string, seconds: number) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=10",
  "-t", String(seconds), "-pix_fmt", "yuv420p", lib(name)]);
if (ffmpeg) { clip("Walkthrough.mp4", 2); clip("Blink.mp4", 0.4); clip("Second take.mp4", 2); }
writeFileSync(lib("Damaged.mp4"), Buffer.alloc(4096, 7));
// a playlist wearing a video's name: read as a playlist, it would make ffmpeg open a file of its own choosing. (Two
// things stop it: poster.ts names the demuxer from the extension, and ffmpeg 6.1 itself won't take a playlist from a
// name without .m3u8. This holds the outcome, whichever one does it.)
// (a real video segment where ffmpeg is: a probe that followed the playlist would make a poster of it)
if (ffmpeg) execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10", "-t", "2", "-f", "mpegts", join(dir, "private.ts")]);
else writeFileSync(join(dir, "private.ts"), Buffer.alloc(1024, 1));
writeFileSync(lib("Playlist.mp4"), `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nfile://${join(dir, "private.ts")}\n#EXT-X-ENDLIST\n`);
writeFileSync(lib("Theme.mp3"), Buffer.alloc(2048, 3));
writeFileSync(lib("Notes.md"), "# Notes");
const big = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 251));
writeFileSync(lib("Long recording.wav"), big);
const empty = join(dir, "no-tools");
mkdirSync(empty);
const withoutFfmpeg = async <T>(run: () => Promise<T>) => {
  const path = process.env.PATH;
  process.env.PATH = empty;
  try { return await run(); } finally { process.env.PATH = path; }
};

test("a video gets a small version: its poster frame, a WebP 320 wide, made from the video's own bytes", { skip: !ffmpeg && "no ffmpeg here" }, async () => {
  const video = await offer("Walkthrough.mp4"), little = files.smallReference(video.ref, "phone-1")!;
  assert.equal(video.kind, "video");
  assert.deepEqual([little.kind, little.mime, little.fileName, little.size], ["video", "image/webp", "Walkthrough.webp", 0]);
  assert.equal(files.smallReference(video.ref, "phone-2"), null, "another phone's video");
  const opened = await files.open(little.ref, "phone-1");
  assert.deepEqual([opened.view.as, (opened.view as { mime: string }).mime], ["media", "image/webp"]);
  const { bytes, last } = await files.chunk("phone-1", transferOf(opened.view), 0);
  assert.deepEqual([bytes.subarray(0, 4).toString(), bytes.subarray(8, 12).toString(), last, bytes.length], ["RIFF", "WEBP", true, opened.file.size]);
  const { default: sharp } = await import("sharp");
  const shape = await sharp(bytes).metadata();
  assert.deepEqual([shape.width, shape.height], [320, 180]);

  // kept by the video's version: asked again with no ffmpeg at all, the same picture comes back
  const again = await withoutFfmpeg(() => files.open(little.ref, "phone-1"));
  assert.deepEqual((await files.chunk("phone-1", transferOf(again.view), 0)).bytes, bytes);
});

test("a video of an odd shape still gives a small poster: never wider than 320 or taller than 568", { skip: !ffmpeg && "no ffmpeg here" }, async () => {
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=16x4000:rate=10", "-t", "2", "-pix_fmt", "yuv420p", lib("Tall.mp4")]);
  const little = files.smallReference((await offer("Tall.mp4")).ref, "phone-1")!;
  const opened = await files.open(little.ref, "phone-1");
  const { default: sharp } = await import("sharp");
  const shape = await sharp((await files.chunk("phone-1", transferOf(opened.view), 0)).bytes).metadata();
  assert.ok(shape.width! <= 320 && shape.height! <= 568, `${shape.width} x ${shape.height}`);
});

test("a clip shorter than a second gets its first frame", { skip: !ffmpeg && "no ffmpeg here" }, async () => {
  const little = files.smallReference((await offer("Blink.mp4")).ref, "phone-1")!;
  const opened = await files.open(little.ref, "phone-1");
  assert.equal((await files.chunk("phone-1", transferOf(opened.view), 0)).bytes.subarray(8, 12).toString(), "WEBP");
});

test("no poster: a damaged video, a playlist dressed as one, a machine without ffmpeg; and nothing else is offered one", async () => {
  for (const name of ["Damaged.mp4", "Playlist.mp4"]) {
    const little = files.smallReference((await offer(name)).ref, "phone-1")!;
    assert.ok(little, `${name} is offered a small version, which may turn out to be none`);
    await rejects(files.open(little.ref, "phone-1"), "not-found", /no picture to show/);
    // (remembered: no second try until the file changes)
    await rejects(files.open(little.ref, "phone-1"), "not-found", /no picture to show/);
  }
  assert.equal(files.smallReference((await offer("Theme.mp3")).ref, "phone-1"), null, "audio");
  assert.equal(files.smallReference((await offer("Notes.md")).ref, "phone-1"), null, "a note");
});

test("a poster is refused when Files or the area is off, and when the video was replaced since it was offered", { skip: !ffmpeg && "no ffmpeg here" }, async () => {
  const little = files.smallReference((await offer("Second take.mp4")).ref, "phone-1")!;
  for (const area of ["library", "files"] as const) {
    features.set({ [area]: false });
    try { await rejects(files.open(little.ref, "phone-1"), "off"); } finally { features.set({ [area]: true }); }
  }
  renameSync(lib("Second take.mp4"), lib("Second take kept.mp4"));
  clip("Second take.mp4", 1);
  await rejects(files.open(little.ref, "phone-1"), "not-found");
  unlinkSync(lib("Second take.mp4"));
  renameSync(lib("Second take kept.mp4"), lib("Second take.mp4"));
});

test("range: any part of a transfer, from the checked file, with its whole size", async () => {
  const file = await offer("Long recording.wav"), opened = await files.open(file.ref, "phone-1");
  assert.deepEqual([opened.view.as, (opened.view as { mime: string }).mime, opened.file.size], ["media", "audio/wav", big.length]);
  const transfer = transferOf(opened.view);
  const start = await files.range("phone-1", transfer, 0, 1000);
  assert.deepEqual([start.bytes, start.total, start.last], [big.subarray(0, 1000), big.length, false]);
  const middle = await files.range("phone-1", transfer, 123_457, 65_536);
  assert.deepEqual([middle.bytes, middle.last], [big.subarray(123_457, 123_457 + 65_536), false]);
  const end = await files.range("phone-1", transfer, big.length - 10, 4096);
  assert.deepEqual([end.bytes, end.total, end.last], [big.subarray(big.length - 10), big.length, true]);
  const whole = await files.range("phone-1", transfer, 0, MAX_RANGE_CHUNK);
  assert.deepEqual([whole.bytes.length, whole.last], [big.length, true]);
  const past = await files.range("phone-1", transfer, big.length + 5, 100);
  assert.deepEqual([past.bytes.length, past.total, past.last], [0, big.length, true]);
  // the ordinary parts still read the same file
  assert.deepEqual((await files.chunk("phone-1", transfer, 1, 1000)).bytes, big.subarray(1000, 2000));

  for (const [offset, length] of [[-1, 10], [0, 0], [0, -5], [0, MAX_RANGE_CHUNK + 1], [0.5, 10], [0, Number.NaN], [Number.MAX_SAFE_INTEGER + 2, 10]])
    await rejects(files.range("phone-1", transfer, offset, length), "failed", /smaller part/);
  await rejects(files.range("phone-2", transfer, 0, 10), "not-found", /Open this file again/);
  await rejects(files.range("phone-1", "0".repeat(32), 0, 10), "not-found");
});

test("range: refused with Files or the area off, and ended for good when the file changes", async () => {
  writeFileSync(lib("Changing.wav"), big);
  const transfer = transferOf((await files.open((await offer("Changing.wav")).ref, "phone-1")).view);
  for (const area of ["library", "files"] as const) {
    features.set({ [area]: false });
    try { await rejects(files.range("phone-1", transfer, 0, 10), "off"); } finally { features.set({ [area]: true }); }
  }
  assert.equal((await files.range("phone-1", transfer, 0, 10)).bytes.length, 10);
  writeFileSync(lib("Changing.wav"), Buffer.concat([big, Buffer.from("more")]));
  await rejects(files.range("phone-1", transfer, 0, 10), "not-found", /changed while it was being sent/);
  await rejects(files.range("phone-1", transfer, 0, 10), "not-found", /Open this file again/);
  assert.deepEqual(readFileSync(lib("Changing.wav")).subarray(-4).toString(), "more");
});

// A stand-in ffmpeg that writes down that it was started, then waits (up to 4 s) for RELEASE and fails, as a
// damaged video would. (The poster's child gets only PATH, HOME and LANG, so where it writes is written into it.)
const fakeDir = join(dir, "fake-ffmpeg"), started = join(fakeDir, "started.log"), release = join(fakeDir, "RELEASE");
mkdirSync(fakeDir);
writeFileSync(join(fakeDir, "ffmpeg"), `#!/bin/sh\necho started >> '${started}'\ni=0\nwhile [ ! -e '${release}' ] && [ $i -lt 200 ]; do sleep 0.02; i=$((i+1)); done\nexit 1\n`, { mode: 0o755 });
const startedCount = () => { try { return readFileSync(started, "utf8").split("\n").filter(Boolean).length; } catch { return 0; } };
const withFakeFfmpeg = async <T>(run: () => Promise<T>) => {
  const path = process.env.PATH;
  process.env.PATH = `${fakeDir}:${path}`;
  try { return await run(); } finally { process.env.PATH = path; rmSync(started, { force: true }); rmSync(release, { force: true }); }
};
const until = async (done: () => boolean, what: string) => {
  for (const end = Date.now() + 3000; !done();) { if (Date.now() > end) assert.fail(what); await new Promise((go) => setTimeout(go, 10)); }
};
const openFds = () => readdirSync("/proc/self/fd").length;

test("a look given up before it starts never starts ffmpeg, and is not remembered as a video with no poster", async () => {
  const { posterOf } = await import("../server/app-line/poster.ts");
  writeFileSync(lib("Given up.mp4"), Buffer.alloc(4096, 8));
  await withFakeFfmpeg(async () => {
    const fd = openSync(lib("Given up.mp4"), "r");
    try { assert.equal(await posterOf(fd, "Given up.mp4", AbortSignal.abort()), null); } finally { closeSync(fd); }
    const little = files.smallReference((await offer("Given up.mp4")).ref, "phone-1")!;
    await assert.rejects(files.open(little.ref, "phone-1", AbortSignal.abort()), { name: "AbortError" });
    assert.equal(startedCount(), 0, "ffmpeg was never started");
    assert.deepEqual(files.smallLine(), { making: 0, waiting: 0 });
    // asked again for real, it is tried (and, the stand-in failing, then remembered)
    writeFileSync(release, "");
    await rejects(files.open(little.ref, "phone-1"), "not-found", /no picture to show/);
    assert.equal(startedCount(), 2, "a second in, then the first frame");
  });
});

test("two small versions are made at once and 24 wait, holding no open file; more are told to wait; one given up leaves the line", { skip: process.platform !== "linux" && "counts /proc/self/fd" }, async () => {
  writeFileSync(lib("Busy.mp4"), Buffer.alloc(4096, 6));
  const little = files.smallReference((await offer("Busy.mp4")).ref, "phone-1")!;
  await withFakeFfmpeg(async () => {
    const making = [files.open(little.ref, "phone-1"), files.open(little.ref, "phone-1")];
    for (const run of making) run.catch(() => {});
    await until(() => startedCount() === 2 && files.smallLine().making === 2, "two are being made");
    const fds = openFds(), stops = Array.from({ length: 24 }, () => new AbortController());
    const queued = stops.map((stop) => files.open(little.ref, "phone-1", stop.signal));
    for (const run of queued) run.catch(() => {});
    await until(() => files.smallLine().waiting === 24, "24 wait");
    assert.ok(openFds() - fds < 4, `waiting looks hold no file open (${openFds() - fds} more)`);
    await rejects(files.open(little.ref, "phone-1"), "busy", /Try again in a moment/);
    assert.equal(files.smallLine().waiting, 24, "the one turned away isn't in the line");

    for (const stop of stops) stop.abort();
    for (const run of queued) await assert.rejects(run, { name: "AbortError" });
    assert.deepEqual(files.smallLine(), { making: 2, waiting: 0 });
    writeFileSync(release, "");
    for (const run of making) await rejects(run, "not-found", /no picture to show/);
    assert.deepEqual(files.smallLine(), { making: 0, waiting: 0 });
    assert.equal(startedCount(), 4, "only the two being made ever started ffmpeg (twice each: a second in, then the first frame)");
  });
});

// (last: once ffmpeg is found missing, no video is offered a poster for a while)
test("on a machine without ffmpeg a video has no poster, and after the first miss none is offered", async () => {
  const video = await offer(ffmpeg ? "Walkthrough.mp4" : "Damaged.mp4");
  writeFileSync(lib("Third take.mp4"), readFileSync(ffmpeg ? lib("Walkthrough.mp4") : lib("Damaged.mp4")));
  const little = files.smallReference((await offer("Third take.mp4")).ref, "phone-1")!;
  await withoutFfmpeg(() => rejects(files.open(little.ref, "phone-1"), "not-found", /no picture to show/));
  assert.equal(files.smallReference(video.ref, "phone-1"), null, "the row keeps its Video tag");
});
