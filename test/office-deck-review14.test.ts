// The review's fourteenth round (Codex on office-parity 9b80ae3): one test per finding, each failing before its fix, and
// the classes behind them: a line typed over is changed only where it changed (every run between two changes stays as
// it was: comments, replies and speaker notes alike); every time node and target an effect names, wherever it is in
// it, goes through one remap and one reading of what it animates and what it waits on (an end sync too); and a copy
// carries every binding its names use, the default namespace too, through the prefixes its new part gives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { strToU8 } from "fflate";
import { addRel, bytesOf, edit, openPkg, relsName, relsOf, savePkg, setOverride, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, notesText } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import * as C from "../src/office/deck/pptx/comments.ts";
import { saveProblem } from "../src/office/deck/pptx/check.ts";
import { checkXml } from "../src/office/xml-check.ts";
import { deep, el, elsOf, every, first, isX, parse, parseAsWritten, put, write, writeEl, type X } from "../src/office/deck/pptx/xml.ts";

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const basic = () => openPkg(readFileSync(new URL("ppt-basic.pptx", FIX)));
const P = "http://schemas.openxmlformats.org/presentationml/2006/main", A = "http://schemas.openxmlformats.org/drawingml/2006/main", R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const SVG = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";
const frag = (xml: string) => { const x = parse(xml); for (const k of Object.keys(x.attrs)) if (k.startsWith("xmlns")) delete x.attrs[k]; return x; };
const ok = (p: Pkg) => assert.equal(saveProblem(p), null, "the save check lets it through");
const t0 = new Date("2026-10-12T15:04:05.678Z");
const withBytes = (p: Pkg, parts: Record<string, string>) => openPkg(savePkg(withParts(p, Object.fromEntries(Object.entries(parts).map(([n, s]) => [n, strToU8(s)])))));
const xmlText = (x: X) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${writeEl(x)}`;
/** A part as its text reads, declarations and all (what the writer wrote for it): for building a file another program
 *  might write, and for reading what a part's names mean from the text itself. */
const raw = (x: X) => parseAsWritten(write(x));
const runsOf = (x: X | undefined) => deep(x, "a:r").map((r) => writeEl(r));
const RUNS = `<a:r><a:rPr lang="en-US"/><a:t>start </a:t></a:r><a:r><a:rPr lang="en-US" b="1"/><a:t>KEEP</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> end</a:t></a:r>`;

test("R14-1. \"start KEEP end\" (KEEP bold) edited to \"startX KEEP end!\" keeps KEEP bold, exactly as it was: in a comment, a reply and speaker notes", () => {
  let p = basic();
  const part = deckInfo(p).slides[0].part;
  let cm: string, re: string;
  [p, cm] = C.addComment(p, part, "x", "Ada Quill", null, t0);
  [p, re] = C.addReply(p, part, cm, "y", "Ada Quill", t0);
  p = edit(p, C.commentPartOf(p, part)!.part, (x) => { for (const e of [...deep(x, "p188:cm"), ...deep(x, "p188:reply")]) { const tb = first(e, "p188:txBody")!; e.kids[e.kids.indexOf(tb)] = frag(`<p188:txBody xmlns:p188="${C.P188}" xmlns:a="${A}"><a:bodyPr/><a:lstStyle/><a:p>${RUNS}</a:p></p188:txBody>`); } });
  const bodyOf = (q: Pkg, id: string) => first([...deep(xmlOf(q, C.commentPartOf(q, part)!.part)!, "p188:cm"), ...deep(xmlOf(q, C.commentPartOf(q, part)!.part)!, "p188:reply")].find((e) => e.attrs.id === id)!, "p188:txBody")!;
  for (const id of [cm, re]) {
    const q = C.editComment(p, part, id, "startX KEEP end!", "Ada Quill");
    assert.deepEqual(runsOf(bodyOf(q, id)), [`<a:r><a:rPr lang="en-US"/><a:t>startX </a:t></a:r>`, `<a:r><a:rPr lang="en-US" b="1"/><a:t>KEEP</a:t></a:r>`, `<a:r><a:rPr lang="en-US"/><a:t> end!</a:t></a:r>`], id === cm ? "the comment" : "the reply");
    ok(q);
  }
  // speaker notes: the same diff
  p = E.setNotes(p, part, "x");
  const np = relsOf(p, part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  p = edit(p, np, (x) => { const tb = deep(x, "p:txBody").find((b) => deep(b, "a:t").some((t) => t.kids.join("") === "x"))!; tb.kids = tb.kids.filter((k) => !isX(k) || k.tag !== "a:p"); tb.kids.push(frag(`<a:p xmlns:a="${A}">${RUNS}</a:p>`)); });
  const q = E.setNotes(p, part, "startX KEEP end!");
  assert.equal(notesText(q, part), "startX KEEP end!");
  assert.ok(runsOf(xmlOf(q, np)).includes(`<a:r><a:rPr lang="en-US" b="1"/><a:t>KEEP</a:t></a:r>`), "the notes' bold word as it was");
  ok(q);
});

test("R14-1 (class). a line is changed only where it changed: runs between changes untouched, a run typed into keeps its look, and words typed at both ends of a line (nothing shared at its ends) still make it the line typed over", () => {
  const T = { tag: "p:txBody", attrs: {}, kids: [el("a:bodyPr")] } as X;
  T.kids.push(frag(`<a:p xmlns:a="${A}"><a:r><a:rPr lang="en-US"/><a:t>one </a:t></a:r><a:r><a:rPr lang="en-US" b="1"/><a:t>two</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> three </a:t></a:r><a:r><a:rPr lang="en-US" i="1"/><a:t>four</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> five</a:t></a:r></a:p>`));
  let p = basic();
  const part = deckInfo(p).slides[0].part;
  p = E.setNotes(p, part, "x");
  const np = relsOf(p, part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  p = edit(p, np, (x) => { const tb = deep(x, "p:txBody").find((b) => deep(b, "a:t").some((t) => t.kids.join("") === "x"))!; tb.kids = tb.kids.filter((k) => !isX(k) || k.tag !== "a:p"); tb.kids.push(...elsOf(T).filter((k) => k.tag === "a:p")); });
  // three changes: in the first run, in the italic one, after the last; the bold run between them is untouched
  const q = E.setNotes(p, part, "one! two three fourth five more");
  const rs = runsOf(deep(xmlOf(q, np)!, "p:txBody").find((b) => deep(b, "a:t").length));
  assert.ok(rs.includes(`<a:r><a:rPr lang="en-US" b="1"/><a:t>two</a:t></a:r>`), rs.join(""));
  assert.ok(rs.includes(`<a:r><a:rPr lang="en-US" i="1"/><a:t>fourth</a:t></a:r>`), "typed into the italic word: still italic");
  assert.equal(notesText(q, part), "one! two three fourth five more");
  // words typed at both ends of the line: nothing in common at its ends, still the same line typed over
  const r = E.setNotes(p, part, "Point one two three four five Point");
  const rr = runsOf(deep(xmlOf(r, np)!, "p:txBody").find((b) => deep(b, "a:t").length));
  assert.ok(rr.includes(`<a:r><a:rPr lang="en-US" b="1"/><a:t>two</a:t></a:r>`) && rr.includes(`<a:r><a:rPr lang="en-US" i="1"/><a:t>four</a:t></a:r>`), rr.join(""));
});

// slide 2: "Sounded", whose effect ends with its own fade node (an end sync naming a node of its own) and plays nothing
// else; "Waits", whose effect ends on a click of "Trigger" (an end sync naming another shape). PowerPoint opens it and
// keeps both, and its own copy and paste renumbers the first with its copy and leaves the second empty (<p:endSync/>).
const fx = (spid: string, n: number, end: string) => `<p:par><p:cTn id="${n}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst>${end}<p:childTnLst><p:set><p:cBhvr><p:cTn id="${n + 1}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${n + 2}" dur="500"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst></p:cTn></p:par>`;
const group = (n: number, kid: string) => `<p:par><p:cTn id="${n}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${n + 1}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${kid}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
function endDeck() {
  let p = basic();
  const sl = deckInfo(p).slides, s2 = sl[1].part, s3 = sl[2].part, keys: string[] = [];
  for (const [i, prst] of ["rect", "ellipse", "star5"].entries()) { let k: string; [p, k] = E.addShape(p, s2, { kind: "shape", prst, box: { x: 40 + i * 120, y: 300, w: 80, h: 40 } }); keys.push(k); }
  const [ia, ib, it] = keys.map((k) => E.idOfKey(xmlOf(p, s2)!, k)!);
  p = edit(p, s2, (x) => keys.forEach((k, i) => { E.cNvPrOf(E.formsOf(E.find(x, k)!.el)[0])!.attrs.name = ["Sounded", "Waits", "Trigger"][i]; }));
  const main = group(3, fx(ia, 5, `<p:endSync evt="end" delay="0"><p:tn val="7"/></p:endSync>`)) + group(8, fx(ib, 10, `<p:endSync evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${it}"/></p:tgtEl></p:endSync>`));
  const s = raw(xmlOf(p, s2)!);
  put(s, frag(`<p:timing xmlns:p="${P}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${main}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq></p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst><p:bldP spid="${ia}" grpId="0" animBg="1"/><p:bldP spid="${ib}" grpId="0" animBg="1"/></p:bldLst></p:timing>`), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]);
  p = withBytes(p, { [s2]: xmlText(s) });
  const key = (name: string) => { const x = xmlOf(p, s2)!; return E.keyOfId(x, deep(x, "p:cNvPr").find((c) => c.attrs.name === name)!.attrs.id!)!; };
  return { p, s2, s3, key, ia, ib, it };
}
const effectsOf = (p: Pkg, part: string) => deep(first(xmlOf(p, part)!, "p:timing"), "p:par").filter((x) => first(x, "p:cTn")?.attrs.presetClass !== undefined);
/** Each effect's end sync points at a node of its own (the ids of its nodes, and what its end sync names). */
const endsInside = (fxEl: X) => { const own = new Set(deep(fxEl, "p:cTn").map((c) => c.attrs.id)); return deep(first(fxEl, "p:cTn")!, "p:endSync").flatMap((es) => deep(es, "p:tn").map((t) => own.has(t.attrs.val))); };

