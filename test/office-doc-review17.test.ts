// The review's eleventh round, and the classes behind it. A: a revision's old state is the whole original, never a
// summary (a section's earlier sectPr kept whole, a new section break the whole of the section it splits, a list's
// old numbering the list itself, a numbered paragraph's earlier pPr with its own indent), held by a property test:
// Reject, in the editor and after saving and opening again, gives back each paragraph's pPr and sectPr byte for
// byte. B: identity through copy, paste, split and join (every node kind that carries a revision gets a new id on
// copy, a table of contents too; a paste across paragraphs leaves the last part the mark it had). C: a decision acts
// on its own paragraph only (a level put back sets that paragraph's level, nothing else).
// Typing, pasting and deciding go through the editor's own plugins (a headless editor: office-doc-sequences.ts Session).
import { test } from "node:test";
import assert from "node:assert/strict";
import { TextSelection } from "@tiptap/pm/state";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { decideXml, decision } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { buildToc, insertBreak } from "../src/office/doc/doc-ops.ts";
import { changes, listAt } from "../src/office/doc/track.ts";
import { clipOf, pasteMark, pasteOf, PASTE_MARK } from "../src/office/doc/clipboard.ts";
import { Session } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const NUM = (id: number, lvl = 0) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr>`;
const STYLES = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>`;
const open = (body: string, bullets = true) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, bullets)));
const reopen = (s: Session) => new Session(writeDocx(s.model(), s.r.model.source!));
const docXml = (s: Session) => strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]);
const bodyOf = (xml: string) => xml.replace(/^[\s\S]*?<w:body>/, "").replace(/<w:sectPr\b(?:(?!<w:sectPr\b)[\s\S])*<\/w:body>[\s\S]*$/, "");
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const at = (s: Session, words: string) => s.editor.chain().setTextSelection(textPos(s, words) + 1);
/** The paragraph holding these words, as the file writes it. */
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(`>${words}<`)) ?? "";
const pPrOf = (para: string) => /<w:pPr>[\s\S]*?<\/w:pPr>|<w:pPr\/>/.exec(para)?.[0] ?? "";
const rejectAll = (s: Session) => s.dispatch(decision(s.state, false, {}, s.islands));

const A4 = `<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1300" w:bottom="1100" w:left="1700" w:header="600" w:footer="650" w:gutter="0"/>`;
const LETTER = `<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>`;

