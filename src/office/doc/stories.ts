// Tracked changes outside the main text: in the notes (the document's own blocks, decided the way the text is:
// track.ts) and in Word XML the editor keeps whole — a text box's words, a header, a footer — decided in the XML the
// way Word decides them (ECMA-376 Part 1 §17.13.5): an insertion accepted keeps its runs, rejected drops them; a
// deletion accepted drops its runs, rejected keeps them as ordinary text; a property change accepted keeps the new
// properties, rejected puts back the complete earlier ones; a paragraph mark that goes joins its paragraph with the
// next. No DOM: runs in Node too.
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { fixTables } from "@tiptap/pm/tables";
import type { Node as PmNode, Schema } from "@tiptap/pm/model";
import { Pkg, REL, parseAt, resolveTarget, type XS } from "./ooxml.ts";
import { changes, decide, trackKey } from "./track.ts";
import type { DocNote } from "./notes.ts";
import type { DocModel, PNode } from "./model.ts";
import type { DocxSource } from "./docx-keep.ts";
import { boxShown } from "./textbox.ts";
import { deadMoveMarkers } from "./marker.ts";
import { tocEntriesOf } from "./toc.ts";
import { all } from "../xml.ts";

/** Which changes: all, one reviewer's, or (`ids`) the ones with these ids (a single Accept or Reject: the review bar's). */
export type Which = { author?: string; ids?: string[] };
const CONTAINERS = new Set(["w:ins", "w:del", "w:moveTo", "w:moveFrom"]);
const PROPS = new Set(["w:rPrChange", "w:pPrChange", "w:tblPrChange", "w:trPrChange", "w:tcPrChange", "w:sectPrChange", "w:tblGridChange", "w:numberingChange"]);
// a table cell inserted, deleted or merged (its tcPr's marker, §17.13.5.4, .5, .3)
const CELLS = new Set(["w:cellIns", "w:cellDel", "w:cellMerge"]);
const kidsOf = (x: XS) => x.kids.filter((k) => typeof k !== "string") as XS[];
/** A table's first paragraph, where a deleted paragraph mark before it joins its words: first row, first cell (a
 *  table in it: its first). A cell that starts with a content control (a table of contents…) is kept whole by the
 *  editor, which can't put words in it: the join stops there, in both (track.ts joinTarget). */
function firstPara(x: XS): XS | undefined {
  for (const c of kidsOf(x)) {
    if (c.tag === "w:p") return c;
    if (/^w:(tr|tc|tbl)$/.test(c.tag)) return firstPara(c); // (the first row's first cell, or nothing)
    else if (/^w:(sdt|customXml)$/.test(c.tag)) return undefined;
  }
  return undefined;
}
const mine = (x: XS, w: Which) => (w.author === undefined || (x.attrs["w:author"] ?? "") === w.author) && (!w.ids || w.ids.includes(x.attrs["w:id"] ?? ""));

/** Every tracked change in a piece of Word XML: runs inserted or deleted (a move's two ends), paragraph marks, property
 *  changes. */
export function xmlRevisions(xml: string): { id: string; author: string }[] {
  if (!/<w:(ins|del|moveTo|moveFrom|\w+PrChange|tblGridChange|numberingChange|cellIns|cellDel|cellMerge)\b/.test(xml)) return [];
  const out: { id: string; author: string }[] = [];
  const walk = (x: XS) => { for (const k of kidsOf(x)) { if (CONTAINERS.has(k.tag) || PROPS.has(k.tag) || CELLS.has(k.tag)) out.push({ id: k.attrs["w:id"] ?? "", author: k.attrs["w:author"] ?? "" }); if (!PROPS.has(k.tag)) walk(k); } };
  walk(parseAt(`<r>${xml}</r>`));
  return out;
}

/** Edits to a piece of text by offset, applied from the end so earlier offsets hold (they never overlap: each pass
 *  below only touches elements with nothing of its own kind left inside them). */
function apply(src: string, edits: { s: number; e: number; t: string }[]): string {
  let out = src;
  for (const d of [...edits].sort((a, b) => b.s - a.s)) out = out.slice(0, d.s) + d.t + out.slice(d.e);
  return out;
}
// the end of an element's start tag (past quoted attribute values, which may hold a ">"), and where its end tag begins
const openEnd = (src: string, x: XS) => { let q = ""; for (let k = x.s + 1; k < x.e; k++) { const c = src[k]; if (q) { if (c === q) q = ""; } else if (c === '"' || c === "'") q = c; else if (c === ">") return k + 1; } return x.e; };
const selfClosing = (src: string, x: XS) => openEnd(src, x) === x.e && src[x.e - 2] === "/";
const closeStart = (src: string, x: XS) => (selfClosing(src, x) ? x.e : src.lastIndexOf("</", x.e - 1));
/** An element's start tag, opened when it closes itself (<w:p/> → <w:p>), so content can follow it. */
const openTag = (src: string, x: XS) => { const t = src.slice(x.s, openEnd(src, x)); return selfClosing(src, x) ? t.replace(/\s*\/>$/, ">") : t; };
const has = (x: XS, test: (k: XS) => boolean): boolean => kidsOf(x).some((k) => test(k) || has(k, test));
/** Run a pass until it changes nothing more (each pass resolves only what has nothing of its kind left inside). */
const settle = (src: string, pass: (s: string) => string) => { for (let k = 0; k < 64; k++) { const next = pass(src); if (next === src) return src; src = next; } return src; };
const RANGE = /^w:(moveFrom|moveTo)Range(Start|End)$/, BETWEEN = /^w:(bookmarkStart|bookmarkEnd|commentRangeStart|commentRangeEnd|permStart|permEnd|proofErr|(moveFrom|moveTo)Range(Start|End))$/;

