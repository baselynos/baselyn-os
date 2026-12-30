// Family → Kitchen's product pictures (round four, docs/FAMILY-KITCHEN.md "Round four"). The picture Open Food Facts keeps of a product, by barcode,
// so the card after a scan, the waiting pile and the house rows show what was scanned.
// - Fetched only on the owner's OS, only while the owner's lookup switch is on, through server/kitchen-lookup.ts (the
//   same door, limits and quiet as the name); a family copy gets them from the owner's OS over the family sync
//   (receive(), below) and never calls out.
// - What's kept: a fresh copy made here from the bytes that came, never those bytes: they must be a JPEG, PNG or WebP by
//   their own first bytes (whatever the answer said they were), are decoded with a pixel limit, turned the right way up,
//   made at most SIDE pixels on their longer side, and written as WebP with no metadata (no camera, place or profile
//   data survives). One a picture, by barcode: data/kitchen-pics/<barcode>.webp (folder 700, files 600, written whole).
// - Bounded: PIC_BYTES a picture, TOTAL_BYTES and MAX_PICS in all (the oldest go first past them). A barcode the house
//   no longer remembers, has waiting or has a thing of loses its picture (keepOnly(), after a day's grace for one just
//   looked up on the screen and not added yet).
// - Served by barcode only through index(): the files this folder holds, by their own names as read from the folder.
//   A request's barcode is a key into that list, never part of a path.
// - Fix pass 1 (the round-four review): the picture kept is a SIDE square, the product whole on a soft light square
//   (N5; pictures kept before are made square once, squareOld). Only plain files are pictures: the folder is listed
//   without following links, a picture is opened without following one, and a write goes to a temp file made fresh
//   (never one that was there) that's renamed into place; temp files left by a write that stopped are cleared at the
//   start (Astra M3, L10). The list is kept up to date from what this OS writes and removes, never by reading every
//   picture again; a batch from the owner's OS is taken one at a time, checked whole (its size against what the owner's
//   OS sends at most, every picture decoded, each one the version its list says) before anything is written, and
//   written only while the kitchen it came for is still shared (Sol M5, Astra M4, M5, M6, L11). Only removals that
//   worked are counted (L10). Barcodes asked about with no picture wait a month; a picture that didn't come or wasn't
//   one waits an hour (Sol M4, Astra L13). A browser asks again every time before it shows one (Astra L9).
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, unlinkSync, utimesSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import sharp from "sharp";
import { DATA } from "./config.ts";
import type { KitchenView } from "../src/lib/kitchen.ts";

const TESTING = process.env.NODE_ENV === "test";
export const SIDE = 320; // pixels, the square's side
const BACKGROUND = "#f4f3ef"; // the soft light square a product lies on (N5)
export const PIC_BYTES = 200_000; // a picture as kept, at most
const TOTAL_BYTES = 60_000_000;
// the barcodes the house remembers (3,000) and the ones waiting, with room (a test may set fewer)
export const MAX_PICS = (TESTING && Number(process.env.BWOS_KITCHEN_PICS_MAX)) || 3600;
/** What the owner's OS sends a copy in one pass at most (server/family-sync.ts), and so what a copy takes. */
export const PASS_BYTES = 1_500_000, PASS_PICS = 40;
const GRACE_MS = 86_400_000;
/** How long a barcode isn't asked about again: none listed, a month; one that didn't come or wasn't a picture, an hour. */
export const NONE_MS = 30 * 86_400_000, RETRY_MS = 3_600_000;
const NAME = /^(\d{8,14})\.webp$/;
const CODE = /^\d{8,14}$/;
const V = /^[a-f0-9]{12}$/;
// sharp's own time limit, a picture (both OSes)
const SHARP_SECONDS = 4;

