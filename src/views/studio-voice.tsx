// Studio → Voice: type it, pick a voice, hear it — xAI text to speech (server/tts.ts). Every take is saved in the
// Library (Inbox/Studio/Voice by default) so it can go into an edit, a slide deck's talk track, or a Reel.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Download, Loader2, SlidersHorizontal, Volume2 } from "lucide-react";
import { api, assetUrl, post, type Asset } from "../lib/api";
import { folderLabel, useProjects, useSaveFolders, useScopedFolder } from "../lib/projects";
import { toast, useStore } from "../lib/store";
import { useData } from "../lib/data";
import { useAssets } from "../lib/assets";
import { Button, Field, Menu, Sec, Seg } from "../components/ui";
import { Drop, PopButton } from "./content/common";
import "./studio-parts.css";

// via: the owner's xAI sign-in through Hermes ("xai-oauth": nothing priced per character) or the API key ("key")
type Status = { ok: boolean; error: string | null; via?: "xai-oauth" | "key"; voices: { id: string; name: string }[]; langs: string[]; maxChars: number; usdPerChar: number };
type Result = { path: string; bytes: number; ms: number; chars: number; usd: number; via?: "xai-oauth" | "key"; voice: string; language: string };
const TAGS: [string, string][] = [["[pause]", "short pause"], ["[long-pause]", "longer pause"], ["[laugh]", "laugh"], ["[sigh]", "sigh"], ["<whisper>…</whisper>", "whisper"], ["<slow>…</slow>", "slow"], ["<loud>…</loud>", "loud"]];
// "es-MX" → "Spanish (Mexico)": the browser's own language names, English-labelled; "auto" lets xAI detect it
const langNames = (() => { try { return new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" }); } catch { return null; } })();
const langName = (l: string) => l === "auto" ? "Detect automatically" : (() => { try { return langNames?.of(l) ?? l; } catch { return l; } })();
const langOrder = (langs: string[]) => [...langs].sort((a, b) => (a === "auto" ? -2 : a === "en" ? -1 : 0) - (b === "auto" ? -2 : b === "en" ? -1 : 0) || langName(a).localeCompare(langName(b)));
const load = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };

export function VoiceStudio() {
  const { d } = useStore();
  const { bumpLibrary } = useData();
  const { projects } = useProjects();
  const [st, setSt] = useState<Status | null>(null);
  const [text, setText] = useState(() => load("bwos.voice.text", ""));
  const [voice, setVoice] = useState(() => load("bwos.voice.voice", "eve"));
  const [lang, setLang] = useState(() => load("bwos.voice.lang", "en"));
  const [speed, setSpeed] = useState(() => Number(load("bwos.voice.speed", "1")) || 1);
  const [format, setFormat] = useState(() => load("bwos.voice.format", "mp3"));
  const [savedTo, setSavedTo] = useState(() => load("bwos.voice.saveTo", "Inbox/Studio/Voice"));
  const [saveTo, setSaveTo] = useScopedFolder("Voice", savedTo, setSavedTo); // scoped: the project's Assets/Voice
  const folders = useSaveFolders();
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<Result | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null); // where the cursor goes once an inserted tag has rendered
  const recent = useAssets(saveTo, { type: "audio", limit: 30 });
  useEffect(() => { api<Status>("/os/api/tts").then(setSt).catch((e) => setSt({ ok: false, error: e.message, voices: [], langs: ["en"], maxChars: 20000, usdPerChar: 0.000015 })); }, []);
  useEffect(() => { keep("bwos.voice.text", text); keep("bwos.voice.voice", voice); keep("bwos.voice.lang", lang); keep("bwos.voice.speed", String(speed)); keep("bwos.voice.format", format); keep("bwos.voice.saveTo", savedTo); }, [text, voice, lang, speed, format, savedTo]);

  useLayoutEffect(() => { const t = box.current; if (t && caret.current !== null) { t.focus(); t.setSelectionRange(caret.current, caret.current); caret.current = null; } }, [text]);
  const insert = (tag: string) => {
    const t = box.current;
    if (!t) return setText(text + tag);
    const [a, b] = [t.selectionStart, t.selectionEnd];
    const [open, close = ""] = tag.split("…");
    const sel = text.slice(a, b);
    const wrap = open + sel + close; // a pair like <whisper></whisper> wraps the selection…
    caret.current = close && !sel ? a + open.length : a + wrap.length; // …or leaves the cursor inside it, ready to type
    setText(text.slice(0, a) + wrap + text.slice(b));
  };
  const speak = async () => {
    setBusy(true);
    try { const r = await post<Result>("/os/api/tts", { text, voice, language: lang, speed, format, saveTo }); setLast(r); bumpLibrary(); toast(d, `Saved to ${folderLabel(saveTo, projects)}`); }
    catch (e: any) { toast(d, e.message, true); } finally { setBusy(false); }
  };
  const max = st?.maxChars ?? 20000;
  const cost = text.length * (st?.usdPerChar ?? 0.000015);
  return (
    <div className="voice">
      {st && !st.ok && <div className="banner alert"><span>{st.via === "xai-oauth" ? st.error : `${st.error}. Voices are off until xAI's key is set on the server.`}</span></div>}
      <div className="composer-box maker">
        <textarea data-draft="" ref={box} rows={5} aria-label="What to say" value={text} maxLength={max} onChange={(e) => setText(e.target.value)} placeholder="Type or paste what to say" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim() && !busy) { e.preventDefault(); speak(); } }} />
        <div className="composer-bar">
          <PopButton label="Options" icon={<SlidersHorizontal size={13} />} width={400} text={[(st?.voices ?? []).find((v) => v.id === voice)?.name ?? "Eve", langName(lang), speed !== 1 && `${speed.toFixed(2)}×`].filter(Boolean).join(" · ")}>
            <Field label="Voice"><select className="select" value={voice} onChange={(e) => setVoice(e.target.value)}>
              {(st?.voices.length ? st.voices : [{ id: "eve", name: "Eve" }]).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select></Field>
            <Field label="Language"><select className="select" value={lang} onChange={(e) => setLang(e.target.value)}>{langOrder(st?.langs ?? ["en"]).map((l) => <option key={l} value={l}>{langName(l)}</option>)}</select></Field>
            <Field label={`Speed, ${speed.toFixed(2)}×`}><input type="range" min={0.7} max={1.5} step={0.05} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} /></Field>
            <Field group label="Format"><Seg label="Format" value={format} onChange={setFormat} options={[
              { id: "mp3", label: "MP3", title: "Small, plays everywhere" }, { id: "wav", label: "WAV", title: "Uncompressed, for editing" }]} /></Field>
            <Field label="Save into"><select className="select" value={saveTo} onChange={(e) => setSaveTo(e.target.value)}>
              {!folders.some((f) => f.path === saveTo) && <option value={saveTo}>{folderLabel(saveTo, projects)}</option>}
              {folders.map((f) => <option key={f.path} value={f.path}>{f.label}</option>)}
            </select></Field>
          </PopButton>
          <Menu label="How to say it: a pause, a whisper, louder" text={<Drop>Delivery</Drop>} kind="ghost" onMouseDown={(e) => e.preventDefault()} items={TAGS.map(([t, what]) => ({ label: what.replace(/^an? /, "").replace(/^./, (c) => c.toUpperCase()), hint: t.replace("…", ""), onClick: () => insert(t) }))} />
          <span className="grow" />
          {text.length > max * 0.9 && <span className="alert-text small num">{text.length.toLocaleString()} of {max.toLocaleString()} characters</span>}
          {text.trim() && (st?.via === "xai-oauth" ? <span className="dim small" title="Spoken on your xAI sign-in through Hermes, never the API key">On your xAI sign-in</span>
            : <span className="dim small num" title="xAI charges $15 per million characters">{cost < 0.01 ? "xAI charges under $0.01" : `xAI charges about $${cost.toFixed(2)}`}</span>)}
          <Button kind="primary" disabled={busy || !text.trim() || (st !== null && !st.ok)} onClick={speak} title="⌘↵" icon={busy ? <Loader2 size={13} className="spin" /> : <Volume2 size={13} />}>{busy ? "Speaking…" : "Speak it"}</Button>
        </div>
      </div>

      {last && <div className="panel"><div className="list-row take-row">
        <span className="list-row-main"><span className="list-row-title">Just made</span><span className="list-row-meta">{last.voice} · {last.via === "xai-oauth" ? "on your xAI sign-in" : `about $${last.usd.toFixed(3)}`}</span></span>
        <audio controls autoPlay aria-label="The new take" src={assetUrl(last.path)} />
        <a className="icon-btn" href={assetUrl(last.path)} download title="Download" aria-label="Download the new take"><Download size={13} /></a>
      </div></div>}
      <RecentTakes folder={folderLabel(saveTo, projects)} items={recent} />
    </div>
  );
}

/** What's already in the folder this saves into, newest first (Voice, Songs). */
export function RecentTakes({ folder, items }: { folder: string; items: Asset[] }) {
  if (!items.length) return null;
  return (
    <section>
      <Sec label="Recent" help={`The newest sound in ${folder}.`} />
      <div className="panel">{items.slice(0, 12).map((a) => (
        <div key={a.path} className="list-row take-row">
          <span className="list-row-main"><span className="list-row-title ellipsis" title={a.meta?.prompt ?? a.name}>{a.meta?.prompt ? a.meta.prompt.slice(0, 90) : a.name}</span></span>
          <audio controls preload="none" aria-label={a.name} src={assetUrl(a.path)} />
        </div>
      ))}</div>
    </section>
  );
}
