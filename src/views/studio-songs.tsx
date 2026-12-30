// Studio → Songs: an original song made on Helios' GPU with ACE-Step 1.5 (server/songs.ts). Describe it and a helper on
// the owner's plans (Codex by default, or Claude) writes the style and lyrics, sized to the length; or write them
// yourself (Write lyrics drafts them to edit). Every take is saved in the Library (Inbox/Studio/Songs by default, a
// project's Assets/Audio when the OS is scoped to one) with its lyrics, tempo, key and seed.
import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Loader2, Music2, RotateCcw, SlidersHorizontal, Sparkles, Undo2, Wand2 } from "lucide-react";
import { api, assetUrl, post } from "../lib/api";
import { folderLabel, useProjects, useSaveFolders, useScopedFolder } from "../lib/projects";
import { toast, useStore } from "../lib/store";
import { useData } from "../lib/data";
import { elapsed } from "../lib/format";
import { useAssets } from "../lib/assets";
import { isDemo } from "../lib/demo-mode";
import { gpuShown } from "../lib/instance";
import { HelperPick, useModel } from "../components/HelperPick";
import { Button, Field, Menu, Sec, Seg } from "../components/ui";
import { Drop, PopButton } from "./content/common";
import { RecentTakes } from "./studio-voice";
import "./studio-parts.css";

type Status = {
  configured: boolean; ok: boolean; error: string | null; models: string[]; queue: { queued: number; running: number; avgSeconds: number | null } | null;
  limits: { minSeconds: number; maxSeconds: number; maxTakes: number; maxLyrics: number; maxText: number }; langs: string[]; formats: string[];
  writers?: { id: string; name: string }[];
};
type Take = { path: string; take: number; seconds?: number; bpm?: number; key?: string; timeSignature?: string; seed?: string; caption?: string; lyrics?: string };
type Job = {
  id: string; by: string; title: string; mode: "describe" | "custom"; description: string; style: string; lyrics: string; instrumental: boolean;
  seconds: number; bpm: number | null; key: string; timeSignature: string; language: string; takes: number; format: string; seed: number | null;
  status: "writing" | "queued" | "running" | "saving" | "done" | "failed"; queuePosition: number | null; writer?: { via: string; model: string } | null; createdAt: string; startedAt: string | null; endedAt: string | null;
  error: string | null; outputs: Take[]; model: string | null; saveTo: string;
};
type Polished = { style: string; lyrics: string; bpm: number | null; key: string; timeSignature: string; seconds: number | null; language: string };

