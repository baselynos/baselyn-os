// What every Office editor shares: opening a file (meta + bytes through /os/api/office), saving it back (autosave with a
// clear state, never over a file that changed on disk), exporting next to it (never over anything), and the bar on top.
// An editor is `({ file, readOnly }) => …`: it reads file.bytes once, calls saver.dirty() on every change, and gives
// useSaver a serialize() that turns what's on screen back into the file's bytes.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Check, CircleDashed, Copy, FileSpreadsheet, FileText, FileType2, Loader2, Lock, Presentation, RefreshCw, Save } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { toast, useStore } from "../lib/store";
import { DEMO_BLOCKED, demoNet, isDemo } from "../lib/demo-mode";
import { KIND_LABEL, extOf, locIn, stemOf, type Loc, type OfficeKind, type OfficeMeta } from "../lib/office";
import { openOffice } from "./open";
import { KIND_ICON } from "./recent";
import { Button, ToolHead } from "../components/ui";
import { confirmBox } from "../components/Dialog";
import { toolbarKeys } from "./keys";

export type OfficeFile = {
  meta: OfficeMeta;
  bytes: Uint8Array;  // the file as it was opened
  demo: boolean;      // a sample (demo mode): edits stay on screen, nothing is saved
  readOnly: boolean;  // can't be saved in place: a preview, a read-only folder, a kept original (meta.why says which)
  reload: () => void; // open it again from disk
};
export type Data = Uint8Array | Blob | string;
export type SaveState = "saved" | "dirty" | "saving" | "conflict" | "error" | "readonly" | "demo";
export type Saver = {
  state: SaveState; error: string | null; kept: string | null;
  /** Call after every change. Saves about a second and a half after the last one. */
  dirty: () => void;
  /** Save now (⌘S, before an export). Resolves true when what's on screen is on disk. */
  flush: () => Promise<boolean>;
  /** A new file next to this one (or in `folder`): an export, a copy. Never overwrites; returns what it was named. */
  exportFile: (name: string, data: Data, opts?: { open?: boolean; folder?: Loc; quiet?: boolean }) => Promise<OfficeMeta | null>;
  /** What's on screen as "<name> copy.<ext>" next to the file, opened in its own tab (the way out of a conflict). */
  saveCopy: () => Promise<void>;
  /** Hand the browser a file to keep on this device. */
  download: (name: string, data: Data, type?: string) => void;
};

const toBlob = (data: Data, type = "application/octet-stream") => (data instanceof Blob ? data : new Blob([data as BlobPart], { type }));
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();

/** POST a new file into a folder (unique name). The one way the client creates an Office file. */
export async function createFile(folder: Loc, name: string, data: Data): Promise<OfficeMeta> {
  if (isDemo()) throw new Error(DEMO_BLOCKED);
  const m = await api<OfficeMeta>(`/os/api/office/create?${q({ folder, name })}`, { method: "POST", body: toBlob(data) });
  window.dispatchEvent(new Event("bwos:office")); // the recent list and any open folder listing pick the new file up
  return m;
}
export function download(name: string, data: Data, type?: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(toBlob(data, type));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ── Opening ──────────────────────────────────────────────
type Opened = { file: OfficeFile | null; error: string | null; loading: boolean };
/** `preview`: opened to look at (no saving). In demo mode the bytes come from the sample set, never the server. */
export function useOfficeFile(loc: Loc, preview = false): Opened {
  const [n, setN] = useState(0);
  const [st, setSt] = useState<Opened>({ file: null, error: null, loading: true });
  useEffect(() => {
    let live = true;
    const reload = () => setN((x) => x + 1);
    setSt((s) => ({ ...s, loading: true, error: null }));
    (async () => {
      if (isDemo()) {
        const sample = await (await import("./demo")).demoFile(loc);
        if (!sample) throw new Error("Hidden in demo mode");
        return { meta: sample.meta, bytes: sample.bytes, demo: true, readOnly: preview, reload };
      }
      const meta = await api<OfficeMeta>(`/os/api/office/open?${q({ loc })}`);
      const r = await fetch(`/os/api/office/file?${q({ loc })}`);
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `Couldn't read the file (${r.status})`);
      const bytes = new Uint8Array(await r.arrayBuffer());
      return { meta: { ...meta, rev: r.headers.get("x-office-rev") ?? meta.rev, size: bytes.length }, bytes, demo: false, readOnly: preview || !meta.writable, reload };
    })().then((file) => { if (live) setSt({ file, error: null, loading: false }); }, (e) => { if (live) setSt({ file: null, error: e?.message ?? String(e), loading: false }); });
    return () => { live = false; };
  }, [loc, n, preview]);
  return st;
}

// ── Saving ───────────────────────────────────────────────
/** `imported`: the file wasn't last written by the OS, so its first save here keeps "<name> (original).<ext>" beside it.
 *  `delay`: how long after the last change it saves (1.5 s; a big file with pictures and video waits longer). */
