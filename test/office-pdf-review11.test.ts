// Office → PDF: the eleventh review of redaction. The default changed: a redacted copy is flattened first (flatten.ts).
// Every comment, form field and link that shows is drawn into its page, and then no annotation, form, bookmark, page
// label, layer, named destination or title reaches the copy at all, so no word has to be matched to keep one out. Kept
// on request ("less safe"), those still lose the words under the boxes by matching, and that matching got its own
// fixes: hosts compared in their ASCII form as the parser writes them, host:port with the trailing dot dropped, paths
// cut at segment boundaries, http and https as one site. Text is joined along its own line (turned or vertical text,
// forms inside forms in their own space), the search finds turned text, and a comment under a box whose words can't
// be read makes a kept copy a flattened one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFObject } from "@cantoo/pdf-lib";
import { findText, leftovers, redact } from "../src/office/pdf/redact.ts";
import { withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { holds, matcher } from "../src/office/pdf/terms.ts";
import { readSfnt } from "../src/office/pdf/fontscrub.ts";
import { type0, type1c, type3 } from "./office-pdf-fonts.ts";
import { pdfjsPages, rawText, redactKeeping, reopen, resourceOf } from "./office-pdf-helpers.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
const decode = (s: unknown) => decodePDFRawStream(s as PDFRawStream).decode();
type Res = Record<string, unknown>;
async function pages(list: [string, (doc: PDFDocument) => Res][], more?: (doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [content, res] of list) { const p = doc.addPage([612, 792]); p.node.set(N("Resources"), doc.context.obj(res(doc) as never)); p.node.set(N("Contents"), doc.context.register(doc.context.flateStream(content))); }
  more?.(doc);
  return doc.save();
}
const helv = (doc: PDFDocument) => doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
const addAnnots = (doc: PDFDocument, annots: Record<string, unknown>[], page = 0) => { const p = doc.getPage(page).node, had = p.Annots()?.asArray() ?? []; const refs = annots.map((a) => doc.context.register(doc.context.obj({ Type: "Annot", ...a } as never))); p.set(N("Annots"), doc.context.obj([...had, ...refs])); return refs; };
const links = (uris: string[], y = 100) => uris.map((u, k) => ({ Subtype: "Link", Rect: [50, y + 22 * k, 200, y + 18 + 22 * k], A: { S: "URI", URI: PDFString.of(u) } }));
const linksLeft = (doc: PDFDocument) => (doc.getPage(0).node.Annots()?.asArray() ?? []).map((r) => doc.context.lookup(r, PDFDict)).filter((a) => a.get(N("Subtype")) === N("Link")).map((a) => (a.lookup(N("A"), PDFDict).lookup(N("URI")) as PDFString).decodeText());
const outline = (doc: PDFDocument, titles: string[]) => {
  const ctx = doc.context, p = doc.getPage(0), items = titles.map((t) => ctx.register(ctx.obj({ Title: PDFHexString.fromText(t), Dest: [p.ref, N("Fit")] })));
  const root = ctx.register(ctx.obj({ Type: "Outlines", First: items[0], Last: items[items.length - 1], Count: items.length }));
  items.forEach((r, k) => { const d = ctx.lookup(r) as PDFDict; d.set(N("Parent"), root); if (k) d.set(N("Prev"), items[k - 1]); if (k < items.length - 1) d.set(N("Next"), items[k + 1]); });
  doc.catalog.set(N("Outlines"), root);
};
/** An appearance form: content, box, and its resources (Helvetica as /F1 unless given). */
const ap = (doc: PDFDocument, content: string, bbox: number[], extra: Record<string, unknown> = {}, font?: PDFRef) => doc.context.register(doc.context.flateStream(content, { Type: "XObject", Subtype: "Form", BBox: bbox, Resources: doc.context.obj({ Font: doc.context.obj({ F1: font ?? helv(doc) }) }), ...extra } as never));
async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = []): Promise<number> {
  const da = await pdfjsReader.open(a), db = await pdfjsReader.open(await withoutBoxes(b));
  try {
    const ia = await da.render(page, { scale: 2, annotations: true, allLayers: false }), ib = await db.render(page, { scale: 2, annotations: true, allLayers: false });
    if (ia.w !== ib.w || ia.h !== ib.h) return Infinity;
    const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
    let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24) n++;
    return n;
  } finally { await da.close(); await db.close(); }
}
/** Every string and name in the file outside content (dictionaries and arrays, walked from every object), decoded. */
function stringsAndNames(doc: PDFDocument): string[] {
  const out: string[] = [], seen = new Set<PDFObject>();
  const visit = (o: PDFObject | undefined, depth: number) => {
    if (!o || depth > 64 || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFString || o instanceof PDFHexString) out.push(o.decodeText());
    else if (o instanceof PDFName) out.push(o.decodeText());
    else if (o instanceof PDFStream) visit(o.dict, depth + 1);
    else if (o instanceof PDFDict) for (const [k, v] of o.entries()) { out.push(k.decodeText()); visit(v, depth + 1); }
    else if (o instanceof PDFArray) for (const v of o.asArray()) visit(v, depth + 1);
  };
  for (const [, o] of doc.context.enumerateIndirectObjects()) visit(o, 0);
  visit(doc.context.trailerInfo.Info, 0);
  return out;
}
const glyphLengths = (prog: Uint8Array) => { const sf = readSfnt(prog)!, loca = sf.tables.get("loca")!, dv = new DataView(loca.buffer, loca.byteOffset, loca.length); return Array.from({ length: loca.length / 4 - 1 }, (_, g) => dv.getUint32(4 * g + 4) - dv.getUint32(4 * g)); };

