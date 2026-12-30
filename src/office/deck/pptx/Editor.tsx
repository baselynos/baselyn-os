// The PowerPoint editor: a .pptx opened as itself. The slides are drawn from the file (model.ts + Render.tsx), edited in
// place (Stage.tsx: select, move, resize, rotate, type), and saved by patching the original package (pkg.ts + edit.ts):
// only the slides and parts that changed are rewritten, so masters, themes, media, charts, SmartArt, animations,
// transitions and comments go back exactly as PowerPoint wrote them. A file the OS didn't write keeps its untouched
// original beside it on the first save (file.tsx).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AArrowDown, AArrowUp, CaseSensitive, Link2, Strikethrough, NotebookText, Pause, Play, RotateCcw, ChevronUp, Rows3, Search, Shrink, WholeWord, AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical, ArrowDown, ArrowUp, Baseline, Bold, ChevronDown,
  Copy, Download, Eye, EyeOff, Image as ImageIcon, Italic, Layers, LayoutTemplate, List, ListIndentDecrease, ListIndentIncrease, ListOrdered, Loader2, MessageSquare, MonitorPlay, PaintBucket, Plus, Redo2, Shapes, Square,
  Sparkles, Table, BarChart3, TextAlignCenter, TextAlignEnd, TextAlignJustify, TextAlignStart, Trash2, TriangleAlert, Type, Underline, Undo2, X as Close,
} from "lucide-react";
import { toast, useStore } from "../../../lib/store";
import { copyText, Empty, IconButton, Menu, SplitButton } from "../../../components/ui";
import { promptBox } from "../../../components/Dialog";
import { toolbarKeysTo } from "../../keys";
import { PanelHead } from "../../panel";
import { closeMenu, openMenuAt, openMenuFrom, type MenuItem } from "../../../components/ContextMenu";
import { OS_AUTHOR, isOsAuthor, stemOf } from "../../../lib/office";
import type { EditorProps } from "../../Tab";
import { OfficeBar, OfficeNotices, useSaveKey, useSaver } from "../../file";
import { toPicture } from "../../images";
import { LibraryPicker } from "../../LibraryPicker";
import { IMAGE_CT, bytesOf, openPkg, slideRefs, xmlOf, type Pkg } from "./pkg";
import { STALE, cellNow, holdCell, slideNow, stale, type CellHeld, type Stamp } from "./pending";
import { checkedSave } from "./check";
import { deckInfo, notesText, slideModel, textHeight, type Shape, type SlideModel } from "./model";
import * as E from "./edit";
import { PPR_ORDER, RPR_ORDER, clearFormatting, colorEl, parasFromText, formatParas, formatRuns, setAttr, setBullet, setFill, setFont, wordAt, type EPara, type Range } from "./text";
import { SlideView, type MediaUrl } from "./Render";
import { Stage, activeEditor, canCrop, caretAt, editorRange, findDeep, findShape, keepRange, readEditor, type Fit, type StageApi, type TextTarget } from "./Stage";
import { at, deep as deepAll, el, first, put, textIn } from "./xml";
import { hiddenAfter, slideAnim } from "./anim";
import * as C from "./comments";
import { CommentsPanel, type Draft } from "./CommentPanel";
import { HelperPanel } from "./HelperPanel";
import { ChartPanel, CHART_KINDS, type ChartChange } from "./ChartPanel";
import type { ChartInfo, ChartKind, Stack } from "./chart-edit";
import { OWNER } from "../../../lib/instance";
import { Palette } from "./Palette";
import * as F from "./find";
import { SlideReadAloud } from "./SlideReadAloud";
import "../deck.css";
// the chart edits carry the spreadsheet engine (the embedded workbook is patched with it): loaded when a chart is
// first opened or put in, never with the editor
const chartEdits = () => import("./chart-edit");
const isChartShape = (s: Shape | undefined) => s?.kind === "frame" && s.what === "chart" && !!s.chart;