/** A piece of Word XML with its tracked changes (all, or one author's) accepted or rejected, the way Word does it:
 *  innermost first, so a change inside another (an insertion inside a deletion, a paragraph mark's formatting inside
 *  a paragraph's) is decided before the one around it. */
export function decideXml(xml: string, accept: boolean, which: Which = {}): string {
  if (!xmlRevisions(xml).some((r) => which.author === undefined || r.author === which.author)) return xml;
  const isProp = (k: XS) => PROPS.has(k.tag) && mine(k, which);
  // 1: property changes. Accepted: the record goes. Rejected: the element's properties become the complete earlier
  // ones (a paragraph keeps its mark's rPr and its section; a run, row or cell keeps its own revision markers)
  const props = (src: string) => {
    const edits: { s: number; e: number; t: string }[] = [];
    const walk = (x: XS) => {
      const k = kidsOf(x).find(isProp);
      if (k && !has(x, (y) => y !== k && isProp(y) && !has(k, (z) => z === y))) {
        // a numbering change only notes what the number used to read: it goes either way
        if (accept || k.tag === "w:numberingChange") edits.push({ s: k.s, e: k.e, t: "" });
        else {
          const earlier = kidsOf(k)[0];
          const text = (c: XS) => src.slice(c.s, c.e);
          const refs = kidsOf(x).filter((c) => c.tag === "w:headerReference" || c.tag === "w:footerReference");
          const keep = kidsOf(x).filter((c) => c !== k && (c.tag === "w:rPr" || c.tag === "w:sectPr" || (CONTAINERS.has(c.tag) && !kidsOf(c).length)));
          const inner = earlier ? kidsOf(earlier).filter((c) => !(x.tag === "w:pPr" && (c.tag === "w:rPr" || c.tag === "w:sectPr"))).map(text).join("") : "";
          edits.push({ s: openEnd(src, x), e: closeStart(src, x), t: refs.map(text).join("") + inner + keep.map(text).join("") });
        }
        return;
      }
      for (const c of kidsOf(x)) walk(c);
    };
    walk(parseAt(src));
    return apply(src, edits);
  };
  // 2: table rows inserted or deleted (their trPr's marker): a row that goes takes its cells with it. As Word does it:
  // a table's first row that a paragraph mark going now joins its words into stays, its own change left to decide (the
  // words joined into it aren't the row's to take away); and a cell left continuing a merge from a row that went
  // starts one of its own when the row below goes on with it, else stands alone (the words of a merge go with the row
  // that started it)
  // (that row is noted on its marker while the rows are decided, not by its id: what this writes can give one change's
  // every element, a row and the paragraph mark joining into it, the same id)
  const STAY = ' bwos-stay="1"';
  const rows = (src: string) => {
    const edits: { s: number; e: number; t: string }[] = [];
    const marker = (tr: XS) => kidsOf(kidsOf(tr).find((c) => c.tag === "w:trPr") ?? ({ kids: [] } as unknown as XS)).find((c) => (c.tag === "w:ins" || c.tag === "w:del") && mine(c, which));
    const goes = (tr: XS) => { const m = marker(tr); return !!m && (m.tag === "w:del") === accept; };
    const markGoes = (p: XS) => {
      const m = kidsOf(kidsOf(kidsOf(p).find((c) => c.tag === "w:pPr") ?? ({ kids: [] } as unknown as XS)).find((c) => c.tag === "w:rPr") ?? ({ kids: [] } as unknown as XS)).find((c) => CONTAINERS.has(c.tag) && mine(c, which));
      return !!m && (m.tag === "w:del" || m.tag === "w:moveFrom") === accept;
    };
    // (a row left pending on purpose, the first row a join goes into, isn't one a table round it waits for)
    const pending = (y: XS) => { const m = y.tag === "w:tr" ? marker(y) : undefined; return !!m && m.attrs["bwos-stay"] === undefined; };
    const vmOf = (tc: XS) => { const pr = kidsOf(tc).find((c) => c.tag === "w:tcPr"); return pr && kidsOf(pr).find((c) => c.tag === "w:vMerge"); };
    const cellsAt = (tr: XS) => {
      const pr = kidsOf(tr).find((c) => c.tag === "w:trPr");
      let col = Number(pr && kidsOf(pr).find((c) => c.tag === "w:gridBefore")?.attrs["w:val"]) || 0;
      return kidsOf(tr).filter((c) => c.tag === "w:tc").map((tc) => { const pr2 = kidsOf(tc).find((c) => c.tag === "w:tcPr"), span = Math.max(1, Number(pr2 && kidsOf(pr2).find((c) => c.tag === "w:gridSpan")?.attrs["w:val"]) || 1); const at = { tc, col, vm: vmOf(tc) }; col += span; return at; });
    };
    const walk = (x: XS) => {
      const ks = kidsOf(x);
      ks.forEach((k, i) => {
        // (a table holding one with rows still to decide, in a cell or a text box, waits for it: every row of it is
        // walked into, a marked one too, so the inner one is reached)
        if (k.tag !== "w:tbl" || has(k, (y) => y !== k && y.tag === "w:tbl" && has(y, pending))) { walk(k); return; }
        const trs = kidsOf(k).filter((c) => c.tag === "w:tr");
        if (!trs.some(pending)) { walk(k); return; }
        // the paragraph just before the table (range markers aside): its mark going joins its words into the first row
        let j = i - 1;
        while (j >= 0 && BETWEEN.test(ks[j].tag)) j--;
        // (kept, pending, only when it would go: a row that stays anyway is decided as any other)
        const joined = j >= 0 && ks[j].tag === "w:p" && markGoes(ks[j]) && goes(trs[0]) && firstPara(k) ? trs[0] : undefined;
        const held = joined && marker(joined);
        if (held && held.attrs["bwos-stay"] === undefined) edits.push({ s: held.s + held.tag.length + 1, e: held.s + held.tag.length + 1, t: STAY });
        const gone = new Set(trs.filter((tr) => tr !== joined && goes(tr)));
        if (trs.every((tr) => gone.has(tr))) { edits.push({ s: k.s, e: k.e, t: "" }); return; } // nothing of the table is left
        for (const tr of trs) {
          const m = marker(tr);
          if (gone.has(tr)) edits.push({ s: tr.s, e: tr.e, t: "" });
          else if (m && tr !== joined) edits.push({ s: m.s, e: m.e, t: "" });
        }
        // the merges left: a cell continuing a merge none of whose cells above it is left (its start, and every row
        // between, went with their rows) starts what's left of it, or stands alone when nothing below it in that
        // merge is left either; each merge on its own (two in a column, one under the other, never become one)
        if (!gone.size) return;
        const rows = trs.map((tr) => ({ kept: !gone.has(tr), cells: cellsAt(tr) }));
        const at = (r: number, col: number) => rows[r]?.cells.find((c) => c.col === col);
        const cont = (c: { vm?: XS } | undefined) => !!c?.vm && c.vm.attrs["w:val"] !== "restart";
        rows.forEach((row, r) => {
          if (!row.kept) return;
          for (const cell of row.cells) {
            if (!cont(cell)) continue;
            // (a cell of this merge left above it, back to its start: it still continues that)
            let k = r - 1, held = false;
            for (; k >= 0; k--) { const a = at(k, cell.col); if (!a?.vm) break; if (rows[k].kept) { held = true; break; } if (!cont(a)) break; }
            if (held) continue;
            let on = false;
            for (let b = r + 1; b < rows.length; b++) { const c = at(b, cell.col); if (!cont(c)) break; if (rows[b].kept) { on = true; break; } }
            edits.push({ s: cell.vm!.s, e: cell.vm!.e, t: on ? '<w:vMerge w:val="restart"/>' : "" });
          }
        });
      });
    };
    walk(parseAt(src));
    return apply(src, edits);
  };
  // 2b: table cells inserted, deleted or merged. A cell that goes (an accepted deletion, a rejected insertion) takes
  // its content with it, the others stay; a merge accepted is written out as the marker names it (a cell that
  // continues the one above keeps no words of its own: Word empties it), rejected the cell's earlier vertical merge
  // comes back (vMergeOrig: "rest" starts one, "cont" continues one, none is no merge); the marker goes either way
  const cells = (src: string) => {
    const edits: { s: number; e: number; t: string }[] = [];
    const markerOf = (tc: XS) => { const pr = kidsOf(tc).find((c) => c.tag === "w:tcPr"); return pr ? { pr, m: kidsOf(pr).find((c) => CELLS.has(c.tag) && mine(c, which)) } : { pr, m: undefined }; };
    const walk = (x: XS, up?: XS) => {
      for (const k of kidsOf(x)) {
        const { pr, m } = k.tag === "w:tc" ? markerOf(k) : { pr: undefined, m: undefined };
        if (!m || !pr || has(k, (y) => y !== k && y.tag === "w:tc" && !!markerOf(y).m)) { walk(k, x); continue; } // a cell inside first
        if (m.tag === "w:cellMerge") {
          // the merge the cell ends with: accepted, the marker's own vMerge when it names one (Microsoft's example
          // writes the new state only there) or else the cell's vMerge as it stands; rejected, the earlier one
          const was = m.attrs["w:vMergeOrig"], vm = kidsOf(pr).find((c) => c.tag === "w:vMerge");
          const state = accept ? (m.attrs["w:vMerge"] ?? (vm ? (vm.attrs["w:val"] === "restart" ? "rest" : "cont") : "")) : (was ?? "");
          const xml = state === "rest" ? '<w:vMerge w:val="restart"/>' : state === "cont" ? "<w:vMerge/>" : "";
          edits.push({ s: m.s, e: m.e, t: "" });
          if (vm) edits.push({ s: vm.s, e: vm.e, t: xml });
          else if (xml) { // in its place in tcPr: after cnfStyle, tcW, gridSpan, hMerge (§17.4.70)
            const after = kidsOf(pr).filter((c) => /^w:(cnfStyle|tcW|gridSpan|hMerge)$/.test(c.tag)).pop();
            const at = after ? after.e : openEnd(src, pr);
            edits.push({ s: at, e: at, t: xml });
          }
          const continues = state === "cont";
          if (continues && pr.e < closeStart(src, k)) edits.push({ s: pr.e, e: closeStart(src, k), t: "<w:p/>" });
          continue;
        }
        const goes = (m.tag === "w:cellDel") === accept;
        edits.push(goes ? { s: k.s, e: k.e, t: "" } : { s: m.s, e: m.e, t: "" });
        if (goes) { goneCells.add(k); if (x.tag === "w:tr" && up?.tag === "w:tbl") tables.add(up); }
      }
    };
    const goneCells = new Set<XS>(), tables = new Set<XS>();
    walk(parseAt(src));
    // the grid a cell went from, as Word leaves it: columns no row uses any more go from the table's grid; columns
    // other rows still use go to the cell before it in its row (else the one after), whose span grows by them
    const val = (x: XS | undefined, tag: string) => Number(x && kidsOf(x).find((c) => c.tag === tag)?.attrs["w:val"]) || 0;
    for (const tbl of tables) {
      const grid = kidsOf(kidsOf(tbl).find((c) => c.tag === "w:tblGrid") ?? ({ kids: [] } as unknown as XS)).filter((c) => c.tag === "w:gridCol");
      const rows = kidsOf(tbl).filter((c) => c.tag === "w:tr").map((tr) => {
        const trPr = kidsOf(tr).find((c) => c.tag === "w:trPr");
        let col = val(trPr, "w:gridBefore");
        const before = col;
        const cs = kidsOf(tr).filter((c) => c.tag === "w:tc").map((tc) => { const span = Math.max(1, val(kidsOf(tc).find((c) => c.tag === "w:tcPr"), "w:gridSpan")); const cell = { tc, col, span, gone: goneCells.has(tc) }; col += span; return cell; });
        return { tr, trPr, before, after: val(trPr, "w:gridAfter"), cells: cs };
      });
      const used = new Set<number>(), freed = new Set<number>();
      for (const r of rows) for (const c of r.cells) for (let g = c.col; g < c.col + c.span; g++) (c.gone ? freed : used).add(g);
      const drop = [...freed].filter((g) => !used.has(g) && g < grid.length).sort((a, b) => a - b);
      for (const g of drop) edits.push({ s: grid[g].s, e: grid[g].e, t: "" });
      for (const r of rows) {
        const grow = new Map<XS, number>();
        let last: XS | undefined, lead = 0;
        for (const c of r.cells) {
          if (!c.gone) { last = c.tc; if (lead) { grow.set(c.tc, (grow.get(c.tc) ?? 0) + lead); lead = 0; } continue; }
          let kept = 0;
          for (let g = c.col; g < c.col + c.span; g++) if (!drop.includes(g)) kept++;
          if (!kept) continue;
          if (last) grow.set(last, (grow.get(last) ?? 0) + kept); else lead += kept;
        }
        for (const [tc, n] of grow) {
          const pr = kidsOf(tc).find((c) => c.tag === "w:tcPr"), span = pr && kidsOf(pr).find((c) => c.tag === "w:gridSpan");
          const el = `<w:gridSpan w:val="${Math.max(1, val(pr, "w:gridSpan")) + n}"/>`;
          if (span) edits.push({ s: span.s, e: span.e, t: el });
          else if (pr && !selfClosing(src, pr)) { const after = kidsOf(pr).filter((c) => /^w:(cnfStyle|tcW)$/.test(c.tag)).pop(), at = after ? after.e : openEnd(src, pr); edits.push({ s: at, e: at, t: el }); }
          else if (pr) edits.push({ s: pr.s, e: pr.e, t: `<w:tcPr>${el}</w:tcPr>` });
          else { const at = openEnd(src, tc); edits.push({ s: at, e: at, t: `<w:tcPr>${el}</w:tcPr>` }); }
        }
        // a row whose gaps ran over columns that went: they're shorter now; a row left no cell to take the columns
        // keeps reaching the grid with its gridAfter
        const end = r.cells.length ? r.cells[r.cells.length - 1].col + r.cells[r.cells.length - 1].span : r.before;
        const gb = r.before - drop.filter((g) => g < r.before).length, ga = r.after - drop.filter((g) => g >= end && g < end + r.after).length + lead;
        const setGap = (tag: string, n: number, was: number) => {
          if (n === was) return;
          const at = r.trPr && kidsOf(r.trPr).find((c) => c.tag === tag), el = n > 0 ? `<w:${tag.slice(2)} w:val="${n}"/>` : "";
          if (at) edits.push({ s: at.s, e: at.e, t: el });
          else if (r.trPr && !selfClosing(src, r.trPr)) { const p = openEnd(src, r.trPr); edits.push({ s: p, e: p, t: el }); }
          else if (r.trPr) edits.push({ s: r.trPr.s, e: r.trPr.e, t: `<w:trPr>${el}</w:trPr>` });
          else { const ex = kidsOf(r.tr).find((c) => c.tag === "w:tblPrEx"), p = ex ? ex.e : openEnd(src, r.tr); edits.push({ s: p, e: p, t: `<w:trPr>${el}</w:trPr>` }); }
        };
        setGap("w:gridBefore", gb, r.before);
        setGap("w:gridAfter", ga, r.after);
      }
    }
    return apply(src, edits);
  };
  // 3: runs inserted or deleted (a move's ends): an insertion accepted / a deletion rejected stays as ordinary runs (a
  // deletion's w:delText and w:delInstrText become w:t and w:instrText), the others go
  const isRun = (k: XS, parent: XS) => CONTAINERS.has(k.tag) && mine(k, which) && parent.tag !== "w:rPr" && parent.tag !== "w:trPr";
  const runs = (src: string) => {
    const edits: { s: number; e: number; t: string }[] = [];
    const walk = (x: XS) => {
      for (const k of kidsOf(x)) {
        if (isRun(k, x) && !has(k, (y) => CONTAINERS.has(y.tag) && mine(y, which) && !(kidsOf(y).length === 0))) {
          if (selfClosing(src, k)) { edits.push({ s: k.s, e: k.e, t: "" }); continue; }
          const keeps = (k.tag === "w:ins" || k.tag === "w:moveTo") === accept;
          // (a range's marker inside it, a bookmark's or a move's, isn't a run: it stays where it was)
          if (!keeps) { edits.push({ s: k.s, e: k.e, t: kidsOf(k).filter((c) => BETWEEN.test(c.tag)).map((c) => src.slice(c.s, c.e)).join("") }); continue; }
          edits.push({ s: k.s, e: openEnd(src, k), t: "" }, { s: closeStart(src, k), e: k.e, t: "" });
          if (k.tag === "w:del" || k.tag === "w:moveFrom") {
            const swap = (y: XS) => { for (const c of kidsOf(y)) { if (c.tag === "w:delText" || c.tag === "w:delInstrText") { const to = c.tag === "w:delText" ? "w:t" : "w:instrText"; edits.push({ s: c.s + 1, e: c.s + 1 + c.tag.length, t: to }); if (!selfClosing(src, c)) { const cs = closeStart(src, c); edits.push({ s: cs + 2, e: cs + 2 + c.tag.length, t: to }); } } else swap(c); } };
            swap(k);
          }
          continue;
        }
        walk(k);
      }
    };
    walk(parseAt(src));
    return apply(src, edits);
  };
  // 4: paragraph marks. The marker goes either way; a mark that goes (an accepted deletion or move away, a rejected
  // insertion or move here) joins its paragraph's words to the next paragraph, which keeps its own properties and mark
  // (Word keeps a paragraph's properties in its mark: the mark that went took this paragraph's with it). A run of such
  // marks makes one paragraph, the last one's. Markers between the paragraphs (bookmarks, a move's range) go inside.
  const marks = (src: string) => {
    const edits: { s: number; e: number; t: string }[] = [];
    const markOf = (p: XS) => kidsOf(kidsOf(kidsOf(p).find((c) => c.tag === "w:pPr") ?? ({ kids: [] } as unknown as XS)).find((c) => c.tag === "w:rPr") ?? ({ kids: [] } as unknown as XS)).find((c) => CONTAINERS.has(c.tag) && mine(c, which));
    const pPrOf = (p: XS) => kidsOf(p).find((c) => c.tag === "w:pPr");
    const contentOf = (p: XS) => src.slice(pPrOf(p)?.e ?? openEnd(src, p), closeStart(src, p));
    const inside = (p: XS) => has(p, (y) => y.tag === "w:p" && !!markOf(y)); // a text box's paragraphs, decided first
    const first0 = (g: XS[]) => g[0];
    const goesMark = (p: XS) => { const m = markOf(p); return !!m && (m.tag === "w:del" || m.tag === "w:moveFrom") === accept; };
    const words = (p: XS) => /<w:r\b/.test(contentOf(p));
    const walk = (x: XS) => {
      const ks = kidsOf(x);
      for (let i = 0; i < ks.length; i++) {
        const p = ks[i];
        // a content control's last paragraph whose mark goes, with nothing left in it (a table of contents put in and
        // rejected, its words and marks all inserted): it goes, and a control left with no paragraph goes too, as Word
        // leaves it (the oracle's toc-inserted); one with words keeps them, its mark just stops being a change
        if (p.tag === "w:sdt") {
          const content = kidsOf(p).find((c) => c.tag === "w:sdtContent"), inner = content ? kidsOf(content) : [];
          const last = inner[inner.length - 1];
          if (last?.tag === "w:p" && !inside(last) && goesMark(last) && !inner.slice(0, -1).some((c) => c.tag === "w:p" && goesMark(c))) {
            const alone = inner.filter((c) => !BETWEEN.test(c.tag)).length === 1;
            if (!words(last)) edits.push(alone ? { s: p.s, e: p.e, t: "" } : { s: last.s, e: last.e, t: "" });
            else { const m = markOf(last)!; edits.push({ s: m.s, e: m.e, t: "" }); }
            continue;
          }
          walk(p);
          continue;
        }
        if (p.tag !== "w:p") { walk(p); continue; }
        if (inside(p)) { walk(p); continue; }
        const m = markOf(p);
        if (!m) continue;
        const goes = (m.tag === "w:del" || m.tag === "w:moveFrom") === accept;
        // the group: this paragraph and the ones its going marks join it to
        const group: XS[] = [p], between: string[] = [];
        let j = i, last = p, lastMark: XS | undefined = m, lastGoes = goes, into: { tbl: XS; gap: string } | null = null, carry = "";
        while (lastGoes) {
          let k = j + 1, gap = carry;
          carry = "";
          while (k < ks.length && BETWEEN.test(ks[k].tag)) { gap += src.slice(ks[k].s, ks[k].e); k++; }
          if (k < ks.length && ks[k].tag === "w:tbl") { into = { tbl: ks[k], gap }; break; } // a table next: into its first cell
          // a content control whose paragraphs' marks all go too (a table of contents put in, rejected), a paragraph
          // after it: the words go on through it to that paragraph, and the control goes, as Word joins them (the
          // oracle's toc-inserted-mid)
          const inner = k < ks.length && ks[k].tag === "w:sdt" ? kidsOf(kidsOf(ks[k]).find((c) => c.tag === "w:sdtContent") ?? ({ kids: [] } as unknown as XS)) : [];
          let after = k + 1;
          while (after < ks.length && BETWEEN.test(ks[after].tag)) after++;
          if (inner.some((c) => c.tag === "w:p") && inner.every((c) => BETWEEN.test(c.tag) || (c.tag === "w:p" && !inside(c) && goesMark(c))) && ks[after]?.tag === "w:p") {
            for (const c of inner) { if (BETWEEN.test(c.tag)) { gap += src.slice(c.s, c.e); continue; } between.push(gap); gap = ""; group.push(c); last = c; }
            carry = gap; j = k; lastMark = markOf(last); lastGoes = true;
            continue;
          }
          if (k >= ks.length || ks[k].tag !== "w:p") break;
          if (inside(ks[k])) { walk(ks[k]); i = k; group.length = 0; break; } // its text box first; this join next time
          between.push(gap); group.push(ks[k]); j = k; last = ks[k];
          lastMark = markOf(last); lastGoes = !!lastMark && (lastMark.tag === "w:del" || lastMark.tag === "w:moveFrom") === accept;
        }
        if (!group.length) continue;
        // (at a content control's end, the last mark that goes is left for the control: its words go after it)
        let rest = j + 1;
        while (rest < ks.length && BETWEEN.test(ks[rest].tag)) rest++;
        const defer = x.tag === "w:sdtContent" && lastGoes && rest >= ks.length && !into;
        // (a table whose first cell can't take the words: the join stops before it, as for anything kept whole)
        const target = into ? firstPara(into.tbl) : undefined;
        if (into && target) {
          // Word puts the words at the start of the table's first paragraph, which keeps its own properties; once that
          // paragraph's own mark is decided (a later round), when it has one of these pending
          if (!markOf(target) && !inside(target)) {
            const body = group.map((g, n) => (n ? between[n - 1] : "") + contentOf(g)).join("") + into.gap;
            edits.push({ s: first0(group).s, e: into.tbl.s, t: "" });
            // an empty cell's paragraph may close itself (<w:p/>): it's opened, so the words go inside it
            if (selfClosing(src, target)) edits.push({ s: target.s, e: target.e, t: `${openTag(src, target)}${body}</w:p>` });
            else { const at = pPrOf(target)?.e ?? openEnd(src, target); edits.push({ s: at, e: at, t: body }); }
          }
          i = j;
          continue;
        }
        if (group.length === 1) { if (!defer) edits.push({ s: m.s, e: m.e, t: "" }); continue; }
        const first = group[0], lastPr = pPrOf(last);
        // the last paragraph's properties, less its own marker when that was decided too (it stays, so only the marker goes)
        const pPr = !lastPr ? "" : lastMark && !defer && has(lastPr, (y) => y === lastMark) ? src.slice(lastPr.s, lastMark.s) + src.slice(lastMark.e, lastPr.e) : src.slice(lastPr.s, lastPr.e);
        const body = group.map((g, n) => (n ? between[n - 1] : "") + contentOf(g)).join("");
        edits.push({ s: first.s, e: last.e, t: `${openTag(src, last)}${pPr}${body}</w:p>` });
        i = j; // the group is done
      }
    };
    walk(parseAt(src));
    return apply(src, edits);
  };
  // 5: a move's range markers once the move is decided (its start names the author; its end shares the start's id)
  const ranges = (src: string) => {
    if (!/<w:move(?:From|To)Range(?:Start|End)\b/.test(src)) return src;
    const ids = new Set<string>(), edits: { s: number; e: number; t: string }[] = [];
    const all: XS[] = [];
    const walk = (x: XS) => { for (const k of kidsOf(x)) { if (RANGE.test(k.tag)) all.push(k); else walk(k); } };
    walk(parseAt(src));
    for (const k of all) if (k.tag.endsWith("Start") && mine(k, which)) ids.add(k.attrs["w:id"] ?? "");
    for (const k of all) if (ids.has(k.attrs["w:id"] ?? "")) edits.push({ s: k.s, e: k.e, t: "" });
    return apply(src, edits);
  };
  let src = `<r>${xml}</r>`;
  src = settle(src, props);
  // (a row left pending on purpose changes nothing in the XML but lets the table round it be decided next time round)
  for (let k = 0; k < 64; k++) { const next = rows(src); if (next === src) break; src = next; }
  src = src.split(STAY).join("");
  src = settle(src, cells);
  src = settle(src, runs);
  src = settle(src, marks);
  src = ranges(src);
  return src.slice(3, -4);
}

