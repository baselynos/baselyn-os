// Close variants from the second review of dictation and the helper panel: a part's encoding kept, deleted table rows
// left out of what a helper reads, a suggestion put back where its words are now, a thrown-away take never sent, a
// selection over paragraphs replaced, and the owner's selection kept while Track Changes records dictation.
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { Pkg, decodeXml } from "../src/office/doc/ooxml.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide, trackPlugin } from "../src/office/doc/track.ts";
import { applyRewrite, Passage, selectionText } from "../src/office/doc/helper-edit.ts";
import { dictate, TakePoint, worthSending } from "../src/office/doc/dictation.ts";
import { toText } from "../src/office/doc/markdown.ts";
import { stats, type PNode } from "../src/office/doc/model.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const utf16le = (s: string) => { const b = new Uint8Array(2 + s.length * 2); b[0] = 0xff; b[1] = 0xfe; for (let i = 0; i < s.length; i++) { b[2 + i * 2] = s.charCodeAt(i) & 0xff; b[3 + i * 2] = s.charCodeAt(i) >> 8; } return b; };

test("#1 an untouched UTF-16 part goes back as its own bytes; one read is decoded by its mark; one written goes out UTF-8, declared so", async () => {
  const item = utf16le('<?xml version="1.0" encoding="UTF-16"?><root><v>Café 中</v></root>');
  const file = zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`),
    "customXml/item1.xml": item,
  });
  const r = importDocx(file);
  (r.model.doc.content![0].content![0] as PNode).text = "Hello there";
  const out = unzipSync(await exportDocx(r.model));
  assert.deepEqual([...out["customXml/item1.xml"]], [...item], "byte for byte");
  assert.match(strFromU8(out["word/document.xml"]), /Hello there/);
  // read: decoded by its byte-order mark
  const pkg = new Pkg({ "a.xml": item });
  assert.equal(pkg.read("a.xml"), '<?xml version="1.0" encoding="UTF-16"?><root><v>Café 中</v></root>');
  assert.equal(decodeXml(item), pkg.read("a.xml"));
  assert.deepEqual([...pkg.files()["a.xml"]], [...item], "read, not written: still its own bytes");
  // written: UTF-8, and its declaration says so
  pkg.write("a.xml", pkg.read("a.xml")!.replace("Caf", "Cafe "));
  assert.equal(strFromU8(pkg.files()["a.xml"]), '<?xml version="1.0" encoding="UTF-8"?><root><v>Cafe é 中</v></root>');
});

const schema = realEditor().schema;
const state = (doc: PNode, on = false) => realState(doc, { author: () => "Owner", on: () => on });
const para = (t: string) => ({ type: "paragraph", content: t ? [{ type: "text", text: t }] : undefined });
const row = (t: string, rRev?: object) => ({ type: "tableRow", attrs: rRev ? { rRev } : {}, content: [{ type: "tableCell", content: [para(t)] }] });

test("#2 a deleted table row isn't read by a helper or counted; an inserted one is an unsettled change", () => {
  const rev = { id: "5", author: "Lee Park", date: "2026-10-01T09:00:00Z" };
  const doc = { type: "doc", content: [para("Before."), { type: "table", content: [row("Kept row"), row("CONFIDENTIAL PRICE 900", { kind: "del", ...rev })] }, para("After.")] } as PNode;
  const st = state(doc);
  // the whole document as a helper gets it, the word count, and a selection over the table
  assert.doesNotMatch(toText(doc), /CONFIDENTIAL/);
  assert.equal(stats(doc).words, 4);
  const sel = selectionText(st.doc, 0, st.doc.content.size);
  assert.doesNotMatch(sel.text, /CONFIDENTIAL/);
  assert.equal(sel.pending, false);
  const ins = { type: "doc", content: [para("Before."), { type: "table", content: [row("New row", { kind: "ins", ...rev })] }, para("After.")] } as PNode;
  const s2 = state(ins);
  assert.equal(selectionText(s2.doc, 0, s2.doc.content.size).pending, true, "an inserted row: accept or reject it first");
});

test("#3 a suggestion goes back where its words are now: an earlier paragraph deleted doesn't send it to a look-alike", () => {
  let st = state({ type: "doc", content: [para("Beta"), para("Beta"), para("Beta")] } as PNode);
  const apply = (tr: Transaction) => { const r = st.applyTransaction(tr); st = r.state; for (const t of r.transactions) passage.map(t); };
  const passage = new Passage(7, 11); // the second "Beta"
  assert.equal(st.doc.textBetween(7, 11), "Beta");
  apply(st.tr.delete(0, 6)); // the first paragraph goes
  assert.deepEqual([passage.from, passage.to, passage.gone], [1, 5, false], "now the first paragraph");
  applyRewrite(() => st, apply, passage.from, passage.to, "Gamma", "Codex");
  assert.deepEqual(st.apply(decide(st, true)).doc.content.content.map((n) => n.textContent), ["Gamma", "Beta"], "the one asked about, not the third");
  // taken out altogether: gone
  const p2 = new Passage(8, 12);
  let s3 = state({ type: "doc", content: [para("Keep"), para("Beta"), para("Tail")] } as PNode);
  const r = s3.applyTransaction(s3.tr.delete(6, 12)); s3 = r.state; for (const t of r.transactions) p2.map(t);
  assert.equal(p2.gone, true);
});

test("#4 a piece of a take thrown away is never sent; nor is a quiet one", () => {
  assert.equal(worthSending(3, 3, 0.4, 5000), true);
  assert.equal(worthSending(3, 4, 0.4, 5000), false, "the take was thrown away (Esc, the document closed) before its stop event");
  assert.equal(worthSending(3, 3, 0.001, 5000), false, "silence");
  assert.equal(worthSending(3, 3, 0.4, 100), false, "nothing recorded");
});

test("#5 dictation over a selection that spans paragraphs replaces it, tracked when Track Changes is on", () => {
  for (const on of [false, true]) {
    let st = state({ type: "doc", content: [para("Alpha"), para("Beta")] } as PNode, on);
    const point = new TakePoint(1, 12); // "Alpha" to the end of "Beta"
    const apply = (tr: Transaction) => { const r = st.applyTransaction(tr); st = r.state; for (const t of r.transactions) point.map(t); };
    dictate(() => st, point, "Replacement.", apply);
    const yes = st.apply(decide(st, true)).doc, no = st.apply(decide(st, false)).doc;
    assert.deepEqual(yes.content.content.map((n) => n.textContent), ["Replacement."], `switch ${on ? "on" : "off"}`);
    if (on) { assert.deepEqual(no.content.content.map((n) => n.textContent), ["Alpha", "Beta"]); assert.ok(changes(st.doc).some((c) => c.kind === "pDel")); }
  }
});

test("#6 with Track Changes on, a late piece leaves the owner's newer selection where it is", () => {
  let st = state({ type: "doc", content: [para("Alpha"), para("Beta")] } as PNode, true);
  const point = new TakePoint(6, 6); // the mic pressed after "Alpha"
  const apply = (tr: Transaction) => { const r = st.applyTransaction(tr); st = r.state; for (const t of r.transactions) point.map(t); };
  apply(st.tr.setSelection(TextSelection.create(st.doc, 8, 12))); // then "Beta" selected
  dictate(() => st, point, "one two.", apply);
  assert.equal(st.doc.firstChild!.textContent, "Alpha one two.");
  assert.equal(st.doc.textBetween(st.selection.from, st.selection.to), "Beta", "still Beta, not the end of the dictated words");
  assert.ok(changes(st.doc).some((c) => c.kind === "insertion" && c.author === "Owner"), "tracked");
});
