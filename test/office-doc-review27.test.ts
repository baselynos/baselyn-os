// The review's twenty-first round, both the wrapper the editor holds a quote or a list in against the paragraph Word
// has. 1: rejecting a change from Normal to Quote takes the paragraph out of its quote, and one from Quote to Normal
// puts it back in one, in the same step the earlier pPr comes back, so the writer writes the style that came back.
// 2: bullets taken off an item take the paragraphs that go on under it out of the list with it, as the unnumbered
// paragraphs they are, their indent kept, never handed to the next item, with no change of theirs recorded (their pPr
// is as it was); 3: at a second level too, where the outer item's own paragraph after it goes out as well, as the file
// reads it after an unnumbered paragraph.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { writeDocx } from "../src/office/doc/docx-write.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { decision } from "../src/office/doc/stories.ts";
import { crossCheck } from "../src/office/doc/crosscheck.ts";
import { changes } from "../src/office/doc/track.ts";
import type { PNode } from "../src/office/doc/model.ts";
import { Session, shape } from "./office-doc-sequences.ts";
import { fileFor, zipOf } from "./office-doc-oracle.ts";

const REV = (id: number, who = "Lee Park") => `w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z"`;
const run1 = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const p = (inner: string, pPr = "") => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${inner}</w:p>`;
const QUOTE = '<w:pStyle w:val="Quote"/>', NUM = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr>';
const STYLES = `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/></w:style>`;
const open = (body: string) => new Session(zipOf(fileFor((k) => (k.story === "body" ? body : p(run1(`In ${k.story}`))), STYLES, true)));
const docXml = (s: Session) => strFromU8(unzipSync(writeDocx(s.model(), s.r.model.source!))["word/document.xml"]);
const paraXml = (xml: string, words: string) => (xml.match(/<w:p\b(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/g) ?? []).find((x) => x.includes(words)) ?? "";
const textPos = (s: Session, words: string) => { let at = -1; s.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text!.includes(words)) at = pos + n.text!.indexOf(words); return at < 0; }); assert.ok(at >= 0, words); return at; };
const reopensSame = (s: Session) => {
  const back = importDocx(writeDocx(s.model(), s.r.model.source!)).model;
  assert.equal(JSON.stringify(shape(s.editor.schema.nodeFromJSON(back.doc).toJSON() as PNode, back.settings)), JSON.stringify(shape(s.editor.getJSON() as PNode, s.settings)), "opens as the editor holds it");
};
const bothWays = (s: Session, what: string) => { for (const accept of [true, false]) assert.deepEqual(crossCheck(s.model(), s.editor.schema, accept), [], `${what}: ${accept ? "Accept" : "Reject"} all agrees both ways`); };
const quoted = (s: Session, words: string) => { const $p = s.state.doc.resolve(textPos(s, words)); for (let d = $p.depth - 1; d > 0; d--) if ($p.node(d).type.name === "blockquote") return true; return false; };

test("1: Normal made Quote, rejected: out of the quote and written Normal; Quote made Normal, rejected: back in a quote and written Quote", () => {
  const s = open(p(run1("Was normal"), `${QUOTE}<w:pPrChange ${REV(1001)}><w:pPr/></w:pPrChange>`) + p(run1("After")));
  assert.equal(quoted(s, "Was normal"), true, "a quote now");
  bothWays(s, "Normal to Quote");
  s.dispatch(decision(s.state, false, {}, s.islands));
  assert.equal(quoted(s, "Was normal"), false, "Reject: out of the quote");
  assert.match(paraXml(docXml(s), "Was normal"), /^<w:p>(<w:pPr\/>)?<w:r>/, "written as the Normal it was, its earlier pPr exactly");
  reopensSame(s);
  const t = open(p(run1("Was quoted"), `<w:pPrChange ${REV(1002)}><w:pPr>${QUOTE}</w:pPr></w:pPrChange>`) + p(run1("After")));
  assert.equal(quoted(t, "Was quoted"), false, "Normal now");
  bothWays(t, "Quote to Normal");
  t.dispatch(decision(t.state, false, {}, t.islands));
  assert.equal(quoted(t, "Was quoted"), true, "Reject: back in a quote");
  assert.match(paraXml(docXml(t), "Was quoted"), /^<w:p><w:pPr><w:pStyle w:val="Quote"\/><\/w:pPr><w:r>/, "written in Quote, its earlier pPr exactly");
  reopensSame(t);
});

test("2: bullets off an item take the paragraph that goes on under it out with it, unnumbered, its indent kept, the next item as it was", () => {
  for (const track of [false, true]) {
    const cont = p(run1("Continuation"), '<w:ind w:left="720"/>');
    const s = open(p(run1("Item A"), NUM) + cont + p(run1("Item B"), NUM) + p(run1("After")));
    const contAt = s.state.doc.resolve(textPos(s, "Continuation"));
    assert.equal(contAt.node(contAt.depth - 1).type.name, "listItem", "read as A's item's next paragraph");
    s.track.on = track;
    s.editor.chain().setTextSelection(textPos(s, "Item A") + 1).paraKind("bullet").run();
    const $a = s.state.doc.resolve(textPos(s, "Item A")), $c = s.state.doc.resolve(textPos(s, "Continuation")), $b = s.state.doc.resolve(textPos(s, "Item B"));
    assert.equal($a.node($a.depth - 1).type.name, "doc", `${track ? "tracked" : "untracked"}: A out of the list`);
    assert.equal($c.node($c.depth - 1).type.name, "doc", "the continuation out with it");
    assert.equal($c.parent.attrs.indentLeft, 36, "its indent kept");
    assert.equal($b.node($b.depth - 1).type.name, "listItem", "B still an item");
    let firstOfB = ""; s.state.doc.descendants((n) => { if (n.type.name === "listItem" && !firstOfB) firstOfB = n.firstChild!.textContent; return true; });
    assert.equal(firstOfB, "Item B", "the continuation never B's");
    if (track) {
      assert.ok(!changes(s.state.doc).some((c) => c.kind === "pChange" && c.from === $c.before()), "no change of the continuation's");
      bothWays(s, "bullets off");
    }
    assert.match(paraXml(docXml(s), "Continuation"), /^<w:p><w:pPr><w:ind w:left="720"\/><\/w:pPr><w:r>/, "the continuation's pPr written back as it was");
    reopensSame(s);
    if (track) {
      // Reject all: A numbered again, the continuation its item's next paragraph again, B the list's next item
      s.dispatch(decision(s.state, false, {}, s.islands));
      const $r = s.state.doc.resolve(textPos(s, "Continuation"));
      assert.equal($r.node($r.depth - 1).type.name, "listItem", "Reject all: under A's number again");
      assert.equal($r.node($r.depth - 1).firstChild!.textContent, "Item A");
      assert.equal(s.state.doc.firstChild!.type.name, "bulletList");
      assert.equal(s.state.doc.firstChild!.childCount, 2, "one list, A and B");
      reopensSame(s);
    }
  }
});

test("3: bullets off a second-level item take its own paragraph under it and the outer item's after it out as they are, the outer items numbered as they were", () => {
  const NUM1 = '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr>';
  for (const track of [false, true]) {
    const s = open(p(run1("Outer X"), NUM) + p(run1("Inner A"), NUM1) + p(run1("Under A"), '<w:ind w:left="1440"/>') + p(run1("Under X"), '<w:ind w:left="720"/>') + p(run1("Outer B"), NUM) + p(run1("After")));
    const up = (w: string) => { const $w = s.state.doc.resolve(textPos(s, w)); const out: string[] = []; for (let d = 1; d < $w.depth; d++) out.push(`${$w.node(d).type.name}${$w.node(d).type.name === "listItem" ? $w.index(d) : ""}`); return out.join(">"); };
    const was = ["Outer X", "Inner A", "Under A", "Under X", "Outer B"].map(up);
    assert.deepEqual(was, ["bulletList>listItem0", "bulletList>listItem1>bulletList>listItem0", "bulletList>listItem1>bulletList>listItem1", "bulletList>listItem2", "bulletList>listItem0"], "read as the file has it");
    s.track.on = track;
    s.editor.chain().setTextSelection(textPos(s, "Inner A") + 1).paraKind("bullet").run();
    const what = track ? "tracked" : "untracked";
    assert.equal(up("Inner A"), "", `${what}: A out of every list`);
    for (const [w, left] of [["Under A", 72], ["Under X", 36]] as const) {
      assert.equal(up(w), "", `${what}: ${w} out of the list after A, as the file reads it`);
      assert.equal(s.state.doc.resolve(textPos(s, w)).parent.attrs.indentLeft, left, `${what}: ${w} lined up where it was`);
      assert.match(paraXml(docXml(s), w), new RegExp(`^<w:p><w:pPr><w:ind w:left="${left * 20}"/></w:pPr><w:r>`), `${what}: ${w}'s pPr written back as it was`);
    }
    assert.equal(up("Outer X"), "bulletList>listItem0");
    assert.equal(up("Outer B"), "bulletList>listItem0", "B still numbered");
    if (track) {
      for (const w of ["Under A", "Under X"]) assert.ok(!changes(s.state.doc).some((c) => c.kind === "pChange" && c.from === s.state.doc.resolve(textPos(s, w)).before()), `no change of ${w}'s`);
      bothWays(s, "bullets off a second-level item");
    }
    reopensSame(s);
    if (track) {
      s.dispatch(decision(s.state, false, {}, s.islands));
      assert.deepEqual(["Outer X", "Inner A", "Under A", "Under X", "Outer B"].map(up), was, "Reject all: as it was");
      reopensSame(s);
    }
  }
});
