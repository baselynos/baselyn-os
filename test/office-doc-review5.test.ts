// Regressions from a fifth review of Documents, each probe reproducing the fault before its fix. Most are about
// accepting and rejecting outside the main text (stories.ts); test/office-doc-oracle.test.ts holds the same kinds of
// change against Word's own answers.
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { sinkListItem } from "@tiptap/pm/schema-list";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide } from "../src/office/doc/track.ts";
import { checkXml } from "../src/office/xml-check.ts";
import * as stories from "../src/office/doc/stories.ts";
import type { DocModel, PNode } from "../src/office/doc/model.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const SECT = '<w:sectPr><w:headerReference w:type="default" r:id="rId10"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
const R = (id: number, who = "Ana Ortiz") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const p = (text: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
/** A file with this body and, when given, this header and these footnotes. */
function docx(body: string, o: { header?: string; notes?: string; numbering?: boolean } = {}): Uint8Array {
  const parts: [string, string, string][] = [];
  if (o.header !== undefined) parts.push(["header1.xml", "header", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}>${o.header}</w:hdr>`]);
  if (o.notes !== undefined) parts.push(["footnotes.xml", "footnotes", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1">${o.notes}</w:footnote></w:footnotes>`]);
  if (o.numbering) parts.push(["numbering.xml", "numbering", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0">${[0, 1].map((i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%${i + 1}."/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`).join("")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`]);
  const ids = Object.fromEntries(parts.map(([name], i) => [name, `rId${10 + i}`]));
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${REL}${type}" Target="${target}"/>`;
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${parts.map(([name, type]) => `<Override PartName="/word/${name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type === "header" ? "header" : type}+xml"/>`).join("")}</Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}">${rel("rId1", "officeDocument", "word/document.xml")}</Relationships>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}">${parts.map(([name, type]) => rel(ids[name], type, name)).join("")}</Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}${o.header !== undefined ? SECT.replace("rId10", ids["header1.xml"]) : SECT.replace(/<w:headerReference[^>]*\/>/, "")}</w:body></w:document>`),
  };
  for (const [name, , xml] of parts) files[`word/${name}`] = strToU8(xml);
  return zipSync(files);
}
const schema = realEditor().schema;
const parts = async (m: DocModel) => Object.fromEntries(Object.entries(unzipSync(await exportDocx(m))).map(([k, v]) => [k, strFromU8(v)]));
const words = (xml: string) => [...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map((m) => [...m[1].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(""));
const REVS = /<w:(ins|del|moveFrom|moveTo|rPrChange|pPrChange|moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd)\b/;
const nodes = (n: PNode, out: PNode[] = []) => { out.push(n); for (const c of n.content ?? []) nodes(c, out); return out; };
const bodyOf = (d: string) => d.slice(d.indexOf("<w:body>") + 8, d.indexOf("<w:sectPr"));

test("#1 a text box's words edited after Accept all on a formatting change are saved", async () => {
  const box = `<w:r><w:pict><v:shape id="Box1" type="#_x0000_t202" style="width:200pt;height:60pt"><v:textbox><w:txbxContent><w:p><w:r><w:rPr><w:b/><w:rPrChange ${R(7)}><w:rPr/></w:rPrChange></w:rPr><w:t>OLD</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  const r = importDocx(docx(`<w:p>${box}</w:p>`));
  // Accept all, as the review bar does it to a text box: the box carries its decided XML
  const isl = nodes(r.model.doc).find((n) => n.type === "island" && n.attrs?.kind === "textbox")!;
  isl.attrs!.xml = stories.decideXml(r.model.source!.islands[isl.attrs!.id], true);
  assert.doesNotMatch(isl.attrs!.xml, /rPrChange/);
  isl.attrs!.edit = ["REPLACEMENT"]; // then its words, edited here (boxes.tsx)
  const d = (await parts(r.model))["word/document.xml"];
  assert.match(d, /REPLACEMENT/);
  assert.doesNotMatch(d, /OLD|rPrChange/);
  assert.match(d, /<w:b\/>/, "the accepted bold stays on the edited words");
});

