import { holdsSecretLine, SECRET_NOT_CHAT } from "../lib/secret-line";
import { visibleText } from "../lib/outside-material";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bot, Mic, Square, X } from "lucide-react";
import { has, INSTANCE } from "../lib/instance";
import type { ItemView, PersonView } from "../lib/messages";
import { messageCopy } from "../lib/messages-forward-browser";
import { WITHDRAWN } from "../lib/message-undo";
import { messagesOff, removalHistory, said } from "../lib/messages-data";
import { toast, useStore } from "../lib/store";
import { readMessageFile } from "../lib/message-files";
import { uploadFile, uploadProblem } from "./message-shares";
import { GifLibrary } from "./message-gif-library";
import { Button, Field, IconButton } from "../components/ui";
import { Dialog } from "../components/Dialog";
import "./message-actions.css";

const base = (id: string) => "/os/api/messages/people/" + encodeURIComponent(id);
function usePreview(file?: File) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!file) { setUrl(""); return; }
    const local = URL.createObjectURL(file);
    setUrl(local);
    return () => URL.revokeObjectURL(local);
  }, [file]);
  return url;
}

function VoiceRecorder({ ready, error }: { ready: (f: File) => void; error: (s: string) => void }) {
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [stage, setStage] = useState<"idle" | "starting" | "recording" | "stopping">("idle");
  const request = useRef(0);
  useEffect(() => () => {
    request.current++;
    if (recorder.current?.state === "recording") recorder.current.stop();
    stream.current?.getTracks().forEach((track) => track.stop());
  }, []);
  const stop = () => {
    if (recorder.current?.state === "recording") {
      setStage("stopping");
      recorder.current.stop();
    }
    stream.current?.getTracks().forEach((track) => track.stop());
  };
  useEffect(() => {
    if (stage !== "recording") return;
    const start = Date.now();
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - start) / 1000);
      setElapsed(seconds);
      if (seconds >= 300) stop();
    }, 250);
    return () => clearInterval(timer);
  }, [stage]);
  const start = async () => {
    error("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      error("Voice notes need a browser with microphone access and a secure connection.");
      return;
    }
    const type = ["audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m));
    if (!type) { error("This browser can’t record a supported voice note."); return; }
    const attempt = ++request.current;
    setStage("starting"); setElapsed(0);
    try {
      const source = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (attempt !== request.current) { source.getTracks().forEach((track) => track.stop()); return; }
      stream.current = source;
      const rec = new MediaRecorder(source, { mimeType: type });
      recorder.current = rec;
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
      rec.onerror = () => {
        if (request.current !== attempt) return;
        request.current++;
        source.getTracks().forEach((track) => track.stop());
        error("Recording stopped. Please record again."); setStage("idle");
      };
      rec.onstop = () => {
        source.getTracks().forEach((track) => track.stop());
        if (request.current !== attempt) return;
        setStage("idle");
        const ext = type === "audio/mp4" ? "m4a" : type.split("/")[1];
        const file = new File(parts, "Voice note." + ext, { type });
        if (file.size && file.size <= 24 * 1024 ** 2) ready(file);
        else error("Record a shorter note and try again.");
      };
      rec.start(1000);
      setStage("recording");
    } catch {
      if (request.current !== attempt) return;
      stream.current?.getTracks().forEach((track) => track.stop());
      setStage("idle"); error("Couldn’t record. Check microphone access and try again.");
    }
  };
  return <div className="ma-record">
    {stage === "recording" ? <>
      <span className="dict-dot" /> Recording · {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
      <Button icon={<Square size={13} />} onClick={stop}>Stop</Button>
    </> : <Button disabled={stage !== "idle"} icon={<Mic size={15} />} onClick={() => void start()}>
      {stage === "idle" ? "Start recording" : stage === "starting" ? "Waiting for microphone…" : "Preparing preview…"}
    </Button>}
    <span>Up to 5 minutes. Listen before you send.</span>
  </div>;
}

type QuickProps = { p: PersonView; mode: "voice" | "gif"; close: () => void; sent: () => void };
export function QuickMedia({ p, mode, close, sent }: QuickProps) {
  const [file, setFile] = useState<File>();
  const url = usePreview(file);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState("");
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const gif = mode === "gif";
  const pick = async (name: string, src: string) => {
    setError("");
    setProgress("Opening…");
    const ac = pending.current = new AbortController();
    try {
      const r = await fetch(src, { signal: ac.signal });
      if (!r.ok) throw new Error();
      setFile(new File([await r.blob()], name + ".gif", { type: "image/gif" }));
    } catch { if (!ac.signal.aborted) setError("Couldn’t open this sticker."); }
    finally { setProgress(""); }
  };
  const send = async () => {
    if (!file || progress || messagesOff() || p.state !== "active" || p.mismatch || p.unconfirmed) return;
    setProgress("Sending…"); setError("");
    const ac = pending.current = new AbortController();
    try {
      await uploadFile(base(p.id), file, "", setProgress, ac.signal);
      if (!ac.signal.aborted) sent();
    } catch (e) { if (!ac.signal.aborted) setError(uploadProblem(e)); }
    finally { setProgress(""); }
  };
  return <div className="composer-box msg-form ma-media" role="group" aria-label={gif ? "Stickers" : "Voice Note"}>
    <div className="msg-form-head"><b>{gif ? "Stickers" : "Voice Note"}</b><span className="grow" />
      <Button kind="ghost" size="sm" disabled={!!progress} icon={<X size={14} />} onClick={close}>Cancel</Button>
    </div>
    <div className="msg-form-body">
      {gif && <GifLibrary reviewing={!!file} busy={!!progress} pick={pick} choose={setFile} error={setError} />}
      {file ? <div className="ma-review">
        {url && (gif ? <img alt={file.name} src={url} /> : <audio aria-label="Voice note preview" src={url} controls />)}
        <Button size="sm" disabled={!!progress} onClick={() => { setFile(undefined); setError(""); }}>{gif ? "Choose another" : "Record again"}</Button>
      </div> : gif ? null : <VoiceRecorder ready={setFile} error={setError} />}
      {error && <span role="alert">{error}</span>}
    </div>
    <div className="composer-bar"><span className="ellipsis">To {p.name}{p.handle && " · @" + p.handle}</span><span className="grow" />
      <Button kind="primary" disabled={!file || !url || !!progress || !!p.mismatch || !!p.unconfirmed} onClick={() => void send()}>{progress || "Send"}</Button>
    </div>
  </div>;
}

// An allowlist of the visible fields from one message. Never hand over the thread, locked notes,
// project grants, link previews, contact details or the other side of a question.
function selectedText(it: ItemView) {
  if (it.kind === "text") return it.text;
  if (it.kind === "ask" && it.ask) return [it.ask.title, it.ask.detail, ...it.ask.choices].filter(Boolean).join("\n");
  if (it.kind === "answer" && it.answer) return [it.answer.choice, it.answer.line].filter(Boolean).join("\n");
  if (it.kind === "share" && it.share) return [it.share.title, it.share.detail, it.share.note, it.share.url].filter(Boolean).join("\n");
}

/** Whether a message has its Send to agent button. */
export const forAgent = (it: ItemView) => !!selectedText(it) && has("crew") && INSTANCE.profiles.length > 0;

export function AgentAction({ it, id, sender, warned }: { warned: boolean; it: ItemView; id: string; sender: string }) {
  const { s, d } = useStore();
  const [review, setReview] = useState(false);
  const [profile, setProfile] = useState("");
  const [includeFile, setInclude] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!review) return;
    // The thread can be waiting for older pages when the mailbox changes.
    // Check this review independently, just as for the resulting Crew draft.
    const copy = messageCopy(id, it.id, it.seq)(words => {
      setReview(false);
      pending.current?.abort();
      if (!removalHistory(id).has(it.id)) toast(d, words);
    });
    return () => {
      copy.stop();
      pending.current?.abort();
      if (removalHistory(id).has(it.id)) toast(d, WITHDRAWN);
    };
  }, [id, it.id, it.seq, review]);
  const close = () => { setReview(false); pending.current?.abort(); setError(""); setInclude(false); setProfile(""); };
  const text = selectedText(it);
  if (!text || !forAgent(it)) return null;
  const media = !warned && (it.share?.kind === "song" || it.share?.kind === "file");
  const openDraft = async () => {
    if (busy || s.demo || messagesOff() || !has("crew") || !INSTANCE.profiles.some((a) => a.id === profile)) return;
    if (holdsSecretLine(visibleText(text).replace(/^[ \t>`*_#~-]+/gm, ""))) return setError(SECRET_NOT_CHAT);
    const ac = pending.current = new AbortController();
    setBusy("Preparing…"); setError("");
    try {
      let file: File | undefined;
      if (media && includeFile && it.share) {
        const path = base(id) + "/items/" + encodeURIComponent(it.id);
        const blob = await readMessageFile(path, it.share, ac.signal, setBusy);
        file = new File([blob], visibleText(it.share.title).replace(/[\\/\n]/g, "_").trim() || "Shared file", { type: blob.type });
      }
      if (ac.signal.aborted || messagesOff() || removalHistory(id).has(it.id)) return;
      const watch = it.kind === "text" || it.share?.kind === "file" ? messageCopy(id, it.id, it.seq) : undefined;
      d({ type: "crewDraft", profile, text, send: false, fromMessages: { file, watch, source: { kind: "messages", sender, at: it.at } } });
    } catch { if (!ac.signal.aborted) setError("Couldn’t prepare that file. Try again."); }
    finally { setBusy(""); }
  };
  return <>
    <IconButton className="ma-agent" label="Send to agent" icon={<Bot size={14} />} onClick={() => setReview(true)} />
    {review && <Dialog title="Send to Agent" onClose={close} className="ma-dialog" bodyClassName="ma-panel" footer={<>
      <Button kind="ghost" onClick={close}>Cancel</Button>
      <Button kind="primary" disabled={!profile || s.demo || !!busy} onClick={() => void openDraft()}>{busy || (includeFile ? "Copy file & open draft" : "Open draft")}</Button>
    </>}>
      <Field label="Agent">
        <select className="select" disabled={!!busy} value={profile} onChange={(e) => setProfile(e.target.value)}>
          <option value="">Choose an agent</option>
          {INSTANCE.profiles.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </Field>
      <blockquote>{text}</blockquote>
      {media && has("library") && <label><input type="checkbox" checked={includeFile} disabled={!!busy} onChange={(e) => setInclude(e.target.checked)} /> {(it.attachments?.length ?? 0) > 1 ? "Copy the first file to the agent’s inbox now" : "Copy this file to the agent’s inbox now"}</label>}
      <span>Only this selection goes into a new Crew draft. Review it there before you send.</span>
      {s.demo && <span>Agent handoff is unavailable in demo mode.</span>}
      {error && <span role="alert">{error}</span>}
    </Dialog>}
  </>;
}
