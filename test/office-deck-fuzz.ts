// The random edit-sequence test's engine (test/office-deck-fuzz.test.ts runs it). Random edit sequences over the
// PowerPoint editor's own edits: the E.* functions the editor calls (and its chart edits, C.*), in the order a person
// might, from each of the deck fixtures (PowerPoint's own and the generated ones), opened as the editor opens them, plain
// and with the awkward things added: a placeholder whose xfrm holds only a turn and a flip, one written in
// mc:AlternateContent, native ink (p:contentPart with its fallback picture), an animated group, chains of animations (an
// "after previous" and a "with previous" effect, one that waits on another's end, a trigger: clicking a shape plays
// another's; the "with previous" one plays a sound, under rId77, an id every other slide has for a link, and also
// starts on a click of another shape), fields, an equation, an empty box, notes with an equation and a field, comments
// (a thread with a reply, its words with a bold word and a line break; one resolved on a shape; one on a shape since
// deleted, its id above every shape's; rich's first slide has an older-form one too), an extension in namespaces
// nobody knows, SmartArt (its data naming its saved drawing by the slide's relationship), two tables whose cells each
// hold words of their own (one with a16 row and column ids), and a title with its own p:style (font, fill and line from
// the theme) on a layout whose placeholders have list styles at every level in theme colours, and whose title has a
// picture fill under an id the slide uses for the title's link. Seeded, so a failure replays:
//   DECK_FUZZ_SEED=<seed>  that one sequence, every step printed
//   DECK_FUZZ=<n>          n sequences (the suite runs DEFAULT_RUNS; set more for a long run)
//   DECK_FUZZ_OUT=<dir>    each sequence's last deck written there (for office-check); with DECK_FUZZ_SEED, the deck
//                          after every step too
// Besides the edits, a menu or a waiting operation can be opened (a slide's menu, a table cell's, a shape's) and fire
// steps later, after undo, redo or other edits, through the same rules the editor holds them by (pending.ts).
// After every step:
//  - the save check passes (well-formed parts, r:ids, every shape and time node an animation names there, shape ids
//    unique across every form, each shape's forms agreeing on its id, shapes holding what the schema lets them);
//  - shape ids are unique on every slide (every form counted), sections hold every slide once;
//  - every shape has a place, and the place the editor reads is the one its xfrm says (turn and flips too);
//  - every form of a shape keeps where it sits against the form drawn (they move as one);
//  - nothing the step didn't delete is gone, nothing's words, fields or equations changed that the step didn't change,
//    and no shape that's still there lost an animation (an inventory of each kept alongside); a pasted or duplicated
//    copy has its original's animations, as PowerPoint's own copy and paste gives them (animations survive);
//  - a pasted or duplicated shape looks exactly as it did (on a slide of the same master; a placeholder that lets go of
//    its p:ph too, and a picture, clip or SmartArt by its parts' bytes: the copy owns parts of its own);
//  - every comment a step didn't touch is as it was (steps add comments on the slide or a shape, reply, edit one's own,
//    resolve / reopen and delete), and a slide's comments go with it; words added to a comment leave its line breaks
//    and the look of every run not typed in as they were;
//  - a new shape never takes an id something on its slide still names (a comment's anchor, an animation's or a
//    connector's), read here on its own: the deck is also saved and opened again among the steps, so the ids given out
//    while it was open are forgotten;
//  - every relationship a copy names (its shapes', its animations') is held with the part it belongs to, and every
//    sound an animation plays is a sound (an effect pasted with its sound's id as it was would name another slide's
//    link);
//  - typing in a table cell follows its cell (by the table's id and the cell's row and column ids, or its numbers while
//    the table keeps its size), or ends: after every step the cell it's in holds the words it started in;
//  - a chart a step changed (its data, its kind, its title, axis titles, legend or labels, or one put in) reads back
//    as it was told to (chart-edit.ts chartInfo), and every reference in it names cells of its workbook that hold
//    what its cache says;
//  - the deck before the step is exactly as it was (so undo is exact), and undo and redo give back exactly that deck.
// Every few steps and at the end, the saved file opens again into the same slides and notes. Each awkward deck also has
// a twin written with other prefixes (r as rel, a as d, p as x or the default namespace…, or every prefix where another
// namespace would want it: p and a swapped, the two namespaces nobody knows as r and ns-r on one element): it means
// what its original means, part by part, and a sequence on it runs again on the deck as written with the usual
// prefixes, every step leaving parts that mean exactly the same (every name by its namespace).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { strFromU8, strToU8, unzipSync } from "fflate";
import { addRel, bytesOf, edit, names, openPkg, relsName, relsOf, savePkg, setOverride, withParts, xmlOf, type Pkg } from "../src/office/deck/pptx/pkg.ts";
import { deckInfo, notesText, slideModel, type Shape } from "../src/office/deck/pptx/model.ts";
import * as E from "../src/office/deck/pptx/edit.ts";
import * as F from "../src/office/deck/pptx/find.ts";
import * as Cm from "../src/office/deck/pptx/comments.ts";
import * as H from "../src/office/deck/pptx/helper.ts";
import * as C from "../src/office/deck/pptx/chart-edit.ts";
import { readPackage } from "../src/office/sheet/xlsx-read.ts";
import { getCell } from "../src/office/sheet/model.ts";
import { cellNow, holdCell, slideNow, stale, type CellHeld } from "../src/office/deck/pptx/pending.ts";
import { formatParas, formatRuns, lookAt, readParas, type EPara } from "../src/office/deck/pptx/text.ts";
import { checkedSave, saveProblem, shapeProblems } from "../src/office/deck/pptx/check.ts";
import { at, deep, el, elsOf, every, first, isX, parse, parseAsWritten, put, textIn, write, writeAlone, writeEl, type X } from "../src/office/deck/pptx/xml.ts";
/** A tree as its text would read, declarations and all: what the writer declares for it, read back as written (the
 *  walks below follow the declarations, so they check the writer's, never the program's own table). */
const declared = (x: X): X => parseAsWritten(writeAlone(x));

const FIX = new URL("./fixtures/office/deck/", import.meta.url);
const A = "http://schemas.openxmlformats.org/drawingml/2006/main", P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const frag = (xml: string) => { const x = parse(xml); for (const k of Object.keys(x.attrs)) if (k.startsWith("xmlns")) delete x.attrs[k]; return x; };
const on = (v: string | undefined) => v === "1" || v === "true";

// ── a seeded random source (mulberry32) ──
const rand = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
type Rng = () => number;
const int = (r: Rng, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
const pick = <T,>(r: Rng, xs: readonly T[]): T | undefined => (xs.length ? xs[Math.floor(r() * xs.length)] : undefined);

// ── shapes: their forms, ids and places ──
const SHAPES = /^(p:(sp|grpSp|graphicFrame|cxnSp|pic|contentPart)|mc:AlternateContent)$/;
const shapeEls = (tree: X): X[] => elsOf(tree).filter((k) => SHAPES.test(k.tag));
/** The form drawn (model.ts): the Fallback's for one in mc:AlternateContent. */
const drawn = (e: X): X => (e.tag === "mc:AlternateContent" ? elsOf(first(e, "mc:Fallback"))[0] ?? elsOf(first(e, "mc:Choice"))[0] : e);
const idOf = (e: X) => E.shapeId(e);
/** Every shape on a slide (inside groups too, in the form drawn) with its slide-wide ref. */
function shapesOf(p: Pkg, part: string): { ref: string; e: X }[] {
  const out: { ref: string; e: X }[] = [];
  const walk = (tree: X) => { for (const e of shapeEls(tree)) { out.push({ ref: `${part}#${idOf(e)}`, e }); if (drawn(e).tag === "p:grpSp") walk(drawn(e)); } };
  const x = xmlOf(p, part);
  if (x) walk(E.treeOf(x));
  return out;
}
/** A form's own xfrm (the element the editor writes its place into). */
const xfOf = (one: X) => (one.tag === "p:graphicFrame" ? first(one, "p:xfrm") : one.tag === "p:contentPart" ? first(one, "p14:xfrm") : at(first(one, one.tag === "p:grpSp" ? "p:grpSpPr" : "p:spPr"), "a:xfrm"));
// as PowerPoint reads an xfrm: a:off or a:ext missing is 0 there (model.ts placeOf)
const boxOf = (one: X) => { const xf = xfOf(one), o = first(xf, "a:off"), x = first(xf, "a:ext"); return xf ? { x: +(o?.attrs.x ?? 0) / 12700, y: +(o?.attrs.y ?? 0) / 12700, w: +(x?.attrs.cx ?? 0) / 12700, h: +(x?.attrs.cy ?? 0) / 12700 } : null; };

// ── what's on a deck: every shape by slide and id, its kind, words, fields and equations ──
const KIND: Record<string, string> = { "p:sp": "sp", "p:cxnSp": "cxn", "p:pic": "pic", "p:grpSp": "grp", "p:contentPart": "ink" };
function kindOf(one: X): string {
  if (one.tag !== "p:graphicFrame") return KIND[one.tag] ?? one.tag;
  const uri = deep(one, "a:graphicData")[0]?.attrs.uri ?? "";
  return /table/.test(uri) ? "tbl" : /chart/.test(uri) ? "chart" : /diagram/.test(uri) ? "dgm" : "frame";
}
/** The words a shape shows (paragraphs joined with ¶), with how many fields and kept pieces (equations) it holds. */
function wordsOf(one: X): string {
  if (one.tag === "p:grpSp") return "";
  const bodies = one.tag === "p:graphicFrame" ? deep(one, "a:txBody") : deep(one, "p:txBody").slice(0, 1);
  let fld = 0, eq = 0;
  const text = bodies.map((b) => readParas(b).map((p) => p.runs.map((r) => { if (r.fld) fld++; if (r.raw) { eq++; return ""; } return r.br ? "↵" : r.text; }).join("")).join("¶")).join("‖");
  return `${text}|f${fld}|e${eq}`;
}
const sigOf = (e: X) => { const one = E.formsOf(e)[0]; return `${kindOf(one)}|${wordsOf(one)}`; };
// what's worked out from one slide's tree is kept with that tree (a slide nothing changed is the same object)
const perSlide = <T,>(fn: (p: Pkg, part: string, x: X) => T) => { const memo = new WeakMap<X, Map<string, T>>(); return (p: Pkg, part: string): T => { const x = xmlOf(p, part)!; let m = memo.get(x); if (!m) memo.set(x, (m = new Map())); if (!m.has(part)) m.set(part, fn(p, part, x)); return m.get(part)!; }; };
const slideInventory = perSlide((p, part) => shapesOf(p, part).map(({ ref, e }) => [ref, sigOf(e)] as const));
/** Every shape on every slide: `${slide part}#${id}` → signature. */
function inventory(p: Pkg): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of deckInfo(p).slides) for (const [ref, sig] of slideInventory(p, s.part)) out.set(ref, sig);
  return out;
}
/** The signatures of shapes as copied (for a paste or a duplicate: the copies must be what was copied). */
const sigsIn = (els: X[]): string[] => els.flatMap((e) => [sigOf(e), ...(drawn(e).tag === "p:grpSp" ? sigsIn(shapeEls(drawn(e))) : [])]).sort();
/** How many animation effects (preset effects) animate each shape: `${slide part}#${id}` → count (what an effect waits
 *  on, a condition's target, isn't what it animates). */
const slideAnimations = perSlide((_p, part, x) => {
  const out: string[] = [];
  for (const fx of deep(first(x, "p:timing"), "p:par").filter((par) => first(par, "p:cTn")?.attrs.presetClass !== undefined)) for (const id of new Set(E.animatedTargets(fx).map((t) => t.attrs.spid))) out.push(`${part}#${id}`);
  return out;
});
function animations(p: Pkg): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of deckInfo(p).slides) for (const ref of slideAnimations(p, s.part)) out.set(ref, (out.get(ref) ?? 0) + 1);
  return out;
}
/** Where each form of each shape written in mc:AlternateContent sits against its drawn form (its offset and size as
 *  fractions of the drawn one): they move as one, so this never changes. */
const slideRelations = perSlide((p, part) => shapesOf(p, part).flatMap(({ ref, e }) => {
  if (e.tag !== "mc:AlternateContent") return [];
  const d = boxOf(drawn(e));
  if (!d || d.w < 1 || d.h < 1) return [];
  return [[ref, E.formsOf(e).map(boxOf).map((b) => (b ? [(b.x - d.x) / d.w, (b.y - d.y) / d.h, b.w / d.w, b.h / d.h].map((v) => v.toFixed(3)).join(",") : "-")).join(" ")] as const];
}));
function formRelations(p: Pkg): Map<string, string> {
  return new Map(deckInfo(p).slides.flatMap((s) => slideRelations(p, s.part)));
}

// ── the deck before a step stays exactly as it was: every tree of every deck is frozen once made (an edit that changed
// one in place, instead of its own copy, throws), and now and then compared as text too ──
const frozen = new WeakSet<object>();
function freeze(x: X) { if (frozen.has(x)) return; frozen.add(x); Object.freeze(x.attrs); for (const k of x.kids) if (isX(k)) freeze(k); Object.freeze(x.kids); Object.freeze(x); }
function freezeAll(p: Pkg) { for (const n of names(p)) if (/\.(xml|rels)$/.test(n)) { const x = xmlOf(p, n); if (x) freeze(x); } Object.freeze(p.over); }
const SNAP = /^(ppt\/(slides|notesSlides|slideLayouts|notesMasters|ink|charts|embeddings)\/|ppt\/presentation\.xml|\[Content_Types\]\.xml|ppt\/_rels\/)/;
const snapshot = (p: Pkg) => names(p).filter((n) => SNAP.test(n)).sort().map((n) => { const x = /\.(xml|rels)$/.test(n) ? xmlOf(p, n) : undefined, b = x ? null : bytesOf(p, n); return `${n}\n${x ? writeEl(x) : b ? createHash("sha1").update(b).digest("hex") : "-"}`; }).join("\n\n");

// ── the invariants ──
const slideShapes = perSlide((p, part) => shapeProblems(p, part));
/** The sounds a slide's animations play that aren't sounds (p:sndTgt r:embed naming a relationship that isn't audio, or
 *  audio that isn't there): a copied effect's relationship ids are made again on the slide it lands on. */
/** The pictures on a slide with an SVG (their ids), and every svgBlip that isn't one: read by its namespace, whatever
 *  prefix or default it's written under (a copy carries the default namespace it inherited), naming an image of the
 *  slide's that's there. */
const SVG_NS = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";
const slideSvgs = perSlide((p, part, x0) => {
  const x = declared(x0), ids = new Set<string>(), problems: string[] = [];
  const walk = (e: X, scope: Map<string, string>, pic: string | null) => {
    const sc = new Map(scope);
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
    const i = e.tag.indexOf(":"), local = e.tag.slice(i + 1), ns = sc.get(i > 0 ? e.tag.slice(0, i) : "") ?? "";
    const here = e.tag === "p:pic" ? E.shapeId(e) ?? null : pic;
    if (local === "svgBlip") {
      const rid = Object.entries(e.attrs).find(([k]) => k.endsWith(":embed") && sc.get(k.slice(0, k.indexOf(":"))) === R)?.[1];
      const rel = relsOf(p, part).find((rr) => rr.id === rid);
      if (ns !== SVG_NS) problems.push(`an svgBlip in ${ns || "no namespace"}`);
      else if (!rel || !rel.type.endsWith("/image") || !bytesOf(p, rel.part)) problems.push(`an svgBlip naming ${rid} (${rel ? rel.type : "nothing"})`);
      else if (here) ids.add(here);
    }
    for (const k of elsOf(e)) walk(k, sc, here);
  };
  walk(x, new Map(), null);
  return { ids, problems };
});
/** Attributes named "own" and "inherited" in a namespace on a slide: each must be in its own (the slide's and the
 *  layout's x9 in the awkward decks), whatever prefix it's written under. */
const slideOwnAttrs = perSlide((p, part, x0) => {
  const x = declared(x0), problems: string[] = [];
  const walk = (e: X, scope: Map<string, string>) => {
    const sc = new Map(scope);
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
    const WANT: Record<string, string> = { own: "urn:bwos-fuzz:slide", inherited: "urn:bwos-fuzz:layout", vflag: "urn:bwos-fuzz:v", other: "urn:bwos-fuzz:layout-v" };
    for (const k of Object.keys(e.attrs)) { const i = k.indexOf(":"), local = k.slice(i + 1); if (i > 0 && !k.startsWith("xmlns") && WANT[local]) { const got = sc.get(k.slice(0, i)); if (got !== WANT[local]) problems.push(`${local} in ${got ?? "nothing"}`); } }
    // the vendor's element in its own namespace; every prefix an mc:Ignorable names declared, the ignorable v among them
    const ti = e.tag.indexOf(":");
    if (e.tag.slice(ti + 1) === "settings" && (sc.get(ti > 0 ? e.tag.slice(0, ti) : "") ?? "") !== "urn:bwos-fuzz:vendor") problems.push(`settings in ${sc.get(ti > 0 ? e.tag.slice(0, ti) : "") || "no namespace"}`);
    const ign = Object.entries(e.attrs).find(([k]) => k.endsWith(":Ignorable") && sc.get(k.slice(0, k.indexOf(":"))) === "http://schemas.openxmlformats.org/markup-compatibility/2006");
    if (ign) for (const t of ign[1].split(/\s+/).filter(Boolean)) if (!sc.has(t)) problems.push(`mc:Ignorable names ${t}, never declared`);
    const fl = Object.keys(e.attrs).find((k) => k.endsWith(":vflag") && sc.get(k.slice(0, k.indexOf(":"))) === "urn:bwos-fuzz:v");
    if (fl && !(ign?.[1] ?? "").split(/\s+/).includes(fl.slice(0, fl.indexOf(":")))) problems.push(`v's vflag under ${fl.slice(0, fl.indexOf(":"))}, which mc:Ignorable doesn't list (${ign?.[1] ?? "none"})`);
    for (const k of elsOf(e)) walk(k, sc);
  };
  walk(x, new Map());
  return problems;
});
const slideSounds = perSlide((p, part, x) => deep(first(x, "p:timing"), "p:sndTgt").flatMap((t) => { const r = relsOf(p, part).find((rr) => rr.id === t.attrs["r:embed"]); return r && r.type.endsWith("/audio") && bytesOf(p, r.part) ? [] : [`${t.attrs["r:embed"]} → ${r ? `${r.type} ${r.target}` : "nothing"}`]; }));
const placesChecked = new WeakMap<X, unknown[]>(); // slide tree → the trees its places were read with
function invariants(p: Pkg, why: string, since?: Pkg) {
  const problem = saveProblem(p, since);
  assert.equal(problem, null, `${why}: the save check: ${problem}`);
  const info = deckInfo(p);
  const sldIds = every(first(xmlOf(p, "ppt/presentation.xml")!, "p:sldIdLst"), "p:sldId").map((s) => s.attrs.id);
  // sections: when there are any, every slide in exactly one, and nothing else in them
  const secIds = deep(xmlOf(p, "ppt/presentation.xml")!, "p14:sldId").map((s) => s.attrs.id);
  if (deep(xmlOf(p, "ppt/presentation.xml")!, "p14:section").length) assert.deepEqual([...secIds].sort(), [...sldIds].sort(), `${why}: the sections hold every slide once`);
  info.slides.forEach((s, i) => {
    // ids: one per shape, every form of it the same, none shared (the check's own walk, over every form)
    assert.deepEqual(slideShapes(p, s.part), [], `${why}: the shapes on ${s.part}`);
    assert.deepEqual(slideSounds(p, s.part), [], `${why}: the sounds ${s.part}'s animations play are sounds`);
    assert.deepEqual(slideSvgs(p, s.part).problems, [], `${why}: every SVG on ${s.part} is one, in its own namespace`);
    assert.deepEqual(slideOwnAttrs(p, s.part), [], `${why}: every attribute on ${s.part} keeps its own namespace`);
    const ids = slideInventory(p, s.part).map(([ref]) => ref);
    assert.equal(new Set(ids).size, ids.length, `${why}: shape ids on ${s.part} are unique (${ids.join(",")})`);
    const x = xmlOf(p, s.part)!;
    // the places: read again only when the slide, its layout or master, or the table styles changed
    const ts = relsOf(p, "ppt/presentation.xml").find((r) => r.type.endsWith("/tableStyles")), deps = [s.layout ? xmlOf(p, s.layout) : null, ts ? xmlOf(p, ts.part) : null, s.part];
    const was = placesChecked.get(x);
    if (was && was.every((d, k) => d === deps[k])) return;
    placesChecked.set(x, deps);
    // (a place may have no size: an xfrm with only a turn is at the origin, as PowerPoint reads it)
    const placed = (sh: Shape) => { const b = sh.xfrm; assert.ok([b.x, b.y, b.w, b.h, b.rot].every(Number.isFinite) && b.w >= 0 && b.h >= 0, `${why}: ${s.part} shape ${sh.key} (${sh.kind}) has a place (${JSON.stringify(b)})`); if (sh.kind === "grp") sh.kids.forEach(placed); };
    for (const sh of slideModel(p, i, true).shapes) {
      if (sh.layer !== 2) continue;
      placed(sh);
      // the place the editor reads is the one the file says: its own turn and flips (an xfrm with only those too)
      const f = E.find(x, sh.key), xf = f && xfOf(drawn(f.el));
      if (!xf) continue;
      const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
      assert.ok(near(sh.xfrm.rot, Number(xf.attrs.rot ?? 0) / 60000) && sh.xfrm.flipH === on(xf.attrs.flipH) && sh.xfrm.flipV === on(xf.attrs.flipV), `${why}: ${s.part} shape ${sh.key} reads as turned ${sh.xfrm.rot} ${sh.xfrm.flipH ? "flipped" : ""} where its xfrm says ${JSON.stringify(xf.attrs)}`);
      const b = boxOf(drawn(f.el));
      // (a table's rows grow to fit their words, as PowerPoint draws them: it's at least as tall as its frame says)
      if (b) assert.ok(near(b.x, sh.xfrm.x) && near(b.y, sh.xfrm.y) && near(b.w, sh.xfrm.w) && (sh.kind === "table" ? sh.xfrm.h >= b.h - 1e-6 : near(b.h, sh.xfrm.h)), `${why}: ${s.part} shape ${sh.key} reads at ${JSON.stringify(sh.xfrm)} where its xfrm says ${JSON.stringify(b)}`);
    }
  });
}
/** What a save writes for each part a step changed reads back into the same slides and notes: those parts written
 *  out as the save writes them (bytesOf) and read again as opening does (the rest of the file is as it was). */
