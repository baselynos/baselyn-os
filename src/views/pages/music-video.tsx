// Pages: a Songs row's YouTube video (server/pages-music.ts row / others / retry; Kira can say "not
// that one"). Under the row's properties: the video each of the row's songs came from (its picture, title, channel and
// length, a link to YouTube) and what Shazam said about it. "Not this one" opens the other videos YouTube has for the
// song (Music's best first, each with why), a box to paste a link, and "Let Music choose"; Retry downloads the song
// again from that one, first in line. The old MP3 goes to Replaced songs (never deleted), and the row's Download Status,
// Shazam and YouTube video follow when the new one is in. Hidden in demo mode (its samples have no Music rows).
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2, Play, RefreshCw, ShieldCheck, ThumbsDown, ThumbsUp } from "lucide-react";
import { api, post } from "../../lib/api";
import { has } from "../../lib/instance";
import { isDemo } from "../../lib/demo-mode";
import { toast, useStore } from "../../lib/store";
import type { Page } from "../../lib/pages-model";
import { cached, fetchPage, isSaving, put } from "./data";
import { Sec } from "../../components/ui";

type Video = { id: string; url: string; title: string | null; channel: string | null; duration: number | null; thumb: string };
type Song = {
  track: string; list: { id: string; name: string; folder: boolean; running: boolean };
  title: string; artist: string; state: "waiting" | "downloading" | "done" | "failed"; stage: string | null; progress: number | null; error: string | null; file: string | null;
  check: { state: string; by: string; reason: string } | null;
  video: Video | null; fixing: boolean; picked: { id: string; url: string } | null; next: "next" | "after" | null;
  retry: { ok: boolean; why?: string };
};
export type RowVideos = { row: string; title: string; pending: boolean; page: { values: Page["values"]; rev: number; by: string; updatedAt: string }; songs: Song[] };
type Other = { id: string; url: string; title: string; channel: string | null; topic: boolean; duration: number | null; why: string[]; pick: boolean; tried: boolean; thumb: string };

const clock = (s: number | null | undefined) => (typeof s === "number" && Number.isFinite(s) && s >= 0 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "");
/** A song that's on its way: downloading, or a retry waiting its turn. */
const coming = (s: Song) => s.state === "downloading" || (s.state === "waiting" && !!s.next);

/** The panel, on a row of Music's Songs database only. */
export function MusicVideo({ row }: { row: Page }) {
  if (!has("music") || isDemo() || row.source !== "music" || !row.db) return null;
  return <Panel row={row} />;
}

function Panel({ row }: { row: Page }) {
  const [info, setInfo] = useState<RowVideos | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const loading = useRef(false);
  const show = useCallback((r: RowVideos) => {
    setInfo(r); setErr(null);
    // Music changed the row's columns (a song came in, failed, or is on its way): the open row and its line in the table
    // take the new values and rev in, keeping what's being typed in it, so a note saved next doesn't read as changed
    // somewhere else (as a value she sets herself is taken in, setRow). A change by anyone else: the row is read again,
    // unless something typed is still waiting to save (then the usual "changed somewhere else" decides).
    const open = cached(row.id);
    if (!open || open.rev === r.page.rev) return;
    if (r.page.by === "sync") put({ ...open, values: r.page.values, rev: r.page.rev, updatedAt: r.page.updatedAt });
    else if (!isSaving(row.id)) void fetchPage(row.id, true).catch(() => {});
  }, [row.id]);
  const load = useCallback(async () => {
    if (loading.current) return; // one look at a time: a slow answer never lands after a newer one
    loading.current = true;
    try { show(await api<RowVideos>(`/os/api/pages/music/rows/${row.id}`)); }
    catch (e: any) { setErr(e?.message ?? "Couldn't load the video"); }
    finally { loading.current = false; }
  }, [row.id, show]);
  useEffect(() => { void load(); }, [load]);
  // while a song is on its way (or a channel name is being looked up), look again every few seconds
  const busy = !!info && (info.pending || info.songs.some(coming));
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => { if (!document.hidden) void load(); }, 2500);
    return () => clearInterval(t);
  }, [busy, load]);
  if (!info) return <section className="pg-mv">{err ? <p className="pg-mv-warn small"><AlertTriangle size={13} /> {err}</p> : <p className="dim small"><Loader2 size={13} className="spin" /> Loading the video…</p>}</section>;
  return (
    <section className="pg-mv" aria-label="YouTube video">
      <Sec label={info.songs.length > 1 ? "Where This Song Came From" : "YouTube Video"} />
      {!info.songs.length && <p className="dim small">This song isn't on a Music list yet, so there's no video.</p>}
      {info.songs.map((s) => <SongCard key={s.track} s={s} many={info.songs.length > 1} rowId={row.id} onChanged={show} />)}
    </section>
  );
}

