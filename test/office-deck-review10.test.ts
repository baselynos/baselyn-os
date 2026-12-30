// The review's tenth round (Codex on office-parity 52d2341), one test per finding, each failing before its fix, plus
// the classes behind them and what the random edit-sequence test (office-deck-fuzz.test.ts) found on its own.
// What PowerPoint does is from its own saves of decks made the same way (scripts in the round's notes): it opened each
// one cleanly, and what it wrote when it deleted an animated shape is the timeline each R10-7 case expects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { addRel, edit, names, openPkg, relsOf, setOverride, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel, type Shape } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { STALE, cellNow, holdCell, slideNow, stale } from "../src/office/deck/pptx/pending.ts";
import { checkedSave, saveProblem, shapeProblems, slideProblems } from "../src/office/deck/pptx/check.ts";
import { at, deep, elsOf, every, first, isX, parse, put, type X } from "../src/office/deck/pptx/xml.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const basic = () => open("ppt-basic.pptx");
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const frag = (xml: string) => { const x = parse(xml); for (const k of Object.keys(x.attrs)) if (k.startsWith("xmlns")) delete x.attrs[k]; return x; };
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const SRC = (f: string) => readFileSync(new URL(`../src/office/deck/pptx/${f}`, import.meta.url), "utf8");
const emu = (n: number) => Math.round(n * 12700);

