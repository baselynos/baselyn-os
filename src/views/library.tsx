import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronRight, FolderPlus, Image as ImageIcon, Inbox, ListFilter, MoreHorizontal, RefreshCw, Search, Upload, X, Folder as FolderIcon, Eye } from "lucide-react";
import { isPhone } from "../lib/viewport";
import { useStore, toast } from "../lib/store";
import { useData } from "../lib/data";
import { useAssetListing } from "../lib/assets";
import { api, assetDownloadUrl, assetUrl, post, put, thumbUrl, type Asset, type Folder } from "../lib/api";
import { ask, last } from "../lib/answers";
import { ago, bytes, cap } from "../lib/format";
import { DEMO_BLOCKED, isDemo } from "../lib/demo-mode";
import { Button, copyText, Empty, FoldButton, IconButton, Loading, Menu, ToolHead } from "../components/ui";
import { openMenuFrom, type MenuItem } from "../components/ContextMenu";
import { promptBox } from "../components/Dialog";
import { MediaViewer, type MediaItem } from "../components/MediaViewer";
import { LogoMark } from "../components/Logo";
import { hiddenInGrid, TileLine, YouTubeDetails } from "./content/youtube";
import { fmtDuration } from "./content/linkcard";
import { SideSection, SideTop } from "../components/SideSection";
import { assetsPath, folderLabel, ProjectDot, useProjects, useSaveFolders, useScope } from "../lib/projects";
import { BRAND, has, stock } from "../lib/instance";
import { FilePreview } from "../preview/lazy";
import { libLoc, officeKind, officeOn } from "../lib/office";
import { openOffice } from "../office/open";
import "./library.css";



type ProjectArea = Folder & { project: { id: string; kind: string; color: string; status: string; setUp: boolean } };
function useTree() {
  const { libraryRev } = useData();
  const [tree, setTree] = useState<{ library: Folder; sources: Folder[]; projects?: ProjectArea[]; projectsOffline?: string[] } | null>(() => last("/os/api/library/tree"));
  useEffect(() => { ask<any>("/os/api/library/tree").then(setTree).catch(() => {}); }, [libraryRev]);
  return tree;
}

