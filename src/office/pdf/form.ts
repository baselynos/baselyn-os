// Interactive forms (AcroForm): reading every field, setting values, and drawing each widget's appearance so the value
// shows in every reader without NeedAppearances. No DOM. Built from ISO 32000-1 §12.7 (interactive forms: field
// dictionaries §12.7.3.1, flags, variable text §12.7.3.3, button fields §12.7.4.2 incl. NoToggleToOff and
// RadiosInUnison, text fields §12.7.4.3 incl. MaxLen and comb, choice fields §12.7.4.4, calculation order §12.7.5.3),
// §12.5.5 (appearance streams and the form matrix), §12.5.6.19 (widgets, /MK), §12.6.3 (trigger events), and
// formcalc.ts for the scripts' built-in helpers.
// Rules it keeps:
//  - A check box or radio button is set to a state its widget has an appearance for (a key of its /AP /N), per
//    widget, with /V and every /AS agreeing. A widget with no appearances gets drawn ones first.
//  - Text and choice widgets get an appearance drawn in the field's own font (its /DA, found in the form's /DR), size
//    ("auto" fitted the way readers fit it), colour and alignment; comb and multi-line are laid out. A character the
//    field's font can't write falls back to Helvetica; one Helvetica can't write either is drawn as a picture of the
//    words by the platform's own fonts when there's a painter (the browser: round 17), else that widget is left to the
//    reader (NeedAppearances) with no appearance at all (never one that shows an old value), and says so.
//  - Calculated fields are worked out after every change, in the form's calculation order; /V keeps the plain value and
//    the appearance shows it formatted, as a reader does.
import { PDFArray, PDFBool, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFStream, PDFString, type PDFContext, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import { daFont, fmt, formContent, hexOf, isDict, isName, latin1, lineDrop, parseContent, placed, readFont, resourcesOf, sameLine, stdWidth, streamBytes, fromLatin1, walk, type Font, type Inherited, type Placed } from "./content.ts";
import { calcInputs, calcText, formatValue, readActions, recalc, type Calc, type Format, type Range } from "./formcalc.ts";
import { intake, lookAs, shownOf, type Look as FieldLook } from "./formview.ts";
import { canEncode, type FieldValue, type Mat, type Rect } from "./model.ts";
import { lockedBy, permits } from "./mdp.ts";
import { hasXfa, removeXfa, syncXfa, xfaValue } from "./xfa.ts";
import type { TextPainter } from "./markup.ts";
import { cutRule } from "./prune.ts";

const N = (s: string) => PDFName.of(s);
export const MULTILINE_SIZE = 11;
export type FieldType = "text" | "checkbox" | "radio" | "dropdown" | "list" | "signature";
/** A widget: `index`, its place among all its field's widgets (hidden ones too: round 19, a button's choice is its
 *  widget, never its state name, which two may share); `export`, a button's export value (its /Opt entry, else its
 *  state: what a calculation reads, as AFSimple_Calculate reads the field's value). */
export type FormWidget = { page: number; rect: Rect; on?: string; label?: string; order: number; index?: number; export?: string };
export type FormField = {
  name: string; type: FieldType; value: FieldValue; readOnly: boolean; required: boolean;
  options?: string[];   // what each choice stores (choice fields); radio: the states, one per widget
  labels?: string[];    // what each choice shows, when it differs
  multiline?: boolean; maxLength?: number; comb?: boolean; password?: boolean; editable?: boolean; multi?: boolean;
  dateFormat?: string; fontSize?: number; align?: number; signed?: boolean; rich?: boolean;
  /** (a signed file, mdp.ts) why it can't change: a signature locked it ("locked when … signed") */
  locked?: string;
  tooltip?: string; noToggleOff?: boolean; unison?: boolean;
  /** a radio group: the widget that's on (its index), when one is; AFRange_Validate's bounds */
  picked?: number; range?: Range;
  /** a radio group (round 22): the states two or more of its widgets share, counting every widget (hidden ones, and
   *  ones on pages being deleted): a choice of one of those is its widget ("#<index>"), never the state alone */
  shared?: string[];
  calc?: Calc; format?: Format; keystroke?: Format; scripted?: string[]; calcOrder?: number;
  widgets: FormWidget[]; // page = its number in the opened file; order = its place in the page's tab order
};
export type FormNode = Node;
type Node = { name: string; dict: PDFDict; ref: PDFRef | null; ft: string; ff: number; widgets: { dict: PDFDict; ref: PDFRef | null; page: number; order: number }[]; all: PDFDict[]; field: FormField };

const text = (o: PDFObject | undefined) => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : o instanceof PDFStream ? fromLatin1(streamBytes(o) ?? new Uint8Array()) : "");
const num = (o: PDFObject | undefined) => (o instanceof PDFNumber ? o.asNumber() : undefined);
const nameOf = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : undefined);
const FF = { readOnly: 1, required: 2, multiline: 1 << 12, password: 1 << 13, noToggleOff: 1 << 14, radio: 1 << 15, push: 1 << 16, combo: 1 << 17, edit: 1 << 18, multi: 1 << 21, comb: 1 << 24, rich: 1 << 25, unison: 1 << 25 };
/** A widget's states (the keys of /AP /N other than Off). */
const states = (w: PDFDict) => { const n = w.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")); return n instanceof PDFDict ? n.keys().map((k) => k.decodeText()).filter((k) => k !== "Off") : []; };
/** A button widget's on state: its own, or, when it has no appearances yet, Choice1, Choice2… by its place among all
 *  the field's widgets, hidden ones too (round 18: one numbering for scanning, drawing, an agent's choices and a fill;
 *  it was over the visible ones when drawing, so a hidden first button made Choice2 the third). */
const widgetState = (all: PDFDict[], w: PDFDict) => states(w)[0] ?? `Choice${all.indexOf(w) + 1}`;
function jsOf(ctx: PDFContext, d: PDFDict, key: string): string {
  const aa = d.lookupMaybe(N("AA"), PDFDict), a = aa?.lookup(N(key));
  return a instanceof PDFDict && a.get(N("S")) === N("JavaScript") ? text(a.lookup(N("JS"))) : "";
}

/** Every field in the form, terminal fields only, with their widgets in tab order. */
export function scanForm(doc: PDFDocument): { fields: FormField[]; nodes: Map<string, Node> } {
  const ctx = doc.context, form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict), nodes = new Map<string, Node>();
  const top = form?.lookupMaybe(N("Fields"), PDFArray);
  if (!form || !top) return { fields: [], nodes };
  // where each widget sits: its page, and its place in that page's annotations (the tab order, §12.5.1 /Tabs)
  const pageOf = new Map<PDFDict, { page: number; order: number }>(), leafIndex = new Map<PDFDict, number>();
  doc.getPages().forEach((p, i) => {
    leafIndex.set(p.node, i);
    const a = p.node.Annots(), tabs = nameOf(p.node.lookup(N("Tabs")));
    const list: { d: PDFDict; k: number; r: Rect }[] = [];
    for (let k = 0; a && k < a.size(); k++) { const d = a.lookup(k); if (d instanceof PDFDict) list.push({ d, k, r: rectOf(d) ?? [0, 0, 0, 0] }); }
    if (tabs === "R" || tabs === "C") list.sort((x, y) => (tabs === "R" ? y.r[1] + y.r[3] - (x.r[1] + x.r[3]) || x.r[0] - y.r[0] : x.r[0] - y.r[0] || y.r[1] + y.r[3] - (x.r[1] + x.r[3])));
    list.forEach((e, order) => pageOf.set(e.d, { page: i, order }));
  });
  const co = (form.lookupMaybe(N("CO"), PDFArray)?.asArray() ?? []).map((r) => (r instanceof PDFRef ? ctx.lookup(r) : r));
  const da0 = text(form.lookup(N("DA")));
  const seen = new Set<PDFDict>();
  const walkField = (ref: PDFObject, parent: string, inh: { ft?: string; ff?: number; v?: PDFObject; da?: string; q?: number; maxLen?: number; opt?: PDFArray; tu?: string }, depth: number) => {
    const d = ref instanceof PDFRef ? ctx.lookup(ref) : ref;
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 40) return;
    seen.add(d);
    const t = text(d.lookup(N("T"))), name = parent ? (t ? `${parent}.${t}` : parent) : t;
    const here = {
      ft: nameOf(d.lookup(N("FT"))) ?? inh.ft, ff: num(d.lookup(N("Ff"))) ?? inh.ff, v: d.lookup(N("V")) ?? inh.v, da: text(d.lookup(N("DA"))) || inh.da,
      q: num(d.lookup(N("Q"))) ?? inh.q, maxLen: num(d.lookup(N("MaxLen"))) ?? inh.maxLen, opt: d.lookupMaybe(N("Opt"), PDFArray) ?? inh.opt, tu: text(d.lookup(N("TU"))) || inh.tu,
    };
    const kids = d.lookupMaybe(N("Kids"), PDFArray)?.asArray() ?? [];
    const isWidget = (o: PDFObject) => { const k = o instanceof PDFRef ? ctx.lookup(o) : o; return k instanceof PDFDict && k.get(N("Subtype")) === N("Widget") && !k.has(N("T")); };
    const fieldKids = kids.filter((k) => !isWidget(k));
    if (fieldKids.length) { for (const k of fieldKids) walkField(k, name, here, depth + 1); if (kids.every((k) => !isWidget(k))) return; }
    const wdicts = (kids.length ? kids.filter(isWidget) : d.get(N("Subtype")) === N("Widget") ? [ref] : []).map((k) => ({ dict: (k instanceof PDFRef ? ctx.lookup(k) : k) as PDFDict, ref: k instanceof PDFRef ? k : null }));
    if (!here.ft || !name || nodes.has(name)) return;
    const ff = here.ff ?? 0, ft = here.ft;
    if (ft === "Btn" && ff & FF.push) return; // a push button holds no value
    const widgets = wdicts.map((w) => {
      const at = pageOf.get(w.dict) ?? (() => { const p = w.dict.lookup(N("P")); const i = p instanceof PDFDict ? leafIndex.get(p) : undefined; return i === undefined ? undefined : { page: i, order: 9999 }; })();
      const flags = num(w.dict.lookup(N("F"))) ?? 0;
      return { ...w, page: at && !(flags & 2) && !(flags & 32) ? at.page : -1, order: at?.order ?? 9999 };
    });
    const visible = widgets.filter((w) => w.page >= 0 && (rectOf(w.dict)?.[2] ?? 0) > 0 && (rectOf(w.dict)?.[3] ?? 0) > 0);
    const base = { name, readOnly: !!(ff & FF.readOnly), required: !!(ff & FF.required), tooltip: here.tu || undefined };
    const acts = readActions({ C: jsOf(ctx, d, "C"), F: jsOf(ctx, d, "F"), K: jsOf(ctx, d, "K"), V: jsOf(ctx, d, "V") });
    const extra = { ...(acts.calc ? { calc: acts.calc } : {}), ...(acts.format ? { format: acts.format } : {}), ...(acts.keystroke ? { keystroke: acts.keystroke } : {}), ...(acts.range ? { range: acts.range } : {}), ...(acts.scripted.length ? { scripted: acts.scripted } : {}), ...(co.includes(d) ? { calcOrder: co.indexOf(d) } : {}) };
    const da = here.da || da0, size = sizeOf(da);
    const fw = (on?: (w: PDFDict, i: number) => Partial<FormWidget>) => visible.map((w, i) => ({ page: w.page, rect: rectOf(w.dict)!, order: w.order, ...(on ? on(w.dict, i) : {}) }));
    let field: FormField;
    if (ft === "Tx") {
      const value = text(here.v), rich = !!(ff & FF.rich) || d.has(N("RV"));
      const dateFormat = acts.format?.kind === "date" ? acts.format.fmt : acts.keystroke?.kind === "date" ? acts.keystroke.fmt : undefined;
      const multiline = !!(ff & FF.multiline), h = visible[0] ? rectOf(visible[0].dict)?.[3] ?? 0 : 0;
      field = { ...base, ...extra, type: "text", value, readOnly: base.readOnly || rich, rich: rich || undefined, multiline, password: !!(ff & FF.password), comb: !!(ff & FF.comb) && here.maxLen !== undefined, maxLength: here.maxLen, align: here.q ?? 0, fontSize: (multiline && size * 2.4 > h ? 0 : size) || undefined, dateFormat, widgets: fw() };
    } else if (ft === "Btn") {
      const v = nameOf(here.v) ?? "", radio = !!(ff & FF.radio), opt = here.opt?.asArray().map((o) => text(o instanceof PDFRef ? ctx.lookup(o) : o));
      // a button with no appearances has no state of its own yet: it's Choice1, Choice2… by its place among the
      // group's widgets, the state ensureButtonAppearances draws it with when it's set (it was "", so it couldn't be)
      const all = wdicts.map((x) => x.dict), stateAt = (w: PDFDict) => widgetState(all, w);
      const at = (w: PDFDict) => all.indexOf(w), exp = (w: PDFDict, st: string) => opt?.[at(w)] || st;
      const onNow = v && v !== "Off" ? wdicts.find((x) => stateAt(x.dict) === v && nameOf(x.dict.lookup(N("AS"))) === v) ?? wdicts.find((x) => stateAt(x.dict) === v) : undefined;
      const every = all.map(stateAt), shared = [...new Set(every.filter((x, i) => every.indexOf(x) !== i))];
      if (radio) field = { ...base, ...extra, type: "radio", value: v === "Off" ? "" : v, noToggleOff: !!(ff & FF.noToggleOff), unison: !!(ff & FF.unison), options: visible.map((w) => stateAt(w.dict)), ...(onNow ? { picked: at(onNow.dict) } : {}), ...(shared.length ? { shared } : {}), widgets: fw((w) => ({ on: stateAt(w), label: opt?.[at(w)] || states(w)[0] || undefined, index: at(w), export: exp(w, stateAt(w)) })) };
      else field = { ...base, ...extra, type: "checkbox", value: !!v && v !== "Off", widgets: fw((w) => ({ on: states(w)[0] ?? "Yes", index: at(w), export: exp(w, states(w)[0] ?? "Yes") })) };
    } else if (ft === "Ch") {
      const opts = (here.opt?.asArray() ?? []).map((o) => { const x = o instanceof PDFRef ? ctx.lookup(o) : o; if (x instanceof PDFArray) return [text(x.lookup(0)), text(x.lookup(1))]; const s = text(x); return [s, s]; });
      const v = here.v instanceof PDFArray ? here.v.asArray().map((x) => text(x instanceof PDFRef ? ctx.lookup(x) : x)) : text(here.v) ? [text(here.v)] : [];
      const combo = !!(ff & FF.combo);
      field = { ...base, ...extra, type: combo ? "dropdown" : "list", value: combo ? v[0] ?? "" : v, options: opts.map((o) => o[0]), labels: opts.map((o) => o[1]), editable: combo && !!(ff & FF.edit), multi: !combo && !!(ff & FF.multi), fontSize: size || undefined, align: here.q ?? 0, widgets: fw() };
    } else if (ft === "Sig") field = { ...base, type: "signature", value: "", signed: !!d.get(N("V")), widgets: fw() };
    else return;
    if (!field.widgets.length && ft !== "Tx" && ft !== "Ch") return;
    field.widgets.sort((a, b) => a.page - b.page || a.order - b.order);
    nodes.set(name, { name, dict: d, ref: ref instanceof PDFRef ? ref : null, ft, ff, widgets: widgets.filter((w) => w.page >= 0), all: wdicts.map((x) => x.dict), field });
  };
  for (const f of top.asArray()) walkField(f, "", {}, 0);
  // (a signed file) what its signatures lock (mdp.ts): a field a signature locked, or every field when it was
  // certified with no changes allowed, is read-only here, saying who locked it
  if ([...nodes.values()].some((n) => n.field.signed)) {
    const p = permits(doc);
    for (const n of nodes.values()) {
      if (n.field.type === "signature" && n.field.signed) continue;
      const lock = p.level === 1 ? `locked when ${p.by} certified this PDF` : (() => { const l = lockedBy(p, n.name); return l ? `locked when ${l.by} signed` : null; })();
      if (lock) n.field = { ...n.field, readOnly: true, locked: lock };
    }
  }
  const fields = [...nodes.values()].map((n) => n.field).filter((f) => f.widgets.length > 0 || f.calc);
  // tab order: by the page and the place of the field's first widget
  fields.sort((a, b) => (a.widgets[0]?.page ?? 1e9) - (b.widgets[0]?.page ?? 1e9) || (a.widgets[0]?.order ?? 0) - (b.widgets[0]?.order ?? 0));
  return { fields, nodes };
}
export const rectOf = (d: PDFDict): Rect | null => { const a = d.lookupMaybe(N("Rect"), PDFArray); if (!a || a.size() < 4) return null; const v = [0, 1, 2, 3].map((k) => num(a.lookup(k)) ?? 0); return [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.abs(v[2] - v[0]), Math.abs(v[3] - v[1])]; };
const sizeOf = (da: string) => daFont(da)?.size ?? 0; // (the /DA read as a content stream: comments, signs, line breaks)

