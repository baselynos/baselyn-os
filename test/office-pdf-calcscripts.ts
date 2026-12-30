// The calculation scripts in a PDF form, read and run the way a reader runs them (review round 25): every name a
// standard calculation reads must be a field of the file, and each script must run with getField giving null for a
// name that's no field (as Acrobat and pdf.js give it), and give the number the file holds for its field. Round 26:
// every action and script a form holds (every trigger, /Next chains, the document's own scripts), what each action
// names, and every script run.
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFString, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { docScripts, scriptOf } from "../src/office/pdf/follow.ts";
import { readActions, toNumber } from "../src/office/pdf/formcalc.ts";
import { calcInputs, scanForm } from "../src/office/pdf/form.ts";
import { explicitDest } from "../src/office/pdf/outline.ts";

const N = (s: string) => PDFName.of(s);
/** Every calculation script in a file, by its field's name. */
export function calcScripts(doc: PDFDocument): { name: string; js: string }[] {
  const out: { name: string; js: string }[] = [];
  for (const n of scanForm(doc).nodes.values()) { const c = n.dict.lookupMaybe(N("AA"), PDFDict)?.lookup(N("C")); const j = c instanceof PDFDict ? c.lookup(N("JS")) : undefined; if (j instanceof PDFString || j instanceof PDFHexString) out.push({ name: n.name, js: j.decodeText() }); }
  return out;
}
/** (round 25) The names calculations read that are no field of the file (a parent's name counts: it's a field too). */
export function namesMissing(doc: PDFDocument): string[] {
  const names = [...scanForm(doc).nodes.keys()], is = (n: string) => names.includes(n) || names.some((x) => x.startsWith(n + "."));
  return calcScripts(doc).flatMap(({ name, js }) => { const c = readActions({ C: js }).calc; return !c ? [`${name}: not a standard calculation any more`] : calcInputs(c).filter((n) => !is(n)).map((n) => `${name} reads ${n}`); });
}
/** (round 25) Each calculation script run the way a reader runs it: getField gives null for a name that's no field (so
 *  reading .value of it throws, as in Acrobat and pdf.js), AFSimple_Calculate reads every field it names; each must
 *  run, and give the number the file holds for its field. */
export function runCalcs(doc: PDFDocument): string[] {
  const nodes = scanForm(doc).nodes, value = (n: string) => String(nodes.get(n)?.field.value ?? ""), bad: string[] = [];
  const getField = (n: string) => (nodes.has(n) ? { value: value(n) } : null);
  const AFMakeNumber = (v: unknown) => { const x = toNumber(String(v)); return Number.isFinite(x) ? x : 0; };
  const AFSimple_Calculate = (op: string, list: string[]) => { const xs = list.map((n) => { const f = getField(n); if (!f) throw new TypeError(`getField("${n}") is null`); return AFMakeNumber(f.value); }); return !xs.length ? 0 : op === "SUM" ? xs.reduce((a, b) => a + b, 0) : op === "PRD" ? xs.reduce((a, b) => a * b, 1) : op === "AVG" ? xs.reduce((a, b) => a + b, 0) / xs.length : op === "MIN" ? Math.min(...xs) : Math.max(...xs); };
  for (const { name, js } of calcScripts(doc)) {
    const event = { value: "" as unknown };
    try {
      const simple = js.match(/^AFSimple_Calculate\(([\s\S]*)\);$/);
      if (simple) event.value = runInNewContext(`AFSimple_Calculate(${simple[1]})`, { AFSimple_Calculate, getField });
      else runInNewContext(js, { event, getField, AFMakeNumber });
    } catch (e) { bad.push(`${name}: ${String((e as Error)?.message ?? e)}`); continue; }
    if (Math.abs(Number(event.value) - toNumber(value(name))) > 1e-9) bad.push(`${name}: the script gives ${event.value}, the file holds ${value(name)}`);
  }
  return bad;
}

// ── Round 26: every action and script a form holds ─────────

/** Every field of a file, push buttons too (scanForm leaves those out): its full name, its dictionary, its widgets and
 *  the page each is on. */
