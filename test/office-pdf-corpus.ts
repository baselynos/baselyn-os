// The compatibility corpus (test/office-pdf-compat.test.ts, scripts/pdf-corpus.mjs): synthetic PDFs built the way
// real-world files are, including the ways that trip editors built on pdf-lib up. Never anyone's real file. Every file
// is the same small two-page form (a text field, a check box, a radio group, words on each page) written another way:
//  - file structure: a classic cross-reference table, object streams with an xref stream, offsets that are all wrong,
//    no startxref, no cross-reference or trailer at all, a /Length too short and one too long, garbage between objects
//    and after %%EOF, three revisions as incremental updates, a linearized file;
//  - encryption (the standard security handler, written here from ISO 32000-1 §7.6.3–7.6.4 and ISO 32000-2
//    §7.6.4.3.3–4: algorithms 1–7, 2.A, 2.B, 8–10): RC4 40-bit (R2), RC4 128-bit (R3), AES-128 (R4) and AES-256 (R6),
//    each with an empty user password and an owner password, and AES-256 with a user password;
//  - content: a Type0 / CID font, a Type 3 font, resources, media box and rotation inherited from the page tree, pages
//    turned 90, 180 and 270, a /UserUnit, a huge media box and one with a negative origin;
//  - forms: XFA beside the fields, fields with no appearances and NeedAppearances, radio and check box states with odd
//    names (spaces, digits, a non-English word) and export values in /Opt.
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, StandardFonts, type PDFObject } from "@cantoo/pdf-lib";
import { type0, type3 } from "./office-pdf-fonts.ts";

const N = (s: string) => PDFName.of(s);
const latin = (s: string) => Uint8Array.from(Array.from(s, (c) => c.charCodeAt(0) & 255));
const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");
const cat = (...parts: Uint8Array[]) => Uint8Array.from(Buffer.concat(parts.map((p) => Buffer.from(p))));

/** One file of the corpus. `user`: the password it needs to open (none: it opens without one); `form`: what its form
 *  is called (the check box and its on state, the text field, the radio group and the state of its second button). */
export type CorpusFile = { name: string; bytes: Uint8Array; user?: string; owner?: string; pages: number; notes: string;
  form: { check: string; on: string; text: string; radio: string; second: string } | null };
const FORM = { check: "Agree", on: "Yes", text: "Name", radio: "Pick", second: "B" };

