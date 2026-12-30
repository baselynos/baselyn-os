// Review round 30. A bookmark whose actions go to a page that's gone, then open a web page, keeps the web page: the
// chains are walked first, a go-to that can't go going alone (follow.ts pruneChain, as round 29 does for links), and
// only a bookmark with nothing left to do goes (tidy.ts, when pages are deleted; combine.ts bookmarkAction, Combine).
// It was taken out by its first go-to. A page jump with more after it is written back as its chain (outline.ts
// `chained`), never as the jump alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef, PDFString, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { applyEdits, forPrint, reorderPages } from "../src/office/pdf/ops.ts";
import { combine } from "../src/office/pdf/combine.ts";
import { explicitDest } from "../src/office/pdf/outline.ts";

const N = (s: string) => PDFName.of(s);
const save = (doc: PDFDocument) => doc.save({ updateFieldAppearances: false });

/** Three pages and bookmarks: to page 2 then a web page, a web page then page 2, page 2 alone, page 1 then a web page,
 *  page 2 by its /Dest, and a Clear all (no page of its own) with a bookmark to page 1 under it. */
async function marked() {
  const doc = await PDFDocument.create(), ctx = doc.context, pages = [1, 2, 3].map(() => doc.addPage([400, 300]));
  const act = (o: Record<string, unknown>) => ctx.register(ctx.obj(o as never));
  const uri = () => act({ S: "URI", URI: PDFString.of("https://example.com/") }), go = (p: PDFPage, next?: PDFRef) => act({ S: "GoTo", D: [p.ref, "Fit"], ...(next ? { Next: next } : {}) });
  const web2 = ctx.obj({ S: "URI", URI: PDFString.of("https://example.com/"), Next: go(pages[1]) });
  const items: [string, Record<string, unknown>][] = [
    ["2 then web", { A: go(pages[1], uri()) }],
    ["web then 2", { A: ctx.register(web2) }],
    ["2 alone", { A: go(pages[1]) }],
    ["1 then web", { A: go(pages[0], uri()) }],
    ["Dest 2", { Dest: [pages[1].ref, "Fit"] }],
    ["Clear", { A: act({ S: "ResetForm" }) }],
  ];
  const root = ctx.nextRef(), refs = items.map(() => ctx.nextRef()), kid = ctx.nextRef();
  items.forEach(([title, o], i) => ctx.assign(refs[i], ctx.obj({ Title: PDFString.of(title), Parent: root, ...(i ? { Prev: refs[i - 1] } : {}), ...(i < items.length - 1 ? { Next: refs[i + 1] } : {}), ...(title === "Clear" ? { First: kid, Last: kid, Count: 1 } : {}), ...o } as never)));
  ctx.assign(kid, ctx.obj({ Title: PDFString.of("kid 1"), Parent: refs[5], Dest: [pages[0].ref, "Fit"] }));
  ctx.assign(root, ctx.obj({ Type: "Outlines", First: refs[0], Last: refs[items.length - 1], Count: items.length }));
  doc.catalog.set(N("Outlines"), root);
  return save(doc);
}
/** Every bookmark, depth first: its title, then what it does ("page N" of the file, "web", "clear"; "nowhere" for a
 *  go-to to no page). */
function marks(doc: PDFDocument): string[] {
  const pages = doc.getPages(), out: string[] = [], at = (o: PDFObject | undefined) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
  const where = (d: PDFObject | undefined) => { const x = explicitDest(doc, d), q = pages.findIndex((p) => p.node === at(x?.get(0))); return q >= 0 ? `page ${q + 1}` : "nowhere"; };
  const walk = (it: PDFDict | undefined, depth: number) => {
    for (; it; it = it.lookupMaybe(N("Next"), PDFDict)) {
      const steps: string[] = [];
      if (it.has(N("Dest"))) steps.push(where(it.get(N("Dest"))));
      const chain = (o: PDFObject | undefined) => { const a = at(o); if (a instanceof PDFArray) { for (const x of a.asArray()) chain(x); return; } if (!(a instanceof PDFDict)) return; const s = a.get(N("S")); steps.push(s === N("URI") ? "web" : s === N("GoTo") ? where(a.get(N("D"))) : s === N("ResetForm") ? "clear" : String(s)); chain(a.get(N("Next"))); };
      chain(it.get(N("A")));
      out.push(`${"  ".repeat(depth)}${(it.lookup(N("Title")) as PDFString).decodeText()}: ${steps.join(", ")}`);
      walk(it.lookupMaybe(N("First"), PDFDict), depth + 1);
    }
  };
  walk(doc.catalog.lookupMaybe(N("Outlines"), PDFDict)?.lookupMaybe(N("First"), PDFDict), 0);
  return out;
}

