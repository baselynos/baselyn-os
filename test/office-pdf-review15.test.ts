// Office → PDF: the fifteenth review of redaction and saving (Codex's round 15 on office-parity 84f4dce). One test per
// finding, each failing before its fix:
//  1. a CID font's /CIDSystemInfo copied as it came (and exempt from the sweep): it's written from a fixed table now,
//     and the sweep and the check have no exemption by key, only for values this code wrote;
//  2. /Byte#52ange: a signed file whose names are spelled with #xx escapes is still found signed, so a note is appended
//     and the signature holds;
//  3. a form's per-use copy given a name its resources already had: names come from one allocator per dictionary;
//  4. a picture shared by two pages, boxed on one: only that use draws a cleaned copy;
//  5. two fonts sharing one Type 1 program: its glyphs are renamed once, both fonts' /Differences with them;
//  6. a Type 1 charstring number at or below -10000 (-20000 40 div): read and written as a number; and verification
//     holds every rewritten font to the input's own;
//  7. a field's /V written as an indirect object: dereferenced, so it's drawn and read.
// The classes behind them (every copied string checked, names read as tokens, copy-on-write per use, references as
// keys, the input as the baseline, dereferencing everywhere) are tested in office-pdf-review15-classes.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign as rsaSign } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFNumber, PDFRef, PDFString } from "@cantoo/pdf-lib";
import { redact } from "../src/office/pdf/redact.ts";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { mentionsByteRange as hasSignature } from "../src/office/pdf/pdfsyntax.ts";
import { readType1, writeType1 } from "../src/office/pdf/type1.ts";
import { neutralFonts } from "../src/office/pdf/fontnames.ts";
import { t1num, type0, type1Font, type1Program } from "./office-pdf-fonts.ts";
import { pdfjsPages, redactKeeping, reopen } from "./office-pdf-helpers.ts";
import { N, UNRELATED, WORD, anywhere, diffPages, helv, latin, pages, said, check } from "./office-pdf-redact-kit.ts";
import { issue } from "./office-cac-helpers.ts";
import { respell } from "./office-pdf-review15-kit.ts";
import type { Rect } from "../src/office/pdf/model.ts";

process.env.BWOS_DATA ??= mkdtempSync(join(tmpdir(), "bwos-review15-")); // (the signing code's data folder: a throwaway one)
const { signPdfAs, verify } = await import("../server/office-sign.ts");

const BOX: Rect = [45, 690, 110, 34]; // (over the word, drawn at 50 700 in 20-point Helvetica)
const SHOW = `BT /Fw 20 Tf 50 700 Td (${WORD}) Tj ET`;
const wordPage = (more = ""): [string, (doc: PDFDocument) => Record<string, unknown>] => [`${SHOW} ${more}`, (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }) })];
const boxed = (src: Uint8Array) => redact(src, [{ page: 0, rects: [BOX] }]);

// ── 1: a CID font's character collection ─────────────────
/** A Type0 font (TrueType subset, Identity-H) whose CID font's /CIDSystemInfo says `registry` / `ordering`;
 *  `embedded` false leaves its program out (a reader picks a stand-in by its name). */
function cidFont(doc: PDFDocument, registry: string, ordering: string, embedded = true): PDFRef {
  const f = type0(doc, ["A", "B"]), font = doc.context.lookup(f) as PDFDict, cid = (font.lookup(N("DescendantFonts")) as PDFArray).lookup(0) as PDFDict;
  cid.set(N("CIDSystemInfo"), doc.context.obj({ Registry: PDFString.of(registry), Ordering: PDFString.of(ordering), Supplement: 2 }));
  if (!embedded) { const fd = cid.lookup(N("FontDescriptor")) as PDFDict; fd.delete(N("FontFile2")); for (const d of [font, cid]) d.set(N("BaseFont"), N("MSGothic")); fd.set(N("FontName"), N("MSGothic")); }
  return f;
}
const cidPage = (registry: string, ordering: string, embedded = true): [string, (doc: PDFDocument) => Record<string, unknown>] =>
  ["BT /C 30 Tf 50 500 Td <00010002> Tj ET", (doc) => ({ Font: doc.context.obj({ C: cidFont(doc, registry, ordering, embedded) }) })];
/** The CIDSystemInfo of every CID font in a file, as Registry-Ordering. */
async function collections(b: Uint8Array): Promise<string[]> {
  const doc = await reopen(b), out: string[] = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict) || !o.has(N("CIDSystemInfo"))) continue;
    const c = o.lookup(N("CIDSystemInfo")) as PDFDict, s = (k: string) => (c.lookup(N(k)) as PDFString | PDFHexString | undefined)?.decodeText() ?? "";
    out.push(`${s("Registry")}-${s("Ordering")}`);
  }
  return out;
}

