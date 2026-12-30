// A PDF's bookmarks (its outline, ISO 32000-1 §12.3.3) and destinations (§12.3.2), read into plain objects and written
// back. No DOM. Used to drop bookmarks that point at pages a copy no longer has (tidy.ts), to give each file in a
// combined PDF its own bookmark (combine.ts), and by the bookmarks panel.
// Rules it keeps:
//  - A destination may be an explicit array, a name (the catalog's /Dests) or a string (the /Names → /Dests tree), and
//    an item may carry it as /Dest or as a GoTo action; all of them resolve to "page N, this high up" or to nothing.
//  - What isn't a jump to a page in this file (a web link, a script, a jump into another file) is kept as it was.
//  - Files are untrusted: every walk is bounded and remembers where it has been, so a loop in the file can't hang it.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFString, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";

const N = (s: string) => PDFName.of(s);
export type OutlineItem = {
  title: string;
  page: number | null;        // index in the document's page list; null = not a jump to one of its pages
  top: number | null;         // how far up the page the view starts (user space), when the destination says
  open: boolean; bold?: boolean; italic?: boolean; color?: [number, number, number] | null;
  kids: OutlineItem[];
  action?: PDFObject;         // what it does when it isn't a page jump (kept as the file had it)
  dest?: PDFObject;           // the destination as the file had it (written back as it is when set: fit type, zoom and all)
  dead?: boolean;             // it pointed at a page that isn't in the document any more
  chained?: boolean;          // (round 30) a page jump whose /A goes on to more actions (§12.6.2 /Next): `action` is that
                              // /A, written back as it is, never as the jump alone
};
const MAX_ITEMS = 20_000, MAX_DEPTH = 40;
export const textOf = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : "");

/** Look a name up in a name tree (§7.9.6): the leaves' /Names arrays, through /Kids. */
export function nameTreeGet(doc: PDFDocument, root: PDFDict | undefined, key: string): PDFObject | undefined {
  const seen = new Set<PDFDict>();
  const walk = (node: PDFDict | undefined, depth: number): PDFObject | undefined => {
    if (!node || seen.has(node) || depth > MAX_DEPTH) return undefined;
    seen.add(node);
    const names = node.lookup(N("Names"));
    if (names instanceof PDFArray) for (let i = 0; i + 1 < names.size(); i += 2) if (textOf(names.lookup(i)) === key) return names.get(i + 1);
    const kids = node.lookup(N("Kids"));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) { const v = walk(kids.lookupMaybe(i, PDFDict), depth + 1); if (v) return v; }
    return undefined;
  };
  return walk(root, 0);
}

