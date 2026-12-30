// Office → PDF: the eighth review of redaction. Text the cut can't read inside a form, a fold that settles (ẞ),
// addresses read as a reader opens them, the words of a form field boxed whole, the fonts an indirect /DA names, and
// email addresses that are never host names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "@cantoo/pdf-lib";
import { findText, redact } from "../src/office/pdf/redact.ts";
import { withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { fold, holds, matcher } from "../src/office/pdf/terms.ts";
import { type0 } from "./office-pdf-fonts.ts";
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
const linkTo = (doc: PDFDocument, uris: string[]) => { const p = doc.getPage(0).node, had = p.Annots()?.asArray() ?? []; p.set(N("Annots"), doc.context.obj([...had, ...uris.map((u, k) => doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100 + 30 * k, 200, 120 + 30 * k], A: doc.context.obj({ S: "URI", URI: PDFString.of(u) }) })))])); }; // (after any widgets already there)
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

// ── 1: text the cut can't read, inside a form ────────────
test("R8-1 the inherited-ToUnicode \"Ada\" drawn inside a form: the second reader's words are used, so the link to /Ada goes", async () => {
  const chars = Array.from({ length: 70 }, () => "x"); chars[33] = "A"; chars[68] = "d"; chars[65] = "a";
  const src = await pages([["q /X1 Do Q", (doc) => {
    const ctx = doc.context, f = type0(doc, chars, "JAPAN1");
    (ctx.lookup(f) as PDFDict).set(N("ToUnicode"), ctx.register(ctx.flateStream("/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def\n/Adobe-Japan1-UCS2 usecmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n1 beginbfchar <0001> <0020> endbfchar\nendcmap CMapName currentdict /CMap defineresource pop end end")));
    const inner = ctx.register(ctx.flateStream("BT /F0 20 Tf 50 700 Td <002200450042> Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Resources: ctx.obj({ Font: ctx.obj({ F0: f }) }) } as never));
    const outer = ctx.register(ctx.flateStream("q /X2 Do Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Resources: ctx.obj({ XObject: ctx.obj({ X2: inner }) }) } as never)); // (two forms deep)
    return { XObject: ctx.obj({ X1: outer }) };
  }]], (doc) => linkTo(doc, ["https://example.com/people/Ada", "https://example.com/other"]));
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 80, 30]] }], { dpi: 72 });
  assert.ok(report.implicit >= 1, "the words come from the second reader");
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://example.com/other"]);
  assert.ok(report.pictures[0]?.why.some((w) => /can't read/.test(w)));
});

// ── 2: a fold that settles ───────────────────────────────
test("R8-2 fold is idempotent over tricky characters, and capital sharp S folds with ss on both sides", async () => {
  const tricky = ["ẞ", "ß", "İ", "ı", "ﬁ", "ǅ", "Ａ", "ｄ", "é", "Å", "Σ", "ς", "ŉ", "ﬀ", "Ⅻ", " ", "　", "ᾈ", "ǰ"];
  const samples = [...tricky, ...tricky.flatMap((a) => tricky.map((b) => `${a}${b}`)), tricky.join(" "), `STRA${"ẞ"}E`, "Straße"];
  for (const x of samples) assert.equal(fold(fold(x)), fold(x), `fold settles for ${JSON.stringify(x)}`);
  assert.equal(fold("STRAẞE"), "strasse"); assert.equal(fold("straße"), "strasse");
  assert.ok(matcher(["Strasse"]).test("STRAẞE notes") && matcher(["STRAẞE"]).test("strasse"));
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Strasse) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => outline(doc, ["STRAẞE notes", "Other"]));
  const { bytes } = await redactKeeping(src, (await findText(src, ["Strasse"])).map((h) => ({ page: h.page, rects: h.rects })));
  assert.deepEqual(titles(await reopen(bytes)), ["[redacted]", "Other"]);
});

// ── 3: an address as a reader opens it ───────────────────
test("R8-3 a link to /A<TAB>da or /A<LF>da opens as /Ada: it's read by the WHATWG URL parser and goes", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Ada) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => linkTo(doc, ["https://example.com/people/A\tda", "https://example.com/A\nda", "https://example.com/A\rda?x=1", "https://example.com/Adam"]));
  const { bytes } = await redactKeeping(src, (await findText(src, ["Ada"])).map((h) => ({ page: h.page, rects: h.rects })));
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://example.com/Adam"]);
  assert.equal(holds(matcher(["Ada"]), "https://example.com/./A\tda/../Ada", true), true);
});

