// What a deck export needs from the browser: the OS's own art turned into data URLs (so a PowerPoint file carries it),
// and every slide drawn to an exact 1920 × 1080 PNG (lib/render-png.ts, the same renderer Content's slide export uses).
import { SlideView } from "../../components/Slide";
import { renderPng } from "../../lib/render-png";
import type { DeckFile } from "../../lib/slides";

const asDataUrl = (blob: Blob) => new Promise<string>((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result)); f.onerror = () => rej(f.error); f.readAsDataURL(blob); });

/** Bundled art (/brand/…, /bots/…) → data URLs, so exporters that can't fetch still get the picture. */
export async function inlineImages(deck: DeckFile): Promise<DeckFile> {
  const cache = new Map<string, string>();
  const slides = await Promise.all(deck.slides.map(async (s) => {
    const src = s.image?.src;
    if (!src || src.startsWith("data:")) return s;
    try {
      if (!cache.has(src)) cache.set(src, await asDataUrl(await (await fetch(src)).blob()));
      return { ...s, image: { ...s.image!, src: cache.get(src)! } };
    } catch { return { ...s, image: null }; }
  }));
  return { ...deck, slides };
}
export async function slidePngs(deck: DeckFile, onStep?: (i: number) => void): Promise<Blob[]> {
  const out: Blob[] = [];
  for (let i = 0; i < deck.slides.length; i++) {
    onStep?.(i);
    out.push(await renderPng(<SlideView slide={deck.slides[i]} n={i + 1} aspect="16:9" width={1920} theme={deck.theme} />, 1920, 1080));
  }
  return out;
}
export const blobBytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
export { asDataUrl };
