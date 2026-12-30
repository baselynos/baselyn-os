// A text body (a:txBody) as editable paragraphs and runs that keep their own XML properties (a:pPr, a:rPr). Typing
// changes the words; the formatting buttons change one attribute or child of those properties and leave everything else
// in them (kerning, language, links, effects…) as PowerPoint wrote it. Order of children follows the schema
// (ECMA-376 Part 1 §21.1.2: CT_TextParagraphProperties, CT_TextCharacterProperties). Pure.
import { clone, el, every, first, isX, put, type X } from "./xml.ts";

// from: the a:r or a:br it was read from (a piece of it kept, split or joined): written as that element patched, its
// own attributes and every child nothing here models (anything but its a:rPr and a:t) kept
export type ERun = { text: string; rPr: X | null; br?: boolean; fld?: X | null; raw?: X; from?: X };
// src: the a:p it was read from; written back exactly as it was while nothing in it has changed, else as that element
// patched (its own attributes kept: mc:Ignorable, a vendor's; what's inside it nothing models rides along as a piece)
export type EPara = { pPr: X | null; runs: ERun[]; end: X | null; src?: X };

export const PPR_ORDER = ["a:lnSpc", "a:spcBef", "a:spcAft", "a:buClrTx", "a:buClr", "a:buSzTx", "a:buSzPct", "a:buSzPts", "a:buFontTx", "a:buFont", "a:buNone", "a:buAutoNum", "a:buChar", "a:buBlip", "a:tabLst", "a:defRPr", "a:extLst"] as const;
export const RPR_ORDER = ["a:ln", "a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill", "a:effectLst", "a:effectDag", "a:highlight", "a:uLnTx", "a:uLn", "a:uFillTx", "a:uFill", "a:latin", "a:ea", "a:cs", "a:sym", "a:hlinkClick", "a:hlinkMouseOver", "a:rtl", "a:extLst"] as const;
const FILLS = ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"];
const BULLETS = ["a:buNone", "a:buAutoNum", "a:buChar", "a:buBlip"];

/** The paragraphs of a text body. Each run keeps its source: a:r, a:br or a:fld (a field stays a field while its text is unchanged). */
export function readParas(txBody: X | undefined): EPara[] {
  return every(txBody, "a:p").map((p) => {
    const runs: ERun[] = [];
    for (const k of p.kids) {
      if (!isX(k)) continue;
      if (k.tag === "a:r") runs.push({ text: textOfT(first(k, "a:t")), rPr: first(k, "a:rPr") ?? null, from: k });
      else if (k.tag === "a:br") runs.push({ text: "", br: true, rPr: first(k, "a:rPr") ?? null, from: k });
      else if (k.tag === "a:fld") runs.push({ text: textOfT(first(k, "a:t")), rPr: first(k, "a:rPr") ?? null, fld: k });
      // anything else inside a paragraph (an equation in mc:AlternateContent, a newer element) rides along untouched
      else if (k.tag !== "a:pPr" && k.tag !== "a:endParaRPr") runs.push({ text: "", rPr: null, raw: k });
    }
    return { pPr: first(p, "a:pPr") ?? null, runs, end: first(p, "a:endParaRPr") ?? null, src: p };
  });
}
// what a paragraph read from `src` holds, to tell an untouched one from a changed one
const shapeOf = (p: Pick<EPara, "pPr" | "runs" | "end">) => JSON.stringify([p.pPr, p.end, p.runs.map((r) => [r.text, r.rPr, !!r.br, r.fld ?? null, r.raw ?? null])]);
const asRead = new WeakMap<X, string>();
const untouched = (p: EPara) => { if (!p.src) return false; let w = asRead.get(p.src); if (w === undefined) asRead.set(p.src, (w = shapeOf(readParas({ tag: "x", attrs: {}, kids: [p.src] })[0]))); return w === shapeOf(p); };
const textOfT = (t: X | undefined) => (t ? t.kids.map((k) => (typeof k === "string" ? k : "")).join("") : "");

/** Write paragraphs back into a text body (its bodyPr and lstStyle stay). An element nobody touched goes back as it
 *  was, never dropped (an empty run too), joined with another or rebuilt: a paragraph nothing changed in exactly, and
 *  in one that changed, a run whose words and look are its own. One that's touched is that element patched (its own
 *  attributes and children kept), wherever it goes (a split, a join): its names mean what they meant there (xml.ts:
 *  a prefix stands for one namespace everywhere). Runs side by side are one only when they're one run's element, or
 *  words typed. */
export function writeParas(txBody: X, paras: EPara[]) {
  const keep = txBody.kids.filter((k) => !isX(k) || k.tag !== "a:p");
  const ps = (paras.length ? paras : [{ pPr: null, runs: [], end: null } as EPara]).map((p) => {
    // a paragraph nothing changed in goes back exactly as it was
    if (untouched(p)) return clone(p.src!);
    const kids: X[] = [];
    if (p.pPr) kids.push(clone(p.pPr));
    let last: X | null = null, lastFrom: X | undefined;
    for (const r of p.runs) {
      if (r.raw) { kids.push(clone(r.raw)); last = null; continue; }
      if (r.br) { kids.push(patched(r.from, "a:br", r.rPr ? clone(r.rPr) : el("a:rPr", { lang: "en-US", dirty: "0" }), null)); last = null; continue; }
      // a field stays a field while its words are its own (formatting it changes its a:rPr, not what it is), even
      // when it has no words cached
      if (r.fld && textOfT(first(r.fld, "a:t")) === r.text) {
        const f = clone(r.fld);
        if (r.rPr) { const rp = asRPr(r.rPr), i = f.kids.findIndex((k) => isX(k) && k.tag === "a:rPr"); if (i >= 0) f.kids[i] = rp; else f.kids.unshift(rp); }
        kids.push(f); last = null; continue;
      }
      // a run of the file's that nothing changed (its words, its look; an empty one too) goes back as it was
      const own = r.from && r.text === textOfT(first(r.from, "a:t")) && r.rPr === (first(r.from, "a:rPr") ?? null);
      if (!r.text && !r.from) continue;
      const rPr = r.rPr ? asRPr(r.rPr) : el("a:rPr", { lang: "en-US", dirty: "0" });
      // (joined to the run before when it looks the same and they aren't two elements of the file's: words typed join
      // the run they're typed against, the element it is; two runs of the file stay two, whatever they hold)
      if (r.text && last && same(first(last, "a:rPr") ?? null, rPr) && (r.from === lastFrom || !r.from || !lastFrom)) {
        const text = textOfT(first(last, "a:t")) + r.text;
        if (!lastFrom && r.from) { const made = patched(r.from, "a:r", rPr, text); kids[kids.length - 1] = made; [last, lastFrom] = [made, r.from]; }
        else first(last, "a:t")!.kids = [text];
        continue;
      }
      const made = own ? clone(r.from!) : patched(r.from, "a:r", rPr, r.text);
      kids.push(made);
      [last, lastFrom] = r.text ? [made, r.from] : [null, undefined];
    }
    kids.push(p.end ? clone(p.end) : el("a:endParaRPr", { lang: "en-US", dirty: "0" }));
    return { tag: "a:p", attrs: p.src ? { ...p.src.attrs } : {}, kids };
  });
  // paragraphs go where the first one was (after bodyPr and lstStyle)
  const at = keep.findIndex((k) => isX(k) && k.tag !== "a:bodyPr" && k.tag !== "a:lstStyle");
  txBody.kids = at < 0 ? [...keep, ...ps] : [...keep.slice(0, at), ...ps, ...keep.slice(at)];
}
const asRPr = (x: X): X => ({ tag: "a:rPr", attrs: { ...x.attrs }, kids: x.kids.map((k) => (typeof k === "string" ? k : clone(k))) });
// a run's or a break's own element with its look and words put in (a new one when there's none): its attributes, its
// a:t's, and every child but its a:rPr and a:t, where they were
function patched(from: X | undefined, tag: string, rPr: X, text: string | null): X {
  if (!from) return el(tag, {}, text === null ? [rPr] : [rPr, el("a:t", {}, [text])]);
  const kids: X[] = [];
  let hadR = false, hadT = false;
  for (const k of from.kids) {
    if (!isX(k)) continue;
    if (k.tag === "a:rPr") { kids.push(rPr); hadR = true; } else if (k.tag === "a:t") { if (text !== null) kids.push({ tag: "a:t", attrs: { ...k.attrs }, kids: [text] }); hadT = true; } else kids.push(clone(k));
  }
  if (!hadR) kids.unshift(rPr);
  if (text !== null && !hadT) kids.splice(kids.indexOf(rPr) + 1, 0, el("a:t", {}, [text]));
  return { tag: from.tag, attrs: { ...from.attrs }, kids };
}
const same = (a: X | null, b: X | null) => JSON.stringify(a) === JSON.stringify(b);