type Entry = { file: string; v: string; size: number; at: number };
/** One folder of pictures by barcode, kept by the rules above: the photos (`PHOTOS`, what everything here works on
 *  unless told otherwise) and the same ones cut out of their background (server/kitchen-cuts.ts). `made` says whether
 *  bytes are a picture as this OS makes them for that folder; `kept` hears about each one written or let go. */
export type Box = { dir: string; made: (b: Buffer) => Promise<boolean>; kept?: (code: string, v: string | null) => void; cache: { mtime: number; map: Map<string, Entry> } | null; swept: boolean; batches: Promise<unknown> };
export const boxOf = (name: string, made: Box["made"], kept?: Box["kept"]): Box => ({ dir: join(DATA, name), made, ...(kept ? { kept } : {}), cache: null, swept: false, batches: Promise.resolve() });
const PHOTOS = boxOf("kitchen-pics", (b) => made(b));
function folder(box: Box) {
  mkdirSync(box.dir, { recursive: true, mode: 0o700 });
  if (!box.swept) { box.swept = true; sweep(box); }
  return box.dir;
}
/** Temp files a write that stopped part-way left (this file's own, by their names), cleared once at the start. */
function sweep({ dir }: Box) {
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) if (n.endsWith(".tmp")) { try { unlinkSync(join(dir, n)); } catch { /* next start */ } }
}
/** The folder's own modified time, when it's a real folder (never a link to one). */
function dirTime({ dir }: Box): number | null {
  try { const st = lstatSync(dir); return st.isDirectory() ? st.mtimeMs : null; } catch { return null; }
}
/** A picture's bytes: a plain file, opened without following a link, at most PIC_BYTES. */
function readPic(file: string): Buffer | null {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > PIC_BYTES) return null;
    const b = Buffer.alloc(st.size);
    let off = 0;
    while (off < b.length) { const n = readSync(fd, b, off, b.length - off, off); if (!n) break; off += n; }
    return off === b.length ? b : null;
  } catch { return null; } finally { closeSync(fd); }
}
/** The pictures this OS keeps, by barcode, from the folder's own list: plain files only. Read again only when the folder
 *  changed under this OS, and then a picture whose file is the same as before isn't read again. */
export function index(box: Box = PHOTOS): Map<string, Entry> {
  const mtime = dirTime(box);
  if (mtime === null) return new Map();
  if (box.cache && box.cache.mtime === mtime) return box.cache.map;
  if (!box.swept) { box.swept = true; sweep(box); }
  const old = box.cache?.map ?? new Map<string, Entry>(), map = new Map<string, Entry>();
  let names: string[] = [];
  try { names = readdirSync(box.dir); } catch { /* none */ }
  for (const n of names) {
    const m = NAME.exec(n);
    if (!m) continue;
    const file = join(box.dir, n);
    try {
      const st = lstatSync(file);
      if (!st.isFile() || st.size > PIC_BYTES) continue;
      const was = old.get(m[1]);
      if (was && was.size === st.size && was.at === st.mtimeMs) { map.set(m[1], was); continue; }
      const b = readPic(file);
      if (b) map.set(m[1], { file, v: versionOf(b), size: b.length, at: st.mtimeMs });
    } catch { /* gone meanwhile */ }
  }
  box.cache = { mtime: dirTime(box) ?? mtime, map };
  return map;
}
/** After this OS wrote or removed a picture: the list as it is now, without reading the folder again. */
function noted(box: Box) { const t = dirTime(box); if (box.cache && t !== null) box.cache.mtime = t; }
export const versionOf = (b: Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 12);
/** Each of these barcodes that has a picture here, with its version (what the screen and the phone ask for it by). */
export function versions(codes: Iterable<string>, box: Box = PHOTOS): Record<string, string> {
  const map = index(box), out: Record<string, string> = {};
  for (const c of codes) { const e = map.get(c); if (e) out[c] = e.v; }
  return out;
}
/** A barcode's picture, by the folder's list (null when there's none). */
export function read(code: string, box: Box = PHOTOS): { bytes: Buffer; v: string } | null {
  const e = index(box).get(String(code));
  if (!e) return null;
  const bytes = readPic(e.file);
  if (!bytes) return null;
  // (its version from its own bytes: a file changed in place since the list was read is never sent as the old one)
  const v = versionOf(bytes);
  if (v !== e.v) { e.v = v; e.size = bytes.length; }
  return { bytes, v };
}
/** The barcodes on the page: the house's, the scans waiting, and `extra`. */
export function codesOn(v: Pick<KitchenView, "house" | "unnamed">, extra: string[] = []): Set<string> {
  const codes = new Set<string>(extra);
  for (const h of v.house) if (h.code && !h.gone) codes.add(h.code);
  for (const u of v.unnamed) codes.add(u.code);
  return codes;
}
/** The page with the pictures this OS keeps for the barcodes on it (the house, the scans waiting) and `extra` (a scan's
 *  own, not on the page yet): barcode → version. None: the page as it was, so nothing is drawn. */
