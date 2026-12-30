// Now Playing card + inline start/end MP3 trimmer + 3-dots song menu (Edit details & Song info).
// Matches Kira's Music Player Layout: square album art, bold italic title & artist, Scissors trim toggle + 3-dots menu,
// Apple Music-style scrub bar with elapsed/remaining times, Previous / Play-Pause / Next, and Volume slider.
// Tapping Scissors turns the scrub bar into a dual-handle yellow trim bar (5s minimum kept), loops playback
// between the handles for live preview, and replaces the transport buttons with Cancel / Save trim.
// Tapping the 3-dots menu lets her edit tags (title, artist, album, track #, disc #, year, genre) or view full Song info.
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, ExternalLink, FastForward, Info, Loader2, MoreHorizontal, Music as MusicIcon, Pause, Pencil, Play, Rewind, RotateCcw, Scissors, Volume1, Volume2, X } from "lucide-react";
import { api, musicCoverUrl, patch, post } from "../lib/api";
import { Button, Field, IconButton, Menu } from "../components/ui";

export type PlayerTrack = {
  id: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  track: number | null;
  disc: number | null;
  year: string;
  genre: string;
  url: string | null;
  videoTitle: string | null;
  isrc?: string | null;
  state: string;
  file: string | null;
  duration: number | null;
  updatedAt?: string;
  replacing?: { file: string } | null;
  applyDetails?: boolean;
  check?: {
    state: string;
    reason?: string;
    by?: string;
    exact?: boolean;
    heard?: { title: string | null; artist: string | null; isrc: string | null; album?: string | null } | null;
  } | null;
  trim?: { start: number; end?: number | null; at: string; original: string; before: number; length: number; sha?: string; made?: string; check: string | null } | null;
};

type TrackFileInfo = {
  size: number;
  duration: number | null;
  bitrate: number | null;
  sampleRate: number | null;
  channels: number | null;
  codec: string;
  id3Version: string | null;
  hasEmbeddedCover: boolean;
  path: string | null;
  sourceName: string | null;
};

type PanelMode = "player" | "edit" | "info";

export const MIN_TRIM = 5;
const toMs = (s: number) => Math.round(s * 1000);

export const fmtTime = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  const whole = Math.floor(s);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

export const fmtTimePrecise = (s: number) => {
  if (!Number.isFinite(s) || s < 0) return "0:00";
  const tenths = Math.round(s * 10);
  const mins = Math.floor(tenths / 600);
  const secs = (tenths % 600) / 10;
  const whole = Math.floor(secs);
  const frac = Math.round((secs - whole) * 10);
  return frac ? `${mins}:${String(whole).padStart(2, "0")}.${frac}` : `${mins}:${String(whole).padStart(2, "0")}`;
};

const fmtSize = (bytes: number) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const fmtCheck = (c: PlayerTrack["check"]) => {
  if (!c) return "Not checked";
  if (c.state === "verified") return c.by === "owner" ? "You said it's right" : c.exact ? "Verified · exact" : "Verified · Shazam";
  if (c.state === "look") return "Needs a look";
  if (c.state === "unknown") return "Shazam didn't know it";
  if (c.state === "moved") return "Moved";
  return c.state;
};

/** Crisp AirPlay audio output icon (shown inside the 3-dots menu on Safari only). */
function AirPlayIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 17a8.5 8.5 0 1 1 14 0" />
      <path d="M8.2 14.3a4.8 4.8 0 1 1 7.6 0" />
      <circle cx="12" cy="11.5" r="1.4" fill="currentColor" stroke="none" />
      <path d="M9 20h6l-3-3.6L9 20Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function canTrimTrack(t: PlayerTrack, ffmpeg: boolean) {
  return ffmpeg && t.state === "done" && !!t.file && !t.replacing && t.check?.state !== "moved" && !t.applyDetails;
}

