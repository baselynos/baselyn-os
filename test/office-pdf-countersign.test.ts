// Countersigning a routed form (gap list #1): a soldier fills his block and signs, the box locking his fields; the
// supervisor fills hers and signs after him. Filling one's own block and then signing never takes out an earlier
// signature: the new values and the new signature are appended after the revision it signed, each signature drawn in
// its own box (nothing on the page changes), and every earlier signature still checks as not changed since signed.
// What the earlier signatures allow is held to (src/office/pdf/mdp.ts): a field a signed box locked is read-only and
// a change to it (a total over it too) is refused with a sentence; a certified file allows only what its level does;
// a box a lock covers can't be signed. The server's signing code is driven in-process (signPdfAs, as the compat test
// does); the CAC path goes through the same code (test/office-cac.test.ts drives it end to end).
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-countersign-data-`);
import { test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFStream, PDFString, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { appearanceLook, scanForm } from "../src/office/pdf/form.ts";
import { permits, refusal } from "../src/office/pdf/mdp.ts";
import { issue, type Who } from "./office-cac-helpers.ts";
import { PDFKIT_ON, pdfkit } from "./office-pdf-readers.ts";
import { place, routed } from "./office-pdf-routed.ts";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const { signPdfAs, verify } = await import("../server/office-sign.ts");
const N = (s: string) => PDFName.of(s);
const SOLDIER = issue("BALDWIN.MORGAN.Q.1234567890"), SUPERVISOR = issue("DOE.JANE.M.9876543210"), THIRD = issue("ROE.RICHARD.A.1111111111");
const as = (w: Who) => ({ chain: [w.cert], kind: "rsa" as const, sign: async (a: Buffer) => sign("sha256", a, w.key) });
const look = (name: string) => ({ lines: [`Digitally signed by ${name}`, "Date: 2026.10.13 09:00:00 -07'00'"] }); // (the editor's date line: with a time, so the server keeps it)
const fill = async (bytes: Uint8Array, form: Record<string, string | boolean>) => Buffer.from(await applyEdits(bytes, { pages: null, objects: [], form } as never));
const values = async (bytes: Uint8Array) => Object.fromEntries((await inspect(bytes)).fields.filter((f) => f.type !== "signature").map((f) => [f.name, f.value]));
const checks = (bytes: Buffer) => verify(bytes).signatures.map((s) => [s.signer.name, s.valid, s.coversWholeFile]);
/** What a signature box's appearance draws (its words). */
async function drawn(bytes: Uint8Array, box: string) {
  const d = await PDFDocument.load(bytes), f = d.getForm().getField(box), w = f.acroField.getWidgets()[0].dict;
  const ap = w.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFStream;
  return appearanceLook(d, ap, undefined)?.text ?? "";
}

test("a routed form: the soldier signs his block, the supervisor fills hers and signs after him; both signatures check as not changed since signed, each drawn in its own box, the soldier's file whole at the front", async () => {
  const { bytes, boxes } = await routed();
  const soldierFilled = await fill(bytes, { "Soldier name": "Morgan Baldwin", "Soldier date": "10/13/2026", "Soldier days": "5" });
  const one = await signPdfAs(as(SOLDIER), soldierFilled, place(boxes[0], look("BALDWIN.MORGAN.Q.1234567890")));
  assert.deepEqual(checks(one), [["BALDWIN.MORGAN.Q.1234567890", true, true]]);
  // his box's lock is in his signature (FieldMDP), so readers hold later changes to those fields against it
  const sig = (await PDFDocument.load(one)).getForm().getField("Soldier signature").acroField.dict.lookup(N("V"), PDFDict);
  const ref = sig.lookup(N("Reference"), PDFArray).lookup(0, PDFDict);
  assert.deepEqual([ref.get(N("TransformMethod"))?.toString(), ref.lookup(N("TransformParams"), PDFDict).get(N("Action"))?.toString(), ref.lookup(N("TransformParams"), PDFDict).lookup(N("Fields"), PDFArray).asArray().map((x) => (x as PDFString).decodeText())], ["/FieldMDP", "/Include", ["Soldier name", "Soldier date", "Soldier days", "Total"]]);
  // the supervisor opens it: his fields are read-only, saying who locked them; hers aren't
  const shown = scanForm(await PDFDocument.load(one)).nodes;
  assert.deepEqual(["Soldier name", "Total", "Supervisor name"].map((n) => [shown.get(n)!.field.readOnly, shown.get(n)!.field.locked]), [[true, "locked when BALDWIN.MORGAN.Q.1234567890 signed"], [true, "locked when BALDWIN.MORGAN.Q.1234567890 signed"], [false, undefined]]);
  // her block filled: appended after his signature, his still good
  const filled = await fill(one, { "Supervisor name": "Jane Doe", "Supervisor approves": true });
  assert.deepEqual(filled.subarray(0, one.length), one, "his signed file, byte for byte, at the front");
  assert.deepEqual(checks(filled), [["BALDWIN.MORGAN.Q.1234567890", true, false]]);
  // a value typed into his locked field doesn't go in (it's read-only), and a change to her amount, which his locked
  // Total adds up, is refused with a sentence
  assert.equal((await values(await fill(one, { "Soldier name": "Someone else" })))["Soldier name"], "Morgan Baldwin");
  await assert.rejects(fill(one, { "Supervisor amount": "40" }), { message: "“Total” was locked when BALDWIN.MORGAN.Q.1234567890 signed, so it can't change. Nothing was saved." });
  // she signs in her box: appended again, both good, hers drawn in her box
  const two = await signPdfAs(as(SUPERVISOR), filled, place(boxes[1], look("DOE.JANE.M.9876543210")));
  assert.deepEqual(two.subarray(0, filled.length), filled);
  assert.deepEqual(checks(two), [["BALDWIN.MORGAN.Q.1234567890", true, false], ["DOE.JANE.M.9876543210", true, true]]);
  assert.equal(await drawn(two, "Supervisor signature"), "Digitally signed by DOE.JANE.M.9876543210\nDate: 2026.10.13 09:00:00 -07'00'");
  assert.equal(await drawn(two, "Soldier signature"), "Digitally signed by BALDWIN.MORGAN.Q.1234567890\nDate: 2026.10.13 09:00:00 -07'00'");
  assert.deepEqual(await values(two), { "Soldier name": "Morgan Baldwin", "Soldier date": "10/13/2026", "Soldier days": "5", Total: "5", "Supervisor name": "Jane Doe", "Supervisor amount": "", "Supervisor approves": true });
  // a second reader opens it without repairs and sees both signature fields
  const task = getDocument({ data: new Uint8Array(two), verbosity: 0 }), pdf = await task.promise;
  const sigs = (await (await pdf.getPage(1)).getAnnotations()).filter((a: any) => a.fieldType === "Sig").map((a: any) => a.fieldName).sort();
  assert.deepEqual(sigs, ["Soldier signature", "Supervisor signature"]);
  await task.destroy();
  if (PDFKIT_ON) { const k = pdfkit(two); assert.equal(k.opened, true); assert.deepEqual(k.pages![0].annotations.filter((a) => a.field?.includes("signature")).map((a) => a.field).sort(), ["Soldier signature", "Supervisor signature"]); }
});

test("signing without changing anything after another signature draws the new one in its box; with nothing chosen it's still a box of its own, the earlier one good", async () => {
  const { bytes, boxes } = await routed({ soldierLock: null });
  const one = await signPdfAs(as(SOLDIER), bytes, place(boxes[0], look("BALDWIN.MORGAN.Q.1234567890")));
  const two = await signPdfAs(as(SUPERVISOR), one, place(boxes[1], look("DOE.JANE.M.9876543210")));
  assert.deepEqual(checks(two).map((c) => c[1]), [true, true]);
  assert.match(await drawn(two, "Supervisor signature"), /^Digitally signed by DOE\.JANE\.M\.9876543210/);
  // placed beside the boxes, on a turned page too: a new field, drawn upright
  const turned = await PDFDocument.load(one); turned.getPage(0).setRotation({ type: "degrees", angle: 90 } as never);
  const t = await signPdfAs(as(SUPERVISOR), Buffer.from(await turned.save({ useObjectStreams: false })), { page: 0, rect: [300, 100, 150, 50], reason: "", location: "", look: look("DOE.JANE.M.9876543210") }).catch((e) => e);
  assert.equal(t.code, 409, "the first signature no longer holds once the page was turned in a rewrite: refused, never signed on top");
  const beside = await signPdfAs(as(SUPERVISOR), one, { page: 0, rect: [72, 100, 200, 50], reason: "", location: "", look: look("DOE.JANE.M.9876543210") });
  assert.deepEqual(checks(beside).map((c) => c[1]), [true, true]);
  assert.match(await drawn(beside, "Signature1"), /^Digitally signed by DOE/);
});

test("locks: a box a signature's lock covers can't be signed; a lock on every field leaves no room for another signature; one that excludes the supervisor's block leaves it free", async () => {
  // the soldier's box locks the supervisor's box too
  let r = await routed({ soldierLock: { Type: "SigFieldLock", Action: "Include", Fields: [PDFString.of("Soldier name"), PDFString.of("Supervisor signature")] } });
  let one = await signPdfAs(as(SOLDIER), r.bytes, place(r.boxes[0], look("BALDWIN")));
  await assert.rejects(signPdfAs(as(SUPERVISOR), one, place(r.boxes[1], look("DOE"))), { code: 409, message: "That signature box was locked when BALDWIN.MORGAN.Q.1234567890 signed, so it can't be signed here." });
  // every field
  r = await routed({ soldierLock: { Type: "SigFieldLock", Action: "All" } });
  one = await signPdfAs(as(SOLDIER), r.bytes, place(r.boxes[0], look("BALDWIN")));
  await assert.rejects(signPdfAs(as(SUPERVISOR), one, place(r.boxes[1], look("DOE"))), { code: 409 });
  await assert.rejects(signPdfAs(as(SUPERVISOR), one, { page: 0, rect: [72, 100, 200, 50], reason: "", location: "", look: look("DOE") }), { message: "BALDWIN.MORGAN.Q.1234567890's signature locked every field of this form, so another signature can't be added without breaking it." });
  await assert.rejects(fill(one, { "Supervisor amount": "3" }), { message: /“Total” was locked when BALDWIN/ }, "a field she'd have filled is locked too (the total over it)");
  assert.equal(scanForm(await PDFDocument.load(one)).nodes.get("Supervisor name")!.field.locked, "locked when BALDWIN.MORGAN.Q.1234567890 signed");
  // every field but the supervisor's block
  r = await routed({ soldierLock: { Type: "SigFieldLock", Action: "Exclude", Fields: [PDFString.of("Supervisor name"), PDFString.of("Supervisor approves"), PDFString.of("Supervisor amount"), PDFString.of("Supervisor signature"), PDFString.of("Total")] } });
  one = await signPdfAs(as(SOLDIER), r.bytes, place(r.boxes[0], look("BALDWIN")));
  const two = await signPdfAs(as(SUPERVISOR), await fill(one, { "Supervisor name": "Jane", "Supervisor amount": "7" }), place(r.boxes[1], look("DOE")));
  assert.deepEqual(checks(two).map((c) => c[1]), [true, true]);
  assert.equal((await values(two)).Total, "7");
});

/** A file certified at `level` (its first signature's DocMDP, §12.8.2.2), built as structure: what mdp.ts reads. */
async function certified(level: 1 | 2 | 3) {
  const { bytes } = await routed({ soldierLock: null }), doc = await PDFDocument.load(bytes), ctx = doc.context;
  const v = ctx.register(ctx.obj({ Type: "Sig", Filter: "Adobe.PPKLite", SubFilter: "adbe.pkcs7.detached", Name: PDFHexString.fromText("Unit Admin"), ByteRange: [0, 0, 0, 0], Contents: PDFHexString.of("00"), Reference: [{ Type: "SigRef", TransformMethod: "DocMDP", TransformParams: { Type: "TransformParams", P: level, V: "1.2" } }] }));
  doc.getForm().getField("Soldier signature").acroField.dict.set(N("V"), v);
  doc.catalog.set(N("Perms"), ctx.obj({ DocMDP: v }));
  return Buffer.from(await doc.save());
}
test("a certified file allows what its level does: 1 nothing, 2 filling in and signing in its own boxes, 3 comments too (still no new signature box); the page itself never", async () => {
  const note = { id: "n1", page: "b0", type: "note", x: 300, y: 300, w: 20, h: 20, rot: 0, text: "a note", author: "Tester", date: "2026-10-13T00:00:00Z", color: "#ffcc00" };
  const typed = { id: "t1", page: "b0", type: "text", x: 72, y: 200, rot: 0, text: "added", size: 12, color: "#000000", font: "Helvetica" };
  const save = (b: Uint8Array, objects: unknown[], form: Record<string, string> = {}) => applyEdits(b, { pages: null, objects, form } as never);
  const one = await certified(1);
  assert.deepEqual(scanForm(await PDFDocument.load(one)).nodes.get("Supervisor name")!.field.locked, "locked when Unit Admin certified this PDF");
  await assert.rejects(save(one, [note]), { message: "This PDF was certified by Unit Admin with no further changes allowed, so it can't be filled in, commented on or signed again." });
  const two = await certified(2);
  assert.ok((await save(two, [], { "Supervisor name": "Jane" })).length > two.length, "filling in: appended");
  await assert.rejects(save(two, [note]), { message: /certified by Unit Admin for filling in and signing only\. Comments would break that/ });
  await assert.rejects(save(two, [typed]), { message: /Changes to the pages would break that/ });
  const three = await certified(3);
  assert.ok((await save(three, [note])).length > three.length, "comments: appended");
  await assert.rejects(save(three, [typed]), { message: /for filling in, signing and comments only\. Changes to the pages would break that/ });
  // signing: a box of its own at levels 2 and 3 (countersigning review: no new field is added to a certified file, a
  // signature box included, ISO 32000-2 §12.8.2.2), nothing at 1 (the decision the server makes)
  const sign = async (b: Buffer, box: boolean) => refusal(permits(await PDFDocument.load(b)), box ? { signField: "Supervisor signature" } : { newSignature: true });
  assert.deepEqual([await sign(one, true), await sign(two, true), await sign(two, false), await sign(three, false)].map((x) => x?.slice(0, 40) ?? null), ["This PDF was certified by Unit Admin wit", null, "This PDF was certified by Unit Admin, so", "This PDF was certified by Unit Admin, so"]);
});

// ── the property ─────────────────────────────────────────
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
/** A form routed through `n` signers, each with a block of fields (one a total over a field of the next block), and a
 *  box whose lock is random: none, its own block, its own block and a random field of another, every field, every
 *  field but the next blocks'. */
async function randomRouted(r: () => number, n: number) {
  const doc = await PDFDocument.create(), p = doc.addPage([612, 200 + 120 * n]), form = doc.getForm(), ctx = doc.context;
  const blocks = Array.from({ length: n }, (_, k) => [`B${k} name`, `B${k} amount`, `B${k} total`]);
  const sig = (k: number) => `B${k} signature`, all = blocks.flat();
  blocks.forEach((b, k) => b.forEach((name, i) => { const t = form.createTextField(name); t.addToPage(p, { x: 72 + i * 170, y: 100 + 120 * k + 60, width: 150, height: 20 }); }));
  blocks.forEach((b, k) => { const next = blocks[k + 1]?.[1]; form.getTextField(b[2]).acroField.dict.set(N("AA"), ctx.obj({ C: ctx.obj({ S: "JavaScript", JS: PDFString.of(`AFSimple_Calculate("SUM", new Array (${[b[1], next].filter(Boolean).map((x) => JSON.stringify(x)).join(", ")}));`) }) })); });
  const locks: ({ action: "All" | "Include" | "Exclude"; fields: string[] } | null)[] = blocks.map((b, k) => {
    const x = r();
    if (x < 0.2) return null;
    if (x < 0.55) return { action: "Include", fields: [...b] };
    if (x < 0.7) { const later = blocks.slice(k + 1).map((_, j) => sig(k + 1 + j)), more = later.length && r() < 0.5 ? later : all; return { action: "Include", fields: [...b, more[Math.floor(r() * more.length)]] }; } // (another block's field, or a later signature box)
    if (x < 0.8) return { action: "All", fields: [] };
    return { action: "Exclude", fields: blocks.slice(k + 1).flatMap((nb, j) => [...nb, sig(k + 1 + j)]) };
  });
  const refs = blocks.map((_, k) => {
    const w = ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: [72, 100 + 120 * k, 272, 140 + 120 * k], F: 4, P: p.ref });
    w.set(N("T"), PDFString.of(sig(k)));
    const l = locks[k];
    if (l) w.set(N("Lock"), ctx.obj({ Type: "SigFieldLock", Action: l.action, ...(l.action !== "All" ? { Fields: l.fields.map((f) => PDFString.of(f)) } : {}) } as never));
    return ctx.register(w);
  });
  for (const ref of refs) { p.node.lookup(N("Annots"), PDFArray).push(ref); form.acroForm.dict.lookup(N("Fields"), PDFArray).push(ref); }
  return { bytes: Buffer.from(await doc.save()), blocks, locks, sig };
}
test("the property: random routed forms, two to four signers, random locks; each fills a block (now and then a field of an earlier one, or one feeding an earlier total) and signs its box: a save is refused exactly when it would change a field an earlier signature locked, a signature exactly when its box is locked or every field was, every signature still checks after every step, and each lock holds to the end", { timeout: 300_000 }, async () => {
  const runs = Number(process.env.BWOS_COUNTERSIGN_PROPERTY ?? 25), people = [SOLDIER, SUPERVISOR, THIRD, issue("FOURTH.SIGNER")];
  let saves = 0, refusedSaves = 0, signed = 0, refusedSigns = 0;
  for (let seed = 1; seed <= runs; seed++) {
    const r = rng(27_000 + seed), n = 2 + Math.floor(r() * 3), form = await randomRouted(r, n);
    let bytes = form.bytes;
    const held: { by: number; lock: { action: string; fields: string[] }; at: Buffer }[] = []; // each lock in force, and the file as it was signed
    const lockedNow = (name: string) => held.some((h) => h.lock.action === "All" || (h.lock.action === "Include" ? h.lock.fields.includes(name) : !h.lock.fields.includes(name)));
    for (let k = 0; k < n; k++) {
      const why = `seed ${seed}, signer ${k + 1} of ${n} (locks ${JSON.stringify(form.locks)})`;
      // the values: their own block, and now and then a field of an earlier block
      const want: Record<string, string> = { [form.blocks[k][0]]: `Signer ${k + 1}`, [form.blocks[k][1]]: String(1 + Math.floor(r() * 50)) };
      if (k > 0 && r() < 0.4) want[form.blocks[Math.floor(r() * k)][Math.floor(r() * 2)]] = "changed";
      // what those values would change, worked out on a copy without the signatures (no locks): the oracle
      const twin = await PDFDocument.load(bytes); const { dropSignatures } = await import("../src/office/pdf/ops.ts"); dropSignatures(twin);
      const plain = Buffer.from(await twin.save()), before = await values(plain), after = await values(await fill(plain, Object.fromEntries(Object.entries(want).filter(([f]) => !lockedNow(f)))));
      const changes = Object.keys(after).filter((f) => after[f] !== before[f]), expectRefused = changes.some(lockedNow);
      const saved = await fill(bytes, want).then((b) => b, (e) => e as Error);
      saves++;
      if (expectRefused) { assert.ok(saved instanceof Error && /was locked when/.test(saved.message), `${why}: changing ${changes.join(", ")} must be refused`); refusedSaves++; }
      else {
        assert.ok(!(saved instanceof Error), `${why}: ${saved instanceof Error ? saved.message : ""}`);
        const v = await values(saved as Buffer);
        for (const f of Object.keys(want)) if (!lockedNow(f)) assert.equal(v[f], after[f], `${why}: ${f} as filled`);
        bytes = saved as Buffer;
      }
      // the signature
      const boxLocked = lockedNow(form.sig(k));
      const done = await signPdfAs(as(people[k]), bytes, { page: 0, rect: [72, 100 + 120 * k, 200, 40], reason: "", location: "", look: look(`Signer ${k + 1}`) }).then((b) => b, (e) => e as Error & { code?: number });
      if (boxLocked) { assert.ok(done instanceof Error && done.code === 409, `${why}: the box is locked`); refusedSigns++; continue; }
      assert.ok(!(done instanceof Error), `${why}: signing: ${done instanceof Error ? done.message : ""}`);
      const out = done as Buffer;
      if (verify(bytes).signed) assert.deepEqual(out.subarray(0, bytes.length), bytes, `${why}: appended after the earlier signatures`);
      const v = verify(out).signatures;
      assert.ok(v.every((s) => s.valid), `${why}: every signature checks (${v.map((s) => s.problem).join("; ")})`);
      assert.ok(v[v.length - 1].coversWholeFile, `${why}: the new one covers the file`);
      if (form.locks[k]) held.push({ by: k, lock: form.locks[k]!, at: out });
      bytes = out; signed++;
    }
    // every lock held to the end: each locked field's value is what it was when its lock's signature was made
    const end = await values(bytes);
    for (const h of held) { const then = await values(h.at); for (const f of Object.keys(then)) if (h.lock.action === "All" || (h.lock.action === "Include" ? h.lock.fields.includes(f) : !h.lock.fields.includes(f))) assert.equal(end[f], then[f], `seed ${seed}: ${f}, locked by signer ${h.by + 1}`); }
  }
  if (runs >= 25) assert.ok(refusedSaves > 3 && refusedSigns > 3 && signed > 30, `every kind seen (${saves} saves, ${refusedSaves} refused; ${signed} signatures, ${refusedSigns} refused)`);
  console.log(`# countersign property: ${runs} forms, ${saves} saves (${refusedSaves} refused), ${signed} signatures (${refusedSigns} refused)`);
});
void (null as unknown as PDFPage);
