import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Copy, Download, ExternalLink, Eye, GitBranch, Globe, History, Link2, Plus, Share2 } from "lucide-react";
import { api, del, patch, post, put, ApiError } from "../lib/api";
import { Button, copyText, EmptyLine, FoldButton, IconButton, Menu, Sec, Seg, Switch, Tabs } from "../components/ui";
import { openMenu, openMenuFrom, type MenuItem } from "../components/ContextMenu";
import { Dialog, useConfirm } from "../components/Dialog";
import { NeedRow } from "../components/NeedRow";
import { MediaViewer } from "../components/MediaViewer";
import { toast, useStore } from "../lib/store";
import { ago, bytes } from "../lib/format";
import {
  GH_ROLE_WORDS, GITHUB_USER, KIND_LABELS, LINK_KINDS, LINK_LABELS, PREVIEW_DAYS, PREVIEW_DAYS_DEFAULT, PREVIEW_MAX, SHARE_DEFAULTS,
  SHARE_SECTIONS, VIA_LABELS, folderLabel, isHtmlName, isLocalHostname, clockLength, pinSpot, shareUrl, typedName,
  type BridgeKeyInfo, type BridgeRole, type CommentTarget, type ExistingAccess, type Decision, type LinkKind, type ProjectCollab,
  type ProjectComment, type ProjectLink, type ProjectNotifyMode, type ProjectPing, type ProjectPreview, type ProjectRepo, type ProjectShare, type ProjectTask, type RepoAccess,
  type RepoGrant, type RepoGrantInfo, type SharedFile, type ShareOptions,
} from "../lib/project-collab";
import { AddedBy } from "./added-by";
import { alertItems, alertsWord, NotifyPick, PingDialog, notifyField, type PingBody } from "./project-pings";
import { ProjectTasks, type ListedTask, type TaskFields } from "./project-tasks";
import { giveMark, GiveTask, Pokes, seenTask } from "./task-give";
import { giveLive, type TaskGive } from "../lib/task-gives";
import { openFold, PageFold } from "./project-folds";
import { makeConnectCode } from "../lib/connected-projects";
import { OWNER, has } from "../lib/instance";
import { isDemo } from "../lib/demo-mode";
import { STATE_WORDS, type ShareChoice } from "../lib/share-addresses";
import { ClientPortal } from "./project-portal";
import { SecurityCheck } from "./project-security";
import { LivePreview } from "./project-sites";
import { Transcript, pinAudioUrl } from "./pin-review";
import type { BwProject } from "../lib/projects";
import { siteTitle } from "../lib/project-sites";
import { ProjectMessageShare } from "./message-shares";
import { OpenInAi } from "./project-ai";
import "./project-collab.css";

const SECTION_LABELS: Record<keyof ShareOptions, string> = {
  showLinks: "Pinned links", showTasks: "Project tasks", showChecks: "Build checks", showFiles: "Shared files",
  showDecisions: "Decisions", showComments: "Comments", showNote: "Where we left off",
  showProgress: "Progress steps", showWaiting: "Waiting on you", showSignoffs: "Sign-offs", showBilling: "Quotes and invoices (PIN only)",
  showSecurity: "Security Check (PIN only)",
};
/** The parts this OS has: the Security Check's only while it's switched on. */
const sectionsHere = () => SHARE_SECTIONS.filter((s) => s !== "showSecurity" || has("securityCheck"));