test("R30 page 2 deleted: a bookmark that went to page 2 and then a web page keeps the web page; one with nothing left goes; a jump with more after it keeps its chain when the bookmarks are written again", async () => {
  const out = await PDFDocument.load(await reorderPages(await marked(), [0, 2]));
  assert.deepEqual(marks(out), ["2 then web: web", "web then 2: web", "1 then web: page 1, web", "Clear: clear", "  kid 1: page 1"]);
});

test("R30 combined with page 2 left out: the same, each go-to to its page here, and a bookmark naming the file's fields does nothing (a heading over its own bookmarks)", async () => {
  const src = await marked(), other = await PDFDocument.create(); other.addPage([400, 300]);
  const out = await PDFDocument.load(await combine([{ kind: "pdf", name: "other.pdf", bytes: await save(other) }, { kind: "pdf", name: "a.pdf", bytes: src, pages: [0, 2] }]));
  assert.deepEqual(marks(out), ["other: page 1", "a: page 2", "  2 then web: web", "  web then 2: web", "  1 then web: page 2, web", "  Clear: ", "    kid 1: page 2"]);
  const whole = await PDFDocument.load(await combine([{ kind: "pdf", name: "other.pdf", bytes: await save(other) }, { kind: "pdf", name: "a.pdf", bytes: src }]));
  assert.deepEqual(marks(whole), ["other: page 1", "a: page 2", "  2 then web: page 3, web", "  web then 2: web, page 3", "  2 alone: page 3", "  1 then web: page 2, web", "  Dest 2: page 3", "  Clear: ", "    kid 1: page 2"], "every page here: every step, each to its page here");
});

// ── A signed file's save is incremental or refused (countersigning review, P1 on office-pdf) ──
/** A two-page form with a signature value in a signature field (made up: its bytes aren't checked here). */
async function signedForm() {
  const doc = await PDFDocument.create(), ctx = doc.context, p1 = doc.addPage([300, 300]); doc.addPage([300, 300]);
  doc.getForm().createTextField("name").addToPage(p1, { x: 20, y: 200, width: 120, height: 18 });
  const sig = ctx.register(ctx.obj({ Type: "Sig", Filter: "Adobe.PPKLite", SubFilter: "adbe.pkcs7.detached", ByteRange: [0, 10, 20, 30], Contents: PDFString.of("00") }));
  const field = ctx.register(ctx.obj({ FT: "Sig", T: PDFString.of("Signature1"), V: sig, Type: "Annot", Subtype: "Widget", Rect: [20, 100, 160, 140], P: p1.ref, F: 132 }));
  (doc.catalog.lookup(N("AcroForm"), PDFDict).lookup(N("Fields"), PDFArray)).push(field);
  p1.node.addAnnot(field);
  return doc.save({ useObjectStreams: false });
}
const base = (i: number) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 0, 0], rotate: 0 });
const hasSig = async (b: Uint8Array) => Buffer.from(await (await PDFDocument.load(b)).save({ useObjectStreams: false })).includes("/ByteRange");

test("R30 a signed PDF is saved only by adding the changes after its signatures: Flatten, or pages deleted, is refused with a sentence and nothing written; an unsigned copy is asked for by name", async () => {
  const src = await signedForm();
  const filled = await applyEdits(src, { pages: null, objects: [], form: { name: "Ada" } } as never);
  assert.deepEqual(filled.subarray(0, src.length), src, "filling in goes after the signed revision, byte for byte");
  await assert.rejects(applyEdits(src, { pages: null, objects: [], form: { name: "Ada" }, flattenForm: true } as never), /Flattening the form of a signed PDF takes its signatures out\. Nothing was saved/);
  await assert.rejects(applyEdits(src, { pages: [base(0)], objects: [], form: {} } as never), /Moving, adding or deleting pages of a signed PDF breaks its signatures\. Nothing was saved/);
  await assert.rejects(applyEdits(src, { pages: [base(1), base(0)], objects: [], form: {} } as never), /Moving, adding or deleting pages/);
  const copy = await applyEdits(src, { pages: null, objects: [], form: { name: "Ada" }, flattenForm: true } as never, { dropSignatures: true });
  assert.equal(await hasSig(copy), false, "the unsigned copy carries no signature");
  assert.equal((await PDFDocument.load(copy)).catalog.has(N("AcroForm")) && (await PDFDocument.load(copy)).getForm().getFields().length > 0, false, "and its form is flattened");
  const pages = await applyEdits(src, { pages: [base(0)], objects: [], form: {} } as never, { dropSignatures: true });
  assert.equal((await PDFDocument.load(pages)).getPageCount(), 1);
  const printed = await forPrint(src, { pages: null, objects: [], form: {}, flattenForm: true } as never);
  assert.ok(printed.bytes.length > 0, "a printout isn't a save");
});
