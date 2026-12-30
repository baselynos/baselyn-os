// Click-to-pin review in the OS (Share Portal Phase 2, 2026-12-11; review round 1): the notes on a site preview or a live
// link's preview, placed on a clear layer over the frame (nothing runs inside the site), one set per screen size; the
// composer with its voice note; the list of notes; and the 3D Showcase's tilt. The share link has the same thing in its
// one script (server/share-review.js). What's stored is an ordinary project comment with a `pin` (server/project-collab.ts
// addPin). Places read in plain words ("Desktop · top left"); the numbers stay in the data.
import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { Mic, Square, RotateCcw, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { Button, Sec } from "../components/ui";
import { isDemo } from "../lib/demo-mode";
import {
  PIN_BODY_MAX, PIN_VIEWPORT_LABELS, TRANSCRIPT_WORDS, VOICE_MAX, VOICE_SECONDS, clockLength, pinSpot,
  type PinNote, type PinViewport,
} from "../lib/project-collab";

const when = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const pinAudioUrl = (project: string, id: string) => `/os/api/projects/${encodeURIComponent(project)}/pins/${encodeURIComponent(id)}/audio`;
const POLL_MS = 4_000;

/** The notes on one target ("site:<folder>" or "url:<link id>"), read again after each one is left, and every few seconds
 *  while a voice note's words are on their way (stopping once none are). `voice`: whether this OS can take voice notes. */
export function usePins(project: string, target: string, on: boolean) {
  const [pins, setPins] = useState<PinNote[]>([]);
  const [voice, setVoice] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!on || isDemo()) { setPins([]); return; }
    try {
      const r = await api<{ pins: PinNote[]; voice?: boolean }>(`/os/api/projects/${encodeURIComponent(project)}/pins?target=${encodeURIComponent(target)}`);
      setPins(r.pins); setVoice(r.voice !== false); setError(null);
    } catch (e: any) { setError(e.message); }
  }, [project, target, on]);
  useEffect(() => { void load(); }, [load]);
  const waiting = pins.some((p) => p.audio && p.transcriptStatus === "pending");
  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => window.clearInterval(t);
  }, [waiting, load]);
  return { pins, voice, error, load };
}

/** Where a new note goes: a spot on the frame, or none ("Leave a note" on a phone). */
export type Draft = { x: number | null; y: number | null; viewport: PinViewport };

/** Markers that would sit on top of each other are fanned out a little, so every number can be seen and clicked. */
function fanned(pins: PinNote[]) {
  const out = new Map<string, { dx: number; dy: number }>();
  const groups: PinNote[][] = [];
  for (const p of pins) {
    if (p.x === null || p.y === null) continue;
    const g = groups.find((list) => list.some((q) => Math.abs(q.x! - p.x!) < 2.5 && Math.abs(q.y! - p.y!) < 2.5));
    if (g) g.push(p); else groups.push([p]);
  }
  for (const g of groups) g.forEach((p, i) => out.set(p.id, g.length < 2 ? { dx: 0, dy: 0 } : { dx: (i - (g.length - 1) / 2) * 26, dy: -Math.abs(i - (g.length - 1) / 2) * 6 }));
  return out;
}

/** The clear layer over the frame: the notes for this screen size as numbered markers, and (in Comment mode) the click
 *  that places a new one, in percent of the frame's own box. With Comment on the layer takes the keyboard too: the arrow
 *  keys move a target marker, Enter places the note there, Escape leaves Comment. */
