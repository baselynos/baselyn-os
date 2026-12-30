// The helper panel beside the grid, as Documents has one beside the page: ask the helper the owner picks (HelperPick:
// only the helpers that work on this OS) about the sheet, or have it explain the active cell's formula, write a formula
// for it, say why it shows an error, summarise the sheet or clean up a column. The preview IS the change (helper.ts):
// the editor's own edit run on a copy of the workbook, every cell it changes listed page by page (table columns that
// fill themselves, a header renamed, spills and results too), and putting it in installs that very copy as one edit
// through the editor's door (one Undo, the save checks), once every page has been seen, after what's being typed has
// gone in, and only while the workbook is still the one it was worked out on (else it's worked out again and shown).
// The sheet goes to that helper only (server/office-sheet-helper.ts), and the panel says what went. What it holds is
// kept per workbook while the OS is open in this tab. The column folds to a rail or widens, remembered in this browser;
// Comments join it later.
import { lazy, Suspense, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Copy, Loader2, PanelRightClose, PanelRightOpen, Send, Sparkles, X } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../components/HelperPick";
import { copyText, IconButton } from "../../components/ui";
import { PanelHead } from "../panel";
import { post } from "../../lib/api";
import { isDemo } from "../../lib/demo-mode";
import { a1, type Book } from "./model.ts";
import type { Sel } from "./layout.ts";
import { ACTIONS, CLEANUPS, PAGE, activeCell, allSeen, cleanPlan, columnCells, formulaPlan, pagesOf, previewOf, selectionText, settle, sheetText, stillFits, type Action, type Change, type Plan, type Preview } from "./helper.ts";

// the dictation mic (Documents' own, src/office/doc/dictate.tsx), loaded only when the panel shows
const MicButton = lazy(() => import("../doc/dictate").then((m) => ({ default: m.MicButton })));

// ── The column: open or folded, normal or wide, remembered ──
const SIDE_KEY = "bwos.sheet.side";
type Shape = { open: boolean; wide: boolean };
const readShape = (): Shape => { try { const v = JSON.parse(localStorage.getItem(SIDE_KEY) ?? "{}"); return { open: v.open !== false, wide: v.wide === true }; } catch { return { open: true, wide: false }; } };
export function useSheetSide() {
  const [shape, setShape] = useState<Shape>(readShape);
  const save = (s: Shape) => { setShape(s); try { localStorage.setItem(SIDE_KEY, JSON.stringify(s)); } catch {} };
  return { ...shape, toggle: () => save({ ...shape, open: !shape.open }), widen: () => save({ ...shape, wide: !shape.wide }) };
}
export type SheetSideState = ReturnType<typeof useSheetSide>;
export function SheetSide({ side, children }: { side: SheetSideState; children: (shown: boolean) => ReactNode }) {
  return (
    <div className={`sh-aside ${!side.open ? "folded" : side.wide ? "wide" : ""}`}>
      {side.open ? (
        <PanelHead icon={<Sparkles size={12} />} title="Helper" onClose={side.toggle} closeLabel="Fold the panel" closeIcon={<PanelRightClose size={13} />}>
          <IconButton label={side.wide ? "Narrower" : "Wider"} onClick={side.widen} icon={side.wide ? <ChevronsRight size={13} /> : <ChevronsLeft size={13} />} />
        </PanelHead>
      ) : (
        <div className="sh-aside-rail">
          <IconButton label="Open the helper" onClick={side.toggle} icon={<Sparkles size={14} />} />
          <IconButton label="Open the panel" onClick={side.toggle} icon={<PanelRightOpen size={14} />} />
        </div>
      )}
      {/* kept mounted while folded: its questions, answers and a half-typed question stay */}
      <div className="sh-aside-body" hidden={!side.open}>{children(side.open)}</div>
    </div>
  );
}

// ── What the panel holds, per workbook ──
type Sent = { chars: number; of: number; rows: number; totalRows: number; cut: boolean; selection: string; cells: number };
type Answer = { text: string; formula?: string; values?: (string[] | string)[]; by: string; via: string; note: string | null; sent: Sent };
/** A suggestion's change: what it types (plan), the change that is (preview: the very workbook it would install), the
 *  page on screen and the pages seen (every one before it can go in); then put in, or no longer fitting. */
