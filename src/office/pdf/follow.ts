// What a copied form depends on, followed through the copy's own names (review rounds 26 to 28). A form's fields come
// across with their pages (combine.ts bringCopy and adoptFields: Combine, and Insert from another PDF), and so does what
// they name. Only what is fully parsed is rewritten: the fields a ResetForm, SubmitForm or Hide action names (ISO
// 32000-1 §12.7.5.2–3, §12.6.4.10), the page a GoTo action or a link goes to (§12.6.4.2, §12.5.6.5), a standard
// calculation's list (formcalc.ts remapCalc) and the calculation order, and the fonts a field's /DA names (§12.7.3.3,
// in combine.ts). JavaScript of the file's own (a field's custom script, a page's or the document's) comes across byte
// for byte and is never read for names: following a name through a program has no safe general answer, rewriting it
// or detecting it, and Acrobat's own Combine doesn't try either. Whenever a file going in has any, the operation says
// so plainly, with how many (round 28: customScripts, combine.ts bringCopy). No DOM.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNull, PDFNumber, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFContext, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { readActions, remapCalc } from "./formcalc.ts";
import { actsAtAll, explicitDest } from "./outline.ts";

const N = (s: string) => PDFName.of(s);
/** A source field's name in the copy, or null when its field didn't come across (or the source has no such field). */
export type NameMap = (name: string) => string | null;

const textOf = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : "");
/** An action's JavaScript (a string or a stream, §12.6.4.16). */
export function scriptOf(act: PDFDict): string {
  const j = act.lookup(N("JS"));
  if (j instanceof PDFString || j instanceof PDFHexString) return j.decodeText();
  if (j instanceof PDFStream) { try { return new TextDecoder("latin1").decode(decodePDFRawStream(j as never).decode()); } catch { return ""; } }
  return "";
}
/** A PDF text string holding `s`: printable ASCII as a literal string (its own backslashes and parentheses escaped,
 *  since PDFString.of writes its text as it is), anything else as UTF-16. */
export const pdfText = (s: string) => (/^[\x20-\x7e\s]*$/.test(s) ? PDFString.of(s.replace(/[\\()]/g, (c) => `\\${c}`)) : PDFHexString.fromText(s));

/** Every script in the actions these dictionaries hold (/A, /AA, each /Next chain), with its trigger. */
export function scriptsIn(ctx: PDFContext, holders: PDFDict[]): { js: string; trigger: string | null }[] {
  const out: { js: string; trigger: string | null }[] = [], seen = new Set<PDFDict>();
  const walk = (o: PDFObject | undefined, trigger: string | null, depth: number) => {
    const a = o instanceof PDFRef ? ctx.lookup(o) : o;
    if (a instanceof PDFArray) { for (const x of a.asArray()) walk(x, null, depth + 1); return; }
    if (!(a instanceof PDFDict) || seen.has(a) || depth > 60) return;
    seen.add(a);
    if (a.get(N("S")) === N("JavaScript")) out.push({ js: scriptOf(a), trigger });
    walk(a.get(N("Next")), null, depth + 1);
  };
  for (const d of holders) {
    walk(d.get(N("A")), null, 0);
    const aa = d.lookupMaybe(N("AA"), PDFDict);
    if (aa) for (const [k, v] of aa.entries()) walk(v, k.decodeText(), 0);
  }
  return out;
}

// ── Document-level scripts (the catalog's /Names /JavaScript name tree) ──
export type DocScript = { key: string; js: string; value: PDFObject };
/** Every document-level script, in the name tree's order (§7.9.6: Names arrays, Kids). */
export function docScripts(doc: PDFDocument): DocScript[] {
  const out: DocScript[] = [], seen = new Set<PDFDict>();
  const walk = (node: PDFDict | undefined, depth: number) => {
    if (!node || seen.has(node) || depth > 30) return;
    seen.add(node);
    const names = node.lookupMaybe(N("Names"), PDFArray);
    for (let i = 0; names && i + 1 < names.size(); i += 2) {
      const act = names.lookup(i + 1);
      if (act instanceof PDFDict) out.push({ key: textOf(names.lookup(i)), js: act.get(N("S")) === N("JavaScript") ? scriptOf(act) : "", value: names.get(i + 1) });
    }
    const kids = node.lookupMaybe(N("Kids"), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict), depth + 1);
  };
  walk(doc.catalog.lookupMaybe(N("Names"), PDFDict)?.lookupMaybe(N("JavaScript"), PDFDict), 0);
  return out;
}
/** The document's script name tree written as one Names array, sorted by key as a name tree is (§7.9.6). */
export function setDocScripts(doc: PDFDocument, list: { key: string; value: PDFObject }[]) {
  const ctx = doc.context, cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  let names = doc.catalog.lookupMaybe(N("Names"), PDFDict);
  if (!names) { names = ctx.obj({}); doc.catalog.set(N("Names"), names); }
  const sorted = [...list].sort((a, b) => cmp(a.key, b.key));
  names.set(N("JavaScript"), ctx.obj({ Names: sorted.flatMap((x) => [PDFHexString.fromText(x.key), x.value]) }));
}

