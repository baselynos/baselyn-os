// The helper beside the slide (Editor.tsx puts it in the side column, a tab beside Comments; below the slide on a
// phone): ask the helper the owner picks (HelperPick: only the helpers that work on this OS) about the deck, or have it
// tighten the slide's words, write speaker notes (this slide or every one), turn an outline into slides, or summarise
// the deck. The deck goes to that helper only, through server/office-helper.ts (runDeck), and the panel says what went.
// The preview is the change (helper.ts planFor): what the helper proposes is put into a copy of the deck through the
// editor's own edits, and what's shown is read from that copy against the deck, all of it; Put it in commits that very
// copy as one undo step, only while the deck is still the one it was made on, else it's worked out again on the deck as
// it is and shown again first (helper.ts putIn). Asking and putting in each end any typing first, through the editor's
// own path, so what was typed is in the deck the change is worked out on and nothing typed after lands on old words.
// What the panel holds is kept per deck while the OS is open in this tab
// (doc/helper-keep.ts). The dictation mic works in the question box.
import { lazy, Suspense, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Copy, ListPlus, Loader2, NotebookPen, Scissors, Send, Sparkles, X } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../../components/HelperPick";
import { copyText, IconButton } from "../../../components/ui";
import { post } from "../../../lib/api";
import { isDemo } from "../../../lib/demo-mode";
import { keep as keepIn, keptFor, type Kept } from "../../doc/helper-keep";
import type { Pkg } from "./pkg";
import { xmlOf } from "./pkg";
import { deckInfo, notesText } from "./model";
import * as E from "./edit";
import type { EPara, ERun } from "./text";
import * as H from "./helper";

// the dictation mic (Documents' own), loaded only when the panel shows
const MicButton = lazy(() => import("../../doc/dictate").then((m) => ({ default: m.MicButton })));

export const DECK_ACTIONS = [
  { id: "tighten", label: "Tighten this slide" }, { id: "notes", label: "Write speaker notes" },
  { id: "outline", label: "Turn this outline into slides" }, { id: "summarise", label: "Summarise the deck" },
] as const;
type ActionId = (typeof DECK_ACTIONS)[number]["id"];
type Sent = { chars: number; of: number; slides: number; totalSlides: number; cut: boolean };
export type DeckAnswer = { text: string; by: string; via: string; note: string | null; sent: Sent; shapes?: { id: string; text: string }[]; notes?: { slide: number; text: string }[]; slides?: H.NewSlide[] };
type Turn = {
  id: number; question?: string; action?: ActionId; label: string; answer?: DeckAnswer; error?: string; busy: boolean;
  // what was sent besides the deck, in words; what the helper proposed (by slide part and shape id, with the words it
  // read), the change worked out from it, and what became of it
  extra?: string; proposal?: H.Proposal; plan?: H.Plan; done?: string; again?: boolean;
};
const VIA_KEY = "bwos.deck.helper";
const viaSaved = () => { try { return localStorage.getItem(VIA_KEY) ?? ""; } catch { return ""; } };

