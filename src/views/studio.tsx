import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUp, Download, ImagePlus, X, RotateCcw, SlidersHorizontal, Sparkles, Undo2, Loader2, Plus, Eraser, FileArchive, Maximize2, PenTool, Image as ImageIcon, Images, Wrench, Film, Mic, Music2, Clapperboard, MonitorPlay } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { api, assetDownloadUrl, motionOver, post, thumbUrl, type Asset, type Job } from "../lib/api";
import { assetsPath, folderLabel, useProjects, useSaveFolders, useScopedFolder, useScope } from "../lib/projects";
import { elapsed } from "../lib/format";
import { useAssets } from "../lib/assets";
import { AssetTile, Lightbox } from "./library";
import { uploadTo, isImage, hasFiles } from "../lib/upload";
import { Button, Empty, Field, IconButton, Menu, Seg, ToolHead } from "../components/ui";
import { PopButton } from "./content/common";
import { SideTop } from "../components/SideSection";
import "./studio-parts.css";
import { Masonry, ratioOf } from "../components/Masonry";
import { LogoLoader } from "../components/Logo";
import { ImageTools } from "./studio-tools";
import { VoiceStudio } from "./studio-voice";
import { SongStudio } from "./studio-songs";
import { VideoStudio } from "./studio-video";
import { MotionMain, MotionSide } from "./studio-motion";
import { BayMain, BaySide } from "./studio-bay";
import { RefPicker, MAX_REFS } from "../components/RefPicker";
import { MentionMenu } from "../components/MentionMenu";
import { dropMention, mentionAt, putMention } from "../lib/mentions";
import { HelperPick, useModel } from "../components/HelperPick";
import { GPU, gpuShown, has, OWNER_INBOX, stock } from "../lib/instance";

const AR: Record<string, string> = { "1:1": "1", "16:9": "16/9", "9:16": "9/16", "4:5": "4/5", "3:2": "3/2" };
const VIA_KEY = "bwos.studio.enhanceVia";
const ENGINE_KEY = "bwos.studio.engine";
// Who makes the image: ChatGPT (Codex) everywhere; Google (the Antigravity CLI) where this OS has it (server/studio.ts)
type EngineInfo = { id: "codex" | "google"; label: string; where: string };
const CODEX_ONLY: EngineInfo[] = [{ id: "codex", label: "ChatGPT", where: "Codex" }];
const ENGINE_TIPS: Record<string, string> = {
  codex: "ChatGPT: Codex image generation on your ChatGPT plan",
  google: "Google: Google's image model through the Antigravity CLI on your Google AI plan. The file keeps Google's made-with-AI label",
};
const isImagePath = (p: string) => /\.(png|jpe?g|webp|gif|avif)$/i.test(p);
const pictures = (n: number) => `${n} picture${n === 1 ? "" : "s"}`;
// What each control means, on hover
const PRESET_TIPS: Record<string, string> = {
  none: "Just your prompt, nothing added",
  thumbnail: "YouTube thumbnail: bold, one clear subject, Field Manual colours, room left for a 2–4 word headline (no text drawn)",
  poster: "Flat Field Manual poster: square corners, hazard stripes, the brand palette",
  bot: stock("Anime-style crew robot portrait on white, matching Mira, Apollo and the rest", "A crew robot portrait on white"),
  gear: "Clean product photo on a dark matte surface, one soft light",
};
const SHAPE: Record<string, string> = { "1:1": "Square", "16:9": "Wide", "9:16": "Tall", "4:5": "Portrait", "3:2": "Landscape" };
const ASPECT_TIPS: Record<string, string> = {
  "1:1": "1:1, Instagram posts and profile pictures", "16:9": "16:9, YouTube thumbnails and slides",
  "9:16": "9:16, Reels, Stories and Shorts", "4:5": "4:5, Instagram feed posts", "3:2": "3:2, photos and blog headers",
};
// Exact output sizes per shape (Codex picks its own resolution; the OS crops/resizes to this afterwards)
const OUT_SIZES: Record<string, [string, number, number][]> = {
  "16:9": [["YouTube thumbnail", 1280, 720], ["1080p", 1920, 1080], ["4K", 3840, 2160]],
  "1:1": [["Instagram square", 1080, 1080], ["Profile picture", 400, 400], ["App icon", 1024, 1024]],
  "9:16": [["Reel / Story", 1080, 1920]],
  "4:5": [["Instagram portrait", 1080, 1350]],
  "3:2": [["Blog header", 1500, 1000], ["Photo print 6×4", 1800, 1200]],
};

