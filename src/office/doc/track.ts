// Tracked changes in the editor: the marks and paragraph attributes a Word revision becomes (insertion, deletion,
// format change; a paragraph mark inserted or deleted, a paragraph's properties changed), accepting and rejecting them
// one at a time / all / by author, and the Track Changes switch that records the user's own edits as revisions with
// this OS's owner name and the time. What Word does on accept / reject (ECMA-376 Part 1 §17.13.5: ins, del, moveFrom,
// moveTo, rPrChange, pPrChange; the paragraph mark's ins / del in w:pPr/w:rPr) is what this does: accepting an
// insertion keeps the text, rejecting it removes it; accepting a deletion removes the text, rejecting it keeps it;
// rejecting a format change puts the old formatting back; a paragraph mark that goes joins its paragraph with the
// next one. No DOM: runs in Node too (EditorState + transactions).
import { EditorState as EditorStateClass, NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { liftListItem, sinkListItem } from "@tiptap/pm/schema-list";
import { Fragment, Node as PmNodeClass, Slice, type Mark as PmMark, type Node as PmNode, type NodeType, type Schema } from "@tiptap/pm/model";
import { AddMarkStep, Mapping, RemoveMarkStep, ReplaceAroundStep, ReplaceStep, canJoin, canSplit, findWrapping, liftTarget } from "@tiptap/pm/transform";
import { TableMap } from "@tiptap/pm/tables";
import { DEFAULTS, FORMAT_MARKS, LIST_INDENT, PARA_KEYS, linedLook, listNumbering, resolvePara, sameLook, type DocSettings } from "./model.ts";
import { joinIntoNext } from "./para-mark.ts";
export { FORMAT_MARKS };

export type Rev = { id: string; author: string; date: string };
export type Change = { kind: "insertion" | "deletion" | "formatChange" | "pIns" | "pDel" | "pChange" | "pMark" | "pSect" | "rIns" | "rDel"; id: string; author: string; date: string; from: number; to: number; move?: string };
const REV_MARKS = ["insertion", "deletion", "formatChange"] as const;

let seq = 0;
/** A revision id for a change made here: the writer gives it a number unique in the file. */
export const newRevId = () => `os-${Date.now().toString(36)}-${(seq++).toString(36)}`;
/** Word's own form of a revision's date: local time, written with a "Z" (as for comments). */
export function revDate(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00Z`;
}

/** Each reviewer's colour, the same every time (Word gives each author their own). */
const PALETTE = ["#1a56b8", "#b3261e", "#1e7d32", "#8e24aa", "#b25e00", "#00796b", "#c2185b", "#455a64"];
export function authorColor(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

// ── finding the changes ──
/** Every change in the document, in order: runs of one revision mark joined, paragraph changes at their paragraph. */
export function changes(doc: PmNode): Change[] {
  const out: Change[] = [];
  const open = new Map<string, Change>();
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      for (const k of ["pIns", "pDel", "pChange", "pMark", "pSect"] as const) {
        const a = node.attrs[k];
        if (a) out.push({ kind: k, id: String(a.id), author: String(a.author ?? ""), date: String(a.date ?? ""), from: pos, to: pos + node.nodeSize, ...(a.move ? { move: String(a.move) } : {}) });
      }
    }
    // a table row inserted or deleted
    const r = node.type.name === "tableRow" ? node.attrs.rRev : null;
    if (r) out.push({ kind: r.kind === "del" ? "rDel" : "rIns", id: String(r.id), author: String(r.author ?? ""), date: String(r.date ?? ""), from: pos, to: pos + node.nodeSize });
    // a table of contents put in (its field's words and paragraph marks inserted, as Word marks them)
    const ti = node.type.name === "toc" ? node.attrs.ins : null;
    if (ti) out.push({ kind: "insertion", id: String(ti.id), author: String(ti.author ?? ""), date: String(ti.date ?? ""), from: pos, to: pos + node.nodeSize });
    if (!node.isInline) return true;
    const here = new Set<string>();
    for (const m of node.marks) {
      if (!(REV_MARKS as readonly string[]).includes(m.type.name)) continue;
      const key = `${m.type.name}:${m.attrs.id}`;
      here.add(key);
      const cur = open.get(key);
      if (cur && cur.to === pos) cur.to = pos + node.nodeSize;
      else { const c: Change = { kind: m.type.name as Change["kind"], id: String(m.attrs.id), author: String(m.attrs.author ?? ""), date: String(m.attrs.date ?? ""), from: pos, to: pos + node.nodeSize, ...(m.attrs.move ? { move: String(m.attrs.move) } : {}) }; open.set(key, c); out.push(c); }
    }
    return false;
  });
  return out.sort((a, b) => a.from - b.from || a.to - b.to);
}
export const authors = (doc: PmNode) => [...new Set(changes(doc).map((c) => c.author))].sort();

// ── accepting and rejecting ──
/** Accept or reject some changes. `which`: every change, the ones with these ids, or one author's. */
export function decide(state: EditorState, accept: boolean, which: { ids?: string[]; author?: string } = {}): Transaction {
  const tr = state.tr;
  tr.setMeta(trackKey, { skip: true });
  const all = changes(state.doc).filter((c) => (!which.ids || which.ids.includes(c.id)) && (which.author === undefined || c.author === which.author));
  // (a list made here, with no numbering yet, is a list of its own in the file, the writer giving each its own: named
  // now, so a decision that puts two such lists side by side keeps them two, as Word reads them; one inside a list item
  // goes on in that list's numbering, as before)
  // (and one made here inside an item of a list made here goes on in that list's numbering where the writer numbers it
  // so, so a join that puts it beside another list keeps it its own: named as the writer numbers them, paragraph by
  // paragraph, docx-write.ts numFor: a list's own numbering from its first paragraph, its parent's when that one has
  // its numbering by then, and the lists round it that stand for levels Word skips, with no paragraph of their own
  // yet, numbered with it)
  const named = new Map<number, string>(), seen = new Set<number>();
  if (all.length) state.doc.descendants((n, pos) => {
    if (!n.isTextblock) return true;
    const $p = state.doc.resolve(pos), lists: { pos: number; node: PmNode }[] = [];
    for (let d = 1; d <= $p.depth; d++) { const x = $p.node(d); if (x.type.name === "bulletList" || x.type.name === "orderedList") lists.push({ pos: $p.before(d), node: x }); }
    const inner = lists[lists.length - 1];
    if (!inner || seen.has(inner.pos)) return false;
    // (by the writer's own rule, model.ts listNumbering: the list round it it goes on numbering from, through lists
    // standing for levels Word skips, takes its name, or the writer's numbering when it's the file's; with none, a name
    // of its own; the lists on the way numbered with it, review round 23)
    const posOf = new Map(lists.map((l) => [l.node, l.pos]));
    const way = listNumbering(lists.slice(0, -1).map((l) => l.node), inner.node, (x) => seen.has(posOf.get(x)!), (x) => x.firstChild?.firstChild, (x) => x.type.name);
    const name = inner.node.attrs.numId ? null : way.from ? named.get(posOf.get(way.from)!) ?? null : `os-list-${newRevId()}`;
    seen.add(inner.pos);
    if (name) named.set(inner.pos, name);
    for (const up of way.between) { const at = posOf.get(up)!; seen.add(at); if (!up.attrs.numId && name) named.set(at, name); }
    return false;
  });
  for (const [pos, name] of named) tr.setNodeMarkup(pos, undefined, { ...state.doc.nodeAt(pos)!.attrs, numId: name });
  // paragraph joins change positions: text first (last to first), then paragraph marks (last to first)
  for (const c of all.filter((c) => !c.kind.startsWith("p") && !c.kind.startsWith("r")).reverse()) {
    const from = tr.mapping.map(c.from), to = tr.mapping.map(c.to);
    const type = state.schema.marks[c.kind];
    const own = (m: PmMark) => m.type === type && String(m.attrs.id) === c.id;
    const drop = () => tr.doc.nodesBetween(from, to, (n, pos) => {
      if (n.type.name === "toc" && n.attrs.ins && String(n.attrs.ins.id) === c.id) tr.setNodeMarkup(pos, undefined, { ...n.attrs, ins: null });
      for (const m of n.marks) if (own(m)) tr.removeMark(Math.max(from, pos), Math.min(to, pos + n.nodeSize), m);
    });
    if (c.kind === "insertion") { if (accept) drop(); else tr.delete(from, to); }
    else if (c.kind === "deletion") { if (accept) tr.delete(from, to); else drop(); }
    else {
      // a format change: accepted, the new formatting stays; rejected, what it was before comes back
      if (!accept) {
        tr.doc.nodesBetween(from, to, (n, pos) => {
          const fc = n.marks.find(own);
          if (!fc || !n.isInline) return;
          const a = Math.max(from, pos), b = Math.min(to, pos + n.nodeSize);
          for (const m of n.marks) if (FORMAT_MARKS.includes(m.type.name)) tr.removeMark(a, b, m.type);
          for (const j of (fc.attrs.before ?? []) as { type: string; attrs?: Record<string, unknown> }[]) { const t = state.schema.marks[j.type]; if (t) tr.addMark(a, b, t.create(j.attrs ?? null)); }
          // Word's own change carries the whole rPr from before (§17.13.5.31): that comes back too, hidden text and
          // all the formatting the editor doesn't show
          const wr = state.schema.marks.wrun;
          if (wr && typeof fc.attrs.xml === "string" && fc.attrs.xml) { const k = n.marks.find((m) => m.type === wr)?.attrs.k ?? null; tr.removeMark(a, b, wr); tr.addMark(a, b, wr.create({ k, x: fc.attrs.xml, xm: fc.attrs.before ?? [] })); }
        });
      }
      drop();
    }
  }
  // table rows, before the paragraph marks (as Word decides them: a mark that goes then joins its words to what is
  // left, never into a row that's going): one that goes (an accepted deletion, a rejected insertion) takes its cells
  // with it, and a table left with no rows goes too
  // (a row a paragraph mark going now joins its words into stays, its own change left to decide, as Word leaves it)
  const into = new Set<number>();
  for (const c of all.filter((c) => c.kind === (accept ? "pDel" : "pIns"))) {
    const pos = tr.mapping.map(c.from), t = joinTarget(tr.doc, pos);
    if (t < 0) continue;
    // (a mark inserted and deleted, both accepted now, was never there: its paragraph goes, joining nothing, and the
    // row goes with its own change, as Word does it; the XML's rows pass reads the mark's first marker, its insertion)
    const pi = tr.doc.nodeAt(pos)?.attrs.pIns;
    if (accept && pi && all.some((x) => x.kind === "pIns" && x.id === String(pi.id))) continue;
    const $t = tr.doc.resolve(t), $p = tr.doc.resolve(pos);
    // (the first row of the table it goes into: the outermost one entered, a table in its first cell or not, as the
    // XML's rows pass keeps that table's first row: stories.ts)
    for (let d = 1; d <= $t.depth; d++) if ($t.node(d).type.name === "tableRow") { const at = $t.before(d); if ($p.pos > at && $p.pos < $t.after(d)) continue; into.add(at); break; }
  }
  for (const c of all.filter((c) => c.kind.startsWith("r")).reverse()) {
    const m = tr.mapping.mapResult(c.from); // (gone with a table that went: deleted on both sides)
    if (m.deletedAcross) continue;
    const row = tr.doc.nodeAt(m.pos);
    if (row?.type.name !== "tableRow") continue;
    if ((c.kind === "rDel") !== accept) { tr.setNodeMarkup(m.pos, undefined, { ...row.attrs, rRev: null }); continue; }
    if (into.has(tr.mapping.map(c.from)) || into.has(m.pos)) continue;
    dropRow(tr, m.pos);
  }
  // (each paragraph as it is now: a decision that puts a paragraph back in the lists makes the lists round it again
  // (placeIn), so another paragraph there is found as itself, where mapping its place can't say)
  const paraChanges = all.filter((c) => c.kind.startsWith("p")).reverse();
  // (one in a row that went is gone: its own properties changing replaces only its start, so it maps across)
  const itself = new Map(paraChanges.map((c) => { const r = tr.mapping.mapResult(c.from); return [c, r.deletedAcross ? null : tr.doc.nodeAt(r.pos)]; }));
  for (const c of paraChanges) {
    const m = tr.mapping.mapResult(c.from), was0 = itself.get(c);
    if (was0 === null) continue;
    let pos = m.pos;
    if (m.deleted || tr.doc.nodeAt(pos) !== was0) {
      let found = -1;
      if (was0) tr.doc.descendants((n, p) => { if (found >= 0) return false; if (n === was0) { found = p; return false; } return true; });
      if (found >= 0) pos = found;
      else if (m.deletedAcross) continue; // (in a row that went; its own properties changing replaces only its start)
    }
    const node = tr.doc.nodeAt(pos);
    if (!node?.isTextblock) continue;
    // (another change of the same paragraph finds it as it is after this one)
    const relink = (at: number) => { const now = tr.doc.nodeAt(at); if (now) for (const [k, v] of itself) if (v === was0 && k !== c) itself.set(k, now); };
    const clear = (extra: Record<string, unknown> = {}) => { tr.setNodeMarkup(pos, undefined, { ...node.attrs, [c.kind]: null, ...extra }); relink(pos); };
    // a paragraph change: rejected, its earlier properties come back, all of them when Word recorded them (pChange.xml
    // is the whole earlier pPr, §17.13.5.29: keep with next, page break before… as well as what the editor shows)
    if (c.kind === "pChange") {
      const pc = node.attrs.pChange ?? {}, was = pc.before ?? {}, xml = typeof pc.xml === "string" && pc.xml ? pc.xml : "";
      let p = pos;
      if (!accept) {
        // rejected, the earlier pPr comes back whole, and what the paragraph is follows from it in one step: a
        // paragraph first where it's to be one (a list holds paragraphs), then its place in the lists (Word's earlier
        // numbering, or where a change made here remembers it was), then a heading again once it's where it was (a
        // style change: the earlier style's kind and level)
        const schema = tr.doc.type.schema, lv = was.level0 !== undefined && was.level0 !== null ? Number(was.level0) : node.type.name === "heading" ? Number(node.attrs.level) || 1 : 0;
        const retype = (q: number, level: number) => {
          const n = tr.doc.nodeAt(q)!, t = level ? schema.nodes.heading : schema.nodes.paragraph, $q = tr.doc.resolve(q);
          if (n.type === t && (!level || Number(n.attrs.level) === level)) return;
          if ($q.parent.canReplaceWith($q.index(), $q.index() + 1, t)) tr.setNodeMarkup(q, t, { ...n.attrs, ...(level ? { level } : {}) });
        };
        if (!lv) retype(p, 0);
        // (a heading again is in no list: the importer makes a heading of it, never a list item)
        p = lv ? (listAt(tr.doc.resolve(p + 1)) ? relistTo(tr, p, null) : p) : "list" in was ? relistTo(tr, p, was.list as ListSpot) : xml ? relist(tr, p, numberingIn(xml)) : p;
        if (lv) retype(p, lv);
        // (and in a quote or not as the earlier style says, Word's Quote being a style on the paragraph: wrapped in one
        // or taken out of one in this same step, so the quote the writer writes is the style that came back, review
        // round 21)
        if (!lv && "quote0" in was && !listAt(tr.doc.resolve(p + 1))) {
          const $p = tr.doc.resolve(p + 1);
          let inQuote = false; for (let d = $p.depth - 1; d > 0; d--) if ($p.node(d).type.name === "blockquote") inQuote = true;
          const n = tr.doc.nodeAt(p)!, range = $p.blockRange(tr.doc.resolve(p + n.nodeSize - 1));
          if (range && was.quote0 && !inQuote) { const wrap = findWrapping(range, schema.nodes.blockquote); if (wrap) { tr.wrap(range, wrap); p += 1; } }
          else if (range && !was.quote0 && inQuote) {
            const target = liftTarget(range), steps = tr.mapping.maps.length;
            if (target !== null && target !== undefined) {
              tr.lift(range, target);
              // (the paragraph where the lift left it: the node itself, found by what it is)
              const near = tr.mapping.slice(steps).map(p, -1);
              let at = -1; tr.doc.nodesBetween(Math.max(0, near - 2), Math.min(tr.doc.content.size, near + 3), (x, q) => { if (at < 0 && x === n) at = q; return at < 0; });
              if (at >= 0) p = at;
            }
          }
        }
      }
      const here = tr.doc.nodeAt(p)!;
      // (one that went on under a number it can't go under now: lined up where it was)
      const under = !accept && "list" in was && (was.list as ListSpot)?.first === false && !listAt(tr.doc.resolve(p + 1)) ? { indentLeft: LIST_INDENT * ((was.list as NonNullable<ListSpot>).level + 1) } : {};
      // (the decided pPr remembers what the paragraph was when it came back: the writer keeps its style while it's still
      // that, whatever the style, a heading's of the file's own too)
      const kind = { type: here.type.name, level: here.type.name === "heading" ? Number(here.attrs.level) || 1 : 0 };
      // (and the code style's look is the earlier style's: Word's earlier pPr says whether it was Code)
      const look = !accept && "code0" in was && "codeStyle" in here.attrs ? { codeStyle: was.code0 && here.type.name === "paragraph" ? true : null } : {};
      tr.setNodeMarkup(p, undefined, { ...here.attrs, pChange: null, ...look, ...(accept ? {} : { ...Object.fromEntries(PARA_KEYS.map((k) => [k, was[k] ?? null])), ...under, ...(xml ? { ppr: { xml, at: { ...Object.fromEntries(PARA_KEYS.map((k) => [k, was[k] ?? null])), ...under }, list: listAt(tr.doc.resolve(p + 1)), ...kind }, breakBefore: /<w:pageBreakBefore(?![^>]*w:val="(?:0|false|off)")/.test(xml) || null } : {}) }) });
      relink(p);
      continue;
    }
    // the paragraph mark's formatting changed: accepted, it keeps what it has; rejected, what it had comes back
    if (c.kind === "pMark") { const pm = node.attrs.pMark ?? {}; clear({ markRpr: String((accept ? pm.now : pm.was) ?? "") }); continue; }
    // the section the paragraph ends changed its layout: accepted, it keeps the new one; rejected, the earlier comes back
    // (Word's own earlier sectPr comes back whole: the writer writes it, `sectPr`)
    if (c.kind === "pSect") { const ps = node.attrs.pSect ?? {}; clear(accept || !ps.was ? {} : { sect: { ...ps.was }, ...(typeof ps.xml === "string" && ps.xml && "sectPr" in node.attrs ? { sectPr: ps.xml } : {}) }); continue; }
    // the paragraph mark goes (an accepted deletion or move away, a rejected insertion or move here): as in Word, the
    // paragraph's words join the next paragraph, which keeps its own properties and its mark, with whatever is still
    // pending on them (the properties live in the mark, and this paragraph's mark is gone)
    const goes = (c.kind === "pDel") === accept;
    clear();
    if (goes) joinForward(tr, pos);
  }
  return tr;
}

/** Where a paragraph sits in the lists, as a paragraph change remembers it: its level, the kind of list and its
 *  numbering, and whether it's its item's numbered paragraph; null outside every list. */
export type ListSpot = { level: number; ordered: boolean; numId: string | null; first: boolean } | null;
const spotKey = (s: ListSpot) => (s ? `${s.level}|${s.ordered}|${s.first}` : "-");
/** A paragraph going on under a number (no number of its own, `s` not first) and the same paragraph out of every list
 *  (`m`, `t` null) that looks exactly as it did there, worked out as each is drawn and written (an item's look at that
 *  level, a body paragraph's from its own attributes: resolvePara), are one pPr in the file: no numbering, the same
 *  indent and spacing (and the importer reads the second as the first right after the list). Plain paragraphs only. */
function linedSame(n: PmNode, s: ListSpot, m: PmNode, t: ListSpot, look: DocSettings): boolean {
  if (!s || s.first || t || n.type.name !== "paragraph" || m.type.name !== "paragraph" || n.attrs.codeStyle || m.attrs.codeStyle) return false;
  return sameLook(linedLook(s.level, n.attrs, look), resolvePara(m.attrs, look, "body"));
}
function listMoves(was: PmNode, t: Mapping, extra: Mapping, out: Transaction, author: string, date: string, look: DocSettings) {
  const m = new Mapping();
  m.appendMapping(t); m.appendMapping(extra); m.appendMapping(out.mapping);
  const marks: { pos: number; attrs: Record<string, unknown> }[] = [], names = new Map<PmNode, string>();
  was.descendants((n, pos) => {
    if (!n.isTextblock) return true;
    const r = m.mapResult(pos + 1, 1);
    if (r.deleted || r.pos > out.doc.content.size) return false;
    const $n = out.doc.resolve(r.pos), node = $n.parent;
    if (!node.isTextblock || !("pChange" in node.attrs)) return false;
    const $w = was.resolve(pos + 1), before = listAt($w), now = listAt($n);
    if (spotKey(before) === spotKey(now)) return false;
    // (taken out of its list with its item, lined up where it was, or the other way: its pPr as it was, so no change,
    // as Word records none; one this edit gave it for its indent alone goes again)
    if (!n.attrs.pChange && (linedSame(n, before, node, now, look) || linedSame(node, now, n, before, look))) {
      if (node.attrs.pChange) marks.push({ pos: $n.before(), attrs: { ...node.attrs, pChange: null } });
      return false;
    }
    const pc = node.attrs.pChange as { xml?: string; before?: Record<string, unknown> } | null;
    // (one change per paragraph: one that already remembers its numbering, Word's or an earlier one here, keeps it)
    if (pc && (pc.xml || (pc.before && "list" in pc.before))) return false;
    const old = pc?.before ?? Object.fromEntries(PARA_KEYS.map((k) => [k, n.attrs[k] ?? null]));
    // (the list it was in, that list itself: a list made here has no numbering of the file's yet, so it's named now,
    // and the writer gives each name its own numbering; two lists are never one in the old state)
    const list = innerList($w), named = before && !before.numId && list ? { ...before, numId: names.get(list) ?? names.set(list, `os-list-${newRevId()}`).get(list)! } : before;
    marks.push({ pos: $n.before(), attrs: { ...node.attrs, pChange: { ...(pc ?? { id: newRevId(), author, date }), before: { ...old, list: named } } } });
    return false;
  });
  for (const k of marks) out.setNodeMarkup(k.pos, undefined, k.attrs);
  // (what's left of a list named here, the same kind, carries the name: its other paragraphs changed later remember
  // the same list)
  if (!names.size) return;
  const lists = new Map<number, string>();
  was.descendants((n, pos) => {
    if (!n.isTextblock) return true;
    const l = innerList(was.resolve(pos + 1)), name = l && names.get(l);
    const r = m.mapResult(pos + 1, 1);
    if (!name || r.deleted || r.pos > out.doc.content.size) return false;
    const $n = out.doc.resolve(r.pos), here = innerListAt($n);
    if (here && here.node.type === l!.type && !here.node.attrs.numId) lists.set(here.pos, name);
    return false;
  });
  for (const [p, name] of lists) { const n = out.doc.nodeAt(p); if (n) out.setNodeMarkup(p, undefined, { ...n.attrs, numId: name }); }
}
/** The list a position is in (the innermost): the node, in the document it was resolved in. */
function innerList($p: import("@tiptap/pm/model").ResolvedPos): PmNode | null { const l = innerListAt($p); return l ? l.node : null; }
function innerListAt($p: import("@tiptap/pm/model").ResolvedPos): { node: PmNode; pos: number } | null {
  for (let d = $p.depth; d > 0; d--) { const n = $p.node(d); if (n.type.name === "bulletList" || n.type.name === "orderedList") return { node: n, pos: $p.before(d) }; }
  return null;
}
/** The paragraph at `pos` put back where a paragraph change remembers it in the lists (`want`): its level (or out of
 *  every list), its list's kind and numbering, numbered or under the number before. Its position now. */
function relistTo(tr: Transaction, pos: number, want: ListSpot): number {
  return placeIn(tr, pos, want) ?? pos;
}
/** Put one paragraph back where it was in the lists, and nothing else: the lists round it read as the file holds them
 *  (each paragraph a number at a level, a kind and a numbering, or lined up under the number before it), that one
 *  paragraph's place set, and the lists made again from that the way the importer makes them (docx-import.ts nest:
 *  a level skipped stands as an item holding only the deeper list). Another paragraph's level, kind or numbering
 *  never changes (no lift or sink, which take an item's whole subtree with it). Its place now, or null when it can't. */
function placeIn(tr: Transaction, pos: number, want: ListSpot): number | null {
  const para = tr.doc.nodeAt(pos);
  if (!para?.isTextblock) return null;
  const isList = (n: PmNode | null | undefined) => !!n && (n.type.name === "bulletList" || n.type.name === "orderedList");
  const $p = tr.doc.resolve(pos);
  // (the story it's in: the text, a table's cell, a quote; the outermost list round it there, with a list right
  // before or after: what the file reads as one run of numbered paragraphs)
  let cd = $p.depth;
  while (cd > 0 && !/^(tableCell|tableHeader|blockquote)$/.test($p.node(cd).type.name)) cd--;
  let ld = -1;
  for (let d = cd + 1; d <= $p.depth; d++) if (isList($p.node(d))) { ld = d; break; }
  if (ld < 0 && $p.depth !== cd) return null;
  const box = $p.node(cd), at = $p.index(cd);
  let i0 = at, i1 = at;
  if (i0 > 0 && isList(box.child(i0 - 1))) i0--;
  if (i1 + 1 < box.childCount && isList(box.child(i1 + 1))) i1++;
  if (ld < 0 && i0 === at && i1 === at && !want) return pos;
  const start = $p.start(cd);
  let from = start;
  for (let k = 0; k < i0; k++) from += box.child(k).nodeSize;
  const made = listsAsRead(tr.doc.type.schema, box.content.content.slice(i0, i1 + 1), from, (node, at0) => (at0 === pos && node === para ? { spot: want } : null));
  if (!made || !box.type.validContent(Fragment.fromArray([...box.content.content.slice(0, i0), ...made.nodes, ...box.content.content.slice(i1 + 1)]))) return null;
  const to = from + box.content.content.slice(i0, i1 + 1).reduce((n, c) => n + c.nodeSize, 0), steps = tr.mapping.maps.length;
  tr.replaceWith(from, to, made.nodes);
  let found = -1;
  const end = tr.mapping.slice(steps).map(to), moved = made.target ?? para;
  tr.doc.nodesBetween(from, end, (n, q) => { if (found < 0 && n === moved) found = q; return found < 0; });
  return found < 0 ? null : found;
}
/** Blocks side by side in a story (lists among them) as the file reads them: each paragraph a number at a level, a
 *  kind and a numbering, or lined up under the number before it, or in no list; then nested again the way the
 *  importer nests them (docx-import.ts nest: a level skipped stands as an item holding only the deeper list; a level-0
 *  item of another numbering starts another list). `set` may give one block another place (a decision putting it
 *  back). A list made here, with no numbering yet, is its own numbering (the writer gives it one). Null when a list
 *  item starts with something that's neither words nor a list. */
export function listsAsRead(schema: Schema, blocks: readonly PmNode[], from: number, set: (node: PmNode, pos: number) => { spot: ListSpot } | null = () => null): { nodes: PmNode[]; target: PmNode | null } | null {
  const isList = (n: PmNode | null | undefined) => !!n && (n.type.name === "bulletList" || n.type.name === "orderedList");
  type Entry = { node: PmNode; spot: ListSpot; attrs: Record<string, unknown> | null; key: string | null; set?: boolean };
  const flat: Entry[] = [];
  // (a list's numbering: its numId; one made here with none yet goes on in its neighbour's, as the lists' own join has it)
  const keyOf = (l: PmNode) => (l.attrs.numId ? String(l.attrs.numId) : null);
  let ok = true;
  const add = (e: Entry, pos: number) => { const o = set(e.node, pos); flat.push(o ? { ...e, spot: o.spot, attrs: o.spot ? { numId: o.spot.numId } : null, key: o.spot ? o.spot.numId ?? null : null, set: true } : e); };
  const walk = (list: PmNode, level: number, at0: number) => {
    let ip = at0 + 1;
    list.forEach((item) => {
      let cp = ip + 1;
      item.forEach((c, _o, idx) => {
        if (isList(c)) walk(c, level + 1, cp);
        else if (c.isTextblock || idx > 0) add({ node: c, spot: { level: Math.min(8, level), ordered: list.type.name === "orderedList", numId: list.attrs.numId ?? null, first: idx === 0 && c.isTextblock }, attrs: list.attrs, key: keyOf(list) }, cp);
        else ok = false;
        cp += c.nodeSize;
      });
      ip += item.nodeSize;
    });
  };
  let cp = from;
  for (const c of blocks) { if (isList(c)) walk(c, 0, cp); else add({ node: c, spot: null, attrs: null, key: null }, cp); cp += c.nodeSize; }
  if (!ok) return null;
  type L = { type: NodeType; attrs: Record<string, unknown>; items: (PmNode | L)[][] };
  const out: (PmNode | L)[] = [];
  let stack: { list: L; level: number; ordered: boolean; key: string | null }[] = [], target: PmNode | null = null;
  for (const e of flat) {
    const s = e.spot;
    if (!s) { stack = []; out.push(e.node); continue; }
    if (!s.first) {
      const k = stack.findLastIndex((x) => x.level === s.level);
      // (under a number at its level: that item's; with none, a paragraph of its own, lined up where it was)
      if (k < 0 || !stack[k].list.items.length) {
        stack = [];
        const lined = e.node.isTextblock && "indentLeft" in e.node.attrs ? e.node.type.create({ ...e.node.attrs, indentLeft: LIST_INDENT * (s.level + 1) }, e.node.content, e.node.marks) : e.node;
        if (e.set) target = lined;
        out.push(lined);
        continue;
      }
      stack = stack.slice(0, k + 1);
      const items = stack[k].list.items;
      items[items.length - 1].push(e.node);
      continue;
    }
    while (stack.length && stack[stack.length - 1].level > s.level) stack.pop();
    let top = stack[stack.length - 1];
    if (top && top.level === s.level && (top.ordered !== s.ordered || (!!top.key && !!e.key && top.key !== e.key))) { stack.pop(); top = stack[stack.length - 1]; }
    while (!top || top.level < s.level) {
      const level = top ? top.level + 1 : 0, here = level === s.level;
      const type = schema.nodes[here || !top ? (s.ordered ? "orderedList" : "bulletList") : top.list.type.name];
      const list: L = { type, attrs: here && e.attrs && (e.attrs.numId ?? null) === s.numId ? { ...e.attrs } : { numId: s.numId }, items: [] };
      if (top) { const items = top.list.items; if (!items.length) items.push([]); items[items.length - 1].push(list); } else out.push(list);
      top = { list, level, ordered: s.ordered, key: e.key };
      stack.push(top);
      if (!here) list.items.push([]);
    }
    // (a list made here joining one of the file's: the file's numbering, as the lists' own join keeps it: OneList)
    if (!top.list.attrs.numId && e.attrs?.numId && top.level === s.level) { top.list.attrs = { ...e.attrs }; top.key = e.key; }
    top.list.items.push([e.node]);
  }
  const make = (x: PmNode | L): PmNode => (x instanceof PmNodeClass ? x : x.type.create(x.attrs, x.items.map((it) => schema.nodes.listItem.create(null, it.map(make)))));
  try { const nodes = out.map(make); for (const n of nodes) n.check(); return { nodes, target }; } catch { return null; }
}
/** A table row taken out as Word takes it out: a cell from a row above that reaches into it loses that row; a cell
 *  starting in it that reaches below leaves an empty cell of the rows it had left in the next row (its words go with the
 *  row); a table left with no rows goes. */
export function dropRow(tr: Transaction, pos: number) {
  const $r = tr.doc.resolve(pos), table = $r.parent;
  if (table.type.name !== "table") return;
  if (table.childCount === 1) { tr.delete($r.before(), $r.after()); return; }
  const tableStart = $r.start(), map = TableMap.get(table);
  let row = -1;
  table.forEach((_r, off, i) => { if (tableStart + off === pos) row = i; });
  if (row < 0) return;
  const steps = tr.mapping.maps.length, at = (p: number) => tr.mapping.slice(steps).map(p);
  const below: { col: number; cell: PmNode }[] = [], done = new Set<number>();
  for (let col = 0; col < map.width; col++) {
    const cp = map.map[row * map.width + col];
    if (done.has(cp)) continue;
    done.add(cp);
    const cell = table.nodeAt(cp)!, rect = map.findCell(cp);
    if (rect.top < row) tr.setNodeMarkup(at(tableStart + cp), undefined, { ...cell.attrs, rowspan: cell.attrs.rowspan - 1 });
    else if (rect.bottom > row + 1) below.push({ col: rect.left, cell });
  }
  // the next row: each such cell's empty remainder goes in at its column
  if (below.length && row + 1 < map.height) {
    const next = row + 1;
    for (const { col, cell } of below.reverse()) {
      let ins = -1;
      for (let c = col; c < map.width; c++) { const cp = map.map[next * map.width + c]; if (map.findCell(cp).top === next) { ins = tableStart + cp; break; } }
      if (ins < 0) { let off = 0; table.forEach((_r, o, i) => { if (i === next) off = o + _r.nodeSize - 1; }); ins = tableStart + off; }
      const filler = tr.doc.type.schema.nodes.paragraph.create();
      tr.insert(at(ins), cell.type.create({ ...cell.attrs, rowspan: cell.attrs.rowspan - 1 }, filler));
    }
  }
  const r = at(pos), node = tr.doc.nodeAt(r);
  if (node?.type.name === "tableRow") tr.delete(r, r + node.nodeSize);
}

/** A paragraph whose mark is gone: its words go to the start of the next paragraph in the same story (into a table
 *  that follows, as Word does; never out of a cell or past something the editor keeps whole), and it goes, with any
 *  list item or list it leaves empty. */
/** Where the words of the paragraph at `pos` go when its mark goes: the next paragraph in the same story (into a list,
 *  a quote, a table's first cell), or below 0 when there's none (a rule, a page break, something kept whole first). */
function joinTarget(doc: PmNode, pos: number): number {
  const node = doc.nodeAt(pos);
  if (!node?.isTextblock) return -1;
  const $p = doc.resolve(pos);
  // the story it's in: the document, or the table cell it sits in
  let d = $p.depth;
  while (d > 0 && !/^table(Cell|Header)$/.test($p.node(d).type.name)) d--;
  const limit = d > 0 ? $p.end(d) : doc.content.size;
  let next = -1;
  doc.nodesBetween(pos + node.nodeSize, limit, (n, p) => {
    if (next !== -1) return false;
    if (p < pos + node.nodeSize) return true; // an ancestor (a list it's in)
    if (n.isTextblock) { next = p; return false; }
    // into a list, a quote, or a table's first cell (Word puts the words at the start of the table)
    if (/^(bulletList|orderedList|listItem|blockquote|table|tableRow|tableCell|tableHeader)$/.test(n.type.name)) return !n.attrs?.gap;
    next = -2; // a rule, a page break, something kept whole: Word's join stops there
    return false;
  });
  return next;
}
function joinForward(tr: Transaction, pos: number) {
  const node = tr.doc.nodeAt(pos);
  if (!node?.isTextblock) return;
  const $p = tr.doc.resolve(pos);
  let d = $p.depth;
  while (d > 0 && !/^table(Cell|Header)$/.test($p.node(d).type.name)) d--;
  // the next Word paragraph is nothing but its page break (a block of its own: docx-import.ts): the words go into it,
  // before the break, a paragraph ending in its break, with that paragraph's key (its properties and mark); with no
  // words to bring, the paragraph whose mark went just goes
  const brk = tr.doc.resolve(pos + node.nodeSize).nodeAfter;
  if (brk?.type.name === "pageBreak" && $p.parent.type.name !== "listItem") {
    if (!node.content.size) { tr.delete(pos, pos + node.nodeSize); return; }
    const schema = tr.doc.type.schema, para = schema.nodes.paragraph, island = schema.nodes.island;
    if (!island || !para.validContent(node.content)) return;
    const made = para.create({ wid: brk.attrs.wid ?? null }, node.content.addToEnd(island.create({ id: `pb:${Math.random().toString(36).slice(2, 10)}`, kind: "break", label: "Page break", xml: '<w:r><w:br w:type="page"/></w:r>' })));
    tr.replaceWith(pos, pos + node.nodeSize + brk.nodeSize, made);
    return;
  }
  const next = joinTarget(tr.doc, pos);
  if (next < 0) return;
  const target = tr.doc.nodeAt(next);
  if (!target?.isTextblock || !target.type.validContent(target.content.append(node.content))) return;
  // a list item's numbered paragraph joining the item's next paragraph (one with no number, lined up under it): the
  // joined paragraph is that one, with no number, as in Word (unnumbered)
  const item = $p.depth >= 2 ? $p.parent : null;
  if (item?.type.name === "listItem" && $p.index() === 0 && item.childCount >= 2 && pos + node.nodeSize === next) {
    tr.replaceWith(pos, next + target.nodeSize, target.type.create(target.attrs, node.content.append(target.content), target.marks));
    unnumbered(tr, $p.before($p.depth));
    return;
  }
  // take the paragraph out, and the list item and list it leaves empty (when that would leave something the document
  // can't hold, a list item starting with a list, the mark just stops being a change)
  const inList = $p.depth >= 2 && $p.parent.type.name === "listItem";
  let from = pos, to = pos + node.nodeSize;
  for (let k = $p.depth; k > d && $p.node(k).childCount === 1 && /^(listItem|bulletList|orderedList|blockquote)$/.test($p.node(k).type.name); k--) { from = $p.before(k); to = $p.after(k); }
  // `next` is a place in the document as it is now: only the step taken here moves it (never the transaction's earlier
  // steps, which it was found after)
  const steps = tr.mapping.maps.length, $t = tr.doc.resolve(next), later = $t.parent.type.name === "listItem" && $t.index() > 0;
  try { tr.delete(from, to); } catch { return; }
  const into = tr.mapping.slice(steps).map(next);
  if (node.content.size) tr.insert(into + 1, node.content);
  // (the paragraph it joined went on under a number, and nothing is before it in its item now: it still has no number)
  const $n = tr.doc.resolve(into);
  if (later && $n.parent.type.name === "listItem" && $n.index() === 0) unnumbered(tr, $n.before());
  // (a join in or next to a list: the lists round it as the file reads them now, each numbering its own list; an item
  // the join left starting with a deeper list stands for a level Word skips, in the numbering inside it)
  else if (inList || $n.parent.type.name === "listItem") asRead(tr, into);
}
/** The lists round the paragraph at `pos` made again as the file reads them (listsAsRead, through placeIn), nobody's
 *  place in them changed. */
function asRead(tr: Transaction, pos: number) {
  if (!tr.doc.nodeAt(pos)?.isTextblock) return;
  const l = listAt(tr.doc.resolve(pos + 1));
  placeIn(tr, pos, l ? { level: l.level, ordered: l.ordered, numId: l.numId, first: l.first } : null);
}
/** A list item whose first paragraph has no number of its own now (lined up under one: Word's "continue the item"), as
 *  a join leaves one: that paragraph's place set to under the number before at its level, and the lists round it made
 *  again as the file reads them (placeIn, listsAsRead): the item before's next paragraph, with the rest of the item, or,
 *  with no number before it at that level, a paragraph of its own lined up there; every other paragraph keeps its own
 *  place (one lined up under an outer level stays under that level, never moved into another item). */
function unnumbered(tr: Transaction, itemFrom: number) {
  const item = tr.doc.nodeAt(itemFrom);
  if (item?.type.name !== "listItem" || !item.firstChild?.isTextblock) return;
  const l = listAt(tr.doc.resolve(itemFrom + 2));
  if (l) placeIn(tr, itemFrom + 1, { level: l.level, ordered: l.ordered, numId: l.numId, first: false });
}

/** Where a paragraph sits in the lists (its numbering then comes from the list): its level, the kind and numbering
 *  of its list, and whether it's its item's first paragraph (the one with the number); null outside a list. */
/** The numbering an earlier pPr says (§17.3.1.19 numPr): its level, null for none (numId 0, or no numPr and no style
 *  that might number it), undefined when it can't be told here. */
function numberingIn(ppr: string): number | null | undefined {
  const np = /<w:numPr\b[^>]*>([\s\S]*?)<\/w:numPr>/.exec(ppr);
  if (!np) return /<w:pStyle\b/.test(ppr) ? undefined : null;
  if (/<w:numId\b[^>]*w:val="0"/.test(np[1])) return null;
  return Number(/<w:ilvl\b[^>]*w:val="(\d+)"/.exec(np[1])?.[1] ?? 0);
}
/** The paragraph at `pos` moved, in `tr`, to list level `want` (null: out of every list) by the editor's own Tab and
 *  Shift+Tab (sink, lift); where it can't go (into a list it isn't in), it stays. Its position now. */
function relist(tr: Transaction, pos: number, want: number | null | undefined): number {
  if (want === undefined) return pos;
  // (set this paragraph's level, nothing else: placeIn; lift and sink only where that can't)
  const cur = listAt(tr.doc.resolve(pos + 1));
  if ((cur ? cur.level : null) === want && (!cur || cur.first)) return pos;
  const placed = placeIn(tr, pos, want === null ? null : { level: want, ordered: cur?.ordered ?? true, numId: cur?.numId ?? null, first: true });
  if (placed !== null) return placed;
  const item = tr.doc.type.schema.nodes.listItem;
  const move = (cmd: (st: EditorState, d: (t: Transaction) => void) => boolean) => {
    let t: Transaction | null = null;
    cmd(EditorStateOf(tr.doc, pos + 1), (x) => { t = x; });
    if (!t) return false;
    const from = tr.mapping.maps.length;
    for (const st of (t as Transaction).steps) tr.step(st);
    pos = tr.mapping.slice(from).map(pos);
    return true;
  };
  for (let i = 0; i < 10; i++) {
    const now = listAt(tr.doc.resolve(pos + 1)), level = now ? now.level : null;
    // numbered at its level: a paragraph that's a list item's next one (no number of its own) becomes an item of its
    // own there, as Enter at its start makes one
    if (level === want) {
      // (the item split just before it: the items before keep what they hold)
      if (now && !now.first && want !== null && canSplit(tr.doc, pos, 1)) { const from = tr.mapping.maps.length; tr.split(pos, 1); pos = tr.mapping.slice(from).map(pos, 1); }
      return pos;
    }
    if (level === null || !(want === null || level > want ? move(liftListItem(item)) : move(sinkListItem(item)))) return pos;
  }
  return pos;
}
const EditorStateOf = (doc: PmNode, at: number) => EditorStateClass.create({ doc, selection: TextSelection.create(doc, at) });
export function listAt($pos: import("@tiptap/pm/model").ResolvedPos): { level: number; ordered: boolean; numId: string | null; first: boolean } | null {
  let level = -1, inner: PmNode | null = null, first = false;
  for (let d = $pos.depth; d > 0; d--) {
    const n = $pos.node(d);
    if (n.type.name === "listItem" && level < 0 && !inner) first = $pos.index(d) === 0;
    if (n.type.name === "bulletList" || n.type.name === "orderedList") { level++; inner ??= n; }
  }
  return inner ? { level: Math.min(level, 8), ordered: inner.type.name === "orderedList", numId: inner.attrs.numId ?? null, first } : null;
}

// ── Track Changes: the user's own edits recorded as revisions ──
export const trackKey = new PluginKey<{ on: boolean }>("docTrack");
/** `refuse`: told, in a plain sentence, when an edit was stopped because Track changes couldn't record it; `look`: the
 *  document's own defaults, a paragraph's look is worked out from (model.ts resolvePara). */
export type TrackOptions = { author: () => string; on: () => boolean; refuse?: (why: string) => void; look?: () => DocSettings };
/** What the owner is told when Track changes stops an edit it couldn't record. */
export const UNTRACKABLE = "Track changes couldn't record that edit so that Reject all would put it back (it reshapes a table's edge or a list's), so nothing was changed. Turn Track changes off to make it, or make it in Word.";
/** A range's marker (a bookmark's, a move's, a comment's, a permission's start or end, §17.13.5–7): between runs, never
 *  a run itself, so never inside a tracked insertion or deletion (the importer reads one there as standing outside). */
export const rangeMarker = (n: PmNode) => n.type.name === "islandMark" && /^(bookmark|moveFromRange|moveToRange|commentRange|perm|customXml\w*Range)(Start|End)$/.test(String(n.attrs.label ?? ""));
/** A tracked change's mark (inserted, deleted, formatting changed): whether there's something to review, not what the
 *  words read as (that's accepted.ts). */
export const isRev = (m: PmMark) => (REV_MARKS as readonly string[]).includes(m.type.name);
/** Whether the owner's Track changes switch is on in this editor. */
export const tracking = (state: EditorState): boolean => !!(trackKey.get(state)?.spec.opts as TrackOptions | undefined)?.on();
/** A transaction whose paragraph marks are already where they belong (a split that put a new mark in on purpose: a
 *  section break, doc-ops.ts insertBreak): the mark doesn't follow the split (extensions.ts MarkFollowsSplit). */
export const MARKS_PLACED = "docMarksPlaced";
/** Tell the owner, in the editor's own way, that an edit was stopped because Track changes couldn't record it. */
export const refuseTracked = (state: EditorState, why: string) => (trackKey.get(state)?.spec.opts as TrackOptions | undefined)?.refuse?.(why);
/** The document's own defaults a paragraph's look is worked out from (TrackOptions look), the OS's without them. */
export const docLook = (state: EditorState): DocSettings => (trackKey.get(state)?.spec.opts as TrackOptions | undefined)?.look?.() ?? DEFAULTS;
/** Who an edit made now is signed by, while Track changes is on; null while it's off. */
export const trackAuthor = (state: EditorState): string | null => { const o = trackKey.get(state)?.spec.opts as TrackOptions | undefined; return o?.on() ? o.author() : null; };
/** The marks new words take at a place, as typing would give them, without any tracked change's (an insertion,
 *  deletion or format change belongs to the words it was made on, never to words put in next to them: Track changes
 *  marks new words itself, in its own author's name). */
export const plainMarks = (marks: readonly PmMark[]) => marks.filter((m) => !isRev(m));
/** Where tracked changes can't be marked (a code block's text takes no marks at all): the name of the first such
 *  block from..to touches, or null. Word keeps revisions there; this editor's schema has nowhere to put them. */
export function untrackable(doc: PmNode, from: number, to = from): string | null {
  const ins = doc.type.schema.marks.insertion, del = doc.type.schema.marks.deletion;
  if (!ins || !del) return null;
  let bad: string | null = null;
  const look = (n: PmNode) => { if (!bad && n.isTextblock && !(n.type.allowsMarkType(ins) && n.type.allowsMarkType(del))) bad = n.type.name; };
  look(doc.resolve(from).parent);
  look(doc.resolve(to).parent);
  if (to > from) doc.nodesBetween(from, to, (n) => { look(n); return !bad; });
  return bad;
}
/** Whether from..to stays inside one container: its two ends in text blocks side by side in the same parent (the
 *  document, one list item, one quote, one table cell). Replacing words across a list's, a quote's or a cell's edge
 *  reshapes the blocks around them (ProseMirror lifts and wraps them), which Track changes doesn't record. */
export function oneContainer(doc: PmNode, from: number, to: number): boolean {
  if (from >= to) return true;
  const $a = doc.resolve(from), $b = doc.resolve(to);
  return $a.parent.isTextblock && $b.parent.isTextblock && $a.depth === $b.depth && $a.sharedDepth(to) >= $a.depth - 1;
}
/** An edit Track changes records (a helper's, dictation's), made only if Track changes could put it back exactly: it's
 *  run first on a copy of the editor's state, and only if rejecting every change afterwards gives what rejecting every
 *  change gave before is it run for real. So a step the recorder doesn't know (whatever comes next) never leaves words
 *  gone with nothing to reject. `follow` sees each transaction of the trial run (as the editor's listeners would), and
 *  `reset` puts back what it moved; throws `refusal`, with nothing changed. */
export function reversibly<T>(state: () => EditorState, dispatch: (tr: Transaction) => void, run: (state: () => EditorState, dispatch: (tr: Transaction) => void) => T, refusal: string, hooks: { follow?: (tr: Transaction) => void; reset?: () => void } = {}): T {
  const before = state();
  let st = before;
  let stopped = false; // (the tracking filter refused a step of it: the same answer, given here in the caller's words)
  try { run(() => st, (tr) => { const r = st.applyTransaction(tr.setMeta(QUIET, true)); if (tr.docChanged && !r.transactions.length) stopped = true; st = r.state; for (const t of r.transactions) hooks.follow?.(t); }); }
  finally { hooks.reset?.(); }
  const rejected = (s: EditorState) => s.apply(decide(s, false)).doc;
  // (compared as the tracking filter compares them: a list a decision names for itself is the same list either way)
  if (stopped || !sameRejected(rejected(st), rejected(before))) throw new Error(refusal);
  return run(state, dispatch);
}
/** The place `untrackable` names, in words. */
export const placeName = (type: string) => (type === "codeBlock" ? "a code block" : "this part of the document");

/**
 * While it's on, every edit becomes a revision signed by `author()`: typed or pasted text is an insertion; deleted text
 * stays, struck through, as a deletion (the user's own insertions are really deleted: nothing to track); a paragraph
 * split marks the paragraph mark inserted, a join marks it deleted; formatting becomes a format change that remembers
 * what it was; a paragraph's alignment, spacing or indents a paragraph change. Lists and tables change as they are.
 */
export function trackPlugin(opts: TrackOptions) {
  return new Plugin({
    key: trackKey,
    opts, // (tracking() reads the switch from here)
    // every edit is recorded so that Reject all puts it back, or it isn't made: an edit that isn't plain typing or
    // deleting inside one paragraph is tried first on a copy (as the editor would make it, recorded), and stopped, with
    // a plain sentence, when rejecting every change afterwards wouldn't give what rejecting every change gives now
    filterTransaction(tr, state) {
      noteAppends(state);
      if (appended.has(tr) || tr.getMeta("appendedTransaction") || tr.getMeta(TRIAL) || !tr.docChanged || isUndo(tr) || tr.getMeta(trackKey)?.skip) return true;
      // (whoever makes it, tracked or not: a pending paragraph mark never comes to sit right before something whose
      // words the editor holds whole, since deciding it would join its words into that: Word would, the editor can't;
      // a tracked edit is looked at as it's recorded, below)
      // (whoever makes it: words taken out from outside a table into its cells, or out of them to outside, would take
      // the table's other rows with them, as ProseMirror fits it; Word takes whole rows. Stopped, with a plain sentence)
      if (acrossTableEdge(tr, state)) { if (!tr.getMeta(QUIET)) opts.refuse?.(ACROSS_TABLE); return false; }
      const as = tr.getMeta(trackKey)?.as;
      if (!opts.on() && typeof as !== "string") {
        if (beforeKept(tr.doc, state.doc)) { if (!tr.getMeta(QUIET)) opts.refuse?.(BEFORE_KEPT); return false; }
        return true;
      }
      if (plainEdit(tr)) return true;
      // (words put in over a selection that crosses a table's edge, into or out of a cell: what ProseMirror makes of
      // it isn't Word's, and Reject all couldn't put it back exactly)
      if (overTableEdge(tr)) { if (!tr.getMeta(QUIET)) opts.refuse?.(UNTRACKABLE); return false; }
      const trial = state.applyTransaction(tr.setMeta(TRIAL, true)).state;
      tr.setMeta(TRIAL, false);
      if (beforeKept(trial.doc, state.doc)) { if (!tr.getMeta(QUIET)) opts.refuse?.(BEFORE_KEPT); return false; }
      if (sameRejected(rejectedDoc(trial), rejectedDoc(state)) && !intoKeptTable(trial.doc, state.doc)) return true;
      if (process.env.TRACK_DEBUG) { const a = normJson(rejectedDoc(trial)), b = normJson(rejectedDoc(state)); let i = 0; while (a[i] === b[i]) i++; console.log("REFUSED", tr.steps.map((x) => x.constructor.name).join(","), "\n  trial", a.slice(Math.max(0, i - 200), i + 200), "\n  state", b.slice(Math.max(0, i - 200), i + 200)); }
      if (!tr.getMeta(QUIET)) opts.refuse?.(UNTRACKABLE);
      return false;
    },
    appendTransaction(trs, before, after) {
      // the edit itself (what other plugins appended to it before this one runs, a table put right, follows it)
      const roots = trs.filter((t) => !t.getMeta("appendedTransaction"));
      if (roots.length !== 1) return null;
      const root = roots[0];
      // an edit someone else makes (a helper's: helper-edit.ts) says whose it is, and is tracked whatever the switch says
      const as = root.getMeta(trackKey)?.as;
      if (!opts.on() && typeof as !== "string") return null;
      if (!root.docChanged || root.getMeta(trackKey)?.skip || isUndo(root)) return null;
      const extra = new Mapping();
      for (const t of trs.slice(trs.indexOf(root) + 1)) extra.appendMapping(t.mapping);
      return record(root, before, after, typeof as === "string" ? as : opts.author(), extra);
    },
  });
}
const isUndo = (t: Transaction) => !!t.getMeta("history$");
// ProseMirror asks the filters about a transaction another plugin appends to an edit (a table put right, a link found)
// before it marks it appended, so it would look like an edit of its own; each plugin's appendTransaction is wrapped
// once to note what it returns, and those pass: they are part of an edit already let through (or one being tried)
const appended = new WeakSet<Transaction>();
const wrapped = new WeakSet<object>();
function noteAppends(state: EditorState) {
  for (const p of state.plugins) {
    const spec = p.spec as { appendTransaction?: (...a: unknown[]) => Transaction | null | undefined | false };
    if (!spec.appendTransaction || wrapped.has(spec)) continue;
    const own = spec.appendTransaction;
    spec.appendTransaction = function (this: unknown, ...a: unknown[]) { const t = own.apply(this, a); if (t) appended.add(t); return t; };
    wrapped.add(spec);
  }
}
const TRIAL = "docTrackTrial";
const QUIET = "docTrackQuiet"; // (refused without a word: the caller says why, reversibly)
/** Typing or deleting inside one paragraph (words and inline pieces only): what the recorder always puts back. */
/** The innermost table a place is in (its position), or -1. */
export const tableAt = ($p: import("@tiptap/pm/model").ResolvedPos) => { for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === "table") return $p.before(d); return -1; };
/** An edit that takes out the selection where it runs from outside a table into one of its cells (or out of one),
 *  and with it rows or cells of that table nobody selected: ProseMirror fits what's left so (a cell merged down the
 *  table, say, takes the table with it). Tried on a copy, as the plugins finish it. */
function acrossTableEdge(tr: Transaction, state: EditorState): boolean {
  const sel = state.selection;
  const cellAt = ($p: import("@tiptap/pm/model").ResolvedPos) => { for (let d = $p.depth; d > 0; d--) if (/^table(Cell|Header)$/.test($p.node(d).type.name)) return $p.before(d); return -1; };
  if (sel.empty || sel instanceof NodeSelection) return false;
  // (within one cell, or outside every table with no table between: nothing of a table's can go unselected)
  if (cellAt(sel.$from) === cellAt(sel.$to)) { let table = false; if (cellAt(sel.$from) < 0) state.doc.nodesBetween(sel.from, sel.to, (n) => { if (n.type.name === "table") table = true; return !table && !n.isTextblock; }); if (!table) return false; }
  // (a cut across a table's edge: its paste could only put part of the table back, as part of a table)
  // (but one that takes whole rows, as Word's does across a table's edge, pastes them back as a table: rows.ts)
  if (tr.getMeta("uiEvent") === "cut" && tableAt(sel.$from) !== tableAt(sel.$to) && sel.toJSON().type !== "docRows") return true;
  const count = (d: PmNode, from = 0, to = d.content.size, whole = false) => {
    let rows = 0, cells = 0;
    d.nodesBetween(from, to, (n, pos) => {
      const inside = !whole || (pos >= from && pos + n.nodeSize <= to);
      if (n.type.name === "tableRow" && inside) rows++;
      if (/^table(Cell|Header)$/.test(n.type.name) && inside) cells++;
      return true;
    });
    return { rows, cells };
  };
  // (a selection across a table's edge takes whole rows: rows.ts; what it chose is those)
  const reach = (sel as unknown as { rows?: { from: number; to: number } }).rows ?? sel;
  const before = count(state.doc), chosen = count(state.doc, reach.from, reach.to, true);
  const after = count(state.applyTransaction(tr.setMeta(TRIAL, true)).state.doc);
  tr.setMeta(TRIAL, false);
  return after.rows < before.rows - chosen.rows || after.cells < before.cells - chosen.cells;
}
/** What the owner is told when an edit would take words from outside a table into its cells, or the other way. */
export const ACROSS_TABLE = "Select the words outside the table, or the cells inside it, to change them: a change from outside a table into its cells would take more of the table than was selected, so nothing was changed.";
/** A step that puts something in over a range from one table cell (or from outside every table) into another. */
function overTableEdge(tr: Transaction): boolean {
  const cell = ($p: import("@tiptap/pm/model").ResolvedPos) => { for (let d = $p.depth; d > 0; d--) if (/^table(Cell|Header)$/.test($p.node(d).type.name)) return $p.before(d); return -1; };
  return tr.steps.some((step, i) => {
    if (!(step instanceof ReplaceStep)) return false;
    const { from, to } = step as unknown as { from: number; to: number }, slice = (step as unknown as { slice: Slice }).slice;
    if (from === to || !slice.size) return false;
    const doc = tr.docs[i];
    return cell(doc.resolve(from)) !== cell(doc.resolve(to));
  });
}
function plainEdit(tr: Transaction): boolean {
  return tr.steps.every((step, i) => {
    if (!(step instanceof ReplaceStep)) return false;
    const { from, to } = step as unknown as { from: number; to: number }, slice = (step as unknown as { slice: Slice }).slice;
    const doc = tr.docs[i], $a = doc.resolve(from), $b = doc.resolve(to);
    if (!$a.parent.isTextblock || $a.parent !== $b.parent || !$a.parent.type.allowsMarkType(doc.type.schema.marks.insertion)) return false;
    if (slice.openStart || slice.openEnd) return false;
    let inline = true;
    slice.content.forEach((n) => { if (!n.isInline) inline = false; });
    return inline;
  });
}
/** A paragraph mark deleted by this edit right before a table kept whole: Accept would join its words into the table's
 *  first cell, which the editor can't put words into (the table is its Word XML), so the edit is stopped rather than
 *  left for an Accept the editor and the file would make differently (the importer keeps such paragraphs in the table
 *  they join: docx-import.ts). */
function intoKeptTable(doc: PmNode, before: PmNode): boolean {
  const had = new Set<string>();
  before.descendants((n) => { if (n.attrs?.pDel) had.add(String(n.attrs.pDel.id)); return true; });
  let bad = false;
  doc.descendants((n, pos) => {
    if (bad) return false;
    if (n.isTextblock && n.attrs.pDel && !had.has(String(n.attrs.pDel.id)) && joinTarget(doc, pos) === -2) {
      const $e = doc.resolve(pos + n.nodeSize), next = $e.nodeAfter;
      if (next?.type.name === "islandBlock" && next.attrs.kind === "table") bad = true;
    }
    return !n.isTextblock;
  });
  return bad;
}
/** A paragraph whose mark is a pending change (inserted or deleted) right before a table of contents, a table or other
 *  piece kept whole, or a rule: accepting or rejecting the mark joins its words into that (Word's first paragraph
 *  there), which the editor can't do, so the two would differ. Only one this edit brings about counts. */
function beforeKept(doc: PmNode, before: PmNode): boolean {
  const pairs = (d: PmNode) => {
    const out = new Set<string>();
    d.descendants((n, pos) => {
      if (!n.isTextblock) return true;
      if (n.attrs.pIns || n.attrs.pDel) {
        // (what its words would join: the next paragraph, into a list, a quote or a table's first cell, as joinTarget)
        let next: PmNode | null = null;
        const $p = d.resolve(pos);
        let sd = $p.depth;
        while (sd > 0 && !/^table(Cell|Header)$/.test($p.node(sd).type.name)) sd--;
        const limit = sd > 0 ? $p.end(sd) : d.content.size;
        d.nodesBetween(pos + n.nodeSize, limit, (c, cp) => {
          if (next) return false;
          if (cp < pos + n.nodeSize) return true;
          if (/^(bulletList|orderedList|listItem|blockquote|table|tableRow|tableCell|tableHeader)$/.test(c.type.name)) return !c.attrs?.gap;
          next = c;
          return false;
        });
        const nx = next as PmNode | null;
        if (nx && /^(toc|islandBlock|horizontalRule)$/.test(nx.type.name)) out.add(`${n.attrs.pIns?.id ?? ""}|${n.attrs.pDel?.id ?? ""}|${nx.type.name}|${nx.attrs.id ?? ""}`);
      }
      return false;
    });
    return out;
  };
  const had = pairs(before);
  for (const k of pairs(doc)) if (!had.has(k)) return true;
  return false;
}
/** What the owner is told when an edit would leave a pending paragraph mark right before something kept whole. */
export const BEFORE_KEPT = "That would leave a paragraph whose mark is a tracked change right before a table of contents, a table kept whole or a rule: accepting or rejecting it would join its words into that, which can't be done here, so nothing was changed. Accept or reject that change first.";
/** A document with every change in it rejected (what Reject all gives). */
const rejectedDoc = (s: EditorState) => s.apply(decide(s, false)).doc;
// what Reject all must give back: the words, the structure and their formatting; not where comments sit, a heading's
// bookmark or a column's width, which aren't tracked (Word doesn't either)
const UNTRACKED_ATTRS = new Set(["tocMark", "colwidth", "wid"]);
const sameRejected = (a: PmNode, b: PmNode): boolean => normJson(a) === normJson(b);
function normJson(d: PmNode): string {
  const marks = (n: PmNode) => JSON.stringify(n.marks.filter((m) => m.type.name !== "comment").map((m) => [m.type.name, m.attrs]));
  // (text that differs only in where a comment starts or ends is one run of text; a bookmark isn't tracked either:
  // a table of contents put in marks its headings with bookmarks, which Reject all leaves, as Word's does)
  const bookmark = (c: PmNode) => c.type.name === "islandMark" && /^bookmark(Start|End)$/.test(String(c.attrs.label ?? ""));
  const norm = (n: PmNode): unknown => {
    const kids: unknown[][] = [];
    n.content.forEach((c) => { if (bookmark(c)) return; const last = kids[kids.length - 1]; if (c.isText && last?.[0] === "text" && last[2] === marks(c)) last[1] += c.text!; else kids.push(c.isText ? ["text", c.text!, marks(c)] : norm(c) as unknown[]); });
    // (a list's name given here is bookkeeping, not a change: listMoves)
    return [n.type.name, Object.fromEntries(Object.entries(n.attrs).filter(([k]) => !UNTRACKED_ATTRS.has(k)).map(([k, v]) => [k, k === "numId" && typeof v === "string" && v.startsWith("os-list-") ? null : v])), marks(n), kids];
  };
  return JSON.stringify(norm(d));
}

/** From `from` to `to` is inside rows `author` put in, in one table, and holds nothing but what they put in: their own
 *  inserted words and paragraph marks (a cell's last mark, its end, any), range markers and their rows' cells. */
function ownRowsOnly(doc: PmNode, from: number, to: number, author: string): boolean {
  if (from >= to) return false;
  const rowOf = ($p: import("@tiptap/pm/model").ResolvedPos) => { for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === "tableRow") return d; return -1; };
  const $a = doc.resolve(from), $b = doc.resolve(to), da = rowOf($a), db = rowOf($b);
  if (da < 0 || db < 0 || da !== db || $a.before(da - 1) !== $b.before(db - 1)) return false;
  const mine = (r: PmNode) => r.attrs.rRev?.kind === "ins" && r.attrs.rRev.author === author;
  let ok = true;
  // (every row it reaches the owner's own, and every word and mark in it)
  const table = $a.node(da - 1), start = $a.start(da - 1);
  table.forEach((r, off) => { if (start + off < to && start + off + r.nodeSize > from && !mine(r)) ok = false; });
  if (ok) doc.nodesBetween(from, to, (n, pos, parent, index) => {
    if (!ok) return false;
    if (n.isTextblock) {
      const end = pos + n.nodeSize - 1, cellEnd = /^table(Cell|Header)$/.test(parent?.type.name ?? "") && index === parent!.childCount - 1;
      if (end >= from && end < to && !cellEnd && n.attrs.pIns?.author !== author) ok = false;
      if (n.attrs.pDel) ok = false;
      return true;
    }
    if (n.isInline && !rangeMarker(n) && !(n.marks.some((m) => m.type.name === "insertion" && m.attrs.author === author) && !n.marks.some((m) => m.type.name === "deletion"))) ok = false;
    return true;
  });
  return ok;
}
function record(t: Transaction, before: EditorState, after: EditorState, author: string, extra: Mapping = new Mapping()): Transaction | null {
  const schema = after.schema;
  const date = revDate();
  const out = after.tr;
  out.setMeta(trackKey, { skip: true });
  const ins = schema.marks.insertion, del = schema.marks.deletion, fmt = schema.marks.formatChange;
  if (!ins || !del || !fmt) return null;
  const insId = newRevId(), delId = newRevId();
  let cursor: number | null = null;
  // map a position in the doc after step i of `t` to the doc `out` is building now
  const toNow = (pos: number, i: number, assoc = 1) => out.mapping.map(extra.map(t.mapping.slice(i + 1).map(pos, assoc), assoc), assoc);
  // (steps that are tracked as they're made, a selection of whole rows taken out: rows.ts, are left as they are)
  const marked = t.getMeta(trackKey)?.marked as [number, number] | undefined;
  t.steps.forEach((step, i) => {
    if (marked && i >= marked[0] && i < marked[1]) return;
    const docBefore = t.docs[i];
    if (step instanceof ReplaceStep) {
      const { from, to } = step as unknown as { from: number; to: number }, slice = (step as unknown as { slice: Slice }).slice;
      // what was typed or pasted: an insertion (paragraph marks inside it: inserted paragraph marks)
      const typed = (a: number, b: number) => {
        // a split: the paragraph it split kept its attributes on its first part, but its own mark (and whatever revision
        // that mark carries: inserted or deleted earlier) now ends the last part; the first part ends in the new mark
        // (a paste's marks are where they belong already: extensions.ts MarkFollowsSplit gave the first part the pasted
        // first paragraph's mark, and its revision, which is the clip's, not the split paragraph's: clipboard.ts PASTE_MARK)
        const $a = out.doc.resolve(a), $b = out.doc.resolve(b);
        if ($a.parent.isTextblock && $b.parent.isTextblock && $a.parent !== $b.parent && !t.getMeta("docPasteMark")) {
          const first = $a.parent, last = $b.parent, carry: Record<string, unknown> = {};
          for (const k of ["pIns", "pDel"] as const) if (first.attrs[k] && !last.attrs[k]) carry[k] = first.attrs[k];
          if (Object.keys(carry).length) { out.setNodeMarkup($b.before(), undefined, { ...last.attrs, ...carry }); out.setNodeMarkup($a.before(), undefined, { ...first.attrs, pIns: null, pDel: null }); }
        }
        out.doc.nodesBetween(a, b, (n, pos) => { if (n.isInline) for (const m of n.marks) if (isRev(m)) out.removeMark(Math.max(a, pos), Math.min(b, pos + n.nodeSize), m); });
        // typing on from your own insertion carries on that one revision (Word keeps one per run of typing)
        const left = out.doc.resolve(a).nodeBefore?.marks.find((m) => m.type === ins && m.attrs.author === author);
        out.addMark(a, b, left ?? ins.create({ id: insId, author, date }));
        out.doc.nodesBetween(a, b, (n, pos) => { if (rangeMarker(n)) for (const m of n.marks) if (isRev(m)) out.removeMark(pos, pos + n.nodeSize, m); return !n.isInline; }); // (nor inserted as one)
        out.doc.nodesBetween(a, b, (n, pos) => { if (n.isTextblock && pos + n.nodeSize - 1 < b && pos + n.nodeSize - 1 >= a) out.setNodeMarkup(pos, undefined, { ...n.attrs, pIns: { id: insId, author, date } }); });
        // a table of contents put in: inserted, all of it
        out.doc.nodesBetween(a, b, (n, pos) => { if (n.type.name === "toc" && pos >= a && pos + n.nodeSize <= b && !n.attrs.ins) out.setNodeMarkup(pos, undefined, { ...n.attrs, ins: { id: insId, author, date } }); return !n.isTextblock; });
        // a table or rows put in: each row inserted (§17.13.5.18), so rejecting takes the rows out, and a table with none
        // left goes (dropRow); one put in inside a table's cell too (the rows round it are walked into)
        out.doc.nodesBetween(a, b, (n, pos) => { if (n.type.name === "tableRow" && pos >= a && pos + n.nodeSize <= b && !n.attrs.rRev) out.setNodeMarkup(pos, undefined, { ...n.attrs, rRev: { kind: "ins", id: insId, author, date } }); return !n.isTextblock; });
        cursor = b;
      };
      // (its end kept before anything put back at that point: Enter over a selection deletes the text, then splits there,
      // and the text put back belongs to the deletion, not to the new paragraph mark)
      // (paragraphs pasted where ProseMirror places them before a paragraph's words, the last one open into them, replace
      // only the paragraph's start: nothing is taken out, so it's words put in, as at the same place in the paragraph;
      // a table among them too, its rows put in, and the trial stops it where Reject all couldn't give back what it
      // gives now: a mark put in right before it, which Word's Reject all would join into its first row)
      const opening = (() => { const $t = docBefore.resolve(to); let p = to; for (let d = $t.depth; d > 0 && from < to; d--) { if ($t.start(d) !== p) return false; p = $t.before(d); if (p === from) return true; } return false; })();
      if (to === from || (opening && slice.content.content.every((n) => n.isTextblock || n.type.name === "table"))) { if (slice.size) typed(toNow(from, i, -1), toNow(from + slice.size, i, -1)); return; }
      // what was deleted: the step undone, so it's back exactly as it was (paragraphs and their marks too), then what
      // was typed in its place after it; then the deleted part struck through, own insertions excepted (Word: a
      // deletion that crosses a paragraph mark deletes that mark, and nothing splits)
      // (what goes is all the owner's own, inside rows the owner put in: cells merged or split there, say; nothing of
      // anyone else's to put back, and a cell can't be marked deleted, so it goes, and what goes in is put in)
      if (ownRowsOnly(docBefore, from, to, author)) { if (slice.size) typed(toNow(from, i, -1), toNow(from + slice.size, i, -1)); return; }
      const undo = step.invert(docBefore).map(t.mapping.slice(i + 1))?.map(extra)?.map(out.mapping);
      if (!undo || out.maybeStep(undo).failed) return;
      const at = (undo as unknown as { from: number }).from, size = to - from;
      let end = at + size;
      let words = false;
      slice.content.descendants((n) => { if (n.isInline) words = true; return !words; });
      if (words) {
        const was = out.doc.content.size;
        try {
          out.replace(end, end, slice);
          const b = end + out.doc.content.size - was;
          typed(end, b);
          // (a range's marker the edit carried along (cells merged: their words moved into the first) stays where it was,
          // in the words put back, never in both places: one bookmark, one pair of markers, as Word keeps it)
          const kept = new Set<string>(), twins: number[] = [];
          out.doc.descendants((n, pos) => { if (rangeMarker(n) && (pos < end || pos >= b)) kept.add(String(n.attrs.id)); return true; });
          out.doc.nodesBetween(end, b, (n, pos) => { if (rangeMarker(n) && pos >= end && kept.has(String(n.attrs.id))) twins.push(pos); return true; });
          const m0 = out.mapping.maps.length;
          for (const q of twins.reverse()) out.delete(q, q + 1);
          if (twins.length && cursor !== null) cursor = out.mapping.slice(m0).map(cursor);
        } catch { /* left out: the deletion is still tracked */ }
      }
      // deleting next to your own deletion carries on that one revision (Backspace held down is one change in Word)
      const near = [out.doc.resolve(at).nodeBefore, out.doc.resolve(end).nodeAfter].flatMap((n) => n?.marks ?? []).find((m) => m.type === del && m.attrs.author === author);
      const delMark = near ?? del.create({ id: delId, author, date });
      // own insertions: really gone; already deleted: as it was; the rest: a deletion by `author`
      const really: [number, number][] = [];
      out.doc.nodesBetween(at, end, (n, pos) => {
        if (!n.isInline) return true;
        if (rangeMarker(n)) return false; // (a range's marker isn't a run: never deleted as one, as in Word)
        const a = Math.max(at, pos), b = Math.min(end, pos + n.nodeSize);
        const mine = n.marks.find((m) => m.type === ins && m.attrs.author === author);
        if (mine && !n.marks.some((m) => m.type === del)) really.push([a, b]);
        else if (!n.marks.some((m) => m.type === del)) out.addMark(a, b, delMark);
        return false;
      });
      // a paragraph mark inside what was deleted: the paragraph before it now ends in a deleted mark; the owner's own
      // inserted paragraph mark really goes (the paragraphs join again: nothing to track)
      const joins: number[] = [], was = new Map<number, unknown>();
      // (a cell's last paragraph mark is the cell's own end: Word never deletes it, so a deletion across cells takes
      // their words and leaves the cells)
      const cellEnd = (pos: number) => { const $p = out.doc.resolve(pos); return /^table(Cell|Header)$/.test($p.parent.type.name) && $p.index() === $p.parent.childCount - 1; };
      out.doc.nodesBetween(at, end, (n, pos) => { if (n.isTextblock && pos + n.nodeSize - 1 < end && pos + n.nodeSize > at && !cellEnd(pos)) { if (n.attrs.pIns?.author === author) { out.setNodeMarkup(pos, undefined, { ...n.attrs, pIns: null }); joins.push(pos + n.nodeSize); was.set(pos + n.nodeSize, n.attrs.pIns); } else out.setNodeMarkup(pos, undefined, { ...n.attrs, pDel: { id: delId, author, date } }); } });
      const mark = out.mapping.maps.length;
      let removed = 0;
      for (const [a, b] of really.reverse()) { out.delete(a, b); removed += b - a; }
      // where the cursor goes: before what was deleted for Backspace, after it for Delete or a selection
      const sel = before.selection;
      const back = sel.empty && sel.from === to && !slice.size;
      cursor = back ? at : (cursor !== null ? out.mapping.slice(mark).map(cursor) : at + size - removed);
      const settled = out.mapping.maps.length;
      // (the paragraph they make ends in the second one's mark, and what that mark carries: its revision, its section)
      for (const [p, jn] of joins.map((p) => [p, out.mapping.slice(mark).map(p)] as const).sort((x, y) => y[1] - x[1])) {
        const $j = out.doc.resolve(jn), a = $j.nodeBefore, b = $j.nodeAfter;
        // (a paragraph joins only a paragraph: one now right before a table or a list, a table pasted in at its start,
        // keeps its mark, still the owner's insertion; ProseMirror's join would take out what doesn't fit in it)
        if (a?.isTextblock && b && !b.isTextblock) { out.setNodeMarkup(jn - a.nodeSize, undefined, { ...a.attrs, pIns: was.get(p) }); continue; }
        // (the paragraph left is the second one, whose mark is left: its key and properties, as Word keeps it, review gate
        // check; one that's no paragraph is joined as ProseMirror joins it)
        if (a?.isTextblock && b?.isTextblock) { joinIntoNext(out, jn); continue; }
        try { out.join(jn); } catch { /* not joinable here: left as two paragraphs */ }
      }
      if (cursor !== null) cursor = out.mapping.slice(settled).map(cursor, -1);
    } else if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      // formatting: remember what it was, once per change
      const s = step as unknown as { from: number; to: number; mark: PmMark };
      if (!FORMAT_MARKS.includes(s.mark.type.name)) return;
      docBefore.nodesBetween(s.from, s.to, (n, pos) => {
        if (!n.isInline) return true;
        if (n.marks.some((m) => m.type === fmt)) return false; // (an earlier change keeps what it was before both: one change)
        const a = toNow(Math.max(s.from, pos), i), b = toNow(Math.min(s.to, pos + n.nodeSize), i);
        const was = n.marks.filter((m) => FORMAT_MARKS.includes(m.type.name)).map((m) => ({ type: m.type.name, ...(Object.keys(m.attrs).length ? { attrs: m.attrs } : {}) }));
        if (b > a) out.addMark(a, b, fmt.create({ id: newRevId(), author, date, before: was }));
        return false;
      });
    } else if (step instanceof ReplaceAroundStep) {
      // a paragraph's own formatting (setNodeMarkup): a paragraph change that remembers what it was
      const s = step as unknown as { from: number; to: number; gapFrom: number; gapTo: number; insert: number; slice: Slice };
      // A heading made a paragraph, a paragraph a heading, or a heading of another level: Word's style change, a
      // paragraph change too (its earlier pPr has the earlier style), remembering the level (0: not a heading).
      const old = docBefore.nodeAt(s.from), now = s.slice.content.firstChild;
      const styled = (n: PmNode | null | undefined) => !!n && (n.type.name === "paragraph" || n.type.name === "heading");
      const levelOf = (n: PmNode) => (n.type.name === "heading" ? Number(n.attrs.level) || 1 : 0);
      if (!old?.isTextblock || !now || s.slice.content.childCount !== 1 || (now.type !== old.type && !(styled(old) && styled(now)))) return;
      const restyled = styled(old) && styled(now) && levelOf(old) !== levelOf(now);
      // (made code or made a paragraph again: a style change too, its earlier style a code style or not, code0)
      const recoded = styled(old) && styled(now) && !!old.attrs.codeStyle !== !!now.attrs.codeStyle;
      const pos = toNow(s.from, i, 1);
      let node = out.doc.nodeAt(pos);
      if (!node?.isTextblock) return;
      // a section's layout changed (how it starts, its page, its columns): Word's section change, remembering the
      // layout it had (§17.13.5.32; one change: an earlier one keeps the first); a new section's own mark is an
      // inserted paragraph mark instead (doc-ops.ts insertBreak)
      const so = old.attrs.sect ?? null, sn = now.attrs.sect ?? null;
      if (so && sn && JSON.stringify(so) !== JSON.stringify(sn) && !old.attrs.pSect && !node.attrs.pIns) { out.setNodeMarkup(pos, undefined, { ...node.attrs, pSect: { id: newRevId(), author, date, was: { ...so } } }); node = out.doc.nodeAt(pos)!; }
      // one change per paragraph: an earlier one keeps what it was before both (given the level, if it didn't say)
      if (old.attrs.pChange) {
        const b0 = old.attrs.pChange.before ?? {}, more = { ...(restyled && b0.level0 === undefined ? { level0: levelOf(old) } : {}), ...(recoded && b0.code0 === undefined ? { code0: !!old.attrs.codeStyle } : {}) };
        if (Object.keys(more).length) out.setNodeMarkup(pos, undefined, { ...node.attrs, pChange: { ...old.attrs.pChange, before: { ...b0, ...more } } });
        return;
      }
      const was: Record<string, unknown> = Object.fromEntries(PARA_KEYS.map((k) => [k, old.attrs[k] ?? null]));
      if (!restyled && !recoded && PARA_KEYS.every((k) => (now.attrs[k] ?? null) === was[k])) return;
      if (restyled) was.level0 = levelOf(old);
      if (recoded || old.attrs.codeStyle) was.code0 = !!old.attrs.codeStyle;
      out.setNodeMarkup(pos, undefined, { ...node.attrs, pChange: { id: newRevId(), author, date, before: was } });
    }
  });
  // a paragraph put into a list or taken out, a level in or out, into another kind of list, or numbered where it went
  // on under the number before (Word's paragraph change, its earlier pPr with its numPr or none, §17.13.5.29): its
  // paragraph change remembers where it was in the lists, so rejecting it puts it back there
  listMoves(before.doc, t.mapping, extra, out, author, date, docLook(before));
  if (!out.docChanged) return null;
  // (an edit that isn't typed at the cursor, dictation's late words or a helper's, leaves the selection where it is)
  if (cursor !== null && !t.getMeta(trackKey)?.keepSelection) { try { out.setSelection(TextSelection.create(out.doc, Math.max(0, Math.min(out.doc.content.size, cursor)))); } catch { /* keep PM's own mapping */ } }
  return out;
}
