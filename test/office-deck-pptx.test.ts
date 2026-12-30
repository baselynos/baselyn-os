// Presentations: a .pptx opened and edited as itself. The package is patched, never rebuilt (untouched parts come back
// byte for byte); the slide model resolves masters, layouts, placeholders, themes and text styles the way PowerPoint
// does; the edits (shapes, text, slides, notes) write the XML PowerPoint itself writes. Fixtures: a deck PowerPoint
// saved (test/fixtures/office/deck/ppt-basic.pptx: title, bullets with a sub-level, preset shapes, a line, a text box,
// a picture, a table, notes) and the OS's own PowerPoint export.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { bytesOf, names, openPkg, relsOf, savePkg, slideRefs, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, notesText, slideModel, type SpShape, type TableShape } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { clearFormatting, formatParas, formatRuns, parasText, readParas, setAttr, setBullet, setFill, wordAt, writeParas } from "../src/office/deck/pptx/text.ts";
import { parse, write, writeEl, el } from "../src/office/deck/pptx/xml.ts";
import { geometry } from "../src/office/deck/pptx/geom.ts";
import { colorOf } from "../src/office/deck/pptx/color.ts";
import { exportPptx } from "../src/office/deck/pptx-export.ts";
import { cleanDeck } from "../src/lib/slides.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const sp = (pkg: Pkg, slide: number, name: string) => slideModel(pkg, slide).shapes.find((s) => s.name === name) as SpShape;
const reopen = (pkg: Pkg) => openPkg(savePkg(pkg));

test("XML: read and written back without loss (attributes with > and line breaks, text, namespaces)", () => {
  const src = '<a:p xmlns:a="urn:a"><a:r><a:rPr lang="en-US" altLang="a &gt; b"/><a:t xml:space="preserve">  two  spaces &amp; &lt;tags&gt;</a:t></a:r><x:e descr="line one&#10;line two" note="5 > 4"/></a:p>';
  const x = parse(src);
  assert.equal(x.kids.length, 2);
  assert.equal((x.kids[1] as any).attrs.descr, "line one\nline two");
  assert.equal((x.kids[1] as any).attrs.note, "5 > 4", "a > inside an attribute doesn't end the tag");
  const back = parse(writeEl(x));
  assert.deepEqual(back, x, "write → read gives the same tree");
  assert.match(writeEl(x), /descr="line one&#10;line two"/, "a line break in an attribute survives a second reading");
  assert.match(write(x), /^<\?xml version="1.0" encoding="UTF-8" standalone="yes"\?>/);
});

