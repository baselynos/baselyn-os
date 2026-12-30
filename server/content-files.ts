// Content workspace — the filesystem side. Video projects live in folders under approved roots (config.content.roots),
// following the YouTube Studio layout already on the NAS (…/channels/<channel>/projects/[N] Title/):
//   00-admin/ asset-manifest.csv, production-brief.md   01-script/script.md (the one canonical script)
//   02-creative/  03-audio/  04-images/  05-video-clips/  06-edit/  07-exports/  08-thumbnail/
// Rules: never leave the root (no "..", no absolute paths, no symlink escapes), never recreate an offline root,
// never overwrite a file, and write the script atomically with a check that nobody changed it underneath us.
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync, closeSync, createReadStream, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync,
  realpathSync, renameSync, statfsSync, statSync, unlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { crc32 } from "node:zlib";
import { config } from "./config.ts";
import { typeOf } from "./library.ts";
import { hung } from "./share-fs.ts";

export type Root = (typeof config.content.roots)[number];

export class ContentError extends Error {
  code: number;
  extra?: Record<string, unknown>;
  constructor(code: number, message: string, extra?: Record<string, unknown>) { super(message); this.code = code; this.extra = extra; }
}

export const roots = () => config.content.roots;
export function root(id: string): Root {
  const r = roots().find((x) => x.id === id);
  if (!r) throw new ContentError(400, `"${id}" isn't an approved content root`);
  return r;
}
// A NAS root that isn't mounted is offline. Never create it (or its parents) on local disk.
export const mounted = (r: Root) => { try { return !hung(r.path) && statSync(r.path).isDirectory(); } catch { return false; } };
function online(r: Root) {
  if (!mounted(r)) throw new ContentError(503, `${r.name} is offline — ${r.path} isn't mounted. Nothing was written.`);
}

// A relative path with no way out: forward slashes, no "..", no NUL, no leading slash.
export function safeRel(rel: unknown) {
  if (typeof rel !== "string") throw new ContentError(400, "path must be text");
  if (rel.includes("\0")) throw new ContentError(400, "unsafe path");
  const parts = rel.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
  if (parts.some((p) => p === "..")) throw new ContentError(400, "unsafe path (..)");
  return parts.join("/");
}

/** Absolute path for `rel` inside root `rootId`, or a thrown error if it would land anywhere else. */
export function inRoot(rootId: string, rel: string) {
  return inRootOf(root(rootId), rel);
}
/** inRoot for a root that isn't in the config: an Instagram account kept in a project's folder (server/instagram.ts). */
export function inRootOf(r: Root, rel: string) {
  online(r);
  const clean = safeRel(rel);
  const abs = resolve(r.path, clean);
  if (abs !== r.path && !abs.startsWith(r.path + sep)) throw new ContentError(400, "path escapes the content root");
  // symlinks: the deepest part that exists must really be inside the real root
  let probe = abs;
  while (!existsSync(probe) && probe !== r.path) probe = dirname(probe);
  const real = realpathSync(probe), realRoot = realpathSync(r.path);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new ContentError(400, "path escapes the content root (symlink)");
  return { abs, rel: clean, root: r };
}

export type FolderRef = { rootId: string; folder: string };

// A project folder is exactly one directory directly under its root.
export function checkFolderName(folder: string) {
  const f = safeRel(folder);
  if (!f || f.includes("/")) throw new ContentError(400, "a project folder must be a single folder directly under the root");
  if (f.startsWith(".") || f.startsWith("_")) throw new ContentError(400, "that folder is reserved");
  return f;
}
export function inProject(ref: FolderRef, rel = "") {
  const folder = checkFolderName(ref.folder);
  const clean = safeRel(rel);
  return inRoot(ref.rootId, clean ? `${folder}/${clean}` : folder);
}

// ── Layout ──────────────────────────────────────────────
export const LAYOUT = [
  "00-admin", "01-script", "02-creative", "03-audio/raw", "03-audio/processed", "04-images/raw", "04-images/selected",
  "05-video-clips/raw", "05-video-clips/selected", "06-edit", "07-exports/preview", "07-exports/final",
  "08-thumbnail/concepts", "08-thumbnail/final",
];
export const SCRIPT_REL = "01-script/script.md";
export const MANIFEST_REL = "00-admin/asset-manifest.csv";

