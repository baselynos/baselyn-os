// The PDF viewer and editor.
//   readOnly (a preview): the viewer only — scrolling pages, thumbnails, zoom, page jump, search. Nothing is saved.
//   otherwise: the viewer plus editing — marks on text, pen / highlighter / eraser (with pen pressure and palm
//   rejection), Fill & Sign on flat pages, real form fields filled in place, pictures, signatures, page operations.
// Rules it keeps:
//  - The opened file's bytes are never changed in memory. What the user does is an edit model (model.ts) that stays
//    editable all session; saving runs it through ops.ts (in a worker), which writes the file with everything baked in.
//    So autosave can run while objects are still being moved: the file on disk is always "the original + the edits".
//  - A PDF not written by the OS is "imported": its first save keeps "<name> (original).pdf" beside it (the saver).
//  - A PDF over PDF_EDIT_MAX, or one pdf-lib can't open, is read-only here, and says why.
//  - Demo mode and installs without the signature routes: no signatures or certificates are fetched or made.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  Bookmark as BookmarkIcon, Brush, CalendarDays, Check, ChevronDown, ChevronUp, Circle, Columns4, Combine, Download, EyeOff, MessageSquare, MessageSquarePlus, TextCursorInput, Ellipsis, Eraser, FileOutput, Hand, Highlighter, IdCard, ImagePlus, Info, Loader2, Lock, Minus,
  MousePointer2, PanelLeft, PenLine, Printer, Redo2, RotateCw, ScanSearch, Search, ShieldAlert, Sparkles, ShieldCheck, Signature, Strikethrough, Trash2, Type, Underline, Undo2, X, ZoomIn, ZoomOut,
} from "lucide-react";
import type { EditorProps } from "../Tab";
import { OfficeBar, OfficeNotices, download, useSaveKey, useSaver, type OfficeFile } from "../file";
import { openOffice } from "../open";
import { openMenu } from "../../components/ContextMenu";
import { toast, useStore } from "../../lib/store";
import { usePhone } from "../../lib/viewport";
import { signDate, stemOf } from "../../lib/office";
import { OWNER } from "../../lib/instance";
import {
  DATE_FORMATS, LINE, addObj, editsFrom, searchMark, pageLabel, at, baseRefs, blankPage, canEncode, centred, commit, deletePages, dropObj, editDecision, emptyDoc, formatDate, insertPages, inv, isOurs, keepPages, mergeRects, moved,
  movePage, norm, objMatrix, own, put, pageTurn, redo, rotMat, setField, setObj, startHistory, textAt, turnPages, uid, undo, viewMatrix, viewSize, withText,
  type Doc, type FieldValue, type FontName, type ImageObj, type Mark, type MarkKind, type NoteObj, type Obj, type PageRef, type PageStamp, type Rect, type TextEditObj, type Stamp, type StampKind, type TextObj,
} from "./model.ts";
import { eraseAt, inkFrom, penStart, setFingerDraw } from "./pen.ts";
import type { Edits, FormField, ImageData, PdfInfo, Source } from "./ops.ts";
import { runOps } from "./run.ts";
import { ReadAloud, useDocumentReadingOn } from "../../preview/read-aloud";
import { readPdfPages } from "../../preview/read-pdf";
import { PageCanvas, PageTextLayer, findIn, openPdf, pageText, type Hit, type Loaded, type Pdf } from "./view.tsx";
import { BOX_TOOLS, MARK_TOOLS, PEN_TOOLS, PageLayer, measureText, type Ctl, type LayerProps, type Style, type Tool } from "./layer.tsx";
import { InsertDialog, Rail, type PageActions } from "./pages.tsx";
import { SignDigitalDialog, SignPanel, type DigitalChoice, type Picture, type SignOptions } from "./sign.tsx";
import { signWithCac } from "./cac.tsx";
import { Unavailable, base64, hasSignature, sigApi, type SigLook, type Verify } from "./signapi.ts";
import { prepareImage, printPdf, rasterText, type Pic } from "./media.ts";
import { CombineDialog, OptimiseDialog, SplitDialog } from "./organise.tsx";
import { ProtectDialog, canProtect } from "./protectui.tsx";
import { PickFiles } from "./picker.tsx";
import { RedactMarks, RedactPanel, RedactedDialog, type RedactBox, type RedactChoice } from "./redactui.tsx";
import { fillBase, fillInto, type FillRow, type FormResult, type Look } from "./formview.ts";
import { CommentsPanel } from "./commentsui.tsx";
import { FoundBar, FoundMarks, type FoundCtl, type Sugg } from "./findui.tsx";
import { PdfHelper } from "./helperui.tsx";
import { wordsOf } from "./helper.ts";
import { describeField, type Words } from "./labels.ts";
import { StampPreview, StampsDialog } from "./stampsui.tsx";
import { EditLineDialog } from "./edittextui.tsx";
import { BookmarksPanel, LabelsDialog } from "./navui.tsx";
import type { TextLine } from "./textedit.ts";
import "./pdf.css";
import { Button, IconButton, PasswordInput, Seg } from "../../components/ui";
import { Dialog, promptBox } from "../../components/Dialog";
import { toolbarKeysTo } from "../keys";
import { PanelHead } from "../panel";

const MIN = 0.2, MAX = 6, PT = 96 / 72; // 100% = a point drawn at its real size on a 96 dpi screen
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

// ── Opening (with a password when the file needs one) ────
type Open = { s: "loading" } | { s: "error"; msg: string } | { s: "ok"; loaded: Loaded };

export default function Editor({ file, readOnly }: EditorProps) {
  const [st, setSt] = useState<Open>({ s: "loading" });
  const [need, setNeed] = useState<{ again: boolean } | null>(null), [tries, setTries] = useState(0);
  const answer = useRef<((pw: string | null) => void) | null>(null);
  useEffect(() => {
    let live = true, got: Loaded | null = null;
    setSt({ s: "loading" });
    const ask = (again: boolean) => new Promise<string | null>((ok) => { if (!live) return ok(null); answer.current = ok; setNeed({ again }); });
    // a file whose structure pdf.js can't read (no cross-reference, a damaged one) is shown from a copy pdf-lib wrote
    // again, reading it object by object; saving still starts from the file itself (ops.ts repairForView)
    openPdf(file.bytes, ask).catch(async (e) => {
      if ((e as { code?: string }).code === "password") throw e;
      const fixed = await runOps("repairForView", file.bytes).catch(() => null);
      if (!fixed || !live) throw e;
      const l = await openPdf(fixed, ask);
      return { ...l, repaired: true };
    }).then(
      (l) => { got = l; if (live) { setNeed(null); setSt({ s: "ok", loaded: l }); } else void l.pdf.loadingTask.destroy(); },
      (e) => { if (live) { setNeed(null); setSt({ s: "error", msg: String(e?.message ?? e) }); } },
    );
    return () => { live = false; answer.current?.(null); answer.current = null; void got?.pdf.loadingTask.destroy(); };
  }, [file, tries]);

  if (need) return <Shell file={file} bare={!!readOnly}><PasswordForm again={need.again} onSubmit={(pw) => { setNeed(null); answer.current?.(pw); }} onCancel={() => answer.current?.(null)} /></Shell>;
  if (st.s === "loading") return <Shell file={file} bare={!!readOnly}><div className="of-loading"><Loader2 size={16} className="spin" /> Opening the PDF…</div></Shell>;
  if (st.s === "error") return (
    <Shell file={file} bare={!!readOnly}>
      <div className="empty pdf-broken" role="alert"><div className="display">This PDF couldn't be opened</div><p>{st.msg}</p>
        <div className="pdf-row"><button className="btn sm" onClick={() => setTries((n) => n + 1)}>Try again</button><button className="btn sm" onClick={() => download(file.meta.name, file.bytes, "application/pdf")}><Download size={12} /> Download it</button></div></div>
    </Shell>
  );
  return readOnly ? <Preview loaded={st.loaded} /> : <Full file={file} loaded={st.loaded} />;
}
const Shell = ({ file, bare, children }: { file: OfficeFile; bare: boolean; children: ReactNode }) => <div className="pdf-root">{!bare && <OfficeBar file={file} />}{children}</div>;
function PasswordForm({ again, onSubmit, onCancel }: { again: boolean; onSubmit: (pw: string) => void; onCancel: () => void }) {
  const [pw, setPw] = useState("");
  return (
    <form className="pdf-password" onSubmit={(e) => { e.preventDefault(); if (pw) onSubmit(pw); }}>
      <Lock size={20} />
      <b>This PDF is protected with a password</b>
      <span className="dim">{again ? "That password didn't open it. Try again." : "Type its password to read it."}</span>
      <PasswordInput value={pw} onChange={setPw} autoFocus label="The PDF's password" />
      <div className="pdf-row"><button type="button" className="btn sm" onClick={onCancel}>Cancel</button><button className="btn sm primary" disabled={!pw}>Open</button></div>
    </form>
  );
}

// ── The stage: scrolling pages, zoom, the page in view, search ──
type Fit = "width" | "page" | null;
type Found = { q: string; by: Map<string, Hit[]>; list: { page: string; n: number }[]; busy: boolean };
const NOTHING: Found = { q: "", by: new Map(), list: [], busy: false };

function useStage(pages: PageRef[], docs: Record<string, Pdf>, phone: boolean) {
  const scroller = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState<{ fit: Fit; scale: number }>({ fit: "width", scale: PT });
  const [room, setRoom] = useState({ w: 0, h: 0 }), [viewRot, setViewRot] = useState(0), [current, setCurrent] = useState(0), [shown, setShown] = useState<Set<string>>(() => new Set());
  const pad = phone ? 8 : 20;
  const [widest, tallest] = useMemo(() => pages.reduce(([w, h], p) => { const s = viewSize(p.box, pageTurn(p) + viewRot, 1); return [Math.max(w, s[0]), Math.max(h, s[1])]; }, [1, 1]), [pages, viewRot]);
  const fitW = (room.w - 2 * pad) / widest, fitP = Math.min(fitW, (room.h - 2 * pad) / tallest);
  const scale = clamp(zoom.fit && room.w ? (zoom.fit === "page" ? fitP : Math.min(fitW, 2.2)) : zoom.scale, MIN, MAX);
  const now = useRef({ scale, pages }); now.current = { scale, pages };

  // keep the same spot of the same page under the same point of the screen through a zoom
  const anchor = useRef<{ id: string; fx: number; fy: number; x: number; y: number } | null>(null), letGo = useRef(0);
  const hold = useCallback((focal?: { x: number; y: number }) => {
    const sc = scroller.current;
    if (!sc) return;
    clearTimeout(letGo.current); letGo.current = window.setTimeout(() => { anchor.current = null; }, 250); // a hold that no zoom followed is forgotten
    const r = sc.getBoundingClientRect(), x = focal?.x ?? r.left + r.width / 2, y = focal?.y ?? r.top + Math.min(r.height * 0.3, 220);
    const els = sc.querySelectorAll<HTMLElement>(".pdf-page");
    for (let i = 0; i < els.length; i++) { const p = els[i].getBoundingClientRect(); if (p.bottom >= y || i === els.length - 1) { anchor.current = { id: els[i].dataset.page!, fx: (x - p.left) / p.width, fy: (y - p.top) / p.height, x, y }; break; } }
  }, []);
  useLayoutEffect(() => {
    const a = anchor.current, sc = scroller.current;
    anchor.current = null;
    const el = a && sc?.querySelector<HTMLElement>(`.pdf-page[data-page="${a.id}"]`);
    if (!a || !sc || !el) return;
    const p = el.getBoundingClientRect();
    sc.scrollLeft += p.left + a.fx * p.width - a.x; sc.scrollTop += p.top + a.fy * p.height - a.y;
  }, [scale, viewRot]);
  const zoomTo = useCallback((next: number, focal?: { x: number; y: number }) => { hold(focal); setZoom({ fit: null, scale: clamp(next, MIN, MAX) }); }, [hold]);
  const zoomBy = useCallback((f: number) => zoomTo(now.current.scale * f), [zoomTo]);
  const setFit = useCallback((fit: Exclude<Fit, null>) => { hold(); setZoom((z) => ({ ...z, fit })); }, [hold]);
  const turnView = useCallback(() => { hold(); setViewRot((r) => norm(r + 90)); }, [hold]);

  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    const ro = new ResizeObserver(() => { hold(); setRoom({ w: sc.clientWidth, h: sc.clientHeight }); });
    ro.observe(sc);
    // ⌃ / ⌘ + wheel (and a trackpad pinch, which arrives as one) zooms around the pointer
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoomTo(now.current.scale * Math.exp(-e.deltaY * 0.01), { x: e.clientX, y: e.clientY }); };
    // two fingers: pinch to zoom, and the pair drags the page along
    let pinch: { d: number; scale: number; x: number; y: number } | null = null;
    const gap = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY), mid = (t: TouchList) => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    const ts = (e: TouchEvent) => { pinch = e.touches.length === 2 ? { d: gap(e.touches) || 1, scale: now.current.scale, ...mid(e.touches) } : null; };
    const tm = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      const c = mid(e.touches);
      if (e.cancelable) { e.preventDefault(); sc.scrollLeft -= c.x - pinch.x; sc.scrollTop -= c.y - pinch.y; }
      pinch.x = c.x; pinch.y = c.y;
      zoomTo(pinch.scale * (gap(e.touches) / pinch.d), c);
    };
    const te = (e: TouchEvent) => { if (e.touches.length < 2) pinch = null; };
    // Safari on a trackpad reports a pinch as gesture events
    let g0 = 1;
    const gs = (e: Event) => { e.preventDefault(); g0 = now.current.scale; };
    const gc = (e: Event) => { e.preventDefault(); const g = e as Event & { scale: number; clientX: number; clientY: number }; zoomTo(g0 * g.scale, { x: g.clientX, y: g.clientY }); };
    sc.addEventListener("wheel", wheel, { passive: false });
    sc.addEventListener("touchstart", ts, { passive: true }); sc.addEventListener("touchmove", tm, { passive: false }); sc.addEventListener("touchend", te); sc.addEventListener("touchcancel", te);
    sc.addEventListener("gesturestart", gs); sc.addEventListener("gesturechange", gc);
    return () => { ro.disconnect(); sc.removeEventListener("wheel", wheel); sc.removeEventListener("touchstart", ts); sc.removeEventListener("touchmove", tm); sc.removeEventListener("touchend", te); sc.removeEventListener("touchcancel", te); sc.removeEventListener("gesturestart", gs); sc.removeEventListener("gesturechange", gc); };
  }, [hold, zoomTo]);

  // which pages are near the viewport (they get a canvas), and which one is "the" page
  useEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    const io = new IntersectionObserver((es) => setShown((old) => {
      const next = new Set(old); let ch = false;
      for (const e of es) { const id = (e.target as HTMLElement).dataset.page!; if (e.isIntersecting !== next.has(id)) { ch = true; if (e.isIntersecting) next.add(id); else next.delete(id); } }
      return ch ? next : old;
    }), { root: sc, rootMargin: "120% 0px" });
    sc.querySelectorAll(".pdf-page").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [pages]);
  const raf = useRef(0);
  const onScroll = useCallback(() => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const sc = scroller.current;
      if (!sc) return;
      const y = sc.getBoundingClientRect().top + Math.min(sc.clientHeight * 0.35, 260), els = sc.querySelectorAll(".pdf-page");
      let i = 0;
      while (i < els.length - 1 && els[i].getBoundingClientRect().bottom <= y) i++;
      setCurrent(i);
    });
  }, []);
  useEffect(() => { setCurrent((c) => Math.min(c, Math.max(0, pages.length - 1))); }, [pages.length]);
  const jump = useCallback((i: number) => {
    const sc = scroller.current, el = sc?.querySelectorAll<HTMLElement>(".pdf-page")[clamp(i, 0, now.current.pages.length - 1)];
    if (sc && el) sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 8;
  }, []);

  // search the whole document (the text the PDF itself carries)
  const [finding, setFinding] = useState(false), [query, setQuery] = useState(""), [found, setFound] = useState<Found>(NOTHING), [hit, setHit] = useState(-1);
  useEffect(() => {
    const q = query.trim();
    if (!finding || !q) { setFound(NOTHING); setHit(-1); return; }
    let dead = false;
    const t = setTimeout(async () => {
      const by = new Map<string, Hit[]>(), list: Found["list"] = [];
      setFound({ q, by, list, busy: true });
      for (const p of pages) {
        const pdf = p.src === "blank" ? null : docs[p.src];
        if (!pdf) continue;
        const hits = await pageText(pdf, p.index).then((t) => findIn(t, q), () => []);
        if (dead) return;
        if (hits.length) { by.set(p.id, hits); hits.forEach((_, n) => list.push({ page: p.id, n })); }
      }
      const from = list.findIndex((h) => pages.findIndex((p) => p.id === h.page) >= current);
      setFound({ q, by: new Map(by), list: [...list], busy: false }); setHit(list.length ? Math.max(0, from) : -1);
    }, 220);
    return () => { dead = true; clearTimeout(t); };
  }, [finding, query, pages, docs]);
  useEffect(() => { // bring the current hit into view (its rectangle exists once that page's text is laid out)
    const h = found.list[hit], sc = scroller.current;
    if (!h || !sc) return;
    const el = sc.querySelector<HTMLElement>(`.pdf-page[data-page="${h.page}"]`);
    if (!el) return;
    const p = el.getBoundingClientRect(), r = sc.getBoundingClientRect();
    if (p.bottom < r.top || p.top > r.bottom) jump(pages.findIndex((x) => x.id === h.page));
    let n = 0; const timer = setInterval(() => { const on = el.querySelector(".pdf-hits i.on"); if (on) { on.scrollIntoView({ block: "center", inline: "nearest" }); clearInterval(timer); } else if (++n > 40) clearInterval(timer); }, 60);
    return () => clearInterval(timer);
  }, [hit, found]);
  const step = useCallback((by: number) => setHit((h) => (found.list.length ? (h + by + found.list.length) % found.list.length : -1)), [found]);

  return { scroller, scale, fit: zoom.fit, viewRot, current, shown, zoomTo, zoomBy, setFit, turnView, jump, onScroll, find: { open: finding, setOpen: setFinding, query, setQuery, found, hit, step } };
}
type StageApi = ReturnType<typeof useStage>;

