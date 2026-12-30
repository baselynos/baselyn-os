// The review's eleventh round (Codex on office-parity 8cbb553): one test per finding, each failing before its fix, and
// the classes behind them: typing held like every other pending target, one relationship closure for copy and paste
// keyed by the part that owns each id, the check over every relationship-id attribute, and unlinking that keeps the
// shape's own p:style references above what it inherited.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { addRel, bytesOf, edit, names, openPkg, relsName, relsOf, setOverride, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel, type Shape } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { checkedSave, saveProblem } from "../src/office/deck/pptx/check.ts";
import { danglingRids } from "../src/office/deck/pptx/check.ts";
import { at, deep, every, first, isX, parse, put, type X } from "../src/office/deck/pptx/xml.ts";
import { withSmartArt as smartArt } from "./office-deck-fuzz.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const basic = () => open("ppt-basic.pptx");
const A = "http://schemas.openxmlformats.org/drawingml/2006/main", P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const frag = (xml: string) => { const x = parse(xml); for (const k of Object.keys(x.attrs)) if (k.startsWith("xmlns")) delete x.attrs[k]; return x; };
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const shapeAt = (p: Pkg, i: number, key: string) => slideModel(p, i, true).shapes.find((s) => s.layer === 2 && s.key === key)!;
// a shape's look, without what says where or which it is (a field's words are its slide's; a picture by its bytes)
const look = (p: Pkg, s: Shape | undefined) => (s ? JSON.stringify(s, (k, v) => (["key", "id", "name", "layer", "ph", "prompt", "geomSrc", "src", "textBox", "x", "y"].includes(k) ? undefined : (k === "part" || k === "picture") && typeof v === "string" ? `${bytesOf(p, v)?.length}` : v && typeof v === "object" && v.fld ? { ...v, text: undefined } : v)) : null);
const blankAfter = (p: Pkg) => { const b = deckInfo(p).layouts.find((l) => l.name === "Blank") ?? deckInfo(p).layouts.at(-1)!; const q = E.addSlide(p, b.part, deckInfo(p).slides.length); return [q, deckInfo(q).slides.length - 1, deckInfo(q).slides.at(-1)!.part] as const; };

test("R11-1. typing in a table cell is held by its row and column: an undo that moves the cell ends the typing (Alpha, Bravo, Charlie: a row in above Bravo, type in Bravo, undo)", () => {
  for (const ids of [false, true]) {
    let p = basic();
    const part = deckInfo(p).slides[2].part;
    let k: string;
    [p, k] = E.addShape(p, part, { kind: "table", box: { x: 40, y: 300, w: 300, h: 90 }, rows: 3, cols: 1 });
    p = edit(p, part, (x) => {
      every(deep(E.find(x, k)!.el, "a:tbl")[0], "a:tr").forEach((tr, i) => {
        const tc = first(tr, "a:tc")!, tb = first(tc, "a:txBody")!;
        tb.kids = tb.kids.filter((c) => !isX(c) || c.tag !== "a:p");
        tb.kids.push(frag(`<a:p xmlns:a="${A}"><a:r><a:rPr lang="en-US"/><a:t>${["Alpha", "Bravo", "Charlie"][i]}</a:t></a:r></a:p>`));
        if (ids) tr.kids.push(frag(`<a:extLst xmlns:a="${A}"><a:ext uri="{0D108BD9-81ED-4DB2-BD59-A6C34878D82A}"><a16:rowId xmlns:a16="http://schemas.microsoft.com/office/drawing/2014/main" val="${100 + i}"/></a:ext></a:extLst>`));
      });
    });
    const before = p; // what an undo goes back to
    p = E.tableEdit(p, part, k, "rowAbove", 1, 0);
    const words = (q: Pkg) => every(deep(E.find(xmlOf(q, part)!, k)!.el, "a:tbl")[0], "a:tr").map((tr) => deep(tr, "a:t").map((t) => t.kids.join("")).join(""));
    assert.deepEqual(words(p), ["Alpha", "", "Bravo", "Charlie"]);
    // typing starts in Bravo, now the third row
    const typing = E.textTarget(p, part, { key: k, id: E.idOfKey(xmlOf(p, part)!, k)!, cell: "2:0", part })!;
    // undo the row: Bravo is the second row again, and the third is Charlie
    const now = E.retarget(before, part, typing);
    if (!ids) assert.equal(now, null, "a cell known only by its numbers: the table changed size under it, so the typing ends");
    else {
      assert.equal(now?.cell, "1:0", "a cell with its row's own id: the typing follows Bravo");
      const q = E.setParas(before, part, now!.key, [{ pPr: null, end: null, runs: [{ text: "Bravo typed", rPr: null }] }], now!.cell);
      assert.deepEqual(words(q), ["Alpha", "Bravo typed", "Charlie"], "Charlie is never written over");
    }
    // typing that the table didn't change under keeps its cell (an undo of the words typed)
    assert.equal(E.retarget(p, part, typing)?.cell, "2:0");
  }
  // the editor's undo and redo read the typing again through retarget, and end it when that says so
  const ed = readFileSync(new URL("../src/office/deck/pptx/Editor.tsx", import.meta.url), "utf8");
  assert.match(ed, /if \(textRef\.current\) \{ const t = E\.retarget\(p, partNow, textRef\.current\); if \(t\) rebuildText\(p, t\); else \{ setText\(null\); setEditParas\(null\); \} \}/);
});

