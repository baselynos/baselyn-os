// Recorded as Word records them, so fewer edits are stopped while Track changes is on: a list turned on or off, made
// another kind, a level in or out, or a paragraph going on under the number before it (w:pPrChange carrying the old
// numPr, §17.13.5.29; Reject puts the old numbering and level back); a section's layout changed (w:sectPrChange,
// §17.13.5.32); a table of contents put in (its field's words and paragraph marks inserted); and a helper's words put
// in at the start of a list item: new list items, as Word's Enter there makes them.
// Typing, pasting and deciding go through the editor's own plugins (a headless editor: office-doc-sequences.ts Session).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decideXml, decision } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { buildToc } from "../src/office/doc/doc-ops.ts";
import { changes, decide, listAt } from "../src/office/doc/track.ts";
import { insertBreak, LAST_START } from "../src/office/doc/doc-ops.ts";
import { insertAs } from "../src/office/doc/helper-edit.ts";
import { getSchema } from "@tiptap/core";
import { docExtensions } from "../src/office/doc/extensions.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const STYLES = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>`;
const open = (body: string, styles = STYLES, bullets = false) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), styles, bullets)));
const save = (s: Session) => unzipSync(writeDocx(s.model(), s.r.model.source!));
const docXml = (s: Session) => strFromU8(save(s)["word/document.xml"]);
const bodyOf = (xml: string) => xml.replace(/^[\s\S]*?<w:body>/, "").replace(/<w:sectPr\b(?:(?!<w:sectPr\b)[\s\S])*<\/w:body>[\s\S]*$/, ""); // (less the body's own sectPr)
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const nodesOf = (s: Session, type: string) => { const out: { node: import("@tiptap/pm/model").Node; pos: number }[] = []; s.state.doc.descendants((n, pos) => { if (n.type.name === type) out.push({ node: n, pos }); return true; }); return out; };

test("a table of contents put in while Track changes is on: its words and paragraph marks inserted, as Word marks them", () => {
  const s = open(p(run1("Before")) + p(run1("Heading one"), `<w:pStyle w:val="Heading1"/>`) + p(run1("After")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "After"))));
  buildToc(s.editor, null, s.islands, [], s.tag);
  assert.equal(s.refusals, 0, "not stopped");
  const [toc] = nodesOf(s, "toc");
  assert.ok(toc, "put in");
  assert.equal(toc.node.attrs.ins?.author, "Owner", "inserted, by whoever put it in");
  assert.deepEqual(changes(s.state.doc).filter((c) => c.from === toc.pos).map((c) => c.kind), ["insertion"], "one change in the review list");
  // written: every run of its field inside an insertion, every paragraph mark of it inserted (Word's own form)
  const xml = docXml(s), sdt = /<w:sdtContent>([\s\S]*?)<\/w:sdtContent>/.exec(xml)![1];
  for (const para of sdt.match(/<w:p>[\s\S]*?<\/w:p>/g)!) {
    assert.match(para, /<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<w:rPr><w:ins w:id="\d+" w:author="Owner"/, "its paragraph mark inserted");
    assert.equal(para.replace(/<w:ins\b[^>]*>[\s\S]*?<\/w:ins>/g, "").match(/<w:r>/g), null, "no run outside an insertion");
  }
  assert.doesNotMatch(sdt, /<w:ins\b[^>]*>(?:(?!<\/w:ins>)[\s\S])*<w:hyperlink/, "an insertion holds runs only: inside the link, not round it");
  // Reject all in the XML: the text as it was (Word's answer for such a table: test/office-doc-oracle.ts toc-inserted)
  assert.doesNotMatch(decideXml(bodyOf(xml), false), /Table of Contents|Heading one<\/w:t><\/w:r><w:r><w:tab/, "rejected: no table of contents left");
  assert.match(decideXml(bodyOf(xml), true), /docPartGallery w:val="Table of Contents"/, "accepted: it stays");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), [], "Accept all agrees both ways");
  // decided in the editor: rejected, gone; accepted, an ordinary table of contents
  const rejected = s.state.apply(decide(s.state, false)).doc;
  assert.equal(nodesOf({ state: { doc: rejected } } as unknown as Session, "toc").length, 0, "rejected: gone");
  const accepted = s.state.apply(decide(s.state, true)).doc;
  const kept = nodesOf({ state: { doc: accepted } } as unknown as Session, "toc");
  assert.equal(kept.length, 1); assert.equal(kept[0].node.attrs.ins, null, "accepted: no longer a change");
  // opened again: still a change to decide (kept as Word wrote it), and Reject takes it out there too
  const back = new Session(writeDocx(s.model(), s.r.model.source!));
  assert.ok(nodesOf(back, "toc").length === 1);
  back.dispatch(decision(back.state, false, {}, back.islands));
  assert.equal(nodesOf(back, "toc").length, 0, "rejected after opening again: gone");
  assert.ok(importDocx(writeDocx(back.model(), back.r.model.source!)).model.doc.content!.every((b) => b.type !== "toc"), "and saved so");
});

