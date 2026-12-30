// Footnotes and endnotes (notes.ts, the noteRef node, the writer's notes parts, the PDF's foot of the page): read from
// Word with their words and number formats, inserted, edited and deleted, written back as Word writes notes
// (§17.11: footnotes.xml / endnotes.xml with their separators, the reference runs, settings' footnotePr), and printed
// at the foot of the page their number lands on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { toMarkdown, toText } from "../src/office/doc/markdown.ts";
import { newModel, type PNode } from "../src/office/doc/model.ts";
import { noteLabel, noteNumbers } from "../src/office/doc/notes.ts";

const parts = async (m: any) => Object.fromEntries(Object.entries(unzipSync(await exportDocx(m))).map(([k, v]) => [k, strFromU8(v)]));
const word = () => importDocx(new Uint8Array(readFileSync(new URL("./fixtures/office/doc/word-comments-notes.docx", import.meta.url))));
const refs = (doc: PNode) => { const out: PNode[] = []; const w = (n: PNode) => { if (n.type === "noteRef") out.push(n); n.content?.forEach(w); }; w(doc); return out; };
const words = (c: PNode[]) => c.map((b) => (b.content ?? []).map((n) => n.text ?? "").join("")).join("\n");

test("numbers as Word prints them: 1 2 3, i ii iii, a … aa, * † ‡ §", () => {
  assert.deepEqual([1, 2, 3, 4, 9, 14].map((n) => noteLabel(n, "lowerRoman")), ["i", "ii", "iii", "iv", "ix", "xiv"]);
  assert.deepEqual([1, 26, 27, 28].map((n) => noteLabel(n, "lowerLetter")), ["a", "z", "aa", "bb"]);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => noteLabel(n, "chicago")), ["*", "†", "‡", "§", "**"]);
  assert.deepEqual([3, 12].map((n) => noteLabel(n, "upperRoman")), ["III", "XII"]);
});

test("Word's notes read: a reference in the text, the words beside it, footnotes 1 2 3 and endnotes i ii iii", () => {
  const r = word(), rs = refs(r.model.doc);
  assert.deepEqual(rs.map((n) => [n.attrs!.kind, n.attrs!.id]), [["footnote", "1"], ["endnote", "1"]]);
  assert.equal(words(r.model.notes![rs[0].attrs!.nid].content), " Gawande, The Checklist Manifesto, 2009.");
  assert.equal(words(r.model.notes![rs[1].attrs!.nid].content), " An endnote at the end of the document.");
  const n = noteNumbers(r.model.doc, r.model.notePr);
  assert.deepEqual(rs.map((x) => n.get(x.attrs!.nid)), ["1", "i"]);
});

test("insert, edit and delete notes; Word's own parts rebuilt only as far as they changed", async () => {
  const r = word(), doc = r.model.doc, notes = r.model.notes!;
  const [foot, end] = refs(doc);
  // a second footnote after "closes the note", the first footnote edited, the endnote deleted
  const last = doc.content![3];
  last.content = [...last.content!, { type: "noteRef", attrs: { nid: "n-new", kind: "footnote" } }];
  notes["n-new"] = { nid: "n-new", kind: "footnote", content: [{ type: "paragraph", content: [{ type: "text", text: "A new note, made here." }] }] };
  const fp = notes[foot.attrs!.nid].content[0];
  fp.content = fp.content!.map((n) => (n.type === "text" ? { ...n, text: n.text!.replace("2009", "2009, chapter 2") } : n));
  const p3 = doc.content!.find((p) => p.content?.some((n) => n.type === "noteRef" && n.attrs?.nid === end.attrs!.nid))!;
  p3.content = p3.content!.filter((n) => !(n.type === "noteRef" && n.attrs?.nid === end.attrs!.nid));
  const out = await parts(r.model), d = out["word/document.xml"], fx = out["word/footnotes.xml"], ex = out["word/endnotes.xml"];
  // the text: the old reference as it was, the new one as Word writes one, the deleted one gone
  assert.match(d, /<w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:footnoteReference w:id="1"\/><\/w:r>/);
  assert.match(d, /<w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:footnoteReference w:id="2"\/><\/w:r><\/w:p>/);
  assert.doesNotMatch(d, /<w:endnoteReference/);
  // footnotes.xml: separators as they were, the edited note keeps its number mark, the new one gets Word's own
  assert.match(fx, /^<\?xml[^>]*\?>\s*<w:footnotes [^>]*><w:footnote w:type="separator" w:id="-1">.*?<\/w:footnote><w:footnote w:type="continuationSeparator" w:id="0">/s);
  assert.match(fx, /<w:footnote w:id="1"><w:p w14:paraId="387143C9"[^>]*><w:pPr><w:pStyle w:val="FootnoteText"\/><\/w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:footnoteRef\/><\/w:r><w:r><w:t xml:space="preserve"> Gawande, The Checklist Manifesto, 2009, chapter 2\.<\/w:t><\/w:r><\/w:p><\/w:footnote>/);
  assert.match(fx, /<w:footnote w:id="2"><w:p><w:pPr><w:pStyle w:val="FootnoteText"\/><\/w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:footnoteRef\/><\/w:r><w:r><w:t xml:space="preserve"> <\/w:t><\/w:r><w:r><w:t>A new note, made here\.<\/w:t><\/w:r><\/w:p><\/w:footnote><\/w:footnotes>$/);
  assert.equal((ex.match(/<w:endnote /g) ?? []).length, 2, "endnotes.xml keeps its separators, without the deleted note");
  // read back: the same notes
  const back = importDocx(await exportDocx(r.model));
  assert.deepEqual(refs(back.model.doc).map((n) => words(back.model.notes![n.attrs!.nid].content)), [" Gawande, The Checklist Manifesto, 2009, chapter 2.", " A new note, made here."]);
});

