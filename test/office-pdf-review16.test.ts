// Office → PDF: the sixteenth review (Codex's round 16 on office-parity e99eb8f, which now reads office-sign.ts and
// office-cac.ts too). One test per finding, each failing before its fix, and the classes behind them:
//  1. a 1-bit picture whose padding bits spell the word: every picture this writes is canonical (A: padding bits zero
//     for every bits-per-component, colour space and width; Indexed values no higher than hival; nothing after the
//     last row), and only those samples go unsearched;
//  2. a field whose /V says NEW VALUE and whose appearance still shows OLD VALUE: one appearance generator runs before
//     every flatten, print and save (B: over the corpus forms, a value changed without its appearance is what the
//     flattened page shows);
//  3. a rectangle drawn the other way round, cut: its pieces keep its winding, so the hole stays a hole;
//  4. a dashed line, cut: each piece keeps the dash phase it had there (C: joins kept where the pieces are still
//     joined, the clip a path sets taken after it paints);
//  D. the check compares every marked page outside its boxes pixel for pixel, at 4 pixels a point, with the file
//     before the cut, but where the cut took out something reaching past a box: with 3 and 4 reverted it catches both.
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-review16-`);
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString } from "@cantoo/pdf-lib";
import { redact } from "../src/office/pdf/redact.ts";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { fillFile } from "../src/office/pdf/agentform.ts";
import { parseContent, streamBytes, type Op } from "../src/office/pdf/content.ts";
import { corpus } from "./office-pdf-corpus.ts";
import { pdfjsPages, reopen } from "./office-pdf-helpers.ts";
import { N, WORD, anywhere, at, diffPages, helv, latin, pages, render } from "./office-pdf-redact-kit.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const BOX: Rect = [45, 690, 110, 34]; // (over the word, drawn at 50 700 in 20-point Helvetica)
const SHOW = `BT /Fw 20 Tf 50 700 Td (${WORD}) Tj ET`;
const wordy = (more: string, res: (doc: PDFDocument) => Record<string, unknown> = () => ({})) => pages([[`${SHOW} ${more}`, (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }), ...res(doc) })]]);
const grow = (r: Rect, by: number): Rect => [r[0] - by, r[1] - by, r[2] + 2 * by, r[3] + 2 * by];

// ── 1 and A: pictures written canonically ────────────────
test("R16-1 a 1-bit picture one pixel wide whose bytes spell the boxed word (only each byte's top bit shows): the copy holds its pixels, never the word", async () => {
  const src = await wordy("q 20 0 0 80 300 300 cm /Im Do Q", (doc) => ({ XObject: doc.context.obj({ Im: doc.context.register(doc.context.flateStream(latin(WORD), { Type: "XObject", Subtype: "Image", Width: 1, Height: WORD.length, ColorSpace: "DeviceGray", BitsPerComponent: 1 } as never)) }) }));
  assert.ok((await anywhere(src, WORD)).length > 0);
  const { bytes, report } = await redact(src, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(await anywhere(bytes, WORD), [], "not in the copy in any form");
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0, "the picture draws as it did");
});

/** Every picture in a file: its dictionary and samples (decoded). */
async function picturesOf(b: Uint8Array) {
  const doc = await reopen(b), out: { d: PDFDict; data: Uint8Array }[] = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFStream && o.dict.get(N("Subtype")) === N("Image")) out.push({ d: o.dict, data: streamBytes(o)! });
  return { doc, out };
}
test("A every picture's samples are canonical: no bit past a row's last sample, no Indexed value above hival, nothing after the last row; for every bits per component, colour space and width", async () => {
  const kinds: { cs: (doc: PDFDocument) => unknown; comps: number; bpcs: number[]; hival?: number; mask?: boolean }[] = [
    { cs: () => N("DeviceGray"), comps: 1, bpcs: [1, 2, 4, 8, 16] },
    { cs: () => N("DeviceRGB"), comps: 3, bpcs: [1, 2, 4, 8, 16] },
    { cs: () => N("DeviceCMYK"), comps: 4, bpcs: [1, 2, 4, 8] },
    { cs: (doc) => doc.context.obj([N("Indexed"), N("DeviceRGB"), 2, PDFHexString.of("ff000000ff000000ff")]), comps: 1, bpcs: [2, 4, 8], hival: 2 },
    { cs: () => undefined, comps: 1, bpcs: [1], mask: true },
  ];
  const draws: string[] = [], made: { name: string; w: number; h: number; comps: number; bpc: number; hival?: number }[] = [];
  const src = await wordy("", (doc) => {
    const xo = doc.context.obj({}) as PDFDict;
    let n = 0;
    for (const k of kinds) for (const bpc of k.bpcs) for (const w of [1, 2, 3, 5, 7, 9, 13]) {
      const h = 3, row = Math.ceil((w * k.comps * bpc) / 8), data = new Uint8Array(row * h + 5).fill(0xff); // (every padding bit set, values at their highest, and five bytes after the last row)
      const dict: Record<string, unknown> = { Type: "XObject", Subtype: "Image", Width: w, Height: h, BitsPerComponent: bpc };
      if (k.mask) dict.ImageMask = true; else dict.ColorSpace = k.cs(doc);
      const name = `I${++n}`;
      xo.set(N(name), doc.context.register(doc.context.flateStream(data, dict as never)));
      draws.push(`q 12 0 0 12 ${20 + (n % 40) * 14} ${100 + Math.floor(n / 40) * 14} cm /${name} Do Q`);
      made.push({ name, w, h, comps: k.comps, bpc, hival: k.hival });
    }
    return { XObject: xo };
  });
  const withDraws = await (async () => { const d = await PDFDocument.load(src); const p = d.getPage(0); p.node.set(N("Contents"), d.context.register(d.context.flateStream(`${SHOW} ${draws.join(" ")}`))); return d.save(); })();
  const { bytes, report } = await redact(withDraws, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(report.pictures, []);
  const { out } = await picturesOf(bytes);
  assert.ok(out.length >= made.length * 0.9, `${out.length} pictures`);
  let checked = 0;
  for (const { d, data } of out) {
    const w = (d.lookup(N("Width")) as PDFNumber).asNumber(), h = (d.lookup(N("Height")) as PDFNumber).asNumber(), mask = d.lookup(N("ImageMask"))?.toString() === "true";
    const bpc = mask ? 1 : (d.lookup(N("BitsPerComponent")) as PDFNumber).asNumber(), cs = d.lookup(N("ColorSpace"));
    const comps = mask ? 1 : cs instanceof PDFName ? ({ DeviceGray: 1, DeviceRGB: 3, DeviceCMYK: 4 } as Record<string, number>)[cs.decodeText()] : 1;
    const hival = cs instanceof PDFArray ? (cs.lookup(2) as PDFNumber).asNumber() : null;
    const rowBits = w * comps * bpc, row = Math.ceil(rowBits / 8);
    assert.equal(data.length, row * h, `${w}×${h}, ${comps}×${bpc} bits: nothing after the last row`);
    for (let y = 0; y < h; y++) {
      for (let bit = rowBits; bit < row * 8; bit++) assert.equal((data[y * row + (bit >> 3)] >> (7 - (bit & 7))) & 1, 0, `${w}×${h}, ${comps}×${bpc} bits: padding bit ${bit} of row ${y} is zero`);
      if (hival !== null) for (let x = 0; x < w; x++) { const b = y * row * 8 + x * bpc, v = (data[b >> 3] >> (8 - bpc - (b & 7))) & ((1 << bpc) - 1); assert.ok(v <= hival, `an Indexed value ${v} above hival ${hival}`); }
    }
    checked++;
  }
  assert.ok(checked >= made.length * 0.9);
  assert.equal(await diffPages(withDraws, bytes, 0, [BOX]), 0, "every picture draws as it did");
});

// ── 2 and B: no stale appearance is ever flattened ───────
/** The file with a text field's value made `value` (written as an indirect object) and its appearance left showing what
 *  it showed. */
async function staleValue(b: Uint8Array, field: string, value: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(b, { updateMetadata: false, preserveXFA: true, password: "" } as never), f = doc.getForm().getTextField(field); // (an owner password only: it opens)
  f.acroField.dict.set(N("V"), doc.context.register(PDFHexString.fromText(value)));
  return doc.save({ updateFieldAppearances: false, useObjectStreams: false });
}
test("R16-2 a field whose /V (an indirect object) says NEW VALUE while its appearance shows OLD VALUE: flattened, printed or redacted, the page shows NEW VALUE", async () => {
  const base = await pages([["BT /Fw 12 Tf 50 750 Td (a form) Tj ET", (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }) })]], (doc) => {
    const t = doc.getForm().createTextField("Who"); t.setText("OLD VALUE"); t.addToPage(doc.getPage(0), { x: 50, y: 500, width: 250, height: 24 });
    const o = doc.getForm().createTextField("Other"); o.setText("OLD OTHER"); o.addToPage(doc.getPage(0), { x: 50, y: 400, width: 250, height: 24 });
  });
  const src = await staleValue(await staleValue(base, "Who", "NEW VALUE"), "Other", "NEW OTHER"), filled = await applyEdits(base, { pages: null, objects: [], form: { Who: "NEW VALUE", Other: "NEW OTHER" } });
  assert.ok(await diffPages(filled.slice(), src.slice(), 0) > 0, "(a reader shows OLD VALUE: the appearance as it is)"); // (pdf.js takes the bytes it's given: each look gets its own copy)
  const flat = await applyEdits(src.slice(), { pages: null, objects: [], form: {}, flattenForm: true } as never);
  const ft = (await pdfjsPages(flat))[0].text;
  assert.match(ft, /NEW VALUE/); assert.doesNotMatch(ft, /OLD VALUE/);
  const saved = await applyEdits(src.slice(), { pages: null, objects: [], form: {} }); // (what Print and Download hand on)
  assert.equal(await diffPages(filled.slice(), saved.slice(), 0), 0, "printed or downloaded, it shows NEW VALUE as a field filled with it does");
  const red = await redact(src.slice(), [{ page: 0, rects: [[400, 100, 20, 20]] }]);
  const rt = (await pdfjsPages(red.bytes))[0].text;
  assert.match(rt, /NEW VALUE/); assert.doesNotMatch(rt, /OLD VALUE/);
  const agent = await fillFile(src.slice(), { Who: "AGENT VALUE" }, { flatten: true }); // (an agent fills one field and flattens: the other, stale, shows its value too)
  const at2 = (await pdfjsPages(agent.bytes!))[0].text;
  assert.match(at2, /AGENT VALUE/); assert.match(at2, /NEW OTHER/); assert.doesNotMatch(at2, /OLD OTHER/);
});

const files = await corpus();
for (const f of files.filter((x) => x.form && !x.user && x.name !== "no-appearances")) {
  test(`B ${f.name}: the text field's value changed without its appearance; flattened (and redacted) the page shows the new value, never the old`, async () => {
    const src = await staleValue(f.bytes, f.form!.text, "NEW VALUE");
    const flat = await applyEdits(src, { pages: null, objects: [], form: {}, flattenForm: true } as never);
    const t = (await pdfjsPages(flat))[0].text;
    assert.match(t, /NEW VALUE/, `${f.name}: flattened`); assert.doesNotMatch(t, /Ada Lovelace/, `${f.name}: flattened`);
    const red = await redact(src, [{ page: 1, rects: [[5, 5, 10, 10]] }]);
    const r = (await pdfjsPages(red.bytes))[0].text;
    assert.match(r, /NEW VALUE/, `${f.name}: redacted`); assert.doesNotMatch(r, /Ada Lovelace/, `${f.name}: redacted`);
  });
}
test("B a check box whose /V says Off while its widget's /AS still shows it on: flattened, it shows off", async () => {
  const plain = files.find((x) => x.name === "plain")!, doc = await PDFDocument.load(plain.bytes, { updateMetadata: false }), c = doc.getForm().getCheckBox(plain.form!.check);
  c.check(); for (const w of c.acroField.getWidgets()) w.dict.set(N("AS"), N("Yes"));
  c.acroField.dict.set(N("V"), N("Off"));
  const src = await doc.save({ updateFieldAppearances: false });
  const unticked = await applyEdits(plain.bytes.slice(), { pages: null, objects: [], form: { [plain.form!.check]: false } });
  const off = await applyEdits(unticked.slice(), { pages: null, objects: [], form: {}, flattenForm: true } as never);
  const flat = await applyEdits(src.slice(), { pages: null, objects: [], form: {}, flattenForm: true } as never);
  assert.equal(await diffPages(off, flat, 0), 0, "flattened: drawn as the box unchecked is");
  const [r1, r2] = [await redact(unticked.slice(), [{ page: 1, rects: [[5, 5, 10, 10]] }]), await redact(src.slice(), [{ page: 1, rects: [[5, 5, 10, 10]] }])];
  assert.equal(await diffPages(r1.bytes, r2.bytes, 0), 0, "redacted (a flattened copy): drawn as the box unchecked is");
});

