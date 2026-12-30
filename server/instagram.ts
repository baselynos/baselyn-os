// Instagram — a brand-aware workspace for carousels, single images and Reels. Brands are content roots with
// platform "instagram" (config.content.roots: { id, name, path, platform: "instagram", brand }); each post is one
// folder under its brand's root — [N] Title/ with 01-source/ (uploads, never overwritten), 02-panels/ (split tiles,
// rendered Field Manual panels) and 03-export/ (the ordered JPGs + caption.txt to post). A post can only ever touch
// files inside its own folder, so one brand's assets can't leak into another's. Nothing is posted from here: the owner
// exports, posts from his phone, and pastes the link back (no Meta connection — manual first, like X).
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { IncomingMessage } from "node:http";
import sharp from "sharp";
import * as C from "./content.ts";
import * as F from "./content-files.ts";
import { ContentError } from "./content-files.ts";
import { childEnv } from "./child-env.ts";
import { config } from "./config.ts";
import { typeOf } from "./library.ts";
import { hung } from "./share-fs.ts";
import * as projects from "./projects.ts";
import { postHasWords } from "../src/lib/content-work.ts";
import { cleanSlide, type Slide } from "../src/lib/slides.ts";
import { DETAIL_FIELDS, PROFILE_FIELDS, type Details, type Field, type Link, type Profile } from "../src/lib/ig-fields.ts";
export { DETAIL_FIELDS, PROFILE_FIELDS, type Details, type Profile };

const db = C.db;
db.exec(`
  create table if not exists ig_posts (
    id text primary key, code text not null, root_id text not null, folder text, title text not null,
    format text not null default 'carousel', aspect text not null default '4:5', status text not null default 'idea',
    caption text not null default '', panels text not null default '[]', cover integer not null default 0,
    posted_url text, posted_at text, exported_at text, author text not null,
    created_at text not null, updated_at text not null, archived_at text);
`);
// Growth details (what to add on Instagram when posting), the planned profile-grid order and pins
const igCols = new Set((db.prepare("select name from pragma_table_info('ig_posts')").all() as { name: string }[]).map((r) => r.name));
if (!igCols.has("details")) db.exec("alter table ig_posts add column details text not null default '{}'");
if (!igCols.has("grid_rank")) db.exec("alter table ig_posts add column grid_rank real");
if (!igCols.has("pinned")) db.exec("alter table ig_posts add column pinned integer not null default 0");
// A Reel's cover taken from its own video: the frame this many milliseconds in (null: the cover picture, else the first
// frame). Picked in the post's preview (src/views/content/ig-preview.tsx), the way Instagram's app picks one.
if (!igCols.has("cover_ms")) db.exec("alter table ig_posts add column cover_ms integer");
// Where a post went when it went only to another account than this one ("@name"); almost always null, and then not on the post at all
if (!igCols.has("posted_to")) db.exec("alter table ig_posts add column posted_to text");
db.exec("create table if not exists ig_profiles (root_id text primary key, data text not null default '{}', updated_at text not null)");
type Row = Record<string, unknown>;
const now = () => new Date().toISOString();
const newId = () => randomUUID().replace(/-/g, "").slice(0, 12);
const J = <T,>(s: unknown, d: T): T => { try { return typeof s === "string" ? JSON.parse(s) : d; } catch { return d; } };
const bad = (m: string) => new ContentError(400, m);

export const STATUSES = [
  { id: "idea", label: "Idea" }, { id: "draft", label: "Draft" }, { id: "review", label: "Review" },
  { id: "ready", label: "Ready to post" }, { id: "posted", label: "Posted" },
] as const;
export const FORMATS = ["carousel", "image", "reel"] as const;
// Feed ratios Instagram takes (2026): 4:5 is the standard carousel, 3:4 fills the new 3:4 profile grid, 1:1 square.
// The first panel sets the ratio for the whole carousel, so a post has one aspect. Reels are 9:16.
export const SIZES: Record<string, { w: number; h: number }> = { "4:5": { w: 1080, h: 1350 }, "3:4": { w: 1080, h: 1440 }, "1:1": { w: 1080, h: 1080 }, "9:16": { w: 1080, h: 1920 } };
export const MAX_PANELS = 20, CAPTION_MAX = 2200, HASHTAG_MAX = 5;
const DIRS = ["01-source", "02-panels", "03-export"];
const BG: Record<string, string> = { night: "#15181C", bone: "#E8E4DA", white: "#FFFFFF" };

// ── Brands = Instagram accounts, one per project folder ──
// The configured ones come first (content.roots with platform "instagram"; the first is the OS's own, shown while the
// OS isn't scoped to a project). Every project that no configured brand names gets its own account in its own
// folder, `<project>/Instagram/`, made with its first post or profile picture; its brand id is the project's id.
type IgRoot = F.Root & { derived?: boolean };
const isLink = (p: string) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const isDir = (p: string) => { try { return !hung(p) && statSync(p).isDirectory(); } catch { return false; } };
function igRoots(): IgRoot[] {
  let set: IgRoot[] = config.content.roots.filter((r) => r.platform === "instagram");
  const all = projects.list();
  // The OS's own account (the first configured brand that names no project) is its owner's own business folder: the
  // project named like this OS's brand ("Bruce Works"), unless a configured brand already names that project.
  const mine = set[0] && !set[0].project ? set[0] : undefined, named = new Set(set.map((r) => r.project).filter(Boolean)); // only the OS's own
  const home = mine && all.find((p) => p.name.toLowerCase() === config.instance.brand.toLowerCase() && !named.has(p.id));
  if (mine && home) set = set.map((r) => (r === mine ? { ...r, project: home.id } : r));
  const linked = new Set(set.map((r) => r.project).filter(Boolean)), ids = new Set(set.map((r) => r.id));
  // A project account's id comes from its folder, not the project id (ids shift when another folder takes the name),
  // so its posts never move to another project.
  const own = all.filter((p) => !linked.has(p.id)).map((p): IgRoot => ({
    id: folderId(p.path), name: `Instagram · ${p.name}`, path: join(p.path, "Instagram"), platform: "instagram", brand: p.id, project: p.id, derived: true,
  })).filter((r) => !ids.has(r.id));
  return [...set, ...own];
}
const folderId = (path: string) => "pf-" + createHash("sha256").update(path).digest("hex").slice(0, 12);
// A project's account is online while its project folder is there; its Instagram folder may not exist yet. Neither
// is ever a link (it could point anywhere), checked on every use, not only when the project was discovered.
const online = (r: IgRoot) => (r.derived ? isDir(dirname(r.path)) && !isLink(dirname(r.path)) && !isLink(r.path) : F.mounted(r));
/** Make a project account's Instagram folder (one level, inside its existing project folder) before the first write. */
function ready(r: IgRoot) {
  if (!online(r)) throw new ContentError(503, `${r.name} is offline — ${r.derived ? dirname(r.path) : r.path} isn't there. Nothing was written.`);
  if (r.derived && !existsSync(r.path)) mkdirSync(r.path);
  return r;
}
export const brands = () => igRoots().map((r) => ({ rootId: r.id, brand: r.brand ?? r.id, name: r.name, project: r.project ?? null, mounted: online(r), derived: !!r.derived, started: !r.derived || (isDir(r.path) && !isLink(r.path)) }));
function igRoot(id: string) {
  const r = igRoots().find((x) => x.id === id);
  if (!r) throw bad(`"${id}" isn't an approved Instagram brand folder`);
  return r;
}
/** An account's root id, from its root id (matched first), its brand id ("nws") or its project's id; nothing given =
 *  the OS's own (the first configured brand; a project's account is never a default). Anything given that isn't text,
 *  names no account, or names more than one is refused: never a quiet fall back. */
