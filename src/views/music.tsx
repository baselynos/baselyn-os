// Music (server/music.ts): lists of songs from YouTube, saved one at a time as tagged MP3s (title, artist, album, track,
// year, genre and the cover) into <folder>/<Artist>/<Album>/, ready for a music player like an iPod. Import a CSV (or add
// songs one by one), press Download all, and fix any tag in the table: a saved MP3 is retagged and moved to match.
// With the Shazam check set up, every song is heard before it's filed, Check with Shazam checks what a list already has
// (Verified, Needs a look, Shazam didn't know it, Moved), and Fix downloads the flagged ones again from another result.
// Every saved song plays right on its row (one at a time, from the same MP3 the Library and her player get), with a
// bar to skip through it, so a flagged song can be heard and decided without leaving the list.
// "Add a folder" brings in a folder of MP3s she already has (from Files, e.g. her own MP3 Files): its songs as a list,
// their tags read, nothing downloaded; play, the check, Fix and tag edits then work on them where they are.
// Trim (a saved song's ⋯): listen for where the song really starts or ends and cut the rest off. The whole song is kept, and
// Restore puts it back (server/music.ts, the last part).
// The owner's agent can do all of that too (bwos music …), except take anything off or add a folder. Off unless `music` is on.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, Check, Disc3, ExternalLink, FolderOpen, FolderPlus, Hash, Link2, Loader2, Music as MusicIcon, Pause, Pencil, Play, Plus, RefreshCw, Scissors, Search, ShieldCheck, Square, ThumbsUp, Upload, Wrench, X } from "lucide-react";
import { api, del, musicCoverUrl, musicFileUrl, patch, post } from "../lib/api";
import { useStore, toast } from "../lib/store";
import { Button, Empty, EmptyLine, Field, IconButton, LinkButton, Loading, Menu, PageHead } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { SideTop } from "../components/SideSection";
import { confirmBox, Dialog, promptBox, useConfirm, usePrompt } from "../components/Dialog";
import { FormError } from "./form-error";
import { useSaveFolders } from "../lib/projects";
import { useData } from "../lib/data";
import { canTrimTrack, fmtTime, MIN_TRIM, MusicMiniBar, MusicPlayerCard, type PlayerTrack } from "./music-player";
import "./music.css";

type State = "waiting" | "downloading" | "done" | "failed";
type CheckState = "verified" | "look" | "unknown" | "moved" | "error";
type TrackCheck = {
  state: CheckState; reason: string; by: "shazam" | "owner"; at: string; exact: boolean;
  heard: { title: string | null; artist: string | null; isrc: string | null; album?: string | null } | null; expected: number | null; length: number | null; trimmed: number | null;
};
type Track = {
  id: string; url: string | null; query: string | null; found: "link" | "search" | null; videoId: string | null; videoTitle: string | null;
  title: string; artist: string; album: string; albumArtist: string; track: number | null; disc: number | null; year: string; genre: string;
  state: State; stage: string | null; progress: number | null; error: string | null; file: string | null; duration: number | null; addedBy: string;
  isrc?: string | null; check?: TrackCheck | null; replacing?: { file: string } | null;
  details?: AlbumDetails | null; detailsAt?: string | null; applyDetails?: boolean;
  updatedAt?: string; trim?: { start: number; end?: number | null; at: string; original: string; before: number; length: number; check: CheckState | null } | null;
};
type AlbumDetails = { title: string; artist: string; album: string; albumArtist: string; track: number | null; trackOf: number | null; disc: number | null; year: string; genre: string; cover: string | null; source: "spotify" | "deezer"; sure: boolean };
type Checks = { verified: number; look: number; unknown: number; moved: number; unchecked: number };
type Source = { ws: number | string; path: string; name: string };
type ListSummary = { id: string; name: string; folder: string; source?: Source | null; running: boolean; checking?: boolean; detailing?: boolean; applying?: boolean; by: string; total: number; counts: Record<State, number>; checks?: Checks };
type List = { id: string; name: string; folder: string; source?: Source | null; running: boolean; checking?: boolean; detailing?: boolean; applying?: boolean; by: string; tracks: Track[] };
type Status = {
  ytdlp: boolean; ffmpeg: boolean; spotify?: boolean;
  saveTo: string; trimFolder?: string; bitrate: number; maxMinutes: number; gapSeconds: number;
  shazam?: { ready: boolean; error: string | null; replacedFolder: string; gapSeconds?: number; pausedUntil: string | null };
  albums?: { waiting: { until: string; why: string } | null };
};
/** How long n songs take at Shazam's pace (about three a minute from one address), in words. */
/** Why the Shazam check can't be used, as a sentence (the server says it in plain words, lower case). */
const notReady = (why?: string | null) => { const t = why ?? "the Shazam check isn't set up on this machine"; return t[0].toUpperCase() + t.slice(1); };
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const eta = (n: number, gap = 18) => { const m = Math.ceil((n * Math.max(gap, 1)) / 60); return m < 90 ? `about ${m} min` : `about ${Math.round(m / 60)} h`; };
const NO_CHECKS: Checks = { verified: 0, look: 0, unknown: 0, moved: 0, unchecked: 0 };

// which list is open, shared by the side panel and the main view (this browser only)
const KEY = "bwos.music.list";
let open: string | null = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
let rev = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const pick = (id: string | null) => { open = id; try { id ? localStorage.setItem(KEY, id) : localStorage.removeItem(KEY); } catch {} emit(); };
const bump = () => { rev++; emit(); };
let picking = false; // the "Add a folder" picker is open
const setPicking = (v: boolean) => { picking = v; emit(); };
const useMusicState = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => `${open}|${rev}|${picking}`);