export function useProjectCollab(project: string, enabled: boolean, name = "", expectedRef?: string) {
  const base = `/os/api/projects/${project}`;
  const { d } = useStore();
  const [data, setData] = useState<ProjectCollab | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const revision = useRef(0), writing = useRef(false);
  // pin the project's lasting ref when this tab opens so a 30s refresh can never silently retarget an open draft to another folder
  const pinnedRef = useRef<string | undefined>(expectedRef);
  if (!pinnedRef.current && expectedRef) pinnedRef.current = expectedRef;

  /** Reads the project's sharing again; the fresh data, or null when it couldn't be read (or a newer read overtook it). */
  const load = useCallback(async (): Promise<ProjectCollab | null> => {
    const request = ++revision.current;
    try {
      const next = await api<ProjectCollab>(base + "/collab");
      if (request !== revision.current) return null;
      if (pinnedRef.current && next.ref && next.ref !== pinnedRef.current) { setStale(true); return null; }
      if (!pinnedRef.current && next.ref) pinnedRef.current = next.ref;
      setData(next); setLoadError(false); setStale(false);
      return next;
    } catch {
      if (request === revision.current) setLoadError(true);
      return null;
    }
  }, [base]);

  useEffect(() => {
    if (!enabled) return;
    const refresh = () => { if (!writing.current && document.visibilityState === "visible") void load(); };
    void load();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => {
      revision.current++;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled, load]);
  // while an agent has one of the tasks, where it has got to is read more often
  const given = enabled && !!data?.tasks.some((task) => giveLive(task.given));
  useEffect(() => {
    if (!given) return;
    const timer = window.setInterval(() => { if (!writing.current && document.visibilityState === "visible") void load(); }, 8_000);
    return () => window.clearInterval(timer);
  }, [given, load]);

  /** `handled`: an error the caller shows itself (true: no toast). */
  async function save<T>(change: () => Promise<T>, message: string, apply?: (current: ProjectCollab, value: T) => ProjectCollab, handled?: (error: unknown) => boolean) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    revision.current++;
    try {
      const value = await change();
      if (apply) setData((current) => current && apply(current, value));
      else await load();
      return value;
    } catch (error) {
      if (handled?.(error)) return;
      const detail = error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : message;
      toast(d, detail, true);
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  async function copy(value: string, label: string) {
    const ok = await copyText(value);
    toast(d, ok ? label : "Couldn’t copy. Try again.", !ok);
  }

  return { base, project, name, ref: pinnedRef.current ?? data?.ref, stale, data, loadError, load, busy, save, copy };
}
export type Collab = ReturnType<typeof useProjectCollab>;

/** What the project's page takes from here: its buttons, what waits for the owner, its tasks and its folded rows. */
export type CollabParts = {
  /** the page's one primary button */
  share: ReactNode;
  /** the ⋯ menu's items for the people on the project; `from` is its button (Alerts opens its own list from it) */
  menu: (from: () => HTMLElement | null) => MenuItem[];
  needs: ReactNode[]; tasks: ReactNode; links: ReactNode; portal: ReactNode;
  /** its website's Security Check, where this OS has it */
  security: ReactNode;
  /** the portal has something in it or its link is on: it gets a section of its own on the page */
  portalUsed: boolean;
};

export function ProjectCollaboration({ collab, children }: { collab: Collab; children: (parts: CollabParts) => ReactNode }) {
  const { d } = useStore();
  const confirm = useConfirm();
  const [dialog, setDialog] = useState<"share" | "log" | "ping" | null>(null);
  const [handing, setHanding] = useState(false);
  const data = collab.data;
  async function copyHandoff() {
    setHanding(true);
    try {
      const { markdown } = await api<{ markdown: string }>(collab.base + "/handoff");
      await collab.copy(markdown, "AI handoff copied. Paste it into any AI chat.");
    } catch { toast(d, "Couldn’t put the AI handoff together. Try again.", true); }
    finally { setHanding(false); }
  }
  async function setAlerts(mode: ProjectNotifyMode | "default") {
    await collab.save(() => put<{ notifyMode: ProjectNotifyMode | "default" }>(collab.base + "/notify", { mode, ...notifyField("", collab.ref) }), "Couldn’t save the alerts choice.",
      (current, saved) => ({ ...current, notifyMode: saved.notifyMode }));
  }
  async function sendPing(body: PingBody) {
    const sent = await collab.save(() => post<ProjectPing>(collab.base + "/pings", { ...body, ...notifyField("", collab.ref) }), "Couldn’t send the update.",
      (current, ping) => ({ ...current, pings: [ping, ...current.pings] }));
    if (sent) toast(d, `Update sent to ${sent.toLabel}.`);
    return sent;
  }
  async function addTask({ title, high, tell }: { title: string; high: boolean; tell: string }) {
    const saved = await collab.save(() => post<ProjectTask>(collab.base + "/tasks", { title, priority: high ? "high" : "normal", ...notifyField(tell, collab.ref) }),
      "Couldn’t add the task.", (current, task) => ({ ...current, tasks: [task, ...current.tasks] }));
    if (saved && tell) void collab.load();
    return saved;
  }
  const updateTask = (task: ListedTask, fields: TaskFields) => collab.save(
    () => patch<ProjectTask>(`${collab.base}/tasks/${task.id}`, fields), "Couldn’t save the task.",
    (current, saved) => ({ ...current, tasks: current.tasks.map((item) => item.id === saved.id ? { ...item, ...saved } : item) }));
  const taskExtras = (task: ProjectTask) => {
    const url = `${collab.base}/tasks/${task.id}`;
    return {
      mark: task.status === "done" ? undefined : giveMark(task.given, task.assignee),
      under: task.status !== "done" && <Pokes pokes={task.pokes} busy={collab.busy} gotIt={(pokes) => collab.save(() => post(`${url}/pokes/seen`, { pokes }), "Couldn’t save that.")} />,
      actions: <GiveTask task={task} agents={data?.giveTo ?? []} held={task.status === "claimed" ? task.assignee : null} busy={collab.busy}
        give={(agent) => collab.save(() => post<TaskGive>(`${url}/give`, { agent: agent.id, seen: seenTask(task), projectRef: collab.ref }), "Couldn’t give the task.")}
        takeBack={(given) => collab.save(() => del(`${url}/give?give=${encodeURIComponent(given.id)}`), "Couldn’t take the task back.")} />,
    };
  };
  async function removeTask(task: ListedTask) {
    if (!await confirm({ title: `Delete ${task.title}?`, body: "It comes off the task list for everyone on this project.", yes: "Delete", danger: true })) return;
    void collab.save(() => del(`${collab.base}/tasks/${task.id}`), "Couldn’t delete the task.", (current) => ({ ...current, tasks: current.tasks.filter((item) => item.id !== task.id) }));
  }

  const portalUsed = !!data && (!!data.share?.enabled || !!data.portal.stage || data.portal.waiting.length > 0 || data.portal.signoffs.length > 0);
  const parts: CollabParts = {
    share: <Button kind="primary" icon={<Share2 size={14} />} aria-haspopup="dialog" onClick={() => setDialog("share")}>Share</Button>,
    menu: (from) => [
      { label: "Project log", onClick: () => setDialog("log") },
      { label: "Ping people", onClick: () => setDialog("ping"), disabled: !data || collab.stale },
      { label: "Copy AI handoff", onClick: () => void copyHandoff(), disabled: handing },
      ...(data ? [{ label: "Alerts", hint: alertsWord(data.notifyMode), disabled: collab.busy || collab.stale, onClick: () => { const el = from(); if (el) openMenuFrom(el, alertItems(data.notifyMode, (m) => void setAlerts(m)), "Alerts for this project", "end"); } }] : []),
    ],
    needs: data ? needRows(data, () => setDialog("share")) : [],
    tasks: data
      ? <ProjectTasks tasks={data.tasks} busy={collab.busy} owner assign recipients={data.recipients} add={addTask} update={updateTask} remove={(task) => void removeTask(task)} extras={taskExtras} />
      : <Pending collab={collab} />,
    links: <Links collab={collab} />,
    portal: <ClientPortal collab={collab} used={portalUsed} />,
    security: has("securityCheck") && !isDemo() && data && <SecurityCheck collab={collab} />,
    portalUsed,
  };
  return <>
    {children(parts)}
    {dialog === "share" && <ShareDialog collab={collab} close={() => setDialog(null)} />}
    {dialog === "log" && <LogDialog collab={collab} close={() => setDialog(null)} />}
    {dialog === "ping" && data && <PingDialog pings={data.pings} recipients={data.recipients} owner ownerName={OWNER} busy={collab.busy || collab.stale}
      canSend={!collab.stale} note={collab.stale ? "This project moved or went offline while this window was open. Close and reopen it before sending." : undefined}
      send={sendPing} close={() => setDialog(null)} />}
  </>;
}

/** What on the project waits for the owner: someone who kept their access on an old repo, an agent's suggestion for the
 *  client, what the client answered, and a sign-off sent back (one that opened a task is in the tasks already). */
function needRows(data: ProjectCollab, share: () => void): ReactNode[] {
  const kept = keepsOldRepo(data);
  const waiting = data.portal.waiting;
  const by = (w: (typeof waiting)[number]) => w.author?.agent ? `${w.author.agent[0].toUpperCase()}${w.author.agent.slice(1)}` : "An agent";
  return [
    ...(kept.length ? [<NeedRow key="repo" tone="alert" title={`${kept.join(", ")} still ${kept.length === 1 ? "has" : "have"} access on an old repo`} meta="Take them off in Share, under Agent Bridge Keys." state="Access" onClick={share} />] : []),
    ...waiting.filter((w) => w.suggested && w.status === "waiting").map((w) =>
      <NeedRow key={w.id} title={w.title} meta={`${by(w)} suggested asking the client this. They won’t see it until you show it.`} state="Suggested" onClick={() => openFold("waiting")} />),
    ...waiting.filter((w) => w.status === "answered").map((w) =>
      <NeedRow key={w.id} title={w.title} meta={w.answeredBy ? `${typedName(w.answeredBy)}${w.answeredAt ? ` · ${ago(w.answeredAt)}` : ""}` : "From the share link"} state="Answered" onClick={() => openFold("waiting")} />),
    ...data.portal.signoffs.filter((s) => !s.archivedAt && s.status === "changes" && !data.tasks.some((t) => t.id === s.taskId && t.status !== "done")).map((s) =>
      <NeedRow key={s.id} tone="signal" title={s.title} meta={s.responseNote || undefined} state="Needs changes" onClick={() => openFold("signoffs")} />),
  ];
}

function Pending({ collab }: { collab: Collab }) {
  return collab.loadError
    ? <div className="banner alert" role="alert">Couldn’t load project details. <Button size="sm" onClick={() => void collab.load()}>Try again</Button></div>
    : <p className="muted" role="status">Loading…</p>;
}

// people the OS gave access on GitHub: they keep it when the project names another repo (GitHub doesn't know)
const holders = (grants: RepoGrantInfo[], on: (g: RepoGrantInfo) => boolean) => [...new Set(grants.filter((g) => g.holding && on(g)).map((g) => g.login))];
const keepsOldRepo = ({ repo, repoGrants }: ProjectCollab) => holders(repoGrants, (g) => !repo || g.repoUrl !== repo.url);

/** Links: the repo, then the pinned links and artifacts. */
function Links({ collab }: { collab: Collab }) {
  const [adding, setAdding] = useState<"link" | "repo" | null>(null);
  const data = collab.data;
  if (!data) return null;
  const count = data.links.length + (data.repo ? 1 : 0);
  return <PageFold id="links" label="Links" state={count || "None yet"}>
    <section className="pc-links" aria-label="Links">
      {adding === "link" && <LinkForm collab={collab} close={() => setAdding(null)} />}
      {adding === "repo" ? <RepoForm collab={collab} close={() => setAdding(null)} />
        : data.repo && <RepoRow collab={collab} repo={data.repo} change={() => setAdding("repo")} />}
      {data.links.length > 0 && <ul className="pc-list">{data.links.map((link) => <LinkRow key={link.id} collab={collab} link={link} />)}</ul>}
      {!adding && <div className="list-row pc-adds">
        <Button size="sm" kind="ghost" icon={<Plus size={13} />} onClick={() => setAdding("link")}>Add link</Button>
        {!data.repo && <Button size="sm" kind="ghost" icon={<Plus size={13} />} title="Name the project’s repo so agents and collaborators push to the right place" onClick={() => setAdding("repo")}>Add repo</Button>}
      </div>}
    </section>
  </PageFold>;
}

function LinkForm({ collab, close }: { collab: Collab; close: () => void }) {
  const [title, setTitle] = useState(""), [url, setUrl] = useState(""), [note, setNote] = useState("");
  const [kind, setKind] = useState<LinkKind>("link");
  const [tell, setTell] = useState("");
  async function add() {
    const result = await collab.save(() => post<ProjectLink>(collab.base + "/links", { title, url, kind, note, ...notifyField(tell, collab.ref) }), "Couldn’t pin the link.",
      (current, link) => ({ ...current, links: [link, ...current.links] }));
    if (result) { if (tell) void collab.load(); close(); }
  }
  return <form className="pc-link-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
    <label className="field"><span className="label">Title</span><input className="input" required autoFocus maxLength={180} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
    <label className="field"><span className="label">Web address</span><input className="input" type="url" required maxLength={2048} placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
    <label className="field"><span className="label">Type</span><select className="select" value={kind} onChange={(e) => setKind(e.target.value as LinkKind)}>{LINK_KINDS.map((k) => <option key={k} value={k}>{LINK_LABELS[k]}</option>)}</select></label>
    {collab.data && <NotifyPick recipients={collab.data.recipients} owner value={tell} onChange={setTell} />}
    <label className="field pc-link-note"><span className="label">Note <span className="dim">(optional)</span></span><textarea className="textarea" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
    <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" onClick={close}>Cancel</Button><Button size="sm" type="submit" disabled={collab.busy || !title.trim() || !url.trim()}>Pin link</Button></div>
  </form>;
}

function LinkRow({ collab, link }: { collab: Collab; link: ProjectLink }) {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false), [live, setLive] = useState(false);
  const path = `${collab.base}/links/${link.id}`;
  // a pinned https link the owner marks "Preview in a frame": its own live preview with click-to-pin, here and on the share link
  const framed = (on: boolean) => collab.save(() => patch<ProjectLink>(path, { preview: on, ...(collab.ref && { projectRef: collab.ref }) }),
    "Couldn’t change the preview.", (current, row) => ({ ...current, links: current.links.map((x) => x.id === row.id ? { ...x, preview: row.preview } : x) }));
  async function remove() {
    if (!await confirm({ title: `Remove ${link.title}?`, body: "It comes off this project and its share link. The page itself isn’t touched.", yes: "Remove", danger: true })) return;
    void collab.save(() => del(path), "Couldn’t remove the link.", (current) => ({ ...current, links: current.links.filter((item) => item.id !== link.id) }));
  }
  const copy = () => void collab.copy(link.url, "Copied.");
  const menu: MenuItem[] = [
    ...(link.preview ? [{ label: "Preview", onClick: () => setLive(true) }] : []),
    { label: "Copy link", onClick: copy },
    { label: open ? "Hide details" : "Details", onClick: () => setOpen(!open) },
    "sep", { label: "Remove", danger: true, disabled: collab.busy, onClick: () => void remove() },
  ];
  return <li className="list-row pc-link" data-ctx="" onContextMenu={(e) => openMenu(e, menu, link.title)}>
    <Link2 size={16} className="muted" aria-hidden="true" />
    <a className="list-row-main pc-link-title" href={link.url} target="_blank" rel="noopener noreferrer">
      <span className="list-row-title">{link.title}</span>
      <span className="list-row-meta ellipsis">{link.note || LINK_LABELS[link.kind]}</span>
    </a>
    <div className="row-acts">
      {link.preview ? <IconButton label={`Preview ${link.title}`} title="Preview" icon={<Eye size={14} />} onClick={() => setLive(true)} />
        : <IconButton label={`Copy link to ${link.title}`} title="Copy link" icon={<Copy size={14} />} onClick={copy} />}
      <Menu label={`More for ${link.title}`} items={menu} align="end" />
    </div>
    {open && <div className="pc-link-more">
      <p className="pc-meta">{LINK_LABELS[link.kind]}</p>
      {link.note && <p className="pc-note">{link.note}</p>}
      {/^https:\/\//.test(link.url) && <label className="pp-onlink">
        <Switch checked={!!link.preview} disabled={collab.busy} label={`Preview ${link.title} in a frame`} onChange={(on) => void framed(on)} />
        <span>Preview in a frame, here and on the share link, with pinned notes</span>
      </label>}
      <AddedBy author={link.author} fallback={link.createdBy} at={link.createdAt} />
    </div>}
    {live && <LivePreview p={{ id: collab.project, name: collab.name } as BwProject} projectRef={collab.ref} link={link} onClose={() => { setLive(false); void collab.load(); }} />}
  </li>;
}

const keepWords = (onThis: string[]) => onThis.length ? ` ${onThis.join(", ")} keep${onThis.length === 1 ? "s" : ""} their access on GitHub; Share lists them so you can take them off.` : " Nobody loses access on GitHub.";
const saveRepo = (collab: Collab, url: string | null) => collab.save(() => put<{ repo: ProjectRepo | null }>(collab.base + "/repo", { url }), "Couldn’t save the repo.");

/** The project's one repo: named, changed or taken off by the owner. */
function RepoForm({ collab, close }: { collab: Collab; close: () => void }) {
  const repo = collab.data?.repo ?? null;
  const [url, setUrl] = useState(repo?.url ?? "");
  const onThis = repo ? holders(collab.data?.repoGrants ?? [], (g) => g.repoUrl === repo.url) : [];
  return <form className="pc-link-form pc-repo-form" onSubmit={async (e) => { e.preventDefault(); if (await saveRepo(collab, url.trim())) close(); }}>
    <label className="field pc-link-note"><span className="label">Repo address</span>
      <input className="input" type="url" required autoFocus maxLength={300} placeholder="https://github.com/owner/name" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
    {onThis.length > 0 && <p className="pc-note pc-repo-caution">Changing it doesn’t change GitHub:{keepWords(onThis)}</p>}
    <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" onClick={close}>Cancel</Button>
      <Button size="sm" type="submit" disabled={collab.busy || !url.trim()}>Save repo</Button></div>
  </form>;
}

function RepoRow({ collab, repo, change }: { collab: Collab; repo: ProjectRepo; change: () => void }) {
  const confirm = useConfirm();
  const onThis = holders(collab.data?.repoGrants ?? [], (g) => g.repoUrl === repo.url);
  const menu: MenuItem[] = [
    { label: "Copy link", onClick: () => void collab.copy(repo.url, "Copied.") },
    { label: "Change repo", disabled: collab.busy, onClick: change },
    "sep", { label: "Remove", danger: true, disabled: collab.busy, onClick: async () => {
      if (await confirm({ title: "Take the repo off this project?", body: `The project just stops naming it.${keepWords(onThis)}`, yes: "Remove", danger: true })) void saveRepo(collab, null);
    } },
  ];
  return <div className="list-row pc-link pc-repo" data-ctx="" onContextMenu={(e) => openMenu(e, menu, `${repo.owner}/${repo.name}`)}>
    <GitBranch size={16} className="muted" aria-hidden="true" />
    <a className="list-row-main pc-link-title" href={repo.url} target="_blank" rel="noopener noreferrer">
      <span className="list-row-title">{repo.owner}/{repo.name}</span><span className="list-row-meta">{repo.github ? "Repo" : `Repo on ${repo.host}`}</span></a>
    <div className="row-acts"><Menu label="More for the repo" items={menu} align="end" /></div>
  </div>;
}

/** A modal over the project page: the shared Dialog (components/Dialog.tsx; header pinned while the body scrolls; the X,
 *  Escape, a press on the dark area or a swipe down on a phone closes it, unless a save is out) in Project Collab's size. */
export function Modal({ label, icon, close, busy, wide, footer, children }: { label: string; icon: ReactNode; close: () => void; busy?: boolean; wide?: boolean; footer?: ReactNode; children: ReactNode }) {
  return <Dialog title={label} label={label} icon={icon} onClose={close} busy={busy} footer={footer} className={`pc-dialog${wide ? " pc-wide" : ""}`} bodyClassName="pc-dialog-body">
    {children}
  </Dialog>;
}

function ShareDialog({ collab, close }: { collab: Collab; close: () => void }) {
  const [viewing, setViewing] = useState<SharedFile | null>(null);
  return <Modal label="Share Project" icon={<Share2 size={15} />} close={close} busy={collab.busy}>
    {collab.data ? <>
      {!collab.stale && <ProjectMessageShare key={collab.project} project={collab.project} projectRef={collab.ref} />}
      <ShareOn collab={collab} data={collab.data} />
      <ShareLinkSettings collab={collab} share={collab.data.share} base={collab.data.shareBase ?? window.location.origin} blocked={collab.data.shareBlocked ?? null} />
      <CollaboratorSignIn collab={collab} share={collab.data.share} />
      <FoldersAndFiles collab={collab} data={collab.data} view={setViewing} />
      {has("projectAi") && !collab.stale && <OpenInAi collab={collab} />}
      <BridgeKeys collab={collab} keys={collab.data.bridgeKeys} repo={collab.data.repo} />
    </> : <Pending collab={collab} />}
    {viewing && <FilePreview collab={collab} file={viewing} close={() => setViewing(null)} />}
  </Modal>;
}

/** "Share on": which of this OS's web addresses for sharing the link, the connect codes and the setup lines use. Shown
 *  only when there's more than one to pick from (Settings → Web addresses for sharing). */
function ShareOn({ collab, data }: { collab: Collab; data: ProjectCollab }) {
  const all = data.shareAddresses ?? [];
  if (all.length < 2) return null;
  const value = all.some((a) => a.origin === data.shareBase) ? data.shareBase! : all[0].origin;
  return <section className="pc-share-on">
    <Sec level={3} label="Share On" help="The web address this project’s link and new connect codes use. Links and codes already sent keep working. An address that didn’t pass its last check can’t be picked until it does." />
    <label className="field"><span className="sr-only">Web address</span>
      <select className="select" value={value} disabled={collab.busy} onChange={(e) => void collab.save(
        () => put<{ shareBase: string | null; shareAddresses: ShareChoice[] }>(collab.base + "/share-address", { address: e.target.value }),
        "Couldn’t change the address.", (current, next) => ({ ...current, ...next }))}>
        {all.map((a) => <option key={a.origin} value={a.origin} disabled={a.usable === false}>
          {(a.label === a.host ? a.host : `${a.label} · ${a.host}`) + (a.usable === false ? ` (${STATE_WORDS[a.state].toLowerCase()})` : "")}</option>)}
      </select>
    </label>
  </section>;
}

const dayOf = (iso: string | null) => {
  if (!iso) return "";
  const at = new Date(iso);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
};
const endOfDay = (day: string) => new Date(`${day}T23:59:59`).toISOString();
const today = () => dayOf(new Date().toISOString());

function ShareLinkSettings({ collab, share, base, blocked }: { collab: Collab; share: ProjectShare | null; base: string; blocked: string | null }) {
  const { d } = useStore();
  const confirm = useConfirm();
  const [selected, setSelected] = useState<Partial<ShareOptions>>({});
  const [ends, setEnds] = useState<string | null>(null);
  const [picking, setPicking] = useState(false), picksId = useId();
  const options = { ...SHARE_DEFAULTS, ...Object.fromEntries(SHARE_SECTIONS.map((s) => [s, selected[s] ?? share?.[s] ?? SHARE_DEFAULTS[s]])) };
  const enabled = !!share?.enabled;
  const expired = !!share?.expiresAt && Date.parse(share.expiresAt) <= Date.now();
  // no usable web address for sharing (every one failed its last check): no link is made, the sentence says why
  const link = enabled && share && !blocked ? shareUrl(share.token, base) : "";
  const savedDay = dayOf(share?.expiresAt ?? null), day = ends ?? savedDay;
  const dirty = SHARE_SECTIONS.some((s) => selected[s] !== undefined && options[s] !== (share?.[s] ?? SHARE_DEFAULTS[s])) || day !== savedDay;

  // the address is read again as the link is copied, so a window left open honours a check done since (review round 2)
  async function copyFresh() {
    const fresh = await collab.load();
    if (!fresh) return void toast(d, "Couldn’t check the web address just now. Try again.", true);
    if (fresh.shareBlocked) return void toast(d, fresh.shareBlocked, true);
    if (!fresh.share?.enabled) return void toast(d, "The share link is off now.", true);
    await collab.copy(shareUrl(fresh.share.token, fresh.shareBase ?? window.location.origin), "Copied.");
  }

  async function apply(on: boolean, rotate = false) {
    const saved = await collab.save(() => put<ProjectShare>(collab.base + "/share", {
      ...options, enabled: on, rotate, ...(day !== savedDay && { expiresAt: day ? endOfDay(day) : null }),
    }), "Couldn’t save the share link.", (current, next) => ({ ...current, share: next }));
    if (saved) { setSelected({}); setEnds(null); }
  }

  // who has access (the link, on or off), what they see, how to change it, how to stop (the switch, or a new link)
  async function turn(on: boolean) {
    if (!on && !await confirm({ title: "Turn off the share link?", body: `Anyone with it loses access to this project’s page right away${has("projectAi") ? ", and so does anyone who opens it in ChatGPT or Claude" : ""}. Turning it back on brings the same link back.`, yes: "Turn off", danger: true })) return;
    void apply(on);
  }
  const included = sectionsHere().filter((s) => options[s]);
  return <section className="pc-share-settings" tabIndex={-1} data-autofocus="">
    <Sec level={3} label="Share Link" right={<>{expired && <span className="chip signal">Ended</span>}
      <Switch checked={enabled} disabled={collab.busy} label="Share link" onChange={(on) => void turn(on)} /></>} />
    <p className="pc-say">Anyone with this link can view the project brief and the parts you choose. It works without an OS sign-in.</p>
    {enabled && (blocked ? <p className="pc-note pc-repo-caution" role="note">{blocked}</p> : <div className="pc-share-link">
      <code>{link}</code>
      <Button size="sm" icon={<Copy size={13} />} onClick={() => void copyFresh()}>Copy link</Button>
      <Menu label="More for the link" align="end" items={[
        { label: "Preview", onClick: () => window.open(link, "_blank", "noopener,noreferrer") },
        { label: "Make new link", danger: true, disabled: collab.busy, onClick: async () => {
          if (await confirm({ title: "Make a new link?", body: "The current link stops working. Anyone who has it loses access until you send them the new one.", yes: "Make new link", danger: true })) void apply(true, true);
        } },
      ]} />
    </div>)}
    <div className="pc-fold">
      <FoldButton open={picking} onToggle={setPicking} label="On the page" controls={picksId} />
      {!picking && <p className="pc-say">{included.length ? included.map((s) => SECTION_LABELS[s]).join(", ") : "Only the project brief"}</p>}
      {picking && <fieldset id={picksId} className="pc-share-options" disabled={collab.busy}>
        <legend className="sr-only">On the page</legend>
        {sectionsHere().map((option) => <label className="pc-check" key={option}>
          <input type="checkbox" checked={options[option]} onChange={(e) => setSelected({ ...selected, [option]: e.target.checked })} /> {SECTION_LABELS[option]}
        </label>)}
      </fieldset>}
      {options.showNote && <p className="pc-say">Where we left off also goes to collaborators’ AI handoffs.</p>}
    </div>
    <div className="pc-ends">
      <label className="field"><span className="label">Link ends</span>
        <input className="input" type="date" min={today()} value={day} disabled={collab.busy} onChange={(e) => setEnds(e.target.value)} /></label>
      {day && <Button kind="ghost" size="sm" disabled={collab.busy} onClick={() => setEnds("")}>No end date</Button>}
      {enabled && dirty && <Button kind="primary" size="sm" className="pc-ends-save" disabled={collab.busy} onClick={() => void apply(true)}>Save changes</Button>}
    </div>
    {expired && <p className="pc-say">This link has ended. Pick a later date or clear it, then save.</p>}
    {!enabled && dirty && <p className="pc-say">Your picks are saved when you turn the link on.</p>}
  </section>;
}

function CollaboratorSignIn({ collab, share }: { collab: Collab; share: ProjectShare | null }) {
  const { d } = useStore();
  const confirm = useConfirm();
  const [pin, setPin] = useState("");
  const on = !!share?.collaboratorEnabled, hasPin = !!share?.hasPin;
  const send = (fields: Record<string, unknown>, message: string) => collab.save(
    () => put<ProjectShare>(collab.base + "/share", { enabled: !!share?.enabled, ...fields }), message,
    (current, next) => ({ ...current, share: next }));
  async function turn(next: boolean) {
    if (!next && !await confirm({ title: "Turn off collaborator sign-in?", body: "People with the PIN can’t sign in to work on tasks, send files or comment until you turn it back on. The link itself stays as it is.", yes: "Turn off", danger: true })) return;
    void send({ collaboratorEnabled: next }, "Couldn’t change collaborator sign-in.");
  }
  // who has access (sign-in on or off), what they can do, how to change it (the PIN), how to stop (the switch, Clear PIN)
  return <section className="pc-bridge">
    <Sec level={3} label="Collaborator Sign-In" right={share ? <Switch checked={on} disabled={collab.busy || (!hasPin && !on)} label="Collaborator sign-in"
      title={hasPin ? undefined : "Set a PIN first"} onChange={(next) => void turn(next)} /> : undefined} />
    <p className="pc-say">People with the link and this PIN can sign in on the page to work on tasks, add files to Shared / Inbox, post comments and leave tester notes. Your build check results stay yours.</p>
    {!share ? <EmptyLine>Turn on the link first.</EmptyLine> : <>
      <form className="pc-key-form" onSubmit={async (e) => {
        e.preventDefault();
        if (await send({ pin }, "Couldn’t save the PIN.")) { setPin(""); toast(d, "PIN saved."); }
      }}>
        <label className="field"><span className="label">{hasPin ? "New PIN" : "PIN"}</span>
          <input className="input" type="password" autoComplete="new-password" minLength={6} maxLength={64} required placeholder="6 or more characters" value={pin} onChange={(e) => setPin(e.target.value)} /></label>
        <Button type="submit" disabled={collab.busy || pin.length < 6}>{hasPin ? "Change PIN" : "Set PIN"}</Button>
        {hasPin && <Button kind="ghost" danger disabled={collab.busy} onClick={async () => {
          if (await confirm({ title: "Clear the PIN?", body: "Everyone signed in with it is signed out and sign-in turns off.", yes: "Clear PIN", danger: true })) void send({ clearPin: true }, "Couldn’t clear the PIN.");
        }}>Clear PIN</Button>}
      </form>
      <p className="pc-say">{hasPin ? "A PIN is set. It’s never shown again; changing it signs everyone out." : "No PIN yet. Set one, then turn sign-in on."}</p>
    </>}
  </section>;
}

function FoldersAndFiles({ collab, data, view }: { collab: Collab; data: ProjectCollab; view: (file: SharedFile) => void }) {
  const saved = data.share?.folders ?? [];
  const [picked, setPicked] = useState<string[] | null>(null);
  const [publishing, setPublishing] = useState<SharedFile | null>(null);
  const [listed, setListed] = useState(false), listId = useId();
  const live = new Map((data.previews ?? []).filter((row) => row.state === "live").map((row) => [`${row.folder}/${row.file}`, row]));
  const folders = picked ?? saved;
  const dirty = picked !== null && [...picked].sort().join("\n") !== [...saved].sort().join("\n");
  const groups = new Map<string, SharedFile[]>();
  for (const file of data.sharedFiles) groups.set(file.folder, [...groups.get(file.folder) ?? [], file]);
  const fileUrl = (file: SharedFile, inline = false) => `${collab.base}/shared-file?path=${encodeURIComponent(file.path)}${inline ? "&inline=1" : ""}`;
  async function saveFolders() {
    const next = await collab.save(() => put<ProjectShare>(collab.base + "/share", { enabled: !!data.share?.enabled, folders }),
      "Couldn’t save the folders.");
    if (next) setPicked(null);
  }
  const livePreviews = data.sharedFiles.filter((file) => live.has(file.path)).length;
  return <section className="pc-bridge">
    <Sec level={3} label="Folders & Files" />
    <p className="pc-say">Shared is always included. Tick other project folders to share their files too, one level of subfolders deep.</p>
    {data.folderChoices.length > 0 && <fieldset className="pc-share-options" disabled={collab.busy || !data.share}>
      <legend className="sr-only">Also share</legend>
      {data.folderChoices.map((choice) => <label className={`pc-check${choice.blocked ? " pc-blocked" : ""}`} key={choice.name}>
        <input type="checkbox" disabled={choice.blocked} checked={!choice.blocked && folders.includes(choice.name)}
          onChange={(e) => setPicked(e.target.checked ? [...folders, choice.name] : folders.filter((name) => name !== choice.name))} />
        <span>{choice.name}{choice.blocked && <span className="dim"> · {choice.why ?? "Always private"}</span>}</span>
      </label>)}
    </fieldset>}
    {!data.share && <p className="pc-say">Turn on the link to choose folders.</p>}
    {dirty && <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" onClick={() => setPicked(null)}>Cancel</Button>
      <Button kind="primary" size="sm" disabled={collab.busy} onClick={() => void saveFolders()}>Save folders</Button></div>}
    {groups.size ? <div className="pc-fold">
      <FoldButton open={listed} onToggle={setListed} label={`${data.sharedFiles.length} shared file${data.sharedFiles.length === 1 ? "" : "s"}`} controls={listId}
        count={livePreviews ? `${livePreviews} live preview${livePreviews === 1 ? "" : "s"}` : undefined} />
      {listed && <div id={listId}>{[...groups].map(([folder, files]) => <div key={folder} className="pc-file-group">
        <div className="pc-meta">{folderLabel(folder)}</div>
        <ul className="pc-list">{files.map((file) => <SharedFileRow key={file.path} collab={collab} file={file} href={fileUrl(file)} live={live.get(file.path) ?? null}
          canPublish={!!data.previewConfigured && isHtmlName(file.name)} view={() => view(file)} publish={() => setPublishing(file)} />)}</ul>
      </div>)}</div>}
    </div> : <EmptyLine>No shared files yet. Put files in the project’s Shared folder.</EmptyLine>}
    {publishing && <PublishPreviewDialog collab={collab} file={publishing} close={() => setPublishing(null)} />}
  </section>;
}

const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** One shared file: press it to look at it. A web page can be published to a private link of its own; while that's live,
 *  its row says until when, and its menu has the link and Take down. */
function SharedFileRow({ collab, file, href, live, canPublish, view, publish }: {
  collab: Collab; file: SharedFile; href: string; live: ProjectPreview | null; canPublish: boolean; view: () => void; publish: () => void;
}) {
  const confirm = useConfirm();
  async function takeDown() {
    if (!live || !await confirm({ title: `Take down the preview of ${file.name}?`, body: "The link stops working for everyone right away.", yes: "Take down", danger: true })) return;
    void collab.save(() => del<ProjectPreview>(`${collab.base}/previews/${encodeURIComponent(live.token)}`), "Couldn’t take the preview down. Try again.");
  }
  const big = file.size > PREVIEW_MAX;
  const menu: MenuItem[] = [
    ...(live ? [{ label: "Copy preview link", onClick: () => void collab.copy(live.url, "Copied.") }, { label: "Open live preview", onClick: () => { window.open(live.url, "_blank", "noopener,noreferrer"); } }] : []),
    ...(!live && canPublish ? [{ label: "Publish preview", disabled: collab.busy || big, note: big ? "Pages over 8 MB can’t be published" : "To a private link", onClick: publish }] : []),
    ...(live ? ["sep" as const, { label: "Take down", danger: true, disabled: collab.busy, onClick: () => void takeDown() }] : []),
  ];
  const words = <><span className="list-row-title">{file.name}</span><span className="list-row-meta">{KIND_LABELS[file.kind]} · {bytes(file.size)}</span></>;
  return <li className="list-row flush pc-file-row">
    {file.kind === "file" ? <span className="list-row-main">{words}</span> : <button type="button" className="list-row-main pc-file-open" aria-label={`View ${file.name}`} onClick={view}>{words}</button>}
    {live && <span className="chip signal">Live until {dayLabel(live.until)}</span>}
    <div className="row-acts">
      <a className="icon-btn" href={href} download={file.name} aria-label={`Download ${file.name}`} title="Download"><Download size={14} /></a>
      {menu.length > 0 && <Menu label={`More for ${file.name}`} items={menu} align="end" />}
    </div>
  </li>;
}

function PublishPreviewDialog({ collab, file, close }: { collab: Collab; file: SharedFile; close: () => void }) {
  const { d } = useStore();
  const [label, setLabel] = useState(`${collab.name || "Project"} — ${file.name}`.slice(0, 120));
  const [days, setDays] = useState<number>(PREVIEW_DAYS_DEFAULT);
  const [interactive, setInteractive] = useState(true), [pin, setPin] = useState(true);
  async function publish() {
    const done = await collab.save(() => post<ProjectPreview>(`${collab.base}/previews`, {
      folder: file.folder, file: file.name, label: label.trim(), days, interactive, pinLink: pin,
    }), "Couldn’t publish the preview. Try again.");
    if (done) {
      const copied = await copyText(done.url);
      toast(d, copied ? "Preview is live. Link copied." : "Preview is live.");
      close();
    }
  }
  const form = useId();
  return <Modal label="Publish Preview" icon={<Globe size={15} />} close={close} busy={collab.busy} footer={<>
    <Button kind="ghost" disabled={collab.busy} onClick={close}>Cancel</Button>
    <Button kind="primary" type="submit" form={form} disabled={collab.busy || !label.trim()}>Publish preview</Button>
  </>}>
    <form id={form} className="pc-log-form" onSubmit={(e) => { e.preventDefault(); void publish(); }}>
      <p className="pc-say">Publishes only this one file to a private link. The rest of your project stays private.</p>
      <label className="field"><span className="label">Title</span>
        <input className="input" required maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} /></label>
      <label className="field"><span className="label">Keep live for</span>
        <select className="select" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {PREVIEW_DAYS.map((n) => <option key={n} value={n}>{n} days</option>)}
        </select></label>
      <label className="pc-check"><input type="checkbox" checked={interactive} onChange={(e) => setInteractive(e.target.checked)} /> Interactive page (buttons and tools run in a sealed box)</label>
      <label className="pc-check"><input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} /> Pin link on project so teammates can copy it</label>
    </form>
  </Modal>;
}

