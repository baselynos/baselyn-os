// The recap as files: a picture (PNG) or a silent phone-shaped video (1080 by 1920, H.264), made on the device that's
// showing it. Nothing is sent anywhere to be rendered.
import { DISPLAY, H, SANS, W } from "./pen.ts";
import { drawFilm, drawPicture, lasts, pictureSize, type Shot } from "./film.ts";
import { mp4, type Frame } from "./mp4.ts";
import type { Recap } from "./types.ts";

const FPS = 30, SCALE = 3, BITS = 8_000_000;
let fonts: Promise<unknown> | null = null;
/** The recap's two typefaces, from wherever this page keeps them. Without them the scenes still draw, in the system's. */
export const loadFonts = (display: string, sans: string) => (fonts ??= Promise.all(([[DISPLAY, display], [SANS, sans]] as const).map(async ([name, url]) => {
  const f = new FontFace(name, `url(${url}) format("woff2")`, { weight: "300 800" });
  document.fonts.add(await f.load());
})).catch(() => { fonts = null; }));

function canvas(w: number, h: number, scale: number) {
  const c = document.createElement("canvas");
  c.width = w * scale; c.height = h * scale;
  const x = c.getContext("2d", { alpha: false })!;
  x.scale(scale, scale);
  return { c, x };
}
const blobOf = (c: HTMLCanvasElement) => new Promise<Blob>((yes, no) => c.toBlob((b) => (b ? yes(b) : no(new Error("The picture couldn't be made"))), "image/png"));
export async function picture(r: Recap, id = "card"): Promise<Blob> {
  const { w, h } = pictureSize(id), { c, x } = canvas(w, h, SCALE);
  drawPicture(x, r, id);
  return blobOf(c);
}

export type Making = { /** 0–1 (and back to 0 when it has to start over another way) */ onWay?: (part: number) => void; signal?: AbortSignal };
const stopped = (s?: AbortSignal) => { if (s?.aborted) throw new DOMException("Stopped", "AbortError"); };
const CODECS = ["avc1.640028", "avc1.4d0028", "avc1.42e028"];
const frame = (c: HTMLCanvasElement, i: number) => new VideoFrame(c, { timestamp: Math.round((i * 1e6) / FPS), duration: Math.round(1e6 / FPS) });
const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** (The frame is let go whatever the encoder makes of it: a phone has only so many.) */
const give = (enc: VideoEncoder, f: VideoFrame, keyFrame: boolean) => { try { enc.encode(f, { keyFrame }); } finally { f.close(); } };
/** A dozen frames in, a dozen out. (On iOS 27's simulator two of the three say they're supported, answer for four
 *  frames, and never hand anything back for six.) */
const TRY = 12;
async function works(config: VideoEncoderConfig, wait: number) {
  const { c } = canvas(W, H, SCALE);
  let got = 0;
  const enc = new VideoEncoder({ output: () => { got++; }, error: () => {} });
  try {
    enc.configure(config);
    for (let i = 0; i < TRY; i++) give(enc, frame(c, i), !i);
    await Promise.race([enc.flush(), rest(wait)]);
  } catch { /* the next one, then */ } finally { if (enc.state !== "closed") enc.close(); }
  return got === TRY;
}
let found: Promise<VideoEncoderConfig | null> | null = null;
const encoder = () => (found ??= (async () => {
  if (typeof VideoEncoder === "undefined") return null;
  for (const codec of CODECS) {
    const config: VideoEncoderConfig = { codec, width: W * SCALE, height: H * SCALE, framerate: FPS, bitrate: BITS, avc: { format: "avc" } };
    try { if ((await VideoEncoder.isConfigSupported(config)).supported && await works(config, codec === CODECS.at(-1) ? 4000 : 1200)) return config; } catch { /* the next one, then */ }
  }
  return null;
})());
const RECORD = ["video/mp4;codecs=avc1.640028", "video/mp4", "video/webm;codecs=vp9", "video/webm"];
const recordAs = () => (typeof MediaRecorder === "undefined" || !HTMLCanvasElement.prototype.captureStream ? undefined : RECORD.find((t) => MediaRecorder.isTypeSupported(t)));
/** Whether this browser can make a video at all, and whether it can do it faster than playing it. */
export const canFilm = async () => ((await encoder()) ? "fast" : recordAs() ? "slow" : null);