test("R15-1 an embedded CID font whose /CIDSystemInfo holds the boxed word: written Adobe-Identity, the word nowhere, its page drawn as before", async () => {
  const src = await pages([wordPage(), cidPage(WORD, "Identity")]);
  assert.ok((await anywhere(src, WORD)).length > 0);
  const { bytes, report } = await boxed(src);
  assert.deepEqual(await anywhere(bytes, WORD), [], "not in the copy in any form");
  assert.deepEqual(await collections(bytes), ["Adobe-Identity"]);
  assert.deepEqual(report.pictures, [], "nothing had to become a picture");
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2 draws as it did");
  // the check holds a copied collection to the table (no exemption by key)
  assert.match(said(await check(src)), /Registry|CIDSystemInfo|string under/);
});

test("R15-1 a CID font that isn't embedded: a known collection is kept (written from the table); any other makes its page a picture", async () => {
  const known = await pages([wordPage(), cidPage("Adobe", "Japan1", false)]);
  const k = await boxed(known);
  assert.deepEqual(await collections(k.bytes), ["Adobe-Japan1"]);
  assert.deepEqual(k.report.pictures.map((p) => p.page), []);
  const odd = await pages([wordPage(), cidPage("Adobe", WORD, false)]);
  const o = await boxed(odd);
  assert.deepEqual(await anywhere(o.bytes, WORD), []);
  assert.deepEqual(o.report.pictures.map((p) => p.page), [1], "its page is a picture");
});

test("R15-1 every other string a kept copy carries as it came is checked too: an annotation's date, a /DA with a stray word, a colorant called by the word", async () => {
  // a comment's /M and /CreationDate holding the word (a kept copy keeps comments)
  const dated = await pages([wordPage(), ["BT /Fw 12 Tf 50 500 Td (page two) Tj ET", (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }) })]], (doc) => {
    const p = doc.getPage(1), note = doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Text", Rect: [300, 300, 320, 320], Contents: PDFString.of("a note"), M: PDFString.of(`D:2026 ${WORD}`), CreationDate: PDFString.of(WORD) }));
    p.node.set(N("Annots"), doc.context.obj([note]));
  });
  const a = await redactKeeping(dated, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(await anywhere(a.bytes, WORD), [], "a date holding the word goes");
  // a field's /DA with a stray token after its operators
  const da = await pages([wordPage(), ["BT /Fw 12 Tf 50 500 Td (page two) Tj ET", (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }) })]], (doc) => {
    const form = doc.getForm(), t = form.createTextField("Name"); t.setText("Grace"); t.addToPage(doc.getPage(1), { x: 50, y: 400, width: 200, height: 24 });
    t.acroField.dict.set(N("DA"), PDFString.of(`/Helv 12 Tf 0 g ${WORD}`));
  });
  const b = await redactKeeping(da, [{ page: 0, rects: [BOX] }]);
  assert.deepEqual(await anywhere(b.bytes, WORD), [], "a /DA keeps only its own operators");
  // a Separation colorant named with a word that starts like a predefined CMap's name (H…): not a CMap name
  const HOP = "Hopper";
  const sep = await pages([[`BT /Fw 20 Tf 50 700 Td (${HOP}) Tj ET`, (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }) })],
    ["/CS0 cs 1 scn 100 100 200 200 re f", (doc) => ({ ColorSpace: doc.context.obj({ CS0: doc.context.obj([N("Separation"), N(HOP), N("DeviceRGB"), doc.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 1, 1], C1: [0.2, 0.4, 0.8], N: 1 })]) }) })]]);
  const c = await boxed(sep);
  assert.deepEqual(await anywhere(c.bytes, HOP), [], "a name like /Hopper is a word, not a CMap's");
});

// ── 2: a signature dictionary spelled with #xx ───────────
const signer = issue("Review Signer");
const id = { chain: [signer.cert], kind: "rsa" as const, sign: async (a: Buffer) => rsaSign("sha256", a, signer.key) };
/** A signed file whose signature dictionary says /Byte#52ange and /Cont#65nts (test/office-pdf-review15-kit.ts). */
const respelledSigned = async (plain: Uint8Array) => respell(await signPdfAs(id, Buffer.from(plain), { page: 0, rect: [400, 100, 150, 40], reason: "", location: "" }), signer);