// ── A: flattened by default ──────────────────────────────
/** Page 1 holds every kind of annotation readers draw, page 2 none; the file carries the descriptive data the reviews
 *  of rounds 8–11 found words surviving in, all of it holding "Ada" in some form. */
async function everything(): Promise<Uint8Array> {
  return pages([["BT /F1 12 Tf 50 700 Td (Unrelated) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })], ["BT /F1 12 Tf 50 750 Td (Page two) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc), p1 = doc.getPage(1);
    const unmapped = type0(doc, [..."Ada"], "NOMAP"); (ctx.lookup(unmapped) as PDFDict).delete(N("ToUnicode")); // (no ToUnicode: its words can't be read)
    const vertical = type0(doc, [..."Ada"], "VERT"); (ctx.lookup(vertical) as PDFDict).set(N("Encoding"), N("Identity-V"));
    const inner = ctx.register(ctx.flateStream("BT /F1 12 Tf 0 6 Td (a) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 40, 20], Matrix: [1, 0, 0, 1, 18.676, 0], Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
    const ocgOn = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Ada layer") })), ocgOff = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Ada hidden") }));
    doc.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [ocgOn, ocgOff], D: ctx.obj({ ON: [ocgOn], OFF: [ocgOff] }) }));
    const widgets = addAnnots(doc, [
      { Subtype: "Widget", FT: "Tx", T: PDFString.of("Ada name"), TU: PDFString.of("Ada's name"), V: PDFString.of("Ada Quill"), DV: PDFString.of("Ada"), Rect: [50, 200, 250, 220], DA: PDFString.of("/Helv 12 Tf % Ada\n0 g"), AP: { N: ap(doc, "/Tx BMC q 1 1 198 18 re W n BT /F1 12 Tf 2 5 Td (Ada Quill) Tj ET Q EMC", [0, 0, 200, 20], {}, h) }, F: 4 },
      { Subtype: "Widget", FT: "Btn", T: PDFString.of("Agree"), V: N("Ada"), AS: N("Ada"), Rect: [300, 200, 316, 216], AP: { N: { Ada: ap(doc, "0 g 3 3 10 10 re f", [0, 0, 16, 16]), Off: ap(doc, "0.5 G 0.5 0.5 15 15 re S", [0, 0, 16, 16]) } }, F: 4 },
      { Subtype: "Widget", FT: "Ch", Ff: 1 << 17, T: PDFString.of("Pick"), V: PDFString.of("Ada%20Quill"), Opt: [[PDFString.of("Ada%20Quill"), PDFString.of("Ada Quill")], PDFString.of("Other")], Rect: [350, 200, 500, 220], DA: PDFString.of("/Helv 12 Tf 0 g"), AP: { N: ap(doc, "BT /F1 12 Tf 2 5 Td (Ada Quill) Tj ET", [0, 0, 150, 20], {}, h) }, F: 4 },
      { Subtype: "Widget", FT: "Btn", Ff: 1 << 16, T: PDFString.of("Push"), Rect: [50, 160, 150, 180], AP: { N: ap(doc, "BT /F1 12 Tf 4 6 Td (Ad) Tj ET /In Do", [0, 0, 100, 20], { Resources: ctx.obj({ Font: ctx.obj({ F1: h }), XObject: ctx.obj({ In: inner }) }) }) }, F: 4 },
    ], 1);
    addAnnots(doc, [
      { Subtype: "FreeText", Rect: [50, 600, 250, 630], Contents: PDFString.of("Ada"), RC: PDFString.of("<body><p>Ada</p></body>"), Subj: PDFString.of("Ada"), T: PDFString.of("Ada"), DA: PDFString.of("/Helv 12 Tf 0 g"), DS: PDFString.of("font: Ada"), AP: { N: ap(doc, "1 0 0 rg 0 0 200 30 re S 0 g BT /F1 12 Tf 4 10 Td (Ad) Tj (a) Tj ET", [0, 0, 200, 30], {}, h) } },
      { Subtype: "FreeText", Rect: [300, 600, 330, 700], Contents: PDFString.of("turned"), AP: { N: ap(doc, "BT /F1 12 Tf 0 1 -1 0 20 4 Tm (Ad) Tj (a) Tj ET", [0, 0, 30, 100], {}, h) } },
      { Subtype: "FreeText", Rect: [350, 600, 380, 700], Contents: PDFString.of("vertical"), AP: { N: ap(doc, "BT /F1 12 Tf 10 90 Td <00010002> Tj <0003> Tj ET", [0, 0, 30, 100], {}, vertical) } },
      { Subtype: "FreeText", Rect: [400, 600, 500, 630], Contents: PDFString.of("unread"), AP: { N: ap(doc, "BT /F1 12 Tf 4 10 Td <000100020003> Tj ET", [0, 0, 100, 30], {}, unmapped) } },
      { Subtype: "Square", Rect: [300, 450, 400, 550], Contents: PDFString.of("Ada"), OC: ocgOn, AP: { N: ap(doc, "0 0 1 RG 2 w 1 1 98 98 re S", [0, 0, 100, 100]) } },
      { Subtype: "Square", Rect: [450, 450, 550, 550], Contents: PDFString.of("Ada hidden"), OC: ocgOff, AP: { N: ap(doc, "0 0 0 rg 0 0 100 100 re f", [0, 0, 100, 100]) } },
      { Subtype: "Stamp", Rect: [50, 450, 150, 550], Name: N("Ada"), AP: { N: ap(doc, "0 0.5 0 rg 10 10 80 30 re f", [10, 10, 90, 40], { Matrix: [0, 1, -1, 0, 0, 0] }) } },
      { Subtype: "Text", Rect: [450, 300, 470, 320], Contents: PDFString.of("Ada"), F: 24, AP: { N: ap(doc, "1 1 0 rg 0 0 20 20 re f", [0, 0, 20, 20]) } },
      { Subtype: "Popup", Rect: [450, 100, 600, 180], Contents: PDFString.of("Ada"), Open: true },
      { Subtype: "Square", Rect: [450, 350, 550, 400], F: 2, Contents: PDFString.of("Ada"), AP: { N: ap(doc, "0 g 0 0 100 50 re f", [0, 0, 100, 50]) } },
      ...links(["https://example.com/Ada", "https://example.com/A%09da", "mailto:alice@gmail.com", "https://xn--strae-oqa.de:8080/Ada", "https://example.com.:8080/help", "https://example.com/Adams"], 250),
      { Subtype: "Link", Rect: [300, 250, 400, 270], Dest: PDFString.of("Ada"), Border: [0, 0, 1] },
    ], 1);
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: widgets, DR: ctx.obj({ Font: ctx.obj({ Helv: h }) }), DA: PDFString.of("/Helv 0 Tf % Ada\n0 g") }));
    doc.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: [PDFString.of("Ada"), ctx.obj([p1.ref, N("Fit")])] }) }));
    doc.catalog.set(N("PageLabels"), ctx.obj({ Nums: [0, ctx.obj({ S: "D", P: PDFHexString.fromText("Ada-") })] }));
    outline(doc, ["Ada", "STRAẞE", "Notes"]);
    doc.setTitle("Ada"); doc.setAuthor("Ada"); doc.setSubject("Ada");
  });
}
test("R11-A1 flattened by default: page 2's comments, fields and links are drawn into it, pixel for pixel as pdf.js draws them; nothing interactive or descriptive is left, with no word matched", async () => {
  const src = await everything(), mark: Rect = [45, 690, 100, 30]; // (a box over "Unrelated" only: no word in it is in any of the data)
  const { bytes, report } = await redact(src, [{ page: 0, rects: [mark] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2 draws exactly as pdf.js draws the original with its annotations");
  assert.equal(await diffPages(src, bytes, 0, [mark]), 0, "page 1 outside the box too");
  const text = (await pdfjsPages(bytes))[1].text;
  assert.match(text, /Ada Quill/, "a field's value is part of the page now"); assert.match(text, /Ada/);
  const out = await reopen(bytes);
  assert.deepEqual(out.catalog.keys().map(String).sort(), ["/Pages", "/Type"], "no form, bookmarks, labels, layers or names");
  assert.ok(out.getPages().every((p) => !p.node.has(N("Annots"))), "no annotation on any page");
  assert.equal(out.getTitle(), undefined); assert.equal(out.getAuthor(), undefined);
  const left = stringsAndNames(out).filter((s) => /ada|stra/i.test(s));
  assert.deepEqual(left, [], "no string or name in the file holds the words, whatever form they were in");
  assert.ok(!/ada layer|ada hidden/i.test(await rawText(bytes)), "the layers' names are nowhere, content included");
  assert.equal(report.implicit, 1, "(the only word taken out was Unrelated: nothing was matched)");
  const f = report.flattened!;
  assert.deepEqual([f.widgets, f.comments, f.links, f.hidden, f.bookmarks, f.labels, f.layers], [4, 7, 7, 3, true, true, true], "what the report says went into the page and what went");
});
test("R11-A2 kept on request instead, the same file loses the words only where they're matched: the default is what removes them all", async () => {
  const src = await everything(), mark: Rect = [45, 690, 100, 30];
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [mark] }]);
  assert.equal(report.flattened, null);
  const out = await reopen(bytes);
  assert.ok(stringsAndNames(out).some((s) => /ada/i.test(s)), "(nothing under the box named them, so a kept copy keeps them: what the flattened default is for)");
});
test("R11-A3 a field with no appearance (NeedAppearances) is drawn for its value before the page is flattened; a check box with none is drawn in its state", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (Unrelated) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc);
    const w = addAnnots(doc, [
      { Subtype: "Widget", FT: "Tx", T: PDFString.of("Name"), V: PDFString.of("Grace Hopper"), Rect: [50, 400, 300, 420], DA: PDFString.of("/Helv 12 Tf 0 g"), F: 4, P: doc.getPage(0).ref },
      { Subtype: "Widget", FT: "Btn", T: PDFString.of("Agree"), V: N("Yes"), Rect: [50, 350, 66, 366], F: 4, P: doc.getPage(0).ref },
    ]);
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: w, DR: ctx.obj({ Font: ctx.obj({ Helv: h }) }), NeedAppearances: true }));
  });
  const { bytes, report } = await redact(src, [{ page: 0, rects: [[45, 690, 100, 30]] }]);
  assert.match((await pdfjsPages(bytes))[0].text, /Grace Hopper/);
  assert.equal(report.flattened?.widgets, 2);
  const out = await reopen(bytes);
  assert.equal(out.catalog.get(N("AcroForm")), undefined);
  const xo = out.getPage(0).node.Resources()!.lookup(N("XObject"), PDFDict);
  assert.equal(xo.keys().length, 2, "both widgets are drawn into the page");
});
test("R11-A4 the search finds the words a comment or a field shows, where a flattened copy draws them, and the copy takes them out there and nowhere else", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (Page) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const h = helv(doc);
    const w = addAnnots(doc, [
      { Subtype: "Widget", FT: "Tx", T: PDFString.of("Name"), V: PDFString.of("Ada Quill"), Rect: [50, 400, 250, 420], DA: PDFString.of("/Helv 12 Tf 0 g"), AP: { N: ap(doc, "BT /F1 12 Tf 2 5 Td (Ada Quill) Tj ET", [0, 0, 200, 20], {}, h) }, F: 4 },
      { Subtype: "FreeText", Rect: [50, 300, 250, 330], AP: { N: ap(doc, "BT /F1 12 Tf 4 10 Td (Note on Ada) Tj ET", [0, 0, 200, 30], {}, h) } },
    ]);
    doc.catalog.set(N("AcroForm"), doc.context.obj({ Fields: [w[0]], DR: doc.context.obj({ Font: doc.context.obj({ Helv: h }) }) }));
  });
  const hits = await findText(src, ["Ada"]);
  assert.equal(hits.length, 2, "the field and the comment");
  const marks = hits.map((x) => ({ page: x.page, rects: x.rects }));
  const { bytes } = await redact(src, marks);
  const text = (await pdfjsPages(bytes))[0].text;
  assert.doesNotMatch(text, /Ada/); assert.match(text, /Quill/); assert.match(text, /Note on/); assert.match(text, /Page/);
  assert.equal(await leftovers(bytes, marks), 0);
});
test("R11-A5 layers are flattened: what a layer that's on holds is drawn with no layer around it, what an off one holds is gone, even with hidden content kept", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (Unrelated) Tj ET /OC /L1 BDC BT /F1 12 Tf 50 600 Td (Shown text) Tj ET EMC /OC /L2 BDC BT /F1 12 Tf 50 550 Td (Off text) Tj ET EMC /X Do", (doc) => {
    const ctx = doc.context, h = helv(doc), on = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Secret layer") })), off = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Other secret") }));
    doc.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [on, off], D: ctx.obj({ ON: [on], OFF: [off] }) }));
    const x = ctx.register(ctx.flateStream("/OC /M1 BDC BT /F1 12 Tf 50 500 Td (Form text) Tj ET EMC", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], OC: on, Resources: ctx.obj({ Font: ctx.obj({ F1: h }), Properties: ctx.obj({ M1: on }) }) } as never));
    return { Font: ctx.obj({ F1: h }), Properties: ctx.obj({ L1: on, L2: off }), XObject: ctx.obj({ X: x }) };
  }]]);
  for (const keepHidden of [false, true]) {
    const { bytes } = await redact(src, [{ page: 0, rects: [[45, 690, 100, 30]] }], { keepHidden });
    const text = (await pdfjsPages(bytes))[0].text;
    assert.match(text, /Shown text/); assert.match(text, /Form text/); assert.doesNotMatch(text, /Off text/, `keepHidden ${keepHidden}`);
    const out = await reopen(bytes);
    assert.equal(out.catalog.get(N("OCProperties")), undefined);
    assert.ok(!/secret/i.test(await rawText(bytes)), "no layer's name anywhere");
    assert.equal(await diffPages(src, bytes, 0, [[45, 690, 100, 30]]), 0, "the page draws as it did");
  }
});
test("R11-A6 a widget's appearance with no resources of its own draws with the form's: flattened or kept, its glyphs leave the font the page's K also uses", async () => {
  const build = () => {
    let f: PDFRef | null = null;
    return pages([["BT /F0 20 Tf 50 300 Td <000A> Tj ET", (doc) => { f = type0(doc, [..."SENSITIVEK"]); return { Font: doc.context.obj({ F0: f }) }; }]], (doc) => {
      const ctx = doc.context, codes = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((c) => c.toString(16).padStart(4, "0")).join("");
      const look = ctx.register(ctx.flateStream(`BT /F0 20 Tf 4 6 Td <${codes}> Tj ET`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 250, 30] } as never)); // (no /Resources: the form's /DR has /F0)
      const w = addAnnots(doc, [{ Subtype: "Widget", FT: "Tx", T: PDFString.of("Code"), Rect: [300, 500, 550, 530], DA: PDFString.of("/F0 20 Tf 0 g"), F: 4, AP: { N: look } }]);
      doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: w, DR: ctx.obj({ Font: ctx.obj({ F0: f! }) }) }));
    });
  };
  for (const run of [redact, redactKeeping]) {
    const src = await build(), mark: Rect = [295, 495, 260, 40];
    const { bytes, report } = await run(src, [{ page: 0, rects: [mark] }]);
    assert.deepEqual(report.pictures, []);
    const font = resourceOf(await reopen(bytes), 0, "Font", "F0") as PDFDict;
    const len = glyphLengths(decode(font.lookup(N("DescendantFonts"), PDFArray).lookup(0, PDFDict).lookup(N("FontDescriptor"), PDFDict).lookup(N("FontFile2"))));
    for (let g = 1; g <= 9; g++) assert.equal(len[g], 0, `glyph ${g} is empty (${run === redact ? "flattened" : "kept"})`);
    assert.ok(len[10] > 0, "K stays");
    assert.equal(await diffPages(src, bytes, 0, [mark]), 0);
  }
});

