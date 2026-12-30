// Asset library: one folder tree for every image/video/audio/doc the owner or an agent makes.
//   <root>/Inbox/<Agent>/   drop zones (Studio, Mira, Apollo, …)
//   <root>/<Project>/       project folders — drag assets in, or create new ones
//   @<source>/…             read-only folders indexed in place (e.g. Codex's generated_images)
//   ~<project>/…            a project's Assets/ folder (server/projects.ts) — writable like the root, same rules; its archive
//                           is <project>/Assets/.archive, so a client's files never land in the owner's own library
//   Sources marked "capture" (the agents' Hermes image caches) are copied into Inbox/<Agent>/ instead — see capture().
// Nothing is ever deleted: "archive" moves into <root>/.archive.
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import {
  constants, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, readFile, readFileSync, readdirSync, realpathSync, rmSync,
  renameSync, statSync, unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { link, lstat, open, type FileHandle } from "node:fs/promises";
import { hung, mkdir, onShare, opendir, readdir, readFile as readWhole, realpath, ShareAway, shared, stat, there, unlessAway } from "./share-fs.ts";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { IncomingMessage } from "node:http";
import sharp from "sharp";
import { config, DATA } from "./config.ts";
import { copyHandle } from "./copy-handle.ts";
import { every } from "./timers.ts";
import * as projects from "./projects.ts";
import * as features from "./features.ts";
import { spaceDef } from "../src/lib/spaces.ts";
import { childEnv } from "./child-env.ts";
import { storedContent, storedWords } from "./chat-blocks.ts";
import { readSmallFile } from "./files.ts";

const ROOT = config.library.root;
const ARCHIVE = join(ROOT, ".archive");
const THUMBS = join(DATA, ".thumbs");
const META_FILE = join(DATA, "library-meta.json");

// The root can live on the NAS (on a server, under its NAS mount). If the share isn't mounted, the library
// is offline: never recreate the root or its parents on local disk, where files would silently go missing.
// (asked on the OS's one thread, so never while the share isn't answering: server/share-fs.ts)
const online = () => !hung(ROOT) && existsSync(ROOT);
const OWN_DIRS = [ARCHIVE, ...config.library.inboxes.map((i) => join(ROOT, "Inbox", i)), ...config.library.projects.map((p) => join(ROOT, p))];
function ensureDirs() {
  const onNas = [config.nas.root, config.nas.share].some((root) => root && (ROOT === root || ROOT.startsWith(root + sep)));
  if (!online() && !onNas && existsSync(dirname(ROOT)) && !lstatSync(ROOT, { throwIfNoEntry: false })) mkdirSync(ROOT, { recursive: true });
  if (!online()) return;
  for (const d of OWN_DIRS) mkdirSync(d, { recursive: true });
}
mkdirSync(THUMBS, { recursive: true });
ensureDirs();

export type Meta = {
  prompt?: string; preset?: string; aspect?: string; agent?: string; jobId?: string; createdAt?: string;
  // captured from an agent's cache: "generated" (the agent made it) or "sent" (a photo the owner sent the agent `to`)
  origin?: "generated" | "sent"; to?: string; caption?: string; note?: string; via?: string; model?: string; source?: string;
  engine?: string; // Studio → Motion: "remotion" | "hyperframes"
  tool?: string; // Studio → Images: the engine, where it isn't Codex ("google (antigravity)"); Studio → Voice: "xAI (sign-in)"
  song?: Record<string, unknown>; // Studio → Songs: title, style, lyrics, length, tempo, key, seed, take n of m
  video?: Record<string, unknown>; // Studio → Video: model, engine, length, shape, resolution, sound, seed, what it cost
  poster?: string; youtube?: Record<string, any>; // a YouTube download (server/youtube.ts): its own thumbnail + the video's details
  tags?: string[]; // labels the owner (or an agent) put on it: "logo", "menu", "Harbor Bakery"; kept with the file through a move
};
let meta: Record<string, Meta> = existsSync(META_FILE) ? JSON.parse(readFileSync(META_FILE, "utf8")) : {};
const saveMeta = () => writeFileSync(META_FILE, JSON.stringify(meta, null, 1));

if (!meta["Inbox/Studio/2026-09-28-toolbox.png"] && existsSync(join(ROOT, "Inbox/Studio/2026-09-28-toolbox.png"))) {
  meta["Inbox/Studio/2026-09-28-toolbox.png"] = {
    prompt: "A minimal flat illustration of a square steel toolbox on a near-black background, single signal-yellow accent stripe, no text, no gradients.",
    preset: "none", aspect: "1:1", agent: "studio", createdAt: "2026-09-28T07:32:00.000Z",
  };
  saveMeta();
}

export const TYPES: Record<string, string[]> = {
  image: ["png", "jpg", "jpeg", "webp", "gif", "avif", "heic", "svg"],
  video: ["mp4", "mov", "webm", "m4v", "mkv"],
  audio: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "oga", "weba"],
  doc: ["pdf", "md", "txt", "docx", "pptx", "xlsx", "csv", "bwdeck", "key", "psd", "af", "afdesign", "afphoto", "ai", "eps"],
};
const EXT_TYPE = Object.fromEntries(Object.entries(TYPES).flatMap(([t, exts]) => exts.map((e) => [e, t])));
// anything that isn't media/doc still shows up (as "file") — dotfiles, JSON prompt sidecars and the NAS's
// <file>.prov.yml provenance sidecars stay hidden
export const typeOf = (name: string) => {
  const ext = extname(name).slice(1).toLowerCase();
  return EXT_TYPE[ext] ?? (ext === "json" || name.endsWith(".prov.yml") ? "other" : "file");
};

// ── Path resolution (library root, @source or ~project), with escape protection ──
// prefix is how a path under `base` is written: "" (the root), "@<source>" or "~<project>"
type Resolved = { abs: string; base: string; rel: string; readOnly: boolean; agent: string | null; prefix: string; project: string | null };
export class LibraryPathError extends Error {}
/** Whose Inbox a library file is in, from its path alone. */
const inboxOf = (abs: string) => { const m = relative(ROOT, abs).split(sep); return m[0] === "Inbox" && m[1] ? m[1].toLowerCase() : null; };

