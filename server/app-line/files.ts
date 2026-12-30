import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, realpathSync, type BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, realpath, stat } from "../share-fs.ts";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import sharp from "sharp";
import { config, DATA } from "../config.ts";
import { blocked } from "../blocked.ts";
import * as features from "../features.ts";
import * as jot from "../jot.ts";
import * as layout from "../layout.ts";
import * as preview from "../preview.ts";
import { redact } from "../redact.ts";
import { copyHandle } from "../copy-handle.ts";
import { lineFolder } from "../linked.ts";
import { fenceOf, fileIdentity, openChecked, roomPathPublic, type Fence, type Home, type Opened } from "./fence.ts";
import { HANDOFF, sweepExports, writeExport } from "./handoff.ts";
import { BYTES, DEVICE, KEPT } from "./limits.ts";
import { fail, LineFailure, lookup, requireOn, timeLimit } from "./shared.ts";
import { SERVER_ADDONS } from "../../addons/server.ts";
import { isFeatureKey } from "../../src/lib/instance-defs.ts";
import { portrait, portraitCloseup } from "./appearance.ts";
import { stockCloseup } from "./stock-portrait.ts";
import { plainName, withoutEmoji } from "./phone-words.ts";
import { posterable, posterOf } from "./poster.ts";
import { documentPicture, firstPage } from "./doc-picture.ts";
import { canDrawPdf, pdfPicture } from "./pdf-picture.ts";
import type { FileRef, Methods } from "./protocol/messages.ts";

export const CHUNK = 65_498;
/** The most a single random-access read (`range`) answers with: one MiB a read on the OS's own socket. */
export const MAX_RANGE_CHUNK = 1024 * 1024;
const MAX_PREVIEW = 32 * 1024 * 1024;
const TTL = 60 * 60_000;
const CLIP_TTL = 5 * 60_000, AUDIO_BUDGET = 16 * 1024 * 1024;
// A remote file (`pageRemote`): the most it may be, how much of it one read from the other machine fetches, how many
// bytes every remote transfer together may hold in memory, and how many reads one phone may have going at once (and
// waiting for a turn) before it is told to try again
const REMOTE_MAX = 4 * 1024 * 1024 * 1024, REMOTE_WINDOW = 1024 * 1024, REMOTE_BUDGET = 16 * 1024 * 1024;
const REMOTE_AT_ONCE = 2, REMOTE_WAITING = 8;

// Every phone-line file store's way to end the remote transfers of one group (a connected project, `conn:<id>`) at
// once: a disconnect calls `dropRemote`, which aborts their reads and lets go of what they hold.
const remoteDroppers = new Set<(group: string) => void>();
export function dropRemote(group: string) {
  for (const drop of remoteDroppers) drop(group);
}
const SMALL_WIDTH = 480, SMALL_BYTES = 24 * 1024 * 1024, SMALL_AT_ONCE = 2, SMALL_WAITING = 24;
const DOC_PICTURES_AT_ONCE = 2, DOC_PICTURE_MS = 2500;
const inside = (path: string, root: string) => path === root || path.startsWith(root === "/" ? root : root + sep);
// The OS's data, and the folders the line can rewrite at any time (linked.ts): the phone never opens a file there by path.
const inData = (path: string) => {
  let real = resolve(DATA);
  try { real = realpathSync(real); } catch {}
  return [resolve(DATA), real].some((root) => path === root || path.startsWith(root + sep)) || lineFolder(path);
};