export function rootFor(key?: unknown) {
  const roots = igRoots(), set = roots.filter((r) => !r.derived);
  const own = () => {
    if (set.length) return set[0].id;
    throw new ContentError(409, roots.length ? "this OS has no Instagram account of its own: name one with brand (a project's id)" : "no Instagram brand folder is configured (content.roots with platform \"instagram\")");
  };
  if (key == null) return own();
  if (typeof key !== "string") throw bad(`a brand is named by its id, as text (brands: ${set.map((x) => x.brand ?? x.id).join(", ") || "none"}, or a project's id)`);
  const k = key.trim().toLowerCase();
  if (!k) return own();
  const exact = roots.find((x) => x.id === k);
  if (exact) return exact.id;
  const hits = roots.filter((x) => (x.brand ?? x.id).toLowerCase() === k || x.project === k);
  if (hits.length > 1) throw bad(`"${k}" names more than one Instagram account (${hits.map((x) => `${x.id}: ${x.name}`).join("; ")}); use its root id`);
  if (!hits.length) throw projects.absent(k) ?? bad(`"${String(key).slice(0, 40)}" isn't an Instagram account here (brands: ${set.map((x) => x.brand ?? x.id).join(", ") || "none"}, or a project's id)`);
  return hits[0].id;
}
/** The brand a request names, by `rootId` and/or `brand`: blank text counts as not given, anything else is checked by
 *  rootFor, and two that disagree are refused. Neither = the first brand. Every route picks its brand through this. */
export function brandOf(sel: { rootId?: unknown; brand?: unknown } | null | undefined) {
  const given = (v: unknown) => v !== undefined && v !== null && !(typeof v === "string" && !v.trim());
  const a = given(sel?.rootId) ? rootFor(sel!.rootId) : null;
  const b = given(sel?.brand) ? rootFor(sel!.brand) : null;
  if (a && b && a !== b) throw bad("rootId and brand name two different brands");
  return a ?? b ?? rootFor();
}

// ── Panels ──
export type Panel = {
  id: string; kind: "image" | "video" | "slide"; file?: string; // image/video: a file inside this post's folder
  fit?: "cover" | "contain"; x?: number; y?: number; zoom?: number; bg?: "night" | "bone" | "white";
  slide?: Slide; // slide: a Field Manual panel, rendered in the browser to 02-panels/panel-<id>.png
};
const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d);
function cleanRel(v: unknown) {
  const rel = F.safeRel(String(v ?? ""));
  if (!DIRS.some((d) => rel.startsWith(`${d}/`)) || rel.split("/").length < 2) throw bad("panel files must be inside this post's folder");
  return rel;
}
// Brand isolation for Field Manual panels: an image may only be this post's own file, or (for the Bruce Works brand)
// the bundled brand art — never a video project's asset or another post's file.
function cleanPanelImage(s: Slide, postId: string, brand: string): Slide {
  const src = s.image?.src ?? "";
  const ok = !src || src.startsWith(`/os/api/ig/${postId}/file?rel=`) || (brand === "bruceworks" && /^\/(brand|bots)\//.test(src));
  return ok ? s : { ...s, image: null };
}
function cleanPanels(v: unknown, postId = "", brand = ""): Panel[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, MAX_PANELS).map((p: any): Panel | null => {
    if (!p || typeof p !== "object") return null;
    const id = typeof p.id === "string" && /^[\w-]{1,40}$/.test(p.id) ? p.id : newId();
    const common = { id, fit: p.fit === "contain" ? "contain" as const : "cover" as const, x: num(p.x, 0, 100, 50), y: num(p.y, 0, 100, 50), zoom: num(p.zoom, 0.2, 4, 1), bg: (["night", "bone", "white"].includes(p.bg) ? p.bg : "night") as Panel["bg"] };
    if (p.kind === "slide") { const s = cleanSlide(p.slide); return s ? { ...common, kind: "slide", slide: cleanPanelImage(s, postId, brand) } : null; }
    if (p.kind === "image" || p.kind === "video") return { ...common, kind: p.kind, file: cleanRel(p.file) };
    return null;
  }).filter((x): x is Panel => !!x);
}

