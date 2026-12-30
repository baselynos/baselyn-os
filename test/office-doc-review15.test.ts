// The review's tenth round, and the classes behind it: every reader of a kept piece's words reads them as Accept all
// leaves them (accepted-text.ts pieceWords); copy, cut and paste inside a document carry every inline and block kind
// the way Word's do (clipboard.ts); a kept piece's words are edited only when everything in it is something the
// editor writes back as it was (textbox.ts UNDERSTOOD); and nothing an edit didn't touch is written differently (the
// cell-end rule, and the writer's one occurrence of each block written back as it was: docx-write.ts owners).
// Typing, pasting and deciding go through the editor's own plugins (a headless editor: office-doc-sequences.ts Session).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TextSelection } from "@tiptap/pm/state";
import { Slice } from "@tiptap/pm/model";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { decideModel, decideXml } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { fileAtoms, modelAtoms, modelProblems } from "../src/office/doc/docx-check.ts";
import { parseXml } from "../src/office/xml.ts";
import { addBookmark, insertCrossRef, placedBookmarks, setBoxWords, startComment } from "../src/office/doc/doc-ops.ts";
import { bookmarks } from "../src/office/doc/xref.ts";
import { toMarkdown, toText } from "../src/office/doc/markdown.ts";
import { noteText } from "../src/office/doc/notes.ts";
import { plainText, type PNode } from "../src/office/doc/model.ts";
import { boxLines, UNDERSTOOD } from "../src/office/doc/textbox.ts";
import { clipOf, clipboardProps, keepClip, pasteOf } from "../src/office/doc/clipboard.ts";
import { changes, decide } from "../src/office/doc/track.ts";
import { Session } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const tc = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
const tbl = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${rows}</w:tbl>`;
const STYLES = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>`;
/** A Word file with these body blocks (and this text box's), its two footnotes, an endnote, a header and a footer. */
const open = (body: string, box = p(run1("Box words")), styles?: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : k.story === "textbox" ? box : p(run1(`In ${k.story}`))), styles)));
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const docXml = (files: Record<string, Uint8Array>) => strFromU8(files["word/document.xml"]);
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const paraOf = (s: Session, words: string) => { const $p = s.state.doc.resolve(textPos(s, words)); return { from: $p.before(), to: $p.after() }; };
const all = (s: Session) => modelAtoms(s.editor.getJSON() as PNode, s.notes, s.islands, s.comments);
/** Cut [from, to) as the editor's clipboard does it (the slice taken, then the selection deleted), and the clip. */
function cut(s: Session, from: number, to: number) {
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, from, to)));
  const clip = clipOf(s.state.selection.content(), s.where());
  s.dispatch(s.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
  return clip;
}
const copy = (s: Session, from: number, to: number) => { s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, from, to))); return clipOf(s.state.selection.content(), s.where()); };
const endOf = (s: Session, words: string) => textPos(s, words) + words.length;

// ── #1 and class A: a kept piece's words are read with its deletion state ──
const DELETED_DATE = `<w:del ${REV(1)}><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:delInstrText xml:space="preserve"> DATE </w:delInstrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:delText xml:space="preserve">SECRET </w:delText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:del>`;

test("#1 a cross-reference to a bookmark over a deleted field never shows the field's words: not as a live field, in the exports or the helper's text", () => {
  const s = open(p(`<w:bookmarkStart w:id="5" w:name="Target"/>${DELETED_DATE}${run1("PUBLIC")}<w:bookmarkEnd w:id="5"/>`) + p(run1("Refer here")));
  assert.equal(bookmarks(s.editor.getJSON() as PNode, s.islands).find((b) => b.name === "Target")?.text, "PUBLIC", "the bookmark's words, as accepted");
  s.editor.commands.setTextSelection(endOf(s, "Refer here"));
  insertCrossRef(s.editor, s.islands, s.tag, { bookmark: "Target" }, "text");
  let ref: { text?: string; xml?: string } | null = null;
  s.state.doc.descendants((n) => { if (n.type.name === "island" && n.attrs.label === "REF field") ref = n.attrs; return true; });
  assert.ok(ref, "the cross-reference");
  assert.equal(ref!.text, "PUBLIC");
  assert.doesNotMatch(String(ref!.xml), /SECRET/, "its result in the field");
  for (const out of [toText(s.model().doc, s.model()), toMarkdown(s.model().doc, s.model())]) assert.doesNotMatch(out, /SECRET/, "the exports and the helper's text");
  assert.doesNotMatch(docXml(unzipSync(writeDocx(decideModel(s.model(), s.editor.schema, true), s.r.model.source!))), /SECRET/, "accepted and saved");
  s.destroy();
});

