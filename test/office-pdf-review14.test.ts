// Office → PDF: the fourteenth review of redaction (Codex's round 14 on office-parity 041607e). Every leak boxes the
// visible word and puts its carrier outside the box. The model behind the fixes: nothing foreign is copied byte for
// byte into a flattened copy; this code writes it again from what it decoded, and the sweep has no exemption for
// anything it didn't write.
//  1. an inline JPEG's comment; 2. a JPEG behind ASCIIHex, and data after a Flate picture's samples; 3. a JPEG 2000
//     comment: every picture is written again from its samples (images.ts), the sweep searches every other picture;
//  4. a Type 1 font's private strings (hex, octal escapes): read whole, written again (type1.ts), the sweep decodes them;
//  5. a glyph called A.Lovelace: only exactly standard names stay, every other is renamed g1, g2… with its encoding;
//  6. a form shared by pages drawn in different states is never emptied: each use draws a copy of its own;
//  7. a free-text comment's /Rotate is drawn; 8. a calculator's numbers, and every number written again, as written.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import sharp from "sharp";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString } from "@cantoo/pdf-lib";
import { redact } from "../src/office/pdf/redact.ts";
import { canonContent, canonCalculator, DRAW_OPS, isDict, parseContent, streamBytes, tokenOf, type Val } from "../src/office/pdf/content.ts";
import { readType1 } from "../src/office/pdf/type1.ts";
import { type1Font, type1Program, type3 } from "./office-pdf-fonts.ts";
import { pdfjsPages, reopen } from "./office-pdf-helpers.ts";
import { N, UNRELATED, WORD, anywhere, at, check, dec, diffPages, helv, latin, pages, render, said, text } from "./office-pdf-redact-kit.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const BOX: Rect = [45, 690, 110, 34]; // (over the word, drawn at 50 700 in 20-point Helvetica)
const SHOW = `BT /Fw 20 Tf 50 700 Td (${WORD}) Tj ET`;
/** A page with the word drawn (and boxed by BOX), `more` drawn too, with these resources besides its font. */
const wordy = (more: string, res: (doc: PDFDocument) => Record<string, unknown> = () => ({})) => pages([[`${SHOW} ${more}`, (doc) => ({ Font: doc.context.obj({ Fw: helv(doc) }), ...res(doc) })]]);
const redactWord = (src: Uint8Array) => redact(src, [{ page: 0, rects: [BOX] }]);
/** A grey JPEG (sharp) with a comment segment holding the word right after SOI. */
async function jpegWithComment(w = 4, h = 4): Promise<Uint8Array> {
  const j = await sharp(Buffer.from(Array.from({ length: w * h }, (_, k) => 40 + k * 7)), { raw: { width: w, height: h, channels: 1 } }).jpeg({ quality: 95 }).toBuffer();
  const com = [0xff, 0xfe, 0, 2 + WORD.length, ...Array.from(WORD, (c) => c.charCodeAt(0))];
  return Uint8Array.from([...j.subarray(0, 2), ...com, ...j.subarray(2)]);
}
/** Every picture in a file: its dictionary and decoded bytes. */
async function pictures(b: Uint8Array) {
  const doc = await reopen(b), out: { d: PDFDict; data: Uint8Array | null }[] = [];
  for (const [, o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFStream && o.dict.get(N("Subtype")) === N("Image")) out.push({ d: o.dict, data: streamBytes(o) });
  return out;
}

// ── 1–3: pictures ────────────────────────────────────────
test("R14-1 an inline JPEG whose comment holds the word: the copy draws it from its samples, and the word is nowhere; the sweep searches an inline picture's bytes", async () => {
  const j = await jpegWithComment(), src = await wordy(`q 40 0 0 40 300 300 cm BI /W 4 /H 4 /BPC 8 /CS /G /F /DCT ID ${text(j)} EI Q`);
  assert.ok((await anywhere(src, WORD)).length > 0);
  const { bytes, report } = await redactWord(src);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(await anywhere(bytes, WORD), [], "not in the copy in any form");
  // the picture draws as the same JPEG drawn as an image XObject does (pdf.js draws a small inline JPEG with its own
  // smoothing, so the XObject is the reference)
  const xsrc = await wordy("q 40 0 0 40 300 300 cm /I Do Q", (doc) => ({ XObject: doc.context.obj({ I: doc.context.register(doc.context.stream(j, { Type: "XObject", Subtype: "Image", Width: 4, Height: 4, ColorSpace: "DeviceGray", BitsPerComponent: 8, Filter: "DCTDecode" } as never)) }) }));
  assert.ok(await diffPages(xsrc, bytes, 0, [BOX]) < 4, "the picture draws as its JPEG does");
  // the check: an inline picture this code didn't write is searched, its bytes and what they decode to
  assert.match(said(await check(src)), /an inline picture's bytes/);
});

test("R14-2 a JPEG behind ASCIIHex with a comment, and a Flate picture with the word after its samples: written again from exactly their samples", async () => {
  const j = await jpegWithComment(), hex = `${Buffer.from(j).toString("hex")}>`;
  const trailing = Uint8Array.from([200, 30, 30, ...latin(WORD)]);
  const src = await wordy("q 40 0 0 40 300 300 cm /Ia Do Q q 40 0 0 40 400 300 cm /Ib Do Q", (doc) => ({ XObject: doc.context.obj({
    Ia: doc.context.register(doc.context.stream(hex, { Type: "XObject", Subtype: "Image", Width: 4, Height: 4, ColorSpace: "DeviceGray", BitsPerComponent: 8, Filter: [N("ASCIIHexDecode"), N("DCTDecode")] } as never)),
    Ib: doc.context.register(doc.context.flateStream(trailing, { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceRGB", BitsPerComponent: 8 } as never)),
  }) }));
  const { bytes, report } = await redactWord(src);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(await anywhere(bytes, WORD), []);
  const pics = await pictures(bytes);
  assert.equal(pics.length, 2);
  for (const p of pics) {
    assert.equal(p.d.get(N("Filter")), N("FlateDecode"), "Flate, written here");
    const w = (p.d.lookup(N("Width")) as PDFNumber).asNumber(), h = (p.d.lookup(N("Height")) as PDFNumber).asNumber(), cs = p.d.get(N("ColorSpace")), bpc = (p.d.lookup(N("BitsPerComponent")) as PDFNumber).asNumber();
    assert.equal(p.data!.length, Math.ceil((w * (cs === N("DeviceRGB") ? 3 : 1) * bpc) / 8) * h, "exactly its samples, nothing after them");
  }
  assert.ok(await diffPages(src, bytes, 0, [BOX]) < 4);
});

test("R14-3 a JPEG 2000 picture with the word in a comment marker: never copied; one the second reader can't draw makes its page a picture, and the word is gone", async () => {
  const jpx = Uint8Array.from([0xff, 0x4f, 0xff, 0x64, 0, 4 + WORD.length, 0, 1, ...latin(WORD), 0xff, 0xd9]); // (SOC, a COM marker, EOC: no picture in it)
  const src = await wordy("q 40 0 0 40 300 300 cm /Ij Do Q", (doc) => ({ XObject: doc.context.obj({ Ij: doc.context.register(doc.context.stream(jpx, { Type: "XObject", Subtype: "Image", Width: 4, Height: 4, Filter: "JPXDecode" } as never)) }) }));
  const { bytes, report } = await redact(src, [{ page: 0, rects: [BOX] }], { dpi: 72 });
  assert.deepEqual(await anywhere(bytes, WORD), []);
  assert.deepEqual(report.pictures.map((p) => p.page), [0]);
  assert.match(report.pictures[0].why.join(" "), /a picture this couldn't write again from its samples/);
  assert.match(said(await check(src)), /a picture's bytes/, "and the check searches a JPEG 2000 codestream like anything else");
});

test("R14-pictures every picture in a flattened copy is one this code wrote: Flate samples exactly as long as they should be (or an undrawable one's page is a picture); sampled functions, colour profiles and indexed tables are written from their values too", async () => {
  const profile = (() => { // a matrix/TRC profile with a private element holding the word
    const be = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255], s15 = (x: number) => be(Math.round(x * 65536) >>> 0), xyz = (x: number, y: number, z: number) => [...latin("XYZ "), 0, 0, 0, 0, ...s15(x), ...s15(y), ...s15(z)], curv = [...latin("curv"), 0, 0, 0, 0, ...be(1), 1, 0, 0, 0];
    const els: [string, number[]][] = [["rXYZ", xyz(0.43, 0.22, 0.01)], ["gXYZ", xyz(0.38, 0.72, 0.1)], ["bXYZ", xyz(0.14, 0.06, 0.71)], ["rTRC", curv], ["gTRC", curv], ["bTRC", curv], ["wtpt", xyz(0.96, 1, 0.82)], ["Lov ", [...latin(`priv`), 0, 0, 0, 0, ...latin(WORD)]]];
    let pos = 132 + 12 * els.length; const table: number[] = [], data: number[] = [];
    for (const [sig, el] of els) { while (pos % 4) { data.push(0); pos++; } table.push(...latin(sig), ...be(pos), ...be(el.length)); data.push(...el); pos += el.length; }
    const head = new Array(128).fill(0); head.splice(8, 4, 2, 0x10, 0, 0); head.splice(12, 4, ...latin("mntr")); head.splice(16, 4, ...latin("RGB ")); head.splice(20, 4, ...latin("XYZ ")); head.splice(36, 4, ...latin("acsp")); head.splice(48, 4, ...latin("LOVE"));
    const out = Uint8Array.from([...head, ...be(els.length), ...table, ...data]); out.set(be(out.length), 0); return out;
  })();
  const src = await wordy("q /CSi cs 0.2 0.4 0.6 sc 300 500 40 40 re f Q q /CSx cs 1 sc 360 500 40 40 re f Q q 360 400 100 40 re W n /Sh0 sh Q", (doc) => {
    const ctx = doc.context;
    const fn = ctx.register(ctx.flateStream(Uint8Array.from([0, 0, 255, 255, 0, 0, ...latin(WORD)]), { FunctionType: 0, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1], Size: [2], BitsPerSample: 8 } as never));
    return {
      ColorSpace: ctx.obj({ CSi: ctx.obj([N("ICCBased"), ctx.register(ctx.flateStream(profile, { N: 3 } as never))]), CSx: ctx.obj([N("Indexed"), N("DeviceRGB"), 1, PDFHexString.of(`0000ff00ff00${Buffer.from(WORD).toString("hex")}`)]) }),
      Shading: ctx.obj({ Sh0: ctx.obj({ ShadingType: 2, ColorSpace: "DeviceRGB", Coords: [360, 0, 460, 0], Function: fn }) }),
    };
  });
  const { bytes, report } = await redactWord(src);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(await anywhere(bytes, WORD), [], "not in the profile's private element, the table's tail or the function's");
  const doc = await reopen(bytes), res = doc.getPage(0).node.Resources()!, cs = res.lookup(N("ColorSpace"), PDFDict);
  const icc = cs.entries().map(([, v]) => doc.context.lookup(v) ?? v).find((v) => v instanceof PDFArray && v.get(0) === N("ICCBased")) as PDFArray;
  const p = dec(icc.lookup(1)), tags: string[] = []; for (let k = 0, n = (p[128] << 24) | (p[129] << 16) | (p[130] << 8) | p[131]; k < n; k++) tags.push(text(p.subarray(132 + 12 * k, 136 + 12 * k)));
  assert.deepEqual(tags.sort(), ["bTRC", "bXYZ", "cprt", "desc", "gTRC", "gXYZ", "rTRC", "rXYZ", "wtpt"], "the profile written from its numbers: only what draws");
  assert.deepEqual(Array.from(p.subarray(48, 52)), [0, 0, 0, 0], "no maker");
  const ix = cs.entries().map(([, v]) => doc.context.lookup(v) ?? v).find((v) => v instanceof PDFArray && v.get(0) === N("Indexed")) as PDFArray;
  assert.equal((ix.lookup(3) as PDFHexString).asBytes().length, 6, "two colours of three components: six bytes");
  assert.ok(await diffPages(src, bytes, 0, [BOX]) < 4, "and everything draws as it did");
});

// ── 4, 5: fonts ──────────────────────────────────────────
test("R14-4 a Type 1 font with the word in hex and octal-escaped strings of its private part, and in its cleartext: read whole and written again, the word nowhere, the text drawn as before", async () => {
  const prog = type1Program(["A", "B"], { fontName: `${WORD}-Regular`, comments: [`Copyright ${WORD}`], info: [`/Notice (${WORD}) readonly def`], priv: `/Notice <${Buffer.from(WORD).toString("hex")}> def /Other (\\114ovelace) def` });
  const src = await wordy("BT /F1 30 Tf 300 400 Td <0102> Tj ET", (doc) => ({ Font: doc.context.obj({ Fw: helv(doc), F1: type1Font(doc, ["A", "B"], `${WORD}-Regular`, prog) }) }));
  const { bytes, report } = await redactWord(src);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(await anywhere(bytes, WORD), []);
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0, "the Type 1 glyphs draw exactly as they did");
  // the sweep reads a private part's strings whole: \114 is L, a hex string is decoded
  for (const priv of [`/Notice <${Buffer.from(WORD).toString("hex")}> def`, "/Other (\\114ovelace) def"]) {
    const f = await pages([["BT /F1 30 Tf 300 400 Td <01> Tj ET", (doc) => ({ Font: doc.context.obj({ F1: type1Font(doc, ["A"], "Fxxxxxxx", type1Program(["A"], { fontName: "Fxxxxxxx", priv })) }) })]]);
    assert.match(said(await check(f)), /a font program's own names/, priv);
  }
  assert.equal(readType1(type1Program(["A"]).bytes)!.chars.size, 2, "(the reader reads a whole program: .notdef and A)");
});

test("R14-5 a glyph called A.Lovelace, in a Type 3 font and in a Type 1 font's /Differences: renamed g1, g2… with its procedure or program glyph, nothing else changes", async () => {
  const src = await wordy("BT /T3 30 Tf 300 400 Td <010203> Tj ET BT /T1 30 Tf 300 300 Td <0102> Tj ET", (doc) => ({ Font: doc.context.obj({ Fw: helv(doc), T3: type3(doc, ["A", `A.${WORD}`, "B"]), T1: type1Font(doc, ["A", `B.${WORD}`], "T1X", type1Program(["A", `B.${WORD}`])) }) }));
  assert.match(said(await check(src)), new RegExp(`the name /A\\.${WORD}`), "the check takes A.Lovelace for what it is: a name holding the word");
  const { bytes, report } = await redactWord(src);
  assert.deepEqual(report.pictures, []);
  assert.deepEqual(await anywhere(bytes, WORD), []);
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0);
  const doc = await reopen(bytes), fonts = doc.getPage(0).node.Resources()!.lookup(N("Font"), PDFDict);
  for (const [, v] of fonts.entries()) {
    const f = doc.context.lookup(v) as PDFDict, e = f.lookup(N("Encoding")), diff = e instanceof PDFDict ? e.lookupMaybe(N("Differences"), PDFArray) : undefined;
    for (const x of diff?.asArray() ?? []) if (x instanceof PDFName) assert.match(x.decodeText(), /^(A|B|g\d+)$/, x.decodeText());
  }
  const t = await pdfjsPages(bytes);
  assert.ok(!t[0].text.includes(WORD));
});

// ── 6: shared forms ──────────────────────────────────────
test("R14-6 a form shared by two pages, drawn in two different text states, that sets its own font: a box over blank space in it changes no pixel on either page, and its words stay on both", async () => {
  const src = await pages([["2 Tc q 1 0 0 1 100 500 cm /Fm Do Q", (doc) => {
    const ctx = doc.context, h = helv(doc), fm = ctx.register(ctx.flateStream("BT /F1 20 Tf 0 0 Td (KEEP) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, -10, 300, 40], Resources: ctx.obj({ Font: ctx.obj({ F1: h }) }) } as never));
    return { XObject: ctx.obj({ Fm: fm }) };
  }], ["q 1 0 0 1 100 500 cm /Fm Do Q", () => ({})]], (doc) => { doc.getPage(1).node.set(N("Resources"), doc.getPage(0).node.get(N("Resources"))!); });
  const blank: Rect = [300, 515, 40, 20]; // (inside the form's box, over nothing it draws)
  const { bytes, report } = await redact(src, [{ page: 0, rects: [blank] }]);
  assert.deepEqual(report.pictures, []);
  for (const p of [0, 1]) assert.equal(await diffPages(src, bytes, p, p === 0 ? [blank] : []), 0, `page ${p + 1}`);
  const t = await pdfjsPages(bytes);
  assert.ok(t[0].text.includes("K") && t[1].text.includes("KEEP"), "KEEP on both pages");
});

// ── 7: a free-text comment's /Rotate ─────────────────────
test("R14-7 a free-text comment with no appearance and /Rotate 90 or 270 is drawn turned in its rectangle, as Acrobat draws it (the other annotation types a reader draws from their entries have no /Rotate)", async () => {
  const inkBox = (img: Awaited<ReturnType<typeof render>>) => { let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1; for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) { const k = (y * img.w + x) * 4; if (img.rgba[k] < 100) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } } return { w: x1 - x0, h: y1 - y0, x0, y0 }; };
  const make = (rotate: number) => pages([["0 g 10 10 5 5 re f", () => ({})]], (doc) => { const ctx = doc.context; doc.getPage(0).node.set(N("Annots"), ctx.obj([ctx.register(ctx.obj({ Type: "Annot", Subtype: "FreeText", F: 4, Rect: [200, 300, 240, 600], Rotate: rotate, Contents: PDFString.of("Turned words here"), DA: PDFString.of("/Helv 18 Tf 0 g") }))])); });
  const box = (r: number) => async () => { const { bytes } = await redact(await make(r), [{ page: 0, rects: [UNRELATED] }]); return inkBox(await render(bytes, 0, { boxesOut: true })); };
  const up = await box(90)(), down = await box(270)();
  assert.ok(up.h > 3 * up.w, `turned 90: its words run up the page (${up.w}×${up.h})`);
  assert.ok(down.h > 3 * down.w, `turned 270: down the page (${down.w}×${down.h})`);
  const flat = await (async () => { const { bytes } = await redact(await make(0), [{ page: 0, rects: [UNRELATED] }]); return inkBox(await render(bytes, 0, { boxesOut: true })); })();
  assert.ok(flat.h < 2 * flat.w, `unturned: lines across, wrapped in the narrow rectangle (${flat.w}×${flat.h})`);
});

// ── 8: numbers ───────────────────────────────────────────
test("R14-8 a calculator's numbers are written exactly as they were: { pop 0.00000000001 100000000000 mul 0 0 } stays red", async () => {
  const prog = "{ pop 0.00000000001 100000000000 mul 0 0 }";
  assert.equal(text(canonCalculator(latin(prog))!), prog);
  const src = await wordy("q 300 300 200 100 re W n /Sh0 sh Q", (doc) => {
    const ctx = doc.context, fn = ctx.register(ctx.flateStream(prog, { FunctionType: 4, Domain: [0, 1], Range: [0, 1, 0, 1, 0, 1] } as never));
    return { Shading: ctx.obj({ Sh0: ctx.obj({ ShadingType: 2, ColorSpace: "DeviceRGB", Coords: [300, 0, 500, 0], Function: fn }) }) };
  });
  const { bytes } = await redactWord(src);
  const img = await render(bytes, 0, { boxesOut: true }), c = at(img, 400, 350);
  assert.ok(c[0] > 200 && c[1] < 60 && c[2] < 60, `red, not black (${c})`);
  assert.equal(await diffPages(src, bytes, 0, [BOX]), 0);
});

test("R14-8 every number written again from its tokens is the token as it was written, in every content stream of the fixtures and in numbers no shortest form keeps", async () => {
  const streams: Uint8Array[] = [latin("0.00000000001 100000000000 1.0 .5 -.5 +3 5. -0 0.1000 1e 12 0 0 1.50000000000000001 0 0 cm 0.333333333333333333 g [1.25 -0.0000001] 0 d 1 0 0 RG 0.10 0.20 0.30 rg BT [(a) -0.000001 (b) 100.0000000001] TJ ET")];
  const fixture = await PDFDocument.load(readFileSync("test/fixtures/office-pdf/chrome-record.pdf"), { updateMetadata: false });
  for (const [, o] of fixture.context.enumerateIndirectObjects()) if (o instanceof PDFStream && (o.dict.get(N("Subtype")) === N("Form") || fixture.getPages().some((p) => { const c = p.node.get(N("Contents")), cv = c instanceof PDFRef ? fixture.context.lookup(c) : c; return cv === o || (cv instanceof PDFArray && cv.asArray().some((r) => fixture.context.lookup(r) === o)); }))) { const b = streamBytes(o); if (b) streams.push(b); }
  assert.ok(streams.length > 1);
  const tokens = (ops: ReturnType<typeof parseContent>) => {
    const out: string[] = [], walk = (v: Val, container: object, key: string | number) => { if (typeof v === "number") out.push(tokenOf(container, key) ?? `?${v}`); else if (Array.isArray(v)) v.forEach((x, k) => walk(x, v, k)); else if (isDict(v)) for (const [k, x] of Object.entries(v.d)) walk(x, v.d, k); };
    for (const o of ops) if (DRAW_OPS.has(o.op) && o.op !== "BI") o.args.forEach((a, k) => walk(a, o.args, k));
    return out;
  };
  let n = 0;
  for (const b of streams) {
    const before = tokens(parseContent(b)), after = tokens(parseContent(canonContent(parseContent(b), (_k, nm) => nm)));
    assert.deepEqual(after, before, "every number token, byte for byte");
    n += before.length;
  }
  assert.ok(n > 50, `(${n} numbers)`);
});

test("R14-model: the sweep has no exemption for a picture this code didn't write: even samples that are only colours are searched in one it didn't", async () => {
  const px = Uint8Array.from([...latin(WORD), 0, 0, 0, 0]); // (a 4 × 1 RGB picture whose samples spell it)
  const f = await pages([["q 40 0 0 10 300 300 cm /I Do Q", (doc) => ({ XObject: doc.context.obj({ I: doc.context.register(doc.context.flateStream(px, { Type: "XObject", Subtype: "Image", Width: 4, Height: 1, ColorSpace: "DeviceRGB", BitsPerComponent: 8 } as never)) }) })]]);
  assert.match(said(await check(f)), /a picture's bytes/);
});
