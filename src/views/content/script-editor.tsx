// The script, with notes pinned to passages ("show this here") and files attached to them.
// A plain textarea for writing (fast, native undo, spellcheck) over a mirror that paints the highlighted passages;
// the notes sit in the margin level with their passage. Every keystroke carries the notes' ranges along
// (src/lib/anchor.ts), and saves send those ranges so the server keeps the pins exact. Edits made outside the OS
// (an agent, Finder, another tab) are re-found by their words or flagged "lost its place" — never silently moved.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, History, ListPlus, MessageSquarePlus, Paperclip, Pencil, RotateCcw, X } from "lucide-react";
import { ApiError, api, contentFileUrl, patch, post, put, type CAsset, type Draft, type Note, type ProjectDetail } from "../../lib/api";
import { diffOne, mapRange } from "../../lib/anchor";
import { excerpt } from "../../lib/script-text";
import { toast, useStore } from "../../lib/store";
import { demoNet, isDemo } from "../../lib/demo-mode";
import { ago } from "../../lib/format";
import { enqueue, guessDest } from "../../lib/chunk-upload";
import { FormError } from "../form-error";
import { AssetPicker, AssetThumb, who } from "./common";
import { AGENT } from "../../lib/instance";
import { Button, EmptyLine, IconButton, Loading, Menu, Sec } from "../../components/ui";
import { NeedRow } from "../../components/NeedRow";
import { Dialog, confirmBox } from "../../components/Dialog";
import "./content.css";

type Range = { start: number; end: number };
type Composer = { range: Range; body: string; assetIds: string[]; picking: boolean; saving: boolean };