/** A shared file, opened in the OS's one viewer (components/MediaViewer.tsx: Close top right, Escape, the dark area, a
 *  swipe down), its details beside it. Pictures, video and sound are the viewer's own; a PDF or a page shows in a frame
 *  on paper in its place (a page in a sealed box). Over the Share window it goes over it and closes alone. */
function FilePreview({ collab, file, close }: { collab: Collab; file: SharedFile; close: () => void }) {
  const raw = `${collab.base}/shared-file?path=${encodeURIComponent(file.path)}&inline=1`;
  const download = `${collab.base}/shared-file?path=${encodeURIComponent(file.path)}`;
  const own = file.kind === "image" || file.kind === "video" || file.kind === "audio";
  const stage = file.kind === "pdf" ? <iframe className="pc-preview-frame" src={raw} title={file.name} />
    : file.kind === "html" ? <iframe className="pc-preview-frame" src={raw} title={file.name} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" />
    : own ? undefined : <p className="muted pc-preview-none">No preview for this kind of file. Download it to open it.</p>;
  return <MediaViewer items={[{ kind: own ? file.kind as "image" | "video" | "audio" : "other", src: raw, name: file.name }]} index={0} onIndex={() => {}} onClose={close} stage={stage}>
    <div className="display lb-title">{file.name}</div>
    <dl className="kv">
      <dt>Folder</dt><dd className="mono">{folderLabel(file.folder)}</dd>
      <dt>Kind</dt><dd>{KIND_LABELS[file.kind]}</dd>
      <dt>Size</dt><dd className="mono">{bytes(file.size)}</dd>
    </dl>
    {file.kind === "html" && <p className="muted pc-note">This interactive page runs in a sealed box: it can’t reach the internet, your sign-in or the rest of the OS.</p>}
    <div className="pc-form-actions"><a className="btn sm" href={download} download={file.name}><Download size={13} /> Download</a></div>
  </MediaViewer>;
}