const MIME: Record<string, string> = { ...IMAGE_CT, mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", aac: "audio/aac" };
/** Blob URLs for a package's media, made once per picture and let go when the editor closes. The function itself never
 *  changes (it reads the latest package), so a slide whose model didn't change isn't drawn again. */
function useMedia(pkg: Pkg): MediaUrl {
  const urls = useRef(new Map<Uint8Array, string>());
  const cur = useRef(pkg);
  cur.current = pkg;
  // let go of them when the editor really closes: a cleanup that's followed at once by the same effect again (React's
  // development check mounts twice) keeps them, or every picture drawn so far would point at a revoked URL
  const gone = useRef(0);
  useEffect(() => { clearTimeout(gone.current); return () => { gone.current = window.setTimeout(() => { for (const u of urls.current.values()) URL.revokeObjectURL(u); urls.current.clear(); }, 0); }; }, []);
  return useCallback((part: string) => {
    const b = bytesOf(cur.current, part);
    if (!b) return null;
    let u = urls.current.get(b);
    if (!u) { u = URL.createObjectURL(new Blob([b as BlobPart], { type: MIME[part.split(".").pop()!.toLowerCase()] ?? "application/octet-stream" })); urls.current.set(b, u); }
    return u;
  }, []);
}
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export default function PptxEditor({ file, readOnly }: EditorProps) {
  const opened = useMemo(() => { try { return { pkg: openPkg(file.bytes) }; } catch (e: any) { return { error: e?.message ?? String(e) }; } }, [file]);
  // to edit, every shape on a slide has an id of its own (edit.ts uniqueIds): the editor finds shapes by id
  const start = useMemo(() => ("pkg" in opened && opened.pkg ? E.uniqueIds(opened.pkg) : null), [opened]);
  if ("error" in opened) return <Empty title="Couldn't read this presentation">{opened.error}</Empty>;
  if (!deckInfo(opened.pkg).slides.length && readOnly) return <Empty title="No slides">This presentation has no slides.</Empty>;
  return readOnly || !start ? <Preview pkg={opened.pkg} /> : <Editor file={file} start={start} />;
}

// a preview: every slide, one under the other
function Preview({ pkg }: { pkg: Pkg }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const media = useMedia(pkg);
  const info = deckInfo(pkg);
  return (
    <div className="pptx-preview">
      {w > 16 && <SlideReadAloud root={ref} slides={info.slides} />}
      <div className="deck-preview" ref={ref}>
        {w > 0 && info.slides.map((s, i) => (
          <div key={s.part} className={`pptx-preview-slide ${s.hidden ? "hidden" : ""}`}>
            <SlideView model={slideModel(pkg, i)} width={Math.min(w - 16, 1100)} media={media} readSlide />
            {s.hidden && <span className="mono dim small">Slide {i + 1} is hidden in the slide show</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

type Hist = { past: Pkg[]; future: Pkg[]; tag: string; at: number };
// what a waiting operation is for: a slide, and shapes on it by id (a key is only a place, and places move), and the
// deck it was made on (gen: the editor's count of changes; pending.ts)
type Target = { part: string; ids: string[]; gen: number };
const SHAPES: { prst: string; name: string }[] = [
  { prst: "rect", name: "Rectangle" }, { prst: "roundRect", name: "Rounded rectangle" }, { prst: "ellipse", name: "Oval" }, { prst: "triangle", name: "Triangle" },
  { prst: "rightArrow", name: "Arrow (block)" }, { prst: "chevron", name: "Chevron" }, { prst: "diamond", name: "Diamond" }, { prst: "hexagon", name: "Hexagon" },
  { prst: "star5", name: "Star" }, { prst: "wedgeRectCallout", name: "Speech bubble" },
];
const FONTS = ["Aptos", "Aptos Display", "Calibri", "Calibri Light", "Arial", "Helvetica Neue", "Georgia", "Times New Roman", "Verdana", "Trebuchet MS", "Courier New", "Barlow", "Big Shoulders Display"];
const SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 88, 96];
// mousedown is swallowed so a toolbar click never takes the caret out of the text being edited
const keep = (e: React.MouseEvent) => e.preventDefault();
// `keys`: its shortcut, in the tooltip and aria-keyshortcuts (never in its name: "Bold", not "Bold (⌘B)"); `menu`: it
// opens a list (aria-haspopup)
// a toolbar button that opens one of the editor's menus (Insert ▾): the shared Menu, with its arrow; `wrap` is the
// editor's stamp (each item acts only on the deck the menu opened on)
const M = ({ title, menu, icon, items, wrap, disabled }: { title: string; menu: string; icon: React.ReactNode; items: () => MenuItem[]; wrap: (items: MenuItem[]) => MenuItem[]; disabled?: boolean }) => (
  <Menu caret label={title} title={menu} disabled={disabled} onMouseDown={keep} icon={icon} items={() => wrap(items())} />
);
const B = ({ on, title, keys, menu, onClick, children, disabled }: { on?: boolean; title: string; keys?: string; menu?: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; children: React.ReactNode; disabled?: boolean }) => (
  <IconButton label={title} keys={keys} pressed={on} disabled={disabled} aria-haspopup={menu ? "menu" : undefined} onMouseDown={keep} onClick={onClick} icon={children} />
);
let clipboard: E.Clip | null = null;
// which copy of shapes the system clipboard carries now (so a paste knows ours from something copied elsewhere since)
let clipMark = "";
const CLIP_TYPE = "application/x-bwos-pptx-shapes";
const clipText = (c: E.Clip) => c.els.flatMap((e) => deepAll(e, "a:p").map((p) => deepAll(p, "a:t").map(textIn).join(""))).filter(Boolean).join("\n");

function Editor({ file, start }: { file: EditorProps["file"]; start: Pkg }) {
  const { d } = useStore();
  const [pkg, setPkgState] = useState(start);
  const latest = useRef(start);
  const hist = useRef<Hist>({ past: [], future: [], tag: "", at: 0 });
  const [cur, setCur] = useState(0);
  const [sel, setSel] = useState<string[]>([]);
  // the text being typed, as last started (its shape's id is what counts: see `text` and `textNow` below)
  const [textAt, setTextAt] = useState<TextTarget | null>(null);
  const textRef = useRef<TextTarget | null>(null);
  const setText = (t: TextTarget | null) => { textRef.current = t; setTextAt(t); };
  const [editParas, setEditParas] = useState<EPara[] | null>(null);
  const [textVersion, setTextVersion] = useState(0);
  const [presenting, setPresenting] = useState<number | null>(null);
  const [presenter, setPresenter] = useState<Window | null>(null);
  // Every operation that waits (a picture from the file picker, a crop, a colour from the palette, a drag) holds its
  // target as its slide and its shape's id (Target): cleared when it's cancelled, and checked again when it fires; a
  // target that isn't on the slide on screen, or isn't there any more, means nothing happens, and a line says so.
  const [cropping, setCroppingState] = useState<Target | null>(null); // the picture being cropped
  const croppingRef = useRef<Target | null>(null);
  const setCropping = (t: Target | null) => { croppingRef.current = t; setCroppingState(t); };
  const [busy, setBusy] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const [warned, setWarned] = useState(true);
  // the column beside the slide: the helper or the comments, or nothing
  const [side, setSide] = useState<null | "helper" | "comments">(null);
  const showComments = side === "comments";
  const setShowComments = (v: boolean | ((on: boolean) => boolean)) => setSide((s) => ((typeof v === "function" ? v(s === "comments") : v) ? "comments" : s === "comments" ? null : s));
  const [draft, setDraft] = useState<Draft | null>(null); // a new comment being written: its slide and shape, held by id
  const [zoom, setZoom] = useState<"fit" | number>("fit"); // 1 = 100%: a point of the slide is 4/3 of a CSS pixel, as on paper
  const [stageRef, stageW] = useWidth<HTMLDivElement>();
  const imgInput = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null); // takes the keyboard after a click on the slide (Delete, arrows, ⌘C…)
  const media = useMedia(pkg);
  const stem = stemOf(file.meta.name);

  const ours = useMemo(() => isOsAuthor(textIn(first(xmlOf(start, "docProps/core.xml"), "dc:creator")).trim()), [start]);
  // the save is checked first (check.ts): a deck an edit left broken is refused with the reason, and nothing is written
  const serialize = useCallback(() => checkedSave(E.stamp(latest.current, OS_AUTHOR)), []);
  // a deck heavy with pictures and video goes back to disk whole on every save: give typing a longer pause first
  const saver = useSaver(file, serialize, { imported: !ours, delay: file.bytes.length > 20 * 1024 * 1024 ? 6000 : 1500 });
  useSaveKey(saver);

  const info = useMemo(() => deckInfo(pkg), [pkg]);
  const slide = info.slides[Math.min(cur, info.slides.length - 1)];
  const part = slide?.part ?? "";
  const model = useMemo(() => (slide ? slideModel(pkg, Math.min(cur, info.slides.length - 1), true) : null), [pkg, cur, slide]);
  const unknown = useMemo(() => countUnknown(pkg), [start]);
  const comments = useMemo(() => (part ? C.slideComments(pkg, part) : []), [pkg, part]);
  // the shapes on this slide by id (their names, for "On Title 1"), and the ids of the shapes selected
  const shapeNames = useMemo(() => { const out = new Map<string, string>(); const walk = (xs: Shape[]) => { for (const s of xs) { if (s.layer !== 2) continue; if (s.id) out.set(s.id, s.name); if (s.kind === "grp") walk(s.kids); } }; walk(model?.shapes ?? []); return out; }, [model]);
  const pickedIds = useMemo(() => { const x = part ? xmlOf(pkg, part) : undefined; return x ? sel.map((k) => E.idOfKey(x, k)).filter((id): id is string => !!id) : []; }, [sel, pkg, part]);
  // the text being typed, found by its shape's id in the deck as drawn (a place in the tree moves when shapes are
  // reordered, added, grouped or deleted; an id doesn't); null once its shape is gone
  const text = useMemo(() => (textAt ? E.retarget(pkg, part, textAt) : null), [pkg, part, textAt]);
  // the picture being cropped, where it is on the slide as drawn; gone (or on another slide), the crop ends
  const croppingKey = useMemo(() => { const x = cropping && cropping.part === part ? xmlOf(pkg, part) : undefined; return x && cropping!.ids[0] ? E.keyOfId(x, cropping!.ids[0]) : null; }, [cropping, pkg, part]);
  const partRef = useRef(part), curRef = useRef(cur);
  partRef.current = part; curRef.current = cur;
  /** The text being typed in the deck as it is this moment: a handler (or a deferred call) can run before the editor
   *  has drawn the last change, so it never trusts a key from an older drawing. */
  const textNow = (): TextTarget | null => (textRef.current ? E.retarget(latest.current, partRef.current, textRef.current) : null);

  // ── Every change to the deck is counted (pending.ts): a menu or a waiting operation notes the count when it opens, and
  // when it fires on another count (an undo, a redo, another edit came between) it does nothing and says so. A change
  // closes the editor's open menu; the palette and a crop let go of theirs (effects below).
  const gen = useRef(0), menuOpen = useRef(false);
  function changed() { gen.current++; if (menuOpen.current) { menuOpen.current = false; closeMenu(); } }
  /** One of the editor's menus: each item acts only on the deck the menu opened on. */
  const stamp = (items: MenuItem[]): MenuItem[] => {
    const at: Stamp = { gen: gen.current };
    menuOpen.current = true;
    return items.map((it) => (it === "sep" ? it : { ...it, onClick: () => { menuOpen.current = false; if (stale(at, gen.current)) { toast(d, STALE, true); return; } it.onClick(); } }));
  };
  /** At a point (a right-click), or from the button that opened it (under it, worked from the keys, the focus back). */
  const deckMenu = (x: number, y: number, items: MenuItem[], title?: string) => openMenuAt(x, y, stamp(items), title);
  const deckMenuFrom = (e: React.MouseEvent<HTMLElement>, items: MenuItem[], title?: string) => openMenuFrom(e.currentTarget, stamp(items), title);
  /** Whether a waiting operation's deck is gone (and a line saying so). */
  const staleNow = (s: Stamp) => { if (!stale(s, gen.current)) return false; toast(d, STALE, true); return true; };

  // ── Changing the deck (every change is one undo step; typing in one place within 1.5 s is one step) ──
  const commit = useCallback((next: Pkg, tag = "") => {
    if (next === latest.current) return;
    changed();
    const h = hist.current;
    if (!tag || tag !== h.tag || Date.now() - h.at > 1500) { h.past.push(latest.current); if (h.past.length > 80) h.past.shift(); h.future = []; }
    h.tag = tag; h.at = Date.now();
    latest.current = next;
    setPkgState(next);
    saver.dirty();
  }, [saver]);
  /** A change to the comments, from the deck as it is now; a refusal (a comment or shape that's gone) is said, not thrown. */
  const commentAct = (fn: (p: Pkg) => Pkg) => { try { commit(fn(latest.current)); return true; } catch (e: any) { toast(d, e?.message ?? String(e), true); return false; } };
  /** A new comment on the selected shape (one), or on the slide. */
  const newComment = () => { const x = xmlOf(latest.current, partRef.current), ids = x ? sel.map((k) => E.idOfKey(x, k)).filter((id): id is string => !!id) : []; setShowComments(true); setDraft({ part: partRef.current, shape: ids.length === 1 ? ids[0] : null }); };
  // whatever changed the slide (a reorder, a new shape, a group, undo), the text being typed follows its shape's id;
  // a shape that's gone takes its text editor with it
  useLayoutEffect(() => { if (textAt && !text) { setText(null); setEditParas(null); } }, [text, textAt]);
  // a crop whose picture went (an undo, a delete) ends, and says so; so does one the deck changed under (pending.ts)
  useLayoutEffect(() => {
    if (cropping && croppingKey === null) { setCropping(null); toast(d, "The picture being cropped isn't on this slide any more.", true); }
    else if (cropping && stale(cropping, gen.current)) { setCropping(null); toast(d, "The presentation changed while cropping (an undo, a redo or another edit), so the crop ended.", true); }
  }, [cropping, croppingKey, pkg]);
  // the text's own slide, never the one on screen: a target is a slide and a shape id on it
  const rebuildText = (p: Pkg, t: TextTarget | null = text) => { if (!t) return; const paras = E.shapeParas(p, t.part ?? part, t.key, t.cell); setEditParas(paras); setTextVersion((v) => v + 1); };
  const restore = (p: Pkg) => {
    const was = latest.current, slidesWere = deckInfo(was).slides.map((s) => s.part), partWas = partRef.current;
    changed();
    latest.current = p; setPkgState(p); saver.dirty(); hist.current.tag = "";
    const slides = deckInfo(p).slides.map((s) => s.part), n = slides.length, at = Math.min(curRef.current, n - 1), partNow = slides[at];
    setCur(at);
    // an undo or redo that changes which slides there are, or which one is on screen, ends the typing: the same shape
    // id on another slide is another shape. Otherwise the text follows its shape's id, and so does the selection.
    if (slides.join("\n") !== slidesWere.join("\n") || partNow !== partWas) { setText(null); setEditParas(null); setSel([]); return; }
    if (textRef.current) { const t = E.retarget(p, partNow, textRef.current); if (t) rebuildText(p, t); else { setText(null); setEditParas(null); } }
    setSel((s) => s.map((k) => E.remapKey(was, p, partNow, k)).filter((k): k is string => k !== null));
  };
  const undo = () => { const h = hist.current, prev = h.past.pop(); if (!prev) return; h.future.push(latest.current); restore(prev); };
  const redo = () => { const h = hist.current, next = h.future.pop(); if (!next) return; h.past.push(latest.current); restore(next); };

  // within the deck as it is now (a slide just added, duplicated or moved counts), not as it was last drawn
  const goSlide = (i: number) => { stopText(); setSel([]); setCropping(null); setCur(Math.max(0, Math.min(deckInfo(latest.current).slides.length - 1, i))); };
  // the helper's change (helper.ts putIn): typing ends first, as on any click away, and the deck it leaves is the base;
  // the change then goes in as one undo step with nothing after it that can change the deck (to its first new slide
  // without goSlide's stopText: typing has ended, and the text editor with it, so nothing typed lands on old words)
  const settleTyping = () => { stopText(); return latest.current; };
  const installHelper = (next: Pkg, first: number) => {
    if (first >= 0) { setSel([]); setCropping(null); }
    commit(next);
    if (first >= 0) setCur(Math.max(0, Math.min(deckInfo(next).slides.length - 1, first)));
  };
  /** Ends typing. An empty text box that was being typed in goes away, as in PowerPoint (found by its id; a box with a
   *  field, an equation or anything kept in it isn't empty, and a placeholder never goes). Returns where a key of the
   *  slide as drawn is now, by its shape's id, since a box taken away moves the keys after it. */
  const stopText = (): ((key: string) => string | null) => {
    const same = (k: string) => k;
    if (!textRef.current) return same;
    const t = textNow(), sp = partRef.current;
    const end = t && !t.cell ? E.endTyping(latest.current, sp, t.key) : { pkg: latest.current, now: same };
    // the selection follows its shapes by id too
    if (end.pkg !== latest.current) { commit(end.pkg, `text:${sp}#${t!.id}`); setSel((s) => s.map(end.now).filter((k): k is string => k !== null)); }
    setText(null); setEditParas(null);
    return end.now;
  };
  // ── Shapes, always by id: a key is a place on the slide, and places move (an empty text box taken away as typing
  // ends moves every key after it). What acts on shapes reads them from the deck as it is at that moment.
  const idsOf = (keys: string[]) => keys.map((k) => (model ? findDeep(model, k)?.shape.id : undefined) ?? null); // keys of the slide as drawn
  const keysOf = (ids: (string | null)[]) => { const x = xmlOf(latest.current, partRef.current); return ids.map((id) => (id && x ? E.keyOfId(x, id) : null)).filter((k): k is string => k !== null); };
  const selNow = () => keysOf(idsOf(sel));
  /** What a menu or a pending action is for, as the slide on screen and the ids of these keys of it (as drawn). */
  const here = (keys: string[]): Target => ({ part: partRef.current, ids: idsOf(keys).filter((id): id is string => !!id), gen: gen.current });
  /** Ends the typing first (it can take a box away), then the shapes of a target where they are now: none, with a line
   *  saying so, when they're on another slide (an undo can change the slide under a menu that's still open) or gone. */
  const settle = (t: Target, what = "What this was for") => {
    if (staleNow(t)) return [];
    stopText(); // its own change: what the target was opened on still counts
    return targetNow({ ...t, gen: gen.current }, what) ?? [];
  };
  const modelNow = () => slideModel(latest.current, curRef.current, true);
  /** The shapes a waiting operation was for, as keys of the slide on screen now; null (and a line saying so) when it was
   *  for another slide, or for shapes that are gone. */
  const targetNow = (t: Target | null, what: string): string[] | null => {
    if (!t || !t.ids.length || staleNow(t)) return null;
    const ks = E.targetKeys(latest.current, partRef.current, t);
    if (ks) return ks;
    toast(d, `${what} isn't on this slide any more, so nothing was changed.`, true);
    return null;
  };
  const targetOf = (keys: string[]): Target => { const x = xmlOf(latest.current, partRef.current); return { part: partRef.current, ids: keys.map((k) => (x ? E.idOfKey(x, k) : null)).filter((id): id is string => !!id), gen: gen.current }; };
  const cropAt = (k: string | undefined) => { if (k === undefined) return; setSel([k]); setCropping(targetOf([k])); };
  // ── Charts: the panel holds its chart by slide and id (pending.ts), and what it changes goes in as one step ──
  const [chartFor, setChartFor] = useState<{ t: Target; info: ChartInfo } | null>(null);
  const openChart = async (key: string | undefined) => {
    if (key === undefined) return;
    const t0 = targetOf([key]), ks = settle(t0, "The chart");
    if (!ks.length) return;
    const t = targetOf(ks), Ch = await chartEdits(), now = targetNow(t, "The chart");
    if (!now) return;
    try { setChartFor({ t: { ...t, gen: gen.current }, info: Ch.chartInfo(latest.current, partRef.current, now[0]) }); }
    catch (e: any) { toast(d, e?.message ?? String(e), true); }
  };
  const applyChart = async (ch: ChartChange): Promise<string | null> => {
    const f = chartFor;
    if (!f) return null;
    const Ch = await chartEdits(), ks = targetNow(f.t, "The chart");
    if (!ks) { setChartFor(null); return null; }
    try {
      commit(Ch.applyChartChange(latest.current, partRef.current, ks[0], ch));
      setChartFor(null);
      return null;
    } catch (e: any) { return e?.message ?? String(e); }
  };
  const insertChart = async (kind: ChartKind, stack: Stack) => {
    stopText();
    try {
      const Ch = await chartEdits(), [p, key] = Ch.insertChart(latest.current, partRef.current, kind, center(info.w * 0.6, info.h * 0.6), stack);
      commit(p);
      setSel([key]);
    } catch (e: any) { toast(d, e?.message ?? String(e), true); }
  };
  const api: StageApi = {
    select: (keys) => setSel(keys),
    chart: (key) => { void openChart(key); },
    // by id, in the deck as it is now: the drag began on the slide as drawn
    gen: () => gen.current,
    commitBoxes: (boxes, from, g: number) => { const ks = targetNow({ part: from, ids: boxes.map((b) => b.id), gen: g }, "What was being moved"); if (!ks) return; let p = latest.current; boxes.forEach((b, n) => { p = E.setBox(p, from, ks[n], b.box); }); commit(p); },
    startText: (t0, at) => {
      // the shape is read from the deck as it is this moment, never from an older drawing (a deferred call, a
      // handler that just changed the slide): by its id when the caller knows it, else by its key now, and its id
      // taken from there. A shape without an id isn't edited: a key alone is only a place.
      const p = latest.current, sp = partRef.current, t = E.textTarget(p, sp, t0);
      if (!t) return;
      const key = t.key, m = slideModel(p, curRef.current, true), s = !t.cell ? findShape(m, key) : undefined;
      // an empty picture placeholder asks for a picture instead
      if (s?.kind === "sp" && s.ph === "pic" && s.body?.empty) { setSel([key]); pickPicture({ part: sp, ids: [t.id!], gen: gen.current, replace: false }); return; }
      caretAt(at ?? null); setSel([key.split("/")[0]]); setText(t); setEditParas(E.shapeParas(p, sp, key, t.cell)); setTextVersion((v) => v + 1); },
    stopText,
    // a picture of the slide as drawn: by its id once typing has ended
    crop: (key) => { if (key === null) { stopText(); setCropping(null); return; } cropAt(settle(here([key]), "The picture")[0]); },
    // the crop is for the picture it started on (its slide and id), wherever that is now; never the key it was drawn at
    commitCrop: (_key, c, box) => { const t = croppingRef.current, ks = targetNow(t, "The picture being cropped"); if (!ks || !t) { setCropping(null); return; } commit(E.setCrop(latest.current, partRef.current, ks[0], c, box)); setCropping({ ...t, gen: gen.current }); }, // the crop's own change: it goes on
    // Tab in a table cell: the next cell (past the last one, a new row, as in PowerPoint); shift-Tab the one before
    tabCell: (dir) => {
      const now = textNow();
      if (!now?.cell) return;
      const t = findShape(slideModel(latest.current, curRef.current, true), now.key);
      if (t?.kind !== "table") return;
      const order = t.cells.map((c) => `${c.row}:${c.col}`), i = order.indexOf(now.cell);
      if (dir > 0 && i === order.length - 1) {
        const p = E.tableEdit(latest.current, partRef.current, now.key, "rowBelow", t.rows.length - 1, 0);
        commit(p);
        api.startText({ key: now.key, id: now.id, part: now.part, cell: `${t.rows.length}:0` });
        return;
      }
      const next = order[Math.max(0, Math.min(order.length - 1, i + dir))];
      if (next !== now.cell) { keepRange(null); api.startText({ key: now.key, id: now.id, part: now.part, cell: next }); }
    },
    // the shapes right-clicked, known by their ids from the moment the menu opens; whatever is picked ends the typing
    // first (as a click elsewhere does) and then acts on those shapes where they are now
    // a menu holds its slide and its shapes' ids from the moment it opens (an undo can change the slide under it)
    menu: (x, y, keys) => { const t = here(keys), RC = "What you right-clicked", one = () => settle(t, RC)[0]; return deckMenu(x, y, keys.length ? [
      ...(keys.length === 1 && model && (() => { const s = findShape(model, keys[0]); return !s?.alt && ((s?.kind === "sp" && !s.connector) || s?.kind === "table"); })() ? [{ label: "Edit text", hint: "↵", onClick: () => { const k = one(), s = k ? findShape(modelNow(), k) : undefined; if (!s) return; if (s.kind === "table") api.startText({ key: s.key, cell: "0:0", id: s.id, part: t.part }); else api.startText({ key: s.key, id: s.id, part: t.part }); } } as MenuItem, "sep" as const] : []),
      ...(keys.length === 1 && model && (() => { const s = findShape(model, keys[0]); return !!s && canCrop(s); })() ? [{ label: "Crop", hint: "double-click", onClick: () => cropAt(one()) } as MenuItem] : []),
      ...(keys.length === 1 && model && findShape(model, keys[0])?.kind === "pic" ? [{ label: "Change picture…", onClick: () => { const k = one(); if (k === undefined) return; pickPicture({ ...targetOf([k]), replace: true }); } } as MenuItem] : []),
      ...(keys.length === 1 && model && isChartShape(findShape(model, keys[0])) ? [{ label: "Chart: data, type, titles…", hint: "double-click", onClick: () => { void openChart(one()); } } as MenuItem] : []),
      ...(keys.length === 1 ? [{ label: "Alt text…", hint: "for screen readers", onClick: async () => {
        const k = one();
        if (!k) return;
        const now = await promptBox({ title: "Alt Text", body: "Describe this for someone who can't see it.", label: "Alt text", value: altOf(latest.current, part, k), yes: "Save" });
        const k2 = E.targetKeys(latest.current, partRef.current, targetOf([k]))?.[0];
        if (now !== null && k2) commit(E.setAltText(latest.current, part, k2, now));
      } } as MenuItem] : []),
      ...(keys.length === 1 && t.ids[0] ? [{ label: "New comment", hint: "⌥⌘M", onClick: () => { setShowComments(true); setDraft({ part: t.part, shape: t.ids[0] }); } } as MenuItem, "sep" as const] : []),
      { label: "Cut", hint: "⌘X", onClick: () => { const ks = settle(t, RC); menuCopy(ks); removeKeys(ks); } },
      { label: "Copy", hint: "⌘C", onClick: () => menuCopy(settle(t, RC)) },
      { label: "Paste", hint: "⌘V", disabled: !clipboard, onClick: paste },
      { label: "Duplicate", hint: "⌘D", onClick: () => dupKeys(settle(t, RC)) },
      ...(keys.length > 1 ? [{ label: "Group", hint: "⌘⌥G", onClick: () => groupKeys(settle(t, RC)) } as MenuItem] : []),
      ...(keys.length === 1 && model && findShape(model, keys[0])?.kind === "grp" ? [{ label: "Ungroup", hint: "⌘⌥⇧G", onClick: () => ungroupKey(one()) } as MenuItem] : []),
      "sep",
      { label: "Bring to front", onClick: () => orderKeys(settle(t, RC), "front") }, { label: "Send to back", onClick: () => orderKeys(settle(t, RC), "back") },
      "sep",
      { label: "Delete", hint: "⌫", danger: true, onClick: () => removeKeys(settle(t, RC)) },
    ] : [
      { label: "Paste", hint: "⌘V", disabled: !clipboard, onClick: paste },
      { label: "Text box", onClick: () => insert({ kind: "text", box: center(320, 40) }, true) },
      { label: "New slide after this one", onClick: () => addSlide() },
      { label: "New comment on the slide", hint: "⌥⌘M", onClick: () => { setShowComments(true); setDraft({ part: t.part, shape: null }); } },
    ], keys.length ? "Shape" : "Slide"); },
  };
  const paraCount = useRef(0);
  const onText = (paras: EPara[], height: number | null, fit: Fit | null) => {
    // the shape being typed in, wherever it is now; gone (or never known by its id): the typing stops, it never
    // lands in whatever shape took its place
    const now = textNow();
    if (!now) { if (textRef.current) { setText(null); setEditParas(null); } return; }
    onTextAt(now, paras, height, fit);
  };
  const onTextAt = (text: TextTarget, paras: EPara[], height: number | null, fit: Fit | null) => {
    const tp = text.part ?? part;
    let p = E.setParas(latest.current, tp, text.key, paras, text.cell);
    // only a shape on its own grows with its text (not one in a group), and only the one being typed in
    const s0 = model && findShape(model, text.key), s = s0 && s0.id === text.id ? s0 : undefined;
    if (height !== null && s && Math.abs(height - s.xfrm.h) > 0.5) p = E.setBox(p, tp, text.key, { ...s.xfrm, h: height });
    const was = s?.kind === "sp" ? s.body : null, refit = !!fit && !!was && (Math.abs(fit.scale - was.fontScale) > 0.001 || Math.abs(fit.reduce - was.lnReduce) > 0.001);
    if (refit) p = E.setBodyPr(p, tp, text.key, (b) => {
      put(b, el("a:normAutofit", fit!.scale < 1 ? { fontScale: Math.round(fit!.scale * 100000), lnSpcReduction: Math.round(fit!.reduce * 100000) } : {}), ["a:prstTxWarp", "a:noAutofit", "a:normAutofit", "a:spAutoFit", "a:scene3d", "a:sp3d", "a:flatTx", "a:extLst"]);
    });
    commit(p, `text:${tp}#${text.id ?? text.key}`); // one undo step per shape: its slide and its id
    // a new or joined paragraph, or the text shrank to fit: redraw the editor so bullets, numbers and sizes follow
    if (paras.length !== paraCount.current || refit) { const a = activeEditor(); keepRange(a ? editorRange(a.root) : null); rebuildText(p, text); }
    paraCount.current = paras.length;
  };
  useEffect(() => { paraCount.current = editParas?.length ?? 0; }, [editParas]);

  // ── Formatting: in the text being typed (the selection, or the word at the caret), else all text of the selection ──
  const textKeys = () => (model ? sel.filter((k) => { const s = findShape(model, k); return s && !s.alt && !s.locked && ((s.kind === "sp" && s.body) || s.kind === "table"); }) : []); // for what the toolbar shows
  const textShapesNow = () => { const m = modelNow(); return selNow().map((k) => findShape(m, k)).filter((s): s is Shape => !!s && !s.alt && !s.locked && ((s.kind === "sp" && !!s.body) || s.kind === "table")); };
  const fmt = (runs?: (r: import("./xml").X) => void, paras?: (p: import("./xml").X) => void, from: Pkg = latest.current, ks?: string[]) => {
    const a = activeEditor(), text = textNow();
    if (text && a) {
      const now = readEditor(a.root, a.paras);
      const range: Range = a.lastRange ?? editorRange(a.root);
      let r = range;
      if (runs && r && r.from.p === r.to.p && r.from.o === r.to.o) r = wordAt(now, r.from);
      let next = now;
      if (runs) next = formatRuns(next, r && (r.from.o !== r.to.o || r.from.p !== r.to.p) ? r : null, runs);
      if (paras) next = formatParas(next, range, paras);
      const p = E.setParas(from, part, text.key, next, text.cell);
      commit(p);
      keepRange(range);
      rebuildText(p, text);
      return;
    }
    let p = from;
    for (const s of ks ? boxes(ks).filter((b) => !b.alt && ((b.kind === "sp" && !!b.body) || b.kind === "table")) : textShapesNow()) {
      const k = s.key;
      if (s.kind === "table") { for (const c of s.cells) { const cell = `${c.row}:${c.col}`; let ps = E.shapeParas(p, part, k, cell); if (runs) ps = formatRuns(ps, null, runs); if (paras) ps = formatParas(ps, null, paras); p = E.setParas(p, part, k, ps, cell); } continue; }
      let ps = E.shapeParas(p, part, k);
      if (!ps.length) continue;
      if (runs) ps = formatRuns(ps, null, runs);
      if (paras) ps = formatParas(ps, null, paras);
      p = E.setParas(p, part, k, ps);
    }
    commit(p);
  };
  // what the toolbar shows: the first run of the first selected text
  const cur0 = useMemo(() => {
    if (!model) return null;
    for (const k of text ? [text.key] : sel) {
      const s = findDeep(model, k)?.shape;
      const body = s?.kind === "sp" ? s.body : s?.kind === "table" ? s.cells[0]?.body : null;
      const p = body?.paras[0], r = p?.runs.find((x) => x.text) ?? p?.runs[0];
      if (p) return { run: r ?? null, para: p, body: body!, shape: s! };
    }
    return null;
  }, [model, sel, text]);

  // ── Shapes ──
  const insert = (ns: E.NewShape, typeAfter = false) => {
    stopText();
    const [p, key] = E.addShape(latest.current, part, ns);
    commit(p);
    setSel([key]);
    // the new shape has its id from the start (idMaker); typing begins in it by that id, wherever it is by then
    const id = E.idOfKey(xmlOf(p, part)!, key) ?? undefined;
    const sp = partRef.current;
    if (typeAfter && id) setTimeout(() => api.startText({ key, id, part: sp }), 0);
  };
  const center = (w: number, h: number) => ({ x: (info.w - w) / 2, y: (info.h - h) / 2, w, h });
  // a picture the file picker was opened for: an empty picture placeholder to fill, or a picture to change (its slide and
  // id). Taken when the picker answers or is cancelled, so it never lingers for the next picture
  const picFor = useRef<(Target & { replace: boolean }) | null>(null);
  useEffect(() => { const i = imgInput.current; if (!i) return; const cancel = () => { picFor.current = null; }; i.addEventListener("cancel", cancel); return () => i.removeEventListener("cancel", cancel); }, []);
  const pickPicture = (forTarget: (Target & { replace: boolean }) | null) => { picFor.current = forTarget; imgInput.current?.click(); };
  const addPicture = async (blob: Blob, name?: string, at?: { x: number; y: number }, target: (Target & { replace: boolean }) | null = null) => {
    try {
      const pic = await toPicture(blob);
      const bin = atob(pic.src.slice(pic.src.indexOf(",") + 1)), bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0)), ext = pic.src.startsWith("data:image/png") ? "png" : "jpeg";
      if (target) {
        // for one shape: that shape, on the slide on screen, still what it was; else nothing happens, and it says so
        const ks = targetNow(target, target.replace ? "The picture to change" : "The picture placeholder");
        const ph = ks ? findShape(modelNow(), ks[0]) : undefined;
        if (!ks) return;
        if (target.replace && ph?.kind === "pic") { commit(E.replacePicture(latest.current, partRef.current, ph.key, bytes, ext, ph.xfrm, { w: pic.width, h: pic.height })); return; }
        if (!target.replace && ph?.kind === "sp" && ph.ph === "pic" && ph.body?.empty) { commit(E.fillPlaceholder(latest.current, partRef.current, ph.key, bytes, ext, ph.xfrm, { w: pic.width, h: pic.height })); setSel([ph.key]); return; }
        toast(d, "That shape has changed since the picture was asked for, so nothing was changed.", true);
        return;
      }
      // dropped or pasted, or from the toolbar: an empty picture placeholder that's the one selected takes it
      const now = selNow(), ph = now.length === 1 ? findShape(modelNow(), now[0]) : undefined;
      if (ph?.kind === "sp" && ph.ph === "pic" && ph.body?.empty) {
        commit(E.fillPlaceholder(latest.current, partRef.current, ph.key, bytes, ext, ph.xfrm, { w: pic.width, h: pic.height }));
        setSel([ph.key]);
        return;
      }
      const k = Math.min(1, (info.w * 0.6) / pic.width, (info.h * 0.6) / pic.height, 1), w = pic.width * k * 0.75, h = pic.height * k * 0.75;
      // dropped on the slide: centred where it was let go, kept on the slide
      const box = at ? { x: Math.max(0, Math.min(info.w - w, at.x - w / 2)), y: Math.max(0, Math.min(info.h - h, at.y - h / 2)), w, h } : center(w, h);
      insert({ kind: "picture", box, bytes, ext: pic.src.startsWith("data:image/png") ? "png" : "jpeg", name });
    } catch (e: any) { toast(d, e?.message ?? String(e), true); }
  };
  // a copy from the menu can't write the system clipboard's own kind, so it writes the shapes' words and remembers them
  const menuCopy = (keys: string[]) => {
    clipboard = E.copyShapes(latest.current, part, keys);
    clipMark = clipboard ? `text:${clipText(clipboard)}` : "";
    if (clipboard) void copyText(clipText(clipboard));
  };
  // a picture or words copied somewhere else and pasted onto the slide: a picture, or a text box holding the words
  const pasteText = (t: string) => {
    const lines = t.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
    stopText(); // first: it can take away an empty text box, which moves the keys after it
    const [p0, key] = E.addShape(latest.current, part, { kind: "text", box: center(Math.min(info.w * 0.6, 480), 40) });
    let p = E.setParas(p0, part, key, parasFromText(lines));
    const s = slideModel(p, cur, true).shapes.find((x) => x.key === key);
    if (s?.kind === "sp" && s.body) p = E.setBox(p, part, key, { ...s.xfrm, h: Math.max(s.xfrm.h, textHeight(s.body)) });
    commit(p);
    setSel([key]);
  };
  const paste = () => { if (!clipboard) return; const same = clipboard.from === part; const [p, keys] = E.pasteShapes(latest.current, part, clipboard, same ? 18 : 0, same ? 18 : 0); commit(p); setSel(keys); };
  // each takes keys of the deck as it is now (selNow, settle)
  const removeKeys = (ks: string[]) => { if (!ks.length) return; commit(E.removeShapes(latest.current, part, ks)); setSel([]); };
  const dupKeys = (ks: string[]) => { if (!ks.length) return; const [p, keys] = E.duplicateShapes(latest.current, part, ks); commit(p); setSel(keys); };
  const orderKeys = (ks: string[], how: E.Order) => { if (!ks.length) return; const [p, keys] = E.reorder(latest.current, part, ks, how); commit(p); setSel(keys); };
  const removeSel = () => removeKeys(selNow());
  const dupSel = () => dupKeys(selNow());
  const order = (how: E.Order) => orderKeys(selNow(), how);
  // the selected shapes as the deck has them now (keys, boxes, kinds), for every action on them
  const boxes = (ks: string[] = selNow()) => { const m = modelNow(); return ks.map((k) => findShape(m, k)).filter((s): s is Shape => !!s && !s.locked); };
  const nudge = (dx: number, dy: number) => { let p = latest.current; for (const s of boxes()) p = E.setBox(p, part, s.key, { ...s.xfrm, x: s.xfrm.x + dx, y: s.xfrm.y + dy }); commit(p, "nudge"); };
  const align = (how: "l" | "c" | "r" | "t" | "m" | "b") => {
    const bs = boxes();
    if (!bs.length) return;
    const one = bs.length === 1, L = one ? 0 : Math.min(...bs.map((s) => s.xfrm.x)), T = one ? 0 : Math.min(...bs.map((s) => s.xfrm.y));
    const R = one ? info.w : Math.max(...bs.map((s) => s.xfrm.x + s.xfrm.w)), Bm = one ? info.h : Math.max(...bs.map((s) => s.xfrm.y + s.xfrm.h));
    let p = latest.current;
    for (const s of bs) {
      const x = s.xfrm, nx = how === "l" ? L : how === "c" ? (L + R - x.w) / 2 : how === "r" ? R - x.w : x.x, ny = how === "t" ? T : how === "m" ? (T + Bm - x.h) / 2 : how === "b" ? Bm - x.h : x.y;
      p = E.setBox(p, part, s.key, { ...x, x: nx, y: ny });
    }
    commit(p);
  };
  // three or more shapes: the outer two stay, the ones between get equal gaps (across or down), as PowerPoint distributes
  const distribute = (across: boolean) => {
    const bs = boxes();
    if (bs.length < 3) return;
    const pos = (s: Shape) => (across ? s.xfrm.x : s.xfrm.y), size = (s: Shape) => (across ? s.xfrm.w : s.xfrm.h);
    const order = [...bs].sort((a, b) => pos(a) - pos(b));
    const start = pos(order[0]), end = Math.max(...order.map((s) => pos(s) + size(s)));
    const gap = (end - start - order.reduce((n, s) => n + size(s), 0)) / (order.length - 1);
    let at = start, p = latest.current;
    for (const s of order) { p = E.setBox(p, part, s.key, { ...s.xfrm, ...(across ? { x: at } : { y: at }) }); at += size(s) + gap; }
    commit(p);
  };
  const rotate = (deg: number) => { let p = latest.current; for (const s of boxes()) p = E.setBox(p, part, s.key, { ...s.xfrm, rot: s.xfrm.rot + deg }); commit(p); };
  const flip = (h: boolean) => { let p = latest.current; for (const s of boxes()) p = E.setBox(p, part, s.key, { ...s.xfrm, ...(h ? { flipH: !s.xfrm.flipH } : { flipV: !s.xfrm.flipV }) }); commit(p); };
  // a table takes the fill in the cell being typed in, or in every cell when the whole table is selected
  const fill = (c: string | null, ks?: string[]) => { const t = textNow(); let p = latest.current; for (const s of boxes(ks)) if (s.kind === "sp" || s.kind === "grp") p = E.setShapeFill(p, part, s.key, c); else if (s.kind === "table") p = E.setCellFill(p, part, s.key, t?.key === s.key ? t.cell ?? null : null, c); commit(p); if (t?.cell) rebuildText(p, t); };
  const outline = (o: { color?: string | null; width?: number; dash?: string | null }, ks?: string[]) => { let p = latest.current; for (const s of boxes(ks)) if (s.kind === "sp" || s.kind === "pic") p = E.setShapeLine(p, part, s.key, o); commit(p); };
  // ── Find and replace (⌘F, ⇧⌘H): the words on every slide, in groups and table cells, and the speaker notes ──
  const [finder, setFinder] = useState<{ q: string; by: string; caseful: boolean; words: boolean; focus: "q" | "by"; n: number } | null>(null);
  const [pos, setPos] = useState<F.Hit | null>(null); // the match being shown (or, after an edit, where to look from)
  const findInput = useRef<HTMLInputElement>(null), byInput = useRef<HTMLInputElement>(null), canvasRef = useRef<HTMLDivElement>(null), notesRef = useRef<HTMLTextAreaElement>(null);
  const fopts: F.FindOpts = { caseful: !!finder?.caseful, words: !!finder?.words };
  const hits = useMemo(() => (finder?.q ? F.findAll(pkg, finder.q, fopts) : []), [pkg, finder?.q, finder?.caseful, finder?.words]);
  const hitAt = (list: F.Hit[], from: F.Hit | null) => { if (!list.length) return -1; const i = from ? list.findIndex((h) => F.before(h, from) >= 0) : 0; return i < 0 ? 0 : i; };
  const hi = hitAt(hits, pos), hit = hi >= 0 ? hits[hi] : null;
  const showHit = (h: F.Hit | undefined) => {
    if (!h) { setPos(null); return; }
    setPos(h);
    // on this slide, ending the typing can move the keys: the match's shape where it is now
    let key: string | null = h.key;
    if (h.slide !== cur) goSlide(h.slide); else key = stopText()(h.key);
    setSel(h.notes || key === null ? [] : [key.split("/")[0]]);
    if (h.notes) setTimeout(() => notesRef.current?.scrollIntoView({ block: "nearest" }), 0);
  };
  // a new search starts from the slide on screen, as PowerPoint's does
  useEffect(() => { if (!finder?.q) { setPos(null); return; } const list = F.findAll(latest.current, finder.q, fopts); showHit(list[hitAt(list, { slide: cur, body: 0, para: 0, from: 0 } as F.Hit)]); }, [finder?.q, finder?.caseful, finder?.words]);
  useEffect(() => { if (!finder) return; const el = finder.focus === "by" ? byInput.current : findInput.current; el?.focus(); el?.select(); }, [finder?.n]);
  const step = (dir: 1 | -1) => {
    if (!hits.length) return;
    const on = !!hit && !!pos && F.before(hit, pos) === 0, n = hits.length;
    showHit(hits[(((on || dir < 0 ? hi + dir : hi) % n) + n) % n]);
  };
  const openFind = (replace: boolean) => {
    const s = getSelection(), picked = s && rootRef.current?.contains(s.anchorNode) ? s.toString() : "";
    setFinder((f) => ({ q: picked && picked.length < 80 && !/[\n\v]/.test(picked) ? picked : f?.q ?? "", by: f?.by ?? "", caseful: !!f?.caseful, words: !!f?.words, focus: replace ? "by" : "q", n: (f?.n ?? 0) + 1 }));
  };
  const closeFind = () => { setFinder(null); setPos(null); rootRef.current?.focus(); };
  const replaceOne = () => {
    if (!finder || !hit) return;
    // the match by its shape's id: ending the typing first can take a box away and move the keys
    const now = stopText(), key = hit.notes || hit.slide !== curRef.current ? hit.key : now(hit.key);
    // and the match itself, still a match in the deck as it is now: else nothing is replaced, and it says so
    const still = key !== null && F.findAll(latest.current, finder.q, fopts).some((h) => h.slide === hit.slide && h.key === key && h.cell === hit.cell && !!h.notes === !!hit.notes && h.body === hit.body && h.para === hit.para && h.from === hit.from && h.to === hit.to);
    if (!still) { toast(d, "That match isn't there any more, so nothing was replaced.", true); return; }
    const p = F.replaceHit(latest.current, { ...hit, key: key! }, finder.q, finder.by, fopts);
    if (p === latest.current) return;
    commit(p);
    // on to the next match after the words just put in
    const list = F.findAll(p, finder.q, fopts);
    showHit(list[hitAt(list, { ...hit, from: hit.from + finder.by.length })]);
  };
  const replaceEvery = () => {
    if (!finder?.q) return;
    stopText();
    const [p, n] = F.replaceAll(latest.current, finder.q, finder.by, fopts);
    if (n) commit(p);
    toast(d, n ? `Replaced ${n} ${n === 1 ? "match" : "matches"}. Undo puts them all back.` : "Nothing to replace.");
  };
  // the match on screen, marked without touching the slide's DOM or the selection (CSS custom highlights)
  useEffect(() => {
    const reg = (globalThis as any).CSS?.highlights, H = (globalThis as any).Highlight;
    if (!reg || !H) return;
    const r = finder && hit && !hit.notes && hit.slide === cur && canvasRef.current ? hitRange(canvasRef.current, hit) : null;
    if (r) reg.set("pptx-find", new H(r)); else reg.delete("pptx-find");
    return () => reg.delete("pptx-find");
  }, [finder, hit, cur, model, text]);

  const anchor = (a: "t" | "ctr" | "b") => { const t = textNow(); let p = latest.current; for (const k of t ? [t.key] : selNow()) p = E.setBodyPr(p, part, k, (b) => { b.attrs.anchor = a; }); commit(p); if (t) rebuildText(p, t); };

  // ── Slides ──
  const addSlide = (layoutPart?: string) => {
    const curLayout = info.layouts.find((l) => l.part === slide?.layout);
    const pick = layoutPart ?? (curLayout?.type === "title" ? info.layouts.find((l) => l.type === "obj" && l.master === curLayout.master)?.part : curLayout?.part) ?? info.layouts[0]?.part;
    if (!pick) return;
    stopText();
    commit(E.addSlide(latest.current, pick, cur + 1));
    setSel([]); setCur(cur + 1);
  };
  // layout names, told apart by design when the deck has more than one master
  const masters = [...new Set(info.layouts.map((l) => l.master))];
  const layoutLabel = (l: (typeof info.layouts)[number]) => (masters.length > 1 ? `${l.name} · design ${masters.indexOf(l.master) + 1}` : l.name);
  const layoutItems = (): MenuItem[] => info.layouts.map((l) => ({ label: layoutLabel(l), onClick: () => addSlide(l.part) }));
  // A slide's menu holds its slide by part (pending.ts): each item finds where that slide is when it's picked (an index
  // taken when the menu opened is another slide after an undo or a duplicate), and does nothing once it's gone.
  const slideAt = (sp: string, act: (i: number) => void) => () => { const i = slideNow(latest.current, sp); if (i < 0) { toast(d, "That slide isn't in the presentation any more, so nothing was done.", true); return; } act(i); };
  // (`open`: at a right-click's point, or from the toolbar's button)
  const changeLayout = (sp: string, open: (items: MenuItem[], title: string) => void) => open(info.layouts.map((l) => ({
    label: `${l.part === info.slides.find((s) => s.part === sp)?.layout ? "✓\u00a0" : "\u2003\u00a0"}${layoutLabel(l)}`,
    onClick: slideAt(sp, (i) => {
      // typing ends first (it can take a box away and move the keys); then the placeholders the new layout can't take
      // stay exactly where they are now
      stopText(); setSel([]);
      // every placeholder, whatever it is (a shape, a filled picture placeholder, a table or chart, a group), keeps the
      // place it had from the old layout when the new one has nothing for it
      const places = E.placeholderPlaces(latest.current, i);
      commit(E.setLayout(latest.current, i, l.part, places));
    }),
  })), "Layout");
  const slideMenu = (i0: number, x: number, y: number) => {
    const sp = info.slides[i0].part, now = () => deckInfo(latest.current);
    deckMenu(x, y, [
      { label: "New slide after this one", onClick: slideAt(sp, (i) => { setCur(i); addSlideAt(i); }) },
      { label: "Duplicate slide", onClick: slideAt(sp, (i) => { commit(E.duplicateSlide(latest.current, i)); goSlide(i + 1); }) },
      { label: "Layout…", onClick: () => changeLayout(sp, (items, t) => deckMenu(x, y, items, t)) },
      { label: info.slides[i0].hidden ? "Show slide" : "Hide slide", hint: "in the slide show", onClick: slideAt(sp, (i) => commit(E.setHidden(latest.current, i, !now().slides[i].hidden))) },
      "sep",
      { label: "Move up", disabled: i0 === 0, onClick: slideAt(sp, (i) => { if (i > 0) { commit(E.moveSlide(latest.current, i, i - 1)); goSlide(i - 1); } }) },
      { label: "Move down", disabled: i0 >= info.slides.length - 1, onClick: slideAt(sp, (i) => { if (i < now().slides.length - 1) { commit(E.moveSlide(latest.current, i, i + 1)); goSlide(i + 1); } }) },
      "sep",
      ...sectionItems(i0, sp),
      "sep",
      { label: "Delete slide", danger: true, disabled: info.slides.length <= 1, onClick: slideAt(sp, (i) => { if (now().slides.length > 1) { commit(E.deleteSlide(latest.current, i)); goSlide(Math.min(i, now().slides.length - 1)); } }) },
    ], `Slide ${i0 + 1}`);
  };
  // sections: one starts at a slide; its name sits above it in the slide list (a click there renames it)
  const sectionItems = (i0: number, sp: string): MenuItem[] => info.sections.has(i0)
    ? [{ label: "Rename section…", onClick: slideAt(sp, renameSectionAt) }, { label: "Remove section", hint: "keeps its slides", onClick: slideAt(sp, (i) => commit(E.removeSection(latest.current, i))) }]
    : [{ label: "Start a section here…", onClick: slideAt(sp, async (i) => { const name = (await promptBox({ title: "New Section", label: "Section name", value: "Untitled Section", yes: "Start it" }))?.trim(); if (name) commit(E.addSection(latest.current, i, name)); }) }];
  const renameSectionAt = async (i: number) => { const name = (await promptBox({ title: "Rename Section", label: "Section name", value: deckInfo(latest.current).sections.get(i) ?? "", yes: "Rename" }))?.trim(); if (name) commit(E.renameSection(latest.current, i, name)); };
  const addSlideAt = (i: number) => { const s = deckInfo(latest.current).slides[i]; const l = s?.layout ?? info.layouts[0]?.part; if (l) { commit(E.addSlide(latest.current, l, i + 1)); goSlide(i + 1); } };

  // ── Keys ──
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (presenting !== null) return;
      const t = e.target as HTMLElement, typing = !!t?.closest?.("input, textarea, select, [contenteditable]");
      if (t?.closest?.("dialog[open]")) return; // a dialog's keys are its own (Escape closes it, not the text being edited)
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") { if (typing && !t.closest("[data-text-editor]")) return; e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); return; }
      if (text && mod && ["b", "i", "u"].includes(e.key.toLowerCase())) { e.preventDefault(); toggle(e.key.toLowerCase() as "b" | "i" | "u"); return; }
      if (mod && e.key.toLowerCase() === "k" && rootRef.current?.contains(t) && (!typing || t.closest("[data-text-editor]"))) { e.preventDefault(); linkText(); return; }
      if (mod && !e.altKey && rootRef.current?.contains(t) && ((e.key.toLowerCase() === "f" && !e.shiftKey) || (e.key.toLowerCase() === "h" && e.shiftKey))) { e.preventDefault(); openFind(e.key.toLowerCase() === "h"); return; }
      if (croppingRef.current && (e.key === "Escape" || e.key === "Enter")) { e.preventDefault(); setCropping(null); return; }
      if (e.key === "Escape") { if (text) { stopText(); } else setSel([]); return; }
      if (typing || !t?.closest?.(".pptx")) return;
      // ⌘C, ⌘X and ⌘V are the browser's copy, cut and paste events (below), so the system clipboard comes along
      if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); dupSel(); return; }
      if (mod && e.altKey && e.code === "KeyG") { e.preventDefault(); e.shiftKey ? ungroup() : group(); return; }
      if (mod && e.altKey && e.code === "KeyM") { e.preventDefault(); newComment(); return; }
      if (mod && e.key.toLowerCase() === "a" && model) { e.preventDefault(); setSel(model.shapes.filter((s) => s.layer === 2).map((s) => s.key)); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && sel.length) { e.preventDefault(); removeSel(); return; }
      if (e.key.startsWith("Arrow") && sel.length) { e.preventDefault(); const n = e.shiftKey ? 10 : 1; nudge(e.key === "ArrowLeft" ? -n : e.key === "ArrowRight" ? n : 0, e.key === "ArrowUp" ? -n : e.key === "ArrowDown" ? n : 0); return; }
      if ((e.key === "Enter" || e.key === "F2") && sel.length === 1 && model) { const s = findShape(model, sel[0]); if (s?.kind === "sp" && !s.connector && !s.locked && !s.alt) { e.preventDefault(); api.startText({ key: s.key, id: s.id, part: partRef.current }); } return; }
      if ((e.key === "PageDown" || e.key === "PageUp") && !sel.length) { e.preventDefault(); goSlide(cur + (e.key === "PageDown" ? 1 : -1)); }
    };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  });
  // copy, cut and paste through the system clipboard: shapes copied here go with their words (for pasting elsewhere) and
  // a mark of our own; a paste brings back our shapes, or a picture or words copied anywhere else
  useEffect(() => {
    const here = () => { const a = document.activeElement; return presenting === null && !!a && !!rootRef.current?.contains(a) && !a.closest("input, textarea, select, [contenteditable]"); };
    const copy = (e: ClipboardEvent, cut: boolean) => {
      const ks = selNow();
      if (!here() || !ks.length) return;
      const c = E.copyShapes(latest.current, part, ks);
      if (!c) return;
      clipboard = c; clipMark = `mark:${Date.now()}`;
      e.clipboardData?.setData("text/plain", clipText(c));
      e.clipboardData?.setData(CLIP_TYPE, clipMark);
      e.preventDefault();
      if (cut) removeKeys(ks);
    };
    const onCopy = (e: ClipboardEvent) => copy(e, false), onCut = (e: ClipboardEvent) => copy(e, true);
    const onPaste = (e: ClipboardEvent) => {
      if (!here()) return;
      const dt = e.clipboardData;
      const mark = dt?.getData(CLIP_TYPE), words = dt?.getData("text/plain") ?? "";
      const ours = !!clipboard && (mark ? mark === clipMark : clipMark === `text:${words}`);
      const pic = dt ? [...dt.files].find((f) => /^image\/(png|jpeg|gif|webp|bmp)$/.test(f.type)) : undefined;
      if (ours) { e.preventDefault(); paste(); }
      else if (pic) { e.preventDefault(); void addPicture(pic, "Pasted picture"); }
      else if (words.trim()) { e.preventDefault(); pasteText(words); }
      else if (clipboard) { e.preventDefault(); paste(); }
    };
    document.addEventListener("copy", onCopy); document.addEventListener("cut", onCut); document.addEventListener("paste", onPaste);
    return () => { document.removeEventListener("copy", onCopy); document.removeEventListener("cut", onCut); document.removeEventListener("paste", onPaste); };
  });

  // ── Toolbar state ──
  const r0 = cur0?.run;
  const toggle = (k: "b" | "i" | "u") => {
    const on = k === "b" ? r0?.bold : k === "i" ? r0?.italic : r0?.underline;
    fmt((r) => setAttr(r, k, k === "u" ? (on ? "none" : "sng") : on ? 0 : 1));
  };
  const hasText = !!text || textKeys().length > 0;
  // the rest of PowerPoint's Font group: each one turns on, or off when the text already has it
  const moreTextItems = (): MenuItem[] => {
    const tick = (on: boolean, label: string) => `${on ? "✓\u00a0" : "\u2003\u00a0"}${label}`;
    const base = r0?.baseline ?? 0;
    // (a pick hands the focus back to the button that opened the menu first: the palette opens under it)
    const under = () => { const r = (document.activeElement as HTMLElement).getBoundingClientRect(); return { x: r.left, y: r.bottom + 4 }; };
    return [
      { label: tick(!!r0?.strike, "Strikethrough"), onClick: () => fmt((r) => setAttr(r, "strike", r0?.strike ? null : "sngStrike")) },
      { label: tick(base > 0, "Superscript"), onClick: () => fmt((r) => setAttr(r, "baseline", base > 0 ? null : 30000)) },
      { label: tick(base < 0, "Subscript"), onClick: () => fmt((r) => setAttr(r, "baseline", base < 0 ? null : -25000)) },
      { label: tick(r0?.caps === "all", "All capitals"), onClick: () => fmt((r) => setAttr(r, "cap", r0?.caps === "all" ? null : "all")) },
      { label: tick(r0?.caps === "small", "Small capitals"), onClick: () => fmt((r) => setAttr(r, "cap", r0?.caps === "small" ? null : "small")) },
      "sep",
      { label: "Highlight colour…", onClick: () => setPalette({ kind: "mark", ...under() }) },
      "sep",
      // the words' own formatting goes; they take their placeholder's or text box's look again (links stay)
      { label: "Clear formatting", onClick: () => fmt(clearFormatting) },
    ];
  };
  // a link on the selected words (or all the text of the selected shapes): a web or email address, or none to take it off
  const linkText = async () => {
    if (!hasText) return;
    const now = r0?.link ?? "";
    const typed = await promptBox({ title: "Link", body: "A web or email address. Leave it empty to take the link off.", label: "Link to", value: now, yes: "Save" });
    if (typed === null) return;
    const url = E.linkUrl(typed);
    if (url === undefined) { toast(d, "A link can go to a web address (https://…) or an email address (mailto:…).", true); return; }
    if (url === null) { fmt((r) => { r.kids = r.kids.filter((k) => typeof k === "string" || k.tag !== "a:hlinkClick"); }); return; }
    const [p, rid] = E.addLink(latest.current, part, url);
    fmt((r) => { put(r, el("a:hlinkClick", { "r:id": rid }), RPR_ORDER); }, undefined, p);
  };
  // bigger / smaller: the next size in the list from what the text is now, as PowerPoint steps it
  const stepSize = (dir: 1 | -1) => {
    const now = r0?.size ?? 18, next = dir > 0 ? SIZES.find((n) => n > now + 0.01) ?? now + 8 : [...SIZES].reverse().find((n) => n < now - 0.01) ?? Math.max(1, now - 1);
    fmt((r) => setAttr(r, "sz", Math.round(next * 100)));
  };
  const hasShape = boxes().length > 0;
  const run = async (what: string, fn: () => Promise<void>) => { setBusy(what); try { await fn(); } catch (e: any) { toast(d, e?.message ?? String(e), true); } finally { setBusy(null); } };
  const exportItems = (): MenuItem[] => [
    { label: "PDF (.pdf)", hint: "one slide per page", onClick: () => run("Drawing the slides…", async () => {
      const [{ slidesToPictures }, { picturesToPdf }] = await Promise.all([import("./png"), import("../pdf")]);
      const pngs = await slidesToPictures(latest.current, (i, n) => setBusy(`Drawing slide ${i + 1} of ${n}…`));
      await saver.exportFile(`${stem}.pdf`, await picturesToPdf(pngs, info.title || stem, info.w, info.h));
    }) },
    { label: "This slide as a picture (.png)", onClick: () => run("Drawing the slide…", async () => {
      const { slidePng } = await import("./png");
      saver.download(`${stem} ${String(cur + 1).padStart(2, "0")}.png`, await slidePng(latest.current, cur), "image/png");
    }) },
    "sep",
    { label: "Download this PowerPoint file", hint: ".pptx", onClick: () => { try { saver.download(file.meta.name, serialize(), "application/vnd.openxmlformats-officedocument.presentationml.presentation"); } catch (e: any) { toast(d, e?.message ?? String(e), true); } } },
  ];
  const insertItems = (): MenuItem[] => [
    { label: "Text box", onClick: () => insert({ kind: "text", box: center(320, 40) }, true) },
    ...SHAPES.map((s) => ({ label: s.name, onClick: () => insert({ kind: "shape", prst: s.prst, box: center(180, 110) }) } as MenuItem)),
    { label: "Line", onClick: () => insert({ kind: "line", box: center(240, 0) }) },
    { label: "Arrow", onClick: () => insert({ kind: "line", box: center(240, 0), arrow: true }) },
    "sep",
    { label: "Picture from this device…", onClick: () => pickPicture(null) },
    { label: "Picture from the Library…", onClick: () => setPicking(true) },
    "sep",
    ...[[2, 2], [3, 3], [4, 3], [5, 4]].map(([c, r]) => ({ label: `Table, ${c} × ${r}`, onClick: () => insert({ kind: "table", box: { x: info.w * 0.1, y: info.h * 0.3, w: info.w * 0.8, h: r * 29.2 }, rows: r, cols: c }) } as MenuItem)),
    "sep",
    ...CHART_KINDS.filter((c) => !c.stack || c.kind === "col").map((c) => ({ label: `Chart: ${c.label.toLowerCase()}`, onClick: () => { void insertChart(c.kind, c.stack); } } as MenuItem)),
  ];
  const groupKeys = (ks: string[]) => { if (ks.length < 2) return; const why = E.cantGroup(latest.current, part, ks); if (why) { toast(d, why, true); return; } const [p, key] = E.groupShapes(latest.current, part, ks); commit(p); setSel([key]); };
  const ungroupKey = (k: string | undefined) => { if (k === undefined || findShape(modelNow(), k)?.kind !== "grp") return; const [p, keys] = E.ungroupShapes(latest.current, part, k); commit(p); setSel(keys); };
  const group = () => groupKeys(selNow());
  const ungroup = () => { const ks = selNow(); if (ks.length === 1) ungroupKey(ks[0]); };
  const isGroup = sel.length === 1 && !!model && findShape(model, sel[0])?.kind === "grp";
  const arrangeItems = (): MenuItem[] => [
    { label: "Group", hint: "⌘⌥G", disabled: sel.length < 2, onClick: group }, { label: "Ungroup", hint: "⌘⌥⇧G", disabled: !isGroup, onClick: ungroup },
    "sep",
    { label: "Bring to front", onClick: () => order("front") }, { label: "Bring forward", onClick: () => order("forward") },
    { label: "Send backward", onClick: () => order("backward") }, { label: "Send to back", onClick: () => order("back") },
    "sep",
    { label: "Distribute across", hint: "3 or more", disabled: sel.length < 3, onClick: () => distribute(true) }, { label: "Distribute down", hint: "3 or more", disabled: sel.length < 3, onClick: () => distribute(false) },
    "sep",
    { label: "Rotate right 90°", onClick: () => rotate(90) }, { label: "Rotate left 90°", onClick: () => rotate(-90) },
    { label: "Flip horizontally", onClick: () => flip(true) }, { label: "Flip vertically", onClick: () => flip(false) },
    "sep",
    { label: "Duplicate", hint: "⌘D", onClick: dupSel }, { label: "Delete", hint: "⌫", danger: true, onClick: removeSel },
  ];
  const tableItems = (): MenuItem[] => {
    const key = text?.key ?? sel[0];
    // the cell as the menu opens: the table's slide and id, and its row and column by their own ids when the file gives
    // them (pending.ts), never only their numbers, which an undo or a row put in moves; found again when an item is
    // picked (after stopText), and nothing done if the deck changed meanwhile, or it's on another slide or gone
    const held: CellHeld | null = key !== undefined ? holdCell(latest.current, partRef.current, key, text?.cell ?? "0:0") : null;
    const op = (o: Parameters<typeof E.tableEdit>[3]) => () => {
      if (!held) return;
      stopText();
      const now = held.part === partRef.current ? cellNow(latest.current, held) : null;
      if (!now) { toast(d, "That table cell isn't on this slide any more, so nothing was changed.", true); return; }
      commit(E.tableEdit(latest.current, held.part, now.key, o, now.r, now.c));
    };
    return [
      { label: "Add a row above", onClick: op("rowAbove") }, { label: "Add a row below", onClick: op("rowBelow") },
      { label: "Add a column left", onClick: op("colLeft") }, { label: "Add a column right", onClick: op("colRight") },
      "sep", { label: "Delete this row", onClick: op("delRow") }, { label: "Delete this column", onClick: op("delCol") },
    ];
  };
  const lineItems = (): MenuItem[] => [
    { label: "No outline", onClick: () => outline({ color: "none" }) },
    ...[0.75, 1, 1.5, 2.25, 3, 4.5, 6].map((w) => ({ label: `${w} pt`, onClick: () => outline({ width: w }) } as MenuItem)),
    "sep", { label: "Solid", onClick: () => outline({ dash: null }) }, { label: "Dashed", onClick: () => outline({ dash: "dash" }) }, { label: "Dotted", onClick: () => outline({ dash: "sysDot" }) },
  ];
  const isTable = !!model && sel.length === 1 && findShape(model, sel[0])?.kind === "table";
  const isChart = !!model && sel.length === 1 && isChartShape(findShape(model, sel[0]));
  // the palette remembers what it was opened for: the words being typed then (their slide and shape), or the shapes
  // selected then (their slide and ids); the colour goes there, or nowhere, with a line saying why
  type PaletteAt = { kind: "text" | "fill" | "line" | "mark"; x: number; y: number; typing: string | null; on: Target; gen: number };
  const [palette, setPaletteState] = useState<PaletteAt | null>(null);
  // the deck changed under an open palette (an undo, a redo, typing): it closes, its colour no longer meant for anything
  useEffect(() => { if (palette && stale(palette, gen.current)) setPaletteState(null); }, [pkg]);
  const setPalette = (p: { kind: PaletteAt["kind"]; x: number; y: number } | null) => {
    if (!p) { setPaletteState(null); return; }
    const t = textNow();
    setPaletteState({ ...p, typing: t ? `${t.part}#${t.id}` : null, on: targetOf(selNow()), gen: gen.current });
  };
  const openPalette = (kind: "text" | "fill" | "line" | "mark", e: React.MouseEvent) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setPalette({ kind, x: r.left, y: r.bottom + 4 }); };
  const onColor = (c: string) => {
    if (!palette || staleNow(palette)) return;
    let ks: string[] | undefined;
    if (palette.typing) {
      const t = textNow();
      if (!t || `${t.part}#${t.id}` !== palette.typing) { toast(d, "The words the colour was for aren't being typed in any more, so nothing was changed.", true); return; }
      ks = undefined; // the words being typed (fmt), and the shape they're in (fill, outline: the selection)
    } else {
      const now = targetNow(palette.on, "What the colour was for");
      if (!now) return;
      ks = now;
    }
    if (palette.kind === "text") fmt((r) => setFill(r, c === "none" ? null : c), undefined, latest.current, ks);
    else if (palette.kind === "mark") fmt((r) => { r.kids = r.kids.filter((k) => typeof k === "string" || k.tag !== "a:highlight"); if (c !== "none") put(r, el("a:highlight", {}, [colorEl(c)]), RPR_ORDER); }, undefined, latest.current, ks);
    else if (palette.kind === "fill") fill(c, ks);
    else outline({ color: c }, ks);
  };

  if (!slide || !model) return <Empty title="No slides">This presentation has no slides.</Empty>;
  const stageWidth = zoom === "fit" ? Math.max(200, Math.min(stageW - 8, 1600)) : Math.round(info.w * (4 / 3) * zoom);
  return (
    <div className="deck pptx" tabIndex={-1} ref={rootRef}>
      <OfficeBar file={file} saver={saver}>
        {busy && <span className="mono dim deck-busy"><Loader2 size={12} className="spin" /> {busy}</span>}
        <button className="btn sm primary" onClick={() => setPresenting(cur)} title="Full screen from this slide. ← → to move, N for notes, Esc to leave"><MonitorPlay size={12} /> Present</button>
        <button className="btn sm" title="Present with your notes, the next slide and a timer in a window of their own (move it to the screen you keep)" onClick={() => {
          // opened right here, in the click: a window opened later is blocked as a pop-up
          const w = window.open("", "bwos-presenter", "popup,width=1100,height=720");
          // no window (pop-ups blocked): the presenter view fills this one instead, to rehearse with
          if (!w) toast(d, "The browser blocked the presenter window, so it's shown here. Allow pop-ups for this address to put it on a screen of its own.");
          setPresenter(w ?? window); setPresenting(cur);
        }}><NotebookText size={12} /> Presenter view</button>
        <Menu text="Export" label="Export" title="Export" size="sm" disabled={!!busy} icon={<Download size={12} />} items={() => stamp(exportItems())} />
      </OfficeBar>
      <OfficeNotices file={file} saver={saver}>
        {warned && unknown.length > 0 && (
          <div className="banner of-notice" style={{ alignItems: "flex-start" }}>
            <TriangleAlert size={14} />
            <div className="grow">This deck has {unknown.join(", ")}. They're shown here but not edited, and they go back exactly as they were when you save.</div>
            <IconButton label="Dismiss" onClick={() => setWarned(false)} icon={<Close size={13} />} />
          </div>
        )}
      </OfficeNotices>
      {stageW > 0 && presenting === null && !slide.hidden && !text && !croppingKey && <SlideReadAloud key={part} root={canvasRef} />}
      <div className="pptx-toolbar" role="toolbar" aria-label="Slide tools" onKeyDown={toolbarKeysTo(() => rootRef.current?.focus())}>
        <B title="Undo" keys="⌘Z" disabled={!hist.current.past.length} onClick={undo}><Undo2 size={15} /></B>
        <B title="Redo" keys="⌘⇧Z" disabled={!hist.current.future.length} onClick={redo}><Redo2 size={15} /></B>
        <span className="pptx-tb-sep" />
        <SplitButton label="New slide" title="New slide (the arrow picks its layout)" icon={<Plus size={15} />} onMouseDown={keep} onClick={() => addSlide()}
          menuLabel="Pick the new slide's layout" items={() => stamp(layoutItems())} />
        <B title="This slide's layout" menu onClick={(e) => changeLayout(part, (items, t) => deckMenuFrom(e, items, t))}><LayoutTemplate size={15} /></B>
        <B title="Text box" onClick={() => insert({ kind: "text", box: center(320, 40) }, true)}><Type size={15} /></B>
        <M wrap={stamp} title="Shapes, lines, pictures, tables, charts" menu="Insert" items={insertItems} icon={<Shapes size={15} />} />
        <B title="Picture" onClick={() => pickPicture(null)}><ImageIcon size={15} /></B>
        <span className="pptx-tb-sep" />
        <select className="select sm pptx-tb-font" disabled={!hasText} value={r0?.font ?? ""} onChange={(e) => fmt((r) => setFont(r, e.target.value))} title="Font" aria-label="Font">
          {!r0 && <option value="" />}
          {/* the theme's fonts first, written as theme fonts (+mj-lt / +mn-lt) so they follow the theme */}
          {model.fonts && <optgroup label="Theme fonts"><option value="+mj-lt">{model.fonts.major} (headings)</option><option value="+mn-lt">{model.fonts.minor} (body)</option></optgroup>}
          <optgroup label="Fonts">{[...new Set([r0?.font ?? "", ...FONTS])].filter(Boolean).map((f) => <option key={f}>{f}</option>)}</optgroup>
        </select>
        <select className="select sm pptx-tb-size" disabled={!hasText} value={r0 ? String(Math.round(r0.size * 2) / 2) : ""} onChange={(e) => fmt((r) => setAttr(r, "sz", Math.round(Number(e.target.value) * 100)))} title="Size (points)" aria-label="Font size">
          {!r0 && <option value="" />}
          {[...new Set([...(r0 ? [Math.round(r0.size * 2) / 2] : []), ...SIZES])].sort((a, b) => a - b).map((n) => <option key={n} value={String(n)}>{n}</option>)}
        </select>
        <B title="Bigger text" disabled={!hasText} onClick={() => stepSize(1)}><AArrowUp size={15} /></B>
        <B title="Smaller text" disabled={!hasText} onClick={() => stepSize(-1)}><AArrowDown size={15} /></B>
        <B title="Bold" keys="⌘B" disabled={!hasText} on={!!r0?.bold} onClick={() => toggle("b")}><Bold size={15} /></B>
        <B title="Italic" keys="⌘I" disabled={!hasText} on={!!r0?.italic} onClick={() => toggle("i")}><Italic size={15} /></B>
        <B title="Underline" keys="⌘U" disabled={!hasText} on={!!r0?.underline} onClick={() => toggle("u")}><Underline size={15} /></B>
        <B title="Link" keys="⌘K" disabled={!hasText} on={!!r0?.link} onClick={linkText}><Link2 size={15} /></B>
        <B title="Text colour" disabled={!hasText} onClick={(e) => openPalette("text", e)}><span className="pptx-tb-color"><Baseline size={15} /><i style={{ background: r0?.color ?? "#000" }} /></span></B>
        <M wrap={stamp} title="Strikethrough, superscript, subscript, capitals, highlight, clear formatting" menu="Text" disabled={!hasText} items={moreTextItems} icon={<Strikethrough size={15} />} />
        <span className="pptx-tb-sep" />
        {(["l", "ctr", "r", "just"] as const).map((a) => {
          const Icon = a === "l" ? TextAlignStart : a === "ctr" ? TextAlignCenter : a === "r" ? TextAlignEnd : TextAlignJustify;
          return <B key={a} title={a === "l" ? "Align left" : a === "ctr" ? "Centre" : a === "r" ? "Align right" : "Justify"} disabled={!hasText} on={cur0?.para.align === a} onClick={() => fmt(undefined, (p) => setAttr(p, "algn", a === "l" ? "l" : a))}><Icon size={15} /></B>;
        })}
        <B title="Bullets" disabled={!hasText} on={!!cur0?.para.bullet && !/\d|[a-z]\.|\)/i.test(cur0.para.bullet.text)} onClick={() => fmt(undefined, (p) => setBullet(p, cur0?.para.bullet && !/\d/.test(cur0.para.bullet.text) ? "none" : "char", Number(p.attrs.lvl ?? 0) * 457200))}><List size={15} /></B>
        <B title="Numbering" disabled={!hasText} on={!!cur0?.para.bullet && /\d/.test(cur0.para.bullet.text)} onClick={() => fmt(undefined, (p) => setBullet(p, cur0?.para.bullet && /\d/.test(cur0.para.bullet.text) ? "none" : "number", Number(p.attrs.lvl ?? 0) * 457200))}><ListOrdered size={15} /></B>
        <B title="Indent less (a level up)" disabled={!hasText} onClick={() => fmt(undefined, (p) => setAttr(p, "lvl", Math.max(0, Number(p.attrs.lvl ?? 0) - 1) || null))}><ListIndentDecrease size={15} /></B>
        <B title="Indent more (a level down)" disabled={!hasText} onClick={() => fmt(undefined, (p) => setAttr(p, "lvl", Math.min(8, Number(p.attrs.lvl ?? 0) + 1)))}><ListIndentIncrease size={15} /></B>
        <B title="Line spacing" menu disabled={!hasText} onClick={(e) => deckMenuFrom(e, [1, 1.15, 1.5, 2, 2.5, 3].map((v) => ({ label: `${cur0?.para.line.pct !== undefined && Math.abs(cur0.para.line.pct - v) < 0.01 ? "✓\u00a0" : "\u2003\u00a0"}${v === 1 ? "Single" : v === 2 ? "Double" : String(v)}`, onClick: () => fmt(undefined, (p) => put(p, el("a:lnSpc", {}, [el("a:spcPct", { val: Math.round(v * 100000) })]), PPR_ORDER)) })), "Line spacing")}><Rows3 size={15} /></B>
        <B title="Text at the top" disabled={!hasText} on={cur0?.body.anchor === "t"} onClick={() => anchor("t")}><AlignStartVertical size={15} style={{ transform: "rotate(90deg)" }} /></B>
        <B title="Text in the middle" disabled={!hasText} on={cur0?.body.anchor === "ctr"} onClick={() => anchor("ctr")}><AlignCenterVertical size={15} style={{ transform: "rotate(90deg)" }} /></B>
        <B title="Text at the bottom" disabled={!hasText} on={cur0?.body.anchor === "b"} onClick={() => anchor("b")}><AlignEndVertical size={15} style={{ transform: "rotate(90deg)" }} /></B>
        <B title="When the words don't fit" menu disabled={!hasText} onClick={(e) => deckMenuFrom(e, ([["none", "Leave them as they are"], ["shrink", "Shrink the text"], ["grow", "Grow the box to fit"]] as const).map(([how, label]) => ({
          label: `${(cur0?.body.autofit === "norm" ? "shrink" : cur0?.body.autofit === "shape" ? "grow" : "none") === how ? "✓\u00a0" : "\u2003\u00a0"}${label}`,
          onClick: () => { const t = textNow(); let p = latest.current; for (const k of t ? [t.key] : textShapesNow().map((s) => s.key)) p = E.setAutofit(p, part, k, how); commit(p); if (t) rebuildText(p, t); },
        })), "Fit")}><Shrink size={15} /></B>
        <span className="pptx-tb-sep" />
        <B title="Shape fill" disabled={!hasShape} onClick={(e) => openPalette("fill", e)}><span className="pptx-tb-color"><PaintBucket size={15} /><i style={{ background: cur0?.shape.kind === "sp" && cur0.shape.fill.kind === "solid" ? cur0.shape.fill.color : "transparent" }} /></span></B>
        <SplitButton label="Outline colour" disabled={!hasShape} onMouseDown={keep} onClick={(e) => openPalette("line", e)}
          icon={<span className="pptx-tb-color"><Square size={15} /><i style={{ background: cur0?.shape.kind === "sp" && cur0.shape.line ? cur0.shape.line.color : "transparent" }} /></span>}
          menuLabel="Outline: width, dashes, none" items={() => stamp(lineItems())} />
        <M wrap={stamp} title="Arrange: order, rotate, flip" menu="Arrange" disabled={!hasShape} items={arrangeItems} icon={<Layers size={15} />} />
        <B title="Align left (to the slide, or to each other)" disabled={!hasShape} onClick={() => align("l")}><AlignStartHorizontal size={15} style={{ transform: "rotate(-90deg)" }} /></B>
        <B title="Centre" disabled={!hasShape} onClick={() => align("c")}><AlignCenterHorizontal size={15} style={{ transform: "rotate(-90deg)" }} /></B>
        <B title="Align right" disabled={!hasShape} onClick={() => align("r")}><AlignEndHorizontal size={15} style={{ transform: "rotate(-90deg)" }} /></B>
        <B title="Align top" disabled={!hasShape} onClick={() => align("t")}><AlignStartHorizontal size={15} /></B>
        <B title="Middle" disabled={!hasShape} onClick={() => align("m")}><AlignCenterHorizontal size={15} /></B>
        <B title="Align bottom" disabled={!hasShape} onClick={() => align("b")}><AlignEndHorizontal size={15} /></B>
        {(isTable || text?.cell) && <M wrap={stamp} title="Table: rows and columns" menu="Table" items={tableItems} icon={<Table size={15} />} />}
        {isChart && <B title="Chart: data, type, titles, legend (double-click it)" onClick={() => { void openChart(selNow()[0]); }}><BarChart3 size={15} /></B>}
        <B title="Delete" keys="⌫" disabled={!sel.length} onClick={removeSel}><Trash2 size={15} /></B>
        <span className="pptx-tb-sep" />
        <B title="Find and replace" keys="⌘F" on={!!finder} onClick={() => (finder ? closeFind() : openFind(false))}><Search size={15} /></B>
        <input ref={imgInput} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp,image/bmp" onChange={(e) => { const f = e.target.files?.[0], target = picFor.current; picFor.current = null; e.target.value = ""; if (f) addPicture(f, f.name, undefined, target); }} />
      </div>
      {finder && (
        <div className="pptx-find" role="search" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); closeFind(); } }}>
          <input ref={findInput} className="input sm" placeholder="Find" value={finder.q} aria-label="Find" onChange={(e) => setFinder({ ...finder, q: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); } }} />
          <span className="mono dim small pptx-find-n">{finder.q ? (hit ? `${hi + 1} of ${hits.length} · slide ${hit.slide + 1}${hit.notes ? ", notes" : ""}` : "none") : ""}</span>
          <IconButton label="Match case" onClick={() => setFinder({ ...finder, caseful: !finder.caseful })} pressed={finder.caseful} icon={<CaseSensitive size={15} />} />
          <IconButton label="Whole words only" onClick={() => setFinder({ ...finder, words: !finder.words })} pressed={finder.words} icon={<WholeWord size={15} />} />
          <IconButton label="Previous" keys="⇧↵" disabled={!hits.length} onClick={() => step(-1)} icon={<ChevronUp size={15} />} />
          <IconButton label="Next" keys="↵" disabled={!hits.length} onClick={() => step(1)} icon={<ChevronDown size={15} />} />
          <input ref={byInput} className="input sm" placeholder="Replace with" value={finder.by} aria-label="Replace with" onChange={(e) => setFinder({ ...finder, by: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); replaceOne(); } }} />
          <button className="btn sm" disabled={!hit} onClick={replaceOne}>Replace</button>
          <button className="btn sm" disabled={!hits.length} onClick={replaceEvery}>Replace all</button>
          <IconButton label="Close" keys="Esc" onClick={closeFind} icon={<Close size={14} />} />
        </div>
      )}
      <div className={`deck-grid locked pptx-grid ${side ? "with-cm" : ""}`}>
        <div className="deck-rail">
          {info.slides.map((s, i) => [
            info.sections.has(i) && <button key={`sec${i}`} className="pptx-section mono" title="A section: click to rename it (right-click a slide for more)" onClick={() => renameSectionAt(i)}>{info.sections.get(i) || "Section"}</button>,
            <button key={s.part} className={`deck-thumb ${i === cur ? "on" : ""} ${s.hidden ? "pptx-hidden" : ""} ${drag !== null && drag !== i ? "droppable" : ""}`} onClick={() => goSlide(i)}
              onContextMenu={(e) => { e.preventDefault(); slideMenu(i, e.clientX, e.clientY); }} title={s.hidden ? "Hidden in the slide show" : `Slide ${i + 1}`}
              draggable onDragStart={(e) => { setDrag(i); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/bwos-slide", String(i)); }} onDragEnd={() => setDrag(null)}
              onDragOver={(e) => { if (drag !== null) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (drag !== null && drag !== i) { commit(E.moveSlide(latest.current, drag, i)); goSlide(i); } setDrag(null); }}>
              <span className="mono">{String(i + 1).padStart(2, "0")}{s.hidden && <EyeOff size={9} />}</span>
              <SlideView model={slideModel(pkg, i)} width={136} media={media} />
            </button>,
          ])}
          <button className="btn sm deck-add" onClick={() => addSlide()}><Plus size={12} /> Slide</button>
        </div>
        <div className="deck-stage" onPointerDown={(e) => { if (e.target === e.currentTarget) { stopText(); setSel([]); } }}
          onDragOver={(e) => { if ([...e.dataTransfer.items].some((i) => i.kind === "file" && i.type.startsWith("image/"))) e.preventDefault(); }}
          onDrop={(e) => {
            // pictures dropped on the slide go onto it, where they're let go; anything else goes on to the Library (App.tsx)
            const pics = [...e.dataTransfer.files].filter((f) => /^image\/(png|jpeg|gif|webp|bmp)$/.test(f.type));
            if (!pics.length) return;
            e.preventDefault();
            const r = canvasRef.current?.getBoundingClientRect(), k = r ? r.width / info.w : 1;
            const at = r ? { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k } : undefined;
            pics.forEach((f, n) => { void addPicture(f, f.name, at && { x: at.x + n * 18, y: at.y + n * 18 }); });
          }}>
          <div ref={stageRef} className="pptx-measure" />
          {stageW > 0 && <div ref={canvasRef} className="deck-canvas pptx-canvas" style={{ width: stageWidth, maxWidth: "none" }}>
            <Stage model={model} width={stageWidth} media={media} sel={sel} text={text} api={api} readOnly={false} editingParas={editParas} onText={onText} textVersion={textVersion} cropping={croppingKey} part={part} />
          </div>}
          <div className="deck-stage-acts" style={{ width: Math.min(stageWidth, Math.max(200, stageW - 8)), maxWidth: "none" }}>
            <IconButton label="Move this slide up" disabled={cur === 0} onClick={() => { commit(E.moveSlide(latest.current, cur, cur - 1)); goSlide(cur - 1); }} icon={<ArrowUp size={14} />} />
            <IconButton label="Move this slide down" disabled={cur >= info.slides.length - 1} onClick={() => { commit(E.moveSlide(latest.current, cur, cur + 1)); goSlide(cur + 1); }} icon={<ArrowDown size={14} />} />
            <IconButton label="Duplicate this slide" onClick={() => { commit(E.duplicateSlide(latest.current, cur)); goSlide(cur + 1); }} icon={<Copy size={13} />} />
            <IconButton label={slide.hidden ? "Show this slide in the slide show" : "Hide this slide in the slide show"} onClick={() => commit(E.setHidden(latest.current, cur, !slide.hidden))} icon={slide.hidden ? <Eye size={13} /> : <EyeOff size={13} />} />
            <IconButton label="Delete this slide" disabled={info.slides.length <= 1} onClick={() => { commit(E.deleteSlide(latest.current, cur)); goSlide(Math.min(cur, info.slides.length - 2)); }} icon={<Trash2 size={13} />} />
            <span className="dim small grow">Slide {cur + 1} of {info.slides.length}{slide.hidden ? " · hidden" : ""} · click a selected shape to type in it</span>
            <button className={`btn sm ghost ${side === "helper" ? "on" : ""}`} onClick={() => setSide((s) => (s === "helper" ? null : "helper"))} title="The helper: ask about the deck, tighten a slide, write speaker notes, turn an outline into slides" aria-pressed={side === "helper"}><Sparkles size={12} /></button>
            <button className={`btn sm ghost ${showComments ? "on" : ""}`} onClick={() => setShowComments((x) => !x)} title="Comments on this slide (⌥⌘M for a new one)" aria-pressed={showComments}><MessageSquare size={12} /> {comments.length || ""}</button>
            <select className="select sm" value={String(zoom)} onChange={(e) => setZoom(e.target.value === "fit" ? "fit" : Number(e.target.value))} title="Zoom" aria-label="Zoom">
              <option value="fit">Fit</option>{[0.5, 0.75, 1, 1.25, 1.5, 2].map((z) => <option key={z} value={String(z)}>{z * 100}%</option>)}
            </select>
          </div>
          <label className="pptx-notes field" style={{ maxWidth: Math.min(stageWidth, Math.max(200, stageW - 8)) }}>
            <span className="label">Speaker notes <span className="dim">never on the slide</span></span>
            <textarea ref={notesRef} className="input" rows={4} value={notesText(pkg, part)} placeholder="What you'll say over this slide" onChange={(e) => { try { commit(E.setNotes(latest.current, part, e.target.value), "notes:" + part); } catch (err: any) { toast(d, err?.message ?? String(err), true); } }} />
          </label>
        </div>
        {side && (
          <div className="pptx-side">
            <PanelHead tabs={{ label: "Beside the slide", value: side, onChange: setSide, items: [{ id: "helper", label: <><Sparkles size={12} aria-hidden /> Helper</> },
              { id: "comments", label: <><MessageSquare size={12} aria-hidden /> Comments{comments.length ? <span className="mono dim"> {comments.filter((c) => !c.done).length}</span> : null}</> }] }}
              onClose={() => { setSide(null); setDraft(null); }} closeLabel="Close the panel" />
            {side === "helper" && <aside className="pptx-cpanel pptx-hpanel" aria-label="Helper">
              <HelperPanel pkg={pkg} latest={() => latest.current} settle={settleTyping} install={installHelper} cur={cur} sel={sel} name={file.meta.name} loc={file.meta.loc} shown={side === "helper"} onError={(m) => toast(d, m, true)} />
            </aside>}
        {showComments && <CommentsPanel part={part} comments={comments} names={shapeNames} picked={pickedIds} draft={draft} onDraft={setDraft} onClose={() => { setShowComments(false); setDraft(null); }}
          onAdd={(dr, words) => { if (commentAct((p) => { if (slideNow(p, dr.part) < 0) throw new Error("That slide isn't in the presentation any more, so the comment wasn't added."); return C.addComment(p, dr.part, words, OWNER, dr.shape)[0]; })) setDraft(null); }}
          onReply={(id, words) => commentAct((p) => C.addReply(p, partRef.current, id, words, OWNER)[0])}
          onEdit={(id, words) => commentAct((p) => C.editComment(p, partRef.current, id, words, OWNER))}
          onResolve={(id, done) => commentAct((p) => C.setResolved(p, partRef.current, id, done))}
          onDelete={(id) => commentAct((p) => C.deleteComment(p, partRef.current, id))}
          onPick={(id) => { const k = E.keyOfId(xmlOf(latest.current, partRef.current)!, id); if (k !== null) { stopText(); setSel([k]); } else toast(d, "That shape isn't on this slide any more.", true); }} />}
          </div>
        )}
      </div>
      {palette && model?.scheme && <Palette at={palette} scheme={model.scheme} map={model.map ?? {}} none={palette.kind === "fill" ? "No fill" : palette.kind === "line" ? "No outline" : palette.kind === "mark" ? "No highlight" : undefined} onPick={onColor} onClose={() => setPalette(null)} />}
      {chartFor && <ChartPanel key={`${chartFor.t.part}#${chartFor.t.ids[0]}`} info={chartFor.info} onApply={applyChart} onClose={() => setChartFor(null)} />}
      {picking && <LibraryPicker onPick={(p, name) => { void addPicture(dataBlob(p.src), name); }} onClose={() => setPicking(false)} />}
      {presenting !== null && <Present pkg={pkg} start={presenting} media={media} presenter={presenter} onClose={(n) => { setPresenting(null); goSlide(n); if (presenter && presenter !== window) presenter.close(); setPresenter(null); }} />}
    </div>
  );
}
// a match's place in the drawn slide: its shape's (or cell's) paragraph, then characters as find counts them (a line
// break or a kept piece is one; a bullet and the zero-width filler of an empty line (data-zw) are none; a zero-width
// space in the words is a character like any other)
function hitRange(root: HTMLElement, h: F.Hit): globalThis.Range | null {
  const holder = h.cell ? root.querySelector(`[data-key="${h.key}"] [data-cell="${h.cell}"]`) : root.querySelector(`[data-body="${h.key}"]`);
  const para = holder?.querySelectorAll<HTMLElement>("[data-para]")[h.para];
  if (!para) return null;
  const spot = (o: number, end: boolean) => {
    let left = o, found: [Node, number] | null = null;
    const walk = (n: Node) => {
      if (found) return;
      if (n.nodeType === 3) { const real = (n as Text).data.length; if (left < real || (end && left === real)) found = [n, left]; else left -= real; return; }
      const e = n as HTMLElement;
      if (e.dataset?.bu !== undefined || e.dataset?.zw !== undefined) return;
      if (e.nodeName === "BR" || e.dataset?.raw !== undefined) { left -= 1; return; }
      n.childNodes.forEach(walk);
    };
    walk(para);
    return found as [Node, number] | null;
  };
  const a = spot(h.from, false), b = spot(h.to, true);
  if (!a || !b) return null;
  const r = document.createRange();
  r.setStart(...a); r.setEnd(...b);
  return r;
}
const altOf = (pkg: Pkg, part: string, key: string) => { const f = E.find(xmlOf(pkg, part)!, key); return (f && deepFirst(f.el, "p:cNvPr")?.attrs.descr) || ""; };
const deepFirst = (x: import("./xml").X, tag: string) => deepAll(x, tag)[0];
const dataBlob = (src: string) => { const bin = atob(src.slice(src.indexOf(",") + 1)); return new Blob([Uint8Array.from(bin, (c) => c.charCodeAt(0))], { type: src.slice(5, src.indexOf(";")) }); };

