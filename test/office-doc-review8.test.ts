// The third review of dictation, the helper panel and the package: one accepted text of the document for every view
// that promises it, parts read by their own encoding, dictation that never takes words typed meanwhile, helper text
// put in as whole paragraphs, the helper's work kept per document, every written part checked, and dictation's
// spacing read from the accepted text.
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { decodeXml, Pkg } from "../src/office/doc/ooxml.ts";
import { guard, SaveRefused } from "../src/office/doc/docx-write.ts";
import { toMarkdown, toText } from "../src/office/doc/markdown.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { accepted, acceptedStats } from "../src/office/doc/accepted.ts";
import { stats, type PNode } from "../src/office/doc/model.ts";
import { getSchema } from "@tiptap/core";
import { AllSelection, EditorState, TextSelection, type Transaction } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide, trackPlugin } from "../src/office/doc/track.ts";
import { dictate, TakePoint } from "../src/office/doc/dictation.ts";
import { applyRewrite, insertAs, Passage } from "../src/office/doc/helper-edit.ts";
import { keep, keptFor, seen } from "../src/office/doc/helper-keep.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const REV = (id: number) => `w:id="${id}" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"`;
const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;
const fref = (id: number) => `<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`;
const note = (id: number, words: string) => `<w:footnote w:id="${id}"><w:p><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteRef/></w:r>${run(` ${words}`)}</w:p></w:footnote>`;
const cell = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p(inner)}</w:tc>`;

/** A small Word file: a kept footnote; one referred to only from deleted words, one only from a deleted table row; a
 *  content control holding a deleted row and deleted words. Its settings and footnotes parts are written by `enc`
 *  (UTF-8 unless given). */
function file(enc: (xml: string) => Uint8Array = strToU8, trackOn = false): Uint8Array {
  const body =
    p(run("Opening words") + fref(1)) +
    p(`<w:del ${REV(10)}><w:r><w:delText>Gone words</w:delText></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="2"/></w:r></w:del>${run("Stays.")}`) +
    `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>` +
    `<w:tr>${cell(run("Kept cell"))}</w:tr>` +
    `<w:tr><w:trPr><w:del ${REV(11)}/></w:trPr>${cell(run("SECRET ROW") + fref(3))}</w:tr></w:tbl>` +
    `<w:sdt><w:sdtPr><w:id w:val="777"/><w:alias w:val="Terms"/></w:sdtPr><w:sdtContent>` +
    `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>${cell(run("Visible term"))}</w:tr>` +
    `<w:tr><w:trPr><w:del ${REV(12)}/></w:trPr>${cell(run("HIDDEN ROW TERM"))}</w:tr></w:tbl>` +
    p(`${run("Control words")}<w:del ${REV(13)}><w:r><w:delText> HIDDEN RUN</w:delText></w:r></w:del>`) +
    `</w:sdtContent></w:sdt>` +
    p(run("Closing.")) +
    `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;
  const seps = `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>`;
  const wide = enc !== strToU8, decl = wide ? '<?xml version="1.0" encoding="UTF-16" standalone="yes"?>' : DECL;
  // in the UTF-16 file the settings also hold even / odd headers and lettered footnotes, read from the same part
  const set = enc(`${decl}<w:settings ${W}>${trackOn ? "<w:trackRevisions/>" : ""}${wide ? "<w:evenAndOddHeaders/>" : ""}<w:footnotePr>${wide ? '<w:numFmt w:val="lowerLetter"/>' : ""}<w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr></w:settings>`);
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8(`${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT}document.main+xml"/><Override PartName="/word/settings.xml" ContentType="${CT}settings+xml"/><Override PartName="/word/footnotes.xml" ContentType="${CT}footnotes+xml"/></Types>`),
    "_rels/.rels": strToU8(`${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/_rels/document.xml.rels": strToU8(`${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}settings" Target="settings.xml"/><Relationship Id="rId2" Type="${REL}footnotes" Target="footnotes.xml"/></Relationships>`),
    "word/document.xml": strToU8(`${DECL}<w:document ${W}><w:body>${body}</w:body></w:document>`),
    "word/settings.xml": set,
    "word/footnotes.xml": enc(`${decl}<w:footnotes ${W}>${seps}${note(1, "Kept note.")}${note(2, "NOTE OF DELETED WORDS")}${note(3, "NOTE OF DELETED ROW")}</w:footnotes>`),
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [v, { mtime: new Date("2026-10-01T00:00:00Z") }]])) as Parameters<typeof zipSync>[0]);
}
const HIDDEN = /Gone|SECRET|HIDDEN|NOTE OF DELETED/;