export function withPics(v: KitchenView, extra: string[] = []): KitchenView {
  const got = versions(codesOn(v, extra));
  return Object.keys(got).length ? { ...v, pics: got } : v;
}
/** No picture (a family copy with no kitchen shared, or none for this barcode). */
export function none(res: ServerResponse) { res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "No picture.", kitchen: true })); }
/** A product picture by barcode, from the pictures this OS keeps (the owner's OS and a family copy alike). The browser
 *  keeps it only to ask again: every showing is checked with the OS first (a signed-out browser is turned away, never
 *  told its copy is still good), and an unchanged one comes back as "not changed" (A-L9). */
export function send(res: ServerResponse, code: string, req?: IncomingMessage, box: Box = PHOTOS) {
  const p = read(String(code ?? ""), box);
  if (!p) return none(res);
  const tag = `"${p.v}"`, head = { "cache-control": "private, no-cache", "x-content-type-options": "nosniff", etag: tag };
  if (req && String(req.headers["if-none-match"] ?? "").split(",").some((t) => t.trim() === tag)) { res.writeHead(304, head); res.end(); return; }
  res.writeHead(200, { ...head, "content-type": "image/webp", "content-length": p.bytes.length });
  res.end(p.bytes);
}
/** What a picture is, by its own first bytes: jpeg, png, webp, or null. */
export function kindOf(b: Buffer): "jpeg" | "png" | "webp" | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}
/** A fresh, small, metadata-free WebP made from a picture's bytes, or null when they aren't a picture this OS takes:
 *  the product turned the right way up, made to fit inside the square without being made bigger, and placed whole in
 *  the middle of a SIDE square of the soft light colour (N5: no black bars, no cut-off tops; a clear background lies on
 *  the square). Each step has sharp's own time limit. */
export async function remake(raw: Buffer): Promise<Buffer | null> {
  if (raw.length > 2_000_000 || !kindOf(raw)) return null;
  try {
    const fitted = await sharp(raw, { limitInputPixels: 40_000_000, animated: false, failOn: "error" }).timeout({ seconds: SHARP_SECONDS })
      .rotate().resize({ width: SIDE, height: SIDE, fit: "inside", withoutEnlargement: true }).png().toBuffer();
    const out = await sharp({ create: { width: SIDE, height: SIDE, channels: 3, background: BACKGROUND } }).timeout({ seconds: SHARP_SECONDS })
      .composite([{ input: fitted, gravity: "center" }]).webp({ quality: 74 }).toBuffer();
    return out.length && out.length <= PIC_BYTES ? out : null;
  } catch { return null; }
}
/** Is this a picture as remake() makes it: a whole WebP by its bytes (nothing after its end), at most PIC_BYTES and
 *  SIDE pixels a side, with no metadata in it, whose pixels decode within a pixel and time budget (a family copy keeps
 *  the owner's bytes only when this says so: A-M4). */
