// Studio → Motion: describe a motion graphic, pick the engine (Remotion or HyperFrames), who writes it (Claude or
// Codex, on which model), the shape and the length. The model writes a Field Manual composition in the job's own
// folder and it opens in the Edit Bay (studio-bay.tsx): played live from its code, notes on frames, sent back for the
// next version, rendered to the Library when it's right. server/motion.ts
import { useEffect, useRef, useState } from "react";
import { ArrowUp, ImagePlus, Plus, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { folderLabel, useProjects, useSaveFolders, useScopedFolder } from "../lib/projects";
import { motionFile, motionOver, post, thumbUrl, type MotionJob, type MotionRun, type MotionState, type MotionStatus } from "../lib/api";
import { ago } from "../lib/format";
import { uploadTo, isImage, hasFiles } from "../lib/upload";
import { onDemoChange } from "../lib/demo-mode";
import { Button, Empty, Field, IconButton, Seg } from "../components/ui";
import { PopButton } from "./content/common";
import "./studio-parts.css";
import { LogoLoader } from "../components/Logo";
import { HelperPick } from "../components/HelperPick";
import { RefPicker, MAX_REFS } from "../components/RefPicker";
import { OWNER_INBOX } from "../lib/instance";

export const SHAPE_NAME: Record<string, string> = { "16:9": "Wide", "9:16": "Tall", "1:1": "Square" };
const STATUS: Record<MotionStatus, string> = {
  queued: "Waiting", preparing: "Getting ready", writing: "Writing", building: "Building", ready: "Ready to review", rendering: "Rendering", saving: "Saving", done: "Rendered", failed: "Didn't work", canceled: "Canceled",
};
const ENGINE: Record<string, string> = { remotion: "Remotion", hyperframes: "HyperFrames" };
// style = the name of the engine's own style (its skill's motion.json), or nothing for the Field Manual
const engineTip = (id: string, style?: string | null) => id === "remotion"
  ? `Written as React. Best for anything built from the ${style || "Field Manual"} motifs`
  : `Written as one web page${style ? `, in the ${style} style` : ""}`;
const SHAPE_TIPS: Record<string, string> = { "16:9": "1920×1080, YouTube and slides", "9:16": "1080×1920, Shorts, Reels and Stories", "1:1": "1080×1080, feed posts" };
// Claude on Opus or Codex on GPT-6-Astra unless the owner picks otherwise; remembered for Motion only
const DEFAULT_MODEL: Record<string, string> = { claude: "opus", codex: "gpt-6-astra" };
const HELPER: Record<string, string> = { claude: "Claude", codex: "Codex" };
const load = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const dotOf = (r?: MotionRun) => (!r ? "" : r.status === "done" || r.status === "ready" ? "available" : r.status === "failed" ? "blocked" : r.status === "canceled" ? "offline" : "working");

// A draft handed over from elsewhere (Content → YouTube downloads' "Use in Motion"): the composer takes it when it
// mounts, or right away if it's already open.
let seeded: { prompt: string; refs: string[] } | null = null;
onDemoChange(() => { seeded = null; });
export function seedMotion(draft: { prompt: string; refs: string[] }) {
  seeded = draft;
  window.dispatchEvent(new Event("bwos:motion-seed"));
}

const NO_WRITER = "Motion needs Codex or Claude signed in on this OS to write it (Settings → Sign-ins). A crew agent can't: the job is editing the composition's files.";
function useWriter(helpers: { id: string }[]) {
  const [via, setVia] = useState(() => load("bwos.motion.via", "claude"));
  const [models, setModels] = useState<Record<string, string>>(() => { try { return JSON.parse(load("bwos.motion.models", "{}")); } catch { return {}; } });
  const id = helpers.some((h) => h.id === via) ? via : helpers[0]?.id ?? "claude";
  return {
    via: id, model: models[id] ?? DEFAULT_MODEL[id] ?? "",
    setVia: (v: string) => { setVia(v); keep("bwos.motion.via", v); },
    setModel: (m: string) => { const next = { ...models, [id]: m }; setModels(next); keep("bwos.motion.models", JSON.stringify(next)); },
  };
}

// Side panel: every motion job, newest first
export function MotionSide({ label = "Motion" }: { label?: string }) {
  const { s, d } = useStore();
  const { motion } = useData();
  const jobs = motion?.jobs ?? [];
  return (
    <>
      <div className="side-section"><span className="label">{label}</span></div>
      <button className={`row ${s.studioMode === "motion" ? "selected" : ""}`} title="Describe a new motion graphic" onClick={() => d({ type: "studioMotion", id: null })}>
        <Plus size={13} /> <span className="ellipsis">New motion graphic</span>
      </button>
      {jobs.slice(0, 15).map((j) => {
        const r = j.runs.at(-1);
        return (
          <button key={j.id} className={`row ${s.studioMode === "bay" && s.motionJob === j.id ? "selected" : ""}`} onClick={() => d({ type: "studioBay", id: j.id })}
            title={`${j.prompt}\n${SHAPE_NAME[j.aspect] ?? j.aspect}, ${j.seconds} seconds, version ${j.runs.length}. ${r ? STATUS[r.status] : ""}${r?.error ? `\n${r.error.split("\n")[0]}` : ""}`}>
            <span className={`dot ${dotOf(r)}`} />
            <span className="ellipsis">{j.prompt}</span>
          </button>
        );
      })}
    </>
  );
}

// The list and the composer. A job opens in the Edit Bay (studio-bay.tsx): watch it live, notes on frames, render.
export function MotionMain() {
  const { motion } = useData();
  return (
    <div className="motion">
      <div className="motion-list">
        {motion?.jobs.length ? (
          <div className="motion-grid">{motion.jobs.map((j) => <JobCard key={j.id} j={j} />)}</div>
        ) : <Empty title="No motion graphics yet">Describe one below. It plays in the Edit Bay before anything is rendered.</Empty>}
      </div>
      <NewMotion m={motion} hidden={false} />
    </div>
  );
}

function JobCard({ j }: { j: MotionJob }) {
  const { d } = useStore();
  const r = j.runs.at(-1);
  const shown = [...j.runs].reverse().find((x) => x.posterFile);
  return (
    <button className="motion-card" title={j.prompt} onClick={() => d({ type: "studioBay", id: j.id })}>
      <div className="motion-thumb">
        {shown && <img src={motionFile(j.id, shown.posterFile!)} alt="" loading="lazy" />}
        {r && !motionOver(r) && (
          <div className="motion-thumb-state">
            <LogoLoader size={30} title={STATUS[r.status]} />
            <span className="label">{STATUS[r.status]}{r.status === "rendering" && r.progress !== null ? ` · ${r.progress}%` : ""}</span>
          </div>
        )}
        {r && !shown && motionOver(r) && <div className="motion-thumb-state"><span className={`need-state ${r.status === "failed" ? "alert" : ""}`}>{STATUS[r.status]}</span></div>}
      </div>
      <div className="motion-card-meta">
        <div className="list-row-title ellipsis">{j.prompt}</div>
        <div className="list-row-meta" title={`${ENGINE[j.engine]}, version ${j.runs.length}`}>{j.seconds} s · {ago(j.createdAt)}</div>
      </div>
    </button>
  );
}

// The composer for a new job (kept mounted while a job is open, so a half-written idea survives)
function NewMotion({ m, hidden }: { m: MotionState | null; hidden: boolean }) {
  const { d } = useStore();
  const { reloadMotion } = useData();
  const { projects } = useProjects();
  const [prompt, setPrompt] = useState("");
  const [engine, setEngine] = useState(() => load("bwos.motion.engine", "remotion"));
  const [aspect, setAspect] = useState(() => load("bwos.motion.aspect", "16:9"));
  const [seconds, setSeconds] = useState(() => Number(load("bwos.motion.seconds", "6")) || 6);
  const [saveTo, setSaveTo] = useState(() => load("bwos.motion.saveTo", ""));
  const [refs, setRefs] = useState<string[]>([]);
  const folders = useSaveFolders();
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const w = useWriter(m?.helpers ?? []);
  useEffect(() => { keep("bwos.motion.engine", engine); keep("bwos.motion.aspect", aspect); keep("bwos.motion.seconds", String(seconds)); keep("bwos.motion.saveTo", saveTo); }, [engine, aspect, seconds, saveTo]);
  useEffect(() => {
    const take = () => { if (!seeded) return; setPrompt(seeded.prompt); setRefs(seeded.refs.slice(0, MAX_REFS)); seeded = null; };
    take();
    window.addEventListener("bwos:motion-seed", take);
    return () => window.removeEventListener("bwos:motion-seed", take);
  }, []);

  // scoped to a project: its Assets/Motion (a pick lasts until the scope changes)
  const [target, setTarget] = useScopedFolder("Motion", saveTo || m?.saveTo || "Inbox/Studio/Motion", setSaveTo);
  const eng = m?.engines.find((e) => e.id === engine);
  const max = m?.maxSeconds ?? 60;
  const okSeconds = seconds >= 1 && seconds <= max;
  const addRefs = (paths: string[]) => {
    const next = [...new Set([...refs, ...paths.filter(isImage)])];
    if (next.length > MAX_REFS) toast(d, `Up to ${MAX_REFS} references; kept the first ${MAX_REFS}`, true);
    setRefs(next.slice(0, MAX_REFS));
  };
  const uploadRefs = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith("image/") || isImage(f.name));
    if (!imgs.length) return toast(d, "Only images can be references", true);
    try { addRefs((await uploadTo(OWNER_INBOX, imgs)).map((u) => u.path)); } catch (e: any) { toast(d, e.message, true); }
  };
  const go = async () => {
    if (!prompt.trim() || busy || !okSeconds || eng?.ok === false) return;
    setBusy(true);
    try {
      const j = await post<MotionJob>("/os/api/studio/motion", { prompt, engine, aspect, seconds, refs, saveTo: target, via: w.via, model: w.model });
      setPrompt("");
      setRefs([]);
      reloadMotion();
      d({ type: "studioBay", id: j.id });
      toast(d, `${HELPER[w.via] ?? w.via} is writing it. It plays here before anything is rendered.`);
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  const installRemotion = async () => { try { await post("/os/api/studio/motion/prepare"); reloadMotion(); } catch (e: any) { toast(d, e.message, true); } };
  const rem = m?.remotion;

  return (
    <div className="composer" style={hidden ? { display: "none" } : undefined}
      onDragOver={(e) => { if (hasFiles(e) || [...(e.dataTransfer?.types ?? [])].includes("text/asset")) e.preventDefault(); }}
      onDrop={(e) => {
        const asset = e.dataTransfer.getData("text/asset");
        if (asset) { e.preventDefault(); return isImage(asset) ? addRefs([asset]) : toast(d, "Only images can be references", true); }
        if (hasFiles(e)) { e.preventDefault(); uploadRefs([...e.dataTransfer.files]); }
      }}>
      {picker && <RefPicker refs={refs} onToggle={(p) => (refs.includes(p) ? setRefs(refs.filter((x) => x !== p)) : addRefs([p]))} onUpload={() => fileInput.current?.click()} onClose={() => setPicker(false)} />}
      <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files?.length) uploadRefs([...e.target.files]); e.target.value = ""; }} />
      <div className="composer-box">
        {refs.length > 0 && (
          <div className="refs stu-refs">
            {refs.map((r) => (
              <div className="ref" key={r}>
                <img src={thumbUrl(r, 120)} alt="" />
                <button type="button" onClick={() => setRefs(refs.filter((x) => x !== r))} aria-label="Remove this reference" title="Remove reference"><X size={10} /></button>
              </div>
            ))}
            {refs.length < MAX_REFS && <button type="button" className="ref add" aria-label="Add another reference" title="Add another reference" onClick={() => setPicker(true)}><Plus size={14} /></button>}
          </div>
        )}
        <textarea data-draft="" aria-label="Describe the motion graphic" value={prompt} rows={2} maxLength={m?.maxText ?? 4000} onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe the motion graphic, like a title card with my name"
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } }}
          onPaste={(e) => {
            const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
            if (!files.length) return;
            e.preventDefault();
            const stamp = Date.now();
            uploadRefs(files.map((f, i) => new File([f], `pasted-${stamp}-${i}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type })));
          }} />
        <div className="composer-bar">
          <Button pressed={picker} icon={<ImagePlus size={13} />} title="Add pictures it can see and use" onClick={() => setPicker(!picker)}>
            Reference{refs.length ? ` · ${refs.length}` : ""}
          </Button>
          <PopButton label="Options" icon={<SlidersHorizontal size={13} />} width={400} text={`${SHAPE_NAME[aspect] ?? aspect} · ${seconds} s · ${HELPER[w.via] ?? w.via}`}>
            <Field group label="Shape"><Seg label="Shape" value={aspect} onChange={setAspect}
              options={(m?.shapes.map((x) => x.id) ?? ["16:9", "9:16", "1:1"]).map((a) => ({ id: a, label: SHAPE_NAME[a] ?? a, title: SHAPE_TIPS[a] }))} /></Field>
            <Field label="Seconds" error={okSeconds ? undefined : `From 1 to ${max}`}><input className="input num motion-secs" type="number" min={1} max={max} step={1} value={seconds} onChange={(e) => setSeconds(Number(e.target.value))} /></Field>
            <Field group label="Made with"><Seg label="Made with" value={engine} onChange={setEngine}
              options={(m?.engines ?? [{ id: "remotion", ok: true, why: null }, { id: "hyperframes", ok: true, why: null }]).map((e) => (
                { id: e.id, label: ENGINE[e.id], disabled: !e.ok, title: e.ok ? engineTip(e.id, "style" in e ? e.style : null) : `Not available here: ${e.why}` }))} /></Field>
            <Field group label="Who writes it"><HelperPick className="select" via={w.via} onVia={w.setVia} model={w.model} onModel={w.setModel} helpers={m ? m.helpers : null} title="Who writes it" none={NO_WRITER} /></Field>
            <Field label="Save into"><select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
              {!folders.some((f) => f.path === target) && <option value={target}>{folderLabel(target, projects)}</option>}
              {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
            </select></Field>
          </PopButton>
          {(prompt || refs.length > 0) && <IconButton label="Clear the prompt" title="Clear" icon={<RotateCcw size={13} />} onClick={() => { setPrompt(""); setRefs([]); }} />}
          <span className="grow" />
          {!!m?.helpers.length && <span className="dim small">{w.via === "codex" ? "On your ChatGPT plan" : w.via === "claude" ? "On your Claude plan" : `${m.helpers.find((h) => h.id === w.via)?.name ?? "The helper"} writes it`}</span>}
          <div className="composer-actions">
            <Button kind="primary" disabled={!prompt.trim() || busy || !okSeconds || eng?.ok === false || !m?.helpers.length} onClick={go}
              title={m && !m.helpers.length ? NO_WRITER : !okSeconds ? `From 1 to ${max} seconds` : "⌘↵"}>
              Make it <ArrowUp size={13} />
            </Button>
          </div>
        </div>
      </div>
      {engine === "remotion" && rem && rem.state !== "ready" && (
        <div className="motion-note">
          {rem.state === "installing" ? <>Setting up Remotion: {rem.step ?? "working"}…</>
            : rem.state === "failed" ? <><span className="alert-text">Remotion didn't install: {rem.error}</span><Button size="sm" onClick={installRemotion}>Try again</Button></>
            : <>The first one sets up Remotion on this machine: about 500 MB, a minute or two.<Button size="sm" onClick={installRemotion}>Install now</Button></>}
        </div>
      )}
    </div>
  );
}