test("a new document's first footnote: the part, its separators, its style and where Word lists them", async () => {
  const m = newModel();
  m.doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "A claim" }, { type: "noteRef", attrs: { nid: "a", kind: "footnote" } }, { type: "text", text: " and another" }, { type: "noteRef", attrs: { nid: "b", kind: "endnote" } }, { type: "text", text: "." }] }] };
  m.notes = { a: { nid: "a", kind: "footnote", content: [{ type: "paragraph", content: [{ type: "text", text: "Source one." }] }] }, b: { nid: "b", kind: "endnote", content: [{ type: "paragraph", content: [{ type: "text", text: "Later." }] }] } };
  const out = await parts(m);
  const fx = out["word/footnotes.xml"];
  assert.match(fx, /<w:footnote w:type="separator" w:id="-1">.*<w:separator\/>.*<w:footnote w:type="continuationSeparator" w:id="0">.*<w:continuationSeparator\/>/s);
  assert.match(fx, /<w:footnote w:id="1"><w:p><w:pPr><w:pStyle w:val="FootnoteText"\/><\/w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:footnoteRef\/><\/w:r>/);
  assert.match(out["word/endnotes.xml"], /<w:endnote w:id="1">.*Later\./s);
  assert.match(out["word/document.xml"], /A claim<\/w:t><\/w:r><w:r><w:rPr><w:rStyle w:val="FootnoteReference"\/><\/w:rPr><w:footnoteReference w:id="1"\/><\/w:r>/);
  assert.match(out["word/styles.xml"], /w:styleId="FootnoteText"/);
  assert.match(out["word/styles.xml"], /w:styleId="FootnoteReference".*<w:vertAlign w:val="superscript"\/>/s);
  assert.match(out["[Content_Types].xml"], /PartName="\/word\/footnotes\.xml"/);
  assert.match(out["word/_rels/document.xml.rels"], /Target="footnotes\.xml"/);
  const back = importDocx(await exportDocx(m));
  assert.deepEqual(refs(back.model.doc).map((n) => [n.attrs!.kind, words(back.model.notes![n.attrs!.nid].content)]), [["footnote", " Source one."], ["endnote", " Later."]]);
  // Markdown and text carry them too
  assert.match(toMarkdown(m.doc, m), /A claim\[\^1\] and another\[\^i\]\.\n\n\[\^1\]: Source one\.\n\[\^i\]: Later\.\n$/);
  assert.match(toText(m.doc, m), /A claim\[1\] and another\[i\]\.\n\n----------\n\[1\] Source one\.\n\[i\] Later\.\n$/);
});

test("the PDF: a footnote at the foot of the page its number is on, endnotes after the text", async () => {
  const m = newModel();
  const long = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore. ";
  m.doc = { type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "First page claim" }, { type: "noteRef", attrs: { nid: "f1", kind: "footnote" } }, { type: "text", text: "." }] },
    ...Array.from({ length: 40 }, () => ({ type: "paragraph", content: [{ type: "text", text: long.repeat(2) }] })),
    { type: "paragraph", content: [{ type: "text", text: "Late claim" }, { type: "noteRef", attrs: { nid: "f2", kind: "footnote" } }, { type: "noteRef", attrs: { nid: "e1", kind: "endnote" } }] },
  ] };
  m.notes = { f1: { nid: "f1", kind: "footnote", content: [{ type: "paragraph", content: [{ type: "text", text: "Footnote on page one." }] }] }, f2: { nid: "f2", kind: "footnote", content: [{ type: "paragraph", content: [{ type: "text", text: "Footnote on a later page." }] }] }, e1: { nid: "e1", kind: "endnote", content: [{ type: "paragraph", content: [{ type: "text", text: "The endnote." }] }] } };
  const r = await exportPdf(m);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: r.bytes.slice(), verbosity: 0 }).promise;
  const where = async (re: RegExp) => { for (let p = 1; p <= doc.numPages; p++) for (const i of (await (await doc.getPage(p)).getTextContent()).items as any[]) if (re.test(i.str)) return { p, y: i.transform[5] }; return null; };
  const claim = await where(/First page claim/), note1 = await where(/Footnote on page one/), late = await where(/Late claim/), note2 = await where(/Footnote on a later page/), end = await where(/The endnote/);
  assert.ok(claim && note1 && late && note2 && end);
  assert.equal(note1!.p, claim!.p, "the footnote is on its reference's page");
  assert.ok(note1!.y < 100, "at the foot of the page");
  assert.ok(late!.p > 1 && note2!.p === late!.p && note2!.y < 100);
  assert.ok(end!.p >= late!.p && (end!.p > late!.p || end!.y < late!.y), "the endnote comes after the text");
});
