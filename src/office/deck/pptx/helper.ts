// The helper panel's work on a deck (HelperPanel.tsx shows it; server/office-helper.ts runDeck asks the helper): what
// goes to the helper (the slides' words in order with their notes, capped at whole slides; the slide on screen; the
// shapes to tighten), and what comes back made into a change. The preview is the change: what the helper proposes is
// put into the deck through the editor's own edits on a copy (planFor: a shape's or a slide's notes' words through the
// same diff typing over notes uses, so every word not typed over keeps its run; new slides from the deck's own
// title-and-content layout, never a design of its own), checked as a save is checked, and everything shown is read from
// the two decks, before and after (deckDiff, alsoWritten), so nothing applying does is left out of it. It goes in as that
// very package, one undo step, only while the deck is still the one it was made on; else it's made again on the deck as
// it is and shown again. No DOM.
import { xmlOf, type Pkg } from "./pkg.ts";
import { deckInfo, notesText, slideModel, type Shape } from "./model.ts";
import * as E from "./edit.ts";
import { saveProblem } from "./check.ts";
import { parasFromEdit, parasFromText, readParas, type EPara } from "./text.ts";
import { clone, deep, elsOf, first, isX, writeEl, type X } from "./xml.ts";

export const DECK_MAX = 60_000;
/** A shape's words as the helper reads them and the panel edits them: a paragraph or a line break each a new line. */
export const parasWords = (ps: EPara[]) => ps.map((p) => p.runs.map((r) => (r.br ? "\n" : r.raw || (r.fld && !r.text) ? "" : r.text)).join("")).join("\n");
export type ShapeWords = { id: string; key: string; name: string; text: string };
const isTitle = (s: Shape) => s.kind === "sp" && (s.ph === "title" || s.ph === "ctrTitle");
// (a slide number, date, footer or header placeholder holds the deck's fields, not words of the slide's own)
const FURNITURE = new Set(["sldNum", "dt", "ftr", "hdr"]);
/** The shapes on a slide holding words of their own (a group's too; not a table's cells), in the order drawn. */
export function shapeWords(pkg: Pkg, index: number): ShapeWords[] {
  const part = deckInfo(pkg).slides[index]?.part;
  if (!part) return [];
  const out: ShapeWords[] = [];
  const walk = (xs: Shape[]) => { for (const s of xs) { if (s.layer !== 2) continue; if (s.kind === "grp") walk(s.kids); else if (s.kind === "sp" && s.body && s.id && !s.alt && !FURNITURE.has(s.ph ?? "")) { const text = parasWords(E.shapeParas(pkg, part, s.key)).trim(); if (text) out.push({ id: s.id, key: s.key, name: s.name, text }); } } };
  walk(slideModel(pkg, index, true).shapes);
  return out;
}
/** A slide as the helper reads it: its title first, its other words as lines, its notes. */
export function slideWords(pkg: Pkg, index: number): { title: string; text: string; notes: string } {
  const s = deckInfo(pkg).slides[index], m = slideModel(pkg, index, true);
  const titleIds = new Set(m.shapes.filter((x) => x.layer === 2 && isTitle(x)).map((x) => x.id));
  const all = shapeWords(pkg, index), title = all.find((x) => titleIds.has(x.id))?.text.replace(/\n/g, " ") ?? "";
  return { title, text: all.filter((x) => !titleIds.has(x.id)).map((x) => x.text).join("\n"), notes: s ? notesText(pkg, s.part).trim() : "" };
}
/** The deck as the helper reads it: slide by slide, whole slides only, up to `cap` characters; how many slides that
 *  is, of how many, and how long the whole would have been. */
export function deckWords(pkg: Pkg, cap = DECK_MAX): { text: string; slides: number; total: number; length: number } {
  const info = deckInfo(pkg), blocks = info.slides.map((s, i) => {
    const w = slideWords(pkg, i);
    return [`SLIDE ${i + 1}${s.hidden ? " (hidden)" : ""}: ${w.title || "(no title)"}`, ...w.text.split("\n").filter((l) => l.trim()).map((l) => `- ${l}`), ...(w.notes ? [`NOTES: ${w.notes.replace(/\n+/g, " ")}`] : [])].join("\n");
  });
  let text = "", slides = 0;
  for (const b of blocks) { const next = text ? `${text}\n\n${b}` : b; if (next.length > cap) break; text = next; slides++; }
  return { text, slides, total: info.slides.length, length: blocks.join("\n\n").length };
}

