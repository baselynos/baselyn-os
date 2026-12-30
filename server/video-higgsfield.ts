// Studio → Video's paid engine: the Higgsfield API (https://api.higgsfield.ai, docs.higgsfield.ai, read 2026-10-11).
// Auth is "Authorization: Key <key id>:<key secret>" from HIGGSFIELD_KEY in the env file (never in config, never sent
// to the browser). Each model is a route; a request is queued (request_id), polled at /requests/<id>/status until
// completed (video.url), failed, nsfw or canceled. The price comes first: POST /estimate<route> with the same body
// answers {"credits": "1.500", "usd": "0.094"} for this account. Failed, NSFW and canceled-while-queued runs aren't
// charged. A start image from the Library goes up through Higgsfield's presigned upload (POST /files/generate-upload-url
// → PUT the bytes → its public_url), kept for 30 minutes so the estimate and the run use the same one.
import { readFileSync, statSync } from "node:fs";
import * as library from "./library.ts";
import type { Model, VideoJob } from "./video.ts";
import { secret } from "./child-env.ts";

// answered: Higgsfield replied with this HTTP status, so a submit it refused was not taken (and isn't charged). A
// network error or a timeout is not an answer: the request may have been taken, and only a resend with the same
// idempotency key (or its status) can tell.
export class HiggsError extends Error {
  code: number; answered: number | null; ownWords: boolean; // ownWords: Higgsfield's own JSON answer ({"detail": …}), not a gateway's page
  constructor(code: number, m: string, answered: number | null = null, ownWords = false) { super(m); this.code = code; this.answered = answered; this.ownWords = ownWords; }
}
/** A refusal: Higgsfield answered and didn't take it — any 4xx, or a 503 in its own words ("model disabled or not
 *  ready"). A 503 page from a gateway in between says nothing about whether the request got through. */
export const refused = (e: unknown) => e instanceof HiggsError && e.answered !== null && (e.answered < 500 || (e.answered === 503 && e.ownWords));
const BASE = () => (process.env.BWOS_HIGGSFIELD_URL ?? "https://api.higgsfield.ai").replace(/\/+$/, "");
function key() {
  const k = (secret("HIGGSFIELD_KEY") ?? "").trim();
  if (k.includes(":")) return k;
  const id = (secret("HIGGSFIELD_KEY_ID") ?? "").trim(), pass = (secret("HIGGSFIELD_KEY_SECRET") ?? "").trim();
  return id && pass ? `${id}:${pass}` : "";
}
export const configured = () => !!key();
const auth = () => ({ authorization: `Key ${key()}` });

// What each model takes. Fields not listed for a route are never sent (Seedance and LTX refuse unknown fields).
type Spec = Model & { t2v: string; i2v: string | null; imageKeepsShape: boolean; sound: "generate_audio" | "sound" | null; resolutionField: boolean; seedField: boolean; aspectField: boolean };
const SPECS: Spec[] = [
  { id: "hf-seedance-2.5", name: "Seedance 2.5", engine: "higgsfield", note: "ByteDance · the most cinematic, with sound · the priciest per second",
    t2v: "/bytedance/seedance-2.5/text-to-video", i2v: "/bytedance/seedance-2.5/image-to-video", imageKeepsShape: false,
    seconds: [4, 5, 6, 8, 10, 12, 15], aspects: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], resolutions: ["480p", "720p", "1080p"],
    audio: "optional", image: true, sound: "generate_audio", resolutionField: true, seedField: false, aspectField: true },
  { id: "hf-kling-3.0-pro", name: "Kling 3.0 Pro", engine: "higgsfield", note: "Kling · strong motion, with sound",
    t2v: "/kling-video/v3.0/pro/text-to-video", i2v: "/kling-video/v3.0/pro/image-to-video", imageKeepsShape: false,
    seconds: [3, 5, 8, 10, 15], aspects: ["16:9", "9:16", "1:1"], resolutions: ["1080p"],
    audio: "optional", image: true, sound: "sound", resolutionField: false, seedField: false, aspectField: true },
  { id: "hf-kling-3.0-std", name: "Kling 3.0 Standard", engine: "higgsfield", note: "Kling · cheaper than Pro, with sound",
    t2v: "/kling-video/v3.0/std/text-to-video", i2v: "/kling-video/v3.0/std/image-to-video", imageKeepsShape: false,
    seconds: [3, 5, 8, 10, 15], aspects: ["16:9", "9:16", "1:1"], resolutions: ["720p"],
    audio: "optional", image: true, sound: "sound", resolutionField: false, seedField: false, aspectField: true },
  { id: "hf-wan-3.0-prime", name: "Wan 3.0 Prime", engine: "higgsfield", note: "Alibaba · good value, with sound",
    t2v: "/alibaba/wan-3.0-prime/text-to-video", i2v: "/alibaba/wan-3.0-prime/image-to-video", imageKeepsShape: true,
    seconds: [2, 3, 5, 8, 10, 15], aspects: ["16:9", "9:16", "1:1", "4:3", "3:4"], resolutions: ["480p", "720p", "1080p"],
    audio: "optional", image: true, sound: "generate_audio", resolutionField: true, seedField: true, aspectField: true },
  { id: "hf-kling-2.5-turbo", name: "Kling 2.5 Turbo", engine: "higgsfield", note: "Kling · the cheapest, silent",
    t2v: "/kling-video/v2.5-turbo/pro/text-to-video", i2v: "/kling-video/v2.5-turbo/pro/image-to-video", imageKeepsShape: false,
    seconds: [5, 10], aspects: ["16:9"], resolutions: ["1080p"],
    audio: "never", image: true, sound: null, resolutionField: false, seedField: false, aspectField: false },
];
export const MODELS: Model[] = SPECS.map(({ id, name, engine, note, seconds, aspects, resolutions, audio, image, imageKeepsShape }) => ({ id, name, engine, note, seconds, aspects, resolutions, audio, image, imageSetsShape: image && !imageKeepsShape }));
const spec = (id: string) => { const s = SPECS.find((x) => x.id === id); if (!s) throw new HiggsError(400, `no Higgsfield model "${id}"`); return s; };

