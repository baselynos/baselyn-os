// Music in Pages: the owner's songs as one database, laid out like the Notion "Songs" database Kira kept. "Bring Music into Pages" (POST /os/api/pages/music) makes:
//   🎵 Music        the page, with the database on it
//     Songs         Song # (the name), Song, Artist, Albums, Track #, Year, Match Confidence, Downloaded, Duplicate,
//                   Duplicate of Song #, Genre, Link to Spotify, Link to YouTube, Link to lyrics   ← hers
//                   Download Status, Shazam, YouTube video, MP3, ISRC, Spotify ID                  ← Music's, locked
// Her columns come from a seed (her Notion rows, sent with the request): a new Song # becomes a row, and a row whose
// columns are still exactly what the last seed wrote takes the seed's newer values (so Notion can catch up while she
// still works there); once she changes a row here, a seed never writes it again. Song # is the row's key and stays. Music's columns replace Notion's two formulas with what's true on the NAS: is
// there an MP3, what the Shazam check said, where the file is. They're refreshed whenever a Music page is read. A song
// on a Music list that no row has gets a row of its own ("M1", "M2"…, so it never takes a number her Notion uses; a later
// seed row for the same song takes that row over), so a new list shows up here by itself.
// Rows are found again by their key (pages.ext "music:song:<Song #>" or "music:track:<Music's id>"), never by name. A
// Music song is matched to a row once (its Spotify id, else its artist and title) and that match is kept, so fixing a
// spelling here doesn't lose it; one song on two lists is one row. Nothing is ever deleted: a song that leaves Music
// keeps its row, and a row she put in the trash stays there (its song isn't given a new row). What a seed wrote and which
// row each Music song is matched to: data/pages-music.json. Needs both the pages and music features.
// A row also shows the YouTube video each of its songs came from (so Kira can say "not that one"):
// its title, channel, length, a link and the thumbnail (row(), GET /os/api/pages/music/rows/:id), the other videos she
// can pick instead (others()), and Retry (retry()), which downloads the song again from the one she picked or pasted, or
// from Music's next best, first in line; the old MP3 goes to Replaced songs, never deleted (server/music.ts retryTrack).
// Her edits go the other way too (ownerUpdate, the owner's PATCH /os/api/pages/:id only): Song, Artist, Albums, Track #,
// Year and Genre changed on a row go into the Music songs already matched to it (data/pages-music.json `tracks`, never a new
// match by name), each saved MP3 retagged and moved to match as an edit in Music would (server/music.ts updateTrack).
// A seed, a sync and an agent never write into Music; her other columns, Shazam and the links stay where they are.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as pages from "./pages.ts";
import * as features from "./features.ts";
import { DATA } from "./config.ts";
import { looseKey, spotifyIdOf } from "./music-parse.ts";
import * as unfurl from "./unfurl.ts";
import { cleanValue, plainText, type Block, type Option, type Prop, type Schema, type Value, type Values, type View } from "../src/lib/pages-model.ts";

type Rec = Record<string, any>;
type MusicMod = typeof import("./music.ts");
let mod: Promise<MusicMod> | null = null;
const music = () => (mod ??= import("./music.ts").catch((e) => { mod = null; throw e; }));
const fail = (code: number, message: string) => Object.assign(new Error(message), { code });

