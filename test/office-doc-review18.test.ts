// The review's twelfth round, and the classes behind it. A: a paragraph with page breaks in it is one
// paragraph with one mark (its properties and its mark in one place each, never copied onto a piece or moved onto
// another paragraph). B: a section's layout is read from the model as it is now, through one function, by everything
// that reads it. C: Reject puts the exact earlier pPr back, its style whatever it is, and what the paragraph is (a
// heading, a list item) follows from it in one step. D: a numbering is its own list at every level, and deciding
// list changes in any order gives what Reject all gives, and what Word gives.
// Typing, pasting and deciding go through the editor's own plugins (a headless editor: office-doc-sequences.ts Session).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decideXml, decision } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { insertBreak } from "../src/office/doc/doc-ops.ts";
import { changes, listAt } from "../src/office/doc/track.ts";
import { ENDS_IN_TABLE, clipOf, pasteOf } from "../src/office/doc/clipboard.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, rng, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const NUM = (id: number, lvl = 0) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr>`;
const BR = '<w:r><w:br w:type="page"/></w:r>';
const STYLES = `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/></w:style><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="SpecialHeading"><w:name w:val="Special Heading"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>`;
const A4 = `<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1300" w:bottom="1100" w:left="1700" w:header="600" w:footer="650" w:gutter="0"/>`;
const LETTER = `<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>`;
/** A file with these body blocks; numbering 1 and 3 decimal (one definition, two lists), 2 bullets. */
const file = (body: string) => zipOf((() => { const f = fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, true); f["word/numbering.xml"] = f["word/numbering.xml"].replace("</w:numbering>", '<w:num w:numId="3"><w:abstractNumId w:val="0"/></w:num></w:numbering>'); return f; })());
const open = (body: string) => new Session(file(body));
const docXml = (s: Session) => strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]);
const bodyOf = (xml: string) => xml.replace(/^[\s\S]*?<w:body>/, "").replace(/<w:sectPr\b(?:(?!<w:sectPr\b)[\s\S])*<\/w:body>[\s\S]*$/, "");
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
/** Saved and opened again, the editor's document as it was (the sequence test's own comparison). */
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const sectsIn = (xml: string) => (bodyOf(xml).match(/<w:sectPr\b(?:(?!<\/w:sectPr>)[\s\S])*<\/w:sectPr>/g) ?? []);

// ── A ──
test("A: rejecting two reviewers' words round a page break, one at a time, never moves a mark onto the section's last paragraph before it", () => {
  for (const order of [["Alice", "Bob"], ["Bob", "Alice"]]) {
    const s = open(p(run1("Ends section one"), `<w:sectPr><w:type w:val="continuous"/>${A4}</w:sectPr>`) + p(`<w:ins ${REV(301, "Alice")}>${run1("A")}</w:ins>${BR}<w:ins ${REV(302, "Bob")}>${run1("B")}</w:ins>`) + p(run1("After")));
    for (const who of order) {
      assert.deepEqual(crossCheck(s.model(), s.editor.schema, false, { author: who }), [], `${order}: ${who}'s rejection agrees both ways`);
      s.dispatch(decision(s.state, false, { author: who }, s.islands));
    }
    const sects = sectsIn(docXml(s));
    assert.equal(sects.length, 1, `${order}: the section break is still there`);
    assert.match(sects[0], /w:w="11906"/, `${order}: with its own layout`);
  }
});

