// A PowerPoint deck's slides as exact PNG pictures, in the browser (lib/render-png.ts: the slide's DOM drawn onto a
// canvas at its real size). For the PDF export and "this slide as a picture". Hidden slides are left out of the PDF,
// as PowerPoint leaves them out of its own. Pictures go in as data URLs: an SVG drawn to a canvas can't fetch.
import { renderPng } from "../../../lib/render-png";
import { deckInfo, slideModel } from "./model";
import { SlideView, type MediaUrl } from "./Render";
import { IMAGE_CT, bytesOf, type Pkg } from "./pkg";

const SIZE = 1920; // pixels across, whatever the slide's shape
function dataMedia(pkg: Pkg): MediaUrl {
  const cache = new Map<string, string | null>();
  return (part) => {
    if (!cache.has(part)) {
      const b = bytesOf(pkg, part);
      let s = "";
      if (b) for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
      cache.set(part, b ? `data:${IMAGE_CT[part.split(".").pop()!.toLowerCase()] ?? "application/octet-stream"};base64,${btoa(s)}` : null);
    }
    return cache.get(part)!;
  };
}
export async function slidePng(pkg: Pkg, index: number, media: MediaUrl = dataMedia(pkg)): Promise<Blob> {
  const m = slideModel(pkg, index), h = Math.round((SIZE * m.h) / m.w);
  return renderPng(<SlideView model={m} width={SIZE} media={media} />, SIZE, h);
}
// A slide that's mostly photograph (a textured design, a full-bleed picture) is several times smaller as a JPEG: Ion's
// six slides came to 11 MB as PNGs. A slide of words and flat colour stays a PNG, sharp, and small anyway.
async function forPdf(png: Blob): Promise<Uint8Array> {
  const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
  if (png.size < 400_000 || typeof createImageBitmap !== "function") return bytes(png);
  const bmp = await createImageBitmap(png), c = document.createElement("canvas");
  c.width = bmp.width; c.height = bmp.height;
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  bmp.close();
  const jpg = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.9));
  return jpg && jpg.size < png.size / 2 ? bytes(jpg) : bytes(png);
}
/** The shown slides as pictures for the PDF: PNGs, or JPEGs where that's much smaller. */
export async function slidesToPictures(pkg: Pkg, onStep?: (i: number, n: number) => void): Promise<Uint8Array[]> {
  const media = dataMedia(pkg);
  const shown = deckInfo(pkg).slides.map((s, i) => ({ s, i })).filter((x) => !x.s.hidden);
  const out: Uint8Array[] = [];
  for (const [n, { i }] of shown.entries()) { onStep?.(n, shown.length); out.push(await forPdf(await slidePng(pkg, i, media))); }
  return out;
}
