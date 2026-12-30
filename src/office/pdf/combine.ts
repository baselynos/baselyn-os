// Combining files into a new PDF, and splitting one into several. No DOM: it runs in the editor's worker and in Node.
// Rules it keeps:
//  - The sources are never changed. Combine writes a new document; split writes one file per group of pages, each made
//    the way Extract makes one (the source opened and cut down in place, then tidied: tidy.ts).
//  - A source's form fields come across and stay fillable: the widgets on the copied pages are adopted into the new
//    document's form (ISO 32000-1 §12.7.2 the interactive form dictionary, §12.7.3.1 field dictionaries). A name the
//    combined form already has gets " (2)", " (3)"… so the two fields don't share a value.
//  - Each source gets a bookmark (§12.3.3) at its first page, its own bookmarks inside it.
//  - A picture becomes a page of its own: on a Letter or A4 page in the picture's orientation (half-inch margins), or a
//    page exactly the picture's size.
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, PDFObjectCopier, PDFRef, PDFString, type PDFContext, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import { remapCalc } from "./formcalc.ts";
import { customScripts, docScripts, dropDeadLinks, followAction, formTree, pdfText, pinDests, pruneChain, setDocScripts, type Scope } from "./follow.ts";
import { daFont, daWith } from "./content.ts";
import { PRODUCER } from "./model.ts";
import { openDoc, applyEdits, dropSignatures } from "./ops.ts";
import { actsAtAll, explicitDest, readOutline, textOf, writeOutline, type OutlineItem } from "./outline.ts";
import { saveTidy } from "./tidy.ts";
import { pruneWidgets } from "./prune.ts";
import { fillForm, keepButtonStates } from "./form.ts";
import { getCodec } from "./redact.ts";
import { passOn } from "./signals.ts";

const N = (s: string) => PDFName.of(s);
export type Paper = "letter" | "a4" | "image";
export type Part =
  | { kind: "pdf"; name: string; bytes: Uint8Array; password?: string; pages?: number[] | null }
  | { kind: "image"; name: string; bytes: Uint8Array; type: "png" | "jpeg" };
export const PAPER: Record<Exclude<Paper, "image">, [number, number]> = { letter: [612, 792], a4: [595.28, 841.89] };
const MARGIN = 36, PAGE_MAX = 14400; // §C.2: a page is at most 14,400 units on a side

/** What bringCopy and adoptFields know besides the pages: which source page each of them is (`srcPages`, to point
 *  destinations at the copy's pages), the file's name and where to say what's said (`notes`), the names a file's own
 *  action lists hold that are no field of it (`reserved`, Insert: kept from fields coming in), and whether its
 *  bookmarks come too (`bookmarks`: their scripts are counted in its note then). */
export type AdoptOpts = { srcPages?: number[]; notes?: string[]; name?: string; reserved?: Set<string>; bookmarks?: boolean };
/** Per combined document: each source's fonts, by their name in its default resources, as the combined form names
 *  them; and the document scripts already brought (by their words). */
const FONTS = new WeakMap<PDFDocument, Map<PDFDocument, Map<string, string>>>();
const SCRIPTS = new WeakMap<PDFDocument, Set<string>>();

/** Bring the form fields whose widgets are on `pages` (copied from `src`) into `doc`'s form, so they can be filled
 *  (bringCopy does the rest of a copy first: its destinations, its scripts). `pages` are one copy of the source's pages
 *  (round 25: copyIn's `copies`; the same page brought in twice is two copies, each with fields, names and calculations
 *  of its own). (Rounds 26 to 28) What the fields depend on comes too, and what is fully parsed follows the copy's own
 *  names (follow.ts): the fields a ResetForm, SubmitForm or Hide names, a standard calculation's names, the calculation
 *  order, the fonts its /DA names (renamed when the combined form has another font by that name) and its default
 *  appearance. Scripts of the form's own come across as they are. */
