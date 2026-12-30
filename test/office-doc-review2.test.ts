// Regressions from a second review of Documents (each probe reproduced the fault before its fix), and the two guards
// that close whole classes of them: A, one way to add into a part's root element, self-closing roots included; B, a
// save refused unless every part the writer produced is well-formed XML, checked here on every fixture round trip.
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { toMarkdown, toText } from "../src/office/doc/markdown.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide, trackPlugin } from "../src/office/doc/track.ts";
import { dropAnchors } from "../src/office/doc/docx-comments.ts";
import { setBoxLines } from "../src/office/doc/textbox.ts";
import { newModel, type DocModel, type PNode } from "../src/office/doc/model.ts";
import * as ooxml from "../src/office/doc/ooxml.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
const SECT = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
function docx(body: string, parts: Record<string, [string, string]> = {}): Uint8Array {
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", `${REL}officeDocument`, "word/document.xml")}</Relationships>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Object.entries(parts).map(([name, [type]], i) => rel(`rId${i + 10}`, type, name)).join("")}</Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}${SECT}</w:body></w:document>`),
  };
  for (const [name, [, xml]] of Object.entries(parts)) files[`word/${name}`] = strToU8(xml);
  return zipSync(files);
}
const parts = async (m: DocModel) => Object.fromEntries(Object.entries(unzipSync(await exportDocx(m))).map(([k, v]) => [k, strFromU8(v)]));
const nodes = (n: PNode, out: PNode[] = []) => { out.push(n); for (const c of n.content ?? []) nodes(c, out); return out; };
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/doc/${name}`, import.meta.url)));
const schema = realEditor().schema;
const xmlCheck = async () => (await import("../src/office/xml-check.ts")).checkXml;
const cmt = (id: number, words: string) => `<w:comment w:id="${id}" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z" w:initials="AO"><w:p w14:paraId="2000000${id}"><w:r><w:annotationRef/></w:r><w:r><w:t>${words}</w:t></w:r></w:p></w:comment>`;
const pagesText = async (bytes: Uint8Array) => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise, out: string[] = [];
  for (let p = 1; p <= d.numPages; p++) out.push(((await (await d.getPage(p)).getTextContent()).items as any[]).map((i) => i.str).join(" "));
  return out.join("\n");
};

test("#1 deleting a footnote and pressing Undo brings the note back whole, and no reference is ever saved without its note", async () => {
  const notes = await import("../src/office/doc/notes.ts") as any;
  assert.equal(typeof notes.noteRefDeletion, "function", "deleting a note is one step of the editor's history");
  const r = importDocx(fixture("word-comments-notes.docx"));
  const nid = nodes(r.model.doc).find((n) => n.type === "noteRef" && n.attrs!.kind === "footnote")!.attrs!.nid;
  let st = realState(r.model.doc);
  st = st.apply(notes.noteRefDeletion(st, nid));
  assert.ok(!nodes(st.doc.toJSON() as PNode).some((n) => n.type === "noteRef" && n.attrs!.nid === nid));
  undo(st, (tr) => { st = st.apply(tr); });
  r.model.doc = st.doc.toJSON() as PNode; // the notes beside it are as they were: deleting kept the words
  const out = await parts(r.model);
  assert.match(out["word/document.xml"], /<w:footnoteReference w:id="1"\/>/);
  assert.match(out["word/footnotes.xml"], /<w:footnote w:id="1">[\s\S]*Gawande/);
  // a reference whose words are gone (as the old trash button left it) is never saved pointing at nothing
  const lost = importDocx(fixture("word-comments-notes.docx"));
  delete lost.model.notes![nid];
  const d = (await parts(lost.model))["word/document.xml"], f = (await parts(lost.model))["word/footnotes.xml"] ?? "";
  for (const m of d.matchAll(/<w:footnoteReference w:id="(\d+)"\/>/g)) assert.match(f, new RegExp(`<w:footnote w:id="${m[1]}">`), `footnote ${m[1]} is in footnotes.xml`);
});

test("#2 deleting a comment keeps the words that shared a run with its reference", () => {
  const xml = '<w:sdtContent><w:commentRangeStart w:id="0"/><w:r><w:t>KEEP ME</w:t><w:commentReference w:id="0"/></w:r><w:commentRangeEnd w:id="0"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="0"/></w:r><w:r><w:t>and me</w:t></w:r></w:sdtContent>';
  assert.equal(dropAnchors(xml, ["0"]), "<w:sdtContent><w:r><w:t>KEEP ME</w:t></w:r><w:r><w:t>and me</w:t></w:r></w:sdtContent>");
});

