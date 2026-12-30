// The small version of a catalog picture (server/app-line/files.ts `smallReference`): who may have one, and every
// way a read of one is refused. Made-up files in a throwaway Library; no server is started.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";
import { square } from "./phone-pages/library.ts";

process.env.UV_THREADPOOL_SIZE ??= "8"; // (as server/start.ts has it: how many reads of one shared folder go at once hangs on it)
const box = await sandbox(), dir = box.dir, data = join(dir, "data");
configure(box, (cfg) => { cfg.instance = { product: "Sample OS", owner: "Alex" }; cfg.features = { appLine: true }; });
useSandbox(box);
after(() => rmSync(dir, { recursive: true, force: true }));

const features = await import("../server/features.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
const files = makeFiles(() => { throw new Error("no talk attachments here"); });
const lib = (name: string) => join(box.library, name);
const offer = async (name: string, device = "phone-1") => files.catalogReference({ path: lib(name), root: box.library, area: "library", where: "Library" }, device);
const rejects = (run: Promise<unknown>, kind: string, say?: RegExp) => assert.rejects(run, (error: any) => error.kind === kind && (!say || say.test(error.message)));
// a small version is kept in memory only: nothing is ever written for a phone that looks
const thumbs = () => existsSync(join(data, ".thumbs")) ? readdirSync(join(data, ".thumbs")) : [];

writeFileSync(lib("Plate.png"), await square("#f5b301", 900));
writeFileSync(lib("Sign.png"), await square("#c0392b"));
writeFileSync(lib("Notes.md"), "# Notes");
writeFileSync(lib("Shelf.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');
mkdirSync(join(dir, "outside"));
writeFileSync(join(dir, "outside", "Private.png"), await square("#000000"));

test("a small version is offered only for a picture this phone was offered, and is made when it is first opened", async () => {
  const plate = (await offer("Plate.png"))!, little = files.smallReference(plate.ref, "phone-1")!;
  assert.deepEqual([little.kind, little.mime, little.fileName, little.where, little.size], ["picture", "image/webp", "Plate.webp", "Library", 0]);
  assert.notEqual(little.ref, plate.ref);
  assert.equal(files.smallReference(plate.ref, "phone-1")!.ref, little.ref, "asked twice, it is the same one");
  assert.deepEqual(thumbs(), [], "nothing is made until a phone opens it");

  assert.equal(files.smallReference(plate.ref, "phone-2"), null, "another phone's picture");
  assert.equal(files.smallReference("no-such-ref", "phone-1"), null);
  assert.equal(files.smallReference(little.ref, "phone-1"), null, "a small version has no small version");
  assert.equal(files.smallReference((await offer("Notes.md"))!.ref, "phone-1"), null, "not a picture");
  assert.equal(files.smallReference((await offer("Shelf.svg"))!.ref, "phone-1"), null, "a drawing is never made small");
  const words = files.pageText("library:report", "Report", "Some words.", () => "Some words.", "phone-1", () => true, "Library");
  assert.equal(files.smallReference(words.ref, "phone-1"), null, "a page's own words");

  const opened = await files.open(little.ref, "phone-1");
  assert.deepEqual([opened.view.as, (opened.view as { mime: string }).mime], ["media", "image/webp"]);
  assert.deepEqual(thumbs(), [], "the small version is made from the picture's own bytes and kept in memory");
  const { bytes, last } = await files.chunk("phone-1", (opened.view as { transfer: string }).transfer, 0);
  assert.deepEqual([bytes.subarray(0, 4).toString(), bytes.subarray(8, 12).toString(), last, bytes.length], ["RIFF", "WEBP", true, opened.file.size]);
  const { default: sharp } = await import("sharp");
  assert.equal((await sharp(bytes).metadata()).width, 480, "it is the small one, not the picture itself");

  await rejects(files.open(little.ref, "phone-2"), "not-found");
  await rejects(files.chunk("phone-2", (opened.view as { transfer: string }).transfer, 0), "not-found");
  await rejects(files.export(little.ref, new AbortController().signal), "off", /picture itself/);
});

test("a read is refused when the area or Files is off, and when the picture is gone, moved out, a link, not a picture or too large", async () => {
  const sign = (await offer("Sign.png"))!, little = files.smallReference(sign.ref, "phone-1")!;
  const opened = await files.open(little.ref, "phone-1"), transfer = (opened.view as { transfer: string }).transfer;
  assert.ok((await files.chunk("phone-1", transfer, 0)).bytes.length);

  for (const area of ["library", "files"] as const) {
    features.set({ [area]: false });
    try {
      await rejects(files.open(little.ref, "phone-1"), "off");
      await rejects(files.chunk("phone-1", transfer, 0), "off");
    } finally { features.set({ [area]: true }); }
  }
  assert.ok((await files.chunk("phone-1", transfer, 0)).bytes.length);

  // the picture is swapped for a link that leads out of the Library
  renameSync(lib("Sign.png"), lib("Sign kept.png"));
  symlinkSync(join(dir, "outside", "Private.png"), lib("Sign.png"));
  await rejects(files.open(little.ref, "phone-1"), "not-found");
  await rejects(files.chunk("phone-1", transfer, 0), "not-found");
  // the picture is gone
  unlinkSync(lib("Sign.png"));
  await assert.rejects(files.open(little.ref, "phone-1"));
  await assert.rejects(files.chunk("phone-1", transfer, 0));
  // a link inside the Library named like a picture, leading to something that is not one
  symlinkSync(lib("Notes.md"), lib("Sign.png"));
  await rejects(files.open(little.ref, "phone-1"), "not-found");
  unlinkSync(lib("Sign.png"));
  renameSync(lib("Sign kept.png"), lib("Sign.png"));
  assert.equal((await files.open(little.ref, "phone-1")).view.as, "media");

  // too large to make small: refused before anything reads it
  writeFileSync(lib("Wall.png"), "");
  truncateSync(lib("Wall.png"), 33 * 1024 * 1024);
  const before = thumbs().length;
  await rejects(files.open(files.smallReference((await offer("Wall.png"))!.ref, "phone-1")!.ref, "phone-1"), "too-big");
  assert.equal(thumbs().length, before);
});

test("a small version always comes from the picture as it is now: another picture under the same name ends the transfer", async () => {
  const plate = (await offer("Plate.png"))!, little = files.smallReference(plate.ref, "phone-1")!;
  const opened = await files.open(little.ref, "phone-1"), transfer = (opened.view as { transfer: string }).transfer;
  assert.equal((await files.chunk("phone-1", transfer, 0)).bytes.subarray(0, 4).toString(), "RIFF");
  renameSync(lib("Plate.png"), lib("Plate kept.png"));
  writeFileSync(lib("Plate.png"), await square("#000000", 900));
  await rejects(files.chunk("phone-1", transfer, 0), "not-found", /changed while it was being sent/);
  await rejects(files.chunk("phone-1", transfer, 0), "not-found", /Open this file again/);
  unlinkSync(lib("Plate.png"));
  renameSync(lib("Plate kept.png"), lib("Plate.png"));
  assert.equal((await files.open(little.ref, "phone-1")).view.as, "media");
  assert.deepEqual(thumbs(), []);
});

test("relisting a replaced picture issues fresh references for both versions of its size", async () => {
  const path = lib("New picture.png");
  writeFileSync(path, await square("#f5b301"));
  const original = (await offer("New picture.png"))!;
  const thumbnail = files.smallReference(original.ref, "phone-1")!;
  renameSync(path, path + ".kept");
  writeFileSync(path, await square("#000000"));
  await rejects(files.open(thumbnail.ref, "phone-1"), "not-found");
  const replacement = (await offer("New picture.png"))!;
  const newThumbnail = files.smallReference(replacement.ref, "phone-1")!;
  assert.notEqual(replacement.ref, original.ref);
  assert.notEqual(newThumbnail.ref, thumbnail.ref);
  await rejects(files.open(original.ref, "phone-1"), "not-found");
  await rejects(files.open(thumbnail.ref, "phone-1"), "not-found");
  assert.equal((await files.open(newThumbnail.ref, "phone-1")).view.as, "media");
});

test("pending document reads keep their own bounded slots and can be retried after a phone gives up", async (t) => {
  const note = (await offer("Notes.md"))!;
  const page = files.smallReference(note.ref, "phone-1", true)!;
  const plate = files.smallReference((await offer("Plate.png"))!.ref, "phone-1")!;
  const example = await open(lib("Notes.md"));
  const proto: FileHandle = Object.getPrototypeOf(example);
  await example.close();
  const started = Promise.withResolvers<void>();
  const reads: { handle: FileHandle; finish: () => void }[] = [];
  const read = t.mock.method(proto, "read", function (this: FileHandle) {
    return new Promise((resolve) => {
      reads.push({ handle: this, finish: () => resolve({ bytesRead: 0 }) });
      if (reads.length === 2) started.resolve();
    });
  });
  const controller = new AbortController();
  const pending = [1, 2].map(() => assert.rejects(files.open(page.ref, "phone-1", controller.signal), /phone moved on/));
  try {
    await started.promise;
    assert.equal((await files.open(plate.ref, "phone-1")).view.as, "media");
    await rejects(files.open(page.ref, "phone-1"), "not-found", /document has no picture/);
    controller.abort(new Error("phone moved on"));
    await Promise.all(pending);
    assert.ok(reads.every(({ handle }) => handle.fd >= 0));
    await rejects(files.open(page.ref, "phone-1"), "not-found", /document has no picture/);
  } finally {
    controller.abort(new Error("phone moved on"));
    read.mock.restore();
    for (const { finish } of reads) finish();
  }
  // The read's place comes free a moment after its file is closed, so ask until it is there, as a phone does.
  const again = async () => {
    for (let i = 0; ; i++) {
      try { return await files.open(page.ref, "phone-1"); }
      catch (error: any) {
        if (i === 400 || error.kind !== "not-found") throw error;
        await new Promise((done) => setTimeout(done, 5));
      }
    }
  };
  assert.equal((await again()).view.as, "media");
  for (let i = 0; i < 400 && reads.some(({ handle }) => handle.fd >= 0); i++) await new Promise((done) => setTimeout(done, 5));
  assert.ok(reads.every(({ handle }) => handle.fd < 0));
});