const ESCAPES = "path escapes library";
/** Which folder a Library path is under, from the path alone (`base` is null for a project: asked for by the caller). */
function placeOf(p: string) {
  const rel = p.replace(/^\/+/, "");
  if (!/^[@~]/.test(rel)) return { base: ROOT, rel, readOnly: false, agent: null, prefix: "", project: null };
  const [id, ...rest] = rel.slice(1).split("/");
  if (rel[0] === "~") return { base: null, rel: rest.join("/"), readOnly: false, agent: null, prefix: `~${id}`, project: id };
  const src = config.library.sources.find((s) => s.id === id);
  if (!src) throw new Error("unknown source");
  return { base: src.path, rel: rest.join("/"), readOnly: true, agent: src.agent, prefix: `@${id}`, project: null };
}
function absIn(base: string, rel: string) {
  const abs = resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + sep)) throw new LibraryPathError(ESCAPES);
  return abs;
}
const mustBeIn = (real: string, realBase: string) => { if (real !== realBase && !real.startsWith(realBase + sep)) throw new LibraryPathError(ESCAPES); };
const resolved = (at: ReturnType<typeof placeOf>, base: string, abs: string): Resolved => ({ ...at, base, abs, agent: at.agent ?? (at.project ? null : inboxOf(abs)) });

// The nearest thing on disk (the path itself, or the folder it would be made in) must really be inside the base,
// so neither the path nor a link on the way to a new one can lead out.
/** Where a Library path is, for the owner's own saves and moves, which hold the OS's one thread while they're at it: a
 *  share that isn't answering is said so at once instead. Whatever only reads asks assetAt. */
export function resolveAsset(p: string): Resolved {
  const at = placeOf(p), base = at.base ?? projects.assetsDir(at.project!), abs = absIn(base, at.rel);
  if (hung(base)) throw new ShareAway();
  let probe = abs;
  while (!existsSync(probe) && probe !== base) probe = dirname(probe);
  if (existsSync(probe)) mustBeIn(realpathSync(probe), realpathSync(base));
  return resolved(at, base, abs);
}
/** The same place by the same rules, holding nobody up while the share is asked. */
export async function assetAt(p: string): Promise<Resolved> {
  const at = placeOf(p), base = at.base ?? await projects.assetsAside(at.project!), abs = absIn(base, at.rel);
  let probe = abs;
  while (probe !== base && !(await there(probe))) probe = dirname(probe);
  const [real, realBase] = await Promise.all([realpath(probe), realpath(base)]).catch(unlessAway(["", ""]));
  if (real) mustBeIn(real, realBase);
  return resolved(at, base, abs);
}

const toPath = (r: { base: string; abs: string; prefix?: string }) => {
  const src = config.library.sources.find((s) => s.path === r.base);
  const rel = relative(r.base, r.abs).split(sep).join("/");
  const prefix = r.prefix ?? (src ? `@${src.id}` : "");
  return prefix ? `${prefix}${rel ? "/" + rel : ""}` : rel;
};

// ── Tree + listing ──────────────────────────────────────
// a link that leads out of the folder it sits in is never listed (reading it is refused by resolveAsset anyway)
const escapes = (full: string, base: string) => Promise.all([realpath(full), realpath(base)]).then(([r, b]) => r !== b && !r.startsWith(b + sep), unlessAway(true));
type Folder = { path: string; name: string; count: number; children: Folder[]; agent?: string; readOnly?: boolean };

// The tree and the lists are read an entry at a time, never holding the OS's one thread: a project's Assets sit on a
// network share and can hold thousands of files (2026-12-26). A share that doesn't answer is an error (server/share-fs.ts),
// never an empty folder: the tree then keeps what it last had there and says it's offline, and a list says so instead.
const entriesOf = (abs: string) => readdir(abs, { withFileTypes: true }).catch(unlessAway([] as import("node:fs").Dirent[]));
async function walkDirs(abs: string, base: string, depth: number, prefix?: string): Promise<Folder> {
  let count = 0;
  const children: Folder[] = [];
  for (const e of await entriesOf(abs)) {
    if (e.name.startsWith(".") || (e.isSymbolicLink() && await escapes(join(abs, e.name), base))) continue;
    if (e.isDirectory()) {
      const child = await walkDirs(join(abs, e.name), base, depth - 1, prefix);
      count += child.count;
      if (depth > 0) children.push(child);
    } else if (typeOf(e.name) !== "other") count++;
  }
  children.sort((a, b) => (a.name === "Inbox" ? -1 : b.name === "Inbox" ? 1 : a.name.localeCompare(b.name)));
  return { path: toPath({ base, abs, prefix }), name: basename(abs), count, children };
}

const lastDirs = new Map<string, Folder>(); // each folder tree as it was last read, for while its share isn't answering
async function dirsOf(base: string, depth: number, prefix?: string): Promise<{ dirs: Folder | null; away: boolean }> {
  try {
    const dirs = await walkDirs(base, base, depth, prefix);
    lastDirs.set(base, dirs);
    return { dirs, away: false };
  } catch (e) {
    if (!(e instanceof ShareAway)) throw e;
    return { dirs: lastDirs.get(base) ?? null, away: true };
  }
}
const noDirs = (path: string): Folder => ({ path, name: "", count: 0, children: [] });

export async function tree() {
  await sweep().catch(() => {});
  const own = await dirsOf(ROOT, 4), away = new Set<string>();
  if (!own.dirs) throw new ShareAway();
  if (own.away) away.add("Library");
  const lib = { ...own.dirs, name: "Library" }, sources = [];
  for (const s of config.library.sources) {
    if (s.capture || !(await there(s.path).catch(() => lastDirs.has(s.path)))) continue;
    const { dirs } = await dirsOf(s.path, 0);
    if (dirs) sources.push({ ...dirs, name: s.name, agent: s.agent, readOnly: true });
  }
  // every project's Assets/ (one not set up yet shows empty, and is made on the first save into it)
  const areas = [];
  for (const p of projects.assetAreas()) {
    const setUp = await there(p.base).catch(() => p.exists), { dirs } = setUp ? await dirsOf(p.base, 3, `~${p.id}`) : { dirs: null };
    areas.push({ ...(dirs ?? noDirs(`~${p.id}`)), name: p.name, project: { id: p.id, kind: p.kind, color: p.color, status: p.status, setUp } });
  }
  for (const r of projects.rootsKnown()) if (!r.online) away.add(r.name);
  return { library: lib, sources, projects: areas, projectsOffline: [...away] };
}

