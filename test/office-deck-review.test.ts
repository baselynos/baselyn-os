// Presentations: the nine findings of the review, each held by a test that failed before its fix, and the save guard
// (src/office/deck/pptx/check.ts) that refuses a deck an edit left broken. Fixtures: ppt-basic.pptx (PowerPoint's),
// gen.pptx (charts with their workbooks), rich.pptx.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8 } from "fflate";
import { addRel, bytesOf, edit, has, names, openPkg, relsName, relsOf, savePkg, setOverride, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, notesText, slideModel, type TableShape } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { DIFF_MAX, editHunks, formatRuns, parasFromEdit, readParas, splitBreaks, wordAt, writeParas, type EPara } from "../src/office/deck/pptx/text.ts";
// (the character diff over code points: these texts are all one unit per character)
const hunksOf = (a: string, b: string) => editHunks([...a].map((c) => c.codePointAt(0)!), [...b].map((c) => c.codePointAt(0)!));
import { at, deep, el, every, first, isX, parse, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { checkedSave, packageProblems, saveProblem } from "../src/office/deck/pptx/check.ts";
import { checkXml } from "../src/office/xml-check.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const basic = () => open("ppt-basic.pptx");
const SLIDE_LINK = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide";
// a parsed snippet without the stand-in namespace declarations the parser needs for prefixes
const frag = (xml: string) => { const x = parse(xml); for (const k of Object.keys(x.attrs)) if (k.startsWith("xmlns:")) delete x.attrs[k]; return x; };
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save guard lets it through");
// every part of the package is well-formed, as a reader would see it after saving
const wellFormed = (p: Pkg) => { const again = openPkg(savePkg(p)); for (const n of names(again)) if (/\.(xml|rels)$/.test(n)) assert.equal(checkXml(strFromU8(bytesOf(again, n)!)), null, n); };
// a link on the first run of a slide's first text shape to slide `to` (PowerPoint's click-through to a slide)
function linkToSlide(p: Pkg, from: number, to: number): Pkg {
  const info = deckInfo(p), part = info.slides[from].part;
  let rid: string;
  [p, rid] = addRel(p, part, SLIDE_LINK, info.slides[to].part);
  const key = slideModel(p, from).shapes.find((s) => s.kind === "sp" && s.body?.paras.some((q) => q.runs.length))!.key;
  const paras = E.shapeParas(p, part, key);
  paras[0].runs[0] = { ...paras[0].runs[0], rPr: el("a:rPr", { lang: "en-US" }, [el("a:hlinkClick", { "r:id": rid, action: "ppaction://hlinksldjump" })]) };
  return E.setParas(p, part, key, paras);
}

test("1. typing beside an equation keeps the equation (a kept piece with no words of its own)", () => {
  const eq = frag(`<mc:AlternateContent><mc:Choice Requires="a14"><a14:m/></mc:Choice><mc:Fallback/></mc:AlternateContent>`);
  const paras: EPara[] = [{ pPr: null, end: null, runs: [{ text: "Area is ", rPr: null }, { text: "", rPr: null, raw: eq }, { text: " here\nand on", rPr: null }] }];
  const out = splitBreaks(paras);
  assert.equal(out.length, 2, "the typed line break is a new paragraph");
  assert.ok(out[0].runs.some((r) => r.raw === eq), "the equation is still there");
  const tb = parse(`<p:txBody><a:bodyPr/></p:txBody>`);
  writeParas(tb, out);
  assert.equal(deep(tb, "mc:AlternateContent").length, 1, "and it's written back");
});

test("2. a duplicated slide gets a whole copy of its notes page: slide number, links and all, pointing at the copy", () => {
  let p = basic();
  const src = deckInfo(p).slides[1];
  const notesPart = relsOf(p, src.part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  // a link in the notes, as PowerPoint writes one
  let rid: string;
  [p, rid] = addRel(p, notesPart, E.HYPERLINK, "https://example.com/notes", true);
  p = edit(p, notesPart, (x) => { const r = deep(x, "a:r")[0]; r.kids[0] = el("a:rPr", { lang: "en-US" }, [el("a:hlinkClick", { "r:id": rid })]); });
  p = E.duplicateSlide(p, 1);
  const copy = deckInfo(p).slides[2];
  const copyNotes = relsOf(p, copy.part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  assert.notEqual(copyNotes, notesPart, "a notes page of its own");
  const xml = strFromU8(bytesOf(p, copyNotes)!);
  assert.match(xml, /type="sldNum"/, "its slide-number placeholder came along");
  assert.match(xml, new RegExp(`<a:hlinkClick r:id="${rid}"/>`));
  const rels = relsOf(p, copyNotes);
  assert.equal(rels.find((r) => r.id === rid)?.target, "https://example.com/notes", "the link's relationship came with it");
  assert.equal(rels.find((r) => r.type.endsWith("/slide"))?.part, copy.part, "it points back at the copy, not the original");
  assert.equal(relsOf(p, notesPart).find((r) => r.type.endsWith("/slide"))?.part, src.part, "the original's notes still point at the original");
  assert.equal(notesText(p, copy.part), notesText(p, src.part));
  ok(p); wellFormed(p);
});

test("3. deleting a slide that another slide links to takes the link off (the words stay) and its relationship with it", () => {
  let p = linkToSlide(basic(), 0, 2);
  const gone = deckInfo(p).slides[2].part, from = deckInfo(p).slides[0].part;
  p = E.deleteSlide(p, 2);
  assert.ok(!relsOf(p, from).some((r) => r.part === gone), "no relationship points at the deleted slide");
  assert.equal(deep(xmlOf(p, from), "a:hlinkClick").length, 0, "the link is gone");
  assert.equal(slideModel(p, 0).shapes.find((s) => s.kind === "sp")!.kind, "sp");
  assert.match(strFromU8(bytesOf(p, from)!), /Quarterly Review/, "its words are still there");
  ok(p); wellFormed(p);
});

test("4. a chart pasted into another deck brings its chart part, its workbook and its other parts, under new names", () => {
  const gen = open("gen.pptx");
  const at = deckInfo(gen).slides.findIndex((_, i) => slideModel(gen, i).shapes.some((s) => s.kind === "frame" && s.chart));
  const chart = slideModel(gen, at).shapes.find((s) => s.kind === "frame" && s.chart)!;
  const clip = E.copyShapes(gen, deckInfo(gen).slides[at].part, [chart.key])!;
  let p = basic();
  const part = deckInfo(p).slides[3].part;
  let keys: string[];
  [p, keys] = E.pasteShapes(p, part, clip);
  const frame = E.find(xmlOf(p, part)!, keys[0])!.el;
  const rid = deep(frame, "c:chart")[0].attrs["r:id"];
  const rel = relsOf(p, part).find((r) => r.id === rid)!;
  assert.ok(rel && has(p, rel.part), "the chart's relationship resolves to a chart part in this deck");
  assert.ok(relsOf(p, rel.part).some((r) => r.type.endsWith("/package") && has(p, r.part)), "with its embedded workbook");
  assert.ok((slideModel(p, 3).shapes.find((s) => s.key === keys[0]) as any).chart, "and it's drawn as a chart");
  ok(p); wellFormed(p);
});

test("5. a copied shape brings the namespaces its markup uses (a14:useLocalDpi, declared on the source slide's root)", () => {
  let src = basic();
  const sp = deckInfo(src).slides[3].part, pic = slideModel(src, 3).shapes[0].key;
  src = edit(src, sp, (x) => {
    const blip = deep(E.find(x, pic)!.el, "a:blip")[0];
    blip.kids = [el("a:extLst", {}, [el("a:ext", { uri: "{28A0092B-C50C-407E-A947-70E740481C1C}" }, [el("a14:useLocalDpi", { val: "0" })])])];
  });
  const clip = E.copyShapes(src, sp, [pic])!;
  let p = open("gen.pptx");
  const part = deckInfo(p).slides[0].part;
  assert.ok(!strFromU8(bytesOf(p, part)!).includes("xmlns:a14"), "the destination slide doesn't declare a14");
  [p] = E.pasteShapes(p, part, clip);
  const out: string[] = [];
  assert.equal(checkXml(strFromU8(bytesOf(p, part)!), undefined, out), null, "the slide is namespace-well-formed");
  assert.ok(out.includes("<{http://schemas.microsoft.com/office/drawing/2010/main}useLocalDpi"), "and a14:useLocalDpi is in a14's namespace");
  ok(p);
});

test("6. duplicating a slide that links to a slide with notes copies neither (a link is a reference) and ends", () => {
  let p = linkToSlide(basic(), 0, 1); // slide 2 has notes
  const before = names(p).length, target = deckInfo(p).slides[1].part;
  p = E.duplicateSlide(p, 0);
  assert.equal(deckInfo(p).slides.length, 6);
  const copy = deckInfo(p).slides[1].part;
  assert.ok(relsOf(p, copy).some((r) => r.type.endsWith("/slide") && r.part === target), "the copy links to the same slide");
  assert.equal(names(p).length, before + 2, "only the slide and its relationships are new");
  ok(p);
});

test("7. merged table cells stay true when a column or row is deleted or added", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  let key: string;
  [p, key] = E.addShape(p, part, { kind: "table", box: { x: 50, y: 50, w: 300, h: 90 }, rows: 3, cols: 3 });
  // row 2 merged across all three columns, and a 2 × 2 merge isn't there: keep it plain
  p = edit(p, part, (x) => { const tcs = every(every(deep(E.find(x, key)!.el, "a:tbl")[0], "a:tr")[1], "a:tc"); tcs[0].attrs.gridSpan = "3"; tcs[1].attrs.hMerge = "1"; tcs[2].attrs.hMerge = "1"; });
  const spans = (q: Pkg) => every(deep(E.find(xmlOf(q, part)!, key)!.el, "a:tbl")[0], "a:tr").map((tr) => every(tr, "a:tc").map((tc) => tc.attrs.gridSpan ? `s${tc.attrs.gridSpan}` : tc.attrs.hMerge ? "h" : tc.attrs.vMerge ? "v" : "."));
  const cols = (q: Pkg) => every(first(deep(E.find(xmlOf(q, part)!, key)!.el, "a:tbl")[0], "a:tblGrid"), "a:gridCol").length;
  let q = E.tableEdit(p, part, key, "delCol", 0, 1); // through an unmerged row
  assert.equal(cols(q), 2);
  assert.deepEqual(spans(q), [[".", "."], ["s2", "h"], [".", "."]], "the merge spans the two columns left");
  q = E.tableEdit(p, part, key, "delCol", 1, 0); // through the merge's first cell: the next one heads it
  assert.deepEqual(spans(q), [[".", "."], ["s2", "h"], [".", "."]]);
  q = E.tableEdit(p, part, key, "colRight", 0, 0); // a column inside the merge widens it
  assert.deepEqual(spans(q), [[".", ".", ".", "."], ["s4", "h", "h", "h"], [".", ".", ".", "."]]);
  // a vertical merge: column 0, rows 0–2
  let v = edit(p, part, (x) => { const trs = every(deep(E.find(x, key)!.el, "a:tbl")[0], "a:tr"); trs.forEach((tr, r) => { const tc = every(tr, "a:tc")[0]; for (const k of ["gridSpan", "hMerge", "vMerge", "rowSpan"]) delete tc.attrs[k]; for (const c of every(tr, "a:tc")) { delete c.attrs.gridSpan; delete c.attrs.hMerge; } if (r === 0) tc.attrs.rowSpan = "3"; else tc.attrs.vMerge = "1"; }); });
  v = E.tableEdit(v, part, key, "delRow", 0, 0);
  const vs = (q2: Pkg) => every(deep(E.find(xmlOf(q2, part)!, key)!.el, "a:tbl")[0], "a:tr").map((tr) => { const tc = every(tr, "a:tc")[0]; return tc.attrs.rowSpan ? `r${tc.attrs.rowSpan}` : tc.attrs.vMerge ? "v" : "."; });
  assert.deepEqual(vs(v), ["r2", "v"], "the next row heads the merge, now two rows tall");
  ok(q); ok(v);
  assert.ok((slideModel(q, 2).shapes.find((s) => s.key === key) as TableShape).cells.some((c) => c.colSpan === 4));
});

test("8. new shapes go before the shape tree's p:extLst, which stays last (duplicate, add, paste)", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  p = edit(p, part, (x) => { E.treeOf(x).kids.push(el("p:extLst", {}, [el("p:ext", { uri: "{53640926-AAD7-44D8-BBD7-CCE9431645EC}" })])); });
  const last = (q: Pkg) => { const kids = E.treeOf(xmlOf(q, part)!).kids.filter((k) => typeof k !== "string") as any[]; return kids[kids.length - 1].tag; };
  const key = slideModel(p, 2).shapes[0].key;
  let q: Pkg;
  [q] = E.duplicateShapes(p, part, [key]);
  assert.equal(last(q), "p:extLst");
  [q] = E.addShape(q, part, { kind: "text", box: { x: 0, y: 0, w: 100, h: 30 } });
  assert.equal(last(q), "p:extLst");
  [q] = E.pasteShapes(q, part, E.copyShapes(q, part, [key])!);
  assert.equal(last(q), "p:extLst");
  ok(q);
});

test("9. ungrouping gives each shape the group's fill it was using (a:grpFill) and the group's shadow", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  const shapes = slideModel(p, 2).shapes.filter((s) => s.kind === "sp" && !s.ph && s.layer === 2).slice(0, 2).map((s) => s.key);
  assert.equal(E.cantGroup(p, part, shapes), null);
  let g: string;
  [p, g] = E.groupShapes(p, part, shapes);
  p = edit(p, part, (x) => {
    const grp = E.find(x, g)!.el, gpr = first(grp, "p:grpSpPr")!;
    gpr.kids.push(el("a:solidFill", {}, [el("a:srgbClr", { val: "FF0000" })]), el("a:effectLst", {}, [el("a:outerShdw", { blurRad: 50800, dist: 38100, dir: 2700000 }, [el("a:prstClr", { val: "black" })])]));
    const child = every(grp, "p:sp")[0], pr = first(child, "p:spPr")!;
    pr.kids = pr.kids.filter((k) => typeof k === "string" || !/Fill$/.test(k.tag));
    pr.kids.splice(2, 0, el("a:grpFill"));
  });
  assert.equal((slideModel(p, 2).shapes.find((s) => s.key === g) as any).kids[0].fill.color, "#ff0000", "inside the group it shows the group's red");
  let keys: string[];
  [p, keys] = E.ungroupShapes(p, part, g);
  const child = E.find(xmlOf(p, part)!, keys[0])!.el;
  assert.equal(deep(child, "a:grpFill").length, 0);
  assert.equal(first(first(first(child, "p:spPr"), "a:solidFill"), "a:srgbClr")?.attrs.val, "FF0000", "it keeps the red as its own fill");
  assert.equal((slideModel(p, 2).shapes.find((s) => s.key === keys[0]) as any).fill.color, "#ff0000");
  assert.ok(first(first(child, "p:spPr"), "a:effectLst"), "and the group's shadow");
  ok(p); wellFormed(p);
});