test("A: centring a paragraph from after its page break with Track changes on centres the paragraph, one change of it", () => {
  const s = open(p(run1("Top half") + BR + run1("Bottom half")) + p(run1("After")));
  s.track.on = true;
  s.editor.chain().setTextSelection(textPos(s, "Bottom half") + 1).setPara({ textAlign: "center" }).run();
  assert.equal(s.refusals, 0);
  const para = paraXml(docXml(s), "Top half");
  assert.match(para, /<w:jc w:val="center"\/>/, "centred");
  assert.match(para, /<w:pPrChange [^>]*><w:pPr\/><\/w:pPrChange>/, "its earlier pPr: left, as it was");
  for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${accept ? "Accept" : "Reject"} all agrees both ways`);
});

test("A: a section's last paragraph with a page break, its layout changed: one paragraph with one mark; Reject gives one section, as it was", () => {
  const s = open(p(run1("Top half") + BR + run1("Bottom half"), `<w:sectPr>${A4}<w:sectPrChange ${REV(311)}><w:sectPr>${LETTER}</w:sectPr></w:sectPrChange></w:sectPr>`) + p(run1("Next section")));
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  s.dispatch(decision(s.state, false, {}, s.islands));
  const sects = sectsIn(docXml(s));
  assert.equal(sects.length, 1, "one section break");
  assert.match(sects[0], /w:w="12240"/, "Letter again");
});

// ── B ──
test("B: a section break put in before a section's last paragraph that holds a page break takes that section's own layout and header", () => {
  const head = (id: string) => `<w:headerReference w:type="default" r:id="${id}"/>`;
  const s = open(p(run1("Early words")) + p(run1("Top") + BR + run1("Bottom"), `<w:sectPr>${head("rId3")}${A4}</w:sectPr>`) + p(run1("Section two")));
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Early words") + 2)));
  insertBreak(s.editor, "continuous", s.settings, () => assert.fail("not the last section"));
  const sects = sectsIn(docXml(s));
  assert.equal(sects.length, 2);
  assert.match(sects[0], /w:w="11906"[\s\S]*w:left="1700"/, "the new section: section one's A4 and margins, not section two's Letter");
});

test("B: a section's layout change rejected, then a section break put in it: the new section takes the layout as it is now", () => {
  const s = open(p(run1("Early words")) + p(run1("Ends section one"), `<w:sectPr>${A4}<w:sectPrChange ${REV(321)}><w:sectPr>${LETTER}</w:sectPr></w:sectPrChange></w:sectPr>`) + p(run1("Section two")));
  s.dispatch(decision(s.state, false, {}, s.islands));
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Early words") + 2)));
  insertBreak(s.editor, "continuous", s.settings, () => {});
  const sects = sectsIn(docXml(s));
  assert.match(sects[0], /w:w="12240"/, "the first half: Letter, the layout Reject gave back, not the file's A4");
  assert.match(sects[1], /w:w="12240"/, "and the section it was split from: Letter");
});

// ── C ──
test("C: rejecting a change from the file's own heading style to Heading 1 gives that style back, kept on saving", () => {
  const s = open(p(run1("Special words"), `<w:pStyle w:val="Heading1"/><w:pPrChange ${REV(331)}><w:pPr><w:pStyle w:val="SpecialHeading"/></w:pPr></w:pPrChange>`) + p(run1("After")));
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.match(paraXml(docXml(s), "Special words"), /<w:pStyle w:val="SpecialHeading"\/>/);
  assert.doesNotMatch(paraXml(docXml(s), "Special words"), /Heading1/);
});

test("C: rejecting a numbered paragraph made a heading makes it a numbered paragraph again, in the editor as in the file", () => {
  const s = open(p(run1("Item one"), NUM(1)) + p(run1("Now a heading"), `<w:pStyle w:val="Heading1"/><w:pPrChange ${REV(341)}><w:pPr>${NUM(1)}</w:pPr></w:pPrChange>`) + p(run1("After")));
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  s.dispatch(decision(s.state, false, {}, s.islands));
  const n = s.state.doc.resolve(textPos(s, "Now a heading"));
  assert.equal(n.parent.type.name, "paragraph", "no longer a heading");
  assert.deepEqual(listAt(n) && [listAt(n)!.level, listAt(n)!.ordered, listAt(n)!.first], [0, true, true], "numbered again");
  assert.match(paraXml(docXml(s), "Now a heading"), /<w:numPr>/);
});

// ── D ──
/** Each paragraph's words and where it is in the lists, numberings told apart by the order they first appear. */
function listing(st: EditorState) {
  const names = new Map<string, number>(), out: string[] = [];
  st.doc.descendants((n, pos) => {
    if (!n.isTextblock) return true;
    const l = listAt(st.doc.resolve(pos + 1)), id = l?.numId ?? `@${pos}`;
    if (l && !names.has(id)) names.set(id, names.size);
    out.push(`${n.textContent.slice(0, 12)}${l ? ` ${l.ordered ? "#" : "•"}${l.level}${l.first ? "" : "u"}:${names.get(id)}` : ""}`);
    return false;
  });
  return out.join(" | ");
}
/** The document Word's Reject all gives (the saved file decided in its own XML), opened, as `listing` reads it. */
const wordListing = (s: Session) => {
  const files = unzipSync(writeDocx(s.model(), s.r.model.source!)), xml = strFromU8(files["word/document.xml"]), body = bodyOf(xml);
  return listing(new Session(zipSync({ ...files, "word/document.xml": strToU8(xml.replace(body, decideXml(body, false))) })).state);
};
const reopened = (s: Session, st: EditorState) => listing(new Session(writeDocx({ ...s.model(), doc: st.doc.toJSON() as never }, s.r.model.source!)).state);
const permutations = <T>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));

test("D: two second-level items of two numberings stay two lists whichever order their changes are rejected in, in a table cell too", () => {
  for (const inCell of [false, true]) {
    const items = p(run1("Top item"), NUM(1)) + p(run1("First two"), NUM(1, 1) + `<w:pPrChange ${REV(351, "Alice")}><w:pPr><w:ind w:left="720" w:firstLine="0"/></w:pPr></w:pPrChange>`) + p(run1("Second two"), NUM(3, 1) + `<w:pPrChange ${REV(352, "Bob")}><w:pPr><w:ind w:left="720" w:firstLine="0"/></w:pPr></w:pPrChange>`);
    const body = inCell ? `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${items}</w:tc></w:tr></w:tbl>${p(run1("After"))}` : items + p(run1("After"));
    const s = open(body), where = inCell ? "cell" : "text";
    const accepted = s.state.apply(decision(s.state, true, {}, s.islands));
    assert.match(listing(accepted), /First two #1:0 \| Second two #1:1/, `${where}: accepted, two numberings at level two`);
    const all = listing(s.state.apply(decision(s.state, false, {}, s.islands)));
    for (const order of [["Alice", "Bob"], ["Bob", "Alice"]]) {
      let st = s.state;
      for (const who of order) st = st.apply(decision(st, false, { author: who }, s.islands));
      assert.equal(listing(st), all, `${where}: ${order} gives what Reject all gives`);
    }
  }
});

test("D: a second-level item's mark rejected, with a paragraph under level two and one under level one after it: each keeps its own place", () => {
  const ins = `<w:rPr><w:ins ${REV(361)}/></w:rPr>`;
  for (const top of [true, false]) {
    const body = (top ? p(run1("Top item"), NUM(1)) : "") + p(run1("Level two "), NUM(1, 1) + ins) + p(run1("under two"), '<w:ind w:left="1440" w:firstLine="0"/>') + p(run1("under one"), '<w:ind w:left="720" w:firstLine="0"/>') + p(run1("After")), s = open(body);
    assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], `${top ? "with" : "without"} a first-level item: Reject all agrees both ways`);
    s.dispatch(decision(s.state, false, {}, s.islands));
    const xml = docXml(s);
    assert.doesNotMatch(paraXml(xml, "under one"), /<w:numPr>/, "the paragraph under level one stays unnumbered");
    assert.match(paraXml(xml, "Level two under two"), /<w:ind w:left="1440"/, "the joined paragraph lined up under level two");
    assert.match(paraXml(xml, "under one"), /<w:ind w:left="720"/, "the next one under level one");
    assert.equal(listing(s.state), wordListing(open(body)), "as the file Word decides opens");
    assert.match(listing(s.state), top ? /^Top item #0:0 \| Level two un \| under one \| After/ : /^Level two un \| under one \| After/);
  }
});

test("D, property: random list changes decided one by one in every order give what Reject all gives, in the editor and in the file's XML as Word rejects them", () => {
  let tried = 0;
  for (let seed = 1; seed <= 400 && tried < 80; seed++) {
    const g = rng(seed), kinds = [NUM(1), NUM(1, 1), NUM(3, 1), NUM(2), "", '<w:ind w:left="720" w:firstLine="0"/>', '<w:ind w:left="1440" w:firstLine="0"/>'];
    const words = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
    // (every other one in a table's cell)
    const paras = words.map((w) => p(run1(w), g.pick(kinds))).join("");
    const s = open(seed % 2 ? `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${paras}</w:tc></w:tr></w:tbl>${p(run1("End words"))}` : paras + p(run1("End words")));
    s.track.on = true;
    for (let k = 0, n = 1 + g.int(4); k < n; k++) {
      const w = g.pick(words), c = g.pick(["toggleOrderedList", "toggleBulletList", "sinkListItem", "liftListItem"] as const);
      const ch = s.editor.chain().setTextSelection(textPos(s, w) + 1);
      (c === "sinkListItem" || c === "liftListItem" ? ch[c]("listItem") : ch[c]()).run();
    }
    // (every change made, up to 4: deciding each of them is deciding all)
    const ids = [...new Set(changes(s.state.doc).map((c) => c.id))];
    if (!ids.length || ids.length > 4 || crossCheck(s.model(), s.editor.schema, false).length) continue;
    tried++;
    const all = s.state.apply(decision(s.state, false, {}, s.islands));
    // Word's rule: the saved file rejected in its own XML, opened again
    const word = wordListing(s);
    assert.equal(reopened(s, all), word, `seed ${seed}: Reject all in the editor, saved, is Word's`);
    assert.equal(listing(all), word, `seed ${seed}: Reject all in the editor is what that file opens as`);
    for (const order of permutations(ids)) {
      let st = s.state;
      for (const id of order) st = st.apply(decision(st, false, { ids: [id] }, s.islands));
      assert.equal(listing(st), listing(all), `seed ${seed}: rejected in the order ${order.join(", ")} as Reject all`);
    }
  }
  assert.ok(tried >= 40, `enough cases (${tried})`);
});