const SECTIONS = ["[Intro]", "[Verse]", "[Pre-Chorus]", "[Chorus]", "[Bridge]", "[Outro]", "[Instrumental]"];
const KEYS = ["C major", "C minor", "C# minor", "D major", "D minor", "Eb major", "E major", "E minor", "F major", "F minor", "F# minor", "G major", "G minor", "Ab major", "A major", "A minor", "Bb major", "B minor"];
const LANG_NAMES: Record<string, string> = { en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian", pt: "Portuguese", ja: "Japanese", ko: "Korean", zh: "Chinese", ru: "Russian", hi: "Hindi", ar: "Arabic", tr: "Turkish", vi: "Vietnamese", id: "Indonesian", nl: "Dutch", pl: "Polish", sv: "Swedish" };
const DEFAULT_LIMITS = { minSeconds: 10, maxSeconds: 600, maxTakes: 4, maxLyrics: 6000, maxText: 1200 };
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const load = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const open = (j: Job) => j.status === "writing" || j.status === "queued" || j.status === "running" || j.status === "saving";

export function SongStudio() {
  const { d } = useStore();
  const { bumpLibrary } = useData();
  const { projects } = useProjects();
  const [st, setSt] = useState<Status | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [mode, setMode] = useState<"describe" | "custom">(() => (load("bwos.songs.mode", "describe") === "custom" ? "custom" : "describe"));
  const [description, setDescription] = useState(() => load("bwos.songs.description", ""));
  const [style, setStyle] = useState(() => load("bwos.songs.style", ""));
  const [lyrics, setLyrics] = useState(() => load("bwos.songs.lyrics", ""));
  const [title, setTitle] = useState("");
  const [instrumental, setInstrumental] = useState(() => load("bwos.songs.instrumental", "0") === "1");
  const [seconds, setSeconds] = useState(() => Number(load("bwos.songs.seconds", "60")) || 60);
  const [takes, setTakes] = useState(() => Number(load("bwos.songs.takes", "2")) || 2);
  const [bpm, setBpm] = useState(() => load("bwos.songs.bpm", ""));
  const [key, setKey] = useState(() => load("bwos.songs.key", ""));
  const [sig, setSig] = useState(() => load("bwos.songs.sig", ""));
  const [lang, setLang] = useState(() => load("bwos.songs.lang", "en"));
  const [format, setFormat] = useState(() => load("bwos.songs.format", "mp3"));
  const [seed, setSeed] = useState<number | null>(null);
  const [savedTo, setSavedTo] = useState(() => load("bwos.songs.saveTo", "Inbox/Studio/Songs"));
  const [saveTo, setSaveTo] = useScopedFolder("Audio", savedTo, setSavedTo); // scoped: the project's Assets/Audio
  const folders = useSaveFolders();
  const [via, setVia] = useState(() => load("bwos.songs.via", "codex"));
  const writers = st ? st.writers ?? [] : null; // the helpers that work on this OS (the crew agents too); null while loading
  const viaId = writers?.some((w) => w.id === via) ? via : writers?.[0]?.id ?? "";
  const [model, setModel] = useModel(viaId); // the model of the writer shown, not of a pick that's gone
  const viaName = writers?.find((w) => w.id === viaId)?.name ?? "The helper";
  const noWriter = !!writers && !writers.length;
  const [drafting, setDrafting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [undo, setUndo] = useState<{ style: string; lyrics: string; bpm: string; key: string } | null>(null);
  const [showLyrics, setShowLyrics] = useState<string | null>(null);
  const lyricsBox = useRef<HTMLTextAreaElement>(null);
  const recent = useAssets(saveTo, { type: "audio", limit: 30 });
  const limits = st?.limits ?? DEFAULT_LIMITS;

  const refresh = () => api<{ status: Status; jobs: Job[] }>("/os/api/studio/songs").then((r) => { setSt(r.status); setJobs(r.jobs); return r; });
  useEffect(() => { refresh().catch((e) => setSt({ configured: false, ok: false, error: e.message, models: [], queue: null, limits: DEFAULT_LIMITS, langs: ["en"], formats: ["mp3", "wav"] })); }, []);
  // while a song is on the way, follow it; when one lands, the Library list below picks it up
  const waiting = jobs.some(open);
  const doneIds = useRef(new Set<string>()); // which songs were done (the list is capped, so not a count)
  useEffect(() => {
    if (!waiting || isDemo()) return;
    const t = setInterval(() => { refresh().then((r) => { const done = r.jobs.filter((j) => j.status === "done").map((j) => j.id); if (done.some((id) => !doneIds.current.has(id))) { doneIds.current = new Set(done); bumpLibrary(); } }).catch(() => {}); }, 3000);
    return () => clearInterval(t);
  }, [waiting]);
  useEffect(() => { doneIds.current = new Set(jobs.filter((j) => j.status === "done").map((j) => j.id)); }, []);
  // Nothing on the way here: still look every 10 s (Helios coming back, a song an agent or another browser started)
  useEffect(() => {
    if (waiting || isDemo()) return;
    const t = setInterval(() => { refresh().catch(() => {}); }, 10_000);
    return () => clearInterval(t);
  }, [waiting]);
  useEffect(() => {
    keep("bwos.songs.mode", mode); keep("bwos.songs.description", description); keep("bwos.songs.style", style); keep("bwos.songs.lyrics", lyrics);
    keep("bwos.songs.instrumental", instrumental ? "1" : "0"); keep("bwos.songs.seconds", String(seconds)); keep("bwos.songs.takes", String(takes));
    keep("bwos.songs.bpm", bpm); keep("bwos.songs.key", key); keep("bwos.songs.sig", sig); keep("bwos.songs.lang", lang); keep("bwos.songs.format", format); keep("bwos.songs.saveTo", savedTo); keep("bwos.songs.via", via);
  }, [mode, description, style, lyrics, instrumental, seconds, takes, bpm, key, sig, lang, format, savedTo, via]);

  const insert = (tag: string) => {
    const t = lyricsBox.current, at = t ? t.selectionStart : lyrics.length;
    const before = lyrics.slice(0, at), after = lyrics.slice(at);
    const piece = `${before && !before.endsWith("\n") ? "\n" : ""}${before ? "\n" : ""}${tag}\n`;
    setLyrics(before + piece + after);
    requestAnimationFrame(() => { if (t) { t.focus(); const c = (before + piece).length; t.setSelectionRange(c, c); } });
  };
  const ready = mode === "describe" ? !!description.trim() && !!viaId : !!style.trim() && (instrumental || !!lyrics.trim());
  const make = async () => {
    if (!ready || busy || drafting || polishing) return; // the shortcut too: never with lyrics about to be replaced
    setBusy(true);
    try {
      const j = await post<Job>("/os/api/studio/songs", {
        mode, description, style, lyrics, instrumental, title, seconds, takes, language: lang, format, saveTo,
        bpm: bpm.trim() ? Number(bpm) : null, key: key || "", timeSignature: sig || "", seed, via: viaId, model,
      });
      setJobs((all) => [j, ...all.filter((x) => x.id !== j.id)]);
      setSeed(null);
      toast(d, mode === "describe" ? `${viaName} is writing the lyrics, then ${gpuShown(isDemo())} sings ${takes} take${takes > 1 ? "s" : ""}` : `Making ${takes} take${takes > 1 ? "s" : ""}, about a minute each`);
    } catch (e: any) { toast(d, e.message, true); } finally { setBusy(false); }
  };
  const polish = async () => {
    if (polishing || drafting || (!style.trim() && !lyrics.trim())) return;
    setPolishing(true);
    try {
      const r = await post<Polished>("/os/api/studio/songs/polish", { style, lyrics, seconds, language: lang });
      setUndo({ style, lyrics, bpm, key });
      setStyle(r.style); setLyrics(r.lyrics);
      // suggestions only fill what's still empty when they arrive (not what was empty when Polish was pressed)
      if (r.bpm) setBpm((cur) => (cur.trim() ? cur : String(r.bpm)));
      if (r.key) setKey((cur) => cur || r.key);
      toast(d, "Polished. Undo puts yours back.");
    } catch (e: any) { toast(d, e.message, true); } finally { setPolishing(false); }
  };
  // Write it: the helper drafts a style and lyrics from what's in the style box (or the description), to edit
  const draft = async () => {
    const idea = style.trim() || description.trim();
    if (drafting || polishing || !idea) return;
    setDrafting(true);
    try {
      const r = await post<{ title: string; style: string; lyrics: string; via: string; ms: number }>("/os/api/studio/songs/lyrics", {
        idea, seconds, language: lang, instrumental, bpm: bpm.trim() ? Number(bpm) : null, key: key || "", timeSignature: sig || "", via: viaId, model,
      });
      setUndo({ style, lyrics, bpm, key });
      setStyle(r.style); setLyrics(r.lyrics);
      if (r.title) setTitle((cur) => (cur.trim() ? cur : r.title)); // a title typed meanwhile stays
      toast(d, `${viaName} wrote it. Change anything you like.`);
    } catch (e: any) { toast(d, e.message, true); } finally { setDrafting(false); }
  };
  // "Again, with changes": put a finished take's settings (and its seed) back in the form
  // A take carries the style and lyrics it was really made from (for a described song, what ACE-Step wrote), so
  // "Again from this" goes on from those in Write it; describing again would write new words.
  const reuse = (j: Job, t?: Take) => {
    if (drafting || polishing) return; // its answer would land on the song loaded now
    setInstrumental(j.instrumental); setSeconds(j.seconds); setLang(j.language); setFormat(j.format); setTitle(j.title);
    if (t && (t.caption || t.lyrics)) { setMode("custom"); setStyle(t.caption || j.style || j.description); setLyrics(j.instrumental ? "" : t.lyrics || j.lyrics); }
    else if (j.mode === "describe") { setMode("describe"); setDescription(j.description); }
    else { setMode("custom"); setStyle(j.style); setLyrics(j.lyrics); }
    const real = (v?: string) => (v && !/^(n\/?a|unknown|none)$/i.test(v.trim()) ? v : "");
    setBpm(t?.bpm ? String(t.bpm) : j.bpm ? String(j.bpm) : ""); setKey(real(t?.key) || j.key || ""); setSig(real(t?.timeSignature) || j.timeSignature || "");
    setSeed(t?.seed && /^\d+$/.test(t.seed) ? Number(t.seed) : null); setTakes(1);
    toast(d, t?.seed ? `Take ${t.take} is back in the box. Change something and make it again.` : "Loaded that song's settings");
  };
  // Write lyrics goes to the writer picked in Options, and what it sends back takes the place of what's in the box
  const replaces = [style.trim() && "style", lyrics.trim() && "lyrics"].filter(Boolean).join(" and ");
  const shown = useMemo(() => jobs.slice(0, 12), [jobs]);
  const off = st !== null && !st.ok;

  return (
    <div className="voice">
      {off && <div className="banner alert"><span>{st?.error ?? "The song service isn't answering"}. Songs are off until it's back. It checks again on its own.</span> <Button size="sm" onClick={() => refresh().catch((e) => toast(d, e.message, true))}>Check now</Button></div>}
      <Seg className="songs-mode" label="How to start" value={mode} onChange={setMode} disabled={drafting || polishing} options={[
        { id: "describe", label: "Describe it", title: "Say what it is; the helper you pick writes the style and lyrics" },
        { id: "custom", label: "Write it", title: "Give the style and write the lyrics yourself" },
      ]} />
      <div className="composer-box maker">
        {mode === "describe" ? <textarea data-draft="" rows={5} aria-label="Describe the song" value={description} maxLength={limits.maxText} onChange={(e) => setDescription(e.target.value)}
          placeholder="Describe the song, like an upbeat Afrobeats song about opening a small food truck"
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); make(); } }} />
        : <>
          <input className="input bare songs-style" aria-label="Style" value={style} readOnly={drafting || polishing} maxLength={limits.maxText} onChange={(e) => { setStyle(e.target.value); setUndo(null); }} placeholder="Style, like warm indie folk, soft male vocals" />
          <textarea data-draft="" ref={lyricsBox} rows={12} aria-label="Lyrics" value={instrumental ? "" : lyrics} disabled={instrumental} readOnly={drafting || polishing} maxLength={limits.maxLyrics}
            onChange={(e) => { setLyrics(e.target.value); setUndo(null); }}
            placeholder={instrumental ? "Instrumental, so no lyrics" : "[Verse]\nFirst line of the verse\n\n[Chorus]\nThe hook goes here"}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); make(); } }} />
        </>}
        <div className="composer-bar">
          <PopButton label="Options" icon={<SlidersHorizontal size={13} />} width={400} text={[mmss(seconds), `${takes} take${takes > 1 ? "s" : ""}`, instrumental && "no vocals"].filter(Boolean).join(" · ")}>
            <Field label={`Length, ${mmss(seconds)}`}><input type="range" min={limits.minSeconds} max={Math.min(limits.maxSeconds, 360)} step={5} value={Math.min(seconds, 360)} onChange={(e) => setSeconds(Number(e.target.value))} /></Field>
            <Field group label="Takes"><Seg label="Takes" value={String(takes)} onChange={(v) => setTakes(Number(v))} options={Array.from({ length: limits.maxTakes }, (_, i) => i + 1).map((n) => ({ id: String(n), label: n, title: `${n} version${n > 1 ? "s" : ""} to pick from` }))} /></Field>
            <label className="pop-check"><input type="checkbox" checked={instrumental} disabled={drafting || polishing} onChange={(e) => setInstrumental(e.target.checked)} /> Instrumental, no vocals</label>
            {!instrumental && <Field label="Vocals in"><select className="select" value={lang} onChange={(e) => setLang(e.target.value)}>{(st?.langs ?? ["en"]).map((l) => <option key={l} value={l}>{LANG_NAMES[l] ?? l}</option>)}</select></Field>}
            <div className="songs-two">
              <Field label="Tempo"><input className="input num" inputMode="numeric" value={bpm} onChange={(e) => setBpm(e.target.value.replace(/[^\d]/g, "").slice(0, 3))} placeholder="Any" title="Beats a minute, 30 to 300" /></Field>
              <Field label="Time"><select className="select" value={sig} onChange={(e) => setSig(e.target.value)}><option value="">Any</option><option value="4">4/4</option><option value="3">3/4</option><option value="6">6/8</option><option value="2">2/4</option></select></Field>
              <Field label="Key"><select className="select" value={key} onChange={(e) => setKey(e.target.value)}>
                <option value="">Any</option>
                {key && !KEYS.includes(key) && <option value={key}>{key}</option>}
                {KEYS.map((k) => <option key={k} value={k}>{k}</option>)}
              </select></Field>
            </div>
            <Field group label="Who writes the lyrics"><HelperPick className="select" via={viaId} onVia={setVia} model={model} onModel={setModel} helpers={writers} title="Who writes the lyrics" /></Field>
            <Field label="Title"><input className="input" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} placeholder="Names the files (optional)" /></Field>
            <Field group label="Format"><Seg label="Format" value={format} onChange={setFormat} options={(st?.formats ?? ["mp3", "wav", "flac"]).map((f) => ({ id: f, label: f.toUpperCase(), title: f === "mp3" ? "Small, plays everywhere" : f === "wav" ? "Uncompressed, for editing" : "Lossless and smaller than WAV" }))} /></Field>
            <Field label="Save into"><select className="select" value={saveTo} onChange={(e) => setSaveTo(e.target.value)}>
              {!folders.some((f) => f.path === saveTo) && <option value={saveTo}>{folderLabel(saveTo, projects)}</option>}
              {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
            </select></Field>
          </PopButton>
          {mode === "custom" && <>
            {!instrumental && <Menu label="Start a part of the song" text={<Drop>Add a part</Drop>} kind="ghost" disabled={drafting || polishing} onMouseDown={(e) => e.preventDefault()} items={SECTIONS.map((t) => ({ label: t.slice(1, -1), onClick: () => insert(t) }))} />}
            <Button kind="ghost" icon={drafting ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} disabled={drafting || polishing || !viaId || (!style.trim() && !description.trim())} onClick={draft} title={`${viaName} writes a style and lyrics from the style line. You can change them after.`}>{drafting ? "Writing…" : "Write lyrics"}</Button>
            <Button kind="ghost" icon={polishing ? <Loader2 size={13} className="spin" /> : <Wand2 size={13} />} disabled={polishing || drafting || off || (!style.trim() && !lyrics.trim())} onClick={polish} title="Tidies the style and lyrics, and suggests a tempo and key">{polishing ? "Polishing…" : "Polish"}</Button>
            {undo && <Button kind="ghost" icon={<Undo2 size={13} />} disabled={drafting || polishing} onClick={() => { setStyle(undo.style); setLyrics(undo.lyrics); setBpm(undo.bpm); setKey(undo.key); setUndo(null); }}>Undo</Button>}
          </>}
          <span className="grow" />
          {mode === "custom" && lyrics.length > limits.maxLyrics * 0.9 && <span className="alert-text small num">{lyrics.length.toLocaleString()} of {limits.maxLyrics.toLocaleString()} characters</span>}
          <span className="dim small">{mode === "describe" && !noWriter ? `${viaName} writes it, ${gpuShown(isDemo())} sings it, free` : `Made on ${gpuShown(isDemo())}, free`}{st?.queue && st.queue.queued > 0 ? ` · ${st.queue.queued} waiting ahead` : ""}</span>
          <Button kind="primary" disabled={busy || !ready || off || drafting || polishing} onClick={make} icon={busy ? <Loader2 size={13} className="spin" /> : <Music2 size={13} />}
            title={drafting || polishing ? "Wait for the lyrics" : mode === "describe" && noWriter ? "No helper is signed in to write the lyrics: sign one in (Settings → Sign-ins), or switch to Write it" : undefined}>{busy ? "Sending…" : "Make it"}</Button>
        </div>
        {mode === "custom" && viaId && <p className="field-hint bar-note">Write lyrics sends {!style.trim() && description.trim() ? "what you wrote in Describe it" : "your style line"} to {viaName}{replaces && `, and replaces your ${replaces}`}.</p>}
      </div>
      {seed !== null && <div className="banner"><span className="grow">Starting from an earlier take, so it comes out close to it.</span><Button size="sm" icon={<RotateCcw size={12} />} onClick={() => setSeed(null)}>Start fresh</Button></div>}

      {shown.length > 0 && <section>
        <Sec label="Songs" />
        <div className="panel">
          {shown.map((j) => (
            <div key={j.id} className="made">
              <div className="list-row">
                <span className={`dot ${open(j) ? "working" : j.status === "failed" ? "blocked" : "available"}`} />
                <span className="list-row-main"><span className="list-row-title ellipsis">{j.title}</span>
                  <span className={`list-row-meta ${j.status === "failed" ? "alert-text" : ""}`}>{j.status === "failed" ? j.error : `${mmss(j.seconds)} · ${j.takes} take${j.takes > 1 ? "s" : ""}${j.by !== "owner" ? ` · by ${j.by}` : ""}`}</span></span>
                {!open(j) && <span className="row-acts"><Button kind="ghost" size="sm" disabled={drafting || polishing} onClick={() => reuse(j)} title="Put this song's settings back in the box">{j.status === "failed" ? "Try again" : "Again"}</Button></span>}
                {open(j) && <span className="need-state num">{j.status === "writing" ? `${writers?.find((w) => w.id === j.writer?.via)?.name ?? j.writer?.via ?? "The helper"} is writing the lyrics` : j.status === "queued" ? (j.queuePosition ? `Waiting, number ${j.queuePosition}` : "Waiting") : j.status === "saving" ? "Saving" : "Making"} · {elapsed(j.startedAt ?? j.createdAt)}</span>}
              </div>
              {j.outputs.map((t) => (
                <div key={t.path} className="songs-take">
                  <audio controls preload="none" aria-label={`${j.title}, take ${t.take}`} title={[t.bpm && `${t.bpm} beats a minute`, t.key, t.seconds && mmss(t.seconds)].filter(Boolean).join(", ")} src={assetUrl(t.path)} />
                  <a className="icon-btn" href={assetUrl(t.path)} download title="Download" aria-label={`Download take ${t.take}`}><Download size={13} /></a>
                  <Menu label={`Take ${t.take}`} align="end" items={[
                    { label: "Again from this take", icon: <RotateCcw size={13} />, note: "Close to it, with your changes", disabled: drafting || polishing, onClick: () => reuse(j, t) },
                    ...(t.lyrics ? [{ label: "Show the lyrics", on: showLyrics === t.path, onClick: () => setShowLyrics(showLyrics === t.path ? null : t.path) }] : []),
                  ]} />
                  {showLyrics === t.path && <pre className="songs-lyrics-view">{t.lyrics}</pre>}
                </div>
              ))}
            </div>
          ))}
        </div>
      </section>}
      <RecentTakes folder={folderLabel(saveTo, projects)} items={recent} />
    </div>
  );
}
