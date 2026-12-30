// Music: songs from YouTube as tagged MP3s for a music player (an iPod Classic syncs them as they are). The owner (or her
// agent) imports a list — a CSV of links and/or song names — and presses Download all; one track at a time, with a short
// pause between them, each becomes "<folder>/<Artist>/<Album>/03. Title.mp3" (plus the album's cover.jpg, for Jellyfin): 256 kbps MP3, 44.1 kHz, ID3v2.3 tags
// (title, artist, album, album artist, track, disc, year, genre) and the cover embedded as a small baseline JPEG, which is
// what older iPods read. Tags can be changed after: the MP3 is retagged and moved to match. Off unless the `music`
// feature is on (it lives inside YouTube downloads).
//   data/music.json   the lists and their tracks       <folder>/.music-<track id>/   one track's scratch space
// A row with no link is found by searching YouTube: the best of the first ten results (official audio, the song's own
// length, not live, a cover or a remix: server/music-match.ts). With the Shazam check set up (server/music-check.ts),
// every download is checked before it's filed, trying the next result (up to three) when it isn't the song, and
// "Check with Shazam" checks the MP3s a list already has, without downloading anything: Verified, Needs a look, or
// Shazam didn't know it. "Fix" downloads a flagged song again from another result (or a link pasted in); the MP3 it
// replaces goes to `music.replacedFolder` ("Replaced songs"), never deleted. A song moved out of its folder by hand is
// "Moved" and left alone.
// A list keeps its MP3s in a Library folder (`folder`), or in a folder of MP3s the owner added from Files (`source`: a
// workspace and a path inside it, e.g. her own "[3] Music/[1] MP3 Files"): "Add a folder" makes a list of the MP3s already
// there (their tags read, nothing downloaded) and "Look for new songs" picks up ones added since; play, the Shazam
// check, Fix and tag edits work on them in place. A list's `file`s are Library paths, or paths inside its folder.
// For songs the owner has the right to keep (her own, free or Creative Commons music, or where that's allowed), on her
// own player. Nothing is ever deleted: removing a track or a list leaves its MP3 where it is.
import { closeSync, constants as fsConst, copyFileSync, existsSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat as lstatAsync, open as openFile, readdir, realpath as realpathAsync, stat as statAsync } from "./share-fs.ts";
import { createHash, randomUUID } from "node:crypto";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import sharp from "sharp";
import { config, DATA } from "./config.ts";
import * as library from "./library.ts";
import * as files from "./files.ts";
import * as features from "./features.ts";
import { notify } from "./notify.ts";
import * as P from "./youtube-parse.ts";
import { tooling as T } from "./youtube.ts";
import { linkOf, looseKey, rowsFromCsv, splitTitle, spotifyIdOf } from "./music-parse.ts";
import { parseSearch, rankCandidates, scoreCandidates, type Heard, type Verdict } from "./music-match.ts";
import { Busy, checkSound, GAP_MS as SHAZAM_GAP_MS, realLength, shazamStatus } from "./music-check.ts";
import { addCover, fieldsOf, hasPicture, Id3Error, pictureOf, readTag, setText, sniffImage, type TextFields } from "./id3.ts";
import { lookupOne, SlowDown, spotifyReady, type Details } from "./music-albums.ts";
import { SpotifyError } from "./spotify.ts";

type Rec = Record<string, any>;
const M: Rec = (config as Rec).music ?? {};
const SAVE_TO = String(M.saveTo ?? "Music").replace(/^\/+|\/+$/g, "") || "Music";
const REPLACED = String(M.replacedFolder ?? "Replaced songs").replace(/^\/+|\/+$/g, "") || "Replaced songs";
const TRIM_ORIGINALS = `${REPLACED}/Trim originals`; // a trimmed song's untrimmed MP3, byte for byte
const MAX_SECONDS = Math.round((M.maxMinutes ?? 20) * 60);
const GAP_MS = Math.max(0, Number(M.gapSeconds ?? 8)) * 1000;
const BITRATE = [128, 160, 192, 256, 320].includes(Number(M.bitrate)) ? Number(M.bitrate) : 256;
const MAX_TRACKS = 1000;
const MAX_FOLDER_TRACKS = 10_000; // a folder list holds whatever's in the folder
const TRIES = 3; // results tried for one song before the best of them is kept as Needs a look
const FILE = join(DATA, "music.json");
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });
const now = () => new Date().toISOString();
const newId = () => randomUUID().replace(/-/g, "").slice(0, 10);

export type TrackState = "waiting" | "downloading" | "done" | "failed";
/** What the Shazam check found (or the owner said): Verdict's fields, who said it and when. */
export type Check = {
  state: "verified" | "look" | "unknown" | "moved" | "error"; reason: string; by: "shazam" | "owner"; at: string;
  heard: Heard | null; expected: number | null; length: number | null; trimmed: number | null; exact: boolean;
};
export type Track = {
  id: string; url: string | null; query: string | null; found: "link" | "search" | null; videoId: string | null; videoTitle: string | null;
  /** the video's channel, as YouTube had it when it was downloaded (songs saved before 2026-11-07 have none) */
  channel?: string | null;
  title: string; artist: string; album: string; albumArtist: string; track: number | null; disc: number | null; year: string; genre: string;
  /** from a Spotify export: the recording's ISRC and Spotify's track id (the check compares Shazam's ISRC with it) */
  isrc: string | null; spotifyId: string | null;
  state: TrackState; stage: string | null; progress: number | null; error: string | null; file: string | null; duration: number | null;
  check: Check | null;
  /** videos tried for this song and turned down: never picked again */
  tried: string[];
  /** while a Fix is on its way: the MP3 it replaces (Library path) and the link it came from */
  replacing: { file: string; aside?: string | null; url: string | null; videoId: string | null; found: Track["found"]; videoTitle: string | null; channel?: string | null; duration: number | null; check: Check | null } | null;
  /** the owner asked for this one song again (Retry in Pages): it goes before every other waiting song, even on a list
   *  that isn't downloading, and doesn't start the rest of its list */
  rush?: boolean;
  /** the album it's on as Spotify (or Deezer) has it, waiting to be applied (server/music-albums.ts); detailsAt: when
   *  it was last looked up (none found leaves details null); applyDetails: queued to be written */
  details?: Details | null; detailsAt?: string | null; applyDetails?: boolean;
  /** set while its MP3 is being moved to its album folder: where it was (a restart mid-move puts the row right) */
  moveFrom?: string | null;
  /** Trim: where the song starts (and optionally ends) in the original (seconds), when, the original kept byte for byte
   *  (Library path), the lengths before and after, checksums of the original and trimmed MP3 (so restore never overwrites
   *  a later edit or uses a swapped backup), and the Shazam verdict on the untrimmed MP3 that the trim set aside
   *  (null: none, or the owner's own, which stays). `trimming` / `restoring`: in-flight swaps settled on restart. */
  trim?: { start: number; end?: number | null; at: string; original: string; before: number; length: number; sha?: string; made?: string; check: Check["state"] | null } | null;
  trimming?: { job: string; start: number; end?: number | null; staging: string; stagingDev?: number; stagingIno?: number; original: string; sha: string; made: string; before: number; length: number } | null;
  restoring?: { job: string; staging: string; stagingDev?: number; stagingIno?: number; sha: string; fromSha: string; before: number } | null;
  addedBy: string; createdAt: string; updatedAt: string; doneAt: string | null;
};
/** A folder of MP3s the owner added from Files: the workspace (its number, or p:<project>), the path inside it, a name. */
export type Source = { ws: number | string; path: string; name: string; abs?: string; real?: string };
export type MusicList = { id: string; name: string; folder: string; source?: Source | null; running: boolean; checking: boolean; detailing?: boolean; applying?: boolean; applied?: { done: number; failed: number } | null; checkStartedAt?: string | null; by: string; createdAt: string; updatedAt: string; tracks: Track[] };
export const TAG_FIELDS = ["title", "artist", "album", "albumArtist", "track", "disc", "year", "genre"] as const;

// ── storage ──────────────────────────────────────────────
let lists: MusicList[] = [];
try { lists = JSON.parse(readFileSync(FILE, "utf8")); } catch {}
// lists saved before the Shazam check have none of its fields
for (const l of lists) {
  l.checking ??= false;
  for (const t of l.tracks) { t.isrc ??= null; t.spotifyId ??= null; t.check ??= null; t.tried ??= []; t.replacing ??= null; }
}
function save() {
  mkdirSync(DATA, { recursive: true });
  const tmp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(lists, null, 1), { mode: 0o600 });
  renameSync(tmp, FILE);
}
const listOf = (id: string) => { const l = lists.find((x) => x.id === id); if (!l) throw fail(404, "there's no such music list"); return l; };
const trackOf = (l: MusicList, id: string) => { const t = l.tracks.find((x) => x.id === id); if (!t) throw fail(404, "there's no such track in this list"); return t; };
const counts = (l: MusicList) => Object.fromEntries((["waiting", "downloading", "done", "failed"] as TrackState[]).map((s) => [s, l.tracks.filter((t) => t.state === s).length]));
/** How the saved songs stand with the check: verified, look (Needs a look), unknown (Shazam didn't know it), moved, unchecked. */
function checks(l: MusicList) {
  const c = { verified: 0, look: 0, unknown: 0, moved: 0, unchecked: 0 };
  for (const t of l.tracks) if (t.state === "done") {
    const s = t.check?.state;
    if (s === "verified" || s === "look" || s === "unknown" || s === "moved") c[s] += 1; else c.unchecked += 1;
  }
  return c;
}
const summary = (l: MusicList) => ({ id: l.id, name: l.name, folder: l.folder, source: l.source ?? null, running: l.running, checking: l.checking,
  detailing: !!l.detailing, applying: !!l.applying, details: { ready: l.tracks.filter((t) => t.details && !t.applyDetails).length, queued: l.tracks.filter((t) => t.applyDetails).length }, by: l.by, createdAt: l.createdAt, updatedAt: l.updatedAt, total: l.tracks.length, counts: counts(l), checks: checks(l) });

// ── cleaning what comes in ───────────────────────────────
const text = (v: unknown, max = 200) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const num = (v: unknown, max = 999) => { const m = String(v ?? "").match(/^\s*(\d{1,4})/); const n = m ? Number(m[1]) : NaN; return Number.isFinite(n) && n > 0 && n <= max ? n : null; };
const yearOf = (v: unknown) => String(v ?? "").match(/\b(1[89]\d\d|20\d\d)\b/)?.[1] ?? "";
function folderArg(v: unknown) {
  const s = String(v ?? "").trim().replace(/^\/+|\/+$/g, "");
  if (!s) return SAVE_TO;
  if (s.length > 300 || s.startsWith("@") || s.split("/").some((p) => !p.trim() || p.startsWith(".") || p === "..")) throw fail(400, "pick a Library folder to save into, like Music or Music/Road trip");
  return s;
}
/** A song's tags, cleaned (only the fields given). */
function tagsFrom(x: Rec): Partial<Track> {
  const out: Partial<Track> = {};
  for (const k of ["title", "artist", "album", "albumArtist", "genre"] as const) if (k in x) out[k] = text(x[k]);
  if ("track" in x) out.track = num(x.track);
  if ("disc" in x) out.disc = num(x.disc, 99);
  if ("year" in x) out.year = yearOf(x.year);
  return out;
}
function newTrack(x: Rec, by: string, opts: { split?: boolean } = {}): Track | null {
  const link = linkOf(x.url ?? x.link);
  const tags = tagsFrom(x);
  let title = tags.title ?? "", artist = tags.artist ?? "";
  // "Artist - Title" in one cell (a list's row, not an MP3's own title tag)
  if (opts.split !== false && !artist && / [-–—] /.test(title)) { const [a, ...rest] = title.split(/ [-–—] /); artist = a.trim(); title = rest.join(" - ").trim(); }
  const query = link ? null : text([artist, title].filter(Boolean).join(" - "), 200) || null;
  if (!link && !query) return null;
  const t = now();
  return {
    id: newId(), url: link?.url ?? null, query, found: link ? "link" : null, videoId: link?.id ?? null, videoTitle: null,
    title, artist, album: tags.album ?? "", albumArtist: tags.albumArtist ?? "", track: tags.track ?? null, disc: tags.disc ?? null, year: tags.year ?? "", genre: tags.genre ?? "",
    ...codesFrom(x), check: null, tried: [], replacing: null,
    state: "waiting", stage: null, progress: null, error: null, file: null, duration: null, addedBy: by, createdAt: t, updatedAt: t, doneAt: null,
  };
}
/** A row's ISRC (12 characters, as labels write it) and Spotify track id (from an id or a Spotify link), or null. */
function codesFrom(x: Rec) {
  const isrc = String(x.isrc ?? "").replace(/[\s-]/g, "").toUpperCase();
  return { isrc: /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(isrc) ? isrc : null, spotifyId: spotifyIdOf(x.spotifyId) ?? spotifyIdOf(x.spotifyLink) };
}
// the ways a row can be a song already on the list: its link, its search words, its Spotify id, or its artist and title
const keysOf = (t: Pick<Track, "videoId" | "query" | "spotifyId" | "artist" | "title">) =>
  [t.videoId ? `v:${t.videoId}` : "", t.query ? `q:${t.query.toLowerCase()}` : "", t.spotifyId ? `s:${t.spotifyId}` : "", t.title ? `n:${looseKey(t.artist, t.title)}` : ""].filter(Boolean);

// ── lists and tracks ─────────────────────────────────────
export const all = () => lists.map(summary);
/** Every song on every list (the Songs database in Pages reads these: server/pages-music.ts). */
export const allTracks = (): (Track & { list: string; where: string | null; inFolder: boolean })[] =>
  lists.flatMap((l) => l.tracks.map((t) => ({ ...t, list: l.id, where: t.file ? (l.source ? `${l.source.name}/${t.file}` : t.file) : null, inFolder: !!l.source })));
export const get = (id: string) => listOf(id);
const maxOf = (l: MusicList) => (l.source ? MAX_FOLDER_TRACKS : MAX_TRACKS);
export function createList(input: Rec, by: string) {
  const t = now();
  const l: MusicList = { id: newId(), name: text(input?.name, 120) || "New list", folder: folderArg(input?.folder), running: false, checking: false, by, createdAt: t, updatedAt: t, tracks: [] };
  lists.unshift(l);
  save();
  return l;
}
// ── folders of MP3s the owner added ──────────────────────
/** "Add a folder": a folder inside one of the Files workspaces becomes a list of the MP3s in it (owner only). */
export async function addFolder(input: Rec, by: string) {
  const ws = files.wsOf(input?.ws), path = String(input?.path ?? "").replace(/^\/+|\/+$/g, "");
  let abs: string;
  try { abs = files.resolveIn(ws, path).abs; } catch (e: any) { throw fail(400, e?.message ?? "that folder isn't in Files"); }
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw fail(404, "that folder isn't there");
  const real = realpathSync(abs);
  // the same folder again: a list it already is answers 409, unless that list lost it (its workspace moved in Files),
  // which takes it back with all its songs and checks
  const had = lists.find((x) => x.source && (x.source.real === real || x.source.abs === abs));
  if (had) {
    let lost = false;
    try { rootOf(had); } catch { lost = true; }
    if (!lost) throw fail(409, "that folder is a list already");
    had.source = { ws, path, name: had.source!.name, abs, real }; had.updatedAt = now(); save();
    return { list: had, ...(await scanFolder(had.id, by)) };
  }
  if (lists.some((x) => x.source && String(x.source.ws) === String(ws) && x.source.path === path)) throw fail(409, "that folder is a list already");
  const name = text(input?.name, 120) || basename(abs) || "Folder";
  const t = now();
  const l: MusicList = { id: newId(), name, folder: "", source: { ws, path, name, abs, real }, running: false, checking: false, by, createdAt: t, updatedAt: t, tracks: [] };
  lists.unshift(l); save();
  const found = await scanFolder(l.id, by);
  return { list: l, ...found };
}
/** The MP3s under a folder (hidden folders and scratch left out), as paths inside it; read a folder at a time without
 *  holding the server up. `complete` is false when a folder couldn't be read or there were more than `max`. */
