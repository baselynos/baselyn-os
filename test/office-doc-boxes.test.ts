// The words inside a text box (textbox.ts: both copies Word keeps, the DrawingML one and its VML fallback, changed
// together; the rest of the shape untouched), bookmarks (xref.ts: Word's read with the words they mark, new ones
// numbered by the writer) and cross-references (a REF / PAGEREF field to a heading's bookmark, Word's own or a new
// _Ref one written around the heading, or to a bookmark).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { newModel, type DocModel, type PNode } from "../src/office/doc/model.ts";
import { boxLines, setBoxLines } from "../src/office/doc/textbox.ts";
import { bookmarks, markXml, markerOf, okMarkName, refIsland, refOf, refTargets, refUpdates, setRefResult } from "../src/office/doc/xref.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { getSchema } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import { docExtensions, islandIds, stripForeign } from "../src/office/doc/extensions.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/doc/${name}.docx`, import.meta.url)));
const parts = async (m: DocModel) => Object.fromEntries(Object.entries(unzipSync(await exportDocx(m))).map(([k, v]) => [k, strFromU8(v)]));
const nodes = (n: PNode, out: PNode[] = []) => { out.push(n); for (const c of n.content ?? []) nodes(c, out); return out; };
const BOXES = /<w:txbxContent\b[^>]*>[\s\S]*?<\/w:txbxContent>/g;

test("a text box's words: both of Word's copies change, the shape around them doesn't", async () => {
  const r = importDocx(fixture("word-shapes-columns"));
  const box = nodes(r.model.doc).find((n) => n.type === "island" && n.attrs!.kind === "textbox")!;
  const xml = r.model.source!.islands[box.attrs!.id];
  assert.deepEqual(boxLines(xml), ["Inside a text box"]);
  assert.equal((xml.match(BOXES) ?? []).length, 2, "Word wrote the words twice: the shape and its VML fallback");
  box.attrs = { ...box.attrs, edit: ["Moved to the left", "Second\tline & more"], text: "Moved to the left Second line & more" };
  const d = (await parts(r.model))["word/document.xml"];
  assert.doesNotMatch(d, /Inside a text box/);
  const copies = d.match(BOXES)!;
  assert.equal(copies.length, 2);
  for (const c of copies) assert.match(c, /<w:p>(?:<w:pPr>[\s\S]*?<\/w:pPr>)?<w:r>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t xml:space="preserve">Moved to the left<\/w:t><\/w:r><\/w:p><w:p>(?:<w:pPr>[\s\S]*?<\/w:pPr>)?<w:r>(?:<w:rPr>[\s\S]*?<\/w:rPr>)?<w:t xml:space="preserve">Second<\/w:t><w:tab\/><w:t xml:space="preserve">line &amp; more<\/w:t><\/w:r><\/w:p>/);
  // everything but the words is as Word wrote it
  const start = d.indexOf(copies[0]) - 1, shape = (s: string) => s.replace(BOXES, "");
  const at = d.lastIndexOf("<mc:AlternateContent", start), out = d.indexOf("</mc:AlternateContent>", start) + 22;
  assert.equal(shape(d.slice(at, out)), shape(xml.slice(xml.indexOf("<mc:AlternateContent"), xml.lastIndexOf("</mc:AlternateContent>") + 22)));
  // read back: the new words
  const back = importDocx(await exportDocx(r.model));
  const again = nodes(back.model.doc).find((n) => n.type === "island" && n.attrs!.kind === "textbox")!;
  assert.deepEqual(boxLines(back.model.source!.islands[again.attrs!.id]), ["Moved to the left", "Second\tline & more"]);
});

test("a text box holding more than plain words is left to Word", () => {
  const wrap = (inner: string) => `<w:r><w:drawing><wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx></w:drawing></w:r>`;
  assert.deepEqual(boxLines(wrap(`<w:p><w:r><w:t>Plain</w:t><w:tab/><w:t>words</w:t></w:r></w:p><w:p/>`)), ["Plain\twords", ""]);
  for (const inner of [`<w:tbl/>`, `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>`, `<w:p><w:hyperlink r:id="x"><w:r><w:t>a</w:t></w:r></w:hyperlink></w:p>`, `<w:p><w:commentRangeStart w:id="0"/></w:p>`, `<w:p><w:ins w:id="1"><w:r><w:t>a</w:t></w:r></w:ins></w:p>`, `<w:p><w:r><w:t>a</w:t><w:br/><w:t>b</w:t></w:r></w:p>`])
    assert.equal(boxLines(wrap(inner)), null, inner);
  // an empty line is an empty paragraph with the box's paragraph properties
  assert.equal(setBoxLines(wrap(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>x</w:t></w:r></w:p>`), ["One", ""]), wrap(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">One</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>`));
});

