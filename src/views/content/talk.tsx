// Talk it out: record (or drop a voice memo), get a raw transcript, then suggested talking points, cuts, cautions
// and a draft in the speaker's own words. His edits and feedback drive the next version; a draft reaches the script only
// as a proposal he accepts in the Script tab.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AlertTriangle, Check, CircleAlert, Copy, Loader2, Mic, Pause, Play, RotateCw, Send, Square, Trash2, Upload, Wand2 } from "lucide-react";
import { api, contentFileUrl, patch, post, type ProjectDetail } from "../../lib/api";
import { toast, useStore } from "../../lib/store";
import { demoNet, isDemo } from "../../lib/demo-mode";
import { draftKey, readDraft, writeDraft } from "../../lib/drafts";
import { pendingSave } from "../../lib/pending-save";
import { hasFiles } from "../../lib/upload";
import { enqueue, fmtBytes, useUploads } from "../../lib/chunk-upload";
import { canRecord, extFor, forgetRecording, SILENT_HELP, unsavedRecordings, useMics, useRecorder } from "../../lib/recorder";
import { copy, Drop, PopButton } from "./common";
import { Button, EmptyLine, Field, IconButton, Loading, Menu, Sec } from "../../components/ui";
import { confirmBox } from "../../components/Dialog";

type Flagged = { quote: string; why: string; found: boolean };
type Version = {
  id: string; n: number; state: "working" | "done" | "failed"; feedback: string; context: string[]; talkingPoints: string[];
  cuts: Flagged[]; cautions: Flagged[]; draft: string; notes: string; editedDraft: string | null; model: string | null;
  error: string | null; proposedDraftId: string | null; createdAt: string; finishedAt: string | null;
};
type Take = {
  id: string; projectId: string; title: string; state: "transcribing" | "ready" | "failed"; transcript: string | null; transcriptEdited: string | null;
  language: string | null; duration: number | null; model: string | null; error: string | null; transcriptRel: string | null; by: string;
  createdAt: string; updatedAt: string; asset: { id: string; name: string; kind: string; size: number | null; rel: string } | null; versions: Version[];
};
type Status = { whisper: { configured: boolean; ok: boolean; model: string | null; error: string | null }; suggestions: string; httpsUrl: string | null; names: string[] };

// The words typed in a version's draft, until the server has them: one save at a time, kept when one fails and through
// leaving the tab or a reload (as a video's own fields are, project-edit.ts)
type Words = { editedDraft?: string };
const wordSaves = new Map<string, ReturnType<typeof pendingSave<Words, void>>>();
function draftWords(versionId: string) {
  const key = draftKey("talk", versionId), demo = isDemo();
  let words = wordSaves.get(key);
  if (!words) wordSaves.set(key, words = pendingSave<Words, void>(readDraft(key, {}), async (typed) => {
    if (demo) return; // a sample take: editing works, nothing is kept
    if (demoNet()) throw new Error("Return from demo mode to save these changes.");
    await patch(`/os/api/content/versions/${versionId}`, typed);
  }, (typed) => writeDraft(key, typed)));
  return words;
}
const noWords = { subscribe: () => () => {}, snapshot: () => null };

