// A static site's files, served the way a plain web host serves them (server/project-sites.ts answers a site preview's
// own web address with this). The site sits at the root of its address, so everything a built site expects works as it
// was built: root-relative paths (/assets/app.js), modules, a web manifest, audio and video a part at a time.
//   • GET and HEAD only. A folder answers with its index.html; a folder asked for without its slash is sent to the
//     slash; "/about" answers with about.html when there's no such file or folder; anything else is the site's own
//     404.html (with 404), or a plain line.
//   • Only what's inside the site's folder, by its real path: no "..", nothing hidden (a dot-file, apart from
//     .well-known), no link that leads out, no file with a second name, none of the OS's private files, and only the
//     kinds of file a web page loads (a stray .env, .sqlite, .docx or source file is not there).
//   • The site's own _headers file (the Netlify / Cloudflare Pages kind) is read, and the headers on a short list are
//     sent as the site wrote them: its content policy, its frame guard, its referrer and permissions policies. A site
//     that says it must not be shown inside another page is not: the preview offers a full tab instead.
// No imports from the rest of the server but the file opener, so the tests can ask it directly.
import { lstatSync, realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";
import { openReal, readSmallFile, type OpenedFile } from "./files.ts";

/** What a web page loads, by extension. Anything else in the folder isn't served. */
export const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json", ".map": "application/json",
  ".webmanifest": "application/manifest+json", ".xml": "application/xml", ".txt": "text/plain; charset=utf-8", ".csv": "text/csv; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp", ".cur": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".ogv": "video/ogg",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".oga": "audio/ogg",
  ".opus": "audio/ogg", ".flac": "audio/flac", ".vtt": "text/vtt; charset=utf-8",
  ".wasm": "application/wasm", ".pdf": "application/pdf", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json",
};
/** Files at the top of a site that configure a host, never content: read here (or ignored), not served. */
const HOST_FILES = new Set(["_headers", "_redirects"]);

const plainPart = (part: string) => !!part && part !== "." && part !== ".." && !/[\\/\x00-\x1f\x7f]/.test(part) && (!part.startsWith(".") || part === ".well-known");

/** The path's parts as file names, or null when it isn't a path this serves. `folder`: it ended in a slash. */
export function partsOf(pathname: string): { parts: string[]; folder: boolean } | null {
  if (!pathname.startsWith("/") || pathname.length > 2_000) return null;
  const raw = pathname.slice(1).split("/");
  const folder = raw[raw.length - 1] === "";
  if (folder) raw.pop();
  const parts: string[] = [];
  for (const piece of raw) {
    let part: string;
    try { part = decodeURIComponent(piece); } catch { return null; }
    if (!plainPart(part)) return null;
    parts.push(part);
  }
  if (parts.length > 40 || (parts.length === 1 && HOST_FILES.has(parts[0]))) return null;
  return { parts, folder };
}

const kindOf = (abs: string): "file" | "folder" | null => {
  try { const st = lstatSync(abs); return st.isFile() ? "file" : st.isDirectory() ? "folder" : null; } catch { return null; }
};

/** A file of the site, opened: its real path is inside the site's folder (`root`, itself a real path), it has one name,
 *  and it's a kind a web page loads. Null when it isn't there or isn't served. The caller closes it (or streams it). */
function openIn(root: string, abs: string): { file: OpenedFile; type: string } | null {
  let real: string;
  try { real = realpathSync.native(abs); } catch { return null; }
  if (!real.startsWith(root + sep)) return null;
  const type = TYPES[extname(real).toLowerCase()];
  if (!type || !TYPES[extname(abs).toLowerCase()]) return null;
  const inside = real.slice(root.length + 1).split(sep);
  if (!inside.every(plainPart) || (inside.length === 1 && HOST_FILES.has(inside[0]))) return null;
  try { return { file: openReal(real, { oneName: true }), type }; } catch { return null; }
}

export type Found =
  | { kind: "file"; status: 200 | 404; file: OpenedFile; type: string; path: string }
  | { kind: "redirect"; location: string }
  | { kind: "missing" };

/** What a request for `pathname` (and `search`, kept on a redirect) gets from the site in `root`. */
export function locate(root: string, pathname: string, search = ""): Found {
  const asked = partsOf(pathname);
  const missing = (): Found => {
    const page = openIn(root, join(root, "404.html"));
    return page ? { kind: "file", status: 404, ...page, path: "/404.html" } : { kind: "missing" };
  };
  if (!asked) return missing();
  const { parts, folder } = asked;
  const abs = join(root, ...parts), is = parts.length ? kindOf(abs) : "folder";
  if (folder || !parts.length) {
    if (is !== "folder") return missing();
    const index = openIn(root, join(abs, "index.html"));
    return index ? { kind: "file", status: 200, ...index, path: "/" + [...parts, "index.html"].join("/") } : missing();
  }
  if (is === "file") {
    const found = openIn(root, abs);
    return found ? { kind: "file", status: 200, ...found, path: "/" + parts.join("/") } : missing();
  }
  // a folder asked for without its slash goes to the slash, so the page's relative links resolve inside it (the path
  // is rebuilt from the checked parts: it can only ever name a place on this same address)
  if (is === "folder") return { kind: "redirect", location: "/" + parts.map(encodeURIComponent).join("/") + "/" + search };
  // "/about" is about.html, as static hosts serve it
  if (!extname(parts[parts.length - 1])) {
    const page = openIn(root, abs + ".html");
    if (page) return { kind: "file", status: 200, ...page, path: "/" + parts.join("/") + ".html" };
  }
  return missing();
}

