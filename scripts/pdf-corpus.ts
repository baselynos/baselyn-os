#!/usr/bin/env -S node --experimental-strip-types
// The PDF compatibility corpus written out (Mac or Linux, for building Office): every synthetic file of
// test/office-pdf-corpus.ts and what each save path makes of it, into one folder, with a manifest of what each file
// should show (the filled check box, the text, whether a signature should hold), for opening in other readers by hand;
// then the government-style forms (test/office-pdf-govforms.ts), as they come, filled, filled by an agent and
// flattened, with every value, check box and radio pick Acrobat should show; then flat forms and their fillable copies
// (Find fields), with how many fields each has and each comb's MaxLen.
// Synthetic files only: nothing of anyone's is read or written. Signs with a throwaway certificate made for the run.
//
//   node --experimental-strip-types scripts/pdf-corpus.ts <folder> [--pdfkit]
//
// --pdfkit also reads every file with PDFKit (scripts/pdfkit-check.swift) and puts what it saw in the manifest.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sign } from "node:crypto";

const args = process.argv.slice(2), dir = args.find((a) => !a.startsWith("--")), withKit = args.includes("--pdfkit");
if (!dir) { console.error("usage: node --experimental-strip-types scripts/pdf-corpus.ts <folder> [--pdfkit]"); process.exit(2); }
process.env.BWOS_DATA ??= mkdtempSync(join(tmpdir(), "bwos-corpus-data-")); // (the signing code's data folder: a throwaway one)
const { corpus } = await import("../test/office-pdf-corpus.ts");
const { savePaths } = await import("../test/office-pdf-compat-paths.ts");
const { issue } = await import("../test/office-cac-helpers.ts");
const { pdfkit } = await import("../test/office-pdf-readers.ts");
const { inspect } = await import("../src/office/pdf/ops.ts");
const { signPdfAs, verify } = await import("../server/office-sign.ts");

