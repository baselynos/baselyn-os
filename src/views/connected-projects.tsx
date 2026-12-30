// Connected projects (server/connected-projects.ts, src/lib/connected-projects.ts): a project another person's OS shares
// with this one through a project key. The owner pastes the OS connect code (or the other OS's address and the key) in
// Projects → ⋯ → Connect a project; this OS's server keeps the key and asks the other OS for everything, so the browser only ever
// talks to its own OS. A collaborator's key can add links, tasks, decisions and comments; a viewer's only reads. When the
// other OS is off or the key was revoked, the page says so in plain words, with Try Again and Disconnect.
// Owner only, never in demo mode: it's another person's project.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Cable, Check, Copy, Download, Eye, GitBranch, History, Link2, Megaphone, Plus, RefreshCw } from "lucide-react";
import { api, ApiError, connectedFileUrl, del, patch, post, put } from "../lib/api";
import { Button, CheckMark, copyText, Empty, EmptyLine, IconButton, LinkButton, Loading, Menu, PageHead, Sec, Tabs } from "../components/ui";
import { openMenuFrom, type MenuItem } from "../components/ContextMenu";
import { useConfirm } from "../components/Dialog";
import { DemoHidden } from "../components/DemoHidden";
import { SideSection } from "../components/SideSection";
import { toast, useStore } from "../lib/store";
import { ago, bytes } from "../lib/format";
import { ME } from "../lib/instance";
import { onDemoChange, isDemo } from "../lib/demo-mode";
import { STATUS_LABEL } from "../lib/projects";
import {
  defaultLabel, parseConnectCode, PROJECT_KEY, STATE_LABELS,
  type ConnectedOverview, type Connection, type RemoteCheckDetail, type RemoteProject,
} from "../lib/connected-projects";
import {
  KIND_LABELS, LINK_KINDS, LINK_LABELS, VIA_LABELS, folderLabel, typedName,
  type CommentTarget, type LinkKind, type ProjectNotifyMode, type ProjectPing, type SharedFile,
} from "../lib/project-collab";
import { alertItems, alertsWord, NotifyPick, PingDialog, notifyField, type PingBody } from "./project-pings";
import { Modal } from "./project-collab";
import { ProjectTasks } from "./project-tasks";
import { giveMark, GiveTask, PokeButton, pokeMark, seenTask } from "./task-give";
import { giveLive } from "../lib/task-gives";
import { ProjectCard } from "./project-card";
import { Clamped, UpdatedLine } from "./left-off";
import { AddedBy } from "./added-by";
import "./project-collab.css";

const API = "/os/api/connected-projects";
const pathOf = (id: string) => `${API}/${encodeURIComponent(id)}`;

/** A connected project's tab: the same kind as a project page, told apart by its payload. */
export const connectedPage = (c: Pick<Connection, "id" | "label">) =>
  ({ id: `bwconnected:${c.id}`, kind: "bwproject" as const, view: "projects" as const, title: c.label, payload: { connected: c.id } });

// The server writes its errors for the screen ("Can’t reach … right now", "Access ended …"); a crash it didn't word gets
// the fallback instead.
const words = (e: unknown, fallback: string) =>
  e instanceof ApiError && (e.status < 500 || typeof e.data?.state === "string") && e.message ? e.message : fallback;
const whose = (c: Connection) => (c.ownerLabel ? `${c.ownerLabel}’s OS` : "Their OS");

// ── The list, shared by the side panel, the cards and each page ───────
let cache: Connection[] | null = null, failed = false, inflight: Promise<void> | null = null;
const subs = new Set<() => void>();
const ping = () => subs.forEach((f) => f());
function refresh() {
  if (isDemo()) return Promise.resolve();
  inflight ??= api<{ connections: Connection[] }>(API)
    .then((r) => { cache = r.connections; failed = false; })
    .catch(() => { failed = true; })
    .finally(() => { inflight = null; ping(); });
  return inflight;
}
onDemoChange(() => { cache = null; failed = false; ping(); });
function remember(c: Connection) { if (cache?.some((x) => x.id === c.id)) { cache = cache.map((x) => (x.id === c.id ? c : x)); ping(); } }
function added(c: Connection) { cache = [c, ...(cache ?? []).filter((x) => x.id !== c.id)]; ping(); }
function forget(id: string) { if (cache) { cache = cache.filter((x) => x.id !== id); ping(); } }

export function useConnections() {
  const { s } = useStore();
  const enabled = !s.demo && ME.role === "owner";
  const [, tick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const f = () => tick((n) => n + 1);
    subs.add(f);
    if (!cache) void refresh();
    return () => { subs.delete(f); };
  }, [enabled]);
  return { enabled, list: enabled ? cache ?? [] : [], loaded: enabled && !!cache, failed: enabled && failed && !cache, reload: refresh };
}