async function uploadFiles(folder: string, files: FileList | File[], d: any, bump: () => void) {
  const list = [...files];
  if (!list.length) return;
  if (isDemo()) return toast(d, DEMO_BLOCKED);
  toast(d, `Uploading ${list.length} file${list.length > 1 ? "s" : ""} to ${folder || "Library"}…`);
  let ok = 0;
  for (const f of list) {
    try {
      await api(`/os/api/library/upload?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      ok++;
    } catch (e: any) {
      toast(d, `${f.name}: ${e.message}`, true);
    }
  }
  bump();
  if (ok) toast(d, `Added ${ok} file${ok > 1 ? "s" : ""} to ${folder || "Library"}`);
}

async function moveAsset(from: string, to: string, d: any, bump: () => void) {
  try {
    await post("/os/api/library/move", { from, to });
    bump();
    toast(d, from.startsWith("@") ? `Copied into ${to}` : `Moved to ${to}`);
  } catch (e: any) { toast(d, e.message, true); }
}

// ── Side: folder tree with drop targets ─────────────────
function pickFolder(d: ReturnType<typeof useStore>["d"], folder: string, openLibrary = false) {
  d({ type: "libraryFolder", folder });
  if (openLibrary) d({ type: "view", view: "library" });
  if (isPhone()) d({ type: "side", open: false }); // also when the folder is already selected
}

function FolderRow({ f, depth, open, toggle, lead, label, dim }: { f: Folder; depth: number; open: Set<string>; toggle: (p: string) => void; lead?: ReactNode; label?: string; dim?: boolean }) {
  const { s, d } = useStore();
  const { bumpLibrary } = useData();
  const [over, setOver] = useState(false);
  const isOpen = open.has(f.path);
  const Icon = f.path === "Inbox" || f.path.startsWith("Inbox/") ? Inbox : FolderIcon;
  return (
    <>
      <button
        className={`row lib-row ${s.libraryFolder === f.path ? "selected" : ""} ${over ? "drop-target" : ""} ${dim ? "dim-row" : ""}`}
        style={{ "--depth": depth } as CSSProperties}
        onClick={() => { pickFolder(d, f.path, true); if (f.children.length && !isOpen) toggle(f.path); }}
        onDragOver={(e) => { if (!f.readOnly) { e.preventDefault(); setOver(true); } }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault(); setOver(false);
          const asset = e.dataTransfer.getData("text/asset");
          if (asset) moveAsset(asset, f.path, d, bumpLibrary);
          else if (e.dataTransfer.files.length) uploadFiles(f.path, e.dataTransfer.files, d, bumpLibrary);
        }}
      >
        <span className="files-caret" onClick={(e) => { e.stopPropagation(); toggle(f.path); }}>
          {f.children.length > 0 && <ChevronRight size={12} className={`caret ${isOpen ? "open" : ""}`} />}
        </span>
        {lead ?? <Icon size={13} strokeWidth={2} />}
        <span className="ellipsis">{label ?? f.name}</span>
        <span className="count">{f.count || ""}</span>
      </button>
      {isOpen && f.children.map((c) => <FolderRow key={c.path} f={c} depth={depth + 1} open={open} toggle={toggle} />)}
    </>
  );
}

export function LibrarySide() {
  const { s, d } = useStore();
  const { bumpLibrary } = useData();
  const tree = useTree();
  const scope = useScope();
  const { byId } = useProjects();
  const [open, setOpen] = useState<Set<string>>(new Set(["Inbox"]));
  const toggle = (p: string) => setOpen((o) => { const n = new Set(o); n.has(p) ? n.delete(p) : n.add(p); return n; });
  const hidden = new Set(s.libraryHide);
  const newFolder = async () => {
    const name = await promptBox({ title: "New Folder", body: scope ? `In ${scope.name}'s assets.` : stock("A project folder, for example OP-02 Command Center Tour.", undefined), label: "Folder name", yes: "Make folder" });
    if (!name) return;
    const inScope = scope && (s.libraryFolder === assetsPath(scope.id) || s.libraryFolder.startsWith(`${assetsPath(scope.id)}/`));
    const parent = scope ? (inScope ? s.libraryFolder : assetsPath(scope.id)) : s.libraryFolder.startsWith("@") || s.libraryFolder === "~" ? "" : s.libraryFolder === "Inbox" || s.libraryFolder.startsWith("Inbox/") ? "" : s.libraryFolder;
    try {
      const r = await post<{ path: string }>("/os/api/library/folder", { parent, name });
      bumpLibrary();
      pickFolder(d, r.path);
    } catch (e: any) { toast(d, e.message, true); }
  };
  if (!tree) return <div className="row dim">Loading…</div>;
  const lib = tree.library;
  // the project areas (each project's Assets/), with the colour and status the Projects list knows
  const areas = (tree.projects ?? []).filter((a) => byId(a.project.id) && a.project.status !== "done");
  if (scope) {
    const area = areas.find((a) => a.path === assetsPath(scope.id));
    const top = assetsPath(scope.id);
    return (
      <>
        <SideTop help={scope.demo ? "Sample project: nothing stored." : `Only ${scope.name}'s assets. Drop files onto a folder. Pick ${BRAND} in the title bar to see the whole library.`}>
          <IconButton label="Refresh" icon={<RefreshCw size={13} />} onClick={bumpLibrary} />
          {!scope.demo && <IconButton label="New folder" icon={<FolderPlus size={14} />} onClick={() => void newFolder()} />}
        </SideTop>
        <button className={`row ${s.libraryFolder === top || !s.libraryFolder.startsWith(top) ? "selected" : ""}`} onClick={() => pickFolder(d, top)}>
          <span className="files-caret" /><ProjectDot color={scope.color} /> <span className="ellipsis">All {scope.name} assets</span><span className="count">{area?.count || ""}</span>
        </button>
        {area?.children.map((f) => <FolderRow key={f.path} f={f} depth={0} open={open} toggle={toggle} />)}
      </>
    );
  }
  const shownCount = areas.filter((a) => !hidden.has(a.project.id)).reduce((n, a) => n + a.count, 0);
  const tick = (id: string) => d({ type: "libraryHide", ids: hidden.has(id) ? s.libraryHide.filter((x) => x !== id) : [...s.libraryHide, id] });
  return (
    <>
      <SideTop help="Drop files onto any folder, or drag a tile from one to another. What agents make, and photos you send them, land in their inbox on their own.">
        <IconButton label="Refresh" icon={<RefreshCw size={13} />} onClick={bumpLibrary} />
        <IconButton label="New project folder" icon={<FolderPlus size={14} />} onClick={() => void newFolder()} />
      </SideTop>
      <button className={`row ${s.libraryFolder === "" ? "selected" : ""}`} onClick={() => pickFolder(d, "")}>
        <span className="files-caret" /><ImageIcon size={13} /> <span>All assets</span><span className="count">{lib.count || ""}</span>
      </button>
      {lib.children.map((f) => <FolderRow key={f.path} f={f} depth={0} open={open} toggle={toggle} />)}
      {areas.length > 0 && (
        <SideSection id="library.projects" label="Projects">
          <button className={`row ${s.libraryFolder === "~" ? "selected" : ""}`} onClick={() => pickFolder(d, "~")} title="Every ticked project's assets">
            <span className="files-caret" /><ImageIcon size={13} /> <span>All project assets</span><span className="count">{shownCount || ""}</span>
          </button>
          {areas.map((a) => {
            const off = hidden.has(a.project.id);
            return (
              <FolderRow key={a.path} f={a} depth={0} open={open} toggle={toggle} dim={off}
                lead={<span role="checkbox" aria-checked={!off} aria-label={`Show ${a.name}'s assets in All assets`} title={off ? "Not in All assets. Tick to show it there." : "In All assets. Untick to hide it there."}
                  className={`lib-tick ${off ? "" : "on"}`} style={{ ["--pj" as any]: a.project.color }} onClick={(e) => { e.stopPropagation(); tick(a.project.id); }} />} />
            );
          })}
          {(tree.projectsOffline ?? []).length > 0 && <div className="row dim">{tree.projectsOffline!.join(", ")} offline</div>}
        </SideSection>
      )}
      {tree.sources.length > 0 && <div className="side-section"><span className="label">Watched</span></div>}
      {tree.sources.map((f) => (
        <button key={f.path} className={`row ${s.libraryFolder === f.path ? "selected" : ""}`} onClick={() => pickFolder(d, f.path)} title="Shown from where it is. Drag one onto a folder to copy it in.">
          <span className="files-caret" /><Eye size={13} /> <span className="ellipsis">{f.name}</span><span className="count">{f.count || ""}</span>
        </button>
      ))}
    </>
  );
}

// ── Main: grid ─────────────────────────────────────────
// Who an asset is from: "You → Mira" for a photo the owner sent an agent, else the agent that made it (or you).
const madeBy = (a: Asset) => (a.meta?.origin === "sent" ? `You → ${cap(a.meta.to ?? "agent")}` : a.agent && a.agent !== "bruce" ? cap(a.agent) : "You");

export function AssetTile({ a, onOpen, selected }: { a: Asset; onOpen: () => void; selected?: boolean }) {
  const [broken, setBroken] = useState(false);
  return (
    <button className={`tile ${selected ? "selected" : ""}`} onClick={onOpen} draggable onDragStart={(e) => { e.dataTransfer.setData("text/asset", a.path); e.dataTransfer.effectAllowed = "copyMove"; }} title={a.name}>
      {(a.type === "image" || a.type === "video") && !broken ? (
        <img src={thumbUrl(a.path)} alt="" loading="lazy" onError={() => setBroken(true)} />
      ) : (
        <div className="file-tile"><LogoMark /><span className="mono ellipsis file-tile-name">{a.name}</span></div>
      )}
      {a.type !== "image" && <span className="chip solid kind">{a.meta?.youtube ? "YouTube" : KIND[a.type] ?? "File"}</span>}
      {a.meta?.youtube?.duration ? <span className="lc-dur">{fmtDuration(a.meta.youtube.duration)}</span> : null}
      <div className="overlay">
        <div className="ellipsis">{a.meta?.youtube?.title ?? a.meta?.prompt ?? a.meta?.note ?? a.meta?.caption ?? a.name}</div>
        {a.meta?.youtube ? <TileLine a={a} /> : <div className="tile-by">{madeBy(a)} · {ago(a.mtime)}</div>}
      </div>
    </button>
  );
}

const KIND: Record<string, string> = { image: "Picture", video: "Video", audio: "Audio", doc: "Document", file: "File" };
const TYPES = { all: "Everything", image: "Pictures", video: "Videos", audio: "Audio", doc: "Documents", file: "Other files" };

export function LibraryMain() {
  const { s, d } = useStore();
  const { bumpLibrary } = useData();
  const scope = useScope();
  const { projects } = useProjects();
  const [type, setType] = useState<keyof typeof TYPES>("all");
  const [q, setQ] = useState("");
  const [dragging, setDragging] = useState(false);
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [tag, setTag] = useState<string | null>(null); // a tag picked in the bar: only the files that have it
  // scoped: only that project's Assets; unscoped, All assets is the library plus every project left ticked
  const top = scope ? assetsPath(scope.id) : "";
  const folder = scope ? (s.libraryFolder === top || s.libraryFolder.startsWith(`${top}/`) ? s.libraryFolder : top) : s.libraryFolder;
  const ticked = useMemo(() => projects.filter((p) => !p.demo && p.status !== "done" && !s.libraryHide.includes(p.id)).map((p) => p.id), [projects, s.libraryHide]);
  const listing = useAssetListing(folder, { recursive: true, type, ...(!scope && (folder === "" || folder === "~") ? { projects: ticked } : {}) });
  const { items } = listing;
  useEffect(() => setTag(null), [folder]);
  // the tags on what's here, most used first: the bar above the grid
  const tagsHere = useMemo(() => {
    const n = new Map<string, { tag: string; count: number }>();
    for (const a of items) for (const t of [...(a.meta?.tags ?? []), ...(a.auto ?? [])]) { const k = t.toLowerCase(); const e = n.get(k); if (e) e.count++; else n.set(k, { tag: t, count: 1 }); }
    return [...n.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }, [items]);
  const shown = useMemo(() => {
    const t = q.toLowerCase();
    const y = (a: Asset) => (a.meta?.youtube ? `${a.meta.youtube.title} ${a.meta.youtube.channel} ${a.meta.youtube.tags?.topics.join(" ") ?? ""}` : "");
    const list = (type === "all" ? items.filter((a) => !hiddenInGrid(a)) : items) // a YouTube download is one tile: its video
      .filter((a) => !tag || [...(a.meta?.tags ?? []), ...(a.auto ?? [])].some((x) => x.toLowerCase() === tag.toLowerCase()));
    return t ? list.filter((a) => `${a.name} ${a.meta?.prompt ?? ""} ${a.meta?.caption ?? ""} ${a.meta?.note ?? ""} ${(a.meta?.tags ?? []).join(" ")} ${(a.auto ?? []).join(" ")} ${madeBy(a)} ${y(a)}`.toLowerCase().includes(t)) : list;
  }, [items, q, type, tag]);
  const readOnly = folder.startsWith("@") || folder === "~"; // a watched source, or the all-projects view (no single folder to drop into)
  const pname = folder.startsWith("~") && folder !== "~" ? folderLabel(folder, projects) : "";
  const sameTag = (x: string) => tag?.toLowerCase() === x.toLowerCase();
  const name = folder === "" ? "All Assets" : folder === "~" ? "All Project Assets" : folder.startsWith("@") ? "Watched Folder" : pname ? (folder.includes("/") ? folder.split("/").pop() : pname.replace(/ \/ Assets$/, "")) : folder.split("/").pop();

  return (
    <div className="studio lib-main"
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files") && !readOnly) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) uploadFiles(folder || "Inbox", e.dataTransfer.files, d, bumpLibrary); }}>
      <ToolHead className="lib-top" title={<>{name}{listing.loaded && shown.length > 0 && <span className="help">{shown.length} item{shown.length === 1 ? "" : "s"}, {bytes(shown.reduce((n, a) => n + a.size, 0))}.{folder === "~" ? ` From the ${ticked.length} ${ticked.length === 1 ? "project" : "projects"} ticked beside this.` : folder.startsWith("@") ? " These stay where they are. Drag one onto a folder to copy it in." : ""}</span>}</>}>
        <div className="lib-find">
          <label className="search-field lib-search">
            <Search size={14} aria-hidden />
            <input className="input" type="search" aria-label="Search the Library" placeholder="Search" title="Names, tags, prompts and what's in a picture" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          {/* one filter: the kind of file, then the tags on what's here, most used first */}
          <Menu label="Filter" icon={<ListFilter size={14} />} align="end" pressed={type !== "all" || !!tag}
            text={[type !== "all" && TYPES[type], tag].filter(Boolean).join(", ") || "Filter"}
            items={[
              ...(Object.keys(TYPES) as (keyof typeof TYPES)[]).map((k): MenuItem => ({ label: TYPES[k], on: type === k, onClick: () => setType(k) })),
              ...(tagsHere.length ? ["sep" as const, ...tagsHere.slice(0, 24).map((x): MenuItem => ({ label: x.tag, hint: String(x.count), on: sameTag(x.tag), onClick: () => setTag(sameTag(x.tag) ? null : x.tag) }))] : []),
            ]} />
        </div>
        {!readOnly && (
          <label className="btn">
            <Upload size={13} /> Add files
            <input type="file" multiple hidden onChange={(e) => e.target.files && uploadFiles(folder || "Inbox", e.target.files, d, bumpLibrary)} />
          </label>
        )}
      </ToolHead>
      {listing.error && <div className="banner" role="alert">{listing.loaded ? "Couldn't refresh the Library, so this is the last list it had." : "Couldn't open the Library."}
        <Button size="sm" onClick={listing.retry}>Try again</Button>
      </div>}
      <div className="studio-grid">
        {shown.length ? (
          <div className="masonry">{shown.map((a, i) => <AssetTile key={a.path} a={a} onOpen={() => setOpenIdx(i)} />)}</div>
        ) : listing.loading ? <Loading label="Opening the Library…" /> : !listing.error ? (
          items.length ? <Empty title="No matches" action={<Button onClick={() => { setQ(""); setType("all"); setTag(null); }}>Show everything</Button>} />
          : <Empty title="Nothing here yet">
            {folder === "~" ? "No project has assets, or every project is unticked in the side panel." : readOnly ? "Nothing in this folder." : scope?.demo ? "Sample project: its assets aren't shown in demo mode." : has("studio") ? "Drop files here, or make pictures in Studio." : "Drop files here."}
          </Empty>
        ) : null}
      </div>
      {dragging && <div className="drop-overlay"><div className="display lib-drop-words">Drop to add to {folder || "Inbox"}</div></div>}
      {openIdx !== null && shown[openIdx] && (
        <Lightbox items={shown} index={openIdx} onIndex={setOpenIdx} onClose={() => setOpenIdx(null)} />
      )}
    </div>
  );
}

// ── Tags on a file (server/library.ts): add with Enter or a comma, × takes one off ──
function TagEditor({ a }: { a: Asset }) {
  const { d } = useStore();
  const { bumpLibrary } = useData();
  const [draft, setDraft] = useState("");
  const [tags, setTags] = useState<string[]>(a.meta?.tags ?? []);
  useEffect(() => setTags(a.meta?.tags ?? []), [a.path, a.meta?.tags?.join("\u0000")]);
  const save = async (next: string[]) => {
    const was = tags;
    setTags(next);
    try { const r = await post<{ tags: string[] }>("/os/api/library/tags", { path: a.path, tags: next }); setTags(r.tags); bumpLibrary(); }
    catch (e: any) { setTags(was); toast(d, e.message, true); }
  };
  const add = () => { const more = draft.split(",").map((x) => x.trim()).filter(Boolean); setDraft(""); if (more.length) void save([...tags, ...more]); };
  return (
    <div>
      <div className="lib-tags" role="group" aria-label="Tags">
        {(a.auto ?? []).filter((t) => !tags.some((x) => x.toLowerCase() === t.toLowerCase())).map((t) => (
          <span key={`auto-${t}`} className="chip quiet lib-tag" title="From where it lives: its project and space. Moves with the project.">{t}</span>
        ))}
        {tags.map((t) => (
          <span key={t} className="chip lib-tag">{t}<button type="button" aria-label={`Remove the tag ${t}`} title="Take this tag off" onClick={() => void save(tags.filter((x) => x !== t))}><X size={10} /></button></span>
        ))}
        <input className="input lib-tag-in" value={draft} placeholder="Add a tag" aria-label="Add a tag"
          onChange={(e) => setDraft(e.target.value)} onBlur={add}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } if (e.key === "Backspace" && !draft && tags.length) void save(tags.slice(0, -1)); e.stopPropagation(); }} />
      </div>
    </div>
  );
}

