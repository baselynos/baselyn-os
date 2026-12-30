// Projects: a client, a venture, or the owner himself (server/projects.ts). The side panel and the cards list them; a project
// page has Overview / Checks / Assets / Chats / Docs / Web / Files; the title-bar picker scopes the whole OS to one, and then
// Command shows that project's dashboard (ProjectDashboard). Folders on the NAS are only ever made, never moved.
import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowRight, Check, Circle, ExternalLink, FileText, FolderTree, Globe, LibraryBig, Link2, MessagesSquare, NotebookPen, Plus, Upload, X } from "lucide-react";
import { useStore, toast } from "../lib/store";
import type { ProjectTask } from "../lib/project-collab";
import { useData } from "../lib/data";
import { api, htmlTabUrl, patch, post, thumbUrl, type JotItem } from "../lib/api";
import { ask, last } from "../lib/answers";
import { ago, bytes } from "../lib/format";
import { uploadTo } from "../lib/upload";
import {
  assetsPath, PROJECT_COLORS, ProjectDot, ProjectsIcon, projectPage, projectsChanged, STATUS_LABEL, useProjects,
  type BwProject, type ProjectChat, type ProjectKind, type ProjectStatus,
} from "../lib/projects";
import { Button, copyText, Empty, EmptyLine, FoldButton, IconButton, LinkButton, Loading, Menu, PageHead, Sec, Seg, Tabs, type TabCount } from "../components/ui";
import { Dialog, usePrompt } from "../components/Dialog";
import { SideSection, SideTop } from "../components/SideSection";
import { openProjectHtml } from "../components/DocDrawer";
import { openMenu, openMenuFrom, type MenuItem } from "../components/ContextMenu";
import { NeedRow } from "../components/NeedRow";
import { useAssets } from "../lib/assets";
import { connectProject, openNewProject, scopeTo } from "../lib/go-to";
import { AssetTile, Lightbox } from "./library";
import { newOfficeItems, openFile, uploadFiles } from "./files";
import { officeOn } from "../lib/office";
import { sessionsChanged, useProfiles } from "./comms";
import { openRoom, useRooms } from "./rooms";
import { JotBox, KIND } from "./jot";
import { ChecksTab, OpenBuildChecks, runLabel, useCheckRuns } from "./checks";
import { ProjectCollaboration, useProjectCollab, type CollabParts } from "./project-collab";
import { PageFold } from "./project-folds";
import { ProjectCard } from "./project-card";
import { newTerminal } from "../lib/terminal";
import { BRAND, has, ME, STOCK } from "../lib/instance";
import { SPACES, spaceDef, type SpaceId } from "../lib/spaces";
import { ChatRow, arrange } from "./crew-chats";
import { useChatMarks } from "../lib/chat-marks";
import { LeftOffCard } from "./left-off";
import { useStripFade } from "../components/strip-fade";
import { ConnectedSection, ConnectedSide, useConnections } from "./connected-projects";
import { copyShelfLink, LatestStrip, ShelfTab, shelfLink } from "./project-shelf";
import { groupCopies } from "../lib/project-shelf";
import { ProjectSitesBlock } from "./project-sites";
import "./projects.css";

type D = (a: any) => void;
const live = (ps: BwProject[]) => ps.filter((p) => p.status !== "done");
// with Spaces on, the open space's projects only (lib/spaces.ts)
const ofSpace = (ps: BwProject[], space: SpaceId) => (has("spaces") ? ps.filter((p) => p.space === space) : ps);
const openChat = (d: D, c: { profile: string; session: string }) => { d({ type: "comms", profile: c.profile, session: c.session }); d({ type: "crew", mode: "chat" }); d({ type: "view", view: "agents" }); };
// "New chat in <project>": pick the agent
export function newChatMenu(d: D, p: BwProject, profiles: { id: string; name: string; ok: boolean }[], from: HTMLElement) {
  const ok = profiles.filter((x) => x.ok);
  if (!ok.length) return toast(d, "No agent is reachable through Hermes on this host", true);
  openMenuFrom(from, ok.map((x) => ({ label: `With ${x.name}`, onClick: () => d({ type: "projectChat", project: p.id, profile: x.id }) })), `New chat in ${p.name}`);
}
const menuAt = (e: React.MouseEvent) => e.currentTarget as HTMLElement;
// where a file dropped on a project's Assets goes
const assetSub = (name: string) => (/\.(png|jpe?g|webp|gif|avif|heic|svg)$/i.test(name) ? "Images" : /\.(mp4|mov|webm|m4v|mkv)$/i.test(name) ? "Video" : /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(name) ? "Audio" : "");

// ── New project ────────────────────────────────────────
/** Drawn by App once it's asked for (lib/go-to.ts openNewProject). */
export function NewProject({ kind: first, close }: { kind: ProjectKind; close: () => void }) {
  const { s, d } = useStore();
  const { roots, added } = useProjects();
  const [kind, setKind] = useState<ProjectKind>(first);
  const [f, setF] = useState({ name: "", contact: "", color: "", notes: "" });
  const [busy, setBusy] = useState(false);
  const space = has("spaces") ? s.space : undefined;
  const root = (space && roots.find((r) => r.kind === kind && (r.space ?? "work") === space)) || roots.find((r) => r.kind === kind);
  const create = async () => {
    if (!f.name.trim() || busy) return;
    setBusy(true);
    try {
      const p = await post<BwProject>("/os/api/projects", { kind, name: f.name, contact: f.contact, notes: f.notes, ...(f.color ? { color: f.color } : {}), ...(space ? { space } : {}) });
      added(p);
      projectsChanged();
      close();
      scopeTo(d, p, true);
      d({ type: "open", tab: projectPage(p) });
      toast(d, `${p.name} is set up on the NAS, and the OS is scoped to it`);
    } catch (e: any) { toast(d, e.message, true); }
    setBusy(false);
  };
  return (
    <Dialog title={`New Project${space ? ` in ${spaceDef(space).name}` : ""}`} label="New project" icon={<ProjectsIcon size={15} />} onClose={() => close()} busy={busy}
      keepOnOutside={!!(f.name.trim() || f.contact.trim() || f.notes.trim())} className="pj-new"
      footer={<>
        <Button kind="ghost" onClick={() => close()} disabled={busy}>Cancel</Button>
        <Button kind="primary" icon={<Plus size={13} />} disabled={!f.name.trim() || busy || !root?.online} onClick={create}>Create</Button>
      </>}>
      <div className="field"><span className="label">Whose</span>
        <Seg label="Whose project" value={kind} onChange={setKind} options={[{ id: "client", label: "A client's" }, { id: "mine", label: "Mine" }]} /></div>
      <label className="field"><span className="label">Name</span>
        <input className="input" data-autofocus="" value={f.name} maxLength={80} placeholder={kind === "client" ? "Acme Dental" : "New venture"} onChange={(e) => setF({ ...f, name: e.target.value })} onKeyDown={(e) => e.key === "Enter" && create()} /></label>
      {kind === "client" && <label className="field"><span className="label">Contact</span>
        <input className="input" value={f.contact} maxLength={200} placeholder="Who you work with (optional)" onChange={(e) => setF({ ...f, contact: e.target.value })} /></label>}
      <div className="field"><span className="label">Colour</span><Swatches value={f.color} onChange={(color) => setF({ ...f, color })} /></div>
      <label className="field"><span className="label">Notes</span>
        <textarea className="textarea" rows={2} value={f.notes} maxLength={4000} placeholder="Optional" onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      {!root ? <p className="pj-say">No folder is configured for this kind of project (projects.roots).</p>
        : root.online ? <p className="pj-say">It gets a folder of its own in {root.name}.</p>
        : <p className="pj-say alert-text" role="alert">{root.name} isn't reachable right now, so a project can't be made there.</p>}
    </Dialog>
  );
}

