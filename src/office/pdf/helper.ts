// The PDF helper panel (helperui.tsx), the part with no DOM and no PDF library, shared with the server
// (server/office-pdf-helper.ts): what goes to the helper (the PDF's words page by page up to a cap, one page's words,
// the form's fields as pdf.fields describes them: labels.ts describeField), and what comes back read strictly: a fill
// is a JSON object of field name → value for the fields sent (nothing else is taken), redaction suggestions a JSON list
// of words that really are in the PDF. The helper never signs, never touches a CAC, never flattens and never redacts:
// a fill is shown field by field and goes in through the form's own path (formview.ts previewFill: worked out by the code that applies it) as one
// undoable edit, and
// a redaction suggestion only marks words for the owner to review in the Redact panel.
import { put, type FieldValue } from "./model.ts";
import type { AgentField, Words } from "./labels.ts";

export const TEXT_MAX = 60_000, PAGE_MAX = 20_000, QUESTION_MAX = 4_000, FIELDS_MAX = 400, REDACT_MAX = 40;
export const ACTIONS = {
  summarise: { label: "Summarise" },
  page: { label: "Explain this page" },
  form: { label: "What's this form asking for" },
  fill: { label: "Fill this form from what I tell you" },
  redact: { label: "Find what to redact" },
} as const;
export type Action = keyof typeof ACTIONS;

/** The PDF's words as the helper reads them: "— Page N —" and its words, page by page, cut at a page's end at `cap`
 *  characters, saying how many pages went. */
export function docText(pages: string[], cap = TEXT_MAX): { text: string; pages: number; total: number; cut: boolean; length: number } {
  const parts: string[] = [];
  let used = 0, sent = 0, cut = false, full = 0;
  const each = pages.map((p, i) => `— Page ${i + 1} —\n${p.replace(/[ \t]+/g, " ").trim()}`);
  for (const part of each) full += part.length + 1;
  for (const part of each) {
    if (used + part.length > cap) { cut = true; if (!parts.length) { parts.push(part.slice(0, cap)); sent = 1; } break; } // (a first page longer than the cap: its start)
    parts.push(part); used += part.length + 1; sent++;
  }
  return { text: parts.join("\n"), pages: sent, total: pages.length, cut, length: Math.max(0, full - 1) };
}

/** pdf.js text content's items as the words on a page (where each run sits), for the labels. */
export function wordsOf(items: unknown[]): Words {
  return (items as { str?: string; transform?: number[]; width?: number; height?: number }[]).filter((t) => t.str?.trim() && t.transform).map((t) => ({ str: t.str!.trim(), x: t.transform![4], y: t.transform![5], w: t.width ?? 0, h: t.height || Math.hypot(t.transform![2], t.transform![3]) || 10 }));
}

/** The fields as the helper reads them: one JSON line a field (the facts pdf.fields gives an agent). */
export function fieldsText(fields: AgentField[]): string {
  return fields.slice(0, FIELDS_MAX).map((f) => JSON.stringify({
    name: f.name, type: f.type, label: f.label, page: f.page, value: f.value,
    ...(f.choices ? { choices: f.choices } : {}), ...(f.maxLength !== undefined ? { maxLength: f.maxLength } : {}), ...(f.comb ? { comb: true } : {}),
    ...(f.pattern ? { pattern: f.pattern, iso: true } : {}), ...(f.format ? { format: f.format } : {}), ...(f.range ? { range: f.range } : {}),
    ...(f.required ? { required: true } : {}), ...(f.readOnly ? { readOnly: true } : {}), ...(f.calculated ? { calculated: true } : {}),
  })).join("\n");
}

/** The JSON in a helper's answer: the whole answer, or what's between its first `{` / `[` and the last matching
 *  bracket (code fences and words around it left out). */
function jsonIn(text: string, open: "{" | "["): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(t); } catch { /* look inside */ }
  const close = open === "{" ? "}" : "]", a = t.indexOf(open), b = t.lastIndexOf(close);
  if (a < 0 || b <= a) return undefined;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return undefined; }
}
/** A fill check's answer (round 22: async results never replace newer state): it's put in only while it's still the
 *  latest check asked of that fill (`asking`) and the owner edited nothing since it was asked (`gen`); otherwise the
 *  fill stays exactly as it is now: a later check's own answer is still to come, and an edited fill stays stale, with
 *  its new values, for Check again. Never the fill as it was when the check began. */
export function settleCheck<F extends { gen: number; asking?: number; checking?: boolean }>(now: F | undefined, ask: number, gen: number, answer: Partial<F>): F | undefined {
  if (!now || now.asking !== ask) return now;
  if (now.gen !== gen) return { ...now, checking: false, asking: undefined };
  return { ...now, ...answer, checking: false, asking: undefined };
}
/** A fill the helper proposes: a JSON object of field name → value (text, true / false, or a list for a list box).
 *  Only fields that were sent are taken; any other name is listed apart. */
export function parseFill(text: string, names: Iterable<string>): { values: Record<string, FieldValue>; unknown: string[] } | { problem: string } {
  const o = jsonIn(text, "{"), known = new Set(names);
  if (!o || typeof o !== "object" || Array.isArray(o)) return { problem: "The helper didn't answer with a fill (a JSON object of field name → value). Ask again." };
  const values: Record<string, FieldValue> = {}, unknown: string[] = [];
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (!known.has(k)) { unknown.push(k); continue; }
    if (typeof v === "string") put(values, k, v.slice(0, 2_000)); // (round 22: defined, never assigned: a field may be called "__proto__")
    else if (typeof v === "boolean") put(values, k, v);
    else if (typeof v === "number" && Number.isFinite(v)) put(values, k, String(v));
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) put(values, k, (v as string[]).slice(0, 50));
    else if (v === null) continue; // (the helper left it: nothing to fill)
    else unknown.push(k);
  }
  return { values, unknown };
}
const fold = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
/** Redaction suggestions: a JSON list of { text, why }, each the exact words as the PDF has them. Only words that
 *  really are in the PDF's words are kept (`dropped` counts the rest), at most REDACT_MAX, each once. */
export function parseRedact(text: string, doc: string): { items: { text: string; why: string }[]; dropped: number } | { problem: string } {
  const a = jsonIn(text, "[");
  if (!Array.isArray(a)) return { problem: "The helper didn't answer with a list of words to redact. Ask again." };
  const hay = fold(doc), seen = new Set<string>(), items: { text: string; why: string }[] = [];
  let dropped = 0;
  for (const x of a) {
    const t = typeof x === "string" ? x : x && typeof x === "object" && typeof (x as { text?: unknown }).text === "string" ? (x as { text: string }).text : "";
    const why = x && typeof x === "object" && typeof (x as { why?: unknown }).why === "string" ? (x as { why: string }).why.slice(0, 200) : "";
    const k = fold(t);
    if (k.length < 2 || !hay.includes(k)) { if (t) dropped++; continue; }
    if (seen.has(k) || items.length >= REDACT_MAX) continue;
    seen.add(k); items.push({ text: t.trim().slice(0, 200), why });
  }
  return { items, dropped };
}