// ── Setting values ───────────────────────────────────────
export type FillResult = { set: string[]; refused: { name: string; why: string }[]; calculated: string[]; warnings: string[]; noAppearance: string[]; xfa: "updated" | "removed" | null };
export { checkValue } from "./formview.ts"; // (round 20: pure, so the editor and the helper panel check with it too)

/** Set field values in the document (fields stay fields), work out calculated fields, and draw the appearances. */
export function fillForm(doc: PDFDocument, values: Record<string, FieldValue>, opts: { strict?: boolean; paint?: TextPainter; iso?: boolean } = {}): FillResult {
  const res: FillResult = { set: [], refused: [], calculated: [], warnings: [], noAppearance: [], xfa: null };
  const { fields, nodes } = scanForm(doc);
  if (!nodes.size) { for (const n of Object.keys(values)) res.refused.push({ name: n, why: "this PDF has no form fields" }); return res; }
  const plan = planFill(new Map([...nodes].map(([k, n]) => [k, n.field])), fields, values, opts);
  res.refused = plan.refused;
  applyPlan(doc, nodes, plan, opts, res);
  if (fields.some((f) => f.scripted?.includes("calculate"))) res.warnings.unshift("Some fields are worked out by scripts the OS doesn't run; their values weren't updated.");
  return res;
}
/** What a fill writes (round 22: worked out apart from writing it, so the editor's display can keep a prepared copy
 *  and write only what changed, by the very rule a save writes by): each value as the field takes it (`intake`), in
 *  the order given, a value the field already holds left alone; then every calculated field worked out from all of
 *  them, in the calculation order (the form's /CO, then the rest, in the form's tab order), and written when that's
 *  not what it holds. `all` is every field as the file has it, `order` the form's fields in tab order (scanForm). */
export type FillPlan = { writes: { name: string; ok: FieldValue; widget?: number }[]; calcs: { name: string; v: string }[]; refused: { name: string; why: string }[] };
export function planFill(all: Map<string, FormField>, order: FormField[], values: Record<string, FieldValue>, opts: { strict?: boolean; iso?: boolean } = {}): FillPlan {
  const plan: FillPlan = { writes: [], calcs: [], refused: [] }, now = new Map<string, FormField>();
  for (const [name, v] of Object.entries(values)) {
    const f = all.get(name);
    if (!f) { plan.refused.push({ name, why: "there's no field by that name" }); continue; }
    // on screen (not strict): a read-only field isn't offered, and one worked out from others is worked out again
    // below whatever was typed in it, as Acrobat does; anything else a field won't take is refused, named (intake:
    // the one rule, formview.ts, that the helper panel's preview checks with too)
    const c = intake(f, v, opts);
    if ("skip" in c) continue;
    if ("why" in c) { plan.refused.push({ name, why: c.why }); continue; }
    if (same(f.value, c.ok) && (f.type !== "radio" || c.widget === undefined || f.unison || c.widget === f.picked)) continue;
    plan.writes.push({ name, ok: c.ok, ...(c.widget !== undefined ? { widget: c.widget } : {}) });
    now.set(name, { ...f, value: c.ok, ...(f.type === "radio" ? { picked: c.ok ? c.widget : undefined } : {}) });
  }
  // calculated fields, in the calculation order (the form's /CO, then the rest)
  const calcs = order.filter((f) => f.calc).sort((a, b) => (a.calcOrder ?? 1e6) - (b.calcOrder ?? 1e6));
  if (calcs.length) {
    const texts: Record<string, string> = Object.fromEntries([...all.values()].map((f) => [f.name, calcText(now.get(f.name) ?? f)])); // (round 19: each field's value as a calculation reads it, a button's export value; round 22: defined, never assigned, so "__proto__" is a name too)
    const out = recalc(calcs.map((f) => ({ name: f.name, calc: f.calc! })), texts, [...all.keys()]);
    for (const [name, v] of Object.entries(out)) if ((now.get(name) ?? all.get(name))!.value !== v) plan.calcs.push({ name, v });
  }
  return plan;
}
/** Write a plan into the document: each value (a radio button by its widget), each total, then every field it changed
 *  drawn, the form's XFA data kept in step (or taken out), and readers asked to draw what couldn't be. `nodes` is the
 *  document's form as scanned now (its fields' values are updated as they're written). */