function Swatches({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div className="pj-swatches" role="radiogroup" aria-label="Colour">
      {PROJECT_COLORS.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} className={value === c ? "on" : ""} style={{ "--swatch": c } as CSSProperties} onClick={() => onChange(value === c ? "" : c)}>
          {value === c && <Check size={12} />}
        </button>
      ))}
    </div>
  );
}

// ── Side panel ─────────────────────────────────────────
function projectMenu(d: D, p: BwProject, scoped: boolean): MenuItem[] {
  return [
    { label: "Open", onClick: () => d({ type: "open", tab: projectPage(p) }) },
    { label: scoped ? `Back to ${BRAND} (everything)` : `Scope the OS to ${p.name}`, onClick: () => scopeTo(d, scoped ? null : p) },
    ...(p.demo ? [] : [
      "sep" as const,
      ...folderItems(d, p),
      "sep" as const,
      ...statusItems(d, p),
    ]),
  ];
}
const folderItems = (d: D, p: BwProject): MenuItem[] => [
  ...(p.missing.length ? [{ label: "Set up folders", onClick: () => setup(d, p) }] : []),
  { label: "Copy folder path", onClick: async () => toast(d, (await copyText(p.path)) ? "Copied." : "Couldn’t copy. Try again.") },
];
const statusItems = (d: D, p: BwProject): MenuItem[] => p.status === "done"
  ? [{ label: "Restore", onClick: () => setStatus(d, p, "active") }]
  : [p.status === "paused" ? { label: "Make active", onClick: () => setStatus(d, p, "active") } : { label: "Pause", onClick: () => setStatus(d, p, "paused") },
    { label: "Mark done", onClick: () => setStatus(d, p, "done"), hint: "folders stay" }];
/** What the + in the side panel and the page's ⋯ can add. */
const addItems = (connect: boolean): MenuItem[] => [
  { label: "New client project", onClick: () => openNewProject("client") },
  { label: "New project of mine", onClick: () => openNewProject("mine") },
  ...(connect ? ["sep" as const, { label: "Connect project", hint: "someone else's OS", onClick: connectProject }] : []),
];
const canConnect = (demo?: boolean) => ME.role === "owner" && !demo;
async function setStatus(d: D, p: BwProject, status: ProjectStatus) {
  try { await patch(`/os/api/projects/${p.id}`, { status }); projectsChanged(); toast(d, `${p.name}: ${STATUS_LABEL[status]}`); } catch (e: any) { toast(d, e.message, true); }
}
async function setup(d: D, p: BwProject) {
  try { const r = await post<{ made: string[] }>(`/os/api/projects/${p.id}/setup`); projectsChanged(); toast(d, r.made.length ? `Made ${r.made.join(", ")} in ${p.name}` : "Everything was already there"); } catch (e: any) { toast(d, e.message, true); }
}

function ProjectRow({ p }: { p: BwProject }) {
  const { s, d } = useStore();
  const scoped = s.project === p.id;
  return (
    <button className={`row ${s.active === `bwproject:${p.id}` ? "selected" : ""}`} onClick={() => d({ type: "open", tab: projectPage(p) })}
      data-ctx="" onContextMenu={(e) => openMenu(e, projectMenu(d, p, scoped), p.name)}>
      <span className="pj-side-dot"><ProjectDot color={p.color} /></span>
      <span className="ellipsis">{p.name}</span>
      {scoped ? <Check size={12} className="count" aria-label="The OS shows this project" /> : p.status === "paused" && <span className="count">Paused</span>}
    </button>
  );
}

