// Regressions from a fourth review of Documents (each probe reproduced the fault before its fix), and the guard that
// closes the class #1 slipped through: the strict check is namespace-aware (every prefix declared in scope, no
// attribute twice in one namespace).
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { splitBlock } from "@tiptap/pm/commands";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { toMarkdown, toText } from "../src/office/doc/markdown.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide, trackPlugin } from "../src/office/doc/track.ts";
import { checkXml } from "../src/office/xml-check.ts";
import { newModel, type DocModel, type PNode } from "../src/office/doc/model.ts";

const W0 = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const W = `${W0} xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"`;
const SECT = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
function docx(body: string, parts: Record<string, [string, string]> = {}, root = W, sect = SECT): Uint8Array {
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}">${rel("rId1", `${REL}officeDocument`, "word/document.xml")}</Relationships>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}">${Object.entries(parts).map(([name, [type]], i) => rel(`rId${i + 10}`, type, name)).join("")}</Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${root}><w:body>${body}${sect}</w:body></w:document>`),
  };
  for (const [name, [, xml]] of Object.entries(parts)) files[`word/${name}`] = strToU8(xml);
  return zipSync(files);
}
const parts = async (m: DocModel) => Object.fromEntries(Object.entries(unzipSync(await exportDocx(m))).map(([k, v]) => [k, strFromU8(v)]));
const nodes = (n: PNode, out: PNode[] = []) => { out.push(n); for (const c of n.content ?? []) nodes(c, out); return out; };
const schema = realEditor().schema;
const bodyOf = (d: string) => d.slice(d.indexOf("<w:body>") + 8, d.indexOf("<w:sectPr"));
const rejectAll = (m: DocModel) => { const st = realState(m.doc); m.doc = st.apply(decide(st, false)).doc.toJSON() as PNode; };
const tracked = (doc: PNode) => realState(doc, { author: () => "Owner", on: () => true });
const NUMBERING = [`${REL}numbering`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`] as [string, string];

test("#1 a run that declares a namespace itself keeps it when its words are edited", async () => {
  const run = '<w:r xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:rPr><w14:glow w14:rad="63500"><w14:srgbClr w14:val="FF0000"/></w14:glow></w:rPr><w:t>ABC</w:t></w:r>';
  const r = importDocx(docx(`<w:p>${run}</w:p>`, {}, W0));
  const t = nodes(r.model.doc).find((n) => n.type === "text" && n.text === "ABC")!;
  t.text = "ABCD";
  const d = (await parts(r.model))["word/document.xml"];
  assert.match(d, /<w14:glow w14:rad="63500">/);
  assert.match(d, /xmlns:w14="http:\/\/schemas\.microsoft\.com\/office\/word\/2010\/wordml"/, "w14 is declared where it's used");
  assert.equal(checkXml(d), null);
});