/** What a deck has that's kept as it is but not drawn as itself (said once, on open). */
function countUnknown(pkg: Pkg): string[] {
  const n = { charts: 0, diagrams: 0, objects: 0, media: 0, animations: 0, transitions: 0 };
  for (const s of slideRefs(pkg)) {
    const x = xmlOf(pkg, s.part);
    if (!x) continue;
    const str = JSON.stringify(x);
    n.charts += (str.match(/"cx:chart"/g) ?? []).length; // (c: charts are edited: chart-edit.ts; Office 2016's cx: kinds are kept)
    n.diagrams += (str.match(/"dgm:relIds"/g) ?? []).length;
    n.objects += (str.match(/"p:oleObj"/g) ?? []).length;
    n.media += (str.match(/"a:videoFile"|"a:audioFile"/g) ?? []).length;
    if (at(x, "p:timing")) n.animations++;
    if (first(x, "p:transition") || str.includes('"p:transition"')) n.transitions++;
  }
  const say = (k: number, one: string, many: string) => (k ? (k === 1 ? one : many.replace("#", String(k))) : null);
  return [say(n.charts, "a chart of a newer kind (waterfall, treemap and the like)", "# charts of newer kinds (waterfall, treemap and the like)"), say(n.diagrams, "a SmartArt diagram", "# SmartArt diagrams"), say(n.objects, "an embedded object", "# embedded objects"), say(n.media, "a video or sound", "# videos or sounds"),
    say(n.animations, "animations on a slide", "animations on # slides"), say(n.transitions, "a slide transition", "# slide transitions")].filter((x): x is string => !!x);
}

