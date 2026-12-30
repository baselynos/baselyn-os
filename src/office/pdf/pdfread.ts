// A second reader, for checking a redaction and for turning a page into a picture: pdf.js, which shares nothing with
// content.ts (the redaction's own interpreter), so a blind spot there can't hide from the check. It runs in the PDF
// worker (drawing on an OffscreenCanvas; pdf.js's parser in a worker of its own, started from there), on the main
// thread when there is no worker (or the browser can't start one from a worker), and in Node for the tests (pdf.js
// picks @napi-rs/canvas itself there).
import { MAIN_THREAD } from "./signals.ts";

/** A run of text pdf.js found, as the four corners of its box in the page's user space (baseline at the font's descent
 *  to its ascent, as pdf.js measures them). */
export type ReadText = { str: string; quad: [number, number][] };
/** A page drawn into pixels, unrotated: pixel (0, 0) is the top left of `view` (the crop box, user space), and `scale`
 *  is pixels per unit of user space (a page's /UserUnit included, §14.11.1: a unit can be bigger than a point). */
export type ReadImage = { w: number; h: number; rgba: Uint8ClampedArray; view: [number, number, number, number]; scale: number };
export type ReadDoc = {
  count: number;
  text(i: number): Promise<ReadText[]>;
  /** `annotations`: draw the annotations' appearances too; `allLayers`: every optional-content layer on, hidden or not. */
  /** `turned`: drawn at the page's own /Rotate, as a reader shows it (otherwise unturned, so pixels line up with user
   *  space) */
  render(i: number, o: { scale: number; annotations: boolean; allLayers: boolean; turned?: boolean }): Promise<ReadImage>;
  close(): Promise<void>;
};
export type Reader = { open(bytes: Uint8Array, password?: string): Promise<ReadDoc> };