test("A section's earlier sectPr kept whole: a tracked Letter-to-A4 change saved as Word wrote it, and Reject brings Letter back", () => {
  const was = `<w:sectPr>${LETTER}<w:cols w:space="720"/></w:sectPr>`;
  const s = open(p(run1("First section"), `<w:sectPr>${A4}<w:cols w:space="720"/><w:sectPrChange ${REV(301)}>${was}</w:sectPrChange></w:sectPr>`) + p(run1("Second section")));
  assert.ok(docXml(s).includes(`<w:sectPrChange w:id="301" w:author="Lee Park" w:date="2026-10-01T09:00:00Z">${was}</w:sectPrChange>`), "saved unchanged: the earlier sectPr as Word wrote it, the page size and margins in it");
  assert.deepEqual(crossCheck(s.model(), s.editor.schema, false), [], "Reject all agrees both ways");
  rejectAll(s);
  const sect = /<w:sectPr>(?:(?!<\/w:sectPr>)[\s\S])*<\/w:sectPr>/.exec(paraXml(docXml(s), "First section"))![0];
  assert.match(sect, /<w:pgSz w:w="12240" w:h="15840"\/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"\/>/, "rejected: Letter again, its margins too");
  assert.doesNotMatch(sect, /sectPrChange/, "and no longer a change");
});

test("A new section break takes the whole of the section it splits, not the last section's", () => {
  const s = open(p(run1("Section one words")) + p(run1("Ends section one"), `<w:sectPr>${A4}<w:cols w:space="720"/></w:sectPr>`) + p(run1("Last section")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Section one words") + 3)));
  insertBreak(s.editor, "continuous", s.settings, () => assert.fail("the last section isn't touched"));
  s.dispatch(decision(s.state, true, {}, s.islands));
  const sect = /<w:sectPr>(?:(?!<\/w:sectPr>)[\s\S])*<\/w:sectPr>/.exec(paraXml(docXml(s), "Section one words"))![0];
  assert.match(sect, /<w:pgSz w:w="11906" w:h="16838"\/><w:pgMar w:top="1000" w:right="1300" w:bottom="1100" w:left="1700" w:header="600" w:footer="650" w:gutter="0"\/>/, "A4 with section one's own margins");
});

test("A list's old numbering is that list itself: two lists made here, both turned to bullets, keep two numberings", () => {
  const s = open(p(run1("First one")) + p(run1("First two")) + p(run1("Between")) + p(run1("Second one")) + p(run1("Second two")));
  for (const w of ["First one", "First two", "Second one", "Second two"]) at(s, w).toggleOrderedList().run();
  assert.deepEqual(["First one", "Second one"].map((w) => listAt(s.state.doc.resolve(textPos(s, w)))?.ordered), [true, true]);
  s.track.on = true;
  at(s, "First one").toggleBulletList().run();
  at(s, "Second one").toggleBulletList().run();
  const xml = docXml(s), old = (w: string) => /<w:pPrChange\b[^>]*>[\s\S]*?<w:numId w:val="(\d+)"\/>/.exec(paraXml(xml, w))?.[1];
  assert.ok(old("First one") && old("Second one"), "each remembers its numbering");
  assert.equal(old("First one"), old("First two"), "one list: one numbering");
  assert.notEqual(old("First one"), old("Second one"), "two lists: two numberings (Reject in Word doesn't number the second on from the first)");
});

test("A numbered paragraph's own indent is kept in its old state: turned to bullets, Reject after saving gives its pPr back byte for byte", () => {
  const pPr = `<w:pPr>${NUM(1)}<w:ind w:left="1440" w:hanging="360"/></w:pPr>`;
  const s = open(`<w:p>${pPr}${run1("Indented item")}</w:p>` + p(run1("After")));
  s.track.on = true;
  at(s, "Indented item").toggleBulletList().run();
  assert.ok(paraXml(docXml(s), "Indented item").includes(`<w:pPrChange w:id="`) && paraXml(docXml(s), "Indented item").includes(`${NUM(1)}<w:ind w:left="1440" w:hanging="360"/></w:pPr></w:pPrChange>`), "the earlier pPr whole, its indent in it");
  const back = reopen(s);
  rejectAll(back);
  assert.equal(pPrOf(paraXml(docXml(back), "Indented item")), pPr, "rejected after saving: the pPr as it was");
});

test("A paste across paragraphs leaves the last part the mark it had, its own revision with it", () => {
  const fmt = (id: number, who: string) => `<w:rPr><w:b/><w:rPrChange ${REV(id, who)}><w:rPr/></w:rPrChange></w:rPr>`;
  const s = open(p(run1("AB"), fmt(311, "Alice")) + p(run1("CD"), fmt(312, "Bob")) + p(run1("X")) + p(run1("Y")));
  // copied: "X" then "Y", two paragraphs; pasted over "B¶C" (the selection replaced, as the editor's paste does)
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "X"), textPos(s, "Y") + 1)));
  const clip = clipOf(s.state.selection.content(), s.where());
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "AB") + 1, textPos(s, "CD") + 1)));
  const out = pasteOf(clip, s.editor.schema, { ...s.where(), doc: s.state.doc, into: s.state.selection.from })!;
  s.dispatch(s.state.tr.setMeta(PASTE_MARK, pasteMark(out.slice)).replaceSelection(out.slice).setMeta("paste", true).setMeta("uiEvent", "paste"));
  const pm = (w: string) => { let a: { author?: string } | null | undefined; s.state.doc.descendants((n) => { if (a === undefined && n.isTextblock && n.textContent === w) a = n.attrs.pMark; return a === undefined; }); return a; };
  assert.equal(pm("YD")?.author, "Bob", "the last part ends in CD's mark, Bob's change with it");
  assert.equal(pm("AX") ?? null, null, "the first part ends in the pasted paragraph's mark: AB's went with the words pasted over");
});

test("A second copy of an inserted table of contents is its own change: rejecting one leaves the other", () => {
  const s = open(p(run1("Heading one"), `<w:pStyle w:val="Heading1"/>`) + p(run1("Text")) + p(run1("Here")));
  s.track.on = true;
  s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Text"))));
  buildToc(s.editor, null, s.islands, [], s.tag);
  let tocAt = -1; s.state.doc.descendants((n, pos) => { if (n.type.name === "toc") tocAt = pos; return tocAt < 0; });
  const clip = clipOf(s.state.doc.slice(tocAt, tocAt + 1), s.where());
  s.paste(clip, textPos(s, "Here"));
  const ids = changes(s.state.doc).filter((c) => s.state.doc.nodeAt(c.from)?.type.name === "toc").map((c) => c.id);
  assert.equal(ids.length, 2, "two tables of contents, each a change");
  assert.notEqual(ids[0], ids[1], "under two ids");
  s.dispatch(decision(s.state, false, { ids: [ids[1]] }, s.islands));
  let left = 0; s.state.doc.descendants((n) => { if (n.type.name === "toc") left++; return true; });
  assert.equal(left, 1, "the other stays");
});