test("#1 one accepted text: no deleted words, rows, notes referred to only from them, or content-control leftovers in the helper's text, the exports or the word count", async () => {
  const r = importDocx(file());
  const m = r.model;
  // the helper's whole-document text is toText(model.doc, model) (index.tsx docText, server/office-helper.ts)
  const text = toText(m.doc, m);
  assert.doesNotMatch(text, HIDDEN, text);
  assert.match(text, /Opening words\[1\]/);
  assert.match(text, /Kept cell/);
  assert.match(text, /Visible term/);
  assert.match(text, /Control words/);
  assert.match(text, /\[1\]\s+Kept note\./);
  assert.equal(text.match(/^\[\d\] /gm)?.length, 1, "only the kept note is listed");
  const md = toMarkdown(m.doc, m);
  assert.doesNotMatch(md, HIDDEN, md);
  assert.match(md, /\[\^1\]:\s+Kept note\./);
  assert.equal(md.match(/^\[\^\d\]:/gm)?.length, 1);
  // the word count: the accepted text's words (Opening words / Stays. / Kept cell / Visible term / Control words / Closing.)
  assert.equal(acceptedStats(m).words, 10);
  assert.equal(acceptedStats(m, null).words, 10, "an editor being taken down has no schema: the base one counts");
  assert.ok(stats(m.doc).words > 10, "the document as it is still holds them (they're only marked)");
  // the PDF
  const pdf = await exportPdf(m);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: pdf.bytes.slice(), verbosity: 0 }).promise;
  let all = "";
  for (let i = 1; i <= doc.numPages; i++) all += ((await (await doc.getPage(i)).getTextContent()).items as { str: string }[]).map((x) => x.str).join(" ") + "\n";
  assert.doesNotMatch(all, HIDDEN, all);
  assert.match(all, /Kept note\./);
  assert.match(all, /Visible term/);
  // and it's the review bar's own Accept all: nothing to decide is left in it
  const a = accepted(m);
  const left = (n: PNode): boolean => !!n.marks?.some((k) => k.type === "deletion" || k.type === "insertion") || !!n.attrs?.rRev || !!n.attrs?.pDel || !!n.content?.some(left);
  assert.equal(left(a.doc), false);
  assert.equal(accepted({ doc: a.doc, notes: a.notes, source: m.source }).doc, a.doc, "an accepted text comes back as it is");
});

test("#1 a table of contents still gets each heading's page when accepting takes a heading away", async () => {
  const { newModel } = await import("../src/office/doc/model.ts");
  const m = newModel();
  const rev = { id: "40", author: "Lee Park", date: "2026-10-01T09:00:00Z" };
  m.doc = { type: "doc", content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Alpha" }] },
    { type: "heading", attrs: { level: 1, pDel: rev }, content: [{ type: "text", text: "Beta" }] }, // its mark goes: it joins the paragraph below
    { type: "paragraph", content: [{ type: "text", text: "Body." }] },
    { type: "pageBreak" },
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Gamma" }] },
  ] } as PNode;
  const pages: number[] = [];
  await exportPdf(m, { headingPages: pages });
  assert.equal(pages[0], 1);
  assert.equal(pages[1], undefined, "Beta isn't a heading once accepted");
  assert.equal(pages[2], 2, "Gamma keeps its own page, not Beta's slot");
});

const utf16le = (s: string) => { const b = new Uint8Array(2 + s.length * 2); b[0] = 0xff; b[1] = 0xfe; for (let i = 0; i < s.length; i++) { b[2 + i * 2] = s.charCodeAt(i) & 0xff; b[3 + i * 2] = s.charCodeAt(i) >> 8; } return b; };
const utf16be = (s: string) => { const b = new Uint8Array(2 + s.length * 2); b[0] = 0xfe; b[1] = 0xff; for (let i = 0; i < s.length; i++) { b[2 + i * 2] = s.charCodeAt(i) >> 8; b[3 + i * 2] = s.charCodeAt(i) & 0xff; } return b; };

