// A rendered slide (all inline styles — src/components/Slide.tsx) → an exact PNG, in the browser, no server Chrome.
// The DOM is serialized into an SVG <foreignObject> with the brand fonts and every image inlined as data URLs, drawn
// onto a canvas at the slide's real pixel size, and returned as a PNG blob.
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { ReactElement } from "react";
import bs700 from "@fontsource/big-shoulders-display/files/big-shoulders-display-latin-700-normal.woff2?url";
import bs800 from "@fontsource/big-shoulders-display/files/big-shoulders-display-latin-800-normal.woff2?url";
import b400 from "@fontsource/barlow/files/barlow-latin-400-normal.woff2?url";
import b400i from "@fontsource/barlow/files/barlow-latin-400-italic.woff2?url";
import b500 from "@fontsource/barlow/files/barlow-latin-500-normal.woff2?url";
import b600 from "@fontsource/barlow/files/barlow-latin-600-normal.woff2?url";
import b700 from "@fontsource/barlow/files/barlow-latin-700-normal.woff2?url";
import bc500 from "@fontsource/barlow-condensed/files/barlow-condensed-latin-500-normal.woff2?url";
import bc600 from "@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2?url";
import m400 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?url";
import m500 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2?url";
import m600 from "@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2?url";

const FONTS: [string, number, string, string][] = [
  ["Big Shoulders Display", 700, "normal", bs700], ["Big Shoulders Display", 800, "normal", bs800],
  ["Barlow", 400, "normal", b400], ["Barlow", 400, "italic", b400i], ["Barlow", 500, "normal", b500], ["Barlow", 600, "normal", b600], ["Barlow", 700, "normal", b700],
  ["Barlow Condensed", 500, "normal", bc500], ["Barlow Condensed", 600, "normal", bc600],
  ["IBM Plex Mono", 400, "normal", m400], ["IBM Plex Mono", 500, "normal", m500], ["IBM Plex Mono", 600, "normal", m600],
];

const dataUrls = new Map<string, Promise<string>>();
function toDataUrl(url: string) {
  if (url.startsWith("data:")) return Promise.resolve(url);
  if (!dataUrls.has(url)) {
    dataUrls.set(url, fetch(url, { credentials: "same-origin" }).then((r) => {
      if (!r.ok) throw new Error(`couldn't load ${url} (${r.status})`);
      return r.blob();
    }).then((b) => new Promise<string>((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result)); f.onerror = () => rej(f.error); f.readAsDataURL(b); })));
    dataUrls.get(url)!.catch(() => dataUrls.delete(url));
  }
  return dataUrls.get(url)!;
}

let fontCss: Promise<string> | null = null;
const fontFaces = () => (fontCss ??= Promise.all(FONTS.map(async ([family, weight, style, url]) =>
  `@font-face{font-family:'${family}';font-weight:${weight};font-style:${style};src:url(${await toDataUrl(url)}) format('woff2');}`)).then((x) => x.join("")));

/** Render `el` (a <SlideView width={w} …/>) offscreen and return a PNG of exactly w×h pixels. */
export async function renderPng(el: ReactElement, w: number, h: number): Promise<Blob> {
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;left:-100000px;top:0;width:${w}px;height:${h}px;pointer-events:none;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() => root.render(el));
    const node = host.firstElementChild as HTMLElement;
    // inline every image so the SVG is self-contained (a foreignObject can't fetch)
    const imgs = [...node.querySelectorAll("img")];
    await Promise.all(imgs.map(async (img) => { img.src = await toDataUrl(img.getAttribute("src") ?? ""); img.removeAttribute("crossorigin"); }));
    await Promise.all(imgs.map((img) => (img.decode ? img.decode().catch(() => {}) : Promise.resolve())));
    const css = await fontFaces();
    const xhtml = new XMLSerializer().serializeToString(node);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><style>${css}</style></defs>`
      + `<foreignObject x="0" y="0" width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;margin:0">${xhtml}</div></foreignObject></svg>`;
    // a data: URL, not a blob: one — Chrome taints the canvas for a foreignObject SVG loaded from a blob
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    {
      const image = new Image();
      image.decoding = "sync";
      await new Promise<void>((res, rej) => { image.onload = () => res(); image.onerror = () => rej(new Error("the slide couldn't be drawn")); image.src = url; });
      await image.decode?.().catch(() => {});
      // Safari paints foreignObject fonts/images on a second pass: draw once, wait a frame, draw again
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0, w, h);
      // a hidden tab never gets a frame: the timer lets an export finish there instead of hanging
      await new Promise((r) => { requestAnimationFrame(() => r(null)); setTimeout(() => r(null), 60); });
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(image, 0, 0, w, h);
      return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("PNG encode failed"))), "image/png"));
    }
  } finally {
    root.unmount();
    host.remove();
  }
}
