// Dictation: the mic on the Documents toolbar (and in the helper panel's chat box). Press to start, press again to
// stop, Esc to throw it away. While it records, a timer and a level meter show; every 10–15 s, at a pause when there
// is one, the piece so far goes to the OS's Whisper service (server/office-voice.ts) and its words come back in order,
// so text streams in rather than arriving at the end. Each piece is a whole recording of its own (a new recorder on
// the same microphone), so Whisper can read it alone. With no Whisper on this OS there's no mic; in demo mode the mic
// shows but records nothing and sends nothing.
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { Loader2, Mic, Square } from "lucide-react";
import { api } from "../../lib/api";
import { isDemo, onDemoChange } from "../../lib/demo-mode";
import { canRecord, SILENT_HELP } from "../../lib/recorder";
import { calledOff, micOn, micsLive, onMics, worthSending } from "./dictation";
import { Button, IconButton } from "../../components/ui";

// does this OS have a Whisper service? (asked once; no answer = no mic)
let voice: Promise<boolean> | null = null;
onDemoChange(() => { voice = null; });
export function useVoiceOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (isDemo()) { setOn(true); return; } // shown, but off (below)
    voice ??= api<{ on: boolean }>("/os/api/office/voice").then((r) => !!r.on, () => { voice = null; return false; });
    let live = true;
    voice.then((v) => { if (live) setOn(v); });
    return () => { live = false; };
  }, []);
  return on;
}

const PIECE_MIN = 10_000, PIECE_MAX = 15_000, PAUSE = 350, QUIET = 0.012;
const pickMime = () => ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? "";
const micId = () => { try { return localStorage.getItem("bwos.mic") ?? ""; } catch { return ""; } };
export type DictState = "idle" | "starting" | "on" | "finishing";

/** Dictation into whatever `onText` does with each piece's words (in the order they were said). `onStart` is told the
 *  moment the mic is pressed (where the take goes is fixed then), `onEnd` when the take is over, written or thrown away. */
