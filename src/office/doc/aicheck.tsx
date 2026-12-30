// AI check, a tab beside the page (side.tsx), on an OS with a Winston AI key: press Check and the document's words, as
// they read with every change accepted, go to Winston (server/office-aicheck.ts), which scores how much of it reads as
// written by AI. The sentences that do are listed in reading order and highlighted on the page (aicheck-text.ts): click
// one to go to it. Outside schoolwork, Rework selects it and opens the helper; a School document gets no Rework (the
// student rewrites their own lines). A check made on School's page arrives here when the document opens (lib/aicheck.ts
// handOff), marked without a second check. The score is Winston's estimate, not proof. Nothing goes until Check is
// pressed, and a check spends Winston credits (one a word), so the panel says about how many first. In demo mode
// nothing is sent: a sample score is made here.
import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Loader2, RefreshCw, ScanText, Sparkles, TriangleAlert } from "lucide-react";
import { post } from "../../lib/api";
import { isDemo } from "../../lib/demo-mode";
import { AI_TEXT_MAX, AI_TEXT_MIN, band, creditsNow, takeHandOffs, VERDICT, type AiCheck, type AiStatus } from "../../lib/aicheck";
import { DEMO_REWRITES } from "../../lib/demo-office";
import { checkText, hideMarks, locate, markAt, showMarks, type AiMark } from "./aicheck-text";

const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
const day = (iso: string | null) => { if (!iso) return ""; const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : ` on ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`; };