/** A destination (a name, a string or an explicit array; or a dictionary holding one) as its explicit array. */
export function explicitDest(doc: PDFDocument, dest: PDFObject | undefined): PDFArray | undefined {
  let d: PDFObject | undefined = dest instanceof PDFRef ? doc.context.lookup(dest) : dest;
  if (d instanceof PDFName) d = doc.catalog.lookupMaybe(N("Dests"), PDFDict)?.get(d);
  else if (d instanceof PDFString || d instanceof PDFHexString) d = nameTreeGet(doc, doc.catalog.lookupMaybe(N("Names"), PDFDict)?.lookupMaybe(N("Dests"), PDFDict), d.decodeText());
  if (d instanceof PDFRef) d = doc.context.lookup(d);
  if (d instanceof PDFDict) d = d.get(N("D"));
  if (d instanceof PDFRef) d = doc.context.lookup(d);
  return d instanceof PDFArray && d.size() ? d : undefined;
}
/** A destination (or a GoTo action) → the page object it jumps to and how far up, or nothing. */
export function resolveDest(doc: PDFDocument, dest: PDFObject | undefined): { page: PDFRef | PDFDict | null; top: number | null; known: boolean } {
  let d: PDFObject | undefined = dest instanceof PDFRef ? doc.context.lookup(dest) : dest;
  if (d instanceof PDFName) d = doc.catalog.lookupMaybe(N("Dests"), PDFDict)?.get(d);
  else if (d instanceof PDFString || d instanceof PDFHexString) d = nameTreeGet(doc, doc.catalog.lookupMaybe(N("Names"), PDFDict)?.lookupMaybe(N("Dests"), PDFDict), d.decodeText());
  if (d instanceof PDFRef) d = doc.context.lookup(d);
  if (d instanceof PDFDict) d = d.get(N("D"));
  if (d instanceof PDFRef) d = doc.context.lookup(d);
  if (!(d instanceof PDFArray) || !d.size()) return { page: null, top: null, known: false };
  const target = d.get(0), kind = d.lookup(1), num = (i: number) => { const v = d instanceof PDFArray ? d.lookup(i) : undefined; return v instanceof PDFNumber ? v.asNumber() : null; };
  const top = kind === N("XYZ") ? num(3) : kind === N("FitH") || kind === N("FitBH") ? num(2) : kind === N("FitR") ? num(5) : null;
  if (target instanceof PDFNumber) { const p = doc.getPages()[target.asNumber()]; return { page: p ? p.ref : null, top, known: true }; } // only remote destinations should use a number, but some files do
  return { page: target instanceof PDFRef || target instanceof PDFDict ? target : null, top, known: true };
}
/** (Round 32) Whether a link, another annotation or a bookmark does anything at all: an /A, a /Dest, or an /AA trigger
 *  holding an action (§12.6.3: a link's /AA /E opening a web page is something it does). The one rule every path that
 *  takes out what's left with nothing to do goes by, read before its actions are pruned (what it did) and after (what's
 *  left): a copy's links (follow.ts dropDeadLinks), a file's own when pages come in (pinOwnForm), links and bookmarks
 *  when pages are deleted (tidy.ts), Combine's bookmarks (combine.ts) and a redacted copy's links (rebuild.ts). */
export function actsAtAll(ctx: { lookup(o: PDFObject): PDFObject | undefined }, h: PDFDict | { A?: PDFObject; Dest?: PDFObject; AA?: PDFObject }): boolean {
  const get = (k: "A" | "Dest" | "AA") => { const v = h instanceof PDFDict ? h.get(N(k)) : h[k]; return v instanceof PDFRef ? ctx.lookup(v) : v; };
  const some = (v: PDFObject | undefined) => v !== undefined && v !== PDFNull && !(v instanceof PDFArray && v.size() === 0);
  if (some(get("A")) || some(get("Dest"))) return true;
  const aa = get("AA");
  return aa instanceof PDFDict && aa.entries().some(([, v]) => { const x = v instanceof PDFRef ? ctx.lookup(v) : v; return x instanceof PDFDict || (x instanceof PDFArray && x.size() > 0); });
}
/** Where an outline item, a link or an action jumps: its /Dest, else a GoTo action's /D. `known` = it is a page jump at all. */
export function jumpOf(doc: PDFDocument, item: PDFDict) {
  const dest = item.get(N("Dest"));
  if (dest) return resolveDest(doc, dest);
  const a = item.lookupMaybe(N("A"), PDFDict);
  if (a && a.get(N("S")) === N("GoTo")) return resolveDest(doc, a.get(N("D")));
  return { page: null, top: null, known: false };
}