test("#2 joining paragraphs keeps another reviewer's pending change: Alice's deleted mark accepted, then Bob's inserted mark rejected gives ABC", () => {
  // in the text
  const r = importDocx(docx(p("A", `<w:rPr><w:del ${R(1, "Alice")}/></w:rPr>`) + p("B", `<w:rPr><w:ins ${R(2, "Bob")}/></w:rPr>`) + p("C")));
  let st = realState(r.model.doc);
  st = st.apply(decide(st, true, { author: "Alice" }));
  assert.deepEqual(changes(st.doc).map((c) => [c.kind, c.author]), [["pIns", "Bob"]], "Bob's mark is still pending on the joined paragraph");
  st = st.apply(decide(st, false, { author: "Bob" }));
  assert.deepEqual(st.doc.content.content.map((n) => n.textContent), ["ABC"]);
  // in Word XML (a header, a text box)
  const xml = p("A", `<w:rPr><w:del ${R(1, "Alice")}/></w:rPr>`) + p("B", `<w:rPr><w:ins ${R(2, "Bob")}/></w:rPr>`) + p("C");
  const once = stories.decideXml(xml, true, { author: "Alice" });
  assert.deepEqual(stories.xmlRevisions(once).map((x) => x.author), ["Bob"]);
  assert.deepEqual(words(stories.decideXml(once, false, { author: "Bob" })), ["ABC"]);
});

test("#3 several joins in a row: Reject all on two inserted marks, Accept all on two deleted marks, the file still saves", async () => {
  const ins = p("A", `<w:rPr><w:ins ${R(1)}/></w:rPr>`) + p("B", `<w:rPr><w:ins ${R(2)}/></w:rPr>`) + p("C");
  const del = p("D", `<w:rPr><w:del ${R(3)}/></w:rPr>`) + p("E", `<w:rPr><w:del ${R(4)}/></w:rPr>`) + p("F");
  for (const [accept, want] of [[false, ["ABC", "D", "E", "F"]], [true, ["A", "B", "C", "DEF"]]] as const) {
    const r = importDocx(docx(p("Body"), { header: ins + del }));
    r.model.decisions = [{ accept }];
    const h = (await parts(r.model))["word/header1.xml"]; // used to throw SaveRefused: the join edits overlapped
    assert.equal(checkXml(h), null);
    assert.deepEqual(words(h), want);
    assert.doesNotMatch(h, REVS);
  }
});

test("#4 a header table's inserted row goes when rejected, its deleted row when accepted", () => {
  const cell = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
  const tbl = `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell(p("Kept"))}</w:tr><w:tr><w:trPr><w:ins ${R(1)}/></w:trPr>${cell(p("New"))}</w:tr><w:tr><w:trPr><w:del ${R(2)}/></w:trPr>${cell(p("Old"))}</w:tr></w:tbl>${p("End")}`;
  assert.deepEqual(words(stories.decideXml(tbl, false)), ["Kept", "Old", "End"]);
  assert.deepEqual(words(stories.decideXml(tbl, true)), ["Kept", "New", "End"]);
  for (const accept of [true, false]) assert.doesNotMatch(stories.decideXml(tbl, accept), REVS);
  // a table whose rows all go goes too; the same rows in the text, decided in the editor
  assert.deepEqual(words(stories.decideXml(tbl.replace(/<w:tr>.*?Kept.*?<\/w:tr>/, ""), true)), ["New", "End"]);
  assert.equal(stories.decideXml(`<w:tbl><w:tblPr/><w:tblGrid/><w:tr><w:trPr><w:ins ${R(1)}/></w:trPr>${cell(p("New"))}</w:tr></w:tbl>${p("End")}`, false), p("End"));
  const r = importDocx(docx(tbl));
  for (const [accept, want] of [[true, ["Kept", "New", "End"]], [false, ["Kept", "Old", "End"]]] as const) {
    const st = realState(r.model.doc);
    assert.deepEqual(changes(st.doc).filter((c) => c.kind.startsWith("r")).map((c) => c.kind), ["rIns", "rDel"]);
    const out = st.apply(decide(st, accept)).doc;
    const texts: string[] = []; out.descendants((n) => { if (n.isTextblock) texts.push(n.textContent); return true; });
    assert.deepEqual(texts, want);
  }
});

test("#5 Reject all on an insertion inside a deletion leaves nothing of it, and Accept all neither", () => {
  for (const xml of [
    p("A ") .replace("</w:p>", `<w:del ${R(1, "Lee Park")}><w:ins ${R(2)}><w:r><w:delText>NEW</w:delText></w:r></w:ins></w:del></w:p>`),
    p("A ").replace("</w:p>", `<w:ins ${R(2)}><w:del ${R(1, "Lee Park")}><w:r><w:delText>NEW</w:delText></w:r></w:del></w:ins></w:p>`),
  ]) for (const accept of [true, false]) {
    const out = stories.decideXml(xml, accept);
    assert.deepEqual(words(out), ["A "], out);
    assert.doesNotMatch(out, REVS);
  }
});

