// The presentation editor: a deck as its own file (.bwdeck) in any folder — pick a layout, fill in the few words that go
// on a slide, put what you'll say in the notes, present full screen, export PowerPoint or PDF. It draws slides with the
// same renderer as Content's decks (components/Slide.tsx), in a choice of themes. A .pptx opens in the PowerPoint
// editor (./pptx/Editor.tsx, its own chunk): edited as itself and saved back into the same file.
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Download, Image as ImageIcon, Images, Loader2, MonitorPlay, Plus, Redo2, Trash2, TriangleAlert, Undo2, X } from "lucide-react";
import { toast, useStore } from "../../lib/store";
import { Empty, IconButton, Seg } from "../../components/ui";
import { openMenuFrom, type MenuItem } from "../../components/ContextMenu";
import { SlideView } from "../../components/Slide";
import { BRAND_ART, OFFICE_LAYOUTS, THEMES, themeOf, type DeckFile, type LayoutId, type Slide, type SlideImage, type SlideItem } from "../../lib/slides";
import { stemOf } from "../../lib/office";
import { STOCK } from "../../lib/instance";
import type { EditorProps } from "../Tab";
import { OfficeBar, OfficeNotices, useSaveKey, useSaver } from "../file";
import { toPicture } from "../images";
import { LibraryPicker } from "../LibraryPicker";
import { MORE_LAYOUTS, USES, layoutName, newSlide, parseDeck, serializeDeck } from "./model";
import { blobBytes, asDataUrl, inlineImages, slidePngs } from "./export";
import "./deck.css";

type Opened = { deck: DeckFile; warnings: string[] };
const PptxEditor = lazy(() => import("./pptx/Editor"));
const rid = () => Math.random().toString(36).slice(2, 10);

