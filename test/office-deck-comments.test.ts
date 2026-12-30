// Comments in a .pptx, written the way PowerPoint 365 writes them ([MS-PPTX] 2.1.2 Author Part, 2.1.5 Comment Part,
// 2.16: p188:cmLst per slide, named by a relationship and the slide's p188:commentRel; ppt/authors.xml) and checked
// before every save. What PowerPoint did with files written this way (office-check, its re-saves counted): opened with
// no repair, every author, thread, reply, resolved state and anchor kept; a comment anchored to a shape that's gone kept
// as it is; older-form comments read beside current ones, and turned into current ones by PowerPoint's own save.
import { test } from "node:test";
import { zipSync } from "fflate";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bytesOf, contentType, edit, mainPart, names, openPkg, relsName, relsOf, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import * as C from "../src/office/deck/pptx/comments.ts";
import { checkedSave, commentProblems, packageProblems, saveProblem } from "../src/office/deck/pptx/check.ts";
import { deep, every, first } from "../src/office/deck/pptx/xml.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const t0 = new Date("2026-10-12T15:04:05.678Z");
const idOfPh = (p: Pkg, i: number, ph: string) => E.idOfKey(xmlOf(p, deckInfo(p).slides[i].part)!, slideModel(p, i, true).shapes.find((s) => s.layer === 2 && (s as any).ph === ph)!.key)!;
const override = (p: Pkg, n: string) => every(xmlOf(p, "[Content_Types].xml"), "Override").some((o) => o.attrs.PartName === `/${n}`);
const GUID = /^\{[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\}$/;

test("a comment on a slide and one on a shape, a reply, a resolve, edits and deletes: written as PowerPoint 365 writes them, read back the same", () => {
  let p = open("ppt-basic.pptx");
  const s = deckInfo(p).slides;
  let a: string, b: string, r: string;
  [p, a] = C.addComment(p, s[0].part, "On the whole slide.\nA second line.", "Ada Quill", null, t0);
  [p, b] = C.addComment(p, s[1].part, "Is this title right?", "Ada Quill", idOfPh(p, 1, "title"), t0);
  [p, r] = C.addReply(p, s[1].part, b, "Yes.", "Sam Rivera", t0);
  ok(p);
  assert.match(a, GUID); assert.match(b, GUID); assert.match(r, GUID);
  // the parts: one comment part per slide, named from it by a relationship and by its commentRel; one authors part
  const part1 = C.commentPartOf(p, s[1].part)!;
  assert.equal(contentType(p, part1.part), C.CT_COMMENTS);
  assert.match(part1.part, /^ppt\/comments\/modernComment_101_[0-9A-F]+\.xml$/, "named as PowerPoint names them: the slide's id and creation id in hexadecimal");
  assert.deepEqual(deep(first(xmlOf(p, s[1].part), "p:extLst"), "p188:commentRel").map((c) => c.attrs["r:id"]), [part1.id]);
  const au = relsOf(p, mainPart(p)).find((x) => x.type === C.RT_AUTHORS)!;
  assert.equal(contentType(p, au.part), C.CT_AUTHORS);
  assert.deepEqual(every(xmlOf(p, au.part), "p188:author").map((x) => [x.attrs.name, x.attrs.initials, x.attrs.userId, x.attrs.providerId]), [["Ada Quill", "AQ", "Ada Quill", "None"], ["Sam Rivera", "SR", "Sam Rivera", "None"]]);
  // a comment on a shape is anchored to it (ac:deMkLst ending in its own moniker); on the slide, pc:sldMkLst
  const cm = every(xmlOf(p, part1.part), "p188:cm")[0];
  const mk = first(cm, "ac:deMkLst")!;
  assert.deepEqual(mk.kids.filter((k) => typeof k !== "string").map((k) => (k as any).tag), ["pc:docMk", "pc:sldMk", "ac:spMk"]);
  assert.equal(deep(mk, "pc:sldMk")[0].attrs.sldId, "257");
  assert.equal(first(every(xmlOf(p, C.commentPartOf(p, s[0].part)!.part), "p188:cm")[0], "pc:sldMkLst")?.tag, "pc:sldMkLst");
  assert.equal(cm.attrs.created, "2026-10-12T15:04:05.678Z");
  // read back: who, when, words, replies, where
  const read = (q: Pkg) => C.slideComments(q, s[1].part).map((c) => ({ id: c.id, author: c.author, text: c.text, done: c.done, shape: c.shape, replies: c.replies.map((x) => [x.author, x.text]) }));
  assert.deepEqual(read(p), [{ id: b, author: "Ada Quill", text: "Is this title right?", done: false, shape: idOfPh(p, 1, "title"), replies: [["Sam Rivera", "Yes."]] }]);
  assert.equal(C.slideComments(p, s[0].part)[0].text, "On the whole slide.\nA second line.");
  const q = openPkg(checkedSave(p));
  assert.deepEqual(read(q), read(p), "the saved file reads the same");
  // resolve, reopen; edit your own; someone else's stays theirs
  p = C.setResolved(p, s[1].part, b, true);
  assert.equal(C.slideComments(p, s[1].part)[0].done, true);
  assert.equal(every(xmlOf(p, part1.part), "p188:cm")[0].attrs.status, "resolved");
  p = C.setResolved(p, s[1].part, b, false);
  assert.equal(every(xmlOf(p, part1.part), "p188:cm")[0].attrs.status, undefined);
  p = C.editComment(p, s[1].part, b, "Is this the agreed title?", "Ada Quill");
  assert.equal(C.slideComments(p, s[1].part)[0].text, "Is this the agreed title?");
  assert.throws(() => C.editComment(p, s[1].part, r, "Changed", "Ada Quill"), /Only what you wrote can be changed here/);
  // delete a reply, then the thread: the slide's comment part goes with its last comment (relationship, content type,
  // commentRel), and the authors stay
  p = C.deleteComment(p, s[1].part, r);
  assert.deepEqual(C.slideComments(p, s[1].part)[0].replies, []);
  assert.equal(first(every(xmlOf(p, part1.part), "p188:cm")[0], "p188:replyLst"), undefined, "an empty reply list goes");
  p = C.deleteComment(p, s[1].part, b);
  assert.equal(C.commentPartOf(p, s[1].part), undefined);
  assert.ok(!names(p).includes(part1.part));
  assert.equal(override(p, part1.part), false, "its content type went with it");
  assert.equal(first(xmlOf(p, s[1].part), "p:extLst"), undefined);
  ok(p);
  assert.throws(() => C.setResolved(p, s[1].part, b, true), /isn't there any more/);
  assert.throws(() => C.addComment(p, s[1].part, "  ", "Ada Quill"), /needs some words/);
});

test("an older-form comment PowerPoint wrote is kept exactly as it was: shown, never changed; a new one on its slide goes beside it in the current form", () => {
  let p = open("rich.pptx");
  const s1 = deckInfo(p).slides[0].part, legacy = relsOf(p, s1).find((r) => /officeDocument\/2006\/relationships\/comments$/.test(r.type))!.part;
  const before = bytesOf(p, legacy)!;
  const old = C.slideComments(p, s1)[0];
  assert.deepEqual([old.kind, old.author, old.text], ["legacy", "Sam Rivera", "Is the gradient too loud?"]);
  for (const f of [() => C.addReply(p, s1, old.id, "x", "Ada Quill"), () => C.editComment(p, s1, old.id, "x", "Sam Rivera"), () => C.setResolved(p, s1, old.id, true), () => C.deleteComment(p, s1, old.id)]) assert.throws(f, /older form PowerPoint wrote, which is kept exactly as it is/);
  let a: string;
  [p, a] = C.addComment(p, s1, "A comment in the current form.", "Ada Quill", null, t0);
  [p] = C.addReply(p, s1, a, "A reply.", "Sam Rivera", t0);
  assert.deepEqual(C.slideComments(p, s1).map((c) => c.kind).sort(), ["legacy", "modern"]);
  assert.deepEqual(bytesOf(p, legacy), before, "the older part byte for byte");
  ok(p);
  assert.deepEqual(bytesOf(openPkg(checkedSave(p)), legacy), before);
});

test("slides: a deleted slide takes its comments (both forms) with it; a duplicated slide has none of its original's", () => {
  let p = open("rich.pptx");
  const s = deckInfo(p).slides;
  [p] = C.addComment(p, s[0].part, "Current form.", "Ada Quill", null, t0);
  const parts = relsOf(p, s[0].part).filter((r) => /\/comments$/.test(r.type)).map((r) => r.part);
  assert.equal(parts.length, 2);
  const dup = E.duplicateSlide(p, 0), copy = deckInfo(dup).slides[1].part;
  assert.deepEqual(C.slideComments(dup, copy), []);
  assert.equal(deep(xmlOf(dup, copy), "p188:commentRel").length, 0, "the copy names no comment part");
  ok(dup);
  const del = E.deleteSlide(p, 0);
  for (const n of parts) { assert.ok(!names(del).includes(n), `${n} went with its slide`); assert.equal(override(del, n), false); }
  ok(del);
  // a shape a comment is on, deleted: the comment stays as it is (PowerPoint keeps it so, its re-save of cm-dangling)
  let q = open("ppt-basic.pptx");
  const s1 = deckInfo(q).slides[1].part, tid = idOfPh(q, 1, "title");
  [q] = C.addComment(q, s1, "On the title.", "Ada Quill", tid, t0);
  q = E.removeShapes(q, s1, [E.keyOfId(xmlOf(q, s1)!, tid)!]);
  assert.equal(C.slideComments(q, s1)[0].shape, tid);
  ok(q);
});

test("the save check holds comments together: authors listed, ids GUIDs of their own, anchored, naming their own slide, every comment part a slide's and named by its commentRel, one authors part", () => {
  let p = open("ppt-basic.pptx");
  const s = deckInfo(p).slides;
  let a: string;
  [p, a] = C.addComment(p, s[1].part, "One.", "Ada Quill", null, t0);
  [p] = C.addComment(p, s[2].part, "Two.", "Ada Quill", null, t0);
  ok(p);
  const cp = C.commentPartOf(p, s[1].part)!.part, cm = (q: Pkg, fn: (x: any) => void) => edit(q, cp, (x) => fn(every(x, "p188:cm")[0]));
  const refused = (q: Pkg, re: RegExp) => assert.match(saveProblem(q) ?? "", re);
  refused(cm(p, (x) => { x.attrs.authorId = "{00000000-0000-4000-8000-000000000000}"; }), /is by an author the authors part doesn't list/);
  refused(cm(p, (x) => { x.attrs.id = "17"; }), /has the id 17, not a GUID/);
  refused(edit(p, cp, (x) => { x.kids.push(JSON.parse(JSON.stringify(every(x, "p188:cm")[0]))); }), /two comments on ppt\/slides\/slide2\.xml share the id/);
  refused(cm(p, (x) => { x.kids = x.kids.filter((k: any) => typeof k === "string" || k.tag !== "pc:sldMkLst"); }), /isn't anchored to anything/);
  refused(cm(p, (x) => { deep(x, "pc:sldMk")[0].attrs.sldId = "258"; }), /names slide 258, not its own \(257\)/);
  refused(cm(p, (x) => { delete x.attrs.created; }), /doesn't say when it was written/);
  refused(cm(p, (x) => { x.attrs.status = "maybe"; }), /has the status maybe/);
  refused(edit(p, s[1].part, (x) => { x.kids = x.kids.filter((k) => typeof k === "string" || k.tag !== "p:extLst"); }), /has a comment part \(ppt\/comments\/modernComment_101_[0-9A-F]+\.xml\) its p188:commentRel doesn't name/);
  const au = relsOf(p, mainPart(p)).find((r) => r.type === C.RT_AUTHORS)!.part;
  refused(edit(p, au, (x) => { delete every(x, "p188:author")[0].attrs.providerId; }), /an author in ppt\/authors\.xml has no providerId/);
  // the package: a comment part no slide names, a comment id in two parts
  assert.ok(packageProblems(edit(p, relsName(s[1].part), (x) => { x.kids = x.kids.filter((k) => typeof k === "string" || !/2018\/10\/relationships\/comments$/.test(k.attrs.Type ?? "")); })).some((m) => /belongs to no slide/.test(m)));
  const cp2 = C.commentPartOf(p, s[2].part)!.part;
  assert.ok(packageProblems(edit(p, cp2, (x) => { every(x, "p188:cm")[0].attrs.id = a; })).some((m) => /is in both/.test(m)));
  // a fault the opened file already had is let through; one more of the same isn't
  const opened = openPkg(saveWith(p, cp, (x) => { every(x, "p188:cm")[0].attrs.status = "maybe"; }));
  assert.equal(saveProblem(opened), null, "the file came that way");
  assert.deepEqual(commentProblems(opened, cp), ["a comment on ppt/slides/slide2.xml has the status maybe"]);
  const [more] = C.addComment(opened, s[1].part, "Three.", "Ada Quill", null, t0);
  ok(more);
  refused(edit(more, cp, (x) => { every(x, "p188:cm")[1].attrs.status = "maybe"; }), /has the status maybe/);
});
/** The deck saved with one part changed as another program might have written it (its zip, then opened). */
function saveWith(p: Pkg, part: string, fn: (x: any) => void): Uint8Array {
  const q = edit(p, part, fn);
  const files = Object.fromEntries(names(q).map((n) => [n, bytesOf(q, n)!]));
  return zipSync(files);
}