// ── the document every variant is made from ──────────────
type Look = { pages?: { size?: [number, number, number, number]; rotate?: number; userUnit?: number }[]; inherit?: boolean; font?: "helvetica" | "type0" | "type3"; form?: "plain" | "noap" | "odd" | "xfa" | "none" };
async function build(o: Look = {}): Promise<PDFDocument> {
  const doc = await PDFDocument.create({ updateMetadata: false }), ctx = doc.context, helv = await doc.embedFont(StandardFonts.Helvetica);
  const specs = o.pages ?? [{}, {}];
  specs.forEach((sp, i) => {
    const [x0, y0, x1, y1] = sp.size ?? [0, 0, 612, 792], p = doc.addPage([x1 - x0, y1 - y0]);
    p.setMediaBox(x0, y0, x1 - x0, y1 - y0);
    if (sp.rotate) p.node.set(N("Rotate"), PDFNumber.of(sp.rotate));
    if (sp.userUnit) p.node.set(N("UserUnit"), PDFNumber.of(sp.userUnit));
    p.drawText(`Corpus page ${["one", "two", "three", "four"][i] ?? i + 1}`, { x: x0 + 50, y: y1 - 100, size: 18, font: helv });
  });
  // words drawn with the font the variant is about
  if (o.font === "type0") { const f = type0(doc, [..."CIDtex"], "CIDSAMPLE"); const p = doc.getPage(0); p.node.Resources()!.lookup(N("Font"), PDFDict).set(N("FC"), f); addContent(doc, 0, "BT /FC 20 Tf 50 650 Td <000100020003> Tj ET"); }
  if (o.font === "type3") { const f = type3(doc, ["a", "b", "c"]); const p = doc.getPage(0); p.node.Resources()!.lookup(N("Font"), PDFDict).set(N("F3"), f); addContent(doc, 0, "BT /F3 20 Tf 50 650 Td <010203> Tj ET"); }
  if (o.form !== "none") addForm(doc, o.form ?? "plain");
  if (o.inherit) { // resources, media box and rotation from the page tree (§7.7.3.4)
    const pages = doc.catalog.lookup(N("Pages"), PDFDict), first = doc.getPage(0).node;
    pages.set(N("Resources"), first.get(N("Resources"))!); pages.set(N("MediaBox"), first.get(N("MediaBox"))!); pages.set(N("Rotate"), PDFNumber.of(90));
    for (const p of doc.getPages()) { p.node.delete(N("Resources")); p.node.delete(N("MediaBox")); }
  }
  void ctx;
  return doc;
}
function addContent(doc: PDFDocument, page: number, ops: string) {
  const p = doc.getPage(page), ctx = doc.context, s = ctx.register(ctx.flateStream(ops)), c = p.node.get(N("Contents"));
  p.node.set(N("Contents"), c instanceof PDFArray ? (c.push(s), c) : ctx.obj(c ? [c, s] : [s]));
}
function addForm(doc: PDFDocument, kind: "plain" | "noap" | "odd" | "xfa") {
  const form = doc.getForm(), p = doc.getPage(0), ctx = doc.context;
  const prefix = kind === "xfa" ? "form1[0].#subform[0]." : "";
  const t = form.createTextField(`${prefix}Name`); t.setText("Ada Lovelace"); t.addToPage(p, { x: 50, y: 560, width: 220, height: 24 });
  const c = form.createCheckBox(`${prefix}Agree`); c.addToPage(p, { x: 50, y: 520, width: 18, height: 18 });
  const r = form.createRadioGroup(`${prefix}Pick`); r.addOptionToPage("A", p, { x: 50, y: 480, width: 16, height: 16 }); r.addOptionToPage("B", p, { x: 90, y: 480, width: 16, height: 16 });
  const widgets = (f: { acroField: { getWidgets(): { dict: PDFDict }[] } }) => f.acroField.getWidgets().map((w) => w.dict);
  const rename = (w: PDFDict, from: string, to: string) => { for (const k of ["N", "D"]) { const d = w.lookup(N("AP"), PDFDict).lookupMaybe(N(k), PDFDict); const v = d?.get(N(from)); if (d && v) { d.set(N(to), v); d.delete(N(from)); } } };
  if (kind === "odd") { // states named as other makers name them: a non-English word, spaces, digits; export values in /Opt
    rename(widgets(c)[0], "Yes", "Oui");
    const [w1, w2] = widgets(r);
    const s1 = (w1.lookup(N("AP"), PDFDict).lookup(N("N"), PDFDict).keys().find((k) => k.decodeText() !== "Off"))!.decodeText(), s2 = (w2.lookup(N("AP"), PDFDict).lookup(N("N"), PDFDict).keys().find((k) => k.decodeText() !== "Off"))!.decodeText();
    rename(w1, s1, "Choice A"); rename(w2, s2, "Choice B");
    r.acroField.dict.set(N("Opt"), ctx.obj([PDFHexString.fromText("Première"), PDFHexString.fromText("Deuxième")]));
  }
  if (kind === "noap") { // a reader is asked to draw them (§12.7.3: NeedAppearances), as many makers leave them
    for (const w of [...widgets(t), ...widgets(c), ...widgets(r)]) w.delete(N("AP"));
    for (const w of widgets(c)) w.delete(N("AS"));
    form.acroForm.dict.set(N("NeedAppearances"), ctx.obj(true));
  }
  if (kind === "xfa") { // a static XFA form (Designer's way): the template and its data beside the regular fields
    const tmpl = `<template xmlns="http://www.xfa.org/schema/xfa-template/3.3/"><subform name="form1" layout="tb"><subform><field name="Name"/><field name="Agree"/><exclGroup name="Pick"/></subform></subform></template>`;
    const ds = `<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data><form1><Name>Ada Lovelace</Name><Agree>0</Agree><Pick/></form1></xfa:data></xfa:datasets>`;
    xfaArray = [`<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/">`, tmpl, ds, `</xdp:xdp>`];
  }
}
let xfaArray: string[] | null = null;
/** Saved, with the XFA put back in (pdf-lib leaves out XFA it made itself). */
async function saved(doc: PDFDocument, streams = false): Promise<Uint8Array> {
  const xfa = xfaArray; xfaArray = null;
  let b = await doc.save({ useObjectStreams: streams, updateFieldAppearances: false });
  if (xfa) {
    const again = await PDFDocument.load(b, { updateMetadata: false, preserveXFA: true } as never), c = again.context;
    const parts = ["preamble", "template", "datasets", "postamble"].flatMap((k, i) => [PDFString.of(k), c.register(c.flateStream(xfa[i]))]);
    again.catalog.lookup(N("AcroForm"), PDFDict).set(N("XFA"), c.obj(parts));
    b = await again.save({ useObjectStreams: streams, updateFieldAppearances: false });
  }
  return b;
}