test("#2 UTF-16 settings and notes are read by their own encoding: Track Changes stays on, and an unchanged save keeps the setting", async () => {
  for (const enc of [utf16le, utf16be]) {
    const bytes = file(enc, true);
    const r = importDocx(bytes);
    assert.equal(r.model.track, true, "trackRevisions read from the UTF-16 settings");
    assert.equal(r.model.settings.evenOdd, true, "evenAndOddHeaders too");
    assert.equal(r.model.notePr?.footnote.fmt, "lowerLetter", "and the footnote format");
    assert.match(toText(r.model.doc, r.model), /Opening words\[a\][\s\S]*\[a\]\s+Kept note\./, "the UTF-16 footnotes part is read");
    // saved without a change: the settings part goes back as its own bytes, the setting in it
    const out = unzipSync(await exportDocx(r.model));
    const was = unzipSync(bytes)["word/settings.xml"];
    assert.deepEqual([...out["word/settings.xml"]], [...was]);
    assert.match(decodeXml(out["word/settings.xml"]), /<w:trackRevisions\/>/);
    assert.equal(importDocx(await exportDocx(r.model)).model.track, true, "opened again: still on");
    // switched off and saved: written once, as UTF-8, without it
    const off = unzipSync(await exportDocx({ ...r.model, track: false }));
    assert.doesNotMatch(strFromU8(off["word/settings.xml"]), /trackRevisions/);
    assert.match(strFromU8(off["word/settings.xml"]), /^<\?xml[^>]*encoding="UTF-8"/);
    assert.match(strFromU8(off["word/settings.xml"]), /<w:evenAndOddHeaders\/>/);
  }
});

test("#6 a part written as bytes counts as written: malformed XML written that way is refused; the file's own bytes aren't", () => {
  const zip = unzipSync(file());
  const broken = strToU8("<w:document><w:body><w:p></w:body>");
  // written as bytes over a well-formed part
  let pkg = new Pkg(zip);
  pkg.write("word/document.xml", broken);
  assert.ok(pkg.touched.has("word/document.xml"));
  assert.throws(() => guard(pkg, zip), (e: Error) => e instanceof SaveRefused && /word\/document\.xml/.test(e.message));
  // written as text first, then as bytes: still written, still checked
  pkg = new Pkg(zip);
  pkg.write("word/settings.xml", pkg.read("word/settings.xml")!);
  pkg.write("word/settings.xml", utf16le("<w:settings><w:zoom"));
  assert.throws(() => guard(pkg, zip), SaveRefused);
  // a new XML part written as bytes
  pkg = new Pkg(zip);
  pkg.write("customXml/item9.xml", strToU8("<a><b></a>"));
  assert.throws(() => guard(pkg, zip), SaveRefused);
  // bytes written back exactly as the file had them, a UTF-16 part too: its own, never refused, and they go out as given
  const wide = unzipSync(file(utf16le, true));
  pkg = new Pkg(wide);
  pkg.write("word/settings.xml", wide["word/settings.xml"]);
  pkg.write("word/document.xml", wide["word/document.xml"]);
  guard(pkg, wide);
  assert.deepEqual([...pkg.files()["word/settings.xml"]], [...wide["word/settings.xml"]]);
  // well-formed bytes written are fine, and are not re-encoded
  pkg = new Pkg(zip);
  const ok = utf16le('<?xml version="1.0" encoding="UTF-16"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>');
  pkg.write("word/settings.xml", ok);
  guard(pkg, zip);
  assert.deepEqual([...pkg.files()["word/settings.xml"]], [...ok]);
});

const schema = realEditor().schema;
const state = (doc: PNode, on = false) => realState(doc, { author: () => "Owner", on: () => on });
const para = (t: string) => ({ type: "paragraph", content: t ? [{ type: "text", text: t }] : undefined });
/** The editor's dispatch: the transaction and what Track Changes adds to it, each followed by `follow` (index.tsx). */
const editor = (st: EditorState, follow: (tr: Transaction) => void = () => {}) => {
  const ed = { st, apply: (tr: Transaction) => { const r = ed.st.applyTransaction(tr); ed.st = r.state; for (const t of r.transactions) follow(t); } };
  return ed;
};
const texts = (d: { content: { content: readonly { textContent: string }[] } }) => d.content.content.map((n) => n.textContent);

