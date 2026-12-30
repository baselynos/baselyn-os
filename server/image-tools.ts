// Studio → Image tools. Stateless: an image comes in (the request body), the result goes back with what happened in
// x-* headers; the browser shows it and saves it to the Library only when the owner says so.
//   info        size, dimensions, format, transparency
//   resize      exact pixels — crop to fill, fit with bars (or transparent), or stretch
//   compress    hit a target file size: smaller (quality, then dimensions) or bigger (quality, then resolution —
//               a bigger file carries no new detail, and the note says so)
//   vectorize   raster → SVG with VTracer, here on Mira's CPU (tens of milliseconds); best on logos and flat art
//   remove-bg   BiRefNet on the GPU image service (config.studio.imageToolsUrl → helios-imagetools, ~1 s); optional backdrop
import type { IncomingMessage } from "node:http";
import sharp from "sharp";
import { Preset, vectorize, optimize } from "@neplex/vectorizer";
import { config } from "./config.ts";

export class ToolError extends Error { code: number; constructor(code: number, m: string) { super(m); this.code = code; } }
const bad = (m: string) => new ToolError(400, m);
export const MAX_IN = 60 * 1024 * 1024;
const MAX_SIDE = 8192;
const COLORS: Record<string, string> = { white: "#FFFFFF", night: "#15181C", bone: "#E8E4DA", black: "#000000" };
const colour = (v: string | null) => (v && (COLORS[v] ?? (/^#[0-9a-f]{6}$/i.test(v) ? v : null)));

export async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_IN) throw new ToolError(413, "that image is over 60 MB"); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  if (!buf.length) throw bad("no image");
  return buf;
}
async function meta(buf: Buffer) {
  try {
    const m = await sharp(buf, { failOn: "none" }).metadata();
    const swap = (m.orientation ?? 1) >= 5;
    return { w: (swap ? m.height : m.width) ?? 0, h: (swap ? m.width : m.height) ?? 0, format: m.format ?? "unknown", alpha: !!m.hasAlpha };
  } catch { throw bad("that isn't an image the tools can read"); }
}
export async function info(buf: Buffer) { return { ...(await meta(buf)), bytes: buf.length }; }

type Out = { body: Buffer; type: string; ext: string; headers: Record<string, string> };
const TYPES: Record<string, [string, string]> = { png: ["image/png", "png"], jpg: ["image/jpeg", "jpg"], jpeg: ["image/jpeg", "jpg"], webp: ["image/webp", "webp"], avif: ["image/avif", "avif"] };
function encode(img: ReturnType<typeof sharp>, format: string, quality = 90) {
  if (format === "jpg" || format === "jpeg") return img.flatten({ background: "#FFFFFF" }).jpeg({ quality, mozjpeg: true });
  if (format === "webp") return img.webp({ quality, effort: 5 });
  if (format === "avif") return img.avif({ quality, effort: 4 });
  return img.png({ compressionLevel: 9, adaptiveFiltering: true });
}
const pick = (format: string | null, fallback: string) => (format && TYPES[format] ? format : fallback);
const done = (body: Buffer, format: string, headers: Record<string, string>): Out => ({ body, type: TYPES[format][0], ext: TYPES[format][1], headers: { ...headers, "x-bytes": String(body.length) } });

export async function resize(buf: Buffer, q: URLSearchParams): Promise<Out> {
  const m = await meta(buf);
  let w = Math.round(Number(q.get("w")) || 0), h = Math.round(Number(q.get("h")) || 0);
  if (!w && !h) throw bad("give a width or a height");
  if (!w) w = Math.round((h * m.w) / m.h);
  if (!h) h = Math.round((w * m.h) / m.w);
  if (w < 1 || h < 1 || w > MAX_SIDE || h > MAX_SIDE) throw bad(`sizes go from 1 to ${MAX_SIDE} px`);
  const fit = ({ crop: "cover", fit: "contain", stretch: "fill" } as const)[q.get("fit") ?? "crop"] ?? "cover";
  const bg = colour(q.get("bg"));
  const format = pick(q.get("format"), m.alpha || (fit === "contain" && !bg) ? "png" : m.format === "jpeg" ? "jpg" : pick(m.format, "png"));
  const img = sharp(buf, { failOn: "none" }).rotate().resize(w, h, { fit, position: fit === "cover" ? sharp.strategy.attention : "centre", background: bg ?? { r: 0, g: 0, b: 0, alpha: 0 }, kernel: "lanczos3" });
  const body = await encode(bg && format !== "jpg" ? img.flatten({ background: bg }) : img, format, Number(q.get("quality")) || 90).toBuffer();
  const up = w > m.w || h > m.h;
  return done(body, format, { "x-width": String(w), "x-height": String(h), "x-note": `${m.w}×${m.h} → ${w}×${h}${up ? " (enlarged — no new detail)" : ""}` });
}

/** The closest file to `target` bytes: under it when shrinking, at or just over it when growing. */
export async function compress(buf: Buffer, q: URLSearchParams): Promise<Out> {
  const target = Math.round(Number(q.get("target")));
  if (!(target >= 1024 && target <= 100 * 1024 * 1024)) throw bad("target size goes from 1 KB to 100 MB");
  const m = await meta(buf);
  const format = pick(q.get("format"), m.alpha ? "webp" : "jpg");
  const allowResize = q.get("resize") !== "0";
  const base = sharp(buf, { failOn: "none" }).rotate();
  const at = async (w: number, quality: number) => encode(base.clone().resize(w === m.w ? null : w, null, { kernel: "lanczos3" }), format, quality).toBuffer();
  const lossy = format !== "png";

  if (target < buf.length || (await at(m.w, lossy ? 90 : 100)).length > target) {
    // shrink: best quality that fits at full size; if even the lowest won't fit, step the dimensions down
    let w = m.w, best: Buffer | null = null, quality = 0;
    for (let round = 0; round < 12 && !best; round++) {
      if (lossy) {
        let lo = 5, hi = 95;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const b = await at(w, mid);
          if (b.length <= target) { best = b; quality = mid; lo = mid + 1; } else hi = mid - 1;
        }
      } else {
        const b = await sharp(buf, { failOn: "none" }).rotate().resize(w === m.w ? null : w, null).png({ palette: true, colors: 64, compressionLevel: 9 }).toBuffer();
        if (b.length <= target) { best = b; quality = 64; }
      }
      if (!best) {
        if (!allowResize) throw bad(`it can't get under ${fmt(target)} at ${m.w}×${m.h} — allow resizing, or pick a smaller format`);
        const probe = await at(w, lossy ? 5 : 100);
        w = Math.max(16, Math.floor(w * Math.min(0.9, Math.sqrt(target / probe.length) * 0.95)));
      }
    }
    if (!best) throw bad(`couldn't get it under ${fmt(target)}`);
    const out = await meta(best);
    return done(best, format, { "x-width": String(out.w), "x-height": String(out.h), "x-quality": String(quality), "x-note": `${fmt(buf.length)} → ${fmt(best.length)} (target ${fmt(target)}) · ${out.w}×${out.h}${out.w < m.w ? " (made smaller to fit)" : ""}${lossy ? ` · quality ${quality}` : ""}` });
  }
  // grow: top quality first, then more pixels until it reaches the target
  let w = m.w, b = await at(w, lossy ? 100 : 100);
  for (let round = 0; round < 10 && b.length < target && w < MAX_SIDE; round++) {
    w = Math.min(MAX_SIDE, Math.ceil(w * Math.max(1.1, Math.sqrt(target / b.length))));
    b = await at(w, 100);
  }
  const out = await meta(b);
  return done(b, format, { "x-width": String(out.w), "x-height": String(out.h), "x-quality": "100", "x-note": `${fmt(buf.length)} → ${fmt(b.length)} (target ${fmt(target)}) · ${out.w}×${out.h}${b.length < target ? " — as big as it goes" : ""}. Bigger files don't add detail.` });
}

