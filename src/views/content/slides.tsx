// Slides tab (one video project): short Field Manual decks. Pick a layout per slide, fill the few words that go on
// it, put the talking points in notes, then Present (full screen, ← →, nothing else on screen) and screen-record.
// A presenter window shows notes + next slide on another screen. Export writes PNGs + notes into the project folder.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Download, FileDown, FileInput, Image as ImageIcon, Loader2, MonitorPlay, NotebookText, Plus, Sparkles, Trash2, X } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../components/HelperPick";
import { api, contentFileUrl, contentThumbUrl, del, post, put, type ProjectDetail } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { STOCK } from "../../lib/instance";
import { demoNet } from "../../lib/demo-mode";
import { Button, Empty, Field, IconButton, Loading, Menu, Seg } from "../../components/ui";
import { Dialog, confirmBox } from "../../components/Dialog";
import { SlideView } from "../../components/Slide";
import { BRAND_ART, LAYOUTS, blankSlide, defaultGround, type LayoutId, type Slide, type SlideImage, type SlideItem } from "../../lib/slides";
import { renderPng } from "../../lib/render-png";
import { ImportDialog } from "./slide-import";
import { FormError } from "../form-error";
import { Drop, who } from "./common";
import { enqueue } from "../../lib/chunk-upload";
import { ContentDeckExport } from "../../office/deck/ContentExport";
import "./social.css";
import "./content.css";