test("#3 words typed just after the selection while a piece is on its way stay; the piece replaces only what was selected", () => {
  for (const on of [false, true]) {
    const point = new TakePoint(1, 6); // "Alpha" selected when the mic was pressed
    const ed = editor(state({ type: "doc", content: [para("Alpha beta")] } as PNode, on), (t) => point.map(t));
    // the owner moves to the end of the selection and types
    ed.apply(ed.st.tr.setSelection(TextSelection.create(ed.st.doc, 6)));
    ed.apply(ed.st.tr.insertText(" PLUS", 6));
    // and typed just before it too
    ed.apply(ed.st.tr.insertText("Pre ", 1));
    dictate(() => ed.st, point, "Replacement.", ed.apply);
    const yes = ed.st.apply(decide(ed.st, true)).doc;
    assert.deepEqual(texts(yes), ["Pre Replacement. PLUS beta"], `switch ${on ? "on" : "off"}`);
  }
  // a collapsed point still follows words typed at it (the piece goes after them, as before)
  const point = new TakePoint(6, 6);
  const ed = editor(state({ type: "doc", content: [para("Alpha")] } as PNode), (t) => point.map(t));
  ed.apply(ed.st.tr.insertText(" typed", 6));
  dictate(() => ed.st, point, "said.", ed.apply);
  assert.deepEqual(texts(ed.st.doc), ["Alpha typed said."]);
  // a selection, a new paragraph said and words after it: they follow the new paragraph, with Track Changes on too
  for (const on of [false, true]) {
    const p2 = new TakePoint(1, 6);
    const e2 = editor(state({ type: "doc", content: [para("Alpha beta")] } as PNode, on), (t) => p2.map(t));
    dictate(() => e2.st, p2, "one. New paragraph. Two.", e2.apply);
    assert.deepEqual(texts(e2.st.apply(decide(e2.st, true)).doc), ["One.", "Two. beta"], `switch ${on ? "on" : "off"}`);
  }
});

test("#7 with Track Changes on, dictation's spacing and capitals come from the accepted text, never from deleted words", () => {
  const point = new TakePoint(1, 12); // "Alpha" to the end of "Beta"
  const ed = editor(state({ type: "doc", content: [para("Alpha"), para("Beta")] } as PNode, true), (t) => point.map(t));
  dictate(() => ed.st, point, "new paragraph. replacement.", ed.apply);
  const yes = ed.st.apply(decide(ed.st, true)).doc, no = ed.st.apply(decide(ed.st, false)).doc;
  assert.deepEqual(texts(yes), ["", "Replacement."]);
  assert.deepEqual(texts(no), ["Alpha", "Beta"]);
  // after deleted words in the same paragraph: the sentence before them counts, not them
  const p2 = new TakePoint(12, 12); // after "Done. gone"
  const e2 = editor(state({ type: "doc", content: [para("Done. gone")] } as PNode, true), (t) => p2.map(t));
  e2.apply(e2.st.tr.delete(7, 12)); // "gone" deleted (struck through, still there)
  dictate(() => e2.st, p2, "next one", e2.apply);
  assert.deepEqual(texts(e2.st.apply(decide(e2.st, true)).doc), ["Done. Next one"]);
});