const settings = (inner: string) => [`${REL}settings`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${inner}`] as [string, string];
test("#3 the first footnote in a file whose settings root closes itself", async () => {
  const r = importDocx(docx("<w:p><w:r><w:t>Body</w:t></w:r></w:p>", { "settings.xml": settings(`<w:settings ${W}/>`) }));
  const p = r.model.doc.content![0];
  p.content = [...p.content!, { type: "noteRef", attrs: { nid: "n1", kind: "footnote" } }];
  r.model.notes = { n1: { nid: "n1", kind: "footnote", content: [{ type: "paragraph", content: [{ type: "text", text: "A note" }] }] } };
  const s = (await parts(r.model))["word/settings.xml"];
  assert.equal(s.replace(/^<\?xml[^>]*\?>/, ""), `<w:settings ${W}><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr></w:settings>`);
  assert.equal((await xmlCheck())(s), null);
});

test("#4 a comment added to a file whose comments root closes itself", async () => {
  const r = importDocx(docx("<w:p><w:r><w:t>Words</w:t></w:r></w:p>", { "comments.xml": [`${REL}comments`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments ${W}/>`] }));
  const t = nodes(r.model.doc).find((n) => n.type === "text")!;
  t.marks = [...(t.marks ?? []), { type: "comment", attrs: { id: "0" } } as any];
  r.model.comments = [{ id: "0", author: "Owner", initials: "O", date: "2026-10-11T10:00:00Z", text: "New" }];
  const c = (await parts(r.model))["word/comments.xml"];
  assert.equal((await xmlCheck())(c), null, c);
  assert.match(c, /<w:comments [^>]*mc:Ignorable="w14"[^>]*><w:comment w:id="0"/);
});

test("#5 a tracked deletion across a paragraph mark deletes the mark, as Word does: accept joins, reject restores", async () => {
  const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "ABC" }] }, { type: "paragraph", content: [{ type: "text", text: "DEF" }] }] });
  let st = realState(doc, { author: () => "Owner", on: () => true });
  st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, 1, 7)));
  st = st.apply(st.tr.deleteSelection());
  const show = (d: any) => d.content.map((p: any) => `${p.attrs.pDel ? "[del ¶]" : ""}` + (p.content ?? []).map((t: any) => (t.marks?.some((m: any) => m.type === "deletion") ? `~${t.text}~` : t.text)).join(""));
  assert.deepEqual(show(st.doc.toJSON()), ["[del ¶]~ABC~", "~D~EF"], "ABC, its paragraph mark and D struck through; nothing split");
  assert.deepEqual(changes(st.doc).map((c) => c.kind).sort(), ["deletion", "deletion", "pDel"]);
  assert.deepEqual(show(st.apply(decide(st, false)).doc.toJSON()), ["ABC", "DEF"]);
  assert.deepEqual(show(st.apply(decide(st, true)).doc.toJSON()), ["EF"]);
  // written as Word writes it. Word itself, given the same file and the same edit (Track Changes on, select from before
  // A through D, delete; Word 16 on the Mac), saved exactly this: <w:p><w:pPr><w:rPr><w:del …/></w:rPr></w:pPr>
  // <w:del …><w:r><w:delText>ABC</w:delText></w:r></w:del></w:p><w:p><w:del …><w:r><w:delText>D</w:delText></w:r>
  // </w:del><w:r><w:t>EF</w:t></w:r></w:p>
  const m = newModel();
  m.doc = st.doc.toJSON() as PNode;
  const d = (await parts(m))["word/document.xml"];
  assert.match(d, /<w:p><w:pPr><w:rPr><w:del w:id="\d+" w:author="Owner" w:date="[^"]+"\/><\/w:rPr><\/w:pPr><w:del [^>]*><w:r><w:delText>ABC<\/w:delText><\/w:r><\/w:del><\/w:p><w:p><w:del [^>]*><w:r><w:delText>D<\/w:delText><\/w:r><\/w:del><w:r><w:t>EF<\/w:t><\/w:r><\/w:p>/, d);
});

test("#6 rejecting Word's paragraph change gives back the whole earlier pPr", async () => {
  const r = importDocx(docx('<w:p><w:pPr><w:keepNext/><w:pageBreakBefore/><w:jc w:val="center"/><w:pPrChange w:id="3" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>Was plain</w:t></w:r></w:p>'));
  const st = realState(r.model.doc);
  r.model.doc = st.apply(decide(st, false)).doc.toJSON() as PNode;
  const d = (await parts(r.model))["word/document.xml"];
  assert.match(d, /<w:body><w:p><w:r><w:t>Was plain<\/w:t><\/w:r><\/w:p>/, d);
});