type Offer = { plan: Plan; preview?: Preview; problem?: string; page: number; seen: number[]; again?: boolean; done?: boolean; gone?: boolean };
type Turn = { id: number; question?: string; action?: Action; how?: string; answer?: Answer; error?: string; busy: boolean; offer?: Offer };
type Kept = { turns: Turn[]; q: string; how: string; seq: number; on: Set<() => void> };
const KEPT = new Map<string, Kept>();
function keptFor(loc: string): Kept {
  let k = KEPT.get(loc);
  if (k) KEPT.delete(loc);
  else k = { turns: [], q: "", how: CLEANUPS[0].id, seq: 0, on: new Set() };
  KEPT.set(loc, k);
  while (KEPT.size > 24) KEPT.delete(KEPT.keys().next().value!);
  return k;
}
const VIA_KEY = "bwos.sheet.helper";
const viaSaved = () => { try { return localStorage.getItem(VIA_KEY) ?? ""; } catch { return ""; } };
/** An offer with its change worked out on `book` (or why it can't be). */
function offerOn(book: Book, plan: Plan, again = false): Offer {
  if (!stillFits(book, plan)) return { plan, gone: true, page: 0, seen: [] };
  const p = previewOf(book, plan);
  return "problem" in p ? { plan, problem: p.problem, page: 0, seen: [] } : { plan, preview: p, page: 0, seen: [0], again };
}
// (a preview holds two workbooks: once it's put in or no longer fits, they're let go)
const settledOffer = (o: Offer, patch: Partial<Offer>): Offer => ({ ...o, ...patch, preview: undefined });