test("A: every reader of a kept piece's words asks accepted-text.ts (pieceWords), xref.ts included, and none reads them itself", () => {
  const src = (f: string) => readFileSync(new URL(`../src/office/doc/${f}`, import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
  // every reader of an island's words: cross-references and bookmarks, a note's words, plain text (the word count), the
  // Markdown and text exports (the helper's text), the PDF
  for (const f of ["xref.ts", "notes.ts", "model.ts", "markdown.ts", "pdf-export.ts"]) {
    assert.match(src(f), /\bpieceWords\(/, `${f} reads a kept piece's words through pieceWords`);
    assert.doesNotMatch(src(f), /\b(?:attrs\??|a)\.text\b/, `${f} reads a kept piece's words itself`);
  }
  // and each gives no deleted piece's words
  const gone = { type: "island", attrs: { id: "x:1", kind: "field", label: "DATE field", text: "SECRET" }, marks: [{ type: "deletion", attrs: { id: "1", author: "Lee Park", date: "2026-10-01T09:00:00Z" } }] } as PNode;
  const doc = { type: "doc", content: [{ type: "paragraph", content: [gone, { type: "text", text: " PUBLIC" }] }] } as PNode;
  assert.doesNotMatch(plainText(doc), /SECRET/, "model.ts plainText");
  assert.doesNotMatch(noteText({ nid: "n", kind: "footnote", content: doc.content! }), /SECRET/, "notes.ts noteText");
  assert.doesNotMatch(toText(doc), /SECRET/, "markdown.ts toText");
  assert.doesNotMatch(toMarkdown(doc), /SECRET/, "markdown.ts toMarkdown");
  const marked = { type: "doc", content: [{ type: "paragraph", content: [{ type: "islandMark", attrs: { id: "x:s", kind: "marker", xml: '<w:bookmarkStart w:id="9" w:name="B"/>' } }, gone, { type: "text", text: "PUBLIC" }, { type: "islandMark", attrs: { id: "x:e", kind: "marker", xml: '<w:bookmarkEnd w:id="9"/>' } }] }] } as PNode;
  assert.deepEqual(bookmarks(marked, {}), [{ name: "B", text: "PUBLIC" }], "xref.ts bookmarks");
});

// ── #2 and class B: the clipboard inside a document ──
test("#2 cut a paragraph holding a footnote and paste it elsewhere (Track changes off): the number and the note move, and the save keeps the note's words", () => {
  const s = open(p(run1("Has a note")) + p(run1("Target here")));
  const nid = Object.values(s.notes).find((n) => n.kind === "footnote" && n.id === "1")!.nid, before = all(s);
  // the paragraph holding the footnote numbers ("Notes" + three references)
  const { from, to } = paraOf(s, "Notes");
  const clip = cut(s, from, to);
  assert.equal(all(s).noteRefs, before.noteRefs - 3, "the cut took the numbers out");
  s.paste(clip, endOf(s, "Target here"));
  assert.deepEqual(all(s), before, "a cut and a paste is a move: nothing lost");
  let refs = 0; s.state.doc.descendants((n) => { if (n.type.name === "noteRef" && n.attrs.nid === nid) refs++; return true; });
  assert.equal(refs, 1, "the same note, moved");
  const files = save(s);
  assert.match(strFromU8(files["word/footnotes.xml"]), /In footnote/, "the note's words are saved");
  assert.equal(fileAtoms(files).noteRefs, before.noteRefs);
  s.destroy();
});

test("#2 the editor's clipboard: a copy's HTML carries a token, and a paste of it in the same document puts back the very slice (handlePaste)", () => {
  const s = open(p(run1("Has a note")) + p(run1("Target here")));
  const props = clipboardProps({ where: () => s.where(), add: (n, c) => { s.notes = { ...s.notes, ...Object.fromEntries(n.map((x) => [x.nid, x])) }; s.comments = [...s.comments, ...c]; } });
  const { from, to } = paraOf(s, "Notes");
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, from, to)));
  const slice = props.transformCopied(s.state.selection.content(), s.editor.view);
  assert.ok(slice instanceof Slice);
  // (the token the serializer writes after ProseMirror's HTML: the last clip kept)
  const token = keepClip(clipOf(s.state.selection.content(), s.where()));
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, endOf(s, "Target here"))));
  const before = all(s);
  const event = { clipboardData: { getData: (t: string) => (t === "text/html" ? `<p>Notes</p><span data-doc-clip="${token}"></span>` : "Notes") }, preventDefault() {} } as unknown as ClipboardEvent;
  assert.equal(props.handlePaste(s.editor.view, event), true, "the clip is found and pasted");
  assert.equal(all(s).noteRefs, before.noteRefs + 3, "a copy brings its note numbers: three new notes");
  // HTML from anywhere else (no token, another document's) is ProseMirror's own paste, less what isn't this file's
  assert.equal(props.handlePaste(s.editor.view, { clipboardData: { getData: () => "<p>words</p>" }, preventDefault() {} } as unknown as ClipboardEvent), false);
  s.destroy();
});

