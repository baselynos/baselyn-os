// What 16,000 fresh random edit sequences (seeds 5000–20999, office-doc-sequences.ts) found after the tenth review
// round, one test per class, each the smallest case of it. The editor holds what the file opens as, Accept and Reject
// give what Word gives, and a cut and its paste lose nothing: code that takes in words with more than plain text, a
// paste's paragraph marks, tables kept whole, list levels Word skips, page-break pieces, a table of contents' end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decideModel } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { clipOf, pasteOf, KEPT_IN_CELL } from "../src/office/doc/clipboard.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string, rPr = "") => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
const tbl = (rows: string, cols = 1) => `<w:tbl><w:tblPr><w:tblW w:w="${2000 * cols}" w:type="dxa"/></w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(cols)}</w:tblGrid>${rows}</w:tbl>`;
const STYLE = (id: string, name: string, more = "") => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/>${more}</w:style>`;
const STYLES = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${STYLE("Code", "Code")}${STYLE("Heading1", "heading 1", '<w:pPr><w:outlineLvl w:val="0"/></w:pPr>')}`;
const CODE = '<w:pStyle w:val="Code"/>';
const NUM = (ilvl = 0, id = 1) => `<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${id}"/></w:numPr>`;
const open = (body: string, box = p(run1("Box words"))) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : k.story === "textbox" ? box : p(run1(`In ${k.story}`))), STYLES)));
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const endOf = (s: Session, words: string) => textPos(s, words) + words.length;
const save = (s: Session) => writeDocx(s.model(), s.r.model.source!);
/** Saved and opened again, the editor's document as it was (the sequence test's own comparison). */
const reopensSame = (s: Session) => {
  const back = importDocx(save(s)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const types = (s: Session) => s.state.doc.content.content.map((n) => n.type.name);

// ── code ──
test("Backspace into code from a paragraph holding a note's number keeps the number: one paragraph in the code style's look, as Word joins them", () => {
  const s = open(p(run1("Code"), CODE) + p(run1("After")));
  s.editor.commands.setTextSelection(endOf(s, "After"));
  const nid = Object.keys(s.notes)[0];
  s.dispatch(s.state.tr.insert(endOf(s, "After"), s.editor.schema.nodes.noteRef.create({ nid, kind: "footnote", id: s.notes[nid].id }, null, [s.editor.schema.marks.superscript.create()])));
  s.editor.chain().setTextSelection(textPos(s, "After")).joinBackward().run();
  const first = s.state.doc.child(0);
  assert.equal(first.type.name, "paragraph", "the code line became a paragraph in the code style's look");
  assert.equal(first.attrs.codeStyle, true);
  assert.match(first.textContent, /^CodeAfter/);
  let refs = 0; s.state.doc.descendants((n) => { if (n.type.name === "noteRef" && n.attrs.nid === nid) refs++; return true; });
  assert.equal(refs, 2, "the note's number joined with the words (the file's own one still in the Notes paragraph)");
  reopensSame(s);
  s.destroy();
});

test("code paragraphs side by side are paragraphs side by side, each in its code style, as the file has them; one with formatting, a comment or a change of its own too", () => {
  const s = open(p(run1("one"), CODE) + p(run1("Between")) + p(run1("two"), CODE) + p(run1("End")));
  // deleting the paragraph between them leaves two code paragraphs side by side, each its own (review round 15: Word
  // has no code blocks, only paragraphs with a style)
  const $b = s.state.doc.resolve(textPos(s, "Between"));
  s.dispatch(s.state.tr.delete($b.before(), $b.after()));
  assert.deepEqual(types(s).slice(0, 3), ["paragraph", "paragraph", "paragraph"]);
  assert.deepEqual([s.state.doc.child(0).textContent, s.state.doc.child(1).textContent], ["one", "two"]);
  assert.deepEqual([s.state.doc.child(0).attrs.codeStyle, s.state.doc.child(1).attrs.codeStyle], [true, true]);
  reopensSame(s);
  // a Code paragraph whose words are bold opens as a paragraph in the code style's look, the bold kept
  const b = open(p(run1("bold code", "<w:b/>"), CODE) + p(run1("End")));
  assert.equal(b.state.doc.child(0).type.name, "paragraph");
  assert.equal(b.state.doc.child(0).attrs.codeStyle, true);
  assert.ok(b.state.doc.child(0).firstChild!.marks.some((m) => m.type.name === "bold"));
  s.destroy(); b.destroy();
});

test("Accept of a deleted mark joining bold words into code: what Word makes (the bold kept, in a code-style paragraph), the same in the editor and the file", () => {
  const s = open(p(run1("lta", "<w:b/>"), `<w:rPr><w:del ${REV(1)}/></w:rPr>`) + p(run1("Code"), CODE) + p(run1("End")));
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), []);
  const accepted = decideModel(s.model(), s.editor.schema, true);
  const first = accepted.doc.content![0];
  assert.equal(first.type, "paragraph");
  assert.ok(JSON.stringify(first).includes('"bold"'), "the bold kept");
  s.destroy();
});

