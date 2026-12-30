// Regressions from a third review of Documents (each probe reproduced the fault before its fix): Enter over a
// selection with Track Changes on, formatting after a rejected paragraph change, numbering a rejected change gives
// back or takes away, characters XML forbids in a new file's header, numeric references to such characters, a root
// found inside a comment, and a deleted field still printed in Markdown and text.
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
import { newModel, stats, type DocModel, type PNode } from "../src/office/doc/model.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const SECT = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
function docx(body: string, parts: Record<string, [string, string]> = {}, rels?: string): Uint8Array {
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}">${rel("rId1", `${REL}officeDocument`, "word/document.xml")}</Relationships>`),
    "word/_rels/document.xml.rels": strToU8(rels ?? `<?xml version="1.0"?><Relationships xmlns="${RELS}">${Object.entries(parts).map(([name, [type]], i) => rel(`rId${i + 10}`, type, name)).join("")}</Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}${SECT}</w:body></w:document>`),
  };
  for (const [name, [, xml]] of Object.entries(parts)) files[`word/${name}`] = strToU8(xml);
  return zipSync(files);
}
const parts = async (m: DocModel) => Object.fromEntries(Object.entries(unzipSync(await exportDocx(m))).map(([k, v]) => [k, strFromU8(v)]));
const schema = realEditor().schema;
const bodyOf = (d: string) => d.slice(d.indexOf("<w:body>") + 8, d.indexOf("<w:sectPr"));
const rejectAll = (m: DocModel) => { const st = realState(m.doc); m.doc = st.apply(decide(st, false)).doc.toJSON() as PNode; };

test("#1 Enter over selected text with Track Changes on: the text is deleted and a paragraph mark inserted", async () => {
  const show = (d: any) => d.content.map((p: any) => `${p.attrs.pIns ? "[ins ¶]" : ""}` + (p.content ?? []).map((t: any) => (t.marks?.some((m: any) => m.type === "deletion") ? `~${t.text}~` : t.marks?.some((m: any) => m.type === "insertion") ? `+${t.text}+` : t.text)).join(""));
  // the editor's own Enter (deleting the selection, then splitting), and the same as two steps by hand
  const enter = [(st: EditorState) => { let out = st; splitBlock(st, (tr) => { out = st.apply(tr); }); return out; }, (st: EditorState) => st.apply(st.tr.deleteSelection().split(2))];
  for (const press of enter) {
    let st = realState({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "ABC" }] }] }, { author: () => "Owner", on: () => true });
    st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, 2, 3)));
    st = press(st);
    assert.deepEqual(show(st.doc.toJSON()), ["[ins ¶]A", "~B~C"], "B struck through; A's paragraph mark is the new one");
    assert.deepEqual(changes(st.doc).map((c) => c.kind).sort(), ["deletion", "pIns"]);
    assert.deepEqual(show(st.apply(decide(st, true)).doc.toJSON()), ["A", "C"], "accepted: A¶C");
    assert.deepEqual(show(st.apply(decide(st, false)).doc.toJSON()), ["ABC"], "rejected: ABC");
    const m = newModel();
    m.doc = st.doc.toJSON() as PNode;
    // what Word itself saved for the same edit (Track Changes on, B selected, Enter; Word 16 on the Mac)
    assert.match(bodyOf((await parts(m))["word/document.xml"]), /^<w:p><w:pPr><w:rPr><w:ins [^>]*\/><\/w:rPr><\/w:pPr><w:r><w:t>A<\/w:t><\/w:r><\/w:p><w:p><w:del [^>]*><w:r><w:delText>B<\/w:delText><\/w:r><\/w:del><w:r><w:t>C<\/w:t><\/w:r><\/w:p>$/);
  }
});

const CHANGED = (pPr: string, was: string) => `<w:p><w:pPr>${pPr}<w:pPrChange w:id="3" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z">${was}</w:pPrChange></w:pPr><w:r><w:t>Para</w:t></w:r></w:p>`;
test("#2 formatting set after rejecting a paragraph change is saved", async () => {
  const r = importDocx(docx(CHANGED('<w:jc w:val="center"/>', "<w:pPr/>")));
  rejectAll(r.model);
  const p = r.model.doc.content![0];
  p.attrs = { ...p.attrs, textAlign: "right", spaceAfter: 24 };
  const b = bodyOf((await parts(r.model))["word/document.xml"]);
  assert.match(b, /<w:spacing w:after="480"\/>/, b);
  assert.match(b, /<w:jc w:val="right"\/>/);
});