test("the package: opened and saved untouched gives back every part byte for byte", () => {
  const raw = readFileSync(new URL("ppt-basic.pptx", FIX));
  const pkg = openPkg(raw), before = unzipSync(raw), after = unzipSync(savePkg(pkg));
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
  for (const n of Object.keys(before)) assert.deepEqual(after[n], before[n], n);
  // an edit rewrites only the slide it touched (and the core properties when stamped)
  const edited = unzipSync(savePkg(E.stamp(E.setBox(pkg, slideRefs(pkg)[2].part, "3", { x: 10, y: 10, w: 100, h: 50 }), "Some OS")));
  const changed = Object.keys(before).filter((n) => strFromU8(before[n]) !== strFromU8(edited[n]));
  assert.deepEqual(changed.sort(), ["docProps/core.xml", "ppt/slides/slide3.xml"]);
  assert.match(strFromU8(edited["docProps/core.xml"]), /<cp:lastModifiedBy>Some OS<\/cp:lastModifiedBy>/);
  assert.throws(() => openPkg(new TextEncoder().encode("nope")), /doesn't look like a PowerPoint file/);
});

test("the slide model: placeholders inherit place and text styles from layout and master; shapes take the theme", async () => {
  const pkg = basic(), info = deckInfo(pkg);
  assert.deepEqual([info.w, info.h, info.slides.length], [960, 540, 5]);
  assert.equal(info.layouts.length, 12);
  assert.ok(info.layouts.some((l) => l.name === "Title and Content"));
  // slide 1: the title slide's placeholders have no position of their own; they get the layout's, and its centring
  const title = sp(pkg, 0, "Title 3");
  assert.deepEqual([title.xfrm.x, title.xfrm.w], [120, 720]);
  assert.equal(title.body!.paras[0].align, "ctr");
  assert.equal(title.body!.paras[0].runs[0].size, 60);
  assert.equal(title.body!.paras[0].runs[0].font, "Aptos Display", "+mj-lt is the theme's heading font");
  // slide 2: master bullets, the sub-level smaller and further in
  const body = sp(pkg, 1, "Text Placeholder 4").body!;
  assert.deepEqual(body.paras.map((p) => [p.bullet?.text, p.lvl, p.runs[0].size]), [["•", 0, 28], ["•", 0, 28], ["•", 1, 24], ["•", 0, 28]]);
  assert.ok(body.paras[2].marL > body.paras[0].marL);
  assert.equal(notesText(pkg, info.slides[1].part), "Say this out loud.");
  // slide 3: a default shape is accent 1 with a darker outline and white text (p:style + the theme's format scheme)
  const box = sp(pkg, 2, "Shape_0");
  assert.deepEqual(box.fill, { kind: "solid", color: "#156082" });
  assert.equal(box.line?.width, 1.5);
  assert.equal(box.body!.paras[0].runs[0].color, "#ffffff", "the shape style's font colour beats the presentation's default text colour");
  assert.equal(sp(pkg, 2, "Shape_4").xfrm.rot, 30);
  const tb = sp(pkg, 2, "TextBox 12");
  assert.equal(tb.textBox, true);
  assert.equal(tb.body!.autofit, "shape");
  assert.equal(sp(pkg, 2, "Straight Connector 11").connector, true);
  // a text box on a slide takes the presentation's default text style, not the master's "other" style (PowerPoint's
  // object model reports 10 pt for it when the default says 10 and the master's other style says 40)
  let styled = E.setNotes(pkg, info.slides[0].part, "x");
  styled = Object.assign(styled, {});
  const master = deckInfo(pkg).layouts[0].master;
  const { edit } = await import("../src/office/deck/pptx/pkg.ts");
  const { deep } = await import("../src/office/deck/pptx/xml.ts");
  styled = edit(styled, master, (x) => { for (const st of deep(x, "p:otherStyle")) for (const d of deep(st, "a:defRPr")) d.attrs.sz = "4000"; });
  styled = edit(styled, "ppt/presentation.xml", (x) => { for (const d of deep(deep(x, "p:defaultTextStyle")[0], "a:defRPr")) d.attrs.sz = "1000"; });
  const [withBox, bk] = E.addShape(styled, info.slides[2].part, { kind: "text", box: { x: 0, y: 0, w: 100, h: 20 }, text: "Box" });
  assert.equal((slideModel(withBox, 2).shapes.find((s) => s.key === bk && s.layer === 2) as SpShape).body!.paras[0].runs[0].size, 10);
  // slide 4: a picture; slide 5: a table in the default table style
  const pic = slideModel(pkg, 3).shapes[0];
  assert.equal(pic.kind, "pic");
  assert.equal((pic as any).part, "ppt/media/image1.png");
  const t = slideModel(pkg, 4).shapes.find((s) => s.kind === "table") as TableShape;
  assert.deepEqual([t.cols.length, t.rows.length, t.cells.length], [3, 3, 9]);
  assert.deepEqual(t.cells[0].fill, { kind: "solid", color: "#156082" }, "header row: accent 1");
  assert.equal(t.cells[3].fill.kind, "solid", "banded rows are tinted");
  assert.notEqual((t.cells[3].fill as any).color, (t.cells[6].fill as any).color);
});

test("geometry: presets from the standard's formulas, custom paths, text rectangles", () => {
  const rr = geometry(el("a:prstGeom", { prst: "roundRect" }), 2032000, 1143000);
  assert.match(rr.paths[0].d, /^M0 15C/, "the rounded rectangle starts below its corner radius (16.667% of the short side)");
  const ell = geometry(el("a:prstGeom", { prst: "ellipse" }), 1270000, 1270000);
  assert.ok(Math.abs(ell.text.l - 14.64) < 0.1, "an ellipse's text sits in the square inside it");
  const arrow = geometry(el("a:prstGeom", { prst: "rightArrow" }), 2032000, 1143000);
  assert.equal(arrow.paths[0].d.split(/[ML]/).filter(Boolean).length, 7);
  const cust = parse('<a:custGeom><a:avLst/><a:gdLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="50"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>');
  assert.equal(geometry(cust, 1270000, 1270000).paths[0].d, "M0 0L100 50Z", "custom path coordinates scale from its own w × h");
  assert.equal(geometry(el("a:prstGeom", { prst: "noSuchShape" }), 12700, 12700).known, false);
  assert.equal(geometry(el("a:prstGeom", { prst: "star8" }), 127000, 127000).paths[0].d.split("L").length, 16);
});

test("colours: scheme colours through the colour map, and PowerPoint's transforms", () => {
  const ctx = { scheme: { accent1: "156082", lt1: "FFFFFF", dk1: "000000" }, map: { bg1: "lt1", tx1: "dk1", accent1: "accent1" } };
  const c = (xml: string) => colorOf(parse(xml), ctx);
  assert.deepEqual(c('<a:schemeClr val="tx1"/>'), { r: 0, g: 0, b: 0, a: 1 });
  assert.deepEqual(c('<a:schemeClr val="accent1"><a:alpha val="50000"/></a:schemeClr>'), { r: 0x15, g: 0x60, b: 0x82, a: 0.5 });
  assert.deepEqual(c('<a:srgbClr val="FF0000"><a:lumMod val="50000"/></a:srgbClr>')?.r, 128);
  assert.deepEqual(c('<a:sysClr val="window" lastClr="FFFFFF"/>'), { r: 255, g: 255, b: 255, a: 1 });
  const shade = c('<a:schemeClr val="accent1"><a:shade val="15000"/></a:schemeClr>')!;
  assert.deepEqual([shade.r, shade.g, shade.b], [4, 36, 51], "the default shape outline: what PowerPoint reports for it");
  // what PowerPoint's own object model reports for accent 2 (E97132) with each transform
  const a2 = { scheme: { accent2: "E97132" }, map: {} };
  const seen: [string, number[]][] = [['<a:tint val="40000"/>', [247, 213, 205]], ['<a:tint val="20000"/>', [251, 235, 232]], ['<a:lumMod val="75000"/>', [192, 79, 21]],
    ['<a:lumMod val="60000"/><a:lumOff val="40000"/>', [242, 170, 132]], ['<a:satMod val="150000"/>', [255, 99, 4]], ['<a:shade val="50000"/><a:satMod val="120000"/>', [185, 77, 20]], ['<a:hueOff val="3600000"/>', [170, 233, 50]]];
  for (const [mods, rgb] of seen) { const v = colorOf(parse(`<a:schemeClr val="accent2">${mods}</a:schemeClr>`), a2)!; assert.deepEqual([v.r, v.g, v.b], rgb, mods); }
});

test("text: paragraphs and runs keep their own properties through an edit; formatting splits runs where it must", () => {
  const tb = parse('<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" kern="1200"><a:latin typeface="Georgia"/></a:rPr><a:t>Hello world</a:t></a:r><a:br><a:rPr lang="en-US"/></a:br><a:fld id="{X}" type="slidenum"><a:rPr lang="en-US"/><a:t>3</a:t></a:fld><a:endParaRPr lang="en-US" sz="1400"/></a:p></p:txBody>');
  const ps = readParas(tb);
  assert.equal(parasText(ps), "Hello world\u000b3");
  const bold = formatRuns(ps, { from: { p: 0, o: 6 }, to: { p: 0, o: 11 } }, (r) => setAttr(r, "b", 1));
  assert.deepEqual(bold[0].runs.map((r) => [r.text, r.rPr?.attrs.b]), [["Hello ", undefined], ["world", "1"], ["", undefined], ["3", undefined]]);
  const out = parse(writeEl(tb));
  writeParas(out, bold);
  const xml = writeEl(out);
  assert.match(xml, /<a:pPr algn="ctr"\/>/, "the paragraph's own properties stay");
  assert.match(xml, /<a:rPr lang="en-US" kern="1200" b="1"><a:latin typeface="Georgia"\/><\/a:rPr><a:t>world<\/a:t>/, "everything else in the run's properties stays");
  assert.match(xml, /<a:fld id="\{X\}" type="slidenum">/, "a field stays a field");
  assert.match(xml, /<a:endParaRPr lang="en-US" sz="1400"\/>/);
  const coloured = formatRuns(ps, null, (r) => setFill(r, "#c00000"));
  assert.match(writeEl(coloured[0].runs[0].rPr!), /<a:solidFill><a:srgbClr val="C00000"\/><\/a:solidFill><a:latin/, "the fill goes before the font, in schema order");
  const bulleted = formatParas(ps, null, (p) => setBullet(p, "number"));
  assert.match(writeEl(bulleted[0].pPr!), /<a:buFont typeface="\+mj-lt"\/><a:buAutoNum type="arabicPeriod"\/>/);
  assert.deepEqual(wordAt(ps, { p: 0, o: 8 }), { from: { p: 0, o: 6 }, to: { p: 0, o: 11 } });
});

test("editing shapes: move, resize, rotate; add a text box, shape, line, picture and table; copy, order, remove", () => {
  let pkg = basic();
  const part = slideRefs(pkg)[2].part;
  pkg = E.setBox(pkg, part, "3", { x: 100, y: 120, w: 200, h: 100, rot: 45, flipH: true });
  const box = sp(pkg, 2, "Shape_0");
  assert.deepEqual([box.xfrm.x, box.xfrm.y, box.xfrm.w, box.xfrm.h, box.xfrm.rot, box.xfrm.flipH], [100, 120, 200, 100, 45, true]);
  assert.match(strFromU8(bytesOf(pkg, part)!), /<a:xfrm rot="2700000" flipH="1"><a:off x="1270000" y="1524000"\/><a:ext cx="2540000" cy="1270000"\/><\/a:xfrm>/);
  // a placeholder that inherited its place gets its own a:xfrm
  pkg = E.setBox(pkg, part, "2", { x: 50, y: 20, w: 500, h: 60 });
  assert.deepEqual(sp(pkg, 2, "Title 2").xfrm.x, 50);
  let k: string;
  [pkg, k] = E.addShape(pkg, part, { kind: "text", box: { x: 10, y: 10, w: 200, h: 30 }, text: "New words" });
  const added = slideModel(pkg, 2).shapes.find((s) => s.layer === 2 && s.key === k) as SpShape;
  assert.equal(added.body!.paras[0].runs[0].text, "New words");
  assert.equal(added.textBox, true);
  [pkg, k] = E.addShape(pkg, part, { kind: "shape", prst: "hexagon", box: { x: 10, y: 10, w: 100, h: 80 } });
  assert.equal((slideModel(pkg, 2).shapes.find((s) => s.key === k && s.layer === 2) as SpShape).fill.kind, "solid", "a new shape takes the theme's look");
  const png = new Uint8Array(readFileSync(new URL("ppt-basic.pptx", FIX)).length ? unzipSync(readFileSync(new URL("ppt-basic.pptx", FIX)))["ppt/media/image1.png"] : []);
  [pkg, k] = E.addShape(pkg, part, { kind: "picture", box: { x: 0, y: 0, w: 64, h: 48 }, bytes: png, ext: "png" });
  const pic = slideModel(pkg, 2).shapes.find((s) => s.key === k && s.layer === 2)!;
  assert.equal(pic.kind, "pic");
  assert.ok(names(pkg).includes((pic as any).part));
  [pkg, k] = E.addShape(pkg, part, { kind: "table", box: { x: 0, y: 300, w: 400, h: 60 }, rows: 2, cols: 3 });
  pkg = E.tableEdit(pkg, part, k, "colRight", 0, 2);
  pkg = E.setParas(pkg, part, k, [{ pPr: null, end: null, runs: [{ text: "Item", rPr: null }] }], "0:0");
  const t = slideModel(pkg, 2).shapes.find((s) => s.key === k && s.layer === 2) as TableShape;
  assert.deepEqual([t.cols.length, t.rows.length], [4, 2]);
  assert.equal(t.cells[0].body.paras[0].runs[0].text, "Item");
  const before = slideModel(pkg, 2).shapes.filter((s) => s.layer === 2).length;
  let keys: string[];
  [pkg, keys] = E.duplicateShapes(pkg, part, ["3"]);
  assert.equal(slideModel(pkg, 2).shapes.filter((s) => s.layer === 2).length, before + 1);
  [pkg, keys] = E.reorder(pkg, part, keys, "back");
  assert.equal(keys[0], "2", "sent to the back: the first shape after the tree's own properties");
  const tk = slideModel(pkg, 2).shapes.find((s) => s.kind === "table" && s.layer === 2)!.key; // keys moved with the reorder
  const clip = E.copyShapes(pkg, part, [tk])!;
  [pkg, keys] = E.pasteShapes(pkg, slideRefs(pkg)[0].part, clip);
  assert.equal(slideModel(pkg, 0).shapes.filter((s) => s.kind === "table").length, 1, "pasted onto another slide");
  pkg = E.removeShapes(pkg, part, [keys[0] ?? "2"]);
  // and the result is still a package PowerPoint's own rules accept: every relationship points at a part that's there
  const re = reopen(pkg);
  for (const n of names(re).filter((x) => x.endsWith(".rels"))) for (const r of relsOf(re, n.replace(/_rels\/(.*)\.rels$/, "$1"))) if (!r.external) assert.ok(names(re).includes(r.part), `${n} → ${r.part}`);
});

test("editing slides: new from a layout, duplicate (with notes), hide, move, delete; notes made where there were none", async () => {
  let pkg = basic();
  const info = deckInfo(pkg);
  const tc = info.layouts.find((l) => l.name === "Title and Content")!;
  pkg = E.addSlide(pkg, tc.part, 1);
  let i2 = deckInfo(pkg);
  assert.equal(i2.slides.length, 6);
  assert.equal(i2.slides[1].layout, tc.part);
  const fresh = slideModel(pkg, 1, true).shapes;
  assert.deepEqual(fresh.filter((s) => s.layer === 2).map((s) => (s as SpShape).ph), ["title", "obj"], "the layout's placeholders, empty");
  assert.equal((fresh.find((s) => (s as SpShape).ph === "title") as SpShape).body!.prompt, "Click to add title");
  pkg = E.duplicateSlide(pkg, 2); // "Findings", which has notes
  i2 = deckInfo(pkg);
  assert.equal(i2.slides.length, 7);
  assert.equal(notesText(pkg, i2.slides[3].part), "Say this out loud.");
  assert.notEqual(i2.slides[3].notes, i2.slides[2].notes, "the copy has its own notes page");
  pkg = E.setHidden(pkg, 0, true);
  assert.equal(deckInfo(pkg).slides[0].hidden, true);
  pkg = E.moveSlide(pkg, 0, 6);
  assert.equal(deckInfo(pkg).slides[6].hidden, true);
  pkg = E.deleteSlide(pkg, 6);
  assert.equal(deckInfo(pkg).slides.length, 6);
  pkg = E.setNotes(pkg, deckInfo(pkg).slides[0].part, "First line\nSecond line");
  assert.equal(notesText(pkg, deckInfo(pkg).slides[0].part), "First line\nSecond line");
  const app = strFromU8(bytesOf(pkg, "docProps/app.xml")!);
  assert.match(app, /<Slides>6<\/Slides>/, "docProps/app.xml counts follow");
  // the OS's own export has no notes master until a slide has notes; one is made the way PowerPoint expects
  let ours = openPkg(await exportPptx(cleanDeck({ title: "T", theme: "plain", slides: [{ layout: "title", title: "Hello" }, { layout: "section", title: "Two" }] })));
  const part = slideRefs(ours)[1].part;
  ours = E.setNotes(ours, part, "Said aloud");
  ours = reopen(ours);
  assert.equal(notesText(ours, part), "Said aloud");
  assert.ok(xmlOf(ours, "ppt/presentation.xml") && strFromU8(bytesOf(ours, "ppt/presentation.xml")!).includes("notesMasterIdLst"));
});

test("the OS's own PowerPoint export opens in the editor as itself", async () => {
  const pkg = openPkg(await exportPptx(cleanDeck({ title: "Checklists", theme: "plain", slides: [
    { layout: "title", ground: "bone", title: "Why ==Checklists== Work", sub: "A five-minute talk", notes: "Open." },
    { layout: "bullets", ground: "bone", title: "What the studies found", items: [{ head: "", text: "Fewer infections" }, { head: "", text: "Teams speak up" }] },
  ] })));
  const info = deckInfo(pkg);
  assert.equal(info.slides.length, 2);
  const words = slideModel(pkg, 0).shapes.flatMap((s) => (s.kind === "sp" && s.body ? s.body.paras.flatMap((p) => p.runs.map((r) => r.text)) : [])).join("");
  assert.match(words, /Why Checklists Work/);
  assert.equal(notesText(pkg, info.slides[0].part), "Open.");
  const bullets = slideModel(pkg, 1).shapes.flatMap((s) => (s.kind === "sp" && s.body ? s.body.paras.filter((p) => p.bullet) : []));
  assert.equal(bullets.length, 2, "its bullets are real bullets");
  assert.deepEqual(slideModel(pkg, 0).bg, { kind: "solid", color: "#ffffff" });
});

test("a richer deck (test/fixtures/office/deck/make-rich.ts): fills, lines, groups, pictures, text, a chart, animations, a comment", async () => {
  const { slideAnim, hiddenAfter } = await import("../src/office/deck/pptx/anim.ts");
  const { slideComments } = await import("../src/office/deck/pptx/comments.ts");
  const pkg = openPkg(readFileSync(new URL("rich.pptx", FIX)));
  const info = deckInfo(pkg);
  assert.deepEqual(info.slides.map((s) => s.hidden), [false, false, false, false, false, true]);
  const s1 = slideModel(pkg, 0);
  const by = (m: typeof s1, name: string) => m.shapes.find((s) => s.name === name)!;
  assert.deepEqual((by(s1, "Gradient") as SpShape).fill, { kind: "grad", stops: [{ pos: 0, color: "#ffc000" }, { pos: 1, color: "#c00000" }], angle: 0, radial: false });
  assert.equal((by(s1, "Half see-through") as SpShape).fill.kind === "solid" && (by(s1, "Half see-through") as any).fill.color, "rgba(0,112,192,0.5)");
  assert.deepEqual((by(s1, "Half see-through") as SpShape).line?.dash, [4, 3]);
  const arrow = by(s1, "Arrow") as SpShape;
  assert.deepEqual([arrow.line?.head?.type, arrow.line?.tail?.type, arrow.line?.tail?.w], ["oval", "triangle", "lg"]);
  assert.equal((by(s1, "Upward text") as SpShape).body!.vert, "vert270");
  const flipped = by(s1, "Rotated, flipped");
  assert.deepEqual([flipped.xfrm.flipH, Math.round(flipped.xfrm.rot)], [true, 350]);
  assert.equal((by(s1, "Custom") as SpShape).prst, "custom");
  assert.equal(slideComments(pkg, info.slides[0].part)[0].text, "Is the gradient too loud?");
  assert.equal(slideComments(pkg, info.slides[0].part)[0].author, "Sam Rivera");
  // the group: children placed from child coordinates (scaled 2×) into the group's frame, which turns 10°
  const g = slideModel(pkg, 1).shapes.find((s) => s.kind === "grp") as any;
  assert.equal(Math.round(g.xfrm.rot), 10);
  assert.deepEqual(g.kids.map((k: any) => [k.xfrm.x, k.xfrm.y, k.xfrm.w, k.xfrm.h]), [[0, 0, 200, 100], [200, 100, 200, 200]]);
  assert.ok(Math.abs(g.kids[1].geom.text.l - 29.29) < 0.1, "a scaled child's outline is worked out for its new size");
  // pictures: crop, rotation, a picture in an ellipse
  const pics = slideModel(pkg, 2).shapes.filter((s) => s.kind === "pic") as any[];
  assert.deepEqual(pics[0].crop, { l: 0.25, t: 0.2, r: 0, b: 0 });
  assert.equal(Math.round(pics[1].xfrm.rot), 15);
  assert.match(pics[2].geom.paths[0].d, /C/, "the oval picture is clipped to a curve");
  // text: the saved autofit shrink, numbering in two columns
  const body = (slideModel(pkg, 3).shapes.find((s) => (s as SpShape).ph === "obj") as SpShape).body!;
  assert.deepEqual([body.fontScale, body.paras[1].runs[0].size], [0.625, 18], "28 pt shrunk to 62.5% is 18 pt, a whole point, as PowerPoint reports it");
  const num = (slideModel(pkg, 3).shapes.find((s) => s.name === "Numbered") as SpShape).body!;
  assert.deepEqual([num.cols, num.paras.map((p) => p.bullet?.text)], [2, ["1.", "2.", "3."]]);
  // the dark slide: its own background, a fade transition, one click-in animation for the subtitle
  assert.deepEqual(slideModel(pkg, 4).bg, { kind: "solid", color: "#141e32" });
  const a = slideAnim(xmlOf(pkg, info.slides[4].part));
  assert.deepEqual([a.steps.length, a.hiddenAtStart, a.auto], [1, ["3"], 0]);
  assert.equal(hiddenAfter(a, 0).has("3"), true);
  assert.equal(hiddenAfter(a, 1).has("3"), false);
  // the hidden slide: merged table cells and a chart from its cached values
  const m6 = slideModel(pkg, 5);
  const t = m6.shapes.find((s) => s.kind === "table") as TableShape;
  assert.deepEqual([t.cells[0].colSpan, t.cells[0].body.paras[0].runs[0].text, t.cells[1].col], [2, "Merged across two", 2]);
  const chart = (m6.shapes.find((s) => s.kind === "frame") as any).chart;
  assert.deepEqual([chart.type, chart.title, chart.cats, chart.series.map((s: any) => s.values)], ["col", "Hours a week", ["Email", "Invoices", "Calls"], [[12, 6, 4], [3, 1, 2]]]);
});

test("numbering skips empty paragraphs (they show no number, the editor still sees the one they'd get); empty lines take their end mark's look", () => {
  let pkg = openPkg(readFileSync(new URL("rich.pptx", FIX)));
  const part = deckInfo(pkg).slides[3].part;
  const key = slideModel(pkg, 3).shapes.find((s) => s.name === "Numbered")!.key;
  const ps = E.shapeParas(pkg, part, key);
  pkg = E.setParas(pkg, part, key, [ps[0], { ...ps[1], runs: [] }, ps[1], ps[2]]);
  const body = (slideModel(pkg, 3).shapes.find((s) => s.name === "Numbered") as SpShape).body!;
  assert.deepEqual(body.paras.map((p) => p.bullet?.text ?? null), ["1.", null, "2.", "3."]);
  assert.equal(body.paras[1].bulletEmpty?.text, "2.");
  assert.equal(body.paras[1].end.size, body.paras[0].runs[0].size);
});

test("a chart belongs to one slide: duplicating or pasting it copies the chart part; a picture pasted from another deck brings its bytes", () => {
  let pkg = openPkg(readFileSync(new URL("rich.pptx", FIX)));
  pkg = E.duplicateSlide(pkg, 5);
  const charts = names(pkg).filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n)).sort();
  assert.deepEqual(charts, ["ppt/charts/chart1.xml", "ppt/charts/chart2.xml"], "PowerPoint can't reach the shapes of a slide that shares its chart");
  const copy = deckInfo(pkg).slides[6].part;
  assert.equal(relsOf(pkg, copy).find((r) => /\/chart$/.test(r.type))?.part, "ppt/charts/chart2.xml");
  assert.match(strFromU8(bytesOf(pkg, "[Content_Types].xml")!), /PartName="\/ppt\/charts\/chart2.xml" ContentType="application\/vnd.openxmlformats-officedocument.drawingml.chart\+xml"/);
  assert.equal((slideModel(pkg, 6).shapes.find((s) => s.kind === "frame") as any).chart.title, "Hours a week");
  // pasting a chart again on the same deck: a chart of its own
  const key = slideModel(pkg, 5).shapes.find((s) => s.kind === "frame" && s.layer === 2)!.key;
  const [pasted] = E.pasteShapes(pkg, deckInfo(pkg).slides[0].part, E.copyShapes(pkg, deckInfo(pkg).slides[5].part, [key])!);
  assert.equal(names(pasted).filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n)).length, 3);
  // a picture into another deck: the bytes come along under a free name
  const rich = openPkg(readFileSync(new URL("rich.pptx", FIX))), other = basic();
  const pk = slideModel(rich, 2).shapes.find((s) => s.kind === "pic" && s.layer === 2)!.key;
  const [into, keys] = E.pasteShapes(other, deckInfo(other).slides[0].part, E.copyShapes(rich, deckInfo(rich).slides[2].part, [pk])!);
  const pic = slideModel(into, 0).shapes.find((s) => s.key === keys[0] && s.layer === 2) as any;
  assert.equal(pic.kind, "pic");
  assert.deepEqual(bytesOf(into, pic.part), bytesOf(rich, "ppt/media/rich1.png"));
  assert.notEqual(pic.part, "ppt/media/image1.png", "the other deck's own picture isn't touched");
});