// Where each kind of upload goes inside the project folder. The owner picks; the UI guesses from the file type.
export const DESTS: { id: string; label: string; dir: string }[] = [
  { id: "a-roll", label: "A-roll (camera)", dir: "05-video-clips/raw/a-roll" },
  { id: "b-roll", label: "B-roll", dir: "05-video-clips/raw/b-roll" },
  { id: "screen", label: "Screen recording", dir: "05-video-clips/raw/screen" },
  { id: "video", label: "Video — unsorted", dir: "05-video-clips/raw" },
  { id: "audio", label: "Audio / voice", dir: "03-audio/raw" },
  { id: "voice", label: "Talk it out (voice takes)", dir: "03-audio/raw/talk-it-out" },
  { id: "image", label: "Images / screenshots", dir: "04-images/raw" },
  { id: "graphic", label: "Graphics / cutouts", dir: "02-creative/graphics" },
  { id: "slides", label: "Slides", dir: "02-creative/slides" },
  { id: "thumbnail", label: "Thumbnail", dir: "08-thumbnail/concepts" },
  { id: "edit", label: "Edit files (Resolve etc.)", dir: "06-edit" },
  { id: "rough-cut", label: "Rough cut (for review)", dir: "07-exports/preview" },
  { id: "final", label: "Final export", dir: "07-exports/final" },
  { id: "admin", label: "Admin / documents", dir: "00-admin" },
];
export const destDir = (id: string) => DESTS.find((d) => d.id === id)?.dir ?? null;

