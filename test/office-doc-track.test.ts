// Tracked changes (track.ts and the writer): Word's revisions read as marks and paragraph attributes; accept / reject
// one, all, or one author's, giving the text Word gives; the Track Changes switch recording the user's own typing,
// deleting, splitting and formatting with this OS's owner name; and all of it written back as Word's own markup
// (§17.13.5), with settings' trackRevisions kept or switched. The editor's state machinery runs here without a DOM.
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { authors, changes, decide, trackPlugin } from "../src/office/doc/track.ts";
import { OWNER } from "../src/lib/instance.ts";
import type { PNode } from "../src/office/doc/model.ts";

const schema = realEditor().schema;
const fixture = () => new Uint8Array(readFileSync(new URL("./fixtures/office/doc/word-revisions.docx", import.meta.url)));
const paras = (doc: { content?: PNode[] } | PNode) => (doc.content ?? []).map((p) => (p.content ?? []).map((n) => n.text ?? (n.type === "island" ? n.attrs?.text : "")).join(""));
const visible = (doc: PNode, keep: "insertion" | "deletion") => (doc.content ?? []).map((p) => (p.content ?? []).filter((n) => !n.marks?.some((m) => m.type === (keep === "insertion" ? "deletion" : "insertion"))).map((n) => n.text ?? "").join(""));
const docXml = async (model: any) => strFromU8(unzipSync(await exportDocx(model))["word/document.xml"]);
const stateOf = (doc: PNode, on = false) => realState(doc, { author: () => OWNER, on: () => on });

test("Word's revisions read as marks: insertions, deletions, a format change, an inserted paragraph mark, a paragraph change", () => {
  const r = importDocx(fixture());
  assert.equal(r.model.track, true, "Track Changes was on in the file");
  const st = stateOf(r.model.doc);
  const list = changes(st.doc).map((c) => [c.kind, c.author, st.doc.textBetween(c.from, c.to, "¶")]);
  assert.deepEqual(list, [
    ["pChange", "Sam Reviewer", "Revision log"],
    ["insertion", "Sam Reviewer", "always "],
    ["pMark", "Sam Reviewer", "This paragraph will be partly deleted by the reviewer."], // its mark's formatting (Word's rPrChange in the mark)
    ["deletion", "Sam Reviewer", "ph will be partly d"],
    ["pIns", "Sam Reviewer", "A whole new paragraph from the reviewer."],
    ["insertion", "Sam Reviewer", "A whole new paragraph from the reviewer."],
    ["formatChange", "Sam Reviewer", "Formattin"],
  ]);
  assert.deepEqual(authors(st.doc), ["Sam Reviewer"]);
  const fc = r.model.doc.content![4].content![0].marks!.find((m) => m.type === "formatChange") as any;
  assert.deepEqual([fc.attrs.xml, fc.attrs.before], ["<w:rPr/>", []], "the bold is new: before it, nothing");
  assert.deepEqual(r.model.doc.content![0].attrs!.pChange.before, { level0: 0, code0: false, quote0: false }, "the paragraph had no alignment of its own before, and was a paragraph (no heading, code or quote style)");
});

test("accept all / reject all give the text Word gives, and save without any revision left", async () => {
  const r = importDocx(fixture());
  const st = stateOf(r.model.doc);
  // accept everything: insertions stay, deletions go, the bold stays, the paragraph stays centred
  const yes = st.apply(decide(st, true)).doc.toJSON() as PNode;
  assert.deepEqual(paras(yes), ["Revision log", "The crew checks talways he list before each flight. Nobody skips a step.", "This paragraeleted by the reviewer.", "A whole new paragraph from the reviewer.", "Formatting changes are tracked too."]);
  assert.equal(yes.content![0].attrs!.textAlign, "center");
  assert.deepEqual(yes.content![4].content![0].marks!.map((m) => m.type).filter((t) => t !== "wrun"), ["bold"]);
  assert.equal(changes(schema.nodeFromJSON(yes)).length, 0);
  const dy = await docXml({ ...r.model, doc: yes });
  assert.equal((dy.match(/<w:(ins|del|moveFrom|moveTo|rPrChange|pPrChange)\b/g) ?? []).length, 0, JSON.stringify(dy.match(/<w:(ins|del|rPrChange|pPrChange)\b[^>]*>/g)));
  // reject everything: the inserted words and the inserted paragraph go (its mark with them), the deleted words come back, the bold and the centring go
  const no = st.apply(decide(st, false)).doc.toJSON() as PNode;
  assert.deepEqual(paras(no), ["Revision log", "The crew checks the list before each flight. Nobody skips a step.", "This paragraph will be partly deleted by the reviewer.", "Formatting changes are tracked too."]);
  assert.equal(no.content![0].attrs!.textAlign ?? null, null);
  assert.deepEqual((no.content![3].content![0].marks ?? []).map((m) => m.type).filter((t) => t !== "wrun"), []);
  // one change, and one author's
  const one = changes(st.doc).find((c) => c.kind === "deletion")!;
  const kept = st.apply(decide(st, false, { ids: [one.id] })).doc.toJSON() as PNode;
  assert.equal(paras(kept)[2], "This paragraph will be partly deleted by the reviewer.");
  assert.equal(changes(schema.nodeFromJSON(kept)).length, 6);
  assert.equal(changes(st.apply(decide(st, true, { author: "Sam Reviewer" })).doc).length, 0);
  assert.equal(changes(st.apply(decide(st, true, { author: "Nobody" })).doc).length, 7);
});

