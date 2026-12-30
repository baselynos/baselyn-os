// Live Voice (Realtime) button + duplex call drawer in Crew/Chat header.
// Captures 24kHz PCM16 mono via Web Audio API, streams over /os/api/voice/realtime/ws,
// plays gapless 24kHz PCM16 audio with immediate playback-queue flush on barge_in.
import { useCallback, useEffect, useRef, useState } from "react";
import { AudioLines, Check, Loader2, Mic, MicOff, Phone, PhoneOff, Radio, ShieldAlert, VolumeX } from "lucide-react";
import "./realtime-voice.css";
import { Button } from "../components/ui";
import { plainError } from "../lib/plain-error";
import { api } from "../lib/api";
import { isDemo } from "../lib/demo-mode";
import { ME, OWNER } from "../lib/instance";
import { CallAskCards, nextAsks, type CallAsk } from "./realtime-voice-asks";
import { useData } from "../lib/data";
import { toast, useStore } from "../lib/store";
import {
  OPENAI_REALTIME_VOICES,
  XAI_REALTIME_VOICES,
  VOICE_HEARTBEAT_MS,
  type AgentVoices,
  type RealtimeCallState,
  type RealtimeVoiceStatus,
  type ServerToClientEvent,
} from "../lib/realtime-voice";

const TARGET_SAMPLE_RATE = 24_000;

type TranscriptItem = {
  key: string;
  role: "user" | "assistant";
  text: string;
  final: boolean;
};

type ToolPill = {
  callId: string;
  name: string;
  label: string;
  state: "running" | "done" | "error";
  summary?: string;
};