// ── structure ────────────────────────────────────────────
/** The bytes with `at` replaced by `by`, the first time `at` appears after `from`. */
function swap(b: Uint8Array, at: string | RegExp, by: string | ((m: string) => string), from = 0): Uint8Array {
  const s = text(b), re = typeof at === "string" ? new RegExp(at.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) : at, rest = s.slice(from), m = re.exec(rest);
  if (!m) throw new Error(`corpus: ${String(at)} not found`);
  const k = from + m.index, rep = typeof by === "string" ? by : by(m[0]);
  return cat(b.subarray(0, k), latin(rep), b.subarray(k + m[0].length));
}
const startxrefOf = (b: Uint8Array) => Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(text(b))![1]);
const trailerOf = (b: Uint8Array) => { const s = text(b), k = s.lastIndexOf("trailer"); return s.slice(k, s.indexOf("startxref", k)); };
/** Objects appended as an incremental update (§7.5.6): their new bodies, a cross-reference section for them and a
 *  trailer pointing back at the last one. */
function appendUpdate(b: Uint8Array, objs: { num: number; body: Uint8Array }[], size: number, root: string, info?: string): Uint8Array {
  const parts: Uint8Array[] = [b, latin("\n")], offs: [number, number][] = [];
  let pos = b.length + 1;
  for (const o of objs) { const head = latin(`${o.num} 0 obj\n`), tail = latin("\nendobj\n"); offs.push([o.num, pos]); parts.push(head, o.body, tail); pos += head.length + o.body.length + tail.length; }
  const xref = pos, sorted = [...offs].sort((a, c) => a[0] - c[0]);
  const lines = sorted.map(([n, off]) => `${n} 1\n${String(off).padStart(10, "0")} 00000 n \n`).join("");
  parts.push(latin(`xref\n${lines}trailer\n<< /Size ${size} /Root ${root}${info ? ` /Info ${info}` : ""} /Prev ${startxrefOf(b)} >>\nstartxref\n${xref}\n%%EOF\n`));
  return cat(...parts);
}
const streamObj = (body: string, dict = "") => latin(`<< /Length ${body.length}${dict} >>\nstream\n${body}\nendstream`);

/** A linearized file (Annex F): the linearization dictionary first, the first page's cross-reference section at the top
 *  with the rest at the end, a hint stream; laid out twice so every offset and /L are exact. */
