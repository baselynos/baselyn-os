// Boards: infinite canvases (Excalidraw) for mood boards, pasted screenshots and diagrams — as many as you like,
// each saved as a .excalidraw file in Library/Boards on the NAS. "Explain visually" turns a wall of text into an
// editable diagram, drawn by whoever the owner picks (Codex, Claude, Mira…).
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Archive, Check, ImagePlus, Loader2, Maximize2, Minimize2, Pencil, Plus, Save, Search, Sparkles, X } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../components/HelperPick";
import { ApiError, api, assetUrl, post, put, thumbUrl, type Folder } from "../../lib/api";
import { ask, last } from "../../lib/answers";
import { uploadTo } from "../../lib/upload";
import { useAssets } from "../../lib/assets";
import { toast, useStore } from "../../lib/store";
import { ago } from "../../lib/format";
import type { CanvasHandle } from "./board-canvas";
import { OWNER_INBOX } from "../../lib/instance";
import { Button, Empty, EmptyLine, Field, IconButton, Loading, Menu, PageHead, Sec, ToolHead } from "../../components/ui";
import type { MenuItem } from "../../components/ContextMenu";
import { Dialog, confirmBox, promptBox } from "../../components/Dialog";
import { FormError } from "../form-error";
import { Drop } from "./common";
import "./content.css";

// Excalidraw's fonts ship with the app (vite.config.ts copies them) — never fetched from a CDN
(window as any).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";
const Canvas = lazy(() => import("./board-canvas"));

type BoardMeta = { id: string; updatedAt: string; size: number };

