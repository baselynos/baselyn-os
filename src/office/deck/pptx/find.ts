// Find and replace across a deck: the words of every shape on every slide (inside groups too, hidden slides too), every
// table cell, and the speaker notes. A replacement goes into the run where the match starts, so it takes that run's
// look (as in PowerPoint); what the match covers in the runs after it is taken out. A match never crosses a line break
// or a kept piece (an equation). Text PowerPoint keeps in two forms (mc:AlternateContent) and SmartArt are searched by
// neither find nor replace here: changing one form alone would leave the other saying something else. Pure.
import { RT, relOfType, slideRefs, xmlOf, type Pkg } from "./pkg.ts";
import { notesOf, setNotes, setParas, treeOf } from "./edit.ts";
import { readParas, type EPara } from "./text.ts";
import { deep, elsOf, every, first, type X } from "./xml.ts";

export type FindOpts = { caseful?: boolean; words?: boolean };
/** One match: on slide `slide`, in the text body numbered `body` there (in slide order; the notes come last, with
 *  `notes`), paragraph `para`, characters `from`–`to` (a line break counting one). */
export type Hit = { slide: number; body: number; key: string; cell?: string; notes?: boolean; para: number; from: number; to: number };
type Body = { key: string; cell?: string; paras: EPara[] };

// every text body on a slide, with the key (and table cell) that reaches it, in the order they're drawn
function bodies(slide: X): Body[] {
  const out: Body[] = [];
  const walk = (parent: X, prefix: string) => elsOf(parent).forEach((e, i) => {
    const key = `${prefix}${i}`;
    if (e.tag === "p:sp") { const tb = first(e, "p:txBody"); if (tb) out.push({ key, paras: readParas(tb) }); }
    else if (e.tag === "p:grpSp") walk(e, `${key}/`);
    else if (e.tag === "p:graphicFrame") {
      every(deep(e, "a:tbl")[0], "a:tr").forEach((tr, r) => every(tr, "a:tc").forEach((tc, c) => {
        const tb = first(tc, "a:txBody");
        if (tb && !tc.attrs.hMerge && !tc.attrs.vMerge) out.push({ key, cell: `${r}:${c}`, paras: readParas(tb) });
      }));
    }
  });
  walk(treeOf(slide), "");
  return out;
}
const OBJ = "￼";
const flat = (p: EPara) => p.runs.map((r) => (r.br ? "\n" : r.raw ? OBJ : r.text)).join("");
const wordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);
/** A string folded for matching without case, with where each piece of the fold came from in the original: lower-casing
 *  can change a string's length ("İ" becomes two code units), so offsets found in the fold are never used on the
 *  original directly. `from[k]` is the original offset of the character that folded unit k came from; `edge[k]` says a
 *  character's fold starts at k. */
function fold(s: string): { text: string; from: number[]; edge: boolean[] } {
  let text = "";
  const from: number[] = [], edge: boolean[] = [];
  for (let i = 0; i < s.length;) {
    const cp = s.codePointAt(i)!, ch = String.fromCodePoint(cp), low = ch.toLowerCase();
    for (let k = 0; k < low.length; k++) { from.push(i); edge.push(k === 0); }
    text += low;
    i += ch.length;
  }
  from.push(s.length); edge.push(true);
  return { text, from, edge };
}
/** Where `q` is in `text`: [from, to) pairs of the original text, never across a line break or a kept piece. Without
 *  match case, a match must begin and end on whole characters of the original. */
export function matches(text: string, q: string, o: FindOpts = {}): [number, number][] {
  if (!q) return [];
  const out: [number, number][] = [];
  const keep = (i: number, j: number) => {
    if (/[\n\ufffc]/.test(text.slice(i, j))) return;
    if (o.words && (wordChar(text[i - 1]) || wordChar(text[j]))) return;
    out.push([i, j]);
  };
  if (o.caseful) {
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + Math.max(1, q.length))) keep(i, i + q.length);
    return out;
  }
  const hay = fold(text), needle = fold(q).text;
  for (let i = hay.text.indexOf(needle); i >= 0; i = hay.text.indexOf(needle, i + Math.max(1, needle.length))) {
    const j = i + needle.length;
    if (!hay.edge[i] || !hay.edge[j]) continue; // half of a character's fold isn't a match
    keep(hay.from[i], hay.from[j]);
  }
  return out;
}

