// File previews (src/preview/): what the browser needs to show any file, and HTML pages rendered safely.
//   • info / thumb: a file's size, date and where it is (which Library path, project folder or Files workspace holds
//     it); a converted picture for HEIC. Every one goes through the Files workspaces' (server/files.ts), the Library's
//     (server/library.ts) or the agent-document (server/media.ts) path checks: nothing here reads a raw path.
//   • An HTML file is shown RENDERED, in <iframe sandbox="allow-scripts"> — never allow-same-origin. A page in there has
//     no origin, so the browser doesn't send the SameSite=Strict login cookie with anything it asks for, and its own
//     relative css / js / images couldn't load through the cookie routes. They load with a preview ticket instead:
//       – minted only for the logged-in user (the cookie routes below; an agent key is refused) and only for an HTML
//         file that passed the path checks; 128 random bits; kept in memory; gone after 10 idle minutes; capped in number
//       – bound to that file's FOLDER (or, for a document an agent linked from outside the Library and the workspaces,
//         to that one file), never to the workspace
//       – /os/preview/<ticket>/<path inside the folder>: GET / HEAD only, no "..", no dot-files, the real path inside
//         the folder (a link leading out is refused), web asset types only, and the sandbox CSP on every response.
//     The ticket is not a login: it opens that folder's web assets and nothing under /os/api. The page's scripts can't
//     fetch (connect-src 'none'), post a form, open a window or navigate the OS; and what the OS loads is ?frame=1, a
//     scriptless frame around the page whose CSP keeps the page from navigating itself anywhere but its own folder, so
//     it can't carry what it read (or what was typed into it) to another site.
//   • A "fit" ticket (fit: true; a Crew chat drawing a page an agent linked, src/views/chat-extras.tsx) is the same in
//     every way but one: each HTML page it serves ends with one script of ours, server/chat-page-fit.js (served as
//     __bwos-fit.js under the same ticket, the same CSP), which tells the chat how tall the page is, by postMessage,
//     as a plain number. It's kept apart from the plain ticket for that file, so the drawer and the new tab never get it.
import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { basename, dirname, extname, join } from "node:path";
import { config } from "./config.ts";
import * as features from "./features.ts";
import * as files from "./files.ts";
import * as library from "./library.ts";
import * as projects from "./projects.ts";
import { docPath } from "./media.ts";
import { realpath } from "./share-fs.ts";

const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// ── Which file ───────────────────────────────────────────
// { ws, path } = a Files workspace (a number, or p:<project id>); { library } = a Library path; { doc } = the absolute
// path of a text document an agent linked (MEDIA:/abs/page.html), allowed only where server/media.ts allows it; with
// { from } (the chat that linked it, server/linked.ts), any file of any type that chat linked, unless it's blocked.
export type Source = { ws?: unknown; path?: unknown; library?: unknown; doc?: unknown; from?: unknown };
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const hidden = (rel: string) => rel.split(/[\\/]/).some((part) => part.startsWith("."));

async function openSource(src: Source) {
  try {
    if (str(src.doc)) {
      const abs = await docPath(str(src.doc), str(src.from), !!str(src.from));
      return { abs, file: await files.openAside(abs, abs, true), rel: "", kind: "doc" as const, at: null };
    }
    if (typeof src.library === "string") {
      const r = await library.assetAt(src.library);
      return { abs: r.abs, file: await files.openAside(r.abs, r.base), rel: src.library, kind: "library" as const, at: library.officeFacts(r) };
    }
    if (src.ws === undefined || src.ws === null || src.ws === "") throw new Error("which file?");
    if (!features.on("files")) throw fail(404, features.FEATURE_OFF); // a workspace's files go with the Files switch
    const rel = str(src.path);
    const { ws, abs, file } = await files.openWorkspaceFile(files.wsOf(src.ws), rel);
    return { abs, file, rel, kind: "files" as const, at: files.officeFacts(ws, abs) };
  } catch (e: any) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") throw fail(404, "That file isn't there any more. It was moved, renamed or deleted.");
    throw fail(typeof e?.code === "number" ? e.code : 400, e?.message ?? String(e));
  }
}
async function fileOf(src: Source) {
  const { file, ...r } = await openSource(src);
  file.close();
  return { ...r, real: file.real, size: file.size, mtime: file.mtime };
}
export const sourceOf = (u: URL): Source => (u.searchParams.has("doc") ? { doc: u.searchParams.get("doc"), from: u.searchParams.get("from") ?? "" } : u.searchParams.has("library") ? { library: u.searchParams.get("library") } : { ws: u.searchParams.get("ws"), path: u.searchParams.get("path") });