// Fixed ids (12 characters, a–z 0–9), so a sync finds its own properties and options again
const P = {
  no: "msno00000000", song: "mssong000000", artist: "msartist0000", albums: "msalbums0000", track: "mstrack00000", confidence: "msconf000000",
  downloaded: "msdownloaded", duplicate: "msdup0000000", dupOf: "msdupof00000", genre: "msgenre00000", spotify: "msspotify000", youtube: "msyoutube000",
  lyrics: "mslyrics0000", status: "msstatus0000", shazam: "msshazam0000", mp3: "msmp30000000", isrc: "msisrc000000", sid: "mssid0000000",
  video: "msvideo00000", year: "msyear000000",
};
// the YouTube video a row's song came from: "Title · Channel · 3:45" (added 2026-11-07, after Shazam; a database made
// before it gets it on its next sync)
const VIDEO_PROP: Prop = { id: P.video, name: "YouTube video", type: "text", locked: true };
// her Year, after Track # (added 2026-11-24): hers to change, and an MP3 tag like Track #; a database made before it gets
// it on its next sync, blank on every row (nothing is filled in from Music or Notion)
const YEAR_PROP: Prop = { id: P.year, name: "Year", type: "number", format: "ungrouped" };
// her labels and their colours, as in her Notion (Notion's "gray" is Pages' "grey")
const CONFIDENCE: Option[] = [
  { id: "mcextreme000", name: "Extreme", color: "pink" }, { id: "mcconfirmed0", name: "Confirmed", color: "green" },
  { id: "mclikely0000", name: "Likely", color: "yellow" }, { id: "mccheck00000", name: "Check match", color: "orange" },
  { id: "mcfailed0000", name: "failed", color: "blue" }, { id: "mcreplace000", name: "replace to audio", color: "default" },
  { id: "mcdupe000000", name: "dupe", color: "purple" }, { id: "mckid0000000", name: "kid", color: "grey" },
];
const DUPLICATE: Option[] = [{ id: "mdyes0000000", name: "Yes", color: "orange" }, { id: "mdno00000000", name: "No", color: "green" }];
const STATUS = { downloaded: "dsdownloaded", waiting: "dswaiting000", failed: "dsfailed0000", needs: "dsneeds00000" } as const;
const STATUS_OPTIONS: Option[] = [
  { id: STATUS.downloaded, name: "Downloaded", color: "green" }, { id: STATUS.waiting, name: "Waiting to download", color: "blue" },
  { id: STATUS.failed, name: "Didn't download", color: "red" }, { id: STATUS.needs, name: "Not in Music", color: "grey" },
];
const SHAZAM = { verified: "shverified00", owner: "showner00000", look: "shlook000000", unknown: "shunknown000", moved: "shmoved00000", unchecked: "shunchecked0" } as const;
const SHAZAM_OPTIONS: Option[] = [
  { id: SHAZAM.verified, name: "Verified", color: "green" }, { id: SHAZAM.owner, name: "You said it's right", color: "pink" },
  { id: SHAZAM.look, name: "Needs a look", color: "orange" }, { id: SHAZAM.unknown, name: "Shazam didn't know it", color: "yellow" },
  { id: SHAZAM.moved, name: "Moved", color: "grey" }, { id: SHAZAM.unchecked, name: "Not checked", color: "default" },
];
const EXT = { root: "music:root", songs: "music:songs", song: (no: number | string) => `music:song:${no}` };
const TRACK_EXT = (id: string) => `music:track:${id}`;
const HERS = [P.song, P.artist, P.albums, P.track, P.confidence, P.downloaded, P.duplicate, P.dupOf, P.genre, P.spotify, P.youtube, P.lyrics];
const hersOf = (v: Values) => JSON.stringify(HERS.map((k) => v[k] ?? null));
// seeds: row key → her columns as a seed (or Music, making the row) last wrote them; tracks: Music's song id → row id;
// aliases: row id → every Spotify id ("s:…") and artist + title ("n:…") a song matched to it has had, kept after the song leaves;
// unsent: row id → her shared columns (property ids) whose last edit didn't reach all of its Music songs (ownerUpdate);
// cols: the unlocked columns a sync has given the database once (Year), so one she deletes isn't put back
type State = { seeds: Record<string, string>; tracks: Record<string, string>; aliases: Record<string, string[]>; unsent: Record<string, string[]>; cols: string[]; next: number };
const STATE = join(DATA, "pages-music.json");
function readState(): State {
  try { const x = JSON.parse(readFileSync(STATE, "utf8")); return { seeds: x.seeds ?? {}, tracks: x.tracks ?? {}, aliases: x.aliases ?? {}, unsent: x.unsent ?? {}, cols: Array.isArray(x.cols) ? x.cols : [], next: Number(x.next) || 1 }; }
  catch { return { seeds: {}, tracks: {}, aliases: {}, unsent: {}, cols: [], next: 1 }; }
}
function writeState(st: State) { const tmp = `${STATE}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(st), { mode: 0o600 }); renameSync(tmp, STATE); }
/** A seed row's key: its Song # as she wrote it ("12", "12a"); empty is no key. */
const songKey = (no: unknown) => text(no, 60);

function songsSchema(genres: string[]): Schema {
  const lock = { locked: true };
  const props: Prop[] = [
    { id: P.no, name: "Song #", type: "title" },
    { id: P.song, name: "Song", type: "text" },
    { id: P.artist, name: "Artist", type: "text" },
    { id: P.albums, name: "Albums", type: "text" },
    { id: P.track, name: "Track #", type: "number" },
    YEAR_PROP,
    { id: P.confidence, name: "Match Confidence", type: "select", options: CONFIDENCE },
    { id: P.status, name: "Download Status", type: "select", options: STATUS_OPTIONS, ...lock },
    { id: P.shazam, name: "Shazam", type: "select", options: SHAZAM_OPTIONS, ...lock },
    VIDEO_PROP,
    { id: P.downloaded, name: "Downloaded", type: "checkbox" },
    { id: P.duplicate, name: "Duplicate", type: "select", options: DUPLICATE },
    { id: P.dupOf, name: "Duplicate of Song #", type: "number" },
    { id: P.genre, name: "Genre", type: "multi", options: genres.slice(0, 200).map((g, i) => ({ id: `mg${String(i).padStart(10, "0")}`, name: g, color: "default" as const })) },
    { id: P.spotify, name: "Link to Spotify", type: "url" },
    { id: P.youtube, name: "Link to YouTube", type: "url" },
    { id: P.lyrics, name: "Link to lyrics", type: "url" },
    { id: P.mp3, name: "MP3", type: "text", ...lock },
    { id: P.isrc, name: "ISRC", type: "text", ...lock },
    { id: P.sid, name: "Spotify ID", type: "text", ...lock },
  ];
  const views: View[] = [
    { id: "msvall000000", name: "All songs", type: "table", widths: { [P.no]: 90, [P.song]: 240, [P.artist]: 180, [P.albums]: 200, [P.video]: 280, [P.mp3]: 260 } },
    { id: "msvlook00000", name: "Needs a look", type: "table", filter: [{ prop: P.shazam, op: "is", value: SHAZAM.look }], widths: { [P.no]: 90, [P.song]: 240, [P.artist]: 180 } },
    { id: "msvneeds0000", name: "Not in Music", type: "table", filter: [{ prop: P.status, op: "is", value: STATUS.needs }], widths: { [P.no]: 90, [P.song]: 240, [P.artist]: 180 } },
    { id: "msvboard0000", name: "By confidence", type: "board", group: P.confidence, show: [P.song, P.artist, P.shazam] },
  ];
  return { props, views };
}

/** One of her Notion rows, as `seed` carries it (Song # is the key; every other field may be missing). */
export type SeedRow = {
  no: number | string; song?: string; artist?: string; albums?: string; track?: number | null; confidence?: string | null; downloaded?: boolean;
  duplicate?: string | null; duplicateOf?: number | null; genre?: string[]; spotify?: string | null; youtube?: string | null; lyrics?: string | null; spotifyId?: string | null;
};
const text = (v: unknown, max = 500) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && String(v ?? "").trim() !== "" ? n : null; };
const url = (v: unknown) => { const s = text(v, 1000); return /^https?:\/\//i.test(s) ? s : null; };
const optionId = (opts: Option[], name: unknown) => { const n = text(name).toLowerCase(); return n ? opts.find((o) => o.name.toLowerCase() === n)?.id ?? null : null; };

/** Her columns for a new row, from a seed row (or from a Music song when no seed row has it). */
function herValues(r: SeedRow, genres: Option[]): Values {
  const g = (r.genre ?? []).map((x) => genres.find((o) => o.name.toLowerCase() === text(x).toLowerCase())?.id).filter(Boolean) as string[];
  return {
    [P.song]: text(r.song) || null, [P.artist]: text(r.artist) || null, [P.albums]: text(r.albums) || null, [P.track]: num(r.track),
    [P.confidence]: optionId(CONFIDENCE, r.confidence), [P.downloaded]: r.downloaded === true ? true : null, [P.duplicate]: optionId(DUPLICATE, r.duplicate),
    [P.dupOf]: num(r.duplicateOf), [P.genre]: g.length ? g : null, [P.spotify]: url(r.spotify), [P.youtube]: url(r.youtube), [P.lyrics]: url(r.lyrics),
  };
}
type Song = Awaited<ReturnType<MusicMod["allTracks"]>>[number];
const clock = (s: number | null | undefined) => (typeof s === "number" && Number.isFinite(s) && s >= 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** The video a song's MP3 came from: a saved song's, or while a fix is on its way, the one it's replacing. */
const usedVideo = (t: Song) => {
  const v = t.state === "done" ? t : t.replacing;
  return v?.videoId && v.url ? { id: v.videoId, url: v.url, title: v.videoTitle, channel: v.channel ?? null, duration: v.duration } : null;
};
/** The YouTube video column: "Title · Channel · 3:45" (stored as text, so a "<3" in a title stays a "<3"). */
function videoText(t: Song | undefined) {
  const v = t ? usedVideo(t) : null;
  if (!v) return null;
  return esc([text(v.title, 200) || "A YouTube video", text(v.channel, 100), clock(v.duration)].filter(Boolean).join(" · "));
}
/** Music's columns for a row: the song on a Music list it matches, or none (`all`: every song matched to the row, for
 *  the video column, which shows the first one that came from YouTube). */
function musicValues(t: Song | undefined, spotifyId: string | null, all: Song[] = t ? [t] : []): Values {
  const c = t?.check;
  const shazam = !t || t.state !== "done" ? null
    : c?.by === "owner" ? SHAZAM.owner : c?.state === "verified" ? SHAZAM.verified : c?.state === "look" ? SHAZAM.look
    : c?.state === "unknown" ? SHAZAM.unknown : c?.state === "moved" ? SHAZAM.moved : SHAZAM.unchecked;
  const status = !t ? STATUS.needs : t.state === "done" ? (c?.state === "moved" ? STATUS.needs : STATUS.downloaded) : t.state === "failed" ? STATUS.failed : STATUS.waiting;
  return {
    // a song being downloaded again (a fix, a Retry) still has its MP3 where it was until the new one is in
    [P.status]: status, [P.shazam]: shazam, [P.mp3]: (t?.state === "done" && c?.state !== "moved") || ((t?.state === "waiting" || t?.state === "downloading") && t.replacing) ? t.where : null,
    [P.isrc]: t?.isrc ?? null, [P.sid]: t?.spotifyId ?? spotifyId ?? null,
    [P.video]: videoText(t && usedVideo(t) ? t : best(all.filter((x) => usedVideo(x)))),
  };
}

/** Is Music in Pages, and where. Null when it was never brought in (or its page is gone for good). */
export function linked() {
  const root = pages.byExt(EXT.root);
  return root ? { root: root.id as string } : null;
}

let last = 0, running = false;
const EVERY = process.env.NODE_ENV === "test" ? 0 : 15_000;

/** Which of a row's Music songs it shows: a saved one first (Shazam's best word on it), then one on its way, then a failed one. */
const RANK: Record<string, number> = { done: 0, downloading: 1, waiting: 1, failed: 2 };
// a copy in her own folder (MP3 Files) first, a moved copy behind one that's there
const rank = (t: Song) => (t.state === "done" && t.check?.state === "moved" ? 1.5 : (RANK[t.state] ?? 3) - (t.state === "done" && t.inFolder ? 0.5 : 0));
const best = (ts: Song[]) => [...ts].sort((a, b) => rank(a) - rank(b) || Number(b.check?.state === "verified") - Number(a.check?.state === "verified"))[0];

/** Spotify id → row and artist + title → row, over Music's own rows (in the trash too): their values, and the songs
 *  already matched to them. */
function indexRows(rows: Rec[], tracks: Song[], st: State) {
  const bySid = new Map<string, Rec>(), byName = new Map<string, Rec>();
  const mine = rows.filter((r) => String(r.ext ?? "").startsWith("music:"));
  const byRow = new Map(mine.map((r) => [r.id as string, r]));
  // a text value is stored as inline HTML ("&amp;"): names are compared as plain text
  const plain = (v: unknown) => plainText(String(v ?? ""));
  const put = (r: Rec, sid: unknown, artist: unknown, song: unknown) => {
    if (typeof sid === "string" && sid && !bySid.has(sid)) bySid.set(sid, r);
    const k = song ? looseKey(plain(artist), plain(song)) : "";
    if (k && !byName.has(k)) byName.set(k, r);
  };
  for (const r of mine) put(r, r.vals?.[P.sid], r.vals?.[P.artist], r.vals?.[P.song]);
  for (const t of tracks) { const r = byRow.get(st.tracks[t.id]); if (r) put(r, t.spotifyId, t.artist, t.title); }
  for (const [rid, keys] of Object.entries(st.aliases)) {
    const r = byRow.get(rid);
    if (r) for (const k of keys) { const m = k.startsWith("s:") ? bySid : byName; if (!m.has(k.slice(2))) m.set(k.slice(2), r); }
  }
  return { bySid, byName };
}
/** Remember a song's Spotify id and names on the row it's matched to (they still find the row after it leaves Music). */
function alias(st: State, rowId: string, t: Song) {
  const keys = new Set(st.aliases[rowId] ?? []);
  const before = keys.size;
  if (t.spotifyId) keys.add(`s:${t.spotifyId}`);
  if (t.title) keys.add(`n:${looseKey(t.artist, t.title)}`);
  if (keys.size === before) return false;
  st.aliases[rowId] = [...keys].slice(-50);
  return true;
}

/** Bring Music's columns up to date on every row, and give a row to each Music song no row has. Only Music's columns are
 *  written on rows that exist; a row in the trash isn't touched (and its song gets no new row). */
export async function sync(): Promise<{ rows: number; added: number } | null> {
  if (!features.on("music") || !features.on("pages")) return null;
  const songsDb = pages.byExt(EXT.songs);
  if (!songsDb) return null;
  const tracks = (await music()).allTracks();
  return pages.inTx(() => {
    pages.addSyncedProp(songsDb.id, VIDEO_PROP, P.shazam); // a Songs database made before the video column
    const st = readState();
    let changed = false;
    // a Songs database made before the Year column: it once, after Track #, every row blank (only the schema changes:
    // her columns, views, notes and values stay, no MP3 is touched); never beside a Year column of her own
    if (!st.cols.includes(P.year)) {
      const props = pages.schemaById(songsDb.id).props as Prop[];
      const hers = props.some((p) => p.id !== P.year && p.name.trim().toLowerCase() === "year");
      if (props.some((p) => p.id === P.year) || (!hers && pages.addSyncedProp(songsDb.id, YEAR_PROP, P.track))) { st.cols.push(P.year); changed = true; }
    }
    const rows = pages.syncedRows(songsDb.id) as Rec[];
    const byId = new Map(rows.map((r) => [r.id as string, r]));
    for (const [tid, rid] of Object.entries(st.tracks)) if (!byId.has(rid)) { delete st.tracks[tid]; changed = true; } // a row deleted for good
    // match each Music song not matched yet: its Spotify id, else its artist and title (once; the match is kept). Only
    // Music's own rows (a row she made by hand isn't kept up to date); a row answers to its own names and to those of the
    // songs already matched to it, so a spelling she fixed here still finds the next copy of that song
    const { bySid, byName } = indexRows(rows, tracks, st);
    for (const t of tracks) {
      if (st.tracks[t.id]) continue;
      const r = (t.spotifyId && bySid.get(t.spotifyId)) || (t.title ? byName.get(looseKey(t.artist, t.title)) : undefined);
      if (r) {
        st.tracks[t.id] = r.id; changed = true;
        // its own id and names find this row too, for the next copy in this same pass
        if (t.spotifyId && !bySid.has(t.spotifyId)) bySid.set(t.spotifyId, r);
        if (t.title && !byName.has(looseKey(t.artist, t.title))) byName.set(looseKey(t.artist, t.title), r);
      }
    }
    // a song no row has: a row of its own, "M<n>", her columns from what Music knows
    let added = 0;
    const genres = (pages.schemaById(songsDb.id).props.find((p: Prop) => p.id === P.genre)?.options ?? []) as Option[];
    for (const t of tracks) {
      if (st.tracks[t.id]) continue;
      // the same song on another list may have got its row a moment ago, in this same pass
      const twin = (t.spotifyId && bySid.get(t.spotifyId)) || (t.title ? byName.get(looseKey(t.artist, t.title)) : undefined);
      if (twin) { st.tracks[t.id] = twin.id; changed = true; continue; }
      const mine = herValues({ no: 0, song: t.title || t.videoTitle || t.query || "", artist: t.artist, albums: t.album, track: t.track }, genres);
      const res = pages.upsertSynced({ ext: TRACK_EXT(t.id), source: "music", kind: "page", db: songsDb.id, title: `M${st.next}`, values: { ...mine, ...musicValues(t, t.spotifyId) } });
      if (res.created) { st.next++; added++; st.seeds[TRACK_EXT(t.id)] = hersOf(mine); }
      st.tracks[t.id] = res.id; changed = true;
      const made = { id: res.id, ext: TRACK_EXT(t.id), title: `M${st.next - 1}`, vals: mine, trashed: false };
      byId.set(res.id, made);
      if (t.spotifyId) bySid.set(t.spotifyId, made);
      if (t.title) byName.set(looseKey(t.artist, t.title), made);
    }
    for (const t of tracks) if (st.tracks[t.id] && alias(st, st.tracks[t.id], t)) changed = true;
    // Music's columns on every row that isn't in the trash
    const onRow = new Map<string, Song[]>();
    for (const t of tracks) { const rid = st.tracks[t.id]; if (rid) onRow.set(rid, [...(onRow.get(rid) ?? []), t]); }
    let n = 0;
    for (const r of byId.values()) {
      if (r.trashed || !String(r.ext ?? "").startsWith("music:")) continue;
      const sid = typeof r.vals?.[P.sid] === "string" ? r.vals[P.sid] : null;
      const t = onRow.has(r.id) ? best(onRow.get(r.id)!) : undefined;
      pages.upsertSynced({ ext: r.ext, source: "music", kind: "page", db: songsDb.id, title: r.title, values: musicValues(t, sid, onRow.get(r.id) ?? []) });
      n++;
    }
    if (changed) writeState(st);
    last = Date.now();
    return { rows: n, added };
  });
}

/** Before a page or database is read: bring Music's latest in when it's been a little while. Never fails the read. */
export async function fresh() {
  if (running || Date.now() - last < EVERY || !features.on("music") || !features.on("pages") || !linked()) return;
  running = true;
  try { await sync(); } catch (e: any) { console.error(`bwos: pages: Music sync didn't run (${e?.message ?? e})`); } finally { running = false; }
}

