import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { privateStore } from "../server/private-store.ts";
import { appendPart, blob, digest, stillLine, thumbnail, THUMB_BYTES } from "../server/message-blobs.ts";

test("private spool resumes the synced prefix, checks repeated parts and strips picture metadata", async t => {
  const dir = mkdtempSync(join(tmpdir(), "album-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const png = await sharp({ create: { width: 600, height: 800, channels: 3, background: "pink" } }).withMetadata().png().toBuffer();
  const id = "slot";
  appendPart(privateStore(dir), id, 0, png.subarray(0, 100));
  const disk = privateStore(dir);
  appendPart(disk, id, 100, png.subarray(0, 100), true);
  assert.throws(() => appendPart(disk, id, 100, Buffer.alloc(100), true));
  appendPart(disk, id, 100, png.subarray(100));
  assert.deepEqual(disk.range(blob(id), 90, 30), png.subarray(90, 120));
  assert.equal(disk.used(), png.length);
  assert.equal((await digest(disk, id, png.length)).length, 64);
  const preview = await thumbnail(disk, id, "image/png");
  const info = await sharp(preview).metadata();
  assert.ok(preview.length <= THUMB_BYTES && info.height <= 720 && !info.exif && !info.icc);
  await assert.rejects(thumbnail(disk, id, "image/jpeg"));
});

test("a picture's preview is sharp enough to fill the chat's picture face and still fits one read", async t => {
  const dir = mkdtempSync(join(tmpdir(), "album-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const disk = privateStore(dir);
  const edge = async (id: string, picture: Buffer) => {
    appendPart(disk, id, 0, picture);
    const preview = await thumbnail(disk, id, "image/jpeg");
    const info = await sharp(preview).metadata();
    assert.ok(preview.length <= THUMB_BYTES, `the preview is ${preview.length} bytes`);
    return Math.max(info.width!, info.height!);
  };
  const calm = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "teal" } }).jpeg().toBuffer();
  assert.equal(await edge("calm", calm), 720, "a large picture's preview is 720 on its long edge");
  // Noise is the worst a camera can do to a JPEG: the preview steps down until it fits, and is still a picture.
  const busy = await sharp(randomBytes(1600 * 1200 * 3), { raw: { width: 1600, height: 1200, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  const stepped = await edge("busy", busy);
  assert.ok(stepped >= 160 && stepped <= 720, `the busy picture's preview is ${stepped} on its long edge`);
  const small = await sharp({ create: { width: 300, height: 200, channels: 3, background: "teal" } }).jpeg().toBuffer();
  assert.equal(await edge("small", small), 300, "a small picture is never blown up");
});

test("stills are made one at a time: the same one once, a full line turns the next away, one nobody waits for is never made", async () => {
  const stills = stillLine(3), made: string[] = [], going = { now: 0, most: 0 };
  const open: Record<string, () => void> = {};
  const make = (key: string) => () => new Promise<Buffer>((ok) => {
    made.push(key); going.most = Math.max(going.most, ++going.now);
    open[key] = () => { going.now--; ok(Buffer.from(key)); };
  });
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setImmediate(r)); assert.ok(ok()); };
  const one = stills("one", make("one")), same = stills("one", make("one"));
  const gone = new AbortController();
  const two = stills("two", make("two"), gone.signal), three = stills("three", make("three"));
  assert.equal(await stills("four", make("four")), undefined, "three are in line: the fourth is turned away, not kept");
  await until(() => !!open.one);
  gone.abort();
  await assert.rejects(two, { name: "AbortError" });
  const five = stills("five", make("five")); // (the place that one gave up)
  open.one();
  assert.deepEqual([String(await one), String(await same)], ["one", "one"]);
  await until(() => !!open.three); open.three(); assert.equal(String(await three), "three");
  await until(() => !!open.five); open.five(); assert.equal(String(await five), "five");
  assert.deepEqual(made, ["one", "three", "five"]);
  assert.equal(going.most, 1);
  const bad = stills("bad", async () => { throw new Error("torn"); }), next = stills("next", async () => Buffer.from("next"));
  await assert.rejects(bad, /torn/);
  assert.equal(String(await next), "next", "one that can't be made doesn't hold up the rest");
  await assert.rejects(stills("late", make("late"), gone.signal), { name: "AbortError" });
  assert.ok(!made.includes("late"));
});