export function BoardsView() {
  const { d } = useStore();
  const [list, setList] = useState<{ online: boolean; boards: BoardMeta[] } | null>(() => last("/os/api/boards"));
  const [sel, setSel] = useState<string | null>(() => { try { return localStorage.getItem("bwos.board") } catch { return null; } });
  const load = useCallback(() => ask<{ online: boolean; boards: BoardMeta[] }>("/os/api/boards").then((l) => { setList(l); setSel((s) => (s && l.boards.some((b) => b.id === s) ? s : l.boards[0]?.id ?? null)); }).catch((e) => toast(d, e.message, true)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { try { if (sel) localStorage.setItem("bwos.board", sel); } catch {} }, [sel]);
  useEffect(() => { const on = (e: Event) => toast(d, String((e as CustomEvent).detail), true); addEventListener("bwos:board-error", on); return () => removeEventListener("bwos:board-error", on); }, []);

  const create = async () => {
    const name = await promptBox({ title: "New Board", label: "Name", value: "Mood board", yes: "Make the board" });
    if (name === null) return;
    try { const r = await post<{ id: string }>("/os/api/boards", { name }); setSel(r.id); load(); } catch (e: any) { toast(d, e.message, true); }
  };
  const rename = async (id: string) => {
    const name = await promptBox({ title: "Rename Board", label: "Name", value: id, yes: "Rename" });
    if (!name || name === id) return;
    try { const r = await post<{ id: string }>(`/os/api/boards/${encodeURIComponent(id)}/rename`, { name }); setSel(r.id); load(); } catch (e: any) { toast(d, e.message, true); }
  };
  const archive = async (id: string) => {
    if (!await confirmBox({ title: `Archive “${id}”?`, body: "It leaves this list. Nothing is deleted.", yes: "Archive" })) return;
    try { await post(`/os/api/boards/${encodeURIComponent(id)}/archive`); setSel(null); load(); } catch (e: any) { toast(d, e.message, true); }
  };

  const offline = list && !list.online && <div className="banner alert"><span>The Library is offline, and boards are kept there.</span></div>;
  if (!sel) return (
    <div className="page">
      <PageHead title="Boards" />
      {offline}
      {!list ? <Loading label="Loading the boards…" /> : <Empty title="No boards yet" action={<Button kind="primary" icon={<Plus size={13} />} disabled={!list.online} onClick={create}>New board</Button>}>A canvas with no edges, for mood boards, screenshots and diagrams.</Empty>}
    </div>
  );
  // the boards are behind the open one's name: pick another, make one, rename or archive this one
  const menu: MenuItem[] = [
    ...(list?.boards.map((b) => ({ label: b.id, hint: ago(b.updatedAt), on: b.id === sel, onClick: () => setSel(b.id) })) ?? []), "sep",
    { label: "New board…", icon: <Plus size={13} />, onClick: create },
    { label: "Rename this board…", icon: <Pencil size={13} />, onClick: () => rename(sel) },
    { label: "Archive this board…", icon: <Archive size={13} />, onClick: () => archive(sel) },
  ];
  return <div className="boards">{offline}<BoardHost key={sel} id={sel} onSaved={load} menu={menu} /></div>;
}

function BoardHost({ id, onSaved, menu }: { id: string; onSaved: () => void; menu: MenuItem[] }) {
  const { s, d } = useStore();
  const [board, setBoard] = useState<{ text: string; sha: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"saved" | "saving" | "dirty" | "conflict">("saved");
  const [explain, setExplain] = useState(false);
  const canvas = useRef<CanvasHandle>(null);
  const hostEl = useRef<HTMLDivElement>(null);
  const [selImgs, setSelImgs] = useState(0);
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  // Enlarge: the board fills the whole window (works everywhere, iPhone included) and, where the browser allows it,
  // goes true full screen on top. Esc or the button brings it back.
  const [full, setFull] = useState(false);
  useEffect(() => { const on = () => { if (!document.fullscreenElement) setFull(false); }; document.addEventListener("fullscreenchange", on); return () => document.removeEventListener("fullscreenchange", on); }, []);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !(e.target as HTMLElement)?.closest?.("textarea, input")) setFull(false); };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [full]);
  const toggleFull = () => {
    if (full) { setFull(false); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); return; }
    setFull(true);
    hostEl.current?.requestFullscreen?.().catch(() => {}); // the window-filling view stays even if this is refused
  };
  const sha = useRef("");
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const theme = (document.documentElement.dataset.theme === "light" ? "light" : "dark") as "light" | "dark";

  useEffect(() => {
    api<{ text: string; sha: string }>(`/os/api/boards/${encodeURIComponent(id)}`).then((b) => { sha.current = b.sha; setBoard(b); }).catch((e) => setError(e.message));
  }, [id]);

  const flush = useCallback(async (force = false) => {
    const text = pending.current;
    if (text === null) return;
    pending.current = null;
    if (s.demo) return setState("saved"); // a sample board: drawing works, nothing is kept
    setState("saving");
    try {
      const r = await put<{ sha: string }>(`/os/api/boards/${encodeURIComponent(id)}`, { text, baseSha: sha.current, force });
      sha.current = r.sha;
      setState(pending.current ? "dirty" : "saved");
      onSaved();
    } catch (e: any) {
      pending.current = text;
      if (e instanceof ApiError && e.status === 409) setState("conflict");
      else { setState("dirty"); toast(d, `Board not saved: ${e.message}`, true); }
    }
  }, [id]);
  const onChange = (text: string) => {
    pending.current = text;
    setState("dirty");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush(), 1200);
  };
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (pending.current !== null) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); clearTimeout(timer.current); flush(); };
  }, [flush]);

  const name = <Menu label="Boards" kind="ghost" text={<Drop>{id}</Drop>} items={menu} />;
  if (error || !board) return <div className="board-host"><ToolHead className="board-bar" title={name} />{error ? <div className="banner alert"><span>{error}</span></div> : <Loading label="Opening the board…" />}</div>;
  return (
    <div className={`board-host ${full ? "max" : ""}`} ref={hostEl}>
      <ToolHead className="board-bar" title={name}>
        <span className={`save-state ${state === "conflict" ? "error" : state}`}>{state === "saving" ? "Saving…" : state === "dirty" ? "Unsaved" : state === "conflict" ? "Changed elsewhere" : s.demo ? "Demo board, not saved" : "Saved"}</span>
        {state === "conflict" && <>
          <Button size="sm" onClick={() => location.reload()}>Load the other version</Button>
          <Button size="sm" onClick={() => flush(true)}>Keep mine</Button>
        </>}
        {selImgs > 0 && <Button icon={<Save size={13} />} onClick={() => setSaving(true)}>Save {selImgs === 1 ? "the picture" : `${selImgs} pictures`}</Button>}
        <Button kind={explain ? undefined : "primary"} pressed={explain} icon={<Sparkles size={13} />} onClick={() => setExplain(!explain)}>Explain visually</Button>
        <Menu label="More" align="end" items={[
          { label: "Add pictures from the Library…", icon: <ImagePlus size={13} />, note: "Or paste them, or drop them on the board", onClick: () => setPicking(true) },
          { label: "Save pictures to the Library…", icon: <Save size={13} />, disabled: !selImgs, note: selImgs ? undefined : "Select them on the board first", onClick: () => setSaving(true) },
        ]} />
        <IconButton label={full ? "Exit full screen" : "Full screen"} title={full ? "Exit full screen (Esc)" : "Full screen"} pressed={full} icon={full ? <Minimize2 size={14} /> : <Maximize2 size={14} />} onClick={toggleFull} />
      </ToolHead>
      {saving && selImgs > 0 && <SaveToLibrary board={id} canvas={canvas} onClose={() => setSaving(false)} />}
      <div className="board-stage">
        <div className="board-canvas">
          <Suspense fallback={<Loading label="Loading the canvas…" />}>
            <Canvas ref={canvas} id={id} text={board.text} theme={s.prefs.theme === "light" ? "light" : theme} onChange={onChange} onSelectImages={(n) => { setSelImgs(n); if (!n) setSaving(false); }} />
          </Suspense>
        </div>
        {explain && <ExplainPanel canvas={canvas} onClose={() => setExplain(false)} />}
        {picking && <LibraryPicker onClose={() => setPicking(false)} onPick={async (paths) => {
          setPicking(false);
          try {
            const blobs = await Promise.all(paths.map((p) => fetch(assetUrl(p)).then((r) => { if (!r.ok) throw new Error(`couldn't open ${p}`); return r.blob(); })));
            await canvas.current?.addImages(blobs);
            toast(d, `Added ${blobs.length} picture${blobs.length > 1 ? "s" : ""} to the board`);
          } catch (e: any) { toast(d, e.message, true); }
        }} />}
      </div>
    </div>
  );
}