// ── what the edit sequences found this round (the corpus grew by the cases above, so every seed met another file) ──
test("whole paragraphs pasted at the start of a paragraph whose mark is a pending change: they go in as they are, the paragraph keeps that mark, and Reject all gives the words back", () => {
  const s = open(p(run1("Spl"), `<w:rPr><w:ins ${REV(371, "Alice")}/></w:rPr>`) + p(run1("it here")) + p(run1("First words")) + p(run1("Second words")) + p(run1("Third words")) + p(run1("After")));
  s.track.on = true;
  // (two whole paragraphs and the start of a third: ProseMirror puts them in before the paragraph's words, replacing its
  // start)
  const slice = s.state.doc.slice(textPos(s, "First words") - 1, textPos(s, "Third") + 5);
  assert.deepEqual([slice.openStart, slice.openEnd], [0, 1]);
  s.paste(clipOf(slice, s.where()), textPos(s, "Spl"));
  assert.deepEqual(s.state.doc.content.content.slice(0, 4).map((n) => [n.textContent, n.attrs.pIns?.author ?? null]), [["First words", "Owner"], ["Second words", "Owner"], ["ThirdSpl", "Alice"], ["it here", null]], "the pasted paragraphs, inserted, and nothing more; the paragraph's own mark, Alice's");
  assert.match(paraXml(docXml(s), "Spl"), /<w:pPr><w:rPr><w:ins w:id="\d+" w:author="Alice"/);
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  const back = s.state.apply(decision(s.state, false, {}, s.islands));
  assert.deepEqual(back.doc.content.content.slice(0, 2).map((n) => n.textContent), ["Split here", "First words"]);
});