export async function made(b: Buffer): Promise<boolean> {
  if (b.length > PIC_BYTES || kindOf(b) !== "webp" || b.readUInt32LE(4) + 8 !== b.length) return false;
  try {
    const m = await sharp(b, { limitInputPixels: SIDE * SIDE, failOn: "error" }).metadata();
    if (!(m.format === "webp" && !!m.width && !!m.height && m.width <= SIDE && m.height <= SIDE && !m.exif && !m.icc && !m.xmp && !(m.pages && m.pages > 1))) return false;
    const px = await sharp(b, { limitInputPixels: SIDE * SIDE, failOn: "error" }).timeout({ seconds: SHARP_SECONDS }).raw().toBuffer({ resolveWithObject: true });
    return px.info.width === m.width && px.info.height === m.height;
  } catch { return false; }
}
/** Written whole: to a temp file made fresh (never one that was there, never through a link), then renamed into place;
 *  a temp file is cleared when the write fails. */
function writeWhole(file: string, data: Buffer | string) {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(tmp, "wx", 0o600);
    const b = typeof data === "string" ? Buffer.from(data) : data;
    let off = 0;
    while (off < b.length) off += writeSync(fd, b, off, b.length - off);
    closeSync(fd); fd = null;
    renameSync(tmp, file);
  } catch (e) {
    if (fd !== null) { try { closeSync(fd); } catch { /* closed */ } }
    try { unlinkSync(tmp); } catch { /* not made */ }
    throw e;
  }
}
/** Keep a product's picture for a barcode (the owner's OS, from Open Food Facts): remade here first. True when kept;
 *  false when the bytes weren't a picture this OS takes; null when `still` says no once it's made (the lookup switch
 *  went off, or off and on, while it was being made: nothing written, Sol M3 / Astra L8). */