// ── Present: full screen, only the slides the show includes ──
function Present({ pkg, start, media, onClose, presenter }: { pkg: Pkg; start: number; media: MediaUrl; onClose: (n: number) => void; presenter?: Window | null }) {
  const info = deckInfo(pkg);
  const order = info.slides.map((s, i) => ({ s, i })).filter((x) => !x.s.hidden || x.i === start).map((x) => x.i);
  const anims = useMemo(() => info.slides.map((s) => slideAnim(xmlOf(pkg, s.part))), [pkg]);
  // where the show is: which slide, and how many of its animation steps have played
  const [pos, setPos] = useState(() => { const at = Math.max(0, order.indexOf(start)); return { at, step: anims[order[at]]?.auto ?? 0 }; });
  const at0 = pos.at;
  const [size, setSize] = useState({ w: innerWidth, h: innerHeight });
  const [notes, setNotes] = useState(false);
  const [hint, setHint] = useState(true);
  const el = useRef<HTMLDivElement>(null), cur = useRef(pos);
  cur.current = pos;
  const jump = (n: number) => { const at = Math.max(0, Math.min(order.length - 1, n)); setPos({ at, step: anims[order[at]]?.auto ?? 0 }); };
  // forward plays the slide's next animation step before moving on; back goes to the previous slide fully built
  const next = () => { const { at, step } = cur.current, a = anims[order[at]]; if (a && step < a.steps.length) setPos({ at, step: step + 1 }); else jump(at + 1); };
  const prev = () => { const { at, step } = cur.current, a = anims[order[at]]; if (a && step > (a.auto ?? 0)) setPos({ at, step: step - 1 }); else if (at > 0) setPos({ at: at - 1, step: anims[order[at - 1]]?.steps.length ?? 0 }); };
  const go = (n: number) => (n > cur.current.at ? next() : n < cur.current.at ? prev() : undefined);
  const close = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); onClose(order[cur.current.at] ?? start); };
  useEffect(() => {
    el.current?.requestFullscreen?.().catch(() => {});
    const resize = () => setSize({ w: innerWidth, h: innerHeight });
    const fs = () => { if (!document.fullscreenElement) onClose(order[cur.current.at] ?? start); };
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.closest?.("video, audio")) return; // space and arrows belong to a playing clip's own controls
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) { e.preventDefault(); next(); }
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) { e.preventDefault(); prev(); }
      else if (e.key === "Home") jump(0); else if (e.key === "End") jump(order.length - 1);
      else if (e.key.toLowerCase() === "n") setNotes((x) => !x);
      else if (e.key === "Escape") close();
    };
    addEventListener("resize", resize); addEventListener("keydown", key); document.addEventListener("fullscreenchange", fs);
    // the presenter view's window drives the show with the same keys
    if (presenter && presenter !== window) presenter.addEventListener("keydown", key);
    const t = setTimeout(() => setHint(false), 2800);
    return () => { removeEventListener("resize", resize); removeEventListener("keydown", key); document.removeEventListener("fullscreenchange", fs); if (presenter && presenter !== window) presenter.removeEventListener("keydown", key); clearTimeout(t); };
  }, []);
  const i = order[at0] ?? 0;
  const w = Math.min(size.w, (size.h * info.w) / info.h);
  const text = notesText(pkg, info.slides[i]?.part ?? "");
  const a = anims[i], base = slideModel(pkg, i);
  let model = base;
  if (a?.steps.length || a?.hiddenAtStart.length) {
    const hidden = hiddenAfter(a, pos.step), fresh = new Set(pos.step ? a.steps[pos.step - 1]?.show : []);
    model = { ...base, shapes: base.shapes.filter((s) => s.layer !== 2 || !hidden.has(s.id)).map((s) => (s.layer === 2 && fresh.has(s.id) ? { ...s, fade: true } : s)) };
  }
  return (
    <div ref={el} className="deck-present pptx-present" onClick={(e) => {
      // a link in the slide opens in a new tab (web and email addresses only); anywhere else moves the show on
      const link = (e.target as HTMLElement).closest<HTMLElement>("[data-link]")?.dataset.link;
      if (link && E.linkUrl(link)) { window.open(link, "_blank", "noopener,noreferrer"); return; }
      if (e.clientX < innerWidth / 3) prev(); else next();
    }}>
      <Transition key={i} pkg={pkg} index={i}><SlideView model={model} width={w} media={media} play /></Transition>
      {notes && <div className="deck-present-notes" onClick={(e) => e.stopPropagation()}>{text.trim() || "No notes on this slide."}</div>}
      <div className={`deck-present-hint ${hint ? "on" : ""}`}>← → to move · N for notes · Esc to leave · {at0 + 1}/{order.length}</div>
      <button className="deck-present-x" aria-label="Leave the presentation" onClick={(e) => { e.stopPropagation(); close(); }}><Close size={18} /></button>
      {presenter && <PresenterView win={presenter} pkg={pkg} media={media} slide={i} next={order[at0 + 1] ?? null} at={at0} of={order.length} step={pos.step} steps={a?.steps.length ?? 0} notes={text} onPrev={prev} onNext={next} onEnd={close} />}
    </div>
  );
}