export function useSaver(file: OfficeFile, serialize: () => Promise<Data> | Data, opts: { imported?: boolean; delay?: number; copy?: () => Promise<Data> | Data } = {}): Saver {
  const { d } = useStore();
  const start: SaveState = file.demo ? "demo" : file.readOnly ? "readonly" : "saved";
  const [state, setState] = useState<SaveState>(start);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState<string | null>(null);
  const r = useRef({ rev: file.meta.rev, dirty: false, busy: null as Promise<boolean> | null, timer: 0, state: start as SaveState, serialize, imported: !!opts.imported, original: file.meta.hasOriginal, dead: false });
  r.current.serialize = serialize;
  r.current.imported = !!opts.imported;
  const copyOf = useRef(opts.copy);
  copyOf.current = opts.copy; // (what a copy is written as, when it isn't the save's own bytes: a signed PDF's unsigned copy)
  const set = (s: SaveState, err: string | null = null) => { r.current.state = s; if (!r.current.dead) { setState(s); setError(err); } };

  const run = useCallback(async (): Promise<boolean> => {
    const c = r.current;
    if (file.demo || demoNet()) { c.dirty = false; set("demo"); return true; } // a sample: typing works, nothing is kept
    if (file.readOnly) { set("readonly"); return false; }
    if (c.state === "conflict") return false; // only Reload or Save a copy gets out of a conflict
    if (c.busy) { await c.busy; return c.dirty ? run() : c.state === "saved"; }
    if (!c.dirty) return c.state === "saved";
    c.busy = (async () => {
      c.dirty = false;
      set("saving");
      try {
        const body = toBlob(await c.serialize());
        const keep = c.imported && !c.original;
        const out = await api<{ rev: string; kept: string | null; hasOriginal: boolean }>(`/os/api/office/file?${q({ loc: file.meta.loc, rev: c.rev, ...(keep ? { original: "1" } : {}) })}`, { method: "PUT", body });
        c.rev = out.rev;
        c.original = c.original || out.hasOriginal;
        if (out.kept && !c.dead) { setKept(out.kept); toast(d, `Kept the original as “${out.kept}”`); }
        set(c.dirty ? "dirty" : "saved");
        return true;
      } catch (e: any) {
        c.dirty = true;
        if (e instanceof ApiError && e.status === 409) set("conflict", e.message);
        else set("error", e?.message ?? String(e));
        return false;
      } finally { c.busy = null; }
    })();
    const ok = await c.busy;
    if (ok && c.dirty) schedule();
    return ok;
  }, [file]);
  const schedule = () => { clearTimeout(r.current.timer); r.current.timer = window.setTimeout(run, opts.delay ?? 1500); };

  const dirty = useCallback(() => {
    const c = r.current;
    if (file.readOnly && !file.demo) return;
    c.dirty = true;
    if (c.state === "saved" || c.state === "error" || c.state === "demo") set(file.demo ? "demo" : "dirty");
    if (c.state !== "conflict") schedule();
  }, [file]);
  const flush = useCallback(() => { clearTimeout(r.current.timer); return run(); }, [run]);

  // leaving the tab or the page: save what's left; a closing window is asked to wait while something is unsaved
  useEffect(() => {
    const c = r.current;
    c.dead = false;
    const warn = (e: BeforeUnloadEvent) => { if (c.dirty && !file.demo && !file.readOnly) { e.preventDefault(); e.returnValue = ""; } };
    addEventListener("beforeunload", warn);
    return () => { removeEventListener("beforeunload", warn); clearTimeout(c.timer); if (c.dirty && c.state !== "conflict") void run(); c.dead = true; };
  }, [run]);

  const exportFile = useCallback<Saver["exportFile"]>(async (name, data, o = {}) => {
    try {
      const folder = o.folder ?? (file.meta.canCreate ? file.meta.folder : null);
      if (file.demo || !folder) { // a sample, or a folder that can't be written: it goes to this device instead
        download(name, data);
        if (!o.quiet) toast(d, file.demo ? `${name} downloaded (demo mode saves nothing in the OS)` : `${name} downloaded: this folder is read-only`);
        return null;
      }
      const m = await createFile(folder, name, data);
      if (!o.quiet) toast(d, `Saved ${m.name} in ${m.where}`, false, o.open ? undefined : { label: "Open", run: () => openOffice(d, m.loc, m.name) });
      if (o.open) openOffice(d, m.loc, m.name);
      return m;
    } catch (e: any) { toast(d, e?.message ?? String(e), true); return null; }
  }, [file]);
  const saveCopy = useCallback(async () => {
    try { await exportFile(`${stemOf(file.meta.name)} copy.${extOf(file.meta.name)}`, await (copyOf.current ?? r.current.serialize)(), { open: true }); }
    catch (e: any) { toast(d, e?.message ?? String(e), true); }
  }, [file, exportFile]);

  return useMemo(() => ({ state, error, kept, dirty, flush, exportFile, saveCopy, download }), [state, error, kept, dirty, flush, exportFile, saveCopy]);
}