/** Words that came with a file (a prompt, a note, a caption, lyrics): their name, then the words. */
const Said = ({ label, children }: { label: string; children: string }) => <div className="lb-said"><b>{label}</b><p>{children}</p></div>;

// ── Lightbox (shared with Studio) ──────────────────────
export function Lightbox({ items, index, onIndex, onClose }: { items: Asset[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const { d } = useStore();
  const { projects, reloadProjects, bumpLibrary, config } = useData();
  const a = items[index];
  const folders = useSaveFolders();
  const { projects: bw } = useProjects();
  const [details, setDetails] = useState(false); // phones: a document's preview takes the whole screen; this shows the side list over it
  const previewed = !!a && (a.type === "doc" || a.type === "file");
  const [facts, setFacts] = useState(false); // the Details fold
  const more = useRef<HTMLButtonElement>(null);

  if (!a) return null;

  const act = async (fn: () => Promise<any>, msg: string) => { try { await fn(); toast(d, msg); } catch (e: any) { toast(d, e.message, true); } };
  // links the file to the video project (one file, many uses — nothing is copied)
  const attach = async (pid: string) => {
    const p = projects.find((x) => x.id === pid);
    if (!p) return;
    await act(() => post(`/os/api/content/${p.id}/assets/library`, { path: a.path }), `Linked to ${p.code}`);
    reloadProjects();
  };

  const go = (run: () => void) => () => { run(); onClose(); };
  const canEdit = officeOn() && !!officeKind(a.name) && !isDemo();
  const inOffice = go(() => openOffice(d, libLoc(a.path), a.name));
  const copy = (text: string, msg: string) => () => { void act(async () => { if (!(await copyText(text))) throw new Error("Couldn't copy it. Try again."); }, msg); };
  // a list of its own, from the same button: the folders, the video projects
  const pick = (title: string, list: MenuItem[]) => () => { if (more.current) openMenuFrom(more.current, list, title, "end"); };
  const videos = projects.filter((p) => p.status !== "published");
  const menu: MenuItem[] = [
    ...(a.type === "image" && has("studio") ? [{ label: "Remix in Studio", onClick: go(() => { d({ type: "studioDraft", draft: { prompt: a.meta?.prompt ?? "", preset: a.meta?.preset ?? "none", aspect: a.meta?.aspect ?? "1:1", refs: [a.path] } }); d({ type: "view", view: "studio" }); }) }] : []),
    ...(a.type === "image" && has("imageTools") ? [{ label: "Image Tools", note: "Resize, shrink, cut out the background, vectorize", onClick: go(() => d({ type: "studioTools", mode: "tools", src: a.path })) }] : []),
    ...(canEdit && a.type === "image" && has("studio") ? [{ label: "Edit in Office", onClick: inOffice }] : []),
    ...(a.meta?.song && has("songs") ? [{ label: "Open Songs", onClick: go(() => d({ type: "studioTools", mode: "songs" })) }] : []),
    ...(a.meta?.video && has("video") ? [{ label: "Open Video", onClick: go(() => d({ type: "studioTools", mode: "video" })) }] : []),
    ...(a.meta?.engine && a.meta.jobId && !a.meta.video && has("motion") ? [{ label: "Open in Motion", note: "Every version, and Revise", onClick: go(() => d({ type: "studioMotion", id: a.meta!.jobId!.split("/")[0] })) }] : []),
    ...(has("content") && videos.length ? [{ label: "Link to a video project…", onClick: pick("Link to a Video Project", videos.map((p) => ({ label: p.title, hint: p.code, onClick: () => { void attach(p.id); } }))) }] : []),
    ...(folders.length ? [{ label: a.readOnly ? "Copy to…" : "Move to…", onClick: pick(a.readOnly ? "Copy To" : "Move To", folders.map((f) => ({ label: f.label, onClick: () => { void moveAsset(a.path, f.path, d, bumpLibrary).then(onClose); } }))) }] : []),
    "sep",
    ...(a.meta?.prompt ? [{ label: "Copy the prompt", onClick: copy(a.meta.prompt, "Prompt copied") }] : []),
    { label: "Copy where it is, for an agent", onClick: copy(a.abs, "Copied. Paste it to an agent.") },
    ...(config?.platform === "darwin" ? [{ label: "Show in Finder", onClick: () => { void act(() => post("/os/api/library/reveal", { path: a.path }), "Shown in Finder"); } }] : []),
    ...(!a.readOnly ? ["sep" as const, { label: "Archive", note: "Kept, but out of the Library", onClick: () => { void act(() => post("/os/api/library/archive", { path: a.path }), "Archived").then(() => { bumpLibrary(); onClose(); }); } }] : []),
  ];

  // the shared viewer (components/MediaViewer.tsx: Close top right, Escape, the dark area, a swipe down), with Library's
  // details beside it; a document shows in its preview instead of as a picture
  const media: MediaItem[] = items.map((x) => ({
    kind: x.type === "image" || x.type === "video" || x.type === "audio" ? x.type : "other",
    src: assetUrl(x.path), name: x.meta?.youtube?.title ?? x.name, poster: x.meta?.poster ? thumbUrl(x.meta.poster, 1200) : undefined,
  }));
  return (
    <MediaViewer items={media} index={index} onIndex={onIndex} onClose={onClose} className={details ? "pv-details" : undefined}
      stage={previewed ? <FilePreview key={a.path} source={{ kind: "library", path: a.path }} meta={{ name: a.name, size: a.size, mtime: a.mtime, abs: a.abs }} keys={false} onClose={onClose} onOffice={onClose}
        extra={<Button size="sm" className="pv-phone-only" onClick={() => setDetails(!details)}>{details ? "Hide details" : "Details"}</Button>} /> : undefined}>
        <div className="lb-count">{index + 1} of {items.length}</div>
        <div>
          <div role="heading" aria-level={2} className="lb-title">{a.meta?.youtube?.title ?? a.name}</div>
          <div className="lb-line">{[KIND[a.type] ?? "File", bytes(a.size), a.meta?.origin === "sent" ? madeBy(a) : `by ${madeBy(a)}`, ago(a.mtime)].join(" · ")}</div>
        </div>
        <div className="lb-acts">
          <a className="btn primary" href={assetDownloadUrl(a.path)} download={a.name} title="Save it to this computer or phone">Download</a>
          {a.type === "image" && has("studio")
            ? <Button title="Add it to the prompt box in Studio, keeping what's typed there" onClick={() => { d({ type: "studioRef", path: a.path }); onClose(); }}>Reference</Button>
            : canEdit && <Button title="Open it in its editor" onClick={inOffice}>Edit</Button>}
          <a className="btn" href={assetUrl(a.path)} target="_blank" rel="noreferrer">Open</a>
          <IconButton ref={more} label="More" aria-haspopup="menu" icon={<MoreHorizontal size={14} />} onClick={(e) => openMenuFrom(e.currentTarget, menu, undefined, "end")} />
        </div>
        <TagEditor a={a} />
        {a.meta?.youtube && <YouTubeDetails a={a} onClose={onClose} />}
        {a.meta?.note && <Said label="What you said with it">{a.meta.note}</Said>}
        {a.meta?.caption && <Said label={`What ${cap(a.meta.to ?? "the agent")} saw`}>{a.meta.caption}</Said>}
        {a.meta?.song?.style && a.meta.song.style !== a.meta.prompt && <Said label="Style it was made with">{a.meta.song.style}</Said>}
        {a.meta?.song?.lyrics && !a.meta.song.instrumental && <Said label="Lyrics">{a.meta.song.lyrics}</Said>}
        {a.meta?.prompt && <Said label={a.meta.song ? "What was asked for" : "Prompt"}>{a.meta.prompt}</Said>}
        <div>
          <FoldButton quiet open={facts} onToggle={setFacts} label="Details" />
          {facts && <dl className="kv lb-facts">
            <dt>Folder</dt><dd>{a.path.includes("/") ? folderLabel(a.path.slice(0, a.path.lastIndexOf("/")), bw) : a.path.startsWith("~") ? folderLabel(a.path.split("/")[0], bw) : "Library"}</dd>
            <dt>Added</dt><dd>{new Date(a.mtime).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</dd>
            {(a.meta?.via || a.meta?.model) && (<><dt>Made with</dt><dd>{[a.meta.via && cap(a.meta.via.replace("_", " ")), a.meta.model].filter(Boolean).join(" · ")}</dd></>)}
            {a.meta?.tool && (<><dt>Tool</dt><dd>{a.meta.tool === "google (antigravity)" ? "Google (Antigravity)" : a.meta.tool}</dd></>)}
            {a.meta?.preset && a.meta.preset !== "none" && (<><dt>Preset</dt><dd>{cap(a.meta.preset)}</dd></>)}
            {a.meta?.aspect && (<><dt>Shape</dt><dd>{a.meta.aspect}</dd></>)}
            {a.meta?.engine && (<><dt>Engine</dt><dd>{a.meta.engine === "hyperframes" ? "HyperFrames" : cap(a.meta.engine)}</dd></>)}
            {a.meta?.song && (<>
              {a.meta.song.of && a.meta.song.of > 1 && (<><dt>Take</dt><dd>{a.meta.song.take} of {a.meta.song.of}</dd></>)}
              {a.meta.song.seconds && (<><dt>Length</dt><dd>{Math.floor(a.meta.song.seconds / 60)}:{String(Math.round(a.meta.song.seconds % 60)).padStart(2, "0")}</dd></>)}
              {(a.meta.song.bpm || a.meta.song.key) && (<><dt>Tempo, key</dt><dd>{[a.meta.song.bpm && `${a.meta.song.bpm} BPM`, a.meta.song.key, a.meta.song.timeSignature && `${a.meta.song.timeSignature === "6" ? "6/8" : `${a.meta.song.timeSignature}/4`}`].filter(Boolean).join(" · ")}</dd></>)}
              {a.meta.song.seed && (<><dt>Seed</dt><dd>{a.meta.song.seed}</dd></>)}
            </>)}
            <dt>On disk</dt><dd><span className="code">{a.abs}</span></dd>
          </dl>}
        </div>
    </MediaViewer>
  );
}