test("#4 a helper's insertion goes in as whole paragraphs after a cell selection, Select All or a cursor", () => {
  const cellDoc = { type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [para("Cell")] }, { type: "tableCell", content: [para("Other")] }] }] }, para("After.")] } as PNode;
  const cellsOf = (d: EditorState["doc"]) => { const out: string[][] = []; d.descendants((n) => { if (n.type.name === "tableCell") { out.push(n.content.content.map((p) => p.textContent)); return false; } return true; }); return out; };
  // a cell selection: the words go at the end of the selected cell's words
  {
    const ed = editor(state(cellDoc));
    ed.apply(ed.st.tr.setSelection(CellSelection.create(ed.st.doc, 2)));
    insertAs(() => ed.st, ed.apply, ed.st.selection.to, "First.\n\nSecond.", "Codex");
    const yes = ed.st.apply(decide(ed.st, true)).doc, no = ed.st.apply(decide(ed.st, false)).doc;
    assert.deepEqual(cellsOf(yes), [["Cell First.", "Second."], ["Other"]]);
    assert.deepEqual(cellsOf(no), [["Cell"], ["Other"]]);
    assert.ok(changes(ed.st.doc).every((c) => c.author === "Codex"));
    assert.ok(changes(ed.st.doc).some((c) => c.kind === "pIns"), "the new paragraph mark is an insertion");
  }
  // Select All: at the end of the document's words
  {
    const ed = editor(state({ type: "doc", content: [para("Alpha"), para("Beta")] } as PNode, true));
    ed.apply(ed.st.tr.setSelection(new AllSelection(ed.st.doc)));
    insertAs(() => ed.st, ed.apply, ed.st.selection.to, "first.\n\nsecond.\nthird.", "Claude");
    assert.deepEqual(texts(ed.st.apply(decide(ed.st, true)).doc), ["Alpha", "Beta first.", "second.", "third."]);
    assert.deepEqual(texts(ed.st.apply(decide(ed.st, false)).doc), ["Alpha", "Beta"]);
  }
  // a cursor in the middle of a paragraph: the words after it end the last new paragraph
  {
    const ed = editor(state({ type: "doc", content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Start. End" }] }] } as PNode));
    insertAs(() => ed.st, ed.apply, 7, "One.\nTwo.", "Mira");
    const yes = ed.st.apply(decide(ed.st, true)).doc;
    // (a document may end with a heading, as in Word: the editor adds an empty paragraph only after a table or a kept block)
    assert.deepEqual(texts(yes), ["Start. One.", "Two. End"]);
    assert.deepEqual(yes.content.content.map((n) => n.type.name), ["heading", "heading"], "new paragraphs like the one they're typed into, as Enter makes them");
  }
  // a rewrite's insertion over several lines, in one step: whole paragraphs, nothing doubled
  {
    const ed = editor(state({ type: "doc", content: [para("Alpha beta")] } as PNode));
    applyRewrite(() => ed.st, ed.apply, 1, 11, "Alpha first.\n\nSecond beta", "Codex");
    assert.deepEqual(texts(ed.st.apply(decide(ed.st, true)).doc), ["Alpha first.", "Second beta"]);
    assert.deepEqual(texts(ed.st.apply(decide(ed.st, false)).doc), ["Alpha beta"]);
  }
});

test("#5 the helper's work is kept per document: a tab switch, the Comments tab or a folded panel don't throw it away", async () => {
  // per document, by its address: the same work comes back for the same file, another file has its own
  const a = keptFor<{ id: number; answer?: string }>("p:proj/Docs/a.docx");
  keep(a, { q: "half a question", turns: [{ id: 1 }], withProject: true });
  assert.equal(keptFor("p:proj/Docs/a.docx"), a);
  assert.equal(keptFor("p:proj/Docs/a.docx").q, "half a question");
  assert.notEqual(keptFor("lib:Documents/b.docx"), a);
  assert.equal(keptFor("lib:Documents/b.docx").turns.length, 0);
  // an answer that lands while no panel shows it is kept; a panel showing it is told
  let drawn = 0;
  const draw = () => { drawn++; };
  keep(a, { turns: [{ id: 1, answer: "Yes." }] });
  a.on.add(draw); keep(a, { q: "" }); a.on.delete(draw);
  assert.equal(drawn, 1);
  assert.equal(keptFor<{ id: number; answer?: string }>("p:proj/Docs/a.docx").turns[0].answer, "Yes.");
  // a suggestion's place holds when the document comes back reading the same, not when it reads differently
  const st = state({ type: "doc", content: [para("Alpha beta gamma")] } as PNode);
  a.passages.set(1, new Passage(7, 11));
  seen(a, st.doc);
  seen(a, state({ type: "doc", content: [para("Alpha beta gamma")] } as PNode).doc); // opened again, same words
  assert.equal(a.passages.size, 1);
  seen(a, state({ type: "doc", content: [para("Alpha beta, gamma")] } as PNode).doc); // opened again, changed elsewhere
  assert.equal(a.passages.size, 0, "its words can't be followed: the suggestion says they've changed");
  // the column keeps the panel mounted (hidden) on the Comments tab and when folded (side.tsx), rendered on the server
  const { createServer } = await import("vite");
  const vite = await createServer({ configFile: false, root: process.cwd(), logLevel: "silent", server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", oxc: { jsx: { runtime: "automatic" } }, optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { DocSide } = await vite.ssrLoadModule("/src/office/doc/side.tsx");
    const { createElement: h } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = (open: boolean, tab: string) => renderToStaticMarkup(h(DocSide, {
      side: { open, wide: false, tab, setTab() {}, show() {}, toggle() {}, widen() {} }, count: 1, scroll: { current: null },
      comments: h("div", { className: "doc-comments" }, "THE COMMENTS"), helper: () => h("div", { id: "the-helper" }, "THE HELPER"),
    }));
    for (const [open, tab, shown] of [[true, "helper", true], [true, "comments", false], [false, "helper", false], [false, "comments", false]] as const) {
      const out = html(open, tab);
      assert.match(out, /<div class="doc-side-body"( hidden="")?><div id="the-helper">THE HELPER<\/div><\/div>/, `${open ? "open" : "folded"}, ${tab}: the helper is there`);
      assert.equal(/class="doc-side-body" hidden=""/.test(out), !shown, `${open ? "open" : "folded"}, ${tab}: ${shown ? "shown" : "hidden"}`);
      assert.equal(out.includes("THE COMMENTS"), open && tab === "comments");
    }
  } finally { await vite.close(); }
});