test("R10-1. a slide's menu holds its slide by part, and does nothing after the deck changed under it (Duplicate B, menu on the copy, undo, Delete slide)", () => {
  let p = basic();
  const before = deckInfo(p).slides.map((s) => s.part); // A B C D E
  let gen = 0;
  const hist: Pkg[] = [];
  hist.push(p); p = E.duplicateSlide(p, 1); gen++; // [A, B, B', C, …]
  const copy = deckInfo(p).slides[2].part, menu = { gen, part: copy, at: 2 }; // the copy's menu opens
  p = hist.pop()!; gen++; // undo: the copy is gone, and index 2 is C
  assert.equal(deckInfo(p).slides[menu.at].part, before[2], "the index the menu opened with is another slide now");
  // what the editor does when the item is picked: the deck changed since the menu opened, so nothing (and it says so)
  assert.ok(stale(menu, gen));
  assert.match(STALE, /nothing was done/);
  // and by identity the slide is gone, never C
  assert.equal(slideNow(p, menu.part), -1);
  // the editor's slide menu is built that way: every item finds its slide by part, every menu through deckMenu
  const ed = SRC("Editor.tsx");
  assert.match(ed, /const slideAt = \(sp: string, act: \(i: number\) => void\) => \(\) => \{ const i = slideNow\(latest\.current, sp\)/);
  for (const item of ["Duplicate slide", "Delete slide", "Move up", "Move down", "New slide after this one"]) assert.match(ed, new RegExp(`label: "${item}"[^\\n]*onClick: slideAt\\(sp,`), item);
  assert.equal(ed.match(/openMenuAt\(/g)?.length, 1, "openMenuAt only inside deckMenu: every menu of the editor is guarded");
  assert.match(ed, /function changed\(\) \{ gen\.current\+\+; if \(menuOpen\.current\) \{ menuOpen\.current = false; closeMenu\(\); \} \}/);
  assert.match(ed, /if \(next === latest\.current\) return;\n    changed\(\);/, "every commit counts");
  assert.match(ed, /const restore = \(p: Pkg\) => \{\n[^\n]*\n    changed\(\);/, "every undo and redo counts");
});

test("R10-2. a table cell's menu holds the table by id and its row and column by their own ids; after the deck changed it does nothing", () => {
  let p = basic();
  const part = deckInfo(p).slides[2].part;
  let k: string;
  [p, k] = E.addShape(p, part, { kind: "table", box: { x: 40, y: 300, w: 300, h: 90 }, rows: 3, cols: 2 });
  // rows and columns with their own ids, as PowerPoint writes them ([MS-ODRAWXML] a16:rowId / a16:colId)
  p = edit(p, part, (x) => {
    const tbl = deep(E.find(x, k)!.el, "a:tbl")[0];
    every(tbl, "a:tr").forEach((tr, i) => tr.kids.push(frag(`<a:extLst xmlns:a="${A}"><a:ext uri="{0D108BD9-81ED-4DB2-BD59-A6C34878D82A}"><a16:rowId xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main" val="${1000 + i}"/></a:ext></a:extLst>`)));
    every(first(tbl, "a:tblGrid"), "a:gridCol").forEach((gc, i) => gc.kids.push(frag(`<a:extLst xmlns:a="${A}"><a:ext uri="{9D8B030D-6E8A-4147-A177-3AD203B41FA5}"><a16:colId xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main" val="${2000 + i}"/></a:ext></a:extLst>`)));
  });
  ok(p);
  const before = p, gen0 = 0;
  // a row goes in before R2; the menu opens while typing in R2 (now the third row)
  p = E.tableEdit(p, part, k, "rowAbove", 1, 0);
  const held = holdCell(p, part, k, "2:0")!, menu = { gen: gen0 + 1, held };
  assert.deepEqual([held.r, held.rowId], [2, "1001"]);
  // undo: R2 is the second row again, and the third row is R3
  p = before;
  assert.ok(stale(menu, gen0 + 2), "the deck changed under the menu: the editor does nothing");
  const now = cellNow(p, held)!;
  assert.equal(now.r, 1, "by its own id, the row held is R2 where it is now (by number it would be R3)");
  // deleting what the menu holds, by identity, takes R2 away and leaves R3
  const after = E.tableEdit(p, part, now.key, "delRow", now.r, now.c);
  const rows = (q: Pkg) => every(deep(E.find(xmlOf(q, part)!, now.key)!.el, "a:tbl")[0], "a:tr").map((tr) => deep(tr, "a16:rowId")[0]?.attrs.val);
  assert.deepEqual(rows(after), ["1000", "1002"]);
  // a row without an id is only its number: then only the count keeps it true (the editor's menus are all counted)
  const ed = SRC("Editor.tsx");
  assert.match(ed, /const held: CellHeld \| null = key !== undefined \? holdCell\(latest\.current, partRef\.current, key, text\?\.cell \?\? "0:0"\) : null;/);
  assert.match(ed, /const now = held\.part === partRef\.current \? cellNow\(latest\.current, held\) : null;/);
});

// native ink as PowerPoint writes it ([MS-PPTX]: p:contentPart with p14 parts, in mc:AlternateContent with a picture)
function withInk(p0: Pkg, at = 2): [Pkg, string, string] {
  let p = p0;
  const part = deckInfo(p).slides[at].part;
  p = setOverride(withParts(p, { "ppt/ink/ink1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML"><inkml:trace>0 0, 10 10, 20 4</inkml:trace></inkml:ink>`) }), "ppt/ink/ink1.xml", "application/inkml+xml");
  let rInk: string, rPic: string;
  [p, rInk] = addRel(p, part, "http://schemas.microsoft.com/office/2011/relationships/ink", "ppt/ink/ink1.xml");
  [p, rPic] = addRel(p, part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", names(p).find((n) => /^ppt\/media\/.*\.png$/.test(n))!);
  const id = String(E.maxId(xmlOf(p, part)!) + 1);
  const ink = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" Requires="p14"><p:contentPart p14:bwMode="auto" r:id="${rInk}"><p14:nvContentPartPr><p14:cNvPr id="${id}" name="Ink ${Number(id) - 1}"/><p14:cNvContentPartPr/><p14:nvPr/></p14:nvContentPartPr><p14:xfrm><a:off x="${emu(500)}" y="${emu(300)}"/><a:ext cx="${emu(160)}" cy="${emu(64)}"/></p14:xfrm></p:contentPart></mc:Choice><mc:Fallback><p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Ink ${Number(id) - 1}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rPic}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${emu(496)}" y="${emu(296)}"/><a:ext cx="${emu(168)}" cy="${emu(72)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></mc:Fallback></mc:AlternateContent>`;
  p = edit(p, part, (x) => E.insertShapes(E.treeOf(x), [elsOf(parse(`<w xmlns:a="${A}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="${P}">${ink}</w>`))[0]]));
  return [p, part, slideModel(p, at, true).shapes.find((s) => s.layer === 2 && s.alt)!.key];
}
const cp = (p: Pkg, part: string, key: string) => deep(E.find(xmlOf(p, part)!, key)!.el, "p:contentPart")[0];
const off = (x: X | undefined) => { const o = first(x, "a:off"), e = first(x, "a:ext"); return [o, e].map((v) => v && Object.values(v.attrs).map(Number)).flat(); };

test("R10-3. moving native ink moves its p14:xfrm (and its fallback picture with it); a p:contentPart holding what it can't is refused", () => {
  const [p, part, key] = withInk(basic());
  ok(p);
  const s = slideModel(p, 2, true).shapes.find((x) => x.layer === 2 && x.key === key)!;
  assert.deepEqual([s.xfrm.x, s.xfrm.y, s.xfrm.w, s.xfrm.h], [496, 296, 168, 72], "drawn as its fallback picture");
  const q = E.setBox(p, part, key, { ...s.xfrm, x: s.xfrm.x - 300, y: s.xfrm.y + 60, w: s.xfrm.w * 1.5, h: s.xfrm.h * 1.5 });
  const c = cp(q, part, key);
  assert.ok(!first(c, "p:spPr"), "no p:spPr in a p:contentPart");
  // the ink's own frame moved and stretched with the picture, keeping where it sits against it (4 pt in, at 1.5x)
  assert.deepEqual(off(first(c, "p14:xfrm")), [emu(196 + 6), emu(356 + 6), emu(240), emu(96)]);
  assert.deepEqual(off(at(deep(E.find(xmlOf(q, part)!, key)!.el, "p:pic")[0], "p:spPr", "a:xfrm")), [emu(196), emu(356), emu(252), emu(108)]);
  ok(q);
  // what the old code wrote: refused, by the content model of p:contentPart ([MS-PPTX])
  const bad = edit(p, part, (x) => { deep(E.find(x, key)!.el, "p:contentPart")[0].kids.push(frag(`<p:spPr xmlns:p="${P}" xmlns:a="${A}"><a:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/></a:xfrm></p:spPr>`)); });
  assert.match(saveProblem(bad) ?? "", /p:contentPart on ppt\/slides\/slide3\.xml holds p:spPr where it can't/);
  assert.throws(() => checkedSave(bad), /wasn't saved/);
});

test("R10-4. duplicating and pasting native ink give every form of the copy one new id (p14:cNvPr too); shared or disagreeing ids are refused", () => {
  const [p, part, key] = withInk(basic());
  const ids = (q: Pkg, k: string) => { const e = E.find(xmlOf(q, part)!, k)!.el; return [...deep(e, "p:cNvPr"), ...deep(e, "p14:cNvPr")].map((c) => c.attrs.id); };
  const orig = ids(p, key)[0];
  const [d, [dk]] = E.duplicateShapes(p, part, [key]);
  assert.equal(new Set(ids(d, dk)).size, 1, "both forms of the copy say the same id");
  assert.notEqual(ids(d, dk)[0], orig);
  assert.notEqual(relsOf(d, part).find((r) => r.id === cp(d, part, dk).attrs["r:id"])?.part, "ppt/ink/ink1.xml", "the copy has its own ink part, as PowerPoint gives it");
  ok(d);
  const clip = E.copyShapes(p, part, [key])!;
  for (const to of [part, deckInfo(p).slides[0].part]) {
    const [q, [pk]] = E.pasteShapes(p, to, clip, 18, 18);
    const e = E.find(xmlOf(q, to)!, pk)!.el, all = [...deep(e, "p:cNvPr"), ...deep(e, "p14:cNvPr")].map((c) => c.attrs.id);
    assert.equal(new Set(all).size, 1);
    if (to === part) assert.notEqual(all[0], orig);
    assert.deepEqual(shapeProblems(q, to), []);
    ok(q);
  }
  // the old copies: the p14:cNvPr kept the original's id, so two shapes share it and the copy's forms disagree
  const old = edit(d, part, (x) => { deep(E.find(x, dk)!.el, "p14:cNvPr")[0].attrs.id = orig; });
  const probs = shapeProblems(old, part);
  assert.ok(probs.includes(`a shape on ${part} has the ids ${orig} and ${ids(d, dk)[1]} in its different forms`), probs.join("; "));
  assert.ok(probs.includes(`two shapes on ${part} have the id ${orig}`), probs.join("; "));
  assert.match(saveProblem(old) ?? "", /has the ids \d+ and \d+ in its different forms/);
  // a new shape never takes an id ink has
  const [n, nk] = E.addShape(p, part, { kind: "text", box: { x: 1, y: 1, w: 10, h: 10 } });
  assert.ok(Number(E.idOfKey(xmlOf(n, part)!, nk)) > Number(orig));
});

test("R10-5. a placeholder pasted onto a slide whose layout has none like it takes everything it inherited with it: \"Quarterly Review\" stays centred 60 pt Aptos Display", () => {
  const p = basic();
  const from = deckInfo(p).slides[0].part, title = slideModel(p, 0, true).shapes.find((s) => s.layer === 2 && s.kind === "sp" && s.ph === "ctrTitle")!;
  assert.equal(title.kind === "sp" && title.body!.paras[0].runs.map((r) => r.text).join(""), "Quarterly Review");
  const blank = deckInfo(p).layouts.find((l) => l.name === "Blank")!;
  const q0 = E.addSlide(p, blank.part, 5), to = deckInfo(q0).slides[5].part;
  const [q, [k]] = E.pasteShapes(q0, to, E.copyShapes(p, from, [title.key])!);
  const pasted = slideModel(q, 5, true).shapes.find((s) => s.layer === 2 && s.key === k)!;
  assert.equal(pasted.kind === "sp" && pasted.ph, null, "a shape of its own");
  const look = (s: Shape) => JSON.stringify(s, (key, v) => (["key", "id", "name", "layer", "ph", "prompt", "geomSrc", "src", "textBox"].includes(key) ? undefined : v));
  assert.equal(look(pasted), look(title), "drawn exactly as it was: box, text look, everything");
  const r0 = pasted.kind === "sp" ? pasted.body!.paras[0] : null;
  assert.deepEqual([r0?.align, r0?.runs[0].size, r0?.runs[0].font], ["ctr", 60, "Aptos Display"]);
  ok(q);
  // a text placeholder with nothing in it gets an empty text body that takes the same look
  const lay = deckInfo(p).layouts.find((l) => l.name === "Title and Content")!;
  const e0 = E.addSlide(p, lay.part, 0), body = slideModel(e0, 0, true).shapes.find((s) => s.layer === 2 && s.kind === "sp" && (s.ph === "body" || s.ph === "obj"))!;
  const e1 = E.addSlide(e0, blank.part, 1), [e2, [ek]] = E.pasteShapes(e1, deckInfo(e1).slides[1].part, E.copyShapes(e0, deckInfo(e0).slides[0].part, [body.key])!);
  const eb = slideModel(e2, 1, true).shapes.find((s) => s.layer === 2 && s.key === ek)!;
  assert.ok(eb.kind === "sp" && eb.body && body.kind === "sp", "it still holds text");
  assert.equal(eb.kind === "sp" && eb.body!.paras[0].endSize, body.kind === "sp" ? body.body!.paras[0].endSize : -1);
});

test("R10-6. an xfrm with only a turn and a flip is read as PowerPoint reads it (at the origin, no size, turned and flipped), and a nudge keeps the turn and the flip", () => {
  let p = basic();
  const part = deckInfo(p).slides[0].part, t = slideModel(p, 0, true).shapes.find((s) => s.layer === 2 && s.kind === "sp" && s.ph === "ctrTitle")!;
  p = edit(p, part, (x) => { const pr = first(E.find(x, t.key)!.el, "p:spPr")!; pr.kids = pr.kids.filter((k) => !isX(k) || k.tag !== "a:xfrm"); pr.kids.unshift(frag(`<a:xfrm xmlns:a="${A}" rot="5400000" flipH="1"/>`)); });
  const m = slideModel(p, 0, true).shapes.find((s) => s.layer === 2 && s.key === t.key)!;
  // PowerPoint (its own PDF and save of this deck, xfrm10.pptx): the title isn't drawn, and it saves the xfrm back as
  // rot 5400000, flipH, a:off 0,0, a:ext 0,0: the place isn't taken from the layout, the turn and flip are kept
  assert.deepEqual([m.xfrm.rot, m.xfrm.flipH, m.xfrm.flipV, m.xfrm.x, m.xfrm.y, m.xfrm.w, m.xfrm.h], [90, true, false, 0, 0, 0, 0]);
  // nudge right, as the editor does: the box it reads, moved
  const q = E.setBox(p, part, t.key, { ...m.xfrm, x: m.xfrm.x + 1 });
  const xf = at(E.find(xmlOf(q, part)!, t.key)!.el, "p:spPr", "a:xfrm")!;
  assert.deepEqual([xf.attrs.rot, xf.attrs.flipH, xf.attrs.flipV], ["5400000", "1", undefined]);
  assert.deepEqual([first(xf, "a:off")!.attrs.x, first(xf, "a:off")!.attrs.y, first(xf, "a:ext")!.attrs.cx], [String(emu(1)), "0", "0"]);
  ok(q);
  // dragged bigger, it's where it was dragged to, still turned and flipped
  const r = E.setBox(q, part, t.key, { ...m.xfrm, x: 100, y: 50, w: 300, h: 80 }), rm = slideModel(r, 0, true).shapes.find((s) => s.layer === 2 && s.key === t.key)!;
  assert.deepEqual([rm.xfrm.x, rm.xfrm.y, rm.xfrm.w, rm.xfrm.h, rm.xfrm.rot, rm.xfrm.flipH], [100, 50, 300, 80, 90, true]);
  // one place reader for every kind of shape (model.ts placeOf): pictures and tables read a partial xfrm the same way
  assert.match(SRC("model.ts"), /const xfrm = placeOf\(spPrs\.map\(\(s\) => first\(s, "a:xfrm"\)\)\);[\s\S]*const xfrm = placeOf\(spPrs\.map\(\(s\) => first\(s, "a:xfrm"\)\)\);[\s\S]*const xfrm = placeOf\(chain\.map\(\(s\) => first\(s, "p:xfrm"\)\)\);/);
});

// ── R10-7: deleting an animated shape, as PowerPoint does ──
let tid = 100;
const fx = (spid: string, node: string, dur = 500, cond = `<p:cond delay="0"/>`) => { const id = tid; tid += 3; return `<p:par><p:cTn id="${id}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="${node}"><p:stCondLst>${cond}</p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="${id + 1}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${id + 2}" dur="${dur}"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par>`; };
const par = (delay: string, kids: string) => { const id = tid++; return `<p:par><p:cTn id="${id}" fill="hold"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst><p:childTnLst>${kids}</p:childTnLst></p:cTn></p:par>`; };
/** ppt-basic's third slide with shapes named `names` and this timing (its main sequence; a trigger by one of them). */
function animated(shapes: string[], build: (id: Record<string, string>) => { main: string; trig?: { by: string; kids: string } }): [Pkg, string, Record<string, string>] {
  let p = basic();
  const part = deckInfo(p).slides[2].part, id: Record<string, string> = {};
  shapes.forEach((nm, i) => { let k: string; [p, k] = E.addShape(p, part, { kind: "shape", prst: "rect", box: { x: 30 + i * 100, y: 380, w: 80, h: 60 } }); id[nm] = E.idOfKey(xmlOf(p, part)!, k)!; p = edit(p, part, (x) => { deep(E.find(x, k)!.el, "p:cNvPr")[0].attrs.name = nm; }); });
  tid = 100;
  const { main, trig } = build(id);
  const t = trig ? `<p:seq concurrent="1" nextAc="seek"><p:cTn id="${tid++}" restart="whenNotActive" fill="hold" evtFilter="cancelBubble" nodeType="interactiveSeq"><p:stCondLst><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${trig.by}"/></p:tgtEl></p:cond></p:stCondLst><p:endSync evt="end" delay="0"><p:rtn val="all"/></p:endSync><p:childTnLst>${trig.kids}</p:childTnLst></p:cTn><p:nextCondLst><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${trig.by}"/></p:tgtEl></p:cond></p:nextCondLst></p:seq>` : "";
  const xml = `<p:timing xmlns:p="${P}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${main}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>${t}</p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${Object.values(id).map((s) => `<p:bldP spid="${s}" grpId="0" animBg="1"/>`).join("")}</p:bldLst></p:timing>`;
  p = edit(p, part, (x) => { x.kids = x.kids.filter((k) => !isX(k) || k.tag !== "p:timing"); put(x, frag(xml), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]); });
  return [p, part, id];
}
/** A slide's animations in short: each sequence's click groups {start: sub-groups @start, effects shape:how[conditions]}. */
function timeline(x: X): string {
  const nm = Object.fromEntries(deep(x, "p:cNvPr").map((c) => [c.attrs.id, c.attrs.name]));
  const t = first(x, "p:timing");
  if (!t) return "none";
  const mainId = first(deep(t, "p:seq").find((q) => first(q, "p:cTn")?.attrs.nodeType === "mainSeq"), "p:cTn")?.attrs.id;
  const cond = (cd: X) => (cd.attrs.evt ? `${cd.attrs.evt}(${deep(cd, "p:tn")[0] ? (deep(cd, "p:tn")[0].attrs.val === mainId ? "main" : "node") : nm[deep(cd, "p:spTgt")[0]?.attrs.spid] ?? ""})` : cd.attrs.delay ?? "empty");
  const conds = (c: X) => elsOf(first(c, "p:stCondLst")).map(cond).join("+");
  return deep(t, "p:seq").map((q) => {
    const c = first(q, "p:cTn")!;
    return `${c.attrs.nodeType}${c.attrs.nodeType === "interactiveSeq" ? ` by ${conds(c)}` : ""} ` + elsOf(first(c, "p:childTnLst")).map((g) => {
      const gc = first(g, "p:cTn")!;
      return `{${conds(gc)}: ${elsOf(first(gc, "p:childTnLst")).map((sp) => { const sc = first(sp, "p:cTn")!; return `@${conds(sc)} ${elsOf(first(sc, "p:childTnLst")).map((e) => { const ec = first(e, "p:cTn")!, cs = conds(ec); return `${nm[deep(e, "p:spTgt")[0]?.attrs.spid] ?? "?"}:${ec.attrs.nodeType}${cs === "0" ? "" : `[${cs}]`}`; }).join(" ")}`; }).join(" | ")}}`;
    }).join(" ");
  }).join(" / ") + ` · builds ${deep(t, "p:bldP").map((b) => nm[b.attrs.spid]).join(" ")}`;
}
const removed = (p: Pkg, part: string, id: string) => E.removeShapes(p, part, [E.keyOfId(xmlOf(p, part)!, id)!]);

test("R10-7. deleting an animated shape leaves nothing waiting on it: conditions on its nodes go, what it triggered joins the main sequence, and the effects after it are timed again, as PowerPoint writes it", () => {
  // [A, B after A] [C, also when A's effect ends] and clicking A plays D: Codex's case (C waited on node 5 for ever)
  const chain = (only: boolean) => animated(["A", "B", "C", "D"], (i) => ({
    main: par("indefinite", par("0", fx(i.A, "clickEffect")) + par("500", fx(i.B, "afterEffect"))) + par("indefinite", par("0", fx(i.C, "clickEffect", 500, `${only ? "" : '<p:cond delay="0"/>'}<p:cond evt="end" delay="0"><p:tn val="102"/></p:cond>`))),
    trig: { by: i.A, kids: par("0", par("0", fx(i.D, "clickEffect"))) },
  }));
  for (const only of [false, true]) {
    const [p, part, id] = chain(only);
    assert.equal(timeline(xmlOf(p, part)!), `mainSeq {indefinite: @0 A:clickEffect | @500 B:afterEffect} {indefinite: @0 C:clickEffect[${only ? "" : "0+"}end(node)]} / interactiveSeq by onClick(A) {0: @0 D:clickEffect} · builds A B C D`);
    ok(p);
    const q = removed(p, part, id.A);
    // what PowerPoint saved after deleting A from the same deck: B starts with the slide, C's condition is gone (an
    // empty one when it was the only one), D's effect is a click of its own at the end of the main sequence
    assert.equal(timeline(xmlOf(q, part)!), `mainSeq {indefinite+onBegin(main): @0 B:afterEffect} {indefinite: @0 C:clickEffect${only ? "[empty]" : ""}} {indefinite: @0 D:clickEffect} · builds B C D`);
    assert.deepEqual(slideProblems(q, part), []);
    ok(q);
  }
  // a click group's lead goes: the effects after and with it join the group before, timed from its end
  {
    const [p, part, id] = animated(["X", "A", "B", "C", "D", "E", "F"], (i) => ({
      main: par("indefinite", par("0", fx(i.X, "clickEffect", 700))) + par("indefinite", par("0", fx(i.A, "clickEffect")) + par("500", fx(i.B, "afterEffect", 300) + fx(i.C, "withEffect", 600)) + par("1100", fx(i.D, "afterEffect", 400))),
      trig: { by: i.A, kids: par("0", par("0", fx(i.E, "clickEffect")) + par("500", fx(i.F, "afterEffect"))) },
    }));
    assert.equal(timeline(xmlOf(removed(p, part, id.A), part)!), "mainSeq {indefinite: @0 X:clickEffect | @700 B:afterEffect C:withEffect | @1300 D:afterEffect} {indefinite: @0 E:clickEffect | @500 F:afterEffect} · builds X B C D E F");
  }
  {
    const [p, part, id] = animated(["X", "A", "B", "C"], (i) => ({ main: par("indefinite", par("0", fx(i.X, "clickEffect", 700))) + par("indefinite", par("0", fx(i.A, "clickEffect") + fx(i.B, "withEffect", 900))) + par("indefinite", par("0", fx(i.C, "clickEffect"))) }));
    assert.equal(timeline(xmlOf(removed(p, part, id.A), part)!), "mainSeq {indefinite: @0 X:clickEffect B:withEffect} {indefinite: @0 C:clickEffect} · builds X B C");
  }
  {
    const [p, part, id] = animated(["A", "B", "C", "D", "G"], (i) => ({ main: par("indefinite", par("0", fx(i.B, "clickEffect")) + par("500", fx(i.A, "afterEffect", 800)) + par("1300", fx(i.C, "afterEffect", 200))) + par("indefinite", par("0", fx(i.D, "clickEffect")) + par("500", fx(i.G, "withEffect"))) }));
    assert.equal(timeline(xmlOf(removed(p, part, id.A), part)!), "mainSeq {indefinite: @0 B:clickEffect | @500 C:afterEffect} {indefinite: @0 D:clickEffect | @500 G:withEffect} · builds B C D G");
  }
  // the check: a condition naming a time node that isn't there refuses the save (PowerPoint drops it silently)
  const [p, part] = chain(false);
  const dangling = edit(p, part, (x) => { deep(x, "p:tn")[0].attrs.val = "99"; });
  assert.match(saveProblem(dangling) ?? "", /waits on a time node that isn't in its timing \(p:tn val="99"\)/);
});

test("R10-8. (found by the random edit-sequence test) a slide's drawing follows the deck's table styles: a table put in on one slide that adds the style another's names redraws that one too", () => {
  let p = open("gen.pptx");
  const i = deckInfo(p).slides.findIndex((_, n) => slideModel(p, n).shapes.some((s) => s.kind === "table"));
  const fills = (q: Pkg) => (slideModel(q, i).shapes.find((s) => s.kind === "table") as any).cells.map((c: any) => c.fill.kind).join(",");
  const was = fills(p);
  [p] = E.addShape(p, deckInfo(p).slides[0].part, { kind: "table", box: { x: 10, y: 10, w: 100, h: 40 }, rows: 2, cols: 2 });
  assert.equal(fills(p), fills(openPkg(checkedSave(p))), "drawn as the saved file draws it");
  assert.notEqual(fills(p), was, "the style it names is there now");
});

test("R10-9. (found by the random edit-sequence test) a table whose rows say h=\"0\" keeps a frame as tall as its rows are drawn when a row or column changes", () => {
  const p = open("gen.pptx");
  const i = deckInfo(p).slides.findIndex((_, n) => slideModel(p, n).shapes.some((s) => s.kind === "table")), part = deckInfo(p).slides[i].part;
  const t = slideModel(p, i, true).shapes.find((s) => s.kind === "table")!;
  const q = E.tableEdit(p, part, t.key, "delRow", 1, 0);
  const cy = Number(at(E.find(xmlOf(q, part)!, t.key)!.el, "p:xfrm", "a:ext")!.attrs.cy);
  const drawn = slideModel(q, i, true).shapes.find((s) => s.layer === 2 && s.key === t.key)!;
  assert.ok(cy > 0 && Math.abs(cy / 12700 - drawn.xfrm.h) < 0.01, `the frame says ${cy / 12700} pt, the rows are drawn ${drawn.xfrm.h} pt tall`);
});

test("R10-10. (found by the random edit-sequence test) a picture copied, then taken away by an undo, still pastes: its bytes come along again", () => {
  const p0 = basic(), part = deckInfo(p0).slides[1].part;
  const png = readFileSync(new URL("tiny.jpg", FIX));
  const [p1, k] = E.addShape(p0, part, { kind: "picture", box: { x: 10, y: 10, w: 50, h: 50 }, bytes: new Uint8Array(png), ext: "jpeg" });
  const clip = E.copyShapes(p1, part, [k])!;
  const media = relsOf(p1, part).find((r) => r.id === deep(E.find(xmlOf(p1, part)!, k)!.el, "a:blip")[0].attrs["r:embed"])!.part;
  assert.ok(!names(p0).includes(media), "the undo took the picture's file away");
  const [p2, [pk]] = E.pasteShapes(p0, part, clip);
  const to = relsOf(p2, part).find((r) => r.id === deep(E.find(xmlOf(p2, part)!, pk)!.el, "a:blip")[0].attrs["r:embed"])!.part;
  assert.ok(names(p2).includes(to));
  ok(p2);
});

test("R10-11. (found by the random edit-sequence test) shapes sharing an id get their own as the editor opens a deck, and copies of a chart own their chart", () => {
  const p = open("gen.pptx");
  const part = deckInfo(p).slides[3].part;
  assert.deepEqual(shapeProblems(p, part), [`two shapes on ${part} have the id 5`], "as pptxgenjs wrote it");
  const q = E.uniqueIds(p);
  assert.deepEqual(shapeProblems(q, part), []);
  assert.equal(Object.keys(E.uniqueIds(basic()).over).length, 0, "a deck with nothing shared is left as it was");
  ok(q);
  assert.match(SRC("Editor.tsx"), /const start = useMemo\(\(\) => \("pkg" in opened && opened\.pkg \? E\.uniqueIds\(opened\.pkg\) : null\), \[opened\]\);/);
  // a chart duplicated on its slide: a chart of its own (two frames never share one chart part)
  const ci = deckInfo(p).slides.findIndex((_, n) => slideModel(p, n).shapes.some((s) => s.kind === "frame" && (s as any).what === "chart"));
  const cpart = deckInfo(p).slides[ci].part, chart = slideModel(p, ci).shapes.find((s) => s.kind === "frame")!;
  const [d, [dk]] = E.duplicateShapes(p, cpart, [chart.key]);
  const rid = (q2: Pkg, k: string) => deep(E.find(xmlOf(q2, cpart)!, k)!.el, "c:chart")[0].attrs["r:id"];
  const target = (q2: Pkg, k: string) => relsOf(q2, cpart).find((r) => r.id === rid(q2, k))!.part;
  assert.notEqual(target(d, dk), target(d, chart.key));
  ok(d);
});

test("R10-12. the random edit-sequence test drives the menus' rules too: a menu held by identity, invalidated by any change", () => {
  const fz = readFileSync(new URL("./office-deck-fuzz.ts", import.meta.url), "utf8");
  for (const op of ["menu: open", "menu: pick", "undo", "redo"]) assert.match(fz, new RegExp(`name: "${op}"`));
  assert.match(fz, /if \(stale\(h, s\.gen\)\) return/);
  assert.match(fz, /contentPart/);
  assert.match(fz, /interactiveSeq/);
  assert.match(fz, /rot: "5400000", flipH: "1"/);
});