export function PinLayer({ pins, viewport, capturing, draft, active, onPick, onSelect, onLeave }: {
  pins: PinNote[]; viewport: PinViewport; capturing: boolean; draft: Draft | null; active: string | null;
  onPick: (d: Draft) => void; onSelect: (id: string) => void; onLeave?: () => void;
}) {
  const [aim, setAim] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => { if (!capturing) setAim(null); }, [capturing]);
  const pct = (n: number) => Math.round(Math.max(0, Math.min(100, n)) * 10) / 10;
  const click = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!capturing || e.target !== e.currentTarget) return;
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width || !box.height) return;
    onPick({ x: pct(((e.clientX - box.left) / box.width) * 100), y: pct(((e.clientY - box.top) / box.height) * 100), viewport });
  };
  const key = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!capturing || e.target !== e.currentTarget) return;
    const step = ({ ArrowLeft: [-2, 0], ArrowRight: [2, 0], ArrowUp: [0, -2], ArrowDown: [0, 2] } as Record<string, number[]>)[e.key];
    if (step) { e.preventDefault(); setAim((a) => ({ x: pct((a?.x ?? 50) + step[0] * (e.shiftKey ? 5 : 1)), y: pct((a?.y ?? 50) + step[1] * (e.shiftKey ? 5 : 1)) })); return; }
    if (e.key === "Enter") { e.preventDefault(); const a = aim ?? { x: 50, y: 50 }; onPick({ ...a, viewport }); return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onLeave?.(); }
  };
  const shown = pins.filter((p) => p.viewport === viewport && p.x !== null && p.y !== null);
  const fan = fanned(shown);
  return (
    <div className={`pin-layer${capturing ? " capturing" : ""}`} onClick={click} onKeyDown={key} tabIndex={capturing ? 0 : undefined} role="group"
      aria-label={capturing ? "Click where the note goes, or move the target with the arrow keys and press Enter. Escape leaves Comment." : "Pinned notes on the page"}>
      {shown.map((p) => { const f = fan.get(p.id) ?? { dx: 0, dy: 0 }; return (
        <button key={p.id} type="button" className={`pin-dot${active === p.id ? " on" : ""}`}
          style={{ left: `calc(${p.x}% + ${f.dx}px)`, top: `calc(${p.y}% + ${f.dy}px)` }}
          aria-label={`Note ${p.n}: ${p.body}`} onClick={(e) => { e.stopPropagation(); onSelect(p.id); }}><span>{p.n}</span></button>
      ); })}
      {capturing && aim && !draft && <span className="pin-dot target" style={{ left: `${aim.x}%`, top: `${aim.y}%` }} aria-hidden="true"><span>+</span></span>}
      {draft && draft.viewport === viewport && draft.x !== null && <span className="pin-dot draft" style={{ left: `${draft.x}%`, top: `${draft.y}%` }} aria-hidden="true"><span>+</span></span>}
    </div>
  );
}

const MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
const clock = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const extOf = (type: string) => /mp4|m4a|aac/.test(type) ? "m4a" : /ogg/.test(type) ? "ogg" : /wav/.test(type) ? "wav" : "webm";

/** A voice note: up to VOICE_SECONDS, stopped by hand or at the cap, played back before it's sent, recorded again or
 *  taken off. A browser that can't record says so, and a typed note still works.
 *  One start at a time (review round 1): Record is off while the browser asks for the microphone, and a microphone that
 *  arrives after the composer was closed, the recording cancelled or another start began is stopped at once, so a
 *  hidden composer never records and two streams never overlap. */