const out = resolve(dir);
mkdirSync(out, { recursive: true });
const me = issue("Corpus Signer"), id = { chain: [me.cert], kind: "rsa" as const, sign: async (a: Buffer) => sign("sha256", a, me.key) };
const signer = { sign: (pdf: Buffer, place: { page: number; rect: [number, number, number, number]; reason: string; location: string }) => signPdfAs(id, pdf, place) };
const files = await corpus(), plain = files.find((f) => f.name === "plain")!.bytes;
files.push({ name: "signed", bytes: Uint8Array.from(await signPdfAs(id, Buffer.from(plain), { page: 0, rect: [400, 100, 150, 40], reason: "", location: "" })), pages: 2, notes: "signed with a throwaway certificate", form: files[0].form });
const manifest: Record<string, unknown>[] = [];
for (const f of files) {
  writeFileSync(join(out, `${f.name}.pdf`), f.bytes);
  manifest.push({ file: `${f.name}.pdf`, notes: f.notes, ...(f.user ? { password: f.user } : {}), ...(f.owner ? { ownerPassword: f.owner } : {}), ...(withKit ? { pdfkit: pdfkit(f.bytes, { password: f.user }).opened } : {}) });
  const info = await inspect(f.bytes, f.user);
  for (const p of savePaths(f, plain, info, signer)) {
    const name = `${f.name} -- ${p.name}.pdf`;
    try {
      const b = await p.run();
      writeFileSync(join(out, name), b);
      const sigs = verify(Buffer.from(b)).signatures.map((s: { valid: boolean }) => s.valid);
      manifest.push({ file: name, pages: p.pages, unchangedPages: p.same.map(([, o]) => o + 1), ...(p.name === "fill" && f.form ? { checked: f.form.check, text: { [f.form.text]: "Grace Hopper" } } : {}), signatures: sigs, ...(withKit ? { pdfkit: pdfkit(b).opened } : {}) });
    } catch (e: any) { manifest.push({ file: name, refused: String(e?.message ?? e) }); }
  }
}
// the government-style forms (test/office-pdf-govforms.ts): each as it comes, filled as the editor saves it, filled by
// an agent, and flattened, with what Acrobat should show (every value, every check box on or off, each radio's pick)
const { GOV_FORMS } = await import("../test/office-pdf-govforms.ts");
const { applyEdits } = await import("../src/office/pdf/ops.ts");
const { fillFile } = await import("../src/office/pdf/agentform.ts");
for (const g of GOV_FORMS) {
  const src = await g.build(), want = { text: g.expect.text, checks: g.expect.on, unchecked: g.expect.off, radio: g.expect.radio };
  writeFileSync(join(out, `${g.name}.pdf`), src);
  manifest.push({ file: `${g.name}.pdf`, notes: `${g.notes} (as it comes)`, pages: g.pages, ...(withKit ? { pdfkit: pdfkit(src).opened } : {}) });
  for (const [how, run, expect] of [
    ["fill", () => applyEdits(src, { pages: null, objects: [], form: g.fill }), want],
    ["agent fill", async () => (await fillFile(src, g.fill)).bytes!, want],
    ["flatten", () => applyEdits(src, { pages: null, objects: [], form: g.fill, flattenForm: true }), { noFields: true }],
  ] as const) {
    const name = `${g.name} -- ${how}.pdf`;
    try {
      const b = await run();
      writeFileSync(join(out, name), b);
      manifest.push({ file: name, notes: `${g.name}: ${how}`, pages: g.pages, ...expect, ...(withKit ? { pdfkit: pdfkit(b).opened } : {}) });
    } catch (e: any) { manifest.push({ file: name, refused: String(e?.message ?? e) }); }
  }
}
// flat forms (test/office-pdf-flatforms.ts) and their scanned copies: as they come (no fields), and made fillable by
// Find fields (findfields.ts) with a name typed in and the first check square ticked: every field there, combs with
// their MaxLen, the values where they should be
const { FLAT_FORMS, scanned } = await import("../test/office-pdf-flatforms.ts");
const { findFields, makeFillable } = await import("../src/office/pdf/ops.ts");
for (const ff of FLAT_FORMS) for (const scan of [false, true]) {
  const stem = `flat ${ff.name}${scan ? " (scan)" : ""}`, src = scan ? await scanned(await ff.build()) : await ff.build();
  writeFileSync(join(out, `${stem}.pdf`), src);
  const had = (await (await import("@cantoo/pdf-lib")).PDFDocument.load(src)).getForm().getFields().length;
  manifest.push({ file: `${stem}.pdf`, notes: `${stem}: as it comes`, pages: 1, fieldCount: had, ...(withKit ? { pdfkit: pdfkit(src).opened } : {}) });
  const name = `${stem} -- fillable.pdf`;
  try {
    const found = await findFields(src), firstText = found.find((f) => f.kind === "text"), firstCheck = found.find((f) => f.kind === "check");
    const r = await makeFillable(src, null, found.map((f) => ({ ...f, value: f === firstText ? "Ada Quill" : f === firstCheck ? true : undefined })));
    const fieldOf = (f: typeof found[number] | undefined) => (f ? r.fields[found.indexOf(f)].name : null);
    writeFileSync(join(out, name), r.bytes);
    manifest.push({ file: name, notes: `${stem}: made fillable (${r.fields.length} fields)`, pages: 1, fieldCount: had + r.fields.length,
      ...(firstText ? { text: { [fieldOf(firstText)!]: "Ada Quill" } } : {}), ...(firstCheck ? { checks: [fieldOf(firstCheck)!] } : {}),
      combs: Object.fromEntries(r.fields.filter((f) => f.kind === "comb").map((f) => [f.name, f.cells])), ...(withKit ? { pdfkit: pdfkit(r.bytes).opened } : {}) });
  } catch (e: any) { manifest.push({ file: name, refused: String(e?.message ?? e) }); }
}
// a routed form (countersigning, gap list #1): the soldier fills his block and signs (his box locks it); the supervisor
// fills hers after his signature and signs her box; and one countersigned with nothing changed. Acrobat should show
// every signature valid (signatureValidate) and the values where they are
const { routed, place, addDss } = await import("../test/office-pdf-routed.ts");
const soldier = issue("Corpus Soldier"), supervisor = issue("Corpus Supervisor"), as = (w: typeof me) => ({ chain: [w.cert], kind: "rsa" as const, sign: async (a: Buffer) => sign("sha256", a, w.key) });
const look = (n: string) => ({ lines: [`Digitally signed by ${n}`, "Date: 2026-10-13"] });
const r = await routed(), soldierText = { "Soldier name": "Ada Quill", "Soldier date": "10/13/2026", "Soldier days": "5" };
const s1 = await signPdfAs(as(soldier), Buffer.from(await applyEdits(r.bytes, { pages: null, objects: [], form: soldierText })), place(r.boxes[0], look("Corpus Soldier")));
const filled = Buffer.from(await applyEdits(s1, { pages: null, objects: [], form: { "Supervisor name": "Grace Hopper", "Supervisor approves": true } }));
const s2 = await signPdfAs(as(supervisor), filled, place(r.boxes[1], look("Corpus Supervisor")));
const clean = await signPdfAs(as(supervisor), s1, place(r.boxes[1], look("Corpus Supervisor")));
// (countersigning round 2) certified at level 2: the supervisor's remarks (multi-line, auto size) and her unit (a list
// box) filled after it, then her signature; and validation data added as Acrobat's Add Verification Information adds
// it (the document security store), then her signature after it
const x = await routed({ soldierLock: null, extras: true });
const c1 = await signPdfAs(as(soldier), Buffer.from(await applyEdits(x.bytes, { pages: null, objects: [], form: soldierText })), { ...place(x.boxes[0], look("Corpus Soldier")), certify: 2 });
const listed = Buffer.from(await applyEdits(c1, { pages: null, objects: [], form: { "Supervisor remarks": "Mission complete", "Supervisor unit": ["Golf"] } }));
const c2 = await signPdfAs(as(supervisor), listed, place(x.boxes[1], look("Corpus Supervisor")));
const withDss = await addDss(s1, [soldier], { extensions: true }), c3 = await signPdfAs(as(supervisor), withDss, place(r.boxes[1], look("Corpus Supervisor")));
for (const [name, b, notes, extra] of [
  ["routed -- soldier signed", s1, "a routed form: the soldier's block filled and signed, his box locking it", { text: soldierText }],
  ["routed -- supervisor filled", filled, "the supervisor's block filled after the soldier's signature (appended)", { text: { ...soldierText, "Supervisor name": "Grace Hopper" }, checks: ["Supervisor approves"] }],
  ["routed -- countersigned", s2, "the supervisor's signature after the soldier's, each drawn in its own box", { text: { ...soldierText, "Supervisor name": "Grace Hopper" }, checks: ["Supervisor approves"] }],
  ["routed -- countersigned as it was", clean, "the supervisor's signature after the soldier's, nothing filled in", { text: soldierText }],
  ["routed -- certified, list and remarks filled", listed, "certified at level 2; the supervisor's remarks (multi-line, auto size: its /DA still 0 Tf) and her unit (a list box: Golf picked) filled after it (appended)", { text: { ...soldierText, "Supervisor remarks": "Mission complete" } }],
  ["routed -- certified, list and remarks, countersigned", c2, "the same, then the supervisor's signature", { text: { ...soldierText, "Supervisor remarks": "Mission complete" } }],
  ["routed -- validation data added", withDss, "the soldier's signature, then validation data as Acrobat's Add Verification Information adds it (the document security store, Adobe's extension level 5)", { text: soldierText }],
  ["routed -- validation data, countersigned", c3, "the same, then the supervisor's signature", { text: soldierText }],
] as const) {
  writeFileSync(join(out, `${name}.pdf`), b);
  manifest.push({ file: `${name}.pdf`, notes, pages: 1, signatures: verify(b).signatures.map((x: { valid: boolean }) => x.valid), ...extra, ...(withKit ? { pdfkit: pdfkit(b).opened } : {}) });
}
// gap list #6: password-protected copies (AES-256, revision 6) of a filled government-style form. One with restrictions
// only opens without a password, so pdf-check reads it (every value; Acrobat's Document Properties > Security should show
// printing at low resolution only, no copying, no changes and no page assembly, comments and filling in allowed); one
// with an open password is listed with it, and pdf-check skips it (no password is ever typed into Acrobat): the owner opens
// it by hand with "corpus-open" (it asks), and "corpus-owner" lifts the restrictions
const { protectCopy } = await import("../src/office/pdf/ops.ts");
const g0 = GOV_FORMS[0], filled0 = await applyEdits(await g0.build(), { pages: null, objects: [], form: g0.fill }), want0 = { text: g0.expect.text, checks: g0.expect.on, unchecked: g0.expect.off, radio: g0.expect.radio };
const tight = { print: "low", copy: false, edit: false, comment: true, fill: true, assemble: false } as const;
for (const [name, b, notes, extra] of [
  ["protected -- restrictions only", await protectCopy(filled0, null, { open: "", owner: "corpus-owner", rights: tight }), `${g0.name} filled, then protected (AES-256, revision 6): opens without a password; printing at low resolution only, no copying, no changes, no page assembly; comments and filling in allowed (permissions password corpus-owner)`, { ownerPassword: "corpus-owner", pages: g0.pages, ...want0 }],
  ["protected -- open password", await protectCopy(filled0, null, { open: "corpus-open", owner: "corpus-owner", rights: tight }), `${g0.name} filled, then protected (AES-256, revision 6): asks for corpus-open; the same restrictions, lifted by corpus-owner`, { password: "corpus-open", ownerPassword: "corpus-owner", pages: g0.pages }],
] as const) {
  writeFileSync(join(out, `${name}.pdf`), b);
  manifest.push({ file: `${name}.pdf`, notes, ...extra, ...(withKit ? { pdfkit: pdfkit(b, { password: "password" in extra ? extra.password : undefined }).opened } : {}) });
}
writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
console.log(`${manifest.length} entries written to ${out} (manifest.json says what each should show)`);
