// Office → PDF: changing a line of the page's own text (src/office/pdf/textedit.ts). The old glyphs leave the content
// stream; the new words are written in the line's own font when the file has it with those letters, else in the
// closest standard font at the same size and colour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFString } from "@cantoo/pdf-lib";
import { applyEdits } from "../src/office/pdf/ops.ts";
import { canReuse, closest, lineAt } from "../src/office/pdf/textedit.ts";
import { pageGlyphs } from "../src/office/pdf/redact.ts";
import type { TextEditObj } from "../src/office/pdf/model.ts";
import { checkFile, holds, pdfjsPages, rawText, reopen } from "./office-pdf-helpers.ts";

const N = (s: string) => PDFName.of(s);
/** Three lines: Helvetica (a standard font every reader has), a font the file names but doesn't carry, and an
 *  "embedded" composite font whose ToUnicode lists only the letters it uses. */
async function page(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([500, 500]), ctx = doc.context;
  const helv = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const arial = ctx.register(ctx.obj({ Type: "Font", Subtype: "TrueType", BaseFont: "Georgia-Bold", FirstChar: 32, LastChar: 126, Widths: Array.from({ length: 95 }, () => 600), Encoding: "WinAnsiEncoding", FontDescriptor: ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: "Georgia-Bold", Flags: 34, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80 })) }));
  const cmap = "/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfrange <0001> <0006> <0053> endbfrange endcmap end end"; // 1..6 = S T U V W X
  const desc = ctx.obj({ Type: "FontDescriptor", FontName: "ABCDEF+Sub", Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80, FontFile2: ctx.register(ctx.flateStream("not a real font program")) });
  const cid = ctx.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: "ABCDEF+Sub", CIDSystemInfo: ctx.obj({ Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 }), DW: 600, FontDescriptor: ctx.register(desc) });
  const sub = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type0", BaseFont: "ABCDEF+Sub", Encoding: "Identity-H", DescendantFonts: [ctx.register(cid)], ToUnicode: ctx.register(ctx.flateStream(cmap)) }));
  p.node.set(N("Resources"), ctx.obj({ Font: ctx.obj({ F1: helv, F2: arial, F3: sub }) }));
  p.node.set(N("Contents"), ctx.register(ctx.flateStream("BT /F1 14 Tf 0.2 0.4 0.6 rg 50 400 Td (Invoice total: 120.00) Tj 0 -40 Td /F2 12 Tf 0 g (Signed by Pat) Tj 0 -40 Td /F3 20 Tf <000100020003> Tj ET BT /F1 10 Tf 50 200 Td (Unrelated line stays) Tj ET")));
  return doc.save();
}
const edit = (line: Awaited<ReturnType<typeof lineAt>>, text: string, reuse: boolean): TextEditObj => ({ id: "e1", page: "b0", type: "textedit", rect: line!.rect, trm: line!.trm, old: line!.text, text, size: line!.size, color: line!.color, font: line!.font, bold: line!.bold, italic: line!.italic, reuse, fontRes: line!.fontRes, embedded: line!.embedded, standard: line!.standard, inForm: line!.inForm, base: line!.base });
const run = (src: Uint8Array, objects: TextEditObj[]) => applyEdits(src, { pages: null, objects, form: {} });

test("the line under a click is found with its words, font, size and colour", async () => {
  const src = await page(), l = (await lineAt(src, 0, 100, 404))!;
  assert.equal(l.text, "Invoice total: 120.00"); assert.equal(l.size, 14); assert.equal(l.color, "#336699");
  assert.equal(l.base, "Helvetica"); assert.equal(l.standard, true);
  assert.equal(await lineAt(src, 0, 400, 50), null, "nothing there");
  assert.deepEqual(closest("ABCDEF+Georgia-BoldItalic"), { font: "Times", bold: true, italic: true });
  assert.deepEqual(closest("CourierNewPSMT"), { font: "Courier", bold: false, italic: false });
});

test("a standard font keeps the line in its own font; the old words are gone from the file, the rest stays put", async () => {
  const src = await page(), l = (await lineAt(src, 0, 100, 404))!;
  assert.equal(await canReuse(src, 0, l, "Invoice total: 95.50"), true);
  const out = await run(src, [edit(l, "Invoice total: 95.50", true)]);
  const { seen } = await checkFile(out, 1);
  assert.match(seen[0].text, /Invoice total: 95\.50/); assert.doesNotMatch(seen[0].text, /120\.00/);
  assert.match(seen[0].text, /Unrelated line stays/); assert.match(seen[0].text, /Signed\s+by\s+Pat/);
  const raw = await rawText(out);
  assert.ok(!holds(raw, "120.00") && !raw.includes("120.00"), "the old number is in no stream");
  assert.match(raw, /\/F1 1 Tf 0\.2 0\.4 0\.6 rg 14 0 0 14 50 400 Tm/, "written with the line's own font resource, at its place and colour");
  const d = await reopen(out), g = pageGlyphs(d, d.getPage(0)).find(({ g }) => g.u === "I")!;
  assert.deepEqual([g.g.box[0], Math.round(g.g.box[1])], [50, 397]);
});

test("a font the file doesn't carry: retyped in the closest standard font, same size and colour", async () => {
  const src = await page(), l = (await lineAt(src, 0, 60, 364))!;
  assert.equal(l.text, "Signed by Pat"); assert.equal(l.embedded, false); assert.equal(l.standard, false);
  assert.equal(await canReuse(src, 0, l, "Signed by Ada"), false);
  const out = await run(src, [edit(l, "Signed by Ada", false)]);
  const s = (await pdfjsPages(out))[0];
  assert.match(s.text, /Signed by Ada/); assert.doesNotMatch(s.text, /Pat/);
  const doc = await reopen(out), fonts = doc.getPage(0).node.Resources()!.lookup(N("Font"), PDFDict);
  assert.ok(fonts.keys().some((k) => (fonts.lookup(k, PDFDict).lookup(N("BaseFont")) as PDFName).decodeText() === "Times-Bold"), "Georgia Bold → Times Bold");
});

test("a subset font is reused only for the letters it has; taking the words out entirely works too", async () => {
  const src = await page(), l = (await lineAt(src, 0, 60, 324))!;
  assert.equal(l.text, "STU"); assert.equal(l.embedded, true);
  assert.equal(await canReuse(src, 0, l, "VWX"), true);
  assert.equal(await canReuse(src, 0, l, "VWZ"), false, "Z isn't in this subset");
  const out = await run(src, [edit(l, "VWX", true)]);
  assert.match(await rawText(out), /\/F3 1 Tf .* Tm <000400050006> Tj/, "two-byte codes in the same font");
  const gone = await run(src, [edit(l, "", false)]);
  const d = await reopen(gone);
  assert.equal(pageGlyphs(d, d.getPage(0)).map(({ g }) => g.u).join(""), "Invoice total: 120.00Signed by PatUnrelated line stays", "only that line went");
});

test("two lines changed on one page, both in their own fonts", async () => {
  const src = await page(), a = (await lineAt(src, 0, 100, 404))!, b = (await lineAt(src, 0, 60, 324))!;
  const out = await run(src, [edit(a, "Invoice total: 1.00", true), { ...edit(b, "XWV", true), id: "e2" }]);
  const d = await reopen(out);
  assert.equal(pageGlyphs(d, d.getPage(0)).map(({ g }) => g.u).join(""), "Signed by PatUnrelated line staysInvoice total: 1.00XWV");
  await checkFile(out, 1);
});