// ── what the editor keeps whole (text boxes, content controls…): islands, decided in their XML ──
/** An island's XML: its own (made, updated or decided here) or the file's. */
export const islandXml = (attrs: Record<string, any>, islands: Record<string, string> = {}) => String(attrs.xml || islands[attrs.id] || "");
/** Every kind of node that keeps Word XML whole, the one list the change count, Accept / Reject and the accepted
 *  exports all read (a kind left out would hide its changes from all three): where its XML is, and what the node says
 *  once that XML is decided. A table of contents updated here is new XML of its own, with nothing in it to decide. */
export type KeptKind = { xml: (attrs: Record<string, any>, islands: Record<string, string>) => string; after: (attrs: Record<string, any>, decided: string) => Record<string, unknown> };
const piece: KeptKind = {
  xml: islandXml,
  // its words always from the decided XML, whatever it showed before (words all deleted, rejected, come back); a text
  // box's edited here stay (made over the decided XML when it's saved)
  after: (a, y) => { const words = a.kind === "textbox" && Array.isArray(a.edit) ? undefined : islandWords(String(a.kind ?? ""), y); return { xml: y, ...(words === undefined ? {} : { text: words || null }) }; },
};
export const KEPT_KINDS: Record<string, KeptKind> = {
  island: piece, islandBlock: piece, islandMark: piece,
  toc: {
    xml: (a, islands) => (a.changed ? "" : islandXml(a, islands)),
    after: (a, y) => { const { entries, title } = tocEntriesOf(all(parseAt(`<r>${y}</r>`), "w:p"), a.levels ?? {}, a.titles ?? []); return { xml: y, entries, title: title || a.title || null }; },
  },
};
/** A node's kept XML, when its kind keeps any (KEPT_KINDS), else "". */
export const keptXmlOf = (type: string, attrs: Record<string, any> | undefined, islands: Record<string, string> = {}) => (KEPT_KINDS[type] && attrs ? KEPT_KINDS[type].xml(attrs, islands) : "");
/** The tracked changes inside what a document keeps whole. */
export const islandRevisions = (doc: PmNode, islands: Record<string, string> = {}) => {
  const out: { id: string; author: string }[] = [];
  doc.descendants((n) => { const x = keptXmlOf(n.type.name, n.attrs, islands); if (x) out.push(...xmlRevisions(x)); return true; });
  return out;
};
/** The words a kept piece shows, as the importer reads them (docx-import.ts paraText): each paragraph's text, one per
 *  line; a text box's from its first copy. */