test("Track Changes on: typing, deleting, Backspace over your own words, Enter, bold and alignment become revisions", async () => {
  const r = importDocx(fixture());
  // start from Word's text with every change accepted, then track new ones as this OS's owner
  let st = stateOf(stateOf(r.model.doc).apply(decide(stateOf(r.model.doc), true)).doc.toJSON() as PNode, true);
  const find = (s: string) => { let at = -1; st.doc.descendants((n, pos) => { if (at < 0 && n.isTextblock && n.textContent.includes(s)) at = pos + 1 + n.textContent.indexOf(s); return at < 0; }); return at; };
  const run = (f: (tr: ReturnType<EditorState["tr"]["setMeta"]>) => void) => { const tr = st.tr; f(tr); st = st.apply(tr); };
  // type " now" after "Revision log"
  let at = find("Revision log") + "Revision log".length;
  run((tr) => tr.setSelection(TextSelection.create(tr.doc, at)).insertText(" now"));
  // delete "Nobody skips a step." with a selection
  at = find("Nobody skips a step.");
  run((tr) => tr.setSelection(TextSelection.create(tr.doc, at, at + "Nobody skips a step.".length)).deleteSelection());
  // type "xy" then Backspace once: "y" was never there for Word
  at = find("This paragra");
  run((tr) => tr.setSelection(TextSelection.create(tr.doc, at)).insertText("xy"));
  run((tr) => tr.setSelection(TextSelection.create(tr.doc, at + 2)).delete(at + 1, at + 2));
  // Enter in the middle of the last paragraph; bold on its first word; centre the second paragraph
  at = find("changes are tracked");
  run((tr) => tr.setSelection(TextSelection.create(tr.doc, at)).split(at));
  const fw = find("Formatting");
  run((tr) => tr.addMark(fw, fw + "Formatting".length, schema.marks.italic.create()));
  const p2 = st.doc.child(0).nodeSize;
  run((tr) => tr.setNodeMarkup(p2, undefined, { ...st.doc.child(1).attrs, textAlign: "center" }));

  const json = st.doc.toJSON() as PNode;
  const mine = changes(st.doc).filter((c) => c.author === OWNER).map((c) => [c.kind, st.doc.textBetween(c.from, c.to, "¶")]);
  assert.deepEqual(mine, [
    ["insertion", " now"], ["pChange", "The crew checks talways he list before each flight. Nobody skips a step."], ["deletion", "Nobody skips a step."], ["insertion", "x"], ["pIns", "Formatting "],
    ["formatChange", "Formattin"], ["formatChange", "g"], // two runs: one was bold before, one wasn't
  ]);
  assert.deepEqual(visible(json, "insertion"), ["Revision log now", "The crew checks talways he list before each flight. ", "xThis paragraeleted by the reviewer.", "A whole new paragraph from the reviewer.", "Formatting ", "changes are tracked too."]);
  assert.deepEqual(visible(json, "deletion"), ["Revision log", "The crew checks talways he list before each flight. Nobody skips a step.", "This paragraeleted by the reviewer.", "A whole new paragraph from the reviewer.", "Formatting ", "changes are tracked too."]);
  // written as Word writes revisions: this OS's owner, numeric ids no other annotation uses, deleted text as delText
  const d = await docXml({ ...r.model, doc: json, track: true });
  const owner = OWNER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  assert.match(d, new RegExp(`<w:ins w:id="(\\d+)" w:author="${owner}" w:date="\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:00Z"><w:r><w:t xml:space="preserve"> now</w:t></w:r></w:ins>`));
  assert.match(d, new RegExp(`<w:del w:id="\\d+" w:author="${owner}" w:date="[^"]+"><w:r><w:delText>Nobody skips a step\\.</w:delText></w:r></w:del>`));
  assert.match(d, new RegExp(`<w:pPrChange w:id="\\d+" w:author="${owner}" w:date="[^"]+"><w:pPr/></w:pPrChange>`), "the centring remembers there was none");
  assert.match(d, new RegExp(`<w:rPrChange w:id="\\d+" w:author="${owner}" w:date="[^"]+">(<w:rPr/>|<w:rPr><w:b/></w:rPr>)</w:rPrChange>`));
  assert.match(d, new RegExp(`<w:pPr><w:rPr><w:ins w:id="\\d+" w:author="${owner}" w:date="[^"]+"/></w:rPr></w:pPr>`), "the new paragraph mark");
  const ids = [...d.matchAll(/<w:(?:ins|del|rPrChange|pPrChange)\b[^>]*\bw:id="(\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, "every revision has its own id");
  // the file says Track Changes is on; switched off, it says so
  assert.match(strFromU8(unzipSync(await exportDocx({ ...r.model, doc: json, track: true }))["word/settings.xml"]), /<w:trackRevisions\/>/);
  assert.doesNotMatch(strFromU8(unzipSync(await exportDocx({ ...r.model, doc: json, track: false }))["word/settings.xml"]), /<w:trackRevisions/);
  // and read back, the same changes are there
  const back = importDocx(await exportDocx({ ...r.model, doc: json, track: true }));
  assert.deepEqual(changes(schema.nodeFromJSON(back.model.doc)).filter((c) => c.author === OWNER).map((c) => c.kind), ["insertion", "pChange", "deletion", "insertion", "pIns", "formatChange", "formatChange"]);
});