type CardProps = {
  listId: string;
  track: PlayerTrack;
  audio: HTMLAudioElement;
  sessionSeq: number;
  playing: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  canSetVolume: boolean;
  playErr: string | null;
  ffmpeg: boolean;
  trimFolder: string;
  hasPrev: boolean;
  hasNext: boolean;
  trimOpen: boolean;
  trimStart: number;
  trimEnd: number;
  onTrimOpenChange: (open: boolean) => void;
  onTrimRangeChange: (start: number, end: number) => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (time: number) => void;
  onVolume: (v: number) => void;
  onTrackUpdated: (next: PlayerTrack, opts: { reloadAudio?: boolean; autoplay?: boolean; originSeq: number; closeTrim?: boolean }) => void;
  onToast: (msg: string, bad?: boolean) => void;
  onClose?: () => void;
  onMinimize?: () => void;
  sheet?: boolean;
};

export function MusicPlayerCard({
  listId, track, audio, sessionSeq, playing, currentTime, duration, volume, canSetVolume, playErr, ffmpeg, trimFolder,
  hasPrev, hasNext, trimOpen, trimStart, trimEnd, onTrimOpenChange, onTrimRangeChange, onTogglePlay, onPrev, onNext,
  onSeek, onVolume, onTrackUpdated, onToast, onClose, onMinimize, sheet,
}: CardProps) {
  const [coverBroken, setCoverBroken] = useState(false);
  const [dragging, setDragging] = useState<"start" | "end" | null>(null);
  const [busy, setBusy] = useState<"trim" | "restore" | "edit" | null>(null);
  const [panelErr, setPanelErr] = useState("");
  const [panel, setPanel] = useState<PanelMode>("player");
  const [editForm, setEditForm] = useState({ title: "", artist: "", album: "", albumArtist: "", track: "", disc: "", year: "", genre: "" });
  const [fileInfo, setFileInfo] = useState<TrackFileInfo | null>(null);
  const [infoLoading, setInfoLoading] = useState(false);
  const trackBarRef = useRef<HTMLDivElement>(null);
  const savingRef = useRef(false);

  const totalDur = Number.isFinite(duration) && duration > 0 ? duration : (track.duration ?? 0);
  const coverSrc = musicCoverUrl(listId, track.id, track.updatedAt);
  const trimmable = canTrimTrack(track, ffmpeg);
  const isTrimmed = !!track.trim;
  const inEditTrim = trimOpen && panel === "player" && !isTrimmed && trimmable;
  const inTrimInfo = trimOpen && panel === "player" && isTrimmed;

  // Reset transient state whenever switching to another track
  useEffect(() => {
    setCoverBroken(false);
    setPanelErr("");
    setPanel("player");
    setFileInfo(null);
  }, [listId, track.id]);

  // Refresh cover and cached file info when the same track's file/tags update
  useEffect(() => {
    setCoverBroken(false);
    setFileInfo(null);
  }, [track.updatedAt]);

  // Load real audio/file metadata when Song info panel opens
  useEffect(() => {
    if (panel !== "info") return;
    let live = true;
    setInfoLoading(true);
    api<TrackFileInfo>(`/os/api/music/lists/${encodeURIComponent(listId)}/tracks/${encodeURIComponent(track.id)}/info`)
      .then((r) => { if (live) setFileInfo(r); })
      .catch(() => { if (live) setFileInfo(null); })
      .finally(() => { if (live) setInfoLoading(false); });
    return () => { live = false; };
  }, [panel, listId, track.id, track.updatedAt]);

  const openEditPanel = () => {
    onTrimOpenChange(false);
    setPanelErr("");
    setEditForm({
      title: track.title || "",
      artist: track.artist || "",
      album: track.album || "",
      albumArtist: track.albumArtist || "",
      track: track.track != null ? String(track.track) : "",
      disc: track.disc != null ? String(track.disc) : "",
      year: track.year || "",
      genre: track.genre || "",
    });
    setPanel("edit");
  };

  const openInfoPanel = () => {
    onTrimOpenChange(false);
    setPanelErr("");
    setPanel("info");
  };

  const toggleScissors = () => {
    if (busy) return;
    if (panel !== "player") setPanel("player");
    if (trimOpen) {
      onTrimOpenChange(false);
      setPanelErr("");
      return;
    }
    if (isTrimmed) {
      setPanelErr("");
      onTrimOpenChange(true);
      return;
    }
    if (!trimmable) {
      onToast(ffmpeg ? "Only saved songs can be trimmed right now." : "ffmpeg isn't installed on this machine, so songs can't be trimmed.", true);
      return;
    }
    setPanelErr("");
    onTrimRangeChange(0, totalDur);
    onTrimOpenChange(true);
  };

  // Dual-handle pointer dragging
  const timeFromClientX = useCallback((clientX: number) => {
    const el = trackBarRef.current;
    if (!el || totalDur <= 0) return 0;
    const rect = el.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return Math.round(pct * totalDur * 10) / 10;
  }, [totalDur]);

  const moveHandle = useCallback((which: "start" | "end", rawTime: number) => {
    if (toMs(totalDur) <= MIN_TRIM * 1000) return;
    if (which === "start") {
      const maxStart = Math.max(0, (toMs(trimEnd) - MIN_TRIM * 1000) / 1000);
      const next = Math.max(0, Math.min(rawTime, maxStart));
      onTrimRangeChange(next, trimEnd);
      onSeek(next);
    } else {
      const minEnd = Math.min(totalDur, (toMs(trimStart) + MIN_TRIM * 1000) / 1000);
      const next = Math.min(totalDur, Math.max(rawTime, minEnd));
      onTrimRangeChange(trimStart, next);
      onSeek(Math.max(trimStart, next - 2));
    }
  }, [totalDur, trimStart, trimEnd, onTrimRangeChange, onSeek]);

  const onHandlePointerDown = (which: "start" | "end") => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (busy || toMs(totalDur) <= MIN_TRIM * 1000) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(which);
    setPanelErr("");
  };

  const onHandlePointerMove = (which: "start" | "end") => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (dragging !== which) return;
    moveHandle(which, timeFromClientX(e.clientX));
  };

  const onHandlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragging) return;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
    setDragging(null);
  };

  const onHandleKeyDown = (which: "start" | "end") => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (busy || toMs(totalDur) <= MIN_TRIM * 1000) return;
    const step = e.shiftKey ? 5 : 0.5;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      moveHandle(which, (which === "start" ? trimStart : trimEnd) - step);
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      moveHandle(which, (which === "start" ? trimStart : trimEnd) + step);
    }
  };

  const totalMs = toMs(totalDur);
  const startMs = toMs(trimStart);
  const endMs = toMs(trimEnd);
  const keptMs = Math.max(0, endMs - startMs);
  const keptLength = keptMs / 1000;
  const hasActualCut = totalMs > MIN_TRIM * 1000 && (startMs >= 50 || endMs <= totalMs - 50);
  const validCut = hasActualCut && keptMs >= MIN_TRIM * 1000;

  async function saveTrim() {
    if (!validCut || savingRef.current || !track.file) return;
    savingRef.current = true;
    const originSeq = sessionSeq;
    audio.pause();
    setBusy("trim");
    setPanelErr("");
    try {
      const payload: Record<string, unknown> = {
        start: startMs / 1000,
        file: track.file,
        version: track.updatedAt,
      };
      if (endMs < totalMs - 50) payload.end = endMs / 1000;
      const updated = await post<PlayerTrack>(`/os/api/music/lists/${listId}/tracks/${track.id}/trim`, payload);
      onTrackUpdated(updated, { reloadAudio: true, autoplay: true, originSeq, closeTrim: true });
      onToast(`Trimmed · ${fmtTime(updated.trim?.length ?? keptLength)} kept`);
    } catch (e: any) {
      setPanelErr(e?.message ?? "The MP3 couldn't be trimmed.");
    } finally {
      savingRef.current = false;
      setBusy(null);
    }
  }

  async function restoreOriginal() {
    if (savingRef.current || !track.file || !track.trim) return;
    savingRef.current = true;
    const originSeq = sessionSeq;
    audio.pause();
    setBusy("restore");
    setPanelErr("");
    try {
      const updated = await post<PlayerTrack>(`/os/api/music/lists/${listId}/tracks/${track.id}/trim/restore`, {
        file: track.file,
        version: track.updatedAt,
      });
      onTrackUpdated(updated, { reloadAudio: true, autoplay: false, originSeq, closeTrim: true });
      onToast("Original song restored");
    } catch (e: any) {
      setPanelErr(e?.message ?? "The original MP3 couldn't be restored.");
    } finally {
      savingRef.current = false;
      setBusy(null);
    }
  }

  async function saveDetails(e: React.FormEvent) {
    e.preventDefault();
    if (savingRef.current) return;
    const change: Record<string, string | number | null> = {};
    const strFields = ["title", "artist", "album", "albumArtist", "year", "genre"] as const;
    for (const k of strFields) {
      const nextVal = editForm[k].trim();
      if (nextVal !== (track[k] || "")) change[k] = nextVal;
    }
    const nextTrack = editForm.track.trim() ? Number(editForm.track.trim()) : null;
    if (nextTrack !== track.track) change.track = Number.isFinite(nextTrack) && nextTrack! > 0 ? nextTrack : null;
    const nextDisc = editForm.disc.trim() ? Number(editForm.disc.trim()) : null;
    if (nextDisc !== track.disc) change.disc = Number.isFinite(nextDisc) && nextDisc! > 0 ? nextDisc : null;
    if (!Object.keys(change).length) { setPanel("player"); return; }

    savingRef.current = true;
    const originSeq = sessionSeq;
    setBusy("edit");
    setPanelErr("");
    try {
      const updated = await patch<PlayerTrack>(`/os/api/music/lists/${listId}/tracks/${track.id}`, change);
      onTrackUpdated(updated, { reloadAudio: false, originSeq });
      setPanel("player");
      onToast("Song details saved");
    } catch (err: any) {
      setPanelErr(err?.message ?? "Song details couldn't be saved.");
    } finally {
      savingRef.current = false;
      setBusy(null);
    }
  }

  function triggerAirPlay() {
    const a = audio as HTMLAudioElement & { webkitShowPlaybackTargetPicker?: () => void };
    if (typeof a.webkitShowPlaybackTargetPicker === "function") {
      try { a.webkitShowPlaybackTargetPicker(); return; } catch {}
    }
    onToast("AirPlay works in Safari on iPhone, iPad, or Mac.");
  }

  const pct = totalDur > 0 ? Math.max(0, Math.min(100, (currentTime / totalDur) * 100)) : 0;
  const startPct = totalDur > 0 ? Math.max(0, Math.min(100, (trimStart / totalDur) * 100)) : 0;
  const endPct = totalDur > 0 ? Math.max(startPct, Math.min(100, (trimEnd / totalDur) * 100)) : 100;
  const remaining = totalDur > 0 ? Math.max(0, totalDur - currentTime) : 0;
  const title = track.title || track.videoTitle || "Untitled";
  const artist = track.artist || "Unknown artist";

  const trimmedSummary = track.trim
    ? track.trim.end != null
      ? `Trimmed · ${fmtTime(track.trim.length)} (cut ${fmtTime(track.trim.start)}–${fmtTime(track.trim.end)} of ${fmtTime(track.trim.before)})`
      : `Trimmed · ${fmtTime(track.trim.length)} (starts at ${fmtTime(track.trim.start)} of ${fmtTime(track.trim.before)})`
    : "";

  const audioSpecs = fileInfo
    ? [
        fileInfo.codec,
        fileInfo.bitrate ? `${fileInfo.bitrate} kbps` : "",
        fileInfo.sampleRate ? `${(fileInfo.sampleRate / 1000).toFixed(1).replace(/\.0$/, "")} kHz` : "",
        fileInfo.channels === 1 ? "Mono" : fileInfo.channels === 2 ? "Stereo" : "",
      ].filter(Boolean).join(" · ")
    : "";

  return (
    <section className={`mu-player-card ${sheet ? "is-sheet" : ""}`} aria-label="Now Playing">
      <div className="mu-player-head">
        {sheet && onMinimize ? (
          <IconButton round label="Minimize player" title="Minimize" onClick={onMinimize} icon={<ChevronDown size={18} />} />
        ) : <span className="label mu-player-kicker">{panel === "edit" ? "Edit Song" : panel === "info" ? "Song Info" : "Now Playing"}</span>}
        <div className="grow" />
        {onClose && (
          <IconButton round label="Close player" title="Stop and close" disabled={!!busy} onClick={onClose} icon={<X size={16} />} />
        )}
      </div>

      {panel === "player" && (
        <div className="mu-player-art" aria-label="Album artwork">
          {coverSrc && !coverBroken ? (
            <img src={coverSrc} alt={`${title} album artwork`} onError={() => setCoverBroken(true)} />
          ) : (
            <div className="mu-player-art-empty"><MusicIcon size={58} strokeWidth={1.6} /></div>
          )}
        </div>
      )}

      <div className="mu-player-meta">
        <div className="mu-player-titles">
          <div className="mu-player-title" title={title}>{title}</div>
          <div className="mu-player-artist" title={artist}>{artist}</div>
        </div>
        <div className="mu-player-icons">
          {(trimmable || isTrimmed) && (
            <IconButton
              round
              label="Trim song"
              className={isTrimmed ? "mu-play is-trimmed" : inEditTrim ? "mu-play" : undefined}
              pressed={trimOpen && panel === "player"}
              title={isTrimmed ? "Trimmed · tap to view or restore original" : inEditTrim ? "Close trim mode" : "Trim song"}
              disabled={!!busy}
              onClick={toggleScissors}
              icon={<Scissors size={19} />}
            />
          )}
          {/* the shared Menu: under the button (above when there's no room), keys, a sheet on a phone */}
          <Menu label="Song options" title="Song options" align="end" className="round" disabled={!!busy} icon={<MoreHorizontal size={20} />} items={[
            { label: "Edit song details", icon: <Pencil size={15} />, onClick: openEditPanel },
            { label: "Song info", icon: <Info size={15} />, onClick: openInfoPanel },
            { label: "AirPlay", icon: <AirPlayIcon size={15} />, onClick: triggerAirPlay },
          ]} />
        </div>
      </div>

      {panel === "edit" ? (
        <form className="mu-song-edit" onSubmit={(e) => void saveDetails(e)}>
          <Field label="Title">
            <input className="input" value={editForm.title} onChange={(e) => setEditForm((f) => ({ ...f, title: e.target.value }))} disabled={!!busy} placeholder="Song title" />
          </Field>
          <Field label="Artist">
            <input className="input" value={editForm.artist} onChange={(e) => setEditForm((f) => ({ ...f, artist: e.target.value }))} disabled={!!busy} placeholder="Artist name" />
          </Field>
          <Field label="Album">
            <input className="input" value={editForm.album} onChange={(e) => setEditForm((f) => ({ ...f, album: e.target.value }))} disabled={!!busy} placeholder="Album name" />
          </Field>
          <Field label="Album artist">
            <input className="input" value={editForm.albumArtist} onChange={(e) => setEditForm((f) => ({ ...f, albumArtist: e.target.value }))} disabled={!!busy} placeholder="Album artist" />
          </Field>
          <div className="mu-song-row2">
            <Field label="Track #">
              <input className="input" inputMode="numeric" value={editForm.track} onChange={(e) => setEditForm((f) => ({ ...f, track: e.target.value }))} disabled={!!busy} placeholder="1" />
            </Field>
            <Field label="Disc #">
              <input className="input" inputMode="numeric" value={editForm.disc} onChange={(e) => setEditForm((f) => ({ ...f, disc: e.target.value }))} disabled={!!busy} placeholder="1" />
            </Field>
          </div>
          <div className="mu-song-row2">
            <Field label="Year">
              <input className="input" inputMode="numeric" value={editForm.year} onChange={(e) => setEditForm((f) => ({ ...f, year: e.target.value }))} disabled={!!busy} placeholder="2026" />
            </Field>
            <Field label="Genre">
              <input className="input" value={editForm.genre} onChange={(e) => setEditForm((f) => ({ ...f, genre: e.target.value }))} disabled={!!busy} placeholder="Genre" />
            </Field>
          </div>
          {panelErr && <div className="banner alert mu-player-err" role="alert"><AlertTriangle size={14} /><span>{panelErr}</span></div>}
          <div className="mu-trim-buttons">
            <Button kind="ghost" size="lg" className="mu-trim-cancel" disabled={!!busy} onClick={() => { setPanel("player"); setPanelErr(""); }}>Cancel</Button>
            <Button kind="primary" size="lg" type="submit" className="mu-trim-save" disabled={!!busy}>
              {busy === "edit" ? <><Loader2 size={14} className="mu-spin" /> Saving…</> : "Save details"}
            </Button>
          </div>
        </form>
      ) : panel === "info" ? (
        <div className="mu-song-info">
          <dl className="mu-info-grid">
            <dt>Album</dt><dd>{track.album || "—"}</dd>
            {track.albumArtist && track.albumArtist !== track.artist && <><dt>Album artist</dt><dd>{track.albumArtist}</dd></>}
            <dt>Track</dt><dd>{track.track != null ? `#${track.track}${track.disc && track.disc > 1 ? ` · Disc ${track.disc}` : ""}` : "—"}</dd>
            <dt>Year</dt><dd>{track.year || "—"}</dd>
            <dt>Genre</dt><dd>{track.genre || "—"}</dd>
            <dt>Length</dt><dd className="mono">{totalDur > 0 ? fmtTime(totalDur) : fileInfo?.duration ? fmtTime(fileInfo.duration) : "—"}</dd>
            <dt>Audio</dt><dd>{infoLoading ? "Reading…" : audioSpecs || "MP3"}</dd>
            <dt>File size</dt><dd className="mono">{infoLoading ? "…" : fileInfo ? fmtSize(fileInfo.size) : "—"}</dd>
            <dt>Tags</dt><dd>{infoLoading ? "…" : [fileInfo?.id3Version ?? "No ID3v2", fileInfo?.hasEmbeddedCover ? "Embedded cover" : "No embedded cover"].join(" · ")}</dd>
            {track.isrc && <><dt>ISRC</dt><dd className="mono">{track.isrc}</dd></>}
            <dt>Shazam</dt>
            <dd>
              {fmtCheck(track.check)}
              {track.check?.heard?.title && <div className="mu-info-sub">{[track.check.heard.artist, track.check.heard.title].filter(Boolean).join(" — ")}</div>}
            </dd>
            {track.trim && <><dt>Trim</dt><dd>{trimmedSummary}</dd></>}
            <dt>File</dt><dd className="mu-info-path mono">{fileInfo?.path || track.file || "—"}</dd>
            {track.url && (
              <>
                <dt>Source</dt>
                <dd>
                  <a className="mu-info-link" href={track.url} target="_blank" rel="noreferrer">
                    {track.videoTitle || "Open on YouTube"} <ExternalLink size={11} />
                  </a>
                </dd>
              </>
            )}
          </dl>
          <div className="mu-trim-buttons">
            <Button kind="ghost" size="lg" className="mu-trim-cancel" onClick={() => setPanel("player")}>Done</Button>
            <Button size="lg" className="mu-trim-restore" onClick={openEditPanel} icon={<Pencil size={13} />}>Edit details</Button>
          </div>
        </div>
      ) : playErr ? (
        <div className="banner alert mu-player-err" role="alert"><AlertTriangle size={14} /><span>{playErr}</span></div>
      ) : inEditTrim ? (
        <div className="mu-trim-panel">
          <div className="mu-trim-bar-wrap" ref={trackBarRef}>
            <div className="mu-trim-bar-bg">
              <div className="mu-trim-bar-keep" style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }} />
              {totalDur > 0 && <div className="mu-trim-playhead" style={{ left: `${pct}%` }} />}
            </div>
            <button
              type="button"
              role="slider"
              className={`mu-trim-handle is-start ${dragging === "start" ? "is-dragging" : ""}`}
              style={{ left: `${startPct}%` }}
              aria-label="Trim start"
              aria-valuemin={0}
              aria-valuemax={Math.max(0, Math.round(trimEnd - MIN_TRIM))}
              aria-valuenow={Math.round(trimStart)}
              aria-valuetext={fmtTimePrecise(trimStart)}
              disabled={!!busy || totalMs <= MIN_TRIM * 1000}
              onPointerDown={onHandlePointerDown("start")}
              onPointerMove={onHandlePointerMove("start")}
              onPointerUp={onHandlePointerUp}
              onPointerCancel={onHandlePointerUp}
              onKeyDown={onHandleKeyDown("start")}
            />
            <button
              type="button"
              role="slider"
              className={`mu-trim-handle is-end ${dragging === "end" ? "is-dragging" : ""}`}
              style={{ left: `${endPct}%` }}
              aria-label="Trim end"
              aria-valuemin={Math.min(Math.round(totalDur), Math.round(trimStart + MIN_TRIM))}
              aria-valuemax={Math.round(totalDur)}
              aria-valuenow={Math.round(trimEnd)}
              aria-valuetext={fmtTimePrecise(trimEnd)}
              disabled={!!busy || totalMs <= MIN_TRIM * 1000}
              onPointerDown={onHandlePointerDown("end")}
              onPointerMove={onHandlePointerMove("end")}
              onPointerUp={onHandlePointerUp}
              onPointerCancel={onHandlePointerUp}
              onKeyDown={onHandleKeyDown("end")}
            />
          </div>

          <div className="mu-trim-times mono">
            <span>{fmtTimePrecise(trimStart)}</span>
            <span className="mu-trim-len">{fmtTime(keptLength)}</span>
            <span>{fmtTimePrecise(trimEnd)}</span>
          </div>

          <div className="mu-trim-nudge">
            <Button size="sm" disabled={!!busy || totalMs <= MIN_TRIM * 1000}
              onClick={() => moveHandle("start", currentTime)}>Set start here</Button>
            <Button size="sm" disabled={!!busy || totalMs <= MIN_TRIM * 1000}
              onClick={() => { if (!playing) { onSeek(trimStart); onTogglePlay(); } else { onTogglePlay(); } }}
              icon={playing ? <Pause size={12} /> : <Play size={12} />}>{playing ? "Pause" : "Preview"}</Button>
            <Button size="sm" disabled={!!busy || totalMs <= MIN_TRIM * 1000}
              onClick={() => moveHandle("end", currentTime)}>Set end here</Button>
          </div>

          {panelErr && <div className="banner alert mu-player-err" role="alert"><AlertTriangle size={14} /><span>{panelErr}</span></div>}

          <div className="mu-trim-buttons">
            <Button kind="ghost" size="lg" className="mu-trim-cancel" disabled={!!busy} onClick={() => { onTrimOpenChange(false); setPanelErr(""); }}>Cancel</Button>
            <Button kind="primary" size="lg" className="mu-trim-save" disabled={!validCut || !!busy} onClick={() => void saveTrim()}>
              {busy === "trim" ? <><Loader2 size={14} className="mu-spin" /> Saving trim…</> : "Save trim"}
            </Button>
          </div>
          <p className="mu-trim-hint">Original MP3 stays safe in {trimFolder}.</p>
        </div>
      ) : (
        <>
          <div className="mu-seek-wrap">
            <div className="mu-seek-track">
              <div className="mu-seek-fill" style={{ width: `${pct}%` }} />
            </div>
            <input
              type="range"
              className="mu-seek-input"
              min={0}
              max={totalDur || 0}
              step={0.1}
              value={Math.min(currentTime, totalDur || 0)}
              aria-label="Seek"
              disabled={!totalDur}
              onChange={(e) => onSeek(Number(e.target.value))}
            />
          </div>
          <div className="mu-player-times mono">
            <span>{fmtTime(currentTime)}</span>
            <span>{totalDur > 0 ? `-${fmtTime(remaining)}` : "-0:00"}</span>
          </div>

          {isTrimmed && !inTrimInfo && (
            <button type="button" className="chip signal mu-trimmed-pill" onClick={() => onTrimOpenChange(true)} title={trimmedSummary}>
              <Scissors size={11} /> Trimmed · {fmtTime(track.trim!.length)}
            </button>
          )}

          {inTrimInfo ? (
            <div className="mu-restore-box">
              <div className="mu-restore-text">{trimmedSummary}</div>
              <div className="mu-restore-sub">Original stays in {trimFolder}. Restore it to undo or trim again.</div>
              {panelErr && <div className="banner alert mu-player-err" role="alert"><AlertTriangle size={14} /><span>{panelErr}</span></div>}
              <div className="mu-trim-buttons">
                <Button kind="ghost" size="lg" className="mu-trim-cancel" disabled={!!busy} onClick={() => onTrimOpenChange(false)}>Done</Button>
                <Button size="lg" className="mu-trim-restore" disabled={!!busy} onClick={() => void restoreOriginal()}>
                  {busy === "restore" ? <><Loader2 size={14} className="mu-spin" /> Restoring…</> : <><RotateCcw size={14} /> Restore original</>}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="mu-player-controls">
                <IconButton round size="xl" className="mu-ctrl" label="Previous" disabled={!hasPrev && currentTime < 3} onClick={onPrev}
                  icon={<Rewind size={28} fill="currentColor" strokeWidth={1.2} />} />
                <IconButton round className="mu-ctrl is-main" label={playing ? "Pause" : "Play"} onClick={onTogglePlay}
                  icon={playing ? <Pause size={34} fill="currentColor" strokeWidth={1.2} /> : <Play size={34} fill="currentColor" strokeWidth={1.2} style={{ marginLeft: 4 }} />} />
                <IconButton round size="xl" className="mu-ctrl" label="Next" disabled={!hasNext} onClick={onNext}
                  icon={<FastForward size={28} fill="currentColor" strokeWidth={1.2} />} />
              </div>

              {canSetVolume && (
                <div className="mu-vol-row">
                  <Volume1 size={15} className="mu-vol-ic" aria-hidden="true" />
                  <div className="mu-vol-wrap">
                    <div className="mu-vol-track">
                      <div className="mu-vol-fill" style={{ width: `${Math.round(volume * 100)}%` }} />
                    </div>
                    <input
                      type="range"
                      className="mu-vol-input"
                      min={0}
                      max={1}
                      step={0.01}
                      value={volume}
                      aria-label="Volume"
                      onChange={(e) => onVolume(Number(e.target.value))}
                    />
                  </div>
                  <Volume2 size={15} className="mu-vol-ic" aria-hidden="true" />
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}

/** Compact sticky mini player for portrait iPad & phone (tapping expands into the full Now Playing sheet). */
export function MusicMiniBar({
  listId, track, playing, ffmpeg, onTogglePlay, onNext, hasNext, onExpand, onTrim, onClose,
}: {
  listId: string;
  track: PlayerTrack;
  playing: boolean;
  ffmpeg: boolean;
  onTogglePlay: () => void;
  onNext: () => void;
  hasNext: boolean;
  onExpand: () => void;
  onTrim: () => void;
  onClose: () => void;
}) {
  const [coverBroken, setCoverBroken] = useState(false);
  const coverSrc = musicCoverUrl(listId, track.id, track.updatedAt);
  useEffect(() => { setCoverBroken(false); }, [listId, track.id, track.updatedAt]);
  const title = track.title || track.videoTitle || "Untitled";
  const artist = track.artist || "Unknown artist";
  const canTrim = canTrimTrack(track, ffmpeg) || !!track.trim;
  return (
    <div className="mu-mini" role="region" aria-label="Now playing mini bar">
      <button type="button" className="mu-mini-open" onClick={onExpand} aria-label={`Open Now Playing for ${title}`}>
        <span className="mu-mini-art">
          {coverSrc && !coverBroken ? <img src={coverSrc} alt="" onError={() => setCoverBroken(true)} /> : <MusicIcon size={16} />}
        </span>
        <span className="mu-mini-meta">
          <span className="mu-mini-title ellipsis">{title}</span>
          <span className="mu-mini-artist ellipsis">{artist}{track.trim ? ` · Trimmed` : ""}</span>
        </span>
      </button>
      <div className="mu-mini-acts">
        {canTrim && (
          <IconButton round className={track.trim ? "mu-play is-trimmed" : undefined} label="Trim song" onClick={onTrim} icon={<Scissors size={15} />} />
        )}
        <IconButton round label={playing ? "Pause" : "Play"} onClick={onTogglePlay}
          icon={playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />} />
        <IconButton round label="Next" disabled={!hasNext} onClick={onNext} icon={<FastForward size={15} fill="currentColor" />} />
        <IconButton round label="Stop" onClick={onClose} icon={<X size={15} />} />
      </div>
    </div>
  );
}
