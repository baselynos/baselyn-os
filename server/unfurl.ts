// Link previews (the card Discord shows under a link): title, site, a short description, a thumbnail, and for
// videos the length, channel and views. Used by Ideas, Watch later and Jade's Digest.
//   YouTube  watch page (title, channel, length, views, date, description) + its thumbnail
//   Reddit   the post's .json (title, subreddit, score, comments, preview image)
//   X        publish.twitter.com oEmbed (author + text)
//   anything else  OpenGraph / Twitter-card / <title> tags
// This server sits on the owner's LAN, so fetching is fenced: http(s) on standard ports only, every hop of every
// redirect re-checked, and the DNS answer checked at connect time — private, loopback, link-local, CGNAT
// (Tailscale) and multicast addresses are refused, so a link can't be used to reach the home network.
// Thumbnails are downloaded once, shrunk and served from this origin (no hotlinking, nothing leaks per view).
import { request as httpReq, type IncomingMessage } from "node:http";
import { request as httpsReq } from "node:https";
import { lookup as dnsLookup } from "node:dns";
import { isIP } from "node:net";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import sharp from "sharp";
import { DATA } from "./config.ts";
import { blockedIp } from "./public-ip.ts";
import * as C from "./content.ts";

const THUMBS = join(DATA, "previews");
// BWOS_PREVIEWS=off (a test that mustn't reach YouTube): nothing is fetched, a preview or picture just isn't there
const OFF = process.env.BWOS_PREVIEWS === "off";
export const previewsOff = OFF;
mkdirSync(THUMBS, { recursive: true });
const UA = "Mozilla/5.0 (compatible; BaselynOS/1.0; +link preview)";
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";

C.db.exec(`create table if not exists previews (url text primary key, data text not null, fetched_at text not null, error text)`);

export type Preview = {
  url: string; kind: "youtube" | "reddit" | "x" | "web"; site: string; title: string; description: string; author: string | null;
  image: string | null; durationSec: number | null; views: number | null; published: string | null;
  score: number | null; comments: number | null; fetchedAt: string; error: string | null;
};

// ── Fenced fetching ────────────────────────────────────
// (the address test itself lives in server/public-ip.ts, shared with Kitchen's product pictures, which mustn't load
// this file's content database)
export { blockedIp };

// DNS is checked when the socket connects (not before), so a name can't resolve public, then private.
function fencedLookup(host: string, opts: any, cb: (...a: any[]) => void) {
  dnsLookup(host, { ...opts, all: true }, (err, addrs: any) => {
    if (err) return cb(err);
    const list = (Array.isArray(addrs) ? addrs : [{ address: addrs, family: 4 }]) as { address: string; family: number }[];
    const bad = list.find((a) => blockedIp(a.address));
    if (bad || !list.length) return cb(Object.assign(new Error(`refusing to fetch a private address (${host})`), { code: "EPRIVATE" }));
    if (opts?.all) cb(null, list);
    else cb(null, list[0].address, list[0].family);
  });
}

function checkUrl(raw: string) {
  const u = new URL(raw);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("only web links");
  if (u.port && u.port !== "80" && u.port !== "443") throw new Error("non-standard port");
  if (u.username || u.password) throw new Error("links with credentials aren't fetched");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && blockedIp(host)) throw new Error("private address");
  if (/^(localhost|.*\.local|.*\.localhost|.*\.internal|.*\.lan|.*\.home\.arpa)$/i.test(host)) throw new Error("local name");
  return u;
}