// ── The site's own _headers ───────────────────────────────
/** The headers a site may set for itself. Anything else in its _headers file is left out: nothing that sets a cookie,
 *  sends the visitor elsewhere, or changes how the answer itself is framed on the wire. */
const SITE_HEADERS = new Set([
  "content-security-policy", "content-security-policy-report-only", "x-frame-options", "referrer-policy", "permissions-policy",
  "x-content-type-options", "cross-origin-opener-policy", "cross-origin-embedder-policy", "cross-origin-resource-policy",
  "access-control-allow-origin", "x-xss-protection",
]);
/** One part of a path pattern: its exact words, any one path part (":name"), a part with one "*" in it (what comes
 *  before and after the star), or the rest of the path with one "*" in it (the pattern's last part). */
type PatternPart = { is: "words"; text: string } | { is: "any" } | { is: "star"; before: string; after: string; rest: boolean };
export type HeaderRule = { parts: PatternPart[]; headers: [string, string][] };
/** A site's rules as read. `whole: false` when part of its file couldn't be taken in (too long, too many rules, a
 *  pattern or a frame rule this can't read): the part left out may have been its frame guard, so such a site is
 *  treated as one that refuses frames. */
export type SiteRules = { rules: HeaderRule[]; whole: boolean };
const GUARDS = new Set(["content-security-policy", "x-frame-options"]);
const HEADERS_MAX = 64 * 1024, RULES_MAX = 100;

/** A _headers path pattern, read part by part (between slashes) so that testing a path against it takes one pass, with
 *  nothing to back up over however the pattern or the path is written: ":name" is any one part; a "*" in the last part
 *  is everything from there on (slashes too); a "*" in an earlier part stays inside that part. One "*" a part. A pattern
 *  written any other way isn't a rule. */
function patternOf(text: string): PatternPart[] | null {
  if (!text.startsWith("/") || text.length > 300) return null;
  const pieces = text.slice(1).split("/");
  if (pieces.length > 40) return null;
  const parts: PatternPart[] = [];
  for (const [i, piece] of pieces.entries()) {
    const star = piece.indexOf("*");
    if (star >= 0) {
      if (piece.indexOf("*", star + 1) >= 0) return null;
      parts.push({ is: "star", before: piece.slice(0, star), after: piece.slice(star + 1), rest: i === pieces.length - 1 });
    } else if (/^:[A-Za-z_][A-Za-z0-9_]*$/.test(piece)) parts.push({ is: "any" });
    else parts.push({ is: "words", text: piece });
  }
  return parts;
}
/** Does the path (plain, decoded, starting with a slash) fit the pattern? */
function fits(parts: PatternPart[], pathname: string): boolean {
  const pieces = pathname.slice(1).split("/");
  const within = (part: Extract<PatternPart, { is: "star" }>, text: string) =>
    text.length >= part.before.length + part.after.length && text.startsWith(part.before) && text.endsWith(part.after);
  for (const [i, part] of parts.entries()) {
    if (part.is === "star" && part.rest) return i < pieces.length ? within(part, pieces.slice(i).join("/")) : false;
    const piece = pieces[i];
    if (piece === undefined) return false;
    if (part.is === "words" ? piece !== part.text : part.is === "any" ? !piece : !within(part, piece)) return false;
  }
  return pieces.length === parts.length;
}

/** The rules in a _headers file's text. Lines it can't read are skipped, and a skipped line that may have held a frame
 *  rule (a path pattern it can't read, a rule past the count, a frame header it can't take) makes the result not whole. */
export function parseHeaders(text: string): SiteRules {
  const rules: HeaderRule[] = [];
  let current: HeaderRule | null = null, whole = true;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      const parts = patternOf(line.trim());
      current = parts && rules.length < RULES_MAX ? { parts, headers: [] } : null;
      if (current) rules.push(current); else whole = false;
      continue;
    }
    const at = line.indexOf(":");
    if (!current || at < 1) continue;
    const name = line.slice(0, at).trim().toLowerCase(), value = line.slice(at + 1).trim();
    if (!SITE_HEADERS.has(name) || !value) continue;
    if (value.length > 4_096 || /[^\x20-\x7e]/.test(value) || current.headers.length >= 40) { if (GUARDS.has(name)) whole = false; continue; }
    current.headers.push([name, value]);
  }
  return { rules, whole };
}

/** The site's rules, read from its _headers file: a plain file with one name at the top of the site, 64 KB at most,
 *  opened once with no link followed and checked on what was opened (`root` is the site's real path). */
