// The save guard (Guard B, docx-write.ts guard()), as Presentations has it: what the save wrote or changed must be
// well-formed; a part the opened file already had malformed, written back untouched, is carried through byte for byte
// and doesn't stop the save; a part that was well-formed and comes out malformed always refuses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { guard, SaveRefused } from "../src/office/doc/docx-write.ts";
import { Pkg } from "../src/office/doc/ooxml.ts";
import type { PNode } from "../src/office/doc/model.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
function docx(extra: Record<string, string> = {}) {
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`),
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, strToU8(v)])),
  });
}
const BROKEN = "<root><open></root>";

test("a part the opened file already had malformed, written back untouched, is carried through byte for byte", async () => {
  const r = importDocx(docx({ "customXml/item1.xml": BROKEN }));
  const t = (r.model.doc.content![0].content![0] as PNode);
  t.text = "Hello there"; // an edit: the document part is written again, the broken part isn't touched
  const out = unzipSync(await exportDocx(r.model));
  assert.equal(strFromU8(out["customXml/item1.xml"]), BROKEN, "as it was, not refused, not 'fixed'");
  assert.match(strFromU8(out["word/document.xml"]), /Hello there/);
});

test("a part the save wrote or changed must be well-formed, or the save is refused", async () => {
  const r = importDocx(docx());
  r.model.doc.content![0].content!.push({ type: "island", attrs: { id: `${r.model.source!.tag}:bad`, kind: "field", label: "REF field", text: "x", xml: "<w:r><w:t>unclosed</w:r>" } } as PNode);
  await assert.rejects(exportDocx(r.model), (e: Error) => e instanceof SaveRefused && /^Not saved: the Word file came out broken \(word\/document\.xml: /.test(e.message));
  // a new part, malformed: refused too
  const pkg = new Pkg(unzipSync(docx()));
  pkg.write("word/new.xml", BROKEN);
  assert.throws(() => guard(pkg, unzipSync(docx())), /word\/new\.xml/);
});

test("a part that was well-formed and comes out malformed always refuses the save", () => {
  const original = unzipSync(docx({ "customXml/item1.xml": "<root><ok/></root>" }));
  const pkg = new Pkg(original);
  pkg.write("customXml/item1.xml", BROKEN);
  assert.throws(() => guard(pkg, original), (e: Error) => e instanceof SaveRefused && /customXml\/item1\.xml/.test(e.message));
  // the same part written back exactly as it was (malformed then, malformed now) is the file's own and goes through
  const was = unzipSync(docx({ "customXml/item1.xml": BROKEN }));
  const again = new Pkg(was);
  again.write("customXml/item1.xml", BROKEN);
  assert.doesNotThrow(() => guard(again, was));
  // and changed in any other way, it's checked
  again.write("customXml/item1.xml", "<root><open></root><!-- touched -->");
  assert.throws(() => guard(again, was), SaveRefused);
});