test("B: copy and paste, and cut and paste, of a range holding every kind: nothing is lost, a cut moves, a copy is Word's copy", () => {
  const box = p(run1("Box words"));
  const body = p(`${run1("Start ")}<w:bookmarkStart w:id="7" w:name="Mark"/>${run1("marked")}<w:bookmarkEnd w:id="7"/>` +
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> DATE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run1("1 Oct")}<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
    `<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r>${run1("a")}<w:r><w:br/></w:r>${run1("b")}<w:ins ${REV(20)}>${run1("added")}</w:ins><w:del ${REV(21)}><w:r><w:delText>gone</w:delText></w:r></w:del>`);
  const pasteAt = (s: Session) => endOf(s, "Target");
  for (const how of ["copy", "cut"] as const) {
    for (const track of [false, true]) {
      const s = open(p(run1("Target")) + body, box);
      s.track.on = track;
      // a comment over some of it
      s.editor.commands.setTextSelection({ from: textPos(s, "marked"), to: endOf(s, "marked") });
      s.comments = [...s.comments, { ...startComment(s.editor, s.comments, [])!, text: "Look" }];
      const before = all(s), threads = s.comments.length;
      const from = textPos(s, "Start"), to = endOf(s, "Notes") + 3; // (through the note numbers and the text box's paragraph)
      const clip = how === "copy" ? copy(s, from, to) : cut(s, from, to);
      s.paste(clip, pasteAt(s));
      const after = all(s), what = `${how}, Track changes ${track ? "on" : "off"}`;
      for (const k of Object.keys(before) as (keyof typeof before)[]) assert.ok(after[k] >= before[k], `${what}: ${k} ${before[k]} → ${after[k]}`);
      if (how === "cut" && !track) assert.deepEqual(after, before, `${what}: a move, nothing more, nothing less`);
      if (how === "copy") {
        assert.equal(after.noteRefs, before.noteRefs * 2, `${what}: each note number copied, with a note of its own`);
        assert.equal(s.comments.length, threads + 1, `${what}: the comment copied with its words`);
        assert.equal(placedBookmarks(s.editor, s.islands).filter((b) => b.name === "Mark").length, 1, `${what}: the bookmark stays where it was, the copy has none`);
        assert.equal(after.fields, before.fields * 2, `${what}: the field copied`);
        assert.equal(after.textBoxes, before.textBoxes * 2, `${what}: the text box copied`);
      }
      // the save passes every guard (docx-write.ts), and the package holds together
      const files = save(s);
      assert.deepEqual(modelProblems("word/document.xml", parseXml(docXml(files))), [], what);
      for (const k of ["noteRefs", "bookmarks", "fields", "textBoxes"] as const) assert.ok(fileAtoms(files)[k] >= Math.min(before[k], after[k]), `${what}: saved ${k}`);
      // ids a copy carries are its own: one drawing number and one revision number per element
      const ids = [...docXml(files).matchAll(/<wp:docPr\b[^>]*\bid="(\d+)"/g)].map((m) => m[1]);
      assert.equal(new Set(ids).size, ids.length, `${what}: drawing ids unique`);
      // a tracked change is still one, and Reject all still puts back what was there before Track changes went on
      assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), [], `${what}: Accept all agrees both ways`);
      assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], `${what}: Reject all agrees both ways`);
      s.destroy();
    }
  }
});