type EditShared = Omit<LayerProps, "page" | "pageEl" | "scale" | "viewRot" | "show" | "objects">;
const NONE: Obj[] = [];
type StampsShown = { list: PageStamp[]; total: number; fileName: string; images: Record<string, string> };
type FoundShown = { by: Map<string, Sugg[]>; live: Set<string>; ctl: FoundCtl };
const PageBox = memo(function PageBox({ page, n, pdf, scale, viewRot, show, hits, hit, objects, edit, redacts, stamps, found }: { page: PageRef; n: number; pdf: Pdf | null; scale: number; viewRot: number; show: boolean; hits?: Hit[]; hit?: number; objects: Obj[]; edit: EditShared | null; redacts?: RedactBox[]; stamps?: StampsShown; found?: FoundShown }) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const turn = norm(pageTurn(page) + viewRot), [w, h] = viewSize(page.box, turn, scale);
  return (
    <div className="pdf-page" data-page={page.id} ref={setEl} style={{ width: w, height: h }} role="group" aria-label={`Page ${n}`}>
      <PageCanvas pdf={pdf} index={page.index} scale={scale} turn={turn} show={show} />
      <PageTextLayer pdf={pdf} index={page.index} turn={turn} show={show} hits={hits} current={hit} />
      {show && stamps?.list.length ? <StampPreview page={page} n={n} total={stamps.total} turn={turn} scale={scale} stamps={stamps.list} fileName={stamps.fileName} images={stamps.images} /> : null}
      {redacts?.length ? <RedactMarks page={page} turn={turn} scale={scale} marks={redacts} /> : null}
      {edit && <PageLayer page={page} pageEl={el} scale={scale} viewRot={viewRot} show={show} objects={objects} {...edit} />}
      {found?.by.get(page.id)?.length ? <FoundMarks page={page} turn={turn} scale={scale} list={found.by.get(page.id)!} live={found.live} ctl={found.ctl} /> : null}
    </div>
  );
});

function Stage({ st, pages, docs, by, edit, onDown, className, redacts, stamps, found }: { st: StageApi; pages: PageRef[]; docs: Record<string, Pdf>; by?: Map<string, Obj[]>; edit: EditShared | null; onDown?: (e: React.PointerEvent) => void; className?: string; redacts?: Map<string, RedactBox[]>; stamps?: StampsShown; found?: FoundShown }) {
  const cur = st.find.found.list[st.find.hit];
  return (
    <div className={`pdf-scroll ${className ?? ""}`} ref={st.scroller} onScroll={st.onScroll} onPointerDown={onDown} tabIndex={-1}>
      <div className="pdf-pages" style={{ "--total-scale-factor": st.scale } as CSSProperties}>
        {pages.map((p, i) => <PageBox key={p.id} page={p} n={i + 1} pdf={p.src === "blank" ? null : docs[p.src] ?? null} scale={st.scale} viewRot={st.viewRot} show={st.shown.has(p.id)} hits={st.find.found.by.get(p.id)} hit={cur?.page === p.id ? cur.n : undefined} objects={by?.get(p.id) ?? NONE} edit={edit} redacts={redacts?.get(p.id)} stamps={stamps} found={found} />)}
      </div>
    </div>
  );
}

function ViewControls({ st, count, rail, onRail }: { st: StageApi; count: number; rail: boolean; onRail: () => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const go = () => { const n = parseInt(typed ?? "", 10); if (n >= 1) st.jump(Math.min(n, count) - 1); setTyped(null); };
  const pct = Math.round((st.scale / PT) * 100);
  return (
    <>
      <IconButton label="Show or hide the pages" onClick={onRail} title="Pages" pressed={rail} icon={<PanelLeft size={15} />} />
      <form className="pdf-pager" onSubmit={(e) => { e.preventDefault(); go(); (document.activeElement as HTMLElement)?.blur(); }}>
        <input className="input sm" value={typed ?? String(st.current + 1)} onChange={(e) => setTyped(e.target.value.replace(/\D/g, ""))} onFocus={(e) => e.target.select()} onBlur={go} inputMode="numeric" aria-label="Page number" />
        <span className="mono dim">/ {count}</span>
      </form>
      <span className="pdf-sep" />
      <IconButton label="Zoom out" onClick={() => st.zoomBy(1 / 1.2)} title="Zoom out (⌘−)" icon={<ZoomOut size={15} />} />
      <button className="btn sm ghost pdf-zoom" title="Zoom" onClick={(e) => openMenu(e, [{ label: "Fit the width", onClick: () => st.setFit("width") }, { label: "Fit the whole page", onClick: () => st.setFit("page") }, "sep", ...[50, 75, 100, 125, 150, 200, 300].map((p) => ({ label: `${p}%`, onClick: () => st.zoomTo((p / 100) * PT) }))], "Zoom")}>{pct}%</button>
      <IconButton label="Zoom in" onClick={() => st.zoomBy(1.2)} title="Zoom in (⌘+)" icon={<ZoomIn size={15} />} />
      <IconButton label="Turn the view" onClick={st.turnView} title="Turn the view (the file isn't changed)" icon={<RotateCw size={15} />} />
      <IconButton label="Search" onClick={() => st.find.setOpen(!st.find.open)} title="Search the text" keys="⌘F" pressed={st.find.open} icon={<Search size={15} />} />
    </>
  );
}
function FindBar({ st }: { st: StageApi }) {
  const f = st.find, n = f.found.list.length;
  if (!f.open) return null;
  return (
    <div className="pdf-opts pdf-findbar" role="search">
      <Search size={13} className="dim" />
      <input className="input sm grow" value={f.query} onChange={(e) => f.setQuery(e.target.value)} placeholder="Search this PDF" aria-label="Search this PDF" autoFocus
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); f.step(e.shiftKey ? -1 : 1); } if (e.key === "Escape") f.setOpen(false); }} />
      <span className="mono dim" role="status">{!f.query.trim() ? "" : f.found.busy ? "Searching…" : n ? `${f.hit + 1} of ${n}` : "No matches"}</span>
      <IconButton label="Previous match" disabled={!n} onClick={() => f.step(-1)} title="Previous" icon={<ChevronUp size={15} />} />
      <IconButton label="Next match" disabled={!n} onClick={() => f.step(1)} title="Next" icon={<ChevronDown size={15} />} />
      <IconButton label="Close search" onClick={() => f.setOpen(false)} title="Close" icon={<X size={15} />} />
    </div>
  );
}
/** ⌘F, ⌘+ / ⌘− / ⌘0 while this editor is the one on screen. */
function useViewKeys(root: React.RefObject<HTMLDivElement | null>, st: StageApi, more?: (e: KeyboardEvent, typing: boolean) => void) {
  const ref = useRef({ st, more }); ref.current = { st, more };
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const el = root.current, t = e.target as HTMLElement | null;
      if (!el || el.offsetParent === null || !t || !(el.contains(t) || t === document.body)) return;
      const { st, more } = ref.current, mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      if (mod && k === "f") { e.preventDefault(); st.find.setOpen(true); setTimeout(() => el.querySelector<HTMLInputElement>(".pdf-findbar input")?.select(), 0); return; }
      if (mod && (k === "=" || k === "+")) { e.preventDefault(); st.zoomBy(1.2); return; }
      if (mod && k === "-") { e.preventDefault(); st.zoomBy(1 / 1.2); return; }
      if (mod && k === "0") { e.preventDefault(); st.setFit("width"); return; }
      more?.(e, !!t.closest("input, textarea, select, [contenteditable]"));
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, []);
}

// ── A preview: the viewer and nothing else ───────────────
function Preview({ loaded }: { loaded: Loaded }) {
  const phone = usePhone(), root = useRef<HTMLDivElement>(null);
  const pages = useMemo(() => baseRefs(loaded.pages), [loaded]), docs = useMemo(() => ({ base: loaded.pdf }), [loaded]);
  const st = useStage(pages, docs, phone);
  const [rail, setRail] = useState(false), [picked, setPicked] = useState<string[]>([]);
  useViewKeys(root, st);
  const readingOn = useDocumentReadingOn();
  return (
    <div className="pdf-root preview" ref={root}>
      {readingOn && <div className="dra-row"><ReadAloud source={(signal) => readPdfPages(loaded.pdf, signal)} /></div>}
      <div className="pdf-bar"><ViewControls st={st} count={pages.length} rail={rail} onRail={() => setRail(!rail)} /></div>
      <FindBar st={st} />
      <div className="pdf-main">
        {rail && <Rail pages={pages} docs={docs} current={st.current} viewRot={st.viewRot} picked={picked} onPick={setPicked} onJump={st.jump} act={null} sheet={phone} onClose={() => setRail(false)} />}
        <Stage st={st} pages={pages} docs={docs} edit={null} />
      </div>
    </div>
  );
}

// ── The editor ───────────────────────────────────────────
const STYLE: Style = { penColor: "#111111", penSize: 3, markerColor: "#ffe14a", markerSize: 14, markColor: "#ffe14a", lineColor: "#c7392b", textColor: "#111111", textSize: 12, font: "Helvetica", combCells: 8, dateFormat: "mm/dd/yyyy", printedName: "" };
const STYLE_KEY = "bwos.pdf.style";
const loadStyle = (): Style => { try { return { ...STYLE, ...JSON.parse(localStorage.getItem(STYLE_KEY) ?? "{}") }; } catch { return STYLE; } };
const INK = ["#111111", "#1a3fb0", "#c7392b", "#2a7d46"], GLOW = ["#ffe14a", "#8ff0a4", "#ff9ecb", "#9ad7ff"];
const STAMP: Record<StampKind, [number, number]> = { check: [14, 14], cross: [13, 13], dot: [8, 8], line: [72, 10] };
type Block = { page: PageRef; x: number; y: number; w: number; h: number; rot: number };
type Dialog = { k: "redacted"; name: string; where: string; loc: string | null; lines: { removed: string[]; kept: string[]; pictures: string | null } } | { k: "insert"; key: string; name: string; count: number; at: number } | { k: "digital"; block: Block } | { k: "signed"; fn: (d: Doc) => Doc; tag: string | null } | { k: "unsigned"; why: "flatten" | "pages" }
  | { k: "pick"; mode: "insert" | "merge"; at: number } | { k: "combine" } | { k: "split" } | { k: "stamps" } | { k: "optimise" } | { k: "protect" } | { k: "labels" } | { k: "line"; page: PageRef; line: TextLine; edit: TextEditObj | null } | null;