test("a picture into an empty picture placeholder keeps the placeholder's place, cropped to fill it", () => {
  let pkg = basic();
  const lay = deckInfo(pkg).layouts.find((l) => l.name === "Picture with Caption")!;
  pkg = E.addSlide(pkg, lay.part, 0);
  const ph = slideModel(pkg, 0, true).shapes.find((s) => s.layer === 2 && (s as SpShape).ph === "pic") as SpShape;
  assert.equal(ph.body?.prompt, "Click icon to add picture");
  const png = unzipSync(readFileSync(new URL("ppt-basic.pptx", FIX)))["ppt/media/image1.png"];
  pkg = E.fillPlaceholder(pkg, deckInfo(pkg).slides[0].part, ph.key, png, "png", ph.xfrm, { w: 160, h: 120 });
  const pic = slideModel(pkg, 0).shapes.find((s) => s.kind === "pic") as any;
  assert.deepEqual([pic.xfrm.x, pic.xfrm.y, pic.xfrm.w, pic.xfrm.h], [ph.xfrm.x, ph.xfrm.y, ph.xfrm.w, ph.xfrm.h], "PowerPoint reports the same box (checked)");
  assert.ok(pic.crop.l > 0 && pic.crop.l === pic.crop.r && pic.crop.t === 0, "a 4:3 picture in a frame that is less wide (5:4) is trimmed at the sides");
  assert.equal(pic.name, "Picture 2");
  assert.match(strFromU8(bytesOf(pkg, deckInfo(pkg).slides[0].part)!), /<p:pic><p:nvPicPr><p:cNvPr id="\d+" name="Picture 2"\/><p:cNvPicPr><a:picLocks noGrp="1" noChangeAspect="1"\/><\/p:cNvPicPr><p:nvPr><p:ph type="pic" idx="1"\/><\/p:nvPr>/);
});