test("R11-A7 the round-4 file, flattened: Type 3, TrueType and CFF subsets, check boxes in every state, layers and links; every unmarked page draws as pdf.js draws the original with its annotations", async () => {
  const tt = [..."SENITVKAB"], cf = ["S", "E", "N", "I", "T", "V", "K", "A"];
  const src = await PDFDocument.create(), ctx = src.context;
  const fTT = type0(src, tt), fCF = type1c(src, cf), f3 = type3(src, ["A", "B", "C"]), h = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
  const ocg = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Notes layer") })), off = ctx.register(ctx.obj({ Type: "OCG", Name: PDFHexString.fromText("Hidden layer") }));
  src.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [ocg, off], D: ctx.obj({ ON: [ocg], OFF: [off] }) }));
  const res = () => ctx.obj({ Font: ctx.obj({ TT: fTT, CF: fCF, T3: f3, H: h }), Properties: ctx.obj({ L1: ocg, L2: off }) });
  const hex = (codes: number[], w: number) => codes.map((c) => c.toString(16).padStart(w, "0")).join("");
  for (const c of [
    `BT /TT 24 Tf 50 700 Td <${hex([1, 2, 3, 1], 4)}> Tj ET BT /CF 24 Tf 50 600 Td <${hex([1, 2, 3], 2)}> Tj ET BT /H 12 Tf 50 300 Td (Page one keeps this) Tj ET`,
    `BT /TT 24 Tf 50 700 Td <${hex([7, 8, 9, 4, 5], 4)}> Tj ET BT /CF 24 Tf 50 600 Td <${hex([7, 8, 4, 5], 2)}> Tj ET BT /T3 24 Tf 50 500 Td <010203> Tj ET /OC /L1 BDC BT /H 14 Tf 50 400 Td (In a layer) Tj ET EMC /OC /L2 BDC BT /H 14 Tf 50 380 Td (Hidden) Tj ET EMC`,
    `BT /TT 24 Tf 50 700 Td <${hex([6, 4, 9], 4)}> Tj ET BT /CF 24 Tf 50 600 Td <${hex([6, 8], 2)}> Tj ET BT /T3 24 Tf 50 500 Td <0302> Tj ET`,
  ]) { const p = src.addPage([612, 792]); p.node.set(N("Resources"), res()); p.node.set(N("Contents"), ctx.register(ctx.flateStream(c))); }
  const form = src.getForm();
  ([["Yes", "Yes"], ["Off", "Yes"], ["A", "A"]] as [string, string][]).forEach(([as, on], i) => {
    const onAp = ctx.register(ctx.flateStream("0 g 3 3 10 10 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 16, 16] } as never)), offAp = ctx.register(ctx.flateStream("0.5 G 0.5 0.5 15 15 re S", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 16, 16] } as never));
    const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Btn", T: PDFString.of(`Box${i}`), V: N(as), AS: N(as), Rect: [300 + 30 * i, 300, 316 + 30 * i, 316], AP: ctx.obj({ N: ctx.obj({ [on]: onAp, Off: offAp }) }), F: 4, P: src.getPage(1).ref }));
    (src.getPage(1).node.Annots() ?? (src.getPage(1).node.set(N("Annots"), ctx.obj([])), src.getPage(1).node.Annots()!)).push(w);
    form.acroForm.dict.lookup(N("Fields"), PDFArray).push(w);
  });
  src.getPage(2).node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100, 200, 120], Dest: PDFString.of("two"), Border: [0, 0, 1] }))]));
  src.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: [PDFString.of("two"), ctx.obj([src.getPage(1).ref, N("Fit")])] }) }));
  const bytes0 = await src.save(), mark: Rect = [45, 590, 160, 140];
  const { bytes, report } = await redact(bytes0, [{ page: 0, rects: [mark] }]);
  assert.deepEqual(report.pictures, []);
  for (const p of [1, 2]) assert.equal(await diffPages(bytes0, bytes, p), 0, `page ${p + 1} draws exactly as it did, its check boxes drawn into it`);
  assert.equal(await diffPages(bytes0, bytes, 0, [mark]), 0, "and page 1 outside the box");
  assert.equal(report.fonts, 3, "both subsets lost glyphs only page 1 drew (and the hidden layer's Helvetica, its words: round 13)");
  const out = await reopen(bytes);
  assert.ok(out.getPages().every((p) => !p.node.has(N("Annots")))); assert.equal(out.catalog.get(N("OCProperties")), undefined);
});