export function adoptFields(doc: PDFDocument, pages: PDFPage[], src: PDFDocument, opts: AdoptOpts = {}): number {
  const srcForm = src.catalog.lookupMaybe(N("AcroForm"), PDFDict);
  const ctx = doc.context, onPages = new Set<PDFDict>(), tops = new Map<PDFDict, PDFRef>();
  for (const p of doc.getPages()) { const a = p.node.Annots(); for (let i = 0; a && i < a.size(); i++) { const d = a.lookup(i); if (d instanceof PDFDict) onPages.add(d); } }
  for (const p of srcForm ? pages : []) { // (no form: no fields to bring, but its pages' and links' actions are followed all the same, round 28)
    const a = p.node.Annots();
    for (let i = 0; a && i < a.size(); i++) {
      const r0 = a.get(i), d0 = a.lookup(i);
      if (!(r0 instanceof PDFRef) || !(d0 instanceof PDFDict) || d0.get(N("Subtype")) !== N("Widget")) continue;
      let ref: PDFRef = r0, d: PDFDict = d0;
      for (let depth = 0; depth < 60; depth++) { const up: PDFObject | undefined = d.get(N("Parent")), pd = up instanceof PDFRef ? ctx.lookup(up) : undefined; if (!(up instanceof PDFRef) || !(pd instanceof PDFDict)) break; ref = up; d = pd; }
      if (d.has(N("T")) || d.has(N("FT"))) tops.set(d, ref);
    }
  }
  const form = tops.size ? doc.catalog.getOrCreateAcroForm().dict : undefined; // (a copy with no fields adds no form)
  let fields = form?.lookupMaybe(N("Fields"), PDFArray);
  if (form && !fields) { fields = ctx.obj([]); form.set(N("Fields"), fields); }
  const taken = new Set((fields?.asArray() ?? []).map((f) => { const d = f instanceof PDFRef ? ctx.lookup(f) : f; return d instanceof PDFDict ? textOf(d.lookup(N("T"))) : ""; }));
  // (rounds 26 to 28) the names the file's own action lists hold that are no field of it, each by its full name: a field
  // coming in that would bring one, as itself or under it, takes another name
  const reserved = opts.reserved ?? new Set<string>(), brings = (top: PDFDict, as: string) => { const t = formTree(ctx, [top]), own = textOf(top.lookup(N("T"))); return [...t.byName.keys()].map((k) => as + k.slice(own.length)); };
  const free = (top: PDFDict, as: string) => !taken.has(as) && !brings(top, as).some((x) => reserved.has(x));
  // a field keeps only the widgets that are on this document's pages (the rest belong to pages that weren't copied), by
  // the one rule every path that drops widgets uses (prune.ts: a button field's /Opt cut with them, round 17; one
  // whose widget that was on didn't come is left off, round 23: A, B and C all /Yes with A on, pages 2 and 3 combined,
  // none on, never B)
  const topList = [...tops], kept = pruneWidgets(ctx, topList.map(([, ref]) => ref), (w) => onPages.has(w));
  let n = 0;
  const came = new Map<string, string>(), adopted: PDFRef[] = [];
  for (const [k, [top, ref]] of topList.entries()) {
    if (!kept[k]) continue;
    const name = textOf(top.lookup(N("T")));
    if (name && !free(top, name)) { let k = 2; while (!free(top, `${name} (${k})`)) k++; top.set(N("T"), PDFHexString.fromText(`${name} (${k})`)); taken.add(`${name} (${k})`); came.set(name, `${name} (${k})`); }
    else if (name) { taken.add(name); came.set(name, name); }
    fields!.push(ref); adopted.push(ref); n++;
  }
  // (rounds 24 and 25) every name this copy's form reads goes through this copy's own map, to the field that came
  // across under its name in the combined file; a name whose field didn't come across (or that names no field of its
  // source) is no field at all there: a calculation reads it as nothing (simplified field notation's 0, left out of
  // AFSimple_Calculate's list), and an action's list leaves it out (round 26)
  const tree = formTree(ctx, adopted), byName = new Map<string, PDFRef>();
  for (const [nm, d] of tree.byName) { const r = tree.refs.get(d); if (r) byName.set(nm, r); }
  const ownName = (nm: string): string | null => {
    for (const [o, nw] of came) { const full = nm === o ? nw : nm.startsWith(o + ".") ? nw + nm.slice(o.length) : null; if (full !== null) return tree.byName.has(full) ? full : null; }
    return null;
  };
  // the copy's pages' own actions, and its links' and other annotations', read its fields too (their destinations
  // already point at the copy's pages: bringCopy), form or not (round 28: a file with no form of its own clears or
  // hides nothing of another's, so what would act on "every field" acts on none and goes)
  const pageDicts = pages.map((p) => p.node as PDFDict), annots = pageDicts.flatMap((p) => { const a = p.lookupMaybe(N("Annots"), PDFArray); return (a?.asArray() ?? []).map((x) => (x instanceof PDFRef ? ctx.lookup(x) : x)).filter((x): x is PDFDict => x instanceof PDFDict && !tree.owned.has(x)); });
  const holders = [...tree.owned, ...pageDicts, ...annots];
  const scope: Scope = { ctx, map: ownName, tree, pages: new Set(pageDicts), named: (d) => namedDest(src, d, pages, opts.srcPages), calc: (js) => remapCalc(js, ownName) };
  const done = new Map<PDFDict, PDFObject | null>(), did = new Set(annots.filter((d) => actsAtAll(ctx, d))); // (round 32: what each did, before)
  for (const d of holders) {
    if (d.has(N("A"))) { const r = followAction(d.get(N("A")), scope, null, done); if (r) d.set(N("A"), r); else d.delete(N("A")); }
    const aa = d.lookupMaybe(N("AA"), PDFDict);
    if (aa) for (const [key, a] of [...aa.entries()]) { const r = followAction(a, scope, key.decodeText(), done); if (r) aa.set(key, r); else aa.delete(key); }
  }
  dropDeadLinks(ctx, pageDicts, did, scope.named); // (round 29: a link goes only when nothing it does is left)
  if (!form || !srcForm) return n;
  const srcCO = srcForm.lookupMaybe(N("CO"), PDFArray);
  if (srcCO) {
    const nameOf = (o: PDFObject) => { const parts: string[] = []; let d = o instanceof PDFRef ? src.context.lookup(o) : o; for (let k = 0; d instanceof PDFDict && k < 60; k++) { const t = textOf(d.lookup(N("T"))); if (t) parts.unshift(t); d = d.lookup(N("Parent")); } return parts.join("."); };
    let co = form.lookupMaybe(N("CO"), PDFArray);
    for (const o of srcCO.asArray()) {
      const nm = nameOf(o), own = ownName(nm), r = own === null ? undefined : byName.get(own);
      if (!r) continue;
      if (!co) { co = ctx.obj([]) as PDFArray; form.set(N("CO"), co); }
      co.push(r);
    }
  }
  // what the fields need to be drawn again: the source form's fonts (one by a name the combined form gives another font
  // is brought under a name of its own, and every /DA naming it follows, round 26), and its default appearance and
  // alignment, which the copy's fields keep as their own when the combined form's differ (they inherit them, §12.7.3.3)
  const copier = PDFObjectCopier.for(src.context, ctx), fonts = fontsFor(doc, src, form, srcForm, copier);
  const daOf = (d: PDFDict) => textOf(d.lookup(N("DA"))), follow = (da: string) => { const f = daFont(da), to = f ? fonts.get(f.name) : undefined; return f && to && to !== f.name ? daWith(da, { name: to }) : da; };
  for (const d of tree.owned) { const da = daOf(d); if (da && follow(da) !== da) d.set(N("DA"), pdfText(follow(da))); }
  if (!form.has(N("DA")) && srcForm.has(N("DA"))) form.set(N("DA"), pdfText(follow(daOf(srcForm))));
  const theirDA = daOf(srcForm) ? follow(daOf(srcForm)) : "", ourDA = daOf(form), theirQ = srcForm.lookup(N("Q")), ourQ = form.lookup(N("Q"));
  const qOf = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : 0);
  for (const r of adopted) {
    const top = ctx.lookup(r);
    if (!(top instanceof PDFDict)) continue;
    if (theirDA && theirDA !== ourDA && !top.has(N("DA"))) top.set(N("DA"), pdfText(theirDA));
    if (qOf(theirQ) !== qOf(ourQ) && !top.has(N("Q"))) top.set(N("Q"), PDFNumber.of(qOf(theirQ)));
  }
  if (srcForm.get(N("NeedAppearances"))) form.set(N("NeedAppearances"), srcForm.get(N("NeedAppearances"))!);
  return n;
}
/** The source's fonts as the combined form names them (each brought once per source, under its own name unless the
 *  combined form has another font by that name: then under a name of its own). */