test("guard: every edit the editor makes passes; the opened files themselves pass", () => {
  for (const f of ["ppt-basic.pptx", "rich.pptx", "gen.pptx"]) {
    const p = open(f);
    assert.deepEqual(packageProblems(p), [], f);
    ok(p);
    let q = E.duplicateSlide(p, 0);
    q = E.addSlide(q, deckInfo(q).layouts[0].part, 1);
    q = E.moveSlide(q, 0, 2);
    q = E.setNotes(q, deckInfo(q).slides[0].part, "A note");
    q = E.deleteSlide(q, 1);
    q = E.addSection(q, 1, "Later");
    assert.deepEqual(packageProblems(q), [], `${f} after editing`);
    ok(q);
    assert.ok(checkedSave(q).length > 1000);
  }
});

test("guard: a deck an edit left broken is refused with a plain sentence, and nothing is made", () => {
  const refuse = (p: Pkg, re: RegExp) => {
    const why = saveProblem(p);
    assert.ok(why, "refused");
    assert.match(why!, /^This presentation wasn't saved: /);
    assert.match(why!, re);
    assert.match(why!, /Nothing was written/);
    let bytes: Uint8Array | null = null;
    assert.throws(() => { bytes = checkedSave(p); }, (e: Error) => e.message === why);
    assert.equal(bytes, null, "no file was made");
  };
  const p = basic(), info = deckInfo(p), s1 = info.slides[0].part;
  // (a) a prefix nobody declared (one no namespace was ever given: the writer has none to declare); an r:id with no
  // relationship
  refuse(edit(p, s1, (x) => { E.treeOf(x).kids.splice(2, 0, el("zq:thing")); }), /broken XML .*zq.*never declared/);
  refuse(edit(p, s1, (x) => { deep(x, "a:rPr")[0].kids.push(el("a:hlinkClick", { "r:id": "rId99" })); }), /refers to r:id="rId99"/);
  // (b) a relationship to nothing; a part with no content type; two slides with one id; an id under 256
  let q: Pkg;
  [q] = addRel(p, s1, E.HYPERLINK, "ppt/slides/nowhere.xml");
  refuse(q, /points at ppt\/slides\/nowhere\.xml, which isn't there/);
  refuse(withParts(p, { "ppt/stray.bin": new Uint8Array([1, 2, 3]) }), /ppt\/stray\.bin has no content type/);
  refuse(edit(p, "ppt/presentation.xml", (x) => { const ids = deep(x, "p:sldId"); ids[1].attrs.id = ids[0].attrs.id; }), /two slides share the id/);
  refuse(edit(p, "ppt/presentation.xml", (x) => { deep(x, "p:sldId")[0].attrs.id = "12"; }), /slide ids start at 256/);
  // a slide with two layouts; a slide left out of the list; a notes page that points at the wrong slide
  [q] = addRel(p, s1, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout", info.layouts[1].part);
  refuse(q, /has 2 layouts/);
  refuse(edit(p, "ppt/presentation.xml", (x) => { const l = first(x, "p:sldIdLst")!; l.kids = l.kids.filter((k) => k !== deep(l, "p:sldId")[4]); }), /isn't in the slide list/);
  const notes = relsOf(p, info.slides[1].part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  refuse(edit(p, relsName(notes), (x) => { const r = every(x, "Relationship").find((e) => e.attrs.Type?.endsWith("/slide"))!; r.attrs.Target = "../slides/slide1.xml"; }), /doesn't point back at its slide/);
  // an orphan notes page
  refuse(setOverride(withParts(p, { "ppt/notesSlides/notesSlide9.xml": parse(`<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`) }), "ppt/notesSlides/notesSlide9.xml", "application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"), /belongs to no slide/);
});

test("guard: what the opened file already had isn't held against an edit", () => {
  // a file that arrives with a relationship to a missing picture still saves after an unrelated edit
  const [withDangle] = addRel(basic(), deckInfo(basic()).slides[0].part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", "ppt/media/missing.png");
  const opened = openPkg(savePkg(withDangle));
  assert.ok(packageProblems(opened).some((x) => /missing\.png/.test(x)), "the problem is there in the file");
  const edited = E.setNotes(opened, deckInfo(opened).slides[2].part, "Edited");
  assert.equal(saveProblem(edited), null);
});

// ── Round 2 ──────────────────────────────────────────────
// a table's cells as PowerPoint writes merges: "rs2 gs2" heads a merge, "rs2 h" the rest of its first row, "gs2 v" the
// rest of its first column, "h v" inside; "" a plain cell
const spanOf = (tc: any) => ["rowSpan", "gridSpan", "hMerge", "vMerge"].filter((k) => tc.attrs[k]).map((k) => (k === "rowSpan" ? `rs${tc.attrs[k]}` : k === "gridSpan" ? `gs${tc.attrs[k]}` : k === "hMerge" ? "h" : "v")).join(" ");
const tableSpans = (p: Pkg, part: string, key: string) => every(deep(E.find(xmlOf(p, part)!, key)!.el, "a:tbl")[0], "a:tr").map((tr) => every(tr, "a:tc").map(spanOf));
// the reference: which merge owns each cell, changed the way a row or column insert or delete changes the grid
type Owners = (string | null)[][];
function expectSpans(o: Owners): string[][] {
  const box = new Map<string, { r: number; c: number; r2: number; c2: number }>();
  o.forEach((row, r) => row.forEach((id, c) => { if (!id) return; const b = box.get(id); if (!b) box.set(id, { r, c, r2: r, c2: c }); else { b.r = Math.min(b.r, r); b.c = Math.min(b.c, c); b.r2 = Math.max(b.r2, r); b.c2 = Math.max(b.c2, c); } }));
  return o.map((row, r) => row.map((id, c) => {
    const b = id ? box.get(id)! : null;
    if (!b) return "";
    const rs = b.r2 - b.r + 1, cs = b.c2 - b.c + 1;
    if (rs === 1 && cs === 1) return "";
    return [r === b.r && rs > 1 ? `rs${rs}` : "", c === b.c && cs > 1 ? `gs${cs}` : "", c > b.c ? "h" : "", r > b.r ? "v" : ""].filter(Boolean).join(" ");
  }));
}
function applyOwners(o: Owners, op: string, row: number, col: number): Owners {
  const g = o.map((r) => [...r]);
  if (op === "rowAbove" || op === "rowBelow") { const at = row + (op === "rowBelow" ? 1 : 0); g.splice(at, 0, g[0].map((_, c) => (at > 0 && at < g.length && g[at - 1][c] && g[at - 1][c] === g[at][c] ? g[at][c] : null))); }
  else if (op === "colLeft" || op === "colRight") { const at = col + (op === "colRight" ? 1 : 0); for (const r of g) r.splice(at, 0, at > 0 && at < r.length && r[at - 1] && r[at - 1] === r[at] ? r[at] : null); }
  else if (op === "delRow") g.splice(row, 1);
  else if (op === "delCol") for (const r of g) r.splice(col, 1);
  return g;
}

test("R2-1. merges are rectangles: 1×N, N×1 and 2×2 merges stay whole through inserts and deletes before, inside and after them", () => {
  const shapes: [string, [number, number, number, number]][] = [["1×2", [1, 1, 1, 2]], ["2×1", [1, 1, 2, 1]], ["2×2", [1, 1, 2, 2]], ["3×3 corner", [0, 0, 3, 3]]];
  let cases = 0;
  for (const [name, [r0, c0, rs, cs]] of shapes) {
    let p = basic();
    const part = deckInfo(p).slides[2].part;
    let key: string;
    [p, key] = E.addShape(p, part, { kind: "table", box: { x: 40, y: 40, w: 400, h: 160 }, rows: 4, cols: 4 });
    const owners: Owners = Array.from({ length: 4 }, (_, r) => Array.from({ length: 4 }, (_, c) => (r >= r0 && r < r0 + rs && c >= c0 && c < c0 + cs ? "m" : null)));
    // the merge written the way PowerPoint writes it
    p = edit(p, part, (x) => { const want = expectSpans(owners); every(deep(E.find(x, key)!.el, "a:tbl")[0], "a:tr").forEach((tr, r) => every(tr, "a:tc").forEach((tc, c) => { for (const bit of want[r][c].split(" ").filter(Boolean)) { if (bit === "h") tc.attrs.hMerge = "1"; else if (bit === "v") tc.attrs.vMerge = "1"; else tc.attrs[bit.startsWith("rs") ? "rowSpan" : "gridSpan"] = bit.slice(2); } })); });
    assert.deepEqual(tableSpans(p, part, key), expectSpans(owners), `${name} as written`);
    for (const op of ["rowAbove", "rowBelow", "colLeft", "colRight", "delRow", "delCol"]) for (const at of [0, 1, 2, 3]) {
      const q = E.tableEdit(p, part, key, op as any, at, at);
      assert.deepEqual(tableSpans(q, part, key), expectSpans(applyOwners(owners, op, at, at)), `${name}: ${op} at ${at}`);
      cases++;
    }
  }
  assert.equal(cases, 96);
});

test("R2-2. deleting an animated shape takes its animation with it, and a new shape never takes its id", async () => {
  const { slideAnim } = await import("../src/office/deck/pptx/anim.ts");
  let p = open("rich.pptx");
  const part = deckInfo(p).slides[4].part;
  const target = slideModel(p, 4).shapes.find((s) => s.id === "3")!;
  assert.ok(deep(xmlOf(p, part), "p:spTgt").some((t) => t.attrs.spid === "3"), "shape 3 is animated");
  p = E.removeShapes(p, part, [target.key]);
  const x = xmlOf(p, part)!;
  assert.ok(!deep(x, "p:spTgt").some((t) => t.attrs.spid === "3") && !deep(x, "p:bldP").some((t) => t.attrs.spid === "3"), "no animation names it");
  assert.ok(deep(x, "p:par").every((par) => !first(par, "p:cTn") || elsOf(first(first(par, "p:cTn"), "p:childTnLst")).length || !first(first(par, "p:cTn"), "p:childTnLst")), "no empty group is left behind");
  slideAnim(x); // still reads
  let k: string;
  [p, k] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 100, h: 30 }, text: "New" });
  const id = slideModel(p, 4).shapes.find((s) => s.key === k)!.id;
  assert.notEqual(id, "3");
  assert.ok(Number(id) > Math.max(...deep(xmlOf(open("rich.pptx"), part), "p:cNvPr").map((c) => Number(c.attrs.id))), "above every id the slide had");
  assert.ok(!deep(xmlOf(p, part), "p:spTgt").some((t) => t.attrs.spid === id));
  ok(p); wellFormed(p);
});
const elsOf = (x: any) => (x?.kids ?? []).filter((k: any) => typeof k !== "string");

test("R2-3. a copied connector follows the copies of the shapes it joins, and lets go of shapes that weren't copied", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  let a: string, b: string;
  [p, a] = E.addShape(p, part, { kind: "shape", prst: "rect", box: { x: 50, y: 50, w: 80, h: 40 } });
  [p, b] = E.addShape(p, part, { kind: "shape", prst: "ellipse", box: { x: 300, y: 50, w: 80, h: 40 } });
  const idOf = (q: Pkg, k: string) => deep(E.find(xmlOf(q, part)!, k)!.el, "p:cNvPr")[0].attrs.id;
  const ia = idOf(p, a), ib = idOf(p, b);
  let c: string;
  [p, c] = E.addShape(p, part, { kind: "line", box: { x: 130, y: 70, w: 170, h: 0 } });
  p = edit(p, part, (x) => { const cx = deep(E.find(x, c)!.el, "p:cNvCxnSpPr")[0] ?? deep(E.find(x, c)!.el, "p:cNvSpPr")[0]; cx.tag = "p:cNvCxnSpPr"; cx.kids = [el("a:stCxn", { id: ia, idx: 3 }), el("a:endCxn", { id: ib, idx: 1 })]; });
  const ends = (q: Pkg, k: string) => { const e = E.find(xmlOf(q, part)!, k)!.el; return [deep(e, "a:stCxn")[0]?.attrs.id ?? null, deep(e, "a:endCxn")[0]?.attrs.id ?? null]; };
  let keys: string[];
  [p, keys] = E.duplicateShapes(p, part, [a, b, c]);
  assert.deepEqual(ends(p, keys[2]), [idOf(p, keys[0]), idOf(p, keys[1])], "the copy joins the copies");
  assert.deepEqual(ends(p, c), [ia, ib], "the original still joins the originals");
  [p, keys] = E.duplicateShapes(p, part, [c]);
  assert.deepEqual(ends(p, keys[0]), [null, null], "alone, the copy lets go");
  [p, keys] = E.pasteShapes(p, part, E.copyShapes(p, part, [a, c])!);
  assert.deepEqual(ends(p, keys[1]), [idOf(p, keys[0]), null], "pasted with one of its ends: joined to that one only");
  ok(p);
});

test("R2-4. replacing without case uses the original's own offsets (İ folds to two letters)", async () => {
  const F = await import("../src/office/deck/pptx/find.ts");
  const run = (t: string) => [{ pPr: null, end: null, runs: [{ text: t, rPr: null }] }];
  assert.equal(F.replaceIn(run("İstanbul"), "a", "e", {})[0][0].runs[0].text, "İstenbul");
  assert.equal(F.replaceIn(run("İSTANBUL and İstanbul"), "istanbul", "X", {})[0][0].runs[0].text, "İSTANBUL and İstanbul", "dotless and dotted i aren't the same letter");
  assert.equal(F.replaceIn(run("ẞtraße groß"), "groß", "big", {})[0][0].runs[0].text, "ẞtraße big");
  assert.deepEqual(F.matches("Ünïcode İİ ok", "ok"), [[11, 13]]);
  assert.deepEqual(F.matches("İs", "i"), [], "half of İ's fold isn't a match");
});

test("R2-5. the save check counts: one more of a problem the file already had is refused", () => {
  // a file that arrives with one link to a missing relationship
  let p = basic();
  const part = deckInfo(p).slides[0].part;
  p = edit(p, part, (x) => { deep(x, "a:rPr")[0].kids.push(el("a:hlinkClick", { "r:id": "rId99" })); });
  const opened = openPkg(savePkg(p));
  assert.equal(saveProblem(E.setNotes(opened, deckInfo(opened).slides[2].part, "Edited")), null, "an unrelated edit saves");
  const key = slideModel(opened, 0).shapes[0].key;
  const [twice] = E.duplicateShapes(opened, part, [key]);
  assert.match(saveProblem(twice) ?? "", /refers to r:id="rId99"/, "a second broken link is refused");
  // and the same for the package's problems: a second relationship to the same missing part
  const [dangle] = addRel(basic(), part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", "ppt/media/missing.png");
  const o2 = openPkg(savePkg(dangle));
  const [again] = addRel(o2, part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", "ppt/media/missing.png");
  assert.match(saveProblem(again) ?? "", /missing\.png, which isn't there/);
});

// ── Round 3 ──────────────────────────────────────────────
// a stand-in DOM, just what read-editor.ts touches
class FText { nodeType = 3; nodeName = "#text"; parentElement: FEl | null = null; childNodes: any[] = []; data: string; constructor(data: string) { this.data = data; } get textContent() { return this.data; } get parentNode() { return this.parentElement; } deleteData(at: number, n: number) { this.data = this.data.slice(0, at) + this.data.slice(at + n); } }
class FEl {
  nodeType = 1; parentElement: FEl | null = null; childNodes: any[] = []; dataset: Record<string, string> = {}; tagName: string;
  constructor(tagName: string, kids: (FEl | FText)[] = [], data: Record<string, string> = {}) { this.tagName = tagName; this.dataset = data; for (const k of kids) { k.parentElement = this; this.childNodes.push(k); } }
  get nodeName() { return this.tagName; }
  get textContent(): string { return this.childNodes.map((c: any) => c.textContent).join(""); }
  closest(sel: string) { const a = /^\[data-(\w+)\]$/.exec(sel)?.[1]; let e: FEl | null = this; while (e && !(a && e.dataset[a] !== undefined)) e = e.parentElement; return e; }
}
const readEd = async (root: FEl, orig: EPara[]) => (await import("../src/office/deck/pptx/read-editor.ts")).readEditor(root as any, orig);

test("R3-1. deleting a video takes only its media node; deleting an animated shape leaves the video's", () => {
  let p = open("rich.pptx");
  const part = deckInfo(p).slides[4].part;
  // a video beside the main sequence, as PowerPoint writes one: shape 9 and its p:video media node
  p = edit(p, part, (x) => {
    E.treeOf(x).kids.push(frag(`<p:pic><p:nvPicPr><p:cNvPr id="9" name="Video 8"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip/></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1270000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`));
    const root = deep(x, "p:childTnLst")[0];
    root.kids.push(frag(`<p:video><p:cMediaNode vol="80000"><p:cTn id="20" fill="hold" display="0"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="9"/></p:tgtEl></p:cMediaNode></p:video>`));
  });
  const ids = (q: Pkg) => deep(xmlOf(q, part), "p:spTgt").map((t) => t.attrs.spid);
  const video = slideModel(p, 4).shapes.find((s) => s.id === "9")!.key, sub = slideModel(p, 4).shapes.find((s) => s.id === "3")!.key;
  const noVideo = E.removeShapes(p, part, [video]);
  assert.deepEqual(ids(noVideo), ["3", "3"], "shape 3's fade is still there");
  assert.equal(deep(xmlOf(noVideo, part), "p:video").length, 0, "the video's media node went");
  assert.equal(deep(xmlOf(noVideo, part), "p:bldP").length, 1);
  const noFade = E.removeShapes(p, part, [sub]);
  assert.deepEqual(ids(noFade), ["9"], "the video's media node stays");
  assert.ok(first(xmlOf(noFade, part), "p:timing"), "p:timing stays while a target remains");
  assert.equal(deep(xmlOf(noFade, part), "p:seq").length, 0, "the main sequence it emptied went");
  assert.equal(deep(xmlOf(noFade, part), "p:bldP").length, 0);
  ok(noVideo); ok(noFade);
});

test("R3-2. editing notes keeps an equation (a piece with no words) where it was", async () => {
  const { parasFromEdit } = await import("../src/office/deck/pptx/text.ts");
  const eq = frag(`<mc:AlternateContent><mc:Choice Requires="a14"/><mc:Fallback/></mc:AlternateContent>`);
  const old: EPara[] = [{ pPr: null, end: null, runs: [{ text: "Formula: ", rPr: null }, { text: "", rPr: null, raw: eq }] }, { pPr: null, end: null, runs: [{ text: "Next line", rPr: null }] }];
  const shape = (ps: EPara[]) => ps.map((q) => q.runs.map((r) => (r.raw ? "[eq]" : r.text)).join(""));
  assert.deepEqual(shape(parasFromEdit(old, "Formula: updated \nNext line")), ["Formula: [eq]updated ", "Next line"], "typed after it: it stays with the words before it");
  assert.deepEqual(shape(parasFromEdit(old, "updated Formula: \nNext line")).slice(0, 1), ["updated Formula: [eq]"], "typed before the words: it stays after them");
  assert.deepEqual(shape(parasFromEdit(old, "Formula: \nNext line, edited")), ["Formula: [eq]", "Next line, edited"], "another line edited: untouched");
  // through the notes page
  let p = basic();
  const part = deckInfo(p).slides[1].part;
  p = E.setNotes(p, part, old);
  p = E.setNotes(p, part, "Formula: updated \nNext line");
  const notes = relsOf(p, part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  assert.equal(deep(xmlOf(p, notes), "mc:AlternateContent").length, 1, "the equation is still in the notes");
});

test("R3-3. ungrouping moves every form of a shape written in mc:AlternateContent", () => {
  let p = open("rich.pptx");
  const part = deckInfo(p).slides[1].part;
  const g = slideModel(p, 1).shapes.find((s) => s.kind === "grp")!.key;
  const childXf = (q: Pkg, k: string) => { const e = E.find(xmlOf(q, part)!, k)!.el; const forms = e.tag === "mc:AlternateContent" ? elsOf(e).flatMap(elsOf) : [e]; return forms.map((f: any) => { const xf = deep(f, "a:xfrm")[0]; return [xf.attrs.rot ?? "0", ...["a:off", "a:ext"].flatMap((t) => Object.values(first(xf, t)!.attrs))].join(","); }); };
  // the same child, plain and wrapped in two forms
  const [plain, pk] = E.ungroupShapes(p, part, g);
  const want = childXf(plain, pk[0])[0];
  p = edit(p, part, (x) => {
    const grp = E.find(x, g)!.el, i = grp.kids.findIndex((k: any) => typeof k !== "string" && /^p:(sp|pic|cxnSp)$/.test(k.tag));
    const kid = grp.kids[i] as any;
    const alt = el("mc:AlternateContent", { "xmlns:mc": "http://schemas.openxmlformats.org/markup-compatibility/2006" }, [el("mc:Choice", { "xmlns:a14": "http://schemas.microsoft.com/office/drawing/2010/main", Requires: "a14" }, [JSON.parse(JSON.stringify(kid))]), el("mc:Fallback", {}, [JSON.parse(JSON.stringify(kid))])]);
    grp.kids[i] = alt;
  });
  const [after, wk] = E.ungroupShapes(p, part, g);
  assert.deepEqual(childXf(after, wk[0]), [want, want], "both forms land where the plain one does, turned and scaled with the group");
  ok(after);
});

test("R3-4. a line break the author put at the end of a paragraph survives formatting; the browser's placeholder doesn't", async () => {
  const orig: EPara[] = [{ pPr: null, end: null, runs: [{ text: "Heading", rPr: el("a:rPr", { lang: "en-US" }) }, { text: "", br: true, rPr: el("a:rPr", { lang: "en-US" }) }] }];
  // as the editor builds it: the author's <br> marked, a zero-width line after it
  const built = new FEl("ROOT", [new FEl("DIV", [new FEl("SPAN", [new FText("Heading")], { k: "0:0" }), new FEl("BR", [], { k: "0:1", br: "1" }), new FEl("SPAN", [new FText("\u200b")], { zw: "1" })], { p: "0" })]);
  const read = await readEd(built, orig);
  assert.deepEqual(read[0].runs.map((r) => (r.br ? "<br>" : r.text)), ["Heading", "<br>"]);
  // bold on it all, as the toolbar does: the break is written back
  const tb = parse(`<p:txBody><a:bodyPr/></p:txBody>`);
  writeParas(tb, (await import("../src/office/deck/pptx/text.ts")).formatRuns(read, null, (r) => { r.attrs.b = "1"; }));
  assert.equal(deep(tb, "a:br").length, 1);
  // a <br> the browser added at the end (no mark) is only its placeholder
  const typed = new FEl("ROOT", [new FEl("DIV", [new FEl("SPAN", [new FText("Heading")], { k: "0:0" }), new FEl("BR")], { p: "0" })]);
  assert.deepEqual((await readEd(typed, [{ ...orig[0], runs: [orig[0].runs[0]] }]))[0].runs.map((r) => (r.br ? "<br>" : r.text)), ["Heading"]);
});

test("R3-5. a slide-number field on a moved slide stays a field through editing, with its new number cached", async () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  // a text box with a slide-number field (cached 3), then the slide moved to 4th
  let key: string;
  [p, key] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 100, h: 30 } });
  p = edit(p, part, (x) => { const tb = deep(E.find(x, key)!.el, "p:txBody")[0]; tb.kids = tb.kids.filter((k: any) => typeof k === "string" || k.tag !== "a:p"); tb.kids.push(frag(`<a:p><a:r><a:rPr lang="en-US"/><a:t>Slide </a:t></a:r><a:fld id="{1}" type="slidenum"><a:rPr lang="en-US"/><a:t>3</a:t></a:fld></a:p>`)); });
  p = E.moveSlide(p, 2, 3);
  const run = (slideModel(p, 3).shapes.find((s) => s.key === key) as any).body.paras[0].runs[1];
  assert.deepEqual([run.text, run.fld], ["4", true], "drawn as 4, known as a field");
  // the editor shows it as a whole field; formatting it all bold reads it back and writes it
  const orig = E.shapeParas(p, part, key);
  const dom = new FEl("ROOT", [new FEl("DIV", [new FEl("SPAN", [new FText("Slide ")], { k: "0:0" }), new FEl("SPAN", [new FText("4")], { k: "0:1", fld: "1" })], { p: "0" })]);
  const read = await readEd(dom, orig);
  const T = await import("../src/office/deck/pptx/text.ts");
  p = E.setParas(p, part, key, T.formatRuns(read, null, (r) => { r.attrs.b = "1"; }));
  const fld = deep(E.find(xmlOf(p, part)!, key)!.el, "a:fld")[0];
  assert.ok(fld, "still a field");
  assert.equal(fld.attrs.type, "slidenum");
  assert.equal(deep(fld, "a:t")[0].kids.join(""), "4", "with what it shows now cached");
  assert.equal(first(fld, "a:rPr")!.attrs.b, "1", "and the formatting on it");
  ok(p);
});

// ── Round 4 ──────────────────────────────────────────────
test("R4-1. the text being typed follows its shape's id: reordered, grouped, deleted, it never lands in another shape", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  let alpha: string, beta: string;
  [p, alpha] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 100, h: 30 }, text: "Alpha" });
  [p, beta] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 60, w: 100, h: 30 }, text: "Beta" });
  const idOf = (k: string) => deep(E.find(xmlOf(p, part)!, k)!.el, "p:cNvPr")[0].attrs.id;
  const ia = idOf(alpha), ib = idOf(beta), editing = { key: alpha, id: ia };
  const textOf = (q: Pkg, k: string) => deep(E.find(xmlOf(q, part)!, k)!.el, "a:t").map((x) => x.kids.join("")).join("");
  // Arrange → Send to back while typing in Alpha: every shape after it moves up one place
  let keys: string[];
  [p, keys] = E.reorder(p, part, [alpha], "back");
  assert.notEqual(keys[0], alpha);
  assert.equal(textOf(p, alpha), "", "Alpha's old place now holds another shape");
  const t = E.retarget(p, part, editing)!;
  assert.equal(t.key, keys[0], "the text follows Alpha to its new place");
  p = E.setParas(p, part, t.key, [{ pPr: null, end: null, runs: [{ text: "Alpha!", rPr: null }] }]);
  assert.equal(textOf(p, E.keyOfId(xmlOf(p, part)!, ia)!), "Alpha!");
  assert.equal(textOf(p, E.keyOfId(xmlOf(p, part)!, ib)!), "Beta", "Beta untouched");
  // grouped with Beta: the text is inside the group now; the group deleted: no text editor
  let g: string;
  [p, g] = E.groupShapes(p, part, [E.keyOfId(xmlOf(p, part)!, ia)!, E.keyOfId(xmlOf(p, part)!, ib)!]);
  assert.match(E.retarget(p, part, editing)!.key, new RegExp(`^${g}/\\d+$`));
  p = E.removeShapes(p, part, [g]);
  assert.equal(E.retarget(p, part, editing), null);
});