export function SheetHelper({ book, si, sel, name, loc, apply, flush, goTo, onError, shown }: {
  book: Book; si: number; sel: Sel; name: string; loc: string; shown: boolean;
  /** The editor's one door for changes (one undoable edit; false when refused). */
  apply: (fn: (b: Book) => Book) => boolean;
  /** What's being typed in a cell goes in first (as a toolbar press puts it in); then the workbook as it is now. */
  flush: () => Book;
  goTo: (si: number, r: number, c: number) => void;
  onError: (m: string) => void;
}) {
  const [via, setViaState] = useState(viaSaved);
  const setVia = (v: string) => { setViaState(v); try { localStorage.setItem(VIA_KEY, v); } catch {} };
  const [model, setModel] = useModel(via);
  const box = useMemo(() => keptFor(loc), [loc]);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { box.on.add(redraw); return () => { box.on.delete(redraw); }; }, [box]);
  const keep = (patch: Partial<Kept>) => { Object.assign(box, patch); for (const f of box.on) f(); };
  const setTurns = (f: (ts: Turn[]) => Turn[]) => keep({ turns: f(box.turns) });
  const update = (id: number, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const setOffer = (id: number, offer: Offer) => update(id, { offer });
  // what handlers read: the latest workbook and selection, whatever render they were made in
  const now = useRef({ book, si, sel });
  now.current = { book, si, sel };
  const list = useRef<HTMLDivElement>(null);
  const settled = box.turns.filter((t) => !t.busy).length; // a new question, and again when its answer lands
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }); }, [box.turns.length, settled]);
  const helpers = useThinkers(), who = helpers?.find((h) => h.id === via);
  const keeps = !who ? null : via === "codex" || via === "claude" ? `${who.name} doesn't keep this: nothing of the sheet is saved once it answers.` : `${who.name} keeps this conversation, like a chat with ${who.name}. Codex and Claude don't keep it.`;
  const active = activeCell(book, si, sel.a.r, sel.a.c);

  const send = async (turn: { question?: string; action?: Action }) => {
    const { book, si, sel } = now.current, sh = book.sheets[si], id = ++box.seq;
    const act = activeCell(book, si, sel.a.r, sel.a.c), sheet = sheetText(book, si), picked = sel.rect.r1 === sel.rect.r2 && sel.rect.c1 === sel.rect.c2 ? null : selectionText(book, si, sel.rect);
    const how = turn.action === "clean" ? (turn.question || CLEANUPS.find((x) => x.id === box.how)?.job || "") : undefined;
    const cells = turn.action === "clean" ? columnCells(book, si, sel.rect) : [];
    if (picked?.cut) { onError("Select fewer cells: a helper reads up to 20,000 characters of them at a time."); return; }
    keep({ turns: [...box.turns, { id, ...turn, how, busy: true }] });
    try {
      const a: Answer = isDemo() ? canned(turn.action, picked?.ref ?? act.ref, cells.length, sheet) : await post<Answer>("/os/api/office/sheet-helper", {
        via, model, ...turn, ...(turn.action === "clean" ? { question: undefined, how } : {}), name: `${name} · ${sh.name}`, loc,
        sheet: sheet.text, sheetLength: sheet.length, rows: sheet.sentRows, totalRows: sheet.rows, selection: picked ? { ref: picked.ref, text: picked.text } : { ref: act.ref, text: "" },
        active: act, cells: cells.map((x) => x.text),
      });
      const patch: Partial<Turn> = { busy: false, answer: a };
      // the change is worked out on the workbook as it is now, from what the cells held when it was asked
      const cur = now.current.book;
      if (turn.action === "formula" && a.formula) patch.offer = offerOn(cur, formulaPlan(book, si, sel.a.r, sel.a.c, act.input, a.formula));
      if (turn.action === "clean" && a.values) {
        const plan = cleanPlan(book, si, cells, a.values);
        patch.offer = "problem" in plan ? { plan: { sid: sh.id, entries: [], src: [] }, problem: plan.problem, page: 0, seen: [] } : offerOn(cur, plan);
      }
      update(id, patch);
    } catch (e: any) { update(id, { busy: false, error: e?.message ?? String(e) }); }
  };
  const ask = () => { const t = box.q.trim(); if (!t) return; keep({ q: "" }); void send({ question: t }); };
  const writeFormula = () => { const t = box.q.trim(); if (!t) { onError("Say in the question box what the formula should do, then press Write a formula."); return; } keep({ q: "" }); void send({ question: t, action: "formula" }); };

  // put a change in: what's being typed goes in first; then the very workbook the preview showed, only if the workbook
  // is still the one it was worked out on (else it's worked out again on the workbook as it is, and shown)
  const putIn = (t: Turn) => {
    const o = t.offer!, p = o.preview;
    if (!p || !allSeen(o.seen, p.changes.length)) return; // every page seen first
    const cur = flush(), s = settle(cur, o.plan, p);
    if (s.kind === "gone") { setOffer(t.id, settledOffer(o, { gone: true })); return; }
    if (s.kind === "problem") { setOffer(t.id, settledOffer(o, { problem: s.problem })); return; }
    if (s.kind === "again") { setOffer(t.id, { ...o, preview: s.preview, page: 0, seen: [0], again: true }); return; }
    if (apply((b) => (b === p.base ? s.book : b))) {
      setOffer(t.id, settledOffer(o, { done: true }));
      const first = p.changes[0], at = first ? s.book.sheets.findIndex((x) => x.id === first.sid) : -1;
      if (first && at >= 0) goTo(at, first.r, first.c);
    }
  };
  const turnPage = (t: Turn, page: number) => { const o = t.offer!; setOffer(t.id, { ...o, page, seen: o.seen.includes(page) ? o.seen : [...o.seen, page] }); };

  const one = sel.rect.r1 === sel.rect.r2 && sel.rect.c1 === sel.rect.c2;
  return (
    <div className="sh-helper">
      <div className="sh-helper-who">
        <span className="sh-aside-label">Who helps</span>
        <HelperPick via={via} onVia={setVia} model={model} onModel={setModel} title="Who reads the sheet and answers" />
        {keeps && <div className="sh-helper-keeps">{keeps}</div>}
      </div>
      <div className="sh-helper-acts" role="group" aria-label="What the helper can do">
        <button className="btn sm" disabled={!active.formula} onClick={() => void send({ action: "explain" })} title={active.formula ? `Explain ${active.ref}'s formula` : "Pick a cell with a formula first"}>{ACTIONS.explain.label}</button>
        <button className="btn sm" disabled={!active.error} onClick={() => void send({ action: "error" })} title={active.error ? `Why ${active.ref} shows ${active.error}` : "Pick a cell that shows an error (#VALUE!, #REF!, #SPILL!…) first"}>{ACTIONS.error.label}</button>
        <button className="btn sm" onClick={() => void send({ action: "summarise" })} title="What this sheet holds, its main figures and what stands out">{ACTIONS.summarise.label}</button>
        <button className="btn sm" onClick={writeFormula} title={`Say what it should do in the box below: everything it would change in ${active.ref} and around it shows here first`}>{ACTIONS.formula.label} for {active.ref}</button>
      </div>
      <div className="sh-helper-clean">
        <select className="select sm" value={box.how} onChange={(e) => keep({ how: e.target.value })} aria-label="How to clean up the column">
          {CLEANUPS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>
        <button className="btn sm" disabled={one && !active.input} onClick={() => void send({ action: "clean", question: box.q.trim() || undefined })} title="The selected cells of a column (or the one picked), cleaned as chosen, or as the box below says; every cell it changes shows first">{ACTIONS.clean.label}</button>
      </div>
      <div className="sh-helper-turns" ref={list}>
        {!box.turns.length && <p className="dim sh-helper-empty">The sheet goes with your question. You see a change before it goes in.<span className="help">The helper reads the sheet's filled part, the selected cells and the one you're in. What it puts in is one edit, and Undo takes it back.</span></p>}
        {box.turns.map((t) => (
          <div key={t.id} className="sh-helper-turn">
            <div className="sh-helper-q">{t.action ? `${ACTIONS[t.action].label}${t.action === "formula" ? `: ${t.question}` : t.action === "clean" ? `: ${CLEANUPS.find((x) => x.job === t.how)?.label ?? t.how}` : ""}` : t.question}</div>
            {t.busy && <div className="dim"><Loader2 size={12} className="spin" /> Working…</div>}
            {t.error && <div className="sh-helper-err">{t.error}</div>}
            {t.answer && (
              <div className="sh-helper-a">
                <div className="sh-aside-label">{t.answer.by}</div>
                {t.answer.note && <div className="sh-helper-note">{t.answer.note}</div>}
                <div className="sh-helper-note dim">{sentWords(t.answer.sent)}</div>
                {t.answer.formula && <div className="sh-helper-text"><code>{t.answer.formula}</code></div>}
                {t.offer ? <OfferView offer={t.offer} home={t.offer.plan.sid} onPage={(n) => turnPage(t, n)} /> : !t.answer.formula && <div className="sh-helper-text">{t.answer.text}</div>}
                <div className="sh-helper-btns">
                  {t.offer?.preview && !t.offer.done && !t.offer.gone && (t.offer.preview.changes.length > 0 || t.offer.preview.other.length > 0) && (() => {
                    const pages = pagesOf(t.offer.preview.changes.length), left = pages - new Set(t.offer.seen).size;
                    return <button className="btn sm primary" disabled={!allSeen(t.offer.seen, t.offer.preview.changes.length)} onClick={() => putIn(t)} title={left > 0 ? `Look through every page first (${left} more)` : "One edit: Undo takes it all back"}>{t.action === "formula" ? `Put it in ${a1(t.offer.plan.entries[0].r, t.offer.plan.entries[0].c)}` : "Put it in"}</button>;
                  })()}
                  {t.offer?.done && <span className="dim">Put in. Undo takes it back.</span>}
                  {t.offer?.gone && <span className="sh-helper-err">{t.action === "formula" ? `${a1(t.offer.plan.src[0].r, t.offer.plan.src[0].c)} has changed since it was asked. Ask again.` : "Those cells have changed since they were sent. Select them and ask again."}</span>}
                  <button className="btn sm" onClick={() => void copyText(t.answer!.text)} title="Copy the answer"><Copy size={12} /> Copy</button>
                  <IconButton label="Take this off the list" onClick={() => setTurns((ts) => ts.filter((x) => x.id !== t.id))} icon={<X size={12} />} />
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="sh-helper-ask">
        <textarea className="textarea" rows={2} value={box.q} placeholder={`Ask about this sheet, or say what a formula for ${active.ref} should do…`} onChange={(e) => keep({ q: e.target.value })}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(); } }} aria-label="Ask the helper" />
        <div className="sh-helper-askbtns">
          <Suspense fallback={null}><MicButton where="sheet-helper" shown={shown} onText={(t) => keep({ q: box.q.trim() ? `${box.q.trimEnd()} ${t}` : t })} onError={onError} /></Suspense>
          <button className="btn sm primary" disabled={!box.q.trim()} onClick={ask} title="Send the question, with the sheet, to the helper you picked"><Send size={12} /> Ask</button>
        </div>
      </div>
    </div>
  );
}

const sentWords = (s: Sent) => {
  const parts = [s.chars ? `${s.cut && s.totalRows ? `the first ${s.rows.toLocaleString()} of ${s.totalRows.toLocaleString()} rows` : `the sheet (${s.rows.toLocaleString()} row${s.rows === 1 ? "" : "s"})`}, ${s.chars.toLocaleString()} characters` : "", s.selection ? `the selection ${s.selection}` : "", s.cells ? `${s.cells} cell${s.cells === 1 ? "" : "s"} to clean` : ""].filter(Boolean);
  return parts.length ? `Sent: ${parts.join("; ")}.` : "Nothing of the sheet was sent.";
};
const KIND_WORDS: Record<Change["kind"], string> = { content: "what it holds", spill: "spilled", result: "worked out again", format: "look only" };
/** "3 in what they hold, 1 spilled…": the tally of a change's kinds. */
const tallyWords = (k: Change["kind"], n: number) => `${n.toLocaleString()} ${k === "content" ? (n === 1 ? "in what it holds" : "in what they hold") : k === "format" ? "in look only" : KIND_WORDS[k]}`;
/** A change, every cell of it, page by page: what's there now, struck, and what it becomes. */
function OfferView({ offer, home, onPage }: { offer: Offer; home: number; onPage: (n: number) => void }) {
  if (offer.problem) return <div className="sh-helper-err">{offer.problem}</div>;
  const p = offer.preview;
  if (!p) return null;
  if (!p.changes.length && !p.other.length) return <div className="sh-helper-text dim">No change: every cell is already as asked.</div>;
  const pages = pagesOf(p.changes.length), page = Math.min(offer.page, pages - 1), shown = p.changes.slice(page * PAGE, (page + 1) * PAGE);
  const tally = (["content", "spill", "result", "format"] as const).map((k) => [k, p.changes.filter((c) => c.kind === k).length] as const).filter(([, n]) => n);
  return (
    <div className="sh-helper-text sh-helper-plan">
      {offer.again && <div className="sh-helper-note">The sheet changed since this was worked out. This is what it does now; look it over and put it in again.</div>}
      <div className="dim">{p.changes.length.toLocaleString()} cell{p.changes.length === 1 ? "" : "s"} change{p.changes.length === 1 ? "s" : ""}{tally.length ? `: ${tally.map(([k, n]) => tallyWords(k, n)).join(", ")}` : ""}.</div>
      {p.other.map((w, i) => <div key={i} className="sh-helper-note">{w}</div>)}
      <table><tbody>
        {shown.map((s) => (
          <tr key={`${s.sid}:${s.r}:${s.c}`} title={KIND_WORDS[s.kind]}>
            <th className="mono">{s.sid === home ? "" : `${s.sheet}!`}{a1(s.r, s.c)}</th>
            <td><del>{s.before || "(empty)"}</del></td><td>→</td>
            <td><ins>{s.after || "(empty)"}</ins>{s.shows !== undefined && s.shows !== s.after ? <span className="dim"> shows {s.shows || "nothing"}</span> : null}{s.kind !== "content" ? <span className="dim"> ({KIND_WORDS[s.kind]})</span> : null}</td>
          </tr>
        ))}
      </tbody></table>
      {pages > 1 && (
        <div className="sh-helper-pages">
          <IconButton label="The page before" disabled={page === 0} onClick={() => onPage(page - 1)} icon={<ChevronLeft size={13} />} />
          <span className="dim">Page {page + 1} of {pages}{offer.seen.length < pages ? ` (${pages - offer.seen.length} not seen yet)` : ""}</span>
          <IconButton label="The next page" disabled={page === pages - 1} onClick={() => onPage(page + 1)} icon={<ChevronRight size={13} />} />
        </div>
      )}
    </div>
  );
}

// demo mode: nothing is sent; an answer like a helper's, made here
function canned(action: Action | undefined, ref: string, cells: number, sheet: { length: number; rows: number; sentRows: number; cut: boolean }): Answer {
  const sent: Sent = { chars: sheet.length, of: sheet.length, rows: sheet.sentRows, totalRows: sheet.rows, cut: sheet.cut, selection: ref, cells };
  const note = "Demo mode: a sample answer, made in the browser. Nothing was sent.";
  if (action === "formula") return { text: "=SUM(B2:B10)", formula: "=SUM(B2:B10)", by: "Codex", via: "codex", note, sent };
  if (action === "clean") return { text: "[]", values: Array.from({ length: cells }, () => "Sample"), by: "Codex", via: "codex", note, sent };
  return { text: action === "summarise" ? "A sample summary: this sheet lists items with their amounts; the total is at the bottom." : "In demo mode the helper doesn't run and nothing is sent. A real answer shows here, with Copy.", by: "Codex", via: "codex", note, sent };
}