test("Accept of a deleted mark joining a list item's only paragraph into code takes the emptied list item and list with it", () => {
  const s = open(p(run1("AA") + "<w:r><w:br/></w:r>" + run1("B"), `${NUM()}<w:rPr><w:del ${REV(1)}/></w:rPr>`) + p(run1("Code"), CODE) + p(run1("End")));
  assert.equal(s.state.doc.child(0).type.name, "orderedList");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), []);
  const accepted = decideModel(s.model(), s.editor.schema, true);
  assert.notEqual(accepted.doc.content![0].type, "orderedList", "no empty list item left behind");
  s.destroy();
});

// ── paragraph marks in a paste ──
test("a paste's paragraph mark carries its own formatting change: the first part ends in the pasted mark, the last in the mark the paragraph had", () => {
  const mark = (now: string, was: string, id: number) => `<w:rPr>${now}<w:rPrChange ${REV(id)}><w:rPr>${was}</w:rPr></w:rPrChange></w:rPr>`;
  const s = open(p(run1("Both"), mark("<w:b/>", "<w:i/>", 10)) + p(run1("Mark only"), mark('<w:u w:val="single"/>', "<w:b/>", 11)) + p(run1("Target words")));
  // copy from the end of "Both" over its mark to the start of "Mark", and paste it into "Target words"
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, endOf(s, "Both"), textPos(s, "Mark only") + 1)));
  s.paste(clipOf(s.state.selection.content(), s.where()), textPos(s, "Target words") + 3);
  const target = s.state.doc.child(2), rest = s.state.doc.child(3);
  assert.equal(target.attrs.pMark?.now, "<w:b/>", "the first part ends in the pasted mark (Both's: bold, was italic)");
  assert.equal(rest.attrs.pMark, null, "the last part ends in the mark the paragraph had (none changed)");
  for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], accept ? "accept" : "reject");
  reopensSame(s);
  s.destroy();
});

// ── tables kept whole ──
test("a paragraph mark deleted right before a table kept whole is stopped: Accept would join its words into the table's first cell, which the editor can't", () => {
  const kept = tbl(`<w:tr>${tc(p(run1("Keep")))}${tc(p(run1("y")), `<w:cellIns ${REV(5)}/>`)}</w:tr>`, 2);
  const s = open(p(run1("Before")) + p(run1("Note")) + kept + p(run1("End")));
  assert.equal(s.state.doc.child(2).type.name, "islandBlock");
  s.track.on = true;
  const before = s.state.doc;
  s.dispatch(s.state.tr.delete(endOf(s, "Before"), textPos(s, "Note") + 1));
  assert.ok(s.state.doc.eq(before) || s.refusals > 0 || !JSON.stringify(s.state.doc.toJSON()).includes('"pDel"') || crossCheck(s.model(), s.editor.schema, true).length === 0, "never a deleted mark the two ways would decide differently");
  // the one right before the kept table, deleted: stopped
  const was = s.state.doc;
  s.dispatch(s.state.tr.delete(endOf(s, "Note") - 1, endOf(s, "Note") + 1));
  if (!s.state.doc.eq(was)) assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), [], "made: decided alike");
  else assert.ok(s.refusals > 0, "stopped, and the owner told why");
  s.destroy();
});