// ── Connect ─────────────────────────────────────────────
/** Paste a code from someone else's OS (lib/go-to.ts connectProject). */
export function ConnectDialog({ close }: { close: () => void }) {
  const { d } = useStore();
  const [code, setCode] = useState(""), [url, setUrl] = useState(""), [key, setKey] = useState(""), [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const parsed = code.trim() ? parseConnectCode(code) : null;
  const codeBad = !!code.trim() && !parsed;
  const suggested = parsed ? defaultLabel(parsed.ownerLabel, parsed.projectName) : "";
  const ready = !busy && !codeBad && !!url.trim() && (!!parsed || PROJECT_KEY.test(key.trim()));

  // the code fills in the address; it stays editable (the owner's OS may answer at another address from here)
  function paste(text: string) {
    setCode(text);
    setError(null);
    const next = text.trim() ? parseConnectCode(text) : null;
    if (next) setUrl(next.url);
  }
  async function connect() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const body = parsed ? { code: code.replace(/\s+/g, ""), url: url.trim(), label: label.trim() } : { url: url.trim(), key: key.trim(), label: label.trim() };
      const { connection } = await post<{ connection: Connection }>(API, body);
      added(connection);
      toast(d, `Connected to ${connection.label}.`);
      close();
      d({ type: "open", tab: connectedPage(connection) });
    } catch (e) {
      setError(words(e, "Couldn’t connect just now. Try again."));
    } finally { setBusy(false); }
  }
  return <Modal label="Connect a Project" icon={<Cable size={15} />} close={close} busy={busy}>
    <form className="cp-connect" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
      <p className="pc-say">Work on a project someone shares from their own OS.</p>
      <label className="field"><span className="label">OS connect code</span>
        <textarea className="textarea cp-code" rows={3} spellCheck={false} autoComplete="off" placeholder="Paste the code they sent" value={code} disabled={busy}
          onChange={(e) => paste(e.target.value)} /></label>
      {codeBad && <p className="cp-warn" role="alert">That isn’t a whole OS connect code. Copy it again from their message, or use their address and key below.</p>}
      {parsed && <p className="cp-ok" role="status"><Check size={13} /> {parsed.projectName ? `Code for ${parsed.projectName}` : "Code read"}{parsed.ownerLabel ? ` from ${parsed.ownerLabel}` : ""}.</p>}
      <label className="field"><span className="label">{parsed ? "Their OS address" : "Or their OS address"}</span>
        <input className="input" inputMode="url" spellCheck={false} autoComplete="off" maxLength={2048} placeholder="The address their OS opens at" value={url} disabled={busy}
          onChange={(e) => { setUrl(e.target.value); setError(null); }} /></label>
      {!parsed && <label className="field"><span className="label">And the project key</span>
        <input className="input" type="password" spellCheck={false} autoComplete="off" maxLength={200} placeholder="Paste the project key" value={key} disabled={busy}
          onChange={(e) => { setKey(e.target.value); setError(null); }} /></label>}
      <label className="field"><span className="label">Name it <span className="dim">(optional)</span></span>
        <input className="input" maxLength={100} placeholder={suggested || "For example, Alex — Studio"} value={label} disabled={busy} onChange={(e) => setLabel(e.target.value)} /></label>
      {error && <p className="cp-warn" role="alert">{error}</p>}
      <p className="pc-say">The key stays on this OS’s server, never in this browser. Their OS checks it before anything is saved.</p>
      <div className="pc-form-actions pc-form-end">
        <Button kind="ghost" size="sm" disabled={busy} onClick={close}>Cancel</Button>
        <Button kind="primary" size="sm" type="submit" disabled={!ready}>{busy ? "Checking…" : "Connect"}</Button>
      </div>
    </form>
  </Modal>;
}

// ── In Projects: the cards and the side panel ───────────
/** The Projects page's connected projects, when there are some. Nothing for a non-owner or in demo mode. */
export function ConnectedSection() {
  const { d } = useStore();
  const { list, failed, reload } = useConnections();
  if (failed) return <div className="banner alert pj-banner">Couldn’t load connected projects. <Button size="sm" onClick={() => void reload()}>Try again</Button></div>;
  if (!list.length) return null;
  return <>
    <Sec label="Connected" help="Projects other people share with you from their own OS." />
    <div className="pj-grid">{list.map((c) => {
      const open = () => d({ type: "open", tab: connectedPage(c) });
      return <ProjectCard key={c.id} name={c.label} icon={<Cable size={24} />} onOpen={open} line={`${whose(c)}${c.role === "viewer" ? " · View only" : ""}`}
        mark={c.state === "ok" ? undefined : { words: STATE_LABELS[c.state], tone: "alert" }} menu={[{ label: "Open", onClick: open }]} />;
    })}</div>
  </>;
}