// auto: tags a file has because of where it lives, never stored: its project's name and (with Spaces on) the project's
// space. Worked out on every listing, so a project moved to another space, or renamed, retags everything in it at once.
export type Asset = { path: string; abs: string; name: string; type: string; size: number; mtime: string; agent: string | null; readOnly: boolean; meta: Meta | null; auto?: string[]; w?: number; h?: number };
/** The automatic tags for a project's files. */
export function autoTags(projectId: string | null): string[] {
  if (!projectId) return [];
  const p = projects.find(projectId);
  if (!p) return [];
  return features.on("spaces") ? [p.name, spaceDef(p.space).name] : [p.name];
}

// opts.projects: also these projects' assets, newest first across all of them ("~" as the folder = only the projects)
export async function list(folder: string, opts: { recursive?: boolean; type?: string; generated?: boolean; limit?: number; projects?: string[]; tag?: string } = {}): Promise<Asset[]> {
  if (opts.projects) {
    const { projects: ids, ...one } = opts;
    const parts = [...(folder === "~" ? [] : [folder]), ...[...new Set(ids)].filter((id) => projects.ID.test(id)).map((id) => `~${id}`)];
    const all: Asset[] = [];
    for (const f of parts) all.push(...await list(f, one).catch((e) => { if (e instanceof ShareAway) throw e; return []; })); // a project that's gone just drops out
    return all.sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, opts.limit ?? 1500);
  }
  const r = await assetAt(folder);
  const out: Asset[] = [];
  const auto = autoTags(r.project);
  const hasTag = (m: Meta | null, t: string) => [...(m?.tags ?? []), ...auto].some((x) => x.toLowerCase() === t.toLowerCase());
  const walk = async (abs: string, depth: number) => {
    const entries = await entriesOf(abs), notes = new Set(entries.filter((e) => e.name.endsWith(".json")).map((e) => e.name));
    const one = async (e: import("node:fs").Dirent): Promise<Asset | null> => {
      if (e.name.startsWith(".")) return null;
      const full = join(abs, e.name);
      if (e.isSymbolicLink() && await escapes(full, r.base)) return null;
      if (e.isDirectory()) { if (opts.recursive && depth < 6) await walk(full, depth + 1); return null; }
      const type = typeOf(e.name);
      if (type === "other" || (opts.type && opts.type !== "all" && type !== opts.type)) return null;
      const path = toPath({ base: r.base, abs: full, prefix: r.prefix });
      const m = meta[path] ?? (notes.has(`${e.name}.json`) ? sidecarOf(await readWhole(`${full}.json`, "utf8").catch(unlessAway(null))) : null);
      if (opts.generated && !m?.prompt && !r.readOnly) return null;
      if (opts.tag && !hasTag(m, opts.tag)) return null;
      const st = await stat(full).catch(unlessAway(null));
      if (!st) return null; // moved or deleted meanwhile
      const agent = m?.agent ?? (r.readOnly || r.project ? r.agent : inboxOf(full));
      return { path, abs: full, name: e.name, type, size: st.size, mtime: st.mtime.toISOString(), agent, readOnly: r.readOnly, meta: m, ...(auto.length ? { auto } : {}) };
    };
    // a few at a time: a share answers several looks as fast as one, and more would keep every other file waiting
    for (let i = 0; i < entries.length; i += 4) for (const a of await Promise.all(entries.slice(i, i + 4).map(one))) if (a) out.push(a);
  };
  await walk(r.abs, 0);
  return out.sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, opts.limit ?? 1500);
}

/** `list(…, { recursive: true })` for a caller that must not hold the OS while a big Library is read (the phone's
 *  pages): the same files with the same facts, newest first, and the folders they sit in. It reads a folder an entry
 *  at a time through the caller's own eyes: `step()` between entries (false = stop: the caller has read as much as it
 *  may), `look(path)` for what the caller is shown of one entry (null = nothing; else whether it is a folder, its
 *  size and when it changed, so nothing here asks the disk about a file a second time), and `note(path)` for the
 *  words of the small file beside a picture (null = none the caller may read). `folders`: Library folders ("" = the
 *  root, "~<project>" = a project's assets). Nothing is made, moved or captured. */
export type Eyes = { step(): Promise<boolean>; look(path: string): Promise<{ dir: boolean; size: number; changed: number } | null>; note(path: string): Promise<string | null> };
export async function listSliced(folders: string[], eyes: Eyes) {
  const files: (Asset & { at: number })[] = [], dirs: { path: string; depth: number }[] = [];
  for (const folder of folders) {
    let r: Resolved;
    try { r = await assetAt(folder); } catch (e) { if (e instanceof ShareAway) throw e; continue; } // a project that's gone just drops out
    const auto = autoTags(r.project);
    const walk = async (abs: string, depth: number): Promise<boolean> => { // false = the whole read stops here
      const dir = await opendir(abs).catch(unlessAway(null));
      if (!dir) return true;
      const here: (Asset & { at: number })[] = [], notes = new Set<string>(), inside: string[] = [];
      try {
        for (;;) {
          const e = await dir.read().catch(unlessAway(null));
          if (!e) break;
          if (!(await eyes.step())) return false;
          if (e.name.startsWith(".")) continue;
          if (e.name.endsWith(".json")) notes.add(e.name);
          const type = typeOf(e.name);
          if (type === "other" && !e.isDirectory()) continue;
          const full = join(abs, e.name), seen = await eyes.look(full);
          if (!seen) continue;
          const path = toPath({ base: r.base, abs: full, prefix: r.prefix });
          if (seen.dir) { dirs.push({ path, depth: depth + 1 }); if (depth < 6) inside.push(full); continue; }
          here.push({ path, abs: full, name: e.name, type, size: seen.size, mtime: new Date(seen.changed).toISOString(), readOnly: r.readOnly, meta: meta[path] ?? null,
            agent: r.readOnly || r.project ? r.agent : inboxOf(full), ...(auto.length ? { auto } : {}), at: seen.changed });
        }
      } finally { await dir.close().catch(() => {}); }
      // a file's own small note is only opened where the folder's listing showed one
      for (const file of here) {
        if (!file.meta && notes.has(`${file.name}.json`)) file.meta = sidecarOf(await eyes.note(`${file.abs}.json`));
        if (file.meta?.agent) file.agent = file.meta.agent;
        files.push(file);
      }
      for (const full of inside) if (!(await walk(full, depth + 1))) return false;
      return true;
    };
    if (!(await walk(r.abs, 0))) break;
  }
  files.sort((a, b) => b.at - a.at);
  return { files: files as Asset[], dirs };
}

