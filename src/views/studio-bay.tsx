// Studio → Edit Bay: watch a motion graphic straight from its code (no render), frame by frame; click or draw on a
// frame and say what's wrong; send every note to the writer, which makes the next version; check its fixes; render
// once, when it's right. The films are Studio → Motion's jobs (server/motion.ts). Our own build of the idea the owner
// saw in a video (2026-11-15).
//   The preview page runs sandboxed with no origin (server/preview.ts stage tickets): the only way in or out is
//   postMessage with motion-bay-bridge.js inside it. What comes back is plain data, checked here.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import {
  ArrowLeft, ArrowUpRight, Check, ChevronLeft, ChevronRight, Circle, Clapperboard, Download, FolderOpen, MessageSquarePlus,
  MousePointer2, Pause, Pencil, Play, Plus, Repeat, RotateCcw, Send, SkipBack, SkipForward, Square, SquareDashed, Trash2, X,
} from "lucide-react";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { del, motionFile, motionOver, patch, post, type MotionJob, type MotionMark, type MotionNote, type MotionRun, type MotionState } from "../lib/api";
import { ago, elapsed } from "../lib/format";
import { Button, Empty, EmptyLine, IconButton, Menu, Sec, ToolHead } from "../components/ui";
import { Drop, PopButton } from "./content/common";
import { confirmBox } from "../components/Dialog";
import "./studio-parts.css";
import { LogoLoader } from "../components/Logo";
import { HelperPick } from "../components/HelperPick";