/** "Bring Music into Pages": make the Music page and its Songs database (or find them again), add a row for each seed row
 *  whose Song # isn't there yet, bring the seed's values into rows she hasn't edited here, sync, and answer with the page. */
export async function link(input: Rec = {}) {
  if (!features.on("music")) throw fail(409, "Music is switched off. Turn it on in Settings → Features first.");
  const seed: SeedRow[] = Array.isArray(input?.seed) ? input.seed : [];
  if (seed.length > 10_000) throw fail(413, "that's more than a database holds (10,000 rows)");
  const had = pages.byExt(EXT.root);
  if (!had) {
    const trashed = pages.trashedByExt(EXT.root);
    if (trashed) {
      if (trashed.trash_root !== trashed.id) throw fail(409, "The Music page is in the trash along with the page it was in. Restore that page first.");
      pages.restore(trashed.id);
    }
  }
  const genres = [...new Set(seed.flatMap((r) => (Array.isArray(r.genre) ? r.genre : []).map((g) => text(g, 100)).filter(Boolean)))];
  const existed = !!pages.byExt(EXT.songs);
  if (!pages.byExt(EXT.root)) {
    const ids = { root: pages.freshId(), songs: pages.freshId() };
    const body: Block[] = [
      { id: pages.freshId(), type: "callout", emoji: "🔄", text: "Every song, one row each. Download Status, Shazam, YouTube video, MP3, ISRC and Spotify ID come from Music and update on their own; every other column is yours to change, and Music never writes over it. Song, Artist, Albums, Track #, Year and Genre go into the song's MP3 too when you change them (a Track # file is named like 01. Title.mp3). Open a song to see its video, and pick another if it's the wrong one." },
      { id: pages.freshId(), type: "dbview", db: ids.songs },
    ] as Block[];
    pages.inTx(() => {
      pages.upsertSynced({ ext: EXT.root, id: ids.root, source: "music", kind: "page", title: "Music", icon: "🎵", parent: null, body });
      pages.upsertSynced({ ext: EXT.songs, id: ids.songs, source: "music", kind: "db", title: "Songs", icon: "🎶", parent: ids.root, schema: songsSchema(genres) });
    });
  }
  const songsDb = pages.byExt(EXT.songs);
  let seeded = 0, caught = 0;
  if (songsDb && seed.length) {
    // on a database that was already here, every Music song is matched first, so a seed row can take over a row Music made
    // for the same song (a new one gets her rows first, in order, and Music's songs are matched to them after)
    if (existed) await sync();
    if (genres.length) pages.addSyncedOptions(songsDb.id, P.genre, genres); // genres the database didn't have yet
    const opts = (pages.schemaById(songsDb.id).props.find((p: Prop) => p.id === P.genre)?.options ?? []) as Option[];
    // in Song # order (numbers by value, then the rest), so the database lists them as she numbered them
    const ordered = seed.filter((r) => songKey(r?.no)).sort((a, b) => {
      const x = Number(songKey(a.no)), y = Number(songKey(b.no));
      return Number.isFinite(x) && Number.isFinite(y) ? x - y : Number.isFinite(x) ? -1 : Number.isFinite(y) ? 1 : songKey(a.no).localeCompare(songKey(b.no));
    });
    const tracks = (await music()).allTracks();
    // read after the last await and written straight after: two seeds at once can't drop each other's records
    const st = readState();
    const all = pages.syncedRows(songsDb.id) as Rec[];
    const madeByMusic = all.filter((r) => String(r.ext).startsWith("music:track:"));
    pages.inTx(() => {
      for (const r of ordered) {
        const no = songKey(r.no), key = EXT.song(no);
        if (pages.trashedByExt(key)) continue;
        const sid = spotifyIdOf(r.spotifyId) ?? spotifyIdOf(r.spotify);
        let cur = pages.byExt(key);
        if (!cur) {
          // a row Music made for this same song (its Spotify id first, then its names or its songs' names): hers now, under
          // her Song #; one she put in the trash stays there, and this seed row isn't added
          const { bySid, byName } = indexRows(madeByMusic, tracks, st);
          const twin = (sid && bySid.get(sid)) || byName.get(looseKey(text(r.artist), text(r.song)));
          if (twin?.trashed) continue;
          if (twin) {
            pages.rekeySynced(twin.id, key, no);
            st.seeds[key] = st.seeds[twin.ext] ?? ""; delete st.seeds[twin.ext];
            madeByMusic.splice(madeByMusic.indexOf(twin), 1);
            cur = pages.byExt(key);
          }
        }
        // a row a seed never wrote, or one she's changed since, is hers
        if (cur && hersOf(JSON.parse(cur.vals || "{}")) !== st.seeds[key]) continue;
        const values = herValues(r, opts);
        const res = pages.upsertSynced({ ext: key, source: "music", kind: "page", db: songsDb.id, title: cur?.title ?? no, values: { ...values, [P.sid]: sid ?? (cur ? JSON.parse(cur.vals || "{}")[P.sid] ?? null : null) } });
        st.seeds[key] = hersOf(values);
        if (res.created) seeded++; else if (cur && pages.byExt(key)?.rev !== cur.rev) caught++;
      }
    });
    writeState(st);
  }
  const s = await sync();
  return { page: pages.get(pages.byExt(EXT.root)!.id), seeded, caught, ...(s ?? { rows: 0, added: 0 }) };
}