test("namespace guard: every prefix declared in scope, no attribute twice in one namespace", async () => {
  assert.match(checkXml('<w:document xmlns:w="u"><w:r><w14:glow/></w:r></w:document>') ?? "", /w14, never declared/);
  assert.match(checkXml('<a xmlns:w="u"><w:b x:val="1"/></a>') ?? "", /prefix x, never declared/);
  assert.match(checkXml('<a xmlns:p="u" xmlns:q="u"><b p:x="1" q:x="2"/></a>') ?? "", /x twice in one namespace/);
  assert.match(checkXml('<a xmlns:p=""/>') ?? "", /undeclares/);
  assert.match(checkXml('<a xmlns:w="u"><w:b xmlns:w14="v"/><w14:c/></a>') ?? "", /w14, never declared/, "a declaration lasts only in its element");
  for (const ok of ['<a xml:space="preserve"/>', '<a xmlns:w="u"><w:b xmlns:x="v" x:y="1"/></a>', '<a xmlns="u"><b/></a>']) assert.equal(checkXml(ok), null, ok);
  // a save carrying an undeclared prefix nobody knows is refused
  const r = importDocx(docx("<w:p><w:r><w:t>Hi</w:t></w:r></w:p>"));
  r.model.doc.content![0].content!.push({ type: "island", attrs: { id: `${r.model.source!.tag}:xr-ns`, kind: "field", label: "Field", text: "x", xml: "<w:r><zz:odd/></w:r>" } });
  await assert.rejects(exportDocx(r.model), /Not saved: the Word file came out broken \(word\/document\.xml: <zz:odd> uses the prefix zz, never declared/);
});

test("#2 a format change recorded here keeps the complete earlier properties, so rejecting it after reopening loses nothing", async () => {
  // a numbered paragraph with its style and keep with next; its alignment changed with Track Changes on
  const r = importDocx(docx('<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:keepNext/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Item</w:t></w:r></w:p>', { "numbering.xml": NUMBERING }));
  let st = tracked(r.model.doc);
  let at = -1;
  st.doc.descendants((n, pos) => { if (n.type.name === "paragraph") at = pos; return true; });
  st = st.apply(st.tr.setNodeMarkup(at, undefined, { ...st.doc.nodeAt(at)!.attrs, textAlign: "center" }));
  r.model.doc = st.doc.toJSON() as PNode;
  const once = await exportDocx(r.model);
  assert.match(bodyOf(strFromU8(unzipSync(once)["word/document.xml"])), /<w:pPrChange [^>]*><w:pPr><w:pStyle w:val="ListParagraph"\/><w:keepNext\/><w:numPr><w:ilvl w:val="0"\/><w:numId w:val="1"\/><\/w:numPr><\/w:pPr><\/w:pPrChange>/);
  const again = importDocx(once);
  rejectAll(again.model);
  const b = bodyOf((await parts(again.model))["word/document.xml"]);
  for (const x of ['<w:pStyle w:val="ListParagraph"/>', "<w:keepNext/>", '<w:numId w:val="1"/>']) assert.ok(b.includes(x), `${x} after reject: ${b}`);
  assert.doesNotMatch(b, /<w:jc /);
  // a hidden run in French made bold with Track Changes on
  const h = importDocx(docx('<w:p><w:r><w:t xml:space="preserve">Shown </w:t></w:r><w:r><w:rPr><w:vanish/><w:lang w:val="fr-FR"/></w:rPr><w:t>secret</w:t></w:r></w:p>'));
  let hs = tracked(h.model.doc);
  hs = hs.apply(hs.tr.addMark(7, 13, schema.marks.bold.create()));
  h.model.doc = hs.doc.toJSON() as PNode;
  const saved = await exportDocx(h.model);
  assert.match(strFromU8(unzipSync(saved)["word/document.xml"]), /<w:rPrChange [^>]*><w:rPr><w:vanish\/><w:lang w:val="fr-FR"\/><\/w:rPr><\/w:rPrChange>/);
  const back = importDocx(saved);
  rejectAll(back.model);
  assert.match(bodyOf((await parts(back.model))["word/document.xml"]), /<w:r><w:rPr><w:vanish\/><w:lang w:val="fr-FR"\/><\/w:rPr><w:t>secret<\/w:t><\/w:r>/);
});

test("#3 Enter twice at the same place: each new paragraph mark is its own insertion", () => {
  let st = tracked({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "ABC" }] }] });
  const enter = () => { splitBlock(st, (tr) => { st = st.apply(tr); }); }; // the editor's own Enter
  st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, 2)));
  enter(); // after A
  st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, 2)));
  enter(); // back to the end of A, again
  assert.equal(st.doc.childCount, 3);
  assert.deepEqual(changes(st.doc).map((c) => c.kind), ["pIns", "pIns"]);
  assert.equal(st.apply(decide(st, false)).doc.textContent, "ABC");
  const no = st.apply(decide(st, false)).doc;
  assert.equal(no.childCount, 1, "rejected: one paragraph again");
  assert.equal(st.apply(decide(st, true)).doc.childCount, 3);
});

test("#4 a list made after rejecting a paragraph change is saved as a list", async () => {
  const r = importDocx(docx('<w:p><w:pPr><w:jc w:val="center"/><w:pPrChange w:id="3" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>Para</w:t></w:r></w:p>', { "numbering.xml": NUMBERING }));
  rejectAll(r.model);
  r.model.doc = { type: "doc", content: [{ type: "orderedList", content: [{ type: "listItem", content: [r.model.doc.content![0]] }] }] };
  assert.match(bodyOf((await parts(r.model))["word/document.xml"]), /<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="\d+"\/><\/w:numPr>/);
});

