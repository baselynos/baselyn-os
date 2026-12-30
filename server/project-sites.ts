// Site previews: a built website in a project's Web/ folder (Web/<site folder>/index.html and the
// files beside it) runs live, for the owner in the project's Web tab and, for a set time, for the people the project is
// shared with (the share page, server/project-collab.ts).
//
// A built site expects to sit at the root of a web address of its own: root-relative paths (/assets/…), its own content
// policy ('self'), storage, a service worker. The sealed single-page viewer (server/preview.ts) can't give it that, and
// the OS must never run a project's HTML or script on its own address. So:
//   • Every site gets a web address of its own, made from config `projects.siteAddresses` (a pattern per name the OS or
//     a share page is opened on: "*.sites.example.com"), the "*" filled with the site's own name: 20 random hex
//     characters, made once per site folder and kept. That address is a different origin from the OS and from every
//     other site: it can't read the OS's cookies, storage or pages, and the OS answers on it for nothing but that site
//     (server/index.ts sends every request on such a name here before any other handler; a request that came FROM such
//     a page is refused on the OS's own names).
//   • The name is not the key. A site answers only with a pass: a signed cookie for that one address, handed out at
//     /__bwos/open?k=<grant> for a grant that is a minute old at most and made only for the owner (the project's Web
//     tab) or for someone on a live share link while the owner's test run is open. Without one there is a plain page and
//     nothing of the site. So the names can sit in DNS, in TLS handshakes and in certificate logs without opening anything.
//   • A test run is the owner's: a site folder, an end time, Stop. It is checked on every request, so it ends on time,
//     at once on Stop, and with the share link (turned off, replaced, expired): the answer is then "This preview has
//     ended" and the browser is told to drop what the site stored (Clear-Site-Data).
//   • A preview registers no service worker (the script a browser fetches to register one is refused): a worker could
//     keep serving a site's pages from the browser's own copy after the run ended, with the OS never asked again.
//   • The files are served by server/site-serve.ts: GET and HEAD only, nothing outside the folder, no hidden files, web
//     file types only, byte ranges for audio and video, the site's own _headers kept (its frame guard included: a site
//     that refuses to be shown inside another page is offered in a full tab, never framed).
// Nothing here writes into a project's folder.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { DATA, SITE_LABEL, config, siteLabelOf, type SiteAddress } from "./config.ts";
import { ContentError } from "./content-files.ts";
import * as features from "./features.ts";
import { hostText } from "./host-name.ts";
import * as collab from "./project-collab.ts";
import * as projects from "./projects.ts";
import type { Project } from "./projects.ts";
import { linkMay, streamSlot, visitorMay, visitorOf } from "./share-limits.ts";
import * as siteServe from "./site-serve.ts";
import type { ProjectSites, SiteInfo, SiteState } from "../src/lib/project-sites.ts";
import { HOURS_MAX } from "../src/lib/project-sites.ts";

const bad = (message: string, code = 400) => new ContentError(code, message);
const now = () => new Date().toISOString();
const quote = (title: string) => `“${title}”`;

