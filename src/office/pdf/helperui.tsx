// The helper panel beside the pages, as Documents and Spreadsheets have one: ask the helper the owner picks (HelperPick:
// only the helpers that work on this OS) about the PDF, or have it summarise it, explain the page on screen, say what
// its form is asking for, fill the form from what the owner tells it, or find what to redact. The preview is the
// change: a fill is worked out by the save itself (ops.ts previewFill, round 21: the save's form and page steps run on a
// copy before and after it, every field read back, hidden ones too, shown as its appearance is drawn, red too) and shown
// field by field, each raw value editable, every total it changes too; nothing hidden goes in, it goes in as one edit
// (one Undo takes it back) and only while everything it read is as it was (the base is this opening of the file, its
// revision, every pending value and the page edits). Anything else shows it as stale, with only Check again: a file
// reopened never inherits a fill that could go in. A value on screen that a save would refuse blocks it, named. A redaction suggestion only marks words in the Redact panel for the owner to look at; the helper never
// redacts, never signs, never touches a CAC and never flattens. The PDF goes to that helper only
// (server/office-pdf-helper.ts), and the panel says what went. What it holds is kept per document while the OS is open
// in this tab.
import { lazy, Suspense, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Copy, Loader2, Send, X } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../components/HelperPick";
import { copyText, IconButton } from "../../components/ui";
import { post } from "../../lib/api";
import { isDemo } from "../../lib/demo-mode";
import { own, type FieldValue } from "./model.ts";
import type { AgentField } from "./labels.ts";
import type { FillPreview, FillRow } from "./formview.ts";
import { ACTIONS, docText, fieldsText, settleCheck, type Action } from "./helper.ts";

// the dictation mic (Documents' own), loaded only when the panel shows
const MicButton = lazy(() => import("../doc/dictate").then((m) => ({ default: m.MicButton })));

type Sent = { chars: number; of: number; pages: number; totalPages: number; cut: boolean; page: number | null; fields: number };
type Answer = { text: string; values?: Record<string, FieldValue>; unknown?: string[]; items?: { text: string; why: string }[]; dropped?: number; by: string; via: string; note: string | null; sent: Sent };
/** A fill. `gen` counts the owner's edits to its values, `asking` names the check under way: (round 22) a check's
 *  answer is put in only while it's still the latest one asked and nothing was edited since it was asked. */
type Fill = { proposals: Record<string, FieldValue>; fields: AgentField[]; gen: number; asking?: number; preview?: FillPreview; base?: string; stale?: boolean; checking?: boolean; done?: number; note?: string; error?: string };
let asks = 0;
type Redact = { items: { text: string; why: string; on: boolean }[]; marked?: number; busy?: boolean };
type Turn = { id: number; question?: string; action?: Action; answer?: Answer; error?: string; busy: boolean; fill?: Fill; redact?: Redact };
type Kept = { turns: Turn[]; q: string; seq: number; on: Set<() => void> };
const KEPT = new Map<string, Kept>();
function keptFor(loc: string): Kept {
  let k = KEPT.get(loc);
  if (k) KEPT.delete(loc); else k = { turns: [], q: "", seq: 0, on: new Set() };
  KEPT.set(loc, k);
  while (KEPT.size > 24) KEPT.delete(KEPT.keys().next().value!);
  return k;
}
const VIA_KEY = "bwos.pdf.helper";
const viaSaved = () => { try { return localStorage.getItem(VIA_KEY) ?? ""; } catch { return ""; } };