export type IgPost = {
  id: string; code: string; rootId: string; brand: string; brandName: string; folder: string | null; title: string;
  format: (typeof FORMATS)[number]; aspect: string; status: string; caption: string; panels: Panel[]; cover: number;
  postedUrl: string | null; postedAt: string | null; exportedAt: string | null; author: string; createdAt: string; updatedAt: string; archivedAt: string | null;
  details: Details; gridRank: number | null; pinned: number; coverMs: number | null; postedTo?: string;
};
function shape(r: Row, roots: IgRoot[] = igRoots()): IgPost {
  const root = roots.find((x) => x.id === r.root_id);
  return {
    id: r.id as string, code: r.code as string, rootId: r.root_id as string, brand: root?.brand ?? (r.root_id as string), brandName: root?.name ?? String(r.root_id),
    folder: (r.folder as string) ?? null, title: r.title as string, format: r.format as IgPost["format"], aspect: r.aspect as string, status: r.status as string,
    caption: r.caption as string, panels: J<Panel[]>(r.panels, []), cover: Number(r.cover) || 0, postedUrl: (r.posted_url as string) ?? null,
    postedAt: (r.posted_at as string) ?? null, exportedAt: (r.exported_at as string) ?? null, author: r.author as string,
    createdAt: r.created_at as string, updatedAt: r.updated_at as string, archivedAt: (r.archived_at as string) ?? null,
    details: J<Details>(r.details, {}), gridRank: r.grid_rank == null ? null : Number(r.grid_rank), pinned: Number(r.pinned) || 0,
    coverMs: r.cover_ms == null ? null : Number(r.cover_ms), ...(r.posted_to ? { postedTo: r.posted_to as string } : {}),
  };
}
export function get(id: string) {
  const r = db.prepare("select * from ig_posts where id = ?").get(id) as Row | undefined;
  if (!r) throw new ContentError(404, "post not found");
  return shape(r);
}
export const list = (archived = false) => {
  const roots = igRoots();
  return (db.prepare(`select * from ig_posts where archived_at is ${archived ? "not " : ""}null order by created_at desc`).all() as Row[]).map((r) => shape(r, roots));
};

/** Absolute path of `rel` inside this post's own folder — never anywhere else (not even the brand's other posts). */
function inPost(p: IgPost, rel = "") {
  if (!p.folder) throw new ContentError(409, `${p.code} has no folder`);
  F.checkFolderName(p.folder);
  const clean = rel ? cleanRel(rel) : "";
  const r = igRoot(p.rootId);
  if (r.derived && !online(r)) throw new ContentError(503, `${r.name} is offline, or its folder isn't a plain folder. Nothing was read or written.`);
  return F.inRootOf(r, clean ? `${p.folder}/${clean}` : p.folder);
}

// ── Post codes: each account counts its own posts. The OS's own account
// is IG-01, IG-02…; every other account gets its own prefix the first time it's numbered, kept for good: a one-word
// brand or project id as it is (NWS-01), several words as their initials (harbor-bakery: HB-01). Prefixes never
// repeat, and no code is ever used twice: a code names one post across every account, for good.
db.exec("create table if not exists ig_prefixes (root_id text primary key, prefix text not null unique)");
// Before codes were per account they ran on across every account (a client's first post could be IG-13). The first
// time such an account is numbered on its own, its posts are renumbered from 01 in the order they were made, and each
// old code stays reserved as an alias of its post: an old reference still reaches that post, never a new one.
db.exec("create table if not exists ig_code_aliases (code text primary key, post_id text not null)");
const ownRoot = () => config.content.roots.find((r) => r.platform === "instagram");
function prefixFor(r: IgRoot): string {
  const row = db.prepare("select prefix from ig_prefixes where root_id = ?").get(r.id) as Row | undefined;
  if (row) return String(row.prefix);
  const taken = new Set((db.prepare("select prefix from ig_prefixes").all() as Row[]).map((x) => String(x.prefix)));
  const own = ownRoot()?.id === r.id;
  let base: string;
  if (own) base = "IG";
  else {
    const words = String(r.brand ?? r.id).toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    base = words.length > 1 ? words.map((w) => w[0]).join("") : (words[0] ?? "").slice(0, 12);
    if (!base || base === "IG") base = "P";
  }
  let prefix = base;
  for (let n = 2; taken.has(prefix); n++) prefix = `${base}${n}`;
  db.exec("begin");
  try {
    db.prepare("insert into ig_prefixes (root_id, prefix) values (?, ?)").run(r.id, prefix);
    const mine = own ? [] : (db.prepare("select id, code from ig_posts where root_id = ? order by created_at, code").all(r.id) as Row[]);
    const st = db.prepare("update ig_posts set code = ? where id = ?"), alias = db.prepare("insert or ignore into ig_code_aliases (code, post_id) values (?, ?)");
    const moved: string[] = [];
    mine.forEach((x, i) => {
      const code = `${prefix}-${String(i + 1).padStart(2, "0")}`;
      if (code === x.code) return;
      alias.run(String(x.code).toLowerCase(), String(x.id));
      st.run(code, String(x.id));
      moved.push(`${x.code} → ${code}`);
    });
    if (moved.length) C.log("bwos", "ig.codes", null, `${r.name}: its posts are numbered on their own now (${moved.join(", ")}); the old codes still reach them`);
    db.exec("commit");
  } catch (e) { db.exec("rollback"); throw e; }
  return prefix;
}
/** The post an old code (from before codes were per account) now belongs to. */
export const aliasOf = (code: string) => ((db.prepare("select post_id from ig_code_aliases where code = ?").get(code.trim().toLowerCase()) as Row | undefined)?.post_id as string | undefined) ?? null;
function nextCode(r: IgRoot) {
  const prefix = prefixFor(r);
  let n = 1;
  for (const x of db.prepare("select code from ig_posts where root_id = ?").all(r.id) as Row[]) {
    const m = String(x.code).match(new RegExp(`^${prefix}-(\\d+)$`));
    if (m) n = Math.max(n, parseInt(m[1]) + 1);
  }
  const used = (c: string) => !!db.prepare("select 1 from ig_posts where lower(code) = lower(?)").get(c) || !!aliasOf(c);
  let code = "";
  for (; !code || used(code); n++) code = `${prefix}-${String(n).padStart(2, "0")}`;
  return code;
}
// At start, number every account it can reach (an offline one is numbered when it's next reached: posting to it,
// or the next start).
(function numberEachAccount() {
  const own = ownRoot();
  if (own) prefixFor(own);
  const roots = igRoots();
  for (const x of db.prepare("select distinct root_id from ig_posts").all() as Row[]) {
    const r = roots.find((y) => y.id === x.root_id);
    if (r && online(r)) prefixFor(r);
  }
})();
function makeFolder(rootId: string, title: string, code: string, id: string) {
  const root = ready(igRoot(rootId));
  const base = F.fileName(title).replace(/^\[\d+\]\s*/, "").slice(0, 50) || "Untitled";
  let n = 1;
  for (const e of readdirSync(root.path)) { const m = e.match(/^\[(\d+)\]/); if (m) n = Math.max(n, parseInt(m[1]) + 1); }
  for (let tries = 0; tries < 20; tries++, n++) {
    const folder = `[${n}] ${base}`.slice(0, 60).trim();
    const abs = join(root.path, folder);
    try { mkdirSync(abs); } catch (e: any) { if (e.code === "EEXIST") continue; throw e; }
    for (const d of DIRS) mkdirSync(join(abs, d));
    writeFileSync(join(abs, "README.md"), [`# ${base}`, "", `${config.instance.product} Instagram post ${code} (id \`${id}\`) for ${root.name}, created ${now().slice(0, 10)}.`,
      "", "- `01-source/` — uploads (originals, never overwritten)", "- `02-panels/` — split tiles and rendered Field Manual panels",
      "- `03-export/` — the numbered images to post, in order, plus caption.txt", ""].join("\n"), { flag: "wx" });
    return folder;
  }
  throw new ContentError(409, "couldn't find a free post number");
}