function fontsFor(doc: PDFDocument, src: PDFDocument, form: PDFDict, srcForm: PDFDict, copier: PDFObjectCopier): Map<string, string> {
  let bySrc = FONTS.get(doc);
  if (!bySrc) FONTS.set(doc, (bySrc = new Map()));
  let out = bySrc.get(src);
  if (!out) bySrc.set(src, (out = new Map()));
  const theirs = srcForm.lookupMaybe(N("DR"), PDFDict)?.lookupMaybe(N("Font"), PDFDict);
  if (!theirs) return out;
  let dr = form.lookupMaybe(N("DR"), PDFDict);
  if (!dr) { dr = doc.context.obj({}); form.set(N("DR"), dr); }
  let ours = dr.lookupMaybe(N("Font"), PDFDict);
  if (!ours) { ours = doc.context.obj({}); dr.set(N("Font"), ours); }
  for (const [k, v] of theirs.entries()) {
    const key = k.decodeText();
    if (out.has(key)) continue;
    const mine = ours.lookup(k);
    if (mine === undefined) { ours.set(k, copier.copy(v)); out.set(key, key); continue; }
    if (sameFont(mine, theirs.lookup(k))) { out.set(key, key); continue; }
    const like = ours.entries().find(([, f]) => sameFont(doc.context.lookup(f) ?? f, theirs.lookup(k))); // (another name for the very same font)
    if (like) { out.set(key, like[0].decodeText()); continue; }
    let i = 2;
    while (ours.has(N(`${key}_${i}`))) i++;
    ours.set(N(`${key}_${i}`), copier.copy(v)); out.set(key, `${key}_${i}`);
  }
  return out;
}
/** Two fonts that draw alike for certain: the same standard font, not embedded, in the same named encoding. */
function sameFont(a: PDFObject | undefined, b: PDFObject | undefined): boolean {
  if (!(a instanceof PDFDict) || !(b instanceof PDFDict)) return false;
  if ([a, b].some((d) => d.has(N("FontDescriptor")) || d.has(N("Widths")) || d.has(N("DescendantFonts")))) return false;
  return ["Subtype", "BaseFont", "Encoding"].every((k) => { const x = a.get(N(k)), y = b.get(N(k)); return x === y && (x === undefined || x instanceof PDFName); });
}
const note = (opts: AdoptOpts, line: string) => { if (opts.notes && !opts.notes.includes(line)) opts.notes.push(line); };
/** What's said when a file going into the result has scripts of its own (round 28): they come across as they are, and
 *  nothing reads them for the fields they name, so whether one acts on another file's fields can't be told. */