/** A field with the words it shows now as its cached value (a slide number after the slide moved): still a field.
 *  Showing what it already had, it's the field itself, so a paragraph nothing changed in stays exactly as it was. */
export function fieldShowing(fld: X, text: string): X {
  if (textOfT(first(fld, "a:t")) === text) return fld;
  const f = clone(fld), t = first(f, "a:t");
  if (t) t.kids = [text]; else f.kids.push(el("a:t", {}, [text]));
  return f;
}
/** Line breaks typed or pasted inside a run ("\n" in its words) become new paragraphs like the one they're in. A kept
 *  piece (an equation: no words of its own), a field (an empty one too: nothing cached is still a field), a line break
 *  and an empty run of the file's (kept for what else it holds) stay whatever their text; only a plain run with no
 *  words of its own making is let go. */
export function splitBreaks(paras: EPara[]): EPara[] {
  const out: EPara[] = [];
  for (const p of paras) {
    let cur: EPara = { ...p, runs: [] };
    for (const r of p.runs) {
      const parts = r.br || r.raw ? [r.text] : r.text.split("\n");
      parts.forEach((t, i) => { if (i) { out.push(cur); cur = { ...p, runs: [] }; } if (t || r.br || r.raw || ((r.fld || r.from) && parts.length === 1)) cur.runs.push({ ...r, text: t, fld: i || parts.length > 1 ? null : r.fld }); });
    }
    out.push(cur);
  }
  return out;
}
/** Plain text of the paragraphs (line breaks inside a paragraph as \u000b, paragraphs joined with \n). */
export const parasText = (ps: EPara[]) => ps.map((p) => p.runs.map((r) => (r.br ? "\u000b" : r.text)).join("")).join("\n");
/** Paragraphs from plain text, every run taking the first run's properties (notes, a new text box). */
export function parasFromText(text: string, like?: EPara): EPara[] {
  const rPr = like?.runs.find((r) => r.rPr)?.rPr ?? null;
  return text.split("\n").map((line) => ({ pPr: like?.pPr ?? null, end: like?.end ?? null, runs: line.split("\u000b").flatMap((t, i) => [...(i ? [{ text: "", br: true, rPr }] : []), { text: t, rPr }]) }));
}

/** Plain text edited (speaker notes, a comment or a reply, a shape's words the helper rewrote: a paragraph or a line
 *  break per line) back into paragraphs that keep what they had, by one character diff over the whole text body
 *  (editHunks): paragraph ends and line breaks are characters, and a field's words go as one. Every character kept
 *  keeps its run: its properties, and its field while all of the field's words are kept with nothing typed inside them
 *  (else what's left of them is words in the field's look). Words typed take the run they're typed into: inside a run,
 *  that run; at a boundary, the run before them; typed over words, the first replaced one's; at a paragraph's start,
 *  that paragraph's first words'; whole paragraphs put in after another, the look its words end with. A paragraph's
 *  properties go with its end: a new one is like the paragraph it was typed in (whole paragraphs put in after another,
 *  like that one). A piece with no words of its own (an equation, an empty field) stays where it was among the words
 *  kept, before what's typed at its place and after what's typed over it; it goes only when its paragraph's words all
 *  went with a line end. A paragraph nothing changed in goes back exactly as it was. An edit too big to diff
 *  (DIFF_MAX) is refused with a sentence, never written flat. */
