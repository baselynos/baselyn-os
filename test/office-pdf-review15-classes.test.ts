// Office → PDF, round 15: the classes behind Codex's findings, each tested across everything it covers.
//  B. PDF syntax is never searched as bytes: every name in the corpus written with #xx escapes, and every save path
//     gives the result it gives the file as it was;
//  C. copy-on-write per use: each kind of shared object a redaction changes (a picture, a form, a font, a pattern, a
//     shading, a graphics state's soft mask, a property list), boxed on one page and drawn on another: the other page
//     stays exactly as the original draws it;
//  D. one name allocator per resources dictionary: a copy's name is free there and in what it inherits;
//  F. a Type 1 charstring read and written again over the whole operand range and every operator;
//  G. every form value that may be indirect written as an indirect object: filling, flattening and redacting give
//     what they give the form as it was.
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-review15-`);
import { test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFObject } from "@cantoo/pdf-lib";
import { redact } from "../src/office/pdf/redact.ts";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { isDict, isName, parseContent, streamBytes, writeOp, writeVal, type Op, type Val } from "../src/office/pdf/content.ts";
import { readType1, writeType1 } from "../src/office/pdf/type1.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { corpus } from "./office-pdf-corpus.ts";
import { savePaths } from "./office-pdf-compat-paths.ts";
import { t1num, type0, type1Program } from "./office-pdf-fonts.ts";
import { pdfjsPages, redactKeeping, reopen } from "./office-pdf-helpers.ts";
import { N, diffPages, helv, pages } from "./office-pdf-redact-kit.ts";
import { issue } from "./office-cac-helpers.ts";
import { respell } from "./office-pdf-review15-kit.ts";
import type { Rect } from "../src/office/pdf/model.ts";

const { signPdfAs, verify } = await import("../server/office-sign.ts");
const me = issue("Classes Signer"), id = { chain: [me.cert], kind: "rsa" as const, sign: async (a: Buffer) => sign("sha256", a, me.key) };
const signer = { sign: (pdf: Buffer, place: { page: number; rect: [number, number, number, number]; reason: string; location: string }) => signPdfAs(id, pdf, place) };
type Px = { w: number; h: number; rgba: ArrayLike<number> };
const differ = (a: Px, b: Px) => { if (a.w !== b.w || a.h !== b.h) return Infinity; let n = 0; for (let k = 0; k < a.rgba.length; k += 4) if (Math.max(Math.abs(a.rgba[k] - b.rgba[k]), Math.abs(a.rgba[k + 1] - b.rgba[k + 1]), Math.abs(a.rgba[k + 2] - b.rgba[k + 2])) > 24) n++; return n; };
async function drawn(b: Uint8Array, i: number): Promise<Px> { const d = await pdfjsReader.open(b); try { return await d.render(i, { scale: 1, annotations: true, allLayers: false }); } finally { await d.close(); } }

// ── B: every name spelled with #xx ───────────────────────
/** A name spelled another way: its first character as #XX, and every character whose code has a letter in it (J–O,
 *  Z, j–o, z…) as #xx in small letters. */
const spell = (n: string) => `/${[...n].map((ch, k) => { const c = ch.charCodeAt(0) & 255, h = c.toString(16).padStart(2, "0"); return k === 0 || c < 0x21 || c > 0x7e || "()<>[]{}/%#".includes(ch) ? `#${h.toUpperCase()}` : /[a-f]/.test(h) ? `#${h}` : ch; }).join("")}`; // (and, as always, anything that isn't a regular character)
const spellVal = (v: Val): string => (isName(v) ? spell(v.n) : Array.isArray(v) ? `[${v.map(spellVal).join(" ")}]` : isDict(v) ? `<<${Object.entries(v.d).map(([k, x]) => `${spell(k)} ${spellVal(x)}`).join(" ")}>>` : writeVal(v));
const spellOps = (ops: Op[]) => ops.map((o) => (o.op === "BI" ? writeOp(o) : `${o.args.map(spellVal).join(" ")} ${o.op}`.trim())).join("\n");
/** The file with every name written another way: in its objects (pdf-lib writes them through PDFName, spelled here
 *  while it saves) and, when the file isn't encrypted, in its content streams (pages, forms, glyph procedures). */
async function respelled(b: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(b, { updateMetadata: false, ignoreEncryption: true, preserveXFA: true } as never), ctx = doc.context;
  if (!ctx.trailerInfo.Encrypt) {
    const content = new Set<PDFObject>();
    for (const p of doc.getPages()) { const c = p.node.get(N("Contents")), d = c instanceof PDFRef ? ctx.lookup(c) : c; for (const s of d instanceof PDFArray ? d.asArray() : [c]) content.add(s instanceof PDFRef ? ctx.lookup(s)! : s!); }
    for (const [, o] of ctx.enumerateIndirectObjects()) {
      if (o instanceof PDFStream && o.dict.get(N("Subtype")) === N("Form")) content.add(o);
      if (o instanceof PDFDict && o.get(N("Subtype")) === N("Type3")) for (const [, v] of (o.lookup(N("CharProcs")) as PDFDict).entries()) content.add(ctx.lookup(v as PDFRef)!);
    }
    for (const s of content) {
      if (!(s instanceof PDFStream)) continue;
      const data = streamBytes(s), ref = ctx.getObjectRef(s);
      if (!data || !ref) continue;
      const z = ctx.flateStream(spellOps(parseContent(data)));
      for (const [k, v] of s.dict.entries()) if (!["Length", "Filter", "DecodeParms"].includes(k.decodeText())) z.dict.set(k, v);
      ctx.assign(ref, z);
    }
  }
  const proto = PDFName.prototype as unknown as Record<string, (...a: unknown[]) => unknown>, keep = { toString: proto.toString, sizeInBytes: proto.sizeInBytes, copyBytesInto: proto.copyBytesInto };
  const as = (n: unknown) => spell(PDFName.prototype.decodeText.call(n as PDFName));
  proto.toString = function () { return as(this); };
  proto.sizeInBytes = function () { return as(this).length; };
  proto.copyBytesInto = function (buf: unknown, off: unknown) { const s = as(this); for (let k = 0; k < s.length; k++) (buf as Uint8Array)[(off as number) + k] = s.charCodeAt(k); return s.length; };
  try { return await doc.save({ useObjectStreams: false, updateFieldAppearances: false, addDefaultPage: false }); } finally { Object.assign(proto, keep); }
}
/** What a result shows: its pages' text, its fields (pdf-lib's reading), its signatures, and its first page's pixels. */
async function shows(b: Uint8Array) {
  const text = (await pdfjsPages(b)).map((p) => p.text);
  let fields: Record<string, unknown> = {};
  try { fields = Object.fromEntries((await inspect(b)).fields.map((f) => [f.name, f.value])); } catch { fields = { unreadable: true }; }
  return { text, fields, sigs: verify(Buffer.from(b)).signatures.map((s: { valid: boolean }) => s.valid), page1: await drawn(b, 0) };
}

const files = await corpus(), plain = files.find((f) => f.name === "plain")!.bytes;
for (const f of files.filter((x) => !x.user)) {
  test(`B ${f.name}: every name written with #xx escapes, and every save path gives what it gives the file as it was`, async () => {
    const r = await respelled(f.bytes);
    assert.ok(/\/#54ype\b/.test(Buffer.from(r).toString("latin1")), "the names really are spelled another way");
    assert.equal(differ(await drawn(f.bytes, 0).catch(() => drawn(r, 0)), await drawn(r, 0)), 0, "the respelled file draws as the file does");
    const info = await inspect(f.bytes), rinfo = await inspect(r);
    assert.deepEqual(rinfo.fields.map((x) => [x.name, x.value]), info.fields.map((x) => [x.name, x.value]));
    const a = savePaths(f, plain, info, signer), b = savePaths({ ...f, bytes: r }, plain, rinfo, signer);
    for (let k = 0; k < a.length; k++) {
      const where = `${f.name}: ${a[k].name}`;
      const [x, y] = await Promise.all([a[k].run().then((v) => ({ v }), (e) => ({ e: String(e?.message ?? e) })), b[k].run().then((v) => ({ v }), (e) => ({ e: String(e?.message ?? e) }))]);
      assert.equal("e" in y ? y.e : "", "e" in x ? x.e : "", `${where}: refused the same way`);
      if (!("v" in x) || !("v" in y)) continue;
      const [sx, sy] = [await shows(x.v), await shows(y.v)];
      assert.deepEqual(sy.text, sx.text, `${where}: the same text`);
      assert.deepEqual(sy.fields, sx.fields, `${where}: the same fields`);
      assert.deepEqual(sy.sigs, sx.sigs, `${where}: the same signatures`);
      assert.equal(differ(sx.page1, sy.page1), 0, `${where}: the first page draws the same`);
    }
  });
}
test("B signed: a signature dictionary written /Byte#52ange and /Cont#65nts is found, and every save path keeps it as it keeps a plainly written one", async () => {
  const f = files.find((x) => x.name === "plain")!, normal = await signPdfAs(id, Buffer.from(f.bytes), { page: 0, rect: [400, 100, 150, 40], reason: "", location: "" }), odd = respell(normal, me);
  const g = { ...f, name: "signed", bytes: Uint8Array.from(normal) }, h = { ...f, name: "signed", bytes: Uint8Array.from(odd) };
  const a = savePaths(g, plain, await inspect(g.bytes), signer), b = savePaths(h, plain, await inspect(h.bytes), signer);
  for (let k = 0; k < a.length; k++) {
    const [x, y] = [await a[k].run().catch((e: Error) => e), await b[k].run().catch((e: Error) => e)];
    if (x instanceof Error || y instanceof Error) { assert.equal(y instanceof Error && y.message, x instanceof Error && x.message, `${a[k].name}: refused alike`); continue; } // (a page change after a signature: countersigning review)
    assert.deepEqual(verify(Buffer.from(y)).signatures.map((s: { valid: boolean }) => s.valid), verify(Buffer.from(x)).signatures.map((s: { valid: boolean }) => s.valid), `${a[k].name}: the same signatures`);
  }
});