export function useRecorder() {
  const can = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";
  const [mode, setMode] = useState<"idle" | "asking" | "rec" | "done">("idle");
  const [clip, setClip] = useState<{ blob: Blob; url: string; ms: number } | null>(null);
  const [ms, setMs] = useState(0);
  const [note, setNote] = useState(can ? "" : "This browser can’t record here. You can still type a note.");
  const rec = useRef<{ r: MediaRecorder; s: MediaStream; chunks: Blob[]; t0: number; tick: number; drop: boolean } | null>(null);
  // the start that's asking for the microphone now (each start gets its own token; a cancel moves it on)
  const turn = useRef(0);
  const asking = useRef(false);
  const alive = useRef(true);
  const stop = useCallback((drop = false) => {
    if (drop) { turn.current++; asking.current = false; }
    const x = rec.current;
    if (!x) { if (drop) setMode((m) => (m === "asking" ? "idle" : m)); return; }
    clearInterval(x.tick);
    x.drop = drop;
    if (x.r.state !== "inactive") x.r.stop();
    x.s.getTracks().forEach((t) => t.stop());
    if (drop) { rec.current = null; setMode("idle"); }
  }, []);
  const clear = useCallback(() => { setClip((c) => { if (c) URL.revokeObjectURL(c.url); return null; }); setMs(0); setMode("idle"); }, []);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; stop(true); setClip((c) => { if (c) URL.revokeObjectURL(c.url); return null; }); };
  }, [stop]);
  const start = useCallback(async () => {
    if (asking.current || rec.current) return;
    clear(); setNote("");
    const mine = ++turn.current;
    asking.current = true;
    setMode("asking");
    let s: MediaStream;
    try { s = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch {
      if (turn.current === mine) { asking.current = false; if (alive.current) { setNote("The microphone isn’t available. You can still type a note."); setMode("idle"); } }
      return;
    }
    // cancelled, closed or started again while the browser asked: this microphone is let go at once
    if (turn.current !== mine || !alive.current) { s.getTracks().forEach((t) => t.stop()); return; }
    asking.current = false;
    const mime = MIMES.find((m) => { try { return MediaRecorder.isTypeSupported(m); } catch { return false; } }) ?? "";
    let r: MediaRecorder;
    try { r = mime ? new MediaRecorder(s, { mimeType: mime }) : new MediaRecorder(s); }
    catch { s.getTracks().forEach((t) => t.stop()); setNote("This browser can’t record here. You can still type a note."); setMode("idle"); return; }
    const x = { r, s, chunks: [] as Blob[], t0: Date.now(), tick: 0, drop: false };
    rec.current = x;
    r.ondataavailable = (e) => { if (e.data?.size) x.chunks.push(e.data); };
    r.onstop = () => {
      if (rec.current === x) rec.current = null;
      if (x.drop || !alive.current) return;
      const blob = new Blob(x.chunks, { type: (r.mimeType || mime || "audio/webm").split(";")[0] });
      if (!blob.size) { setNote("Nothing was recorded. Try again."); setMode("idle"); return; }
      if (blob.size > VOICE_MAX) { setNote("That recording is over 10 MB. Record a shorter one."); setMode("idle"); return; }
      setClip({ blob, url: URL.createObjectURL(blob), ms: Math.min(VOICE_SECONDS * 1000, Date.now() - x.t0) });
      setMode("done");
    };
    // a recorder that won't start lets the microphone go at once (review round 2, T8)
    try { r.start(1000); } catch {
      x.drop = true;
      if (rec.current === x) rec.current = null;
      s.getTracks().forEach((t) => t.stop());
      if (alive.current) { setNote("This browser can’t record here. You can still type a note."); setMode("idle"); }
      return;
    }
    setMode("rec"); setMs(0);
    x.tick = window.setInterval(() => {
      const gone = Date.now() - x.t0;
      setMs(gone);
      if (gone >= VOICE_SECONDS * 1000) stop();
    }, 250);
  }, [clear, stop]);
  return { can, mode, clip, ms, note, start, stop, clear };
}

/** Leave a note where the owner clicked (or with no spot, on a phone): words, a voice note or both, and "Also add to
 *  Tasks". Save waits for Stop while a recording runs. */
