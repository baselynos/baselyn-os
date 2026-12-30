// Office → PDF bookmarks and page labels (outline.ts toBookmarks / writeBookmarks / readLabels / writeLabels).
import { test } from "node:test";
import assert from "node:assert/strict";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { applyEdits, inspect } from "../src/office/pdf/ops.ts";
import { writeOutline } from "../src/office/pdf/outline.ts";
import { pageLabel, type Bookmark, type PageRef } from "../src/office/pdf/model.ts";
import { numbered, reopen } from "./office-pdf-helpers.ts";

async function withOutline() {
  const doc = await reopen(await numbered(5));
  writeOutline(doc, [{ title: "Part one", page: 0, top: 400, open: true, kids: [{ title: "Detail", page: 1, top: 200, open: false, kids: [] }] }, { title: "Part two", page: 3, top: null, open: false, kids: [] }]);
  return doc.save();
}
async function pdfjsNav(bytes: Uint8Array) {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 }), pdf = await task.promise;
  try {
    const flat: { title: string; page: number; depth: number; url?: string }[] = [];
    const walk = async (items: any[], depth: number) => { for (const o of items ?? []) { flat.push({ title: o.title, page: o.dest ? (await pdf.getPageIndex(Array.isArray(o.dest) ? o.dest[0] : (await pdf.getDestination(o.dest))![0])) : -1, depth, ...(o.url ? { url: o.url } : {}) }); await walk(o.items, depth + 1); } };
    await walk(await pdf.getOutline(), 0);
    return { outline: flat, labels: await pdf.getPageLabels() };
  } finally { await task.destroy(); }
}

test("the file's bookmarks come in as page jumps by page id; edited ones are written back, following moved pages", async () => {
  const src = await withOutline(), info = await inspect(src);
  assert.deepEqual(info.outline.map((b) => [b.title, b.page, b.kids.map((k) => [k.title, k.page])]), [["Part one", "b0", [["Detail", "b1"]]], ["Part two", "b3", []]]);
  const pages: PageRef[] = [3, 0, 1, 2, 4].map((i) => ({ id: `b${i}`, src: "base", index: i, rot: 0, box: [0, 0, 0, 0], rotate: 0 })); // page 4 moved to the front
  const outline: Bookmark[] = [
    { ...info.outline[1], title: "Part two, first now", kids: [] },
    { ...info.outline[0], kids: [...info.outline[0].kids, { id: "x", title: "Our site", page: null, top: null, open: false, uri: "https://bruceworks.example/", kids: [] }] },
    { id: "y", title: "Last page", page: "b4", top: null, open: false, kids: [] },
  ];
  const out = await applyEdits(src, { pages, objects: [], form: {}, outline });
  const nav = await pdfjsNav(out);
  assert.deepEqual(nav.outline, [
    { title: "Part two, first now", page: 0, depth: 0 }, { title: "Part one", page: 1, depth: 0 }, { title: "Detail", page: 2, depth: 1 },
    { title: "Our site", page: -1, depth: 1, url: "https://bruceworks.example/" }, { title: "Last page", page: 4, depth: 0 },
  ]);
  const untouched = await applyEdits(src, { pages: null, objects: [], form: {}, outline: null });
  assert.deepEqual((await pdfjsNav(untouched)).outline.map((o) => o.title), ["Part one", "Detail", "Part two"], "not edited: kept as the file had them");
});

test("page labels: i, ii, then 1, 2… and a prefixed appendix, read back by pdf.js", async () => {
  const labels = [{ start: 0, style: "r" as const, prefix: "", first: 1 }, { start: 2, style: "D" as const, prefix: "", first: 1 }, { start: 4, style: "D" as const, prefix: "A-", first: 1 }];
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => pageLabel(labels, i)), ["i", "ii", "1", "2", "A-1"]);
  assert.equal(pageLabel([{ start: 0, style: "a", prefix: "", first: 27 }], 0), "aa");
  const out = await applyEdits(await numbered(5), { pages: null, objects: [], form: {}, labels });
  assert.deepEqual((await pdfjsNav(out)).labels, ["i", "ii", "1", "2", "A-1"]);
  assert.deepEqual((await inspect(out)).labels, labels);
});