function shownText(xml: string, box: boolean, word = "w:t"): string {
  const root = parseAt(`<r>${xml}</r>`);
  const find = (x: XS, tag: string, out: XS[] = [], stop?: string): XS[] => { for (const k of kidsOf(x)) { if (k.tag === tag) out.push(k); else if (k.tag !== stop) find(k, tag, out, stop); } return out; };
  const scope = box ? find(root, "w:txbxContent", [], "mc:Fallback")[0] : root;
  if (!scope) return "";
  const text = (x: XS) => find(x, word).map((t) => t.kids.filter((k) => typeof k === "string").join("")).join("");
  const paras = find(scope, "w:p");
  return (paras.length ? paras.map(text) : [text(scope)]).filter(Boolean).join("\n");
}
// the kept pieces whose words are not their XML's text (a symbol's sign, a custom note mark, a marker, a picture or
// chart's label): no decision changes what they show
const WORDLESS = new Set(["symbol", "note", "marker", "picture", "chart", "smartart", "shape"]);
/** The words a kept piece shows once its XML is decided; undefined when they don't come from its text. */
function islandWords(kind: string, xml: string): string | undefined {
  if (WORDLESS.has(kind)) return undefined;
  if (kind === "textbox") return boxShown(xml); // (as the importer reads it: the same words, opened again)
  if (kind === "equation") return shownText(xml, false, "m:t");
  return shownText(xml, false);
}
/** Decide the tracked changes inside a document's islands, in `tr`; the words a piece shows follow (a text box's, unless
 *  they were edited here: the edit stays, made over the decided XML when it's saved). */
