// rich.pptx: a synthetic deck built on the PowerPoint-made ppt-basic.pptx, covering what the renderer must draw:
// gradients, transparency, dashes, arrowheads, vertical text, a flipped and rotated arrow, custom geometry, a ten-point
// star, a scaled and rotated group, a callout, cropped / rotated / oval pictures, autofit, numbering in two columns,
// a dark background, a transition and an animation, a hidden slide with merged table cells and a bar chart, a comment.
//   node test/fixtures/office/deck/make-rich.ts test/fixtures/office/deck/ppt-basic.pptx out.pptx picture.png
// Checked: PowerPoint opens it cleanly (6 slides; 8, 3, 3, 3, 2, 4 shapes).
import { readFileSync, writeFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { openPkg, savePkg, slideRefs, edit, withParts, setOverride, addRel, mainPart, relsOf } from "../../../../src/office/deck/pptx/pkg.ts";
import { deckInfo } from "../../../../src/office/deck/pptx/model.ts";
import * as E from "../../../../src/office/deck/pptx/edit.ts";
import { parse, isX } from "../../../../src/office/deck/pptx/xml.ts";
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
let p = openPkg(readFileSync(process.argv[2]));
const info = deckInfo(p);
const L = (n: string) => info.layouts.find((l) => l.name === n)!.part;
// start from five fresh slides after the originals, then drop the originals
for (const n of ["Title Only", "Title Only", "Blank", "Title and Content", "Title Slide", "Section Header"]) p = E.addSlide(p, L(n), deckInfo(p).slides.length);
for (let i = 0; i < 5; i++) p = E.deleteSlide(p, 0);
const parts = slideRefs(p).map((s) => s.part);
const inject = (part: string, xml: string) => { p = edit(p, part, (x) => { const tree = E.treeOf(x); const el = parse(`<w ${NS}>${xml}</w>`); tree.kids.push(...el.kids.filter(isX)); }); };
const title = (i: number, t: string) => { p = E.setParas(p, parts[i], "2", [{ pPr: null, end: null, runs: [{ text: t, rPr: null }] }]); };
const xf = (x: number, y: number, w: number, h: number, extra = "") => `<a:xfrm${extra}><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${w * 12700}" cy="${h * 12700}"/></a:xfrm>`;
const sp = (id: number, name: string, geom: string, x: number, y: number, w: number, h: number, fill: string, ln = "", text = "", extra = "", body = '<a:bodyPr anchor="ctr"/>') =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xf(x, y, w, h, extra)}${geom}${fill}${ln}</p:spPr><p:txBody>${body}<a:lstStyle/>${text || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody></p:sp>`;
const prst = (n: string, av = "") => `<a:prstGeom prst="${n}"><a:avLst>${av}</a:avLst></a:prstGeom>`;
const solid = (c: string) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
const run = (t: string, rpr = "") => `<a:r><a:rPr lang="en-US"${rpr}/><a:t>${t}</a:t></a:r>`;
// 1: fills and lines
title(0, "Fills and lines");
inject(parts[0], [
  sp(10, "Gradient", prst("rect"), 40, 140, 200, 120, '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="FFC000"/></a:gs><a:gs pos="100000"><a:srgbClr val="C00000"/></a:gs></a:gsLst><a:lin ang="0" scaled="0"/></a:gradFill>', '<a:ln><a:noFill/></a:ln>', `<a:p><a:pPr algn="ctr"/>${run("Gradient", ' sz="2000" b="1"')}</a:p>`),
  sp(11, "Half see-through", prst("ellipse"), 280, 140, 160, 120, '<a:solidFill><a:srgbClr val="0070C0"><a:alpha val="50000"/></a:srgbClr></a:solidFill>', '<a:ln w="50800"><a:solidFill><a:srgbClr val="000000"/></a:solidFill><a:prstDash val="dash"/></a:ln>'),
  `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="12" name="Arrow"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xf(480, 160, 220, 100)}${prst("straightConnector1")}<a:ln w="38100"><a:solidFill><a:srgbClr val="7030A0"/></a:solidFill><a:headEnd type="oval"/><a:tailEnd type="triangle" w="lg" len="lg"/></a:ln></p:spPr></p:cxnSp>`,
  sp(13, "Upward text", prst("rect"), 740, 140, 60, 250, "<a:noFill/>", "", `<a:p>${run("Upward text", ' sz="2400"')}</a:p>`, "", '<a:bodyPr vert="vert270" wrap="square" anchor="ctr"/>'),
  sp(14, "Rotated, flipped", prst("rightArrow"), 40, 320, 300, 120, solid("70AD47"), "", `<a:p><a:pPr algn="ctr"/>${run("Flipped arrow")}</a:p>`, ' rot="21000000" flipH="1"'),
  sp(15, "Custom", `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="0" y="100"/></a:moveTo><a:cubicBezTo><a:pt x="20" y="0"/><a:pt x="80" y="0"/><a:pt x="100" y="100"/></a:cubicBezTo><a:close/></a:path></a:pathLst></a:custGeom>`, 400, 320, 200, 120, solid("ED7D31"), "<a:ln><a:noFill/></a:ln>"),
  sp(16, "Pentagon star", prst("star10"), 640, 300, 120, 120, solid("FFC000")),
].join(""));
// 2: a group (child coordinates scaled 2:1), and a callout
title(1, "A group");
inject(parts[1], `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="Group 19"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${xf(100, 150, 400, 300, "").replace("</a:xfrm>", '<a:chOff x="0" y="0"/><a:chExt cx="2540000" cy="1905000"/></a:xfrm>').replace("<a:xfrm>", '<a:xfrm rot="600000">')}</p:grpSpPr>`
  + sp(21, "In group 1", prst("rect"), 0, 0, 100, 50, solid("4472C4"), "", `<a:p><a:pPr algn="ctr"/>${run("In a group", ' sz="1400"')}</a:p>`)
  + sp(22, "In group 2", prst("ellipse"), 100, 50, 100, 100, solid("A5A5A5"))
  + `</p:grpSp>` + sp(23, "Callout", prst("wedgeRoundRectCallout", '<a:gd name="adj1" fmla="val -40000"/><a:gd name="adj2" fmla="val 80000"/><a:gd name="adj3" fmla="val 16667"/>'), 600, 140, 240, 120, solid("FFF2CC"), '<a:ln w="12700"><a:solidFill><a:srgbClr val="BF9000"/></a:solidFill></a:ln>', `<a:p><a:pPr algn="ctr"/>${run("Speech", ' sz="2000"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:rPr><a:t>x</a:t></a:r><a:r><a:rPr lang="en-US"')}</a:p>`.replace("<a:t>x</a:t></a:r><a:r><a:rPr lang=\"en-US\"/><a:t>Speech</a:t>", "<a:t>Speech</a:t>")));
// 3: pictures: cropped, rotated, in an ellipse
let rid: string;
const png = readFileSync(process.argv[4]);
p = withParts(p, { "ppt/media/rich1.png": new Uint8Array(png) });
[p, rid] = addRel(p, parts[2], "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", "ppt/media/rich1.png");
const pic = (id: number, name: string, x: number, y: number, w: number, h: number, crop: string, geom: string, extra = "") => `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xf(x, y, w, h, extra)}${geom}</p:spPr></p:pic>`;
inject(parts[2], pic(30, "Cropped", 60, 60, 280, 210, '<a:srcRect l="25000" t="20000"/>', prst("rect")) + pic(31, "Rotated", 420, 60, 320, 240, "", prst("rect"), ' rot="900000"') + pic(32, "Oval picture", 120, 320, 240, 180, "", prst("ellipse")));
// 4: lots of text with autofit; numbered list and two columns
title(3, "Lots of text");
p = E.setParas(p, parts[3], "3", ["One point that runs long enough to wrap onto a second line in the body", ...["Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven"]].map((t) => ({ pPr: null, end: null, runs: [{ text: t, rPr: null }] })));
p = E.setBodyPr(p, parts[3], "3", (b) => { b.kids = [parse('<a:normAutofit fontScale="62500" lnSpcReduction="20000"/>')]; });
inject(parts[3], sp(40, "Numbered", prst("rect"), 600, 330, 320, 150, solid("F2F2F2"), "", ["First", "Second", "Third"].map((t) => `<a:p><a:pPr marL="342900" indent="-342900"><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/></a:pPr>${run(t)}</a:p>`).join(""), "", '<a:bodyPr numCol="2" spcCol="91440" anchor="t"/>'));
// 5: dark background, transition, animation
p = E.setParas(p, parts[4], "2", [{ pPr: null, end: null, runs: [{ text: "Dark slide", rPr: parse('<a:rPr lang="en-US"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr>') }] }]);
p = E.setParas(p, parts[4], "3", [{ pPr: null, end: null, runs: [{ text: "With a fade and an animation", rPr: parse('<a:rPr lang="en-US"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:rPr>') }] }]);
p = edit(p, parts[4], (x) => {
  const cSld = x.kids.find((k) => isX(k) && k.tag === "p:cSld") as any;
  cSld.kids.unshift(parse('<p:bg><p:bgPr><a:solidFill><a:srgbClr val="141E32"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>'));
  const i = x.kids.findIndex((k) => isX(k) && k.tag === "p:clrMapOvr");
  x.kids.splice(i + 1, 0, parse(`<p:transition spd="med" ${NS}><p:fade/></p:transition>`), parse(`<p:timing ${NS}><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par><p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="5" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="6" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="3"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="7" dur="500"/><p:tgtEl><p:spTgt spid="3"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst><p:bldP spid="3" grpId="0"/></p:bldLst></p:timing>`));
});
// 6: a hidden section header with a table (merged cells) and a bar chart
p = E.setParas(p, parts[5], "2", [{ pPr: null, end: null, runs: [{ text: "Hidden slide", rPr: null }] }]);
p = E.setHidden(p, 5, true);
let k: string;
[p, k] = E.addShape(p, parts[5], { kind: "table", box: { x: 60, y: 40, w: 420, h: 90 }, rows: 3, cols: 3 });
p = edit(p, parts[5], (x) => { const tc = E.find(x, k)!.el; const tbl = (tc as any); const s = JSON.stringify(tbl); void s; });
p = edit(p, parts[5], (x) => {
  const f = E.find(x, k)!.el;
  const rows = (function all(e: any, out: any[] = []): any[] { for (const c of e.kids) if (typeof c !== "string") { if (c.tag === "a:tr") out.push(c); all(c, out); } return out; })(f);
  const cells = rows[0].kids.filter((c: any) => typeof c !== "string" && c.tag === "a:tc");
  cells[0].attrs.gridSpan = "2"; cells[1].attrs.hMerge = "1";
});
p = E.setParas(p, parts[5], k, [{ pPr: null, end: null, runs: [{ text: "Merged across two", rPr: null }] }], "0:0");
p = E.setParas(p, parts[5], k, [{ pPr: null, end: null, runs: [{ text: "Total", rPr: null }] }], "0:2");
const chart = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:roundedCorners val="0"/><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>Hours a week</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${["Before", "After"].map((n, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:f>Sheet1!$${"BC"[i]}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${n}</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Email</c:v></c:pt><c:pt idx="1"><c:v>Invoices</c:v></c:pt><c:pt idx="2"><c:v>Calls</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Sheet1!$${"BC"[i]}$2:$${"BC"[i]}$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/>${(i ? [3, 1, 2] : [12, 6, 4]).map((v, j) => `<c:pt idx="${j}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:val></c:ser>`).join("")}<c:gapWidth val="150"/><c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="1"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`;
p = withParts(p, { "ppt/charts/chart1.xml": strToU8(chart) });
p = setOverride(p, "ppt/charts/chart1.xml", "application/vnd.openxmlformats-officedocument.drawingml.chart+xml");
let crid: string;
[p, crid] = addRel(p, parts[5], "http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart", "ppt/charts/chart1.xml");
inject(parts[5], `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="60" name="Chart 59"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${520 * 12700}" y="${40 * 12700}"/><a:ext cx="${400 * 12700}" cy="${260 * 12700}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${crid}"/></a:graphicData></a:graphic></p:graphicFrame>`);
p = E.setNotes(p, parts[0], "Gradient, see-through oval, arrow with two ends, vertical text, a flipped arrow, a custom curve, a ten-point star.");
// a comment on the first slide (the older comment parts, which PowerPoint still opens)
const PNS = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
p = withParts(p, { "ppt/commentAuthors.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmAuthorLst ${PNS}><p:cmAuthor id="0" name="Sam Rivera" initials="SR" lastIdx="1" clrIdx="0"/></p:cmAuthorLst>`), "ppt/comments/comment1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:cmLst ${PNS}><p:cm authorId="0" dt="2026-10-01T10:00:00.000" idx="1"><p:pos x="10" y="10"/><p:text>Is the gradient too loud?</p:text></p:cm></p:cmLst>`) });
p = setOverride(p, "ppt/commentAuthors.xml", "application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml");
p = setOverride(p, "ppt/comments/comment1.xml", "application/vnd.openxmlformats-officedocument.presentationml.comments+xml");
[p] = addRel(p, mainPart(p), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/commentAuthors", "ppt/commentAuthors.xml");
[p] = addRel(p, parts[0], "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments", "ppt/comments/comment1.xml");
p = E.stamp(p, "Test Author");
writeFileSync(process.argv[3], savePkg(p));
console.log(slideRefs(p).length, "slides");