export const scriptNote = (name: string, n: number) => `${name} has form scripts (${n}). In the combined file, scripts that look fields up by name, or clear or submit the whole form, can act on the other file's fields too. Check the combined file, or keep the files separate if those scripts matter.`;
/** One copy of a source's pages brought into `doc` (round 28: form or not): every destination its links, widgets and
 *  pages hold pointed at the copy's own pages (follow.ts pinDests), the source's document scripts brought once, as
 *  they are, what's said when the source has scripts of its own, then its form fields (adoptFields). */
export function bringCopy(doc: PDFDocument, pages: PDFPage[], src: PDFDocument, opts: AdoptOpts = {}): number {
  try { if (opts.srcPages) pinDests(doc.context, src, opts.srcPages, pages.map((p) => ({ node: p.node as PDFDict, ref: p.ref }))); } catch { /* a file too broken to read its links: they go where the tidy leaves them */ }
  try { docScriptsFor(doc, src); } catch { /* (its scripts stay behind; the note below still says it has them) */ }
  const n = customScripts(src, { bookmarks: opts.bookmarks ?? false });
  if (n) note(opts, scriptNote(opts.name ?? "The file brought in", n));
  try { return adoptFields(doc, pages, src, opts); } catch { return 0; } // (the widgets stay as they look; the fields just aren't fillable)
}
/** The source's document scripts brought into the combined file (round 27: byte for byte, once per source; the same
 *  scripts already here, word for word, aren't brought again). */
