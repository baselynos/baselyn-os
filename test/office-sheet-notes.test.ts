// Notes and threaded comments (src/office/sheet/notes.ts): read from files Excel for Mac made, changed here, written
// back the way Excel writes them (a note: a comment and its VML box; a thread: the threaded part, the person list and
// the plain note kept beside it), and moved with inserted rows. Each written file was opened in Excel (office-check).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { newBook, type Book } from "../src/office/sheet/model.ts";
import { recalc } from "../src/office/sheet/engine.ts";
import * as ops from "../src/office/sheet/ops.ts";
import { addComment, noteAt, personName, removeThread, resolveThread, setNote, threadAt } from "../src/office/sheet/notes.ts";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/office/sheet/${name}`, import.meta.url)));
const files = async (b: Book) => { const z = unzipSync(await writeXlsx(b)); return (p: string) => (z[p] ? strFromU8(z[p]) : undefined); };

test("a note from Excel: read with its author, its rich text and its box; edited and added here", async () => {
  let { book } = await readXlsx(fixture("excel-rules.xlsx"));
  const n = noteAt(book.sheets[0], 1, 0)!;
  assert.deepEqual([n.text, n.author, /<b\/>/.test(n.xml!), /ObjectType="Note"/.test(n.shape!)], ["Check the bolt count", "Sample Author", true, true]);
  // untouched, the parts go back as they were
  let f = await files(ops.setInput(book, 0, 1, 1, "11"));
  assert.equal(f("xl/comments1.xml"), strFromU8(unzipSync(fixture("excel-rules.xlsx"))["xl/comments1.xml"]));
  book = setNote(book, 0, 1, 0, "Check the bolt count again", "Bruce Works OS");
  book = setNote(book, 0, 3, 1, "Boxes of 40", "Bruce Works OS");
  f = await files(book);
  const c = f("xl/comments1.xml")!, vml = f("xl/drawings/vmlDrawing1.vml")!;
  assert.match(c, /<authors><author>Sample Author<\/author><author>Bruce Works OS<\/author><\/authors>/);
  // (the comment's own xr:uid kept, review round 8; the part's root as Excel wrote it, its mc:Ignorable and xr declaration
  // with it, so the comment needs no declaration of its own: review round 9)
  assert.match(c, /<comments xmlns="[^"]+" xmlns:mc="[^"]+" mc:Ignorable="xr" xmlns:xr="[^"]+">/);
  assert.match(c, /<comment ref="A2" authorId="0" shapeId="0" xr:uid="\{D5651496-8F10-7242-BC3A-A4E9D75D278B\}"><text><t xml:space="preserve">Check the bolt count again<\/t><\/text><\/comment><comment ref="B4" authorId="1" shapeId="0">/);
  assert.equal([...vml.matchAll(/ObjectType="Note"/g)].length, 2);
  assert.match(vml, /<o:idmap v:ext="edit" data="1"\/>/);
  assert.match(vml, /<x:Row>3<\/x:Row><x:Column>1<\/x:Column>/);
  assert.match(vml, /margin-left:80pt/, "the file's own box for A2 is kept");
  assert.match(f("xl/worksheets/sheet1.xml")!, /<legacyDrawing r:id="rId3"\/>/);
  const back = (await readXlsx(await writeXlsx(book))).book;
  assert.deepEqual(back.sheets[0].notes!.map((x) => [x.r, x.c, x.text, x.author]), [[1, 0, "Check the bolt count again", "Sample Author"], [3, 1, "Boxes of 40", "Bruce Works OS"]]);
});

test("a note on a sheet that had none gets its parts; taking the last note off takes them away", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  book = setNote(book, 1, 3, 0, "East is new this quarter", "Bruce Works OS");
  let f = await files(book);
  const rels = f("xl/worksheets/_rels/sheet2.xml.rels")!;
  assert.match(rels, /relationships\/pivotTable" Target="\.\.\/pivotTables\/pivotTable1\.xml"/, "the pivot table stays");
  const cm = /Target="\.\.\/(comments\d+\.xml)"/.exec(rels)![1], vm = /Target="\.\.\/drawings\/(vmlDrawing\d+\.vml)"/.exec(rels)![1];
  assert.notEqual(cm, "comments1.xml", "a new part, not the Data sheet's");
  assert.match(f(`xl/${cm}`)!, /<comment ref="A4"/);
  assert.match(f(`xl/drawings/${vm}`)!, /<o:idmap v:ext="edit" data="2"\/>/, "a shape-id block no other drawing uses");
  assert.match(f("xl/worksheets/sheet2.xml")!, /<legacyDrawing r:id="rId\d+"\/>/);
  assert.match(f("[Content_Types].xml")!, new RegExp(`PartName="/xl/${cm}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments\\+xml"`));
  book = setNote(book, 1, 3, 0, "");
  f = await files(book);
  assert.doesNotMatch(f("xl/worksheets/_rels/sheet2.xml.rels")!, /comments|vmlDrawing/);
  assert.doesNotMatch(f("xl/worksheets/sheet2.xml")!, /legacyDrawing/);
  assert.equal(f(`xl/${cm}`), undefined);
});

test("a threaded comment from Excel: read, replied to, resolved, and a new thread; written the way Excel writes them", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  const th = threadAt(book.sheets[0], 1, 0)!;
  assert.deepEqual(th.items.map((x) => [x.text, personName(book, x.who), !!x.parent]), [["Is this count right?", "Sample Author", false], ["Yes, checked.", "Sample Author", true]]);
  assert.equal(book.sheets[0].notes, undefined, "the plain note Excel keeps beside a thread isn't a note of its own");
  book = addComment(book, 0, 1, 0, "Recounted on Friday: still right.", "Bruce Works OS");
  book = addComment(book, 0, 4, 1, "Is glue still on order?", "Bruce Works OS");
  book = resolveThread(book, 0, 1, 0, true);
  const f = await files(book), tc = f("xl/threadedComments/threadedComment1.xml")!, me = book.people!.find((p) => p.name === "Bruce Works OS")!;
  assert.match(f("xl/persons/person.xml")!, new RegExp(`<person displayName="Bruce Works OS" id="\\${me.id.slice(0, -1)}\\}" userId="Bruce Works OS" providerId="None"/>`));
  // the file's own element, its words the same: resolved with done="1" after its attributes, as Excel writes it
  assert.match(tc, /<threadedComment ref="A2" dT="2026-10-11T12:00:00.00" personId="\{5C1D6F0E-1D1A-4E5B-9B1C-0A0B0C0D0E01\}" id="\{0B3A2F44-2E7D-4B6A-8C5E-1F2A3B4C5D01\}" done="1"><text>Is this count right\?<\/text><\/threadedComment>/);
  assert.match(tc, /<threadedComment ref="A2" dT="[\d-]+T[\d:]+\.00" personId="\{[0-9A-F-]+\}" id="\{[0-9A-F-]+\}" parentId="\{0B3A2F44-2E7D-4B6A-8C5E-1F2A3B4C5D01\}"><text>Recounted on Friday: still right\.<\/text><\/threadedComment>/);
  assert.match(tc, /<threadedComment ref="B5" [^>]*><text>Is glue still on order\?<\/text>/);
  const c = f("xl/comments1.xml")!;
  assert.match(c, /<author>tc=\{0B3A2F44-2E7D-4B6A-8C5E-1F2A3B4C5D01\}<\/author>/);
  assert.match(c, /Comment:\n {4}Is this count right\?\nReply:\n {4}Yes, checked\.\nReply:\n {4}Recounted on Friday: still right\./, "the plain note for older Excel carries the replies");
  const back = (await readXlsx(await writeXlsx(book))).book;
  assert.deepEqual(back.sheets[0].threads!.map((t) => [t.r, t.c, t.items.length, t.items[0].done]), [[1, 0, 3, 1], [4, 1, 1, undefined]]);
  assert.equal(removeThread(back, 0, 4, 1).sheets[0].threads!.length, 1);
});

test("notes and threads move with inserted and deleted rows, their boxes too", async () => {
  let { book } = await readXlsx(fixture("excel-parts.xlsx"));
  book = ops.insertRows(book, 0, 0, 2);
  assert.deepEqual([threadAt(book.sheets[0], 3, 0)?.items.length, threadAt(book.sheets[0], 1, 0)], [2, undefined]);
  const f = await files(book);
  assert.match(f("xl/threadedComments/threadedComment1.xml")!, /ref="A4"/);
  assert.match(f("xl/drawings/vmlDrawing1.vml")!, /<x:Anchor>\s*0, 80, 2, 6, 5, 6, 22, 11<\/x:Anchor>[\s\S]*?<x:Row>3<\/x:Row>/, "Excel's own box, two rows down");
  book = ops.deleteRows(book, 0, 3, 1);
  assert.equal(book.sheets[0].threads, undefined, "a thread on a deleted row goes with it");
  let blank = recalc(newBook());
  blank = setNote(blank, 0, 0, 0, "a");
  assert.equal(ops.deleteCols(blank, 0, 0, 1).sheets[0].notes, undefined);
});
