// Comments (docx-comments.ts, the `comment` mark, the writer's range markers): threads read from Word — replies and
// resolved state from commentsExtended.xml ([MS-DOCX]) — shown on their text, and written back so Word shows the same
// threads: a new comment, a reply, an edit, resolve / reopen, a delete; ranges over several paragraphs; comments that
// sit inside something the editor keeps whole stay exactly as they were.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { OWNER } from "../src/lib/instance.ts";
import type { PNode } from "../src/office/doc/model.ts";

const parts = (b: Uint8Array) => Object.fromEntries(Object.entries(unzipSync(b)).map(([k, v]) => [k, strFromU8(v)]));
const nodes = (n: PNode, out: PNode[] = []) => { out.push(n); for (const c of n.content ?? []) nodes(c, out); return out; };
const commented = (doc: PNode, id: string) => nodes(doc).filter((n) => n.type === "text" && n.marks?.some((m: any) => m.type === "comment" && m.attrs.id === id)).map((n) => n.text).join("|");
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"';
// a thread with a reply and a resolved one, a range over two paragraphs, a comment inside a content control (kept whole)
// and one on a tracked insertion
function threads(): Uint8Array {
  const cmt = (id: number, para: string, who: string, words: string) => `<w:comment w:id="${id}" w:author="${who}" w:date="2026-10-01T09:00:00Z" w:initials="${who[0]}"><w:p w14:paraId="${para}"><w:pPr><w:pStyle w:val="CommentText"/></w:pPr><w:r><w:annotationRef/></w:r><w:r><w:t>${words}</w:t></w:r></w:p></w:comment>`;
  const ref = (id: number) => `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>
<w:p w14:paraId="10000001"><w:r><w:t xml:space="preserve">The </w:t></w:r><w:commentRangeStart w:id="0"/><w:commentRangeStart w:id="1"/><w:r><w:t>method</w:t></w:r><w:commentRangeEnd w:id="1"/>${ref(1)}<w:commentRangeEnd w:id="0"/>${ref(0)}<w:r><w:t xml:space="preserve"> was timed.</w:t></w:r></w:p>
<w:p w14:paraId="10000002"><w:r><w:t xml:space="preserve">Start of a long </w:t></w:r><w:commentRangeStart w:id="2"/><w:r><w:t>range that runs</w:t></w:r></w:p>
<w:p w14:paraId="10000003"><w:r><w:t>into this paragraph</w:t></w:r><w:commentRangeEnd w:id="2"/>${ref(2)}<w:r><w:t xml:space="preserve"> and stops.</w:t></w:r></w:p>
<w:p w14:paraId="10000004"><w:r><w:t xml:space="preserve">Control: </w:t></w:r><w:sdt><w:sdtPr><w:id w:val="77"/></w:sdtPr><w:sdtContent><w:commentRangeStart w:id="3"/><w:r><w:t>inside a control</w:t></w:r><w:commentRangeEnd w:id="3"/>${ref(3)}</w:sdtContent></w:sdt><w:r><w:t xml:space="preserve"> stay.</w:t></w:r></w:p>
<w:p w14:paraId="10000005"><w:r><w:t xml:space="preserve">Tracked: </w:t></w:r><w:ins w:id="9" w:author="Ana" w:date="2026-10-01T09:00:00Z"><w:commentRangeStart w:id="6"/><w:r><w:t>inserted words</w:t></w:r><w:commentRangeEnd w:id="6"/>${ref(6)}</w:ins><w:r><w:t xml:space="preserve"> too.</w:t></w:r></w:p>
<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const comments = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments ${W}>${cmt(0, "20000000", "Ana Ortiz", "Which method?")}${cmt(1, "20000001", "Lee Park", "The timed one.")}${cmt(2, "20000002", "Ana Ortiz", "This range is long.")}${cmt(3, "20000003", "Lee Park", "In a content control.")}${cmt(6, "20000006", "Lee Park", "On a tracked insertion.")}</w:comments>`;
  const ext = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w15:commentsEx ${W}><w15:commentEx w15:paraId="20000000" w15:done="0"/><w15:commentEx w15:paraId="20000001" w15:paraIdParent="20000000" w15:done="0"/><w15:commentEx w15:paraId="20000002" w15:done="1"/><w15:commentEx w15:paraId="20000003" w15:done="0"/><w15:commentEx w15:paraId="20000006" w15:done="0"/></w15:commentsEx>`;
  const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/><Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml"/></Types>'),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId1", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument", "word/document.xml")}</Relationships>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel("rId5", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments", "comments.xml")}${rel("rId6", "http://schemas.microsoft.com/office/2011/relationships/commentsExtended", "commentsExtended.xml")}</Relationships>`),
    "word/document.xml": strToU8(doc), "word/comments.xml": strToU8(comments), "word/commentsExtended.xml": strToU8(ext),
  });
}