test("B: a copied tracked change is a change of its own (its own number), and a copy of a move is a plain insertion", () => {
  const s = open(p(`${run1("Keep ")}<w:ins ${REV(30)}>${run1("added")}</w:ins>`) + p(run1("Target")));
  const was = changes(s.state.doc).map((c) => c.id);
  s.paste(copy(s, textPos(s, "added"), endOf(s, "added")), endOf(s, "Target"));
  const now = changes(s.state.doc).filter((c) => c.kind === "insertion");
  assert.equal(now.length, 2, "two insertions");
  assert.equal(new Set(now.map((c) => c.id)).size, 2, "each with its own number");
  assert.ok(was.every((id) => now.some((c) => c.id === id)), "the first keeps its own");
  // rejecting the copy alone takes only the copy
  s.dispatch(decide(s.state, false, { ids: [now.find((c) => !was.includes(c.id))!.id] }));
  assert.equal(s.state.doc.textContent.match(/added/g)?.length, 1);
  s.destroy();
});

test("B: words copied from inside one paragraph paste as words, never with the list or cell they came from wrapped round them", () => {
  const num = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  for (const words of ["item", "a cell"]) {
    const s = open(p(run1("One item"), num) + p(run1("Two item"), num) + tbl(`<w:tr>${tc(p(run1("In a cell")))}</w:tr>`) + p(run1("Plain")));
    const shape = () => JSON.stringify(s.editor.getJSON(), (k, v) => (k === "attrs" || k === "marks" || k === "text" ? undefined : v));
    const before = shape();
    s.paste(copy(s, textPos(s, words), endOf(s, words)), endOf(s, "Two"));
    assert.equal(shape(), before, `"${words}": the document's shape as it was`);
    assert.match(s.state.doc.textContent, new RegExp(`Two${words} item`), `"${words}": the words went in where the cursor was`);
    s.destroy();
  }
});