/** Where an absolute path is for the OS: its Library path, and the project folder or Files workspace that holds it. */
export async function spot(abs: string) {
  const out: { library: string | null; files: { ws: number | string; path: string } | null } = { library: null, files: null };
  if (typeof abs !== "string" || !abs.startsWith("/")) return out;
  const real = (p: string) => realpath(p).catch(() => p), mine = await real(abs);
  const inside = async (root: string) => { for (const b of new Set([root.replace(/\/+$/, ""), await real(root)])) if (abs.startsWith(b + "/")) return abs.slice(b.length + 1); return null; };
  const same = (s: Source) => fileOf(s).then((f) => f.real === mine, () => false);
  const lib = await inside(config.library.root);
  if (lib && !hidden(lib) && await same({ library: lib })) out.library = lib;
  try { for (const p of projects.agentList().projects) { const rel = await inside(p.path); if (rel && await same({ ws: `p:${p.id}`, path: rel })) { out.files = { ws: `p:${p.id}`, path: rel }; break; } } } catch {}
  if (!out.files) for (const w of files.workspaces().sort((a, b) => Number(b.writable) - Number(a.writable) || b.path.length - a.path.length)) {
    const rel = await inside(w.path);
    if (rel && await same({ ws: w.index, path: rel })) { out.files = { ws: w.index, path: rel }; break; }
  }
  return out;
}

const EDITABLE = /\.(md|markdown|txt|json|ya?ml|csv)$/i; // what the Files notes editor saves (server/files.ts)
/** What the preview header shows, and whether the notes editor can save it. */
export async function info(src: Source) {
  const f = await fileOf(src);
  const name = basename(f.abs);
  let where = "", editable = false;
  const o = f.at;
  if (o) {
    const dir = dirname(o.rel);
    where = dir && dir !== "." ? `${o.label} → ${dir}` : o.label;
    editable = f.kind === "files" && !o.why && EDITABLE.test(name) && f.size <= 512 * 1024;
  }
  return { name, size: f.size, mtime: f.mtime.toISOString(), abs: f.abs, where, editable, at: f.kind === "files" ? null : await spot(f.abs) };
}
/** A scaled, converted picture (HEIC, TIFF, or one too big to load whole); null when sharp can't read it. */
export async function thumb(src: Source, width: number) {
  const { abs, file } = await openSource(src);
  try { return await library.thumbAbs(abs, width, file); }
  catch { return null; }
  finally { file.close(); }
}

// ── Tickets ──────────────────────────────────────────────
// BWOS_PREVIEW_IDLE_MS only ever shortens the idle time (the tests use it to watch a ticket expire)
const IDLE_MS = Math.min(Number(process.env.BWOS_PREVIEW_IDLE_MS) || 10 * 60_000, 10 * 60_000), MAX_TICKETS = 200;
// A stage ticket (Studio → Edit Bay, server/motion.ts) is a motion preview's folder: its page gets the OS's own scripts
// added when it's served (the start-up settings before the page's scripts, the bridge after them), and those scripts
// are files of this repo or the renderer's install, served under fixed names. Nothing is written into the folder.
export type Stage = { entry: string; head: string; tail: string[]; files: Record<string, string>; fonts: boolean; drop?: RegExp };
type Ticket = { id: string; dir: string; only: string | null; used: number; stage?: Stage; fit?: boolean };
const FIT_NAME = "__bwos-fit.js", FIT_FILE = join(import.meta.dirname, "chat-page-fit.js"), FIT_MAX = 8 * 1024 * 1024;
const tickets = new Map<string, Ticket>(); // by id
const sweep = (now = Date.now()) => { for (const t of tickets.values()) if (now - t.used > IDLE_MS) tickets.delete(t.id); };
function ticket(id: string) {
  const t = tickets.get(id);
  if (!t) return null;
  if (Date.now() - t.used > IDLE_MS) { tickets.delete(id); return null; }
  t.used = Date.now();
  return t;
}
const enc = (rel: string) => rel.split("/").map(encodeURIComponent).join("/");