export async function fencedGet(raw: string, opts: { maxBytes?: number; timeoutMs?: number; accept?: string; headers?: Record<string, string>; truncate?: boolean } = {}) {
  const max = opts.maxBytes ?? 2_000_000;
  let url = checkUrl(raw);
  for (let hop = 0; hop < 5; hop++) {
    const res: IncomingMessage = await new Promise((resolve, reject) => {
      const req = (url.protocol === "https:" ? httpsReq : httpReq)(url, {
        method: "GET", lookup: fencedLookup as any, timeout: opts.timeoutMs ?? 8000,
        headers: { "user-agent": UA, accept: opts.accept ?? "text/html,application/xhtml+xml,*/*;q=0.8", "accept-language": "en-US,en;q=0.9", "accept-encoding": "gzip, deflate, br", ...opts.headers },
      }, resolve);
      req.on("timeout", () => req.destroy(new Error("timed out")));
      req.on("error", reject);
      req.end();
    });
    if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.resume();
      url = checkUrl(new URL(res.headers.location, url).toString());
      continue;
    }
    const enc = String(res.headers["content-encoding"] ?? "");
    const stream = enc.includes("br") ? res.pipe(createBrotliDecompress()) : enc.includes("gzip") ? res.pipe(createGunzip()) : enc.includes("deflate") ? res.pipe(createInflate()) : res;
    const chunks: Buffer[] = [];
    let n = 0;
    try {
      for await (const c of stream) {
        n += (c as Buffer).length;
        chunks.push(c as Buffer);
        if (n > max) { if (opts.truncate) { res.destroy(); break; } res.destroy(); throw new Error("response too large"); }
      }
    } catch (e: any) { if (!opts.truncate || !chunks.length) throw e; }
    return { status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), body: Buffer.concat(chunks), finalUrl: url.toString() };
  }
  throw new Error("too many redirects");
}

// ── Parsing ────────────────────────────────────────────
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1))) : ENT[e.toLowerCase()] ?? m);
const clip = (s: string | null | undefined, n: number) => { const t = (s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t; };

export function metaTags(html: string) {
  const head = html.slice(0, 400_000);
  const out: Record<string, string> = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = m[0];
    const key = (tag.match(/\b(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i)?.[1] ?? "").toLowerCase();
    const val = tag.match(/\bcontent\s*=\s*"([^"]*)"/i)?.[1] ?? tag.match(/\bcontent\s*=\s*'([^']*)'/i)?.[1];
    if (key && val !== undefined && !(key in out)) out[key] = decode(val);
  }
  const title = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  if (title) out["html:title"] = decode(title.trim());
  return out;
}

export { youtubeId, normalizeUrl } from "./urls.ts";
import { youtubeId } from "./urls.ts";

async function cacheImage(src: string | null | undefined, base: string, youtube = false): Promise<string | null> {
  if (!src) return null;
  try {
    const abs = new URL(decode(src), base).toString();
    const key = createHash("sha1").update(abs).digest("hex");
    const out = join(THUMBS, `${key}.webp`);
    if (existsSync(out)) return key;
    const r = await fencedGet(abs, { maxBytes: 8_000_000, accept: "image/avif,image/webp,image/*,*/*;q=0.5", timeoutMs: 10000 });
    if (r.status >= 400 || !r.body.length) return null;
    // 16:9 cards; YouTube's hqdefault is 4:3 with black bars, which the crop removes
    await sharp(r.body, { animated: false }).rotate().resize({ width: 640, height: 360, fit: "cover", position: youtube ? "centre" : "attention" }).webp({ quality: 76 }).toFile(out);
    return key;
  } catch { return null; }
}
/** A preview's picture for a part of the OS that keeps its own previews (Messages: inside its own private folder, never
 *  here): fetched behind the same fence, made small, and handed back as a data: address. Nothing is written. */
export async function imageData(src: string | null | undefined, base: string, youtube = false): Promise<string | null> {
  if (!src) return null;
  try {
    const abs = new URL(decode(src), base).toString();
    const r = await fencedGet(abs, { maxBytes: 8_000_000, accept: "image/avif,image/webp,image/*,*/*;q=0.5", timeoutMs: 10000 });
    if (r.status >= 400 || !r.body.length) return null;
    const out = await sharp(r.body, { animated: false }).rotate().resize({ width: 320, height: 180, fit: "cover", position: youtube ? "centre" : "attention" }).webp({ quality: 60 }).toBuffer();
    return `data:image/webp;base64,${out.toString("base64")}`;
  } catch { return null; }
}
type Img = (src: string | null | undefined, base: string, youtube?: boolean) => Promise<string | null>;
/** A YouTube video's thumbnail (Pages' Songs rows and the videos to pick from): fetched once from YouTube's image
 *  server, cropped to 16:9 and kept here like every other preview picture. The file, or null. */