test("#7 accepting or rejecting a format change on a note's number is saved", async () => {
  const notesPart = [`${REL}footnotes`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> The note.</w:t></w:r></w:p></w:footnote></w:footnotes>`] as [string, string];
  const body = '<w:p><w:r><w:t>Text</w:t></w:r><w:r><w:rPr><w:b/><w:vertAlign w:val="superscript"/><w:rPrChange w:id="4" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z"><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:rPrChange></w:rPr><w:footnoteReference w:id="1"/></w:r></w:p>';
  for (const accept of [true, false]) {
    const r = importDocx(docx(body, { "footnotes.xml": notesPart }));
    const st = realState(r.model.doc);
    r.model.doc = st.apply(decide(st, accept)).doc.toJSON() as PNode;
    const d = (await parts(r.model))["word/document.xml"];
    assert.doesNotMatch(d, /<w:rPrChange/, accept ? "accepted" : "rejected");
    assert.match(d, accept ? /<w:r><w:rPr><w:b\/><w:vertAlign w:val="superscript"\/><\/w:rPr><w:footnoteReference w:id="1"\/><\/w:r>/ : /<w:r><w:rPr><w:vertAlign w:val="superscript"\/><\/w:rPr><w:footnoteReference w:id="1"\/><\/w:r>/, d);
  }
});

test("#8 a Markdown or text document saved as Word keeps its landscape page and columns", async () => {
  const m = newModel({ landscape: true, columns: 2, colSpace: 18, evenOdd: true, headerEven: "Even side" });
  m.doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "From Markdown" }] }] };
  const out = await parts(m), d = out["word/document.xml"];
  const sect = /<w:sectPr\b[\s\S]*?<\/w:sectPr>/.exec(d)![0];
  assert.match(sect, /<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"\/>/);
  assert.match(sect, /<w:cols (?=[^>]*w:num="2")(?=[^>]*w:space="360")[^>]*\/>/);
  assert.match(out["word/settings.xml"], /<w:evenAndOddHeaders\/>/);
  const back = importDocx(await exportDocx(m)).model.settings;
  assert.deepEqual([back.landscape, back.columns, back.colSpace, back.evenOdd, back.headerEven], [true, 2, 18, true, "Even side"]);
});

test("#9 changing a text box's words keeps the bookmarks inside it", () => {
  const box = (inner: string) => `<w:r><w:drawing><wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx></w:drawing><mc:Fallback><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></mc:Fallback></w:r>`;
  const out = setBoxLines(box('<w:p><w:bookmarkStart w:id="9" w:name="InBox"/><w:r><w:t>Inside a text box</w:t></w:r><w:bookmarkEnd w:id="9"/></w:p>'), ["New words", "Second"]);
  for (const c of out.match(/<w:txbxContent>[\s\S]*?<\/w:txbxContent>/g)!) assert.equal(c, '<w:txbxContent><w:p><w:bookmarkStart w:id="9" w:name="InBox"/><w:r><w:t xml:space="preserve">New words</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Second</w:t></w:r><w:bookmarkEnd w:id="9"/></w:p></w:txbxContent>');
});

test("#10 exports that read as accepted leave out a note whose reference is a tracked deletion", async () => {
  const m = newModel();
  const del = { type: "deletion", attrs: { id: "7", author: "Ana Ortiz", date: "2026-10-01T09:00:00Z" } } as any;
  m.doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Kept" }, { type: "noteRef", attrs: { nid: "a", kind: "endnote" }, marks: [del] }, { type: "text", text: " and" }, { type: "noteRef", attrs: { nid: "b", kind: "endnote" } }] }] } as PNode;
  m.notes = { a: { nid: "a", kind: "endnote", content: [{ type: "paragraph", content: [{ type: "text", text: "DELETED ENDNOTE" }] }] }, b: { nid: "b", kind: "endnote", content: [{ type: "paragraph", content: [{ type: "text", text: "Kept endnote" }] }] } };
  const pdf = await pagesText((await exportPdf(m)).bytes);
  assert.doesNotMatch(pdf, /DELETED ENDNOTE/);
  assert.match(pdf, /\bi\s+Kept endnote/, "the kept note is the first: i");
  assert.doesNotMatch(pdf, /\bii\b/, "numbered as if the deleted one were gone");
  for (const s of [toMarkdown(m.doc, m), toText(m.doc, m)]) { assert.doesNotMatch(s, /DELETED ENDNOTE/); assert.match(s, /Kept endnote/); }
  assert.match(toMarkdown(m.doc, m), /Kept and\[\^i\]/);
});

test("Guard A: whatever a part's root looks like, children and attributes go inside it", () => {
  const o = ooxml as any;
  for (const f of ["openRoot", "appendToRoot", "insertInRoot", "setRootAttr"]) assert.equal(typeof o[f], "function", f);
  assert.equal(o.appendToRoot('<?xml version="1.0"?><Types xmlns="t"/>', '<Default Extension="png"/>'), '<?xml version="1.0"?><Types xmlns="t"><Default Extension="png"/></Types>');
  assert.equal(o.appendToRoot('<w15:people a="1"></w15:people>', "<w15:person/>"), '<w15:people a="1"><w15:person/></w15:people>');
  assert.equal(o.insertInRoot('<w:settings a="1"/>', "<w:trackRevisions/>", ["w:defaultTabStop"]), '<w:settings a="1"><w:trackRevisions/></w:settings>');
  assert.equal(o.insertInRoot('<w:numbering><w:abstractNum/><w:num/></w:numbering>', "<w:abstractNum w:abstractNumId=\"9\"/>", ["w:num"]), '<w:numbering><w:abstractNum/><w:abstractNum w:abstractNumId="9"/><w:num/></w:numbering>');
  assert.equal(o.setRootAttr('<w:comments xmlns:w="w"/>', "mc:Ignorable", "w14"), '<w:comments xmlns:w="w" mc:Ignorable="w14"/>');
});

test("Guard A in the writer: self-closing styles, numbering and people parts still take what's added", async () => {
  const ct = (n: string) => n;
  void ct;
  const r = importDocx(docx("<w:p><w:r><w:t>Words</w:t></w:r></w:p>", {
    "styles.xml": [`${REL}styles`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}/>`],
    "numbering.xml": [`${REL}numbering`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${W}/>`],
    "people.xml": ["http://schemas.microsoft.com/office/2011/relationships/people", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:people ${W}/>`],
  }));
  r.model.doc.content!.push({ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "New heading" }] }, { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "item", marks: [{ type: "comment", attrs: { id: "0" } } as any] }] }] }] });
  r.model.comments = [{ id: "0", author: "Owner", initials: "O", date: "2026-10-11T10:00:00Z", text: "On the item" }];
  const out = await parts(r.model), check = await xmlCheck();
  for (const [k, v] of Object.entries(out)) if (/\.(xml|rels)$/.test(k)) assert.equal(check(v), null, k);
  assert.match(out["word/styles.xml"], /<w:style [^>]*w:styleId="Heading1"/);
  assert.match(out["word/numbering.xml"], /<w:abstractNum [\s\S]*<w:num /);
  assert.match(out["word/people.xml"], /<w15:person w15:author="Owner"\/><\/w15:people>$/);
});

