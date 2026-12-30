// The gate review of whole rows across a table's edge (rows.ts). 1: with Track changes on, the paragraph mark right
// before a table is never deleted, even with the table between the selection's ends: only the words after the
// selection's start go, and the rows are marked whole. 2: a row deleted that holds the owner's own tracked inserted
// paragraph mark takes that mark out (the paragraphs join again), never marks it deleted on top of inserted, as Word
// cancels your own insertion. 3: Track changes off, from one table's row into the next's, the paragraph between them
// stays (its words go, its mark stays), so the tables never end up side by side. 4: a rule right before the table: the
// words end in the paragraph before the rule, so words typed over go where the selection began. 5: a cut through a
// merge down rows keeps the merge's cell in the rows it takes, so each pasted row keeps its grid.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decision } from "../src/office/doc/stories.ts";
import { crossCheck, decidedInXml } from "../src/office/doc/crosscheck.ts";
import { digest } from "../src/office/doc/digest.ts";
import { clipOf } from "../src/office/doc/clipboard.ts";
import { RowsSelection } from "../src/office/doc/rows.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const tc = (inner: string, pr = "") => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${pr}</w:tcPr>${inner}</w:tc>`;
const tbl = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
const row = (a: string, b: string) => `<w:tr>${tc(p(run1(a)))}${tc(p(run1(b)))}</w:tr>`;
const RULE = p("", '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="808080"/></w:pBdr>');
const open = (body: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), undefined, true)));
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const select = (s: Session, a: number, b: number) => s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, a, b)));
/** The body as words and rows: each paragraph's words ("—" for a rule), "|" between a row's cells, a row's change after it. */
const shown = (s: Session) => {
  const out: string[] = [];
  s.state.doc.forEach((n) => {
    if (n.type.name === "horizontalRule") { out.push("—"); return; }
    if (n.type.name !== "table") { out.push(n.textContent); return; }
    n.forEach((r) => { const cells: string[] = []; r.forEach((c) => cells.push(c.textContent)); out.push(`[${cells.join("|")}]${r.attrs.rRev ? ` (${r.attrs.rRev.kind})` : ""}`); });
  });
  return out.slice(0, out.indexOf("Box: ") < 0 ? undefined : out.indexOf("Box: "));
};
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const rejectsBack = (s: Session, was: Record<string, Uint8Array>, what: string) => {
  const main = s.r.model.source!.main;
  assert.deepEqual(digest(decidedInXml(save(s), main, false)).body, digest(was).body, `${what}: Reject all gives the text back as it was`);
};
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const paraOf = (s: Session, words: string) => s.state.doc.resolve(textPos(s, words)).parent;

test("1: with Track changes on, from inside the words before one table, across it, into the next: the mark before each table stays, the rows are marked whole", () => {
  const s = open(p(run1("left words")) + tbl(row("A1", "A2")) + p(run1("mid")) + tbl(row("C1", "C2") + row("D1", "D2")) + p(run1("After")));
  const was = save(s);
  s.track.on = true;
  select(s, textPos(s, "left") + 1, textPos(s, "C1") + 1);
  assert.ok(s.state.selection instanceof RowsSelection);
  s.dispatch(s.state.tr.deleteSelection());
  assert.equal(s.refusals, 0, "not stopped");
  assert.equal(paraOf(s, "eft words").attrs.pDel ?? null, null, "the mark right before the first table isn't deleted");
  assert.equal(paraOf(s, "mid").attrs.pDel ?? null, null, "nor the one right before the second");
  assert.deepEqual(shown(s), ["left words", "[A1|A2] (del)", "mid", "[C1|C2] (del)", "[D1|D2]", "After"]);
  bothWays(s, "across a table");
  rejectsBack(s, was, "across a table");
  s.dispatch(decision(s.state, true, {}, s.islands));
  assert.deepEqual(shown(s), ["l", "", "[D1|D2]", "After"], "Accept all: the words after the start gone, both marks where they were, the rows gone");
  reopensSame(s);
});