function ExplainPanel({ canvas, onClose }: { canvas: React.RefObject<CanvasHandle | null>; onClose: () => void }) {
  const { d } = useStore();
  const [text, setText] = useState("");
  const [style, setStyle] = useState("flow");
  const thinkers = useThinkers() ?? []; // the shared list every picker follows (HelperPick)
  const [via, setVia] = useState(() => { try { return localStorage.getItem("bwos.explain.via") ?? "codex"; } catch { return "codex"; } });
  const [busy, setBusy] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  useEffect(() => { try { localStorage.setItem("bwos.explain.via", via); } catch {} }, [via]);
  const helper = thinkers.find((t) => t.id === via);
  const [model, setModel] = useModel(via);

  const draw = async () => {
    setBusy(`Asking ${helper?.name ?? via}…`);
    try {
      let r = await post<{ title: string; summary: string[]; mermaid: string; via: string; model: string }>("/os/api/boards/explain", { text, via, model, style });
      setBusy("Drawing…");
      try { await canvas.current!.insertDiagram(r.mermaid, r.title, r.summary); }
      catch (err: any) {
        // the diagram didn't parse: send the error back once and let it fix its own Mermaid
        setBusy(`Fixing the diagram with ${helper?.name ?? via}…`);
        r = await post("/os/api/boards/explain", { text, via, model, style, previous: r.mermaid, error: String(err?.message ?? err) });
        await canvas.current!.insertDiagram(r.mermaid, r.title, r.summary);
      }
      setLast(`“${r.title}” is on the board. Drag it anywhere, double-click to edit.`);
    } catch (e: any) { toast(d, e.message, true); } finally { setBusy(null); }
  };

  return (
    <aside className="explain">
      <Sec label="Explain Visually" right={<IconButton label="Close" icon={<X size={14} />} onClick={onClose} />} />
      <textarea className="textarea" rows={10} aria-label="Text to explain" placeholder="Paste a wall of text and get it back as a diagram you can edit" value={text} onChange={(e) => setText(e.target.value)} />
      <Button kind="ghost" size="sm" onClick={() => { const t = canvas.current?.selectedText(); if (t) setText(t); else toast(d, "Select a text box on the board first"); }}>Use the text picked on the board</Button>
      <Field label="Shape">
        <select className="select" value={style} onChange={(e) => setStyle(e.target.value)}>
          <option value="flow">How it connects</option><option value="steps">Step by step</option><option value="parts">Parts of a whole</option><option value="sequence">Who talks to whom</option>
        </select></Field>
      <Field label="Who explains it">
        <HelperPick className="select" via={via} onVia={setVia} model={model} onModel={setModel} title="Who draws it" /></Field>
      <Button kind="primary" disabled={!text.trim() || !!busy} icon={busy ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} onClick={draw}>{busy ?? "Draw it"}</Button>
      {last && <div className="field-hint" role="status">{last}</div>}
      <div className="field-hint">Only the text above is sent{helper?.id && helper.id !== "codex" && helper.id !== "claude" ? `, to ${helper.name}, who also uses its own memory` : ""}.</div>
    </aside>
  );
}