type InviteResult = { ok: boolean; state: RepoGrant["state"]; message: string; manualUrl: string | null };
type NewKey = { key: string; record: BridgeKeyInfo; repoInvite?: InviteResult };
const shellWord = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
const INVITE_WORDS: Record<RepoGrant["state"], string> = {
  sending: "Repo invite being sent", invited: "Invited to the repo", member: "On the repo", unconfirmed: "Repo access not confirmed", failed: "Repo invite didn’t go",
  removed: "Taken off the repo", "remove-failed": "May still be on the repo", replaced: "Repo access moved to a newer invite",
};
/** The exact access GitHub confirmed, never rounded to the one asked for, and said when it isn't what was asked. */
const grantLine = (g: RepoGrantInfo) => `${INVITE_WORDS[g.state]}: ${g.login}${g.confirmed ? ` (${GH_ROLE_WORDS[g.confirmed]}${g.confirmed !== g.asked ? `; asked for ${g.asked}` : ""})` : ""} · ${g.owner}/${g.name} · ${ago(g.at)}`;
/** Not sure what GitHub holds: the invite was being sent, or its answer couldn't be confirmed. */
const unsure = (g: RepoGrantInfo) => g.state === "sending" || g.state === "unconfirmed";
/** Grants whose person may still have access through a key that's gone, a repo the project no longer names, or a
 *  removal that didn't finish: listed on their own so the way to take them off is never hidden. */