export function findAll(pkg: Pkg, q: string, o: FindOpts = {}): Hit[] {
  const hits: Hit[] = [];
  if (!q) return hits;
  slideRefs(pkg).forEach((s, slide) => {
    const x = xmlOf(pkg, s.part);
    if (!x) return;
    const bs = bodies(x);
    bs.forEach((b, body) => b.paras.forEach((p, para) => { for (const [from, to] of matches(flat(p), q, o)) hits.push({ slide, body, key: b.key, cell: b.cell, para, from, to }); }));
    (notesOf(pkg, s.part) ?? []).forEach((p, para) => { for (const [from, to] of matches(flat(p), q, o)) hits.push({ slide, body: bs.length, key: "", notes: true, para, from, to }); });
  });
  return hits;
}
/** Where a hit is in reading order, to compare: slide, then text body, then paragraph, then character. */
export const before = (a: Pick<Hit, "slide" | "body" | "para" | "from">, b: Pick<Hit, "slide" | "body" | "para" | "from">) =>
  a.slide - b.slide || a.body - b.body || a.para - b.para || a.from - b.from;

/** The paragraphs with the matches replaced: all of them, or only the one starting at `only`. */
export function replaceIn(paras: EPara[], q: string, by: string, o: FindOpts = {}, only?: { para: number; from: number }): [EPara[], number] {
  let n = 0;
  const out = paras.map((p, pi) => {
    if (only && only.para !== pi) return p;
    const ms = matches(flat(p), q, o).filter(([from]) => !only || from === only.from);
    if (!ms.length) return p;
    n += ms.length;
    const runs = p.runs.map((r) => ({ ...r })); // a run left empty isn't written (text.ts); the end mark keeps the look
    for (const [from, to] of ms.reverse()) {
      let off = 0, placed = false;
      for (const r of runs) {
        const len = r.br || r.raw ? 1 : r.text.length, a = off, b = off + len;
        off = b;
        if (r.br || r.raw || b <= from || a >= to) continue;
        r.text = r.text.slice(0, Math.max(from, a) - a) + (placed ? "" : by) + r.text.slice(Math.min(to, b) - a);
        placed = true;
      }
    }
    return { ...p, runs };
  });
  return [out, n];
}

/** Replace one match (where `hit` says), if it's still there; the deck as it was otherwise. */
export function replaceHit(pkg: Pkg, hit: Hit, q: string, by: string, o: FindOpts = {}): Pkg {
  const s = slideRefs(pkg)[hit.slide];
  if (!s) return pkg;
  if (hit.notes) {
    const notes = notesOf(pkg, s.part);
    if (!notes) return pkg;
    const [paras, n] = replaceIn(notes, q, by, o, hit);
    return n ? setNotes(pkg, s.part, paras) : pkg;
  }
  const b = bodies(xmlOf(pkg, s.part)!).find((x) => x.key === hit.key && x.cell === hit.cell);
  if (!b) return pkg;
  const [paras, n] = replaceIn(b.paras, q, by, o, hit);
  return n ? setParas(pkg, s.part, b.key, paras, b.cell) : pkg;
}

/** Replace every match in the deck (shapes, table cells, notes): the new deck and how many were replaced. */
export function replaceAll(pkg: Pkg, q: string, by: string, o: FindOpts = {}): [Pkg, number] {
  let p = pkg, total = 0;
  if (!q) return [p, 0];
  for (const s of slideRefs(pkg)) {
    const x = xmlOf(p, s.part);
    if (!x) continue;
    for (const b of bodies(x)) {
      const [paras, n] = replaceIn(b.paras, q, by, o);
      if (n) { p = setParas(p, s.part, b.key, paras, b.cell); total += n; }
    }
    const notes = relOfType(p, s.part, RT.notes) ? notesOf(p, s.part) : null;
    if (notes) { const [paras, n] = replaceIn(notes, q, by, o); if (n) { p = setNotes(p, s.part, paras); total += n; } }
  }
  return [p, total];
}