async function linearized(): Promise<Uint8Array> {
  const doc = await build({ form: "none" }), plain = await PDFDocument.load(await doc.save({ useObjectStreams: false }), { updateMetadata: false }), ctx = plain.context;
  const objs = [...ctx.enumerateIndirectObjects()].sort((a, c) => a[0].objectNumber - c[0].objectNumber);
  const page1 = plain.getPage(0).ref.objectNumber, root = (ctx.trailerInfo.Root as PDFRef).objectNumber, max = objs[objs.length - 1][0].objectNumber;
  const body = (o: PDFObject) => { if (o instanceof PDFRawStream) { const d = o.dict.clone(ctx); d.set(N("Length"), PDFNumber.of(o.contents.length)); return cat(latin(`${d.toString()}\nstream\n`), o.contents, latin("\nendstream")); } return latin(o.toString()); };
  const lin = max + 1, hint = max + 2, firstPage = new Set([root, page1, ...pageDeps(plain, 0)]);
  const first = objs.filter(([r]) => firstPage.has(r.objectNumber)), rest = objs.filter(([r]) => !firstPage.has(r.objectNumber));
  const hintBody = streamObj("\0".repeat(32), " /S 16");
  let L = 0, prev = 0;
  for (let round = 0; round < 3; round++) {
    const head = latin("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n"), offs = new Map<number, number>(), parts: Uint8Array[] = [head];
    let pos = head.length;
    const put = (num: number, b: Uint8Array) => { const h = latin(`${num} 0 obj\n`), t = latin("\nendobj\n"); offs.set(num, pos); parts.push(h, b, t); pos += h.length + b.length + t.length; };
    const linDict = latin(`<< /Linearized 1 /L ${String(L).padStart(10, "0")} /H [ ${String(0).padStart(10, "0")} 32 ] /O ${page1} /E ${String(0).padStart(10, "0")} /N ${plain.getPageCount()} /T ${String(prev).padStart(10, "0")} >>`);
    put(lin, linDict);
    const firstXref = pos, firstNums = [lin, ...first.map(([r]) => r.objectNumber), hint];
    // the first-page section lists the linearization dictionary, the first page's objects and the hint stream
    const xrefA = latin(`xref\n${lin} 3\n`); void xrefA;
    const sectionA = (o: Map<number, number>) => latin(`xref\n${firstNums.map((n) => `${n} 1\n${String(o.get(n) ?? 0).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${hint + 1} /Root ${root} 0 R /Prev ${String(prev).padStart(10, "0")} >>\nstartxref\n0\n%%EOF\n`);
    const aLen = sectionA(new Map()).length;
    parts.push(new Uint8Array(aLen)); const aAt = parts.length - 1; pos += aLen;
    for (const [r, o] of first) put(r.objectNumber, body(o));
    put(hint, hintBody);
    for (const [r, o] of rest) put(r.objectNumber, body(o));
    prev = pos;
    const nums = rest.map(([r]) => r.objectNumber);
    const main = latin(`xref\n0 1\n0000000000 65535 f \n${nums.map((n) => `${n} 1\n${String(offs.get(n)).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${hint + 1} >>\nstartxref\n${firstXref}\n%%EOF\n`);
    parts[aAt] = sectionA(offs);
    parts.push(main); pos += main.length;
    L = pos;
    if (round === 2) return cat(...parts);
  }
  throw new Error("unreachable");
}
/** The objects page `i` needs to be drawn: its content streams and resources, at any depth. */
function pageDeps(doc: PDFDocument, i: number): number[] {
  const out = new Set<number>(), ctx = doc.context;
  const walk = (o: PDFObject | undefined, depth: number): void => {
    if (!o || depth > 20) return;
    if (o instanceof PDFRef) { if (out.has(o.objectNumber)) return; out.add(o.objectNumber); walk(ctx.lookup(o), depth + 1); return; }
    if (o instanceof PDFArray) { for (const x of o.asArray()) walk(x, depth + 1); return; }
    const d = o instanceof PDFRawStream ? o.dict : o instanceof PDFDict ? o : null;
    if (d) for (const [k, v] of d.entries()) if (!["Parent", "P"].includes(k.decodeText())) walk(v, depth + 1);
  };
  const p = doc.getPage(i).node;
  walk(p.get(N("Contents")), 0); walk(p.get(N("Resources")), 0);
  return [...out];
}

// ── encryption (the standard security handler) ───────────
const PAD = Buffer.from("28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A", "hex");
const md5 = (...b: Uint8Array[]) => createHash("md5").update(Buffer.concat(b)).digest();
function rc4(key: Uint8Array, data: Uint8Array): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i), out = Buffer.alloc(data.length);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  for (let k = 0, i = 0, j = 0; k < data.length; k++) { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; out[k] = data[k] ^ s[(s[i] + s[j]) & 255]; }
  return out;
}
const padded = (pw: string) => Buffer.concat([Buffer.from(pw, "latin1"), PAD]).subarray(0, 32);
const xorKey = (k: Uint8Array, i: number) => Buffer.from(Array.from(k, (b) => b ^ i));
const le32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const aes = (alg: string, key: Uint8Array, iv: Uint8Array | null, data: Uint8Array, pad: boolean) => { const c = createCipheriv(alg, key, iv); c.setAutoPadding(pad); return Buffer.concat([c.update(data), c.final()]); };
/** ISO 32000-2 algorithm 2.B: the hash a revision 6 handler checks a password with. */
export function hash2B(pw: Buffer, salt: Buffer, udata: Buffer): Buffer {
  let k = createHash("sha256").update(Buffer.concat([pw, salt, udata])).digest(), e = Buffer.alloc(0), i = 0;
  while (i < 64 || e[e.length - 1] > i - 32) {
    const k1 = Buffer.concat(Array.from({ length: 64 }, () => Buffer.concat([pw, k, udata])));
    e = aes("aes-128-cbc", k.subarray(0, 16), k.subarray(16, 32), k1, false);
    let sum = 0; for (let j = 0; j < 16; j++) sum += e[j];
    k = createHash(["sha256", "sha384", "sha512"][sum % 3]).update(e).digest();
    i++;
  }
  return k.subarray(0, 32);
}
export type Cipher = "rc4-40" | "rc4-128" | "aes-128" | "aes-256";
/** The document encrypted (every string and stream of every object but the Encrypt dictionary), as `cipher` with these
 *  passwords and permissions `P` (§7.6.3.2 Table 22). */
async function encrypted(b: Uint8Array, cipher: Cipher, user: string, owner: string, P = -1852): Promise<Uint8Array> {
  const doc = await PDFDocument.load(b, { updateMetadata: false }), ctx = doc.context, id0 = randomBytes(16);
  let fileKey: Buffer, dict: Record<string, unknown>;
  const hex = (x: Uint8Array) => PDFHexString.of(Buffer.from(x).toString("hex"));
  if (cipher === "aes-256") {
    fileKey = randomBytes(32);
    const up = Buffer.from(user, "utf8").subarray(0, 127), op = Buffer.from(owner, "utf8").subarray(0, 127), vs = randomBytes(8), ks = randomBytes(8), ovs = randomBytes(8), oks = randomBytes(8);
    const U = Buffer.concat([hash2B(up, vs, Buffer.alloc(0)), vs, ks]), UE = aes("aes-256-cbc", hash2B(up, ks, Buffer.alloc(0)), Buffer.alloc(16), fileKey, false);
    const O = Buffer.concat([hash2B(op, ovs, U), ovs, oks]), OE = aes("aes-256-cbc", hash2B(op, oks, U), Buffer.alloc(16), fileKey, false);
    const perms = aes("aes-256-ecb", fileKey, null, Buffer.concat([le32(P), Buffer.from([255, 255, 255, 255]), Buffer.from("Tadb", "latin1"), randomBytes(4)]), false);
    dict = { Filter: "Standard", V: 5, R: 6, Length: 256, CF: ctx.obj({ StdCF: ctx.obj({ CFM: "AESV3", AuthEvent: "DocOpen", Length: 32 }) }), StmF: "StdCF", StrF: "StdCF", O: hex(O), U: hex(U), OE: hex(OE), UE: hex(UE), P, Perms: hex(perms) };
  } else {
    const n = cipher === "rc4-40" ? 5 : 16, R = cipher === "rc4-40" ? 2 : cipher === "rc4-128" ? 3 : 4;
    let ok = md5(padded(owner)); if (R >= 3) for (let k = 0; k < 50; k++) ok = md5(ok.subarray(0, n)); ok = ok.subarray(0, n);
    let O = rc4(ok, padded(user)); if (R >= 3) for (let k = 1; k <= 19; k++) O = rc4(xorKey(ok, k), O);
    let h = md5(padded(user), O, le32(P), id0); if (R >= 3) for (let k = 0; k < 50; k++) h = md5(h.subarray(0, n));
    fileKey = h.subarray(0, n);
    let U: Buffer;
    if (R === 2) U = rc4(fileKey, PAD);
    else { let x = rc4(fileKey, md5(PAD, id0)); for (let k = 1; k <= 19; k++) x = rc4(xorKey(fileKey, k), x); U = Buffer.concat([x, Buffer.alloc(16)]); }
    dict = { Filter: "Standard", V: R === 2 ? 1 : R === 3 ? 2 : 4, R, ...(R > 2 ? { Length: n * 8 } : {}), O: hex(O), U: hex(U), P,
      ...(R === 4 ? { CF: ctx.obj({ StdCF: ctx.obj({ CFM: "AESV2", AuthEvent: "DocOpen", Length: 16 }) }), StmF: "StdCF", StrF: "StdCF" } : {}) };
  }
  const objKey = (num: number, gen: number) => cipher === "aes-256" ? fileKey : md5(fileKey, Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]), cipher === "aes-128" ? Buffer.from("sAlT", "latin1") : Buffer.alloc(0)).subarray(0, Math.min(fileKey.length + 5, 16));
  const enc = (num: number, gen: number, data: Uint8Array) => {
    const k = objKey(num, gen);
    if (cipher.startsWith("rc4")) return rc4(k, data);
    const iv = randomBytes(16);
    return Buffer.concat([iv, aes(cipher === "aes-256" ? "aes-256-cbc" : "aes-128-cbc", k, iv, data, true)]);
  };
  // (dictionaries and arrays changed in place: pdf-lib's page tree objects must stay what they are)
  const tx = (o: PDFObject, num: number, gen: number): PDFObject => {
    if (o instanceof PDFString || o instanceof PDFHexString) return hex(enc(num, gen, o.asBytes()));
    if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) o.set(i, tx(o.get(i), num, gen)); return o; }
    if (o instanceof PDFRawStream) { tx(o.dict, num, gen); const c = enc(num, gen, o.contents); o.dict.set(N("Length"), PDFNumber.of(c.length)); return PDFRawStream.of(o.dict, c); }
    if (o instanceof PDFDict) { for (const [k, v] of o.entries()) o.set(k, tx(v, num, gen)); return o; }
    return o;
  };
  for (const [ref, o] of [...ctx.enumerateIndirectObjects()]) { const t = tx(o, ref.objectNumber, ref.generationNumber); if (t !== o) ctx.assign(ref, t); }
  ctx.trailerInfo.Encrypt = ctx.register(ctx.obj(dict as never));
  ctx.trailerInfo.ID = ctx.obj([hex(id0), hex(id0)]);
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