export function AiCheckPanel({ editor, name, loc, status, height, onError, onRework, onShow }: {
  editor: Editor; name: string; loc: string; status: AiStatus; height: number; onError: (m: string) => void;
  onRework: (() => void) | null; onShow: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [res, setRes] = useState<{ check: AiCheck; found: boolean[]; from: "here" | "school" } | null>(null);
  const [stale, setStale] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [left, setLeft] = useState<{ credits: number | null; at: string | null }>({ credits: status.credits, at: status.at });
  useEffect(() => { setLeft({ credits: status.credits, at: status.at }); }, [status.credits, status.at]);
  // the document's size now, for the credits estimate; and whether it has changed since the check
  const [size, setSize] = useState(() => { const t = checkText(editor.state.doc); return { chars: t.length, words: words(t) }; });
  useEffect(() => {
    let t = 0;
    // (and a flagged sentence whose words changed lost its mark: the list shows it as changed, with no Go or Rework)
    const on = () => {
      setStale(true); clearTimeout(t);
      t = window.setTimeout(() => {
        const x = checkText(editor.state.doc); setSize({ chars: x.length, words: words(x) });
        setRes((r) => { if (!r) return r; const found = r.found.map((f, i) => f && (band(r.check.sentences[i].score) === "human" || !!markAt(editor.state, i))); return found.every((f, i) => f === r.found[i]) ? r : { ...r, found }; });
      }, 400);
    };
    editor.on("update", on);
    return () => { clearTimeout(t); editor.off("update", on); };
  }, [editor]);
  // the highlight goes with the panel's document: off when this editor closes
  useEffect(() => () => { try { showMarks(editor.state, (tr) => editor.view.dispatch(tr), []); } catch { /* the editor is gone already */ } }, [editor]);

  // a score's sentences, found in the document as it is now and marked
  const show = (check: AiCheck, from: "here" | "school") => {
    const spots = locate(editor.state.doc, check.sentences.map((s) => s.text));
    const marks: AiMark[] = [];
    check.sentences.forEach((s, i) => { const at = spots[i]; if (at) marks.push({ ...at, i, score: s.score }); });
    showMarks(editor.state, (tr) => editor.view.dispatch(tr), marks);
    setRes({ check, found: spots.map(Boolean), from }); setStale(false); setHidden(false); setError(null);
    if (check.credits.left !== null) { setLeft({ credits: check.credits.left, at: new Date().toISOString() }); creditsNow(check.credits.left); }
  };
  // a check made on School's page for this document: shown here as it opens (or now, if it's open), no second check
  const shown = useRef(onShow);
  shown.current = onShow;
  useEffect(() => takeHandOffs(loc, (c) => { show(c, "school"); shown.current(); }), [editor, loc]);

  const run = async () => {
    const text = checkText(editor.state.doc);
    if (text.length < AI_TEXT_MIN) { onError(`Winston needs at least ${AI_TEXT_MIN} characters to score; this document has ${text.length}.`); return; }
    if (text.length > AI_TEXT_MAX) { onError(`Winston scores up to ${AI_TEXT_MAX.toLocaleString()} characters at a time; this document has ${text.length.toLocaleString()}.`); return; }
    setBusy(true); setError(null);
    try { show(isDemo() ? sample(text) : await post<AiCheck>("/os/api/office/aicheck", { text, name }), "here"); }
    catch (e: any) { setError(e?.message ?? String(e)); }
    finally { setBusy(false); }
  };
  const clear = () => { showMarks(editor.state, (tr) => editor.view.dispatch(tr), []); setRes(null); setError(null); };
  const toggle = (h: boolean) => { setHidden(h); hideMarks(editor.state, (tr) => editor.view.dispatch(tr), h); };
  // go to a flagged sentence where its words are now: selected, in view
  const go = (i: number) => {
    const at = markAt(editor.state, i);
    if (!at) { setRes((r) => r && { ...r, found: r.found.map((f, k) => (k === i ? false : f)) }); return false; }
    if (hidden) toggle(false);
    editor.chain().setTextSelection(at).focus().run();
    try { const el = editor.view.domAtPos(at.from).node as Node; (el.nodeType === 1 ? (el as Element) : el.parentElement)?.scrollIntoView({ block: "center", behavior: "smooth" }); } catch {}
    return true;
  };

  const flagged = res ? res.check.sentences.map((s, i) => ({ ...s, i, found: res.found[i] })).filter((s) => band(s.score) !== "human") : [];
  const estimate = `About ${size.words.toLocaleString()} credit${size.words === 1 ? "" : "s"} (one a word)`;
  const credits = left.credits === null ? "" : `${left.credits.toLocaleString()} left${day(left.at)}`;
  return (
    <div className="doc-helper doc-aic" style={{ maxHeight: height }}>
      <div className="doc-side-label">AI check · Winston AI</div>
      {!res && !busy && (
        <p className="dim doc-helper-empty">Scores how much of this document reads as written by AI, and marks the sentences that do. The words go to Winston AI (gowinston.ai) only when you press Check.</p>
      )}
      {res && (
        <div className={`doc-aic-score ${band(res.check.score)}`}>
          <div className="doc-aic-big"><b>{res.check.score}%</b> human</div>
          <div className="doc-aic-bar" aria-hidden><i style={{ width: `${res.check.score}%` }} /></div>
          <div>{VERDICT[band(res.check.score)]}</div>
          <div className="doc-aic-meta mono">
            {[res.from === "school" && "checked from School", res.check.version && (isDemo() ? "sample" : `Winston ${res.check.version}`), res.check.credits.used !== null && `${res.check.credits.used.toLocaleString()} credits used`, res.check.readability !== null && `readability ${res.check.readability}`].filter(Boolean).join(" · ")}
          </div>
        </div>
      )}
      {res?.check.shaky && <div className="doc-helper-note"><TriangleAlert size={12} /> Under 600 characters: Winston says scores this short aren't reliable.</div>}
      {(res?.check.tricks.zeroWidth || res?.check.tricks.lookAlike) && (
        <div className="doc-helper-err"><TriangleAlert size={12} /> Winston found {res.check.tricks.zeroWidth ? "invisible spaces" : ""}{res.check.tricks.zeroWidth && res.check.tricks.lookAlike ? " and " : ""}{res.check.tricks.lookAlike ? "look-alike letters" : ""} in the text, which reviewers treat as an attempt to fool a detector. Take them out.</div>
      )}
      {res && stale && <div className="doc-helper-note">The document has changed since this check.</div>}
      {error && <div className="doc-helper-err">{error}</div>}
      <div className="doc-helper-btns">
        <button className="btn sm primary" disabled={busy} onClick={() => void run()} title={`${estimate}. ${credits ? `Winston said ${credits}.` : ""}`}>
          {busy ? <Loader2 size={12} className="spin" /> : res ? <RefreshCw size={12} /> : <ScanText size={12} />} {busy ? "Checking…" : res ? "Check again" : "Check"}
        </button>
        {res && <label className="doc-aic-show"><input type="checkbox" checked={!hidden} onChange={(e) => toggle(!e.target.checked)} /> Highlight</label>}
        {res && <button className="btn sm ghost" disabled={busy} onClick={clear} title="Take the score and the highlight off">Clear</button>}
      </div>
      <div className="doc-aic-cost dim">{estimate}{credits ? `; ${credits}` : ""}.</div>
      {res && (
        <div className="doc-helper-turns doc-aic-list">
          {flagged.length ? <div className="doc-side-label">{flagged.length} sentence{flagged.length === 1 ? "" : "s"} to look at</div> : <p className="dim doc-helper-empty">No sentence reads as written by AI.</p>}
          {flagged.map((s) => (
            <div key={s.i} className={`doc-aic-row ${band(s.score)} ${s.found ? "" : "gone"}`}>
              <button className="doc-aic-go" disabled={!s.found} onClick={() => go(s.i)} title={s.found ? "Go to it" : "Those words have changed since the check"}>
                <span className={`chip ${band(s.score) === "ai" ? "alert" : band(s.score) === "mixed" ? "signal" : "quiet"}`}>{s.score}%</span>
                <span className="doc-aic-text">{s.text.trim()}</span>
              </button>
              {s.found && onRework && <button className="btn sm ghost" onClick={() => { if (go(s.i)) onRework(); }} title="Select it and open the helper: Plainer, Shorter, or ask for it in your own words"><Sparkles size={11} /> Rework</button>}
            </div>
          ))}
          <div className="doc-aic-legend dim"><span className="doc-ai doc-ai-ai">under 50%</span> reads as AI · <span className="doc-ai doc-ai-mixed">50–74%</span> mixed · the rest reads as a person's. Winston's estimate, not proof: plain, formulaic writing by a person gets flagged too.</div>
        </div>
      )}
    </div>
  );
}

// demo mode: nothing is sent; a score like Winston's, made here. A text with the sample proposal's buzzword lines
// (DEMO_REWRITES) or words like them gets those marked and the rest as a person's; any other, made-up scores in turn
const TELLS = /\b(leverag\w*|synerg\w*|furthermore|moreover|robust|seamless\w*|cutting-edge|holistic|pivotal|in today's)\b/i;
function sample(text: string): AiCheck {
  const SCORES = [92, 34, 81, 58, 97, 12, 88, 71, 95, 46];
  const parts = text.split("\n").flatMap((l) => l.split(/(?<=[.!?])\s+/)).map((s) => s.trim()).filter(Boolean);
  const tells = parts.some((s) => TELLS.test(s) || s in DEMO_REWRITES);
  // names, headings, dates and short lines read as a person's; the made-up scores go to the full sentences
  let k = 0;
  const sentences = parts.map((s) => ({ text: s, score: s.length < 60 ? 96 : tells ? (TELLS.test(s) || s in DEMO_REWRITES ? 9 + (s.length % 11) : 86 + (s.length % 7)) : SCORES[k++ % SCORES.length] }));
  const full = sentences.filter((s) => s.text.length >= 60), of = full.length ? full : sentences;
  const score = Math.round(of.reduce((a, s) => a + s.score, 0) / Math.max(1, of.length));
  const used = words(text);
  return { score, sentences, chars: text.length, shaky: text.length < 600, credits: { used, left: Math.max(0, 2000 - used) }, readability: 54, version: "sample", language: "en", tricks: { zeroWidth: false, lookAlike: false } };
}