test("a table kept whole for a text box's table's changes is no table kept whole: only a change in its own cells, or a table inside one, keeps it whole", () => {
  const boxTable = tbl(`<w:tr>${tc(p(run1("Top")), `<w:cellIns ${REV(6)}/>`)}</w:tr>`);
  const box = `<w:r><w:pict><v:shape id="B" style="width:100pt;height:50pt"><v:textbox><w:txbxContent>${boxTable}${p(run1("x"))}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
  const s = open(tbl(`<w:tr>${tc(p(run1("In a cell ") + box))}</w:tr>`) + p(run1("End")));
  assert.equal(s.state.doc.child(0).type.name, "table", "an ordinary table, the text box in its cell kept whole");
  const nested = open(tbl(`<w:tr>${tc(p(run1("Outer")) + boxTable + p(""))}</w:tr>`) + p(run1("End")));
  assert.equal(nested.state.doc.child(0).type.name, "islandBlock", "a table holding a table whose cells changed is kept whole, as before");
  s.destroy(); nested.destroy();
});

test("a table kept whole pasted into a table's cell is refused, plainly: the file would keep the whole table round it", () => {
  const kept = tbl(`<w:tr>${tc(p(run1("K1")))}${tc(p(run1("K2")), `<w:cellIns ${REV(7)}/>`)}</w:tr>`, 2);
  const s = open(kept + p(run1("Between")) + tbl(`<w:tr>${tc(p(run1("Cell")))}</w:tr>`) + p(run1("End")));
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, 0, s.state.doc.child(0).nodeSize + 1)));
  const clip = clipOf(s.state.doc.slice(0, s.state.doc.child(0).nodeSize), s.where());
  const out = pasteOf(clip, s.editor.schema, { ...s.where(), doc: s.state.doc, into: endOf(s, "Cell") });
  assert.equal(out?.refused, KEPT_IN_CELL);
  assert.equal(pasteOf(clip, s.editor.schema, { ...s.where(), doc: s.state.doc, into: endOf(s, "Between") })?.refused, undefined, "outside a table it goes in");
  s.destroy();
});

test("a cell left ending in a table inside cells inside it gets its paragraph where it ends: the cells inside first, each in its place", () => {
  const s = open(tbl(`<w:tr>${tc(p(run1("Outer")) + tbl(`<w:tr>${tc(p(run1("Inner")) + tbl(`<w:tr>${tc(p(run1("Deep")))}</w:tr>`) + p(""))}</w:tr>`) + p(""))}</w:tr>`) + p(run1("End")));
  // take out the paragraphs that end both cells: the rule puts each back at the end of its own cell
  const ends: number[] = [];
  s.state.doc.descendants((n, pos) => { if (n.type.name === "tableCell" && n.lastChild?.type.name === "paragraph" && !n.lastChild.content.size && n.childCount > 1) ends.push(pos + n.nodeSize - 1 - n.lastChild.nodeSize); return true; });
  let tr = s.state.tr;
  for (const at of ends.sort((a, b) => b - a)) tr = tr.delete(at, at + 2);
  s.dispatch(tr);
  s.state.doc.descendants((n) => { if (n.type.name === "tableCell") assert.notEqual(n.lastChild?.type.name, "table", "every cell ends with a paragraph"); return true; });
  reopensSame(s);
  s.destroy();
});

// ── lists ──
test("a list paragraph's page break stays in it, on opening as in the editor: one numbered paragraph, as Word numbers it", () => {
  const s = open(p(run1("A") + '<w:r><w:br w:type="page"/></w:r>' + run1("B"), NUM()) + p(run1("End")));
  assert.equal(s.state.doc.child(0).type.name, "orderedList");
  assert.equal(s.state.doc.child(0).childCount, 1, "one item");
  assert.match(JSON.stringify(s.state.doc.child(0).toJSON()), /"label":"Page break"/, "its break inside it");
  reopensSame(s);
  s.destroy();
});

test("a level Word skips after another item, or after another list, is that item's: the deeper paragraphs go in it, as the file opens them", () => {
  const s = open(p(run1("First"), NUM()) + p(run1("Deeper"), NUM(1)) + p(run1("End")));
  reopensSame(s);
  // a skipped level made in the editor (an item holding only a list, after another list): folded into that list
  const ed = open(p(run1("One"), NUM()) + p(run1("End")));
  const sch = ed.editor.schema, nested = sch.nodes.orderedList.create(null, sch.nodes.listItem.create(null, sch.nodes.paragraph.create(null, sch.text("Two"))));
  ed.dispatch(ed.state.tr.insert(ed.state.doc.child(0).nodeSize, sch.nodes.orderedList.create(null, sch.nodes.listItem.create(null, nested))));
  assert.equal(ed.state.doc.child(1).type.name, "paragraph", "no list of its own left");
  assert.match(JSON.stringify(ed.state.doc.child(0).toJSON()), /"One"[\s\S]*"orderedList"[\s\S]*"Two"/, "inside the item before");
  reopensSame(ed);
  s.destroy(); ed.destroy();
});

// ── page breaks ──
test("Accept of a deleted mark before a paragraph that starts with a page break: the words become its first piece, before the break, as Word joins them", () => {
  const s = open(p(run1("AC"), `<w:rPr><w:del ${REV(1)}/></w:rPr>`) + p('<w:r><w:br w:type="page"/></w:r>' + run1("D")) + p(run1("End")));
  for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], accept ? "accept" : "reject");
  s.destroy();
});

// ── a table of contents ──
// Word's old-style table of contents: its field's paragraphs, the field ending in the heading after it
const TOC = p(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run1("Intro")}`) +
  p('<w:r><w:fldChar w:fldCharType="end"/></w:r>' + run1("Intro"), '<w:pStyle w:val="Heading1"/>');
test("words typed before a table of contents' end, in the heading it ends in, go after it: the table stays as the file had it, and Reject all gives back what was there", () => {
  const s = open(p(run1("Report")) + TOC + p(run1("Body")));
  const toc = s.state.doc.child(1);
  assert.equal(toc.type.name, "toc");
  assert.ok(toc.attrs.tail, "its end is in the heading after it");
  s.track.on = true;
  const heading = s.state.doc.child(2), at = s.state.doc.child(0).nodeSize + toc.nodeSize + 1;
  assert.equal(heading.firstChild!.type.name, "islandMark");
  s.dispatch(s.state.tr.insertText("typed ", at));
  const after = s.state.doc.child(1);
  assert.equal(after.attrs.changed, null, "the table isn't rebuilt");
  assert.equal(s.state.doc.child(2).firstChild!.type.name, "islandMark", "its end first in the heading still");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), []);
  s.destroy();
});