export function useDictation(onText: (text: string) => void, onError: (message: string) => void, onStart?: () => void, onEnd?: () => void) {
  const [state, setState] = useState<DictState>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [pending, setPending] = useState(0);
  const text = useRef(onText); text.current = onText;
  const err = useRef(onError); err.current = onError;
  const begun = useRef(onStart); begun.current = onStart;
  const over = useRef(onEnd); over.current = onEnd;
  const live = useRef(true); // false once the button is gone (the document closed)
  const run = useRef<{ gen: number; stream: MediaStream; ctx: AudioContext; timer: ReturnType<typeof setInterval>; piece: Piece | null; started: number; chain: Promise<void>; stopping: boolean; heard: boolean } | null>(null);
  const gen = useRef(0);
  type Piece = { rec: MediaRecorder; chunks: Blob[]; at: number; peak: number };

  const end = useCallback(() => {
    const r = run.current;
    if (!r) return;
    clearInterval(r.timer);
    r.stream.getTracks().forEach((t) => t.stop());
    r.ctx.close().catch(() => {});
    run.current = null;
    setLevel(0);
  }, []);
  // gone (the document's tab closed): everything stops at once, a start still waiting for the mic included (gen)
  // (on screen again after React's development double-mount: live once more)
  useEffect(() => { live.current = true; return () => { live.current = false; gen.current++; const p = run.current?.piece; if (p && p.rec.state !== "inactive") { p.rec.onstop = null; p.rec.stop(); } end(); over.current?.(); }; }, [end]);

  // a piece that's done: to Whisper, and its words out in turn
  const send = (r: NonNullable<typeof run.current>, p: Piece, last: boolean) => {
    const g = r.gen;
    const words = new Promise<string>((done) => {
      p.rec.onstop = async () => {
        if (last) r.stream.getTracks().forEach((t) => t.stop()); // the mic light goes off as soon as the last piece is in
        const blob = new Blob(p.chunks, { type: p.rec.mimeType || "audio/webm" });
        // a take thrown away since (Esc, the document closed) is never sent; nor is a quiet stretch (Whisper hears
        // "Thank you." in silence)
        if (!worthSending(g, gen.current, p.peak, blob.size)) { done(""); return; }
        setPending((n) => n + 1);
        try { const out = await api<{ text: string }>("/os/api/office/voice", { method: "POST", body: blob, headers: { "content-type": blob.type || "audio/webm" } }); r.heard = true; done(out.text ?? ""); }
        catch (e: any) { if (g === gen.current) err.current(`Whisper didn't answer: ${e?.message ?? e}`); done(""); }
        finally { setPending((n) => n - 1); }
      };
    });
    if (p.rec.state !== "inactive") p.rec.stop();
    r.chain = r.chain.then(async () => { const t = (await words).trim(); if (t && g === gen.current) text.current(t); });
    if (last) r.chain.then(() => { if (g === gen.current) { setState("idle"); end(); over.current?.(); } });
  };
  const newPiece = (r: NonNullable<typeof run.current>): Piece => {
    const mime = pickMime();
    const rec = new MediaRecorder(r.stream, mime ? { mimeType: mime, audioBitsPerSecond: 64_000 } : undefined);
    const p: Piece = { rec, chunks: [], at: Date.now(), peak: 0 };
    rec.ondataavailable = (e) => { if (e.data.size) p.chunks.push(e.data); };
    rec.start();
    return p;
  };

  const start = useCallback(async () => {
    if (run.current) return;
    if (isDemo()) { err.current("Dictation is off in demo mode: nothing is recorded or sent."); return; }
    if (!canRecord()) { err.current(window.isSecureContext ? "This browser can't record audio. Try Chrome, Edge or Safari." : "The mic needs the OS's https:// address."); return; }
    setState("starting");
    // this start: Stop, Esc, closing the document or leaving the page while the browser still asks for the mic ends
    // it, and whatever the mic gives afterwards is stopped at once
    const g = ++gen.current;
    begun.current?.();
    const ctx = new AudioContext(); // made inside the click, or the browser starts it suspended
    let stream: MediaStream;
    try {
      const id = micId();
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true }); }
      catch (e: any) { if (!id || (e?.name !== "OverconstrainedError" && e?.name !== "NotFoundError")) throw e; stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    } catch (e: any) {
      ctx.close().catch(() => {});
      if (g !== gen.current) return; // cancelled meanwhile: nothing to say
      setState("idle");
      over.current?.();
      err.current(e?.name === "NotAllowedError" ? "The browser isn't allowed to use the microphone. Allow it for this site (the icon at the left of the address bar), then press the mic again."
        : e?.name === "NotFoundError" ? "No microphone found. Plug one in, or pick an input in your computer's sound settings, then press the mic again."
        : `The microphone didn't start: ${e?.message ?? e}`);
      return;
    }
    await ctx.resume().catch(() => {});
    if (calledOff(g, gen.current, live.current, stream, ctx)) return;
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const r = { gen: g, stream, ctx, timer: 0 as unknown as ReturnType<typeof setInterval>, piece: null as Piece | null, started: Date.now(), chain: Promise.resolve(), stopping: false, heard: false };
    run.current = r;
    r.piece = newPiece(r);
    let quietSince = Date.now(), warned = false;
    r.timer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0, pk = 0;
      for (const x of buf) { sum += x * x; const a = Math.abs(x); if (a > pk) pk = a; }
      const rms = Math.sqrt(sum / buf.length);
      setLevel(Math.min(1, rms * 5));
      setElapsed((Date.now() - r.started) / 1000);
      const p = r.piece;
      if (!p || r.stopping) return;
      if (pk > p.peak) p.peak = pk;
      const now = Date.now();
      if (rms > QUIET) quietSince = now;
      // a piece ends at a pause after 10 s, or at 15 s whatever
      const age = now - p.at;
      if ((age >= PIECE_MIN && now - quietSince >= PAUSE) || age >= PIECE_MAX) { r.piece = newPiece(r); send(r, p, false); }
      // three seconds of nothing at all: the browser is getting silence from the mic
      if (!warned && now - r.started > 3000 && ctx.state === "running" && Math.max(p.peak, pk) < 3e-4 && !r.heard) { warned = true; err.current(`No sound is coming from the mic. ${SILENT_HELP}`); }
    }, 60);
    setElapsed(0);
    setState("on");
  }, [end]);

  /** Stop: the last piece goes to Whisper, and its words land when they come back. */
  const stop = useCallback(() => {
    const r = run.current;
    if (!r) { cancel(); return; } // still waiting for the mic: that start is called off
    if (r.stopping) return;
    r.stopping = true;
    clearInterval(r.timer);
    setLevel(0);
    setState("finishing");
    const p = r.piece;
    r.piece = null;
    if (p) send(r, p, true); else { setState("idle"); end(); }
  }, [end]);
  /** Esc: everything not yet written is thrown away. */
  const cancel = useCallback(() => {
    const r = run.current;
    gen.current++;
    if (r?.piece && r.piece.rec.state !== "inactive") { r.piece.rec.onstop = null; r.piece.rec.stop(); }
    end();
    setPending(0);
    setState("idle");
    over.current?.();
  }, [end]);

  useEffect(() => {
    if (state === "idle") return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancel(); } };
    window.addEventListener("keydown", k, true);
    window.addEventListener("pagehide", cancel); // leaving the page: the mic goes off
    return () => { window.removeEventListener("keydown", k, true); window.removeEventListener("pagehide", cancel); };
  }, [state, cancel]);

  return { state, elapsed, level, pending, start, stop, cancel };
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** The mic button, with its timer and level meter while it records. Nothing at all when this OS has no Whisper.
 *  `where` names it for the note that shows any mic that's on (MicsOn); `shown` false (its panel hidden) stops a take
 *  as Stop does, so nothing records out of sight. */