export function headerRules(root: string): SiteRules {
  const path = join(root, "_headers"), text = readSmallFile(path, HEADERS_MAX);
  if (text !== null) return parseHeaders(text);
  // no file: no rules. A file that's there and can't be read (too big, a link, a second name): rules nobody knows
  let there = true;
  try { lstatSync(path); } catch { there = false; }
  return { rules: [], whole: !there };
}

/** Two sets of a site's headers as one: a header in both keeps both values (two content policies both hold; the same
 *  value twice is said once). For a page reached by another path than its file's own ("/" is "/index.html"). */
export function bothHeaders(a: Record<string, string>, b: Record<string, string>): Record<string, string> {
  const out = { ...a };
  for (const [name, value] of Object.entries(b)) out[name] = !out[name] || out[name] === value ? value : `${out[name]}, ${value}`;
  return out;
}
/** What a site whose rules couldn't be read whole is sent with: no frames (its own guard may be in the part left out). */
export const GUARDED = { "x-frame-options": "DENY" } as const;

/** The path a request names, written one way (decoded, plain parts): what the site's rules are tested against, so a
 *  path spelled another way ("/%61pp/") gets the same headers as the file it reaches. Null when it isn't a path this serves. */
export function plainPathOf(pathname: string): string | null {
  const asked = partsOf(pathname);
  return asked ? "/" + asked.parts.join("/") + (asked.folder && asked.parts.length ? "/" : "") : null;
}

/** The site's own headers for a path (as plainPathOf writes it): every rule that fits, a header set more than once
 *  joined with a comma (two content policies both hold). `secure: false` (a preview on this machine's own http address) leaves out the one
 *  instruction that can't work there, "upgrade-insecure-requests". */
export function headersFor(rules: HeaderRule[], pathname: string, secure = true): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rule of rules) {
    if (!fits(rule.parts, pathname)) continue;
    for (const [name, raw] of rule.headers) {
      const value = !secure && name.startsWith("content-security-policy")
        ? raw.split(";").filter((d) => d.trim().toLowerCase() !== "upgrade-insecure-requests").join(";").trim() : raw;
      if (value) out[name] = out[name] ? `${out[name]}, ${value}` : value;
    }
  }
  return out;
}

/** Do these headers stop the page being shown inside a page on `host` (a page's host, port and all)? X-Frame-Options
 *  says so outright (the page around it is never the site's own address); a content policy does unless its
 *  frame-ancestors lets that page in. `scheme`: how the page around it was opened, or null when that isn't known for
 *  sure (then the site must let it in either way, or it isn't framed: a frame a browser would refuse is never offered). */
export function refusesFrames(headers: Record<string, string>, host: string, scheme: "https" | "http" | null, siteSecure = true): boolean {
  if (headers["x-frame-options"]) return true;
  const page = host.toLowerCase();
  const letsIn = (directive: string[], proto: "https" | "http") => directive.slice(1).some((source) => {
    const s = source.toLowerCase();
    if (s === "*") return true;
    if (s === "https:" || s === "http:") return s === proto + ":";
    const m = /^(?:(https?):\/\/)?(\*\.)?([a-z0-9.-]+(?::\d+)?)$/.exec(s);
    if (!m || (m[1] && m[1] !== proto)) return false;
    // (a source with no scheme means the site's own: an https site lets in only https pages by it)
    if (!m[1] && siteSecure && proto !== "https") return false;
    return m[2] ? page.endsWith("." + m[3]) : page === m[3];
  });
  for (const policy of (headers["content-security-policy"] ?? "").split(",")) {
    const directive = policy.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0]?.toLowerCase() === "frame-ancestors");
    if (!directive) continue;
    if (!(scheme ? [scheme] : ["https", "http"] as const).every((proto) => letsIn(directive, proto))) return true;
  }
  return false;
}

// ── Sending ───────────────────────────────────────────────
/** Send an opened file: whole, or the one part a Range asks for (audio and video ask a part at a time). `headers` are
 *  the answer's own (its type and the rest); the file is closed here, whatever happens. A HEAD answers for the whole
 *  file whatever Range it carries, and so does a request with If-Range (these answers carry nothing to compare it
 *  with, so the part it has may be stale). Exactly the bytes the file had when it was opened are sent: one that shrinks
 *  meanwhile ends the connection instead of leaving the browser waiting for the rest. */
export function send(req: IncomingMessage, res: ServerResponse, file: OpenedFile, status: number, headers: Record<string, string>) {
  try {
    const head = { ...headers, "accept-ranges": "bytes" };
    const onlyHead = req.method === "HEAD";
    const range = status === 200 && !onlyHead && req.headers["if-range"] === undefined ? /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? "")) : null;
    if (range && file.size > 0 && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= file.size) {
        res.writeHead(416, { ...head, "content-range": `bytes */${file.size}`, "content-length": 0 });
        res.end();
        return;
      }
      res.writeHead(206, { ...head, "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${file.size}` });
      return file.stream(res, { start, end });
    }
    res.writeHead(status, { ...head, "content-length": file.size });
    if (onlyHead || file.size === 0) { res.end(); return; }
    file.stream(res, { start: 0, end: file.size - 1 });
  } finally {
    file.close(); // (does nothing once the stream has the file)
  }
}