export function create(input: any, by = "bruce") {
  const rootId = brandOf(input);
  const format = FORMATS.includes(input?.format) ? input.format : "carousel";
  const aspect = format === "reel" ? "9:16" : SIZES[input?.aspect] && input.aspect !== "9:16" ? input.aspect : "4:5";
  const title = String(input?.title ?? "").trim().slice(0, 120) || "Untitled";
  const id = newId(), code = nextCode(igRoot(rootId)), t = now();
  const folder = makeFolder(rootId, title, code, id);
  db.prepare(`insert into ig_posts (id, code, root_id, folder, title, format, aspect, status, caption, panels, author, created_at, updated_at)
    values (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, code, rootId, folder, title, format, aspect, by === "bruce" ? "draft" : "idea",
    String(input?.caption ?? "").slice(0, CAPTION_MAX), JSON.stringify(cleanPanels(input?.panels, id, igRoot(rootId).brand ?? rootId)), by, t, t);
  C.log(by, "ig.create", null, `${by === "bruce" ? "new" : "suggested"} Instagram ${format} ${code} “${title}”`);
  return get(id);
}

/** A post whose link was just recorded (it went live): the project shelf logs it in its project's Posted
 *  (server/project-shelf.ts sets this; that module imports this one, so it can't be imported back). */
type PostedHook = (post: { id: string; code: string; title: string; url: string; folder: string | null; project: string | null; to?: string }, by: string) => void;
let postedHook: PostedHook | null = null;
export const setPostedHook = (hook: PostedHook) => { postedHook = hook; };

/** Whoever knows which account a post went to, asked as it's marked posted, before anything is written down about it: another
 *  one than its own, `to`, and whether it's shown on its own too (then it's on that profile like any other); null: its own. */
type WentHook = (id: string) => { to: string; here: boolean } | null;
let wentHook: WentHook = () => null;
export const setWentHook = (hook: WentHook) => { wentHook = hook; };
/** (undefined: it can't be said right now, so what's on the post stays) */
const wentTo = (id: string) => { try { return wentHook(id); } catch (error) { console.error("Instagram: which account a post went to can't be read:", (error as Error)?.message ?? error); return undefined; } };

export function update(id: string, input: any, by = "bruce") {
  const p = get(id);
  input = input && typeof input === "object" ? input : {};
  const sets: string[] = [], vals: (string | number | null)[] = [];
  const set = (c: string, v: string | number | null) => { sets.push(`${c} = ?`); vals.push(v); };
  if (typeof input.title === "string" && input.title.trim()) set("title", input.title.trim().slice(0, 120));
  const format = FORMATS.includes(input.format) ? input.format : p.format;
  if (format !== p.format) set("format", format);
  if (format === "reel") { if (p.aspect !== "9:16") set("aspect", "9:16"); }
  else if (typeof input.aspect === "string" && SIZES[input.aspect] && input.aspect !== "9:16") set("aspect", input.aspect);
  else if (p.aspect === "9:16") set("aspect", "4:5");
  if (typeof input.caption === "string") set("caption", input.caption.slice(0, CAPTION_MAX));
  if (Array.isArray(input.panels)) {
    const panels = cleanPanels(input.panels, p.id, p.brand);
    for (const x of panels) if (x.file) inPost(p, x.file); // throws if it would point outside this post
    set("panels", JSON.stringify(panels));
  }
  if (typeof input.cover === "number") set("cover", Math.max(0, Math.floor(input.cover)));
  // a Reel's cover frame, in ms from the start (null or "" goes back to the cover picture); 15 minutes is Instagram's longest Reel
  if ("coverMs" in input && (input.coverMs === null || input.coverMs === "" || typeof input.coverMs === "number")) {
    const ms = typeof input.coverMs === "number" && Number.isFinite(input.coverMs) ? Math.min(15 * 60_000, Math.max(0, Math.round(input.coverMs))) : null;
    if (ms !== p.coverMs) set("cover_ms", ms);
  }
  if (typeof input.postedUrl === "string") {
    const u = input.postedUrl.trim();
    if (u && !/^https:\/\/(www\.)?instagram\.com\//i.test(u)) throw bad("paste the post's instagram.com link");
    set("posted_url", u || null); set("status", "posted"); set("posted_at", now());
  } else if (typeof input.status === "string" && input.status !== p.status) {
    if (!STATUSES.some((s) => s.id === input.status)) throw bad("unknown status");
    set("status", input.status);
    if (p.postedTo && input.status !== "posted") set("posted_to", null); // it isn't up after all
  }
  const went = typeof input.postedUrl === "string" || (input.status === "posted" && p.status !== "posted") ? wentTo(id) : undefined;
  if (went !== undefined) { const to = went && !went.here ? went.to : null; if (to !== (p.postedTo ?? null)) set("posted_to", to); }
  if (typeof input.archived === "boolean" && input.archived !== !!p.archivedAt) set("archived_at", input.archived ? now() : null);
  if (input.details && typeof input.details === "object") {
    const d = mergeDetails(p.details, input.details, by, true);
    if (d.changed.length) set("details", JSON.stringify(d.details));
  }
  if (!sets.length) return p;
  db.prepare(`update ig_posts set ${sets.join(", ")}, updated_at = ? where id = ?`).run(...vals, now(), id);
  const next = get(id);
  if (next.status !== p.status) C.log(by, "ig.status", null, `${p.code}: ${STATUSES.find((s) => s.id === next.status)?.label}`);
  if (next.format !== p.format || next.aspect !== p.aspect) C.log(by, "ig.format", null, `${p.code}: ${p.format} ${p.aspect} → ${next.format} ${next.aspect}`);
  if (next.archivedAt !== p.archivedAt) C.log(by, next.archivedAt ? "ig.archive" : "ig.restore", null, `${next.archivedAt ? "archived" : "restored"} Instagram ${p.code} “${p.title}” (its folder is untouched)`);
  // the link recorded, or sent again (the shelf logs each post once, so a resend only catches up one it missed)
  if (next.postedUrl && (next.postedUrl !== p.postedUrl || (typeof input.postedUrl === "string" && input.postedUrl.trim() === next.postedUrl))) {
    try { postedHook?.({ id: next.id, code: next.code, title: next.title, url: next.postedUrl, folder: next.folder, project: igRoots().find((r) => r.id === next.rootId)?.project ?? null, to: went?.to ?? next.postedTo }, by); }
    catch (error) { console.error("Instagram: the post's Posted entry wasn’t logged:", (error as Error)?.message ?? error); }
  }
  return next;
}

// ── Files in the post folder ──
const dims = new Map<string, { w: number; h: number }>();
async function imageSize(abs: string) {
  const st = statSync(abs);
  const key = `${abs}|${st.mtimeMs}`;
  if (!dims.has(key)) {
    const m = await sharp(abs, { failOn: "none" }).metadata();
    const swap = (m.orientation ?? 1) >= 5;
    dims.set(key, { w: (swap ? m.height : m.width) ?? 0, h: (swap ? m.width : m.height) ?? 0 });
  }
  return dims.get(key)!;
}
export async function detail(id: string) {
  const p = get(id);
  const root = igRoot(p.rootId);
  const mounted = online(root) && existsSync(root.path);
  const files: { rel: string; name: string; dir: string; kind: string; size: number; w?: number; h?: number; mtime: string }[] = [];
  let exports: { rel: string; name: string; size: number }[] = [];
  let folderAbs: string | null = null;
  if (mounted && p.folder) {
    folderAbs = inPost(p).abs;
    for (const d of ["01-source", "02-panels"]) {
      const dir = join(folderAbs, d);
      if (!existsSync(dir)) continue;
      for (const n of readdirSync(dir)) {
        if (n.startsWith(".")) continue;
        const abs = join(dir, n), st = statSync(abs);
        if (!st.isFile()) continue;
        const kind = typeOf(n);
        if (kind !== "image" && kind !== "video") continue;
        const size = kind === "image" ? await imageSize(abs).catch(() => null) : null;
        files.push({ rel: `${d}/${n}`, name: n, dir: d, kind, size: st.size, ...(size ? { w: size.w, h: size.h } : {}), mtime: st.mtime.toISOString() });
      }
    }
    const ex = join(folderAbs, "03-export");
    if (existsSync(ex)) exports = readdirSync(ex).filter((n) => !n.startsWith(".")).sort().map((n) => ({ rel: `03-export/${n}`, name: n, size: statSync(join(ex, n)).size }));
  }
  return { post: p, mounted, folderAbs, brandName: root.name, size: SIZES[p.aspect], files, exports };
}
export const fileAbs = (id: string, rel: string) => {
  const f = inPost(get(id), rel);
  if (!existsSync(f.abs) || !statSync(f.abs).isFile()) throw new ContentError(404, "file not found");
  return f.abs;
};

const UPLOAD_MAX = 4 * 1024 ** 3;
/** One upload into 01-source/ — streamed, never overwrites (a clash gets " (2)"), images and video only. */
export async function upload(id: string, name: string, req: IncomingMessage, by = "bruce", beforeCommit?: () => void) {
  const p = get(id);
  const clean = F.fileName(name);
  const kind = typeOf(clean);
  if (kind !== "image" && kind !== "video") throw bad(`${clean} isn't an image or a video`);
  const len = Number(req.headers["content-length"] ?? 0);
  if (len > UPLOAD_MAX) throw new ContentError(413, "that file is over 4 GB");
  const dir = inPost(p, "01-source/x").abs.replace(/\/x$/, "");
  mkdirSync(dir, { recursive: true });
  const ext = extname(clean), stem = basename(clean, ext).slice(0, 50);
  let final = `${stem}${ext}`;
  for (let n = 2; existsSync(join(dir, final)); n++) final = `${stem} (${n})${ext}`;
  const tmp = join(dir, `.upload-${newId()}.part`);
  let size = 0;
  await new Promise<void>((res, rej) => {
    const out = createWriteStream(tmp, { flags: "wx" });
    req.on("data", (c: Buffer) => { size += c.length; if (size > UPLOAD_MAX) { req.destroy(); out.destroy(); rej(new ContentError(413, "that file is over 4 GB")); } });
    req.pipe(out);
    out.on("finish", res); out.on("error", rej); req.on("error", rej);
  }).catch((e) => { try { unlinkSync(tmp); } catch {} throw e; });
  if (len && size !== len) { try { unlinkSync(tmp); } catch {} throw bad(`upload was cut short (${size} of ${len} bytes)`); }
  if (existsSync(join(dir, final))) { let n = 2; while (existsSync(join(dir, `${stem} (${n})${ext}`))) n++; final = `${stem} (${n})${ext}`; }
  try { inPost(p, `01-source/${final}`); beforeCommit?.(); } catch (e) { try { unlinkSync(tmp); } catch {} throw e; } // its folders are still its own & caller still authorized
  renameSync(tmp, join(dir, final));
  db.prepare("update ig_posts set updated_at = ? where id = ?").run(now(), id);
  C.log(by, "ig.upload", null, `${p.code}: added ${final}`);
  const rel = `01-source/${final}`;
  const d = kind === "image" ? await imageSize(join(dir, final)).catch(() => null) : null;
  return { rel, name: final, kind, size, ...(d ? { w: d.w, h: d.h } : {}) };
}

/** A seamless carousel: one wide image cut into `count` panels of exactly the post's size (01-source → 02-panels). */
export async function split(id: string, input: any) {
  const p = get(id);
  if (p.format === "reel") throw bad("a Reel has no panels to split into");
  const src = String(input?.rel ?? "");
  if (!src.startsWith("01-source/")) throw bad("pick an uploaded image to split");
  const abs = fileAbs(id, src);
  if (typeOf(abs) !== "image") throw bad("only images can be split");
  const count = Math.floor(Number(input?.count));
  if (!(count >= 2 && count <= MAX_PANELS)) throw bad(`split into 2–${MAX_PANELS} panels`);
  const { w: W, h: H } = SIZES[p.aspect];
  const wide = await sharp(abs, { failOn: "none" }).rotate().resize(W * count, H, { fit: "cover", position: "centre" }).toBuffer();
  const dir = inPost(p, "02-panels/x").abs.replace(/\/x$/, "");
  const stem = basename(abs, extname(abs)).slice(0, 36);
  let tag = `${stem} seamless`;
  for (let n = 2; readdirSync(dir).some((f) => f.startsWith(`${tag} 01`)); n++) tag = `${stem} seamless ${n}`;
  const panels: Panel[] = [];
  for (let i = 0; i < count; i++) {
    const name = `${tag} ${String(i + 1).padStart(2, "0")}.png`;
    await sharp(wide).extract({ left: i * W, top: 0, width: W, height: H }).png().toFile(join(dir, name));
    panels.push({ id: newId(), kind: "image", file: `02-panels/${name}`, fit: "cover", x: 50, y: 50, zoom: 1, bg: "night" });
  }
  C.log("bruce", "ig.split", null, `${p.code}: split ${basename(abs)} into ${count} seamless panels`);
  return { panels };
}

/** A Field Manual panel rendered in the browser → 02-panels/panel-<id>.png (this post's own output, replaced freely). */
export async function putRendered(id: string, panelId: string, req: IncomingMessage) {
  const p = get(id);
  if (!/^[\w-]{1,40}$/.test(panelId)) throw bad("bad panel id");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 30 * 1024 ** 2) throw new ContentError(413, "panel image too large"); chunks.push(c); }
  const buf = Buffer.concat(chunks);
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw bad("that isn't a PNG");
  const f = inPost(p, `02-panels/panel-${panelId}.png`);
  const tmp = `${f.abs}.part-${newId()}`;
  writeFileSync(tmp, buf);
  renameSync(tmp, f.abs);
  return { rel: `02-panels/panel-${panelId}.png` };
}