// ── the corpus ───────────────────────────────────────────
export async function corpus(): Promise<CorpusFile[]> {
  const out: CorpusFile[] = [], two = 2;
  const add = (f: Omit<CorpusFile, "form" | "pages"> & { form?: CorpusFile["form"]; pages?: number }) => out.push({ form: FORM, pages: two, ...f } as CorpusFile);
  const plain = await saved(await build());
  add({ name: "plain", bytes: plain, notes: "a classic cross-reference table" });
  add({ name: "xref-stream", bytes: await saved(await build(), true), notes: "object streams and a cross-reference stream" });
  // structure a reader has to repair
  const h = text(plain).indexOf("1 0 obj");
  add({ name: "offsets-wrong", bytes: cat(plain.subarray(0, h), latin(`%${"x".repeat(60)}\n`), plain.subarray(h)), notes: "every offset in the table and startxref off by 62 bytes" });
  add({ name: "no-startxref", bytes: swap(plain, /startxref\s+\d+\s+/, ""), notes: "no startxref before %%EOF" });
  add({ name: "no-xref", bytes: (() => { const s = text(plain), k = s.lastIndexOf("xref\n0 "); return cat(plain.subarray(0, k), latin("%%EOF\n")); })(), notes: "no cross-reference table, trailer or startxref at all" });
  add({ name: "length-wrong", bytes: (() => {
    const m = [...text(plain).matchAll(/\/Length (\d+)/g)].slice(0, 2), parts: Uint8Array[] = [];
    let from = 0;
    m.forEach((x, k) => { parts.push(plain.subarray(from, x.index!), latin(`/Length ${k === 0 ? Math.max(1, Number(x[1]) - 9) : Number(x[1]) + 40}`)); from = x.index! + x[0].length; });
    parts.push(plain.subarray(from));
    return cat(...parts);
  })(), notes: "one stream's /Length too short, another's too long" });
  add({ name: "stream-garbage", bytes: swap(plain, "endstream", "endstream\r\n\x00\x01 stray bytes \xff\xfe after the stream\r\n"), notes: "garbage between a stream's endstream and its endobj" });
  add({ name: "garbage", bytes: cat(swap(plain, "endobj", "endobj\n@@ not PDF \x00\x01\x02 garbage @@"), latin(`\n<html><body>${"appended by a mail gateway ".repeat(20)}</body></html>\n`)), notes: "garbage between two objects and after %%EOF" });
  // three revisions: words added to page 1, then the text field changed
  out.push({ ...(await revisions(plain)), form: FORM, pages: two });
  out.push({ name: "linearized", bytes: await linearized(), form: null, pages: two, notes: "linearized: the first page's objects and cross-reference section first, a hint stream" });
  // encryption, owner password only, then a user password
  const ciphers: Cipher[] = ["rc4-40", "rc4-128", "aes-128", "aes-256"];
  for (const c of ciphers) add({ name: `enc-${c}`, bytes: await encrypted(plain, c, "", "owner-secret"), owner: "owner-secret", notes: `${c}, an empty user password and an owner password (printing only)` });
  add({ name: "enc-aes-256-user", bytes: await encrypted(plain, "aes-256", "open-sesame", "owner-secret"), user: "open-sesame", owner: "owner-secret", notes: "AES-256 with a user password" });
  // content
  add({ name: "type0-cid", bytes: await saved(await build({ font: "type0" })), notes: "a Type0 / CIDFontType2 font, Identity-H, ToUnicode" });
  add({ name: "type3", bytes: await saved(await build({ font: "type3" })), notes: "a Type 3 font" });
  add({ name: "inherited", bytes: await saved(await build({ inherit: true })), notes: "resources, media box and rotation (90) inherited from the page tree" });
  out.push({ name: "rotated", bytes: await saved(await build({ pages: [{ rotate: 90 }, { rotate: 180 }, { rotate: 270 }] })), form: FORM, pages: 3, notes: "pages turned 90, 180 and 270" });
  add({ name: "userunit", bytes: await saved(await build({ pages: [{ userUnit: 2 }, {}] })), notes: "a page with /UserUnit 2" });
  add({ name: "huge", bytes: await saved(await build({ pages: [{ size: [0, 0, 14400, 14400] }, { size: [-300, -400, 300, 400] }] })), notes: "a 200-inch media box, and one with a negative origin" });
  // forms
  add({ name: "xfa", bytes: await saved(await build({ form: "xfa" })), form: { ...FORM, check: "form1[0].#subform[0].Agree", text: "form1[0].#subform[0].Name", radio: "form1[0].#subform[0].Pick" }, notes: "a static XFA form beside its fields" });
  add({ name: "no-appearances", bytes: await saved(await build({ form: "noap" })), notes: "fields with no appearance streams, NeedAppearances on" });
  add({ name: "odd-states", bytes: await saved(await build({ form: "odd" })), form: { ...FORM, on: "Oui", second: "Choice B" }, notes: "a check box whose on state is /Oui, radio states with spaces, export values in /Opt" });
  return out;
}

