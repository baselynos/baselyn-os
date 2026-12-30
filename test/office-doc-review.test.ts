// Regressions from a review of Documents (each probe reproduced the fault before its fix): replacement strings that
// expanded "$&" into the XML, settings written into a self-closing root, a tracked Enter undone by Backspace that left
// the paragraphs split, a deleted field's code lost, comments rebuilt (or left anchored) when they shouldn't be, a
// reply pointing at a paraId its parent never got, an emoji split in half, a format change whose undo left text
// hidden, a cross-reference update dropping a comment's anchors, and PDF notes lost in tables or in a font only they use.
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide, trackPlugin } from "../src/office/doc/track.ts";
import { setRefResult } from "../src/office/doc/xref.ts";
import { nextCommentId } from "../src/office/doc/docx-comments.ts";
import { newModel, type DocModel, type PNode } from "../src/office/doc/model.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
const SECT = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
/** A small Word package: document.xml's body, plus parts under word/ with their relationship types. */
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
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const schema = realEditor().schema;
const cmt = (id: number, inner: string, para = "") => `<w:comment w:id="${id}" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z" w:initials="AO"><w:p${para ? ` w14:paraId="${para}"` : ""}><w:pPr><w:pStyle w:val="CommentText"/></w:pPr><w:r><w:annotationRef/></w:r>${inner}</w:p></w:comment>`;
const comments = (...c: string[]) => [`${REL}comments`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments ${W}>${c.join("")}</w:comments>`] as [string, string];
const ref = (id: number) => `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;
/** Edit a paragraph's words so the writer rewrites it. */
const touch = (doc: PNode, has: string, add = " more") => { const p = nodes(doc).find((n) => n.type === "paragraph" && nodes(n).some((t) => t.text?.includes(has)))!; p.content = [...p.content!, { type: "text", text: add }]; };

test("#1 a value with $& in it goes into the XML as itself: a link's address, a reviewer's and a comment author's name", async () => {
  const m = newModel();
  m.doc = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "a link", marks: [{ type: "link", attrs: { href: "https://example.org/?q=$&" } }] },
    { type: "text", text: " bold now", marks: [{ type: "bold" }, { type: "formatChange", attrs: { id: "os-1", author: "$&", date: "2026-10-11T10:00:00Z", before: [] } }] },
  ] }] } as PNode;
  const out = await parts(m);
  const rels = out["word/_rels/document.xml.rels"];
  assert.equal(count(rels, /<\/Relationships>/g), 1, rels);
  assert.match(rels, /Target="https:\/\/example\.org\/\?q=\$&amp;" TargetMode="External"/);
  const d = out["word/document.xml"];
  assert.match(d, /<w:rPrChange w:id="\d+" w:author="\$&amp;" w:date="2026-10-11T10:00:00Z"><w:rPr\/><\/w:rPrChange><\/w:rPr>/);
  assert.equal(count(d, /<\/w:rPr>/g), count(d, /<w:rPr>/g), "every rPr closes once");
  // a comment by "$&" in a file whose people.xml lists someone else
  const people = [`http://schemas.microsoft.com/office/2011/relationships/people`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:people ${W}><w15:person w15:author="Ana Ortiz"/></w15:people>`] as [string, string];
  const r = importDocx(docx(`<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Words</w:t></w:r><w:commentRangeEnd w:id="0"/>${ref(0)}</w:p>`, { "comments.xml": comments(cmt(0, "<w:r><w:t>Hi</w:t></w:r>", "20000000")), "people.xml": people }));
  r.model.comments = [...r.model.comments!, { id: "1", author: "$&", initials: "$", date: "2026-10-11T10:00:00Z", text: "Me too", parent: "0" }];
  const p = (await parts(r.model))["word/people.xml"];
  assert.equal(count(p, /<\/w15:people>/g), 1, p);
  assert.match(p, /<w15:person w15:author="\$&amp;"\/><\/w15:people>$/);
});

const settings = (inner: string) => [`${REL}settings`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${inner}`] as [string, string];
test("#2 Track Changes switched on: settings.xml stays well formed, with one trackRevisions", async () => {
  const a = importDocx(docx("<w:p><w:r><w:t>One</w:t></w:r></w:p>", { "settings.xml": settings(`<w:settings ${W}/>`) }));
  a.model.track = true;
  assert.equal((await parts(a.model))["word/settings.xml"].replace(/^<\?xml[^>]*\?>/, ""), `<w:settings ${W}><w:trackRevisions/></w:settings>`);
  const b = importDocx(docx("<w:p><w:r><w:t>One</w:t></w:r></w:p>", { "settings.xml": settings(`<w:settings ${W}><w:trackRevisions w:val="false"/><w:defaultTabStop w:val="720"/></w:settings>`) }));
  assert.equal(b.model.track, false);
  b.model.track = true;
  const s = (await parts(b.model))["word/settings.xml"];
  assert.equal(count(s, /<w:trackRevisions\b/g), 1, s);
  assert.match(s, /<w:trackRevisions\/><w:defaultTabStop w:val="720"\/>/);
  // and off again: none left
  b.model.track = false;
  const b2 = importDocx(await exportDocx(b.model));
  assert.equal(b2.model.track, false);
  // a flag set through Page setup works the same on a self-closing root
  const c = importDocx(docx("<w:p><w:r><w:t>One</w:t></w:r></w:p>", { "settings.xml": settings(`<w:settings ${W}/>`) }));
  c.model.settings = { ...c.model.settings, evenOdd: true };
  assert.match((await parts(c.model))["word/settings.xml"], new RegExp(`<w:settings ${W.replace(/[/.?]/g, "\\$&")}><w:evenAndOddHeaders/></w:settings>`));
});