// SmartArt as PowerPoint writes it (the sequence test's own builder): the frame names its data (r:dm), the data names its
// saved drawing by an id of the SLIDE's relationships (dsp:dataModelExt/@relId), here rId99
function withSmartArt(p0: Pkg, at0: number): [Pkg, string, string] {
  const part = deckInfo(p0).slides[at0].part, [p, id] = smartArt(p0, part, { x: 100, y: 300, w: 200, h: 50 }, "rId99");
  return [p, part, E.keyOfId(xmlOf(p, part)!, id)!];
}
const words = (s: Shape | undefined) => (s && s.kind === "frame" ? s.kids.map((k) => (k.kind === "sp" ? k.body?.paras.map((pp) => pp.runs.map((r) => r.text).join("")).join("") : "")) : []);

test("R11-2. SmartArt pasted onto another slide (or duplicated) brings its saved drawing: the data names it by the slide's relationship, which is made again", () => {
  const [p, part, key] = withSmartArt(basic(), 3);
  ok(p);
  assert.deepEqual(words(shapeAt(p, 3, key)), ["Plan", "Build"]);
  const [q0, at0, blank] = blankAfter(p);
  const [q, [k]] = E.pasteShapes(q0, blank, E.copyShapes(p, part, [key])!);
  assert.deepEqual(words(shapeAt(q, at0, k)), ["Plan", "Build"], "the pasted diagram draws");
  // its own data part, whose drawing reference is a relationship of the slide it's on, to its own drawing
  const dm = deep(E.find(xmlOf(q, blank)!, k)!.el, "dgm:relIds")[0].attrs["r:dm"], data = relsOf(q, blank).find((r) => r.id === dm)!.part;
  const relId = deep(xmlOf(q, data), "dsp:dataModelExt")[0].attrs.relId, drawing = relsOf(q, blank).find((r) => r.id === relId);
  assert.ok(drawing && /diagramDrawing$/.test(drawing.type) && drawing.part !== "ppt/diagrams/drawing1.xml", "a drawing of its own, named by this slide's relationship");
  ok(q);
  // duplicated on its own slide: a data and a drawing of its own too
  const [d, [dk]] = E.duplicateShapes(p, part, [key]);
  const dmOf = (x: Pkg, kk: string) => relsOf(x, part).find((r) => r.id === deep(E.find(xmlOf(x, part)!, kk)!.el, "dgm:relIds")[0].attrs["r:dm"])!.part;
  assert.notEqual(dmOf(d, dk), dmOf(d, key));
  const dRel = deep(xmlOf(d, dmOf(d, dk)), "dsp:dataModelExt")[0].attrs.relId;
  assert.notEqual(relsOf(d, part).find((r) => r.id === dRel)?.part, "ppt/diagrams/drawing1.xml");
  assert.deepEqual(words(shapeAt(d, 3, dk)), ["Plan", "Build"]);
  ok(d);
  // the check: a slide whose SmartArt names a drawing relationship it hasn't is refused
  const bad = edit(q, data, (x) => { deep(x, "dsp:dataModelExt")[0].attrs.relId = "rId4242"; });
  assert.match(saveProblem(bad) ?? "", /SmartArt on ppt\/slides\/slide\d+\.xml names its drawing by a relationship the slide hasn't \(dsp:dataModelExt relId="rId4242"\)/);
});

/** Slide 2's title (Title and Text) whose layout placeholder has a picture fill named rId99 in the layout, and whose own
 *  words link to a web page by rId99 in the slide: the same id in two parts. */
function sameIds(): [Pkg, string, string] {
  let p = basic();
  const part = deckInfo(p).slides[1].part, layout = deckInfo(p).slides[1].layout!;
  const png = names(p).find((n) => /^ppt\/media\/.*\.png$/.test(n))!;
  p = edit(p, relsName(layout), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${png.split("/").pop()}"/>`)); });
  p = edit(p, layout, (x) => { const t = deep(x, "p:sp").find((s) => deep(s, "p:ph")[0]?.attrs.type === "title")!; const pr = first(t, "p:spPr")!; put(pr, frag(`<a:blipFill xmlns:a="${A}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><a:blip r:embed="rId99"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>`), E.SPPR_ORDER); });
  p = edit(p, relsName(part), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/>`)); });
  const key = slideModel(p, 1, true).shapes.find((s) => s.layer === 2 && s.kind === "sp" && s.ph === "title")!.key;
  p = edit(p, part, (x) => { const r = deep(E.find(x, key)!.el, "a:rPr")[0] ?? deep(E.find(x, key)!.el, "a:r")[0]; const rPr = r.tag === "a:rPr" ? r : put(r, frag(`<a:rPr xmlns:a="${A}" lang="en-US"/>`), ["a:rPr", "a:t"]); rPr.kids.push(frag(`<a:hlinkClick xmlns:a="${A}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId99"/>`)); });
  return [p, part, key];
}

test("R11-3. what a placeholder inherits is made again from the part that owns it: a layout's picture fill (rId99 there) and the title's own link (rId99 in the slide) both survive the paste", () => {
  const [p, part, key] = sameIds();
  ok(p);
  const src = shapeAt(p, 1, key);
  assert.equal(src.kind === "sp" && src.fill.kind, "img", "a picture fill from the layout");
  const [q0, at0, blank] = blankAfter(p);
  const [q, [k]] = E.pasteShapes(q0, blank, E.copyShapes(p, part, [key])!);
  const out = shapeAt(q, at0, k);
  assert.equal(out.kind === "sp" && out.ph, null, "a shape of its own");
  assert.equal(look(q, out), look(p, src), "the picture fill and the link as they were");
  const e = E.find(xmlOf(q, blank)!, k)!.el, rel = (id: string) => relsOf(q, blank).find((r) => r.id === id)!;
  assert.match(rel(deep(e, "a:blip")[0].attrs["r:embed"]).type, /\/image$/);
  assert.equal(rel(deep(e, "a:hlinkClick")[0].attrs["r:id"]).target, "https://example.com/");
  ok(q);
});

test("R11-4. unlinking never writes what's inherited above the shape's own p:style: a red, minor-font title stays red in the minor font", () => {
  let p = basic();
  const part = deckInfo(p).slides[1].part, key = slideModel(p, 1, true).shapes.find((s) => s.layer === 2 && s.kind === "sp" && s.ph === "title")!.key;
  p = edit(p, part, (x) => { put(E.find(x, key)!.el, frag(`<p:style xmlns:p="${P}" xmlns:a="${A}"><a:lnRef idx="2"><a:schemeClr val="accent2"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent3"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:srgbClr val="FF0000"/></a:fontRef></p:style>`), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]); });
  const src = shapeAt(p, 1, key), run = (s: Shape) => (s.kind === "sp" ? s.body!.paras[0].runs[0] : null);
  assert.deepEqual([run(src)?.color, run(src)?.font], ["#ff0000", slideModel(p, 1).fonts?.minor], "red, in the theme's minor font");
  const [q0, at0, blank] = blankAfter(p);
  const [q, [k]] = E.pasteShapes(q0, blank, E.copyShapes(p, part, [key])!);
  const out = shapeAt(q, at0, k);
  assert.deepEqual([run(out)?.color, run(out)?.font], [run(src)?.color, run(src)?.font]);
  assert.equal(look(q, out), look(p, src), "everything else as it was too: fill and line from the style, size, alignment");
  ok(q);
});

test("R11-5. every placeholder of every fixture, and of variants with p:style fontRef / fillRef / lnRef, theme colours and list styles at every level, looks the same pasted as a shape of its own", () => {
  const variants = (p0: Pkg): Pkg[] => {
    // the layouts' and master's placeholders with list styles at every level in theme colours, and each slide's
    // placeholders with a p:style
    let p = p0;
    for (const l of deckInfo(p).layouts) p = edit(p, l.part, (x) => { for (const sp of deep(x, "p:sp").filter((s) => deep(s, "p:ph").length)) { const tb = first(sp, "p:txBody"); if (!tb) continue; put(tb, frag(`<a:lstStyle xmlns:a="${A}">${Array.from({ length: 9 }, (_, i) => `<a:lvl${i + 1}pPr marL="${i * 228600}" algn="${["l", "ctr", "r"][i % 3]}"><a:defRPr sz="${1200 + i * 200}" b="${i % 2}"><a:solidFill><a:schemeClr val="accent${(i % 6) + 1}"><a:lumMod val="75000"/></a:schemeClr></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl${i + 1}pPr>`).join("")}</a:lstStyle>`), ["a:bodyPr", "a:lstStyle", "a:p"]); } });
    const styled = deckInfo(p).slides.reduce((q, s, i) => edit(q, s.part, (x) => { for (const sh of slideModel(q, i, true).shapes.filter((z) => z.layer === 2 && z.kind === "sp" && z.ph)) { const f = E.find(x, sh.key); if (f && f.el.tag === "p:sp") put(f.el, frag(`<p:style xmlns:p="${P}" xmlns:a="${A}"><a:lnRef idx="1"><a:schemeClr val="accent4"/></a:lnRef><a:fillRef idx="${i % 2}"><a:schemeClr val="accent5"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="${i % 2 ? "major" : "minor"}">${i % 3 ? `<a:schemeClr val="accent2"/>` : ""}</a:fontRef></p:style>`), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]); } }), p);
    return [p0, p, styled];
  };
  let cases = 0;
  for (const f of ["ppt-basic.pptx", "rich.pptx", "gen.pptx"]) for (const [vi, p] of variants(open(f)).entries()) {
    const [q0, at0, blank] = blankAfter(p);
    const srcMaster = (i: number) => deckInfo(p).layouts.find((l) => l.part === deckInfo(p).slides[i].layout)?.master;
    if (deckInfo(q0).layouts.find((l) => l.part === deckInfo(q0).slides[at0].layout)?.master !== srcMaster(0)) continue;
    deckInfo(p).slides.forEach((s, i) => {
      for (const sh of slideModel(p, i, true).shapes.filter((z) => z.layer === 2 && (z as any).ph)) {
        if (srcMaster(i) !== srcMaster(0)) continue;
        const [q, [k]] = E.pasteShapes(q0, blank, E.copyShapes(p, s.part, [sh.key])!);
        const out = shapeAt(q, at0, k);
        if ((out as any).ph) continue; // the Blank layout had one like it: a placeholder still, it takes Blank's look
        assert.equal(look(q, out), look(p, sh), `${f} (${["as it is", "list styles at every level", "and a p:style"][vi]}): slide ${i + 1}'s ${(sh as any).ph} looks the same as a shape of its own`);
        cases++;
      }
    });
  }
  assert.ok(cases >= 30, `${cases} placeholders checked`);
});

test("R11-6. the check looks at every attribute that names a relationship: the relationships namespace under any prefix, VML's o:relid, and SmartArt's drawing reference", () => {
  const p0 = basic(), part = deckInfo(p0).slides[0].part;
  const ext = (inner: string) => edit(p0, part, (x) => { put(x, frag(`<p:extLst xmlns:p="${P}"><p:ext uri="{BWOS-TEST}">${inner}</p:ext></p:extLst>`), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]); });
  // a picture named under another prefix bound to the relationships namespace, and a VML picture's o:relid
  const q = ext(`<a:blip xmlns:a="${A}" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships" rel:embed="rId777"/><v:imagedata xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" o:relid="rId888"/>`);
  // (named as the program names them: rel:embed read as r:embed, its namespace's prefix here)
  assert.deepEqual(danglingRids(q, part), ['r:embed="rId777"', 'o:relid="rId888"']);
  assert.match(saveProblem(q) ?? "", /rId777/);
  // the same attributes naming relationships the slide has pass
  const ok2 = ext(`<a:blip xmlns:a="${A}" xmlns:rel="http://schemas.openxmlformats.org/officeDocument/2006/relationships" rel:embed="rId1"/><v:imagedata xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" o:relid="rId1"/>`);
  assert.deepEqual(danglingRids(ok2, part), []);
  // an attribute merely called relid outside VML's namespace, or r:-looking outside the relationships namespace, isn't one
  assert.deepEqual(danglingRids(ext(`<z:x xmlns:z="urn:example" relid="rId5" z:relid="rId6"/><r:y xmlns:r="urn:example:other" r:id="rId7"/>`), part), []);
  // copy and paste make every one again from its own part: a VML picture's o:relid and a picture under another prefix too
  assert.ok(E.isRelAttr("v:imagedata", "o:relid") && E.isRelAttr("a:blip", "r:embed") && E.isRelAttr("dsp:dataModelExt", "relId") && !E.isRelAttr("a:blip", "relId"));
});