export function applyPlan(doc: PDFDocument, nodes: Map<string, Node>, plan: Pick<FillPlan, "writes" | "calcs">, opts: { paint?: TextPainter } = {}, res: FillResult = { set: [], refused: [], calculated: [], warnings: [], noAppearance: [], xfa: null }): FillResult {
  const changed = new Set<string>();
  for (const w of plan.writes) {
    const node = nodes.get(w.name)!;
    write(doc, node, w.ok, w.widget);
    if (node.field.type === "radio") node.field.picked = w.ok ? w.widget : undefined;
    node.field.value = w.ok;
    changed.add(w.name); res.set.push(w.name);
  }
  for (const c of plan.calcs) { const node = nodes.get(c.name)!; write(doc, node, c.v); node.field.value = c.v; changed.add(c.name); res.calculated.push(c.name); }
  // appearances for everything that changed
  const clipped: string[] = [];
  for (const name of changed) { const node = nodes.get(name)!, d = drawField(doc, node, opts.paint); if (!d) res.noAppearance.push(name); else if (d === "clipped") clipped.push(name); }
  if (clipped.length) res.warnings.push(`${clipped.join(", ")}: too long for ${clipped.length === 1 ? "its box" : "their boxes"} at ${clipped.length === 1 ? "its" : "their"} text size, so readers show ${clipped.length === 1 ? "it" : "them"} cut off (the field holds all of it; a flattened copy is refused rather than cut off).`);
  // a form that also carries XFA: the same values go into its data, or the XFA comes out (§12.7.8)
  if (changed.size && hasXfa(doc)) {
    const vals = [...changed].map((n) => { const f = nodes.get(n)!.field; return { name: n, value: xfaValue(f.value, f.widgets.find((w) => w.on)?.on) }; });
    const r = syncXfa(doc, vals);
    if (r && r.unmapped.length) { removeXfa(doc); res.xfa = "removed"; res.warnings.push("This form also carries XFA (Adobe's form format), and some fields couldn't be matched to it, so the XFA was taken out: every reader now shows the regular form fields, which hold everything filled in."); }
    else if (r) { res.xfa = "updated"; res.warnings.push("This form also carries XFA (Adobe's form format): its data was updated too, so Acrobat shows the same values."); }
  }
  if (res.noAppearance.length) {
    doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.set(N("NeedAppearances"), PDFBool.True);
    res.warnings.push(`${res.noAppearance.join(", ")}: these letters aren't in the form's fonts and couldn't be drawn here, so the reader draws the field (Acrobat does; some readers show it empty until it's clicked).`);
  }
  return res;
}
const same = (a: FieldValue, b: FieldValue) => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((x, i) => x === b[i]) : a === b);

function write(doc: PDFDocument, node: Node, v: FieldValue, widget?: number) {
  const d = node.dict, f = node.field;
  if (f.type === "checkbox") {
    const on = v ? node.widgets.map((w) => states(w.dict)[0]).find(Boolean) ?? "Yes" : "Off";
    ensureButtonAppearances(doc, node, on === "Off" ? "Yes" : on);
    d.set(N("V"), N(on));
    for (const w of node.widgets) { const st = states(w.dict)[0]; w.dict.set(N("AS"), N(v && st === on ? on : "Off")); }
    if (d.has(N("Opt"))) { /* export values of check boxes with /Opt: /V stays the state name, which is what readers compare */ }
  } else if (f.type === "radio") {
    const on = typeof v === "string" && v ? v : "Off";
    ensureButtonAppearances(doc, node, on);
    d.set(N("V"), N(on));
    // RadiosInUnison: every button with that state turns on; otherwise the one picked (round 19: by its widget), else
    // the first with that state
    const pick = widget ?? f.picked, chosen = on === "Off" || f.unison ? undefined : node.widgets.find((w) => node.all.indexOf(w.dict) === pick && states(w.dict)[0] === on) ?? node.widgets.find((w) => states(w.dict)[0] === on);
    for (const w of node.widgets) {
      const st = states(w.dict)[0], hit = on !== "Off" && st === on && (f.unison || w === chosen);
      w.dict.set(N("AS"), N(hit ? on : "Off"));
    }
  } else if (f.type === "text") {
    d.set(N("V"), PDFHexString.fromText(String(v)));
    // (countersigning round 2) "auto" in a multi-line field stays auto: its /DA keeps 0 Tf, as Acrobat keeps it, and
    // the size worked out (a reading size, smaller to fit) is drawn into its appearance only. Filling in writes the
    // value and what draws it, never the field's settings (a certified form's level 2 allows exactly that).
  }
  else if (f.type === "dropdown") d.set(N("V"), PDFHexString.fromText(String(v)));
  else if (f.type === "list") {
    const list = Array.isArray(v) ? v : [];
    d.set(N("V"), list.length === 1 ? PDFHexString.fromText(list[0]) : doc.context.obj(list.map((x) => PDFHexString.fromText(x))));
    const idx = list.map((x) => (f.options ?? []).indexOf(x)).filter((i) => i >= 0).sort((a, b) => a - b);
    if (idx.length) d.set(N("I"), doc.context.obj(idx)); else d.delete(N("I"));
  }
}

// ── Appearances ──────────────────────────────────────────
type Look = { da: string; font: string; size: number; color: string; dr: PDFDict };
function formDR(doc: PDFDocument): PDFDict {
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)!;
  let dr = form.lookupMaybe(N("DR"), PDFDict);
  if (!dr) { dr = doc.context.obj({}) as PDFDict; form.set(N("DR"), dr); }
  return dr;
}
/** A standard font in the form's resources under `name` (added once). */
function stdFontIn(doc: PDFDocument, dr: PDFDict, name: string, base: string): PDFDict {
  let fonts = dr.lookupMaybe(N("Font"), PDFDict);
  if (!fonts) { fonts = doc.context.obj({}) as PDFDict; dr.set(N("Font"), fonts); }
  const have = fonts.lookup(N(name));
  if (have instanceof PDFDict) return have;
  const f = doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: base, ...(base === "ZapfDingbats" ? {} : { Encoding: "WinAnsiEncoding" }) }) as PDFDict;
  fonts.set(N(name), doc.context.register(f));
  return f;
}
function lookOf(doc: PDFDocument, node: Node, w: PDFDict): Look {
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)!;
  const inheritDA = (d: PDFDict | undefined, depth = 0): string => (!d || depth > 40 ? "" : text(d.lookup(N("DA"))) || inheritDA(d.lookupMaybe(N("Parent"), PDFDict), depth + 1));
  const da = text(w.lookup(N("DA"))) || inheritDA(node.dict) || text(form.lookup(N("DA"))) || "/Helv 0 Tf 0 g";
  const ops = parseContent(latin1(da));
  let font = "Helv", size = 0, color = "0 g";
  for (const o of ops) {
    if (o.op === "Tf" && isName(o.args[0])) { font = o.args[0].n; size = typeof o.args[1] === "number" ? o.args[1] : 0; }
    else if (o.op === "g" || o.op === "rg" || o.op === "k") color = `${o.args.map((a) => (typeof a === "number" ? fmt(a) : "0")).join(" ")} ${o.op}`;
  }
  return { da, font, size, color, dr: formDR(doc) };
}
const mk = (w: PDFDict) => w.lookupMaybe(N("MK"), PDFDict);
const colorOf = (a: PDFArray | undefined, stroke: boolean) => {
  const v = a ? Array.from({ length: a.size() }, (_, k) => num(a.lookup(k)) ?? 0) : []; // (each number dereferenced)
  if (v.length === 1) return `${fmt(v[0])} ${stroke ? "G" : "g"}`;
  if (v.length === 3) return `${v.map(fmt).join(" ")} ${stroke ? "RG" : "rg"}`;
  if (v.length === 4) return `${v.map(fmt).join(" ")} ${stroke ? "K" : "k"}`;
  return "";
};
/** The widget's box (rotated by /MK /R), its background and border, and the matrix that turns its appearance. */
function frame(w: PDFDict) {
  const r = rectOf(w) ?? [0, 0, 0, 0], rot = ((num(mk(w)?.lookup(N("R"))) ?? 0) % 360 + 360) % 360, side = rot === 90 || rot === 270;
  const W = side ? r[3] : r[2], H = side ? r[2] : r[3];
  const bs = w.lookupMaybe(N("BS"), PDFDict), bg = colorOf(mk(w)?.lookupMaybe(N("BG"), PDFArray), false), bc = colorOf(mk(w)?.lookupMaybe(N("BC"), PDFArray), true);
  const bw = bc ? num(bs?.lookup(N("W"))) ?? 1 : 0, style = nameOf(bs?.lookup(N("S"))) ?? "S";
  let deco = "";
  if (bg) deco += `${bg}\n0 0 ${fmt(W)} ${fmt(H)} re f\n`;
  if (bc && bw > 0) {
    if (style === "U") deco += `${bc}\n${fmt(bw)} w\n0 ${fmt(bw / 2)} m ${fmt(W)} ${fmt(bw / 2)} l S\n`;
    else deco += `${bc}\n${fmt(bw)} w\n${style === "D" ? "[3] 0 d\n" : ""}${fmt(bw / 2)} ${fmt(bw / 2)} ${fmt(W - bw)} ${fmt(H - bw)} re S\n`;
  }
  const matrix = rot === 90 ? [0, 1, -1, 0, 0, 0] : rot === 180 ? [-1, 0, 0, -1, 0, 0] : rot === 270 ? [0, -1, 1, 0, 0, 0] : null;
  return { W, H, bw: style === "B" || style === "I" ? bw * 2 : bw, deco, matrix };
}
function putAppearance(doc: PDFDocument, w: PDFDict, content: string, fonts: Record<string, PDFObject>, f: ReturnType<typeof frame>, key?: string, pictures?: Record<string, PDFObject>) {
  const ctx = doc.context;
  const xo = ctx.register(ctx.flateStream(latin1(content), { Type: "XObject", Subtype: "Form", BBox: [0, 0, f.W, f.H], ...(f.matrix ? { Matrix: f.matrix } : {}), Resources: ctx.obj(pictures ? { XObject: ctx.obj(pictures) } : { Font: ctx.obj(fonts) }) } as any));
  if (!key) { w.set(N("AP"), ctx.obj({ N: xo })); return; }
  let ap = w.lookupMaybe(N("AP"), PDFDict);
  if (!ap) { ap = ctx.obj({}) as PDFDict; w.set(N("AP"), ap); }
  let n = ap.lookupMaybe(N("N"), PDFDict);
  if (!n) { n = ctx.obj({}) as PDFDict; ap.set(N("N"), n); }
  n.set(N(key), xo);
}
const hex = (b: number[]) => `<${b.map((x) => x.toString(16).padStart(2, "0")).join("")}>`;