test("slide sections (PowerPoint's p14:sectionLst) stay in step: new, duplicated, moved and deleted slides", async () => {
  const { edit } = await import("../src/office/deck/pptx/pkg.ts");
  let pkg = edit(basic(), "ppt/presentation.xml", (x) => {
    x.kids.push(parse('<p:extLst xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p14:section name="Intro" id="{11111111-1111-1111-1111-111111111111}"><p14:sldIdLst><p14:sldId id="256"/><p14:sldId id="257"/></p14:sldIdLst></p14:section><p14:section name="Body" id="{22222222-2222-2222-2222-222222222222}"><p14:sldIdLst><p14:sldId id="258"/><p14:sldId id="259"/><p14:sldId id="260"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst>'));
  });
  const ids = () => { const x = strFromU8(bytesOf(pkg, "ppt/presentation.xml")!); return [...x.matchAll(/<p14:section name="(\w+)"[^>]*><p14:sldIdLst>(.*?)<\/p14:sldIdLst>/g)].map((m) => `${m[1]}:${[...m[2].matchAll(/id="(\d+)"/g)].map((i) => i[1]).join(",")}`); };
  assert.deepEqual([...deckInfo(pkg).sections], [[0, "Intro"], [2, "Body"]]);
  pkg = E.addSlide(pkg, deckInfo(pkg).layouts[1].part, 1);   // after slide 1: joins Intro
  assert.deepEqual(ids(), ["Intro:256,261,257", "Body:258,259,260"]);
  pkg = E.duplicateSlide(pkg, 3);                              // a copy of 258 right after it
  assert.deepEqual(ids(), ["Intro:256,261,257", "Body:258,262,259,260"]);
  pkg = E.moveSlide(pkg, 0, 4);                                // 256 moves into Body
  assert.deepEqual(ids(), ["Intro:261,257", "Body:258,262,256,259,260"]);
  pkg = E.deleteSlide(pkg, 2);                                 // 258 goes
  assert.deepEqual(ids(), ["Intro:261,257", "Body:262,256,259,260"]);
  assert.deepEqual(deckInfo(pkg).slides.map((s) => s.id), ["261", "257", "262", "256", "259", "260"], "the slide order and the sections agree");
});

// What makes a package whole: every relationship points at a part that's there, every part has a content type, every
// slide in the list is a slide, notes pages point back at their slide, ids are unique on each slide.
async function wholePackage(pkg: Pkg) {
  const { contentType, slideRefs: refs } = await import("../src/office/deck/pptx/pkg.ts");
  const problems: string[] = [];
  for (const n of names(pkg)) {
    if (n.endsWith("/")) continue;
    if (!contentType(pkg, n)) problems.push(`no content type: ${n}`);
    if (n.endsWith(".rels")) {
      const owner = n.replace(/_rels\/(.*)\.rels$/, "$1");
      if (owner !== "" && !names(pkg).includes(owner) && n !== "_rels/.rels") problems.push(`relationships for a missing part: ${n}`);
      for (const r of relsOf(pkg, owner)) if (!r.external && !names(pkg).includes(r.part)) problems.push(`${n} → ${r.part} (missing)`);
    }
  }
  for (const s of refs(pkg)) {
    if (contentType(pkg, s.part) !== "application/vnd.openxmlformats-officedocument.presentationml.slide+xml") problems.push(`${s.part} isn't a slide`);
    const notes = relsOf(pkg, s.part).find((r) => /\/notesSlide$/.test(r.type));
    if (notes && !relsOf(pkg, notes.part).some((r) => /\/slide$/.test(r.type) && r.part === s.part)) problems.push(`${notes.part} doesn't point back at ${s.part}`);
    const ids = [...strFromU8(bytesOf(pkg, s.part)!).matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]);
    if (new Set(ids).size !== ids.length) problems.push(`${s.part}: shape ids repeat`);
  }
  return problems;
}

test("every edit leaves a whole package (relationships, content types, notes, ids), checked on all three decks", async () => {
  for (const make of [basic, () => openPkg(readFileSync(new URL("rich.pptx", FIX))), async () => openPkg(await exportPptx(cleanDeck({ title: "T", theme: "plain", slides: [{ layout: "title", title: "A" }, { layout: "bullets", title: "B", items: [{ head: "", text: "x" }], notes: "n" }] })))]) {
    let pkg = await make();
    assert.deepEqual(await wholePackage(pkg), [], "as opened");
    const info = deckInfo(pkg), part = (i: number) => deckInfo(pkg).slides[i].part;
    pkg = E.addSlide(pkg, info.layouts[Math.min(1, info.layouts.length - 1)].part, 1);
    pkg = E.duplicateSlide(pkg, 0);
    pkg = E.duplicateSlide(pkg, deckInfo(pkg).slides.length - 1);
    pkg = E.setNotes(pkg, part(1), "New notes");
    pkg = E.setHidden(pkg, 2, true);
    pkg = E.moveSlide(pkg, 0, deckInfo(pkg).slides.length - 1);
    let k: string, keys: string[];
    [pkg, k] = E.addShape(pkg, part(0), { kind: "text", box: { x: 1, y: 1, w: 50, h: 20 }, text: "t" });
    [pkg, k] = E.addShape(pkg, part(0), { kind: "table", box: { x: 1, y: 30, w: 100, h: 40 }, rows: 2, cols: 2 });
    [pkg, keys] = E.duplicateShapes(pkg, part(0), [k]);
    const clip = E.copyShapes(pkg, part(0), [k, keys[0]])!;
    [pkg] = E.pasteShapes(pkg, part(2), clip);
    pkg = E.deleteSlide(pkg, 1);
    pkg = reopen(E.stamp(pkg, "Some OS"));
    assert.deepEqual(await wholePackage(pkg), []);
  }
});

test("an equation (or any other piece of a paragraph the OS doesn't know) survives editing the words around it", () => {
  const tb = parse('<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Area is </a:t></a:r><mc:AlternateContent><mc:Choice Requires="a14"><a14:m><m:oMath>πr²</m:oMath></a14:m></mc:Choice><mc:Fallback><a:r><a:rPr lang="en-US"/><a:t>πr²</a:t></a:r></mc:Fallback></mc:AlternateContent><a:r><a:rPr lang="en-US"/><a:t> here</a:t></a:r></a:p></p:txBody>');
  const ps = readParas(tb);
  assert.deepEqual(ps[0].runs.map((r) => (r.raw ? "[raw]" : r.text)), ["Area is ", "[raw]", " here"]);
  const edited = formatRuns(ps.map((p) => ({ ...p, runs: p.runs.map((r) => (r.text === " here" ? { ...r, text: " right here" } : r)) })), null, (r) => setAttr(r, "b", 1));
  const out = parse(writeEl(tb));
  writeParas(out, edited);
  assert.match(writeEl(out), /<a:t>Area is <\/a:t><\/a:r><mc:AlternateContent><mc:Choice Requires="a14"><a14:m><m:oMath>πr²<\/m:oMath><\/a14:m><\/mc:Choice>/);
  assert.match(writeEl(out), /<a:t> right here<\/a:t>/);
});