/** A ticket for one HTML file: `url` is the page inside its sandbox frame, `page` the page itself. `fit: true`: a fit
 *  ticket (above), for a page a Crew chat shows live. */
export async function mint(src: Source & { fit?: unknown }) {
  const fit = src.fit === true;
  const f = await fileOf(src);
  if (f.rel && hidden(f.rel)) throw fail(400, "Hidden files aren't previewed.");
  const real = f.real;
  if (!/\.html?$/i.test(f.abs) || !/\.html?$/i.test(real)) throw fail(400, "Only HTML pages open as a rendered preview.");
  if (basename(real).startsWith(".")) throw fail(400, "Hidden files aren't previewed.");
  const dir = dirname(real), only = f.kind === "doc" ? basename(real) : null;
  sweep();
  let t = [...tickets.values()].find((x) => x.dir === dir && x.only === only && !!x.fit === fit && (!fit || !x.stage)); // one live ticket per folder (a fit one apart)
  if (!t) {
    if (tickets.size >= MAX_TICKETS) tickets.delete([...tickets.values()].sort((a, b) => a.used - b.used)[0].id);
    t = { id: randomBytes(16).toString("base64url"), dir, only, used: Date.now(), ...(fit ? { fit } : {}) };
    tickets.set(t.id, t);
  }
  t.used = Date.now();
  const page = `/os/preview/${t.id}/${enc(basename(real))}`;
  return { url: `${page}?frame=1`, page, name: basename(f.abs), idleMinutes: IDLE_MS / 60_000 };
}

/** `tag` as the first thing in a page: after any leading comments and the doctype, before anything else (so never
 *  inside a comment that happens to say <head>, Codex review round 3). The parser puts it in the head. */
export function atTop(html: string, tag: string) {
  const lead = html.match(/^\uFEFF?(?:\s|<!--[\s\S]*?-->)*(?:<!doctype[^>]*>)?/i)?.[0] ?? "";
  return lead + tag + html.slice(lead.length);
}

/** A stage ticket for a motion preview folder (server/motion.ts; owner only, like every motion route). `url` is the
 *  page inside its sandbox frame. A new stage for the same folder replaces the one before. */
export function mintStage(dir: string, stage: Stage) {
  const real = realpathSync(dir);
  if (!/^[\w.-]+\.html$/.test(stage.entry) || Object.keys(stage.files).some((n) => !/^__bwos-[\w.-]+\.js$/.test(n))) throw fail(400, "not a stage");
  sweep();
  let t = [...tickets.values()].find((x) => x.dir === real && x.stage);
  if (!t) {
    if (tickets.size >= MAX_TICKETS) tickets.delete([...tickets.values()].sort((a, b) => a.used - b.used)[0].id);
    t = { id: randomBytes(16).toString("base64url"), dir: real, only: null, used: Date.now() };
    tickets.set(t.id, t);
  }
  t.stage = stage;
  t.used = Date.now();
  const page = `/os/preview/${t.id}/${enc(stage.entry)}`;
  return { url: `${page}?frame=1`, page, idleMinutes: IDLE_MS / 60_000 };
}

// ── Serving ──────────────────────────────────────────────
// only what a static page needs; everything else in the folder (.env, .ts, .sqlite, .docx, …) is refused
const WEB: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
  ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".weba": "audio/webm", ".ogg": "audio/ogg", ".vtt": "text/vtt; charset=utf-8",
};
// A sandboxed page has no origin, so fonts and module scripts (always fetched with CORS) need this to load at all. It
// only ever reaches files the ticket already hands to whoever holds it.
const CORS = new Set([".woff", ".woff2", ".ttf", ".otf", ".js", ".mjs"]);
const HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow" };

