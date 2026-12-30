// The helper panel beside the page (side.tsx holds it): ask the helper the owner picks (HelperPick: only the helpers
// that work on this OS) about the document, or have it rework the selected words. What it suggests is shown first;
// Replace puts it in as if the owner had typed it (helper-edit.ts replaceWords): the new words simply take the old ones'
// place, one ⌘Z puts them back, and a document with Track changes on tracks it as the owner's typing (tracked changes in the helper's name "doesn't make sense", so there's no Put it in as changes); Insert at
// cursor puts an answer in the same way (insertPlain). The
// document goes to that helper only, through server/office-helper.ts. Dictation works in the question box too.
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Copy, Loader2, Send, TextCursorInput, X } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../components/HelperPick";
import { copyText, IconButton } from "../../components/ui";
import { post } from "../../lib/api";
import { isDemo } from "../../lib/demo-mode";
import { MicButton } from "./dictate";
import { asLines, cantRewrite, insertPlain, Passage, replaceWords, selectionText, wordDiff, type Op } from "./helper-edit";
import type { Transaction } from "@tiptap/pm/state";
import { keep as keepIn, keptFor, seen, type Kept } from "./helper-keep";
import { DEMO_REWRITES } from "../../lib/demo-office";

export const ACTIONS = [
  { id: "plainer", label: "Plainer" }, { id: "shorter", label: "Shorter" }, { id: "formal", label: "More formal" },
  { id: "fix", label: "Fix spelling and grammar" }, { id: "continue", label: "Continue writing" }, { id: "summarise", label: "Summarise" },
] as const;
type ActionId = (typeof ACTIONS)[number]["id"];
const DOC_MAX = 60_000, SELECTION_MAX = 20_000;
type Sent = { chars: number; of: number; pages: number; totalPages: number; cut: boolean };
type Answer = { text: string; by: string; via: string; note: string | null; sent: Sent; project: { name: string; sent: { name: string; chars: number; cut: boolean }[]; left: { name: string; why: string }[] } | null };
type Turn = {
  id: number; question?: string; action?: ActionId; answer?: Answer; error?: string; busy: boolean;
  // a rework: the words it was asked about, where they were, and what it would become
  edit?: { from: number; to: number; before: string; after: string; ops: Op[]; done?: number; gone?: boolean };
};
const VIA_KEY = "bwos.doc.helper";
const viaSaved = () => { try { return localStorage.getItem(VIA_KEY) ?? ""; } catch { return ""; } };