/** The most a page is drawn at, in pixels and on its longest side (canvases, the browser's and Skia's, refuse more). */
export const MAX_PIXELS = 32_000_000, MAX_SIDE = 16_000;
// ── pdf.js, set up for where this runs ────────────────────
type Lib = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
const isNode = typeof process !== "undefined" && !!process.versions?.node && typeof window === "undefined";
const noDom = typeof document === "undefined";
let lib: Promise<Lib> | null = null, workerUrl = "";
function pdfjs(): Promise<Lib> {
  lib ??= (async () => {
    // (pdf.js's parser can't share the PDF worker: loaded into a worker, it takes over that worker's messages)
    if (!isNode && noDom && typeof Worker === "undefined") throw Object.assign(new Error("This browser can't start pdf.js inside the PDF worker."), { code: MAIN_THREAD }); // (runOps runs it on the page's thread: signals.ts)
    const m = await import("pdfjs-dist/legacy/build/pdf.mjs");
    if (!isNode) workerUrl = (await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker&url")).default;
    if (!isNode && !noDom && !m.GlobalWorkerOptions.workerSrc) m.GlobalWorkerOptions.workerSrc = workerUrl;
    return m;
  })();
  return lib;
}
/** Canvases for pdf.js where there is no document: OffscreenCanvas (the same calls pdf.js's own factory makes). */
class OffscreenFactory {
  constructor(_o?: unknown) { /* pdf.js passes { ownerDocument, enableHWA } */ }
  create(w: number, h: number) { const canvas = new OffscreenCanvas(w, h); return { canvas, context: canvas.getContext("2d", { willReadFrequently: true }) }; }
  reset(cc: { canvas: OffscreenCanvas }, w: number, h: number) { cc.canvas.width = w; cc.canvas.height = h; }
  destroy(cc: { canvas: OffscreenCanvas | null; context: unknown }) { if (cc.canvas) cc.canvas.width = cc.canvas.height = 0; cc.canvas = null; cc.context = null; }
}
/** No SVG filters without a document: transfer functions and the like are drawn without them (pdf.js's base factory). */
class NoFilters {
  addFilter() { return "none"; } addHCMFilter() { return "none"; } addAlphaFilter() { return "none"; } addLuminosityFilter() { return "none"; }
  addKnockoutFilter() { return "none"; } addHighlightHCMFilter() { return "none"; } addSelectionHCMFilter() { return "none"; } addSelectionFilter() { return "none"; }
  createSelectionStyle() { return null; } destroy() { /* nothing held */ }
}
const assets = () => (isNode ? decodeURIComponent(new URL("../../../node_modules/pdfjs-dist/", import.meta.url).pathname) : new URL("/pdfjs/", globalThis.location.origin).href);

/** pdf.js as the second reader. */
export const pdfjsReader: Reader = {
  async open(bytes, password) {
    const m = await pdfjs(), base = assets();
    // in a worker, pdf.js is handed its own worker to talk to (left to itself, it looks for a window to start one from)
    // (started through a one-line module that imports it: the way pdf.js itself starts a worker from elsewhere)
    const boot = !isNode && noDom ? URL.createObjectURL(new Blob([`await import(${JSON.stringify(new URL(workerUrl, globalThis.location.href).href)});`], { type: "text/javascript" })) : "";
    const port = boot ? new Worker(boot, { type: "module" }) : null;
    if (port) await new Promise<void>((ok, no) => { // (it says "ready" once it listens: anything sent before that is lost)
      const t = setTimeout(() => no(new Error("pdf.js didn't start.")), 30000);
      port.addEventListener("message", function hi(ev: MessageEvent) { if ((ev.data as { action?: string })?.action === "ready") { clearTimeout(t); port.removeEventListener("message", hi); ok(); } });
      port.addEventListener("error", () => { clearTimeout(t); no(new Error("pdf.js couldn't start.")); }, { once: true });
    }).catch((e) => { port.terminate(); URL.revokeObjectURL(boot); throw e; });
    const own = port ? new m.PDFWorker({ port } as unknown as ConstructorParameters<Lib["PDFWorker"]>[0]) : null; // (its types say no port; its code takes one)
    const task = m.getDocument({
      ...(own ? { worker: own } : {}),
      data: bytes.slice(), ...(password ? { password } : {}), verbosity: 0, isEvalSupported: false, useSystemFonts: false, disableFontFace: isNode || noDom,
      standardFontDataUrl: `${base}standard_fonts/`, cMapUrl: `${base}cmaps/`, cMapPacked: true, wasmUrl: `${base}wasm/`, iccUrl: `${base}iccs/`,
      ...(!isNode && noDom ? { CanvasFactory: OffscreenFactory, FilterFactory: NoFilters, isOffscreenCanvasSupported: true, useWorkerFetch: true } : {}), // (its default asks the document)
    } as Parameters<Lib["getDocument"]>[0]);
    const stop = () => { own?.destroy(); port?.terminate(); if (boot) URL.revokeObjectURL(boot); };
    const pdf = await task.promise.catch((e) => { stop(); throw e; }), factory = (pdf as unknown as { canvasFactory: { create(w: number, h: number): { canvas: unknown; context: CanvasRenderingContext2D }; destroy(cc: unknown): void } }).canvasFactory;
    let allOn: Promise<unknown> | null = null;
    return {
      count: pdf.numPages,
      async text(i) {
        const page = await pdf.getPage(i + 1), tc = await page.getTextContent({ includeMarkedContent: true }), out: ReadText[] = [];
        for (const it of tc.items) {
          if (!("str" in it) || !it.str.trim()) continue; // marked-content markers, and spaces pdf.js put in
          const st = tc.styles[it.fontName] as { ascent?: number; descent?: number; vertical?: boolean } | undefined;
          const [a, b, c, d, e, f] = it.transform as number[], w = it.width, h = it.height || Math.hypot(c, d);
          if (st?.vertical) { const s = Math.max(w, h); out.push({ str: it.str, quad: [[e - s, f - s - Math.max(w, h)], [e + s, f - s - Math.max(w, h)], [e + s, f + s], [e - s, f + s]] }); continue; }
          const ul = Math.hypot(a, b) || 1, vl = Math.hypot(c, d) || 1, u = [a / ul, b / ul], v = [c / vl, d / vl];
          const asc = st?.ascent && st.ascent > 0 ? st.ascent : 0.8, desc = st?.descent && st.descent < 0 ? st.descent : -0.2;
          const p = (k: number, n: number): [number, number] => [e + u[0] * k + v[0] * n, f + u[1] * k + v[1] * n];
          out.push({ str: it.str, quad: [p(0, desc * h), p(w, desc * h), p(w, asc * h), p(0, asc * h)] });
        }
        page.cleanup();
        return out;
      },
      async render(i, o) {
        // (a page too big to draw at this scale, a 200-inch one, is drawn smaller: `scale` in the result says how big)
        const page = await pdf.getPage(i + 1), first = page.getViewport({ scale: o.scale, rotation: o.turned ? page.rotate : 0 });
        const fit = Math.min(1, Math.sqrt(MAX_PIXELS / Math.max(1, first.width * first.height)), MAX_SIDE / Math.max(1, first.width, first.height));
        const vp = fit < 1 ? page.getViewport({ scale: o.scale * fit, rotation: o.turned ? page.rotate : 0 }) : first, w = Math.max(1, Math.ceil(vp.width)), h = Math.max(1, Math.ceil(vp.height));
        const cc = factory.create(w, h);
        if (o.allLayers) allOn ??= pdf.getOptionalContentConfig({ intent: "display" }).then((cfg) => { for (const [id] of cfg) cfg.setVisibility(id, true, false); return cfg; });
        try {
          await page.render({ canvas: cc.canvas as HTMLCanvasElement, canvasContext: cc.context, viewport: vp, annotationMode: o.annotations ? m.AnnotationMode.ENABLE : m.AnnotationMode.DISABLE, background: "#ffffff", ...(o.allLayers ? { optionalContentConfigPromise: allOn } : {}) } as Parameters<typeof page.render>[0]).promise;
          const data = cc.context.getImageData(0, 0, w, h).data;
          const view = page.view as [number, number, number, number];
          return { w, h, rgba: data, view, scale: vp.width / Math.max(1e-9, view[2] - view[0]) };
        } finally { factory.destroy(cc); page.cleanup(); }
      },
      async close() { await task.destroy(); stop(); },
    };
  },
};