test("a paragraph kept whole for its own change round a page break, the change rejected, then typed in: one paragraph again, as decided", () => {
  const s = open(p(run1("Top half") + BR + run1("Bottom half"), `<w:jc w:val="center"/><w:pPrChange ${REV(381)}><w:pPr/></w:pPrChange>`) + p(run1("After")));
  s.dispatch(decision(s.state, false, {}, s.islands));
  s.track.on = true;
  s.dispatch(s.state.tr.insertText(" more", textPos(s, "Top half") + 3));
  const xml = docXml(s), para = paraXml(xml, "Bottom half");
  assert.match(para, /Top[\s\S]*<w:br w:type="page"\/>[\s\S]*Bottom half/, "one paragraph, its page break in it");
  assert.doesNotMatch(para, /<w:jc /, "left-aligned, as the rejected change left it");
  assert.equal((xml.match(/<w:jc w:val="center"\/>/g) ?? []).length, 0, "no piece of it keeps the centring");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  reopensSame(s);
});

test("a paragraph with Word's paragraph change made a heading with Track changes off: Reject gives the paragraph its earlier pPr says", () => {
  const s = open(p(run1("Centred words"), `<w:jc w:val="center"/><w:pPrChange ${REV(391)}><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>`) + p(run1("After")));
  s.editor.chain().setTextSelection(textPos(s, "Centred words") + 1).setNode("heading", { level: 1 }).run();
  assert.equal(s.state.doc.firstChild!.type.name, "heading");
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.equal(s.state.doc.firstChild!.type.name, "paragraph", "a paragraph: the earlier pPr has no heading style");
  assert.equal(s.state.doc.firstChild!.attrs.textAlign, "right");
  assert.doesNotMatch(paraXml(docXml(s), "Centred words"), /<w:pStyle/);
  reopensSame(s);
});