test("#6 a paragraph mark's formatting change next to a paragraph change: Reject gives the italic back, Accept keeps the bold", async () => {
  const pPr = `<w:jc w:val="center"/><w:rPr><w:b/><w:rPrChange ${R(1)}><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:pPrChange ${R(2)}><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>`;
  const mark = (xml: string) => /<w:pPr>[\s\S]*?<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(xml)?.[1] ?? "";
  // in Word XML
  const no = stories.decideXml(p("Both", pPr), false), yes = stories.decideXml(p("Both", pPr), true);
  assert.equal(mark(no), "<w:i/>"); assert.match(no, /<w:jc w:val="right"\/>/);
  assert.equal(mark(yes), "<w:b/>"); assert.match(yes, /<w:jc w:val="center"\/>/);
  for (const x of [no, yes]) assert.doesNotMatch(x, REVS);
  // in the text
  for (const [accept, want] of [[false, "<w:i/>"], [true, "<w:b/>"]] as const) {
    const r = importDocx(docx(p("Both", pPr)));
    const st = realState(r.model.doc);
    assert.deepEqual(changes(st.doc).map((c) => c.kind), ["pChange", "pMark"]);
    r.model.doc = st.apply(decide(st, accept)).doc.toJSON() as PNode;
    const d = bodyOf((await parts(r.model))["word/document.xml"]);
    assert.equal(mark(d), want, d);
    assert.doesNotMatch(d, REVS);
  }
});

test("#7 a tracked change inside a content control in a note is counted and decided", async () => {
  const note = `${p("Note.")}<w:sdt><w:sdtPr><w:id w:val="42"/></w:sdtPr><w:sdtContent><w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r><w:ins ${R(5)}><w:r><w:t>added</w:t></w:r></w:ins></w:p></w:sdtContent></w:sdt>`;
  const r = importDocx(docx(`<w:p><w:r><w:t>Text</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>`, { notes: note }));
  const islands = r.model.source!.islands;
  assert.equal(stories.noteChanges(r.model.notes!, schema, islands).length, 1, "the change in the content control counts");
  for (const [accept, want] of [[true, "Kept added"], [false, "Kept "]] as const) {
    const notes = stories.decideNotes(r.model.notes!, schema, accept, {}, islands);
    assert.equal(stories.noteChanges(notes, schema, islands).length, 0);
    const control = Object.values(notes).flatMap((n) => n.content.flatMap((b) => nodes(b))).find((n) => n.type?.startsWith("island"))!;
    assert.equal(control.attrs!.text, want, "the control shows its decided words");
    const f = (await parts({ ...r.model, notes }))["word/footnotes.xml"];
    assert.equal(checkXml(f), null);
    assert.ok(words(f).includes(want), JSON.stringify(words(f)));
    assert.doesNotMatch(f.slice(f.indexOf('w:id="1"')), REVS);
  }
});

test("#8 a whole paragraph moved in a header leaves no empty paragraph behind", () => {
  const rs = (tag: string, id: number) => `<w:${tag}RangeStart w:id="${id}" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z" w:name="m1"/>`;
  const xml = p("First") + rs("moveFrom", 10) + p("Moved", `<w:rPr><w:moveFrom ${R(11)}/></w:rPr>`).replace(/<w:r>.*<\/w:r>/, `<w:moveFrom ${R(12)}><w:r><w:t>Moved</w:t></w:r></w:moveFrom>`) + `<w:moveFromRangeEnd w:id="10"/>` +
    p("Middle") + rs("moveTo", 13) + p("Moved", `<w:rPr><w:moveTo ${R(14)}/></w:rPr>`).replace(/<w:r>.*<\/w:r>/, `<w:moveTo ${R(15)}><w:r><w:t>Moved</w:t></w:r></w:moveTo>`) + `<w:moveToRangeEnd w:id="13"/>` + p("Last");
  assert.deepEqual(words(stories.decideXml(xml, true)), ["First", "Middle", "Moved", "Last"]);
  assert.deepEqual(words(stories.decideXml(xml, false)), ["First", "Moved", "Middle", "Last"]);
  for (const accept of [true, false]) assert.doesNotMatch(stories.decideXml(xml, accept), REVS);
});