/** Three revisions of `plain` as incremental updates: words added to page 1, then the text field's value changed. */
async function revisions(plain: Uint8Array): Promise<Omit<CorpusFile, "form" | "pages">> {
  const doc = await PDFDocument.load(plain, { updateMetadata: false }), ctx = doc.context, root = (ctx.trailerInfo.Root as PDFRef).toString();
  const size = ctx.largestObjectNumber + 1, page = doc.getPage(0), pnum = page.ref.objectNumber;
  // revision 2: a new content stream drawn after the page's own
  const content = page.node.get(N("Contents")), extra = size, d2 = page.node.clone(ctx);
  d2.set(N("Contents"), ctx.obj([...(content instanceof PDFArray ? content.asArray() : [content!]), PDFRef.of(extra)]));
  let b = appendUpdate(plain, [{ num: extra, body: streamObj("BT /F1 0 Tf ET 0 0 1 rg 50 600 200 6 re f") }, { num: pnum, body: latin(d2.toString()) }], size + 1, root);
  // revision 3: the text field's value changed, and not its appearance (a stale appearance: every save draws it again)
  const d3 = await PDFDocument.load(b, { updateMetadata: false }), field = d3.getForm().getTextField("Name");
  const fnum = d3.context.getObjectRef(field.acroField.dict)!.objectNumber, fd = field.acroField.dict.clone(d3.context);
  fd.set(N("V"), PDFString.of("Revision three"));
  b = appendUpdate(b, [{ num: fnum, body: latin(fd.toString()) }], size + 1, root);
  return { name: "incremental", bytes: b, notes: "three revisions: incremental updates with /Prev chains, the last one a field's value without its appearance" };
}

/** The trailer of the last revision (for the tests' own checks). */
export const lastTrailer = trailerOf;
export { appendUpdate, streamObj };
