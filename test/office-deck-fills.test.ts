// Fills and lines a slide draws (model.ts reads them, Render.tsx paints them): pictures laid in tiles (a:tile), the
// preset patterns (a:pattFill, patterns.ts), lines painted with a gradient (a:ln's a:gradFill), and the size a picture
// is at its own resolution (picSize), which a tile is measured by.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addRel, bytesOf, edit, openPkg, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, picSize, slideModel, type SpShape } from "../src/office/deck/pptx/model.ts";
import { PATTERNS, PATTERN_CELL, patternPath } from "../src/office/deck/pptx/patterns.ts";
import { deep, first, parse, type X } from "../src/office/deck/pptx/xml.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const A = "http://schemas.openxmlformats.org/drawingml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
/** ppt-basic's Shape_0 on its shapes slide (slide 3), its spPr's fill or line replaced. */
function shapeWith(fill: string | null, line: string | null, rels: (p: Pkg, part: string) => Pkg = (p) => p): SpShape {
  let p = open("ppt-basic.pptx");
  const part = deckInfo(p).slides[2].part;
  p = rels(p, part);
  p = edit(p, part, (x: X) => {
    const sp = deep(x, "p:sp").find((s) => deep(s, "p:cNvPr")[0]?.attrs.name === "Shape_0")!, spPr = first(sp, "p:spPr")!;
    spPr.kids = spPr.kids.filter((k) => typeof k === "string" || !/^a:(solidFill|gradFill|blipFill|pattFill|noFill|ln)$/.test(k.tag));
    const at = spPr.kids.findIndex((k) => typeof k !== "string" && k.tag === "a:prstGeom") + 1;
    spPr.kids.splice(at, 0, ...(fill ? [parse(fill.replace(/^<(a:\w+)/, `<$1 xmlns:a="${A}" xmlns:r="${R}"`))] : []), ...(line ? [parse(line.replace(/^<a:ln/, `<a:ln xmlns:a="${A}"`))] : []));
  });
  return slideModel(p, 2).shapes.find((s) => s.name === "Shape_0") as SpShape;
}

test("every preset pattern of ST_PresetPatternVal is drawn from what its name says: percentages by share, lines by spacing", () => {
  const names = "pct5 pct10 pct20 pct25 pct30 pct40 pct50 pct60 pct70 pct75 pct80 pct90 horz vert ltHorz ltVert dkHorz dkVert narHorz narVert dashHorz dashVert cross dnDiag upDiag ltDnDiag ltUpDiag dkDnDiag dkUpDiag wdDnDiag wdUpDiag dashDnDiag dashUpDiag diagCross smCheck lgCheck smGrid lgGrid dotGrid smConfetti lgConfetti horzBrick diagBrick solidDmnd openDmnd dotDmnd plaid sphere weave divot shingle wave trellis zigZag".split(" ");
  assert.equal(names.length, 54);
  assert.deepEqual(names.filter((n) => !PATTERNS[n]), [], "every one drawn");
  const cells = (n: string) => { let c = 0; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) if (PATTERNS[n](x, y)) c++; return c; };
  // a percentage is its share of the 64 cells, spread evenly (a Bayer matrix: no two neighbours in pct25)
  for (const p of [5, 10, 20, 25, 30, 40, 50, 60, 70, 75, 80, 90]) assert.equal(cells(`pct${p}`), Math.round((p / 100) * 64), `pct${p}`);
  assert.ok(!Array.from({ length: 64 }, (_, i) => [i % 8, i >> 3]).some(([x, y]) => PATTERNS.pct25(x, y) && PATTERNS.pct25((x + 1) % 8, y)), "pct25's cells apart");
  // lines: a plain one every 8, light every 4, narrow every 2, dark two thick every 4
  assert.deepEqual(["horz", "ltHorz", "narHorz", "dkHorz", "vert", "ltVert", "narVert", "dkVert"].map(cells), [8, 16, 32, 32, 8, 16, 32, 32]);
  assert.ok(PATTERNS.dnDiag(0, 0) && PATTERNS.dnDiag(3, 3) && !PATTERNS.dnDiag(3, 4) && PATTERNS.upDiag(7, 0) && PATTERNS.upDiag(0, 7), "the diagonals run their way");
  assert.ok(PATTERNS.smCheck(0, 0) && !PATTERNS.smCheck(2, 0) && PATTERNS.lgCheck(3, 3) && !PATTERNS.lgCheck(4, 0), "checks of 2 and 4");
  // the patterns are each their own (cross and lgGrid name the same grid)
  const shapes = new Map<string, string>();
  for (const n of names) { const k = patternPath(n); if (shapes.has(k)) assert.deepEqual([shapes.get(k), n], ["cross", "lgGrid"], `${n} draws as ${shapes.get(k)}`); shapes.set(k, n); }
  // a cell a screen pixel (¾ point); an unknown name: 50%
  assert.match(patternPath("horz"), new RegExp(`^M0 0h${PATTERN_CELL}v${PATTERN_CELL}`));
  assert.equal(patternPath("noSuchPattern"), patternPath("pct50"));
});

