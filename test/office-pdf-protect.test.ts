// A password-protected copy (gap list #6): AES-256, the Standard security handler's revision 6 (ISO 32000-2 §7.6.4),
// with an open password, a permissions password and what the copy may be used for. Only ever a new copy; a signed PDF
// is refused. Each copy is checked three ways: its Encrypt dictionary against the spec, worked out here independently
// (Algorithm 2.B's hash for both passwords, the file key from UE and OE alike, /Perms decrypted to the same /P, a
// stream decrypted with that key), and opened by three readers with each password: ours (pdf-lib), pdf.js and, with
// BWOS_PDFKIT=1, PDFKit (Preview's engine), each saying what the copy allows.
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-protect-`);
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createHash, sign } from "node:crypto";
import { inflateSync } from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, StandardFonts } from "@cantoo/pdf-lib";
import { ALL_RIGHTS, inspect, preparePassword, protectCopy, type CopyRights } from "../src/office/pdf/ops.ts";
import { composedLetters, passwordChanged } from "../src/office/pdf/model.ts";
import { encryptDocument, makeEncryption, readPlain } from "../src/office/pdf/encrypt.ts";
import { hash2B } from "./office-pdf-corpus.ts";
import { PDFKIT_ON, pdfkit } from "./office-pdf-readers.ts";
import { issue } from "./office-cac-helpers.ts";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const N = (s: string) => PDFName.of(s);
/** A plain two-page file with words on its first page and a text field. */
async function plain() {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), font = await doc.embedFont(StandardFonts.Helvetica);
  p.drawText("Quarterly report", { x: 40, y: 340, size: 18, font });
  doc.addPage([400, 400]).drawText("Page two", { x: 40, y: 340, size: 18, font });
  doc.getForm().createTextField("Name").addToPage(p, { x: 40, y: 200, width: 200, height: 20 });
  return doc.save();
}
/** The /P a copy's rights stand for (ISO 32000-2 Table 22): bits 1-2 clear, 7-8 and 13-32 set, then each right's bit;
 *  accessibility (bit 10) always set. */
function expectedP(r: CopyRights) {
  let p = 0xfffff0c0 | 512;
  if (r.print !== "none") p |= 4;
  if (r.print === "high") p |= 2048;
  if (r.edit) p |= 8;
  if (r.copy) p |= 16;
  if (r.comment) p |= 32;
  if (r.fill) p |= 256;
  if (r.assemble) p |= 1024;
  return p | 0;
}
const decrypt = (alg: string, key: Buffer, iv: Buffer | null, data: Buffer, pad = false) => { const d = createDecipheriv(alg, key, iv); d.setAutoPadding(pad); return Buffer.concat([d.update(data), d.final()]); };
/** The copy's Encrypt dictionary held to ISO 32000-2 §7.6.4 (revision 6), worked out independently: both passwords
 *  checked by Algorithm 2.A (the 2.B hash), the file key from UE and from OE alike, /Perms decrypted to /P with
 *  "adb" and EncryptMetadata, and the first page's content decrypted with the key to what it draws. */
async function checkR6(bytes: Uint8Array, user: string, owner: string | null, P: number) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true } as never), ctx = doc.context;
  const enc = ctx.lookup(ctx.trailerInfo.Encrypt as PDFRef) as PDFDict, num = (k: string) => (enc.lookup(N(k)) as PDFNumber).asNumber();
  const raw = (k: string) => Buffer.from((enc.lookup(N(k)) as PDFString | PDFHexString).asBytes());
  assert.deepEqual([enc.get(N("Filter"))?.toString(), num("V"), num("R"), num("Length"), num("P")], ["/Standard", 5, 6, 256, P]);
  const cf = enc.lookup(N("CF"), PDFDict).lookup(N("StdCF"), PDFDict);
  assert.deepEqual([cf.get(N("CFM"))?.toString(), enc.get(N("StmF"))?.toString(), enc.get(N("StrF"))?.toString()], ["/AESV3", "/StdCF", "/StdCF"]);
  const U = raw("U"), O = raw("O"), UE = raw("UE"), OE = raw("OE"), perms = raw("Perms");
  assert.deepEqual([U.length, O.length, UE.length, OE.length, perms.length], [48, 48, 32, 32, 16]);
  const up = Buffer.from(user, "utf8");
  assert.deepEqual(hash2B(up, U.subarray(32, 40), Buffer.alloc(0)), U.subarray(0, 32), "the open password checks against /U");
  const key = decrypt("aes-256-cbc", hash2B(up, U.subarray(40, 48), Buffer.alloc(0)), Buffer.alloc(16), UE);
  if (owner !== null) {
    const op = Buffer.from(owner, "utf8");
    assert.deepEqual(hash2B(op, O.subarray(32, 40), U), O.subarray(0, 32), "the permissions password checks against /O");
    assert.deepEqual(decrypt("aes-256-cbc", hash2B(op, O.subarray(40, 48), U), Buffer.alloc(16), OE), key, "the same file key from /OE");
  }
  const pm = decrypt("aes-256-ecb", key, null, perms);
  assert.equal(pm.readInt32LE(0), P, "/Perms holds /P");
  assert.deepEqual([pm.readUInt32LE(4), String.fromCharCode(pm[8]), pm.toString("latin1", 9, 12)], [0xffffffff, enc.get(N("EncryptMetadata"))?.toString() === "false" ? "F" : "T", "adb"]);
  // the first page's content, decrypted with the key: what it draws
  const page = doc.getPage(0).node, c = page.get(N("Contents")), first = c instanceof PDFArray ? c.get(0) : c, s = ctx.lookup(first as PDFRef) as PDFRawStream;
  const body = decrypt("aes-256-cbc", key, Buffer.from(s.contents.subarray(0, 16)), Buffer.from(s.contents.subarray(16)), true);
  const text = s.dict.get(N("Filter"))?.toString() === "/FlateDecode" ? inflateSync(body).toString("latin1") : body.toString("latin1");
  assert.match(text, /Tj|TJ/, "the content decrypts to drawing operators");
}
/** pdf.js with a password: the words of each page and what it allows (its /P bits that are set). */
async function pdfjs(bytes: Uint8Array, password?: string) {
  const task = getDocument({ data: new Uint8Array(bytes), password, verbosity: 0 });
  try {
    const pdf = await task.promise, words: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) words.push((await (await pdf.getPage(i)).getTextContent()).items.map((x: any) => x.str).join(""));
    const perms = await pdf.getPermissions();
    return { words, perms: perms ? [...perms].sort((a, b) => a - b) : null };
  } finally { await task.destroy(); }
}
const bitsOf = (P: number) => [4, 8, 16, 32, 256, 512, 1024, 2048].filter((b) => P & b);
const tight: CopyRights = { print: "low", copy: false, edit: false, comment: true, fill: true, assemble: false };

test("a protected copy with an open password, a permissions password and restrictions: AES-256 revision 6 as the spec has it, opened by each reader with each password, the restrictions read back", async () => {
  const src = await plain();
  const out = await protectCopy(src, { pages: null, objects: [], form: { Name: "Ada Quill" } } as never, { open: "open-sesame", owner: "the-boss", rights: tight });
  assert.equal(Buffer.from(out).toString("latin1", 0, 8), "%PDF-1.7");
  await checkR6(out, "open-sesame", "the-boss", expectedP(tight));
  const ext = (await PDFDocument.load(out, { password: "open-sesame" } as never)).catalog.lookup(N("Extensions"), PDFDict).lookup(N("ADBE"), PDFDict);
  assert.deepEqual([ext.get(N("BaseVersion"))?.toString(), (ext.lookup(N("ExtensionLevel")) as PDFNumber).asNumber()], ["/1.7", 8], "Adobe's extension level 8 to 1.7 says AES-256 revision 6");
  // ours
  await assert.rejects(inspect(out), { message: "This PDF needs a password." });
  await assert.rejects(inspect(out, "wrong"), { message: "That password didn't open it." });
  const info = await inspect(out, "open-sesame");
  assert.deepEqual([info.pages.length, info.fields.find((f) => f.name === "Name")?.value], [2, "Ada Quill"]);
  assert.equal((await inspect(out, "the-boss")).pages.length, 2, "the permissions password opens it too");
  // pdf.js
  await assert.rejects(pdfjs(out), /No password given/);
  await assert.rejects(pdfjs(out, "wrong"), /Incorrect Password/);
  const seen = await pdfjs(out, "open-sesame");
  assert.deepEqual(seen.words, ["Quarterly report", "Page two"]);
  assert.deepEqual(seen.perms, bitsOf(expectedP(tight)), "what the copy allows: print (low quality), comments, filling in, accessibility");
  assert.deepEqual((await pdfjs(out, "the-boss")).words, ["Quarterly report", "Page two"]);
  if (PDFKIT_ON) {
    assert.equal(pdfkit(out).locked, true, "PDFKit: locked without a password");
    const u = pdfkit(out, { password: "open-sesame" }), o = pdfkit(out, { password: "the-boss" });
    assert.deepEqual([u.opened, u.locked, u.pageCount, u.access], [true, false, 2, "user"]);
    // (PDFKit's "changes" is true whenever anything that changes the file is allowed: editing, comments, filling in
    // or pages; its printing, whatever the quality)
    assert.deepEqual(u.allows, { printing: true, copying: false, changes: true, assembly: false, commenting: true, formFilling: true, accessibility: true });
    assert.deepEqual([o.access, o.allows?.copying, o.allows?.changes], ["owner", true, true], "PDFKit: the permissions password lifts the restrictions");
  }
});

test("an open password alone (nothing restricted) and restrictions alone (it opens without a password): each as the spec has it in every reader", async () => {
  const src = await plain();
  const openOnly = await protectCopy(src, null, { open: "just-open", rights: ALL_RIGHTS });
  await checkR6(openOnly, "just-open", "just-open", expectedP(ALL_RIGHTS));
  assert.deepEqual((await pdfjs(openOnly, "just-open")).perms, bitsOf(expectedP(ALL_RIGHTS)));
  // comments allowed take filling in with them (ISO 32000-1 Table 22, bit 6)
  const commentsOnly = await protectCopy(src, null, { open: "", owner: "boss", rights: { print: "high", copy: true, edit: false, comment: true, fill: false, assemble: true } });
  await checkR6(commentsOnly, "", "boss", expectedP({ print: "high", copy: true, edit: false, comment: true, fill: true, assemble: true }));
  const rights: CopyRights = { print: "none", copy: false, edit: false, comment: false, fill: false, assemble: false };
  const locked = await protectCopy(src, null, { open: "", rights });
  await checkR6(locked, "", null, expectedP(rights)); // (its permissions password is one nobody knows)
  const seen = await pdfjs(locked);
  assert.deepEqual([seen.words, seen.perms], [["Quarterly report", "Page two"], [512]], "opens with no password; nothing allowed but accessibility");
  assert.equal((await inspect(locked)).pages.length, 2);
  if (PDFKIT_ON) { const k = pdfkit(locked); assert.deepEqual([k.opened, k.locked, k.allows?.printing, k.allows?.copying], [true, false, false, false]); }
});

test("a password in another alphabet is prepared as the spec says (SASLprep: NFKC, other spaces made spaces), so the same letters typed either way open it; PDFKit opens other scripts but not a letter with an accent written as one character, which the dialog refuses unless asked", async () => {
  const src = await plain(), decomposed = "pa\u0308sswo\u0308rd\u00a0zw\u00f6lf"; // (ä and ö as a letter and a combining mark; a no-break space)
  const out = await protectCopy(src, null, { open: decomposed, rights: ALL_RIGHTS });
  const typed = "p\u00e4ssw\u00f6rd zw\u00f6lf";
  assert.equal(preparePassword(decomposed, "x"), typed);
  await checkR6(out, typed, typed, expectedP(ALL_RIGHTS));
  assert.deepEqual((await pdfjs(out, typed)).words, ["Quarterly report", "Page two"]);
  assert.equal((await inspect(out, typed)).pages.length, 2);
  const others = "\u043f\u0430\u0440\u043e\u043b\u044c \u65e5\u672c \u20ac \u0142"; // (Cyrillic, Japanese, the euro sign, ł: no letter in them has a spelt-out form)
  assert.deepEqual([composedLetters(typed), composedLetters(decomposed), composedLetters(others), composedLetters("plain-123")], [true, true, false, false]);
  if (PDFKIT_ON) assert.equal(pdfkit(out, { password: typed }).locked, true, "PDFKit (Preview) doesn't open it: a known difference of Apple's, which the dialog refuses unless asked");
  const other = await protectCopy(src, null, { open: others, rights: ALL_RIGHTS });
  await checkR6(other, others, others, expectedP(ALL_RIGHTS));
  assert.deepEqual((await pdfjs(other, others)).words, ["Quarterly report", "Page two"]);
  if (PDFKIT_ON) assert.equal(pdfkit(other, { password: others }).locked, false, "other scripts open in PDFKit too");
});

test("refused, nothing written: a signed PDF, nothing to protect, the same password for both while something is restricted, one too long, one with a control character", async () => {
  const src = await plain();
  const { signPdfAs } = await import("../server/office-sign.ts"), me = issue("PROTECT.TEST");
  const signed = await signPdfAs({ chain: [me.cert], kind: "rsa", sign: async (a: Buffer) => sign("sha256", a, me.key) }, Buffer.from(src), { page: 0, rect: [40, 40, 150, 40], reason: "", location: "" });
  await assert.rejects(protectCopy(signed, null, { open: "x", rights: ALL_RIGHTS }), { code: 409, message: /digitally signed\. A password-protected copy is written whole, which breaks its signatures/ });
  await assert.rejects(protectCopy(src, null, { open: "", rights: ALL_RIGHTS }), /wouldn't be protected at all/);
  await assert.rejects(protectCopy(src, null, { open: "same", owner: "same", rights: tight }), /has to differ from the open password/);
  await assert.rejects(protectCopy(src, null, { open: "a".repeat(128), rights: ALL_RIGHTS }), /at most 127 bytes/);
  await assert.rejects(protectCopy(src, null, { open: "tab\there", rights: ALL_RIGHTS }), /a character a PDF password can't hold/);
  assert.equal((await protectCopy(src, null, { open: "a".repeat(127), rights: ALL_RIGHTS })).length > 0, true, "127 bytes is the most, and it's taken");
  // what else SASLprep refuses (RFC 4013 §2.3, §2.4): private use past the first plane, a direction mark, letters
  // written right to left mixed with others; letters written right to left on their own are taken
  for (const bad of ["x\u{F0000}", "a\u200eb", "abc\u05d0\u05d1"]) assert.throws(() => preparePassword(bad, "open password"), { code: 400 }, JSON.stringify(bad));
  assert.equal(preparePassword("\u05e1\u05d5\u05d3", "open password"), "\u05e1\u05d5\u05d3");
});

// ── Codex's review of #6 ──
test("Codex 1: a password that preparation leaves empty (a soft hyphen alone, a zero-width joiner) is refused, the open one and the permissions one, never taken as no password", async () => {
  const src = await plain();
  await assert.rejects(protectCopy(src, null, { open: "­", rights: ALL_RIGHTS }), { code: 400, message: /open password is made only of characters a PDF password leaves out/ });
  await assert.rejects(protectCopy(src, null, { open: "", owner: "‍", rights: { ...ALL_RIGHTS, copy: false } }), { code: 400, message: /permissions password is made only of characters/ });
  await assert.rejects(protectCopy(src, null, { open: "­", rights: { ...ALL_RIGHTS, copy: false } }), { code: 400 }, "the restrictions path too");
});

test("Codex 3: a password preparation changes (wide letters, other spaces, joiners) or with an accented letter written as one character is what the dialog refuses unless asked; one it can't prepare at all says why", () => {
  assert.deepEqual(["Ｐａｓｓ123", "pass word", "pa​ss", "päss", "Pass123", "пароль", "tab\there"].map(passwordChanged), [true, true, true, true, false, false, null]);
});

/** A form full of words in every place a PDF keeps them: the document's properties, a page label's prefix, bookmarks,
 *  named destinations, field names and values, a comment's words and author, and the page's own text. */
async function wordy() {
  const doc = await PDFDocument.create(), ctx = doc.context, p1 = doc.addPage([400, 400]), p2 = doc.addPage([400, 400]), font = await doc.embedFont(StandardFonts.Helvetica);
  p1.drawText("Alpha body words", { x: 40, y: 340, size: 16, font }); p2.drawText("Bravo body words", { x: 40, y: 340, size: 16, font });
  doc.setTitle("Charlie title"); doc.setAuthor("Delta author"); doc.setSubject("Echo subject"); doc.setKeywords(["Foxtrot", "keyword"]);
  const f = doc.getForm().createTextField("Golf field"); f.addToPage(p1, { x: 40, y: 200, width: 200, height: 20 }); f.setText("Hotel value");
  const c = doc.getForm().createCheckBox("India box"); c.addToPage(p1, { x: 40, y: 160, width: 14, height: 14 }); c.check();
  doc.catalog.set(N("PageLabels"), ctx.obj({ Nums: [0, ctx.obj({ S: "D", P: PDFString.of("Juliet-") }), 1, ctx.obj({ S: "r", P: PDFHexString.fromText("Kilo-") })] }));
  doc.catalog.set(N("Names"), ctx.obj({ Dests: ctx.obj({ Names: [PDFString.of("Lima"), ctx.obj([p2.ref, "Fit"])] }) }));
  const note = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [300, 300, 320, 320], Contents: PDFHexString.fromText("Mike comment"), T: PDFString.of("November author"), NM: PDFString.of("Oscar-id") }));
  p2.node.set(N("Annots"), ctx.obj([note]));
  const root = ctx.nextRef(), a = ctx.nextRef(), b = ctx.nextRef();
  ctx.assign(a, ctx.obj({ Title: PDFString.of("Papa bookmark"), Parent: root, Next: b, Dest: [p1.ref, "Fit"] }));
  ctx.assign(b, ctx.obj({ Title: PDFHexString.fromText("Quebec bookmark"), Parent: root, Prev: a, A: ctx.obj({ S: "URI", URI: PDFString.of("https://romeo.example/") }) }));
  ctx.assign(root, ctx.obj({ Type: "Outlines", First: a, Last: b, Count: 2 }));
  doc.catalog.set(N("Outlines"), root);
  return doc.save({ useObjectStreams: true });
}
const WORDS = ["Alpha body", "Bravo body", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet", "Kilo", "Lima", "Mike", "November", "Oscar", "Papa", "Quebec", "romeo"];
/** What pdf.js reads of a file: each page's words and label, its comments and fields, the bookmarks, named
 *  destinations and the document's properties. */
async function readAll(bytes: Uint8Array, password?: string) {
  const task = getDocument({ data: new Uint8Array(bytes), password, verbosity: 0 });
  try {
    const pdf = await task.promise, pages: unknown[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const pg = await pdf.getPage(i);
      pages.push({ words: (await pg.getTextContent()).items.map((x: any) => x.str).join(""), annots: (await pg.getAnnotations()).map((a: any) => [a.subtype, a.fieldName ?? null, a.fieldValue ?? null, a.contentsObj?.str ?? null, a.titleObj?.str ?? null, a.url ?? null]) });
    }
    const info = (await pdf.getMetadata()).info as Record<string, unknown>, outline = await pdf.getOutline();
    return { pages, labels: await pdf.getPageLabels(), dests: Object.keys(await pdf.getDestinations()), outline: outline?.map((o: any) => [o.title, o.url ?? null]), info: [info.Title, info.Author, info.Subject, info.Keywords] };
  } finally { await task.destroy(); }
}

test("Codex 2: every string in the file is encrypted, wherever it sits (a page label's prefix inside an array inside a direct dictionary too): none of the words is in the file in plain, and each reader, with each password, reads every one as the unprotected file has it", async () => {
  const src = await wordy(), want = await readAll(src);
  assert.deepEqual(want.labels, ["Juliet-1", "Kilo-i"]);
  const out = await protectCopy(src, null, { open: "open-sesame", owner: "the-boss", rights: { ...ALL_RIGHTS, copy: false } }), text = Buffer.from(out).toString("latin1"), utf16 = (w: string) => Buffer.from(`﻿${w}`, "utf16le").swap16().toString("latin1").slice(2);
  for (const w of WORDS) assert.ok(!text.includes(w) && !text.includes(utf16(w)), `"${w}" isn't in the file in plain`);
  for (const pw of ["open-sesame", "the-boss"]) assert.deepEqual(await readAll(out, pw), want, `pdf.js with ${pw}: every word as the unprotected file has it`);
  const mine = await inspect(src), back = await inspect(out, "open-sesame"), shape = (i: typeof mine) => ({ fields: i.fields.map((f) => [f.name, f.value]), comments: i.comments.map((c) => [c.contents, c.author]), labels: i.labels, outline: i.outline.map((o) => o.title) });
  assert.deepEqual(shape(back), shape(mine), "our reader: every word as the unprotected file has it");
  if (PDFKIT_ON) { const k = pdfkit(out, { password: "open-sesame" }); assert.deepEqual([k.locked, k.pages?.map((p) => p.text.includes(p === k.pages![0] ? "Alpha body words" : "Bravo body words"))], [false, [true, true]]); }
});