// ── The bar on top of every editor ───────────────────────
const STATE: Record<SaveState, { label: string; tip: string; cls: string }> = {
  saved: { label: "Saved", tip: "Everything is saved", cls: "ok" },
  dirty: { label: "Unsaved", tip: "Saving in a moment (⌘S saves now)", cls: "dirty" },
  saving: { label: "Saving…", tip: "Saving", cls: "dirty" },
  conflict: { label: "Changed elsewhere", tip: "The file changed on disk since you opened it", cls: "alert" },
  error: { label: "Not saved", tip: "The last save failed", cls: "alert" },
  readonly: { label: "Read only", tip: "This file can't be saved here", cls: "quiet" },
  demo: { label: "Sample", tip: "Demo mode: edits stay on screen, nothing is saved", cls: "quiet" },
};

/** The header of every Office editor: the file's name as the title (where it lives above it), then the editor's own
 *  buttons, the save state, and Save, in that order in all four editors. It is the OS's ToolHead, so its size, padding and
 *  title follow the OS and its skins. On a phone the buttons scroll sideways instead of being cut off. */
export function OfficeBar({ file, saver, children, title }: { file: OfficeFile; saver?: Saver; children?: ReactNode; title?: string }) {
  const Icon = KIND_ICON[file.meta.kind];
  const s = saver ? STATE[saver.state] : null;
  const StateIcon = !saver ? null : saver.state === "saved" ? Check : saver.state === "saving" ? Loader2 : saver.state === "readonly" || saver.state === "demo" ? Lock : saver.state === "dirty" ? CircleDashed : AlertTriangle;
  return (
    <ToolHead className="of-bar" lead={<Icon size={16} className="of-bar-icon" aria-hidden />}
      title={<span className="ellipsis" title={file.meta.name}>{title ?? file.meta.name}</span>}>
      {children && <div className="of-bar-acts" role="toolbar" aria-label="File" onKeyDown={toolbarKeys}>{children}</div>}
      {s && StateIcon && <span className={`of-state ${s.cls}`} title={saver!.error ?? s.tip} role="status"><StateIcon size={12} className={saver!.state === "saving" ? "spin" : ""} aria-hidden /> <span className="of-state-word">{s.label}</span></span>}
      {saver && !file.readOnly && !file.demo && (
        <Button size="sm" icon={<Save size={12} />} disabled={saver.state === "saved" || saver.state === "saving" || saver.state === "conflict"} onClick={() => saver.flush()} title="Save now (⌘S). It also saves by itself as you work.">Save</Button>
      )}
    </ToolHead>
  );
}

/** The notices under the bar: a conflict (reload or save a copy), a failed save, why a file is read-only, the kept original. */
export function OfficeNotices({ file, saver, children }: { file: OfficeFile; saver: Saver; children?: ReactNode }) {
  return (
    <>
      {saver.state === "conflict" && (
        <div className="banner alert of-notice" role="alert">
          <AlertTriangle size={14} />
          <span className="grow"><b>Changed elsewhere.</b> {saver.error ?? "This file changed on disk since you opened it."} Your changes are still here, but they weren't saved over it.</span>
          <Button size="sm" icon={<RefreshCw size={12} />} onClick={async () => { if (await confirmBox({ title: "Reload the file from disk?", body: "The changes you made here will be lost.", yes: "Reload", danger: true })) file.reload(); }}>Reload</Button>
          <Button size="sm" kind="primary" icon={<Copy size={12} />} onClick={() => saver.saveCopy()}>Save a copy</Button>
        </div>
      )}
      {saver.state === "error" && (
        <div className="banner alert of-notice" role="alert">
          <AlertTriangle size={14} /><span className="grow"><b>Not saved.</b> {saver.error}</span>
          <Button size="sm" icon={<Copy size={12} />} onClick={() => saver.saveCopy()}>Save a copy</Button>
          <Button size="sm" onClick={() => saver.flush()}>Try again</Button>
        </div>
      )}
      {file.readOnly && !file.demo && file.meta.why && (
        <div className="banner of-notice"><Lock size={13} /><span className="grow">{file.meta.why}</span>
          {file.meta.canCreate && <Button size="sm" icon={<Copy size={12} />} onClick={() => saver.saveCopy()}>Save a copy to edit</Button>}
        </div>
      )}
      {children}
    </>
  );
}

/** ⌘S / Ctrl+S inside an editor saves now instead of opening the browser's "save page" dialog. */
export function useSaveKey(saver: Saver) {
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "s") { e.preventDefault(); void saver.flush(); } };
    addEventListener("keydown", on);
    return () => removeEventListener("keydown", on);
  }, [saver]);
}

export const kindLabel = (k: OfficeKind) => KIND_LABEL[k];
export const nextTo = (file: OfficeFile, name: string) => locIn(file.meta.folder, name);