// ── A form's fields as a tree ────────────────────────────
/** One form (a copy's, or a file's own): its field dictionaries by full name, each one's reference, its terminal
 *  fields in order, and every dictionary it holds (fields and widgets). */
export type FormTree = { byName: Map<string, PDFDict>; refs: Map<PDFDict, PDFRef>; terminals: PDFDict[]; owned: Set<PDFDict>; parentOf: Map<PDFDict, PDFDict> };
export function formTree(ctx: PDFContext, tops: PDFObject[]): FormTree {
  const t: FormTree = { byName: new Map(), refs: new Map(), terminals: [], owned: new Set(), parentOf: new Map() };
  const walk = (o: PDFObject, parent: string, up: PDFDict | null, depth: number) => {
    const d = o instanceof PDFRef ? ctx.lookup(o) : o;
    if (!(d instanceof PDFDict) || t.owned.has(d) || depth > 60) return;
    t.owned.add(d);
    if (o instanceof PDFRef) t.refs.set(d, o);
    if (up) t.parentOf.set(d, up);
    const nm = textOf(d.lookup(N("T"))), full = nm ? (parent ? `${parent}.${nm}` : nm) : parent;
    const kids = d.lookupMaybe(N("Kids"), PDFArray)?.asArray() ?? [];
    const named = kids.filter((k) => { const x = k instanceof PDFRef ? ctx.lookup(k) : k; return x instanceof PDFDict && x.has(N("T")); });
    if (nm) { if (!t.byName.has(full)) t.byName.set(full, d); if (!named.length) t.terminals.push(d); }
    for (const k of kids) walk(k, full, d, depth + 1);
  };
  for (const o of tops) walk(o, "", null, 0);
  return t;
}
/** The terminal fields a field dictionary stands for: itself, or every terminal field under it; a widget stands for
 *  its field. */
function terminalsUnder(t: FormTree, d: PDFDict): PDFDict[] {
  let f: PDFDict | undefined = d;
  while (f && !f.has(N("T"))) f = t.parentOf.get(f); // (a widget without a name of its own: its field)
  if (!f) return [];
  const out: PDFDict[] = [];
  for (const x of t.terminals) { let y: PDFDict | undefined = x; while (y && y !== f) y = t.parentOf.get(y); if (y === f) out.push(x); }
  return out;
}

// ── Actions ──────────────────────────────────────────────
/** What an action may name, for one copy (or a file's own form): its fields, its pages, how a named destination of the
 *  source reads there, and what a calculation's script becomes. */
export type Scope = {
  ctx: PDFContext;
  map: NameMap;             // a name an action holds as text, to the copy's name (null: no such field there)
  tree: FormTree;           // the copy's own fields
  pages: Set<PDFDict>;      // the copy's pages
  named: (d: PDFObject) => PDFArray | null; // a named destination of the source, as an explicit one in the copy
  calc: (js: string) => string | null;      // a standard calculation's script in the copy (null: not one; left as it is)
  // (pinOwnForm: a file's own actions) "drop": only take out what names a field or annotation the file no longer has
  // (it went with its page); "pin": that, and lists of every field (or every field but some) made to name its fields
  only?: "drop" | "pin";
  held?: Set<PDFDict>;      // (with only) the annotations on the file's pages that stay, besides its fields' widgets
};
const flagsOf = (a: PDFDict) => { const f = a.lookup(N("Flags")); return f instanceof PDFNumber ? f.asNumber() : 0; };
const fieldName = (d: PDFDict, ctx: PDFContext) => { const parts: string[] = []; let x: PDFObject | undefined = d; for (let k = 0; x instanceof PDFDict && k < 60; k++) { const t = textOf(x.lookup(N("T"))); if (t) parts.unshift(t); const up: PDFObject | undefined = x.get(N("Parent")); x = up instanceof PDFRef ? ctx.lookup(up) : up; } return parts.join("."); };
/** An action (and its /Next chain, §12.6.2) made to name only what the copy has, in place; what's left of it (its next
 *  one when it's dropped itself), or null when nothing is. `seen` holds what each action already came to (one shared by
 *  two widgets is followed once, and both get what it came to; a chain that loops stops going round). */
