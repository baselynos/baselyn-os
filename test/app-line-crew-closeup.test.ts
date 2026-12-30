// The OS draws each stock crew picture zoomed to head and shoulders; the phone is now sent that same closeup, cut
// from the file with the one table the OS's Portrait reads (src/lib/crew-closeup.ts). An owner's upload or a skin's own
// portrait still goes as given.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import sharp from "sharp";
import { configure, sandbox, useSandbox } from "./helpers.ts";
import { CREW_CLOSEUPS, closeupBox, closeupOf } from "../src/lib/crew-closeup.ts";

const REPO = resolve(import.meta.dirname, "..");
const box = await sandbox(), skin = join(box.dir, "skin");
after(() => rmSync(box.dir, { recursive: true, force: true }));
const square = (colour: string) => sharp({ create: { width: 64, height: 64, channels: 3, background: colour } }).png().toBuffer();
const skinFace = await square("#903bbb"), upload = await square("#eaa300");
mkdirSync(skin);
writeFileSync(join(skin, "face.png"), skinFace);
// The skin brings its own picture of Otto only: every other crew member keeps the stock picture.
writeFileSync(join(skin, "skin.json"), JSON.stringify({ name: "Test", portraits: { ops: "face.png" } }));
configure(box, (cfg) => {
  // The owner's own OS (the sandbox's instance block is his, stock: true)
  assert.equal(cfg.instance?.stock, true, "the sandbox is Bruce's own OS");
  cfg.hermes = { profiles: [{ id: "default", name: "Mira" }, { id: "research", name: "Jade" }, { id: "creative", name: "Apollo" },
    { id: "ops", name: "Otto" }, { id: "builder", name: "Vulcan" }, { id: "extra", name: "Sam" }] };
  cfg.skin = skin;
  cfg.features = { crew: true, files: true, appLine: true };
});
useSandbox(box);
const layout = await import("../server/layout.ts");
const features = await import("../server/features.ts");
const { makeFiles } = await import("../server/app-line/files.ts");
const { agents } = await import("../server/app-line/appearance.ts");
const { stockPortrait, stockCloseup } = await import("../server/app-line/stock-portrait.ts");
const { fileIdentity } = await import("../server/app-line/fence.ts");
const channel = () => makeFiles(() => { throw new Error("No attachments"); });
const files = channel(), phone = "test-phone";
const avatar = (id: string, line = files) => agents(line, phone).find((a) => a.id === id)?.avatar ?? null;
async function bytesOf(id: string) {
  const face = avatar(id);
  assert.ok(face, `${id} has a picture in the phone roster`);
  const { file, view } = await files.open(face.ref, phone);
  assert.equal(view.as, "media");
  assert.equal(view.mime, "image/png");
  const parts: Buffer[] = [];
  for (let seq = 0, got = 0; got < file.size; seq++) {
    const part = (await files.chunk(phone, view.transfer, seq)).bytes;
    assert.ok(part.length, "every part has bytes");
    parts.push(Buffer.from(part));
    got += part.length;
  }
  const bytes = Buffer.concat(parts);
  assert.equal(bytes.length, file.size, "the size the phone is told is the size it is sent");
  return { face, bytes };
}
const bundled = (name: string) => join(REPO, "public", "bots", name + ".png");

test("the closeup's cut is the part of the picture the OS's Portrait shows", () => {
  // 384 x 384 at 1.8 toward (50%, 6%): 213 px square, (384 - 213) / 2 across and 6% of 171 down
  assert.deepEqual(closeupBox(384, 384, CREW_CLOSEUPS.jade), { left: 86, top: 10, width: 213, height: 213 });
  assert.deepEqual(closeupBox(384, 384, CREW_CLOSEUPS.mira), { left: 14, top: 11, width: 349, height: 349 });
  // a picture that isn't square: covered as the browser covers it (centred across, 20% down), and always inside it
  const wide = closeupBox(600, 300, { zoom: 1, x: 50, y: 50 });
  assert.deepEqual(wide, { left: 150, top: 0, width: 300, height: 300 });
  for (const c of Object.values(CREW_CLOSEUPS)) {
    const b = closeupBox(384, 384, c);
    assert.ok(b.left >= 0 && b.top >= 0 && b.left + b.width <= 384 && b.top + b.height <= 384);
  }
  assert.equal(closeupOf("constructor"), null, "only the crew in the table");
});

test("the OS's Portrait reads the one table: no second copy of the numbers", () => {
  const ui = readFileSync(join(REPO, "src/components/ui.tsx"), "utf8");
  assert.match(ui, /from "\.\.\/lib\/crew-closeup"/);
  assert.doesNotMatch(ui, /PORTRAITS|"\d+% \d+%"/);
});