type Tool = "note" | "pen" | "arrow" | "box" | "circle";
const TOOLS: { id: Tool; label: string; Icon: typeof Pencil; tip: string; key: string }[] = [
  { id: "note", label: "Note", Icon: MousePointer2, tip: "Click the frame where something's wrong, then say what (N)", key: "n" },
  { id: "pen", label: "Pen", Icon: Pencil, tip: "Draw around it freehand (P)", key: "p" },
  { id: "arrow", label: "Arrow", Icon: ArrowUpRight, tip: "Point at it (A)", key: "a" },
  { id: "box", label: "Box", Icon: SquareDashed, tip: "Box it (B)", key: "b" },
  { id: "circle", label: "Circle", Icon: Circle, tip: "Circle it (C)", key: "c" },
];
const COLORS = ["#FEB019", "#C7392B", "#F2F0EA", "#3FB6E8"];
const COLOR_NAME: Record<string, string> = { "#FEB019": "yellow", "#C7392B": "red", "#F2F0EA": "white", "#3FB6E8": "blue" };
const STATUS: Record<string, string> = {
  queued: "Waiting", preparing: "Getting ready", writing: "Writing", building: "Building the preview", ready: "Ready to review",
  rendering: "Rendering", saving: "Saving", done: "Rendered", failed: "Didn't work", canceled: "Canceled",
};
const NOTE_STATUS: Record<MotionNote["status"], string> = { open: "Open", sent: "Sent", fixed: "Check it", done: "Done" };
const HELPER: Record<string, string> = { claude: "Claude", codex: "Codex" };
const NO_WRITER = "Motion needs Codex or Claude signed in on this OS to write it (Settings → Sign-ins). A crew agent can't: the job is editing the composition's files.";
const clock = (f: number, fps: number) => { const s = f / fps; return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`; };
const dotOf = (r?: MotionRun) => (!r ? "" : r.status === "done" || r.status === "ready" ? "available" : r.status === "failed" ? "blocked" : r.status === "canceled" ? "offline" : "working");
const total = (j: MotionJob) => Math.round(j.seconds * j.fps);
const openCount = (j: MotionJob) => j.notes.filter((x) => x.status === "open").length;
// a version you can watch: built and still kept, or rendered
const watchable = (r: MotionRun) => (!!r.preview && (r.status === "ready" || r.status === "done" || r.status === "rendering" || r.status === "saving" || (r.status === "queued" && r.phase === "render"))) || (r.status === "done" && !!r.file);

// ── Side panel: the films ──────────────────────────────
export function BaySide() {
  const { s, d } = useStore();
  const { motion } = useData();
  const jobs = motion?.jobs ?? [];
  return (
    <>
      <div className="side-section"><span className="label">Films</span></div>
      <button className="row" title="Describe a new motion graphic in Motion" onClick={() => d({ type: "studioMotion", id: null })}>
        <Plus size={13} /> <span className="ellipsis">New motion graphic</span>
      </button>
      {jobs.slice(0, 30).map((j) => {
        const r = j.runs.at(-1), open = openCount(j);
        return (
          <button key={j.id} className={`row ${s.motionJob === j.id ? "selected" : ""}`} onClick={() => d({ type: "studioBay", id: j.id })}
            title={`${j.prompt}\n${j.seconds} seconds, version ${j.runs.length}.${r ? ` ${STATUS[r.status]}.` : ""}`}>
            <span className={`dot ${dotOf(r)}`} />
            <span className="ellipsis">{j.prompt}</span>
            {open > 0 && <span className="count bay-open-count" title={`${open} open note${open > 1 ? "s" : ""}`}>{open}</span>}
          </button>
        );
      })}
    </>
  );
}

export function BayMain() {
  const { s, d } = useStore();
  const { motion } = useData();
  const job = motion?.jobs.find((j) => j.id === s.motionJob) ?? null;
  if (job && motion) return <Bay key={job.id} job={job} m={motion} />;
  return (
    <div className="bay-pick">
      {motion?.jobs.length ? (
        <div className="motion-grid">
          {motion.jobs.map((j) => {
            const poster = [...j.runs].reverse().find((x) => x.posterFile), r = j.runs.at(-1), open = openCount(j);
            return (
              <button key={j.id} className="motion-card" title={j.prompt} onClick={() => d({ type: "studioBay", id: j.id })}>
                <div className="motion-thumb">
                  {poster ? <img src={motionFile(j.id, poster.posterFile!)} alt="" loading="lazy" /> : <Clapperboard size={18} />}
                  {open > 0 && <span className="chip solid kind">{open} note{open > 1 ? "s" : ""} open</span>}
                </div>
                <div className="motion-card-meta">
                  <div className="list-row-title ellipsis">{j.prompt}</div>
                  <div className="list-row-meta" title={`Version ${j.runs.length}`}>{r ? `${STATUS[r.status]} · ` : ""}{ago(j.createdAt)}</div>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <Empty title="Nothing in the Edit Bay yet" action={<Button kind="primary" icon={<Plus size={13} />} onClick={() => d({ type: "studioMotion", id: null })}>New motion graphic</Button>}>
          Each motion graphic opens here. Watch it, leave notes on the frames, and render it once it's right.
        </Empty>
      )}
      {!!motion?.jobs.length && <div className="bay-pick-foot side-twin"><Button icon={<Plus size={13} />} onClick={() => d({ type: "studioMotion", id: null })}>New motion graphic</Button></div>}
    </div>
  );
}

// ── The player: the live page (preview) or, for an older rendered version, its MP4 ──
type Player = {
  frame: number; playing: boolean; ready: boolean; settled: boolean; error: string | null; scenes: { name: string; from: number; to: number }[];
  seek: (f: number) => void; play: () => void; pause: () => void; loop: (on: boolean) => void;
};

function useLivePlayer(url: string | null, frames: number, frameRef: React.RefObject<HTMLIFrameElement | null>, start: number): Player {
  const [frame, setFrame] = useState(start), [playing, setPlaying] = useState(false), [ready, setReady] = useState(false);
  const [settled, setSettled] = useState(false), [error, setError] = useState<string | null>(null), [scenes, setScenes] = useState<Player["scenes"]>([]);
  const page = () => frameRef.current?.contentWindow?.frames?.[0] ?? null; // the sandboxed page inside the scriptless frame
  const tell = (m: object) => { try { page()?.postMessage({ bwosBay: 1, ...m }, "*"); } catch {} };
  useEffect(() => {
    setReady(false); setPlaying(false); setSettled(false); setError(null);
    const on = (e: MessageEvent) => {
      const p = page();
      if (!p || e.source !== p) return;
      const m = e.data;
      if (!m || m.bwosBay !== 1 || typeof m.type !== "string") return;
      const f = (v: unknown) => Math.max(0, Math.min(frames - 1, Math.round(Number(v) || 0)));
      if (m.type === "ready") {
        setReady(true);
        setScenes(Array.isArray(m.scenes) ? m.scenes.slice(0, 200).map((x: any) => ({ name: String(x?.name ?? "").slice(0, 60), from: f(x?.from), to: f(x?.to) })) : []);
      } else if (m.type === "frame") { setFrame(f(m.frame)); setPlaying(!!m.playing); setSettled(false); }
      else if (m.type === "settled") { setFrame(f(m.frame)); setSettled(true); }
      else if (m.type === "error") setError(String(m.message ?? "error").slice(0, 2000));
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [url, frames]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    frame, playing, ready, settled, error, scenes,
    seek: (f) => { const x = Math.max(0, Math.min(frames - 1, Math.round(f))); setFrame(x); setPlaying(false); setSettled(false); tell({ type: "seek", frame: x }); },
    play: () => tell({ type: "play" }), pause: () => tell({ type: "pause" }), loop: (on) => tell({ type: "loop", on }),
  };
}

// src: a new MP4 (another version) starts over: not ready, at the frame it was opened at (Codex review round 3)
function useVideoPlayer(video: React.RefObject<HTMLVideoElement | null>, fps: number, frames: number, start: number, src: string | null): Player {
  const [frame, setFrame] = useState(start), [playing, setPlaying] = useState(false), [ready, setReady] = useState(false);
  useEffect(() => {
    const v = video.current;
    setReady(false); setPlaying(false); setFrame(start);
    if (!src || !v) return;
    let raf = 0;
    const read = () => setFrame(Math.max(0, Math.min(frames - 1, Math.floor(v.currentTime * fps + 1e-3))));
    const loop = () => { read(); raf = requestAnimationFrame(loop); };
    const onPlay = () => { setPlaying(true); raf = requestAnimationFrame(loop); };
    const onPause = () => { setPlaying(false); cancelAnimationFrame(raf); read(); };
    const onReady = () => { setReady(true); v.currentTime = (start + 0.5) / fps; };
    v.addEventListener("play", onPlay); v.addEventListener("pause", onPause); v.addEventListener("seeked", read); v.addEventListener("loadedmetadata", onReady);
    if (v.readyState >= 1) onReady();
    return () => { cancelAnimationFrame(raf); v.removeEventListener("play", onPlay); v.removeEventListener("pause", onPause); v.removeEventListener("seeked", read); v.removeEventListener("loadedmetadata", onReady); };
  }, [src, fps, frames]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    frame, playing, ready, settled: ready && !playing, error: null, scenes: [],
    seek: (f) => { const v = video.current; if (!v) return; v.pause(); const x = Math.max(0, Math.min(frames - 1, Math.round(f))); setFrame(x); v.currentTime = (x + 0.5) / fps; },
    play: () => { const v = video.current; if (v) { if (v.currentTime >= v.duration - 1 / fps) v.currentTime = 0; void v.play(); } },
    pause: () => video.current?.pause(), loop: (x) => { if (video.current) video.current.loop = x; },
  };
}

// ── The Edit Bay for one film ─────────────────────────
function Bay({ job, m }: { job: MotionJob; m: MotionState }) {
  const { s, d } = useStore();
  const { reloadMotion } = useData();
  const last = job.runs.at(-1)!;
  const working = !motionOver(last);
  const latestWatch = [...job.runs].reverse().find(watchable);
  const [pick, setPick] = useState<number | null>(null);
  // a version that just became ready shows itself (not while a note is being written: it stays on its own version)
  const readyCount = job.runs.filter(watchable).length;
  const writing = useRef(false);
  useEffect(() => { if (!writing.current) setPick(null); }, [readyCount]);
  // a note being written belongs to the version it was drawn on (n): that version stays on screen until it's saved or
  // dropped, whatever becomes ready meanwhile (Codex review round 3)
  const [draft, setDraft] = useState<Draft | null>(null);
  writing.current = !!draft;
  const r = job.runs.find((x) => x.n === (draft?.n ?? pick)) ?? latestWatch ?? last;
  const frames = total(job);
  const live = !!r.preview && !s.demo; // the page plays; else the MP4, if it was rendered
  const mp4 = !live && r.status === "done" && r.file ? motionFile(job.id, r.file) : null;

  // the stage ticket for this version's page (server/preview.ts)
  const [url, setUrl] = useState<string | null>(null), [urlError, setUrlError] = useState<string | null>(null);
  const startFrame = useRef(0);
  useEffect(() => {
    setUrl(null); setUrlError(null);
    if (!live || !watchable(r)) return;
    let gone = false;
    post<{ url: string }>(`/os/api/studio/motion/${job.id}/stage`, { n: r.n, frame: startFrame.current })
      .then((x) => { if (!gone) setUrl(x.url); }, (e) => { if (!gone) setUrlError(e.message); });
    return () => { gone = true; };
  }, [job.id, r.n, r.preview, live]); // eslint-disable-line react-hooks/exhaustive-deps

  const frameEl = useRef<HTMLIFrameElement>(null), videoEl = useRef<HTMLVideoElement>(null);
  const livePlayer = useLivePlayer(url, frames, frameEl, startFrame.current);
  const videoPlayer = useVideoPlayer(videoEl, job.fps, frames, startFrame.current, mp4);
  const p = mp4 ? videoPlayer : livePlayer;
  useEffect(() => { startFrame.current = p.frame; }, [p.frame]);
  const [loop, setLoop] = useState(true);
  useEffect(() => { if (p.ready) p.loop(loop); }, [p.ready, loop]); // eslint-disable-line react-hooks/exhaustive-deps

  // drawing and the note being written
  const [tool, setTool] = useState<Tool>("note"), [color, setColor] = useState(COLORS[0]);
  const [text, setText] = useState(""), [busy, setBusy] = useState(false);
  const [range, setRange] = useState<{ from: number | null; to: number | null }>({ from: null, to: null });
  const [focus, setFocus] = useState<string | null>(null); // a note picked in the rail: its marks show on the stage
  const [touring, setTouring] = useState<string | null>(null); // Check fixes: the note being checked
  const focused = job.notes.find((x) => x.id === (touring ?? focus)) ?? null;

  const save = async () => {
    if (!draft || !text.trim() || busy) return;
    setBusy(true);
    const span = range.from !== null && range.to !== null && range.to > range.from ? range : null;
    try {
      await post(`/os/api/studio/motion/${job.id}/notes`, { n: draft.n, frame: span ? span.from : draft.frame, to: span ? span.to : null, text, marks: draft.marks });
      setDraft(null); setText(""); setRange({ from: null, to: null });
      reloadMotion();
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  // pictures are drawn in the background: look again until they're in
  const drawing = job.notes.some((x) => !x.picture && !x.pictureError && x.status !== "done");
  useEffect(() => { if (!drawing) return; const t = setInterval(reloadMotion, 1500); return () => clearInterval(t); }, [drawing, reloadMotion]);

  // keys: space, arrows, home/end, tools, [ ] for a stretch, esc
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (!root.current || !t || !root.current.contains(t) && t !== document.body) return;
      if (t.closest("input, textarea, select, [contenteditable]")) { if (e.key === "Escape") { setDraft(null); (t as HTMLElement).blur(); } return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const step = e.shiftKey ? job.fps : 1;
      if (e.key === " ") { e.preventDefault(); p.playing ? p.pause() : p.play(); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); p.seek(p.frame - step); }
      else if (e.key === "ArrowRight") { e.preventDefault(); p.seek(p.frame + step); }
      else if (e.key === "Home") { e.preventDefault(); p.seek(0); }
      else if (e.key === "End") { e.preventDefault(); p.seek(frames - 1); }
      else if (e.key === "[") setRange((x) => ({ ...x, from: p.frame }));
      else if (e.key === "]") setRange((x) => ({ ...x, to: p.frame }));
      else if (e.key === "Escape") { setDraft(null); setFocus(null); setTouring(null); }
      else { const tl = TOOLS.find((x) => x.key === e.key.toLowerCase()); if (tl) setTool(tl.id); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p, frames, job.fps]);

  const openNotes = job.notes.filter((x) => x.status === "open");
  const toCheck = job.notes.filter((x) => x.status === "fixed");
  // a version is picked and played from a frame: set where its page starts before it changes, or the new page would
  // open where the old one was (Codex review, 2026-11-15)
  const show = (n: number, frame: number) => {
    if (n === r.n) return p.seek(frame);
    startFrame.current = frame;
    setPick(n);
  };
  const goNote = (x: MotionNote) => { setFocus(x.id); setDraft(null); show(!touring && job.runs.find((y) => y.n === x.n && watchable(y)) ? x.n : r.n, x.frame); };

  // Check fixes: one fixed note at a time, on the newest version, beside the picture from when it was left
  const tour = (id: string | null) => {
    setTouring(id);
    if (!id) return;
    const x = job.notes.find((y) => y.id === id);
    if (!x) return;
    setDraft(null);
    show(latestWatch?.n ?? r.n, x.frame);
  };
  const verdict = async (x: MotionNote, status: "done" | "open") => {
    try {
      await patch(`/os/api/studio/motion/${job.id}/notes/${x.id}`, { status });
      reloadMotion();
      const next = toCheck.filter((y) => y.id !== x.id)[0];
      tour(next?.id ?? null);
      if (!next) toast(d, "That's every fix checked");
    } catch (e: any) { toast(d, e.message, true); }
  };

  const openLibrary = () => { d({ type: "libraryFolder", folder: job.saveTo }); d({ type: "view", view: "library" }); };
  // where it renders: this OS, or a computer connected in Settings → Sign-ins that has its render kit (Remotion only for
  // now). The pick is remembered in this browser; one that can't take it right now falls back to this OS.
  const computers = job.engine === "remotion" ? (m.workers ?? []) : [];
  const [renderOn, setRenderOn] = useState(() => { try { return localStorage.getItem("bwos.renderOn") ?? "here"; } catch { return "here"; } });
  const onPick = computers.find((w) => w.id === renderOn && w.ready);
  const pickOn = (v: string) => { setRenderOn(v); try { localStorage.setItem("bwos.renderOn", v); } catch {} };
  const render = async () => {
    try {
      await post(`/os/api/studio/motion/${job.id}/render`, { n: r.n, on: onPick?.id ?? "here" });
      reloadMotion();
      toast(d, onPick ? `Rendering on ${onPick.label}. It lands in the Library.` : "Rendering. It lands in the Library.");
    } catch (e: any) { toast(d, e.message, true); }
  };
  const cancel = async () => { try { await post(`/os/api/studio/motion/${job.id}/cancel`); reloadMotion(); toast(d, "Canceled"); } catch (e: any) { toast(d, e.message, true); } };
  const shownRunning = !watchable(r) && !motionOver(r);

  return (
    <div className="bay" ref={root} tabIndex={-1}>
      <ToolHead className="bay-top" title={<span title={job.prompt}>{job.prompt}</span>}
        lead={<IconButton label="All films" icon={<ArrowLeft size={14} />} onClick={() => d({ type: "studioBay", id: null })} />}>
        <select className="select bay-ver" aria-label="Version" value={r.n} onChange={(e) => { setDraft(null); show(Number(e.target.value), p.frame); }}
          title={live ? "Played from its code: nothing is rendered until you press Render" : mp4 ? "Its live preview isn't kept any more, so the rendered video plays" : undefined}>
          {[...job.runs].reverse().map((x) => <option key={x.n} value={x.n}>Version {x.n} · {STATUS[x.status]}</option>)}
        </select>
        {r.status === "rendering" || r.status === "saving" || (r.status === "queued" && r.phase === "render")
          ? <span className="bay-progress num" title={r.activity ?? ""}>{STATUS[r.status]}{r.on && r.onLabel ? ` on ${r.onLabel}` : ""}{r.progress !== null ? ` · ${r.progress}%` : ""} <i style={{ width: `${r.progress ?? 0}%` }} /></span>
          : r.status === "ready" ? <Button kind="primary" icon={<Clapperboard size={13} />} disabled={working} onClick={render} title={working ? "Wait for the version being made (or cancel it)" : "Makes the video and puts it in the Library"}>{onPick ? `Render on ${onPick.label}` : "Render to the Library"}</Button> : null}
        {(r.status === "rendering" || (r.status === "queued" && r.phase === "render")) && <Button icon={<Square size={12} />} onClick={cancel} title="Stops the render. The version stays ready.">Stop</Button>}
        {(r.video || r.file || (r.status === "ready" && computers.length > 0)) && <Menu label="More" align="end" items={[
          ...(r.file ? [{ label: "Download the video", icon: <Download size={13} />, onClick: () => { const a = document.createElement("a"); a.href = motionFile(job.id, r.file!); a.download = `motion-${job.id}-v${r.n}.mp4`; a.click(); } }] : []),
          ...(r.video ? [{ label: "Open in the Library", icon: <FolderOpen size={13} />, onClick: openLibrary }] : []),
          ...(r.status === "ready" && computers.length > 0 ? [
            { label: "Render on this OS", on: !onPick, onClick: () => pickOn("here") },
            ...computers.map((w) => ({ label: `Render on ${w.label}`, on: onPick?.id === w.id, disabled: !w.ready, note: w.ready ? undefined : w.why ?? (!w.online ? "Away" : w.busy ? "Busy" : "Getting ready"), onClick: () => pickOn(w.id) })),
          ] : []),
        ]} />}
      </ToolHead>
      {r.renderError && r.status === "ready" && <div className="bay-banner alert">The render didn't finish: {r.renderError.split("\n")[0].slice(0, 300)}</div>}

      <div className="bay-body">
        <div className="bay-tools" role="toolbar" aria-label="Drawing tools">
          {TOOLS.map(({ id, label, Icon, tip }) => (
            <button key={id} type="button" className={`bay-tool ${tool === id ? "on" : ""}`} onClick={() => setTool(id)} title={tip} aria-label={label} aria-pressed={tool === id}><Icon size={16} /></button>
          ))}
          {tool !== "note" && <div className="bay-swatches" title="Colour of what you draw">
            {COLORS.map((c) => <button key={c} type="button" className={`bay-swatch ${color === c ? "on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} aria-label={`Draw in ${COLOR_NAME[c]}`} aria-pressed={color === c} />)}
          </div>}
        </div>

        <div className="bay-center">
          <Stage job={job} r={r} url={url} urlError={urlError} mp4={mp4} p={p} frameEl={frameEl} videoEl={videoEl} working={shownRunning}
            tool={tool} color={color} draft={draft} setDraft={(x) => { setDraft(x ? { ...x, n: draft?.n ?? r.n } : null); setFocus(null); }} focus={focused} demo={s.demo} />
          {draft && (
            <div className="bay-compose">
              <span className="label num">{range.from !== null && range.to !== null && range.to > range.from ? `${clock(range.from, job.fps)} to ${clock(range.to, job.fps)}` : clock(draft.frame, job.fps)}</span>
              <input className="input" aria-label="The note" autoFocus value={text} maxLength={1000} placeholder="What's wrong here?" onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} />
              {draft.marks.length > 0 && <IconButton label="Take the last mark off" icon={<RotateCcw size={11} />} onClick={() => setDraft({ ...draft, marks: draft.marks.slice(0, -1) })} />}
              <Button kind="primary" size="sm" icon={<MessageSquarePlus size={12} />} disabled={!text.trim() || busy} onClick={save}>Add note</Button>
              <IconButton label="Drop this note" title="Drop this note (Esc)" icon={<X size={13} />} onClick={() => setDraft(null)} />
            </div>
          )}
          <Transport job={job} p={p} loop={loop} setLoop={setLoop} range={range} setRange={setRange}
            onNote={() => { setTool("note"); setDraft({ n: r.n, frame: p.frame, marks: [], at: [0.5, 0.5] }); }} disabled={!p.ready} />
          <Timeline job={job} r={r} p={p} range={range} scenes={p.scenes} onNote={goNote} focus={focused?.id ?? null} />
        </div>

        <aside className="bay-rail">
          {touring ? <Tour job={job} id={touring} onVerdict={verdict} onClose={() => setTouring(null)} onGo={tour} list={toCheck} /> : <>
            <Sec label="Notes" right={toCheck.length > 0 && <Button size="sm" icon={<Check size={12} />} onClick={() => tour(toCheck[0].id)} title="Go through what came back as fixed, one at a time">Check fixes · {toCheck.length}</Button>} />
            <div className="bay-notes">
              {job.notes.length === 0 && <EmptyLine>Pause, then click or draw on the frame to leave a note.</EmptyLine>}
              {[...job.notes].sort((a, b) => order(a) - order(b) || a.frame - b.frame).map((x) => (
                <NoteCard key={x.id} job={job} x={x} on={focus === x.id} onGo={() => goNote(x)} />
              ))}
            </div>
            <SendNotes job={job} m={m} last={last} working={working} open={openNotes.length} drawing={openNotes.some((x) => !x.picture && !x.pictureError)} />
          </>}
        </aside>
      </div>
    </div>
  );
}
const order = (x: MotionNote) => ({ open: 0, fixed: 1, sent: 2, done: 3 })[x.status];
type Draft = { n: number; frame: number; marks: MotionMark[]; at: [number, number] };

