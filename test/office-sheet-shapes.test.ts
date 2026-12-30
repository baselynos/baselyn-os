// Shapes and text boxes: read from what Excel for Mac wrote (excel-shapes.xlsx: fifteen shapes and a text box made
// through its own AppleScript), drawn the way its PDF shows them, and moved, sized and deleted like pictures; a group,
// a connector with an arrowhead and the colour changes DrawingML has, read from their XML.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { readXlsx, writeXlsx } from "../src/office/sheet/io.ts";
import { removeItem, setItem } from "../src/office/sheet/drawing.ts";
import { dmlColor, geomPath, isLine, isShapeXml, shapesIn } from "../src/office/sheet/shape.ts";
import { OFFICE_THEME } from "../src/office/sheet/styles.ts";
import { parse } from "../src/office/sheet/xml.ts";

const read = async () => readXlsx(new Uint8Array(readFileSync(new URL("./fixtures/office/sheet/excel-shapes.xlsx", import.meta.url))));
const raws = (b: Awaited<ReturnType<typeof read>>["book"]) => b.sheets[0].drawing!.items.map((it) => (it.k === "other" ? it.raw : ""));

test("Excel's shapes are read with their outline, fill, line and words", async () => {
  const { book, warnings } = await read(), theme = book.pkg!.theme;
  assert.ok(warnings.some((w) => /moved, sized and deleted here, but their words and look can't be changed yet/.test(w)));
  const shapes = raws(book).map((x) => shapesIn(x, theme)![0]);
  assert.deepEqual(shapes.map((s) => s.geom), ["rect", "roundRect", "ellipse", "rightArrow", "triangle", "diamond", "chevron", "homePlate", "hexagon", "pentagon", "downArrow", "parallelogram", "plus", "can", "octagon", "rect"]);
  // Excel's default shape: accent 1 filled, a line 15% of it, white words
  assert.deepEqual([shapes[0].fill, shapes[0].line?.color, shapes[0].text[0].runs[0]], [{ color: "#156082" }, "#030E13", { t: "Plain box", size: 11, color: "#FFFFFF" }]);
  // the text box: white with a grey line, black words
  assert.deepEqual([shapes[15].fill, shapes[15].line?.color, shapes[15].text[0].runs[0].color], [{ color: "#FFFFFF" }, "#808080", "#000000"]);
  assert.ok(raws(book).every((x) => isShapeXml(x)));
  // each outline is a closed path in its box (the pentagon a regular one, homePlate the arrow-ended box)
  for (const s of shapes) assert.match(geomPath(s, 100, 60), /^M[\d. ]+[LAHVCZ]/);
  assert.equal(geomPath(shapes[9], 100, 60), "M50.0 0.0L100.0 22.9L80.9 60.0L19.1 60.0L0.0 22.9Z");
});

test("moved, sized and deleted like a picture, and Excel's XML kept around the new corners", async () => {
  const { book } = await read(), it = book.sheets[0].drawing!.items[15];
  const moved = setItem(book, 0, it.id, (x) => ({ ...x, anchor: { ...x.anchor, from: { c: 4, dx: 0, r: 18, dy: 0 }, to: { c: 8, dx: 0, r: 21, dy: 0 } } }));
  const xml = strFromU8(unzipSync(await writeXlsx(moved))["xl/drawings/drawing1.xml"]);
  assert.match(xml, /<xdr:from><xdr:col>4<\/xdr:col><xdr:colOff>0<\/xdr:colOff><xdr:row>18<\/xdr:row><xdr:rowOff>0<\/xdr:rowOff><\/xdr:from><xdr:to><xdr:col>8<\/xdr:col>/);
  assert.match(xml, /<xdr:cNvSpPr txBox="1"\/>[\s\S]*A text box with two lines of words in it/);
  const gone = removeItem(book, 0, it.id);
  assert.equal((strFromU8(unzipSync(await writeXlsx(gone))["xl/drawings/drawing1.xml"]).match(/<xdr:twoCellAnchor>/g) ?? []).length, 15);
});

test("a group, a connector with an arrowhead, and DrawingML's colour changes", () => {
  const group = `<xdr:twoCellAnchor xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:from/><xdr:to/><xdr:grpSp><xdr:grpSpPr><a:xfrm><a:off x="1000" y="1000"/><a:ext cx="2000" cy="1000"/><a:chOff x="0" y="0"/><a:chExt cx="4000" cy="2000"/></a:xfrm></xdr:grpSpPr>
    <xdr:sp><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2000" cy="2000"/></a:xfrm><a:prstGeom prst="ellipse"/><a:solidFill><a:schemeClr val="accent2"><a:lumMod val="60000"/><a:lumOff val="40000"/></a:schemeClr></a:solidFill><a:ln><a:noFill/></a:ln></xdr:spPr>
      <xdr:txBody><a:bodyPr anchor="ctr" wrap="none"/><a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="1800" b="1"><a:solidFill><a:srgbClr val="FF0000"><a:alpha val="50000"/></a:srgbClr></a:solidFill></a:rPr><a:t>Hi</a:t></a:r></a:p></xdr:txBody></xdr:sp>
    <xdr:cxnSp><xdr:spPr><a:xfrm flipV="1"><a:off x="2000" y="0"/><a:ext cx="2000" cy="2000"/></a:xfrm><a:prstGeom prst="straightConnector1"/><a:ln w="19050"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></xdr:spPr></xdr:cxnSp>
  </xdr:grpSp><xdr:clientData/></xdr:twoCellAnchor>`;
  const [ell, line] = shapesIn(group, OFFICE_THEME)!;
  assert.deepEqual([ell.x, ell.y, ell.w, ell.h], [0, 0, 0.5, 1], "the group's own coordinates, scaled into its box");
  assert.deepEqual([line.x, line.w, line.flipV, isLine(line), line.line], [0.5, 0.5, true, true, { color: "#000000", w: 2, tail: "triangle" }]);
  assert.deepEqual([ell.fill, ell.line, ell.anchor, ell.wrap, ell.text[0]], [{ color: "#F2AA84" }, null, "middle", false, { align: "center", runs: [{ t: "Hi", size: 18, b: 1, color: "#FF0000" }], size: 18 }]);
  const c = (x: string) => dmlColor(parse(x), ["FFFFFF", "000000", "E8E8E8", "0E2841", "156082"]);
  assert.deepEqual([c('<a:schemeClr val="accent1"><a:shade val="50000"/></a:schemeClr>'), c('<a:schemeClr val="accent1"><a:tint val="50000"/></a:schemeClr>'), c('<a:srgbClr val="336699"><a:alpha val="25000"/></a:srgbClr>'), c('<a:prstClr val="black"/>'), c('<a:sysClr val="window" lastClr="FFFFFF"/>')],
    [{ color: "#0B3041" }, { color: "#8AB0C1" }, { color: "#336699", alpha: 0.25 }, { color: "#000000" }, { color: "#FFFFFF" }]);
  assert.equal(shapesIn(`<xdr:twoCellAnchor xmlns:xdr="x"><xdr:from/><xdr:to/><mc:AlternateContent><mc:Choice/></mc:AlternateContent></xdr:twoCellAnchor>`, OFFICE_THEME), null, "a form control isn't a shape");
});
