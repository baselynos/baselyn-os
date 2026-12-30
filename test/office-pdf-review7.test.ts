// Office → PDF: the seventh review of redaction. One canonical fold for terms and what they're looked for in (NFKC,
// upper- then lower-cased, white space as one space), host names read by the WHATWG URL parser, text the cut's reader
// can't map read by the second reader instead, check box states renamed consistently, operator strings left alone
// however they're stored, and replaced field names unique against every name in the form.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { findText, redact } from "../src/office/pdf/redact.ts";
import { withoutBoxes } from "../src/office/pdf/verify.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { fold, holds, matcher } from "../src/office/pdf/terms.ts";
import { type0 } from "./office-pdf-fonts.ts";
import { pdfjsPages, reopen, redactKeeping } from "./office-pdf-helpers.ts";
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
const linkTo = (doc: PDFDocument, uris: string[]) => doc.getPage(0).node.set(N("Annots"), doc.context.obj(uris.map((u, k) => doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [50, 100 + 30 * k, 200, 120 + 30 * k], A: doc.context.obj({ S: "URI", URI: PDFString.of(u) }) })))));
const links = (doc: PDFDocument) => (doc.getPage(0).node.Annots()?.asArray() ?? []).filter((r) => doc.context.lookup(r, PDFDict).get(N("Subtype")) === N("Link")).length;
const boxOver = async (src: Uint8Array, words: string) => (await findText(src, [words], undefined, true)).map((h) => ({ page: h.page, rects: h.rects }));
async function diffPages(a: Uint8Array, b: Uint8Array, page: number, skip: Rect[] = []): Promise<number> {
  const da = await pdfjsReader.open(a), db = await pdfjsReader.open(await withoutBoxes(b));
  try {
    const ia = await da.render(page, { scale: 2, annotations: true, allLayers: false }), ib = await db.render(page, { scale: 2, annotations: true, allLayers: false });
    const s = ia.scale, top = ia.view[3], out = (k: number) => { const x = (k / 4) % ia.w / s + ia.view[0], y = top - Math.floor(k / 4 / ia.w) / s; return !skip.some((r) => x >= r[0] - 2 && x <= r[0] + r[2] + 2 && y >= r[1] - 2 && y <= r[1] + r[3] + 2); };
    let n = 0; for (let k = 0; k < ia.rgba.length; k += 4) if (out(k) && Math.max(Math.abs(ia.rgba[k] - ib.rgba[k]), Math.abs(ia.rgba[k + 1] - ib.rgba[k + 1]), Math.abs(ia.rgba[k + 2] - ib.rgba[k + 2])) > 24) n++;
    return n;
  } finally { await da.close(); await db.close(); }
}

test("the canonical fold: NFKC, upper then lower case, white space as one space; terms and text folded alike", () => {
  assert.equal(fold("Straße"), "strasse"); assert.equal(fold("STRASSE"), "strasse"); assert.equal(fold("ﬁle   name"), "file name"); assert.equal(fold("ＡＤＡ"), "ada");
  const m = matcher(["Straße"]);
  assert.ok(m.test("Notes about STRASSE") && m.test("strasse") && !m.test("Strassen"));
  assert.deepEqual(m.spans("x STRASSE y"), [[2, 9]], "a match maps back to the text as it was");
  assert.deepEqual(matcher(["Ada"]).spans("Résumé ＡＤＡ!"), [[9, 12]]);
});