export async function store(code: string, raw: Buffer, still: () => boolean = () => true): Promise<boolean | null> {
  if (!CODE.test(code)) return false;
  const pic = await remake(raw);
  if (!pic) return false;
  // (checked again right before the write, with nothing awaited between)
  if (!still()) return null;
  keep(code, pic);
  return true;
}
/** Keep one picture made here: written, no longer asked about, and the folder inside its limits. */
export function keep(code: string, pic: Buffer, box: Box = PHOTOS) {
  put(box, code, pic);
  forgetTried(box, [code]);
  trim(box);
}
/** Write one picture and note it in the list. */
function put(box: Box, code: string, pic: Buffer, at?: number) {
  index(box);
  const file = join(folder(box), `${code}.webp`);
  writeWhole(file, pic);
  if (at !== undefined) { try { utimesSync(file, at / 1000, at / 1000); } catch { /* now, then */ } }
  let when = at ?? Date.now();
  try { when = lstatSync(file).mtimeMs; } catch { /* as written */ }
  const v = versionOf(pic);
  if (box.cache) box.cache.map.set(code, { file, v, size: pic.length, at: when });
  noted(box);
  box.kept?.(code, v);
}
/** Remove one picture; true only when it really went (A-L10). */
export function remove(code: string, box: Box = PHOTOS): boolean {
  const e = index(box).get(code);
  if (!e) return false;
  try { unlinkSync(e.file); } catch (err) { if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") return false; }
  box.cache?.map.delete(code);
  noted(box);
  box.kept?.(code, null);
  return true;
}
/** The oldest go first past the totals; one that can't be removed stays, and the next oldest goes instead. */
function trim(box: Box) {
  const all = [...index(box).entries()].sort((a, b) => a[1].at - b[1].at);
  let total = all.reduce((n, [, e]) => n + e.size, 0), count = all.length;
  for (const [code, e] of all) {
    if (total <= TOTAL_BYTES && count <= MAX_PICS) break;
    if (remove(code, box)) { total -= e.size; count--; }
  }
  if (total > TOTAL_BYTES || count > MAX_PICS) console.error("kitchen: some product pictures couldn't be removed; the folder is over its limit");
}
/** Let go of every picture of a barcode not in `keep` (the owner's OS: what the house remembers, has waiting or has a
 *  thing of; past a day's grace for one just fetched), and of what was tried for one no longer kept. */
export function keepOnly(keep: Set<string>, now = Date.now(), box: Box = PHOTOS) {
  let gone = 0;
  for (const [code, e] of [...index(box)]) {
    if (keep.has(code) || now - e.at < GRACE_MS) continue;
    if (remove(code, box)) gone++;
  }
  const t = tried(box);
  const kept = Object.fromEntries(Object.entries(t).filter(([c]) => keep.has(c)));
  if (Object.keys(kept).length !== Object.keys(t).length) saveTried(box, kept);
  return gone;
}
/** Pictures kept before fix pass 1 made square, once (the owner's OS, at its start): each one that isn't a SIDE square
 *  is remade from its own bytes, keeping its age; it gets a new version, so a family copy is sent the new one. */
export async function squareOld(): Promise<number> {
  let done = 0;
  for (const [code] of [...index()]) {
    const b = read(code);
    if (!b) continue;
    try {
      const m = await sharp(b.bytes, { limitInputPixels: SIDE * SIDE * 4 }).metadata();
      if (m.width === SIDE && m.height === SIDE) continue;
    } catch { continue; }
    const pic = await remake(b.bytes), e = index().get(code);
    if (pic && e && read(code)?.v === b.v) { put(PHOTOS, code, pic, e.at); done++; }
  }
  return done;
}
// ── which barcodes were asked about and had no picture (so the gentle fill-in doesn't ask again for a while) ──
// "none": Open Food Facts lists no picture for it (a month); "retry": one didn't come or wasn't a picture (an hour).
type Tried = Record<string, { at: number; why: "none" | "retry" }>;
function tried(box: Box): Tried {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(join(box.dir, "tried.json"), "utf8")); } catch { return {}; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Tried = {};
  for (const [c, x] of Object.entries(raw as Record<string, unknown>)) {
    if (!CODE.test(c)) continue;
    // (a plain time is what round four wrote: none listed)
    if (typeof x === "number" && Number.isFinite(x)) out[c] = { at: x, why: "none" };
    else if (x && typeof x === "object" && Number.isFinite((x as any).at) && ((x as any).why === "none" || (x as any).why === "retry")) out[c] = { at: (x as any).at, why: (x as any).why };
  }
  return out;
}
function saveTried(box: Box, t: Tried) {
  const list = Object.entries(t).sort((a, b) => b[1].at - a[1].at).slice(0, MAX_PICS);
  try { writeWhole(join(folder(box), "tried.json"), JSON.stringify(Object.fromEntries(list))); } catch { /* next time */ }
}
/** This barcode was asked about: no picture listed ("none"), or one that didn't come or wasn't a picture ("retry"). */
export function markTried(code: string, why: "none" | "retry" = "none", now = Date.now(), box: Box = PHOTOS) { if (CODE.test(code)) saveTried(box, { ...tried(box), [code]: { at: now, why } }); }
export function forgetTried(box: Box, codes: string[]) { const t = tried(box); if (codes.some((c) => c in t)) { for (const c of codes) delete t[c]; saveTried(box, t); } }
const lately = (x: Tried[string] | undefined, now: number) => !!x && now - x.at < (x.why === "none" ? NONE_MS : RETRY_MS);
/** Was this barcode asked about lately: a month for none listed, an hour for one that didn't come. */
export function triedLately(code: string, now = Date.now(), box: Box = PHOTOS) { return lately(tried(box)[code], now); }
/** The same for many barcodes, the list read once (the fill-in's pass: Sol M5). */
export function triedCheck(now = Date.now(), box: Box = PHOTOS): (code: string) => boolean { const t = tried(box); return (code) => lately(t[code], now); }

// ── a family copy's side: the pictures the owner's OS sends ──
/** Every picture here as "barcode:version", sorted, and its signature (what the copy's answer to a month says, so the
 *  owner's OS sends pictures only when the two differ). */