test("a shape written in mc:AlternateContent (a text box with an equation) moves, copies and keeps one id in every form", async () => {
  const { edit } = await import("../src/office/deck/pptx/pkg.ts");
  let pkg = basic();
  const part = deckInfo(pkg).slides[3].part;
  const sp = (id: number, words: string) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="127000" y="127000"/><a:ext cx="1270000" cy="381000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${words}</a:t></a:r></a:p></p:txBody></p:sp>`;
  pkg = edit(pkg, part, (x) => { E.treeOf(x).kids.push(parse(`<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14">${sp(9, "with math")}</mc:Choice><mc:Fallback>${sp(9, "as a picture")}</mc:Fallback></mc:AlternateContent>`)); });
  const s = slideModel(pkg, 3).shapes.find((x) => x.layer === 2 && x.alt)!;
  assert.equal((s as SpShape).body!.paras[0].runs[0].text, "as a picture", "drawn from the fallback");
  pkg = E.setBox(pkg, part, s.key, { x: 50, y: 60, w: 200, h: 40 });
  const xml = strFromU8(bytesOf(pkg, part)!);
  assert.equal((xml.match(/<a:off x="635000" y="762000"\/><a:ext cx="2540000" cy="508000"\/>/g) ?? []).length, 2, "both forms moved");
  const [dup] = E.duplicateShapes(pkg, part, [s.key]);
  const ids = [...strFromU8(bytesOf(dup, part)!).matchAll(/<p:cNvPr id="(\d+)" name="TextBox 9 copy"/g)].map((m) => m[1]);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1], "the copy's two forms share one new id");
});

test("a slide takes another layout: matching placeholders move to the new places, others stay put, new ones arrive empty", () => {
  let pkg = basic();
  const L = (n: string) => deckInfo(pkg).layouts.find((l) => l.name === n)!.part;
  const places = (i: number) => Object.fromEntries(slideModel(pkg, i, true).shapes.filter((s) => s.layer === 2 && (s as SpShape).ph).map((s) => [s.key, s.xfrm]));
  const before = sp(pkg, 1, "Text Placeholder 4").xfrm;
  pkg = E.setLayout(pkg, 1, L("Two Content"), places(1));
  let m = slideModel(pkg, 1, true).shapes.filter((s) => s.layer === 2) as SpShape[];
  assert.equal(deckInfo(pkg).slides[1].layout, L("Two Content"));
  assert.deepEqual(m.map((s) => [s.ph, s.body?.empty]), [["title", false], ["obj", false], ["obj", true]], "title and text keep their words (the text now the layout's first content placeholder); the second column arrives empty");
  assert.ok(m[1].xfrm.w < before.w, "the text took the left column's place");
  pkg = E.setLayout(pkg, 1, L("Title Only"), places(1));
  m = slideModel(pkg, 1, true).shapes.filter((s) => s.layer === 2) as SpShape[];
  const text = m.find((s) => s.body?.paras[0].runs[0]?.text === "First point")!;
  assert.deepEqual([text.xfrm.x, text.xfrm.w], [66, 408], "no place for it on Title Only: it stays where it was (the left column)");
});

test("group and ungroup: shapes come back where they're drawn, a turned and scaled group included", () => {
  let pkg = basic();
  const part = deckInfo(pkg).slides[2].part;
  const before = slideModel(pkg, 2).shapes.filter((s) => s.layer === 2 && ["Shape_0", "Shape_1", "Shape_4"].includes(s.name));
  assert.match(E.cantGroup(pkg, part, ["2", "3"]) ?? "", /Placeholders can't be grouped/);
  let key: string, keys: string[];
  [pkg, key] = E.groupShapes(pkg, part, before.map((s) => s.key));
  const g = slideModel(pkg, 2).shapes.find((s) => s.key === key && s.layer === 2) as any;
  assert.equal(g.kind, "grp");
  assert.deepEqual(g.kids.map((k: any) => k.name), ["Shape_0", "Shape_1", "Shape_4"]);
  [pkg, keys] = E.ungroupShapes(pkg, part, key);
  const after = slideModel(pkg, 2).shapes.filter((s) => keys.includes(s.key) && s.layer === 2);
  for (const b of before) { const a = after.find((x) => x.name === b.name)!; for (const k of ["x", "y", "w", "h", "rot"] as const) assert.ok(Math.abs(a.xfrm[k] - b.xfrm[k]) < 0.01, `${b.name} ${k}`); }
  // the rich deck's group is scaled 2× and turned 10°: its shapes land where they were drawn
  let rich = openPkg(readFileSync(new URL("rich.pptx", FIX)));
  const rg = slideModel(rich, 1).shapes.find((s) => s.kind === "grp") as any;
  const cx = rg.xfrm.x + rg.xfrm.w / 2, cy = rg.xfrm.y + rg.xfrm.h / 2, t = (rg.xfrm.rot * Math.PI) / 180;
  const drawn = rg.kids.map((k: any) => { const dx = k.xfrm.x + k.xfrm.w / 2 + rg.xfrm.x - cx, dy = k.xfrm.y + k.xfrm.h / 2 + rg.xfrm.y - cy; return [cx + dx * Math.cos(t) - dy * Math.sin(t), cy + dx * Math.sin(t) + dy * Math.cos(t), k.xfrm.w, k.xfrm.h]; });
  [rich, keys] = E.ungroupShapes(rich, deckInfo(rich).slides[1].part, rg.key);
  const out = keys.map((k) => slideModel(rich, 1).shapes.find((s) => s.key === k && s.layer === 2)!);
  out.forEach((s, i) => { assert.ok(Math.abs(s.xfrm.x + s.xfrm.w / 2 - drawn[i][0]) < 0.1 && Math.abs(s.xfrm.y + s.xfrm.h / 2 - drawn[i][1]) < 0.1, `centre ${i}`); assert.ok(Math.abs(s.xfrm.w - drawn[i][2]) < 0.1 && Math.abs(s.xfrm.rot - 10) < 0.01, `size and turn ${i}`); });
});

test("colours picked from the theme are written as theme colours (they follow the deck's theme), others as values", () => {
  let pkg = basic();
  const part = deckInfo(pkg).slides[2].part;
  pkg = E.setShapeFill(pkg, part, "3", "scheme:accent2:lumMod=40000,lumOff=60000");
  pkg = E.setShapeLine(pkg, part, "3", { color: "#00B050", width: 3 });
  const x = strFromU8(bytesOf(pkg, part)!);
  assert.match(x, /<a:solidFill><a:schemeClr val="accent2"><a:lumMod val="40000"\/><a:lumOff val="60000"\/><\/a:schemeClr><\/a:solidFill><a:ln w="38100"><a:solidFill><a:srgbClr val="00B050"\/>/);
  assert.deepEqual(sp(pkg, 2, "Shape_0").fill, { kind: "solid", color: "#f6c6ad" }, "accent 2, 60% lighter");
});

test("charts from their cached values, laid out the way PowerPoint lays them out (gen.pptx, made through pptxgenjs)", async () => {
  const { valueAxis } = await import("../src/office/deck/pptx/chart.ts");
  // Excel's steps: at least five intervals of 1, 2 or 5 × 10ⁿ, the top a step past the largest value plus a little room
  assert.deepEqual(valueAxis(0, 27, { min: null, max: null, unit: null }), { min: 0, max: 30, unit: 5 }, "PowerPoint draws 0–30 by 5");
  assert.deepEqual(valueAxis(0, 190, { min: null, max: null, unit: null }), { min: 0, max: 200, unit: 20 }, "and 0–200 by 20");
  assert.deepEqual(valueAxis(0, 12, { min: null, max: 20, unit: 4 }), { min: 0, max: 20, unit: 4 }, "the chart's own bounds win");
  const pkg = openPkg(readFileSync(new URL("gen.pptx", FIX)));
  const charts = (i: number) => slideModel(pkg, i).shapes.filter((s) => s.kind === "frame").map((s: any) => s.chart);
  const [bars, line] = charts(0), [pie, ring] = charts(1);
  assert.deepEqual([bars.type, bars.title, bars.series.map((s: any) => s.color), bars.legend], ["col", "Sales", ["#c0504d", "#4f81bd"], "b"]);
  assert.deepEqual([line.type, line.series[0].marker, line.series[0].values], ["line", true, [120, 150, 135, 190]]);
  assert.equal(pie.type, "pie");
  assert.equal(pie.series[0].points.filter(Boolean).length, 4, "each slice in its own colour (c:dPt)");
  assert.equal(ring.type, "doughnut");
  assert.deepEqual([...deckInfo(pkg).sections.values()], ["Numbers", "Details"]);
  // a table whose rows say 0 tall is as tall as its words
  const t = slideModel(pkg, 3).shapes.find((s) => s.kind === "table") as TableShape;
  assert.ok(t.rows.every((h) => h > 15), "rows grow to fit");
  assert.equal(t.cells.find((c) => c.row === 2)!.colSpan, 2);
});

test("hyperlinks are drawn underlined in the theme's link colour, even over a run's own colour, unless they keep the text's", () => {
  const pkg = openPkg(readFileSync(new URL("gen.pptx", FIX)));
  const body = slideModel(pkg, 2).shapes.flatMap((s) => (s.kind === "sp" && s.body ? s.body.paras : [])).flatMap((p) => p.runs);
  const link = body.find((r) => r.text === "Read more")!;
  assert.deepEqual([link.underline, link.color], [true, "#000000"], "pptxgenjs asks for the text's colour (hlinkClr tx), as PowerPoint draws it");
  let p2 = basic();
  const part = deckInfo(p2).slides[2].part;
  let k: string;
  [p2, k] = E.addShape(p2, part, { kind: "text", box: { x: 10, y: 10, w: 200, h: 30 }, text: "x" });
  p2 = E.setParas(p2, part, k, [{ pPr: null, end: null, runs: [{ text: "Red link", rPr: parse('<a:rPr lang="en-US"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill><a:hlinkClick r:id="rId99"/></a:rPr>') }] }]);
  const r = (slideModel(p2, 2).shapes.find((s) => s.key === k && s.layer === 2) as SpShape).body!.paras[0].runs[0];
  assert.deepEqual([r.underline, r.color], [true, "#467886"], "PowerPoint's PDF draws it in the theme's hlink colour, not red");
});

test("SmartArt is drawn from the drawing PowerPoint saves with it; an embedded object from its picture", async () => {
  const { edit, withParts, addRel, setOverride } = await import("../src/office/deck/pptx/pkg.ts");
  let pkg = basic();
  const part = deckInfo(pkg).slides[3].part;
  const NSD = 'xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
  const box = (id: string, x: number, words: string) => `<dsp:sp modelId="{${id}}"><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr><dsp:spPr><a:xfrm><a:off x="${x}" y="0"/><a:ext cx="1270000" cy="635000"/></a:xfrm><a:prstGeom prst="chevron"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></dsp:spPr><dsp:style><a:lnRef idx="0"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dsp:style><dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/><a:r><a:rPr lang="en-US" sz="1400"/><a:t>${words}</a:t></a:r></a:p></dsp:txBody></dsp:sp>`;
  pkg = withParts(pkg, {
    "ppt/diagrams/data1.xml": parse(`<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><dgm:ptLst/><dgm:extLst><a:ext uri="http://schemas.microsoft.com/office/drawing/2008/diagram"><dsp:dataModelExt xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" relId="rId9" minVer="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:ext></dgm:extLst></dgm:dataModel>`),
    "ppt/diagrams/drawing1.xml": parse(`<dsp:drawing ${NSD}><dsp:spTree><dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr><dsp:grpSpPr/>${box("A", 0, "Plan")}${box("B", 1300000, "Build")}</dsp:spTree></dsp:drawing>`),
  });
  pkg = setOverride(pkg, "ppt/diagrams/data1.xml", "application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml");
  pkg = setOverride(pkg, "ppt/diagrams/drawing1.xml", "application/vnd.ms-office.drawingml.diagramDrawing+xml");
  let dm: string;
  [pkg, dm] = addRel(pkg, part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData", "ppt/diagrams/data1.xml");
  pkg = edit(pkg, (await import("../src/office/deck/pptx/pkg.ts")).relsName(part), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="rId9" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="../diagrams/drawing1.xml"/>`)); });
  pkg = edit(pkg, part, (x) => { E.treeOf(x).kids.push(parse(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="20" name="Diagram 19"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="1270000" y="3810000"/><a:ext cx="2540000" cy="635000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds r:dm="${dm}" r:lo="x" r:qs="x" r:cs="x"/></a:graphicData></a:graphic></p:graphicFrame>`)); });
  const f = slideModel(pkg, 3).shapes.find((s) => s.name === "Diagram 19") as any;
  assert.equal(f.what, "diagram");
  assert.deepEqual(f.kids.map((k: any) => [k.prst, k.body.paras[0].runs[0].text, k.body.paras[0].runs[0].color, k.xfrm.x]), [["chevron", "Plan", "#ffffff", 0], ["chevron", "Build", "#ffffff", 1300000 / 12700]], "its shapes, placed in the frame, in the style's colours");
  assert.ok(f.kids.every((k: any) => k.locked), "drawn, not edited");
});

