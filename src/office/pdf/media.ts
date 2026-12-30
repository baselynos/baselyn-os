// Pictures for the PDF editor, made in the browser: a placed image as PNG or JPEG bytes pdf-lib can embed (anything
// else is redrawn through a canvas), and typed text the standard PDF fonts can't write, as a picture of itself.
import { IMAGE_MAX_EDGE } from "../../lib/office";
import { ASCENT, LINE, combCells, jpegOrientation, textHeight, textLines, type TextObj } from "./model.ts";
import { CSS_FONT, measureText } from "./layer.tsx";


export type Pic = { bytes: Uint8Array; type: "png" | "jpeg"; w: number; h: number };
const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
const blobOf = (c: HTMLCanvasElement, type: string, q?: number) => new Promise<Blob | null>((ok) => c.toBlob(ok, type, q));

/** PNG and JPEG go in as they are (unless they're huge); everything else, and anything oversized, is redrawn. */
export async function prepareImage(file: Blob): Promise<Pic> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file); } catch { throw new Error("That picture couldn't be read. Try a PNG or a JPEG."); }
  const max = IMAGE_MAX_EDGE * 1.5, big = Math.max(bmp.width, bmp.height) > max || file.size > 6_000_000;
  const kind = file.type === "image/png" ? "png" : file.type === "image/jpeg" ? "jpeg" : null, bytes = kind && !big ? await bytesOf(file) : null;
  // a phone photo stored sideways (EXIF): the browser shows it upright, a PDF wouldn't, so it is redrawn upright
  if (kind && bytes && !(kind === "jpeg" && jpegOrientation(bytes) > 1)) return { bytes, type: kind, w: bmp.width, h: bmp.height };
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height)), c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  const photo = kind === "jpeg", out = await blobOf(c, photo ? "image/jpeg" : "image/png", 0.9);
  if (!out) throw new Error("That picture couldn't be read. Try a PNG or a JPEG.");
  return { bytes: await bytesOf(out), type: photo ? "jpeg" : "png", w: c.width, h: c.height };
}

/** A text box drawn to a transparent PNG the size of its box (for text outside Western European letters). */
export async function rasterText(o: TextObj): Promise<(Pic & { boxW: number; boxH: number }) | null> {
  const w = o.comb ? o.w ?? 120 : measureText(o) + o.size * 0.3, h = textHeight(o), k = 4;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w * k)); c.height = Math.max(1, Math.ceil(h * k));
  const g = c.getContext("2d");
  if (!g) return null;
  g.scale(k, k); g.font = `${o.size}px ${CSS_FONT[o.font]}`; g.fillStyle = o.color; g.textBaseline = "alphabetic";
  if (o.comb) { const cell = w / o.comb; g.textAlign = "center"; combCells(o).forEach((ch, i) => g.fillText(ch, (i + 0.5) * cell, ASCENT * o.size)); }
  else textLines(o).forEach((l, i) => g.fillText(l, 0, (i * LINE + ASCENT) * o.size));
  const out = await blobOf(c, "image/png");
  return out ? { bytes: await bytesOf(out), type: "png", w: c.width, h: c.height, boxW: w, boxH: h } : null;
}

/** Print a PDF: load it in an unseen frame and open the browser's print dialog on it (a new tab if the frame can't). */
export function printPdf(bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
  document.querySelectorAll("iframe.pdf-print-frame").forEach((f) => f.remove());
  const frame = document.createElement("iframe");
  frame.className = "pdf-print-frame";
  frame.setAttribute("aria-hidden", "true");
  frame.onload = () => setTimeout(() => { try { frame.contentWindow!.focus(); frame.contentWindow!.print(); } catch { window.open(url, "_blank"); } }, 400);
  frame.src = url;
  document.body.append(frame);
  setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 15 * 60_000);
}