export function decideIslands(tr: Transaction, islands: Record<string, string>, accept: boolean, which: Which = {}): Transaction {
  const gone: { pos: number; size: number }[] = [];
  tr.doc.descendants((n, pos) => {
    const kind = KEPT_KINDS[n.type.name];
    if (!kind) return true;
    const x = kind.xml(n.attrs, islands);
    if (!x) return true;
    const y = decideXml(x, accept, which);
    // (nothing of it left, as when every paragraph of a content control put in is rejected: it goes)
    if (!y.trim() && n.isBlock) { gone.push({ pos, size: n.nodeSize }); return true; }
    if (y !== x) tr.setNodeMarkup(pos, undefined, { ...n.attrs, ...kind.after(n.attrs, y) });
    return true;
  });
  for (const g of gone.reverse()) tr.delete(g.pos, g.pos + g.size);
  return tr;
}

// ── one decision, the one way every caller makes it ──
/** Accept or reject in a story, as the review bar does it: what the story keeps whole (its islands; all, or one
 *  reviewer's: a single change is always in the text), then the text (track.ts decide). */
export function decision(state: EditorState, accept: boolean, which: Which, islands: Record<string, string>): Transaction {
  // (the islands first: one with nothing left goes before the paragraph marks are decided, so a mark that goes joins
  // its words to the paragraph after it, as Word joins them through a table of contents rejected whole: the oracle's
  // toc-inserted-mid; a single change there is found by its id in that XML)
  const tr = decideIslands(state.tr, islands, accept, which), text = decide(tr.docChanged ? EditorState.create({ doc: tr.doc }) : state, accept, which);
  for (const st of text.steps) tr.step(st);
  tr.setMeta(trackKey, text.getMeta(trackKey));
  return endMoves(tr, islands);
}
/** A move's range markers go once none of the move is tracked any more: accepting or rejecting it ends it (as the
 *  writer leaves them out of the file: marker.ts deadMoveMarkers), so the editor holds what the file will open as. */