// ── The stage: the page (or MP4) scaled to fit, the marks over it, and drawing ──
function Stage({ job, r, url, urlError, mp4, p, frameEl, videoEl, working, tool, color, draft, setDraft, focus, demo }: {
  job: MotionJob; r: MotionRun; url: string | null; urlError: string | null; mp4: string | null; p: Player;
  frameEl: React.RefObject<HTMLIFrameElement | null>; videoEl: React.RefObject<HTMLVideoElement | null>; working: boolean;
  tool: Tool; color: string; draft: Draft | null;
  setDraft: (d: Omit<Draft, "n"> | null) => void; focus: MotionNote | null; demo: boolean;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.4);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const fit = () => { const b = el.getBoundingClientRect(); setScale(Math.max(0.05, Math.min((b.width - 16) / job.width, (b.height - 16) / job.height))); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [job.width, job.height]);
  const w = Math.round(job.width * scale), h = Math.round(job.height * scale);

  // drawing: points are 0–1 of the frame
  const [live, setLive] = useState<MotionMark | null>(null);
  const at = (e: RPointerEvent) => { const b = (e.currentTarget as HTMLElement).getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)), Math.max(0, Math.min(1, (e.clientY - b.top) / b.height))] as [number, number]; };
  const canDraw = p.ready && !working && (!!url || !!mp4);
  const down = (e: RPointerEvent) => {
    if (!canDraw || e.button !== 0) return;
    if (p.playing) p.pause();
    const [x, y] = at(e);
    if (tool === "note") { setDraft({ frame: p.frame, marks: [...(draft?.marks ?? [])], at: [x, y] }); return; }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setLive({ kind: tool, pts: [x, y, x, y], color });
  };
  const move = (e: RPointerEvent) => {
    if (!live) return;
    const [x, y] = at(e);
    setLive(live.kind === "pen" ? (live.pts.length < 798 ? { ...live, pts: [...live.pts, x, y] } : live) : { ...live, pts: [live.pts[0], live.pts[1], x, y] });
  };
  const up = (e: RPointerEvent) => {
    if (!live) return;
    const [x, y] = at(e);
    const tiny = Math.abs(live.pts[0] - x) < 0.006 && Math.abs(live.pts[1] - y) < 0.006 && live.kind !== "pen";
    const mark: MotionMark = tiny ? { kind: "pin", pts: [x, y], color: live.color } : live.kind === "pen" ? live : { ...live, pts: [live.pts[0], live.pts[1], x, y] };
    setLive(null);
    setDraft({ frame: draft?.frame ?? p.frame, marks: [...(draft?.marks ?? []), mark].slice(-24), at: [x, y] });
  };
  const shown = [...(draft?.marks ?? []), ...(live ? [live] : []), ...(!draft && focus && focus.frame === p.frame ? focus.marks : [])];

  return (
    <div className="bay-stage" ref={area}>
      <div className="bay-frame" style={{ width: w, height: h }}>
        {working ? <Working r={r} /> : demo ? (
          <div className="bay-demo">{r.posterFile && <img src={motionFile(job.id, r.posterFile)} alt="" />}<span className="chip solid">Off in demo mode</span></div>
        ) : mp4 ? (
          <video ref={videoEl} src={mp4} className="bay-video" playsInline muted preload="auto" />
        ) : url ? (
          <iframe ref={frameEl} src={url} title={`Version ${r.n}, playing`} className="bay-iframe" style={{ width: job.width, height: job.height, transform: `scale(${scale})` }} />
        ) : urlError ? (
          <div className="bay-gone muted">{urlError}</div>
        ) : r.status === "failed" || r.status === "canceled" ? (
          <div className="motion-failed failed bay-gone"><b className={r.status === "failed" ? "alert-text" : ""}>{STATUS[r.status]}</b>{r.error && <pre className="motion-error">{r.error}</pre>}</div>
        ) : <div className="bay-gone"><LogoLoader size={36} title="Opening" /></div>}
        {!working && (url || mp4) && !p.ready && <div className="bay-wait"><LogoLoader size={32} title="Starting the preview" /><span className="label">Starting the preview</span></div>}
        {p.error && <div className="bay-error" title={p.error}><b>The preview hit an error.</b> {p.error.split("\n")[0].slice(0, 200)}</div>}
        <svg className={`bay-draw ${canDraw ? `tool-${tool}` : "off"}`} viewBox="0 0 1 1" preserveAspectRatio="none"
          onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setLive(null)} data-ctx="">
          {shown.map((mk, i) => <MarkShape key={i} m={mk} />)}
          {draft && <circle cx={draft.at[0]} cy={draft.at[1]} r={0.006} className="bay-at" />}
        </svg>
      </div>
    </div>
  );
}