test("R4-2. joining notes lines or replacing the words before an equation keeps every equation", () => {
  const eqx = (n: number) => `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><mc:Choice Requires="a14"><a14:m><a:t>${n}</a:t></a14:m></mc:Choice><mc:Fallback><a:r><a:rPr lang="en-US"/><a:t>[${n}]</a:t></a:r></mc:Fallback></mc:AlternateContent>`;
  const notesWith = (paras: string) => {
    let p = basic();
    const part = deckInfo(p).slides[1].part, notes = relsOf(p, part).find((r) => r.type.endsWith("/notesSlide"))!.part;
    p = edit(p, notes, (x) => { const tb = deep(x, "p:txBody")[0]; tb.kids = tb.kids.filter((k: any) => typeof k === "string" || k.tag !== "a:p"); for (const ap of paras.split("|")) tb.kids.push(frag(`<a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${ap}</a:p>`)); });
    return { p, part, notes };
  };
  const count = (q: Pkg, n: string) => deep(xmlOf(q, n), "mc:AlternateContent").length;
  let { p, part, notes } = notesWith(`<a:r><a:rPr lang="en-US"/><a:t>A</a:t></a:r>${eqx(1)}|<a:r><a:rPr lang="en-US"/><a:t>B</a:t></a:r>${eqx(2)}`);
  assert.equal(notesText(p, part), "A\nB");
  p = E.setNotes(p, part, "AB");
  assert.equal(count(p, notes), 2, "both equations after joining the lines");
  ({ p, part, notes } = notesWith(`<a:r><a:rPr lang="en-US"/><a:t>Old</a:t></a:r>${eqx(1)}`));
  p = E.setNotes(p, part, "New");
  assert.equal(count(p, notes), 1, "the equation after the words that replaced its words");
  ({ p, part, notes } = notesWith(`<a:r><a:rPr lang="en-US"/><a:t>X</a:t></a:r>|<a:r><a:rPr lang="en-US"/><a:t>Y</a:t></a:r>${eqx(1)}|<a:r><a:rPr lang="en-US"/><a:t>Z</a:t></a:r>`));
  p = E.setNotes(p, part, "X\nZ");
  assert.equal(count(p, notes), 0, "its words on both sides deleted with its paragraph: it goes too");
  ok(p);
  // two edits far apart in one save (a join near the top, words typed at the bottom): every stretch is its own change,
  // so the equations, the empty field and the untouched line between them stay
  const fld = `<a:fld id="{5C3E8D2A-1111-4222-8333-944455556666}" type="datetime1"><a:rPr lang="en-US"/><a:t></a:t></a:fld>`;
  ({ p, part, notes } = notesWith(`<a:r><a:rPr lang="en-US"/><a:t>Area </a:t></a:r>${eqx(1)}|<a:r><a:rPr lang="en-US"/><a:t>and </a:t></a:r>${eqx(2)}|<a:r><a:rPr lang="en-US"/><a:t>Today: </a:t></a:r>${fld}|<a:r><a:rPr lang="en-US"/><a:t>Second</a:t></a:r>`));
  const body = (q: Pkg) => every(deep(xmlOf(q, notes), "p:txBody")[0], "a:p");
  const today = writeEl(body(p)[2]);
  p = E.setNotes(p, part, "Area and \nToday: \nSecond, changed");
  const ps = body(p);
  assert.equal(ps.length, 3);
  assert.deepEqual(ps[0].kids.filter(isX).map((k) => (k.tag === "a:r" ? deep(k, "a:t")[0].kids.join("") : k.tag)).filter((t) => t !== "a:endParaRPr"), ["Area ", "mc:AlternateContent", "and ", "mc:AlternateContent"], "both equations, each after its own words");
  assert.equal(writeEl(ps[1]), today, "the line between the two changes goes back exactly, its empty field in it");
  ok(p);
});