export function ProjectsSide() {
  const { s, d } = useStore();
  const { projects: every, roots } = useProjects();
  const projects = ofSpace(every, s.space);
  const offline = roots.filter((r) => !r.online);
  const group = (kind: ProjectKind) => live(projects).filter((p) => p.kind === kind);
  const done = projects.filter((p) => p.status === "done");
  return (
    <>
      <SideTop help={STOCK ? <>Your ventures live in {roots.find((r) => r.kind === "mine")?.name ?? "20 - Business"}, clients in {roots.find((r) => r.kind === "client")?.name ?? "25 - Clients"}. Right-click a project for more.</>
        : `${[roots.find((r) => r.kind === "mine") && `Your own projects live in ${roots.find((r) => r.kind === "mine")!.name}`, roots.find((r) => r.kind === "client") && `clients' in ${roots.find((r) => r.kind === "client")!.name}`].filter(Boolean).join(", ") || "Add a projects folder in the server config (projects.roots)"}. Right-click a project for more.`}>
        <Menu label="New project" icon={<Plus size={14} />} items={addItems(canConnect(s.demo))} align="end" />
      </SideTop>
      <button className={`row ${s.active === "view:projects" ? "selected" : ""}`} onClick={() => d({ type: "view", view: "projects" })}>
        <ProjectsIcon size={13} /> <span>All projects</span>
      </button>
      <button className="row" onClick={() => scopeTo(d, null)} title="Show the whole OS, every project">
        <LibraryBig size={13} /> <span>{has("spaces") ? `All of ${spaceDef(s.space).name}` : `${BRAND} · everything`}</span>{!s.project && <Check size={12} className="count" />}
      </button>
      {group("mine").length > 0 && <SideSection id="projects.mine" label="Mine">
        {group("mine").map((p) => <ProjectRow key={p.id} p={p} />)}
      </SideSection>}
      {group("client").length > 0 && <SideSection id="projects.clients" label="Clients">
        {group("client").map((p) => <ProjectRow key={p.id} p={p} />)}
      </SideSection>}
      <ConnectedSide />
      {done.length > 0 && <SideSection id="projects.done" label={`Done · ${done.length}`}>{done.map((p) => <ProjectRow key={p.id} p={p} />)}</SideSection>}
      {offline.length > 0 && <p className="pj-side-say">Can't reach {offline.map((r) => r.name).join(" and ")} right now. The NAS may be off.</p>}
    </>
  );
}

// ── All projects (cards) ───────────────────────────────
type Waits = { words: string; tone: "alert" | "signal"; run: string };

function Card({ p, picture, waits }: { p: BwProject; picture?: string; waits?: Waits }) {
  const { s, d } = useStore();
  const scoped = s.project === p.id;
  const open = (run?: string) => d({ type: "open", tab: projectPage(p, run) });
  const line = [p.contact, p.status === "paused" && STATUS_LABEL.paused, !p.setUp && !p.demo && "No folders yet"].filter(Boolean).join(" · ") || (p.counts.last ? `Active ${ago(p.counts.last)}` : "");
  return <ProjectCard name={p.name} color={p.color} line={line} picture={picture} here={scoped} onOpen={() => open()} menu={projectMenu(d, p, scoped)}
    mark={waits && { words: waits.words, tone: waits.tone, onClick: () => open(waits.run) }} />;
}

export function ProjectsMain() {
  const { s } = useStore();
  const { projects: every, roots, error, loaded, reload } = useProjects();
  const projects = ofSpace(every, s.space);
  const offline = roots.filter((r) => !r.online);
  const [showDone, setShowDone] = useState(false);
  const mine = live(projects).filter((p) => p.kind === "mine"), clients = live(projects).filter((p) => p.kind === "client");
  const done = projects.filter((p) => p.status === "done");
  const connected = useConnections().list.length;
  // each project's newest picture, in one ask; a project with none shows its colour
  const real = every.filter((p) => !p.demo).map((p) => p.id);
  const pictures = useAssets("~", { recursive: true, type: "image", projects: real, limit: 400 });
  const newest = useMemo(() => {
    const by = new Map<string, string>();
    for (const a of pictures) { const id = /^~([^/]+)\//.exec(a.path)?.[1]; if (id && !by.has(id)) by.set(id, thumbUrl(a.path, 480)); }
    return by;
  }, [pictures]);
  // what waits on a card: its open build checks (a press opens them)
  const runs = useCheckRuns(undefined, "open", !s.demo).data?.runs ?? [];
  const waits = (id: string): Waits | undefined => {
    const own = runs.filter((r) => r.project === id), failed = own.find((r) => r.counts.failed > 0);
    if (!own.length) return undefined;
    const n = own.reduce((sum, r) => sum + (failed ? r.counts.failed : r.counts.left), 0);
    return { words: failed ? `${n} failed` : n ? `${n} to check` : "Checks done", tone: failed ? "alert" : "signal", run: (failed ?? own[0]).id };
  };
  const cards = (list: BwProject[]) => <div className="pj-grid">{list.map((p) => <Card key={p.id} p={p} picture={newest.get(p.id)} waits={waits(p.id)} />)}</div>;
  const none = loaded && !clients.length && !mine.length;
  return (
    <div className="page wide">
      <PageHead
        title="Projects"
        help="A client, a venture, or you. Scope the OS to one from its ⋯ menu or the title bar: Command, the Library, Files, Crew chats, Studio saves and Jot all follow it, and everything made for it lands in its folder on the NAS."
        actions={<>
          <Button kind="primary" icon={<Plus size={14} />} onClick={() => openNewProject("client")}>New project</Button>
          <Menu label="More" align="end" items={[...(canConnect(s.demo) ? [{ label: "Connect project", hint: "someone else's OS", onClick: connectProject }] : []), { label: "Refresh", onClick: reload }]} />
        </>} />
      {error && <div className="banner alert pj-banner">{error}</div>}
      {offline.length > 0 && <div className="banner pj-banner">{offline.map((r) => r.name).join(" and ")} {offline.length > 1 ? "aren't" : "isn't"} reachable, so {offline.length > 1 ? "their" : "its"} projects don't show. Is the NAS mounted?</div>}
      {none && !connected && <Empty title="No projects yet">Make one for a client or for yourself: its files, chats, tasks and share link live together.</Empty>}
      {clients.length > 0 && <><Sec label="Clients" />{cards(clients)}</>}
      {mine.length > 0 && <><Sec label="Mine" />{cards(mine)}</>}
      <ConnectedSection />
      {done.length > 0 && <>
        <Sec label="Done" open={showDone} onToggle={setShowDone} />
        {showDone && cards(done)}
      </>}
    </div>
  );
}

// ── One project ────────────────────────────────────────
type Tab = "overview" | "checks" | "assets" | "chats" | "docs" | "web" | "files" | "shelf";
type FileRow = { rel: string; name: string; size: number; mtime: string };

function useArea(p: BwProject, area: string, rev: number) {
  const url = `/os/api/projects/${p.id}/area/${area}`;
  const [rows, setRows] = useState<FileRow[] | null>(() => last<{ files: FileRow[] }>(url)?.files ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (p.demo) { setRows([]); return; }
    let on = true;
    ask<{ files: FileRow[] }>(url).then((r) => { if (on) { setRows(r.files); setError(null); } }).catch((e) => { if (on) { setRows([]); setError(e.message); } });
    return () => { on = false; };
  }, [p.id, area, rev]);
  return { rows, error };
}

export function ProjectTab({ id, checkRun, projectRef }: { id: string; checkRun?: string; projectRef?: string }) {
  return <ProjectPage key={id} id={id} checkRun={checkRun} projectRef={projectRef} />;
}

/** A link that named a project by its lasting name too (a notice's) opens only that folder's page: never another
 *  folder that took its id while a root was offline. */
function ProjectPage({ id, checkRun, projectRef }: { id: string; checkRun?: string; projectRef?: string }) {
  const { byId, loaded, projects } = useProjects();
  const { d } = useStore();
  const found = byId(id);
  if (projectRef && !loaded) return <Loading label="Opening the project…" />;
  if (projectRef && found?.ref !== projectRef) {
    const moved = projects.find((x) => x.ref === projectRef);
    return (
      <Empty title="This project moved or went offline">
        {moved ? <>It’s at another place in your projects now. <Button onClick={() => d({ type: "open", tab: projectPage(moved) })}>Open {moved.name}</Button></>
          : "Its folder may be offline (NAS not mounted) or renamed. Try again once it’s back."}
      </Empty>
    );
  }
  return <ProjectPageFor id={id} checkRun={checkRun} projectRef={projectRef} />;
}

function ProjectPageFor({ id, checkRun, projectRef }: { id: string; checkRun?: string; projectRef?: string }) {
  const { s, d } = useStore();
  const { byId, loaded } = useProjects();
  const p = byId(id);
  const runs = useCheckRuns(id, "all", !!p && !s.demo && !p.demo);
  const [tab, setTab] = useState<Tab>(checkRun ? "checks" : "overview");
  const [run, setRun] = useState(checkRun);
  const collaboration = !!p && !s.demo && !p.demo && ME.role === "owner";
  const collab = useProjectCollab(id, collaboration, p?.name, projectRef ?? p?.ref);
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  useStripFade(strip); // (one row of tabs: with too little room it slides)
  useEffect(() => { strip?.querySelector("button.on")?.scrollIntoView({ inline: "center", block: "nearest" }); }, [strip, tab]);
  const named = p?.name;
  useEffect(() => { if (named) d({ type: "retitle", id: `bwproject:${id}`, title: named }); }, [d, id, named]); // a tab opened from a link says "Project" until now
  if (!p) return loaded ? <Empty title="Project not found" action={<Button onClick={() => d({ type: "view", view: "projects" })}>All projects</Button>}>Its folder may be offline (NAS not mounted), renamed, or hidden while demo mode is on.</Empty> : <Loading label="Opening the project…" />;
  const open = runs.data?.counts.open ?? 0;
  const tabs: ({ id: Tab; label: string } & TabCount)[] = [{ id: "overview", label: "Overview" },
    { id: "checks", label: "Checks", count: open, countLabel: `${open} open` },
    { id: "assets", label: "Assets" }, { id: "chats", label: "Chats" }, { id: "docs", label: "Docs" },
    { id: "web", label: "Web" }, { id: "files", label: "Files" }, { id: "shelf", label: "Shelf" }];
  // What waits and the tasks stay drawn while another tab is open: a half-typed task or an open note isn't lost.
  const page = (parts?: CollabParts) => (
    <div className="page pj-page">
      <ProjectHeader p={p} parts={parts} />
      <Tabs ref={setStrip} label={`${p.name} sections`} value={tab} onChange={setTab} items={tabs} />
      <div hidden={tab !== "overview"}>
        <ProjectNeeds p={p} parts={parts} runs={runs} go={(run) => { setRun(run); setTab("checks"); }} />
        {parts?.tasks}
      </div>
      {tab === "overview" && <Overview p={p} go={setTab} parts={parts} />}
      {tab === "checks" && <ChecksTab key={run} runs={runs} initialRun={run} demo={p.demo} />}
      {tab === "assets" && <AssetsArea p={p} />}
      {tab === "chats" && <ChatsArea p={p} />}
      {tab === "docs" && <FilesArea p={p} area="docs" dir="Docs" note />}
      {tab === "web" && <><ProjectSitesBlock p={p} /><FilesArea p={p} area="web" dir="Web" /></>}
      {tab === "files" && <FilesArea p={p} area="files" dir="Files" />}
      {tab === "shelf" && <ShelfTab p={p} />}
    </div>
  );
  return collaboration ? <ProjectCollaboration collab={collab}>{page}</ProjectCollaboration> : page();
}

/** The project's name, Share (its one main button; Scope where there's no sharing) and everything else in one ⋯ menu. */
function ProjectHeader({ p, parts }: { p: BwProject; parts?: CollabParts }) {
  const { s, d } = useStore();
  const { reloadSessions } = useData();
  const scoped = s.project === p.id;
  const [edit, setEdit] = useState(false);
  const more = useRef<HTMLSpanElement>(null);
  const scope = { label: scoped ? `Back to ${BRAND}` : "Scope the OS here", onClick: () => scopeTo(d, scoped ? null : p) };
  const items = (): MenuItem[] => [
    ...(parts ? [scope] : []),
    ...(p.demo ? [] : [
      { label: "Edit project", onClick: () => setEdit(true) },
      ...(parts ? ["sep" as const, ...parts.menu(() => more.current?.querySelector<HTMLElement>("button") ?? null)] : []),
      "sep" as const,
      ...(has("terminal") ? [{ label: "Claude Code here", onClick: () => { void newTerminal(d, reloadSessions, "claude", { ws: `p:${p.id}` }); } }] : []),
      ...folderItems(d, p),
      "sep" as const,
      ...statusItems(d, p),
    ]),
  ];
  return <>
    <PageHead title={<><ProjectDot color={p.color} size={12} /> {p.name}</>}
      chips={p.demo ? <span className="chip signal">Demo data</span> : p.status !== "active" ? <span className="chip">{STATUS_LABEL[p.status]}</span> : undefined}
      actions={<div className="pc-header-actions">
        {parts?.share ?? <Button kind={scoped ? "default" : "primary"} onClick={scope.onClick}>{scope.label}</Button>}
        {(parts || !p.demo) && <span ref={more} className="pj-more"><Menu label={`More for ${p.name}`} items={items} align="end" /></span>}
      </div>} />
    {p.jsonError && <div className="banner alert pj-banner">{p.jsonError}</div>}
    {edit && <EditProject p={p} close={() => setEdit(false)} />}
  </>;
}

function EditProject({ p, close }: { p: BwProject; close: () => void }) {
  const { d } = useStore();
  const [f, setF] = useState({ name: p.name, contact: p.contact, color: p.color, notes: p.notes, status: p.status, ...(has("spaces") ? { space: p.space } : {}) });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!f.name.trim() || busy) return;
    setBusy(true);
    try { await patch(`/os/api/projects/${p.id}`, f); projectsChanged(); toast(d, "Project saved"); close(); } catch (e: any) { toast(d, e.message, true); setBusy(false); }
  };
  return (
    <Dialog title="Edit Project" label="Edit project" icon={<ProjectsIcon size={15} />} onClose={close} busy={busy} keepOnOutside className="pj-new"
      footer={<>
        <Button kind="ghost" onClick={close} disabled={busy}>Cancel</Button>
        <Button kind="primary" disabled={!f.name.trim() || busy} onClick={() => void save()}>Save</Button>
      </>}>
      <label className="field"><span className="label">Name</span><input className="input" data-autofocus="" value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="field"><span className="label">Contact</span><input className="input" value={f.contact} maxLength={200} onChange={(e) => setF({ ...f, contact: e.target.value })} /></label>
      <div className="field"><span className="label">Colour</span><Swatches value={f.color} onChange={(color) => setF({ ...f, color: color || p.color })} /></div>
      <label className="field"><span className="label">Notes</span><textarea className="textarea" rows={3} maxLength={4000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <label className="field"><span className="label">Status</span><select className="select" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value as ProjectStatus })}>
        {(["active", "paused", "done"] as ProjectStatus[]).map((x) => <option key={x} value={x}>{STATUS_LABEL[x]}</option>)}</select></label>
      {has("spaces") && <label className="field"><span className="label">Space</span><select className="select" value={f.space} onChange={(e) => setF({ ...f, space: e.target.value as SpaceId })}>
        {SPACES.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
      <p className="pj-say">Its folder on the NAS keeps its name and its place.</p>
    </Dialog>
  );
}

/** What on this project waits for the owner, first on the page; nothing when nothing does. */
function ProjectNeeds({ p, parts, runs, go }: { p: BwProject; parts?: CollabParts; runs: ReturnType<typeof useCheckRuns>; go: (run: string) => void }) {
  const { d } = useStore();
  const open = (runs.data?.runs ?? []).filter((r) => r.status === "open");
  const rows = [
    ...(parts?.needs ?? []),
    ...open.map((r) => <NeedRow key={r.id} tone={r.counts.failed > 0 ? "alert" : "signal"} title={runLabel(r)} meta="Build check"
      state={r.counts.failed > 0 ? `${r.counts.failed} failed` : `${r.counts.passed} of ${r.counts.total}`} onClick={() => go(r.id)} />),
    ...(p.missing.length > 0 && !p.demo ? [<NeedRow key="folders" tone="calm" title={p.setUp ? "Some of its folders are missing" : "Its folders aren’t set up yet"} meta="Setting them up makes the missing ones. Nothing already there is touched."
      state="Set up folders" onClick={() => void setup(d, p)} />] : []),
  ];
  if (!rows.length) return null;
  return <section aria-label="Needs you"><Sec label="Needs You" /><div className="needs">{rows}</div></section>;
}

/** After what waits and the tasks: the site, the newest files, where it was left off, then the rest folded. */
function Overview({ p, go, parts }: { p: BwProject; go: (t: Tab) => void; parts?: CollabParts }) {
  const about = !!(p.contact || p.notes);
  return (
    <>
      <ProjectSitesBlock p={p} brief />
      <LatestStrip p={p} more={<Button kind="ghost" size="sm" onClick={() => go("assets")}>Assets <ArrowRight size={12} /></Button>} />
      <LeftOffCard p={p} />
      {parts?.portalUsed && parts.portal}
      {(parts || about) && <section aria-label="Details"><Sec label="Details" />
        <div className="panel">
          {parts?.links}
          {parts && !parts.portalUsed && parts.portal}
          {parts?.security}
          {about && <PageFold id="about" label="About" state={p.contact || undefined}><div className="pj-about">
            {p.contact && <p>Contact: {p.contact}</p>}
            {p.notes && <p className="pj-notes">{p.notes}</p>}
          </div></PageFold>}
        </div></section>}
    </>
  );
}

function ChatList({ rows, empty }: { rows: ProjectChat[]; empty: string }) {
  const { d } = useStore();
  if (!rows.length) return <div className="panel"><EmptyLine>{empty}</EmptyLine></div>;
  return (
    <div className="panel">
      {rows.map((c) => (
        <button type="button" key={`${c.profile}/${c.session}`} className="list-row" onClick={() => openChat(d, c)}>
          <MessagesSquare size={14} className="muted" aria-hidden />
          <span className="list-row-main">
            <span className="list-row-title ellipsis">{c.title || "New chat"}</span>
            <span className="list-row-meta ellipsis">{c.agent}{c.file ? "" : " · Not saved yet"}{c.exportError ? ` · ${c.exportError}` : ""}</span>
          </span>
          <span className="list-row-meta">{ago(c.lastTurnAt ?? c.createdAt)}</span>
        </button>
      ))}
    </div>
  );
}

/** A project area's files, newest first, each file's older copies (v1/v2, final, (2), copy, a date stamp: lib/project-shelf.ts)
 *  folded under the newest. */
function FileList({ p, rows, empty }: { p: BwProject; rows: FileRow[]; empty: string }) {
  if (!rows.length) return <div className="panel"><EmptyLine>{empty}</EmptyLine></div>;
  return (
    <div className="panel">
      {groupCopies(rows, (f) => f.rel).map(({ head, older }) => (
        <Fragment key={head.rel}>
          <FileRowView p={p} f={head} />
          {older.length > 0 && <OlderCopies n={older.length}>{older.map((f) => <FileRowView key={f.rel} p={p} f={f} />)}</OlderCopies>}
        </Fragment>
      ))}
    </div>
  );
}

function OlderCopies({ n, children }: { n: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <div className="shelf-copies">
    <FoldButton quiet open={open} onToggle={setOpen} label={n === 1 ? "1 older copy" : `${n} older copies`} />
    {open && children}
  </div>;
}

function FileRowView({ p, f }: { p: BwProject; f: FileRow }) {
  const { s, d } = useStore();
  const ws = `p:${p.id}` as const;
  const html = /\.html?$/i.test(f.name);
  const preview = !s.demo && !p.demo && has("projects") && has("files");
  const open = () => openFile(d, ws, f.rel);
  const show = () => { if (preview) openProjectHtml(ws, f.rel); else open(); };
  const link = shelfLink(p, f.rel), copy = () => void copyShelfLink(d, link!);
  const menu: MenuItem[] = [
    { label: "Open", onClick: open },
    ...(html ? [{ label: "Preview the page", onClick: show }, { label: "Open the page in a new tab", onClick: () => { window.open(htmlTabUrl({ kind: "files", ws, path: f.rel }), "_blank", "noreferrer"); } }] : []),
    ...(link ? ["sep" as const, { label: "Copy link", hint: "for people signed in here", onClick: copy }] : []),
  ];
  const place = f.rel.split("/").slice(1, -1).join(" / ");
  return (
    <div className="list-row pj-file-row" data-ctx="" onContextMenu={(e) => openMenu(e, menu, f.name)}>
      <button type="button" className="pj-row-open" onClick={open}>
        {html ? <Globe size={16} className="muted" aria-hidden /> : <FileText size={16} className="muted" aria-hidden />}
        <span className="list-row-main">
          <span className="list-row-title ellipsis">{f.name}</span>
          <span className="list-row-meta ellipsis">{place ? `${place} · ` : ""}{bytes(f.size)}</span>
        </span>
      </button>
      <span className="list-row-meta">{ago(f.mtime)}</span>
      <div className="row-acts">
        {html ? <IconButton icon={<Globe size={14} />} label={`Preview ${f.name}`} title="Preview the page here, in a sandbox" onClick={show} />
          : link && <IconButton icon={<Link2 size={14} />} label={`Copy link to ${f.name}`} title="Copy link" onClick={copy} />}
        <Menu label={`More for ${f.name}`} items={menu} title={f.name} align="end" />
      </div>
    </div>
  );
}

function FilesArea({ p, area, dir, note }: { p: BwProject; area: string; dir: string; note?: boolean }) {
  const { d } = useStore();
  const ask = usePrompt();
  const [rev, setRev] = useState(0);
  const { rows, error } = useArea(p, area, rev);
  const input = useRef<HTMLInputElement>(null);
  const ws = `p:${p.id}`;
  const add = async (files: FileList | File[]) => { await uploadFiles(d, ws, dir, files); setRev((r) => r + 1); projectsChanged(); };
  // a document made here (or anywhere else) by Office: show it in the list
  useEffect(() => { const f = () => { setRev((r) => r + 1); projectsChanged(); }; window.addEventListener("bwos:office", f); return () => window.removeEventListener("bwos:office", f); }, []);
  const newNote = async () => {
    const raw = await ask({ title: "New Note", body: `It’s saved in ${p.name}, under ${dir}.`, label: "File name", value: "Untitled note.md", yes: "Make note" });
    if (!raw?.trim()) return;
    const name = /\.(md|markdown)$/i.test(raw.trim()) ? raw.trim() : `${raw.trim()}.md`;
    try {
      const r = await post<{ path: string }>("/os/api/files/write", { ws, path: `${dir}/${name}`, content: `# ${name.replace(/\.(md|markdown)$/i, "")}\n\n`, create: true });
      setRev((x) => x + 1); projectsChanged(); openFile(d, ws, r.path, true);
    } catch (e: any) { toast(d, e.message, true); }
  };
  return (
    <div onDragOver={(e) => { if (!p.demo && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); }} onDrop={(e) => { if (p.demo || !e.dataTransfer.files.length) return; e.preventDefault(); add(e.dataTransfer.files); }}>
      {!p.demo && <div className="pj-toolbar">
        <Button size="sm" icon={<Upload size={13} />} onClick={() => input.current?.click()}>Upload</Button>
        {(note || (area !== "web" && officeOn())) && <Menu size="sm" icon={<Plus size={13} />} text="New" label={`New in ${p.name}`} align="end" items={() => [
          ...(note ? [{ label: "Note", onClick: () => void newNote() }] : []),
          ...(area !== "web" && officeOn() ? newOfficeItems(d, ws, dir, `${p.name} → ${dir}`) : []),
        ]} />}
        {has("files") && <Menu label="More" align="end" items={[{ label: "Open the folder in Files", onClick: () => { scopeTo(d, p, true); d({ type: "view", view: "files" }); } }]} />}
        <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) add(e.target.files); e.target.value = ""; }} />
      </div>}
      {error && <div className="banner alert pj-banner">{error}</div>}
      <FileList p={p} rows={rows ?? []} empty={p.demo ? "Sample project: nothing stored." : rows ? `Nothing in ${dir} yet. Drop files here${note ? ", or make a note" : ""}.` : "Loading…"} />
    </div>
  );
}