// Each image's size as it shows (EXIF turns applied, as its thumbnail is), so a gallery can place its tiles before any of
// them loads (src/components/Masonry.tsx). sharp reads only the header; remembered per version of the file.
const shapes = new Map<string, { w: number; h: number } | null>();
export async function withSizes(list: Asset[]): Promise<Asset[]> {
  await Promise.all(list.map(async (a) => {
    if (a.type !== "image") return;
    const key = `${a.abs}|${a.mtime}|${a.size}`;
    if (!shapes.has(key)) {
      if (shapes.size > 20_000) shapes.clear();
      try {
        const read = () => sharp(a.abs, { animated: false }).metadata(), m = await (shared(a.abs) ? onShare(read, { at: a.abs }) : read());
        const turned = (m.orientation ?? 1) >= 5;
        shapes.set(key, m.width && m.height ? { w: turned ? m.height : m.width, h: turned ? m.width : m.height } : null);
      } catch (e) { if (!(e instanceof ShareAway)) shapes.set(key, null); }
    }
    const s = shapes.get(key);
    if (s) { a.w = s.w; a.h = s.h; }
  }));
  return list;
}

// Agents can drop "<file>.json" next to an asset ({ "prompt": "...", "agent": "mira" }) instead of touching library-meta.json.
function sidecar(abs: string): Meta | null {
  try { return sidecarOf(readFileSync(`${abs}.json`, "utf8")); } catch { return null; }
}
// the facts a small note beside a file may carry (anything else in it is left behind)
function sidecarOf(text: string | null): Meta | null {
  try {
    const j = JSON.parse(text ?? "");
    if (!j || typeof j !== "object") return null;
    const { prompt, preset, aspect, agent, createdAt, origin, to, caption, note, via, model, source, engine } = j;
    return { prompt, preset, aspect, agent, createdAt, origin, to, caption, note, via, model, source, engine };
  } catch { return null; }
}
const moveSidecar = (from: string, to: string, copy: boolean) => {
  for (const ext of [".json", ".prov.yml"]) if (existsSync(`${from}${ext}`)) (copy ? copyFileSync : moveFile)(`${from}${ext}`, `${to}${ext}`);
};

// ── Tags ────────────────────────────────────────────────
// The owner's labels on a file, kept in library-meta.json with the rest of its metadata (so they follow a move). Agents
// add tags (server/agent-routes.ts); only the owner takes one off.
const TAGS_MAX = 20;
const tagFail = (code: number, message: string) => Object.assign(new Error(message), { code });
export function cleanTags(raw: unknown): string[] {
  const given = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  const out: string[] = [];
  for (const t of given) {
    const s = String(t ?? "").replace(/[\u0000-\u001f]/g, "").replace(/^#+/, "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (s && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.slice(0, TAGS_MAX);
}
function tagTarget(p: string) {
  const r = resolveAsset(p);
  if (!existsSync(r.abs) || !statSync(r.abs).isFile()) throw tagFail(404, "there's no such file in the Library");
  const path = toPath({ base: r.base, abs: r.abs, prefix: r.prefix });
  return { path, m: meta[path] ?? sidecar(r.abs) ?? {} };
}
/** The owner: set a file's tags (all of them; [] clears). */
export function setTags(p: string, tags: unknown) {
  const { path, m } = tagTarget(p);
  const next = cleanTags(tags);
  meta[path] = { ...m, tags: next.length ? next : undefined };
  saveMeta();
  return { path, tags: next };
}
/** An agent: add tags to a file. Never takes one off. */
export function addTags(p: string, tags: unknown) {
  const { path, m } = tagTarget(p);
  const next = cleanTags([...(m.tags ?? []), ...cleanTags(tags)]);
  meta[path] = { ...m, tags: next };
  saveMeta();
  return { path, tags: next };
}
/** Every tag in use and how many files carry it, most used first. */
export function allTags() {
  const n = new Map<string, { tag: string; count: number }>();
  for (const m of Object.values(meta)) for (const t of m.tags ?? []) { const k = t.toLowerCase(); const e = n.get(k); if (e) e.count++; else n.set(k, { tag: t, count: 1 }); }
  return [...n.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

// ── Thumbnails ──────────────────────────────────────────
export async function thumb(p: string, width = 480): Promise<string | null> {
  const poster = meta[p]?.poster ? (await assetAt(meta[p].poster!)).abs : "";
  return thumbAbs(poster && await there(poster) ? poster : (await assetAt(p)).abs, width);
}

const readThumbnail = promisify(readFile);
// For callers that already resolved a safe absolute path (e.g. Content project folders), or pinned an open file.
// `atMs`: for a video, the frame this many milliseconds in (default: one second in), e.g. a Reel's chosen cover frame.
export async function thumbAbs(abs: string, width = 480, file?: { fd: number; cacheKey: string }, atMs?: number): Promise<string | null> {
  const sourceKey = file?.cacheKey ?? (await stat(abs)).mtimeMs;
  const type = typeOf(abs);
  const at = typeof atMs === "number" && Number.isFinite(atMs) && atMs >= 0 ? Math.round(atMs) : null;
  const key = createHash("sha1").update(`${abs}|${sourceKey}|${width}${at === null ? "" : `|${at}`}`).digest("hex");
  const out = join(THUMBS, `${key}.webp`);
  if (existsSync(out)) return out;
  if (type === "image") {
    // (read first where it's on a share: sharp would hold one of Node's few threads for as long as the share takes)
    const input = file ? await (shared(abs) ? onShare(() => readThumbnail(file.fd), { at: abs, ms: 20_000 }) : readThumbnail(file.fd)) : shared(abs) ? await readWhole(abs) : abs;
    await sharp(input, { animated: false }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 78 }).toFile(out);
    return out;
  }
  if (type === "video") {
    const jpg = out.replace(/\.webp$/, ".jpg");
    // An inherited descriptor gives ffmpeg a seekable input, including for formats that need to read the tail first.
    const source = file ? (process.platform === "linux" ? "/proc/self/fd/3" : "/dev/fd/3") : abs;
    const args = ["-y", "-loglevel", "error", "-ss", at === null ? "1" : (at / 1000).toFixed(3), "-i", source, "-frames:v", "1", "-vf", `scale=${width}:-2`, jpg];
    await new Promise<void>((res, rej) => {
      if (!file) {
        execFile("ffmpeg", args, { timeout: 20_000, env: childEnv() }, (e) => e ? rej(e) : res());
        return;
      }
      const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "ignore", file.fd], timeout: 20_000, env: childEnv() });
      child.once("error", rej);
      child.once("close", (code) => code === 0 ? res() : rej(new Error("Could not make a video thumbnail.")));
    });
    await sharp(jpg).webp({ quality: 78 }).toFile(out);
    return out;
  }
  return null;
}