function useWidth<T extends HTMLElement>() {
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

export default function DeckEditor({ file, readOnly }: EditorProps) {
  if (file.meta.ext === "pptx") return <Suspense fallback={<div className="of-loading"><Loader2 size={16} className="spin" /> Loading the PowerPoint editor…</div>}><PptxEditor file={file} readOnly={readOnly} /></Suspense>;
  return <BwDeck file={file} readOnly={readOnly} />;
}
function BwDeck({ file, readOnly }: EditorProps) {
  const opened = useMemo<Opened | { error: string }>(() => {
    try { return { deck: parseDeck(new TextDecoder().decode(file.bytes)), warnings: [] }; }
    catch (e: any) { return { error: e?.message ?? String(e) }; }
  }, [file]);
  if ("error" in opened) return <Empty title="Couldn't read this presentation">{opened.error}</Empty>;
  return readOnly ? <Preview deck={opened.deck} warnings={opened.warnings} /> : <Deck file={file} opened={opened} />;
}

// a preview: every slide, one under the other
function Preview({ deck, warnings }: { deck: DeckFile; warnings: string[] }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  return (
    <div className="deck-preview" ref={ref}>
      {warnings.length > 0 && <div className="banner"><TriangleAlert size={13} /> A PowerPoint file, shown in a simplified form: {warnings.join(" ")}</div>}
      {w > 0 && deck.slides.map((s, i) => <SlideView key={s.id} slide={s} n={i + 1} width={Math.min(w - 16, 1100)} theme={deck.theme} />)}
      {!deck.slides.length && <div className="dim">No slides.</div>}
    </div>
  );
}

function Deck({ file, opened }: { file: EditorProps["file"]; opened: Opened }) {
  const { d } = useStore();
  const [deck, setDeckState] = useState(opened.deck);
  const [cur, setCur] = useState(0);
  // thumbnails on smaller screens are drawn smaller rather than CSS-zoomed, which iPad and iPhone Safari apply to images but not text
  const thumbWidth = () => (matchMedia("(max-width: 700px)").matches ? 82 : matchMedia("(max-width: 1100px)").matches ? 106 : 136);
  const [thumbW, setThumbW] = useState(thumbWidth);
  useEffect(() => {
    const on = () => setThumbW(thumbWidth());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const [presenting, setPresenting] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const latest = useRef(deck);
  const hist = useRef<{ past: DeckFile[]; future: DeckFile[]; at: number }>({ past: [], future: [], at: 0 });
  const [stageRef, stageW] = useWidth<HTMLDivElement>();
  const stem = stemOf(file.meta.name);
  const serialize = useCallback(() => serializeDeck(latest.current), []);
  const saver = useSaver(file, serialize, { imported: false });
  useSaveKey(saver);

  const setDeck = (next: DeckFile, record = true) => {
    // typing in one field within a second is one undo step
    if (record && (Date.now() - hist.current.at > 900 || !hist.current.past.length)) { hist.current.past.push(latest.current); if (hist.current.past.length > 60) hist.current.past.shift(); hist.current.future = []; }
    hist.current.at = Date.now();
    latest.current = next;
    setDeckState(next);
    saver.dirty();
  };
  const undo = () => { const h = hist.current, prev = h.past.pop(); if (!prev) return; h.future.push(latest.current); h.at = 0; latest.current = prev; setDeckState(prev); setCur((c) => Math.min(c, prev.slides.length - 1)); saver.dirty(); };
  const redo = () => { const h = hist.current, next = h.future.pop(); if (!next) return; h.past.push(latest.current); h.at = 0; latest.current = next; setDeckState(next); saver.dirty(); };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || (e.target as HTMLElement)?.closest?.("input, textarea")) return;
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);

  const slides = deck.slides, slide = slides[Math.min(cur, slides.length - 1)];
  const setSlides = (next: Slide[]) => setDeck({ ...deck, slides: next });
  const setSlide = (patch: Partial<Slide>) => setSlides(slides.map((s, i) => (i === cur ? { ...s, ...patch } : s)));
  const add = (layout: LayoutId) => { const s = newSlide(layout, deck.theme, slides.filter((x) => x.layout === "section").length + 1); setSlides([...slides.slice(0, cur + 1), s, ...slides.slice(cur + 1)]); setCur(slides.length ? cur + 1 : 0); };
  const move = (from: number, to: number) => { if (to < 0 || to >= slides.length || from === to) return; const next = [...slides]; const [s] = next.splice(from, 1); next.splice(to, 0, s); setSlides(next); setCur(to); };
  const dup = () => { setSlides([...slides.slice(0, cur + 1), { ...structuredClone(slide), id: rid() }, ...slides.slice(cur + 1)]); setCur(cur + 1); };
  const drop = () => { if (slides.length <= 1) return; setSlides(slides.filter((_, i) => i !== cur)); setCur(Math.max(0, cur - 1)); };
  const addMenu = (e: React.MouseEvent) => {
    const item = (l: { id: string; name: string; hint: string }): MenuItem => ({ label: l.name, hint: l.hint.length > 34 ? undefined : l.hint, onClick: () => add(l.id as LayoutId) });
    openMenuFrom(e.currentTarget as HTMLElement, [...OFFICE_LAYOUTS.map(item), "sep", ...MORE_LAYOUTS.map(item)], "New slide");
  };

  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); try { await fn(); } catch (e: any) { toast(d, e?.message ?? String(e), true); } finally { setBusy(null); } };
  const pngs = (deckNow: DeckFile) => slidePngs(deckNow, (i) => setBusy(`Drawing slide ${i + 1} of ${deckNow.slides.length}…`));
  const exportMenu = (e: React.MouseEvent) => {
    openMenuFrom(e.currentTarget as HTMLElement, [
      { label: "PowerPoint (.pptx), editable", hint: "text stays text", onClick: () => run("Making the PowerPoint file…", async () => { const { exportPptx } = await import("./pptx-export"); await saver.exportFile(`${stem}.pptx`, await exportPptx(await inlineImages(latest.current))); }) },
      { label: "PowerPoint, and open it here", hint: "edit it as .pptx", onClick: () => run("Making the PowerPoint file…", async () => { const { exportPptx } = await import("./pptx-export"); await saver.exportFile(`${stem}.pptx`, await exportPptx(await inlineImages(latest.current)), { open: true }); }) },
      { label: "PowerPoint (.pptx), as pictures", hint: "looks exact", onClick: () => run("Drawing the slides…", async () => { const { exportPptx } = await import("./pptx-export"); const pics = await Promise.all((await pngs(latest.current)).map(asDataUrl)); await saver.exportFile(`${stem} (pictures).pptx`, await exportPptx(latest.current, pics)); }) },
      { label: "PDF (.pdf)", hint: "one slide per page", onClick: () => run("Drawing the slides…", async () => { const { picturesToPdf } = await import("./pdf"); await saver.exportFile(`${stem}.pdf`, await picturesToPdf(await Promise.all((await pngs(latest.current)).map(blobBytes)), deck.title)); }) },
      { label: "This slide as a picture (.png)", onClick: () => run("Drawing the slide…", async () => { const [png] = await slidePngs({ ...latest.current, slides: [slide] }); saver.download(`${stem} ${String(cur + 1).padStart(2, "0")}.png`, png, "image/png"); }) },
      "sep", { label: "Download the deck file", hint: ".bwdeck", onClick: () => saver.download(file.meta.name, serialize(), "application/json") },
    ], "Export");
  };
  const setImage = async (f: File | Blob) => { try { const p = await toPicture(f); setSlide({ image: { src: p.src, x: 50, y: 50 } }); } catch (e: any) { toast(d, e?.message ?? String(e), true); } };

  const T = themeOf(deck.theme);
  return (
    <div className="deck">
      <OfficeBar file={file} saver={saver}>
        {busy && <span className="mono dim deck-busy"><Loader2 size={12} className="spin" /> {busy}</span>}
        <IconButton label="Undo" keys="⌘Z" disabled={!hist.current.past.length} onClick={undo} icon={<Undo2 size={14} />} />
        <IconButton label="Redo" keys="⌘⇧Z" disabled={!hist.current.future.length} onClick={redo} icon={<Redo2 size={14} />} />
        <select className="select sm" value={deck.theme} onChange={(e) => setDeck({ ...deck, theme: e.target.value })} title="Theme: colours and fonts for the whole deck" aria-label="Theme">
          {THEMES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <button className="btn sm primary" disabled={!slides.length} onClick={() => setPresenting(cur)} title="Full screen. ← → to move, N for notes, Esc to leave"><MonitorPlay size={12} /> Present</button>
        <button className="btn sm" aria-haspopup="menu" disabled={!!busy || !slides.length} onClick={exportMenu}><Download size={12} /> Export</button>
      </OfficeBar>
      <OfficeNotices file={file} saver={saver} />
      <div className="deck-grid">
        <div className="deck-rail">
          {slides.map((s, i) => (
            <button key={s.id} className={`deck-thumb ${i === cur ? "on" : ""} ${drag !== null && drag !== i ? "droppable" : ""}`} onClick={() => setCur(i)} title={s.title?.replace(/==/g, "") || layoutName(s.layout)}
              draggable onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/bwos-slide", String(i)); }} onDragEnd={() => setDrag(null)}
              onDragOver={(e) => { if (drag !== null) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (drag !== null) move(drag, i); setDrag(null); }}>
              <span className="mono">{String(i + 1).padStart(2, "0")}</span>
              <SlideView slide={s} n={i + 1} width={thumbW} theme={deck.theme} />
            </button>
          ))}
          <button className="btn sm deck-add" aria-haspopup="menu" onClick={addMenu}><Plus size={12} /> Slide</button>
        </div>
        <div className="deck-stage"><div ref={stageRef} />
          {slide && stageW > 0 && <div className="deck-canvas" title="Double-click to present from here" onDoubleClick={() => setPresenting(cur)}><SlideView slide={slide} n={cur + 1} width={Math.min(1200, stageW)} theme={deck.theme} /></div>}
          <div className="deck-stage-acts">
            <IconButton label="Move earlier" disabled={cur === 0} onClick={() => move(cur, cur - 1)} icon={<ArrowUp size={14} />} />
            <IconButton label="Move later" disabled={cur >= slides.length - 1} onClick={() => move(cur, cur + 1)} icon={<ArrowDown size={14} />} />
            <IconButton label="Duplicate" onClick={dup} icon={<Copy size={13} />} />
            <IconButton label="Delete slide" disabled={slides.length <= 1} onClick={drop} icon={<Trash2 size={13} />} />
            <span className="dim small">Slide {Math.min(cur + 1, slides.length)} of {slides.length}</span>
          </div>
        </div>
        {slide && (
          <Inspector slide={slide} set={setSlide} theme={deck.theme} onFile={setImage} onLibrary={() => setPicking(true)} />
        )}
      </div>
      {picking && <LibraryPicker onPick={(p) => setSlide({ image: { src: p.src, x: 50, y: 50 } })} onClose={() => setPicking(false)} />}
      {presenting !== null && <Present deck={deck} start={presenting} onClose={(n) => { setPresenting(null); setCur(n); }} />}
    </div>
  );
}