// The side panel is Studio's menu: what you can make (and how many are on the way), then what belongs to the mode
// you're in (Images' runs, the four image tools, Motion's jobs), then your newest
// Studio files from the Library in every mode, so they're still there after a reload; one opens with its prompt.
type ModeId = "generate" | "tools" | "motion" | "bay" | "video" | "voice" | "songs";
const MODES: { id: ModeId; label: string; Icon: typeof ImageIcon; tip: string; on: () => boolean }[] = [
  { id: "generate", label: "Images", Icon: ImageIcon, tip: "Make new images from a prompt", on: () => true },
  { id: "tools", label: "Image Tools", Icon: Wrench, tip: "Resize, shrink to a file size, remove backgrounds, vectorize", on: () => has("imageTools") },
  { id: "motion", label: "Motion", Icon: Film, tip: "Motion graphics: Claude or Codex writes a Remotion or HyperFrames composition; you watch it in the Edit Bay and render it when it's right", on: () => has("motion") },
  { id: "bay", label: "Edit Bay", Icon: MonitorPlay, tip: "Watch a motion graphic straight from its code, frame by frame (no render); leave notes on frames, send them back, check the fixes, render once", on: () => has("motion") },
  { id: "video", label: "Video", Icon: Clapperboard, tip: "Short clips: free on your GPU (ComfyUI: LTX-2.5, Wan 2.2), on your xAI sign-in (Grok Imagine) where it's set up, or paid per second through Higgsfield with the price before you make it", on: () => has("video") },
  { id: "voice", label: "Voice", Icon: Mic, tip: "Text to speech with xAI's voices", on: () => has("voice") },
  { id: "songs", label: "Songs", Icon: Music2, tip: `Original songs made on ${GPU} with ACE-Step: describe one, or give the style and lyrics`, on: () => has("songs") },
];
const TOOLS = [["resize", "Resize", Maximize2, "An exact size in pixels: crop, fit or stretch"], ["compress", "File Size", FileArchive, "A target file size, smaller or bigger"], ["remove-bg", "Remove Background", Eraser, "Cut the subject out on the GPU image service"], ["vectorize", "Vectorize", PenTool, "Trace an image into a scalable SVG"]] as const;

function useRecent(folder: string, mode: string) {
  const { libraryRev, bumpLibrary } = useData();
  const [items, setItems] = useState<Asset[]>([]);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    api<Asset[]>(`/os/api/studio/recent?folder=${encodeURIComponent(folder)}&limit=9`).then((r) => live && setItems(r)).catch(() => live && setItems([]));
    return () => { live = false; };
  }, [folder, mode, libraryRev, again]);
  // a song finishes on its own, maybe while another mode is open (images and motion are followed by useData): look
  // every 15 s while one is on the way, else every minute, and refresh the Library when one is done
  const songsOn = has("songs"); // re-read on every render: the switch can change while Studio is open
  useEffect(() => {
    if (!songsOn) return;
    let last: Set<string> | null = null, timer = 0, live = true; // which songs were done (the list is capped, so not a count)
    const look = () => api<{ jobs: { id: string; status: string }[] }>("/os/api/studio/songs").then((r) => {
      const done = new Set(r.jobs.filter((j) => j.status === "done").map((j) => j.id)), busy = r.jobs.some((j) => !["done", "failed"].includes(j.status));
      if (last && [...done].some((id) => !last!.has(id))) bumpLibrary();
      else if (!last) setAgain((n) => n + 1); // the first answer: a song may have finished since Recent was read
      last = done;
      return busy;
    }).catch(() => false).then((busy) => { if (live) timer = window.setTimeout(look, busy ? 15_000 : 60_000); });
    look();
    return () => { live = false; clearTimeout(timer); };
  }, [songsOn]);
  return items;
}

