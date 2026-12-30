// Core phone-page media refs (`files.pageMedia` / `ctx.ref.media`): streams gated audio bytes without exposing disk
// paths, refuses once the area switches off, refuses export, and rejects missing or oversized clips.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";

const box = await sandbox(), dir = box.dir;
configure(box, (cfg) => {
  cfg.instance = { product: "Sample OS", owner: "Alex" };
  cfg.features = { appLine: true, files: false };
});
useSandbox(box);
after(() => rmSync(dir, { recursive: true, force: true }));

const { makeFiles } = await import("../server/app-line/files.ts");

test("pageMedia serves gated audio even when Files is off, and stops when its own area turns off", async () => {
  const files = makeFiles(() => { throw new Error("unused"); });
  let on = true;
  const clip = Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00fake-mp3-audio-bytes-1234567890");
  const ref = files.pageMedia("phone:vm:1", "Voicemail from Harbor Bakery", "voicemail-1.mp3", clip.length, () => clip, "dev-1", () => on, "Business line");
  assert.ok(ref);
  assert.equal(ref.kind, "audio");
  assert.equal(ref.mime, "audio/mpeg");
  assert.equal(ref.name, "Voicemail from Harbor Bakery");

  const opened = await files.open(ref.ref, "dev-1");
  assert.equal(opened.view.as, "media");
  assert.equal(opened.view.mime, "audio/mpeg");
  const part = await files.chunk("dev-1", opened.view.transfer, 0);
  assert.equal(part.last, true);
  assert.deepEqual(part.bytes, clip);

  // Another device cannot open this ref
  await assert.rejects(() => files.open(ref.ref, "dev-2"), (e: any) => e.kind === "not-found");
  // Page media cannot be exported through files.export
  await assert.rejects(() => files.export(ref.ref, new AbortController().signal), (e: any) => e.kind === "off");

  // Switching the area off refuses both opening and reading further chunks
  on = false;
  await assert.rejects(() => files.open(ref.ref, "dev-1"), (e: any) => e.kind === "off");
  await assert.rejects(() => files.chunk("dev-1", opened.view.transfer, 0), (e: any) => e.kind === "off");
});

test("pageMedia rejects oversized or vanished clips cleanly", async () => {
  const files = makeFiles(() => { throw new Error("unused"); });
  assert.equal(files.pageMedia("phone:big", "Huge", "big.mp3", 20 * 1024 * 1024, () => Buffer.alloc(1), "dev-1", () => true, "Business line"), null);

  const gone = files.pageMedia("phone:gone", "Gone", "gone.mp3", 128, () => null, "dev-1", () => true, "Business line");
  assert.ok(gone);
  await assert.rejects(() => files.open(gone.ref, "dev-1"), (e: any) => e.kind === "not-found");
});
