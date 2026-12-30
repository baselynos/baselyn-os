// Office → PDF: the seventeenth review (Codex's round 17 on office-parity 065f9a8). One test per finding, each failing
// before its fix, and the classes behind them:
//  1. a picture whose samples spell the word but whose /Decode draws them all white: what's written is what's drawn
//     (A: /Decode applied, Indexed entries that draw the same colour merged, values clamped; 16-bit low bytes draw, so
//     they stay);
//  2. the fallback picture whited out an unrelated JPEG: what's left out of the comparison isn't what's erased
//     (B: only the boxes and what the cut took out across them);
//  3. a field filled with letters its font can't draw, flattened: the old value was baked in and the field gone
//     (C: drawn as a picture of the words when the browser can, else the flatten is refused, naming the field; every
//     list of what failed is read by whoever called);
//  4. a radio group with two buttons in one state, the second on: a save turned the first on instead
//     (D: what already agrees with /V is never touched).
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFStream, PDFString, StandardFonts } from "@cantoo/pdf-lib";
import { redact, setCodec, getCodec } from "../src/office/pdf/redact.ts";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { fillFile } from "../src/office/pdf/agentform.ts";
import { streamBytes } from "../src/office/pdf/content.ts";
import { pdfjsPages, reopen } from "./office-pdf-helpers.ts";
import { N, WORD, anywhere, at, diffPages, helv, latin, pages, render } from "./office-pdf-redact-kit.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { withoutBoxes } from "../src/office/pdf/verify.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const BOX: Rect = [45, 690, 110, 34]; // (over the word, drawn at 50 700 in 20-point Helvetica)
const SHOW = `BT /Fw 20 Tf 50 700 Td (${WORD}) Tj ET`;
const wordy = (more: string, res: (doc: PDFDocument) => Record<string, unknown> = () => ({})) => pages([[`${SHOW} ${more}`, (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }), ...res(doc) })]]);
const image = (doc: PDFDocument, data: Uint8Array, d: Record<string, unknown>) => doc.context.register(doc.context.flateStream(data, { Type: "XObject", Subtype: "Image", ...d } as never));
/** Every picture's dictionary and decoded samples in a file. */
async function pictures(b: Uint8Array) {
  const doc = await reopen(b), out: { d: PDFDict; data: Uint8Array }[] = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFStream && o.dict.get(N("Subtype")) === N("Image")) out.push({ d: o.dict, data: streamBytes(o)! });
  return out;
}

// ── 1 and A ──────────────────────────────────────────────
test("R17-1 an 8-bit grey picture whose samples spell the word and whose /Decode [1 1] draws them all white: the copy holds white, never the word", async () => {
  const src = await wordy("q 60 0 0 10 300 300 cm /Im Do Q", (doc) => ({ XObject: doc.context.obj({ Im: image(doc, latin(WORD), { Width: WORD.length, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8, Decode: [1, 1] }) }) }));
  assert.ok((await anywhere(src, WORD)).length > 0);
  const { bytes, report } = await redact(src, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(await anywhere(bytes, WORD), [], "not in the copy in any form");
  const [p] = await pictures(bytes);
  assert.ok(!p.d.has(N("Decode")), "written with the default /Decode");
  assert.deepEqual([...p.data], new Array(WORD.length).fill(255), "the samples are what's drawn: white");
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0);
});

