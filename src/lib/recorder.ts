// Voice recording for Talk it out. Browsers only allow the microphone on HTTPS (or localhost), so on the plain-http
// LAN address this reports why and the page offers the HTTPS one. Every second of audio is also written to this
// browser's IndexedDB until the take is safely uploaded, so a closed tab or a crash doesn't lose a long ramble.
import { useCallback, useEffect, useRef, useState } from "react";

export type RecState = "idle" | "starting" | "recording" | "paused";

const DB = "bwos-recorder", STORE = "chunks";
function idb(): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { autoIncrement: true });
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch { res(null); }
  });
}
async function idbPut(v: { session: string; projectId: string; mime: string; at: number; blob: Blob }) {
  const db = await idb();
  if (!db) return;
  try { db.transaction(STORE, "readwrite").objectStore(STORE).add(v); } catch {}
}
export async function unsavedRecordings(): Promise<{ session: string; projectId: string; mime: string; at: number; blob: Blob }[]> {
  const db = await idb();
  if (!db) return [];
  const rows: any[] = await new Promise((res) => {
    try { const q = db.transaction(STORE).objectStore(STORE).getAll(); q.onsuccess = () => res(q.result ?? []); q.onerror = () => res([]); } catch { res([]); }
  });
  const by = new Map<string, any[]>();
  for (const r of rows) { const l = by.get(r.session) ?? []; l.push(r); by.set(r.session, l); }
  return [...by.values()].map((l) => ({ session: l[0].session, projectId: l[0].projectId, mime: l[0].mime, at: l[0].at, blob: new Blob(l.map((x) => x.blob), { type: l[0].mime }) }));
}
export async function forgetRecording(session: string) {
  const db = await idb();
  if (!db) return;
  await new Promise<void>((res) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const c = store.openCursor();
      c.onsuccess = () => { const cur = c.result; if (!cur) return; if (cur.value.session === session) cur.delete(); cur.continue(); };
      tx.oncomplete = () => res(); tx.onerror = () => res();
    } catch { res(); }
  });
}

export const canRecord = () =>
  window.isSecureContext && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined";

const pickMime = () => ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? "";
export const extFor = (mime: string) => (mime.includes("mp4") ? "m4a" : mime.includes("ogg") ? "ogg" : "webm");

// A mic that sends pure digital silence: on a Mac this is the browser missing System Settings → Privacy & Security →
// Microphone (the site is allowed, macOS hands it zeros). Seen for real on 2026-09-28: three takes at −91 dB that
// Whisper "heard" as "Thank you." Detected from the samples (peak) and from what the encoder produces (bytes/s).
export const SILENT_HELP = "On a Mac, open System Settings → Privacy & Security → Microphone, turn on this browser, then quit and reopen it. Or pick another mic.";
const MIC_KEY = "bwos.mic";

export function useMics() {
  const [mics, setMics] = useState<{ id: string; label: string }[]>([]);
  const [mic, setMicState] = useState(() => { try { return localStorage.getItem(MIC_KEY) ?? ""; } catch { return ""; } });
  const refresh = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices?.enumerateDevices?.() ?? [];
      setMics(all.filter((d) => d.kind === "audioinput" && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })));
    } catch {}
  }, []);
  useEffect(() => {
    refresh();
    navigator.mediaDevices?.addEventListener?.("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", refresh);
  }, [refresh]);
  const setMic = (id: string) => { setMicState(id); try { localStorage.setItem(MIC_KEY, id); } catch {} };
  return { mics, mic, setMic, refresh };
}