// ── one row's songs and the videos they came from ("not that one": pick another, Retry) ──
/** A row of Music's Songs database (Music and Pages on), or 404. */
function songsRow(rowId: string) {
  if (!features.on("music")) throw fail(409, "Music is switched off. Turn it on in Settings → Features first.");
  const db = pages.byExt(EXT.songs);
  const r = pages.syncedRow(String(rowId ?? ""));
  if (!db || !r || r.db !== db.id || r.trashed) throw fail(404, "that isn't a song in Music's Songs database");
  return { db, r };
}
/** The Music songs matched to a row: one song on two lists is two (a download and her own MP3 Files copy). */
async function songsOf(rowId: string) {
  const st = readState();
  const ids = new Set(Object.entries(st.tracks).filter(([, rid]) => rid === rowId).map(([tid]) => tid));
  const m = await music();
  return { m, songs: m.allTracks().filter((t) => ids.has(t.id)) };
}
/** One row's Music columns brought up to date now (after a Retry, and as its song comes in), not at the next sync. */
function refreshRow(r: Rec, dbId: string, songs: Song[]) {
  if (!String(r.ext ?? "").startsWith("music:")) return;
  const sid = typeof r.vals?.[P.sid] === "string" ? r.vals[P.sid] : null;
  pages.upsertSynced({ ext: r.ext, source: "music", kind: "page", db: dbId, title: r.title, values: musicValues(songs.length ? best(songs) : undefined, sid, songs) });
}
/** Why Retry can't be pressed for a song, or null. */
function cantRetry(t: Song) {
  if (t.state === "downloading") return "It's downloading right now.";
  if (t.state === "done" && t.check?.state === "moved") return "Its MP3 was moved out of its folder by hand, so Music leaves it alone.";
  if (t.state === "done" && !t.file) return "It has no MP3 to replace.";
  if (t.inFolder && t.state === "done" && !usedVideo(t)) return "It's your own MP3, not a YouTube download.";
  return null;
}

