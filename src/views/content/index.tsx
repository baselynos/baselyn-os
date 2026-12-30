// Content — the video-production workspace. Opens on "Today": what needs the owner, what changed, what's moving.
// Projects open in their own tabs (project.tsx). Instagram, X and Jade's Digest join the side panel when they work.
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArchiveRestore, ArrowRight, AtSign, Camera, CalendarClock, HardDrive, Inbox, Lightbulb, Plus, Search, Clapperboard, Newspaper, PenTool } from "lucide-react";
import { api, contentFileUrl, patch, put, projectTab, type Activity, type CAsset, type Project } from "../../lib/api";
import { toast, useStore, type ContentMode } from "../../lib/store";
import { useData } from "../../lib/data";
import { ago, cap } from "../../lib/format";
import { fmtBytes } from "../../lib/chunk-upload";
import { excerpt } from "../../lib/script-text";
import { Button, Empty, EmptyLine, Field, IconButton, Loading, Menu, PageHead, Sec, Seg } from "../../components/ui";
import type { MenuItem } from "../../components/ContextMenu";
import { NeedRow } from "../../components/NeedRow";
import { SideTop } from "../../components/SideSection";
import { usePrompt } from "../../components/Dialog";
import { MediaViewer, type MediaItem } from "../../components/MediaViewer";
import { DemoHidden } from "../../components/DemoHidden";
import { AssetThumb, FilterButton, LANES, laneOf, useStatusLabel, VideoThumb, who } from "./common";
export { ProjectTab } from "./project";
import { NewProjectDialog } from "./new-project";
import { IdeasView } from "./ideas";
import { DigestView } from "./digest";
import { BoardsView } from "./boards";
import { XView } from "./x";
import { InstagramView } from "./instagram";
import { stock } from "../../lib/instance";
import "./content.css";

// ── Side panel ─────────────────────────────────────────
export function ContentSide() {
  const { s, d } = useStore();
  const { projects } = useData();
  const activeId = s.tabs.find((t) => t.id === s.active)?.payload?.id;
  const needs = useMemo(() => needsYou(projects).length, [projects]);
  const label = useStatusLabel();
  const inFlight = moving(projects);
  const [xReview, setXReview] = useState(0);
  useEffect(() => {
    const load = () => api<{ counts: Record<string, number> }>("/os/api/content/x").then((r) => setXReview(r.counts.suggested ?? 0)).catch(() => {});
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 60_000);
    return () => clearInterval(t);
  }, [s.contentMode]);
  const item = (mode: ContentMode, name: string, Icon: typeof Inbox, count?: number | string, alert = false) => (
    <button className={`row ${s.contentMode === mode && s.active === "view:content" ? "selected" : ""}`} onClick={() => d({ type: "contentMode", mode })}>
      <Icon size={13} /> <span>{name}</span>{count !== undefined && <span className={`count ${alert ? "alert" : ""}`}>{count}</span>}
    </button>
  );
  return (
    <>
      <SideTop><IconButton label="New video project" onClick={() => { d({ type: "contentMode", mode: "youtube" }); setTimeout(() => window.dispatchEvent(new Event("bwos:new-project"))); }} icon={<Plus size={14} />} /></SideTop>
      {item("today", "Today", Inbox, needs || undefined, needs > 0)}
      {item("youtube", "YouTube", Clapperboard, projects.length || undefined)}
      {item("x", "X", AtSign, xReview || undefined, false)}
      {item("instagram", "Instagram", Camera)}
      {item("ideas", "Ideas & Sources", Lightbulb)}
      {item("digest", stock("Jade's Digest", "Daily Digest"), Newspaper)}
      {item("boards", "Boards", PenTool)}
      {item("assets", "Assets", Search)}
      {item("storage", "Storage", HardDrive)}
      {inFlight.length > 0 && <div className="side-section"><span className="label">In Production</span></div>}
      {inFlight.map((p) => (
        <button key={p.id} className={`row ${activeId === p.id ? "selected" : ""}`} onClick={() => d({ type: "open", tab: projectTab(p) })} title={p.blocker ? `Blocked: ${p.blocker}` : p.nextAction || p.title}>
          <span className="ellipsis">{p.title}</span>
          <span className={`count ${p.blocker ? "alert" : ""}`}>{p.blocker ? "Blocked" : label(p.status)}</span>
        </button>
      ))}
    </>
  );
}