test("a cross-reference to Word's heading uses its bookmark; to a new heading, a _Ref bookmark around it", async () => {
  const r = importDocx(fixture("word-toc-fields"));
  const targets = refTargets(r.model.doc, r.model.source!.islands);
  const method = targets.find((t) => t.text === "Method")!;
  assert.match(method.mark ?? "", /^_Toc\d+$/, "the heading's own _Toc bookmark");
  const para = nodes(r.model.doc).find((n) => n.type === "paragraph" && nodes(n).some((t) => t.type === "text" && t.text))!;
  para.content = [...para.content!, { type: "text", text: " See " }, { type: "island", attrs: refIsland(`${r.model.source!.tag}:xr1`, "text", method.mark!, "Method") }, { type: "text", text: " on page " }, { type: "island", attrs: refIsland(`${r.model.source!.tag}:xr2`, "page", method.mark!, "2") }];
  const d = (await parts(r.model))["word/document.xml"];
  assert.match(d, new RegExp(`<w:t xml:space="preserve"> See </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF ${method.mark} \\\\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t xml:space="preserve">Method</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`));
  assert.match(d, new RegExp(`PAGEREF ${method.mark} \\\\h `));
  assert.equal((d.match(new RegExp(`w:name="${method.mark}"`, "g")) ?? []).length, 1, "the heading's bookmark isn't repeated");
  const back = importDocx(await exportDocx(r.model));
  const edited = nodes(back.model.doc).find((n) => n.type === "paragraph" && nodes(n).some((t) => t.text === " See "))!;
  assert.deepEqual(nodes(edited).filter((n) => n.type === "island").map((f) => [f.attrs!.label, f.attrs!.text]), [["REF field", "Method"], ["PAGEREF field", "2"]]);

  // a document of its own: the heading gets the bookmark the field points at
  const m = newModel();
  m.doc = { type: "doc", content: [{ type: "heading", attrs: { level: 1, tocMark: "_Ref123456789" }, content: [{ type: "text", text: "Scope" }] }, { type: "paragraph", content: [{ type: "text", text: "As in " }, { type: "island", attrs: refIsland("new:xr1", "text", "_Ref123456789", "Scope") }] }] };
  const n = (await parts(m))["word/document.xml"];
  assert.match(n, /<w:bookmarkStart w:id="(\d+)" w:name="_Ref123456789"\/><w:r><w:t>Scope<\/w:t><\/w:r><w:bookmarkEnd w:id="\1"\/>/);
  assert.match(n, /<w:instrText xml:space="preserve"> REF _Ref123456789 \\h <\/w:instrText>/);
  const reread = importDocx(await exportDocx(m)).model;
  assert.deepEqual(refTargets(reread.doc, reread.source!.islands).map((t) => [t.text, t.mark]), [["Scope", "_Ref123456789"]], "read back, the heading's bookmark is found again");
});