// ── 3 and 4: cut paths keep their geometry ───────────────
test("R16-3 a rectangle drawn clockwise with a counter-clockwise one inside (a hole, nonzero), cut by a box: the hole stays a hole", async () => {
  const src = await pages([["0 0 1 rg 10 190 180 -180 re 70 70 60 60 re f", () => ({})]]), box: Rect = [20, 20, 15, 15];
  const before = await render(src, 0);
  assert.deepEqual(at(before, 100, 100), [255, 255, 255], "(a hole at 100 100)");
  const { bytes, report } = await redact(src, [{ page: 0, rects: [box] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(report.shapesCut, 1);
  assert.deepEqual(at(await render(bytes, 0, { boxesOut: true }), 100, 100), [255, 255, 255], "still a hole");
  assert.equal(await diffPages(src, bytes, 0, [box]), 0, "nothing outside the box changed");
});
test("C the even-odd rule: a hole made by a rectangle the same way round stays a hole too", async () => {
  const src = await pages([["0 0 1 rg 10 10 180 180 re 70 70 60 60 re f*", () => ({})]]), box: Rect = [20, 20, 15, 15];
  const { bytes, report } = await redact(src, [{ page: 0, rects: [box] }]);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(at(await render(bytes, 0, { boxesOut: true }), 100, 100), [255, 255, 255]);
  assert.equal(await diffPages(src, bytes, 0, [box]), 0);
});
test("R16-4 a dashed line cut by a box: every dash outside it is where it was", async () => {
  const src = await pages([["2 w [10 10] 0 d 10 50 m 210 50 l S", () => ({})]]), box: Rect = [40, 45, 25, 10];
  const { bytes, report } = await redact(src, [{ page: 0, rects: [box] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(report.shapesCut, 1);
  assert.equal(await diffPages(src, bytes, 0, [grow(box, 3)]), 0, "the dashes on either side are where they were");
});
test("C a thick polyline cut near its start keeps the join at its corner, and a dash pattern set by a graphics state keeps its phase", async () => {
  const src = await pages([["10 w 0 J 0 j 50 300 m 250 300 l 250 500 l S /G0 gs 2 w 300 100 m 300 400 l S", (doc) => ({ ExtGState: doc.context.obj({ G0: doc.context.obj({ Type: "ExtGState", D: [[12, 6], 3] }) }) })]]);
  const boxes: Rect[] = [[60, 290, 20, 20], [295, 150, 10, 30]];
  const { bytes, report } = await redact(src, [{ page: 0, rects: boxes }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(report.shapesCut, 2);
  assert.equal(await diffPages(src, bytes, 0, boxes.map((b) => grow(b, 15))), 0, "the miter at 250 300 and every dash outside the boxes as they were");
});

// ── D: the check catches what the cut got wrong ──────────
test("D with the round-16 cut turned off (the pieces' winding and dash phase as before), the check outside the boxes catches both: the page is drawn as a picture of what it was", async () => {
  const hole = await pages([["0 0 1 rg 10 190 180 -180 re 70 70 60 60 re f", () => ({})]]), dash = await pages([["2 w [10 10] 0 d 10 50 m 210 50 l S", () => ({})]]);
  // what tells right from wrong: the hole at 100 100 is paper; the dash pattern from 10 has a gap at 60–70, where a
  // piece started again at 66.4 with phase 0 draws a dash
  for (const [src, box, x, y] of [[hole, [20, 20, 15, 15], 100, 100], [dash, [40, 45, 25, 10], 68, 50]] as [Uint8Array, Rect, number, number][]) {
    assert.deepEqual(at(await render(src.slice(), 0), x, y), [255, 255, 255], "(paper there in the original)");
    const blind = await redact(src.slice(), [{ page: 0, rects: [box] }], { testCut: "old", testOutside: { off: true } } as never);
    assert.deepEqual(blind.report.pictures, [], "(without the check it passes, as it did)");
    assert.notDeepEqual(at(await render(blind.bytes, 0, { boxesOut: true }), x, y), [255, 255, 255], "(and draws ink where there was none)");
    const caught = await redact(src.slice(), [{ page: 0, rects: [box] }], { testCut: "old" } as never);
    assert.deepEqual(caught.report.pictures.map((p) => p.page), [0]);
    assert.match(caught.report.pictures[0].why.join(" "), /outside the boxes/);
    assert.deepEqual(at(await render(caught.bytes, 0, { boxesOut: true }), x, y), [255, 255, 255], "the picture is of what the page drew: paper there");
  }
});

void PDFRawStream; void PDFRef; void PDFString; void parseContent; void inspect;
const _op: Op | undefined = undefined; void _op;