// ── 4: a form field under a box ──────────────────────────
test("R8-4 a field boxed whole takes its words along: its value, what its widget shows, and the label its choice shows", async () => {
  const src = await pages([["BT /F1 12 Tf 50 650 Td (Form below) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const form = doc.getForm(), p = doc.getPage(0);
    const t = form.createTextField("Patient"); t.setText("Ada"); t.addToPage(p, { x: 300, y: 500, width: 150, height: 20 });
    const d = form.createDropdown("Who"); d.addOptions(["placeholder"]); d.addToPage(p, { x: 300, y: 450, width: 150, height: 20 });
    d.acroField.dict.set(N("Opt"), doc.context.obj([doc.context.obj([PDFString.of("q1"), PDFString.of("Quill Lane")]), doc.context.obj([PDFString.of("x"), PDFString.of("Other")])]));
    d.acroField.dict.set(N("V"), PDFString.of("q1"));
    linkTo(doc, ["https://example.com/people/Ada", "https://example.com/lane/Quill", "https://example.com/other"]);
    outline(doc, ["Patient Ada", "Quill Lane notes", "Other"]); doc.setTitle("Patient Ada");
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[295, 445, 160, 80]] }], { keepTitle: true }); // (both fields, nothing on the page's own text)
  const out = await reopen(bytes);
  assert.deepEqual(out.getForm().getFields().map((f) => f.getName()), [], "the fields went whole");
  assert.equal(out.getTitle(), "[redacted]");
  assert.deepEqual(titles(out), ["[redacted]", "[redacted]", "Other"]);
  assert.deepEqual(linksLeft(out), ["https://example.com/other"]);
});

// ── 5: the fonts an indirect /DA names ───────────────────
test("R8-5 an untouched field whose indirect /DA names /Custom (Courier in /DR) keeps that font, and draws as before", async () => {
  const src = await pages([["BT /F1 12 Tf 50 700 Td (Mark me) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, p = doc.getPage(0), da = ctx.register(PDFString.of("/Custom 24 Tf 0 g")), courier = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Courier", Encoding: "WinAnsiEncoding" }));
    const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of("Note"), V: PDFString.of("Kept words"), DA: da, Rect: [300, 400, 550, 440], F: 4, P: p.ref }));
    p.node.set(N("Annots"), ctx.obj([w]));
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [w], NeedAppearances: true, DA: PDFString.of("/Helv 0 Tf 0 g"), DR: ctx.obj({ Font: ctx.obj({ Custom: courier }) }) })); // (only the field's own, indirect, DA names /Custom)
  });
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [[45, 695, 80, 20]] }]);
  const out = await reopen(bytes), dr = out.catalog.lookup(N("AcroForm"), PDFDict).lookup(N("DR"), PDFDict).lookup(N("Font"), PDFDict);
  assert.ok(dr.has(N("Custom")), "the form's resources keep the font the /DA names");
  assert.equal((dr.lookup(N("Custom"), PDFDict).get(N("BaseFont")) as PDFName).decodeText(), "Courier");
  assert.equal(await diffPages(src, bytes, 0, [[45, 695, 80, 20]]), 0, "the field draws exactly as before");
});

// ── 6: an email address is never a host ──────────────────
test("R8-6 boxing alice@gmail.com takes links that hold that address, never every gmail.com link", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (alice@gmail.com) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => linkTo(doc, ["https://gmail.com/help", "mailto:alice@gmail.com", "mailto:ALICE@GMAIL.COM?subject=hi", "https://alice@gmail.com/", "https://example.com/?to=alice%40gmail.com", "https://mail.example/alice"]));
  const { bytes } = await redactKeeping(src, (await findText(src, ["alice@gmail.com"])).map((h) => ({ page: h.page, rects: h.rects })));
  assert.deepEqual(linksLeft(await reopen(bytes)), ["https://gmail.com/help"], "the gmail.com link with no address in it stays");
  assert.equal(holds(matcher(["alice@gmail.com"]), "https://gmail.com/help", true), false);
  assert.equal(holds(matcher(["gmail.com"]), "https://gmail.com/help", true), true, "(a term that is the host itself still takes it)");
});