test("R14-2. an end sync's time node is renumbered with its copy (duplicated, pasted twice), and an end sync naming another shape neither keeps the effect from coming along nor goes with it", () => {
  const { p, s2, s3, key, ib } = endDeck();
  ok(p);
  // duplicated on its own slide: the copy's end sync names the copy's own node, never the original's
  const [d] = E.duplicateShapes(p, s2, [key("Sounded")]);
  ok(d);
  const de = effectsOf(d, s2);
  assert.equal(de.length, 3);
  for (const e of de) assert.ok(endsInside(e).every(Boolean), writeEl(first(e, "p:cTn")!).slice(0, 300));
  // pasted twice onto a slide: each copy's end sync is its own
  const clip = E.copyShapes(p, s2, [key("Sounded")])!;
  let q = p;
  [q] = E.pasteShapes(q, s3, clip);
  [q] = E.pasteShapes(q, s3, clip);
  ok(q);
  const pe = effectsOf(q, s3);
  assert.equal(pe.length, 2);
  assert.notEqual(deep(pe[0], "p:endSync")[0].kids.length, 0);
  for (const e of pe) assert.deepEqual(endsInside(e), [true]);
  // Waits alone: its effect comes along (what it waits on isn't what it animates), its end sync left empty, as
  // PowerPoint's own copy leaves it
  const w = E.copyShapes(p, s2, [key("Waits")])!;
  assert.equal(w.anims!.length, 1);
  assert.deepEqual(E.animatedTargets(w.anims![0].el).map((t) => t.attrs.spid), [ib, ib]);
  const [r] = E.pasteShapes(p, s3, w);
  ok(r);
  assert.equal(writeEl(deep(effectsOf(r, s3)[0], "p:endSync")[0]), "<p:endSync/>");
  // Trigger deleted: Waits keeps its effect, its end sync left naming nothing that's gone
  const g = E.removeShapes(p, s2, [key("Trigger")]);
  ok(g);
  assert.equal(effectsOf(g, s2).length, 2);
  assert.equal(writeEl(deep(effectsOf(g, s2)[1], "p:endSync")[0]), "<p:endSync/>");
});