test("A decision acts on its own paragraph only: a parent's level put back leaves an accepted child where it is, in a table cell too", () => {
  for (const inCell of [false, true]) {
    const items = p(run1("First"), NUM(2)) + p(run1("Parent"), NUM(2)) + p(run1("Child"), NUM(2, 1));
    const body = inCell ? `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${items}</w:tc></w:tr></w:tbl>${p(run1("After"))}` : items;
    const s = open(body), where = inCell ? "cell" : "text";
    const lv = (w: string) => listAt(s.state.doc.resolve(textPos(s, w)))?.level;
    s.track.on = true;
    at(s, "Parent").sinkListItem("listItem").run(); // (the parent a level in, its child with it)
    assert.deepEqual([lv("Parent"), lv("Child")], [1, 2], `${where}: both went in`);
    const change = (w: string) => changes(s.state.doc).find((c) => c.kind === "pChange" && s.state.doc.nodeAt(c.from)?.textContent === w);
    assert.ok(change("Parent") && change("Child"), `${where}: each recorded`);
    s.dispatch(decision(s.state, true, { ids: [change("Child")!.id] }, s.islands));
    s.dispatch(decision(s.state, false, { ids: [change("Parent")!.id] }, s.islands));
    assert.equal(lv("Parent"), 0, `${where}: the parent's level back`);
    assert.equal(lv("Child"), 2, `${where}: the accepted child stays where it was put, not taken out with the parent`);
  }
});

test("Property: every tracked change rejected gives back each paragraph's pPr and sectPr byte for byte, in the editor and after saving and opening again", () => {
  const paras = [
    ["Numbered with its own indent", `<w:pPr>${NUM(1)}<w:ind w:left="1440" w:hanging="360"/></w:pPr>`],
    ["A bullet", `<w:pPr>${NUM(2)}</w:pPr>`],
    ["Level two", `<w:pPr>${NUM(1, 1)}</w:pPr>`],
    ["Centred words", `<w:pPr><w:jc w:val="center"/></w:pPr>`],
    ["Plain words", ""],
    ["Spaced words", `<w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>`],
    ["A heading", `<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>`],
  ] as const;
  const body = paras.map(([w, pPr]) => `<w:p>${pPr}${run1(w)}</w:p>`).join("") + `<w:p><w:pPr><w:sectPr>${A4}<w:cols w:space="720"/></w:sectPr></w:pPr>${run1("Ends a section")}</w:p>` + p(run1("Last"));
  const edits: [string, (s: Session) => unknown][] = [
    ["to bullets", (s) => at(s, "Numbered with its own indent").toggleBulletList().run()],
    ["list off", (s) => at(s, "A bullet").toggleBulletList().run()],
    ["a level out", (s) => at(s, "Level two").liftListItem("listItem").run()],
    ["list on", (s) => at(s, "Plain words").toggleOrderedList().run()],
    ["aligned", (s) => at(s, "Centred words").setPara({ textAlign: "right" }).run()],
    ["made a heading", (s) => at(s, "Spaced words").setHeading({ level: 2 }).run()],
    ["made a paragraph", (s) => at(s, "A heading").setParagraph().run()],
    ["section start", (s) => { s.dispatch(s.state.tr.setSelection(TextSelection.create(s.state.doc, textPos(s, "Plain words")))); insertBreak(s.editor, "continuous", s.settings, () => {}); }],
  ];
  const original = open(body), orig = docXml(original);
  const words = [...paras.map(([w]) => w), "Ends a section"];
  for (const [what, edit] of edits) {
    const s = open(body);
    s.track.on = true;
    edit(s);
    assert.equal(s.refusals, 0, `${what}: recorded`);
    for (const [where, t] of [["in the editor", s], ["saved and opened again", reopen(s)]] as const) {
      rejectAll(t);
      const xml = docXml(t);
      for (const w of words) assert.equal(pPrOf(paraXml(xml, w)), pPrOf(paraXml(orig, w)), `${what}, ${where}: "${w}" as it was`);
    }
    // and in the saved file's own XML, as Word would reject it
    const back = decideXml(bodyOf(docXml(s)), false);
    for (const w of words) assert.equal(pPrOf(paraXml(back, w)), pPrOf(paraXml(orig, w)), `${what}, in the XML: "${w}" as it was`);
  }
});