// ── A proposal made into a change ──
export type NewSlide = { title: string; points: string[]; notes?: string };
/** What the helper proposes, held by what it's about: the slide (by part, so a slide moved since is still the one), each
 *  shape by its id, each slide's notes by the slide's part; and the words each had when the helper read them. */
export type Proposal = { slide: string; shapes?: { id: string; text: string; was?: string }[]; notes?: { part: string; text: string; was?: string }[]; slides?: NewSlide[] };
/** One thing a change does, read from the deck before and after it. */
export type Change =
  | { kind: "shape"; slide: number; name: string; before: EPara[]; after: EPara[] }
  | { kind: "notes"; slide: number; before: EPara[]; after: EPara[] }
  | { kind: "slide"; slide: number; layout: string; shapes: { name: string; paras: EPara[] }[]; notes: EPara[] }
  | { kind: "other"; slide: number; what: string };
/** A change worked out on the deck `base`: the deck it makes (null when it can't be made or wouldn't save, and why),
 *  everything it does, the parts it writes besides, words that changed since the helper read them, and the first
 *  new slide's index (-1 for none). */
export type Plan = { base: Pkg; pkg: Pkg | null; problem: string | null; changes: Change[]; also: string[]; stale: string[]; first: number };

/** The proposal put into a copy of `base` through the editor's own edits, and checked as a save is. */
export function planFor(base: Pkg, prop: Proposal): Plan {
  const stale: string[] = [];
  let p = base, first = -1;
  try {
    const n = deckInfo(p).slides.findIndex((s) => s.part === prop.slide);
    if (n < 0) throw new Error("The slide the helper read isn't in the presentation any more, so there's nothing to put in.");
    for (const e of prop.shapes ?? []) {
      const key = E.keyOfId(xmlOf(p, prop.slide)!, e.id);
      if (key === null) throw new Error("A shape the helper rewrote isn't on the slide any more, so there's nothing to put in.");
      const was = E.shapeParas(p, prop.slide, key), name = slideModel(p, n, true).shapes.find((s) => s.key === key)?.name ?? "A shape";
      if (e.was !== undefined && parasWords(was).trim() !== e.was) stale.push(`${name}'s words have changed since the helper read them: this replaces them.`);
      p = E.setParas(p, prop.slide, key, was.length ? parasFromEdit(was, e.text) : parasFromText(e.text));
    }
    for (const e of prop.notes ?? []) {
      const at = deckInfo(p).slides.findIndex((s) => s.part === e.part);
      if (at < 0) throw new Error("A slide the helper wrote notes for isn't in the presentation any more, so there's nothing to put in.");
      if (e.was !== undefined && notesText(p, e.part).trim() !== e.was) stale.push(`Slide ${at + 1}'s notes have changed since the helper read them: this replaces them.`);
      p = E.setNotes(p, e.part, e.text);
    }
    if (prop.slides?.length) [p, first] = newSlides(p, deckInfo(p).slides.findIndex((s) => s.part === prop.slide), prop.slides);
  } catch (e: any) {
    return { base, pkg: null, problem: e?.message ?? String(e), changes: [], also: [], stale, first: -1 };
  }
  const problem = saveProblem(p, base);
  return { base, pkg: problem ? null : p, problem: problem && `This wouldn't save, so it isn't offered: ${problem}`, changes: deckDiff(base, p), also: alsoWritten(base, p), stale, first };
}
/** Put it in, as one step (the panel and the sequence test both go through this): typing ends first through the
 *  editor's own path (`settle`: what was typed committed, an empty box it was in taken away, as on any click away),
 *  and that deck is the base. The very copy the preview was read from goes in (`install`, one undo step) only when it
 *  was worked out on that base; else the change is worked out again on it and returned, to be shown before anything
 *  goes in. Nothing that can change the deck runs after `install` (going to a new slide included: typing has ended). */