const leftBehind = (g: RepoGrantInfo, repo: ProjectRepo | null) => g.holding
  && (g.state === "remove-failed" || unsure(g) || (!g.keyActive && !g.replacedBy) || !repo || repo.url.toLowerCase() !== g.repoUrl.toLowerCase());

/** Whether this OS can send GitHub invites to the project's repo, and what each kind of key would get. Asked once when
 *  the Share window opens with a GitHub repo. */
function useRepoAccess(collab: Collab, repo: ProjectRepo | null) {
  const [access, setAccess] = useState<RepoAccess | null>(null);
  const url = repo?.github ? repo.url : null;
  useEffect(() => {
    if (!url) return;
    let live = true;
    setAccess(null);
    api<RepoAccess>(collab.base + "/repo-access").then((a) => { if (live) setAccess(a); })
      .catch(() => { if (live) setAccess({ gh: "signed-out", message: "Couldn’t check this OS’s GitHub sign-in.", offer: null, why: "Couldn’t check this OS’s GitHub sign-in.", repoId: null }); });
    return () => { live = false; };
  }, [collab.base, url]);
  return url ? access : null;
}

/** What the OS did on GitHub, in plain words, with GitHub's own page when it couldn't. */
function InviteNote({ result }: { result: InviteResult }) {
  return <div className={`pc-invite-note${result.ok ? "" : " pc-invite-failed"}`} role="status">
    <p>{result.message}</p>
    {!result.ok && result.manualUrl && <a className="btn sm" href={result.manualUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Open GitHub’s invite page</a>}
  </div>;
}

/** Take one grant's person off the repo that grant went to. `confirmShared`: another key relies on it and the owner said so. */
async function removeGrant(collab: Collab, grant: RepoGrantInfo, confirmShared: boolean) {
  return collab.save(() => post<{ grant: RepoGrantInfo; repoInvite: InviteResult }>(`${collab.base}/repo-grants/${grant.id}/remove`,
    { folder: collab.data?.folder, ...(confirmShared && { confirmShared: true }) }), "Couldn’t take them off the repo.");
}
/** Read back what GitHub holds for one record (nothing on GitHub changes). */
async function checkGrant(collab: Collab, grant: RepoGrantInfo) {
  return collab.save(() => post<{ grant: RepoGrantInfo; repoInvite: InviteResult }>(`${collab.base}/repo-grants/${grant.id}/check`,
    { folder: collab.data?.folder }), "Couldn’t check GitHub.");
}
/** An invite refused because the person already has access on GitHub: what's there, for the owner to say go ahead. */
const existingOf = (error: unknown): ExistingAccess | null =>
  error instanceof ApiError && error.status === 409 && error.data?.existing?.role ? error.data.existing as ExistingAccess : null;
function ExistingNote({ existing, busy, go, cancel }: { existing: ExistingAccess; busy: boolean; go: () => void; cancel: () => void }) {
  return <div className="pc-key-step pc-key-attention pc-repo-existing" role="group" aria-label={`${existing.login} already has access`}>
    <p>{existing.words}</p>
    <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" onClick={cancel}>Cancel</Button>
      <Button kind="primary" size="sm" disabled={busy} onClick={go}>Go ahead</Button></div>
  </div>;
}

/** "Still has repo access": people the OS gave GitHub access to who may still have it with nothing else here to show it. */
function RepoLeft({ collab, grants, report }: { collab: Collab; grants: RepoGrantInfo[]; report: (result: InviteResult) => void }) {
  if (!grants.length) return null;
  return <div className="pc-invite-note pc-invite-failed pc-repo-left" role="region" aria-label="Still has repo access">
    <strong>Still has repo access</strong>
    <ul className="pc-list">{grants.map((g) => <RepoLeftRow key={g.id} collab={collab} grant={g} report={report} />)}</ul>
  </div>;
}
function RepoLeftRow({ collab, grant, report }: { collab: Collab; grant: RepoGrantInfo; report: (result: InviteResult) => void }) {
  const confirm = useConfirm();
  const shared = grant.sharedWith.length > 0;
  async function take() {
    if (!await confirm({ title: `Take ${grant.login} off ${grant.owner}/${grant.name}?`,
      body: shared ? `${grant.sharedWith.join(" and ")} also ${grant.sharedWith.length > 1 ? "use" : "uses"} that access: it goes for them too.` : "They lose access to the repo on GitHub.",
      yes: "Take off", danger: true })) return;
    const done = await removeGrant(collab, grant, shared);
    if (done) { report(done.repoInvite); void collab.load(); }
  }
  async function look() {
    const done = await checkGrant(collab, grant);
    if (done) { report(done.repoInvite); void collab.load(); }
  }
  return <li className="pc-key-row">
    <p className="pc-meta">{grant.login} · {grant.owner}/{grant.name} · from {grant.keyLabel}’s key{grant.keyActive ? "" : " (revoked)"}</p>
    {grant.attention && <p>{grant.attention}</p>}
    {shared && <p className="pc-meta">{grant.sharedWith.join(" and ")} also {grant.sharedWith.length > 1 ? "use" : "uses"} it.</p>}
    <div className="pc-form-actions">
      {(unsure(grant) || grant.state === "remove-failed") && <Button size="sm" disabled={collab.busy} onClick={() => void look()}>Check again</Button>}
      <Button kind={unsure(grant) ? "ghost" : "default"} size="sm" danger disabled={collab.busy} onClick={() => void take()}>{grant.state === "remove-failed" ? "Try again" : "Take them off the repo"}</Button>
      <a className="btn ghost sm" href={grant.accessUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Open GitHub’s access page</a>
    </div>
  </li>;
}

function BridgeKeys({ collab, keys, repo }: { collab: Collab; keys: BridgeKeyInfo[]; repo: ProjectRepo | null }) {
  const { d } = useStore();
  const [label, setLabel] = useState(""), [role, setRole] = useState<BridgeRole>("viewer");
  const [github, setGithub] = useState(""), [invite, setInvite] = useState(false);
  const [fresh, setFresh] = useState<NewKey | null>(null);
  const [making, setMaking] = useState(false);
  const [result, setResult] = useState<InviteResult | null>(null);
  const [existing, setExisting] = useState<ExistingAccess | null>(null);
  // the automatic invite is its own switch (projectRepoInvites): off, the OS never asks GitHub anything from here
  const invites = has("projectRepoInvites");
  const access = useRepoAccess(collab, invites ? repo : null);
  const offer = access?.offer ?? null;
  const grants = collab.data?.repoGrants ?? [];
  const path = collab.base + "/bridge-keys";
  const active = keys.filter((key) => !key.revokedAt);
  const user = github.trim().replace(/^@/, ""), userOk = GITHUB_USER.test(user);
  // the same person already on the repo through another invite: say what this one changes
  const already = invite && userOk ? grants.find((g) => g.holding && g.login.toLowerCase() === user.toLowerCase() && repo && g.repoUrl === repo.url) : undefined;
  async function add(confirmExisting?: string) {
    const send = invite && offer && repo
      ? { inviteRepo: true, github: github.trim(), repo: repo.url, repoId: access?.repoId, folder: collab.data?.folder, access: offer[role].access, ...(confirmExisting && { confirmExisting }) } : {};
    setExisting(null);
    const created = await collab.save(() => post<NewKey>(path, { label, role, ...send }),
      "Couldn’t create an access key.", (current, next) => ({ ...current, bridgeKeys: [next.record, ...current.bridgeKeys] }),
      (error) => { const e = existingOf(error); if (e) setExisting(e); return !!e; });
    if (created) { setMaking(false); setFresh(created); setResult(created.repoInvite ?? null); setLabel(""); setGithub(""); setInvite(false); void collab.load(); }
  }
  const name = collab.project + "-project";
  const script = '"$HOME/.local/bin/bwos-project-mcp.mjs"';
  const bridgeOrigin = collab.data?.shareBase ?? window.location.origin;
  // BWOS_BRIDGE_APP: which app is writing, so the owner's "added by" line can say "Robin’s Claude Code" (shown as reported)
  const env = (app: string) => `BWOS_BRIDGE_URL=${shellWord(bridgeOrigin)} BWOS_BRIDGE_KEY=${shellWord(fresh?.key ?? "")} BWOS_BRIDGE_APP=${shellWord(app)}`;
  const hermes = `hermes mcp add ${name} --command node --env ${env("Hermes")} --args ${script}`;
  const codex = `codex mcp add ${name} --env BWOS_BRIDGE_URL=${shellWord(bridgeOrigin)} --env BWOS_BRIDGE_KEY=${shellWord(fresh?.key ?? "")} --env BWOS_BRIDGE_APP=${shellWord("Codex")} -- node ${script}`;
  const claude = `claude mcp add ${name} -e BWOS_BRIDGE_URL=${shellWord(bridgeOrigin)} -e BWOS_BRIDGE_KEY=${shellWord(fresh?.key ?? "")} -e BWOS_BRIDGE_APP=${shellWord("Claude Code")} -- node ${script}`;
  // another person's OS pastes this into Projects → Connect Project (src/lib/connected-projects.ts). It points at the
  // project's web address for sharing when the OS has one (Share on; Settings → Web addresses for sharing: an https
  // origin in front of a bridge-only proxy, deploy/bridge-only-caddy), else at the address this OS is open on
  const connectCode = fresh && !collab.data?.shareBlocked ? makeConnectCode({ url: bridgeOrigin, key: fresh.key, projectName: collab.name, ownerLabel: OWNER }) : "";
  // the address is read again as the code is copied, so a window left open honours a check done since (review round 2)
  async function copyCode() {
    if (!fresh) return;
    const now = await collab.load();
    if (!now) return void toast(d, "Couldn’t check the web address just now. Try again.", true);
    if (now.shareBlocked) return void toast(d, now.shareBlocked, true);
    const url = now.shareBase ?? window.location.origin;
    await collab.copy(makeConnectCode({ url, key: fresh.key, projectName: collab.name, ownerLabel: OWNER }), "OS connect code copied. They paste it into Projects → Connect Project.");
  }
  // never issue a new key over a public plaintext http browser session, and never emit a public http connect code
  const publicHttpSession = window.location.protocol === "http:" && !isLocalHostname(window.location.hostname);
  const plainPublic = !collab.data?.shareBase && publicHttpSession;
  // every web address for sharing failed its last check: no connect code and no setup lines (they'd carry an address
  // that doesn't work, or one this OS shouldn't hand out), only the key itself and why
  const blocked = collab.data?.shareBlocked ?? null;

  // who has access (the keys), what each can do, how to change it (a new key, an invite), how to stop (Revoke on each)
  return <section className="pc-bridge">
    <Sec level={3} label="Agent Bridge Keys" right={!fresh && !making && <Button size="sm" icon={<Plus size={13} />} aria-expanded={false} onClick={() => setMaking(true)}>New key</Button>} />
    <p className="pc-say">Give an agent or another person’s OS access to this project. Viewers can read, including the AI handoff. Collaborators can also add links, work on tasks, log decisions, post comments and send build checks.</p>
    {active.length ? <ul className="pc-list pc-key-list">{active.map((key) => <KeyRow key={key.id} collab={collab} record={key} repo={repo} offer={offer} repoId={access?.repoId ?? null}
      grants={grants.filter((g) => g.keyId === key.id || g.replacedBy === key.id)}
      report={setResult} revoked={() => { if (fresh?.record.id === key.id) setFresh(null); }} />)}</ul> : !making && !fresh && <p className="pc-say">No active keys.</p>}
    {!invites && repo?.github && repo.accessUrl && <div className="pc-invite-note" role="note">
      <p>Who can open {repo.owner}/{repo.name} is managed on GitHub’s own page.</p>
      <a className="btn sm" href={repo.accessUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Open GitHub’s access page</a>
    </div>}
    {invites && repo?.github && access && !offer && <div className="pc-invite-note" role="note">
      <p>{access.why ?? access.message} You can add people on GitHub’s own page.</p>
      {repo.accessUrl && <a className="btn sm" href={repo.accessUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Open GitHub’s invite page</a>}
    </div>}
    {invites && <RepoLeft collab={collab} grants={grants.filter((g) => leftBehind(g, repo))} report={setResult} />}
    {!fresh && making && <form className={`pc-key-form pc-key-form-bridge${repo?.github && offer ? " has-invite" : ""}`} onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <label className="field"><span className="label">Name</span><input className="input" required autoFocus placeholder="e.g. Robin" maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} /></label>
      <div className="field"><span className="label">Access</span><Seg label="Access" value={role} onChange={setRole} options={[{ id: "viewer", label: "Viewer" }, { id: "collaborator", label: "Collaborator" }]} /></div>
      {repo?.github && offer && <div className="pc-repo-invite">
        <label className="pc-check"><input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} /> Also invite them to the project’s private repo</label>
        {invite && <label className="field"><span className="label">Their GitHub user name</span>
          <input className="input" required autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={40} placeholder="e.g. robin-dev" value={github} onChange={(e) => setGithub(e.target.value)} /></label>}
        <p className={offer.viewer.access === "write" ? "pc-note pc-repo-caution" : "muted pc-note"}>{offer[role].line}</p>
        {already && <p className="pc-note pc-repo-caution">GitHub already gives {already.login} {already.confirmed ? GH_ROLE_WORDS[already.confirmed] : "some"} access on {already.owner}/{already.name} (from {already.keyLabel}’s key).
          {already.kind === "organization" && already.confirmed !== offer[role].access ? ` Sending this invite changes it to ${offer[role].access}.` : ""}</p>}
      </div>}
      {existing && <ExistingNote existing={existing} busy={collab.busy} go={() => void add(existing.role)} cancel={() => setExisting(null)} />}
      {publicHttpSession && <p className="pc-note pc-repo-caution" role="note">Open your OS over https (or from your home network/tailnet) before creating a new access key so it never crosses the internet in plaintext.</p>}
      <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" onClick={() => { setMaking(false); setExisting(null); }}>Cancel</Button>
        <Button size="sm" type="submit" disabled={publicHttpSession || collab.busy || !label.trim() || (invite && !userOk)}>Make key</Button></div>
    </form>}
    {result && !fresh && <InviteNote result={result} />}
    {fresh && <div className="pc-key-reveal" role="status">
      <strong>Access key for {fresh.record.label}</strong><p className="pc-say">Copy this key now. It’s shown only once. Running an OS of their own? Send them the OS connect code: they paste it into Projects → Connect Project.</p>
      <code>{fresh.key}</code>
      {result && <InviteNote result={result} />}
      <div className="pc-form-actions">
        {blocked
          ? <p className="pc-note pc-repo-caution" role="note">{blocked}</p>
          : plainPublic
          ? <p className="pc-note pc-repo-caution" role="note">No OS connect code here: this OS is open over plain http at an internet address, so the key in it would travel unprotected. Open the OS over https, or add a web address in Settings → Web addresses for sharing, then make a new key.</p>
          : <Button kind="primary" size="sm" icon={<Copy size={13} />} onClick={() => void copyCode()}>Copy OS connect code</Button>}
        <Button size="sm" icon={<Copy size={13} />} onClick={() => void collab.copy(fresh.key, "Key copied.")}>Copy key</Button>
        {!blocked && <Menu label="Copy the setup for an agent’s app" text="Copy setup for" size="sm" items={[
          { label: "Claude Code", onClick: () => void collab.copy(claude, "Claude Code setup copied.") },
          { label: "Hermes", onClick: () => void collab.copy(hermes, "Hermes setup copied.") },
          { label: "Codex", onClick: () => void collab.copy(codex, "Codex setup copied.") },
        ]} />}
        <Button kind="ghost" size="sm" onClick={() => { setFresh(null); setResult(null); }}>Done</Button>
      </div>
    </div>}
  </section>;
}

/** One active key: its person, their GitHub access (and anything that needs a look), invite later or change the access,
 *  and revoke (with "Also remove them from the repo"). */
function KeyRow({ collab, record, repo, offer, repoId, grants, report, revoked }: {
  collab: Collab; record: BridgeKeyInfo; repo: ProjectRepo | null; offer: RepoAccess["offer"]; repoId: number | null; grants: RepoGrantInfo[];
  report: (result: InviteResult) => void; revoked: () => void;
}) {
  const confirm = useConfirm();
  const [step, setStep] = useState<"invite" | null>(null);
  const [existing, setExisting] = useState<{ access: ExistingAccess; login: string } | null>(null);
  const [github, setGithub] = useState("");
  const path = `${collab.base}/bridge-keys/${record.id}`;
  const own = grants.filter((g) => g.keyId === record.id);
  const latest = own[0];
  const holding = own.filter((g) => g.holding);
  const onRepo = !!repo && holding.some((g) => g.repoUrl === repo.url);
  const look = grants.filter((g) => g.holding && g.attention && (g.replacedBy === record.id || (g.keyId === record.id && !(g.state === "remove-failed" || unsure(g) || g.repoUrl !== repo?.url))));
  const shared = [...new Set(holding.flatMap((g) => g.sharedWith))];
  async function sendInvite(login = github.trim(), confirmExisting?: string) {
    if (!offer || !repo) return;
    setExisting(null);
    const saved = await collab.save(() => post<{ record: BridgeKeyInfo; repoInvite: InviteResult }>(path + "/repo-invite",
      { github: login, repo: repo.url, repoId, folder: collab.data?.folder, access: offer[record.role].access, ...(confirmExisting && { confirmExisting }) }),
      "Couldn’t send the invite.", undefined, (error) => { const e = existingOf(error); if (e) setExisting({ access: e, login }); return !!e; });
    if (saved) { report(saved.repoInvite); setStep(null); setGithub(""); }
  }
  async function askRevoke() {
    // (the "also take them off the repo" tick lives in the question itself: GitHub doesn't do it on its own)
    let also = false;
    const logins = [...new Set(holding.map((g) => g.login))].join(", ");
    const ok = await confirm({ title: `Revoke ${record.label}’s key?`, yes: "Revoke", danger: true, body: <>
      Their agent or OS loses access to this project right away.
      {holding.length > 0 && <label className="pc-check pc-confirm-check"><input type="checkbox" onChange={(e) => { also = e.target.checked; }} />
        <span>Also remove {logins} from the repo (GitHub doesn’t do it on its own){shared.length > 0 && `. ${shared.join(" and ")} also ${shared.length > 1 ? "use" : "uses"} that access: ticking this takes it off for them too`}</span></label>}
    </> });
    if (ok) await revoke(also);
  }
  async function revoke(alsoRemove: boolean) {
    // the key goes first (the owner asked for that); a GitHub removal that fails stays listed under "Still has repo access"
    const gone = await collab.save(() => del(path), "Couldn’t revoke the key.");
    if (!gone) return;
    for (const g of alsoRemove ? holding : []) {
      const removed = await removeGrant(collab, g, shared.length > 0);
      if (removed) report(removed.repoInvite);
    }
    revoked();
    void collab.load();
  }
  return <li className="pc-key-row">
    <div className="pc-key-head">
      <div className="list-row-main"><span className="list-row-title">{record.label}</span>
        <span className="list-row-meta">{record.role === "viewer" ? "Viewer" : "Collaborator"}</span>
        {latest && <span className="list-row-meta">{grantLine(latest)}</span>}</div>
      {step === null && <span className="pc-key-acts">
        {repo?.github && offer && !onRepo && <Button kind="ghost" size="sm" disabled={collab.busy} onClick={() => setStep("invite")}>Invite to repo</Button>}
        <Button kind="ghost" size="sm" danger disabled={collab.busy} aria-label={`Revoke ${record.label}’s access`} onClick={() => void askRevoke()}>Revoke</Button>
      </span>}
    </div>
    {look.map((g) => <div key={g.id} className="pc-key-step pc-key-attention" role="note">
      <p>{g.attention}</p>
      <div className="pc-form-actions">
        {offer && repo && g.repoUrl === repo.url && <Button size="sm" disabled={collab.busy} onClick={() => void sendInvite(g.login)}>Change to {offer[record.role].access}</Button>}
        <Button kind="ghost" size="sm" danger disabled={collab.busy} onClick={async () => {
          const shared = g.sharedWith.length > 0;
          if (!await confirm({ title: `Take ${g.login} off the repo?`,
            body: shared ? `${g.sharedWith.join(" and ")} also ${g.sharedWith.length > 1 ? "use" : "uses"} ${g.login}’s access: it goes for them too.` : "They lose access to the repo on GitHub.",
            yes: "Remove", danger: true })) return;
          const removed = await removeGrant(collab, g, shared);
          if (removed) { report(removed.repoInvite); void collab.load(); }
        }}>Remove from repo</Button>
      </div>
    </div>)}
    {existing && <ExistingNote existing={existing.access} busy={collab.busy} go={() => void sendInvite(existing.login, existing.access.role)} cancel={() => setExisting(null)} />}
    {step === "invite" && repo && offer && <form className="pc-key-step" onSubmit={(e) => { e.preventDefault(); void sendInvite(); }}>
      <label className="field"><span className="label">{record.label}’s GitHub user name</span>
        <input className="input" required autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={40} placeholder="e.g. robin-dev" value={github} onChange={(e) => setGithub(e.target.value)} /></label>
      <p className={offer.viewer.access === "write" ? "pc-note pc-repo-caution" : "muted pc-note"}>{offer[record.role].line}</p>
      <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" onClick={() => setStep(null)}>Cancel</Button>
        <Button kind="primary" size="sm" type="submit" disabled={collab.busy || !GITHUB_USER.test(github.trim().replace(/^@/, ""))}>Send invite</Button></div>
    </form>}
  </li>;
}

// ── Project Log: decisions, comments and activity ─────────
type LogTab = "decisions" | "comments" | "activity";
function LogDialog({ collab, close }: { collab: Collab; close: () => void }) {
  const [tab, setTab] = useState<LogTab>("decisions");
  const data = collab.data;
  return <Modal label="Project Log" icon={<History size={15} />} close={close} busy={collab.busy}>
    <Tabs className="pc-log-tabs" label="Project log" value={tab} onChange={setTab} items={[
      { id: "decisions", label: "Decisions", count: data?.decisions.filter((x) => !x.archivedAt).length }, { id: "comments", label: "Comments", count: data?.comments.length }, { id: "activity", label: "Activity" }]} />
    {!data ? <Pending collab={collab} /> : tab === "decisions" ? <Decisions collab={collab} rows={data.decisions} />
      : tab === "comments" ? <Comments collab={collab} data={data} /> : <Activity rows={data.activity} />}
  </Modal>;
}

function Decisions({ collab, rows }: { collab: Collab; rows: Decision[] }) {
  const confirm = useConfirm();
  const [title, setTitle] = useState(""), [why, setWhy] = useState(""), [tell, setTell] = useState("");
  const [showArchived, setShowArchived] = useState(false), archivedId = useId();
  const path = collab.base + "/decisions";
  const current = rows.filter((row) => !row.archivedAt), archived = rows.filter((row) => !!row.archivedAt);
  async function add() {
    const saved = await collab.save(() => post<Decision>(path, { title, rationale: why, ...notifyField(tell, collab.ref) }), "Couldn’t log the decision.",
      (now, decision) => ({ ...now, decisions: [decision, ...now.decisions] }));
    if (saved) { setTitle(""); setWhy(""); setTell(""); void collab.load(); }
  }
  const row = (r: Decision) => <LogRow key={r.id} name={r.title} title={r.title} note={r.rationale} by={<AddedBy author={r.author} fallback={r.decidedBy} at={r.createdAt} />} menu={[
    { label: r.archivedAt ? "Bring back" : "Archive", disabled: collab.busy, onClick: () => void collab.save(() => patch<Decision>(`${path}/${r.id}`, { archived: !r.archivedAt }), "Couldn’t change the decision.") },
    { label: "Delete", danger: true, disabled: collab.busy, onClick: async () => {
      if (await confirm({ title: "Delete this decision for good?", body: "It comes off the log for everyone on this project. Archive keeps it out of the way instead.", yes: "Delete", danger: true }))
        void collab.save(() => del(`${path}/${r.id}`), "Couldn’t delete the decision.", (now) => ({ ...now, decisions: now.decisions.filter((x) => x.id !== r.id) }));
    } },
  ]} />;
  return <>
    <form className="pc-log-form" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void add(); }}>
      <input className="input" required maxLength={180} aria-label="Decision" placeholder="What was settled?" value={title} onChange={(e) => setTitle(e.target.value)} />
      {title.trim() && <>
        <label className="field"><span className="label">Why <span className="dim">(optional)</span></span><textarea className="textarea" rows={2} maxLength={2000} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
        {collab.data && <NotifyPick recipients={collab.data.recipients} owner value={tell} onChange={setTell} />}
        <div className="pc-form-actions pc-form-end"><Button kind="primary" size="sm" type="submit" disabled={collab.busy}>Log decision</Button></div>
      </>}
    </form>
    {current.length ? <ul className="pc-list">{current.map(row)}</ul> : <EmptyLine>No decisions logged yet.</EmptyLine>}
    {archived.length > 0 && <div className="pc-fold"><FoldButton open={showArchived} onToggle={setShowArchived} controls={archivedId} label="Archived" count={archived.length} />
      {showArchived && <ul id={archivedId} className="pc-list">{archived.map(row)}</ul>}</div>}
  </>;
}