function useLists() {
  useMusicState();
  const [data, setData] = useState<{ lists: ListSummary[]; status: Status } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const busy = data?.lists.some((l) => l.running || l.checking || l.detailing || l.applying);
  useEffect(() => {
    let live = true;
    const load = () => api<{ lists: ListSummary[]; status: Status }>("/os/api/music").then((r) => { if (live) { setData(r); setErr(null); } }).catch((e) => live && setErr(e.message));
    load();
    const t = setInterval(() => { if (!document.hidden) load(); }, busy ? 3000 : 20000);
    const back = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", back);
    return () => { live = false; clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [rev, busy]);
  return { data, err };
}
/** The list as it came, with every song that didn't change kept as the same object (and its folder), so a refresh only
 *  redraws the rows that changed: a 1,000-song list mid-check changes one song every 20 s or so. */
function share(old: List | null, next: List): List {
  if (!old || old.id !== next.id) return next;
  const was = new Map(old.tracks.map((t) => [t.id, t]));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  return { ...next, source: same(old.source, next.source) ? old.source : next.source,
    tracks: next.tracks.map((t) => { const o = was.get(t.id); return o && same(o, t) ? o : t; }) };
}
function useList(id: string | null) {
  useMusicState();
  const [list, setList] = useState<List | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const fast = !!list && (list.running || !!list.applying || list.tracks.some((t) => t.state === "downloading"));
  const moving = !!list && (fast || !!list.checking || !!list.detailing);
  useEffect(() => {
    if (!id) { setList(null); return; }
    let live = true;
    const load = () => api<List>(`/os/api/music/lists/${id}`).then((r) => { if (live) { setList((old) => share(old, r)); setErr(null); } }).catch((e) => live && setErr(e.message));
    load();
    // a download's progress every 2 s; Shazam and the album lookup change a song every 20 s or so: every 5 s is plenty
    const t = moving ? setInterval(() => { if (!document.hidden) load(); }, fast ? 2000 : 5000) : null;
    const back = () => { if (!document.hidden && moving) load(); };
    document.addEventListener("visibilitychange", back);
    return () => { live = false; if (t) clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [id, rev, moving, fast]);
  return { list, err, setList };
}

/** A CSV file from this computer → a new list, or more songs on the open one. */
function useImport() {
  const { d } = useStore();
  return (into?: string, codesOnly = false) => {
    const input = document.createElement("input");
    input.type = "file"; input.accept = ".csv,text/csv,text/plain";
    input.onchange = async () => {
      const f = input.files?.[0]; if (!f) return;
      try {
        const csv = await f.text();
        const r = await post<{ list: List; added: number; skipped: number; doubles: number; coded?: number }>("/os/api/music/import", { csv, ...(into ? { list: into } : { name: f.name.replace(/\.(csv|txt)$/i, "") }), ...(codesOnly ? { codesOnly: true } : {}) });
        pick(r.list.id); bump();
        const coded = r.coded ? `${r.coded} song${r.coded === 1 ? "" : "s"} got ${r.coded === 1 ? "its" : "their"} ISRC code` : "";
        toast(d, codesOnly ? coded || "No song on this list was in that file, or they all had their codes already"
          : `${r.added} song${r.added === 1 ? "" : "s"} added${r.doubles ? `, ${r.doubles} already on the list` : ""}${r.skipped ? `, ${r.skipped} rows had no link or song` : ""}${coded ? `; ${coded}` : ""}`);
      } catch (e: any) { toast(d, e.message, true); }
    };
    input.click();
  };
}

export function MusicSide() {
  const { d } = useStore();
  const { data } = useLists();
  const doImport = useImport();
  const ask = usePrompt();
  const newList = async () => {
    const name = (await ask({ title: "New List", body: "You can add songs one by one, or import a CSV into it.", label: "List name", value: "New list", yes: "Make the list" }))?.trim();
    if (!name) return;
    try { const l = await post<List>("/os/api/music/lists", { name }); pick(l.id); bump(); } catch (e: any) { toast(d, e.message, true); }
  };
  return (
    <>
      <SideTop>
        <Menu label="Add music" align="end" icon={<Plus size={14} />} items={[
          { label: "New list", icon: <Plus size={14} />, onClick: () => void newList() },
          { label: "Import a CSV", icon: <Upload size={14} />, onClick: () => doImport() },
          { label: "Add a folder", note: "MP3s you already have, from Files", icon: <FolderPlus size={14} />, onClick: () => setPicking(true) },
        ]} />
      </SideTop>
      {!data && <div className="row dim">Loading…</div>}
      {data?.lists.map((l) => {
        const look = (l.checks?.look ?? 0) + (l.checks?.unknown ?? 0);
        return (
          <button key={l.id} type="button" className={`row ${open === l.id ? "selected" : ""}`} onClick={() => pick(l.id)}>
            {l.running ? <Loader2 size={13} className="mu-spin" /> : l.source ? <FolderOpen size={13} /> : <MusicIcon size={13} />}
            <span className="ellipsis">{l.name}</span>
            {look ? <span className="count alert" title={`${look} need a look · ${l.counts.done} of ${l.total} saved`}>{look}</span>
              : <span className="count" title={`${l.counts.done} of ${l.total} saved`}>{l.counts.done === l.total ? l.total : `${l.counts.done}/${l.total}`}</span>}
          </button>
        );
      })}
      {data && !data.lists.length && <div className="row dim">No lists yet</div>}
    </>
  );
}

// ── playing a song: one <audio> for the whole view, one song at a time ──
type Now = { listId: string; id: string; path: string; title: string; artist: string; album: string; updatedAt?: string };
const VOL_KEY = "bwos.music.volume";
const readVol = () => {
  try {
    const raw = localStorage.getItem(VOL_KEY);
    if (raw === null) return 0.8;
    const v = Number(raw);
    return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.8;
  } catch { return 0.8; }
};
const audio: HTMLAudioElement | null = typeof Audio !== "undefined" ? new Audio() : null;
let now: Now | null = null, playErr: string | null = null, playerVol = readVol(), playSeq = 0;
let canSetVol = true;
const players = new Set<() => void>();
const tell = () => players.forEach((f) => f());
if (audio) {
  audio.preload = "metadata";
  // Probe volume writability independently of saved volume (older iOS WebKit ignores writes and stays at 1.0)
  audio.volume = 0.5;
  canSetVol = audio.volume < 0.9;
  audio.volume = canSetVol ? playerVol : 1;
  if (!canSetVol) playerVol = 1;
  for (const ev of ["play", "pause", "ended", "loadedmetadata", "durationchange", "timeupdate", "seeked"]) audio.addEventListener(ev, tell);
  audio.addEventListener("volumechange", () => { if (canSetVol) { playerVol = audio.volume; tell(); } });
  audio.addEventListener("error", () => { if (now) { playErr = "That MP3 couldn't be played (moved, or the NAS isn't there?)"; tell(); } });
}
const onPlayer = (f: () => void) => { players.add(f); return () => { players.delete(f); }; };
/** Which song is on and whether it's playing (the rows' buttons; not every tick of the clock). */
const usePlaying = () => useSyncExternalStore(onPlayer, () => `${now?.listId ?? ""}|${now?.id ?? ""}|${audio?.paused ?? true}`);
const usePlayerTick = () => useSyncExternalStore(onPlayer, () => `${playSeq}|${now?.listId ?? ""}|${now?.id ?? ""}|${now?.updatedAt ?? ""}|${audio?.paused ?? true}|${Math.round((audio?.currentTime ?? 0) * 4)}|${Math.round((audio?.duration ?? 0) * 10)}|${Math.round(playerVol * 100)}|${playErr ?? ""}`);
/** Where a saved song plays from (works for both Library lists and added folder lists; cache-busted by updatedAt). */
const songUrl = (t: Pick<Track, "id" | "file" | "updatedAt">, listId: string) => musicFileUrl(listId, t.id, t.file!, t.updatedAt);
function setPlayerVolume(v: number) {
  const clamped = Math.max(0, Math.min(1, v));
  if (audio) {
    audio.volume = clamped;
    playerVol = audio.volume;
  } else {
    playerVol = clamped;
  }
  try { localStorage.setItem(VOL_KEY, String(playerVol)); } catch {}
  tell();
}
function seekSong(time: number) {
  if (!audio) return;
  const max = Number.isFinite(audio.duration) ? audio.duration : 0;
  audio.currentTime = Math.max(0, Math.min(time, max || time));
  tell();
}
function toggleSong() {
  if (!audio || !now || playErr) return;
  if (audio.paused) void audio.play().catch((e) => { if (e?.name !== "AbortError") { playErr = "That MP3 couldn't be played"; tell(); } });
  else audio.pause();
}
/** Play a saved song, or pause / carry on with the one that's on. Reloads whenever updatedAt changes so fresh bytes play. */
function playSong(t: Pick<Track, "id" | "file" | "title" | "artist" | "album" | "videoTitle" | "updatedAt">, listId: string, opts: { forceReload?: boolean; autoplay?: boolean; keepPlaying?: boolean } = {}) {
  if (!audio || !t.file) return;
  const same = now?.id === t.id && now?.listId === listId && now?.updatedAt === t.updatedAt && now?.path === t.file;
  if (!opts.forceReload && same && !playErr) {
    if (opts.keepPlaying) { if (audio.paused && opts.autoplay !== false) void audio.play().catch(() => {}); return; }
    toggleSong();
    return;
  }
  playSeq++;
  now = { listId, id: t.id, path: t.file, title: t.title || t.videoTitle || "Untitled", artist: t.artist, album: t.album, updatedAt: t.updatedAt };
  playErr = null;
  audio.src = songUrl(t, listId);
  if (opts.autoplay === false) { audio.load(); }
  else void audio.play().catch((e) => { if (e?.name !== "AbortError") { playErr = "That MP3 couldn't be played"; tell(); } });
  tell();
}
function stopSong() { playSeq++; if (audio) { audio.pause(); audio.removeAttribute("src"); audio.load(); } now = null; playErr = null; tell(); }

// Where the Now Playing card goes, by the Music page's own room (the width rule, AGENTS.md "A page lays itself out by the
// room it has"), never the window's: the icon rail and the side panel take about 312, so a 1060 window with the side
// panel open left the songs 326 wide beside the rail ("Midni…"), and an upright 13-inch with the side panel closed (912)
// got the mini bar. The rail from 760, so the songs beside it are never narrower than an upright 11-inch's whole table
// (436); 356 wide from 960 (a desktop's 1056 and a 13-inch sideways' 992, as before), 324 below. Measured on the
// workspace itself (a ResizeObserver), not a container query: the sheet's backdrop is position: fixed inside it, and a
// container would become its positioning box.
// Going down takes a scrollbar's width more than going up (ROOM_SLACK): the rail makes the page taller, the page's
// scrollbar then takes 10 of the workspace's width, and at 762 that read 752, the mini bar came back, the scrollbar
// went, and it read 762 again: the card flipped between the two about sixty times a second, for ever (a window just
// wide enough for the rail, with the side panel open).
type Room = "mini" | "rail" | "rail-wide";
const RAIL_FROM = 760, RAIL_WIDE_FROM = 960, ROOM_SLACK = 16;
const roomFor = (w: number, was: Room): Room =>
  w >= RAIL_WIDE_FROM || (was === "rail-wide" && w >= RAIL_WIDE_FROM - ROOM_SLACK) ? "rail-wide"
    : w >= RAIL_FROM || (was !== "mini" && w >= RAIL_FROM - ROOM_SLACK) ? "rail" : "mini";
function useRoom(el: HTMLElement | null) {
  const [room, setRoom] = useState<Room>("mini");
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => { const w = el.getBoundingClientRect().width; setRoom((was) => roomFor(w, was)); };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return room;
}

/** The song's picture (a note when it has none), with Play or Pause on it once it's saved. */
function Cover({ t, listId }: { t: Track; listId: string }) {
  usePlaying();
  const can = t.state === "done" && !!t.file;
  const src = can ? musicCoverUrl(listId, t.id, t.updatedAt) : "";
  const [broken, setBroken] = useState("");
  const on = now?.id === t.id && now?.listId === listId, going = on && !audio?.paused && !playErr;
  const pic = !!src && broken !== src;
  return (
    <span className={`mu-cover ${pic ? "pic" : ""} ${on ? "on" : ""}`}>
      {pic ? <img src={src} alt="" loading="lazy" onError={() => setBroken(src)} /> : !can && <MusicIcon size={15} aria-hidden="true" />}
      {can && <IconButton className="mu-play" pressed={on} title={going ? "Pause" : `Play ${t.title || "it"}`} label={going ? "Pause" : "Play"} onClick={() => playSong(t, listId)}
        icon={going ? <Pause size={15} /> : <Play size={15} />} />}
    </span>
  );
}

const RIGHTS = "For songs you have the right to keep: your own, free or Creative Commons music, or where that's allowed.";

export function MusicMain() {
  const { data, err } = useLists();
  useEffect(() => () => stopSong(), []); // leaving Music stops the song
  const lists = data?.lists ?? [];
  const id = open && lists.some((l) => l.id === open) ? open : lists[0]?.id ?? null;
  const doImport = useImport();
  if (err) return <div className="page"><div className="banner alert">Music couldn't load: {err}</div></div>;
  if (!data) return <div className="page"><Loading label="Opening Music…" /></div>;
  const s = data.status;
  return (
    <div className="page mu">
      {(!s.ytdlp || !s.ffmpeg) && (
        <div className="banner alert" style={{ marginBottom: 16 }}><AlertTriangle size={14} /> {!s.ytdlp ? "yt-dlp isn't installed on this machine" : "ffmpeg isn't installed on this machine"}, so songs can't be downloaded yet.</div>
      )}
      {picking && <AddFolder onDone={(listId) => { setPicking(false); if (listId) pick(listId); bump(); }} />}
      {id ? <ListView id={id} status={s} onImport={doImport} /> : (
        <Empty title="Your music">
          <p>Import a CSV of songs (a YouTube link, or a title and artist, on each row). Each one is saved as an MP3 with its tags and cover, ready for your iPod.</p>
          <p className="dim small">{RIGHTS}</p>
          <Button kind="primary" onClick={() => doImport()} icon={<Upload size={14} />}>Import a CSV</Button>
        </Empty>
      )}
    </div>
  );
}

// a song's tags, edited in its Details (each saves on its own when you leave its box)
const TAGS: { k: "title" | "artist" | "album" | "track" | "year" | "genre"; label: string; num?: boolean }[] = [
  { k: "title", label: "Title" }, { k: "artist", label: "Artist" }, { k: "album", label: "Album" },
  { k: "track", label: "Track", num: true }, { k: "year", label: "Year" }, { k: "genre", label: "Genre" },
];

type Show = "all" | "look" | "verified" | "unchecked" | "moved" | "details";
const SHOWS: [Show, string][] = [["all", "All songs"], ["look", "Needs a look"], ["verified", "Verified"], ["unchecked", "Not checked"], ["moved", "Moved"], ["details", "Album found"]];
function shows(t: Track, show: Show) {
  const c = t.check?.state;
  if (show === "all") return true;
  if (show === "look") return t.state === "done" && (c === "look" || c === "unknown");
  if (show === "verified") return c === "verified";
  if (show === "moved") return c === "moved";
  if (show === "details") return !!t.details;
  return t.state === "done" && (!c || c === "error");
}

function ListView({ id, status, onImport }: { id: string; status: Status; onImport: (into?: string, codesOnly?: boolean) => void }) {
  const { d } = useStore();
  const { list, err, setList } = useList(id);
  const confirm = useConfirm();
  const folders = useSaveFolders();
  const ask = usePrompt();
  const [adding, setAdding] = useState(false);
  const [saveInto, setSaveInto] = useState(false);
  const [filter, setFilter] = useState("");
  const [show, setShow] = useState<Show>("all");
  // 200 rows drawn at a time (a list can hold thousands); the filter and Show still look through every song
  const [limit, setLimit] = useState(ROWS_AT_ONCE);
  useEffect(() => setLimit(ROWS_AT_ONCE), [id, filter, show]);
  const latest = useRef<{ setTrack: (t: Track, change: Partial<Track>) => void; act: (fn: () => Promise<unknown>, msg?: string) => void; openTrimFor: (t: Track) => void }>(null!);
  const onSave = useCallback((t: Track, change: Partial<Track>) => latest.current.setTrack(t, change), []);
  const onAct = useCallback((fn: () => Promise<unknown>, msg?: string) => latest.current.act(fn, msg), []);
  const onTrim = useCallback((t: Track) => latest.current.openTrimFor(t), []);
  const [trimOpen, setTrimOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [trimDraft, setTrimDraft] = useState<{ key: string; start: number; end: number } | null>(null);
  const openListRef = useRef(id);
  openListRef.current = id;
  const [workspace, setWorkspace] = useState<HTMLDivElement | null>(null);
  const room = useRoom(workspace);
  const isWide = room !== "mini";
  usePlayerTick();
  const nowId = now?.id ?? null;
  const nowList = now?.listId ?? null;
  const words = filter.trim().toLowerCase();
  const shown = useMemo(() => (list ? list.tracks.filter((t) => shows(t, show) && (!words || `${t.title} ${t.artist} ${t.album} ${t.genre} ${t.query ?? ""}`.toLowerCase().includes(words))) : []), [list, show, words]);
  const playable = useMemo(() => shown.filter((t) => t.state === "done" && !!t.file), [shown]);
  const activeTrack: Track | null = useMemo(() => {
    if (!nowId || !list || nowList !== id) return null;
    return list.tracks.find((t) => t.id === nowId) ?? null;
  }, [list, id, nowId, nowList]);
  const activeIdx = activeTrack ? playable.findIndex((t) => t.id === activeTrack.id) : -1;
  const prevTrack = activeIdx > 0 ? playable[activeIdx - 1] : null;
  const nextTrack = activeIdx >= 0 && activeIdx < playable.length - 1 ? playable[activeIdx + 1] : null;

  const activeDur = audio && Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack?.duration ?? 0);
  const draftKey = activeTrack ? `${id}:${activeTrack.id}:${activeTrack.updatedAt ?? ""}` : "";
  const trimStart = trimDraft && trimDraft.key === draftKey ? trimDraft.start : 0;
  const trimEnd = trimDraft && trimDraft.key === draftKey && trimDraft.end > 0 ? Math.min(trimDraft.end, activeDur || trimDraft.end) : activeDur;
  const setTrimRange = useCallback((start: number, end: number) => {
    if (!draftKey) return;
    setTrimDraft({ key: draftKey, start, end });
  }, [draftKey]);

  const trimStateRef = useRef({ open: false, edit: false, start: 0, end: 0, dur: 0 });
  const inEditTrim = trimOpen && !!activeTrack && !activeTrack.trim && canTrimTrack(activeTrack, status.ffmpeg);
  trimStateRef.current = { open: trimOpen, edit: inEditTrim, start: trimStart, end: trimEnd, dur: activeDur };

  // Re-initialize trim handles cleanly whenever draftKey changes or audio duration arrives
  useEffect(() => {
    if (!inEditTrim || !draftKey || activeDur <= 0) return;
    setTrimDraft((prev) => {
      if (prev && prev.key === draftKey && prev.end >= MIN_TRIM && prev.end <= activeDur + 0.05) return prev;
      return { key: draftKey, start: 0, end: activeDur };
    });
  }, [inEditTrim, draftKey, activeDur]);

  const goPrev = useCallback(() => {
    if (!audio || !activeTrack) return;
    if (audio.currentTime > 3 || !prevTrack) { seekSong(0); return; }
    setTrimOpen(false);
    playSong(prevTrack, id);
  }, [activeTrack, prevTrack, id]);

  const goNext = useCallback(() => {
    if (!nextTrack) return;
    setTrimOpen(false);
    playSong(nextTrack, id);
  }, [nextTrack, id]);

  // Close trim mode whenever the active song changes, unless opened specifically for trim; clear sheet on list switch
  const activeTrackId = activeTrack?.id ?? null;
  const pendingTrimRef = useRef<string | null>(null);
  useEffect(() => {
    if (pendingTrimRef.current && pendingTrimRef.current === activeTrackId) {
      pendingTrimRef.current = null;
      return;
    }
    setTrimOpen(false);
    if (!activeTrackId) setSheetOpen(false);
  }, [activeTrackId, id]);

  // Single audio loop + auto-advance controller across all layouts
  const nextRef = useRef<Track | null>(null);
  nextRef.current = nextTrack;
  useEffect(() => {
    if (!audio) return;
    const onTime = () => {
      const ts = trimStateRef.current;
      if (!ts.edit || audio.paused || ts.dur <= 0 || ts.end <= ts.start) return;
      if (audio.currentTime >= ts.end - 0.08 || audio.currentTime < ts.start - 0.25) seekSong(ts.start);
    };
    const onEnded = () => {
      const ts = trimStateRef.current;
      if (ts.edit) {
        seekSong(ts.start);
        void audio.play().catch(() => {});
        return;
      }
      if (nextRef.current && now?.listId === id) playSong(nextRef.current, id);
    };
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("ended", onEnded);
    return () => { audio.removeEventListener("timeupdate", onTime); audio.removeEventListener("ended", onEnded); };
  }, [id]);

  // Wire browser / lock-screen Media Session controls and clear handlers when inactive
  useEffect(() => {
    const ms = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
    if (!ms) return;
    if (!activeTrack) {
      try {
        ms.metadata = null;
        for (const a of ["play", "pause", "previoustrack", "nexttrack", "seekto"] as const) ms.setActionHandler(a, null);
      } catch {}
      return;
    }
    try {
      const cover = musicCoverUrl(id, activeTrack.id, activeTrack.updatedAt);
      ms.metadata = new MediaMetadata({
        title: activeTrack.title || activeTrack.videoTitle || "Untitled",
        artist: activeTrack.artist || "",
        album: activeTrack.album || "",
        artwork: cover ? [{ src: cover }] : [],
      });
      ms.setActionHandler("play", () => { if (audio?.paused) toggleSong(); });
      ms.setActionHandler("pause", () => { if (audio && !audio.paused) toggleSong(); });
      ms.setActionHandler("previoustrack", () => goPrev());
      ms.setActionHandler("nexttrack", () => goNext());
      ms.setActionHandler("seekto", (det) => { if (typeof det.seekTime === "number") seekSong(det.seekTime); });
    } catch {}
    return () => {
      try {
        ms.metadata = null;
        for (const a of ["play", "pause", "previoustrack", "nexttrack", "seekto"] as const) ms.setActionHandler(a, null);
      } catch {}
    };
  }, [id, activeTrack, goPrev, goNext]);

  // the sheet starts closed whenever the rail goes (the mini bar shows first, as on a phone)
  useEffect(() => { if (isWide) setSheetOpen(false); }, [isWide]);

  // Escape closes the mobile Now Playing sheet
  useEffect(() => {
    if (!sheetOpen || isWide) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSheetOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sheetOpen, isWide]);

  if (err) return <div className="banner alert">This list couldn't load: {err}</div>;
  if (!list) return <Loading label="Opening the list…" />;
  const c = { waiting: 0, downloading: 0, done: 0, failed: 0, ...Object.fromEntries((["waiting", "downloading", "done", "failed"] as State[]).map((k) => [k, list.tracks.filter((t) => t.state === k).length])) };
  const act = async (fn: () => Promise<unknown>, msg?: string) => { try { await fn(); bump(); if (msg) toast(d, msg); } catch (e: any) { toast(d, e.message, true); } };
  const setTrack = async (t: Track, change: Partial<Track>) => {
    setList((l) => (l ? { ...l, tracks: l.tracks.map((x) => (x.id === t.id ? { ...x, ...change } : x)) } : l));
    try { const n = await patch<Track>(`/os/api/music/lists/${id}/tracks/${t.id}`, change); setList((l) => (l ? { ...l, tracks: l.tracks.map((x) => (x.id === t.id ? n : x)) } : l)); }
    catch (e: any) { toast(d, e.message, true); bump(); }
  };
  const openTrimFor = (t: Track) => {
    pendingTrimRef.current = t.id;
    playSong(t, id, { keepPlaying: true, autoplay: false });
    setTrimDraft(null);
    setTrimOpen(true);
    if (!isWide) setSheetOpen(true);
  };
  latest.current = { setTrack, act, openTrimFor };
  const handleTrackUpdated = (next: PlayerTrack, opts: { reloadAudio?: boolean; autoplay?: boolean; originSeq: number; closeTrim?: boolean }) => {
    const full = next as Track;
    setList((l) => (l ? { ...l, tracks: l.tracks.map((x) => (x.id === full.id ? full : x)) } : l));
    // Keep Now Playing metadata synced when editing tags without interrupting playback
    if (now && now.listId === id && now.id === full.id) {
      now = { ...now, path: full.file ?? now.path, title: full.title || full.videoTitle || "Untitled", artist: full.artist, album: full.album, updatedAt: full.updatedAt };
      tell();
    }
    bump();
    // Only touch playback / editor state if the user didn't switch songs, switch lists, or leave Music while saving
    if (opts.originSeq !== playSeq || openListRef.current !== id) return;
    if (opts.closeTrim) setTrimOpen(false);
    if (opts.reloadAudio && full.file) playSong(full, id, { forceReload: true, autoplay: !!opts.autoplay });
  };
  const closePlayer = () => { setTrimOpen(false); setSheetOpen(false); stopSong(); };
  const k = list.tracks.reduce((a, t) => {
    if (t.state !== "done") return a;
    const s = t.check?.state;
    if (s === "verified" || s === "look" || s === "unknown" || s === "moved") a[s] += 1; else a.unchecked += 1;
    return a;
  }, { ...NO_CHECKS });
  const look = k.look + k.unknown;
  const sh = status.shazam;
  const fixing = list.tracks.filter((t) => t.replacing).length;
  const toLook = list.tracks.filter((t) => t.state === "done" && t.file && !t.details && !t.detailsAt && t.check?.state !== "moved").length;
  const ready = list.tracks.filter((t) => t.details && !t.applyDetails).length, queued = list.tracks.filter((t) => t.applyDetails).length;
  const playing = !!audio && !audio.paused && !playErr;
  const replaced = sh?.replacedFolder ?? "Replaced songs";
  const fixAll = async () => {
    if (await confirm({ title: `Download ${look === 1 ? "this song" : `these ${look} songs`} again?`, body: `Each one that needs a look comes again from a better YouTube result. Each old MP3 goes to "${replaced}" (nothing is deleted); a song with no better result stays as it is.`, yes: "Download again" })) void act(() => post(`/os/api/music/lists/${id}/fix`, {}), "Fixing them, one song at a time");
  };
  const applyAll = async () => {
    if (await confirm({ title: `Apply album details to ${ready} song${ready === 1 ? "" : "s"}?`, body: `Each MP3 gets its album, album artist, track and disc number, year, genre, and title and artist as ${status.spotify ? "Spotify" : "the lookup"} has them (every other tag stays as it is), a cover if it has none, and is filed as Album Artist / Album / 03. Title.mp3. A folder left empty goes; nothing is deleted.`, yes: "Apply" })) void act(() => post(`/os/api/music/lists/${id}/apply`, {}), "Applying album details, one song at a time");
  };
  const scan = () => act(async () => {
    const r = await post<{ added: number; missing: number; unreadable: number; complete: boolean }>(`/os/api/music/lists/${id}/scan`, {});
    toast(d, `${r.added} new song${r.added === 1 ? "" : "s"}${r.missing ? `, ${r.missing} gone from the folder` : ""}${r.unreadable ? `, ${r.unreadable} couldn't be read (tried again next time)` : ""}${r.complete ? "" : ". Some folders couldn't be read, so nothing was marked gone"}`, !r.complete);
  });
  const rename = async () => {
    const name = (await ask({ title: "Rename This List", label: "List name", value: list.name, yes: "Rename" }))?.trim();
    if (name && name !== list.name) void act(() => patch(`/os/api/music/lists/${id}`, { name }));
  };
  // what's done to the whole list, behind the page's ⋯
  const more = (applyAll: () => void, fixAll: () => void): MenuItem[] => [
    ...(list.checking ? [] : [{ label: `Check with Shazam${k.unchecked ? ` (${k.unchecked})` : ""}`, icon: <ShieldCheck size={14} />, disabled: !sh?.ready || !k.unchecked,
      note: !sh?.ready ? notReady(sh?.error) : k.unchecked ? `It listens to what's saved. Nothing is downloaded. ${eta(k.unchecked, sh?.gapSeconds)[0].toUpperCase()}${eta(k.unchecked, sh?.gapSeconds).slice(1)}.` : "Every saved song has been checked",
      onClick: () => void act(() => post(`/os/api/music/lists/${id}/check`, {}), "Checking with Shazam, one song at a time") }]),
    ...(look ? [{ label: `Find others for the ${look} that need a look`, icon: <Wrench size={14} />, disabled: !status.ytdlp || !status.ffmpeg, onClick: fixAll }] : []),
    ...(list.detailing ? [] : [{ label: `Find album details${toLook ? ` (${toLook})` : ""}`, icon: <Disc3 size={14} />, disabled: !toLook,
      note: toLook ? `From ${status.spotify ? "Spotify" : "Deezer"}. Nothing is written until you apply them.` : "Every saved song has been looked up",
      onClick: () => void act(() => post(`/os/api/music/lists/${id}/details`, {}), "Looking up album details") }]),
    ...(ready && !list.applying ? [{ label: `Apply album details (${ready})`, icon: <Check size={14} />, onClick: applyAll }] : []),
    "sep",
    ...(list.source ? [{ label: "Look for new songs", icon: <RefreshCw size={14} />, note: "What was added to the folder since", onClick: () => void scan() }] : []),
    { label: "Import a CSV", icon: <Upload size={14} />, onClick: () => onImport(id) },
    { label: "Add ISRC codes", icon: <Hash size={14} />, note: "From a Spotify export, so Shazam knows the exact recording. No songs are added.", onClick: () => onImport(id, true) },
    "sep",
    { label: "Rename this list", icon: <Pencil size={14} />, onClick: () => void rename() },
    ...(list.source ? [] : [{ label: "Where new songs go", icon: <FolderOpen size={14} />, note: list.folder, onClick: () => setSaveInto(true) }]),
  ];
  const trimFolder = status.trimFolder ?? "Replaced songs/Trim originals";
  // One card, moved (AGENTS.md: "Something that moves when the room changes is one element moved by CSS"): the same
  // elements at the same place in the tree whether it's the rail or the sheet, only their classes and the card's
  // `sheet` change, so a half-typed Edit song details or an open trim survives an iPad turning or the side panel
  // opening. A closed sheet stays mounted but hidden (no taps, no focus, nothing read); the X still takes it away.
  const isSheet = !isWide, sheetShown = isSheet && sheetOpen;
  const card = activeTrack && audio ? (
    <MusicPlayerCard
      listId={id}
      track={activeTrack}
      audio={audio}
      sessionSeq={playSeq}
      playing={playing}
      currentTime={audio.currentTime || 0}
      duration={audio.duration || 0}
      volume={playerVol}
      canSetVolume={canSetVol}
      playErr={playErr}
      ffmpeg={status.ffmpeg}
      trimFolder={trimFolder}
      hasPrev={!!prevTrack}
      hasNext={!!nextTrack}
      trimOpen={trimOpen}
      trimStart={trimStart}
      trimEnd={trimEnd}
      onTrimOpenChange={setTrimOpen}
      onTrimRangeChange={setTrimRange}
      onTogglePlay={toggleSong}
      onPrev={goPrev}
      onNext={goNext}
      onSeek={seekSong}
      onVolume={setPlayerVolume}
      onTrackUpdated={handleTrackUpdated}
      onToast={(msg, bad) => toast(d, msg, bad)}
      onClose={closePlayer}
      onMinimize={isSheet ? () => setSheetOpen(false) : undefined}
      sheet={isSheet}
    />
  ) : null;
  return (
    <div ref={setWorkspace} className={`mu-workspace ${activeTrack ? "has-player" : ""} ${activeTrack && isWide ? `with-rail ${room === "rail-wide" ? "rail-wide" : ""}` : ""}`}>
      <div className="mu-main-col">
        <PageHead title={list.name}
          help={<>{list.source ? `The songs in ${list.source.name}, where they are. New and fixed ones go there too, sorted into Album Artist / Album.` : `Songs come from YouTube one at a time, about ${status.gapSeconds} s apart, and are saved as MP3s with their tags and cover in ${list.folder}, sorted into Artist / Album.`}
            {k.verified > 0 && ` Shazam has heard ${k.verified} of them and they're right.`}{k.unchecked > 0 && ` ${k.unchecked} ${k.unchecked === 1 ? "hasn't" : "haven't"} been checked.`} {RIGHTS}</>}
          sub={<>
            {c.done} of {list.tracks.length} saved{c.failed ? ` · ${c.failed} didn't download` : ""}
            {look > 0 && <> · <LinkButton className="mu-warn" onClick={() => setShow("look")}>{look} need a look</LinkButton></>}
            {k.moved > 0 && <> · <LinkButton onClick={() => setShow("moved")}>{k.moved} moved</LinkButton></>}
            {fixing > 0 && ` · ${fixing} waiting to be fixed`}
            {list.checking && ` · checking with Shazam, ${k.unchecked} to go (${eta(k.unchecked, sh?.gapSeconds)})`}
            {list.detailing ? ` · looking up album details, ${toLook} to go` : ready > 0 && <> · <LinkButton onClick={() => setShow("details")}>{ready} album{ready === 1 ? "" : "s"} found</LinkButton></>}
            {list.applying && ` · applying album details, ${queued} to go`}
            {list.detailing && status.albums?.waiting && ` · ${status.albums.waiting.why}; carrying on at ${clock(status.albums.waiting.until)}`}
            {sh?.pausedUntil && ` · Shazam asked us to slow down; carrying on at ${clock(sh.pausedUntil)}`}
            {list.running && c.waiting > 0 && ` · downloading one at a time, ${c.waiting} to go`}
            {sh && !sh.ready && c.done > 0 && <><br />Songs aren't being checked: {sh.error ?? "the Shazam check isn't set up on this machine yet"}.</>}
            {!list.running && c.waiting > 0 && <><br />{RIGHTS}</>}
          </>}
          actions={<>
            {list.checking && <Button onClick={() => act(() => post(`/os/api/music/lists/${id}/check/stop`, {}), "Stopped checking: the song being heard now finishes first")} icon={<Square size={13} />}>Stop checking</Button>}
            {list.detailing && <Button onClick={() => act(() => post(`/os/api/music/lists/${id}/details/stop`, {}), "Stopped looking up album details")} icon={<Square size={13} />}>Stop looking up</Button>}
            {list.applying && <Button onClick={() => act(() => post(`/os/api/music/lists/${id}/apply/stop`, {}), "Stopped applying: the song being written finishes first")} icon={<Square size={13} />}>Stop applying</Button>}
            {!list.running && c.failed > 0 && <Button disabled={!status.ytdlp || !status.ffmpeg} onClick={() => act(() => post(`/os/api/music/lists/${id}/start`, { retry: true }), "Trying the failed ones again")} icon={<RefreshCw size={14} />}>Try again ({c.failed})</Button>}
            {list.running
              ? <Button onClick={() => act(() => post(`/os/api/music/lists/${id}/stop`, {}), "Paused: the song downloading now finishes first")} icon={<Pause size={14} />}>Pause</Button>
              : c.waiting > 0 && <Button kind="primary" disabled={!status.ytdlp || !status.ffmpeg} onClick={() => act(() => post(`/os/api/music/lists/${id}/start`, {}), "Downloading, one song at a time")} icon={<Play size={14} />}>Download all ({c.waiting})</Button>}
            <Button onClick={() => setAdding(true)} icon={<Plus size={14} />}>Add a song</Button>
            <Menu label="More for this list" align="end" items={() => more(applyAll, fixAll)} />
          </>} />
        {list.tracks.length > 0 && <div className="mu-bar">
          <label className="search-field mu-search"><Search size={13} aria-hidden /><input className="input" type="search" placeholder="Find a song" aria-label="Filter songs" value={filter} onChange={(e) => setFilter(e.target.value)} /></label>
          {(show !== "all" || words) && <span className="dim small mu-found">{shown.length} of {list.tracks.length}</span>}
          <span className="grow" />
          {show === "look" && look > 0 && <Button disabled={!status.ytdlp || !status.ffmpeg} onClick={() => void fixAll()} icon={<RefreshCw size={14} />}>Find others ({look})</Button>}
          {show === "details" && ready > 0 && <Button onClick={() => void applyAll()} icon={<Check size={14} />}>Apply all ({ready})</Button>}
          <select className="select mu-show" value={show} onChange={(e) => setShow(e.target.value as Show)} aria-label="Show">
            {SHOWS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </div>}
        {adding && <AddSong listId={id} onDone={(added) => { setAdding(false); if (added) bump(); }} />}
        {saveInto && <SaveInto folder={list.folder} folders={folders} onClose={() => setSaveInto(false)} onSave={(v) => { setSaveInto(false); void act(() => patch(`/os/api/music/lists/${id}`, { folder: v }), `New songs go to ${v}`); }} />}
        {activeTrack && !isWide && !sheetOpen && (
          <div className="mu-mini-slot">
            <MusicMiniBar
              listId={id}
              track={activeTrack}
              playing={playing}
              ffmpeg={status.ffmpeg}
              onTogglePlay={toggleSong}
              onNext={goNext}
              hasNext={!!nextTrack}
              onExpand={() => setSheetOpen(true)}
              onTrim={() => { setTrimOpen(true); setSheetOpen(true); }}
              onClose={closePlayer}
            />
          </div>
        )}
        <div className="panel mu-songs">
          {shown.slice(0, limit).map((t) => <SongRow key={t.id} t={t} listId={id} src={list.source} ffmpeg={status.ffmpeg} onSave={onSave} onAct={onAct} onTrim={onTrim} />)}
          {!shown.length && <EmptyLine>{list.tracks.length ? "No songs like that." : "No songs yet. Add one, or import a CSV."}</EmptyLine>}
        </div>
        {shown.length > limit && <Button className="mu-more-rows" onClick={() => setLimit((n) => n + ROWS_AT_ONCE)}>Show {Math.min(ROWS_AT_ONCE, shown.length - limit)} more of {shown.length}</Button>}
      </div>
      {card && (
        <div className={isSheet ? "mu-sheet-backdrop" : "mu-player-rail"} hidden={isSheet && !sheetOpen} inert={isSheet && !sheetOpen}
          role={sheetShown ? "dialog" : undefined} aria-modal={sheetShown ? true : undefined} aria-label={sheetShown ? "Now Playing" : undefined}
          onClick={sheetShown ? (e) => { if (e.target === e.currentTarget) setSheetOpen(false); } : undefined}>
          <div className={isSheet ? "mu-sheet" : "mu-player-rail-in"}>{card}</div>
        </div>
      )}
    </div>
  );
}

/** Where a cut is, to the thousandth when it needs it: 75.25 is 1:15.25, 75 is 1:15. */
const cutAt = (seconds: number) => {
  const whole = Math.floor(seconds), part = Math.round((seconds - whole) * 1000);
  return part === 1000 ? fmtTime(whole + 1) : fmtTime(whole) + (part ? `.${String(part).padStart(3, "0")}`.replace(/0+$/, "") : "");
};
const trimmedWords = (x: NonNullable<Track["trim"]>) => (x.end != null
  ? `Trimmed to ${fmtTime(x.length)} (${cutAt(x.start)}–${cutAt(x.end)} of ${fmtTime(x.before)})`
  : `Trimmed to ${fmtTime(x.length)} (starts at ${cutAt(x.start)})`);
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** What a song's row says about itself: the one word at its right (nothing when it's saved and right), and the line that
 *  explains it, beside the artist. All of it, and what to do about it, is in the row's Details. */
function standing(t: Track): { word?: string; tone?: "alert" | "signal"; why?: string } {
  const c = t.check;
  if (t.state === "downloading") return { word: `${t.stage ?? "Working"}${t.progress ? ` ${Math.round(t.progress * 100)}%` : ""}` };
  if (t.state === "failed") return { word: "Didn't download", tone: "alert", why: cap(t.error ?? "") };
  if (t.state !== "done") return t.replacing ? { word: "Waiting", why: "To be fixed" } : { word: "Waiting", why: t.url ? undefined : "Will be searched for" };
  if (c?.state === "look" || c?.state === "unknown") return { word: "Needs a look", tone: "alert", why: cap(c.reason) };
  if (t.error) return { word: "Not applied", tone: "alert", why: cap(t.error) };
  if (c?.state === "moved") return { word: "Moved", why: "Moved out of this list's folder" };
  if (t.applyDetails) return { word: "Applying album" };
  if (t.details) return { word: "Album found", tone: "signal" };
  if (c?.state === "error") return { word: "Not checked", why: cap(c.reason) };
  if (!c && t.found === "search" && t.url) return { word: "Best guess", why: "Found by searching YouTube" };
  return {};
}

const ROWS_AT_ONCE = 200;
/** One song: its picture (Play is on it), title, artist and length, and one word when something's up. Its tags, what
 *  Shazam heard and its album are in Details, under the row; what can be done with it is in its ⋯ (or a right-click).
 *  Drawn again only when that song changed (the list keeps unchanged songs as the same object). */
const SongRow = memo(function SongRow({ t, listId, src, ffmpeg, onSave, onAct, onTrim }: { t: Track; listId: string; src?: Source | null; ffmpeg: boolean; onSave: (t: Track, change: Partial<Track>) => void; onAct: (fn: () => Promise<unknown>, msg?: string) => void; onTrim: (t: Track) => void }) {
  const { d } = useStore();
  const { bumpLibrary } = useData();
  const [openUp, setOpenUp] = useState(false);
  const at = `/os/api/music/lists/${listId}/tracks/${t.id}`;
  const s = standing(t), saved = t.state === "done" && !!t.file;
  const look = t.state === "done" && (t.check?.state === "look" || t.check?.state === "unknown");
  const title = t.title || t.query || t.videoTitle || "Untitled";
  // what's wrong takes the album's place; anything quieter comes after it
  const why = openUp ? "" : s.why, line = (s.tone === "alert" ? [t.artist, why || t.album] : [t.artist, t.album, why]).filter(Boolean).join(" · ");
  const right = () => onAct(() => post(`${at}/ok`, {}), "Marked right");
  const another = () => onAct(() => post(`${at}/fix`, {}), "Finding another");
  const swapForLink = async () => {
    const url = await promptBox({ title: "Use a Link", body: `The YouTube link for "${t.title}" by ${t.artist}. It's downloaded again from there, and the old MP3 is kept.`, label: "YouTube link", placeholder: "https://youtube.com/…", yes: "Use it" });
    if (url?.trim()) onAct(() => patch(at, { url: url.trim() }), "Downloading that one");
  };
  const apply = () => onAct(() => post(`/os/api/music/lists/${listId}/apply`, { tracks: [t.id] }), "Applying");
  const leave = () => onAct(() => post(`${at}/details/skip`, {}), "Left as is");
  const items = (): MenuItem[] => [
    { label: openUp ? "Close details" : "Edit details", icon: <Pencil size={14} />, onClick: () => setOpenUp(!openUp) },
    ...(canTrimTrack(t, ffmpeg) || t.trim ? [{ label: t.trim ? "Trimmed: hear it or restore it" : "Trim", icon: <Scissors size={14} />, onClick: () => onTrim(t) }] : []),
    ...(look ? ["sep" as const, { label: "It's right", icon: <ThumbsUp size={14} />, onClick: right }, { label: "Find another", note: "Downloads it again. The old MP3 is kept.", icon: <RefreshCw size={14} />, onClick: another }, { label: "Use a link", icon: <Link2 size={14} />, onClick: () => void swapForLink() }] : []),
    ...(t.details && !t.applyDetails ? ["sep" as const, { label: "Apply the album found", note: "Writes it to the MP3 and files the song under its album", icon: <Check size={14} />, onClick: apply }, { label: "Leave as is", icon: <X size={14} />, onClick: leave }] : []),
    ...(t.url || (saved && !src) ? ["sep" as const] : []),
    ...(t.url ? [{ label: "Open on YouTube", icon: <ExternalLink size={14} />, onClick: () => { window.open(t.url!, "_blank", "noopener,noreferrer"); } }] : []),
    ...(saved && !src ? [{ label: "Show in Library", icon: <FolderOpen size={14} />, onClick: () => { d({ type: "libraryFolder", folder: t.file!.slice(0, t.file!.lastIndexOf("/")) }); d({ type: "view", view: "library" }); bumpLibrary(); } }] : []),
    ...(t.state === "downloading" ? [] : ["sep" as const, { label: "Take it off the list", danger: true, icon: <X size={14} />, onClick: () => void (async () => {
      if (await confirmBox({ title: `Take "${title}" off this list?`, body: t.file ? "The MP3 stays where it is." : undefined, yes: "Take it off", danger: true })) onAct(() => del(at));
    })() }]),
  ];
  return (
    <>
      <div className={`list-row mu-song st-${t.state}`} data-ctx onContextMenu={(e) => openMenu(e, items(), title)}>
        <Cover t={t} listId={listId} />
        <div className={`list-row-main ${saved ? "plays" : ""}`} onClick={saved ? () => playSong(t, listId) : undefined}>
          <span className="list-row-title ellipsis">{title}</span>
          {line && <span className={`list-row-meta ellipsis ${s.tone === "alert" ? "mu-why-line" : ""}`} title={s.why ? line : undefined}>{line}</span>}
        </div>
        {s.word && <button type="button" className={`mu-state ${s.tone ?? ""}`} aria-expanded={openUp} title="What this is, and what to do" onClick={() => setOpenUp(!openUp)}>{t.state === "downloading" && <Loader2 size={12} className="mu-spin" aria-hidden="true" />}{s.word}</button>}
        <span className="mu-len num">{t.duration ? fmtTime(t.trim ? t.trim.length : t.duration) : ""}</span>
        <div className="row-acts"><Menu label={`More for ${title}`} align="end" items={items} /></div>
      </div>
      {openUp && (
        <div className="mu-open">
          {s.why && s.word !== "Best guess" && <p className={s.tone === "alert" ? "mu-why" : ""}>{s.why}</p>}
          {s.word === "Best guess" && <p>Found by searching YouTube: check it's the right one.</p>}
          {t.check && t.check.state !== "moved" && <p className="mu-evidence">{[t.check.state === "verified" ? (t.check.by === "owner" ? "You said it's right" : t.check.exact ? "Shazam heard this exact recording" : "Shazam heard it, and the length is right") : "", evidence(t.check)].filter(Boolean).join("\n")}</p>}
          {look && <div className="mu-acts">
            <Button size="sm" onClick={right} title="You listened, and it's the song" icon={<ThumbsUp size={13} />}>It's right</Button>
            <Button size="sm" onClick={another} title="From the next YouTube result, checked with Shazam" icon={<RefreshCw size={13} />}>Find another</Button>
            <Button size="sm" onClick={() => void swapForLink()} title="Paste the YouTube link of the right one" icon={<Link2 size={13} />}>Use a link</Button>
          </div>}
          {look && <p className="dim">Another one is downloaded in its place, and the old MP3 is kept.</p>}
          {t.details && <AlbumFound t={t} x={t.details} onApply={apply} onLeave={leave} />}
          <div className="mu-tags">
            {TAGS.map((x) => <Field key={x.k} label={x.label}><TagInput value={t[x.k]} num={x.num} onSave={(v) => onSave(t, { [x.k]: x.num ? (v ? Number(v) : null) : v } as Partial<Track>)} /></Field>)}
          </div>
          {t.trim && <p className="dim">{trimmedWords(t.trim)}. The untrimmed MP3 is kept.</p>}
          <div className="mu-acts"><Button size="sm" className="mu-done" onClick={() => setOpenUp(false)}>Done</Button></div>
        </div>
      )}
    </>
  );
});

/** One tag's box: Enter (or leaving it) saves; Escape puts it back. */
function TagInput({ value, onSave, num, ...rest }: { value: string | number | null; onSave: (v: string) => void; num?: boolean }) {
  // (a missing tag is blank: a song in a list file written without one once showed the word "undefined")
  const was = value == null ? "" : String(value);
  return <input {...rest} className="input" key={was} defaultValue={was} inputMode={num ? "numeric" : undefined}
    onBlur={(e) => { if (e.target.value.trim() !== was) onSave(e.target.value.trim()); }}
    onKeyDown={(e) => { const el = e.target as HTMLInputElement; if (e.key === "Enter") el.blur(); if (e.key === "Escape") { el.value = was; el.blur(); } }} />;
}

/** The album a lookup found for a song: what applying it would change, where it's from, Apply or Leave as is. */
function AlbumFound({ t, x, onApply, onLeave }: { t: Track; x: AlbumDetails; onApply: () => void; onLeave: () => void }) {
  const rows: [string, string, string][] = [
    ["Title", t.title, x.title], ["Artist", t.artist, x.artist], ["Album", t.album, x.album], ["Album artist", t.albumArtist, x.albumArtist],
    ["Track", String(t.track ?? ""), x.track ? `${x.track}${x.trackOf ? ` of ${x.trackOf}` : ""}` : ""], ["Disc", String(t.disc ?? ""), String(x.disc ?? "")], ["Year", t.year, x.year], ["Genre", t.genre, x.genre],
  ];
  const changes = rows.filter(([, a, b]) => b && a !== b && !(a && b.startsWith(`${a} of`)));
  const lines = [...changes.map(([k, a, b]) => `${k}: ${a || "—"} → ${b}`), x.cover ? "Cover: added if it has none" : ""].filter(Boolean);
  return (
    <div className="mu-det">
      <p><b>{x.album || "No album"}</b> · from {x.source === "spotify" ? "Spotify" : "Deezer"}{x.sure ? "" : ". Check it's the right one"}</p>
      <p className="mu-det-list">{lines.join("\n") || "Nothing would change."}</p>
      {!t.applyDetails && <div className="mu-acts">
        <Button size="sm" onClick={onApply} icon={<Check size={13} />}>Apply</Button>
        <Button size="sm" kind="ghost" onClick={onLeave}>Leave as is</Button>
      </div>}
      {!t.applyDetails && <p className="dim">Apply writes this to the MP3 and files the song under its album.</p>}
    </div>
  );
}

const mmss = (s: number | null) => (s === null ? "?" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);
/** What Shazam heard and the lengths (not the reason), in a song's Details. */
function evidence(c: TrackCheck) {
  const heard = c.by === "owner" ? "" : c.heard?.title ? `Shazam heard: ${c.heard.artist ?? "?"} - ${c.heard.title}` : "Shazam didn't know it";
  const len = c.length !== null ? `Length: ${mmss(c.length)}${c.trimmed !== null && Math.abs((c.trimmed ?? 0) - c.length) >= 1 ? ` (${mmss(c.trimmed)} without silence)` : ""}${c.expected !== null ? `, the song is ${mmss(c.expected)}` : ", the song's own length unknown"}` : "";
  return [heard, len].filter(Boolean).join("\n");
}

/** "Add a folder": pick a folder in one of the Files workspaces; its MP3s become a list. */
function AddFolder({ onDone }: { onDone: (listId: string | null) => void }) {
  const { d } = useStore();
  const [wss, setWss] = useState<{ index: number; name: string; exists: boolean }[] | null>(null);
  const [ws, setWs] = useState<number | null>(null);
  const [path, setPath] = useState("");
  const [dirs, setDirs] = useState<{ name: string; path: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(""); // (in the dialog: a toast would sit behind it)
  useEffect(() => { api<{ index: number; name: string; exists: boolean }[]>("/os/api/files/workspaces").then((w) => { const ok = w.filter((x) => x.exists); setWss(ok); if (ok[0]) setWs(ok[0].index); }).catch((e) => setErr(e.message)); }, []);
  useEffect(() => {
    if (ws === null) return;
    let live = true; // a slow answer for a folder she's already left is dropped
    setDirs(null); setErr("");
    api<{ name: string; dir: boolean; path: string }[]>(`/os/api/files/list?ws=${ws}&path=${encodeURIComponent(path)}`)
      .then((x) => { if (live) setDirs(x.filter((e) => e.dir)); }).catch((e) => { if (live) { setDirs([]); setErr(e.message); } });
    return () => { live = false; };
  }, [ws, path]);
  const up = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const add = async () => {
    setBusy(true); setErr("");
    try { const r = await post<{ list: List; added: number }>("/os/api/music/folders", { ws, path }); toast(d, `${r.added} song${r.added === 1 ? "" : "s"} in ${r.list.name}`); onDone(r.list.id); }
    catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <Dialog title="Add a Folder of MP3s" onClose={() => onDone(null)} busy={busy} bodyClassName="mu-pick" footer={<>
      <Button kind="ghost" disabled={busy} onClick={() => onDone(null)}>Cancel</Button>
      <Button kind="primary" disabled={busy || ws === null || dirs === null} onClick={add} icon={busy ? <Loader2 size={14} className="mu-spin" /> : <FolderPlus size={14} />}>Add this folder</Button>
    </>}>
      <p className="dim">Its songs become a list here. Nothing is downloaded or changed.</p>
      <select className="select" value={ws ?? ""} onChange={(e) => { setWs(Number(e.target.value)); setPath(""); }} aria-label="Workspace">
        {(wss ?? []).map((w) => <option key={w.index} value={w.index}>{w.name}</option>)}
      </select>
      <div className="mu-pick-path ellipsis" title={path || "The top folder"}>{path ? path.split("/").join(" / ") : "The top folder"}</div>
      <div className="mu-pick-list">
        {path && <button type="button" className="row" onClick={() => setPath(up)}>↑ Up</button>}
        {!dirs ? <div className="row dim">Loading…</div> : dirs.length ? dirs.map((x) => <button key={x.path} type="button" className="row" onClick={() => setPath(x.path)}><FolderOpen size={13} /> <span className="ellipsis">{x.name}</span></button>) : !err && <div className="row dim">No folders inside</div>}
      </div>
      <FormError>{err}</FormError>
    </Dialog>
  );
}

/** Where a list's new songs are saved (a folder in the Library, picked or typed). */
function SaveInto({ folder, folders, onSave, onClose }: { folder: string; folders: { path: string; label: string }[]; onSave: (v: string) => void; onClose: () => void }) {
  const [v, setV] = useState(folder);
  const save = () => { const next = v.trim(); if (next && next !== folder) onSave(next); else onClose(); };
  return (
    <Dialog title="Where New Songs Go" onClose={onClose} footer={<><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!v.trim()} onClick={save}>Save</Button></>}>
      <Field label="Folder in the Library" hint="Sorted into Artist / Album inside it. Songs already saved stay where they are.">
        <input className="input" list="mu-folders" value={v} data-autofocus="" onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
      </Field>
      <datalist id="mu-folders">{folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}</datalist>
    </Dialog>
  );
}

function AddSong({ listId, onDone }: { listId: string; onDone: (added: boolean) => void }) {
  const { d } = useStore();
  const [f, setF] = useState({ url: "", title: "", artist: "", album: "" }), [err, setErr] = useState("");
  const can = !!f.url.trim() || (!!f.title.trim() && !!f.artist.trim());
  const go = async () => {
    if (!can) return;
    setErr("");
    try { await post(`/os/api/music/lists/${listId}/tracks`, f); toast(d, "Added"); onDone(true); }
    catch (e: any) { setErr(e.message); } // (in the dialog: a toast would sit behind it)
  };
  const box = (k: keyof typeof f, more: Record<string, string> = {}) => <input className="input" value={f[k]} onChange={(e) => { setErr(""); setF({ ...f, [k]: e.target.value }); }} onKeyDown={(e) => { if (e.key === "Enter") void go(); }} {...more} />;
  return (
    <Dialog title="Add a Song" onClose={() => onDone(false)} bodyClassName="mu-add" footer={<>
      <Button kind="ghost" onClick={() => onDone(false)}>Cancel</Button>
      <Button kind="primary" disabled={!can} onClick={go}>Add</Button>
    </>}>
      <Field label="YouTube link" hint="Or leave it empty: it's found by its title and artist.">{box("url", { placeholder: "https://youtube.com/…", "data-autofocus": "" })}</Field>
      <Field label="Title">{box("title")}</Field>
      <Field label="Artist">{box("artist")}</Field>
      <Field label="Album">{box("album", { placeholder: "Optional" })}</Field>
      <FormError>{err}</FormError>
      <p className="dim small mu-rights">{RIGHTS}</p>
    </Dialog>
  );
}