test("A degenerate and inverted /Decode, Indexed entries that draw alike, 16-bit low bytes: samples are what's drawn, and one that can't be made exact makes its page a picture", async () => {
  const palette = PDFHexString.of("ff0000".repeat(255) + "0000ff"); // 256 entries: 255 reds that draw alike, one blue
  const src = await wordy([
    "q 60 0 0 10 300 400 cm /A Do Q", // grey, /Decode [0 0]: every sample draws black
    "q 60 0 0 10 300 380 cm /B Do Q", // RGB, /Decode [1 0 0 0 1 1]: red inverted, green black, blue white
    "q 60 0 0 10 300 360 cm /C Do Q", // grey, /Decode [1 0]: inverted
    "q 60 0 0 10 300 340 cm /D Do Q", // Indexed: the word's bytes are indexes into 255 reds
    "q 60 0 0 10 300 320 cm /E Do Q", // 16-bit grey whose low bytes spell the word (they do draw)
  ].join(" "), (doc) => ({
    XObject: doc.context.obj({
      A: image(doc, latin(WORD), { Width: WORD.length, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8, Decode: [0, 0] }),
      B: image(doc, latin(WORD.repeat(3)), { Width: WORD.length, Height: 1, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Decode: [1, 0, 0, 0, 1, 1] }),
      C: image(doc, latin(WORD), { Width: WORD.length, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8, Decode: [1, 0] }),
      D: image(doc, latin(WORD), { Width: WORD.length, Height: 1, ColorSpace: doc.context.obj([N("Indexed"), N("DeviceRGB"), 255, palette]), BitsPerComponent: 8 }),
      E: image(doc, Uint8Array.from(Array.from(WORD, (c) => [0x80, c.charCodeAt(0)]).flat()), { Width: WORD.length, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 16 }),
    }),
  }));
  const { bytes, report } = await redact(src, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(report.pictures, []);
  const all = await pictures(bytes), by = (w: number, bpc: number, cs: string) => all.find((p) => (p.d.lookup(N("BitsPerComponent")) as PDFNumber).asNumber() === bpc && (p.d.lookup(N("ColorSpace")) instanceof PDFName ? (p.d.lookup(N("ColorSpace")) as PDFName).decodeText() : "Indexed") === cs && p.data.length === w);
  for (const p of all) assert.ok(!p.d.has(N("Decode")), "every picture written with its default /Decode");
  const n = WORD.length, codes = Array.from(WORD, (c) => c.charCodeAt(0));
  assert.ok(all.some((p) => p.data.length === n && p.data.every((v) => v === 0)), "A: all black");
  assert.ok(all.some((p) => p.data.length === n && p.data.every((v, i) => v === 255 - codes[i])), "C: inverted");
  assert.ok(all.some((p) => p.data.length === n * 3 && Array.from({ length: n }, (_, i) => [p.data[i * 3], p.data[i * 3 + 1], p.data[i * 3 + 2]]).every(([r, g, b], i) => r === 255 - codes[(i * 3) % n] && g === 0 && b === 255)), "B: red inverted, green black, blue white");
  const idx = by(n, 8, "Indexed");
  assert.ok(idx && idx.data.every((v) => v === 0), "D: every red index written as the first red");
  assert.ok(all.some((p) => p.data.length === n * 2 && Array.from({ length: n }, (_, i) => p.data[i * 2 + 1]).every((v, i) => v === codes[i])), "E: 16-bit low bytes kept (they draw)");
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0, "every picture draws as it did");
  // a /Decode no integer sample can stand for exactly: that picture's page becomes a picture
  const odd = await wordy("q 60 0 0 10 300 300 cm /F Do Q", (doc) => ({ XObject: doc.context.obj({ F: image(doc, latin(WORD), { Width: WORD.length, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8, Decode: [0, 0.37] }) }) }));
  const o = await redact(odd, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(o.report.pictures.map((p) => p.page), [0]);
  assert.deepEqual(await anywhere(o.bytes, WORD), []);
});

test("A an inline picture and a stencil with their own /Decode, and a colour key over samples a /Decode changes: written as they draw, or the page a picture", async () => {
  const hex = Array.from(WORD, (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  const src = await wordy(`q 60 0 0 10 300 300 cm BI /W ${WORD.length} /H 1 /CS /G /BPC 8 /D [1 1] /F /AHx ID ${hex}> EI Q q 64 0 0 10 300 330 cm /S Do Q`, (doc) => ({
    XObject: doc.context.obj({ S: image(doc, latin(WORD), { Width: WORD.length * 8, Height: 1, ImageMask: true, Decode: [1, 0] }) }),
  }));
  const { bytes, report } = await redact(src, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(await anywhere(bytes, WORD), []);
  const [s] = await pictures(bytes);
  assert.ok(!s.d.has(N("Decode")));
  assert.deepEqual([...s.data], Array.from(WORD, (c) => 255 - c.charCodeAt(0)), "the stencil's bits turned round, its /Decode gone");
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0);
  const keyed = await wordy("q 60 0 0 10 300 300 cm /K Do Q", (doc) => ({ XObject: doc.context.obj({ K: image(doc, latin(WORD), { Width: WORD.length, Height: 1, ColorSpace: "DeviceGray", BitsPerComponent: 8, Decode: [1, 0], Mask: [0, 100] }) }) }));
  const k = await redact(keyed, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(k.report.pictures.map((p) => p.page), [0]);
  assert.deepEqual(await anywhere(k.bytes, WORD), []);
});

// ── 2 and B ──────────────────────────────────────────────
test("R17-2 the picture a page falls back to keeps an unrelated JPEG elsewhere on it exactly as it was: only the boxes and what the cut took out across them are erased", async () => {
  const jpg = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 30, g: 140, b: 220 } } }).composite([{ input: Buffer.from(`<svg width="64" height="48"><rect x="8" y="8" width="20" height="20" fill="#e0a020"/></svg>`), top: 0, left: 0 }]).jpeg({ quality: 95 }).toBuffer();
  // two dashed strokes of one path crossing, half see-through, a box over one away from where they cross: the cut
  // strokes the pieces apart, so where they cross draws darker, and the page falls back to a picture
  const src = await pages([["/G0 gs 0 0 1 RG 3 w [12 6] 0 d 20 280 m 300 330 l 20 330 m 300 280 l S q 128 0 0 96 380 500 cm /J Do Q", (doc) => ({
    ExtGState: doc.context.obj({ G0: doc.context.obj({ Type: "ExtGState", CA: 0.5 }) }),
    XObject: doc.context.obj({ J: doc.context.register(doc.context.stream(jpg, { Type: "XObject", Subtype: "Image", Width: 64, Height: 48, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Filter: "DCTDecode" } as never)) }),
  })]]);
  const box: Rect = [60, 280, 20, 20];
  const { bytes, report } = await redact(src, [{ page: 0, rects: [box] }]);
  assert.deepEqual(report.pictures.map((p) => p.page), [0], JSON.stringify(report.pictures));
  // the page's picture, 300 dpi, against the page drawn by the same reader at the same size: the JPEG's pixels in it
  // are the same, every one
  const r = await pdfjsReader.open(src);
  const a = await r.render(0, { scale: 300 / 72, annotations: true, allLayers: false }).finally(() => r.close());
  const pic = (await pictures(bytes)).find((p) => (p.d.lookup(N("Width")) as PDFNumber).asNumber() === a.w && p.d.lookup(N("ColorSpace")) === N("DeviceRGB"))!;
  assert.ok(pic && pic.data.length === a.w * a.h * 3, "the page is one picture at 300 dpi");
  let changed = 0, n = 0;
  for (let y = 0; y < a.h; y++) for (let x = 0; x < a.w; x++) {
    const ux = x / a.scale + a.view[0], uy = a.view[3] - y / a.scale;
    if (ux < 380 || ux > 508 || uy < 500 || uy > 596) continue; // (the JPEG)
    n++; const k = y * a.w + x;
    if (a.rgba[k * 4] !== pic.data[k * 3] || a.rgba[k * 4 + 1] !== pic.data[k * 3 + 1] || a.rgba[k * 4 + 2] !== pic.data[k * 3 + 2]) changed++;
  }
  assert.ok(n > 200000 && changed === 0, `the JPEG is kept pixel for pixel (${changed} of ${n} pixels changed)`);
  const b = await render(bytes, 0, { boxesOut: true }), was = await render(src, 0);
  assert.deepEqual(at(b, 70, 290), [255, 255, 255], "the box is blank");
  for (const [x, y] of [[160, 305], [250, 290], [440, 548]]) assert.ok(at(b, x, y).every((v, i) => Math.abs(v - at(was, x, y)[i]) <= 24), `as it was at ${x} ${y}: where the strokes cross, the strokes away from the box, the JPEG`);
});