test("change a picture (same frame, the new one cropped to fill it), alt text, and how a text box fits its words", () => {
  let pkg = basic();
  const part = deckInfo(pkg).slides[3].part, key = slideModel(pkg, 3).shapes[0].key;
  const png = unzipSync(readFileSync(new URL("rich.pptx", FIX)))["ppt/media/rich1.png"];
  pkg = E.replacePicture(pkg, part, key, png, "png", { w: 320, h: 120 }, { w: 160, h: 120 });
  const pic = slideModel(pkg, 3).shapes[0] as any;
  assert.notEqual(pic.part, "ppt/media/image1.png");
  assert.deepEqual([pic.xfrm.w, pic.xfrm.h], [320, 240], "the frame doesn't move");
  assert.ok(pic.crop.t > 0 && pic.crop.t === pic.crop.b, "a 4:3 picture in a 8:3 frame is trimmed top and bottom");
  pkg = E.setAltText(pkg, part, key, "A colour grid");
  assert.match(strFromU8(bytesOf(pkg, part)!), /<p:cNvPr id="3" name="Picture 2" descr="A colour grid">/);
  const tb = deckInfo(pkg).slides[2].part;
  pkg = E.setAutofit(pkg, tb, "12", "shrink");
  assert.equal(sp(pkg, 2, "TextBox 12").body!.autofit, "norm");
  pkg = E.setAutofit(pkg, tb, "12", "none");
  assert.equal(sp(pkg, 2, "TextBox 12").body!.autofit, "none");
  assert.match(strFromU8(bytesOf(pkg, tb)!), /<a:bodyPr vert="horz" rtlCol="0"><a:noAutofit\/><\/a:bodyPr>/);
});

test("find and replace across the deck: shapes, groups, table cells and notes; a replacement takes the look of the run it starts in", async () => {
  const F = await import("../src/office/deck/pptx/find.ts");
  const pkg = basic();
  const pts = F.findAll(pkg, "point");
  assert.deepEqual(pts.map((h) => [h.slide, h.para, h.from, h.to]), [[1, 0, 6, 11], [1, 1, 7, 12], [1, 3, 6, 11]], "three on slide 2, in reading order");
  assert.equal(F.findAll(pkg, "POINT").length, 3, "case doesn't matter unless asked");
  assert.equal(F.findAll(pkg, "POINT", { caseful: true }).length, 0);
  assert.equal(F.findAll(pkg, "poin").length, 3);
  assert.equal(F.findAll(pkg, "poin", { words: true }).length, 0, "whole words only");
  const loud = F.findAll(pkg, "out loud");
  assert.equal(loud.length, 1);
  assert.ok(loud[0].notes && loud[0].slide === 1, "the speaker notes are searched too");
  assert.ok(F.before(pts[0], loud[0]) < 0, "a slide's notes come after its shapes");

  // one at a time: only the match asked for changes
  const one = F.replaceHit(pkg, pts[1], "point", "item");
  assert.deepEqual(F.findAll(one, "point").length, 2);
  assert.equal(F.findAll(one, "Second item").length, 1);
  assert.equal(F.replaceHit(one, pts[1], "point", "item"), one, "a match that isn't there any more changes nothing");
  const n1 = F.replaceHit(pkg, loud[0], "out loud", "clearly");
  assert.equal(notesText(n1, deckInfo(n1).slides[1].part), "Say this clearly.");

  // all at once, in a group and a table cell too
  let rich = openPkg(readFileSync(new URL("rich.pptx", FIX)));
  const groups = F.findAll(rich, "group");
  assert.ok(groups.some((h) => h.key.includes("/")), "a shape inside a group is searched");
  assert.ok(F.findAll(rich, "total").some((h) => h.cell), "a table cell is searched");
  let n: number;
  [rich, n] = F.replaceAll(rich, "group", "set");
  assert.equal(n, groups.length);
  assert.equal(F.findAll(rich, "group").length, 0);
  [rich, n] = F.replaceAll(rich, "Total", "Sum", { caseful: true });
  assert.equal(n, 1);
  const again = openPkg(savePkg(rich));
  assert.equal(F.findAll(again, "In a set").length, 1, "it saves");
  assert.equal(F.findAll(again, "Sum").length, 1);

  // across runs: the replacement goes where the match starts and takes that run's look
  const x = parse(`<p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US" b="1"/><a:t>Hel</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t>lo world, hello</a:t></a:r><a:br><a:rPr lang="en-US"/></a:br><a:r><a:rPr lang="en-US"/><a:t>Hello</a:t></a:r></a:p></p:txBody>`);
  const [paras, k] = F.replaceIn(readParas(x), "hello", "Bye");
  assert.equal(k, 3);
  writeParas(x, paras);
  assert.equal(writeEl(x.kids[1] as any), `<a:p><a:r><a:rPr lang="en-US" b="1"/><a:t>Bye</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> world, Bye</a:t></a:r><a:br><a:rPr lang="en-US"/></a:br><a:r><a:rPr lang="en-US"/><a:t>Bye</a:t></a:r><a:endParaRPr lang="en-US" dirty="0"/></a:p>`);
  assert.deepEqual(F.matches("one two\nthree", "two three"), [], "never across a line break");
  assert.deepEqual(F.matches("a cat's catalogue", "cat", { words: true }), [[2, 5]]);
});