const inflight = new Set<string>(); // recorder sessions being uploaded from this page
const stamp = () => { const d = new Date(); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}`; };
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function TalkTab({ detail, changed }: { detail: ProjectDetail; changed: () => void }) {
  const { d } = useStore();
  const pid = detail.project.id;
  const [takes, setTakes] = useState<Take[] | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [showLoose, setShowLoose] = useState(false);
  const load = useCallback(() => api<Take[]>(`/os/api/content/${pid}/takes`).then((t) => { setTakes(t); setSel((s) => s ?? t[0]?.id ?? null); }).catch(() => setTakes([])), [pid]);
  useEffect(() => { load(); api<Status>("/os/api/content/talk/status").then(setStatus).catch(() => {}); }, [load]);
  const busy = takes?.some((t) => t.state === "transcribing" || t.versions.some((v) => v.state === "working"));
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && load(), busy ? 2000 : 15000);
    const back = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [busy, load]);

  const withTake = new Set((takes ?? []).map((t) => t.asset?.id));
  const loose = detail.assets.filter((a) => (a.kind === "audio" || a.kind === "video") && !withTake.has(a.id) && !a.missing);
  const current = takes?.find((t) => t.id === sel) ?? null;

  const startTake = async (assetId: string, title?: string) => {
    const t = await post<Take>(`/os/api/content/${pid}/takes`, { assetId, title });
    setSel(t.id);
    load(); changed();
  };

  const stateOf = (t: Take) => (t.state === "transcribing" ? "Transcribing" : t.state === "failed" ? "Failed" : t.duration ? mmss(t.duration) : "");
  return (
    <div className="talk">
      {isDemo() ? <div className="banner">Recording is off in the demo. Below is a sample take.</div>
        : <Recorder pid={pid} status={status} onUploaded={startTake} folderReady={!!detail.folder?.exists} />}
      {loose.length > 0 && <section>
        <Sec label={`Not Transcribed Yet · ${loose.length}`} help="Recordings already on this video that haven't been talked through here." open={showLoose} onToggle={setShowLoose} />
        {showLoose && <div className="panel">{loose.map((a) => (
          <div key={a.id} className="list-row"><span className="list-row-main"><span className="list-row-title">{a.name}</span><span className="list-row-meta">{fmtBytes(a.size)}</span></span>
            <Button size="sm" icon={<Wand2 size={12} />} onClick={() => startTake(a.id).catch((e) => toast(d, e.message, true))}>Transcribe</Button></div>
        ))}</div>}
      </section>}
      {current ? <TakeView key={current.id} take={current} detail={detail} status={status} reload={() => { load(); changed(); }}
        others={takes!.length > 1 && <Menu label="Takes" text={<Drop>{takes!.length} takes</Drop>} align="end" items={takes!.map((t) => ({ label: t.title, hint: stateOf(t), on: t.id === sel, onClick: () => setSel(t.id) }))} />} />
        : takes?.length === 0 && <EmptyLine>Talk the video through out loud. You get the transcript, the points in your words, suggested cuts and a first draft to steer.</EmptyLine>}
    </div>
  );
}

function Recorder({ pid, status, onUploaded, folderReady }: { pid: string; status: Status | null; onUploaded: (assetId: string, title?: string) => Promise<void>; folderReady: boolean }) {
  const { d } = useStore();
  const mics = useMics();
  const rec = useRecorder(pid, mics.mic);
  // device names only appear once the browser has mic permission — re-read them after the first recording starts
  useEffect(() => { if (rec.state === "recording") mics.refresh(); }, [rec.state]);
  const [title, setTitle] = useState("");
  const [over, setOver] = useState(false);
  const [recover, setRecover] = useState<{ session: string; mime: string; at: number; blob: Blob }[]>([]);
  const uploads = useUploads(pid).filter((j) => j.dest === "voice" && j.state !== "done");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { unsavedRecordings().then((r) => setRecover(r.filter((x) => x.projectId === pid && !inflight.has(x.session) && x.blob.size > 0))); }, [pid, rec.state]);

  const send = (file: File, session?: string, t?: string) => {
    if (session) inflight.add(session);
    enqueue(pid, [file], () => "voice", {
      onDone: async (st) => {
        try {
          await onUploaded(st.assetId!, t);
          if (session) { await forgetRecording(session); inflight.delete(session); }
        } catch (e: any) { toast(d, e.message, true); }
      },
    });
  };
  const stopAndKeep = async () => {
    const r = await rec.stop();
    if (!r || !r.blob.size) return;
    if (r.silent && !await confirmBox({ title: "That take is silent. Keep it anyway?", body: `No sound came through from ${rec.micLabel || "the microphone"}.\n\n${SILENT_HELP}`, yes: "Keep it", no: "Throw it away" })) {
      await forgetRecording(r.session);
      return;
    }
    send(new File([r.blob], `${stamp()} talk-it-out.${extFor(r.blob.type)}`, { type: r.blob.type }), r.session, title.trim() || undefined);
    setTitle("");
  };
  const discard = async () => {
    if (!await confirmBox({ title: "Throw this recording away?", yes: "Throw it away", danger: true })) return;
    const r = await rec.stop();
    if (r) await forgetRecording(r.session);
  };
  const dropFiles = (files: FileList | File[]) => {
    for (const f of [...files]) {
      if (!/^(audio|video)\//.test(f.type) && !/\.(m4a|mp3|wav|aac|ogg|opus|webm|mov|mp4|caf|flac)$/i.test(f.name)) { toast(d, `${f.name} isn't audio or video`, true); continue; }
      send(f, undefined, title.trim() || f.name.replace(/\.[^.]+$/, ""));
    }
    setTitle("");
  };

  const secureHere = canRecord();
  const w = status?.whisper;
  const live = rec.state === "recording" || rec.state === "paused";
  return (
    <div className={`recorder ${over ? "over" : ""}`}
      onDragOver={(e) => { if (hasFiles(e)) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); setOver(false); dropFiles(e.dataTransfer.files); }}>
      <div className="rec-main">
        {live ? <button type="button" className="rec-btn live" aria-label="Stop and keep" onClick={stopAndKeep} title="Stop and keep"><Square size={18} /></button>
          : <button type="button" className="rec-btn" aria-label="Start recording" disabled={!secureHere || !folderReady || rec.state === "starting"} onClick={rec.start} title={secureHere ? "Start recording" : "Recording needs the OS's secure address"}><Mic size={22} /></button>}
        {live ? <>
          <span className="num rec-time" role="timer">{mmss(rec.elapsed)}</span>
          <span className="rec-meter" title={rec.micLabel ? `Recording from ${rec.micLabel}` : undefined}><i style={{ width: `${Math.round(rec.level * 100)}%` }} /></span>
          <span className="grow dim small">{rec.state === "paused" ? "Paused" : rec.micLabel}</span>
          {rec.state === "recording" ? <Button icon={<Pause size={13} />} onClick={rec.pause}>Pause</Button> : <Button icon={<Play size={13} />} onClick={rec.resume}>Resume</Button>}
          <Button kind="primary" icon={<Check size={13} />} onClick={stopAndKeep}>Stop and keep</Button>
          <IconButton label="Throw it away" icon={<Trash2 size={14} />} onClick={discard} />
        </> : <>
          <input className="input rec-name" aria-label="What's this take about?" placeholder="What's this take about? (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
          {secureHere && mics.mics.length > 1 && <PopButton text="Microphone" label="Microphone">
            <Field label="Record from"><select className="select" value={mics.mics.some((m) => m.id === mics.mic) ? mics.mic : ""} onChange={(e) => mics.setMic(e.target.value)}>
              <option value="">The computer's own choice</option>
              {mics.mics.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select></Field>
          </PopButton>}
          <Button icon={<Upload size={13} />} title="A voice memo or a clip. You can also drop it here." onClick={() => input.current?.click()}>Use a recording</Button>
          <input ref={input} type="file" accept="audio/*,video/*,.m4a,.caf" hidden onChange={(e) => { if (e.target.files) dropFiles(e.target.files); e.target.value = ""; }} />
        </>}
      </div>
      {rec.error && <div className="alert-text small">{rec.error}</div>}
      {rec.silent && live && <div className="alert-text small">Nothing's coming through from {rec.micLabel || "the microphone"}. {SILENT_HELP}</div>}
      {!secureHere && (
        <div className="field-hint">The microphone only works on the OS's secure address.{" "}
          {status?.httpsUrl ? <>Open <a href={status.httpsUrl} target="_blank" rel="noreferrer">{status.httpsUrl.replace(/^https:\/\//, "")}</a> to record</> : "Open the OS there to record"}, or use a recording.
        </div>
      )}
      {!folderReady && <div className="field-hint">Recordings are kept in this video's folder. Create or link one above first.</div>}
      {recover.map((r) => (
        <div key={r.session} className="banner">
          <AlertTriangle size={14} /><span>A recording from {new Date(r.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ({fmtBytes(r.blob.size)}) wasn't uploaded. It's only in this browser.</span>
          <Button size="sm" onClick={() => { send(new File([r.blob], `${stamp()} talk-it-out (recovered).${extFor(r.mime)}`, { type: r.mime }), r.session, "Recovered take"); setRecover((x) => x.filter((y) => y.session !== r.session)); }}>Upload it</Button>
          <Button kind="ghost" size="sm" onClick={async () => { if (await confirmBox({ title: "Delete this unsaved recording?", body: "It's only in this browser, so it can't be brought back.", yes: "Delete", danger: true })) { await forgetRecording(r.session); setRecover((x) => x.filter((y) => y.session !== r.session)); } }}>Discard</Button>
        </div>
      ))}
      {uploads.map((j) => (
        <div key={j.key} className="rec-up small">
          {j.state === "failed" ? <CircleAlert size={13} className="alert-text" /> : <Loader2 size={13} className="spin" />}
          <span className="ellipsis">{j.name}</span>
          <span className={j.state === "failed" ? "alert-text" : "dim num"}>{j.state === "verifying" ? "Checking what was saved…" : j.state === "failed" ? j.error : `${Math.round((j.sent / j.size) * 100)}%`}</span>
        </div>
      ))}
      {w && !w.ok && <div className="alert-text small">Transcription isn't available right now{w.error ? `: ${w.error}` : "."}</div>}
    </div>
  );
}

function TakeView({ take, detail, reload, status, others }: { take: Take; detail: ProjectDetail; reload: () => void; status: Status | null; others: ReactNode }) {
  const names = status?.names ?? [], helper = status?.suggestions ?? "Codex";
  const { d } = useStore();
  const [vn, setVn] = useState<number | null>(null);
  const done = take.versions.filter((v) => v.state !== "working");
  const working = take.versions.find((v) => v.state === "working");
  const v = take.versions.find((x) => x.n === vn) ?? done[done.length - 1] ?? null;
  // the draft on screen: what's typed here, over what the last read brought
  const words = v?.state === "done" ? draftWords(v.id) : null;
  const unsaved = useSyncExternalStore<ReturnType<NonNullable<typeof words>["snapshot"]> | null>((words ?? noWords).subscribe, (words ?? noWords).snapshot);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const text = v ? unsaved?.pending.editedDraft ?? typed[v.id] ?? v.editedDraft ?? v.draft : "";
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Save what's on screen now; false when it couldn't be (it stays there, marked unsaved). */
  const keep = async () => {
    clearTimeout(timer.current);
    if (!words || words.snapshot().pending.editedDraft === undefined) return true;
    const ok = await words.flush();
    if (ok) reload();
    return ok;
  };
  const type = (t: string) => {
    if (!v || !words) return;
    setTyped((x) => ({ ...x, [v.id]: t }));
    words.edit({ editedDraft: t });
    clearTimeout(timer.current);
    timer.current = setTimeout(keep, 900);
  };
  useEffect(() => { void keep(); return () => { void keep(); }; }, [words]); // (left over from before a reload; on the way out)
  const show = async (n: number) => { if (await keep()) setVn(n); };
  useEffect(() => { if (done.length) void show(done[done.length - 1].n); }, [done.length]);

  const act = async (fn: () => Promise<any>, msg?: string) => { try { await fn(); if (msg) toast(d, msg); reload(); } catch (e: any) { toast(d, e.message, true); } };
  const hasBrief = !!(detail.project.fields.outcome || detail.project.fields.context || detail.project.fields.topic);
  const [ctx, setCtx] = useState({ brief: hasBrief, script: false, names: true });
  const [feedback, setFeedback] = useState("");

  const [sending, setSending] = useState(false); // a second press while the first is on its way would send it twice
  const sendWords = async (fn: () => Promise<any>, msg?: string) => {
    setSending(true);
    await act(async () => { if (!await keep()) throw new Error("Your latest words couldn't be saved, so nothing was sent. Try again."); await fn(); }, msg);
    setSending(false);
  };
  const send = () => sendWords(async () => { await post(`/os/api/content/takes/${take.id}/versions`, { feedback, context: ctx, baseDraft: v ? text : undefined }); setFeedback((f) => (f === feedback ? "" : f)); });
  const ticked = [ctx.brief && "brief", ctx.script && "script", ctx.names && "names"].filter(Boolean).length;
  return (
    <div className="take">
      <div className="take-head">
        <input className="input bare take-title" aria-label="Take name" title={`${new Date(take.createdAt).toLocaleString()}${take.duration ? ` · ${mmss(take.duration)}` : ""}`} defaultValue={take.title} onBlur={(e) => e.target.value !== take.title && act(() => patch(`/os/api/content/takes/${take.id}`, { title: e.target.value }))} />
        {take.asset && <audio className="take-audio" controls preload="none" src={contentFileUrl(take.asset.id)} />}
        {others}
      </div>
      {take.state === "transcribing" && <div className="banner" role="status"><Loader2 size={14} className="spin" /> Transcribing. A long take needs a minute or two.</div>}
      {take.state === "failed" && (
        <div className="banner alert" role="alert"><span>Transcription failed: {take.error}</span>
          <Button size="sm" icon={<RotateCw size={12} />} onClick={() => act(() => post(`/os/api/content/takes/${take.id}/transcribe`))}>Try again</Button></div>
      )}
      {take.state === "ready" && (
        <div className="take-grid">
          <Transcript take={take} v={v} reload={reload} />
          <section className="take-notes">
            {!v && !working && <><Sec label="Suggestions" level={3} /><EmptyLine>None yet. Ask for them below.</EmptyLine></>}
            {working && !v && <Loading label="Reading your take…" />}
            {v?.state === "failed" && <><Sec label="Suggestions" level={3} /><div className="alert-text small">Version {v.n} failed: {v.error}</div></>}
            {v?.state === "done" && (
              <>
                {v.talkingPoints.length > 0 && <><Sec label="Talking Points" level={3} help={v.notes || undefined} /><ul className="sug-list">{v.talkingPoints.map((t, i) => <li key={i}>{t}</li>)}</ul></>}
                {v.cuts.length > 0 && <><Sec label="Suggested Cuts" level={3} />{v.cuts.map((c, i) => <Flag key={i} f={c} />)}</>}
                {v.cautions.length > 0 && <><Sec label={<span className="alert-text">Careful Before Publishing</span>} level={3} />{v.cautions.map((c, i) => <Flag key={i} f={c} />)}</>}
                {v.notes && !v.talkingPoints.length && <p className="muted small">{v.notes}</p>}
              </>
            )}
          </section>
          <section className="take-draft">
            <Sec label="Draft" level={3} help={v?.state === "done" ? `Made from ${v.context.length ? v.context.join(", ") : "the transcript only"}${v.feedback ? `, and your note: “${v.feedback.slice(0, 80)}”` : ""}. Your changes are kept, and the next version builds on them.` : undefined}
              right={take.versions.length > 1 && <Menu label="Versions" text={<Drop>{working ? "Working…" : `Version ${v?.n ?? 1}`}</Drop>} align="end" items={take.versions.map((x) => ({ label: `Version ${x.n}`, hint: x.state === "working" ? "Working" : x.state === "failed" ? "Failed" : undefined, disabled: x.state === "working", on: v?.n === x.n, onClick: () => { void show(x.n); } }))} />} />
            {words && <textarea data-draft="" className="textarea draft-edit" aria-label="Draft" value={text} onChange={(e) => type(e.target.value)} />}
            {unsaved?.pending.editedDraft !== undefined && (unsaved.error ? <div className="banner alert" role="alert"><span>Not saved. Your words are kept here.</span><Button size="sm" onClick={keep}>Try again</Button></div>
              : <div className="field-hint" role="status">Saving…</div>)}
            {v && <textarea data-draft="" className="textarea" rows={2} aria-label="What should change?" placeholder="What should change? Keep the first story, cut the second, make the opening punchier" value={feedback} onChange={(e) => setFeedback(e.target.value)} />}
            <div className="row-actions">
              {v?.state === "done" && <Button kind="primary" icon={<Send size={13} />} disabled={!!v.proposedDraftId || sending} onClick={() => sendWords(() => post(`/os/api/content/versions/${v.id}/propose`), "Sent to the Script tab. Review it there.")}>{v.proposedDraftId ? "Sent to Script" : "Send to Script for review"}</Button>}
              <Button kind={v?.state === "done" ? "default" : "primary"} icon={<Wand2 size={13} />} disabled={!!working || sending} onClick={send}>{working ? "Working…" : v ? "Revise" : "Get suggestions"}</Button>
              <PopButton kind="ghost" text={`Also send · ${ticked}`} label="What else goes with the transcript">
                <label className="pop-check"><input type="checkbox" checked={ctx.brief} onChange={(e) => setCtx({ ...ctx, brief: e.target.checked })} /> The video's brief</label>
                <label className="pop-check"><input type="checkbox" checked={ctx.script} onChange={(e) => setCtx({ ...ctx, script: e.target.checked })} /> The current script</label>
                <label className="pop-check" title={names.join(", ")}><input type="checkbox" checked={ctx.names} onChange={(e) => setCtx({ ...ctx, names: e.target.checked })} /> How names are spelled</label>
              </PopButton>
              {v?.state === "done" && <IconButton label="Copy the draft" icon={<Copy size={14} />} onClick={() => void copy(text, "Draft copied").then((said) => toast(d, ...said))} />}
            </div>
            <div className="field-hint">Sent to {helper}: this transcript{v ? ", your current draft and your note" : ""}{ctx.brief ? ", the project brief" : ""}{ctx.script ? ", the current script" : ""}{ctx.names ? `, name spellings${names.length ? ` (${names.slice(0, 5).join(", ")}…)` : ""}` : ""}. Nothing from your vault, Honcho or agent memory.</div>
          </section>
        </div>
      )}
    </div>
  );
}

function Flag({ f }: { f: Flagged }) {
  return (
    <div className="flag">
      <span title={f.found ? undefined : "These exact words aren't in the transcript, so it may be a paraphrase"}>“{f.quote}”</span>
      <span className="list-row-meta">{f.why}{!f.found && " · not your exact words"}</span>
    </div>
  );
}

function Transcript({ take, v, reload }: { take: Take; v: Version | null; reload: () => void }) {
  const { d } = useStore();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(take.transcriptEdited ?? take.transcript ?? "");
  useEffect(() => { if (!editing) setText(take.transcriptEdited ?? take.transcript ?? ""); }, [take.transcriptEdited, take.transcript, editing]);
  const shown = take.transcriptEdited ?? take.transcript ?? "";
  // highlight suggested cuts and cautions in the transcript
  const html = useMemo(() => {
    const marks: { q: string; cls: string }[] = [
      ...(v?.cuts ?? []).filter((c) => c.found).map((c) => ({ q: c.quote, cls: "cut" })),
      ...(v?.cautions ?? []).filter((c) => c.found).map((c) => ({ q: c.quote, cls: "caution" })),
    ];
    const ranges: { a: number; b: number; cls: string }[] = [];
    const low = shown.toLowerCase();
    for (const m of marks) { const i = low.indexOf(m.q.toLowerCase()); if (i >= 0) ranges.push({ a: i, b: i + m.q.length, cls: m.cls }); }
    ranges.sort((x, y) => x.a - y.a);
    const out: React.ReactNode[] = [];
    let at = 0;
    for (const r of ranges) { if (r.a < at) continue; out.push(shown.slice(at, r.a)); out.push(<mark key={r.a} className={`tmark ${r.cls}`}>{shown.slice(r.a, r.b)}</mark>); at = r.b; }
    out.push(shown.slice(at));
    return out;
  }, [shown, v]);
  const save = async () => {
    setEditing(false);
    try { await patch(`/os/api/content/takes/${take.id}`, { transcriptEdited: text }); reload(); } catch (e: any) { toast(d, e.message, true); }
  };
  const raw = async () => {
    if (!await confirmBox({ title: "Go back to the raw transcript?", body: "Your corrections are thrown away.", yes: "Use the raw transcript", danger: true })) return;
    await patch(`/os/api/content/takes/${take.id}`, { transcriptEdited: null }); reload();
  };
  return (
    <section className="take-words">
      <Sec label="Transcript" level={3} help={`${take.transcriptEdited ? "Your corrections are used for suggestions, and the raw transcript is kept." : "Struck through is a suggested cut. Red is something to be careful with."}`} right={editing ? <Button size="sm" onClick={save}>Save corrections</Button> : <>
        {take.transcriptEdited && <Button kind="ghost" size="sm" title="Go back to the raw transcript" onClick={raw}>Undo corrections</Button>}
        <Button kind="ghost" size="sm" onClick={() => setEditing(true)}>Correct it</Button>
      </>} />
      {editing ? <textarea className="textarea transcript-edit" aria-label="Transcript" value={text} onChange={(e) => setText(e.target.value)} />
        : <div className="panel transcript">{html}</div>}
    </section>
  );
}

