import { outsideFileMarkdown } from "../lib/outside-markdown";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronRight, File, Folder, Plus, SquareTerminal } from "lucide-react";
import { useStore, toast } from "../lib/store";
import { DemoHidden } from "../components/DemoHidden";
import { useData } from "../lib/data";
import { api, post } from "../lib/api";
import { ask, last } from "../lib/answers";
import { bytes } from "../lib/format";
import { Button, copyText, Empty, IconButton, Loading, Markdown, Menu } from "../components/ui";
import { SideTop } from "../components/SideSection";
import { confirmBox, promptBox } from "../components/Dialog";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { newTerminal } from "../lib/terminal";
import { ProjectDot, useScope } from "../lib/projects";
import { BRAND, has } from "../lib/instance";
import { FilePreview } from "../preview/lazy";
import { fileLoc, officeOn } from "../lib/office";
import { newOfficeFile, type NewKind } from "../office/open";
import { isPhone } from "../lib/viewport";

type Entry = { name: string; dir: boolean; path: string };
// a workspace is a number from the config, or "p:<project id>" — a project folder, the workspace while the OS is scoped to it
type WsId = number | string;
type WS = { index: WsId; name: string; path: string; writable?: boolean };

// Listings reload when anything is created or uploaded (one counter for the whole tree).
let rev = 0;
const bumpFiles = () => { rev++; window.dispatchEvent(new Event("bwos-files")); };
function useFilesRev() {
  const [r, setR] = useState(rev);
  useEffect(() => { const f = () => setR(rev); window.addEventListener("bwos-files", f); return () => window.removeEventListener("bwos-files", f); }, []);
  // a document made anywhere in the OS (src/office/open.ts newOfficeFile) says so with "bwos:office"
  useEffect(() => { const f = () => { rev++; setR(rev); }; window.addEventListener("bwos:office", f); return () => window.removeEventListener("bwos:office", f); }, []);
  return r;
}

export const openFile = (d: any, ws: WsId, path: string, edit = false) =>
  d({ type: "open", tab: { id: `file:${ws}:${path}`, kind: "file", view: "files", title: path.split("/").pop() ?? path, payload: { ws, path, edit } } });

// ── writing to the NAS (server enforces the filing rules and says why when it refuses) ──
async function newNote(d: any, ws: WsId, folder: string) {
  const raw = await promptBox({ title: "New Note", body: `It goes in ${folder || "the main folder"}.`, label: "File name", value: "Untitled note.md", yes: "Make note" });
  if (!raw?.trim()) return;
  const name = /\.(md|markdown)$/i.test(raw.trim()) ? raw.trim() : `${raw.trim()}.md`;
  const title = name.replace(/\.(md|markdown)$/i, "");
  try {
    const r = await post<{ ws: number; path: string }>("/os/api/files/write", { ws, path: folder ? `${folder}/${name}` : name, content: `# ${title}\n\n`, create: true });
    bumpFiles();
    openFile(d, r.ws, r.path, true);
  } catch (e: any) { toast(d, e.message, true); }
}
async function newFolder(d: any, ws: WsId, folder: string) {
  const name = await promptBox({ title: "New Folder", body: `It goes in ${folder || "the main folder"}.`, label: "Folder name", value: "New folder", yes: "Make folder" });
  if (!name?.trim()) return;
  try { await post("/os/api/files/mkdir", { ws, path: folder ? `${folder}/${name.trim()}` : name.trim() }); bumpFiles(); toast(d, `Created ${name.trim()}`); }
  catch (e: any) { toast(d, e.message, true); }
}
// New → Document / Spreadsheet / Presentation in a folder (Office asks for the name, makes it there and opens it)
const NEW_OFFICE: [NewKind, string][] = [["doc", "Document"], ["sheet", "Spreadsheet"], ["deck", "Presentation"]];
export const newOfficeItems = (d: any, ws: WsId, folder: string, where: string): MenuItem[] =>
  officeOn() ? NEW_OFFICE.map(([kind, label]) => ({ label: `New ${label.toLowerCase()}`, onClick: () => { newOfficeFile(d, kind, fileLoc(ws, folder), where); } })) : [];