// ── lists ──
const NUM = (id: number, lvl = 0) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr>`;
/** Each paragraph of the text: its words, and where it is in the lists (level, kind, the item's first paragraph or not). */
function lists(doc: import("@tiptap/pm/model").Node) {
  const out: string[] = [];
  doc.descendants((n, pos) => { if (n.isTextblock) { const l = listAt(doc.resolve(pos + 1)); if (n.textContent && !/^(Box|Notes|End)/.test(n.textContent)) out.push(`${n.textContent}${l ? ` ${l.ordered ? "#" : "•"}${l.level}${l.first ? "" : " under"}` : ""}`); return false; } return true; });
  return out;
}
const schema = getSchema(docExtensions());
/** The saved file with every change rejected in its own XML (as Word would), opened again. */
function xmlRejected(s: Session) {
  const files = save(s), xml = strFromU8(files["word/document.xml"]), body = bodyOf(xml);
  const out: Record<string, Uint8Array> = { ...files, "word/document.xml": strToU8(xml.replace(body, decideXml(body, false))) };
  return schema.nodeFromJSON(importDocx(zipSync(out)).model.doc);
}
/** Track changes on, an edit made, then: recorded (not stopped), and Reject all, in the editor and in the saved file's
 *  XML alike, puts every paragraph back where it was in the lists. */
function tracked(what: string, s: Session, edit: () => void) {
  const was = lists(s.state.doc);
  s.track.on = true;
  edit();
  assert.equal(s.refusals, 0, `${what}: not stopped`);
  assert.notDeepEqual(lists(s.state.doc), was, `${what}: the edit went in`);
  assert.ok(changes(s.state.doc).some((c) => c.kind === "pChange"), `${what}: a paragraph change records it`);
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], `${what}: Reject all agrees both ways`);
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), [], `${what}: Accept all agrees both ways`);
  assert.deepEqual(lists(s.state.apply(decision(s.state, false, {}, s.islands)).doc), was, `${what}: rejected in the editor, back where it was`);
  assert.deepEqual(lists(xmlRejected(s)), was, `${what}: rejected in the file's XML, back where it was`);
}
const at = (s: Session, words: string) => s.editor.chain().setTextSelection(textPos(s, words) + 1);

test("a list put on, taken off, made another kind, a level in or out: each recorded as Word records it, and rejected back", () => {
  const body = p(run1("Item one"), NUM(1)) + p(run1("Item two"), NUM(1)) + p(run1("Deeper"), NUM(1, 1)) + p(run1("Plain words"));
  const edits: [string, (s: Session) => unknown][] = [
    ["put on", (s) => at(s, "Plain words").toggleBulletList().run()],
    ["taken off", (s) => at(s, "Item one").toggleOrderedList().run()],
    ["made bullets", (s) => at(s, "Item one").toggleBulletList().run()],
    ["a level in", (s) => at(s, "Item two").sinkListItem("listItem").run()],
    ["a level out", (s) => at(s, "Deeper").liftListItem("listItem").run()],
  ];
  for (const [what, edit] of edits) { const s = open(body, STYLES, true); tracked(what, s, () => edit(s)); }
  // the change remembers where the paragraph was: its level, its kind, its numbering, first in its item
  const s = open(body, STYLES, true);
  s.track.on = true;
  at(s, "Plain words").toggleBulletList().run();
  const pc = changes(s.state.doc).find((c) => c.kind === "pChange")!;
  assert.deepEqual(s.state.doc.nodeAt(pc.from)!.attrs.pChange.before.list, null, "out of every list before");
  assert.match(docXml(s), /<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="\d+"\/><\/w:numPr><w:pPrChange w:id="\d+" w:author="Owner" w:date="[^"]+"><w:pPr\/><\/w:pPrChange><\/w:pPr><w:r><w:t[^>]*>Plain words/, "Word's own form: the earlier pPr, with no numbering");
});

