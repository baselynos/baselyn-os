// Office → PDF: the twelfth review of redaction, on the flattened default. A: a flattened copy keeps, of every object a
// page draws with, only the keys its kind is drawn with (allow.ts), under neutral names R1, R2…, and the check refuses
// anything else. B: every content stream is written again from its tokens (no comments, no marked content, nothing
// but drawing operators). 3: layers are worked out the way a viewer works them out (/VE, policies, view usage) before
// they're flattened. 4: a comment with no appearance is drawn the way pdf.js draws it, or its page becomes a picture.
// 5: an unknown annotation type with Invisible set isn't drawn. 6: NoRotate keeps an appearance upright on a turned
// page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFObject } from "@cantoo/pdf-lib";
import { redact } from "../src/office/pdf/redact.ts";
import { verifyRedaction, withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { canonContent, parseContent } from "../src/office/pdf/content.ts";
import { type0, type3 } from "./office-pdf-fonts.ts";
import { pdfjsPages, rawText, reopen } from "./office-pdf-helpers.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const N = (s: string) => PDFName.of(s);
type Res = Record<string, unknown>;
async function pages(list: [string, (doc: PDFDocument) => Res][], more?: (doc: PDFDocument) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [content, res] of list) { const p = doc.addPage([612, 792]); p.node.set(N("Resources"), doc.context.obj(res(doc) as never)); p.node.set(N("Contents"), doc.context.register(doc.context.flateStream(content))); }
  more?.(doc);
  return doc.save();
}
const helv = (doc: PDFDocument) => doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
const UNRELATED: Rect = [5, 5, 20, 20]; // (a box over nothing: no word is taken out, nothing is matched)
async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = [], turned = false): Promise<number> {
  const da = await pdfjsReader.open(a), db = await pdfjsReader.open(await withoutBoxes(b));
  try {
    const ia = await da.render(page, { scale: 2, annotations: true, allLayers: false, turned }), ib = await db.render(page, { scale: 2, annotations: true, allLayers: false, turned });
    if (ia.w !== ib.w || ia.h !== ib.h) return Infinity;
    const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
    let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24) n++;
    return n;
  } finally { await da.close(); await db.close(); }
}
/** Every name, key and string in the file outside stream data. */
function namesAndStrings(doc: PDFDocument): string[] {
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
  return out;
}
/** Every content stream a page draws (its contents, the forms and patterns it uses at any depth, Type 3 glyphs). */
function contentStreams(doc: PDFDocument): Uint8Array[] {
  const out: Uint8Array[] = [], seen = new Set<PDFObject>(), dec = (s: PDFStream) => decodePDFRawStream(s as PDFRawStream).decode();
  const res = (r: PDFObject | undefined) => {
    const d = r instanceof PDFRef ? doc.context.lookup(r) : r;
    if (!(d instanceof PDFDict)) return;
    for (const kind of ["XObject", "Pattern", "Font"]) for (const [, v] of d.lookupMaybe(N(kind), PDFDict)?.entries() ?? []) {
      const x = v instanceof PDFRef ? doc.context.lookup(v) : v;
      if (!x || seen.has(x)) continue; seen.add(x);
      if (x instanceof PDFStream && (x.dict.get(N("Subtype")) === N("Form") || x.dict.has(N("PatternType")))) { out.push(dec(x)); res(x.dict.get(N("Resources"))); }
      if (x instanceof PDFDict && x.get(N("Subtype")) === N("Type3")) { for (const [, p] of x.lookup(N("CharProcs"), PDFDict).entries()) out.push(dec(doc.context.lookup(p) as PDFStream)); res(x.get(N("Resources"))); }
    }
  };
  for (const p of doc.getPages()) { const c = p.node.lookup(N("Contents")); for (const r of c instanceof PDFArray ? c.asArray() : [p.node.get(N("Contents"))]) out.push(dec(doc.context.lookup(r) as PDFStream)); res(p.node.get(N("Resources"))); }
  return out;
}