test("a pattern fill reads its preset and both colours (black on white when it names none); a gradient line keeps its gradient", () => {
  const patt = shapeWith(`<a:pattFill prst="dkUpDiag"><a:fgClr><a:schemeClr val="accent2"/></a:fgClr><a:bgClr><a:srgbClr val="FFFFFF"/></a:bgClr></a:pattFill>`, null);
  assert.deepEqual(patt.fill.kind === "patt" && [patt.fill.prst, patt.fill.fg, patt.fill.bg], ["dkUpDiag", "#e97132", "#ffffff"]);
  const bare = shapeWith(`<a:pattFill prst="smGrid"/>`, null);
  assert.deepEqual(bare.fill.kind === "patt" && [bare.fill.fg, bare.fill.bg, bare.fill.color], ["#000000", "#ffffff", "#808080"], "black on white, mixed for what takes one colour");
  const grad = shapeWith(null, `<a:ln w="50800"><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst><a:lin ang="0" scaled="0"/></a:gradFill></a:ln>`);
  assert.deepEqual([grad.line?.color, grad.line?.width, grad.line?.paint], ["#ff0000", 4, { kind: "grad", stops: [{ pos: 0, color: "#ff0000" }, { pos: 1, color: "#0000ff" }], angle: 0, radial: false }], "its first stop for what takes one colour, the gradient along it");
  const plain = shapeWith(null, `<a:ln w="12700"><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></a:ln>`);
  assert.equal(plain.line?.paint, undefined, "a solid line has no gradient");
});

test("a picture laid in tiles: each tile its own size at its own resolution times sx / sy, placed and mirrored as a:tile says", () => {
  // ppt-basic's picture: 160 × 120 pixels, no resolution of its own (96 to the inch): 120 × 90 points
  const png = bytesOf(open("ppt-basic.pptx"), "ppt/media/image1.png")!;
  assert.deepEqual(picSize(png), { w: 120, h: 90 });
  // a PNG that says 192 dpi (pHYs, in dots a metre) is half as big; a JPEG with a JFIF density of 72 dpi, 4/3 as big
  const withPhys = (() => { const ppm = Math.round(192 / 0.0254), chunk = new Uint8Array(21); const dv = new DataView(chunk.buffer); dv.setUint32(0, 9); chunk.set([0x70, 0x48, 0x59, 0x73], 4); dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1; const b = new Uint8Array(png.length + 21); b.set(png.subarray(0, 33)); b.set(chunk, 33); b.set(png.subarray(33), 54); return b; })();
  const half = picSize(withPhys)!;
  assert.ok(Math.abs(half.w - 60) < 0.01 && Math.abs(half.h - 45) < 0.01, `192 dpi: ${JSON.stringify(half)}`);
  const jpg = new Uint8Array(readFileSync(new URL("tiny.jpg", FIX)));
  const j0 = picSize(jpg)!, j72 = jpg.slice(); j72[13] = 1; j72[14] = 0; j72[15] = 72; j72[16] = 0; j72[17] = 72;
  const j1 = picSize(j72)!;
  assert.ok(Math.abs(j1.w / j0.w - 96 / 72) < 1e-9, "a density that's only an aspect is 96 to the inch; 72 dpi is 4/3 as big");
  assert.deepEqual(picSize(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 48, 0, 24, 0, 0])), { w: 36, h: 18 }, "a GIF at 96 to the inch");
  // a shape filled with it in tiles at 50%, from the centre, moved 1 point, mirrored both ways
  const tiled = shapeWith(`<a:blipFill><a:blip r:embed="rIdTile"/><a:tile tx="12700" ty="-12700" sx="50000" sy="50000" flip="xy" algn="ctr"/></a:blipFill>`, null, (p, part) => {
    const [q, id] = addRel(p, part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", "ppt/media/image1.png");
    return edit(q, part.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels"), (x) => { const r = deep(x, "Relationship").find((e) => e.attrs.Id === id)!; r.attrs.Id = "rIdTile"; });
  });
  assert.deepEqual(tiled.fill.kind === "img" && [tiled.fill.tile, tiled.fill.tiling], [true, { w: 60, h: 45, tx: 1, ty: -1, flip: "xy", algn: "ctr" }]);
  // stretched (no a:tile): no tiling
  const stretched = shapeWith(`<a:blipFill><a:blip r:embed="rIdTile"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>`, null, (p, part) => {
    const [q, id] = addRel(p, part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", "ppt/media/image1.png");
    return edit(q, part.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels"), (x) => { const r = deep(x, "Relationship").find((e) => e.attrs.Id === id)!; r.attrs.Id = "rIdTile"; });
  });
  assert.deepEqual(stretched.fill.kind === "img" && [stretched.fill.tile, stretched.fill.tiling], [false, undefined]);
});