test("R4-2b. the notes diff is a true character diff: every stretch that changed, and nothing else", () => {
  const lcs = (a: string, b: string) => { const L = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1)); for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]); return L[0][0]; };
  let seed = 7;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const str = (n: number) => Array.from({ length: rnd(n) }, () => "ab\nc"[rnd(4)]).join("");
  for (let t = 0; t < 3000; t++) {
    const a = str(14), b = rnd(2) ? str(14) : a.slice(0, 3) + str(4) + a.slice(5);
    let out = "", i = 0, edits = 0, n = 0;
    for (const [os, oe, ns, ne] of hunksOf(a, b)) { assert.ok(n++ ? os > i : os >= 0, "stretches apart, in order"); out += a.slice(i, os) + b.slice(ns, ne); i = oe; edits += oe - os + ne - ns; }
    out += a.slice(i);
    assert.equal(out, b, JSON.stringify([a, b]));
    assert.equal(edits, a.length + b.length - 2 * lcs(a, b), "as few edits as can be");
  }
  assert.deepEqual(hunksOf("Area \nand \nToday: \nSecond", "Area and \nToday: \nSecond, changed"), [[5, 6, 5, 5], [25, 25, 24, 33]], "the line end taken out, the words typed after the last: two stretches");
  // (round 15: no cap on what it pairs; a change too long to take on is refused, words added or taken away alone never)
  assert.throws(() => hunksOf("x".repeat(DIFF_MAX / 2 + 1), "y".repeat(DIFF_MAX / 2)), /Too much changed at once to keep the formatting/);
  assert.deepEqual(hunksOf("", "y".repeat(3 * DIFF_MAX)), [[0, 0, 0, 3 * DIFF_MAX]]);
  assert.deepEqual(hunksOf("x".repeat(3 * DIFF_MAX), "x"), [[1, 3 * DIFF_MAX, 1, 1]]);
});

test("R4-3. a field is one piece: the word at a caret beside, before or inside it is the whole field, formatted and kept", () => {
  const x = parse(`<p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US"/><a:t>Date: </a:t></a:r><a:fld id="{D}" type="datetime1"><a:rPr lang="en-US"/><a:t>2026</a:t></a:fld><a:r><a:rPr lang="en-US"/><a:t> end</a:t></a:r></a:p></p:txBody>`);
  const paras = readParas(x);
  for (const [o, what] of [[10, "after"], [6, "before"], [8, "inside"]] as const) {
    const range = wordAt(paras, { p: 0, o });
    assert.deepEqual(range, { from: { p: 0, o: 6 }, to: { p: 0, o: 10 } }, `caret ${what} the field`);
    const out = formatRuns(paras, range, (r) => { r.attrs.b = "1"; });
    const tb = parse(`<p:txBody><a:bodyPr/></p:txBody>`);
    writeParas(tb, out);
    const fld = deep(tb, "a:fld")[0];
    assert.ok(fld, `still a field (${what})`);
    assert.equal(first(fld, "a:rPr")!.attrs.b, "1");
    assert.equal(deep(tb, "a:t").map((t) => t.kids.join("")).join("|"), "Date: |2026| end", "the words around it untouched");
  }
  // a selection that ends inside the field formats the field whole
  const half = formatRuns(paras, { from: { p: 0, o: 0 }, to: { p: 0, o: 8 } }, (r) => { r.attrs.b = "1"; });
  assert.ok(half[0].runs[1].fld && half[0].runs[1].text === "2026" && half[0].runs[1].rPr!.attrs.b === "1");
});