function resampleTo24k(input: Float32Array, fromRate: number): Float32Array {
  if (fromRate === TARGET_SAMPLE_RATE) return input;
  const ratio = fromRate / TARGET_SAMPLE_RATE;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

function floatToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function pcm16Base64ToFloat32(b64: string): Float32Array {
  const bin = atob(b64);
  const len = bin.length - (bin.length % 2);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(len / 2);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return samples;
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function voiceLabel(st: RealtimeVoiceStatus, agent: AgentVoices): string {
  if (st.provider === "xai") {
    return XAI_REALTIME_VOICES.find((v) => v.id === agent.xaiVoice)?.name ?? agent.xaiVoice;
  }
  return OPENAI_REALTIME_VOICES.find((v) => v.id === agent.openaiVoice)?.name ?? agent.openaiVoice;
}

const WORKLET_CODE = `
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = [];
    this._len = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) {
      const copy = new Float32Array(ch.length);
      copy.set(ch);
      this._buf.push(copy);
      this._len += copy.length;
      if (this._len >= 2048) {
        const merged = new Float32Array(this._len);
        let off = 0;
        for (const chunk of this._buf) { merged.set(chunk, off); off += chunk.length; }
        this._buf = [];
        this._len = 0;
        this.port.postMessage(merged, [merged.buffer]);
      }
    }
    return true;
  }
}
registerProcessor("rtv-pcm-capture", PcmCaptureProcessor);
`;

export function RealtimeVoiceButton({ agentId }: { agentId: string }) {
  const { s, d } = useStore();
  const { reloadAsks } = useData();
  const reloadAsksRef = useRef(reloadAsks);
  useEffect(() => { reloadAsksRef.current = reloadAsks; }, [reloadAsks]);
  const [cfg, setCfg] = useState<RealtimeVoiceStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [callState, setCallState] = useState<RealtimeCallState | "ended">("connecting");
  const [muted, setMuted] = useState(false);
  const [pttMode, setPttMode] = useState(false);
  const [pttHeld, setPttHeld] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [estUsd, setEstUsd] = useState(0);
  const [warning, setWarning] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [tools, setTools] = useState<ToolPill[]>([]);
  const [asks, setAsks] = useState<CallAsk[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureNodeRef = useRef<AudioNode | null>(null);
  const sinkGainRef = useRef<GainNode | null>(null);
  const playSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextPlayTimeRef = useRef<number>(0);
  const mutedRef = useRef(false);
  const pttModeRef = useRef(false);
  const pttHeldRef = useRef(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const localClockRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef<number>(0);
  const rateRef = useRef(0);
  const attempt = useRef(0);
  const lastPing = useRef(0);
  const ready = useRef(false);
  const activeCallRef = useRef(false);

  const demo = isDemo() || s.demo;
  const isOwner = ME.role === "owner";

  const refreshConfig = useCallback(() => {
    if (isDemo() || s.demo || !isOwner) return;
    api<RealtimeVoiceStatus>("/os/api/voice/realtime/config")
      .then((res) => setCfg(res))
      .catch(() => { /* ignore */ });
  }, [s.demo, isOwner]);

  useEffect(() => {
    refreshConfig();
    const onChanged = () => refreshConfig();
    window.addEventListener("bwos:realtime-voice-changed", onChanged);
    return () => window.removeEventListener("bwos:realtime-voice-changed", onChanged);
  }, [refreshConfig]);

  useEffect(() => { mutedRef.current = muted; }, [muted]);
  useEffect(() => { pttModeRef.current = pttMode; }, [pttMode]);
  useEffect(() => { pttHeldRef.current = pttHeld; }, [pttHeld]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcript]);

  const flushPlayback = useCallback(() => {
    for (const src of playSourcesRef.current) {
      try { src.stop(); } catch { /* already ended */ }
      try { src.disconnect(); } catch { /* ignore */ }
    }
    playSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
  }, []);

  const stopCall = useCallback((sendEnd = true, message: string | null = null) => {
    const wasActive = activeCallRef.current;
    ++attempt.current;
    ready.current = false;
    pttHeldRef.current = false;
    activeCallRef.current = false;
    if (localClockRef.current) {
      clearInterval(localClockRef.current);
      localClockRef.current = null;
    }
    flushPlayback();
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      if (sendEnd && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ type: "end" })); } catch { /* ignore */ }
      }
      try { ws.close(1000); } catch { /* ignore */ }
    }
    if (captureNodeRef.current) {
      try { captureNodeRef.current.disconnect(); } catch { /* ignore */ }
      captureNodeRef.current = null;
    }
    if (sinkGainRef.current) {
      try { sinkGainRef.current.disconnect(); } catch { /* ignore */ }
      sinkGainRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try { track.stop(); } catch { /* ignore */ }
      }
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      try { void audioCtxRef.current.close(); } catch { /* ignore */ }
      audioCtxRef.current = null;
    }
    setPttHeld(false);
    setWarning(null);
    setErrorMsg(message);
    setCallState("ended");
    if (wasActive) refreshConfig();
  }, [flushPlayback, refreshConfig]);

  useEffect(() => () => stopCall(true), [stopCall]);

  const enqueueAudio = useCallback((b64: string) => {
    const ctx = audioCtxRef.current;
    if (!ctx || !activeCallRef.current) return;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => { /* ignore */ });
    }
    let samples: Float32Array;
    try {
      samples = pcm16Base64ToFloat32(b64);
    } catch {
      return;
    }
    if (!samples.length) return;
    const buffer = ctx.createBuffer(1, samples.length, TARGET_SAMPLE_RATE);
    buffer.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, nextPlayTimeRef.current);
    nextPlayTimeRef.current = startAt + buffer.duration;
    playSourcesRef.current.add(src);
    src.onended = () => {
      playSourcesRef.current.delete(src);
      try { src.disconnect(); } catch { /* ignore */ }
    };
    try { src.start(startAt); } catch { playSourcesRef.current.delete(src); }
  }, []);

  const startAudioCapture = useCallback(async (ctx: AudioContext, stream: MediaStream) => {
    const source = ctx.createMediaStreamSource(stream);
    const sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);
    sinkGainRef.current = sink;

    const sendFrame = (rawSamples: Float32Array) => {
      if (!ready.current || ctx !== audioCtxRef.current || mutedRef.current) return;
      if (pttModeRef.current && !pttHeldRef.current) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      const resampled = resampleTo24k(rawSamples, ctx.sampleRate);
      const pcm16 = floatToPcm16Base64(resampled);
      try { ws.send(JSON.stringify({ type: "audio", pcm16 })); } catch { /* ignore */ }
    };

    if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      try {
        await ctx.audioWorklet.addModule(url);
        if (ctx !== audioCtxRef.current) return;
        const worklet = new AudioWorkletNode(ctx, "rtv-pcm-capture");
        worklet.port.onmessage = (ev) => {
          if (ev.data instanceof Float32Array) sendFrame(ev.data);
        };
        source.connect(worklet);
        worklet.connect(sink);
        captureNodeRef.current = worklet;
        return;
      } catch {
        // fall back to ScriptProcessorNode below
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    if (ctx !== audioCtxRef.current) return;
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    proc.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      sendFrame(ch);
    };
    source.connect(proc);
    proc.connect(sink);
    captureNodeRef.current = proc;
  }, []);

  const startCall = useCallback(async () => {
    if (isDemo() || s.demo || !cfg) return;
    if (cfg.usage.blockedReason) {
      toast(d, cfg.usage.blockedReason, true);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      toast(d, "Microphone access is not available in this browser.", true);
      return;
    }

    if (activeCallRef.current) return;
    const id = ++attempt.current;
    setOpen(true);
    setCallState("connecting");
    setMuted(false);
    setPttMode(cfg.pushToTalk);
    setPttHeld(false);
    setElapsedSec(0);
    setEstUsd(0);
    setErrorMsg(null);
    setTranscript([]);
    setTools([]);
    setAsks([]);
    setWarning(null);
    activeCallRef.current = true;

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch {
      if (id === attempt.current) stopCall(false, "Microphone permission is needed for Live Voice.");
      return;
    }

    if (id !== attempt.current) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    streamRef.current = stream;

    let ws: WebSocket;
    const path = `/os/api/voice/realtime/ws?agent=${encodeURIComponent(agentId)}`;
    try {
      let ctx: AudioContext;
      try { ctx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE }); }
      catch { ctx = new AudioContext(); }
      audioCtxRef.current = ctx;
      if (ctx.state === "suspended") await ctx.resume();
      if (id !== attempt.current) return;
      await startAudioCapture(ctx, stream);
      if (id !== attempt.current) return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${location.host}${path}`);
    } catch {
      if (id === attempt.current) stopCall(false, "Couldn’t start call audio. Try again.");
      return;
    }
    wsRef.current = ws;

    ws.onmessage = (ev) => {
      if (id !== attempt.current) return;
      let msg: ServerToClientEvent;
      try {
        msg = JSON.parse(String(ev.data)) as ServerToClientEvent;
      } catch {
        return;
      }

      if (msg.type === "ping") {
        lastPing.current = Date.now();
        try { ws.send(JSON.stringify({ type: "pong" })); }
        catch { stopCall(false, "The call lost its connection. Try again."); }
        return;
      }
      if (msg.type === "session_ready") {
        lastPing.current = Date.now();
        pttModeRef.current = msg.pushToTalk;
        ready.current = true;
        rateRef.current = msg.budgetPerMinUsd;
        startedAtRef.current = Date.now();
        setPttMode(msg.pushToTalk);
        if (localClockRef.current) clearInterval(localClockRef.current);
        localClockRef.current = setInterval(() => {
          if (id !== attempt.current) return;
          if (Date.now() - lastPing.current > 2 * VOICE_HEARTBEAT_MS) {
            stopCall(true, "The call lost its connection. Try again.");
            return;
          }
          const sec = Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000));
          setElapsedSec(sec);
          setEstUsd((sec / 60) * rateRef.current);
        }, 1000);
        return;
      }

      if (msg.type === "state") {
        setWarning(null);
        setCallState(msg.state);
        return;
      }

      if (msg.type === "audio") {
        enqueueAudio(msg.pcm16);
        return;
      }

      if (msg.type === "barge_in") {
        flushPlayback();
        setCallState("listening");
        return;
      }

      if (msg.type === "usage_tick") {
        setElapsedSec(msg.elapsedSec);
        setEstUsd(msg.estUsd);
        return;
      }

      if (msg.type === "ask") {
        setAsks((prev) => nextAsks(prev, msg));
        // the bar on top and Approvals show the same step: they hear of it now, not at their next look
        if (msg.state === "needs" || msg.state === "settled") reloadAsksRef.current();
        return;
      }

      if (msg.type === "tool_status") {
        if (msg.name === "look_deeper") return; // it has its own card (the pill is for a phone app without the cards)
        setTools((prev) => {
          const idx = prev.findIndex((t) => t.callId === msg.callId);
          const nextItem: ToolPill = { callId: msg.callId, name: msg.name, label: msg.label, state: msg.state, summary: msg.summary };
          if (idx >= 0) {
            const copy = prev.slice();
            copy[idx] = nextItem;
            return copy;
          }
          return [...prev.slice(-3), nextItem];
        });
        return;
      }

      if (msg.type === "transcript") {
        const key = msg.itemId ? `${msg.role}:${msg.itemId}` : `${msg.role}:live`;
        setTranscript((prev) => {
          const idx = prev.findIndex((t) => t.key === key && (!t.final || !!msg.itemId));
          if (idx >= 0) {
            const cur = prev[idx];
            const text = msg.final && msg.text !== undefined ? msg.text : `${cur.text}${msg.delta ?? ""}`;
            const copy = prev.slice();
            copy[idx] = { ...cur, text, final: msg.final };
            return copy;
          }
          const text = msg.final ? (msg.text ?? msg.delta ?? "") : (msg.delta ?? "");
          if (!text.trim()) return prev;
          return [...prev.slice(-30), { key, role: msg.role, text, final: msg.final }];
        });
        return;
      }

      if (msg.type === "error") {
        if (msg.fatal) stopCall(false, msg.message);
        else setWarning(msg.message);
      }
    };

    ws.onerror = () => {
      if (id !== attempt.current) return;
      const failedSetup = !ready.current;
      const fallback = "Couldn’t connect to Live Voice. Try again.";
      stopCall(false, fallback);
      // Browsers hide upgrade refusals. Ask the same owner-only route for
      // the plain reason, without keeping the microphone open while waiting.
      const stopped = attempt.current;
      if (failedSetup) void api(path).catch((error) => {
        if (attempt.current === stopped) setErrorMsg(plainError(error, fallback));
      });
    };
    ws.onclose = () => {
      if (id === attempt.current) stopCall(false);
    };
  }, [agentId, cfg, d, enqueueAudio, flushPlayback, s.demo, startAudioCapture, stopCall]);

  const handleInterrupt = () => {
    if (!ready.current) return;
    flushPlayback();
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      try { wsRef.current.send(JSON.stringify({ type: "interrupt" })); } catch { /* ignore */ }
    }
    setCallState("listening");
  };

  const tapAsk = (id: string, yes: boolean) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    try { wsRef.current.send(JSON.stringify({ type: "tap", id, yes })); } catch { return; }
    setAsks((prev) => prev.map((a) => (a.id === id ? { ...a, tapped: true } : a))); // the OS answers by settling the card
  };

  const startPttHold = () => {
    if (!ready.current || !pttMode || muted) return;
    flushPlayback();
    // Set at once, not after the next paint, so a quick tap still finds the hold to end.
    pttHeldRef.current = true;
    setPttHeld(true);
    setCallState("listening");
  };

  const endPttHold = () => {
    if (!ready.current || !pttHeldRef.current) return;
    pttHeldRef.current = false;
    setPttHeld(false);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      try { wsRef.current.send(JSON.stringify({ type: "commit" })); } catch { /* ignore */ }
    }
    setCallState("thinking");
  };

  // The space bar is the Talk button while a push-to-talk call is up. Never while typing or on another control:
  // there space keeps its own meaning (a space in the message box, a press of the focused button).
  const talkKey = useRef({ start: startPttHold, end: endPttHold });
  talkKey.current = { start: startPttHold, end: endPttHold };
  const talking = open && pttMode && callState !== "ended" && callState !== "connecting";
  useEffect(() => {
    if (!talking) return;
    const elsewhere = (target: EventTarget | null) => target instanceof Element && !target.closest(".rtv-talk")
      && !!target.closest("input, textarea, select, button, a[href], summary, [contenteditable], [role='textbox'], [role='button']");
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.metaKey || e.ctrlKey || e.altKey || elsewhere(e.target)) return;
      e.preventDefault();
      if (!e.repeat) talkKey.current.start();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== "Space" || !pttHeldRef.current) return;
      e.preventDefault();
      talkKey.current.end();
    };
    const away = () => talkKey.current.end();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", away);
      talkKey.current.end();
    };
  }, [talking]);

  const hangUp = () => {
    stopCall(true);
    setOpen(false);
  };

  const agent = cfg?.agents.find(a => a.id === agentId);
  if (demo || !isOwner || !cfg || !agent || (!open && (!cfg.enabled || !cfg.activeKeyReady))) return null;

  const agentName = agent.name;
  const ended = callState === "ended";
  const controlsDisabled = ended || callState === "connecting";

  const runningTool = tools.find((t) => t.state === "running");
  const statusText = ended
    ? "Call ended"
    : callState === "connecting"
      ? "Connecting…"
      : runningTool
        ? `Thinking · ${runningTool.label}…`
        : muted
          ? "Muted"
          : pttMode && !pttHeld && callState === "listening"
            ? "Hold to talk"
            : callState === "speaking"
              ? "Speaking"
              : callState === "thinking"
                ? "Thinking…"
                : "Listening";

  return (
    <>
      <Button
        type="button"
        className="rtv-call-btn" size="sm" pressed={open}
        title={cfg.usage.blockedReason ?? `Start a live voice call with ${agentName}`}
        onClick={() => (open ? hangUp() : void startCall())}
      >
        {open ? <AudioLines size={12} /> : <Phone size={12} />}
        <span>{open ? (ended ? "Close" : "Hang up") : "Live call"}</span>
      </Button>

      {open && (
        <div className="rtv-drawer" role="dialog" aria-label={`Live Voice Call with ${agentName}`}>
          <div className="rtv-drawer-head">
            <div className="rtv-drawer-who">
              <div className="rtv-drawer-name">
                <Radio size={13} />
                <span>{agentName} · Live Voice</span>
              </div>
              <div className="rtv-drawer-sub">
                <span>{cfg.provider === "xai" ? "xAI Grok" : cfg.openaiModel === "gpt-realtime-2.1" ? "OpenAI Flagship" : "OpenAI Mini"}</span>
                <span>·</span>
                <span>{voiceLabel(cfg, agent)}</span>
                <span>·</span>
                <span>{pttMode ? "Hold to Talk" : "Hands Free"}</span>
              </div>
            </div>
            <div className="rtv-ticker" aria-label="Call timer and estimated cost">
              <span>{formatTimer(elapsedSec)}</span>
              <span>·</span>
              <span className="rtv-ticker-cost">Est. ${estUsd.toFixed(2)}</span>
            </div>
          </div>

          <div className="rtv-status-band">
            <div className="rtv-status-left">
              <div className={`rtv-wave ${ended || muted ? "" : callState}`} aria-hidden="true">
                <span /><span /><span /><span /><span />
              </div>
              <span className="rtv-status-label">{statusText}</span>
            </div>
            {callState === "speaking" && (
              <Button type="button" kind="ghost" size="sm" onClick={handleInterrupt} title="Interrupt and speak">
                <VolumeX size={12} /> Interrupt
              </Button>
            )}
          </div>

          {tools.length > 0 && (
            <div className="rtv-tools" aria-label="Live OS Tools">
              {tools.map((t) => (
                <span key={t.callId} className={`rtv-tool-pill ${t.state}`}>
                  {t.state === "running" ? <Loader2 size={11} className="spin" /> : t.state === "done" ? <Check size={11} /> : <ShieldAlert size={11} />}
                  <span>{t.label}{t.summary ? ` · ${t.summary}` : ""}</span>
                </span>
              ))}
            </div>
          )}

          <CallAskCards asks={asks} ended={ended} onTap={tapAsk} />

          {(errorMsg || warning) && (
            <div style={{ padding: "8px 12px 0" }}>
              <div className="rtv-alert" role="alert">{errorMsg || warning}</div>
            </div>
          )}

          <div className="rtv-transcript" ref={listRef} aria-live="polite">
            {transcript.length === 0 ? (
              <div className="rtv-empty">
                {ended
                  ? "Close this window or try again."
                  : callState === "connecting" ? "Waiting for the call to connect."
                  : pttMode
                    ? `Hold the Talk button below, or the space bar, to speak with ${agentName}.`
                    : `Start speaking — ${agentName} is listening. Quick things come back right away. Harder ones take a minute while you keep talking.`}
              </div>
            ) : (
              transcript.map((item) => (
                <div key={item.key} className={`rtv-turn ${item.role}`}>
                  <div className="rtv-turn-who">{item.role === "user" ? OWNER : agentName}</div>
                  <div className="rtv-turn-text">{item.text}</div>
                </div>
              ))
            )}
          </div>

          <div className="rtv-controls">
            {!ended && <div className="rtv-controls-left">
              <Button
                type="button"
                pressed={muted}
                disabled={controlsDisabled}
                onClick={() => setMuted((m) => !m)}
              >
                {muted ? <MicOff size={13} /> : <Mic size={13} />}
                <span>{muted ? "Unmute" : "Mute"}</span>
              </Button>

              {pttMode && !controlsDisabled && (
                <Button
                  type="button"
                  className="rtv-talk"
                  kind={pttHeld ? "primary" : "default"}
                  disabled={muted}
                  title="Hold to talk" keys="Space"
                  onPointerDown={startPttHold}
                  onPointerUp={endPttHold}
                  onPointerLeave={endPttHold}
                  onPointerCancel={endPttHold}
                >
                  <Mic size={13} />
                  <span>{pttHeld ? "Release to send" : "Hold to talk"}</span>
                </Button>
              )}
            </div>}

            {ended ? (
              <div style={{ display: "flex", gap: 6 }}>
                <Button type="button" onClick={() => void startCall()}>
                  Try again
                </Button>
                <Button type="button" className="rtv-hangup" onClick={hangUp}>
                  Close
                </Button>
              </div>
            ) : (
              <Button type="button" kind="danger" className="rtv-hangup" onClick={hangUp}>
                <PhoneOff size={13} />
                <span>Hang up</span>
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