function MarkShape({ m }: { m: MotionMark }) {
  const p = m.pts, st = { stroke: m.color, fill: "none", strokeWidth: 3, vectorEffect: "non-scaling-stroke" as const, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (m.kind === "pin") return <circle cx={p[0]} cy={p[1]} r={0.012} fill={m.color} stroke="#15181C" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />;
  if (m.kind === "box") return <rect x={Math.min(p[0], p[2])} y={Math.min(p[1], p[3])} width={Math.abs(p[2] - p[0])} height={Math.abs(p[3] - p[1])} {...st} />;
  if (m.kind === "circle") return <ellipse cx={(p[0] + p[2]) / 2} cy={(p[1] + p[3]) / 2} rx={Math.abs(p[2] - p[0]) / 2} ry={Math.abs(p[3] - p[1]) / 2} {...st} />;
  if (m.kind === "arrow") {
    // the head in screen terms: the svg is stretched, so it's drawn as two short lines at ±25° of the shaft
    const a = Math.atan2(p[3] - p[1], p[2] - p[0]), h = 0.025;
    const wing = (dd: number) => `${p[2] - h * Math.cos(a + dd)},${p[3] - h * Math.sin(a + dd)}`;
    return <path d={`M${p[0]},${p[1]} L${p[2]},${p[3]} M${wing(0.45)} L${p[2]},${p[3]} L${wing(-0.45)}`} {...st} />;
  }
  const pts: string[] = [];
  for (let i = 0; i < p.length; i += 2) pts.push(`${p[i]},${p[i + 1]}`);
  return <polyline points={pts.join(" ")} {...st} />;
}

function Working({ r }: { r: MotionRun }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return (
    <div className="motion-working bay-working">
      <LogoLoader size={44} title={STATUS[r.status]} />
      <div className="label" title={r.model ?? undefined}>{r.status === "writing" ? `${HELPER[r.via] ?? r.via} is writing version ${r.n}` : STATUS[r.status]}</div>
      <div className="num bay-work-time" role="timer">{elapsed(r.startedAt ?? r.queuedAt)}</div>
      {r.progress !== null && <div className="motion-bar" title={`${r.progress}%`}><i style={{ width: `${Math.min(100, r.progress)}%` }} /></div>}
      <div className="muted motion-activity">{r.activity ?? (r.status === "queued" ? "Waiting for the one ahead of it" : "")}</div>
      <div className="stripe" />
    </div>
  );
}

// ── Transport ──────────────────────────────────────────
function Transport({ job, p, loop, setLoop, range, setRange, onNote, disabled }: {
  job: MotionJob; p: Player; loop: boolean; setLoop: (b: boolean) => void; range: { from: number | null; to: number | null };
  setRange: (r: { from: number | null; to: number | null }) => void; onNote: () => void; disabled: boolean;
}) {
  const frames = total(job);
  const now = useRef({ frame: p.frame, range }); // (a playing preview moves on while the Stretch menu is open: read it at the pick)
  now.current = { frame: p.frame, range };
  return (
    <div className="bay-transport">
      <IconButton label="To the start" title="To the start (Home)" icon={<SkipBack size={14} />} disabled={disabled} onClick={() => p.seek(0)} />
      <IconButton label="One frame back" title="One frame back (←; Shift+← one second)" icon={<ChevronLeft size={15} />} disabled={disabled} onClick={() => p.seek(p.frame - 1)} />
      <IconButton className="bay-play" label={p.playing ? "Pause" : "Play"} title={p.playing ? "Pause (Space)" : "Play (Space)"} icon={p.playing ? <Pause size={15} /> : <Play size={15} />} disabled={disabled} onClick={() => (p.playing ? p.pause() : p.play())} />
      <IconButton label="One frame on" title="One frame on (→; Shift+→ one second)" icon={<ChevronRight size={15} />} disabled={disabled} onClick={() => p.seek(p.frame + 1)} />
      <IconButton label="To the end" title="To the end (End)" icon={<SkipForward size={14} />} disabled={disabled} onClick={() => p.seek(frames - 1)} />
      <IconButton label="Loop" title={loop ? "Looping" : "Loop"} pressed={loop} icon={<Repeat size={13} />} onClick={() => setLoop(!loop)} />
      <span className="bay-time num" title={`Frame ${p.frame} of ${frames - 1}`}>{clock(p.frame, job.fps)}</span>
      <span className="grow" />
      <Menu label="A stretch: the next note covers all of it" kind="ghost" disabled={disabled} pressed={range.from !== null || range.to !== null} align="end"
        text={range.from !== null && range.to !== null ? <span className="num">{clock(range.from, job.fps)} to {clock(range.to, job.fps)}</span> : range.from !== null ? <span className="num">From {clock(range.from, job.fps)}</span> : range.to !== null ? <span className="num">To {clock(range.to, job.fps)}</span> : <Drop>Stretch</Drop>}
        items={[
          { label: "Start it here", hint: "[", onClick: () => setRange({ ...now.current.range, from: now.current.frame }) },
          { label: "End it here", hint: "]", onClick: () => setRange({ ...now.current.range, to: now.current.frame }) },
          { label: "Clear it", disabled: range.from === null && range.to === null, onClick: () => setRange({ from: null, to: null }) },
        ]} />
      <Button icon={<MessageSquarePlus size={13} />} disabled={disabled} onClick={onNote} title="A note on this frame (or the stretch), without marking a spot">Note</Button>
    </div>
  );
}

// ── Timeline: time, scenes (HyperFrames), notes, the stretch, the playhead ──
function Timeline({ job, r, p, range, scenes, onNote, focus }: {
  job: MotionJob; r: MotionRun; p: Player; range: { from: number | null; to: number | null }; scenes: Player["scenes"]; onNote: (x: MotionNote) => void; focus: string | null;
}) {
  const frames = total(job), pct = (f: number) => `${(Math.max(0, Math.min(frames, f)) / Math.max(1, frames - 1)) * 100}%`;
  const bar = useRef<HTMLDivElement>(null), dragging = useRef(false);
  const scrub = (e: { clientX: number }) => { const b = bar.current?.getBoundingClientRect(); if (!b) return; p.seek(((e.clientX - b.left) / b.width) * (frames - 1)); };
  const ticks = useMemo(() => {
    const step = job.seconds > 40 ? 10 : job.seconds > 12 ? 5 : 1, out: number[] = [];
    for (let s = 0; s <= job.seconds; s += step) out.push(s);
    return out;
  }, [job.seconds]);
  const lanes = [{ id: "notes", label: "Notes" }, ...(scenes.length ? [{ id: "scenes", label: "Scenes" }] : [])];
  return (
    <div className="bay-timeline">
      <div className="bay-lane-names">
        <span className="label">Time</span>
        {lanes.map((l) => <span key={l.id} className="label">{l.label}</span>)}
      </div>
      <div className="bay-lanes" ref={bar}
        onPointerDown={(e) => { if (!p.ready || (e.target as HTMLElement).closest(".bay-mark")) return; dragging.current = true; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); scrub(e); }}
        onPointerMove={(e) => { if (dragging.current) scrub(e); }} onPointerUp={() => { dragging.current = false; }}>
        <div className="bay-ruler">{ticks.map((t) => <span key={t} style={{ left: pct(t * job.fps) }}>{t}s</span>)}</div>
        <div className="bay-lane">
          {job.notes.map((x) => (
            <button key={x.id} className={`bay-mark ${x.status} ${x.n === r.n ? "" : "other"} ${focus === x.id ? "on" : ""}`} style={{ left: pct(x.frame), width: x.to !== null ? `calc(${pct(x.to)} - ${pct(x.frame)})` : undefined }}
              onClick={() => onNote(x)} title={`${clock(x.frame, job.fps)}, ${NOTE_STATUS[x.status].toLowerCase()}\n${x.text}`} />
          ))}
        </div>
        {scenes.length > 0 && <div className="bay-lane">{scenes.map((sc, i) => <span key={i} className="bay-scene" style={{ left: pct(sc.from), width: `calc(${pct(sc.to)} - ${pct(sc.from)})` }} title={sc.name}>{sc.name}</span>)}</div>}
        {range.from !== null && <div className="bay-range" style={{ left: pct(range.from), width: range.to !== null && range.to > range.from ? `calc(${pct(range.to)} - ${pct(range.from)})` : 2 }} />}
        <div className="bay-head" style={{ left: pct(p.frame) }} />
      </div>
    </div>
  );
}