test("#3 Enter then Backspace with Track Changes on: the paragraph is whole again, with nothing tracked", () => {
  const doc = schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "AB" }] }] });
  let st = realState(doc, { author: () => "Owner", on: () => true });
  st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, 2)));
  st = st.apply(st.tr.split(2)); // Enter between A and B: an inserted paragraph mark
  assert.deepEqual(changes(st.doc).map((c) => c.kind), ["pIns"]);
  st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, 4)));
  st = st.apply(st.tr.join(3)); // Backspace at the start of B: the owner's own paragraph mark really goes
  assert.equal(st.doc.childCount, 1, JSON.stringify(st.doc.toJSON()));
  assert.equal(st.doc.textContent, "AB");
  assert.equal(changes(st.doc).length, 0);
  assert.equal(st.apply(decide(st, false)).doc.textContent, "AB");
});

const del = (inner: string) => `<w:del w:id="1" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z">${inner}</w:del>`;
const DELETED_FIELD = del('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:delInstrText xml:space="preserve"> REF foo \\h </w:delInstrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:delText>Foo</w:delText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>');
test("#4 a deleted field keeps its code when its paragraph is edited, and comes back whole when the deletion is rejected", async () => {
  const r = importDocx(docx(`<w:p><w:r><w:t xml:space="preserve">Edit me </w:t></w:r>${DELETED_FIELD}</w:p>`));
  touch(r.model.doc, "Edit me");
  const d = (await parts(r.model))["word/document.xml"];
  assert.match(d, /<w:del [^>]*>(?:(?!<\/w:del>)[\s\S])*<w:delInstrText xml:space="preserve"> REF foo \\h <\/w:delInstrText>/, d);
  // rejected: the field as it was, now ordinary text and code
  const st = realState(r.model.doc);
  r.model.doc = st.apply(decide(st, false)).doc.toJSON() as PNode;
  const back = (await parts(r.model))["word/document.xml"];
  assert.match(back, /<w:instrText xml:space="preserve"> REF foo \\h <\/w:instrText>/);
  assert.doesNotMatch(back, /<w:del(Text|InstrText)\b|<w:del\b/);
  assert.match(back, /<w:t>Foo<\/w:t>|<w:t xml:space="preserve">Foo<\/w:t>/);
});