test("one paragraph of a list made another kind decided alone: just that paragraph goes back, the list split round it", () => {
  // (Word's file: both made numbered from bullets, each with its own paragraph change; the oracle's list-kind)
  const was = (id: number) => `<w:pPrChange w:id="${id}" w:author="Lee Park" w:date="2026-10-01T09:00:00Z"><w:pPr>${NUM(2)}</w:pPr></w:pPrChange>`;
  const s = open(p(run1("First"), NUM(1) + was(301)) + p(run1("Second"), NUM(1) + was(302)) + p(run1("Third"), NUM(1) + was(303)), STYLES, true);
  assert.deepEqual(lists(s.state.doc), ["First #0", "Second #0", "Third #0"]);
  const which = { ids: ["302"] };
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false, which), [], "the middle one rejected: the same both ways");
  s.dispatch(decision(s.state, false, which, s.islands));
  assert.deepEqual(lists(s.state.doc), ["First #0", "Second •0", "Third #0"], "only it is a bullet again");
  assert.deepEqual(lists(schema.nodeFromJSON(importDocx(writeDocx(s.model(), s.r.model.source!)).model.doc)), ["First #0", "Second •0", "Third #0"], "and saved so");
});

test("a list item paragraph takes its indent and spacing from the list, as the file opens it", () => {
  const s = open(p(run1("Set apart"), `<w:spacing w:before="360"/><w:ind w:left="720"/>`));
  at(s, "Set apart").toggleBulletList().run();
  const para = s.state.doc.nodeAt(textPos(s, "Set apart") - 1)!;
  assert.deepEqual([para.attrs.indentLeft, para.attrs.spaceBefore], [null, null], "its own went");
  assert.deepEqual(lists(schema.nodeFromJSON(importDocx(writeDocx(s.model(), s.r.model.source!)).model.doc)), ["Set apart •0"]);
});

test("a list put in an item of a list of its kind (Tab) takes that list's numbering a level down", () => {
  const s = open(p(run1("One"), NUM(1)) + p(run1("Two"), NUM(1)));
  at(s, "Two").sinkListItem("listItem").run();
  let nested: import("@tiptap/pm/model").Node | null = null;
  s.state.doc.descendants((n, pos) => { if (n.type.name === "orderedList" && pos > 0) nested ??= n; return true; });
  assert.equal(nested!.attrs.numId, "1", "the list round it's numbering");
  assert.match(docXml(s), /<w:ilvl w:val="1"\/><w:numId w:val="1"\/>[\s\S]*?Two/, "written as Word writes a Tab: the same numbering, level 2");
});

test("a level a list's numbering doesn't define isn't written in it: a new numbering of its kind", () => {
  // (the file's numbering defines levels 1-3 only: a fourth level of it would open as bullets)
  const s = open(p(run1("L0"), NUM(1)) + p(run1("L1"), NUM(1, 1)) + p(run1("L2"), NUM(1, 2)) + p(run1("L3 here")));
  at(s, "L3 here").toggleOrderedList().run();
  for (let i = 0; i < 3; i++) at(s, "L3 here").sinkListItem("listItem").run();
  assert.deepEqual(lists(s.state.doc).slice(-1), ["L3 here #3"]);
  assert.deepEqual(lists(schema.nodeFromJSON(importDocx(writeDocx(s.model(), s.r.model.source!)).model.doc)).slice(-1), ["L3 here #3"], "opens numbered, not as bullets");
});

// ── sections ──
const SECT = (type?: string) => `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ""}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>`;