test("a table of contents whose end is followed by a cross-reference in the same heading still ends there: the heading stays the heading", () => {
  const ref = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> REF Intro \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run1("x")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const s = open(p(run1("Report")) + TOC.replace(`${run1("Intro")}</w:p>`, `${run1("Intro")}${ref}</w:p>`) + p(run1("Body")));
  assert.deepEqual(types(s).slice(0, 3), ["paragraph", "toc", "heading"]);
  assert.match(s.state.doc.child(2).textContent, /Intro/);
  s.destroy();
});

test("a table of contents cut with part of its heading and pasted back comes back as a copy when a range it starts would be left without its end", () => {
  const s = open(p(run1("Report")) + '<w:bookmarkStart w:id="40" w:name="_Toc1"/>' + TOC.replace(/(Intro<\/w:t><\/w:r>)(<\/w:p>)$/, '$1<w:bookmarkEnd w:id="40"/>$2') + p(run1("Body")));
  const tocEnd = s.state.doc.child(0).nodeSize + s.state.doc.child(1).nodeSize;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, 3, tocEnd + 3)));
  const clip = clipOf(s.state.selection.content(), s.where());
  s.dispatch(s.state.tr.deleteSelection());
  s.paste(clip, endOf(s, "Body"));
  const xml = strFromU8(unzipSync(save(s))["word/document.xml"]);
  const starts = (xml.match(/<w:bookmarkStart\b/g) ?? []).length, ends = (xml.match(/<w:bookmarkEnd\b/g) ?? []).length;
  assert.equal(starts, ends, "every bookmark started is ended (the save's own guard passed too)");
  s.destroy();
});

// ── what seeds 5000–36999 found after the eleventh round, one class each ──
import { decideXml, decision } from "../src/office/doc/stories.ts";
import { changes, listAt, ACROSS_TABLE, BEFORE_KEPT } from "../src/office/doc/track.ts";
import { buildToc } from "../src/office/doc/doc-ops.ts";

test("two vertical merges in a column, each starting in a row that goes: each is its own after Accept, never one merge", () => {
  const vm = (start: boolean) => (start ? '<w:vMerge w:val="restart"/>' : "<w:vMerge/>");
  const row = (cells: string, del?: number) => `<w:tr>${del ? `<w:trPr><w:del ${REV(del)}/></w:trPr>` : ""}${cells}</w:tr>`;
  const xml = tbl(row(tc(p(run1("R1"))) + tc(p(run1("S1")))) + row(tc(p(run1("M1")), vm(true)) + tc(p(run1("T1"))), 101) + row(tc("<w:p/>", vm(false)) + tc(p(run1("U1")))) +
    row(tc(p(run1("M2")), vm(true)) + tc(p(run1("T2"))), 102) + row(tc("<w:p/>", vm(false)) + tc(p(run1("U2")))), 2);
  assert.doesNotMatch(decideXml(xml, true), /vMerge/, "each merge lost its start with its row: what's left of each stands alone");
  const s = open(xml + p(run1("After")));
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), [], "the editor agrees");
});