test("theme backgrounds: a picture found from the theme's own relationships, two-tone recolouring, path gradients' focus", async () => {
  const { edit, withParts, addRel, relsName } = await import("../src/office/deck/pptx/pkg.ts");
  let pkg = basic();
  const png = bytesOf(pkg, "ppt/media/image1.png")!;
  pkg = withParts(pkg, { "ppt/media/texture9.png": png });
  let rid: string;
  [pkg, rid] = addRel(pkg, "ppt/theme/theme1.xml", "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", "ppt/media/texture9.png");
  assert.ok(xmlOf(pkg, relsName("ppt/theme/theme1.xml")), "the theme has relationships of its own");
  // the third background style: a picture, recoloured from the background colour (phClr), as designs like Ion do
  pkg = edit(pkg, "ppt/theme/theme1.xml", (x) => {
    const bgl = (function walk(e: any): any { if (e.tag === "a:bgFillStyleLst") return e; for (const k of e.kids ?? []) if (typeof k !== "string") { const r = walk(k); if (r) return r; } })(x);
    bgl.kids[2] = parse(`<a:blipFill rotWithShape="1"><a:blip r:embed="${rid}"><a:duotone><a:schemeClr val="phClr"><a:shade val="50000"/></a:schemeClr><a:srgbClr val="FFFFFF"/></a:duotone></a:blip><a:stretch/></a:blipFill>`);
  });
  pkg = edit(pkg, "ppt/slideMasters/slideMaster1.xml", (x) => {
    const bg = (function walk(e: any): any { if (e.tag === "p:bg") return e; for (const k of e.kids ?? []) if (typeof k !== "string") { const r = walk(k); if (r) return r; } })(x);
    bg.kids = [parse(`<p:bgRef idx="1003"><a:srgbClr val="204060"/></p:bgRef>`)];
  });
  const bg = slideModel(pkg, 0).bg as any;
  assert.equal(bg.kind, "img");
  assert.equal(bg.part, "ppt/media/texture9.png", "the picture is the theme's, not whatever the slide's rId of that name is");
  assert.deepEqual(bg.duo, ["#142c44", "#ffffff"], "dark parts in the background colour shaded by half (in linear light), light parts white");
  // a picture recoloured the same way
  const part = deckInfo(pkg).slides[3].part, key = slideModel(pkg, 3).shapes[0].key;
  pkg = edit(pkg, part, (x) => { const f = E.find(x, key)!; const blip = (function walk(e: any): any { if (e.tag === "a:blip") return e; for (const k of e.kids ?? []) if (typeof k !== "string") { const r = walk(k); if (r) return r; } })(f.el); blip.kids.push(parse(`<a:duotone><a:prstClr val="black"/><a:schemeClr val="accent2"/></a:duotone>`)); });
  assert.deepEqual((slideModel(pkg, 3).shapes[0] as any).look.duo, ["#000000", "#e97132"], "this deck's accent 2");
  // path gradients: the focus from a:fillToRect, as PowerPoint draws them (insets that overlap come down to the left / top)
  const grad = (path: string, rect: string) => {
    const one = edit(pkg, part, (x) => { const f = E.find(x, key)!; f.el.tag = "p:sp"; f.el.kids = [parse(`<p:nvSpPr><p:cNvPr id="3" name="G"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`), parse(`<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="3048000" cy="1524000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FFFFFF"/></a:gs><a:gs pos="100000"><a:srgbClr val="000000"/></a:gs></a:gsLst><a:path path="${path}"><a:fillToRect ${rect}/></a:path></a:gradFill></p:spPr>`)]; });
    const f = (slideModel(one, 3).shapes[0] as SpShape).fill as any;
    return [f.path, f.focus.map((v: number) => Math.round(v * 100) / 100)];
  };
  assert.deepEqual(grad("circle", `l="50000" t="50000" r="50000" b="50000"`), ["circle", [0.5, 0.5]]);
  assert.deepEqual(grad("circle", `r="100000" b="100000"`), ["circle", [0, 0]], "from the top left corner");
  assert.deepEqual(grad("circle", `l="50000" t="50000" r="100000" b="100000"`), ["circle", [0.5, 0.5]], "Wisp's background");
  assert.deepEqual(grad("circle", `l="45000" t="65000" r="125000" b="100000"`), ["circle", [0.45, 0.65]], "Ion's");
  assert.deepEqual(grad("shape", `l="100000" t="100000"`), ["rect", [1, 1]]);
});

test("PDF export takes JPEG slide pictures too (photo-heavy slides), told apart from PNGs by their first bytes", async () => {
  const { picturesToPdf } = await import("../src/office/deck/pdf.ts");
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const jpg = new Uint8Array(readFileSync(new URL("tiny.jpg", FIX)));
  const png = bytesOf(basic(), "ppt/media/image1.png")!;
  const bytes = await picturesToPdf([png, jpg], "Mixed", 720, 405);
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  assert.equal(pdf.getPageCount(), 2);
  assert.deepEqual(pdf.getPage(1).getSize(), { width: 720, height: 405 });
  assert.match(new TextDecoder("latin1").decode(bytes), /\/DCTDecode/, "the JPEG goes in as it is");
});

test("speaker notes edited as plain text keep their formatting: unchanged lines exactly, typed-over lines around the change", async () => {
  const { parasFromEdit } = await import("../src/office/deck/pptx/text.ts");
  const x = parse(`<p:txBody><a:bodyPr/><a:p><a:r><a:rPr lang="en-US" b="1"/><a:t>Hello</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> world</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:rPr lang="en-US" i="1"/><a:t>Second</a:t></a:r><a:br><a:rPr lang="en-US" i="1"/></a:br><a:r><a:rPr lang="en-US" i="1"/><a:t>line two</a:t></a:r></a:p><a:p><a:r><a:rPr lang="en-US" sz="1400"/><a:t>Third</a:t></a:r><a:endParaRPr lang="en-US" sz="1400"/></a:p></p:txBody>`);
  const old = readParas(x);
  const out = (text: string) => { const t = parse(`<p:txBody><a:bodyPr/></p:txBody>`); writeParas(t, parasFromEdit(old, text)); return t.kids.slice(1).map((k: any) => writeEl(k)).join("\n"); };
  const same = parse(`<p:txBody><a:bodyPr/></p:txBody>`);
  writeParas(same, old);
  assert.equal(out("Hello world\nSecond\nline two\nThird"), (same.kids.slice(1) as any[]).map((k) => writeEl(k)).join("\n"), "nothing changed: the same paragraphs");
  assert.equal(out("Hello there world\nSecond\nline two\nNew line\nThird"), [
    `<a:p><a:r><a:rPr lang="en-US" b="1"/><a:t>Hello</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> there world</a:t></a:r><a:endParaRPr lang="en-US" dirty="0"/></a:p>`,
    `<a:p><a:pPr lvl="1"/><a:r><a:rPr lang="en-US" i="1"/><a:t>Second</a:t></a:r><a:br><a:rPr lang="en-US" i="1"/></a:br><a:r><a:rPr lang="en-US" i="1"/><a:t>line two</a:t></a:r></a:p>`,
    `<a:p><a:pPr lvl="1"/><a:r><a:rPr lang="en-US" i="1"/><a:t>New line</a:t></a:r><a:endParaRPr lang="en-US" i="1"/></a:p>`,
    `<a:p><a:r><a:rPr lang="en-US" sz="1400"/><a:t>Third</a:t></a:r><a:endParaRPr lang="en-US" sz="1400"/></a:p>`,
  ].join("\n"), "the bold word stays bold, the untouched line comes back exactly as it was, a new line is a paragraph like the one before it (its end in the look typed: round 15)");
  const cut = parasFromEdit(old, "Hello world\nThird changed");
  assert.equal(cut.length, 2);
  assert.deepEqual(cut[1].runs.map((r) => [r.text, r.rPr?.attrs.sz]), [["Third", "1400"], [" changed", "1400"]], "a line typed over keeps its look");
  // through setNotes: the slide's notes keep their formatting
  let pkg = basic();
  const part = deckInfo(pkg).slides[1].part;
  pkg = E.setNotes(pkg, part, readParas(x));
  pkg = E.setNotes(pkg, part, "Hello world!\nSecond\nline two\nThird");
  assert.equal(E.notesOf(pkg, part)![0].runs[0].rPr?.attrs.b, "1");
  assert.equal(notesText(pkg, part), "Hello world!\nSecond\nline two\nThird");
});

test("smart guides: a dragged box snaps to the slide's middle and edges and to other shapes, within a few points", async () => {
  const { snapBox, around } = await import("../src/office/deck/pptx/snap.ts");
  const slide = { w: 960, h: 540 };
  // its middle 3 pt off the slide's middle: snaps there, one guide down the middle
  assert.deepEqual(snapBox({ x: 383, y: 100, w: 200, h: 50 }, [], slide, 5), { dx: -3, dy: 0, gx: [480], gy: [] });
  // its top 2 pt under another shape's top, and its left on that shape's right: both guides
  const r = snapBox({ x: 301.5, y: 52, w: 100, h: 40 }, [{ x: 100, y: 50, w: 200, h: 80 }], slide, 5);
  assert.deepEqual([r.dx, r.dy, r.gx, r.gy], [-1.5, -2, [300], [50, 90]], "its bottom lands on the shape's middle too");
  // too far: nothing moves, no guides
  assert.deepEqual(snapBox({ x: 120, y: 120, w: 50, h: 50 }, [], slide, 5), { dx: 0, dy: 0, gx: [], gy: [] });
  // an axis held still (shift) isn't snapped
  assert.equal(snapBox({ x: 383, y: 100, w: 200, h: 50 }, [], slide, 5, { x: false, y: true }).dx, 0);
  assert.deepEqual(around([{ x: 10, y: 20, w: 5, h: 5 }, { x: 0, y: 30, w: 50, h: 10 }]), { x: 0, y: 20, w: 50, h: 20 });
});

