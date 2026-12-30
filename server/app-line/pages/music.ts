// Music on the phone: Kira's download lists and added music folders (e.g. [1] MP3 Files).
//   ""                        all lists (or search across all saved songs)
//   list/<listId>             saved songs in one list, paginated and searchable
//   track/<listId>/<trackId>  one song: streamed MP3, cover art, audio metadata, and Edit / Trim / Restore actions
//
// Used directly as a clean PageDoc on older phone builds AND as the transport/action bridge for Build 17's
// native dark Now Playing + dual-handle trimmer screen without requiring a line-service upgrade.
import { createHash } from "node:crypto";
import { lstat } from "../../share-fs.ts";
import { basename } from "node:path";
import * as music from "../../music.ts";
import { fileIdentity } from "../fence.ts";
import { pageOffset } from "../shared.ts";
import { buttons, count, cut, definePage, doc, fail, fields, file, finder, lookup, pathTo, pictures, row, section, size, to } from "./kit.ts";

function fmtDuration(sec: number | null | undefined): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "";
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** What the OS's Shazam check says of a song that needs her, in the OS's own words (the web page's badge): sent on its row
 *  only to a phone that draws it (`can: ["songcheck"]`; doc.ts `fitFor` leaves it out for any other). */
function songCheck(track: music.Track): { state: "look" | "unknown"; say: string; why?: string } | undefined {
  if (!music.flagged(track) || !track.check) return undefined;
  const state = track.check.state === "unknown" ? "unknown" : "look";
  const why = cut(track.check.reason ?? "", 200);
  return { state, say: state === "unknown" ? "Shazam didn't know it" : "Needs a look", ...(why ? { why } : {}) };
}

type Ctx = Parameters<NonNullable<Parameters<typeof definePage>[0]["page"]>>[0];
/** A song row's small cover (music.coverThumb), offered only to a phone that draws it (`can: ["songcover"]`): nothing is
 *  made until the phone opens it, and `v` is what the phone keeps it by: what the cover is made from as it is on disk
 *  (music.coverStamp, from `stamps`), so a cover or tags replaced in place are made again; the song's revision only when
 *  that couldn't be read. */
function songCover(ctx: Ctx, listId: string, track: music.Track, stamps: Map<string, string>): { file: import("../protocol/messages.ts").FileRef; v: string } | undefined {
  if (!ctx.can("songcover")) return undefined;
  const v = stamps.get(`${listId}:${track.id}`) || revOf(track);
  const file = ctx.ref.media(`thumb:${listId}:${track.id}:${v}`, `${track.title || "Song"} cover`, "cover.jpg", 0, () => music.coverThumb(listId, track.id));
  return file ? { file, v } : undefined;
}

/** The cover stamps (music.coverStamp) of one page of songs, read together in the request's slow-read slot, only for a
 *  phone that draws covers. One that can't be read is left out (the row falls back to the song's revision). */
async function coverStamps(ctx: Ctx, rows: { listId: string; track: music.Track }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!ctx.can("songcover") || !rows.length) return out;
  // Each list's folder is looked up once for the page, and nothing on the way blocks (fix pass 2: music.coverStamps).
  const byList = new Map<string, string[]>();
  for (const { listId, track } of rows) byList.set(listId, [...(byList.get(listId) ?? []), track.id]);
  try {
    await ctx.read(async (work) => {
      await work.step();
      const got = await Promise.all([...byList].map(([listId, ids]) => music.coverStamps(listId, ids).catch(() => new Map<string, string>())));
      [...byList.keys()].forEach((listId, i) => got[i].forEach((stamp, id) => out.set(`${listId}:${id}`, stamp)));
    });
  } catch { /* cut short: revisions only */ }
  return out;
}

/**
 * One screenful of songs, its continuation anchored to the last song sent (`a.<end>.<key>`, fix pass 2): the next part
 * starts right after that song wherever it is now, so a song added or taken away before it neither skips nor repeats
 * one. That song gone itself: the part starts where it would have stood. A plain number (from this OS before, or a
 * phone holding one) still works as the place to start, and a phone keeps any `next` as it is, so every phone and OS
 * pair goes on as before.
 */