/** Draw a field's widgets for its current value. False when its text can't be written in any font the form has. */
/** How a widget was drawn (round 18): its value whole, every character inside the widget and every picked choice in
 *  view; drawn but with some of it outside (`clipped`: a value too long for a box of fixed size, choices picked out of
 *  view): the field still holds it whole, but a flatten would lose it; or not at all (false). */
export type Drawn = "whole" | "clipped" | false;
export function drawField(doc: PDFDocument, node: Node, paint?: TextPainter): Drawn {
  const f = node.field;
  if (f.type === "checkbox" || f.type === "radio" || f.type === "signature") return "whole";
  let ok: Drawn = "whole";
  const dr = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("DR"), PDFDict);
  for (const w of node.widgets) {
    const d = drawText(doc, node, w.dict) || (paint ? drawPicture(doc, node, w.dict, paint) : false);
    if (d) { if (d === "clipped") ok = ok === false ? false : "clipped"; continue; }
    ok = false;
    // (round 17) nothing here can draw it: never an appearance that shows what the field held before (a reader asked
    // with NeedAppearances draws it; one that doesn't shows it empty), unless the one it has shows the value already
    if (f.type !== "list" && showsValue(doc, node, w.dict, dr)) continue;
    w.dict.delete(N("AP"));
  }
  return ok;
}
/** A /DA colour operator as RGB (0 to 1). */
function rgbOf(op: string): [number, number, number] {
  const m = /((?:[-+\d.]+\s+){1,4})(rg|g|k)\s*$/.exec(op), v = m ? m[1].trim().split(/\s+/).map(Number) : [0];
  if (!m || m[2] === "g") return [v[0], v[0], v[0]];
  if (m[2] === "k") return [(1 - v[0]) * (1 - v[3]), (1 - v[1]) * (1 - v[3]), (1 - v[2]) * (1 - v[3])];
  return [v[0], v[1], v[2]];
}
const utf16 = (s: string) => `<FEFF${Array.from(s).map((ch) => { const c = ch.codePointAt(0)!; if (c < 0x10000) return c.toString(16).padStart(4, "0"); const v = c - 0x10000; return ((0xd800 | (v >> 10)).toString(16) + (0xdc00 | (v & 0x3ff)).toString(16)); }).join("").toUpperCase()}>`;
/** A text or choice widget drawn as a picture of its words (round 17): letters no font the form has can write (李明 in
 *  a Helvetica field), drawn by `paint` (the platform's own fonts: markup.ts textPainter) in the field's colour and
 *  size, laid out as drawText lays text out (one line in the middle of the height, several from the top, a comb's
 *  letters one to a box, a list's choices one a line with the picked ones shaded). What it shows is its /ActualText
 *  (§14.9.4), so the generator can tell it shows the value (appearanceText). False: `paint` drew nothing. */
function drawPicture(doc: PDFDocument, node: Node, w: PDFDict, paint: TextPainter): Drawn {
  const f = node.field, look = lookOf(doc, node, w), fr = frame(w), ctx = doc.context, { shown, red } = shownOf(f);
  const pad = Math.max(1, fr.bw) + 1, innerW = Math.max(1, fr.W - 2 * pad), innerH = Math.max(1, fr.H - 2 * fr.bw), rgb = red ? [1, 0, 0] as [number, number, number] : rgbOf(look.color);
  const pics: Record<string, PDFObject> = {};
  let body = "", said = shown, clipped = false;
  type Painted = NonNullable<ReturnType<TextPainter>>;
  const draw = (text: string, size: number, pw: number, ph: number, align: number, nowrap: boolean) => paint({ text, size, color: rgb, w: pw, h: ph, align, scale: 4, nowrap });
  const put = (d: Painted, pw: number, ph: number, x: number, y: number) => {
    const n = d.w * d.h, solid = new Uint8Array(n * 3), alpha = new Uint8Array(n);
    for (let k = 0; k < n; k++) { solid[k * 3] = Math.round(rgb[0] * 255); solid[k * 3 + 1] = Math.round(rgb[1] * 255); solid[k * 3 + 2] = Math.round(rgb[2] * 255); alpha[k] = d.rgba[k * 4 + 3]; }
    const mask = ctx.register(ctx.flateStream(alpha, { Type: "XObject", Subtype: "Image", Width: d.w, Height: d.h, ColorSpace: "DeviceGray", BitsPerComponent: 8 } as never));
    const nm = `P${Object.keys(pics).length}`;
    pics[nm] = ctx.register(ctx.flateStream(solid, { Type: "XObject", Subtype: "Image", Width: d.w, Height: d.h, ColorSpace: "DeviceRGB", BitsPerComponent: 8, SMask: mask } as never));
    body += `q ${fmt(pw)} 0 0 ${fmt(ph)} ${fmt(x)} ${fmt(y)} cm /${nm} Do Q\n`;
  };
  const wider = (d: Painted, room: number) => d.textW !== undefined && d.textW > room + 0.5; // (a painter that doesn't measure is taken at its word)
  if (f.type === "list") {
    const labels = f.labels ?? f.options ?? [], picked = new Set((Array.isArray(f.value) ? f.value : []).map((x) => (f.options ?? []).indexOf(x)).filter((i) => i >= 0)), size = look.size || 12, lh = size * 1.16;
    const rows = Math.max(1, Math.floor(innerH / lh + 1e-6)), top = listTop(node, picked, labels.length, rows);
    if ([...picked].some((i) => i < top || i >= top + rows)) clipped = true;
    for (let i = top; i < Math.min(labels.length, top + rows); i++) {
      const y = fr.H - fr.bw - (i - top + 1) * lh;
      if (picked.has(i)) body += `0.6 0.75 0.86 rg\n${fmt(fr.bw)} ${fmt(y)} ${fmt(fr.W - 2 * fr.bw)} ${fmt(lh)} re f\n`;
      const d = draw(labels[i], size, innerW, lh, 0, true);
      if (!d || !d.w || !d.h) return false;
      if (wider(d, innerW)) clipped = true;
      put(d, innerW, lh, pad, y);
    }
    said = [...picked].map((i) => labels[i]).join("\n");
  } else if (f.multiline && f.type === "text") {
    const room = Math.max(1, fr.H - 2 * pad), fits = (d: Painted, sz: number) => !wider(d, innerW) && (d.lines === undefined || d.lines * sz * 1.16 <= room + 0.5);
    let size = look.size; if (!size || size * 2.4 > innerH || size === MULTILINE_SIZE) size = 0;
    let d = draw(shown, size || MULTILINE_SIZE, innerW, room, f.align ?? 0, false);
    if (!size) { size = MULTILINE_SIZE; while (d && !fits(d, size) && size > 4) { size = Math.max(4, size - 0.5); d = draw(shown, size, innerW, room, f.align ?? 0, false); } } // auto: a reading size, smaller only if it won't fit
    if (!d || !d.w || !d.h) return false;
    if (!fits(d, size)) clipped = true;
    put(d, innerW, room, pad, pad);
  } else if (f.comb && f.maxLength) {
    const cell = fr.W / f.maxLength, chars = Array.from(shown).slice(0, f.maxLength);
    if (Array.from(shown).length > f.maxLength) clipped = true; // (round 19) what's shown (a number's commas and decimals too) has more characters than boxes: only the first are drawn
    let size = look.size || Math.max(4, Math.min(innerH * 0.7, 12 * 1.6));
    const widest = Math.max(0, ...chars.map((ch) => draw(ch, size, cell, size * 1.16, 1, true)?.textW ?? 0));
    if (!look.size && widest > cell - 1) size = Math.max(4, (size * (cell - 1)) / widest);
    const h = size * 1.16;
    if (h > innerH + 0.5) clipped = true;
    for (const [i, ch] of chars.entries()) {
      if (!ch.trim()) continue;
      const d = draw(ch, size, cell, h, 1, true);
      if (!d || !d.w || !d.h) return false;
      if (wider(d, cell)) clipped = true;
      put(d, cell, h, i * cell, (fr.H - h) / 2);
    }
  } else {
    // one line (a text field or a list that drops down): its natural width measured; "auto" shrinks it to fit, as a
    // reader does; a size of its own that doesn't fit is drawn, and called clipped
    let size = look.size || Math.max(4, Math.min(innerH * 0.7, 12 * 1.6)), d = draw(shown, size, innerW, Math.min(fr.H, size * 1.16), f.align ?? 0, true);
    if (d && !look.size && wider(d, innerW)) { size = Math.max(4, (size * innerW) / d.textW!); d = draw(shown, size, innerW, Math.min(fr.H, size * 1.16), f.align ?? 0, true); }
    if (!d || !d.w || !d.h) return false;
    if (wider(d, innerW) || size * 1.16 > fr.H - 2 * fr.bw + 0.5) clipped = true;
    const h = Math.min(fr.H, size * 1.16);
    put(d, innerW, h, pad, (fr.H - h) / 2);
  }
  const content = `${fr.deco}/Tx BMC\nq\n${fmt(fr.bw)} ${fmt(fr.bw)} ${fmt(Math.max(0, fr.W - 2 * fr.bw))} ${fmt(Math.max(0, fr.H - 2 * fr.bw))} re W n\n/Span <</ActualText ${utf16(said)}>> BDC\n${body}EMC\nQ\nEMC\n`;
  putAppearance(doc, w, content, {}, fr, undefined, pics);
  return clipped ? "clipped" : "whole";
}
/** The first choice a list box shows (round 18, §12.7.4.4 /TI): its own /TI, unless none of what's picked would be in
 *  view from there, then the first picked one (as far down as the list goes); written back as its /TI, so a reader
 *  that draws it again shows the same rows. */