test("Codex 2: encrypt.ts held to the spec independently: every string of every object and every stream, decrypted with the file key from /UE (the test's own Algorithm 2.B and AES, Node's crypto), is byte for byte what the object held before", async () => {
  const src = await wordy(), doc = await PDFDocument.load(src, { updateMetadata: false } as never);
  // the test's own walk over every string, at any depth
  const strings = (d: PDFDocument) => { const out = new Map<string, Buffer[]>(); for (const [ref, o] of d.context.enumerateIndirectObjects()) { const list: Buffer[] = []; const walk = (x: unknown): void => { if (x instanceof PDFString || x instanceof PDFHexString) list.push(Buffer.from(x.asBytes())); else if (x instanceof PDFDict) for (const [, v] of x.entries()) walk(v); else if (x instanceof PDFArray) for (const v of x.asArray()) walk(v); else if (x instanceof PDFRawStream) walk(x.dict); }; walk(o); out.set(ref.toString(), list); } return out; };
  const streams = (d: PDFDocument) => new Map([...d.context.enumerateIndirectObjects()].filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N("Type"))?.toString() !== "/ObjStm" && o.dict.get(N("Type"))?.toString() !== "/XRef").map(([r, o]) => [r.toString(), Buffer.from((o as PDFRawStream).contents)]));
  const before = strings(doc), beforeStreams = streams(doc);
  assert.ok([...before.values()].flat().some((b) => b.toString("latin1") === "Juliet-"), "the nested prefix is among them");
  await encryptDocument(doc, await makeEncryption(Buffer.from("pw"), Buffer.from("own"), -4), true);
  const raw = await PDFDocument.load(await doc.save({ useObjectStreams: false, updateFieldAppearances: false }), { ignoreEncryption: true, updateMetadata: false } as never), ctx = raw.context;
  const enc = ctx.lookup(ctx.trailerInfo.Encrypt as PDFRef) as PDFDict, U = Buffer.from((enc.lookup(N("U")) as PDFHexString).asBytes()), UE = Buffer.from((enc.lookup(N("UE")) as PDFHexString).asBytes());
  const key = decrypt("aes-256-cbc", hash2B(Buffer.from("pw"), U.subarray(40, 48), Buffer.alloc(0)), Buffer.alloc(16), UE);
  const open = (b: Buffer) => b.length === 16 ? Buffer.alloc(0) : decrypt("aes-256-cbc", key, b.subarray(0, 16), b.subarray(16), true);
  const after = strings(raw), afterStreams = streams(raw), encKey = (ctx.trailerInfo.Encrypt as PDFRef).toString();
  for (const [ref, list] of before) {
    if (!beforeStreams.has(ref) && !list.length) continue;
    assert.deepEqual((after.get(ref) ?? []).map(open), list, `object ${ref}'s strings`);
  }
  for (const [ref, body] of beforeStreams) assert.deepEqual(open(afterStreams.get(ref)!), body, `object ${ref}'s stream`);
  assert.deepEqual([...after.keys()].filter((r) => r !== encKey && !before.has(r)), [], "nothing else in the file but the encryption dictionary");
  assert.equal(createHash("sha256").update(key).digest().length, 32);
});

