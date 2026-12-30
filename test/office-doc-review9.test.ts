// The fourth review of dictation, the helper panel and the package: a mic that's on is always in view and a hidden
// panel's mic stops, nothing tracked goes where tracked changes can't be marked (a code block), settings read with the
// XML parser, new words never take a tracked change's mark, and the save checks each part's bytes strictly.
import { test } from "node:test";
import { realEditor, realState } from "./doc-editor.ts";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { getSchema } from "@tiptap/core";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { docExtensions } from "../src/office/doc/extensions.ts";
import { changes, decide, trackPlugin } from "../src/office/doc/track.ts";
import { dictate, micOn, micsLive, onMics, stopMics, TakePoint } from "../src/office/doc/dictation.ts";
import { applyRewrite, cantRewrite, insertAs, selectionText } from "../src/office/doc/helper-edit.ts";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { guard, SaveRefused } from "../src/office/doc/docx-write.ts";
import { encodingProblem, Pkg, settingOn } from "../src/office/doc/ooxml.ts";
import { OS_AUTHOR } from "../src/lib/office.ts";
import type { PNode } from "../src/office/doc/model.ts";

const schema = realEditor().schema;
const state = (doc: PNode, on = false) => realState(doc, { author: () => "Owner", on: () => on });
const para = (t: string, marks?: object[]) => ({ type: "paragraph", content: t ? [{ type: "text", text: t, ...(marks ? { marks } : {}) }] : undefined });
const editor = (st: EditorState, follow: (tr: Transaction) => void = () => {}) => {
  const ed = { st, apply: (tr: Transaction) => { const r = ed.st.applyTransaction(tr); ed.st = r.state; for (const t of r.transactions) follow(t); } };
  return ed;
};
const texts = (d: EditorState["doc"]) => d.content.content.map((n) => n.textContent);
const DEL = { type: "deletion", attrs: { id: "9", author: "Lee Park", date: "2026-10-01T09:00:00Z" } };

test("#1 every mic that's on is known: the toolbar shows one elsewhere, and hiding the helper panel stops its mic as Stop does", () => {
  let told = 0;
  const quiet = onMics(() => { told++; });
  const stopped: string[] = [];
  const offDoc = micOn("document", () => stopped.push("document"));
  const offHelper = micOn("helper", () => { stopped.push("helper"); offHelper(); }); // (Stop ends the take: it goes off)
  assert.deepEqual(micsLive().map((m) => m.where).sort(), ["document", "helper"]);
  assert.equal(told, 2, "the toolbar's note is told each time one starts");
  // the panel hidden (the Comments tab, folded): only its own mic stops, the toolbar's carries on
  assert.equal(stopMics("helper"), 1);
  assert.deepEqual(stopped, ["helper"]);
  assert.deepEqual(micsLive().map((m) => m.where), ["document"]);
  assert.equal(stopMics("helper"), 0, "nothing more to stop");
  offDoc();
  assert.deepEqual(micsLive(), []);
  quiet();
});

