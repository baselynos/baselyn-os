// Cutting a form's fields down to some of their widgets. Round 23: one rule for every path that drops widgets: the
// save's tidy after pages go (tidy.ts), the fields a combined file adopts from the pages that came (combine.ts), a
// redacted copy rebuilt (rebuild.ts), and the save's display, which decides the same before any of them runs
// (form.ts keepButtonStates). No DOM.
//  - A field keeps only the widgets that stay; a field left with none goes.
//  - What runs parallel to a button field's widgets is cut with them: its /Opt, one export value per widget in /Kids
//    (ISO 32000-1 §12.7.4.2.4), keeps the entries of the widgets that stay, so each keeps its own export value.
//  - A button field whose value is the state a widget that goes has on, when no widget that stays has it on, is left
//    off (/V /Off): never another widget that shares that state turned on in its place (A, B and C all /Yes, A on,
//    A's page gone: none on, not B).
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, type PDFContext, type PDFObject } from "@cantoo/pdf-lib";

const N = (s: string) => PDFName.of(s);
const deref = (ctx: PDFContext, o: PDFObject | undefined) => (o instanceof PDFRef ? ctx.lookup(o) : o);
const isWidget = (d: PDFObject | undefined): d is PDFDict => d instanceof PDFDict && d.get(N("Subtype")) === N("Widget") && !d.has(N("T"));
/** What a field's value and states are named by (a name), or undefined. */
const nameText = (o: PDFObject | undefined) => (o instanceof PDFName ? o.decodeText() : undefined);

/** The rule (for a field whose /Kids are `kids` and of which `keep` stay; `ft`, `ff`, `opt` and `v` its own or
 *  inherited /FT, /Ff, /Opt and /V): whether its /Opt is cut down with its widgets (`cutOpt`: filter it by `keep`), and
 *  whether it's left off (`off`: its /V becomes /Off). A radio group (not in unison) has one button on, the one whose
 *  /AS is its value: left off when that one goes and none that stays is on. A check box, or radio buttons in unison,
 *  is on in every widget that has its value's state: left off only when none that stays has it. */
export function cutRule(ctx: PDFContext, kids: PDFObject[], keep: boolean[], inh: { ft?: PDFObject; ff?: PDFObject; opt?: PDFObject; v?: PDFObject }): { cutOpt: boolean; off: boolean } {
  const ws = kids.map((k) => deref(ctx, k)), btn = deref(ctx, inh.ft) === N("Btn"), widgets = ws.length > 0 && ws.every(isWidget), opt = deref(ctx, inh.opt);
  if (!btn || !widgets || keep.every(Boolean)) return { cutOpt: false, off: false };
  const ffo = deref(ctx, inh.ff), ff = ffo instanceof PDFNumber ? ffo.asNumber() : 0, radio = !!(ff & (1 << 15)), unison = radio && !!(ff & (1 << 25));
  const v = nameText(deref(ctx, inh.v));
  const has = (w: PDFObject | undefined) => {
    if (!(w instanceof PDFDict) || !v || v === "Off") return false;
    const ap = deref(ctx, w.get(N("AP"))), n = ap instanceof PDFDict ? deref(ctx, ap.get(N("N"))) : undefined;
    return n instanceof PDFDict && n.has(N(v));
  };
  const on = radio && !unison ? (w: PDFObject | undefined) => !!v && v !== "Off" && w instanceof PDFDict && nameText(deref(ctx, w.get(N("AS")))) === v : has;
  return { cutOpt: opt instanceof PDFArray && opt.size() === kids.length, off: ws.some((w, i) => !keep[i] && on(w)) && !ws.some((w, i) => keep[i] && on(w)) };
}

/** Fields cut down in place to the widgets `stays` keeps (each top-level field in `tops`, its kids at any depth):
 *  returns, for each top-level field, whether anything of it is left. */
export function pruneWidgets(ctx: PDFContext, tops: PDFObject[], stays: (w: PDFDict) => boolean): boolean[] {
  const seen = new Set<PDFDict>();
  const keepNode = (o: PDFObject, depth: number, inh: { ft?: PDFObject; ff?: PDFObject; opt?: PDFObject; v?: PDFObject }): boolean => {
    const d = deref(ctx, o);
    if (!(d instanceof PDFDict) || seen.has(d) || depth > 60) return false;
    seen.add(d);
    const here = { ft: d.get(N("FT")) ?? inh.ft, ff: d.get(N("Ff")) ?? inh.ff, opt: d.get(N("Opt")) ?? inh.opt, v: d.get(N("V")) ?? inh.v };
    const kids = d.lookupMaybe(N("Kids"), PDFArray);
    if (kids) {
      const list = kids.asArray(), keep = list.map((k) => keepNode(k, depth + 1, here)), next = list.filter((_, i) => keep[i]);
      if (next.length !== list.length) {
        const cut = cutRule(ctx, list, keep, here);
        d.set(N("Kids"), ctx.obj(next));
        if (cut.cutOpt) d.set(N("Opt"), ctx.obj((deref(ctx, here.opt) as PDFArray).asArray().filter((_, i) => keep[i])));
        if (cut.off) d.set(N("V"), N("Off"));
      }
      return next.length > 0 || (d.get(N("Subtype")) === N("Widget") && stays(d));
    }
    if (d.get(N("Subtype")) === N("Widget")) return stays(d); // a widget (or a field merged with its one widget)
    return true; // a field with no widgets at all: nothing of it is on a page, nothing is lost by keeping it
  };
  return tops.map((t) => keepNode(t, 0, {}));
}