export function followAction(o: PDFObject | undefined, s: Scope, trigger: string | null, seen = new Map<PDFDict, PDFObject | null>()): PDFObject | null {
  return pruneChain(s.ctx, o, (act, head) => !followOne(act, s, head ? trigger : null), seen);
}
/** An action chain (§12.6.2) with each action `gone` says has nothing left to do taken out, in place, what came after
 *  it taking its place (its /Next re-linked round it: round 29, so one go-to that can't go never takes a web link
 *  before or after it along); what's left of the chain, or null when nothing is. Each action's /Next is worked out
 *  before the action itself. */
export function pruneChain(ctx: PDFContext, o: PDFObject | undefined, gone: (act: PDFDict, head: boolean) => boolean, seen = new Map<PDFDict, PDFObject | null>(), head = true): PDFObject | null {
  const act = o instanceof PDFRef ? ctx.lookup(o) : o;
  if (!(act instanceof PDFDict)) return null;
  if (seen.has(act)) return seen.get(act)!;
  seen.set(act, o!); // (while it's being followed: a chain coming back to it ends there)
  const nx = act.get(N("Next")), nxObj = nx instanceof PDFRef ? ctx.lookup(nx) : nx;
  const after: PDFObject[] = [];
  for (const x of nxObj instanceof PDFArray ? nxObj.asArray() : nx === undefined ? [] : [nx]) { const r = pruneChain(ctx, x, gone, seen, false); if (r) after.push(r); }
  if (after.length > 1) act.set(N("Next"), ctx.obj(after)); else if (after.length === 1) act.set(N("Next"), after[0]); else act.delete(N("Next"));
  let out: PDFObject | null = o!;
  if (gone(act, head)) {
    // dropped: its chain stands in its place
    out = after[0] ?? null;
    const first = out instanceof PDFRef ? ctx.lookup(out) : out;
    if (after.length > 1 && first instanceof PDFDict) { const hn = first.get(N("Next")), hnObj = hn instanceof PDFRef ? ctx.lookup(hn) : hn; first.set(N("Next"), ctx.obj([...(hnObj instanceof PDFArray ? hnObj.asArray() : hn ? [hn] : []), ...after.slice(1)])); }
  }
  seen.set(act, out);
  return out;
}
/** One action, its own entries only: false when it has nothing left to do in the copy. */
function followOne(act: PDFDict, s: Scope, trigger: string | null): boolean {
  const type = act.get(N("S"));
  if (s.only && !ownOnly(act, s)) return false;
  const listed = act.lookup(N("Fields")), exclude = (flagsOf(act) & 1) === 1;
  if (s.only && type !== N("JavaScript")) { if (!(s.only === "pin" && (type === N("ResetForm") || type === N("SubmitForm")) && (!(listed instanceof PDFArray) || exclude))) return true; }
  if (type === N("JavaScript")) {
    // a standard calculation is fully parsed, so it follows the copy's names (rounds 24, 25); any other script is the
    // form's own JavaScript and comes across as it is (round 27)
    if (trigger !== "C") return true;
    const js = scriptOf(act), next = s.calc(js);
    if (next !== null && next !== js) act.set(N("JS"), pdfText(next));
    return true;
  }
  if (type === N("ResetForm") || type === N("SubmitForm")) {
    // §12.7.5.2–3: no /Fields is every field, and the Include/Exclude flag (bit 1) turns the list round. Every entry is
    // read as the terminal fields it stands for (a parent: every field under it; a child: just that one, round 27), and
    // what's written is the list of the copy's terminal fields it acts on, included: "every field" is the copy's own
    const named = new Set<PDFDict>();
    if (listed instanceof PDFArray) for (let i = 0; i < listed.size(); i++) {
      const v = listed.get(i), d = v instanceof PDFRef ? s.ctx.lookup(v) : v;
      if (d instanceof PDFDict) { if (s.tree.owned.has(d)) for (const x of terminalsUnder(s.tree, d)) named.add(x); }
      else { const nm = textOf(d), to = nm ? s.map(nm) : null, f = to ? s.tree.byName.get(to) : undefined; if (f) for (const x of terminalsUnder(s.tree, f)) named.add(x); }
    }
    const fields = !(listed instanceof PDFArray) ? s.tree.terminals : exclude ? s.tree.terminals.filter((x) => !named.has(x)) : s.tree.terminals.filter((x) => named.has(x));
    if (!fields.length) return false;
    act.set(N("Fields"), s.ctx.obj(fields.map((x) => s.tree.refs.get(x) ?? pdfText(fieldName(x, s.ctx)))));
    if (exclude) act.set(N("Flags"), PDFNumber.of(flagsOf(act) & ~1));
    return true;
  }
  if (type === N("Hide")) {
    const t = act.get(N("T")), items = (() => { const d = t instanceof PDFRef ? s.ctx.lookup(t) : t; return d instanceof PDFArray ? d.asArray() : t === undefined ? [] : [t]; })();
    const kept: PDFObject[] = [];
    for (const v of items) {
      const d = v instanceof PDFRef ? s.ctx.lookup(v) : v;
      if (d instanceof PDFDict) { if (s.tree.owned.has(d) || s.pages.has(d.lookupMaybe(N("P"), PDFDict) as PDFDict)) kept.push(v); }
      else { const nm = textOf(d), to = nm ? s.map(nm) : null; if (to && s.tree.byName.has(to)) kept.push(pdfText(to)); }
    }
    if (!kept.length) return false;
    act.set(N("T"), kept.length === 1 ? kept[0] : s.ctx.obj(kept));
    return true;
  }
  if (type === N("GoTo")) {
    const d = act.get(N("D")), d0 = d instanceof PDFRef ? s.ctx.lookup(d) : d, dd = d0 instanceof PDFDict ? d0.lookup(N("D")) : d0; // (§12.3.2.3: a destination may be a dictionary holding it)
    if (dd instanceof PDFArray) { const pg = dd.lookup(0); return pg instanceof PDFDict && s.pages.has(pg); }
    const explicit = dd === undefined ? null : s.named(dd);
    if (!explicit) return false;
    act.set(N("D"), explicit);
    return true;
  }
  return true; // (URI, Named, Launch, GoToR, … name nothing of the form's)
}
/** (pinOwnForm, round 29) A file's own action, in place: an entry of a reset's, a submit's or a hide's list that is a
 *  field or annotation the file no longer has (one that went with its page: deleted, or nothing there) taken out, so
 *  nothing of a deleted page is kept through it and nothing coming in is ever it. Names written as words stay (the
 *  file holds them: pinOwnForm). False when a list that named some now names none (it would act on nothing); a list
 *  of every field but some left naming none is every field. */
