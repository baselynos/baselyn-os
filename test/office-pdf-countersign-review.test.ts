// The countersigning review (gap list #1): four P1s and a P2, and the class they share, that the permission model is
// checked against the bytes of the update, never against what the code meant to do (src/office/pdf/mdp.ts
// updateChanges, judge, updateRefusal: every object of the new revision read against the one it was added to, each
// change put in a class, the classes held to every earlier signature, the strictest winning).
//  1. Flatten, then sign: a signed file is never written whole and then signed (the earlier signatures went); refused.
//  2. The pages' content never changes after any signature, an approval signature too (Adobe's rule).
//  3. An incremental save draws again only the fields it changed: a locked field's own appearance (a script's
//     ***-**-6789) stays as it was signed, and the lock's check compares what a field draws too.
//  4. A certified file at level 3 takes no new signature box either: only its own empty ones.
//  5. Signing with a lock makes the fields it locks read-only in the same update (Adobe's FieldMDP procedure).
// Round 2 (two classes the model left out):
//  6. Filling in a list box writes its selection (/I) and the first row it shows (/TI), and an auto-size multi-line
//     field had its /DA rewritten to a reading size: both were read as the field's settings and refused at level 2.
//     Filling in now classes /V, /I, /TI, a widget's /AS and /AP, and a /DA changed only from auto (0) to a size as
//     filling; and the OS keeps an auto-size /DA at 0 Tf, the size drawn into the appearance only, as Acrobat does.
//  7. Validation data (the document security store, /DSS and what it holds, and the extension Acrobat declares with
//     it) added or extended after signing is allowed at every level (ISO 32000-2 §12.8.4.3), so a countersignature
//     after Acrobat's "Add Verification Information" goes in.
// Then the property: random signed forms (approval, certified at 1, 2 and 3, locks of every kind), random edits (filling
// in, a list box and an auto-size multi-line field too, a comment, the Type tool, Flatten, a page deleted), validation
// data added between the signatures now and then, then a countersignature: each refused exactly when the rules say,
// and otherwise every earlier signature still checks as not changed since it was signed and every change the bytes
// hold is one they allow.
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-countersign-review-`);
import { test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFString } from "@cantoo/pdf-lib";
import { applyEdits, dropSignatures, inspect } from "../src/office/pdf/ops.ts";
import { fieldsOf, judge, lockedBy, permits, updateChanges, updateRefusal } from "../src/office/pdf/mdp.ts";
import { issue, type Who } from "./office-cac-helpers.ts";
import { addDss, place, routed } from "./office-pdf-routed.ts";

const { explained, signPdfAs, verify } = await import("../server/office-sign.ts");
const N = (s: string) => PDFName.of(s);
const SOLDIER = issue("BALDWIN.MORGAN.Q.1234567890"), SUPERVISOR = issue("DOE.JANE.M.9876543210");
const as = (w: Who) => ({ chain: [w.cert], kind: "rsa" as const, sign: async (a: Buffer) => sign("sha256", a, w.key) });
const look = (name: string) => ({ lines: [`Digitally signed by ${name}`, "Date: 2026.10.13 09:00:00 -07'00'"] }); // (the editor's date line: with a time, so the server keeps it)
const save = async (bytes: Uint8Array, edits: Record<string, unknown>) => Buffer.from(await applyEdits(bytes, { pages: null, objects: [], form: {}, ...edits } as never));
const note = { id: "n1", page: "b0", type: "note", x: 300, y: 300, w: 20, h: 20, rot: 0, text: "a note", author: "Tester", date: "2026-10-13T00:00:00Z", color: "#ffcc00" };
const typed = { id: "t1", page: "b0", type: "text", x: 72, y: 200, rot: 0, text: "added", size: 12, color: "#000000", font: "Helvetica" };
const OWN = { Type: "SigFieldLock", Action: "Include", Fields: [PDFString.of("Soldier name"), PDFString.of("Soldier date"), PDFString.of("Soldier days"), PDFString.of("Total")] };
const good = (b: Buffer) => verify(b).signatures.map((s) => s.valid);

// ── 1 ────────────────────────────────────────────────────
test("1. a signed file flattened and then signed: refused, nothing signed, the earlier signature as it was; the unsigned copy is the way to flatten it", async () => {
  const { bytes, boxes } = await routed({ soldierLock: null });
  const one = await signPdfAs(as(SOLDIER), bytes, place(boxes[0], look("SOLDIER")));
  await assert.rejects(save(one, { form: { "Supervisor name": "Jane" }, flattenForm: true }), /Flattening the form of a signed PDF takes its signatures out\. Nothing was saved/);
  await assert.rejects(save(one, { pages: [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x", src: "blank", index: -1, rot: 0, box: [0, 0, 612, 792], rotate: 0 }] }), /Moving, adding or deleting pages of a signed PDF breaks its signatures/);
  // a file put together by hand that drops the signature and flattens, then sent to be signed: the bytes say so
  const twin = await PDFDocument.load(one); dropSignatures(twin); twin.getForm().flatten();
  const flat = Buffer.from(await twin.save());
  assert.deepEqual(verify(flat).signatures, [], "an unsigned file: signed as any first signature (nothing earlier to hold to)");
  // and appended after the signature, the flatten itself (a field taken out, its look drawn into the page) is refused
  const inc = await PDFDocument.load(one, { forIncrementalUpdate: true } as never);
  inc.getForm().flatten({ updateFieldAppearances: false });
  const hand = Buffer.concat([one, Buffer.from(await inc.saveIncremental(inc.context.snapshot!, { useObjectStreams: false }))]);
  const why = await updateRefusal(one, hand);
  assert.ok(why && /can't change after a signature|can't change after the signature/.test(why), `the bytes hold a flatten: ${why}`);
  await assert.rejects(signPdfAs(as(SUPERVISOR), hand, place(boxes[1], look("SUPERVISOR"))), (e: Error & { code?: number }) => e.code === 409);
});

// ── 2 ────────────────────────────────────────────────────
test("2. after an approval signature: comments and filling in go in after it, the Type tool's words (page content) are refused, and so is content added by hand", async () => {
  const { bytes, boxes } = await routed({ soldierLock: null });
  const one = await signPdfAs(as(SOLDIER), bytes, place(boxes[0], look("SOLDIER")));
  assert.deepEqual(permits(await PDFDocument.load(one)).level, 0, "an approval signature, no certification");
  const commented = await save(one, { objects: [note], form: { "Supervisor name": "Jane" } });
  assert.deepEqual(good(commented), [true]);
  await assert.rejects(save(one, { objects: [typed] }), /This PDF is signed \(by BALDWIN\.MORGAN\.Q\.1234567890\), so its pages can't change after the signature/);
  const inc = await PDFDocument.load(one, { forIncrementalUpdate: true } as never);
  inc.getPage(0).drawText("added by hand", { x: 72, y: 150, size: 12 });
  const hand = Buffer.concat([one, Buffer.from(await inc.saveIncremental(inc.context.snapshot!, { useObjectStreams: false }))]);
  assert.match((await updateRefusal(one, hand)) ?? "", /its pages can't change after the signature/);
  await assert.rejects(signPdfAs(as(SUPERVISOR), hand, place(boxes[1], look("SUPERVISOR"))), { code: 409, message: /its pages can't change after the signature/ });
});

// ── 3 ────────────────────────────────────────────────────
/** The routed form with a Social Security number the form's own script shows masked (***-**-6789, its value the whole
 *  number), locked with the soldier's block. */
async function masked() {
  const { bytes, boxes } = await routed({ soldierLock: { ...OWN, Fields: [...OWN.Fields, PDFString.of("SSN")] } });
  const doc = await PDFDocument.load(bytes), ctx = doc.context, t = doc.getForm().createTextField("SSN");
  t.addToPage(doc.getPage(0), { x: 72, y: 580, width: 200, height: 20 }); t.setText("123456789");
  doc.getForm().getTextField("Total").setText("0"); // (its total as worked out: nothing in it yet)
  t.acroField.dict.set(N("AA"), ctx.obj({ F: ctx.obj({ S: "JavaScript", JS: PDFString.of('event.value = "***-**-" + event.value.slice(-4);') }) }));
  const helv = ctx.register(ctx.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const ap = ctx.register(ctx.stream("/Tx BMC BT /F1 10 Tf 0 g 2 6 Td (***-**-6789) Tj ET EMC", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 20], Resources: { Font: { F1: helv } } } as never));
  t.acroField.getWidgets()[0].dict.set(N("AP"), ctx.obj({ N: ap }));
  return { bytes: Buffer.from(await doc.save({ updateFieldAppearances: false })), boxes };
}
const ssnLook = async (b: Uint8Array) => { const d = await PDFDocument.load(b), n = d.getForm().getField("SSN").acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).get(N("N")); return `${n}:${Buffer.from((d.context.lookup(n as never) as PDFRawStream).contents).toString("latin1")}`; };
test("3. an incremental save draws again only what it changed: a locked field a script shows masked keeps the look it was signed with; a redraw of it, put in by hand, is refused", async () => {
  const { bytes, boxes } = await masked();
  const one = await signPdfAs(as(SOLDIER), bytes, place(boxes[0], look("SOLDIER"))), signedLook = await ssnLook(one);
  assert.match(signedLook, /^\d+ 0 R:\/Tx BMC BT \/F1 10 Tf 0 g 2 6 Td \(\*\*\*-\*\*-6789\) Tj ET EMC$/, "signed showing ***-**-6789");
  const filled = await save(one, { form: { "Supervisor name": "Jane" } });
  assert.equal(await ssnLook(filled), signedLook, "the masked SSN, as it was signed (it was drawn again as 123456789)");
  assert.deepEqual(good(filled), [true]);
  // its appearance changed by hand, value as it was: the bytes show a change to a locked field
  const inc = await PDFDocument.load(one, { forIncrementalUpdate: true } as never), ctx = inc.context;
  const w = inc.getForm().getField("SSN").acroField.getWidgets()[0].dict;
  w.set(N("AP"), ctx.obj({ N: ctx.register(ctx.stream("BT /F1 10 Tf 2 6 Td (123456789) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 20] } as never)) }));
  const hand = Buffer.concat([one, Buffer.from(await inc.saveIncremental(inc.context.snapshot!, { useObjectStreams: false }))]);
  assert.equal(await updateRefusal(one, hand), "“SSN” was locked when BALDWIN.MORGAN.Q.1234567890 signed, so it can't change. Nothing was saved.");
});

// ── 4 ────────────────────────────────────────────────────
test("4. certified at level 3: comments and filling in go in, a signature in its own empty box too; a new signature box is refused (as at level 2)", async () => {
  const { bytes, boxes } = await routed({ soldierLock: null });
  const cert = await signPdfAs(as(SOLDIER), bytes, { ...place(boxes[0], look("SOLDIER")), certify: 3 });
  assert.deepEqual([permits(await PDFDocument.load(cert)).level, good(cert)], [3, [true]]);
  const later = await save(cert, { objects: [note], form: { "Supervisor name": "Jane" } });
  await assert.rejects(signPdfAs(as(SUPERVISOR), later, { page: 0, rect: [72, 100, 200, 50], reason: "", location: "", look: look("SUPERVISOR") }), { code: 409, message: /certified by BALDWIN\.MORGAN\.Q\.1234567890, so no new signature box can be added to it/ });
  const two = await signPdfAs(as(SUPERVISOR), later, place(boxes[1], look("SUPERVISOR")));
  assert.deepEqual(good(two), [true, true]);
  assert.equal(await updateRefusal(cert, two), null, "everything after the certification is what level 3 allows");
});

// ── 5 ────────────────────────────────────────────────────
test("5. signing with a lock makes the fields it locks read-only in the same update, each by its own flags; nothing else changes", async () => {
  const { bytes, boxes } = await routed();
  const one = await signPdfAs(as(SOLDIER), bytes, place(boxes[0], look("SOLDIER")));
  const d = await PDFDocument.load(one), ro = (n: string) => ((fieldsOf(d).find((f) => f.name === n)!.dict.lookup(N("Ff")) as PDFNumber | undefined)?.asNumber() ?? 0) & 1;
  assert.deepEqual(["Soldier name", "Soldier date", "Soldier days", "Total", "Supervisor name", "Supervisor signature"].map(ro), [1, 1, 1, 1, 0, 0]);
  // and the second signature's lock, appended: read as a lock, allowed
  const r2 = await routed({ soldierLock: null, supervisorLock: { Type: "SigFieldLock", Action: "Include", Fields: [PDFString.of("Supervisor name")] } });
  const a = await signPdfAs(as(SOLDIER), r2.bytes, place(r2.boxes[0], look("SOLDIER"))), b = await signPdfAs(as(SUPERVISOR), a, place(r2.boxes[1], look("SUPERVISOR")));
  const changes = updateChanges(await PDFDocument.load(a), await PDFDocument.load(b));
  assert.ok(changes.some((c) => c.kind === "lock" && c.field === "Supervisor name"), JSON.stringify(changes));
  assert.deepEqual(changes.filter((c) => c.kind !== "sign" && c.kind !== "lock"), [], "a signature and a lock, nothing else");
});

// ── the bytes, whatever made them ────────────────────────
test("the bytes of an update, put together by hand after a signature: a new field, a bookmark, the signature already there changed, each named and refused; a comment and a field filled in let through", async () => {
  const { bytes, boxes } = await routed({ soldierLock: null });
  const one = await signPdfAs(as(SOLDIER), bytes, place(boxes[0], look("SOLDIER")));
  const by = async (f: (d: PDFDocument) => void) => { const d = await PDFDocument.load(one, { forIncrementalUpdate: true } as never); f(d); return updateRefusal(one, Buffer.concat([one, Buffer.from(await d.saveIncremental(d.context.snapshot!, { useObjectStreams: false }))])); };
  assert.equal(await by((d) => { const t = d.getForm().createTextField("Extra"); t.addToPage(d.getPage(0), { x: 300, y: 300, width: 100, height: 20 }); }), "A field put on page 1 can't change after a signature: this PDF is signed (by BALDWIN.MORGAN.Q.1234567890), and that would change what was signed. Nothing was saved.");
  assert.equal(await by((d) => { d.catalog.set(N("Outlines"), d.context.register(d.context.obj({ Type: "Outlines", Count: 0 }))); }), "The document's Outlines can't change after a signature: this PDF is signed (by BALDWIN.MORGAN.Q.1234567890), and that would change what was signed. Nothing was saved.");
  assert.match((await by((d) => { const v = d.getForm().getField("Soldier signature").acroField.dict.lookup(N("V"), PDFDict); v.set(N("Reason"), PDFString.of("changed")); })) ?? "", /^The signature already in “Soldier signature” can't change after a signature/);
  assert.equal(await by((d) => { d.getForm().getTextField("Supervisor name").setText("Jane"); }), null, "a field filled in");
  assert.equal(await by((d) => { const a = d.context.register(d.context.obj({ Type: "Annot", Subtype: "Text", Rect: [10, 10, 30, 30], Contents: PDFString.of("hi") })); d.getPage(0).node.lookup(N("Annots"), PDFArray).push(a); }), null, "a comment");
});

// ── Round 2 ──────────────────────────────────────────────
const apOf = (d: PDFDocument, name: string) => Buffer.from(decodePDFRawStream(d.getForm().getField(name).acroField.getWidgets()[0].dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFRawStream).decode()).toString("latin1");

test("6. (round 2) a list box and an auto-size multi-line field filled in after a certification at level 2: the save goes in, every change allowed, the signature checks, and the countersignature goes in; the remarks' /DA keeps 0 Tf (auto, as Acrobat keeps it), the size drawn into its appearance", async () => {
  const { bytes, boxes } = await routed({ soldierLock: null, extras: true });
  const first = await signPdfAs(as(SOLDIER), bytes, { ...place(boxes[0], look("SOLDIER")), certify: 2 });
  const filled = await save(first, { form: { "Supervisor remarks": "Mission complete.\nNo issues.", "Supervisor unit": ["Golf"] } });
  assert.deepEqual(good(filled), [true]);
  assert.equal(await updateRefusal(first, filled), null);
  const d = await PDFDocument.load(filled), unit = d.getForm().getOptionList("Supervisor unit").acroField.dict;
  assert.deepEqual([d.getForm().getOptionList("Supervisor unit").getSelected(), String(unit.lookup(N("I"))), String(unit.lookup(N("TI")))], [["Golf"], "[ 6 ]", "6"], "its selection and the first row it shows, written");
  assert.match(d.getForm().getTextField("Supervisor remarks").acroField.getDefaultAppearance() ?? "", /\/Helv 0 Tf/, "auto stays auto");
  const size = Number(/([\d.]+) Tf/.exec(apOf(d, "Supervisor remarks"))?.[1]);
  assert.ok(size >= 4 && size <= 11, `the size worked out is drawn into the appearance (${size})`);
  assert.ok(["Mission complete.", "No issues."].every((l) => apOf(d, "Supervisor remarks").includes(`<${Buffer.from(l).toString("hex")}> Tj`)), "both lines drawn");
  const two = await signPdfAs(as(SUPERVISOR), filled, place(boxes[1], look("SUPERVISOR")));
  assert.deepEqual(good(two), [true, true]);
  // updates put together by hand: a list's /I and /TI, a /DA from 0 Tf to a size, are filling; its font changed, or
  // a size that wasn't auto changed, are the field's settings, refused
  const by = async (f: (d: PDFDocument) => void) => { const x = await PDFDocument.load(first, { forIncrementalUpdate: true } as never); f(x); return updateRefusal(first, Buffer.concat([first, Buffer.from(await x.saveIncremental(x.context.snapshot!, { useObjectStreams: false }))])); };
  const dict = (x: PDFDocument, n: string) => x.getForm().getField(n).acroField.dict;
  assert.equal(await by((x) => { dict(x, "Supervisor unit").set(N("I"), x.context.obj([3])); dict(x, "Supervisor unit").set(N("TI"), PDFNumber.of(2)); dict(x, "Supervisor unit").set(N("V"), PDFString.of("Delta")); }), null, "a list's selection");
  assert.equal(await by((x) => { dict(x, "Supervisor remarks").set(N("DA"), PDFString.of("/Helv 9.5 Tf 0 g")); }), null, "an auto size worked out");
  assert.match(await by((x) => { dict(x, "Supervisor remarks").set(N("DA"), PDFString.of("/Cour 0 Tf 0 g")); }) ?? "", /^The field “Supervisor remarks”'s settings can't change after a signature/);
  assert.match(await by((x) => { dict(x, "Supervisor name").set(N("DA"), PDFString.of("/Helv 9 Tf 0 g")); }) ?? "", /^The field “Supervisor name”'s settings can't change/, "a size that wasn't auto");
});

test("7. (round 2) validation data added after signing, as Acrobat's Add Verification Information writes it (the store, its certificates, an OCSP answer, a VRI entry, Adobe's extension level 5), then extended: allowed at every level, certified at 1 too; a countersignature after it goes in where the level allows, both signatures checking; the store with something else in the same update is refused for that, and the extension alone is a change like any other", async () => {
  for (const level of [0, 1, 2, 3] as const) {
    const { bytes, boxes } = await routed({ soldierLock: null });
    const first = await signPdfAs(as(SOLDIER), bytes, { ...place(boxes[0], look("SOLDIER")), ...(level ? { certify: level } : {}) });
    const v1 = await addDss(first, [SOLDIER], { extensions: true }), v2 = await addDss(v1, [SOLDIER, SUPERVISOR]);
    assert.equal(await updateRefusal(first, v1), null, `level ${level}: the store added`);
    assert.equal(await updateRefusal(v1, v2), null, `level ${level}: and extended`);
    assert.deepEqual(good(v2), [true], `level ${level}: the signature checks`);
    const said = (await explained(v2)).signatures[0];
    assert.deepEqual([said.validationOnly, /^Validation data was added after it was signed/.test(said.problem ?? "")], [true, true], `level ${level}: the check says it was validation data, never "something was added"`);
    const two = await signPdfAs(as(SUPERVISOR), v2, place(boxes[1], look("SUPERVISOR"))).then((b) => b, (e) => e as Error & { code?: number });
    if (level === 1) { assert.ok(two instanceof Error && two.code === 409 && !/validation/.test(two.message), `level 1: refused for its level, never for the validation data (${two instanceof Error ? two.message : "it went in"})`); continue; }
    assert.ok(!(two instanceof Error), `level ${level}: ${two instanceof Error ? two.message : ""}`);
    assert.deepEqual(good(two as Buffer), [true, true], `level ${level}: both signatures check`);
    assert.equal(await updateRefusal(await addDss(two as Buffer, [SUPERVISOR]), await addDss(await addDss(two as Buffer, [SUPERVISOR]), [SOLDIER])), null, `level ${level}: after the countersignature too`);
  }
  const { bytes, boxes } = await routed({ soldierLock: null });
  const first = await signPdfAs(as(SOLDIER), bytes, { ...place(boxes[0], look("SOLDIER")), certify: 2 });
  const mixed = await addDss(first, [SOLDIER], { also: (d) => d.catalog.set(N("Outlines"), d.context.register(d.context.obj({ Type: "Outlines", Count: 0 }))) });
  assert.equal(await updateRefusal(first, mixed), "The document's Outlines can't change after a signature: this PDF is signed (by BALDWIN.MORGAN.Q.1234567890), and that would change what was signed. Nothing was saved.");
  const told = (await explained(mixed)).signatures[0];
  assert.deepEqual([told.validationOnly, /^Something was added to this file after it was signed/.test(told.problem ?? "")], [undefined, true], "the store with something else: said as something added");
  assert.equal((await explained(first)).signatures[0].validationOnly, undefined, "nothing after it: nothing to say");
  const x = await PDFDocument.load(first, { forIncrementalUpdate: true } as never); x.catalog.set(N("Extensions"), x.context.obj({ ADBE: { BaseVersion: N("1.7"), ExtensionLevel: 5 } }));
  assert.match(await updateRefusal(first, Buffer.concat([first, Buffer.from(await x.saveIncremental(x.context.snapshot!, { useObjectStreams: false }))])) ?? "", /^The document's Extensions can't change after a signature/);
});

// ── Gate review: a new signature box held to every lock ──
test("gate review: after a signature locking every field but two (Exclude), a new signature box is a new field it locks, so it's refused, naming it; the box the lock leaves open is signed; after one locking only some fields (Include), a new box is fine", async () => {
  const exclude = { Type: "SigFieldLock", Action: "Exclude", Fields: [PDFString.of("Supervisor name"), PDFString.of("Supervisor signature")] };
  const { bytes, boxes } = await routed({ soldierLock: exclude as never });
  const first = await signPdfAs(as(SOLDIER), bytes, place(boxes[0], look("SOLDIER")));
  await assert.rejects(signPdfAs(as(SUPERVISOR), first, { page: 0, rect: [72, 100, 200, 50], reason: "", location: "", look: look("SUPERVISOR") }), { code: 409, message: /locked a new field called “Signature1” \(it locks every field but the ones it names\)/ });
  const two = await signPdfAs(as(SUPERVISOR), first, place(boxes[1], look("SUPERVISOR")));
  assert.deepEqual(good(two), [true, true], "the box the lock leaves open");
  const include = { Type: "SigFieldLock", Action: "Include", Fields: [PDFString.of("Soldier name")] };
  const r2 = await routed({ soldierLock: include as never }), f2 = await signPdfAs(as(SOLDIER), r2.bytes, place(r2.boxes[0], look("SOLDIER")));
  assert.deepEqual(good(await signPdfAs(as(SUPERVISOR), f2, { page: 0, rect: [72, 100, 200, 50], reason: "", location: "", look: look("SUPERVISOR") })), [true, true], "a new box no lock names");
  // and an update put together by hand that adds a box the Exclude lock covers: refused by the byte check too
  const x = await PDFDocument.load(first, { forIncrementalUpdate: true } as never), ctx = x.context;
  const w = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFString.of("Signature1"), Rect: [72, 100, 272, 150], P: x.getPage(0).ref }));
  x.getPage(0).node.lookup(N("Annots"), PDFArray).push(w); x.getForm().acroForm.dict.lookup(N("Fields"), PDFArray).push(w);
  assert.match(await updateRefusal(first, Buffer.concat([first, Buffer.from(await x.saveIncremental(x.context.snapshot!, { useObjectStreams: false }))])) ?? "", /locked a new field called “Signature1”/);
});

// ── the property ─────────────────────────────────────────
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const values = async (bytes: Uint8Array) => Object.fromEntries((await inspect(bytes)).fields.filter((f) => f.type !== "signature").map((f) => [f.name, f.value]));
test("the property: random signed forms (an approval signature, or certified at 1, 2 or 3; locks of every kind), random edits (filling in, a comment, the Type tool, Flatten, a page deleted), then a countersignature: each refused exactly when the rules say; otherwise every earlier signature still checks and every change the bytes hold is one they allow", { timeout: 600_000 }, async () => {
  const runs = Number(process.env.BWOS_COUNTERSIGN_REVIEW_PROPERTY ?? 30);
  const locks = [null, OWN, { Type: "SigFieldLock", Action: "All" }, { Type: "SigFieldLock", Action: "Exclude", Fields: [PDFString.of("Supervisor name"), PDFString.of("Supervisor amount"), PDFString.of("Supervisor approves"), PDFString.of("Supervisor signature"), PDFString.of("Total")] }, { ...OWN, Fields: [...OWN.Fields, PDFString.of("Supervisor signature")] }];
  const seen = { saves: 0, savesRefused: 0, signs: 0, signsRefused: 0, kinds: new Set<string>() };
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(30_000 + seed), level = ([0, 1, 2, 3] as const)[Math.floor(r() * 4)], lock = locks[Math.floor(r() * locks.length)];
    const { bytes, boxes } = await routed({ soldierLock: lock as never, extras: true });
    const first = await signPdfAs(as(SOLDIER), await save(bytes, { form: { "Soldier name": "J", "Soldier days": "5" } }), { ...place(boxes[0], look("SOLDIER")), ...(level ? { certify: level } : {}) });
    const p = permits(await PDFDocument.load(first));
    const why = `seed ${seed}: level ${level}, lock ${JSON.stringify(lock && { a: lock.Action, f: (lock as { Fields?: PDFString[] }).Fields?.map((x) => x.decodeText()) })}`;
    // the edits, and what the rules say of them
    const odds: Record<string, number> = { fill: 0.5, "fill-locked": 0.3, list: 0.3, remarks: 0.3, comment: 0.4, type: 0.15, flatten: 0.12, page: 0.1 };
    const kinds = Object.keys(odds).filter((k) => r() < odds[k]);
    const form: Record<string, string | string[]> = {}, objects: unknown[] = [];
    if (kinds.includes("fill")) form["Supervisor name"] = "Jane";
    if (kinds.includes("list")) form["Supervisor unit"] = [["Bravo", "Foxtrot", "Hotel"][Math.floor(r() * 3)]]; // (round 2: its /I and /TI)
    if (kinds.includes("remarks")) form["Supervisor remarks"] = "Mission complete.\nNo issues found on the inspection of the vehicle and its equipment."; // (round 2: auto size)
    if (kinds.includes("fill-locked")) form["Supervisor amount"] = "7"; // (Total adds it up: locked when the soldier's block is)
    if (kinds.includes("comment")) objects.push(note);
    if (kinds.includes("type")) objects.push(typed);
    const edits = { form, objects, flattenForm: kinds.includes("flatten"), ...(kinds.includes("page") ? { pages: [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 0, 0], rotate: 0 }, { id: "x", src: "blank", index: -1, rot: 0, box: [0, 0, 612, 792], rotate: 0 }] } : {}) };
    // what filling in changes, worked out on an unsigned twin (a total too); a field the signature makes read-only (its
    // lock, or a certification at 1) doesn't take what's typed, as in the editor
    const twin = await PDFDocument.load(first); dropSignatures(twin);
    const takes = Object.fromEntries(Object.entries(form).filter(([f]) => level !== 1 && !lockedBy(p, f)));
    const plain = Buffer.from(await twin.save()), was = await values(plain), now = Object.keys(takes).length ? await values(await save(plain, { form: takes })) : was;
    const changed = Object.keys(now).filter((f) => JSON.stringify(now[f]) !== JSON.stringify(was[f]));
    const any = kinds.length > 0;
    const expectSaveRefused = kinds.includes("flatten") || kinds.includes("page") || kinds.includes("type") || (kinds.includes("comment") && (level === 1 || level === 2)) || changed.some((f) => lockedBy(p, f));
    let file = first;
    if (any) {
      seen.saves++;
      const saved = await save(first, edits).then((b) => b, (e) => e as Error);
      if (expectSaveRefused) { assert.ok(saved instanceof Error, `${why}: the save of ${kinds.join(", ")} must be refused`); seen.savesRefused++; }
      else {
        assert.ok(!(saved instanceof Error), `${why}: ${kinds.join(", ")}: ${saved instanceof Error ? saved.message : ""}`);
        file = saved as Buffer;
        assert.deepEqual(good(file), [true], `${why}: the first signature still checks`);
        assert.equal(await updateRefusal(first, file), null, `${why}: every change in the save allowed`);
        for (const k of kinds) seen.kinds.add(k);
      }
    }
    // (round 2) validation data added between the signatures now and then, as Acrobat adds it: allowed at every level
    if (r() < 0.35) {
      const withDss = await addDss(file, [SOLDIER], { extensions: r() < 0.5 });
      assert.equal(await updateRefusal(file, withDss), null, `${why}: validation data added`);
      file = withDss; seen.kinds.add("dss");
    }
    // the countersignature: in her own box, or a new one
    const newBox = r() < 0.4, boxLocked = !newBox && !!lockedBy(p, "Supervisor signature");
    // (gate review) a new box is a new field, Signature1: refused where any lock covers that name (All, an Exclude that
    // doesn't name it), not only All
    const expectSignRefused = level === 1 || boxLocked || (newBox && (level === 2 || level === 3 || !!lockedBy(p, "Signature1")));
    if (newBox && !(level === 2 || level === 3) && lockedBy(p, "Signature1")?.action === "Exclude") seen.kinds.add("newbox-exclude");
    if (newBox && level === 0 && !lockedBy(p, "Signature1") && p.locks.some((l) => l.action === "Include")) seen.kinds.add("newbox-include");
    seen.signs++;
    const done = await signPdfAs(as(SUPERVISOR), file, newBox ? { page: 0, rect: [72, 100, 200, 50], reason: "", location: "", look: look("SUPERVISOR") } : place(boxes[1], look("SUPERVISOR"))).then((b) => b, (e) => e as Error & { code?: number });
    if (expectSignRefused) { assert.ok(done instanceof Error && done.code === 409, `${why}: signing (${newBox ? "a new box" : "her box"}) must be refused${done instanceof Error ? "" : ", but it went in"}`); seen.signsRefused++; continue; }
    assert.ok(!(done instanceof Error), `${why}: signing (${newBox ? "a new box" : "her box"}): ${done instanceof Error ? done.message : ""}`);
    const out = done as Buffer, v = verify(out).signatures;
    assert.deepEqual(v.map((s) => s.valid), [true, true], `${why}: both signatures check (${v.map((s) => s.problem).join("; ")})`);
    assert.deepEqual(out.subarray(0, first.length), first, `${why}: the first signature's revision, byte for byte`);
    const all = updateChanges(await PDFDocument.load(first), await PDFDocument.load(out));
    assert.deepEqual(all.map((c) => judge(p, c)).filter(Boolean), [], `${why}: every change since the first signature is one it allows`);
  }
  if (runs >= 30) assert.ok(seen.kinds.has("newbox-exclude") && seen.kinds.has("newbox-include"), `new boxes under both kinds of lock (${[...seen.kinds]})`);
  if (runs >= 30) assert.ok(seen.savesRefused > 3 && seen.saves - seen.savesRefused > 3 && seen.signsRefused > 3 && seen.signs - seen.signsRefused > 5, `every kind seen (${JSON.stringify({ ...seen, kinds: [...seen.kinds] })})`);
  console.log(`# countersign review property: ${runs} forms, ${seen.saves} saves (${seen.savesRefused} refused), ${seen.signs} countersignatures (${seen.signsRefused} refused); edits that went in: ${[...seen.kinds].join(", ")}`);
});
