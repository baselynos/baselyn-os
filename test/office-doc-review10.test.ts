// The fifth review of dictation, the helper panel and the writer: a code-styled paragraph holding a tracked change
// keeps it, helper rewrites and tracked dictation never reach across a list's, a quote's or a cell's edge (and a
// safety net refuses any edit Track changes couldn't put back), and settings are written through the parser.
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import type { Node as PmNode } from "@tiptap/pm/model";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide, reversibly, trackKey, trackPlugin } from "../src/office/doc/track.ts";
import { dictate, TakePoint } from "../src/office/doc/dictation.ts";
import { applyRewrite } from "../src/office/doc/helper-edit.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { withSetting } from "../src/office/doc/docx-write.ts";
import { toMarkdown, toText } from "../src/office/doc/markdown.ts";
import { all, parseXml } from "../src/office/xml.ts";
import type { PNode } from "../src/office/doc/model.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFDOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
function docx(body: string, settings = "") {
  return zipSync({
    "[Content_Types].xml": strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${CT}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}styles+xml"/><Override PartName="/word/settings.xml" ContentType="${CT}settings+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFDOC}officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFDOC}styles" Target="styles.xml"/><Relationship Id="rId2" Type="${OFFDOC}settings" Target="settings.xml"/></Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`),
    "word/styles.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr></w:style></w:styles>`),
    "word/settings.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W}>${settings}</w:settings>`),
  });
}
const REV = 'w:id="7" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"';
const codePara = (inner: string) => `<w:p><w:pPr><w:pStyle w:val="Code"/></w:pPr>${inner}</w:p>`;
const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const types = (doc: PNode) => (doc.content ?? []).map((n) => n.type);
const deletedText = (doc: PNode) => { let out = ""; const w = (n: PNode) => { if (n.type === "text" && n.marks?.some((m) => m.type === "deletion")) out += n.text; n.content?.forEach(w); }; w(doc); return out; };

test("#1 a code-styled paragraph holding a tracked change keeps it: never live text in the editor, the helper, the exports or the saved file", async () => {
  const file = docx(codePara(run("public") + `<w:del ${REV}><w:r><w:delText xml:space="preserve"> PRIVATE_TOKEN</w:delText></w:r></w:del>`) + `<w:p>${run("After.")}</w:p>`);
  const r = importDocx(file);
  // a paragraph (its changes kept), not a code block (whose text takes no marks)
  assert.deepEqual(types(r.model.doc), ["paragraph", "paragraph"]);
  assert.equal(deletedText(r.model.doc), " PRIVATE_TOKEN");
  const schema = realEditor().schema;
  assert.equal(changes(schema.nodeFromJSON(r.model.doc)).length, 1, "one deletion, to accept or reject");
  // what a helper reads and the exports: the accepted text
  assert.doesNotMatch(toText(r.model.doc, r.model), /PRIVATE_TOKEN/);
  assert.doesNotMatch(toMarkdown(r.model.doc, r.model), /PRIVATE_TOKEN/);
  assert.match(toText(r.model.doc, r.model), /^public\n/);
  // saved after an edit to that very paragraph: still a deletion, the paragraph still in the Code style
  const first = r.model.doc.content![0];
  (first.content![0] as PNode).text = "public static";
  const xml = strFromU8(unzipSync(await exportDocx(r.model))["word/document.xml"]);
  assert.match(xml, /<w:pStyle w:val="Code"\/>/);
  assert.match(xml, /<w:del\b[^>]*>(?:(?!<\/w:del>)[\s\S])*<w:delText[^>]*> PRIVATE_TOKEN<\/w:delText>/, "written back as a deletion");
  assert.doesNotMatch(xml, /<w:t[^>]*>[^<]*PRIVATE_TOKEN/, "never as live text");
  // inserted words, moves and formatting changes count too; a code paragraph with none is a paragraph too (every one
  // is, since review round 15: Word has no code blocks)
  for (const inner of [`<w:ins ${REV}>${run("added")}</w:ins>`, `<w:r><w:rPr><w:b/><w:rPrChange ${REV}><w:rPr/></w:rPrChange></w:rPr><w:t>bold</w:t></w:r>`])
    assert.deepEqual(types(importDocx(docx(codePara(run("x ") + inner))).model.doc), ["paragraph"], inner);
  assert.deepEqual(types(importDocx(docx(codePara(run("let x = 1;")) + codePara(run("x++;")))).model.doc), ["paragraph", "paragraph"]);
});

const schema = realEditor().schema;
const state = (doc: PNode, on = false) => realState(doc, { author: () => "Owner", on: () => on });
const editor = (st: EditorState, follow: (tr: Transaction) => void = () => {}) => {
  const ed = { st, apply: (tr: Transaction) => { const r = ed.st.applyTransaction(tr); ed.st = r.state; for (const t of r.transactions) follow(t); } };
  return ed;
};
const p = (t: string) => ({ type: "paragraph", content: [{ type: "text", text: t }] });
const list = (t: string) => ({ type: "bulletList", content: [{ type: "listItem", content: [p(t)] }] });
const quote = (t: string) => ({ type: "blockquote", content: [p(t)] });
const at = (doc: PmNode, word: string, end = false) => { let pos = -1; doc.descendants((n, q) => { if (pos < 0 && n.isText && n.text!.includes(word)) pos = q + n.text!.indexOf(word) + (end ? word.length : 0); return pos < 0; }); return pos; };
const CASES: [string, object[]][] = [
  ["paragraph + list", [p("Keep one"), list("two kept")]],
  ["list + paragraph", [list("Keep one"), p("two kept")]],
  ["paragraph + quote", [p("Keep one"), quote("two kept")]],
  ["quote + list", [quote("Keep one"), list("two kept")]],
];