/** One entry in the log: what it says, one line under it, who added it, and its ⋯ menu. */
function LogRow({ name, title, note, by, menu, children }: { name: string; title: ReactNode; note?: ReactNode; by: ReactNode; menu: MenuItem[]; children?: ReactNode }) {
  return <li className="list-row flush pc-feed-row" data-ctx="" onContextMenu={(e) => openMenu(e, menu, name)}>
    <div className="list-row-main"><div className="list-row-title">{title}</div>{note && <p className="pc-note">{note}</p>}{children}{by}</div>
    <div className="row-acts"><Menu label={`More for ${name}`} items={menu} align="end" /></div>
  </li>;
}

function Comments({ collab, data }: { collab: Collab; data: ProjectCollab }) {
  const confirm = useConfirm();
  const [body, setBody] = useState(""), [target, setTarget] = useState("project"), [tell, setTell] = useState("");
  const path = collab.base + "/comments";
  const label = (c: ProjectComment) => {
    if (c.targetType === "project") return "";
    const row = c.targetType === "link" ? data.links.find((l) => l.id === c.targetId) : c.targetType === "task" ? data.tasks.find((t) => t.id === c.targetId) : null;
    const kind = { link: "Link", task: "Task", check: "Build Check" }[c.targetType];
    return row ? `${kind}: ${row.title}` : c.targetType === "check" ? "Tester note on a build check" : `${kind} no longer here`;
  };
  async function add() {
    const [targetType, targetId] = target.split(":") as [CommentTarget, string | undefined];
    const saved = await collab.save(() => post<ProjectComment>(path, { body, targetType, ...(targetId && { targetId }), ...notifyField(tell, collab.ref) }), "Couldn’t post the comment.",
      (current, comment) => ({ ...current, comments: [comment, ...current.comments] }));
    if (saved) { setBody(""); setTarget("project"); setTell(""); void collab.load(); }
  }
  async function remove(c: ProjectComment) {
    // a pinned note's voice note goes with it (review round 1, R-B): the confirm says so
    if (!await confirm({ title: c.pin?.audioFile ? "Delete this note?" : "Delete this comment?",
      body: c.pin?.audioFile ? "Its voice note is deleted with it." : "It comes off the log for everyone on this project.", yes: "Delete", danger: true })) return;
    void collab.save(() => del(`${path}/${c.id}`), "Couldn’t delete the comment.", (current) => ({ ...current, comments: current.comments.filter((x) => x.id !== c.id) }));
  }
  const who = (c: ProjectComment) => c.via === "link" ? (c.pin ? c.by : typedName(c.by)) : c.by;
  return <>
    <form className="pc-log-form" onSubmit={(e) => { e.preventDefault(); if (body.trim()) void add(); }}>
      <textarea data-draft="" className="textarea" rows={2} maxLength={2000} required aria-label="Comment" placeholder="Write a comment" value={body} onChange={(e) => setBody(e.target.value)} />
      {body.trim() && <>
        <label className="field"><span className="label">About</span><select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="project">The whole project</option>
          {data.links.map((l) => <option key={l.id} value={`link:${l.id}`}>Link: {l.title}</option>)}
          {data.tasks.map((t) => <option key={t.id} value={`task:${t.id}`}>Task: {t.title}</option>)}
        </select></label>
        <NotifyPick recipients={data.recipients} owner value={tell} onChange={setTell} />
        <div className="pc-form-actions pc-form-end"><Button kind="primary" size="sm" type="submit" disabled={collab.busy}>Post comment</Button></div>
      </>}
    </form>
    {data.comments.length ? <ul className="pc-list">{data.comments.map((c) => <LogRow key={c.id} name={`the comment from ${who(c)}`}
      title={<>{who(c)} <span className="chip quiet">{c.pin && c.via === "link" ? "Client" : VIA_LABELS[c.via]}</span></>}
      by={<AddedBy author={c.author} fallback={c.by} at={c.createdAt} />} menu={[{ label: "Delete", danger: true, disabled: collab.busy, onClick: () => void remove(c) }]}>
      {label(c) && <p className="pc-meta">{label(c)}</p>}<p className="pc-note">{c.body}</p>
      {c.pin && <PinFacts project={collab.project} comment={c} data={data} />}
    </LogRow>)}</ul> : <EmptyLine>No comments yet.</EmptyLine>}
  </>;
}

