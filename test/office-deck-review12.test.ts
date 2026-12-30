// The review's twelfth round (Codex on office-parity 6b8b909): one test per finding, each failing before its fix, and
// the classes behind them: every name read by its namespace (whatever prefix the file binds), enumerated values read
// as the schema and PowerPoint read them, a copy carrying the deck-level definitions it depends on, and animations
// following a copied, cut or duplicated shape the way PowerPoint's own copy and paste does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strFromU8, strToU8 } from "fflate";
import { addRel, bytesOf, edit, mainPart, names, openPkg, relsName, relsOf, savePkg, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, slideModel, type Shape } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { deep, elsOf, every, first, isX, parse, prefixOf, put, textIn, write, writeAlone, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
import { reprefixed } from "./office-deck-fuzz.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const open = (f: string) => openPkg(readFileSync(new URL(f, FIX)));
const basic = () => open("ppt-basic.pptx");
const A = "http://schemas.openxmlformats.org/drawingml/2006/main", P = "http://schemas.openxmlformats.org/presentationml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const frag = (xml: string) => { const x = parse(xml); for (const k of Object.keys(x.attrs)) if (k.startsWith("xmlns")) delete x.attrs[k]; return x; };
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const titleOf = (p: Pkg, i: number) => slideModel(p, i, true).shapes.find((s) => s.layer === 2 && s.kind === "sp" && (s.ph === "title" || s.ph === "ctrTitle"))!;
const run0 = (s: Shape | undefined) => (s && s.kind === "sp" ? s.body!.paras[0].runs[0] : null);
const blankAfter = (p: Pkg) => { const b = deckInfo(p).layouts.find((l) => l.name === "Blank")!; const q = E.addSlide(p, b.part, deckInfo(p).slides.length); return [q, deckInfo(q).slides.length - 1, deckInfo(q).slides.at(-1)!.part] as const; };
/** The deck saved and opened again with these parts' bytes as given (a file as another program wrote it). */
const withBytes = (p: Pkg, parts: Record<string, string>) => openPkg(savePkg(withParts(p, Object.fromEntries(Object.entries(parts).map(([n, s]) => [n, strToU8(s)])))));

test("R12-1. a relationship id under any prefix the file binds is copied as one: <a:hlinkClick rel:id=\"rId99\"/> pasted where rId99 is another link opens its own link", () => {
  let p = basic();
  const s2 = deckInfo(p).slides[1].part, s3 = deckInfo(p).slides[2].part;
  p = edit(p, relsName(s2), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="rId99" Type="${R}/hyperlink" Target="https://a.example/" TargetMode="External"/>`)); });
  p = edit(p, relsName(s3), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="rId99" Type="${R}/hyperlink" Target="https://b.example/" TargetMode="External"/>`)); });
  const tk = titleOf(p, 1).key;
  p = edit(p, s2, (x) => { const r = deep(E.find(x, tk)!.el, "a:r")[0]; first(r, "a:rPr")!.kids.push(frag(`<a:hlinkClick xmlns:a="${A}" xmlns:r="${R}" r:id="rId99"/>`)); });
  // slide 2 as a program that calls the relationships namespace "rel" writes it
  const xml = write(xmlOf(p, s2)!).replace(`xmlns:r="${R}"`, `xmlns:rel="${R}"`).replace(/ r:(id|embed|link)=/g, " rel:$1=");
  assert.match(xml, /xmlns:rel="[^"]+".*rel:id="rId99"/s);
  p = withBytes(p, { [s2]: xml });
  assert.equal(run0(titleOf(p, 1))?.link, "https://a.example/", "read as the link it is");
  const [q, [k]] = E.pasteShapes(p, s3, E.copyShapes(p, s2, [tk])!);
  const pasted = slideModel(q, 2, true).shapes.find((s) => s.layer === 2 && s.key === k)!;
  assert.equal(run0(pasted)?.link, "https://a.example/", "the pasted title opens its own link, not the slide's rId99");
  ok(q);
});

