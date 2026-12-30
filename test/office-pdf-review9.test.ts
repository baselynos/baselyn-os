// Office → PDF: the ninth review of redaction. Every annotation a box takes out gives its words (text keys, what its
// appearances draw through forms at any depth, a widget's field values); a /DA is read as a content stream wherever
// it's read; and a term is sorted into what it is (an address with a path, an email address, a host, words) only after
// it's decoded and folded.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "@cantoo/pdf-lib";
import { findText, redact } from "../src/office/pdf/redact.ts";
import { withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { daFont, daWith } from "../src/office/pdf/content.ts";
import { holds, matcher } from "../src/office/pdf/terms.ts";
import { reopen, redactKeeping } from "./office-pdf-helpers.ts";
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
const addAnnots = (doc: PDFDocument, annots: Record<string, unknown>[]) => { const p = doc.getPage(0).node, had = p.Annots()?.asArray() ?? []; p.set(N("Annots"), doc.context.obj([...had, ...annots.map((a) => doc.context.register(doc.context.obj(a as never)))])); };
const links = (uris: string[]) => uris.map((u, k) => ({ Type: "Annot", Subtype: "Link", Rect: [50, 100 + 30 * k, 200, 120 + 30 * k], A: { S: "URI", URI: PDFString.of(u) } }));
const linksLeft = (doc: PDFDocument) => (doc.getPage(0).node.Annots()?.asArray() ?? []).map((r) => doc.context.lookup(r, PDFDict)).filter((a) => a.get(N("Subtype")) === N("Link")).map((a) => (a.lookup(N("A"), PDFDict).lookup(N("URI")) as PDFString).decodeText());
const outline = (doc: PDFDocument, titles: string[]) => {
  const ctx = doc.context, p = doc.getPage(0), items = titles.map((t) => ctx.register(ctx.obj({ Title: PDFHexString.fromText(t), Dest: [p.ref, N("Fit")] })));
  const root = ctx.register(ctx.obj({ Type: "Outlines", First: items[0], Last: items[items.length - 1], Count: items.length }));
  items.forEach((r, k) => { const d = ctx.lookup(r) as PDFDict; d.set(N("Parent"), root); if (k) d.set(N("Prev"), items[k - 1]); if (k < items.length - 1) d.set(N("Next"), items[k + 1]); });
  doc.catalog.set(N("Outlines"), root);
};
const titles = (doc: PDFDocument) => { const out: string[] = []; let it = doc.catalog.lookupMaybe(N("Outlines"), PDFDict)?.lookupMaybe(N("First"), PDFDict); while (it) { out.push(it.lookup(N("Title"), PDFHexString).decodeText()); it = it.lookupMaybe(N("Next"), PDFDict); } return out; };
async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = []): Promise<number> {
  const da = await pdfjsReader.open(a), db = await pdfjsReader.open(await withoutBoxes(b));
  try {
    const ia = await da.render(page, { scale: 2, annotations: true, allLayers: false }), ib = await db.render(page, { scale: 2, annotations: true, allLayers: false });
    const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
    let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24) n++;
    return n;
  } finally { await da.close(); await db.close(); }
}