export function list(box: Box = PHOTOS): string[] { return [...index(box).entries()].map(([c, e]) => `${c}:${e.v}`).sort(); }
export const signature = (l = list()) => createHash("sha256").update(l.join("\n")).digest("hex").slice(0, 16);
const notList = () => Object.assign(new Error("That isn't a list of pictures from the owner's OS."), { code: 400 });
/** What the owner's OS sent (server/family-copy.ts, behind the sync key): pictures to add and the full list it keeps,
 *  so a picture it no longer has goes here too. Checked whole before anything is written: its shape, at most PASS_PICS
 *  pictures and PASS_BYTES of them, each one the version the list gives its barcode, by its own bytes, and a whole
 *  picture as the owner's OS makes it (decoded, within a budget). The owner's bytes are kept as they came, so both OSes
 *  know a picture by the same version. Written only while `still` says the kitchen it came for is shared (A-M6), with
 *  nothing awaited between that check and the writes. One batch at a time (a later list is never undone by an earlier
 *  batch still being checked: Sol M5). */
export function receive(body: unknown, still: () => boolean = () => true, box: Box = PHOTOS): Promise<{ ok: true; added: number; removed: number; have: string }> {
  const run = () => receiveOne(body, still, box);
  const next = box.batches.then(run, run);
  box.batches = next.catch(() => {});
  return next;
}
async function receiveOne(body: unknown, still: () => boolean, box: Box): Promise<{ ok: true; added: number; removed: number; have: string }> {
  const b = body as { add?: unknown; keep?: unknown };
  if (!b || typeof b !== "object" || !Array.isArray(b.keep) || b.keep.length > MAX_PICS || (b.add !== undefined && (!Array.isArray(b.add) || b.add.length > PASS_PICS))) throw notList();
  const keep = new Map<string, string>();
  for (const k of b.keep as unknown[]) {
    const m = typeof k === "string" ? /^(\d{8,14}):([a-f0-9]{12})$/.exec(k) : null;
    if (!m) throw notList();
    keep.set(m[1], m[2]);
  }
  const adds: { code: string; pic: Buffer }[] = [];
  let bytes = 0;
  for (const a of (b.add ?? []) as { code?: unknown; v?: unknown; data?: unknown }[]) {
    if (!a || typeof a.code !== "string" || !CODE.test(a.code) || typeof a.v !== "string" || !V.test(a.v) || keep.get(a.code) !== a.v || typeof a.data !== "string" || a.data.length > PIC_BYTES * 1.4) continue;
    const pic = Buffer.from(a.data, "base64");
    bytes += pic.length;
    adds.push({ code: a.code, pic });
  }
  // (more than the owner's OS sends in a pass is refused whole, before anything is decoded or written)
  if (bytes > PASS_BYTES) throw Object.assign(new Error("That's more pictures than the owner's OS sends at once."), { code: 400 });
  const good: typeof adds = [];
  for (const a of adds) if (versionOf(a.pic) === keep.get(a.code) && await box.made(a.pic)) good.push(a);
  if (!still()) throw Object.assign(new Error("No kitchen is shared with this OS now."), { code: 409 });
  for (const a of good) put(box, a.code, a.pic);
  if (good.length) forgetTried(box, good.map((a) => a.code));
  let removed = 0;
  for (const [code] of [...index(box)]) if (!keep.has(code) && remove(code, box)) removed++;
  trim(box);
  return { ok: true, added: good.length, removed, have: signature(list(box)) };
}
/** Every picture goes (a family copy whose kitchen was taken back). */
export function clearAll(box: Box = PHOTOS) { for (const [code] of [...index(box)]) remove(code, box); }
/** Tests only: forget the folder's list (a test that changes files under it by hand) and sweep again. */
export function resetForTests(box: Box = PHOTOS) { box.cache = null; box.swept = false; }