function endMoves(tr: Transaction, islands: Record<string, string>): Transaction {
  for (const f of deadMoveMarkers(tr.doc, islands)) tr.delete(f.pos, f.pos + f.size);
  return tr;
}
/** A decision applied, and its tables put right the way the editor's own table plugin puts them right after every
 *  change (prosemirror-tables fixTables, run by tableEditing): what the editor shows is what every export reads. */
export function settled(state: EditorState, tr: Transaction): EditorState {
  const next = state.apply(tr);
  const fix = fixTables(next, state);
  return fix ? next.apply(fix) : next;
}

// ── notes: their own blocks, decided as the text is ──
const docOf = (schema: Schema, note: DocNote) => schema.nodeFromJSON({ type: "doc", content: note.content.length ? note.content : [{ type: "paragraph" }] });
/** The tracked changes in the notes: in their text, and inside what they keep whole (a content control in a note). */
export function noteChanges(notes: Record<string, DocNote>, schema: Schema, islands: Record<string, string> = {}): { id: string; author: string; nid: string }[] {
  return Object.values(notes).flatMap((n) => { const d = docOf(schema, n); return [...changes(d), ...islandRevisions(d, islands)].map((c) => ({ id: c.id, author: c.author, nid: n.nid })); });
}
/** The notes with their changes (all, or one author's) accepted or rejected; the same object when nothing changed. */
export function decideNotes(notes: Record<string, DocNote>, schema: Schema, accept: boolean, which: Which = {}, islands: Record<string, string> = {}): Record<string, DocNote> {
  let changed = false;
  const out: Record<string, DocNote> = {};
  const ours = (c: { author: string; id: string }) => (which.author === undefined || c.author === which.author) && (!which.ids || which.ids.includes(c.id));
  for (const [nid, n] of Object.entries(notes)) {
    const doc = docOf(schema, n);
    if (!changes(doc).some(ours) && !islandRevisions(doc, islands).some(ours)) { out[nid] = n; continue; }
    const st = EditorState.create({ schema, doc });
    out[nid] = { ...n, content: (settled(st, decision(st, accept, which, islands)).doc.toJSON().content ?? []) as PNode[] };
    changed = true;
  }
  return changed ? out : notes;
}