function listTop(node: Node, picked: Set<number>, n: number, rows: number): number {
  const ti = num(node.dict.lookup(N("TI"))) ?? 0, last = Math.max(0, n - rows), sel = [...picked].sort((a, b) => a - b);
  let top = Math.max(0, Math.min(Math.floor(ti), last));
  if (sel.length && !sel.some((i) => i >= top && i < top + rows)) top = Math.min(sel[0], last);
  if (top !== ti && (top || node.dict.has(N("TI")))) node.dict.set(N("TI"), PDFNumber.of(top));
  return top;
}
/** How far a line of text inks above and below its baseline, per unit of font size (round 18: what's checked against
 *  the box). A font's ascent and descent are its line's room, not its ink: digits and capitals reach the cap height,
 *  only g, j, p, q, y and the like go below the line, and only accents and such reach the ascent. The standard fonts'
 *  cap heights and descenders are their published metrics (Helvetica 718 / -207, Times 662 / -217, Courier 562 /
 *  -157, per 1000); another font's are its descriptor's /CapHeight and /Descent, else its ascent. */
function inkOf(fo: Font, s: string): [number, number] {
  const b = fo.base.replace(/^[A-Z]{6}\+/, ""), std: [number, number] | null = /^(Helvetica|Arial)/i.test(b) ? [0.718, -0.207] : /^Times/i.test(b) ? [0.662, -0.217] : /^Courier/i.test(b) ? [0.562, -0.157] : null;
  const fd = fo.dict.lookupMaybe(N("FontDescriptor"), PDFDict), cap = num(fd?.lookup(N("CapHeight")));
  const top = /[^\x20-\x7e]/.test(s) ? Math.max(fo.ascent, std ? 0.93 : 0) : std ? std[0] : cap ? Math.max(cap / 1000, 0.5) : fo.ascent;
  const bottom = /[gjpqyQ,;()[\]{}|_@$\\]/.test(s) || /[^\x20-\x7e]/.test(s) ? (std ? std[1] : fo.descent) : 0;
  return [bottom, top];
}
function drawText(doc: PDFDocument, node: Node, w: PDFDict): Drawn {
  const f = node.field, look = lookOf(doc, node, w), fr = frame(w), ctx = doc.context;
  // what to show: the formatted value (a number's commas, a date written its way), dots for a password
  let { shown, red } = shownOf(f), lines: string[] | null = null, list: { labels: string[]; picked: Set<number> } | null = null;
  if (f.type === "list") { const picked = new Set((Array.isArray(f.value) ? f.value : []).map((x) => (f.options ?? []).indexOf(x)).filter((i) => i >= 0)); list = { labels: f.labels ?? f.options ?? [], picked }; }
  // the field's font, else Helvetica when the field's font can't write the text
  const fonts = look.dr.lookupMaybe(N("Font"), PDFDict);
  let fontName = look.font, fontDict = fonts?.lookup(N(fontName));
  let font: Font | null = fontDict instanceof PDFDict ? readFont(ctx, fontDict) : null;
  const all = list ? list.labels.join("") : shown;
  const encode = (fo: Font, s: string): number[] | null => {
    const out: number[] = [];
    for (const ch of Array.from(s)) {
      const c = fo.encode(ch);
      if (c === null) return null;
      if (fo.type === "type0") out.push((c >> 8) & 255, c & 255); else out.push(c);
    }
    return out;
  };
  if (!font || encode(font, all) === null) {
    // the field's font can't write it: a standard Helvetica (WinAnsi) that can, under a name of its own (a /Helv already
    // in the form may be some other font), else the reader draws it
    if (!canEncode(all)) return false;
    font = null;
    for (const name of ["Helv", "HelvW", "HelvW2", "HelvW3"]) {
      const d = stdFontIn(doc, look.dr, name, "Helvetica"), f = readFont(ctx, d);
      if (encode(f, all) !== null) { fontName = name; fontDict = d; font = f; break; }
    }
    if (!font) return false;
  }
  if (all && encode(font, all) === null) return false; // never a blank appearance for text that has words
  const fo = font!;
  const width = (s: string, size: number) => { const codes = encode(fo, s) ?? []; let t = 0; if (fo.type === "type0") { for (let k = 0; k + 1 < codes.length; k += 2) t += fo.width((codes[k] << 8) | codes[k + 1]); } else for (const c of codes) t += fo.width(c); return t * size; };
  const pad = Math.max(1, fr.bw) + 1, innerW = fr.W - 2 * pad, innerH = fr.H - 2 * fr.bw, asc = fo.ascent, desc = fo.descent, lead = 1.16;
  let size = look.size, body = "";
  const tj = (s: string) => hex(encode(fo, s) ?? []);
  const x0 = (s: string, sz: number) => (f.align === 1 ? (fr.W - width(s, sz)) / 2 : f.align === 2 ? fr.W - pad - width(s, sz) : pad);
  // (round 18) what's drawn is measured: every character inside the box it's clipped to, every picked choice in view
  let clipped = false;
  const inside = (x: number, wd: number, yb: number, yt: number) => x >= fr.bw - 0.5 && x + wd <= fr.W - fr.bw + 0.5 && yb >= fr.bw - 0.5 && yt <= fr.H - fr.bw + 0.5;
  if (list) {
    // a list box shows whole rows from its /TI, scrolled to what's picked (§12.7.4.4); "auto" is 12 points, smaller
    // when a row it shows is too wide
    if (!size) size = 12;
    let lh = size * lead, rows = Math.max(1, Math.floor(innerH / lh + 1e-6)), top = listTop(node, list.picked, list.labels.length, rows);
    const widest = (sz: number) => Math.max(0, ...list!.labels.slice(top, top + rows).map((l) => width(l, sz)));
    if (!look.size && widest(size) > innerW) { size = Math.max(4, (size * innerW) / widest(size)); lh = size * lead; rows = Math.max(1, Math.floor(innerH / lh + 1e-6)); top = listTop(node, list.picked, list.labels.length, rows); }
    if ([...list.picked].some((i) => i < top || i >= top + rows)) clipped = true;
    for (let i = top; i < Math.min(list.labels.length, top + rows); i++) {
      const l = list.labels[i], y = fr.H - fr.bw - (i - top + 1) * lh, by = y + (lh - (asc - desc) * size) / 2 - desc * size;
      if (list.picked.has(i)) body += `0.6 0.75 0.86 rg\n${fmt(fr.bw)} ${fmt(y)} ${fmt(fr.W - 2 * fr.bw)} ${fmt(lh)} re f\n`;
      body += `BT\n/${fontName} ${fmt(size)} Tf\n${look.color}\n${fmt(pad)} ${fmt(by)} Td\n${tj(l)} Tj\nET\n`;
      const [ib, it] = inkOf(fo, l);
      if (!inside(pad, width(l, size), by + ib * size, by + it * size)) clipped = true;
    }
  } else if (f.multiline && f.type === "text") {
    const wrap = (sz: number) => { const out: string[] = []; for (const para of shown.split(/\r\n|\r|\n/)) { let line = ""; for (const word of para.split(/(?<=\s)/)) { if (!line || width(line + word, sz) <= innerW) { line += word; continue; } if (width(word, sz) > innerW) { for (const ch of Array.from(word)) { if (width(line + ch, sz) > innerW && line) { out.push(line); line = ""; } line += ch; } continue; } out.push(line); line = word; } out.push(line); } return out.map((l) => l.replace(/\s+$/, "")); };
    if (size * 2.4 > innerH || size === MULTILINE_SIZE) size = 0; // a size that wouldn't fit two lines (some tools write one) counts as auto, and so does the reading size the OS writes for auto (round 18: it still shrinks to fit)
    if (!size) { size = MULTILINE_SIZE; while (size > 4 && wrap(size).length * size * lead > innerH - 2) size -= 0.5; } // auto: a reading size, smaller only if it won't fit
    lines = wrap(size);
    lines.forEach((l, i) => { const y = fr.H - pad - asc * size - i * size * lead; body += `BT\n/${fontName} ${fmt(size)} Tf\n${red ? "1 0 0 rg" : look.color}\n${fmt(x0(l, size))} ${fmt(y)} Td\n${tj(l)} Tj\nET\n`; const [ib, it] = inkOf(fo, l); if (!inside(x0(l, size), width(l, size), y + ib * size, y + it * size)) clipped = true; });
  } else if (f.comb && f.maxLength) {
    const cell = fr.W / f.maxLength, chars = Array.from(shown).slice(0, f.maxLength);
    if (Array.from(shown).length > f.maxLength) clipped = true; // (round 19) what's shown (a number's commas and decimals too) has more characters than boxes: only the first are drawn
    if (!size) { size = Math.max(4, Math.min(innerH * 0.7, 12 * 1.6)); const wd = Math.max(0, ...chars.map((ch) => width(ch, size))); if (wd > cell - 1) size = Math.max(4, (size * (cell - 1)) / wd); } // auto: each letter fits its box
    const y = (fr.H - (asc - desc) * size) / 2 - desc * size;
    chars.forEach((ch, i) => { const x = i * cell + (cell - width(ch, size)) / 2; body += `BT\n/${fontName} ${fmt(size)} Tf\n${look.color}\n${fmt(x)} ${fmt(y)} Td\n${tj(ch)} Tj\nET\n`; const [ib, it] = inkOf(fo, ch); if (width(ch, size) > cell + 0.5 || !inside(Math.max(x, fr.bw), 0, y + ib * size, y + it * size)) clipped = true; });
  } else {
    if (!size) { size = Math.max(4, Math.min(innerH * 0.7, 12 * 1.6)); const tw = width(shown, size); if (tw > innerW && tw > 0) size = Math.max(4, size * innerW / tw); } // auto: fill the height, shrink to fit the width
    const y = (fr.H - (asc - desc) * size) / 2 - desc * size;
    if (shown) { body = `BT\n/${fontName} ${fmt(size)} Tf\n${red ? "1 0 0 rg" : look.color}\n${fmt(x0(shown, size))} ${fmt(y)} Td\n${tj(shown)} Tj\nET\n`; const [ib, it] = inkOf(fo, shown); if (!inside(x0(shown, size), width(shown, size), y + ib * size, y + it * size)) clipped = true; }
  }
  const content = `${fr.deco}/Tx BMC\nq\n${fmt(fr.bw)} ${fmt(fr.bw)} ${fmt(Math.max(0, fr.W - 2 * fr.bw))} ${fmt(Math.max(0, fr.H - 2 * fr.bw))} re W n\n${body}Q\nEMC\n`;
  putAppearance(doc, w, content, { [fontName]: (fonts?.get(N(fontName)) ?? fontDict) as PDFObject }, fr);
  return clipped ? "clipped" : "whole";
}