test("2: a row deleted that holds the owner's own tracked new paragraph: that paragraph mark goes, the two paragraphs one again, never deleted on top of inserted", () => {
  const s = open(p(run1("Before words")) + tbl(row("R1a", "R1b") + row("R2a", "R2b")) + p(run1("After")));
  s.track.on = true;
  s.dispatch(s.state.tr.split(textPos(s, "R1a") + 2));
  assert.ok(paraOf(s, "R1").attrs.pIns, "the owner's own inserted mark");
  const was = s.state.doc;
  select(s, textPos(s, "words"), textPos(s, "R1b") + 1);
  s.dispatch(s.state.tr.deleteSelection());
  assert.equal(s.refusals, 0);
  let both = 0; s.state.doc.descendants((n) => { if (n.isTextblock && n.attrs.pIns && n.attrs.pDel) both++; return true; });
  assert.equal(both, 0, "no mark inserted and deleted");
  let cellParas = 0; s.state.doc.firstChild!.descendants(() => true);
  const firstRow = s.state.doc.child(1).type.name === "table" ? s.state.doc.child(1).firstChild! : null;
  firstRow?.firstChild?.forEach(() => cellParas++);
  assert.equal(cellParas, 1, "the cell's two paragraphs one again");
  bothWays(s, "a row with an own new paragraph");
  void was;
  reopensSame(s);
});

test("3: Track changes off, from a row of one table into a row of the next: the paragraph between them stays, its words gone", () => {
  const s = open(p(run1("Top")) + tbl(row("A1", "A2") + row("B1", "B2")) + p(run1("mid")) + tbl(row("C1", "C2") + row("D1", "D2")) + p(run1("After")));
  select(s, textPos(s, "B1") + 1, textPos(s, "C1") + 1);
  s.dispatch(s.state.tr.deleteSelection());
  assert.equal(s.refusals, 0);
  assert.deepEqual(shown(s), ["Top", "[A1|A2]", "", "[D1|D2]", "After"], "a paragraph between the two tables still");
  reopensSame(s);
  const t = open(p(run1("Top")) + tbl(row("A1", "A2") + row("B1", "B2")) + p(run1("mid")) + tbl(row("C1", "C2") + row("D1", "D2")) + p(run1("After")));
  select(t, textPos(t, "B1") + 1, textPos(t, "C1") + 1);
  t.dispatch(t.state.tr.insertText("X"));
  assert.deepEqual(shown(t), ["Top", "[A1|A2]", "X", "[D1|D2]", "After"], "typed over: the words in that paragraph");
  reopensSame(t);
});

test("4: a rule right before the table: the words end in the paragraph before it, and words typed over go where the selection began", () => {
  for (const on of [false, true]) {
    const s = open(p(run1("left words")) + RULE + tbl(row("C1", "C2") + row("D1", "D2")) + p(run1("After")));
    assert.ok(shown(s).includes("—"), "read as a rule");
    const was = save(s);
    s.track.on = on;
    select(s, textPos(s, "left") + 1, textPos(s, "C1") + 1);
    s.dispatch(s.state.tr.insertText("X"));
    assert.equal(s.refusals, 0);
    if (!on) assert.deepEqual(shown(s), ["lX", "—", "[D1|D2]", "After"], "untracked: the rest of left's words gone, X where the selection began");
    else {
      assert.deepEqual(shown(s), ["left wordsX", "—", "[C1|C2] (del)", "[D1|D2]", "After"], "tracked: the words marked, X after them, the row marked");
      bothWays(s, "a rule before the table");
      rejectsBack(s, was, "a rule before the table");
    }
    reopensSame(s);
  }
});

test("5: a cut through a merge down rows keeps the merge's cell in the rows it takes: pasted, each row keeps its grid", () => {
  const vm = (start: boolean) => (start ? '<w:vMerge w:val="restart"/>' : "<w:vMerge/>");
  const tbl3 = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
  const pasted = (s: Session) => { const tables: import("@tiptap/pm/model").Node[] = []; s.state.doc.forEach((n) => { if (n.type.name === "table") tables.push(n); }); const out: string[] = []; tables[tables.length - 1].forEach((r) => { const c: string[] = []; r.forEach((x) => c.push(`${x.textContent || "-"}${x.attrs.rowspan > 1 ? `/${x.attrs.rowspan}` : ""}`)); out.push(c.join(" ")); }); return out; };
  const cut = (rows: string, from: string, to: string) => {
    const s = open(p(run1("Before")) + tbl3(rows) + p(run1("After words")) + p(run1("End")));
    select(s, textPos(s, from) + 1, textPos(s, to) + 1);
    const clip = clipOf(s.state.selection.content(), s.where());
    s.dispatch(s.state.tr.deleteSelection().setMeta("uiEvent", "cut"));
    s.paste(clip, textPos(s, "End"));
    assert.equal(s.refusals, 0);
    reopensSame(s);
    return pasted(s);
  };
  // (a merge in the middle column, from a row left behind: B1 stays in the first column, an empty cell under the merge)
  assert.deepEqual(cut(`<w:tr>${tc(p(run1("A1")))}${tc(p(run1("M")), vm(true))}${tc(p(run1("A3")))}</w:tr><w:tr>${tc(p(run1("B1")))}${tc("<w:p/>", vm(false))}${tc(p(run1("B3")))}</w:tr><w:tr>${tc(p(run1("C1")))}${tc(p(run1("C2")))}${tc(p(run1("C3")))}</w:tr>`, "B3", "After"), ["B1 - B3", "C1 C2 C3"]);
  // (one three rows down the first column, cut from its second row: an empty cell two rows down where it was)
  assert.deepEqual(cut(`<w:tr>${tc(p(run1("M")), vm(true))}${tc(p(run1("A2")))}${tc(p(run1("A3")))}</w:tr><w:tr>${tc("<w:p/>", vm(false))}${tc(p(run1("B2")))}${tc(p(run1("B3")))}</w:tr><w:tr>${tc("<w:p/>", vm(false))}${tc(p(run1("C2")))}${tc(p(run1("C3")))}</w:tr>`, "B3", "After"), ["-/2 B2 B3", "C2 C3"]);
});