test("a numbered paragraph's mark going before one with no number, at a level Word skips: the joined paragraph has no number, out past the skipped level", () => {
  // (the file: level 2 numbered, its mark deleted, then a paragraph lined up under level 1 with no number)
  const s = open(p(run1("Deep"), NUM(1) + `<w:rPr><w:del ${REV(201)}/></w:rPr>`) + p(run1("Under"), '<w:ind w:left="720" w:firstLine="0"/>') + p(run1("After")));
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), [], "Accept all agrees both ways");
  s.dispatch(decision(s.state, true, {}, s.islands));
  assert.equal(listAt(s.state.doc.resolve(textPos(s, "DeepUnder"))), null, "no number: out of the lists, as the file reads it");
  reopensSame(s);
});

test("a paragraph's first or last piece a decision leaves with no words goes: the paragraph starts or ends with its break, as the file reads it", () => {
  for (const [what, body] of [["first", p(`<w:ins ${REV(211)}>${run1("Gone")}</w:ins><w:r><w:br w:type="page"/></w:r>${run1("Kept")}`)], ["last", p(`${run1("Kept")}<w:r><w:br w:type="page"/></w:r><w:del ${REV(212)}>${run1("Gone")}</w:del>`)]] as const) {
    const s = open(body + p(run1("After")));
    assert.deepEqual(crossCheck(s.model(), s.editor.schema, what === "first" ? false : true), [], `${what}: the same both ways`);
    s.dispatch(decision(s.state, what !== "first", {}, s.islands));
    assert.ok(!s.state.doc.content.content.some((n) => n.isTextblock && !n.content.size && n.attrs.wid), `${what}: no empty piece left`);
    reopensSame(s);
  }
});

test("an edit from outside a table into its cells takes the rows it reaches whole, never rows nobody selected: a merge reaching past them goes on; a cut across the edge pastes them back", () => {
  // (Word's selection across a table's edge is whole rows: rows.ts; before, ProseMirror's fitting took the merge's
  // other rows too, and the edit was stopped, ACROSS_TABLE)
  const vm = (start: boolean) => (start ? '<w:vMerge w:val="restart"/>' : "<w:vMerge/>");
  const body = p(run1("Before words")) + tbl(`<w:tr>${tc(p(run1("Merged")), vm(true))}</w:tr><w:tr>${tc("<w:p/>", vm(false))}</w:tr>`) + p(run1("After"));
  const rowsOf = (s: Session) => { let n = 0; s.state.doc.descendants((x) => { if (x.type.name === "tableRow") n++; return true; }); return n; };
  const s = open(body);
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "words"), textPos(s, "Merged") + 2)));
  s.dispatch(s.state.tr.insertText("x"));
  assert.equal(s.refusals, 0, "not stopped");
  assert.equal(rowsOf(s), 1, "the row it reached gone, the merge's other row left");
  assert.equal(s.state.doc.firstChild!.textContent, "Before x");
  assert.doesNotMatch(s.state.doc.textContent, /Merged/, "the merge's words go with the row that started it");
  assert.match(ACROSS_TABLE, /^Select the words outside the table, or the cells inside it/);
  const t = open(body);
  t.dispatch(t.state.tr.setSelection(TextSelection.create(t.state.doc, textPos(t, "words"), textPos(t, "Merged") + 2)));
  const clip = clipOf(t.state.selection.content(), t.where());
  t.dispatch(t.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
  assert.equal(rowsOf(t), 1, "a cut across the edge: the row goes");
  t.paste(clip, textPos(t, "After"));
  assert.equal(rowsOf(t), 2, "and its paste brings it back as a table");
  assert.match(t.state.doc.textContent, /Merged/);
});