test("each stock crew face reaches the phone as the OS's closeup, under its own lasting ref", async () => {
  for (const [id, name] of [["default", "mira"], ["research", "jade"], ["creative", "apollo"], ["builder", "vulcan"]] as const) {
    const { face, bytes } = await bytesOf(id);
    assert.equal(face.fileName, `${name}.png`, "the file keeps its name (the phone knows Mira's drawn scene by it)");
    const whole = sharp(bundled(name)), { width, height } = await whole.metadata();
    const box = closeupBox(width!, height!, CREW_CLOSEUPS[name]);
    const got = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([got.info.width, got.info.height], [box.width, box.height], `${name}: the closeup's size`);
    const want = await sharp(bundled(name)).extract(box).raw().toBuffer({ resolveWithObject: true });
    assert.equal(got.info.channels, want.info.channels);
    assert.ok(got.data.equals(want.data), `${name}: the same pixels the OS shows`);
    // Not the ref the whole figure had (a phone that kept that face brings the closeup down), and the same ref from a
    // fresh line (an OS restart), so phones don't fetch it again and again.
    const info = lstatSync(bundled(name), { bigint: true });
    const h = createHash("sha256").update(JSON.stringify([phone, { portrait: id }, fileIdentity(info)])).digest("hex");
    assert.notEqual(face.ref, `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`);
    const { cut } = stockCloseup({ ...stockPortrait(REPO, name)!, closeup: CREW_CLOSEUPS[name] }, () => true);
    const key = [phone, { pageMedia: "agent-closeup", portrait: id, title: name + ".png" }, cut];
    assert.equal(face.ref.replaceAll("-", ""), createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 32));
    assert.equal(avatar(id, channel())?.ref, face.ref);
  }
});

test("a skin's own portrait and an owner's upload go as given; an agent with no picture has none", async () => {
  const otto = await bytesOf("ops");
  assert.ok(otto.bytes.equals(skinFace), "the skin's picture of Otto, not cut");
  assert.equal(avatar("extra"), null, "Sam has no stock picture");
  const stock = (await bytesOf("default")).face.ref;
  layout.savePicture("image/png", upload);
  try {
    const mine = await bytesOf("default");
    assert.notEqual(mine.face.ref, stock);
    assert.ok(mine.bytes.equals(upload), "the owner's own picture, not cut");
    await assert.rejects(files.open(stock, phone), "the closeup is no longer offered once the owner's picture replaces it");
    assert.ok((await bytesOf("research")).bytes.length, "the rest of the crew keep their closeups");
  } finally { layout.clearPicture(); }
  assert.equal(avatar("default")?.ref, stock, "a reset brings the closeup back under the same ref");
});

test("the closeup follows the switches", async () => {
  const { face } = await bytesOf("research");
  const { view } = await files.open(face.ref, phone);
  features.set({ files: false });
  try {
    assert.equal(avatar("research"), null);
    await assert.rejects(files.open(face.ref, phone));
  } finally { features.set({ files: true }); }
  features.set({ crew: false });
  try {
    await assert.rejects(files.open(face.ref, phone));
    await assert.rejects(files.chunk(phone, view.transfer, 0));
  } finally { features.set({ crew: true }); }
  assert.ok((await bytesOf("research")).bytes.length);
});

test("stock closeups stay inside the bundled folder, bounded and current after an in-place edit", async () => {
  const root = join(box.dir, "stock"), dir = join(root, "public", "bots"), path = join(dir, "jade.png");
  mkdirSync(dir, { recursive: true });
  const current = () => stockPortrait(root, "jade");
  const offer = () => {
    const stock = current();
    assert.ok(stock);
    return stockCloseup({ ...stock, closeup: CREW_CLOSEUPS.jade }, () => current()?.version === stock.version);
  };
  symlinkSync(join(skin, "face.png"), path);
  assert.equal(current(), null);
  rmSync(path);
  writeFileSync(path, Buffer.alloc(2 * 1024 * 1024 + 1));
  assert.equal(current(), null);
  writeFileSync(path, await sharp({ create: { width: 1025, height: 1024, channels: 3, background: "blue" } }).png().toBuffer());
  assert.equal(await offer().readBytes(), null, "a compressed image can exceed the pixel limit");

  writeFileSync(path, skinFace);
  utimesSync(path, 1, 1);
  const first = offer(), before = await first.readBytes();
  assert.ok(before);
  assert.equal(offer().cut, first.cut);
  writeFileSync(path, upload);
  const second = offer();
  assert.notEqual(second.cut, first.cut);
  assert.equal(await first.readBytes(), null, "a cached crop is retired too");
  const after = await second.readBytes();
  assert.ok(after && !after.equals(before));
  rmSync(dir, { recursive: true });
  symlinkSync(skin, dir);
  writeFileSync(join(skin, "jade.png"), skinFace);
  assert.equal(current(), null, "the picture folder itself cannot be a link");
});
