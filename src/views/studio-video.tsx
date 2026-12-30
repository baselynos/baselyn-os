// Studio → Video (server/video.ts): a prompt, and for some models a start image from the Library, becomes a short clip.
// Local models are free (ComfyUI on your own GPU: Helios' 3090 Ti); Grok Imagine runs on the owner's xAI sign-in
// (never the API key); Higgsfield models cost money, so the price for exactly these
// settings is asked for as they change and shown on the button, and Make sends that price back: the server refuses if
// it's gone up or the month's cap would be passed. The month's spend and the cap are on the side.
import { useEffect, useMemo, useRef, useState } from "react";
import { Clapperboard, Download, ImagePlus, Loader2, SlidersHorizontal, X } from "lucide-react";
import { api, assetUrl, post, put, thumbUrl } from "../lib/api";
import { folderLabel, useProjects, useSaveFolders, useScopedFolder } from "../lib/projects";
import { toast, useStore } from "../lib/store";
import { useData } from "../lib/data";
import { elapsed } from "../lib/format";
import { isDemo } from "../lib/demo-mode";
import { uploadTo, isImage } from "../lib/upload";
import { RefPicker } from "../components/RefPicker";
import { Button, Empty, EmptyLine, Field, Sec, Seg } from "../components/ui";
import { PopButton } from "./content/common";
import "./studio-parts.css";

type Model = { id: string; name: string; engine: "local" | "higgsfield" | "xai"; note: string; seconds: number[]; aspects: string[]; resolutions: string[]; audio: "always" | "never" | "optional"; image: boolean; imageSetsShape?: boolean };
type Money = { month: string; spent: number; cap: number; left: number };
type Status = { models: Model[]; local: { ok: boolean; error?: string } | null; higgsfield: { ok: boolean } | null; xai?: { ok: boolean; signedIn: boolean; error?: string } | null; money: Money; limits: { maxPrompt: number } };
type Job = {
  id: string; title: string; prompt: string; model: string; engine: string; seconds: number; aspect: string; resolution: string; audio: boolean; image: string | null; seed: number | null;
  status: "queued" | "running" | "saving" | "done" | "failed" | "canceled"; queuePosition: number | null; usd: number; credits: number | null;
  createdAt: string; startedAt: string | null; endedAt: string | null; error: string | null; output: string | null;
  saveTries?: number; // made, and the save is being tried again
};
type Price = { usd: number; credits: number | null; free: boolean; over?: boolean } & Money;

const load = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const open = (j: Job) => j.status === "queued" || j.status === "running" || j.status === "saving";
const usd = (n: number) => `$${n.toFixed(2)}`;
const SHAPE_NAME: Record<string, string> = { "16:9": "Wide", "9:16": "Tall", "1:1": "Square", "4:3": "Classic", "3:4": "Portrait", "21:9": "Cinema" };
const SHAPE_TIPS: Record<string, string> = { "16:9": "16:9, YouTube", "9:16": "9:16, Reels, Shorts and TikTok" };