test("R4-4. an empty cached field survives an edit elsewhere in the notes, and an untouched paragraph goes back exactly", () => {
  let p = basic();
  const part = deckInfo(p).slides[1].part, notes = relsOf(p, part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  const first1 = `<a:p><a:pPr marL="0"/><a:r><a:rPr lang="en-US" dirty="0"/><a:t>Today: </a:t></a:r><a:fld id="{5C3E8D2A-1111-4222-8333-944455556666}" type="datetime1"><a:rPr lang="en-US"/><a:t></a:t></a:fld><a:endParaRPr lang="en-GB"/></a:p>`;
  p = edit(p, notes, (x) => { const tb = deep(x, "p:txBody")[0]; tb.kids = tb.kids.filter((k: any) => typeof k === "string" || k.tag !== "a:p"); tb.kids.push(frag(first1.replace("<a:p>", `<a:p>`)), frag(`<a:p><a:r><a:rPr lang="en-US"/><a:t>Second</a:t></a:r></a:p>`)); });
  const before = writeEl(deep(xmlOf(p, notes), "a:p")[0]);
  p = E.setNotes(p, part, "Today: \nSecond, changed");
  const after = deep(xmlOf(p, notes), "a:p");
  assert.equal(deep(after[0], "a:fld").length, 1, "the empty field is still there");
  assert.equal(writeEl(after[0]), before, "the paragraph nobody touched is written back exactly");
  assert.match(writeEl(after[1]), /Second, changed/);
  // writeParas itself keeps an empty field
  const tb = parse(`<p:txBody><a:bodyPr/></p:txBody>`);
  writeParas(tb, [{ pPr: null, end: null, runs: [{ text: "", rPr: null, fld: frag(`<a:fld id="{1}" type="slidenum"><a:t></a:t></a:fld>`) }] }]);
  assert.equal(deep(tb, "a:fld").length, 1);
  ok(p);
});

// ── Round 5 ──────────────────────────────────────────────
test("R5-1. a new text box is typed in by its id from the start: sent to the back while typing, it never writes into another shape", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part, x = () => xmlOf(p, part)!;
  const textOf = (k: string) => deep(E.find(x(), k)!.el, "a:t").map((t) => t.kids.join("")).join("");
  let beta: string, alpha: string;
  [p, beta] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 60, w: 100, h: 30 }, text: "Beta" });
  const betaId = E.idOfKey(x(), beta)!;
  // Insert → Text box: the new box has its id at once, and typing starts in it by that id (as the editor's deferred
  // start does), not by whatever an older drawing had at its place
  [p, alpha] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 100, h: 30 } });
  const id = E.idOfKey(x(), alpha);
  assert.ok(id && id !== betaId, "the new box has an id of its own from the moment it's made");
  const t = E.textTarget(p, part, { key: alpha, id })!;
  assert.deepEqual(t, { key: alpha, id, part });
  p = E.setParas(p, part, t.key, [{ pPr: null, end: null, runs: [{ text: "Alpha", rPr: null }] }]);
  // Arrange → Send to back while typing, then "!"
  [p] = E.reorder(p, part, [E.retarget(p, part, t)!.key], "back");
  assert.equal(textOf(alpha), "Beta", "the box's old place holds Beta now: typing by place would write into it");
  const now = E.retarget(p, part, t)!;
  p = E.setParas(p, part, now.key, [{ pPr: null, end: null, runs: [{ text: "Alpha!", rPr: null }] }]);
  assert.equal(textOf(E.keyOfId(x(), id!)!), "Alpha!");
  assert.equal(textOf(E.keyOfId(x(), betaId)!), "Beta", "Beta untouched");
  // never a place without an id: retargeting closes the editor, starting refuses
  assert.equal(E.retarget(p, part, { key: now.key }), null, "no id: no guessing by place");
  const bare = edit(p, part, (s) => { delete deep(E.find(s, now.key)!.el, "p:cNvPr")[0].attrs.id; });
  assert.equal(E.textTarget(bare, part, { key: now.key }), null, "a shape with no id isn't typed in");
  assert.equal(E.textTarget(p, part, { key: now.key, id: "99999" }), null, "a shape that's gone isn't either");
  // every way the OS makes a shape gives it its own id there and then
  const png = bytesOf(basic(), "ppt/media/image1.png")!;
  for (const ns of [{ kind: "shape", prst: "rect", box: { x: 0, y: 0, w: 50, h: 50 } }, { kind: "line", box: { x: 0, y: 0, w: 50, h: 0 } }, { kind: "picture", box: { x: 0, y: 0, w: 50, h: 50 }, bytes: png, ext: "png" }, { kind: "table", box: { x: 0, y: 0, w: 200, h: 60 }, rows: 2, cols: 2 }] as E.NewShape[]) [p] = E.addShape(p, part, ns);
  let keys: string[];
  [p, keys] = E.duplicateShapes(p, part, [now.key]);
  [p] = E.pasteShapes(p, part, E.copyShapes(p, part, keys)!, 9, 9);
  [p] = E.groupShapes(p, part, keys);
  const ids = deep(E.treeOf(x()), "p:cNvPr").map((c) => c.attrs.id);
  assert.ok(ids.every((v) => v && Number(v) > 0), "every shape has an id");
  assert.equal(new Set(ids).size, ids.length, "and no two share one");
  ok(p);
});

test("R5-2. typing on a slide keeps an empty cached field: the editor has it, reads it back and splitBreaks keeps it", async () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  let k: string;
  [p, k] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 300, h: 30 }, text: "x" });
  p = edit(p, part, (s) => { const tb = deep(E.find(s, k)!.el, "p:txBody")[0]; tb.kids = tb.kids.filter((c: any) => typeof c === "string" || c.tag !== "a:p"); tb.kids.push(frag(`<a:p><a:r><a:rPr lang="en-US"/><a:t>Today: </a:t></a:r><a:fld id="{5C3E8D2A-1111-4222-8333-944455556666}" type="datetime1"><a:rPr lang="en-US"/><a:t/></a:fld></a:p>`)); });
  // the model hands the editor the field even with nothing cached, so it gets a span of its own
  const runs = (slideModel(p, 2).shapes.find((s) => s.key === k) as any).body.paras[0].runs;
  assert.deepEqual(runs.map((r: any) => [r.text, !!r.fld]), [["Today: ", false], ["", true]]);
  // "!" typed after the words: the editor as Stage builds it (the empty field holding a zero-width space), read back
  const orig = E.shapeParas(p, part, k);
  const root = new FEl("DIV", [new FEl("DIV", [new FEl("SPAN", [new FText("Today: !")], { k: "0:0" }), new FEl("SPAN", [new FText("\u200b")], { k: "0:1", fld: "1", zw: "1" })], { p: "0" })]);
  const back = await readEd(root, orig);
  assert.equal(back[0].runs.filter((r) => r.fld).length, 1, "read back, the field is there");
  p = E.setParas(p, part, k, back);
  const fld = deep(E.find(xmlOf(p, part)!, k)!.el, "a:fld");
  assert.equal(fld.length, 1, "and written");
  assert.equal(fld[0].attrs.type, "datetime1");
  assert.equal(deep(E.find(xmlOf(p, part)!, k)!.el, "a:t").map((t) => t.kids.join("")).join("|"), "Today: !|", "the words typed, the field still empty");
  // splitBreaks on its own: an empty field, an equation and a break stay; a plain empty run goes
  const eq = frag(`<mc:AlternateContent/>`);
  const split = splitBreaks([{ pPr: null, end: null, runs: [{ text: "a\nb", rPr: null }, { text: "", rPr: null, fld: orig[0].runs[1].fld }, { text: "", rPr: null, raw: eq }, { text: "", rPr: null }] }]);
  assert.deepEqual(split.map((q) => q.runs.map((r) => (r.fld ? "[fld]" : r.raw ? "[eq]" : r.text))), [["a"], ["b", "[fld]", "[eq]"]]);
  ok(p);
});

test("R5-3. a notes edit too big for the character diff never touches the unchanged paragraph between its changes", () => {
  let p = basic();
  const part = deckInfo(p).slides[1].part, notes = relsOf(p, part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  const fld = `<a:fld id="{5C3E8D2A-1111-4222-8333-944455556666}" type="datetime1"><a:rPr lang="en-US"/><a:t/></a:fld>`;
  p = edit(p, notes, (x) => { const tb = deep(x, "p:txBody")[0]; tb.kids = tb.kids.filter((k: any) => typeof k === "string" || k.tag !== "a:p"); for (const ap of [`<a:r><a:rPr lang="en-US"/><a:t>${"A".repeat(800)}</a:t></a:r>`, `<a:r><a:rPr lang="en-US"/><a:t>Today: </a:t></a:r>${fld}`, `<a:r><a:rPr lang="en-US"/><a:t>${"B".repeat(800)}</a:t></a:r>`]) tb.kids.push(frag(`<a:p xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${ap}</a:p>`)); });
  const body = (q: Pkg) => every(deep(xmlOf(q, notes), "p:txBody")[0], "a:p");
  const today = writeEl(body(p)[1]);
  p = E.setNotes(p, part, `${"C".repeat(800)}\nToday: \n${"D".repeat(800)}`);
  const ps = body(p);
  assert.equal(ps.length, 3);
  assert.equal(writeEl(ps[1]), today, "the unchanged paragraph goes back exactly, its empty field in it");
  // the line diff: the kept line is never inside a change, however big the changes around it
  const was = `${"A".repeat(800)}\nToday: \n${"B".repeat(800)}`, now = `${"C".repeat(800)}\nToday: \n${"D".repeat(800)}`;
  const hs = hunksOf(was, now);
  assert.ok(hs.every(([os, oe]) => oe <= 800 || os >= 809), JSON.stringify(hs));
  let out = "", i = 0;
  for (const [os, oe, ns, ne] of hs) { out += was.slice(i, os) + now.slice(ns, ne); i = oe; }
  assert.equal(out + was.slice(i), now, "the changes still make the new text");
  // and the line end of a piece-only line deleted between two unchanged ones (round 15: the piece is a character of its
  // own and wasn't deleted, the line end was): the piece kept, on the next line, as what was typed shows; the line
  // before untouched
  const eq = frag(`<mc:AlternateContent><mc:Choice Requires="a14"/><mc:Fallback/></mc:AlternateContent>`);
  const old: EPara[] = [{ pPr: null, end: null, runs: [{ text: "X", rPr: null }] }, { pPr: null, end: null, runs: [{ text: "", rPr: null, raw: eq }] }, { pPr: null, end: null, runs: [{ text: "Z", rPr: null }] }];
  const tb = parse(`<p:txBody><a:bodyPr/></p:txBody>`);
  writeParas(tb, old);
  const read = readParas(tb), back = parasFromEdit(read, "X\nZ");
  assert.deepEqual(back.map((q) => q.runs.map((r) => (r.raw ? "[eq]" : r.text)).join("")), ["X", "[eq]Z"]);
  assert.ok(back[0].src === read[0].src && back[1].src === read[2].src);
  ok(p);
});

// ── Round 6 ──────────────────────────────────────────────
const setBody = (p: Pkg, part: string, key: string, paras: string) => edit(p, part, (s) => { const tb = deep(E.find(s, key)!.el, "p:txBody")[0]; tb.kids = tb.kids.filter((c: any) => typeof c === "string" || c.tag !== "a:p"); for (const ap of paras.split("|")) tb.kids.push(frag(`<a:p>${ap}</a:p>`)); });
const eqXml = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main"><mc:Choice Requires="a14"><a14:m><a:t>1</a:t></a14:m></mc:Choice><mc:Fallback><a:r><a:rPr lang="en-US"/><a:t>[1]</a:t></a:r></mc:Fallback></mc:AlternateContent>`;
const fldXml = `<a:fld id="{5C3E8D2A-1111-4222-8333-944455556666}" type="datetime1"><a:rPr lang="en-US"/><a:t/></a:fld>`;

test("R6-1. an empty text box goes when typing ends; one holding only an empty field or an equation isn't empty, and a placeholder never goes", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part, x = () => xmlOf(p, part)!;
  let k: string;
  [p, k] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 100, h: 30 } });
  const empty = (body: string) => E.isEmptyTextBox(xmlOf(setBody(p, part, k, body), part)!, k);
  assert.equal(empty(`<a:endParaRPr lang="en-US"/>`), true, "nothing in it");
  assert.equal(empty(`<a:r><a:rPr lang="en-US"/><a:t>  </a:t></a:r><a:br/>|<a:endParaRPr lang="en-US"/>`), true, "white space and a break");
  assert.equal(empty(`${fldXml}<a:endParaRPr lang="en-US"/>`), false, "a date field with nothing cached");
  assert.equal(empty(`${eqXml}`), false, "an equation");
  assert.equal(empty(`<a:r><a:rPr lang="en-US"/><a:t>x</a:t></a:r>`), false, "words");
  // a placeholder (p:ph) with no words is never taken away, txBox or not
  const ph = slideModel(p, 2).shapes.find((s) => s.kind === "sp" && s.ph)!.key;
  const cleared = setBody(p, part, ph, `<a:endParaRPr lang="en-US"/>`);
  assert.equal(E.isEmptyTextBox(xmlOf(cleared, part)!, ph), false);
  const both = edit(cleared, part, (s) => { const nv = deep(E.find(s, ph)!.el, "p:cNvSpPr")[0]; nv.attrs.txBox = "1"; });
  assert.equal(E.isEmptyTextBox(xmlOf(both, part)!, ph), false, "a placeholder marked as a text box too");
  assert.ok(x());
});

test("R6-2. a box taken away when typing ends moves the keys after it: a drag begun then moves the shape it began on, by its id", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part, x = (q: Pkg) => xmlOf(q, part)!;
  let a: string, beta: string, gamma: string;
  [p, a] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 100, h: 30 } }); // A, cleared: empty
  [p, beta] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 60, w: 100, h: 30 }, text: "Beta" });
  [p, gamma] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 110, w: 100, h: 30 }, text: "Gamma" });
  const betaId = E.idOfKey(x(p), beta)!, gammaId = E.idOfKey(x(p), gamma)!;
  // pointer down on Beta while typing in A: stopText takes A away (as the editor does), then hands back where the
  // drawn keys are now
  assert.ok(E.isEmptyTextBox(x(p), a));
  const drawn = p, after = E.removeShapes(p, part, [a]);
  const now = E.remapKey(drawn, after, part, beta)!;
  assert.notEqual(now, beta, "Beta's key moved");
  assert.equal(E.idOfKey(x(after), beta), gammaId, "Beta's old key is Gamma's now: a drag by that key would move Gamma");
  assert.equal(E.idOfKey(x(after), now), betaId, "the drag's key now is Beta's");
  assert.equal(E.remapKey(drawn, after, part, a), null, "the box taken away is nowhere");
  // the drop commits by id (commitBoxes): Beta moves, Gamma stays
  const box = (q: Pkg, id: string) => { const xf = deep(E.find(x(q), E.keyOfId(x(q), id)!)!.el, "a:off")[0].attrs; return [xf.x, xf.y]; };
  const g0 = box(after, gammaId);
  const moved = E.setBox(after, part, E.keyOfId(x(after), betaId)!, { x: 300, y: 300, w: 100, h: 30 });
  assert.deepEqual(box(moved, betaId), [String(300 * 12700), String(300 * 12700)]);
  assert.deepEqual(box(moved, gammaId), g0, "Gamma untouched");
  ok(moved);
});