test("#5 Accept all / Reject all reach the notes, text boxes, headers and footers, and the count includes them", async () => {
  const stories = await import("../src/office/doc/stories.ts");
  // a header with an insertion and a deletion, decided in its XML when the file is saved
  const ins = '<w:ins w:id="5" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z"><w:r><w:t xml:space="preserve">new </w:t></w:r></w:ins>';
  const del = '<w:del w:id="6" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"><w:r><w:delText>old </w:delText></w:r></w:del>';
  const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}><w:p>${ins}${del}<w:r><w:t>Header</w:t></w:r></w:p></w:hdr>`;
  const sect = '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const file = docx('<w:p><w:r><w:t>Body</w:t></w:r></w:p>', { "header1.xml": [`${REL}header`, header] }, W, sect);
  assert.deepEqual(stories.xmlRevisions(header).map((r) => r.author), ["Ana Ortiz", "Lee Park"]);
  for (const [accept, words] of [[true, "new Header"], [false, "old Header"]] as const) {
    const r = importDocx(file);
    r.model.decisions = [{ accept }];
    const h = (await parts(r.model))["word/header1.xml"];
    assert.equal(checkXml(h), null);
    assert.doesNotMatch(h, /<w:(ins|del|delText)\b/);
    assert.equal([...h.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""), words);
  }
  // by one reviewer: only theirs
  assert.equal(stories.xmlRevisions(stories.decideXml(header.replace(/^<\?xml[^>]*\?>/, ""), true, { author: "Ana Ortiz" })).map((r) => r.author).join(), "Lee Park");
  // a paragraph mark inserted in a text box, rejected: the paragraphs join, as the second (Word keeps a paragraph's
  // properties in its mark, and the first's went: test/office-doc-oracle.test.ts has Word's own answers)
  const box = '<w:txbxContent><w:p><w:pPr><w:rPr><w:ins w:id="7" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z"/></w:rPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:txbxContent>';
  assert.equal(stories.decideXml(box, false), "<w:txbxContent><w:p><w:r><w:t>A</w:t></w:r><w:r><w:t>B</w:t></w:r></w:p></w:txbxContent>");
  assert.equal(stories.decideXml(box, true), '<w:txbxContent><w:p><w:pPr><w:rPr></w:rPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:txbxContent>');
  // a property change rejected in XML: the complete earlier properties come back
  assert.equal(stories.decideXml('<w:r><w:rPr><w:b/><w:rPrChange w:id="8" w:author="A"><w:rPr><w:i/><w:vanish/></w:rPr></w:rPrChange></w:rPr><w:t>x</w:t></w:r>', false), "<w:r><w:rPr><w:i/><w:vanish/></w:rPr><w:t>x</w:t></w:r>");
  // the notes: their own changes, counted and decided with the text's
  const notes = { n1: { nid: "n1", kind: "footnote" as const, content: [{ type: "paragraph", content: [{ type: "text", text: "kept " }, { type: "text", text: "added", marks: [{ type: "insertion", attrs: { id: "9", author: "Ana Ortiz", date: "2026-10-01T09:00:00Z" } }] }] }] as PNode[] } };
  assert.equal(stories.noteChanges(notes, schema).length, 1);
  const yes = stories.decideNotes(notes, schema, true), no = stories.decideNotes(notes, schema, false);
  assert.equal(stories.noteChanges(yes, schema).length + stories.noteChanges(no, schema).length, 0);
  assert.equal(nodes({ type: "doc", content: no.n1.content }).filter((n) => n.text).map((n) => n.text).join(""), "kept ");
});

test("#6 a field's whole result reaches Markdown and text, however long", () => {
  const long = `${"word ".repeat(100)}END`;
  const r = importDocx(docx(`<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF x \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t xml:space="preserve">${long}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`));
  assert.ok(long.length > 500);
  for (const s of [toMarkdown(r.model.doc, r.model), toText(r.model.doc, r.model)]) assert.match(s, /word END/);
});