const NUMBERING = [`${REL}numbering`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`] as [string, string];
test("#3 rejecting a numbering change gives back the numbering it had, or none", async () => {
  // numbering taken off by the change: rejected, the paragraph is numbered again
  const off = importDocx(docx(CHANGED('<w:jc w:val="left"/>', '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'), { "numbering.xml": NUMBERING }));
  rejectAll(off.model);
  assert.match(bodyOf((await parts(off.model))["word/document.xml"]), /<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="1"\/><\/w:numPr>/);
  // numbering added by the change: rejected, the paragraph isn't numbered
  const on = importDocx(docx(CHANGED('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>', "<w:pPr/>"), { "numbering.xml": NUMBERING }));
  rejectAll(on.model);
  assert.doesNotMatch(bodyOf((await parts(on.model))["word/document.xml"]), /<w:numPr>/);
});

test("#4 characters XML forbids never reach a new file, and every part of the package is checked", async () => {
  const m = newModel({ header: "Bad\u0001word", footer: "Foot\u0002er", pageNumber: "footer-right", pageNumberPrefix: "P\u0003 " });
  m.doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Body\u0004text" }] }] };
  const out = await parts(m);
  for (const [k, v] of Object.entries(out)) if (/\.(xml|rels)$/.test(k)) assert.equal(checkXml(v), null, k);
  assert.ok(Object.entries(out).some(([k, v]) => /^word\/header\d*\.xml$/.test(k) && v.includes("Badword")), "the header's words, without the control character");
  assert.match(out["word/document.xml"], /Bodytext/);
  // (a part the opened file already had broken, written back untouched, is carried through as it was: office-doc-guard.test.ts)
});

test("#5 a numeric reference to a character XML forbids is malformed, and such a save is refused", async () => {
  for (const ref of ["&#0;", "&#x8;", "&#xD800;", "&#x110000;", "&#xFFFE;", "&#1;"]) assert.notEqual(checkXml(`<a>${ref}</a>`), null, ref);
  for (const ref of ["&#9;", "&#xA;", "&#xD;", "&#x20;", "&#xD7FF;", "&#xE000;", "&#xFFFD;", "&#x10000;", "&#x10FFFF;", "&#128512;"]) assert.equal(checkXml(`<a b="${ref}">${ref}</a>`), null, ref);
  const r = importDocx(docx("<w:p><w:r><w:t>Hi</w:t></w:r></w:p>"));
  const p = r.model.doc.content![0];
  p.content = [...p.content!, { type: "island", attrs: { id: `${r.model.source!.tag}:xr-nul`, kind: "field", label: "Field", text: "x", xml: "<w:r><w:t>&#0;</w:t></w:r>" } }];
  await assert.rejects(exportDocx(r.model), /Not saved/);
});

test("#6 a comment before a part's root never takes what goes into the root", async () => {
  const rels = `<?xml version="1.0" encoding="UTF-8"?><!-- example <Relationships/> --><?pi <Relationships/> ?><Relationships xmlns="${RELS}"></Relationships>`;
  const r = importDocx(docx("<w:p><w:r><w:t>Hi</w:t></w:r></w:p>", {}, rels));
  const p = r.model.doc.content![0];
  p.content = [...p.content!, { type: "text", text: " a link", marks: [{ type: "link", attrs: { href: "https://example.org/" } }] }];
  const out = await parts(r.model), x = out["word/_rels/document.xml.rels"];
  const id = /<w:hyperlink r:id="([^"]+)"/.exec(out["word/document.xml"])![1];
  assert.ok(x.startsWith('<?xml version="1.0" encoding="UTF-8"?><!-- example <Relationships/> --><?pi <Relationships/> ?>'), "the comment and instruction as they were");
  assert.match(x, new RegExp(`\\?><Relationships xmlns="[^"]+"><Relationship Id="${id}" [^>]*Target="https://example.org/" TargetMode="External"/>(?:<Relationship [^>]*/>)*</Relationships>$`), "the new relationship is in the real root");
});

test("#7 Markdown, text and the word count leave out a deleted field", () => {
  const m = newModel();
  const del = { type: "deletion", attrs: { id: "5", author: "Ana Ortiz", date: "2026-10-01T09:00:00Z" } } as any;
  m.doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Dated " }, { type: "island", attrs: { id: "t:1", kind: "field", label: "DATE field", text: "January 1, 2026" }, marks: [del] }, { type: "text", text: "today." }] }] } as PNode;
  for (const s of [toMarkdown(m.doc, m), toText(m.doc, m)]) { assert.doesNotMatch(s, /January/); assert.match(s, /Dated today\./); }
  assert.equal(stats(m.doc).words, 2);
});
