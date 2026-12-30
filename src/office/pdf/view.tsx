// The viewing half of the PDF editor (pdf.js): opening a document, drawing a page to a canvas at the screen's pixel
// ratio, its selectable text layer, search hits, and thumbnails.
// Rules it keeps:
//  - Nothing is fetched from a CDN: the worker is a chunk of the app, and the fonts, character maps and decoders come
//    from /pdfjs/ (copied out of the package by vite.config.ts).
//  - Only pages near the viewport hold a canvas; one that scrolls far away gives its memory back.
//  - A broken or locked file ends in a plain sentence, never a blank page.
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";
import { norm, type Box } from "./model.ts";
import { matcher } from "./terms.ts";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
const ASSETS = "/pdfjs/";
export type Pdf = pdfjs.PDFDocumentProxy;
export type Loaded = { pdf: Pdf; pages: { box: Box; rotate: number }[]; password?: string; producer: string; /** shown from a copy written again because its structure couldn't be read (index.tsx) */ repaired?: boolean };

/** Open a PDF for viewing. `ask` is called when it needs a password (again = the last one was wrong); null gives up. */
export async function openPdf(bytes: Uint8Array, ask: (again: boolean) => Promise<string | null>): Promise<Loaded> {
  const task = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js takes the buffer for its worker; the editor keeps its own copy for saving
    cMapUrl: `${ASSETS}cmaps/`, cMapPacked: true, standardFontDataUrl: `${ASSETS}standard_fonts/`, wasmUrl: `${ASSETS}wasm/`, iccUrl: `${ASSETS}iccs/`,
    enableXfa: false,
  });
  let password: string | undefined, gaveUp = false;
  task.onPassword = (update: (pw: string) => void, reason: number) => {
    void ask(reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD).then((pw) => { if (pw === null) { gaveUp = true; void task.destroy(); } else { password = pw; update(pw); } });
  };
  let pdf: Pdf;
  try { pdf = await task.promise; }
  catch (e: any) {
    if (gaveUp) throw Object.assign(new Error("This PDF needs its password to open."), { code: "password" });
    const name = String(e?.name ?? "");
    throw new Error(name === "InvalidPDFException" ? "This file isn't a PDF that can be read: it's damaged or it isn't really a PDF."
      : name === "PasswordException" ? "This PDF needs its password to open."
      : `This PDF couldn't be opened (${String(e?.message ?? e).slice(0, 160)}).`);
  }
  if (!pdf.numPages) throw new Error("This PDF has no pages.");
  const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => { const p = await pdf.getPage(i + 1); return { box: p.view as Box, rotate: norm(p.rotate) }; }));
  const meta = await pdf.getMetadata().catch(() => null);
  return { pdf, pages, password, producer: String((meta?.info as any)?.Producer ?? "") };
}

// ── Text (for the text layer and for search) ─────────────
export type PageText = { content: Awaited<ReturnType<pdfjs.PDFPageProxy["getTextContent"]>>; text: string; starts: number[] };
const texts = new WeakMap<Pdf, Map<number, Promise<PageText>>>();
/** A page's text: the items the text layer is built from, and one string over them (a space where a line ends) to search. */
export function pageText(pdf: Pdf, index: number): Promise<PageText> {
  let m = texts.get(pdf);
  if (!m) texts.set(pdf, (m = new Map()));
  let p = m.get(index);
  if (!p) {
    p = pdf.getPage(index + 1).then((page) => page.getTextContent()).then((content) => {
      let text = ""; const starts: number[] = [];
      for (const it of content.items as { str?: string; hasEOL?: boolean }[]) {
        if (it.str === undefined) continue; // marked-content markers make no text and no span
        starts.push(text.length);
        text += it.str + (it.hasEOL ? " " : "");
      }
      return { content, text, starts };
    });
    m.set(index, p);
  }
  return p;
}
export type Hit = { start: number; end: number };
/** Where `query` appears on a page, ignoring case (`whole`: as whole words, the way a redaction search matches). */
export function findIn(t: PageText, query: string, whole = false): Hit[] {
  const out: Hit[] = [];
  if (!query.trim()) return out;
  if (whole) return matcher([query]).spans(t.text).slice(0, 2000).map(([start, end]) => ({ start, end }));
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "giu");
  for (let m = re.exec(t.text); m && out.length < 2000; m = re.exec(t.text)) { if (!m[0].length) { re.lastIndex++; continue; } out.push({ start: m.index, end: m.index + m[0].length }); }
  return out;
}