export function HelperPanel({ pkg, latest, settle, cur, sel, name, loc, shown, install, onError }: {
  /** The deck as drawn (a new one after every change), and the deck as it is this moment, whatever render. */
  pkg: Pkg; latest: () => Pkg;
  /** Ends any typing as a click away does (what was typed committed, an empty box taken away): the deck as it is then. */
  settle: () => Pkg;
  cur: number; sel: string[]; name: string; loc: string; shown: boolean;
  /** The change in, as one undo step, then to its first new slide (if any): nothing after it that can change the deck. */
  install: (p: Pkg, first: number) => void; onError: (m: string) => void;
}) {
  const [via, setViaState] = useState(viaSaved);
  const setVia = (v: string) => { setViaState(v); try { localStorage.setItem(VIA_KEY, v); } catch {} };
  const [model, setModel] = useModel(via);
  // this deck's helper work, kept while the OS is open in this tab (closing the panel or switching decks doesn't lose it)
  const box = useMemo(() => keptFor<Turn>(`deck:${loc}`), [loc]);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { box.on.add(redraw); return () => { box.on.delete(redraw); }; }, [box]);
  const keep = (patch: Partial<Kept<Turn>>) => keepIn(box, patch);
  const setTurns = (f: (ts: Turn[]) => Turn[]) => keep({ turns: f(box.turns) });
  const setQ = (v: string) => keep({ q: v });
  const update = (id: number, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const list = useRef<HTMLDivElement>(null);
  const settled = box.turns.filter((t) => !t.busy).length; // a new question, and again when its answer lands
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }); }, [box.turns.length, settled]);
  const helpers = useThinkers(), who = helpers?.find((h) => h.id === via);
  const keeps = !who ? null : via === "codex" || via === "claude" ? `${who.name} doesn't keep this: nothing of the deck is saved once it answers.`
    : `${who.name} keeps this conversation, like a chat with ${who.name}. Codex and Claude don't keep it.`;

  const send = async (turn: { question?: string; action?: ActionId; all?: boolean }) => {
    // (the selection by its shapes' ids on the slide as drawn, its keys' own: ending the typing can take an empty box
    // away, which moves the keys after it)
    const dx = xmlOf(pkg, deckInfo(pkg).slides[cur]?.part ?? ""), ids = dx ? sel.map((k) => E.idOfKey(dx, k)) : [];
    const p = settle(), info = deckInfo(p), n = Math.min(cur, info.slides.length - 1), slide = info.slides[n];
    if (!slide) return;
    const deck = H.deckWords(p), sw = H.slideWords(p, n), here = H.shapeWords(p, n), picked = new Set(ids.filter(Boolean));
    let shapes: H.ShapeWords[] = [], targets: number[] = [], outline = "";
    if (turn.action === "tighten") {
      shapes = picked.size ? here.filter((s) => picked.has(s.id)) : here;
      if (!shapes.length) { onError(picked.size ? "The selected shapes have no words to tighten." : "This slide has no words to tighten."); return; }
    }
    if (turn.action === "notes") targets = turn.all ? info.slides.map((_, i) => i + 1) : [n + 1];
    if (turn.action === "outline") {
      outline = box.q.trim() || (picked.size === 1 ? here.find((s) => picked.has(s.id))?.text ?? "" : "");
      if (!outline) { onError("Type or paste an outline in the box below, or select the one shape holding it."); return; }
      if (box.q.trim()) setQ("");
    }
    const id = ++box.seq, label = turn.question ?? (turn.action === "notes" && turn.all ? "Write speaker notes for every slide" : DECK_ACTIONS.find((a) => a.id === turn.action)!.label);
    const extra = turn.action === "tighten" ? `the words of ${shapes.length} shape${shapes.length === 1 ? "" : "s"} on slide ${n + 1}` : turn.action === "outline" ? `an outline of ${outline.length.toLocaleString()} characters` : turn.action === "notes" ? `notes wanted for ${targets.length === 1 ? `slide ${targets[0]}` : `${targets.length} slides`}` : "";
    // what a change is about, held as it read: the slide by part, each shape by id with its words, each slide's notes
    const notesWas = new Map(targets.map((t) => [t, { part: info.slides[t - 1].part, text: notesText(p, info.slides[t - 1].part).trim() }]));
    setTurns((ts) => [...ts, { id, ...turn, label, busy: true, extra }]);
    try {
      const a: DeckAnswer = isDemo() ? canned(turn, shapes, targets, outline, deck) : await post<DeckAnswer>("/os/api/office/helper", {
        kind: "deck", via, model, question: turn.question, action: turn.action, name,
        deck: deck.text, deckLength: deck.length, slidesSent: deck.slides, slidesTotal: deck.total,
        slide: { n: n + 1, text: [sw.title && `TITLE: ${sw.title}`, sw.text].filter(Boolean).join("\n"), notes: sw.notes },
        shapes: shapes.map((s) => ({ id: s.id, name: s.name, text: s.text })), targets, outline,
      });
      const proposal: H.Proposal | undefined = a.shapes?.length || a.notes?.length || a.slides?.length ? {
        slide: slide.part,
        shapes: a.shapes?.map((s) => ({ id: s.id, text: s.text, was: shapes.find((x) => x.id === s.id)?.text })),
        notes: a.notes?.filter((x) => notesWas.has(x.slide)).map((x) => ({ part: notesWas.get(x.slide)!.part, text: x.text, was: notesWas.get(x.slide)!.text })),
        slides: a.slides,
      } : undefined;
      // (worked out on the deck as it is when the answer lands, typing left alone: ending it then would take the caret
      // from whoever is typing. Put it in ends it, and works this out again if that changes the deck)
      update(id, { busy: false, answer: a, proposal, plan: proposal && H.planFor(latest(), proposal) });
    } catch (e: any) { update(id, { busy: false, error: e?.message ?? String(e) }); }
  };
  const ask = () => { const t = box.q.trim(); if (!t) return; setQ(""); void send({ question: t }); };

  // Put it in: the very deck the preview was read from, while the deck (typing ended) is still the one it was worked
  // out on; else it's worked out again on the deck as it is, and shown again first
  const putIn = (t: Turn) => {
    if (!t.proposal || !t.plan) return;
    const again = H.putIn(t.plan, t.proposal, settle, install);
    if (again) { update(t.id, { plan: again, again: true }); return; }
    if (!t.plan.pkg) return;
    update(t.id, { done: t.plan.first >= 0 ? `Put in: ${t.proposal.slides!.length} new slide${t.proposal.slides!.length === 1 ? "" : "s"}. Undo takes them out.` : "Put in as one change. Undo takes it back out.", again: false });
  };

  return (
    <div className="pptx-helper">
      <div className="pptx-helper-who">
        <span className="pptx-side-label">Who helps</span>
        <HelperPick via={via} onVia={setVia} model={model} onModel={setModel} title="Who reads the deck and answers" />
        {keeps && <div className="pptx-helper-keeps">{keeps}</div>}
      </div>
      <div className="pptx-helper-acts" role="group" aria-label="What the helper can do">
        <button className="btn sm" onClick={() => void send({ action: "tighten" })} title="Fewer, plainer words for the selected shapes, or every shape on this slide; shown first, then put in as one change"><Scissors size={12} /> Tighten this slide</button>
        <button className="btn sm" onClick={() => void send({ action: "notes" })} title="Speaker notes for this slide, from its words and the deck around it"><NotebookPen size={12} /> Write speaker notes</button>
        <button className="btn sm ghost" onClick={() => void send({ action: "notes", all: true })} title="Speaker notes for every slide">…for all slides</button>
        <button className="btn sm" onClick={() => void send({ action: "outline" })} title="New slides after this one from the outline typed below (or the one shape selected), on this deck's own title-and-content layout"><ListPlus size={12} /> Turn this outline into slides</button>
        <button className="btn sm" onClick={() => void send({ action: "summarise" })} title="A few plain sentences: what the deck argues and asks for"><Sparkles size={12} /> Summarise the deck</button>
      </div>
      <div className="pptx-helper-turns" ref={list}>
        {!box.turns.length && <p className="dim pptx-helper-empty">The deck's words and speaker notes go with your question. You see a change before it goes in.<span className="help">The slide on screen and every slide's titles and words, up to 60,000 characters. What it puts in is one change, and Undo takes it back.</span></p>}
        {box.turns.map((t) => {
          const stale = !!t.plan && !t.done && t.plan.base !== pkg;
          return (
            <div key={t.id} className="pptx-helper-turn">
              <div className="pptx-helper-q">{t.label}</div>
              {t.busy && <div className="dim"><Loader2 size={12} className="spin" /> Working…</div>}
              {t.error && <div className="pptx-helper-err">{t.error}</div>}
              {t.answer && (
                <div className="pptx-helper-a">
                  <div className="pptx-side-label">{t.answer.by}</div>
                  <div className="pptx-helper-note dim">{sentLine(t.answer.sent, t.extra)}{t.answer.note ? ` ${t.answer.note}` : ""}</div>
                  {t.answer.text && <div className="pptx-helper-text">{t.answer.text}</div>}
                  {t.plan && <PlanView plan={t.plan} />}
                  {t.again && !t.done && <div className="pptx-helper-note">The presentation changed after this was shown, so it was worked out again on the deck as it is now: this is what it does. Put it in to use it.</div>}
                  {stale && <div className="pptx-helper-note">The presentation has changed since this was worked out: Put it in works it out again first and shows it.</div>}
                  <div className="pptx-helper-btns">
                    {t.plan && !t.done && ((t.plan.pkg && t.plan.changes.length > 0) || stale) && <button className="btn sm primary" onClick={() => putIn(t)} title={stale ? "Work it out again on the deck as it is now, and show it" : "Exactly what's shown, as one change: Undo takes it back out"}>{stale ? "Work it out again" : "Put it in"}</button>}
                    {t.done && <span className="dim">{t.done}</span>}
                    <button className="btn sm" onClick={() => void copyText(plain(t.answer!))} title="Copy the answer"><Copy size={12} /> Copy</button>
                    <IconButton label="Take this off the list" onClick={() => setTurns((ts) => ts.filter((x) => x.id !== t.id))} icon={<X size={12} />} />
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="pptx-helper-ask">
        <textarea className="textarea" rows={3} value={box.q} placeholder="Ask about this deck, or paste an outline…" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(); } }} aria-label="Ask the helper" />
        <div className="pptx-helper-askbtns">
          <Suspense fallback={null}><MicButton where="deck-helper" shown={shown} onText={(t) => setQ(box.q.trim() ? `${box.q.trimEnd()} ${t}` : t)} onError={onError} /></Suspense>
          <button className="btn sm primary" disabled={!box.q.trim()} onClick={ask} title="Send the question, with the deck, to the helper you picked"><Send size={12} /> Ask</button>
        </div>
      </div>
    </div>
  );
}

const sentLine = (s: Sent, extra?: string) => `Sent: ${s.slides} of ${s.totalSlides} slide${s.totalSlides === 1 ? "" : "s"} (${s.chars.toLocaleString()} characters${s.cut ? ", not all of the deck" : ""}), the slide on screen and its notes${extra ? `, ${extra}` : ""}.`;
const plain = (a: DeckAnswer) => [a.text, ...(a.shapes ?? []).map((s) => s.text), ...(a.notes ?? []).map((n) => `Slide ${n.slide}: ${n.text}`), ...(a.slides ?? []).map((s) => [s.title, ...s.points.map((p) => `- ${p}`)].join("\n"))].filter(Boolean).join("\n\n");

// ── The change, as read from the deck before and after ──
/** Everything a change does: each shape's words and notes (struck words out, marked words in, in their look), each new
 *  slide, anything else on a slide, the parts it writes besides, and anything that stops it. */
function PlanView({ plan }: { plan: H.Plan }) {
  return (
    <div className="pptx-helper-plan">
      {plan.problem && <div className="pptx-helper-err">{plan.problem}</div>}
      {plan.stale.map((s, i) => <div key={i} className="pptx-helper-note">{s}</div>)}
      {!plan.problem && !plan.changes.length && <div className="dim">No change: the words are already as the helper would have them.</div>}
      {plan.changes.map((c, i) => (
        <div key={i} className="pptx-helper-change">
          {c.kind === "shape" && <><div className="pptx-side-label">Slide {c.slide + 1} · {c.name}</div><Changed before={c.before} after={c.after} /></>}
          {c.kind === "notes" && <><div className="pptx-side-label">Slide {c.slide + 1} · speaker notes</div><Changed before={c.before} after={c.after} /></>}
          {c.kind === "slide" && (
            <>
              <div className="pptx-side-label">New slide {c.slide + 1} · {c.layout}</div>
              {c.shapes.map((s, k) => <div key={k} className="pptx-helper-text"><Styled paras={s.paras} /></div>)}
              {c.notes.length > 0 && <div className="pptx-helper-text dim">Notes: <Styled paras={c.notes} /></div>}
            </>
          )}
          {c.kind === "other" && <div className="pptx-helper-note">Slide {c.slide + 1}: {c.what}</div>}
        </div>
      ))}
      {plan.also.length > 0 && <div className="dim pptx-helper-also">Also written: {plan.also.join(", ")}.</div>}
    </div>
  );
}
type Look = { b?: boolean; i?: boolean; u?: boolean; s?: boolean; f?: boolean };
const lookOf = (r: ERun): Look => { const a = r.rPr?.attrs ?? {}; return { b: a.b === "1" || a.b === "true", i: a.i === "1" || a.i === "true", u: !!a.u && a.u !== "none", s: !!a.strike && a.strike !== "noStrike", f: !!r.fld }; };
const sameLook = (x: Look, y: Look) => !!x.b === !!y.b && !!x.i === !!y.i && !!x.u === !!y.u && !!x.s === !!y.s && !!x.f === !!y.f;
const styleOf = (l: Look) => ({ fontWeight: l.b ? 700 : undefined, fontStyle: l.i ? "italic" : undefined, textDecoration: [l.u && "underline", l.s && "line-through"].filter(Boolean).join(" ") || undefined, borderBottom: l.f ? "1px dotted currentColor" : undefined });
/** The words of paragraphs, a character at a time with its look (UTF-16 units, as the word diff counts them). */
function chars(paras: EPara[]): { c: string; l: Look }[] {
  const out: { c: string; l: Look }[] = [];
  paras.forEach((p, n) => { if (n) out.push({ c: "\n", l: {} }); for (const r of p.runs) { if (r.br) out.push({ c: "\n", l: {} }); else if (!r.raw && !(r.fld && !r.text)) for (let k = 0; k < r.text.length; k++) out.push({ c: r.text[k], l: lookOf(r) }); } });
  return out;
}
function spans(cs: { c: string; l: Look }[], key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < cs.length) {
    let j = i + 1;
    while (j < cs.length && sameLook(cs[j].l, cs[i].l)) j++;
    const t = cs.slice(i, j).map((x) => x.c).join("");
    out.push(<span key={`${key}-${i}`} style={styleOf(cs[i].l)}>{t}</span>);
    i = j;
  }
  return out;
}
const Styled = ({ paras }: { paras: EPara[] }) => <>{spans(chars(paras), "s")}</>;
const piecesIn = (ps: EPara[]) => ps.reduce((n, p) => n + p.runs.filter((r) => r.raw || (r.fld && !r.text)).length, 0);
/** Old words struck, new ones marked, every word in the look it will have. */
function Changed({ before, after }: { before: EPara[]; after: EPara[] }) {
  const ops = H.wordOps(H.parasWords(before), H.parasWords(after)), cs = chars(after), out: ReactNode[] = [];
  let k = 0;
  ops.forEach((o, n) => {
    if (o.op === "del") { out.push(<del key={n}>{o.text}</del>); return; }
    const part = cs.slice(k, k + o.text.length);
    k += o.text.length;
    out.push(o.op === "ins" ? <ins key={n}>{spans(part, `i${n}`)}</ins> : <span key={n}>{spans(part, `k${n}`)}</span>);
  });
  const lost = piecesIn(before) - piecesIn(after);
  return (
    <div className="pptx-helper-text pptx-helper-diff">
      {!ops.some((o) => o.op !== "keep") ? <span className="dim">The same words; their look changes.</span> : out}
      {lost > 0 && <div className="pptx-helper-note">{lost === 1 ? "An equation or an empty field goes" : `${lost} equations or empty fields go`} with these words.</div>}
    </div>
  );
}

// demo mode: nothing is sent; an answer like a helper's, made here from the deck itself
function canned(turn: { question?: string; action?: ActionId }, shapes: H.ShapeWords[], targets: number[], outline: string, deck: ReturnType<typeof H.deckWords>): DeckAnswer {
  const sent: Sent = { chars: deck.text.length, of: deck.length, slides: deck.slides, totalSlides: deck.total, cut: deck.slides < deck.total };
  const base = { by: "Codex", via: "codex", note: "Demo mode: a sample answer, made in the browser. Nothing was sent.", sent };
  if (turn.action === "tighten") return { ...base, text: "", shapes: shapes.map((s) => ({ id: s.id, text: s.text.split("\n").map((l) => l.replace(/\b(very|really|just|basically|actually)\s+/gi, "")).join("\n") })) };
  if (turn.action === "notes") return { ...base, text: "", notes: targets.map((n) => ({ slide: n, text: `Walk through slide ${n}: say what it shows, then why it matters.` })) };
  if (turn.action === "outline") {
    const lines = outline.split("\n").map((l) => l.trim()).filter(Boolean), slides: H.NewSlide[] = [];
    for (const l of lines) { if (!/^[-*•]/.test(l) || !slides.length) slides.push({ title: l.replace(/^[-*•]\s*/, ""), points: [] }); else slides[slides.length - 1].points.push(l.replace(/^[-*•]\s*/, "")); }
    return { ...base, text: "", slides: slides.slice(0, 20) };
  }
  return { ...base, text: turn.action === "summarise" ? "A sample summary: in demo mode the helper doesn't run and nothing is sent. A real summary of the deck shows here." : "In demo mode the helper doesn't run and nothing is sent. A real answer shows here, with Copy." };
}