// ── headers and footers: Word XML the editor keeps whole ──
/** The file's header and footer parts. */
export function headerFooterParts(pkg: Pkg, main: string): string[] {
  return pkg.rels(main).filter((r) => !r.external && (r.type === REL.header || r.type === REL.footer)).map((r) => resolveTarget(main, r.target)).filter((p) => pkg.has(p));
}
/** What the editor keeps whole outside its text, which Accept all and Reject all reach through the decisions they
 *  record (applied as the file is saved): the header and footer parts, and the notes the text doesn't refer to itself
 *  (a note a kept table or a text box refers to: decided with everything else, not left behind). */
export function keptStories(source: DocxSource): string[] {
  const pkg = new Pkg(source.zip);
  return [...headerFooterParts(pkg, source.main).map((p) => pkg.read(p) ?? ""), source.notes?.footnote?.keep ?? "", source.notes?.endnote?.keep ?? ""].filter(Boolean);
}
export type Decision = { accept: boolean; author?: string; ids?: string[] };
/** A header or footer part with the review decisions made so far applied, in order. */
export const decided = (xml: string, decisions: Decision[]) => decisions.reduce((x, d) => decideXml(x, d.accept, { ...(d.author === undefined ? {} : { author: d.author }), ...(d.ids ? { ids: d.ids } : {}) }), xml);

/** Accept all / Reject all (or all by one reviewer, or the changes with these ids: a single one) through the whole
 *  document, as the review bar does it: the text, what it keeps whole, the notes, the headers and footers. No DOM: the oracle test runs it against Word's own. */
export function decideModel(m: DocModel, schema: Schema, accept: boolean, which: Which = {}): DocModel {
  const islands = m.source?.islands ?? {};
  const st = EditorState.create({ schema, doc: schema.nodeFromJSON(m.doc) });
  const doc = settled(st, decision(st, accept, which, islands)).doc.toJSON() as PNode;
  const notes = m.notes ? decideNotes(m.notes, schema, accept, which, islands) : m.notes;
  let decisions = m.decisions ?? [];
  const ours = (r: { id: string; author: string }) => (which.author === undefined || r.author === which.author) && (!which.ids || which.ids.includes(r.id));
  if (m.source && keptStories(m.source).some((x) => xmlRevisions(decided(x, decisions)).some(ours))) decisions = [...decisions, { accept, ...(which.author === undefined ? {} : { author: which.author }), ...(which.ids ? { ids: which.ids } : {}) }];
  return { ...m, doc, notes, decisions };
}