test("pasting: this file's kept pieces move once, never twice; a cross-reference can be copied; another file's are left out", () => {
  const schema = getSchema(docExtensions());
  const isl = (id: string, xml?: string) => schema.nodes.island.create({ id, kind: "field", label: "Field", text: "x", ...(xml ? { xml } : {}) });
  const para = (...k: any[]) => schema.nodes.paragraph.create(null, k);
  const doc = schema.nodes.doc.create(null, [para(schema.text("a "), isl("t1:5"))]);
  const slice = new Slice(Fragment.from(para(isl("t1:5"), isl("t1:6"), isl("t1:xr1", "<w:r/>"), isl("other:7"))), 0, 0);
  const kept = (s: Slice) => { const ids: string[] = []; s.content.descendants((n) => { if (n.type.name === "island") ids.push(n.attrs.id); return true; }); return ids; };
  assert.deepEqual(kept(stripForeign(slice, "t1", islandIds(doc))), ["t1:6", "t1:xr1"], "t1:5 is still in the document: a copy is left out");
  assert.deepEqual(kept(stripForeign(slice, "t1", new Set())), ["t1:5", "t1:6", "t1:xr1"], "cut first: it moves");
  const again = kept(stripForeign(slice, "t1", new Set(["t1:5", "t1:xr1"])));
  assert.equal(again.length, 2);
  assert.match(again[1], /^t1:xr1~\w+$/, "a copied cross-reference is a new one (the writer writes each id once)");
});

test("bookmarks: Word's listed with their words, a new one numbered apart from every other, its page from the layout", async () => {
  const r = importDocx(fixture("word-toc-fields"));
  assert.deepEqual(bookmarks(r.model.doc, r.model.source!.islands).map((b) => b.name), ["timing"], "Word's own _Toc ones are hidden, as in Word's list");
  assert.ok(okMarkName("Budget_2026") && !okMarkName("2026") && !okMarkName("has space") && !okMarkName("_hidden") && !okMarkName("x".repeat(41)));
  assert.deepEqual(markerOf('<w:bookmarkStart w:name="a&amp;b" w:id="7"/>'), { start: true, id: "7", name: "a&b" });
  // a new bookmark around a heading's words, and a cross-reference to it
  const tag = r.model.source!.tag, x = markXml("Errors");
  const para = nodes(r.model.doc).find((n) => n.type === "paragraph" && nodes(n).some((t) => t.text === "Errors fell by a third."))!;
  para.content = [{ type: "islandMark", attrs: { id: `${tag}:bm1s`, kind: "bookmark", xml: x.start } }, { type: "text", text: "Errors fell by a third." }, { type: "islandMark", attrs: { id: `${tag}:bm1e`, kind: "bookmark", xml: x.end } }, { type: "text", text: " (" }, { type: "island", attrs: refIsland(`${tag}:xr9`, "page", "Errors", "1") }, { type: "text", text: ")" }];
  assert.deepEqual(bookmarks(r.model.doc, r.model.source!.islands).find((b) => b.name === "Errors"), { name: "Errors", text: "Errors fell by a third." });
  const d = (await parts(r.model))["word/document.xml"];
  const m = /<w:bookmarkStart w:id="(\d+)" w:name="Errors"\/><w:r><w:t(?: xml:space="preserve")?>Errors fell by a third.<\/w:t><\/w:r><w:bookmarkEnd w:id="(\d+)"\/>/.exec(d)!;
  assert.ok(m, "the bookmark around the words");
  assert.equal(m[1], m[2], "its start and end share a number");
  assert.equal((d.match(new RegExp(`<w:bookmarkStart w:id="${m[1]}"`, "g")) ?? []).length, 1, "no other bookmark has that number");
  assert.match(d, /PAGEREF Errors \\h /);
  const back = importDocx(await exportDocx(r.model));
  assert.deepEqual(bookmarks(back.model.doc, back.model.source!.islands).find((b) => b.name === "Errors"), { name: "Errors", text: "Errors fell by a third." }, "read back");

  // the page a bookmark lands on, as the PDF lays it out
  const doc = newModel();
  const y = markXml("Later");
  doc.doc = { type: "doc", content: [
    ...Array.from({ length: 40 }, () => ({ type: "paragraph", content: [{ type: "text", text: "Filler words that take up room on the first page of this document, line after line. ".repeat(2) }] })),
    { type: "paragraph", content: [{ type: "text", text: "Here " }, { type: "islandMark", attrs: { id: "new:bs", xml: y.start } }, { type: "text", text: "it is" }, { type: "islandMark", attrs: { id: "new:be", xml: y.end } }] },
  ] };
  const markPages: Record<string, number> = {};
  const pdf = await exportPdf(doc, { markPages });
  assert.ok(markPages.Later > 1, `on a later page (${markPages.Later})`);
  void pdf;
});

