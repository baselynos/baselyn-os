// Office → PDF compatibility: every save path over a corpus of synthetic PDFs built the way real-world files are
// (test/office-pdf-corpus.ts): broken cross-references, incremental updates, xref streams and object streams, a
// linearized file, every standard encryption, CID and Type 3 fonts, inherited resources, turned pages, a UserUnit, a
// huge media box, XFA, fields with no appearances, odd check box and radio states, and a signed file. For each file and
// each path (fill a form, annotate, place a signature, combine, split, edit text, reduce size, redact, sign digitally):
// the editor opens it; the save works or refuses with a plain sentence; the result opens in pdf.js (and, with
// BWOS_PDFKIT=1, in PDFKit, Apple's engine) with the pages it should have; every page the path didn't edit draws as it
// did; a filled check box is checked and the other values read as filled; a signed file's signature still holds after
// a save that appends (form, comments, placed things, edited text, another signature) and is left out of a new file
// written whole (combined, smaller, redacted).
process.env.BWOS_DATA ??= (await import("node:fs")).mkdtempSync(`${(await import("node:os")).tmpdir()}/bwos-compat-data-`);
import { test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { corpus } from "./office-pdf-corpus.ts";
import { savePaths } from "./office-pdf-compat-paths.ts";
import { inspect, repairForView } from "../src/office/pdf/ops.ts";
import { pdfjsReader } from "../src/office/pdf/pdfread.ts";
import { pdfjsPages } from "./office-pdf-helpers.ts";
import { issue } from "./office-cac-helpers.ts";
import { PDFKIT_ON, pdfkit, pdfkitPixels, type Kit } from "./office-pdf-readers.ts";

const { signPdfAs, verify } = await import("../server/office-sign.ts");
const me = issue("Corpus Signer"), id = { chain: [me.cert], kind: "rsa" as const, sign: async (a: Buffer) => sign("sha256", a, me.key) };
const signer = { sign: (pdf: Buffer, place: { page: number; rect: [number, number, number, number]; reason: string; location: string }) => signPdfAs(id, pdf, place) };
const PLAIN = /\b(TypeError|ReferenceError|RangeError|undefined|null|Cannot read|is not a function|skia|surface)\b/i;
type Px = { w: number; h: number; rgba: ArrayLike<number> };
const differ = (a: Px, b: Px) => { if (a.w !== b.w || a.h !== b.h) return Infinity; let n = 0; for (let k = 0; k < a.rgba.length; k += 4) if (Math.max(Math.abs(a.rgba[k] - b.rgba[k]), Math.abs(a.rgba[k + 1] - b.rgba[k + 1]), Math.abs(a.rgba[k + 2] - b.rgba[k + 2])) > 24) n++; return n; };
async function drawn(b: Uint8Array, i: number, password?: string): Promise<Px> { const d = await pdfjsReader.open(b, password); try { return await d.render(i, { scale: 1, annotations: true, allLayers: false }); } finally { await d.close(); } }
/** What pdf.js says each field holds: a check box or radio button "on" or "off", a text field its value. */
async function fieldsOf(b: Uint8Array): Promise<Record<string, string>> {
  const t = getDocument({ data: new Uint8Array(b), verbosity: 0 } as never), pdf = await t.promise, out: Record<string, string> = {};
  try {
    for (let i = 1; i <= pdf.numPages; i++) for (const a of await (await pdf.getPage(i)).getAnnotations() as { fieldName?: string; checkBox?: boolean; radioButton?: boolean; fieldValue?: unknown; exportValue?: unknown; buttonValue?: unknown }[]) {
      if (!a.fieldName) continue;
      if (a.radioButton) out[`${a.fieldName}#${a.buttonValue}`] = a.fieldValue === a.buttonValue ? "on" : "off";
      else out[a.fieldName] = a.checkBox ? (a.fieldValue === a.exportValue ? "on" : "off") : String(a.fieldValue ?? "");
    }
  } finally { await t.destroy(); }
  return out;
}
const sigs = (b: Uint8Array) => verify(Buffer.from(b)).signatures.map((s: { valid: boolean }) => s.valid);

const files = await corpus(), plain = files.find((f) => f.name === "plain")!.bytes;
files.push({ name: "signed", bytes: Uint8Array.from(await signPdfAs(id, Buffer.from(plain), { page: 0, rect: [400, 100, 150, 40], reason: "", location: "" })), pages: 2, notes: "signed with a certificate", form: files[0].form });

for (const f of files) {
  test(`compat ${f.name} (${f.notes}): every save path works or says why, opens in pdf.js${PDFKIT_ON ? " and PDFKit" : ""}, and changes only what it edits`, async () => {
    const info = await inspect(f.bytes, f.user); // (the editor opens it: an owner password alone never stops it)
    assert.equal(info.pages.length, f.pages);
    const src = await pdfjsPages(f.bytes, f.user).catch(async () => pdfjsPages((await repairForView(f.bytes))!)); // (one pdf.js can't read is shown repaired)
    assert.equal(src.length, f.pages);
    for (const p of savePaths(f, plain, info, signer)) {
      const where = `${f.name}: ${p.name}`;
      let out: Uint8Array;
      try { out = await p.run(); } catch (e: any) {
        const msg = String(e?.message ?? e);
        assert.ok(!PLAIN.test(msg) && /[.!?)]$/.test(msg.trim()), `${where} failed without a plain sentence: ${msg}`);
        // (countersigning review: Adobe's rule) a signed file's pages never change after its signature: a picture of a
        // signature or a changed line of text put on the page is refused, saying so
        assert.ok((p.name === "sign" && f.name.startsWith("enc-") && /password/i.test(msg)) || (f.name === "signed" && ["signature", "edit text"].includes(p.name) && /its pages can't change after the signature/.test(msg)), `${where} refused: ${msg}`);
        continue;
      }
      const seen = await pdfjsPages(out);
      assert.equal(seen.length, p.pages, `${where}: pages`);
      for (const [a, b] of p.same) assert.equal(differ(await drawn(f.bytes, a, f.user).catch(async () => drawn((await repairForView(f.bytes))!, a)), await drawn(out, b)), 0, `${where}: page ${a + 1} draws as it did (pdf.js)`);
      if (["annotate", "signature", "edit text", "reduce", "sign", "combine"].includes(p.name) && !f.user) { // (no form value changes on a path that doesn't fill one)
        const before = await fieldsOf(f.bytes).catch(async () => fieldsOf((await repairForView(f.bytes))!)), after = await fieldsOf(out);
        for (const [k, v] of Object.entries(before)) if (!k.startsWith("Signature")) assert.equal(after[k], v, `${where}: ${k} reads as it did`);
      }
      if (p.name === "fill" && f.form) {
        const v = await fieldsOf(out);
        assert.equal(v[f.form.check], "on", `${where}: the check box is checked (pdf.js)`);
        assert.equal(v[f.form.text], "Grace Hopper");
        const picked = info.fields.find((x) => x.name === f.form!.radio)?.options?.at(-1);
        if (picked) assert.equal(Object.entries(v).filter(([k, x]) => k.startsWith(`${f.form!.radio}#`) && x === "on").length, 1, `${where}: one radio button on`); // (a radio group with no appearances has no states to pick)
      }
      if (f.name === "signed") {
        const s = sigs(out);
        if (["fill", "annotate", "signature", "edit text"].includes(p.name)) assert.deepEqual(s, [true], `${where}: appended, the signature still holds`);
        else if (p.name === "sign") assert.deepEqual(s, [true, true], `${where}: the second signature appended after the first`);
        else assert.deepEqual(s, [], `${where}: a new file written whole carries no signature it can't keep`);
      } else if (p.name === "sign") assert.deepEqual(sigs(out), [true]);
      if (PDFKIT_ON) {
        const k: Kit = pdfkit(out, { png: p.same.length > 0, scale: f.name === "huge" ? 0.05 : 1 });
        assert.ok(k.opened && !k.locked, `${where}: PDFKit opens it`);
        assert.equal(k.pageCount, p.pages);
        if (p.name === "fill" && f.form) assert.equal(k.pages!.flatMap((pg) => pg.annotations).find((a) => a.field === f.form!.check)?.state, "on", `${where}: the check box is checked (PDFKit)`);
        if (p.same.length) {
          const ks = pdfkit(f.bytes, { password: f.user, png: true, scale: f.name === "huge" ? 0.05 : 1 });
          if (ks.opened) for (const [a, b] of p.same) { const pa = await pdfkitPixels(ks.pages![a]), pb = await pdfkitPixels(k.pages![b]); assert.ok(pa && pb && differ(pa, pb) === 0, `${where}: page ${a + 1} draws as it did (PDFKit)`); }
        }
      }
    }
  });
}

test("compat: a file with no cross-reference that pdf.js and PDFKit can't open is shown from a copy pdf-lib writes again, and every save repairs it", async () => {
  const f = files.find((x) => x.name === "no-xref")!;
  await assert.rejects(pdfjsPages(f.bytes), "(pdf.js can't read it as it is)");
  const fixed = await repairForView(f.bytes);
  assert.ok(fixed);
  assert.deepEqual((await pdfjsPages(fixed!)).map((p) => p.text), (await pdfjsPages(files.find((x) => x.name === "plain")!.bytes)).map((p) => p.text), "the same pages and words as the file it was");
  if (PDFKIT_ON) { assert.equal(pdfkit(f.bytes).opened, false); assert.equal(pdfkit(fixed!).pageCount, 2); }
});

test("compat: encrypted with an owner password only, every cipher opens without asking; with a user password, it asks, and the right one opens it", async () => {
  for (const f of files.filter((x) => x.name.startsWith("enc-"))) {
    if (!f.user) { const i = await inspect(f.bytes); assert.equal(i.encrypted, true, f.name); assert.equal(i.fields.length, 3); continue; }
    await assert.rejects(inspect(f.bytes), (e: { code?: string }) => e.code === "password");
    await assert.rejects(inspect(f.bytes, "wrong"), (e: { code?: string }) => e.code === "password");
    assert.equal((await inspect(f.bytes, f.user)).pages.length, 2);
  }
});