test("R11-A8 every kind of annotation a reader draws, on a plain and a turned page: drawn in where §12.5.5 puts it (a /Matrix and an offset box too), /CA never applied over an appearance, hidden, no-view, closed-layer and pop-ups not drawn", async () => {
  for (const rotate of [0, 90]) {
    const src = await pages([["BT /F1 12 Tf 50 700 Td (Unrelated) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })], ["BT /F1 12 Tf 50 750 Td (Page two) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
      const ctx = doc.context, h = helv(doc), f = (c: string, b: number[], x: Record<string, unknown> = {}) => ap(doc, c, b, x, h);
      const on = ctx.register(ctx.obj({ Type: "OCG", Name: PDFString.of("On") })), off = ctx.register(ctx.obj({ Type: "OCG", Name: PDFString.of("Off") }));
      doc.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [on, off], D: ctx.obj({ ON: [on], OFF: [off] }) }));
      if (rotate) doc.getPage(1).node.set(N("Rotate"), ctx.obj(rotate));
      const w = addAnnots(doc, [
        { Subtype: "Widget", FT: "Tx", T: PDFString.of("Name"), V: PDFString.of("Ada Quill"), Rect: [50, 200, 250, 220], DA: PDFString.of("/Helv 12 Tf 0 g"), AP: { N: f("/Tx BMC q 1 1 198 18 re W n BT /F1 12 Tf 2 5 Td (Ada Quill) Tj ET Q EMC", [0, 0, 200, 20]) }, F: 4 },
        { Subtype: "Widget", FT: "Btn", T: PDFString.of("Agree"), V: N("Yes"), AS: N("Yes"), Rect: [300, 200, 316, 216], AP: { N: { Yes: f("0 g 3 3 10 10 re f", [0, 0, 16, 16]), Off: f("0.5 G 0.5 0.5 15 15 re S", [0, 0, 16, 16]) } }, F: 4 },
        { Subtype: "Widget", FT: "Btn", T: PDFString.of("Agree2"), V: N("Off"), AS: N("Off"), Rect: [340, 200, 356, 216], AP: { N: { Yes: f("0 g 3 3 10 10 re f", [0, 0, 16, 16]), Off: f("0.5 G 0.5 0.5 15 15 re S", [0, 0, 16, 16]) } }, F: 4 },
        { Subtype: "Widget", FT: "Tx", T: PDFString.of("Other"), V: PDFString.of("Quill"), Rect: [50, 150, 250, 170], DA: PDFString.of("/Helv 12 Tf 0 g"), AP: { N: ctx.register(ctx.flateStream("BT /Helv 12 Tf 2 5 Td (Quill) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 20] } as never)) }, F: 4 },
        { Subtype: "Widget", FT: "Sig", T: PDFString.of("Sign"), Rect: [300, 50, 500, 100], AP: { N: f("0 0 1 rg 0 0 200 50 re f", [0, 0, 200, 50]) }, F: 4 },
      ], 1);
      doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: w, DR: ctx.obj({ Font: ctx.obj({ Helv: h }) }), DA: PDFString.of("/Helv 0 Tf 0 g") }));
      addAnnots(doc, [
        { Subtype: "FreeText", Rect: [50, 600, 250, 630], Contents: PDFString.of("hello"), DA: PDFString.of("/Helv 12 Tf 0 g"), AP: { N: f("1 0 0 rg 0 0 200 30 re S 0 g BT /F1 12 Tf 4 10 Td (Free text) Tj ET", [0, 0, 200, 30]) } },
        { Subtype: "Square", Rect: [300, 600, 400, 680], C: [0, 0, 1], AP: { N: f("0 0 1 RG 2 w 1 1 98 78 re S", [0, 0, 100, 80]) } },
        { Subtype: "Stamp", Rect: [50, 450, 150, 550], AP: { N: f("0 0.5 0 rg 10 10 80 30 re f", [10, 10, 90, 40], { Matrix: [0, 1, -1, 0, 0, 0] }) } },
        { Subtype: "Square", Rect: [300, 450, 400, 550], CA: 0.5, AP: { N: f("1 0 0 rg 0 0 100 100 re f", [0, 0, 100, 100]) } },
        { Subtype: "Square", Rect: [450, 450, 550, 550], F: 2, AP: { N: f("0 0 0 rg 0 0 100 100 re f", [0, 0, 100, 100]) } },
        { Subtype: "Square", Rect: [450, 300, 550, 400], F: 32, AP: { N: f("0 0 0 rg 0 0 100 100 re f", [0, 0, 100, 100]) } },
        { Subtype: "Link", Rect: [50, 300, 200, 320], Border: [0, 0, 1], C: [0, 0, 1], A: { S: "URI", URI: PDFString.of("https://example.com/") } },
        { Subtype: "Ink", Rect: [300, 300, 400, 400], InkList: [[300, 300, 400, 400]], AP: { N: f("0 1 0 RG 3 w 0 0 m 100 100 l S", [0, 0, 100, 100]) } },
        { Subtype: "Highlight", Rect: [45, 745, 120, 765], QuadPoints: [45, 765, 120, 765, 45, 745, 120, 745], C: [1, 1, 0], AP: { N: f("/GS gs 1 1 0 rg 0 0 75 20 re f", [0, 0, 75, 20], { Resources: ctx.obj({ ExtGState: ctx.obj({ GS: ctx.obj({ BM: "Multiply" }) }) }), Group: ctx.obj({ S: "Transparency" }) }) } },
        ...(rotate ? [] : [{ Subtype: "Text", Rect: [450, 200, 470, 220], Contents: PDFString.of("a note"), F: 4, AP: { N: f("1 1 0 rg 0 0 20 20 re f 0 G 0 0 20 20 re S", [0, 0, 20, 20]) } }]), // (a note is NoRotate on a turned page, R13-10: pdf.js doesn't turn it)
        { Subtype: "Popup", Rect: [450, 100, 600, 180], Open: true },
        { Subtype: "Square", Rect: [50, 50, 150, 100], OC: off, AP: { N: f("0 0 0 rg 0 0 100 50 re f", [0, 0, 100, 50]) } },
        { Subtype: "Square", Rect: [200, 50, 300, 100], OC: on, AP: { N: f("0 0.6 0 rg 0 0 100 50 re f", [0, 0, 100, 50]) } },
      ], 1);
    });
    const { bytes, report } = await redact(src, [{ page: 0, rects: [[45, 690, 100, 30]] }]);
    assert.deepEqual(report.pictures, []);
    assert.equal(await diffPages(src, bytes, 1), 0, `page 2 (turned ${rotate}) draws as pdf.js draws the original with its annotations`);
    const f = report.flattened!;
    assert.deepEqual([f.widgets, f.comments, f.links, f.hidden], [5, rotate ? 7 : 8, 1, 4]);
    assert.match((await pdfjsPages(bytes))[1].text, /Free text/);
  }
});