function readsBack(before: Pkg, p: Pkg, why: string) {
  const changed = Object.keys(p.over).filter((n) => before.over[n] !== p.over[n] && /\.(xml|rels)$/.test(n) && p.over[n]);
  if (!changed.length) return;
  const q: Pkg = { base: p.base, over: { ...p.over, ...Object.fromEntries(changed.map((n) => [n, bytesOf(p, n)!])) } }; // read as opening reads them
  const a = deckInfo(p);
  assert.deepEqual(deckInfo(q).slides.map((s) => [s.part, s.hidden, s.layout]), a.slides.map((s) => [s.part, s.hidden, s.layout]), `${why}: the same slides, written and read again`);
  a.slides.forEach((s, i) => {
    if (!changed.some((n) => n === s.part || n === s.layout || n === "ppt/presentation.xml" || /tableStyles|notesSlide/.test(n)) && !relsOf(p, s.part).some((r) => changed.includes(r.part))) return;
    assert.equal(JSON.stringify(slideModel(q, i, true)), JSON.stringify(slideModel(p, i, true)), `${why}: slide ${i + 1} reads the same written and read again`);
    assert.equal(notesText(q, s.part), notesText(p, s.part), `${why}: slide ${i + 1}'s notes read the same written and read again`);
  });
}
/** Typing in a table cell, after a change: the cell it follows holds the words it started in, or the typing ended (the
 *  editor's layout effect lets go of a target retarget no longer finds, so an ended typing stays ended). */