// ── A note in the rail ─────────────────────────────────
function NoteCard({ job, x, on, onGo }: { job: MotionJob; x: MotionNote; on: boolean; onGo: () => void }) {
  const { d } = useStore();
  const { reloadMotion } = useData();
  const [edit, setEdit] = useState<string | null>(null);
  const sent = job.runs.some((r) => r.notes.includes(x.id)) || x.again > 0;
  const saveText = async () => {
    if (edit === null || !edit.trim()) return;
    try { await patch(`/os/api/studio/motion/${job.id}/notes/${x.id}`, { text: edit }); setEdit(null); reloadMotion(); } catch (e: any) { toast(d, e.message, true); }
  };
  const remove = async () => {
    if (!await confirmBox({ title: "Remove this note?", body: `“${x.text.slice(0, 120)}” at ${clock(x.frame, job.fps)}.`, yes: "Remove", danger: true })) return;
    try { await del(`/os/api/studio/motion/${job.id}/notes/${x.id}`); reloadMotion(); } catch (e: any) { toast(d, e.message, true); }
  };
  const retry = async () => { try { await patch(`/os/api/studio/motion/${job.id}/notes/${x.id}`, { redraw: true }); reloadMotion(); } catch (e: any) { toast(d, e.message, true); } };
  return (
    <div className={`bay-note row-hover ${x.status} ${on ? "on" : ""}`} onClick={onGo} role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) onGo(); }}>
      <div className="bay-note-head">
        <span className="num bay-note-time" title={`Left on version ${x.n}, frame ${x.frame}`}>{clock(x.frame, job.fps)}{x.to !== null ? ` to ${clock(x.to, job.fps)}` : ""}</span>
        <span className="grow" />
        {x.status === "open" && edit === null && <span className="row-acts" onClick={(e) => e.stopPropagation()}><Menu label="More" align="end" items={[
          { label: "Edit", icon: <Pencil size={13} />, onClick: () => setEdit(x.text) },
          ...(!sent ? [{ label: "Remove", icon: <Trash2 size={13} />, danger: true, onClick: remove }] : []),
        ]} /></span>}
        {x.status !== "open" && <span className={`need-state ${x.status === "fixed" ? "signal" : ""}`} title={x.status === "sent" && x.sentIn ? `Goes into version ${x.sentIn}` : undefined}>{NOTE_STATUS[x.status]}</span>}
      </div>
      {edit !== null ? (
        <div className="bay-note-edit" onClick={(e) => e.stopPropagation()}>
          <textarea className="textarea" rows={2} aria-label="The note" autoFocus value={edit} maxLength={1000} onChange={(e) => setEdit(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void saveText(); } if (e.key === "Escape") setEdit(null); }} />
          <div className="bay-note-acts"><Button kind="ghost" size="sm" onClick={() => setEdit(null)}>Cancel</Button><Button kind="primary" size="sm" onClick={saveText}>Save</Button></div>
        </div>
      ) : <div className="bay-note-text">{x.text}</div>}
      {x.picture ? <img className="bay-note-pic" src={motionFile(job.id, x.picture)} alt={`The frame at ${clock(x.frame, job.fps)} with what was marked`} loading="lazy" />
        : x.pictureError ? (
          <div className="bay-note-pic-err muted" title={x.pictureError}>
            <span className="ellipsis">No picture: {x.pictureError.split("\n")[0].slice(0, 120)}</span>
            <Button kind="ghost" size="sm" onClick={(e) => { e.stopPropagation(); void retry(); }} title="Draw this note's picture again">Try again</Button>
          </div>
        )
        : x.status !== "done" ? <div className="bay-note-pic-wait muted"><LogoLoader size={16} title="Drawing the picture" /> Drawing the picture…</div> : null}
      {x.reply && <div className="bay-note-reply">{x.reply}</div>}
      {x.again > 0 && <div className="dim bay-note-again">Sent back {x.again === 1 ? "once" : `${x.again} times`}</div>}
    </div>
  );
}

