// An owner's profile picture should reach the phone through the same roster as a skin portrait.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { configure, sandbox, useSandbox } from "./helpers.ts";
import { square } from "./phone-pages/library.ts";

const box = await sandbox(), skin = join(box.dir, "skin");
after(() => rmSync(box.dir, { recursive: true, force: true }));
const base = await square("#903bbb"), first = await square("#eaa300"), second = await square("#663399");
mkdirSync(skin);
writeFileSync(join(skin, "face.png"), base);
writeFileSync(join(skin, "skin.json"), JSON.stringify({ name: "Test", portraits: { sam: "face.png" } }));
configure(box, (cfg) => {
  cfg.instance = { owner: "Alex", product: "Test OS" };
  cfg.hermes = { profiles: [{ id: "default", name: "Sam" }, { id: "second", name: "Lee" }] };
  cfg.skin = skin;
  cfg.features = { crew: true, files: true, appLine: true };
});
useSandbox(box);
const layout = await import("../server/layout.ts");
const features = await import("../server/features.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
const { agents } = await import("../server/app-line/appearance.ts");
const channel = () => makeFiles(() => { throw new Error("No attachments"); });
const files = channel(), phone = "test-phone";
const picture = (line = files) => agents(line, phone).find((a) => a.main)?.avatar;
async function openFace() {
  const face = picture();
  assert.ok(face, "The primary agent has a portrait in the phone roster");
  const { view } = await files.open(face.ref, phone);
  assert.equal(view.as, "media");
  assert.equal(view.mime, "image/png");
  return { ref: face.ref, transfer: view.transfer };
}

test("an uploaded profile picture replaces the skin portrait, follows changes and restores the skin on reset", async () => {
  const original = await openFace();
  assert.deepEqual((await files.chunk(phone, original.transfer, 0)).bytes, base);
  layout.savePicture("image/png", first);
  const upload = await openFace();
  assert.notEqual(upload.ref, original.ref);
  assert.equal(picture(channel())?.ref, upload.ref);
  assert.equal(agents(files, phone).find((a) => !a.main)?.avatar, null);
  assert.deepEqual((await files.chunk(phone, upload.transfer, 0)).bytes, first);
  layout.savePicture("image/png", second);
  const changed = await openFace();
  assert.notEqual(changed.ref, upload.ref);
  await assert.rejects(files.open(upload.ref, phone));
  await assert.rejects(files.chunk(phone, upload.transfer, 0));
  assert.deepEqual((await files.chunk(phone, changed.transfer, 0)).bytes, second);
  features.set({ files: false });
  try {
    assert.equal(picture(), null);
    await assert.rejects(files.chunk(phone, changed.transfer, 0));
  } finally { features.set({ files: true }); }
  layout.clearPicture();
  await assert.rejects(files.open(changed.ref, phone));
  const restored = await openFace();
  assert.equal(restored.ref, original.ref);
  assert.deepEqual((await files.chunk(phone, restored.transfer, 0)).bytes, base);
});