// ── A page's pixels ──────────────────────────────────────
const MAX_PIXELS = 16_000_000; // per canvas: phones refuse bigger ones; a huge zoom draws a little softer instead
/** The page drawn to a canvas. `show` false = it's far from the viewport: the canvas is dropped. */
export const PageCanvas = memo(function PageCanvas({ pdf, index, scale, turn, show, onDrawn }: { pdf: Pdf | null; index: number; scale: number; turn: number; show: boolean; onDrawn?: () => void }) {
  const holder = useRef<HTMLDivElement>(null), drawn = useRef(false);
  useEffect(() => {
    const el = holder.current;
    if (!el) return;
    if (!show || !pdf) { for (const c of el.querySelectorAll("canvas")) c.width = c.height = 0; el.replaceChildren(); drawn.current = false; return; }
    let dead = false, task: pdfjs.RenderTask | null = null;
    const timer = window.setTimeout(async () => { // a zoom in progress doesn't redraw at every step
      try {
        const page = await pdf.getPage(index + 1);
        if (dead) return;
        const vp = page.getViewport({ scale, rotation: turn });
        let k = Math.min(window.devicePixelRatio || 1, 3);
        if (vp.width * vp.height * k * k > MAX_PIXELS) k = Math.sqrt(MAX_PIXELS / (vp.width * vp.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(vp.width * k)); canvas.height = Math.max(1, Math.floor(vp.height * k));
        task = page.render({ canvas, viewport: vp, transform: k !== 1 ? [k, 0, 0, k, 0, 0] : undefined });
        await task.promise;
        if (dead) { canvas.width = canvas.height = 0; return; }
        for (const c of el.querySelectorAll("canvas")) c.width = c.height = 0;
        el.replaceChildren(canvas);
        drawn.current = true;
        onDrawn?.();
      } catch (e: any) {
        if (dead || e?.name === "RenderingCancelledException") return;
        el.replaceChildren(Object.assign(document.createElement("div"), { className: "pdf-page-error", textContent: "This page couldn't be drawn." }));
      }
    }, drawn.current ? 160 : 0);
    return () => { dead = true; clearTimeout(timer); task?.cancel(); };
  }, [pdf, index, scale, turn, show]);
  return <div className="pdf-canvas" ref={holder} aria-hidden />;
});

/** The selectable text over a page, plus the search hits on it (`hits`; `current` = the one "next" stopped on). */
export const PageTextLayer = memo(function PageTextLayer({ pdf, index, turn, show, hits, current }: { pdf: Pdf | null; index: number; turn: number; show: boolean; hits?: Hit[]; current?: number }) {
  const ref = useRef<HTMLDivElement>(null), made = useRef<{ divs: HTMLElement[]; text: PageText } | null>(null);
  const [ready, setReady] = useState(0);
  const [rects, setRects] = useState<{ l: number; t: number; w: number; h: number; on: boolean }[]>([]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    made.current = null; el.replaceChildren();
    if (!show || !pdf) return;
    let dead = false, layer: pdfjs.TextLayer | null = null;
    (async () => {
      try {
        const page = await pdf.getPage(index + 1), text = await pageText(pdf, index);
        if (dead) return;
        layer = new pdfjs.TextLayer({ textContentSource: text.content, container: el, viewport: page.getViewport({ scale: 1 / (page.userUnit || 1), rotation: turn }) }); // (in user units, like the page box: a /UserUnit page isn't bigger here)
        await layer.render();
        if (dead) return;
        el.append(Object.assign(document.createElement("div"), { className: "endOfContent" }));
        made.current = { divs: layer.textDivs, text };
        setReady((n) => n + 1);
      } catch { /* a page without readable text simply has no text layer */ }
    })();
    // while text is being selected, a catch-all sits under the pointer so the selection doesn't leap to the end of the
    // page whenever the pointer crosses the space between two lines (the way pdf.js's own viewer does it)
    const end = () => el.querySelector<HTMLElement>(".endOfContent");
    const down = (e: PointerEvent) => {
      const c = end();
      if (!c) return;
      if (e.target !== el && !turn) { const b = el.getBoundingClientRect(); c.style.top = `${(Math.max(0, (e.clientY - b.top) / b.height) * 100).toFixed(2)}%`; }
      c.classList.add("active");
    };
    const up = () => { const c = end(); if (c) { c.style.top = ""; c.classList.remove("active"); } };
    el.addEventListener("pointerdown", down); document.addEventListener("pointerup", up);
    return () => { dead = true; layer?.cancel(); el.removeEventListener("pointerdown", down); document.removeEventListener("pointerup", up); };
  }, [pdf, index, turn, show]);

  // search hits → rectangles, as fractions of the page so they hold through a zoom
  useLayoutEffect(() => {
    const el = ref.current, m = made.current, page = el?.parentElement;
    if (!el || !m || !page || !hits?.length) { setRects((r) => (r.length ? [] : r)); return; }
    const box = page.getBoundingClientRect(), out: typeof rects = [];
    const locate = (pos: number, end: boolean): [Node, number] | null => {
      let i = m.text.starts.length - 1;
      while (i > 0 && m.text.starts[i] > pos - (end ? 1 : 0)) i--;
      const node = m.divs[i]?.firstChild;
      return node ? [node, Math.min(pos - m.text.starts[i], node.textContent?.length ?? 0)] : null;
    };
    hits.forEach((h, n) => {
      const a = locate(h.start, false), b = locate(h.end, true);
      if (!a || !b) return;
      try {
        const range = document.createRange();
        range.setStart(a[0], a[1]); range.setEnd(b[0], b[1]);
        for (const r of range.getClientRects()) if (r.width > 0.5 && r.height > 0.5) out.push({ l: (r.left - box.left) / box.width, t: (r.top - box.top) / box.height, w: r.width / box.width, h: r.height / box.height, on: n === current });
      } catch { /* offsets that no longer fit the layer */ }
    });
    setRects(out);
  }, [ready, hits, current]);

  return (
    <>
      <div className="textLayer" ref={ref} />
      {rects.length > 0 && <div className="pdf-hits" aria-hidden>{rects.map((r, i) => <i key={i} className={r.on ? "on" : ""} style={{ left: `${r.l * 100}%`, top: `${r.t * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }} />)}</div>}
    </>
  );
});

/** A small picture of a page, drawn when it scrolls into its rail. */
export const Thumb = memo(function Thumb({ pdf, index, turn, box, width = 112 }: { pdf: Pdf | null; index: number; turn: number; box: Box; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const side = norm(turn) % 180 !== 0, w = box[2] - box[0], h = box[3] - box[1], ratio = side ? w / h : h / w;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: "300px" });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el || !near || !pdf) return;
    let dead = false, task: pdfjs.RenderTask | null = null;
    (async () => {
      try {
        const page = await pdf.getPage(index + 1);
        if (dead) return;
        const k = Math.min(window.devicePixelRatio || 1, 2), vp = page.getViewport({ scale: (width * k) / (side ? h : w), rotation: turn });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.floor(vp.width)); canvas.height = Math.max(1, Math.floor(vp.height));
        task = page.render({ canvas, viewport: vp });
        await task.promise;
        if (!dead) el.replaceChildren(canvas);
      } catch { /* a thumbnail that fails stays blank */ }
    })();
    return () => { dead = true; task?.cancel(); };
  }, [pdf, index, turn, near, width]);
  return <div className="pdf-thumb-img" ref={ref} style={{ width, height: Math.round(width * ratio) }} />;
});