export async function vectorizeImage(buf: Buffer, q: URLSearchParams): Promise<Out> {
  const m = await meta(buf);
  const preset = ({ bw: Preset.Bw, poster: Preset.Poster, photo: Preset.Photo } as const)[q.get("preset") ?? "poster"] ?? Preset.Poster;
  const side = Math.min(2000, Math.max(64, Number(q.get("max")) || 1200));
  // big photos make enormous SVGs; trace a sensible size (the SVG scales anyway)
  const png = await sharp(buf, { failOn: "none" }).rotate().resize(side, side, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
  const t = Date.now();
  let svg = await vectorize(png, preset);
  try { svg = await optimize(svg); } catch {}
  const body = Buffer.from(svg);
  const paths = (svg.match(/<path/g) ?? []).length;
  return { body, type: "image/svg+xml", ext: "svg", headers: { "x-bytes": String(body.length), "x-width": String(m.w), "x-height": String(m.h), "x-note": `${paths.toLocaleString()} shapes · ${fmt(body.length)} · ${Date.now() - t} ms${paths > 4000 ? " — lots of shapes: fine for print, heavy for the web; try Poster or Black & white" : ""}` } };
}

// ── Background removal on the GPU image service (helios-imagetools, wherever studio.imageToolsUrl points) ──
const service = () => process.env.BWOS_IMAGETOOLS_URL ?? config.studio.imageToolsUrl ?? "";
/** Is there an image service to ask at all? */
export const cutsHere = () => !!service();
let health: { at: number; value: any } | null = null;
export async function status() {
  const url = service();
  if (!url) return { configured: false, ok: false, error: "no image service configured (studio.imageToolsUrl)" };
  if (health && Date.now() - health.at < 30_000) return health.value;
  const value = await fetch(`${url}/health`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).then((d) => ({ configured: true, ok: !!d.ok, model: d.model, device: d.providers?.[0] ?? null, loaded: d.loaded ?? [] }))
    .catch((e) => ({ configured: true, ok: false, error: `the image service isn't answering (${String(e?.message ?? e).slice(0, 80)})` }));
  health = { at: Date.now(), value };
  return value;
}
/** What a cutout that failed says: the service's own plain lines as they are (too big, not an image), never a model's error text. */
async function refused(r: Response) {
  const d: any = await r.json().catch(() => null), why = typeof d?.detail === "string" ? d.detail : "";
  console.error(`image tools: the image service answered ${r.status}: ${why.slice(0, 300)}`);
  if (/AllocateRaw|allocate memory|out of memory|bad_alloc/i.test(why)) return new ToolError(503, "The graphics card that cuts pictures out is full right now. Try again in a few minutes.");
  return r.status < 500 && why ? new ToolError(502, `the image service: ${why}`) : new ToolError(502, "The image service couldn't cut this picture out. Try again in a minute.");
}
export async function removeBg(buf: Buffer, q: URLSearchParams): Promise<Out> {
  const url = service();
  if (!url) throw new ToolError(503, "background removal needs the image service (studio.imageToolsUrl)");
  await meta(buf);
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array(buf)]), "image");
  if (q.get("model")) fd.append("model", String(q.get("model")));
  const r = await fetch(`${url}/remove-bg`, { method: "POST", body: fd, signal: AbortSignal.timeout(180_000) }).catch((e) => { throw new ToolError(503, `the image service isn't answering (${String(e?.message ?? e).slice(0, 80)})`); });
  if (!r.ok) throw await refused(r);
  let body = Buffer.from(await r.arrayBuffer());
  const bg = colour(q.get("bg"));
  if (bg) body = await sharp(body).flatten({ background: bg }).png().toBuffer();
  const out = await meta(body);
  health = null;
  return done(body, "png", { "x-width": String(out.w), "x-height": String(out.h), "x-note": `cut out by ${r.headers.get("x-model") ?? "BiRefNet"} on ${r.headers.get("x-device")?.replace("ExecutionProvider", "") ?? "the GPU"} in ${r.headers.get("x-ms") ?? "?"} ms${bg ? ` · on ${q.get("bg")}` : " · transparent"}` });
}

export const fmt = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