// What a previewed page may load: its own folder through its ticket, inline style and script, data: and blob: pictures.
// No fetch / XHR / WebSocket / beacon (connect-src), no forms, no <base>, no plugins, nothing from another site or from
// the rest of the OS. WebRTC: `webrtc 'block'` is in the policy, but browsers don't enforce it yet (Chromium and WebKit
// ignore it today), so a live page's script could still try a WebRTC connection out; the page still has no origin, no
// cookie and no way to reach the OS. "sandbox allow-scripts" makes the page origin-less even if it's opened with no frame around it.
const own = (host: string, id: string) => (/^[A-Za-z0-9.-]+(:\d+)?$/.test(host) ? `http://${host}/os/preview/${id}/ https://${host}/os/preview/${id}/` : "'self'");
// A motion preview may also take Google's fonts (Remotion's @remotion/google-fonts, which the render loads the same way:
// it fetches the font files, so they need connect-src too). Nothing else: still no way to the OS or any other site.
function pageCsp(host: string, id: string, fonts = false) {
  const o = own(host, id), g = fonts ? " https://fonts.googleapis.com" : "", gs = fonts ? " https://fonts.gstatic.com" : "";
  return `sandbox allow-scripts; default-src 'none'; img-src ${o} data: blob:; media-src ${o} data: blob:; style-src ${o} 'unsafe-inline'${g}; `
    + `script-src ${o} 'unsafe-inline'; font-src ${o} data:${gs}; frame-src ${o}; connect-src ${fonts ? `https://fonts.gstatic.com${g}` : "'none'"}; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'self'; webrtc 'block'`;
}
// The frame around a page (?frame=1) is what the OS and "open in a new tab" actually load. It has no script and no
// content of its own: one <iframe sandbox="allow-scripts"> holding the page, and a CSP whose frame-src is that ticket's
// folder. A browser checks a frame's navigations against its parent's frame-src, so a page that tries to send itself
// to another site (taking what it read, or what was typed into it, along) is stopped. It can't be sandboxed itself:
// a page's frame-ancestors never matches an origin-less parent, so the page inside would be refused.
const frameCsp = (host: string, id: string) => `default-src 'none'; frame-src ${own(host, id)}; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`;
const gone = (res: ServerResponse, code = 404) => { res.writeHead(code, { ...HEADERS, "content-type": "text/plain; charset=utf-8", "content-security-policy": "sandbox; default-src 'none'" }); res.end(code === 405 ? "read-only" : "not found"); };

/** Every /os/preview/* request. No login: the ticket in the path is the key, and it only opens its folder's web assets. */
export async function handle(req: IncomingMessage, res: ServerResponse, url: URL) {
  try { await serve(req, res, url); } catch { if (!res.headersSent) gone(res); else res.destroy(); }
}
async function serve(req: IncomingMessage, res: ServerResponse, url: URL) {
  if (req.method !== "GET" && req.method !== "HEAD") return gone(res, 405);
  const m = url.pathname.match(/^\/os\/preview\/([A-Za-z0-9_-]{16,64})\/(.+)$/);
  const t = m && ticket(m[1]);
  if (!m || !t) return gone(res);
  let parts: string[];
  try { parts = m[2].split("/").map(decodeURIComponent); } catch { return gone(res); }
  if (parts.some((p) => !p || p === "." || p === ".." || p.startsWith(".") || /[\\/\u0000]/.test(p))) return gone(res);
  const host = req.headers.host ?? "";
  // a fit ticket's one script of ours (a file of the OS under a fixed name), before the one-file rule below
  if (t.fit && parts.length === 1 && parts[0] === FIT_NAME) {
    const file = await files.openAside(FIT_FILE, FIT_FILE, true);
    try {
      res.writeHead(200, { ...HEADERS, "content-type": WEB[".js"], "content-security-policy": pageCsp(host, t.id), "content-length": file.size });
      if (req.method === "HEAD") return res.end();
      return file.stream(res);
    } finally { file.close(); }
  }
  if (t.only && (parts.length !== 1 || parts[0] !== t.only)) return gone(res);
  // a stage's own scripts (the bridge, the HyperFrames runtime): files of the OS, under their fixed names
  const extra = t.stage && parts.length === 1 ? t.stage.files[parts[0]] : undefined;
  if (extra) {
    const path = realpathSync.native(extra);
    const file = await files.openAside(path, path, true);
    try {
      res.writeHead(200, { ...HEADERS, "content-type": WEB[".js"], "content-security-policy": pageCsp(host, t.id, true), "access-control-allow-origin": "*", "content-length": file.size });
      if (req.method === "HEAD") return res.end();
      return file.stream(res);
    } finally { file.close(); }
  }
  const abs = join(t.dir, ...parts);
  const ext = extname(abs).toLowerCase(), type = WEB[ext];
  if (!type) return gone(res);
  // a single-file ticket opens only its own file as it was when the ticket was made: the canonical path itself, never
  // through a link (one swapped in for it since can't serve a file beside it)
  const file = await (t.only ? files.openAside(abs, abs, true) : files.openAside(abs, t.dir, true));
  try {
    if (basename(file.real).startsWith(".") || !WEB[extname(file.real).toLowerCase()]) return gone(res);
    return await serveFile(req, res, url, t, parts, host, ext, type, file);
  } finally { file.close(); }
}