/** A check box or radio button whose widgets have no appearances gets drawn ones: the /MK caption character (a check
 *  mark or a dot, ZapfDingbats) for `on`, and an empty box for Off. Widgets that have their own are left alone. */
/** Before pages are deleted (round 22): a check box or radio button with no appearance of its own is known only by its
 *  place among its field's widgets (Choice1, Choice2…, `widgetState`); when a deleted page takes widgets out of its
 *  field, the ones left would move up a place and change name. Each such field gets its states drawn first, by the
 *  places they have now, so every widget left keeps its own (and the field's value still names the one that's on).
 *  Returns what to do once the pages are arranged: a radio group whose button that was on went with its page is left
 *  with none on (its /V Off), never another button that shares its state turned on in its place. */
export function keepButtonStates(doc: PDFDocument, gone: Set<number>): () => void {
  if (!gone.size) return () => {};
  const pageOf = new Map<PDFDict, number>(), lost: PDFDict[] = [];
  doc.getPages().forEach((p, i) => { const a = p.node.Annots(); for (let k = 0; a && k < a.size(); k++) { const d = a.lookup(k); if (d instanceof PDFDict) pageOf.set(d, i); } });
  const goes = (w: PDFDict) => gone.has(pageOf.get(w) ?? -1);
  for (const node of scanForm(doc).nodes.values()) {
    if (node.field.type !== "checkbox" && node.field.type !== "radio") continue;
    const v = stateOf(node.dict);
    if (cutRule(doc.context, node.all, node.all.map((w) => !goes(w)), { ft: N("Btn"), ff: PDFNumber.of(node.ff), v: v ? N(v) : undefined }).off) lost.push(node.dict); // (the one rule every path that drops widgets uses: prune.ts)
    if (!node.all.some((w) => !states(w).length) || !node.all.some(goes)) continue;
    ensureButtonAppearances(doc, node, node.field.type === "checkbox" ? node.widgets.map((w) => states(w.dict)[0]).find(Boolean) ?? (v && v !== "Off" ? v : "Yes") : v ?? "Off");
  }
  return () => { for (const d of lost) d.set(N("V"), N("Off")); };
}
function ensureButtonAppearances(doc: PDFDocument, node: Node, on: string) {
  const radio = node.field.type === "radio";
  node.widgets.forEach((w, i) => {
    if (states(w.dict).length) return;
    const state = radio ? widgetState(node.all, w.dict) : on; // (the state scanForm gave it: its place among all the widgets)
    const fr = frame(w.dict), ch = text(mk(w.dict)?.lookup(N("CA"))) || (radio ? "l" : "4"), dr = formDR(doc), zadb = stdFontIn(doc, dr, "ZaDb", "ZapfDingbats");
    const size = Math.min(fr.W, fr.H) * 0.8, cw = ((stdWidth("ZapfDingbats", ch) ?? 800) / 1000) * size;
    const glyph = `q\nBT\n/ZaDb ${fmt(size)} Tf\n0 g\n${fmt((fr.W - cw) / 2)} ${fmt((fr.H - size * 0.7) / 2)} Td\n<${ch.charCodeAt(0).toString(16).padStart(2, "0")}> Tj\nET\nQ\n`;
    putAppearance(doc, w.dict, `${fr.deco}${glyph}`, { ZaDb: zadb }, fr, state);
    putAppearance(doc, w.dict, fr.deco || " ", { ZaDb: zadb }, fr, "Off");
  });
}

/** Draw every text and choice field that has no appearance yet (a form saved with NeedAppearances, or made by a tool
 *  that leaves drawing to the reader), so it shows in readers that don't draw fields themselves. Returns the ones it
 *  couldn't (their letters in no font here, nothing to paint them): the form asks readers to draw those. */