test("R12-1 (class A). every fixture written with other prefixes (r as rel or q2, a as d or q, p as x or the default namespace, mc, p14, a16 and the package's own) reads as the same trees, part by part", () => {
  let parts = 0;
  for (const f of ["ppt-basic.pptx", "rich.pptx", "gen.pptx"]) for (const style of [0, 1]) {
    const p = open(f), q = openPkg(reprefixed(p, style));
    for (const n of names(p).filter((x) => /\.(xml|rels)$/.test(x))) {
      assert.notEqual(strFromU8(bytesOf(q, n)!), strFromU8(bytesOf(p, n)!), `${f} ${n} is written differently`);
      assert.equal(writeEl(xmlOf(q, n)!), writeEl(xmlOf(p, n)!), `${f} (style ${style}): ${n} reads the same`);
      parts++;
    }
    assert.deepEqual(deckInfo(q).slides.map((_, i) => JSON.stringify(slideModel(q, i))), deckInfo(p).slides.map((_, i) => JSON.stringify(slideModel(p, i))));
  }
  assert.ok(parts > 150);
  // what's read is the namespace: Markup Compatibility's prefix lists and an xsi:type follow their prefixes, a prefix the
  // table gives another namespace keeps its own namespace under a prefix of its own, a default namespace becomes its
  // prefix; written, each is declared on the root
  const x = parse(`<sld xmlns="${P}" xmlns:d="${A}" xmlns:z="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:q14="http://schemas.microsoft.com/office/powerpoint/2010/main" xmlns:t="http://www.w3.org/2001/XMLSchema-instance" xmlns:dt="http://purl.org/dc/terms/" z:Ignorable="q14"><cSld><z:AlternateContent><z:Choice Requires="q14"><q14:x t:type="dt:W3CDTF"/></z:Choice></z:AlternateContent><r:y xmlns:r="urn:example:other" r:id="7"/></cSld></sld>`);
  const other = prefixOf("urn:example:other");
  assert.notEqual(other, "r", "r is the relationships' prefix, so urn:example:other's r takes another");
  assert.equal(writeEl(x), `<p:sld mc:Ignorable="p14"><p:cSld><mc:AlternateContent><mc:Choice Requires="p14"><p14:x xsi:type="dcterms:W3CDTF"/></mc:Choice></mc:AlternateContent><${other}:y ${other}:id="7"/></p:cSld></p:sld>`);
  assert.equal(writeAlone(x), `<p:sld xmlns:p="${P}" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:${other}="urn:example:other" mc:Ignorable="p14"><p:cSld><mc:AlternateContent><mc:Choice Requires="p14"><p14:x xsi:type="dcterms:W3CDTF"/></mc:Choice></mc:AlternateContent><${other}:y ${other}:id="7"/></p:cSld></p:sld>`);
  // a part written with the usual prefixes reads as itself, written out and read again too
  const usual = parse(`<p:sld xmlns:p="${P}"><p:cSld/></p:sld>`);
  assert.equal(writeEl(parse(write(usual))), writeEl(usual));
});