test("#9 a moved paragraph's mark in a note becomes a change that's decided", async () => {
  const note = p("Note.") + `<w:moveFromRangeStart w:id="10" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z" w:name="m1"/>` +
    `<w:p><w:pPr><w:rPr><w:moveFrom ${R(11)}/></w:rPr></w:pPr><w:moveFrom ${R(12)}><w:r><w:t>Moved</w:t></w:r></w:moveFrom></w:p><w:moveFromRangeEnd w:id="10"/>` +
    p("Middle") + `<w:moveToRangeStart w:id="13" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z" w:name="m1"/>` +
    `<w:p><w:pPr><w:rPr><w:moveTo ${R(14)}/></w:rPr></w:pPr><w:moveTo ${R(15)}><w:r><w:t>Moved</w:t></w:r></w:moveTo></w:p><w:moveToRangeEnd w:id="13"/>` + p("Last");
  const r = importDocx(docx(`<w:p><w:r><w:t>Text</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>`, { notes: note }));
  const kinds = stories.noteChanges(r.model.notes!, schema).map((c) => c.id);
  assert.ok(kinds.includes("11") && kinds.includes("14"), `the moved marks are changes: ${kinds}`);
  for (const [accept, want] of [[true, ["Note.", "Middle", "Moved", "Last"]], [false, ["Note.", "Moved", "Middle", "Last"]]] as const) {
    const m = stories.decideModel(r.model, schema, accept);
    const f = (await parts(m))["word/footnotes.xml"], one = f.slice(f.indexOf('<w:footnote w:id="1"'));
    assert.deepEqual(words(one).map((w) => w.trim()), want); // (a note made without its number gets one, and a space)
    assert.doesNotMatch(one, REVS);
  }
  // still pending, it's written back as a move
  const kept = (await parts(r.model))["word/footnotes.xml"];
  assert.match(kept, /<w:pPr><w:rPr><w:moveFrom\b/);
});

test("#10 a numbered item indented after its paragraph change was rejected is saved at its new level", async () => {
  const r = importDocx(docx(p("One", `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>`) + p("Two", `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:jc w:val="center"/><w:pPrChange ${R(3)}><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:pPrChange>`), { numbering: true }));
  let st = realState(r.model.doc);
  st = st.apply(decide(st, false));
  // Indent more on the second item
  let at = -1; st.doc.descendants((n, pos) => { if (at < 0 && n.isTextblock && n.textContent === "Two") at = pos + 1; return at < 0; });
  st = st.apply(st.tr.setSelection(TextSelection.create(st.doc, at)));
  assert.ok(sinkListItem(schema.nodes.listItem)(st, (tr) => { st = st.apply(tr); }), "the item went in a level");
  r.model.doc = st.doc.toJSON() as PNode;
  const d = bodyOf((await parts(r.model))["word/document.xml"]);
  const two = /<w:p\b(?:(?!<w:p\b)[\s\S])*?Two/.exec(d)![0];
  assert.match(two, /<w:ilvl w:val="1"\/>/, two);
  assert.doesNotMatch(two, /<w:jc w:val="center"\/>/, "the rejected centring stays rejected");
});

test("a pending move written back after an edit: the moved-away words stay w:t (Word refuses w:delText in w:moveFrom)", async () => {
  const body = `<w:moveFromRangeStart w:id="10" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z" w:name="m1"/>` +
    `<w:p><w:pPr><w:rPr><w:moveFrom ${R(11)}/></w:rPr></w:pPr><w:moveFrom ${R(12)}><w:r><w:t>Moved</w:t></w:r></w:moveFrom></w:p><w:moveFromRangeEnd w:id="10"/>` + p("Middle") +
    `<w:moveToRangeStart w:id="13" w:author="Ana Ortiz" w:date="2026-10-01T09:00:00Z" w:name="m1"/><w:p><w:pPr><w:rPr><w:moveTo ${R(14)}/></w:rPr></w:pPr><w:moveTo ${R(15)}><w:r><w:t>Moved</w:t></w:r></w:moveTo></w:p><w:moveToRangeEnd w:id="13"/>`;
  const r = importDocx(docx(body));
  for (const n of nodes(r.model.doc)) if (n.text === "Moved") n.text = "Moved!";
  const d = bodyOf((await parts(r.model))["word/document.xml"]);
  assert.match(d, /<w:moveFrom w:id="\d+"[^>]*><w:r><w:t>Moved!<\/w:t><\/w:r><\/w:moveFrom>/, d);
  assert.doesNotMatch(d, /w:delText/);
  assert.match(d, /<w:pPr><w:rPr><w:moveFrom\b[^>]*\/><\/w:rPr><\/w:pPr>/, "the moved paragraph's mark is still a move");
  assert.match(d, /<w:moveFromRangeStart\b[\s\S]*<w:moveFromRangeEnd w:id="10"\/>/, "its range stays while the move is pending");
});