test("R6-3. a text is its slide and its shape's id: after undoing a slide duplication, the same id on another slide is not it", () => {
  let p = basic();
  const s1 = deckInfo(p).slides[0], s2 = deckInfo(p).slides[1];
  const title = (part: string) => slideModel(p, deckInfo(p).slides.findIndex((s) => s.part === part)).shapes.find((s) => s.kind === "sp" && (s.ph === "title" || s.ph === "ctrTitle"))!;
  // slide 2's title shares slide 1's title id, and holds an equation and a date field
  const id1 = title(s1.part).id, t2 = title(s2.part);
  p = edit(p, s2.part, (s) => { deep(E.find(s, t2.key)!.el, "p:cNvPr")[0].attrs.id = id1!; });
  p = setBody(p, s2.part, t2.key, `<a:r><a:rPr lang="en-US"/><a:t>Findings </a:t></a:r>${eqXml}${fldXml}`);
  const before = p, slide2 = writeEl(xmlOf(before, s2.part)!);
  // duplicate slide 1, start typing in the copy's title, then undo the duplication
  const dup = E.duplicateSlide(p, 0), copy = deckInfo(dup).slides[1].part;
  const target = E.textTarget(dup, copy, { key: title(s1.part).key })!;
  assert.equal(target.part, copy);
  assert.equal(target.id, id1);
  // undone: the slide on screen at that place is slide 2, with a title of the same id
  const there = deckInfo(before).slides[1].part;
  assert.equal(there, s2.part);
  assert.equal(E.keyOfId(xmlOf(before, there)!, id1!), t2.key, "the same id is on slide 2");
  assert.equal(E.retarget(before, there, target), null, "but the text isn't slide 2's: the editor closes");
  assert.equal(E.textTarget(before, there, target), null);
  assert.equal(writeEl(xmlOf(before, s2.part)!), slide2, "slide 2 untouched, its equation and field in it");
});

test("R6-4. the editor's own zero-width spaces are never read back; ones the author typed always are", async () => {
  const { ownData, placeholderIn } = await import("../src/office/deck/pptx/read-editor.ts");
  const orig: EPara[] = [{ pPr: null, end: null, runs: [{ text: "alpha\u200bbeta", rPr: null }] }];
  // "!" typed after "alpha\u200bbeta": the author's zero-width space stays
  const typed = await readEd(new FEl("ROOT", [new FEl("DIV", [new FEl("SPAN", [new FText("alpha\u200bbeta!")], { k: "0:0" })], { p: "0" })]), orig);
  assert.equal(typed[0].runs.map((r) => r.text).join(""), "alpha\u200bbeta!");
  // an empty paragraph's placeholder (data-zw) with words typed beside it: only that one goes
  const empty: EPara[] = [{ pPr: null, end: null, runs: [] }];
  const intoEmpty = await readEd(new FEl("ROOT", [new FEl("DIV", [new FEl("SPAN", [new FText("\u200bal\u200bpha")], { k: "0:e", zw: "1" })], { p: "0" })]), empty);
  assert.equal(intoEmpty[0].runs.map((r) => r.text).join(""), "al\u200bpha");
  // an empty field's placeholder is no words of its own; a field that shows a zero-width space keeps it
  const fld = frag(`<a:fld id="{1}" type="datetime1"><a:t>\u200b</a:t></a:fld>`);
  const withFld: EPara[] = [{ pPr: null, end: null, runs: [{ text: "\u200b", rPr: null, fld }] }];
  const kept = await readEd(new FEl("ROOT", [new FEl("DIV", [new FEl("SPAN", [new FText("\u200b")], { k: "0:0", fld: "1" })], { p: "0" })]), withFld);
  assert.equal(kept[0].runs[0].text, "\u200b");
  // the helper Stage counts caret offsets with: one placeholder per marked element, met once
  const span = new FEl("SPAN", [new FText("\u200bab"), new FText("\u200bc")], { zw: "1" }), seen = new Set<object>();
  assert.deepEqual([placeholderIn(span.childNodes[0] as any, seen), placeholderIn(span.childNodes[1] as any, seen)], [0, -1]);
  assert.equal(ownData(new FText("x\u200by") as any, new Set()), "x\u200by", "outside a marked element: the author's");
});