export function StudioSide() {
  const { s, d } = useStore();
  const { jobs, studio, motion } = useData();
  const scope = useScope();
  const mode = s.studioMode;
  const making: Partial<Record<ModeId, number>> = {
    generate: jobs.filter((j) => j.status === "running" || j.status === "queued").length,
    motion: motion?.jobs.filter((j) => j.runs.some((r) => !motionOver(r))).length ?? 0,
  };
  const runs = jobs.filter((j) => j.status === "running" || j.status === "queued" || j.status === "failed");
  // what you made in Studio (the scoped project's, when there is one), newest first (server/studio.ts recent())
  const recent = useRecent(scope && !scope.demo ? assetsPath(scope.id) : "", mode);
  const [open, setOpen] = useState<{ items: Asset[]; i: number } | null>(null); // the list as it was when opened, so a refresh can't swap the file
  const gpu = gpuShown(s.demo); // no machine names on a recording
  const google = (studio?.engines ?? []).some((e: EngineInfo) => e.id === "google");
  const engine: Record<ModeId, string> = {
    generate: google
      ? `ChatGPT: Codex image generation on your ChatGPT plan (${studio?.model ?? "…"}). Google: Google's image model through Antigravity on your Google AI plan. About 1 min per image.`
      : `Codex image generation on your ChatGPT plan (${studio?.model ?? "…"}). About 1 min per image.`,
    tools: "Resize, file size and vectorize run here. Remove background runs on the GPU image service.",
    motion: "Codex or Claude writes it on your plans. It plays live in the Edit Bay; this machine renders the MP4 when you say.",
    bay: "Plays in your browser from its code: nothing is rendered until you press Render. Notes go to Claude or Codex on your plans.",
    voice: "xAI's voices, billed by xAI per character.",
    songs: `ACE-Step 1.5 on ${gpu}. No credits.`,
    video: `Free on ${gpu} (ComfyUI), on your xAI sign-in (Grok Imagine, never the API key) where it's set up, or paid per second through Higgsfield, capped each month.`,
  };
  return (
    <>
      <SideTop help={engine[mode]} />
      {MODES.filter((m) => m.on()).map(({ id, label, Icon, tip }) => (
        <button key={id} className={`row ${mode === id ? "selected" : ""}`} title={s.demo ? tip.replaceAll(GPU, "the GPU server") : tip} onClick={() => d({ type: "studioTools", mode: id })}>
          <Icon size={13} /> <span className="ellipsis">{label}</span>
          {!!making[id] && <span className="count">{making[id]} making</span>}
        </button>
      ))}

      {mode === "generate" && runs.length > 0 && <>
        <div className="side-section"><span className="label">Making Now</span></div>
        {runs.map((j) => (
          <button key={j.id} className="row" title={j.error ?? j.prompt} onClick={() => d({ type: "studioDraft", draft: { prompt: j.prompt, preset: j.preset, aspect: j.aspect, saveTo: j.saveTo } })}>
            <span className={`dot ${j.status === "failed" ? "blocked" : "working"}`} />
            <span className="ellipsis">{j.prompt}</span>
          </button>
        ))}
      </>}
      {mode === "tools" && <>
        <div className="side-section"><span className="label">Image Tools</span></div>
        {TOOLS.map(([id, label, Icon, tip]) => (
          <button key={id} className={`row ${s.studioTool === id ? "selected" : ""}`} title={tip} onClick={() => d({ type: "studioTools", mode: "tools", tool: id })}>
            <Icon size={13} /> <span className="ellipsis">{label}</span>
          </button>
        ))}
      </>}
      {mode === "motion" && has("motion") && <MotionSide label="Motion Jobs" />}
      {mode === "bay" && has("motion") && <BaySide />}

      {recent.length > 0 && <>
        <div className="side-section"><span className="label">Recent</span></div>
        <div className="studio-recent">
          {recent.map((a, i) => (
            <button key={a.path} className="studio-recent-item" onClick={() => setOpen({ items: recent, i })} title={a.meta?.prompt ? `${a.meta.prompt.slice(0, 300)}\n\n${a.name}` : a.name}>
              {(a.type === "image" || a.type === "video") ? <img src={thumbUrl(a.path)} alt="" loading="lazy" /> : a.type === "audio" ? (a.meta?.song ? <Music2 size={16} /> : <Mic size={16} />) : <ImageIcon size={16} />}
            </button>
          ))}
        </div>
      </>}
      {/* on a phone the side panel is its own layer under the bottom bar: the preview goes on top of everything */}
      {open && open.items[open.i] && createPortal(<Lightbox items={open.items} index={open.i} onIndex={(i) => setOpen({ ...open, i })} onClose={() => setOpen(null)} />, document.body)}

    </>
  );
}