export type PdfHelperProps = {
  name: string; loc: string; shown: boolean; canEdit: boolean; signed: boolean; hasForm: boolean;
  /** the page on screen, as the pages are now */
  current: number;
  /** every page's words, in the order the pages are now */
  readPages: () => Promise<string[]>;
  /** the form's fields as pdf.fields describes them (labels.ts describeField) */
  describe: () => Promise<AgentField[]>;
  /** a fill worked out on a copy against the form as it is now; `base` says what the form was */
  preview: (values: Record<string, FieldValue>) => Promise<{ preview: FillPreview; base: string }>;
  /** everything a fill reads, as it is now (a preview stands only while this is what it was worked out against) */
  base: string;
  /** a previewed fill put in as one undoable edit; false when it couldn't be */
  applyFill: (rows: FillRow[]) => boolean;
  /** words marked in the Redact panel for the owner to review; how many places */
  markForReview: (words: string[]) => Promise<number>;
  onError: (m: string) => void;
};

export function PdfHelper(p: PdfHelperProps) {
  const [via, setViaState] = useState(viaSaved);
  const setVia = (v: string) => { setViaState(v); try { localStorage.setItem(VIA_KEY, v); } catch { /* private mode */ } };
  const [model, setModel] = useModel(via);
  const box = useMemo(() => keptFor(p.loc), [p.loc]);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { box.on.add(redraw); return () => { box.on.delete(redraw); }; }, [box]);
  const keep = (patch: Partial<Kept>) => { Object.assign(box, patch); for (const f of box.on) f(); };
  const update = (id: number, patch: Partial<Turn> | ((t: Turn) => Partial<Turn>)) => keep({ turns: box.turns.map((t) => (t.id === id ? { ...t, ...(typeof patch === "function" ? patch(t) : patch) } : t)) });
  const now = useRef(p); now.current = p;
  const list = useRef<HTMLDivElement>(null);
  const settled = box.turns.filter((t) => !t.busy).length;
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }); }, [box.turns.length, settled]);
  const helpers = useThinkers(), who = helpers?.find((h) => h.id === via);
  const keeps = !who ? null : via === "codex" || via === "claude" ? `${who.name} doesn't keep this: nothing of the PDF is saved once it answers.` : `${who.name} keeps this conversation, like a chat with ${who.name}. Codex and Claude don't keep it.`;

  const fillOf = (id: number) => box.turns.find((t) => t.id === id)?.fill;
  /** Work a fill out on a copy (again), against the form as it is now. (round 22) It reads the fill as it is when it's
   *  asked, and its answer goes in only if it's the latest check of that fill and the owner edited nothing since: else
   *  the fill stays as it is now (edited, so stale: Check again works it out), never as it was when the check began. */
  const check = async (id: number, note?: string) => {
    const f0 = fillOf(id);
    if (!f0) return;
    const ask = ++asks, gen = f0.gen, proposals = f0.proposals;
    update(id, (t) => (t.fill ? { fill: { ...t.fill, checking: true, asking: ask, error: undefined } } : {}));
    try {
      const { preview, base } = await now.current.preview(proposals);
      update(id, (t) => ({ fill: settleCheck(t.fill, ask, gen, { preview, base, stale: false, note }) }));
    } catch (e: any) { update(id, (t) => ({ fill: settleCheck(t.fill, ask, gen, { error: e?.message ?? String(e) }) })); }
  };
  const send = async (turn: { question?: string; action?: Action }) => {
    const id = ++box.seq, P = now.current;
    keep({ turns: [...box.turns, { id, ...turn, busy: true }] });
    try {
      const all = await P.readPages(), doc = docText(all);
      const fields = turn.action === "form" || turn.action === "fill" ? await P.describe() : [];
      const page = turn.action === "page" ? { n: P.current + 1, text: (all[P.current] ?? "").slice(0, 20_000) } : undefined;
      const a: Answer = isDemo() ? canned(turn.action, doc, fields) : await post<Answer>("/os/api/office/pdf-helper", {
        via, model, ...turn, name: P.name, text: doc.text, textLength: doc.length, pages: doc.pages, totalPages: doc.total, page,
        fields: fields.length ? fieldsText(fields).split("\n").map((l) => JSON.parse(l)) : undefined,
      });
      const patch: Partial<Turn> = { busy: false, answer: a };
      if (turn.action === "redact" && a.items) patch.redact = { items: a.items.map((x) => ({ ...x, on: true })) };
      update(id, patch);
      if (turn.action === "fill" && a.values) { update(id, { fill: { proposals: a.values, fields, gen: 0 } }); await check(id); }
    } catch (e: any) { update(id, { busy: false, error: e?.message ?? String(e) }); }
  };
  const ask = () => { const t = box.q.trim(); if (!t) return; keep({ q: "" }); void send({ question: t }); };
  const fillFrom = () => {
    const t = box.q.trim();
    if (!t) { p.onError("Say in the box what to fill in (your name, the date, what goes where), then press Fill this form."); return; }
    keep({ q: "" }); void send({ question: t, action: "fill" });
  };
  // a previewed fill goes in exactly as shown, as one edit, only while the form is as it was when it was worked out
  const putFill = async (t: Turn) => {
    const f = fillOf(t.id); // (as it is now, not as it was drawn)
    if (!f || !f.preview || f.stale || f.checking || f.preview.blocked.length) return;
    if (now.current.base !== f.base) { await check(t.id, "The form changed since this was worked out, so it was worked out again against it as it is now: look it over, then fill."); return; }
    const rows = f.preview.rows.filter((r) => r.value !== undefined && !r.same);
    if (now.current.applyFill(rows)) update(t.id, { fill: { ...f, done: rows.length } });
  };
  const edit = (t: Turn, name: string, v: FieldValue) => update(t.id, (x) => (x.fill ? { fill: { ...x.fill, proposals: { ...x.fill.proposals, [name]: v }, gen: x.fill.gen + 1, stale: true } } : {}));
  // (round 22) what's marked is what was ticked when Mark was pressed; the ticks can't change while it's marking
  const mark = async (t: Turn) => {
    const r = box.turns.find((x) => x.id === t.id)?.redact;
    if (!r || r.busy) return;
    const words = r.items.filter((x) => x.on).map((x) => x.text);
    if (!words.length) return;
    update(t.id, (x) => ({ redact: { ...x.redact!, busy: true } }));
    try { const n = await now.current.markForReview(words); update(t.id, (x) => (x.redact ? { redact: { ...x.redact, busy: false, marked: n } } : {})); }
    catch (e: any) { update(t.id, (x) => (x.redact ? { redact: { ...x.redact, busy: false } } : {})); p.onError(e?.message ?? String(e)); }
  };

  const fillOff = !p.hasForm ? "This PDF has no form fields (Find fields can make a fillable copy first)" : p.signed ? "This PDF is digitally signed: the helper never fills a signed PDF" : !p.canEdit ? "This PDF can't be edited here" : "";
  return (
    <div className="pdf-helper">
      <div className="pdf-helper-who">
        <span className="label">Who helps</span>
        <HelperPick via={via} onVia={setVia} model={model} onModel={setModel} title="Who reads the PDF and answers" />
        {keeps && <div className="pdf-helper-keeps dim">{keeps}</div>}
      </div>
      <div className="pdf-helper-acts" role="group" aria-label="What the helper can do">
        <button className="btn sm" onClick={() => void send({ action: "summarise" })} title="What this PDF is, its main points, and what it asks of the reader">{ACTIONS.summarise.label}</button>
        <button className="btn sm" onClick={() => void send({ action: "page" })} title={`Page ${p.current + 1}, in plain words`}>{ACTIONS.page.label}</button>
        <button className="btn sm" disabled={!p.hasForm} onClick={() => void send({ action: "form" })} title={p.hasForm ? "Each thing the form asks for, by the label a person sees" : "This PDF has no form fields"}>{ACTIONS.form.label}</button>
        <button className="btn sm" disabled={!!fillOff} onClick={fillFrom} title={fillOff || "Say in the box below what to fill in: every value shows here first, field by field, before anything goes in"}>{ACTIONS.fill.label}</button>
        <button className="btn sm" disabled={!p.canEdit} onClick={() => void send({ action: "redact", question: box.q.trim() || undefined })} title="Words a person would want taken out before sharing it: marked in the Redact panel for you to look at. Nothing is taken out until you apply there">{ACTIONS.redact.label}</button>
      </div>
      <div className="pdf-helper-turns" ref={list}>
        {!box.turns.length && <p className="dim pdf-note">The PDF's words go with your question. You see every value before it goes in. The helper never signs, never flattens and never redacts: what it finds to redact is only marked for you to look at.<span className="help">For a form's actions it reads the form's fields too. A fill is one edit, and Undo takes it back.</span></p>}
        {box.turns.map((t) => (
          <div key={t.id} className="pdf-helper-turn">
            <div className="pdf-helper-q">{t.action ? `${ACTIONS[t.action].label}${t.action === "page" ? ` (page ${t.answer?.sent.page ?? p.current + 1})` : t.question ? `: ${t.question}` : ""}` : t.question}</div>
            {t.busy && <div className="dim"><Loader2 size={12} className="spin" /> Working…</div>}
            {t.error && <div className="pdf-helper-err">{t.error}</div>}
            {t.answer && (
              <div className="pdf-helper-a">
                <div className="label">{t.answer.by}</div>
                {t.answer.note && <div className="pdf-note">{t.answer.note}</div>}
                <div className="pdf-note dim">{sentWords(t.answer.sent)}</div>
                {t.fill ? <FillView t={t} moved={!!t.fill.preview && t.fill.done === undefined && t.fill.base !== p.base} onEdit={edit} /> : t.redact ? <RedactView r={t.redact} dropped={t.answer.dropped ?? 0} onToggle={(i) => update(t.id, (x) => ({ redact: { ...x.redact!, items: x.redact!.items.map((y, k) => (k === i ? { ...y, on: !y.on } : y)) } }))} /> : <div className="pdf-helper-text">{t.answer.text}</div>}
                {t.answer.unknown?.length ? <div className="pdf-note dim">Not fields of this form, left out: {t.answer.unknown.join(", ")}.</div> : null}
                <div className="pdf-helper-btns">
                  {t.fill && !t.fill.done && (t.fill.stale || (t.fill.preview && t.fill.base !== p.base) || t.fill.preview?.blocked.length ? <button className="btn sm primary" disabled={t.fill.checking} onClick={() => void check(t.id)} title="Work the fill out again, with your changes, against the form as it is now: nothing goes in until it shows">Check again</button>
                    : t.fill.preview && <button className="btn sm primary" disabled={t.fill.checking || !t.fill.preview.rows.some((r) => r.value !== undefined && !r.same)} onClick={() => void putFill(t)} title="Exactly what's shown, as one edit: Undo takes it back">Fill {t.fill.preview.rows.filter((r) => r.value !== undefined && !r.same).length} field{t.fill.preview.rows.filter((r) => r.value !== undefined && !r.same).length === 1 ? "" : "s"}</button>)}
                  {t.fill?.done !== undefined && <span className="dim">Filled {t.fill.done} field{t.fill.done === 1 ? "" : "s"}. Undo takes {t.fill.done === 1 ? "it" : "them"} back.</span>}
                  {t.redact && t.redact.marked === undefined && t.redact.items.length > 0 && <button className="btn sm primary" disabled={t.redact.busy || !t.redact.items.some((x) => x.on)} onClick={() => void mark(t)} title="Mark every place these words are, in the Redact panel, for you to look at: nothing is taken out until you apply there">Mark {t.redact.items.filter((x) => x.on).length} for review</button>}
                  {t.redact?.marked !== undefined && <span className="dim">Marked {t.redact.marked} place{t.redact.marked === 1 ? "" : "s"} in the Redact panel. Nothing is taken out until you look them over and apply.</span>}
                  {!t.fill && !t.redact && <button className="btn sm" onClick={() => void copyText(t.answer!.text)} title="Copy the answer"><Copy size={12} /> Copy</button>}
                  <IconButton label="Take this off the list" onClick={() => keep({ turns: box.turns.filter((x) => x.id !== t.id) })} icon={<X size={12} />} />
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="pdf-helper-ask">
        <textarea className="textarea" rows={2} value={box.q} placeholder="Ask about this PDF, or say what to fill in…" onChange={(e) => keep({ q: e.target.value })}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(); } }} aria-label="Ask the helper" />
        <div className="pdf-helper-askbtns">
          <Suspense fallback={null}><MicButton where="pdf-helper" shown={p.shown} onText={(t) => keep({ q: box.q.trim() ? `${box.q.trimEnd()} ${t}` : t })} onError={p.onError} /></Suspense>
          <button className="btn sm primary" disabled={!box.q.trim()} onClick={ask} title="Send the question, with the PDF's words, to the helper you picked"><Send size={12} /> Ask</button>
        </div>
      </div>
    </div>
  );
}

/** A fill, field by field: the label a person sees, what it shows now (struck) and what it would show, each value
 *  editable (an edit is worked out again before it can go in), why a field won't take it, and every total it changes. */
function FillView({ t, moved, onEdit }: { t: Turn; moved: boolean; onEdit: (t: Turn, name: string, v: FieldValue) => void }) {
  const f = t.fill!, by = new Map(f.fields.map((x) => [x.name, x])), stale = !!f.stale || moved, blocked = f.preview?.blocked ?? [];
  if (f.error) return <div className="pdf-helper-err">{f.error}</div>;
  if (!f.preview) return <div className="dim"><Loader2 size={12} className="spin" /> Working the fill out on a copy…</div>;
  const rows = f.preview.rows;
  if (!rows.length) return <div className="pdf-helper-text dim">The helper had nothing to fill from what you said.</div>;
  return (
    <div className="pdf-helper-fill">
      {f.note && <div className="pdf-note">{f.note}</div>}
      <table><tbody>
        {rows.map((r) => {
          const fd = by.get(r.name), v = own(f.proposals, r.name);
          return (
            <tr key={r.name} className={r.refused ? "refused" : r.same ? "same" : ""}>
              <th title={r.name}>{fd?.label || r.name}</th>
              <td>
                {fd?.type === "checkbox" ? <input type="checkbox" checked={v === true || v === "true"} disabled={f.done !== undefined} onChange={(e) => onEdit(t, r.name, e.target.checked)} aria-label={fd.label || r.name} />
                  : fd?.choices ? <select className="select sm" value={String(v ?? "")} disabled={f.done !== undefined} onChange={(e) => onEdit(t, r.name, e.target.value)} aria-label={fd.label || r.name}>{!fd.choices.some((c) => c.value === v) && <option value={String(v ?? "")}>{String(v ?? "")}</option>}{fd.choices.map((c) => <option key={c.value} value={c.value}>{c.label || c.value}</option>)}</select>
                  : <input className="input sm" value={Array.isArray(v) ? v.join(", ") : String(v ?? "")} disabled={f.done !== undefined} onChange={(e) => onEdit(t, r.name, e.target.value)} aria-label={fd?.label || r.name} />}
                {!stale && (r.refused ? <div className="pdf-helper-err">Won't take it: {r.refused}</div> : r.same ? <div className="dim">Already so</div> : <div className="pdf-helper-diff"><del style={r.beforeRed ? { color: "#ff0000" } : undefined}>{r.before || "(empty)"}</del> → <ins style={r.afterRed ? { color: "#ff0000" } : undefined}>{r.after || "(empty)"}</ins>{r.afterRed ? <span className="dim"> (red)</span> : null}</div>)}
              </td>
            </tr>
          );
        })}
      </tbody></table>
      {!stale && f.preview.calculated.length > 0 && <div className="pdf-note">Worked out again: {f.preview.calculated.map((c, i) => <span key={c.name}>{i ? "; " : ""}{by.get(c.name)?.label || c.name} <span style={c.beforeRed ? { color: "#ff0000" } : undefined}>{c.before || "(empty)"}</span> → <span style={c.afterRed ? { color: "#ff0000" } : undefined}>{c.after || "(empty)"}</span>{c.afterRed ? " (red)" : ""}</span>)}.</div>}
      {f.stale ? <div className="pdf-note">Changed: Check again works it out before it can go in.</div>
        : moved ? <div className="pdf-note">The form isn't as it was when this was worked out (it was filled in, saved or opened again since): Check again works it out against the form as it is now before anything can go in.</div>
        : blocked.length > 0 && <div className="pdf-helper-err">The form won't save as it is on screen, so nothing can go in yet: {blocked.map((b) => `${by.get(b.name)?.label || b.name} (${b.why})`).join("; ")}. Put {blocked.length === 1 ? "that" : "those"} right on the page, then Check again.</div>}
    </div>
  );
}
function RedactView({ r, dropped, onToggle }: { r: Redact; dropped: number; onToggle: (i: number) => void }) {
  if (!r.items.length) return <div className="pdf-helper-text dim">Nothing found to suggest{dropped ? ` (${dropped} suggestion${dropped === 1 ? "" : "s"} weren't words in this PDF, so they were left out)` : ""}.</div>;
  return (
    <div className="pdf-helper-text pdf-helper-redact">
      {r.items.map((x, i) => <label key={i}><input type="checkbox" checked={x.on} disabled={r.marked !== undefined || !!r.busy} onChange={() => onToggle(i)} /> <b>{x.text}</b>{x.why ? <span className="dim"> · {x.why}</span> : null}</label>)}
      {dropped > 0 && <div className="dim">{dropped} suggestion{dropped === 1 ? " wasn't" : "s weren't"} words in this PDF, so {dropped === 1 ? "it was" : "they were"} left out.</div>}
    </div>
  );
}
const sentWords = (s: Sent) => {
  const parts = [s.page ? `page ${s.page}, ${s.chars.toLocaleString()} characters` : s.chars ? `${s.cut && s.totalPages ? `the first ${s.pages.toLocaleString()} of ${s.totalPages.toLocaleString()} pages` : `the PDF's words (${s.pages.toLocaleString()} page${s.pages === 1 ? "" : "s"})`}, ${s.chars.toLocaleString()} characters` : "", s.fields ? `${s.fields} field${s.fields === 1 ? "" : "s"}` : ""].filter(Boolean);
  return parts.length ? `Sent: ${parts.join("; ")}.` : "Nothing of the PDF was sent.";
};
// demo mode: nothing is sent; an answer like a helper's, made here
function canned(action: Action | undefined, doc: ReturnType<typeof docText>, fields: AgentField[]): Answer {
  const sent: Sent = { chars: doc.text.length, of: doc.length, pages: doc.pages, totalPages: doc.total, cut: doc.cut, page: null, fields: fields.length };
  const note = "Demo mode: a sample answer, made in the browser. Nothing was sent.";
  if (action === "fill") return { text: "{}", values: Object.fromEntries(fields.filter((f) => f.type === "text" && !f.readOnly && !f.calculated).slice(0, 3).map((f) => [f.name, "Sample"])), by: "Codex", via: "codex", note, sent };
  if (action === "redact") return { text: "[]", items: [], dropped: 0, by: "Codex", via: "codex", note, sent };
  return { text: action === "summarise" ? "A sample summary: this PDF is a short form asking for a name, an address and a date." : "In demo mode the helper doesn't run and nothing is sent. A real answer shows here, with Copy.", by: "Codex", via: "codex", note, sent };
}