const TOOLS: { id: Tool; icon: typeof Type; tip: string; gap?: boolean }[] = [
  { id: "select", icon: MousePointer2, tip: "Select: pick up, move and resize what you've added; select text" },
  { id: "highlight", icon: Highlighter, tip: "Highlight: select text, or drag a box on a scanned page", gap: true },
  { id: "underline", icon: Underline, tip: "Underline: select text, or drag a box on a scanned page" },
  { id: "strike", icon: Strikethrough, tip: "Strike through: select text, or drag a box on a scanned page" },
  { id: "note", icon: MessageSquarePlus, tip: "Note: click on the page to leave a comment" },
  { id: "pen", icon: PenLine, tip: "Pen: draw. A stylus draws thicker the harder it is pressed", gap: true },
  { id: "marker", icon: Brush, tip: "Highlighter pen: a see-through band" },
  { id: "eraser", icon: Eraser, tip: "Eraser: drag over a pen stroke to remove it" },
  { id: "text", icon: Type, tip: "Type: click anywhere on the page and type", gap: true },
  { id: "edittext", icon: TextCursorInput, tip: "Edit text: click a line of the page's own text to change it" },
  { id: "comb", icon: Columns4, tip: "Boxed text: drag across a row of boxes, then type one character per box" },
  { id: "check", icon: Check, tip: "Check mark" },
  { id: "cross", icon: X, tip: "X mark" },
  { id: "dot", icon: Circle, tip: "Dot" },
  { id: "line", icon: Minus, tip: "Line" },
  { id: "date", icon: CalendarDays, tip: "Today's date" },
  { id: "name", icon: IdCard, tip: "Your printed name" },
];
const NOFIELDS: PdfInfo["fields"] = [];