export async function youtubeThumb(id: string): Promise<string | null> {
  if (OFF || !/^[\w-]{11}$/.test(id)) return null;
  const key = await cacheImage(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, "https://www.youtube.com/", true);
  return key ? previewImagePath(key) : null;
}
export const previewImagePath = (key: string) => {
  if (!/^[a-f0-9]{40}$/.test(key)) return null;
  const p = join(THUMBS, `${key}.webp`);
  return existsSync(p) ? p : null;
};

const jsonStr = (html: string, key: string) => {
  const m = html.match(new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`));
  if (!m) return null;
  try { return JSON.parse(`"${m[1]}"`) as string; } catch { return null; }
};

async function youtube(url: string, id: string, img: Img): Promise<Omit<Preview, "fetchedAt" | "error">> {
  const r = await fencedGet(`https://www.youtube.com/watch?v=${id}&hl=en`, { maxBytes: 1_800_000, truncate: true, timeoutMs: 12000, headers: { "user-agent": BROWSER_UA, cookie: "CONSENT=YES+1" } });
  const html = r.body.toString("utf8");
  const tags = metaTags(html);
  const length = html.match(/"lengthSeconds":"(\d+)"/)?.[1];
  const views = html.match(/"viewCount":"(\d+)"/)?.[1];
  let title = jsonStr(html, "title") ?? tags["og:title"] ?? "";
  let author = jsonStr(html, "ownerChannelName") ?? jsonStr(html, "author");
  if (!title || !author) {
    try {
      const o = JSON.parse((await fencedGet(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, { maxBytes: 100_000, accept: "application/json" })).body.toString("utf8"));
      title ||= o.title ?? ""; author ||= o.author_name ?? null;
    } catch {}
  }
  return {
    url, kind: "youtube", site: "YouTube", title: clip(title, 200), description: clip(jsonStr(html, "shortDescription") ?? tags["og:description"], 300),
    author: author ?? null, image: await img(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`, url, true),
    durationSec: length ? Number(length) : null, views: views ? Number(views) : null,
    published: jsonStr(html, "publishDate") ?? jsonStr(html, "uploadDate") ?? null, score: null, comments: null,
  };
}

// Reddit refuses its JSON API to unauthenticated clients (403 from the LAN too), but its oEmbed endpoint answers:
// title and author. The subreddit comes from the link itself. No thumbnail or score without logging in.
async function reddit(url: string): Promise<Omit<Preview, "fetchedAt" | "error"> | null> {
  const u = new URL(url);
  if (!/\/comments\//.test(u.pathname)) return null;
  const r = await fencedGet(`https://www.reddit.com/oembed?url=${encodeURIComponent(url)}`, { maxBytes: 200_000, accept: "application/json" });
  if (r.status >= 400) return null;
  const o = JSON.parse(r.body.toString("utf8"));
  if (!o?.title) return null;
  const sub = u.pathname.match(/^\/(r\/[^/]+)/)?.[1] ?? "Reddit";
  return {
    url, kind: "reddit", site: sub, title: clip(decode(String(o.title)), 200), description: "",
    author: o.author_name ? `u/${o.author_name}` : null, image: null, durationSec: null, views: null,
    published: null, score: null, comments: null,
  };
}

async function tweet(url: string): Promise<Omit<Preview, "fetchedAt" | "error"> | null> {
  const r = await fencedGet(`https://publish.twitter.com/oembed?omit_script=1&dnt=true&url=${encodeURIComponent(url)}`, { maxBytes: 200_000, accept: "application/json" });
  if (r.status >= 400) return null;
  const o = JSON.parse(r.body.toString("utf8"));
  const text = decode(String(o.html ?? "").match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1]?.replace(/<br\s*\/?>/g, " ").replace(/<[^>]+>/g, "") ?? "");
  return { url, kind: "x", site: "X", title: clip(o.author_name ? `${o.author_name} on X` : "Post on X", 200), description: clip(text, 300), author: o.author_name ?? null,
    image: null, durationSec: null, views: null, published: null, score: null, comments: null };
}

async function web(url: string, img: Img): Promise<Omit<Preview, "fetchedAt" | "error">> {
  const r = await fencedGet(url, { maxBytes: 1_500_000, truncate: true, timeoutMs: 10000 });
  if (r.status >= 400) throw new Error(`the site answered ${r.status}`);
  if (!/html|xml/.test(r.type)) {
    const name = decodeURIComponent(new URL(r.finalUrl).pathname.split("/").pop() || "");
    return { url, kind: "web", site: new URL(r.finalUrl).hostname.replace(/^www\./, ""), title: name || url, description: r.type.split(";")[0], author: null,
      image: /^image\//.test(r.type) ? await img(r.finalUrl, url) : null, durationSec: null, views: null, published: null, score: null, comments: null };
  }
  const t = metaTags(r.body.toString("utf8"));
  const host = new URL(r.finalUrl).hostname.replace(/^www\./, "");
  return {
    url, kind: "web", site: t["og:site_name"] || host, title: clip(t["og:title"] || t["twitter:title"] || t["html:title"] || host, 200),
    description: clip(t["og:description"] || t["twitter:description"] || t["description"], 300), author: t["author"] || t["article:author"] || null,
    image: await img(t["og:image"] || t["og:image:url"] || t["twitter:image"] || t["twitter:image:src"], r.finalUrl),
    durationSec: null, views: null, published: t["article:published_time"] || null, score: null, comments: null,
  };
}

/** A link's preview. `o.image` makes its picture (default: kept in data/previews/ and named by a key; Messages passes
 *  imageData, which keeps nothing here). */
export async function fetchPreview(url: string, o: { image?: Img } = {}): Promise<Preview> {
  const now = new Date().toISOString(), img = o.image ?? cacheImage;
  try {
    const id = youtubeId(url);
    const host = new URL(url).hostname;
    const p = id ? await youtube(url, id, img)
      : /(^|\.)reddit\.com$/.test(host) ? (await reddit(url).catch(() => null)) ?? await web(url, img)
      : /^(x|twitter)\.com$/.test(host.replace(/^(www|mobile)\./, "")) ? (await tweet(url).catch(() => null)) ?? await web(url, img)
      : await web(url, img);
    return { ...p, fetchedAt: now, error: null };
  } catch (e: any) {
    let site = "";
    try { site = new URL(url).hostname.replace(/^www\./, ""); } catch {}
    return { url, kind: "web", site, title: url, description: "", author: null, image: null, durationSec: null, views: null, published: null, score: null, comments: null, fetchedAt: now, error: String(e?.message ?? e).slice(0, 200) };
  }
}

// ── Cache + background queue ───────────────────────────
const STALE_MS = 7 * 864e5, RETRY_MS = 6 * 3600e3;
const pending = new Set<string>();
const queue: string[] = [];
let active = 0;
const listeners: ((p: Preview) => void)[] = [];
export const onPreview = (fn: (p: Preview) => void) => listeners.push(fn);

export function cached(urls: string[]): Record<string, Preview> {
  const out: Record<string, Preview> = {};
  const uniq = [...new Set(urls.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 400) {
    const part = uniq.slice(i, i + 400);
    for (const r of C.db.prepare(`select url, data from previews where url in (${part.map(() => "?").join(",")})`).all(...part) as { url: string; data: string }[]) {
      try { out[r.url] = JSON.parse(r.data); } catch {}
    }
  }
  return out;
}

/** Previews we already have; anything missing or stale is fetched in the background. */
export function previews(urls: string[]) {
  const have = cached(urls);
  for (const u of new Set(urls.filter(Boolean))) {
    const p = have[u];
    const age = p ? Date.now() - Date.parse(p.fetchedAt) : Infinity;
    if (!p || age > STALE_MS || (p.error && age > RETRY_MS)) want(u);
  }
  return have;
}
export function want(url: string, force = false) {
  if (OFF || !/^https?:\/\//.test(url) || pending.has(url)) return;
  if (force) C.db.prepare("delete from previews where url = ?").run(url);
  pending.add(url);
  queue.push(url);
  pump();
}
export const isPending = (url: string) => pending.has(url);
function pump() {
  while (active < 3 && queue.length) {
    const url = queue.shift()!;
    active++;
    fetchPreview(url).then((p) => {
      C.db.prepare("insert into previews (url, data, fetched_at, error) values (?,?,?,?) on conflict(url) do update set data = excluded.data, fetched_at = excluded.fetched_at, error = excluded.error")
        .run(url, JSON.stringify(p), p.fetchedAt, p.error);
      for (const fn of listeners) { try { fn(p); } catch {} }
    }).finally(() => { active--; pending.delete(url); pump(); });
  }
}