// ── A: what a resource keeps, and what it's called ───────
async function wordy(): Promise<Uint8Array> {
  return pages([["0 g 10 10 5 5 re f", () => ({})], [
    "q 50 0 0 50 50 600 cm /AdaPic Do Q /AdaGS gs /AdaForm Do BT /AdaFont 14 Tf 50 500 Td (Kept words) Tj ET /AdaCS cs 0.5 sc 300 500 40 40 re f /AdaPat scn /Pattern cs /AdaPat scn 360 500 40 40 re f q 420 500 40 40 re W n /AdaSh sh Q",
    (doc) => {
      const ctx = doc.context, h = helv(doc), vendor = PDFString.of("Ada vendor");
      const meta = ctx.register(ctx.stream("<x:xmpmeta>Ada</x:xmpmeta>", { Type: "Metadata", Subtype: "XML" } as never));
      const pic = ctx.register(ctx.flateStream(new Uint8Array(4 * 4 * 3).fill(90), { Type: "XObject", Subtype: "Image", Width: 4, Height: 4, ColorSpace: "DeviceRGB", BitsPerComponent: 8, Name: N("Ada"), ID: PDFString.of("Ada id"), Metadata: meta, OPI: ctx.obj({ "1.3": ctx.obj({ F: PDFString.of("Ada.tif") }) }), StructParent: 3, AdaVendor: vendor } as never));
      const form = ctx.register(ctx.flateStream("BT /F1 12 Tf 50 450 Td (Form words) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Name: N("Ada"), PieceInfo: ctx.obj({ Ada: ctx.obj({ Private: PDFString.of("Ada") }) }), LastModified: PDFString.of("Ada"), StructParents: 4, Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
      const fd = ctx.register(ctx.obj({ Type: "FontDescriptor", FontName: N("Helvetica"), Flags: 32, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 800, Descent: -200, CapHeight: 700, StemV: 80, CharSet: PDFString.of("/A/d/a"), Lang: PDFString.of("Ada") }));
      const font = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding", Name: N("Ada"), FontDescriptor: fd, AdaVendor: vendor }));
      const icc = ctx.register(ctx.stream(new Uint8Array(0), { N: 1, Alternate: "DeviceGray", Metadata: meta } as never));
      const sh = ctx.register(ctx.obj({ ShadingType: 2, ColorSpace: "DeviceRGB", Coords: [420, 500, 460, 540], Function: ctx.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1, Ada: vendor }), Extend: [true, true], AdaVendor: vendor }));
      const pat = ctx.register(ctx.flateStream("0 0 1 rg 0 0 5 5 re f", { Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 10, 10], XStep: 10, YStep: 10, Resources: ctx.obj({}), AdaVendor: vendor } as never));
      return { Font: ctx.obj({ AdaFont: font }), XObject: ctx.obj({ AdaPic: pic, AdaForm: form }), ExtGState: ctx.obj({ AdaGS: ctx.obj({ Type: "ExtGState", CA: 1, ca: 1, AdaVendor: vendor }) }), ColorSpace: ctx.obj({ AdaCS: ctx.obj([N("ICCBased"), icc]) }), Pattern: ctx.obj({ AdaPat: pat }), Shading: ctx.obj({ AdaSh: sh }) };
    },
  ]]);
}
test("R12-A1 a flattened copy keeps of each resource only what it's drawn with, renamed R1, R2…: no /Name, /ID, /Metadata, /OPI, /PieceInfo, /StructParent, /CharSet or vendor key, and no original name, survives", async () => {
  const src = await wordy();
  const { bytes, report } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2 draws exactly as it did");
  const out = await reopen(bytes), left = namesAndStrings(out).filter((s) => /ada/i.test(s));
  assert.deepEqual(left, [], "no key, name or string holds a word the source put there");
  assert.ok(!/ada/i.test(await rawText(bytes)), "nor any stream");
  const res = out.getPage(1).node.Resources()!;
  for (const kind of ["Font", "XObject", "ExtGState", "ColorSpace", "Pattern", "Shading"]) assert.ok(res.lookup(N(kind), PDFDict).keys().every((k) => /^\/R\d+$/.test(k.toString())), `${kind} renamed`);
});
test("R12-A2 the check refuses a flattened copy whose resource keeps a key it isn't drawn with, or keeps a name other than R1, R2…", async () => {
  const { bytes } = await redact(await wordy(), [{ page: 0, rects: [UNRELATED] }]);
  const check = async (b: Uint8Array, flat: boolean) => (await verifyRedaction(b, { marks: new Map(), terms: [], reader: pdfjsReader, flat })).file.join(" | ");
  assert.doesNotMatch(await check(bytes, true), /reader doesn't need|named other/, "the copy as written passes");
  const bad = await reopen(bytes), xo = bad.getPage(1).node.Resources()!.lookup(N("XObject"), PDFDict), [first] = xo.keys();
  (xo.lookup(first) as PDFStream).dict.set(N("Name"), N("Secret"));
  xo.set(N("Ada"), xo.get(first)!);
  const msg = await check(await bad.save({ useObjectStreams: false }), true);
  assert.match(msg, /reader doesn't need to draw it: \/Name in (image|form)/); assert.match(msg, /named other than R1, R2…: \/Ada/);
});

// ── B: content written again from its tokens ─────────────
test("R12-B1 every content stream of a flattened copy is written from its tokens: comments, marked content (/ActualText, /Alt, /E, /Lang, /MCID), unknown operators and an odd intent go, in pages, forms, patterns and Type 3 glyphs", async () => {
  const src = await pages([["0 g 10 10 5 5 re f", () => ({})], [
    "% Ada was here\n/Span << /ActualText (Ada) /Alt (Ada) /E (Ada) /Lang (en-Ada) /MCID 0 >> BDC BT /F1 14 Tf 50 700 Td (Kept words) Tj ET EMC /Ada BMC /Ada MP /Ada << /Note (Ada) >> DP EMC BX (Ada) /Ada foo EX /Ada ri /AdaForm Do BT /T3 20 Tf 50 300 Td <0102> Tj ET",
    (doc) => {
      const ctx = doc.context, h = helv(doc);
      const form = ctx.register(ctx.flateStream("% Ada in a form\n/P << /MCID 1 /ActualText (Ada) >> BDC BT /F1 12 Tf 50 600 Td (Form words) Tj ET EMC", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
      const t3 = type3(doc, ["A", "B"]), procs = (ctx.lookup(t3) as PDFDict).lookup(N("CharProcs"), PDFDict);
      for (const [, r] of procs.entries()) { const st = ctx.lookup(r) as PDFStream; ctx.assign(r as PDFRef, ctx.flateStream(`% Ada glyph\n${new TextDecoder().decode(decodePDFRawStream(st as PDFRawStream).decode())}`)); }
      return { Font: ctx.obj({ F1: h, T3: t3 }), XObject: ctx.obj({ AdaForm: form }) };
    },
  ]]);
  const { bytes, report } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2 draws exactly as it did");
  assert.ok(!/ada/i.test(await rawText(bytes)), "no word of it anywhere, streams included");
  const out = await reopen(bytes), streams = contentStreams(out);
  assert.ok(streams.length >= 5, "(pages, a form, two glyph procedures)");
  for (const b of streams) assert.deepEqual(canonContent(parseContent(b), (_k, n) => n), b, "each is exactly what writing it from its tokens gives");
  assert.match((await pdfjsPages(bytes))[1].text, /Kept words/);
});
test("R12-B2 the check refuses content with a comment, marked content, or a word taken out from under a box anywhere but in the text it draws", async () => {
  const { bytes } = await redact(await pages([["0 g 10 10 5 5 re f", () => ({})], ["BT /F1 14 Tf 50 700 Td (Kept words) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]]), [{ page: 0, rects: [UNRELATED] }]);
  const tamper = async (extra: string) => { const d = await reopen(bytes), p = d.getPage(1), c = p.node.lookup(N("Contents"), PDFArray), first = d.context.lookup(c.get(0)) as PDFStream, body = new TextDecoder("latin1").decode(decodePDFRawStream(first as PDFRawStream).decode()); d.context.assign(c.get(0) as PDFRef, d.context.flateStream(body + extra)); return d.save({ useObjectStreams: false }); };
  const check = async (b: Uint8Array, strings: string[] = []) => (await verifyRedaction(b, { marks: new Map(), terms: [], strings, reader: pdfjsReader, flat: true })).file.join(" | ");
  assert.doesNotMatch(await check(bytes, ["Ada"]), /tokens|outside the text/);
  assert.match(await check(await tamper("% Ada\n")), /not written from its tokens alone/);
  assert.match(await check(await tamper("/Ada BMC\nEMC\n")), /not written from its tokens alone/);
  assert.match(await check(await tamper("[<416461> 2] 0 d\n"), ["Ada"]), /in content outside the text it draws/);
  assert.doesNotMatch(await check(await tamper("BT\n/R1 14 Tf\n<416461> Tj\nET\n"), ["Ada"]), /outside the text/, "(drawn text is the page's own, not checked here)");
});

// ── 3: layers worked out as a viewer works them out ──────
test("R12-3 visibility by /VE (Not, And, Or, nested), every /P policy, an OCMD written straight into the resources, /Usage /View /ViewState /OFF and /BaseState: hidden content goes, shown content stays without its condition", async () => {
  const shown = ["NOTOFF", "ORON", "ANYON", "WHENALLCLOSED", "ANYOFF", "BASEON", "DIRECTSHOWN", "XOBJSHOWN"], hidden = ["NOTON", "ANDOFF", "NESTED", "ALLON", "ALLOFF", "VIEWOFF", "BASEOFF", "DIRECTHIDDEN", "XOBJHIDDEN", "ANNOTHIDDEN"];
  const src = await pages([["0 g 10 10 5 5 re f", () => ({})], [[
    ["NOTON", "M1"], ["NOTOFF", "M2"], ["ANDOFF", "M3"], ["ORON", "M4"], ["NESTED", "M5"], ["ALLON", "M6"], ["ANYON", "M7"], ["ALLOFF", "M8"], ["WHENALLCLOSED", "M9"], ["ANYOFF", "M10"], ["VIEWOFF", "VU"], ["BASEOFF", "B1"], ["BASEON", "B2"], ["DIRECTHIDDEN", "D1"], ["DIRECTSHOWN", "D2"],
  ].map(([w, p], k) => `/OC /${p} BDC BT /F1 10 Tf 50 ${760 - 20 * k} Td (${w}) Tj ET EMC`).join("\n") + "\n/XH Do /XS Do",
    (doc) => {
      const ctx = doc.context, h = helv(doc), g = (name: string, extra: Record<string, unknown> = {}) => ctx.register(ctx.obj({ Type: "OCG", Name: PDFString.of(name), ...extra }));
      const ON = g("On"), OFF = g("Off"), ON2 = g("On2"), VIEW = g("View", { Usage: ctx.obj({ View: ctx.obj({ ViewState: "OFF" }) }) }), BASE = g("Base"), BASE2 = g("Base2");
      doc.catalog.set(N("OCProperties"), ctx.obj({ OCGs: [ON, OFF, ON2, VIEW, BASE, BASE2], D: ctx.obj({ BaseState: "ON", ON: [ON, ON2, VIEW], OFF: [OFF, BASE] }) }));
      const md = (o: Record<string, unknown>) => ctx.register(ctx.obj({ Type: "OCMD", ...o }));
      const xo = (word: string, y: number, oc: PDFObject) => ctx.register(ctx.flateStream(`BT /F1 10 Tf 300 ${y} Td (${word}) Tj ET`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], OC: oc, Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
      return {
        Font: ctx.obj({ F1: h }),
        XObject: ctx.obj({ XH: xo("XOBJHIDDEN", 700, md({ VE: [N("Not"), ON] })), XS: xo("XOBJSHOWN", 680, md({ VE: [N("Or"), OFF, ON2] })) }),
        Properties: ctx.obj({
          M1: md({ VE: [N("Not"), ON] }), M2: md({ VE: [N("Not"), OFF] }), M3: md({ VE: [N("And"), ON, OFF] }), M4: md({ VE: [N("Or"), OFF, ON] }), M5: md({ VE: [N("Not"), ctx.obj([N("Or"), OFF, ctx.obj([N("And"), ON, ON2])])] }),
          M6: md({ OCGs: [ON, OFF], P: "AllOn" }), M7: md({ OCGs: [ON, OFF], P: "AnyOn" }), M8: md({ OCGs: [ON, OFF], P: "AllOff" }), M9: md({ OCGs: [OFF], P: "AllOff" }), M10: md({ OCGs: [ON, OFF], P: "AnyOff" }),
          VU: VIEW, B1: BASE, B2: BASE2, D1: ctx.obj({ Type: "OCMD", VE: [N("Not"), ON2] }), D2: ctx.obj({ Type: "OCMD", OCGs: ON2 }),
        }),
      };
    },
  ]], (doc) => {
    const ctx = doc.context, ocgs = doc.catalog.lookup(N("OCProperties"), PDFDict).lookup(N("OCGs"), PDFArray);
    const look = ctx.register(ctx.flateStream("BT /F1 10 Tf 2 2 Td (ANNOTHIDDEN) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 20], Resources: ctx.obj({ Font: ctx.obj({ F1: helv(doc) }) }) } as never));
    doc.getPage(1).node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "FreeText", Rect: [400, 400, 500, 420], OC: ctx.obj({ Type: "OCMD", VE: [N("Not"), ocgs.get(0)] }), AP: { N: look } }))]));
  });
  for (const keepHidden of [false, true]) {
    const { bytes } = await redact(src, [{ page: 0, rects: [UNRELATED] }], { keepHidden });
    const text = (await pdfjsPages(bytes))[1].text, raw = await rawText(bytes);
    for (const w of shown) assert.match(text, new RegExp(w), `${w} is shown (keepHidden ${keepHidden})`);
    for (const w of hidden) assert.ok(!raw.includes(Buffer.from(w).toString("hex")) && !raw.includes(w), `${w} is gone from the file (keepHidden ${keepHidden})`);
    const out = await reopen(bytes);
    assert.equal(out.catalog.get(N("OCProperties")), undefined);
    for (const b of contentStreams(out)) assert.ok(!/\b(BDC|BMC|EMC)\b/.test(new TextDecoder("latin1").decode(b)), "no condition left around what stays");
  }
});

// ── 4: comments with no appearance ───────────────────────
const NOAP: Record<string, Record<string, unknown>> = {
  Square: { Rect: [60, 600, 160, 660], C: [1, 0, 0], IC: [0, 0, 1], BS: { W: 4 } },
  Circle: { Rect: [200, 600, 300, 660], C: [1, 0, 0], IC: [0, 0, 1], BS: { W: 4 } },
  Line: { Rect: [340, 590, 460, 670], L: [350, 600, 450, 660], BS: { W: 4 } },
  Polygon: { Rect: [50, 440, 170, 520], Vertices: [60, 450, 160, 450, 110, 510], C: [1, 0, 0], IC: [0, 0, 1], BS: { W: 4 } },
  PolyLine: { Rect: [190, 440, 310, 520], Vertices: [200, 450, 300, 450, 250, 510], C: [0, 0.5, 0], BS: { W: 3 } },
  Ink: { Rect: [330, 440, 450, 520], InkList: [[340, 450, 390, 510, 440, 450], [340, 480, 440, 480]], C: [1, 0, 0], BS: { W: 4 } },
  Highlight: { Rect: [50, 300, 150, 320], QuadPoints: [50, 320, 150, 320, 50, 300, 150, 300], C: [1, 1, 0] },
  Underline: { Rect: [200, 300, 300, 320], QuadPoints: [200, 320, 300, 320, 200, 300, 300, 300], C: [1, 0, 0] },
  StrikeOut: { Rect: [350, 300, 450, 320], QuadPoints: [350, 320, 450, 320, 350, 300, 450, 300], C: [1, 0, 0] },
  Squiggly: { Rect: [50, 200, 150, 240], QuadPoints: [50, 240, 150, 240, 50, 200, 150, 200], C: [1, 0, 0] },
};
test("R12-4a a comment with no appearance is drawn from its own entries, as pdf.js draws it: Square, Circle, Line, Polygon, PolyLine, Ink, Highlight, Underline, StrikeOut, Squiggly, pixel for pixel", async () => {
  const src = await pages([["0 g 10 10 5 5 re f", () => ({})], ["BT /F1 14 Tf 50 305 Td (Words under the marks) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    doc.getPage(1).node.set(N("Annots"), doc.context.obj(Object.entries(NOAP).map(([k, v]) => doc.context.register(doc.context.obj({ Type: "Annot", Subtype: k, F: 4, ...v } as never)))));
  });
  const { bytes, report } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(report.flattened?.generated, 10, "each drawn from its entries");
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2 draws exactly as pdf.js draws the original with its comments");
});
test("R12-4b a free-text comment and a note with no appearance are drawn (its words from /DA and /Contents, a note's icon); one this can't draw that a reader draws makes its page a picture", async () => {
  const src = await pages([["0 g 10 10 5 5 re f", () => ({})], ["BT /F1 14 Tf 50 700 Td (Page two) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })], ["BT /F1 14 Tf 50 700 Td (Page three) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context;
    doc.getPage(1).node.set(N("Annots"), ctx.obj([
      ctx.register(ctx.obj({ Type: "Annot", Subtype: "FreeText", F: 4, Rect: [50, 500, 300, 540], Contents: PDFString.of("Typed note text"), DA: PDFString.of("/Helv 12 Tf 0 0 1 rg") })),
      ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", F: 4, Rect: [400, 500, 420, 520], Contents: PDFString.of("a sticky note") })),
    ]));
    doc.getPage(2).node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Square", F: 4, Rect: [100, 400, 200, 402], C: [1, 0, 0], BS: { W: 4 } }))])); // (a border wider than the box: nothing this draws, though a reader draws a bar)
  });
  const { bytes, report } = await redact(src, [{ page: 0, rects: [UNRELATED] }], { dpi: 144 });
  const p = await pdfjsPages(bytes);
  assert.match(p[1].text, /Typed note text/);
  const img = await (await pdfjsReader.open(bytes)).render(1, { scale: 1, annotations: false, allLayers: false });
  let painted = 0; for (let y = 792 - 520; y < 792 - 500; y++) for (let x = 400; x < 420; x++) { const k = (y * img.w + x) * 4; if (img.rgba[k + 2] < 200) painted++; }
  assert.ok(painted > 100, "the note's icon is drawn");
  assert.deepEqual(report.pictures.map((x) => x.page), [2]);
  assert.match(report.pictures[0].why.join(" "), /a comment this can't draw itself \(Square/);
  assert.ok(await diffPages(src, bytes, 2) < 200, "and the picture shows what a reader draws (within its pixels' blur)");
  assert.equal((await reopen(bytes)).getPage(2).node.get(N("Annots")), undefined);
});

// ── 5: flags ─────────────────────────────────────────────
test("R12-5 Hidden, NoView, and an unknown type with Invisible set aren't drawn (its appearance leaves the file); a known type with Invisible set is", async () => {
  const src = await pages([["0 g 10 10 5 5 re f", () => ({})], ["BT /F1 14 Tf 50 700 Td (Page two) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc), look = (word: string) => ctx.register(ctx.flateStream(`BT /F1 12 Tf 2 4 Td (${word}) Tj ET`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 20], Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
    doc.getPage(1).node.set(N("Annots"), ctx.obj([
      ["Square", 2, "HIDDENWORD", 600], ["Square", 32, "NOVIEWWORD", 560], ["VendorNote", 1, "CONFIDENTIAL", 520], ["Square", 1, "KNOWNINVISIBLE", 480], ["VendorNote", 4, "VENDORSHOWN", 440],
    ].map(([sub, f, word, y]) => ctx.register(ctx.obj({ Type: "Annot", Subtype: sub, F: f, Rect: [50, y, 250, (y as number) + 20], AP: { N: look(word as string) } } as never)))));
  });
  const { bytes } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
  const text = (await pdfjsPages(bytes))[1].text, raw = await rawText(bytes);
  for (const w of ["HIDDENWORD", "NOVIEWWORD", "CONFIDENTIAL"]) assert.ok(!raw.includes(w) && !raw.includes(Buffer.from(w).toString("hex")), `${w} isn't in the file`);
  assert.match(text, /KNOWNINVISIBLE/); assert.match(text, /VENDORSHOWN/);
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2 draws as pdf.js draws the original");
});

// ── 6: NoRotate ──────────────────────────────────────────
test("R12-6 NoRotate on a turned page: the appearance stays upright on screen, its upper-left corner where the rectangle's is", async () => {
  for (const turn of [90, 180, 270]) {
    const src = await pages([["0 g 10 10 5 5 re f", () => ({})], ["0 1 0 rg 298 428 4 4 re f", () => ({})]], (doc) => { // (a green dot on the rectangle's upper-left corner)
      const ctx = doc.context, p = doc.getPage(1);
      p.node.set(N("Rotate"), ctx.obj(turn));
      const look = ctx.register(ctx.flateStream("1 0 0 rg 0 0 60 6 re f 0 0 1 rg 0 0 6 30 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 60, 30] } as never)); // an L: a red foot, a blue upright
      p.node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "Stamp", Rect: [300, 400, 360, 430], F: 16, AP: { N: look } }))]));
    });
    const { bytes } = await redact(src, [{ page: 0, rects: [UNRELATED] }]);
    const d = await pdfjsReader.open(bytes), img = await d.render(1, { scale: 1, annotations: true, allLayers: false, turned: true }); await d.close();
    const box = (pred: (r: number, g: number, b: number) => boolean) => { let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1; for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) { const k = (y * img.w + x) * 4; if (pred(img.rgba[k], img.rgba[k + 1], img.rgba[k + 2])) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } } return { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }; };
    const red = box((r, g, b) => r > 200 && g < 80 && b < 80), blue = box((r, g, b) => b > 200 && r < 80 && g < 80), green = box((r, g, b) => g > 200 && r < 80 && b < 80);
    assert.ok(red.w > 50 && red.h < 10 && blue.h > 25 && blue.w < 10, `upright at ${turn}: a wide red foot, a tall blue upright`);
    assert.ok(red.y0 > blue.y0 + 20 && Math.abs(red.x0 - blue.x0) < 8, `the foot at the bottom of the upright (${turn})`);
    assert.ok(Math.abs(blue.x0 - (green.x0 + 2)) <= 1.5 && Math.abs(blue.y0 - (green.y0 + 2)) <= 1.5, `its top-left on the rectangle's upper-left corner (${turn})`);
  }
});