export function HelperPanel({ editor, name, loc, inProject, pages, docText, onError, height, shown = true }: {
  editor: Editor; name: string; loc: string; inProject: string | null; pages: number; docText: () => string;
  onError: (m: string) => void; height: number; shown?: boolean;
}) {
  const [via, setViaState] = useState(viaSaved);
  const setVia = (v: string) => { setViaState(v); try { localStorage.setItem(VIA_KEY, v); } catch {} };
  const [model, setModel] = useModel(via);
  // this document's helper work (helper-keep.ts: kept per document, whatever is open or showing), drawn when it changes
  const box = useMemo(() => keptFor<Turn>(loc), [loc]);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { box.on.add(redraw); return () => { box.on.delete(redraw); }; }, [box]);
  const keep = (patch: Partial<Kept<Turn>>) => keepIn(box, patch);
  const { turns, q, withProject } = box;
  const setTurns = (f: (ts: Turn[]) => Turn[]) => keep({ turns: f(box.turns) });
  const setQ = (v: string | ((was: string) => string)) => keep({ q: typeof v === "function" ? v(box.q) : v });
  const setWithProject = (v: boolean) => keep({ withProject: v });
  const [sel, setSel] = useState(() => !editor.state.selection.empty);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { const on = () => setSel(!editor.state.selection.empty); editor.on("selectionUpdate", on); editor.on("update", on); return () => { editor.off("selectionUpdate", on); editor.off("update", on); }; }, [editor]);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }); }, [turns.length]);
  // who keeps what: Codex and Claude run here with nothing saved; a crew agent keeps it, as a chat with it does
  const helpers = useThinkers();
  const who = helpers?.find((h) => h.id === via);
  const keeps = !who ? null : via === "codex" || via === "claude" ? `${who.name} doesn't keep this: nothing of the document is saved once it answers.`
    : `${who.name} keeps this conversation, like a chat with ${who.name}. Codex and Claude don't keep it.`;
  // each suggestion's words, followed through every edit since it was asked for (helper-edit.ts Passage); the
  // document as it last read is kept with them, to know whether they still hold when it's opened again
  useEffect(() => {
    seen(box, editor.state.doc);
    const follow = ({ transaction, appendedTransactions }: { transaction: Transaction; appendedTransactions?: Transaction[] }) => {
      for (const p of box.passages.values()) for (const t of [transaction, ...(appendedTransactions ?? [])]) p.map(t);
      box.doc = editor.state.doc;
    };
    editor.on("transaction", follow);
    return () => { editor.off("transaction", follow); };
  }, [editor, box]);
  const update = (id: number, patch: Partial<Turn>) => setTurns((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  const send = async (turn: { question?: string; action?: ActionId }) => {
    const id = ++box.seq;
    const { from, to } = editor.state.selection;
    const picked = from === to ? null : selectionText(editor.state.doc, from, to);
    const selected = picked?.text ?? "";
    if (turn.action && !selected.trim()) { onError("Select the words first."); return; }
    const why = turn.action && picked ? cantRewrite(picked) : null;
    if (why) { onError(why); return; }
    if (selected.length > SELECTION_MAX) { onError(`Select less: a helper reworks up to ${SELECTION_MAX.toLocaleString()} characters at a time.`); return; }
    setTurns((ts) => [...ts, { id, ...turn, busy: true }]);
    if (turn.action) box.passages.set(id, new Passage(from, to));
    const full = docText();
    try {
      const a: Answer = isDemo() ? canned(turn, selected, full) : await post<Answer>("/os/api/office/helper", {
        via, model, ...turn, selection: selected.replace(/\n/g, "\n\n"), doc: full.slice(0, DOC_MAX), docLength: full.length, pages, name, loc, project: !!(inProject && withProject),
      });
      const edit = turn.action ? { from, to, before: selected, after: turn.action === "continue" ? `${selected}\n${asLines(a.text)}` : asLines(a.text) } : undefined;
      update(id, { busy: false, answer: a, edit: edit && { ...edit, ops: wordDiff(edit.before, edit.after.replace(/￼/g, "")) } });
    } catch (e: any) { update(id, { busy: false, error: e?.message ?? String(e) }); }
  };
  const ask = () => { const t = q.trim(); if (!t) return; setQ(""); void send({ question: t }); };

  // put a rework in, as if the owner had typed it, in one step (replaceWords): only while those words are still what it
  // was asked about
  const replace = (t: Turn) => {
    const e = t.edit!, now = editor.state.doc, at = box.passages.get(t.id);
    // where those words are now; refused if they were taken out or no longer read the same
    if (!at || at.gone || at.to > now.content.size || selectionText(now, at.from, at.to).text !== e.before) { update(t.id, { edit: { ...e, gone: true } }); return; }
    let n = 0;
    try {
      const tr = replaceWords(editor.state, at.from, at.to, e.after);
      n = tr.steps.length;
      if (n) editor.view.dispatch(tr);
      box.passages.delete(t.id);
    } catch (x: any) { onError(x?.message ?? String(x)); return; }
    update(t.id, { edit: { ...e, done: n } });
    editor.commands.focus();
  };
  const insert = (t: Turn) => {
    try { const tr = insertPlain(editor.state, editor.state.selection.to, t.answer!.text); if (tr) editor.view.dispatch(tr); }
    catch (x: any) { onError(x?.message ?? String(x)); return; }
    editor.commands.focus();
  };

  return (
    <div className="doc-helper" style={{ maxHeight: height }}>
      <div className="doc-helper-who">
        <span className="doc-side-label">Who helps</span>
        <HelperPick via={via} onVia={setVia} model={model} onModel={setModel} title="Who reads the document and answers" />
        {keeps && <div className="doc-helper-keeps">{keeps}</div>}
      </div>
      <div className="doc-helper-acts" role="group" aria-label="Rework the selected words">
        {ACTIONS.map((a) => <button key={a.id} className="btn sm" disabled={!sel} onClick={() => void send({ action: a.id })} title={sel ? `${a.label}: the helper suggests, you see it first, and Replace puts it in` : "Select some words first"}>{a.label}</button>)}
      </div>
      {inProject && (
        <label className="doc-helper-proj" title="The project's notes and the text of its other Word, Markdown and text files in Docs/, up to 40,000 characters. They go to the helper you picked, with the question.">
          <input type="checkbox" checked={withProject} onChange={(e) => setWithProject(e.target.checked)} /> Use this project's files ({inProject})
        </label>
      )}
      <div className="doc-helper-turns" ref={list}>
        {!turns.length && <p className="dim doc-helper-empty">Ask about the document, or select words to rework. You see a change before it goes in.</p>}
        {turns.map((t) => (
          <div key={t.id} className="doc-helper-turn">
            <div className="doc-helper-q">{t.question ?? `${ACTIONS.find((a) => a.id === t.action)?.label}: the selected words`}</div>
            {t.busy && <div className="dim"><Loader2 size={12} className="spin" /> Working…</div>}
            {t.error && <div className="doc-helper-err">{t.error}</div>}
            {t.answer && (
              <div className="doc-helper-a">
                <div className="doc-side-label">{t.answer.by}</div>
                {t.answer.note && <div className="doc-helper-note">{t.answer.note}</div>}
                {t.answer.project && <ProjectSent p={t.answer.project} />}
                {t.edit ? <Preview ops={t.edit.ops} /> : <div className="doc-helper-text">{t.answer.text}</div>}
                <div className="doc-helper-btns">
                  {t.edit && !t.edit.done && !t.edit.gone && <button className="btn sm primary" onClick={() => replace(t)} title="The new words take the old ones' place, nothing struck through (⌘Z puts the old words back)">Replace</button>}
                  {t.edit?.done !== undefined && <span className="dim">{t.edit.done ? "Replaced. ⌘Z puts the old words back." : "Nothing to change."}</span>}
                  {t.edit?.gone && <span className="doc-helper-err">Those words have changed since. Select them and ask again.</span>}
                  {!t.edit && <button className="btn sm" onClick={() => insert(t)} title="At the cursor, as if you typed it (⌘Z takes it back out)"><TextCursorInput size={12} /> Insert at cursor</button>}
                  <button className="btn sm" onClick={() => void copyText(t.edit ? t.answer!.text : t.answer!.text)} title="Copy the answer"><Copy size={12} /> Copy</button>
                  <IconButton label="Take this off the list" onClick={() => setTurns((ts) => ts.filter((x) => x.id !== t.id))} icon={<X size={12} />} />
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="doc-helper-ask">
        <textarea className="textarea" rows={2} value={q} placeholder="Ask about this document…" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(); } }} aria-label="Ask the helper" />
        <div className="doc-helper-askbtns">
          <MicButton where="helper" shown={shown} onText={(t) => setQ((v) => (v.trim() ? `${v.trimEnd()} ${t}` : t))} onError={onError} />
          <button className="btn sm primary" disabled={!q.trim()} onClick={ask} title="Send the question, with the document, to the helper you picked"><Send size={12} /> Ask</button>
        </div>
      </div>
    </div>
  );
}

/** What a rework would change: struck words out, underlined words in. */
function Preview({ ops }: { ops: Op[] }) {
  if (!ops.some((o) => o.op !== "keep")) return <div className="doc-helper-text dim">No change suggested.</div>;
  return (
    <div className="doc-helper-text doc-helper-diff">
      {ops.map((o, i) => (o.op === "keep" ? <span key={i}>{o.text}</span> : o.op === "del" ? <del key={i}>{o.text}</del> : <ins key={i}>{o.text}</ins>))}
    </div>
  );
}
function ProjectSent({ p }: { p: NonNullable<Answer["project"]> }) {
  return (
    <details className="doc-helper-note">
      <summary>{p.sent.length ? `${p.sent.length} file${p.sent.length === 1 ? "" : "s"} from ${p.name} went with it` : `No files from ${p.name} could go with it`}</summary>
      <ul>
        {p.sent.map((f) => <li key={f.name}>{f.name}{f.cut ? " (its start)" : ""}</li>)}
        {p.left.map((f) => <li key={f.name} className="dim">{f.name}: {f.why}</li>)}
      </ul>
    </details>
  );
}

// demo mode: nothing is sent; an answer like a helper's, made here
function canned(turn: { question?: string; action?: ActionId }, selected: string, doc: string): Answer {
  const sent: Sent = { chars: Math.min(doc.length, DOC_MAX), of: doc.length, pages: 1, totalPages: 1, cut: false };
  const first = selected.split(/(?<=[.!?])\s+/)[0] ?? selected;
  // the sample proposal's buzzword lines (lib/demo-office.ts) have a plain version ready, for AI check → Rework
  const plain = DEMO_REWRITES[selected.replace(/\s+/g, " ").trim()];
  const text = turn.action === "continue" ? "The next step follows from this: check each part against the list before it goes out."
    : plain && (turn.action === "plainer" || turn.action === "shorter" || turn.action === "formal") ? plain
    : turn.action ? first
    : "In demo mode the helper doesn't run and nothing is sent. A real answer shows here, with Insert at cursor and Copy.";
  return { text, by: "Codex", via: "codex", note: "Demo mode: a sample answer, made in the browser.", sent, project: null };
}