test("B: a cut range marker comes back only with its other end (a move's range whose words went is Word's to drop)", () => {
  const s = open(p(`${run1("One ")}<w:moveFromRangeStart w:id="40" ${REV(40).replace(/w:id="\d+" /, "")} w:name="mv"/><w:moveFrom ${REV(41)}>${run1("moved")}</w:moveFrom><w:moveFromRangeEnd w:id="40"/>${run1(" two ")}<w:moveToRangeStart w:id="42" ${REV(42).replace(/w:id="\d+" /, "")} w:name="mv"/><w:moveTo ${REV(43)}>${run1("moved")}</w:moveTo><w:moveToRangeEnd w:id="42"/>${run1(" three")}`) + p(run1("Target")));
  // the cut takes one end of each range (the from-range's end, the to-range's start) and every word of the move
  s.paste(cut(s, textPos(s, "moved"), endOf(s, " two ") + 1 + "moved".length), endOf(s, "Target"));
  const ends = new Map<string, number>();
  s.state.doc.descendants((n) => { const x = String(n.attrs?.xml || s.islands[n.attrs?.id] || ""); const m = /<w:(move(?:From|To)Range)(Start|End)\b[^>]*w:id="(\d+)"/.exec(x); if (n.type.name === "islandMark" && m) ends.set(`${m[1]}${m[3]}`, (ends.get(`${m[1]}${m[3]}`) ?? 0) + 1); return true; });
  for (const [range, n] of ends) assert.notEqual(n, 1, `${range}: never one end alone`);
  assert.deepEqual(modelProblems("word/document.xml", parseXml(docXml(save(s)))), []);
  s.destroy();
});

// ── #3 and class C: a kept piece is edited only through what the editor writes back exactly ──
const BOX_RPR = '<w:rFonts w:ascii="Georgia"/><w:color w:val="1F3864"/>';
const boxWith = (child: string, where: "run" | "para" | "rPr" | "pPr" = "run") => p(
  where === "para" ? `${run1("non", BOX_RPR)}${child}${run1("breaking", BOX_RPR)}`
    : where === "rPr" ? `<w:r><w:rPr>${BOX_RPR}${child}</w:rPr><w:t>nonbreaking</w:t></w:r>`
    : `${run1("non", BOX_RPR)}<w:r><w:rPr>${BOX_RPR}</w:rPr>${child}</w:r>${run1("breaking", BOX_RPR)}`,
  where === "pPr" ? `<w:jc w:val="center"/>${child}` : '<w:jc w:val="center"/>');
const boxXml = (s: Session) => { let x = ""; s.state.doc.descendants((n) => { if (n.type.name === "island" && n.attrs.kind === "textbox") x = String(n.attrs.xml || s.islands[n.attrs.id]); return !x; }); return x; };
const boxAt = (s: Session) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.type.name === "island" && n.attrs.kind === "textbox") at = pos; return at < 0; }); return at; };

test("#3 a text box holding a non-breaking hyphen is left to Word: appending with Track changes on changes nothing, and Reject all keeps the hyphen", () => {
  const s = open(p(run1("Text")), boxWith("<w:noBreakHyphen/>"));
  const xml = boxXml(s);
  assert.equal(boxLines(xml), null, "not editable here");
  s.track.on = true;
  setBoxWords(s.editor, boxAt(s), ["nonbreaking!"], xml);
  assert.equal(boxXml(s), xml, "the box as it was");
  const rejected = decideXml(boxXml(s), false);
  assert.match(rejected, /<w:noBreakHyphen\/>/, "the hyphen stays");
  s.destroy();
});

