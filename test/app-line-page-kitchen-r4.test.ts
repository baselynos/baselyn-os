// The Kitchen phone page, round four (server/app-line/pages/kitchen.ts): the product's own picture, where the OS keeps
// one for a barcode. A house row and a waiting scan's row carry it on their left (`lead: { picture }`, which today's
// app draws), one thing's page shows it on top (a `pictures` block), and the form after a scan carries it for the next
// build to draw (`form.picture`; build 9 is never sent the form, and the next build's checks take it). It opens from
// the page's own bytes (never a path), at its real size, under the app's limit for a row's picture. No picture: no
// lead, nothing drawn. Against throwaway OSes with a made-up family's kitchen (test/phone-pages/kitchen.ts) and
// pictures made on the spot. Nothing here is real.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import sharp from "sharp";
import { blocksOf, phone, type Phone } from "./phone-pages/demo.ts";
import { problems } from "./phone-pages/check.ts";
import { copyDemo, demo } from "./phone-pages/kitchen.ts";
import type { FileRef } from "../server/app-line/protocol/messages.ts";

const MILK = "0012345678905", OATS = "4006381333931";
let os: Phone, copy: Phone;
const B9 = ["scan"], NEXT = ["scan", "details", "slide"];
// (square, as the owner's OS keeps them since fix pass 1: N5; a picture of another shape is made square at the start)
const madeUp = (colour: string) => sharp({ create: { width: 320, height: 320, channels: 3, background: colour } }).webp({ quality: 70 }).toBuffer();
let milkPic: Buffer, oatsPic: Buffer;
/** The pictures the OS keeps (data/kitchen-pics/<barcode>.webp, as server/kitchen-pics.ts keeps them). */
const withPics = (d: typeof demo) => ({ ...d, async seed(box: any) {
  await d.seed!(box);
  mkdirSync(join(box.dir, "data", "kitchen-pics"), { recursive: true, mode: 0o700 });
  writeFileSync(join(box.dir, "data", "kitchen-pics", `${MILK}.webp`), milkPic, { mode: 0o600 });
  writeFileSync(join(box.dir, "data", "kitchen-pics", `${OATS}.webp`), oatsPic, { mode: 0o600 });
} });
before(async () => {
  [milkPic, oatsPic] = await Promise.all([madeUp("#f4f1ea"), madeUp("#d9c7a3")]);
  [os, copy] = await Promise.all([phone(withPics(demo)), phone(withPics(copyDemo))]);
});
after(async () => { await Promise.all([os?.stop(), copy?.stop()]); });
const row = (page: any, title: string) => blocksOf(page, "row").find((r) => r.title === title)!;
const leadPic = (r: any): FileRef | undefined => r?.lead?.picture;
async function opened(phone: Phone, file: FileRef) {
  const res = await phone.open(file);
  assert.ok(res.ok && res.r.view.as === "media" && res.r.view.mime === "image/webp", JSON.stringify(res));
  return phone.pull((res.r.view as { transfer: string }).transfer);
}

test("a house row with a product picture carries it on its left, as today's app draws a row's picture; one without has none", async () => {
  const fridge = await os.page("kitchen", { path: "house/fridge", can: B9 });
  assert.deepEqual(problems(fridge, false, B9), []);
  const milk = leadPic(row(fridge, "Whole milk"))!;
  assert.ok(milk, "Whole milk has its picture");
  assert.deepEqual([milk.kind, milk.size, milk.fileName, milk.name], ["picture", milkPic.length, `${MILK}.webp`, "Whole milk"]);
  assert.ok(milk.size > 0 && milk.size <= 400_000, "under the app's limit for a row's picture, so it's fetched and drawn");
  assert.ok((await opened(os, milk)).equals(milkPic), "the page's own bytes");
  // (a thing with no picture kept: no lead at all, so the row is drawn as before)
  const pantry = await os.page("kitchen", { path: "house/pantry", can: B9 });
  assert.equal(row(pantry, "Spaghetti").lead, undefined);
  assert.ok(blocksOf(pantry, "row").filter((r) => r.id?.startsWith("item|")).every((r) => !r.lead));
});

test("one thing's page shows its picture on top; a thing without one shows nothing extra", async () => {
  const house = await os.page("kitchen", { path: "house/fridge" });
  const milkId = row(house, "Whole milk").id!.split("|")[1];
  const page = await os.page("kitchen", { path: `house/item/${milkId}` });
  assert.deepEqual(problems(page), []);
  const shown = blocksOf(page, "pictures");
  assert.equal(shown.length, 1);
  assert.ok((await opened(os, shown[0].items[0].file)).equals(milkPic));
  const pantry = await os.page("kitchen", { path: "house/pantry" });
  const spaghetti = await os.page("kitchen", { path: `house/item/${row(pantry, "Spaghetti").id!.split("|")[1]}` });
  assert.deepEqual(blocksOf(spaghetti, "pictures"), []);
});

test("the form after a scan carries the product's picture for the next build to draw; build 9 is sent no form", async () => {
  const b9 = await os.page("kitchen", { path: "house/fridge", can: B9, act: { id: "scan", text: MILK } });
  assert.equal(b9.form, undefined);
  const next = await os.page("kitchen", { path: "house/fridge", can: NEXT, act: { id: "scan", text: MILK } });
  assert.deepEqual(problems(next, false, NEXT), [], "the next build's own checks take it");
  const pic = next.form!.picture!;
  assert.ok(pic, "the form has the picture");
  assert.equal(pic.kind, "picture");
  assert.ok((await opened(os, pic)).equals(milkPic));
});

test("a waiting scan with a picture kept shows it on its row and on its form; the house page's waiting rows too", async () => {
  const next = await os.page("kitchen", { path: "house/pantry", can: NEXT, act: { id: "scan", text: OATS } });
  assert.ok(next.form?.row.startsWith("unnamed|"), "kept to be named");
  assert.ok((await opened(os, next.form!.picture!)).equals(oatsPic));
  const waiting = await os.page("kitchen", { path: "house/waiting", can: B9 });
  assert.deepEqual(problems(waiting, false, B9), []);
  const house = await os.page("kitchen", { path: "house", can: B9 });
  const r = blocksOf(house, "row").find((x) => x.id?.startsWith(`unnamed|${OATS}|`))!;
  assert.ok((await opened(os, leadPic(r)!)).equals(oatsPic));
});

test("on a family copy, the pictures the owner's OS sent show the same way", async () => {
  const fridge = await copy.page("kitchen", { path: "house/fridge", can: B9 });
  assert.deepEqual(problems(fridge, false, B9), []);
  assert.ok((await opened(copy, leadPic(row(fridge, "Whole milk"))!)).equals(milkPic));
});

test("a picture let go of since the page was drawn opens as nothing, never as another file", async () => {
  const fridge = await os.page("kitchen", { path: "house/fridge", can: B9 });
  const milk = leadPic(row(fridge, "Whole milk"))!;
  writeFileSync(join(os.box.dir, "data", "kitchen-pics", `${MILK}.webp`), oatsPic, { mode: 0o600 });
  const res = await os.open(milk);
  if (res.ok) {
    const bytes = await os.pull((res.r.view as { transfer: string }).transfer).catch(() => Buffer.alloc(0));
    assert.ok(!bytes.equals(oatsPic), "a changed picture is never sent under the old one's name");
  }
  const again = leadPic(row(await os.page("kitchen", { path: "house/fridge", can: B9 }), "Whole milk"))!;
  assert.notEqual(again.ref, milk.ref, "the page drawn again offers the new one");
  assert.ok((await opened(os, again)).equals(oatsPic));
});