test("Guard B: every fixture through the writer, untouched and edited, comes out well-formed in every part", async () => {
  const check = await xmlCheck();
  for (const name of readdirSync(new URL("./fixtures/office/doc/", import.meta.url)).filter((n) => n.endsWith(".docx"))) {
    const src = unzipSync(fixture(name));
    for (const [k, v] of Object.entries(src)) if (/\.(xml|rels)$/.test(k)) assert.equal(check(strFromU8(v)), null, `${name} ${k} as Word wrote it`);
    for (const edit of [false, true]) {
      const r = importDocx(fixture(name));
      if (edit) {
        // an edit in every place the writer works: words, a new paragraph and list, a table, the track switch, a comment
        const p = r.model.doc.content!.find((n) => n.type === "paragraph" && n.content?.length)!;
        p.content = [...p.content!, { type: "text", text: " edited & <checked>", marks: [{ type: "comment", attrs: { id: "900" } } as any] }];
        r.model.doc.content!.push({ type: "orderedList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }] }] }, { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "cell" }] }] }] }] });
        r.model.comments = [...(r.model.comments ?? []), { id: "900", author: "O'Neil & \"Co\" <x>", initials: "O", date: "2026-10-11T10:00:00Z", text: "A comment with < & >" }];
        r.model.track = !r.model.track;
        r.model.settings = { ...r.model.settings, landscape: !r.model.settings.landscape, evenOdd: true, headerEven: "Even & odd" };
      }
      const out = unzipSync(await exportDocx(r.model));
      for (const [k, v] of Object.entries(out)) if (/\.(xml|rels)$/.test(k)) assert.equal(check(strFromU8(v)), null, `${name} ${edit ? "edited" : "untouched"}: ${k}`);
    }
  }
});

test("Guard B: a save that would write a broken part is refused, and nothing is written", async () => {
  const r = importDocx(fixture("word-toc-fields.docx"));
  const p = r.model.doc.content!.find((n) => n.type === "paragraph" && n.content?.length)!;
  p.content = [...p.content!, { type: "island", attrs: { id: `${r.model.source!.tag}:xr-broken`, kind: "field", label: "REF field", text: "x", xml: "<w:r><w:t>unclosed</w:r>" } }];
  await assert.rejects(exportDocx(r.model), (e: Error) => /^Not saved: the Word file came out broken \(word\/document\.xml: /.test(e.message) && /Nothing was written/.test(e.message));
});