// ── 1: text the cut's reader can't map ───────────────────
test("R7-1 a ToUnicode built on /Adobe-Japan1-UCS2: the words this reader can't map are read by pdf.js, so a link to /Ada goes; the page becomes a picture", async () => {
  const chars = Array.from({ length: 70 }, () => "x"); chars[33] = "A"; chars[68] = "d"; chars[65] = "a"; // (glyph = CID: 34 A, 69 d, 66 a, as Adobe-Japan1 numbers them)
  const src = await pages([["BT /F0 20 Tf 50 700 Td <002200450042> Tj ET", (doc) => {
    const f = type0(doc, chars, "JAPAN1"), ctx = doc.context;
    (ctx.lookup(f) as PDFDict).set(N("ToUnicode"), ctx.register(ctx.flateStream("/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /T def /CMapType 2 def\n/Adobe-Japan1-UCS2 usecmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n1 beginbfchar <0001> <0020> endbfchar\nendcmap CMapName currentdict /CMap defineresource pop end end")));
    return { Font: ctx.obj({ F0: f }) };
  }]], (doc) => linkTo(doc, ["https://example.com/people/Ada", "https://example.com/other"]));
  assert.equal((await pdfjsPages(src))[0].text.trim(), "Ada", "(pdf.js reads the inherited mapping as Ada)");
  const { bytes, report } = await redactKeeping(src, [{ page: 0, rects: [[45, 690, 80, 30]] }], { dpi: 72 });
  assert.ok(report.implicit >= 1, "the words come from the second reader");
  assert.equal(links(await reopen(bytes)), 1, "the link to /Ada went; the other stays");
  assert.ok(report.pictures[0]?.why.some((w) => /can't read/.test(w)), "and the page says why it's a picture");
});

// ── 2, 3: one fold, both sides ───────────────────────────
test("R7-2 a host written with an ideographic full stop or a fullwidth letter is the same host (the WHATWG URL parser)", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (alice.example) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => linkTo(doc, ["https://alice%E3%80%82example/", "https://%EF%BD%81lice.example/x", "https://bob.example/"]));
  const { bytes } = await redactKeeping(src, await boxOver(src, "alice.example"));
  assert.equal(links(await reopen(bytes)), 1, "only bob.example stays");
  assert.equal(holds(matcher(["alice.example"]), "https://alice。example/", true), true);
});
test("R7-3 boxing \"Straße\" takes \"STRASSE\" too: the title and a bookmark", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Stra\\337e) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, p = doc.getPage(0), item = ctx.register(ctx.obj({ Title: PDFHexString.fromText("STRASSE map"), Dest: [p.ref, N("Fit")] })), root = ctx.register(ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }));
    (ctx.lookup(item) as PDFDict).set(N("Parent"), root); doc.catalog.set(N("Outlines"), root); doc.setTitle("Notes about STRASSE");
  });
  const hits = await boxOver(src, "Straße");
  assert.equal(hits.length, 1);
  const { bytes } = await redactKeeping(src, hits, { keepTitle: true });
  const out = await reopen(bytes);
  assert.equal(out.getTitle(), "[redacted]");
  assert.equal(out.catalog.lookup(N("Outlines"), PDFDict).lookup(N("First"), PDFDict).lookup(N("Title"), PDFHexString).decodeText(), "[redacted]");
});

// ── 4: check box states ──────────────────────────────────
test("R7-4 check boxes whose states are named /Ada: renamed /On1 in /V, /DV, /AS and the appearance keys; each reads checked or unchecked as before", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Ada) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })], ["", () => ({})]], (doc) => {
    const ctx = doc.context, form: PDFRef[] = [], annots: PDFRef[] = [];
    const box = (on: boolean, x: number, name: string) => {
      const mk = (body: string) => ctx.register(ctx.flateStream(body, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 20, 20] } as never));
      const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Btn", T: PDFString.of(name), V: N(on ? "Ada" : "Off"), DV: N("Ada"), AS: N(on ? "Ada" : "Off"), Rect: [x, 500, x + 20, 520], F: 4, P: doc.getPage(1).ref,
        AP: ctx.obj({ N: ctx.obj({ Ada: mk("0 g 4 4 12 12 re f"), Off: mk("0.5 G 1 1 18 18 re S") }), D: ctx.obj({ Ada: mk("0.3 g 4 4 12 12 re f"), Off: mk("0.8 g 1 1 18 18 re f") }) }) }));
      form.push(w); annots.push(w);
    };
    box(true, 100, "Agree"); box(false, 200, "Other");
    doc.getPage(1).node.set(N("Annots"), ctx.obj(annots)); doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: form }));
  });
  const { bytes } = await redactKeeping(src, await boxOver(src, "Ada"));
  const out = await reopen(bytes), ws = out.getPage(1).node.Annots()!.asArray().map((r) => out.context.lookup(r, PDFDict));
  for (const w of ws) {
    assert.equal(String(w.get(N("DV"))), "/On1");
    assert.deepEqual(w.lookup(N("AP"), PDFDict).lookup(N("N"), PDFDict).keys().map(String).sort(), ["/Off", "/On1"]);
    assert.deepEqual(w.lookup(N("AP"), PDFDict).lookup(N("D"), PDFDict).keys().map(String).sort(), ["/Off", "/On1"]);
  }
  assert.deepEqual(ws.map((w) => [String(w.get(N("V"))), String(w.get(N("AS")))]), [["/On1", "/On1"], ["/Off", "/Off"]], "checked stays checked, unchecked unchecked");
  assert.equal(await diffPages(src, bytes, 1), 0, "both boxes look exactly as before");
  assert.deepEqual(out.getForm().getCheckBox("Agree").isChecked(), true); assert.deepEqual(out.getForm().getCheckBox("Other").isChecked(), false);
});