test("#2 nothing tracked goes into a code block: rewrites, helper insertions and tracked dictation are refused, plainly", () => {
  const code = { type: "doc", content: [{ type: "codeBlock", content: [{ type: "text", text: "old" }] }, para("Words after.")] } as PNode;
  // a rewrite: refused before anything changes (it used to give "oldnew", with no tracked change, and report 2)
  let ed = editor(state(code));
  const sel = selectionText(ed.st.doc, 1, 4);
  assert.equal(sel.untrackable, "codeBlock");
  assert.match(cantRewrite(sel) ?? "", /can't change words in a code block: tracked changes can't be marked there/);
  assert.throws(() => applyRewrite(() => ed.st, ed.apply, 1, 4, "new", "Codex"), /code block/);
  assert.deepEqual(texts(ed.st.doc), ["old", "Words after."]);
  // a helper insertion at a cursor in it
  assert.throws(() => insertAs(() => ed.st, ed.apply, 4, "More.", "Codex"), /can't go into a code block/);
  assert.deepEqual(texts(ed.st.doc), ["old", "Words after."]);
  // dictation with Track changes on: refused; off, the words go in as plain code text
  const point = new TakePoint(4, 4);
  ed = editor(state(code, true), (t) => point.map(t));
  assert.throws(() => dictate(() => ed.st, point, "said", ed.apply), /Dictation can't go into a code block while Track changes is on/);
  assert.deepEqual(texts(ed.st.doc), ["old", "Words after."]);
  const p2 = new TakePoint(4, 4);
  ed = editor(state(code, false), (t) => p2.map(t));
  dictate(() => ed.st, p2, "said", ed.apply);
  assert.deepEqual(texts(ed.st.doc), ["old said", "Words after."]);
  // a rewrite elsewhere reports exactly the tracked changes it made, counted in the document
  ed = editor(state({ type: "doc", content: [para("Keep the old word.")] } as PNode));
  const n = applyRewrite(() => ed.st, ed.apply, 1, 19, "Keep the new word.", "Codex");
  const made = new Set(changes(ed.st.doc).filter((c) => c.author === "Codex").map((c) => c.id)).size;
  assert.equal(n, made);
  assert.equal(n, 2);
});

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFDOC = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
function docx(settings: string, core?: string) {
  return zipSync({
    "[Content_Types].xml": strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFDOC}officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${OFFDOC}settings" Target="settings.xml"/></Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`),
    "word/settings.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W}>${settings}</w:settings>`),
    ...(core ? { "docProps/core.xml": strToU8(core) } : {}),
  });
}

test("#3 settings are read with the XML parser, on / off as everywhere else: every valid way of writing it counts", async () => {
  const on = ["<w:trackRevisions/>", "<w:trackRevisions></w:trackRevisions>", "<w:trackRevisions w:val='true'/>", '<w:trackRevisions w:val="1"/>', '<w:trackRevisions w:val="on"></w:trackRevisions>', "<w:trackRevisions\n  w:val = 'true' />"];
  const off = ['<w:trackRevisions w:val="false"/>', "<w:trackRevisions w:val='0'/>", '<w:trackRevisions w:val="off"/>', "", "<w:doNotTrackMoves/>"];
  for (const s of on) {
    assert.equal(settingOn(`<w:settings ${W}>${s}</w:settings>`, "trackRevisions"), true, s);
    const r = importDocx(docx(s));
    assert.equal(r.model.track, true, s);
    // saved as it was: the setting stays exactly as written
    assert.equal(strFromU8(unzipSync(await exportDocx(r.model))["word/settings.xml"]).includes(s), true, s);
  }
  for (const s of off) assert.equal(importDocx(docx(s)).model.track, false, s || "(none)");
  // the other settings read the same way
  assert.equal(importDocx(docx("<w:evenAndOddHeaders></w:evenAndOddHeaders>")).model.settings.evenOdd, true);
  assert.equal(importDocx(docx("<w:evenAndOddHeaders w:val='false'/>")).model.settings.evenOdd, false);
  // switched off and saved: gone, whichever way it was written
  const r = importDocx(docx("<w:trackRevisions w:val='true'/>"));
  assert.doesNotMatch(strFromU8(unzipSync(await exportDocx({ ...r.model, track: false }))["word/settings.xml"]), /trackRevisions/);
  // and who saved it last (core.xml), read with the parser too
  const core = `<?xml version="1.0"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><cp:lastModifiedBy >${OS_AUTHOR}</cp:lastModifiedBy></cp:coreProperties>`;
  assert.equal(importDocx(docx("", core)).ours, true);
});

test("#4 new words never take a tracked change's mark: dictated or put in by a helper inside a deleted word, they're new words", () => {
  const gone = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Keep " }, { type: "text", text: "gone", marks: [DEL] }] }] } as PNode;
  // Track changes off: plain words (they used to be struck through with "gone", and Accept all took them away)
  let point = new TakePoint(8, 8); // after "go"
  let ed = editor(state(gone), (t) => point.map(t));
  dictate(() => ed.st, point, "hello", ed.apply);
  const typed = (d: EditorState["doc"]) => { let marks: string[] | null = null; d.descendants((n) => { if (n.isText && /hello/i.test(n.text!)) marks = n.marks.map((m) => m.type.name); return true; }); return marks; };
  assert.deepEqual(typed(ed.st.doc), []);
  assert.match(texts(ed.st.apply(decide(ed.st, true)).doc)[0], /Keep\s+hello/i);
  // on: only the owner's insertion
  point = new TakePoint(8, 8);
  ed = editor(state(gone, true), (t) => point.map(t));
  dictate(() => ed.st, point, "hello", ed.apply);
  assert.deepEqual(typed(ed.st.doc), ["insertion"]);
  assert.ok(changes(ed.st.doc).some((c) => c.kind === "insertion" && c.author === "Owner"));
  assert.match(texts(ed.st.apply(decide(ed.st, true)).doc)[0], /Keep\s+hello/i);
  assert.equal(texts(ed.st.apply(decide(ed.st, false)).doc)[0], "Keep gone");
  // a helper's insertion there: its own insertion, nothing of the deletion
  ed = editor(state(gone));
  insertAs(() => ed.st, ed.apply, 8, "hello", "Codex");
  assert.deepEqual(typed(ed.st.doc), ["insertion"]);
  assert.ok(changes(ed.st.doc).some((c) => c.kind === "insertion" && c.author === "Codex"));
  assert.match(texts(ed.st.apply(decide(ed.st, true)).doc)[0], /Keep\s+hello/i);
});

const utf16le = (s: string, bom = true) => { const o = bom ? 2 : 0, b = new Uint8Array(o + s.length * 2); if (bom) { b[0] = 0xff; b[1] = 0xfe; } for (let i = 0; i < s.length; i++) { b[o + i * 2] = s.charCodeAt(i) & 0xff; b[o + i * 2 + 1] = s.charCodeAt(i) >> 8; } return b; };

test("#5 the save checks each part's bytes strictly: bad bytes or an encoding that doesn't match are refused, unless the part is exactly the file's own", () => {
  const good = '<?xml version="1.0" encoding="UTF-8"?><a/>';
  const stray = new Uint8Array([...strToU8('<?xml version="1.0" encoding="UTF-8"?><a>'), 0xff, ...strToU8("</a>")]);
  const lone = utf16le('<?xml version="1.0" encoding="UTF-16"?><a>\ud800</a>');
  const says16 = strToU8('<?xml version="1.0" encoding="UTF-16"?><a/>');
  assert.equal(encodingProblem(strToU8(good)), null);
  assert.equal(encodingProblem(utf16le('<?xml version="1.0" encoding="UTF-16"?><a/>')), null);
  assert.match(encodingProblem(stray) ?? "", /aren't valid UTF-8/);
  assert.match(encodingProblem(lone) ?? "", /aren't valid UTF-16/);
  assert.match(encodingProblem(says16) ?? "", /says it's UTF-16, but its bytes are UTF-8/);
  assert.match(encodingProblem(utf16le('<?xml version="1.0" encoding="UTF-8"?><a/>')) ?? "", /says it's UTF-8, but its bytes are UTF-16LE/);
  assert.match(encodingProblem(utf16le("<a/>", false)) ?? "", /no byte-order mark or declaration/);
  // in a save: each written as bytes over a good part is refused
  const zip = unzipSync(docx(""));
  for (const bad of [stray, lone, says16]) {
    const pkg = new Pkg(zip);
    pkg.write("word/settings.xml", bad);
    assert.throws(() => guard(pkg, zip), (e: Error) => e instanceof SaveRefused && /word\/settings\.xml/.test(e.message));
  }
  // a part the file already had that way: carried through only exactly as it was
  const had = { ...zip, "customXml/item1.xml": stray };
  let pkg = new Pkg(had);
  pkg.write("customXml/item1.xml", had["customXml/item1.xml"]); // the same bytes
  guard(pkg, had);
  pkg = new Pkg(had);
  pkg.write("customXml/item1.xml", pkg.read("customXml/item1.xml")!); // read and written back word for word: its own bytes go out
  assert.deepEqual([...guard(pkg, had)["customXml/item1.xml"]], [...stray]);
  pkg = new Pkg(had);
  pkg.write("customXml/item1.xml", new Uint8Array([...stray, 0x20])); // changed: checked, and refused
  assert.throws(() => guard(pkg, had), SaveRefused);
});