test("threads read from Word: replies, resolved, a range over two paragraphs, one on a tracked insertion, one in a control", () => {
  const r = importDocx(threads());
  assert.deepEqual(r.model.comments!.map((c) => [c.id, c.author, c.text, c.parent ?? null, !!c.done]), [
    ["0", "Ana Ortiz", "Which method?", null, false], ["1", "Lee Park", "The timed one.", "0", false], ["2", "Ana Ortiz", "This range is long.", null, true], ["3", "Lee Park", "In a content control.", null, false], ["6", "Lee Park", "On a tracked insertion.", null, false],
  ]);
  assert.equal(commented(r.model.doc, "0"), "method");
  assert.equal(commented(r.model.doc, "1"), "", "a reply hangs off its thread, not the text");
  assert.equal(commented(r.model.doc, "2"), "range that runs|into this paragraph");
  assert.equal(commented(r.model.doc, "3"), "", "inside a content control the editor keeps whole: left as it is");
  assert.equal(commented(r.model.doc, "6"), "inserted words", "a tracked insertion is text the editor holds: the comment is on it");
  assert.deepEqual([...r.model.source!.placed!].sort(), ["0", "1", "2", "6"]);
  assert.match(r.kept.join(" "), /A comment sits on something the editor keeps as it is/);
});

test("Word's own comments come back the same, and threads edited here are written the way Word writes them", async () => {
  // a Word-made file: untouched, its comment parts are byte for byte
  const word = new Uint8Array(readFileSync(new URL("./fixtures/office/doc/word-comments-notes.docx", import.meta.url)));
  const w = importDocx(word);
  assert.deepEqual(w.model.comments!.map((c) => [c.id, c.text]), [["1", "Is this the right title?"], ["0", "Second comment, on the middle."]]);
  const same = parts(await exportDocx(w.model)), was = parts(word);
  for (const k of ["word/comments.xml", "word/commentsExtended.xml", "word/commentsIds.xml", "word/commentsExtensible.xml", "word/people.xml", "word/document.xml"]) assert.equal(same[k], was[k], k);

  // now: a new comment by this OS's owner, a reply, an edit, a reopen, a delete
  const r = importDocx(threads()), doc = r.model.doc, list = r.model.comments!;
  const p4 = doc.content![3];
  const words = p4.content!.find((n) => n.type === "text" && n.text === " stay.")!;
  assert.ok(words);
  words.marks = [...(words.marks ?? []), { type: "comment", attrs: { id: "4" } } as any];
  list.push({ id: "4", author: OWNER, initials: "B", date: "2026-10-11T10:00:00Z", text: "New one\non two lines" });
  list.push({ id: "5", author: OWNER, initials: "B", date: "2026-10-11T10:01:00Z", text: "A reply.", parent: "4" });
  list.find((c) => c.id === "0")!.text = "Which method, exactly?";
  list.find((c) => c.id === "2")!.done = false;
  const out = parts(await exportDocx(r.model)), d = out["word/document.xml"], cx = out["word/comments.xml"], ex = out["word/commentsExtended.xml"];
  // document.xml: the new range nested the way Word nests a thread; the untouched ones as they were
  // the reply's end and reference after its parent's: Word re-saving the other order made the reply a comment of its own
  assert.match(d, /<w:commentRangeStart w:id="4"\/><w:commentRangeStart w:id="5"\/><w:r><w:t xml:space="preserve"> stay\.<\/w:t><\/w:r><w:commentRangeEnd w:id="4"\/><w:r><w:rPr><w:rStyle w:val="CommentReference"\/><\/w:rPr><w:commentReference w:id="4"\/><\/w:r><w:commentRangeEnd w:id="5"\/><w:r><w:rPr><w:rStyle w:val="CommentReference"\/><\/w:rPr><w:commentReference w:id="5"\/><\/w:r>/);
  assert.match(d, /<w:sdt><w:sdtPr><w:id w:val="77"\/><\/w:sdtPr><w:sdtContent><w:commentRangeStart w:id="3"\/>/, "the one inside the control stays inside it");
  assert.match(d, /<w:ins w:id="9" w:author="Ana" w:date="2026-10-01T09:00:00Z"><w:commentRangeStart w:id="6"\/><w:r><w:t>inserted words<\/w:t><\/w:r><w:commentRangeEnd w:id="6"\/>/, "the one on the insertion: its markers with the inserted words");
  for (const id of ["0", "1", "2", "3", "6"]) for (const m of ["commentRangeStart", "commentRangeEnd", "commentReference"]) assert.equal(count(d, new RegExp(`<w:${m} w:id="${id}"/>`, "g")), 1, `${m} ${id}`);
  // comments.xml: unchanged ones verbatim, the edited one rewritten, the new ones with this OS's owner as the author
  assert.match(cx, /<w:comment w:id="1" w:author="Lee Park" w:date="2026-10-01T09:00:00Z" w:initials="L"><w:p w14:paraId="20000001"><w:pPr><w:pStyle w:val="CommentText"\/><\/w:pPr><w:r><w:annotationRef\/><\/w:r><w:r><w:t>The timed one\.<\/w:t><\/w:r><\/w:p><\/w:comment>/);
  assert.match(cx, /<w:comment w:id="0" w:author="Ana Ortiz"[^>]*><w:p w14:paraId="20000000" [^>]*><w:pPr><w:pStyle w:val="CommentText"\/><\/w:pPr><w:r><w:rPr><w:rStyle w:val="CommentReference"\/><\/w:rPr><w:annotationRef\/><\/w:r><w:r><w:t xml:space="preserve">Which method, exactly\?<\/w:t><\/w:r><\/w:p><\/w:comment>/, "an edited comment keeps its paraId, so its reply and durable id still point at it");
  const mine = new RegExp(`<w:comment w:id="4" w:author="${OWNER}" w:date="2026-10-11T10:00:00Z" w:initials="B"><w:p w14:paraId="([0-9A-F]{8})"[^>]*>.*?New one.*?</w:p><w:p w14:paraId="([0-9A-F]{8})"[^>]*>.*?on two lines.*?</w:p></w:comment>`).exec(cx);
  assert.ok(mine, "a new comment, one paragraph per line");
  const reply = new RegExp(`<w:comment w:id="5" w:author="${OWNER}"[^>]*><w:p w14:paraId="([0-9A-F]{8})"`).exec(cx)!;
  // commentsExtended: replies point at their parent's last paragraph; resolved state as set
  assert.match(ex, /<w15:commentEx w15:paraId="20000000" w15:done="0"\/><w15:commentEx w15:paraId="20000001" w15:paraIdParent="20000000" w15:done="0"\/><w15:commentEx w15:paraId="20000002" w15:done="0"\/>/);
  assert.match(ex, new RegExp(`<w15:commentEx w15:paraId="${mine[2]}" w15:done="0"/><w15:commentEx w15:paraId="${reply[1]}" w15:paraIdParent="${mine[2]}" w15:done="0"/>`));
  assert.ok(parseInt(mine[2], 16) < 0x80000000);
  // commentsIds / commentsExtensible / people: one durable id per comment, the new author listed
  assert.equal(count(out["word/commentsIds.xml"], /<w16cid:commentId /g), 7);
  assert.equal(count(out["word/commentsExtensible.xml"], /<w16cex:commentExtensible /g), 7);
  assert.match(out["word/people.xml"], new RegExp(`<w15:person w15:author="${OWNER}"/>`));
  for (const [part, type] of [["commentsIds.xml", "commentsIds"], ["commentsExtensible.xml", "commentsExtensible"], ["people.xml", "people"]]) {
    assert.match(out["[Content_Types].xml"], new RegExp(`PartName="/word/${part}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}\\+xml"`));
    assert.match(out["word/_rels/document.xml.rels"], new RegExp(`Target="${part}"`));
  }
  assert.match(out["word/styles.xml"] ?? "", /w:styleId="CommentReference"/, "the styles the new markers use are there");
  // and it reads back as the same threads
  const back = importDocx(zipSync(Object.fromEntries(Object.entries(out).map(([k, v]) => [k, strToU8(v)]))));
  assert.deepEqual(back.model.comments!.map((c) => [c.id, c.text, c.parent ?? null, !!c.done]), [["0", "Which method, exactly?", null, false], ["1", "The timed one.", "0", false], ["2", "This range is long.", null, false], ["3", "In a content control.", null, false], ["6", "On a tracked insertion.", null, false], ["4", "New one\non two lines", null, false], ["5", "A reply.", "4", false]]);
  assert.equal(commented(back.model.doc, "4"), " stay.");
});