// ── the narrow check of these fixes ──
test("check 1: a quote's last paragraph right before a table is the last before it: with Track changes on its mark stays, and Accept all leaves no row pending", () => {
  const QUOTE = '<w:pStyle w:val="Quote"/>';
  const s = new Session(zipOf(fileFor((k) => (k.story === "body" ? p(run1("left words")) + p(run1("quoted words"), QUOTE) + tbl(row("A1", "A2")) + p(run1("mid")) + tbl(row("C1", "C2") + row("D1", "D2")) + p(run1("After")) : p(run1(`In ${k.story}`))), '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/></w:style>', true)));
  assert.equal(s.state.doc.child(1).type.name, "blockquote");
  const was = save(s);
  s.track.on = true;
  select(s, textPos(s, "left") + 1, textPos(s, "C1") + 1);
  s.dispatch(s.state.tr.deleteSelection());
  assert.equal(s.refusals, 0);
  assert.equal(paraOf(s, "quoted").attrs.pDel ?? null, null, "the quote's last paragraph keeps its mark");
  bothWays(s, "a quote before a table");
  rejectsBack(s, was, "a quote before a table");
  s.dispatch(decision(s.state, true, {}, s.islands));
  let pending = 0; s.state.doc.descendants((n) => { if (n.type.name === "tableRow" && n.attrs.rRev) pending++; return true; });
  assert.equal(pending, 0, "no row left pending");
  reopensSame(s);
});

test("check 2: the owner's own inserted mark taken out, in a deleted row or by a delete over it: the paragraph left is the second, its key and keep with next", () => {
  const OWN = '<w:rPr><w:ins w:id="701" w:author="Owner" w:date="2026-10-01T09:00:00Z"/></w:rPr>', KEEP = "<w:keepNext/>";
  const keepOf = (s: Session, words: string) => /<w:keepNext\/>/.test((strFromU8(save(s)["word/document.xml"]).match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "");
  // (in a row taken with Track changes on)
  const s = open(p(run1("Before words")) + tbl(`<w:tr>${tc(p(run1("First"), OWN) + p(run1("Second"), KEEP))}${tc(p(run1("R1b")))}</w:tr>` + row("R2a", "R2b")) + p(run1("After")));
  const second = paraOf(s, "Second").attrs.wid;
  assert.ok(paraOf(s, "First").attrs.pIns, "the owner's own inserted mark, as the file has it");
  s.track.on = true;
  select(s, textPos(s, "words"), textPos(s, "R1b") + 1);
  s.dispatch(s.state.tr.deleteSelection());
  assert.equal(s.refusals, 0);
  const joined = paraOf(s, "Second");
  assert.equal(joined.textContent, "FirstSecond", "one paragraph again");
  assert.equal(joined.attrs.wid, second, "the second one's key");
  assert.ok(keepOf(s, "FirstSecond"), "its keep with next written");
  bothWays(s, "an own mark in a deleted row");
  reopensSame(s);
  // (and by a delete over it, outside a table: Track changes' own join)
  const t = open(p(run1("First"), OWN) + p(run1("Second"), KEEP) + p(run1("After")));
  const second2 = paraOf(t, "Second").attrs.wid;
  t.track.on = true;
  t.dispatch(t.state.tr.delete(textPos(t, "First") + 5, textPos(t, "Second")));
  assert.equal(t.refusals, 0);
  assert.equal(paraOf(t, "Second").textContent, "FirstSecond");
  assert.equal(paraOf(t, "Second").attrs.wid, second2, "the second one's key");
  assert.ok(keepOf(t, "FirstSecond"), "its keep with next written");
  reopensSame(t);
});