export function ConnectedSide() {
  const { s, d } = useStore();
  const { list } = useConnections();
  if (!list.length) return null;
  return <SideSection id="projects.connected" label="Connected">
    {list.map((c) => (
      <button key={c.id} className={`row ${s.active === `bwconnected:${c.id}` ? "selected" : ""}`} onClick={() => d({ type: "open", tab: connectedPage(c) })} title={whose(c)}>
        <span className="cp-side-icon" aria-hidden><Cable size={11} /></span>
        <span className="ellipsis">{c.label}</span>
        {c.state !== "ok" && <span className="count alert">{c.state === "revoked" ? "Ended" : "Offline"}</span>}
      </button>
    ))}
  </SideSection>;
}

// ── One connected project ───────────────────────────────
export function ConnectedTab({ id }: { id: string }) {
  const { s } = useStore();
  if (s.demo) return <DemoHidden what="Connected Project" why="it’s another person’s project" />;
  if (ME.role !== "owner") return <Empty title="Connected Project">Only this OS’s owner opens connected projects.</Empty>;
  return <ConnectedPage key={id} id={id} />;
}

function useRemote(id: string) {
  const { d } = useStore();
  const base = pathOf(id);
  const [view, setView] = useState<ConnectedOverview | null>(null);
  const [gone, setGone] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false);
  const revision = useRef(0), writing = useRef(false);

  const load = useCallback(async () => {
    const request = ++revision.current;
    setLoading(true);
    try {
      const next = await api<ConnectedOverview>(base + "/overview");
      if (request !== revision.current) return;
      setView(next);
      setLoadError(null);
      remember(next.connection);
    } catch (e) {
      if (request !== revision.current) return;
      if (e instanceof ApiError && e.status === 404) { setGone(true); forget(id); }
      else setLoadError(words(e, "Couldn’t load this connected project. Try again."));
    } finally { if (request === revision.current) setLoading(false); }
  }, [base, id]);

  useEffect(() => {
    const again = () => { if (!writing.current && document.visibilityState === "visible") void load(); };
    void load();
    const timer = window.setInterval(again, 60_000);
    window.addEventListener("focus", again);
    return () => {
      revision.current++;
      window.clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [load]);

  // while an agent here has one of the tasks, where it has got to is read more often
  const given = !!view?.remote?.tasks.some((task) => giveLive(task.given));
  useEffect(() => {
    if (!given) return;
    const timer = window.setInterval(() => { if (!writing.current && document.visibilityState === "visible") void load(); }, 20_000);
    return () => window.clearInterval(timer);
  }, [given, load]);

  /** A change on the other OS. Afterwards everything is read again, so what shows is what their OS kept. */
  async function save<T>(change: () => Promise<T>, fallback: string, done?: string): Promise<T | undefined> {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    revision.current++;
    let value: T | undefined;
    try { value = await change(); }
    catch (e) {
      const state = e instanceof ApiError ? e.data?.state : null;
      if (state === "revoked" || state === "offline") {
        setView((current) => current && { ...current, state, message: (e as ApiError).message, remote: state === "revoked" ? null : current.remote });
      }
      toast(d, words(e, fallback), true);
    } finally {
      writing.current = false;
      setBusy(false);
    }
    if (value !== undefined) {
      if (done) toast(d, done);
      void load();
    }
    return value;
  }
  return { id, base, view, gone, loadError, loading, busy, load, save };
}
type Remote = ReturnType<typeof useRemote>;

/** What Give to Agent and Poke put on a task here: this OS's own agents, and a word to its owner. Never their agent. */
const taskExtras = (r: Remote, remote: RemoteProject, collaborator: boolean) => (task: RemoteProject["tasks"][number]) => {
  const url = `${r.base}/tasks/${encodeURIComponent(task.id)}`, owner = remote.access.owner || r.view?.connection.ownerLabel || "the Owner";
  // claimed by this OS's own key there, or by nobody: one someone else has isn't handed to an agent here
  const mine = !task.assignee || task.assignee === remote.access.label;
  const pokable = collaborator && remote.pokesSupported && task.status !== "done" && !(task.assignee && mine);
  return {
    mark: task.status === "done" ? undefined : giveMark(task.given, task.assignee),
    fact: pokable ? pokeMark(owner, task.poked) : undefined,
    actions: <GiveTask task={task} agents={mine ? r.view?.giveTo ?? [] : []} busy={r.busy}
      give={(agent) => r.save(() => post(`${url}/give`, { agent: agent.id, seen: seenTask(task) }), "Couldn’t give the task.")}
      takeBack={(given) => r.save(() => del(`${url}/give?give=${encodeURIComponent(given.id)}`), "Couldn’t take the task back.")}
      extra={pokable && !(task.poked && !task.poked.seen) && <PokeButton owner={owner} poked={task.poked} busy={r.busy}
        poke={() => r.save(() => post(`${url}/poke`, { updatedAt: task.updatedAt }), "Couldn’t send the poke.", `${owner} will see that you want to do this.`)} />} />,
  };
};

function ConnectedPage({ id }: { id: string }) {
  const { d } = useStore();
  const confirm = useConfirm();
  const r = useRemote(id);
  const [log, setLog] = useState(false), [pinging, setPinging] = useState(false);
  const [handing, setHanding] = useState(false);
  const more = useRef<HTMLSpanElement>(null);
  const label = r.view?.connection.label;
  useEffect(() => { if (label) d({ type: "retitle", id: `bwconnected:${id}`, title: label }); }, [d, id, label]); // a tab opened from a link

  if (r.gone) return <Empty title="Not Connected">This project isn’t connected on this OS any more. Paste a new OS connect code in Projects to connect it again.</Empty>;
  if (!r.view) return r.loadError
    ? <Empty title="Connected Project" action={<Button icon={<RefreshCw size={13} />} onClick={() => void r.load()}>Try again</Button>}>{r.loadError}</Empty>
    : <Loading label="Asking the other OS for the project…" />;

  const { connection: c, remote, state, message } = r.view;
  const role = remote?.access.role ?? c.role;
  const collaborator = role === "collaborator";
  const name = remote?.project.name || c.projectName || c.label;

  async function copyHandoff() {
    setHanding(true);
    try {
      const { markdown } = await api<{ markdown: string }>(r.base + "/handoff");
      const ok = await copyText(markdown);
      toast(d, ok ? "AI handoff copied. Paste it into any AI chat." : "Couldn’t copy. Try again.", !ok);
    } catch (e) { toast(d, words(e, "Couldn’t put the AI handoff together. Try again."), true); }
    finally { setHanding(false); }
  }
  const ownerName = c.ownerLabel || remote?.recipients.find((x) => x.kind === "owner")?.label || "the owner";
  async function sendPing(body: PingBody) {
    const sent = await r.save(() => post<ProjectPing>(r.base + "/pings", body), "Couldn’t send the update.");
    if (sent) toast(d, sent.toLabel ? `Update sent to ${sent.toLabel}.` : "Update sent.");
    return sent;
  }
  async function setAlerts(mode: ProjectNotifyMode | "default") {
    await r.save(() => put<{ notifyMode: ProjectNotifyMode | "default" }>(r.base + "/notify", { mode }), "Couldn’t save the alerts choice.");
  }
  async function disconnect() {
    if (!(await confirm({ title: `Disconnect ${c.label}?`, body: `You lose access to it here: this OS forgets the project key. The project stays on ${whose(c).replace(/^Their/, "their")}, and they can send a new code any time.`, yes: "Disconnect", danger: true }))) return;
    try {
      await del(r.base);
      forget(id);
      toast(d, `Disconnected from ${c.label}.`);
      d({ type: "close", id: `bwconnected:${id}` });
    } catch (e) { toast(d, words(e, "Couldn’t disconnect just now. Try again."), true); }
  }

  const { notifyMode } = r.view;
  const menu: MenuItem[] = [
    ...(remote ? [{ label: "Project log", onClick: () => setLog(true) },
      { label: "Copy AI handoff", disabled: handing, onClick: () => void copyHandoff() }] : []),
    { label: "Alerts", hint: alertsWord(notifyMode), disabled: r.busy, onClick: () => { const el = more.current?.querySelector<HTMLElement>("button"); if (el) openMenuFrom(el, alertItems(notifyMode, (m) => void setAlerts(m)), "Alerts for this project", "end"); } },
    { label: "Refresh", disabled: r.loading, onClick: () => void r.load() },
    "sep", { label: "Disconnect", danger: true, onClick: () => void disconnect() },
  ];
  const pastOk = remote && remote.project.status !== "active";
  return (
    <div className="page pj-page cp-page">
      <PageHead title={name} help={<>It lives on {whose(c).replace(/^Their/, "their")} ({c.host}).{c.label !== name ? ` Saved here as ${c.label}.` : ""}</>}
        chips={state === "ok" && pastOk ? <span className="chip">{STATUS_LABEL[remote.project.status]}</span> : undefined}
        sub={whose(c)}
        actions={<div className="pc-header-actions">
          {remote && <Button kind="primary" icon={<Megaphone size={14} />} aria-haspopup="dialog" title={collaborator ? `Tell ${ownerName} or others on this project something now` : "The pings on this project"} onClick={() => setPinging(true)}>{collaborator ? "Ping" : "Pings"}</Button>}
          <span ref={more} className="pj-more"><Menu label={`More for ${name}`} items={menu} align="end" /></span>
        </div>} />

      {state !== "ok" && <div className="banner alert cp-notice" role="alert">
        <strong>{state === "revoked" ? "Access Ended" : `Can’t Reach ${c.host}`}</strong>
        <p>{message || (state === "revoked" ? "Access ended. Ask the owner for a new key, or disconnect." : `Can’t reach ${c.host} right now.`)}</p>
        <div className="pc-form-actions">
          <Button size="sm" icon={<RefreshCw size={13} />} disabled={r.loading} onClick={() => void r.load()}>{r.loading ? "Trying…" : "Try again"}</Button>
          <Button kind="ghost" size="sm" danger onClick={() => void disconnect()}>Disconnect</Button>
        </div>
      </div>}

      {remote && <>
        {!collaborator && <p className="cp-view-only">View only: you can read and download. Ask {c.ownerLabel || "the owner"} for collaborator access to make changes.</p>}
        {remote.project.brief && <section className="cp-brief" aria-label="Brief"><p className="pc-note">{remote.project.brief}</p></section>}
        <div className="cp-body"><div className="cp-cols">
          <div className="cp-col">
            <ProjectTasks tasks={remote.tasks} busy={r.busy} owner={false} recipients={remote.pingsSupported !== false ? remote.recipients : undefined}
              add={collaborator ? ({ title, high, tell }) => r.save(() => post(r.base + "/tasks", { title, priority: high ? "high" : "normal", ...notifyField(tell) }), "Couldn’t add the task.", "Task added.") : undefined}
              update={collaborator ? (task, { status, note }) => r.save(() => patch(`${r.base}/tasks/${encodeURIComponent(task.id)}`, { ...(status && { status }), ...(note !== undefined && { note }) }), "Couldn’t save the task.", note !== undefined ? "Note saved." : undefined) : undefined}
              extras={taskExtras(r, remote, collaborator)} />
            {remote.note && <section className="lo-card" aria-label="Where we left off">
              <Sec label="Where We Left Off" />
              <div className="panel panel-body">
                <Clamped text={remote.note.text} />
                {remote.note.cut && <div className="muted lo-hint">The note is longer than this; the rest stays on {whose(c).replace(/^Their/, "their")}.</div>}
                <UpdatedLine at={remote.note.updatedAt} by={remote.note.updatedBy} />
              </div>
            </section>}
            <Checks r={r} remote={remote} />
          </div>
          <div className="cp-col cp-side">
            <Links r={r} remote={remote} collaborator={collaborator} />
            <Files r={r} remote={remote} />
          </div>
        </div></div>
      </>}
      {log && remote && <LogDialog r={r} remote={remote} collaborator={collaborator} close={() => setLog(false)} />}
      {pinging && remote && <PingDialog pings={remote.pings} recipients={remote.recipients} owner={false} ownerName={ownerName} busy={r.busy}
        send={sendPing} close={() => setPinging(false)} canSend={collaborator && remote.pingsSupported !== false}
        note={!collaborator ? `View only: you can read the pings here. Ask ${ownerName} for collaborator access to send one.`
          : `${ownerName}’s OS doesn’t take pings yet. Once it’s updated you can send one from here; until then, a comment reaches them.`} />}
    </div>
  );
}

/** A long list's first rows, and the row that shows the rest (never for one more row, as in Project Tasks). */
function useFirst<T>(list: T[], most: number): { first: T[]; more: ReactNode } {
  const [all, setAll] = useState(false);
  const first = all || list.length <= most + 1 ? list : list.slice(0, most);
  return { first, more: first.length < list.length && <div className="list-row"><LinkButton onClick={() => setAll(true)}>Show all {list.length}</LinkButton></div> };
}

function Links({ r, remote, collaborator }: { r: Remote; remote: RemoteProject; collaborator: boolean }) {
  const { d } = useStore();
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState(""), [url, setUrl] = useState(""), [note, setNote] = useState("");
  const [kind, setKind] = useState<LinkKind>("link"), [tell, setTell] = useState("");
  const { first, more } = useFirst(remote.links, 12);
  async function add() {
    const saved = await r.save(() => post(r.base + "/links", { title, url, kind, note, ...notifyField(tell) }), "Couldn’t pin the link.", "Link pinned.");
    if (saved) { setAdding(false); setTitle(""); setUrl(""); setNote(""); setKind("link"); setTell(""); }
  }
  if (!collaborator && !remote.links.length && !remote.repo) return null;
  return <section className="pc-links" aria-label="Links">
    <Sec label="Links" right={collaborator && !adding && <Button size="sm" icon={<Plus size={13} />} onClick={() => setAdding(true)}>Add link</Button>} />
    <div className="panel">
      {adding && <form className="pc-link-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <label className="field"><span className="label">Title</span><input className="input" required autoFocus maxLength={180} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="field"><span className="label">Web address</span><input className="input" type="url" required maxLength={2048} placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
        <label className="field"><span className="label">Type</span><select className="select" value={kind} onChange={(e) => setKind(e.target.value as LinkKind)}>{LINK_KINDS.map((k) => <option key={k} value={k}>{LINK_LABELS[k]}</option>)}</select></label>
        {remote.pingsSupported !== false && <NotifyPick recipients={remote.recipients} owner={false} value={tell} onChange={setTell} />}
        <label className="field pc-link-note"><span className="label">Note <span className="dim">(optional)</span></span><textarea className="textarea" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="pc-form-actions pc-form-end"><Button kind="ghost" size="sm" onClick={() => setAdding(false)}>Cancel</Button><Button size="sm" type="submit" disabled={r.busy || !title.trim() || !url.trim()}>Pin link</Button></div>
      </form>}
      {remote.repo && <a className="list-row pc-link-title" href={remote.repo} target="_blank" rel="noopener noreferrer"><GitBranch size={16} className="muted" aria-hidden="true" />
        <span className="list-row-main"><span className="list-row-title">{remote.repo.replace(/^https:\/\/[^/]+\//, "")}</span><span className="list-row-meta">Repo</span></span></a>}
      {remote.links.length > 0 && <ul className="pc-list">{first.map((link) => <LinkRow key={link.id} link={link} copy={async () => {
        const ok = await copyText(link.url);
        toast(d, ok ? "Copied." : "Couldn’t copy. Try again.", !ok);
      }} />)}</ul>}
      {more}
      {!remote.links.length && !remote.repo && !adding && <EmptyLine>No links shared yet.</EmptyLine>}
    </div>
  </section>;
}

function LinkRow({ link, copy }: { link: RemoteProject["links"][number]; copy: () => void }) {
  const [open, setOpen] = useState(false);
  return <li className="list-row pc-link">
    <Link2 size={16} className="muted" aria-hidden="true" />
    <a className="list-row-main pc-link-title" href={link.url} target="_blank" rel="noopener noreferrer">
      <span className="list-row-title">{link.title}</span><span className="list-row-meta ellipsis">{link.note || LINK_LABELS[link.kind]}</span></a>
    <div className="row-acts">
      <IconButton label={`Copy link to ${link.title}`} title="Copy link" icon={<Copy size={14} />} onClick={copy} />
      <Menu label={`More for ${link.title}`} align="end" items={[{ label: "Copy link", onClick: copy }, { label: open ? "Hide details" : "Details", onClick: () => setOpen(!open) }]} />
    </div>
    {open && <div className="pc-link-more"><p className="pc-meta">{LINK_LABELS[link.kind]}</p>{link.note && <p className="pc-note">{link.note}</p>}
      <AddedBy author={link.author} fallback={link.createdBy} at={link.createdAt} /></div>}
  </li>;
}

function Checks({ r, remote }: { r: Remote; remote: RemoteProject }) {
  const [open, setOpen] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, RemoteCheckDetail | string>>({});
  const { first, more } = useFirst(remote.checks, 6);
  async function toggle(id: string) {
    if (open === id) return setOpen(null);
    setOpen(id);
    try {
      const next = await api<RemoteCheckDetail>(`${r.base}/checks/${encodeURIComponent(id)}`);
      setDetail((current) => ({ ...current, [id]: next }));
    } catch (e) { setDetail((current) => ({ ...current, [id]: words(e, "Couldn’t load this build check. Try again.") })); }
  }
  if (!remote.checks.length) return null;
  return <section className="pc-links" aria-label="Build Checks">
    <Sec label="Build Checks" />
    <div className="panel"><ul className="pc-list">
      {first.map((check) => {
        const { total, passed, failed, mustPassLeft } = check.counts;
        const shown = detail[check.id], on = open === check.id;
        return <li key={check.id} className="cp-check">
          <button type="button" className="list-row cp-check-head" aria-expanded={on} onClick={() => void toggle(check.id)}>
            <span className="list-row-main"><span className="list-row-title">{check.title}{check.build ? ` · ${check.build}` : ""}</span>
              <span className="list-row-meta">{[mustPassLeft && `${mustPassLeft} must pass`, check.updatedAt && ago(check.updatedAt)].filter(Boolean).join(" · ")}</span></span>
            <span className={`need-state${failed ? " alert" : ""}`}>{check.status === "archived" ? "Archived" : failed ? `${failed} failed` : `${passed} of ${total}`}</span>
          </button>
          {on && <div className="cp-steps-wrap">
            {!shown ? <Loading /> : typeof shown === "string" ? <p className="cp-warn" role="alert">{shown}</p> : <CheckSteps check={shown} />}
            <AddedBy author={check.author} fallback={check.createdBy ?? ""} changed={check.changed && check.changed.at !== check.author?.at ? { author: check.changed } : undefined} />
          </div>}
        </li>;
      })}
    </ul>{more}</div>
  </section>;
}

function CheckSteps({ check }: { check: RemoteCheckDetail }) {
  const groups = new Map<string, RemoteCheckDetail["items"]>();
  for (const item of check.items) groups.set(item.group, [...groups.get(item.group) ?? [], item]);
  return <div className="cp-steps">
    {check.summary && <p className="pc-note">{check.summary}</p>}
    {[...groups].map(([group, items]) => <div key={group || "_"}>
      {group && <p className="pc-meta">{group}</p>}
      <ul className="pc-list">{items.map((item) => <li key={item.id} className={`list-row flush cp-step ${item.state || "left"}`}>
        <div className="list-row-main">
          <span>{item.title}</span>
          {(item.mustPass || item.optional) && <span className="list-row-meta">{item.mustPass ? "Must pass" : "Optional"}</span>}
          {item.note && <p className="pc-note">{item.note}</p>}
        </div>
        <CheckMark state={item.state} />
      </li>)}</ul>
    </div>)}
    {check.notes.length > 0 && <div><p className="pc-meta">Notes</p>{check.notes.map((n, i) => <p key={i} className="pc-note">{n}</p>)}</div>}
  </div>;
}

function Files({ r, remote }: { r: Remote; remote: RemoteProject }) {
  const [viewing, setViewing] = useState<SharedFile | null>(null);
  const { first, more } = useFirst(remote.sharedFiles, 12), folders = new Set(remote.sharedFiles.map((file) => file.folder)).size;
  const groups = new Map<string, SharedFile[]>();
  for (const file of first) groups.set(file.folder, [...groups.get(file.folder) ?? [], file]);
  if (!groups.size) return null;
  return <section className="pc-links" aria-label="Shared Files">
    <Sec label="Shared Files" />
    <div className="panel">
      {[...groups].map(([folder, files]) => <ul key={folder} className="pc-list" aria-label={folderLabel(folder)}>{files.map((file) => <li key={file.path} className="list-row pc-file-row">
        {file.kind === "file" ? <span className="list-row-main"><FileWords file={file} folder={folders > 1 ? folderLabel(folder) : ""} /></span>
          : <button type="button" className="list-row-main pc-file-open" aria-label={`View ${file.name}`} onClick={() => setViewing(file)}><FileWords file={file} folder={folders > 1 ? folderLabel(folder) : ""} /></button>}
        <div className="row-acts"><a className="icon-btn" href={connectedFileUrl(r.id, file.path)} download={file.name} aria-label={`Download ${file.name}`} title="Download"><Download size={14} /></a></div>
      </li>)}</ul>)}
      {more}
    </div>
    {viewing && <Preview r={r} file={viewing} close={() => setViewing(null)} />}
  </section>;
}
const FileWords = ({ file, folder }: { file: SharedFile; folder: string }) => <>
  <span className="list-row-title">{file.name}</span><span className="list-row-meta">{[folder, KIND_LABELS[file.kind], bytes(file.size)].filter(Boolean).join(" · ")}</span></>;

function Preview({ r, file, close }: { r: Remote; file: SharedFile; close: () => void }) {
  const raw = connectedFileUrl(r.id, file.path, true);
  const view = {
    image: <img className="pc-preview-media" src={raw} alt={file.name} />,
    video: <video className="pc-preview-media" controls preload="metadata" src={raw} />,
    audio: <audio className="pc-preview-audio" controls preload="metadata" src={raw} />,
    pdf: <iframe className="pc-preview-frame" src={raw} title={file.name} />,
    html: <iframe className="pc-preview-frame" src={raw} title={file.name} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" />,
    file: null,
  }[file.kind];
  return <Modal label={file.name} icon={<Eye size={15} />} close={close} wide>
    {view}
    {file.kind === "html" && <p className="pc-say">This interactive page runs in a sealed box: it can’t reach the internet, your sign-in or the rest of the OS.</p>}
    <div className="pc-form-actions"><a className="btn sm" href={connectedFileUrl(r.id, file.path)} download={file.name}><Download size={13} /> Download</a></div>
  </Modal>;
}

// ── Decisions, comments and activity ────────────────────
type LogTab = "decisions" | "comments" | "activity";
function LogDialog({ r, remote, collaborator, close }: { r: Remote; remote: RemoteProject; collaborator: boolean; close: () => void }) {
  const [tab, setTab] = useState<LogTab>("decisions");
  return <Modal label="Project Log" icon={<History size={15} />} close={close} busy={r.busy}>
    <Tabs className="pc-log-tabs" label="Project log" value={tab} onChange={setTab} items={[{ id: "decisions", label: "Decisions", count: remote.decisions.length }, { id: "comments", label: "Comments", count: remote.comments.length }, { id: "activity", label: "Activity" }]} />
    {!collaborator && tab !== "activity" && <p className="pc-say">View only. Ask the owner for collaborator access to add to this.</p>}
    {tab === "decisions" ? <Decisions r={r} remote={remote} collaborator={collaborator} />
      : tab === "comments" ? <Comments r={r} remote={remote} collaborator={collaborator} />
        : remote.activity.length ? <ul className="pc-list">{remote.activity.map((row) => <li key={row.id} className="list-row flush">
          <span className="list-row-main">{row.text}</span><span className="list-row-meta">{ago(row.at)}</span>
        </li>)}</ul> : <EmptyLine>Nothing has happened here yet.</EmptyLine>}
  </Modal>;
}

function Decisions({ r, remote, collaborator }: { r: Remote; remote: RemoteProject; collaborator: boolean }) {
  const [title, setTitle] = useState(""), [why, setWhy] = useState(""), [tell, setTell] = useState("");
  async function add() {
    const saved = await r.save(() => post(r.base + "/decisions", { title, rationale: why, ...notifyField(tell) }), "Couldn’t log the decision.", "Decision logged.");
    if (saved) { setTitle(""); setWhy(""); setTell(""); }
  }
  return <>
    {collaborator && <form className="pc-log-form" onSubmit={(e) => { e.preventDefault(); if (title.trim()) void add(); }}>
      <input className="input" required maxLength={180} aria-label="Decision" placeholder="What was settled?" value={title} onChange={(e) => setTitle(e.target.value)} />
      {title.trim() && <>
        <label className="field"><span className="label">Why <span className="dim">(optional)</span></span><textarea className="textarea" rows={2} maxLength={2000} value={why} onChange={(e) => setWhy(e.target.value)} /></label>
        {remote.pingsSupported !== false && <NotifyPick recipients={remote.recipients} owner={false} value={tell} onChange={setTell} />}
        <div className="pc-form-actions pc-form-end"><Button kind="primary" size="sm" type="submit" disabled={r.busy}>Log decision</Button></div>
      </>}
    </form>}
    {remote.decisions.length ? <ul className="pc-list">{remote.decisions.map((row) => <li key={row.id} className="list-row flush pc-feed-row">
      <div className="list-row-main"><div className="list-row-title">{row.title}</div>{row.rationale && <p className="pc-note">{row.rationale}</p>}
        <AddedBy author={row.author} fallback={row.decidedBy} at={row.createdAt} /></div>
    </li>)}</ul> : <EmptyLine>No decisions logged yet.</EmptyLine>}
  </>;
}

function Comments({ r, remote, collaborator }: { r: Remote; remote: RemoteProject; collaborator: boolean }) {
  const [body, setBody] = useState(""), [target, setTarget] = useState("project"), [tell, setTell] = useState("");
  const about = (c: RemoteProject["comments"][number]): ReactNode => {
    if (c.targetType === "project") return null;
    const row = c.targetType === "link" ? remote.links.find((l) => l.id === c.targetId) : c.targetType === "task" ? remote.tasks.find((t) => t.id === c.targetId) : null;
    const kind = { link: "Link", task: "Task", check: "Build Check" }[c.targetType];
    return row ? `${kind}: ${row.title}` : c.targetType === "check" ? "Tester note on a build check" : `${kind} no longer here`;
  };
  async function add() {
    const [targetType, targetId] = target.split(":") as [CommentTarget, string | undefined];
    const saved = await r.save(() => post(r.base + "/comments", { body, targetType, ...(targetId && { targetId }), ...notifyField(tell) }), "Couldn’t post the comment.", "Comment posted.");
    if (saved) { setBody(""); setTarget("project"); setTell(""); }
  }
  return <>
    {collaborator && <form className="pc-log-form" onSubmit={(e) => { e.preventDefault(); if (body.trim()) void add(); }}>
      <textarea data-draft="" className="textarea" rows={2} maxLength={2000} required aria-label="Comment" placeholder="Write a comment" value={body} onChange={(e) => setBody(e.target.value)} />
      {body.trim() && <>
        <label className="field"><span className="label">About</span><select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="project">The whole project</option>
          {remote.links.map((l) => <option key={l.id} value={`link:${l.id}`}>Link: {l.title}</option>)}
          {remote.tasks.map((t) => <option key={t.id} value={`task:${t.id}`}>Task: {t.title}</option>)}
        </select></label>
        {remote.pingsSupported !== false && <NotifyPick recipients={remote.recipients} owner={false} value={tell} onChange={setTell} />}
        <div className="pc-form-actions pc-form-end"><Button kind="primary" size="sm" type="submit" disabled={r.busy}>Post comment</Button></div>
      </>}
    </form>}
    {remote.comments.length ? <ul className="pc-list">{remote.comments.map((c) => <li key={c.id} className="list-row flush pc-feed-row">
      <div className="list-row-main"><div className="list-row-title">{c.via === "link" ? typedName(c.by) : c.by} <span className="chip quiet">{VIA_LABELS[c.via]}</span></div>
        {about(c) && <p className="pc-meta">{about(c)}</p>}<p className="pc-note">{c.body}</p>
        <AddedBy author={c.author} fallback={c.by} at={c.createdAt} /></div>
    </li>)}</ul> : <EmptyLine>No comments yet.</EmptyLine>}
  </>;
}