function explain(status: number, d: any, what: string) {
  const own = !!d && typeof d === "object" && "detail" in d;
  const e = explainAs(status, d, what);
  e.ownWords = own;
  return e;
}
function explainAs(status: number, d: any, what: string) {
  const detail = Array.isArray(d?.detail) ? d.detail.map((x: any) => x?.msg ?? JSON.stringify(x)).join("; ") : String(d?.detail ?? d?.error ?? "").trim();
  const said = detail ? `: ${detail.slice(0, 200)}` : "";
  if (status === 401) return new HiggsError(502, "Higgsfield refused the key (HIGGSFIELD_KEY in the env file)", status);
  if (status === 403) return new HiggsError(402, `the Higgsfield balance is too low for this — top it up at console.higgsfield.ai${said}`, status);
  if (status === 404) return new HiggsError(502, `${what} isn't available on this Higgsfield account${said}`, status);
  if (status === 423 || status === 503) return new HiggsError(503, `${what} is busy or switched off at Higgsfield right now — try again later${said}`, status);
  if (status === 400 && /concurrent/i.test(detail)) return new HiggsError(429, `Higgsfield is already making as many as this account allows at once — wait for one to finish${said}`, status);
  if (status === 400 || status === 422) return new HiggsError(400, `Higgsfield didn't accept the settings${said}`, status);
  return new HiggsError(502, `Higgsfield answered HTTP ${status}${said}`, status);
}
async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, ms = 30_000) {
  const r = await fetch(`${BASE()}${path}`, {
    method, headers: { ...auth(), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(ms), redirect: "manual",
  }).catch((e) => { throw new HiggsError(503, `Higgsfield isn't answering (${String(e?.message ?? e).slice(0, 60)})`); });
  const d: any = r.status === 202 || r.status === 204 ? {} : await r.json().catch(() => undefined);
  // a success whose body didn't come through (cut off, timed out) is no answer at all: it may have been taken
  if (r.ok && d === undefined) throw new HiggsError(503, `Higgsfield's answer couldn't be read (HTTP ${r.status})`);
  return { r, d: d ?? null };
}

// a Library picture, uploaded once and reused for 30 minutes (the estimate and the run then point at the same file)
const uploads = new Map<string, { url: string; at: number }>();
const IMAGE_TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };
async function imageUrl(path: string) {
  const a = library.resolveAsset(path);
  const st = statSync(a.abs), k = `${path}|${st.mtimeMs}|${st.size}`;
  const hit = uploads.get(k);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.url;
  const type = IMAGE_TYPES[path.split(".").pop()!.toLowerCase()];
  if (!type) throw new HiggsError(400, "the start image has to be a JPEG, PNG, WebP or GIF");
  if (st.size > 30 * 1024 ** 2) throw new HiggsError(400, "the start image is over 30 MB");
  const { r, d } = await call("POST", "/files/generate-upload-url", { content_type: type });
  if (!r.ok || !d?.upload_url || !d?.public_url) throw explain(r.status, d, "Uploading the start image");
  // the presigned storage address gets only its own headers: never the Higgsfield key
  const put = await fetch(d.upload_url, { method: "PUT", headers: { ...(d.upload_headers ?? { "Content-Type": type }) }, body: new Uint8Array(readFileSync(a.abs)), signal: AbortSignal.timeout(120_000) })
    .catch((e) => { throw new HiggsError(503, `the start image didn't upload (${String(e?.message ?? e).slice(0, 60)})`); });
  if (!put.ok) throw new HiggsError(502, `the start image didn't upload (HTTP ${put.status})`);
  uploads.set(k, { url: String(d.public_url), at: Date.now() });
  return String(d.public_url);
}