export function MicButton({ onText, onError, onStart, onEnd, className, disabled = false, where = "document", shown = true }: { onText: (text: string) => void; onError: (m: string) => void; onStart?: () => void; onEnd?: () => void; className?: string; disabled?: boolean; where?: string; shown?: boolean }) {
  const on = useVoiceOn();
  const dict = useDictation(onText, onError, onStart, onEnd);
  const live = dict.state === "on" || dict.state === "starting";
  useEffect(() => (live ? micOn(where, dict.stop) : undefined), [live, where, dict.stop]);
  useEffect(() => { if (!shown && live) dict.stop(); }, [shown, live, dict.stop]);
  if (!on) return null;
  const demo = isDemo();
  const title = demo ? "Dictation is off in demo mode: nothing is recorded or sent"
    : live ? "Stop dictating (Esc throws away what isn't written yet)" : dict.state === "finishing" ? "Writing the last words…" : "Dictate: speak, and the words go in at the cursor (Whisper)";
  return (
    <span className={`dict ${live ? "live" : ""}`}>
      <IconButton className={`${className ?? ""}${live ? " rec" : ""}`} title={title} label={live ? "Stop dictating" : "Dictate"} pressed={live}
        disabled={disabled || demo || dict.state === "finishing"} onMouseDown={(e) => e.preventDefault()} onClick={() => (live ? dict.stop() : dict.start())}
        icon={dict.state === "finishing" ? <Loader2 size={14} className="spin" /> : live ? <Square size={12} fill="currentColor" /> : <Mic size={15} />} />
      {live && (
        <span className="dict-live" aria-live="polite">
          <span className="dict-dot" />
          <span className="mono">{clock(dict.elapsed)}</span>
          <span className="dict-meter" aria-hidden><i style={{ width: `${Math.round(dict.level * 100)}%` }} /></span>
          {dict.pending > 0 && <Loader2 size={12} className="spin" aria-label="Writing" />}
        </span>
      )}
    </span>
  );
}

const PLACES: Record<string, string> = { helper: "The helper's mic is on" };
/** A mic that's on somewhere other than here (`here`: this mic's own place, which shows its own timer), in view on the
 *  toolbar with a Stop, so a mic is never on unseen. */
export function MicsOn({ here = "document" }: { here?: string }) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onMics(redraw), []);
  const others = micsLive().filter((m) => m.where !== here);
  if (!others.length) return null;
  return (
    <span className="dict-elsewhere" role="status">
      <span className="dict-dot" />
      <span>{PLACES[others[0].where] ?? "A mic is on"}</span>
      <Button size="sm" onMouseDown={(e) => e.preventDefault()} onClick={() => others.forEach((m) => m.stop())}>Stop</Button>
    </span>
  );
}