const types: Record<string, [FileRef["kind"], string]> = {
  ".md": ["note", "text/markdown"], ".markdown": ["note", "text/markdown"], ".txt": ["note", "text/plain"],
  ".pdf": ["pdf", "application/pdf"], ".docx": ["doc", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ".xlsx": ["sheet", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"], ".csv": ["sheet", "text/csv"],
  ".pptx": ["slides", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ".jpg": ["picture", "image/jpeg"], ".jpeg": ["picture", "image/jpeg"], ".png": ["picture", "image/png"], ".webp": ["picture", "image/webp"],
  ".gif": ["picture", "image/gif"], ".avif": ["picture", "image/avif"], ".svg": ["picture", "image/svg+xml"],
  ".mp4": ["video", "video/mp4"], ".m4v": ["video", "video/x-m4v"], ".mov": ["video", "video/quicktime"], ".webm": ["video", "video/webm"],
  ".mp3": ["audio", "audio/mpeg"], ".wav": ["audio", "audio/wav"], ".m4a": ["audio", "audio/mp4"],
  ".zip": ["other", "application/zip"], ".json": ["other", "application/json"], ".html": ["other", "text/html"],
};
const typeOf = (name: string) => types[extname(name).toLowerCase()] ?? ["other", "application/octet-stream"] as const;
/** What kind of file a name is, as a phone's FileRef will say (a page sorting files before it offers any). */
export const kindOfName = (name: string): FileRef["kind"] => typeOf(name)[0];
/** Whether a catalog file of this kind and type gets a small version: a picture (never a drawing), or a video
 *  ffmpeg can take a frame from. */
const hasSmall = (file: Pick<FileRef, "kind" | "mime" | "name"> & { fileName?: string }) =>
  (file.kind === "picture" && file.mime !== "image/svg+xml") || (file.kind === "video" && posterable(file.fileName ?? file.name));

type Attachment = { upload: string; owner: string; talk: string };
/** A file in one of an area's own folders. `via` is the area whose page offered it, when that is not the area it
 *  lives in (Office offering a workspace file): both switches are asked again at every open and every read. */
export type CatalogSource = { path: string; root: string; area: Home; where: string; via?: string };
type Doc = { doc: string; from: string };
type Kept = Attachment | { portrait: string } | { jot: string; item: string }; // (in the OS's own folders)
type Linked = Kept | Doc;
type Source = Linked | CatalogSource;
// `on`: a phone page's own words (pages/kit.ts), open while its area is. Without it: an agent card's, open while Crew is.
type CardText = { agent: string; title: string; hash: string; read: () => string; on?: () => boolean };
// A phone page's own media clip (e.g. a voicemail MP3 or cover art), gated by `on()` at open and on every chunk; never by path.
type PageMedia = { pageMedia: string; title: string; readBytes: () => Buffer | null | Promise<Buffer | null>; on: () => boolean; portrait?: string };
// A phone page's own streamed media file (e.g. a Music MP3), opened by descriptor and bound to its authorized root folder.
type PageFile = { pageFile: string; title: string; resolvePath: () => { abs: string; root: string } | Promise<{ abs: string; root: string }>; on: () => boolean };
// The small version of a catalog picture, for a grid of pictures. It names the picture, never a path of its own.
type Small = { small: CatalogSource; version?: string };
/** A file on another machine that a phone page offers (a connected project's shared file): read a part at a time
 *  through `readPart`, which owns the fetch and every check on it (server/connected-projects.ts readSharedPart). Gated
 *  by `on()` at open and on every part; never by path, never exported, and never anything but the length it began with. */
export type RemotePart = (from: number, size: number, signal?: AbortSignal) => Promise<{ bytes: Buffer; total: number; etag?: string | null }>;
/** `group`: what the file belongs to (a connected project), so all of its transfers can be ended at once (`dropRemote`). */
type PageRemote = { pageRemote: string; title: string; readPart: RemotePart; on: () => boolean; group?: string };
type ReferenceSource = Source | CardText | PageMedia | PageFile | Small | PageRemote;
// `id`: the file itself as it was when it was offered. A file that has since been replaced is not opened under this
// reference: the page (or the talk) is read again, which offers the file that is there now.
type Ref = { src: ReferenceSource; key: string; owner: string; file: FileRef; expires: number; id?: string; version?: string };
// `total`: how long the whole thing is, as the read that gave this part found it
type Part = { bytes: Buffer; last: boolean; total: number };
// `until`: an end that no pull moves (a secret shown once). `release`: lets go of what it holds when it is forgotten.
// `group`: the remote transfers of one connected project (`dropRemote`).
type Download = { owner: string; expires: number; bytes: number; read: (from: number, size: number, signal?: AbortSignal) => Part | Promise<Part>;
  until?: number; release?: () => void; group?: string; allowed?: () => boolean };
type Place = { at: string; name: string; where: string; mime?: string; may: (at: string) => boolean };
export const displayFileName = (name: string) => name.replace(/\p{Bidi_Control}/gu, "");
/** The title shown for a catalog file, apart from any shortening a page applies. */
export const catalogTitle = (name: string) => withoutEmoji(plainName(redact(displayFileName(name)))).trim() || "File";

const textHash = (text: string) => createHash("sha256").update(text).digest("hex");
const CLOSED = "This file cannot be opened from the phone.";
const CHANGED = "That file changed since you opened this. Pull down and try again.";
const openable = (at: string) => !blocked(at) && !inData(at);

/** `attachment`: a talk attachment's place in the upload store. `offered`: is the area that offered a file still
 *  switched on (the page kit answers, with each area's own rule). */
export function makeFiles(attachment: (src: Attachment) => { abs: string; name: string; size: number }, offered: (area: string) => boolean = () => true) {
  const refs = new Map<string, Ref>(), bySource = new Map<string, string>();
  const downloads = new Map<string, Download>();
  const byDownloadKey = new Map<string, { id: string; stamp: string }>();
  let audioBytes = 0;
  const forget = (id: string) => {
    const gone = downloads.get(id);
    audioBytes -= gone?.bytes ?? 0;
    downloads.delete(id);
    for (const [k, v] of byDownloadKey) if (v.id === id) byDownloadKey.delete(k);
    try { gone?.release?.(); } catch { /* forgotten either way */ }
  };
  // how long a transfer may still be pulled after this pull: its own time from now, never past its fixed end
  const extended = (found: Download) => Math.min(Date.now() + (found.bytes ? CLIP_TTL : TTL), found.until ?? Infinity);
  // the oldest thing one phone holds, when it holds as many as it may (a Map keeps the order things went in)
  const oldestOf = <T extends { owner: string }>(all: Map<string, T>, owner: string, most: number) => {
    let mine = 0, first: string | undefined;
    for (const [id, item] of all) if (item.owner === owner) { first ??= id; mine++; }
    return mine >= most ? first : undefined;
  };
  function transfer(owner: string, read: Download["read"], bytes = 0, extra: Pick<Download, "until" | "release" | "group" | "allowed"> = {}) {
    if (bytes > AUDIO_BUDGET) fail("too-big", "Read this reply in smaller pieces.");
    const mine = oldestOf(downloads, owner, DEVICE.transfers);
    if (mine) forget(mine);
    if (downloads.size >= KEPT.transfers) forget(downloads.keys().next().value!);
    for (const [id, item] of downloads) {
      if (item.expires <= Date.now() || (item.bytes && audioBytes + bytes > AUDIO_BUDGET)) forget(id);
      if (audioBytes + bytes <= AUDIO_BUDGET) break;
    }
    const id = randomBytes(16).toString("hex");
    const made: Download = { owner, read, expires: 0, bytes, ...extra };
    made.expires = extended(made);
    downloads.set(id, made);
    audioBytes += bytes;
    return id;
  }
  /** Bytes the OS holds in memory (a page, a clip read aloud), as something that phone can pull. `get` runs again
   *  at every part, so a switch turned off in between ends it. `until`: a fixed end no pull moves (a secret shown once). */
  const download = (owner: string, get: () => Buffer | Promise<Buffer>, bytes = 0, until?: number, allowed?: () => boolean) =>
    transfer(owner, async (from, size) => { const all = await get(); return { bytes: all.subarray(from, from + size), last: from + size >= all.length, total: all.length }; }, bytes,
      { until, allowed });
  const checkDownload = (id: string, found: Download) => {
    if (found.allowed && !found.allowed()) {
      forget(id);
      fail("off", "You no longer have permission to read this page.");
    }
  };

  // ---- where a file is, and whether it may be opened ----

  const catalogGate = (src: CatalogSource) => {
    requireOn(features.on("files"), "Files are turned off on your OS.");
    requireOn(features.on(src.area), src.area === "library" ? "The Library is turned off on your OS." : "This area is turned off on your OS.");
    if (src.via) requireOn(offered(src.via), "This area is turned off on your OS.");
  };
  /** A file that is not in an area's folder (a talk attachment, a file an agent linked, a face, a jot's picture):
   *  where it really is, and the rule its real path must keep. The switches are asked here, so at every use. */
  const place = async (src: Linked): Promise<Place> => ("doc" in src ? placeOf(src) : keptPlace(src));
  function keptPlace(src: Kept): Place {
    requireOn(features.on("files"), "Files are turned off on your OS.");
    if ("upload" in src) {
      requireOn(features.on("crew"));
      const file = attachment(src);
      if (blocked("/uploads/" + file.name)) fail("not-found", CLOSED);
      return { at: realpathSync(file.abs), name: file.name, where: "Talk attachment", may: (at) => !blocked(at) };
    }
    if ("portrait" in src) {
      const at = realpathSync(lookup(portrait(src.portrait)));
      return { at, name: basename(at), where: "", may: openable };
    }
    {
      // A picture kept on a jot. Jot's own table gives the path (never the phone), the picture must still be on that
      // jot, and it must be a plain file in Jot's own folder: the one place in the OS's data a phone may open.
      requireOn(features.on("jot"), "Jot is turned off on your OS.");
      const kept = lookup(jot.get(src.item).files.find((file) => file.id === src.jot), "That picture is no longer on this jot.");
      const { abs } = jot.fileAbs(kept.id, false), folder = realpathSync(jot.FILES);
      if (!lstatSync(abs).isFile()) fail("not-found", "That picture isn't available.");
      const ext = extname(abs), named = typeOf(kept.name)[1] === kept.type || extname(kept.name).toLowerCase() === ext;
      return { at: realpathSync(abs), name: named ? kept.name : kept.name + ext, where: "Jot", mime: kept.type, may: (at) => dirname(at) === folder };
    }
  }
  // (a file an agent linked can be on a share: it's waited for with nobody held up, server/share-fs.ts)
  async function placeOf(src: Doc): Promise<Place> {
    requireOn(features.on("files"), "Files are turned off on your OS.");
    if (src.from.startsWith("crew:")) requireOn(features.on("crew"));
    if (src.from.startsWith("room:")) requireOn(features.on("rooms"));
    if (/^(?!crew:|room:).+/.test(src.from)) {
      const addon = SERVER_ADDONS.find((item) => item.linked?.some((source) => source.from === src.from));
      if (addon && isFeatureKey(addon.id)) requireOn(features.on(addon.id));
    }
    if (blocked(src.doc) || inData(resolve(src.doc))) fail("not-found", CLOSED);
    const info = await preview.info(src);
    return { at: await realpath(info.abs), name: info.name, where: info.where, may: openable };
  }
  // The file as it is right now, for a reference: a plain file with one name, at a path its rule allows.
  const found = async (src: Doc) => { const at = await placeOf(src); return facts(at, await lstat(at.at, { bigint: true })); };
  function facts(at: Place, info: BigIntStats) {
    if (!info.isFile() || info.nlink !== 1n || !at.may(at.at)) fail("not-found", CLOSED);
    return { at: at.at, name: at.name, where: at.where, mime: at.mime, size: Number(info.size), id: fileIdentity(info) };
  }
  /** Opens a file to read it. Whatever the source, the checks are made on the open descriptor (fence.ts), and the
   *  bytes are read from that same descriptor. The caller closes `handle`. */
  async function opened(src: Source, fence?: Fence | null): Promise<Opened & { name: string; where: string; mime?: string }> {
    try {
      if ("area" in src) {
        catalogGate(src);
        const around = fence ?? await fenceOf(src.root, src.area), file = around && await around.file(src.path);
        if (!around || !file) return fail("not-found", CLOSED);
        return { ...await around.open(file.at), name: basename(src.path), where: src.where };
      }
      const at = await place(src);
      const may = "doc" in src && src.from.startsWith("room:")
        ? (path: string) => openable(path) && roomPathPublic(src.doc, path)
        : at.may;
      return { ...await openChecked(at.at, may), name: at.name, where: at.where, mime: at.mime };
    } catch (error) {
      if (error instanceof LineFailure) throw error;
      return fail("not-found", CLOSED);
    }
  }
  /** The same, for a reference: the file must still be the one that was offered. */
  async function openedAs(src: Source, id?: string, version?: string) {
    const file = await opened(src);
    if ((id === undefined || file.id === id) && (version === undefined || file.version === version)) return file;
    await file.handle.close();
    return fail("not-found", CHANGED);
  }
  /** A file as something that phone can pull, a part at a time. Every part opens the file again (`open` makes every
   *  check again, on the descriptor) and is read from that descriptor; a file that is not exactly the one the
   *  transfer began with ends the transfer. */
  function fileTransfer(owner: string, open: () => Promise<Opened>, version?: string) {
    const id: string = transfer(owner, async (from, size) => {
      const file = await open();
      try {
        if ((version ??= file.version) !== file.version) { forget(id); fail("not-found", "This file changed while it was being sent. Open it again."); }
        // (a read that starts at or past the end is an empty last part, never a read of whatever the file grew into)
        const want = Math.max(0, Math.min(size, file.size - from));
        const bytes = Buffer.alloc(want), { bytesRead } = want ? await file.handle.read(bytes, 0, want, from) : { bytesRead: 0 };
        return { bytes: bytes.subarray(0, bytesRead), last: from + bytesRead >= file.size, total: file.size };
      } finally { await file.handle.close(); }
    });
    return id;
  }

  // ---- a picture's small version: made from the checked picture's own bytes, and kept in memory only ----

  // A video's small version is its poster frame (poster.ts), made by ffmpeg from the checked file's own descriptor.
  // A video or PDF that gave none is remembered by version, so it isn't tried again at every look until it changes.
  // At most SMALL_AT_ONCE are made at once and SMALL_WAITING wait for a turn; past that a look is told to try again.
  // A look waits holding no open file (it is closed, and opened and checked again when its turn comes), and one the
  // phone gave up on leaves the line at once and never starts ffmpeg.
  const smalls = new Map<string, Buffer>(), waiting: { go: () => void }[] = [], noPicture = new Set<string>();
  let smallBytes = 0, making = 0, readingDocs = 0;
  async function turn(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (making < SMALL_AT_ONCE) { making++; return; }
    if (waiting.length >= SMALL_WAITING) fail("busy", "The OS is making a lot of small pictures. Try again in a moment.");
    await new Promise<void>((go, stop) => {
      const quit = () => {
        const at = waiting.indexOf(mine);
        if (at >= 0) waiting.splice(at, 1);
        stop(signal!.reason);
      };
      // (a turn is handed straight from the one that ends to the first waiting, so no one jumps the line)
      const mine = { go: () => { signal?.removeEventListener("abort", quit); go(); } };
      signal?.addEventListener("abort", quit, { once: true });
      waiting.push(mine);
    });
  }
  const turnDone = () => { const next = waiting.shift(); if (next) next.go(); else making--; };
  /** How many small versions are being made and how many wait (for the tests). */
  const smallLine = () => ({ making, waiting: waiting.length });
  function keepSmall(key: string, bytes: Buffer) {
    // Two cold requests for the same source may finish together. Count the entry's bytes just once.
    if (smalls.has(key)) return;
    smalls.set(key, bytes);
    for (smallBytes += bytes.length; smallBytes > SMALL_BYTES;) {
      const [old, gone] = smalls.entries().next().value!;
      smallBytes -= gone.length;
      smalls.delete(old);
    }
  }
  function rememberMissing(key: string) {
    if (noPicture.size >= 500) noPicture.delete(noPicture.values().next().value!);
    noPicture.add(key);
  }
  async function drawDocument(file: Opened & { name: string }, signal?: AbortSignal) {
    // A stalled read keeps its own slot and checked descriptor until the filesystem answers. The phone gets the
    // fallback at the deadline, and neither stalled read can block pictures or video posters.
    readingDocs++;
    const deadline = timeLimit(DOC_PICTURE_MS);
    const stop = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    let aborted!: () => void;
    const timeout = new Promise<null>((done) => {
      aborted = () => done(null);
      if (stop.aborted) aborted();
      else stop.addEventListener("abort", aborted, { once: true });
    });
    const draw = firstPage(file.handle, file.name, file.size, SMALL_WIDTH, stop).finally(async () => {
      try { await file.handle.close().catch(() => {}); }
      finally { readingDocs--; }
    });
    try { return await Promise.race([draw, timeout]); }
    finally { deadline.done(); stop.removeEventListener("abort", aborted); }
  }
  async function small(open: () => Promise<Opened & { name: string }>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    let picture: (Opened & { name: string }) | null = await open();
    try {
      const [kind, mime] = typeOf(picture.name), video = kind === "video", document = documentPicture(picture.name);
      const version = picture.version, cacheKey = `${extname(picture.name).toLowerCase()}:${version}`;
      if (!document && !hasSmall({ kind, mime, name: picture.name })) fail("not-found", "That picture isn't available.");
      if (!video && !document && picture.size > MAX_PREVIEW) fail("too-big", "This picture is too large to show small.");
      const none = video ? "That video has no picture to show." : "That document has no picture to show.";
      const kept = smalls.get(cacheKey);
      if (kept) return { bytes: kept, version };
      if (noPicture.has(cacheKey)) fail("not-found", none);
      if (kind === "pdf") {
        const bytes = await pdfPicture(picture.handle.fd, picture.size, SMALL_WIDTH, signal);
        signal?.throwIfAborted();
        if (bytes === undefined) return fail("busy", "The OS is making PDF pictures. Try again in a moment.");
        if (bytes === null) {
          rememberMissing(cacheKey);
          return fail("not-found", none);
        }
        keepSmall(cacheKey, bytes);
        return { bytes, version };
      }
      if (document) {
        if (readingDocs >= DOC_PICTURES_AT_ONCE) fail("not-found", none);
        const opened = picture;
        picture = null; // drawDocument closes it, even if the phone has already moved on.
        const bytes = await drawDocument(opened, signal);
        signal?.throwIfAborted();
        if (!bytes) fail("not-found", none);
        keepSmall(cacheKey, bytes);
        return { bytes, version };
      }
      if (making >= SMALL_AT_ONCE) { await picture.handle.close(); picture = null; }
      await turn(signal);
      try {
        if (!picture) {
          picture = await open();
          if (picture.version !== version) fail("not-found", CHANGED);
          // (made by the look ahead in the line, perhaps)
          const made = smalls.get(cacheKey);
          if (made) return { bytes: made, version };
        }
        if (noPicture.has(cacheKey)) fail("not-found", none);
        signal?.throwIfAborted();
        const bytes = video
          ? await posterOf(picture.handle.fd, picture.name, signal)
          : await sharp(await picture.handle.readFile(), { animated: false }).rotate().resize({ width: SMALL_WIDTH, withoutEnlargement: true }).webp({ quality: 78 }).toBuffer()
            .catch(() => fail("not-found", "That picture isn't available."));
        signal?.throwIfAborted();
        if (!bytes) {
          rememberMissing(cacheKey);
          return fail("not-found", none);
        }
        keepSmall(cacheKey, bytes);
        return { bytes, version };
      } finally { turnDone(); }
    } finally { await picture?.handle.close(); }
  }

  function stableRef(key: string) {
    const h = createHash("sha256").update(key).digest("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  }

  function remember(src: ReferenceSource, owner: string, info: { name: string; size: number; where: string; mime?: string; kind?: FileRef["kind"]; version?: string }, id?: string): FileRef {
    const key = JSON.stringify([owner, src, id]), prior = bySource.get(key);
    // Agent portraits keep a content-stable ref across OS restarts so phones don't re-fetch faces.
    const ref = prior ?? ("portrait" in src && id ? stableRef(key) : randomUUID());
    if (!prior) for (const old of [oldestOf(refs, owner, DEVICE.refs), refs.size >= KEPT.refs ? refs.keys().next().value : undefined]) {
      if (old === undefined || !refs.has(old)) continue;
      bySource.delete(refs.get(old)!.key);
      refs.delete(old);
    }
    const name = redact(displayFileName(info.name)), [kind, detected] = typeOf(info.name);
    const title = "read" in src || "readBytes" in src ? redact(src.title) : "area" in src || "small" in src || "readPart" in src ? catalogTitle(info.name) : name;
    const file = { ref, name: title, fileName: name, kind: info.kind ?? kind, mime: detected === "application/octet-stream" ? info.mime || detected : detected,
      size: info.size, where: redact(info.where) };
    refs.set(ref, { src, key, owner, file, expires: Date.now() + TTL, id, version: info.version });
    bySource.set(key, ref);
    return file;
  }
  const reference = (src: Kept, owner: string) => {
    try {
      // An owner's upload lives in OS data. Offer just the current image as media, never as a
      // general file path. A replace or reset retires the old reference and any open transfer.
      if ("portrait" in src) {
        const path = layout.picture();
        if (path && portrait(src.portrait) === path) {
          const info = lstatSync(path, { bigint: true }), size = Number(info.size);
          if (!info.isFile() || info.nlink !== 1n || !size || size > layout.PICTURE_MAX) return null;
          const id = fileIdentity(info), name = basename(path);
          const on = () => {
            if (!features.on("crew") || !features.on("files") || layout.picture() !== path) return false;
            const now = lstatSync(path, { bigint: true, throwIfNoEntry: false });
            return !!now && now.isFile() && now.nlink === 1n && fileIdentity(now) === id
              && now.size === info.size && now.mtimeNs === info.mtimeNs && now.ctimeNs === info.ctimeNs;
          };
          const readBytes = async () => {
            const file = await openChecked(join(realpathSync(DATA), name), on);
            try { return file.id === id && file.size === size ? await file.handle.readFile() : null; }
            finally { await file.handle.close(); }
          };
          return remember({ pageMedia: "agent-picture", portrait: src.portrait, title: name, readBytes, on },
            owner, { name, size, where: "" }, id);
        }
        // A stock crew picture goes as the head-and-shoulders closeup the OS draws (src/lib/crew-closeup.ts), never the
        // whole figure. The cut is part of its key, so its ref is its own (stable across restarts) and a phone that kept
        // the whole figure brings the closeup down. The file is checked as the plain portrait is, and again at each read.
        const stock = portraitCloseup(src.portrait);
        if (stock) {
          if (!features.on("crew") || !features.on("files") || !openable(stock.abs)) return null;
          const on = () => {
            if (!features.on("crew") || !features.on("files") || !openable(stock.abs)) return false;
            const now = portraitCloseup(src.portrait);
            return !!now && now.closeup === stock.closeup && now.abs === stock.abs && now.version === stock.version;
          };
          const { cut, readBytes } = stockCloseup(stock, on);
          const name = basename(stock.abs);
          return remember({ pageMedia: "agent-closeup", portrait: src.portrait, title: name, readBytes, on },
            owner, { name, size: stock.size, where: "" }, cut);
        }
      }
      const at = keptPlace(src), file = facts(at, lstatSync(at.at, { bigint: true }));
      return remember(src, owner, file, file.id);
    } catch { return null; }
  };
  const linkReference = async (src: Doc, owner: string) => {
    try { const file = await found(src); return remember(src, owner, file, file.id); } catch { return null; }
  };

  async function roomReference(doc: string, from: string, owner: string) {
    try {
      const src = { doc, from }, file = await found(src);
      return await roomPathPublic(doc, file.at) ? remember(src, owner, file, file.id) : null;
    } catch { return null; }
  }

  function sourceFor(ref: string, owner?: string) {
    const entry = lookup(refs.get(ref), "Open the conversation again to find this file.");
    if ((owner !== undefined && entry.owner !== owner) || entry.expires <= Date.now())
      fail("not-found", "Open the conversation again to find this file.");
    return entry;
  }

  // <hand-off>/exports/<32 hex>/<name>, made and written only through handles (handoff.ts): a folder the line swaps
  // for a link on the way makes the export fail, never land elsewhere.
  async function staged(name: string, write: (file: FileHandle) => Promise<void>) {
    const spool = config.appLine.uploadSpool;
    if (!spool || !HANDOFF) fail("off", "Sending OS files through the phone line isn't set up.");
    return writeExport(spool, name, write).catch((error) => {
      if (["EHANDOFF", "ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? ""))
        fail("off", "Sending OS files through the phone line isn't set up.");
      throw error;
    });
  }
  if (config.appLine.uploadSpool && HANDOFF) setInterval(() => {
    if (!features.on("appLine")) return;
    try { sweepExports(config.appLine.uploadSpool!, Date.now() - 24 * TTL); }
    catch { console.warn("Phone line could not clean up old file exports."); }
  }, TTL).unref();

  // ---- remote files: every window any remote transfer holds counts against one budget (REMOTE_BUDGET), and each phone
  // has at most REMOTE_AT_ONCE reads from another machine going at once ----

  type Held = { id: string | null; kept: { from: number; bytes: Buffer } | null; reserved: number; abort: AbortController; group?: string };
  const held = new Set<Held>();
  let remoteBytes = 0;
  /** Lets go of the window a transfer keeps. */
  const unkeep = (h: Held) => { if (h.kept) { remoteBytes -= h.kept.bytes.length; h.kept = null; } };
  /** Room for `size` more bytes: this transfer's own window goes first, then the oldest other windows kept (never one
   *  being read), and when that isn't enough the phone is told to try again. Taken before the read starts. */
  function reserve(h: Held, size: number) {
    unkeep(h);
    for (const other of held) {
      if (remoteBytes + size <= REMOTE_BUDGET) break;
      if (other !== h) unkeep(other);
    }
    if (remoteBytes + size > REMOTE_BUDGET) fail("busy", "The OS is reading a lot from other OSes right now. Try again in a moment.");
    remoteBytes += size;
    h.reserved += size;
  }
  const unreserve = (h: Held, size: number) => { remoteBytes -= size; h.reserved -= size; };
  /** Ends a remote transfer for good: its read stopped, its window let go. */
  function end(h: Held) {
    h.abort.abort();
    unkeep(h);
    held.delete(h);
  }
  const reads = new Map<string, { going: number; waiting: (() => void)[] }>();
  async function readTurn(owner: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const line = reads.get(owner) ?? { going: 0, waiting: [] };
    reads.set(owner, line);
    if (line.going < REMOTE_AT_ONCE) { line.going++; return; }
    if (line.waiting.length >= REMOTE_WAITING) fail("busy", "That's a lot of reads from the other OS at once. Try again in a moment.");
    await new Promise<void>((go, stop) => {
      const quit = () => { const at = line.waiting.indexOf(mine); if (at >= 0) line.waiting.splice(at, 1); stop(signal!.reason); };
      const mine = () => { signal?.removeEventListener("abort", quit); go(); };
      signal?.addEventListener("abort", quit, { once: true });
      line.waiting.push(mine);
    });
  }
  function readDone(owner: string) {
    const line = reads.get(owner);
    if (!line) return;
    const next = line.waiting.shift();
    if (next) return next();
    if (--line.going <= 0 && !line.waiting.length) reads.delete(owner);
  }
  remoteDroppers.add((group) => {
    for (const h of [...held]) if (h.group === group) { end(h); if (h.id) forget(h.id); }
    for (const [ref, entry] of refs) if ("readPart" in entry.src && entry.src.group === group) { bySource.delete(entry.key); refs.delete(ref); }
  });
  /** How much the remote transfers hold, and how many there are (for the tests). */
  const remoteLine = () => ({ bytes: remoteBytes, transfers: held.size, reading: [...reads.values()].reduce((n, line) => n + line.going, 0) });

  /** A remote file, opened: its first part read now (so a file that is gone or refused says so at the tap), then a
   *  transfer that reads it a window at a time. `on()` (the page's area and Files switched on, the connection still
   *  there) is asked before anything is read or handed on, and again after every read from the other machine, before a
   *  byte goes to the phone. Every part must come from the same file the open found: the same length, and the same
   *  version (ETag) when the other OS gives one. The windows kept in memory count against REMOTE_BUDGET. */
  async function openRemote(entry: Ref & { src: PageRemote }, owner: string, signal?: AbortSignal): Promise<Methods["files.open"]["r"]> {
    const src = entry.src, gate = () => requireOn(src.on());
    gate();
    const h: Held = { id: null, kept: null, reserved: 0, abort: new AbortController(), group: src.group };
    held.add(h);
    const read = async (from: number, size: number, readSignal?: AbortSignal, keepWindow = false) => {
      const stop = AbortSignal.any([h.abort.signal, ...(readSignal ? [readSignal] : [])]);
      await readTurn(owner, stop);
      let reserved = 0;
      try {
        reserve(h, size);
        reserved = size;
        let got: Awaited<ReturnType<RemotePart>>;
        try { got = await src.readPart(from, size, stop); }
        catch (error) {
          if (error instanceof LineFailure) throw error;
          if (h.abort.signal.aborted) fail("not-found", "Open this file again to download it.");
          if (readSignal?.aborted) throw error;
          const code = (error as { code?: unknown })?.code;
          // (the reader's own plain words: they name the other OS and what to do, never a key or an address's sign-in)
          const said = error instanceof Error && typeof code === "number" ? redact(error.message).slice(0, 300) : "";
          return fail(code === 404 ? "not-found" : code === 413 ? "too-big" : "failed", said || "That file couldn't be read from the other OS. Try again.");
        }
        // after the wait: still switched on, still connected, still this transfer
        if (h.abort.signal.aborted || !held.has(h)) fail("not-found", "Open this file again to download it.");
        gate();
        // (a reader that hands back more or less than the part asked for is never passed on as the file)
        if (!Number.isSafeInteger(got.total) || got.total < 0 || got.total > REMOTE_MAX || got.bytes.length !== Math.max(0, Math.min(size, got.total - from)))
          fail("failed", "That file couldn't be read from the other OS. Try again.");
        // Atomically transfer the reservation into h.kept before releasing excess budget so remoteBytes never spikes over REMOTE_BUDGET.
        if (keepWindow) {
          unkeep(h);
          h.kept = { from, bytes: got.bytes };
          remoteBytes += got.bytes.length - reserved;
          h.reserved -= reserved;
          reserved = 0;
        }
        return got;
      } finally {
        if (reserved) unreserve(h, reserved);
        readDone(owner);
      }
    };
    let first: Awaited<ReturnType<RemotePart>>;
    try {
      first = await read(0, REMOTE_WINDOW, signal, true);
      signal?.throwIfAborted();
      gate();
    } catch (error) { end(h); throw error; }
    const total = first.total, version = first.etag ?? null, [kind, detected] = typeOf(entry.file.fileName ?? entry.file.name);
    const file = { ...entry.file, size: total };
    if (kind === "note" && total <= 512 * 1024 && first.bytes.length === total) {
      const text = redact(first.bytes.toString("utf8"));
      if (Buffer.byteLength(JSON.stringify(text)) <= BYTES.inlineText) { end(h); return { file, view: { as: "markdown", text } }; }
    }
    const changed = () => { end(h); forget(sending); return fail("not-found", "This file changed while it was being sent. Open it again."); };
    const sending: string = transfer(owner, async (from, size, readSignal) => {
      if (!held.has(h)) fail("not-found", "Open this file again to download it.");
      gate();
      if (from >= total) { unkeep(h); return { bytes: Buffer.alloc(0), last: true, total }; }
      const want = Math.min(size, total - from);
      let bytes: Buffer;
      if (h.kept && from >= h.kept.from && from + want <= h.kept.from + h.kept.bytes.length) {
        bytes = h.kept.bytes.subarray(from - h.kept.from, from - h.kept.from + want);
      } else {
        const got = await read(from, Math.max(want, Math.min(REMOTE_WINDOW, total - from)), readSignal, true);
        if (got.total !== total || (got.etag ?? null) !== version) changed();
        bytes = got.bytes.subarray(0, want);
      }
      const last = from + bytes.length >= total;
      // (the whole file sent: its window goes; a seek back reads it again)
      if (last) unkeep(h);
      return { bytes, last, total };
    }, 0, { release: () => end(h), group: src.group });
    h.id = sending;
    const mime = detected === "application/octet-stream" ? entry.file.mime ?? detected : detected;
    if (["picture", "audio", "video"].includes(kind) && mime !== "image/svg+xml") return { file, view: { as: "media", mime, transfer: sending } };
    return { file, view: { as: "download", transfer: sending } };
  }

  const line = /^[ \t>*-]*`?MEDIA:(\/[^\n`]+?)`?[ \t]*$/gm;
  const inline = /MEDIA:(\/[^\s)"'`<>\]]+)/g;
  function linkedWords(text: string) {
    const paths = [...text.matchAll(line)].map((m) => m[1].trim());
    for (const match of text.matchAll(inline)) if (!paths.some((path) => path.startsWith(match[1]))) paths.push(match[1]);
    return { prose: redact(text.replace(line, "").replace(inline, "").replace(/\n{3,}/g, "\n\n").trim()), paths: [...new Set(paths)] };
  }
  return {
    download, reference,
    cardReference(agent: string, title: string, text: string, read: () => string, owner: string) {
      return remember({ agent, title, hash: textHash(text), read }, owner, {
        name: title + ".md", size: Buffer.byteLength(text), where: "Agent card",
      });
    },
    pageText(key: string, title: string, text: string, read: () => string, owner: string, on: () => boolean, where: string) {
      return remember({ agent: "page:" + key, title, hash: textHash(text), read, on }, owner, { name: title + ".md", size: Buffer.byteLength(text), where });
    },
    pageMedia(key: string, title: string, fileName: string, size: number, readBytes: () => Buffer | null | Promise<Buffer | null>, owner: string, on: () => boolean, where: string) {
      if (size < 0 || size > AUDIO_BUDGET) return null;
      return remember({ pageMedia: "page:" + key, title, readBytes, on }, owner, { name: fileName, size, where });
    },
    smallLine,
    pageFile(key: string, title: string, fileName: string, size: number, resolvePath: () => { abs: string; root: string } | Promise<{ abs: string; root: string }>, owner: string, on: () => boolean, where: string, fileId?: string, fileVer?: string) {
      if (size < 0 || size > 64 * 1024 * 1024) return null;
      return remember({ pageFile: "pagefile:" + key, title, resolvePath, on }, owner, { name: fileName, size, where, ...(fileVer ? { version: fileVer } : {}) }, fileId);
    },
    /** A file on another machine (RemotePart), as something that phone can open. `key` names it within the page's area
     *  and must change when the file does (its path, length and time), so an older reference is never the newer file. */
    pageRemote(key: string, title: string, fileName: string, size: number, readPart: RemotePart, owner: string, on: () => boolean, where: string, group?: string) {
      if (!Number.isSafeInteger(size) || size < 0 || size > REMOTE_MAX) return null;
      return remember({ pageRemote: "remote:" + key, title, readPart, on, ...(group ? { group } : {}) }, owner, { name: fileName, size, where });
    },
    remoteLine,
    /** A file in one of an area's folders, as something that phone can open. Null when it may not be offered. `fence`:
     *  the caller's own fence around `src.root`, when it is offering many files from one folder. */
    async catalogReference(src: CatalogSource, owner: string, fence?: Fence | null) {
      try {
        catalogGate(src);
        const around = fence === undefined ? await fenceOf(src.root, src.area) : fence, file = around && await around.file(src.path);
        return file ? remember(src, owner, { name: basename(src.path), size: file.size, where: src.where, version: file.version }, file.id) : null;
      } catch { return null; }
    },
    /** Open the same project file the line offered this phone, including its Files checks at every open. */
    projectFileOpener(ref: string, owner: string) {
      try {
        const { src, id } = sourceFor(ref, owner);
        return "area" in src && src.area === "projects" ? () => openedAs(src, id) : null;
      } catch { return null; }
    },
    /** A small picture, video poster, or first page of a document. The source has to be a catalog file already
     *  offered to this phone. The OS makes the small version when the phone first opens it. */
    smallReference(ref: string, owner: string, docpics = false) {
      try {
        const { src, file, id, version } = sourceFor(ref, owner);
        if (!("area" in src)) return null;
        const name = basename(src.path);
        // Keep the document's kind and filename available for the phone's fallback badge. The separate ref opens
        // the thumbnail through files.open, leaving the full document's ref usable for a tap.
        if (docpics && documentPicture(name)) {
          if (file.kind === "pdf" && !canDrawPdf(file.size)) return null;
          // A PDF edit also changes the preview ref, which is the phone's cache key.
          return remember({ small: src, version: file.kind === "pdf" ? version : undefined }, owner, { name, size: 0, where: src.where }, id);
        }
        if (!hasSmall(file)) return null;
        return remember({ small: src }, owner, { name: name.slice(0, name.length - extname(name).length) + ".webp", size: 0, where: src.where, ...(file.kind === "video" ? { kind: "video" as const } : {}) }, id);
      } catch { return null; }
    },
    async noteReference(src: { doc: string; from: string }, owner: string) {
      // The notes provider selected this link. Open and download still apply its normal linked-file check.
      try {
        requireOn(features.on("files"));
        const [abs, data] = await Promise.all([realpath(src.doc), realpath(DATA)]);
        const info = await stat(abs, { bigint: true });
        if (!info.isFile() || info.nlink !== 1n || blocked(src.doc) || blocked(abs) || inside(abs, data) || inData(abs) || inData(resolve(src.doc))) return null;
        return remember(src, owner, { name: basename(src.doc), size: Number(info.size), where: "" }, fileIdentity(info));
      } catch { return null; }
    },
    async export(ref: string, signal: AbortSignal) {
      const entry = sourceFor(ref), { src } = entry;
      if ("read" in src || "readBytes" in src || "resolvePath" in src || "readPart" in src) fail("off", "This file is only available on this page.");
      if ("small" in src) fail("off", "Send the picture itself, not its small version.");
      if ("jot" in src) fail("off", "This picture stays in Jot.");
      const source = await openedAs(src, entry.id);
      try {
        const name = displayFileName(basename(source.name)).replace(/[\\\p{C}]/gu, "-");
        if (!name || name === "." || name === ".." || Buffer.byteLength(name) > 255) fail("failed", "Use a shorter file name.");
        signal.throwIfAborted();
        const { path, size } = await staged(name, async (file) => { await copyHandle(source.handle, file, { limit: source.size, signal }); });
        return { path, name, size, mime: typeOf(name)[1] };
      } finally { await source.handle.close(); }
    },
    async exportRecording(text: string, signal: AbortSignal) {
      // Only the recording handler supplies these bytes, after checking which device owns the recording.
      const name = "Recording notes and transcript.md";
      const { path, size } = await staged(name, async (file) => { await file.writeFile(text, { signal }); signal.throwIfAborted(); });
      return { path, name, size, mime: typeOf(name)[1] };
    },
    /** A reply's words without the files it links, and which those are. */
    words: linkedWords,
    async links(text: string, from: string, owner?: string) {
      const { prose, paths } = linkedWords(text);
      return { text: prose, files: owner ? (await Promise.all(paths.map((doc) => linkReference({ doc, from }, owner)))).filter((file) => file !== null) : [] };
    },
    async roomLinks(text: string, from: string, owner?: string) {
      const { prose, paths } = linkedWords(text);
      const refs = owner ? await Promise.all(paths.map((doc) => roomReference(doc, from, owner))) : [];
      return { text: prose, files: refs.filter((file) => file !== null) };
    },
    async open(ref: string, owner: string, signal?: AbortSignal): Promise<Methods["files.open"]["r"]> {
      const known = refs.get(ref);
      if (!known || (!("read" in known.src) && !("readBytes" in known.src) && !("resolvePath" in known.src))) requireOn(features.on("files"));
      const entry = sourceFor(ref, owner), src = entry.src;
      if ("readPart" in src) return openRemote(entry as Ref & { src: PageRemote }, owner, signal);
      if ("resolvePath" in src) {
        const openPageFile = async () => {
          requireOn(src.on());
          let loc: { abs: string; root: string };
          try { loc = await src.resolvePath(); } catch { return fail("not-found", "That song is no longer available."); }
          let target: string, rootReal: string;
          try {
            rootReal = await realpath(loc.root);
            const st = await lstat(loc.abs);
            if (!st.isFile() || st.isSymbolicLink()) return fail("not-found", "That song is no longer available.");
            const dirReal = await realpath(dirname(loc.abs));
            if (!inside(dirReal, rootReal)) return fail("not-found", "That song is no longer available.");
            target = join(dirReal, basename(loc.abs));
          } catch { return fail("not-found", "That song is no longer available."); }
          const opened = await openChecked(target, (p) => { requireOn(src.on()); return openable(p) && inside(p, rootReal); });
          if (entry.id !== undefined && opened.id !== entry.id) {
            await opened.handle.close();
            return fail("not-found", CHANGED);
          }
          // Rewritten in place since it was offered (the same file, other bytes): an older link never opens it. The
          // page is read again, which offers the file as it is now.
          if (entry.version !== undefined) {
            let now = "";
            try { const st = await opened.handle.stat({ bigint: true }); now = `${st.mtimeNs}.${st.size}`; } catch {}
            if (now !== entry.version) {
              await opened.handle.close();
              return fail("not-found", CHANGED);
            }
          }
          return opened;
        };
        const openedFile = await openPageFile();
        try {
          if (openedFile.size > 64 * 1024 * 1024) fail("too-big", "That song is too large to play on the phone.");
          signal?.throwIfAborted();
          const mime = entry.file.mime ?? typeOf(entry.file.fileName ?? entry.file.name)[1];
          const transfer = fileTransfer(owner, openPageFile, openedFile.version);
          return { file: { ...entry.file, size: openedFile.size }, view: { as: "media", mime, transfer } };
        } finally { await openedFile.handle.close(); }
      }
      if ("readBytes" in src) {
        requireOn(src.on());
        const bytes = await src.readBytes();
        signal?.throwIfAborted();
        requireOn(src.on());
        if (!bytes || !bytes.length) fail("not-found", "That media is no longer available.");
        if (bytes.length > AUDIO_BUDGET) fail("too-big", "That media is too large to open on the phone.");
        const mime = entry.file.mime ?? typeOf(entry.file.fileName ?? entry.file.name)[1];
        return {
          file: { ...entry.file, size: bytes.length },
          view: { as: "media", mime, transfer: download(owner, () => { requireOn(src.on()); return bytes; }, bytes.length) },
        };
      }
      if ("read" in src) {
        const on = src.on ?? (() => features.on("crew"));
        requireOn(on());
        const text = src.read();
        if (src.hash !== textHash(text)) fail("not-found", src.on ? "Open this page again to get the latest text." : "Open the agent's card again to get the latest text.");
        if (entry.file.size <= 128 * 1024) return { file: entry.file, view: { as: "markdown", text } };
        const bytes = Buffer.from(text);
        return { file: entry.file, view: { as: "download", transfer: download(owner, () => { requireOn(on()); return bytes; }, bytes.length) } };
      }
      if ("small" in src) {
        // The picture itself is opened and checked as any catalog file is (its areas on, inside its folder, nothing
        // private), now and again at every part: the small version only ever comes from that checked picture.
        const made = await small(() => openedAs(src.small, entry.id, src.version), signal);
        signal?.throwIfAborted();
        const sending: string = transfer(owner, async (from, size, readSignal) => {
          const now = await small(async () => {
            const picture = await opened(src.small);
            if (picture.version !== made.version) {
              await picture.handle.close();
              forget(sending);
              fail("not-found", "This picture changed while it was being sent. Open it again.");
            }
            return picture;
          }, readSignal);
          return { bytes: now.bytes.subarray(from, from + size), last: from + size >= now.bytes.length, total: now.bytes.length };
        });
        return { file: { ...entry.file, size: made.bytes.length }, view: { as: "media", mime: "image/webp", transfer: sending } };
      }
      const source = await openedAs(src, entry.id);
      try {
        const file = { ...entry.file, size: source.size };
        if (file.kind === "note" && source.size <= 512 * 1024) {
          const text = redact(await source.handle.readFile("utf8"));
          // (quotes and line ends weigh more once they are written as JSON: a long one goes as a download instead)
          if (Buffer.byteLength(JSON.stringify(text)) <= BYTES.inlineText) return { file, view: { as: "markdown", text } };
          const bytes = Buffer.from(text);
          return { file, view: { as: "download", transfer: download(owner, async () => {
            if ("area" in src) catalogGate(src);
            else await place(src);
            return bytes;
          }, bytes.length) } };
        }
        signal?.throwIfAborted();
        const mime = file.mime ?? typeOf(file.fileName ?? file.name)[1];
        const transfer = fileTransfer(owner, () => opened(src), source.version);
        if (["picture", "audio", "video"].includes(file.kind) && mime !== "image/svg+xml") return { file, view: { as: "media", mime, transfer } };
        // A PDF too: as "pages" it never got the line's direct road (home Wi-Fi, Tailscale) and came down in small sealed
        // parts, and it was read whole at every open to count pages no app shows.
        return { file, view: { as: "download", transfer } };
      } finally { await source.handle.close(); }
    },
    /** A file the OS itself picked for that phone (a recording's audio), read the same way: by descriptor, a part at
     *  a time, and never a different file from the one its first part came from. When `cacheKey` is supplied, repeated
     *  reads for the same unchanged file reuse the same transfer id instead of restarting downloads on the phone. */
    fileDownload(owner: string, path: () => string, cacheKey?: string) {
      if (cacheKey) {
        const key = `${owner}:${cacheKey}`;
        let stamp: string | null = null;
        try {
          const abs = path(), info = lstatSync(abs, { bigint: true });
          if (info.isFile()) stamp = `${abs}|${fileIdentity(info)}`;
        } catch { /* fall through to a fresh transfer */ }
        const existing = stamp ? byDownloadKey.get(key) : undefined;
        const active = existing ? downloads.get(existing.id) : undefined;
        if (existing && active && existing.stamp === stamp && active.owner === owner && active.expires > Date.now() + 60_000) {
          active.expires = Date.now() + TTL;
          return existing.id;
        }
        const id = fileTransfer(owner, async () => openChecked(await realpath(path())).catch(() => fail("not-found", "Open this file again to download it.")));
        if (stamp) byDownloadKey.set(key, { id, stamp });
        return id;
      }
      return fileTransfer(owner, async () => openChecked(await realpath(path())).catch(() => fail("not-found", "Open this file again to download it.")));
    },
    async chunk(owner: string, id: string, seq: number, chunkSize = CHUNK, signal?: AbortSignal) {
      const found = lookup(downloads.get(id), "Open this file again to download it.");
      if (found.expires <= Date.now()) forget(id);
      if (!downloads.has(id) || found.owner !== owner) fail("not-found", "Open this file again to download it.");
      const from = seq * chunkSize;
      if (!Number.isSafeInteger(from) || from < 0) fail("failed", "Start the download again.");
      checkDownload(id, found);
      const part = await found.read(from, chunkSize, signal);
      checkDownload(id, found);
      found.expires = extended(found);
      return part;
    },
    /** Random access into a transfer this phone holds: `length` bytes from `offset` (a player seeking in a video),
     *  read exactly as a part is (`chunk`): the switches and every check again, from the checked descriptor, and only
     *  while the file is still the one the transfer began with. `total` is that file's size; `last` says this read
     *  reached its end. A read starting past the end is empty and last. */
    async range(owner: string, id: string, offset: number, length: number, signal?: AbortSignal) {
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length <= 0 || length > MAX_RANGE_CHUNK)
        fail("failed", "Ask for a smaller part of this file.");
      const found = lookup(downloads.get(id), "Open this file again to play it.");
      if (found.expires <= Date.now()) forget(id);
      if (!downloads.has(id) || found.owner !== owner) fail("not-found", "Open this file again to play it.");
      checkDownload(id, found);
      const part = await found.read(offset, length, signal);
      checkDownload(id, found);
      found.expires = extended(found);
      return { bytes: part.bytes, total: part.total, last: offset + part.bytes.length >= part.total };
    },
  };
}

export type LineFiles = ReturnType<typeof makeFiles>;