export function VideoStudio() {
  const { d } = useStore();
  const { bumpLibrary } = useData();
  const { projects } = useProjects();
  const [st, setSt] = useState<Status | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [prompt, setPrompt] = useState(() => load("bwos.video.prompt", ""));
  const [modelId, setModelId] = useState(() => load("bwos.video.model", "ltx-2.5"));
  const [seconds, setSeconds] = useState(() => Number(load("bwos.video.seconds", "5")) || 5);
  const [aspect, setAspect] = useState(() => load("bwos.video.aspect", "16:9"));
  const [resolution, setResolution] = useState(() => load("bwos.video.resolution", "720p"));
  const [audio, setAudio] = useState(() => load("bwos.video.audio", "1") === "1");
  const [image, setImage] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [title, setTitle] = useState("");
  const [savedTo, setSavedTo] = useState(() => load("bwos.video.saveTo", "Inbox/Studio/Video"));
  const [saveTo, setSaveTo] = useScopedFolder("Video", savedTo, setSavedTo); // scoped: the project's Assets/Video
  const folders = useSaveFolders();
  const [price, setPrice] = useState<Price | null>(null);
  const [pricing, setPricing] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [capEdit, setCapEdit] = useState<string | null>(null);
  const [quote, setQuote] = useState(0); // bumped to ask for the price again (after a run, or a new cap)
  const fileInput = useRef<HTMLInputElement>(null);

  const models = st?.models ?? [];
  const m = models.find((x) => x.id === modelId) ?? models[0] ?? null;
  // a pick that isn't offered here (a Higgsfield model with no key, say) moves to the first one that is
  useEffect(() => { if (m && m.id !== modelId) setModelId(m.id); }, [m?.id]);
  // keep the settings inside what the model offers
  useEffect(() => {
    if (!m) return;
    if (!m.seconds.includes(seconds)) setSeconds(m.seconds.includes(5) ? 5 : m.seconds[0]);
    if (!m.aspects.includes(aspect)) setAspect(m.aspects[0]);
    if (!m.resolutions.includes(resolution)) setResolution(m.resolutions.includes("720p") ? "720p" : m.resolutions[0]);
    if (!m.image) { if (image) setImage(null); setPicker(false); }
  }, [m?.id]);
  const paid = m?.engine === "higgsfield";
  // a picture counts only for a model that takes one (a pick or an upload that lands after switching to LTX doesn't)
  const start = m?.image ? image : null;
  const followsImage = !!start && !!m?.imageSetsShape; // Seedance and Kling take the picture's shape
  const settings = { model: m?.id, prompt: prompt.trim(), seconds, aspect, resolution, audio, image: start ?? undefined };
  const key = JSON.stringify(settings);

  const refresh = () => api<{ status: Status; jobs: Job[] }>("/os/api/studio/video").then((r) => { setSt(r.status); setJobs(r.jobs); return r; });
  useEffect(() => { refresh().catch((e) => toast(d, e.message, true)); }, []);
  const waiting = jobs.some(open);
  const doneIds = useRef(new Set<string>());
  useEffect(() => { doneIds.current = new Set(jobs.filter((j) => j.status === "done").map((j) => j.id)); }, []);
  useEffect(() => {
    if (isDemo()) return;
    const t = setInterval(() => {
      refresh().then((r) => { const done = r.jobs.filter((j) => j.status === "done").map((j) => j.id); if (done.some((id) => !doneIds.current.has(id))) { doneIds.current = new Set(done); bumpLibrary(); } }).catch(() => {});
    }, waiting ? 4000 : 15_000);
    return () => clearInterval(t);
  }, [waiting]);
  useEffect(() => {
    keep("bwos.video.prompt", prompt); keep("bwos.video.model", modelId); keep("bwos.video.seconds", String(seconds)); keep("bwos.video.aspect", aspect);
    keep("bwos.video.resolution", resolution); keep("bwos.video.audio", audio ? "1" : "0"); keep("bwos.video.saveTo", savedTo);
  }, [prompt, modelId, seconds, aspect, resolution, audio, savedTo]);

  // the price for exactly these settings: asked for a moment after they stop changing; only the latest answer counts
  const asked = useRef(0);
  useEffect(() => {
    setPriceError(null);
    if (!m || !paid || !settings.prompt) { setPrice(null); return; }
    const n = ++asked.current;
    setPricing(true);
    const t = setTimeout(() => {
      post<Price>("/os/api/studio/video/estimate", settings)
        .then((p) => { if (n === asked.current) setPrice(p); })
        .catch((e) => { if (n === asked.current) { setPrice(null); setPriceError(e.message); } })
        .finally(() => { if (n === asked.current) setPricing(false); });
    }, 600);
    return () => clearTimeout(t);
  }, [key, paid, quote]);

  // the month's money is always the server's live total (a run sent or refunded since the price came moves it)
  const money = st?.money ?? null;
  const over = !!price && !!money && Math.round((money.spent + price.usd) * 1000) / 1000 > money.cap;
  const ready = !!m && !!prompt.trim() && !busy && (!paid || (!!price && !pricing && !over));
  const make = async () => {
    if (!ready || !m) return;
    setBusy(true);
    try {
      const j = await post<Job>("/os/api/studio/video", { ...settings, title: title.trim() || undefined, saveTo, confirmUsd: paid ? price!.usd : undefined });
      setJobs((x) => [j, ...x.filter((y) => y.id !== j.id)]);
      toast(d, paid ? `Sent to Higgsfield · ${usd(j.usd)}` : m?.engine === "xai" ? "Sent to xAI · on your sign-in" : "Sent to your GPU · free");
      refresh().catch(() => {});
      if (paid) setQuote((n) => n + 1);
    } catch (e: any) {
      toast(d, e.message, true);
      if (paid) setQuote((n) => n + 1); // a price that moved shows its new number
    } finally { setBusy(false); }
  };
  const cancel = async (j: Job) => {
    try { await post(`/os/api/studio/video/${j.id}/cancel`); refresh().catch(() => {}); } catch (e: any) { toast(d, e.message, true); }
  };
  const saveCap = async () => {
    try { await put("/os/api/studio/video/cap", { capUsd: Number(capEdit) }); setCapEdit(null); refresh().catch(() => {}); setQuote((n) => n + 1); } catch (e: any) { toast(d, e.message, true); }
  };
  const again = (j: Job) => {
    setPrompt(j.prompt); setModelId(j.model); setSeconds(j.seconds); if (j.aspect !== "image") setAspect(j.aspect); setResolution(j.resolution); setAudio(j.audio); setImage(j.image);
    toast(d, "Loaded that clip's settings");
  };
  const upload = async (files: FileList | null) => {
    const f = [...(files ?? [])].find((x) => isImage(x.name));
    if (!f) return;
    try { const [u] = await uploadTo("Inbox/Studio/Images", [f]); setImage(u.path); setPicker(false); bumpLibrary(); } catch (e: any) { toast(d, e.message, true); }
  };
  // every clip on the way stays on the page (its status and Cancel), plus the newest 12 finished
  const shown = useMemo(() => { let ended = 0; return jobs.filter((j) => open(j) || ended++ < 12); }, [jobs]);
  const nameOf = (id: string) => models.find((x) => x.id === id)?.name ?? id;
  const free = models.filter((x) => x.engine === "local"), plan = models.filter((x) => x.engine === "xai"), pay = models.filter((x) => x.engine === "higgsfield");

  if (st && !models.length) return <div className="voice"><Empty title="Nothing here makes video yet">Connect your own GPU, your xAI sign-in or Higgsfield in the server's settings (studio.video).</Empty></div>;
  return (
    <div className="voice">
      {st?.xai && !st.xai.ok && <div className="banner alert"><span>{st.xai.signedIn === false ? "xAI isn't signed in on Hermes, so Grok Imagine is off. Sign in on the VM with hermes auth add xai-oauth. Video never uses the xAI API key." : st.xai.error ?? "The xAI helper isn't answering."}</span> <Button size="sm" onClick={() => refresh().catch((e) => toast(d, e.message, true))}>Check now</Button></div>}
      {st?.local && !st.local.ok && <div className="banner alert"><span>{st.local.error ?? "The GPU isn't answering"}. The free models are off until it's back.</span> <Button size="sm" onClick={() => refresh().catch((e) => toast(d, e.message, true))}>Check now</Button></div>}
      {picker && m?.image && <RefPicker refs={image ? [image] : []} onToggle={(p) => { setImage(image === p ? null : p); setPicker(false); }} onUpload={() => fileInput.current?.click()} onClose={() => setPicker(false)} />}
      <input ref={fileInput} type="file" accept="image/*" hidden onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
      <div className="composer-box maker">
        {m?.image && image && <div className="refs stu-refs"><div className="ref"><img src={thumbUrl(image, 120)} alt="" title={`Starts from ${image.split("/").pop()}`} /><button type="button" aria-label="Start from the words only" title="Start from the words only" onClick={() => setImage(null)}><X size={10} /></button></div></div>}
        <textarea data-draft="" rows={4} aria-label="Describe the clip" value={prompt} maxLength={st?.limits.maxPrompt ?? 2500} onChange={(e) => setPrompt(e.target.value)}
          placeholder="Describe the clip, like a slow push-in on a small robot waving in a sunny workshop"
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); make(); } }} />
        <div className="composer-bar">
          <PopButton label="Options" icon={<SlidersHorizontal size={13} />} width={400} text={[m?.name, `${seconds} s`, followsImage ? "the picture's shape" : (SHAPE_NAME[aspect] ?? aspect).toLowerCase()].filter(Boolean).join(" · ")}>
            <Field label="Model" hint={m?.note}><select className="select" value={m?.id ?? ""} onChange={(e) => setModelId(e.target.value)}>
              {free.length > 0 && <optgroup label="On your GPU · free">{free.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>}
              {plan.length > 0 && <optgroup label="xAI · on your sign-in, no per-clip cost">{plan.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>}
              {pay.length > 0 && <optgroup label="Higgsfield · paid per second">{pay.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</optgroup>}
            </select></Field>
            {m && <>
              <Field group label="Seconds"><Seg label="Seconds" value={String(seconds)} onChange={(v) => setSeconds(Number(v))} options={m.seconds.map((s) => ({ id: String(s), label: String(s) }))} /></Field>
              {!followsImage && m.aspects.length > 1 && <Field group label="Shape"><Seg label="Shape" value={aspect} onChange={setAspect} options={m.aspects.map((a) => ({ id: a, label: SHAPE_NAME[a] ?? a, title: SHAPE_TIPS[a] ?? a }))} /></Field>}
              {m.resolutions.length > 1 && <Field group label="Resolution"><Seg label="Resolution" value={resolution} onChange={setResolution} options={m.resolutions.map((r) => ({ id: r, label: r }))} /></Field>}
              {m.audio === "optional" ? <label className="pop-check"><input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} /> With sound</label>
                : <p className="field-hint">{m.audio === "always" ? "It makes its own sound." : "It's silent."}</p>}
            </>}
            <Field label="Title"><input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="Names the file (optional)" /></Field>
            <Field label="Save into"><select className="select" value={saveTo} onChange={(e) => setSaveTo(e.target.value)}>
              {!folders.some((f) => f.path === saveTo) && <option value={saveTo}>{folderLabel(saveTo, projects)}</option>}
              {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
            </select></Field>
          </PopButton>
          {m?.image && !image && <Button kind="ghost" icon={<ImagePlus size={13} />} onClick={() => setPicker(true)}>Start from a picture</Button>}
          <span className="grow" />
          {m?.engine === "xai" && <span className="small dim">On your xAI sign-in, no cost a clip</span>}
          {paid && <span className={`small ${over || priceError ? "alert-text" : "dim"}`}>
            {priceError ?? (price ? `${price.credits !== null ? `${price.credits} credits · ` : ""}${over ? "over this month's cap" : money ? `${usd(money.left)} left this month` : ""}` : "Higgsfield's price for exactly these settings")}
          </span>}
          <Button kind="primary" disabled={!ready} onClick={make} icon={busy ? <Loader2 size={13} className="spin" /> : <Clapperboard size={13} />}
            title={paid && over ? "That would pass this month's cap" : paid && !price ? "Waiting for the price" : undefined}>
            {busy ? "Sending…" : m?.engine === "xai" ? "Make it · on xAI" : !paid ? "Make it · free" : pricing || !price ? "Make it · pricing…" : `Make it · ${usd(price.usd)}`}
          </Button>
        </div>
      </div>

      {(shown.length > 0 || (money && pay.length > 0)) && <section>
        <Sec label="Clips" right={money && pay.length > 0 && (capEdit === null
          ? <Button kind="ghost" size="sm" onClick={() => setCapEdit(String(money.cap))} title="Change the month's cap on paid clips"><span className="mono">{usd(money.spent)} of the {usd(money.cap)} cap this month</span></Button>
          : <span className="video-cap"><label className="small" htmlFor="video-cap">Cap a month, $</label><input id="video-cap" className="input num" inputMode="decimal" value={capEdit} onChange={(e) => setCapEdit(e.target.value.replace(/[^\d.]/g, ""))} onKeyDown={(e) => { if (e.key === "Enter") saveCap(); if (e.key === "Escape") setCapEdit(null); }} autoFocus /><Button size="sm" onClick={saveCap}>Set</Button></span>)} />
        <div className="panel">
          {!shown.length && <EmptyLine>No clips yet.</EmptyLine>}
          {shown.map((j) => (
            <div key={j.id} className="made">
              <div className="list-row">
                <span className={`dot ${open(j) ? "working" : j.status === "failed" ? "blocked" : "available"}`} />
                <span className="list-row-main"><span className="list-row-title ellipsis" title={j.prompt}>{j.title}</span>
                  <span className={`list-row-meta ${j.error ? "alert-text" : ""}`} title={`${nameOf(j.model)}, ${j.aspect === "image" ? "from a picture" : j.aspect}`}>{j.status === "failed" || j.status === "canceled" ? j.error ?? "Canceled" : `${nameOf(j.model)} · ${j.seconds} s · ${j.usd ? usd(j.usd) : j.engine === "xai" ? "on xAI" : "free"}`}</span></span>
                {/* Higgsfield cancels only while queued; the GPU can stop one it's rendering too (not one it's finished) */}
                <span className="row-acts">
                  {j.engine !== "xai" && (j.status === "queued" || (j.status === "running" && j.engine === "local" && !j.saveTries)) && <Button kind="ghost" size="sm" onClick={() => cancel(j)}
                    title={j.usd ? "Cancel while it's waiting (not charged)" : j.status === "running" ? "Stop it on the GPU" : "Take it off the GPU's list"}>Cancel</Button>}
                  {!open(j) && <Button kind="ghost" size="sm" onClick={() => again(j)} title="Put this clip's settings back in the box">{j.status === "done" ? "Again" : "Try again"}</Button>}
                  {j.output && <a className="icon-btn" href={assetUrl(j.output)} download title="Download" aria-label={`Download ${j.title}`}><Download size={13} /></a>}
                </span>
                {open(j) && <span className="need-state num">{j.status === "queued" ? (j.queuePosition ? `Waiting, number ${j.queuePosition}` : "Waiting") : j.status === "saving" ? "Saving" : "Making"} · {elapsed(j.startedAt ?? j.createdAt)}</span>}
              </div>
              {j.output && <div className="video-take">{isDemo() ? <img src={assetUrl(j.output)} alt="" /> /* demo mode: sample art, never a real file */ : <video controls preload="metadata" aria-label={j.title} src={assetUrl(j.output)} />}</div>}
            </div>
          ))}
        </div>
      </section>}
    </div>
  );
}