function ownOnly(act: PDFDict, s: Scope): boolean {
  const type = act.get(N("S")), key = type === N("Hide") ? N("T") : type === N("ResetForm") || type === N("SubmitForm") ? N("Fields") : null;
  if (!key) return true;
  const raw = act.get(key), list = raw instanceof PDFRef ? s.ctx.lookup(raw) : raw;
  const items = list instanceof PDFArray ? list.asArray() : raw === undefined ? [] : [raw];
  const live = (v: PDFObject) => { const d = v instanceof PDFRef ? s.ctx.lookup(v) : v; return d instanceof PDFString || d instanceof PDFHexString || (d instanceof PDFDict && (s.tree.owned.has(d) || !!s.held?.has(d))); };
  const kept = items.filter(live);
  if (kept.length === items.length) return true;
  if (!kept.length && key === N("Fields") && (flagsOf(act) & 1) === 1) { act.delete(N("Fields")); act.set(N("Flags"), PDFNumber.of(flagsOf(act) & ~1)); return true; }
  if (!kept.length) return false;
  act.set(key, key === N("T") && kept.length === 1 ? kept[0] : s.ctx.obj(kept));
  return true;
}
/** (A copy, form or not: round 28) Every destination the copy's links, widgets and pages hold, made to point at the
 *  copy's own page: a copied link or action still points at the source's page (copied as a page of its own, in no page
 *  tree), and a named destination at a name the combined file doesn't have. Each is read beside the source's own, in
 *  the same place: its page found among the copy's pages by the source page it is, a named one made an explicit one.
 *  One whose page isn't in this copy is left as it is, for what follows to take out: a go-to by followAction, alone,
 *  the rest of its chain staying (round 29: one link that opens a web page, then goes to page 2, still opens the web
 *  page when page 2 didn't come), and a link left with nothing to do by `dropDeadLinks`. */