export function drawMissing(doc: PDFDocument, paint?: TextPainter): string[] {
  const { nodes } = scanForm(doc), out: string[] = [];
  for (const node of nodes.values()) {
    if (node.field.type !== "text" && node.field.type !== "dropdown" && node.field.type !== "list") continue;
    if (node.widgets.every((w) => w.dict.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")) instanceof PDFStream)) continue;
    if (!drawField(doc, node, paint)) out.push(node.name);
  }
  if (out.length) doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.set(N("NeedAppearances"), PDFBool.True);
  return out;
}
/** The text an appearance stream draws, in drawing order (forms inside it too), each glyph read through its font,
 *  and (round 22) the colour each glyph is filled with (#rrggbb); null when a glyph can't be read as text. A picture
 *  of the words (drawPicture) is read by its /ActualText, its colour not known (`picture`). Round 23: only what a
 *  reader shows counts as drawn; `hidden` says it drew a glyph no one sees (render mode 3 or 7, a font of no size,
 *  clipped out entirely or outside its box, the very colour the appearance itself painted under it) or one it doesn't
 *  fill (a stroked mode, whose colour isn't read), so an appearance like that never agrees with a value. Round 24:
 *  what's under a glyph is only ever what the appearance paints there (a rectangle filled before it): with nothing
 *  painted under it, it's on whatever the page has there, which isn't judged (white on a dark page is seen). */
export function appearanceLook(doc: PDFDocument, ap: PDFStream, dr: PDFDict | undefined): { text: string; fills: string[]; picture: boolean; hidden: boolean } | null {
  const ctx = doc.context, b = streamBytes(ap);
  if (!b) return null;
  const bb = ap.dict.lookupMaybe(N("BBox"), PDFArray), v = bb ? [0, 1, 2, 3].map((k) => num(bb.lookup(k)) ?? 0) : null;
  const box: Rect | null = v ? [Math.min(v[0], v[2]), Math.min(v[1], v[3]), Math.abs(v[2] - v[0]), Math.abs(v[3] - v[1])] : null;
  const meets = (r: Rect, c: Rect) => r[0] < c[0] + c[2] && r[0] + r[2] > c[0] && r[1] < c[1] + c[3] && r[1] + r[3] > c[1];
  const holds = (r: Rect, x: number, y: number) => x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3];
  let out = "", unread = false, hidden = false;
  const fills: string[] = [], painted: { box: Rect; fill: string }[] = [], drawn: { u: string; p: Placed; tl: number }[] = [];
  // (round 25) a glyph on another line than the one before it (Td, TD, T* or ' moving down a line) starts a line of
  // its words, so a multi-line appearance reads as the lines it draws; (round 26) as many lines as it moves down, so a
  // blank line drawn between two is one too (`lines` below)
  const add = (u: string, p: Placed, ts: { tl?: number; size: number }) => drawn.push({ u, p, tl: ts.tl && ts.size ? (ts.tl * p.em) / Math.abs(ts.size) : 0 });
  const run = (ops: ReturnType<typeof parseContent>, res: ReturnType<typeof resourcesOf>, ctm: Mat, depth: number, from?: Inherited) => walk(ctx, ops, res, ctm, {
    // (rectangles the appearance fills, in order: what a glyph drawn after one, over it, is seen against)
    paint: (_i, subpaths, _ctm, op, _clip, pen, fill) => { if (op !== "S" && op !== "s" && op !== "n" && !pen.fillPat) for (const sp of subpaths) if (sp.rect) painted.push({ box: sp.box, fill }); },
    text: (_i, glyphs, ts, _ctm, _tm, pen) => {
      for (const g of glyphs) {
        if (!g.u) { unread = true; continue; }
        if (!g.u.trim()) { add(g.u, placed(g, ts.font), ts); continue; }
        const cx = g.box[0] + g.box[2] / 2, cy = g.box[1] + g.box[3] / 2, under = painted.filter((p) => holds(p.box, cx, cy)).pop();
        const seen = ts.mode !== 3 && ts.mode !== 7 && Math.abs(ts.size) > 1e-6 && g.box[2] > 1e-3 && g.box[3] > 1e-3 && (!box || meets(g.box, box)) && (!pen.clip || meets(g.box, pen.clip)) && !(ts.mode !== 1 && ts.mode !== 5 && under && near(ts.fill, under.fill));
        if (!seen || ts.mode !== 0) hidden = true;
        if (seen) { add(g.u, placed(g, ts.font), ts); fills.push(ts.fill); }
      }
    },
    form: (_i, _n, m, x, inherited) => { if (depth > 4) { unread = true; return; } const fc = formContent(ctx, x, res); if (fc) run(fc.ops, fc.res, m, depth + 1, inherited); else unread = true; },
  }, undefined, from);
  const ops = parseContent(b);
  run(ops, resourcesOf(ctx, ap.dict.get(N("Resources")) ?? dr), [1, 0, 0, 1, 0, 0], 0);
  if (unread) return null;
  out = lines(drawn);
  // a picture of the words (drawPicture): what it shows is its /ActualText
  let picture = false;
  if (!out.trim() && !hidden) for (const o of ops) { const d = o.op === "BDC" && isDict(o.args[1]) ? o.args[1].d.ActualText : undefined; if (d && typeof d === "object" && "s" in d) { out = utf16Text(d.s); picture = true; } }
  return { text: out, fills, picture, hidden };
}
/** The words glyphs drawn in order read as, a line break for every line they move down (round 26): a step down of
 *  about one line is one break, two lines' worth is a blank line between. A line is the text's own leading when the
 *  appearance set one (TL), else the smallest step it takes that looks like one line (0.85 to 1.75 times the font
 *  size), else 1.16 times the font size (the line the generator here draws a multi-line field with). */
function lines(drawn: { u: string; p: Placed; tl: number }[]): string {
  const steps: number[] = [];
  for (let k = 1; k < drawn.length; k++) if (!sameLine(drawn[k - 1].p, drawn[k].p)) steps.push(lineDrop(drawn[k - 1].p, drawn[k].p));
  let out = "";
  for (let k = 0; k < drawn.length; k++) {
    const { u, p } = drawn[k], prev = drawn[k - 1];
    if (prev && !sameLine(prev.p, p)) {
      const em = Math.max(prev.p.em, 1e-6), one = steps.filter((s) => s >= 0.85 * em && s <= 1.75 * em);
      const unit = prev.tl > 0.5 * em ? prev.tl : one.length ? Math.min(...one) : 1.16 * em, drop = lineDrop(prev.p, p);
      out += "\n".repeat(drop > 0 ? Math.max(1, Math.round(drop / unit)) : 1);
    }
    out += u;
  }
  return out;
}
const utf16Text = (b: Uint8Array) => {
  if (b.length < 2 || b[0] !== 0xfe || b[1] !== 0xff) return String.fromCharCode(...b);
  let s = ""; for (let k = 2; k + 1 < b.length; k += 2) s += String.fromCharCode((b[k] << 8) | b[k + 1]);
  return s;
};
/** How a field shows in a prepared copy (round 22: the display is what the save draws): what its value is drawn as
 *  (`lookAs`, which every appearance the generator draws or keeps draws exactly); for a field whose format is a script
 *  the OS doesn't run, what its appearance really draws when the save keeps one that shows more than the value (its own
 *  script's output: $4,333.33 for 4333.33). */
export function nodeLook(doc: PDFDocument, node: Node): FieldLook {
  const f = node.field, look = lookAs(f, f.value);
  if (f.type !== "text" || !(f.scripted?.includes("format") || f.scripted?.includes("keystroke"))) return look;
  // (rounds 23 and 24) a kept appearance's look is what it draws, words and colour, every time: a script's red -12 is
  // red, and 1234567890 a script writes 123 456 7890 shows as 123 456 7890, its words exactly as drawn
  const w = node.widgets[0]?.dict, ap = w?.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")), dr = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict)?.lookupMaybe(N("DR"), PDFDict);
  const r = ap instanceof PDFStream && w ? appearanceLook(doc, ap, dr) : null;
  if (!r || r.picture || r.hidden) return look;
  return { text: r.text, red: r.fills.length > 0 && r.fills.every((c) => c === "#ff0000") };
}
/** A /DA colour operator ("0 g", "0 0 1 rg", "0 0 0 1 k") as #rrggbb. */
const daHex = (op: string) => { const p = op.trim().split(/\s+/); p.pop(); return hexOf(p.map(Number).map((x) => (Number.isFinite(x) ? x : 0))); };
const near = (a: string, b: string) => [1, 3, 5].every((k) => Math.abs(parseInt(a.slice(k, k + 2), 16) - parseInt(b.slice(k, k + 2), 16)) <= 2);
/** Whether a widget's normal appearance shows the field's value (round 22: exactly as the generator draws it): its text
 *  (white space aside) is what the value is drawn as (`shownOf`: 25.00% for 0.25 in a percent field, never the raw
 *  0.25), in the colour it's drawn in (red for a negative in a red style, else the field's own colour: a black 12.00
 *  where the style says red doesn't agree); for a field whose format is a script this doesn't run, the value's letters
 *  and digits, in order, among the appearance's (a format adds, it doesn't take away; its colour can't be known). */
function showsValue(doc: PDFDocument, node: Node, w: PDFDict, dr: PDFDict | undefined): boolean {
  const ap = w.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N"));
  if (!(ap instanceof PDFStream)) return false;
  const read = appearanceLook(doc, ap, dr);
  if (read === null || read.hidden) return false; // (what it shows can't be told, or it draws what no one sees: it's drawn again)
  const f = node.field, flat = (x: string) => x.replace(/\s+/g, ""), raw = Array.isArray(f.value) ? f.value.join("") : String(f.value ?? "");
  if (f.scripted?.includes("format") || f.scripted?.includes("keystroke")) {
    const alnum = (x: string) => Array.from(x.normalize("NFKC")).filter((c) => /[\p{L}\p{N}]/u.test(c)), have = alnum(read.text), want = alnum(raw);
    let k = 0; for (const c of have) if (k < want.length && c === want[k]) k++;
    return flat(read.text) === flat(raw) || (want.length > 0 && k === want.length);
  }
  const { shown, red } = shownOf(f);
  if (flat(read.text) !== flat(shown)) return false;
  const want = red ? "#ff0000" : daHex(lookOf(doc, node, w).color);
  return read.picture || read.fills.every((c) => near(c, want));
}
/** Whether a widget's normal appearance shows its value whole (round 18): every glyph it draws inside its box; for a
 *  list box, every picked choice among the words it shows inside its box. False when it can't be read. */
function apFits(doc: PDFDocument, node: Node, w: PDFDict, dr: PDFDict | undefined): boolean {
  const ap = w.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")), ctx = doc.context;
  if (!(ap instanceof PDFStream)) return false;
  const bb = ap.dict.lookupMaybe(N("BBox"), PDFArray), b = bb ? [0, 1, 2, 3].map((k) => num(bb.lookup(k)) ?? 0) : null, bytes = streamBytes(ap);
  if (!b || !bytes) return false;
  const [x0, y0, x1, y1] = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];
  // (round 19) inside the box, and inside every clip the appearance sets on its way to the glyph (`0 0 10 30 re W n`)
  const within = (r: Rect, c: Rect) => r[0] >= c[0] - 0.5 && r[0] + r[2] <= c[0] + c[2] + 0.5 && r[1] + r[3] / 2 >= c[1] && r[1] + r[3] / 2 <= c[1] + c[3]; // (across: the glyph's advance, whole; up and down: its line's room is wider than its ink, so its middle)
  const inBox = (r: Rect, clip: Rect | null) => within(r, [x0, y0, x1 - x0, y1 - y0]) && (!clip || within(r, clip));
  let out = true, unread = false, seen = "";
  const run = (ops: ReturnType<typeof parseContent>, res: ReturnType<typeof resourcesOf>, ctm: Mat, depth: number, from?: Inherited) => walk(ctx, ops, res, ctm, {
    text: (_i, glyphs, _ts, _ctm, _tm, pen) => { for (const g of glyphs) { if (!g.u.trim()) continue; if (inBox(g.box, pen.clip)) seen += g.u; else if (node.field.type !== "list") out = false; } },
    form: (_i, _n, m, x, inherited) => {
      if (depth > 4) { unread = true; return; }
      const fc = formContent(ctx, x, res); if (!fc) { unread = true; return; }
      // a form XObject is clipped to its own BBox too (§8.10.1)
      const fb = x.dict.lookupMaybe(N("BBox"), PDFArray), q = fb ? [0, 1, 2, 3].map((k) => num(fb.lookup(k)) ?? 0) : null;
      let clip = inherited.pen.clip;
      if (q) { const pts = [[q[0], q[1]], [q[2], q[1]], [q[0], q[3]], [q[2], q[3]]].map(([px, py]) => [m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]]), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]), r: Rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]; clip = clip ? meetRect(clip, r) : r; }
      run(fc.ops, fc.res, m, depth + 1, { ...inherited, pen: { ...inherited.pen, clip } });
    },
  }, undefined, from);
  try { run(parseContent(bytes), resourcesOf(ctx, ap.dict.get(N("Resources")) ?? dr), [1, 0, 0, 1, 0, 0], 0); } catch { return false; }
  if (unread) return false;
  if (!seen && /\/ActualText/.test(fromLatin1(bytes))) return false; // (a picture of the words: what it shows can only be measured by drawing it again)
  if (node.field.type === "list") { const f = node.field, labels = f.labels ?? f.options ?? [], flat = (x: string) => x.replace(/\s+/g, ""); return (Array.isArray(f.value) ? f.value : []).every((v) => { const i = (f.options ?? []).indexOf(v); return i < 0 || flat(seen).includes(flat(labels[i])); }); }
  return out;
}
const meetRect = (a: Rect, b: Rect): Rect => { const x = Math.max(a[0], b[0]), y = Math.max(a[1], b[1]); return [x, y, Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - x), Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - y)]; };
/** A button field's /V as a state name, inherited from its parents when it has none of its own; null when it has
 *  none anywhere (its widgets' /AS are then all there is, and they're left as they are). */
function stateOf(d: PDFDict): string | null {
  for (let x: PDFDict | undefined = d, k = 0; x && k < 40; k++, x = x.lookupMaybe(N("Parent"), PDFDict)) { const v = x.lookup(N("V")); if (v instanceof PDFName) return v.decodeText(); if (v !== undefined) return "Off"; }
  return null;
}
/** The one appearance generator, run before a form is drawn into its pages (a flattened form, a redaction's
 *  flattening), printed or saved (round 16), so nothing ever shows a value the field no longer has: as Acrobat does,
 *  every text and choice field is drawn again when NeedAppearances is on; otherwise each one with a widget that has no
 *  appearance, or one that doesn't show its value (`showsValue`; a list box's selection can't be read from its
 *  appearance, so it's drawn again only for NeedAppearances or a missing one). Each check box or radio button
 *  widget's /AS follows the field's /V; one with no appearances gets drawn ones for its value when it's about to be
 *  flattened (`flatten`). Text no font here can write is drawn as a picture of the words by `paint` (round 17: the
 *  browser's fonts). Returns the fields that still couldn't be drawn (`unwritten`; `undrawn`, their widgets, now with
 *  no appearance: never one showing an old value; saved unflattened, the form asks readers to draw them, and a caller
 *  about to flatten refuses or draws them some other way), the widgets drawn or set, and each widget's appearance that
 *  was drawn over (by the widget). A check box or radio button that already agrees with /V is never touched. */