test("deleting: a thread goes with its replies and its markers; one whose words are all gone goes too, as in Word", async () => {
  const r = importDocx(threads()), doc = r.model.doc;
  // delete thread 0 (and with it reply 1): the editor takes the mark off and drops both from the list
  for (const n of nodes(doc)) if (n.marks) n.marks = n.marks.filter((m: any) => !(m.type === "comment" && m.attrs.id === "0"));
  r.model.comments = r.model.comments!.filter((c) => c.id !== "0" && c.parent !== "0");
  // and the words of thread 2 are deleted from both paragraphs
  for (const n of nodes(doc)) if (n.content) n.content = n.content.filter((c) => !(c.type === "text" && c.marks?.some((m: any) => m.type === "comment" && m.attrs.id === "2")));
  const out = parts(await exportDocx(r.model)), d = out["word/document.xml"];
  for (const id of ["0", "1", "2"]) assert.equal(count(d, new RegExp(`w:id="${id}"/>`, "g")), 0, `no markers for ${id}`);
  assert.deepEqual([...out["word/comments.xml"].matchAll(/<w:comment w:id="(\d+)"/g)].map((m) => m[1]), ["3", "6"], "the one in the control and the one on the insertion are left");
  assert.equal(count(out["word/commentsExtended.xml"], /<w15:commentEx /g), 2);
});