// ── 1, 2: every annotation a box takes out gives its words ──
test("R9-1 a push button whose appearance draws \"Ada\" through a form (no value of its own): its words go with it", async () => {
  const src = await pages([["BT /F1 12 Tf 50 650 Td (Page text) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc);
    const x = ctx.register(ctx.flateStream("BT /F1 12 Tf 4 6 Td (Ada) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 20], Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
    const y = ctx.register(ctx.flateStream("q /X Do Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 20], Resources: ctx.obj({ XObject: ctx.obj({ X: x }) }) } as never));
    const ap = ctx.register(ctx.flateStream("q /Y Do Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 20], Resources: ctx.obj({ XObject: ctx.obj({ Y: y }) }) } as never)); // (the words two forms down)
    const w = { Type: "Annot", Subtype: "Widget", FT: "Btn", Ff: 65536, T: PDFString.of("Go"), Rect: [300, 500, 400, 520], F: 4, AP: { N: ap } };
    addAnnots(doc, [w, ...links(["https://example.com/people/Ada", "https://example.com/other"])]);
    const ref = (doc.getPage(0).node.Annots()!.get(0));
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [ref] }));
    doc.setTitle("Ada");
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[295, 495, 110, 30]] }], { keepTitle: true });
  const out = await reopen(bytes);
  assert.equal(out.getTitle(), "[redacted]");
  assert.deepEqual(linksLeft(out), ["https://example.com/other"]);
});
test("R9-2 a free-text comment under a box gives its words: /Contents, /RC (tags taken out), /Subj, and what it draws", async () => {
  const src = await pages([["BT /F1 12 Tf 50 650 Td (Page text) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc);
    const ap = ctx.register(ctx.flateStream("BT /F1 12 Tf 4 6 Td (Lane) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 150, 30], Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
    addAnnots(doc, [{ Type: "Annot", Subtype: "FreeText", Rect: [300, 500, 450, 530], Contents: PDFString.of("Call Ada"), RC: PDFString.of("<body xmlns=\"http://www.w3.org/1999/xhtml\"><p>Call <b>Quill</b> &amp; co</p></body>"), Subj: PDFString.of("Zebra"), DA: PDFString.of("/Helv 12 Tf 0 g"), F: 4, AP: { N: ap } }, ...links(["https://example.com/Ada", "https://example.com/other"])]);
    outline(doc, ["Ada notes", "Quill", "Lane map", "Zebra", "Other"]);
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[295, 495, 160, 40]] }]);
  const out = await reopen(bytes);
  assert.deepEqual(titles(out), ["[redacted]", "[redacted]", "[redacted]", "[redacted]", "Other"]);
  assert.deepEqual(linksLeft(out), ["https://example.com/other"]);
});

// ── 3: /DA read as a content stream ──────────────────────
test("R9-3 /DA with a signed size or a comment (\"/Custom +24 Tf\", \"24 % note\\nTf\") keeps its font in /DR, and the field draws as before", async () => {
  assert.deepEqual(daFont("/Custom +24 Tf 0 g"), { name: "Custom", size: 24 }); assert.deepEqual(daFont("/Custom2 24 % note\nTf 0 g"), { name: "Custom2", size: 24 });
  assert.equal(daWith("/Custom 24 % note\nTf 0 g", { name: "Helv" }), "/Helv 24 Tf 0 g");
  const src = await pages([["BT /F1 12 Tf 50 700 Td (Mark me) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, p = doc.getPage(0);
    const courier = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Courier", Encoding: "WinAnsiEncoding" })), times = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Times-Roman", Encoding: "WinAnsiEncoding" }));
    const w1 = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of("One"), V: PDFString.of("Kept words"), DA: PDFString.of("/Custom +24 Tf 0 g"), Rect: [300, 400, 550, 440], F: 4, P: p.ref }));
    const w2 = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of("Two"), V: PDFString.of("More words"), DA: PDFString.of("/Custom2 24 % note\nTf 0 g"), Rect: [300, 300, 550, 340], F: 4, P: p.ref }));
    p.node.set(N("Annots"), ctx.obj([w1, w2]));
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [w1, w2], NeedAppearances: true, DA: PDFString.of("/Helv 0 Tf 0 g"), DR: ctx.obj({ Font: ctx.obj({ Custom: courier, Custom2: times }) }) }));
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[45, 695, 80, 20]] }]);
  const dr = (await reopen(bytes)).catalog.lookup(N("AcroForm"), PDFDict).lookup(N("DR"), PDFDict).lookup(N("Font"), PDFDict);
  assert.ok(dr.has(N("Custom")) && dr.has(N("Custom2")), "both fonts the DAs name stay");
  assert.equal(await diffPages(src, bytes, 0, [[45, 695, 80, 20]]), 0, "both fields draw exactly as before");
});

// ── 4: a term is what it is once decoded and folded ─────
test("R9-4 \"example.com/Ada\" and \"example.com?person=Ada\" aren't host names; \"alice%40gmail.com\" is an email address", async () => {
  const m = matcher(["example.com/Ada", "example.com?person=Ada"]);
  assert.equal(holds(m, "https://example.com/other", true), false);
  assert.equal(holds(m, "https://www.example.com/Ada", true), true);
  assert.equal(holds(matcher(["alice%40gmail.com"]), "https://gmail.com/help", true), false);
  assert.equal(holds(matcher(["alice%40gmail.com"]), "mailto:alice@gmail.com", true), true);
  assert.equal(holds(matcher(["example.com:8080"]), "https://example.com/other", true), false, "(a port is more than a host)");
  const src = await pages([["BT /F1 12 Tf 50 700 Td (example.com/Ada) Tj ET BT /F1 12 Tf 50 650 Td (example.com?person=Ada) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) =>
    addAnnots(doc, links(["https://example.com/other", "https://example.com/Ada", "https://www.example.com/?person=Ada", "https://gmail.com/help", "mailto:alice@gmail.com"])));
  const marks = [...(await findText(src, ["example.com/Ada"], undefined, true)), ...(await findText(src, ["example.com?person=Ada"], undefined, true))].map((h) => ({ page: h.page, rects: h.rects }));
  assert.equal(marks.length, 2);
  const { bytes } = await redactKeeping(src, marks, { terms: ["alice%40gmail.com"] });
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://example.com/other", "https://gmail.com/help"]);
});