test("R15-2 a signature dictionary spelled /Byte#52ange: found signed, and a note added to it is appended so the signature still holds", async () => {
  const plain = await pages([wordPage(), ["BT /Fw 12 Tf 50 500 Td (page two) Tj ET", (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }) })]]);
  const signed = await respelledSigned(plain);
  assert.ok(!signed.includes("/ByteRange"), "no literal /ByteRange anywhere");
  const v = verify(signed);
  assert.equal(v.signatures.length, 1, "the checker finds it");
  assert.ok(v.signatures[0].valid, v.signatures[0].problem ?? "");
  assert.ok(hasSignature(signed), "the editor sees it's signed");
  const noted = await applyEdits(signed, { pages: null, form: {}, objects: [{ id: "n1", page: "b1", type: "note", x: 300, y: 300, w: 20, h: 20, rot: 0, text: "a note", author: "Tester", date: new Date().toISOString(), color: "#ffcc00" }] } as never);
  assert.ok(Buffer.from(noted.subarray(0, signed.length)).equals(signed), "the signed bytes are left exactly as they were (appended to)");
  const after = verify(Buffer.from(noted));
  assert.equal(after.signatures.length, 1);
  assert.ok(after.signatures[0].valid, after.signatures[0].problem ?? "");
});

// ── 3: names given to per-use copies ──────────────────────
test("R15-3 a form cut for one use is given a name its resources don't already have: the pictures called R1…R40 beside it are all still drawn", async () => {
  const src = await pages([[`q 200 0 0 100 40 600 cm /F Do Q ${Array.from({ length: 40 }, (_, k) => `q 30 0 0 30 ${300 + (k % 8) * 32} ${200 + Math.floor(k / 8) * 32} cm /R${k + 1} Do Q`).join(" ")}`, (doc) => {
    const ctx = doc.context, img = ctx.register(ctx.flateStream(Uint8Array.from([200, 30, 30, 30, 30, 200, 30, 200, 30, 200, 200, 30]), { Type: "XObject", Subtype: "Image", Width: 2, Height: 2, ColorSpace: "DeviceRGB", BitsPerComponent: 8 } as never));
    const form = ctx.register(ctx.flateStream("0 0 1 1 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 1, 1] } as never));
    const xo = ctx.obj({}) as PDFDict; xo.set(N("F"), form); for (let k = 1; k <= 40; k++) xo.set(N(`R${k}`), img);
    return { XObject: xo };
  }]]);
  const box: Rect = [60, 620, 40, 40]; // (over part of the form's square only)
  const { bytes, report } = await redact(src, [{ page: 0, rects: [box] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 0, [box]), 0, "every picture still drawn, the form drawn but where the box is");
});

// ── 4: a picture shared by two pages ─────────────────────
test("R15-4 a picture shared by two pages, boxed on one: the other page draws the picture as it was", async () => {
  let img: PDFRef | undefined;
  const pic = (doc: PDFDocument) => (img ??= doc.context.register(doc.context.flateStream(Uint8Array.from(Array.from({ length: 16 * 16 * 3 }, (_, k) => (k * 37) % 251)), { Type: "XObject", Subtype: "Image", Width: 16, Height: 16, ColorSpace: "DeviceRGB", BitsPerComponent: 8 } as never)));
  const draw = "q 200 0 0 200 100 300 cm /Im Do Q";
  const src = await pages([[draw, (doc) => ({ XObject: doc.context.obj({ Im: pic(doc) }) })], [draw, (doc) => ({ XObject: doc.context.obj({ Im: pic(doc) }) })]]);
  const box: Rect = [120, 320, 60, 60];
  const { bytes, report } = await redact(src, [{ page: 0, rects: [box] }]);
  assert.equal(report.images, 1);
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2's picture is untouched");
  const px = 200 / 16, near: Rect = [box[0] - 2 * px, box[1] - 2 * px, box[2] + 4 * px, box[3] + 4 * px]; // (whole picture pixels go, a pixel's margin round the box)
  assert.equal(await diffPages(src, bytes, 0, [near]), 0, "page 1's is cleaned only under the box");
});

// ── 5: two fonts, one Type 1 program ─────────────────────
test("R15-5 two fonts sharing one Type 1 program with names that aren't standard: renamed once, both fonts draw what they drew", async () => {
  const names = ["x.one", "y.two"], prog = type1Program(names);
  let file: PDFRef | undefined;
  const font = (doc: PDFDocument, order: string[], name: string) => {
    const f = type1Font(doc, names, name, prog), d = doc.context.lookup(f) as PDFDict, fd = d.lookup(N("FontDescriptor")) as PDFDict;
    file ??= fd.get(N("FontFile")) as PDFRef;
    fd.set(N("FontFile"), file); // (the second font's descriptor points at the first one's program)
    d.set(N("Encoding"), doc.context.obj({ Type: "Encoding", Differences: [1, ...order.map((nm) => N(nm))] }));
    return f;
  };
  const src = await pages([wordPage("BT /A 40 Tf 50 400 Td <0102> Tj ET"), ["BT /B 40 Tf 50 400 Td <0102> Tj ET", (doc) => ({ Font: doc.context.obj({ B: font(doc, ["y.two", "x.one"], "T1B") }) })]], (doc) => {
    ((doc.getPage(0).node.lookup(N("Resources")) as PDFDict).lookup(N("Font")) as PDFDict).set(N("A"), font(doc, names, "T1A"));
  });
  const { bytes, report } = await boxed(src);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0, "page 1's font draws what it drew");
  assert.equal(await diffPages(src, bytes, 1), 0, "page 2's font draws what it drew");
});

// ── 6: Type 1 numbers, and the input as the baseline ─────
const DIV_GLYPH = [...t1num(0), ...t1num(600), 13, ...t1num(100), ...t1num(-20000), ...t1num(-40), 12, 12, 21, ...t1num(300), ...t1num(0), 5, ...t1num(0), ...t1num(200), 5, ...t1num(-300), ...t1num(0), 5, 9, 14]; // hsbw; 100 (-20000 / -40) rmoveto; a 300 × 200 box
test("R15-6 a Type 1 glyph that moves by -20000 -40 div is written again exactly: it draws where it did", async () => {
  const prog = type1Program(["a1"], { glyphs: { a1: DIV_GLYPH } }), t1 = readType1(prog.bytes, prog.len1)!;
  assert.ok(t1);
  const again = readType1(writeType1(t1, "F1", new Map()).bytes)!;
  assert.deepEqual([...again.chars.entries()], [...t1.chars.entries()], "read, written and read again: the same charstrings");
  const src = await pages([wordPage(), ["BT /G 1 Tf 50 300 Td <01> Tj ET", (doc) => ({ Font: doc.context.obj({ G: type1Font(doc, ["a1"], "DIVFONT", prog) }) })]]);
  const { bytes, report } = await boxed(src);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 1), 0, "the glyph draws where it did");
});