// Filenames on the NAS stay under 60 characters (the owner/AGENTS.md); strip what Finder/SMB can't hold.
const cleanName = (name: string) => basename(String(name)).replace(/[\u0000-\u001f<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim();
export function fileName(name: string) {
  const c = cleanName(name) || "file";
  if (c.startsWith(".")) return "_" + c.slice(1);
  return c;
}

function nextNumber(dir: string) {
  let max = 0;
  for (const n of readdirSync(dir)) {
    const m = n.match(/^\[(\d+)\]/);
    if (m) max = Math.max(max, parseInt(m[1]));
  }
  return max + 1;
}

export function listRootFolders(rootId: string) {
  const r = root(rootId);
  if (!mounted(r)) return { mounted: false, folders: [] as { name: string; mtime: string; hasScript: boolean }[] };
  const folders = readdirSync(r.path, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("_"))
    .map((e) => {
      const abs = join(r.path, e.name);
      return { name: e.name, mtime: statSync(abs).mtime.toISOString(), hasScript: existsSync(join(abs, SCRIPT_REL)) };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  return { mounted: true, folders };
}

/** Creates `[N] Title/` with the standard layout and starter files. Never touches an existing folder. */
export function createProjectFolder(rootId: string, title: string, info: { code: string; id: string; brief?: string }) {
  const r = root(rootId);
  online(r);
  const base = cleanName(title).replace(/^\[\d+\]\s*/, "") || "Untitled";
  let n = nextNumber(r.path);
  for (let tries = 0; tries < 20; tries++, n++) {
    const prefix = `[${n}] `;
    const folder = (prefix + base).slice(0, 60).trim();
    const abs = join(r.path, folder);
    try { mkdirSync(abs); } catch (e: any) { if (e.code === "EEXIST") continue; throw e; }
    for (const d of LAYOUT) mkdirSync(join(abs, d), { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const put = (rel: string, text: string) => writeFileSync(join(abs, rel), text, { flag: "wx" });
    put("README.md", [
      `# ${base}`, "",
      `${config.instance.product} project ${info.code} (id \`${info.id}\`), created ${day}.`,
      "The OS keeps the working record (status, script comments, needs, editor links) in its database; this folder holds the files.", "",
      "- Script (the one canonical copy): `01-script/script.md`",
      "- Asset manifest: `00-admin/asset-manifest.csv` (the OS adds a row for every upload)",
      ...DESTS.filter((d) => ["a-roll", "b-roll", "screen", "audio", "image", "thumbnail", "rough-cut", "final"].includes(d.id)).map((d) => `- ${d.label}: \`${d.dir}/\``),
      "",
    ].join("\n"));
    put("00-admin/production-brief.md", `# Production Brief — ${base}\n\n${info.brief?.trim() ? info.brief.trim() + "\n" : "## Video promise\n\n## Story beats\n"}`);
    put(SCRIPT_REL, `# Script — ${base}\n\n`);
    put(MANIFEST_REL, "path,status,source\n");
    return folder;
  }
  throw new ContentError(409, "couldn't find a free project number");
}

// ── Script ─────────────────────────────────────────────
export const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const MAX_SCRIPT = 2_000_000;

export function readScript(ref: FolderRef) {
  const { abs } = inProject(ref, SCRIPT_REL);
  if (!existsSync(abs)) return { text: "", sha: sha256(""), exists: false, mtime: null as string | null };
  const buf = readFileSync(abs);
  if (buf.length > MAX_SCRIPT) throw new ContentError(413, "script.md is over 2 MB — too big to edit here");
  return { text: buf.toString("utf8"), sha: sha256(buf), exists: true, mtime: statSync(abs).mtime.toISOString() };
}

/** Writes script.md if it still matches `baseSha` (what the editor started from). Returns the text it replaced. */
export function writeScript(ref: FolderRef, text: string, baseSha: string | null, force = false) {
  if (typeof text !== "string") throw new ContentError(400, "script must be text");
  if (Buffer.byteLength(text) > MAX_SCRIPT) throw new ContentError(413, "script is over 2 MB");
  const { abs } = inProject(ref, SCRIPT_REL);
  const cur = existsSync(abs) ? readFileSync(abs) : null;
  const curSha = sha256(cur ?? "");
  if (!force && baseSha && baseSha !== curSha) {
    throw new ContentError(409, "script.md changed on disk since you opened it", { current: cur?.toString("utf8") ?? "", sha: curSha });
  }
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = join(dirname(abs), `.script.md.${randomUUID().slice(0, 8)}.tmp`);
  writeFileSync(tmp, text, { flag: "wx" });
  renameSync(tmp, abs);
  return { sha: sha256(text), previous: cur?.toString("utf8") ?? null, previousSha: cur ? curSha : null };
}

// ── Listing ────────────────────────────────────────────
export type Entry = { rel: string; name: string; dir: boolean; size: number; mtime: string; type: string };
export function listProject(ref: FolderRef, maxDepth = 5, limit = 3000) {
  const top = inProject(ref);
  const out: Entry[] = [];
  const walk = (abs: string, rel: string, depth: number) => {
    let entries: import("node:fs").Dirent[] = [];
    try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
      if (e.name.startsWith(".") || out.length >= limit) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const full = join(abs, e.name);
      let st: import("node:fs").Stats;
      try { st = statSync(full); } catch { continue; }
      out.push({ rel: r, name: e.name, dir: e.isDirectory(), size: e.isDirectory() ? 0 : st.size, mtime: st.mtime.toISOString(), type: e.isDirectory() ? "dir" : typeOf(e.name) });
      if (e.isDirectory() && depth < maxDepth) walk(full, r, depth + 1);
    }
  };
  walk(top.abs, "", 0);
  return out;
}

// ── Manifest ───────────────────────────────────────────
const csv = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export function appendManifest(ref: FolderRef, row: { path: string; status: string; source: string }) {
  const { abs } = inProject(ref, MANIFEST_REL);
  mkdirSync(dirname(abs), { recursive: true });
  if (!existsSync(abs)) writeFileSync(abs, "path,status,source\n", { flag: "wx" });
  const cur = readFileSync(abs, "utf8");
  appendFileSync(abs, (cur.endsWith("\n") || !cur ? "" : "\n") + [row.path, row.status, row.source].map(csv).join(",") + "\n");
}

/** The manifest has a row for this file. */
export function inManifest(ref: FolderRef, path: string) {
  try { return readFileSync(inProject(ref, MANIFEST_REL).abs, "utf8").split("\n").some((line) => line.startsWith(`${csv(path)},`)); } catch { return false; }
}

// ── Uploads: chunks into a hidden .part next to the destination, verified, then renamed into place ──
export const CHUNK_MAX = 16 * 1024 * 1024;
const reserved = new Set<string>(); // names claimed by uploads finishing right now (no two land on one name)

export function uploadDir(ref: FolderRef, dir: string) {
  const d = inProject(ref, dir);
  mkdirSync(d.abs, { recursive: true });
  return d;
}
export function freeBytes(abs: string) {
  try { const s = statfsSync(abs); return Number(s.bavail) * Number(s.bsize); } catch { return Infinity; }
}
export function startPart(ref: FolderRef, dir: string, id: string, size: number) {
  const d = uploadDir(ref, dir);
  const free = freeBytes(d.abs);
  if (free < size + 256 * 1024 * 1024) {
    throw new ContentError(507, `not enough space on ${d.root.name}: ${(size / 1e9).toFixed(2)} GB needed, ${(free / 1e9).toFixed(2)} GB free`);
  }
  const part = `${d.rel}/.bwos-upload-${id}.part`;
  closeSync(openSync(inRoot(ref.rootId, part).abs, "wx"));
  return part;
}
export function partSize(rootId: string, part: string) {
  try { return statSync(inRoot(rootId, part).abs).size; } catch { return -1; }
}
export function writeChunk(rootId: string, part: string, offset: number, buf: Buffer) {
  const fd = openSync(inRoot(rootId, part).abs, "r+");
  try {
    let done = 0;
    while (done < buf.length) done += writeSync(fd, buf, done, buf.length - done, offset + done);
  } finally { closeSync(fd); }
}
export async function fileSha256(abs: string) {
  return (await fileDigest(abs)).sha256;
}
// One read of the file: SHA-256 (identity, duplicate checks) and CRC-32 (what a ZIP needs up front).
export async function fileDigest(abs: string) {
  const h = createHash("sha256");
  let crc = 0;
  for await (const c of createReadStream(abs, { highWaterMark: 4 << 20 })) { h.update(c as Buffer); crc = crc32(c as Buffer, crc); }
  return { sha256: h.digest("hex"), crc32: crc >>> 0 };
}
export function discardPart(rootId: string, part: string) {
  if (!/\/\.bwos-upload-[\w-]+\.part$/.test("/" + part)) throw new ContentError(400, "not an upload part");
  try { unlinkSync(inRoot(rootId, part).abs); } catch {}
}

/** Moves a verified .part to its final name in the same folder. Never overwrites: "clip.mov" → "clip-1.mov". `picked` is
 *  told the name it is about to get, before it shows there. */
export function finishPart(rootId: string, part: string, dirRel: string, name: string, picked?: (rel: string) => void) {
  const partAbs = inRoot(rootId, part).abs;
  const fd = openSync(partAbs, "r+");
  let size: number;
  try { fsyncSync(fd); size = fstatSync(fd).size; } finally { closeSync(fd); }
  const dir = inRoot(rootId, dirRel);
  const want = fileName(name);
  const ext = extname(want), stem = want.slice(0, want.length - ext.length);
  let candidate = want;
  for (let n = 1; existsSync(join(dir.abs, candidate)) || reserved.has(join(dir.abs, candidate)); n++) candidate = `${stem}-${n}${ext}`;
  const dest = join(dir.abs, candidate);
  reserved.add(dest);
  try { picked?.(`${dir.rel}/${candidate}`); renameSync(partAbs, dest); } finally { reserved.delete(dest); }
  // (whoever sent it lets go of its own copy on our word, so the file is counted again under its own name)
  const landed = statSync(dest).size;
  if (landed !== size) throw new Error(`after moving into place the file is ${landed} bytes, expected ${size}`);
  return { abs: dest, rel: `${dir.rel}/${candidate}` };
}

// Where an identically named file already sits (for duplicate checks before and after upload).
export function existing(rootId: string, dirRel: string, name: string) {
  try {
    const f = inRoot(rootId, `${safeRel(dirRel)}/${fileName(name)}`);
    const st = statSync(f.abs);
    return st.isFile() ? { abs: f.abs, rel: f.rel, size: st.size } : null;
  } catch { return null; }
}

export const statRel = (rootId: string, rel: string) => {
  try { const f = inRoot(rootId, rel); const st = statSync(f.abs); return st.isFile() ? { abs: f.abs, size: st.size, mtime: st.mtime } : null; } catch { return null; }
};
