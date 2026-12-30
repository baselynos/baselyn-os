// Jot — drop a thought before it's gone: a sticky note on a board you arrange, a task (tick it off and it goes to the
// Archive), a daily "don't forget" list that starts over at midnight (Mira pings Discord if one isn't done by its time), a
// "remind me" (Mira pings when it's due), or anything copied on one phone to paste on the other. The box lives here, on
// Command and in ⌘⇧J; the phones add clips from their share sheets (server/jot.ts). Phone-first: big targets, one column.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  AlarmClock, Archive, Check, ClipboardPaste, Copy, GripHorizontal, ImagePlus, KeyRound, ListTodo, Loader2, Mic, MoreHorizontal, BellRing,
  NotebookPen, Palette, Pin, Plus, RotateCcw, Search, Smartphone, Square, SquareCheck, StickyNote, X, Brain,
} from "lucide-react";
import { api, del, patch, post, type JotBoard, type JotColor, type JotDelivery, type JotItem, type JotKind, type JotList } from "../lib/api";
import { ask, last } from "../lib/answers";
import { toast, useStore, type JotMode } from "../lib/store";
import { draftKey, useDraft } from "../lib/drafts";
import { useData } from "../lib/data";
import { ago } from "../lib/format";
import { Button, Chip, Empty, EmptyLine, FoldButton, IconButton, LinkButton, Loading, Menu, PageHead, Sec, Seg, Tabs, copyText } from "../components/ui";
import { SideTop } from "../components/SideSection";
import { confirmBox, Dialog } from "../components/Dialog";
import { openMenuAt, type MenuItem } from "../components/ContextMenu";
import { canRecord, forgetRecording, SILENT_HELP, useMics, useRecorder } from "../lib/recorder";
import { ProjectDot, projectPage, useProjects, useScope, type BwProject } from "../lib/projects";
import { EVERY_DAY, fmtClock, fmtDays, fmtWhen, fromLocalInput, goesTo, jotGoesTo, kindHint, parseClock, parseWhen, shortcut, type GoesTo, SHORTCUTS, toLocalInput, TZ } from "../lib/when";
import { AGENT, Agent, APP_NAME, has, OWNER } from "../lib/instance";
import "./jot.css";

export const KIND: Record<JotKind, { label: string; plural: string; icon: typeof Mic; hint: string }> = {
  note: { label: "Note", plural: "Notes", icon: StickyNote, hint: "A sticky note…" },
  task: { label: "Task", plural: "Tasks", icon: ListTodo, hint: "Something to do…" },
  "dont-forget": { label: "Don't forget", plural: "Don't forget", icon: Brain, hint: "Every day… (\"vitamins by 9am\")" },
  remind: { label: "Remind me", plural: "Reminders", icon: AlarmClock, hint: "Remind me to… (\"tomorrow 9am\", \"in 1 h\")" },
  clip: { label: "Clip", plural: "Clipboard", icon: ClipboardPaste, hint: "Paste text or an image…" },
};
const KINDS = Object.keys(KIND) as JotKind[];
type ListMode = Exclude<JotMode, "phones">;
const MODES: { id: ListMode; label: string; counts: keyof JotList["counts"] }[] = [
  { id: "all", label: "All", counts: "all" }, { id: "task", label: "Tasks", counts: "task" }, { id: "dont-forget", label: "Don't Forget", counts: "dont-forget" },
  { id: "remind", label: "Reminders", counts: "remind" }, { id: "clip", label: "Clipboard", counts: "clip" }, { id: "note", label: "Notes", counts: "note" },
  { id: "archive", label: "Done", counts: "archive" },
];
const MODE_ICON: Record<ListMode, typeof Mic> = { all: NotebookPen, task: ListTodo, "dont-forget": Brain, remind: AlarmClock, clip: ClipboardPaste, note: StickyNote, archive: Archive };
const makeLabel = (k: JotKind) => `Make it ${k === "dont-forget" ? "a daily don't forget" : `a ${KIND[k].label.toLowerCase()}`}`;
export const jotChanged = () => window.dispatchEvent(new Event("bwos:jot"));
// Where what's scheduled here is posted: the list's own answer when there's a list, else the summary's (undefined: not
// known yet). Whatever turns a delivery on says the place first, and can't be used until it's known.
const ListDelivery = createContext<JotDelivery | undefined>(undefined);
function useDelivery() {
  const { jot } = useData();
  return useContext(ListDelivery) ?? jot?.delivery;
}
type Item = Exclude<MenuItem, "sep">;
const sending = (item: Item, to: GoesTo): Item => ({ ...item, note: to.words || undefined, disabled: to.wait });
// becoming a daily one never turns a ping back on by itself (it may have had one, and a time, before)
const becomes = (kind: JotKind) => (kind === "dont-forget" ? { kind, ping: false } : { kind });
function Goes({ to }: { to: GoesTo }) {
  const { reloadJot } = useData();
  if (!to.words) return null;
  return (
    <div className="jot-goes" role={to.wait ? "status" : undefined}>
      <BellRing size={13} aria-hidden /> <span>{to.words}{to.wait ? ", so it can't be saved." : "."}</span>
      {to.wait && <LinkButton onClick={() => { jotChanged(); reloadJot(); }}>Check again</LinkButton>}
    </div>
  );
}
const who = (by: string) => (by === "bruce" ? "" : by.startsWith("device:") ? by.slice(7) : by[0].toUpperCase() + by.slice(1));

// A jot can belong to a project (lib/projects): while the OS is scoped, new jots file into it and the lists show its own.
const realScope = (p: BwProject | null) => (p && !p.demo ? p : null);
function projectMenu(it: JotItem, scope: BwProject | null, name: (id: string) => string, upd: (b: any, msg?: string) => unknown): MenuItem[] {
  const out: MenuItem[] = [];
  if (scope && it.project !== scope.id) out.push({ label: `Move to ${scope.name}`, onClick: () => upd({ project: scope.id }, `In ${scope.name}`) });
  if (it.project) out.push({ label: `Take out of ${name(it.project)}`, onClick: () => upd({ project: null }, "Not in a project any more") });
  return out.length ? ["sep", ...out] : [];
}
function useProjectName() {
  const { byId } = useProjects();
  return (id: string) => byId(id)?.name ?? id;
}

// ── the list, kept fresh ───────────────────────────────
function useJotList(kind: string, q: string, scope: { project: string; unassigned: boolean } | null = null) {
  const url = `/os/api/jot?${new URLSearchParams({ ...(kind !== "all" ? { kind } : {}), ...(q.trim() ? { q } : {}), ...(scope ? { project: scope.project, ...(scope.unassigned ? { unassigned: "1" } : {}) } : {}) })}`;
  const [data, setData] = useState<JotList | null>(() => last<JotList>(url));
  const [error, setError] = useState<string | null>(null);
  const tick = useRef(0);
  const load = useCallback(async () => {
    const n = ++tick.current;
    try {
      const v = await ask<JotList>(url);
      if (n === tick.current) { setData(v); setError(null); }
    } catch (e: any) { if (n === tick.current) setError(e.message); }
  }, [url]);
  useEffect(() => {
    const t0 = setTimeout(load, q ? 180 : 0); // typing in search: wait for a pause
    const t = setInterval(() => document.visibilityState === "visible" && load(), 15_000);
    window.addEventListener("bwos:jot", load);
    return () => { clearTimeout(t0); clearInterval(t); window.removeEventListener("bwos:jot", load); };
  }, [load, q]);
  return { data, error, reload: load, setData };
}

// ── the capture box (Jot page, Command, ⌘⇧J) ───────────
type Staged = { file: File; url: string };
// How wide the board is where a new sticky should land: the board on screen if there is one, else this window.
const fieldWidth = () => {
  const b = document.querySelector<HTMLElement>(".jot-board");
  return Math.round(b ? b.clientWidth / (Number(b.dataset.scale) || 1) : Math.min(960, window.innerWidth - 32));
};