/** One frame of a video, `ms` in, as a PNG (ffmpeg, the same tool the thumbnails use), scaled by ffmpeg to cover the
 *  export's W×H before it's buffered (a 4K frame never sits in memory whole). */
function frameAt(abs: string, ms: number, W: number, H: number): Promise<Buffer> {
  return new Promise((res, rej) => {
    execFile("ffmpeg", ["-nostdin", "-loglevel", "error", "-ss", (ms / 1000).toFixed(3), "-i", abs, "-frames:v", "1",
      "-vf", `scale=w=${W}:h=${H}:force_original_aspect_ratio=increase`, "-f", "image2pipe", "-vcodec", "png", "-"],
      { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 60_000, env: childEnv() }, (e, out) => (e || !out.length ? rej(bad("the cover frame couldn't be read from the video; pick it again")) : res(out)));
  });
}

/** The exact pixels Instagram gets for one panel — same math as the editor's preview (src/views/content/instagram.tsx). */
async function compose(p: IgPost, x: Panel, W: number, H: number) {
  if (x.kind === "slide") {
    const abs = fileAbs(p.id, `02-panels/panel-${x.id}.png`);
    return sharp(abs).resize(W, H, { fit: "fill" }).flatten({ background: BG.night });
  }
  if (x.kind !== "image" || !x.file) throw bad("only image and Field Manual panels export as images");
  const abs = fileAbs(p.id, x.file);
  const { w: iw, h: ih } = await imageSize(abs);
  const zoom = x.zoom ?? 1;
  const bg = BG[x.bg ?? "night"];
  if ((x.fit ?? "cover") === "cover") {
    const s = Math.max(W / iw, H / ih) * Math.max(1, zoom);
    const sw = Math.max(W, Math.round(iw * s)), sh = Math.max(H, Math.round(ih * s));
    const left = Math.round((sw - W) * (x.x ?? 50) / 100), top = Math.round((sh - H) * (x.y ?? 50) / 100);
    return sharp(await sharp(abs, { failOn: "none" }).rotate().resize(sw, sh, { fit: "fill" }).toBuffer()).extract({ left, top, width: W, height: H }).flatten({ background: bg });
  }
  const s = Math.min(W / iw, H / ih) * Math.min(1, zoom);
  const sw = Math.max(1, Math.round(iw * s)), sh = Math.max(1, Math.round(ih * s));
  const img = await sharp(abs, { failOn: "none" }).rotate().resize(sw, sh, { fit: "fill" }).toBuffer();
  return sharp({ create: { width: W, height: H, channels: 3, background: bg } })
    .composite([{ input: img, left: Math.round((W - sw) * (x.x ?? 50) / 100), top: Math.round((H - sh) * (x.y ?? 50) / 100) }]);
}