export function parasFromEdit(old: EPara[], text: string): EPara[] {
  if (!old.length) return parasFromText(text);
  // the old body as units over its characters `a`: a run's words, a field's words, a line break, a paragraph's end (the
  // last one's too, as the edited text is read with a line end after it); pieces sit at a place between characters
  const units: Unit[] = [], a: number[] = [], pieces = new Map<number, Unit[]>(), ls: number[] = [], le: number[] = [];
  old.forEach((para, p) => {
    ls.push(a.length);
    para.runs.forEach((r, ri) => {
      const s = a.length;
      if (r.br) { units.push({ kind: "br", p, ri, run: r, s, n: 1 }); a.push(10); }
      else if (isPiece(r) || !r.text) pieces.set(s, [...(pieces.get(s) ?? []), { kind: "piece", p, ri, run: r, s, n: 0 }]);
      else { for (const c of r.text) a.push(c.codePointAt(0)!); units.push({ kind: r.fld ? "fld" : "run", p, ri, run: r, s, n: a.length - s }); }
    });
    le.push(a.length);
    units.push({ kind: "end", p, ri: para.runs.length, run: null, s: a.length, n: 1 }); a.push(10);
  });
  const b: number[] = [];
  for (const c of text) b.push(c.codePointAt(0)!);
  b.push(10);
  const at = new Int32Array(a.length);
  units.forEach((u, i) => at.fill(i, u.s, u.s + u.n));
  const U = (i: number): Unit | null => (i >= 0 && i < a.length ? units[at[i]] : null);
  const isEnd = (i: number) => U(i)?.kind === "end";
  const paraAt = new Int32Array(a.length), fields: [number, number][] = [];
  for (const u of units) { paraAt.fill(u.p, u.s, u.s + u.n); if (u.kind === "fld") fields.push([u.s, u.s + u.n]); }
  const hunks = bodyHunks(a, b, fields, paraAt);
  // (a change moved only from one token's edge to another's: never into a word)
  // (a field one token: never an edge inside it)
  const edges = (x: number[], atoms?: [number, number][]) => { const m = new Uint8Array(x.length + 1); for (const [s, e] of tokensOf(x, atoms)) m[s] = m[e] = 1; return m; };
  const edgeA = edges(a, fields), edgeB = edges(b);
  // An insertion or a deletion can often sit in more than one place with the same result (" there" after "Hello" or
  // "there " before "world"; a line put in at one line's end or the next one's start): each goes where it breaks no
  // field and passes no piece; as whole paragraphs at a paragraph's start when it holds a line end; else as far on as
  // it goes. A change in place stays where it is.
  const fstart = new Int32Array(a.length + 1); // fields starting before each place
  for (let i = 0; i < a.length; i++) fstart[i + 1] = fstart[i] + (U(i)!.kind === "fld" && U(i)!.s === i ? 1 : 0);
  const cuts = (s: number, e: number) => (s < e ? fstart[e] - fstart[s] + (U(s)!.kind === "fld" && U(s)!.s < s ? 1 : 0) : U(s - 1)?.kind === "fld" && U(s - 1) === U(s) ? 1 : 0);
  for (let h = 0; h < hunks.length; h++) {
    const [os, oe, ns, ne] = hunks[h], del = os < oe;
    if (del === ns < ne) continue;
    const loA = h ? hunks[h - 1][1] : -1, loB = h ? hunks[h - 1][3] : -1;
    const hiA = h + 1 < hunks.length ? hunks[h + 1][0] : del ? a.length : a.length + 1, hiB = h + 1 < hunks.length ? hunks[h + 1][2] : del ? b.length : b.length + 1;
    // (a deletion moved by k: a[os+k, oe+k) at b[ns+k]; an insertion: b[ns+k, ne+k) at a[os+k])
    const can = (k: number, d: -1 | 1) => {
      const s = os + k, e = oe + k, n0 = ns + k, n1 = ne + k;
      if (d < 0) return s - 1 > loA && n0 - 1 > loB && (del ? a[s - 1] === a[e - 1] && !pieces.has(s - 1) && !pieces.has(e) : b[n0 - 1] === b[n1 - 1] && !pieces.has(s));
      return e + 1 < hiA && n1 + 1 < hiB && (del ? a[s] === a[e] && !pieces.has(s) && !pieces.has(e + 1) : b[n0] === b[n1] && !pieces.has(s + 1));
    };
    let lo = 0, hi = 0;
    while (can(lo, -1)) lo--;
    while (can(hi, 1)) hi++;
    if (lo === hi) continue;
    let best = 0, bestScore = -Infinity;
    for (let k = lo; k <= hi; k++) {
      if (k && (del ? !edgeA[os + k] || !edgeA[oe + k] : !edgeB[ns + k] || !edgeB[ne + k])) continue;
      const s = os + k, e = oe + k, whole = (s === 0 || isEnd(s - 1)) && (del ? isEnd(e - 1) : b[ne + k - 1] === 10);
      const score = -4 * cuts(s, e) + (whole ? 2 : 0);
      if (score >= bestScore) { bestScore = score; best = k; }
    }
    hunks[h] = [os + best, oe + best, ns + best, ne + best];
  }
  const gone = new Uint8Array(a.length), starts = new Uint8Array(a.length + 1);
  for (const [os, oe] of hunks) { gone.fill(1, os, oe); starts[os] = 1; }
  // a field stays one while every character of it is kept and nothing is typed inside it
  const whole = units.map((u) => { if (u.kind !== "fld") return false; for (let i = u.s; i < u.s + u.n; i++) if (gone[i] || (i > u.s && starts[i])) return false; return true; });
  const kept = new Uint8Array(old.length); // paragraphs some of whose words, fields or breaks are kept
  for (const u of units) if (u.kind !== "end" && gone.subarray(u.s, u.s + u.n).includes(0)) kept[u.p] = 1;
  // a piece goes when its paragraph had words and one change took all of them and a line end with them
  const dropped = (u: Unit) => { const p = u.p, hk = hunks.find(([os, oe]) => os < oe && os <= u.s && u.s <= oe); return !!hk && le[p] > ls[p] && hk[0] <= ls[p] && hk[1] >= le[p] && (hk[0] < ls[p] || hk[1] > le[p]); };
  const out: EPara[] = [];
  let runs: ERun[] = [], from = -1, open: { u: Unit; r: ERun; next: number } | null = null;
  const add = (r: ERun, p: number) => { runs.push(r); open = null; if (p >= 0 && from < 0) from = p; };
  const close = (p: number, own: boolean) => {
    // a paragraph's own end keeps its properties; one whose words all went, closing words from an earlier paragraph
    // whose end went (a last paragraph deleted with the line end before it), gives them that paragraph's
    const k = own && !kept[p] && from >= 0 && from < p ? from : p, src = old[k];
    // (a paragraph split off one is that one's element too, written with what it had: its attributes; one joined to
    // another is the other's, its runs keeping their own elements)
    out.push(own ? { pPr: src.pPr, runs, end: src.end, ...(src.src ? { src: src.src } : {}) } : { pPr: old[p].pPr, runs, end: old[p].end ?? endOf(look), ...(old[p].src ? { src: old[p].src } : {}) });
    runs = []; from = -1; open = null;
  };
  let look: X | null = null; // the look of what's being typed: a new paragraph's end takes it when the one split has none
  const typeIn = ([os, oe, ns, ne]: Hunk) => {
    if (ns === ne) return;
    const before = U(os - 1), over = os < oe ? U(os) : null, after = U(os), paras = b[ne - 1] === 10;
    // typed over words: the first one's run (as typing over a selection); else where it's typed (lookAt): after a word,
    // a field or a line break, theirs; whole paragraphs after one, the look at that one's end; at a start, what's first
    // (and in that run's own element: typing into a run, or over one, keeps the run)
    const at_ = (q: number, i: number) => lookFrom(old[q].runs, i, old[q].end);
    const { rPr, run } = over?.kind === "run" || over?.kind === "fld" ? { rPr: over.run!.rPr, run: over.run }
      : before && before.kind !== "end" ? at_(before.p, before.ri + 1)
      : before && paras ? at_(before.p, old[before.p].runs.length)
      : at_(after ? after.p : old.length - 1, 0);
    look = rPr;
    const like = over ? over.p : before && (before.kind !== "end" || paras) ? before.p : after ? after.p : old.length - 1, el_ = typedFrom(run);
    let t = "";
    for (let j = ns; j < ne; j++) { if (b[j] !== 10) { t += String.fromCodePoint(b[j]); continue; } if (t) add({ text: t, rPr, ...el_ }, -1); t = ""; close(like, false); }
    if (t) add({ text: t, rPr, ...el_ }, -1);
  };
  let h = 0;
  for (let i = 0; i <= a.length; i++) {
    // pieces here go before what's typed here, but after whole paragraphs put in at a paragraph's start: they're the
    // next paragraph's
    const hk = h < hunks.length && hunks[h][0] === i ? hunks[h] : null, ahead = !!hk && hk[0] === hk[1] && hk[2] < hk[3] && b[hk[3] - 1] === 10 && (i === 0 || isEnd(i - 1));
    if (ahead) typeIn(hunks[h++]);
    for (const u of pieces.get(i) ?? []) if (!dropped(u)) add({ ...u.run! }, u.p);
    if (h < hunks.length && hunks[h][0] === i) typeIn(hunks[h++]);
    if (i === a.length || gone[i]) continue;
    const u = units[at[i]];
    if (u.kind === "end") close(u.p, true);
    else if (u.kind === "br") add({ ...u.run! }, u.p);
    else if (whole[at[i]]) { if (i === u.s) add({ ...u.run! }, u.p); }
    else if (open && open.u === u && open.next === i) { open.r.text += String.fromCodePoint(a[i]); open.next++; }
    else { const r: ERun = { text: String.fromCodePoint(a[i]), rPr: u.run!.rPr, ...(u.run!.from ? { from: u.run!.from } : {}) }; add(r, u.p); open = { u, r, next: i + 1 }; }
  }
  if (runs.length) close(old.length - 1, false); // (never: the edited text ends with a line end, as the body does)
  return out;
}
type Unit = { kind: "run" | "fld" | "br" | "end" | "piece"; p: number; ri: number; run: ERun | null; s: number; n: number };
/** The look words typed take at a place in a paragraph: between runs[i - 1] and runs[i] (inside a run, as after it).
 *  One rule wherever words are typed (on a slide, in notes and comments, the helper's rewrites): what's right before
 *  them, a run of words, a field, or a line break with a look of its own (pieces with no words passed over); at the
 *  paragraph's start, what's right after; in an empty paragraph, its end (a:endParaRPr). */