// ── Mutations (library root only; sources are read-only) ──
const clean = (name: string) => basename(name).replace(/[\u0000-\u001f<>:"\\|?*]/g, "").trim() || "file";

function unique(dir: string, name: string) {
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  let n = 0, candidate = name;
  while (lstatSync(join(dir, candidate), { throwIfNoEntry: false })) candidate = `${stem}-${++n}${ext}`;
  return join(dir, candidate);
}

export function writableFolder(folder: string) {
  // a project path only resolves while its folder is reachable (projects.assetsDir), so that's its online check
  if (!folder.replace(/^\/+/, "").startsWith("~") && !online()) throw new Error("library is offline — the NAS share isn't mounted");
  const r = resolveAsset(folder);
  if (r.readOnly) throw new Error("source folders are read-only — move into a project instead");
  mkdirSync(r.abs, { recursive: true });
  return r;
}
// a move between the library and a project folder can cross filesystems (EXDEV): copy, then remove the original
function moveFile(from: string, to: string) {
  try { renameSync(from, to); } catch (e: any) {
    if (e?.code !== "EXDEV" || !statSync(from).isFile()) throw e;
    copyFileSync(from, to);
    if (statSync(to).size !== statSync(from).size) throw new Error("copy came out a different size — the original is untouched");
    unlinkSync(from);
  }
}

export async function upload(folder: string, name: string, body: IncomingMessage, beforeCommit?: () => void, maxBytes?: number) {
  const r = writableFolder(folder);
  const tmp = join(r.abs, `.upload-${randomUUID()}.part`);
  let received = 0;
  try {
    await new Promise<void>((res, rej) => {
      const out = createWriteStream(tmp, { flags: "wx" });
      body.on("data", (chunk: Buffer) => {
        received += chunk.length;
        if (maxBytes && received > maxBytes) {
          body.destroy();
          out.destroy();
          rej(Object.assign(new Error("that file is over 4 GB"), { code: 413 }));
        }
      });
      body.on("error", rej);
      out.on("error", rej);
      out.on("finish", res);
      body.pipe(out);
    });
    beforeCommit?.();
    const dest = unique(r.abs, clean(name));
    renameSync(tmp, dest);
    return { path: toPath({ base: r.base, abs: dest, prefix: r.prefix }), abs: dest, type: typeOf(dest), size: statSync(dest).size };
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

/** The line keeps its source until acknowledged. Hard links publish atomically; mounts without links use an exclusive copy. */
export type UploadCandidate = { path: string; dev?: string; ino?: string; mode?: "opening" | "copy" };
export type UploadJournal = {
  token: string;
  pending?: UploadCandidate;
  stage: (path: string) => void;
  reserve: (candidate: UploadCandidate) => void;
  commit: (value: { path: string; abs: string }) => void;
};
const linkRefused = new Set(["EPERM", "EACCES", "EXDEV", "EOPNOTSUPP", "ENOTSUP", "ENOSYS"]);
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;
const filingError = (code: string) => Object.assign(new Error("Could not save the phone file"), { code });
const sameFile = (stat: { dev: bigint; ino: bigint }, pending: UploadCandidate) =>
  stat.dev.toString() === pending.dev && stat.ino.toString() === pending.ino;

function uploadName(dir: string, name: string, n: number) {
  if (!n) return join(dir, name);
  const ext = extname(name), suffix = `-${n}${ext}`;
  let stem = name.slice(0, name.length - ext.length);
  while (stem && Buffer.byteLength(stem + suffix) > 255) stem = [...stem].slice(0, -1).join("");
  if (!stem) throw filingError("ENAMETOOLONG");
  return join(dir, stem + suffix);
}

export async function fileOwnerUpload(folder: string, name: string, source: FileHandle, bytes: number, signal: AbortSignal,
    checkSpace: (dir: string, bytes: number) => void, journal?: UploadJournal) {
  let target: Resolved;
  try { target = writableFolder(folder); }
  catch (error) {
    if (["ENOTDIR", "EEXIST"].includes(errno(error) ?? "")) throw new LibraryPathError("not a Library folder");
    throw error;
  }
  const temporary = join(target.abs, ".phone-upload-" + (journal?.token ?? randomUUID()));
  const publish = (abs: string) => {
    rmSync(temporary, { force: true });
    const result = { path: toPath({ base: target.base, abs, prefix: target.prefix }), abs };
    journal?.commit(result);
    return result;
  };
  // Copied handle to handle (copy-handle.ts): no stream ever owns a descriptor, and nothing past the `bytes` that were
  // measured when the source was opened is written, however the source grows meanwhile.
  const copy = async (dest: FileHandle) => {
    if (await copyHandle(source, dest, { limit: bytes, signal }) !== bytes) throw new Error("Owner upload changed while copying");
  };
  async function copyInto(abs: string, dest: FileHandle, pending?: UploadCandidate) {
    try {
      const info = await dest.stat({ bigint: true });
      if (!info.isFile() || (pending && (!sameFile(info, pending) || (pending.mode === "opening" && info.size !== 0n)))) return null;
      const identity = { path: abs, dev: info.dev.toString(), ino: info.ino.toString() };
      if (!pending) journal?.reserve({ ...identity, mode: "opening" });
      signal.throwIfAborted();
      journal?.reserve({ ...identity, mode: "copy" });
      if (!pending || info.size !== BigInt(bytes)) {
        await dest.truncate();
        await copy(dest);
        if ((await dest.stat()).size !== bytes) throw new Error("Owner upload changed while copying");
      }
      await dest.sync();
      return publish(abs);
    } finally { await dest.close(); }
  }
  try {
    if (journal?.pending && dirname(journal.pending.path) === target.abs) {
      const pending = journal.pending, saved = lstatSync(pending.path, { throwIfNoEntry: false, bigint: true });
      // Older opening receipts contain no inode. Treat their names as occupied and keep whatever is there.
      if (saved?.isFile() && sameFile(saved, pending)) {
        if (!pending.mode && saved.size === BigInt(bytes)) return publish(pending.path);
        if (pending.mode === "copy" || (pending.mode === "opening" && saved.size === 0n)) {
          const dest = await open(pending.path, constants.O_RDWR | constants.O_NOFOLLOW).catch((error) => {
            if (["ENOENT", "ELOOP"].includes(errno(error) ?? "")) return null;
            throw error;
          });
          if (dest) {
            const recovered = await copyInto(pending.path, dest, pending);
            if (recovered) return recovered;
          }
        }
      }
    }
    if (journal) rmSync(temporary, { force: true });
    journal?.stage(temporary);
    checkSpace(target.abs, bytes);
    const ready = await open(temporary, "wx", 0o600);
    try {
      await copy(ready);
      if ((await ready.stat()).size !== bytes) throw new Error("Owner upload changed while copying");
      await ready.sync();
    } finally { await ready.close(); }
    signal.throwIfAborted();
    const staged = journal ? await lstat(temporary, { bigint: true }) : null;
    const cleaned = clean(name);
    let useLink = true;
    for (let n = 0; n < 128; n++) {
      signal.throwIfAborted();
      const abs = uploadName(target.abs, cleaned, n);
      if (staged) journal!.reserve({ path: abs, dev: staged.dev.toString(), ino: staged.ino.toString() });
      if (useLink) {
        try { await link(temporary, abs); return publish(abs); }
        catch (error) {
          if (errno(error) === "EEXIST") continue;
          if (!linkRefused.has(errno(error) ?? "")) throw error;
          useLink = false;
          rmSync(temporary, { force: true }); // the exclusive copy reads the original, so it needs no second slot on the Library
        }
      }
      let dest: FileHandle;
      try { dest = await open(abs, "wx", 0o600); }
      catch (error) {
        if (errno(error) === "EEXIST") continue;
        throw error;
      }
      const copied = await copyInto(abs, dest);
      if (copied) return copied;
    }
    throw filingError("EFILECOLLISIONS");
  } finally { rmSync(temporary, { force: true }); }
}

export function move(from: string, toFolder: string) {
  const src = resolveAsset(from);
  if (src.abs === src.base) throw new Error("pick a file to move");
  const dir = writableFolder(toFolder);
  if (dir.abs === src.abs || dir.abs.startsWith(src.abs + sep)) throw new Error("can't move a folder into itself");
  const dest = unique(dir.abs, basename(src.abs));
  if (src.readOnly) copyFileSync(src.abs, dest); // importing from a source = copy
  else moveFile(src.abs, dest);
  moveSidecar(src.abs, dest, src.readOnly);
  const next = toPath({ base: dir.base, abs: dest, prefix: dir.prefix });
  const m = meta[from] ?? (src.agent ? { agent: src.agent } : null);
  if (m) { meta[next] = { agent: src.agent ?? undefined, ...m }; if (!src.readOnly) delete meta[from]; saveMeta(); }
  return next;
}

export function makeFolder(parent: string, name: string) {
  const r = writableFolder(parent);
  const dir = join(r.abs, clean(name));
  mkdirSync(dir, { recursive: true });
  return toPath({ base: r.base, abs: dir, prefix: r.prefix });
}

export function archive(p: string) {
  const r = resolveAsset(p);
  if (r.readOnly) throw new Error("source files are read-only");
  if (r.abs === r.base) throw new Error("pick a file or folder inside it to archive");
  if (!existsSync(r.abs)) throw new Error("that file is gone");
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  // a project's files stay in its own folder (Assets/.archive); everything else goes to the library's .archive
  const into = r.project ? join(r.base, ".archive") : ARCHIVE;
  mkdirSync(into, { recursive: true });
  const dest = unique(into, `${stamp}__${basename(r.abs)}`);
  moveFile(r.abs, dest);
  moveSidecar(r.abs, dest, false);
  delete meta[p];
  saveMeta();
}

export function reveal(p: string) {
  if (process.platform !== "darwin") throw new Error("reveal only works on the Mac");
  execFile("open", ["-R", resolveAsset(p).abs], { env: childEnv() });
}

// Used by Studio: copy a freshly generated file into the library with its prompt metadata.
export function addGenerated(srcAbs: string, folder: string, name: string, m: Meta) {
  const r = writableFolder(folder);
  const dest = unique(r.abs, clean(name));
  copyFileSync(srcAbs, dest);
  const path = toPath({ base: r.base, abs: dest, prefix: r.prefix });
  meta[path] = m;
  saveMeta();
  return path;
}

/** Same, for bytes made in memory (e.g. Studio → Voice audio): written under a fresh name, never over a file. */
export function addGeneratedBuffer(buf: Buffer, folder: string, name: string, m: Meta) {
  const r = writableFolder(folder);
  const dest = unique(r.abs, clean(name));
  writeFileSync(dest, buf, { flag: "wx" });
  const path = toPath({ base: r.base, abs: dest, prefix: r.prefix });
  meta[path] = m;
  saveMeta();
  return path;
}

export const folderOf = (p: string) => dirname(p);

/** Metadata for files the app wrote itself (a YouTube download's folder), merged into what's there. */
export function setMeta(p: string, m: Meta) {
  meta[p] = { ...meta[p], ...m };
  saveMeta();
}

// ── Capture: agent caches → Inbox/<Agent>/ ──────────────
// Hermes keeps an agent's generated images, and every photo the owner sends it (Discord etc.), in <home>/cache/images,
// and its gateway deletes anything there older than 24 h. So "watched" caches lose files; capture copies each new
// one into the library as it appears: images the agent made → Inbox/<Agent>/, photos the owner sent it (Hermes names
// those img_<hex>) → Inbox/<Agent>/From the owner/. The ledger remembers what was taken, so archiving or moving a
// capture never brings it back. Hermes' own files are only ever read. Names and provenance follow the NAS filing
// contract (the owner/AGENTS.md): YYYY-MM-DD_<slug>__<agent>.<ext> plus <file>.prov.yml, next to the OS's <file>.json.
export const SENT_DIR = `From ${config.instance.owner}`;
// what the owner wrote with a photo: Hermes tags it with their name ("[the owner] …")
const SAID = new RegExp(`\\[${config.instance.owner.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\s*([\\s\\S]+)$`);
const LEDGER_FILE = join(DATA, "library-captured.json");
const ledger: Record<string, string> = existsSync(LEDGER_FILE) ? JSON.parse(readFileSync(LEDGER_FILE, "utf8")) : {};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40).replace(/-$/, "");
const sha1 = (f: string) => createHash("sha1").update(readFileSync(f)).digest("hex");

export function capture() {
  if (!online()) return 0;
  let added = 0;
  for (const src of config.library.sources.filter((s) => s.capture && existsSync(s.path))) {
    let names: string[] = [];
    try { names = fresh(src, readdirSync(src.path)); } catch { continue; }
    if (!names.length) continue;
    const inbox = config.library.inboxes.find((i) => i.toLowerCase() === src.agent.toLowerCase()) ?? src.agent[0].toUpperCase() + src.agent.slice(1);
    const log = sessionLog(src.path);
    try {
      for (const n of names) {
        const abs = join(src.path, n);
        let st: import("node:fs").Stats;
        try { st = lstatSync(abs); } catch { continue; } // pruned mid-sweep
        if (!st.isFile()) continue; // a link in the cache (to anywhere) is never followed: only Hermes' own files are taken
        const sent = n.startsWith("img_");
        const dir = join(ROOT, "Inbox", inbox, ...(sent ? [SENT_DIR] : []));
        mkdirSync(dir, { recursive: true });
        // an agent that already saved this exact file into its inbox (AGENTS.md §6) doesn't get a second copy
        const hash = sha1(abs);
        const twin = readdirSync(dir).map((f) => join(dir, f)).find((f) => { try { return statSync(f).size === st.size && sha1(f) === hash; } catch { return false; } });
        let dest = twin;
        if (!dest) {
          const found = log ? lookup(log, abs, st.mtimeMs / 1000) : {};
          const by = sent ? (config.instance.stock ? "bruce" : slug(config.instance.owner) || "owner") : src.agent.toLowerCase();
          const stem = slug((sent ? found.caption : found.prompt) ?? "") || `${sent ? `sent-to-${src.agent}` : "image"}-${n.replace(/\.[^.]+$/, "").slice(-8)}`;
          dest = unique(dir, `${st.mtime.toISOString().slice(0, 10)}_${stem}__${by}${extname(n).toLowerCase()}`);
          copyFileSync(abs, dest);
          utimesSync(dest, st.atime, st.mtime);
          const m: Meta = { origin: sent ? "sent" : "generated", agent: by, to: sent ? src.agent : undefined, createdAt: st.mtime.toISOString(), source: abs, ...found };
          writeFileSync(`${dest}.json`, JSON.stringify(m, null, 1));
          writeFileSync(`${dest}.prov.yml`, [
            `source: ${sent ? `user:${by} (sent to agent:${src.agent}${found.via ? ` via ${found.via}` : ""})` : `agent:${src.agent}`}`,
            `tool: ${sent ? "hermes-gateway" : found.model ?? "hermes image_gen"}`,
            `created: ${st.mtime.toISOString()}`,
            `origin_ref: hermes-cache:${src.id}/${n}`,
            `sha256: ${createHash("sha256").update(readFileSync(abs)).digest("hex")}`,
            // photos the owner sends are often screenshots of accounts and bills; generated images are internal work
            `class: ${sent ? "pii" : "internal"}`,
            "",
          ].join("\n"));
          added++;
        }
        ledger[`${src.id}/${n}`] = toPath({ base: ROOT, abs: dest });
      }
    } finally { log?.close(); }
    writeFileSync(LEDGER_FILE, JSON.stringify(ledger, null, 1));
  }
  return added;
}

/** The Library's copy of a file capture took from an agent's cache (`abs`, by the path it had there): the copy's absolute
 *  path and the SHA-256 its provenance sidecar recorded for the cached file. Null when that file was never taken, its copy's
 *  Library path doesn't resolve any more, or the copy's sidecar (`<copy>.prov.yml`, written with it) isn't there, isn't a
 *  plain file, or doesn't name exactly this cache file as its origin (a copy moved and its name reused, a twin the agent
 *  saved itself). The sidecar is opened once, in the copy's real folder, with no link followed and without waiting on a
 *  pipe, and checked on what was opened: a plain file with one name, 4 KB at most (files.ts readSmallFile). A Crew step's
 *  picture that Hermes has since cleared falls back to it (server/step-pictures.ts), which checks the copy's bytes against
 *  that SHA-256 first, then the copy like any other file. */
export function capturedCopy(abs: string): { path: string; sha256: string } | null {
  const dir = dirname(resolve(abs)), name = basename(abs);
  for (const src of config.library.sources.filter((s) => s.capture)) {
    if (resolve(src.path) !== dir) continue;
    const rel = ledger[`${src.id}/${name}`];
    if (typeof rel !== "string" || !rel) continue;
    let path: string;
    try { path = resolveAsset(rel).abs; } catch { return null; }
    let prov: string | null;
    try { prov = readSmallFile(join(realpathSync(dirname(path)), `${basename(path)}.prov.yml`), 4096); } catch { return null; }
    if (prov === null) return null;
    const field = (k: string) => prov.split("\n").find((l) => l.startsWith(`${k}: `))?.slice(k.length + 2).trim();
    const sha256 = field("sha256");
    if (field("origin_ref") !== `hermes-cache:${src.id}/${name}` || !sha256 || !/^[0-9a-f]{64}$/.test(sha256)) return null;
    return { path, sha256 };
  }
  return null;
}

// The profile's Hermes session log (<home>/cache/images → <home>/state.db), opened read-only.
function sessionLog(cacheDir: string) {
  const f = resolve(cacheDir, "../../state.db");
  try { return existsSync(f) ? new DatabaseSync(f, { readOnly: true }) : null; } catch { return null; }
}

// What the session log says about a cached image: the prompt that generated it, or — for a photo the owner sent —
// the agent's description of it and what the owner wrote with it. messages.timestamp has no index (the log is GBs),
// so binary-search the rowid (which follows time) and scan only the hour around the file's mtime.
function lookup(db: DatabaseSync, abs: string, t: number): Partial<Meta> {
  try {
    const { lo, hi } = db.prepare("select min(id) lo, max(id) hi from messages").get() as { lo: number; hi: number };
    const at = db.prepare("select id, timestamp from messages where id >= ? order by id limit 1");
    const firstAt = (ts: number) => {
      let a = lo, b = hi;
      while (a < b) {
        const mid = Math.floor((a + b) / 2);
        const r = at.get(mid) as { id: number; timestamp: number } | undefined;
        if (r && r.timestamp < ts) a = r.id + 1; else b = mid;
      }
      return a;
    };
    const name = basename(abs);
    // A message sent with a picture is stored as "\0json:" + its parts' JSON: LIKE never looks past that NUL and Node 22
    // reads the TEXT value only up to it, so it's found with instr and read as bytes (as STORED_CONTENT_SQL in
    // server/chat-blocks.ts does), its words being its text parts.
    const rows = (db.prepare(
      `select m.role, cast(m.content as blob) as content, s.source from messages m left join sessions s on s.id = m.session_id where m.id between ? and ? and instr(m.content, ?) > 0 order by m.id limit 20`,
    ).all(firstAt(t - 900), firstAt(t + 3600), name) as { role: string; content: unknown; source: string | null }[])
      .map((r) => ({ ...r, content: storedWords(storedContent(r.content) ?? "") }));
    for (const r of rows) {
      if (r.role === "tool" && !name.startsWith("img_")) {
        try {
          const j = JSON.parse(r.content);
          if (j?.image === abs && j.prompt) return { prompt: String(j.prompt), model: j.model, via: r.source ?? undefined };
        } catch {}
      }
      if (r.role === "user" && name.startsWith("img_")) {
        const block = r.content.split("[The user sent an image~ Here's what I can see:\n").find((b) => b.includes(name));
        const end = block?.indexOf("]\n[If you need") ?? -1;
        const caption = end > 0 ? block!.slice(0, end).trim() : undefined;
        const note = r.content.match(SAID)?.[1].trim().slice(0, 600);
        return { caption: caption || undefined, note: note || undefined, via: r.source ?? undefined };
      }
    }
  } catch {}
  return {};
}

/** Is there anything new to take, or a folder of the Library's own to make: all that's asked of the share each minute, on
 *  nobody's time. The taking itself (capture) only follows when there is. */
const fresh = (src: { id: string; path: string }, names: string[]) => names.filter((n) => !n.startsWith(".") && typeOf(n) === "image" && !ledger[`${src.id}/${n}`]);
async function sweep() {
  if (hung(ROOT)) return "the Library's folder isn't answering";
  if (await there(ROOT)) for (const d of OWN_DIRS) { if (!(await there(d))) await mkdir(d, { recursive: true }); }
  else { ensureDirs(); return "the Library's folder isn't there"; }
  let any = false;
  for (const s of config.library.sources) if (s.capture && fresh(s, await readdir(s.path).catch(() => [] as string[])).length) any = true;
  if (!any) return "nothing new";
  const n = capture();
  if (n) console.log(`library: captured ${n} new file${n > 1 ? "s" : ""} from agent caches`);
  return n ? `${n} new file${n > 1 ? "s" : ""} captured` : "nothing new";
}
every("library-capture", "Library capture", 60_000, sweep, { first: 0, what: "Copies new images from each agent's Hermes cache into Library → Inbox/<Agent>/", on: () => features.on("library") });

// ── Office (server/office.ts): where a document is in the library, and why it can't be written there (null = it can).
// Same rules as every other write here: watched sources are read-only, nothing is made while the NAS is unmounted, and
// dot-folders (.archive) are left alone. `mkdir`: a missing folder inside the library may be made on the first save.
export const officePath = (p: string) => officeFacts(resolveAsset(p));
export function officeFacts(r: Resolved) {
  const hidden = relative(r.base, r.abs).split(sep).some((x) => x.startsWith("."));
  const why = r.readOnly ? "Watched folders are read-only: save a copy into the Library or a project instead."
    : !r.project && !online() ? "The library is offline: the NAS share isn't mounted."
    : hidden ? "Hidden folders aren't written to." : null;
  const label = r.project ? `${projects.get(r.project).name} → Assets` : r.prefix ? config.library.sources.find((s) => `@${s.id}` === r.prefix)?.name ?? "Watched folder" : "Library";
  return { abs: r.abs, base: r.base, rel: toPath({ base: r.base, abs: r.abs, prefix: r.prefix }), label, why, mkdir: true };
}