function SongCard({ s, many, rowId, onChanged }: { s: Song; many: boolean; rowId: string; onChanged: (r: RowVideos) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (!s.retry.ok) setOpen(false); }, [s.retry.ok]);
  const v = s.video;
  const ask = s.state === "done" ? "Not this one" : s.state === "failed" ? "Try another video" : "Pick the video";
  return (
    <div className="pg-mv-song">
      {many && <div className="pg-mv-from small">{s.list.folder ? `In your folder “${s.list.name}”` : `On the Music list “${s.list.name}”`}</div>}
      {v ? <VideoLine v={v} now={s.fixing} /> : <p className="dim small">{s.list.folder && s.state === "done" ? "Your own MP3, not a YouTube download." : s.state === "done" ? "Music doesn't know which video this one came from." : "No video yet."}</p>}
      <Status s={s} />
      {s.retry.ok && !open && <div className="pg-mv-acts"><button type="button" className="btn sm" onClick={() => setOpen(true)}><ThumbsDown size={12} /> {ask}</button></div>}
      {!s.retry.ok && s.retry.why && s.state !== "downloading" && <p className="dim small">{s.retry.why}</p>}
      {open && <Picker s={s} rowId={rowId} onDone={(r) => { setOpen(false); onChanged(r); }} onCancel={() => setOpen(false)} />}
    </div>
  );
}

/** A video: its picture, title, channel and length; the whole card opens it on YouTube. */
function VideoLine({ v, now }: { v: Video; now?: boolean }) {
  return (
    <a className="pg-mv-video" href={v.url} target="_blank" rel="noreferrer" title="Open it on YouTube">
      <Thumb src={v.thumb} key={v.thumb} />
      <span className="pg-mv-text">
        <span className="pg-mv-title">{v.title || "A YouTube video"}</span>
        <span className="pg-mv-meta">{[v.channel, clock(v.duration)].filter(Boolean).join(" · ") || "YouTube"}</span>
        <span className="pg-mv-link">{now ? "The one you have now · " : ""}Open on YouTube <ExternalLink size={11} /></span>
      </span>
    </a>
  );
}
function Thumb({ src }: { src: string }) {
  const [bad, setBad] = useState(false);
  return <span className="pg-mv-thumb" aria-hidden="true">{bad ? <Play size={18} /> : <img src={src} alt="" loading="lazy" onError={() => setBad(true)} />}</span>;
}

function Status({ s }: { s: Song }) {
  if (s.state === "downloading") return <p className="pg-mv-st small"><Loader2 size={13} className="spin" /> {s.fixing ? "Getting the new one: " : ""}{s.stage ?? "Downloading"}{s.progress ? ` ${Math.round(s.progress * 100)}%` : ""}</p>;
  if (s.state === "waiting") {
    const from = s.picked ? "from the video you picked" : "Music is finding the next best one";
    if (s.next) return <p className="pg-mv-st small"><Loader2 size={13} className="spin" /> {s.fixing || s.picked ? "Getting the new one" : "Downloading it"} ({from}): {s.next === "next" ? "starting now" : "after the song downloading now"}.</p>;
    return <p className="pg-mv-st dim small">{s.fixing ? "Waiting in Music to be fixed" : "Waiting to download"}{s.list.running ? "." : " (its Music list isn't downloading right now). Pick the video and press Retry to do it now."}</p>;
  }
  if (s.state === "failed") return <p className="pg-mv-st pg-mv-warn small"><AlertTriangle size={13} /> Didn't download: {s.error ?? "something went wrong"}</p>;
  const c = s.check;
  if (!c) return <p className="pg-mv-st dim small">Not checked by Shazam yet.</p>;
  if (c.state === "verified") return <p className="pg-mv-st pg-mv-good small">{c.by === "owner" ? <><ThumbsUp size={13} /> You said it's right.</> : <><ShieldCheck size={13} /> Shazam says it's the song.</>}</p>;
  if (c.state === "moved") return <p className="pg-mv-st dim small">Moved out of its folder by hand.</p>;
  if (c.state === "error") return <p className="pg-mv-st dim small">Shazam couldn't check it: {c.reason}</p>;
  return <p className="pg-mv-st pg-mv-warn small"><AlertTriangle size={13} /> {c.state === "unknown" ? "Shazam didn't know it." : "Needs a look:"} {c.state === "unknown" ? "" : c.reason}</p>;
}