export const lookAt = (runs: ERun[], i: number, end: X | null): X | null => lookFrom(runs, i, end).rPr;
/** lookAt's look and the run it's that of (null: the paragraph's end's). Words typed in the look of a run of words are
 *  typed into that run: they go in its own element (`typedFrom`). */
export function lookFrom(runs: ERun[], i: number, end: X | null): { rPr: X | null; run: ERun | null } {
  const has = (r: ERun) => !isPiece(r) && (r.br ? !!r.rPr : !!r.text);
  for (let k = Math.min(i, runs.length) - 1; k >= 0; k--) if (has(runs[k])) return { rPr: runs[k].rPr, run: runs[k] };
  for (let k = Math.max(0, i); k < runs.length; k++) if (has(runs[k])) return { rPr: runs[k].rPr, run: runs[k] };
  return { rPr: endLook(end), run: null };
}
/** The element words typed in a run's look go in: that run's own, when it's a run of words (not a field's or a line
 *  break's look). */
export const typedFrom = (run: ERun | null | undefined): { from: X } | {} => (run && run.from && !run.br && !run.fld && !run.raw ? { from: run.from } : {});
// a new paragraph's end (a:endParaRPr) in the look being typed
const endOf = (rPr: X | null): X | null => (rPr ? { tag: "a:endParaRPr", attrs: { ...rPr.attrs }, kids: rPr.kids } : null);
// ── The diff of a text body: words, then line ends ──
const NL = 10, WORD = /[\p{L}\p{N}\p{M}]/u;
const wordCp = (c: number) => (c < 128 ? (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 : WORD.test(String.fromCodePoint(c)));
const APOS = (c: number) => c === 39 || c === 0x2019;
/** The tokens of a text, as [start, end): a word (letters, digits and marks, an apostrophe between two of them part of
 *  it), and every other character on its own (a space, a punctuation mark, a line end). `atoms` ([start, end), apart):
 *  stretches that are one token each whatever's in them, a word stopping at their edges (a field's words). */
export function tokensOf(x: ArrayLike<number>, atoms: [number, number][] = []): [number, number][] {
  const out: [number, number][] = [], to = new Map(atoms.filter(([s, e]) => e > s));
  for (let i = 0; i < x.length;) {
    const s = i, e = to.get(s);
    if (e !== undefined) { out.push([s, (i = e)]); continue; }
    i++;
    if (wordCp(x[s])) while (i < x.length && !to.has(i) && (wordCp(x[i]) || (APOS(x[i]) && i + 1 < x.length && !to.has(i + 1) && wordCp(x[i + 1])))) i++;
    out.push([s, i]);
  }
  return out;
}
/** The changes from one text body to another (both ending with a line end; `fields`: where the old one's fields' words
 *  are, `para`: the paragraph each character is in), word by word. What's kept is decided in order of what matters:
 *  1. The words, as tokens, a field one token whatever's in it: never split by a pass here, its characters kept all
 *     together or none of them. In the new text a field's words are one token where a diff of what's between the
 *     words kept around it keeps all of them together ("May 1" typed on as "May 1st deadline": the field, then "st
 *     deadline"), and the words are matched again. What the diff keeps is kept where it was, so a field is one by
 *     which it is and where, never by its words ("May 1 " + a field "May 1" + " May 1" keeps its field in the middle,
 *     whatever's typed after). A line end or a space never takes a word's place.
 *  2. Between the words kept, the line ends (each stretch of other tokens there one piece that matches nothing), so a
 *     paragraph's end is never traded for a space; between those, the spaces and punctuation.
 *  3. A kept stretch (line ends aside) is let go when it's a coincidence of a rewrite: when it is no longer, in
 *     characters, than the smaller side of the replacement before it, and than the smaller side of the one after it (a
 *     word typed over on each side, both at least as long as it). What's typed then takes over all of it, in the run of
 *     the first word replaced, as typing over a selection does: "On the slide." rewritten as "Review again" is retyped
 *     whole, never "R" kept from one word and "aga" from another. Again until none goes; never a stretch holding all
 *     of a field's words or every word of a paragraph.
 *  4. Where words were typed over between two things kept, the characters are diffed inside when it's one word for one
 *     word, or when that keeps at least half of each side: a typo fixed in a bold word keeps it bold, two words run
 *     together keep their runs. Otherwise it's typed over whole, but for a field whose words are all kept there; a
 *     field only part of whose characters are kept is typed over whole either way. */
function bodyHunks(a: number[], b: number[], fields: [number, number][], para: Int32Array): Hunk[] {
  // the limit: what's between the unchanged ends, old and new together
  let s0 = 0, e0 = 0;
  while (s0 < a.length && s0 < b.length && a[s0] === b[s0]) s0++;
  while (e0 < a.length - s0 && e0 < b.length - s0 && a[a.length - 1 - e0] === b[b.length - 1 - e0]) e0++;
  if (a.length - s0 - e0 > 0 && b.length - s0 - e0 > 0 && a.length + b.length - 2 * (s0 + e0) > DIFF_MAX) throw new Error(TOO_BIG);
  const str = (x: number[], [s, e]: [number, number]) => { let k = ""; for (let i = s; i < e; i++) k += String.fromCodePoint(x[i]); return k; };
  // (a field one token, its words never apart: in the new text too, where it's in what's the same at either end, and
  // where a first diff finds all of it kept together)
  const TA = tokensOf(a, fields), fa = new Uint8Array(TA.length);
  { const fs = new Set(fields.map(([s]) => s)); TA.forEach(([s], k) => { if (fs.has(s)) fa[k] = 1; }); }
  const names = new Map<string, number>(), name = (x: number[], t: [number, number]) => { const k = str(x, t); let v = names.get(k); if (v === undefined) names.set(k, (v = names.size)); return v; };
  const ia = TA.map((t) => name(a, t));
  let TB: [number, number][] = [], fb = new Uint8Array(0), ib: number[] = [];
  // (what's the same at either end, token by token, a field one: never cut inside one, so "May 1" rewritten as
  // "Meeting: May 1" has its field in the same end, not an "M" in common at the start that takes a piece of it)
  const edge = new Uint8Array(a.length + 1);
  for (const [s, e] of TA) edge[s] = edge[e] = 1;
  let ts = 0, te = 0;
  while (ts < a.length && ts < b.length && a[ts] === b[ts]) ts++;
  while (!edge[ts]) ts--;
  while (te < a.length - ts && te < b.length - ts && a[a.length - 1 - te] === b[b.length - 1 - te]) te++;
  while (!edge[a.length - te]) te--;
  const found = fields.flatMap(([s, e]): [number, number][] => (e <= ts ? [[s, e]] : s >= a.length - te ? [[s + b.length - a.length, e + b.length - a.length]] : []));
  const tokensB = () => { TB = tokensOf(b, found); fb = new Uint8Array(TB.length); ib = TB.map((t) => name(b, t)); const fs = new Set(found.map(([s]) => s)); TB.forEach(([s], k) => { if (fs.has(s)) fb[k] = 1; }); };
  tokensB();
  const nlA = (k: number) => a[TA[k][0]] === NL, nlB = (k: number) => b[TB[k][0]] === NL;
  const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k);
  // kept token pairs [i, j], in order; `match` adds those a diff of these tokens keeps
  const match = (xa: number[], xb: number[], out: [number, number][], ka = (k: number) => ia[k], kb = (k: number) => ib[k]) => {
    let x = 0, y = 0;
    for (const [os, oe, ns, ne] of editHunks(xa.map(ka), xb.map(kb))) { while (x < os) out.push([xa[x++], xb[y++]]); x = oe; y = ne; }
    while (x < xa.length) out.push([xa[x++], xb[y++]]);
  };
  // the characters a diff keeps, as [old, new] places
  const charsKept = (qa: number[], qb: number[]) => {
    const got: [number, number][] = [];
    let x = 0, y = 0;
    for (const [os, oe, ns, ne] of editHunks(qa.map((q) => a[q]), qb.map((q) => b[q]))) { while (x < os) got.push([qa[x++], qb[y++]]); x = oe; y = ne; }
    while (x < qa.length) got.push([qa[x++], qb[y++]]);
    return got;
  };
  // where a field's characters are all kept, one after another: its place in the new text (else -1)
  const fieldIn = (got: [number, number][], [s, e]: [number, number]) => { const mine = got.filter(([q]) => q >= s && q < e); return mine.length === e - s && mine.every(([, q], k) => !k || q === mine[k - 1][1] + 1) ? mine[0][1] : -1; };
  // 1. the words, a field one of them (and the last line end: both end with one, kept)
  let words: [number, number][] = [];
  const wordsOf = () => { words = []; match(range(0, TA.length).filter((k) => fa[k] || wordCp(a[TA[k][0]])), range(0, TB.length).filter((k) => fb[k] || wordCp(b[TB[k][0]])), words); words.push([TA.length - 1, TB.length - 1]); };
  wordsOf();
  // a field no word matched (its words now with others, or with a word run up against it: "May 1" typed on as "May 1st
  // deadline"): where the characters between the words kept on each side of it keep it whole, it's one token there too,
  // and the words are matched again
  // (by a diff of all the characters there, else of their word characters alone, since a space or a mark can pair
  // either way where a word's characters can't: its whole text where its word characters went, in order)
  { const more = found.length;
    let i = 0, j = 0;
    for (const [wi, wj] of words) {
      const fk = range(i, wi).filter((k) => fa[k]);
      if (fk.length) {
        const xa = range(TA[i][0], TA[wi][0]), xb = range(TB[j][0], TB[wj][0]), got = charsKept(xa, xb);
        let byWords: [number, number][] | null = null, after = TB[j][0];
        for (const k of fk) {
          const [s, e] = TA[k];
          let q = fieldIn(got, TA[k]);
          if (q < 0) {
            byWords ??= charsKept(xa.filter((x) => wordCp(a[x])), xb.filter((x) => wordCp(b[x])));
            const ws = range(s, e).filter((x) => wordCp(a[x])), mine = byWords.filter(([x]) => x >= s && x < e);
            const at = ws.length && mine.length === ws.length ? mine[0][1] - (ws[0] - s) : -1;
            q = at >= after && at + e - s <= TB[wj][0] && range(s, e).every((x) => a[x] === b[at + x - s]) ? at : -1;
          }
          if (q >= after) { found.push([q, q + e - s]); after = q + e - s; }
        }
      }
      i = wi + 1; j = wj + 1;
    }
    if (found.length > more) { found.sort((x, y) => x[0] - y[0]); tokensB(); wordsOf(); } }
  // 2. between them the line ends, then between those the spaces and punctuation
  const pairs: [number, number][] = [];
  let i = 0, j = 0, tag = -1;
  for (const [wi, wj] of words) {
    const xa = range(i, wi), xb = range(j, wj), nls: [number, number][] = [];
    // (each stretch of other tokens one piece: first each matching nothing, for as many line ends kept as can be; then
    // by its words, so a line end is kept beside the same words where that keeps as many: "七 \n丆 \n" edited to "七 \n丆万"
    // keeps the first line end, the one after the same space)
    // (by its words, an empty line between two line ends is a piece too, so an empty paragraph stays one)
    const keyOf = (t: string) => -1 - (names.get(`\u0000${t}`) ?? (names.set(`\u0000${t}`, names.size), names.size - 1));
    const piece = (x: number[], nl: (k: number) => boolean, t: [number, number][], src: number[], byText: boolean) => {
      const seq: [number, number][] = []; // [token or -1 for an empty line, key]
      let open = -1, text = "", prevNl = false;
      const done = () => { if (open >= 0) seq.push([open, byText ? keyOf(text) : tag--]); open = -1; text = ""; };
      for (const k of x) { if (nl(k)) { done(); if (prevNl && byText) seq.push([-1, keyOf("")]); seq.push([k, NL]); prevNl = true; } else { if (open < 0) open = k; text += str(src, t[k]); prevNl = false; } }
      done();
      return seq;
    };
    const nlsOf = (byText: boolean) => { const out: [number, number][] = [], sa = piece(xa, nlA, TA, a, byText), sb = piece(xb, nlB, TB, b, byText); match(range(0, sa.length), range(0, sb.length), out, (k) => sa[k][1], (k) => sb[k][1]); return out.map(([x, y]) => [sa[x][0], sb[y][0]] as [number, number]).filter(([k]) => k >= 0 && nlA(k)); };
    const most = nlsOf(false), near = nlsOf(true);
    nls.push(...(near.length === most.length ? near : most));
    let x = i, y = j;
    for (const [ni, nj] of [...nls, [wi, wj] as [number, number]]) {
      match(range(x, ni).filter((k) => !nlA(k)), range(y, nj).filter((k) => !nlB(k)), pairs);
      if (ni < wi) pairs.push([ni, nj]);
      x = ni + 1; y = nj + 1;
    }
    pairs.push([wi, wj]);
    i = wi + 1; j = wj + 1;
  }
  // 3. coincidences of a rewrite let go: stretches kept together (line ends aside), by their places among the tokens
  // that aren't line ends, and the characters before each
  const ra = new Int32Array(TA.length), rb = new Int32Array(TB.length), ca = [0], cb = [0];
  { let r = 0; TA.forEach((t, k) => { ra[k] = r; if (!nlA(k)) { r++; ca.push(ca[ca.length - 1] + t[1] - t[0]); } }); r = 0; TB.forEach((t, k) => { rb[k] = r; if (!nlB(k)) { r++; cb.push(cb[cb.length - 1] + t[1] - t[0]); } }); }
  const isl: { k: number[]; i0: number; i1: number; j0: number; j1: number }[] = [];
  pairs.forEach(([x, y], q) => { if (nlA(x)) return; const l = isl[isl.length - 1]; if (l && l.i1 === ra[x] && l.j1 === rb[y]) { l.k.push(q); l.i1++; l.j1++; } else isl.push({ k: [q], i0: ra[x], i1: ra[x] + 1, j0: rb[y], j1: rb[y] + 1 }); });
  const nA = ca.length - 1, nB = cb.length - 1, first = new Map<number, number>(), last = new Map<number, number>();
  TA.forEach(([s], k) => { if (nlA(k)) return; const q = para[s]; if (!first.has(q)) first.set(q, ra[k]); last.set(q, ra[k]); });
  // (a stretch holding all of a field's words: a field kept, never let go; one holding only part of one isn't)
  const holds = (l: (typeof isl)[number]) => {
    const mine = new Uint8Array(a.length);
    for (const q of l.k) { const [s, e] = TA[pairs[q][0]]; mine.fill(1, s, e); }
    return fields.some(([s, e]) => !mine.subarray(s, e).includes(0)) || [...first].some(([q, f]) => f >= l.i0 && last.get(q)! < l.i1);
  };
  for (let k = 0; k < isl.length;) {
    const l = isl[k], pv = isl[k - 1], nx = isl[k + 1], len = ca[l.i1] - ca[l.i0];
    const d1 = ca[l.i0] - ca[pv ? pv.i1 : 0], n1 = cb[l.j0] - cb[pv ? pv.j1 : 0], d2 = ca[nx ? nx.i0 : nA] - ca[l.i1], n2 = cb[nx ? nx.j0 : nB] - cb[l.j1];
    if (len <= Math.min(d1, n1) && len <= Math.min(d2, n2) && !holds(l)) { isl.splice(k, 1); k = Math.max(0, k - 1); } else k++;
  }
  const keep = new Set(isl.flatMap((l) => l.k));
  const tokens = pairs.filter(([x], q) => nlA(x) || keep.has(q));
  // 4. the characters kept: a kept token's every one, and inside what's typed over between two kept things where close
  const kept: [number, number][] = [];
  // (a field's characters all kept, one after another, or none: it's never part words and part field)
  const fieldAt = new Int32Array(a.length).fill(-1);
  fields.forEach(([s, e], f) => fieldAt.fill(f, s, e));
  const within = (i0: number, i1: number, j0: number, j1: number) => {
    const at = (t: [number, number][], ks: number[]) => ks.flatMap((k) => range(t[k][0], t[k][1]));
    const xa = range(i0, i1).filter((k) => !nlA(k)), xb = range(j0, j1).filter((k) => !nlB(k));
    if (!xa.length || !xb.length) return;
    const qa = at(TA, xa), qb = at(TB, xb), got = charsKept(qa, qb);
    const one = xa.length === 1 && xb.length === 1 && (fa[xa[0]] || wordCp(a[qa[0]])) && wordCp(b[qb[0]]), close = one || (2 * got.length >= qa.length && 2 * got.length >= qb.length);
    const whole = new Set(xa.filter((k) => fa[k] && fieldIn(got, TA[k]) >= 0).map((k) => fieldAt[TA[k][0]]));
    kept.push(...got.filter(([q]) => (fieldAt[q] < 0 ? close : whole.has(fieldAt[q]))));
  };
  let x = 0, y = 0;
  for (const [ti, tj] of tokens) {
    within(x, ti, y, tj);
    for (let q = 0; q < TA[ti][1] - TA[ti][0]; q++) kept.push([TA[ti][0] + q, TB[tj][0] + q]);
    x = ti + 1; y = tj + 1;
  }
  // the changes: everything else
  const del = new Uint8Array(a.length).fill(1), ins = new Uint8Array(b.length).fill(1);
  for (const [p, q] of kept) { del[p] = 0; ins[q] = 0; }
  const out: Hunk[] = [];
  for (let p = 0, q = 0; p < a.length || q < b.length;) {
    if (p < a.length && q < b.length && !del[p] && !ins[q]) { p++; q++; continue; }
    const os = p, ns = q;
    while (p < a.length && del[p]) p++;
    while (q < b.length && ins[q]) q++;
    out.push([os, p, ns, q]);
  }
  return out;
}
type Hunk = [number, number, number, number];
// a piece with no words of its own: an equation or other kept piece, or a field with nothing cached
const isPiece = (r: ERun) => !!r.raw || (!!r.fld && !r.text);
/** An empty paragraph's end properties, as the look of words typed into it. */
export const endLook = (end: X | null): X | null => (end ? { tag: "a:rPr", attrs: { ...end.attrs }, kids: end.kids } : null);
/** How long a change's old and new words may be together (between what's the same at both ends) for the diff to take
 *  it on; past it the change is refused. Adding or taking away words alone is never refused. */