test("links on words: web and email addresses only, one relationship per address on a slide, drawn as links", () => {
  assert.equal(E.linkUrl("example.com/docs"), "https://example.com/docs");
  assert.equal(E.linkUrl("https://example.com"), "https://example.com");
  assert.equal(E.linkUrl("someone@example.com"), "mailto:someone@example.com");
  assert.equal(E.linkUrl("  "), null, "empty takes the link off");
  for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "not a link"]) assert.equal(E.linkUrl(bad), undefined, bad);
  let pkg = basic();
  const part = deckInfo(pkg).slides[0].part, key = slideModel(pkg, 0).shapes.find((s) => s.name === "Title 3")!.key;
  let rid: string, rid2: string;
  [pkg, rid] = E.addLink(pkg, part, "https://example.com");
  [pkg, rid2] = E.addLink(pkg, part, "https://example.com");
  assert.equal(rid, rid2, "the same address on the same slide is one relationship");
  const paras = formatRuns(E.shapeParas(pkg, part, key), null, (r) => { r.kids.push(el("a:hlinkClick", { "r:id": rid })); });
  pkg = E.setParas(pkg, part, key, paras);
  const run = (slideModel(pkg, 0).shapes.find((s) => s.name === "Title 3") as SpShape).body!.paras[0].runs[0];
  assert.equal(run.link, "https://example.com");
  assert.ok(run.underline, "drawn underlined, as PowerPoint draws a link");
  const rel = relsOf(pkg, part).find((r) => r.id === rid)!;
  assert.ok(rel.external && rel.type.endsWith("/hyperlink"));
  assert.match(strFromU8(bytesOf(pkg, part)!), new RegExp(`<a:hlinkClick r:id="${rid}"/>`));
});

test("a video on a slide: its clip found from PowerPoint's embedded copy (p14:media), else its own link inside the file", async () => {
  const { edit, withParts, addRel, setOverride } = await import("../src/office/deck/pptx/pkg.ts");
  let pkg = basic();
  const part = deckInfo(pkg).slides[3].part, key = slideModel(pkg, 3).shapes[0].key;
  pkg = withParts(pkg, { "ppt/media/media1.mp4": new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]) });
  pkg = setOverride(pkg, "ppt/media/media1.mp4", "video/mp4");
  let m: string, v: string;
  [pkg, m] = addRel(pkg, part, "http://schemas.microsoft.com/office/2007/relationships/media", "ppt/media/media1.mp4");
  [pkg, v] = addRel(pkg, part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/video", "ppt/media/media1.mp4");
  const withNvPr = (inner: string) => edit(pkg, part, (x) => {
    const f = E.find(x, key)!, nv = (f.el.kids as any[]).find((k) => k.tag === "p:nvPicPr");
    nv.kids = nv.kids.filter((k: any) => typeof k === "string" || k.tag !== "p:nvPr");
    const n = parse(`<p:nvPr>${inner}</p:nvPr>`); delete n.attrs["xmlns:p"]; delete n.attrs["xmlns:a"]; delete n.attrs["xmlns:r"];
    nv.kids.push(n);
  });
  const both = withNvPr(`<a:videoFile r:link="${v}"/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE7FCFB9230}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="${m}"/></p:ext></p:extLst>`);
  const pic = slideModel(both, 3).shapes[0] as any;
  assert.deepEqual([pic.media, pic.clip], ["video", "ppt/media/media1.mp4"]);
  assert.equal((slideModel(withNvPr(`<a:videoFile r:link="${v}"/>`), 3).shapes[0] as any).clip, "ppt/media/media1.mp4", "an older file: its own video link");
  assert.equal((slideModel(pkg, 3).shapes[0] as any).clip, null, "a plain picture has no clip");
});

test("sections: start one at a slide (the slides before go in a Default Section, as PowerPoint does), rename, remove", () => {
  let pkg = basic();
  assert.equal(deckInfo(pkg).sections.size, 0);
  pkg = E.addSection(pkg, 2, "Body");
  assert.deepEqual([...deckInfo(pkg).sections], [[0, "Default Section"], [2, "Body"]]);
  const pres = strFromU8(bytesOf(pkg, "ppt/presentation.xml")!);
  // (its prefix declared on the part's root, where the writer declares every prefix a part uses)
  assert.match(pres, /^<\?xml[^>]*\?>\r\n<p:presentation [^>]*xmlns:p14="http:\/\/schemas.microsoft.com\/office\/powerpoint\/2010\/main"/);
  assert.match(pres, /<p:extLst><p:ext uri="\{521415D9-36F7-43E2-AB2F-B90AF26B5E84\}"><p14:sectionLst><p14:section name="Default Section" id="\{[0-9A-F-]{36}\}"><p14:sldIdLst><p14:sldId id="256"\/><p14:sldId id="257"\/><\/p14:sldIdLst><\/p14:section><p14:section name="Body"/);
  pkg = E.addSection(pkg, 4, "End");
  pkg = E.renameSection(pkg, 0, "Intro");
  assert.deepEqual([...deckInfo(pkg).sections], [[0, "Intro"], [2, "Body"], [4, "End"]]);
  pkg = E.addSection(pkg, 2, "Middle");
  assert.deepEqual([...deckInfo(pkg).sections], [[0, "Intro"], [2, "Middle"], [4, "End"]], "a slide that starts a section already: that section is named");
  pkg = E.removeSection(pkg, 2);
  assert.deepEqual([...deckInfo(pkg).sections], [[0, "Intro"], [4, "End"]], "its slides join the section before");
  pkg = E.removeSection(pkg, 0);
  assert.deepEqual([...deckInfo(pkg).sections], [[0, "End"]], "the first one's slides join the next");
  pkg = E.removeSection(pkg, 0);
  assert.equal(deckInfo(pkg).sections.size, 0);
  assert.doesNotMatch(strFromU8(bytesOf(pkg, "ppt/presentation.xml")!), /sectionLst|521415D9/, "the last one takes the list with it");
});

test("table cells shaded from the fill colours: one cell, or every cell; none; back to the table style's", () => {
  let pkg = basic();
  const part = deckInfo(pkg).slides[4].part, t = slideModel(pkg, 4).shapes.find((s) => s.kind === "table") as TableShape;
  const fillOf = (p: Pkg, r: number, c: number) => ((slideModel(p, 4).shapes.find((s) => s.kind === "table") as TableShape).cells.find((x) => x.row === r && x.col === c)!.fill as any);
  const styled = fillOf(pkg, 1, 1), beside = fillOf(pkg, 1, 0);
  pkg = E.setCellFill(pkg, part, t.key, "1:1", "#FFC000");
  assert.deepEqual(fillOf(pkg, 1, 1), { kind: "solid", color: "#ffc000" });
  assert.deepEqual(fillOf(pkg, 1, 0), beside, "the cell beside it keeps its look");
  pkg = E.setCellFill(pkg, part, t.key, null, "scheme:accent2");
  assert.ok(t.cells.every((c) => fillOf(pkg, c.row, c.col).color === "#e97132"), "every cell, in a theme colour");
  pkg = E.setCellFill(pkg, part, t.key, "0:0", "none");
  assert.equal(fillOf(pkg, 0, 0).kind, "none");
  pkg = E.setCellFill(pkg, part, t.key, null, null);
  assert.deepEqual(fillOf(pkg, 1, 1), styled, "back to the table style's own");
  assert.match(strFromU8(bytesOf(E.setCellFill(basic(), part, t.key, "1:1", "#FFC000"), part)!), /<a:tcPr[^>]*>(<a:ln[LRTB][^]*?)?<a:solidFill><a:srgbClr val="FFC000"\/><\/a:solidFill>/);
});

test("cropping a picture: a:srcRect for what's cut off, the frame where it now is; nothing cut off, no a:srcRect", () => {
  let pkg = basic();
  const part = deckInfo(pkg).slides[3].part, pic = slideModel(pkg, 3).shapes[0] as any;
  pkg = E.setCrop(pkg, part, pic.key, { l: 0.1, t: 0, r: 0.25, b: 0.05 }, { x: pic.xfrm.x + 32, y: pic.xfrm.y, w: pic.xfrm.w * 0.65, h: pic.xfrm.h * 0.95 });
  const now = slideModel(pkg, 3).shapes[0] as any;
  assert.deepEqual(now.crop, { l: 0.1, t: 0, r: 0.25, b: 0.05 });
  assert.equal(Math.round(now.xfrm.w * 100) / 100, Math.round(pic.xfrm.w * 0.65 * 100) / 100);
  assert.match(strFromU8(bytesOf(pkg, part)!), /<a:blip r:embed="[^"]+"[^>]*\/?>(?:.*?<\/a:blip>)?<a:srcRect l="10000" r="25000" b="5000"\/>/);
  pkg = E.setCrop(pkg, part, pic.key, { l: 0, t: 0, r: 0, b: 0 }, pic.xfrm);
  assert.doesNotMatch(strFromU8(bytesOf(pkg, part)!), /srcRect/);
});

test("the rest of the Font group: strikethrough, superscript, capitals, a highlight, and clear formatting (links stay)", () => {
  let pkg = basic();
  const part = deckInfo(pkg).slides[0].part, key = slideModel(pkg, 0).shapes[0].key;
  const run0 = (p: Pkg) => (slideModel(p, 0).shapes[0] as SpShape).body!.paras[0].runs[0];
  const apply = (fn: (r: any) => void) => { pkg = E.setParas(pkg, part, key, formatRuns(E.shapeParas(pkg, part, key), null, fn)); };
  apply((r) => { setAttr(r, "strike", "sngStrike"); setAttr(r, "baseline", 30000); setAttr(r, "cap", "all"); setAttr(r, "b", 1); r.kids.push(el("a:highlight", {}, [el("a:srgbClr", { val: "FFFF00" })])); });
  let r = run0(pkg);
  assert.deepEqual([r.strike, r.baseline, r.caps, r.bold, r.highlight], [true, 30, "all", true, "#ffff00"]);
  let rid: string;
  [pkg, rid] = E.addLink(pkg, part, "https://example.com");
  apply((x) => { x.kids.push(el("a:hlinkClick", { "r:id": rid })); });
  apply(clearFormatting);
  r = run0(pkg);
  assert.deepEqual([r.strike, r.baseline, r.caps, r.bold, r.highlight, r.link], [false, 0, "", false, null, "https://example.com"]);
});