export function PinComposer({ project, projectRef, target, draft, voiceOn = true, onSaved, onCancel }: {
  project: string; projectRef?: string; target: string; draft: Draft; voiceOn?: boolean; onSaved: (id: string) => void; onCancel: () => void;
}) {
  const [body, setBody] = useState("");
  const [task, setTask] = useState(false);
  const [busy, setBusy] = useState(false);
  const [say, setSay] = useState<{ text: string; error?: boolean } | null>(null);
  const voice = useRecorder();
  const recording = voice.mode === "rec" || voice.mode === "asking";
  const save = async () => {
    if (recording) { setSay({ text: "Stop the recording first.", error: true }); return; }
    if (!body.trim() && !voice.clip) { setSay({ text: "Type a note or record a voice note.", error: true }); return; }
    if (isDemo()) { setSay({ text: "Demo mode — nothing was saved or sent", error: true }); return; }
    const fields: Record<string, string> = { target, viewport: draft.viewport, x: draft.x === null ? "" : String(draft.x), y: draft.y === null ? "" : String(draft.y),
      body: body.trim(), task: task ? "1" : "", ...(voice.clip && { seconds: String(Math.round(voice.clip.ms / 1000)) }), ...(projectRef && { projectRef }) };
    setBusy(true); setSay({ text: voice.clip ? "Saving the note and its voice note…" : "Saving…" });
    try {
      const url = `/os/api/projects/${encodeURIComponent(project)}/pins`;
      let saved: { id: string };
      if (voice.clip) {
        const form = new FormData();
        for (const [k, v] of Object.entries(fields)) form.append(k, v);
        form.append("file", voice.clip.blob, `voice.${extOf(voice.clip.blob.type)}`);
        saved = await api(url, { method: "POST", body: form });
      } else saved = await api(url, { method: "POST", json: { ...fields, x: draft.x, y: draft.y, task } });
      voice.clear();
      onSaved(saved.id);
    } catch (e: any) {
      setSay({ text: e.message || "That couldn’t be saved. Try again.", error: true });
    } finally { setBusy(false); }
  };
  return (
    <form className="pin-compose panel" onSubmit={(e) => { e.preventDefault(); void save(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); voice.stop(true); onCancel(); } }} aria-label="Leave a note">
      <Sec level={3} label={draft.x === null ? "Leave a Note" : "Leave a Pinned Note"} />
      <p className="pin-where">{draft.x === null ? `${PIN_VIEWPORT_LABELS[draft.viewport]} · No spot` : `Pinned at ${pinSpot(draft)}`}</p>
      <label className="pin-field">What should change here?
        <textarea data-draft="" className="textarea" value={body} onChange={(e) => setBody(e.target.value)} maxLength={PIN_BODY_MAX} rows={3} autoFocus />
      </label>
      {voiceOn && <div className="pin-rec">
        <span className="pin-rec-time">{voice.mode === "rec" ? <><span className="pin-rec-dot" aria-hidden="true" />Recording {clock(voice.ms)} / {clock(VOICE_SECONDS * 1000)}</>
          : voice.mode === "asking" ? "Waiting for the microphone…"
          : voice.clip ? `Voice note · ${clock(voice.clip.ms)}` : `Voice note · up to ${VOICE_SECONDS} s`}</span>
        <div className="pin-rec-btns">
          {(voice.mode === "idle" || voice.mode === "asking") && voice.can && <Button disabled={voice.mode === "asking"} onClick={() => void voice.start()} icon={<Mic size={13} />}>Record voice note</Button>}
          {voice.mode === "rec" && <Button kind="primary" onClick={() => voice.stop()} icon={<Square size={12} />}>Stop</Button>}
          {voice.mode === "done" && <>
            <Button onClick={() => void voice.start()} icon={<RotateCcw size={13} />}>Re-record</Button>
            <Button onClick={voice.clear} icon={<Trash2 size={13} />}>Remove</Button>
          </>}
        </div>
        {voice.clip && <audio controls src={voice.clip.url} />}
        {voice.note && <p className="pin-rec-note">{voice.note}</p>}
      </div>}
      <label className="pin-tick"><input type="checkbox" checked={task} onChange={(e) => setTask(e.target.checked)} /> Also add to Tasks</label>
      {say && <p className={`pin-say${say.error ? " error" : ""}`} role="status">{say.text}</p>}
      <div className="pin-btns">
        <Button kind="ghost" onClick={() => { voice.stop(true); onCancel(); }}>Cancel</Button>
        <Button kind="primary" type="submit" disabled={busy || recording} title={recording ? "Stop the recording to save" : undefined}>Save note</Button>
      </div>
      {recording && <p className="pin-rec-note">Stop the recording to save.</p>}
    </form>
  );
}

/** What a voice note's words say, or where they stand. */
export function Transcript({ status, text }: { status: PinNote["transcriptStatus"]; text: string }) {
  if (status === "done" && text) return <p className="pin-transcript">{text}</p>;
  return <p className="pin-meta">{TRANSCRIPT_WORDS[status ?? "unavailable"] || "Voice note saved."}</p>;
}