export type Deck = { id: string; projectId: string; title: string; slides: Slide[]; author: string; exportDir: string | null; exportedAt: string | null; updatedAt: string };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const load = (k: string, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function SlidesTab({ detail }: { detail: ProjectDetail }) {
  const { d } = useStore();
  const p = detail.project;
  const [decks, setDecks] = useState<Deck[] | null>(null);
  const [deckId, setDeckId] = useState<string>(() => load(`bwos.deck.${p.id}`));
  const [importing, setImporting] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const hasScript = !!detail.script?.text.trim();
  const reload = useCallback(() => api<Deck[]>(`/os/api/content/${p.id}/decks`).then(setDecks).catch((e) => { toast(d, e.message, true); setDecks([]); }), [p.id]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => keep(`bwos.deck.${p.id}`, deckId), [deckId]);
  if (!decks) return <Loading label="Loading the slides…" />;
  const deck = decks.find((x) => x.id === deckId) ?? decks[decks.length - 1];

  const newDeck = async () => {
    const first = { ...blankSlide("title", 1, STOCK), tag: `${p.code} // ${p.title}`.toUpperCase().slice(0, 60), title: p.title.toUpperCase() };
    try { const x = await post<Deck>(`/os/api/content/${p.id}/decks`, { title: `${p.code} slides`, slides: [first] }); setDecks([...decks, x]); setDeckId(x.id); }
    catch (e: any) { toast(d, e.message, true); }
  };
  const made = (x: Deck) => { setDecks([...decks, x]); setDeckId(x.id); };
  if (!deck) return (
    <>
      {importing && <ImportDialog projectId={p.id} deck={null} at={0} onClose={() => setImporting(false)} onDone={(x) => { setImporting(false); made(x); }} />}
      {drafting && <DraftDialog projectId={p.id} onClose={() => setDrafting(false)} onMade={made} />}
      <Empty title="No slides yet" action={<div className="slides-empty-acts">
        <Button kind="primary" icon={<Plus size={13} />} onClick={newDeck}>New deck</Button>
        <Button icon={<Sparkles size={13} />} disabled={!hasScript} title={hasScript ? undefined : "Write the script first"} onClick={() => setDrafting(true)}>Draft from the script</Button>
        <Button icon={<FileInput size={13} />} onClick={() => setImporting(true)}>Import</Button>
      </div>}>A short deck to talk through on camera.</Empty>
    </>
  );
  return (
    <DeckEditor key={deck.id} deck={deck} decks={decks} detail={detail} onPick={setDeckId} onNew={newDeck}
      onChanged={(x) => setDecks((ds) => ds?.map((y) => (y.id === x.id ? x : y)) ?? null)}
      onMade={made}
      onDeleted={() => { setDeckId(""); reload(); }} />
  );
}

// A first pass from the script, as a new deck
function DraftDialog({ projectId, onMade, onClose }: { projectId: string; onMade: (d: Deck) => void; onClose: () => void }) {
  const { d } = useStore();
  const thinkers = useThinkers() ?? []; // the shared list every picker follows (HelperPick)
  const [via, setVia] = useState(() => load("bwos.deck.via", "codex"));
  const [model, setModel] = useModel(via);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => keep("bwos.deck.via", via), [via]);
  const go = async () => {
    setBusy(true); setErr("");
    try { const x = await post<Deck>(`/os/api/content/${projectId}/decks/draft`, { via, model }); toast(d, `${x.slides.length} slides drafted. Check every one before you record.`); onClose(); onMade(x); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <Dialog title="Draft Slides From the Script" onClose={onClose} busy={busy} footer={<>
      <Button onClick={onClose} disabled={busy}>Cancel</Button>
      <Button kind="primary" disabled={busy} icon={busy ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} onClick={go}>{busy ? "Drafting…" : "Draft slides"}</Button>
    </>}>
      <Field group label="Who drafts it" hint="Sees only the script and the video's title. It becomes a new deck.">
        <div className="pop-form slides-helper"><HelperPick via={via} onVia={setVia} model={model} onModel={setModel} helpers={thinkers.length ? thinkers : undefined} title="Who drafts it" className="select" /></div>
      </Field>
      <FormError>{err}</FormError>
    </Dialog>
  );
}

function DeckEditor({ deck: initial, decks, detail, onPick, onNew, onChanged, onMade, onDeleted }: {
  deck: Deck; decks: Deck[]; detail: ProjectDetail; onPick: (id: string) => void; onNew: () => void; onChanged: (d: Deck) => void; onMade: (d: Deck) => void; onDeleted: () => void;
}) {
  const { d } = useStore();
  const [deck, setDeck] = useState(initial);
  const [cur, setCur] = useState(0);
  const [presenting, setPresenting] = useState<number | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [importing, setImporting] = useState(false);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(deck);
  latest.current = deck;
  const [stageRef, stageW] = useWidth<HTMLDivElement>();

  const save = useCallback(async () => {
    if (!dirty.current) return;
    dirty.current = false;
    if (demoNet()) return; // a sample deck: editing works, nothing is kept
    try { onChanged(await put<Deck>(`/os/api/content/decks/${latest.current.id}`, { title: latest.current.title, slides: latest.current.slides })); }
    catch (e: any) { dirty.current = true; toast(d, `Couldn't save slides: ${e.message}`, true); }
  }, []);
  const change = (next: Deck) => { setDeck(next); dirty.current = true; clearTimeout(timer.current); timer.current = setTimeout(save, 700); };
  useEffect(() => () => { clearTimeout(timer.current); save(); }, []);
  const setSlides = (slides: Slide[]) => change({ ...deck, slides });
  const slide = deck.slides[Math.min(cur, deck.slides.length - 1)];
  const setSlide = (patch: Partial<Slide>) => setSlides(deck.slides.map((s, i) => (i === cur ? { ...s, ...patch } : s)));

  const add = (layout: LayoutId) => {
    const s = blankSlide(layout, deck.slides.filter((x) => x.label?.startsWith("BLK")).length + 1, STOCK);
    const next = [...deck.slides.slice(0, cur + 1), s, ...deck.slides.slice(cur + 1)];
    setSlides(next); setCur(cur + 1);
  };
  const move = (dir: -1 | 1) => {
    const j = cur + dir;
    if (j < 0 || j >= deck.slides.length) return;
    const next = [...deck.slides];
    [next[cur], next[j]] = [next[j], next[cur]];
    setSlides(next); setCur(j);
  };
  const dup = () => { const s = { ...structuredClone(slide), id: Math.random().toString(36).slice(2, 10) }; setSlides([...deck.slides.slice(0, cur + 1), s, ...deck.slides.slice(cur + 1)]); setCur(cur + 1); };
  const drop = async () => {
    if (deck.slides.length <= 1) return;
    if (!await confirmBox({ title: `Delete slide ${cur + 1}?`, body: "Its words and notes go with it.", yes: "Delete", danger: true })) return;
    setSlides(deck.slides.filter((_, i) => i !== cur)); setCur(Math.max(0, cur - 1));
  };
  const removeDeck = async () => {
    if (!await confirmBox({ title: `Delete the deck “${deck.title}”?`, body: deck.exportDir ? "The pictures already exported stay in the video's folder." : undefined, yes: "Delete", danger: true })) return;
    clearTimeout(timer.current); dirty.current = false;
    try { await del(`/os/api/content/decks/${deck.id}`); onDeleted(); } catch (e: any) { toast(d, e.message, true); }
  };

  const exportPngs = async () => {
    if (!detail.folder) return toast(d, "Create or link this video's folder first. The pictures go in it.", true);
    clearTimeout(timer.current); await save();
    try {
      for (let i = 0; i < deck.slides.length; i++) {
        setExporting(`Drawing ${i + 1} of ${deck.slides.length}…`);
        const png = await renderPng(<SlideView slide={deck.slides[i]} n={i + 1} aspect="16:9" width={1920} />, 1920, 1080);
        const r = await fetch(`/os/api/content/decks/${deck.id}/png/${i + 1}`, { method: "PUT", body: png, headers: { "content-type": "image/png" } });
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `upload failed (${r.status})`);
      }
      const r = await post<{ dir: string; slides: number }>(`/os/api/content/decks/${deck.id}/export`);
      toast(d, `${r.slides} pictures and the speaker notes are in this video's folder`);
      onChanged(await api<Deck>(`/os/api/content/decks/${deck.id}`));
    } catch (e: any) { toast(d, e.message, true); } finally { setExporting(null); }
  };
  const downloadOne = async () => {
    try {
      const png = await renderPng(<SlideView slide={slide} n={cur + 1} aspect="16:9" width={1920} />, 1920, 1080);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(png); a.download = `${deck.title} — ${String(cur + 1).padStart(2, "0")}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e: any) { toast(d, e.message, true); }
  };
  const presenterWindow = () => window.open(`/?presenter=${deck.id}`, `bwos-presenter-${deck.id}`, "width=1100,height=720");

  const images = detail.assets.filter((a) => a.kind === "image");
  const exported = deck.exportedAt ? `Last exported ${new Date(deck.exportedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : undefined;
  return (
    <div className="slides">
      <div className="slides-bar">
        <input className="input bare slides-title" value={deck.title} onChange={(e) => change({ ...deck, title: e.target.value })} aria-label="Deck title" title={exported} />
        {decks.length > 1 && <Menu label="Decks" text={<Drop>{decks.length} decks</Drop>} items={decks.map((x) => ({ label: x.title, on: x.id === deck.id, onClick: () => { save(); onPick(x.id); } }))} />}
        <Button kind="primary" icon={<MonitorPlay size={13} />} onClick={() => { save(); setPresenting(cur); }} title="Full screen. The arrow keys move, Esc leaves.">Present</Button>
        {exporting ? <Button disabled icon={<Loader2 size={13} className="spin" />}>{exporting}</Button>
          : <ContentDeckExport title={deck.title} slides={deck.slides} more={[{ label: "Pictures and notes, into the video's folder", icon: <FileDown size={13} />, disabled: !detail.folder, note: detail.folder ? exported : "Needs the video's folder", onClick: exportPngs }]} />}
        <Menu label="Deck options" align="end" items={[
          { label: "Presenter notes", icon: <NotebookText size={13} />, note: "Notes, the next slide and a timer, in their own window", onClick: presenterWindow },
          "sep",
          { label: "Import into this deck…", icon: <FileInput size={13} />, note: "A deck, notes or a picture", onClick: () => { save(); setImporting(true); } },
          { label: "Draft a deck from the script…", icon: <Sparkles size={13} />, disabled: !detail.script?.text.trim(), onClick: () => { save(); setDrafting(true); } },
          { label: "New deck", icon: <Plus size={13} />, onClick: () => { save(); onNew(); } },
          "sep",
          { label: "Delete this deck", icon: <Trash2 size={13} />, danger: true, onClick: removeDeck },
        ]} />
      </div>
      {deck.author !== "bruce" && <p className="field-hint">Drafted by {who(deck.author)} from the script. Check every slide before you record.</p>}

      <div className="slides-grid">
        <div className="slides-rail">
          {deck.slides.map((s, i) => (
            <button key={s.id} type="button" className={`slides-thumb ${i === cur ? "on" : ""}`} aria-current={i === cur || undefined} aria-label={`Slide ${i + 1}`} onClick={() => setCur(i)} title={s.title?.replace(/==/g, "") ?? s.layout}>
              <SlideView slide={s} n={i + 1} width={150} />
            </button>
          ))}
          <Menu label="Add a slide" text="Slide" icon={<Plus size={13} />} kind="ghost" items={LAYOUTS.map((l) => ({ label: l.name, note: l.hint, onClick: () => add(l.id) }))} />
        </div>

        <div className="slides-stage" ref={stageRef}>
          {slide && stageW > 0 && <div className="slides-canvas" title="Double-click to present from here" onDoubleClick={() => { save(); setPresenting(cur); }}><SlideView slide={slide} n={cur + 1} width={stageW} /></div>}
          <div className="slides-stage-acts">
            <span className="dim small num">{cur + 1} of {deck.slides.length}</span>
            <IconButton label="Move up" icon={<ArrowUp size={14} />} disabled={cur === 0} onClick={() => move(-1)} />
            <IconButton label="Move down" icon={<ArrowDown size={14} />} disabled={cur === deck.slides.length - 1} onClick={() => move(1)} />
            <Menu label="Slide options" align="end" items={[
              { label: "Duplicate", icon: <Copy size={13} />, onClick: dup },
              { label: "Download as a picture", icon: <Download size={13} />, onClick: downloadOne },
              { label: "Delete slide", icon: <Trash2 size={13} />, danger: true, disabled: deck.slides.length <= 1, onClick: drop },
            ]} />
          </div>
        </div>

        {slide && <Inspector slide={slide} set={setSlide} images={images.map((a) => ({ id: a.id, name: a.name, src: contentFileUrl(a.id), thumb: contentThumbUrl(a.id, 160) }))}
          upload={detail.folder ? (f, done) => enqueue(detail.project.id, [f], () => "image", { onDone: (st) => { if (!st.assetId) toast(d, "The picture didn't arrive. Try it again.", true); done(st.assetId ? contentFileUrl(st.assetId) : ""); } }) : undefined} />}
      </div>
      {importing && (
        <ImportDialog projectId={detail.project.id} deck={deck} at={cur} onClose={() => setImporting(false)}
          onDone={(x) => {
            setImporting(false);
            if (x.id === deck.id) { clearTimeout(timer.current); dirty.current = false; setDeck(x); onChanged(x); setCur(Math.min(cur + 1, x.slides.length - 1)); }
            else onMade(x);
          }} />
      )}
      {drafting && <DraftDialog projectId={detail.project.id} onClose={() => setDrafting(false)} onMade={onMade} />}
      {presenting !== null && <Present deck={deck} start={presenting} onClose={(n) => { setPresenting(null); setCur(n); }} />}
    </div>
  );
}

// ── The fields a layout actually uses ──
const USES: Record<LayoutId, { tag?: boolean; label?: boolean; sub?: boolean; items?: "rows" | "compare" | "bars"; photo?: boolean; screen?: boolean }> = {
  title: { tag: true, sub: true, photo: true },
  statement: { label: true, sub: true },
  cards: { label: true, sub: true, items: "rows" },
  steps: { label: true, sub: true, items: "rows" },
  list: { label: true, sub: true, items: "rows", photo: true },
  compare: { label: true, sub: true, items: "compare" },
  proof: { label: true, sub: true, items: "rows", screen: true },
  bars: { label: true, sub: true, items: "bars" },
  image: { label: true, sub: true, screen: true },
  picture: { screen: true },
  bullets: { label: true, sub: true, items: "rows" }, columns: { label: true, sub: true, items: "compare" }, quote: { sub: true }, section: { label: true, sub: true }, // Office decks' plain layouts
  html: {},
};

type Pic = { id: string; name: string; src: string; thumb?: string };
export function Inspector({ slide, set, images, upload }: { slide: Slide; set: (p: Partial<Slide>) => void; images: Pic[]; upload?: (f: File, done: (src: string) => void) => void }) {
  const u = USES[slide.layout];
  const items = slide.items ?? [];
  if (slide.layout === "html") return (
    <div className="slides-inspector">
      <p className="field-hint">“{slide.title}” came in exactly as designed from {slide.from ?? "a deck"}. To change its words, change them there and import it again, or rebuild the deck as editable slides.</p>
      <NotesField value={slide.notes ?? ""} rows={10} set={(notes) => set({ notes })} />
    </div>
  );
  const setItem = (i: number, p: Partial<SlideItem>) => set({ items: items.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const setHi = (i: number) => set({ items: items.map((x, j) => ({ ...x, hi: j === i })) });
  return (
    <div className="slides-inspector">
      <div className="slides-look">
        <Field label="Layout">
          <select className="select" value={slide.layout} onChange={(e) => { const l = e.target.value as LayoutId; set({ layout: l, ground: defaultGround(l), items: l === slide.layout ? slide.items : blankSlide(l, 1, STOCK).items ?? slide.items }); }}>
            {LAYOUTS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </Field>
        <Seg label="Background" value={slide.ground ?? "night"} onChange={(g) => set({ ground: g })} options={[{ id: "night", label: "Dark" }, { id: "bone", label: "Light" }]} />
      </div>
      {u.tag && <Field label="Tag"><input className="input" value={slide.tag ?? ""} onChange={(e) => set({ tag: e.target.value })} placeholder="OP-01 // TOPIC" /></Field>}
      {u.label && <Field label="Section label"><input className="input" value={slide.label ?? ""} onChange={(e) => set({ label: e.target.value })} placeholder="BLK 1 · THE PROBLEM" /></Field>}
      {slide.layout !== "picture" && <Field label={<>Headline<span className="help">Put == on both sides of the one word to highlight: ==word==</span></>}>
        <textarea className="textarea" rows={slide.layout === "title" || slide.layout === "statement" ? 3 : 2} value={slide.title ?? ""} onChange={(e) => set({ title: e.target.value })} />
      </Field>}
      {u.items && (
        <Field group label={u.items === "compare" ? <>Columns<span className="help">The old way on the left, the answer on the right.</span></> : u.items === "bars" ? <>Bars<span className="help">The number is the bar's length. One bar is highlighted.</span></> : "Rows"}>
          {items.map((it, i) => (
            <div key={i} className="slides-item">
              <div className="slides-item-row">
                <input className="input" aria-label={`Row ${i + 1} ${u.items === "bars" ? "label" : "heading"}`} value={it.head} placeholder={u.items === "bars" ? "Label" : "Heading"} onChange={(e) => setItem(i, { head: e.target.value })} />
                {u.items === "bars" && <input className="input num slides-bar-n" type="number" aria-label="Bar length" value={it.value ?? 0} onChange={(e) => setItem(i, { value: Number(e.target.value) })} title="Bar length" />}
                {u.items === "bars" && <input type="radio" className="slides-hi" title="The one highlighted bar" aria-label={`Highlight bar ${i + 1}`} checked={!!it.hi} onChange={() => setHi(i)} />}
                {u.items !== "compare" && <IconButton label={`Remove row ${i + 1}`} title="Remove" icon={<X size={12} />} onClick={() => set({ items: items.filter((_, j) => j !== i) })} />}
              </div>
              <textarea className="textarea" rows={u.items === "compare" ? 4 : 1} aria-label={`Row ${i + 1} text`} value={it.text} placeholder={u.items === "compare" ? "One line per point" : u.items === "bars" ? "What it says, like 12 h a week" : "Text"} onChange={(e) => setItem(i, { text: e.target.value })} />
            </div>
          ))}
          {u.items !== "compare" && items.length < 8 && <Button kind="ghost" size="sm" icon={<Plus size={12} />} onClick={() => set({ items: [...items, { head: slide.layout === "steps" ? `STEP ${items.length + 1}` : "", text: "", ...(u.items === "bars" ? { value: 1 } : {}) }] })}>Row</Button>}
        </Field>
      )}
      {u.sub && <Field label="Bottom line"><input className="input" value={slide.sub ?? ""} onChange={(e) => set({ sub: e.target.value })} /></Field>}
      {(u.photo || u.screen) && <ImagePick image={slide.image ?? null} photo={!!u.photo} images={images} set={(image) => set({ image })} upload={upload} />}
      <NotesField value={slide.notes ?? ""} rows={5} set={(notes) => set({ notes })} />
    </div>
  );
}
const NotesField = ({ value, rows, set }: { value: string; rows: number; set: (v: string) => void }) => (
  <Field label={<>Speaker notes<span className="help">Yours only. They're never on the slide.</span></>}>
    <textarea className="textarea" rows={rows} value={value} onChange={(e) => set(e.target.value)} placeholder="What you'll say over this slide" />
  </Field>
);

function ImagePick({ image, photo, images, set, upload }: { image: SlideImage | null; photo: boolean; images: Pic[]; set: (i: SlideImage | null) => void; upload?: (f: File, done: (src: string) => void) => void }) {
  const [sending, setSending] = useState(false);
  return (
    <Field group label={<>{photo ? "Picture" : "Screenshot"}{!photo && <span className="help">The pictures in this video's Media.</span>}</>}>
      <div className="slides-images">
        <button className={`slides-img none ${!image ? "on" : ""}`} onClick={() => set(null)}>None</button>
        {photo && STOCK && BRAND_ART.map((a) => (
          <button key={a.id} className={`slides-img ${image?.src === a.src && (image.x ?? 50) === a.x ? "on" : ""}`} title={a.name} onClick={() => set({ src: a.src, x: a.x, y: a.y ?? 20 })}>
            <img src={a.src} alt={a.name} style={{ objectPosition: `${a.x}% 20%` }} />
          </button>
        ))}
        {images.map((a) => (
          <button key={a.id} className={`slides-img ${image?.src === a.src ? "on" : ""}`} title={a.name} onClick={() => set({ src: a.src, x: 50, y: 50 })}>
            <img src={a.thumb ?? `${a.src.replace(/\/file$/, "/thumb")}?w=160`} alt={a.name} loading="lazy" />
          </button>
        ))}
      </div>
      {upload && (
        <label className="btn sm slides-upload">{sending ? <Loader2 size={12} className="spin" /> : <ImageIcon size={12} />} {sending ? "Uploading…" : "Upload an image"}
          <input type="file" hidden accept="image/png,image/jpeg,image/webp" disabled={sending} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; setSending(true); upload(f, (src) => { setSending(false); if (src) set({ src, x: 50, y: photo ? 20 : 50 }); }); }} />
        </label>
      )}
      {!images.length && !upload && <div className="field-hint">Screenshots added on Media show up here.</div>}
      {photo && image && (
        <div className="slides-pos">
          <label><span>Across</span><input type="range" min={0} max={100} value={image.x ?? 50} onChange={(e) => set({ ...image, x: Number(e.target.value) })} /></label>
          <label><span>Down</span><input type="range" min={0} max={100} value={image.y ?? 20} onChange={(e) => set({ ...image, y: Number(e.target.value) })} /></label>
        </div>
      )}
    </Field>
  );
}

// ── Present: full screen, only the slide. ← → / Space / PgUp PgDn / Home End, Esc to leave. ──
export function Present({ deck, start, onClose }: { deck: Deck; start: number; onClose: (n: number) => void }) {
  const [n, setN] = useState(start);
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  const [hint, setHint] = useState(true);
  const [cursor, setCursor] = useState(true);
  const el = useRef<HTMLDivElement>(null);
  const nRef = useRef(n);
  nRef.current = n;
  const chan = useRef<BroadcastChannel | null>(null);
  const go = (to: number) => setN(Math.max(0, Math.min(deck.slides.length - 1, to)));
  useEffect(() => {
    const c = new BroadcastChannel(`bwos-present-${deck.id}`);
    chan.current = c;
    c.onmessage = (e) => { if (e.data?.type === "go") go(e.data.n); if (e.data?.type === "hello") c.postMessage({ type: "at", n: nRef.current, live: true }); };
    el.current?.requestFullscreen?.().catch(() => {});
    const onResize = () => setSize({ w: innerWidth, h: innerHeight });
    const onFs = () => { if (!document.fullscreenElement) close(); };
    addEventListener("resize", onResize);
    document.addEventListener("fullscreenchange", onFs);
    const t = setTimeout(() => setHint(false), 2500);
    return () => { c.postMessage({ type: "at", n: nRef.current, live: false }); c.close(); removeEventListener("resize", onResize); document.removeEventListener("fullscreenchange", onFs); clearTimeout(t); };
  }, []);
  useEffect(() => { chan.current?.postMessage({ type: "at", n, live: true }); }, [n]);
  const close = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); onClose(nRef.current); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) { e.preventDefault(); go(nRef.current + 1); }
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) { e.preventDefault(); go(nRef.current - 1); }
      else if (e.key === "Home") go(0);
      else if (e.key === "End") go(deck.slides.length - 1);
      else if (e.key === "Escape") close();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  // the cursor disappears while still, so it never ends up in the recording
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const move = () => { setCursor(true); clearTimeout(t); t = setTimeout(() => setCursor(false), 1200); };
    move();
    addEventListener("mousemove", move);
    return () => { removeEventListener("mousemove", move); clearTimeout(t); };
  }, []);
  const w = Math.min(size.w, (size.h * 16) / 9);
  return (
    <div ref={el} className="present" style={{ cursor: cursor ? "default" : "none" }} onClick={(e) => go(nRef.current + (e.clientX < innerWidth / 3 ? -1 : 1))}>
      <SlideView slide={deck.slides[n]} n={n + 1} width={w} />
      <div className={`present-hint ${hint ? "on" : ""}`}>← → to move · Esc to leave · {n + 1} of {deck.slides.length}</div>
    </div>
  );
}

// ── Presenter window (opened with ?presenter=<deck id>): notes, next slide, timer; follows and drives the show ──
export function PresenterWindow({ deckId }: { deckId: string }) {
  const [deck, setDeck] = useState<Deck | null>(null);
  const [err, setErr] = useState("");
  const [n, setN] = useState(0);
  const [live, setLive] = useState(false);
  const [t0, setT0] = useState(() => Date.now());
  const [, tick] = useState(0);
  const chan = useRef<BroadcastChannel | null>(null);
  useEffect(() => { api<Deck>(`/os/api/content/decks/${deckId}`).then(setDeck).catch((e) => setErr(e.message)); }, [deckId]);
  useEffect(() => {
    const c = new BroadcastChannel(`bwos-present-${deckId}`);
    chan.current = c;
    c.onmessage = (e) => { if (e.data?.type === "at") { setN(e.data.n); setLive(!!e.data.live); } };
    c.postMessage({ type: "hello" });
    const iv = setInterval(() => tick((x) => x + 1), 1000);
    document.title = "Presenter notes";
    return () => { c.close(); clearInterval(iv); };
  }, [deckId]);
  const go = (to: number) => { if (!deck) return; const k = Math.max(0, Math.min(deck.slides.length - 1, to)); setN(k); chan.current?.postMessage({ type: "go", n: k }); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (["ArrowRight", "PageDown", " "].includes(e.key)) { e.preventDefault(); go(n + 1); } if (["ArrowLeft", "PageUp"].includes(e.key)) { e.preventDefault(); go(n - 1); } };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });
  if (err) return <div className="presenter"><Empty title="Couldn't load the deck">{err}</Empty></div>;
  if (!deck) return <div className="presenter"><Loading label="Loading the deck…" /></div>;
  const s = deck.slides[n], next = deck.slides[n + 1];
  const secs = Math.floor((Date.now() - t0) / 1000);
  return (
    <div className="presenter">
      <div className="presenter-top">
        <b>{deck.title}</b><span className="need-state">{live ? <><i className="need-dot signal" aria-hidden /> Presenting</> : "Not presenting. Press Present in the OS."}</span>
        <div className="grow" />
        <span className="num presenter-time">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}</span>
        <Button kind="ghost" size="sm" onClick={() => setT0(Date.now())}>Reset timer</Button>
      </div>
      <div className="presenter-grid">
        <div>
          <div className="label">Now · {n + 1} of {deck.slides.length}</div>
          {s && <SlideView slide={s} n={n + 1} width={Math.min(620, innerWidth * 0.55)} />}
          <div className="presenter-nav"><Button onClick={() => go(n - 1)}>← Back</Button><Button kind="primary" onClick={() => go(n + 1)}>Next →</Button></div>
        </div>
        <div className="presenter-side">
          <div className="label">Next</div>
          {next ? <SlideView slide={next} n={n + 2} width={300} /> : <div className="dim">That's the last one.</div>}
          <div className="label presenter-notes-head">Notes</div>
          <div className="presenter-notes">{s?.notes?.trim() || <span className="dim">No notes on this slide.</span>}</div>
        </div>
      </div>
    </div>
  );
}