test("a section break put in while Track changes is on: an inserted paragraph mark holding the layout, as Word puts it in", () => {
  const s = open(p(run1("First words")) + p(run1("Ends a section"), SECT()) + p(run1("Next section")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "First words") + 3)));
  insertBreak(s.editor, "continuous", s.settings, () => assert.fail("the last section isn't changed"));
  assert.equal(s.refusals, 0, "not stopped");
  const kinds = changes(s.state.doc).map((c) => c.kind);
  assert.ok(kinds.includes("pIns") && kinds.includes("pSect"), `the new mark inserted, the next section's start a section change (${kinds})`);
  const xml = docXml(s);
  assert.match(xml, /<w:rPr><w:ins w:id="\d+" w:author="Owner" w:date="[^"]+"\/><\/w:rPr><w:sectPr>[\s\S]*?<\/w:sectPr><\/w:pPr><w:r><w:t[^>]*>First words/, "the words end in an inserted mark holding the section");
  assert.match(xml, /<w:sectPr><w:type w:val="continuous"\/>[\s\S]*?<w:sectPrChange w:id="\d+" w:author="Owner" w:date="[^"]+"><w:sectPr>(?:(?!<w:type)[\s\S])*?<\/w:sectPr><\/w:sectPrChange><\/w:sectPr>/, "the next section starts the new way, its earlier start kept");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, true), [], "Accept all agrees both ways");
  const back = decideXml(bodyOf(xml), false);
  assert.equal((back.match(/<w:sectPr>/g) ?? []).length, 1, "rejected in the XML: one section break, as before");
  assert.doesNotMatch(back, /continuous/, "and it starts as it did");
  const ed = s.state.apply(decision(s.state, false, {}, s.islands)).doc;
  const sects: unknown[] = []; ed.descendants((n) => { if (n.attrs.sect) sects.push(n.attrs.sect.type); return !n.isTextblock; });
  assert.deepEqual(sects, ["nextPage"], "rejected in the editor: the same");
});

test("a section break that would start the last section another way while Track changes is on: stopped, nothing changed", () => {
  const s = open(p(run1("Only words")) + p(run1("More")));
  s.track.on = true;
  const before = s.state.doc;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Only words"))));
  insertBreak(s.editor, "continuous", s.settings, () => assert.fail("not changed"));
  assert.equal(s.refusals, 1, "stopped, the owner told why");
  assert.match(LAST_START, /^Track changes can't record a new start for the document's last section, so nothing was changed\./);
  assert.ok(s.state.doc.eq(before), "nothing changed");
  insertBreak(s.editor, "nextPage", s.settings, () => {});
  assert.ok(changes(s.state.doc).some((c) => c.kind === "pIns"), "the kind it already starts with goes in, tracked");
});

// ── a split at a page break ──
test("Enter just before a page break while Track changes is on: one new mark, inserted, the break starting the next paragraph", () => {
  const s = open(p(run1("Above") + `<w:r><w:br w:type="page"/></w:r>` + run1("Below")));
  s.track.on = true;
  const end = textPos(s, "Above") + "Above".length;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, end)));
  s.editor.commands.splitBlock();
  assert.equal(s.refusals, 0);
  const xml = docXml(s), body = bodyOf(xml);
  assert.equal((body.match(/<w:ins w:id/g) ?? []).length, 1, "the new mark inserted, as Word marks Enter");
  assert.match(body, /<w:p><w:pPr><w:rPr><w:ins [^>]*\/><\/w:rPr><\/w:pPr><w:r><w:t[^>]*>Above<\/w:t><\/w:r><\/w:p><w:p><w:r><w:br w:type="page"\/><\/w:r><w:r><w:t[^>]*>Below/, "the break starts the next paragraph");
  assert.match(decideXml(body, false), /<w:p><w:r><w:t[^>]*>Above<\/w:t><\/w:r><w:r><w:br w:type="page"\/><\/w:r><w:r><w:t[^>]*>Below<\/w:t><\/w:r><\/w:p>/, "rejected: one paragraph again, the break in it");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), []);
});

// ── a helper's words at the start of a list item ──
test("a helper's lines put in a list item's numbered paragraph: each line after the first a numbered item of its own", () => {
  const s = open(p(run1("Existing item"), NUM(1)) + p(run1("After")));
  insertAs(() => s.state, s.dispatch, textPos(s, "Existing item"), "New one.\n\nNew two.", "Codex");
  assert.deepEqual(lists(s.state.doc), ["New one. #0", "New two.Existing item #0", "After"], "Enter's items, as Word makes them");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  assert.deepEqual(lists(s.state.apply(decision(s.state, false, {}, s.islands)).doc), ["Existing item #0", "After"], "rejected: as it was");
  assert.deepEqual(lists(xmlRejected(s)), ["Existing item #0", "After"], "rejected in the XML: as it was");
});