export const DIFF_MAX = 20_000;
const TOO_BIG = "Too much changed at once to keep the formatting: delete the old words first, then type or paste the new ones.";
/** The stretches that differ between two sequences, in order, as [old start, old end, new start, new end], with as few
 *  characters deleted and inserted as can be: Myers' diff in linear space (the middle of a shortest edit, found from
 *  both ends at once, then each side of it the same way), the unchanged ends taken off first. A change whose old and
 *  new middles are both there and longer than DIFF_MAX together is refused (an Error with a sentence). */
export function editHunks(a: ArrayLike<number>, b: ArrayLike<number>): Hunk[] {
  const n = a.length, m = b.length;
  let s = 0;
  while (s < n && s < m && a[s] === b[s]) s++;
  let e = 0;
  while (e < n - s && e < m - s && a[n - 1 - e] === b[m - 1 - e]) e++;
  if (n - s - e > 0 && m - s - e > 0 && n + m - 2 * (s + e) > DIFF_MAX) throw new Error(TOO_BIG);
  const del = new Uint8Array(n), ins = new Uint8Array(m), off = n + m - 2 * (s + e) + 2, vf = new Int32Array(2 * off + 1), vb = new Int32Array(2 * off + 1);
  // where the forward search (from the start) and the backward one (from the end) of a[x0, x1) against b[y0, y1) meet:
  // the snake (a stretch the same) in the middle of a shortest edit, as [x, y, x', y']. Diagonal k is x - y; the
  // backward search counts from the ends, its diagonal c = D - k. Only points inside the grid meet.
  const middle = (x0: number, x1: number, y0: number, y1: number): Hunk => {
    const N = x1 - x0, M = y1 - y0, D = N - M, odd = (D & 1) === 1;
    vf[off + 1] = 0; vb[off + 1] = 0;
    for (let d = 0; d <= Math.ceil((N + M) / 2); d++) {
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && vf[off + k - 1] < vf[off + k + 1]) ? vf[off + k + 1] : vf[off + k - 1] + 1, y = x - k;
        const sx = x, sy = y;
        while (x < N && y < M && a[x0 + x] === b[y0 + y]) { x++; y++; }
        vf[off + k] = x;
        const c = D - k, xr = vb[off + c];
        if (odd && c >= 1 - d && c <= d - 1 && x <= N && y <= M && xr <= N && xr - c <= M && x + xr >= N) return [x0 + sx, y0 + sy, x0 + x, y0 + y];
      }
      for (let c = -d; c <= d; c += 2) {
        let x = c === -d || (c !== d && vb[off + c - 1] < vb[off + c + 1]) ? vb[off + c + 1] : vb[off + c - 1] + 1, y = x - c;
        const sx = x, sy = y;
        while (x < N && y < M && a[x1 - 1 - x] === b[y1 - 1 - y]) { x++; y++; }
        vb[off + c] = x;
        const k = D - c, xf = vf[off + k];
        if (!odd && k >= -d && k <= d && x <= N && y <= M && xf <= N && xf - k <= M && x + xf >= N) return [x1 - x, y1 - y, x1 - sx, y1 - sy];
      }
    }
    return [x0, y0, x0, y0]; // (never: the searches meet by half the edits)
  };
  const solve = (x0: number, x1: number, y0: number, y1: number): void => {
    while (x0 < x1 && y0 < y1 && a[x0] === b[y0]) { x0++; y0++; }
    while (x0 < x1 && y0 < y1 && a[x1 - 1] === b[y1 - 1]) { x1--; y1--; }
    if (x0 === x1 || y0 === y1) { del.fill(1, x0, x1); ins.fill(1, y0, y1); return; }
    const [sx, sy, ex, ey] = middle(x0, x1, y0, y1);
    // (a split leaving all of it on one side would never end: there, all of it deleted and inserted)
    if ((ex === x0 && ey === y0) || (sx === x1 && sy === y1)) { del.fill(1, x0, x1); ins.fill(1, y0, y1); return; }
    solve(x0, sx, y0, sy);
    solve(ex, x1, ey, y1);
  };
  solve(s, n - e, s, m - e);
  const out: Hunk[] = [];
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && !del[i] && !ins[j]) { i++; j++; continue; }
    const os = i, ns = j;
    while (i < n && del[i]) i++;
    while (j < m && ins[j]) j++;
    out.push([os, i, ns, j]);
  }
  // a shortest edit can still come in pieces ("Secon" + "nd, cha" + "n" + "ge" + "d" for "Second" + ", changed"): each
  // insertion or deletion goes as far on as the same result allows, and joins the change it comes to
  for (let h = 0; h < out.length; h++) {
    let [os, oe, ns, ne] = out[h];
    while ((os < oe) !== (ns < ne)) {
      const nx = out[h + 1], limA = nx ? nx[0] : n, limB = nx ? nx[2] : m;
      while (oe < limA && ne < limB && (os < oe ? a[os] === a[oe] : b[ns] === b[ne])) { os++; oe++; ns++; ne++; }
      if (!nx || oe !== nx[0] || ne !== nx[2]) break;
      out.splice(h + 1, 1); oe = nx[1]; ne = nx[3];
    }
    out[h] = [os, oe, ns, ne];
  }
  return out;
}

