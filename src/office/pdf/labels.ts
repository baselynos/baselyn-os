// The words a person reads as a form field's label (no DOM, no PDF library: shared by the agent forms API, agentform.ts,
// and the PDF helper panel, helper.ts): on its line to the left, else just above it; a check box's or radio button's to
// its right first; a radio group's own label never one of its buttons'.
import type { FieldValue, Rect } from "./model.ts";
import type { FormField } from "./form.ts";

/** The words printed on a page, each run where it is (user space; y its baseline). */
export type Words = { str: string; x: number; y: number; w: number; h: number }[];
const clean = (s: string) => s.replace(/\s+/g, " ").replace(/[\s:*_.]+$/, "").replace(/^[\s*]+/, "").trim().slice(0, 100);
/** The printed words a person reads as a widget's label: on its line to the left, else just above it; for a check box
 *  or radio button, on its line to the right first. */
export function labelFor(ws: Words, r: Rect, side: "left" | "right" | "group", skip: Set<string> = new Set()): string {
  const mid = r[1] + r[3] / 2, top = r[1] + r[3];
  ws = ws.filter((t) => !skip.has(clean(t.str)));
  const line = ws.filter((t) => t.y - t.h * 0.3 <= mid + 2 && t.y + t.h * 0.9 >= mid - 2);
  const right = line.filter((t) => t.x >= r[0] + r[2] - 2 && t.x - (r[0] + r[2]) < 160).sort((a, b) => a.x - b.x)[0];
  const left = line.filter((t) => t.x + t.w <= r[0] + 3 && r[0] - (t.x + t.w) < 220).sort((a, b) => b.x + b.w - (a.x + a.w))[0];
  const above = ws.filter((t) => t.y >= top - 2 && t.y - top < 30 && t.x < r[0] + r[2] && t.x + t.w > r[0] - 10).sort((a, b) => a.y - b.y || Math.abs(a.x - r[0]) - Math.abs(b.x - r[0]))[0];
  const pick = side === "right" ? right ?? left ?? above : side === "group" ? left ?? above : left ?? above ?? right; // (a radio group's own label: never one of its buttons')
  return pick ? clean(pick.str) : "";
}

export type AgentField = {
  name: string; type: FormField["type"]; label: string; page: number; rect: Rect;
  value: FieldValue; required: boolean; readOnly: boolean;
  choices?: { value: string; label: string }[];
  maxLength?: number; comb?: boolean; multiline?: boolean; format?: string; calculated?: boolean; scripted?: string[];
  /** a date or time field: the pattern it's shown and stored in (mm/dd/yyyy, h:MM tt…), and that pdf.fill takes ISO
   *  (YYYY-MM-DD, or YYYY-MM-DDTHH:MM) for it too and writes it in that pattern */
  pattern?: string; iso?: boolean;
  /** the bounds a number must keep to (AFRange_Validate, both inclusive) */
  range?: { lo?: number; hi?: number };
  /** every page a widget of it is on, when that's more than one */
  pages?: number[];
};
const pretty = (name: string) => name.split(".").pop()!.replace(/\[\d+\]/g, "").replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
/** A field as an agent (pdf.fields) and the helper panel read it: its name, type, the label printed beside it (its
 *  tooltip first), choices with their values and labels (one a radio button), current value, required and read-only,
 *  its page and place, MaxLen and comb, a date or time field's pattern (ISO taken too), its range, and whether it's
 *  worked out or run by a script. `text`: each page's words. */
export function describeField(f: FormField, text: Words[]): AgentField {
    const w = f.widgets[0], ws = w ? text[w.page] ?? [] : [];
    // a radio group's buttons are each read on their own page, and the group's own label is never one of theirs
    // (round 19) one choice a button, each with its own label: its value is its state, or "#<widget index>" when another
    // button has the same state (pdf.fill takes either, or the label)
    const choices = f.type === "radio" ? f.widgets.map((x) => ({ value: f.widgets.filter((y) => y.on === x.on).length > 1 && !f.unison ? `#${x.index}` : x.on ?? "", label: (x.label && x.label !== x.on ? x.label : labelFor(text[x.page] ?? [], x.rect, "right")) || x.on || "" })).filter((c, i, l) => l.findIndex((o) => o.value === c.value) === i) : undefined;
    const label = f.tooltip || (w && labelFor(ws, w.rect, f.type === "checkbox" ? "right" : f.type === "radio" ? "group" : "left", new Set(choices?.map((c) => c.label)))) || pretty(f.name);
    const a: AgentField = { name: f.name, type: f.type, label, page: (w?.page ?? -1) + 1, rect: w?.rect ?? [0, 0, 0, 0], value: f.value, required: f.required, readOnly: f.readOnly };
    const on = [...new Set(f.widgets.map((x) => x.page + 1))];
    if (on.length > 1) a.pages = on; // (a field with widgets on several pages: one value shows on each)
    if (choices) a.choices = choices;
    if (f.type === "dropdown" || f.type === "list") a.choices = (f.options ?? []).map((v, i) => ({ value: v, label: f.labels?.[i] ?? v }));
    if (f.maxLength !== undefined) a.maxLength = f.maxLength;
    if (f.comb) a.comb = true;
    if (f.multiline) a.multiline = true;
    const fm = f.format ?? f.keystroke;
    if (fm && (fm.kind === "date" || fm.kind === "time")) { a.pattern = fm.fmt; a.iso = true; }
    if (fm) a.format = fm.kind === "date" ? `date, written ${fm.fmt} (give it that way, or as YYYY-MM-DD)` : fm.kind === "number" ? `number, ${fm.dec} decimal place${fm.dec === 1 ? "" : "s"}${fm.curr ? `, shown with ${fm.curr}` : ""}` : fm.kind === "percent" ? "percent (give 0.25 for 25%)" : fm.kind === "time" ? `time, written ${fm.fmt} (give it that way, or as YYYY-MM-DDTHH:MM)` : typeof fm.style === "number" ? ["5-digit ZIP code", "ZIP+4 code", "phone number", "Social Security number"][fm.style] ?? "special" : `pattern ${fm.style}`;
    if (f.range) a.range = f.range; // (AFRange_Validate: pdf.fill refuses a number outside it)
    if (f.calc) a.calculated = true;
    if (f.scripted?.length) a.scripted = f.scripted;
    return a;
}