test("a paragraph mark with a pending change never comes to sit right before a table of contents: the edit is stopped, plainly", () => {
  const s = open(p(run1("Heading one"), '<w:pStyle w:val="Heading1"/>') + p(run1("Words"), `<w:rPr><w:del ${REV(221)}/></w:rPr>`) + p(run1("Next")));
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Next"))));
  buildToc(s.editor, null, s.islands, [], s.tag);
  let tocs = 0; s.state.doc.descendants((n) => { if (n.type.name === "toc") tocs++; return true; });
  assert.equal(tocs, 0, "not put in right after a deleted mark");
  assert.equal(s.refusals, 1, "and the owner is told why");
  assert.match(BEFORE_KEPT, /right before a table of contents, a table kept whole or a rule/);
});

test("a paragraph with a page break in it is one paragraph: centring it centres all of it; a paragraph change is one change of it", () => {
  const s = open(p(run1("Top") + '<w:r><w:br w:type="page"/></w:r>' + run1("Bottom")) + p(run1("After")));
  s.editor.chain().setTextSelection(textPos(s, "Top") + 1).setPara({ textAlign: "center" }).run();
  const aligns = s.state.doc.content.content.filter((n) => n.isTextblock && /Top|Bottom/.test(n.textContent)).map((n) => n.attrs.textAlign);
  assert.deepEqual(aligns, ["center"], "one Word paragraph, the break in it");
  assert.equal((strFromU8(unzipSync(save(s))["word/document.xml"]).match(/<w:jc w:val="center"\/>/g) ?? []).length, 1, "written as one paragraph");
  const t = open(p(run1("Top") + '<w:r><w:br w:type="page"/></w:r>' + run1("Bottom")) + p(run1("After")));
  t.track.on = true;
  t.editor.chain().setTextSelection(textPos(t, "Top") + 1).setPara({ textAlign: "right" }).run();
  assert.equal(t.refusals, 0);
  assert.equal(changes(t.state.doc).filter((c) => c.kind === "pChange").length, 1, "one paragraph change, of the one paragraph");
  assert.deepEqual(crossCheck(t.model(), t.editor.schema, false), [], "Reject all agrees both ways");
});

test("lists side by side are held as the file reads them: a level Word skips, after another list, goes on in it", () => {
  // (two lists each starting a level down: the file numbers them as one list's second level)
  const s = open(p(run1("One"), NUM(1)) + p(run1("Two"), NUM(1)));
  for (const w of ["One", "Two"]) s.editor.chain().setTextSelection(textPos(s, w) + 1).sinkListItem("listItem").run();
  reopensSame(s);
  const back = new Session(save(s));
  assert.deepEqual([listAt(back.state.doc.resolve(textPos(back, "One")))?.level, listAt(back.state.doc.resolve(textPos(back, "Two")))?.level], [listAt(s.state.doc.resolve(textPos(s, "One")))?.level, listAt(s.state.doc.resolve(textPos(s, "Two")))?.level]);
});

test("a paragraph lined up under a list right after it is that list's item's next paragraph, as the file reads it", () => {
  const s = open(p(run1("Item"), NUM(1)) + p(run1("After")));
  s.editor.chain().setTextSelection(textPos(s, "After") + 1).setPara({ indentLeft: 36 }).run();
  const l = listAt(s.state.doc.resolve(textPos(s, "After")));
  assert.deepEqual(l && [l.level, l.first], [0, false], "under the number, in the item");
  reopensSame(s);
});

test("a page break pasted while Track changes is on stays an insertion (never a split): Accept and Reject agree, and a paragraph the paste reached is written anew", () => {
  const s = open(p(run1("A") + `<w:del ${REV(231)}><w:r><w:br w:type="page"/></w:r></w:del>` + run1("B")) + p(run1("Here")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "A"), textPos(s, "B") + 1)));
  const clip = clipOf(s.state.selection.content(), s.where());
  s.paste(clip, textPos(s, "Here") + 2);
  let breaks = 0; s.state.doc.descendants((n) => { if (n.type.name === "pageBreak") breaks++; return true; });
  assert.equal(breaks, 0, "no break split off untracked");
  for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${accept ? "Accept" : "Reject"} all agrees both ways`);
  reopensSame(s);
});

// ── what seeds 21000–36999 found after the twenty-first round ──
test("a list made here inside an item of a list of the other kind is a numbering of its own: Accept all joining into it keeps it apart from a list made here after it, as the file reads the two", () => {
  const s = open(p(run1("Lead words"), NUM(0, 1)) + p(run1("After")));
  s.track.on = false;
  const sc = s.state.schema, para = (t: string) => sc.nodes.paragraph.create(null, sc.text(t));
  const $lead = s.state.doc.resolve(textPos(s, "Lead words")), lead = $lead.parent, ordered = $lead.node(1);
  assert.equal(ordered.type.name, "orderedList");
  // (the item's numbered paragraph's mark deleted, a bulleted list made here inside the item, another made here after the list)
  const item = sc.nodes.listItem.create(null, [lead.type.create({ ...lead.attrs, pDel: { id: "9101", author: "Lee Park", date: "2026-10-01T09:00:00Z" } }, lead.content), sc.nodes.bulletList.create(null, sc.nodes.listItem.create(null, para("Inner words")))]);
  const at = $lead.before(1);
  s.dispatch(s.state.tr.replaceWith(at, at + ordered.nodeSize, [ordered.type.create(ordered.attrs, item), sc.nodes.bulletList.create(null, sc.nodes.listItem.create(null, para("Top words")))]));
  assert.deepEqual(types(s).slice(0, 2), ["orderedList", "bulletList"]);
  for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${accept ? "Accept" : "Reject"} all agrees both ways`);
  reopensSame(s);
});