export function ContentMain() {
  const { s } = useStore();
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const on = () => setCreating(true);
    window.addEventListener("bwos:new-project", on);
    return () => window.removeEventListener("bwos:new-project", on);
  }, []);
  const view = s.contentMode === "youtube" ? <YouTubeView onNew={() => setCreating(true)} />
    : s.contentMode === "x" ? <XView />
    : s.contentMode === "instagram" ? <InstagramView />
    : s.contentMode === "ideas" ? <IdeasView />
    : s.contentMode === "digest" ? <DigestView />
    : s.contentMode === "boards" ? <BoardsView />
    : s.contentMode === "assets" ? <AssetsView />
    : s.contentMode === "storage" ? (s.demo ? <DemoHidden what="Storage" why="it lists the real folders on the NAS" /> : <StorageView />)
    : <TodayView onNew={() => setCreating(true)} />;
  return <>{view}{creating && <NewProjectDialog onClose={() => setCreating(false)} />}</>;
}

// ── Today ──────────────────────────────────────────────
// one row a video: everything it's waiting on him for, in one line
type NeedYou = { p: Project; tone: "alert" | "signal"; state?: string; text: string };
const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
function needsYou(projects: Project[]): NeedYou[] {
  const out: NeedYou[] = [];
  for (const p of projects) {
    const c = p.counts, said: string[] = [];
    if (p.blocker) said.push(p.blocker);
    if (p.status === "review") said.push("Watch the cut and decide");
    if (p.status === "ready-to-publish") said.push("Ready to publish, your call");
    if (p.status === "published" && !p.fields.publishedUrl) said.push("Paste the published YouTube link");
    if (c?.drafts) said.push(`${n(c.drafts, "script draft")} to review`);
    if (c?.needsBruce) said.push(`${n(c.needsBruce, "need")} assigned to you`);
    if (c?.orphaned) said.push(`${n(c.orphaned, "note")} lost ${c.orphaned > 1 ? "their" : "its"} place in the script`);
    if (c?.uploads) said.push(`${n(c.uploads, "upload")} stopped part-way, drop the file again to finish`);
    if (said.length) out.push({ p, tone: p.blocker || c?.orphaned || c?.uploads ? "alert" : "signal", state: p.blocker ? "Blocked" : undefined, text: said.join(" · ") });
  }
  return out;
}

function useActivity() {
  const [items, setItems] = useState<Activity[] | null>(null);
  useEffect(() => {
    const load = () => api<Activity[]>("/os/api/content/activity?limit=60").then(setItems).catch(() => setItems([]));
    load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 15_000);
    return () => clearInterval(t);
  }, []);
  return items;
}
// (what the server wrote starts with the video's code: the row names the video itself)
const plain = (a: Activity, p?: Project | null) => cap(p && a.detail.startsWith(`${p.code}: `) ? a.detail.slice(p.code.length + 2) : a.detail);
const next = (p: Project) => [p.nextAction, p.waitingOn && `waiting on ${p.waitingOn}`].filter(Boolean).join(" · ");
const FEW = 8;

function TodayView({ onNew }: { onNew: () => void }) {
  const { d } = useStore();
  const { projects } = useData();
  const label = useStatusLabel();
  const activity = useActivity();
  const [all, setAll] = useState(false);
  const needs = needsYou(projects), going = moving(projects);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const open = (p: Project) => d({ type: "open", tab: projectTab(p) });
  return (
    <div className="page content-today">
      <PageHead title="Today" actions={<Button kind="primary" onClick={onNew} icon={<Plus size={13} />}>New video project</Button>} />
      <Sec label={needs.length ? `Needs You · ${needs.length}` : "Needs You"} help="Cuts to watch, script drafts, needs with your name on them, notes that lost their place and anything blocked." />
      <div className="needs">
        {needs.map((x) => <NeedRow key={x.p.id} tone={x.tone} title={x.p.title} meta={x.text} state={x.state} onClick={() => open(x.p)} />)}
        {!needs.length && <NeedRow tone="calm" title="Nothing is waiting on you." />}
      </div>
      <section className="side-twin">
        <Sec label="In Production" right={<Button kind="ghost" size="sm" onClick={() => d({ type: "contentMode", mode: "youtube" })}>All videos <ArrowRight size={12} /></Button>} />
        <div className="panel">
          {going.map((p) => (
            <button key={p.id} className="list-row moving-row" onClick={() => open(p)}>
              <span className="list-row-main"><span className="list-row-title">{p.title}</span>{next(p) && <span className="list-row-meta">{next(p)}</span>}</span>
              <span className={`need-state ${p.blocker ? "alert" : ""}`}>{p.blocker ? "Blocked" : label(p.status)}</span>
            </button>
          ))}
          {!going.length && <EmptyLine>No videos on the go.</EmptyLine>}
        </div>
      </section>
      {activity?.length !== 0 && <>
        <Sec label="What Changed" right={activity && activity.length > FEW ? <Button kind="ghost" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</Button> : undefined} />
        <div className="panel feed-list">
          {!activity && <EmptyLine>Loading…</EmptyLine>}
          {activity?.slice(0, all ? undefined : FEW).map((a) => {
            const p = a.projectId ? byId.get(a.projectId) : null;
            const row = <>
              <span className="list-row-main"><span className="list-row-title">{plain(a, p)}</span><span className="list-row-meta">{[who(a.actor), p?.title].filter(Boolean).join(" · ")}</span></span>
              <span className="need-state">{ago(a.at)}</span>
            </>;
            return p ? <button key={a.id} className="list-row" onClick={() => open(p)}>{row}</button> : <div key={a.id} className="list-row">{row}</div>;
          })}
        </div>
      </>}
    </div>
  );
}

