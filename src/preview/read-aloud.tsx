import { useEffect, useRef, useState } from "react";
import { Pause, Play, Square, Volume2 } from "lucide-react";
import { ME } from "../lib/instance";
import { isDemo } from "../lib/demo-mode";
import { useData } from "../lib/data";
import { SILENT, claimDocumentPlayback } from "../lib/speech";
import { documentAudio, getDocumentVoice } from "./document-voice";
import { readingPieces, READ_SCAN_NOTE, type ReadSource } from "./read-text";
import "./read-aloud.css";

type Mode = "idle" | "loading" | "playing" | "paused" | "ready";
type PlayRun = { abort: AbortController; it: AsyncGenerator<Piece>; audio: HTMLAudioElement; unclaim: () => void; pick?: { voice: string; speed?: number }; url?: string };
type Piece = { text: string; page?: number };

async function* pieces(source: ReadSource, signal: AbortSignal, noText: string): AsyncGenerator<Piece> {
  let skipped = 0, read = false;
  for await (const part of source(signal)) {
    if (signal.aborted) return;
    const chunks = readingPieces(part.text);
    const first = chunks.next();
    if (first.done) { if (part.page !== undefined) skipped++; continue; }
    read = true;
    yield { text: first.value, page: part.page };
    for (const text of chunks) yield { text, page: part.page };
  }
  if (!read) throw new Error(noText);
  if (skipped) return yield { text: `${skipped} ${skipped === 1 ? "page was" : "pages were"} skipped because no readable text was found.` };
}

/** True when the signed-in owner is on a real (non-demo) OS with Core Voice Mode configured. */
export function useDocumentReadingOn(): boolean {
  const { config } = useData();
  return ME.role === "owner" && !isDemo() && !!config?.speech;
}

export function ReadAloud({ source, disabled = false, canStart = true, noText = READ_SCAN_NOTE, label = "Read aloud" }: { source: ReadSource; disabled?: boolean; canStart?: boolean; noText?: string; label?: string }) {
  if (!useDocumentReadingOn()) return null;
  return <Reader source={source} disabled={disabled} canStart={canStart} noText={noText} label={label} />;
}

function Reader({ source, disabled, canStart, noText, label }: { source: ReadSource; disabled: boolean; canStart: boolean; noText: string; label: string }) {
  const [mode, setMode] = useState<Mode>("idle");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState<number>();
  const run = useRef<PlayRun | null>(null);
  const sound = useRef<HTMLAudioElement | null>(null);
  const release = () => {
    const r = run.current;
    if (!r) return;
    run.current = null;
    r.abort.abort();
    void r.it.return(undefined).catch(() => {});
    r.audio.onended = r.audio.onerror = null;
    r.audio.pause();
    r.audio.removeAttribute("src");
    r.audio.load();
    if (r.url) URL.revokeObjectURL(r.url);
    r.unclaim();
  };
  const stopRef = useRef(() => { release(); setMode("idle"); setPage(undefined); setNotice(""); });
  useEffect(() => {
    const hide = () => { if (document.hidden) stopRef.current(); };
    const leave = () => { if (run.current) stopRef.current(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => { release(); document.removeEventListener("visibilitychange", hide); window.removeEventListener("pagehide", leave); };
  }, []);
  useEffect(() => { if (disabled && run.current) stopRef.current(); }, [disabled]);

  function fail(message: string) { stopRef.current(); setNotice(message); }
  async function play(r: PlayRun) {
    if (run.current !== r || !r.url) return;
    const url = r.url;
    try {
      await r.audio.play();
      if (run.current === r && r.url === url) { setMode("playing"); setNotice(""); }
    } catch (error) {
      if (run.current !== r || r.url !== url) return;
      if (error instanceof DOMException && error.name === "NotAllowedError") { setMode("ready"); setNotice("Press Play to hear audio."); }
      else fail("The browser couldn’t play the audio. Try Read aloud again.");
    }
  }
  async function next(r: PlayRun) {
    try {
      setMode("loading");
      const p = await r.it.next();
      if (run.current !== r) return;
      if (p.done) { stopRef.current(); setNotice("Finished reading."); return; }
      setPage(p.value.page);
      try {
        const signal = r.abort.signal;
        r.pick ??= await getDocumentVoice(signal);
        if (signal.aborted || run.current !== r) return;
        const blob = await documentAudio(p.value.text, r.pick, signal);
        if (signal.aborted || run.current !== r) return;
        const url = r.url = URL.createObjectURL(blob);
        r.audio.onended = () => {
          if (run.current !== r || r.url !== url) return;
          r.audio.onended = r.audio.onerror = null;
          r.url = undefined;
          URL.revokeObjectURL(url);
          void next(r);
        };
        r.audio.onerror = () => { if (run.current === r && r.url === url) fail("The browser couldn’t decode the audio. Try Read aloud again."); };
        r.audio.src = url;
        void play(r);
      } catch (e) {
        if (!r.abort.signal.aborted && run.current === r) fail(e instanceof Error ? e.message : "The voice service is unavailable right now.");
      }
    } catch (e) { if (run.current === r) fail(e instanceof Error ? e.message : "Couldn't read this document."); }
  }
  function start() {
    try {
      const audio = sound.current ??= new Audio();
      const abort = new AbortController();
      const r: PlayRun = { abort, it: pieces(source, abort.signal, noText), audio, unclaim: claimDocumentPlayback(stopRef.current) };
      run.current = r;
      audio.src = SILENT;
      void audio.play().catch(() => {});
      setNotice("");
      void next(r);
    } catch { fail("Read aloud isn’t available in this browser."); }
  }
  const toggle = () => {
    const r = run.current;
    if (mode === "playing" && r) { r.audio.pause(); setMode("paused"); }
    else if ((mode === "paused" || mode === "ready") && r) { void play(r); }
    else if (canStart) start();
  };
  const main = mode === "playing" ? "Pause" : mode === "paused" ? "Resume" : mode === "ready" ? "Play" : label;
  const Icon = mode === "playing" ? Pause : mode === "idle" || mode === "loading" ? Volume2 : Play;
  return (
    <div className="dra" role="group" aria-label="Document playback">
      <button className="btn dra-play" type="button" disabled={disabled || mode === "loading" || (mode === "idle" && !canStart)} onClick={toggle} title="Read aloud using your OS voice service. Only the text being read is sent; no audio file is saved.">
        <Icon size={15} aria-hidden="true" />{main}
      </button>
      {mode !== "idle" && <button className="btn dra-stop" type="button" onClick={() => stopRef.current()} aria-label="Stop reading" title="Stop reading"><Square size={13} aria-hidden="true" /></button>}
      <span className="dra-note" role="status">{notice || (mode === "loading" ? "Preparing audio…" : page !== undefined && mode !== "idle" ? `Page ${page}` : "")}</span>
    </div>
  );
}
