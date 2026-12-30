// A form's fields as they show, and a fill worked out by the save itself (rounds 20 and 21). Pure: no PDF library.
// The save's fillForm (form.ts) checks each value with checkValue and intake; ops.ts formResult runs the save's own
// steps on a copy and reads every field back through lookAs; the helper panel's preview is two of those, before and
// after the fill (ops.ts previewFill, put together here by fillRows and settlePreview).
//  - radioOn: which buttons a radio value turns on ("#<index>" names one; a state two buttons share is the picked one).
//  - lookAs / shownOf: how a field shows a value, the text and colour its appearance is drawn with (its format: 0.25 in
//    a percent field is 25.00%, -12 in a red negative style is red; a check box ticked or not; a button by its label,
//    numbered when two share one; a choice by its label).
//  - fillBase: everything a preview was worked out against (this opening of the file, its revision, the pending values
//    and the page edits): a preview stands only while it's still that.
import { formatDate, acrobatDate, own, type Cal, type FieldValue } from "./model.ts";
import { formatValue, isoCal, normaliseDate, sameWritten, typedProblem } from "./formcalc.ts";
import type { FormField, FormWidget } from "./form.ts";

/** Check a value against a field; returns the value to store (dates written the field's way), or why it's refused. */
export function checkValue(f: FormField, v: FieldValue, lenient = false, iso = false): { ok: FieldValue; widget?: number } | { why: string } {
  if (f.calc) return { why: "it's worked out from other fields (its total is calculated when the others are filled)" };
  if (f.readOnly) return { why: f.rich ? "it holds formatted (rich) text, which isn't edited here" : "it's read-only" };
  if (f.type === "signature") return { why: "it's a signature field: signing is separate" };
  if (f.type === "text") {
    if (typeof v !== "string") return { why: "it takes text" };
    // an agent's fill (`iso`): a date or time field takes YYYY-MM-DD (or YYYY-MM-DDTHH:MM) too, written its own way
    const dt = f.format?.kind === "date" || f.format?.kind === "time" ? f.format : f.keystroke?.kind === "date" || f.keystroke?.kind === "time" ? f.keystroke : undefined;
    let viaIso = false;
    if (iso && dt && (dt.kind === "date" || dt.kind === "time")) {
      const want = isoCal(v);
      if (want === null) return { why: `"${v}" isn't a real date (YYYY-MM-DD, or the field's own ${dt.fmt})` };
      if (want) {
        // (round 22) it goes in only when what it's written as reads back, through Acrobat's reading, as that very date:
        // compared as dates (year, month, day, time: each part the pattern writes), never as strings
        const w = formatDate(want, dt.fmt), back = acrobatDate(w, dt.fmt);
        const p2 = (n: number) => String(n).padStart(2, "0"), isoOf = (c: Cal) => `${c.y}-${p2(c.mo)}-${p2(c.d)}${/[HhM]/.test(dt.fmt) ? `T${p2(c.H)}:${p2(c.M)}` : ""}`;
        if (!back || !sameWritten(back, want, dt.fmt)) return { why: `"${v}" is written ${w} in this field, which Acrobat reads as ${back ? `${formatDate(back, dt.fmt)} (${isoOf(back)})` : "no date"}: a date goes in only when it reads back as itself` };
        v = w; viaIso = true;
      }
    }
    if (!f.multiline && /\n/.test(v)) { if (lenient) v = v.replace(/\s*\n\s*/g, " "); else return { why: "it's a one-line field" }; }
    // (round 17's follow-up) a real constraint is refused on screen too (the editor shows it at the field as it's
    // typed: typedProblem): too long for its /MaxLen or its comb's boxes, or not what its standard format takes
    // (round 19) a date from ISO is already checked as the whole date it is, and written the field's way: it isn't read
    // again against this year (29 February 2024 in a pattern without a year)
    const bad = typedProblem(v, viaIso ? { ...f, format: undefined, keystroke: undefined } : f), ks = f.keystroke ?? f.format;
    if (bad) return { why: bad };
    return { ok: !viaIso && (ks?.kind === "date" || ks?.kind === "time") ? normaliseDate(v, ks.fmt) : v };
  }
  if (f.type === "checkbox") {
    if (typeof v === "boolean") return { ok: v };
    if (typeof v === "string") { const s = v.trim().toLowerCase(); if (["yes", "true", "on", "x", "1", "checked"].includes(s) || f.widgets.some((w) => w.on?.toLowerCase() === s)) return { ok: true }; if (["no", "false", "off", "0", "", "unchecked"].includes(s)) return { ok: false }; }
    return { why: "it's a check box: give true or false" };
  }
  if (f.type === "radio") {
    if (typeof v !== "string") return { why: "it's a set of choices: give one of them" };
    if (v === "") return f.noToggleOff && f.value ? { why: "once one of its buttons is on, one has to stay on" } : { ok: "" };
    // (round 19) a choice is a widget: "#2" names one by its index; else its own label, or its state when no other
    // widget has that state (one two share picks the one on now, else the first)
    const only = <T,>(l: T[]) => (l.length === 1 ? l[0] : undefined), lc = v.toLowerCase();
    const w = (/^#\d+$/.test(v) ? f.widgets.find((x) => x.index === +v.slice(1)) : undefined)
      ?? only(f.widgets.filter((x) => x.label === v)) ?? only(f.widgets.filter((x) => x.on === v))
      ?? (f.widgets.some((x) => x.on === v) ? f.widgets.find((x) => x.on === v && x.index === f.picked) ?? f.widgets.find((x) => x.on === v) : undefined)
      ?? only(f.widgets.filter((x) => x.label?.toLowerCase() === lc)) ?? f.widgets.find((x) => x.on?.toLowerCase() === lc);
    return w ? { ok: w.on!, widget: w.index } : { why: `"${v}" isn't one of its choices (${[...new Set(f.widgets.map((x) => x.label ?? x.on))].join(", ")})` };
  }
  const opts = f.options ?? [], labels = f.labels ?? opts;
  const pick = (s: string) => { const i = opts.indexOf(s) >= 0 ? opts.indexOf(s) : labels.indexOf(s) >= 0 ? labels.indexOf(s) : labels.findIndex((l) => l.toLowerCase() === s.toLowerCase()); return i >= 0 ? opts[i] : null; };
  if (f.type === "dropdown") {
    if (typeof v !== "string") return { why: "it takes one of its choices" };
    if (v === "") return { ok: "" };
    const p = pick(v);
    return p !== null ? { ok: p } : f.editable ? { ok: v } : { why: `"${v}" isn't one of its choices (${labels.slice(0, 12).join(", ")}${labels.length > 12 ? "…" : ""})` };
  }
  const list = Array.isArray(v) ? v : typeof v === "string" ? (v ? [v] : []) : null;
  if (!list) return { why: "it takes one or more of its choices" };
  if (list.length > 1 && !f.multi) return { why: "only one of its choices can be picked" };
  const got = list.map(pick);
  const badOne = list.find((_, i) => got[i] === null);
  return badOne !== undefined ? { why: `"${badOne}" isn't one of its choices` } : { ok: got as string[] };
}

/** What a value does when it goes into a field (fillForm's one rule): taken (written the field's way, and which
 *  button), passed over (on screen, a read-only or worked-out field: worked out again below what was typed, as
 *  Acrobat does), or refused, saying why. `strict` is pdf.fill's; a save is not strict. */
export function intake(f: FormField, v: FieldValue, o: { strict?: boolean; iso?: boolean } = {}): { ok: FieldValue; widget?: number } | { why: string } | { skip: true } {
  const c = checkValue(f, v, o.strict === false, !!o.iso);
  return "why" in c && o.strict === false && (f.readOnly || f.calc) ? { skip: true } : c;
}

const isPick = (v: unknown): v is string => typeof v === "string" && /^#\d+$/.test(v);
/** Whether a radio state is one two or more of the field's buttons share (round 22: every button counts, hidden ones and
 *  ones on pages being deleted too, as the save, which puts values in before the pages are arranged, sees them): a
 *  choice of it is its button, "#<index>", which the save finds whatever else shares it. */
export const sharedState = (f: FormField, state: string) => !!f.shared?.includes(state) || f.widgets.filter((w) => w.on === state).length > 1;
/** Whether a radio button is on for a value (round 19: a button is its own choice, "#<its index>"; a state no other
 *  button has turns that one on; one two share turns on the field's picked one if it's one of them, else the first;
 *  RadiosInUnison turns on every button with it, named by any of them). */
export function radioOn(f: FormField, w: FormWidget, value: FieldValue | undefined): boolean {
  if (typeof value !== "string" || !w.on) return false;
  if (isPick(value)) { const n = f.widgets.find((x) => `#${x.index}` === value); return !!n && (n === w || (!!f.unison && n.on === w.on)); } // (in unison, every button with its state)
  if (value !== w.on) return false;
  const sharers = f.widgets.filter((x) => x.on === w.on);
  return sharers.length === 1 || !!f.unison || (f.picked !== undefined && sharers.some((x) => x.index === f.picked) ? f.picked === w.index : sharers[0]?.index === w.index);
}
/** The field holding an editor value: a radio's "#n" is button n's state, picked; a state, the button it turns on. */
export function fieldAs(f: FormField, v: FieldValue | undefined): FormField {
  if (v === undefined) return f;
  if (f.type !== "radio") return { ...f, value: v };
  if (isPick(v)) { const w = f.widgets.find((x) => `#${x.index}` === v); return { ...f, value: w?.on ?? "", picked: w?.on ? w.index : undefined }; }
  const on = f.widgets.find((x) => radioOn(f, x, v));
  return { ...f, value: v, picked: on?.index ?? f.picked };
}
export const valueOf = (f: FormField, screen: Record<string, FieldValue>): FieldValue => own(screen, f.name) ?? f.value;
/** The buttons a value turns on, by index. */
const onOf = (f: FormField, v: FieldValue | undefined) => f.widgets.filter((w) => radioOn(f, w, v)).map((w) => w.index ?? -1);
/** What a text or choice field's widgets show for its value (the appearance generator draws exactly this, form.ts):
 *  the formatted value (a number's commas, a date written its way), stars for a password, a choice's label; `red`: a
 *  negative number its format shows in red. */
export function shownOf(f: FormField): { shown: string; red: boolean } {
  if (f.type === "text") { const v = String(f.value ?? ""); const fv = formatValue(v, f.format); return { shown: f.password ? "*".repeat(Array.from(v).length) : fv.text, red: fv.red }; }
  if (f.type === "dropdown") { const v = String(f.value ?? ""), i = (f.options ?? []).indexOf(v); return { shown: i >= 0 ? (f.labels ?? f.options ?? [])[i] : v, red: false }; }
  return { shown: "", red: false };
}
/** How a field shows: the words a person reads in it, and whether they're red. */
export type Look = { text: string; red: boolean };
/** How a field shows a value (its own when none is given): a text or choice field as its appearance draws it
 *  (`shownOf`), a check box ticked or not, a radio button by its label (numbered when two share one), a list's labels. */
export function lookAs(f: FormField, v?: FieldValue): Look {
  const val = v === undefined ? f.value : v;
  if (f.type === "checkbox") return { text: val === true ? "ticked" : "not ticked", red: false };
  if (f.type === "radio") {
    const on = f.widgets.filter((w) => radioOn(f, w, val));
    if (!on.length) return { text: "none picked", red: false };
    const name = (w: FormWidget) => w.label || w.on || "", lab = name(on[0]), twins = f.widgets.filter((x) => name(x) === lab);
    return { text: twins.length === on.length ? lab : `${lab} (button${on.length > 1 ? "s" : ""} ${on.map((w) => f.widgets.indexOf(w) + 1).join(", ")})`, red: false }; // (two buttons both "Yes": which one)
  }
  if (f.type === "list") { const opts = f.options ?? [], label = (s: string) => { const i = opts.indexOf(s); return i >= 0 ? f.labels?.[i] ?? s : s; }; return { text: (Array.isArray(val) ? val : typeof val === "string" && val ? [val] : []).map(label).join(", "), red: false }; }
  if (f.type === "signature") return { text: "", red: false };
  const { shown, red } = shownOf({ ...f, value: val ?? "" });
  return { text: shown, red };
}
/** What a field holds, for telling two apart: the value, and for a radio the buttons that are on. */
const heldAs = (f: FormField, v: FieldValue | undefined) => JSON.stringify(f.type === "radio" ? onOf(f, v === undefined ? f.value : v) : f.type === "checkbox" ? (v === undefined ? f.value : v) === true : v === undefined ? f.value : v);

/** Everything a preview is worked out against (round 21), as one string: this opening of the file, its revision and
 *  size, every pending value as it is (valid or not), and the pages as they'll be saved (deleted, moved, put in). */
export const fillBase = (session: string, rev: string, size: number, form: Record<string, FieldValue>, pages: { src: string; index: number }[]) =>
  JSON.stringify([session, rev, size, form, pages.map((p) => [p.src, p.index])]);

/** One field of a fill: what it shows now and after (and whether red), the value the editor would hold, or why it
 *  won't take it. */
export type FillRow = { name: string; before: string; after: string; beforeRed?: boolean; afterRed?: boolean; value?: FieldValue; refused?: string; same?: boolean };
export type FillPreview = { rows: FillRow[]; calculated: { name: string; before: string; after: string; beforeRed?: boolean; afterRed?: boolean }[]; warnings: string[]; blocked: { name: string; why: string }[] };
/** The form as a save would leave it (ops.ts formResult): each field as read back from the saved copy (hidden ones
 *  too) and how it shows; what a save would refuse; the fields deleted pages take with them. */
export type FormResult = { fields: Record<string, { field: FormField; look: Look }>; refused: { name: string; why: string }[]; gone: string[] };
/** The form after a fill: each row that changes something, as the editor puts it in (the one function both use). */
export const fillInto = (form: Record<string, FieldValue>, rows: FillRow[]): Record<string, FieldValue> => rows.reduce((x, r) => (r.value === undefined || r.same ? x : { ...x, [r.name]: r.value }), form);
/** A fill's values checked against the form as a save would leave it now (`now`, so a field's value and which button
 *  is on are what the screen shows): each as pdf.fill checks it (strict, dates as YYYY-MM-DD too), and the value it
 *  becomes the one a click would put there ("#n" for a button sharing its state); a field whose page is being deleted
 *  can't take one. */
export function fillRows(now: FormResult, values: Record<string, FieldValue>): FillRow[] {
  return Object.entries(values).map(([name, v]) => {
    const here = own(now.fields, name);
    if (!here) return { name, before: "", after: "", refused: now.gone.includes(name) ? "its page is being deleted (Delete pages), so a save takes the field with it" : "there's no field by that name" };
    const f = here.field, was = here.look, c = intake(f, v, { iso: true });
    if (!("ok" in c)) return { name, before: was.text, after: was.text, beforeRed: was.red, afterRed: was.red, refused: "why" in c ? c.why : "it isn't filled here" };
    const value = f.type === "radio" && c.ok && c.widget !== undefined && !f.unison && sharedState(f, c.ok as string) ? `#${c.widget}` : c.ok; // (as a click on that button puts it)
    return { name, before: was.text, after: was.text, beforeRed: was.red, afterRed: was.red, value };
  });
}
/** The preview from the form before and after the fill, both as a save leaves them: each row's after (a field that's
 *  gone with its page refused), "the same" when it shows and holds the same (the button that's on, not only its
 *  words), every total that changes, and what a save would refuse that the fill leaves on screen (blocked). */
export function settlePreview(rows: FillRow[], before: FormResult, after: FormResult, form: Record<string, FieldValue> = {}): FillPreview {
  const out = rows.map((r) => ({ ...r }));
  for (const r of out) {
    if (r.value === undefined) continue;
    const a = own(after.fields, r.name), b = own(before.fields, r.name);
    if (!a || !b) { r.refused = "its page is being deleted (Delete pages), so a save takes the field with it"; delete r.value; continue; }
    r.after = a.look.text; r.afterRed = a.look.red;
    // (round 21) the same only when it shows and holds the same and the editor holds nothing else for it (a value on
    // screen a save turns down isn't in the save's form: a fill of the file's own value still puts it right)
    if (r.after === r.before && r.afterRed === r.beforeRed && heldAs(a.field, a.field.value) === heldAs(b.field, b.field.value) && (own(form, r.name) === undefined || JSON.stringify(own(form, r.name)) === JSON.stringify(r.value))) r.same = true;
  }
  const calculated = Object.values(after.fields).filter((a) => a.field.calc).flatMap((a) => {
    const b = own(before.fields, a.field.name);
    return !b || (a.look.text === b.look.text && a.look.red === b.look.red && heldAs(a.field, a.field.value) === heldAs(b.field, b.field.value)) ? [] : [{ name: a.field.name, before: b.look.text, after: a.look.text, beforeRed: b.look.red, afterRed: a.look.red }];
  });
  const filled = new Set(out.filter((r) => r.value !== undefined && !r.same).map((r) => r.name));
  const warnings = Object.values(after.fields).some((a) => a.field.scripted?.includes("calculate")) ? ["Some fields are worked out by scripts the OS doesn't run; their values aren't updated."] : [];
  return { rows: out, calculated, warnings, blocked: after.refused.filter((x) => !filled.has(x.name)) };
}