// ── Formatting ───────────────────────────────────────────
/** A place in the text: paragraph and character offset (a line break counts as one character). */
export type Pos = { p: number; o: number };
export type Range = { from: Pos; to: Pos } | null; // null = all of it
const runLen = (r: ERun) => (r.br || r.raw ? 1 : r.text.length); // a kept piece (an equation) counts as one character

/** Split runs so the range starts and ends on run edges; returns copies. */
function splitAt(paras: EPara[], pos: Pos): EPara[] {
  return paras.map((p, i) => {
    if (i !== pos.p) return p;
    const runs: ERun[] = [];
    let o = 0;
    for (const r of p.runs) {
      const n = runLen(r);
      // a field is one piece: never split (formatting takes it whole)
      if (!r.br && !r.raw && !r.fld && pos.o > o && pos.o < o + n) { runs.push({ ...r, text: r.text.slice(0, pos.o - o), fld: null }, { ...r, text: r.text.slice(pos.o - o), fld: null }); }
      else runs.push(r);
      o += n;
    }
    return { ...p, runs };
  });
}
const before = (a: Pos, b: Pos) => a.p < b.p || (a.p === b.p && a.o < b.o);
/** Change the properties of every run inside `range` (null: every run, and each paragraph's end mark). */
export function formatRuns(paras: EPara[], range: Range, fn: (rPr: X) => void): EPara[] {
  let ps = paras;
  if (range) { const [a, b] = before(range.to, range.from) ? [range.to, range.from] : [range.from, range.to]; ps = splitAt(splitAt(ps, b), a); range = { from: a, to: b }; }
  return ps.map((p, i) => {
    let o = 0;
    const runs = p.runs.map((r) => {
      const s = o; o += runLen(r);
      const e = s + runLen(r);
      // a run inside the range; a field the range so much as touches is formatted whole
      const inside = !range || (r.fld
        ? (i > range.from.p || (i === range.from.p && e > range.from.o)) && (i < range.to.p || (i === range.to.p && s < range.to.o))
        : (i > range.from.p || (i === range.from.p && s >= range.from.o)) && (i < range.to.p || (i === range.to.p && e <= range.to.o)));
      if (!inside || (r.br && range)) return r;
      const x = r.rPr ? asRPr(r.rPr) : el("a:rPr", { lang: "en-US", dirty: "0" });
      fn(x);
      return { ...r, rPr: x, fld: r.fld ? r.fld : null };
    });
    let end = p.end;
    const whole = !range || (i > range.from.p && i < range.to.p) || (range.from.p !== range.to.p && ((i === range.from.p && range.from.o === 0) || (i === range.to.p && range.to.o >= o)));
    if (whole || !p.runs.some((r) => r.text) && range && i >= range.from.p && i <= range.to.p) { const x = end ? clone(end) : el("a:endParaRPr", { lang: "en-US", dirty: "0" }); fn(x); end = x; }
    return { ...p, runs, end };
  });
}
/** Change the paragraph properties of the paragraphs `range` touches (null: all). */
export function formatParas(paras: EPara[], range: Range, fn: (pPr: X) => void): EPara[] {
  const [a, b] = range ? (before(range.to, range.from) ? [range.to.p, range.from.p] : [range.from.p, range.to.p]) : [0, paras.length - 1];
  return paras.map((p, i) => { if (i < a || i > b) return p; const x = p.pPr ? clone(p.pPr) : el("a:pPr"); fn(x); return { ...p, pPr: x }; });
}

