// The drawing half of PdfView: every page at the box's width, sharp on a Retina screen, redrawn when the box changes size.
import { useEffect, useRef, useState } from "react";
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?worker&url";

GlobalWorkerOptions.workerSrc = workerUrl;
const ASSETS = "/pdfjs/"; // copied out of the package by vite.config.ts

export default function PdfPages({ src, title }: { src: string; title: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [width, setWidth] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let dead = false, task: ReturnType<typeof getDocument> | null = null;
    setPdf(null); setFailed(false);
    fetch(src).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); })
      .then((data) => {
        if (dead) return null;
        task = getDocument({ data: new Uint8Array(data), cMapUrl: `${ASSETS}cmaps/`, cMapPacked: true, standardFontDataUrl: `${ASSETS}standard_fonts/`, wasmUrl: `${ASSETS}wasm/`, iccUrl: `${ASSETS}iccs/`, enableXfa: false });
        return task.promise;
      })
      .then((d) => { if (!dead && d) setPdf(d); })
      .catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; void task?.destroy(); };
  }, [src]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = box.current;
    if (!el || !pdf || !width) return;
    let dead = false;
    const tasks: { cancel(): void }[] = [];
    (async () => {
      const canvases: HTMLCanvasElement[] = [];
      const k = Math.min(window.devicePixelRatio || 1, 2);
      for (let n = 1; n <= pdf.numPages && !dead; n++) {
        const page = await pdf.getPage(n), vp = page.getViewport({ scale: (width * k) / page.getViewport({ scale: 1 }).width });
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
        const task = page.render({ canvas, viewport: vp });
        tasks.push(task);
        await task.promise;
        canvases.push(canvas);
      }
      if (!dead) el.replaceChildren(...canvases); // swapped in together, so a resize doesn't blank the page
    })().catch(() => { if (!dead) setFailed(true); });
    return () => { dead = true; tasks.forEach((t) => t.cancel()); };
  }, [pdf, width]);

  return (
    <>
      <div className="pdf-view" role="img" aria-label={title} ref={box} />
      {failed && <div className="pdf-view-note">Couldn't draw this PDF. <a href={src} target="_blank" rel="noreferrer">Open it instead</a>.</div>}
    </>
  );
}