export function pinDests(ctx: PDFContext, src: PDFDocument, srcPages: number[], pages: { node: PDFDict; ref: PDFRef }[]) {
  const sp = src.getPages(), seen = new Set<PDFDict>();
  const at = (o: PDFObject | undefined, c: PDFContext) => (o instanceof PDFRef ? c.lookup(o) : o);
  /** The destination `b` (a copy of the source's `a`) made to point at the copy's page, when that page is here. */
  const dest = (a: PDFObject | undefined, b: PDFObject | undefined, put: (x: PDFObject) => void) => {
    const xa = explicitDest(src, a);
    if (!xa) return;
    const k = sp.findIndex((p) => p.node === at(xa.get(0), src.context)), j = k < 0 ? -1 : srcPages.indexOf(k);
    if (j < 0 || !pages[j]) return;
    const xb = at(b, ctx), arr = xb instanceof PDFDict ? at(xb.get(N("D")), ctx) : xb;
    if (arr instanceof PDFArray && arr.size() === xa.size()) arr.set(0, pages[j].ref);
    else put(ctx.obj([pages[j].ref, ...xa.asArray().slice(1).map((x) => at(x, src.context)).filter((x): x is PDFObject => x instanceof PDFName || x instanceof PDFNumber || x === PDFNull)]));
  };
  /** An action chain: each GoTo's destination pinned. */
  const act = (so: PDFObject | undefined, co: PDFObject | undefined, depth: number) => {
    const a = at(so, src.context), b = at(co, ctx);
    if (a instanceof PDFArray && b instanceof PDFArray) { for (let i = 0; i < Math.min(a.size(), b.size()); i++) act(a.get(i), b.get(i), depth + 1); return; }
    if (!(a instanceof PDFDict) || !(b instanceof PDFDict) || seen.has(b) || depth > 60) return;
    seen.add(b);
    if (a.get(N("S")) === N("GoTo")) dest(a.get(N("D")), b.get(N("D")), (x) => b.set(N("D"), x));
    act(a.get(N("Next")), b.get(N("Next")), depth + 1);
  };
  const holder = (a: PDFDict | undefined, b: PDFDict | undefined, depth: number) => {
    if (!a || !b || depth > 60) return;
    act(a.get(N("A")), b.get(N("A")), 0);
    if (a.has(N("Dest"))) dest(a.get(N("Dest")), b.get(N("Dest")), (x) => b.set(N("Dest"), x));
    const aa = a.lookupMaybe(N("AA"), PDFDict), ab = b.lookupMaybe(N("AA"), PDFDict);
    if (aa && ab) for (const [k, v] of aa.entries()) act(v, ab.get(k), 0);
    holder(a.lookupMaybe(N("Parent"), PDFDict), b.lookupMaybe(N("Parent"), PDFDict), depth + 1);
  };
  srcPages.forEach((k, j) => {
    const a = sp[k]?.node, b = pages[j]?.node;
    if (!a || !b) return;
    holder(a, b, 0);
    const an = a.lookupMaybe(N("Annots"), PDFArray), bn = b.lookupMaybe(N("Annots"), PDFArray);
    for (let i = 0; an && bn && i < Math.min(an.size(), bn.size()); i++) holder(an.lookupMaybe(i, PDFDict), bn.lookupMaybe(i, PDFDict), 0);
  });
}
/** (After a copy's actions are followed: round 29) Each link on the copy's pages left with nothing to do goes. Its
 *  /Dest is read first: a named one through the source (`named`), made an explicit one to the copy's page, and one
 *  that goes to no page of this copy taken off. Then the one rule (outline.ts actsAtAll, round 32): a link that did
 *  something (`did`: read before its actions were followed) and does nothing now (no /A, no /Dest, no /AA trigger with
 *  an action) goes; one with something left (an /AA /E opening a web page too) stays, and one that never did anything
 *  is left as it was. */