export function songSlice<T>(all: T[], cursor: string | null, keyOf: (item: T) => string, size = 60): { rows: T[]; next: string | null } {
  let from = 0;
  if (cursor !== null) {
    const anchored = /^a\.(\d{1,8})\.(\S{1,160})$/.exec(cursor);
    if (anchored) {
      const at = all.findIndex((item) => keyOf(item) === anchored[2]);
      from = at >= 0 ? at + 1 : Math.min(Math.max(0, Number(anchored[1]) - 1), all.length);
    } else from = pageOffset(cursor);
  }
  const rows = all.slice(from, from + size), end = from + rows.length, last = rows[rows.length - 1];
  if (!last || end >= all.length) return { rows, next: null };
  const key = keyOf(last);
  return { rows, next: /^\S{1,160}$/.test(key) ? `a.${end}.${key}` : String(end) };
}

function listById(id: string) {
  try { return music.get(id); } catch { return null; }
}

function savedCount(): number {
  let n = 0;
  for (const item of music.all()) n += item.counts?.done ?? 0;
  return n;
}

/** Short opaque revision token binding Trim/Restore buttons and media refs to the exact viewed track state. */
function revOf(track: music.Track): string {
  return createHash("sha256")
    .update(`${track.updatedAt}\0${track.file ?? ""}\0${track.trim?.at ?? ""}`)
    .digest("hex")
    .slice(0, 12);
}

/** A saved song's audio as it is on disk: which file, its trim, its modified time and size (`onDisk`), and the file's own
 *  identity. Not the song's revision (`updatedAt`): a change to the song's record alone (It's right) leaves it. */
export function audioVerOf(track: Pick<music.Track, "file" | "trim">, onDisk: string, identity: string): string {
  return createHash("sha256")
    .update(`${track.file ?? ""}\0${track.trim?.at ?? ""}\0${onDisk}\0${identity}`)
    .digest("hex")
    .slice(0, 12);
}