/** One Songs row: each of its Music songs, the video its MP3 came from (title, channel, length, link, thumbnail), how
 *  it stands (a retry waiting or downloading) and whether Retry can be pressed. Its Music columns are brought up to date. */
export async function row(rowId: string) {
  const { db, r } = songsRow(rowId);
  const { m, songs } = await songsOf(rowId);
  refreshRow(r, db.id, songs);
  m.nudge();
  const lists = new Map(m.all().map((l) => [l.id, l]));
  // a video saved before Music kept its channel: from the link preview, fetched once in the background
  const urls = songs.flatMap((t) => { const v = usedVideo(t); return v && (!v.channel || !v.title) ? [v.url] : []; });
  const pv = urls.length ? unfurl.previews(urls) : {};
  // the row as it is now (its Music columns and rev), so the open row takes them in without reloading what's being typed
  const pg = pages.get(rowId);
  return {
    row: rowId, title: r.title, pending: urls.some((u) => unfurl.isPending(u)),
    page: { values: pg.values, rev: pg.rev, by: pg.by, updatedAt: pg.updatedAt },
    songs: [...songs].sort((a, b) => rank(a) - rank(b)).map((t) => {
      const l = lists.get(t.list), v = usedVideo(t), why = cantRetry(t), p = v ? pv[v.url] : undefined;
      return {
        track: t.id, list: { id: t.list, name: l?.name ?? "", folder: !!l?.source, running: !!l?.running },
        title: t.title, artist: t.artist, state: t.state, stage: t.stage, progress: t.progress, error: t.error, file: t.where,
        check: t.check ? { state: t.check.state, by: t.check.by, reason: t.check.reason } : null,
        video: v && { ...v, title: v.title || p?.title || null, channel: v.channel || p?.author || null, duration: v.duration ?? p?.durationSec ?? null, thumb: `/os/api/pages/music/thumb/${v.id}` },
        // a fix on its way: the MP3 above stays until the new one is in; `picked`: the video she chose for it
        fixing: t.state !== "done" && !!t.replacing,
        picked: t.state !== "done" && t.url && t.videoId ? { id: t.videoId, url: t.url } : null,
        // a retry waiting its turn: next, or after the song downloading now
        next: t.state === "waiting" && t.rush ? m.turnOf(t.id) : null,
        retry: why ? { ok: false, why } : { ok: true },
      };
    }),
  };
}
/** The videos she can pick instead for one of the row's songs (server/music.ts othersFor). */
export async function others(rowId: string, trackId: string) {
  songsRow(rowId);
  const { m, songs } = await songsOf(rowId);
  const t = songs.find((x) => x.id === trackId);
  if (!t) throw fail(404, "that song isn't on this row");
  const why = cantRetry(t);
  if (why) throw fail(409, why);
  const o = await m.othersFor(t.list, t.id);
  return { ...o, videos: o.videos.map((v: Rec) => ({ ...v, thumb: `/os/api/pages/music/thumb/${v.id}` })) };
}
/** Retry: the row's song again, first in line, from the video she picked or pasted (`url`), else Music's next best. */
export async function retry(rowId: string, input: Rec = {}) {
  songsRow(rowId);
  const { m, songs } = await songsOf(rowId);
  const t = songs.find((x) => x.id === String(input?.track ?? ""));
  if (!t) throw fail(404, "that song isn't on this row");
  const why = cantRetry(t);
  if (why) throw fail(409, why);
  m.retryTrack(t.list, t.id, { url: typeof input?.url === "string" && input.url.trim() ? input.url.trim() : null });
  return row(rowId);
}
/** A video's thumbnail, kept on this server (never hotlinked). */
export async function thumb(videoId: string) {
  if (!features.on("music")) return null;
  return unfurl.youtubeThumb(String(videoId ?? ""));
}