export function JotBox({ compact = false, autoFocus = false, defaultKind, onSaved, project }: { compact?: boolean; autoFocus?: boolean; defaultKind?: JotKind; onSaved?: () => void; project?: string | null }) {
  const { d } = useStore();
  const { reloadJot } = useData();
  const delivery = useDelivery();
  const scope = realScope(useScope());
  const proj = project !== undefined ? project : scope?.id ?? null; // files into the scoped project unless told otherwise
  const key = draftKey("jot", proj);
  const [text, setText] = useDraft(`${key}:text`, "");
  const [kind, setKind] = useDraft<JotKind | null>(`${key}:kind`, null);
  const [pickedAt, setPickedAt] = useDraft<string | null>(`${key}:time`, null);
  const picked = useMemo(() => pickedAt ? new Date(pickedAt) : null, [pickedAt]);
  const setPicked = (at: Date | null) => setPickedAt(at?.toISOString() ?? null);
  // a don't-forget's time of day: undefined = not touched (read it from the words), null = any time
  const [dfTime, setDfTime] = useDraft<string | null | undefined>(`${key}:daily-time`, undefined);
  const [dfPing, setDfPing] = useDraft<boolean | null>(`${key}:daily-ping`, null);
  const [images, setImages] = useDraft<Staged[]>(`${key}:images`, [], false);
  const [saving, setSaving] = useDraft(`${key}:saving`, false, false);
  const [voiced, setVoiced] = useDraft(`${key}:voiced`, false);
  const [hearing, setHearing] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const mics = useMics();
  const rec = useRecorder("jot", mics.mic);

  useEffect(() => { if (autoFocus) ta.current?.focus(); }, [autoFocus]);
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(t); }, []);
  // grow with the text, up to a point
  useEffect(() => { const el = ta.current; if (!el) return; el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, compact ? 160 : 240)}px`; }, [text, compact]);

  const hint = useMemo(() => kindHint(text), [text]);
  const eff: JotKind = kind ?? hint?.kind ?? (images.length ? "clip" : defaultKind ?? "note");
  const parsed = useMemo(() => (eff === "remind" && !picked ? parseWhen(text, now, TZ) : null), [eff, picked, text, now]);
  const due = picked ?? parsed?.at ?? null;
  const clockHit = useMemo(() => (eff === "dont-forget" && dfTime === undefined ? parseClock(text) : null), [eff, dfTime, text]);
  const dfAt = dfTime !== undefined ? dfTime : clockHit?.time ?? null;
  const dfPings = dfPing ?? !!dfAt;
  const goes = jotGoesTo(eff, delivery, dfAt, dfPings);
  const something = !!text.trim() || images.length > 0;

  const addImages = (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    if (!imgs.length) return false;
    setImages((xs) => [...xs, ...imgs.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, 10));
    if (!kind) setKind("clip");
    return true;
  };
  const reset = () => {
    // A save that finishes after a switch clears its original draft, and leaves any newer words intact.
    setText((v) => v === text ? "" : v);
    setKind((v) => v === kind ? null : v); setPickedAt((v) => v === pickedAt ? null : v);
    setDfTime((v) => v === dfTime ? undefined : v); setDfPing((v) => v === dfPing ? null : v);
    images.forEach((i) => URL.revokeObjectURL(i.url)); setImages((v) => v.filter((i) => !images.includes(i))); setVoiced(false);
  };

  const save = async () => {
    if (saving) return;
    const body = text.trim();
    if (!body && !images.length) { ta.current?.focus(); return; }
    if (eff === "remind" && !due) { toast(d, "When? Tap a time below or write one (\"tomorrow 9am\").", true); return; }
    if (goes.wait) { toast(d, `${goes.words}, so it can't be saved. Try again in a moment.`, true); return; }
    setSaving(true);
    try {
      const source = voiced ? "voice" : "typed";
      const dueAt = eff === "remind" ? due!.toISOString() : undefined;
      // a picked time keeps the words as typed; a time found in the text comes out of it
      const words = eff === "remind" && !picked && parsed ? parsed.rest : eff === "dont-forget" && clockHit ? clockHit.rest || body : body;
      const daily = eff === "dont-forget" ? { time: dfAt, ping: !!dfAt && dfPings } : {};
      const fieldW = eff === "note" ? fieldWidth() : undefined;
      let item: JotItem;
      if (images.length) {
        const [first, ...rest] = images;
        const q = new URLSearchParams({
          kind: eff, text: words, name: first.file.name || "pasted.png", source, ...(dueAt ? { dueAt } : {}), ...(fieldW ? { fieldW: String(fieldW) } : {}),
          ...(eff === "dont-forget" ? { time: dfAt ?? "", ping: dfAt && dfPings ? "1" : "0" } : {}), ...(proj ? { project: proj } : {}),
        });
        item = await api<JotItem>(`/os/api/jot/image?${q}`, { method: "POST", body: first.file, headers: { "content-type": first.file.type || "application/octet-stream" } });
        for (const im of rest) item = await api<JotItem>(`/os/api/jot/${item.id}/files?name=${encodeURIComponent(im.file.name || "pasted.png")}`, { method: "POST", body: im.file });
      } else {
        item = await post<JotItem>("/os/api/jot", { kind: eff, text: words, dueAt, source, fieldW, ...daily, ...(proj ? { project: proj } : {}) });
      }
      toast(d, item.kind === "remind" && item.dueAt ? `⏰ ${fmtWhen(item.dueAt)} — ${item.text.slice(0, 40)}`
        : item.kind === "dont-forget" ? `Every day${item.daily?.time ? ` by ${fmtClock(item.daily.time)}` : ""} — ${item.text.slice(0, 40)}` : `Saved to ${KIND[item.kind].plural}`);
      reset();
      jotChanged();
      reloadJot();
      onSaved?.();
    } catch (e: any) { toast(d, e.message, true); } finally { setSaving(false); }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); save(); }
  };
  const onPaste = (e: React.ClipboardEvent) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length && addImages(files)) e.preventDefault();
  };

  // speak it: record → Whisper (server) → the words land in the box for a look before saving
  const mic = async () => {
    if (rec.state === "recording" || rec.state === "paused") {
      const r = await rec.stop();
      if (!r) return;
      if (r.silent) { await forgetRecording(r.session); toast(d, `No sound came through. ${SILENT_HELP}`, true); return; }
      setHearing(true);
      try {
        const out = await api<{ text: string }>("/os/api/jot/voice", { method: "POST", body: r.blob, headers: { "content-type": r.blob.type || "audio/webm" } });
        await forgetRecording(r.session);
        if (!out.text.trim()) { toast(d, "Didn't catch any words — try again closer to the mic.", true); return; }
        setText((t) => (t.trim() ? `${t.trimEnd()} ${out.text}` : out.text));
        setVoiced(true);
        setTimeout(() => ta.current?.focus(), 0);
      } catch (e: any) { toast(d, e.message, true); } finally { setHearing(false); }
      return;
    }
    if (!canRecord()) { toast(d, window.isSecureContext ? "This browser can't record audio." : "The mic needs the OS's https:// address.", true); return; }
    await rec.start();
  };
  const recording = rec.state === "recording" || rec.state === "paused" || rec.state === "starting";
  useEffect(() => { if (rec.error) toast(d, rec.error, true); }, [rec.error]);

  return (
    <div className={`jot-box ${compact ? "compact" : ""} ${text || images.length || recording || kind || pickedAt || dfTime !== undefined ? "busy" : ""}`} onDragOver={(e) => { if ([...e.dataTransfer.types].includes("Files")) e.preventDefault(); }}
      onDrop={(e) => { const fs = [...e.dataTransfer.files]; if (fs.length && addImages(fs)) e.preventDefault(); }}>
      <div className="jot-kinds" role="radiogroup" aria-label="Kind" onMouseDown={(e) => e.preventDefault() /* the box keeps the focus, so this row stays */}>
        {KINDS.map((k) => {
          const Icon = KIND[k].icon;
          return (
            <button key={k} type="button" role="radio" aria-checked={eff === k} className={`jot-kind ${eff === k ? "on" : ""} ${eff === k && !kind ? "auto" : ""}`}
              onClick={() => { setKind(kind === k ? null : k); if (k !== "remind") setPicked(null); ta.current?.focus(); }} title={eff === k && !kind ? "Picked from what you typed" : undefined}>
              <Icon size={13} /> <span>{KIND[k].label}</span>
            </button>
          );
        })}
      </div>
      <div className="jot-input">
        <textarea ref={ta} data-draft={`${key}:text`} className="textarea" rows={compact ? 1 : 2} value={text} placeholder={KIND[eff].hint} enterKeyHint="done"
          onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onPaste={onPaste} aria-label="Jot" />
        <div className="jot-tools">
          <button type="button" className={`icon-btn ${recording ? "rec" : ""}`} title={recording ? "Stop and transcribe" : "Speak it"} aria-label={recording ? "Stop recording" : "Speak it"} onClick={mic} disabled={hearing || rec.state === "starting"}>
            {hearing ? <Loader2 size={16} className="spin" /> : recording ? <Square size={14} fill="currentColor" /> : <Mic size={16} />}
          </button>
          <button type="button" className="icon-btn" title="Add an image" aria-label="Add an image" onClick={() => fileIn.current?.click()}><ImagePlus size={16} /></button>
          <input ref={fileIn} type="file" accept="image/*" multiple hidden onChange={(e) => { addImages([...(e.target.files ?? [])]); e.target.value = ""; }} />
          <button type="button" className="btn primary" disabled={saving || !something || goes.wait} onClick={save}>
            {saving ? <Loader2 size={13} className="spin" /> : <Check size={13} />} Save
          </button>
        </div>
      </div>
      {recording && (
        <div className="jot-rec"><span className="dot blocked" /> Listening… {Math.floor(rec.elapsed)} s <i style={{ width: `${Math.round(rec.level * 100)}%` }} />
          {rec.silent && <span className="alert-text small">No sound is coming through. {SILENT_HELP}</span>}</div>
      )}
      {images.length > 0 && (
        <div className="jot-staged">
          {images.map((im, i) => (
            <span key={im.url} className="jot-thumb">
              <img src={im.url} alt="" />
              <button type="button" className="x" aria-label="Remove image" onClick={() => { URL.revokeObjectURL(im.url); setImages((xs) => xs.filter((_, j) => j !== i)); }}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      {eff === "remind" && (
        <div className="jot-when">
          <span className="label">When</span>
          {SHORTCUTS.map((s) => {
            const at = shortcut(s.id, now, TZ);
            const on = !!picked && Math.abs(+picked - +at) < 90_000;
            return <button key={s.id} type="button" className={`chip ${on ? "solid" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setPicked(on ? null : at)}>{s.label}</button>;
          })}
          <input type="datetime-local" className="input sm jot-dt" aria-label="Pick a date and time" value={picked ? toLocalInput(picked, TZ) : ""} min={toLocalInput(now, TZ)}
            onChange={(e) => setPicked(e.target.value ? fromLocalInput(e.target.value, TZ) : null)} />
          <span className={`jot-due ${due ? "" : "dim"}`}>{due ? <>⏰ {fmtWhen(due, now, TZ)}{parsed && !picked ? <span className="dim"> · from “{parsed.phrase}”</span> : null}</> : "Pick a time, or write one"}</span>
        </div>
      )}
      {eff === "dont-forget" && (
        <div className="jot-when">
          <span className="label">By</span>
          <input type="time" className="input sm jot-dt" aria-label="Time of day (optional)" value={dfAt ?? ""} onChange={(e) => setDfTime(e.target.value || null)} />
          {dfAt && <button type="button" className="chip" onClick={() => setDfTime(null)}>Any time</button>}
          {dfAt && <label className="jot-ping"><input type="checkbox" checked={dfPings} onChange={(e) => setDfPing(e.target.checked)} /> Ping me if it's not done by then</label>}
          <span className="jot-due">Every day{dfAt ? ` by ${fmtClock(dfAt)}` : " · any time"}{clockHit ? <span className="dim"> · from “{clockHit.phrase}”</span> : null}</span>
        </div>
      )}
      {(something || !goes.wait) && <Goes to={goes} />}
    </div>
  );
}

// ── one jot ─────────────────────────────────────────────
// Images go on the clipboard as PNG (what Chrome and Safari both take); where the browser can't, it downloads instead.
async function copyImage(url: string, name: string): Promise<"copied" | "downloaded"> {
  try {
    if (!window.isSecureContext || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("no image clipboard");
    const png = fetch(url).then((r) => r.blob()).then(async (b) => {
      if (b.type === "image/png") return b;
      const bmp = await createImageBitmap(b);
      const c = document.createElement("canvas");
      c.width = bmp.width; c.height = bmp.height;
      c.getContext("2d")!.drawImage(bmp, 0, 0);
      return new Promise<Blob>((res, rej) => c.toBlob((x) => (x ? res(x) : rej(new Error("couldn't convert"))), "image/png"));
    });
    // Safari wants the ClipboardItem made inside the tap, with the image still on its way
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return "copied";
  } catch {
    const a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    return "downloaded";
  }
}

export function JotRow({ it, onChanged }: { it: JotItem; onChanged: (next?: JotItem | null) => void }) {
  const { d } = useStore();
  const { reloadJot } = useData();
  const delivery = useDelivery(), goes = goesTo(delivery);
  const scope = realScope(useScope());
  const { byId } = useProjects();
  const pname = useProjectName();
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const Icon = KIND[it.kind].icon;
  const done = !!it.doneAt;
  const archived = it.kind === "task" && done;
  const long = it.text.length > 420 || it.text.split("\n").length > 8;

  const upd = async (body: any, msg?: string) => {
    try { const n = await patch<JotItem>(`/os/api/jot/${it.id}`, body); onChanged(n); reloadJot(); if (msg) toast(d, msg); return n; } catch (e: any) { toast(d, e.message, true); }
  };
  // a task ticked off goes to the Archive (with a moment to undo); un-ticking one there brings it back
  const check = async () => {
    if (it.kind !== "task") { upd({ done: !done }); return; }
    if (done) { if (await upd({ done: false })) toast(d, "Back in Tasks"); return; }
    if (await upd({ done: true })) toast(d, "Marked done", false, {
      label: "Undo", run: () => patch(`/os/api/jot/${it.id}`, { done: false }).then(() => { jotChanged(); reloadJot(); }).catch((e) => toast(d, e.message, true)),
    });
  };
  const remove = async () => {
    if (!(await confirmBox({ title: "Delete this jot?", body: "It's gone for good once deleted.", yes: "Delete", danger: true }))) return;
    try { await del(`/os/api/jot/${it.id}`); onChanged(null); reloadJot(); toast(d, "Deleted"); } catch (e: any) { toast(d, e.message, true); }
  };
  const picture = async (f: JotItem["files"][number]) => toast(d, (await copyImage(f.url, f.name)) === "copied" ? "Image copied" : "Downloading the image (this browser can't copy images)");
  const copy = async () => {
    if (it.text) { const ok = await copyText(it.text); toast(d, ok ? "Copied" : "Couldn't copy. Select the text instead.", !ok); return; }
    if (it.files[0]) await picture(it.files[0]);
  };
  const snooze = (): MenuItem[] => {
    // (the place is said once, in the menu's title)
    const at = (label: string, x: Date): MenuItem => ({ label, disabled: goes.wait, onClick: () => upd({ dueAt: x.toISOString(), done: false }, `⏰ ${fmtWhen(x)}`) });
    return [at("In 10 min", shortcut("10m")), at("In 1 h", shortcut("1h")), at("Tonight 8 PM", shortcut("tonight")), at("Tomorrow 9 AM", shortcut("tomorrow"))];
  };
  const more = (): MenuItem[] => [
    ...(archived ? [{ label: "Put it back in Tasks", onClick: check } as MenuItem] : []),
    { label: "Edit", onClick: () => setEditing(it.text) },
    { label: it.pinned ? "Unpin" : "Pin to the top", onClick: () => upd({ pinned: !it.pinned }) },
    ...(it.text ? [{ label: "Copy text", onClick: copy } as MenuItem] : []),
    ...it.files.map((f, i) => ({ label: it.files.length > 1 ? `Copy image ${i + 1}` : "Copy image", onClick: () => picture(f) }) as MenuItem),
    "sep",
    ...KINDS.filter((k) => k !== it.kind && k !== "remind").map((k) => ({ label: makeLabel(k), onClick: () => upd({ ...becomes(k), ...(archived ? { done: false } : {}) }) }) as MenuItem),
    ...(it.kind !== "remind" ? [sending({ label: "Remind me tomorrow 9 AM", onClick: () => upd({ kind: "remind", dueAt: shortcut("tomorrow").toISOString() }) }, goes)] : []),
    ...projectMenu(it, scope, pname, upd),
    "sep",
    { label: "Delete for good", danger: true, onClick: remove },
  ];

  const r = it.remind;
  const overdue = it.kind === "remind" && !done && it.dueAt && Date.parse(it.dueAt) <= Date.now();
  const stuck = !done && (r?.status === "failed" || r?.status === "retrying");
  // cleared before it went out: un-ticking it sends it after all
  const resumes = it.kind === "remind" && done && (r?.status === "scheduled" || r?.status === "retrying");
  const back = !resumes || !goes.words ? "" : goes.wait ? goes.words : `Untick it and it goes to ${delivery!.target}`;
  // the one quiet line under it: only what the row itself doesn't say
  const project = it.project && it.project !== scope?.id ? byId(it.project) : undefined;
  const from = who(it.by);
  const sent = r && !done && r.status === "sent" ? `Sent${r.remindedAt ? ` ${ago(r.remindedAt)}` : ""}` : r && !done && r.status === "sending" ? "Sending…" : "";
  const added = `Added ${new Date(it.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}${it.source === "voice" ? ", spoken" : it.source === "share" ? ", shared from a phone" : ""}`;
  return (
    <div className={`list-row jot-row ${done ? "done" : ""}`}>
      {it.kind === "task" || it.kind === "remind" ? (
        <button type="button" className="jot-check" disabled={resumes && goes.wait} aria-label={archived ? "Not done: put it back in Tasks" : done ? "Mark not done" : it.kind === "remind" ? "Done: clear it" : "Mark done"}
          title={archived ? "Put it back in Tasks" : done ? "Not done" : "Done"} onClick={check}>{done ? <SquareCheck size={19} /> : <Square size={19} />}</button>
      ) : <span className="jot-icon" title={KIND[it.kind].label}><Icon size={16} aria-hidden /></span>}
      <div className="jot-body">
        {editing !== null ? (
          <div className="jot-edit">
            <textarea data-draft="" className="textarea" autoFocus aria-label="Jot" value={editing} onChange={(e) => setEditing(e.target.value)} rows={Math.min(10, Math.max(2, editing.split("\n").length))}
              onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { upd({ text: editing }); setEditing(null); } }} />
            <div className="jot-edit-bar"><Button kind="primary" size="sm" onClick={() => { upd({ text: editing }); setEditing(null); }}>Save</Button><Button kind="ghost" size="sm" onClick={() => setEditing(null)}>Cancel</Button></div>
          </div>
        ) : it.text ? (
          <div className={`jot-text ${long && !open ? "clamp" : ""}`} onDoubleClick={() => setEditing(it.text)}>{it.pinned && <Pin size={13} className="jot-pin" aria-label="Pinned" />}{it.text}</div>
        ) : null}
        {long && editing === null && <LinkButton className="jot-more-text" onClick={() => setOpen(!open)}>{open ? "Show less" : "Show all"}</LinkButton>}
        {it.files.length > 0 && (
          <div className="jot-imgs">
            {it.files.map((f) => <a key={f.id} className="jot-img" href={f.url} target="_blank" rel="noreferrer" title={f.name}><img src={f.thumb ?? f.url} alt={f.name} loading="lazy" /></a>)}
          </div>
        )}
        {stuck && (
          <div className="jot-stuck">
            <span className="alert-text">{r!.status === "failed" ? "Not sent" : "Not sent yet"}{r!.error ? `: ${r!.error}` : ""}{r!.status === "retrying" && r!.nextTryAt ? `. Trying again ${fmtWhen(r!.nextTryAt)}` : ""}</span>
            {r!.status === "failed" && <Button size="sm" disabled={goes.wait} icon={<RotateCcw size={12} />} onClick={async () => { try { onChanged(await post<JotItem>(`/os/api/jot/${it.id}/retry`)); reloadJot(); } catch (e: any) { toast(d, e.message, true); } }}>Send again</Button>}
            {r!.status === "failed" && goes.words && <span className="muted">{goes.words}</span>}
          </div>
        )}
        {(sent || back || from || project) && (
          <div className="list-row-meta jot-meta">
            {sent && <span>{sent}</span>}
            {back && <span>{back}</span>}
            {from && <span>From {from}</span>}
            {project && <span className="jot-proj"><ProjectDot color={project.color} size={7} /> {project.name}</span>}
          </div>
        )}
      </div>
      <span className={`jot-mark ${overdue ? "alert-text" : ""}`} title={added}>{it.kind === "remind" && it.dueAt ? `${overdue ? "Due " : ""}${fmtWhen(it.dueAt)}` : ago(archived ? it.doneAt : it.createdAt)}</span>
      <div className="row-acts">
        {it.kind === "clip" || (it.files.length > 0 && !it.text) ? <Button size="sm" onClick={copy}>Copy</Button> : null}
        {it.kind === "remind" && !done && <Menu label="Snooze" icon={<AlarmClock size={14} />} title={goes.words ? `Snooze · ${goes.words}` : "Snooze"} align="end" items={snooze} />}
        <Menu label="More" align="end" items={more} />
      </div>
    </div>
  );
}

// ── the daily list (Don't forget) ───────────────────────
// The same list every day. Ticks belong to today's date in the owner's zone, so at 12:00 AM it's all unticked again.
const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MARK: Record<string, string> = { done: "done", missed: "missed", late: "late, not done yet", open: "not done yet", off: "not one of its days", new: "before you added it" };
const fmtDay = (day: string, o: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
function useNow(ms = 20_000) {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setN(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return n;
}

function Dots({ history }: { history: NonNullable<JotItem["daily"]>["history"] }) {
  const done = history.filter((h) => h.state === "done").length, missed = history.filter((h) => h.state === "missed").length;
  return (
    <span className="jot-dots" role="img" aria-label={`Last 7 days: ${done} done${missed ? `, ${missed} missed` : ""}`}>
      {history.map((h) => <i key={h.day} className={h.state} title={`${fmtDay(h.day)}: ${MARK[h.state]}`} />)}
    </span>
  );
}

type DailyDraft = { text: string; time: string; days: number; ping: boolean };
function DailyEdit({ init, onSave, onCancel }: { init: DailyDraft; onSave: (v: DailyDraft) => void; onCancel: () => void }) {
  const [v, setV] = useState(init);
  const set = (p: Partial<DailyDraft>) => setV((x) => ({ ...x, ...p }));
  const delivery = useDelivery();
  const goes: GoesTo = v.time ? jotGoesTo("dont-forget", delivery, v.time, v.ping) : { words: "", wait: false };
  const save = () => { if (!goes.wait) onSave(v); };
  return (
    <div className="jot-edit jot-daily-edit">
      <textarea className="textarea" autoFocus value={v.text} rows={Math.min(6, Math.max(1, v.text.split("\n").length))} onChange={(e) => set({ text: e.target.value })}
        onKeyDown={(e) => { if (e.key === "Escape") onCancel(); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save(); }} aria-label="What to do" />
      <div className="jot-when">
        <span className="label">By</span>
        <input type="time" className="input sm jot-dt" value={v.time} onChange={(e) => set({ time: e.target.value })} aria-label="Time of day (optional)" />
        {v.time ? <button type="button" className="chip" onClick={() => set({ time: "" })}>Any time</button> : <span className="dim small">any time today</span>}
      </div>
      <div className="jot-when">
        <span className="label">Days</span>
        <div className="seg jot-days" role="group" aria-label="Days of the week">
          {DAY_LETTERS.map((l, i) => {
            const on = ((v.days >> i) & 1) === 1;
            return <button key={i} type="button" className={on ? "on" : ""} aria-pressed={on} aria-label={DAY_NAMES[i]} title={DAY_NAMES[i]} onClick={() => { const n = v.days ^ (1 << i); if (n) set({ days: n }); }}>{l}</button>;
          })}
        </div>
        <span className="dim small">{fmtDays(v.days)}</span>
      </div>
      {v.time && <label className="jot-ping"><input type="checkbox" checked={v.ping} onChange={(e) => set({ ping: e.target.checked })} /> Ping me if it's not done by {fmtClock(v.time)}</label>}
      <Goes to={goes} />
      <div className="jot-edit-bar"><button className="btn primary sm" disabled={!v.text.trim() || goes.wait} onClick={save}>Save</button><button className="btn ghost sm" onClick={onCancel}>Cancel</button></div>
    </div>
  );
}

function DailyRow({ it, now, showKind, onChanged }: { it: JotItem; now: number; showKind: boolean; onChanged: (next?: JotItem | null) => void }) {
  const { d } = useStore();
  const { reloadJot } = useData();
  const delivery = useDelivery();
  const scope = realScope(useScope());
  const pname = useProjectName();
  const [edit, setEdit] = useState<DailyDraft | null>(null);
  const x = it.daily!;
  const late = x.on && !x.doneToday && !!x.dueAt && now >= Date.parse(x.dueAt);
  const upd = async (body: any, msg?: string) => {
    try { const n = await patch<JotItem>(`/os/api/jot/${it.id}`, body); onChanged(n); reloadJot(); if (msg) toast(d, msg); return n; } catch (e: any) { toast(d, e.message, true); }
  };
  const startEdit = () => setEdit({ text: it.text, time: x.time ?? "", days: x.days, ping: x.time ? x.ping : true });
  const more = (): MenuItem[] => [
    { label: "Edit", onClick: startEdit },
    ...(!x.time ? [] : x.ping ? [{ label: "Don't ping me for this", onClick: () => upd({ ping: false }) }]
      : [sending({ label: `Ping me if it's not done by ${fmtClock(x.time)}`, onClick: () => upd({ ping: true }) }, goesTo(delivery))]),
    { label: "Copy text", onClick: async () => toast(d, (await copyText(it.text)) ? "Copied" : "Couldn't copy") },
    "sep",
    ...(["task", "note"] as JotKind[]).map((k) => ({ label: `${makeLabel(k)} (just once)`, onClick: () => upd({ kind: k }) }) as MenuItem),
    ...projectMenu(it, scope, pname, upd),
    "sep",
    { label: "Delete for good", danger: true, onClick: async () => { try { await del(`/os/api/jot/${it.id}`); onChanged(null); reloadJot(); toast(d, "Deleted"); } catch (err: any) { toast(d, err.message, true); } } },
  ];
  const p = x.pinged;
  const quiet = [
    showKind || x.days !== EVERY_DAY ? fmtDays(x.days) : "",
    p?.status === "sent" ? `${Agent} pinged you${p.sentAt ? ` ${fmtWhen(p.sentAt).replace(/^Today /, "")}` : ""}` : p?.status === "sending" ? "Pinging you…" : "",
    who(it.by) ? `From ${who(it.by)}` : "",
  ].filter(Boolean).join(" · ");
  const pings = x.time && x.ping && delivery?.ready ? jotGoesTo("dont-forget", delivery, x.time, true).words : "";
  const past = x.history.some((h) => h.state === "done" || h.state === "missed" || h.state === "late"); // (nothing to show on its first day)
  return (
    <div className={`list-row jot-row daily ${x.doneToday ? "done" : ""} ${x.on ? "" : "off"}`}>
      <button type="button" className="jot-check" disabled={!x.on} aria-label={!x.on ? "Not on today" : x.doneToday ? "Not done today" : "Done for today"}
        title={!x.on ? `Not on today (${fmtDays(x.days)})` : x.doneToday ? `Done${x.doneAt ? ` ${fmtWhen(x.doneAt).replace(/^Today /, "")}` : ""}. Tap to undo${pings ? `. ${pings}` : ""}` : "Done for today"}
        onClick={() => upd({ done: !x.doneToday })}>{x.doneToday ? <SquareCheck size={19} /> : <Square size={19} />}</button>
      <div className="jot-body">
        {edit ? (
          <DailyEdit init={edit} onCancel={() => setEdit(null)} onSave={async (v) => { if (await upd({ text: v.text, time: v.time || null, days: v.days, ping: !!v.time && v.ping })) setEdit(null); }} />
        ) : <div className="jot-text" onDoubleClick={startEdit}>{it.text || "(no text)"}</div>}
        {!edit && (x.time || quiet) && <div className="list-row-meta">{x.time && <span className={late ? "alert-text" : ""}>{late ? "Late, was due by" : "By"} {fmtClock(x.time)}{pings && <span className="jot-bell" role="img" aria-label={pings} title={pings}><BellRing size={12} aria-hidden /></span>}</span>}{x.time && quiet ? " · " : ""}{quiet}</div>}
        {p && p.status !== "sent" && p.status !== "sending" && <div className="jot-stuck"><span className="alert-text">{p.status === "retrying" ? "The ping hasn't gone out yet, trying again" : "The ping didn't go out"}{p.error ? `: ${p.error}` : ""}</span></div>}
      </div>
      {past && <span className="jot-mark"><Dots history={x.history} /></span>}
      <div className="row-acts">{!edit && <Menu label="More" align="end" items={more} />}</div>
    </div>
  );
}

function DailyList({ items, q, onChanged }: { items: JotItem[]; q: string; onChanged: (id: string) => (n?: JotItem | null) => void }) {
  const now = useNow();
  const [showOff, setShowOff] = useState(false);
  const all = items.filter((i) => i.daily);
  const on = all.filter((i) => i.daily!.on), off = all.filter((i) => !i.daily!.on);
  // still to do first, by time (any-time ones after the timed ones); what's done sinks
  const sorted = [...on].sort((a, b) => Number(a.daily!.doneToday) - Number(b.daily!.doneToday) || (a.daily!.time ?? "99").localeCompare(b.daily!.time ?? "99"));
  const done = on.filter((i) => i.daily!.doneToday).length;
  return (
    <>
      {all.length > 0 && (
        <Sec label="Today" help="The list starts over at midnight." right={<span className={on.length && done === on.length ? "signal-text" : ""}>{done} of {on.length} done</span>} />
      )}
      {sorted.length > 0 && <div className="panel">{sorted.map((it) => <DailyRow key={it.id} it={it} now={now} showKind={false} onChanged={onChanged(it.id)} />)}</div>}
      {!all.length && <div className="panel"><EmptyLine>{q ? "Nothing matches." : "Nothing on your daily list yet. Add what you do every day, like “vitamins by 9am”."}</EmptyLine></div>}
      {off.length > 0 && (
        <>
          <FoldButton className="jot-fold" open={showOff} onToggle={setShowOff} label="Not on today" count={off.length} />
          {showOff && <div className="panel">{off.map((it) => <DailyRow key={it.id} it={it} now={now} showKind={false} onChanged={onChanged(it.id)} />)}</div>}
        </>
      )}
    </>
  );
}

// ── the notes board ─────────────────────────────────────
// Stickies on a field, dragged anywhere with a mouse, a pen or a finger. On a touch screen the top strip drags at once
// and the rest of a note after a short hold, so a swipe still scrolls the page (and the field sideways). Where each one
// sits is saved on the server, so every screen shows the same board; the field zooms out to see more of it.
const COLORS: { id: JotColor; label: string }[] = [{ id: "amber", label: "Amber" }, { id: "bone", label: "Bone" }, { id: "olive", label: "Olive" }, { id: "sky", label: "Sky" }, { id: "rose", label: "Rose" }];
const ZOOMS = [0.6, 0.8, 1];
const ZOOM_KEY = "bwos:jot-zoom";
const HOLD_MS = 280;
const matches = (it: JotItem, q: string) => {
  const hay = `${it.text}\n${it.files.map((f) => f.name).join("\n")}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
};
type Gesture = { id: number; mode: "wait" | "drag" | "size"; sx: number; sy: number; o: JotBoard; last: Partial<JotBoard>; timer: number; moved: boolean };

function Sticky({ it, spot, top, scale, dim, editNow, flash, onMove, onSave, onChanged }: {
  it: JotItem; spot: JotBoard; top: number; scale: number; dim: boolean; editNow: boolean; flash: boolean;
  onMove: (p: Partial<JotBoard>) => void; onSave: (p: Partial<JotBoard> & { front?: boolean }) => void; onChanged: (next?: JotItem | null) => void;
}) {
  const { d } = useStore();
  const { reloadJot } = useData();
  const delivery = useDelivery();
  const scope = realScope(useScope());
  const pname = useProjectName();
  const el = useRef<HTMLDivElement>(null);
  const g = useRef<Gesture | null>(null);
  const dragged = useRef(false); // a drag just ended: the click that follows isn't "edit"
  const [lifted, setLifted] = useState(false);
  const [editing, setEditing] = useState<string | null>(editNow ? it.text : null);
  const [picking, setPicking] = useState(false);
  useEffect(() => { if (editNow) setEditing(it.text); }, [editNow]);
  useEffect(() => { if (flash) el.current?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" }); }, [flash]);
  useEffect(() => {
    if (!picking) return;
    const away = (e: PointerEvent) => { if (!el.current?.contains(e.target as Node)) setPicking(false); };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
  }, [picking]);
  // while a note is lifted the finger moves the note, not the page (iOS and Android both honour this)
  useEffect(() => {
    const n = el.current;
    if (!n) return;
    const hold = (e: TouchEvent) => { if (g.current && g.current.mode !== "wait") e.preventDefault(); };
    n.addEventListener("touchmove", hold, { passive: false });
    return () => n.removeEventListener("touchmove", hold);
  }, []);

  const upd = async (body: any, msg?: string) => {
    try { const n = await patch<JotItem>(`/os/api/jot/${it.id}`, body); onChanged(n); reloadJot(); if (msg) toast(d, msg); } catch (e: any) { toast(d, e.message, true); }
  };
  const commit = () => { if (editing === null) return; const t = editing; setEditing(null); if (t.trim() !== it.text) upd({ text: t }); };
  const lift = (mode: "drag" | "size") => {
    const s = g.current!;
    s.mode = mode;
    try { el.current?.setPointerCapture(s.id); } catch {}
    setLifted(true);
    dragged.current = true;
    if (mode === "drag") onMove({ z: top + 1 });
  };
  const down = (e: React.PointerEvent, how: "grip" | "body" | "size") => {
    if (e.button !== 0 || g.current || (e.target as HTMLElement).closest("button, textarea, a, input")) return;
    if (how === "body" && editing !== null) return;
    g.current = { id: e.pointerId, mode: "wait", sx: e.clientX, sy: e.clientY, o: spot, last: {}, timer: 0, moved: false };
    dragged.current = false;
    if (e.pointerType === "mouse") e.preventDefault(); // no text selection while dragging
    if (how !== "body") lift(how === "size" ? "size" : "drag");
    else if (e.pointerType !== "mouse") g.current.timer = window.setTimeout(() => { if (g.current?.mode === "wait") { lift("drag"); navigator.vibrate?.(8); } }, HOLD_MS);
  };
  const move = (e: React.PointerEvent) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    if (s.mode === "wait") {
      if (Math.hypot(e.clientX - s.sx, e.clientY - s.sy) < (e.pointerType === "mouse" ? 4 : 8)) return;
      if (e.pointerType !== "mouse") { clearTimeout(s.timer); g.current = null; return; } // a swipe before the hold: the page scrolls
      lift("drag");
    }
    s.moved = true;
    const dx = (e.clientX - s.sx) / scale, dy = (e.clientY - s.sy) / scale;
    s.last = s.mode === "drag"
      ? { x: Math.max(0, Math.round(s.o.x + dx)), y: Math.max(0, Math.round(s.o.y + dy)) }
      : { w: Math.round(Math.min(900, Math.max(140, s.o.w + dx))), h: Math.round(Math.min(900, Math.max(100, s.o.h + dy))) };
    onMove(s.last);
  };
  const up = (e: React.PointerEvent) => {
    const s = g.current;
    if (!s || s.id !== e.pointerId) return;
    clearTimeout(s.timer);
    g.current = null;
    if (s.mode === "wait") return;
    setLifted(false);
    if (s.mode === "drag") onSave(s.moved ? { ...s.last, front: true } : { front: true });
    else if (s.moved) onSave(s.last);
  };
  const items = (): MenuItem[] => [
    { label: "Edit", onClick: () => setEditing(it.text) },
    ...(it.text ? [{ label: "Copy text", onClick: async () => toast(d, (await copyText(it.text)) ? "Copied" : "Couldn't copy") } as MenuItem] : []),
    { label: "Bring to front", onClick: () => onSave({ front: true }) },
    "sep",
    ...COLORS.map((c) => ({ label: `${c.label}${c.id === spot.color ? " ✓" : ""}`, onClick: () => onSave({ color: c.id }) }) as MenuItem),
    "sep",
    ...(["task", "dont-forget"] as JotKind[]).map((k) => ({ label: makeLabel(k), onClick: () => upd(becomes(k)) }) as MenuItem),
    sending({ label: "Remind me tomorrow 9 AM", onClick: () => upd({ kind: "remind", dueAt: shortcut("tomorrow").toISOString() }, "Moved to Reminders") }, goesTo(delivery)),
    ...projectMenu(it, scope, pname, upd),
    "sep",
    { label: "Delete for good", danger: true, onClick: async () => { try { await del(`/os/api/jot/${it.id}`); onChanged(null); reloadJot(); toast(d, "Deleted"); } catch (err: any) { toast(d, err.message, true); } } },
  ];

  return (
    <div ref={el} className={`sticky row-hover c-${spot.color} ${lifted ? "lifted" : ""} ${dim ? "dim" : ""} ${flash ? "flash" : ""}`} data-id={it.id}
      style={{ left: spot.x, top: spot.y, width: spot.w, height: spot.h, zIndex: lifted ? top + 1 : spot.z }}
      onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
      data-ctx="" onContextMenu={(e) => { if (g.current && g.current.mode !== "wait") { e.preventDefault(); return; } if (editing === null) { e.preventDefault(); openMenuAt(e.clientX, e.clientY, items(), "Note"); } }}>
      <div className="sticky-grip" onPointerDown={(e) => down(e, "grip")} title={`Drag to move. Written ${ago(it.createdAt)}`}>
        <GripHorizontal size={14} aria-hidden />
        <span className="who">{who(it.by) && `From ${who(it.by)}`}</span>
        <span className="row-acts">
          <IconButton label="Colour" icon={<Palette size={13} />} onClick={() => setPicking(!picking)} />
          <Menu label="More" icon={<MoreHorizontal size={14} />} title="Note" align="end" items={items} />
        </span>
      </div>
      {picking && (
        <div className="sticky-swatches" role="group" aria-label="Colour">
          {COLORS.map((c) => <button key={c.id} type="button" className={`c-${c.id} ${c.id === spot.color ? "on" : ""}`} aria-label={c.label} title={c.label} onClick={() => { setPicking(false); onSave({ color: c.id }); }} />)}
        </div>
      )}
      <div className="sticky-body" onPointerDown={(e) => down(e, "body")} onClick={() => { if (dragged.current) { dragged.current = false; return; } if (editing === null) setEditing(it.text); }}>
        {editing !== null ? (
          <textarea data-draft="" autoFocus value={editing} aria-label="Note" onChange={(e) => setEditing(e.target.value)} onBlur={commit} placeholder="Write it down…"
            onFocus={(e) => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n); }}
            onKeyDown={(e) => { if (e.key === "Escape") setEditing(null); if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) commit(); }} />
        ) : it.text ? it.text : <span className="ph">{it.files.length ? "" : "Tap to write"}</span>}
        {it.files.length > 0 && editing === null && (
          <div className="sticky-imgs">{it.files.map((f) => <a key={f.id} href={f.url} target="_blank" rel="noreferrer" title={f.name}><img src={f.thumb ?? f.url} alt={f.name} loading="lazy" draggable={false} /></a>)}</div>
        )}
      </div>
      <div className="sticky-size" onPointerDown={(e) => down(e, "size")} title="Drag to resize" aria-hidden />
    </div>
  );
}

function NotesBoard({ items, q, onChanged }: { items: JotItem[]; q: string; onChanged: (id: string) => (n?: JotItem | null) => void }) {
  const { d } = useStore();
  const [scale, setScale] = useState(() => { try { const z = Number(localStorage.getItem(ZOOM_KEY)); return ZOOMS.includes(z) ? z : 1; } catch { return 1; } });
  const [live, setLive] = useState<Record<string, Partial<JotBoard>>>({}); // mid-drag, or saved and not back yet
  const [fresh, setFresh] = useState<string | null>(null); // made with New note: open for typing
  const [flash, setFlash] = useState<string | null>(null); // just landed from the box: show where
  const box = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(800);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const notes = items.filter((i) => i.kind === "note" && i.board);
  const spot = (it: JotItem): JotBoard => ({ ...it.board!, ...live[it.id] });
  const spots = notes.map(spot);
  const top = Math.max(0, ...spots.map((s) => s.z));
  const W = Math.ceil(Math.max(boxW / scale, ...spots.map((s) => s.x + s.w + 120)));
  const H = Math.ceil(Math.max(440, ...spots.map((s) => s.y + s.h + 160)));
  const hits = q.trim() ? new Set(notes.filter((n) => matches(n, q)).map((n) => n.id)) : null;
  const seen = useRef<Set<string> | null>(null);
  const ids = notes.map((n) => n.id).join();
  useEffect(() => {
    if (seen.current) {
      const nu = notes.find((n) => !seen.current!.has(n.id) && Date.now() - Date.parse(n.createdAt) < 20_000);
      if (nu) { setFlash(nu.id); setTimeout(() => setFlash((f) => (f === nu.id ? null : f)), 1200); }
    }
    seen.current = new Set(notes.map((n) => n.id));
  }, [ids]);

  const zoom = (z: number) => { setScale(z); try { localStorage.setItem(ZOOM_KEY, String(z)); } catch {} };
  const moveTo = (id: string, p: Partial<JotBoard>) => setLive((l) => ({ ...l, [id]: { ...l[id], ...p } }));
  const save = async (id: string, body: Partial<JotBoard> & { front?: boolean }) => {
    try { onChanged(id)(await patch<JotItem>(`/os/api/jot/${id}`, body)); } catch (e: any) { toast(d, e.message, true); }
    setLive((l) => { const { [id]: _, ...rest } = l; return rest; });
  };
  const add = async () => {
    try {
      const n = await post<JotItem>("/os/api/jot", { kind: "note", text: "", allowEmpty: true, fieldW: Math.round(boxW / scale) });
      setFresh(n.id);
      onChanged(n.id)(n);
    } catch (e: any) { toast(d, e.message, true); }
  };
  return (
    <>
      <div className="jot-board-bar">
        <Button size="sm" icon={<Plus size={12} />} onClick={add}>New note</Button>
        <span className="muted small grow">{hits ? `${hits.size} of ${notes.length} match` : ""}</span>
        <Seg label="Zoom" value={String(scale)} onChange={(z) => zoom(Number(z))} options={ZOOMS.map((z) => ({ id: String(z), label: `${Math.round(z * 100)}%` }))} />
      </div>
      <div className="jot-board" ref={box} data-scale={scale}>
        <div className="jot-board-size" style={{ width: W * scale, height: H * scale }}>
          <div className="jot-field" style={{ width: W, height: H, transform: scale === 1 ? undefined : `scale(${scale})` }}>
            {notes.map((it) => (
              <Sticky key={it.id} it={it} spot={spot(it)} top={top} scale={scale} dim={!!hits && !hits.has(it.id)} editNow={fresh === it.id} flash={flash === it.id}
                onMove={(p) => moveTo(it.id, p)} onSave={(b) => save(it.id, b)} onChanged={onChanged(it.id)} />
            ))}
          </div>
        </div>
        {!notes.length && <div className="jot-board-empty muted">No notes yet. Write one above, or press New note.</div>}
      </div>
    </>
  );
}

// ── the page ────────────────────────────────────────────
export function JotMain() {
  const { s, d } = useStore();
  const mode = s.jotMode;
  if (s.demo) return <div className="page jot-page"><PageHead title="Jot" chips={<Chip tone="signal">Demo data</Chip>} /><Empty title="Hidden in demo mode">Your notes, reminders and clipboard stay off screen while you record.</Empty></div>;
  if (mode === "phones") return <PhoneSetup />;
  return <JotPage mode={mode} onMode={(m) => d({ type: "jotMode", mode: m })} />;
}

// what each list is for: it waits behind the title
const modeHelp = (mode: ListMode, x?: JotDelivery) => {
  const where = x?.target || "Discord";
  switch (mode) {
    case "all": return "Notes, tasks, a daily don't-forget list, reminders, and a clipboard your phones share. Type, paste or speak it: the kind is read from your words, or pick one under the box.";
    case "task": return "Tick one and it moves to Done.";
    case "dont-forget": return `What you do every day.${x?.ready ? ` If one with a time isn't ticked off by then, ${AGENT} pings you on ${where}, once that day.` : ""}`;
    case "remind": return x?.ready ? `When one comes due, ${AGENT} posts it to ${where}, once. One that didn't go out shows why here, with a Send again button.` : "What you asked to be reminded of, soonest first.";
    case "clip": return "Copy on one phone, paste on the other: share it into here, then tap Copy on the other one.";
    case "note": return "Drag a note by its top strip, tap it to write, pull its corner to size it. Every screen shows the same board.";
    case "archive": return "Tasks you ticked off, newest first. Tick one again to put it back in Tasks.";
  }
};

function JotPage({ mode, onMode }: { mode: ListMode; onMode: (m: JotMode) => void }) {
  const { d } = useStore();
  const { reloadJot } = useData();
  const [q, setQ] = useState("");
  // scoped to a project: its jots, plus (if ticked, remembered) the ones in no project
  const scope = realScope(useScope());
  const [loose, setLoose] = useState(() => { try { return localStorage.getItem("bwos.jot.unassigned") === "1"; } catch { return false; } });
  const toggleLoose = () => { setLoose(!loose); try { localStorage.setItem("bwos.jot.unassigned", loose ? "0" : "1"); } catch {} };
  // the board dims what doesn't match instead of hiding it, so it asks for every note
  const { data, error, reload, setData } = useJotList(mode, mode === "note" ? "" : q, scope ? { project: scope.id, unassigned: loose } : null);
  const [showDone, setShowDone] = useState(false);
  const items = data?.items ?? [];
  const changed = (id: string) => (n?: JotItem | null) => {
    setData((x) => x && { ...x, items: n === null ? x.items.filter((i) => i.id !== id) : n ? (x.items.some((i) => i.id === id) ? x.items.map((i) => (i.id === id ? n : i)) : [n, ...x.items]) : x.items });
    reload();
  };
  // a ticked-off task leaves Tasks and All at once (it's in the Archive); a restored one leaves the Archive
  const hideDone = mode === "task" || (mode === "all" && !q.trim());
  const visible = items.filter((i) => (mode === "archive" ? i.kind === "task" && i.doneAt : !(hideDone && i.kind === "task" && i.doneAt)));
  // reminders by when they're due (overdue on top); done reminders folded away
  const open = visible.filter((i) => !(i.kind === "remind" && i.doneAt));
  const doneItems = visible.filter((i) => i.kind === "remind" && i.doneAt);
  const shown = mode === "remind" ? [...open].sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? "")) : open;
  const clips = items.filter((i) => i.kind === "clip" && !i.pinned).length;
  const now = useNow();
  // on a phone the tabs scroll sideways: keep the one you're on in view (e.g. after a share lands on Clipboard)
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => { tabs.current?.querySelector<HTMLElement>("button.on")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [mode, !data]);

  const clearAll = async () => {
    if (!(await confirmBox({ title: `Delete ${clips} clip${clips === 1 ? "" : "s"}?`, body: "Everything on the clipboard list goes for good.", yes: "Delete", danger: true }))) return;
    try { const r = await post<{ deleted: number }>("/os/api/jot/clear-clips"); toast(d, `Cleared ${r.deleted} clip${r.deleted === 1 ? "" : "s"}`); reload(); reloadJot(); } catch (e: any) { toast(d, e.message, true); }
  };
  const row = (it: JotItem) => it.kind === "dont-forget" && it.daily
    ? <DailyRow key={it.id} it={it} now={now} showKind={mode === "all"} onChanged={changed(it.id)} />
    : <JotRow key={it.id} it={it} onChanged={changed(it.id)} />;
  const menu: MenuItem[] = [
    ...(scope ? [{ label: loose ? "Hide jots in no project" : "Also show jots in no project", onClick: toggleLoose } as MenuItem] : []),
    ...(mode === "clip" ? [{ label: "Set up the share button", onClick: () => onMode("phones") } as MenuItem] : []),
    ...(mode === "clip" && clips > 0 ? ["sep", { label: "Clear the clipboard", danger: true, onClick: clearAll }] as MenuItem[] : []),
  ];
  // nobody sends them from here: that's a state, so it's said
  const unsent = data && !data.delivery.ready && (mode === "remind" || (mode === "dont-forget" && items.some((i) => i.daily?.time && i.daily.ping)))
    ? mode === "remind" ? "Not sent out from here. They show on this page, Command and the calendar." : "Pings aren't sent out from here. A late one shows on this page and in the side panel." : null;

  return (
    <ListDelivery.Provider value={data?.delivery}>
    <div className={`page jot-page ${mode === "note" ? "wide" : ""}`}>
      <PageHead title={mode === "all" ? "Jot" : MODES.find((m) => m.id === mode)!.label} help={modeHelp(mode, data?.delivery)}
        sub={scope || unsent ? <>{scope && <span className="jot-scope"><ProjectDot color={scope.color} /> Only {scope.name}{loose ? ", and jots in no project" : ""}</span>}{scope && unsent ? " · " : ""}{unsent}</> : undefined}
        actions={<>
          <label className="search-field jot-find"><Search size={14} aria-hidden="true" /><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={mode === "note" ? "Find a note" : mode === "archive" ? "Search done tasks" : "Search jots"} aria-label="Search jots" />{q && <IconButton label="Clear search" icon={<X size={13} />} onClick={() => setQ("")} />}</label>
          {menu.length > 0 && <Menu label="More" align="end" items={menu} />}
        </>} />
      <Tabs className="side-twin jot-tabs" ref={tabs} label="Jot lists" value={mode} onChange={onMode} items={MODES} />
      {mode !== "archive" && <div className="panel panel-body jot-new"><JotBox compact defaultKind={mode === "all" ? undefined : mode} /></div>}
      {error && <div className="banner alert"><span className="grow">Couldn't load Jot: {error}</span><Button size="sm" onClick={reload}>Try again</Button></div>}
      {!data && !error && <Loading />}
      {data && mode === "note" ? <NotesBoard items={items} q={q} onChanged={changed} />
        : data && mode === "dont-forget" ? <DailyList items={items} q={q} onChanged={changed} />
        : data && (
          <>
            <div className="panel">
              {shown.map(row)}
              {!shown.length && (
                <EmptyLine>
                  {q ? "Nothing matches." : mode === "clip" ? "The clipboard is empty. Paste here, or share from a phone." : mode === "remind" ? "No reminders. Write “remind me tomorrow 9am to…”."
                    : mode === "task" ? (scope && has("projects") ? <>Nothing jotted for {scope.name}. <LinkButton onClick={() => d({ type: "open", tab: projectPage(scope) })}>See its To Do list</LinkButton></> : "No open tasks.") : mode === "archive" ? "Nothing done yet. Tick a task off and it lands here." : "Nothing jotted yet."}
                </EmptyLine>
              )}
            </div>
            {doneItems.length > 0 && (
              <>
                <FoldButton className="jot-fold" open={showDone} onToggle={setShowDone} label="Done" count={doneItems.length} />
                {showDone && <div className="panel">{doneItems.map(row)}</div>}
              </>
            )}
          </>
        )}
    </div>
    </ListDelivery.Provider>
  );
}

// ── side panel ──────────────────────────────────────────
export function JotSide() {
  const { s, d } = useStore();
  const { jot, overdue } = useData();
  const c = jot?.counts;
  const onJot = s.view === "jot";
  const upcoming = (jot?.reminders ?? []).filter((r) => !overdue.some((o) => o.id === r.id)).slice(0, 5);
  const day = jot?.daily;
  const late = day?.late.slice(0, 5) ?? [];
  const count = (m: (typeof MODES)[number]) => (m.id === "dont-forget" && day?.total ? `${day.done} of ${day.total}` : c?.[m.counts] || "");
  return (
    <>
      <SideTop><IconButton label="Jot something" title="Jot something (⌘⇧J)" onClick={() => d({ type: "jot", open: true })} icon={<Plus size={14} />} /></SideTop>
      {MODES.map((m) => {
        const Icon = MODE_ICON[m.id];
        return (
          <button key={m.id} className={`row ${onJot && s.jotMode === m.id ? "selected" : ""}`} onClick={() => d({ type: "jotMode", mode: m.id })}>
            <Icon size={14} /> <span>{m.label}</span>{c ? <span className={`count ${(m.id === "remind" && overdue.length) || (m.id === "dont-forget" && day?.late.length) ? "alert" : ""}`}>{count(m)}</span> : null}
          </button>
        );
      })}
      <button className={`row ${onJot && s.jotMode === "phones" ? "selected" : ""}`} onClick={() => d({ type: "jotMode", mode: "phones" })}><Smartphone size={14} /> <span>Phone Setup</span></button>
      {(overdue.length > 0 || late.length > 0 || upcoming.length > 0) && <div className="side-section"><span className="label">Coming Up</span></div>}
      {overdue.map((r) => (
        <button key={r.id} className="row" onClick={() => d({ type: "jotMode", mode: "remind" })} title={r.error ?? undefined}>
          <span className="dot blocked" /><span className="ellipsis">{r.text || "(no text)"}</span><span className="count alert">{r.status === "failed" ? "Not sent" : "Due"}</span>
        </button>
      ))}
      {late.map((x) => (
        <button key={x.id} className="row" onClick={() => d({ type: "jotMode", mode: "dont-forget" })}>
          <span className="dot blocked" /><span className="ellipsis">{x.text || "(no text)"}</span><span className="count alert">{fmtClock(x.time)}</span>
        </button>
      ))}
      {upcoming.map((r) => (
        <button key={r.id} className="row" onClick={() => d({ type: "jotMode", mode: "remind" })}>
          <span className="dot" /><span className="ellipsis">{r.text || "(no text)"}</span><span className="count">{fmtWhen(r.dueAt).replace(/^Today /, "")}</span>
        </button>
      ))}
    </>
  );
}

// ── ⌘⇧J ─────────────────────────────────────────────────
export function JotPopover() {
  const { d } = useStore();
  const close = () => d({ type: "jot", open: false });
  return (
    <Dialog title="Jot" icon={<NotebookPen size={14} />} className="jot-pop" onClose={close}
      footer={<Button kind="ghost" size="sm" onClick={() => d({ type: "jotMode", mode: "all" })}>Open Jot</Button>}>
      <JotBox autoFocus onSaved={close} />
    </Dialog>
  );
}

// ── phones: share keys and the share-button recipes ─────
type ShareKey = { id: string; name: string; createdAt: string; lastUsedAt: string | null; uses: number; revokedAt: string | null };
function PhoneSetup() {
  const { d } = useStore();
  const delivery = useDelivery();
  const [keys, setKeys] = useState<ShareKey[] | null>(null);
  const [name, setName] = useState(`${OWNER}'s iPhone`);
  const [fresh, setFresh] = useState<{ key: string; name: string } | null>(null);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const load = () => api<ShareKey[]>("/os/api/jot/keys").then(setKeys).catch((e) => toast(d, e.message, true));
  useEffect(() => { load(); api<JotList>("/os/api/jot?kind=note").then((r) => setShareUrl(r.shareUrl)).catch(() => {}); }, []);
  const url = shareUrl ?? `${location.origin}/os/api/jot/share`;
  const make = async () => {
    try { const r = await post<{ key: string; row: ShareKey }>("/os/api/jot/keys", { name }); setFresh({ key: r.key, name: r.row.name }); load(); } catch (e: any) { toast(d, e.message, true); }
  };
  const revoke = async (k: ShareKey) => {
    if (!(await confirmBox({ title: `Turn off the key for ${k.name}?`, body: "That device's share button stops working.", yes: "Turn off", danger: true }))) return;
    try { await post(`/os/api/jot/keys/${k.id}/revoke`); load(); toast(d, "Key turned off"); } catch (e: any) { toast(d, e.message, true); }
  };
  const Copyable = ({ v, label }: { v: string; label?: string }) => (
    <span className="jot-copyable"><span className="code">{v}</span><IconButton label={`Copy ${label ?? "it"}`} icon={<Copy size={13} />} onClick={async () => toast(d, (await copyText(v)) ? `Copied${label ? ` ${label}` : ""}` : "Couldn't copy")} /></span>
  );
  const bearer = fresh ? `Bearer ${fresh.key}` : "Bearer <your key>";
  const header = <Copyable v={bearer} label={fresh ? "the header" : "the header's shape"} />;
  const address = <Copyable v={url} label="the address" />;
  // one fold per device (the one in your hand starts open); what only some need folds again inside it
  const [open, setOpen] = useState<string>(() => (/iPhone|iPad/.test(navigator.userAgent) ? "ios" : /Android/.test(navigator.userAgent) ? "android" : ""));
  const [more, setMore] = useState<string>("");
  const device = (id: string, label: string, body: React.ReactNode) => (
    <section className="jot-device">
      <FoldButton className="jot-device-name" open={open === id} onToggle={(o) => setOpen(o ? id : "")} label={label} controls={`jot-dev-${id}`} />
      {open === id && <div id={`jot-dev-${id}`} className="jot-device-body">{body}</div>}
    </section>
  );
  const extra = (id: string, label: string, body: React.ReactNode) => (
    <div className="jot-extra">
      <FoldButton className="jot-extra-fold" open={more === id} onToggle={(o) => setMore(o ? id : "")} label={label} controls={`jot-more-${id}`} />
      {more === id && <p id={`jot-more-${id}`} className="muted small">{body}</p>}
    </div>
  );
  const live = keys?.filter((k) => !k.revokedAt) ?? [], off = keys?.filter((k) => k.revokedAt) ?? [];
  const [showOff, setShowOff] = useState(false);
  const keyRow = (k: ShareKey) => (
    <div key={k.id} className="list-row">
      <div className="list-row-main">
        <span className="list-row-title">{k.name}</span>
        <span className="list-row-meta" title={`Made ${ago(k.createdAt)}${k.uses ? `, used ${k.uses} time${k.uses === 1 ? "" : "s"}` : ""}`}>{k.revokedAt ? `Turned off ${ago(k.revokedAt)}` : k.uses ? `Last used ${ago(k.lastUsedAt)}` : "Not used yet"}</span>
      </div>
      {!k.revokedAt && <div className="row-acts"><Button size="sm" onClick={() => revoke(k)}>Turn off</Button></div>}
    </div>
  );
  return (
    <div className="page jot-page jot-phones">
      <PageHead title="Phone Setup"
        help="Copy something on one phone and paste it on the other: share it into Jot, then open Jot's Clipboard on the other phone and tap Copy. Works on home Wi-Fi or over Tailscale, like the OS itself." />

      <Sec label="Share Keys" help="One for each device. A key lets that device add jots and nothing else: it can't read, change or delete anything." />
      {fresh && (
        <div className="banner jot-fresh">
          <div className="jot-fresh-in">
            <b>Copy the key for {fresh.name} now. It won't be shown again.</b>
            <Copyable v={fresh.key} label="the key" />
          </div>
        </div>
      )}
      <div className="panel">
        {live.map(keyRow)}
        <div className="list-row jot-keyform">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Device name" aria-label="Device name" />
          <Button kind="primary" disabled={!name.trim()} icon={<KeyRound size={13} />} onClick={make}>New key</Button>
        </div>
      </div>
      {off.length > 0 && (
        <>
          <FoldButton className="jot-fold" open={showOff} onToggle={setShowOff} label="Turned off" count={off.length} />
          {showOff && <div className="panel">{off.map(keyRow)}</div>}
        </>
      )}

      <Sec label="Set Up a Device" help="Each takes about two minutes, with a key from above." />
      <div className="panel">
        {device("ios", "iPhone Share Button", <>
          <p className="muted small">A web app can't be in an iPhone's share sheet, so a Shortcut does it.</p>
          <ol className="jot-steps">
            <li>In <b>Shortcuts</b>, tap <b>+</b> and name it <b>Jot</b>.</li>
            <li>Tap <b>ⓘ</b> and turn on <b>Show in Share Sheet</b>. Under <b>Receive</b>, pick <b>Text</b> and <b>URLs</b>. If there's no input: <b>Get Clipboard</b>.</li>
            <li>Add <b>Get Contents of URL</b>. URL: {address}</li>
            <li>Tap <b>Show More</b>. Method: <b>POST</b>. Add a header <span className="code">Authorization</span> with {header}</li>
            <li>Request Body: <b>JSON</b>. Add a <b>Text</b> field <span className="code">text</span> set to <b>Shortcut Input</b>.</li>
            <li>Add <b>Show Notification</b>: <span className="code">Saved to Jot</span>.</li>
          </ol>
          {extra("ios-img", "Images too", <>Duplicate it as <b>Jot image</b>. Receive <b>Images</b>, add <b>Convert Image</b> to <b>JPEG</b> before Get Contents of URL, and set Request Body to <b>File</b>: the <b>Converted Image</b>.</>)}
          {extra("ios-msg", "From iMessage", <>Hold a message, tap <b>Copy</b>, then run <b>Jot</b>: with nothing shared it takes the clipboard. Faster: Settings, Accessibility, Touch, <b>Back Tap</b>, Double Tap, <b>Jot</b>. Then copy and double-tap the back of the phone.</>)}
        </>)}
        {device("ios-quick", "iPhone Quick Jot Button", <>
          <p className="muted small">Press, type, done. The same key works for this one.</p>
          <ol className="jot-steps">
            <li>In <b>Shortcuts</b>, tap <b>+</b> and name it <b>Quick Jot</b>.</li>
            <li>Add <b>Ask for Input</b>: <b>Text</b>, prompt <span className="code">Jot</span>.</li>
            <li>Add <b>Get Contents of URL</b>. URL: {address}</li>
            <li>Tap <b>Show More</b>. Method: <b>POST</b>. Add a header <span className="code">Authorization</span> with {header}</li>
            <li>Request Body: <b>JSON</b>. Add two <b>Text</b> fields: <span className="code">text</span> set to <b>Provided Input</b>, and <span className="code">kind</span> set to <span className="code">note</span>.</li>
            <li>Add <b>Get Dictionary Value</b>: <span className="code">message</span> in <b>Contents of URL</b>. Add <b>Show Notification</b> with that <b>Dictionary Value</b>. It says “Saved as a note”, or why it wasn't saved.</li>
          </ol>
          {extra("quick-put", "Where to put the button", <><b>Control Center</b> (edit, Add a Control, Shortcuts, Quick Jot), a <b>Lock Screen</b> or <b>Home Screen</b> widget, <b>Back Tap</b> (Settings, Accessibility, Touch, Back Tap, <b>Triple Tap</b>; Double Tap is the share button's), or “Hey Siri, Quick Jot”. Away from home it needs Tailscale on, like the OS.</>)}
          {extra("quick-kind", "Pick the kind each time", <>Before Get Contents of URL, add <b>Choose from Menu</b> with <b>Note</b>, <b>Task</b>, <b>Reminder</b> and <b>Don't forget</b>. In each, add a <b>Text</b> action with that word, and set <span className="code">kind</span> to that <b>Text</b>. For Reminder, also <b>Ask for Input</b> “When?” and add a <span className="code">when</span> field (“tomorrow 9am”, “in 2 h”), or write the time in the jot.{delivery?.ready && <> A reminder goes to {delivery.target} when it's due.</>}</>)}
        </>)}
        {device("android", "Android", <>
          <ol className="jot-steps">
            <li>In Chrome, open <Copyable v={url.replace(/\/os\/api\/jot\/share$/, "")} label="the address" /> and log in.</li>
            <li>Tap <b>⋮</b>, then <b>Install app</b> (or Add to Home screen, Install). Open the installed <b>{APP_NAME}</b> once.</li>
            <li>In any app, share to <b>{APP_NAME}</b>. Text, links and images land in Clipboard, and you'll see “Saved to Jot”.</li>
          </ol>
          {extra("and-no", `${APP_NAME} isn't in the share sheet`, <>Chrome made a plain shortcut instead of an installed app (it can for a home-network-only address). Use a key: in the free <b>HTTP Shortcuts</b> app, make a shortcut that does a POST to {address}, header <span className="code">Authorization</span> with {header}, body = the shared text, and turn on “Show in share menu”.</>)}
          {extra("and-widget", "A Quick Jot widget", <>In <b>HTTP Shortcuts</b>, make a <b>Text Input</b> variable named <span className="code">jot</span>, then a shortcut: POST to {address}, header <span className="code">Authorization</span> with {header}, body <b>Custom Text</b> (type <span className="code">application/json</span>) <span className="code">{'{"text": "'}<i>jot</i>{'", "kind": "note"}'}</span>, and show the response's <span className="code">message</span>. Hold the home screen, then <b>Widgets</b>, HTTP Shortcuts, Quick Jot.</>)}
        </>)}
        {device("computer", "On a Computer", <ul className="jot-steps">
          <li>Press <b>⌘⇧J</b> on any screen, use the box on <b>Command</b>, or search (⌘K) for “Jot something”.</li>
          <li>The mic button writes down what you say. It needs the OS's https:// address.</li>
          <li>{Agent} and the crew can add a task or a reminder for you. They can't read your clipboard, tick things off or delete.</li>
        </ul>)}
      </div>
    </div>
  );
}