test("R14-2 (class). the save check refuses an end sync an edit pointed outside its own node, and lets one the opened file had through", () => {
  const { p, s2 } = endDeck();
  const bad = edit(p, s2, (x) => { deep(x, "p:endSync")[0].kids = [el("p:tn", { val: "12" })]; }); // Waits' animEffect, not Sounded's
  assert.match(saveProblem(bad) ?? "", /ends with a time node outside it \(the end sync of time node 5 names node 12/);
  const opened = withBytes(bad, { [s2]: xmlText(xmlOf(bad, s2)!) });
  ok(opened);
  ok(E.setAltText(opened, s2, E.keyOfId(xmlOf(opened, s2)!, deep(xmlOf(opened, s2)!, "p:cNvPr").find((c) => c.attrs.name === "Sounded")!.attrs.id!)!, "x"));
});

// ── namespaces through a copy ──
/** Every element and attribute name in a tree as {namespace}local: what it means, whatever it's written with. */
function meaning(x: X, scope = new Map<string, string>()): string[] {
  const sc = new Map(scope);
  for (const [k, v] of Object.entries(x.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
  const ex = (q: string, attr: boolean) => { const i = q.indexOf(":"); if (i < 0) return attr ? q : `{${sc.get("") ?? ""}}${q}`; const u = sc.get(q.slice(0, i)); if (u === undefined) throw new Error(`undeclared ${q}`); return `{${u}}${q.slice(i + 1)}`; };
  return [ex(x.tag, false), ...Object.keys(x.attrs).filter((k) => k !== "xmlns" && !k.startsWith("xmlns:")).map((k) => `@${ex(k, true)}`).sort(), ...elsOf(x).flatMap((k) => meaning(k, sc))];
}
const scopeOf = (root: X, target: X): Map<string, string> => { const path: X[] = []; const go = (e: X): boolean => { if (e === target) return true; path.push(e); for (const k of elsOf(e)) if (go(k)) return true; path.pop(); return false; }; go(root); const m = new Map<string, string>(); for (const e of path) for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) m.set(k === "xmlns" ? "" : k.slice(6), v); return m; };
/** Each prefix a slide binds means one namespace, and each namespace has one prefix. */
function oneEach(x: X) {
  const by = new Map<string, Set<string>>(), of = new Map<string, Set<string>>();
  const walk = (e: X) => { for (const [k, v] of Object.entries(e.attrs)) if ((k === "xmlns" || k.startsWith("xmlns:")) && v) { const pf = k === "xmlns" ? "" : k.slice(6); by.set(pf, (by.get(pf) ?? new Set()).add(v)); of.set(v, (of.get(v) ?? new Set()).add(pf)); } elsOf(e).forEach(walk); };
  walk(x);
  for (const [pf, us] of by) assert.equal(us.size, 1, `prefix "${pf}" means ${[...us].join(" and ")}`);
  for (const [u, ps] of of) assert.equal(ps.size, 1, `${u} is written ${[...ps].join(" and ")}`);
}
/** Slide 1 with a picture whose SVG is an svgBlip written unprefixed, under the slide's default namespace (as another
 *  program may write it), and an extension of its own under x (urn:bwos:one, declared on the slide). */
function svgDeck(): { p: Pkg; part: string; key: string } {
  let p = basic();
  const part = deckInfo(p).slides[0].part, png = bytesOf(p, Object.keys(p.base).find((n) => /^ppt\/media\/.*\.(png|jpe?g)$/.test(n))!)!;
  let k: string, rs: string;
  [p, k] = E.addShape(p, part, { kind: "picture", box: { x: 20, y: 20, w: 60, h: 60 }, bytes: png, ext: png[0] === 0x89 ? "png" : "jpeg" });
  p = setOverride(withParts(p, { "ppt/media/r14.svg": strToU8(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>`) }), "ppt/media/r14.svg", "image/svg+xml");
  [p, rs] = addRel(p, part, `${R}/image`, "ppt/media/r14.svg");
  const s = raw(xmlOf(p, part)!);
  s.attrs.xmlns = SVG; s.attrs["xmlns:x"] = "urn:bwos:one";
  const pic = E.find(s, k)!.el, blip = deep(pic, "a:blip")[0];
  blip.kids.push(el("a:extLst", {}, [el("a:ext", { uri: "{96DAC541-7B7A-43D3-8B79-37D633B846F1}" }, [el("svgBlip", { "r:embed": rs })])]));
  put(pic, el("p:extLst", {}, [el("p:ext", { uri: "{3C2B1A00-1111-4222-8333-944455556666}" }, [el("x:mark", { "x:n": "1" })])]), ["p:nvPicPr", "p:blipFill", "p:spPr", "p:style", "p:extLst"]);
  p = withBytes(p, { [part]: xmlText(s) });
  return { p, part, key: E.keyOfId(xmlOf(p, part)!, E.idOfKey(xmlOf(p, part)!, k)!)! };
}
const svgBlipOf = (x: X) => { let out: { e: X; scope: Map<string, string> } | null = null; const walk = (e: X, sc: Map<string, string>) => { const m = new Map(sc); for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) m.set(k === "xmlns" ? "" : k.slice(6), v); if (e.tag.endsWith("svgBlip")) out ??= { e, scope: m }; elsOf(e).forEach((c) => walk(c, m)); }; walk(x, new Map()); return out!; };

test("R14-3. an svgBlip under its slide's default namespace keeps it when its picture is pasted onto another slide and into another deck, its SVG with it", () => {
  const { p, part, key } = svgDeck();
  ok(p);
  const sx = raw(xmlOf(p, part)!), spic = E.find(sx, key)!.el, src = svgBlipOf(spic), sscope = new Map([...scopeOf(sx, spic), ...src.scope]);
  assert.equal(sscope.get(src.e.tag.includes(":") ? src.e.tag.slice(0, src.e.tag.indexOf(":")) : ""), SVG, "read in the SVG namespace it had under the slide's default");
  const clip = E.copyShapes(p, part, [key])!;
  const into = (q: Pkg, dest: string) => {
    const [r, [k]] = E.pasteShapes(q, dest, clip);
    ok(r);
    const x = raw(xmlOf(r, dest)!), pic = E.find(x, k)!.el, sb = svgBlipOf(pic), scope = new Map([...scopeOf(x, pic), ...sb.scope]);
    const pf = sb.e.tag.includes(":") ? sb.e.tag.slice(0, sb.e.tag.indexOf(":")) : "";
    assert.equal(scope.get(pf), SVG, `the pasted svgBlip is in the SVG namespace (${writeEl(pic).slice(0, 200)})`);
    const rel = relsOf(r, dest).find((rr) => rr.id === sb.e.attrs["r:embed"])!;
    assert.ok(rel.type.endsWith("/image") && /<svg/.test(new TextDecoder().decode(bytesOf(r, rel.part)!)), "naming the SVG");
    assert.equal(checkXml(writeEl(x)), null);
    oneEach(x);
    return r;
  };
  into(p, deckInfo(p).slides[1].part);
  const other = basic();
  into(other, deckInfo(other).slides[2].part);
});

test("R14-3 (class). a copy carries every binding its names use, through the prefixes its new slide gives: x meaning urn:bwos:one comes in where x means urn:bwos:two, under a prefix of its own, and nothing already there changes", () => {
  const { p, part, key } = svgDeck();
  const clip = E.copyShapes(p, part, [key])!;
  // the destination: slide 2, binding x to another namespace on its root, used by an extension of its own
  const dest = deckInfo(p).slides[1].part, s = raw(xmlOf(p, dest)!);
  s.attrs["xmlns:x"] = "urn:bwos:two";
  put(s, el("p:extLst", {}, [el("p:ext", { uri: "{3C2B1A00-1111-4222-8333-944455556667}" }, [el("x:other")])]), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]);
  const q = withBytes(p, { [dest]: xmlText(s) });
  const before = meaning(raw(xmlOf(q, dest)!));
  const [r, [k]] = E.pasteShapes(q, dest, clip);
  ok(r);
  const x = raw(xmlOf(r, dest)!);
  oneEach(x);
  assert.equal(checkXml(writeEl(x)), null);
  const pic = E.find(x, k)!.el, all = meaning(x);
  assert.ok(all.includes("{urn:bwos:one}mark") && all.includes("@{urn:bwos:one}n"), "the copy's own extension keeps its namespace");
  assert.ok(all.includes("{urn:bwos:two}other"), "the slide's own keeps its");
  const sx = raw(xmlOf(p, part)!), was = E.find(sx, key)!.el;
  assert.deepEqual(meaning(pic, scopeOf(x, pic)).filter((m) => !/\}(id|name|embed)$/.test(m)), meaning(was, scopeOf(sx, was)).filter((m) => !/\}(id|name|embed)$/.test(m)), "the picture means what it meant");
  for (const m of before) assert.ok(all.includes(m), `the slide still has ${m}`);
});