// ── Check fixes: the note, the picture from then, the new version live beside it ──
function Tour({ job, id, list, onVerdict, onClose, onGo }: { job: MotionJob; id: string; list: MotionNote[]; onVerdict: (x: MotionNote, s: "done" | "open") => void; onClose: () => void; onGo: (id: string | null) => void }) {
  const x = job.notes.find((y) => y.id === id);
  if (!x) return null;
  const i = list.findIndex((y) => y.id === id);
  return (
    <div className="bay-tour">
      <Sec label={`Check Fixes · ${i + 1} of ${list.length}`} right={<IconButton label="Back to the notes" title="Back to the notes (Esc)" icon={<X size={13} />} onClick={onClose} />} />
      <div className="bay-tour-body">
        <div className="num bay-note-time" title={`Frame ${x.frame}`}>{clock(x.frame, job.fps)}</div>
        <div className="bay-note-text">{x.text}</div>
        {x.picture && <><span className="label">Before</span><img className="bay-note-pic" src={motionFile(job.id, x.picture)} alt="The frame when the note was left" /></>}
        <span className="label">What they said</span>
        <div className="bay-note-reply">{x.reply ?? "Nothing about this one, so check it yourself."}</div>
      </div>
      <div className="bay-tour-acts">
        <Button kind="primary" icon={<Check size={13} />} onClick={() => onVerdict(x, "done")} title="It's fixed: the note is done">Fixed</Button>
        <Button icon={<RotateCcw size={12} />} onClick={() => onVerdict(x, "open")} title="Still wrong: the note goes back to open, to send again">Still there</Button>
        <span className="grow" />
        <IconButton label="The note before" icon={<ChevronLeft size={14} />} disabled={i <= 0} onClick={() => onGo(list[i - 1]?.id ?? null)} />
        <IconButton label="The next note" icon={<ChevronRight size={14} />} disabled={i >= list.length - 1} onClick={() => onGo(list[i + 1]?.id ?? null)} />
      </div>
    </div>
  );
}