// ── 3 and C ──────────────────────────────────────────────
/** A form with a Helvetica text field showing OLD. */
async function oldField(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]), font = await doc.embedFont(StandardFonts.Helvetica);
  const t = doc.getForm().createTextField("Who"); t.setText("OLD"); t.addToPage(p, { x: 50, y: 200, width: 200, height: 24, font });
  return doc.save();
}
const NAME = "李明";
/** A painter that draws each letter as a solid block (the browser draws real letters; this stands in for it in Node). */
const blocks = (o: { text: string; size: number; w: number; h: number; scale: number }) => {
  const W = Math.ceil(o.w * o.scale), H = Math.ceil(o.h * o.scale), rgba = new Uint8Array(W * H * 4), px = o.size * o.scale;
  Array.from(o.text).forEach((_, i) => { for (let y = Math.round(px * 0.1); y < Math.min(H, px); y++) for (let x = Math.round(i * px + px * 0.1); x < Math.min(W, (i + 1) * px - px * 0.1); x++) rgba[(y * W + x) * 4 + 3] = 255; });
  return { w: W, h: H, rgba };
};
test("R17-3 a field filled with letters its font can't draw, flattened: drawn as a picture of the words when the browser can, else the flatten is refused naming the field; never the old value, never a field gone with its value", async () => {
  const src = await oldField(), was = getCodec();
  try {
    setCodec({}); // (Node: nothing can draw 李明)
    await assert.rejects(applyEdits(src, { pages: null, objects: [], form: { Who: NAME }, flattenForm: true } as never), (e: Error) => /Who/.test(e.message) && /can't|couldn't/.test(e.message) && !/TypeError|undefined/.test(e.message));
    await assert.rejects(fillFile(src, { Who: NAME }, { flatten: true }), (e: Error & { code?: number }) => /Who/.test(e.message) && e.code === 409);
    // saved without flattening: the field stays, its value too; the old appearance goes and readers are asked to draw it
    const kept = await applyEdits(src, { pages: null, objects: [], form: { Who: NAME } });
    const doc = await reopen(kept), f = doc.getForm().getTextField("Who");
    assert.equal(f.getText(), NAME);
    assert.ok(!(f.acroField.getWidgets()[0].getAppearances()?.normal), "no appearance showing OLD");
    assert.equal(doc.getForm().acroForm.dict.lookup(N("NeedAppearances"))?.toString(), "true");
    const agent = await fillFile(src, { Who: NAME });
    assert.ok(agent.bytes && agent.noAppearance.includes("Who") && agent.warnings.some((w) => /Who/.test(w)), "the agent is told");
    assert.ok(!(await reopen(agent.bytes!)).getForm().getTextField("Who").acroField.getWidgets()[0].getAppearances()?.normal);
    // a redaction draws every field into its page: one it can't draw is refused, naming it, unless a box is over it
    const stale = await reopen(src); stale.getForm().getTextField("Who").acroField.dict.set(N("V"), PDFHexString.fromText(NAME)); // (the value changed, the appearance still OLD)
    for (const b of [kept, await stale.save({ updateFieldAppearances: false })]) {
      await assert.rejects(redact(b, [{ page: 0, rects: [[300, 50, 20, 20]] }]), (e: Error) => /"Who"/.test(e.message) && /Nothing was changed/.test(e.message));
      const over = await redact(b, [{ page: 0, rects: [[45, 195, 210, 34]] }]);
      assert.ok(!(await pdfjsPages(over.bytes))[0].text.includes("OLD"));
    }
    // the browser can draw it: the flattened page shows a picture of the words, no OLD anywhere
    setCodec({ drawText: blocks as never });
    const flat = await applyEdits(src, { pages: null, objects: [], form: { Who: NAME }, flattenForm: true } as never);
    assert.ok(!(await pdfjsPages(flat))[0].text.includes("OLD"));
    const img = await render(flat, 0);
    let ink = 0; for (let x = 52; x < 100; x++) for (let y = 202; y < 222; y++) { const c = at(img, x, y); if (c[0] < 100) ink++; }
    assert.ok(ink > 50, `the words are drawn (${ink})`);
    assert.equal((await reopen(flat)).getForm().getFields().length, 0, "flattened");
  } finally { setCodec(was); }
});