/** "Not this one": the other videos, a link, or Music's choice, then Retry. */
function Picker({ s, rowId, onDone, onCancel }: { s: Song; rowId: string; onDone: (r: RowVideos) => void; onCancel: () => void }) {
  const { d } = useStore();
  const [list, setList] = useState<{ length: number | null; videos: Other[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pick, setPick] = useState(""); // a video id, "link" or "auto"
  const [link, setLink] = useState("");
  const [sending, setSending] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ length: number | null; videos: Other[] }>(`/os/api/pages/music/rows/${rowId}/others?track=${encodeURIComponent(s.track)}`)
      .then((r) => { if (live) setList(r); }).catch((e: any) => { if (live) setErr(e?.message ?? "Couldn't look on YouTube"); });
    return () => { live = false; };
  }, [rowId, s.track]);
  const ready = !!pick && (pick !== "link" || !!link.trim());
  const go = async () => {
    const url = pick === "link" ? link.trim() : pick === "auto" ? "" : list?.videos.find((x) => x.id === pick)?.url ?? "";
    setSending(true);
    try {
      const r = await post<RowVideos>(`/os/api/pages/music/rows/${rowId}/retry`, { track: s.track, ...(url ? { url } : {}) });
      toast(d, url ? "Getting that one" : "Music is finding another one");
      onDone(r);
    } catch (e: any) { toast(d, e?.message ?? "Couldn't download it again. Try again.", true); }
    finally { setSending(false); }
  };
  const name = `pg-mv-${s.track}`;
  return (
    <div className="pg-mv-pick">
      <p className="small">Pick the right one, then press <b>Download again</b>.{s.state === "done" ? " The MP3 you have now goes to Replaced songs, so nothing is lost." : ""}{list?.length ? ` The song is ${clock(list.length)} long.` : ""}</p>
      {!list && !err && <p className="dim small"><Loader2 size={13} className="spin" /> Looking on YouTube…</p>}
      {err && <p className="pg-mv-warn small"><AlertTriangle size={13} /> {err}</p>}
      {list && !list.videos.length && <p className="dim small">YouTube has nothing else for this song. Paste a link instead.</p>}
      <div className="pg-mv-list" role="radiogroup" aria-label="Videos">
        {list?.videos.map((o, i) => (
          <label key={o.id} className={`pg-mv-opt ${pick === o.id ? "on" : ""}`}>
            <input type="radio" name={name} checked={pick === o.id} onChange={() => setPick(o.id)} />
            <Thumb src={o.thumb} />
            <span className="pg-mv-text">
              <span className="pg-mv-title">{o.title}</span>
              <span className="pg-mv-meta">{[o.channel, clock(o.duration)].filter(Boolean).join(" · ")}</span>
              <span className="pg-mv-why">{[i === 0 && o.pick ? "Music's best guess" : "", ...o.why, o.tried ? "tried before" : ""].filter(Boolean).join(" · ")}</span>
            </span>
            <a className="pg-mv-watch small" href={o.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Watch it on YouTube first">Watch <ExternalLink size={11} /></a>
          </label>
        ))}
        <label className={`pg-mv-opt plain ${pick === "link" ? "on" : ""}`}>
          <input type="radio" name={name} checked={pick === "link"} onChange={() => setPick("link")} />
          <span className="pg-mv-text"><span className="pg-mv-title">Paste a link</span>
            <input className="input pg-mv-in" placeholder="https://www.youtube.com/watch?v=…" value={link} onFocus={() => setPick("link")} onChange={(e) => { setLink(e.target.value); setPick("link"); }}
              onKeyDown={(e) => { if (e.key === "Enter" && link.trim() && !sending) void go(); }} /></span>
        </label>
        <label className={`pg-mv-opt plain ${pick === "auto" ? "on" : ""}`}>
          <input type="radio" name={name} checked={pick === "auto"} onChange={() => setPick("auto")} />
          <span className="pg-mv-text"><span className="pg-mv-title">Let Music choose</span><span className="pg-mv-why">It tries the next best ones and keeps the one Shazam says is the song.</span></span>
        </label>
      </div>
      <div className="pg-mv-acts">
        <button type="button" className="btn primary sm" disabled={!ready || sending} onClick={() => void go()}>{sending ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />} Download again</button>
        <button type="button" className="btn ghost sm" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