/** A pinned note's place in plain words ("Phone · top left"), the page it's on, and its voice note with its length and words. */
function PinFacts({ project, comment, data }: { project: string; comment: ProjectComment; data: ProjectCollab }) {
  const pin = comment.pin!;
  // (a stored note whose place couldn't be read is still a note: its page and spot unknown; review round 2)
  const on = pin.damaged ? "Page unknown" : pin.targetType === "site" ? `Site: ${siteTitle(pin.targetId)}` : `Live site: ${data.links.find((l) => l.id === pin.targetId)?.title ?? "a link no longer pinned"}`;
  return <div className="pc-pin">
    <p className="pc-meta">{pinSpot(pin)} · {on}</p>
    {pin.audioFile && <><p className="pc-meta">Voice note{pin.seconds ? ` · ${clockLength(pin.seconds)}` : ""}</p><audio controls preload="metadata" src={pinAudioUrl(project, comment.id)} /><Transcript status={pin.transcriptStatus ?? null} text={pin.transcript ?? ""} /></>}
  </div>;
}

function Activity({ rows }: { rows: ProjectCollab["activity"] }) {
  return rows.length ? <ul className="pc-list">{rows.map((row) => <li key={row.id} className="list-row flush">
    <span className="list-row-main">{row.text}</span><span className="list-row-meta">{ago(row.at)}</span>
  </li>)}</ul> : <EmptyLine>Nothing has happened here yet.</EmptyLine>;
}