// ── 4 and D ──────────────────────────────────────────────
test("R17-4 a radio group whose two buttons share a state, the second one on (no RadiosInUnison): a save leaves it as it was; nothing that already agrees with /V is touched", async () => {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 300]), r = doc.getForm().createRadioGroup("pick");
  r.addOptionToPage("a", p, { x: 50, y: 200, width: 14, height: 14 }); r.addOptionToPage("b", p, { x: 100, y: 200, width: 14, height: 14 });
  r.acroField.dict.delete(N("Opt"));
  const ws = r.acroField.getWidgets();
  ws.forEach((w, i) => { for (const k of ["N", "D"]) { const d = w.dict.lookup(N("AP"), PDFDict).lookupMaybe(N(k), PDFDict); const v = d?.get(N(String(i))); if (d && v) { d.delete(N(String(i))); d.set(N("Yes"), v); } } });
  r.acroField.dict.set(N("V"), N("Yes")); ws[0].dict.set(N("AS"), N("Off")); ws[1].dict.set(N("AS"), N("Yes"));
  // a check box and a comb field that already agree, to see they're left exactly as they were
  const cb = doc.getForm().createCheckBox("agree"); cb.addToPage(p, { x: 50, y: 150, width: 14, height: 14 }); cb.check();
  const comb = doc.getForm().createTextField("ssn"); comb.setMaxLength(9); comb.enableCombing(); comb.setText("123456789"); comb.addToPage(p, { x: 50, y: 100, width: 180, height: 20 });
  const src = await doc.save();
  const before = await reopen(src), apOf = (d: PDFDocument, n: string) => (d.getForm().getField(n).acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).get(N("N")))?.toString();
  const out = await applyEdits(src, { pages: null, objects: [], form: {} });
  const after = await reopen(out), aw = after.getForm().getRadioGroup("pick").acroField.getWidgets();
  assert.deepEqual(aw.map((w) => w.dict.lookup(N("AS"))?.toString()), ["/Off", "/Yes"], "the second button stays on");
  assert.equal(apOf(after, "ssn"), apOf(before, "ssn"), "a comb field showing its value isn't drawn again");
  assert.equal(after.getForm().getCheckBox("agree").acroField.getWidgets()[0].dict.lookup(N("AS"))?.toString(), "/Yes");
  // flattened: the second button is drawn on, the first off
  const flat = await render(await applyEdits(src, { pages: null, objects: [], form: {}, flattenForm: true } as never), 0);
  const ink = (x0: number) => { let n = 0; for (let x = x0 + 3; x < x0 + 11; x++) for (let y = 203; y < 211; y++) if (at(flat, x, y)[0] < 128) n++; return n; };
  assert.ok(ink(100) > 10 && ink(50) === 0, `flattened as it was (first ${ink(50)}, second ${ink(100)})`);
  // and one that disagrees is fixed: /V says Yes, no button shows it: the first that has it turns on
  ws[1].dict.set(N("AS"), N("Off"));
  const fixed = await reopen(await applyEdits(await doc.save(), { pages: null, objects: [], form: {} }));
  assert.deepEqual(fixed.getForm().getRadioGroup("pick").acroField.getWidgets().map((w) => w.dict.lookup(N("AS"))?.toString()), ["/Yes", "/Off"]);
});

void PDFArray; void PDFString; void inspect;