/** Map internal music/ffmpeg/fs errors to phone-safe messages without exposing NAS paths or raw diagnostics. */
function safeActionError(err: unknown, fallback: string, action: string): never {
  const msg = String((err as { message?: unknown })?.message ?? "");
  const code = Number((err as { code?: unknown })?.code ?? 0);
  console.warn(`[app-line/music] ${action} failed: ${msg.slice(0, 240)}`);
  if (/changed since you opened/i.test(msg)) fail("failed", "This song changed since you opened it. Reopen it and try again.");
  if (/trimmed already/i.test(msg)) fail("failed", "This song is already trimmed. Restore the original first to trim it again.");
  if (/hasn't been trimmed/i.test(msg)) fail("failed", "This song hasn't been trimmed yet.");
  if (/at least \d+ seconds/i.test(msg)) fail("failed", "Keep at least 5 seconds between start and end.");
  if (/another song is being trimmed/i.test(msg)) fail("busy", "Another song is being trimmed right now. Try again in a moment.");
  if (/tags are being written/i.test(msg)) fail("busy", "This song's tags are being saved right now. Try again in a moment.");
  if (/checked with Shazam|being checked right now/i.test(msg)) fail("busy", "This song is being checked right now. Try again in a moment.");
  if (/hasn't settled yet/i.test(msg)) fail("busy", "This song's trim is still being saved. Try again in a moment.");
  if (/downloading right now/i.test(msg)) fail("busy", "This song is downloading right now. Try again once it's done.");
  if (/needs a title and an artist/i.test(msg)) fail("failed", "This song needs a title and an artist to search for. Fix its details first.");
  if (/shared MP3/i.test(msg)) fail("failed", "This MP3 is shared across multiple lists and can't be modified here.");
  if (/too large/i.test(msg) || code === 413) fail("too-big", "This MP3 is too large to edit from the phone.");
  if (/before restore checks|retagged|replaced|checksum|doesn't match/i.test(msg)) {
    fail("failed", "The song was edited or replaced after trimming, so the original wasn't restored.");
  }
  if (/isn't there|not found|moved/i.test(msg) || code === 404) {
    fail("not-found", "That song's MP3 couldn't be found on disk.");
  }
  fail("failed", fallback);
}

function parseEditInput(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (!trimmed) fail("failed", "Enter a title or tag changes to save.");
  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch { fail("failed", "Could not read those tag changes."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail("failed", "Could not read those tag changes.");
    const patch: Record<string, string> = {};
    for (const key of music.TAG_FIELDS) {
      if (!Object.hasOwn(parsed, key)) continue;
      const val = (parsed as Record<string, unknown>)[key];
      if (typeof val === "string") patch[key] = val.trim();
    }
    if (!Object.keys(patch).length) fail("failed", "No song fields were changed.");
    return patch;
  }
  return { title: trimmed };
}

const TRIM_TEXT_RE = /^\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?$/;

function parseTrimInput(raw: string): { start: number; end?: number } {
  const trimmed = raw.trim();
  if (!trimmed) fail("failed", "Enter a start time in seconds.");
  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch { fail("failed", "Could not read those trim times."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail("failed", "Could not read those trim times.");
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.start !== "number" || !Number.isFinite(rec.start) || rec.start < 0) {
      fail("failed", "Start time must be a number in seconds.");
    }
    if (rec.end !== undefined) {
      if (typeof rec.end !== "number" || !Number.isFinite(rec.end) || rec.end <= rec.start) {
        fail("failed", "End time must be a number after start time.");
      }
      return { start: rec.start, end: rec.end };
    }
    return { start: rec.start };
  }
  if (!TRIM_TEXT_RE.test(trimmed)) fail("failed", "Enter seconds like 5-180 or 12.5.");
  const parts = trimmed.split(/\s*[-–]\s*/);
  const start = Number(parts[0]);
  if (!Number.isFinite(start) || start < 0) fail("failed", "Enter seconds like 5-180 or 12.5.");
  if (parts.length === 2) {
    const end = Number(parts[1]);
    if (!Number.isFinite(end) || end <= start) fail("failed", "End time must be after start time.");
    return { start, end };
  }
  return { start };
}

async function home(ctx: Ctx, q: string, cursor: string | null) {
  const lists = music.all();
  if (q) {
    const has = finder(q);
    const hits: { listId: string; listName: string; track: music.Track }[] = [];
    for (const item of lists) {
      const full = listById(item.id);
      if (!full) continue;
      for (const track of full.tracks) {
        if (track.state !== "done" || !track.file) continue;
        if (has(track.title, track.artist, track.album, track.file, full.name)) {
          hits.push({ listId: full.id, listName: full.name, track });
        }
      }
    }
    const { rows, next } = songSlice(hits, cursor, (h) => `${h.listId}:${h.track.id}`, 60);
    const stamps = await coverStamps(ctx, rows);
    return doc("Music", [
      !cursor && rows.length ? section("Matches", hits.length) : null,
      ...rows.map(({ listId, listName, track }) => row(cut(track.title || track.file || "Untitled", 90), {
        id: `${listId}:${track.id}`,
        sub: [track.artist, listName].filter(Boolean).join(" · "),
        value: fmtDuration(track.duration),
        ...(track.trim ? { lead: { tag: "Trimmed" } } : {}),
        check: songCheck(track),
        cover: songCover(ctx, listId, track, stamps),
        open: to.path(pathTo("track", listId, track.id)),
      })),
    ], {
      sub: count(hits.length, "song"),
      search: { hint: "Find a song or artist" },
      empty: "No saved song matches that.",
      next,
    });
  }

  // Folders first (e.g. [1] MP3 Files), then download lists.
  const sorted = [...lists].sort((a, b) => Number(!!b.source) - Number(!!a.source));
  const folders = sorted.filter((l) => !!l.source);
  const downloads = sorted.filter((l) => !l.source);
  const blocks = [
    ...(folders.length ? [
      section("Folders", folders.length),
      ...folders.map((l) => row(cut(l.name, 90), {
        id: l.id,
        sub: "Folder",
        value: count(l.counts?.done ?? 0, "song"),
        open: to.path(pathTo("list", l.id)),
      })),
    ] : []),
    ...(downloads.length ? [
      section("Downloads", downloads.length),
      ...downloads.map((l) => row(cut(l.name, 90), {
        id: l.id,
        sub: "Downloads",
        value: count(l.counts?.done ?? 0, "song"),
        open: to.path(pathTo("list", l.id)),
      })),
    ] : []),
  ];
  return doc("Music", blocks, {
    sub: count(savedCount(), "song"),
    search: { hint: "Find a song or artist" },
    empty: "No music lists yet. Add a folder or download list in Music on your OS.",
  });
}

async function listPage(ctx: Ctx, listId: string, q: string, cursor: string | null) {
  const list = lookup(listById(listId), "That music list is no longer there.");
  const has = finder(q);
  const saved = list.tracks.filter((t) => t.state === "done" && !!t.file && (!q || has(t.title, t.artist, t.album, t.file)));
  const { rows, next } = songSlice(saved, cursor, (t) => t.id, 60);
  const stamps = await coverStamps(ctx, rows.map((track) => ({ listId: list.id, track })));
  return doc(cut(list.name, 90), [
    !cursor && rows.length ? section(q ? "Matches" : list.source ? "Folder Songs" : "Downloaded Songs", saved.length) : null,
    ...rows.map((track) => row(cut(track.title || track.file || "Untitled", 90), {
      id: track.id,
      sub: [track.artist, track.album].filter(Boolean).join(" · "),
      value: fmtDuration(track.duration),
      ...(track.trim ? { lead: { tag: "Trimmed" } } : {}),
      check: songCheck(track),
      cover: songCover(ctx, list.id, track, stamps),
      open: to.path(pathTo("track", list.id, track.id)),
    })),
  ], {
    sub: [list.source ? "Folder" : "Downloads", count(saved.length, "song")].join(" · "),
    search: { hint: "Filter songs" },
    empty: q ? "No song in this list matches that." : "No saved songs in this list yet.",
    next,
  });
}

async function trackPage(listId: string, trackId: string, ctx: Ctx) {
  const list = lookup(listById(listId), "That music list is no longer there.");
  const track = lookup(list.tracks.find((t) => t.id === trackId), "That song is no longer in this list.");
  if (track.state !== "done" || !track.file) fail("not-found", "That song isn't saved on disk yet.");

  // Bound metadata probing inside the page kit's slow-read slot; artwork bytes are read lazily only when opened.
  const { info, hint, offeredId, onDisk, coverVer } = await ctx.read(async (work) => {
    await work.step();
    let meta: Awaited<ReturnType<typeof music.trackInfo>> | null = null;
    try { meta = await music.trackInfo(list.id, track.id); } catch { /* fall back to stored track metadata */ }
    await work.step();
    const cover = await music.coverHint(list.id, track.id, !!meta?.hasEmbeddedCover);
    let fid: string | undefined, disk = "";
    try {
      const st = await lstat((await music.songFile(list.id, track.id)).abs, { bigint: true });
      if (st.isFile() && !st.isSymbolicLink()) { fid = fileIdentity(st); disk = `${st.mtimeNs}.${st.size}`; }
    } catch {}
    const stamp = cover ? await music.coverStamp(list.id, track.id).catch(() => "") : "";
    return { info: meta, hint: cover, offeredId: fid, onDisk: disk, coverVer: stamp };
  });

  const title = track.title || basename(track.file) || "Untitled";
  const rev = revOf(track);
  // The audio's own identity: the MP3 as it is on disk (which file, its trim, its modified time and size), never the
  // song's revision. Marking it right (or anything else that changes only the song's record) keeps the same file ref,
  // so a phone playing it never stops and brings the same file down again (Build 33 fix pass).
  const audioVer = audioVerOf(track, onDisk, offeredId ?? String(info?.size ?? 0));
  const ver = `${rev}:${offeredId ?? info?.size ?? 0}`;
  const audioRef = ctx.ref.mediaFile(
    `audio:${list.id}:${track.id}:${audioVer}`,
    title,
    basename(track.file),
    info?.size ?? 0,
    () => music.songFile(list.id, track.id),
    offeredId,
    // Bound to the MP3 as it is on disk now: rewritten in place later (the same file, other bytes), this link is
    // refused and the page offers the file as it is then (fix pass 2).
    onDisk || undefined,
  );
  const coverRef = hint
    ? ctx.ref.media(
      `cover:${list.id}:${track.id}:${coverVer || ver}`,
      `${title} cover`,
      `cover.${hint.ext}`,
      0,
      async () => (await music.coverFor(list.id, track.id))?.data ?? null,
    )
    : null;

  const durationSec = info?.duration ?? track.duration ?? null;
  const check = songCheck(track);
  const trimNote = track.trim
    ? `Trimmed · ${fmtDuration(durationSec) || `${Math.round(durationSec ?? 0)}s`}`
    : "";

  // Trim and Restore action IDs include `~<rev>`, so kit.ts's offered() check automatically rejects stale presses.
  const actionList = [
    { id: "edit", label: "Edit song details", ask: { prompt: "Title or JSON tags", hint: title, button: "Save" } },
    { id: `trim~${rev}`, label: "Trim song", ask: { prompt: "Start and end in seconds (e.g. 5-180)", hint: "0-180", button: "Save trim" } },
    ...(track.trim?.original ? [{ id: `restore~${rev}`, label: "Restore original", confirm: "Restore the untrimmed original MP3?" }] : []),
    // The check's own two answers (the web page's It's right and Find another), only to a phone that draws the mark,
    // and only on a song that needs a look: a press is bound to the song as it was shown (`~<rev>`).
    ...(check && ctx.can("songcheck") ? [
      { id: `ok~${rev}`, label: "It's right" },
      { id: `another~${rev}`, label: "Find another", confirm: "Download this song again from the next YouTube result, and keep the copy you have in Replaced songs?" },
    ] : []),
  ];

  return doc(cut(title, 90), [
    audioRef ? file(audioRef, [track.artist, fmtDuration(durationSec)].filter(Boolean).join(" · ") || "MP3 audio") : null,
    coverRef ? pictures([{ file: coverRef, label: "Cover art" }]) : null,
    buttons(...actionList),
    section("Details"),
    fields(
      { label: "Title", value: track.title },
      { label: "Artist", value: track.artist },
      { label: "Album", value: track.album },
      { label: "Album artist", value: track.albumArtist },
      { label: "Track", value: track.track != null ? String(track.track) : "" },
      { label: "Disc", value: track.disc != null ? String(track.disc) : "" },
      { label: "Year", value: track.year != null ? String(track.year) : "" },
      { label: "Genre", value: track.genre },
      { label: "Length", value: fmtDuration(durationSec) },
      { label: "Seconds", value: typeof durationSec === "number" && Number.isFinite(durationSec) ? durationSec.toFixed(3) : "" },
      { label: "Bitrate", value: info?.bitrate ? `${info.bitrate} kbps` : "" },
      { label: "Sample rate", value: info?.sampleRate ? `${(info.sampleRate / 1000).toFixed(1)} kHz` : "" },
      { label: "Channels", value: info?.channels === 2 ? "Stereo" : info?.channels === 1 ? "Mono" : info?.channels ? String(info.channels) : "" },
      { label: "Size", value: info?.size ? size(info.size) : "" },
      { label: "Format", value: info?.codec ? info.codec.toUpperCase() : "MP3" },
      { label: "ID3", value: info?.id3Version ?? "" },
      { label: "Trim", value: trimNote },
      { label: "Shazam check", value: check?.say ?? "" },
      { label: "Shazam note", value: check?.why ?? "" },
      { label: "Original", value: track.trim?.original ? "available" : "" },
      { label: "Revision", value: rev },
      { label: "List", value: list.name },
    ),
  ], {
    sub: [track.artist, fmtDuration(durationSec)].filter(Boolean).join(" · "),
  });
}

/** The song a check answer is for: on its own song page, still needing a look, and as it was when the button was shown. */
function flaggedFor(parts: string[], actId: string): music.Track {
  const [kind, listId, trackId] = parts;
  if (kind !== "track" || !listId || !trackId) fail("not-found", "Open a song first.");
  const list = lookup(listById(listId), "That music list is no longer there.");
  const track = lookup(list.tracks.find((t) => t.id === trackId), "That song is no longer in this list.");
  const wantRev = actId.split("~")[1] ?? "";
  if (!wantRev || wantRev !== revOf(track) || !music.flagged(track)) fail("failed", "This song changed since you opened it. Reopen it and try again.");
  return track;
}

export default definePage({
  area: "music",
  fact: () => ({ fact: count(savedCount(), "song") }),
  actions: {
    async edit(ctx, act) {
      const [kind, listId, trackId] = ctx.parts;
      if (kind !== "track" || !listId || !trackId) fail("not-found", "Open a song first.");
      const patch = parseEditInput(act.text ?? "");
      try {
        await music.updateTrack(listId, trackId, patch);
      } catch (err) {
        safeActionError(err, "Could not save song details.", "edit");
      }
      return { say: "Song details saved." };
    },
    async trim(ctx, act) {
      const [kind, listId, trackId] = ctx.parts;
      if (kind !== "track" || !listId || !trackId) fail("not-found", "Open a song first.");
      const list = lookup(listById(listId), "That music list is no longer there.");
      const track = lookup(list.tracks.find((t) => t.id === trackId), "That song is no longer in this list.");
      if (track.state !== "done" || !track.file) fail("not-found", "That song isn't saved on disk yet.");
      const wantRev = act.id.split("~")[1] ?? "";
      if (!wantRev || wantRev !== revOf(track)) fail("failed", "This song changed since you opened it. Reopen it and try again.");
      const range = parseTrimInput(act.text ?? "");
      try {
        await music.trimIntro(listId, trackId, { ...range, file: track.file, version: track.updatedAt });
      } catch (err) {
        safeActionError(err, "Could not trim this song.", "trim");
      }
      return { say: "Trim saved. Original kept in Trim originals." };
    },
    /** It's right: the owner listened, and it's the song (music.confirmTrack, the web page's button). */
    async ok(ctx, act) {
      const track = flaggedFor(ctx.parts, act.id);
      try {
        music.confirmTrack(ctx.parts[1], track.id);
      } catch (err) {
        safeActionError(err, "Could not mark this song right.", "ok");
      }
      return { say: "Marked right. It no longer needs a look." };
    },
    /** Find another: the next search result, checked with Shazam; the copy she has goes to Replaced songs (music.fixTrack). */
    async another(ctx, act) {
      const track = flaggedFor(ctx.parts, act.id);
      try {
        music.fixTrack(ctx.parts[1], track.id);
      } catch (err) {
        safeActionError(err, "Could not look for another copy.", "another");
      }
      return { say: "Looking for another copy. The song is back in this list once it's in." };
    },
    async restore(ctx, act) {
      const [kind, listId, trackId] = ctx.parts;
      if (kind !== "track" || !listId || !trackId) fail("not-found", "Open a song first.");
      const list = lookup(listById(listId), "That music list is no longer there.");
      const track = lookup(list.tracks.find((t) => t.id === trackId), "That song is no longer in this list.");
      if (track.state !== "done" || !track.file) fail("not-found", "That song isn't saved on disk yet.");
      const wantRev = act.id.split("~")[1] ?? "";
      if (!wantRev || wantRev !== revOf(track)) fail("failed", "This song changed since you opened it. Reopen it and try again.");
      try {
        await music.restoreTrim(listId, trackId, { file: track.file, version: track.updatedAt });
      } catch (err) {
        safeActionError(err, "Could not restore the original MP3.", "restore");
      }
      return { say: "Original MP3 restored." };
    },
  },
  page(ctx) {
    const [kind, a, b, extra] = ctx.parts;
    if (!kind) return home(ctx, ctx.q, ctx.cursor);
    if (kind === "list" && a && b === undefined) return listPage(ctx, a, ctx.q, ctx.cursor);
    if (kind === "track" && a && b && extra === undefined) return trackPage(a, b, ctx);
    return fail("not-found", "That page is no longer there. Go back and open it again.");
  },
});