function docScriptsFor(doc: PDFDocument, src: PDFDocument) {
  const theirs = docScripts(src).filter((t) => t.js);
  if (!theirs.length) return;
  const sig = JSON.stringify(theirs.map((t) => [t.key, t.js]));
  let cache = SCRIPTS.get(doc);
  if (!cache) SCRIPTS.set(doc, (cache = new Set()));
  if (cache.has(sig)) return;
  cache.add(sig);
  const here = docScripts(doc);
  if (theirs.every((t) => here.some((h) => h.js === t.js))) return; // (the same scripts are here already: the same document again)
  const keys = new Set(here.map((h) => h.key)), ctx = doc.context, copier = PDFObjectCopier.for(src.context, ctx);
  const added = theirs.map((t) => {
    let key = t.key, k = 2;
    while (keys.has(key)) key = `${t.key} (${k++})`;
    keys.add(key);
    return { key, value: copier.copy(t.value) as PDFObject };
  });
  setDocScripts(doc, [...here.map((h) => ({ key: h.key, value: h.value })), ...added]);
}
/** A source's named destination (a name, or a string in its /Dests name tree, §12.3.2.3) as an explicit one to the
 *  copy's page, or null when its page isn't in this copy (or can't be told). */
function namedDest(src: PDFDocument, d: PDFObject, pages: PDFPage[], srcPages?: number[]): PDFArray | null {
  if (!srcPages) return null;
  let dest: PDFObject | undefined;
  if (d instanceof PDFName) dest = src.catalog.lookupMaybe(N("Dests"), PDFDict)?.lookup(d);
  else if (d instanceof PDFString || d instanceof PDFHexString) dest = inNameTree(src.catalog.lookupMaybe(N("Names"), PDFDict)?.lookupMaybe(N("Dests"), PDFDict), d.decodeText());
  if (dest instanceof PDFRef) dest = src.context.lookup(dest);
  if (dest instanceof PDFDict) dest = dest.lookup(N("D"));
  if (!(dest instanceof PDFArray)) return null;
  const pg = dest.get(0), i = src.getPages().findIndex((p) => p.ref === pg || p.node === dest.lookup(0)), j = srcPages.indexOf(i);
  if (i < 0 || j < 0 || !pages[j]) return null;
  const rest = dest.asArray().slice(1).map((x) => (x instanceof PDFRef ? src.context.lookup(x) : x)).filter((x): x is PDFObject => x !== undefined && (x instanceof PDFName || x instanceof PDFNumber || x.toString() === "null"));
  return pages[0].doc.context.obj([pages[j].ref, ...rest]);
}
function inNameTree(node: PDFDict | undefined, key: string, depth = 0): PDFObject | undefined {
  if (!node || depth > 30) return undefined;
  const names = node.lookupMaybe(N("Names"), PDFArray);
  for (let i = 0; names && i + 1 < names.size(); i += 2) { const k = names.lookup(i); if ((k instanceof PDFString || k instanceof PDFHexString) && k.decodeText() === key) return names.get(i + 1); }
  const kids = node.lookupMaybe(N("Kids"), PDFArray);
  for (let i = 0; kids && i < kids.size(); i++) { const r = inNameTree(kids.lookupMaybe(i, PDFDict), key, depth + 1); if (r !== undefined) return r; }
  return undefined;
}