export function ScriptEditor({ detail, onComments, reload, focusId, onFocused, onMakeNeed }: {
  detail: ProjectDetail; onComments: (c: Note[]) => void; reload: () => void;
  focusId: string | null; onFocused: () => void; onMakeNeed: (c: Note) => void;
}) {
  const { d } = useStore();
  const pid = detail.project.id;
  const script = detail.script!;
  const [text, setText] = useState(script.text);
  const [baseSha, setBaseSha] = useState(script.sha);
  const [moved, setMoved] = useState<Record<string, Range | null>>({});
  const [status, setStatus] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [conflict, setConflict] = useState<{ current: string; sha: string } | null>(null);
  const [sel, setSel] = useState<Range>({ start: 0, end: 0 });
  const [composer, setComposer] = useState<Composer | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [reattach, setReattach] = useState<string | null>(null);
  const [panel, setPanel] = useState<null | "history" | { draft: Draft }>(null);

  const ta = useRef<HTMLTextAreaElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const textRef = useRef(text); textRef.current = text;
  const shaRef = useRef(baseSha); shaRef.current = baseSha;
  const movedRef = useRef(moved); movedRef.current = moved;
  const dirty = useRef(false);
  const seen = useRef(new Set<string>([script.sha])); // shas we've had — an older poll can't roll the editor back
  const expectChange = useRef(false); // a draft was just accepted here: the new file is that, no "changed on disk" alarm
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // The file changed outside the OS and we have nothing unsaved: take the new version.
  useEffect(() => {
    const s = detail.script;
    if (!s || dirty.current || s.sha === shaRef.current || seen.current.has(s.sha)) return;
    seen.current.add(s.sha);
    setText(s.text); setBaseSha(s.sha); setMoved({});
    if (expectChange.current) expectChange.current = false;
    else toast(d, "The script was changed elsewhere. This is the new version.");
  }, [detail.script?.sha]);

  const comments = detail.comments;
  // where each note sits in the text on screen right now
  const placeIn = useCallback((c: Note, m: Record<string, Range | null>, t: string): Range | null => {
    if (c.id in m) return m[c.id];
    if (c.state === "orphaned") return null;
    if (t.slice(c.start, c.end) === c.quote) return { start: c.start, end: c.end };
    let best = -1;
    for (let i = t.indexOf(c.quote); i >= 0; i = t.indexOf(c.quote, i + 1)) if (best < 0 || Math.abs(i - c.start) < Math.abs(best - c.start)) best = i;
    return best >= 0 ? { start: best, end: best + c.quote.length } : null;
  }, []);

  const save = useCallback(async (force = false) => {
    if (!dirty.current && !force) return;
    clearTimeout(timer.current);
    if (demoNet()) { dirty.current = false; setStatus("saved"); return; } // a sample script: typing works, nothing is kept
    const sentText = textRef.current;
    const anchors = Object.entries(movedRef.current).map(([id, r]) => (r ? { id, start: r.start, end: r.end } : { id, start: null }));
    setStatus("saving");
    try {
      const res = await put<{ sha: string; comments: Note[] }>(`/os/api/content/${pid}/script`, { text: sentText, baseSha: shaRef.current, anchors, force });
      seen.current.add(res.sha);
      setBaseSha(res.sha); shaRef.current = res.sha;
      setConflict(null);
      onComments(res.comments);
      if (textRef.current === sentText) { dirty.current = false; setMoved({}); setStatus("saved"); }
      else { setStatus("dirty"); timer.current = setTimeout(() => save(), 1200); }
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 409 && typeof e.data?.current === "string") { setConflict({ current: e.data.current, sha: e.data.sha }); setStatus("error"); }
      else { setStatus("error"); toast(d, `Script not saved: ${e.message}`, true); }
    }
  }, [pid]);

  // leaving the tab (or the page) with unsaved words: save them
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); if (dirty.current) save(); };
  }, [save]);

  const onInput = (next: string) => {
    const ch = diffOne(textRef.current, next);
    if (ch) {
      const cur = textRef.current;
      setMoved((m) => {
        const out = { ...m };
        for (const c of comments) { const r = placeIn(c, m, cur); if (r) out[c.id] = mapRange(r, ch); }
        return out;
      });
      setComposer((cp) => { if (!cp) return cp; const r = mapRange(cp.range, ch); return r ? { ...cp, range: r } : null; });
    }
    setText(next);
    dirty.current = true;
    setStatus("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save(), 1200);
  };

  // auto-grow: the page scrolls, not the textarea, so the mirror and the margin notes stay aligned
  useLayoutEffect(() => {
    const t = ta.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${t.scrollHeight + 2}px`;
  }, [text]);

  const readSel = () => {
    const t = ta.current;
    if (!t) return;
    const r = { start: t.selectionStart, end: t.selectionEnd };
    setSel((s) => (s.start === r.start && s.end === r.end ? s : r));
    if (r.start === r.end) {
      const hit = visible.find((v) => v.r.start <= r.start && v.r.end >= r.start);
      if (hit) setActive(hit.c.id);
    }
  };

  const selectRange = (r: Range) => {
    const t = ta.current;
    if (!t) return;
    t.focus({ preventScroll: true });
    t.setSelectionRange(r.start, r.end);
    setSel(r);
    const m = mirror.current?.querySelector<HTMLElement>(`mark[data-ids~="${CSS.escape(active ?? "")}"]`);
    (m ?? t).scrollIntoView({ block: "center", behavior: "smooth" });
  };

  const openComposer = () => {
    if (sel.end <= sel.start) { toast(d, "Select the words in the script first"); return; }
    setComposer({ range: { ...sel }, body: "", assetIds: [], picking: false, saving: false });
    setActive(null);
  };

  const submitComposer = async () => {
    if (!composer) return;
    setComposer({ ...composer, saving: true });
    try {
      if (dirty.current) await save();
      if (dirty.current) throw new Error("the script didn't save — try again");
      const r = composer.range;
      const c = await post<Note>(`/os/api/content/${pid}/comments`, { start: r.start, end: r.end, body: composer.body, assetIds: composer.assetIds, baseSha: shaRef.current });
      onComments([...comments, c]);
      setComposer(null);
      setActive(c.id);
    } catch (e: any) {
      toast(d, e.message, true);
      setComposer((cp) => (cp ? { ...cp, saving: false } : cp));
    }
  };

  const doReattach = async (id: string) => {
    if (sel.end <= sel.start) { toast(d, "Select the passage this note belongs to, then click Reattach"); return; }
    if (dirty.current) await save();
    try {
      const c = await patch<Note>(`/os/api/content/${pid}/comments/${id}`, { reattach: sel });
      onComments(comments.map((x) => (x.id === id ? c : x)));
      setReattach(null); setActive(id);
      toast(d, "Note reattached");
    } catch (e: any) { toast(d, e.message, true); }
  };

  // what's on screen: open notes (and resolved ones if shown) that have a place in the current text
  const visible = useMemo(() => comments
    .filter((c) => c.status === "open" || showResolved)
    .map((c) => ({ c, r: placeIn(c, moved, text) }))
    .filter((x): x is { c: Note; r: Range } => !!x.r && x.r.end > x.r.start)
    .sort((a, b) => a.r.start - b.r.start || a.r.end - b.r.end), [comments, moved, text, showResolved]);
  const numbers = useMemo(() => new Map(visible.filter((v) => v.c.status === "open").map((v, i) => [v.c.id, i + 1])), [visible]);
  const lost = comments.filter((c) => c.status === "open" && !visible.some((v) => v.c.id === c.id));

  // mirror pieces: cut at every passage edge plus the selection, so we can measure where things are
  const pieces = useMemo(() => {
    const cuts = new Set<number>([0, text.length, sel.start, sel.end]);
    if (composer) { cuts.add(composer.range.start); cuts.add(composer.range.end); }
    for (const v of visible) { cuts.add(v.r.start); cuts.add(v.r.end); }
    const pts = [...cuts].filter((x) => x >= 0 && x <= text.length).sort((a, b) => a - b);
    const out: { from: number; to: number; ids: string[]; draft: boolean }[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (a === b) continue;
      out.push({ from: a, to: b, ids: visible.filter((v) => v.r.start <= a && v.r.end >= b).map((v) => v.c.id), draft: !!composer && composer.range.start <= a && composer.range.end >= b });
    }
    return out;
  }, [text, visible, sel, composer]);

  // measure: each passage's top, the selection's position, the width (margin notes only when there's room)
  const [marks, setMarks] = useState<Record<string, number>>({});
  const [caret, setCaret] = useState<{ top: number; left: number; startTop: number } | null>(null);
  const [wide, setWide] = useState(() => window.innerWidth >= 1200);
  useLayoutEffect(() => {
    const m = mirror.current;
    if (!m) return;
    const tops: Record<string, number> = {};
    m.querySelectorAll<HTMLElement>("mark[data-ids]").forEach((el) => { for (const id of el.dataset.ids!.split(" ")) if (id && !(id in tops)) tops[id] = el.offsetTop; });
    const draft = m.querySelector<HTMLElement>("mark.draft");
    if (draft) tops.__composer = draft.offsetTop;
    setMarks((p) => (JSON.stringify(p) === JSON.stringify(tops) ? p : tops));
    const end = m.querySelector<HTMLElement>("[data-sel-end]"), start = m.querySelector<HTMLElement>("[data-sel-start]");
    const next = end && start ? { top: end.offsetTop, left: end.offsetLeft, startTop: start.offsetTop } : null;
    setCaret((p) => (JSON.stringify(p) === JSON.stringify(next) ? p : next));
  });
  // margin notes need room beside the script; below ~900px they stack under it. Checked every render (cheap) and on
  // resize, so a panel opening or a phone rotating always lands on the right layout.
  useLayoutEffect(() => { const w = wrap.current?.clientWidth ?? 0; if (w && (w >= 900) !== wide) setWide(w >= 900); });
  useEffect(() => {
    const w = wrap.current;
    if (!w) return;
    const ro = new ResizeObserver(() => setWide(w.clientWidth >= 900));
    ro.observe(w);
    return () => ro.disconnect();
  }, []);

  // margin layout: each card level with its passage, pushed down just enough not to overlap the one above
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const [heights, setHeights] = useState<Record<string, number>>({});
  useLayoutEffect(() => {
    const h: Record<string, number> = {};
    cardRefs.current.forEach((el, id) => { h[id] = el.offsetHeight; });
    setHeights((p) => (JSON.stringify(p) === JSON.stringify(h) ? p : h));
  });
  const order = [...visible.map((v) => v.c.id), ...(composer ? ["__composer"] : [])].sort((a, b) => (marks[a] ?? 0) - (marks[b] ?? 0));
  const tops: Record<string, number> = {};
  let y = 0;
  for (const id of order) { const want = marks[id] ?? 0; tops[id] = Math.max(want, y); y = tops[id] + (heights[id] ?? 90) + 8; }

  // focus a note asked for from elsewhere (Needs → "go to note")
  useEffect(() => {
    if (!focusId) return;
    const v = visible.find((x) => x.c.id === focusId);
    setActive(focusId);
    if (v) setTimeout(() => selectRange(v.r), 50);
    onFocused();
  }, [focusId]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.altKey && e.key.toLowerCase() === "m") { e.preventDefault(); openComposer(); }
    else if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); save(); }
    else if (e.key === "Escape") { setComposer(null); setReattach(null); }
  };

  const proposed = detail.drafts.filter((x) => x.state === "proposed");
  const resolvedCount = comments.filter((c) => c.status === "resolved").length;

  const card = (c: Note) => (
    <NoteCard key={c.id} c={c} n={numbers.get(c.id)} active={active === c.id} pid={pid} assets={detail.assets}
      onRef={(el) => { if (el) cardRefs.current.set(c.id, el); else cardRefs.current.delete(c.id); }}
      style={wide ? { position: "absolute", top: tops[c.id] ?? 0, left: 0, right: 0 } : undefined}
      onFocus={() => { setActive(c.id); const v = visible.find((x) => x.c.id === c.id); if (v) selectRange(v.r); }}
      onUpdated={(n) => onComments(comments.map((x) => (x.id === n.id ? n : x)))} onMakeNeed={() => onMakeNeed(c)} />
  );

  return (
    <div className="script-area">
      <div className="script-bar">
        <span className={`save-state ${status}`}>{status === "saving" ? "Saving…" : status === "dirty" ? "Unsaved" : status === "error" ? "Not saved" : isDemo() ? "Demo script, not saved" : "Saved"}</span>
        <Menu label="More" align="end" items={[
          { label: "Comment on the selection", hint: "⌘⌥M", icon: <MessageSquarePlus size={13} />, disabled: sel.end <= sel.start, onClick: openComposer },
          ...(resolvedCount > 0 ? [{ label: `Show resolved notes (${resolvedCount})`, on: showResolved, onClick: () => setShowResolved(!showResolved) }] : []),
          { label: "History", icon: <History size={13} />, onClick: () => setPanel("history") },
        ]} />
      </div>

      {conflict && (
        <div className="banner alert conflict">
          <div className="grow"><b>The script changed somewhere else while you were editing</b>{` (${AGENT}, Finder, or another tab). Nothing has been overwritten.`}</div>
          <Button size="sm" onClick={() => { seen.current.add(conflict.sha); setText(conflict.current); setBaseSha(conflict.sha); setMoved({}); dirty.current = false; setStatus("saved"); setConflict(null); reload(); }}>Use the other version</Button>
          <Button size="sm" onClick={() => save(true)} title="Saves your text; the other version is kept in History">Keep mine</Button>
        </div>
      )}
      {proposed.length > 0 && <div className="needs">{proposed.map((dr) => (
        <NeedRow key={dr.id} title={`${who(dr.author)} proposed a script draft`} meta={[dr.note, ago(dr.createdAt)].filter(Boolean).join(" · ")} state="Review" onClick={() => setPanel({ draft: dr })} />
      ))}</div>}
      {reattach && <div className="banner"><span className="grow">Select the passage this note belongs to, then press <b>Reattach here</b>.</span><Button kind="ghost" size="sm" onClick={() => setReattach(null)}>Cancel</Button></div>}

      {lost.length > 0 && (
        <section>
          <Sec label={`Lost Their Place · ${lost.length}`} help="The words these notes were pinned to are gone from the script." />
          <div className="panel">{lost.map((c) => (
            <div key={c.id} className="list-row">
              <span className="list-row-main"><span className="list-row-title">{c.body || "Files only"}</span><span className="list-row-meta">Was on “{excerpt(c.quote, 110)}”</span></span>
              {reattach === c.id && sel.end > sel.start ? <Button kind="primary" size="sm" onClick={() => doReattach(c.id)}>Reattach to “{excerpt(text.slice(sel.start, sel.end), 30)}”</Button>
                : <Button size="sm" icon={<RotateCcw size={12} />} onClick={() => { setReattach(c.id); ta.current?.focus(); }}>Reattach…</Button>}
            </div>
          ))}</div>
        </section>
      )}
      <div className={`script-layout ${wide ? "wide" : ""}`} ref={wrap}>
        <div className="script-col">
          <div className="script-wrap">
            <div className="script-mirror" ref={mirror} aria-hidden>
              {pieces.map((p) => {
                const markers = <>{p.from === sel.start && <span data-sel-start />}{p.from === sel.end && <span data-sel-end />}</>;
                const t = text.slice(p.from, p.to);
                if (!p.ids.length && !p.draft) return <span key={p.from}>{markers}{t}</span>;
                const res = p.ids.every((id) => comments.find((c) => c.id === id)?.status === "resolved");
                return <mark key={p.from} data-ids={p.ids.join(" ")} className={`${p.ids.includes(active ?? "") ? "on" : ""} ${res ? "res" : ""} ${p.draft ? "draft" : ""}`}>{markers}{t}</mark>;
              })}
              {sel.end === text.length && <span data-sel-end />}{sel.start === text.length && <span data-sel-start />}{"​"}
            </div>
            <textarea data-draft="" ref={ta} className="script-input" value={text} spellCheck onChange={(e) => onInput(e.target.value)}
              onSelect={readSel} onKeyUp={readSel} onMouseUp={readSel} onKeyDown={onKeyDown} aria-label="Script" />
            {caret && sel.end > sel.start && !composer && (
              <button className="float-comment" style={{ top: caret.top + 28, left: Math.max(0, Math.min(caret.left - 10, (wrap.current?.clientWidth ?? 600) - 200)) }}
                onMouseDown={(e) => e.preventDefault()} onClick={() => (reattach ? doReattach(reattach) : openComposer())}>
                {reattach ? <><RotateCcw size={12} /> Reattach here</> : <><MessageSquarePlus size={12} /> Comment</>}
              </button>
            )}
          </div>
        </div>

        <div className="notes-col">
          <div className="notes-rail" style={wide ? { height: Math.max(y, 40) } : undefined}>
            {composer && (
              <div className="note composer-note" ref={(el) => { if (el) cardRefs.current.set("__composer", el); else cardRefs.current.delete("__composer"); }}
                style={wide ? { position: "absolute", top: tops.__composer ?? 0, left: 0, right: 0 } : undefined}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault(); e.stopPropagation();
                  const files = e.dataTransfer.files;
                  if (!files.length) return;
                  enqueue(pid, files, (f) => guessDest(f.name, "b-roll"), { onDone: (st) => { if (st.assetId) setComposer((cp) => (cp ? { ...cp, assetIds: [...cp.assetIds, st.assetId!] } : cp)); reload(); } });
                  toast(d, `Uploading ${files.length} file${files.length > 1 ? "s" : ""}. They'll be on this note once they're in.`);
                }}>
                <div className="note-quote">“{excerpt(text.slice(composer.range.start, composer.range.end), 140)}”</div>
                <textarea className="textarea" autoFocus rows={3} aria-label="Note" placeholder="What goes here? Show the dashboard, hands on a keyboard…" value={composer.body}
                  onChange={(e) => setComposer({ ...composer, body: e.target.value })}
                  onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submitComposer(); if (e.key === "Escape") setComposer(null); }} />
                {composer.assetIds.length > 0 && (
                  <div className="note-files">{composer.assetIds.map((id) => { const a = detail.assets.find((x) => x.id === id); return a ? <span key={id} className="note-file"><AssetThumb a={a} w={120} /><span className="ellipsis">{a.name}</span><IconButton label={`Take ${a.name} off this note`} icon={<X size={11} />} onClick={() => setComposer({ ...composer, assetIds: composer.assetIds.filter((x) => x !== id) })} /></span> : null; })}</div>
                )}
                {composer.picking && <AssetPicker projectId={pid} assets={detail.assets} chosen={composer.assetIds}
                  onToggle={(a) => { setComposer((cp) => cp && ({ ...cp, assetIds: cp.assetIds.includes(a.id) ? cp.assetIds.filter((x) => x !== a.id) : [...cp.assetIds, a.id] })); if (!detail.assets.some((x) => x.id === a.id)) reload(); }}
                  onClose={() => setComposer({ ...composer, picking: false })} />}
                <div className="note-actions">
                  <IconButton label="Attach a file (or drop one here)" icon={<Paperclip size={13} />} aria-expanded={composer.picking} onClick={() => setComposer({ ...composer, picking: !composer.picking })} />
                  <div className="grow" />
                  <Button kind="ghost" size="sm" onClick={() => setComposer(null)}>Cancel</Button>
                  <Button kind="primary" size="sm" disabled={composer.saving || (!composer.body.trim() && !composer.assetIds.length)} onClick={submitComposer}>Comment</Button>
                </div>
              </div>
            )}
            {visible.map((v) => card(v.c))}
            {!visible.length && !composer && !lost.length && (
              <div className="notes-empty"><EmptyLine>Select words in the script to pin a note to them.</EmptyLine></div>
            )}
          </div>
        </div>
      </div>

      {panel === "history" && <HistoryPanel pid={pid} onClose={() => setPanel(null)} onLoad={(t) => { onInput(t); setPanel(null); toast(d, "Loaded into the editor. It saves like any edit."); }} />}
      {panel && typeof panel === "object" && <DraftPanel pid={pid} draft={panel.draft} current={text} baseSha={baseSha} dirty={status !== "saved"}
        onClose={() => setPanel(null)} onDone={() => { setPanel(null); dirty.current = false; expectChange.current = true; reload(); }} />}
    </div>
  );
}

function NoteCard({ c, n, active, pid, assets, onRef, style, onFocus, onUpdated, onMakeNeed }: {
  c: Note; n?: number; active: boolean; pid: string; assets: CAsset[]; onRef: (el: HTMLDivElement | null) => void; style?: React.CSSProperties;
  onFocus: () => void; onUpdated: (c: Note) => void; onMakeNeed: () => void;
}) {
  const { d } = useStore();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(c.body);
  const [picking, setPicking] = useState(false);
  useEffect(() => { if (!editing) setBody(c.body); }, [c.body, editing]);
  const upd = async (b: any) => { try { onUpdated(await patch<Note>(`/os/api/content/${pid}/comments/${c.id}`, b)); } catch (e: any) { toast(d, e.message, true); } };
  return (
    <div ref={onRef} style={style} className={`note row-hover ${active ? "on" : ""} ${c.status === "resolved" ? "resolved" : ""}`} onClick={onFocus}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault(); e.stopPropagation();
        if (!e.dataTransfer.files.length) return;
        enqueue(pid, e.dataTransfer.files, (f) => guessDest(f.name, "b-roll"), { onDone: (st) => st.assetId && upd({ addAssets: [st.assetId] }) });
        toast(d, "Uploading. It'll be on this note once it's in.");
      }}>
      <div className="note-head">
        {n && <span className="note-n num">{n}</span>}
        <span className="list-row-meta" title={`${who(c.author)} · ${ago(c.createdAt)}`}>{who(c.author)} · {ago(c.createdAt)}</span>
        <span className="row-acts" onClick={(e) => e.stopPropagation()}>
          <IconButton label={c.status === "open" ? "Mark done" : "Reopen"} icon={c.status === "open" ? <Check size={13} /> : <RotateCcw size={13} />} onClick={() => upd({ status: c.status === "open" ? "resolved" : "open" })} />
          <Menu label="More" align="end" items={[
            { label: "Edit", icon: <Pencil size={13} />, onClick: () => setEditing(true) },
            { label: "Attach a file…", icon: <Paperclip size={13} />, note: "Or drop one on the note", onClick: () => setPicking(true) },
            { label: "Make a need", icon: <ListPlus size={13} />, note: "Adds it to what this video still needs", onClick: onMakeNeed },
          ]} />
        </span>
      </div>
      {c.state === "edited" && <div className="note-changed" onClick={(e) => e.stopPropagation()}><span title={`Was: “${c.origQuote}”`}>Its words in the script changed.</span><Button kind="ghost" size="sm" onClick={() => upd({ acknowledge: true })}>Still right</Button></div>}
      {editing ? (
        <textarea className="textarea" autoFocus rows={3} aria-label="Edit the note" value={body} onClick={(e) => e.stopPropagation()} onChange={(e) => setBody(e.target.value)}
          onBlur={() => { setEditing(false); if (body !== c.body) upd({ body }); }}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") (e.target as HTMLTextAreaElement).blur(); if (e.key === "Escape") { setBody(c.body); setEditing(false); } }} />
      ) : (
        <div className="note-body" onDoubleClick={() => setEditing(true)} title="Double-click to edit">{c.body || <span className="dim">Files only</span>}</div>
      )}
      {c.assets.length > 0 && (
        <div className="note-files">
          {c.assets.map((a) => (
            <span key={a.id} className={`note-file ${a.missing ? "missing" : ""}`} title={a.rel}>
              <a href={contentFileUrl(a.id)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}><AssetThumb a={a} w={120} /></a>
              <span className="ellipsis">{a.name}</span>
              <IconButton label={`Take ${a.name} off this note`} title="Detach from this note (the file stays)" icon={<X size={11} />} onClick={(e) => { e.stopPropagation(); upd({ removeAssets: [a.id] }); }} />
            </span>
          ))}
        </div>
      )}
      {picking && <div onClick={(e) => e.stopPropagation()}><AssetPicker projectId={pid} assets={assets} chosen={c.assets.map((a) => a.id)}
        onToggle={(a) => upd(c.assets.some((x) => x.id === a.id) ? { removeAssets: [a.id] } : { addAssets: [a.id] })} onClose={() => setPicking(false)} /></div>}
    </div>
  );
}

function HistoryPanel({ pid, onClose, onLoad }: { pid: string; onClose: () => void; onLoad: (text: string) => void }) {
  const [revs, setRevs] = useState<{ id: number; author: string; reason: string; at: string; chars: number }[] | null>(null);
  const [open, setOpen] = useState<{ id: number; text: string } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api<any[]>(`/os/api/content/${pid}/script/revisions`).then(setRevs).catch((e) => setErr(e.message)); }, [pid]);
  return (
    <Dialog title="Script History" size="wide" bodyClassName="modal-split" onClose={onClose}>
          <div className="modal-list">
            {!revs && !err && <Loading />}
            {revs?.length === 0 && <EmptyLine>No earlier versions yet. One is kept every 10 minutes of editing, and before anything overwrites the script.</EmptyLine>}
            {revs?.map((r) => (
              <button key={r.id} type="button" className={`row ${open?.id === r.id ? "selected" : ""}`} aria-current={open?.id === r.id || undefined} onClick={() => api<any>(`/os/api/content/${pid}/script/revisions/${r.id}`).then((x) => { setErr(""); setOpen({ id: r.id, text: x.text }); }, (e) => setErr(e.message))}>
                <span className="ellipsis">{new Date(r.at).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span><span className="count">{who(r.author)}</span>
              </button>
            ))}
          </div>
          <div className="modal-body">
            <FormError>{err}</FormError>
            {open ? <><pre className="rev-text">{open.text}</pre><Button size="sm" onClick={() => onLoad(open.text)}>Use this version</Button></> : <EmptyLine>Pick a version.</EmptyLine>}
          </div>
    </Dialog>
  );
}

function DraftPanel({ pid, draft, current, baseSha, dirty, onClose, onDone }: { pid: string; draft: Draft; current: string; baseSha: string; dirty: boolean; onClose: () => void; onDone: () => void }) {
  const { d } = useStore();
  const [err, setErr] = useState("");
  const decide = async (action: "accept" | "append" | "dismiss") => {
    if (action === "dismiss" && !await confirmBox({ title: "Dismiss this draft?", body: `${who(draft.author)}'s draft goes away. Your script stays as it is.`, yes: "Dismiss", danger: true })) return;
    if (action === "accept" && !await confirmBox({ title: "Replace your script with this draft?", body: "Your script now is kept in History.", yes: "Replace my script" })) return;
    setErr("");
    try {
      await post(`/os/api/content/${pid}/drafts/${draft.id}`, { action, baseSha });
      toast(d, action === "accept" ? "Script replaced with the draft; the old version is in History" : action === "append" ? "Draft added to the end of the script" : "Draft dismissed");
      onDone();
    } catch (e: any) { setErr(e.message); }
  };
  return (
    <Dialog title={`Draft from ${who(draft.author)} · ${ago(draft.createdAt)}`} size="wide" bodyClassName="draft-body" onClose={onClose}
      footer={<>
          {dirty && <span className="alert-text small">Your latest edits aren't saved yet. Wait for “Saved” before replacing.</span>}
          <div className="grow" />
          <Button onClick={() => decide("dismiss")}>Dismiss</Button>
          <Button disabled={dirty} onClick={() => decide("accept")}>Replace my script</Button>
          <Button kind="primary" disabled={dirty} onClick={() => decide("append")}>Add to the end of my script</Button>
      </>}>
        <FormError>{err}</FormError>
        {draft.note && <div className="banner">{draft.note}</div>}
        <div className="draft-cols">
          <div><div className="label">Your script now</div><pre className="rev-text">{current}</pre></div>
          <div><div className="label signal-text">Proposed</div><pre className="rev-text">{draft.body}</pre></div>
        </div>
    </Dialog>
  );
}