// ── what seeds 5000–20999 found after the twenty-second round ──
test("a list standing for a level Word skips inside an item is numbered on from the list round it, as the file numbers it", () => {
  const s = open(p(run1("Lead words"), NUM(0, 1)) + p(run1("After")));
  s.track.on = false;
  const sc = s.state.schema, para = (t: string) => sc.nodes.paragraph.create(null, sc.text(t)), item = (...c: import("@tiptap/pm/model").Node[]) => sc.nodes.listItem.create(null, c);
  const bullets = (...items: import("@tiptap/pm/model").Node[]) => sc.nodes.bulletList.create({ numId: "1" }, items);
  // (bullets over a numbering of numbers: each list written with a bullet numbering of its own making, a second-level
  // one that starts with a third-level item, then a second-level item of its own)
  const $lead = s.state.doc.resolve(textPos(s, "Lead words")), at = $lead.before(1);
  s.dispatch(s.state.tr.replaceWith(at, at + $lead.node(1).nodeSize, bullets(item(para("Outer words"), bullets(item(bullets(item(para("Deep words")))), item(para("Middle words")))))));
  const xml = strFromU8(unzipSync(save(s))["word/document.xml"]);
  const numOf = (w: string) => /<w:numId w:val="(\d+)"\/>/.exec((xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(w)) ?? "")?.[1];
  assert.ok(numOf("Outer words"));
  assert.deepEqual(["Deep words", "Middle words"].map(numOf), [numOf("Outer words"), numOf("Outer words")], "one numbering, as the file reads one list");
  reopensSame(s);
});

// ── what seeds 21000–36999 found after the twenty-second round ──
import { CellSelection } from "@tiptap/pm/tables";
import { addBookmark } from "../src/office/doc/doc-ops.ts";
test("cells of a table put in with Track changes on, merged, carry a bookmark's marker along once: one bookmark, as the file reads it", () => {
  const s = open(p(run1("Before")) + p(run1("After")));
  s.track.on = true;
  s.editor.chain().setTextSelection(textPos(s, "After")).insertTable({ rows: 1, cols: 2, withHeaderRow: false }).run();
  const cells: number[] = []; s.state.doc.descendants((n, pos) => { if (n.type.name === "tableCell") cells.push(pos); return true; });
  s.dispatch(s.state.tr.insertText("Two", cells[1] + 2));
  s.editor.commands.setTextSelection({ from: cells[1] + 2, to: cells[1] + 5 });
  assert.equal(addBookmark(s.editor, s.islands, s.tag, "Mark"), null);
  const at: number[] = []; s.state.doc.descendants((n, pos) => { if (n.type.name === "tableCell") at.push(pos); return true; });
  s.dispatch(s.state.tr.setSelection(CellSelection.create(s.state.doc, at[0], at[1])));
  const stopped = s.refusals;
  s.editor.commands.mergeCells();
  assert.equal(s.refusals, stopped, "merged");
  const marks = () => { const out: string[] = []; s.state.doc.descendants((n) => { if (n.type.name === "islandMark" && /^bookmark/.test(String(n.attrs.label))) out.push(String(n.attrs.label)); return true; }); return out; };
  assert.deepEqual(marks().sort(), ["bookmarkEnd", "bookmarkStart"], "each marker once");
  for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${accept ? "Accept" : "Reject"} all agrees both ways`);
  reopensSame(s);
});