// ── her edits into Music: the columns that are an MP3's tags too ──
// (Year: only the database's own Year column, not one of hers by that name; a year never moves or renames the MP3)
const SHARED = [
  { prop: P.song, field: "title", type: "text" }, { prop: P.artist, field: "artist", type: "text" }, { prop: P.albums, field: "album", type: "text" },
  { prop: P.track, field: "track", type: "number" }, { prop: P.year, field: "year", type: "number" }, { prop: P.genre, field: "genre", type: "multi" },
] as const;
type Shared = (typeof SHARED)[number];
const TAG_MAX = 200; // what Music keeps of a tag (server/music.ts text)
/** A shared column's value as Music takes it: plain text, a track number, or the genres by name ("Pop; Dance"). */
function tagOf(s: Shared, prop: Prop, v: Value | undefined): string | number | null {
  if (s.type === "number") return typeof v === "number" ? v : null;
  if (v === undefined || v === null) return "";
  if (s.type === "multi") return text((Array.isArray(v) ? v : []).map((id) => prop.options?.find((o) => o.id === id)?.name ?? "").filter(Boolean).join("; "), 10_000);
  return text(plainText(String(v)), 10_000);
}
/** Why an MP3 can't take this value, or null. */
function cantTag(s: Shared, prop: Prop, v: string | number | null) {
  // the years Music keeps (server/music.ts yearOf): anything else would be stored as no year
  if (s.field === "year") return v === null || (Number.isInteger(v) && (v as number) >= 1800 && (v as number) <= 2099) ? null : `${prop.name} goes into this song's MP3: a four-digit year from 1800 to 2099, or empty`;
  if (s.type === "number") return v === null || (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 999) ? null : `${prop.name} goes into this song's MP3: a whole number from 1 to 999, or empty`;
  if (s.field === "title" && !v) return `${prop.name} is this song's title in its MP3, so it can't be empty while the song is in Music`;
  return String(v).length > TAG_MAX ? `${prop.name} goes into this song's MP3, which keeps up to ${TAG_MAX} characters` : null;
}