test("R12-2. a fontRef of idx=\"none\" gives no font: a title that inherits Courier New keeps it, pasted onto Blank too; and the placeholder parents' list styles come before a fontRef, as PowerPoint draws them", () => {
  // PowerPoint's PDFs of the same decks (enum.pptx, enum2.pptx): a title with fontRef none over its layout's Courier
  // New is Courier New; with fontRef minor (red) under its layout's green Courier New, green Courier New; under its
  // master placeholder's blue Georgia, blue Georgia; with only the master's title style (+mj-lt, tx1), red Aptos
  const lay = (p: Pkg, part: string, font: string, rgb?: string) => edit(p, part, (x) => { const t = deep(x, "p:sp").find((s) => deep(s, "p:ph")[0]?.attrs.type === "title")!; put(first(t, "p:txBody")!, frag(`<a:lstStyle xmlns:a="${A}"><a:lvl1pPr><a:defRPr>${rgb ? `<a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill>` : ""}<a:latin typeface="${font}"/></a:defRPr></a:lvl1pPr></a:lstStyle>`), ["a:bodyPr", "a:lstStyle", "a:p"]); });
  const styled = (p: Pkg, i: number, idx: string, rgb?: string) => edit(p, deckInfo(p).slides[i].part, (x) => { put(E.find(x, titleOf(p, i).key)!.el, frag(`<p:style xmlns:p="${P}" xmlns:a="${A}"><a:lnRef idx="0"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="0"><a:schemeClr val="accent1"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="${idx}">${rgb ? `<a:srgbClr val="${rgb}"/>` : ""}</a:fontRef></p:style>`), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]); });
  const look = (p: Pkg, i: number) => [run0(titleOf(p, i))?.font, run0(titleOf(p, i))?.color];
  const pasted = (p: Pkg, i: number) => { const [q0, at0, blank] = blankAfter(p); const [q, [k]] = E.pasteShapes(q0, blank, E.copyShapes(p, deckInfo(p).slides[i].part, [titleOf(p, i).key])!); ok(q); const s = slideModel(q, at0, true).shapes.find((x) => x.layer === 2 && x.key === k)!; return [run0(s)?.font, run0(s)?.color]; };
  let p = basic();
  const info = deckInfo(p);
  p = lay(p, info.slides[1].layout!, "Courier New");
  const none = styled(p, 1, "none"), minor = styled(p, 1, "minor");
  assert.deepEqual(look(none, 1), ["Courier New", "#000000"], "fontRef none: the inherited Courier New");
  assert.deepEqual(look(minor, 1), ["Courier New", "#000000"], "fontRef minor under the layout's own Courier New: Courier New");
  assert.deepEqual(pasted(none, 1), look(none, 1), "pasted onto Blank, still Courier New");
  assert.deepEqual(pasted(minor, 1), look(minor, 1));
  // colours too, and the master's placeholder; only the master's text style sits under a fontRef
  let q = lay(basic(), info.slides[1].layout!, "Courier New", "00B050");
  const master = info.layouts.find((l) => l.part === info.slides[2].layout)!.master;
  q = lay(q, master, "Georgia", "0000FF");
  for (const i of [0, 1, 2]) q = styled(q, i, "minor", "FF0000");
  assert.deepEqual([look(q, 0), look(q, 1), look(q, 2)], [["Georgia", "#0000ff"], ["Courier New", "#00b050"], ["Georgia", "#0000ff"]]);
  const r = styled(basic(), 1, "minor", "FF0000");
  assert.deepEqual(look(r, 1), ["Aptos", "#ff0000"], "over the master's title style alone, the fontRef's red minor font");
  for (const d of [q, r]) for (const i of [0, 1, 2]) assert.deepEqual(pasted(d, i), look(d, i), `slide ${i + 1} pasted onto Blank looks as it did`);
});

test("R12-2 (class B). enumerated values read as the schema and PowerPoint read them", () => {
  let p = basic();
  const s = deckInfo(p).slides;
  // xsd:boolean is "false" as well as "0": a hidden slide, master shapes off
  p = edit(p, s[1].part, (x) => { x.attrs.show = "false"; x.attrs.showMasterSp = "false"; });
  assert.equal(deckInfo(p).slides[1].hidden, true);
  // anchor just and dist sit at the bottom, justLow and thaiDist justify (PowerPoint's PDF of enum.pptx)
  let k: string;
  [p, k] = E.addShape(p, s[2].part, { kind: "text", box: { x: 10, y: 10, w: 200, h: 200 }, text: "x" });
  const body = (bodyPr: string, algn: string) => { const q = edit(p, s[2].part, (x) => { const tb = deep(E.find(x, k)!.el, "p:txBody")[0]; tb.kids = [frag(`<a:bodyPr xmlns:a="${A}" ${bodyPr}/>`), frag(`<a:lstStyle xmlns:a="${A}"/>`), frag(`<a:p xmlns:a="${A}"><a:pPr algn="${algn}"/><a:r><a:t>x</a:t></a:r></a:p>`)]; }); const sh = slideModel(q, 2, true).shapes.find((z) => z.layer === 2 && z.key === k)!; return sh.kind === "sp" ? [sh.body!.anchor, sh.body!.paras[0].align] : null; };
  assert.deepEqual(body(`anchor="dist"`, "justLow"), ["b", "just"]);
  assert.deepEqual(body(`anchor="just"`, "thaiDist"), ["b", "just"]);
  assert.deepEqual(body(`anchor="ctr"`, "dist"), ["ctr", "dist"]);
  // WordArt stacked: drawn with its letters upright down each column
  assert.match(readFileSync(new URL("../src/office/deck/pptx/Render.tsx", import.meta.url), "utf8"), /wordArtVert[^\n]*vertical-lr[^\n]*vertical-rl[^\n]*upright/);
});