test("#5 resolving a Word comment keeps its own words, link and line break exactly", async () => {
  const inner = '<w:r><w:t>first</w:t></w:r><w:r><w:br/></w:r><w:r><w:t>second </w:t></w:r><w:hyperlink r:id="rId99"><w:r><w:t>a link</w:t></w:r></w:hyperlink>';
  const r = importDocx(docx(`<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Words</w:t></w:r><w:commentRangeEnd w:id="0"/>${ref(0)}</w:p>`, { "comments.xml": comments(cmt(0, inner, "20000000")) }));
  assert.equal(r.model.comments![0].text, "first\nsecond a link", "the line break reads as one");
  r.model.comments![0].done = true;
  const out = await parts(r.model);
  assert.ok(out["word/comments.xml"].includes(cmt(0, inner, "20000000")), out["word/comments.xml"]);
  assert.match(out["word/commentsExtended.xml"], /w15:paraId="20000000" w15:done="1"/);
});

test("#6 deleting a comment that sits inside a content control takes its anchors out, and its number isn't used again", async () => {
  const r = importDocx(docx(`<w:p><w:r><w:t xml:space="preserve">Control: </w:t></w:r><w:sdt><w:sdtPr><w:id w:val="77"/></w:sdtPr><w:sdtContent><w:commentRangeStart w:id="0"/><w:r><w:t>inside</w:t></w:r><w:commentRangeEnd w:id="0"/>${ref(0)}</w:sdtContent></w:sdt></w:p><w:p><w:r><w:t>Plain words</w:t></w:r></w:p>`, { "comments.xml": comments(cmt(0, "<w:r><w:t>In a control</w:t></w:r>", "20000000")) }));
  r.model.comments = [];
  const taken = Object.keys(r.model.source!.comments ?? {});
  const id = nextCommentId(r.model.comments, taken);
  assert.notEqual(id, "0");
  // a new comment on the plain words, with that number
  const plain = nodes(r.model.doc).find((n) => n.type === "text" && n.text === "Plain words")!;
  plain.marks = [...(plain.marks ?? []), { type: "comment", attrs: { id } } as any];
  r.model.comments = [{ id, author: "Owner", initials: "O", date: "2026-10-11T10:00:00Z", text: "New" }];
  const d = (await parts(r.model))["word/document.xml"];
  assert.equal(count(d, /w:id="0"\/>/g), 0, "the deleted comment's anchors are gone");
  for (const t of ["commentRangeStart", "commentRangeEnd", "commentReference"]) assert.equal(count(d, new RegExp(`<w:${t} w:id="${id}"/>`, "g")), 1, t);
  assert.match(d, /<w:sdtContent><w:r><w:t>inside<\/w:t><\/w:r><\/w:sdtContent>/, "the control's words stay");
});

test("#7 a reply to a Word comment without a paraId: the parent gets one, so the reply stays a reply", async () => {
  const r = importDocx(docx(`<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Words</w:t></w:r><w:commentRangeEnd w:id="0"/>${ref(0)}</w:p>`, { "comments.xml": comments(cmt(0, "<w:r><w:t>Old comment</w:t></w:r>")) }));
  r.model.comments = [...r.model.comments!, { id: "1", author: "Owner", initials: "O", date: "2026-10-11T10:00:00Z", text: "A reply", parent: "0" }];
  const out = await parts(r.model);
  const parent = /<w15:commentEx w15:paraId="[0-9A-F]{8}" w15:paraIdParent="([0-9A-F]{8})"/.exec(out["word/commentsExtended.xml"])![1];
  assert.match(out["word/comments.xml"], new RegExp(`<w:comment w:id="0"[^>]*><w:p w14:paraId="${parent}"`));
  const back = importDocx(await exportDocx(r.model));
  assert.equal(back.model.comments!.find((c) => c.id === "1")!.parent, "0");
});

