// The review's ninth round, and the classes behind it: every reader of the document's words reads them as accepted
// (accepted.ts), Track changes records every edit or stops it, every editor of the document is made by one factory with
// the document's Track changes, and every decision (a single one too) goes through the cross-check. Typing, tables and
// decisions go through the editor's own plugins (a headless editor with all of them: office-doc-sequences.ts Session).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Editor } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { decideModel, decision } from "../src/office/doc/stories.ts";
import { acceptedBefore, acceptedHeadings, acceptedStats } from "../src/office/doc/accepted.ts";
import { changes, decide } from "../src/office/doc/track.ts";
import { toMarkdown, toText } from "../src/office/doc/markdown.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { docEditor, findKey } from "../src/office/doc/extensions.ts";
import { buildToc, insertCrossRef } from "../src/office/doc/doc-ops.ts";
import { bookmarks, refTargets } from "../src/office/doc/xref.ts";
import { selectionText } from "../src/office/doc/helper-edit.ts";
import { modelProblems } from "../src/office/doc/docx-check.ts";
import { parseXml } from "../src/office/xml.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session } from "./office-doc-sequences.ts";

const WNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", RNS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const W = `xmlns:w="${WNS}" xmlns:r="${RNS}"`;
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships", T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const h1 = (t: string, inner = run1(t)) => p(inner, '<w:pStyle w:val="Heading1"/>');
const tc = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
const tbl = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${rows}</w:tbl>`;
const TOC = `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>` +
  p(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run1("Old entry")}`, '<w:pStyle w:val="TOC1"/>') +
  p('<w:r><w:fldChar w:fldCharType="end"/></w:r>') + `</w:sdtContent></w:sdt>`;
/** A Word file of these body paragraphs (and settings, when given). */
function docx(body: string, settings = "") {
  const style = (id: string, name: string, more = "") => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${more}</w:style>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${CT}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}styles+xml"/>${settings ? `<Override PartName="/word/settings.xml" ContentType="${CT}settings+xml"/>` : ""}</Types>`,
    "_rels/.rels": `<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${T}officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId2" Type="${T}styles" Target="styles.xml"/>${settings ? `<Relationship Id="rId3" Type="${T}settings" Target="settings.xml"/>` : ""}</Relationships>`,
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
    "word/styles.xml": `<?xml version="1.0"?><w:styles ${W}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${style("Code", "Code")}${style("Heading1", "heading 1", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>')}${style("TOC1", "toc 1")}</w:styles>`,
    ...(settings ? { "word/settings.xml": `<?xml version="1.0"?><w:settings ${W}>${settings}</w:settings>` } : {}),
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const docXml = (files: Record<string, Uint8Array>) => strFromU8(files["word/document.xml"]);
const tocAt = (s: Session) => { let at = -1; s.state.doc.descendants((n, pos) => { if (n.type.name === "toc" && at < 0) at = pos; return at < 0; }); return at; };
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };

// a heading in a deleted row, deleted words in a paragraph, a bookmark round deleted words, and a heading that stays
const SECRET = TOC + tbl(`<w:tr>${tc(p(run1("Keep")))}</w:tr><w:tr><w:trPr><w:del ${REV(1)}/></w:trPr>${tc(h1("SECRET HEADING"))}</w:tr>`) +
  p(run1("Open ") + `<w:bookmarkStart w:id="7" w:name="Gone"/><w:del ${REV(2)}><w:r><w:delText>SECRET WORDS</w:delText></w:r></w:del><w:bookmarkEnd w:id="7"/>` + run1(" close")) +
  h1("Visible heading") + p(run1("End"));

test("#1 updating the table of contents never lists a heading in a deleted row: not in the entries, the helper's text, the Markdown or the saved file after Accept all", () => {
  const s = new Session(docx(SECRET));
  buildToc(s.editor, tocAt(s), s.islands, [], s.tag);
  const entries = (s.state.doc.nodeAt(tocAt(s))!.attrs.entries as { text: string }[]).map((e) => e.text);
  assert.deepEqual(entries, ["Visible heading"], "the table lists what Accept all leaves");
  assert.doesNotMatch(toText(s.model().doc, s.model()), /SECRET/, "the helper's text (index.tsx docText)");
  assert.doesNotMatch(toMarkdown(s.model().doc, s.model()), /SECRET/);
  const accepted = decideModel(s.model(), s.editor.schema, true);
  const xml = docXml(unzipSync(writeDocx(accepted, s.r.model.source!)));
  assert.doesNotMatch(xml, /SECRET/, "accepted and saved: the row went, and the table never listed it");
  assert.match(xml, /Visible heading/);
  s.destroy();
});