/** 03-export/: 01.jpg … NN.jpg in panel order at the post's exact size, plus caption.txt (Reels: cover.jpg + caption).
 *  A carousel may mix in videos, as Instagram allows: each is copied as-is in its place (02.mp4), never re-encoded. */
export async function exportPost(id: string, by = "bruce") {
  const p = get(id);
  const dir = inPost(p, "03-export/x").abs.replace(/\/x$/, "");
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  const put = async (name: string, img: ReturnType<typeof sharp>) => {
    const tmp = join(dir, `.${name}.part-${newId()}`);
    await img.toColourspace("srgb").jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true }).toFile(tmp);
    renameSync(tmp, join(dir, name));
    written.push(name);
  };
  const { w: W, h: H } = SIZES[p.aspect];
  if (p.format === "reel") {
    const video = p.panels.find((x) => x.kind === "video");
    if (!video) throw bad("add the Reel's video first");
    // the cover: the chosen frame of the video when there is one (the same rule the preview and the grid follow), else
    // the cover picture
    const coverPanel = p.panels.filter((x) => x.kind !== "video")[0];
    if (p.coverMs != null && video.file) await put("cover.jpg", sharp(await frameAt(fileAbs(p.id, video.file), p.coverMs, W, H)).resize(W, H, { fit: "cover", position: "centre" }));
    else if (coverPanel) await put("cover.jpg", await compose(p, coverPanel, W, H));
  } else {
    const panels = p.format === "image" ? p.panels.filter((x) => x.kind !== "video").slice(0, 1) : p.panels.filter((x) => x.kind !== "video" || !!x.file);
    if (!panels.length) throw bad(p.format === "image" ? "add an image or a Field Manual panel" : "add at least one panel");
    if (p.format === "carousel" && panels.length < 2) throw bad("a carousel needs 2 or more panels (or switch to a single image)");
    for (let i = 0; i < panels.length; i++) {
      const n = String(i + 1).padStart(2, "0"), x = panels[i];
      if (x.kind === "video" && x.file) {
        const src = fileAbs(p.id, x.file), name = `${n}${extname(src).toLowerCase() || ".mp4"}`, tmp = join(dir, `.${name}.part-${newId()}`);
        copyFileSync(src, tmp);
        renameSync(tmp, join(dir, name));
        written.push(name);
      } else await put(`${n}.jpg`, await compose(p, x, W, H));
    }
  }
  // numbered files left over from a longer earlier export are this post's own output — remove them
  for (const f of readdirSync(dir)) if (/^\d{2}\.(jpg|mp4|mov|m4v)$/.test(f) && !written.includes(f)) unlinkSync(join(dir, f));
  if (p.format !== "reel" && existsSync(join(dir, "cover.jpg"))) unlinkSync(join(dir, "cover.jpg"));
  writeFileSync(join(dir, "caption.txt"), p.caption.trim() + "\n");
  db.prepare("update ig_posts set exported_at = ?, updated_at = ? where id = ?").run(now(), now(), id);
  const vids = written.filter((f) => !f.endsWith(".jpg")).length, imgs = written.length - vids;
  C.log(by, "ig.export", null, `${p.code}: exported ${imgs} image${imgs === 1 ? "" : "s"}${vids ? ` and ${vids} video${vids === 1 ? "" : "s"}` : ""} + caption for posting`);
  return { dir: `${p.folder}/03-export`, files: [...written.sort(), "caption.txt"] };
}