/** The document's bookmarks, as a tree. `gone`: items to read as dead too (tidy.ts: their every action went). */
export function readOutline(doc: PDFDocument, gone?: Set<PDFDict>): OutlineItem[] {
  const root = doc.catalog.lookupMaybe(N("Outlines"), PDFDict);
  if (!root) return [];
  const pageIndex = new Map<string, number>(), leafIndex = new Map<PDFDict, number>();
  doc.getPages().forEach((p, i) => { pageIndex.set(p.ref.toString(), i); leafIndex.set(p.node, i); });
  const seen = new Set<PDFDict>();
  let count = 0;
  const level = (parent: PDFDict, depth: number): OutlineItem[] => {
    const out: OutlineItem[] = [];
    let it = parent.lookupMaybe(N("First"), PDFDict);
    while (it && !seen.has(it) && count < MAX_ITEMS) {
      seen.add(it); count++;
      const j = jumpOf(doc, it), at = j.page instanceof PDFRef ? pageIndex.get(j.page.toString()) : j.page instanceof PDFDict ? leafIndex.get(j.page) : undefined;
      const flags = it.lookup(N("F")), f = flags instanceof PDFNumber ? flags.asNumber() : 0, cnt = it.lookup(N("Count")), c = it.lookupMaybe(N("C"), PDFArray);
      const a = it.lookupMaybe(N("A"), PDFDict), chained = j.known && !it.has(N("Dest")) && !!a && a.has(N("Next"));
      const color = c && c.size() === 3 ? ([0, 1, 2].map((i) => { const v = c.lookup(i); return v instanceof PDFNumber ? v.asNumber() : 0; }) as [number, number, number]) : null;
      out.push({
        title: textOf(it.lookup(N("Title"))), page: at ?? null, top: at === undefined ? null : j.top,
        open: cnt instanceof PDFNumber ? cnt.asNumber() > 0 : false, bold: !!(f & 2), italic: !!(f & 1), color,
        kids: depth < MAX_DEPTH ? level(it, depth + 1) : [],
        ...(j.known ? { dest: it.get(N("Dest")) ?? a?.get(N("D")), ...(chained ? { action: it.get(N("A")), chained: true } : {}) } : it.get(N("A")) ? { action: it.get(N("A")) } : {}),
        ...((j.known && at === undefined) || gone?.has(it) ? { dead: true } : {}),
      });
      it = it.lookupMaybe(N("Next"), PDFDict);
    }
    return out;
  };
  return level(root, 0);
}

/** Replace the document's bookmarks (none = no /Outlines at all). Page jumps are written as explicit destinations. */
export function writeOutline(doc: PDFDocument, items: OutlineItem[]) {
  const ctx = doc.context, pages = doc.getPages();
  if (!items.length) { doc.catalog.delete(N("Outlines")); return; }
  const rootRef = ctx.nextRef();
  /** Writes one level; returns how many items under `parent` are visible (for /Count). */
  const level = (list: OutlineItem[], parent: PDFRef): { first: PDFRef; last: PDFRef; visible: number } => {
    const refs = list.map(() => ctx.nextRef());
    let visible = 0;
    list.forEach((o, i) => {
      const d = ctx.obj({}) as PDFDict;
      d.set(N("Title"), PDFHexString.fromText(o.title || "Untitled"));
      d.set(N("Parent"), parent);
      if (i > 0) d.set(N("Prev"), refs[i - 1]);
      if (i < list.length - 1) d.set(N("Next"), refs[i + 1]);
      const page = o.page !== null ? pages[o.page] : undefined;
      if (o.chained && o.action) d.set(N("A"), o.action);
      else if (page && o.dest instanceof PDFArray) d.set(N("Dest"), o.dest);
      else if (page) d.set(N("Dest"), ctx.obj([page.ref, N("XYZ"), PDFNull, o.top ?? PDFNull, PDFNull]));
      else if (o.action) d.set(N("A"), o.action);
      if (o.bold || o.italic) d.set(N("F"), PDFNumber.of((o.italic ? 1 : 0) | (o.bold ? 2 : 0)));
      if (o.color) d.set(N("C"), ctx.obj(o.color));
      visible++;
      if (o.kids.length) {
        const k = level(o.kids, refs[i]);
        d.set(N("First"), k.first); d.set(N("Last"), k.last);
        d.set(N("Count"), PDFNumber.of(o.open ? k.visible : -k.visible));
        if (o.open) visible += k.visible;
      }
      ctx.assign(refs[i], d);
    });
    return { first: refs[0], last: refs[refs.length - 1], visible };
  };
  const top = level(items, rootRef);
  ctx.assign(rootRef, ctx.obj({ Type: "Outlines", First: top.first, Last: top.last, Count: top.visible }));
  doc.catalog.set(N("Outlines"), rootRef);
}