// the small edits the toolbar makes
export const setAttr = (x: X, k: string, v: string | number | null) => { if (v === null) delete x.attrs[k]; else x.attrs[k] = String(v); };
/** Clear a run's own formatting (bold… size, colour, font, highlight, effects) so it takes its placeholder's or text
 *  box's look again, as PowerPoint's Clear All Formatting does; its language, links and right-to-left mark stay. */
export function clearFormatting(rPr: X) {
  for (const k of ["b", "i", "u", "strike", "sz", "baseline", "cap", "spc", "kern"]) delete rPr.attrs[k];
  rPr.kids = rPr.kids.filter((k) => !isX(k) || ["a:hlinkClick", "a:hlinkMouseOver", "a:rtl", "a:extLst"].includes(k.tag));
}
/** A colour as the toolbar names one: "#RRGGBB", or a theme colour "scheme:accent1" with PowerPoint's lighter / darker
 *  steps after it ("scheme:accent1:lumMod=60000,lumOff=40000"). A theme colour stays one: it follows the deck's theme. */
// Anything else is refused, never written: PowerPoint repairs a file with a colour that isn't one (an a:srgbClr whose val
// isn't six hex digits, a theme colour that isn't one of the scheme's names).
const SCHEME_NAMES = new Set(["bg1", "tx1", "bg2", "tx2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink", "phClr", "dk1", "lt1", "dk2", "lt2"]);
const COLOR_MODS = new Set(["lumMod", "lumOff", "tint", "shade", "alpha", "satMod", "satOff"]);
export function colorEl(spec: string): X {
  const bad = () => new Error(`That isn't a colour this can write (${spec}).`);
  if (!spec.startsWith("scheme:")) { const hex = spec.replace(/^#/, ""); if (!/^[0-9A-Fa-f]{6}$/.test(hex)) throw bad(); return el("a:srgbClr", { val: hex.toUpperCase() }); }
  const [, val, mods = "", ...rest] = spec.split(":");
  if (!SCHEME_NAMES.has(val) || rest.length) throw bad();
  return el("a:schemeClr", { val }, mods.split(",").filter(Boolean).map((m) => { const [k, v, ...more] = m.split("="); if (!COLOR_MODS.has(k) || !/^-?\d+$/.test(v ?? "") || more.length) throw bad(); return el(`a:${k}`, { val: v }); }));
}
export function setFill(rPr: X, color: string | null) {
  rPr.kids = rPr.kids.filter((k) => !isX(k) || !FILLS.includes(k.tag));
  if (color) put(rPr, el("a:solidFill", {}, [colorEl(color)]), RPR_ORDER);
}
export function setFont(rPr: X, face: string | null) {
  for (const t of ["a:latin", "a:cs"]) { rPr.kids = rPr.kids.filter((k) => !isX(k) || k.tag !== t); if (face) put(rPr, el(t, { typeface: face }), RPR_ORDER); }
}
export function setBullet(pPr: X, kind: "none" | "char" | "number" | "inherit", lvlIndent = 0) {
  pPr.kids = pPr.kids.filter((k) => !isX(k) || ![...BULLETS, "a:buFont", "a:buFontTx"].includes(k.tag));
  if (kind === "inherit") return;
  if (kind === "none") { put(pPr, el("a:buNone"), PPR_ORDER); return; }
  const indent = 285750 + (kind === "number" ? 57150 : 0);
  if (!pPr.attrs.marL || Number(pPr.attrs.marL) <= lvlIndent) { pPr.attrs.marL = String(lvlIndent + indent); pPr.attrs.indent = String(-indent); }
  put(pPr, el("a:buFont", { typeface: kind === "number" ? "+mj-lt" : "Arial", ...(kind === "char" ? { panose: "020B0604020202020204", pitchFamily: "34", charset: "0" } : {}) }), PPR_ORDER);
  put(pPr, kind === "number" ? el("a:buAutoNum", { type: "arabicPeriod" }) : el("a:buChar", { char: "•" }), PPR_ORDER);
}

/** The word around a caret (for formatting with nothing selected, as PowerPoint does). */
export function wordAt(paras: EPara[], pos: Pos): Range {
  const runs = paras[pos.p]?.runs ?? [];
  const text = runs.map((r) => (r.br ? "\n" : r.raw ? "\ufffc" : r.text)).join("");
  let a = pos.o, b = pos.o;
  while (a > 0 && /[\p{L}\p{N}'’-]/u.test(text[a - 1])) a--;
  while (b < text.length && /[\p{L}\p{N}'’-]/u.test(text[b])) b++;
  // a word never ends inside a field: it takes the whole field (a caret beside one takes it too, as its word)
  let o = 0;
  for (const r of runs) {
    const n = runLen(r), s0 = o, e0 = o + n;
    o = e0;
    if (!r.fld) continue;
    const touches = (s0 < b && e0 > a) || (a === b && (pos.o === s0 || pos.o === e0));
    if (touches) { a = Math.min(a, s0); b = Math.max(b, e0); }
  }
  return { from: { p: pos.p, o: a }, to: { p: pos.p, o: b } };
}