test("#2 a helper rewrite or tracked dictation across a list's or a quote's edge is refused, plainly, with nothing changed", () => {
  for (const [name, content] of CASES) {
    const doc = { type: "doc", content } as PNode;
    // the helper (always tracked)
    let ed = editor(state(doc));
    const from = at(ed.st.doc, "one"), to = at(ed.st.doc, "two", true);
    assert.throws(() => applyRewrite(() => ed.st, ed.apply, from, to, "new", "Codex"), /can't reach across the edge of a list, a quote or a table cell/, name);
    assert.ok(ed.st.doc.eq(state(doc).doc), `${name}: nothing changed`);
    // dictation with Track changes on
    const point = new TakePoint(from, to);
    ed = editor(state(doc, true), (t) => point.map(t));
    assert.throws(() => dictate(() => ed.st, point, "new", ed.apply), /can't replace words across the edge of a list, a quote or a table cell/, name);
    assert.ok(ed.st.doc.eq(state(doc).doc), `${name}: nothing dictated`);
    // off, it's plain typing over a selection: it goes in
    const p2 = new TakePoint(from, to);
    ed = editor(state(doc, false), (t) => p2.map(t));
    dictate(() => ed.st, p2, "new", ed.apply);
    assert.match(ed.st.doc.textContent, /Keep new kept/, name);
  }
});

test("#2 the safety net: an edit Track changes couldn't put back exactly is never made, whatever step it takes", () => {
  for (const [name, content] of CASES) {
    const doc = { type: "doc", content } as PNode;
    const ed = editor(state(doc, true));
    const from = at(ed.st.doc, "one"), to = at(ed.st.doc, "two", true);
    // the step that lost words before (a replacement across the edge, recorded as only its insertion), taken directly
    assert.throws(() => reversibly(() => ed.st, ed.apply, (s, d) => d(s().tr.insertText("new", from, to).setMeta(trackKey, { as: "Codex" })), "not made"), /not made/, name);
    assert.ok(ed.st.doc.eq(state(doc).doc), `${name}: nothing changed`);
  }
  // and any edit the recorder skips
  const ed = editor(state({ type: "doc", content: [p("Alpha beta")] } as PNode, true));
  assert.throws(() => reversibly(() => ed.st, ed.apply, (s, d) => d(s().tr.insertText("X", 1).setMeta(trackKey, { skip: true })), "not made"), /not made/);
  assert.equal(ed.st.doc.textContent, "Alpha beta");
  // an edit it records is made, once, and rejecting it gives the text back
  reversibly(() => ed.st, ed.apply, (s, d) => d(s().tr.insertText("new ", 7).setMeta(trackKey, { as: "Codex" })), "not made");
  assert.equal(ed.st.doc.textContent, "Alpha new beta");
  assert.equal(ed.st.apply(decide(ed.st, false)).doc.textContent, "Alpha beta");
});

test("#3 Track changes is switched in settings.xml through the parser: unusual but valid ways of writing it are found and replaced", async () => {
  const count = (xml: string) => all(parseXml(xml), "w:trackRevisions").length;
  const root = (inner: string) => `<?xml version="1.0"?><w:settings ${W}><w:zoom w:percent="100"/>${inner}<w:defaultTabStop w:val="720"/></w:settings>`;
  // off: gone, however it's written
  for (const s of ["<w:trackRevisions></w:trackRevisions >", "<w:trackRevisions\n/>", "<w:trackRevisions w:val='1' ></w:trackRevisions>"]) {
    const out = withSetting(root(s), "trackRevisions", false);
    assert.equal(count(out), 0, s);
    assert.match(out, /<w:zoom w:percent="100"\/><w:defaultTabStop/);
  }
  // on: exactly one, in its place in the settings sequence (after zoom, before defaultTabStop)
  for (const s of ['<w:trackRevisions w:val="false"></w:trackRevisions >', "<w:trackRevisions w:val='0'/>", ""]) {
    const out = withSetting(root(s), "trackRevisions", true);
    assert.equal(count(out), 1, s);
    assert.match(out, /<w:zoom w:percent="100"\/><w:trackRevisions\/><w:defaultTabStop/, s);
  }
  // a comment that looks like it is left alone, and isn't counted
  const commented = withSetting(root("<!-- <w:trackRevisions/> -->"), "trackRevisions", true);
  assert.match(commented, /<!-- <w:trackRevisions\/> -->/);
  assert.equal(count(commented), 1);
  // through a whole save: switched off, it's off when opened again; switched on, there's one
  let r = importDocx(docx(`<w:p>${run("Hello")}</w:p>`, "<w:trackRevisions></w:trackRevisions >"));
  assert.equal(r.model.track, true);
  let saved = await exportDocx({ ...r.model, track: false });
  assert.equal(count(strFromU8(unzipSync(saved)["word/settings.xml"])), 0);
  assert.equal(importDocx(saved).model.track, false);
  r = importDocx(docx(`<w:p>${run("Hello")}</w:p>`, '<w:trackRevisions w:val="false"></w:trackRevisions >'));
  assert.equal(r.model.track, false);
  saved = await exportDocx({ ...r.model, track: true });
  assert.equal(count(strFromU8(unzipSync(saved)["word/settings.xml"])), 1);
  assert.equal(importDocx(saved).model.track, true);
});