test("Codex 2: the copy's own check before it's handed over reads every string and stream back with each password and compares them with what was written: a string changed after, or a wrong password, is caught", async () => {
  const { readEncrypted } = await import("../src/office/pdf/encrypt.ts");
  const doc = await PDFDocument.load(await wordy(), { updateMetadata: false } as never), before = await readPlain(doc);
  await encryptDocument(doc, await makeEncryption(Buffer.from("pw"), Buffer.from("own"), -4), true);
  const bytes = await doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  const load = () => PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false } as never), same = (a: Uint8Array | null, b: Uint8Array | null) => Buffer.compare(Buffer.from(a ?? []), Buffer.from(b ?? [])) === 0;
  const agrees = (m: NonNullable<Awaited<ReturnType<typeof readEncrypted>>>) => [...before].every(([r, w]) => { const g = m.get(r); return !!g && !g.bad && g.strings.length === w.strings.length && w.strings.every((x, i) => same(x, g.strings[i])) && same(g.stream, w.stream); });
  for (const pw of ["pw", "own"]) assert.equal(agrees((await readEncrypted(await load(), Buffer.from(pw)))!), true, `read back with ${pw}`);
  assert.equal(await readEncrypted(await load(), Buffer.from("wrong")), null, "a wrong password opens nothing");
  const raw = await load(), info = raw.context.lookup(raw.context.trailerInfo.Info as PDFRef) as PDFDict;
  info.set(N("Title"), PDFHexString.of("00".repeat(32)));
  assert.equal(agrees((await readEncrypted(raw, Buffer.from("pw")))!), false, "a string that isn't what was written is caught");
});

test("gate review: where the page can't encrypt (WebCrypto's subtle is there only in a secure context, never on the OS's plain http address), nothing is attempted and it says so", async () => {
  const src = await plain(), desc = Object.getOwnPropertyDescriptor(globalThis, "crypto")!, real = globalThis.crypto;
  Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) }, configurable: true, writable: true });
  try { await assert.rejects(protectCopy(src, null, { open: "pw", rights: ALL_RIGHTS }), { code: 400, message: /^Password protection needs the OS's secure \(https\) address/ }); }
  finally { Object.defineProperty(globalThis, "crypto", desc); }
  assert.ok((await protectCopy(src, null, { open: "pw", rights: ALL_RIGHTS })).length > 0, "and works again where it can");
});