export function remove(id: string, by = "bruce") {
  const p = get(id);
  const d = p.folder && online(igRoot(p.rootId)) && existsSync(igRoot(p.rootId).path) ? inPost(p).abs : null;
  const has = d ? DIRS.some((x) => existsSync(join(d, x)) && readdirSync(join(d, x)).some((f) => !f.startsWith("."))) : false;
  const files = has || p.panels.length > 0, words = postHasWords(p);
  if (files || words) throw new ContentError(409, `${p.code} has ${files ? "files" : "a caption or details"} — archive it instead`);
  db.prepare("delete from ig_posts where id = ?").run(id);
  C.log(by, "ig.delete", null, `deleted empty Instagram post ${p.code} “${p.title}” (its folder stays on disk)`);
  return { ok: true };
}

// ── Growth details and the profile (anyone = the crew). What to add in Instagram's own screens when
// posting, and the profile around the grid. The owner sets and clears anything; agents add and edit (never clear), and the
// value they replace goes in the log. `by` keeps who set each field last.
function cleanLink(x: any): Link {
  const o = typeof x === "string" ? (x.includes("|") ? { label: x.slice(0, x.indexOf("|")), url: x.slice(x.indexOf("|") + 1) } : { label: "", url: x }) : x;
  const url = String(o?.url ?? "").trim();
  if (!/^https?:\/\/\S+$/i.test(url) || url.length > 300) throw bad(`a link needs a full http(s) address: “${url.slice(0, 60)}”`);
  const label = String(o?.label ?? "").trim().slice(0, 40) || url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "").slice(0, 40);
  return { label, url };
}
function cleanHandle(x: unknown) {
  const h = String(x ?? "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9._]{1,30}$/.test(h)) throw bad(`“${String(x).slice(0, 40)}” isn't an Instagram handle`);
  return "@" + h.toLowerCase();
}
function cleanField(f: Field<string>, v: unknown): string | string[] | Link[] {
  if (f.kind === "text") {
    if (v == null) return "";
    if (typeof v !== "string") throw bad(`${f.key} is text`);
    const t = v.trim();
    if (t.length > f.max) throw bad(`${f.key}: ${f.max} characters at most (that's ${t.length})`);
    return f.key === "handle" && t ? cleanHandle(t) : t;
  }
  const keepPlaces = f.key === "altText" || f.key === "highlightCovers"; // line N belongs to panel / highlight N
  const arr: unknown[] | null = Array.isArray(v) ? v : v == null ? [] : typeof v === "string" ? v.split(keepPlaces ? /\n/ : /[\n,]/) : null;
  if (!arr) throw bad(`${f.key} is a list`);
  let out: any[];
  if (f.kind === "links") out = arr.filter((x) => (typeof x === "string" ? x.trim() : x)).map(cleanLink);
  else if (f.kind === "handles") out = [...new Set(arr.map((x) => String(x ?? "").trim()).filter(Boolean).map(cleanHandle))];
  else if (keepPlaces) { out = arr.map((x) => String(x ?? "").trim()); while (out.length && !out[out.length - 1]) out.pop(); }
  else out = [...new Set(arr.map((x) => String(x ?? "").trim()).filter(Boolean))];
  const long = f.kind === "list" ? (out as string[]).find((x) => x.length > f.max) : undefined;
  if (long) throw bad(`${f.key}: ${f.max} characters each at most (“${long.slice(0, 30)}…” is ${long.length})`);
  if (f.items && out.length > f.items) throw bad(`${f.key}: ${f.items} at most`);
  return out;
}
/** Apply `input` (only its known fields) on top of `prev`. Agents (owner=false) can't clear a field. */
function mergeFields<T extends { by?: Record<string, string> }>(fields: Field<string>[], prev: T, input: any, by: string, owner: boolean) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("send an object of fields to set");
  const unknown = Object.keys(input).filter((k) => k !== "by" && !fields.some((f) => f.key === k));
  if (unknown.length) throw bad(`unknown field${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")} (fields: ${fields.map((f) => f.key).join(", ")})`);
  const next: any = { ...prev, by: { ...(prev.by ?? {}) } }, old: any = prev;
  const changed: string[] = [];
  for (const f of fields) {
    if (!(f.key in input)) continue;
    const v = cleanField(f, input[f.key]);
    if (v === "" || (Array.isArray(v) && !v.length)) {
      if (old[f.key] === undefined) continue;
      if (!owner) throw new ContentError(403, `agents don't clear ${f.key}; set a better value instead`);
      delete next[f.key]; delete next.by[f.key];
    } else {
      if (JSON.stringify(old[f.key]) === JSON.stringify(v)) continue;
      next[f.key] = v; next.by[f.key] = by;
    }
    changed.push(f.key);
  }
  return { next: next as T, changed };
}
const wasNote = (prev: any, changed: string[]) => {
  const was = changed.filter((k) => prev[k] !== undefined).map((k) => `${k} was ${JSON.stringify(prev[k]).slice(0, 160)}`);
  return was.length ? ` (${was.join("; ")})` : "";
};
export const mergeDetails = (prev: Details, input: any, by: string, owner: boolean) => {
  const r = mergeFields(DETAIL_FIELDS, prev, input, by, owner);
  return { details: r.next, changed: r.changed };
};