function typingHolds(s: St, rep: Report, why: string) {
  if (!s.typing) return;
  const t = E.retarget(s.p, s.typing.t.part, s.typing.t);
  if (!t) { s.typing = null; rep.typingEnded++; return; }
  const words = textsOf(E.shapeParas(s.p, t.part, t.key, t.cell));
  assert.ok(words === s.typing.marker || words.startsWith(`${s.typing.marker} `), `${why}: typing in ${s.typing.marker} follows its cell, never into another (it's in ${t.cell}, which reads "${words}")`);
}
// ── comments: every one in the deck, by id, with its slide, author, words, state, anchor and replies ──
const WHO = ["Ada Quill", "Sam Rivera"], WHEN = new Date("2026-10-12T15:04:05.678Z"); // (a fixed time: twins write the same)
function commentInventory(p: Pkg): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of deckInfo(p).slides) for (const c of Cm.slideComments(p, s.part)) out.set(c.id.replace(/^legacy:[^#]*#/, `legacy:${s.part}#`), `${s.part}|${c.kind}|${c.author}|${c.text}|${c.done}|${c.shape}|${c.replies.map((r) => `${r.id}:${r.author}:${r.text}`).join(";")}`);
  return out;
}
/** Every comment a step didn't touch is as it was; one whose slide went went with it; new ones only from a step that adds. */
function commentsHold(before: Map<string, string>, after: Map<string, string>, p: Pkg, fx: Fx, why: string) {
  const slides = new Set(deckInfo(p).slides.map((s) => s.part));
  for (const [id, sig] of before) {
    const now = after.get(id), slide = sig.split("|")[0];
    if (!slides.has(slide) || fx.cmGone?.has(id)) { assert.equal(now, undefined, `${why}: comment ${id} was to go (${sig})`); continue; }
    assert.ok(now !== undefined, `${why}: comment ${id} (${sig}) disappeared`);
    if (!fx.cmChanged?.has(id)) assert.equal(now, sig, `${why}: comment ${id} changed`);
  }
  const fresh = [...after.keys()].filter((id) => !before.has(id));
  if (!fx.cmNew) assert.deepEqual(fresh, [], `${why}: no new comments`);
}
/** The saved file opens again into the same slides, notes and sections. */
function reopens(p: Pkg, why: string) {
  const q = openPkg(checkedSave(p)), a = deckInfo(p), b = deckInfo(q);
  assert.deepEqual(b.slides.map((s) => [s.part, s.hidden, s.layout]), a.slides.map((s) => [s.part, s.hidden, s.layout]), `${why}: the same slides after saving`);
  assert.deepEqual([...b.sections], [...a.sections], `${why}: the same sections`);
  a.slides.forEach((s, i) => {
    assert.equal(JSON.stringify(slideModel(q, i, true)), JSON.stringify(slideModel(p, i, true)), `${why}: slide ${i + 1} reads the same after saving`);
    assert.equal(notesText(q, s.part), notesText(p, s.part), `${why}: slide ${i + 1}'s notes read the same after saving`);
  });
  assert.deepEqual([...commentInventory(q)], [...commentInventory(p)], `${why}: the same comments after saving`);
}

// ── what a step may do ──
type Fx = { gone?: Set<string>; retext?: Set<string> | "any"; rekind?: Set<string>; news?: boolean; expect?: Map<string, string>; copies?: { part: string; sigs: string[] }; notes?: { part: string; text: string }; noHits?: string; slideCopy?: [string, string]; looks?: { part: string; keys: string[]; looks: (string | null)[]; unlinked: number }; animNew?: Map<string, number>; cmNew?: boolean; cmChanged?: Set<string>; cmGone?: Set<string>; after?: (p: Pkg, why: string) => void };
function inventoryHolds(before: Map<string, string>, after: Map<string, string>, fx: Fx, why: string) {
  for (const [ref, sig] of before) {
    if (fx.gone?.has(ref)) { assert.ok(!after.has(ref), `${why}: ${ref} was to go`); continue; }
    const now = after.get(ref);
    assert.ok(now !== undefined, `${why}: ${ref} (${sig}) disappeared`);
    const [k0] = sig.split("|"), [k1] = now!.split("|");
    if (!fx.rekind?.has(ref)) assert.equal(k1, k0, `${why}: ${ref} changed kind`);
    if (fx.expect?.has(ref)) assert.equal(now, fx.expect.get(ref), `${why}: ${ref} reads as typed`);
    else if (fx.retext !== "any" && !fx.retext?.has(ref) && !fx.rekind?.has(ref)) assert.equal(now, sig, `${why}: ${ref}'s words, fields or equations changed`);
  }
  const fresh = [...after].filter(([ref]) => !before.has(ref));
  if (!fx.news) assert.deepEqual(fresh, [], `${why}: nothing new`);
  if (fx.copies) assert.deepEqual(fresh.filter(([ref]) => ref.startsWith(fx.copies!.part + "#")).map(([, s]) => s).sort(), fx.copies.sigs, `${why}: the copies are what was copied`);
  if (fx.slideCopy) {
    const of = (part: string) => [...after].filter(([ref]) => ref.startsWith(part + "#")).map(([ref, s]) => `${ref.slice(part.length)}=${s}`).sort();
    assert.deepEqual(of(fx.slideCopy[1]), of(fx.slideCopy[0]), `${why}: the duplicated slide holds what its original holds`);
  }
}
/** The ids something on a slide names that no shape on it has (an animation's or a build's spid, anywhere; a connector's
 *  ends; a comment's anchor): read here on its own, not through the editor's allocator. */
function namesWithoutShapes(p: Pkg, part: string): Set<string> {
  const x = xmlOf(p, part)!, named = new Set<string>();
  const walk = (e: X) => { for (const [k, v] of Object.entries(e.attrs)) if (k === "spid" || k.endsWith(":spid")) named.add(v); if (e.tag === "a:stCxn" || e.tag === "a:endCxn") named.add(e.attrs.id ?? ""); elsOf(e).forEach(walk); };
  walk(x);
  for (const c of Cm.slideComments(p, part)) if (c.shape) named.add(c.shape);
  for (const { ref } of shapesOf(p, part)) named.delete(ref.slice(part.length + 1));
  return named;
}
/** A new shape never takes an id something on its slide still names (a comment would take the newcomer for the shape
 *  it was on, an animation or a connector the same). Counts the steps where that could have happened: a name above
 *  every shape's id, so the next id would have been it. */
function idsKept(before: Pkg, inv0: Map<string, string>, inv1: Map<string, string>, rep: Report, why: string) {
  const parts = new Set(deckInfo(before).slides.map((x) => x.part));
  const fresh = [...inv1.keys()].filter((ref) => !inv0.has(ref) && parts.has(ref.slice(0, ref.indexOf("#"))));
  const byPart = new Map<string, Set<string>>();
  for (const ref of fresh) {
    const part = ref.slice(0, ref.indexOf("#")), id = ref.slice(part.length + 1);
    if (!byPart.has(part)) {
      const names = namesWithoutShapes(before, part), max = Math.max(0, ...shapesOf(before, part).map(({ ref: r }) => Number(r.slice(part.length + 1)) || 0));
      if ([...names].some((n) => Number(n) > max)) rep.idsKept++;
      byPart.set(part, names);
    }
    assert.ok(!byPart.get(part)!.has(id), `${why}: a new shape took the id ${id}, which ${part} still names (a comment's anchor, an animation's or a connector's)`);
  }
}
/** No shape that's still there lost or gained an animation. */
function animationsHold(before: Map<string, number>, after: Map<string, number>, inv: Map<string, string>, fx: Fx, why: string) {
  for (const [ref, n] of before) if (inv.has(ref) && !fx.gone?.has(ref)) assert.equal(after.get(ref) ?? 0, n, `${why}: ${ref}'s animations (${n} before)`);
  // a pasted or duplicated copy has the animations its original had, as PowerPoint gives them (animations survive)
  for (const [ref, n] of fx.animNew ?? []) if (!before.has(ref)) assert.equal(after.get(ref) ?? 0, n, `${why}: ${ref}, a copy, has its original's ${n} animations`);
  for (const [ref, n] of after) if (!before.has(ref) && !fx.slideCopy?.[1] && inv.has(ref) && !fx.animNew?.has(ref)) assert.fail(`${why}: ${ref} gained ${n} animations`);
}
/** The look of a shape, without what says where or which it is. */
const LOOK_SKIP = new Set(["key", "id", "name", "layer", "ph", "prompt", "geomSrc", "src", "textBox", "x", "y"]);
// (a field's words are its own: a slide number shows the slide it's on; a picture, a clip or a frame's picture is its
// part's bytes: a copy owns a part of its own, under another name)
const LOOK_PART = new Set(["part", "clip", "picture"]);
const bytesHash = (p: Pkg, n: string) => { const b = bytesOf(p, n); return b ? createHash("sha1").update(b).digest("hex").slice(0, 16) : "missing"; };
const lookOf = (p: Pkg, s: Shape | undefined) => (s ? JSON.stringify(s, (k, v) => (LOOK_SKIP.has(k) ? undefined : LOOK_PART.has(k) && typeof v === "string" ? bytesHash(p, v) : v && typeof v === "object" && v.fld ? { ...v, text: undefined } : v)) : null);

// ── the starting decks ──
// twin: the same deck as this one but for the prefixes its parts are written with (reprefixed): every step on it must
// give exactly what the same step gives on its twin
type Deck = { name: string; p: Pkg; png: Uint8Array; twin?: Deck };
const PNG = (p: Pkg) => { const n = names(p).find((x) => /^ppt\/media\/.*\.png$/.test(x)); return n ? bytesOf(p, n)! : new Uint8Array(readFileSync(new URL("tiny.jpg", FIX))); };
// an entrance fade as PowerPoint writes one; a click group; a sub-group within it
// (an effect's sound as PowerPoint writes one: in its p:subTnLst, a node with no id started by the effect's own and
// stopped with the slide's audio, the sound under a relationship of the slide)
const SOUND = (id: number, rid: string) => `<p:subTnLst><p:audio><p:cMediaNode><p:cTn display="0" masterRel="sameClick"><p:stCondLst><p:cond evt="begin" delay="0"><p:tn val="${id}"/></p:cond></p:stCondLst><p:endCondLst><p:cond evt="onStopAudio" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:endCondLst></p:cTn><p:tgtEl><p:sndTgt r:embed="${rid}" name="chime.wav"/></p:tgtEl></p:cMediaNode></p:audio></p:subTnLst>`;
const fade = (spid: string, id: number, node: string, cond = `<p:cond delay="0"/>`, sound = "", end = "") => `<p:par><p:cTn id="${id}" presetID="10" presetClass="entr" presetSubtype="0" fill="hold" nodeType="${node}"><p:stCondLst>${cond}</p:stCondLst>${end}<p:childTnLst><p:set><p:cBhvr><p:cTn id="${id + 1}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${id + 2}" dur="500"/><p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst>${sound ? SOUND(id, sound) : ""}</p:cTn></p:par>`;
/** A short chime (16-bit PCM WAV), the sound an effect plays. */
export function chime(): Uint8Array {
  const n = 400, out = new Uint8Array(44 + n * 2), v = new DataView(out.buffer), s = (o: number, t: string) => [...t].forEach((c, i) => (out[o + i] = c.charCodeAt(0)));
  s(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(8000 * Math.sin((2 * Math.PI * 880 * i) / 8000)), true);
  return out;
}
const CHIME = chime(), SND_RID = "rId77";
const par = (id: number, conds: string, kids: string) => `<p:par><p:cTn id="${id}" fill="hold"><p:stCondLst>${conds}</p:stCondLst><p:childTnLst>${kids}</p:childTnLst></p:cTn></p:par>`;
const INKML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML"><inkml:definitions><inkml:context xml:id="ctx0"><inkml:inkSource xml:id="inkSrc0"><inkml:traceFormat><inkml:channel name="X" type="integer" max="32767" units="cm"/><inkml:channel name="Y" type="integer" max="32767" units="cm"/></inkml:traceFormat></inkml:inkSource></inkml:context><inkml:brush xml:id="br0"><inkml:brushProperty name="width" value="0.1" units="cm"/><inkml:brushProperty name="color" value="#E71224"/></inkml:brush></inkml:definitions><inkml:trace contextRef="#ctx0" brushRef="#br0">0 0, 1000 1000, 2000 400</inkml:trace></inkml:ink>`;
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram";
// a built-in Basic Process, named by uniqueId as PowerPoint names its own (its layout, quick style and colours)
const LO = "urn:microsoft.com/office/officeart/2005/8/layout/process1", QS = "urn:microsoft.com/office/officeart/2005/8/quickstyle/simple1", CS = "urn:microsoft.com/office/officeart/2005/8/colors/accent1_2";
/** SmartArt as PowerPoint writes it, on `part` at `box` (points): the frame names its data, layout, quick style and
 *  colours (r:dm, r:lo, r:qs, r:cs); the data (ECMA-376 Part 1 §21.4: the document point, two nodes with their
 *  transitions, their connections) names its saved drawing by an id of the SLIDE's relationships
 *  (dsp:dataModelExt/@relId, [MS-ODRAWXML]); `rid` that id when it's to be a given one (else the next free). The saved
 *  drawing: two chevrons with words (PowerPoint lays it out again from the data and its built-in layout, and draws
 *  both nodes). Its frame's id. */
export function withSmartArt(p0: Pkg, part: string, box: { x: number; y: number; w: number; h: number }, rid?: string): [Pkg, string] {
  let p = p0;
  const DSP = 'xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"', emu = (n: number) => Math.round(n * 12700);
  const chev = (id: string, x: number, words: string) => `<dsp:sp modelId="{${id}}"><dsp:nvSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvSpPr/></dsp:nvSpPr><dsp:spPr><a:xfrm><a:off x="${x}" y="0"/><a:ext cx="${emu(box.w / 2 - 4)}" cy="${emu(box.h)}"/></a:xfrm><a:prstGeom prst="chevron"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></dsp:spPr><dsp:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1400"/><a:t>${words}</a:t></a:r></a:p></dsp:txBody></dsp:sp>`;
  const n = names(p).filter((x) => /^ppt\/diagrams\/data\d+\.xml$/.test(x)).length + 1, at = (k: string) => `ppt/diagrams/${k}${n}.xml`;
  p = setOverride(withParts(p, { [at("drawing")]: parse(`<dsp:drawing ${DSP}><dsp:spTree><dsp:nvGrpSpPr><dsp:cNvPr id="0" name=""/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr><dsp:grpSpPr/>${chev("A", 0, "Plan")}${chev("B", emu(box.w / 2), "Build")}</dsp:spTree></dsp:drawing>`) }), at("drawing"), "application/vnd.ms-office.drawingml.diagramDrawing+xml");
  let dr: string;
  if (rid) { p = edit(p, relsName(part), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="${rid}" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="../diagrams/drawing${n}.xml"/>`)); }); dr = rid; }
  else [p, dr] = addRel(p, part, "http://schemas.microsoft.com/office/2007/relationships/diagramDrawing", at("drawing"));
  const t = (w: string) => `<dgm:t><a:bodyPr/><a:lstStyle/><a:p>${w ? `<a:r><a:rPr lang="en-US"/><a:t>${w}</a:t></a:r>` : `<a:endParaRPr lang="en-US"/>`}</a:p></dgm:t>`, G = (k: number) => `{8E4C2A10-0000-4000-8000-${String(k).padStart(12, "0")}}`;
  const pts = `<dgm:pt modelId="${G(1)}" type="doc"><dgm:prSet loTypeId="${LO}" loCatId="process" qsTypeId="${QS}" qsCatId="simple" csTypeId="${CS}" csCatId="accent1" phldr="0"/><dgm:spPr/>${t("")}</dgm:pt>`
    + ([["Plan", 2], ["Build", 5]] as const).map(([w, k]) => `<dgm:pt modelId="${G(k)}"><dgm:prSet phldrT="[Text]"/><dgm:spPr/>${t(w)}</dgm:pt><dgm:pt modelId="${G(k + 1)}" type="parTrans" cxnId="${G(k + 10)}"><dgm:prSet/><dgm:spPr/>${t("")}</dgm:pt><dgm:pt modelId="${G(k + 2)}" type="sibTrans" cxnId="${G(k + 10)}"><dgm:prSet/><dgm:spPr/>${t("")}</dgm:pt>`).join("");
  const cxns = [[2, 0], [5, 1]].map(([k, o]) => `<dgm:cxn modelId="${G(k + 10)}" srcId="${G(1)}" destId="${G(k)}" srcOrd="${o}" destOrd="0" parTransId="${G(k + 1)}" sibTransId="${G(k + 2)}"/>`).join("");
  const DIAG = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagram", CT = "application/vnd.openxmlformats-officedocument.drawingml.diagram";
  const own: [string, string, string, string][] = [
    ["data", `<dgm:dataModel xmlns:dgm="${DGM}" xmlns:a="${A}"><dgm:ptLst>${pts}</dgm:ptLst><dgm:cxnLst>${cxns}</dgm:cxnLst><dgm:bg/><dgm:whole/><dgm:extLst><a:ext uri="http://schemas.microsoft.com/office/drawing/2008/diagram"><dsp:dataModelExt xmlns:dsp="http://schemas.microsoft.com/office/drawing/2008/diagram" relId="${dr}" minVer="http://schemas.openxmlformats.org/drawingml/2006/diagram"/></a:ext></dgm:extLst></dgm:dataModel>`, `${CT}Data+xml`, `${DIAG}Data`],
    ["layout", `<dgm:layoutDef xmlns:dgm="${DGM}" xmlns:a="${A}" uniqueId="${LO}"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="process" pri="1000"/></dgm:catLst><dgm:layoutNode name="Name0"/></dgm:layoutDef>`, `${CT}Layout+xml`, `${DIAG}Layout`],
    ["quickStyle", `<dgm:styleDef xmlns:dgm="${DGM}" xmlns:a="${A}" uniqueId="${QS}"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="simple" pri="10100"/></dgm:catLst><dgm:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></dgm:scene3d><dgm:styleLbl name="node1"><dgm:scene3d><a:camera prst="orthographicFront"/><a:lightRig rig="threePt" dir="t"/></dgm:scene3d><dgm:sp3d/><dgm:txPr/><dgm:style><a:lnRef idx="2"><a:scrgbClr r="0" g="0" b="0"/></a:lnRef><a:fillRef idx="1"><a:scrgbClr r="0" g="0" b="0"/></a:fillRef><a:effectRef idx="0"><a:scrgbClr r="0" g="0" b="0"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></dgm:style></dgm:styleLbl></dgm:styleDef>`, `${CT}Style+xml`, `${DIAG}QuickStyle`],
    ["colors", `<dgm:colorsDef xmlns:dgm="${DGM}" xmlns:a="${A}" uniqueId="${CS}"><dgm:title val=""/><dgm:desc val=""/><dgm:catLst><dgm:cat type="accent1" pri="11200"/></dgm:catLst><dgm:styleLbl name="node1"><dgm:fillClrLst meth="repeat"><a:schemeClr val="accent1"/></dgm:fillClrLst><dgm:linClrLst meth="repeat"><a:schemeClr val="lt1"/></dgm:linClrLst><dgm:effectClrLst/><dgm:txLinClrLst/><dgm:txFillClrLst meth="repeat"><a:schemeClr val="lt1"/></dgm:txFillClrLst><dgm:txEffectClrLst/></dgm:styleLbl></dgm:colorsDef>`, `${CT}Colors+xml`, `${DIAG}Colors`],
  ];
  const ids: string[] = [];
  for (const [k, xml, ct, rt] of own) { p = setOverride(withParts(p, { [at(k)]: parse(xml) }), at(k), ct); let id: string; [p, id] = addRel(p, part, rt, at(k)); ids.push(id); }
  const id = String(E.maxId(xmlOf(p, part)!) + 1);
  p = edit(p, part, (x) => { E.insertShapes(E.treeOf(x), [frag(`<p:graphicFrame xmlns:p="${P}" xmlns:a="${A}" xmlns:r="${R}"><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Diagram ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${emu(box.x)}" y="${emu(box.y)}"/><a:ext cx="${emu(box.w)}" cy="${emu(box.h)}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram"><dgm:relIds xmlns:dgm="${DGM}" r:dm="${ids[0]}" r:lo="${ids[1]}" r:qs="${ids[2]}" r:cs="${ids[3]}"/></a:graphicData></a:graphic></p:graphicFrame>`)]); });
  return [p, id];
}
const A16 = "http://schemas.microsoft.com/office/drawing/2014/main";
/** A table on `part` whose cells each hold words of their own (`Qx<t>x<row>x<col>`: no find and replace reaches them);
 *  with `ids`, its rows and columns carry a16:rowId / a16:colId as PowerPoint writes them. */
function markedTable(p0: Pkg, part: string, t: number, box: { x: number; y: number; w: number; h: number }, ids: boolean): Pkg {
  const [p, k] = E.addShape(p0, part, { kind: "table", box, rows: 3, cols: 3 });
  return edit(p, part, (x) => {
    const tbl = deep(E.find(x, k)!.el, "a:tbl")[0];
    every(tbl, "a:tr").forEach((tr, r) => {
      every(tr, "a:tc").forEach((tc, c) => { const tb = first(tc, "a:txBody")!; tb.kids = tb.kids.filter((z) => !isX(z) || z.tag !== "a:p"); tb.kids.push(frag(`<a:p xmlns:a="${A}"><a:r><a:rPr lang="en-US"/><a:t>Qx${t}x${r}x${c}</a:t></a:r></a:p>`)); });
      if (ids) tr.kids.push(frag(`<a:extLst xmlns:a="${A}"><a:ext uri="{0D108BD9-81ED-4DB2-BD59-A6C34878D82A}"><a16:rowId xmlns:a16="${A16}" val="${1000 + r}"/></a:ext></a:extLst>`));
    });
    if (ids) every(first(tbl, "a:tblGrid"), "a:gridCol").forEach((gc, c) => gc.kids.push(frag(`<a:extLst xmlns:a="${A}"><a:ext uri="{9D8B030D-6E8A-4147-A177-3AD203B41FA5}"><a16:colId xmlns:a16="${A16}" val="${2000 + c}"/></a:ext></a:extLst>`)));
  });
}
function awkward(p0: Pkg): Pkg {
  let p = p0;
  const info = deckInfo(p);
  // a title whose xfrm holds only a quarter turn and a flip (its place comes from its layout)
  for (let i = 0; i < info.slides.length; i++) {
    const t = slideModel(p, i, true).shapes.find((s) => s.layer === 2 && s.kind === "sp" && (s.ph === "title" || s.ph === "ctrTitle"));
    if (!t) continue;
    p = edit(p, info.slides[i].part, (x) => { const pr = first(E.find(x, t.key)!.el, "p:spPr"); if (!pr) return; pr.kids = pr.kids.filter((k) => !isX(k) || k.tag !== "a:xfrm"); pr.kids.unshift(el("a:xfrm", { rot: "5400000", flipH: "1" })); });
    break;
  }
  // a placeholder written in mc:AlternateContent (the first slide's second placeholder, or its first)
  {
    const s0 = slideModel(p, 0, true).shapes.filter((s) => s.layer === 2 && s.kind === "sp" && s.ph);
    const t = s0[1] ?? s0[0];
    if (t) p = edit(p, info.slides[0].part, (x) => { const f = E.find(x, t.key)!; const i = f.parent.kids.indexOf(f.el); f.parent.kids[i] = el("mc:AlternateContent", { "xmlns:mc": "http://schemas.openxmlformats.org/markup-compatibility/2006" }, [el("mc:Choice", { "xmlns:a14": "http://schemas.microsoft.com/office/drawing/2010/main", Requires: "a14" }, [JSON.parse(JSON.stringify(f.el))]), el("mc:Fallback", {}, [JSON.parse(JSON.stringify(f.el))])]); });
  }
  // on the last slide: an animated group, more animated shapes, a box with fields, one with an equation, an empty box,
  // native ink
  const last = deckInfo(p).slides.length - 1, part = deckInfo(p).slides[last].part;
  const add = (prst: string, x: number, y: number) => { let k: string; [p, k] = E.addShape(p, part, { kind: "shape", prst, box: { x, y, w: 70, h: 40 } }); return k; };
  const a = add("rect", 20, 300), b = add("ellipse", 120, 300);
  let g: string;
  [p, g] = E.groupShapes(p, part, [a, b]);
  const sid = (k: string) => E.idOfKey(xmlOf(p, part)!, k)!;
  const gid = sid(g);
  const [bb, cc, dd, tt, uu] = [add("triangle", 20, 360), add("diamond", 120, 360), add("star5", 220, 420), add("roundRect", 320, 420), add("hexagon", 420, 420)].map(sid);
  let f: string, q: string, empty: string;
  [p, f] = E.addShape(p, part, { kind: "text", box: { x: 220, y: 300, w: 200, h: 40 }, text: "x" });
  const eq = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" Requires="a14"><a14:m><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><a:rPr lang="en-US" i="1"><a:latin typeface="Cambria Math"/></a:rPr><m:t>x</m:t></m:r></m:oMath></a14:m></mc:Choice><mc:Fallback><a:r><a:rPr lang="en-US"/><a:t>x</a:t></a:r></mc:Fallback></mc:AlternateContent>`;
  [p, q] = E.addShape(p, part, { kind: "text", box: { x: 220, y: 350, w: 200, h: 40 }, text: "x" });
  [p, empty] = E.addShape(p, part, { kind: "text", box: { x: 440, y: 300, w: 120, h: 40 } });
  void empty;
  // the chime C's effect plays, under rId77 on this slide; every other slide has an rId77 too, a link elsewhere (an effect
  // pasted with its sound's id as it was would name that)
  p = setOverride(withParts(p, { "ppt/media/fuzzchime.wav": CHIME }), "ppt/media/fuzzchime.wav", "audio/wav");
  for (const sl of deckInfo(p).slides) p = edit(p, relsName(sl.part), (x) => { x.kids.push(parse(sl.part === part ? `<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="${SND_RID}" Type="${R}/audio" Target="../media/fuzzchime.wav"/>` : `<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="${SND_RID}" Type="${R}/hyperlink" Target="https://example.com/decoy" TargetMode="External"/>`)); });
  // native ink ([MS-PPTX] p:contentPart in mc:AlternateContent, a picture to fall back on, a little bigger)
  p = setOverride(withParts(p, { "ppt/ink/fuzz1.xml": strToU8(INKML) }), "ppt/ink/fuzz1.xml", "application/inkml+xml");
  let rInk: string, rPic: string;
  [p, rInk] = addRel(p, part, "http://schemas.microsoft.com/office/2011/relationships/ink", "ppt/ink/fuzz1.xml");
  const media = names(p).find((n) => /^ppt\/media\//.test(n) && /\.(png|jpe?g)$/.test(n))!;
  [p, rPic] = addRel(p, part, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", media);
  const inkId = String(E.maxId(xmlOf(p, part)!) + 1), emu = (n: number) => Math.round(n * 12700);
  const ink = `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" Requires="p14"><p:contentPart p14:bwMode="auto" r:id="${rInk}"><p14:nvContentPartPr><p14:cNvPr id="${inkId}" name="Ink ${Number(inkId) - 1}"/><p14:cNvContentPartPr/><p14:nvPr/></p14:nvContentPartPr><p14:xfrm><a:off x="${emu(560)}" y="${emu(300)}"/><a:ext cx="${emu(160)}" cy="${emu(64)}"/></p14:xfrm></p:contentPart></mc:Choice><mc:Fallback><p:pic><p:nvPicPr><p:cNvPr id="${inkId}" name="Ink ${Number(inkId) - 1}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rPic}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${emu(556)}" y="${emu(296)}"/><a:ext cx="${emu(168)}" cy="${emu(72)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic></mc:Fallback></mc:AlternateContent>`;
  p = edit(p, part, (x) => {
    E.insertShapes(E.treeOf(x), [elsOf(parse(`<w xmlns:a="${A}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="${P}">${ink}</w>`))[0]]);
    const body = (k: string, inner: string) => { const tb = deep(E.find(x, k)!.el, "p:txBody")[0]; tb.kids = tb.kids.filter((c) => !isX(c) || c.tag !== "a:p"); tb.kids.push(frag(`<a:p xmlns:a="${A}">${inner}</a:p>`)); };
    body(f, `<a:r><a:rPr lang="en-US"/><a:t>Slide </a:t></a:r><a:fld id="{4A1B2C3D-0000-4000-8000-000000000001}" type="slidenum"><a:rPr lang="en-US"/><a:t>${last + 1}</a:t></a:fld><a:r><a:rPr lang="en-US"/><a:t> on </a:t></a:r><a:fld id="{4A1B2C3D-0000-4000-8000-000000000002}" type="datetime1"><a:rPr lang="en-US"/><a:t/></a:fld>`);
    body(q, `<a:r><a:rPr lang="en-US"/><a:t>Area </a:t></a:r>${eq}<a:r><a:rPr lang="en-US"/><a:t> end</a:t></a:r>`);
    // chains: [group, then B after it, C with B] [D, also when the group's effect ends] [U, played by clicking T]; B
    // ends with its own fade (an end sync on a node of its own), D on a click of T (an end sync on another shape)
    const old = first(x, "p:timing");
    if (old) x.kids = x.kids.filter((k) => k !== old);
    // (C's effect plays a sound, and also starts on a click of T: what it waits on, not what it animates)
    const main = par(3, `<p:cond delay="indefinite"/>`, par(4, `<p:cond delay="0"/>`, fade(gid, 5, "clickEffect")) + par(8, `<p:cond delay="500"/>`, fade(bb, 9, "afterEffect", undefined, "", `<p:endSync evt="end" delay="0"><p:tn val="11"/></p:endSync>`) + fade(cc, 12, "withEffect", `<p:cond delay="0"/><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${tt}"/></p:tgtEl></p:cond>`, SND_RID)))
      + par(15, `<p:cond delay="indefinite"/>`, par(16, `<p:cond delay="0"/>`, fade(dd, 17, "clickEffect", `<p:cond delay="0"/><p:cond evt="end" delay="0"><p:tn val="5"/></p:cond>`, "", `<p:endSync evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${tt}"/></p:tgtEl></p:endSync>`)));
    const trig = `<p:seq concurrent="1" nextAc="seek"><p:cTn id="20" restart="whenNotActive" fill="hold" evtFilter="cancelBubble" nodeType="interactiveSeq"><p:stCondLst><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${tt}"/></p:tgtEl></p:cond></p:stCondLst><p:endSync evt="end" delay="0"><p:rtn val="all"/></p:endSync><p:childTnLst>${par(21, `<p:cond delay="0"/>`, par(22, `<p:cond delay="0"/>`, fade(uu, 23, "clickEffect")))}</p:childTnLst></p:cTn><p:nextCondLst><p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="${tt}"/></p:tgtEl></p:cond></p:nextCondLst></p:seq>`;
    const t = frag(`<p:timing xmlns:p="${P}" xmlns:r="${R}"><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst><p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${main}</p:childTnLst></p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>${trig}</p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${[gid, bb, cc, dd, uu].map((id) => `<p:bldP spid="${id}" grpId="0" animBg="1"/>`).join("")}</p:bldLst></p:timing>`);
    put(x, t, ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]);
  });
  // on the first slide: a picture with an SVG (an svgBlip in its blip's extension, as PowerPoint writes one) written as
  // another program may write it, unprefixed under the slide's default namespace: a copy must carry that along
  {
    const fp = deckInfo(p).slides[0].part, png = PNG(p);
    let k: string, rs: string;
    [p, k] = E.addShape(p, fp, { kind: "picture", box: { x: 600, y: 20, w: 60, h: 60 }, bytes: png, ext: png[0] === 0x89 ? "png" : "jpeg" });
    p = setOverride(withParts(p, { "ppt/media/fuzzsvg.svg": strToU8(`<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><rect width="10" height="10" fill="#E71224"/></svg>`) }), "ppt/media/fuzzsvg.svg", "image/svg+xml");
    [p, rs] = addRel(p, fp, `${R}/image`, "ppt/media/fuzzsvg.svg");
    p = edit(p, fp, (x) => { x.attrs.xmlns = SVG_NS; deep(E.find(x, k)!.el, "a:blip")[0].kids.push(el("a:extLst", {}, [el("a:ext", { uri: "{96DAC541-7B7A-43D3-8B79-37D633B846F1}" }, [el("svgBlip", { "r:embed": rs })])])); });
  }
  // notes with an equation, an empty field, a bold word mid-line and a bold date field showing its words on the first
  // slide
  p = E.setNotes(p, deckInfo(p).slides[0].part, "Notes here");
  const np = relsOf(p, deckInfo(p).slides[0].part).find((r) => r.type.endsWith("/notesSlide"))!.part;
  p = edit(p, np, (x) => { const tb = deep(x, "p:txBody").find((b) => readParas(b).some((pp) => pp.runs.some((r) => r.text === "Notes here")))!; tb.kids = tb.kids.filter((c) => !isX(c) || c.tag !== "a:p"); tb.kids.push(frag(`<a:p xmlns:a="${A}"><a:r><a:rPr lang="en-US"/><a:t>Area </a:t></a:r>${eq}</a:p>`), frag(`<a:p xmlns:a="${A}"><a:r><a:rPr lang="en-US"/><a:t>Today: </a:t></a:r><a:fld id="{4A1B2C3D-0000-4000-8000-000000000003}" type="datetime1"><a:rPr lang="en-US"/><a:t/></a:fld></a:p>`), frag(`<a:p xmlns:a="${A}"><a:r><a:rPr lang="en-US"/><a:t>Last line</a:t></a:r></a:p>`), frag(`<a:p xmlns:a="${A}"><a:r><a:rPr lang="en-US"/><a:t>Keep </a:t></a:r><a:r><a:rPr lang="en-US" b="1"/><a:t>this</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> bold</a:t></a:r></a:p>`), frag(`<a:p xmlns:a="${A}"><a:r><a:rPr lang="en-US"/><a:t>Due </a:t></a:r><a:fld id="{4A1B2C3D-0000-4000-8000-000000000004}" type="datetime1"><a:rPr lang="en-US" b="1"/><a:t>10/12/2026</a:t></a:fld><a:r><a:rPr lang="en-US"/><a:t> latest</a:t></a:r></a:p>`)); });
  // a title with its own p:style (its font, fill and line from the theme; a scheme colour on the font), on a layout whose
  // placeholders have list styles at every level in theme colours and whose title has a picture fill under an id the
  // slide uses for the title's link (the same id in two parts)
  {
    const si = Math.min(1, deckInfo(p).slides.length - 1), sl = deckInfo(p).slides[si];
    const t = slideModel(p, si, true).shapes.find((s) => s.layer === 2 && s.kind === "sp" && !s.alt && (s.ph === "title" || s.ph === "ctrTitle"));
    if (t && sl.layout) {
      const used = [...relsOf(p, sl.layout), ...relsOf(p, sl.part)].map((r) => Number(/^rId(\d+)$/.exec(r.id)?.[1] ?? 0)), rid = `rId${Math.max(0, ...used) + 40}`;
      const media = names(p).find((n) => /^ppt\/media\//.test(n) && /\.(png|jpe?g)$/.test(n));
      let svgRid = "";
      if (media) [p, svgRid] = addRel(p, sl.layout, `${R}/image`, "ppt/media/fuzzsvg.svg");
      p = edit(p, sl.layout, (x) => {
        for (const sp of deep(x, "p:sp").filter((z) => deep(z, "p:ph").length)) {
          const tb = first(sp, "p:txBody");
          if (tb) put(tb, frag(`<a:lstStyle xmlns:a="${A}">${Array.from({ length: 9 }, (_, i) => `<a:lvl${i + 1}pPr marL="${i * 228600}" algn="${["l", "ctr", "r"][i % 3]}"><a:defRPr sz="${1400 + i * 200}" b="${i % 2}"><a:solidFill><a:schemeClr val="accent${(i % 6) + 1}"><a:lumMod val="75000"/></a:schemeClr></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl${i + 1}pPr>`).join("")}</a:lstStyle>`), ["a:bodyPr", "a:lstStyle", "a:p"]);
          const ph = deep(sp, "p:ph")[0];
          if (media && (ph.attrs.type === "title" || ph.attrs.type === "ctrTitle")) {
            const pr = first(sp, "p:spPr") ?? put(sp, el("p:spPr"), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
            for (const f of elsOf(pr).filter((k) => /^a:(noFill|solidFill|gradFill|blipFill|pattFill|grpFill)$/.test(k.tag))) pr.kids.splice(pr.kids.indexOf(f), 1);
            // (its SVG an svgBlip unprefixed under the layout's default namespace: what the title inherits from it
            // stands on its own with the layout's bindings wherever the title goes)
            put(pr, frag(`<a:blipFill xmlns:a="${A}" xmlns:r="${R}"><a:blip r:embed="${rid}"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><svgBlip xmlns="${SVG_NS}" r:embed="${svgRid}"/></a:ext></a:extLst></a:blip><a:stretch><a:fillRect/></a:stretch></a:blipFill>`), E.SPPR_ORDER);
            x.attrs.xmlns = SVG_NS;
            for (const b of deep(pr, "a:blip")) for (const e of [...deep(b, "a:ext")]) for (const k of elsOf(e)) if (k.tag === "svgBlip") delete k.attrs.xmlns;
            // (and an attribute of its own on its body under x9, which the slide binds to another namespace: each keeps
            // its own when the title takes it in, round 16)
            x.attrs["xmlns:x9"] = "urn:bwos-fuzz:layout";
            // (and v, which the slide binds to a namespace its mc:Ignorable lists, here bound to another: round 17)
            x.attrs["xmlns:v"] = "urn:bwos-fuzz:layout-v";
            const tbl = first(sp, "p:txBody");
            if (tbl) { const bp = first(tbl, "a:bodyPr") ?? put(tbl, el("a:bodyPr"), ["a:bodyPr", "a:lstStyle", "a:p"]); bp.attrs["x9:inherited"] = "add"; bp.attrs["v:other"] = "2"; }
          }
        }
      });
      if (media) p = edit(p, relsName(sl.layout), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${media.split("/").pop()}"/>`)); });
      p = edit(p, relsName(sl.part), (x) => { x.kids.push(parse(`<Relationship xmlns="http://schemas.openxmlformats.org/package/2006/relationships" Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/fuzz" TargetMode="External"/>`)); });
      p = edit(p, sl.part, (x) => {
        const sp = E.find(x, t.key)!.el;
        put(sp, frag(`<p:style xmlns:p="${P}" xmlns:a="${A}"><a:lnRef idx="2"><a:schemeClr val="accent4"/></a:lnRef><a:fillRef idx="1"><a:schemeClr val="accent5"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="accent2"/></a:fontRef></p:style>`), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
        const tb = first(sp, "p:txBody") ?? put(sp, frag(`<p:txBody xmlns:p="${P}" xmlns:a="${A}"><a:bodyPr/><a:lstStyle/></p:txBody>`), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
        x.attrs["xmlns:x9"] = "urn:bwos-fuzz:slide";
        const bp = first(tb, "a:bodyPr") ?? put(tb, el("a:bodyPr"), ["a:bodyPr", "a:lstStyle", "a:p"]);
        bp.attrs["x9:own"] = "keep";
        // a vendor's extension under the body's own default namespace, and an attribute under a prefix its
        // mc:Ignorable lists (round 17: each keeps its namespace wherever the title goes, the list with it)
        Object.assign(bp.attrs, { xmlns: "urn:bwos-fuzz:vendor", "xmlns:v": "urn:bwos-fuzz:v", "xmlns:mc": "http://schemas.openxmlformats.org/markup-compatibility/2006", "mc:Ignorable": "v", "v:vflag": "1" });
        put(bp, el("a:extLst", {}, [el("a:ext", { uri: "{B9F5A3E0-0000-4000-8000-00000000BEEF}" }, [el("settings", { level: "2" })])]), ["a:prstTxWarp", "a:noAutofit", "a:normAutofit", "a:spAutoFit", "a:scene3d", "a:sp3d", "a:flatTx", "a:extLst"]);
        const r0 = deep(tb, "a:r")[0];
        if (r0) { const rPr = first(r0, "a:rPr") ?? put(r0, el("a:rPr", { lang: "en-US" }), ["a:rPr", "a:t"]); rPr.kids.push(frag(`<a:hlinkClick xmlns:a="${A}" xmlns:r="${R}" r:id="${rid}"/>`)); }
        else { tb.kids = tb.kids.filter((z) => !isX(z) || z.tag !== "a:p"); tb.kids.push(frag(`<a:p xmlns:a="${A}" xmlns:r="${R}"><a:r><a:rPr lang="en-US"><a:hlinkClick r:id="${rid}"/></a:rPr><a:t>Linked title</a:t></a:r></a:p>`)); }
      });
    }
  }
  // comments in the current form: on the first slide and on a shape of the last, a reply, one resolved (rich's first
  // slide has an older-form one too)
  {
    const sl = deckInfo(p).slides, when = new Date("2026-10-12T15:04:05.678Z");
    let a: string, b: string;
    [p, a] = Cm.addComment(p, sl[0].part, "On the slide.", WHO[0], null, when);
    // its words as PowerPoint writes a comment typed with a bold word and a line break (Shift+Return)
    p = edit(p, Cm.commentPartOf(p, sl[0].part)!.part, (x) => { const cm = deep(x, "p188:cm")[0], tb = first(cm, "p188:txBody")!; cm.kids[cm.kids.indexOf(tb)] = frag(`<p188:txBody xmlns:p188="${Cm.P188}" xmlns:a="${A}"><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" b="1"/><a:t>On</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> the slide.</a:t></a:r><a:br><a:rPr lang="en-US"/></a:br><a:r><a:rPr lang="en-US"/><a:t>Second </a:t></a:r><a:r><a:rPr lang="en-US" b="1"/><a:t>bold</a:t></a:r><a:r><a:rPr lang="en-US"/><a:t> line.</a:t></a:r></a:p></p188:txBody>`); });
    [p] = Cm.addReply(p, sl[0].part, a, "A reply.", WHO[1], when);
    const lp = sl.at(-1)!.part, any = slideModel(p, sl.length - 1, true).shapes.find((x) => x.layer === 2 && x.id);
    [p, b] = Cm.addComment(p, lp, "On a shape.", WHO[1], any?.id ?? null, when);
    p = Cm.setResolved(p, lp, b, true);
  }
  // on the last slide: an extension in namespaces nobody knows (their prefixes are what a twin written with other ones
  // makes collide), SmartArt, and two tables whose cells each hold words of their own (one with row and column ids)
  {
    const lp = deckInfo(p).slides.at(-1)!.part;
    p = edit(p, lp, (x) => { const lst = first(x, "p:extLst") ?? put(x, el("p:extLst"), ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"]); lst.kids.push(frag(`<p:ext xmlns:p="${P}" uri="{5B2F8E61-0C4D-4A7E-9F3B-6D1E2A4C8B70}"><x1:mark xmlns:x1="urn:bwos-fuzz:one" xmlns:x2="urn:bwos-fuzz:two" x2:flag="1"><x2:inner x1:n="2"/></x1:mark></p:ext>`)); });
    [p] = withSmartArt(p, lp, { x: 20, y: 140, w: 200, h: 50 });
    p = markedTable(p, lp, 0, { x: 240, y: 20, w: 220, h: 80 }, false);
    p = markedTable(p, lp, 1, { x: 480, y: 20, w: 220, h: 80 }, true);
    // a comment on the slide's newest shape, which was then deleted (PowerPoint keeps the comment): its id, above every
    // shape's, is still in use
    let gone: string;
    [p, gone] = E.addShape(p, lp, { kind: "text", box: { x: 600, y: 420, w: 80, h: 30 }, text: "Gone" });
    [p] = Cm.addComment(p, lp, "On a shape since deleted.", WHO[0], E.idOfKey(xmlOf(p, lp)!, gone)!, new Date("2026-10-12T15:04:05.678Z"));
    p = E.removeShapes(p, lp, [gone]);
  }
  return openPkg(checkedSave(p)); // as a file the editor opens: what it had is what the file had
}
let DECKS: Deck[] | null = null;
// opened as the editor opens them (Editor.tsx): every shape on a slide with an id of its own
const opened = (bytes: Uint8Array) => E.uniqueIds(openPkg(bytes));
export const decks = (): Deck[] => DECKS ??= ["ppt-basic", "rich", "gen"].flatMap((n, k) => {
  const p = opened(readFileSync(new URL(`${n}.pptx`, FIX))), aw: Deck = { name: `${n}+awkward`, p: opened(checkedSave(awkward(p))), png: PNG(p) };
  const tw: Deck = { name: `${n}+awkward+prefixes`, p: opened(reprefixed(aw.p, k % PREFIXES.length)), png: aw.png, twin: aw };
  // the twin means what its original means, part by part, whatever it's written with
  for (const part of names(aw.p).filter((x) => /\.(xml|rels)$/.test(x))) assert.equal(meaningOf(xmlOf(tw.p, part)!), meaningOf(xmlOf(aw.p, part)!), `${tw.name}: ${part} reads as it does in ${aw.name}`);
  return [{ name: n, p, png: PNG(p) }, aw, tw];
});
// ── The same file with other prefixes (class A: every name is read by its namespace) ──
// Every XML part written again with the prefixes renamed (r as rel or q2, a as d or q, p as x or the default namespace,
// mc, p14, a14, a16, c the same way, and the package's relationships and content types under a prefix), the
// declarations and Markup Compatibility's prefix lists with them.
const PREFIXES: Record<string, string>[] = [
  { p: "x", a: "d", r: "rel", mc: "m2", p14: "q14", a14: "q", a16: "z16", c: "ch", dsp: "ds", dgm: "dg", "": "pr" },
  { p: "", a: "q", r: "q2", mc: "compat", p14: "pp14", a14: "dd14", a16: "dd16", c: "cc", "": "pk" },
  // every prefix where another namespace would want it: p and a swapped, the relationships as ns-r2, two namespaces
  // nobody knows as r and ns-r on one element (so the one written r can't be read under ns-r, nor ns-r2), the package's
  // own as r
  { p: "a", a: "p", r: "ns-r2", x1: "r", x2: "ns-r", mc: "ns-mc", p14: "a14", a14: "p14", a16: "ns-a16", "": "r" },
];
export function reprefixed(p: Pkg, style: number): Uint8Array {
  const map = PREFIXES[style];
  const ren = (q: string) => { const i = q.indexOf(":"), pf = i > 0 ? q.slice(0, i) : "", local = i > 0 ? q.slice(i + 1) : q; if (pf === "xml" || pf === "xmlns") return q; const to = pf in map ? map[pf] : pf; return to ? `${to}:${local}` : local; };
  const toks = (v: string) => v.split(/\s+/).filter(Boolean).map((t) => (t.includes(":") ? ren(t) : t in map && map[t] ? map[t] : t)).join(" ");
  const go = (e: X): X => {
    const attrs: Record<string, string> = {};
    for (const [k, v] of Object.entries(e.attrs)) {
      if (k === "xmlns" || k.startsWith("xmlns:")) { const pf = k === "xmlns" ? "" : k.slice(6), to = pf in map ? map[pf] : pf; attrs[to ? `xmlns:${to}` : "xmlns"] = v; continue; }
      const n = k.includes(":") ? ren(k) : k;
      attrs[n] = /^mc:(Ignorable|ProcessContent|MustUnderstand|PreserveElements|PreserveAttributes)$/.test(k) || (k === "Requires" && e.tag === "mc:Choice") || k === "xsi:type" ? toks(v) : v;
    }
    return { tag: ren(e.tag), attrs, kids: e.kids.map((k) => (typeof k === "string" ? k : go(k))) };
  };
  // (an element in no namespace can't sit under a default namespace: such a part keeps its p prefix)
  const parts: Record<string, Uint8Array> = {};
  for (const n of names(p)) {
    if (!/\.(xml|rels)$/.test(n)) continue;
    const x0 = xmlOf(p, n);
    if (!x0) continue;
    const x = parseAsWritten(write(x0));
    const bare = (e: X): boolean => (!e.tag.includes(":") && !e.attrs.xmlns) || elsOf(e).some(bare);
    if (map.p === "" && bare(x) && !n.endsWith(".rels") && n !== "[Content_Types].xml") { parts[n] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${writeEl(x)}`); continue; }
    parts[n] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${writeEl(go(x))}`);
  }
  return savePkg(withParts(p, parts));
}

// ── menus and waiting operations (pending.ts): opened on one deck, fired on whatever the deck is by then ──
type Held =
  | { kind: "slide"; gen: number; part: string; at: number; act: "delete" | "duplicate" | "hide" | "down" }
  | { kind: "cell"; gen: number; held: CellHeld; op: "delRow" | "delCol" | "rowAbove" | "colRight" }
  | { kind: "shapes"; gen: number; part: string; ids: string[]; act: "delete" | "duplicate" | "front" };

// ── typing in a shape, as Editor.tsx holds it ──
/** Words typed at the end of a text editor's own copy of its paragraphs (after the last run of words in the last
 *  paragraph, else in the look lookAt gives there). */
export function typeInto(held: EPara[], w: string) {
  const last = held[held.length - 1];
  if (!last) { held.push({ pPr: null, end: null, runs: [{ text: w, rPr: null }] }); return; }
  const run = [...last.runs].reverse().find((x) => !x.br && !x.raw && !x.fld);
  if (run) run.text += w; else last.runs.push({ text: w, rPr: lookAt(last.runs, last.runs.length, last.end) });
}
/** The editor typing in a shape (Editor.tsx), for the sequence test and the review tests: the text editor keeps its
 *  own copy of the paragraphs, as the page holds them, and every word typed goes in from that copy (onText: E.setParas,
 *  one undo step per shape while the typing goes on); typing ends as a click away ends it (stopText: E.endTyping, an
 *  empty text box taken away, in the typing's own step); the helper's change goes in through helper.ts putIn with the
 *  settle and install the editor gives it. */
export class TypingEditor {
  past: Pkg[] = []; tag = ""; typing: { id: string; held: EPara[] } | null = null; gone: string[] = []; p: Pkg; part: string;
  constructor(p: Pkg, part: string) { this.p = p; this.part = part; }
  commit(next: Pkg, tag = "") { if (next === this.p) return; if (!tag || tag !== this.tag) this.past.push(this.p); this.tag = tag; this.p = next; }
  key(id: string) { const x = xmlOf(this.p, this.part); return x ? E.keyOfId(x, id) : null; }
  stopText() {
    const t = this.typing;
    if (!t) return;
    this.typing = null;
    const end = E.endTyping(this.p, this.part, this.key(t.id));
    if (end.pkg !== this.p) this.gone.push(t.id);
    this.commit(end.pkg, `text:${this.part}#${t.id}`);
  }
  settle = () => { this.stopText(); return this.p; };
  install = (next: Pkg) => { this.commit(next); };
  /** Typing starts in a shape (a click ends any typing first): its paragraphs as the deck has them now. */
  start(id: string) {
    this.stopText();
    const k = this.key(id);
    if (k !== null) this.typing = { id, held: E.shapeParas(this.p, this.part, k).map((q) => ({ ...q, runs: q.runs.map((x) => ({ ...x })) })) };
    return !!this.typing;
  }
  type(w: string) {
    const t = this.typing, k = t && this.key(t.id);
    if (!t || k === null || k === undefined) { this.typing = null; return; }
    typeInto(t.held, w);
    this.commit(E.setParas(this.p, this.part, k, t.held), `text:${this.part}#${t.id}`);
  }
}

// ── the steps: what the editor does, through the same functions ──
type Hist = { p: Pkg; snap: string | null };
// typing in a table cell, as the editor holds it (Editor.tsx textAt, read again through E.retarget on every change): the
// target as typing started, and the words its cell held then
type Typing = { t: { key: string; id: string; part: string; cell: string; cellId?: E.CellId }; marker: string };
type St = { p: Pkg; cur: number; clip: E.Clip | null; hist: Hist[]; fut: Hist[]; gen: number; held: Held | null; typing: Typing | null };
type Res = { p: Pkg; fx: Fx; cur?: number; clip?: E.Clip | null; held?: Held | null; typing?: Typing | null; counts?: Partial<Pick<Report, "helperAgain" | "typedAfter">> };
type Step = { name: string; run: (s: St, r: Rng, d: Deck) => Res | null };
const partOf = (s: St, i = s.cur) => deckInfo(s.p).slides[i]?.part;
const top = (s: St) => slideModel(s.p, s.cur, true).shapes.filter((x) => x.layer === 2);
const all = (shapes: Shape[]): Shape[] => shapes.flatMap((x) => [x, ...(x.kind === "grp" ? all(x.kids) : [])]);
const refs = (part: string, p: Pkg, keys: string[]) => { const x = xmlOf(p, part)!; return new Set(keys.flatMap((k) => { const f = E.find(x, k); if (!f) return []; const ids: string[] = []; const walk = (e: X) => { ids.push(idOf(e)!); if (drawn(e).tag === "p:grpSp") shapeEls(drawn(e)).forEach(walk); }; walk(f.el); return ids.map((id) => `${part}#${id}`); })); };
const refOf = (s: St, part: string, key: string) => `${part}#${E.idOfKey(xmlOf(s.p, part)!, key)}`;
const box = (r: Rng, s: St) => { const { w, h } = deckInfo(s.p); const bw = int(r, 20, Math.max(21, Math.floor(w / 2))), bh = int(r, 10, Math.max(11, Math.floor(h / 2))); return { x: int(r, 0, Math.max(0, Math.floor(w - bw))), y: int(r, 0, Math.max(0, Math.floor(h - bh))), w: bw, h: bh }; };
const words = ["Alpha", "Bravo", "Delta", "Engine", "Field", "Notes", "Point", "Review", "Shapes", "Safety"];
/** The fields in a slide's notes that show words, with where those are in its notes text; and every plain run's look
 *  (its properties) and words. */
const notesFields = (p: Pkg, part: string) => { const out: { id: string; s: number; e: number }[] = []; let o = 0; (E.notesOf(p, part) ?? []).forEach((q, i) => { if (i) o++; for (const r of q.runs) { if (r.fld && r.text) out.push({ id: r.fld.attrs.id ?? "", s: o, e: o + r.text.length }); o += r.br ? 1 : r.raw ? 0 : r.text.length; } }); return out; };
const notesLooks = (p: Pkg, part: string) => (E.notesOf(p, part) ?? []).flatMap((q) => q.runs.filter((r) => !r.br && !r.raw && !r.fld && r.text).map((r) => [JSON.stringify(r.rPr ?? el("a:rPr", { lang: "en-US", dirty: "0" })), r.text] as const)); // (none: as written)
const textsOf = (p: EPara[]) => p.map((pp) => pp.runs.map((r) => (r.raw ? "" : r.br ? "↵" : r.text)).join("")).join("¶");
const piecesOf = (p: EPara[]) => `|f${p.reduce((n, pp) => n + pp.runs.filter((r) => r.fld).length, 0)}|e${p.reduce((n, pp) => n + pp.runs.filter((r) => r.raw).length, 0)}`;
/** One of these shapes: a shape in more than one form (native ink, an equation box, a placeholder in
 *  mc:AlternateContent) a quarter of the time when there is one, those are where one shape is written twice; a
 *  placeholder or a frame (SmartArt, a chart, a table) a quarter of the time, those are what a copy carries the most of. */
/** The shapes among `xs` an effect on the slide animates (copies take their effects along: the sound one, the one
 *  that also waits on a click, the ones with an end sync), and pictures with an SVG (its namespace inherited). */
const animatedOf = (p: Pkg, part: string, xs: Shape[]) => { const ids = new Set(deep(first(xmlOf(p, part)!, "p:timing"), "p:par").filter((x) => first(x, "p:cTn")?.attrs.presetClass !== undefined).flatMap((x) => E.animatedTargets(x)).map((t) => t.attrs.spid)); return xs.filter((x) => ids.has(x.id)); };
// (and placeholders on a layout with an SVG: one pasted where it can't be a placeholder takes the layout's svgBlip along)
const layoutSvg = (p: Pkg, part: string) => { const l = deckInfo(p).slides.find((x) => x.part === part)?.layout, walk = (e: X): boolean => e.tag.endsWith("svgBlip") || elsOf(e).some(walk); return !!l && !!xmlOf(p, l) && walk(xmlOf(p, l)!); };
const pickCopy = (r: Rng, p: Pkg, part: string, xs: Shape[]) => { const an = [...animatedOf(p, part, xs), ...xs.filter((x) => x.kind === "pic" && slideSvgs(p, part).ids.has(x.id ?? "")), ...(layoutSvg(p, part) ? xs.filter((x) => x.kind === "sp" && (x.ph === "title" || x.ph === "ctrTitle")) : [])]; return r() < 0.3 && an.length ? pick(r, an) : pickShape(r, xs); };
const pickShape = (r: Rng, xs: Shape[]) => { const alt = xs.filter((x) => x.alt), deep = xs.filter((x) => x.kind === "frame" || x.kind === "table" || (x.kind === "sp" && x.ph)), k = r(); return k < 0.25 && alt.length ? pick(r, alt) : k < 0.5 && deep.length ? pick(r, deep) : pick(r, xs); };
const typeable = (s: St) => all(top(s)).filter((x) => x.kind === "sp" && x.body && !x.connector && !x.alt);
/** What a pasted or duplicated shape must look like: the copied shapes' looks on their slide. */
function looksIn(p: Pkg, part: string, keys: string[]): (string | null)[] {
  const i = deckInfo(p).slides.findIndex((x) => x.part === part), m = i >= 0 ? slideModel(p, i, true) : null;
  return keys.map((k) => lookOf(p, m?.shapes.find((x) => x.layer === 2 && x.key === k)));
}
const phOf = (e: X) => !!deep(E.formsOf(e)[0], "p:ph").length;
/** How many animations each copy should have (PowerPoint's copy and paste: each effect on the slide it was copied from
 *  that animates only the copied shapes comes along, once per shape it animates), by the copy's ref: the copied elements
 *  and their copies, id for id. Read here on its own, from the slide copied from: an effect animates its targets outside
 *  its conditions (what it waits on, a click of another shape, doesn't keep it from coming along). */
function animsFor(src: X, from: X[], to: X[], part: string): Map<string, number> {
  const copied = new Set(from.flatMap((e) => E.idElsIn(e).map((c) => c.attrs.id ?? "")));
  const moves = (fx: X) => { const out: string[] = []; const go = (e: X) => { if (e.tag === "p:spTgt" || e.tag === "p:inkTgt") out.push(e.attrs.spid ?? ""); else if (e.tag !== "p:cond" && e.tag !== "p:endSync") elsOf(e).forEach(go); }; go(fx); return out; };
  const effects = deep(first(src, "p:timing"), "p:par").filter((x) => first(x, "p:cTn")?.attrs.presetClass !== undefined).map(moves).filter((t) => t.length && t.every((id) => copied.has(id)));
  const out = new Map<string, number>();
  from.forEach((e, i) => {
    const a = E.idElsIn(e).map((c) => c.attrs.id ?? ""), b = to[i] ? E.idElsIn(to[i]).map((c) => c.attrs.id ?? "") : [];
    a.forEach((id, j) => { if (b[j] === undefined) return; const n = effects.filter((t) => t.includes(id)).length; out.set(`${part}#${b[j]}`, (out.get(`${part}#${b[j]}`) ?? 0) + n); });
  });
  return out;
}
// what a copy's look rests on outside its slide is the same: its master (and theme), and the deck's table styles (a
// table put in anywhere since can add the style a copied table names)
const tableStyles = (p: Pkg) => { const r = relsOf(p, "ppt/presentation.xml").find((x) => x.type.endsWith("/tableStyles")); return r ? xmlOf(p, r.part) : null; };
const sameMaster = (a: Pkg, pa: string, b: Pkg, pb: string) => { const la = deckInfo(a).slides.find((x) => x.part === pa)?.layout, lb = deckInfo(b).slides.find((x) => x.part === pb)?.layout; return deckInfo(a).layouts.find((l) => l.part === la)?.master === deckInfo(b).layouts.find((l) => l.part === lb)?.master && tableStyles(a) === tableStyles(b); };

// ── charts (chart-edit.ts) ──
const KINDS: [C.ChartKind, C.Stack][] = [["col", ""], ["col", "stacked"], ["col", "percent"], ["bar", ""], ["bar", "stacked"], ["bar", "percent"], ["line", ""], ["area", ""], ["area", "stacked"], ["pie", ""], ["doughnut", ""], ["scatter", ""]];
/** Every chart on the deck (in groups too): its slide's place and part, and its frame's key. */
const chartsOf = (p: Pkg) => deckInfo(p).slides.flatMap((sl, i) => all(slideModel(p, i, true).shapes.filter((x) => x.layer === 2)).filter((x) => x.kind === "frame" && x.what === "chart" && x.chart).map((x) => ({ i, part: sl.part, key: x.key })));
/** One of them: on the slide on screen more often than not, when it has one (the step goes to its slide). */
const pickChart = (s: St, r: Rng) => { const cs = chartsOf(s.p), here = cs.filter((c) => c.i === s.cur); return pick(r, here.length && r() < 0.7 ? here : cs); };
const dataOf = (d: C.ChartData, cats = true) => JSON.stringify({ cats: cats ? d.cats : d.cats.length, series: d.series.map((x) => [x.name, x.values]) });
/** Every reference in a chart part names cells of its embedded workbook that hold what its cache says: a number
 *  cache's numbers, a text cache's words (a number cell's as its number), a blank where the cell's empty; and as many
 *  points as cells. (The workbook read here on its own, as a reader opens it.) */
/** A chart edit as a caller with a grid of its own makes one (the random steps, the chart tests): what it typed is
 *  the cells of `data` that differ from the grid it was shown (`shown`, the chartInfo it read before), never a reading
 *  of the chart now. The panel keeps its own record instead (chart-grid.ts). */
export function typedAgainst(shown: C.ChartData, data: C.ChartData): C.ChartData {
  const n0 = shown.cats.length, rows = data.rows ?? data.cats.map((_, k) => (k < n0 ? k : null));
  const t: C.Typed = { cats: [], names: [], values: [] };
  data.cats.forEach((c, k) => { const o = rows[k]; if (o !== null && o !== undefined && c !== shown.cats[o]) t.cats.push(k); });
  data.series.forEach((s, j) => {
    if (s.from === undefined) return;
    const was = shown.series[s.from];
    if (!was) return;
    if (s.name !== was.name) t.names.push(j);
    s.values.forEach((x, k) => { const o = rows[k]; if (o !== null && o !== undefined && x !== was.values[o]) t.values.push([j, k]); });
  });
  return { ...data, typed: t };
}
export function cachesHold(p: Pkg, chartPart: string, why: string) {
  const x = xmlOf(p, chartPart)!, ed = first(x, "c:externalData"), rel = relsOf(p, chartPart).find((r) => r.id === ed?.attrs["r:id"]);
  if (!rel || rel.external || !/\.xlsx$/i.test(rel.part)) return;
  const { book } = readPackage(bytesOf(p, rel.part)!);
  for (const ref of [...deep(x, "c:strRef"), ...deep(x, "c:numRef")]) {
    const f = textIn(first(ref, "c:f")), q = C.parseRef(f), sh = q && book.sheets.find((x) => x.name === q.sheet);
    if (!q || !sh) continue;
    const cache = first(ref, "c:strCache") ?? first(ref, "c:numCache"), pts = new Map(every(cache, "c:pt").map((pt) => [Number(pt.attrs.idx), textIn(first(pt, "c:v"))]));
    let k = 0;
    for (let rr = q.r1; rr <= q.r2; rr++) for (let cc = q.c1; cc <= q.c2; cc++, k++) {
      const cl = getCell(sh, rr, cc), v = cl?.v ?? null, got = pts.get(k), at = `${chartPart}'s ${f}, point ${k}`;
      if (v === null || v === "") assert.equal(got, undefined, `${why}: ${at} is blank, as its cell is`);
      else if (cl?.e) assert.equal(got, ref.tag === "c:numRef" ? (v === "#N/A" ? "#N/A" : undefined) : String(v), `${why}: ${at}: its cell's error (#N/A a gap)`);
      else if (typeof v === "number") assert.equal(Number(got), v, `${why}: ${at} is its cell's number`);
      else if (ref.tag === "c:strRef") assert.equal(got, String(v), `${why}: ${at} is its cell's words`);
      else assert.equal(got, undefined, `${why}: ${at}: a number cache has no point for words`);
    }
    assert.equal(Number(first(cache, "c:ptCount")?.attrs.val), k, `${why}: ${chartPart}'s ${f} cache counts its cells`);
  }
}
// a chart edit refusing because it would add a problem the save check names is this code's fault, never a refusal
const own = <T,>(f: () => T): T => { try { return f(); } catch (e) { if (/would leave the chart|new chart came out/.test((e as Error)?.message ?? "")) throw new TypeError(`a chart edit would have added a problem: ${(e as Error).message}`); throw e; } };
const chartFx = (part: string, key: string, check: (i: C.ChartInfo, why: string) => void): Fx => ({ after: (q, why) => { const i = C.chartInfo(q, part, key); check(i, why); cachesHold(q, i.part, why); } });

const STEPS: [number, Step][] = [
  [6, { name: "type", run: (s, r) => {
    const sh = pick(r, typeable(s)), part = partOf(s)!;
    if (!sh) return null;
    const paras = E.shapeParas(s.p, part, sh.key).map((pp) => ({ ...pp, runs: pp.runs.map((x) => ({ ...x })) }));
    const plain = paras.flatMap((pp) => pp.runs.filter((x) => !x.fld && !x.raw && !x.br));
    const how = int(r, 0, 3), w = pick(r, words)!;
    if (how === 0 && plain.length) { const x = pick(r, plain)!; x.text += ` ${w}`; }
    else if (how === 1 && plain.length) { const x = pick(r, plain)!; x.text = x.text.slice(0, Math.floor(x.text.length / 2)); }
    else if (how === 2 && paras.length) paras.push({ pPr: paras[paras.length - 1].pPr, end: paras[paras.length - 1].end, runs: [{ text: w, rPr: paras[paras.length - 1].runs.find((x) => x.rPr)?.rPr ?? null }] });
    else if (paras.length) paras[0].runs.unshift({ text: `${w} `, rPr: paras[0].runs.find((x) => x.rPr)?.rPr ?? null });
    else paras.push({ pPr: null, end: null, runs: [{ text: w, rPr: null }] });
    const p = E.setParas(s.p, part, sh.key, paras), ref = refOf(s, part, sh.key);
    const one = E.formsOf(E.find(xmlOf(s.p, part)!, sh.key)!.el)[0];
    return { p, fx: { expect: new Map([[ref, `${kindOf(one)}|${textsOf(paras)}${piecesOf(paras)}`]]) } };
  } }],
  [4, { name: "format", run: (s, r) => {
    const sh = pick(r, typeable(s)), part = partOf(s)!;
    if (!sh) return null;
    const paras = E.shapeParas(s.p, part, sh.key);
    if (!paras.length) return null;
    const pi = int(r, 0, paras.length - 1), len = paras[pi].runs.reduce((n, x) => n + (x.br || x.raw ? 1 : x.text.length), 0);
    const a = int(r, 0, len), b = int(r, a, len), range = r() < 0.3 ? null : { from: { p: pi, o: a }, to: { p: pi, o: b } };
    const out = r() < 0.7 ? formatRuns(paras, range, (rp) => { if (rp.attrs.b === "1") delete rp.attrs.b; else rp.attrs.b = "1"; rp.attrs.sz = String(int(r, 10, 40) * 100); }) : formatParas(paras, range, (pp) => { pp.attrs.algn = pick(r, ["l", "ctr", "r"])!; });
    return { p: E.setParas(s.p, part, sh.key, out), fx: {} };
  } }],
  [4, { name: "add", run: (s, r, d) => {
    const part = partOf(s)!, k = int(r, 0, 4), b = box(r, s);
    const ns: E.NewShape = k === 0 ? { kind: "text", box: b, text: pick(r, words) } : k === 1 ? { kind: "shape", prst: pick(r, ["rect", "ellipse", "roundRect", "star5", "rightArrow"])!, box: b } : k === 2 ? { kind: "line", box: b, arrow: r() < 0.5 } : k === 3 ? { kind: "picture", box: b, bytes: d.png, ext: d.png[0] === 0x89 ? "png" : "jpeg" } : { kind: "table", box: b, rows: int(r, 1, 3), cols: int(r, 1, 3) };
    const [p] = E.addShape(s.p, part, ns);
    return { p, fx: { news: true } };
  } }],
  [6, { name: "move", run: (s, r) => {
    // as the editor moves, sizes, turns, flips and nudges: the box as it reads now, changed (model.ts → setBox)
    const sh = pickShape(r, top(s).filter((x) => !x.locked)), part = partOf(s)!;
    if (!sh) return null;
    const b = box(r, s), how = int(r, 0, 4);
    const nb = how === 0 ? { ...sh.xfrm, x: b.x, y: b.y } : how === 1 ? { ...sh.xfrm, w: b.w, h: b.h } : how === 2 ? { ...sh.xfrm, rot: int(r, 0, 359) } : how === 3 ? { ...sh.xfrm, flipH: !sh.xfrm.flipH } : { ...sh.xfrm, x: sh.xfrm.x + 1 };
    return { p: E.setBox(s.p, part, sh.key, nb), fx: {} };
  } }],
  [2, { name: "crop", run: (s, r) => {
    const sh = pick(r, top(s).filter((x) => x.kind === "pic")), part = partOf(s)!;
    if (!sh) return null;
    const c = { l: r() * 0.3, t: r() * 0.3, r: r() * 0.3, b: r() * 0.3 }, x = sh.xfrm;
    return { p: E.setCrop(s.p, part, sh.key, c, { x: x.x + 5, y: x.y + 5, w: Math.max(5, x.w * 0.7), h: Math.max(5, x.h * 0.7), rot: x.rot, flipH: x.flipH, flipV: x.flipV }), fx: {} };
  } }],
  [3, { name: "group", run: (s, r) => {
    const cands = top(s).filter((x) => !x.locked), part = partOf(s)!;
    if (cands.length < 2) return null;
    const n = int(r, 2, Math.min(3, cands.length)), keys = [...cands].sort(() => r() - 0.5).slice(0, n).map((x) => x.key);
    if (E.cantGroup(s.p, part, keys)) return null;
    const [p] = E.groupShapes(s.p, part, keys);
    return { p, fx: { news: true } };
  } }],
  [3, { name: "ungroup", run: (s, r) => {
    const g = pick(r, top(s).filter((x) => x.kind === "grp")), part = partOf(s)!;
    if (!g) return null;
    const [p] = E.ungroupShapes(s.p, part, g.key);
    return { p, fx: { gone: new Set([refOf(s, part, g.key)]) } };
  } }],
  [2, { name: "distribute", run: (s, r) => {
    // as the editor distributes (Editor.tsx distribute): three or more, evenly across or down, from the deck as it is
    const bs = top(s).filter((x) => !x.locked), part = partOf(s)!, across = r() < 0.5;
    if (bs.length < 3) return null;
    const pos = (x: Shape) => (across ? x.xfrm.x : x.xfrm.y), size = (x: Shape) => (across ? x.xfrm.w : x.xfrm.h);
    const order = [...bs].sort(() => r() - 0.5).slice(0, int(r, 3, bs.length)).sort((a, b) => pos(a) - pos(b));
    const start = pos(order[0]), end = Math.max(...order.map((x) => pos(x) + size(x)));
    const gap = (end - start - order.reduce((n, x) => n + size(x), 0)) / (order.length - 1);
    let at0 = start, p = s.p;
    for (const x of order) { p = E.setBox(p, part, x.key, { ...x.xfrm, ...(across ? { x: at0 } : { y: at0 }) }); at0 += size(x) + gap; }
    return { p, fx: {} };
  } }],
  [2, { name: "align", run: (s, r) => {
    const sh = top(s).filter((x) => !x.locked), part = partOf(s)!;
    if (sh.length < 2) return null;
    const L = Math.min(...sh.map((x) => x.xfrm.x));
    let p = s.p;
    for (const x of sh) if (r() < 0.6) p = E.setBox(p, part, x.key, { ...x.xfrm, x: L });
    return { p, fx: {} };
  } }],
  [2, { name: "arrange", run: (s, r) => {
    const sh = pick(r, top(s)), part = partOf(s)!;
    if (!sh) return null;
    const [p] = E.reorder(s.p, part, [sh.key], pick(r, ["front", "back", "forward", "backward"] as E.Order[])!);
    return { p, fx: {} };
  } }],
  [4, { name: "delete", run: (s, r) => {
    const sh = top(s), part = partOf(s)!;
    if (!sh.length) return null;
    // (now and then a shape a comment is on: the comment stays, naming an id no shape has)
    const commented = new Set(Cm.slideComments(s.p, part).map((c) => c.shape)), onIt = sh.filter((x) => commented.has(x.id ?? ""));
    const keys = onIt.length && r() < 0.3 ? [pick(r, onIt)!.key] : [...sh].sort(() => r() - 0.5).slice(0, int(r, 1, Math.min(2, sh.length))).map((x) => x.key);
    return { p: E.removeShapes(s.p, part, keys), fx: { gone: refs(part, s.p, keys) } };
  } }],
  [2, { name: "cut", run: (s, r) => {
    const part = partOf(s)!, sh = pickCopy(r, s.p, part, top(s));
    if (!sh) return null;
    const clip = E.copyShapes(s.p, part, [sh.key]);
    assert.deepEqual(clip ? E.looseRels(clip) : [], [], "every relationship a copy names is held with its owner");
    return { p: E.removeShapes(s.p, part, [sh.key]), fx: { gone: refs(part, s.p, [sh.key]) }, clip };
  } }],
  [3, { name: "copy", run: (s, r) => {
    // on this slide, or on another one (gone to first); now and then the title of a slide whose layout fills it with an
    // SVG (pasted where it can't be a placeholder, it takes that along, written in)
    const svgAt = r() < 0.15 ? deckInfo(s.p).slides.findIndex((x) => layoutSvg(s.p, x.part)) : -1;
    const cur = svgAt >= 0 ? svgAt : r() < 0.5 ? s.cur : int(r, 0, deckInfo(s.p).slides.length - 1), sh = top({ ...s, cur }), part = partOf(s, cur)!;
    if (!sh.length) return null;
    const title = svgAt >= 0 ? sh.find((x) => x.kind === "sp" && (x.ph === "title" || x.ph === "ctrTitle")) : undefined;
    const keys = title ? [title.key] : r() < 0.5 ? [pickCopy(r, s.p, part, sh)!.key] : [...sh].sort(() => r() - 0.5).slice(0, int(r, 1, Math.min(2, sh.length))).map((x) => x.key);
    const clip = E.copyShapes(s.p, part, keys);
    assert.deepEqual(clip ? E.looseRels(clip) : [], [], "every relationship a copy names (its shapes', its animations') is held with its owner");
    return { p: s.p, fx: {}, clip, cur };
  } }],
  [5, { name: "paste", run: (s, r) => {
    if (!s.clip) return null;
    // here, on a slide of another layout (where a placeholder may have no place), or anywhere
    const n = deckInfo(s.p).slides.length, lay = deckInfo(s.p).slides[s.cur]?.layout, other = deckInfo(s.p).slides.map((x, i) => (x.layout !== lay ? i : -1)).filter((i) => i >= 0);
    // (and a title now and then onto a slide whose layout has none: it lets go of its p:ph, everything it took from its
    // layout and master written in)
    const titled = (l?: string) => !!l && deep(xmlOf(s.p, l), "p:ph").some((ph) => ph.attrs.type === "title" || ph.attrs.type === "ctrTitle");
    const bare = s.clip.els.some((e) => deep(e, "p:ph").some((ph) => ph.attrs.type === "title" || ph.attrs.type === "ctrTitle")) ? deckInfo(s.p).slides.map((x, i) => (titled(x.layout) ? -1 : i)).filter((i) => i >= 0) : [];
    const k = r(), to = k < 0.3 ? s.cur : k < 0.45 && bare.length ? pick(r, bare)! : k < 0.65 && other.length ? pick(r, other)! : int(r, 0, n - 1), part = partOf(s, to)!;
    const dx = r() < 0.5 ? 18 : 0, dy = r() < 0.5 ? 18 : 0;
    const [p, keys] = E.pasteShapes(s.p, part, s.clip, dx, dy);
    // on a slide of the same master every copy looks as it did (the copy as it was on its slide), a placeholder that let
    // go of its p:ph too; one that stays a placeholder takes this slide's layout's look
    const src = s.clip.src, from = s.clip.from, srcKeys = s.clip.els.map((e) => (xmlOf(src, from) ? E.keyOfId(xmlOf(src, from)!, idOf(e)!) : null));
    const ph = (i: number, k: string) => !!s.clip!.els[i] && phOf(s.clip!.els[i]), kept = (k: string) => phOf(E.find(xmlOf(p, part)!, k)!.el);
    const which = keys.map((k, i) => srcKeys[i] !== null && !(ph(i, k) && kept(k)));
    const looks = which.some(Boolean) && src.base === s.p.base && sameMaster(src, from, p, part) ? { part, keys: keys.filter((_, i) => which[i]), looks: looksIn(src, from, srcKeys.filter((_, i) => which[i]) as string[]), unlinked: keys.filter((k, i) => which[i] && ph(i, k)).length } : undefined;
    return { p, fx: { news: true, copies: { part, sigs: sigsIn(s.clip.els) }, looks, animNew: animsFor(xmlOf(s.clip.src, s.clip.from)!, s.clip.els, keys.map((k) => E.find(xmlOf(p, part)!, k)!.el), part) }, cur: to };
  } }],
  [2, { name: "duplicate", run: (s, r) => {
    const part = partOf(s)!, sh = pickCopy(r, s.p, part, top(s));
    if (!sh) return null;
    const [p, ks] = E.duplicateShapes(s.p, part, [sh.key]);
    const orig = E.find(xmlOf(s.p, part)!, sh.key)!.el;
    return { p, fx: { news: true, copies: { part, sigs: sigsIn([orig]) }, looks: { part, keys: ks, looks: looksIn(s.p, part, [sh.key]), unlinked: 0 }, animNew: animsFor(xmlOf(s.p, part)!, [orig], ks.map((k) => E.find(xmlOf(p, part)!, k)!.el), part) } };
  } }],
  // colours as the toolbar names them ("#RRGGBB", "scheme:accent2" with its lighter / darker steps), and now and then
  // something that isn't one, which is refused, never written (PowerPoint repairs an a:srgbClr val="ACCENT2")
  [2, { name: "fill", run: (s, r) => {
    const sh = pick(r, top(s).filter((x) => x.kind === "sp" || x.kind === "grp")), part = partOf(s)!;
    if (!sh) return null;
    return { p: E.setShapeFill(s.p, part, sh.key, pick(r, ["#FF0000", "none", null, "scheme:accent2", "scheme:accent6:lumMod=75000", "accent2"] as (string | null)[])!), fx: {} };
  } }],
  [2, { name: "outline", run: (s, r) => {
    const sh = pick(r, top(s).filter((x) => x.kind === "sp" || x.kind === "pic")), part = partOf(s)!;
    if (!sh) return null;
    return { p: E.setShapeLine(s.p, part, sh.key, r() < 0.5 ? { dash: pick(r, ["dash", "solid", "sysDot", null] as (string | null)[])! } : { color: pick(r, ["#00FF00", "none", null, "scheme:tx1:lumMod=50000,lumOff=50000", "ACCENT1"] as (string | null)[])!, width: int(r, 0, 8) }), fx: {} };
  } }],
  [1, { name: "autofit", run: (s, r) => {
    const sh = pick(r, top(s).filter((x) => x.kind === "sp" && x.body)), part = partOf(s)!;
    if (!sh) return null;
    return { p: E.setAutofit(s.p, part, sh.key, pick(r, ["none", "shrink", "grow"] as const)!), fx: {} };
  } }],
  [1, { name: "alt text", run: (s, r) => {
    const sh = pick(r, top(s)), part = partOf(s)!;
    if (!sh) return null;
    return { p: E.setAltText(s.p, part, sh.key, pick(r, words)!), fx: {} };
  } }],
  [2, { name: "table", run: (s, r) => {
    // (more often than not the table being typed in, when it's on this slide)
    const part = partOf(s)!, typing = s.typing?.t.part === part ? top(s).find((x) => x.kind === "table" && E.idOfKey(xmlOf(s.p, part)!, x.key) === s.typing!.t.id) : undefined;
    const t = typing && r() < 0.6 ? typing : pick(r, top(s).filter((x) => x.kind === "table"));
    if (!t || t.kind !== "table") return null;
    const p = E.tableEdit(s.p, part, t.key, pick(r, ["rowAbove", "rowBelow", "colLeft", "colRight", "delRow", "delCol"] as const)!, int(r, 0, t.rows.length - 1), int(r, 0, t.cols.length - 1));
    return { p, fx: { retext: new Set([refOf(s, part, t.key)]) } };
  } }],
  [1, { name: "picture", run: (s, r, d) => {
    const part = partOf(s)!, cands = top(s).filter((x) => !x.alt && (x.kind === "pic" || (x.kind === "sp" && x.ph === "pic" && x.body?.empty)));
    const sh = pick(r, cands);
    if (!sh) return null;
    const ext = d.png[0] === 0x89 ? "png" : "jpeg", ref = refOf(s, part, sh.key);
    if (sh.kind === "pic") return { p: E.replacePicture(s.p, part, sh.key, d.png, ext, sh.xfrm, { w: 4, h: 3 }), fx: {} };
    return { p: E.fillPlaceholder(s.p, part, sh.key, d.png, ext, sh.xfrm, { w: 4, h: 3 }), fx: { rekind: new Set([ref]) } };
  } }],
  [2, { name: "end typing", run: (s, r) => {
    const sh = pick(r, top(s).filter((x) => x.kind === "sp")), part = partOf(s)!;
    if (!sh) return null;
    const empty = E.isEmptyTextBox(xmlOf(s.p, part)!, sh.key), ref = refOf(s, part, sh.key);
    return { p: E.endTyping(s.p, part, sh.key).pkg, fx: { gone: empty ? new Set([ref]) : undefined } };
  } }],
  [2, { name: "slide: duplicate", run: (s, r) => {
    const i = int(r, 0, deckInfo(s.p).slides.length - 1), p = E.duplicateSlide(s.p, i);
    return { p, fx: { news: true, slideCopy: [deckInfo(s.p).slides[i].part, deckInfo(p).slides[i + 1].part] }, cur: i + 1 };
  } }],
  [2, { name: "slide: add", run: (s, r) => {
    const l = pick(r, deckInfo(s.p).layouts)!, at = int(r, 0, deckInfo(s.p).slides.length);
    return { p: E.addSlide(s.p, l.part, at), fx: { news: true }, cur: at };
  } }],
  [2, { name: "slide: delete", run: (s, r) => {
    const n = deckInfo(s.p).slides.length;
    if (n < 2) return null;
    const i = int(r, 0, n - 1), part = deckInfo(s.p).slides[i].part;
    return { p: E.deleteSlide(s.p, i), fx: { gone: new Set([...inventory(s.p).keys()].filter((k) => k.startsWith(part + "#"))) }, cur: Math.min(s.cur, n - 2) };
  } }],
  [2, { name: "slide: move", run: (s, r) => {
    const n = deckInfo(s.p).slides.length, a = int(r, 0, n - 1), b = int(r, 0, n - 1);
    return { p: E.moveSlide(s.p, a, b), fx: {}, cur: b };
  } }],
  [1, { name: "slide: hide", run: (s, r) => {
    const i = int(r, 0, deckInfo(s.p).slides.length - 1);
    return { p: E.setHidden(s.p, i, !deckInfo(s.p).slides[i].hidden), fx: {} };
  } }],
  [2, { name: "slide: layout", run: (s, r) => {
    const l = pick(r, deckInfo(s.p).layouts)!;
    return { p: E.setLayout(s.p, s.cur, l.part, E.placeholderPlaces(s.p, s.cur)), fx: { news: true } };
  } }],
  [2, { name: "slide: go", run: (s, r) => ({ p: s.p, fx: {}, cur: int(r, 0, deckInfo(s.p).slides.length - 1) }) }],
  [3, { name: "notes", run: (s, r) => {
    const part = partOf(s)!, t0 = notesText(s.p, part), lines = t0 ? t0.split("\n") : [];
    const how = int(r, 0, 7), w = pick(r, words)!;
    // (words typed at both ends of a line: a bold word between the two changes stays bold, its words as they were)
    const bold = (p: Pkg) => { const rel = relsOf(p, part).find((x) => x.type.endsWith("/notesSlide")); return rel ? deep(xmlOf(p, rel.part), "a:r").filter((x) => first(x, "a:rPr")?.attrs.b === "1").map((x) => deep(x, "a:t").map((t) => t.kids.join("")).join("")) : []; };
    let after: Fx["after"];
    if (how === 0) lines.push(w);
    else if (how === 1 && lines.length > 1) lines.splice(int(r, 0, lines.length - 1), 1);
    else if (how === 2 && lines.length > 1) { const i = int(r, 0, lines.length - 2); lines.splice(i, 2, lines[i] + lines[i + 1]); }
    else if (how === 4 && lines.some((l) => l.trim())) {
      const i = lines.findIndex((l) => /Keep .*this/.test(l)) >= 0 && r() < 0.7 ? lines.findIndex((l) => /Keep .*this/.test(l)) : pick(r, lines.map((l, k) => (l.trim() ? k : -1)).filter((k) => k >= 0))!;
      const line = lines[i];
      lines[i] = `${w} ${line} ${w}`;
      // (words typed at the start of a line that starts with a bold run, or after a bold run that ends it, are typed
      // into that run: bold too, lookAt; a line already starting or ending with the word typed is the diff's to align)
      const runsOf = (q: Pkg) => { const out: EPara["runs"][] = []; for (const pp of E.notesOf(q, part) ?? []) { let cur: EPara["runs"] = []; for (const x of pp.runs) { if (x.br) { out.push(cur); cur = []; } else cur.push(x); } out.push(cur); } return out; };
      const lr = runsOf(s.p)[i]?.filter((x) => !x.raw && x.text) ?? [], b1 = (x?: EPara["runs"][number]) => x?.rPr?.attrs.b === "1";
      const same = line.startsWith(w) || line.endsWith(w) || !lr.length;
      const was = bold(s.p);
      if (b1(lr[0]) && !lr[0].fld) was[was.indexOf(lr[0].text)] = `${w} ${lr[0].text}`;
      const last = lr[lr.length - 1];
      if (b1(last) && !last.fld) { const k = was.lastIndexOf(last === lr[0] ? `${w} ${last.text}` : last.text); if (k >= 0) was[k] += ` ${w}`; }
      after = (p, why) => { if (!same) assert.deepEqual(bold(p), was, `${why} [${JSON.stringify(t0)} → ${JSON.stringify(lines.join("\n"))}]: the notes' bold words between two changes stay bold, their words as they were`); };
    }
    else if (how === 5 && t0) {
      // a line end typed anywhere (in a field's words too): every field it isn't inside stays a field (round 15)
      const at = int(r, 0, t0.length), was = notesFields(s.p, part).filter((f) => !(f.s < at && at < f.e)).map((f) => f.id);
      lines.splice(0, lines.length, ...(t0.slice(0, at) + "\n" + t0.slice(at)).split("\n"));
      after = (p, why) => { const now = notesFields(p, part).map((f) => f.id); for (const id of was) assert.ok(now.includes(id), `${why}: field ${id} stays a field when a line end is typed outside it`); };
    }
    else if (how === 6 && t0) {
      // every line put in parentheses: every field stays a field and every run's words keep their look (no line
      // matching to run out of: round 15)
      const was = notesFields(s.p, part).map((f) => f.id), looks = notesLooks(s.p, part);
      lines.forEach((l, i) => { lines[i] = `(${l})`; });
      after = (p, why) => {
        const now = notesFields(p, part).map((f) => f.id), runs = notesLooks(p, part);
        assert.deepEqual(now, was, `${why}: every field stays a field`);
        for (const [look, text] of looks) assert.ok(runs.some(([l, t]) => l === look && t.includes(text)), `${why}: ${JSON.stringify(text)} keeps its look`);
      };
    }
    else if (how === 7 && lines.some((l) => l.trim())) {
      // a line written anew (as the helper rewrites one): its new words are typed over whole, never a look changing
      // inside a word (round 15: the diff goes word by word, a short kept stretch inside a rewrite let go)
      const i = pick(r, lines.map((l, k) => (l.trim() ? k : -1)).filter((k) => k >= 0))!, line = Array.from({ length: int(r, 2, 4) }, () => pick(r, words)!).join(" ");
      lines[i] = line;
      after = (p, why) => {
        for (const q of E.notesOf(p, part) ?? []) {
          if (q.runs.map((x) => (x.br ? "\n" : x.raw ? "" : x.text)).join("") !== line) continue;
          let at = 0;
          for (let k = 1; k < q.runs.length; k++) { at += q.runs[k - 1].text.length; if (JSON.stringify(q.runs[k].rPr) !== JSON.stringify(q.runs[k - 1].rPr)) assert.ok(!(/\w/.test(line[at - 1] ?? "") && /\w/.test(line[at] ?? "")), `${why}: no look changes inside a word of a line written anew (${JSON.stringify(q.runs.map((x) => x.text))})`); }
        }
      };
    }
    else lines[0] = `${w} ${lines[0] ?? ""}`;
    const t1 = lines.join("\n");
    return { p: E.setNotes(s.p, part, t1), fx: { notes: { part, text: t1 }, after } };
  } }],
  [2, { name: "helper", run: (s, r) => {
    // the helper panel's changes as it puts them in (helper.ts planFor: the preview is the change), from a made-up
    // answer: a slide's words tightened, speaker notes written (this slide or every one), an outline made into slides
    const part = partOf(s)!, n = s.cur, how = int(r, 0, 2), info = deckInfo(s.p);
    let prop: H.Proposal;
    if (how === 0) {
      const ws = H.shapeWords(s.p, n);
      if (!ws.length) return null;
      const tighter = (t: string) => t.split("\n").map((l) => { const w = l.split(" "); if (w.length > 2) w.splice(int(r, 0, w.length - 1), 1); if (r() < 0.5) w[int(r, 0, w.length - 1)] = pick(r, words)!; return w.join(" "); }).join("\n");
      prop = { slide: part, shapes: [...ws].sort(() => r() - 0.5).slice(0, int(r, 1, Math.min(2, ws.length))).map((w) => ({ id: w.id, text: tighter(w.text), was: w.text })) };
    } else if (how === 1) prop = { slide: part, notes: (r() < 0.3 ? info.slides : [info.slides[n]]).map((x) => ({ part: x.part, text: `${pick(r, words)} ${pick(r, words)}: ${pick(r, words)}.`, was: notesText(s.p, x.part).trim() })) };
    else prop = { slide: part, slides: Array.from({ length: int(r, 1, 3) }, () => ({ title: pick(r, words)!, points: Array.from({ length: int(r, 0, 3) }, () => pick(r, words)!), ...(r() < 0.5 ? { notes: pick(r, words)! } : {}) })) };
    const plan = H.planFor(s.p, prop);
    if (!plan.pkg) { assert.doesNotMatch(plan.problem!, /wouldn't save/, `the helper's change passes the save check (${plan.problem})`); throw new Error(plan.problem!); }
    // what's shown is everything it does: every shape whose words changed, every slide made, every notes page changed
    const before = inventory(s.p), after = inventory(plan.pkg), name = (q: Pkg, ref: string) => { const [pt, id] = ref.split("#"), x = xmlOf(q, pt), k = x ? E.keyOfId(x, id) : null; return k ? deep(E.find(x!, k)!.el, "p:cNvPr")[0]?.attrs.name : undefined; };
    for (const [ref, sig] of after) if (before.has(ref) && before.get(ref) !== sig) assert.ok(plan.changes.some((c) => c.kind === "shape" && deckInfo(plan.pkg!).slides[c.slide].part === ref.split("#")[0] && c.name === name(plan.pkg!, ref)), `the change shown names ${ref}, whose words it changes`);
    assert.equal(plan.changes.filter((c) => c.kind === "slide").length, prop.slides?.length ?? 0, "every slide it makes is shown");
    for (const x of prop.notes ?? []) assert.equal(plan.changes.some((c) => c.kind === "notes" && deckInfo(plan.pkg!).slides[c.slide].part === x.part), notesText(s.p, x.part) !== x.text, "every notes page it changes is shown, and only those");
    return { p: plan.pkg, fx: { retext: new Set((prop.shapes ?? []).map((x) => `${part}#${x.id}`)), news: how === 2, after: (q, why) => {
      for (const x of prop.shapes ?? []) assert.equal(H.parasWords(E.shapeParas(q, part, E.keyOfId(xmlOf(q, part)!, x.id)!)), x.text, `${why}: the shape reads as the helper wrote it`);
      for (const x of prop.notes ?? []) assert.equal(notesText(q, x.part), x.text, `${why}: the notes read as the helper wrote them`);
    } }, ...(plan.first >= 0 ? { cur: plan.first } : {}) };
  } }],
  // the helper put in while typing in a shape (Editor.tsx settleTyping and installHelper, through helper.ts putIn):
  // typing starts in a shape with words or a new empty text box (the Text box button), words go in from the text
  // editor's own copy, the helper is asked (typing ends: what was typed is in, an empty box goes), more may be typed (or
  // a new box clicked into) before the answer lands, and it's put in: worked out again first when ending the typing
  // changed the deck. The deck after is the very copy previewed, one undo gives back exactly the deck it went into (all
  // that was typed in it), and typing after it in a shape it rewrote lands in the helper's words
  [3, { name: "helper while typing", run: (s, r) => {
    const part = partOf(s)!, n = s.cur, ed = new TypingEditor(s.p, part), typedNow = new Map<string, string>(), was = new Set(inventory(s.p).keys()), counts: Res["counts"] = {};
    const newBox = () => { const [p, k] = E.addShape(ed.p, part, { kind: "text", box: box(r, s) }); ed.commit(p); const id = E.idOfKey(xmlOf(p, part)!, k); return !!id && ed.start(id); };
    const typeSome = (most: number) => { for (let k = int(r, 0, most); k > 0 && ed.typing; k--) { const id = ed.typing.id; ed.type(` ${pick(r, words)}`); const key = ed.key(id); if (key !== null) typedNow.set(id, H.parasWords(E.shapeParas(ed.p, part, key))); } };
    const withWords = () => slideModel(ed.p, n, true).shapes.filter((x) => x.layer === 2 && x.kind === "sp" && x.body && !x.connector && !x.alt && x.id);
    if (r() < 0.4 ? !newBox() : !ed.start(pick(r, withWords())?.id ?? "")) return null;
    typeSome(2);
    const asked = ed.settle(), ws = H.shapeWords(asked, n), how = ws.length && r() < 0.6 ? 0 : r() < 0.6 ? 1 : 2;
    const tighter = (t: string) => t.split("\n").map((l) => { const w = l.split(" "); if (w.length > 2) w.splice(int(r, 0, w.length - 1), 1); if (r() < 0.5) w[int(r, 0, w.length - 1)] = pick(r, words)!; return w.join(" "); }).join("\n");
    const typedIn = ed.typing === null && typedNow.size ? [...typedNow.keys()] : [];
    const prop: H.Proposal = how === 0 ? { slide: part, shapes: [...ws].sort((a, b) => Number(typedIn.includes(b.id)) - Number(typedIn.includes(a.id)) || r() - 0.5).slice(0, int(r, 1, Math.min(2, ws.length))).map((w) => ({ id: w.id, text: tighter(w.text), was: w.text })) }
      : how === 1 ? { slide: part, notes: [{ part, text: `${pick(r, words)}: ${pick(r, words)}.`, was: notesText(asked, part).trim() }] }
      : { slide: part, slides: [{ title: pick(r, words)!, points: [pick(r, words)!] }] };
    // before the answer lands: typing again, in a shape with words or a box just made (left empty, it goes when typing ends)
    const between = r();
    if (between < 0.25) { if (ed.start(pick(r, withWords())?.id ?? "")) typeSome(1); } else if (between < 0.4) newBox();
    let plan = H.planFor(ed.p, prop);
    if (!plan.pkg) { assert.doesNotMatch(plan.problem!, /wouldn't save/, `the helper's change passes the save check (${plan.problem})`); throw new Error(plan.problem!); }
    const put: Pkg[] = [], click = () => H.putIn(plan, prop, ed.settle, (next) => { put.push(ed.p); ed.install(next); });
    const again = click();
    if (again) {
      counts.helperAgain = 1;
      assert.equal(again.base, ed.p, "worked out again on the deck as it is with the typing ended");
      plan = again;
      if (!plan.pkg) throw new Error(plan.problem!);
      assert.equal(click(), null, "put in on the next click: nothing changed between");
    } else assert.equal(between >= 0.25 && between < 0.4, false, "a box left empty goes as typing ends, so the change is worked out again");
    assert.equal(put.length, 1, "put in once");
    assert.equal(ed.p, plan.pkg, "the deck after Put it in is exactly the copy previewed");
    assert.equal(put[0], plan.base, "put into the very deck it was worked out on");
    assert.equal(ed.past[ed.past.length - 1], plan.base, "one undo gives back exactly the deck it went into");
    for (const [id, t] of typedNow) { const k = E.keyOfId(xmlOf(plan.base, part)!, id); if (k !== null) assert.equal(H.parasWords(E.shapeParas(plan.base, part, k)), t, `${id}: what was typed is in the deck the change went into`); }
    assert.equal(ed.typing, null, "typing ended before the change went in");
    // typing again, in a shape it rewrote: from its words as the helper wrote them
    const re = (prop.shapes ?? []).find((x) => ed.key(x.id) !== null);
    if (re && ed.start(re.id)) {
      const w = ` ${pick(r, words)}`, want = E.shapeParas(plan.pkg, part, E.keyOfId(xmlOf(plan.pkg, part)!, re.id)!).map((q) => ({ ...q, runs: q.runs.map((x) => ({ ...x })) }));
      typeInto(want, w);
      ed.type(w);
      assert.equal(H.parasWords(E.shapeParas(ed.p, part, ed.key(re.id)!)), H.parasWords(want), "typing after it lands in the helper's words");
      typedNow.set(re.id, H.parasWords(want));
      counts.typedAfter = 1;
    }
    ed.settle();
    const refs = (ids: Iterable<string>) => new Set([...ids].map((id) => `${part}#${id}`));
    return { p: ed.p, fx: { retext: refs([...typedNow.keys(), ...(prop.shapes ?? []).map((x) => x.id)]), gone: new Set([...refs(ed.gone)].filter((x) => was.has(x))), news: true }, counts, ...(plan.first >= 0 ? { cur: plan.first } : {}) };
  } }],
  [2, { name: "replace", run: (s, r) => {
    const all = [...inventory(s.p).values()].flatMap((v) => v.split("|")[1].split(/[^A-Za-z]+/)).filter((w) => w.length >= 3 && !/[xqXQ]/.test(w));
    const q = pick(r, all);
    if (!q) return null;
    if (r() < 0.5) { const [p] = F.replaceAll(s.p, q, "XQX", { caseful: true }); return { p, fx: { retext: "any", noHits: q } }; }
    const hit = pick(r, F.findAll(s.p, q, { caseful: true }).filter((h) => !h.notes));
    if (!hit) return null;
    return { p: F.replaceHit(s.p, hit, q, "XQX", { caseful: true }), fx: { retext: "any" } };
  } }],
  [2, { name: "section", run: (s, r) => {
    const i = int(r, 0, deckInfo(s.p).slides.length - 1), how = int(r, 0, 2), name = pick(r, words)!;
    const p = how === 0 ? E.addSection(s.p, i, name) : how === 1 ? E.renameSection(s.p, i, name) : E.removeSection(s.p, i);
    return { p, fx: {} };
  } }],
  // a menu opens (a slide's, a table cell's, shapes'), holding what it's for as the editor does
  [3, { name: "menu: open", run: (s, r) => {
    const part = partOf(s)!, how = int(r, 0, 2);
    if (how === 0) return { p: s.p, fx: {}, held: { kind: "slide", gen: s.gen, part, at: s.cur, act: pick(r, ["delete", "duplicate", "hide", "down"] as const)! } };
    if (how === 1) {
      const t = pick(r, top(s).filter((x) => x.kind === "table"));
      if (!t || t.kind !== "table") return null;
      const held = holdCell(s.p, part, t.key, `${int(r, 0, t.rows.length - 1)}:${int(r, 0, t.cols.length - 1)}`);
      return held ? { p: s.p, fx: {}, held: { kind: "cell", gen: s.gen, held, op: pick(r, ["delRow", "delCol", "rowAbove", "colRight"] as const)! } } : null;
    }
    const sh = top(s);
    if (!sh.length) return null;
    const ids = [...sh].sort(() => r() - 0.5).slice(0, int(r, 1, Math.min(2, sh.length))).map((x) => E.idOfKey(xmlOf(s.p, part)!, x.key)).filter((id): id is string => !!id);
    return ids.length ? { p: s.p, fx: {}, held: { kind: "shapes", gen: s.gen, part, ids, act: pick(r, ["delete", "duplicate", "front"] as const)! } } : null;
  } }],
  // …and an item of it is picked: after any change that didn't come from it, nothing; else on what it holds, wherever
  // that is now (after its own change: typing ends first, and that can take an empty box away)
  [3, { name: "menu: pick", run: (s, r) => {
    const h = s.held;
    if (!h) return null;
    if (stale(h, s.gen)) return { p: s.p, fx: {}, held: null }; // the editor says so and does nothing (pending.ts STALE)
    if (h.kind === "slide") {
      const i = slideNow(s.p, h.part);
      assert.equal(i, h.at, "a slide menu on a deck nothing changed finds its slide where it was");
      const n = deckInfo(s.p).slides.length;
      if (h.act === "delete") { if (n < 2) return null; return { p: E.deleteSlide(s.p, i), fx: { gone: new Set([...inventory(s.p).keys()].filter((k) => k.startsWith(h.part + "#"))) }, cur: Math.min(i, n - 2), held: null }; }
      if (h.act === "duplicate") { const p = E.duplicateSlide(s.p, i); return { p, fx: { news: true, slideCopy: [h.part, deckInfo(p).slides[i + 1].part] }, cur: i + 1, held: null }; }
      if (h.act === "hide") return { p: E.setHidden(s.p, i, !deckInfo(s.p).slides[i].hidden), fx: {}, held: null };
      return i < n - 1 ? { p: E.moveSlide(s.p, i, i + 1), fx: {}, cur: i + 1, held: null } : null;
    }
    if (h.kind === "cell") {
      const now = cellNow(s.p, h.held);
      assert.ok(now && now.r === h.held.r && now.c === h.held.c, "a table menu on a deck nothing changed finds its cell where it was");
      return { p: E.tableEdit(s.p, h.held.part, now!.key, h.op, now!.r, now!.c), fx: { retext: new Set([`${h.held.part}#${h.held.id}`]) }, held: null };
    }
    // its own change first: typing ends in an empty box (if there is one), which moves the keys after it
    let p = s.p, gone = new Set<string>();
    const empty = top(s).find((x) => x.kind === "sp" && E.isEmptyTextBox(xmlOf(p, h.part)!, x.key) && !h.ids.includes(E.idOfKey(xmlOf(p, h.part)!, x.key) ?? ""));
    if (empty && h.part === partOf(s) && r() < 0.5) { gone = refs(h.part, p, [empty.key]); p = E.endTyping(p, h.part, empty.key).pkg; }
    const ks = E.targetKeys(p, h.part, { part: h.part, ids: h.ids });
    assert.ok(ks, "a shape menu on a deck nothing else changed finds its shapes");
    assert.deepEqual(ks!.map((k) => E.idOfKey(xmlOf(p, h.part)!, k)), h.ids, "by their ids, wherever they are now");
    if (h.act === "delete") return { p: E.removeShapes(p, h.part, ks!), fx: { gone: new Set([...gone, ...refs(h.part, p, ks!)]) }, held: null };
    if (h.act === "duplicate") {
      const [q, nk] = E.duplicateShapes(p, h.part, ks!), origs = ks!.map((k) => E.find(xmlOf(p, h.part)!, k)!.el);
      return { p: q, fx: { gone, news: true, animNew: animsFor(xmlOf(p, h.part)!, origs, nk.map((k) => E.find(xmlOf(q, h.part)!, k)!.el), h.part) }, held: null };
    }
    const [q] = E.reorder(p, h.part, ks!, "front");
    return { p: q, fx: { gone }, held: null };
  } }],
  // typing in a table cell: starts in a cell holding words of its own, then types there wherever the cell is now
  [4, { name: "cell: type", run: (s, r) => {
    if (!s.typing) {
      // (on whichever slide has such a table: the editor goes there first)
      const tables = deckInfo(s.p).slides.flatMap((sl, i) => slideModel(s.p, i, true).shapes.filter((x) => x.layer === 2 && x.kind === "table").map((t) => ({ i, part: sl.part, t })));
      const hit = pick(r, tables);
      if (!hit || hit.t.kind !== "table") return null;
      const { i, part, t } = hit;
      const cells = t.rows.flatMap((_, ri) => t.cols.map((_, ci) => `${ri}:${ci}`)).map((cell) => ({ cell, words: textsOf(E.shapeParas(s.p, part, t.key, cell)) })).filter((c) => /^Qx\d+x\d+x\d+$/.test(c.words));
      const c = pick(r, cells), id = E.idOfKey(xmlOf(s.p, part)!, t.key);
      if (!c || !id) return null;
      const tt = E.textTarget(s.p, part, { key: t.key, id, part, cell: c.cell });
      if (!tt) return null;
      return { p: s.p, fx: {}, typing: { t: tt as Typing["t"], marker: c.words }, cur: i };
    }
    const now = E.retarget(s.p, s.typing.t.part, s.typing.t)!; // (read again after every step: there, or typing ended)
    const paras = E.shapeParas(s.p, now.part, now.key, now.cell), w = pick(r, words)!;
    if (paras.length) paras[paras.length - 1].runs.push({ text: ` ${w}`, rPr: paras[paras.length - 1].runs.find((x) => x.rPr)?.rPr ?? null });
    else paras.push({ pPr: null, end: null, runs: [{ text: w, rPr: null }] });
    return { p: E.setParas(s.p, now.part, now.key, paras, now.cell), fx: { retext: new Set([`${now.part}#${now.id}`]) } };
  } }],
  // comments: on the slide or a shape, replies, edits of one's own, resolve / reopen, delete a thread or a reply
  [2, { name: "comment: add", run: (s, r) => {
    // (on the newest shape as often as not: the one whose id a new shape would take if its comment didn't count)
    const part = partOf(s)!, ids = top(s).filter((x) => x.id), newest = ids.reduce<Shape | undefined>((m, x) => (!m || Number(x.id) > Number(m.id) ? x : m), undefined);
    const sh = r() < 0.5 ? (r() < 0.5 ? newest : pick(r, ids)) : undefined;
    const [p] = Cm.addComment(s.p, part, `${pick(r, words)} ${pick(r, words)}`, pick(r, WHO)!, sh?.id ?? null, WHEN);
    return { p, fx: { cmNew: true } };
  } }],
  [1, { name: "comment: reply", run: (s, r) => {
    const part = partOf(s)!, c = pick(r, Cm.slideComments(s.p, part).filter((x) => x.kind === "modern"));
    if (!c) return null;
    const [p] = Cm.addReply(s.p, part, c.id, pick(r, words)!, pick(r, WHO)!, WHEN);
    return { p, fx: { cmChanged: new Set([c.id]) } };
  } }],
  [1, { name: "comment: edit", run: (s, r) => {
    const part = partOf(s)!, c = pick(r, Cm.slideComments(s.p, part).filter((x) => x.kind === "modern"));
    if (!c) return null;
    const one = pick(r, [c, ...c.replies])!;
    // words added to what it says, at its end or at both ends of its last line (its line breaks, the look of every run,
    // and the words of one between the two changes stay), or new words
    if (r() < 0.6) {
      const body = (p: Pkg) => { const x = xmlOf(p, Cm.commentPartOf(p, part)!.part)!, e = [...deep(x, "p188:cm"), ...deep(x, "p188:reply")].find((y) => y.attrs.id === one.id)!; return first(e, "p188:txBody")!; };
      const looks = (b: X) => deep(b, "a:r").map((x) => writeEl(first(x, "a:rPr") ?? el("none"))), bold = (b: X) => deep(b, "a:r").filter((x) => first(x, "a:rPr")?.attrs.b === "1").map((x) => deep(x, "a:t").map((t) => t.kids.join("")).join(""));
      const was = body(s.p), brs = deep(was, "a:br").length, w = pick(r, words)!, lines = one.text.split("\n");
      const both = r() < 0.5 && lines.at(-1)!.length > 0;
      if (both) lines[lines.length - 1] = `${w} ${lines.at(-1)} ${w}`;
      const text = both ? lines.join("\n") : `${one.text} ${w}`;
      // (words typed at the start of a line that starts with a bold word, or after a bold word that ends it, are typed
      // into that run: bold too; every other bold word stays exactly as it was)
      const ps = deep(was, "a:p"), last = elsOf(ps[ps.length - 1]), cut = last.map((k) => k.tag).lastIndexOf("a:br"), line = last.slice(cut + 1).filter((k) => k.tag === "a:r");
      const isB = (x?: X) => first(x, "a:rPr")?.attrs.b === "1", tx = (x: X) => deep(x, "a:t").map((t) => t.kids.join("")).join("");
      // (a line already starting or ending with the word typed is typed beside itself: which copy is the new one is
      // the diff's to say, so its bold isn't checked)
      const same = one.text.endsWith(w) || (both && one.text.split("\n").at(-1)!.startsWith(w));
      const expectBold = deep(was, "a:r").filter(isB).map((x) => (both && x === line[0] ? `${w} ` : "") + tx(x) + (x === line[line.length - 1] && isB(x) ? ` ${w}` : ""));
      return { p: Cm.editComment(s.p, part, one.id, text, one.author), fx: { cmChanged: new Set([c.id]), after: (p, why) => {
        const now = body(p);
        assert.equal(deep(now, "a:br").length, brs, `${why}: the comment's line breaks stay line breaks`);
        assert.deepEqual(looks(now), looks(was), `${why}: the comment's runs keep their look (words typed in take the run they're typed into)`);
        if (!same) assert.deepEqual(bold(now), expectBold, `${why}: a bold word between two changes stays as it was`);
      } } };
    }
    return { p: Cm.editComment(s.p, part, one.id, `${pick(r, words)} again`, one.author), fx: { cmChanged: new Set([c.id]) } };
  } }],
  [1, { name: "comment: resolve", run: (s, r) => {
    const part = partOf(s)!, c = pick(r, Cm.slideComments(s.p, part).filter((x) => x.kind === "modern"));
    if (!c) return null;
    return { p: Cm.setResolved(s.p, part, c.id, !c.done), fx: { cmChanged: new Set([c.id]) } };
  } }],
  [1, { name: "comment: delete", run: (s, r) => {
    const part = partOf(s)!, c = pick(r, Cm.slideComments(s.p, part).filter((x) => x.kind === "modern"));
    if (!c) return null;
    const reply = c.replies.length && r() < 0.5 ? pick(r, c.replies)! : null;
    return { p: Cm.deleteComment(s.p, part, (reply ?? c).id), fx: reply ? { cmChanged: new Set([c.id]) } : { cmGone: new Set([c.id]) } };
  } }],
  // a chart's data as its grid changes it: a value, a row (category) or a series added or taken away, a name
  [2, { name: "chart: data", run: (s, r) => {
    const c = pickChart(s, r);
    if (!c) return null;
    const info = C.chartInfo(s.p, c.part, c.key), d: C.ChartData = { cats: [...info.data.cats], rows: info.data.cats.map((_, k) => k), series: info.data.series.map((x) => ({ ...x, values: [...x.values] })) };
    const n = d.cats.length, num = () => (r() < 0.1 ? null : Math.round(r() * 2000 - 500) / 10 || 0), cat = () => (info.autoCats ? String(d.cats.length + 1) : info.numericCats ? String(int(r, 0, 99)) : pick(r, words)!);
    const how = int(r, 0, 5), j = int(r, 0, Math.max(0, d.series.length - 1)), i = int(r, 0, Math.max(0, n - 1));
    if (how === 0 && n && d.series.length) d.series[j].values[i] = num();
    else if (how === 1) { d.cats.push(cat()); d.rows!.push(null); for (const x of d.series) x.values.push(num()); }
    else if (how === 2 && n > 1) { d.cats.splice(i, 1); d.rows!.splice(i, 1); for (const x of d.series) x.values.splice(i, 1); }
    else if (how === 3) d.series.push({ name: pick(r, words)!, values: d.cats.map(num) });
    else if (how === 4 && d.series.length > 1) d.series.splice(j, 1);
    else if (d.series.length) { if (r() < 0.5 || info.autoCats || !n) d.series[j].name = pick(r, words)!; else d.cats[i] = cat(); }
    // (what was typed: the cells that differ from the grid the step was shown)
    const p = own(() => C.setChartData(s.p, c.part, c.key, typedAgainst(info.data, d)));
    return { p, cur: c.i, fx: chartFx(c.part, c.key, (got, why) => assert.equal(dataOf(got.data), dataOf(d), `${why}: the chart holds the data put in`)) };
  } }],
  [2, { name: "chart: kind", run: (s, r) => {
    const c = pickChart(s, r), [kind, stack] = pick(r, KINDS)!;
    if (!c) return null;
    const was = C.chartInfo(s.p, c.part, c.key), p = own(() => C.setChartKind(s.p, c.part, c.key, kind, stack));
    return { p, cur: c.i, fx: chartFx(c.part, c.key, (got, why) => {
      assert.deepEqual([got.kind, got.stack], [kind, kind === "pie" || kind === "doughnut" || kind === "scatter" ? "" : stack], `${why}: the chart is the kind asked for`);
      assert.equal(dataOf(got.data), dataOf(was.data), `${why}: its data is as it was`);
    }) };
  } }],
  [2, { name: "chart: words", run: (s, r) => {
    const c = pickChart(s, r);
    if (!c) return null;
    const info = C.chartInfo(s.p, c.part, c.key), how = int(r, 0, 3), w = () => (r() < 0.25 ? null : `${pick(r, words)}${r() < 0.3 ? `\n${pick(r, words)}` : ""}`);
    if (how === 0) { const t = w(); return { p: own(() => C.setChartTitle(s.p, c.part, c.key, t)), cur: c.i, fx: chartFx(c.part, c.key, (got, why) => assert.equal(got.title, t, `${why}: the chart's title`)) }; }
    if (how === 1 && info.axes) { const which = r() < 0.5 ? "cat" : "val", t = w(); return { p: own(() => C.setAxisTitle(s.p, c.part, c.key, which, t)), cur: c.i, fx: chartFx(c.part, c.key, (got, why) => assert.equal(got.axes?.[which], t, `${why}: the ${which} axis' title`)) }; }
    if (how === 2) { const pos = pick(r, [null, "r", "l", "t", "b", "tr"] as const)!; return { p: own(() => C.setLegend(s.p, c.part, c.key, pos)), cur: c.i, fx: chartFx(c.part, c.key, (got, why) => assert.equal(got.legend, pos, `${why}: the legend's place`)) }; }
    const show = r() < 0.5;
    return { p: own(() => C.setDataLabels(s.p, c.part, c.key, show)), cur: c.i, fx: chartFx(c.part, c.key, (got, why) => assert.equal(got.labels, show, `${why}: the data labels ${show ? "on" : "off"}`)) };
  } }],
  [1, { name: "chart: insert", run: (s, r) => {
    const part = partOf(s)!, [kind, stack] = pick(r, KINDS)!, [p, key] = own(() => C.insertChart(s.p, part, kind, box(r, s), stack));
    return { p, fx: { news: true, ...chartFx(part, key, (got, why) => { assert.equal(dataOf(got.data), dataOf(C.sampleData(kind)), `${why}: the new chart holds PowerPoint's sample data`); assert.equal(got.kind, kind, `${why}: the new chart's kind`); assert.equal(got.workbook, "embedded", `${why}: the new chart's workbook`); }) } };
  } }],
  // the file saved and opened again (the ids given out while it was open are forgotten; what it names is all there is)
  [1, { name: "save and open", run: (s) => ({ p: opened(checkedSave(s.p)), fx: {} }) }],
  [5, { name: "undo", run: () => null }],
  [4, { name: "redo", run: () => null }],
];
const TOTAL = STEPS.reduce((n, [w]) => n + w, 0);
const chooseStep = (r: Rng): Step => { let x = r() * TOTAL; for (const [w, st] of STEPS) { x -= w; if (x < 0) return st; } return STEPS[0][1]; };

// a refusal the editor shows as a sentence (a plain Error with a message) is fine: nothing changes; anything else fails
const refusal = (e: unknown) => e instanceof Error && e.constructor === Error && /^[A-Z].*[.)]$/.test(e.message);

export type Report = { sequences: number; steps: number; ran: Map<string, number>; refused: Map<string, number>; staleMenus: number; unlinked: number; looked: number; typed: number; typingEnded: number; twinSteps: number; animCopies: number; idsKept: number; soundCopies: number; helperAgain: number; typedAfter: number };
export function sequence(seed: number, rep: Report, log = false, out?: string) {
  const all = decks(), d = all[seed % all.length];
  // the edits' own random numbers (new GUIDs, creation ids) from the seed, so a deck and its twin get the same ones
  const was = Math.random;
  try {
    // (a twin pair each from a file opened afresh: the ids given out per opened file start where the file does)
    const fresh = (x: Deck): Deck => (d.twin ? { ...x, p: { base: { ...x.p.base }, over: x.p.over } } : x);
    Math.random = rand(seed ^ 0x5bd1e995);
    const trace = run(seed, fresh(d), rep, log, out);
    if (!d.twin) return;
    Math.random = rand(seed ^ 0x5bd1e995);
    const twin = run(seed, fresh(d.twin), report(), false);
    const parts = (t: string) => new Set(t.split(","));
    trace.forEach((t, i) => { if (t !== twin[i]) { const a = parts(t), b = parts(twin[i] ?? ""); assert.fail(`seed ${seed} (${d.name}): step ${i + 1} gives what it gives on ${d.twin!.name}, written with the usual prefixes (here only: ${[...a].filter((x) => !b.has(x)).join(" ")}; there only: ${[...b].filter((x) => !a.has(x)).join(" ")})`); } });
    assert.equal(trace.length, twin.length);
    rep.twinSteps += trace.length;
  } finally { Math.random = was; }
}
/** What a step left: every part it changed, as written, and the slide on screen. */
// (an XML part copied as its bytes, a notes page with its slide, is read: the same tree is the same part)
// (an XML part by what it means, every name by its namespace: two decks written with other prefixes may read under
// other prefixes where a namespace nobody knows keeps its own, and must still mean the same)
// (an embedded workbook by its entries, the times it was made and saved aside: the Spreadsheets writer stamps the time
// it saves in its properties, as Excel does, and a twin's sequence runs a moment later)
const sha = (b: Uint8Array | string) => createHash("sha1").update(b).digest("hex");
const binOf = (n: string, b: Uint8Array) => { if (!/\.xlsx$/i.test(n)) return sha(b); const z = unzipSync(b); return sha(Object.keys(z).sort().map((k) => `${k}=${k === "docProps/core.xml" ? strFromU8(z[k]).replace(/<dcterms:(created|modified)\b[^>]*>[^<]*<\/dcterms:\1>/g, "") : sha(z[k])}`).join(",")); };
const traceOf = (s: St) => `${s.cur}|` + Object.keys(s.p.over).sort().map((n) => { const o = s.p.over[n]; return `${n}=${o === null ? "-" : o instanceof Uint8Array && !/\.(xml|rels)$/.test(n) ? binOf(n, o) : sha(meaningOf(xmlOf(s.p, n)!))}`; }).join(",");
/** A tree as what it means, whatever prefixes it's written with: every name as {namespace}local, Markup Compatibility's
 *  prefix lists, mc:Choice's Requires and an xsi:type's as namespaces, the declarations themselves left out. */
export function meaningOf(x0: X): string {
  const x = declared(x0), out: string[] = [], MCNS = "http://schemas.openxmlformats.org/markup-compatibility/2006";
  const go = (e: X, scope: Map<string, string>) => {
    const sc = new Map(scope);
    for (const [k, v] of Object.entries(e.attrs)) if (k === "xmlns" || k.startsWith("xmlns:")) sc.set(k === "xmlns" ? "" : k.slice(6), v);
    const ex = (q: string, attr: boolean) => { const i = q.indexOf(":"); if (i < 0) return attr ? q : `{${sc.get("") ?? ""}}${q}`; const pf = q.slice(0, i); return pf === "xml" ? q : `{${sc.get(pf) ?? `?${pf}`}}${q.slice(i + 1)}`; };
    const toks = (v: string) => v.split(/\s+/).filter(Boolean).map((t) => (t.includes(":") ? ex(t, false) : `{${sc.get(t) ?? `?${t}`}}`)).join(" ");
    const lists = (n: string, k: string) => (n.startsWith(`{${MCNS}}`) && /\}(Ignorable|ProcessContent|MustUnderstand|PreserveElements|PreserveAttributes)$/.test(n)) || (k === "Requires" && ex(e.tag, false).startsWith(`{${MCNS}}`)) || n === "{http://www.w3.org/2001/XMLSchema-instance}type";
    const attrs = Object.entries(e.attrs).filter(([k]) => k !== "xmlns" && !k.startsWith("xmlns:")).map(([k, v]) => { const n = ex(k, true); return `${n}=${lists(n, k) ? toks(v) : JSON.stringify(v)}`; }).sort();
    out.push(`<${ex(e.tag, false)} ${attrs.join(" ")}>`);
    for (const k of e.kids) { if (typeof k === "string") out.push(JSON.stringify(k)); else go(k, sc); }
    out.push("</>");
  };
  go(x, new Map([["xml", "http://www.w3.org/XML/1998/namespace"]]));
  return out.join("");
}
function run(seed: number, d: Deck, rep: Report, log = false, out?: string): string[] {
  const r = rand(seed), trace: string[] = [];
  const s: St = { p: d.p, cur: 0, clip: null, hist: [], fut: [], gen: 0, held: null, typing: null };
  const n = int(r, 5, 30), done: string[] = [];
  invariants(s.p, `seed ${seed} (${d.name}), at the start`);
  // one sequence replayed with an out dir: the deck after every step too, to find the first one an app refuses
  const keep = (i: number, name: string) => { if (log && out) { mkdirSync(out, { recursive: true }); writeFileSync(`${out}/fuzz-${seed}-${d.name}-step${String(i).padStart(2, "0")}-${name.replace(/[^a-z]+/g, "-")}.pptx`, checkedSave(s.p)); } };
  keep(0, "start");
  freezeAll(s.p);
  let rel = formRelations(s.p), inv0 = inventory(s.p), anim0 = animations(s.p), cm0 = commentInventory(s.p);
  const count = (k: string) => { done.push(k); rep.ran.set(k, (rep.ran.get(k) ?? 0) + 1); rep.steps++; };
  for (let i = 0; i < n; i++) {
    const st = chooseStep(r), why = () => `seed ${seed} (${d.name}), step ${i + 1} ${st.name} [${done.join(", ")}]`;
    const before = s.p, snap = r() < 0.05 ? snapshot(before) : null;
    if (st.name === "undo" || st.name === "redo") {
      const from = st.name === "undo" ? s.hist : s.fut, to = st.name === "undo" ? s.fut : s.hist, h = from.pop();
      if (!h) continue;
      to.push({ p: s.p, snap });
      // the deck it gives back is the very one it was (frozen since), and reads as it did then
      if (h.snap) assert.equal(snapshot(h.p), h.snap, `${why()}: ${st.name} gives back exactly the deck it was`);
      s.p = h.p; s.gen++; s.cur = Math.min(s.cur, deckInfo(s.p).slides.length - 1);
      count(st.name);
      if (log) console.log(`  step ${i + 1}: ${st.name}`);
      invariants(s.p, why());
      typingHolds(s, rep, why());
      inv0 = inventory(s.p); anim0 = animations(s.p); cm0 = commentInventory(s.p); rel = new Map([...rel, ...formRelations(s.p)]);
      trace.push(traceOf(s));
      keep(i + 1, st.name);
      continue;
    }
    let res: Res | null;
    try { res = st.run(s, r, d); } catch (e) { if (!refusal(e)) throw new Error(`${why()}: ${(e as Error)?.stack ?? e}`); rep.refused.set(`${st.name}: ${(e as Error).message}`, (rep.refused.get(`${st.name}: ${(e as Error).message}`) ?? 0) + 1); continue; }
    if (!res) continue;
    count(st.name);
    if (st.name === "menu: pick" && s.held && stale(s.held, s.gen)) rep.staleMenus++;
    if (log) console.log(`  step ${i + 1}: ${st.name} on slide ${s.cur + 1}`);
    if (snap) assert.equal(snapshot(before), snap, `${why()}: the deck before it is untouched (undo is exact)`);
    freezeAll(res.p);
    if (res.clip !== undefined) s.clip = res.clip;
    if (res.held !== undefined) s.held = res.held;
    if (res.typing !== undefined) s.typing = res.typing;
    for (const [k, v] of Object.entries(res.counts ?? {}) as [keyof Res["counts"] & string, number][]) rep[k] += v;
    if (st.name === "cell: type" && res.typing === undefined) rep.typed++;
    if (res.p !== before) { s.hist.push({ p: before, snap }); s.fut = []; s.gen++; }
    s.p = res.p;
    s.cur = Math.max(0, Math.min(res.cur ?? s.cur, deckInfo(s.p).slides.length - 1));
    invariants(s.p, why(), r() < 0.1 ? undefined : before);
    typingHolds(s, rep, why());
    const inv1 = inventory(s.p);
    inventoryHolds(inv0, inv1, res.fx, why());
    idsKept(before, inv0, inv1, rep, why());
    const anim1 = animations(s.p);
    animationsHold(anim0, anim1, inv1, res.fx, why());
    for (const n of res.fx.animNew?.values() ?? []) rep.animCopies += n;
    if (res.fx.animNew?.size) { const sounds = (p: Pkg) => deckInfo(p).slides.reduce((n, x) => n + deep(first(xmlOf(p, x.part)!, "p:timing"), "p:sndTgt").length, 0); rep.soundCopies += Math.max(0, sounds(s.p) - sounds(before)); }
    inv0 = inv1; anim0 = anim1;
    const cm1 = commentInventory(s.p);
    commentsHold(cm0, cm1, s.p, res.fx, why());
    cm0 = cm1;
    res.fx.after?.(s.p, why());
    // every form of every shape in mc:AlternateContent still sits where it did against the drawn one
    const rel1 = formRelations(s.p);
    for (const [ref, v] of rel1) if (rel.has(ref) && inv0.has(ref)) assert.equal(v, rel.get(ref), `${why()}: the forms of ${ref} moved apart`);
    rel = new Map([...rel, ...rel1]);
    if (res.fx.notes) assert.equal(notesText(s.p, res.fx.notes.part), res.fx.notes.text, `${why()}: the notes read as typed`);
    if (res.fx.noHits) assert.equal(F.findAll(s.p, res.fx.noHits, { caseful: true }).length, 0, `${why()}: nothing left to replace`);
    if (res.fx.looks) {
      const u = res.fx.looks, now = looksIn(s.p, u.part, u.keys);
      const what = (look: string | null) => { const o = look ? JSON.parse(look) : null; return o ? (o.kind === "frame" ? o.what : o.kind) : "nothing"; };
      u.looks.forEach((look, k) => assert.equal(now[k], look, `${why()}: ${u.keys[k]} (${what(look)}), ${st.name === "duplicate" ? "duplicated" : "pasted"}, looks as it did`));
      rep.unlinked += u.unlinked; rep.looked += u.keys.length;
    }
    readsBack(before, s.p, why());
    trace.push(traceOf(s));
    keep(i + 1, st.name);
    if (r() < 0.01) reopens(s.p, why());
  }
  // the whole file, saved and opened again: every few sequences (each step's own changes were read back above)
  if (seed % 5 === 0 || log) reopens(s.p, `seed ${seed} (${d.name}), at the end [${done.join(", ")}]`);
  else invariants(s.p, `seed ${seed} (${d.name}), at the end`); // the whole save check, nothing taken as read
  if (out) { mkdirSync(out, { recursive: true }); writeFileSync(`${out}/fuzz-${seed}-${d.name}.pptx`, checkedSave(s.p)); }
  rep.sequences++;
  return trace;
}

export const report = (): Report => ({ sequences: 0, steps: 0, ran: new Map(), refused: new Map(), staleMenus: 0, unlinked: 0, looked: 0, typed: 0, typingEnded: 0, twinSteps: 0, animCopies: 0, idsKept: 0, soundCopies: 0, helperAgain: 0, typedAfter: 0 });
// as a worker (test/office-deck-fuzz.test.ts runs several): its seeds, then what it ran, or the first failure
if (!isMainThread && workerData?.deckFuzz) {
  const rep = report(), { seeds, out } = workerData as { seeds: number[]; out?: string };
  try { for (const seed of seeds) sequence(seed, rep, false, out); parentPort!.postMessage({ rep }); }
  catch (e) { parentPort!.postMessage({ error: (e as Error)?.stack ?? String(e) }); }
}