// ── R12-3: a table style comes with its table ──
const GUID = "{0BADC0DE-1234-4ABC-8DEF-00000000CAFE}";
const tsStyle = (name: string, rgb: string, id = GUID) => frag(`<a:tblStyle xmlns:a="${A}" styleId="${id}" styleName="${name}"><a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef><a:schemeClr val="dk1"/></a:tcTxStyle><a:tcStyle><a:tcBdr/><a:fill><a:solidFill><a:srgbClr val="${rgb}"/></a:solidFill></a:fill></a:tcStyle></a:wholeTbl></a:tblStyle>`);
const tsPart = (p: Pkg) => relsOf(p, mainPart(p)).find((r) => /tableStyles$/.test(r.type))!.part;
const fills = (p: Pkg, i: number, key?: string) => (slideModel(p, i, true).shapes.find((s) => s.kind === "table" && (!key || s.key === key)) as any).cells.map((c: any) => c.fill.kind === "solid" ? c.fill.color : c.fill.kind).join(",");

test("R12-3. a table pasted into another deck brings the table style it names (a custom red one), under a new GUID when that deck means something else by its GUID", () => {
  // the source: ppt-basic's table in a custom red style
  let src = basic();
  src = edit(src, tsPart(src), (x) => { x.kids.push(tsStyle("Red custom", "FF0000")); });
  const s5 = deckInfo(src).slides[4].part;
  src = edit(src, s5, (x) => { for (const t of deep(x, "a:tableStyleId")) t.kids = [GUID]; });
  const key = slideModel(src, 4, true).shapes.find((s) => s.kind === "table")!.key, clip = E.copyShapes(src, s5, [key])!;
  assert.match(fills(src, 4), /^#ff0000/);
  // into a deck that doesn't have it: it comes along, as it is
  const gen = open("gen.pptx"), g1 = deckInfo(gen).slides[0].part;
  const [a, [ka]] = E.pasteShapes(gen, g1, clip);
  assert.equal(fills(a, 0, ka), fills(src, 4), "red, as it was");
  assert.equal(every(xmlOf(a, tsPart(a)), "a:tblStyle").filter((s) => s.attrs.styleId === GUID).length, 1);
  ok(a);
  // pasted again: the same definition is there, so it isn't added twice
  const [a2] = E.pasteShapes(a, g1, clip);
  assert.equal(every(xmlOf(a2, tsPart(a2)), "a:tblStyle").length, every(xmlOf(a, tsPart(a)), "a:tblStyle").length);
  // into a deck whose blue style has that GUID: a GUID of its own, the blue one and its tables untouched
  let dst = edit(gen, tsPart(gen), (x) => { x.kids.push(tsStyle("Blue custom", "0000FF")); });
  dst = edit(dst, deckInfo(dst).slides[1].part, (x) => { for (const t of deep(x, "a:tableStyleId")) t.kids = [GUID]; });
  const blueBefore = deckInfo(dst).slides.map((_, i) => slideModel(dst, i).shapes.some((s) => s.kind === "table") ? fills(dst, i) : "");
  const [b, [kb]] = E.pasteShapes(dst, g1, clip);
  assert.equal(fills(b, 0, kb), fills(src, 4), "red, as it was");
  const id = textIn(deep(E.find(xmlOf(b, g1)!, kb)!.el, "a:tableStyleId")[0]);
  assert.notEqual(id, GUID);
  assert.match(id, /^\{[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}\}$/);
  assert.equal(every(xmlOf(b, tsPart(b)), "a:tblStyle").find((s) => s.attrs.styleId === GUID)?.attrs.styleName, "Blue custom");
  assert.deepEqual(deckInfo(b).slides.slice(1).map((_, i) => slideModel(b, i + 1).shapes.some((s) => s.kind === "table") ? fills(b, i + 1) : ""), blueBefore.slice(1));
  ok(b);
});

test("R12-3 (class C). a link to a custom show follows the show by name into another deck, or goes; scheme colours and theme fonts stay references, as PowerPoint's own paste keeps them", () => {
  const shows = (p: Pkg, list: [string, string][]) => edit(p, mainPart(p), (x) => { put(x, frag(`<p:custShowLst xmlns:p="${P}" xmlns:r="${R}">${list.map(([id, name]) => `<p:custShow name="${name}" id="${id}"><p:sldLst/></p:custShow>`).join("")}</p:custShowLst>`), ["p:sldMasterIdLst", "p:notesMasterIdLst", "p:handoutMasterIdLst", "p:sldIdLst", "p:sldSz", "p:notesSz", "p:smartTags", "p:embeddedFontLst", "p:custShowLst", "p:photoAlbum", "p:custDataLst", "p:kinsoku", "p:defaultTextStyle", "p:modifyVerifier", "p:extLst"]); });
  let src = shows(basic(), [["0", "Short"], ["1", "Long"]]);
  const s2 = deckInfo(src).slides[1].part, tk = titleOf(src, 1).key;
  src = edit(src, s2, (x) => { const r = deep(E.find(x, tk)!.el, "a:r")[0]; first(r, "a:rPr")!.kids.push(frag(`<a:hlinkClick xmlns:a="${A}" xmlns:r="${R}" r:id="" action="ppaction://customshow?id=1&amp;return=true"/>`)); });
  const clip = E.copyShapes(src, s2, [tk])!;
  const link = (p: Pkg, part: string, k: string) => deep(E.find(xmlOf(p, part)!, k)!.el, "a:hlinkClick")[0]?.attrs.action ?? null;
  const dst = shows(open("gen.pptx"), [["0", "Long"]]), d1 = deckInfo(dst).slides[0].part;
  const [a, [ka]] = E.pasteShapes(dst, d1, clip);
  assert.equal(link(a, d1, ka), "ppaction://customshow?id=0&return=true", "this deck's show called Long");
  const [b, [kb]] = E.pasteShapes(open("gen.pptx"), d1, clip);
  assert.equal(link(b, d1, kb), null, "no such show: the words stay, the link goes");
  // what PowerPoint's own paste did with a shape filled accent2, lined accent4, in the heading font (x5-theme.pptx):
  // the references stay, drawn in the destination's theme
  let th = basic();
  const s3 = deckInfo(th).slides[2].part;
  let k: string;
  [th, k] = E.addShape(th, s3, { kind: "shape", prst: "rect", box: { x: 600, y: 40, w: 200, h: 80 } });
  th = edit(th, s3, (x) => { const pr = first(E.find(x, k)!.el, "p:spPr")!; pr.kids = pr.kids.filter((c) => !isX(c) || !/Fill$|^a:ln$/.test(c.tag)); pr.kids.push(frag(`<a:solidFill xmlns:a="${A}"><a:schemeClr val="accent2"/></a:solidFill>`)); });
  const [c, [kc]] = E.pasteShapes(open("gen.pptx"), d1, E.copyShapes(th, s3, [k])!);
  assert.equal(deep(E.find(xmlOf(c, d1)!, kc)!.el, "a:schemeClr")[0]?.attrs.val, "accent2");
  ok(a); ok(b); ok(c);
});

// ── R12-4: animations follow a copy, as PowerPoint's copy and paste does ──
let tid = 100;
const fx = (spid: string, node: string, dur = 500, cond = `<p:cond delay="0"/>`) => { const id = tid; tid += 3; return `<p:par><p:cTn id="${id}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" grpId="0" nodeType="${node}"><p:stCondLst>${cond}</p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="${id + 1}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${id + 2}" dur="${dur}"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par>`; };
const par = (delay: string, kids: string) => { const id = tid++; return `<p:par><p:cTn id="${id}" fill="hold"><p:stCondLst><p:cond delay="${delay}"/></p:stCondLst><p:childTnLst>${kids}</p:childTnLst></p:cTn></p:par>`; };
/** ppt-basic's third slide with shapes named `names` and this timing (the same decks round 10 checked deletes on). */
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
const copyName = (p: Pkg, part: string, keys: string[], name: string) => edit(p, part, (x) => { for (const k of keys) deep(E.find(x, k)!.el, "p:cNvPr")[0].attrs.name = name; });

test("R12-4. a copied, cut or duplicated shape takes its animations along, as PowerPoint's own copy and paste does (its saves of the same steps)", () => {
  // the chains round 10 checked deletes on: [X] [A | B after + C with | D after], clicking A plays [E | F after]
  const [p, part, id] = animated(["X", "A", "B", "C", "D", "E", "F"], (i) => ({
    main: par("indefinite", par("0", fx(i.X, "clickEffect", 700))) + par("indefinite", par("0", fx(i.A, "clickEffect")) + par("500", fx(i.B, "afterEffect", 300) + fx(i.C, "withEffect", 600)) + par("1100", fx(i.D, "afterEffect", 400))),
    trig: { by: i.A, kids: par("0", par("0", fx(i.E, "clickEffect")) + par("500", fx(i.F, "afterEffect"))) },
  }));
  const before = timeline(xmlOf(p, part)!);
  const key = (q: Pkg, nm: string) => E.keyOfId(xmlOf(q, part)!, id[nm])!;
  const paste = (q: Pkg, nm: string, to: string, cut = false): [Pkg, string[]] => { const clip = E.copyShapes(q, part, [key(q, nm)])!; const r = cut ? E.removeShapes(q, part, [key(q, nm)]) : q; const [s, ks] = E.pasteShapes(r, to, clip); return [copyName(s, to, ks, `${nm}'`), ks]; };
  // an "after previous" effect's shape, pasted on its slide: its effect after what plays last, timed from its end (e5)
  const [b] = paste(p, "B", part);
  assert.equal(timeline(xmlOf(b, part)!), before.replace(" | @1100 D:afterEffect}", " | @1100 D:afterEffect | @1500 B':afterEffect}").replace("builds X A B C D E F", "builds X A B C D E F B'"));
  ok(b);
  // a "with previous" one onto a slide with no animations: it starts with the slide (e6)
  const other = deckInfo(p).slides[1].part;
  const [c] = paste(p, "C", other);
  assert.equal(timeline(xmlOf(c, other)!), "mainSeq {indefinite+onBegin(main): @0 C':withEffect} · builds C'");
  assert.equal(timeline(xmlOf(c, part)!), before, "the original keeps its own");
  ok(c);
  // a triggered effect's shape: on a click of its own in the main sequence; the trigger's copy isn't a trigger (e7, e8)
  const [e] = paste(p, "E", part);
  assert.match(timeline(xmlOf(e, part)!), /@1100 D:afterEffect\} \{indefinite: @0 E':clickEffect\} \/ interactiveSeq by onClick\(A\)/);
  const [a] = paste(p, "A", part);
  assert.match(timeline(xmlOf(a, part)!), /\{indefinite: @0 A':clickEffect\} \/ interactiveSeq by onClick\(A\) /);
  // cut and pasted on its slide, the effect comes back at the end; onto another slide, it goes there (e3, e4)
  const [x] = paste(p, "X", part, true);
  assert.equal(timeline(xmlOf(x, part)!), "mainSeq {indefinite: @0 A:clickEffect | @500 B:afterEffect C:withEffect | @1100 D:afterEffect} {indefinite: @0 X':clickEffect} / interactiveSeq by onClick(A) {0: @0 E:clickEffect | @500 F:afterEffect} · builds A B C D E F X'");
  const [x2] = paste(p, "X", other, true);
  assert.equal(timeline(xmlOf(x2, other)!), "mainSeq {indefinite: @0 X':clickEffect} · builds X'");
  assert.doesNotMatch(timeline(xmlOf(x2, part)!), /X/);
  ok(x); ok(x2);
  // a condition on another time node stays with the original (e9)
  const [q0, , qid] = animated(["A", "B", "C"], (i) => ({ main: par("indefinite", par("0", fx(i.A, "clickEffect")) + par("500", fx(i.B, "afterEffect"))) + par("indefinite", par("0", fx(i.C, "clickEffect", 500, `<p:cond delay="0"/><p:cond evt="end" delay="0"><p:tn val="102"/></p:cond>`))) }));
  const clipC = E.copyShapes(q0, part, [E.keyOfId(xmlOf(q0, part)!, qid.C)!])!;
  const [q1, qk] = E.pasteShapes(q0, part, clipC), q2 = copyName(q1, part, qk, "C'");
  assert.match(timeline(xmlOf(q2, part)!), /\{indefinite: @0 C:clickEffect\[0\+end\(node\)\]\} \{indefinite: @0 C':clickEffect\} · builds A B C C'/);
  // Duplicate is the same copy and paste
  const [d, dk] = E.duplicateShapes(p, part, [key(p, "B")]), d2 = copyName(d, part, dk, "B'");
  assert.equal(timeline(xmlOf(d2, part)!), timeline(xmlOf(b, part)!));
  ok(d2);
  // a group's members' effects come with the group
  let g = p;
  let gk: string;
  [g, gk] = E.groupShapes(g, part, [key(g, "B"), key(g, "C")]);
  const [g2, [g2k]] = E.pasteShapes(g, other, E.copyShapes(g, part, [gk])!);
  assert.equal((timeline(xmlOf(g2, other)!).match(/:(after|with)Effect/g) ?? []).length, 2);
  ok(g2); void g2k;
});