/** The shared columns this edit sends to Music, and the Music songs matched to the row; null when there are none (not a
 *  Songs row, no song matched to it, nothing shared changed, Music or Pages off). A value an MP3 can't take is refused
 *  here (400), before anything is saved. */
function sharedEdit(id: string, input: Rec) {
  const incoming = input?.values;
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming) || !features.on("music") || !features.on("pages")) return null;
  const db = pages.byExt(EXT.songs);
  const r = pages.syncedRow(String(id ?? ""));
  if (!db || !r || r.db !== db.id || r.trashed) return null;
  // the songs matched to this row when Music came in or synced, and only those: a song with the same name on another
  // row (or on no row) is never written
  const st = readState();
  const tracks = Object.entries(st.tracks).filter(([, rid]) => rid === r.id).map(([tid]) => tid);
  if (!tracks.length) return null;
  const unsent = new Set(st.unsent[r.id] ?? []);
  const props = pages.schemaById(db.id).props;
  const fields: Shared[] = [];
  const tags: Rec = {};
  for (const s of SHARED) {
    if (!(s.prop in incoming)) continue;
    const prop = props.find((p) => p.id === s.prop);
    if (!prop || prop.type !== s.type) continue; // she made it another kind of column: it isn't the tag any more
    const raw = incoming[s.prop];
    // as Pages stores it: null or "" clears it; a value Pages would drop is refused instead of clearing the tag
    const v = raw === null || raw === "" ? null : cleanValue(prop, raw);
    if (v === undefined) throw fail(400, s.type === "number" ? cantTag(s, prop, NaN)! : `that isn't a value for ${prop.name}`);
    const was = tagOf(s, prop, r.vals[s.prop]), now = tagOf(s, prop, v ?? null);
    // only a column she changed, or set again after it didn't reach Music; Track # and Year also when set again to the
    // number they show, so one that drifted from the MP3 is put right by entering it again (Music writes it only if
    // its own differs; opening another cell and leaving it never renames an MP3)
    if (was === now && !unsent.has(s.prop) && !(s.type === "number" && now !== null)) continue;
    const why = cantTag(s, prop, now);
    if (why) throw fail(400, why);
    fields.push(s);
    // Music keeps a year as text ("2015"; "" for none), written into the MP3's date tag
    tags[s.field] = s.field === "year" ? (now === null ? "" : String(now)) : now;
  }
  return fields.length ? { row: r.id, db: db.id, tracks, fields, tags } : null;
}