// Selected pictures → new files in a Library folder (the board keeps its own copy; nothing is overwritten)
function SaveToLibrary({ board, canvas, onClose }: { board: string; canvas: React.RefObject<CanvasHandle | null>; onClose: () => void }) {
  const { d } = useStore();
  const [folders, setFolders] = useState<string[]>([]);
  const [folder, setFolder] = useState(() => { try { return localStorage.getItem("bwos.board.saveTo") ?? OWNER_INBOX; } catch { return OWNER_INBOX; } });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    api<{ library: Folder }>("/os/api/library/tree").then((t) => { const o: string[] = []; const walk = (f: Folder) => { if (f.path) o.push(f.path); f.children.forEach(walk); }; walk(t.library); setFolders(o); }).catch(() => {});
  }, []);
  const go = async () => {
    setBusy(true); setErr("");
    try {
      const imgs = await canvas.current?.selectedImages() ?? [];
      if (!imgs.length) throw new Error("select one or more pictures on the board first");
      const stamp = new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local day
      const base = board.replace(/[^\w .-]+/g, "").trim().slice(0, 40) || "board";
      const files = imgs.map((x, i) => new File([x.blob], `${stamp} ${base}${imgs.length > 1 ? ` ${i + 1}` : ""}.${x.ext}`, { type: x.blob.type }));
      const saved = await uploadTo(folder, files);
      try { localStorage.setItem("bwos.board.saveTo", folder); } catch {}
      toast(d, `Saved ${saved.length === 1 ? "the picture" : `${saved.length} pictures`} to ${folder}`);
      onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Dialog title="Save to the Library" busy={busy} onClose={onClose} footer={<>
      <Button disabled={busy} onClick={onClose}>Cancel</Button>
      <Button kind="primary" disabled={busy} icon={busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />} onClick={go}>Save</Button></>}>
      <Field label="Folder"><select className="select" value={folder} onChange={(e) => setFolder(e.target.value)}>
        {!folders.includes(folder) && <option value={folder}>{folder}</option>}
        {folders.map((f) => <option key={f} value={f}>{f}</option>)}
      </select></Field>
      <FormError>{err}</FormError>
    </Dialog>
  );
}

// Pick pictures from the Library to put on the board (several at once)
function LibraryPicker({ onClose, onPick }: { onClose: () => void; onPick: (paths: string[]) => void }) {
  const images = useAssets("", { recursive: true, type: "image", limit: 400 });
  const [q, setQ] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const shown = images.filter((a) => !q || a.path.toLowerCase().includes(q.toLowerCase()));
  const toggle = (p: string) => setChosen((c) => (c.includes(p) ? c.filter((x) => x !== p) : [...c, p]));
  return (
    <Dialog title="Add Pictures From the Library" size="wide" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!chosen.length} icon={<Check size={12} />} onClick={() => onPick(chosen)}>Add {chosen.length || ""}</Button></>}>
        <div className="board-pick-bar">
          <label className="search-field"><Search size={13} /><input className="input" type="search" aria-label="Filter pictures" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by folder or name" /></label>
        </div>
        <div className="tools-pick">
          {shown.map((a) => (
            <button key={a.path} type="button" className={chosen.includes(a.path) ? "on" : ""} aria-pressed={chosen.includes(a.path)} aria-label={a.name} title={a.path} onClick={() => toggle(a.path)} onDoubleClick={() => onPick([a.path])}>
              <img src={thumbUrl(a.path, 200)} alt={a.name} loading="lazy" />
            </button>
          ))}
          {!shown.length && <div className="tools-pick-empty"><EmptyLine>{images.length ? "Nothing matches." : "No pictures in the Library yet."}</EmptyLine></div>}
        </div>
    </Dialog>
  );
}
