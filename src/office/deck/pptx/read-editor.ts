// Reading the text editor back (Stage.tsx builds it: one div per paragraph, data-p; a span per run, data-k
// "paragraph:run"; data-raw on a kept piece, data-fld on a field, data-br on a line break the author put there) into
// paragraphs whose runs keep the properties of the runs they came from. DOM in, plain data out; no JSX, so Node can
// test it with a stand-in DOM.
import { endLook, fieldShowing, lookFrom, splitBreaks, typedFrom, type EPara, type ERun } from "./text.ts";
export const ZW = "\u200b";
// The editor's own filler: one zero-width space Stage puts in an element marked data-zw, to keep an empty paragraph,
// the line after a trailing break or an empty field open. data-zw="1" while it's alone; when something is put in
// beside it, which side it went in is noted first ("start": the filler is first, "end": last, "gone": a selection
// took it), and once it's in, the filler alone is taken out and the mark with it (noteFillers, settleFillers). Every
// other zero-width space is the author's, and is text like any other, wherever it is.
const textsIn = (el: Node): Text[] => { const out: Text[] = []; const walk = (n: Node) => { if (n.nodeType === 3) out.push(n as Text); else n.childNodes.forEach(walk); }; walk(el); return out; };
const fillers = (root: Node): HTMLElement[] => { const out: HTMLElement[] = []; const walk = (n: Node) => { if (n.nodeType !== 1) return; if ((n as HTMLElement).dataset?.zw) out.push(n as HTMLElement); n.childNodes.forEach(walk); }; walk(root); return out; };
const within = (el: Node, n: Node | null) => { for (let x: Node | null = n; x; x = (x as any).parentElement ?? x.parentNode) if (x === el) return true; return false; };
/** Where the filler is in an element now: its text node and place, or null when it's gone. */
function fillerAt(el: HTMLElement): [Text, number] | null {
  const ts = textsIn(el), mode = el.dataset.zw, first = ts[0], last = ts[ts.length - 1];
  if (mode === "gone") return null;
  if (mode === "start") return first && first.data[0] === ZW ? [first, 0] : null;
  if (mode === "end") return last && last.data.endsWith(ZW) ? [last, last.data.length - 1] : null;
  for (const t of ts) { const i = t.data.indexOf(ZW); if (i >= 0) return [t, i]; } // alone, it's the only one
  return null;
}
/** Where the editor's filler is in a text node, met once per marked element as a walk goes (`seen`); -1 for none. */
export function placeholderIn(n: Text, seen: Set<object>): number {
  const el = n.parentElement?.closest("[data-zw]") as HTMLElement | null;
  if (!el || seen.has(el)) return -1;
  const at = fillerAt(el);
  if (!at) { seen.add(el); return -1; }
  if (at[0] !== n) return -1;
  seen.add(el);
  return at[1];
}
type Sel = { anchorNode: Node | null; anchorOffset: number; isCollapsed: boolean; containsNode?: (n: Node, partly: boolean) => boolean } | null;
/** Before something goes in (beforeinput): beside which side of each lone filler. With the caret before it, the words
 *  go before it and the filler ends up last; after it, first; a selection that takes it in leaves none. */
export function noteFillers(root: Node, sel: Sel) {
  if (!sel) return;
  for (const el of fillers(root)) {
    if (el.dataset.zw !== "1" || el.textContent !== ZW) continue;
    if (sel.isCollapsed && within(el, sel.anchorNode)) el.dataset.zw = sel.anchorOffset === 0 ? "end" : "start";
    else if (!sel.isCollapsed && sel.containsNode?.(el, true)) el.dataset.zw = "gone";
  }
}
/** After it went in (input): what happens to each filler is decided by what was noted before (beforeinput), never by
 *  what the text looks like now, since an author's U+200B looks exactly like the filler. "gone": a selection took the
 *  filler, so whatever is there now is the author's. "start" / "end": the filler alone is taken out on that side, or,
 *  when nothing went in after all, it's the filler alone again. Nothing noted: alone it stays; with words beside it,
 *  the caret (just after what went in) tells the side. The element is plain text after that. */
export function settleFillers(root: Node, sel: Sel) {
  for (const el of fillers(root)) {
    const mode = el.dataset.zw, text = el.textContent ?? "";
    if (mode === "gone") { delete el.dataset.zw; continue; }
    if (mode === "start" || mode === "end") {
      if (text === ZW) { el.dataset.zw = "1"; continue; }
    } else {
      if (text === ZW || text === "") continue;
      let caret = -1;
      if (sel?.isCollapsed && sel.anchorNode && within(el, sel.anchorNode)) {
        caret = 0;
        for (const t of textsIn(el)) { if (t === sel.anchorNode) { caret += sel.anchorOffset; break; } caret += t.data.length; }
      }
      if (caret === text.length && text[0] === ZW) el.dataset.zw = "start";
      else if (caret === text.length - 1 && text.endsWith(ZW)) el.dataset.zw = "end";
    }
    const at = fillerAt(el);
    if (at) at[0].deleteData(at[1], 1);
    delete el.dataset.zw;
  }
}
/** Where words typed at a caret belong (text.ts lookAt: the look of what's right before them, at a paragraph's start
 *  what's first), when that isn't where the browser would put them: a caret at the very start of a run that isn't a
 *  paragraph's start (the browser types into that run) goes to the end of the words before it, or into a text node of
 *  its own right after a line break, a field or an equation before it (read back in that one's look); a caret in a
 *  field or an equation, which can't be typed into, goes after it (before it, at its very start). The editor's own
 *  filler is left to settleFillers. Null: where the caret is. */
