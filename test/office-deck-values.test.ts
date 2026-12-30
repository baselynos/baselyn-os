// Attribute values against their schema types. The random edit sequences' seed 1 (ppt-basic+awkward) gave a deck that
// PowerPoint wouldn't open without repairing it: its fill step had set a shape's fill to "accent2", which colorEl wrote
// as <a:srgbClr val="ACCENT2"/> (ST_HexColorRGB is six hex digits), and the save check, which looked at structure and
// references but not values, let it through. Now a colour that isn't one is refused where it's made, and the save
// check refuses any value an edit writes that its type doesn't allow (check.ts valueProblems).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { edit, openPkg, savePkg, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { checkedSave, saveProblem } from "../src/office/deck/pptx/check.ts";
import { colorEl } from "../src/office/deck/pptx/text.ts";
import { deep, first, parse, put, writeEl } from "../src/office/deck/pptx/xml.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const frag = (xml: string) => { const x = parse(xml); for (const k of Object.keys(x.attrs)) if (k.startsWith("xmlns")) delete x.attrs[k]; return x; };
const firstShape = (p: Pkg) => { const s = slideModel(p, 0, true).shapes.find((x) => x.layer === 2 && x.kind === "sp")!; return { part: deckInfo(p).slides[0].part, key: s.key }; };

test("a colour that isn't one is refused where it's made, never written: \"accent2\" and \"ACCENT1\" throw a sentence, the toolbar's forms write a colour", () => {
  for (const bad of ["accent2", "ACCENT1", "#12345", "#GG0000", "scheme:accent9", "scheme:accent2:lumMod=abc", "scheme:accent2:bogus=1"]) assert.throws(() => colorEl(bad), (e: Error) => e.constructor === Error && /^That isn't a colour this can write \(.*\)\.$/.test(e.message), bad);
  assert.equal(writeEl(colorEl("#ff0000")), `<a:srgbClr val="FF0000"/>`);
  assert.equal(writeEl(colorEl("00B050")), `<a:srgbClr val="00B050"/>`);
  assert.equal(writeEl(colorEl("scheme:accent2:lumMod=75000,lumOff=25000")), `<a:schemeClr val="accent2"><a:lumMod val="75000"/><a:lumOff val="25000"/></a:schemeClr>`);
  // the step the fuzz took: nothing changes, the deck is as it was
  const p = basic(), { part, key } = firstShape(p);
  assert.throws(() => E.setShapeFill(p, part, key, "accent2"), /isn't a colour/);
  assert.throws(() => E.setShapeLine(p, part, key, { color: "ACCENT1" }), /isn't a colour/);
  assert.deepEqual(Object.keys(p.over), []);
  const q = E.setShapeFill(p, part, key, "scheme:accent2");
  assert.equal(saveProblem(q), null);
  assert.match(writeEl(xmlOf(q, part)!), /<a:solidFill><a:schemeClr val="accent2"\/><\/a:solidFill>/);
});

test("the save check refuses a value its schema type doesn't allow, naming it, the a:srgbClr val=\"ACCENT2\" PowerPoint repaired among them", () => {
  const p0 = basic(), { part, key } = firstShape(p0);
  const cases: [string, (x: ReturnType<typeof parse>) => void, RegExp][] = [
    ["a colour", (x) => put(first(E.find(x, key)!.el, "p:spPr")!, frag(`<a:solidFill xmlns:a="${A}"><a:srgbClr val="ACCENT2"/></a:solidFill>`), E.SPPR_ORDER), /a:srgbClr val="ACCENT2", which isn't a colour of six hex digits/],
    ["a theme colour", (x) => put(first(E.find(x, key)!.el, "p:spPr")!, frag(`<a:solidFill xmlns:a="${A}"><a:schemeClr val="accent9"/></a:solidFill>`), E.SPPR_ORDER), /a:schemeClr val="accent9", which isn't one of the theme's colour names/],
    ["a place", (x) => put(first(E.find(x, key)!.el, "p:spPr")!, frag(`<a:xfrm xmlns:a="${A}"><a:off x="12.5" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>`), E.SPPR_ORDER), /a:off x="12.5", which isn't a coordinate/],
    ["a size", (x) => put(first(E.find(x, key)!.el, "p:spPr")!, frag(`<a:xfrm xmlns:a="${A}"><a:off x="0" y="0"/><a:ext cx="-100" cy="100"/></a:xfrm>`), E.SPPR_ORDER), /a:ext cx="-100", which isn't a size/],
    ["a turn", (x) => put(first(E.find(x, key)!.el, "p:spPr")!, frag(`<a:xfrm xmlns:a="${A}" rot="90.5"><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>`), E.SPPR_ORDER), /a:xfrm rot="90.5", which isn't an angle/],
    ["a font size", (x) => { for (const r of deep(E.find(x, key)!.el, "a:rPr")) r.attrs.sz = "50"; }, /a:rPr sz="50", which isn't a font size/],
    ["a dash", (x) => put(first(E.find(x, key)!.el, "p:spPr")!, frag(`<a:ln xmlns:a="${A}" w="12700"><a:prstDash val="dashed"/></a:ln>`), E.SPPR_ORDER), /a:prstDash val="dashed", which isn't a dash style/],
    ["a line width", (x) => put(first(E.find(x, key)!.el, "p:spPr")!, frag(`<a:ln xmlns:a="${A}" w="3pt"/>`), E.SPPR_ORDER), /a:ln w="3pt", which isn't a line width/],
    ["a shape id", (x) => { first(E.find(x, key)!.el.kids.find((k) => typeof k !== "string" && k.tag === "p:nvSpPr") as never, "p:cNvPr")!.attrs.id = "x7"; }, /p:cNvPr id="x7", which isn't a whole number/],
  ];
  for (const [what, change, says] of cases) {
    const p = edit(p0, part, change);
    const why = saveProblem(p);
    assert.match(why ?? "", says, what);
    assert.match(why ?? "", /^This presentation wasn't saved: /, what);
    assert.throws(() => checkedSave(p), /wasn't saved/, what);
  }
});

test("a value the opened file already had isn't held against an edit (PowerPoint and other programs save odd things); one more is", () => {
  const p0 = basic(), { part, key } = firstShape(p0);
  // a file another program wrote with an odd colour in it, opened
  const odd = edit(p0, part, (x) => put(first(E.find(x, key)!.el, "p:spPr")!, frag(`<a:solidFill xmlns:a="${A}"><a:srgbClr val="ACCENT2"/></a:solidFill>`), E.SPPR_ORDER));
  const opened = openPkg(savePkg(withParts(odd, { [part]: strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${writeEl(xmlOf(odd, part)!)}`) })));
  // an edit elsewhere on that slide saves
  const other = slideModel(opened, 0, true).shapes.find((x) => x.layer === 2 && x.kind === "sp" && x.key !== key)!;
  assert.equal(saveProblem(E.setShapeFill(opened, part, other.key, "#00B050")), null);
  // a second one of the same kind doesn't
  const worse = edit(opened, part, (x) => put(first(E.find(x, other.key)!.el, "p:spPr")!, frag(`<a:solidFill xmlns:a="${A}"><a:srgbClr val="ACCENT2"/></a:solidFill>`), E.SPPR_ORDER));
  assert.match(saveProblem(worse) ?? "", /a:srgbClr val="ACCENT2"/);
});