// ── Send notes: every open note goes to the writer, which makes the next version ──
function SendNotes({ job, m, last, working, open, drawing }: { job: MotionJob; m: MotionState; last: MotionRun; working: boolean; open: number; drawing: boolean }) {
  const { d } = useStore();
  const { reloadMotion } = useData();
  const [via, setVia] = useState(last.via), [model, setModel] = useState(last.model), [extra, setExtra] = useState(""), [busy, setBusy] = useState(false);
  const who = HELPER[via] ?? via;
  const send = useCallback(async () => {
    if ((!open && !extra.trim()) || working || busy) return;
    setBusy(true);
    try {
      await post(`/os/api/studio/motion/${job.id}/revise`, { feedback: extra, via, model });
      setExtra("");
      reloadMotion();
      toast(d, `${who} is working on version ${job.runs.length + 1}`);
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  }, [open, extra, working, busy, job.id, job.runs.length, via, model, who, d, reloadMotion]);
  const cancel = async () => { try { await post(`/os/api/studio/motion/${job.id}/cancel`); reloadMotion(); toast(d, "Canceled"); } catch (e: any) { toast(d, e.message, true); } };
  return (
    <div className="bay-send">
      <textarea className="textarea" rows={2} aria-label="What should change" value={extra} maxLength={m.maxText} onChange={(e) => setExtra(e.target.value)}
        placeholder={open ? "Anything else? (optional)" : "What should change overall?"}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }} />
      <div className="bay-send-bar">
        <Button kind="primary" icon={<Send size={13} />} disabled={(!open && !extra.trim()) || working || busy || drawing || !m.helpers.length} onClick={send}
          title={working ? "Wait for the version being made (or cancel it)" : drawing ? "A moment: the notes' pictures are still being drawn, so they go along" : open ? `${who} makes version ${job.runs.length + 1} from them. Nothing is rendered.` : "Leave a note on a frame first, or say what should change"}>
          {open ? `Send ${open} note${open > 1 ? "s" : ""}` : "Send"}
        </Button>
        <PopButton label="Who fixes it" text={`To ${who}`} kind="ghost"><HelperPick className="select" via={via} onVia={setVia} model={model} onModel={setModel} helpers={m.helpers} title="Who fixes it" none={NO_WRITER} /></PopButton>
        {working && last.phase === "write" && <><span className="grow" /><Button icon={<Square size={12} />} onClick={cancel} title="Stop the version being made">Cancel</Button></>}
      </div>
    </div>
  );
}
