// A table of contents (toc.ts, the toc node, the writer): Word's TOC read as its entries and kept as it was until it's
// updated; updated or inserted here from the headings with page numbers from the PDF layout, each heading carrying the
// _Toc bookmark its entry links to; written the way Word writes one (§17.16.5.68: the content control, TOC / PAGEREF
// fields, "toc N" paragraphs with a right tab and dot leaders).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { importDocx } from "../src/office/doc/docx-import.ts";
import { exportDocx } from "../src/office/doc/docx-export.ts";
import { exportPdf } from "../src/office/doc/pdf-export.ts";
import { newModel, type DocModel, type PNode } from "../src/office/doc/model.ts";
import { TOC_INSTR, tocFor } from "../src/office/doc/toc.ts";
import { acceptedHeadings } from "../src/office/doc/accepted.ts";

const parts = async (m: DocModel) => Object.fromEntries(Object.entries(unzipSync(await exportDocx(m))).map(([k, v]) => [k, strFromU8(v)]));
const nodes = (n: PNode, out: PNode[] = []) => { out.push(n); for (const c of n.content ?? []) nodes(c, out); return out; };
/** What the editor's Update does: entries from the headings, bookmarks for headings without one, the node marked changed. */
async function update(m: DocModel, toc: PNode) {
  const pages: number[] = [];
  await exportPdf(m, { headingPages: pages });
  const { heads, entries } = tocFor(acceptedHeadings(m.doc, m.source?.islands ?? {}), String(toc.attrs!.instr || TOC_INSTR), m.source?.islands ?? {}, pages);
  for (const h of heads) if (h.made) h.node.attrs = { ...h.node.attrs, tocMark: h.anchor };
  toc.attrs = { ...toc.attrs, entries, changed: true };
  return heads;
}

test("Word's table of contents: shown as its entries, kept as it was until updated", async () => {
  const bytes = new Uint8Array(readFileSync(new URL("./fixtures/office/doc/word-toc-fields.docx", import.meta.url)));
  const r = importDocx(bytes), toc = nodes(r.model.doc).find((n) => n.type === "toc")!;
  assert.deepEqual(toc.attrs!.entries.map((e: any) => [e.level, e.text]), [[1, "Introduction"], [1, "Method"], [1, "Findings"], [2, "Detail"]]);
  const untouched = (await parts(r.model))["word/document.xml"];
  assert.equal(untouched, strFromU8(unzipSync(bytes)["word/document.xml"]));
  // updated: the headings Word bookmarked keep their bookmarks; the entries follow the headings as they are now
  const method = nodes(r.model.doc).find((n) => n.type === "heading" && nodes(n).some((t) => t.text === "Method"))!;
  method.content = method.content!.map((c) => (c.text === "Method" ? { ...c, text: "Method and timing" } : c));
  const heads = await update(r.model, toc);
  assert.deepEqual(heads.map((h) => [h.text, h.made]), [["Introduction", false], ["Method and timing", false], ["Findings", false], ["Detail", false]], "Word's own _Toc bookmarks are reused");
  const d = (await parts(r.model))["word/document.xml"];
  assert.match(d, /<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"\/><w:docPartUnique\/><\/w:docPartObj><\/w:sdtPr><w:sdtContent>/);
  assert.match(d, /<w:instrText xml:space="preserve"> TOC \\o "1-3" \\n \\p " " <\/w:instrText>/, "the field keeps its switches");
  assert.match(d, /<w:hyperlink w:anchor="_Toc242619234" w:history="1"><w:r><w:t xml:space="preserve">Method and timing<\/w:t><\/w:r><\/w:hyperlink>/, "\\n: no page numbers, as the field asks");
  assert.match(d, /<w:pStyle w:val="TOC2"\/>.*Detail/s);
  assert.equal((d.match(/w:fldCharType="begin"/g) ?? []).length, (d.match(/w:fldCharType="end"/g) ?? []).length, "every field that starts ends: the old field's end, inside the Introduction heading, is gone");
  const bm = (k: string) => [...d.matchAll(new RegExp(`<w:bookmark${k} w:id="(\\d+)"`, "g"))].map((m) => m[1]).sort().join();
  assert.equal(bm("Start"), bm("End"), "every bookmark that ends starts: the older _Toc bookmarks Word started just before its table still do");
  assert.match(d, /<\/w:sdtContent><\/w:sdt><w:p w14:paraId="44D3BEF3"[^>]*><w:pPr><w:pStyle w:val="Heading1"\/><\/w:pPr><w:bookmarkStart w:id="2" w:name="_Toc242619241"\/><w:r><w:t>Introduction<\/w:t><\/w:r>/, "the heading the old field ended in is still there, after the new table");
});

test("a new table of contents: entries with page numbers, a bookmark on each heading, Word's styles", async () => {
  const m = newModel();
  const h = (level: number, text: string): PNode => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
  const filler = Array.from({ length: 30 }, () => ({ type: "paragraph", content: [{ type: "text", text: "Body text that fills the page so the second heading lands on a later page than the first one. ".repeat(2) }] }));
  const toc: PNode = { type: "toc", attrs: { instr: TOC_INSTR, entries: [] } };
  m.doc = { type: "doc", content: [toc, h(1, "Opening"), ...filler, h(2, "Later part"), { type: "paragraph", content: [{ type: "text", text: "End." }] }] };
  const heads = await update(m, toc);
  assert.deepEqual(heads.map((x) => [x.level, x.text, x.made]), [[1, "Opening", true], [2, "Later part", true]]);
  const entries = toc.attrs!.entries as { text: string; page: string; anchor: string }[];
  assert.equal(entries[0].page, "1");
  assert.ok(Number(entries[1].page) > 1, `the later heading's page (${entries[1].page})`);
  const out = await parts(m), d = out["word/document.xml"];
  for (const e of entries) {
    assert.match(d, new RegExp(`<w:bookmarkStart w:id="(\\d+)" w:name="${e.anchor}"/><w:r><w:t>${e.text}</w:t></w:r><w:bookmarkEnd w:id="\\1"/>`), `the heading ${e.text} carries its bookmark`);
    assert.match(d, new RegExp(`<w:hyperlink w:anchor="${e.anchor}" w:history="1"><w:r><w:t xml:space="preserve">${e.text}</w:t></w:r><w:r><w:tab/></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF ${e.anchor} \\\\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${e.page}</w:t></w:r>`));
  }
  assert.match(d, /<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="9360"\/><\/w:tabs>/, "page numbers at the right margin, dot leaders");
  assert.match(out["word/styles.xml"], /w:styleId="TOC1"><w:name w:val="toc 1"\/>/);
  assert.match(out["word/styles.xml"], /w:styleId="TOC2"><w:name w:val="toc 2"\/>.*<w:ind w:left="240"/s);
  // read back: the same entries
  const back = importDocx(await exportDocx(m));
  assert.deepEqual(nodes(back.model.doc).find((n) => n.type === "toc")!.attrs!.entries.map((e: any) => [e.level, e.text, e.page]), entries.map((e: any) => [e.level, e.text, e.page]));
});