const STATUS_ORDER = ["idea", "research", "script", "ready-to-record", "media-ingest", "rough-cut", "review", "ready-to-publish", "published"];
const order = (s: string) => STATUS_ORDER.indexOf(s);
const moving = (projects: Project[]) => projects.filter((p) => p.status !== "published").sort((a, b) => order(b.status) - order(a.status));

// ── YouTube: every video, grouped by lane ──────────────
function YouTubeView({ onNew }: { onNew: () => void }) {
  const { d } = useStore();
  const { projects, reloadProjects } = useData();
  const label = useStatusLabel();
  const yt = projects.filter((p) => p.platform === "youtube");
  const [archived, setArchived] = useState<Project[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  useEffect(() => { api<Project[]>("/os/api/content/archived").then((xs) => setArchived(xs.filter((p) => p.platform === "youtube"))).catch(() => {}); }, [projects]);
  const restore = async (p: Project) => {
    try { await put(`/os/api/content/${p.id}`, { archived: false }); toast(d, `Restored “${p.title}”`); reloadProjects(); } catch (e: any) { toast(d, e.message, true); }
  };
  // what the row doesn't say: open notes, needs and when it last changed
  const more = (p: Project) => [p.counts?.needsOpen && n(p.counts.needsOpen, "open need"), p.counts?.openComments && n(p.counts.openComments, "open note"), !p.folder && "no folder yet", `edited ${ago(p.updatedAt)}`].filter(Boolean).join(" · ");
  return (
    <div className="page">
      <PageHead title="YouTube"
        help="A video moves from idea to script, recording, rough cut, review and published. Any step can move back."
        actions={<Button kind="primary" onClick={onNew} icon={<Plus size={13} />}>New video project</Button>} />
      {LANES.map((l) => {
        const list = yt.filter((p) => laneOf(p.status) === l.id).sort((a, b) => order(b.status) - order(a.status));
        if (!list.length) return null;
        return (
          <section key={l.id}>
            <Sec label={`${l.label} · ${list.length}`} />
            <div className="panel">
              {list.map((p) => (
                <button key={p.id} className="list-row vid-row" title={cap(more(p))} onClick={() => d({ type: "open", tab: projectTab(p) })}>
                  <VideoThumb p={p} />
                  <span className="list-row-main"><span className="list-row-title">{p.title}</span>{(p.blocker || next(p)) && <span className="list-row-meta">{p.blocker || next(p)}</span>}</span>
                  {(p.blocker || l.id !== "published") && <span className={`need-state ${p.blocker ? "alert" : ""}`}>{p.blocker ? "Blocked" : label(p.status)}</span>}
                </button>
              ))}
            </div>
          </section>
        );
      })}
      {!yt.length && <Empty title="No videos yet">Start one: a working title is enough.</Empty>}
      {archived.length > 0 && <>
        <Sec label={`Archived · ${archived.length}`} open={showArchived} onToggle={setShowArchived} />
        {showArchived && <div className="panel">
          {archived.map((p) => (
            <div key={p.id} className="list-row vid-row">
              <VideoThumb p={p} />
              <button type="button" className="list-row-main" onClick={() => d({ type: "open", tab: projectTab(p) })}><span className="list-row-title">{p.title}</span><span className="list-row-meta">Archived {ago(p.archivedAt!)}</span></button>
              <Button kind="ghost" size="sm" onClick={() => restore(p)} icon={<ArchiveRestore size={12} />}>Restore</Button>
            </div>
          ))}
        </div>}
      </>}
    </div>
  );
}

// ── Assets: search by where they're used ───────────────
type Found = CAsset & { uses: { projectId: string; code: string; title: string; commentId?: string; quote?: string; body?: string; need?: string }[] };
function AssetsView() {
  const { d } = useStore();
  const { projects } = useData();
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("all");
  const [project, setProject] = useState("");
  const [items, setItems] = useState<Found[] | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const ask = usePrompt();
  useEffect(() => {
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ q, kind, ...(project ? { project } : {}) });
      api<Found[]>(`/os/api/content/assets?${qs}`).then(setItems).catch((e) => toast(d, e.message, true));
    }, 200);
    return () => clearTimeout(t);
  }, [q, kind, project]);
  const byId = new Map(projects.map((p) => [p.id, p]));
  // everywhere a file is used, and its other actions, in one menu
  const menu = (a: Found): MenuItem[] => [
    ...a.uses.map((u): MenuItem => ({ label: u.title, note: u.quote ? `“${excerpt(u.quote, 60)}”${u.body ? `: ${excerpt(u.body, 60)}` : ""}` : u.need || undefined, icon: <Clapperboard size={13} />,
      onClick: () => { const p = byId.get(u.projectId); if (p) d({ type: "open", tab: projectTab(p) }); } })),
    ...(a.uses.length ? ["sep" as const] : []),
    { label: "Add a tag", icon: <Plus size={13} />, onClick: () => { void addTag(a); } },
  ];
  const addTag = async (a: Found) => {
    const t = (await ask({ title: "Add a Tag", body: a.name, label: "Tag", yes: "Add" }))?.trim();
    if (!t) return;
    await patch(`/os/api/content/assets/${a.id}`, { tags: [...a.tags, t] }).catch((e) => toast(d, e.message, true));
    setItems((xs) => xs?.map((x) => (x.id === a.id ? { ...x, tags: [...x.tags, t] } : x)) ?? null);
  };
  // pictures, video and sound open in the OS's viewer; a document opens as a file
  const media = (items ?? []).filter((a) => !a.missing && (a.kind === "image" || a.kind === "video" || a.kind === "audio"));
  const mediaItems: MediaItem[] = media.map((a) => ({ kind: a.kind as MediaItem["kind"], src: contentFileUrl(a.id), name: a.name }));
  return (
    <div className="page wide">
      <PageHead title="Assets"
        help="Every file attached to a video. Search the note on it, the script line it's pinned to, the video or a tag." />
      <div className="find-bar">
        <label className="search-field"><Search size={13} aria-hidden /><input className="input" type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search files" aria-label="Search files" /></label>
        <FilterButton width={420} on={Number(kind !== "all") + Number(!!project)}>
          <Field label="Kind"><Seg label="Kind" value={kind} onChange={setKind} options={[{ id: "all", label: "All" }, { id: "video", label: "Video" }, { id: "image", label: "Image" }, { id: "audio", label: "Audio" }, { id: "doc", label: "Doc" }]} /></Field>
          <Field label="Video"><select className="select" value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">Every video</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select></Field>
        </FilterButton>
      </div>
      <div className="asset-grid">
        {items?.map((a) => (
          <div key={a.id} className={`asset-card row-hover ${a.missing ? "missing" : ""}`} title={[fmtBytes(a.size), a.rootId === "library" ? "Library" : a.rel.split("/").slice(1, -1).join("/")].filter(Boolean).join(" · ")}>
            {media.includes(a)
              ? <button type="button" className="asset-img" aria-label={`Open ${a.name}`} onClick={() => setViewing(media.indexOf(a))}><AssetThumb a={a} w={400} /></button>
              : <a className="asset-img" href={contentFileUrl(a.id)} target="_blank" rel="noreferrer" aria-label={`Open ${a.name}`}><AssetThumb a={a} w={400} /></a>}
            <div className="asset-body">
              <span className="list-row-main"><span className="list-row-title ellipsis">{a.name}</span>
                {a.missing ? <span className="list-row-meta alert-text">Not on the drive right now</span>
                  : <span className="list-row-meta ellipsis">{[a.uses.length === 1 ? a.uses[0].title : a.uses.length ? `In ${a.uses.length} videos` : "", a.tags.join(", ")].filter(Boolean).join(" · ")}</span>}</span>
              <span className="row-acts"><Menu label={`More for ${a.name}`} title={a.name} align="end" items={() => menu(a)} /></span>
            </div>
          </div>
        ))}
      </div>
      {items?.length === 0 && <Empty title="No matches">{q ? "Try a word from the note or the script line." : "Files land here when you add them to a video."}</Empty>}
      {viewing !== null && mediaItems[viewing] && <MediaViewer items={mediaItems} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

// ── Storage: approved roots, folder mappings, anything that doesn't add up ──
function StorageView() {
  const { d } = useStore();
  const [st, setSt] = useState<any>(null);
  useEffect(() => { api("/os/api/content/storage").then(setSt).catch((e) => toast(d, e.message, true)); }, []);
  if (!st) return <div className="page"><Loading label="Checking storage…" /></div>;
  const linked = st.projects.filter((p: any) => !p.archived);
  const byCode = (code: string) => st.projects.find((p: any) => p.code === code);
  const wrong = st.missing.length + st.stalled.length + st.orphaned.length;
  return (
    <div className="page">
      <PageHead title="Storage" help="Where your videos live, and whether every file the OS knows about is really there." />

      {wrong > 0 && <>
        <Sec label={`Needs a Look · ${wrong}`} />
        <div className="needs">
          {st.missing.map((a: any) => { const used = a.usedBy.map((c: string) => byCode(c)?.title ?? c).join(", "); return (
            <NeedRow key={a.id} tone="alert" title={<span title={a.rel}>{a.rel.split("/").at(-1)}</span>} meta={`${used ? `Used in ${used}. ` : ""}It was moved or renamed, or the drive is offline.`} state={<><AlertTriangle size={12} /> Missing</>} />
          ); })}
          {st.stalled.map((u: any) => <NeedRow key={u.id} title={u.name} meta="The upload stopped. Finish or discard it in its video's Media tab." state={<><CalendarClock size={12} /> {Math.floor((u.received / u.size) * 100)}%</>} />)}
          {st.orphaned.map((c: any) => { const p = byCode(c.code); return (
            <NeedRow key={c.id} title={`“${excerpt(c.body || c.quote, 60)}”`} meta={`This note lost its place in the script${p ? ` of ${p.title}` : ""}. Put it back in the Script tab.`} onClick={p ? () => d({ type: "open", tab: projectTab(p) }) : undefined} />
          ); })}
        </div>
      </>}

      <Sec label="Approved Folders" help={<>The only folders videos can use. They're set on the server, never from the browser: add one under <span className="code">content.roots</span> in {stock(<span className="code">~/.config/bruce-works-os/config.json</span>, <>the file <span className="code">BWOS_CONFIG</span> points at</>)}, then restart it. Uploads can be up to {fmtBytes(st.maxUploadBytes)} a file.</>} />
      {st.roots.length ? <div className="panel">{st.roots.map((r: any) => (
        <div key={r.id} className="list-row">
          <span className="list-row-main"><span className="list-row-title">{r.name}<span className="help code">{r.path}</span></span>
            {r.freeBytes != null && <span className="list-row-meta">{fmtBytes(r.freeBytes)} free</span>}</span>
          {!r.mounted && <span className="need-state alert">Offline</span>}
        </div>
      ))}</div> : <div className="banner alert">No approved folders are set up.</div>}

      {linked.length > 0 && <>
        <Sec label="Video Folders" />
        <div className="panel">{linked.map((p: any) => {
          const bad = p.folder && (!p.folder.mounted ? "Offline" : !p.folder.exists ? "Missing, link it again" : "");
          return (
            <button key={p.id} className="list-row" onClick={() => d({ type: "open", tab: projectTab(p) })}>
              <span className="list-row-main"><span className="list-row-title">{p.title}</span>{p.folder && <span className="list-row-meta">{p.folder.folder} · {p.folder.rootName}</span>}</span>
              {(bad || !p.folder) && <span className={`need-state ${bad ? "alert" : ""}`}>{bad || "No folder"}</span>}
            </button>
          );
        })}</div>
      </>}
    </div>
  );
}