export type TypingPlace = { into: Text; at: number } | { after: Node } | { before: Node };
export function typingPlace(node: Node, offset: number): TypingPlace | null {
  const holder = (n: Node | null): HTMLElement | null => { for (let x = n; x; x = x.parentNode) { const d = (x as HTMLElement).dataset; if (d?.k !== undefined || d?.zw !== undefined) return x as HTMLElement; if (d?.p !== undefined) return null; } return null; };
  const firstText = (n: Node): Node | null => { let x: Node | null = n.firstChild; while (x && x.nodeType !== 3) x = x.firstChild; return x; };
  const span = holder(node);
  if (!span || span.dataset.zw !== undefined) return null;
  const closed = span.dataset.fld !== undefined || span.dataset.raw !== undefined;
  const atStart = offset === 0 && (node === span || node === firstText(span));
  if (closed && !atStart) return { after: span };
  if (!closed && (node.nodeType !== 3 || !atStart)) return null;
  // what's before it in its paragraph (empty text and runs with no words passed over, as lookAt passes them)
  let prev: Node | null = span.previousSibling;
  const empty = (x: Node) => (x.nodeType === 3 ? !(x as Text).data : (x as HTMLElement).dataset?.k !== undefined && x.nodeName !== "BR" && (x as HTMLElement).dataset.fld === undefined && (x as HTMLElement).dataset.raw === undefined && !x.textContent);
  while (prev && empty(prev)) prev = prev.previousSibling;
  if (!prev) return closed ? { before: span } : null;
  if (prev.nodeType === 3) return { into: prev as Text, at: (prev as Text).data.length };
  const d = (prev as HTMLElement).dataset ?? {};
  if (prev.nodeName !== "BR" && d.fld === undefined && d.raw === undefined) {
    let last: Node | null = prev.lastChild;
    while (last && last.nodeType !== 3) last = last.lastChild;
    if (last) return { into: last as Text, at: (last as Text).data.length };
  }
  return { after: prev };
}
/** A text node's words without the editor's placeholder (see placeholderIn). */
export const ownData = (n: Text, seen: Set<object>) => { const i = placeholderIn(n, seen); return i < 0 ? n.data : n.data.slice(0, i) + n.data.slice(i + 1); };
/** Read the editable copy back into paragraphs, each run keeping the properties of the run it came from. */
export function readEditor(root: HTMLElement, orig: EPara[]): EPara[] {
  const out: EPara[] = [], seen = new Set<object>();
  // which run of the file each run read came from (its paragraph and place, wherever it is now), and each paragraph's
  const came = new Map<ERun, [number, number]>(), paraFrom = new Map<EPara, number>();
  const refOf = (n: Node): { p: number; r: string } | null => { const el = (n.nodeType === 1 ? n : n.parentElement) as HTMLElement | null; const k = el?.closest<HTMLElement>("[data-k]")?.dataset.k; if (!k) return null; const [p, r] = k.split(":"); return { p: Number(p), r }; };
  const paraOf = (node: Node, pi: number) => {
    const base = orig[pi] ?? orig[orig.length - 1] ?? { pPr: null, runs: [], end: null };
    const runs: ERun[] = [];
    // words typed in a node of their own take the look where they're typed (text.ts lookAt, the notes' rule too): what's
    // right before them as the walk goes (a run, a field, a line break), at the paragraph's start what's first in it
    // (and go in that run's own element when that's a run of words: text.ts typedFrom)
    const first = lookFrom(base.runs, 0, base.end);
    let lastRPr = first.rPr, lastFrom = typedFrom(first.run);
    const walk = (n: Node) => {
      // an equation or other kept piece: the original goes back as it was
      if (n.nodeType === 1 && (n as HTMLElement).dataset.raw) { const ref = refOf(n), run = ref ? orig[ref.p]?.runs[Number(ref.r)] : undefined; if (run?.raw) { runs.push(run); came.set(run, [ref!.p, Number(ref!.r)]); } return; }
      // a field goes back a field, with what it shows now as its cached words
      if (n.nodeType === 1 && (n as HTMLElement).dataset.fld) {
        const el = n as HTMLElement, ref = refOf(n), run = ref ? orig[ref.p]?.runs[Number(ref.r)] : undefined;
        const shown = el.dataset.zw ? (el.textContent ?? "").replace(ZW, "") : el.textContent ?? ""; // an empty field's placeholder isn't its words
        if (run?.fld) { const r: ERun = { ...run, text: shown, fld: fieldShowing(run.fld, shown) }; runs.push(r); came.set(r, [ref!.p, Number(ref!.r)]); lastRPr = run.rPr; lastFrom = {}; }
        else if (shown) runs.push({ text: shown, rPr: lastRPr, ...lastFrom });
        return;
      }
      if (n.nodeType === 3) {
        const t = ownData(n as Text, seen);
        if (!t) return;
        const ref = refOf(n), src = ref ? orig[ref.p] : undefined;
        const run = src && ref!.r !== "e" ? src.runs[Number(ref!.r)] : undefined;
        const rPr = run ? (run.br ? run.rPr ?? lastRPr : run.rPr) : ref && src ? endLook(src.end) ?? lastRPr : lastRPr;
        // (words of a run of the file go back in that run's own element, its attributes and what else it holds kept)
        const from = run ? (run.br ? (run.rPr ? {} : lastFrom) : typedFrom(run)) : ref && src && src.end ? {} : lastFrom;
        lastRPr = rPr; lastFrom = from;
        const r: ERun = { text: t, rPr, fld: run?.fld ?? null, ...from };
        runs.push(r);
        if (run) came.set(r, [ref!.p, Number(ref!.r)]);
      } else if (n.nodeName === "BR") {
        // a break from the file goes back with its own properties (its data-k says which); a new one takes the look
        // of the words before it
        const ref = refOf(n), run = ref ? orig[ref.p]?.runs[Number(ref.r)] : undefined, rPr = run?.br ? run.rPr : lastRPr;
        const r = { text: "", br: true, rPr, ...(run?.br && run.from ? { from: run.from } : {}), ...((n as HTMLElement).dataset.br ? { authored: true } : {}) } as ERun;
        runs.push(r);
        if (run?.br) came.set(r, [ref!.p, Number(ref!.r)]);
        if (rPr) { lastRPr = rPr; lastFrom = {}; } // (what's typed after a line break takes its look)
      }
      else n.childNodes.forEach(walk);
    };
    node.childNodes.forEach(walk);
    // a paragraph's last <br> is the browser's placeholder that keeps an empty line open, not a line break, unless it's
    // one the author put there (marked when the editor was built)
    const last = runs[runs.length - 1] as (ERun & { authored?: boolean }) | undefined;
    if (last?.br && !last.authored) runs.pop();
    for (const r of runs) delete (r as ERun & { authored?: boolean }).authored;
    // (the paragraph's own element too: written back as it was while nothing in it changed, else patched)
    const para: EPara = { pPr: base.pPr, runs, end: base.end, ...(base.src ? { src: base.src } : {}) };
    if (orig[pi]) paraFrom.set(para, pi);
    return para;
  };
  // text the browser left outside any paragraph (after select-all + type) belongs to the first one
  let loose: Node[] = [];
  const flush = () => { if (!loose.length) return; const d = document.createElement("div"); loose.forEach((n) => d.appendChild(n.cloneNode(true))); out.push(paraOf(d, 0)); loose = []; };
  root.childNodes.forEach((n) => {
    if (n.nodeType === 1 && (n as HTMLElement).tagName === "DIV") { flush(); out.push(paraOf(n, Number((n as HTMLElement).dataset.p ?? out.length))); }
    else loose.push(n);
  });
  flush();
  // a run of the file's with no words (an empty a:r, kept for what else it holds) has nothing in the editable copy, so
  // nothing typed can touch it: it goes back where it was, after the run of its paragraph before it that's still
  // there (else before the first after it, else at its paragraph's start). Its paragraph joined to another, it goes
  // where that paragraph's runs went; only its paragraph going with every word of it takes it away.
  orig.forEach((op, pi) => op.runs.forEach((run, ri) => {
    if (run.text || run.br || run.fld || run.raw || !run.from) return;
    const own = out.filter((q) => paraFrom.get(q) === pi), where = own.length ? own : out;
    const of = (r: ERun, test: (c: number) => boolean) => { const c = came.get(r); return !!c && c[0] === pi && test(c[1]); };
    let at: [EPara, number] | null = null;
    for (const q of where) q.runs.forEach((r, k) => { if (of(r, (c) => c < ri)) at = [q, k + 1]; });
    if (!at) for (const q of where) { const k = q.runs.findIndex((r) => of(r, (c) => c > ri)); if (k >= 0) { at = [q, k]; break; } }
    if (!at && own.length) at = [own[0], 0];
    if (!at) return;
    const [q, k] = at;
    q.runs.splice(k, 0, run);
    came.set(run, [pi, ri]);
  }));
  // a pasted line break is a new paragraph; an equation (a kept piece with no words) stays where it is
  const split = splitBreaks(out);
  return split.length ? split : [{ pPr: orig[0]?.pPr ?? null, runs: [], end: orig[0]?.end ?? null }];
}