// ── 5: an operator string stored indirectly ──────────────
test("R7-5 an indirect /DA (\"/Helv 24 Tf 0 g\") at field and widget level is left as it is, and the field draws as before", async () => {
  let da: PDFRef | null = null;
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Room 24) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const ctx = doc.context, h = helv(doc), p = doc.getPage(0);
    da = ctx.register(PDFString.of("/Helv 24 Tf 0 g"));
    const ap = ctx.register(ctx.flateStream("/Tx BMC BT /Helv 24 Tf 0 g 2 6 Td (Kept) Tj ET EMC", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 30], Resources: ctx.obj({ Font: ctx.obj({ Helv: h }) }) } as never));
    const parent = ctx.register(ctx.obj({ FT: "Tx", T: PDFString.of("Room"), V: PDFString.of("Kept"), DA: da }));
    const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", Rect: [300, 400, 500, 430], Parent: parent, P: p.ref, DA: da, AP: ctx.obj({ N: ap }), F: 4 }));
    (ctx.lookup(parent) as PDFDict).set(N("Kids"), ctx.obj([w])); p.node.set(N("Annots"), ctx.obj([w]));
    doc.catalog.set(N("AcroForm"), ctx.obj({ Fields: [parent], DA: da, DR: ctx.obj({ Font: ctx.obj({ Helv: h }) }) }));
  });
  const marks = await boxOver(src, "24");
  const { bytes } = await redactKeeping(src, marks);
  const out = await reopen(bytes), form = out.catalog.lookup(N("AcroForm"), PDFDict), f = form.lookup(N("Fields"), PDFArray).lookup(0, PDFDict), w = out.getPage(0).node.Annots()!.lookup(0, PDFDict);
  for (const d of [form, f, w]) assert.equal((d.lookup(N("DA")) as PDFString | PDFHexString).decodeText(), "/Helv 24 Tf 0 g");
  assert.ok(w.lookup(N("AP"), PDFDict).has(N("N")), "its appearance stays");
  assert.equal(await diffPages(src, bytes, 0, marks[0].rects), 0, "the field draws exactly as before");
});

// ── 6: replaced field names ──────────────────────────────
test("R7-6 field names replaced for holding the words are unique against every name in the form, indirect /T strings too", async () => {
  const src = await pages([["BT /F1 14 Tf 50 700 Td (Ada) Tj ET", (doc) => ({ Font: doc.context.obj({ F1: helv(doc) }) })]], (doc) => {
    const form = doc.getForm(), p = doc.getPage(0), ctx = doc.context;
    const add = (name: string, value: string, y: number) => { const t = form.createTextField(name); t.setText(value); t.addToPage(p, { x: 300, y, width: 150, height: 20 }); return t; };
    add("[redacted]", "already here", 500); add("[redacted 1]", "also here", 470); add("Ada one", "x", 440);
    for (const [k, nm] of [["Two", "Ada two"], ["Three", "Ada three"]] as const) { const t = add(k, "y", k === "Two" ? 410 : 380); t.acroField.dict.set(N("T"), ctx.register(PDFString.of(nm))); }
  });
  const { bytes } = await redactKeeping(src, await boxOver(src, "Ada"));
  const out = await reopen(bytes), names = out.getForm().getFields().map((f) => f.getName());
  assert.equal(new Set(names).size, names.length, `every field has a name of its own (${names.join(", ")})`);
  assert.equal(out.getForm().getTextField("[redacted]").getText(), "already here", "a lookup finds the field that was there");
  assert.equal(out.getForm().getTextField("[redacted 1]").getText(), "also here");
  assert.deepEqual(names.filter((n) => /^\[redacted [2-9]\]$/.test(n)).sort(), ["[redacted 2]", "[redacted 3]", "[redacted 4]"]);
});