/** Copy pages of `src` into `doc` (the same page asked for twice is copied twice). `copies` (round 25), when given, is
 *  filled with which copy each page is: pages copied together share their fields (one field on two of them is one
 *  field), and a page asked for again is in another copy, with fields of its own. */
export async function copyIn(doc: PDFDocument, src: PDFDocument, which: number[], copies?: number[]): Promise<PDFPage[]> {
  const out: PDFPage[] = new Array(which.length);
  let left = which.map((index, at) => ({ index, at })), k = 0;
  while (left.length) {
    const round = left.filter((r, i) => left.findIndex((x) => x.index === r.index) === i);
    const made = await doc.copyPages(src, round.map((r) => r.index));
    round.forEach((r, i) => { out[r.at] = made[i]; if (copies) copies[r.at] = k; });
    left = left.filter((r) => !round.includes(r));
    k++;
  }
  return out;
}
/** Each copy's pages (copyIn's `copies`), in the order the copies were made (or anything listed page by page beside
 *  them: which source page each is). */
export const byCopy = <T,>(pages: T[], copies: number[]): T[][] => [...new Set(copies)].sort((a, b) => a - b).map((k) => pages.filter((_, i) => copies[i] === k));
/** Combine, with what couldn't be brought as it was (a document script kept as it is: adoptFields' notes). */
export async function combineNoted(parts: Part[], opts: { paper?: Paper; bookmarks?: boolean } = {}): Promise<{ bytes: Uint8Array; notes: string[] }> {
  const notes: string[] = [];
  return { bytes: await combine(parts, { ...opts, notes }), notes };
}

/** The size of a page a picture goes on, and where the picture sits on it. */
export function picturePage(w: number, h: number, paper: Paper): { page: [number, number]; at: [number, number, number, number] } {
  if (paper === "image") { const k = Math.min(0.75, PAGE_MAX / Math.max(w, h)), pw = Math.max(1, w * k), ph = Math.max(1, h * k); return { page: [pw, ph], at: [0, 0, pw, ph] }; }
  let [pw, ph] = PAPER[paper];
  if (w > h) [pw, ph] = [ph, pw];
  const k = Math.min((pw - 2 * MARGIN) / w, (ph - 2 * MARGIN) / h, 1), iw = w * k, ih = h * k;
  return { page: [pw, ph], at: [(pw - iw) / 2, (ph - ih) / 2, iw, ih] };
}

/** What a bookmark does, brought into the combined file (round 28: its action was the source's own object, which in
 *  another file is whatever has its number there; round 30: through the one chain walk, `pruneChain`). Each action of
 *  its chain (§12.6.2) is kept or goes on its own, what came after one that goes taking its place: a go-to stays when
 *  its page came (`here`: the source page's index in the combined file) and goes to that page; a web link, a named
 *  action (next page…), a link to another file and a script of the file's own (counted in its note: customScripts)
 *  stay; one that names anything else of the file's (its fields, a layer) goes. What's left is copied in, or nothing.
 *  Round 31: the source is only read. The chain is walked in a copy of its own (`chainCopy`), so an action two
 *  bookmarks share (iText writes them so) reads the same for the second as for the first, and the result is kept per
 *  source action (`made`): bookmarks that shared one share it in the combined file too. */