export function useRecorder(projectId: string, micId = "") {
  const [state, setState] = useState<RecState>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [silent, setSilent] = useState(false);
  const [micLabel, setMicLabel] = useState("");
  const peak = useRef(0);
  const bytes = useRef(0);
  const meterRan = useRef(false); // the peak only means something if the AudioContext actually ran
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const session = useRef("");
  const stream = useRef<MediaStream | null>(null);
  const ctx = useRef<AudioContext | null>(null);
  const raf = useRef(0);
  const clock = useRef({ started: 0, banked: 0 });
  const silenceCheck = useRef<ReturnType<typeof setTimeout>>(undefined);

  const cleanup = () => {
    cancelAnimationFrame(raf.current);
    clearTimeout(silenceCheck.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    ctx.current?.close().catch(() => {});
    ctx.current = null;
    setLevel(0);
  };
  useEffect(() => () => { if (rec.current?.state !== "inactive") rec.current?.stop(); cleanup(); }, []);
  useEffect(() => {
    if (state !== "recording") return;
    const t = setInterval(() => setElapsed(clock.current.banked + (Date.now() - clock.current.started) / 1000), 250);
    return () => clearInterval(t);
  }, [state]);

  const start = useCallback(async () => {
    setError(null);
    if (!canRecord()) { setError(window.isSecureContext ? "This browser can't record audio." : "Recording needs the HTTPS address."); return; }
    setState("starting");
    setSilent(false);
    // the level meter's AudioContext is made inside the click (browsers start one made later "suspended")
    const ac = new AudioContext();
    ctx.current = ac;
    try {
      const want = { echoCancellation: false, noiseSuppression: false, autoGainControl: true };
      let s: MediaStream;
      try { s = await navigator.mediaDevices.getUserMedia({ audio: micId ? { ...want, deviceId: { exact: micId } } : want }); }
      catch (e: any) {
        if (!micId || (e?.name !== "OverconstrainedError" && e?.name !== "NotFoundError")) throw e;
        s = await navigator.mediaDevices.getUserMedia({ audio: want }); // the saved mic is gone — use the default
      }
      stream.current = s;
      setMicLabel(s.getAudioTracks()[0]?.label ?? "");
      await ac.resume().catch(() => {});
      const mime = pickMime();
      const r = new MediaRecorder(s, mime ? { mimeType: mime, audioBitsPerSecond: 128_000 } : undefined);
      session.current = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      chunks.current = [];
      const type = r.mimeType || mime || "audio/webm";
      r.ondataavailable = (e) => {
        if (!e.data.size) return;
        bytes.current += e.data.size;
        chunks.current.push(e.data);
        idbPut({ session: session.current, projectId, mime: type, at: Date.now(), blob: e.data });
      };
      r.start(1000);
      rec.current = r;
      // input level for the meter, and the loudest sample so far (for the silence check)
      const an = ac.createAnalyser();
      an.fftSize = 1024;
      ac.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(an.fftSize);
      peak.current = 0; bytes.current = 0; meterRan.current = false;
      const tick = () => {
        an.getFloatTimeDomainData(buf);
        if (ac.state === "running") meterRan.current = true;
        let sum = 0;
        for (const x of buf) { sum += x * x; const a = Math.abs(x); if (a > peak.current) peak.current = a; }
        setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4));
        raf.current = requestAnimationFrame(tick);
      };
      tick();
      // after 3 s: nothing above −70 dB (and the meter is really running), or the encoder is producing next to nothing
      silenceCheck.current = setTimeout(() => {
        const quiet = ac.state === "running" ? peak.current < 3e-4 : false;
        const tiny = bytes.current > 0 && bytes.current < 1800; // ~3 s of Opus silence is ~1 KB; speech is ~40 KB
        if (quiet || tiny) setSilent(true);
      }, 3200);
      clock.current = { started: Date.now(), banked: 0 };
      setElapsed(0);
      setState("recording");
    } catch (e: any) {
      cleanup();
      setState("idle");
      setMicLabel("");
      setError(e?.name === "NotAllowedError" ? "Microphone access was blocked — allow it in the browser's site settings." : e?.name === "NotFoundError" ? "No microphone found." : e?.message ?? String(e));
    }
  }, [projectId, micId]);

  const pause = () => { if (rec.current?.state === "recording") { rec.current.pause(); clock.current.banked += (Date.now() - clock.current.started) / 1000; setState("paused"); } };
  const resume = () => { if (rec.current?.state === "paused") { rec.current.resume(); clock.current.started = Date.now(); setState("recording"); } };

  /** Stops and returns the whole recording (and the session id to forget once it's uploaded). */
  const stop = useCallback((): Promise<{ blob: Blob; session: string; seconds: number; silent: boolean } | null> => new Promise((res) => {
    const r = rec.current;
    if (!r || r.state === "inactive") { res(null); return; }
    const seconds = clock.current.banked + (state === "recording" ? (Date.now() - clock.current.started) / 1000 : 0);
    r.onstop = () => {
      cleanup();
      setState("idle");
      const blob = new Blob(chunks.current, { type: r.mimeType || "audio/webm" });
      // silent: the whole take stayed under −70 dB, or it's a few hundred bytes per second (Opus encoding silence)
      const wasSilent = (meterRan.current && peak.current < 3e-4) || (seconds > 2 && blob.size / seconds < 700 && /webm|ogg/.test(blob.type));
      res({ blob, session: session.current, seconds, silent: wasSilent });
    };
    r.stop();
  }), [state]);

  return { state, elapsed, level, error, silent, micLabel, start, pause, resume, stop };
}