function AssetsArea({ p }: { p: BwProject }) {
  const { d } = useStore();
  const { bumpLibrary } = useData();
  const items = useAssets(p.demo ? "~" : assetsPath(p.id), { recursive: true, ...(p.demo ? { projects: [] } : {}) });
  const [open, setOpen] = useState<number | null>(null);
  // newest first, each file's older copies folded under the newest (lib/project-shelf.ts); the lightbox walks them in that order
  const groups = useMemo(() => groupCopies(items, (a) => a.path), [items]);
  const heads = groups.map((g) => g.head), older = groups.flatMap((g) => g.older), shown = [...heads, ...older];
  const input = useRef<HTMLInputElement>(null);
  const add = async (files: FileList | File[]) => {
    const list = [...files];
    try {
      for (const f of list) await uploadTo(assetsPath(p.id, assetSub(f.name)), [f]);
      bumpLibrary(); projectsChanged();
      toast(d, `Added ${list.length} file${list.length > 1 ? "s" : ""} to ${p.name} → Assets`);
    } catch (e: any) { toast(d, e.message, true); }
  };
  return (
    <div onDragOver={(e) => { if (!p.demo && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); }} onDrop={(e) => { if (p.demo || !e.dataTransfer.files.length) return; e.preventDefault(); add(e.dataTransfer.files); }}>
      {!p.demo && <div className="pj-toolbar">
        <Button size="sm" icon={<Upload size={13} />} title="Pictures, video and audio sort into their folders" onClick={() => input.current?.click()}>Add files</Button>
        {has("library") && <Menu label="More" align="end" items={[{ label: "Show in the Library", onClick: () => { d({ type: "libraryFolder", folder: assetsPath(p.id) }); d({ type: "view", view: "library" }); } }]} />}
        <input ref={input} type="file" multiple hidden onChange={(e) => { if (e.target.files?.length) add(e.target.files); e.target.value = ""; }} />
      </div>}
      {shown.length ? <div className="masonry">{heads.map((a, i) => <AssetTile key={a.path} a={a} onOpen={() => setOpen(i)} />)}</div>
        : <div className="panel"><EmptyLine>{p.demo ? "Sample project: its assets aren't shown in demo mode." : "No assets yet. Drop files here, or pick this project in Studio's save-into menu."}</EmptyLine></div>}
      {older.length > 0 && <div className="shelf-copies-assets"><OlderCopies n={older.length}>
        <div className="masonry">{older.map((a, j) => <AssetTile key={a.path} a={a} onOpen={() => setOpen(heads.length + j)} />)}</div>
      </OlderCopies></div>}
      {open !== null && shown[open] && <Lightbox items={shown} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ChatsArea({ p }: { p: BwProject }) {
  const { d } = useStore();
  const { chats } = useProjects();
  const prof = useProfiles();
  const mine = chats.filter((c) => c.project === p.id);
  const files = useArea(p, "chats", mine.length);
  const exported = new Set(mine.map((c) => c.file).filter(Boolean).map((f) => `Chats/${f}`));
  const other = (files.rows ?? []).filter((f) => !exported.has(f.rel));
  return (
    <>
      {!p.demo && has("crew") && <div className="pj-toolbar">
        {prof && !prof.profiles.some((x) => x.ok) ? <span className="muted">No agent is reachable here right now.</span>
          : <Menu size="sm" icon={<Plus size={13} />} text="New chat" label={`New chat in ${p.name}`} align="end" title="It starts with a short brief on this project, and is saved in its Chats folder after every reply"
            items={(prof?.profiles ?? []).filter((x) => x.ok).map((x) => ({ label: `With ${x.name}`, onClick: () => d({ type: "projectChat", project: p.id, profile: x.id }) }))} />}
      </div>}
      <ChatList rows={mine} empty="No project chats yet. A chat started here already knows the project." />
      {has("rooms") && <ProjectRooms p={p} />}
      {other.length > 0 && <><Sec label="Other Transcripts" /><FileList p={p} rows={other} empty="" /></>}
    </>
  );
}

/** The rooms brought in from this project's chats (Bring someone in, views/bring-in.tsx). Matched by the exact folder the
 *  chat was filed under, not the project's id alone: ids are given in discovery order, so with a root offline another
 *  folder can carry this id for a while, and its rooms aren't this project's. */
function ProjectRooms({ p }: { p: BwProject }) {
  const { d } = useStore();
  const { rooms } = useRooms();
  const mine = rooms.filter((r) => r.origin?.project === p.id && r.origin.path === p.path);
  if (!mine.length) return null;
  return (
    <>
      <Sec label="Rooms from These Chats" />
      <div className="panel">
        {mine.map((r) => (
          <button type="button" key={r.id} className="list-row pj-room" onClick={() => openRoom(d, r.id)}>
            <MessagesSquare size={16} className="muted" aria-hidden />
            <span className="list-row-main">
              <span className="list-row-title ellipsis">{r.name}</span>
              <span className="list-row-meta ellipsis">{r.members.length} members{r.origin ? ` · From the chat with ${r.origin.agent}` : ""}</span>
            </span>
            {r.needsYou ? <span className="need-state must">Needs you</span> : <span className="list-row-meta">{r.running ? "Working" : ago(r.updatedAt)}</span>}
          </button>
        ))}
      </div>
    </>
  );
}

// ── Command, scoped to a project ────────────────────────
export function ProjectDashboard({ p }: { p: BwProject }) {
  const { d } = useStore();
  const { chats } = useProjects();
  const prof = useProfiles();
  const recent = useAssets(p.demo ? "~" : assetsPath(p.id), { recursive: true, limit: 12, ...(p.demo ? { projects: [] } : {}) });
  const docs = useArea(p, "docs", 0), web = useArea(p, "web", 0);
  const pages = [...(docs.rows ?? []), ...(web.rows ?? [])].sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 8);
  const mine = chats.filter((x) => x.project === p.id).slice(0, 6);
  const [jots, setJots] = useState<JotItem[]>([]);
  useEffect(() => {
    if (p.demo) { setJots([]); return; }
    const load = () => (has("jot") ? api<{ items: JotItem[] }>(`/os/api/jot?project=${encodeURIComponent(p.id)}`).then((r) => setJots(r.items)).catch(() => setJots([])) : setJots([]));
    load();
    window.addEventListener("bwos:jot", load);
    return () => window.removeEventListener("bwos:jot", load);
  }, [p.id]);
  // its open tasks: the same list as the To Do on its page
  const [todo, setTodo] = useState<ProjectTask[]>([]);
  useEffect(() => {
    setTodo([]);
    if (p.demo) return;
    let live = true;
    api<{ tasks?: ProjectTask[] }>(`/os/api/projects/${p.id}/collab`).then((r) => { if (live) setTodo((r.tasks ?? []).filter((t) => t.status !== "done")); }).catch(() => {});
    return () => { live = false; };
  }, [p.id, p.demo]);
  const page = () => d({ type: "open", tab: projectPage(p) });
  const agents = (prof?.profiles ?? []).filter((x) => x.ok);
  const everything = has("crew") || has("jot");
  return (
    <div className="page pj-page">
      <PageHead
        chips={p.demo ? <span className="chip signal">Demo data</span> : undefined}
        title={<><ProjectDot color={p.color} size={12} /> {p.name}</>}
        sub={<>Showing this project only. <LinkButton onClick={() => scopeTo(d, null)}>Show everything</LinkButton></>}
        actions={<>
          {has("crew") && (agents.length ? <Menu kind="primary" icon={<Plus size={14} />} text="New chat" label={`New chat in ${p.name}`} align="end"
            items={agents.map((x) => ({ label: `With ${x.name}`, onClick: () => d({ type: "projectChat", project: p.id, profile: x.id }) }))} />
            : <Button kind="primary" icon={<Plus size={14} />} onClick={() => toast(d, "No agent is reachable through Hermes on this host", true)}>New chat</Button>)}
          <Menu label={`More for ${p.name}`} align="end" items={[
            { label: "Project page", onClick: page },
            ...(has("studio") ? [{ label: "Studio", hint: "saves here", onClick: () => d({ type: "view", view: "studio" }) }] : []),
            ...(has("files") ? [{ label: "Files", onClick: () => d({ type: "view", view: "files" }) }] : []),
          ]} />
        </>} />

      <OpenBuildChecks project={p} />
      {todo.length > 0 && <>
        <Sec label={`To Do · ${todo.length}`} right={<Button kind="ghost" size="sm" onClick={page}>Project page <ArrowRight size={12} /></Button>} />
        <div className="panel">
          {[...todo].sort((a, b) => Number(b.priority === "high") - Number(a.priority === "high")).slice(0, 5).map((t) => (
            <button type="button" key={t.id} className="list-row" onClick={page}>
              <Circle size={16} className="muted" aria-hidden /><span className="list-row-main"><span className="list-row-title ellipsis">{t.title}</span></span>
              {(t.assignee || t.priority === "high") && <span className="list-row-meta">{t.assignee ?? "High"}</span>}
            </button>
          ))}
        </div>
      </>}
      {!p.demo && has("jot") && <>
        <Sec label="Quick Jot" right={<Button kind="ghost" size="sm" onClick={() => d({ type: "jotMode", mode: "all" })}>Jot <ArrowRight size={12} /></Button>} />
        <div className="panel panel-body quick-jot"><JotBox compact project={p.id} /></div>
        {jots.length > 0 && <div className="panel pj-dash-jots">
          {jots.slice(0, 5).map((j) => { const Icon = KIND[j.kind].icon; return (
            <button type="button" key={j.id} className="list-row" onClick={() => d({ type: "jotMode", mode: j.kind === "dont-forget" ? "dont-forget" : j.kind })}>
              <Icon size={16} className="muted" aria-hidden /><span className="list-row-main"><span className="list-row-title ellipsis">{j.text || KIND[j.kind].label}</span></span>
              <span className="list-row-meta">{j.dueAt ? ago(j.dueAt) : ago(j.createdAt)}</span>
            </button>
          ); })}
        </div>}
      </>}

      {recent.length > 0 && <>
        <Sec label="Latest" right={has("library") ? <Button kind="ghost" size="sm" onClick={() => d({ type: "view", view: "library" })}>Library <ArrowRight size={12} /></Button> : undefined} />
        <div className="shelf-tiles">
          {recent.slice(0, 6).map((a) => (
            <button type="button" key={a.path} className="tile shelf-tile" aria-label={a.name} title={a.name} onClick={() => { d({ type: "libraryFolder", folder: a.path.slice(0, a.path.lastIndexOf("/")) }); d(has("library") ? { type: "view", view: "library" } : { type: "open", tab: projectPage(p) }); }}>
              {a.type === "image" || a.type === "video" ? <img src={thumbUrl(a.path, 320)} alt="" loading="lazy" /> : <span className="shelf-tile-file"><FileText size={22} aria-hidden /><span className="ellipsis">{a.name}</span></span>}
            </button>
          ))}
        </div>
      </>}

      <div className={everything && pages.length ? "pj-dash-grid" : undefined}>
        {has("crew") && <div>
          <Sec label="Chats" right={<Button kind="ghost" size="sm" onClick={() => { d({ type: "crew", mode: "chat" }); d({ type: "view", view: "agents" }); }}>Crew <ArrowRight size={12} /></Button>} />
          <ChatList rows={mine} empty="No chats for this project yet." />
        </div>}
        {pages.length > 0 && <div>
          <Sec label="Docs and Web Pages" right={<Button kind="ghost" size="sm" onClick={page}>Project page <ArrowRight size={12} /></Button>} />
          <FileList p={p} rows={pages} empty="" />
        </div>}
      </div>
    </div>
  );
}

export function ProjectCommandSide({ p }: { p: BwProject }) {
  const { d } = useStore();
  const { chats } = useProjects();
  const prof = useProfiles();
  const mine = chats.filter((x) => x.project === p.id).slice(0, 8);
  return (
    <>
      <div className="side-section"><span className="label"><ProjectDot color={p.color} /> {p.name}</span></div>
      <button className="row" onClick={() => d({ type: "open", tab: projectPage(p) })}><ProjectsIcon size={13} /> <span>Project page</span></button>
      {has("library") && <button className="row" onClick={() => d({ type: "view", view: "library" })}><LibraryBig size={13} /> <span>Assets</span></button>}
      {has("files") && <button className="row" onClick={() => d({ type: "view", view: "files" })}><FolderTree size={13} /> <span>Files</span></button>}
      {has("jot") && <button className="row" onClick={() => d({ type: "jotMode", mode: "all" })}><NotebookPen size={13} /> <span>Jot</span></button>}
      <button className="row" onClick={() => scopeTo(d, null)}><X size={13} /> <span>Show everything</span></button>
      {has("crew") && <SideSection id="projects.scoped.chats" label="Chats" right={<IconButton label={`New chat in ${p.name}`} icon={<Plus size={14} />} onClick={(e) => newChatMenu(d, p, prof?.profiles ?? [], menuAt(e))} />}>
        {mine.map((c) => (
          <button key={`${c.profile}/${c.session}`} className="row" onClick={() => openChat(d, c)}>
            <MessagesSquare size={12} /> <span className="ellipsis">{c.title || "New chat"}</span><span className="count">{c.agent}</span>
          </button>
        ))}
        {!mine.length && <button className="row" onClick={(e) => newChatMenu(d, p, prof?.profiles ?? [], menuAt(e))}><Plus size={12} /> <span>New chat</span></button>}
      </SideSection>}
    </>
  );
}

// ── Crew side panel: project chats (the scoped project's first) ──
export function ProjectChatsSection() {
  const { s, d } = useStore();
  const { chats, scope, byId, reload } = useProjects();
  const prof = useProfiles();
  const marks = useChatMarks().chats;
  // the same order as an agent's list: pinned first, done ones last (src/views/crew-chats.tsx)
  const rows = useMemo(() => arrange(scope ? chats.filter((c) => c.project === scope.id) : chats.filter((c) => byId(c.project)),
    (c) => marks[c.profile]?.[c.session] ?? {}, () => true, true, 0).shown.slice(0, scope ? undefined : 6), [chats, scope?.id, byId, marks]);
  if (!scope && !rows.length) return null;
  return (
    <SideSection id={scope ? "crew.project" : "crew.projects"} label={scope ? `${scope.name} · chats` : "Project chats"}
      right={scope ? <IconButton label={`New chat in ${scope.name}`} icon={<Plus size={14} />} onClick={(e) => newChatMenu(d, scope, prof?.profiles ?? [], menuAt(e))} /> : undefined}>
      {rows.map((c) => {
        const p = byId(c.project);
        const on = s.crewMode === "chat" && s.commsProfile === c.profile && s.commsSession === c.session;
        return (
          // a project chat is always one started in the OS
          <ChatRow key={`${c.profile}/${c.session}`} chat={{ profile: c.profile, session: c.session, title: c.title || "New chat", source: "api_server" }} agent={c.agent}
            selected={on} onOpen={() => openChat(d, c)} title={`${p?.name ?? c.project} · ${c.agent}`} onChanged={() => { reload(); sessionsChanged(); }} word={c.agent}
            lead={<span style={{ width: 12, display: "inline-grid", placeItems: "center" }}><ProjectDot color={p?.color ?? "var(--text-4)"} /></span>} />
        );
      })}
      {scope && !rows.length && <button className="row dim" onClick={(e) => newChatMenu(d, scope, prof?.profiles ?? [], menuAt(e))}><Plus size={12} /> <span>New chat in {scope.name}</span></button>}
    </SideSection>
  );
}