test("updating cross-references, as Word's F9: each result from where its heading or bookmark is now", async () => {
  const r = importDocx(fixture("word-toc-fields"));
  const tag = r.model.source!.tag, islands = r.model.source!.islands;
  const word = nodes(r.model.doc).find((n) => n.type === "island" && /PAGEREF timing/.test(islands[n.attrs!.id] ?? ""))!;
  assert.deepEqual(refOf(islands[word.attrs!.id]), { kind: "page", name: "timing" });
  // Word's PAGEREF says 1; push the bookmarked words onto page 2, and rename the heading a REF made here points at
  const method = refTargets(r.model.doc, islands).find((t) => t.text === "Method")!;
  const timed = nodes(r.model.doc).find((n) => n.type === "paragraph" && nodes(n).some((t) => t.text?.startsWith("We timed")))!;
  r.model.doc.content!.splice(r.model.doc.content!.indexOf(timed), 0, { type: "pageBreak" });
  const head = nodes(r.model.doc).find((n) => n.type === "heading" && nodes(n).some((t) => t.text === "Method"))!;
  head.content = head.content!.map((c) => (c.text === "Method" ? { ...c, text: "Method used" } : c));
  timed.content!.push({ type: "island", attrs: refIsland(`${tag}:xr5`, "text", method.mark!, "Method") });
  const headingPages: number[] = [], markPages: Record<string, number> = {};
  await exportPdf(r.model, { headingPages, markPages });
  assert.equal(markPages.timing, 2, "the bookmarked words are on page 2 now");
  const next = refUpdates(r.model.doc, islands, headingPages, markPages);
  assert.deepEqual(next.get(word.attrs!.id)?.text, "2");
  assert.deepEqual(next.get(`${tag}:xr5`)?.text, "Method used");
  for (const n of nodes(r.model.doc)) { const u = n.type === "island" ? next.get(n.attrs!.id) : undefined; if (u) n.attrs = { ...n.attrs, text: u.text, xml: u.xml }; }
  const d = (await parts(r.model))["word/document.xml"];
  assert.match(d, /PAGEREF timing \\h <\/w:instrText><\/w:r><w:r><w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:rPr><w:noProof\/><\/w:rPr><w:t xml:space="preserve">2<\/w:t><\/w:r><w:r><w:fldChar w:fldCharType="end"\/><\/w:r>/, "Word's field keeps its code and formatting, with the new page");
  assert.match(d, new RegExp(`REF ${method.mark} \\\\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t xml:space="preserve">Method used</w:t>`));
  assert.equal(refUpdates(importDocx(await exportDocx(r.model)).model.doc, importDocx(await exportDocx(r.model)).model.source!.islands, headingPages, markPages).size, 0, "read back, nothing is out of date");
  assert.equal(setRefResult('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>', "x"), null, "a field holding another is left alone");

  // words typed after a heading's end land outside Word's bookmark: a REF to it shows only what the bookmark marks, as
  // Word's own update did (Word's PDF of such a file says "See Findings", not "See Findings in short")
  const f = importDocx(fixture("word-toc-fields")).model, fi = f.source!.islands;
  const findings = nodes(f.doc).find((n) => n.type === "heading" && nodes(n).some((t) => t.text === "Findings"))!;
  findings.content!.push({ type: "text", text: " in short" });
  const target = refTargets(f.doc, fi).find((t) => t.text === "Findings in short")!;
  nodes(f.doc).find((n) => n.type === "paragraph" && nodes(n).some((t) => t.text?.startsWith("We timed")))!.content!.push({ type: "island", attrs: refIsland(`${f.source!.tag}:xr6`, "text", target.mark!, "stale") });
  assert.equal(refUpdates(f.doc, fi, [], {}).get(`${f.source!.tag}:xr6`)?.text, "Findings");
});