type Entry = { list: string; listName: string; track: string; title: string; artist: string };
export type IntoMusic = { saved: Entry[]; skipped: (Entry & { why: string })[]; failed: (Entry & { error: string })[]; message: string | null };
// one write into Music at a time, in the order the edits were saved, so the MP3 ends up with the last of them
let queue: Promise<unknown> = Promise.resolve();
/** Which of the row's shared columns didn't reach Music this time (set again, they're sent again); read and written in
 *  one go, so a sync's own write of the state can't drop it. */
function remember(plan: NonNullable<ReturnType<typeof sharedEdit>>, failed: boolean) {
  const st = readState();
  const was = st.unsent[plan.row] ?? [], left = new Set(was);
  for (const s of plan.fields) if (failed) left.add(s.prop); else left.delete(s.prop);
  if (JSON.stringify([...left]) === JSON.stringify(was)) return;
  if (left.size) st.unsent[plan.row] = [...left]; else delete st.unsent[plan.row];
  writeState(st);
}
const AGAIN = " Set it again here to try again.";
/** The saved edit's shared values into each of its Music songs (a saved MP3 retagged and moved to match:
 *  only the tags that change are written, the sound, picture and every other frame kept, never over another MP3). */
async function intoMusic(plan: NonNullable<ReturnType<typeof sharedEdit>>): Promise<IntoMusic> {
  const out: IntoMusic = { saved: [], skipped: [], failed: [], message: null };
  let m: MusicMod;
  try { m = await music(); }
  catch (e: any) { out.message = `Saved here, but not in Music: Music couldn't be reached (${e?.message ?? e}).${AGAIN}`; remember(plan, true); return out; }
  const r = pages.syncedRow(plan.row);
  if (!r || r.trashed) return out;
  const ids = new Set(plan.tracks);
  const songs = m.allTracks().filter((t) => ids.has(t.id));
  const names = new Map(m.all().map((l) => [l.id, l.name]));
  // two of a row's songs can be one MP3 (a Library list and a folder list over the same folder): where each one is,
  // before any is written; once the first has moved it, the other still points where it was and isn't written
  const real = new Map(songs.map((t) => [t.id, m.realFileOf(t.list, t.id)]));
  const after = new Map<string, string | null>();
  for (const t of songs) {
    const who: Entry = { list: t.list, listName: names.get(t.list) ?? "", track: t.id, title: t.title, artist: t.artist };
    if (t.state === "done" && t.check?.state === "moved") { out.failed.push({ ...who, error: "Music marks its MP3 as moved; check its location in the download list first" }); continue; }
    if (t.state === "downloading" || t.replacing) { out.failed.push({ ...who, error: "Music is downloading or replacing its MP3; try after it finishes" }); continue; }
    const at = real.get(t.id);
    if (at && after.has(at) && after.get(at) !== at) {
      out.failed.push({ ...who, error: `its MP3 is the same file as another of this row's songs, which was just moved to match; this one still points where it was (Look for new songs on ${who.listName || "its list"} picks it up)` });
      continue;
    }
    try {
      await m.updateTrack(t.list, t.id, plan.tags);
      out.saved.push(who);
      if (at && !after.has(at)) after.set(at, m.realFileOf(t.list, t.id));
    } catch (e: any) { out.failed.push({ ...who, error: String(e?.message ?? e) }); }
  }
  if (out.failed.length) out.message = `Saved here, but not in Music: ${out.failed.map((f) => `“${f.title || "Untitled"}”${f.listName ? ` (${f.listName})` : ""}: ${f.error}`).join("; ")}.${AGAIN}`;
  remember(plan, out.failed.length > 0);
  // the row's MP3 column follows a move at once
  const row = pages.syncedRow(plan.row);
  if (row && out.saved.length) { try { refreshRow(row, plan.db, m.allTracks().filter((t) => ids.has(t.id))); } catch {} }
  return out;
}

/** The owner's edit of a page or row (PATCH /os/api/pages/:id: the table, the row opened beside it, or as a page).
 *  Saved in Pages as ever; on a Songs row, the shared columns she changed then go into its Music songs, and `music` says
 *  how that went (`message` when any didn't take it: the row keeps her value, and setting it again tries again). */
export async function ownerUpdate(id: string, input: Rec): Promise<Rec> {
  const plan = sharedEdit(id, input);
  const page = pages.update(id, input);
  if (!plan) return page;
  const job = queue.then(() => intoMusic(plan));
  queue = job.catch(() => {});
  let into: IntoMusic;
  try { into = await job; }
  catch (e: any) { into = { saved: [], skipped: [], failed: [], message: `Saved here, but not in Music: ${e?.message ?? e}.${AGAIN}` }; try { remember(plan, true); } catch {} }
  return { ...pages.get(id), music: into };
}