// ── Round 7 ──────────────────────────────────────────────
test("R7-1. every handler that ends typing first acts on the shape it meant: an empty box taken away before it never sends it to the next one", async () => {
  const F = await import("../src/office/deck/pptx/find.ts");
  const png = bytesOf(basic(), "ppt/media/image1.png")!;
  const box = (y: number) => ({ x: 400, y, w: 120, h: 60 });
  type Arr = { p: Pkg; part: string; a: string; b: string; c: string; d: string };
  // A (an empty text box, being typed in), then the target B, then C (and D) of the same kind
  const arrange = (kind: "picture" | "text" | "table" | "group"): Arr => {
    let p = basic();
    const part = deckInfo(p).slides[2].part, keys: string[] = [];
    let a: string;
    [p, a] = E.addShape(p, part, { kind: "text", box: { x: 10, y: 10, w: 100, h: 30 } });
    for (let i = 0; i < 3; i++) {
      let k: string;
      if (kind === "picture") [p, k] = E.addShape(p, part, { kind: "picture", box: box(80 * i), bytes: png, ext: "png" });
      else if (kind === "text") [p, k] = E.addShape(p, part, { kind: "text", box: box(80 * i), text: "find me" });
      else if (kind === "table") [p, k] = E.addShape(p, part, { kind: "table", box: box(80 * i), rows: 2, cols: 2 });
      else { let r1: string, r2: string; [p, r1] = E.addShape(p, part, { kind: "shape", prst: "rect", box: box(80 * i) }); [p, r2] = E.addShape(p, part, { kind: "shape", prst: "ellipse", box: box(80 * i + 30) }); [p, k] = E.groupShapes(p, part, [r1, r2]); }
      keys.push(k);
    }
    const x = xmlOf(p, part)!, id = (k: string) => E.idOfKey(x, k)!;
    // keys of the slide as drawn, read again by id after the moves above
    return { p, part, a, b: E.keyOfId(x, id(keys[0]))!, c: E.keyOfId(x, id(keys[1]))!, d: E.keyOfId(x, id(keys[2]))! };
  };
  // what each handler does with the key(s) it ends up with
  const ops: [string, "picture" | "text" | "table" | "group", (p: Pkg, part: string, ks: string[]) => Pkg][] = [
    ["crop", "picture", (p, part, [k]) => E.setCrop(p, part, k, { l: 0.1, t: 0, r: 0, b: 0 }, { x: 400, y: 0, w: 100, h: 60 })],
    ["change picture", "picture", (p, part, [k]) => E.replacePicture(p, part, k, png, "png", { w: 120, h: 60 }, { w: 2, h: 1 })],
    ["alt text", "picture", (p, part, [k]) => E.setAltText(p, part, k, "A chart of the quarter")],
    ["arrange", "picture", (p, part, [k]) => E.reorder(p, part, [k], "front")[0]],
    ["align, distribute, nudge", "picture", (p, part, [k]) => E.setBox(p, part, k, { x: 5, y: 5, w: 120, h: 60 })],
    ["duplicate", "picture", (p, part, [k]) => E.duplicateShapes(p, part, [k])[0]],
    ["group", "picture", (p, part, [k, k2]) => E.groupShapes(p, part, [k, k2])[0]],
    ["ungroup", "group", (p, part, [k]) => E.ungroupShapes(p, part, k)[0]],
    ["delete", "picture", (p, part, [k]) => E.removeShapes(p, part, [k])],
    ["cut", "picture", (p, part, [k]) => E.removeShapes(p, part, [k])],
    ["fill (format)", "text", (p, part, [k]) => E.setShapeFill(p, part, k, "FF0000")],
    ["outline (format)", "picture", (p, part, [k]) => E.setShapeLine(p, part, k, { color: "00FF00", width: 2 })],
    ["text anchor", "text", (p, part, [k]) => E.setBodyPr(p, part, k, (b) => { b.attrs.anchor = "b"; })],
    ["autofit", "text", (p, part, [k]) => E.setAutofit(p, part, k, "shrink")],
    ["table menu", "table", (p, part, [k]) => E.tableEdit(p, part, k, "rowBelow", 0, 0)],
  ];
  const shapeXml = (q: Pkg, part: string, id: string) => { const x = xmlOf(q, part)!, k = E.keyOfId(x, id); return k === null ? null : writeEl(E.find(x, k)!.el); };
  for (const [name, kind, op] of ops) {
    const { p, part, a, b, c, d } = arrange(kind);
    const x = xmlOf(p, part)!, ids = [E.idOfKey(x, b)!, E.idOfKey(x, d)!], idC = E.idOfKey(x, c)!;
    // the handler: the shapes' ids from the slide as drawn, typing ends (A goes), then the keys where they are now
    const end = E.endTyping(p, part, a);
    assert.notEqual(end.pkg, p, `${name}: A was empty, so it went`);
    assert.equal(E.idOfKey(xmlOf(end.pkg, part)!, b), idC, `${name}: B's old key is C's now`);
    const ks = [b, d].map(end.now).filter((k): k is string => k !== null);
    assert.deepEqual(ks.map((k) => E.idOfKey(xmlOf(end.pkg, part)!, k)), ids, `${name}: found again by id`);
    const before = { b: shapeXml(end.pkg, part, ids[0]), c: shapeXml(end.pkg, part, idC) };
    const after = op(end.pkg, part, name === "group" ? ks : ks.slice(0, 1));
    // arrange moves B in the tree (its place, not its markup); duplicate adds a copy of B (18 pt below it, where C's
    // copy would be 18 pt below C); everything else changes B itself
    const offY = (q: Pkg, k: string) => Number(deep(E.find(xmlOf(q, part)!, k)!.el, "a:off")[0].attrs.y);
    if (name === "arrange") assert.notEqual(E.keyOfId(xmlOf(after, part)!, ids[0]), ks[0], `${name}: B moved to the front`);
    else if (name === "group") { assert.match(E.keyOfId(xmlOf(after, part)!, ids[0])!, /\//, `${name}: B is in the group`); assert.doesNotMatch(E.keyOfId(xmlOf(after, part)!, idC)!, /\//, `${name}: C isn't`); }
    else if (name === "duplicate") { const [, nk] = E.duplicateShapes(end.pkg, part, ks.slice(0, 1)); assert.equal(offY(after, nk[0]), offY(end.pkg, ks[0]) + 18 * 12700, `${name}: the copy is B's`); }
    else assert.notEqual(shapeXml(after, part, ids[0]), before.b, `${name}: B changed`);
    assert.equal(shapeXml(after, part, idC), before.c, `${name}: C untouched`);
    ok(after);
  }
  // copy: what's copied is B
  {
    const { p, part, a, b, c } = arrange("picture");
    const x = xmlOf(p, part)!, idB = E.idOfKey(x, b)!, end = E.endTyping(p, part, a);
    const clip = E.copyShapes(end.pkg, part, [end.now(b)!])!;
    assert.deepEqual(clip.els.map((e) => deep(e, "p:cNvPr")[0].attrs.id), [idB], "the copy holds B, not C");
    assert.notEqual(idB, E.idOfKey(x, c));
  }
  // find and replace: the match in B, after A goes
  {
    const { p, part, a, b, c } = arrange("text");
    const hit = F.findAll(p, "find me").find((h) => h.key === b)!, idC = E.idOfKey(xmlOf(p, part)!, c)!, end = E.endTyping(p, part, a);
    const out = F.replaceHit(end.pkg, { ...hit, key: end.now(hit.key)! }, "find me", "found", {});
    const words = (id: string) => deep(E.find(xmlOf(out, part)!, E.keyOfId(xmlOf(out, part)!, id)!)!.el, "a:t").map((t) => t.kids.join("")).join("");
    assert.equal(words(E.idOfKey(xmlOf(p, part)!, b)!), "found");
    assert.equal(words(idC), "find me", "C untouched");
  }
});

test("R7-2. the editor's filler is taken out on the side something went in beside it: a pasted zero-width space stays wherever it is", async () => {
  const { noteFillers, settleFillers, ownData } = await import("../src/office/deck/pptx/read-editor.ts");
  const ZWS = "\u200b";
  const filler = () => { const t = new FText(ZWS); const span = new FEl("SPAN", [t], { k: "0:e", zw: "1" }); return { t, span, root: new FEl("ROOT", [new FEl("DIV", [span], { p: "0" })]) }; };
  const caret = (node: any, off: number) => ({ anchorNode: node, anchorOffset: off, isCollapsed: true });
  // pasted "alpha\u200bbeta" before the filler (caret at 0): the filler ends up last, and only it goes
  {
    const { t, span, root } = filler();
    noteFillers(root as any, caret(t, 0) as any);
    assert.equal(span.dataset.zw, "end");
    t.data = `alpha${ZWS}beta` + t.data; // what the browser does
    settleFillers(root as any, caret(t, 10) as any);
    assert.equal(t.data, `alpha${ZWS}beta`);
    assert.equal(span.dataset.zw, undefined, "a plain span now");
    assert.equal(ownData(t as any, new Set()), `alpha${ZWS}beta`);
  }
  // after the filler (caret at 1): the filler is first
  {
    const { t, span, root } = filler();
    noteFillers(root as any, caret(t, 1) as any);
    assert.equal(span.dataset.zw, "start");
    t.data += `${ZWS}x${ZWS}`;
    settleFillers(root as any, caret(t, 4) as any);
    assert.equal(t.data, `${ZWS}x${ZWS}`, "the author's two stay");
  }
  // nothing noted (no beforeinput): the caret, just after what went in, tells the side
  {
    const { t, root } = filler();
    t.data = `${ZWS}ab` + t.data; // typed before the filler: caret at 3 of 4
    settleFillers(root as any, caret(t, 3) as any);
    assert.equal(t.data, `${ZWS}ab`);
  }
  // still alone: it stays the filler
  {
    const { t, span, root } = filler();
    noteFillers(root as any, caret(t, 0) as any);
    settleFillers(root as any, caret(t, 0) as any);
    assert.equal(t.data, ZWS);
    assert.equal(span.dataset.zw, "1");
  }
  // read back while noted (before input settles): only the filler is left out
  {
    const { t, span, root } = filler();
    span.dataset.zw = "end"; t.data = `alpha${ZWS}beta${ZWS}`;
    const back = await readEd(root, [{ pPr: null, end: null, runs: [] }]);
    assert.equal(back[0].runs.map((r) => r.text).join(""), `alpha${ZWS}beta`);
  }
});

test("R7-3. typing elsewhere leaves the author's line breaks with their own formatting", async () => {
  const x = parse(`<p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US" sz="1200"/><a:t>One</a:t></a:r><a:br><a:rPr lang="en-US" sz="3600"/></a:br><a:r><a:rPr lang="en-US" sz="1200"/><a:t>Two</a:t></a:r><a:br><a:rPr lang="en-US" sz="4800"/></a:br><a:r><a:rPr lang="en-US" sz="1200"/><a:t>Three</a:t></a:r></a:p></p:txBody>`);
  const orig = readParas(x);
  // the editor as Stage builds it, with "!" typed after "Three"
  const root = new FEl("ROOT", [new FEl("DIV", [new FEl("SPAN", [new FText("One")], { k: "0:0" }), new FEl("BR", [], { k: "0:1", br: "1" }), new FEl("SPAN", [new FText("Two")], { k: "0:2" }), new FEl("BR", [], { k: "0:3", br: "1" }), new FEl("SPAN", [new FText("Three!")], { k: "0:4" })], { p: "0" })]);
  const back = await readEd(root, orig);
  assert.deepEqual(back[0].runs.filter((r) => r.br).map((r) => r.rPr?.attrs.sz), ["3600", "4800"], "each break its own size");
  const tb = parse(`<p:txBody><a:bodyPr/></p:txBody>`);
  writeParas(tb, back);
  assert.deepEqual(deep(tb, "a:br").map((b) => first(b, "a:rPr")!.attrs.sz), ["3600", "4800"]);
  // a break typed now (no data-k of its own) takes the look of the words before it
  const typed = new FEl("ROOT", [new FEl("DIV", [new FEl("SPAN", [new FText("One"), new FEl("BR", [])], { k: "0:0" }), new FEl("SPAN", [new FText("x")], { k: "0:4" })], { p: "0" })]);
  const b2 = await readEd(typed, orig);
  assert.equal(b2[0].runs.find((r) => r.br)?.rPr?.attrs.sz, "1200");
});

// ── Round 8 ──────────────────────────────────────────────
test("R8-1. a picture asked for one shape goes to that shape on its own slide or nowhere: the same id on another slide is another shape", () => {
  let p = basic();
  const png = bytesOf(p, "ppt/media/image1.png")!, s1 = deckInfo(p).slides[1].part, s2 = deckInfo(p).slides[2].part;
  let k1: string, k2: string;
  [p, k1] = E.addShape(p, s1, { kind: "picture", box: { x: 10, y: 10, w: 80, h: 60 }, bytes: png, ext: "png" });
  [p, k2] = E.addShape(p, s2, { kind: "picture", box: { x: 10, y: 10, w: 80, h: 60 }, bytes: png, ext: "png" });
  // the same id on both slides
  const id = E.idOfKey(xmlOf(p, s1)!, k1)!;
  p = edit(p, s2, (x) => { deep(E.find(x, k2)!.el, "p:cNvPr")[0].attrs.id = id; });
  const asked = { part: s1, ids: [id] }; // Change picture on slide 2's picture… then the picker answers on slide 3
  assert.deepEqual(E.targetKeys(p, s1, asked), [k1], "on its own slide: that picture");
  assert.equal(E.targetKeys(p, s2, asked), null, "on another slide: nothing, though a picture there has that id");
  assert.equal(E.targetKeys(E.removeShapes(p, s1, [k1]), s1, asked), null, "gone: nothing");
  assert.equal(E.targetKeys(p, s1, null), null, "cancelled (cleared): nothing");
});

test("R8-2. a crop is for its picture by id: after Arrange, the next crop adjustment still crops it, never the one now at its place", () => {
  let p = basic();
  const png = bytesOf(p, "ppt/media/image1.png")!, part = deckInfo(p).slides[2].part;
  let a: string, b: string;
  [p, a] = E.addShape(p, part, { kind: "picture", box: { x: 10, y: 10, w: 80, h: 60 }, bytes: png, ext: "png" });
  [p, b] = E.addShape(p, part, { kind: "picture", box: { x: 100, y: 10, w: 80, h: 60 }, bytes: png, ext: "png" });
  const ida = E.idOfKey(xmlOf(p, part)!, a)!, idb = E.idOfKey(xmlOf(p, part)!, b)!, cropping = { part, ids: [ida] };
  [p] = E.reorder(p, part, [a], "front"); // Arrange while cropping
  assert.equal(E.idOfKey(xmlOf(p, part)!, a), idb, "A's old key is B's now");
  const [k] = E.targetKeys(p, part, cropping)!;
  p = E.setCrop(p, part, k, { l: 0.2, t: 0, r: 0, b: 0 }, { x: 26, y: 10, w: 64, h: 60 });
  const src = (id: string) => deep(E.find(xmlOf(p, part)!, E.keyOfId(xmlOf(p, part)!, id)!)!.el, "a:srcRect")[0]?.attrs.l;
  assert.equal(src(ida), "20000", "A cropped");
  assert.equal(src(idb), undefined, "B untouched");
  ok(p);
});

// a slide made from "Picture with Caption", its picture placeholder filled: a p:pic placeholder that takes its place
// from the layout (its p:spPr has no a:xfrm)
const filledPicSlide = () => {
  let p = basic();
  const layouts = deckInfo(p).layouts, picLayout = layouts.find((l) => l.name === "Picture with Caption")!.part;
  p = E.addSlide(p, picLayout, 3);
  const part = deckInfo(p).slides[3].part, ph = slideModel(p, 3, true).shapes.find((s) => s.kind === "sp" && s.ph === "pic")!;
  p = E.fillPlaceholder(p, part, ph.key, bytesOf(p, "ppt/media/image1.png")!, "png", ph.xfrm, { w: 4, h: 3 });
  const pic = slideModel(p, 3, true).shapes.find((s) => s.kind === "pic")!;
  return { p, part, pic, layouts };
};

test("R8-3. changing the layout keeps a filled picture placeholder where it was when the new layout has no place for it", () => {
  const { p, part, pic, layouts } = filledPicSlide();
  assert.equal(at(E.find(xmlOf(p, part)!, pic.key)!.el, "p:spPr", "a:xfrm"), undefined, "it takes its place from the layout");
  const places = E.placeholderPlaces(p, 3);
  assert.deepEqual(places[pic.key] && [places[pic.key].x, places[pic.key].y, places[pic.key].w, places[pic.key].h], [pic.xfrm.x, pic.xfrm.y, pic.xfrm.w, pic.xfrm.h], "a picture placeholder is in the map");
  const blank = layouts.find((l) => l.name === "Blank")!.part, q = E.setLayout(p, 3, blank, places);
  const after = slideModel(q, 3, true).shapes.find((s) => s.kind === "pic")!;
  assert.ok(at(E.find(xmlOf(q, part)!, after.key)!.el, "p:spPr", "a:xfrm"), "its place is written into the slide");
  assert.deepEqual([after.xfrm.x, after.xfrm.y, after.xfrm.w, after.xfrm.h], [pic.xfrm.x, pic.xfrm.y, pic.xfrm.w, pic.xfrm.h], "where it was");
  ok(q);
});

test("R8-4. a pasted placeholder keeps the place it took from its layout; on a slide with no such placeholder it's a shape of its own", () => {
  const { p: p0, part, pic, layouts } = filledPicSlide();
  let p = E.addSlide(p0, layouts.find((l) => l.name === "Blank")!.part, 4);
  const blankPart = deckInfo(p).slides[4].part, clip = E.copyShapes(p, part, [pic.key])!;
  let keys: string[];
  [p, keys] = E.pasteShapes(p, blankPart, clip);
  const pasted = E.find(xmlOf(p, blankPart)!, keys[0])!.el, m = slideModel(p, 4, true).shapes.find((s) => s.key === keys[0])!;
  assert.ok(at(pasted, "p:spPr", "a:xfrm"), "its place written out");
  assert.deepEqual([m.xfrm.x, m.xfrm.y, m.xfrm.w, m.xfrm.h], [pic.xfrm.x, pic.xfrm.y, pic.xfrm.w, pic.xfrm.h], "where it was, not Blank's frame");
  assert.equal(deep(pasted, "p:ph").length, 0, "Blank has no picture placeholder: the reference goes");
  // onto another slide made from the same layout: still its placeholder
  p = E.addSlide(p, layouts.find((l) => l.name === "Picture with Caption")!.part, 5);
  const again = deckInfo(p).slides[5].part;
  [p, keys] = E.pasteShapes(p, again, clip);
  assert.equal(deep(E.find(xmlOf(p, again)!, keys[0])!.el, "p:ph").length, 1, "kept where the layout has one");
  ok(p);
});

test("R8-5. one of each choice: a preset dash replaces a custom one (Solid too), and a fill replaces every other kind of fill", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  let k: string;
  [p, k] = E.addShape(p, part, { kind: "shape", prst: "rect", box: { x: 10, y: 10, w: 80, h: 60 } });
  const ln = (q: Pkg) => at(E.find(xmlOf(q, part)!, k)!.el, "p:spPr", "a:ln")!;
  const tags = (x: X) => x.kids.filter(isX).map((c) => c.tag);
  // a custom dash and a gradient line, as PowerPoint can write them
  p = edit(p, part, (s) => { const pr = at(E.find(s, k)!.el, "p:spPr")!; pr.kids.push(frag(`<a:ln w="12700"><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs></a:gsLst></a:gradFill><a:custDash><a:ds d="100000" sp="50000"/></a:custDash><a:round/><a:tailEnd type="arrow"/></a:ln>`)); });
  let q = E.setShapeLine(p, part, k, { dash: "dash" });
  assert.deepEqual(tags(ln(q)), ["a:gradFill", "a:prstDash", "a:round", "a:tailEnd"], "the preset dash took the custom one's place, in order");
  q = E.setShapeLine(p, part, k, { dash: "solid" });
  assert.deepEqual(tags(ln(q)).filter((t) => /Dash/.test(t)), ["a:prstDash"], "Solid is a preset dash: no custom one left");
  q = E.setShapeLine(p, part, k, { dash: null });
  assert.deepEqual(tags(ln(q)).filter((t) => /Dash/.test(t)), [], "no dash: neither");
  q = E.setShapeLine(p, part, k, { color: "00FF00" });
  assert.deepEqual(tags(ln(q)), ["a:solidFill", "a:custDash", "a:round", "a:tailEnd"], "a line colour replaces the gradient, in its place");
  // a shape fill replaces whatever fill it had (a picture fill here), in schema order
  const pr = (r: Pkg) => at(E.find(xmlOf(r, part)!, k)!.el, "p:spPr")!;
  q = edit(p, part, (s) => { const x = at(E.find(s, k)!.el, "p:spPr")!; x.kids = x.kids.filter((c: any) => !isX(c) || !/Fill$/.test(c.tag)); x.kids.splice(2, 0, frag(`<a:pattFill prst="pct5"/>`)); });
  q = E.setShapeFill(q, part, k, "0000FF");
  assert.deepEqual(tags(pr(q)).filter((t) => /Fill$/.test(t)), ["a:solidFill"]);
  assert.ok(tags(pr(q)).indexOf("a:solidFill") < tags(pr(q)).indexOf("a:ln"), "before the line");
  ok(q);
});

test("R8-6. the filler a selection took is gone for good: a U+200B typed in its place is the author's, never the filler again", async () => {
  const { noteFillers, settleFillers } = await import("../src/office/deck/pptx/read-editor.ts");
  const t = new FText("\u200b"), span = new FEl("SPAN", [t], { k: "0:e", zw: "1" }), root = new FEl("ROOT", [new FEl("DIV", [span], { p: "0" })]);
  // the filler selected, then U+200B typed over it
  noteFillers(root as any, { anchorNode: t, anchorOffset: 0, isCollapsed: false, containsNode: (n: any) => n === span } as any);
  assert.equal(span.dataset.zw, "gone");
  t.data = "\u200b"; // what the browser leaves: the typed one
  settleFillers(root as any, { anchorNode: t, anchorOffset: 1, isCollapsed: true } as any);
  assert.equal(span.dataset.zw, undefined, "no filler any more");
  assert.equal(t.data, "\u200b");
  const back = await readEd(root, [{ pPr: null, end: null, runs: [] }]);
  assert.equal(back[0].runs.map((r) => r.text).join(""), "\u200b", "the author's U+200B is read back");
});

// ── Round 9 ──────────────────────────────────────────────
const SRC = (f: string) => readFileSync(new URL(`../src/office/deck/pptx/${f}`, import.meta.url), "utf8");

test("R9-1. a menu's shapes are its slide and their ids: after an undo changes the slide under it, its target is nothing, not the same id there", () => {
  let p = basic();
  const png = bytesOf(p, "ppt/media/image1.png")!, last = deckInfo(p).slides.length - 1, orig = deckInfo(p).slides[last].part;
  let k: string;
  [p, k] = E.addShape(p, orig, { kind: "picture", box: { x: 10, y: 10, w: 80, h: 60 }, bytes: png, ext: "png" });
  const before = p, dup = E.duplicateSlide(p, last), copy = deckInfo(dup).slides[last + 1].part;
  const id = E.idOfKey(xmlOf(dup, copy)!, k)!;
  assert.equal(E.idOfKey(xmlOf(dup, orig)!, k), id, "the copy's picture has the original's id");
  const menu = { part: copy, ids: [id] }; // right-click the copy's picture: what the menu holds
  // undo the duplication: the slide on screen is the original, with a picture of the same id
  assert.equal(E.targetKeys(before, orig, menu), null, "Change picture finds nothing to change");
  assert.deepEqual(E.targetKeys(before, orig, { part: orig, ids: menu.ids }), [k], "(ids bound to the slide on screen would have found the original's)");
  // the class: in the editor, everything a menu or a pending action acts on is a target with its slide, and every
  // start of typing carries its slide
  const ed = SRC("Editor.tsx"), st = SRC("Stage.tsx");
  assert.doesNotMatch(ed, /settle\(ids\b|settle\(idsOf\(/, "settle takes a slide-and-ids target");
  assert.match(ed, /menu: \(x, y, keys\) => \{ const t = here\(keys\)/, "the context menu holds its slide from when it opens");
  for (const [name, src] of [["Editor", ed], ["Stage", st]] as const) for (const m of src.matchAll(/api\.startText\(\{([^}]*)\}/g)) assert.match(m[1], /\bpart\b/, `${name}: startText({${m[1]}}) carries its slide`);
});

// a slide whose title placeholder takes its place from the layout, given an xfrm of `xf` (or wrapped in mc:AlternateContent)
const titleSlide = (xf: string | null, wrap = false, at0 = 1, type = "title") => {
  let p = basic();
  const part = deckInfo(p).slides[at0].part, t = slideModel(p, at0, true).shapes.find((s) => s.kind === "sp" && s.ph === type)!;
  p = edit(p, part, (x) => {
    const f = E.find(x, t.key)!, pr = at(f.el, "p:spPr")!;
    pr.kids = pr.kids.filter((c: any) => !isX(c) || c.tag !== "a:xfrm");
    if (xf) pr.kids.unshift(frag(xf.replace("<a:xfrm", `<a:xfrm`)));
    if (wrap) { const i = f.parent.kids.indexOf(f.el); f.parent.kids[i] = el("mc:AlternateContent", { "xmlns:mc": "http://schemas.openxmlformats.org/markup-compatibility/2006" }, [el("mc:Choice", { "xmlns:a14": "http://schemas.microsoft.com/office/drawing/2010/main", Requires: "a14" }, [JSON.parse(JSON.stringify(f.el))]), el("mc:Fallback", {}, [JSON.parse(JSON.stringify(f.el))])]); }
  });
  const now = slideModel(p, at0, true).shapes.find((s) => s.key === t.key)!;
  return { p, part, key: t.key, box: [now.xfrm.x, now.xfrm.y, now.xfrm.w, now.xfrm.h] };
};

test("R9-2 (as PowerPoint reads it, round 10). an xfrm with only a turn is a place of its own: at the origin, no size, its turn kept; copy, paste and a layout change keep it so", () => {
  // PowerPoint draws such a title nowhere and saves it back with a:off 0,0 and a:ext 0,0 (its own save of
  // xfrm10b.pptx: an empty xfrm, a:off alone, a:ext alone and a turn alone, each read with the rest at 0)
  const { p, part, key, box } = titleSlide(`<a:xfrm rot="60000"/>`);
  assert.equal(E.hasOwnPlace(E.find(xmlOf(p, part)!, key)!.el), true, "an xfrm is its own place, whatever it holds");
  assert.deepEqual(box, [0, 0, 0, 0], "at the origin, no size: the layout's place isn't taken");
  // cut onto Blank: the copy keeps it as it is; Blank has no title, so it's a shape of its own, still there
  const blank = deckInfo(p).layouts.find((l) => l.name === "Blank")!.part;
  let q = E.addSlide(p, blank, 2), keys: string[];
  const dst = deckInfo(q).slides[2].part, clip = E.copyShapes(q, part, [key])!;
  q = E.removeShapes(q, part, [key]);
  [q, keys] = E.pasteShapes(q, dst, clip);
  const pasted = E.find(xmlOf(q, dst)!, keys[0])!.el, xf = at(pasted, "p:spPr", "a:xfrm")!;
  assert.equal(xf.attrs.rot, "60000", "its turn kept");
  assert.equal(deep(pasted, "p:ph").length, 0, "Blank has no title: no placeholder link");
  const m = slideModel(q, 2, true).shapes.find((s) => s.layer === 2 && s.key === keys[0])!;
  assert.deepEqual([m.xfrm.x, m.xfrm.y, m.xfrm.w, m.xfrm.h, m.xfrm.rot], [0, 0, 0, 0, 1], "where it was");
  // reopened, it's still there with its words
  const r = openPkg(checkedSave(q));
  assert.ok(slideModel(r, 2, true).shapes.some((s) => s.kind === "sp" && s.body?.paras.some((pp) => pp.runs.some((x) => x.text))), "its words survive a reopen");
  // a layout change leaves it as it is
  const l = E.setLayout(p, 1, blank, E.placeholderPlaces(p, 1)), lx = at(E.find(xmlOf(l, part)!, key)!.el, "p:spPr", "a:xfrm")!;
  assert.ok(!first(lx, "a:off") && !first(lx, "a:ext"));
  assert.equal(lx.attrs.rot, "60000");
  ok(q); ok(l);
});

test("R9-3. a placeholder written in mc:AlternateContent is walked like any other: a layout change keeps it where it was, in every form", () => {
  // the title slide's centred title, which takes its place from the Title Slide layout (not where the master's title is)
  const { p, part, key, box } = titleSlide(null, true, 0, "ctrTitle");
  assert.equal(E.find(xmlOf(p, part)!, key)!.el.tag, "mc:AlternateContent");
  assert.deepEqual(box.map((v) => Math.round(v * 100) / 100), [120, 88.38, 720, 188], "the layout's place");
  const blank = deckInfo(p).layouts.find((l) => l.name === "Blank")!.part, q = E.setLayout(p, 0, blank, E.placeholderPlaces(p, 0));
  const after = E.find(xmlOf(q, part)!, key)!.el;
  assert.ok(E.hasOwnPlace(after), "each form has its place written in");
  assert.equal(E.formsOf(after).length, 2);
  const m = slideModel(q, 0, true).shapes.find((s) => s.key === key)!;
  assert.deepEqual([m.xfrm.x, m.xfrm.y, m.xfrm.w, m.xfrm.h], box, "where it was, not the master's title place");
  ok(q);
});

test("R9-4. ungrouping takes the group's animations with it (as PowerPoint does), and a save naming a shape the slide hasn't is refused", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part, sh = slideModel(p, 2).shapes.filter((s) => s.layer === 2 && s.kind === "sp" && !s.ph);
  let g: string;
  [p, g] = E.groupShapes(p, part, [sh[0].key, sh[1].key]);
  const gid = E.idOfKey(xmlOf(p, part)!, g)!;
  const fade = (spid: string) => `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="5" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="6" dur="500"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>`;
  p = edit(p, part, (x) => { const i = x.kids.findIndex((k: any) => isX(k) && k.tag === "p:extLst"); x.kids.splice(i < 0 ? x.kids.length : i, 0, frag(fade(gid))); });
  const [q] = E.ungroupShapes(p, part, g);
  assert.equal(deep(xmlOf(q, part)!, "p:spTgt").length, 0, "the group's fade went with it");
  assert.equal(first(xmlOf(q, part)!, "p:timing"), undefined, "nothing left: no p:timing (PowerPoint's own ungroup leaves none)");
  ok(q);
  // the check: an edit that leaves a target behind is refused; one the opened file already had passes, once
  const dangling = edit(q, part, (x) => { x.kids.push(frag(fade("9999"))); });
  assert.match(saveProblem(dangling) ?? "", /names a shape that isn't on it \(p:spTgt spid="9999"\)/);
  const opened = openPkg(savePkg(dangling));
  assert.equal(saveProblem(edit(opened, part, (x) => { x.attrs["data-x"] = "1"; delete x.attrs["data-x"]; })), null, "the opened file's own fault isn't held against it");
  const twice = edit(opened, part, (x) => { const t = first(x, "p:timing")!; deep(t, "p:tgtEl")[0].kids.push(frag(`<p:spTgt spid="9999"/>`)); });
  assert.match(saveProblem(twice) ?? "", /9999/, "one more of the same is");
  // build entries and ink targets count too
  for (const tag of ["p:bldP", "p:bldGraphic", "p:bldOleChart", "p:bldDgm", "p:inkTgt"]) {
    const x = edit(q, part, (s) => { s.kids.push(frag(`<p:timing><p:tnLst><p:par><p:cTn id="1"/></p:par></p:tnLst><p:bldLst><${tag} spid="777" grpId="0"/></p:bldLst></p:timing>`)); });
    assert.match(saveProblem(x) ?? "", new RegExp(`${tag} spid="777"`), tag);
  }
});

test("R9-5. a gesture cancelled or lost commits nothing: only a pointerup after it moved does; every pointer end in the stage goes through that", async () => {
  const { gestureResult } = await import("../src/office/deck/pptx/pointer.ts");
  const did = { box: 1 };
  assert.equal(gestureResult("cancel", true, did), null, "pointercancel: nothing");
  assert.equal(gestureResult("lost", true, did), null, "capture lost without a pointerup: nothing");
  assert.equal(gestureResult("up", false, did), null, "a click: nothing to commit");
  assert.equal(gestureResult("up", true, did), did, "a pointerup after it moved: what it did");
  // the class: in Stage.tsx, every element that ends a gesture on pointerup also ends it on pointercancel and on a lost
  // capture, and neither of those is the pointerup handler
  const st = SRC("Stage.tsx");
  const tags = [...st.matchAll(/<div[^>]*onPointerUp=\{(\w+)\}[^>]*>/g)];
  assert.ok(tags.length >= 2, "the slide and the crop box");
  for (const [tag, upFn] of tags) {
    const cancel = /onPointerCancel=\{(\w+)\}/.exec(tag)?.[1], lost = /onLostPointerCapture=\{(\w+)\}/.exec(tag)?.[1];
    assert.ok(cancel && lost, `${upFn}: both a cancel and a lost-capture ending`);
    assert.notEqual(cancel, upFn, "a cancel isn't a pointerup");
    assert.notEqual(lost, upFn, "a lost capture isn't a pointerup");
  }
});