function Full({ file, loaded }: { file: OfficeFile; loaded: Loaded }) {
  const { d } = useStore(), phone = usePhone(), root = useRef<HTMLDivElement>(null);
  const readingOn = useDocumentReadingOn();
  const decision = useMemo(() => editDecision(file.bytes.length), [file]);
  const base = useMemo(() => baseRefs(loaded.pages), [loaded]);
  const [hist, setHist] = useState(() => startHistory(emptyDoc(base)));
  const histRef = useRef(hist);
  const doc = hist.now;
  const [docs, setDocs] = useState<Record<string, Pdf>>({ base: loaded.pdf });
  const sources = useRef<Record<string, Source>>({}), imgData = useRef<Record<string, ImageData>>({}), otherPages = useRef<Record<string, Loaded["pages"]>>({});
  const [images, setImages] = useState<Record<string, string>>({});
  const [info, setInfo] = useState<PdfInfo | null>(null), [locked, setLocked] = useState<string | null>(decision.why);
  const [tool, setTool] = useState<Tool>("select"), [style, setStyleState] = useState<Style>(loadStyle);
  const [selected, setSelected] = useState<string | null>(null), [editing, setEditing] = useState<{ o: TextObj; isNew: boolean } | null>(null);
  const pen = useRef(penStart(true)), [finger, setFinger] = useState(true);
  const [rail, setRail] = useState(!phone), [picked, setPicked] = useState<string[]>([]);
  const [signing, setSigning] = useState<{ into: { page: PageRef; rect: Rect } | null } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null), [busy, setBusy] = useState("");
  const [redacts, setRedacts] = useState<RedactBox[]>([]), [redacting, setRedacting] = useState(false), [terms, setTerms] = useState<string[]>([]), [termsInside, setTermsInside] = useState(false);
  const [commenting, setCommenting] = useState(false), [noteFocus, setNoteFocus] = useState<string | null>(null), [marking, setMarking] = useState(false);
  const [helping, setHelping] = useState(false); // the side column on its Helper tab (Comments is its other tab)
  const [found, setFound] = useState<Sugg[] | null>(null); // Find fields: the places this PDF asks to be filled in (findfields.ts)
  // whether the file is signed: read once per file (a scan of its bytes, 50 MB at most; it was read three times on every render)
  const signedFile = useMemo(() => hasSignature(file.bytes), [file.bytes]);
  const [sig, setSig] = useState<{ s: "checking" | "none" | "unavailable" | "ok"; v?: Verify; err?: string }>(() => ({ s: signedFile && !file.demo ? "checking" : "none" }));
  const [signOk, setSignOk] = useState(false), [detached, setDetached] = useState(false), [told, setTold] = useState(false), [selBar, setSelBar] = useState<{ x: number; y: number } | null>(null);
  const gate = useRef<"ask" | "open">(signedFile ? "ask" : "open"), loose = useRef(false);
  const st = useStage(doc.pages, docs, phone);
  const canEdit = !locked && !!info;

  // ── saving: the file on disk = the opened bytes + everything in the edit model, flattened ──
  const editsFor = useCallback(async (dn: Doc, extra: Record<string, ImageData> = {}): Promise<Edits> => {
    const pics: Record<string, ImageData> = {}, objects: Obj[] = [], all = { ...imgData.current, ...extra };
    for (const o of dn.objects) {
      if (o.type === "text" && !canEncode(o.text)) { // letters the standard fonts don't have: saved as a picture of the text
        const pic = await rasterText(o);
        if (pic) { const key = `t:${o.id}`; pics[key] = { bytes: pic.bytes, type: "png" }; objects.push({ id: o.id, page: o.page, type: "image", image: key, x: o.x, y: o.y, w: pic.boxW, h: pic.boxH, rot: o.rot }); continue; }
      }
      if (o.type === "image" && all[o.image]) pics[o.image] = all[o.image];
      objects.push(o);
    }
    const used: Record<string, Source> = {};
    for (const p of dn.pages) if (sources.current[p.src]) used[p.src] = sources.current[p.src];
    for (const st of dn.stamps) if (st.image && all[st.image]) pics[st.image] = all[st.image];
    return editsFrom(dn, { objects, images: pics, sources: used, author: OWNER, fileName: file.meta.name });
  }, []);
  /** What the save's form and page steps read (ops.ts formResult and previewFill): the pending values, the page edits,
   *  the pages from other PDFs, and the placed signatures (empty signature fields under them go). */
  const formEdits = (dn: Doc): Edits => {
    const used: Record<string, Source> = {};
    for (const p of dn.pages) if (sources.current[p.src]) used[p.src] = sources.current[p.src];
    return editsFrom(dn, { objects: dn.objects.filter((o) => o.type === "image" && o.sig), sources: used, author: OWNER, fileName: file.meta.name });
  };
  const changed = hist.past.length > 0;
  /** The file as `dn` has it; `unsigned`: a copy with the signatures taken out, asked for by name (round 30: a signed
   *  file is otherwise saved only by adding the changes after its signatures, and ops.ts refuses anything else). */
  const bake = useCallback(async (dn: Doc = histRef.current.now, unsigned = false) => runOps("applyEdits", file.bytes, await editsFor(dn), { password: loaded.password, dropSignatures: unsigned }), [file, loaded, editsFor]);
  /** (round 30) Whether `dn` needs the file written whole: Flatten, or pages moved, added or deleted. A signed file can't
   *  be saved so; only an unsigned copy can. */
  const rewrites = (dn: Doc) => dn.flattenForm || dn.pages.length !== base.length || dn.pages.some((p, i) => p.src !== "base" || p.index !== i);
  const saver = useSaver(file, useCallback(() => bake(), [bake]), { imported: !isOurs(loaded.producer), copy: () => bake(histRef.current.now, signedFile && rewrites(histRef.current.now)) });
  useSaveKey(saver);
  const L = useRef({ saver, tool, style, st, doc, editing, selected, canEdit });
  L.current = { saver, tool, style, st, doc, editing, selected, canEdit };

  const push = useCallback((h: typeof hist) => { if (h === histRef.current) return; histRef.current = h; setHist(h); if (!loose.current) L.current.saver.dirty(); }, []);
  /** Every change goes through here: one undo step (steps with the same tag fold together), then the saver is told. */
  const apply = useCallback((fn: (d: Doc) => Doc, tag: string | null = null) => {
    if (gate.current === "ask") { setDialog({ k: "signed", fn, tag }); return; }
    const next = fn(histRef.current.now);
    // (round 30) a signed file kept as the file: nothing that needs it written whole goes in (its signatures would go or
    // break); an unsigned copy is offered instead
    if (signedFile && !loose.current && rewrites(next) && !rewrites(histRef.current.now)) { setDialog({ k: "unsigned", why: next.flattenForm ? "flatten" : "pages" }); return; }
    push(commit(histRef.current, next, tag));
  }, [push, signedFile]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = useCallback((f: typeof undo) => { setSelected(null); setEditing(null); push(f(histRef.current)); }, [push]);

  // ── what pdf-lib knows: the form, whether it can be edited at all ──
  useEffect(() => {
    if (decision.why) return;
    let live = true;
    runOps("inspect", file.bytes, loaded.password).then((i) => { if (live) setInfo(i); }, (e) => { if (live) setLocked(`This PDF can be read here but not edited: ${String(e?.message ?? e).replace(/\.$/, "")}.`); });
    return () => { live = false; };
  }, [file, loaded]);
  useEffect(() => { // signatures: is signing available here; if the file is signed, is it intact
    if (file.demo) return;
    let live = true;
    sigApi.cert().then(() => live && setSignOk(true), (e) => live && setSignOk(!(e instanceof Unavailable)));
    if (signedFile) sigApi.verify({ loc: file.meta.loc }).then((v) => live && setSig(v.signed ? { s: "ok", v } : { s: "none" }), (e) => live && setSig({ s: "unavailable", err: e instanceof Unavailable ? "" : String(e?.message ?? e) }));
    return () => { live = false; };
  }, [file]);
  const imagesRef = useRef(images); imagesRef.current = images;
  const docsRef = useRef(docs); docsRef.current = docs;
  useEffect(() => () => { for (const u of Object.values(imagesRef.current)) URL.revokeObjectURL(u); for (const [k, p] of Object.entries(docsRef.current)) if (k !== "base") void p.loadingTask.destroy(); }, []);
  const setStyle = useCallback((p: Partial<Style>) => setStyleState((s) => { const n = { ...s, ...p }; try { localStorage.setItem(STYLE_KEY, JSON.stringify(n)); } catch { /* private mode */ } return n; }), []);

  // ── geometry helpers ──
  const matrix = (p: PageRef) => viewMatrix(p.box, norm(pageTurn(p) + L.current.st.viewRot), L.current.st.scale);
  /** The middle of what's on screen, as a point on the page nearest to it. */
  const viewCentre = (): { page: PageRef; x: number; y: number; rot: number } | null => {
    const sc = L.current.st.scroller.current;
    if (!sc) return null;
    const r = sc.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    let best: HTMLElement | null = null, far = Infinity;
    for (const el of sc.querySelectorAll<HTMLElement>(".pdf-page")) { const p = el.getBoundingClientRect(), gap = cy < p.top ? p.top - cy : cy > p.bottom ? cy - p.bottom : 0; if (gap < far) { far = gap; best = el; } }
    const page = best && L.current.doc.pages.find((p) => p.id === best!.dataset.page);
    if (!best || !page) return null;
    const p = best.getBoundingClientRect(), [x, y] = at(inv(matrix(page)), clamp(cx, p.left + 30, p.right - 30) - p.left, clamp(cy, p.top + 30, p.bottom - 30) - p.top);
    return { page, x, y, rot: norm(pageTurn(page) + L.current.st.viewRot) };
  };
  const stampAt = (page: string, x: number, y: number, rot: number, kind: StampKind): Stamp => ({ id: uid(), page, type: "stamp", kind, ...centred(x, y, ...STAMP[kind], rot), w: STAMP[kind][0], h: STAMP[kind][1], color: L.current.style.textColor });
  const newText = (page: string, x: number, y: number, rot: number, text = ""): TextObj => ({ ...textAt(page, x, y, rot, { size: L.current.style.textSize, color: L.current.style.textColor, font: L.current.style.font }), text });

  // ── marks from the selected text ──
  const markSelection = useCallback((kind: MarkKind): boolean => {
    const sel = getSelection(), sc = L.current.st.scroller.current;
    if (!sel || sel.isCollapsed || !sel.rangeCount || !sc || !L.current.canEdit) return false;
    const range = sel.getRangeAt(0), top = range.commonAncestorContainer;
    if (!sc.contains(top)) return false;
    const per = new Map<HTMLElement, Rect[]>(), walk = document.createTreeWalker(top.nodeType === 3 ? top.parentNode! : top, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const pageEl = n.parentElement?.closest<HTMLElement>(".pdf-page");
      if (!pageEl || !n.parentElement?.closest(".textLayer") || !range.intersectsNode(n)) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      if (n === range.startContainer) r.setStart(n, range.startOffset);
      if (n === range.endContainer) r.setEnd(n, range.endOffset);
      const p = pageEl.getBoundingClientRect();
      for (const c of r.getClientRects()) if (c.width > 0.5 && c.height > 0.5) { if (!per.has(pageEl)) per.set(pageEl, []); per.get(pageEl)!.push([c.left - p.left, c.top - p.top, c.width, c.height]); }
    }
    if (kind === ("redact" as MarkKind)) { // the Redact tool: the selected text's boxes become marks to apply later
      const add: RedactBox[] = [];
      for (const [el, rects] of per) {
        const page = L.current.doc.pages.find((p) => p.id === el.dataset.page);
        if (!page) continue;
        const im = inv(matrix(page));
        add.push({ id: uid("r"), page: page.id, label: sel.toString().replace(/\s+/g, " ").trim().slice(0, 60) || "Selected text", rects: mergeRects(rects).map(([x, y, w, h]) => { const [x0, y0] = at(im, x, y), [x1, y1] = at(im, x + w, y + h); return [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)] as Rect; }) });
      }
      if (!add.length) return false;
      setRedacts((l) => [...l, ...add]); sel.removeAllRanges();
      return true;
    }
    const marks: Mark[] = [];
    for (const [el, rects] of per) {
      const page = L.current.doc.pages.find((p) => p.id === el.dataset.page);
      if (!page) continue;
      const im = inv(matrix(page)), t = (h: number) => Math.max(1, h * 0.065);
      const lines = mergeRects(rects).map(([x, y, w, h]): Rect => (kind === "highlight" ? [x, y, w, h] : kind === "underline" ? [x, y + h * 0.9, w, t(h)] : [x, y + h * 0.54, w, t(h)]));
      const toPage = ([x, y, w, h]: Rect): Rect => { const [x0, y0] = at(im, x, y), [x1, y1] = at(im, x + w, y + h); return [Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)]; };
      marks.push({ id: uid(), page: page.id, type: "mark", kind, color: kind === "highlight" ? L.current.style.markColor : L.current.style.lineColor, rects: lines.map(toPage), text: mergeRects(rects).map(toPage), author: OWNER, date: new Date().toISOString() });
    }
    if (!marks.length) return false;
    apply((dn) => addObj(dn, ...marks));
    sel.removeAllRanges();
    return true;
  }, [apply]);
  useEffect(() => { // with a marking tool, letting go of a text selection marks it; with the pointer tool a small bar offers to
    const up = () => { if (MARK_TOOLS.includes(L.current.tool)) setTimeout(() => markSelection(L.current.tool as MarkKind), 0); };
    const change = () => {
      const sel = getSelection(), n = sel?.anchorNode, el = n instanceof Element ? n : n?.parentElement;
      if (!sel || sel.isCollapsed || !sel.rangeCount || !el?.closest(".textLayer") || !root.current?.contains(el) || L.current.tool !== "select" || !L.current.canEdit) { setSelBar(null); return; }
      const r = sel.getRangeAt(0).getBoundingClientRect(), coarse = matchMedia("(pointer: coarse)").matches;
      setSelBar({ x: clamp(r.left + r.width / 2, 110, innerWidth - 110), y: coarse ? Math.min(r.bottom + 10, innerHeight - 50) : Math.max(r.top - 38, 8) });
    };
    document.addEventListener("pointerup", up); document.addEventListener("selectionchange", change);
    return () => { document.removeEventListener("pointerup", up); document.removeEventListener("selectionchange", change); };
  }, [markSelection]);

  // ── pictures and signatures ──
  const addPicture = useCallback((pic: Pic, o: { sig?: boolean; small?: boolean; into?: { page: PageRef; rect: Rect } | null; date?: boolean; name?: string }) => {
    const key = uid("i");
    imgData.current[key] = { bytes: pic.bytes, type: pic.type };
    setImages((m) => ({ ...m, [key]: URL.createObjectURL(new Blob([pic.bytes as BlobPart], { type: `image/${pic.type}` })) }));
    let img: ImageObj;
    if (o.into) {
      const { page, rect } = o.into, rot = norm(pageTurn(page) + L.current.st.viewRot), side = rot % 180 !== 0;
      const k = Math.min((side ? rect[3] : rect[2]) / pic.w, (side ? rect[2] : rect[3]) / pic.h) * 0.92, w = pic.w * k, h = pic.h * k;
      img = { id: uid(), page: page.id, type: "image", image: key, ...centred(rect[0] + rect[2] / 2, rect[1] + rect[3] / 2, w, h, rot), w, h, sig: true };
    } else {
      const c = viewCentre();
      if (!c) return;
      const [pw] = viewSize(c.page.box, c.rot, 1), w = Math.min(o.small ? 64 : o.sig ? 170 : 260, pw * 0.7, pic.w), h = (w * pic.h) / pic.w;
      img = { id: uid(), page: c.page.id, type: "image", image: key, ...centred(c.x, c.y, w, h, c.rot), w, h, sig: o.sig };
    }
    const extras: Obj[] = [], m = objMatrix(img), size = 10;
    [o.name, o.date ? formatDate(new Date(), L.current.style.dateFormat) : ""].filter(Boolean).forEach((text, i) => { const [x, y] = at(m, 0, -(3 + (i + 0.5) * size * LINE)); extras.push({ ...textAt(img.page, x, y, img.rot, { size, color: "#111111", font: "Helvetica" }), text: text! }); });
    apply((dn) => addObj(dn, img, ...extras));
    setSelected(img.id); setTool("select");
  }, [apply]);
  const pickImage = async (f: File | undefined) => { if (!f) return; try { addPicture(await prepareImage(f), {}); } catch (e: any) { toast(d, e?.message ?? String(e), true); } };
  const placeSignature = async (pic: Picture, o: SignOptions) => {
    try { addPicture(await prepareImage(pic.blob), { sig: true, small: o.kind === "initials", into: signing?.into, date: o.date, name: o.name }); if (o.name) setStyle({ printedName: o.name }); if (phone || signing?.into) setSigning(null); }
    catch (e: any) { toast(d, e?.message ?? String(e), true); }
  };

  // ── what a page layer can ask for ──
  const momentum = useRef({ vx: 0, vy: 0, t: 0, raf: 0 });
  const ctl = useMemo<Ctl>(() => ({
    pen,
    penSeen: () => { setFinger(false); toast(d, "Pen detected: it draws, and fingers now scroll and zoom. “Draw with finger” turns finger drawing back on."); },
    scrollBy: (dx, dy, done) => { // a finger dragging the page while a pen tool is on: scroll by hand, and glide a little on release
      const sc = L.current.st.scroller.current, mo = momentum.current;
      if (!sc) return;
      cancelAnimationFrame(mo.raf);
      if (!done) { const t = performance.now(), dt = Math.max(8, t - mo.t); sc.scrollBy(dx, dy); mo.vx = clamp(0.7 * mo.vx + 0.3 * (dx / dt), -2.5, 2.5); mo.vy = clamp(0.7 * mo.vy + 0.3 * (dy / dt), -2.5, 2.5); mo.t = t; return; }
      if (performance.now() - mo.t > 80) { mo.vx = mo.vy = 0; return; }
      let last = performance.now();
      const glide = (t: number) => { const dt = t - last; last = t; sc.scrollBy(mo.vx * dt, mo.vy * dt); mo.vx *= 0.94; mo.vy *= 0.94; if (Math.hypot(mo.vx, mo.vy) > 0.02) mo.raf = requestAnimationFrame(glide); };
      mo.raf = requestAnimationFrame(glide);
    },
    addInk: (page, points, real) => { const s = L.current.style, marker = L.current.tool === "marker"; apply((dn) => addObj(dn, inkFrom(page, points, real, marker ? { tool: "highlighter", color: s.markerColor, size: s.markerSize } : { tool: "pen", color: s.penColor, size: s.penSize }))); },
    erase: (page, x, y, r, gesture) => apply((dn) => eraseAt(dn, page, x, y, r), `erase:${gesture}`),
    change: (o) => apply((dn) => setObj(dn, o)),
    select: (id) => setSelected(id),
    edit: (o, isNew = false) => setEditing(o ? { o, isNew } : null),
    commitText: (o, text) => {
      const was = L.current.editing;
      setEditing(null);
      if (was?.isNew) { if (text) apply((dn) => addObj(dn, withText(o, { text }))); }
      else if (!text) { apply((dn) => dropObj(dn, [o.id])); setSelected(null); }
      else if (text !== o.text) apply((dn) => setObj(dn, withText(o, { text })));
    },
    place: (page, x, y, rot) => {
      const t = L.current.tool, s = L.current.style;
      if (t === "text") setEditing({ o: newText(page.id, x, y, rot), isNew: true });
      else if (t === "comb") { const size = s.textSize, w = s.combCells * size * 1.5; setEditing({ o: { ...newText(page.id, x, y, rot), ...centred(x, y, w, size * LINE, rot), comb: s.combCells, w, font: "Courier" }, isNew: true }); }
      else if (t === "date") apply((dn) => addObj(dn, newText(page.id, x, y, rot, formatDate(new Date(), s.dateFormat))));
      else if (t === "name") {
        void (async () => {
          const name = s.printedName || ((await promptBox({ title: "Your Printed Name", body: "As it should be printed on the page.", label: "Your name", value: OWNER, yes: "Place it" })) ?? "").trim();
          if (!name) return;
          if (!s.printedName) setStyle({ printedName: name });
          apply((dn) => addObj(dn, newText(page.id, x, y, rot, name)));
        })();
      } else if (t === "sigbox") setDialog({ k: "digital", block: { page, ...centred(x, y, 220, 64, rot), w: 220, h: 64 } });
      else if (t === "edittext") void editLineAt(page, x, y);
      else if (t === "note") {
        const n: NoteObj = { id: uid("n"), page: page.id, type: "note", x: x - 10, y: y - 10, w: 20, h: 20, rot: 0, text: "", author: OWNER, date: new Date().toISOString(), color: "#ffd84a" };
        apply((dn) => addObj(dn, n)); setCommenting(true); setHelping(false); setNoteFocus(n.id); setTool("select"); setSelected(n.id);
      }
      else if (t in STAMP) apply((dn) => addObj(dn, stampAt(page.id, x, y, rot, t as StampKind)));
    },
    box: (page, corner, w, h, rot) => {
      const t = L.current.tool, s = L.current.style;
      if (t === "comb") setEditing({ o: { id: uid(), page: page.id, type: "text", x: corner[0], y: corner[1], rot, text: "", size: clamp(h / LINE, 6, 48), color: s.textColor, font: "Courier", comb: s.combCells, w }, isNew: true });
      else if (t === "sigbox") setDialog({ k: "digital", block: { page, x: corner[0], y: corner[1], w: Math.max(w, 90), h: Math.max(h, 30), rot } });
      else if (t === "redact") {
        const m = rotMat(rot, corner[0], corner[1]), [x0, y0] = at(m, 0, 0), [x1, y1] = at(m, w, h);
        setRedacts((l) => [...l, { id: uid("r"), page: page.id, label: "An area", rects: [[Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)]] }]);
      } else if (MARK_TOOLS.includes(t)) {
        const thick = clamp(h * 0.08, 1, 2.5), r: Rect = t === "highlight" ? [0, 0, w, h] : t === "underline" ? [0, 0, w, thick] : [0, h / 2 - thick / 2, w, thick];
        const m = rotMat(rot, corner[0], corner[1]), [x0, y0] = at(m, r[0], r[1]), [x1, y1] = at(m, r[0] + r[2], r[1] + r[3]);
        const box: Rect = (() => { const [u0, v0] = at(m, 0, 0), [u1, v1] = at(m, w, h); return [Math.min(u0, u1), Math.min(v0, v1), Math.abs(u1 - u0), Math.abs(v1 - v0)]; })();
        apply((dn) => addObj(dn, { id: uid(), page: page.id, type: "mark", kind: t as MarkKind, color: t === "highlight" ? s.markColor : s.lineColor, rects: [[Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0)]], text: [box], author: OWNER, date: new Date().toISOString() }));
      }
    },
    setField: (name, v: FieldValue) => apply((dn) => setField(dn, name, v), `field:${name}`),
    signHere: (page, rect) => setSigning({ into: { page, rect } }),
  }), [apply]);
  useEffect(() => { pen.current = setFingerDraw(pen.current, finger); }, [finger]);

  // ── pages ──
  const addPdf = async (f: { name: string; get: () => Promise<Blob> }): Promise<string | null> => {
    setBusy(`Reading ${f.name}…`);
    try {
      const bytes = new Uint8Array(await (await f.get()).arrayBuffer());
      const other = await openPdf(bytes, async (again) => promptBox({ title: "Password Needed", body: again ? `That password didn't open ${f.name}.` : `${f.name} is protected.`, label: "Its password", yes: "Open", type: "password" }));
      await runOps("inspect", bytes, other.password); // it has to be readable for saving too, not only for showing
      const key = uid("s");
      sources.current[key] = { bytes, password: other.password, name: f.name };
      otherPages.current[key] = other.pages;
      setDocs((m) => ({ ...m, [key]: other.pdf }));
      return key;
    } catch (e: any) { toast(d, `${f.name}: ${String(e?.message ?? e)}`, true); return null; }
    finally { setBusy(""); }
  };
  const refsFrom = (key: string, which: number[]): PageRef[] => which.map((i) => ({ id: uid("p"), src: key, index: i, rot: 0, box: otherPages.current[key][i].box, rotate: otherPages.current[key][i].rotate }));
  const exportNamed = async (name: string, dn: Doc, open: boolean, unsigned = false) => { setBusy("Writing the PDF…"); try { await L.current.saver.exportFile(name, await bake(dn, unsigned), { open }); } catch (e: any) { toast(d, e?.message ?? String(e), true); } finally { setBusy(""); } };
  const act = useMemo<PageActions>(() => ({
    move: (from, to) => apply((dn) => movePage(dn, from, to)),
    turn: (ids, by) => apply((dn) => turnPages(dn, ids, by)),
    remove: (ids) => apply((dn) => deletePages(dn, ids)),
    blank: (where) => apply((dn) => { const like = dn.pages[clamp(where - 1, 0, dn.pages.length - 1)], [w, h] = viewSize(like.box, pageTurn(like), 1); return insertPages(dn, where, [blankPage(w, h)]); }),
    insert: (where) => setDialog({ k: "pick", mode: "insert", at: where }),
    merge: () => setDialog({ k: "pick", mode: "merge", at: -1 }),
    extract: (ids) => {
      const dn = L.current.doc, nums = ids.map((id) => dn.pages.findIndex((p) => p.id === id) + 1).filter((n) => n > 0).sort((a, b) => a - b);
      if (!nums.length) return;
      const run = nums.every((n, i) => !i || n === nums[i - 1] + 1), label = nums.length === 1 ? `page ${nums[0]}` : run ? `pages ${nums[0]}-${nums[nums.length - 1]}` : `${nums.length} pages`;
      void exportNamed(`${stemOf(file.meta.name)} (${label}).pdf`, keepPages(dn, nums.map((n) => dn.pages[n - 1].id)), false, signedFile); // (a file of some pages: written whole, so unsigned, round 30)
    },
  }), [apply, file]);

  /** (round 27) What bringing those pages in can't do as it was (the form's own scripts naming renamed fields, document
   *  scripts defining what another file here does), said as Combine says it, the moment the pages are added. */
  const noteInsert = (dn: Doc) => { void runOps("pageNotes", file.bytes, formEdits(dn), { password: loaded.password }).then((n) => { if (n.length) toast(d, n.join(" ")); }, () => {}); };
  const fromPicker = async (mode: "insert" | "merge", at: number, files: { name: string; get: () => Promise<Blob> }[]) => {
    if (mode === "insert") { const f = files[0], key = f && await addPdf(f); if (key) setDialog({ k: "insert", key, name: f.name, count: otherPages.current[key].length, at }); return; }
    const add: PageRef[] = [];
    for (const f of files) { const key = await addPdf(f); if (key) add.push(...refsFrom(key, otherPages.current[key].map((_, i) => i))); }
    if (add.length) { apply((dn) => insertPages(dn, dn.pages.length, add)); toast(d, `Added ${add.length} page${add.length === 1 ? "" : "s"} at the end. Their form fields can be filled once this file is saved and opened again.`); noteInsert(insertPages(L.current.doc, L.current.doc.pages.length, add)); }
  };

  // ── export, print, sign digitally ──
  const current = async () => (histRef.current.past.length ? bake() : file.bytes);
  // (round 19) a printout is the flattened copy: its form through the one flatten pipeline (totals worked out, every
  // field drawn fresh), so paper never shows a stale total; a field that can't be drawn whole is printed as it shows, and said
  const printNow = async () => { const p = await runOps("forPrint", file.bytes, histRef.current.past.length ? await editsFor(histRef.current.now) : null, { password: loaded.password }); printPdf(p.bytes); if (p.cut) toast(d, `Printed with its fields as they show: ${p.cut}.`, true); };
  /** What Combine and Split start from: the file as it is on screen (a changed one is written out first, unprotected). */
  const onScreen = async () => (histRef.current.past.length ? { bytes: await bake(histRef.current.now, signedFile && rewrites(histRef.current.now)) } : { bytes: file.bytes, password: loaded.password });
  const run = async (what: string, f: () => Promise<void>) => { setBusy(what); try { await f(); } catch (e: any) { toast(d, e?.message ?? String(e), true); } finally { setBusy(""); } };
  const signedName = `${stemOf(file.meta.name).replace(/ \(signed\)( \d+)?$/, "")} (signed).pdf`; // the server adds a number when that name is taken
  const already = !signedFile ? "no" as const : changed ? "edited" as const : "clean" as const;
  const signDigitally = async (block: Block, c: DigitalChoice) => {
    const dn = histRef.current.now, m = objMatrix(block), objs: Obj[] = [], extra: Record<string, ImageData> = {};
    const lines = [`Digitally signed by ${c.cert.name}`, c.cert.email, `Date: ${signDate(new Date())}`, c.reason && `Reason: ${c.reason}`, c.location && `Place: ${c.location}`].filter(Boolean) as string[];
    let bytes = file.bytes, look: SigLook | undefined;
    if (already === "no") { // the first signature: its block drawn on the page itself, then signed
      let left = 4;
      if (c.picture) {
        const pic = await prepareImage(c.picture.blob), k = Math.min((block.w * 0.42) / pic.w, (block.h - 6) / pic.h), w = pic.w * k, h = pic.h * k, [x, y] = at(m, 3, (block.h - h) / 2), key = uid("i");
        extra[key] = { bytes: pic.bytes, type: pic.type };
        objs.push({ id: uid(), page: block.page.id, type: "image", image: key, x, y, w, h, rot: block.rot, sig: true });
        left = 3 + w + 6;
      }
      const proto: TextObj = { id: uid(), page: block.page.id, type: "text", x: 0, y: 0, rot: block.rot, text: lines.join("\n"), size: 9, color: "#111111", font: "Helvetica" };
      const size = clamp(Math.min(9, (block.h - 4) / (lines.length * LINE), (9 * (block.w - left - 3)) / Math.max(1, measureText(proto))), 3.5, 9);
      const [tx, ty] = at(m, left, (block.h - lines.length * size * LINE) / 2);
      objs.push({ ...proto, size, x: tx, y: ty });
      bytes = await runOps("applyEdits", file.bytes, await editsFor({ ...dn, objects: [...dn.objects, ...objs] }, extra), { password: loaded.password });
    } else {
      // (a signed file: the owner's routed forms) the earlier signatures stay good: what was changed here goes in after them
      // (refused, with a sentence, when they forbid it: a locked field, comments on a certified file, mdp.ts), and the
      // new signature is drawn in its own box, so nothing on the page changes
      if (already === "edited") {
        // (countersigning review) Flatten, or pages moved, added or deleted, can't go in after the earlier signatures:
        // never written whole and then signed (that took the earlier signatures out), but refused, saying so
        if (rewrites(dn)) throw new Error(`This PDF is signed, and ${dn.flattenForm ? "its form was flattened" : "pages were moved, added or deleted"} here. That can't go in after the earlier signatures without breaking them, so nothing was signed: undo it, or make an unsigned copy and sign that.`);
        bytes = await runOps("applyEdits", file.bytes, await editsFor(dn), { password: loaded.password });
      }
      const pic = c.picture ? await prepareImage(c.picture.blob) : null;
      look = { lines, ...(pic ? { picture: { type: pic.type, data: base64(pic.bytes) } } : {}) };
    }
    const cs = ([[0, 0], [block.w, 0], [block.w, block.h], [0, block.h]] as [number, number][]).map((p) => at(m, ...p)), xs = cs.map((p) => p[0]), ys = cs.map((p) => p[1]);
    const place = { folder: file.meta.folder, name: signedName, reason: c.reason, location: c.location, page: dn.pages.findIndex((p) => p.id === block.page.id), x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const meta = c.card ? await signWithCac(bytes, place, c.card, file.meta.name, file.meta.where, c.onStatus ?? (() => {}), undefined, look) // the CAC on the owner's Mac signs (cac.tsx)
      : c.once ? await sigApi.signOnce(bytes, place, c.once.p12, c.once.password, look) : await sigApi.sign(bytes, place, look);
    window.dispatchEvent(new Event("bwos-files")); window.dispatchEvent(new Event("bwos:office"));
    setDialog(null); setTool("select");
    toast(d, `Signed: ${meta.name} is in ${meta.where}${meta.note ? `. ${meta.note}` : ""}`); // (note: why it has no trusted timestamp)
    openOffice(d, meta.loc, meta.name);
  };

  // ── changing a line of the page's own text ──
  const bytesOf = (p: PageRef) => (p.src === "base" ? { bytes: file.bytes, password: loaded.password } : sources.current[p.src] ? { bytes: sources.current[p.src].bytes, password: sources.current[p.src].password } : null);
  const editLineAt = async (page: PageRef, x: number, y: number) => {
    const done = L.current.doc.objects.find((o): o is TextEditObj => o.type === "textedit" && o.page === page.id && x >= o.rect[0] && x <= o.rect[0] + o.rect[2] && y >= o.rect[1] && y <= o.rect[1] + o.rect[3]);
    const src = bytesOf(page);
    if (!src) return;
    try {
      const line = await runOps("lineAt", src.bytes, page.index, x, y, src.password);
      if (!line && !done) { toast(d, "There's no text there to change. Click on a line of words (the words on a scanned page are a picture, so they can't be changed here)."); return; }
      setDialog({ k: "line", page, line: done ? { ...(line ?? {}), ...done, text: done.old } as TextLine : line!, edit: done ?? null });
    } catch (e: any) { toast(d, e?.message ?? String(e), true); }
  };
  const saveLine = (page: PageRef, line: TextLine, was: TextEditObj | null, text: string, reuse: boolean) => {
    const o: TextEditObj = { id: was?.id ?? uid("e"), page: page.id, type: "textedit", rect: line.rect, trm: line.trm, old: line.text, text, size: line.size, color: line.color, font: line.font, bold: line.bold, italic: line.italic, reuse, fontRes: line.fontRes, embedded: line.embedded, standard: line.standard, inForm: line.inForm, base: line.base };
    apply((dn) => (was ? setObj(dn, o) : addObj(dn, o)));
    setDialog(null);
  };

  // ── comments: replies, notes' words, taking one out ──
  const replyTo = (to: string, text: string) => {
    const dn = histRef.current.now, own = dn.objects.find((o) => o.id === to), old = info?.comments.find((c) => c.key === to);
    const page = own ? dn.pages.find((p) => p.id === own.page) : old ? dn.pages.find((p) => p.src === "base" && p.index === old.page) : undefined;
    if (!page) return;
    const [x, y] = own && "x" in own ? [own.x, own.y] : old ? [old.rect[0], old.rect[1]] : [0, 0];
    apply((d0) => addObj(d0, { id: uid("n"), page: page.id, type: "note", x, y, w: 20, h: 20, rot: 0, text, author: OWNER, date: new Date().toISOString(), color: "#ffd84a", replyTo: to }));
  };
  const removeOwn = (id: string) => apply((d0) => dropObj(d0, [id, ...d0.objects.filter((o) => o.type === "note" && o.replyTo === id).map((o) => o.id)]));

  // ── redaction: marks on screen only, applied into a new file ──
  const findRedact = async (words: string[], inside: boolean) => {
    setBusy("Finding…");
    try {
      const src = await onScreen(), hits = await runOps("findText", src.bytes, words, src.password, inside), pages = histRef.current.now.pages;
      const add = hits.flatMap((h) => (pages[h.page] ? [{ id: uid("r"), page: pages[h.page].id, label: h.text, rects: h.rects.map(searchMark) }] : []));
      setRedacts((l) => [...l, ...add]); setTerms((t) => [...new Set([...t, ...words])]); if (inside) setTermsInside(true); // (one search inside words makes them all match inside words: more is taken out, never less)
      return add.length;
    } catch (e: any) { toast(d, e?.message ?? String(e), true); return 0; }
    finally { setBusy(""); }
  };
  const applyRedact = (c: RedactChoice) => run("Redacting and checking…", async () => {
    const src = await onScreen(), pages = histRef.current.now.pages;
    const marks = pages.map((p, i) => ({ page: i, rects: redacts.filter((r) => r.page === p.id).flatMap((r) => r.rects) })).filter((m) => m.rects.length);
    const { bytes, report } = await runOps("redact", src.bytes, marks, { ...c, terms, inside: termsInside, password: src.password });
    setBusy("Checking the new file…");
    const left = await runOps("leftovers", bytes, marks);
    if (left) throw new Error(`Checking the new file found ${left} character${left === 1 ? "" : "s"} still under the boxes, so it wasn't saved. Nothing was changed.`);
    if (terms.length) { // a second reader (pdf.js) must not find the words either
      const l = await openPdf(bytes, async () => null);
      try { for (let i = 0; i < l.pages.length; i++) for (const t of terms) if (findIn(await pageText(l.pdf, i), t, !termsInside).length) throw new Error(`"${t}" can still be found on page ${i + 1} of the new file (it may be drawn in an unusual way), so it wasn't saved. Mark it with a box and apply again.`); }
      finally { void l.pdf.loadingTask.destroy(); }
    }
    const m = await saver.exportFile(`${stemOf(file.meta.name).replace(/ \(redacted\)( \d+)?$/, "")} (redacted).pdf`, bytes, { quiet: true });
    const { describe } = await import("./redact.ts"); // (its words only; the work itself ran in the worker)
    setDialog({ k: "redacted", name: m?.name ?? "The redacted copy", where: m?.where ?? "your downloads", loc: m?.loc ?? null, lines: describe(report) });
    setRedacts([]); setTerms([]); setTermsInside(false); setRedacting(false); setTool("select");
  });
  // ── Find fields: suggestions over the pages; typed into with the Type, Boxed text and Check tools' own objects ──
  const findFieldsNow = () => run("Finding places to fill in…", async () => {
    const src = await onScreen(), list = await runOps("findFields", src.bytes, { password: src.password }), pages = histRef.current.now.pages;
    const shown = list.flatMap((f) => (pages[f.page] ? [{ ...f, pageId: pages[f.page].id }] : []));
    setFound(shown.length ? shown : null); setRedacting(false); if (L.current.tool === "redact") setTool("select");
    toast(d, shown.length ? `${shown.length} place${shown.length === 1 ? "" : "s"} to fill in. Click one to type in it.` : "No places to fill in were found: no fill-in lines, empty boxes, check squares or rows of boxes that aren't fields already.");
  });
  const mark = (id: string, obj: string) => setFound((l) => l && l.map((x) => (x.id === id ? { ...x, obj } : x)));
  const foundCtl = useMemo<FoundCtl>(() => ({
    dismiss: (id) => setFound((l) => (l ? l.filter((x) => x.id !== id) : l)),
    use: (sg) => {
      const dn = L.current.doc, page = dn.pages.find((p) => p.id === sg.pageId), have = sg.obj ? dn.objects.find((o) => o.id === sg.obj) : undefined;
      if (!page || !L.current.canEdit) return;
      // the place on the page turned the way its words read (its own /Rotate), in points, y down
      const m = viewMatrix(page.box, sg.rot, 1), [ax, ay] = at(m, sg.rect[0], sg.rect[1]), [bx, by] = at(m, sg.rect[0] + sg.rect[2], sg.rect[1] + sg.rect[3]);
      const left = Math.min(ax, bx), top = Math.min(ay, by), W = Math.abs(bx - ax), H = Math.abs(by - ay), back = inv(m);
      const s = L.current.style;
      if (sg.kind === "check") { // a tick, or none: the Check tool's mark, sized to the square
        if (have) { apply((x) => dropObj(x, [have.id])); return; }
        const side = Math.min(W, H) * 0.9, [ux, uy] = at(back, left + W / 2, top + H / 2);
        const st: Stamp = { id: uid(), page: page.id, type: "stamp", kind: "check", ...centred(ux, uy, side, side, sg.rot), w: side, h: side, color: s.textColor };
        apply((x) => addObj(x, st)); mark(sg.id, st.id); return;
      }
      if (have?.type === "text") { setSelected(null); setEditing({ o: have, isNew: false }); return; }
      let o: TextObj;
      if (sg.kind === "comb") { // Boxed text: one character a box, across the whole row
        const size = clamp(H / LINE, 6, 48), [ux, uy] = at(back, left + W / 2, top + H / 2);
        o = { id: uid(), page: page.id, type: "text", ...centred(ux, uy, W, size * LINE, sg.rot), text: "", size, color: s.textColor, font: "Courier", comb: sg.cells ?? 1, w: W };
      } else { // Type: one line sitting on the rule (or the middle of the box), at the text size or smaller to fit
        const size = clamp(Math.round(Math.min(s.textSize, sg.multiline ? s.textSize : (H - 2) * 0.75) * 2) / 2, 6, 24), h = size * LINE, base = top + H - sg.base;
        const [ux, uy] = at(back, left + 2 + (W - 4) / 2, base + 0.3 * size - h / 2);
        o = { id: uid(), page: page.id, type: "text", ...centred(ux, uy, Math.max(4, W - 4), h, sg.rot), text: "", size, color: s.textColor, font: s.font };
      }
      setSelected(null); setEditing({ o, isNew: true }); mark(sg.id, o.id);
    },
  }), [apply]);
  const makeFillable = () => run("Making a fillable copy…", async () => {
    const dn = histRef.current.now, objs = new Map(dn.objects.map((o) => [o.id, o])), list = found ?? [];
    const used = new Set(list.map((sg) => sg.obj).filter((id): id is string => !!id && objs.has(id)));
    const places = list.flatMap((sg) => {
      const i = dn.pages.findIndex((p) => p.id === sg.pageId), o = sg.obj ? objs.get(sg.obj) : undefined;
      if (i < 0) return [];
      const { pageId: _p, obj: _o, ...f } = sg;
      return [{ ...f, page: i, value: sg.kind === "check" ? !!o : o?.type === "text" ? o.text : undefined }];
    });
    const edits = histRef.current.past.length || used.size ? await editsFor({ ...dn, objects: dn.objects.filter((o) => !used.has(o.id)) }) : null;
    const r = await runOps("makeFillable", file.bytes, edits, places, { password: loaded.password });
    const m = await saver.exportFile(`${stemOf(file.meta.name).replace(/ \(fillable\)( \d+)?$/, "")} (fillable).pdf`, r.bytes, { open: true, quiet: true });
    toast(d, `${m ? `Saved ${m.name} in ${m.where}` : "The fillable copy downloaded"}: ${r.fields.length} field${r.fields.length === 1 ? "" : "s"}${r.refused.length ? `; ${r.refused.length} couldn't take what was typed (${r.refused.map((x) => x.name).join(", ")})` : ""}. No fields were added to this PDF.`);
    setFound(null);
  });
  const foundShown = useMemo<FoundShown | undefined>(() => {
    if (!found) return undefined;
    const by = new Map<string, Sugg[]>();
    for (const sg of found) (by.get(sg.pageId) ?? by.set(sg.pageId, []).get(sg.pageId)!).push(sg);
    return { by, live: new Set(doc.objects.map((o) => o.id)), ctl: foundCtl };
  }, [found, doc.objects, foundCtl]);
  // ── the helper panel (helperui.tsx): what it reads, and its fill through the form's own path ──
  const readPages = async () => Promise.all(L.current.doc.pages.map(async (p) => { const pdf = p.src === "blank" ? null : docsRef.current[p.src]; return pdf ? (await pageText(pdf, p.index)).text : ""; }));
  const describeFields = async () => {
    const fs = fields, text: Words[] = [], form = histRef.current.now.form;
    for (const i of new Set(fs.flatMap((f) => f.widgets.map((w) => w.page)))) text[i] = wordsOf((await pageText(loaded.pdf, i)).content.items);
    return fs.filter((f) => f.type !== "signature").map((f) => { const v = own(form, f.name); return describeField(v === undefined ? f : { ...f, value: v }, text); });
  };
  // (round 21) the preview is the save's own work: its form and page steps run on a copy of the file (ops.ts
  // previewFill: before the fill and after it, every field read back from each, hidden ones too), against a base that
  // is everything they read: this opening of the file (a preview kept from another opening never stands), the file's
  // revision, every pending value, valid or not, and the page edits
  const previewFill = async (values: Record<string, FieldValue>) => {
    if (signedFile) throw new Error("This PDF is digitally signed: the helper never fills a signed PDF (it would break the signature).");
    const dn = histRef.current.now;
    return { preview: await runOps("previewFill", file.bytes, formEdits(dn), values, { password: loaded.password }), base: fillBase(session, file.meta.rev ?? "", file.bytes.length, dn.form, dn.pages) };
  };
  const applyFill = (rows: FillRow[]) => {
    if (!L.current.canEdit || signedFile) return false;
    apply((dn) => ({ ...dn, form: fillInto(dn.form, rows) }), `helper:${uid()}`); // (one edit: one Undo takes it all back)
    return true;
  };
  const markForReview = async (words: string[]) => { const n = await findRedact(words, false); setRedacting(true); setTool("redact"); return n; };
  const commentCount = (info?.comments ?? []).filter((c) => !c.replyTo && !doc.dropAnnots.includes(c.key)).length + doc.objects.filter((o) => (o.type === "note" && !o.replyTo) || o.type === "mark").length;
  const labelOf = useMemo(() => { const r = doc.labels ?? info?.labels ?? null; return r?.length ? (i: number) => pageLabel(r, i) : undefined; }, [doc.labels, info]);
  const stampsShown = useMemo<StampsShown | undefined>(() => (doc.stamps.length ? { list: doc.stamps, total: doc.pages.length, fileName: file.meta.name, images } : undefined), [doc.stamps, doc.pages.length, file, images]);
  const stampPicture = async (f: File) => {
    try { const pic = await prepareImage(f), key = uid("i"); imgData.current[key] = { bytes: pic.bytes, type: pic.type }; setImages((m) => ({ ...m, [key]: URL.createObjectURL(new Blob([pic.bytes as BlobPart], { type: `image/${pic.type}` })) })); return key; }
    catch (e: any) { toast(d, e?.message ?? String(e), true); return null; }
  };
  const redactBy = useMemo(() => { const m = new Map<string, RedactBox[]>(); for (const r of redacts) { if (!m.has(r.page)) m.set(r.page, []); m.get(r.page)!.push(r); } return m; }, [redacts]);

  // ── keys ──
  useViewKeys(root, st, (e, typing) => {
    if (typing) return;
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase(), sel = L.current.selected, dn = L.current.doc, o = sel ? dn.objects.find((x) => x.id === sel) : null;
    if (mod && k === "z") { e.preventDefault(); step(e.shiftKey ? redo : undo); }
    else if (mod && k === "y") { e.preventDefault(); step(redo); }
    else if ((k === "delete" || k === "backspace") && o) { e.preventDefault(); apply((x) => dropObj(x, [o.id])); setSelected(null); }
    else if (k === "escape") { setSelected(null); if (L.current.tool !== "select") setTool("select"); }
    else if (k === "enter" && o?.type === "text") { e.preventDefault(); setEditing({ o, isNew: false }); }
    else if (o && k.startsWith("arrow")) {
      e.preventDefault();
      const page = dn.pages.find((p) => p.id === o.page);
      if (!page) return;
      const n = (e.shiftKey ? 10 : 1) * L.current.st.scale, im = inv(matrix(page)), [x0, y0] = at(im, 0, 0), [x1, y1] = at(im, k === "arrowleft" ? -n : k === "arrowright" ? n : 0, k === "arrowup" ? -n : k === "arrowdown" ? n : 0);
      apply((x) => { const cur = x.objects.find((y) => y.id === o.id); return cur ? setObj(x, moved(cur, x1 - x0, y1 - y0)) : x; }, `nudge:${o.id}`);
    }
  });

  const by = useMemo(() => { const m = new Map<string, Obj[]>(); for (const o of doc.objects) { if (!m.has(o.page)) m.set(o.page, []); m.get(o.page)!.push(o); } return m; }, [doc.objects]);
  const fields = info?.fields ?? NOFIELDS;
  // calculated fields, worked out as the form is filled (formcalc.ts: the built-in helpers, no scripts run). (round 21) what the fields show comes from the save itself: its form and page steps run on a copy in the worker
  // after each change (ops.ts formResult), every field read back, hidden ones too, the totals worked out from all of
  // them with the pending values as a save puts them in; on screen, each field's text and colour are its appearance's
  // while the value it was worked out for is the one there now, else what the same generator makes of it
  const [formRes, setFormRes] = useState<{ form: Record<string, FieldValue>; res: FormResult; gen: number } | null>(null);
  const sigsPlaced = useMemo(() => JSON.stringify(doc.objects.filter((o) => o.type === "image" && o.sig)), [doc.objects]); // (what of the objects the save's form steps read)
  // (round 22) kept warm in the worker (ops.ts formLive): the copy is made once per opening and each change writes only
  // what it changes, so a total keeps up with typing. One request at a time; the latest change waits its turn (the ones
  // between are never worked out), and an answer is shown only while it's for the latest change: its generation is
  // the editor's, and anything changed since (another value, the pages, the file opened again) drops it.
  const liveKey = useMemo(() => uid("f"), [file, loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const live = useRef<{ key: string; gen: number; busy: boolean; next: null | { key: string; gen: number; form: Record<string, FieldValue>; edits: Edits; bytes: Uint8Array; password?: string } }>({ key: "", gen: 0, busy: false, next: null });
  const pumpForm = () => {
    const L = live.current;
    if (L.busy || !L.next) return;
    const job = L.next; L.next = null; L.busy = true;
    const ask = (bytes?: Uint8Array) => runOps("formLive", job.key, job.gen, job.edits, { password: job.password, ...(bytes ? { bytes } : {}) });
    ask().then((a) => (a.need === "bytes" ? ask(job.bytes) : a)).then((a) => {
      if (a.res && a.gen === L.gen && job.key === L.key) { setFormRes({ form: job.form, res: a.res, gen: a.gen }); performance.mark?.("bwos-pdf-form"); }
    }, () => { /* the screen keeps what it showed */ }).finally(() => { L.busy = false; pumpForm(); });
  };
  useEffect(() => { live.current.key = liveKey; return () => { if (live.current.key === liveKey) live.current.key = ""; void runOps("formLiveDrop", liveKey).catch(() => undefined); }; }, [liveKey]);
  useEffect(() => {
    if (!fields.length) return;
    const L = live.current, dn = histRef.current.now;
    L.next = { key: liveKey, gen: ++L.gen, form: dn.form, edits: formEdits(dn), bytes: file.bytes, password: loaded.password };
    pumpForm();
  }, [fields.length, liveKey, doc.form, doc.pages, sigsPlaced, doc.flattenForm]); // eslint-disable-line react-hooks/exhaustive-deps
  const formNow = useMemo(() => {
    const out: Record<string, FieldValue> = { ...doc.form };
    if (formRes) for (const f of fields) { const x = own(formRes.res.fields, f.name); if (f.calc && x) put(out, f.name, x.field.value); } // (totals as the save works them out)
    return out;
  }, [fields, doc.form, formRes]);
  const looks = useMemo(() => {
    const out: Record<string, Look> = {};
    // a read-only or worked-out field shows what the save draws in it; any other while it holds the value it was worked out for (a value a save refuses isn't in the copy: it shows as the generator shows it, marked)
    if (formRes) for (const [name, x] of Object.entries(formRes.res.fields)) if (x.field.calc || x.field.readOnly || (own(formRes.form, name) === own(doc.form, name) && !formRes.res.refused.some((r) => r.name === name))) put(out, name, x.look);
    return out;
  }, [formRes, doc.form]);
  const session = useMemo(() => uid("s"), []), helperBase = useMemo(() => fillBase(session, file.meta.rev ?? "", file.bytes.length, doc.form, doc.pages), [session, file, doc.form, doc.pages]);
  const emptyRequired = useMemo(() => fields.filter((f) => { if (!f.required || f.readOnly || f.type === "signature") return false; const v = own(formNow, f.name) ?? f.value; return v === "" || v === false || (Array.isArray(v) && !v.length); }), [fields, formNow]);
  const [plainFields, setPlainFields] = useState(() => { try { return localStorage.getItem("bwos.pdf.plainFields") === "1"; } catch { return false; } });
  const highlight = (on: boolean) => { setPlainFields(!on); try { localStorage.setItem("bwos.pdf.plainFields", on ? "0" : "1"); } catch { /* private mode */ } };
  const showField = (name: string) => { const f = fields.find((x) => x.name === name), w = f?.widgets[0]; if (!f || !w) return; const i = doc.pages.findIndex((p) => p.src === "base" && p.index === w.page); if (i >= 0) st.jump(i); setTimeout(() => root.current?.querySelector<HTMLElement>(`[data-field="${CSS.escape(name)}"]`)?.focus(), 250); };
  const edit = useMemo<EditShared>(() => ({ canEdit, selected, editing: editing?.o ?? null, tool, style, images, fields, form: formNow, looks, flat: doc.flattenForm, ctl }), [canEdit, selected, editing, tool, style, images, fields, formNow, looks, doc.flattenForm, ctl]);
  const selObj = selected ? doc.objects.find((o) => o.id === selected) ?? null : null;
  const pickTool = (t: Tool) => { setTool(t); setSelected(null); if (MARK_TOOLS.includes(t)) markSelection(t as MarkKind); else if (t !== "select") getSelection()?.removeAllRanges(); };
  const onDown = (e: React.PointerEvent) => { if (!(e.target as Element).closest(".pdf-obj, .pdf-handle, .pdf-typing, .pdf-field")) setSelected(null); };
  const verdict = sig.s === "ok" ? sig.v!.signatures : [];
  const hasForm = fields.length > 0;
  const more = (e: React.MouseEvent) => openMenu(e, [
    ...(hasForm ? [{ label: doc.flattenForm ? "Keep the form fillable (undo flatten)" : "Flatten form: make the fields part of the page", onClick: () => apply((dn) => ({ ...dn, flattenForm: !dn.flattenForm })), disabled: !canEdit }, "sep" as const] : []),
    { label: "Find fields to fill in", onClick: findFieldsNow, disabled: !canEdit || !!busy },
    { label: "Page numbers, headers and watermarks…", onClick: () => setDialog({ k: "stamps" }), disabled: !canEdit },
    { label: "Combine with other files…", onClick: () => setDialog({ k: "combine" }), disabled: !info },
    { label: "Split into several files…", onClick: () => setDialog({ k: "split" }), disabled: !info || doc.pages.length < 2 },
    { label: "Reduce file size…", onClick: () => setDialog({ k: "optimise" }), disabled: !info },
    { label: canProtect() ? "Save a copy with a password…" : "Save a copy with a password (needs the secure address)…", onClick: () => setDialog({ k: "protect" }), disabled: !info },
    { label: "Page labels…", onClick: () => setDialog({ k: "labels" }), disabled: !canEdit },
    "sep" as const,
    { label: "Turn every page right", onClick: () => act.turn(null, 90), disabled: !canEdit },
    { label: "Print…", onClick: () => run("Getting it ready to print…", printNow) },
    { label: "Download", onClick: () => run("Writing the PDF…", async () => L.current.saver.download(file.meta.name, await current(), "application/pdf")) },
  ], "More");
  const stageClass = PEN_TOOLS.includes(tool) ? "inking" : MARK_TOOLS.includes(tool) ? "marking" : tool !== "select" ? "placing" : "";

  return (
    <div className="pdf-root" ref={root}>
      <OfficeBar file={file} saver={saver}>
        {signOk && canEdit && file.meta.canCreate && !file.demo && <button className={`btn sm pdf-act${tool === "sigbox" ? " on" : ""}`} onClick={() => pickTool(tool === "sigbox" ? "select" : "sigbox")} title="Sign digitally: click or drag on a page where the signature block should go"><ShieldCheck size={12} /><span>Sign digitally</span></button>}
        <button className="btn sm pdf-act" disabled={!!busy || !info} onClick={() => setDialog({ k: "combine" })} title="Combine this PDF with other PDFs and pictures into a new file"><Combine size={12} /><span>Combine</span></button>
        <button className="btn sm pdf-act" disabled={!!busy || !canEdit} onClick={() => exportNamed(`${stemOf(file.meta.name)} (edited).pdf`, histRef.current.now, true)} title="Save what's on screen as a new PDF next to this one"><FileOutput size={12} /><span>Save as a new file</span></button>
        <button className="btn sm pdf-act" disabled={!!busy} onClick={() => run("Getting it ready to print…", printNow)} title="Print (with your changes)"><Printer size={12} /><span>Print</span></button>
        <button className="btn sm pdf-act" disabled={!!busy} onClick={() => run("Writing the PDF…", async () => saver.download(file.meta.name, await current(), "application/pdf"))} title="Download (with your changes)"><Download size={12} /><span>Download</span></button>
      </OfficeBar>
      {readingOn && !file.demo && (
        <div className="dra-row">
          <ReadAloud disabled={changed || redacting || redacts.length > 0} source={(signal) => readPdfPages(loaded.pdf, signal)} />
          {(changed || redacting || redacts.length > 0) && <span className="dra-note">Open the finished PDF to read it aloud after editing or redacting.</span>}
        </div>
      )}
      <OfficeNotices file={file} saver={saver}>
        {locked && <div className="banner of-notice"><Lock size={13} /><span className="grow">{locked}</span></div>}
        {loaded.repaired && <div className="banner of-notice"><Info size={13} /><span className="grow">This PDF's structure is damaged (its table of contents is missing or wrong), so it's shown as read part by part. Saving writes it whole again, which repairs it for every reader.</span></div>}
        {sig.s === "checking" && <div className="banner of-notice"><Loader2 size={13} className="spin" /><span className="grow">This PDF is digitally signed. Checking the signature…</span></div>}
        {sig.s === "unavailable" && <div className="banner of-notice"><ShieldAlert size={13} /><span className="grow">This PDF is digitally signed. {sig.err ? `The signature couldn't be checked (${sig.err}).` : "This install can't check signatures."} Saving changes over it will break the signature.</span></div>}
        {verdict.map((s, i) => {
          // "changed after" is alarming only when what came after isn't a later signature that still checks out
          const resigned = s.changedAfter && verdict.slice(i + 1).some((x) => x.valid && !x.changedAfter), bad = !s.valid || (s.changedAfter && !resigned && !s.validationOnly);
          return (
            <div key={i} className={`banner of-notice${bad ? " alert" : ""}`} role={bad ? "alert" : undefined}>
              {bad ? <ShieldAlert size={13} /> : <ShieldCheck size={13} />}
              <span className="grow">
                <b>Digitally signed by {s.signer?.name || "an unnamed signer"}</b>{s.signer?.email ? ` (${s.signer.email})` : ""}{s.signedAt ? ` on ${new Date(s.signedAt).toLocaleString()}` : ""}{s.mine ? ", with your certificate" : ""}.{" "}
                {!s.valid ? <b>The signature doesn't check out. </b> : resigned ? "Signed again after this. " : s.validationOnly ? "Validation data added after it was signed. " : s.changedAfter ? <b>Changed after it was signed. </b> : s.coversWholeFile ? "Not changed since it was signed. " : "The signed part hasn't changed, but it doesn't cover the whole file. "}
                {s.timestamp ? `Timestamped by ${s.timestamp.by} at ${new Date(s.timestamp.at).toLocaleString()}. ` : ""}{s.reason ? `Reason: ${s.reason}. ` : ""}{s.problem ? s.problem : s.changedAfter ? "What was signed is intact, but something was added to the file later." : s.selfSigned ? "The certificate is self-signed, so other apps show the signer as not verified." : ""}
              </span>
            </div>
          );
        })}
        {detached && <div className="banner of-notice"><Info size={13} /><span className="grow">Your changes are on screen only, so the signed file stays as it is.{rewrites(doc) ? " The new file can't keep its signatures (Flatten, or pages moved, added or deleted): it's an unsigned copy." : ""}</span><button className="btn sm primary" onClick={() => exportNamed(`${stemOf(file.meta.name)} (${rewrites(histRef.current.now) ? "unsigned" : "edited"}).pdf`, histRef.current.now, true, rewrites(histRef.current.now))}>{rewrites(doc) ? "Save as a new, unsigned file" : "Save as a new file"}</button></div>}
        {info?.encrypted && canEdit && <div className="banner of-notice"><Lock size={13} /><span className="grow">This PDF was opened with its password. Once it is changed here it is saved without the password{!isOurs(loaded.producer) ? " (the original, still protected, is kept next to it)" : ""}.</span></div>}
        {info?.xfaOnly && <div className="banner of-notice alert" role="alert"><Info size={13} /><span className="grow">This is a dynamic XFA form (Adobe's own form format) with no regular form fields, so it can't be filled here. Open it in Adobe Acrobat or Reader to fill it in.</span></div>}
        {info?.xfa && !info.xfaOnly && <div className="banner of-notice"><Info size={13} /><span className="grow">This form also carries XFA (Adobe's form format), which is what Acrobat shows. What you fill in is written into it too; if some fields can't be matched to it, the XFA is taken out when this saves, so every reader shows the regular fields.</span></div>}
        {hasForm && (info?.scripted.length ?? 0) > 0 && <div className="banner of-notice"><Info size={13} /><span className="grow">{info!.scripted.length === 1 ? `"${info!.scripted[0]}" is` : `${info!.scripted.length} fields are`} worked out or checked by scripts the OS doesn't run. Totals made with the standard sum, average and formula settings are worked out here; check {info!.scripted.length === 1 ? "that one" : "those"} yourself.</span></div>}
        {hasForm && canEdit && emptyRequired.length > 0 && <div className="banner of-notice"><Info size={13} /><span className="grow">{emptyRequired.length === 1 ? "1 required field is empty" : `${emptyRequired.length} required fields are empty`}: {emptyRequired.slice(0, 4).map((f) => f.tooltip || f.name).join(", ")}{emptyRequired.length > 4 ? "…" : ""}.</span><button className="btn sm" onClick={() => showField(emptyRequired[0].name)}>Show me</button></div>}
        {doc.flattenForm && <div className="banner of-notice"><Info size={13} /><span className="grow">The form will be flattened when this saves: its fields become part of the page and can't be filled again.</span><button className="btn sm" onClick={() => apply((dn) => ({ ...dn, flattenForm: false }))}>Keep it fillable</button></div>}
        {changed && doc.objects.some((o) => o.type !== "mark" && o.type !== "note") && !told && !file.demo && !detached && (
          <div className="banner of-notice"><Info size={13} /><span className="grow">Saved pen strokes, typed text, stamps and pictures become part of the page (highlights and notes stay comments). {file.readOnly ? "This file can't be saved here: use Save as a new file." : !isOurs(loaded.producer) ? "The original is kept next to it." : "Use Save as a new file to keep this one as it was."} While this tab is open you can still move, change or undo them.</span><IconButton label="Dismiss" onClick={() => setTold(true)} icon={<X size={13} />} /></div>
        )}
      </OfficeNotices>

      <div className="pdf-bar" role="toolbar" aria-label="PDF tools" onKeyDown={toolbarKeysTo(() => root.current?.querySelector<HTMLElement>(".pdf-scroll")?.focus())}>
        <ViewControls st={st} count={doc.pages.length} rail={rail} onRail={() => { setRail(!rail); if (phone) setSigning(null); }} />
        <span className="pdf-sep" />
        {TOOLS.map((t) => <span key={t.id} className="pdf-tool">{t.gap && <span className="pdf-sep" />}<IconButton label={t.tip.split(":")[0]} disabled={!canEdit} onClick={() => pickTool(t.id)} title={t.tip} pressed={tool === t.id} icon={<t.icon size={15} />} /></span>)}
        <label className={`icon-btn${canEdit ? "" : " disabled"}`} title="Place a picture" aria-label="Place a picture"><ImagePlus size={15} /><input type="file" accept="image/*" hidden disabled={!canEdit} onChange={(e) => { void pickImage(e.target.files?.[0]); e.target.value = ""; }} /></label>
        <IconButton label="Sign" disabled={!canEdit} onClick={() => { setSigning(signing ? null : { into: null }); if (phone) setRail(false); }} title="Sign: draw, type or upload a signature, or place a saved one" pressed={!!signing} icon={<Signature size={15} />} />
        <IconButton label="Bookmarks" disabled={!info} onClick={() => { setMarking(!marking); if (!marking) { setCommenting(false); setHelping(false); setSigning(null); setRedacting(false); } }} title="Bookmarks: follow, add and edit them" pressed={marking} icon={<BookmarkIcon size={15} />} />
        <IconButton label="Helper" disabled={!info} onClick={() => { setHelping(!helping); if (!helping) { setCommenting(false); setMarking(false); setSigning(null); if (phone) setRail(false); } }} title="Helper: ask about this PDF, summarise it, explain a page, say what its form asks for, fill it from what you tell it, or find what to redact (shown first, nothing done on its own)" pressed={helping} icon={<Sparkles size={15} />} />
        <IconButton label="Comments" disabled={!info} onClick={() => { setCommenting(!commenting); if (!commenting) { setHelping(false); setSigning(null); setRedacting(false); if (phone) setRail(false); } }} title="Comments: read, reply and add notes" pressed={commenting} icon={<MessageSquare size={15} />} />
        <IconButton label="Redact" disabled={!canEdit} onClick={() => { const on = !redacting; setRedacting(on); setTool(on ? "redact" : "select"); if (on) { setSigning(null); if (phone) setRail(false); } }} title="Redact: take text, pictures and shapes out for good, in a new copy" pressed={redacting} icon={<EyeOff size={15} />} />
        <span className="pdf-sep" />
        <IconButton label="Undo" disabled={!hist.past.length} onClick={() => step(undo)} keys="⌘Z" icon={<Undo2 size={15} />} />
        <IconButton label="Redo" disabled={!hist.future.length} onClick={() => step(redo)} keys="⌘⇧Z" icon={<Redo2 size={15} />} />
        <IconButton label="More" onClick={more} icon={<Ellipsis size={15} />} />
        {busy && <span className="pdf-busy mono dim" role="status"><Loader2 size={12} className="spin" /> {busy}</span>}
        {!info && !locked && <span className="pdf-busy mono dim" role="status"><Loader2 size={12} className="spin" /> Getting ready to edit…</span>}
      </div>
      <FindBar st={st} />
      <Options form={hasForm ? { highlight: !plainFields, setHighlight: highlight } : null} tool={tool} style={style} setStyle={setStyle} finger={finger} setFinger={setFinger} penSeen={pen.current.penSeen} sel={selObj} canEdit={canEdit}
        onFind={busy ? undefined : findFieldsNow} onChange={(o) => apply((dn) => setObj(dn, o), `style:${o.id}`)} onDelete={() => { if (selObj) { apply((dn) => dropObj(dn, [selObj.id])); setSelected(null); } }} onEdit={() => selObj?.type === "text" && setEditing({ o: selObj, isNew: false })} />

      {found && <FoundBar list={found} pages={doc.pages.length} busy={!!busy} onMake={makeFillable} onClear={() => setFound(null)} />}
      <div className="pdf-main">
        {rail && <Rail pages={doc.pages} docs={docs} current={st.current} viewRot={st.viewRot} picked={picked} onPick={setPicked} onJump={st.jump} act={canEdit ? act : null} sheet={phone} onClose={() => setRail(false)} label={labelOf} />}
        <Stage st={st} pages={doc.pages} docs={docs} by={by} edit={edit} onDown={onDown} className={`${stageClass}${plainFields ? " plain-fields" : ""}`} redacts={redactBy} stamps={stampsShown} found={foundShown} />
        {marking && <BookmarksPanel marks={doc.outline ?? info?.outline ?? []} pages={doc.pages} current={st.current} labels={doc.labels ?? info?.labels ?? null} onJump={st.jump} onChange={(l) => apply((dn) => ({ ...dn, outline: l }), "outline")} onClose={() => setMarking(false)} />}
        {(commenting || helping) && (
          // the side column: Helper and Comments, as Documents has them
          <aside className="pdf-side pdf-sign pdf-tabbed" aria-label={helping ? "Helper" : "Comments"}>
            <PanelHead tabs={{ label: "Side panel", value: helping ? "helper" : "comments", onChange: (t) => { setHelping(t === "helper"); setCommenting(t === "comments"); },
              items: [{ id: "helper", label: <><Sparkles size={12} aria-hidden /> Helper</> }, { id: "comments", label: <>Comments <span className="mono dim">{commentCount}</span></> }] }}
              onClose={() => { setHelping(false); setCommenting(false); setNoteFocus(null); }} closeLabel="Close the panel" />
            <div className="pdf-side-body pdf-helper-body" hidden={!helping}>
              <PdfHelper name={file.meta.name} loc={file.meta.loc} shown={helping} canEdit={canEdit} signed={signedFile} hasForm={hasForm} current={st.current}
                readPages={readPages} describe={describeFields} preview={previewFill} base={helperBase} applyFill={applyFill} markForReview={markForReview} onError={(m) => toast(d, m, true)} />
            </div>
            {commenting && <CommentsPanel bare comments={info?.comments ?? []} dropped={doc.dropAnnots} notes={doc.objects.filter((o): o is NoteObj => o.type === "note")} marks={doc.objects.filter((o): o is Mark => o.type === "mark")} pages={doc.pages} focus={noteFocus}
              onJump={st.jump} onAddNote={() => pickTool("note")} onReply={replyTo} onEdit={(id, text) => apply((dn) => { const o = dn.objects.find((x) => x.id === id); return o?.type === "note" ? setObj(dn, { ...o, text }) : dn; }, `note:${id}`)}
              onRemoveNew={removeOwn} onRemoveOld={(key) => apply((dn) => ({ ...dn, dropAnnots: [...dn.dropAnnots, key] }))} onClose={() => { setCommenting(false); setNoteFocus(null); }} />}
          </aside>
        )}
        {redacting && <RedactPanel marks={redacts} pages={doc.pages} busy={busy} onFind={findRedact} onRemove={(id) => setRedacts((l) => l.filter((r) => r.id !== id))} onClear={() => { setRedacts([]); setTerms([]); setTermsInside(false); }} onApply={applyRedact} onClose={() => { setRedacting(false); if (tool === "redact") setTool("select"); }} />}
        {signing && <SignPanel target={!!signing.into} printedName={style.printedName} onPlace={placeSignature} onClose={() => setSigning(null)} />}
      </div>

      {selBar && canEdit && tool === "select" && (
        <div className="pdf-selbar" style={{ left: selBar.x, top: selBar.y }} onPointerDown={(e) => e.preventDefault()} role="toolbar" aria-label="Mark the selected text">
          <Button size="sm" icon={<Highlighter size={12} />} onClick={() => markSelection("highlight")}>Highlight</Button>
          <IconButton label="Underline" onClick={() => markSelection("underline")} icon={<Underline size={14} />} />
          <IconButton label="Strike through" onClick={() => markSelection("strike")} icon={<Strikethrough size={14} />} />
        </div>
      )}
      {dialog?.k === "insert" && <InsertDialog name={dialog.name} count={dialog.count} pageCount={doc.pages.length} at={dialog.at} onClose={() => setDialog(null)} onInsert={(which, where) => { const add = refsFrom(dialog.key, which); apply((dn) => insertPages(dn, where, add)); noteInsert(insertPages(L.current.doc, where, add)); setDialog(null); setTimeout(() => st.jump(where), 60); }} />}
      {dialog?.k === "line" && <EditLineDialog line={dialog.line} start={dialog.edit?.text ?? dialog.line.text} onClose={() => setDialog(null)}
        check={(text) => { const src = bytesOf(dialog.page); return src ? runOps("canReuse", src.bytes, dialog.page.index, dialog.line, text, src.password) : Promise.resolve(false); }}
        onSave={(text, reuse) => saveLine(dialog.page, dialog.line, dialog.edit, text, reuse)} />}
      {dialog?.k === "labels" && <LabelsDialog ranges={doc.labels ?? info?.labels ?? []} count={doc.pages.length} onChange={(r) => apply((dn) => ({ ...dn, labels: r }), "labels")} onClose={() => setDialog(null)} />}
      {dialog?.k === "protect" && <ProtectDialog name={file.meta.name} where={file.demo ? "your downloads" : file.meta.canCreate ? file.meta.where : "your downloads (this folder is read-only)"} signed={signedFile} current={onScreen} saver={saver} onUnsigned={() => void exportNamed(`${stemOf(file.meta.name)} (unsigned).pdf`, histRef.current.now, true, true)} toast={(m, bad) => toast(d, m, bad)} onClose={() => setDialog(null)} />}
      {dialog?.k === "optimise" && <OptimiseDialog name={file.meta.name} where={file.demo ? "your downloads" : file.meta.canCreate ? file.meta.where : "your downloads (this folder is read-only)"} current={onScreen} saver={saver} toast={(m, bad) => toast(d, m, bad)} onClose={() => setDialog(null)} />}
      {dialog?.k === "stamps" && <StampsDialog stamps={doc.stamps} count={doc.pages.length} onChange={(list) => apply((dn) => ({ ...dn, stamps: list }), "stamps")} onPicture={stampPicture} onClose={() => setDialog(null)} />}
      {dialog?.k === "redacted" && <RedactedDialog name={dialog.name} where={dialog.where} lines={dialog.lines} onOpen={dialog.loc ? () => openOffice(d, dialog.loc!, dialog.name) : null} onClose={() => setDialog(null)} />}
      {dialog?.k === "pick" && <PickFiles folder={file.demo ? null : file.meta.folder} pictures={false} many={dialog.mode === "merge"} title={dialog.mode === "merge" ? "Add whole PDFs at the end" : "Pages from another PDF"} onPick={(f) => void fromPicker(dialog.mode, dialog.at, f)} onClose={() => setDialog((x) => (x?.k === "pick" ? null : x))} />}
      {dialog?.k === "combine" && <CombineDialog name={file.meta.name} folder={file.demo ? null : file.meta.folder} where={file.demo ? "your downloads" : file.meta.canCreate ? file.meta.where : "your downloads (this folder is read-only)"} pageCount={doc.pages.length} current={onScreen} saver={saver} toast={(m, bad) => toast(d, m, bad)} onClose={() => setDialog(null)} />}
      {dialog?.k === "split" && <SplitDialog name={file.meta.name} where={file.demo ? "your downloads" : file.meta.canCreate ? file.meta.where : "your downloads (this folder is read-only)"} count={doc.pages.length} current={onScreen} saver={saver} toast={(m, bad) => toast(d, m, bad)} onClose={() => setDialog(null)} />}
      {dialog?.k === "digital" && <SignDigitalDialog newName={signedName} where={file.meta.where} already={already} onClose={() => setDialog(null)} onSign={(c) => signDigitally(dialog.block, c)} />}
      {dialog?.k === "unsigned" && (
        <Dialog title="Not Done to a Signed PDF" icon={<ShieldAlert size={14} aria-hidden />} onClose={() => setDialog(null)} bodyClassName="pdf-form"
          footer={<>
            <Button kind="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button kind="primary" onClick={() => { setDialog(null); void exportNamed(`${stemOf(file.meta.name)} (unsigned).pdf`, histRef.current.now, true, true); }}>Make an unsigned copy</Button>
          </>}>
          <p>{dialog.why === "flatten" ? "Flattening the form would take this PDF's signatures out" : "Moving, adding or deleting pages would break this PDF's signatures"}, so it isn't done to this file. A signed PDF is saved only by adding changes after its signatures.</p><p className="dim">You can make an unsigned copy of it, as it is on screen now, and do it there. This file and its signatures stay as they are.</p>
        </Dialog>
      )}
      {dialog?.k === "signed" && (
        <Dialog title="This PDF Is Digitally Signed" icon={<ShieldAlert size={14} aria-hidden />} onClose={() => setDialog(null)} bodyClassName="pdf-form"
          footer={<>
            <Button onClick={() => { gate.current = "open"; const { fn, tag } = dialog; setDialog(null); apply(fn, tag); }}>Change this file anyway</Button>
            <Button kind="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button kind="primary" onClick={() => { gate.current = "open"; loose.current = true; setDetached(true); const { fn, tag } = dialog; setDialog(null); apply(fn, tag); }}>Keep it, save a new file later</Button>
          </>}>
          <p>Changes are saved after the signature, the way Acrobat saves a signed form: the signature still holds for what was signed, and anyone checking it is told the file was changed after it was signed. Moving, adding or deleting pages, or flattening the form, can't be saved that way: those are done in an unsigned copy.</p><p className="dim">You can keep the signed file as it is and save your changes as a new file instead.</p>
        </Dialog>
      )}
    </div>
  );
}

// ── The options row under the toolbar: what the current tool (or the selected object) can be set to ──
const Swatches = ({ list, value, onPick, label }: { list: string[]; value: string; onPick: (c: string) => void; label: string }) => (
  <span className="pdf-swatches" role="group" aria-label={label}>
    {list.map((c) => <button key={c} className={`pdf-swatch${value.toLowerCase() === c ? " on" : ""}`} style={{ "--swatch": c } as CSSProperties} onClick={() => onPick(c)} aria-label={`${label} ${c}`} aria-pressed={value.toLowerCase() === c} />)}
    <label className="pdf-swatch any" title="Another colour"><input type="color" value={value} onChange={(e) => onPick(e.target.value)} aria-label={`${label}: another colour`} /></label>
  </span>
);
const Sizes = ({ list, value, onPick }: { list: number[]; value: number; onPick: (n: number) => void }) => <Seg label="Width" value={String(value)} onChange={(v) => onPick(Number(v))} options={list.map((n) => ({ id: String(n), label: n }))} />;

function Options({ form, tool, style, setStyle, finger, setFinger, penSeen, sel, canEdit, onFind, onChange, onDelete, onEdit }: { form: { highlight: boolean; setHighlight: (on: boolean) => void } | null; tool: Tool; style: Style; setStyle: (p: Partial<Style>) => void; finger: boolean; setFinger: (v: boolean) => void; penSeen: boolean; sel: Obj | null; canEdit: boolean; onFind?: () => void; onChange: (o: Obj) => void; onDelete: () => void; onEdit: () => void }) {
  if (!canEdit) return null;
  // (Find fields: on the fill tools' bar)
  const findBtn = <button className="btn sm" disabled={!onFind} onClick={onFind} title="Find fields: show where this PDF asks to be filled in (lines, boxes, check squares, rows of boxes), to click and type in, or to make a fillable copy"><ScanSearch size={12} /> Find fields</button>;
  const fingerToggle = <button className={`btn sm${finger ? " on" : ""}`} onClick={() => setFinger(!finger)} aria-pressed={finger} title={finger ? "Fingers draw. Turn off so a finger scrolls and only a pen draws." : "Fingers scroll and zoom; a pen draws. Turn on to draw with a finger."}><Hand size={12} /> Draw with finger</button>;
  const textSet = (t: { font: FontName; size: number; color: string }, set: (p: { font?: FontName; size?: number; color?: string }) => void) => (
    <>
      <select className="select sm" value={t.font} onChange={(e) => set({ font: e.target.value as FontName })} aria-label="Font"><option>Helvetica</option><option>Times</option><option>Courier</option></select>
      <input className="input sm pdf-num" type="number" min={4} max={144} step={1} value={Math.round(t.size * 10) / 10} onChange={(e) => { const n = +e.target.value; if (n >= 4 && n <= 144) set({ size: n }); }} aria-label="Text size" title="Text size (points)" />
      <Swatches list={INK} value={t.color} onPick={(color) => set({ color })} label="Text colour" />
    </>
  );
  let body: ReactNode = null;
  if (tool === "select" && sel) {
    body = (
      <>
        <span className="label">{sel.type === "text" ? (sel.comb ? "Boxed text" : "Text") : sel.type === "image" ? (sel.sig ? "Signature" : "Picture") : sel.type === "ink" ? (sel.tool === "pen" ? "Pen stroke" : "Highlighter stroke") : sel.type === "mark" ? (sel.kind === "highlight" ? "Highlight" : sel.kind === "underline" ? "Underline" : "Strike") : sel.type === "note" ? "Note" : sel.type === "textedit" ? "Changed line" : "Stamp"}</span>
        {sel.type === "text" && textSet(sel, (p) => onChange(withText(sel, p)))}
        {sel.type === "text" && (
          <>
            <button className={`btn sm${sel.comb ? " on" : ""}`} aria-pressed={!!sel.comb} onClick={() => onChange(sel.comb ? withText({ ...sel, comb: undefined, w: undefined }, {}) : withText({ ...sel, comb: style.combCells, w: Math.max(measureText(sel), style.combCells * sel.size * 1.5), text: sel.text.replace(/\n/g, " ") }, {}))} title="One character per box, spread evenly across the width"><Columns4 size={12} /> Boxes</button>
            {sel.comb && <label className="pdf-inline">Boxes <input className="input sm pdf-num" type="number" min={1} max={60} value={sel.comb} onChange={(e) => { const n = Math.round(+e.target.value); if (n >= 1 && n <= 60) { setStyle({ combCells: n }); onChange({ ...sel, comb: n }); } }} aria-label="Number of boxes" /></label>}
            <button className="btn sm" onClick={onEdit}><Type size={12} /> Edit text</button>
            {!canEncode(sel.text) && <span className="dim pdf-hint">Some of these letters aren't in the PDF's standard fonts, so this text is saved as a picture of itself: it looks the same but can't be selected or searched.</span>}
          </>
        )}
        {(sel.type === "ink" || sel.type === "mark" || sel.type === "stamp") && <Swatches list={sel.type === "stamp" || (sel.type === "ink" && sel.tool === "pen") || (sel.type === "mark" && sel.kind !== "highlight") ? INK : GLOW} value={sel.color} onPick={(color) => onChange({ ...sel, color })} label="Colour" />}
        <span className="grow" />
        <button className="btn sm" onClick={onDelete} title="Delete (⌫)"><Trash2 size={12} /> Delete</button>
      </>
    );
  } else if (tool === "pen") body = <><span className="label">Pen</span><Swatches list={INK} value={style.penColor} onPick={(penColor) => setStyle({ penColor })} label="Pen colour" /><Sizes list={[1.5, 3, 5, 8]} value={style.penSize} onPick={(penSize) => setStyle({ penSize })} />{fingerToggle}<span className="dim pdf-hint">{penSeen ? "The pen's eraser end erases. A double-tap on an Apple Pencil can't be read by a web page: use the Eraser tool." : "A stylus draws thicker the harder you press."}</span></>;
  else if (tool === "marker") body = <><span className="label">Highlighter</span><Swatches list={GLOW} value={style.markerColor} onPick={(markerColor) => setStyle({ markerColor })} label="Highlighter colour" /><Sizes list={[8, 14, 22]} value={style.markerSize} onPick={(markerSize) => setStyle({ markerSize })} />{fingerToggle}</>;
  else if (tool === "eraser") body = <><span className="label">Eraser</span><span className="dim pdf-hint">Drag over a pen or highlighter stroke to remove the whole stroke. A pen's eraser end does the same; a double-tap on an Apple Pencil can't be read by a web page.</span>{fingerToggle}</>;
  else if (tool === "highlight") body = <><span className="label">Highlight</span><Swatches list={GLOW} value={style.markColor} onPick={(markColor) => setStyle({ markColor })} label="Highlight colour" /><span className="dim pdf-hint">Select text to highlight it. On a scanned page, drag a box.</span></>;
  else if (tool === "underline" || tool === "strike") body = <><span className="label">{tool === "underline" ? "Underline" : "Strike through"}</span><Swatches list={INK} value={style.lineColor} onPick={(lineColor) => setStyle({ lineColor })} label="Line colour" /><span className="dim pdf-hint">Select text. On a scanned page, drag a box.</span></>;
  else if (tool === "text" || tool === "date" || tool === "name" || tool === "comb") {
    body = (
      <>
        <span className="label">{tool === "text" ? "Type" : tool === "date" ? "Date" : tool === "name" ? "Printed name" : "Boxed text"}</span>
        {textSet({ font: style.font, size: style.textSize, color: style.textColor }, (p) => setStyle({ ...(p.font ? { font: p.font } : {}), ...(p.size ? { textSize: p.size } : {}), ...(p.color ? { textColor: p.color } : {}) }))}
        {tool === "date" && <select className="select sm" value={style.dateFormat} onChange={(e) => setStyle({ dateFormat: e.target.value })} aria-label="Date format">{DATE_FORMATS.map((f) => <option key={f} value={f}>{formatDate(new Date(), f)}</option>)}</select>}
        {tool === "name" && <input className="input sm" value={style.printedName} onChange={(e) => setStyle({ printedName: e.target.value })} placeholder="Your name, printed" aria-label="Printed name" maxLength={80} />}
        {tool === "comb" && <label className="pdf-inline">Boxes <input className="input sm pdf-num" type="number" min={1} max={60} value={style.combCells} onChange={(e) => { const n = Math.round(+e.target.value); if (n >= 1 && n <= 60) setStyle({ combCells: n }); }} aria-label="Number of boxes" /></label>}
        <span className="dim pdf-hint">{tool === "comb" ? "Drag across the row of boxes, then type." : tool === "text" ? "Click on the page and type. Enter starts a new line." : "Click where it goes."}</span>
        <span className="grow" />{findBtn}
      </>
    );
  } else if (tool === "check" || tool === "cross" || tool === "dot" || tool === "line") body = <><span className="label">Stamp</span><Swatches list={INK} value={style.textColor} onPick={(textColor) => setStyle({ textColor })} label="Stamp colour" /><span className="dim pdf-hint">Click where it goes. Switch to Select to move or resize it.</span><span className="grow" />{findBtn}</>;
  else if (tool === "edittext") body = <><span className="label">Edit text</span><span className="dim pdf-hint">Click a line of the page's own words to change it.<span className="help">It keeps its font when the file has that font with these letters. Otherwise it's retyped in the closest standard font, and the box says which.</span></span></>;
  else if (tool === "note") body = <><span className="label">Note</span><span className="dim pdf-hint">Click on the page where the comment belongs, then type it in the Comments panel.</span></>;
  else if (tool === "redact") body = <><span className="label">Redact</span><span className="dim pdf-hint">Select text, or drag a box over anything on the page. Nothing is removed until you apply, and then only in a new copy.</span></>;
  else if (tool === "sigbox") body = <><span className="label">Sign digitally</span><span className="dim pdf-hint">Click, or drag a box, where the signature block should go.</span></>;
  else if (tool === "select") body = <><span className="label">Select<span className="help">{form ? "Tab moves to the next field, Space ticks a box. " : ""}Click something you added to move, resize or change it. Select text on the page to highlight it.</span></span>{form && <button className={`btn sm${form.highlight ? " on" : ""}`} aria-pressed={form.highlight} onClick={() => form.setHighlight(!form.highlight)} title="Show the form's fields shaded, the way Acrobat's Highlight Fields does">Highlight fields</button>}</>;
  return <div className="pdf-opts">{body}</div>;
}