export function dropDeadLinks(ctx: PDFContext, pages: PDFDict[], did: Set<PDFDict>, named: (d: PDFObject) => PDFArray | null) {
  const here = new Set(pages);
  for (const p of pages) {
    const an = p.lookupMaybe(N("Annots"), PDFArray);
    for (let i = an ? an.size() - 1 : -1; i >= 0; i--) {
      const l = an!.lookupMaybe(i, PDFDict);
      if (!l || l.get(N("Subtype")) !== N("Link")) continue;
      if (l.has(N("Dest"))) {
        let d: PDFObject | undefined = l.get(N("Dest"));
        if (d instanceof PDFRef) d = ctx.lookup(d);
        if (d instanceof PDFName || d instanceof PDFString || d instanceof PDFHexString) { const x = named(d); if (x) { l.set(N("Dest"), x); d = x; } else d = undefined; }
        if (!(d instanceof PDFArray && here.has(d.lookup(0) as PDFDict))) l.delete(N("Dest"));
      }
      if (did.has(l) && !actsAtAll(ctx, l)) an!.remove(i);
    }
  }
}
/** (Insert from another PDF, and Delete pages: round 29) The file's own actions made to name only its own fields,
 *  wherever they are: its fields' and widgets' actions, its pages' (§12.6.3: /O, /C) and its links' and other
 *  annotations', the document's /OpenAction and /AA. Read from the pages that stay (`keep`), after the fields that
 *  went with deleted pages are gone and before another file's pages go in (rounds 28, 29). An entry naming a field or
 *  annotation it no longer has is taken out (`ownOnly`), and with `pin` (pages coming in) its ResetForm and SubmitForm
 *  actions that act on every field, or every field but some, name its own fields, so its Clear all goes on clearing
 *  its own form; one that then acts on none of them (a file with no fields, a list leaving none) goes (its /Next chain
 *  stays), never left to act on fields coming in. Returns the names its actions' lists hold as words that are no field
 *  of it (a deleted one's too), each by its full name: a field coming in that would bring one, as itself or under it,
 *  takes another name. */
export function pinOwnForm(doc: PDFDocument, opts: { keep?: PDFDict[]; pin?: boolean } = {}): Set<string> {
  const ctx = doc.context, top = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("Fields"), PDFArray);
  const tree = formTree(ctx, top?.asArray() ?? []), seen = new Map<PDFDict, PDFObject | null>(), pages = opts.keep ?? doc.getPages().map((p) => p.node as PDFDict);
  const annots = pages.flatMap((p) => { const a = p.lookupMaybe(N("Annots"), PDFArray); return (a?.asArray() ?? []).map((x) => (x instanceof PDFRef ? ctx.lookup(x) : x)).filter((x): x is PDFDict => x instanceof PDFDict && !tree.owned.has(x)); });
  // (round 29) its own standard calculations read only fields it has (a field that went with its page reads as nothing,
  // as a copy's does: round 25), so a field coming in by that name is never added up; one naming only its own is left
  const ownCalc = (js: string) => { let gone = false; const next = remapCalc(js, (n) => (tree.byName.has(n) ? n : ((gone = true), null))); return gone ? next : null; };
  const s: Scope = { ctx, map: (n) => (tree.byName.has(n) ? n : null), tree, pages: new Set(pages), named: () => null, calc: ownCalc, only: opts.pin === false ? "drop" : "pin", held: new Set(annots) };
  const pin = (d: PDFDict, key: PDFName, trigger: string | null = null) => { const r = followAction(d.get(key), s, trigger, seen); if (r) d.set(key, r); else d.delete(key); };
  const did = new Set(annots.filter((d) => actsAtAll(ctx, d))); // (round 32: what each did, before)
  for (const d of [...tree.owned, ...pages, ...annots]) {
    if (d.has(N("A"))) pin(d, N("A"));
    const aa = d.lookupMaybe(N("AA"), PDFDict);
    if (aa) for (const [k] of [...aa.entries()]) pin(aa, k, k.decodeText());
  }
  // (round 31) a link of its own left with nothing to do goes, as a copy's does (round 32: by the one rule, actsAtAll,
  // so a link whose /A went but whose /AA still opens a web page stays)
  const dead = new Set(annots.filter((d) => d.get(N("Subtype")) === N("Link") && did.has(d) && !actsAtAll(ctx, d)));
  if (dead.size) for (const p of pages) { const an = p.lookupMaybe(N("Annots"), PDFArray); for (let i = an ? an.size() - 1 : -1; i >= 0; i--) if (dead.has(an!.lookup(i) as PDFDict)) an!.remove(i); }
  // (round 29) the calculation order names only fields it has
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict), co = form?.lookupMaybe(N("CO"), PDFArray);
  if (co) { const left = co.asArray().filter((v) => { const d = v instanceof PDFRef ? ctx.lookup(v) : v; return d instanceof PDFDict && tree.owned.has(d); }); if (left.length !== co.size()) form!.set(N("CO"), ctx.obj(left)); }
  const open = doc.catalog.get(N("OpenAction"));
  if ((open instanceof PDFRef ? ctx.lookup(open) : open) instanceof PDFDict) pin(doc.catalog, N("OpenAction"));
  const aa = doc.catalog.lookupMaybe(N("AA"), PDFDict);
  if (aa) for (const [k] of [...aa.entries()]) pin(aa, k);
  const named = new Set<string>();
  for (const [o] of seen) { const type = o.get(N("S")), list = type === N("Hide") ? o.lookup(N("T")) : o.lookup(N("Fields")); for (const v of list instanceof PDFArray ? list.asArray() : list ? [list] : []) { const x = v instanceof PDFRef ? ctx.lookup(v) : v; if (x instanceof PDFString || x instanceof PDFHexString) named.add(x.decodeText()); } }
  return new Set([...named].filter((x) => x && !tree.byName.has(x)));
}
/** How many scripts of its own a file holds (round 28): every JavaScript action of its fields and widgets but the
 *  standard helpers a form's own calculations, formats, keystrokes and validations are made with (formcalc.ts), and
 *  every one its annotations, pages, bookmarks and catalog hold (/A, /AA, /OpenAction, each /Next chain), and its
 *  document-level scripts. Counted, never read for what they do. */