test("#8 an emoji before a comment with no words of its own stays whole", async () => {
  const r = importDocx(docx(`<w:p><w:r><w:t xml:space="preserve">Hi 😀</w:t></w:r><w:commentRangeStart w:id="0"/><w:commentRangeEnd w:id="0"/>${ref(0)}</w:p>`, { "comments.xml": comments(cmt(0, "<w:r><w:t>On the face</w:t></w:r>", "20000000")) }));
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (const n of nodes(r.model.doc)) if (n.text) assert.doesNotMatch(n.text, lone, JSON.stringify(n.text));
  touch(r.model.doc, "Hi");
  const d = (await parts(r.model))["word/document.xml"];
  assert.ok(d.includes("😀"), d);
  assert.ok(!d.includes("\uFFFD"));
});

test("#9 rejecting a format change puts the run's own formatting back, hidden text included", async () => {
  const r = importDocx(docx('<w:p><w:r><w:rPr><w:b/><w:vanish/><w:rPrChange w:id="5" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z"><w:rPr/></w:rPrChange></w:rPr><w:t>was plain</w:t></w:r></w:p>'));
  const st = realState(r.model.doc);
  r.model.doc = st.apply(decide(st, false)).doc.toJSON() as PNode;
  const d = (await parts(r.model))["word/document.xml"];
  assert.match(d, /<w:p><w:r><w:t>was plain<\/w:t><\/w:r><\/w:p>/, d);
});

test("#10 updating a cross-reference keeps a comment's anchors that sat in its result", () => {
  const xml = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF _Ref1 \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:commentRangeStart w:id="4"/><w:r><w:t>Old</w:t></w:r><w:commentRangeEnd w:id="4"/><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="4"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const out = setRefResult(xml, "New")!;
  for (const a of ['<w:commentRangeStart w:id="4"/>', '<w:commentRangeEnd w:id="4"/>', '<w:commentReference w:id="4"/>']) assert.equal(out.split(a).length - 1, 1, a);
  assert.match(out, /<w:fldChar w:fldCharType="separate"\/><\/w:r><w:commentRangeStart w:id="4"\/><w:r><w:t xml:space="preserve">New<\/w:t><\/w:r><w:commentRangeEnd w:id="4"\/><w:r><w:rPr><w:rStyle w:val="CommentReference"\/><\/w:rPr><w:commentReference w:id="4"\/><\/w:r><w:r><w:fldChar w:fldCharType="end"\/>/);
  assert.doesNotMatch(out, /Old/);
});

/** The words on each page of a PDF. */
async function pagesText(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise, out: string[] = [];
  for (let p = 1; p <= d.numPages; p++) out.push(((await (await d.getPage(p)).getTextContent()).items as any[]).map((i) => i.str).join(" "));
  return out;
}
test("#11 a footnote whose number is in a table prints its note at the foot of the page", async () => {
  const m = newModel();
  m.doc = { type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "Cell words" }, { type: "noteRef", attrs: { nid: "n1", kind: "footnote" } }] }] }] }] }] } as PNode;
  m.notes = { n1: { nid: "n1", kind: "footnote", content: [{ type: "paragraph", content: [{ type: "text", text: "The note under the table." }] }] } };
  const [page] = await pagesText((await exportPdf(m)).bytes);
  assert.match(page, /The note under the table\./);
});

test("#12 a font only a note uses is drawn too", async () => {
  const m = newModel({ font: "Times New Roman" });
  m.doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body" }, { type: "noteRef", attrs: { nid: "n1", kind: "footnote" } }, { type: "noteRef", attrs: { nid: "n2", kind: "endnote" } }] }] } as PNode;
  m.notes = {
    n1: { nid: "n1", kind: "footnote", content: [{ type: "paragraph", content: [{ type: "text", text: "Arial footnote", marks: [{ type: "textStyle", attrs: { fontFamily: "Arial" } }] }] }] },
    n2: { nid: "n2", kind: "endnote", content: [{ type: "paragraph", content: [{ type: "text", text: "Mono endnote", marks: [{ type: "code" }] }] }] },
  };
  const [page] = await pagesText((await exportPdf(m)).bytes);
  assert.match(page, /Arial footnote/);
  assert.match(page, /Mono endnote/);
});