test("R15-6 verification holds every rewritten font to the input's own: a rewrite that changes a glyph makes its page a picture", async () => {
  const prog = type1Program(["a1"]);
  const src = await pages([wordPage(), ["BT /G 1 Tf 50 300 Td <01> Tj ET", (doc) => ({ Font: doc.context.obj({ G: type1Font(doc, ["a1"], "SOMEFONT", prog) }) })]]);
  // a font renaming that also breaks the glyph (its outline moved): the baseline is the input's font, so it's caught
  const broken = (doc: PDFDocument, words: (s: string) => boolean) => {
    const out = neutralFonts(doc, words);
    for (const [, o] of doc.context.enumerateIndirectObjects()) {
      if (!(o instanceof PDFDict) || o.get(N("Type")) !== N("FontDescriptor") || !o.has(N("FontFile"))) continue;
      const bad = type1Program(["a1"], { fontName: "F1", glyphs: { a1: [...t1num(0), ...t1num(600), 13, ...t1num(400), ...t1num(400), 21, ...t1num(100), ...t1num(0), 5, ...t1num(0), ...t1num(100), 5, 9, 14] } });
      o.set(N("FontFile"), doc.context.register(doc.context.flateStream(bad.bytes, { Length1: bad.len1, Length2: bad.len2, Length3: bad.len3 } as never)));
    }
    return out;
  };
  const { bytes, report } = await redact(src, [{ page: 0, rects: [BOX] }], { testNeutral: broken } as never);
  assert.deepEqual(report.pictures.map((p) => p.page), [1], JSON.stringify(report.pictures));
  assert.ok(await diffPages(src, bytes, 1) < 60, "the page is a picture of what it showed");
});

// ── 7: a field's value written as an indirect object ─────
test("R15-7 a text field whose /V is an indirect string: read, drawn when flattened, kept when filled", async () => {
  const src = await pages([wordPage(), ["BT /Fw 12 Tf 50 500 Td (page two) Tj ET", (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }) })]], (doc) => {
    const form = doc.getForm(), t = form.createTextField("Who"); t.addToPage(doc.getPage(1), { x: 50, y: 400, width: 200, height: 24 });
    t.acroField.dict.set(N("V"), doc.context.register(PDFString.of("Alice")));
    for (const w of t.acroField.getWidgets()) w.dict.delete(N("AP"));
    form.acroForm.dict.set(N("NeedAppearances"), doc.context.obj(true));
  });
  const info = await inspect(src);
  assert.equal(info.fields.find((f) => f.name === "Who")?.value, "Alice", "read through the reference");
  const { bytes } = await boxed(src);
  assert.match((await pdfjsPages(bytes))[1].text, /Alice/, "the flattened copy draws the value");
  const filled = await applyEdits(src, { pages: null, objects: [], form: { Who: "Bob" } });
  assert.equal((await inspect(filled)).fields.find((f) => f.name === "Who")?.value, "Bob");
});

void latin; void UNRELATED; void PDFNumber;