/** The notes on this page, numbered as their markers are. A chip takes the preview to the note's screen size (and out of
 *  the 3D Showcase). A client's name carries a small "Client" tag. */
export function PinList({ project, pins, active, onShow }: { project: string; pins: PinNote[]; active: string | null; onShow: (p: PinNote) => void }) {
  const rows = useRef<Record<string, HTMLLIElement | null>>({});
  useEffect(() => { if (active) rows.current[active]?.scrollIntoView?.({ block: "nearest" }); }, [active]);
  if (!pins.length) return <p className="pin-empty muted">No pinned notes yet. Turn on Comment, then click the page where something should change.</p>;
  return (
    <ol className="pin-list">
      {pins.map((p) => (
        <li key={p.id} ref={(el) => { rows.current[p.id] = el; }} className={`pin-row${active === p.id ? " on" : ""}`}>
          <span className="pin-num">{p.n}</span>
          <div className="pin-body">
            <p className="pin-meta">
              {p.x === null ? <span className="pin-chip still" title="Left from a phone, without a spot">{p.spot ?? pinSpot(p)}</span>
                : <button type="button" className="pin-chip" onClick={() => onShow(p)} title={`Show it at ${PIN_VIEWPORT_LABELS[p.viewport]} size`}>{p.spot ?? pinSpot(p)}</button>}
              <span>{p.by}{p.client && <span className="pin-client">Client</span>} · {when(p.at)}{p.taskId ? " · Added to Tasks" : ""}</span>
            </p>
            {p.body && p.body !== "Voice note" && <p className="pin-text">{p.body}</p>}
            {p.audio && <>
              <p className="pin-voice-len">Voice note{p.seconds ? ` · ${clockLength(p.seconds)}` : ""}</p>
              <audio controls preload="metadata" src={pinAudioUrl(project, p.id)} />
              <Transcript status={p.transcriptStatus} text={p.transcript} />
            </>}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** The 3D Showcase's tilt: drag, arrow keys and presets, held to ±22°; flat with reduced motion. */
export function useTilt(on: boolean) {
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [t, setT] = useState({ x: 6, y: -14 });
  const drag = useRef<{ x: number; y: number; t: { x: number; y: number }; id: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const clamp = (n: number) => Math.max(-22, Math.min(22, n));
  const set = (x: number, y: number) => setT({ x: clamp(x), y: clamp(y) });
  useEffect(() => { if (on) setT({ x: 6, y: -14 }); }, [on]);
  const shown = reduced || !on ? { x: 0, y: 0 } : t;
  return {
    reduced, dragging,
    style: { "--rx": `${shown.x}deg`, "--ry": `${shown.y}deg` } as React.CSSProperties,
    preset: (which: "front" | "left" | "right" | "reset") => which === "left" ? set(6, -20) : which === "right" ? set(6, 20) : which === "reset" ? set(6, -14) : set(0, 0),
    handlers: on && !reduced ? {
      onPointerDown: (e: RPointerEvent<HTMLElement>) => { drag.current = { x: e.clientX, y: e.clientY, t, id: e.pointerId }; setDragging(true); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* fine */ } },
      onPointerMove: (e: RPointerEvent<HTMLElement>) => { const d = drag.current; if (d && d.id === e.pointerId) set(d.t.x - (e.clientY - d.y) * 0.2, d.t.y + (e.clientX - d.x) * 0.2); },
      onPointerUp: () => { drag.current = null; setDragging(false); },
      onPointerCancel: () => { drag.current = null; setDragging(false); },
      onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
        const step = ({ ArrowLeft: [0, -4], ArrowRight: [0, 4], ArrowUp: [4, 0], ArrowDown: [-4, 0] } as Record<string, number[]>)[e.key];
        if (step) { e.preventDefault(); set(t.x + step[0], t.y + step[1]); }
      },
      tabIndex: 0,
    } : {},
  };
}