test("a table cell's paragraph lined up under a list with no number before it keeps its place: a list put back before it makes it that item's next paragraph", () => {
  const cell = (inner: string) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${inner}</w:tc></w:tr></w:tbl>${p(run1("End words"))}`;
  // (opened: the indent is kept, and the file opens so again)
  const lone = open(cell(p(run1("Plain")) + p(run1("Lined"), '<w:ind w:left="720" w:firstLine="0"/>')));
  assert.equal(lone.state.doc.resolve(textPos(lone, "Lined")).parent.attrs.indentLeft, 36);
  reopensSame(lone);
  // (an item and its next paragraph taken out of the list with Track changes on, then rejected one at a time, the
  // second first)
  const s = open(cell(p(run1("Delta"), NUM(1)) + p(run1("Echo"), '<w:ind w:left="720" w:firstLine="0"/>')));
  s.track.on = true;
  s.editor.chain().setTextSelection(textPos(s, "Delta") + 1).toggleOrderedList().run();
  const ids = changes(s.state.doc).map((c) => c.id), at = (w: string) => s.state.doc.resolve(textPos(s, w)).parent;
  const echo = changes(s.state.doc).find((c) => s.state.doc.textBetween(c.from, c.to).includes("Echo") || at("Echo").attrs.pChange?.id === c.id)!.id;
  assert.equal(ids.length, 2);
  for (const id of [echo, ...ids.filter((x) => x !== echo)]) s.dispatch(decision(s.state, false, { ids: [id] }, s.islands));
  const l = listAt(s.state.doc.resolve(textPos(s, "Echo")));
  assert.deepEqual(l && [l.level, l.first], [0, false], "Delta's next paragraph again");
  reopensSame(s);
});

const DEL = (id: number, words: string) => `<w:del ${REV(id)}><w:r><w:delText xml:space="preserve">${words}</w:delText></w:r></w:del>`;
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };

test("a paragraph ending in its page break, deleted with Track changes on from its words into the next: the break goes with them, one paragraph", () => {
  const s = open(p(run1("Top half") + BR) + p(run1("Next words")) + p(run1("After")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "half"), textPos(s, "words"))));
  s.dispatch(s.state.tr.deleteSelection());
  const para = paraXml(docXml(s), "Top");
  assert.match(para, /<w:del [^>]*>(?:(?!<\/w:del>)[\s\S])*<w:br w:type="page"\/>/, "the break deleted, in its paragraph");
  assert.match(para, /<w:pPr><w:rPr><w:del /, "and the paragraph's mark");
  bothWays(s, "deleted round a break");
  reopensSame(s);
});

test("Enter right after a page break with Track changes on: the new mark ends the words and the break, and Reject gives one paragraph back", () => {
  const s = open(p(run1("Top half") + BR + run1("Bottom half")) + p(run1("After")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Bottom"))));
  s.editor.commands.splitBlock();
  const xml = docXml(s);
  assert.match(paraXml(xml, "Top half"), /<w:br w:type="page"\/>[\s\S]*<\/w:p>$/, "the break ends the first paragraph");
  assert.match(paraXml(xml, "Top half"), /<w:pPr><w:rPr><w:ins /, "whose mark is the inserted one");
  assert.doesNotMatch(paraXml(xml, "Bottom half"), /<w:ins /);
  bothWays(s, "Enter after a break");
  reopensSame(s);
});

test("a deleted paragraph mark before a paragraph that starts with its page break, or is only that: its words go before the break, an empty one just goes", () => {
  for (const [words, next] of [["Gone words", BR + run1("After break")], ["Kept words", BR]]) {
    const s = open(p(words === "Gone words" ? DEL(381, words) : run1(words), `<w:rPr><w:del ${REV(382)}/></w:rPr>`) + p(next) + p(run1("End words")));
    bothWays(s, words);
    s.dispatch(decision(s.state, true, {}, s.islands));
    reopensSame(s);
  }
});

test("words pasted into a paragraph before its page break with Track changes on: Reject all gives the paragraph back, its break in it", () => {
  const s = open(p(run1("Copy one")) + p(run1("Copy two")) + p(run1("Top half") + BR + run1("Bottom half")) + p(run1("After")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "one"), textPos(s, "two"))));
  s.paste(clipOf(s.state.selection.content(), s.where()), textPos(s, "half"));
  bothWays(s, "a paste into a piece");
  const back = s.state.apply(decision(s.state, false, {}, s.islands));
  assert.equal(back.doc.child(2).textContent, "Top halfBottom half", "the paragraph as it was");
  assert.ok(back.doc.child(2).content.content.some((n) => n.type.name === "island" && n.attrs.kind === "break"), "its break in it");
  // (and the file, rejected as Word rejects it: the one paragraph, its break in it)
  const xml = docXml(s), rejected = decideXml(bodyOf(xml), false);
  assert.match(paraXml(rejected, "Bottom half"), /Top[\s\S]*half<\/w:t><\/w:r><w:r><w:br w:type="page"\/><\/w:r><w:r><w:t[^>]*>Bottom half/);
});

test("two lists made here with a paragraph between them whose mark goes: still two lists, each its own numbering, both ways", () => {
  const s = open(p(run1("First list")) + p(run1("Between"), `<w:rPr><w:del ${REV(391)}/></w:rPr>`) + p(run1("Second list")) + p(run1("After")));
  for (const w of ["First list", "Second list"]) s.editor.chain().setTextSelection(textPos(s, w) + 1).toggleOrderedList().run();
  bothWays(s, "lists made here");
  const done = s.state.apply(decision(s.state, true, {}, s.islands));
  assert.match(listing(done), /First list #0:0 \| BetweenSecon #0:1/, "two numberings");
});

test("a paragraph with a pending inserted mark made a heading, then put in a list: its mark and its key stay", () => {
  const s = open(p(run1("Marked words"), `<w:rPr><w:ins ${REV(401, "Alice")}/></w:rPr>`) + p(run1("After")));
  const wid = s.state.doc.firstChild!.attrs.wid;
  s.editor.chain().setTextSelection(2).setNode("heading", { level: 1 }).run();
  s.track.on = true;
  s.editor.chain().setTextSelection(textPos(s, "Marked") + 1).toggleOrderedList().run();
  const n = s.state.doc.resolve(textPos(s, "Marked")).parent;
  assert.ok(listAt(s.state.doc.resolve(textPos(s, "Marked"))), "in the list (the edit is made, not stopped)");
  assert.equal(n.attrs.pIns?.author, "Alice");
  assert.equal(n.attrs.wid, wid);
  bothWays(s, "a heading put in a list");
});

test("a numbered paragraph in the code style opens as a list item's paragraph in the code style's look, never a code block in a list", () => {
  const s = open(p(run1("code words"), '<w:pStyle w:val="Code"/>' + NUM(1)) + p(run1("After")));
  const n = s.state.doc.resolve(textPos(s, "code words")).parent;
  assert.equal(n.type.name, "paragraph");
  assert.equal(n.attrs.codeStyle, true);
  reopensSame(s);
});

test("a copy that starts or ends inside a table's cell isn't pasted into a paragraph: a plain sentence says so", () => {
  const cell = (inner: string) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${inner}</w:tc>`;
  const s = open(p(run1("Before words")) + `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell(p(run1("Row one")))}</w:tr><w:tr>${cell(p(run1("Row two")))}</w:tr></w:tbl>` + p(run1("After words")));
  for (const [a, b] of [[textPos(s, "words"), textPos(s, "one")], [textPos(s, "two"), textPos(s, "After") + 3]]) {
    // (a range that opens into a cell, as a selection across a table's edge used to copy)
    const out = pasteOf(clipOf(s.state.doc.slice(a, b), s.where()), s.editor.schema, { ...s.where(), doc: s.state.doc, into: textPos(s, "Before") + 2 });
    assert.equal(out?.refused, ENDS_IN_TABLE);
    // (the selection across the edge copies whole rows now, as Word's does: rows.ts; those paste as a table)
    s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, a, b)));
    const rows = pasteOf(clipOf(s.state.selection.content(), s.where()), s.editor.schema, { ...s.where(), doc: s.state.doc, into: textPos(s, "Before") + 2 });
    assert.equal(rows?.refused, undefined, "whole rows paste");
    let tables = 0; rows!.slice.content.forEach((n) => { if (n.type.name === "table") tables++; });
    assert.equal(tables, 1, "as a table");
  }
});

test("rejecting a heading's style change while it's in a list makes it that heading again, out of the list, as the file opens", () => {
  const s = open(p(run1("Special words"), `<w:pStyle w:val="Heading1"/><w:pPrChange ${REV(411)}><w:pPr><w:pStyle w:val="SpecialHeading"/></w:pPr></w:pPrChange>`) + p(run1("After")));
  s.track.on = true;
  s.editor.chain().setTextSelection(textPos(s, "Special") + 1).toggleBulletList().run();
  assert.ok(listAt(s.state.doc.resolve(textPos(s, "Special"))), "in the list (the edit is made, not stopped)");
  bothWays(s, "a heading in a list");
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.equal(s.state.doc.firstChild!.type.name, "heading");
  reopensSame(s);
});