test("A: every reader of the document's words reads them as Accept all leaves them, through accepted.ts", () => {
  const s = new Session(docx(SECRET));
  const doc = s.editor.getJSON() as PNode;
  // the table of contents and cross-references: headings as accepted
  assert.deepEqual(acceptedHeadings(doc, s.islands).map((h) => h.text), ["Visible heading"]);
  assert.deepEqual(refTargets(doc, s.islands).map((t) => t.text), ["Visible heading"]);
  buildToc(s.editor, tocAt(s), s.islands, [], s.tag);
  assert.ok(!JSON.stringify(s.state.doc.nodeAt(tocAt(s))!.attrs.entries).includes("SECRET"), "the table of contents");
  // a bookmark's words (a cross-reference's result): the accepted ones
  assert.deepEqual(bookmarks(s.editor.getJSON() as PNode, s.islands).map((b) => [b.name, b.text]), [["Gone", ""]]);
  s.editor.commands.setTextSelection(textPos(s, "End"));
  insertCrossRef(s.editor, s.islands, s.tag, { bookmark: "Gone" }, "text");
  const fields: string[] = []; s.state.doc.descendants((n) => { if (n.type.name === "island" && n.attrs.label === "REF field") fields.push(String(n.attrs.text ?? "") + String(n.attrs.xml ?? "")); return true; });
  assert.equal(fields.length, 1);
  assert.doesNotMatch(fields[0], /SECRET/, "a cross-reference never shows deleted words");
  // the exports and the helper's text
  for (const out of [toText(s.model().doc, s.model()), toMarkdown(s.model().doc, s.model())]) assert.doesNotMatch(out, /SECRET/);
  // the word count
  const words = acceptedStats(s.model(), s.editor.schema).words;
  assert.equal(words, acceptedStats(decideModel(s.model(), s.editor.schema, true), s.editor.schema).words, "the count is the accepted text's");
  // find: deleted words and a deleted row's words are never found
  s.editor.commands.setFind("SECRET");
  assert.equal(findKey.getState(s.state)?.matches.length, 0, "find");
  // the helper's selection: a range over deleted words reads without them
  const all = selectionText(s.state.doc, 1, s.state.doc.content.size - 1).text;
  assert.doesNotMatch(all, /SECRET/, "the helper's selection");
  // dictation's context: the words before the cursor, deleted ones left out
  assert.doesNotMatch(acceptedBefore(s.state.doc.resolve(textPos(s, " close") + 6), 40), /SECRET/, "dictation");
  s.destroy();
});

