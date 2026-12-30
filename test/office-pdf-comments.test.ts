// Office → PDF comments (src/office/pdf/comments.ts): the file's own annotations read with author, date and replies;
// new notes, replies and text markup written as real annotations that pdf.js (and so other readers) see as comments.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, PDFString, StandardFonts } from "@cantoo/pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { pdfDate } from "../src/office/pdf/comments.ts";
import type { Mark, NoteObj, PageRef } from "../src/office/pdf/model.ts";
import { reopen } from "./office-pdf-helpers.ts";

const N = (s: string) => PDFName.of(s);
/** A page with words, a sticky note from someone else with a reply, and a highlight. */
async function commented(): Promise<Uint8Array> {
  const doc = await PDFDocument.create(), p = doc.addPage([400, 400]), font = await doc.embedFont(StandardFonts.Helvetica), ctx = doc.context;
  p.drawText("Please check the totals", { x: 40, y: 300, size: 14, font });
  const note = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [300, 300, 320, 320], T: PDFHexString.fromText("Pat Reviewer"), Contents: PDFHexString.fromText("Is this right?"), M: PDFString.of("D:20260301093000-08'00'"), C: [1, 0.8, 0] }));
  const popup = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Popup", Rect: [320, 200, 400, 300], Parent: note }));
  (ctx.lookup(note) as PDFDict).set(N("Popup"), popup);
  const reply = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [300, 300, 320, 320], IRT: note, RT: "R", T: PDFHexString.fromText("Sam"), Contents: PDFHexString.fromText("Yes, checked.") }));
  const hl = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Highlight", Rect: [40, 296, 200, 314], QuadPoints: [40, 314, 200, 314, 40, 296, 200, 296], T: PDFHexString.fromText("Pat Reviewer"), C: [1, 1, 0] }));
  p.node.set(N("Annots"), ctx.obj([note, popup, reply, hl]));
  return doc.save();
}
const page0: PageRef[] = [{ id: "b0", src: "base", index: 0, rot: 0, box: [0, 0, 400, 400], rotate: 0 }];
async function pdfjsAnnots(bytes: Uint8Array) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 }), pdf = await task.promise;
  try { return ((await (await pdf.getPage(1)).getAnnotations()) as any[]).filter((a) => a.subtype !== "Popup").map((a) => ({ id: a.id, type: a.subtype, author: a.titleObj?.str ?? "", text: a.contentsObj?.str ?? "", inReplyTo: a.inReplyTo ?? null, hasAppearance: a.hasAppearance })); }
  finally { await task.destroy(); }
}

test("the file's comments are read with who wrote them, when, and the replies", async () => {
  const info = await inspect(await commented());
  assert.deepEqual(info.comments.map((c) => [c.kind, c.author, c.text, !!c.replyTo]), [["Text", "Pat Reviewer", "Is this right?", false], ["Text", "Sam", "Yes, checked.", true], ["Highlight", "Pat Reviewer", "", false]]);
  assert.equal(info.comments[1].replyTo, info.comments[0].key);
  assert.equal(info.comments[0].date, "2026-03-01T17:30:00.000Z");
  assert.equal(pdfDate("D:2026"), "2026-01-01T00:00:00.000Z");
});

test("new notes and replies are real annotations with the owner's name; a removed comment takes its popup and replies with it", async () => {
  const src = await commented(), info = await inspect(src), note = info.comments[0].key, hl = info.comments[2].key;
  const date = "2026-03-09T18:00:00.000Z";
  const mine: NoteObj = { id: "n1", page: "b0", type: "note", x: 100, y: 200, w: 20, h: 20, rot: 0, text: "Total is off by $12", author: "Kira Owner", date, color: "#ffd84a" };
  const replyMine: NoteObj = { ...mine, id: "n2", text: "Fixed in v2", replyTo: "n1" };
  const replyOld: NoteObj = { ...mine, id: "n3", text: "Agreed, thanks", replyTo: hl };
  const mark: Mark = { id: "m1", page: "b0", type: "mark", kind: "strike", color: "#c7392b", rects: [[40, 304, 60, 1]], text: [[40, 296, 60, 18]], author: "Kira Owner", date };
  const out = await applyEdits(src, { pages: page0, objects: [mine, replyMine, replyOld, mark], form: {}, dropAnnots: [note], author: "Kira Owner" });
  const after = await inspect(out);
  assert.deepEqual(after.comments.map((c) => [c.kind, c.author, c.text]), [["Highlight", "Pat Reviewer", ""], ["StrikeOut", "Kira Owner", ""], ["Text", "Kira Owner", "Total is off by $12"], ["Text", "Kira Owner", "Fixed in v2"], ["Text", "Kira Owner", "Agreed, thanks"]]);
  const byText = (t: string) => after.comments.find((c) => c.text === t)!;
  assert.equal(byText("Fixed in v2").replyTo, byText("Total is off by $12").key, "a reply to a note made in the same save");
  assert.equal(byText("Agreed, thanks").replyTo, after.comments[0].key, "a reply to a comment that was in the file");
  const doc = await reopen(out), annots = doc.getPage(0).node.Annots()!.asArray().map((r) => doc.context.lookup(r) as PDFDict);
  assert.ok(!annots.some((a) => (a.lookup(N("Contents")) as PDFHexString | undefined)?.decodeText?.() === "Yes, checked."), "the removed note's reply went with it");
  assert.equal(annots.filter((a) => a.get(N("Subtype")) === N("Popup")).length, 1, "the removed note's popup went; the new note has its own");
  const fresh = annots.find((a) => (a.lookup(N("Contents")) as PDFHexString | undefined)?.decodeText?.() === "Total is off by $12")!;
  assert.ok(fresh.lookup(N("AP"), PDFDict).lookup(N("N")), "the new note has an appearance, so every reader draws its icon");
  assert.ok(fresh.lookup(N("Popup")) instanceof PDFDict);
  assert.match((fresh.lookup(N("M")) as PDFString).decodeText(), /^D:20260309180000Z$/);
  // pdf.js sees them as comments, with their authors and the reply chain
  const seen = await pdfjsAnnots(out);
  const pNote = seen.find((a) => a.text === "Total is off by $12")!, pReply = seen.find((a) => a.text === "Fixed in v2")!;
  assert.equal(pNote.author, "Kira Owner"); assert.equal(pReply.inReplyTo, pNote.id);
  assert.ok(seen.some((a) => a.type === "StrikeOut" && a.author === "Kira Owner"));
});
