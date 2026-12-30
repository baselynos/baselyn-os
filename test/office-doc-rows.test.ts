// Whole rows across a table's edge, as Word's selection takes them (rows.ts): a selection from words outside a table
// into its cells, or out of them, takes every row from that end's to the table's edge. Deleting, cutting, typing over
// or dictating over it takes those rows and the words outside (never the paragraph mark right before a table); with
// Track changes on, the words and rows are marked deleted and Reject all gives it all back; a cut's paste brings the
// rows back as a table. And what came up on the way: a merge from a row above reaching into the rows goes on; a table
// pasted at the start of the owner's own new paragraph keeps every row; a row deleted round a table whose first row a
// joining mark goes into is decided as Word decides it, however the file numbers the change; a paragraph mark inserted
// and deleted joins nothing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decision, decideXml } from "../src/office/doc/stories.ts";
import { crossCheck, decidedInXml } from "../src/office/doc/crosscheck.ts";
import { digest } from "../src/office/doc/digest.ts";
import { clipOf } from "../src/office/doc/clipboard.ts";
import { dictate, TakePoint } from "../src/office/doc/dictation.ts";
import { RowsSelection } from "../src/office/doc/rows.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
const tbl = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
const row = (a: string, b: string) => `<w:tr>${tc(p(run1(a)))}${tc(p(run1(b)))}</w:tr>`;
const THREE = tbl(row("R1a", "R1b") + row("R2a", "R2b") + row("R3a", "R3b"));
const BODY = p(run1("Before words")) + p(run1("Right before")) + THREE + p(run1("After words")) + p(run1("End"));
const file = (body: string) => zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), undefined, true));
const open = (body = BODY) => new Session(file(body));
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const select = (s: Session, a: number, b: number) => s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, a, b)));
/** The body as words and rows: each paragraph's words, "|" between a row's cells, a row's change after it. */
const shown = (s: Session) => {
  const out: string[] = [];
  s.state.doc.forEach((n) => {
    if (n.type.name !== "table") { out.push(n.textContent); return; }
    n.forEach((r) => { const cells: string[] = []; r.forEach((c) => cells.push(c.textContent)); out.push(`[${cells.join("|")}]${r.attrs.rRev ? ` (${r.attrs.rRev.kind})` : ""}`); });
  });
  return out.slice(0, out.indexOf("Box: ") < 0 ? undefined : out.indexOf("Box: "));
};
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
/** Reject all in the saved file's XML gives back the body as it was. */
const rejectsBack = (s: Session, was: Record<string, Uint8Array>, what: string) => {
  const main = s.r.model.source!.main, back = digest(decidedInXml(save(s), main, false)), before = digest(was);
  assert.deepEqual(back.body, before.body, `${what}: Reject all gives the text back as it was`);
};
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};

test("a selection from words outside a table into its second row takes rows one and two whole, never part of a row", () => {
  const s = open();
  select(s, textPos(s, "words") , textPos(s, "R2a") + 1);
  const sel = s.state.selection;
  assert.ok(sel instanceof RowsSelection, "a rows selection");
  assert.equal(sel.from, textPos(s, "words"), "its ends are where the owner put them");
  s.dispatch(s.state.tr.deleteSelection());
  assert.equal(s.refusals, 0);
  assert.deepEqual(shown(s), ["Before ", "[R3a|R3b]", "After words", "End"], "the words to the table and rows one and two gone; what's left of the first paragraph ends in the mark that was right before the table");
  reopensSame(s);
  // and out of the table: row two to its last row, and the words up to the end
  const t = open();
  select(t, textPos(t, "R2b") + 1, textPos(t, "After") + 2);
  t.dispatch(t.state.tr.deleteSelection());
  assert.deepEqual(shown(t), ["Before words", "Right before", "[R1a|R1b]", "ter words", "End"]);
  reopensSame(t);
});

test("with Track changes on the same delete marks it all: the words, each paragraph mark but the one before the table, and the rows; Reject all gives it back", () => {
  for (const [what, a, b] of [["into", "words", "R2a"], ["out of", "R2b", "After"]] as const) {
    const s = open(), was = save(s);
    s.track.on = true;
    select(s, textPos(s, a) + (what === "into" ? 0 : 1), textPos(s, b) + 1);
    s.dispatch(s.state.tr.deleteSelection());
    assert.equal(s.refusals, 0, `${what}: not stopped`);
    const rows = shown(s).filter((x) => x.startsWith("["));
    assert.deepEqual(rows, what === "into" ? ["[R1a|R1b] (del)", "[R2a|R2b] (del)", "[R3a|R3b]"] : ["[R1a|R1b]", "[R2a|R2b] (del)", "[R3a|R3b] (del)"], `${what}: the rows deleted rows`);
    const marks: string[] = [];
    s.state.doc.forEach((n) => { if (n.isTextblock && n.attrs.pDel) marks.push(n.textContent); });
    assert.deepEqual(marks, what === "into" ? ["Before words"] : [], `${what}: the marks deleted (never the one right before the table, nor one the selection ends in)`);
    bothWays(s, what);
    rejectsBack(s, was, what);
    reopensSame(s);
  }
});