function Inspector({ slide, set, theme, onFile, onLibrary }: { slide: Slide; set: (p: Partial<Slide>) => void; theme: string; onFile: (f: File) => void; onLibrary: () => void }) {
  const u = USES[slide.layout], items = slide.items ?? [], field = themeOf(theme).id === "field";
  const setItem = (i: number, p: Partial<SlideItem>) => set({ items: items.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const changeLayout = (l: LayoutId) => { const fresh = newSlide(l, theme, 1); set({ layout: l, ground: slide.ground, items: USES[l].items ? (USES[l].items === u.items && items.length ? items : fresh.items) : undefined, image: USES[l].image ? slide.image ?? fresh.image ?? null : null }); };
  const image: SlideImage | null = slide.image ?? null;
  if (slide.layout === "html") return (
    <div className="deck-inspector">
      <div className="banner small">This slide came from an HTML deck as a fixed design, so its words can't be edited here.</div>
      <label className="field"><span className="label">Speaker notes</span><textarea className="input" rows={10} value={slide.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} /></label>
    </div>
  );
  return (
    <div className="deck-inspector">
      <label className="field"><span className="label">Layout</span>
        <select className="select" value={slide.layout} onChange={(e) => changeLayout(e.target.value as LayoutId)}>
          <optgroup label="Layouts">{OFFICE_LAYOUTS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</optgroup>
          <optgroup label="More">{MORE_LAYOUTS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</optgroup>
        </select>
      </label>
      <div className="field"><span className="label">Background</span>
        <Seg label="Background" value={slide.ground ?? "night"} onChange={(g) => set({ ground: g })} options={[{ id: "night", label: "Dark" }, { id: "bone", label: "Light" }]} />
      </div>
      {u.tag && <label className="field"><span className="label">Small line at the top</span><input className="input" value={slide.tag ?? ""} onChange={(e) => set({ tag: e.target.value })} placeholder="Course, date, topic" /></label>}
      {u.label && <label className="field"><span className="label">Section label <span className="dim">optional</span></span><input className="input" value={slide.label ?? ""} onChange={(e) => set({ label: e.target.value })} /></label>}
      {u.headline && <label className="field"><span className="label">{u.headline}<span className="help">Type ==word== to highlight a word.</span></span>
        <textarea className="input" rows={slide.layout === "quote" || slide.layout === "statement" || slide.layout === "title" ? 3 : 2} value={slide.title ?? ""} onChange={(e) => set({ title: e.target.value })} /></label>}
      {u.items && (
        <div className="field">
          <span className="label">{u.items === "bullets" ? "Points" : u.items === "columns" ? "Columns (one line per point)" : u.items === "bars" ? "Bars (one highlighted)" : "Rows"}</span>
          {items.map((it, i) => (
            <div key={i} className="deck-item">
              {u.items !== "bullets" && (
                <div className="deck-item-row">
                  <input className="input" value={it.head} placeholder={u.items === "bars" ? "Label" : "Heading"} onChange={(e) => setItem(i, { head: e.target.value })} />
                  {u.items === "bars" && <input className="input" type="number" style={{ width: 76 }} value={it.value ?? 0} onChange={(e) => setItem(i, { value: Number(e.target.value) })} title="Bar length" />}
                  {u.items === "bars" && <label className="small" title="The one highlighted bar"><input type="radio" checked={!!it.hi} onChange={() => set({ items: items.map((x, j) => ({ ...x, hi: j === i })) })} /> hi</label>}
                  {u.items !== "columns" && <IconButton label="Remove" onClick={() => set({ items: items.filter((_, j) => j !== i) })} icon={<X size={12} />} />}
                </div>
              )}
              <div className="deck-item-row">
                <textarea className="input" rows={u.items === "columns" ? 4 : 1} value={it.text} placeholder={u.items === "columns" ? "One line per point" : u.items === "bars" ? "Shown value, e.g. 12 h" : "Text"} onChange={(e) => setItem(i, { text: e.target.value })} />
                {u.items === "bullets" && <IconButton label="Remove" onClick={() => set({ items: items.filter((_, j) => j !== i) })} icon={<X size={12} />} />}
              </div>
            </div>
          ))}
          {u.items !== "columns" && items.length < 8 && <button className="btn ghost sm" onClick={() => set({ items: [...items, { head: slide.layout === "steps" ? `STEP ${items.length + 1}` : "", text: "", ...(u.items === "bars" ? { value: 1 } : {}) }] })}><Plus size={12} /> {u.items === "bullets" ? "Point" : "Row"}</button>}
        </div>
      )}
      {u.sub && <label className="field"><span className="label">{u.sub}</span><input className="input" value={slide.sub ?? ""} onChange={(e) => set({ sub: e.target.value })} /></label>}
      {u.image && (
        <div className="field">
          <span className="label">Picture</span>
          {image?.src && <div className="deck-img"><img src={image.src} alt="" /><span className="deck-img-x"><IconButton label="Remove the picture" onClick={() => set({ image: null })} icon={<X size={13} />} /></span></div>}
          <div className="deck-img-acts">
            <label className="btn sm"><ImageIcon size={12} /> From this device<input type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onFile(f); }} /></label>
            <button className="btn sm" onClick={onLibrary}><Images size={12} /> From the Library</button>
          </div>
          {field && STOCK && u.image === "photo" && (
            <div className="deck-art">{BRAND_ART.map((a) => (
              <button key={a.id} className={image?.src === a.src && (image.x ?? 50) === a.x ? "on" : ""} title={a.name} onClick={() => set({ image: { src: a.src, x: a.x, y: a.y ?? 20 } })}><img src={a.src} alt={a.name} style={{ objectPosition: `${a.x}% 20%` }} /></button>
            ))}</div>
          )}
          {u.image === "photo" && image && (
            <div className="deck-pos">
              <label className="small">Across <input type="range" min={0} max={100} value={image.x ?? 50} onChange={(e) => set({ image: { ...image, x: Number(e.target.value) } })} /></label>
              <label className="small">Down <input type="range" min={0} max={100} value={image.y ?? 20} onChange={(e) => set({ image: { ...image, y: Number(e.target.value) } })} /></label>
            </div>
          )}
        </div>
      )}
      <label className="field"><span className="label">Speaker notes <span className="dim">never on the slide</span></span>
        <textarea className="input" rows={5} value={slide.notes ?? ""} onChange={(e) => set({ notes: e.target.value })} placeholder="What you'll say over this slide" /></label>
    </div>
  );
}

// Full screen, only the slide. ← → / Space / PgUp PgDn / Home End, N shows the notes, Esc leaves.
function Present({ deck, start, onClose }: { deck: DeckFile; start: number; onClose: (n: number) => void }) {
  const [n, setN] = useState(start);
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  const [notes, setNotes] = useState(false);
  const [hint, setHint] = useState(true);
  const el = useRef<HTMLDivElement>(null), at = useRef(n);
  at.current = n;
  const go = (to: number) => setN(Math.max(0, Math.min(deck.slides.length - 1, to)));
  const close = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); onClose(at.current); };
  useEffect(() => {
    el.current?.requestFullscreen?.().catch(() => {});
    const resize = () => setSize({ w: innerWidth, h: innerHeight });
    const fs = () => { if (!document.fullscreenElement) onClose(at.current); };
    const key = (e: KeyboardEvent) => {
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) { e.preventDefault(); go(at.current + 1); }
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) { e.preventDefault(); go(at.current - 1); }
      else if (e.key === "Home") go(0); else if (e.key === "End") go(deck.slides.length - 1);
      else if (e.key.toLowerCase() === "n") setNotes((x) => !x);
      else if (e.key === "Escape") close();
    };
    addEventListener("resize", resize); addEventListener("keydown", key); document.addEventListener("fullscreenchange", fs);
    const t = setTimeout(() => setHint(false), 2800);
    return () => { removeEventListener("resize", resize); removeEventListener("keydown", key); document.removeEventListener("fullscreenchange", fs); clearTimeout(t); };
  }, []);
  const w = Math.min(size.w, (size.h * 16) / 9);
  const s = deck.slides[n];
  return (
    <div ref={el} className="deck-present" onClick={(e) => go(at.current + (e.clientX < innerWidth / 3 ? -1 : 1))}>
      {s && <SlideView slide={s} n={n + 1} width={w} theme={deck.theme} />}
      {notes && <div className="deck-present-notes" onClick={(e) => e.stopPropagation()}>{s?.notes?.trim() || "No notes on this slide."}</div>}
      <div className={`deck-present-hint ${hint ? "on" : ""}`}>← → to move · N for notes · Esc to leave · {n + 1}/{deck.slides.length}</div>
      <button className="deck-present-x" aria-label="Leave the presentation" onClick={(e) => { e.stopPropagation(); close(); }}><X size={18} /></button>
    </div>
  );
}
