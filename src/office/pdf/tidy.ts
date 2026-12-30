// Making sure a saved PDF holds only what it shows. No DOM. pdf-lib writes back every object it read, reachable or not,
// so without this a file made from some pages of another (extract, split, delete) still carried the other pages' text,
// and the original's object streams (with every dictionary it had) rode along too.
// What `tidy` does, in order (ISO 32000-1 §7.3.10 indirect objects, §7.5 file structure):
//  - references to a page that isn't in the page tree any more become null (links, bookmarks, a widget's /P…);
//  - bookmarks that jumped to such a page go (their sub-bookmarks move up), and so do links that jumped to one;
//  - form fields keep only the widgets that are on a page still there; a field left with none goes;
//  - the structure tree (tags, §14.7) keeps only what belongs to pages still there, so a removed page's alt text and
//    actual text go with it;
//  - finally every object nothing reachable points at is deleted (old object streams and cross-reference streams too).
import { PDFArray, PDFDict, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { actsAtAll, readOutline, withoutDead, writeOutline, countItems, resolveDest } from "./outline.ts";
import { pruneChain } from "./follow.ts";
import { pruneWidgets } from "./prune.ts";

const N = (s: string) => PDFName.of(s);
const isPage = (o: PDFObject | undefined): o is PDFDict => o instanceof PDFDict && o.get(N("Type")) === N("Page");

/** Every object reachable from the trailer (the catalog and the document information). */
function reach(doc: PDFDocument, visit?: (container: PDFDict | PDFArray, key: PDFName | number, ref: PDFRef, target: PDFObject | undefined) => boolean): Set<string> {
  const ctx = doc.context, seen = new Set<string>(), stack: PDFObject[] = [];
  const t = ctx.trailerInfo;
  for (const r of [t.Root, t.Info]) if (r) stack.push(r);
  const look = (o: PDFObject, container: PDFDict | PDFArray, key: PDFName | number) => {
    if (o instanceof PDFRef) {
      if (seen.has(o.toString())) return;
      const target = ctx.lookup(o);
      if (visit && !visit(container, key, o, target)) return; // the visitor cut it off
      seen.add(o.toString());
      if (target) stack.push(target);
    } else stack.push(o);
  };
  while (stack.length) {
    let o = stack.pop()!;
    if (o instanceof PDFRef) { if (seen.has(o.toString())) continue; seen.add(o.toString()); const x = ctx.lookup(o); if (!x) continue; o = x; }
    if (o instanceof PDFStream) o = o.dict;
    if (o instanceof PDFDict) for (const [k, v] of o.entries()) look(v, o, k);
    else if (o instanceof PDFArray) for (let i = 0; i < o.size(); i++) look(o.get(i), o, i);
  }
  return seen;
}

/** A number tree's or name tree's leaf pairs, filtered in place (§7.9.6, §7.9.7). Limits are left as they were: wider
 *  than the keys left is still correct for lookups. */
function filterTree(doc: PDFDocument, root: PDFDict | undefined, keep: (value: PDFObject) => PDFObject | null, key: "Nums" | "Names") {
  const seen = new Set<PDFDict>();
  const walk = (node: PDFDict | undefined, depth: number) => {
    if (!node || seen.has(node) || depth > 40) return;
    seen.add(node);
    const pairs = node.lookup(N(key));
    if (pairs instanceof PDFArray) {
      const next: PDFObject[] = [];
      for (let i = 0; i + 1 < pairs.size(); i += 2) { const v = keep(pairs.get(i + 1)); if (v) next.push(pairs.get(i), v); }
      node.set(N(key), doc.context.obj(next));
    }
    const kids = node.lookup(N("Kids"));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(root, 0);
}

/** The tags: elements whose content was all on removed pages go, with their alt text and actual text. */
function pruneStructure(doc: PDFDocument, live: Set<PDFDict>) {
  const root = doc.catalog.lookupMaybe(N("StructTreeRoot"), PDFDict);
  if (!root) return;
  const ctx = doc.context, kept = new Set<PDFDict>(), seen = new Set<PDFDict>(), GONE = ctx.obj({}) as PDFDict; // a page pdf-lib already deleted
  const pageOf = (o: PDFDict, inherited: PDFDict | null): PDFDict | null => { const p = o.get(N("Pg")); if (!p) return inherited; const d = p instanceof PDFRef ? ctx.lookup(p) : p; return d instanceof PDFDict ? d : GONE; };
  const deadPage = (pg: PDFDict | null) => !!pg && !live.has(pg);
  // a kid: a marked-content id (a number), a marked-content or object reference (a dict with /Type), or an element
  const kid = (k: PDFObject, pg: PDFDict | null, depth: number): PDFObject | null => {
    if (k instanceof PDFNumber) return deadPage(pg) ? null : k;
    const d = k instanceof PDFRef ? ctx.lookup(k) : k;
    if (!(d instanceof PDFDict)) return null;
    const type = d.get(N("Type"));
    if (type === N("MCR") || type === N("OBJR")) return deadPage(pageOf(d, pg)) ? null : k;
    return elem(d, pg, depth) ? k : null;
  };
  const elem = (e: PDFDict, inherited: PDFDict | null, depth: number): boolean => {
    if (seen.has(e)) return kept.has(e);
    seen.add(e);
    if (depth > 200) { kept.add(e); return true; }
    const pg = pageOf(e, inherited), k = e.get(N("K"));
    if (k === undefined) { if (deadPage(pg)) return false; kept.add(e); return true; }
    const list = k instanceof PDFArray ? k.asArray() : [k], next = list.map((x) => kid(x, pg, depth + 1)).filter((x): x is PDFObject => !!x);
    if (!next.length) return false;
    if (next.length !== list.length) e.set(N("K"), k instanceof PDFArray || next.length > 1 ? ctx.obj(next) : next[0]);
    kept.add(e);
    return true;
  };
  const top = root.get(N("K"));
  if (top !== undefined) {
    const list = top instanceof PDFArray ? top.asArray() : [top], next = list.map((x) => kid(x, null, 0)).filter((x): x is PDFObject => !!x);
    if (next.length) root.set(N("K"), ctx.obj(next)); else root.delete(N("K"));
  }
  const alive = (o: PDFObject): boolean => { const d = o instanceof PDFRef ? ctx.lookup(o) : o; return d instanceof PDFDict && kept.has(d); };
  filterTree(doc, root.lookupMaybe(N("ParentTree"), PDFDict), (v) => {
    const d = v instanceof PDFRef ? ctx.lookup(v) : v;
    if (d instanceof PDFArray) { const a = d.asArray().map((x) => (alive(x) ? x : PDFNull)); return a.some((x) => x !== PDFNull) ? ctx.obj(a) : null; }
    return alive(v) ? v : null;
  }, "Nums");
  filterTree(doc, root.lookupMaybe(N("IDTree"), PDFDict), (v) => (alive(v) ? v : null), "Names");
}

/** Form fields keep only the widgets that sit on a page that's still there (§12.7.3.1: a field's /Kids), by the one
 *  rule every path that drops widgets uses (prune.ts, round 23: a button field's /Opt cut with them, a button field
 *  whose widget that was on goes left off). */
function pruneFields(doc: PDFDocument, liveAnnots: Set<PDFDict>) {
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict), fields = form?.lookupMaybe(N("Fields"), PDFArray);
  if (!form || !fields) return;
  const list = fields.asArray(), keep = pruneWidgets(doc.context, list, (w) => liveAnnots.has(w)), next = list.filter((_, i) => keep[i]);
  if (next.length !== list.length) form.set(N("Fields"), doc.context.obj(next));
}

/** Tidy, then write the file. Everything pdf-lib embeds lazily (fonts, pictures) is written into the document first,
 *  so tidy sees it: a reference reserved for a picture that isn't in the document yet would otherwise look dangling. */
export async function saveTidy(doc: PDFDocument, opts: { pagesChanged?: boolean; cut?: Set<string> } = {}): Promise<Uint8Array> {
  await doc.flush();
  tidy(doc, opts);
  return doc.save({ updateFieldAppearances: false }); // fields' appearances are drawn by form.ts, in their own fonts
}

/** Clean the document before saving (after doc.flush(): see saveTidy). `pagesChanged`: pages were removed or copied in, so references to pages that
 *  aren't there any more are cut. Returns how many objects were deleted. */
export function tidy(doc: PDFDocument, opts: { pagesChanged?: boolean; cut?: Set<string> } = {}): number {
  const ctx = doc.context, cut = opts.cut ?? new Set<string>();
  // objects taken out on purpose (a removed annotation…): every reference to them becomes null, so nothing keeps them
  if (cut.size) reach(doc, (container, key, ref) => { if (!cut.has(ref.toString())) return true; if (container instanceof PDFArray) container.set(key as number, PDFNull); else container.set(key as PDFName, PDFNull); return false; });
  if (opts.pagesChanged) {
    const pages = doc.getPages(), live = new Set(pages.map((p) => p.node as PDFDict)), liveRefs = new Set(pages.map((p) => p.ref.toString()));
    const liveAnnots = new Set<PDFDict>();
    for (const p of pages) { const a = p.node.Annots(); for (let i = 0; a && i < a.size(); i++) { const d = a.lookup(i); if (d instanceof PDFDict) liveAnnots.add(d); } }
    // a go-to to a page that's gone, wherever it is in a chain of actions, goes alone, what came after it taking its
    // place (round 29: a link that opens a web page and then goes to a page that's gone still opens the web page); in
    // the pages', the annotations', the bookmarks' and the document's actions, first, so what's left of each is known
    const gonePage = (pg: PDFRef | PDFDict | null) => !!pg && (pg instanceof PDFRef ? !liveRefs.has(pg.toString()) : !live.has(pg));
    const deadGoTo = (a: PDFDict) => { if (a.get(N("S")) !== N("GoTo")) return false; const r = resolveDest(doc, a.get(N("D"))); return r.known && gonePage(r.page); };
    const chains = new Map<PDFDict, PDFObject | null>(), did = new Set<PDFDict>(); // (round 32: what each did, before, by the one rule)
    const prune = (d: PDFDict, key: PDFName) => { const v = d.get(key); if (!((v instanceof PDFRef ? ctx.lookup(v) : v) instanceof PDFDict)) return; const r = pruneChain(ctx, v, deadGoTo, chains); if (r) d.set(key, r); else d.delete(key); };
    const holder = (d: PDFDict) => { if (actsAtAll(ctx, d)) did.add(d); if (d.has(N("A"))) prune(d, N("A")); const aa = d.lookupMaybe(N("AA"), PDFDict); if (aa) for (const [k] of [...aa.entries()]) prune(aa, k); };
    for (const d of liveAnnots) holder(d);
    for (const p of pages) holder(p.node as PDFDict);
    prune(doc.catalog, N("OpenAction"));
    const docAA = doc.catalog.lookupMaybe(N("AA"), PDFDict);
    if (docAA) for (const [k] of [...docAA.entries()]) prune(docAA, k);
    const marks = new Set<PDFDict>(), emptied = new Set<PDFDict>(), mark = (it: PDFDict | undefined, depth: number) => { for (; it && !marks.has(it) && depth < 60 && marks.size < 100_000; it = it.lookupMaybe(N("Next"), PDFDict)) { marks.add(it); if (it.has(N("A"))) { prune(it, N("A")); if (!actsAtAll(ctx, it)) emptied.add(it); } mark(it.lookupMaybe(N("First"), PDFDict), depth + 1); } };
    mark(doc.catalog.lookupMaybe(N("Outlines"), PDFDict)?.lookupMaybe(N("First"), PDFDict), 0);
    // then the bookmarks that jumped to a page that's gone (by their /Dest), or whose every action did (round 30: a
    // bookmark that goes to page 2 and then opens a web page keeps the web page; it was taken out by its first go-to)
    try { const items = readOutline(doc, emptied), left = withoutDead(items); if (countItems(left) !== countItems(items)) writeOutline(doc, left); } catch { /* a damaged outline is left as it was */ }
    // links: a /Dest to a page that's gone taken off, then (round 32) the one rule, actsAtAll: a link that did
    // something and does nothing now goes (one whose /A went but whose /AA still opens a web page stays)
    for (const p of pages) {
      const a = p.node.Annots();
      if (!a) continue;
      const next = a.asArray().filter((r) => {
        const d = r instanceof PDFRef ? ctx.lookup(r) : r;
        if (!(d instanceof PDFDict) || d.get(N("Subtype")) !== N("Link")) return true;
        if (d.has(N("Dest"))) { const j = resolveDest(doc, d.get(N("Dest"))); if (j.known && gonePage(j.page)) d.delete(N("Dest")); }
        return !(did.has(d) && !actsAtAll(ctx, d));
      });
      if (next.length !== a.size()) p.node.set(N("Annots"), ctx.obj(next));
    }
    pruneFields(doc, liveAnnots);
    pruneStructure(doc, live);
    // anything else that still points at a page that's gone points at nothing
    reach(doc, (container, key, ref, target) => { // (a page pdf-lib removed is already gone: a reference to nothing is null too, §7.3.10)
      if (target !== undefined && (!isPage(target) || liveRefs.has(ref.toString()))) return true;
      if (container instanceof PDFArray) container.set(key as number, PDFNull); else container.set(key as PDFName, PDFNull);
      return false;
    });
  }
  const keep = reach(doc);
  let gone = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!keep.has(ref.toString())) { ctx.delete(ref); gone++; }
  return gone;
}
