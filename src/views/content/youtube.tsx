// YouTube downloads (server/youtube.ts): paste a link and the video lands in the Library as one folder — the MP4, its
// thumbnail, info.json, the captions and a clean transcript — then gets tagged, so the owner can comment on it or drop it
// into a Remotion / HyperFrames piece. They have their own tab on Content → Ideas & sources; saved YouTube ideas get a
// Download in their menu and project sources a button; the Library lightbox shows the details (YouTubeDetails).
import { useEffect, useState, useSyncExternalStore } from "react";
import { AlertTriangle, Clapperboard, Copy, Download, ExternalLink, FileText, FolderOpen, Loader2, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { api, assetUrl, post, thumbUrl, type Asset, type Folder } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { assetsPath, folderLabel, useProjects, useScope, useScopedFolder } from "../../lib/projects";
import { useData } from "../../lib/data";
import { ago, bytes } from "../../lib/format";
import { HelperPick, knownThinkers, useThinkers } from "../../components/HelperPick";
import { seedMotion } from "../studio-motion";
import { fmtDuration } from "./linkcard";
import { Button, copyText, EmptyLine, Field, IconButton, LinkButton, Menu, Sec } from "../../components/ui";
import type { MenuItem } from "../../components/ContextMenu";
import { PopButton } from "./common";
import "./youtube.css";
import { OWNER, stock } from "../../lib/instance";

export type YtTags = { topics: string[]; format: string; tone: string; why_useful: string; confidence: number };
// what the Library keeps on each file of a download (meta.youtube)
export type YtMeta = {
  role: "video" | "thumbnail" | "transcript" | "captions"; id: string; url: string; title: string | null; channel: string | null; channelUrl: string | null;
  duration: number | null; uploadDate: string | null; folder: string; video: string; thumbnail: string | null; transcript: string | null; captions: string | null;
  transcriptSource: "captions" | "auto-captions" | "whisper" | null; tags: YtTags | null; jobId: string;
};
type Sub = { state: "none" | "pending" | "working" | "done" | "failed"; error: string | null; at: string | null };
export type YtJob = {
  id: string; url: string; videoId: string; saveTo: string; via: string; model: string;
  state: "queued" | "probing" | "downloading" | "processing" | "saving" | "done" | "failed" | "canceled";
  stage: string | null; progress: number | null; bytes: number | null; total: number | null; speed: number | null; eta: number | null;
  title: string | null; channel: string | null; channelUrl: string | null; duration: number | null; uploadDate: string | null;
  folder: string | null; files: { video?: string; thumbnail?: string; info?: string; transcript?: string; captions?: string };
  transcript: Sub & { source: YtMeta["transcriptSource"]; model: string | null; note: string | null };
  tags: Sub & { value: YtTags | null; by: string | null };
  error: string | null; createdAt: string; endedAt: string | null; existing?: boolean;
};
type YtStatus = {
  ytdlp: { installed: boolean; version: string | null; error: string | null; path: string; ageDays: number | null }; jsRuntime: string; ffmpeg: boolean; whisper: boolean;
  saveTo: string; caps: { minutes: number; gb: number; height: number }; helpers: { id: string; name: string; note: string }[]; defaultHelper: { via: string; model: string };
};

const FINAL = ["done", "failed", "canceled"];
const busy = (j: YtJob) => !FINAL.includes(j.state) || ["pending", "working"].includes(j.transcript.state) || ["pending", "working"].includes(j.tags.state);
const SOURCE: Record<string, string> = { captions: "the video's own captions", "auto-captions": "YouTube's auto-captions", whisper: "Whisper" };

/** A YouTube link → its video id (watch, youtu.be, shorts, live, embed), or null. */
export function ytId(url: string | null | undefined) {
  try {
    const u = new URL(String(url));
    const h = u.hostname.replace(/^(www|m|music)\./, "");
    const id = h === "youtu.be" ? u.pathname.slice(1).split("/")[0] : h === "youtube.com" ? (u.searchParams.get("v") ?? u.pathname.match(/^\/(shorts|live|embed|v)\/([^/]+)/)?.[2] ?? "") : "";
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

// ── One poll for every panel and button on screen: fast while something's moving, slow otherwise ──
type Snap = { jobs: YtJob[] | null; status: YtStatus | null };
let snap: Snap = { jobs: null, status: null };
const subs = new Set<() => void>();
let timer = 0;
const emit = () => subs.forEach((f) => f());
async function refresh() {
  try { snap = { ...snap, jobs: await api<YtJob[]>("/os/api/youtube/jobs") }; } catch { snap = { ...snap, jobs: snap.jobs ?? [] }; }
  emit();
  clearTimeout(timer);
  if (subs.size) timer = window.setTimeout(refresh, snap.jobs?.some(busy) ? 1200 : 30_000);
}
const loadStatus = () => api<YtStatus>("/os/api/youtube/status").then((st) => { snap = { ...snap, status: st }; emit(); }).catch(() => {});
function subscribe(f: () => void) {
  subs.add(f);
  if (subs.size === 1) { refresh(); loadStatus(); }
  return () => { subs.delete(f); if (!subs.size) clearTimeout(timer); };
}
const quiet = () => () => {};
const DEMO_SNAP = { jobs: null, status: null } as Snap;

export function useYouTube() {
  const { s } = useStore();
  const live = useSyncExternalStore(s.demo ? quiet : subscribe, () => (s.demo ? DEMO_SNAP : snap));
  return s.demo ? { jobs: DEMO_JOBS, status: DEMO_STATUS, demo: true } : { jobs: live.jobs, status: live.status, demo: false };
}

// who tags it: remembered for YouTube only; cheap by default (Claude Haiku, else Codex at low effort)
const load = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
// who tags a download, from the shared live list (HelperPick): the saved pick while it works here, else Claude
// (Haiku), else Codex, else the first that works — the same one the picker shows. With neither list in yet, the
// saved pick, and the server falls back the same way.
const pickVia = (helpers: { id: string }[] | null, saved: string) => {
  if (!helpers || helpers.some((h) => h.id === saved)) return saved;
  return ["claude", "codex"].find((id) => helpers.some((h) => h.id === id)) ?? helpers[0]?.id ?? "";
};
const modelFor = (models: Record<string, string>, via: string) => models[via] ?? (via === "claude" ? "haiku" : "");
function tagger(st: YtStatus | null) {
  const via = pickVia(knownThinkers() ?? st?.helpers ?? null, load("bwos.yt.via", "")); // no picker open yet: the status' list
  let models: Record<string, string> = {};
  try { models = JSON.parse(load("bwos.yt.models", "{}")); } catch {}
  return { via, model: modelFor(models, via) };
}

/** Who a download's details go to, for the line beside every Download: the pick the next one really uses. */
function useTagLine() {
  const live = useThinkers(), { status } = useYouTube();
  const helpers = live ?? status?.helpers ?? null;
  const name = helpers?.find((h) => h.id === pickVia(helpers, load("bwos.yt.via", "")))?.name;
  return name ? `To tag it, ${name} gets its title, channel, description and the start of its transcript.` : "";
}

export async function startDownload(d: Parameters<typeof toast>[0], url: string, opts: { saveTo?: string; again?: boolean } = {}) {
  if (!ytId(url)) { toast(d, "That isn't a YouTube video link", true); return null; }
  try {
    const j = await post<YtJob>("/os/api/youtube/jobs", { url, ...tagger(snap.status), saveTo: opts.saveTo || load("bwos.yt.saveTo", "") || undefined, again: opts.again });
    snap = { ...snap, jobs: [j, ...(snap.jobs ?? []).filter((x) => x.id !== j.id)] };
    emit();
    refresh();
    if (j.existing) toast(d, j.state === "done" ? "Already in the Library" : "Already downloading", false, j.folder ? { label: "Open", run: () => openFolder(d, j.folder!) } : undefined);
    else toast(d, "Downloading. The video and its transcript go to the Library");
    return j;
  } catch (e: any) { toast(d, e.message, true); return null; }
}
const openFolder = (d: Parameters<typeof toast>[0], folder: string) => { d({ type: "libraryFolder", folder }); d({ type: "view", view: "library" }); };
const act = async (d: Parameters<typeof toast>[0], path: string, body: unknown, msg: string) => {
  try { await post(path, body); toast(d, msg); refresh(); } catch (e: any) { toast(d, e.message, true); }
};

// Motion takes reference images, not videos: the thumbnail goes in as the reference, and the note names the video,
// its channel and where the video and transcript are, so the piece credits the source.
export function sendToMotion(d: Parameters<typeof toast>[0], y: { title: string | null; channel: string | null; duration: number | null; url: string; folder: string | null; thumbnail?: string | null }) {
  const len = y.duration ? `, ${fmtDuration(y.duration)}` : "";
  seedMotion({
    prompt: `Motion graphic for my commentary on “${y.title ?? "this video"}”${y.channel ? ` by ${y.channel}` : ""} (YouTube${len}: ${y.url}). Credit the channel on screen.\n`
      + `${y.thumbnail ? "The video's thumbnail is attached as a reference. " : ""}${y.folder ? `Video and transcript are in the Library at ${y.folder}/.` : ""}\n\nWhat to make: `,
    refs: y.thumbnail ? [y.thumbnail] : [],
  });
  d({ type: "studioMotion", id: null });
  toast(d, y.thumbnail ? "Opened in Motion with the thumbnail as the reference. Say what to make" : "Opened in Motion. Say what to make");
}

// ── The Download button on a saved idea / project source ──
export function DownloadButton({ url }: { url: string }) {
  const { d } = useStore();
  const { jobs, demo } = useYouTube();
  const scope = useScope(); // scoped to a project: it lands in that project's Assets/YouTube
  const tagLine = useTagLine();
  const id = ytId(url);
  if (!id) return null;
  const j = (jobs ?? []).find((x) => x.videoId === id && x.state !== "canceled");
  if (j && !FINAL.includes(j.state)) {
    return <span className="yt-mini mono" title={`${j.stage ?? "Working"}…`}><Loader2 size={12} className="spin" />{j.progress != null ? `${Math.round(j.progress * 100)}%` : ""}</span>;
  }
  if (j?.state === "done" && j.folder) {
    return <IconButton className="on" label="Open the download in the Library" title={`Downloaded ${ago(j.endedAt ?? j.createdAt)} — open it in the Library`} onClick={() => openFolder(d, j.folder!)} icon={<FolderOpen size={13} />} />;
  }
  return (
    <IconButton label={j?.state === "failed" ? "Download it again" : "Download the video"} title={j?.state === "failed" ? `Last try failed: ${j.error} — download again` : `Download the video into the Library, with its details and a transcript. ${tagLine}`.trim()}
      onClick={() => (demo ? toast(d, "Demo mode — downloads are off") : startDownload(d, url, { saveTo: scope && !scope.demo ? assetsPath(scope.id, "YouTube") : undefined }))}
      icon={j?.state === "failed" ? <RotateCcw size={13} /> : <Download size={13} />} />
  );
}

/** The same as a menu row (a saved link's ⋯), and whether that link is downloading right now. */
export function useDownloads() {
  const { d } = useStore();
  const { jobs, demo } = useYouTube();
  const scope = useScope();
  const tagLine = useTagLine();
  const jobOf = (url: string) => { const id = ytId(url); return id ? (jobs ?? []).find((x) => x.videoId === id && x.state !== "canceled") : undefined; };
  return {
    moving: (url: string) => { const j = jobOf(url); return j && !FINAL.includes(j.state) ? j : null; },
    item: (url: string): MenuItem | null => {
      if (!ytId(url)) return null;
      const j = jobOf(url);
      if (j && !FINAL.includes(j.state)) return { label: "Downloading", hint: j.progress != null ? `${Math.round(j.progress * 100)}%` : undefined, icon: <Loader2 size={13} className="spin" />, disabled: true, onClick: () => {} };
      if (j?.state === "done" && j.folder) return { label: "Open the download", icon: <FolderOpen size={13} />, onClick: () => openFolder(d, j.folder!) };
      return { label: j?.state === "failed" ? "Download again" : "Download the video", note: [j?.state === "failed" && `Last try failed: ${j.error}`, tagLine].filter(Boolean).join(" ") || undefined, icon: <Download size={13} />,
        onClick: () => { if (demo) toast(d, "Demo mode: downloads are off"); else void startDownload(d, url, { saveTo: scope && !scope.demo ? assetsPath(scope.id, "YouTube") : undefined }); } };
    },
  };
}
/** How many are downloading now (the tab's count). */
export const useDownloadCount = () => (useYouTube().jobs ?? []).filter((j) => !FINAL.includes(j.state)).length;

// ── The Downloads tab on Ideas & sources ───────────────
// (the pasted link is the page's: it's still there after a look at another tab)
export function YouTubeDownloads({ url, setUrl }: { url: string; setUrl: (v: string) => void }) {
  const { d } = useStore();
  const { libraryRev } = useData();
  const { jobs, status, demo } = useYouTube();
  const tagLine = useTagLine();
  const [savedTo, setSavedTo] = useState(() => load("bwos.yt.saveTo", ""));
  const [saveTo, setSaveTo] = useScopedFolder("YouTube", savedTo, (v) => { setSavedTo(v); keep("bwos.yt.saveTo", v); }); // scoped: the project's Assets/YouTube
  const { projects } = useProjects();
  const [folders, setFolders] = useState<string[]>([]);
  const [via, setVia] = useState(() => load("bwos.yt.via", ""));
  const [models, setModels] = useState<Record<string, string>>(() => { try { return JSON.parse(load("bwos.yt.models", "{}")); } catch { return {}; } });
  const [all, setAll] = useState(false);
  const [busyStart, setBusy] = useState(false);
  useEffect(() => {
    if (demo) return;
    api<{ library: Folder }>("/os/api/library/tree").then((t) => {
      const out: string[] = [];
      const walk = (f: Folder) => { if (f.path && !f.path.startsWith("Inbox") && !/\/\d{4}-\d{2}-\d{2} /.test(`/${f.path}`)) out.push(f.path); f.children.forEach(walk); };
      walk(t.library);
      setFolders(out);
    }).catch(() => {});
  }, [libraryRev, demo]);
  const helpers = useThinkers(); // every helper that works here, following sign-ins
  const v = pickVia(helpers, via);
  const model = modelFor(models, v);
  const target = saveTo || status?.saveTo || "YouTube";
  const go = async () => {
    if (!url.trim() || busyStart) return;
    if (demo) return toast(d, "Demo mode — downloads are off");
    setBusy(true);
    if (await startDownload(d, url.trim(), { saveTo: target })) setUrl("");
    setBusy(false);
  };
  const list = jobs ?? [];
  const active = list.filter((j) => !FINAL.includes(j.state));
  const failed = list.filter((j) => j.state === "failed" && Date.now() - Date.parse(j.endedAt ?? j.createdAt) < 86_400_000 && !list.some((x) => x.videoId === j.videoId && x.createdAt > j.createdAt));
  const done = list.filter((j) => j.state === "done");
  const shown = all ? done : done.slice(0, 12);
  const y = status?.ytdlp;
  return (
    <section className="yt">
      {status && !y?.installed && <div className="banner"><AlertTriangle size={14} /><span>Downloads are off: yt-dlp isn't installed on this machine.<span className="help">{y?.error} Install it for {OWNER}'s user, see AGENTS.md.</span></span></div>}
      {status && y?.installed && !status.ffmpeg && <div className="banner"><AlertTriangle size={14} /> ffmpeg isn't on this machine. It's needed to put the picture and the sound in one file.</div>}
      {y?.installed && y.ageDays != null && y.ageDays > 60 && <div className="banner"><AlertTriangle size={14} /> The downloader is {y.ageDays} days old and may stop working. Update it with <span className="code">yt-dlp -U</span>.</div>}
      <div className="find-bar yt-new">
        <label className="search-field"><Download size={13} aria-hidden /><input className="input" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") go(); }} placeholder="Paste a YouTube link" aria-label="YouTube link" /></label>
        <PopButton text="Options" label="Download options" icon={<SlidersHorizontal size={13} />}>
          <Field label="Save into" hint="One folder a video: the video, its picture, its details and a transcript.">
            <select className="select" value={target} onChange={(e) => setSaveTo(e.target.value)}>
              {[...new Set([target, status?.saveTo ?? "YouTube", ...folders])].map((f) => <option key={f} value={f}>{f.startsWith("~") ? folderLabel(f, projects) : f}</option>)}
            </select>
          </Field>
          {status && <Field label="Who tags it">
            <HelperPick via={v} onVia={(x) => { setVia(x); keep("bwos.yt.via", x); }} model={model} helpers={helpers} title="Who tags it (topics, format, why it fits the channel)"
              onModel={(m) => { const next = { ...models, [v]: m }; setModels(next); keep("bwos.yt.models", JSON.stringify(next)); }} />
          </Field>}
          {status && <div className="field-hint">Up to {status.caps.minutes} minutes and {status.caps.gb} GB, at {status.caps.height}p. For your own commentary: credit the channel when you use a clip.</div>}
        </PopButton>
        <Button kind="primary" disabled={!url.trim() || busyStart || (!!status && !y?.installed && !demo)} icon={busyStart ? <Loader2 size={13} className="spin" /> : <Download size={13} />} onClick={go}>Download</Button>
      </div>
      {tagLine && <p className="field-hint yt-sends">{tagLine}</p>}
      {active.length + failed.length > 0 && <div className="panel">
        {active.map((j) => <JobRow key={j.id} j={j} demo={demo} />)}
        {failed.map((j) => (
          <div key={j.id} className="list-row">
            <span className="list-row-main"><span className="list-row-title">{j.title ?? j.url}</span><span className="list-row-meta alert-text">{j.error}</span></span>
            <Button size="sm" onClick={() => startDownload(d, j.url, { saveTo: j.saveTo })} icon={<RotateCcw size={12} />}>Try again</Button>
          </div>
        ))}
      </div>}
      {jobs && !list.length && <EmptyLine>Nothing downloaded yet.</EmptyLine>}
      {done.length > 0 && <div className="panel">{shown.map((j) => <ResultRow key={j.id} j={j} demo={demo} />)}</div>}
      {done.length > 12 && <Button kind="ghost" size="sm" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${done.length}`}</Button>}
    </section>
  );
}

function JobRow({ j, demo }: { j: YtJob; demo: boolean }) {
  const { d } = useStore();
  const pct = j.progress != null ? Math.round(j.progress * 100) : null;
  return (
    <div className="list-row">
      <div className="list-row-main">
        <span className="list-row-title">{j.title ?? "Checking the link…"}</span>
        <div className="meter signal yt-meter"><i style={{ width: `${pct ?? (j.state === "queued" ? 0 : 100)}%`, opacity: pct == null && j.state !== "queued" ? 0.35 : 1 }} /></div>
        <span className="list-row-meta" title={[j.stage, j.bytes && bytes(j.bytes), j.speed && `${bytes(j.speed)}/s`].filter(Boolean).join(" · ")}>{j.state === "queued" ? "Waiting for the one before it" : [pct != null ? `${pct}%` : j.stage ?? "Working", j.eta && `${fmtDuration(j.eta)} left`].filter(Boolean).join(" · ")}</span>
      </div>
      {j.state !== "saving" && <IconButton label="Cancel the download" onClick={() => (demo ? toast(d, "Demo mode") : act(d, `/os/api/youtube/jobs/${j.id}/cancel`, {}, "Canceled"))} icon={<X size={14} />} />}
    </div>
  );
}

const tagWords = (t: YtTags) => [t.format, ...t.topics, t.tone].filter(Boolean).join(", ");

// transcript.md's body: "## Chapter" headings and "[mm:ss] …" paragraphs; each time links to that moment on YouTube
function Transcript({ path, url, demo }: { path: string; url: string; demo?: boolean }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (demo) { setText(DEMO_TRANSCRIPT); return; }
    let on = true;
    fetch(assetUrl(path)).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))).then((t) => on && setText(t.split("\n---\n").slice(1).join("\n---\n").trim() || t)).catch((e) => on && setText(`Couldn't load it: ${e.message}`));
    return () => { on = false; };
  }, [path, demo]);
  const at = (ts: string) => ts.split(":").reduce((n, x) => n * 60 + Number(x), 0);
  return (
    <div className="yt-transcript">
      {text === null ? "Loading…" : text.split(/\n{2,}/).map((p, i) => {
        if (p.startsWith("## ")) return <h4 key={i}>{p.slice(3)}</h4>;
        const m = p.match(/^\[(\d+(?::\d{2}){1,2})\]\s*([\s\S]*)$/);
        return <p key={i}>{m ? <><a className="mono yt-ts" href={`${url}&t=${at(m[1])}s`} target="_blank" rel="noreferrer noopener" title="Watch from here on YouTube">{m[1]}</a> {m[2]}</> : p}</p>;
      })}
    </div>
  );
}

// a finished download: its picture and its name; a press opens what was found in it (tags, why it's useful, the transcript)
function ResultRow({ j, demo }: { j: YtJob; demo: boolean }) {
  const { d } = useStore();
  const [open, setOpen] = useState(false);
  const t = j.tags.value, tr = j.transcript;
  const waiting = ["working", "pending"].includes(j.tags.state) ? "Tagging…" : ["working", "pending"].includes(tr.state) ? "Transcribing…" : "";
  const again = (step: string, msg: string) => <LinkButton onClick={() => act(d, `/os/api/youtube/jobs/${j.id}/retry`, { step }, msg)}>Try again</LinkButton>;
  return (
    <div className="yt-done">
      <div className="list-row">
        <button type="button" className="yt-open" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="lc-thumb">{demo || !j.files.video ? <span className="lc-ph">{j.channel ?? "YouTube"}</span> : <img src={thumbUrl(j.files.video, 360)} alt="" loading="lazy" />}{j.duration ? <span className="lc-dur">{fmtDuration(j.duration)}</span> : null}</span>
          <span className="list-row-main"><span className="list-row-title">{j.title ?? j.url}</span><span className="list-row-meta">{[j.channel, waiting || (j.endedAt && `saved ${ago(j.endedAt)}`)].filter(Boolean).join(" · ")}</span></span>
        </button>
        <span className="row-acts"><Menu label={`More for ${j.title ?? "this download"}`} align="end" items={[
          { label: "Open in Library", icon: <FolderOpen size={13} />, disabled: !j.folder, onClick: () => (demo ? toast(d, "Demo mode") : openFolder(d, j.folder!)) },
          { label: "Use in Motion", note: "Its picture goes in as the reference", icon: <Clapperboard size={13} />, onClick: () => sendToMotion(d, { ...j, thumbnail: demo ? null : j.files.thumbnail }) },
          { label: "Watch on YouTube", icon: <ExternalLink size={13} />, onClick: () => { window.open(j.url, "_blank", "noopener"); } },
        ]} /></span>
      </div>
      {/* a step that didn't work is said on the closed row too; why, once it's open */}
      {j.tags.state === "failed" && <p className="yt-fail alert-text">Tags didn't work{open && j.tags.error ? `: ${j.tags.error}` : "."} {again("tags", "Tagging again")}</p>}
      {tr.state === "failed" && <p className="yt-fail alert-text">No transcript yet{open && tr.error ? `: ${tr.error}` : "."} {again("transcript", "Transcribing again")}</p>}
      {open && (
        <div className="yt-more">
          {t?.why_useful && <p>{t.why_useful}</p>}
          {t && <p className="list-row-meta">{tagWords(t)}</p>}

          {tr.state === "done" && j.files.transcript && <><Sec level={3} label="Transcript" help={`From ${SOURCE[tr.source ?? ""] ?? "captions"}${tr.note ? `. ${tr.note}` : ""}`} /><Transcript path={j.files.transcript} url={j.url} demo={demo} /></>}
        </div>
      )}
    </div>
  );
}

// ── Library lightbox: the details of a downloaded video (or of its thumbnail / transcript) ──
export function YouTubeDetails({ a, onClose }: { a: Asset; onClose: () => void }) {
  const { d } = useStore();
  const y = a.meta!.youtube!;
  const [open, setOpen] = useState(false);
  const dir = a.abs.slice(0, a.abs.lastIndexOf("/"));
  const copy = async (text: string, msg: string) => { const ok = await copyText(text); toast(d, ok ? msg : "Couldn't copy it. Try again.", !ok); };
  return (
    <div className="yt-details">
      <dl className="kv">
        <dt>Channel</dt><dd>{y.channelUrl ? <a href={y.channelUrl} target="_blank" rel="noreferrer noopener">{y.channel}</a> : y.channel ?? "—"}</dd>
        {y.uploadDate && <><dt>Uploaded</dt><dd>{y.uploadDate}</dd></>}
        {y.duration ? <><dt>Length</dt><dd>{fmtDuration(y.duration)}</dd></> : null}
        <dt>Source</dt><dd><a href={y.url} target="_blank" rel="noreferrer noopener">Watch on YouTube <ExternalLink size={11} /></a></dd>
        <dt>Transcript</dt><dd>{y.transcript ? SOURCE[y.transcriptSource ?? ""] ?? "yes" : "not yet"}</dd>
      </dl>
      {y.tags && <div>{y.tags.why_useful && <p className="yt-why">{y.tags.why_useful}</p>}<p className="list-row-meta">{tagWords(y.tags)}</p></div>}
      <div style={{ display: "grid", gap: 8 }}>
        {y.transcript && <button className={`btn ${open ? "on" : ""}`} onClick={() => setOpen(!open)}><FileText size={13} /> {open ? "Hide transcript" : "Show transcript"}</button>}
        {open && y.transcript && <Transcript path={y.transcript} url={y.url} />}
        {y.transcript && <Button onClick={() => copy(`${dir}/${y.transcript!.split("/").pop()}`, "Transcript path copied — paste it to an agent")}><Copy size={13} /> Copy transcript path for an agent</Button>}
        <Button onClick={() => { sendToMotion(d, { ...y, thumbnail: y.thumbnail }); onClose(); }}><Clapperboard size={13} /> Use in Motion</Button>
      </div>
      <div className="dim small">For your own commentary. Credit {y.channel ?? "the channel"} and keep the link.</div>
    </div>
  );
}

// Library grid: a download shows as one tile (the video); its thumbnail, transcript and captions sit behind it
export const hiddenInGrid = (a: Asset) => !!a.meta?.youtube && a.meta.youtube.role !== "video";
export function TileLine({ a }: { a: Asset }) {
  const y = a.meta?.youtube;
  if (!y) return null;
  return <div className="list-row-meta">{[y.channel, y.duration ? fmtDuration(y.duration) : null].filter(Boolean).join(" · ")}</div>;
}

// ── Demo mode: made-up videos only ─────────────────────
const H = 3600_000, ago_ = (h: number) => new Date(Date.now() - h * H).toISOString();
const demoJob = (o: Partial<YtJob>): YtJob => ({
  id: "demo", url: "https://www.youtube.com/watch?v=demo0000000", videoId: "demo0000000", saveTo: "YouTube", via: "claude", model: "haiku", state: "done", stage: null, progress: 1,
  bytes: null, total: null, speed: null, eta: null, title: null, channel: null, channelUrl: null, duration: null, uploadDate: null, folder: "YouTube/demo", files: { video: "YouTube/demo/video.mp4", transcript: "YouTube/demo/transcript.md" },
  transcript: { state: "done", error: null, at: ago_(2), source: "captions", model: null, note: null }, tags: { state: "done", error: null, at: ago_(2), value: null, by: "claude (haiku)" },
  error: null, createdAt: ago_(3), endedAt: ago_(2), ...o,
});
const DEMO_JOBS: YtJob[] = [
  demoJob({ id: "d1", videoId: "demo0000001", state: "downloading", stage: "Downloading video (1 of 2)", progress: 0.46, bytes: 212e6, speed: 8.4e6, eta: 31, title: "I Let an AI Agent Run My Workshop for a Week", channel: "Sample Maker Lab", duration: 1394, folder: null, files: {}, transcript: { state: "none", error: null, at: null, source: null, model: null, note: null }, tags: { state: "none", error: null, at: null, value: null, by: null }, endedAt: null }),
  demoJob({ id: "d2", videoId: "demo0000002", title: "Self-Hosting Your Own AI: The Honest Cost", channel: "Example Home Lab", duration: 1122, uploadDate: "2026-09-18",
    tags: { state: "done", error: null, at: ago_(5), by: "claude (haiku)", value: { topics: ["self-hosting", "local llms", "gpu costs"], format: "review", tone: "skeptical", why_useful: "Real numbers to react to in a rent-vs-buy video for small shops.", confidence: 0.86 } } }),
  demoJob({ id: "d3", videoId: "demo0000003", title: "Automate Your Invoices in 10 Minutes", channel: "Placeholder Tutorials", duration: 611, uploadDate: "2026-08-30", transcript: { state: "done", error: null, at: ago_(30), source: "whisper", model: "large-v3 on cuda", note: null },
    tags: { state: "done", error: null, at: ago_(30), by: "claude (haiku)", value: { topics: ["automation", "invoicing", "no-code"], format: "tutorial", tone: "upbeat", why_useful: stock("A step-by-step build Bruce could redo with agents for a Pocket Class.", "A step-by-step build to adapt with agents for a client workshop."), confidence: 0.78 } } }),
];
const DEMO_STATUS: YtStatus = {
  ytdlp: { installed: true, version: "2026.08.19", error: null, path: "yt-dlp", ageDays: 41 }, jsRuntime: "Node", ffmpeg: true, whisper: true, saveTo: "YouTube",
  caps: { minutes: 120, gb: 4, height: 1080 }, helpers: [{ id: "claude", name: "Claude", note: "" }, { id: "codex", name: "Codex", note: "" }], defaultHelper: { via: "claude", model: "haiku" },
};
const DEMO_TRANSCRIPT = "## Intro\n\n[00:00] Sample transcript for demo mode. Nothing here comes from a real video.\n\n## The build\n\n[00:32] Each paragraph starts with where it is in the video, so a clip is easy to find.";