// ↑ / ↓ on a row of the tree: the next row takes the focus, and a file shows its preview straight away, in place of the
// file tab that was showing (so browsing a folder doesn't leave a tab behind for every file passed)
function rowKeys(ev: React.KeyboardEvent<HTMLButtonElement>, d: any, active: string) {
  if (ev.key !== "ArrowDown" && ev.key !== "ArrowUp") return;
  const rows = [...(ev.currentTarget.closest(".side-body")?.querySelectorAll<HTMLButtonElement>("button.row[data-entry]") ?? [])];
  const next = rows[rows.indexOf(ev.currentTarget) + (ev.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  ev.preventDefault();
  next.focus();
  if (next.dataset.entry !== "file") return;
  next.click();
  if (active.startsWith("file:") && active !== next.dataset.tab) d({ type: "close", id: active });
}
export async function uploadFiles(d: any, ws: WsId, folder: string, files: FileList | File[]) {
  const list = [...files];
  if (!list.length) return;
  toast(d, `Uploading ${list.length} file${list.length > 1 ? "s" : ""} to ${folder || "NAS"}…`);
  let ok = 0;
  for (const f of list) {
    try {
      const r = await fetch(`/os/api/files/upload?ws=${encodeURIComponent(ws)}&folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      ok++;
    } catch (e: any) { toast(d, `${f.name}: ${e.message}`, true); }
  }
  bumpFiles();
  if (ok) toast(d, `Added ${ok} file${ok > 1 ? "s" : ""} to ${folder || "NAS"}`);
}

const listUrl = (ws: WsId, path: string) => `/os/api/files/list?ws=${encodeURIComponent(ws)}&path=${encodeURIComponent(path)}`;
function Dir({ ws, wsName, writable, path, depth, target, setTarget }: { ws: WsId; wsName: string; writable: boolean; path: string; depth: number; target: string; setTarget: (p: string) => void }) {
  const { s, d } = useStore();
  const r = useFilesRev();
  const [entries, setEntries] = useState<Entry[] | null>(() => last<Entry[]>(listUrl(ws, path)));
  const open = new Set(s.files.open[wsName] ?? []); // expanded folders survive reloads (saved with the layout)
  const [over, setOver] = useState<string | null>(null);
  useEffect(() => { ask<Entry[]>(listUrl(ws, path)).then(setEntries).catch(() => setEntries([])); }, [ws, path, r]);
  if (!entries) return <div className="row dim files-row files-none" style={{ "--depth": depth } as CSSProperties}>…</div>;
  const dirMenu = (e: Entry) => [
    ...(writable ? [
      { label: "New note here", onClick: () => newNote(d, ws, e.path) },
      { label: "New folder here", onClick: () => newFolder(d, ws, e.path) },
      ...newOfficeItems(d, ws, e.path, e.name).map((m) => (m === "sep" ? m : { ...m, label: `${m.label} here` })),
      { label: "Upload files here…", onClick: () => { setTarget(e.path); document.getElementById("files-upload")?.click(); } },
      "sep" as const,
    ] : []),
    { label: "Copy where it is", onClick: async () => { const ok = await copyText(e.path); toast(d, ok ? "Copied." : "Couldn’t copy. Try again.", !ok); } },
  ];
  const fileMenu = (e: Entry) => [
    { label: "Open", onClick: () => openFile(d, ws, e.path) },
    ...(writable && /\.(md|markdown|txt|json|ya?ml|csv)$/i.test(e.name) ? [{ label: "Edit", onClick: () => openFile(d, ws, e.path, true) }] : []),
    { label: "Copy where it is", onClick: async () => { const ok = await copyText(e.path); toast(d, ok ? "Copied." : "Couldn’t copy. Try again.", !ok); } },
  ];
  return (
    <>
      {entries.map((e) => {
        const id = `file:${ws}:${e.path}`;
        return (
          <div key={e.path}>
            <button
              className={`row files-row ${s.active === id ? "selected" : ""} ${e.dir && writable && target === e.path ? "target" : ""} ${over === e.path ? "drop" : ""}`}
              style={{ "--depth": depth } as CSSProperties}
              onClick={() => {
                if (!e.dir) return openFile(d, ws, e.path);
                d({ type: "filesToggle", ws: wsName, path: e.path });
                if (writable) setTarget(e.path);
              }}
              data-ctx="" onContextMenu={(ev) => openMenu(ev, e.dir ? dirMenu(e) : fileMenu(e), e.name)}
              data-entry={e.dir ? "dir" : "file"} data-tab={id} onKeyDown={(ev) => rowKeys(ev, d, s.active)}
              onDragOver={(ev) => { if (writable && e.dir && [...ev.dataTransfer.types].includes("Files")) { ev.preventDefault(); setOver(e.path); } }}
              onDragLeave={() => setOver(null)}
              onDrop={(ev) => { if (!writable || !e.dir || !ev.dataTransfer.files.length) return; ev.preventDefault(); setOver(null); uploadFiles(d, ws, e.path, ev.dataTransfer.files); }}
            >
              <span className="files-caret">{e.dir && <ChevronRight size={12} className={`caret ${open.has(e.path) ? "open" : ""}`} />}</span>
              {e.dir ? <Folder size={13} strokeWidth={2} /> : <File size={13} strokeWidth={1.8} className="dim" />}
              <span className="ellipsis">{e.name}</span>
            </button>
            {e.dir && open.has(e.path) && <Dir ws={ws} wsName={wsName} writable={writable} path={e.path} depth={depth + 1} target={target} setTarget={setTarget} />}
          </div>
        );
      })}
      {!entries.length && <div className="row dim files-row files-none" style={{ "--depth": depth } as CSSProperties}>Empty</div>}
    </>
  );
}

export function FilesSide() {
  const { s, d } = useStore();
  const { config, reloadSessions } = useData();
  const scope = useScope();
  const list: WS[] = s.demo ? (config?.workspaces ?? []).slice(0, 1) : config?.workspaces ?? [];
  // scoped to a project: its folder is the workspace; otherwise the one you were last in (or the first)
  const cur: WS | undefined = scope ? { index: `p:${scope.id}`, name: `p:${scope.id}`, path: scope.path, writable: !scope.demo } : list.find((w) => w.name === s.files.ws) ?? list[0];
  const ws = cur?.index ?? 0;
  const wsName = cur?.name ?? "";
  const target = s.files.target[wsName] ?? (scope ? (scope.missing.includes("Docs") ? "" : "Docs") : wsName === "School" ? "" : "00 - Inbox");
  const setTarget = (path: string) => d({ type: "filesTarget", ws: wsName, path });
  const writable = !!cur?.writable;
  const input = useRef<HTMLInputElement>(null);
  if (s.demo) return <div className="row dim">Hidden in demo mode — the files on the NAS stay off screen.</div>;
  const where = target ? target.split("/").pop()! : scope?.name || wsName || "this folder"; // where new things go, by name
  return (
    <>
      <SideTop help={!writable ? "You can look at these files here, not change them."
        : `New notes, folders and uploads go in ${where}. Click a folder to change that, or drop files onto any folder. Nothing already there is ever replaced.${
          scope ? ` This is ${scope.name}'s folder: pick ${BRAND} in the title bar for every folder.`
          : wsName === "School" ? " Keep a folder per class, week and assignment."
          : " Some folders are protected, and nothing goes straight into a main folder."}`}>
        {has("terminal") && <IconButton label="Claude Code in this folder" icon={<SquareTerminal size={14} />} onClick={() => newTerminal(d, reloadSessions, "claude", { ws })} />}
        {writable && <Menu label={`New in ${where}`} title={`New in ${where}`} icon={<Plus size={14} />} align="end" items={[
          { label: "New note", onClick: () => { void newNote(d, ws, target); } },
          { label: "New folder", onClick: () => { void newFolder(d, ws, target); } },
          ...newOfficeItems(d, ws, target, target || scope?.name || "this folder"),
          "sep",
          { label: "Upload files…", onClick: () => input.current?.click() },
        ]} />}
      </SideTop>
      {writable && <input id="files-upload" ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) uploadFiles(d, ws, target, e.target.files); e.target.value = ""; }} />}
      {scope ? <div className="side-section files-ws"><span className="label ellipsis files-scope"><ProjectDot color={scope.color} /> {scope.name}</span></div>
        : list.length > 1 && (
          <div className="side-section files-ws">
            <select className="select" aria-label="Folders to show" value={ws} onChange={(e) => { const w = list.find((x) => String(x.index) === e.target.value); if (w) d({ type: "filesWs", ws: w.name }); }}>
              {list.map((w) => <option key={w.index} value={w.index}>{w.name}{w.writable ? "" : " (view only)"}</option>)}
            </select>
          </div>
        )}
      {list.length > 0 && <Dir key={ws} ws={ws} wsName={wsName} writable={writable} path="" depth={0} target={target} setTarget={setTarget} />}
    </>
  );
}

export function FilesMain() {
  const { s, d } = useStore();
  if (s.demo) return <DemoHidden what="Files" why="these are the real folders on the NAS" />;
  return <Empty title="Pick a file to open it here" action={<Button className="side-twin" onClick={() => d({ type: "side", open: true })}>Show the files</Button>} />;
}

type FileData = { kind: string; size: number; content?: string; writable?: boolean; abs?: string };

export function FileTab({ projectRef, ...props }: { ws: WsId; path: string; edit?: boolean; projectRef?: string }) {
  const { s } = useStore();
  if (s.demo) return <DemoHidden what="File" why="it's a real file on the NAS" />;
  return projectRef && typeof props.ws === "string" && props.ws.startsWith("p:") ? <LinkedProjectFile id={props.ws.slice(2)} projectRef={projectRef} {...props} /> : <OneFile {...props} />;
}
/** A project file opened from a link (Copy link on a project page: "?project=<id>&ref=<lasting name>&file=<path>"): only
 *  while the project at that id is still that folder. Ids are slugs another folder can take while a root is offline. */
function LinkedProjectFile({ id, projectRef, ...props }: { id: string; projectRef: string; ws: WsId; path: string; edit?: boolean }) {
  // asked of the server now (its project list is never more than a few seconds old), not the list this page loaded: a
  // list from before another folder took this id can't let the link open that folder's file
  const [state, setState] = useState<"checking" | "ok" | "moved" | "failed">("checking");
  useEffect(() => {
    let on = true;
    api<{ project: { ref?: string } }>(`/os/api/projects/${encodeURIComponent(id)}`).then(
      (r) => { if (on) setState(r.project?.ref === projectRef ? "ok" : "moved"); },
      (e: any) => { if (on) setState(e?.status === 404 ? "moved" : "failed"); },
    );
    return () => { on = false; };
  }, [id, projectRef]);
  if (state === "checking") return <Loading label="Opening the file…" />;
  if (state === "failed") return <Empty title="Couldn't check this file's project just now">Close this tab and open the link again in a moment.</Empty>;
  if (state === "moved") return <Empty title="This file's project moved or went offline">Its folder may be offline (the NAS not mounted) or renamed. Open it from the project's page once it's back.</Empty>;
  return <OneFile {...props} />;
}
// One file in a tab: its preview (src/preview), with the notes editor for the text files the NAS rules let it save.
// ← / → move through the files of the same folder; Esc closes the tab.
function OneFile({ ws, path, edit: startEdit }: { ws: WsId; path: string; edit?: boolean }) {
  const { d } = useStore();
  const { reloadSessions } = useData();
  const r = useFilesRev();
  const [f, setF] = useState<FileData | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [shown, setShown] = useState(0); // bumped after a save, so the preview reads the file again
  const [sibs, setSibs] = useState<Entry[]>([]);
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const id = `file:${ws}:${path}`;
  const edit = async () => {
    try {
      const x = await api<FileData>(`/os/api/files/read?ws=${encodeURIComponent(ws)}&path=${encodeURIComponent(path)}`);
      if (x.kind !== "text" || !x.writable) return toast(d, "This file can't be edited here.", true);
      setF(x); setDraft(x.content ?? "");
    } catch (e: any) { toast(d, e.message, true); }
  };
  useEffect(() => { setF(null); setDraft(null); if (startEdit) edit(); }, [ws, path]);
  useEffect(() => {
    let live = true;
    api<Entry[]>(`/os/api/files/list?ws=${encodeURIComponent(ws)}&path=${encodeURIComponent(dir)}`).then((x) => { if (live) setSibs(x.filter((e) => !e.dir)); }).catch(() => { if (live) setSibs([]); });
    return () => { live = false; };
  }, [ws, dir, r]);
  const at = sibs.findIndex((e) => e.path === path);
  const close = () => {
    d({ type: "close", id });
    if (isPhone()) setTimeout(() => d({ type: "side", open: true }), 80); // a phone: Back lands on the file list again
  };
  const here = (agent: "claude" | "codex") => () => { void newTerminal(d, reloadSessions, agent, { ws, path: dir }); };
  const agents = [{ label: "Claude Code in this folder", onClick: here("claude") }, { label: "Codex in this folder", onClick: here("codex") }];
  // the next file takes this tab's place (never close(): on a phone that opens the file list, under the file, and with the
  // list open nothing on the page can be pressed, Back included)
  const go = (e?: Entry) => (e ? () => { openFile(d, ws, e.path); d({ type: "close", id }); } : null);
  const isMd = /\.(md|mdx|markdown)$/i.test(path);
  const dirty = draft !== null && draft !== (f?.content ?? "");
  const save = async () => {
    if (draft === null || saving) return;
    setSaving(true);
    try {
      await post("/os/api/files/write", { ws, path, content: draft });
      setF((x) => (x ? { ...x, content: draft, size: new Blob([draft]).size } : x));
      setShown((n) => n + 1);
      toast(d, "Saved");
    } catch (e: any) { toast(d, e.message, true); }
    setSaving(false);
  };
  if (draft === null) return (
    <div className="pv-tab">
      <FilePreview key={shown} source={{ kind: "files", ws, path }} onEditText={edit} onClose={close}
        onPrev={at < 0 ? undefined : go(sibs[at - 1])} onNext={at < 0 ? undefined : go(sibs[at + 1])} position={at >= 0 && sibs.length > 1 ? `${at + 1} of ${sibs.length}` : undefined}
        more={agents} />
    </div>
  );
  return (
    <div className="file-tab" onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") { e.preventDefault(); save(); } }}>
      <div className="file-bar">
        <span className="ellipsis file-bar-name" title={f ? bytes(f.size) : undefined}>{path.split("/").pop()}</span>
        {dirty && <span className="file-bar-state">Not saved yet</span>}
        <Button size="sm" danger={dirty} onClick={async () => { if (!dirty || await confirmBox({ title: "Discard your changes?", body: "What you typed since the last save is lost. The file stays as it was saved.", yes: "Discard", danger: true })) setDraft(null); }}>{dirty ? "Discard" : "Done"}</Button>
        <Button kind="primary" size="sm" title="⌘S does it too" disabled={!dirty || saving} onClick={save}>Save</Button>
        <Menu label="More" align="end" items={[
          ...(f?.abs ? [{ label: "Copy where it is", onClick: () => { void copyText(f.abs!).then((ok) => toast(d, ok ? "Copied." : "Couldn’t copy. Try again.", !ok)); } }] : []),
          ...(has("terminal") ? agents : []),
        ]} />
      </div>
      <div className={`file-editor ${isMd ? "split" : ""}`}>
        <textarea className="file-input mono" value={draft} autoFocus spellCheck={isMd} onChange={(e) => setDraft(e.target.value)} />
        {isMd && <div className="file-preview"><Markdown source={draft} outside={outsideFileMarkdown(path, ws)} /></div>}
      </div>
    </div>
  );
}