// by: which engine is making it, when there's more than one to choose from
function JobTile({ j, by }: { j: Job; by?: string }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  if (j.status === "failed") {
    return (
      <div className="tile failed" style={{ ["--ar" as any]: AR[j.aspect] }}>
        <div>
          <div className="need-state alert">Didn't work{by ? ` on ${by}` : ""}</div>
          <div className="stu-job-err">{j.error}</div>
        </div>
      </div>
    );
  }
  const queued = j.status === "queued";
  return (
    <div className="tile pending" style={{ ["--ar" as any]: AR[j.aspect] }}>
      <div className="pending-body">
        <LogoLoader size={48} title={queued ? "Waiting" : "Making"} />
        <div className="label stu-job-state">{queued ? "Waiting its turn" : j.count > 1 && j.outputs.length ? `${j.outputs.length} of ${j.count} ready` : `Making ${j.count === 1 ? "one" : j.count}`}</div>
        <div className="num stu-job-time" role="timer">{elapsed(j.startedAt ?? j.queuedAt)}</div>
        <div className="muted ellipsis stu-job-prompt">{j.prompt}</div>
      </div>
      <div className="stripe" />
    </div>
  );
}

export function StudioMain() {
  const { s, d } = useStore();
  const { jobs, studio, reloadStudio } = useData();
  const scope = useScope();
  const { projects } = useProjects();
  // scoped to a project: its generated images, and new ones save into its Assets/Images
  const images = useAssets(scope && !scope.demo ? assetsPath(scope.id) : "", { recursive: true, type: "image", generated: true, limit: 300, sizes: true });
  const [prompt, setPrompt] = useState("");
  const [preset, setPreset] = useState("none");
  const [aspect, setAspect] = useState("1:1");
  const [count, setCount] = useState(1);
  const [size, setSize] = useState("native"); // "native" | "W×H" preset | "custom"
  const [custom, setCustom] = useState({ w: 1280, h: 720 });
  const [refs, setRefs] = useState<string[]>([]);
  const [saveToRaw, setSaveToRaw] = useState<string>("");
  const [saveTo, setSaveTo] = useScopedFolder("Images", saveToRaw, setSaveToRaw);
  const folders = useSaveFolders();
  const [busy, setBusy] = useState(false);
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [cols, setCols] = useState(4);
  const [picker, setPicker] = useState(false);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null); // the @… being typed in the prompt
  const shut = useRef<number | null>(null); // the @ whose menu Esc closed: it stays closed until the caret leaves it
  const [enhancing, setEnhancing] = useState(false);
  const [undo, setUndo] = useState<string | null>(null);
  const [via, setVia] = useState<string>(() => { try { return localStorage.getItem(VIA_KEY) || "codex"; } catch { return "codex"; } });
  const [engineRaw, setEngineRaw] = useState<string>(() => { try { return localStorage.getItem(ENGINE_KEY) || "codex"; } catch { return "codex"; } });
  const box = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { if (studio?.saveTo && !saveToRaw) setSaveToRaw(studio.saveTo); }, [studio?.saveTo]);

  // prefill from other views (episode "Generate thumbnail", lightbox "Remix", presets)
  useEffect(() => {
    const dr = s.studioDraft;
    if (!dr) return;
    if (dr.prompt) setPrompt(dr.prompt);
    setPreset(dr.preset);
    setAspect(dr.aspect);
    setRefs(dr.refs ?? []);
    if (dr.saveTo) setSaveTo(dr.saveTo);
    setUndo(null);
    box.current?.focus();
  }, [s.studioDraft?.nonce]);

  // a picture's Reference (its panel, here or in the Library): joins the references, and the prompt stays as typed
  useEffect(() => {
    if (!s.studioRef) return;
    takeAsRef(s.studioRef.path);
    box.current?.focus();
  }, [s.studioRef?.nonce]);

  const enhancers: { id: string; name: string }[] | null = studio ? studio.enhancers : null;
  const viaId = enhancers?.some((e) => e.id === via) ? via : enhancers?.[0]?.id ?? "";
  const viaName = enhancers?.find((e) => e.id === viaId)?.name ?? "The helper";
  const pickVia = (id: string) => { setVia(id); try { localStorage.setItem(VIA_KEY, id); } catch {} };
  const [enhModel, setEnhModel] = useModel(viaId);

  const engines: EngineInfo[] = studio?.engines?.length ? studio.engines : CODEX_ONLY;
  const engine = engines.find((e) => e.id === engineRaw) ?? engines[0];
  const pickEngine = (id: string) => { setEngineRaw(id); try { localStorage.setItem(ENGINE_KEY, id); } catch {} };
  const byOf = (j: Job) => (engines.length > 1 ? (j.engine === "google" ? "Google" : "ChatGPT") : undefined);
  const google = engine.id === "google";

  const pending = jobs.filter((j) => j.status === "running" || j.status === "queued" || (j.status === "failed" && Date.now() - +new Date(j.endedAt ?? 0) < 10 * 60_000));

  const addRefs = (paths: string[]) => {
    const next = [...new Set([...refs, ...paths.filter(isImagePath)])];
    if (next.length > MAX_REFS) toast(d, `Up to ${MAX_REFS} references; kept the first ${MAX_REFS}`, true);
    setRefs(next.slice(0, MAX_REFS));
    return next.slice(0, MAX_REFS);
  };
  // the ones after it move up a number, and so do their @s in the prompt; its own @s go with it
  const removeRef = (p: string) => {
    const k = refs.indexOf(p) + 1;
    if (!k) return;
    setRefs(refs.filter((x) => x !== p));
    setPrompt((t) => dropMention(t, k));
    setUndo(null);
  };
  const toggleRef = (p: string) => (refs.includes(p) ? removeRef(p) : addRefs([p]));
  const takeAsRef = (p: string) => {
    const had = refs.indexOf(p) + 1;
    if (had) return toast(d, `Already reference @${had}`);
    if (refs.length >= MAX_REFS) return toast(d, `${MAX_REFS} references is the most. Take one off first`, true);
    const n = addRefs([p]).indexOf(p) + 1;
    if (n) toast(d, `Added as reference @${n}. Type @${n} in the prompt to say what it's for`);
  };

  // @ in the prompt: the menu follows the caret (typing, clicks, arrow keys) and closes once it's out of the @…
  const look = (el: HTMLTextAreaElement) => {
    const m = enhancing ? null : mentionAt(el.value, el.selectionStart ?? 0);
    if (!m || m.start !== shut.current) shut.current = null;
    const open = m && m.start !== shut.current ? m : null;
    if (open) setPicker(false);
    setMention((was) => (was?.start === open?.start && was?.query === open?.query ? was : open));
  };
  const placeMention = (r: { text: string; caret: number }) => {
    setPrompt(r.text);
    setUndo(null);
    setMention(null);
    requestAnimationFrame(() => { const el = box.current; if (el) { el.focus(); el.setSelectionRange(r.caret, r.caret); } });
  };
  const pickMention = (p: string) => {
    const el = box.current;
    if (!mention || !el) return;
    const n = refs.indexOf(p) + 1 || addRefs([p]).indexOf(p) + 1;
    if (n) placeMention(putMention(prompt, mention.start, el.selectionStart ?? mention.start + 1 + mention.query.length, n));
  };
  const closeMention = () => { shut.current = mention?.start ?? null; setMention(null); };
  // a reference's thumbnail: its @n where the caret is (at the end when the prompt isn't being typed in)
  const mentionHere = (n: number) => {
    const el = box.current, at = el && document.activeElement === el ? el.selectionEnd ?? prompt.length : prompt.length;
    placeMention(putMention(prompt, at, at, n));
  };

  const uploadRefs = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith("image/") || isImage(f.name));
    if (!imgs.length) return toast(d, "Only images can be references", true);
    try {
      const up = await uploadTo(OWNER_INBOX, imgs);
      addRefs(up.map((u) => u.path));
      toast(d, `Added ${up.length} reference image${up.length > 1 ? "s" : ""}`);
    } catch (err: any) { toast(d, err.message, true); }
  };

  const go = async () => {
    if (!prompt.trim() || busy || enhancing) return;
    setBusy(true);
    try {
      const outSize = size === "custom" ? custom : size !== "native" ? { w: Number(size.split("x")[0]), h: Number(size.split("x")[1]) } : null;
      await post("/os/api/studio/generate", { prompt, engine: engine.id, preset, aspect, count, refs, saveTo, size: outSize });
      reloadStudio();
      toast(d, `Making ${count === 1 ? "it" : count}, about a minute each${google && refs.length > 3 ? ". Google takes 3 references at most, so it uses the first 3" : ""}`);
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };

  // a thumbnail is wide; the other styles leave the shape as it is
  const pickPreset = (id: string) => { setPreset(id); if (id === "thumbnail") { setAspect("16:9"); setSize("native"); } };
  const describe = !prompt.trim() && refs.length > 0;
  // who Describe or Enhance sends to is picked in Options, and isn't who makes the picture: said beside the button
  const sends = describe ? pictures(refs.length) : refs.length ? `your words and ${pictures(refs.length)}` : "your words";
  const enhance = async () => {
    if (enhancing || (!prompt.trim() && !refs.length)) return;
    setEnhancing(true);
    const before = prompt;
    try {
      const r = await post<{ prompt: string; mode: string; ms: number }>("/os/api/studio/enhance", { prompt, refs, preset, aspect, via: viaId, model: enhModel });
      setUndo(before);
      setPrompt(r.prompt);
      toast(d, `${viaName} ${r.mode === "describe" ? "described the reference" : "rewrote your prompt"} in ${Math.max(1, Math.round(r.ms / 1000))}s`);
      box.current?.focus();
    } catch (e: any) { toast(d, e.message, true); }
    setEnhancing(false);
  };

  const presets: { id: string; label: string }[] = studio?.presets ?? [];
  const aspects: string[] = studio?.aspects ?? ["1:1", "16:9", "9:16", "4:5", "3:2"];
  const shown = useMemo(() => images.filter((a) => !a.meta?.engine), [images]); // Motion's poster frames live in Motion

  // on a phone the modes slide sideways: keep the picked one in sight
  useEffect(() => { document.querySelector('.stu-top .studio-mode [aria-checked="true"]')?.scrollIntoView({ block: "nearest", inline: "center" }); }, [s.studioMode]);

  return (
    <div className="studio">
      <ToolHead className="stu-top"
        title={MODES.find((m) => m.id === s.studioMode)?.label ?? "Images"}>
        <Seg className="studio-mode side-twin" label="Studio tool" value={s.studioMode} onChange={(mode) => d({ type: "studioTools", mode })}
          options={MODES.filter((m) => m.on()).map((m) => ({ id: m.id, label: m.label, title: s.demo ? m.tip.replaceAll(GPU, "the GPU server") : m.tip }))} />
        <div className="grow" />
        {(s.studioMode === "generate" || has("library")) && <Menu label="More" align="end" items={[
          ...(s.studioMode === "generate" ? [3, 4, 5, 6].map((n) => ({ label: `${n} across`, on: cols === n, onClick: () => setCols(n) })) : []),
          ...(s.studioMode === "generate" && has("library") ? ["sep" as const] : []),
          ...(has("library") ? [{ label: "Open the Library", icon: <Images size={13} />, onClick: () => d({ type: "view", view: "library" }) }] : []),
        ]} />}
      </ToolHead>
      {s.studioMode === "tools" ? <ImageTools /> : s.studioMode === "motion" ? <MotionMain /> : s.studioMode === "bay" ? <BayMain /> : s.studioMode === "video" ? <VideoStudio /> : s.studioMode === "voice" ? <VoiceStudio /> : s.studioMode === "songs" ? <SongStudio /> : <>
      <div className="studio-grid">
        {shown.length || pending.length ? (
          <Masonry cols={cols} items={[
            ...pending.map((j) => ({ key: j.id, ratio: ratioOf(j.aspect), node: <JobTile j={j} by={byOf(j)} /> })),
            ...shown.map((a, i) => ({ key: a.path, ratio: a.w && a.h ? a.h / a.w : ratioOf(a.meta?.aspect), node: (
              <div className="tile-wrap">
                <AssetTile a={a} onOpen={() => setOpenIdx(i)} />
                <div className="tile-acts">
                  <IconButton label="Use as a reference" title="Use as a reference" icon={<ImagePlus size={14} />} onClick={() => takeAsRef(a.path)} />
                  <a className="icon-btn" href={assetDownloadUrl(a.path)} download={a.name} aria-label="Download" title="Download"><Download size={14} /></a>
                </div>
              </div>
            ) })),
          ]} />
        ) : (
          <Empty title="No pictures yet">Describe one below. It lands in the Library.</Empty>
        )}
      </div>
      <div className="composer"
        onDragOver={(e) => { if (hasFiles(e) || [...(e.dataTransfer?.types ?? [])].includes("text/asset")) e.preventDefault(); }}
        onDrop={(e) => {
          const asset = e.dataTransfer.getData("text/asset");
          if (asset) {
            e.preventDefault();
            if (!isImagePath(asset)) return toast(d, "Only images can be references", true);
            addRefs([asset]);
            return toast(d, "Added as a reference");
          }
          if (!hasFiles(e)) return;
          e.preventDefault();
          uploadRefs([...e.dataTransfer.files]);
        }}>
        {picker && <RefPicker refs={refs} onToggle={toggleRef} onUpload={() => fileInput.current?.click()} onClose={() => setPicker(false)} />}
        <input ref={fileInput} type="file" accept="image/*" multiple hidden
          onChange={(e) => { if (e.target.files?.length) uploadRefs([...e.target.files]); e.target.value = ""; }} />
        <div className="composer-box">
          {mention && !picker && <MentionMenu query={mention.query} refs={refs} box={box} onPick={pickMention} onClose={closeMention} />}
          {refs.length > 0 && (
            <div className="refs stu-refs">
              {refs.map((r, k) => (
                <div className="ref" key={r}>
                  <button type="button" className="ref-at" aria-label={`Put @${k + 1} in the prompt`} title={`Put @${k + 1} in the prompt`} onMouseDown={(e) => e.preventDefault()} onClick={() => mentionHere(k + 1)}><img src={thumbUrl(r, 120)} alt="" /></button>
                  <span className="ref-n num">@{k + 1}</span>
                  <button type="button" onClick={() => removeRef(r)} aria-label={`Remove reference @${k + 1}`} title="Remove reference"><X size={10} /></button>
                </div>
              ))}
              {refs.length < MAX_REFS && (
                <button type="button" className="ref add" aria-label="Add another reference" title="Add another reference" onClick={() => setPicker(true)}><Plus size={14} /></button>
              )}
            </div>
          )}
          <textarea
            ref={box} value={prompt} rows={2} readOnly={enhancing} aria-label="Prompt"
            onChange={(e) => { setPrompt(e.target.value); setUndo(null); look(e.target); }}
            onSelect={(e) => look(e.currentTarget)} onBlur={() => setMention(null)}
            placeholder={refs.length ? "What to make from it. Type @ to name one, or press Describe to recreate it" : "Describe the picture. Type @ to add a reference"}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } }}
            onPaste={(e) => {
              const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
              if (!files.length) return;
              e.preventDefault();
              const stamp = Date.now();
              uploadRefs(files.map((f, i) => new File([f], `pasted-${stamp}-${i}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type })));
            }}
          />
          <div className="composer-bar stu-bar">
            <Button pressed={picker} icon={<ImagePlus size={13} />} title={google ? "Add pictures to work from (Google uses up to 3)" : "Add pictures to work from"} onClick={() => setPicker(!picker)}>
              Reference{refs.length ? ` · ${refs.length}` : ""}
            </Button>
            <PopButton label="Options" icon={<SlidersHorizontal size={13} />} width={400} text={[engines.length > 1 && engine.label, preset !== "none" && presets.find((x) => x.id === preset)?.label, SHAPE[aspect] ?? aspect, count > 1 && `${count} pictures`].filter(Boolean).join(" · ")}>
              {engines.length > 1 && <Field group label="Who makes it"><Seg label="Who makes it" value={engine.id} onChange={pickEngine} options={engines.map((e) => ({ id: e.id, label: e.label, title: ENGINE_TIPS[e.id] ?? e.label }))} /></Field>}
              <Field label="Style"><select className="select" value={preset} onChange={(e) => pickPreset(e.target.value)} title={PRESET_TIPS[preset]}>{presets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>
              <Field label="Shape"><select className="select" value={aspect} onChange={(e) => { setAspect(e.target.value); setSize("native"); }} title={ASPECT_TIPS[aspect]}>{aspects.map((a) => <option key={a} value={a}>{SHAPE[a] ?? a} ({a})</option>)}</select></Field>
              <Field label={<>Exact size<span className="help">{google ? "Google" : "ChatGPT"} picks its own size, then the OS crops and resizes to this.{google ? " Google's original, with its made-with-AI label, is kept beside it." : ""}</span></>}>
                <select className="select" value={size} onChange={(e) => setSize(e.target.value)}>
                  <option value="native">As it comes</option>
                  {(OUT_SIZES[aspect] ?? []).map(([n, w, h]) => <option key={n} value={`${w}x${h}`}>{n} ({w}×{h})</option>)}
                  <option value="custom">Custom…</option>
                </select></Field>
              {size === "custom" && <span className="studio-custom" title="In pixels. Another shape gets cropped to fill.">
                <input className="input num" type="number" min={16} max={8192} value={custom.w} onChange={(e) => setCustom({ ...custom, w: Number(e.target.value) })} aria-label="Width" /> ×
                <input className="input num" type="number" min={16} max={8192} value={custom.h} onChange={(e) => setCustom({ ...custom, h: Number(e.target.value) })} aria-label="Height" />
              </span>}
              <Field group label="How many"><Seg label="How many" value={String(count)} onChange={(n) => setCount(Number(n))} options={[1, 2, 3, 4].map((n) => ({ id: String(n), label: String(n), title: `About ${n} min` }))} /></Field>
              <Field label="Save into"><select className="select" value={saveTo} onChange={(e) => setSaveTo(e.target.value)}>
                {!folders.some((f) => f.path === saveTo) && saveTo && <option value={saveTo}>{folderLabel(saveTo, projects)}</option>}
                {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
              </select></Field>
              <Field group label="Enhanced by">
                <HelperPick className="select" via={viaId} onVia={pickVia} model={enhModel} onModel={setEnhModel} helpers={enhancers} title="Who rewrites the prompt" none="No helper can rewrite prompts here. Sign in Codex in Settings → Sign-ins, or give an agent a key." /></Field>
            </PopButton>
            {(prompt || refs.length > 0) && <IconButton label="Clear the prompt" title="Clear" icon={<RotateCcw size={13} />} onClick={() => { setPrompt(""); setRefs([]); setPreset("none"); setUndo(null); setMention(null); }} />}
            <span className="grow" />
            <span className="dim small">On your {google ? "Google AI" : "ChatGPT"} plan</span>
            <div className="composer-actions">
            {undo !== null && !enhancing && (
              <Button kind="ghost" icon={<Undo2 size={13} />} title="Put your original prompt back" onClick={() => { setPrompt(undo); setUndo(null); }}>Undo</Button>
            )}
            <Button disabled={enhancing || !viaId || (!prompt.trim() && !refs.length)} onClick={enhance} icon={enhancing ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
              title={!viaId ? "No helper can rewrite prompts here. Sign in Codex in Settings → Sign-ins, or give an agent a key." : describe ? `${viaName} describes the reference as a prompt to recreate it` : `${viaName} rewrites your prompt, keeping your intent`}>
              {enhancing ? (describe ? "Describing…" : "Rewriting…") : describe ? "Describe" : "Enhance"}
            </Button>
            <Button kind="primary" disabled={!prompt.trim() || busy || enhancing} onClick={go} title="⌘↵">
              Make it <ArrowUp size={13} />
            </Button>
            </div>
          </div>
          {viaId && <p className="field-hint bar-note">{describe ? "Describe" : "Enhance"} sends {sends} to {viaName}.</p>}
        </div>
      </div>
      </>}
      {openIdx !== null && shown[openIdx] && <Lightbox items={shown} index={openIdx} onIndex={setOpenIdx} onClose={() => setOpenIdx(null)} />}
    </div>
  );
}