const BOOKMARK_KEPT = new Set(["URI", "Named", "GoToR", "Launch", "JavaScript"]);
function bookmarkAction(doc: PDFDocument, src: PDFDocument, a: PDFObject | undefined, copier: PDFObjectCopier, here: (srcPage: number) => number | undefined, made: Map<PDFObject, PDFObject | undefined>): PDFObject | undefined {
  const sp = src.getPages(), at = (o: PDFObject | undefined) => (o instanceof PDFRef ? src.context.lookup(o) : o);
  const key = at(a);
  if (key === undefined) return undefined;
  if (made.has(key)) return made.get(key);
  // the chain's actions and /Next arrays as new direct objects (everything else in them still the source's, only read):
  // a loop back into the chain ends it there
  const open = new Set<PDFDict>(), copies = new Map<PDFDict, PDFDict>();
  const chainCopy = (o: PDFObject | undefined, depth: number): PDFObject | undefined => {
    const x = at(o);
    if (x instanceof PDFArray) { const kids = x.asArray().map((y) => chainCopy(y, depth + 1)).filter((y): y is PDFObject => y !== undefined); return kids.length ? src.context.obj(kids) : undefined; }
    if (!(x instanceof PDFDict) || open.has(x) || depth > 60) return undefined;
    const done = copies.get(x);
    if (done) return done;
    open.add(x);
    const c = PDFDict.withContext(src.context);
    for (const [k, v] of x.entries()) if (k !== N("Next")) c.set(k, v);
    const nx = chainCopy(x.get(N("Next")), depth + 1);
    if (nx) c.set(N("Next"), nx);
    open.delete(x); copies.set(x, c);
    return c;
  };
  const head = pruneChain(src.context, chainCopy(a, 0), (act) => {
    const type = act.get(N("S"));
    if (type === N("GoTo")) {
      const d = explicitDest(src, act.get(N("D"))), k = d ? sp.findIndex((p) => p.node === at(d.get(0))) : -1, j = k < 0 ? undefined : here(k);
      if (j === undefined) return true;
      // (its page by its number here while it's copied, in the chain's own copy: a page object would be copied whole)
      act.set(N("D"), src.context.obj([PDFNumber.of(j), ...d!.asArray().slice(1).map(at).filter((x): x is PDFObject => x instanceof PDFName || x instanceof PDFNumber || x === PDFNull)]));
      return false;
    }
    return !(type instanceof PDFName && BOOKMARK_KEPT.has(type.decodeText()));
  });
  if (!head) { made.set(key, undefined); return undefined; }
  const copied = copier.copy(head), pages = doc.getPages(), seen = new Set<PDFDict>();
  const pin = (o: PDFObject | undefined, depth: number) => {
    const x = o instanceof PDFRef ? doc.context.lookup(o) : o;
    if (x instanceof PDFArray) { for (const y of x.asArray()) pin(y, depth + 1); return; }
    if (!(x instanceof PDFDict) || seen.has(x) || depth > 60) return;
    seen.add(x);
    const d = x.get(N("S")) === N("GoTo") ? x.lookup(N("D")) : undefined, n = d instanceof PDFArray ? d.lookup(0) : undefined;
    if (d instanceof PDFArray && n instanceof PDFNumber && pages[n.asNumber()]) d.set(0, pages[n.asNumber()].ref);
    pin(x.get(N("Next")), depth + 1);
  };
  pin(copied, 0);
  const ref = copied instanceof PDFRef ? copied : doc.context.register(copied);
  made.set(key, ref);
  return ref;
}