export function formTree(doc: PDFDocument): { name: string; dict: PDFDict; widgets: { dict: PDFDict; page: number }[] }[] {
  const ctx = doc.context, out: { name: string; dict: PDFDict; widgets: { dict: PDFDict; page: number }[] }[] = [], pageOf = new Map<PDFDict, number>();
  doc.getPages().forEach((p, i) => { const a = p.node.lookupMaybe(N("Annots"), PDFArray); for (let k = 0; a && k < a.size(); k++) { const d = a.lookup(k); if (d instanceof PDFDict) pageOf.set(d, i); } });
  const seen = new Set<PDFDict>();
  const walk = (o: PDFObject, parent: string, depth: number) => {
    const d = o instanceof PDFRef ? ctx.lookup(o) : o;
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 60) return;
    seen.add(d);
    const t = d.lookup(N("T")), nm = t instanceof PDFString || t instanceof PDFHexString ? t.decodeText() : "", full = nm ? (parent ? `${parent}.${nm}` : nm) : parent;
    const kids = (d.lookupMaybe(N("Kids"), PDFArray)?.asArray() ?? []).map((k) => (k instanceof PDFRef ? ctx.lookup(k) : k)).filter((k): k is PDFDict => k instanceof PDFDict);
    const named = kids.filter((k) => k.has(N("T")));
    if (!named.length) out.push({ name: full, dict: d, widgets: (kids.length ? kids : [d]).map((w) => ({ dict: w, page: pageOf.get(w) ?? -1 })) });
    for (const k of named) walk(k, full, depth + 1);
  };
  doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("Fields"), PDFArray)?.asArray().forEach((f) => walk(f, "", 0));
  return out;
}
/** An action somewhere in a file: who holds it (a field's name, or "page N"), the page it's on, its trigger. */
export type Held = { holder: string; page: number; trigger: string | null; act: PDFDict };
/** Every action of every field and widget, of every page and of its other annotations, each of a /Next chain too. */
export function allActions(doc: PDFDocument): Held[] {
  const ctx = doc.context, out: Held[] = [], seen = new Set<PDFDict>();
  const take = (o: PDFObject | undefined, holder: string, page: number, trigger: string | null, depth = 0) => {
    const a = o instanceof PDFRef ? ctx.lookup(o) : o;
    if (a instanceof PDFArray) { for (const x of a.asArray()) take(x, holder, page, trigger, depth + 1); return; }
    if (!(a instanceof PDFDict) || depth > 40) return;
    out.push({ holder, page, trigger, act: a });
    take(a.get(N("Next")), holder, page, null, depth + 1);
  };
  const from = (d: PDFDict, holder: string, page: number) => {
    if (seen.has(d)) return;
    seen.add(d);
    take(d.get(N("A")), holder, page, null);
    const aa = d.lookupMaybe(N("AA"), PDFDict);
    if (aa) for (const [k, v] of aa.entries()) take(v, holder, page, k.decodeText());
  };
  for (const f of formTree(doc)) { from(f.dict, f.name, f.widgets[0]?.page ?? -1); for (const w of f.widgets) from(w.dict, f.name, w.page); }
  doc.getPages().forEach((p, i) => from(p.node, `page ${i + 1}`, i));
  // (round 28) a page's links and other annotations: each by its /Contents, else its place
  doc.getPages().forEach((p, i) => { const a = p.node.lookupMaybe(N("Annots"), PDFArray); for (let k = 0; a && k < a.size(); k++) { const d = a.lookupMaybe(k, PDFDict); const c = d?.lookup(N("Contents")); if (d) from(d, `page ${i + 1} ${c instanceof PDFString || c instanceof PDFHexString ? c.decodeText() : `annotation ${k + 1}`}`, i); } });
  return out;
}
/** The fields (their names) an action names: a ResetForm's, SubmitForm's or Hide's list, each entry read as the file
 *  holds it (a name, or a field or widget dictionary); null for an entry that's no field of the file. */
export function actionTargets(doc: PDFDocument, act: PDFDict): (string | null)[] | "all" | null {
  const ctx = doc.context, tree = formTree(doc), type = act.get(N("S"));
  const list = type === N("Hide") ? act.get(N("T")) : type === N("ResetForm") || type === N("SubmitForm") ? act.get(N("Fields")) : undefined;
  if (type !== N("Hide") && type !== N("ResetForm") && type !== N("SubmitForm")) return null;
  if (list === undefined) return "all";
  const items = (() => { const d = list instanceof PDFRef ? ctx.lookup(list) : list; return d instanceof PDFArray ? d.asArray() : [list]; })();
  return items.map((v) => {
    const d = v instanceof PDFRef ? ctx.lookup(v) : v;
    if (d instanceof PDFString || d instanceof PDFHexString) { const nm = d.decodeText(); return tree.some((f) => f.name === nm || f.name.startsWith(nm + ".")) ? nm : null; }
    if (d instanceof PDFDict) for (const f of tree) { if (f.dict === d || f.widgets.some((w) => w.dict === d)) return f.name; let p = f.dict.lookup(N("Parent")); while (p instanceof PDFDict) { if (p === d) return f.name; p = p.lookup(N("Parent")); } }
    return null;
  });
}
/** What a field's widgets' pages are. */
export const pagesOf = (doc: PDFDocument, name: string) => formTree(doc).filter((f) => f.name === name || f.name.startsWith(name + ".")).flatMap((f) => f.widgets.map((w) => w.page));
/** Every problem with what the actions name: a field that isn't one (but in a list `asItWas` says the file had as it
 *  is), a page that isn't in the file. */