export function putIn(plan: Plan, prop: Proposal, settle: () => Pkg, install: (next: Pkg, first: number) => void): Plan | null {
  const base = settle();
  if (plan.base !== base) return planFor(base, prop);
  if (plan.pkg) install(plan.pkg, plan.first);
  return null;
}
const phsOf = (x: X | undefined) => deep(first(first(x, "p:cSld"), "p:spTree"), "p:ph");
/** The deck's own layout for a title and a content box: the slide's own layout when it is one, else its master's
 *  "Title and Content" (type obj), else any of that master's with a title and a body; null when the deck has none. */
export function contentLayout(pkg: Pkg, index: number): string | null {
  const info = deckInfo(pkg), here = info.slides[index]?.layout, master = info.layouts.find((l) => l.part === here)?.master;
  const fits = (part: string) => { const ph = phsOf(xmlOf(pkg, part)); return ph.some((x) => x.attrs.type === "title") && ph.some((x) => !x.attrs.type || x.attrs.type === "body" || x.attrs.type === "obj"); };
  const ofMaster = info.layouts.filter((l) => !master || l.master === master);
  return [here ? info.layouts.find((l) => l.part === here && l.type === "obj") : undefined, ofMaster.find((l) => l.type === "obj"), ofMaster.find((l) => fits(l.part)), info.layouts.find((l) => fits(l.part))].find((l) => l && fits(l.part))?.part ?? null;
}
/** New slides after slide `index` (0-based), each from the deck's own title-and-content layout: its title in the title
 *  placeholder, its points as the content box's paragraphs, its notes as speaker notes. The deck and the first new
 *  slide's index. */
function newSlides(pkg: Pkg, index: number, slides: NewSlide[]): [Pkg, number] {
  const layout = contentLayout(pkg, index);
  if (!layout) throw new Error("This deck has no layout with a title and a content box, so no slides were made.");
  let p = pkg;
  slides.forEach((s, n) => {
    const at = index + 1 + n;
    p = E.addSlide(p, layout, at);
    const part = deckInfo(p).slides[at].part, shapes = slideModel(p, at, true).shapes.filter((x) => x.layer === 2 && x.kind === "sp");
    const title = shapes.find(isTitle), body = shapes.find((x) => x.kind === "sp" && (x.ph === "body" || x.ph === "obj"));
    if (title && s.title) p = E.setParas(p, part, title.key, parasFromText(s.title.replace(/\n+/g, " ")));
    if (body && s.points.length) p = E.setParas(p, part, body.key, parasFromText(s.points.map((x) => x.replace(/\n+/g, " ")).join("\n")));
    if (s.notes) p = E.setNotes(p, part, s.notes);
  });
  return [p, index + 1];
}

// ── What a change does, read from the two decks ──
const looks = (ps: EPara[]) => JSON.stringify(ps.map((p) => [p.pPr, p.end, p.runs.map((r) => [r.text, r.rPr, !!r.br, r.fld ?? null, r.raw ?? null])]));
/** The shapes with a text body on a slide, by id: their name and paragraphs. */
function texts(x: X | undefined): Map<string, { name: string; paras: EPara[] }> {
  const out = new Map<string, { name: string; paras: EPara[] }>();
  for (const sp of deep(x, "p:sp")) { const id = E.shapeId(sp), tb = first(sp, "p:txBody"); if (id && tb) out.set(id, { name: deep(sp, "p:cNvPr")[0]?.attrs.name || "A shape", paras: readParas(tb) }); }
  return out;
}
/** A slide's XML with every text body's paragraphs taken out: what changes outside its words. */
function outside(x: X | undefined): string {
  if (!x) return "";
  const c = clone(x);
  for (const tb of deep(c, "p:txBody")) tb.kids = tb.kids.filter((k) => !isX(k) || k.tag !== "a:p");
  return writeEl(c);
}
/** Everything that differs between two decks, slide by slide: new slides, shapes whose words or their look changed,
 *  speaker notes, and anything else on a slide. */