export function customScripts(doc: PDFDocument, opts: { bookmarks?: boolean } = {}): number {
  const ctx = doc.context, seen = new Set<PDFDict>();
  let n = 0;
  const walk = (o: PDFObject | undefined, trigger: string | null, depth: number) => {
    const a = o instanceof PDFRef ? ctx.lookup(o) : o;
    if (a instanceof PDFArray) { for (const x of a.asArray()) walk(x, null, depth + 1); return; }
    if (!(a instanceof PDFDict) || seen.has(a) || depth > 60) return;
    seen.add(a);
    if (a.get(N("S")) === N("JavaScript")) {
      const js = scriptOf(a), std = trigger && ["K", "F", "V", "C"].includes(trigger) ? readActions({ [trigger]: js }) : null;
      if (js.trim() && !(std && !std.scripted.length)) n++;
    }
    walk(a.get(N("Next")), null, depth + 1);
  };
  const holder = (d: PDFDict | undefined) => {
    if (!d) return;
    walk(d.get(N("A")), null, 0);
    const aa = d.lookupMaybe(N("AA"), PDFDict);
    if (aa) for (const [k, v] of aa.entries()) walk(v, k.decodeText(), 0);
  };
  const top = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("Fields"), PDFArray);
  for (const d of formTree(ctx, top?.asArray() ?? []).owned) holder(d);
  for (const p of doc.getPages()) {
    holder(p.node as PDFDict);
    const an = p.node.lookupMaybe(N("Annots"), PDFArray);
    for (let i = 0; an && i < an.size(); i++) holder(an.lookupMaybe(i, PDFDict));
  }
  walk(doc.catalog.get(N("OpenAction")), null, 0);
  holder(doc.catalog);
  // its bookmarks' when they come too (Combine brings them, scripts and all: combine.ts bookmarkAction; Insert doesn't)
  const marks = new Set<PDFDict>(), mark = (d: PDFDict | undefined, depth: number) => { for (let it = d; it && !marks.has(it) && depth < 30 && marks.size < 20_000; it = it.lookupMaybe(N("Next"), PDFDict)) { marks.add(it); walk(it.get(N("A")), null, 0); mark(it.lookupMaybe(N("First"), PDFDict), depth + 1); } };
  if (opts.bookmarks !== false) mark(doc.catalog.lookupMaybe(N("Outlines"), PDFDict)?.lookupMaybe(N("First"), PDFDict), 0);
  return n + docScripts(doc).filter((d) => d.js.trim()).length;
}