/** Several PDFs (all their pages or some) and pictures, in order, as one new PDF. */
export async function combine(parts: Part[], opts: { paper?: Paper; bookmarks?: boolean; notes?: string[] } = {}): Promise<Uint8Array> {
  if (!parts.length) throw new Error("Add at least one file to combine.");
  const doc = await PDFDocument.create(), marks: OutlineItem[] = [];
  const outlined = opts.bookmarks !== false && parts.filter((p) => p.kind === "image" || !p.pages || p.pages.length).length > 1; // (as the bookmarks are written, below)
  for (const part of parts) {
    const start = doc.getPageCount();
    let inner: OutlineItem[] = [];
    if (part.kind === "pdf") {
      const src = await openDoc(part.bytes, part.password).catch((e) => { passOn(e); throw Object.assign(new Error(`${part.name}: ${e?.message ?? e}`), { code: e?.code ?? null }); }); // (its code kept: "password" asks for one)
      const count = src.getPageCount(), which = part.pages ?? Array.from({ length: count }, (_, i) => i);
      if (which.some((i) => i < 0 || i >= count)) throw new Error(`${part.name} has ${count} page${count === 1 ? "" : "s"}.`);
      if (!which.length) continue;
      // (round 23) the source's buttons known only by their place keep their states, and a radio group whose button
      // that was on stays behind is left off, by the rule every path that drops widgets uses (form.ts, prune.ts)
      const left = new Set(Array.from({ length: count }, (_, i) => i).filter((i) => !which.includes(i)));
      if (left.size) keepButtonStates(src, left)();
      const copies: number[] = [], made = await copyIn(doc, src, which, copies);
      for (const p of made) doc.addPage(p);
      const srcPages = byCopy(which, copies); // (round 26: which source page each of a copy's pages is, for its named destinations)
      byCopy(made, copies).forEach((pages, k) => bringCopy(doc, pages, src, { srcPages: srcPages[k], notes: opts.notes, name: part.name, bookmarks: outlined })); // (round 25: each copy its own fields and calculations; round 28: its links and scripts, form or not)
      // the source's own bookmarks, for the pages that came across
      try {
        const map = new Map<number, number>(), copier = PDFObjectCopier.for(src.context, doc.context), made = new Map<PDFObject, PDFObject | undefined>(); which.forEach((i, k) => { if (!map.has(i)) map.set(i, start + k); });
        const keep = (items: OutlineItem[]): OutlineItem[] => items.flatMap((o) => {
          const kids = keep(o.kids);
          if (o.action !== undefined) { // (a bookmark that does something besides a jump, or more after it: round 30)
            const action = bookmarkAction(doc, src, o.action, copier, (k) => map.get(k), made);
            return actsAtAll(doc.context, { A: action }) ? [{ ...o, page: null, dest: undefined, chained: undefined, action, kids }] : kids.length ? [{ ...o, page: null, dest: undefined, chained: undefined, action: undefined, kids }] : [];
          }
          if (o.page === null) return kids.length ? [{ ...o, kids }] : [];
          return map.has(o.page) ? [{ ...o, page: map.get(o.page)!, dest: undefined, action: undefined, kids }] : kids; // (its destination array names the other file's page)
        });
        inner = keep(readOutline(src));
      } catch { inner = []; }
    } else {
      const img = part.type === "jpeg" ? await doc.embedJpg(part.bytes) : await doc.embedPng(part.bytes);
      const { page, at } = picturePage(img.width, img.height, opts.paper ?? "letter");
      doc.addPage(page).drawImage(img, { x: at[0], y: at[1], width: at[2], height: at[3] });
    }
    marks.push({ title: part.name.replace(/\.[A-Za-z0-9]+$/, ""), page: start, top: null, open: false, kids: inner });
  }
  if (!doc.getPageCount()) throw new Error("There are no pages to combine.");
  dropSignatures(doc); // (a signature copied into another file only says the file was changed after signing: it doesn't come across)
  // (round 23) the form the combined file has is whole: every total worked out again from the fields that came (a field
  // left behind with its page isn't counted, as a save that deletes pages works it out), each total that changes drawn
  // again; every other field is drawn as the file had it
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookup(N("Fields"));
  if (form instanceof PDFArray && form.size()) fillForm(doc, {}, { strict: false, paint: getCodec().drawText });
  if (outlined) writeOutline(doc, marks);
  doc.setProducer(PRODUCER);
  doc.setCreationDate(new Date()); doc.setModificationDate(new Date());
  return saveTidy(doc, { pagesChanged: true });
}

/** One new PDF per group of pages (zero-based page numbers), each cut from the source in place, unsigned. */
export async function split(bytes: Uint8Array, groups: number[][], password?: string): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for (const g of groups) out.push(await applyEdits(bytes, { pages: g.map((index) => ({ id: `b${index}`, src: "base", index, rot: 0, box: [0, 0, 0, 0], rotate: 0 })), objects: [], form: {} }, { password, dropSignatures: true })); // (a file of some pages is written whole: it carries no signature, as a combined copy doesn't; round 30)
  return out;
}