/** An agent adds or edits a post's growth details; only the fields sent change. */
export function setDetails(id: string, input: any, by: string) {
  const p = get(id);
  const { details, changed } = mergeDetails(p.details, input, by, false);
  if (changed.length) {
    db.prepare("update ig_posts set details = ?, updated_at = ? where id = ?").run(JSON.stringify(details), now(), id);
    C.log(by, "ig.details", null, `${p.code}: set ${changed.join(", ")}${wasNote(p.details, changed)}`);
  }
  return { post: get(id), changed };
}

export function profile(rootId: string): Profile {
  igRoot(rootId);
  const r = db.prepare("select data from ig_profiles where root_id = ?").get(rootId) as Row | undefined;
  return J<Profile>(r?.data, {});
}
export function setProfile(rootId: string, input: any, by = "bruce", owner = by === "bruce") {
  const prev = profile(rootId);
  const { next, changed } = mergeFields(PROFILE_FIELDS, prev, input, by, owner);
  for (const rel of changed.includes("highlightCovers") ? next.highlightCovers ?? [] : []) if (rel) profileFileAbs(rootId, rel); // each must be an image in _profile/
  if (changed.includes("picture") && next.picture) profileFileAbs(rootId, next.picture); // so must the profile picture
  if (changed.length) {
    db.prepare("insert into ig_profiles (root_id, data, updated_at) values (?,?,?) on conflict(root_id) do update set data = excluded.data, updated_at = excluded.updated_at")
      .run(rootId, JSON.stringify(next), now());
    C.log(by, "ig.profile", null, `${igRoot(rootId).name} profile: set ${changed.join(", ")}${wasNote(prev, changed)}`);
  }
  return { profile: next, changed };
}

// Profile pictures (highlight covers) live in the brand's own _profile/ folder, next to its posts; uploads never overwrite.
const PROFILE_DIR = "_profile";
export function profileFileAbs(rootId: string, rel: string) {
  const r = igRoot(rootId);
  const clean = F.safeRel(String(rel ?? ""));
  if (!new RegExp(`^${PROFILE_DIR}/[^/]+$`).test(clean) || typeOf(clean) !== "image") throw bad(`“${String(rel).slice(0, 60)}” isn't a picture in ${PROFILE_DIR}/ (upload it first)`);
  if (!online(r) || !existsSync(r.path)) throw new ContentError(404, `${clean} isn't there (upload it first)`);
  const abs = F.inRootOf(r, clean).abs; // no link out of the brand's folder
  if (!existsSync(abs) || !statSync(abs).isFile()) throw new ContentError(404, `${clean} isn't there (upload it first)`);
  return abs;
}
export async function profileUpload(rootId: string, name: string, req: IncomingMessage, by = "bruce", beforeCommit?: () => void) {
  ready(igRoot(rootId));
  const clean = F.fileName(name);
  if (typeOf(clean) !== "image") throw bad(`${clean} isn't an image`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 30 * 1024 ** 2) throw new ContentError(413, "a profile picture is 30 MB at most"); chunks.push(c); }
  beforeCommit?.();
  // where it goes is worked out (and its folders checked) only once the whole picture is here, right before the write
  const r = ready(igRoot(rootId));
  const dir = F.inRootOf(r, PROFILE_DIR).abs;
  mkdirSync(dir, { recursive: true });
  const ext = extname(clean), stem = basename(clean, ext).slice(0, 50);
  let final = `${stem}${ext}`;
  for (let n = 2; existsSync(join(dir, final)); n++) final = `${stem} (${n})${ext}`;
  writeFileSync(join(dir, final), Buffer.concat(chunks), { flag: "wx" });
  C.log(by, "ig.highlight", null, `${r.name}: added ${PROFILE_DIR}/${final}`);
  return { rel: `${PROFILE_DIR}/${final}`, size };
}

// ── The profile grid, planned: the order posts will sit in on the profile, top-left first, with up
// to 3 pinned. A post the owner hasn't placed yet sits at the top, where Instagram puts a new post. The IG-NN codes say
// nothing about order: posting the numbered order bottom-up builds this grid.
export const PIN_MAX = 3;
export function grid(rootId: string) {
  igRoot(rootId);
  const posts = list(false).filter((p) => p.rootId === rootId); // newest first
  return [
    ...posts.filter((p) => p.pinned > 0).sort((a, b) => a.pinned - b.pinned),
    ...posts.filter((p) => !p.pinned && p.gridRank == null),
    ...posts.filter((p) => !p.pinned && p.gridRank != null).sort((a, b) => a.gridRank! - b.gridRank!),
  ];
}
export function setGrid(input: any, by = "bruce") {
  const rootId = String(input?.rootId ?? "");
  const mine = new Map(grid(rootId).map((p) => [p.id, p]));
  const order: string[] = Array.isArray(input?.order) ? input.order.map(String) : [];
  const pins: string[] = Array.isArray(input?.pinned) ? [...new Set<string>(input.pinned.map(String))] : [];
  if (pins.length > PIN_MAX) throw bad(`Instagram pins ${PIN_MAX} posts at most`);
  for (const id of [...order, ...pins]) if (!mine.has(id)) throw bad(`that post isn't on this brand's grid (${id.slice(0, 20)})`);
  if (new Set(order).size !== order.length) throw bad("a post is in the order twice");
  db.exec("begin");
  try {
    const st = db.prepare("update ig_posts set grid_rank = ?, pinned = ? where id = ?");
    order.forEach((id, i) => st.run(i, pins.indexOf(id) + 1, id));
    for (const [id, p] of mine) if (!order.includes(id)) st.run(p.gridRank, pins.indexOf(id) + 1, id);
    db.exec("commit");
  } catch (e) { db.exec("rollback"); throw e; }
  C.log(by, "ig.grid", null, `arranged the ${igRoot(rootId).name} grid (${order.length} posts${pins.length ? `, ${pins.length} pinned` : ""})`);
  return grid(rootId);
}

// Agents suggest post ideas (title, format, caption draft) — the owner builds, reviews and posts.
export const agentCreate = (input: any, agent: string) => create({ title: input?.title, format: input?.format, aspect: input?.aspect, caption: input?.caption, rootId: input?.rootId, brand: input?.brand }, agent);