export function deckDiff(a: Pkg, b: Pkg): Change[] {
  const out: Change[] = [], had = new Set(deckInfo(a).slides.map((s) => s.part)), lay = new Map(deckInfo(b).layouts.map((l) => [l.part, l.name]));
  deckInfo(b).slides.forEach((s, n) => {
    const notes = (q: Pkg) => (had.has(s.part) || q === b ? E.notesOf(q, s.part) ?? [] : []);
    if (!had.has(s.part)) { out.push({ kind: "slide", slide: n, layout: lay.get(s.layout ?? "") ?? "a layout", shapes: [...texts(xmlOf(b, s.part)).values()].filter((t) => parasWords(t.paras).trim()), notes: notes(b) }); return; }
    const xa = xmlOf(a, s.part), xb = xmlOf(b, s.part);
    if (xa !== xb) {
      const ta = texts(xa);
      for (const [id, t] of texts(xb)) { const was = ta.get(id); if (!was || looks(was.paras) !== looks(t.paras)) out.push({ kind: "shape", slide: n, name: t.name, before: was?.paras ?? [], after: t.paras }); }
      if (outside(xa) !== outside(xb)) out.push({ kind: "other", slide: n, what: "Something on the slide besides its words changes." });
    }
    const na = notes(a), nb = notes(b);
    if (looks(na) !== looks(nb)) out.push({ kind: "notes", slide: n, before: na, after: nb });
  });
  return out;
}
/** The parts a change writes besides the slides and notes it shows, in plain words. */
export function alsoWritten(a: Pkg, b: Pkg): string[] {
  const names = [...new Set([...Object.keys(a.over), ...Object.keys(b.over)])].filter((n) => a.over[n] !== b.over[n]);
  const shown = new Set(deckInfo(b).slides.flatMap((s) => [s.part, s.notes ?? ""]));
  const said = new Set<string>();
  for (const n of names) {
    if (shown.has(n)) continue;
    said.add(n === "ppt/presentation.xml" ? "the presentation's list of slides"
      : n === "[Content_Types].xml" ? "the package's list of parts"
      : /_rels\//.test(n) ? "the links between parts"
      : n.startsWith("docProps/") ? "the document's properties (its slide count)"
      : /notesMaster/.test(n) ? "a notes master (the deck had none)"
      : /theme/.test(n) ? "the notes master's theme"
      : n);
  }
  return [...said];
}

/** Word by word, what changes between two texts (for the preview: struck words out, marked words in). */
export type WordOp = { op: "keep" | "del" | "ins"; text: string };
export function wordOps(a: string, b: string): WordOp[] {
  const A = a.split(/(\s+)/).filter(Boolean), B = b.split(/(\s+)/).filter(Boolean);
  if (A.length * B.length > 4_000_000) return [{ op: "del", text: a }, { op: "ins", text: b }];
  const L = Array.from({ length: A.length + 1 }, () => new Int32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: WordOp[] = [], push = (op: WordOp["op"], text: string) => { const last = out[out.length - 1]; if (last?.op === op) last.text += text; else out.push({ op, text }); };
  let i = 0, j = 0;
  while (i < A.length && j < B.length) { if (A[i] === B[j]) { push("keep", A[i]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) push("del", A[i++]); else push("ins", B[j++]); }
  while (i < A.length) push("del", A[i++]);
  while (j < B.length) push("ins", B[j++]);
  // (read as a whole: the white space between two changes goes with them, and each stretch of changes is its old words
  // struck, then its new ones, never one word of each in turn)
  const merged: WordOp[] = [];
  let del = "", ins = "";
  const flush = () => { if (del) merged.push({ op: "del", text: del }); if (ins) merged.push({ op: "ins", text: ins }); del = ins = ""; };
  out.forEach((o, k) => {
    if (o.op === "keep" && /^\s+$/.test(o.text) && (del || ins) && k + 1 < out.length && out[k + 1].op !== "keep") { del += o.text; ins += o.text; return; }
    if (o.op === "keep") { flush(); merged.push(o); } else if (o.op === "del") del += o.text; else ins += o.text;
  });
  flush();
  return merged;
}
void elsOf;