// ── B: kept on request ("less safe") ─────────────────────
test("R11-B2 text joins along its own line: an appearance's (Ad) Tj (a) Tj turned a quarter, and a vertical font's A d a, read \"Ada\"; the title and the /Ada link go", async () => {
  for (const kind of ["turned", "vertical"] as const) {
    const src = await pages([["BT /F1 12 Tf 50 650 Td (Page text) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
      let look: PDFRef;
      if (kind === "turned") look = ap(doc, "BT /F1 12 Tf 0 1 -1 0 20 4 Tm (Ad) Tj (a) Tj ET", [0, 0, 30, 100]);
      else { const v = type0(doc, [..."Ada"], "VERT"); (doc.context.lookup(v) as PDFDict).set(N("Encoding"), N("Identity-V")); look = ap(doc, "BT /F1 12 Tf 10 90 Td <00010002> Tj <0003> Tj ET", [0, 0, 30, 100], {}, v); }
      addAnnots(doc, [{ Subtype: "FreeText", Rect: [300, 500, 330, 600], DA: PDFString.of("/Helv 12 Tf 0 g"), F: 4, AP: { N: look } }, ...links(["https://example.com/Ada", "https://example.com/other"])]);
      doc.setTitle("Ada");
    });
    const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[295, 495, 40, 110]] }], { keepTitle: true });
    const out = await reopen(bytes);
    assert.equal(out.getTitle(), "[redacted]", kind); assert.deepEqual(linksLeft(out), ["https://example.com/other"], kind);
  }
});
test("R11-B3 a form inside an appearance is read in the space it's drawn in: its own matrix and the one it's drawn under, so \"Ad\" and an inner \"a\" read \"Ada\"", async () => {
  const src = await pages([["BT /F1 12 Tf 50 650 Td (Page text) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc);
    const inner = ctx.register(ctx.flateStream("BT /F1 12 Tf 0 6 Td (a) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 40, 20], Matrix: [1, 0, 0, 1, 18.676, 0], Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
    const mid = ctx.register(ctx.flateStream("q 1 0 0 1 0 0 cm /In Do Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 20], Resources: ctx.obj({ XObject: ctx.obj({ In: inner }) }) } as never));
    const look = ap(doc, "BT /F1 12 Tf 4 6 Td (Ad) Tj ET /Mid Do", [0, 0, 100, 20], { Matrix: [2, 0, 0, 2, 0, 0], Resources: ctx.obj({ Font: ctx.obj({ F1: h }), XObject: ctx.obj({ Mid: mid }) }) });
    addAnnots(doc, [{ Subtype: "FreeText", Rect: [300, 500, 500, 540], DA: PDFString.of("/Helv 12 Tf 0 g"), F: 4, AP: { N: look } }, ...links(["https://example.com/Ada", "https://example.com/other"])]);
    doc.setTitle("Ada");
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[295, 495, 210, 50]] }], { keepTitle: true });
  const out = await reopen(bytes);
  assert.equal(out.getTitle(), "[redacted]"); assert.deepEqual(linksLeft(out), ["https://example.com/other"]);
});
test("R11-B3b the search finds turned text: \"Ada\" in a line turned a quarter is one mark along it, covering A, d and a only", async () => {
  const src = await pages([["BT /F1 12 Tf 0 1 -1 0 300 300 Tm (Ada Quill) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]]);
  const hits = await findText(src, ["Ada"]);
  assert.equal(hits.length, 1); assert.equal(hits[0].rects.length, 1, "one mark for one line");
  const r = hits[0].rects[0];
  assert.ok(r[1] >= 299 && r[1] + r[3] <= 300 + 12 * (0.667 + 0.556 + 0.556) + 1, `the mark runs up the line over A, d and a only (${r.map((v) => v.toFixed(1)).join(", ")})`);
  const { bytes } = await redact(src, hits.map((x) => ({ page: x.page, rects: x.rects })));
  const text = (await pdfjsPages(bytes))[0].text;
  assert.doesNotMatch(text, /Ada/); assert.match(text, /Quill/);
});
test("R11-B4 kept on request, but a comment under a box draws text whose words can't be read: the copy is flattened instead, and says why", async () => {
  const src = await pages([["BT /F1 12 Tf 50 650 Td (Page text) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const f = type0(doc, [..."Ada"], "NOMAP"); (doc.context.lookup(f) as PDFDict).delete(N("ToUnicode"));
    addAnnots(doc, [{ Subtype: "FreeText", Rect: [300, 500, 400, 530], F: 4, AP: { N: ap(doc, "BT /F1 12 Tf 4 10 Td <000100020003> Tj ET", [0, 0, 100, 30], {}, f) } }, ...links(["https://example.com/Ada"])]);
    outline(doc, ["Ada"]);
  });
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[295, 495, 110, 40]] }]);
  assert.match(report.flatWhy ?? "", /can't be read/);
  assert.ok(report.flattened);
  const out = await reopen(bytes);
  assert.deepEqual(linksLeft(out), []); assert.equal(out.catalog.get(N("Outlines")), undefined, "no bookmarks, no links: nothing a word could hide in");
});
test("R11-B5 hosts are compared as the URL parser writes them, before any fold: \"https://straße.de\" takes links to xn--strae-oqa.de, with its port too", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (https://straße.de) Tj ET BT /F1 12 Tf 50 650 Td (https://straße.de:8080) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" })) }) })]], (doc) =>
    addAnnots(doc, links(["https://xn--strae-oqa.de/x", "http://xn--strae-oqa.de:8080/help", "https://straße.de/y", "https://other.de/", "https://xn--strae-oqa.de:9090/"])));
  const marks = [...await findText(src, ["https://straße.de"], undefined, true), ...await findText(src, ["https://straße.de:8080"], undefined, true)].map((h) => ({ page: h.page, rects: h.rects }));
  assert.equal(marks.length, 3, "(the first term is in both lines)");
  const { bytes } = await redactKeeping(src, marks);
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://other.de/", "https://xn--strae-oqa.de:9090/"]);
  assert.ok(holds(matcher(["straße.de"]), "https://xn--strae-oqa.de/", true), "a bare host too");
});
test("R11-B6 a host with a port is matched with its trailing dot dropped, on either side", async () => {
  for (const [term, link] of [["example.com.:8080", "https://example.com:8080/help"], ["example.com:8080", "https://example.com.:8080/help"]]) {
    assert.ok(holds(matcher([term]), link, true), `${term} takes ${link}`);
    assert.ok(!holds(matcher([term]), link.replace("8080", "8081"), true));
  }
  const src = await pages([["BT /F1 12 Tf 50 700 Td (example.com.:8080) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => addAnnots(doc, links(["https://example.com:8080/help", "https://example.com/help"])));
  const { bytes } = await redactKeeping(src, (await findText(src, ["example.com.:8080"], undefined, true)).map((h) => ({ page: h.page, rects: h.rects })));
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://example.com/help"]);
});
test("R11-B7 a path matches at segment boundaries: /Ada takes /Ada, /Ada/…, /Ada?… and /Ada#…, never /Adams; and http is the same site as https", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (https://example.com/Ada) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) =>
    addAnnots(doc, links(["https://example.com/Ada", "https://example.com/Ada/x", "https://example.com/Ada?y=1", "https://example.com/Ada#z", "https://example.com/Adams", "http://example.com/Ada", "https://other.example/Ada2"])));
  const { bytes } = await redactKeeping(src, (await findText(src, ["https://example.com/Ada"], undefined, true)).map((h) => ({ page: h.page, rects: h.rects })));
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://example.com/Adams", "https://other.example/Ada2"]);
});