// The presenter view: in a window of its own (the speaker's screen) while the show fills the other: this slide, the
// next one, the notes in large type, a timer, and the controls. Drawn into that window from this same page (a portal),
// so it's always in step; the page's styles are copied in once, so it wears the skin.
function PresenterView({ win, pkg, media, slide, next, at, of, step, steps, notes, onPrev, onNext, onEnd }: {
  win: Window; pkg: Pkg; media: MediaUrl; slide: number; next: number | null; at: number; of: number; step: number; steps: number; notes: string; onPrev: () => void; onNext: () => void; onEnd: () => void;
}) {
  const here = win === window; // no window of its own (pop-ups blocked): drawn over this page
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [size, setSize] = useState({ w: win.innerWidth, h: win.innerHeight });
  const [clock, setClock] = useState({ start: Date.now(), paused: 0, now: Date.now() });
  useEffect(() => {
    const tick = setInterval(() => setClock((c) => ({ ...c, now: Date.now() })), 500);
    const resize = () => setSize({ w: win.innerWidth, h: win.innerHeight });
    win.addEventListener("resize", resize);
    if (here) return () => { win.removeEventListener("resize", resize); clearInterval(tick); };
    const doc = win.document;
    doc.title = "Presenter view";
    for (const n of document.querySelectorAll('style, link[rel="stylesheet"]')) doc.head.appendChild(n.cloneNode(true));
    doc.documentElement.className = document.documentElement.className;
    doc.documentElement.style.cssText = document.documentElement.style.cssText;
    for (const a of document.documentElement.getAttributeNames()) if (a.startsWith("data-")) doc.documentElement.setAttribute(a, document.documentElement.getAttribute(a) ?? "");
    doc.body.className = "pptx-presenter-body";
    const root = doc.createElement("div");
    doc.body.replaceChildren(root);
    setHost(root);
    resize();
    return () => { win.removeEventListener("resize", resize); clearInterval(tick); };
  }, [win]);
  if (!host && !here) return null;
  const ms = (clock.paused || clock.now) - clock.start, sec = Math.max(0, Math.floor(ms / 1000));
  const time = `${Math.floor(sec / 3600) ? `${Math.floor(sec / 3600)}:` : ""}${String(Math.floor(sec / 60) % 60).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  const info = deckInfo(pkg), mainW = Math.min(size.w * 0.6, ((size.h - 150) * info.w) / info.h), sideW = Math.min(size.w - mainW - 56, 420);
  const view = (
    <div className={`pptx-presenter ${here ? "here" : ""}`} onClick={(e) => e.stopPropagation()}>
      <div className="pptx-presenter-bar">
        <span className="mono">{at + 1} / {of}{steps ? ` · step ${step} of ${steps}` : ""}</span>
        <span className="mono pptx-presenter-time">{time}</span>
        <IconButton label={clock.paused ? "Carry on timing" : "Pause the timer"} onClick={() => setClock((c) => (c.paused ? { start: c.start + (Date.now() - c.paused), paused: 0, now: Date.now() } : { ...c, paused: Date.now() }))} icon={clock.paused ? <Play size={15} /> : <Pause size={15} />} />
        <IconButton label="Start the timer again" onClick={() => setClock({ start: Date.now(), paused: 0, now: Date.now() })} icon={<RotateCcw size={14} />} />
        <span className="grow" />
        <button className="btn sm" onClick={onPrev}>← Back</button>
        <button className="btn sm primary" onClick={onNext}>Next →</button>
        <button className="btn sm ghost" onClick={onEnd}>End show</button>
      </div>
      <div className="pptx-presenter-main">
        <div><span className="label">Now</span><SlideView model={slideModel(pkg, slide)} width={mainW} media={media} /></div>
        <div className="pptx-presenter-side" style={{ width: sideW }}>
          <span className="label">Next</span>
          {next !== null ? <SlideView model={slideModel(pkg, next)} width={sideW} media={media} /> : <div className="pptx-presenter-end" style={{ height: (sideW * info.h) / info.w }}>End of the show</div>}
          <span className="label">Notes</span>
          <div className="pptx-presenter-notes">{notes.trim() || "No notes on this slide."}</div>
        </div>
      </div>
    </div>
  );
  return here ? view : createPortal(view, host!);
}
// a slide's own transition (p:transition), played the simple way: a fade, push, wipe or cut, at its speed
function Transition({ pkg, index, children }: { pkg: Pkg; index: number; children: React.ReactNode }) {
  const t = transitionOf(pkg, index);
  return <div className={`pptx-trans ${t.kind}`} style={{ animationDuration: `${t.ms}ms` }}>{children}</div>;
}
export function transitionOf(pkg: Pkg, index: number): { kind: string; ms: number } {
  const s = slideRefs(pkg)[index], x = s ? xmlOf(pkg, s.part) : undefined;
  const tr = x ? first(x, "p:transition") ?? at(first(x, "mc:AlternateContent"), "mc:Fallback", "p:transition") ?? first(first(first(x, "mc:AlternateContent"), "mc:Choice"), "p:transition") : undefined;
  if (!tr) return { kind: "none", ms: 0 };
  const kind = (tr.kids.find((k) => typeof k !== "string") as import("./xml").X | undefined)?.tag.replace(/^p\d*:/, "") ?? "fade";
  const ms = Number(tr.attrs["p14:dur"] ?? tr.attrs.dur ?? 0) || (tr.attrs.spd === "fast" ? 300 : tr.attrs.spd === "slow" ? 1000 : 600);
  return { kind: /^(push|cover|pull|wipe|split|reveal)$/.test(kind) ? "push" : /^(cut)$/.test(kind) ? "none" : "fade", ms };
}