// ── C: one use changed, every other use as it was ────────
const BOX: Rect = [140, 340, 60, 60]; // (on page 1 only, over part of what both pages draw at 100 300, 200 × 200)
const FILL = "q 200 0 0 200 100 300 cm";
type Kind = { name: string; draw: string; res: (doc: PDFDocument) => Record<string, unknown> };
const once = <T,>(make: (doc: PDFDocument) => T) => { let v: T | undefined; return (doc: PDFDocument) => (v ??= make(doc)); };
function kinds(): Kind[] {
  const img = once((doc) => doc.context.register(doc.context.flateStream(Uint8Array.from(Array.from({ length: 16 * 16 * 3 }, (_, k) => (k * 53) % 251)), { Type: "XObject", Subtype: "Image", Width: 16, Height: 16, ColorSpace: "DeviceRGB", BitsPerComponent: 8 } as never)));
  const form = once((doc) => doc.context.register(doc.context.flateStream("0.8 0.1 0.1 rg 0 0 1 1 re f 0 0 1 rg 0.1 0.1 0.8 0.8 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 1, 1] } as never)));
  const font = once((doc) => type0(doc, ["A", "B", "C"]));
  const pattern = once((doc) => doc.context.register(doc.context.flateStream("1 0 0 rg 0 0 10 10 re f 0 0 1 rg 10 10 10 10 re f", { Type: "Pattern", PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 20, 20], XStep: 20, YStep: 20, Resources: {} } as never)));
  const shading = once((doc) => doc.context.register(doc.context.obj({ ShadingType: 2, ColorSpace: "DeviceRGB", Coords: [100, 300, 300, 500], Function: doc.context.obj({ FunctionType: 2, Domain: [0, 1], C0: [1, 0, 0], C1: [0, 0, 1], N: 1 }), Extend: [true, true] })));
  const gs = once((doc) => {
    const group = doc.context.register(doc.context.flateStream("1 g 0 0 612 792 re f 0 g 300 300 50 50 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Group: doc.context.obj({ S: "Transparency", CS: "DeviceGray" }) } as never));
    return doc.context.register(doc.context.obj({ Type: "ExtGState", SMask: doc.context.obj({ Type: "Mask", S: "Luminosity", G: group }) }));
  });
  return [
    { name: "a picture", draw: `${FILL} /Im Do Q`, res: (doc) => ({ XObject: doc.context.obj({ Im: img(doc) }) }) },
    { name: "a form", draw: `${FILL} /Fm Do Q`, res: (doc) => ({ XObject: doc.context.obj({ Fm: form(doc) }) }) },
    { name: "a font", draw: "BT /C 80 Tf 100 350 Td <000100020003> Tj ET", res: (doc) => ({ Font: doc.context.obj({ C: font(doc) }) }) },
    { name: "a pattern", draw: "/Pattern cs /P0 scn 100 300 200 200 re f", res: (doc) => ({ Pattern: doc.context.obj({ P0: pattern(doc) }) }) },
    { name: "a shading", draw: "q 100 300 200 200 re W n /Sh sh Q", res: (doc) => ({ Shading: doc.context.obj({ Sh: shading(doc) }) }) },
    { name: "a soft mask", draw: "/G0 gs 0 0 1 rg 100 300 200 200 re f", res: (doc) => ({ ExtGState: doc.context.obj({ G0: gs(doc) }) }) },
  ];
}
for (const k of kinds()) {
  test(`C ${k.name} drawn on two pages, boxed on the first: the second draws exactly as in the original`, async () => {
    const src = await pages([[k.draw, k.res], [k.draw, k.res]]);
    const { bytes } = await redact(src, [{ page: 0, rects: [BOX] }]);
    assert.equal(await diffPages(src, bytes, 1), 0, "page 2 against the original");
    const kept = await redactKeeping(src, [{ page: 0, rects: [BOX] }]);
    assert.equal(await diffPages(src, kept.bytes, 1), 0, "page 2 against the original, links and fields kept");
  });
}
test("C a property list two pages share, its words taken out where a box is: the other page's stays as it was", async () => {
  const props = once((doc) => doc.context.register(doc.context.obj({ ActualText: PDFString.of("Turing"), MCID: 0 })));
  const draw = "/Span /P0 BDC BT /Fw 20 Tf 120 360 Td (Turing) Tj ET EMC";
  const res = (doc: PDFDocument) => ({ Font: doc.context.obj({ Fw: helv(doc) }), Properties: doc.context.obj({ P0: props(doc) }) });
  const src = await pages([[draw, res], [draw, res]]);
  const { bytes } = await redactKeeping(src, [{ page: 0, rects: [BOX] }]);
  const doc = await reopen(bytes), p2 = (doc.getPage(1).node.lookup(N("Resources")) as PDFDict).lookup(N("Properties")) as PDFDict | undefined;
  const actual = [...(p2?.entries() ?? [])].map(([, v]) => (doc.context.lookup(v) as PDFDict | undefined)?.lookup(N("ActualText")) as PDFString | undefined);
  assert.ok(actual.some((s) => s?.decodeText() === "Turing"), "page 2's span still says what it says");
  assert.equal(await diffPages(src, bytes, 1), 0);
});

// ── D: names free where they're used ─────────────────────
test("D a form inside a form, cut for one use: its copy is named apart from every name the outer form's resources (and the page's) already use", async () => {
  const src = await pages([["q 300 0 0 300 50 300 cm /Outer Do Q", (doc) => {
    const ctx = doc.context, img = ctx.register(ctx.flateStream(Uint8Array.from([30, 200, 30]), { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceRGB", BitsPerComponent: 8 } as never));
    const inner = ctx.register(ctx.flateStream("0 0 0 rg 0 0 1 1 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 1, 1] } as never));
    const names = Array.from({ length: 30 }, (_, k) => `R${k + 1}`), xo = ctx.obj({}) as PDFDict;
    xo.set(N("In"), inner); for (const nm of names) xo.set(N(nm), img);
    const body = `q 0.5 0 0 0.5 0 0 cm /In Do Q ${names.map((nm, k) => `q 0.05 0 0 0.05 ${0.55 + (k % 6) * 0.07} ${0.55 + Math.floor(k / 6) * 0.08} cm /${nm} Do Q`).join(" ")}`;
    const outer = ctx.register(ctx.flateStream(body, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 1, 1], Resources: ctx.obj({ XObject: xo }) } as never));
    const page = ctx.obj({}) as PDFDict; page.set(N("Outer"), outer); for (const nm of names) page.set(N(nm), img);
    return { XObject: page };
  }]]);
  const box: Rect = [60, 310, 40, 40]; // (over part of the inner square only)
  const { bytes, report } = await redact(src, [{ page: 0, rects: [box] }]);
  assert.deepEqual(report.pictures, []);
  assert.equal(await diffPages(src, bytes, 0, [box]), 0);
});

// ── F: Type 1 charstrings, every number and every operator ─
test("F a Type 1 charstring read and written again: every operand size and boundary, and every operator, come back the same", () => {
  const nums = [0, 1, -1, 107, -107, 108, -108, 1131, -1131, 1132, -1132, 10000, -10000, -10001, -10014, -20000, 32767, -32768, 65536, -65536, 2147483647, -2147483648];
  for (let k = 0; k < 64; k++) nums.push(Math.round((Math.sin(k * 7.1) * 2 ** 31)) | 0);
  const one = [1, 3, 4, 5, 6, 7, 8, 9, 10, 13, 21, 22, 30, 31], two = [0, 1, 2, 7, 12, 16, 17, 33];
  // every operator once, each after a run of numbers (the counts don't need to make a drawable glyph: only to read)
  const body: number[] = [];
  let i = 0;
  for (const op of one) { for (let k = 0; k < 3; k++) body.push(...t1num(nums[i++ % nums.length])); body.push(op); }
  for (const op of two) { for (let k = 0; k < 3; k++) body.push(...t1num(nums[i++ % nums.length])); body.push(12, op); }
  for (const v of nums) body.push(...t1num(v), ...t1num(1), 12, 12); // (each number divided: "-20000 40 div" and the rest)
  const glyphs: Record<string, number[]> = { a1: [...t1num(0), ...t1num(600), 13, ...body, 14], a2: [...t1num(0), ...t1num(600), 13, ...t1num(0), ...t1num(0), ...t1num(1), ...t1num(2), 12, 6], a3: [11] };
  const prog = type1Program(["a1", "a2", "a3"], { glyphs }), t1 = readType1(prog.bytes, prog.len1);
  assert.ok(t1, "reads");
  const again = readType1(writeType1(t1!, "F1", new Map()).bytes);
  assert.ok(again, "what it writes reads");
  assert.deepEqual([...again!.chars.entries()], [...t1!.chars.entries()]);
  // and the numbers are the numbers: the first glyph's operands, in order
  const operands = t1!.chars.get("a1")!.flatMap((o) => o.args);
  for (const v of nums) assert.ok(operands.includes(v), `${v} read as a number`);
});

// ── G: every form value an indirect object ───────────────
/** The corpus form with V, DV, AS, DA, Opt, Kids, FT, Ff, T, TU, Q, MaxLen, MK (and what's in it) and each appearance
 *  dictionary's N, D and R written as indirect objects. */
async function indirect(b: Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(b, { updateMetadata: false }), ctx = doc.context;
  const make = (d: PDFDict, k: string) => { const v = d.get(N(k)); if (v !== undefined && !(v instanceof PDFRef)) d.set(N(k), ctx.register(v)); };
  for (const [, o] of ctx.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict) || !(o.has(N("FT")) || o.has(N("T")) || o.get(N("Subtype")) === N("Widget") || o.has(N("Kids")) && o.has(N("Parent")))) continue;
    for (const k of ["V", "DV", "AS", "DA", "Opt", "Kids", "FT", "Ff", "T", "TU", "Q", "MaxLen"]) make(o, k);
    const mk = o.lookup(N("MK")); if (mk instanceof PDFDict) { for (const k of ["CA", "BG", "BC", "R"]) make(mk, k); make(o, "MK"); }
    const ap = o.lookup(N("AP")); if (ap instanceof PDFDict) { for (const k of ["N", "D", "R"]) make(ap, k); }
  }
  const form = doc.catalog.lookup(N("AcroForm")); if (form instanceof PDFDict) { make(form, "DA"); make(form, "NeedAppearances"); }
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}
for (const name of ["plain", "no-appearances", "odd-states"]) {
  test(`G ${name}: every form value indirect, and filling, flattening and redacting give what they give the form as written`, async () => {
    const f = files.find((x) => x.name === name)!, r = await indirect(f.bytes);
    const info = await inspect(f.bytes), rinfo = await inspect(r);
    assert.deepEqual(rinfo.fields.map((x) => [x.name, x.type, x.value, x.widgets.length]), info.fields.map((x) => [x.name, x.type, x.value, x.widgets.length]), "read the same");
    const values: Record<string, string | boolean> = { [f.form!.text]: "Grace Hopper", [f.form!.check]: true };
    const radio = info.fields.find((x) => x.name === f.form!.radio); if (radio?.options) values[radio.name] = radio.options[radio.options.length - 1];
    const runs: [string, (b: Uint8Array) => Promise<Uint8Array>][] = [
      ["fill", (b) => applyEdits(b, { pages: null, objects: [], form: values })],
      ["fill and flatten", (b) => applyEdits(b, { pages: null, objects: [], form: values, flattenForm: true } as never)],
      ["redact", async (b) => (await redact(b, [{ page: 1, rects: [[5, 5, 10, 10]] }])).bytes],
      ["redact keeping fields", async (b) => (await redactKeeping(b, [{ page: 1, rects: [[5, 5, 10, 10]] }])).bytes],
    ];
    for (const [what, run] of runs) {
      const [x, y] = [await run(f.bytes), await run(r)];
      assert.deepEqual((await pdfjsPages(y)).map((p) => p.text), (await pdfjsPages(x)).map((p) => p.text), `${what}: the same text`);
      if (what !== "redact" && what !== "fill and flatten") assert.deepEqual((await inspect(y)).fields.map((v) => [v.name, v.value]), (await inspect(x)).fields.map((v) => [v.name, v.value]), `${what}: the same values`);
      assert.equal(differ(await drawn(x, 0), await drawn(y, 0)), 0, `${what}: page 1 draws the same`);
    }
  });
}

void PDFRawStream; void PDFNumber;