test("typed over, the words go in where the selection began (Track changes off) or after the deleted words (on)", () => {
  const s = open();
  select(s, textPos(s, "words"), textPos(s, "R1b") + 1);
  s.dispatch(s.state.tr.insertText("NEW"));
  assert.deepEqual(shown(s), ["Before NEW", "[R2a|R2b]", "[R3a|R3b]", "After words", "End"]);
  const t = open(), was = save(t);
  t.track.on = true;
  select(t, textPos(t, "words"), textPos(t, "R1b") + 1);
  t.dispatch(t.state.tr.insertText("NEW"));
  assert.equal(t.refusals, 0);
  assert.deepEqual(shown(t), ["Before words", "Right beforeNEW", "[R1a|R1b] (del)", "[R2a|R2b]", "[R3a|R3b]", "After words", "End"]);
  bothWays(t, "typed over");
  rejectsBack(t, was, "typed over");
});

test("a cut across a table's edge pastes back as a table: the rows, the words, nothing lost; with Track changes on, Reject all gives back the document", () => {
  const s = open();
  select(s, textPos(s, "Right"), textPos(s, "R2a") + 1);
  const clip = clipOf(s.state.selection.content(), s.where());
  s.dispatch(s.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
  assert.deepEqual(shown(s), ["Before words", "", "[R3a|R3b]", "After words", "End"], "the mark right before the table stays, its words gone");
  s.paste(clip, textPos(s, "End"));
  assert.deepEqual(shown(s), ["Before words", "", "[R3a|R3b]", "After words", "Right before", "[R1a|R1b]", "[R2a|R2b]", "End"], "the rows a table again, before the paragraph it was pasted at the start of");
  reopensSame(s);
  // with Track changes on: rows then words, pasted at a paragraph's start, go in as inserted rows and words, and
  // Reject all gives back the document
  const t = open(), was = save(t);
  t.track.on = true;
  select(t, textPos(t, "R2b") + 1, textPos(t, "After") + 2);
  const tclip = clipOf(t.state.selection.content(), t.where());
  t.dispatch(t.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
  t.paste(tclip, textPos(t, "End"));
  assert.equal(t.refusals, 0);
  assert.deepEqual(shown(t), ["Before words", "Right before", "[R1a|R1b]", "[R2a|R2b] (del)", "[R3a|R3b] (del)", "After words", "[R2a|R2b] (ins)", "[R3a|R3b] (ins)", "AfEnd"], "deleted where they were, inserted where they went");
  bothWays(t, "a tracked cut and paste");
  rejectsBack(t, was, "a tracked cut and paste");
  reopensSame(t);
  // (words then rows, pasted at a paragraph's start: the paragraph mark the words end in would sit, inserted, right
  // before the inserted table, and Word's Reject all keeps a table's first row that a mark going joins into; stopped,
  // with the plain sentence, nothing changed)
  const u = open();
  u.track.on = true;
  select(u, textPos(u, "Right"), textPos(u, "R2a") + 1);
  const uclip = clipOf(u.state.selection.content(), u.where());
  u.dispatch(u.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
  const cut = u.state.doc;
  u.paste(uclip, textPos(u, "End"));
  assert.equal(u.refusals, 1, "stopped");
  assert.ok(u.state.doc.eq(cut), "nothing pasted");
});

test("dictation over a selection across a table's edge takes the rows the same way, and puts the words in", () => {
  for (const on of [false, true]) {
    const s = open(), was = save(s);
    s.track.on = on;
    const point = new TakePoint(textPos(s, "words"), textPos(s, "R1a") + 1);
    dictate(() => s.state, point, "alpha bravo", s.dispatch);
    assert.equal(s.refusals, 0);
    const rows = shown(s).filter((x) => x.startsWith("["));
    assert.deepEqual(rows, on ? ["[R1a|R1b] (del)", "[R2a|R2b]", "[R3a|R3b]"] : ["[R2a|R2b]", "[R3a|R3b]"], `${on ? "tracked" : "untracked"}: row one taken`);
    assert.ok(shown(s).some((x) => /alpha bravo/i.test(x)), "the words in");
    if (on) { bothWays(s, "dictated"); rejectsBack(s, was, "dictated"); }
    reopensSame(s);
  }
});

test("a row taken with a cell above it merged down into it: that merge goes on, shorter, as Word's row deletion leaves it", () => {
  const vm = (start: boolean) => (start ? '<w:vMerge w:val="restart"/>' : "<w:vMerge/>");
  const s = open(p(run1("Before words")) + tbl(`<w:tr>${tc(p(run1("Merged")), vm(true))}${tc(p(run1("A1")))}</w:tr><w:tr>${tc("<w:p/>", vm(false))}${tc(p(run1("A2")))}</w:tr><w:tr>${tc(p(run1("B1")))}${tc(p(run1("B2")))}</w:tr>`) + p(run1("After")));
  select(s, textPos(s, "A2") + 1, textPos(s, "After") + 2);
  s.dispatch(s.state.tr.insertText("x"));
  assert.equal(s.refusals, 0);
  assert.deepEqual(shown(s), ["Before words", "[Merged|A1]", "xter"], "rows two and three gone; the merged cell now one row high");
  let spans = 0; s.state.doc.descendants((n) => { if (n.type.name === "tableCell" && n.attrs.rowspan > 1) spans++; return true; });
  assert.equal(spans, 0);
  reopensSame(s);
  // (into a merged cell from above: its row goes, and the merge's empty rest starts a cell of its own below)
  const t = open(p(run1("Before words")) + tbl(`<w:tr>${tc(p(run1("Merged")), vm(true))}${tc(p(run1("A1")))}</w:tr><w:tr>${tc("<w:p/>", vm(false))}${tc(p(run1("A2")))}</w:tr>`) + p(run1("After")));
  select(t, textPos(t, "words"), textPos(t, "Merged") + 2);
  t.dispatch(t.state.tr.insertText("x"));
  assert.equal(t.refusals, 0);
  assert.deepEqual(shown(t), ["Before x", "[|A2]", "After"], "row one gone with the merge's words; row two stays");
  reopensSame(t);
});

test("a table pasted, with Track changes on, at the start of the owner's own new empty paragraph in a cell keeps every row", () => {
  const s = open(p(run1("Top")) + THREE + p(run1("After words")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Top") + 3)));
  s.editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: false });
  assert.equal(s.refusals, 0);
  select(s, textPos(s, "R2a"), textPos(s, "After") + 1);
  const clip = clipOf(s.state.selection.content(), s.where());
  let cell = -1; s.state.doc.descendants((n, pos) => { if (cell < 0 && n.type.name === "tableCell") cell = pos + 2; return cell < 0; });
  s.paste(clip, cell);
  assert.equal(s.refusals, 0);
  let rows = 0; s.state.doc.descendants((n) => { if (n.type.name === "tableRow") rows++; return true; });
  assert.equal(rows, 2 + 3 + 2, "the two put in, the file's three, and the two pasted into the new table's first cell");
  bothWays(s, "pasted into a new cell");
});

test("a row deleted round a table whose first row a deleted mark joins into, one number for the whole change: Accept takes the outer row, as Word does", () => {
  const rev = 'w:id="900" w:author="Reviewer A" w:date="2026-10-01T09:00:00Z"', gone = (w: string) => `<w:del ${rev}><w:r><w:delText>${w}</w:delText></w:r></w:del>`;
  const inner = `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:del ${rev}/></w:trPr>${tc(p(gone("Inner")))}</w:tr></w:tbl>`;
  const xml = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:trPr><w:del ${rev}/></w:trPr>${tc(p(gone("Words"), `<w:rPr><w:del ${rev}/></w:rPr>`) + inner + p(gone("After")))}</w:tr><w:tr>${tc(p(run1("Kept")))}</w:tr></w:tbl>`;
  const out = decideXml(xml, true);
  assert.doesNotMatch(out, /Inner|Words|After/, "the deleted row's words all go");
  assert.match(out, /Kept/);
  assert.equal((out.match(/<w:tr>/g) ?? []).length, 1, "one row left, of the outer table");
  assert.doesNotMatch(out, /bwos-stay/, "nothing of the decider's own left in the file");
});

test("a paragraph mark one reviewer inserted and another deleted joins nothing on Accept all: the row after it goes with its own deletion, as Word does it", () => {
  const A = 'w:author="Reviewer A" w:date="2026-10-01T09:00:00Z"', B = 'w:author="Reviewer B" w:date="2026-10-01T09:00:00Z"';
  const s = open(p(run1("Before")) + p("", `<w:rPr><w:ins w:id="901" ${A}/><w:del w:id="902" ${B}/></w:rPr>`) + tbl(`<w:tr><w:trPr><w:del w:id="903" ${B}/></w:trPr>${tc(p(run1("Gone")))}${tc(p(run1("Gone too")))}</w:tr>` + row("Stays", "Here")) + p(run1("End")));
  bothWays(s, "inserted and deleted");
  s.dispatch(decision(s.state, true, {}, s.islands));
  assert.deepEqual(shown(s), ["Before", "[Stays|Here]", "End"]);
});