/** The route and the JSON body for this job, with only the fields that route takes. */
export async function request(j: VideoJob) {
  const s = spec(j.model);
  const route = j.image ? s.i2v : s.t2v;
  if (!route) throw new HiggsError(400, `${s.name} starts from a prompt only`);
  const body: Record<string, unknown> = { prompt: j.prompt, duration: j.seconds };
  if (j.image) body.image_url = await imageUrl(j.image);
  if (s.aspectField && !(j.image && !s.imageKeepsShape)) body.aspect_ratio = j.aspect;
  if (s.resolutionField) body.resolution = j.resolution;
  if (s.sound === "generate_audio") body.generate_audio = j.audio;
  if (s.sound === "sound") body.sound = j.audio ? "on" : "off";
  if (s.seedField && j.seed) body.seed = j.seed; // 1 to 2147483647, as plan() keeps them
  return { route, body, name: s.name };
}

export type Prepared = { route: string; body: Record<string, unknown>; name: string };
export async function estimate(j: VideoJob) { return quote(await request(j)); }
/** The price of exactly this request. */
export async function quote({ route, body, name }: Prepared) {
  const { r, d } = await call("POST", `/estimate${route}`, body);
  if (!r.ok) throw explain(r.status, d, name);
  // the price has to be there as a number: an empty or missing one is no price, never a free one
  const raw = typeof d?.usd === "number" ? String(d.usd) : typeof d?.usd === "string" ? d.usd.trim() : "";
  if (!/^\d+(\.\d+)?$/.test(raw)) throw new HiggsError(502, `Higgsfield's estimate for ${name} had no price in it`);
  const usd = Number(raw), credits = Number(d?.credits);
  return { usd: Math.round(usd * 1000) / 1000, credits: Number.isFinite(credits) ? credits : null };
}

/** Send a prepared request. The job id is the idempotency key, and a resend sends this same request (kept on the job,
 *  start picture link and all): the same request, charged once. */
export async function submit(jobId: string, { route, body, name }: Prepared) {
  const { r, d } = await call("POST", route, body, { "idempotency-key": `bwos-video-${jobId}` }, 60_000);
  if (!r.ok) throw explain(r.status, d, name);
  if (!d?.request_id) throw new HiggsError(503, "Higgsfield's answer had no request id in it"); // taken or not: unknown
  return String(d.request_id);
}

export async function status(id: string) {
  const { r, d } = await call("GET", `/requests/${encodeURIComponent(id)}/status`, undefined, {}, 15_000);
  if (!r.ok) throw explain(r.status, d, "That request");
  if (typeof d?.status !== "string" || !d.status) throw new HiggsError(503, "Higgsfield's status answer had no status in it");
  return { state: String(d.status), videoUrl: typeof d?.video?.url === "string" ? d.video.url : null, error: typeof d?.error === "string" ? d.error : null };
}

/** Cancel while it's still queued; false once Higgsfield has started on it (then it's charged). */
export async function cancel(id: string) {
  const { r } = await call("POST", `/requests/${encodeURIComponent(id)}/cancel`, undefined, {}, 15_000);
  return r.status === 202 || r.status === 200;
}

/** The finished clip: https only, at most 1.5 GB, from wherever Higgsfield's storage hands it out. No key is sent. */
export async function download(url: string) {
  if (!/^https:\/\//.test(url) && !(process.env.NODE_ENV === "test" && /^http:\/\/127\.0\.0\.1:/.test(url))) throw new HiggsError(502, "Higgsfield's video link isn't https; it wasn't fetched");
  const r = await fetch(url, { signal: AbortSignal.timeout(600_000) }).catch((e) => { throw new HiggsError(503, `the clip didn't download (${String(e?.message ?? e).slice(0, 60)})`); });
  if (!r.ok) throw new HiggsError(502, `the clip didn't download (HTTP ${r.status})`);
  const len = Number(r.headers.get("content-length") ?? 0);
  if (len > 1.5 * 1024 ** 3) throw new HiggsError(502, "the clip is over 1.5 GB; it wasn't saved");
  return Buffer.from(await r.arrayBuffer());
}