test("A: no reader decides for itself which words are deleted: each one asks accepted.ts (accepted-text.ts gone, goneRow)", () => {
  const src = (f: string) => readFileSync(new URL(`../src/office/doc/${f}`, import.meta.url), "utf8");
  // every consumer of the document's words, and what it reads them through
  const CONSUMERS: [string, RegExp][] = [
    ["doc-ops.ts", /acceptedHeadings\(/],          // the table of contents (buildToc), cross-references (insertCrossRef)
    ["xref.ts", /acceptedHeadings\(|accepted\(/],   // cross-reference targets and their words
    ["markdown.ts", /accepted\(/],                  // the Markdown and text exports, and the helper's text (toText)
    ["pdf-export.ts", /accepted\(/],                // the PDF
    ["extensions.ts", /acceptedChars\(/],           // find and replace
    ["helper-edit.ts", /gone\(|acceptedBefore\(/],   // the helper's selection
    ["dictation.ts", /acceptedBefore\(/],           // dictation's context
    ["index.tsx", /acceptedStats\(/],               // the word count
    ["notes.ts", /gone\(/],                         // a note's words
    ["model.ts", /gone\(/],                         // plain text (read on the accepted text: acceptedStats)
  ];
  for (const [file, through] of CONSUMERS) {
    const s = src(file);
    assert.match(s, through, `${file} reads the words through accepted.ts`);
    assert.doesNotMatch(s, /type(\.name)?\s*===\s*"deletion"|rRev\??\.kind\s*===\s*"del"/, `${file} decides on its own which words are deleted`);
  }
  // the helper's whole-document text is the text export, which is accepted
  assert.match(src("index.tsx"), /docText=\{\(\) => toText\(/);
});

test("#2 a replacement from a paragraph into a table cell is recorded so Reject all puts it back, or stopped: never made untracked", () => {
  const s = new Session(docx(p(run1("Alpha")) + tbl(`<w:tr>${tc(p(run1("Beta")))}</w:tr>`) + p(run1("End"))));
  s.track.on = true;
  const before = s.state.doc, rejectedBefore = s.state.apply(decide(s.state, false)).doc.textContent;
  const from = textPos(s, "Alpha") + 2, to = textPos(s, "Beta") + 2;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, from, to)));
  s.dispatch(s.state.tr.insertText("NEW"));
  if (s.state.doc.eq(before)) assert.equal(s.refusals, 1, "stopped, and the owner told why");
  else assert.equal(s.state.apply(decide(s.state, false)).doc.textContent, rejectedBefore, "recorded: Reject all gives it back");
  assert.notEqual(s.state.doc.textContent, "AlNEWtaEnd", "never made as plain, untracked words");
  s.destroy();
});

test("B: with Track changes on, every kind of step is recorded so Reject all puts it back, or stopped", () => {
  const steps: [string, (s: Session) => void][] = [
    ["Replace (typing)", (s) => s.dispatch(s.state.tr.insertText("x", textPos(s, "Alpha") + 1))],
    ["ReplaceAround (a paragraph's alignment)", (s) => s.editor.chain().setTextSelection(textPos(s, "Alpha") + 1).setPara({ textAlign: "center" }).run()],
    ["ReplaceAround (a list)", (s) => s.editor.chain().setTextSelection(textPos(s, "Alpha") + 1).toggleBulletList().run()],
    ["ReplaceAround (a heading)", (s) => s.editor.chain().setTextSelection(textPos(s, "Alpha") + 1).setHeading({ level: 2 }).run()],
    ["AddMark", (s) => s.editor.chain().setTextSelection({ from: textPos(s, "Alpha"), to: textPos(s, "Alpha") + 5 }).toggleBold().run()],
    ["RemoveMark", (s) => s.editor.chain().setTextSelection({ from: textPos(s, "Bold"), to: textPos(s, "Bold") + 4 }).toggleBold().run()],
    ["AddNodeMark", (s) => { let at = -1; s.state.doc.descendants((n, pos) => { if (n.type.name === "hardBreak") at = pos; return true; }); s.dispatch(s.state.tr.addNodeMark(at, s.editor.schema.marks.italic.create())); }],
    ["Attr", (s) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.type.name === "paragraph") at = pos; return at < 0; }); s.dispatch(s.state.tr.setNodeAttribute(at, "indentLeft", 36)); }],
    ["a table put in", (s) => s.editor.chain().setTextSelection(textPos(s, "Alpha") + 1).insertTable({ rows: 2, cols: 2, withHeaderRow: false }).run()],
  ];
  const body = p(run1("Alpha") + "<w:r><w:br/></w:r>" + run1(" beta")) + p(`<w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r>`) + p(run1("End"));
  for (const [name, step] of steps) {
    const s = new Session(docx(body));
    s.track.on = true;
    const before = s.state.doc, rejected = (d: EditorState) => JSON.stringify(d.apply(decide(d, false)).doc.toJSON().content);
    const want = rejected(s.state);
    step(s);
    if (!s.state.doc.eq(before)) assert.equal(rejected(s.state), want, `${name}: recorded, Reject all gives it back`);
    s.destroy();
  }
});

test("#3 a note's words are tracked as the text's are: the notes editor is made by the one factory with the document's Track changes", () => {
  // the file says Track changes is on
  const r = importDocx(docx(p(run1("Text")), "<w:trackRevisions/>"));
  assert.equal(r.model.track, true);
  // the notes editor (notes-area.tsx) is made as the text's is: docEditor with the document's TrackOptions
  const notesArea = readFileSync(new URL("../src/office/doc/notes-area.tsx", import.meta.url), "utf8");
  assert.match(notesArea, /extensions: docEditor\(track,/);
  // so replacing a note's words records them, and Reject all puts them back
  const ed = new Editor({ element: null, extensions: docEditor({ author: () => "Owner", on: () => !!r.model.track }), content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Note." }] }] } });
  ed.view.updateState(EditorState.create({ doc: ed.state.doc, plugins: ed.extensionManager.plugins }));
  ed.view.dispatch(ed.state.tr.insertText("Replaced.", 1, 6));
  assert.deepEqual(changes(ed.state.doc).map((c) => c.kind).sort(), ["deletion", "insertion"]);
  assert.equal(ed.state.apply(decide(ed.state, false)).doc.textContent, "Note.");
  ed.destroy();
});

test("C: every editor of the document's words is made by docEditor, which takes the document's Track changes", () => {
  const dir = new URL("../src/office/doc/", import.meta.url);
  const files = ["index.tsx", "notes-area.tsx", "boxes.tsx", "comments.tsx", "sections.tsx", "dialogs.tsx", "side.tsx", "review.tsx", "helper.tsx", "dictate.tsx", "toolbar.tsx"];
  let editors = 0;
  for (const f of files) {
    const s = readFileSync(new URL(f, dir), "utf8");
    for (const m of s.matchAll(/(useEditor|new Editor)\(\{[\s\S]*?extensions:\s*([^,\n]+)/g)) { editors++; assert.match(m[2], /^docEditor\(track\b/, `${f}: an editor made without the document's Track changes`); }
  }
  assert.equal(editors, 2, "the text's editor and each note's");
  // docExtensions itself is only called by docEditor, or for the schema alone (no editor)
  const ext = readFileSync(new URL("extensions.ts", dir), "utf8"), acc = readFileSync(new URL("accepted.ts", dir), "utf8");
  assert.equal([...ext.matchAll(/\bdocExtensions\(/g)].length, 1, "docEditor's own call");
  assert.match(acc, /getSchema\(docExtensions\(\)\)/);
});

test("#4 a single Accept of a paragraph mark that joins a line break into code makes what Word makes, one code paragraph, and goes through the cross-check", () => {
  const body = p(run1("A") + "<w:r><w:br/></w:r>" + run1("B"), `<w:rPr><w:del ${REV(1)}/></w:rPr>`) + p(run1("Code"), '<w:pStyle w:val="Code"/>') + p(run1("End"));
  const s = new Session(docx(body));
  assert.equal(s.state.doc.child(1).attrs.codeStyle, true);
  const id = changes(s.state.doc).find((c) => c.kind === "pDel")!.id;
  // the cross-check runs for a single decision too (review.tsx), and here the editor and the XML agree
  const review = readFileSync(new URL("../src/office/doc/review.tsx", import.meta.url), "utf8");
  assert.match(review, /const why = others\?\.check\?\.\(accept, which\);/, "the review bar checks every decision, a single one too");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true, { ids: [id] }), [], "single");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), [], "all");
  // as Word has it (the oracle's join-into-code case): one paragraph in the code style's look, the break kept
  s.dispatch(decision(s.state, true, { ids: [id] }, s.islands));
  const first = s.state.doc.child(0);
  assert.equal(first.type.name, "paragraph");
  assert.equal(first.attrs.codeStyle, true);
  assert.deepEqual(first.content.content.map((n) => n.type.name), ["text", "hardBreak", "text"]);
  assert.equal(first.textContent, "ABCode");
  const xml = docXml(save(s));
  assert.match(xml, /<w:pStyle w:val="Code"\/>[\s\S]*A[\s\S]*<w:br\/>[\s\S]*BCode/, "saved as one Code paragraph with its break");
  assert.ok(!/<w:t[^>]*>B<\/w:t><\/w:r><\/w:p>\s*<w:p>/.test(xml), "never 'A' and '<br>BCode' apart");
  s.destroy();
});

test("D: a single decision the editor and the XML agree on goes through the same gate and passes", () => {
  const body = p(run1("Keep ") + `<w:ins ${REV(1)}>${run1("added")}</w:ins>` + run1(" and ") + `<w:del ${REV(2)}><w:r><w:delText>gone</w:delText></w:r></w:del>`) + p(run1("End"));
  const s = new Session(docx(body));
  for (const c of changes(s.state.doc)) for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept, { ids: [c.id] }), [], `${accept ? "accept" : "reject"} ${c.kind}`);
  // and one made here (its number given by the writer) is found in the XML by it
  s.track.on = true;
  s.dispatch(s.state.tr.insertText("new ", textPos(s, "End")));
  const mine = changes(s.state.doc).find((c) => c.author === "Owner")!;
  for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept, { ids: [mine.id] }), [], `${accept ? "accept" : "reject"} a change made here`);
  assert.deepEqual(modelProblems("word/document.xml", parseXml(docXml(save(s)))), []);
  s.destroy();
});