/** Bookmarks with the ones that point at missing pages taken out (their sub-bookmarks move up into their place). */
export function withoutDead(items: OutlineItem[]): OutlineItem[] {
  return items.flatMap((o) => { const kids = withoutDead(o.kids); return o.dead ? kids : [{ ...o, kids }]; });
}
export const countItems = (items: OutlineItem[]): number => items.reduce((n, o) => n + 1 + countItems(o.kids), 0);

// ── For the editor: bookmarks without PDF objects (they cross to the page), and back ──
import type { Bookmark, LabelRange } from "./model.ts";
let bm = 0;
/** The file's bookmarks as the editor keeps them: page jumps by page id ("b<n>", the file's page n), web links by address. */
export function toBookmarks(items: OutlineItem[]): Bookmark[] {
  return items.map((o) => {
    const a = o.action instanceof PDFDict ? o.action : undefined, uri = a && a.get(PDFName.of("S")) === PDFName.of("URI") ? textOf(a.lookup(PDFName.of("URI"))) : undefined;
    return { id: `bm${++bm}`, title: o.title, page: o.page === null ? null : `b${o.page}`, top: o.top, open: o.open, ...(uri ? { uri } : o.page === null && !o.kids.length ? { other: true } : {}), kids: toBookmarks(o.kids) };
  });
}
/** The editor's bookmarks written as the outline, page ids turned into the saved document's page numbers. */
export function writeBookmarks(doc: PDFDocument, marks: Bookmark[], at: (pageId: string) => number) {
  const conv = (l: Bookmark[]): OutlineItem[] => l.map((b) => {
    const page = b.page ? at(b.page) : -1;
    return { title: b.title, page: page >= 0 ? page : null, top: b.top, open: b.open, kids: conv(b.kids), ...(b.uri ? { action: doc.context.obj({ S: "URI", URI: PDFString.of(b.uri) }) } : {}) };
  });
  writeOutline(doc, conv(marks));
}
/** The page labels (§12.4.2: the /PageLabels number tree), as ranges. */
export function readLabels(doc: PDFDocument): LabelRange[] {
  const root = doc.catalog.lookupMaybe(PDFName.of("PageLabels"), PDFDict), out: LabelRange[] = [], seen = new Set<PDFDict>();
  const walk = (n: PDFDict | undefined, depth: number) => {
    if (!n || seen.has(n) || depth > 20) return;
    seen.add(n);
    const nums = n.lookup(PDFName.of("Nums"));
    if (nums instanceof PDFArray) for (let i = 0; i + 1 < nums.size(); i += 2) {
      const k = nums.lookup(i), d = nums.lookup(i + 1);
      if (!(k instanceof PDFNumber) || !(d instanceof PDFDict)) continue;
      const st = d.lookup(PDFName.of("S")), s = st instanceof PDFName ? st.decodeText() : "", first = d.lookup(PDFName.of("St"));
      out.push({ start: k.asNumber(), style: (["D", "R", "r", "A", "a"].includes(s) ? s : "") as LabelRange["style"], prefix: textOf(d.lookup(PDFName.of("P"))), first: first instanceof PDFNumber ? first.asNumber() : 1 });
    }
    const kids = n.lookup(PDFName.of("Kids"));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(root, 0);
  return out.sort((a, b) => a.start - b.start);
}
export function writeLabels(doc: PDFDocument, ranges: LabelRange[]) {
  const list = [...ranges].filter((r) => r.start >= 0 && r.start < doc.getPageCount()).sort((a, b) => a.start - b.start);
  if (!list.length) { doc.catalog.delete(PDFName.of("PageLabels")); return; }
  const nums = list.flatMap((r) => [r.start, doc.context.obj({ ...(r.style ? { S: r.style } : {}), ...(r.prefix ? { P: PDFHexString.fromText(r.prefix) } : {}), ...(r.first !== 1 ? { St: r.first } : {}) })]);
  doc.catalog.set(PDFName.of("PageLabels"), doc.context.obj({ Nums: nums }));
}