async function mp3sIn(root: string, max: number): Promise<{ found: string[]; complete: boolean }> {
  const out: string[] = [];
  let complete = true;
  const walk = async (dir: string, depth: number) => {
    if (depth > 8) { complete = false; return; }
    if (out.length >= max) { complete = false; return; }
    let ents: import("node:fs").Dirent[];
    try { ents = await readdir(dir, { withFileTypes: true }); } catch { complete = false; return; }
    for (const e of ents) {
      if (e.name.startsWith(".") || e.name.startsWith("@") || e.name === "#recycle") continue;
      const abs = join(dir, e.name);
      if (e.isDirectory()) await walk(abs, depth + 1);
      else if (e.isFile() && /\.mp3$/i.test(e.name) && !/\.retag-\w+\.mp3$/i.test(e.name)) { if (out.length >= max) { complete = false; return; } out.push(relative(root, abs).split(sep).join("/")); }
    }
  };
  await walk(root, 0);
  return { found: out.sort((a, b) => a.localeCompare(b)), complete };
}
/** An MP3's own tags, read where it is (nothing written). */
async function tagsOf(abs: string) {
  const r = await T.ffprobe(["-show_entries", "format=duration:format_tags", "-of", "json", abs]);
  let f: Rec | null = null;
  try { f = r.code === 0 ? JSON.parse(r.out)?.format ?? null : null; } catch {}
  if (!f) return null; // couldn't be read this time: looked at again on the next scan
  const tg: Rec = Object.fromEntries(Object.entries(f.tags ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return { tags: tg, duration: Number.isFinite(Number(f.duration)) ? Math.round(Number(f.duration)) : null };
}
/** A saved song's MP3 on disk, for playing (a folder list's goes through all of its folder's checks). */
export function fileFor(listId: string, trackId: string) {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (t.state !== "done" || !t.file) throw fail(404, "that song isn't saved");
  const abs = absOf(l, t.file);
  if (!existsSync(abs)) throw fail(404, "the MP3 isn't there any more (moved by hand?)");
  return abs;
}
const COVER_FILES = ["cover.jpg", "cover.jpeg", "cover.png", "folder.jpg", "folder.png"];
const MAX_COVER_BYTES = 10 * 1024 ** 2;
const SAFE_OPEN_FLAGS = fsConst.O_RDONLY | (fsConst.O_NONBLOCK ?? 0) | (fsConst.O_NOFOLLOW ?? 0);
async function readExact(fh: import("node:fs/promises").FileHandle, len: number, pos: number): Promise<Buffer | null> {
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const r = await fh.read(buf, got, len - got, pos + got);
    if (r.bytesRead <= 0) return null;
    got += r.bytesRead;
  }
  return buf;
}
/** Read-only canonical root folder for a list (never creates folders on disk). */
export function listRootReal(listId: string): string {
  const l = listOf(listId);
  const abs = l.source ? rootOf(l) : library.resolveAsset(l.folder).abs;
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw fail(404, "the music folder isn't there");
  return realpathSync(abs);
}
/** A list's folder as it is on disk, for reading, looked up without blocking (fix pass 2): once for a whole page of
 *  songs, and reused by every row of it. The same checks as `rootOf` and `listRootReal`. */
type ListFolder = { list: MusicList; root: string; real: string };
async function listFolder(listId: string): Promise<ListFolder> {
  const l = listOf(listId);
  let root: string;
  if (l.source) {
    root = (await files.resolveInAsync(files.wsOf(l.source.ws), l.source.path)).abs;
    if (l.source.abs && root !== l.source.abs) throw new Error(`"${l.source.name}" now points somewhere else in Files: add the folder again`);
  } else root = library.resolveAsset(l.folder).abs;
  const st = await statAsync(root).catch(() => null);
  if (!st?.isDirectory()) throw fail(404, "the music folder isn't there");
  const real = await realpathAsync(root);
  if (l.source?.real && real !== l.source.real) throw new Error(`"${l.source.name}" now leads somewhere else: add the folder again`);
  return { list: l, root, real };
}
/** A saved song's MP3 in a folder looked up already: where it is, by the folder it is really in, or null when it isn't
 *  saved or its folder is outside the list's. `dirs`: the folders already looked up for this page. */
async function songIn(f: ListFolder, t: Track, dirs?: Map<string, Promise<string | null>>): Promise<{ abs: string; dirReal: string } | null> {
  if (t.state !== "done" || !t.file) return null;
  const abs = f.list.source ? resolve(f.root, t.file) : library.resolveAsset(t.file).abs;
  if (f.list.source && abs !== f.root && !abs.startsWith(f.root + sep)) return null;
  const dir = dirname(abs);
  let real = dirs?.get(dir);
  if (!real) {
    real = realpathAsync(dir).catch(() => null);
    dirs?.set(dir, real);
  }
  const dirReal = await real;
  if (!dirReal || (dirReal !== f.real && !dirReal.startsWith(f.real + sep))) return null;
  return { abs: join(dirReal, basename(abs)), dirReal };
}
/** A saved song's MP3 for a phone to play, looked up without blocking: where it is, and the list's folder as it really
 *  is (the open checks it is inside). */
export async function songFile(listId: string, trackId: string): Promise<{ abs: string; root: string }> {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (t.state !== "done" || !t.file) throw fail(404, "that song isn't saved");
  const f = await listFolder(l.id);
  const at = await songIn(f, t);
  if (!at || !(await lstatAsync(at.abs).catch(() => null))) throw fail(404, "the MP3 isn't there any more (moved by hand?)");
  return { abs: at.abs, root: f.real };
}
/** A saved song's album art: embedded ID3 APIC picture first, else a cover image beside the MP3 inside the list's folder.
 *  Uses non-blocking O_NOFOLLOW descriptors and fstat() verification before reading so FIFOs, symlinks and hardlinks can't stall or escape. */
export async function coverFor(listId: string, trackId: string): Promise<{ mime: "image/jpeg" | "image/png" | "image/webp"; data: Buffer } | null> {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (t.state !== "done" || !t.file) throw fail(404, "that song isn't saved");
  // (looked up without blocking: fix pass 2)
  let rootReal: string, dirReal: string, abs: string;
  try {
    const f = await listFolder(l.id), at = await songIn(f, t);
    if (!at) return null;
    rootReal = f.real; dirReal = at.dirReal; abs = at.abs;
  } catch { return null; }
  let fh: import("node:fs/promises").FileHandle | null = null;
  try {
    fh = await openFile(abs, SAFE_OPEN_FLAGS);
    const st = await fh.stat();
    if (st.isFile() && st.nlink === 1 && st.size >= 10) {
      const hdr = await readExact(fh, 10, 0);
      if (hdr && hdr.toString("latin1", 0, 3) === "ID3") {
        const size = ((hdr[6] & 0x7f) << 21) | ((hdr[7] & 0x7f) << 14) | ((hdr[8] & 0x7f) << 7) | (hdr[9] & 0x7f);
        if (size > 0 && size <= MAX_COVER_BYTES && 10 + size <= st.size) {
          const body = await readExact(fh, size, 10);
          if (body) {
            const pic = pictureOf(Buffer.concat([hdr, body]));
            if (pic) return pic;
          }
        }
      }
    }
  } catch {} finally { if (fh) try { await fh.close(); } catch {} }
  for (const name of COVER_FILES) {
    const p = join(dirReal, name);
    let cfh: import("node:fs/promises").FileHandle | null = null;
    try {
      cfh = await openFile(p, SAFE_OPEN_FLAGS);
      const st = await cfh.stat();
      if (!st.isFile() || st.nlink !== 1 || st.size <= 0 || st.size > MAX_COVER_BYTES) continue;
      // Re-verify parent containment after open before returning any bytes
      const postDir = await realpathAsync(dirname(p));
      if (postDir !== dirReal || (postDir !== rootReal && !postDir.startsWith(rootReal + sep))) continue;
      const data = await readExact(cfh, st.size, 0);
      if (!data) continue;
      const mime = sniffImage(data);
      if (mime) return { mime, data };
    } catch {} finally { if (cfh) try { await cfh.close(); } catch {} }
  }
  return null;
}
/** One file's modified time and size, or "-" when it isn't there (never followed through a link). */
async function stampOf(path: string): Promise<string> {
  try {
    const st = await lstatAsync(path, { bigint: true });
    return st.isFile() ? `${st.mtimeNs}.${st.size}` : "-";
  } catch { return "-"; }
}
const SIDECAR_MS = 5_000;
const sidecars = new Map<string, { at: number; stamp: Promise<string> }>();
/** The cover images beside the songs in one folder (COVER_FILES), stamped: looked at once for a whole page of songs. */
function sidecarStamp(dir: string): Promise<string> {
  const had = sidecars.get(dir);
  if (had && Date.now() - had.at < SIDECAR_MS) return had.stamp;
  const stamp = Promise.all(COVER_FILES.map((name) => stampOf(join(dir, name)))).then((all) => all.join(","));
  sidecars.set(dir, { at: Date.now(), stamp });
  while (sidecars.size > 200) sidecars.delete(sidecars.keys().next().value!);
  return stamp;
}
/** What a song's cover is made from, as it is on disk now: the MP3 (its own picture) and the cover images beside it, by
 *  modified time and size. A cover or the MP3's tags replaced in place change it, so every copy kept of the cover (here,
 *  and on the phones, which keep it by this) is made again. Marking a song right changes nothing on disk, so not this. */
export async function coverStamp(listId: string, trackId: string): Promise<string> {
  return (await coverStamps(listId, [trackId])).get(trackId) ?? "";
}
/** `coverStamp` for a page of songs of one list (fix pass 2): the list's folder looked up once, each folder of songs
 *  and its cover images once, and nothing that blocks. A song that can't be read is left out. */
export async function coverStamps(listId: string, trackIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let f: ListFolder;
  try { f = await listFolder(listId); } catch { return out; }
  const dirs = new Map<string, Promise<string | null>>();
  await Promise.all(trackIds.map(async (id) => {
    const t = f.list.tracks.find((x) => x.id === id);
    const at = t ? await songIn(f, t, dirs) : null;
    if (!t || !at) return;
    const [mp3, side] = await Promise.all([stampOf(at.abs), sidecarStamp(at.dirReal)]);
    if (mp3 !== "-") out.set(id, createHash("sha256").update(`${t.file}\0${mp3}\0${side}`).digest("hex").slice(0, 12));
  }));
  return out;
}
/** The long edge of a song's small cover for a phone's song list (a 44 pt tile at 3x is 132 px). */
export const THUMB_EDGE = 160;
const THUMBS_KEPT = 800; // about 6 KB each: a few MB at most
const thumbs = new Map<string, Buffer | null>();
/** Small covers made at once, at most (each decodes a full picture): the rest wait their turn. */
export const THUMBS_AT_ONCE = 2;
/** Small covers waiting their turn, at most (fix pass 2): one asked past that is not made and its row keeps the plain
 *  tile (nothing is remembered of it, so a later ask can make it), so a long list scrolled fast never piles work up on
 *  the NAS. */
export const THUMBS_WAITING = 24;
const making = new Map<string, Promise<Buffer | null>>();
/** Answered by `makeTurns` in place of running a job, when too many already wait. */
export const FULL = Symbol("too many waiting");
/** Turns for slow jobs (fix pass 2): `atOnce` at a time, at most `most` waiting; one asked past that is not run (FULL).
 *  A slot let go is handed straight to the next one waiting, so nothing new slips in between and none waits longer
 *  than its turn. */
export function makeTurns(atOnce: number, most: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return {
    async run<T>(job: () => Promise<T>): Promise<T | typeof FULL> {
      if (running >= atOnce) {
        if (waiting.length >= most) return FULL;
        await new Promise<void>((go) => waiting.push(go));
      } else running += 1;
      try { return await job(); }
      finally {
        const next = waiting.shift();
        if (next) next();
        else running -= 1;
      }
    },
    busy: () => ({ running, waiting: waiting.length }),
  };
}
const thumbTurns = makeTurns(THUMBS_AT_ONCE, THUMBS_WAITING);
/** How many small covers are being made right now, and how many wait (for tests). */
export function thumbsBusy(): { running: number; waiting: number; making: number } {
  return { ...thumbTurns.busy(), making: making.size };
}
/** A song's cover, small (THUMB_EDGE square, JPEG), for a phone's song list: made from `coverFor` the first time a phone
 *  asks, kept in memory by what it is made from (`coverStamp`), so a second look costs nothing here. Several phones or
 *  rows asking for the same one at once share one job, and only THUMBS_AT_ONCE are made at a time, THUMBS_WAITING more
 *  waiting at most. Null: the song has no cover (remembered as well, so it isn't looked for again until the song
 *  changes), or too many wait (not remembered). */
export async function coverThumb(listId: string, trackId: string): Promise<Buffer | null> {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (t.state !== "done" || !t.file) return null;
  const key = JSON.stringify([listId, trackId, await coverStamp(listId, trackId)]);
  if (thumbs.has(key)) {
    const kept = thumbs.get(key)!;
    thumbs.delete(key); thumbs.set(key, kept); // most recently used last
    return kept;
  }
  const going = making.get(key);
  if (going) return going;
  const job = thumbTurns.run(async () => {
    let small: Buffer | null = null;
    const pic = await coverFor(listId, trackId);
    if (pic) {
      try { small = await sharp(pic.data, { limitInputPixels: 40_000_000 }).rotate().resize(THUMB_EDGE, THUMB_EDGE, { fit: "cover" }).flatten({ background: "#000" }).jpeg({ quality: 72, mozjpeg: true }).toBuffer(); }
      catch { small = null; }
    }
    thumbs.set(key, small);
    while (thumbs.size > THUMBS_KEPT) thumbs.delete(thumbs.keys().next().value!);
    return small;
  }).then((made) => (made === FULL ? null : made)).finally(() => { if (making.get(key) === job) making.delete(key); });
  making.set(key, job);
  return job;
}
/** Fast read-only probe for whether a song has embedded APIC or a sidecar cover image, without reading full image bytes. */
export async function coverHint(listId: string, trackId: string, hasEmbedded: boolean): Promise<{ ext: "jpg" | "png" | "webp" } | null> {
  if (hasEmbedded) return { ext: "jpg" };
  try {
    // (looked up without blocking: fix pass 2)
    const l = listOf(listId), t = trackOf(l, trackId), at = await songIn(await listFolder(l.id), t);
    if (!at) return null;
    for (const name of COVER_FILES) {
      if (await lstatAsync(join(at.dirReal, name)).catch(() => null)) return { ext: name.endsWith(".png") ? "png" : "jpg" };
    }
  } catch {}
  return null;
}
/** Detailed audio & file metadata for Song info in the Now Playing card (owner only). */
export async function trackInfo(listId: string, trackId: string) {
  const l = listOf(listId), t = trackOf(l, trackId), { abs } = await songFile(listId, trackId);
  let size = 0, id3Version: string | null = null, hasEmbeddedCover = false;
  let fh: import("node:fs/promises").FileHandle | null = null;
  try {
    fh = await openFile(abs, SAFE_OPEN_FLAGS);
    const st = await fh.stat();
    if (!st.isFile()) throw fail(409, "that file isn't a plain MP3");
    size = st.size;
    if (st.size >= 10) {
      const hdr = await readExact(fh, 10, 0);
      if (hdr && hdr.toString("latin1", 0, 3) === "ID3") {
        id3Version = `ID3v2.${hdr[3]}`;
        const tagSize = ((hdr[6] & 0x7f) << 21) | ((hdr[7] & 0x7f) << 14) | ((hdr[8] & 0x7f) << 7) | (hdr[9] & 0x7f);
        if (tagSize > 0 && tagSize <= MAX_COVER_BYTES && 10 + tagSize <= st.size) {
          const body = await readExact(fh, tagSize, 10);
          if (body) hasEmbeddedCover = !!pictureOf(Buffer.concat([hdr, body]));
        }
      }
    }
  } finally { if (fh) try { await fh.close(); } catch {} }
  let bitrate: number | null = null, sampleRate: number | null = null, channels: number | null = null, duration: number | null = t.duration;
  let codec: string | null = null;
  try {
    const r = await T.ffprobe(["-show_entries", "format=duration,bit_rate:stream=codec_type,codec_name,sample_rate,channels", "-of", "json", abs]);
    if (r.code === 0) {
      const j = JSON.parse(r.out);
      const dur = Number(j?.format?.duration);
      if (Number.isFinite(dur) && dur > 0) duration = Math.round(dur * 10) / 10;
      const br = Number(j?.format?.bit_rate);
      if (Number.isFinite(br) && br > 0) bitrate = Math.round(br / 1000);
      const audioStream = (Array.isArray(j?.streams) ? j.streams : []).find((s: Rec) => s.codec_type === "audio");
      if (audioStream) {
        codec = String(audioStream.codec_name ?? "").toUpperCase() || null;
        const sr = Number(audioStream.sample_rate);
        if (Number.isFinite(sr) && sr > 0) sampleRate = sr;
        const ch = Number(audioStream.channels);
        if (Number.isFinite(ch) && ch > 0) channels = ch;
      }
    }
  } catch {}
  return {
    size,
    duration,
    bitrate,
    sampleRate,
    channels,
    codec: codec || "MP3",
    id3Version,
    hasEmbeddedCover,
    path: l.source ? `${l.source.name}/${t.file}` : t.file,
    sourceName: l.source ? l.source.name : null,
  };
}
/** Where a saved song's MP3 really is (links followed), or null: two songs on two lists can be one file (server/pages-music.ts). */
export function realFileOf(listId: string, trackId: string) {
  try { const abs = fileFor(listId, trackId); return realpathSync(abs); } catch { return null; }
}
/** "Look for new songs": a folder list takes in MP3s added to its folder since (tags read, nothing downloaded or
 *  changed), and a song whose MP3 has gone is marked Moved. */
const scanning = new Set<string>(); // folder lists being looked through right now
export async function scanFolder(id: string, by = "owner") {
  const l = listOf(id);
  if (!l.source) throw fail(400, "only a folder list is looked through; this one downloads its songs");
  if (scanning.has(id)) throw fail(409, "it's already looking through that folder");
  scanning.add(id);
  try {
    let root: string;
    try { root = rootOf(l); } catch (e: any) { throw fail(409, e?.message ?? "that folder isn't there"); }
    settleMoves(l);
    const { found, complete } = await mp3sIn(root, MAX_FOLDER_TRACKS);
    if (complete && found.length) settleMoves(l, true);
    const have = new Set(l.tracks.map((t) => t.file).filter(Boolean));
    const fresh = found.filter((f) => !have.has(f)).slice(0, Math.max(0, MAX_FOLDER_TRACKS - l.tracks.length));
    let added = 0, unreadable = 0;
    for (let i = 0; i < fresh.length; i += 4) {
      const batch = await Promise.all(fresh.slice(i, i + 4).map(async (rel) => ({ rel, read: await tagsOf(join(root, rel)) })));
      for (const { rel, read } of batch) {
        if (!read) { unreadable++; continue; }
        if (l.tracks.some((t) => t.file === rel)) continue;
        const tg = read.tags, parts = rel.split("/"), fileName = parts[parts.length - 1].replace(/\.mp3$/i, "");
        const link = linkOf(tg.comment);
        // her own tags as they are: a title with " - " in it stays the title; a file name loses only a "03. " in front
        // (her layout), never the "7" of "7 Years"
        // no tags: Artist/Album/file, after any filing folders in front ("[99] Needs Review/Ozuna/Odisea/00. Odisea.mp3");
        // "[Unknown Album]" (the placeholder her filing uses) isn't an album
        const dirs = parts.slice(0, -1);
        while (dirs.length && /^\[\d+\]/.test(dirs[0])) dirs.shift();
        const dirArtist = dirs.length >= 2 ? dirs[dirs.length - 2] : dirs[0] ?? "", dirAlbum = dirs.length >= 2 && dirs[dirs.length - 1] !== "[Unknown Album]" ? dirs[dirs.length - 1] : "";
        const t = newTrack({ title: tg.title || fileName.replace(/^\d{1,3}\.\s+/, ""), artist: tg.artist || tg.album_artist || dirArtist,
          album: tg.album || dirAlbum, albumArtist: tg.album_artist, track: tg.track, disc: tg.disc, year: tg.date || tg.year, genre: tg.genre,
          isrc: tg.tsrc || tg.isrc }, by, { split: false });
        if (!t) continue;
        Object.assign(t, { url: link?.url ?? null, videoId: link?.id ?? null, found: link ? "link" : null, query: null, state: "done", file: rel, duration: read.duration, doneAt: now() });
        l.tracks.push(t); added++;
      }
    }
    // a song is Moved only when every folder was read: a folder the NAS didn't answer for isn't proof it's gone
    let missing = 0;
    if (complete) {
      const there = new Set(found);
      const gone = (t: Track) => { try { return !existsSync(absOf(l, t.file!)); } catch { return false; } };
      for (const t of l.tracks) if (t.state === "done" && t.file && !there.has(t.file) && t.check?.state !== "moved" && !t.replacing && !t.moveFrom && !retagging.has(t.id) && gone(t)) {
        t.check = { state: "moved", reason: "The MP3 isn't in the folder any more (moved by hand?)", by: "shazam", at: now(), heard: null, expected: null, length: null, trimmed: null, exact: false };
        missing++;
      }
    }
    l.updatedAt = now(); save();
    return { added, missing, unreadable, complete, total: l.tracks.length };
  } finally { scanning.delete(id); }
}

/** A CSV (or rows) becomes a list, or more tracks on one: { csv | rows, name?, folder?, list?, codesOnly? }. A row that's a
 *  song already on the list fills in its ISRC and Spotify id when it has none (never changes one it has); codesOnly
 *  (with a list) adds no songs at all: a Spotify export just gives the songs on the list their codes. */
export function importList(input: Rec, by: string) {
  const rows: Rec[] = Array.isArray(input?.rows) ? input.rows : typeof input?.csv === "string" ? rowsFromCsv(input.csv) : [];
  if (!rows.length) throw fail(400, "that list is empty: send a CSV with a link or a song and artist on each row");
  const codesOnly = !!input?.codesOnly;
  if (codesOnly && !input?.list) throw fail(400, "say which list to add the codes to");
  const l = input?.list ? listOf(String(input.list)) : createList({ name: input?.name || "Imported list", folder: input?.folder }, by);
  // a link, search words or a Spotify id already on the list is the same song; artist and title only fill in codes,
  // so two versions of a song with the same name can still both be added
  const same = new Map<string, Track>(), codes = new Map<string, Track>();
  const index = (t: Track) => { for (const k of keysOf(t)) (k.startsWith("n:") ? codes : same).set(k, t); };
  l.tracks.forEach(index);
  const named = new Map<string, number>(); // how many songs on the list answer to one artist and title
  for (const t of l.tracks) { const k = `n:${looseKey(t.artist, t.title)}`; named.set(k, (named.get(k) ?? 0) + 1); }
  let added = 0, skipped = 0, doubles = 0, coded = 0;
  for (const r of rows) {
    const t = newTrack(r, by);
    if (!t) { skipped += 1; continue; }
    const keys = keysOf(t);
    const nk = `n:${looseKey(t.artist, t.title)}`;
    const byName = (named.get(nk) ?? 0) === 1 ? codes.get(nk) : undefined;
    // a Spotify id or a link says which song exactly; search words or a name only when one song on the list has it
    const exact = keys.filter((k) => k.startsWith("s:") || k.startsWith("v:")).map((k) => same.get(k)).find(Boolean);
    const byWords = keys.filter((k) => k.startsWith("q:")).map((k) => same.get(k)).find(Boolean);
    const old = exact ?? (byWords && (named.get(nk) ?? 0) <= 1 ? byWords : undefined) ?? (byName && (!t.videoId || !byName.videoId || byName.videoId === t.videoId) ? byName : undefined);
    // 4. codes that disagree with the song's own are another recording's: nothing is filled
    const clash = !!old && ((!!old.isrc && !!t.isrc && old.isrc !== t.isrc) || (!!old.spotifyId && !!t.spotifyId && old.spotifyId !== t.spotifyId));
    if (old && !clash && (t.isrc || t.spotifyId) && ((!old.isrc && t.isrc) || (!old.spotifyId && t.spotifyId))) {
      old.isrc ||= t.isrc; old.spotifyId ||= t.spotifyId; old.updatedAt = now(); coded += 1; index(old);
      if (old.check && old.check.by !== "owner") old.check = null;
    }
    if (codesOnly) { if (!old) skipped += 1; continue; }
    if (keys.some((k) => same.has(k))) { doubles += 1; continue; }
    if (l.tracks.length >= maxOf(l)) { skipped += 1; continue; }
    index(t); l.tracks.push(t); added += 1;
    named.set(nk, (named.get(nk) ?? 0) + 1);
  }
  l.updatedAt = now();
  save();
  return { list: l, added, skipped, doubles, coded };
}
export function addTrack(listId: string, input: Rec, by: string) {
  const l = listOf(listId);
  if (l.tracks.length >= maxOf(l)) throw fail(409, `a list holds ${maxOf(l)} tracks; start another`);
  const t = newTrack(input ?? {}, by);
  if (!t) throw fail(400, "give it a YouTube link, or a song and an artist to search for");
  l.tracks.push(t); l.updatedAt = now(); save();
  if (l.running) kick(0);
  return t;
}
export function renameList(id: string, input: Rec) {
  const l = listOf(id);
  if ("name" in (input ?? {})) l.name = text(input.name, 120) || l.name;
  if ("folder" in (input ?? {})) l.folder = folderArg(input.folder); // tracks already saved stay where they are
  l.updatedAt = now(); save();
  return l;
}
/** Change a song's tags (and, until it's downloaded, its link or search). A saved MP3 is retagged and moved to match. */
export async function updateTrack(listId: string, trackId: string, input: Rec, opts: { fix?: boolean } = {}) {
  const l = listOf(listId), t = trackOf(l, trackId);
  // only what really changes (a field sent back with the value it has isn't a change, and isn't written into the MP3)
  const tags = Object.fromEntries(Object.entries(tagsFrom(input ?? {})).filter(([k, v]) => (t as Rec)[k] !== v)) as Partial<Track>;
  if (opts.fix && "url" in (input ?? {}) && t.state === "done" && input.url) {
    // a saved song given another link: Fix it from that video (the MP3 it replaces goes to Replaced songs)
    const link = linkOf(input.url);
    if (!link) throw fail(400, "that isn't a link to one YouTube video");
    if (link.id === t.videoId) throw fail(409, "that's the video this song came from already");
    queueFix(l, t, link);
    if (Object.keys(tags).length) Object.assign(t, tags);
    save(); kick(0);
    return t;
  }
  if ("url" in (input ?? {}) && t.state !== "done") {
    const link = linkOf(input.url);
    if (input.url && !link) throw fail(400, "that isn't a link to one YouTube video");
    Object.assign(t, link ? { url: link.url, videoId: link.id, found: "link", query: null } : { url: null, videoId: null, found: null });
    if (t.state === "failed") Object.assign(t, { state: "waiting", error: null });
  }
  if ("isrc" in (input ?? {}) || "spotifyId" in (input ?? {})) Object.assign(t, codesFrom({ isrc: input.isrc ?? t.isrc, spotifyId: input.spotifyId ?? t.spotifyId }));
  const was = Object.fromEntries(Object.keys(tags).map((k) => [k, (t as Rec)[k]])), wasQuery = t.query;
  if (t.state === "done" && t.file && Object.keys(tags).length) {
    settleTrim(l, t); settleRestore(l, t);
    if (t.trimming || t.restoring) throw fail(409, "a trim or restore of this song hasn't settled yet (is the NAS mounted?); try again in a moment");
    if (retagging.has(t.id)) throw fail(409, "its tags are being written; try again in a moment");
  }
  Object.assign(t, tags, { updatedAt: now() });
  if (!t.url && !t.videoId) t.query = text([t.artist, t.title].filter(Boolean).join(" - "), 200) || t.query;
  if (t.state === "done" && t.file && Object.keys(tags).length) {
    retagging.add(t.id);
    // a tag edit that couldn't be written leaves the row as it was too (so trying again writes it)
    try { await retag(l, t, Object.keys(tags)); }
    catch (e) { Object.assign(t, was); t.query = wasQuery; save(); throw e; }
    finally { retagging.delete(t.id); }
  }
  save();
  return t;
}
export function removeTrack(listId: string, trackId: string) {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (t.state === "downloading") throw fail(409, "it's downloading right now; take it off once it's done");
  if (retagging.has(t.id)) throw fail(409, "its tags are being written; try again in a moment");
  l.tracks = l.tracks.filter((x) => x.id !== trackId); l.updatedAt = now(); save();
  return { ok: true, kept: t.file };
}
export function removeList(id: string) {
  const l = listOf(id);
  if (l.tracks.some((t) => t.state === "downloading")) throw fail(409, "a track is downloading; pause the list and try again in a moment");
  if (l.tracks.some((t) => retagging.has(t.id))) throw fail(409, "a song's tags are being written; stop applying and try again in a moment");
  lists = lists.filter((x) => x.id !== id); save();
  return { ok: true };
}
export function start(id: string, opts: { retry?: boolean } = {}) {
  const l = listOf(id);
  if (opts.retry) for (const t of l.tracks) if (t.state === "failed") Object.assign(t, { state: "waiting", error: null, stage: null });
  if (!l.tracks.some((t) => t.state === "waiting")) throw fail(409, "nothing is waiting in this list");
  l.running = true; l.updatedAt = now(); save();
  kick(0);
  return summary(l);
}
export function stop(id: string) {
  const l = listOf(id);
  l.running = false; l.updatedAt = now();
  // Pause stops a song asked for again from Pages too (it waits on the list, as a Fix does, until Download all or Retry)
  for (const t of l.tracks) if (t.rush) delete t.rush;
  save();
  return summary(l);
}
export async function status() {
  const s = await shazamStatus();
  return {
    ytdlp: await T.installed(), ffmpeg: T.ffmpegOk(), saveTo: SAVE_TO, bitrate: BITRATE, maxMinutes: MAX_SECONDS / 60, gapSeconds: GAP_MS / 1000, busy: !!busy, spotify: spotifyReady(), trimFolder: TRIM_ORIGINALS,
    shazam: { ready: s.ready, error: s.error, replacedFolder: REPLACED, gapSeconds: SHAZAM_GAP_MS / 1000, pausedUntil: checkPausedUntil > Date.now() ? new Date(checkPausedUntil).toISOString() : null },
    albums: { waiting: detailsPause() },
  };
}

// ── the Shazam check and Fix ─────────────────────────────
/** Check with Shazam: every saved song on the list that hasn't been checked (again: every one the owner hasn't
 *  marked right herself), one at a time, from the MP3s already there. Nothing is downloaded. */
export async function startCheck(id: string, opts: { again?: boolean } = {}) {
  const l = listOf(id);
  const s = await shazamStatus();
  if (!s.ready) throw fail(409, s.error ?? "the Shazam check isn't set up on this machine");
  // a song that couldn't be checked last time is tried again; again: every one but those the owner marked right
  for (const t of l.tracks) if (t.state === "done" && (t.check?.state === "error" || t.check?.state === "moved" || (opts.again && t.check?.by !== "owner"))) t.check = null;
  if (!l.tracks.some(needsCheck)) throw fail(409, "every saved song on this list has been checked");
  l.checking = true; l.checkStartedAt = now(); l.updatedAt = now(); save();
  kickCheck(0);
  return summary(l);
}
export function stopCheck(id: string) {
  const l = listOf(id);
  l.checking = false; l.updatedAt = now(); save();
  return summary(l);
}
const needsCheck = (t: Track) => t.state === "done" && !!t.file && !t.check;
/** A saved song the check flagged and the owner hasn't settled: Needs a look, or Shazam didn't know it. */
export const flagged = (t: Track) => t.state === "done" && !!t.file && t.check?.by === "shazam" && (t.check.state === "look" || t.check.state === "unknown");

/** Put a saved song back in the queue to be found again (from `link`, else the next search result it hasn't tried). */
const retagging = new Set<string>(); // songs whose MP3 is being retagged and moved right now
function queueFix(l: MusicList, t: Track, link?: { url: string; id: string } | null, opts: { rush?: boolean } = {}) {
  if (t.state !== "done" || !t.file) throw fail(409, "only a saved song can be fixed");
  settleTrim(l, t); settleRestore(l, t);
  if (t.trimming || t.restoring) throw fail(409, "a trim or restore of this song hasn't settled yet (is the NAS mounted?); try again in a moment");
  if (retagging.has(t.id)) throw fail(409, "its tags are being written; try again in a moment");
  if (checkingNow?.track === t.id) throw fail(409, "it's being checked right now; try again in a moment");
  t.replacing = { file: t.file, url: t.url, videoId: t.videoId, found: t.found, videoTitle: t.videoTitle, channel: t.channel ?? null, duration: t.duration, check: t.check };
  if (t.videoId && !t.tried.includes(t.videoId)) t.tried.push(t.videoId);
  t.query ||= text([t.artist, t.title].filter(Boolean).join(" - "), 200) || null;
  Object.assign(t, link ? { url: link.url, videoId: link.id, found: "link" } : { url: null, videoId: null, found: null },
    { channel: null, state: "waiting", stage: null, progress: null, error: null, updatedAt: now() });
  // one song she asked for again goes first on its own; otherwise the list downloads (the fix waits its turn)
  if (opts.rush) t.rush = true; else l.running = true;
  l.updatedAt = now();
}
/** Find another: this one song, from the next search result. */
export function fixTrack(listId: string, trackId: string) {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (!t.query && !t.title) throw fail(409, "it needs a title and an artist to search for; paste a link instead");
  queueFix(l, t); save(); kick(0);
  return t;
}
/** Fix the ones that need a look: every song the check flagged (not ones the owner marked right). */
export function fixFlagged(id: string) {
  const l = listOf(id);
  const todo = l.tracks.filter((t) => flagged(t) && checkingNow?.track !== t.id && !retagging.has(t.id));
  if (!todo.length) throw fail(409, "no song on this list needs a look");
  for (const t of todo) queueFix(l, t);
  save(); kick(0);
  return { ...summary(l), fixing: todo.length };
}
/** An agent's Fix (music.fix): one song from a link or the next result, or every flagged one. */
export function fixFor(listId: string, input: Rec) {
  if (!input?.track) { if (input?.url) throw fail(400, "say which song (track) the link is for"); return fixFlagged(listId); }
  const l = listOf(listId), t = trackOf(l, String(input.track));
  if (!input.url) return fixTrack(listId, t.id);
  const link = linkOf(input.url);
  if (!link) throw fail(400, "that isn't a link to one YouTube video");
  if (link.id === t.videoId) throw fail(409, "that's the video this song came from already");
  queueFix(l, t, link); save(); kick(0);
  return t;
}
/** It's right: the owner listened and it's the song. */
export function confirmTrack(listId: string, trackId: string) {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (t.state !== "done" || !t.file) throw fail(409, "only a saved song can be marked right");
  t.check = { ...(t.check ?? { heard: null, expected: null, length: null, trimmed: null, exact: false }), state: "verified", reason: "You said it's right", by: "owner", at: now() };
  t.updatedAt = now(); save();
  return t;
}

// ── "Not this one" from Pages (Kira can say "not that one", pick another and press Retry) ──
/** Retry: this one song again, first in line, from the video she picked or pasted (`url`: kept whatever Shazam says,
 *  and flagged if it isn't the song), else Music's next best result (as Find another). A saved song is fixed (the old
 *  MP3 to Replaced songs, never deleted); one waiting or that didn't download takes the link, or searches again. Only
 *  this song goes: a list that isn't downloading stays as it is. */
export function retryTrack(listId: string, trackId: string, input: Rec = {}) {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (t.state === "downloading") throw fail(409, "it's downloading right now; wait for it to finish");
  if (t.state === "done" && t.check?.state === "moved") throw fail(409, "its MP3 was moved out of its folder by hand, so Music leaves it alone");
  if (t.state === "done" && !t.file) throw fail(409, "only a saved song can be fixed");
  const link = input?.url ? linkOf(input.url) : null;
  if (input?.url && !link) throw fail(400, "that isn't a link to one YouTube video");
  if (link && link.id === (t.state === "done" ? t.videoId : t.replacing?.videoId)) throw fail(409, "that's the video this song came from already");
  if (!link && !t.query && !t.title) throw fail(409, "it needs a title and an artist to search for; paste a link instead");
  if (t.state === "done") queueFix(l, t, link, { rush: true });
  else {
    if (link) Object.assign(t, { url: link.url, videoId: link.id, found: "link" });
    else {
      // Music's pick: a search that never picks a video that didn't download again (a link picked and not yet tried isn't
      // turned down: she only changed her mind)
      if (t.state === "failed" && t.videoId && !t.tried.includes(t.videoId)) t.tried.push(t.videoId);
      t.query ||= text([t.artist, t.title].filter(Boolean).join(" - "), 200) || null;
      Object.assign(t, { url: null, videoId: null, found: null });
    }
    Object.assign(t, { state: "waiting", stage: null, progress: null, error: null, rush: true, updatedAt: now() });
    l.updatedAt = now();
  }
  save(); kick(0);
  return t;
}
/** The videos she can pick from instead: YouTube's first ten for the song, the ones Music would try first (best first),
 *  then the rest as YouTube had them, each with why (official audio, a live version, 40 s off the song's length…). The
 *  video it has now (or is being replaced) isn't one of them; one tried before says so. Kept for ten minutes. */
const otherVideos = new Map<string, { key: string; at: number; out: Rec }>();
export async function othersFor(listId: string, trackId: string) {
  const l = listOf(listId), t = trackOf(l, trackId);
  const q = t.query || text([t.artist, t.title].filter(Boolean).join(" - "), 200);
  if (!q) throw fail(409, "it needs a title and an artist to search for; paste a link instead");
  const current = [t.videoId, t.replacing?.videoId].filter(Boolean) as string[];
  const key = [q, ...current, "|", ...t.tried].join("\n");
  const hit = otherVideos.get(t.id);
  if (hit && hit.key === key && Date.now() - hit.at < 10 * 60_000) return hit.out;
  if (!(await T.installed())) throw fail(409, "yt-dlp isn't installed on this machine, so YouTube can't be searched");
  const length = await realLength(song(t)).catch(() => null);
  const s = await T.ytdlp(["--flat-playlist", "--print", "%(id)s\t%(duration)s\t%(channel)s\t%(title)s", "--", `ytsearch10:${q}`], { timeoutMs: 90_000 });
  if (s.code !== 0) throw fail(502, T.explain(s.err || s.out));
  const want = { title: t.title || q, artist: t.artist, length };
  const found = parseSearch(s.out);
  const first = rankCandidates(found, want, [...current, ...t.tried]).map((c) => c.id);
  const all = scoreCandidates(found, want, current);
  const order = [...first, ...all.map((c) => c.id).filter((id) => !first.includes(id))];
  const videos = order.map((id) => all.find((c) => c.id === id)!).filter(Boolean).map((c) => ({
    id: c.id, url: `https://www.youtube.com/watch?v=${c.id}`, title: c.title, channel: c.channel.replace(/ - Topic$/i, "") || null, topic: / - Topic$/i.test(c.channel),
    duration: c.duration, why: c.why, pick: first.includes(c.id), tried: t.tried.includes(c.id),
  }));
  const out = { query: q, length, videos };
  otherVideos.set(t.id, { key, at: Date.now(), out });
  if (otherVideos.size > 200) otherVideos.delete(otherVideos.keys().next().value!);
  return out;
}
/** Where a song asked for again stands: "next" (downloading now, or first in line) or "after" (behind another song). */
export function turnOf(trackId: string): "next" | "after" {
  if (busy) return busy.track === trackId ? "next" : "after";
  const first = lists.flatMap((l) => l.tracks).find((x) => x.rush && x.state === "waiting");
  return !first || first.id === trackId ? "next" : "after";
}
/** Start the queue if a song is waiting its turn and nothing is on its way (Music switched off and on again, say). */
export function nudge() {
  if (!busy && !timer && lists.some((l) => l.running || l.tracks.some((t) => t.rush && t.state === "waiting"))) kick(0);
}

// ── where a song goes ────────────────────────────────────
// Names an iPod (FAT32), Windows, macOS and the NAS all accept
const safe = (s: string, max = 80) => (s.replace(/[\u0000-\u001f<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim().slice(0, max).replace(/[. ]+$/, "") || "");
function placeFor(t: Track) {
  const artist = safe(t.albumArtist || t.artist), album = safe(t.album);
  const dir = [artist || (album ? "Unknown Artist" : ""), album].filter(Boolean).join("/");
  const name = safe(t.title || t.videoTitle || "Untitled", 100) || "Untitled";
  return { dir, file: `${t.track ? `${String(t.track).padStart(2, "0")}. ` : ""}${name}.mp3` };
}
const libPath = (abs: string) => relative(config.library.root, abs).split(sep).join("/");

// ── where a list keeps its files: a Library folder, or a folder the owner added ──
/** The list's own folder, on disk. A folder list's is found again through Files every time (its workspace's rules). */
function rootOf(l: MusicList): string {
  if (!l.source) return library.writableFolder(l.folder).abs;
  const abs = files.resolveIn(files.wsOf(l.source.ws), l.source.path).abs;
  // the folder she added, and no other: Files' workspaces can be reordered, so the place is checked too
  if (l.source.abs && abs !== l.source.abs) throw new Error(`"${l.source.name}" now points somewhere else in Files: add the folder again`);
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error(`the folder "${l.source.name}" isn't there (is the NAS mounted?)`);
  // and the same place on disk: a folder swapped for a link to another one isn't hers
  if (l.source.real && realpathSync(abs) !== l.source.real) throw new Error(`"${l.source.name}" now leads somewhere else: add the folder again`);
  return abs;
}
/** Is `abs` (or, while it doesn't exist yet, the nearest folder above it that does) really inside `root`, links followed? */
function inside(root: string, abs: string) {
  const base = realpathSync(root);
  let p = abs;
  while (!existsSync(p) && p !== root && p.startsWith(root + sep)) p = p.slice(0, p.lastIndexOf(sep));
  const real = realpathSync(p);
  return real === base || real.startsWith(base + sep);
}
/** A file of the list's, on disk (a path inside a folder list's folder never leaves it, not even through a link). */
function absOf(l: MusicList, file: string): string {
  if (!l.source) return library.resolveAsset(file).abs;
  const root = rootOf(l), abs = resolve(root, file);
  if ((abs !== root && !abs.startsWith(root + sep)) || !inside(root, abs)) throw new Error("that path leaves the list's folder");
  return abs;
}
/** How the list stores a file it has on disk. */
const fileOf = (l: MusicList, abs: string) => (l.source ? relative(rootOf(l), abs).split(sep).join("/") : libPath(abs));
/** A folder inside the list's own (made if it isn't there). */
function dirIn(l: MusicList, rel: string): string {
  if (!l.source) return library.writableFolder([l.folder, rel].filter(Boolean).join("/")).abs;
  const root = rootOf(l), abs = resolve(root, rel || ".");
  if ((abs !== root && !abs.startsWith(root + sep)) || !inside(root, abs)) throw new Error("that folder leaves the list's folder");
  mkdirSync(abs, { recursive: true });
  if (!inside(root, abs)) throw new Error("that folder leaves the list's folder");
  return abs;
}
/** Move a file, across drives too (copy, check the size, then remove the original). */
async function moveFile(from: string, to: string) {
  try { await T.settleRename(from, to); }
  catch (e: any) {
    if (e?.code !== "EXDEV") throw e;
    copyFileSync(from, to);
    if (statSync(to).size !== statSync(from).size) { rmSync(to, { force: true }); throw new Error("the copy came out a different size; the original is untouched"); }
    unlinkSync(from);
  }
}
/** Is the list's storage there (the NAS mounted)? */
const online = (l: MusicList) => { try { return l.source ? !!rootOf(l) : existsSync(config.library.root); } catch { return false; } };
/** Where a song goes in its list: Kira's own layout, a folder list and the Library alike ("03. Title.mp3"; the
 *  Library's was "03 Title.mp3" until 2026-11-24, and a song already saved that way keeps its name until Music next
 *  moves it); a second disc's songs come after the first's ("2-01. Title.mp3"). */
const placeIn = (_l: MusicList, t: Track) => {
  const p = placeFor(t);
  let file = p.file;
  if (t.track && t.disc && t.disc > 1) file = `${t.disc}-${file}`;
  return { ...p, file };
};
function freeName(dir: string, file: string) {
  const stem = file.replace(/\.mp3$/, "");
  let name = file;
  for (let n = 2; existsSync(join(dir, name)); n++) name = `${stem} (${n}).mp3`;
  return join(dir, name);
}
/** A free name, held at once by an empty file of ours ("wx" never opens one that's there), so a song moved there can
 *  only ever replace that placeholder, never another MP3 that took the name meanwhile. */
function holdName(dir: string, file: string) {
  const stem = file.replace(/\.mp3$/, "");
  for (let n = 1; n < 1000; n++) {
    const to = join(dir, n === 1 ? file : `${stem} (${n}).mp3`);
    try { closeSync(openSync(to, "wx")); return to; } catch (e: any) { if (e?.code !== "EEXIST") throw e; }
  }
  throw new Error("no free name for it in that folder");
}
/** Our placeholder, if the move into it didn't happen (it's still empty): taken away. */
const dropHold = (to: string) => { try { if (statSync(to).size === 0) unlinkSync(to); } catch {} };
/** A move to an album folder that a restart cut off: the row points at wherever the MP3 is. Left for later while the
 *  list's folder isn't there (the NAS away), so it isn't lost. */
function settleMoves(l: MusicList, gone = false) {
  for (const t of l.tracks) if (t.moveFrom && !retagging.has(t.id)) {
    try {
      const at = absOf(l, t.file!);
      if (existsSync(at) && statSync(at).size > 0) { t.moveFrom = null; continue; }
      if (existsSync(absOf(l, t.moveFrom))) { dropHold(at); t.file = t.moveFrom; t.moveFrom = null; continue; }
      // neither is there: the share may be away (an unmounted one is an empty folder, or one the OS made folders in), so
      // it's kept, unless a whole walk of the folder found its songs (gone): then it's where it was, and shows as Moved
      if (gone) { t.file = t.moveFrom; t.moveFrom = null; }
    } catch {}
  }
}
const metaArgs = (t: Track, url: string | null) => [
  "-metadata", `title=${t.title || t.videoTitle || ""}`, "-metadata", `artist=${t.artist}`, "-metadata", `album=${t.album}`,
  "-metadata", `album_artist=${t.albumArtist}`, "-metadata", `track=${t.track ?? ""}`, "-metadata", `disc=${t.disc ?? ""}`,
  "-metadata", `date=${t.year}`, "-metadata", `genre=${t.genre}`, "-metadata", `comment=${url ? `From ${url}` : ""}`,
];
const ID3 = ["-id3v2_version", "3", "-write_id3v1", "1"];

/** New tags into a saved MP3 (the cover and the sound untouched), then move it to where those tags say it goes. */
const TAG_KEY: Record<string, string> = { title: "title", artist: "artist", album: "album", albumArtist: "album_artist", track: "track", disc: "disc", year: "date", genre: "genre" };
async function retag(l: MusicList, t: Track, changed: string[]) {
  const abs = absOf(l, t.file!);
  if (!existsSync(abs)) throw fail(404, `the MP3 isn't at ${t.file} any more (moved by hand?), so its tags weren't changed`);
  const tmp = abs.replace(/\.mp3$/i, `.retag-${newId()}.mp3`);
  // only the tags she changed are written, by server/id3.ts: every other frame (her comments, ratings and play counts,
  // pictures, "1/11", a full date, the ISRC) is kept byte for byte; a tag it won't edit is refused, the MP3 untouched
  const fields: TextFields = {};
  for (const k of changed) if (TAG_KEY[k]) (fields as Rec)[k] = (t as Rec)[k] === null || (t as Rec)[k] === undefined ? "" : String((t as Rec)[k]);
  const MAX_RETAG_BYTES = 64 * 1024 ** 2;
  let fh: import("node:fs/promises").FileHandle | null = null;
  let rawBytes: Buffer;
  try {
    fh = await openFile(abs, SAFE_OPEN_FLAGS);
    const st = await fh.stat();
    if (!st.isFile() || st.nlink !== 1) throw fail(409, "that MP3 isn't a plain file, so its tags weren't changed");
    if (st.size > MAX_RETAG_BYTES) throw fail(413, "that MP3 is too large to retag here");
    const got = await readExact(fh, st.size, 0);
    if (!got) throw fail(409, "couldn't read the full MP3 to update its tags");
    rawBytes = got;
  } finally { if (fh) try { await fh.close(); } catch {} }
  let out: Buffer;
  try { out = setText(rawBytes, fields); }
  catch (e) { if (e instanceof Id3Error) throw fail(409, `its tags weren't changed: ${e.message}`); throw e; }
  writeFileSync(tmp, out);
  try { await T.settleRename(tmp, abs); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  // it moves only when a tag that decides where it goes changed (a genre or a year leaves it where it is)
  if (!changed.some((k) => ["title", "artist", "albumArtist", "album", "track"].includes(k))) return;
  const p = placeIn(l, t), want = dirIn(l, p.dir);
  if (join(want, p.file) !== abs) {
    const to = holdName(want, p.file);
    try { await T.settleRename(abs, to); } catch (e) { dropHold(to); throw e; }
    t.file = fileOf(l, to);
  }
}

// ── downloading, one track at a time ─────────────────────
let busy: { list: string; track: string } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
function kick(delayMs = GAP_MS) {
  if (timer || busy) return;
  timer = setTimeout(() => { timer = null; void next(); }, delayMs);
  timer.unref?.();
}
async function next() {
  if (busy || !features.on("music")) return;
  // a song she asked for again (Retry in Pages) goes first, on whichever list it is
  for (const l of lists) {
    const t = l.tracks.find((x) => x.rush && x.state === "waiting");
    if (!t) continue;
    busy = { list: l.id, track: t.id };
    try { await fetchTrack(l, t); } finally { busy = null; save(); kick(); }
    return;
  }
  for (const l of lists.filter((x) => x.running)) {
    const t = l.tracks.find((x) => x.state === "waiting");
    if (!t) { // this list is through
      l.running = false; save();
      const c = counts(l), k = checks(l);
      const look = k.look + k.unknown;
      notify({ category: "studio", title: `Music: ${l.name} is done`, body: `${c.done} saved${c.failed ? `, ${c.failed} didn't download` : ""}${look ? `, ${look} need a look` : ""}`, url: "/?view=music", key: `music:${l.id}:${l.updatedAt}` });
      continue;
    }
    busy = { list: l.id, track: t.id };
    try { await fetchTrack(l, t); } finally { busy = null; save(); kick(); }
    return;
  }
}
const set = (t: Track, x: Partial<Track>, store = true) => { Object.assign(t, x, { updatedAt: now() }); if (store) save(); };
const song = (t: Track) => ({ title: t.title, artist: t.artist, isrc: t.isrc });
/** The song a download should be: the list's title and artist, else what YouTube says (as the MP3 will be tagged). */
function songFor(t: Track, info: Rec) {
  const guess = splitTitle(String(info.title ?? ""));
  return {
    title: t.title || text(info.track) || guess.title,
    artist: t.artist || text(info.artist ?? (Array.isArray(info.artists) ? info.artists.join(", ") : "")) || guess.artist || text(String(info.channel ?? info.uploader ?? "").replace(/ - Topic$/, "")),
    isrc: t.isrc,
  };
}
const asCheck = (v: Verdict, by: Check["by"] = "shazam"): Check => ({ ...v, by, at: now() });

/** The videos to try for a song: its link, or the best of YouTube's first ten results (TRIES of them). */
async function candidates(t: Track) {
  if (t.url) return [{ url: t.url, id: t.videoId, why: [] as string[] }];
  const want = { title: t.title || t.query || "", artist: t.artist, length: await realLength(song(t)).catch(() => null) };
  const s = await T.ytdlp(["--flat-playlist", "--print", "%(id)s\t%(duration)s\t%(channel)s\t%(title)s", "--", `ytsearch10:${t.query}`], { timeoutMs: 90_000 });
  if (s.code !== 0) throw new Error(T.explain(s.err || s.out));
  const ranked = rankCandidates(parseSearch(s.out), want, t.tried);
  if (!ranked.length) throw new Error(t.tried.length ? `YouTube has nothing else for "${t.query}" that could be the song` : `YouTube found nothing for "${t.query}"`);
  return ranked.slice(0, TRIES).map((c) => ({ url: `https://www.youtube.com/watch?v=${c.id}`, id: c.id, why: c.why }));
}

type Got = { url: string; id: string | null; dir: string; sound: string; info: Rec; names: string[]; verdict: Verdict | null; asked?: string };
const askedOf = (w: { title: string; artist: string; isrc?: string | null }) => `${w.title}\n${w.artist}\n${w.isrc ?? ""}`;
/** One video into its own scratch folder: probed (a song, not a stream or a concert), its sound and cover downloaded. */
async function download(t: Track, c: { url: string; id: string | null }, dir: string, step: string): Promise<Got> {
  set(t, { stage: `Checking the video${step}`, progress: null });
  const probe = await T.ytdlp(["-J", "-f", "bestaudio/best", "--", c.url], { timeoutMs: 3 * 60_000, maxOut: 64 * 1024 ** 2 });
  if (probe.code !== 0) throw new Error(T.explain(probe.err || probe.out));
  let info: Rec;
  try { info = JSON.parse(probe.out); } catch { throw new Error("yt-dlp's answer about the video wasn't readable"); }
  if (info?._type === "playlist") throw new Error("that link is a playlist; give one song");
  if (["is_live", "is_upcoming"].includes(info.live_status)) throw new Error("that's a live stream, not a song");
  if (Number.isFinite(info.duration) && info.duration > MAX_SECONDS) throw new Error(`it's ${P.clock(info.duration)} long, longer than a song (the cap is ${MAX_SECONDS / 60} minutes)`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  set(t, { stage: `Downloading${step}`, progress: 0 });
  const r = await T.ytdlp([
    "-f", "bestaudio/best", "--match-filters", `!is_live & duration <= ${MAX_SECONDS}`, "--max-filesize", "500M",
    "--write-thumbnail", "--no-write-subs", "--no-mtime", "--newline", "--progress-delta", "0.5", "--progress-template", P.PROGRESS_TEMPLATE,
    "-P", dir, "-P", `temp:${dir}`, "-o", "audio.%(ext)s", "-o", "thumbnail:cover.%(ext)s", "--", c.url,
  ], { timeoutMs: 30 * 60_000, onLine: (line) => { const p = P.parseProgress(line); if (p && p.kind !== "post" && p.total && p.done !== null) set(t, { progress: Math.min(0.99, p.done / p.total) }, false); } });
  if (r.code !== 0) throw new Error(T.explain(`${r.err}\n${r.out}`));
  const names = readdirSync(dir);
  const sound = names.find((n) => /^(audio|video)\.[a-z0-9]{2,5}$/i.test(n) && !/\.part$/.test(n));
  if (!sound) throw new Error("yt-dlp finished but no sound file came out");
  return { url: c.url, id: c.id ?? info.id ?? null, dir, sound: join(dir, sound), info, names, verdict: null };
}

async function fetchTrack(l: MusicList, t: Track) {
  let staging = "";
  const fixing = t.replacing;
  try {
    set(t, { state: "downloading", stage: "Finding it", progress: null, error: null });
    if (!(await T.installed())) throw new Error("yt-dlp isn't installed on this machine, so nothing can be downloaded");
    if (!T.ffmpegOk()) throw new Error("ffmpeg isn't installed on this machine, so the MP3 can't be made");
    const checking = (await shazamStatus()).ready;
    staging = join(rootOf(l), `.music-${t.id}`);
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    // the link given, or the best few of a search; each downloaded and (with the check) heard before it's kept
    const searched = !t.url;
    const cands = await candidates(t);
    const got: Got[] = [];
    let chosen: Got | null = null, lastError: Error | null = null;
    for (const [i, c] of cands.entries()) {
      const step = cands.length > 1 ? ` (try ${i + 1} of ${cands.length})` : "";
      let g: Got;
      try { g = await download(t, c, join(staging, `c${i}`), step); }
      catch (e: any) { lastError = e; if (cands.length === 1) throw e; continue; }
      got.push(g);
      if (!checking) { chosen = g; break; }
      set(t, { stage: `Listening${step}`, progress: null });
      const want = songFor(t, g.info);
      g.asked = askedOf(want);
      try { g.verdict = want.title ? await checkSound(g.sound, want, `${t.id}-${g.id ?? "link"}`) : null; }
      catch (e: any) { if (e instanceof Busy) { chosen = g; break; } g.verdict = null; lastError = e; }
      if (g.verdict?.state === "verified") { chosen = g; break; }
      if (g.id && searched && !t.tried.includes(g.id)) t.tried.push(g.id);
    }
    if (!chosen && fixing && t.found !== "link") {
      // nothing better: the song stays as it was, with what was tried (a link pasted in is kept whatever Shazam says)
      const best = got.find((g) => g.verdict) ?? null;
      const reason = got.length ? `Tried ${got.length} other${got.length === 1 ? "" : "s"}; none was the song${best ? ` (${best.verdict!.reason})` : ""}` : `Couldn't find another: ${lastError?.message ?? "nothing came down"}`;
      await keepOld(l, t, fixing, reason);
      return;
    }
    chosen ??= got[0] ?? null; // not verified: the best result, kept and marked Needs a look
    if (!chosen) throw lastError ?? new Error("nothing came down");
    const info = chosen.info;
    // fill what the list left blank from what YouTube knows (YouTube Music gives track, artist and album)
    const vt = String(info.title ?? "");
    const guess = splitTitle(vt);
    set(t, {
      url: chosen.url, videoId: chosen.id, found: t.found ?? "search",
      videoTitle: vt || null, channel: text(String(info.channel ?? info.uploader ?? "")) || null, duration: Number.isFinite(info.duration) ? info.duration : null,
      title: t.title || text(info.track) || guess.title || vt, artist: t.artist || text(info.artist ?? (Array.isArray(info.artists) ? info.artists.join(", ") : "")) || guess.artist || text(String(info.channel ?? info.uploader ?? "").replace(/ - Topic$/, "")),
      album: t.album || text(info.album), year: t.year || yearOf(info.release_year ?? info.release_date ?? ""), genre: t.genre || text(Array.isArray(info.genres) ? info.genres[0] : info.genre ?? ""),
    });
    set(t, { stage: "Making the MP3", progress: null });
    const art = chosen.names.find((n) => /^cover\.(jpe?g|webp|png|avif)$/i.test(n));
    let cover = "";
    if (art) {
      try {
        // square, 500 px, baseline (not progressive): what an iPod Classic shows; read from memory so nothing stays open
        cover = join(staging, "cover-500.jpg");
        await sharp(readFileSync(join(chosen.dir, art))).resize(500, 500, { fit: "cover" }).flatten({ background: "#000" }).jpeg({ quality: 88, progressive: false, mozjpeg: false }).toFile(cover);
      } catch { cover = ""; }
    }
    const mp3 = join(staging, "song.mp3");
    const enc = await T.ffmpeg([
      "-i", chosen.sound, ...(cover ? ["-i", cover, "-map", "0:a:0", "-map", "1:0", "-c:v", "copy", "-disposition:v:0", "attached_pic", "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)"] : ["-map", "0:a:0"]),
      "-c:a", "libmp3lame", "-b:a", `${BITRATE}k`, "-ar", "44100", "-ac", "2", ...ID3, ...metaArgs(t, t.url), mp3,
    ], 20 * 60_000);
    if (enc.code !== 0 || !existsSync(mp3) || statSync(mp3).size < 1000) { console.error(`bwos: music: the MP3 couldn't be made (${enc.err.trim().split("\n").pop()?.slice(0, 300) || `exit ${enc.code}`})`); throw new Error("the MP3 couldn't be made"); } // (the encoder's own words: the log, never the song's row)
    set(t, { stage: "Saving" });
    // a Fix: the MP3 it replaces goes to Replaced songs first (never deleted), so the new one takes its name
    if (fixing) await putAside(l, t, fixing);
    const p = placeIn(l, t), dir = dirIn(l, p.dir);
    const final = freeName(dir, p.file);
    await T.settleRename(mp3, final);
    // the album's picture next to its songs as cover.jpg (Jellyfin and most players look for it); never over one that's there
    if (cover && t.album && !existsSync(join(dir, "cover.jpg"))) { try { copyFileSync(cover, join(dir, "cover.jpg")); } catch {} }
    const path = fileOf(l, final);
    if (!l.source) try { library.setMeta(path, { source: t.url!, createdAt: now(), agent: t.addedBy !== "owner" && t.addedBy !== "bruce" ? t.addedBy : undefined }); } catch {}
    // renamed (or given a code) while Shazam was listening: the verdict was about another song, so it's checked again later
    const check = chosen.verdict && chosen.asked === askedOf(songFor(t, chosen.info)) ? asCheck(chosen.verdict) : null;
    if (check && check.state !== "verified" && got.length > 1) check.reason = `Tried ${got.length}; none was clearly the song. This one: ${check.reason}`;
    set(t, { state: "done", stage: null, progress: 1, file: path, doneAt: now(), check, replacing: null, trim: null }); // a new MP3: not trimmed
  } catch (e: any) {
    if (fixing) await keepOld(l, t, fixing, `Couldn't fix it: ${String(e?.message ?? e).slice(0, 200)}`).catch((x) => set(t, { state: "failed", stage: null, progress: null,
      error: `The old MP3 is in ${fixing.aside ?? REPLACED} and couldn't be put back (${String(x?.message ?? x).slice(0, 160)}); Retry failed tries the fix again` }));
    else set(t, { state: "failed", stage: null, progress: null, error: String(e?.message ?? e).slice(0, 400) });
  } finally {
    if (t.rush && t.state !== "waiting") delete t.rush; // its turn came (saved by next()); one asked for again meanwhile stays first
    // our own scratch folder only; a share that's slow to let go gets a few tries
    if (staging && staging.endsWith(`${sep}.music-${t.id}`)) for (let i = 0; i < 6 && existsSync(staging); i++) { try { rmSync(staging, { recursive: true, force: true }); } catch { await new Promise((r) => setTimeout(r, 500 * (i + 1))); } }
  }
}
/** A replaced MP3 into Replaced songs/<the same Artist/Album folders>, under a free name, its new place saved first so a
 *  failure (or a restart) after it can put it back. Gone already: nothing to do. */
async function putAside(l: MusicList, t: Track, fixing: NonNullable<Track["replacing"]>) {
  const file = fixing.file;
  let abs: string;
  try { abs = absOf(l, file); } catch { return; }
  if (!existsSync(abs)) return;
  const parts = file.split("/"), name = parts.pop()!;
  // its Artist/Album folders inside the list's folder (the last two, if it's somewhere else now); a folder list's files
  // are already paths inside its folder. Replaced songs is in the Library either way.
  const inList = l.source ? parts : file.startsWith(`${l.folder}/`) ? parts.slice(l.folder.split("/").length) : parts.slice(-2);
  const keep = inList.join("/");
  const dir = library.writableFolder([REPLACED, keep].filter(Boolean).join("/")).abs;
  const to = freeName(dir, name);
  fixing.aside = libPath(to); t.replacing = fixing; save();
  await moveFile(abs, to);
}
/** A Fix that found nothing better, or failed: the song as it was, its MP3 brought back from Replaced songs if it went there. */
async function keepOld(l: MusicList, t: Track, fixing: NonNullable<Track["replacing"]>, reason: string) {
  let file = fixing.file, check: Check | null = fixing.check ? { ...fixing.check, reason, at: now() } : null;
  const at = (p: string) => { try { return library.resolveAsset(p).abs; } catch { return ""; } };
  // nothing is moved while the list's folder isn't there: the song waits, `replacing` kept, for Retry failed
  if (!online(l)) throw new Error("the list's folder isn't there (is the NAS mounted?)");
  if (fixing.aside && !existsSync(config.library.root)) throw new Error("the Library isn't there, where the old MP3 was put (is the NAS mounted?)");
  const home = absOf(l, fixing.file), aside = fixing.aside ? at(fixing.aside) : "";
  if (existsSync(home) && aside && existsSync(aside)) check = null; // the replacement made it in before a restart; the old one stays in Replaced songs
  else if (!existsSync(home)) {
    if (aside && existsSync(aside)) {
      // back where it was (a free name there, if something took it meanwhile); a failure throws and the song keeps `replacing`
      const dir = home.slice(0, home.lastIndexOf(sep));
      mkdirSync(dir, { recursive: true });
      const back = freeName(dir, home.slice(home.lastIndexOf(sep) + 1));
      const keepAs = fileOf(l, back);
      await moveFile(aside, back);
      file = keepAs;
    } else if (!online(l)) throw new Error("the list's folder isn't there (is the NAS mounted?)");
    else check = { state: "moved", reason: "Its MP3 isn't in its folder or in Replaced songs any more", by: "shazam", at: now(), heard: null, expected: null, length: null, trimmed: null, exact: false };
  }
  set(t, { state: "done", stage: null, progress: null, error: null, file, url: fixing.url, videoId: fixing.videoId, found: fixing.found, videoTitle: fixing.videoTitle, channel: fixing.channel ?? null, duration: fixing.duration,
    check, replacing: null });
}

// ── checking what's saved, one song at a time (Shazam is spaced out in music-check.ts) ──
let checkingNow: { list: string; track: string } | null = null;
let checkTimer: ReturnType<typeof setTimeout> | null = null;
let checkPausedUntil = 0;
function kickCheck(delayMs = 0) {
  if (checkTimer || checkingNow) return;
  checkTimer = setTimeout(() => { checkTimer = null; void nextCheck(); }, Math.max(delayMs, checkPausedUntil - Date.now(), 0));
  checkTimer.unref?.();
}
async function nextCheck() {
  if (checkingNow || !features.on("music")) return;
  // the list whose check was started last goes first, so a few songs to recheck don't wait behind thousands
  for (const l of lists.filter((x) => x.checking).sort((a, b) => String(b.checkStartedAt ?? "").localeCompare(String(a.checkStartedAt ?? "")))) {
    const t = l.tracks.find((x) => needsCheck(x) && !(busy?.track === x.id) && !retagging.has(x.id));
    // a song whose album details are being written right now is checked once that's done
    if (!t && l.tracks.some((x) => needsCheck(x) && retagging.has(x.id))) return kickCheck(2000);
    if (!t) {
      l.checking = false; save();
      const k = checks(l);
      notify({ category: "studio", title: `Music: ${l.name} is checked`, body: `${k.verified} verified with Shazam${k.look ? `, ${k.look} need a look` : ""}${k.unknown ? `, ${k.unknown} Shazam didn't know` : ""}${k.moved ? `, ${k.moved} moved` : ""}`, url: "/?view=music", key: `music-check:${l.id}:${l.updatedAt}` });
      continue;
    }
    checkingNow = { list: l.id, track: t.id };
    try { await checkTrack(l, t); }
    catch (e) {
      if (e instanceof Busy) {
        // Shazam still says slow down after a wait: back off 5 minutes, then carry on where it stopped
        checkPausedUntil = Date.now() + 5 * 60_000;
        notify({ category: "studio", title: "Music: the Shazam check is waiting", body: `${/Library/.test((e as Error).message) ? "The Library isn't there (the NAS?)" : "Shazam asked us to slow down"}; it carries on in 5 minutes`, url: "/?view=music", key: "music-check-busy", windowMs: 60 * 60_000 });
      }
    } finally { checkingNow = null; save(); kickCheck(); }
    return;
  }
}
async function checkTrack(l: MusicList, t: Track) {
  if (!online(l)) throw new Busy("the Library isn't there (is the NAS mounted?)");
  let abs = "";
  try { abs = absOf(l, t.file!); } catch {}
  if (!abs || !existsSync(abs)) {
    t.check = { state: "moved", reason: "The MP3 isn't where this list saved it (moved by hand?), so it wasn't checked", by: "shazam", at: now(), heard: null, expected: null, length: null, trimmed: null, exact: false };
    return;
  }
  const before = t.check, file = t.file, asked = `${t.title}\n${t.artist}\n${t.isrc}`;
  const still = () => t.check === before && t.file === file && t.state === "done" && `${t.title}\n${t.artist}\n${t.isrc}` === asked;
  try { const v = asCheck(await checkSound(abs, song(t), `${t.id}-${t.videoId ?? "file"}`)); if (still()) t.check = v; }
  catch (e: any) {
    if (e instanceof Busy) throw e;
    if (still()) t.check = { state: "error", reason: `It couldn't be checked: ${String(e?.message ?? e).slice(0, 200)}`, by: "shazam", at: now(), heard: null, expected: null, length: null, trimmed: null, exact: false };
  }
  t.updatedAt = now();
}

// ── album details: looked up into a preview, then applied (tags, cover, Album Artist/Album/03. Title.mp3) ──
const needsDetails = (t: Track) => t.state === "done" && !!t.file && !t.details && !t.detailsAt && t.check?.state !== "moved";
/** "Find album details": every saved song on the list not looked up yet (again: all of them but ones queued to apply). */
export function startDetails(id: string, opts: { again?: boolean } = {}) {
  const l = listOf(id);
  if (opts.again) for (const t of l.tracks) if (!t.applyDetails) { t.detailsAt = null; t.details = null; }
  for (const t of l.tracks) missed.delete(t.id);
  if (!l.tracks.some(needsDetails)) throw fail(409, "every saved song on this list has been looked up");
  l.detailing = true; l.updatedAt = now(); save();
  kickDetails(0);
  return { ...summary(l), spotify: spotifyReady() };
}
export function stopDetails(id: string) { const l = listOf(id); l.detailing = false; save(); return summary(l); }
/** "Leave as is": this song's details are dropped and it isn't looked up again (until Find again). */
export function skipDetails(listId: string, trackId: string) {
  const l = listOf(listId), t = trackOf(l, trackId);
  if (t.applyDetails) throw fail(409, "it's being applied right now");
  t.details = null; t.detailsAt = now(); t.updatedAt = now(); save();
  return t;
}
let detailsBusy = false, detailsTimer: ReturnType<typeof setTimeout> | null = null, detailsTimerAt = 0;
// waiting before the next lookup: Spotify's Retry-After, or Spotify or Deezer not answering (a minute, doubling to 30)
let detailsWait: { until: number; why: string } | null = null, detailsMisses = 0;
// a song whose lookup didn't come waits on its own (10 minutes, doubling) while the others go first; after 5 tries it's
// marked looked up with why under its row (Find again tries it again)
const missed = new Map<string, { n: number; until: number }>();
function kickDetails(delayMs = 300) {
  if (detailsBusy) return;
  const wait = Math.max(delayMs, (detailsWait?.until ?? 0) - Date.now(), 0);
  // a sooner turn (another list started while one waits out a song's backoff) replaces the later one
  if (detailsTimer) { if (Date.now() + wait >= detailsTimerAt) return; clearTimeout(detailsTimer); }
  detailsTimerAt = Date.now() + wait;
  detailsTimer = setTimeout(() => { detailsTimer = null; void nextDetails(); }, wait);
  detailsTimer.unref?.();
}
/** One song at a time (Spotify takes one track a call from apps in development mode). A song nobody has is marked
 *  looked up with no details; one that couldn't be looked up (Spotify said wait, a service didn't answer) is tried again. */
async function nextDetails() {
  if (detailsBusy || !features.on("music")) return;
  // the first list with a song to look up now; one whose songs are all waiting their turn doesn't hold up the next
  let l: MusicList | undefined, t: Track | undefined, soonest = Infinity;
  for (const x of lists.filter((y) => y.detailing)) {
    const todo = x.tracks.filter(needsDetails);
    if (!todo.length) {
      x.detailing = false; save();
      const ready = x.tracks.filter((y) => y.details).length;
      notify({ category: "studio", title: `Music: ${x.name} has its album details`, body: `${ready} song${ready === 1 ? "" : "s"} ready to apply`, url: "/?view=music", key: `music-details:${x.id}:${x.updatedAt}` });
      continue;
    }
    const now_ = Date.now(), next = todo.find((y) => (missed.get(y.id)?.until ?? 0) <= now_);
    if (next) { l = x; t = next; break; }
    soonest = Math.min(soonest, ...todo.map((y) => missed.get(y.id)!.until));
  }
  if (!l || !t) {
    if (!lists.some((y) => y.detailing)) detailsWait = null;
    if (soonest < Infinity) kickDetails(soonest - Date.now());
    return;
  }
  detailsBusy = true;
  const asked = `${t.title}\n${t.artist}\n${t.album}\n${t.spotifyId}\n${t.file}`;
  try {
    const d = await lookupOne({ id: t.id, title: t.title, artist: t.artist, album: t.album, isrc: t.isrc, spotifyId: t.spotifyId });
    // the song changed while it was looked up (a tag edit, a Fix): it's looked up again from what it is now
    if (`${t.title}\n${t.artist}\n${t.album}\n${t.spotifyId}\n${t.file}` === asked && needsDetails(t)) { t.details = d; t.detailsAt = now(); if (t.error?.startsWith("Album details couldn't")) t.error = null; }
    detailsWait = null; detailsMisses = 0; missed.delete(t.id);
    l.updatedAt = now(); save();
  } catch (e: any) {
    const why = String(e?.message ?? e).slice(0, 200);
    if (e instanceof SlowDown) detailsWait = { until: Date.now() + e.seconds * 1000, why: "Spotify asked us to slow down" };
    else if (e instanceof SpotifyError && (e.code === 401 || e.code === 403)) {
      // the app's ID and secret weren't taken, or Spotify won't let this app read the catalog: nothing more is asked
      l.detailing = false; detailsWait = null; save();
      notify({ category: "studio", title: `Music: album details stopped`, body: `Spotify: ${why}`, url: "/?view=music", key: `music-details-stop:${l.id}` });
      console.error(`bwos: music: album details stopped (${why})`);
    } else {
      // this song waits on its own; three in a row not coming means the service is down: everything waits
      const m = { n: (missed.get(t.id)?.n ?? 0) + 1, until: 0 };
      m.until = Date.now() + 10 * 60_000 * 2 ** (m.n - 1);
      missed.set(t.id, m);
      if (m.n >= 5) { missed.delete(t.id); t.detailsAt = now(); t.details = null; t.error = `Album details couldn't be looked up: ${why}`; save(); }
      if (++detailsMisses >= 3) detailsWait = { until: Date.now() + Math.min(60_000 * 2 ** (detailsMisses - 3), 30 * 60_000), why: `${/deezer/i.test(why) ? "Deezer" : "Spotify"} isn't answering` };
      console.error(`bwos: music: album details didn't come (${why})`);
    }
    if (detailsWait && detailsWait.until - Date.now() > 5 * 60_000) notify({ category: "studio", title: "Music: album details are waiting", body: `${detailsWait.why}; it carries on by itself ${new Date(detailsWait.until).toLocaleString("en-US", { ...(detailsWait.until - Date.now() > 12 * 3600_000 ? { weekday: "short" } : {}), hour: "numeric", minute: "2-digit", timeZone: config.jot?.timezone ?? "America/Los_Angeles" })}`, url: "/?view=music", key: "music-details-wait", windowMs: 60 * 60_000 });
  } finally { detailsBusy = false; }
  kickDetails();
}
/** Why album details are waiting, and until when (for the page). */
export const detailsPause = () => (detailsWait && detailsWait.until > Date.now() ? { until: new Date(detailsWait.until).toISOString(), why: detailsWait.why } : null);

/** "Apply album details": the songs given (or every one that has details) are queued and written one at a time. */
export function startApply(id: string, input: Rec = {}) {
  const l = listOf(id);
  const only = Array.isArray(input?.tracks) ? new Set(input.tracks.map(String)) : null;
  let n = 0;
  for (const t of l.tracks) if (t.details && t.state === "done" && (!only || only.has(t.id))) { t.applyDetails = true; t.error = null; n++; }
  if (!n) throw fail(409, "no song here has album details to apply");
  if (!l.applying) l.applied = { done: 0, failed: 0 };
  l.applying = true; l.updatedAt = now(); save();
  kickApply(0);
  return { ...summary(l), queued: n };
}
export function stopApply(id: string) { const l = listOf(id); l.applying = false; for (const t of l.tracks) t.applyDetails = false; save(); return summary(l); }
let applyBusy = false, applyTimer: ReturnType<typeof setTimeout> | null = null;
function kickApply(delayMs = 200) {
  if (applyTimer || applyBusy) return;
  applyTimer = setTimeout(() => { applyTimer = null; void nextApply(); }, delayMs);
  applyTimer.unref?.();
}
async function nextApply() {
  if (applyBusy || !features.on("music")) return;
  const l = lists.find((x) => x.applying);
  if (!l) return;
  // a song being fixed meanwhile (downloading again) leaves the queue with its details kept; one being retagged or
  // checked by Shazam right now waits its turn
  settleMoves(l);
  for (const x of l.tracks) if (x.applyDetails && (x.state !== "done" || !x.file || !x.details || x.replacing)) x.applyDetails = false;
  const t = l.tracks.find((x) => x.applyDetails && !retagging.has(x.id) && checkingNow?.track !== x.id);
  if (!t) {
    if (l.tracks.some((x) => x.applyDetails)) return kickApply(2000);
    l.applying = false; save();
    const r = l.applied ?? { done: 0, failed: 0 };
    notify(r.done || !r.failed
      ? { category: "studio", title: `Music: ${l.name}'s album details are in`, body: `${r.done} song${r.done === 1 ? "" : "s"} updated (tags, covers, folders)${r.failed ? `; ${r.failed} couldn't be, the list says why` : ""}`, url: "/?view=music", key: `music-apply:${l.id}:${l.updatedAt}` }
      : { category: "studio", title: `Music: album details weren't applied`, body: `${r.failed} song${r.failed === 1 ? "" : "s"} couldn't be updated; the list says why`, url: "/?view=music", key: `music-apply:${l.id}:${l.updatedAt}` });
    return kickApply();
  }
  applyBusy = true;
  retagging.add(t.id); // a tag edit or a Fix waits until this song is written
  const r = (l.applied ??= { done: 0, failed: 0 });
  try { if (await applyOne(l, t)) r.done++; }
  catch (e: any) {
    r.failed++;
    t.applyDetails = false; t.updatedAt = now();
    t.error = e instanceof Partly ? e.message : `Album details weren't applied: ${String(e?.message ?? e).slice(0, 200)}`;
  } finally { retagging.delete(t.id); applyBusy = false; save(); kickApply(); }
}
/** A cover from Spotify's or Deezer's image servers only: a 500 px baseline JPEG (what an iPod Classic and Rockbox read).
 *  null: there's no usable cover there (another host, gone, not a picture); throws when it didn't come this time. */
async function coverJpeg(url: string): Promise<Buffer | null> {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:" || !/(^|\.)(scdn\.co|dzcdn\.net|deezer\.com)$/i.test(u.hostname)) return null;
  const r = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) throw new Error(`the image server answered ${r.status}`);
  const raw = Buffer.from(await r.arrayBuffer());
  if (raw.length > 10 * 1024 ** 2) return null;
  try { return await sharp(raw).resize(500, 500, { fit: "cover" }).flatten({ background: "#000" }).jpeg({ quality: 88, progressive: false, mozjpeg: false }).toBuffer(); }
  catch { return null; }
}
/** The album folder's cover.jpg (Rockbox shows it), when it has no cover.jpg or folder.jpg: written into a file only we
 *  made ("wx": nothing that's there, or that appears meanwhile, is ever written over), and one that didn't write whole
 *  is taken back. One that's there but isn't a whole JPEG is left alone and said. "" when it's there; otherwise why not. */
function coverInto(dir: string, art: Buffer): string {
  const at = join(dir, "cover.jpg");
  const whole = (f: string) => {
    try { const b = readFileSync(f); return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9; } catch { return false; }
  };
  if (existsSync(join(dir, "folder.jpg")) || whole(at)) return "";
  if (existsSync(at)) return "the folder's cover.jpg isn't a whole picture; take it away and Apply again";
  let fd: number;
  try { fd = openSync(at, "wx"); } catch (e: any) { return e?.code === "EEXIST" ? "" : String(e?.message ?? e).slice(0, 120); }
  try {
    writeFileSync(fd, art); closeSync(fd);
    if (!whole(at) || statSync(at).size !== art.length) throw new Error("it came out short");
    return "";
  } catch (e: any) {
    try { closeSync(fd); } catch {}
    try { unlinkSync(at); } catch {} // ours, made a moment ago
    return String(e?.message ?? e).slice(0, 120);
  }
}
/** Done but for one thing (its details stay, so Apply again finishes it): the message is the row's whole note. */
class Partly extends Error {}
/** Write one song's album details: its tags (each one the MP3 itself doesn't have that way; every other frame kept),
 *  its cover if it has none, the album's cover.jpg if the folder has none, then file it as Album Artist/Album/03.
 *  Title.mp3. Its details are dropped only once all of that is done; until then Apply can be pressed again. False when
 *  it was taken off the queue meanwhile (Stop applying, Leave as is) and nothing was written. */
async function applyOne(l: MusicList, t: Track): Promise<boolean> {
  const d = t.details!, file = t.file!;
  // the cover is fetched first (the MP3 is read after it, so what's compared and kept is what's there then); one that
  // didn't come this time is said after the rest is done, when the MP3 still has no picture
  let art: Buffer | null = null, artMissed = "";
  if (d.cover) { try { art = await coverJpeg(d.cover); } catch (e: any) { artMissed = String(e?.message ?? e).slice(0, 120); } }
  // taken off the queue, left as is, removed, or changed meanwhile: nothing is written
  if (!lists.includes(l) || !l.tracks.includes(t) || !t.applyDetails || t.details !== d || t.file !== file || t.state !== "done") return false;
  // read now (after the cover came): what's in the file is what's compared and kept
  const abs = absOf(l, file);
  if (!existsSync(abs)) throw new Error("the MP3 isn't where it was (moved by hand?)");
  const next: Partial<Track> = { title: d.title || t.title, artist: d.artist || t.artist, album: d.album || t.album, albumArtist: d.albumArtist || t.albumArtist,
    track: d.track ?? t.track, disc: d.disc ?? t.disc, year: d.year || t.year, genre: d.genre || t.genre };
  const buf = readFileSync(abs);
  let has: ReturnType<typeof fieldsOf>;
  try { has = fieldsOf(buf); } catch (e) { if (e instanceof Id3Error) throw new Error(`its tags weren't changed: ${e.message}`); throw e; }
  const fields: TextFields = {};
  for (const k of ["title", "artist", "album", "albumArtist", "genre"] as const) if (next[k] && has[k] !== next[k]) fields[k] = String(next[k]);
  // a fuller date the file has ("2015-08-21") is kept when its year is right; "3/20" and "1/2" when the number is
  if (next.year && has.year.slice(0, 4) !== next.year) fields.year = String(next.year);
  const trck = next.track ? (d.trackOf ? `${next.track}/${d.trackOf}` : String(next.track)) : "";
  if (trck && has.track !== trck && !(parseInt(has.track) === next.track && !d.trackOf)) fields.track = trck;
  if (next.disc && parseInt(has.disc) !== next.disc) fields.disc = String(next.disc);
  let out: Buffer;
  try { out = Object.keys(fields).length ? setText(buf, fields) : buf; }
  catch (e) { if (e instanceof Id3Error) throw new Error(`its tags weren't changed: ${e.message}`); throw e; }
  if (art && !hasPicture(out)) out = addCover(out, art);
  if (out !== buf) {
    const tmp = abs.replace(/\.mp3$/i, `.retag-${newId()}.mp3`);
    writeFileSync(tmp, out);
    try { await T.settleRename(tmp, abs); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  }
  // the row says what the MP3 now says
  Object.assign(t, next, { updatedAt: now() });
  save();
  // its place: Album Artist/Album/03. Title.mp3 (a second disc "2-01. Title.mp3"); the folder it leaves goes if it's empty
  const p = placeIn(l, t);
  let dir: string;
  try { dir = dirIn(l, p.dir); } catch (e: any) { throw new Error(`its tags are written, but it wasn't filed: ${e?.message ?? e}`); }
  if (join(dir, p.file) !== abs) {
    const to = holdName(dir, p.file);
    // where it's going is saved first, so a restart mid-move finds it either way (moveFrom: where it was)
    t.moveFrom = file; t.file = fileOf(l, to); save();
    try { await T.settleRename(abs, to); }
    catch (e: any) { dropHold(to); t.file = file; t.moveFrom = null; save(); throw new Error(`its tags are written, but it wasn't filed: ${e?.message ?? e}`); }
    t.moveFrom = null;
    pruneEmpty(l, abs.slice(0, abs.lastIndexOf(sep)));
  }
  const folderArt = art ? coverInto(dir, art) : "";
  if (artMissed && !hasPicture(out)) throw new Partly(`Tags written and filed; the cover didn't come (${artMissed}). Apply again adds it`);
  if (folderArt) throw new Partly(`Tags written and filed; the folder's cover.jpg couldn't be written (${folderArt}). Apply again adds it`);
  Object.assign(t, { details: null, applyDetails: false, error: null, updatedAt: now() });
  save();
  return true;
}
/** A folder the last song just left: removed if nothing at all is in it (then its parent the same way, two at most:
 *  an album's and its artist's), never the list's own or one of her filing folders ("[99] Needs Review"). */
function pruneEmpty(l: MusicList, dir: string) {
  let root: string;
  try { root = l.source ? rootOf(l) : library.writableFolder(l.folder).abs; } catch { return; }
  for (let d = dir, i = 0; i < 2 && d.startsWith(root + sep) && d !== root && !/^\[\d+\]/.test(d.slice(d.lastIndexOf(sep) + 1)); i++, d = d.slice(0, d.lastIndexOf(sep))) {
    try { if (readdirSync(d).length) return; rmdirSync(d); } catch { return; } // rmdir only ever removes an empty folder
  }
}

// ── Trim intro: the song starts later, cut from its own MP3 (Kira, 2026-11-24: a Cánticos video's intro) ──
// The owner hears where the song starts and saves that point; the MP3 is cut there with one 320 kbps encode and keeps its
// name, tags and cover: its ID3v2 tag (and an ID3v1 at the end) goes in front of the new audio byte for byte, and the new
// audio opens with LAME's own header frame (encoder delay and padding), so players start on the cut. The untrimmed MP3 is
// kept byte for byte in Trim originals before anything is replaced, and stays there whatever happens after. Once per song:
// a trimmed song is refused, so a second cut can't eat into the song. Only a Music download list's songs (v1): a folder
// she added may be reached through another workspace as well, and that can't be told safely.
const MIN_LEFT = 5; // seconds a trimmed song keeps at least
let introBusy = false; // one encoder and its in-memory MP3 buffers at a time
// ID3v2 frames that point at times or bytes in the audio, which a cut makes wrong: a song with one isn't trimmed
const TIMED = new Set(["CHAP", "CTOC", "ASPI", "SEEK", "SYLT", "ETCO", "MLLT", "SYTC", "POSS", "TLEN"]);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const ms = (s: number) => Math.round(s * 1000) / 1000;
const clockOf = (s: number) => { const d = Math.round(s * 10); return `${Math.floor(d / 600)}:${((d % 600) / 10).toFixed(1).padStart(4, "0")}`; };
/** "16.5", "0:16.5", "1:02:03" or a number, as seconds; null when it's none of those. */
function secondsOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v ?? "").trim();
  if (!/^\d{1,5}(\.\d{1,3})?$|^\d{1,3}(:[0-5]?\d){1,2}(\.\d{1,3})?$/.test(s)) return null;
  return s.split(":").reduce((a, p) => a * 60 + Number(p), 0);
}
type Ident = { dev: number; ino: number; size: number; mtimeMs: number; sha: string };
const sameIdent = (a: Ident, b: Ident) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.sha === b.sha;
/** The MP3's bytes and who it is on disk: a plain file with one name (never a link), unchanged while it was read. */
function readPlain(abs: string) {
  const a = lstatSync(abs);
  if (a.isSymbolicLink() || !a.isFile()) throw fail(409, "its MP3 is a link or not a plain file, so it isn't trimmed");
  if (a.nlink > 1) throw fail(409, "its MP3 has another name on disk too (a hard link), so it isn't trimmed");
  if (a.size > 200 * 1024 ** 2) throw fail(409, "that MP3 is too big to trim here");
  const buf = readFileSync(abs), b = lstatSync(abs);
  if (b.dev !== a.dev || b.ino !== a.ino || b.size !== buf.length || b.mtimeMs !== a.mtimeMs) throw fail(409, "its MP3 changed while it was read; try again in a moment");
  return { buf, id: { dev: a.dev, ino: a.ino, size: a.size, mtimeMs: a.mtimeMs, sha: sha(buf) } as Ident, mode: a.mode & 0o777 };
}
/** The ID3v2 tag in front, as it is, to go in front of the cut audio. Refused: a tag Music doesn't read, a second tag, a frame with times in it. */
function headOf(buf: Buffer): Buffer {
  let tag: ReturnType<typeof readTag>;
  try { tag = readTag(buf); } catch (e) { if (e instanceof Id3Error) throw fail(409, `its tags couldn't be carried over (${e.message}); the MP3 is left as it was`); throw e; }
  if (!tag) return Buffer.alloc(0);
  if (buf.toString("latin1", tag.end, tag.end + 3) === "ID3") throw fail(409, "it has two ID3 tags, which a trim couldn't both carry over; the MP3 is left as it was");
  const timed = tag.frames.find((f) => TIMED.has(f.id));
  if (timed) throw fail(409, `its tags have a ${timed.id} frame that points at times in the audio, which a cut would make wrong; the MP3 is left as it was`);
  return buf.subarray(0, tag.end);
}
/** What comes after the audio: an ID3v1 tag (carried over as it is) or nothing. Any other tag there is refused. */
function tailOf(buf: Buffer): Buffer {
  const n = buf.length, at = (o: number, s: string) => o >= 0 && buf.toString("latin1", o, o + s.length) === s;
  const v1 = n >= 128 && at(n - 128, "TAG"), end = v1 ? n - 128 : n;
  if (at(end - 32, "APETAGEX") || at(end - 9, "LYRICS200") || at(end - 9, "LYRICSEND") || at(end - 10, "3DI") || (v1 && at(end - 227, "TAG+")))
    throw fail(409, "it has a tag at the end (APE, Lyrics3 or an ID3v2 footer) that a trim couldn't carry over; the MP3 is left as it was");
  return v1 ? buf.subarray(n - 128) : Buffer.alloc(0);
}
async function probeMp3(abs: string) {
  const r = await T.ffprobe(["-show_entries", "format=format_name,duration:stream=codec_type,codec_name,sample_rate,channels:stream_disposition=attached_pic", "-of", "json", abs]);
  let j: Rec | null = null;
  try { j = r.code === 0 ? JSON.parse(r.out) : null; } catch {}
  const streams: Rec[] = Array.isArray(j?.streams) ? j!.streams : [];
  const audio = streams.filter((s) => s.codec_type === "audio"), duration = Number(j?.format?.duration);
  return { mp3: String(j?.format?.format_name ?? "") === "mp3" && audio.length === 1 && audio[0].codec_name === "mp3", rate: Number(audio[0]?.sample_rate), channels: Number(audio[0]?.channels),
    pictures: streams.filter((s) => s.codec_type === "video" && s.disposition?.attached_pic === 1).length, duration: Number.isFinite(duration) ? duration : NaN };
}
/** A new file of ours ("wx": never one that's there), on disk before it's used. */
function writeDurable(path: string, buf: Buffer, mode = 0o644) {
  const fd = openSync(path, "wx", mode);
  try { try { fchmodSync(fd, mode); } catch {} writeFileSync(fd, buf); fsyncSync(fd); }
  catch (e) { try { unlinkSync(path); } catch {} throw e; }
  finally { closeSync(fd); }
}
/** Another song whose MP3 is this same file, or another folder list whose folder holds it, in words; "" when there's none. */
function sharedWith(l: MusicList, t: Track, real: string): string {
  for (const x of lists) {
    if (x !== l && x.source && x.source.real && (real === x.source.real || real.startsWith(x.source.real + sep))) return `in "${x.source.name}" (a folder you added)`;
    for (const y of x.tracks) if (y !== t && y.state === "done" && y.file && realFileOf(x.id, y.id) === real) return `"${y.title || y.file}" on ${x.name}`;
  }
  return "";
}
/** The untrimmed MP3 into Trim originals/<its Artist/Album folders>, under a name of its own, read back the same. */
function keepOriginal(l: MusicList, file: string, buf: Buffer, job: string, mode: number): string {
  const parts = file.split("/"), name = parts.pop()!;
  const rawInList = l.source
    ? [safe(l.source.name, 60) || "Folder", ...parts]
    : (file.startsWith(`${l.folder}/`) ? parts.slice(l.folder.split("/").length) : parts.slice(-2));
  const inList = rawInList.map((p) => safe(p, 80).replace(/^[.@]+/, "")).filter((p) => p && p !== "." && p !== "..");
  const dir = library.writableFolder([TRIM_ORIGINALS, ...inList].join("/")).abs;
  // outside the list's folder, so a player never picks it up as a second copy of the song
  const root = realpathSync(rootOf(l)), real = realpathSync(dir);
  if (real === root || real.startsWith(root + sep)) throw fail(409, `"${TRIM_ORIGINALS}" is inside this list's folder, so the original couldn't be kept apart; nothing was changed`);
  const base = safe(name.replace(/\.mp3$/i, ""), 100) || "track";
  const to = join(dir, `${base} (untrimmed ${job}).mp3`);
  writeDurable(to, buf, mode);
  if (sha(readFileSync(to)) !== sha(buf)) throw new Error("the copy of the original didn't read back the same; nothing was changed");
  return to;
}
/** The trim is in: recorded on the row. Shazam's verdict was on the untrimmed MP3 (its length most of all), so the song
 *  is unchecked again and Check with Shazam hears the trimmed one (nothing is downloaded); the owner's own word stays. */
function applyTrim(t: Track, j: NonNullable<Track["trimming"]>) {
  const old = t.check, auto = !!old && old.by !== "owner";
  t.trim = { start: j.start, ...(j.end != null ? { end: j.end } : {}), at: now(), original: j.original, before: j.before, length: j.length, sha: j.sha, made: j.made, check: auto ? old!.state : null };
  t.duration = Math.round(j.length);
  if (auto) t.check = null;
}
function applyRestore(t: Track, before: number) {
  const old = t.check;
  if (old && old.by !== "owner") t.check = null;
  t.trim = null;
  t.duration = Math.round(before);
}
/** Verify a staging folder is still the exact directory we created (by dev/ino when known) inside the validated parent. */
function checkStaging(staging: string, expectedParentReal: string, id?: { dev?: number; ino?: number }) {
  const st = lstatSync(staging);
  if (st.isSymbolicLink() || !st.isDirectory()) throw fail(409, "the trim folder changed while working; nothing was changed");
  if (id?.dev !== undefined && id?.ino !== undefined && (st.dev !== id.dev || st.ino !== id.ino)) {
    throw fail(409, "the trim folder was replaced while working; nothing was changed");
  }
  if (realpathSync(dirname(staging)) !== expectedParentReal) throw fail(409, "the song's folder changed while working; nothing was changed");
}
/** Remove only our known scratch files inside a verified staging dir, then rmdir (never recursive-delete an unknown dir). */
function cleanStaging(staging: string, expectedParentReal: string, id?: { dev?: number; ino?: number }) {
  try {
    checkStaging(staging, expectedParentReal, id);
    for (const name of ["source.mp3", "cut.mp3", "new.mp3", "original.mp3"]) {
      try { unlinkSync(join(staging, name)); } catch {}
    }
    rmdirSync(staging);
  } catch {}
}
/** The swap is atomic: on restart the active file is either the old one or the trimmed one. Record the latter only
 *  when it has the expected checksum; never write to the active path during recovery. */
function settleTrim(l: MusicList, t: Track) {
  const j = t.trimming;
  if (!j) return;
  let abs: string;
  let current: string;
  try { abs = absOf(l, t.file!); current = readPlain(abs).id.sha; } catch { return; }
  if (current !== j.made && current !== j.sha) return;
  if (current === j.made) applyTrim(t, j);
  t.trimming = null; t.updatedAt = now(); save();
  if (j.staging === join(dirname(abs), `.music-trim-${t.id}-${j.job}`)) {
    try { cleanStaging(j.staging, realpathSync(dirname(abs)), { dev: j.stagingDev, ino: j.stagingIno }); } catch {}
  }
}
/** Settle an interrupted restore on restart: if the active MP3 matches the restored checksum, clear trim; else keep it. */
function settleRestore(l: MusicList, t: Track) {
  const j = t.restoring;
  if (!j) return;
  let abs: string;
  let current: string;
  try { abs = absOf(l, t.file!); current = readPlain(abs).id.sha; } catch { return; }
  if (current !== j.sha && current !== j.fromSha) return;
  if (current === j.sha) applyRestore(t, j.before);
  t.restoring = null; t.updatedAt = now(); save();
  if (j.staging === join(dirname(abs), `.music-restore-${t.id}-${j.job}`)) {
    try { cleanStaging(j.staging, realpathSync(dirname(abs)), { dev: j.stagingDev, ino: j.stagingIno }); } catch {}
  }
}
const toMs = (s: number) => Math.round(s * 1000);
/** Trim (owner only): cuts a saved song to [start, end] seconds (both download lists and added folder lists). `file` and
 *  `version` (the row's updatedAt) are the song as opened; anything changed since is refused, as is a song trimmed
 *  already (restore its original first to re-trim). */
export async function trimIntro(listId: string, trackId: string, input: Rec) {
  const l = listOf(listId), t = trackOf(l, trackId);
  settleTrim(l, t);
  settleRestore(l, t);
  if (t.trimming || t.restoring) throw fail(409, "a trim or restore of this song was cut off and can't be settled yet (is the NAS mounted?); try again in a moment");
  if (t.trim) throw fail(409, `it's trimmed already (kept in ${t.trim.original}); restore the original first if you want to trim it again`);
  if (t.state !== "done" || !t.file || t.replacing) throw fail(409, "only a saved song can be trimmed");
  if (t.moveFrom || t.check?.state === "moved") throw fail(409, "its MP3 isn't where this list saved it, so it isn't trimmed");
  if (retagging.has(t.id) || t.applyDetails) throw fail(409, "its tags are being written; try again in a moment");
  if (introBusy) throw fail(409, "another song is being trimmed; try again in a moment");
  if (checkingNow?.track === t.id) throw fail(409, "it's being checked with Shazam right now; try again in a moment");
  if (String(input?.file ?? "") !== t.file || String(input?.version ?? "") !== t.updatedAt) throw fail(409, "the song changed since you opened Trim; open it again");
  const hasStart = input?.start !== undefined && input?.start !== null && String(input.start).trim() !== "";
  const hasEnd = input?.end !== undefined && input?.end !== null && String(input.end).trim() !== "";
  const start = hasStart ? secondsOf(input?.start) : 0;
  if (start === null || start < 0 || start > MAX_SECONDS) throw fail(400, "say where the song starts, in seconds or as m:ss");
  const end = hasEnd ? secondsOf(input?.end) : null;
  if (hasEnd && (end === null || !(ms(end) > 0) || end > MAX_SECONDS)) throw fail(400, "say where the song ends, in seconds or as m:ss");
  if (!hasEnd && !(ms(start) > 0)) throw fail(400, "say where the song starts, in seconds or as m:ss (more than 0)");
  if (end !== null && toMs(end) - toMs(start) < MIN_LEFT * 1000) throw fail(400, `keep at least ${MIN_LEFT} seconds between start and end`);
  if (!T.ffmpegOk()) throw fail(409, "ffmpeg isn't installed on this machine, so nothing can be trimmed");
  const file = t.file;
  if (!l.source && (file.startsWith("@") || file.startsWith("~"))) throw fail(409, "only MP3s saved in the Music Library can be trimmed here");
  let abs: string;
  try { abs = absOf(l, file); } catch (e: any) { throw fail(409, e?.message ?? "that MP3 isn't in the list's folder"); }
  if (!existsSync(abs)) throw fail(404, "the MP3 isn't there any more (moved by hand?)");
  const shared = sharedWith(l, t, realpathSync(abs));
  if (shared) throw fail(409, `this MP3 is also ${shared}; a shared MP3 isn't trimmed`);
  introBusy = true;
  retagging.add(t.id); // a tag edit, a Fix, the Shazam check, Apply album details or taking it off waits or is refused meanwhile
  const version = t.updatedAt, job = newId(), parentReal = realpathSync(dirname(abs)), staging = join(parentReal, `.music-trim-${t.id}-${job}`); // beside it: the same drive
  let ownStaging = false;
  let stagingId: { dev: number; ino: number } | undefined;
  try {
    mkdirSync(staging, { mode: 0o700 });
    ownStaging = true;
    const stStat = lstatSync(staging);
    stagingId = { dev: stStat.dev, ino: stStat.ino };
    const { buf, id, mode } = readPlain(abs);
    const head = headOf(buf), tail = tailOf(buf);
    const src = join(staging, "source.mp3");
    writeDurable(src, buf); // what's cut is exactly what's kept
    const was = await probeMp3(src);
    if (!was.mp3 || !(was.duration > 0)) throw fail(409, "ffprobe doesn't read it as a plain MP3, so it isn't trimmed");
    if (was.duration > MAX_SECONDS + 1) throw fail(409, "that MP3 is longer than the Music download limit, so it isn't trimmed here");
    const at = ms(start);
    if (end !== null && toMs(end) > toMs(was.duration) + 250) throw fail(400, `the song is ${clockOf(was.duration)} long: pick an end before that`);
    const clampedEnd = end !== null ? Math.min(ms(end), ms(was.duration)) : null;
    const stopAt = clampedEnd !== null && toMs(clampedEnd) < toMs(was.duration) - 50 ? clampedEnd : null;
    if (!(at > 0) && stopAt === null) throw fail(400, "move the start or end handle so part of the song is trimmed");
    const targetEnd = stopAt ?? was.duration;
    const wantMs = toMs(targetEnd) - toMs(at);
    const want = wantMs / 1000;
    if (wantMs < MIN_LEFT * 1000) throw fail(400, `the song is ${clockOf(was.duration)} long: keep at least ${MIN_LEFT} s between start and end`);
    const rate = [32000, 44100, 48000].includes(was.rate) ? was.rate : 44100;
    const cut = join(staging, "cut.mp3");
    const atrim = stopAt !== null ? `atrim=start=${at.toFixed(3)}:end=${stopAt.toFixed(3)}` : `atrim=start=${at.toFixed(3)}`;
    // the first sample decoded is 0 (as players count it), cut there to the sample; no tags or cover: the original's go on
    const enc = await T.ffmpeg(["-i", src, "-map", "0:a:0", "-af", `asetpts=PTS-STARTPTS,${atrim},asetpts=PTS-STARTPTS`,
      "-c:a", "libmp3lame", "-b:a", "320k", "-ar", String(rate), "-ac", String(was.channels === 1 ? 1 : 2),
      "-map_metadata", "-1", "-map_chapters", "-1", "-id3v2_version", "0", "-write_id3v1", "0", "-write_xing", "1", "-f", "mp3", cut], 5 * 60_000);
    if (enc.code !== 0 || !existsSync(cut)) { console.error(`bwos: music: the trimmed MP3 couldn't be made (${enc.err.trim().split("\n").pop()?.slice(0, 300) || `exit ${enc.code}`})`); throw new Error("the trimmed MP3 couldn't be made; nothing was changed"); }
    checkStaging(staging, parentReal, stagingId);
    let audio: Buffer | null = null;
    let cutFh: import("node:fs/promises").FileHandle | null = null;
    try {
      cutFh = await openFile(cut, SAFE_OPEN_FLAGS);
      const cutSt = await cutFh.stat();
      if (!cutSt.isFile() || cutSt.nlink !== 1 || cutSt.size < 1000 || cutSt.size > 200 * 1024 ** 2) {
        throw new Error("the trimmed MP3 came out unreadable or too large; nothing was changed");
      }
      audio = await readExact(cutFh, cutSt.size, 0);
    } finally { if (cutFh) try { await cutFh.close(); } catch {} }
    if (!audio || audio.length < 1000 || audio[0] !== 0xff || (audio[1] & 0xe0) !== 0xe0 || !/Xing|Info/.test(audio.toString("latin1", 0, 200)))
      throw new Error("the trimmed MP3 came out without its header frame (the encoder delay), so it wasn't used; nothing was changed");
    const out = Buffer.concat([head, audio, tail]), made = join(staging, "new.mp3");
    writeDurable(made, out, mode);
    const got = await probeMp3(made);
    if (!got.mp3 || got.rate !== rate || got.pictures !== was.pictures || !(Math.abs(got.duration - want) <= 0.15))
      throw new Error(`the trimmed MP3 didn't come out right (${got.mp3 ? `${clockOf(got.duration)} long, not ${clockOf(want)}` : "not readable as an MP3"}); nothing was changed`);
    const madeSha = sha(out);
    // nothing changed meanwhile: the row, its sharing state, the staging dir, and the MP3 on disk
    const still = (journal?: NonNullable<Track["trimming"]>) => {
      if (!lists.includes(l) || !l.tracks.includes(t) || t.updatedAt !== version || t.file !== file || t.state !== "done" || t.replacing || t.trim || (t.trimming ?? undefined) !== journal || t.restoring) throw fail(409, "the song changed while it was being trimmed; nothing was changed");
      if (absOf(l, file) !== abs || realpathSync(dirname(abs)) !== parentReal) throw fail(409, "the MP3 path changed while it was being trimmed");
      const nowShared = sharedWith(l, t, realpathSync(abs));
      if (nowShared) throw fail(409, `this MP3 is now also ${nowShared}; nothing was changed`);
      checkStaging(staging, parentReal, stagingId);
      if (!sameIdent(readPlain(abs).id, id)) throw fail(409, "its MP3 changed while it was being trimmed; nothing was changed");
      if (readPlain(made).id.sha !== madeSha) throw fail(409, "the staged trimmed MP3 changed; nothing was changed");
    };
    still();
    const original = libPath(keepOriginal(l, file, buf, job, mode));
    try { library.setMeta(original, { source: t.url ?? undefined, note: `The untrimmed MP3 of ${l.source ? `${l.source.name}/${file}` : file}`, createdAt: now() }); } catch {}
    // written down before the swap: a restart from here on finds it and finishes it, or puts the original back
    const j: NonNullable<Track["trimming"]> = { job, start: at, ...(stopAt !== null ? { end: stopAt } : {}), staging, stagingDev: stagingId.dev, stagingIno: stagingId.ino, original, sha: id.sha, made: madeSha, before: ms(was.duration), length: ms(got.duration) };
    t.trimming = j; save();
    try { still(j); } catch (e) { t.trimming = null; save(); throw e; }
    // No await between checking identity and replacing only that path. The byte-identical original is safely elsewhere.
    try { renameSync(made, abs); }
    catch (e: any) {
      settleTrim(l, t);
      if (t.trim) return t; // it went in after all
      throw fail(Number.isInteger(e?.code) ? e.code : 500, `${String(e?.message ?? e).slice(0, 200)} (the untrimmed copy stays in ${original})`);
    }
    applyTrim(t, j);
    t.trimming = null; t.updatedAt = now(); save();
    return t;
  } finally {
    introBusy = false;
    retagging.delete(t.id);
    if (ownStaging && !t.trimming) cleanStaging(staging, parentReal, stagingId);
  }
}
/** Restore a trimmed song from its untouched backup in Trim originals (owner only). Verifies both the backup checksum
 *  and the active file's trimmed checksum so newer tag edits or replacements are never silently overwritten.
 *  Journaled before rename and reconciled on startup; the backup stays in Trim originals. */
export async function restoreTrim(listId: string, trackId: string, input: Rec) {
  const l = listOf(listId), t = trackOf(l, trackId);
  settleTrim(l, t);
  settleRestore(l, t);
  if (t.trimming || t.restoring) throw fail(409, "a trim or restore of this song was cut off and can't be settled yet; try again in a moment");
  if (!t.trim) throw fail(409, "this song hasn't been trimmed");
  if (!t.trim.sha || !t.trim.made) throw fail(409, `this trim was made before restore checks were added; find the untrimmed copy in ${t.trim.original} if you want it back`);
  if (t.state !== "done" || !t.file || t.replacing) throw fail(409, "only a saved song can be restored");
  if (t.moveFrom || t.check?.state === "moved") throw fail(409, "its MP3 isn't where this list saved it, so it isn't restored");
  if (retagging.has(t.id) || t.applyDetails) throw fail(409, "its tags are being written; try again in a moment");
  if (introBusy) throw fail(409, "another song is being trimmed; try again in a moment");
  if (checkingNow?.track === t.id) throw fail(409, "it's being checked with Shazam right now; try again in a moment");
  if (String(input?.file ?? "") !== t.file || String(input?.version ?? "") !== t.updatedAt) throw fail(409, "the song changed since you opened it; try again");
  const file = t.file, origRel = t.trim.original, wantOrigSha = t.trim.sha, wantCurSha = t.trim.made;
  let abs: string, origAbs: string, origRoot: string;
  try { abs = absOf(l, file); } catch (e: any) { throw fail(409, e?.message ?? "that MP3 isn't in the list's folder"); }
  if (!existsSync(abs)) throw fail(404, "the MP3 isn't there any more (moved by hand?)");
  try { origRoot = library.resolveAsset(TRIM_ORIGINALS).abs; origAbs = library.resolveAsset(origRel).abs; } catch (e: any) { throw fail(409, e?.message ?? "the untrimmed original isn't in the Library"); }
  if (!existsSync(origRoot) || !existsSync(origAbs) || !inside(origRoot, origAbs)) throw fail(404, `the untrimmed original isn't in ${TRIM_ORIGINALS} any more`);
  const shared = sharedWith(l, t, realpathSync(abs));
  if (shared) throw fail(409, `this MP3 is also ${shared}; a shared MP3 isn't changed`);
  introBusy = true;
  retagging.add(t.id);
  const version = t.updatedAt, job = newId(), parentReal = realpathSync(dirname(abs)), staging = join(parentReal, `.music-restore-${t.id}-${job}`);
  let ownStaging = false;
  let stagingId: { dev: number; ino: number } | undefined;
  try {
    mkdirSync(staging, { mode: 0o700 });
    ownStaging = true;
    const stStat = lstatSync(staging);
    stagingId = { dev: stStat.dev, ino: stStat.ino };
    const cur = readPlain(abs);
    if (cur.id.sha !== wantCurSha) throw fail(409, `this song was changed (retagged or replaced) after it was trimmed, so restoring wouldn't be safe; the untrimmed copy is still in ${origRel}`);
    const orig = readPlain(origAbs);
    if (orig.id.sha !== wantOrigSha) throw fail(409, `the backup in ${origRel} doesn't match the original recording, so nothing was changed`);
    const staged = join(staging, "original.mp3");
    writeDurable(staged, orig.buf, cur.mode);
    const got = await probeMp3(staged);
    if (!got.mp3 || !(got.duration > 0)) throw fail(409, "the saved backup doesn't read as a plain MP3, so nothing was changed");
    const still = (journal?: NonNullable<Track["restoring"]>) => {
      if (!lists.includes(l) || !l.tracks.includes(t) || t.updatedAt !== version || t.file !== file || t.state !== "done" || t.replacing || !t.trim || t.trim.original !== origRel || t.trimming || (t.restoring ?? undefined) !== journal) {
        throw fail(409, "the song changed while restoring; nothing was changed");
      }
      if (absOf(l, file) !== abs || realpathSync(dirname(abs)) !== parentReal) throw fail(409, "the MP3 path changed while restoring");
      const nowShared = sharedWith(l, t, realpathSync(abs));
      if (nowShared) throw fail(409, `this MP3 is now also ${nowShared}; nothing was changed`);
      checkStaging(staging, parentReal, stagingId);
      if (!sameIdent(readPlain(abs).id, cur.id)) throw fail(409, "its MP3 changed while restoring; nothing was changed");
      if (readPlain(staged).id.sha !== wantOrigSha) throw fail(409, "the staged original changed; nothing was changed");
    };
    still();
    const j: NonNullable<Track["restoring"]> = { job, staging, stagingDev: stagingId.dev, stagingIno: stagingId.ino, sha: wantOrigSha, fromSha: wantCurSha, before: ms(got.duration) };
    t.restoring = j; save();
    try { still(j); } catch (e) { t.restoring = null; save(); throw e; }
    try { renameSync(staged, abs); }
    catch (e: any) {
      settleRestore(l, t);
      if (!t.trim) return t;
      throw fail(Number.isInteger(e?.code) ? e.code : 500, String(e?.message ?? e).slice(0, 200));
    }
    applyRestore(t, j.before);
    t.restoring = null; t.updatedAt = now(); save();
    return t;
  } finally {
    introBusy = false;
    retagging.delete(t.id);
    if (ownStaging && !t.restoring) cleanStaging(staging, parentReal, stagingId);
  }
}

// After a restart: a track cut off mid-download waits again (its scratch folder goes), a move to its album folder cut
// off points at wherever the MP3 is, completed trims/restores are reconciled, and running lists carry on
for (const l of lists) settleMoves(l);
for (const l of lists) for (const t of l.tracks) { if (t.trimming) settleTrim(l, t); if (t.restoring) settleRestore(l, t); }
for (const l of lists) for (const t of l.tracks) if (t.state === "downloading") {
  Object.assign(t, { state: "waiting", stage: null, progress: null });
  try { rmSync(join(rootOf(l), `.music-${t.id}`), { recursive: true, force: true }); } catch {}
}
if (lists.some((l) => l.running || l.tracks.some((t) => t.rush && t.state === "waiting"))) kick(2000);
if (lists.some((l) => l.checking)) kickCheck(3000);
if (lists.some((l) => l.detailing)) kickDetails(4000);
if (lists.some((l) => l.applying)) kickApply(5000);
