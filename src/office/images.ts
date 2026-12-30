// Pictures going into a document or a slide: read, scaled down to a sane size, and kept inside the file as a data URL
// (so a document is one self-contained file wherever it's moved). Browser only (canvas).
import { IMAGE_MAX_EDGE } from "../lib/office";

export type Picture = { src: string; width: number; height: number };

async function decode(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("That picture couldn't be read.")); img.src = url; });
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
}

/** A file or blob → a PNG (when it has transparency or is small art) or JPEG data URL, no bigger than `maxEdge` on its long side. */
export async function toPicture(blob: Blob, maxEdge = IMAGE_MAX_EDGE): Promise<Picture> {
  const img = await decode(blob);
  const w0 = img.naturalWidth || 800, h0 = img.naturalHeight || 600;
  const k = Math.min(1, maxEdge / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, w, h);
  const keepPng = /png|gif|svg|webp/.test(blob.type) && hasAlpha(ctx, w, h);
  const src = keepPng || blob.type === "image/png" && w * h < 600_000 ? canvas.toDataURL("image/png") : (() => { // photos: JPEG on white
    const flat = document.createElement("canvas");
    flat.width = w; flat.height = h;
    const f = flat.getContext("2d")!;
    f.fillStyle = "#fff"; f.fillRect(0, 0, w, h); f.drawImage(canvas, 0, 0);
    return flat.toDataURL("image/jpeg", 0.88);
  })();
  return { src, width: w, height: h };
}
function hasAlpha(ctx: CanvasRenderingContext2D, w: number, h: number) {
  try {
    const step = Math.max(1, Math.floor(Math.max(w, h) / 200));
    const d = ctx.getImageData(0, 0, w, h).data;
    for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (d[(y * w + x) * 4 + 3] < 250) return true;
  } catch {}
  return false;
}
/** Any picture the browser can draw → PNG bytes (for exporters that only take PNG / JPEG). */
export async function toPng(src: string): Promise<{ type: string; bytes: Uint8Array } | null> {
  try {
    const p = await toPicture(await (await fetch(src)).blob());
    const bin = atob(p.src.slice(p.src.indexOf(",") + 1));
    return { type: p.src.startsWith("data:image/png") ? "image/png" : "image/jpeg", bytes: Uint8Array.from(bin, (c) => c.charCodeAt(0)) };
  } catch { return null; }
}
/** Print a PDF from the page: a hidden frame, falling back to a new tab where frames can't print PDFs. */
export function printPdf(bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  frame.src = url;
  let done = false;
  const fallback = () => { if (done) return; done = true; window.open(url, "_blank", "noopener"); };
  frame.onload = () => { try { frame.contentWindow!.focus(); frame.contentWindow!.print(); done = true; } catch { fallback(); } };
  document.body.appendChild(frame);
  setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 120_000);
}