// ── The store ─────────────────────────────────────────────
// data/project-sites.json (600): each site's own name and its test run. The server is the only writer; it is read
// once and kept. A file that's there and can't be read is never written over.
// data/project-sites.key (600): the secret that signs grants and passes, in a file of its own that is made once and
// never written again. The store is replaced whole at every save (a new file each time), and a second name someone
// gave an older copy would go on reading as it was; the key's file is always the same file, so the OS's private-file
// check (by path, and by what a file is) always covers it.
type Run = { until: string; startedAt: string; by: string; stoppedAt: string | null };
type SiteRecord = { id: string; path: string; folder: string; createdAt: string; run: Run | null };
type Store = { v: 1; sites: SiteRecord[] };
const FILE = join(DATA, "project-sites.json"), KEY = join(DATA, "project-sites.key"), TEMP = join(DATA, ".project-sites-tmp");
/** The store, its key and where its temp files are made: private files, never opened by a file route (server/index.ts). */
export const STORE_PATHS = [FILE, KEY, TEMP];
const SITES_MAX = 2_000;
let kept: Store | null = null;
let key: Buffer | null = null;
/** The signing key: read once; made the first time it's needed (exclusively: two starts at once keep one). */
function secret(): Buffer {
  if (key) return key;
  const unreadable = () => bad("Site previews can’t be read on this OS right now.", 503);
  const read = () => {
    const text = readFileSync(KEY, "utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(text)) throw unreadable();
    return Buffer.from(text, "hex");
  };
  try { return (key = read()); } catch (error: any) { if (error?.code !== "ENOENT") throw error instanceof ContentError ? error : unreadable(); }
  try {
    mkdirSync(DATA, { recursive: true });
    writeFileSync(KEY, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  } catch (error: any) { if (error?.code !== "EEXIST") throw unreadable(); }
  try { return (key = read()); } catch { throw unreadable(); }
}

function load(): Store {
  if (kept) return kept;
  let text: string;
  try { text = readFileSync(FILE, "utf8"); } catch (error: any) {
    if (error?.code === "ENOENT") return (kept = { v: 1, sites: [] });
    throw bad("Site previews can’t be read on this OS right now.", 503);
  }
  let store: Store;
  try { store = JSON.parse(text); } catch { throw bad("Site previews can’t be read on this OS right now.", 503); }
  if (store?.v !== 1 || !Array.isArray(store.sites)) throw bad("Site previews can’t be read on this OS right now.", 503);
  store = { v: 1, sites: store.sites }; // (nothing else is kept or written back)
  // only records that read whole are kept (a run with a date that isn't one is no run; a name used twice is the first's)
  const seen = new Set<string>(), when = (v: unknown) => typeof v === "string" && Number.isFinite(Date.parse(v));
  store.sites = store.sites.filter((s) => {
    if (!s || typeof s.id !== "string" || !SITE_LABEL.test(s.id) || seen.has(s.id) || typeof s.path !== "string" || !s.path || typeof s.folder !== "string" || !plainName(s.folder)) return false;
    seen.add(s.id);
    const run = s.run as Partial<Run> | null | undefined;
    s.run = run && when(run.until) && when(run.startedAt) && (run.stoppedAt === null || run.stoppedAt === undefined || when(run.stoppedAt))
      ? { until: run.until!, startedAt: run.startedAt!, by: typeof run.by === "string" ? run.by.slice(0, 80) : "", stoppedAt: run.stoppedAt ?? null } : null;
    return true;
  });
  return (kept = store);
}
function save(store: Store) {
  const temp = join(TEMP, `${randomUUID()}.tmp`);
  try {
    mkdirSync(TEMP, { recursive: true, mode: 0o700 });
    writeFileSync(temp, JSON.stringify(store, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(temp, FILE);
  } catch {
    try { rmSync(temp, { force: true }); } catch { /* keep the save error */ }
    kept = null; // what's in memory may hold the change that wasn't saved: read the file again next time
    throw bad("Couldn’t save this change. Try again.", 500);
  }
}

// ── A project's sites ─────────────────────────────────────
const plainName = (name: string) => !!name && name.length <= 120 && !name.startsWith(".") && !/[/\\\x00-\x1f\x7f]/.test(name);
/** A plain folder at exactly this path: not a link, nothing on the way a link. */
const plainDir = (path: string) => { try { return lstatSync(path).isDirectory() && realpathSync.native(path) === path; } catch { return false; } };
const WEB = "Web", FOLDERS_MAX = 60;

/** A site's folder by its real path (Web/<folder> with an index.html that is a plain file), or null. */
function siteRoot(p: Project, folder: string): string | null {
  if (!plainName(folder)) return null;
  try {
    const web = join(collab.projectDir(p), WEB), root = join(web, folder);
    if (!plainDir(web) || !plainDir(root)) return null;
    return lstatSync(join(root, "index.html")).isFile() ? root : null;
  } catch { return null; }
}
/** The site folders in a project's Web/, by name, with when each one's files last changed (its index.html). */
function foldersOf(p: Project): { folder: string; updated: string }[] {
  let web: string;
  try { web = join(collab.projectDir(p), WEB); } catch { return []; }
  if (!plainDir(web)) return [];
  const out: { folder: string; updated: string }[] = [];
  let names: string[];
  try { names = readdirSync(web, { withFileTypes: true }).filter((e) => e.isDirectory() && plainName(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b)); } catch { return []; }
  for (const folder of names) {
    if (out.length >= FOLDERS_MAX) break;
    const root = siteRoot(p, folder);
    if (!root) continue;
    try { out.push({ folder, updated: statSync(join(root, "index.html")).mtime.toISOString() }); } catch { /* gone meanwhile */ }
  }
  return out;
}

/** Exactly which files a site is right now, for a sign-off (server/project-collab.ts): every file and folder under it
 *  (its path inside the site and its kind; a file's bytes; a link as a link, never followed), hashed in order. Any file
 *  added, removed, renamed or rewritten gives another revision, one that keeps its size and its modified time too.
 *  It fails closed: a site past 20,000 entries, 16 folders deep or 128 MB of files, or with a part that can't be read
 *  whole just now, has no revision (`revision: null`), never one of the part that was read. Null when the site isn't
 *  there. A file's bytes are read again only when it changed (its identity, size and times, the change time included,
 *  which no one can set back); its hash otherwise comes from what was read before. Never shown: it's only compared. */
const REVISION_ENTRIES = 20_000, REVISION_DEPTH = 16, REVISION_BYTES = 128 * 1024 * 1024;
const fileHashes = new Map<string, string>();
function fileHash(path: string, st: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }): string | null {
  const key = `${path}\0${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  const known = fileHashes.get(key);
  if (known) return known;
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
  try {
    const was = fstatSync(fd, { bigint: true });
    if (!was.isFile() || was.dev !== st.dev || was.ino !== st.ino || was.size !== st.size) return null;
    const hash = createHash("sha256"), chunk = Buffer.allocUnsafe(1024 * 1024);
    let at = 0;
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, at);
      if (n <= 0) break;
      hash.update(chunk.subarray(0, n));
      at += n;
    }
    const after = fstatSync(fd, { bigint: true });
    if (BigInt(at) !== st.size || after.size !== st.size || after.mtimeNs !== st.mtimeNs || after.ctimeNs !== st.ctimeNs) return null;
    const sha = hash.digest("hex");
    if (fileHashes.size >= 50_000) fileHashes.delete(fileHashes.keys().next().value!);
    fileHashes.set(key, sha);
    return sha;
  } catch { return null; } finally { closeSync(fd); }
}
function revisionOf(p: Project, folder: string): { revision: string | null; updated: string } | null {
  const root = siteRoot(p, folder);
  if (!root) return null;
  const lines: string[] = [];
  let count = 0, bytes = 0, newest = 0, whole = true;
  const walk = (dir: string, rel: string, depth: number) => {
    let entries: string[];
    try { entries = readdirSync(dir).sort(); } catch { whole = false; return; }
    for (const name of entries) {
      if (!whole) return;
      if (++count > REVISION_ENTRIES) { whole = false; return; }
      const path = join(dir, name), inside = rel ? `${rel}/${name}` : name;
      let st;
      try { st = lstatSync(path, { bigint: true }); } catch { whole = false; return; }
      const kind = st.isFile() ? "f" : st.isDirectory() ? "d" : st.isSymbolicLink() ? "l" : "o";
      if (kind === "f") {
        bytes += Number(st.size);
        if (bytes > REVISION_BYTES) { whole = false; return; }
        const sha = fileHash(path, st);
        if (!sha) { whole = false; return; }
        lines.push(`f\0${inside}\0${sha}`);
        newest = Math.max(newest, Number(st.mtimeMs));
      } else if (kind === "l") {
        let to = "";
        try { to = readlinkSync(path); } catch { whole = false; return; }
        lines.push(`l\0${inside}\0${to}`);
      } else lines.push(`${kind}\0${inside}`);
      if (kind === "d") {
        if (depth >= REVISION_DEPTH) { whole = false; return; }
        walk(path, inside, depth + 1);
      }
    }
  };
  walk(root, "", 0);
  const updated = new Date(newest || Date.now()).toISOString();
  if (!whole) return { revision: null, updated };
  const hash = createHash("sha256");
  for (const line of lines) hash.update(line + "\n");
  return { revision: hash.digest("hex"), updated };
}

const recordOf = (p: Project, folder: string) => load().sites.find((s) => s.path === p.path && s.folder === folder) ?? null;
const byLabel = (id: string) => load().sites.find((s) => s.id === id) ?? null;
/** The site's record, made (with its own name) the first time it's opened or shared. */
function ensure(p: Project, folder: string): SiteRecord {
  const store = load();
  let rec = store.sites.find((s) => s.path === p.path && s.folder === folder);
  if (rec) return rec;
  if (store.sites.length >= SITES_MAX) throw bad("This OS has as many site previews as it keeps. Ask for old ones to be cleared.", 409);
  let id: string;
  do id = randomBytes(10).toString("hex"); while (store.sites.some((s) => s.id === id));
  rec = { id, path: p.path, folder, createdAt: now(), run: null };
  store.sites.push(rec);
  save(store);
  return rec;
}
/** The project a record belongs to: exactly the folder it was made for (never whichever folder carries its id now). */
function projectOf(rec: SiteRecord): Project | null {
  try {
    const p = projects.list().find((x) => x.path === rec.path);
    return p ? projects.boundProject(p.id, rec.path) : null;
  } catch { return null; }
}

/** Where a record's site is right now (its project and its folder's real path), looked up at most every two seconds:
 *  a page with fifty files, or a video being scrubbed, asks the disk the project sits on once, not fifty times. (Every
 *  file is still opened by its real path under this folder and checked on what was opened: server/site-serve.ts. The
 *  test run and the pass are checked on every request, never remembered.) */
const placed = new Map<string, { at: number; p: Project | null; root: string | null }>();
function placeOf(rec: SiteRecord) {
  const had = placed.get(rec.id);
  if (had && Date.now() - had.at < 2_000) return had;
  if (placed.size > 500) placed.clear();
  const p = projectOf(rec), now_ = { at: Date.now(), p, root: p ? siteRoot(p, rec.folder) : null };
  placed.set(rec.id, now_);
  return now_;
}

// ── Addresses ─────────────────────────────────────────────
const addresses = () => config.projects.siteAddresses;
/** Is this a name site previews answer on, and for which site? A name that fits a pattern with a site's own name in
 *  the "*" first; else any name that fits a pattern at all (nothing of the OS is ever answered on one: whoever serves
 *  it says there's no such preview). Null for every other name. */
export function hostMatch(host: string | null): { address: SiteAddress; label: string } | null {
  if (!host) return null;
  let fits: { address: SiteAddress; label: string } | null = null;
  for (const address of addresses()) {
    const label = siteLabelOf(address, host);
    if (label === null) continue;
    if (SITE_LABEL.test(label)) return { address, label };
    fits ??= { address, label };
  }
  return fits;
}
/** Did this request come from a page on a site-preview address (its Origin, or its Referer)? The OS's own names refuse
 *  those outright: a previewed site has no business asking the OS for anything. */
export function fromSite(req: Pick<IncomingMessage, "headers">): boolean {
  if (!addresses().length) return false;
  for (const value of [req.headers.origin, req.headers.referer]) {
    if (typeof value !== "string" || !value || value === "null") continue;
    const url = URL.parse(value);
    if (url && hostMatch(hostText(url.host))) return true;
  }
  return false;
}
/** The pattern for sites previewed from a page on this name, or null (none set up for it). */
/** (A page's name is kept without the usual port, as a browser sends it: one that comes in with it written still fits.) */
const addressFor = (pageHost: string | null) => {
  const name = pageHost?.replace(/:(?:80|443)$/, "");
  return name ? addresses().find((a) => a.from === name) ?? null : null;
};
const originOf = (a: SiteAddress, label: string) => `${a.secure ? "https" : "http"}://${a.before}${label}${a.after}${a.port}`;
const OPEN_PATH = "/__bwos/open";

// ── Test runs ─────────────────────────────────────────────
/** The run as it stands right now: open until `until` (the earlier of its own end and the share link's), or why not. */
function runNow(rec: SiteRecord, p: Project): { state: SiteState; until: number; token: string } {
  const run = rec.run;
  if (!run) return { state: "off", until: 0, token: "" };
  if (run.stoppedAt) return { state: "stopped", until: 0, token: "" };
  const link = collab.shareLinkOf(p);
  const until = Math.min(Date.parse(run.until), link?.expiresAt ? Date.parse(link.expiresAt) : Infinity);
  if (!(Date.now() < until)) return { state: "ended", until, token: "" };
  if (!link?.live) return { state: "paused", until, token: "" };
  return { state: "live", until, token: link.token };
}

// ── Grants and passes ─────────────────────────────────────
// kind "o": the owner, from the project's Web tab. kind "s": someone on the share link, while the test run is open.
// The stamp ties a pass to what it was given for: an owner pass to the site, a shared one to this run of this share
// link (a new run, or a replaced link, and every earlier pass stops working).
type Kind = "o" | "s";
const GRANT_MS = 60_000, PASS_MS = 12 * 60 * 60_000;
const sign = (...parts: string[]) => createHmac("sha256", secret()).update(parts.join("\n")).digest("base64url");
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
/** What a pass of this kind is tied to right now; null when this kind can't open the site now (asked on every request:
 *  a run past its end, stopped, or with its share link off or replaced closes at once, whatever pass a browser holds). */
function standing(rec: SiteRecord, p: Project, kind: Kind): { stamp: string } | null {
  if (kind === "o") return { stamp: "owner" };
  const run = runNow(rec, p);
  if (run.state !== "live" || !rec.run) return null;
  return { stamp: createHash("sha256").update(`${run.token}\n${rec.run.startedAt}`).digest("hex").slice(0, 24) };
}
// (both are signed over the one address they are for: the same site on another pattern takes neither)
function grantFor(rec: SiteRecord, origin: string, kind: Kind, stamp: string) {
  const exp = (Date.now() + GRANT_MS).toString(36), nonce = randomBytes(9).toString("base64url");
  return `${kind}.${exp}.${nonce}.${sign("grant", origin, rec.id, kind, exp, nonce, stamp)}`;
}
const kindOf = (value: string): Kind | null => (value.startsWith("o.") ? "o" : value.startsWith("s.") ? "s" : null);
function grantHolds(rec: SiteRecord, origin: string, value: string, stamp: string) {
  const [kind, exp, nonce, mac, ...rest] = value.split(".");
  if (rest.length || !exp || !nonce || !mac || !/^[a-z0-9]{1,12}$/.test(exp) || !/^[A-Za-z0-9_-]{12}$/.test(nonce)) return false;
  return same(mac, sign("grant", origin, rec.id, kind, exp, nonce, stamp)) && parseInt(exp, 36) > Date.now();
}
/** A pass lasts twelve hours, whatever the run's end: the run is asked about on every request, so a run made longer
 *  keeps the people already in, and one that ends is answered with "This preview has ended", not a lost cookie. */
function passFor(rec: SiteRecord, origin: string, kind: Kind, stamp: string) {
  const e = (Date.now() + PASS_MS).toString(36);
  return { value: `${kind}.${e}.${sign("pass", origin, rec.id, kind, e, stamp)}`, seconds: PASS_MS / 1000 };
}
function passHolds(rec: SiteRecord, origin: string, kind: Kind, value: string, stamp: string) {
  const [had, exp, mac, ...rest] = value.split(".");
  if (rest.length || had !== kind || !exp || !mac || !/^[a-z0-9]{1,12}$/.test(exp)) return false;
  return same(mac, sign("pass", origin, rec.id, kind, exp, stamp)) && parseInt(exp, 36) > Date.now();
}
/** The pass cookie's name: one for the owner's pass and one for a shared one (opening the share page's preview never
 *  takes the owner's own pass away), host-locked on https (no other address under the same domain can set or shadow it). */
const cookieName = (a: SiteAddress, kind: Kind) => `${a.secure ? "__Host-" : ""}bwos-site-${kind}`;
/** Every value a request carries for a cookie name (a planted twin doesn't hide the real one). */
function cookiesOf(req: IncomingMessage, name: string): string[] {
  const out: string[] = [];
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name && out.length < 8) out.push(part.slice(at + 1).trim());
  }
  return out;
}

/** Where a browser goes to open the site with a fresh grant (a minute to use it), or null when it can't be opened. */
function openUrl(rec: SiteRecord, p: Project, kind: Kind, address: SiteAddress): string | null {
  const at = standing(rec, p, kind), origin = originOf(address, rec.id);
  return at ? `${origin}${OPEN_PATH}?k=${grantFor(rec, origin, kind, at.stamp)}` : null;
}

// ── The site's own address ────────────────────────────────
const BASE: Record<string, string> = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "x-content-type-options": "nosniff" };
const NOTICE_CSS = "body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f2ee;color:#15181c;font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif}"
  + "main{max-width:30rem;padding:2rem}h1{font-size:1.4rem;line-height:1.25;margin:0 0 .6rem}p{margin:0;color:#4b5158}"
  + "@media (prefers-color-scheme:dark){body{background:#15181c;color:#f1eee8}p{color:#b7bcc2}}";
const NOTICE_POLICY = `default-src 'none'; style-src 'sha256-${createHash("sha256").update(NOTICE_CSS).digest("base64")}'; base-uri 'none'; form-action 'none'`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** A plain page in place of a site: no brand, no project, nobody's name (whoever holds a dead address learns nothing). */
function notice(req: IncomingMessage, res: ServerResponse, status: number, title: string, line: string, extra: Record<string, string> = {}) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${NOTICE_CSS}</style></head><body><main><h1>${esc(title)}</h1><p>${esc(line)}</p></main></body></html>`;
  res.writeHead(status, { ...BASE, "content-type": "text/html; charset=utf-8", "content-security-policy": NOTICE_POLICY, "content-length": Buffer.byteLength(html), ...extra });
  res.end(req.method === "HEAD" ? undefined : html);
}
const notFound = (req: IncomingMessage, res: ServerResponse) => notice(req, res, 404, "Preview not found", "Check the link with the person who shared it.");
/** The run is over (or the site is gone): say so, and have the browser drop what the site kept there. */
const ended = (req: IncomingMessage, res: ServerResponse) =>
  notice(req, res, 410, "This preview has ended", "Ask the person who shared it if you need more time.", { "clear-site-data": '"cache", "storage"' });
const needsPass = (req: IncomingMessage, res: ServerResponse) =>
  notice(req, res, 401, "Open this preview from its project page", "If you came from there and still see this, your browser kept the preview from opening inside the page. Use Open Full Tab there instead.");

// the site's _headers, read again when the file changes
const rulesKept = new Map<string, { stamp: string; rules: siteServe.SiteRules }>();
function rulesOf(root: string) {
  let stamp = "none";
  try { const st = lstatSync(join(root, "_headers")); stamp = `${st.mtimeMs}:${st.size}:${st.ino}:${st.ctimeMs}`; } catch { /* no file */ }
  const had = rulesKept.get(root);
  if (had?.stamp === stamp) return had.rules;
  if (rulesKept.size > 200) rulesKept.clear();
  const rules: siteServe.SiteRules = stamp === "none" ? { rules: [], whole: true } : siteServe.headerRules(root);
  rulesKept.set(root, { stamp, rules });
  return rules;
}

/** Every request on a site-preview name (server/index.ts, before any other handler). Nothing of the OS is here. */
export function serveHost(req: IncomingMessage, res: ServerResponse, url: URL, hit: { address: SiteAddress; label: string }) {
  try { answer(req, res, url, hit); } catch { if (!res.headersSent) notFound(req, res); else res.destroy(); }
}
function answer(req: IncomingMessage, res: ServerResponse, url: URL, { address, label }: { address: SiteAddress; label: string }) {
  const method = req.method ?? "GET";
  const busy = (status = 429) => {
    res.writeHead(status, { ...BASE, "content-type": "text/plain; charset=utf-8", "retry-after": "5" });
    res.end(method === "HEAD" ? undefined : "This preview is busy. Wait a few seconds, then reload.\n");
  };
  if (!visitorMay(visitorOf(req).slice(0, 64))) return busy();
  if (!features.on("projects") || !SITE_LABEL.test(label)) return notFound(req, res);
  if (method !== "GET" && method !== "HEAD") return notice(req, res, 405, "This preview is view only", "You can look around the site here, but nothing you send is saved.", { allow: "GET, HEAD" });
  // a preview registers no service worker (a browser says so when it fetches a worker's script): see the top of this file
  if (req.headers["service-worker"] !== undefined) {
    res.writeHead(403, { ...BASE, "content-type": "text/plain; charset=utf-8" });
    return void res.end(method === "HEAD" ? undefined : "A preview doesn't run a service worker.\n");
  }
  const rec = byLabel(label);
  if (!rec) return notFound(req, res);
  if (!linkMay(`site:${label}`)) return busy();
  const origin = originOf(address, rec.id);

  if (url.pathname === OPEN_PATH) {
    const grant = url.searchParams.get("k") ?? "", kind = kindOf(grant);
    if (!kind) return notFound(req, res);
    const { p, root } = placeOf(rec), at = p && root ? standing(rec, p, kind) : null;
    if (!at) return ended(req, res);
    if (!grantHolds(rec, origin, grant, at.stamp))
      return notice(req, res, 403, "This preview link has timed out", "Go back to the page you came from and open the preview again.");
    const pass = passFor(rec, origin, kind, at.stamp);
    // (None + Partitioned: the pass works inside the preview's frame whatever site the page around it is on, and is kept
    // apart for each such site; Secure also holds on this machine's own http://…localhost)
    res.writeHead(303, {
      ...BASE, location: "/", "content-length": 0,
      "set-cookie": `${cookieName(address, kind)}=${pass.value}; Path=/; HttpOnly; Max-Age=${pass.seconds}; SameSite=None; Secure; Partitioned`,
    });
    return void res.end();
  }
  if (url.pathname === "/__bwos" || url.pathname.startsWith("/__bwos/")) return notFound(req, res);

  // no pass at all: answered before the project's disk is asked anything
  const held = (["o", "s"] as const).map((kind) => ({ kind, values: cookiesOf(req, cookieName(address, kind)).filter((v) => kindOf(v) === kind) })).filter((h) => h.values.length);
  if (!held.length) return needsPass(req, res);
  const { p, root } = placeOf(rec);
  if (!p || !root) return ended(req, res);
  // the owner's pass first, then a shared one: whichever holds for what it was given for
  let open = false, live = false;
  for (const { kind, values } of held) {
    const at = standing(rec, p, kind);
    if (!at) continue;
    live = true;
    if (values.some((value) => passHolds(rec, origin, kind, value, at.stamp))) { open = true; break; }
  }
  if (!open) return live ? needsPass(req, res) : ended(req, res);

  // the site's own headers go by the path written one way, so a path spelled differently gets the same ones; and by
  // the file's own path too ("/" is "/index.html", "/about" is "/about.html"): a rule written for either holds
  const rules = rulesOf(root), asked = siteServe.plainPathOf(url.pathname) ?? "/";
  const found = siteServe.locate(root, url.pathname, url.search);
  const own = {
    ...siteServe.bothHeaders(siteServe.headersFor(rules.rules, asked, address.secure),
      found.kind === "file" && found.path !== asked ? siteServe.headersFor(rules.rules, found.path, address.secure) : {}),
    ...(rules.whole ? {} : siteServe.GUARDED),
  };
  if (found.kind === "redirect") {
    res.writeHead(308, { ...own, ...BASE, location: found.location, "content-length": 0 });
    return void res.end();
  }
  if (found.kind === "missing") return notice(req, res, 404, "Page not found", "This site has no page at that address.");
  if (method !== "HEAD" && !streamSlot(res)) { found.file.close(); return busy(503); }
  siteServe.send(req, res, found.file, found.status, { ...own, ...BASE, "content-type": found.type });
}

/** For a proxy that makes a certificate the first time a name is asked for (Caddy's on-demand TLS "ask"): is this a
 *  site-preview name with a site behind it? Says yes or no and nothing else. */
export function knownAddress(domain: string): boolean {
  // (a certificate is for a name, so the question comes without a port: a pattern on a port of its own fits by its name)
  const name = hostText(domain);
  if (!name || /:\d+$/.test(name) || !features.on("projects")) return false;
  try {
    for (const address of addresses()) {
      const label = siteLabelOf({ ...address, port: "" }, name);
      if (label === null || !SITE_LABEL.test(label)) continue;
      const rec = byLabel(label);
      if (rec && placeOf(rec).root) return true;
    }
  } catch { /* no */ }
  return false;
}
export const ASK_PATH = "/os/api/bridge/v1/site-address/ask";

// ── The owner (the project's Web tab) ─────────────────────
/** How the page around a preview was opened, when that's known for sure: `https` true or false as whoever asks knows
 *  it (the owner's own browser says; a share page only when the request itself came over https), else null. A page
 *  whose sites are on this machine's plain-http names is plain http itself (a browser shows nothing else in it). */
export type PageScheme = "https" | "http" | null;
const schemeOf = (address: SiteAddress | null, known: PageScheme): PageScheme => (address && !address.secure ? "http" : known);
/** Would the site let itself be shown inside a page on `pageHost`? (Its own _headers decide; server/site-serve.ts.) */
const framesOk = (root: string, address: SiteAddress | null, pageHost: string | null, scheme: PageScheme) => {
  // the site's first page, by both of its paths; a site whose rules couldn't be read whole is taken as refusing frames
  const rules = rulesOf(root), secure = address?.secure ?? true;
  const first = siteServe.bothHeaders(siteServe.headersFor(rules.rules, "/", secure), siteServe.headersFor(rules.rules, "/index.html", secure));
  return rules.whole && !siteServe.refusesFrames(first, pageHost ?? "", schemeOf(address, scheme), secure);
};
/** The name the project's share page is opened on: its web address for sharing, else (none set up: the link is made
 *  with the address the owner has the OS open on) that name. */
const shareHost = (p: Project, pageHost: string | null) => { const o = collab.publicOrigin(p).origin; return o ? hostText(URL.parse(o)?.host ?? "") : pageHost; };

/** The project's sites as the owner sees them. `pageHost`: the name the OS is open on (where a preview would run from). */
export function overview(p: Project, pageHost: string | null, scheme: PageScheme = null): ProjectSites {
  const address = addressFor(pageHost), link = collab.shareLinkOf(p);
  const sites: SiteInfo[] = foldersOf(p).map(({ folder, updated }) => {
    const rec = recordOf(p, folder), run = rec ? runNow(rec, p) : null, root = siteRoot(p, folder);
    return {
      folder, updated, frames: !!root && framesOk(root, address, pageHost, scheme),
      state: run?.state ?? "off", until: run && run.state !== "off" && run.state !== "stopped" && Number.isFinite(run.until) ? new Date(run.until).toISOString() : null,
    };
  });
  return { sites, ready: !!address, shareOn: !!link?.live, shareReady: !!addressFor(shareHost(p, pageHost)), hoursMax: HOURS_MAX };
}

function siteOf(p: Project, value: unknown) {
  const folder = typeof value === "string" ? value : "";
  if (!siteRoot(p, folder)) throw bad("That site couldn’t be found in this project’s Web folder.", 404);
  return folder;
}
/** Where the owner's browser goes to open a site (a fresh grant in it), from a page on `pageHost`. */
export function ownerOpen(p: Project, folderInput: unknown, pageHost: string | null): string {
  const folder = siteOf(p, folderInput), address = addressFor(pageHost);
  if (!address) throw bad("Site previews aren’t set up for the address you have this OS open on.", 409);
  const url = openUrl(ensure(p, folder), p, "o", address);
  if (!url) throw bad("That site can’t be opened right now.", 409);
  return url;
}

/** Start, change or stop a site's test run: `{ folder, hours }` opens it to the share link's people for that long (or
 *  moves the end of a run that's open); `{ folder, stop: true }` ends it now. */
export function setRun(p: Project, input: unknown, by: string, pageHost: string | null, scheme: PageScheme = null): ProjectSites {
  // (the run is what was asked for; the line in the project's activity is told once it's saved, and never undoes it)
  const say = (text: string) => { try { collab.activityLine(p, by, text); } catch { console.error("bwos: a site test run was saved, but its activity line wasn't"); } };
  const v = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const folder = siteOf(p, v.folder);
  const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: config.jot.timezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  if (v.stop === true) {
    const rec = recordOf(p, folder);
    if (rec?.run && !rec.run.stoppedAt) {
      const was = runNow(rec, p).state;
      rec.run.stoppedAt = now();
      save(load());
      if (was === "live" || was === "paused") say(`${by} stopped the test run of ${quote(folder)}`);
    }
    return overview(p, pageHost, scheme);
  }
  const hours = v.hours;
  if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > HOURS_MAX) throw bad(`Choose how long the test run stays open: 1 hour to ${HOURS_MAX / 24} days.`);
  if (!collab.shareLinkOf(p)?.live) throw bad("Turn on this project’s share link first. People open the site from the share page.", 409);
  if (!addressFor(shareHost(p, pageHost))) throw bad("Site previews aren’t set up for the address this project is shared on, so nobody could open it from the share page yet.", 409);
  const rec = ensure(p, folder), open = runNow(rec, p).state === "live";
  const until = new Date(Date.now() + hours * 3_600_000).toISOString();
  // a run that's open keeps going (the passes already out stay good) and only its end moves; anything else starts a new one
  rec.run = open && rec.run ? { ...rec.run, until } : { until, startedAt: now(), by, stoppedAt: null };
  save(load());
  say(open ? `${by} set the test run of ${quote(folder)} to end ${when(until)}` : `${by} opened ${quote(folder)} for testing until ${when(until)}`);
  return overview(p, pageHost, scheme);
}

// ── The share page ────────────────────────────────────────
// server/project-collab.ts asks here (it doesn't import this module): the sites open for testing on a live link, one
// of them for its preview page, and where its frame or its full tab goes.
collab.setSites({
  known: (p) => foldersOf(p),
  revision: (p, folder) => revisionOf(p, folder),
  list(p, pageHost) {
    if (!addressFor(pageHost)) return [];
    const out: { id: string; name: string; until: string }[] = [];
    for (const { folder } of foldersOf(p)) {
      const rec = recordOf(p, folder), run = rec ? runNow(rec, p) : null;
      if (rec && run?.state === "live") out.push({ id: rec.id, name: folder, until: new Date(run.until).toISOString() });
    }
    return out;
  },
  find(p, id, pageHost, https) {
    const address = addressFor(pageHost), rec = SITE_LABEL.test(id) ? byLabel(id) : null;
    if (!address || !rec || rec.path !== p.path) return null;
    const root = siteRoot(p, rec.folder), run = runNow(rec, p);
    if (!root || run.state !== "live") return null;
    return { id: rec.id, name: rec.folder, until: new Date(run.until).toISOString(), origin: originOf(address, rec.id), frames: framesOk(root, address, pageHost, https ? "https" : null) };
  },
  go(p, id, pageHost) {
    const address = addressFor(pageHost), rec = SITE_LABEL.test(id) ? byLabel(id) : null;
    if (!address || !rec || rec.path !== p.path || !siteRoot(p, rec.folder)) return null;
    return openUrl(rec, p, "s", address);
  },
});