test("C: every run child, paragraph child and property the box's editor doesn't write back makes the box read-only; what it does write back round-trips through an edit and Reject all", () => {
  const NOT: [string, "run" | "para" | "rPr" | "pPr"][] = [
    ...["<w:noBreakHyphen/>", "<w:softHyphen/>", '<w:sym w:font="Symbol" w:char="F0B7"/>', '<w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/>', "<w:br/>", "<w:cr/>", '<w:br w:type="page"/>', "<w:lastRenderedPageBreak/>",
      '<w:footnoteReference w:id="1"/>', '<w:commentReference w:id="3"/>', "<w:delText>x</w:delText>", "<w:pgNum/>", "<w:dayShort/>", "<w:annotationRef/>", "<w:separator/>", "<w:drawing/>", "<w:object/>", "<w:ruby/>", "<w:contentPart/>"].map((c) => [c, "run"] as [string, "run"]),
    ...['<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>', '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>', '<w:hyperlink r:id="rId9"><w:r><w:t>link</w:t></w:r></w:hyperlink>', `<w:ins ${REV(50)}><w:r><w:t>x</w:t></w:r></w:ins>`, `<w:del ${REV(51)}><w:r><w:delText>x</w:delText></w:r></w:del>`, '<w:commentRangeStart w:id="3"/>', '<w:permStart w:id="1"/>', "<w:smartTag><w:r><w:t>x</w:t></w:r></w:smartTag>", "<w:sdt><w:sdtContent><w:r><w:t>x</w:t></w:r></w:sdtContent></w:sdt>", '<w:bookmarkStart w:id="8" w:name="mid"/>', "<m:oMath/>"].map((c) => [c, "para"] as [string, "para"]),
    [`<w:rPrChange ${REV(52)}><w:rPr/></w:rPrChange>`, "rPr"], [`<w:ins ${REV(53)}/>`, "rPr"],
    [`<w:pPrChange ${REV(54)}><w:pPr/></w:pPrChange>`, "pPr"], [`<w:rPr><w:del ${REV(55)}/></w:rPr>`, "pPr"],
  ];
  for (const [child, where] of NOT) {
    const s = open(p(run1("Text")), boxWith(child, where)), xml = boxXml(s);
    assert.ok(boxAt(s) >= 0, `${child} (${where}): the box opens as a text box`);
    assert.equal(boxLines(xml), null, `${child} (${where}): read-only`);
    s.track.on = true;
    setBoxWords(s.editor, boxAt(s), ["nonbreaking!"], xml);
    assert.equal(boxXml(s), xml, `${child}: nothing changed`);
    s.destroy();
  }
  // and runs with different looks, or paragraphs with different properties: one look is written for all
  assert.equal(boxLines(`<w:txbxContent>${p(run1("a", "<w:b/>") + run1("b"))}</w:txbxContent>`), null, "two looks in a box");
  assert.equal(boxLines(`<w:txbxContent>${p(run1("a"), '<w:jc w:val="center"/>')}${p(run1("b"))}</w:txbxContent>`), null, "two paragraph looks");
  // what the editor does write back: words, tabs, one look, spelling marks, a bookmark round all of it
  const OK = [p(`${run1("non", BOX_RPR)}<w:proofErr w:type="spellStart"/>${run1("breaking", BOX_RPR)}<w:proofErr w:type="spellEnd"/>`, '<w:jc w:val="center"/>'),
    p(`<w:bookmarkStart w:id="8" w:name="all"/>${run1("non", BOX_RPR)}<w:r><w:rPr>${BOX_RPR}</w:rPr><w:tab/></w:r>${run1("breaking", BOX_RPR)}<w:bookmarkEnd w:id="8"/>`, '<w:jc w:val="center"/>')];
  for (const box of OK) {
    const s = open(p(run1("Text")), box), xml = boxXml(s), was = boxLines(xml)!;
    assert.ok(was, "editable");
    s.track.on = true;
    setBoxWords(s.editor, boxAt(s), [`${was[0]}!`], xml);
    const edited = boxXml(s);
    assert.notEqual(edited, xml, "edited");
    const back = decideXml(edited, false);
    assert.deepEqual(boxLines(back), was, "Reject all: the same words");
    for (const pr of [BOX_RPR, '<w:jc w:val="center"/>']) assert.ok(back.includes(pr), `Reject all: the same look (${pr})`);
    if (xml.includes("bookmarkStart")) assert.match(back, /<w:bookmarkStart w:id="8" w:name="all"\/>[\s\S]*nonbreaking|<w:bookmarkStart w:id="8" w:name="all"\/>[\s\S]*<w:bookmarkEnd w:id="8"\/>/, "the bookmark round it all");
    s.destroy();
  }
  // the box's understood set is declared once, and the box's own editing is the only one that rewrites a piece's words
  assert.deepEqual(UNDERSTOOD.run, ["w:rPr", "w:t", "w:tab"]);
  const ops = readFileSync(new URL("../src/office/doc/doc-ops.ts", import.meta.url), "utf8");
  assert.match(ops, /const src = Array\.isArray\(node\.attrs\.edit\) \? setBoxLines\(xml, node\.attrs\.edit\.map\(String\)\) : xml, was = boxLines\(src\);\n  if \(!was/, "setBoxWords edits only what boxLines reads");
});

// ── #4 and class D: normalising never touches what wasn't edited ──
test("#4 a cell ending in a heading gets no extra paragraph: typing elsewhere leaves the cell as the file had it, and Reject all leaves nothing", () => {
  const cell = p(run1("Cell text")) + p(run1("Cell heading"), '<w:pStyle w:val="Heading1"/>');
  const s = open(tbl(`<w:tr>${tc(cell)}</w:tr>`) + p(run1("Typed after")), undefined, STYLES);
  const opened = docXml(save(s)), cellXml = /<w:tc>[\s\S]*?<\/w:tc>/.exec(opened)![0];
  s.track.on = true;
  s.dispatch(s.state.tr.insertText(" more", endOf(s, "Typed after")));
  const files = save(s), xml = docXml(files);
  assert.ok(xml.includes(cellXml), "the cell is written back as the file had it (no empty paragraph after its heading)");
  assert.doesNotMatch(/<w:tc>[\s\S]*?<\/w:tc>/.exec(xml)![0], /<w:p\/>|<w:p><\/w:p>/, "no empty paragraph in it");
  const body = xml.slice(xml.indexOf("<w:body>") + 8, xml.indexOf("</w:body>"));
  assert.ok(decideXml(body, false).includes(cellXml), "Reject all leaves the cell as it was");
  s.destroy();
});

test("#4 the rule each kind of cell end follows: a heading, a list or code end a cell as they are; a table, a table of contents or a kept piece get the paragraph Word needs", () => {
  const ext = readFileSync(new URL("../src/office/doc/extensions.ts", import.meta.url), "utf8");
  assert.match(ext, /const CELL_ENDS_NEED = new Set\(\["table", "islandBlock", "toc"\]\);/);
  // a table put in at a cell's end does get one (a cell must end with a paragraph, §17.4.66)
  const s = open(tbl(`<w:tr>${tc(p(run1("Cell")))}</w:tr>`) + p(run1("After")));
  s.editor.chain().setTextSelection(endOf(s, "Cell")).insertTable({ rows: 1, cols: 1, withHeaderRow: false }).run();
  const cellNode = s.state.doc.child(0).child(0).child(0);
  assert.equal(cellNode.lastChild!.type.name, "paragraph", "a paragraph after the table put in");
  s.destroy();
});

test("D: a block nothing touched is written back byte for byte wherever its copies are: a copy pasted before it, a copy of the table it's in", () => {
  const s = open(p(`<w:bookmarkStart w:id="3" w:name="Keep"/>${run1("Untouched words")}<w:bookmarkEnd w:id="3"/>`) + tbl(`<w:tr>${tc(p(run1("Cell words")))}</w:tr>`) + p(run1("Top")));
  const opened = docXml(save(s));
  const para = /<w:p>(?:(?!<\/w:p>)[\s\S])*Untouched words[\s\S]*?<\/w:p>/.exec(opened)![0], table = /<w:tbl>[\s\S]*?<\/w:tbl>/.exec(opened)![0];
  // a copy of the paragraph and of the table, pasted before them (at the start of the document)
  const { from, to } = paraOf(s, "Untouched words");
  const tFrom = to, tTo = tFrom + s.state.doc.nodeAt(tFrom)!.nodeSize;
  const both = copy(s, from, tTo);
  s.paste(both, 1);
  const xml = docXml(save(s));
  assert.ok(xml.includes(para), "the paragraph, as the file had it (its bookmark with it)");
  assert.ok(xml.includes(table), "the table, as the file had it");
  assert.equal((xml.match(/w:name="Keep"/g) ?? []).length, 1, "the copy has no bookmark of its own");
  assert.deepEqual(modelProblems("word/document.xml", parseXml(xml)), []);
  s.destroy();
});