export async function film(shots: Shot[], mark: string, making: Making = {}): Promise<Blob> {
  const config = await encoder();
  if (config) try { return await encoded(shots, mark, config, making); } catch (e) { stopped(making.signal); if (!recordAs()) throw e; making.onWay?.(0); } // (from the start again, and said so)
  return recorded(shots, mark, making);
}
/** What should have come by now, or it has stopped, whatever it says about itself. */
const soon = <T>(p: Promise<T>) => Promise.race([p, rest(8000).then(() => { throw new Error("The video stopped coming"); })]);
async function encoded(shots: Shot[], mark: string, config: VideoEncoderConfig, { onWay, signal }: Making): Promise<Blob> {
  const { c, x } = canvas(W, H, SCALE), n = Math.round(lasts(shots) * FPS), frames: Frame[] = [];
  let avcC: Uint8Array | null = null, broke: Error | null = null;
  const enc = new VideoEncoder({
    output(chunk, meta) {
      const d = meta?.decoderConfig?.description;
      if (d && !avcC) avcC = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array((d as ArrayBufferView).buffer as ArrayBuffer, (d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteLength).slice();
      const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
      frames.push({ data, key: chunk.type === "key", at: chunk.timestamp });
    },
    error(e) { broke = e; },
  });
  try {
    enc.configure(config);
    for (let i = 0; i < n; i++) {
      stopped(signal); if (broke) throw broke;
      drawFilm(x, shots, i / FPS, mark);
      give(enc, frame(c, i), i % (FPS * 2) === 0);
      // let the encoder catch up, and the page breathe
      if (enc.encodeQueueSize > 8 || i % 6 === 5) await rest(0);
      for (let looks = 0; enc.encodeQueueSize > 8; looks++) { stopped(signal); if (broke) throw broke; if (looks > 1500) throw new Error("The video stopped coming"); await rest(4); }
      onWay?.((i + 1) / n);
    }
    await soon(enc.flush());
    stopped(signal); if (broke) throw broke;
    if (!avcC || frames.length !== n) throw new Error("The video came out incomplete");
    return new Blob([mp4({ width: W * SCALE, height: H * SCALE, fps: FPS, avcC, frames })], { type: "video/mp4" });
  } finally { if (enc.state !== "closed") enc.close(); }
}
/** Without an encoder of its own (an OS opened over plain http), the browser records the recap as it plays. */
async function recorded(shots: Shot[], mark: string, { onWay, signal }: Making): Promise<Blob> {
  const type = recordAs();
  if (!type) throw new Error("This browser can't make a video. The picture works here.");
  const { c, x } = canvas(W, H, SCALE), long = lasts(shots), parts: Blob[] = [];
  drawFilm(x, shots, 0, mark);
  const stream = c.captureStream(FPS), rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: BITS });
  rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
  const done = new Promise<void>((yes, no) => { rec.onstop = () => yes(); rec.onerror = () => no(new Error("The video couldn't be recorded")); });
  rec.start(500);
  try {
    const began = performance.now();
    for (let at = 0; at < long; at = (performance.now() - began) / 1000) { stopped(signal); drawFilm(x, shots, at, mark); onWay?.(at / long); await new Promise((r) => setTimeout(r, 1000 / FPS / 2)); }
  } finally { if (rec.state !== "inactive") rec.stop(); stream.getTracks().forEach((t) => t.stop()); }
  await soon(done); stopped(signal);
  return new Blob(parts, { type: type.split(";")[0] });
}
/** A name a person would give the file. */
export const fileName = (r: Recap, what: string, type: string) => `Baselyn ${r.year} ${what}.${type === "image/png" ? "png" : type === "video/webm" ? "webm" : "mp4"}`;