/** Why a field can't be flattened: letters no font here has and nothing could paint, or a value that doesn't fit. */
export type Unflat = "letters" | "clipped";
export type Fresh = { unwritten: string[]; why: Map<string, Unflat>; clipped: string[]; undrawn: Map<PDFDict, string>; drawn: PDFDict[]; replaced: Map<PDFDict, PDFStream> };
/** Why fields can't be flattened, in words: each one named with its reason. */
export function unflatWhy(names: string[], why: Map<string, Unflat>): string {
  const of = (r: Unflat) => names.filter((n) => (why.get(n) ?? "letters") === r).map((n) => `"${n}"`);
  const parts = [of("letters").length ? `${of("letters").join(", ")} ${of("letters").length === 1 ? "holds" : "hold"} letters no font in the form has, and they couldn't be drawn here` : "", of("clipped").length ? `${of("clipped").join(", ")} ${of("clipped").length === 1 ? "doesn't" : "don't"} fit ${of("clipped").length === 1 ? "its box" : "their boxes"} (part of what ${of("clipped").length === 1 ? "it shows" : "they show"} would be cut off, or a picked choice out of view)` : ""].filter(Boolean);
  return parts.join("; and ");
}
/** What the form held for every field as the file was opened (round 23): whether it asked readers to draw every field
 *  (NeedAppearances), and its default resources as they were (a copy: what's put in them later isn't in it). */
export type Opened = { need: boolean; dr: PDFDict | undefined };
export function openedState(doc: PDFDocument): Opened {
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict), na = form?.lookup(N("NeedAppearances")), dr = form?.lookup(N("DR")), ctx = doc.context;
  if (!(dr instanceof PDFDict)) return { need: na instanceof PDFBool && na.asBoolean(), dr: undefined };
  const copy = ctx.obj({}) as PDFDict;
  for (const [k, v] of dr.entries()) { const x = v instanceof PDFRef ? ctx.lookup(v) : v; if (x instanceof PDFDict) { const sub = ctx.obj({}) as PDFDict; for (const [k2, v2] of x.entries()) sub.set(k2, v2); copy.set(k, sub); } else copy.set(k, v); }
  return { need: na instanceof PDFBool && na.asBoolean(), dr: copy };
}
/** `opened` (round 23: the save's own steps pass it): whether a field that wasn't written agrees with its value is
 *  judged by what the form held for every field as the file was opened (its NeedAppearances, its default resources),
 *  never by what writing the values just put there (NeedAppearances set for words no font here writes, a font put in
 *  the default resources): the same for every set of values, so a field nothing wrote is drawn the same whatever else
 *  was written, and in whatever order (a field holding 漢 never has $123, a script's own format, drawn over as 123). */
export function freshAppearances(doc: PDFDocument, o: { flatten?: boolean; paint?: TextPainter; nodes?: Map<string, Node>; only?: Set<string>; opened?: Opened } = {}): Fresh {
  const form = doc.catalog.lookupMaybe(N("AcroForm"), PDFDict), out: Fresh = { unwritten: [], why: new Map(), clipped: [], undrawn: new Map(), drawn: [], replaced: new Map() };
  if (!form) return out;
  const na = form.lookup(N("NeedAppearances")), need = o.opened ? o.opened.need : na instanceof PDFBool && na.asBoolean(), dr = o.opened ? o.opened.dr : form.lookupMaybe(N("DR"), PDFDict);
  let nodes: Map<string, Node>;
  try { nodes = o.nodes ?? scanForm(doc).nodes; } catch { return out; }
  for (const node of nodes.values()) {
    if (o.only && !o.only.has(node.name)) continue; // (round 22: the display's prepared copy draws again only what it just wrote; everything else was drawn when it was made)
    const t = node.field.type;
    if (t === "text" || t === "dropdown" || t === "list") {
      const stale = need || node.widgets.some((w) => !(w.dict.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")) instanceof PDFStream)) || (t !== "list" && node.widgets.some((w) => !showsValue(doc, node, w.dict, dr)));
      // (round 18) about to be flattened, an appearance that shows its value is still measured: one with a character
      // outside its box, or a picked choice out of view, is drawn again (scrolled, or smaller when its size is auto)
      const unfit = !stale && o.flatten && node.widgets.some((w) => !apFits(doc, node, w.dict, dr));
      if (!stale && !unfit) continue;
      const before = new Map(node.widgets.map((w) => [w.dict, w.dict.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N"))]));
      const d = drawField(doc, node, o.paint);
      if (d) out.drawn.push(...node.widgets.map((w) => w.dict));
      else { out.unwritten.push(node.name); out.why.set(node.name, "letters"); for (const w of node.widgets) if (!(w.dict.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")) instanceof PDFStream)) out.undrawn.set(w.dict, node.name); } // (a widget that couldn't be drawn has no appearance left: drawField)
      if (d === "clipped") { // the field holds it whole; shown in a box too small for it, a flatten would cut it off
        out.clipped.push(node.name);
        if (o.flatten) { out.unwritten.push(node.name); out.why.set(node.name, "clipped"); for (const w of node.widgets) out.undrawn.set(w.dict, node.name); }
      }
      for (const [w, old] of before) if (old instanceof PDFStream && w.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")) !== old) out.replaced.set(w, old); // (what it showed before: a redaction takes its glyphs out of the fonts when it's under a box)
    } else if (t === "checkbox" || t === "radio") {
      if (node.widgets.some((w) => !states(w.dict).length)) { if (o.flatten) { write(doc, node, node.field.value); out.drawn.push(...node.widgets.map((w) => w.dict)); } continue; } // (drawn only to be flattened: kept as a field, a reader with NeedAppearances draws it)
      const v = stateOf(node.dict);
      if (v === null) continue;
      // (round 17) what already agrees with /V is left as it is: every widget whose state is /V on (a check box's, or
      // a radio group's in unison), else the one of a radio group's that's on already when two share that state, or
      // the first that has it when none is
      const asOf = (w: PDFDict) => nameOf(w.lookup(N("AS"))), has = (w: PDFDict) => v !== "Off" && states(w).includes(v);
      const one = t === "radio" && !node.field.unison ? node.widgets.find((w) => has(w.dict) && asOf(w.dict) === v) ?? node.widgets.find((w) => has(w.dict)) : undefined;
      for (const w of node.widgets) {
        const on = one ? w === one : has(w.dict), want = on ? v : "Off";
        if (asOf(w.dict) !== want) { w.dict.set(N("AS"), N(want)); out.drawn.push(w.dict); }
      }
    }
  }
  if (out.unwritten.length && !o.flatten) form.set(N("NeedAppearances"), PDFBool.True); // (left to the reader: it's asked to draw them)
  return out;
}
/** The ways a form goes into its pages (round 19), each through prepareForFlatten: the editor's flattened copy, an
 *  agent's flattened fill, a redaction's flattening (and the search that reads what it would draw), and a printout. */
export type FlattenVia = "editor" | "agent" | "redact" | "find" | "print" | "view"; // (view: the editor's display with Flatten on, round 22)
/** The last ways prepareForFlatten was called (for the test that every flatten goes through it). */
export const flattenTrail: FlattenVia[] = [];
/** The one pipeline every flatten goes through (round 19): calculated fields worked out again from what the fields
 *  hold now (a stale total is never drawn into a page), every appearance drawn fresh by the one generator, and what
 *  each one shows measured as it's drawn (the formatted text, inside its box and every clip in its appearance; a comb
 *  shows no more characters than it has boxes). `unwritten` is what can't go into the page whole: the caller refuses
 *  (or, printing, says so). */
export function prepareForFlatten(doc: PDFDocument, o: { via: FlattenVia; paint?: TextPainter }): Fresh & { fill: FillResult } {
  flattenTrail.push(o.via); if (flattenTrail.length > 100) flattenTrail.splice(0, flattenTrail.length - 100);
  // every widget's appearance before (a total worked out again is drawn over: `replaced` names it too, as the generator's do)
  const before = new Map<PDFDict, PDFObject | undefined>();
  try { for (const n of scanForm(doc).nodes.values()) for (const w of n.widgets) before.set(w.dict, w.dict.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N"))); } catch { /* no form to read: nothing to work out */ }
  const fill = fillForm(doc, {}, { strict: false, paint: o.paint });
  const f = freshAppearances(doc, { flatten: true, paint: o.paint });
  for (const [w, old] of before) if (old instanceof PDFStream && !f.replaced.has(w) && w.lookupMaybe(N("AP"), PDFDict)?.lookup(N("N")) !== old) { f.replaced.set(w, old); if (!f.drawn.includes(w)) f.drawn.push(w); }
  return { ...f, fill };
}
/** Just before a form is flattened (round 17): every check box and radio button drawn as its /AS shows it, whatever
 *  /V says (a radio group with two buttons in one state, only one of them on): a widget whose /AS isn't /V gets a
 *  normal appearance of its own whose /V state is the one it shows; and a widget with no normal appearance at all (an
 *  empty signature field) gets an empty one, which is what readers show for it. Returns what puts them back, for a
 *  flatten that fails. */
export function flattenReady(doc: PDFDocument): () => void {
  const back: [PDFDict, PDFObject | undefined][] = [], ctx = doc.context;
  let nodes: Map<string, Node>;
  try { nodes = scanForm(doc).nodes; } catch { return () => {}; }
  for (const node of nodes.values()) {
    const button = node.field.type === "checkbox" || node.field.type === "radio", v = button ? stateOf(node.dict) : null;
    for (const w of node.widgets) {
      let ap = w.dict.lookupMaybe(N("AP"), PDFDict);
      const raw = ap?.get(N("N"));
      if (!raw) {
        const r = rectOf(w.dict) ?? [0, 0, 0, 0];
        if (!ap) { ap = ctx.obj({}) as PDFDict; w.dict.set(N("AP"), ap); back.push([w.dict, undefined]); } else back.push([ap, undefined]);
        ap.set(N("N"), ctx.register(ctx.flateStream(latin1(" "), { Type: "XObject", Subtype: "Form", BBox: [0, 0, r[2], r[3]] } as never)));
        continue;
      }
      if (!ap || v === null || v === "Off") continue;
      const n = ap.lookupMaybe(N("N"), PDFDict), as = nameOf(w.dict.lookup(N("AS"))) ?? "Off";
      if (!n || as === v) continue;
      const shown = n.get(N(as)), own = ctx.obj({}) as PDFDict;
      for (const [k, x] of n.entries()) own.set(k, x);
      if (shown) own.set(N(v), shown); else own.delete(N(v));
      back.push([ap, raw]); ap.set(N("N"), own);
    }
  }
  return () => { for (const [d, raw] of back.reverse()) { if (raw === undefined) { if (d.has(N("N"))) d.delete(N("N")); else d.delete(N("AP")); } else d.set(N("N"), raw); } };
}
export { calcInputs };