// `tag` just before the page's last </body>, or at the end when it has none. One pass over the page: a pattern that looks
// ahead for a later </body> from each one rescans the rest of the file every time, and a big page full of them stalled
// the whole server.
function beforeBodyEnd(html: string, tag: string) {
  let at = -1;
  for (const m of html.matchAll(/<\/body>/gi)) at = m.index;
  return at < 0 ? html + tag : html.slice(0, at) + tag + html.slice(at);
}

async function serveFile(req: IncomingMessage, res: ServerResponse, url: URL, t: Ticket, parts: string[], host: string, ext: string, type: string, file: files.OpenedAside) {
  if (url.searchParams.get("frame") === "1" && /^\.html?$/.test(ext)) {
    const name = esc(parts[parts.length - 1]);
    const page = `/os/preview/${t.id}/${enc(parts.join("/"))}`;
    res.writeHead(200, { ...HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": frameCsp(host, t.id) });
    return res.end(req.method === "HEAD" ? undefined : `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${name}</title>
<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style></head>
<body><iframe sandbox="allow-scripts" src="${esc(page)}" title="${name}"></iframe></body></html>`);
  }

  // a stage's page: the start-up settings at the top of <head>, the stage's scripts at the end of <body>
  if (t.stage && parts.length === 1 && parts[0] === t.stage.entry) {
    const st = t.stage, html = (await file.bytes()).toString("utf8").replace(st.drop ?? /(?!)/g, ""); // a tag meant for elsewhere (motion: the server-side fence)
    const top = `<script>${st.head}</script>`, tail = st.tail.map((n) => `<script src="${esc(n)}"></script>`).join("");
    const page = beforeBodyEnd(atTop(html, top), tail);
    const body = Buffer.from(page);
    res.writeHead(200, { ...HEADERS, "content-type": type, "content-security-policy": pageCsp(host, t.id, st.fonts), "content-length": body.length });
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  // a fit ticket's page: the measuring script at the end of <body> (a page too big to hold in memory goes as it is)
  if (t.fit && /^\.html?$/.test(ext) && file.size <= FIT_MAX) {
    const body = Buffer.from(beforeBodyEnd((await file.bytes()).toString("utf8"), `<script src="${FIT_NAME}"></script>`));
    res.writeHead(200, { ...HEADERS, "content-type": type, "content-security-policy": pageCsp(host, t.id), "content-length": body.length });
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  const head = { ...HEADERS, "content-type": type, "content-security-policy": pageCsp(host, t.id, !!t.stage?.fonts), "accept-ranges": "bytes", ...(CORS.has(ext) ? { "access-control-allow-origin": "*" } : {}) };
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range && file.size > 0 && (range[1] || range[2])) {
    const start = range[1] ? parseInt(range[1]) : Math.max(0, file.size - parseInt(range[2]));
    const end = range[1] && range[2] ? Math.min(parseInt(range[2]), file.size - 1) : file.size - 1;
    if (start > end || start >= file.size) { res.writeHead(416, { ...HEADERS, "content-security-policy": "sandbox; default-src 'none'", "content-range": `bytes */${file.size}` }); return res.end(); }
    res.writeHead(206, { ...head, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${file.size}` });
    if (req.method === "HEAD") return res.end();
    return file.stream(res, { start, end });
  }
  res.writeHead(200, { ...head, "content-length": file.size });
  if (req.method === "HEAD") return res.end();
  file.stream(res);
}