export function actionProblems(doc: PDFDocument, asItWas?: (h: Held) => boolean): string[] {
  const out: string[] = [], pages = new Set(doc.getPages().map((p) => p.node));
  for (const h of allActions(doc)) {
    const t = actionTargets(doc, h.act);
    if (Array.isArray(t) && !asItWas?.(h)) t.forEach((x, i) => { if (x === null) out.push(`${h.holder}: its ${h.act.get(N("S"))} names entry ${i + 1}, which is no field of the file`); });
    if (h.act.get(N("S")) === N("GoTo")) {
      const d = explicitDest(doc, h.act.get(N("D"))); // (a named destination, by a name or a string: the file's own)
      if (!d || !pages.has(d.lookup(0) as PDFDict)) out.push(`${h.holder}: its GoTo goes to no page of the file`);
    }
  }
  return out;
}
/** Every script run the way a reader runs it (node's vm): the document's own scripts first, then each action's, with
 *  getField giving null for a name that's no field of the file (so reading it stops the script, as in Acrobat and
 *  pdf.js), resetForm and submitForm refusing a name that's no field, and the AF helpers standing in. What each
 *  calculation gave (`values`), and every script that didn't run (`errors`). */
export function runScripts(doc: PDFDocument): { errors: string[]; values: Map<string, unknown> } {
  const nodes = scanForm(doc).nodes, all = formTree(doc).map((f) => f.name), errors: string[] = [], values = new Map<string, unknown>();
  const exists = (n: unknown) => typeof n === "string" && all.some((k) => k === n || k.startsWith(n + "."));
  const stub = (name: string) => { const v = nodes.get(name)?.field.value; const s = Array.isArray(v) ? v.join(",") : String(v ?? ""); return { name, value: s, valueAsString: s, display: 0, readonly: false, hidden: false, setFocus() {}, setAction() {}, isBoxChecked: () => false, checkThisBox() {} }; };
  const names = (l: unknown) => (Array.isArray(l) ? l : l === undefined || l === null ? [] : [l]);
  const AFMakeNumber = (v: unknown) => { const x = toNumber(String(v)); return Number.isFinite(x) ? x : 0; };
  const g: Record<string, unknown> = {
    getField: (n: unknown) => (exists(n) ? stub(n as string) : null),
    resetForm: (l: unknown) => { for (const n of names(l)) if (!exists(n)) throw new Error(`resetForm names ${n}, no field of the file`); },
    submitForm: (o: unknown) => { const l = o && typeof o === "object" ? (o as { aFields?: unknown }).aFields : undefined; for (const n of names(l)) if (!exists(n)) throw new Error(`submitForm names ${n}, no field of the file`); },
    print() {}, calculateNow() {}, display: { visible: 0, hidden: 1, noPrint: 2, noView: 3 }, app: { alert() {}, beep() {} }, util: { printf: () => "" }, color: {}, console: { println() {} },
    AFNumber_Format() {}, AFNumber_Keystroke() {}, AFPercent_Format() {}, AFPercent_Keystroke() {}, AFDate_FormatEx() {}, AFDate_KeystrokeEx() {}, AFTime_FormatEx() {}, AFSpecial_Format() {}, AFSpecial_Keystroke() {}, AFRange_Validate() {},
    AFMakeNumber,
    AFSimple_Calculate: (op: string, list: unknown[]) => { const xs = names(list).map((n) => { if (!exists(n)) throw new TypeError(`getField("${n}") is null`); return AFMakeNumber(stub(n as string).value); }); (g.event as { value: unknown }).value = !xs.length ? 0 : op === "SUM" ? xs.reduce((a, b) => a + b, 0) : op === "PRD" ? xs.reduce((a, b) => a * b, 1) : op === "AVG" ? xs.reduce((a, b) => a + b, 0) / xs.length : op === "MIN" ? Math.min(...xs) : Math.max(...xs); },
    event: {},
  };
  const ctx = createContext(g);
  for (const d of docScripts(doc)) { try { runInContext(d.js, ctx); } catch (e) { errors.push(`document script ${d.key}: ${(e as Error)?.message ?? e}`); } }
  for (const h of allActions(doc)) {
    if (h.act.get(N("S")) !== N("JavaScript")) continue;
    g.event = { value: stub(h.holder).value, target: stub(h.holder), rc: true, change: "", willCommit: true, name: h.trigger };
    try { runInContext(scriptOf(h.act), ctx); if (h.trigger === "C") values.set(h.holder, (g.event as { value: unknown }).value); }
    catch (e) { errors.push(`${h.holder} ${h.trigger ?? "action"}: ${(e as Error)?.message ?? e}`); }
  }
  return { errors, values };
}
