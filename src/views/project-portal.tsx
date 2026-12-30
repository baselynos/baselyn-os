// The client portal on a project's Overview (Share Portal Phase 1, 2026-12-11): where the project stands (Plan → Live),
// what it's waiting on the client for, and sign-offs on deliverables. The owner sets all of it here; the client answers,
// sends files, approves or asks for changes on the share link with the collaborator PIN (server/project-collab.ts). An
// agent's Waiting item comes in as a suggestion the owner shows or removes. Each part is a row that opens in place
// (project-folds.tsx) with how it stands at its right, and has its own "On the share link" switch (the Share window's).
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ExternalLink, FileText, Lock, Plus, X } from "lucide-react";
import { api, ApiError, del, patch, post, put } from "../lib/api";
import { has } from "../lib/instance";
import { isDemo } from "../lib/demo-mode";
import { ago } from "../lib/format";
import { useStore } from "../lib/store";
import {
  BILLING_MAX, BILLING_STATUS_LABELS, PORTAL_STAGES, SIGNOFF_LABELS, SIGNOFF_NOTE_MAX, SIGNOFF_TARGET_LABELS, STAGE_LABELS, STAGE_LINE_MAX, WAITING_KINDS, WAITING_KIND_LABELS, WAITING_LABELS,
  typedName, type BillingInfo, type BillingRef, type PortalStage, type ProjectCollab, type ProjectShare, type ProjectStage, type ShareOptions, type Signoff, type SignoffTarget, type WaitingItem,
  type WaitingKind,
} from "../lib/project-collab";
import { AddedBy } from "./added-by";
import { Button, Chip, FoldButton, IconButton, Menu, Sec, Switch } from "../components/ui";
import { openMenu, type MenuItem } from "../components/ContextMenu";
import { useConfirm } from "../components/Dialog";
import { onViewClick, viewable } from "./chat-media";
import { useFinanceLock } from "./finance-lock";
import { PageFold, useFoldShown } from "./project-folds";
import type { Collab } from "./project-collab";
import "./project-portal.css";

const withRef = (collab: Collab) => (collab.ref ? { projectRef: collab.ref } : {});

/** `used`: the project has a portal going, so it's a section of its own. Unused, it's one row among the page's others. */
export function ClientPortal({ collab, used }: { collab: Collab; used: boolean }) {
  const data = collab.data;
  if (!data) return null; // (the page's tasks say it's loading, or that it couldn't)
  const say = !data.share?.enabled ? <>The share link is off. Turn it on in <b>Share</b> for your client to see this.</>
    : !data.share.collaboratorEnabled && (data.portal.waiting.length > 0 || data.portal.signoffs.length > 0)
      ? <>Your client can read this but can’t reply yet. Set a collaborator PIN in <b>Share</b> so they can answer and sign off.</> : null;
  const parts = <>
    {say && <p className="pp-banner" role="note">{say}</p>}
    <StageBlock collab={collab} data={data} />
    <WaitingBlock collab={collab} data={data} />
    <SignoffBlock collab={collab} data={data} />
    {has("finance") && !isDemo() && <BillingBlock collab={collab} data={data} />}
  </>;
  if (!used) return <PageFold id="portal" label="Client Portal" state="Not used yet"><section className="pp pp-inside" aria-label="Client Portal">{parts}</section></PageFold>;
  return <section className="pp" aria-label="Client Portal">
    <Sec label="Client Portal" help="What your client sees and answers on the share link." />
    <div className="panel">{parts}</div>
  </section>;
}

/** How a part stands, and whether the share link leaves it out. */
const stands = (words: string, share: ProjectShare | null, field: keyof ShareOptions) => `${words}${share?.enabled && !share[field] ? " · Not on the link" : ""}`;

/** The part's own switch on the share link. With no link yet, nothing to switch. */
export function OnLink({ collab, share, field, note = "" }: { collab: Collab; share: ProjectShare | null; field: keyof ShareOptions; note?: string }) {
  if (!share) return null;
  const on = share[field];
  return <label className="pp-onlink">
    <Switch checked={on} disabled={collab.busy || collab.stale} label="On the share link"
      onChange={() => void collab.save(() => put<ProjectShare>(collab.base + "/share", { enabled: share.enabled, [field]: !on }), "Couldn’t change the share link.",
        (current, saved) => ({ ...current, share: saved }))} />
    <span aria-hidden>On the share link</span>
    {on && note && <span className="dim">{note}</span>}
  </label>;
}

// ── Where the project stands ──────────────────────────────
function StageBlock({ collab, data }: { collab: Collab; data: ProjectCollab }) {
  const stage = data.portal.stage;
  const [line, setLine] = useState<string | null>(null);
  const shown = line ?? stage?.line ?? "";
  const canSave = !collab.busy && line !== null && line !== stage?.line;
  async function save(next: PortalStage | null, words = shown) {
    const saved = await collab.save(() => put<{ stage: ProjectStage | null }>(collab.base + "/portal/stage", { stage: next, line: next ? words : "", ...withRef(collab) }),
      "Couldn’t save the progress.", (current, out) => ({ ...current, portal: { ...current.portal, stage: out.stage } }));
    if (saved) setLine(null);
  }
  const now = stage ? PORTAL_STAGES.indexOf(stage.stage) : -1;
  return <PageFold id="progress" label="Progress" state={stands(stage ? STAGE_LABELS[stage.stage] : "Not set", data.share, "showProgress")}><div className="pp-in">
    <ol className="pp-steps" aria-label="Where the project stands">
      {PORTAL_STAGES.map((id, i) => {
        const state = i < now ? "done" : i === now ? "current" : "next";
        return <li key={id} className={state}>
          <button type="button" aria-pressed={i === now} disabled={collab.busy || collab.stale}
            title={i === now ? "Where it is now" : `Move to ${STAGE_LABELS[id]}`} onClick={() => i !== now && void save(id)}>
            <span className="pp-dot" aria-hidden="true">{state === "done" ? <Check size={13} strokeWidth={3} /> : null}</span>
            <span className="pp-step-name">{STAGE_LABELS[id]}</span>
          </button>
        </li>;
      })}
    </ol>
    {stage ? <form className="pp-line" onSubmit={(e) => { e.preventDefault(); void save(stage.stage); }}>
      <label className="field"><span className="label">Status line <span className="dim">(optional, the client reads it)</span></span>
        <textarea className="textarea" rows={2} maxLength={STAGE_LINE_MAX} placeholder="Waiting on your look at the new site" value={shown}
          onChange={(e) => setLine(e.target.value.replace(/\n/g, " "))}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (canSave) e.currentTarget.form?.requestSubmit();
          }} /></label>
      <div className="pc-form-actions">
        {(line !== null || canSave) && <Button kind="primary" size="sm" type="submit" disabled={!canSave}>Save line</Button>}
        <Button kind="ghost" size="sm" disabled={collab.busy} onClick={() => void save(null)}>Take the steps off</Button>
        {stage.updatedAt && <span className="pp-when">Set {ago(stage.updatedAt)}</span>}
      </div>
    </form> : <p className="pp-hint">Pick a step and your client sees where things stand, at the top of the share link.</p>}
    <OnLink collab={collab} share={data.share} field="showProgress" />
  </div></PageFold>;
}

// ── Waiting on you ────────────────────────────────────────
function WaitingBlock({ collab, data }: { collab: Collab; data: ProjectCollab }) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState(""), [detail, setDetail] = useState(""), [kind, setKind] = useState<WaitingKind>("answer");
  const rows = data.portal.waiting;
  // what still waits on the client first (shown, then an agent's suggestions), then what they've answered
  const open = [...rows.filter((w) => w.status === "waiting" && !w.suggested), ...rows.filter((w) => w.status === "waiting" && w.suggested),
    ...rows.filter((w) => w.status === "answered")], done = rows.filter((w) => w.status === "done");
  const waiting = open.filter((w) => w.status === "waiting" && !w.suggested).length, answered = open.filter((w) => w.status === "answered").length;
  const [showDone, setShowDone] = useState(false);
  async function add() {
    const saved = await collab.save(() => post<WaitingItem>(collab.base + "/waiting", { title, detail, kind, ...withRef(collab) }), "Couldn’t add it.",
      (current, item) => ({ ...current, portal: { ...current.portal, waiting: [item, ...current.portal.waiting] } }));
    if (saved) { setAdding(false); setTitle(""); setDetail(""); setKind("answer"); }
  }
  return <PageFold id="waiting" label="Waiting on the Client" state={stands([answered && `${answered} answered`, waiting && `${waiting} open`].filter(Boolean).join(" · ") || "Nothing open", data.share, "showWaiting")}><div className="pp-in">
    {adding && <form className="pp-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <label className="field"><span className="label">What you need</span><input className="input" required maxLength={180} placeholder="Confirm the business hours" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label className="field"><span className="label">They send</span><select className="select" value={kind} onChange={(e) => setKind(e.target.value as WaitingKind)}>
        {WAITING_KINDS.map((k) => <option key={k} value={k}>{WAITING_KIND_LABELS[k]}</option>)}</select></label>
      <label className="field pp-wide"><span className="label">Detail <span className="dim">(optional)</span></span><textarea className="textarea" rows={2} maxLength={2000} value={detail} onChange={(e) => setDetail(e.target.value)} /></label>
      <div className="pc-form-actions pc-form-end pp-wide"><Button kind="ghost" size="sm" onClick={() => setAdding(false)}>Cancel</Button><Button kind="primary" size="sm" type="submit" disabled={collab.busy || !title.trim()}>Add</Button></div>
    </form>}
    {open.length > 0 && <ul className="pp-list">{open.map((w) => <WaitingRow key={w.id} collab={collab} data={data} w={w} />)}</ul>}
    {!adding && <div className="pp-adder"><Button size="sm" icon={<Plus size={13} />} disabled={collab.stale} onClick={() => setAdding(true)}>Ask the client</Button></div>}
    {done.length > 0 && <FoldButton open={showDone} onToggle={setShowDone} label="Done" count={done.length} />}
    {done.length > 0 && showDone && <ul className="pp-list">{done.map((w) => <WaitingRow key={w.id} collab={collab} data={data} w={w} />)}</ul>}
    <OnLink collab={collab} share={data.share} field="showWaiting" />
  </div></PageFold>;
}

/** A row's title, its one mark, and its ⋯ menu (its right-click menu too). */
function RowTop({ title, mark, menu }: { title: string; mark: ReactNode; menu: MenuItem[] }) {
  return <div className="pp-row-top"><strong className="pp-row-title">{title}</strong>{mark}
    <div className="row-acts"><Menu label={`More for ${title}`} items={menu} title={title} align="end" /></div></div>;
}

function WaitingRow({ collab, data, w }: { collab: Collab; data: ProjectCollab; w: WaitingItem }) {
  const confirm = useConfirm();
  const [details, setDetails] = useState(false);
  const act = (action: "done" | "reopen" | "show", message: string) => void collab.save(() => patch<WaitingItem>(`${collab.base}/waiting/${w.id}`, { action, ...withRef(collab) }), message,
    (current, row) => ({ ...current, portal: { ...current.portal, waiting: current.portal.waiting.map((x) => (x.id === row.id ? row : x)) } }));
  const remove = async () => {
    if (await confirm({ title: `Remove ${w.title}?`, body: "Your client stops seeing it on the share link. Any files they sent stay in Shared / Inbox.", yes: "Remove", danger: true }))
      void collab.save(() => del(`${collab.base}/waiting/${w.id}`), "Couldn’t remove it.",
        (current) => ({ ...current, portal: { ...current.portal, waiting: current.portal.waiting.filter((x) => x.id !== w.id) } }));
  };
  const chip = w.suggested ? <span className="chip signal">Suggested</span>
    : w.status === "waiting" ? <span className="chip quiet">Waiting</span>
    : w.status === "answered" ? <Chip tone="ok">Answered</Chip> : null;
  const menu: MenuItem[] = [
    ...(!w.suggested && w.status !== "waiting" ? [{ label: "Ask again", disabled: collab.busy, onClick: () => act("reopen", "Couldn’t ask again.") }] : []),
    ...(!w.suggested && w.status === "waiting" ? [{ label: "Mark done", disabled: collab.busy, onClick: () => act("done", "Couldn’t mark it done.") }] : []),
    { label: details ? "Hide details" : "Details", onClick: () => setDetails(!details) },
    "sep", { label: "Remove", danger: true, disabled: collab.busy, onClick: () => void remove() },
  ];
  return <li className={`pp-row row-hover${w.status === "done" ? " is-done" : ""}`} data-ctx="" onContextMenu={(e) => openMenu(e, menu, w.title)}>
    <RowTop title={w.title} mark={chip} menu={menu} />
    {w.detail && <p className="pc-note">{w.detail}</p>}
    {w.suggested && <p className="pp-meta">{w.author?.agent ? `${w.author.agent[0].toUpperCase()}${w.author.agent.slice(1)} suggested this.` : "An agent suggested this."} Your client won’t see it until you show it.</p>}
    {w.answer && <blockquote className="pp-answer">{w.answer}</blockquote>}
    {/* (a picture or a video they sent opens in the OS's viewer, left and right through the others; anything else in a tab) */}
    {w.files.length > 0 && <ul className="pp-files" aria-label="Files they sent" data-media-scope="">{w.files.map((name) => {
      const path = `Shared/Inbox/${name}`, known = data.sharedFiles.some((f) => f.path === path);
      const src = `${collab.base}/shared-file?path=${encodeURIComponent(path)}&inline=1`;
      const media = /\.(png|jpe?g|webp|gif|avif|svg)$/i.test(name) ? "image" : /\.(mp4|mov|webm|m4v)$/i.test(name) ? "video" : null;
      return <li key={name}><a className="pp-file" href={src} target="_blank" rel="noopener" {...(media ? { ...viewable(src, name, media), onClick: onViewClick } : {})}
        title={known ? `Open ${path}` : "It may have been moved out of Shared / Inbox"}><FileText size={13} aria-hidden="true" /> {name} {!media && <ExternalLink size={11} aria-hidden="true" />}</a></li>;
    })}</ul>}
    {w.answeredBy && <p className="pp-meta">{w.status === "done" ? "Answered" : "Sent"} by {typedName(w.answeredBy)}{w.answeredAt ? ` · ${ago(w.answeredAt)}` : ""}</p>}
    {(w.earlier?.length ?? 0) > 0 && <Earlier label="Earlier answers" count={w.earlier!.length}>
      {w.earlier!.map((r, i) => <div key={i} className="pp-earlier-row">{r.answer && <p className="pc-note">{r.answer}</p>}{r.files.length > 0 && <p className="pp-meta">Files: {r.files.join(", ")}</p>}
        {r.answeredBy && <p className="pp-meta">{typedName(r.answeredBy)}{r.answeredAt ? ` · ${ago(r.answeredAt)}` : ""}</p>}</div>)}</Earlier>}
    {details && <div className="pp-more"><p className="pp-meta">They send: {WAITING_KIND_LABELS[w.kind]}</p><AddedBy author={w.author} fallback={w.by} at={w.createdAt} /></div>}
    {w.suggested ? <div className="pp-actions"><Button size="sm" disabled={collab.busy} onClick={() => act("show", "Couldn’t show it.")}>Show to client</Button></div>
      : w.status === "answered" && <div className="pp-actions"><Button size="sm" icon={<Check size={13} />} disabled={collab.busy} onClick={() => act("done", "Couldn’t mark it done.")}>Mark done</Button></div>}
  </li>;
}

function Earlier({ label, count, children }: { label: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <div className="pp-earlier"><FoldButton quiet open={open} onToggle={setOpen} label={label} count={count} />{open && children}</div>;
}

// ── Sign-offs ─────────────────────────────────────────────
const SIGNOFF_ORDER = { pending: 0, changes: 1, approved: 2 } as const;
function SignoffBlock({ collab, data }: { collab: Collab; data: ProjectCollab }) {
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState("milestone:"), [title, setTitle] = useState(""), [note, setNote] = useState(""), [version, setVersion] = useState("");
  const [archived, setArchived] = useState(false);
  // waiting on the client first, then what they sent back, then what they approved
  const sorted = [...data.portal.signoffs].sort((a, b) => SIGNOFF_ORDER[a.status] - SIGNOFF_ORDER[b.status]);
  const rows = sorted.filter((s) => !s.archivedAt), away = sorted.filter((s) => s.archivedAt);
  const pending = rows.filter((s) => s.status === "pending").length, changes = rows.filter((s) => s.status === "changes").length;
  const t = data.signoffTargets;
  const [type, id] = target.split(/:(.*)/s) as [SignoffTarget, string];
  const picked = type === "link" ? t.links.find((x) => x.id === id)?.title : type === "build" ? t.builds.find((x) => x.id === id)?.label : type === "site" ? t.sites.find((x) => x.id === id)?.name : "";
  async function add() {
    const saved = await collab.save(() => post<Signoff>(collab.base + "/signoffs", { targetType: type, ...(id && { targetId: id }), title, note, ...(type === "milestone" && { version }), ...withRef(collab) }),
      "Couldn’t ask for sign-off.", (current, row) => ({ ...current, portal: { ...current.portal, signoffs: [row, ...current.portal.signoffs] } }));
    if (saved) { setAdding(false); setTarget("milestone:"); setTitle(""); setNote(""); setVersion(""); }
  }
  return <PageFold id="signoffs" label="Sign-Offs" state={stands([changes && `${changes} need${changes === 1 ? "s" : ""} changes`, pending && `${pending} waiting`].filter(Boolean).join(" · ") || (rows.length ? "All approved" : "None asked for"), data.share, "showSignoffs")}><div className="pp-in">
    {adding && <form className="pp-form" onSubmit={(e) => { e.preventDefault(); void add(); }}>
      <label className="field pp-wide"><span className="label">What to sign off</span><select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
        <option value="milestone:">A milestone (name it below)</option>
        {t.builds.length > 0 && <optgroup label="App builds">{t.builds.map((b) => <option key={b.id} value={`build:${b.id}`}>{b.platform === "ios" ? "iPhone" : "Android"} · {b.label}{b.shared ? "" : " (not on the link)"}</option>)}</optgroup>}
        {t.sites.length > 0 && <optgroup label="Websites">{t.sites.map((s) => <option key={s.id} value={`site:${s.id}`}>{s.name}</option>)}</optgroup>}
        {t.links.length > 0 && <optgroup label="Pinned links">{t.links.map((l) => <option key={l.id} value={`link:${l.id}`}>{l.title}</option>)}</optgroup>}
      </select></label>
      <label className="field"><span className="label">Title{type !== "milestone" && <span className="dim"> (optional)</span>}</span>
        <input className="input" required={type === "milestone"} maxLength={180} placeholder={picked || "Home page redesign"} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      {type === "milestone" && <label className="field"><span className="label">Version <span className="dim">(optional)</span></span><input className="input" maxLength={120} placeholder="v2" value={version} onChange={(e) => setVersion(e.target.value)} /></label>}
      <label className="field pp-wide"><span className="label">What to check <span className="dim">(optional)</span></span><textarea className="textarea" rows={2} maxLength={SIGNOFF_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      {type !== "milestone" && <p className="pp-hint pp-wide">The OS records exactly which version is up for sign-off{type === "build" ? ", with the build’s fingerprint" : ""}.</p>}
      <div className="pc-form-actions pc-form-end pp-wide"><Button kind="ghost" size="sm" onClick={() => setAdding(false)}>Cancel</Button><Button kind="primary" size="sm" type="submit" disabled={collab.busy || (type === "milestone" && !title.trim())}>Ask for sign-off</Button></div>
    </form>}
    {rows.length > 0 && <ul className="pp-list">{rows.map((s) => <SignoffRow key={s.id} collab={collab} s={s} />)}</ul>}
    {!adding && <div className="pp-adder"><Button size="sm" icon={<Plus size={13} />} disabled={collab.stale} onClick={() => setAdding(true)}>Ask for sign-off</Button></div>}
    {away.length > 0 && <FoldButton open={archived} onToggle={setArchived} label="Archived" count={away.length} />}
    {away.length > 0 && archived && <ul className="pp-list">{away.map((s) => <SignoffRow key={s.id} collab={collab} s={s} />)}</ul>}
    <OnLink collab={collab} share={data.share} field="showSignoffs" />
  </div></PageFold>;
}

function SignoffRow({ collab, s }: { collab: Collab; s: Signoff }) {
  const confirm = useConfirm();
  const [details, setDetails] = useState(false);
  const act = (action: "rerequest" | "archive" | "unarchive", message: string) => void collab.save(() => patch<Signoff>(`${collab.base}/signoffs/${s.id}`, { action, ...withRef(collab) }), message,
    (current, row) => ({ ...current, portal: { ...current.portal, signoffs: current.portal.signoffs.map((x) => (x.id === row.id ? row : x)) } }));
  const remove = async () => {
    if (await confirm({ title: `Remove the sign-off for ${s.title}?`, body: "Your client stops seeing it on the share link. Its decision and tasks stay.", yes: "Remove", danger: true }))
      void collab.save(() => del(`${collab.base}/signoffs/${s.id}`), "Couldn’t remove it.",
        (current) => ({ ...current, portal: { ...current.portal, signoffs: current.portal.signoffs.filter((x) => x.id !== s.id) } }));
  };
  const chip = s.status === "pending" ? <span className="chip quiet">{SIGNOFF_LABELS.pending}</span>
    : s.status === "approved" ? <Chip tone="ok">{SIGNOFF_LABELS.approved}</Chip> : <span className="chip alert">{SIGNOFF_LABELS.changes}</span>;
  const again = s.status !== "pending" && !s.archivedAt;
  const menu: MenuItem[] = [
    ...(again ? [{ label: "Request sign-off again", disabled: collab.busy, onClick: () => act("rerequest", "Couldn’t ask again.") }] : []),
    { label: details ? "Hide details" : "Details", onClick: () => setDetails(!details) },
    { label: s.archivedAt ? "Bring back" : "Archive", disabled: collab.busy, onClick: () => act(s.archivedAt ? "unarchive" : "archive", "Couldn’t change it.") },
    "sep", { label: "Remove", danger: true, disabled: collab.busy, onClick: () => void remove() },
  ];
  return <li className="pp-row row-hover" data-ctx="" onContextMenu={(e) => openMenu(e, menu, s.title)}>
    <RowTop title={s.title} mark={chip} menu={menu} />
    {s.targetVersion && <p className="pp-meta">{s.targetVersion}</p>}
    {s.note && <p className="pc-note">{s.note}</p>}
    {s.status !== "pending" && s.decidedBy && <div className={`pp-stamp ${s.status}`}>
      <strong>{s.status === "approved" ? "Approved" : "Changes asked for"}</strong> by {typedName(s.decidedBy)}{s.decidedAt ? ` · ${ago(s.decidedAt)}` : ""}
      {s.responseNote && <blockquote className="pp-answer">{s.responseNote}</blockquote>}
      {s.status === "approved" && s.decisionId && <p className="pp-meta">Logged as a decision.</p>}
      {s.status === "changes" && s.taskId && <p className="pp-meta">Their notes are a high-priority task now.</p>}
    </div>}
    {(s.rounds?.length ?? 0) > 0 && <Earlier label="Earlier rounds" count={s.rounds!.length}>
      {s.rounds!.map((r, i) => <div key={i} className="pp-earlier-row"><p className="pp-meta">{r.status === "approved" ? "Approved" : "Changes asked for"} by {typedName(r.decidedBy)} · {ago(r.decidedAt)}{r.targetVersion ? ` · ${r.targetVersion}` : ""}</p>
        {r.responseNote && <p className="pc-note">{r.responseNote}</p>}</div>)}</Earlier>}
    {details && <div className="pp-more"><p className="pp-meta">{SIGNOFF_TARGET_LABELS[s.targetType]}</p><AddedBy author={s.author} fallback={s.by} at={s.createdAt} /></div>}
    {again && s.status === "changes" && <div className="pp-actions"><Button size="sm" disabled={collab.busy} title="A new version is ready: ask the client again" onClick={() => act("rerequest", "Couldn’t ask again.")}>Request sign-off again</Button></div>}
  </li>;
}

// ── Quotes and invoices (Share Portal Phase 2) ──────────
const dollars = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
type BillingRead = BillingInfo & { revision?: string };
const billingStands = (info: BillingInfo) => (info.locked ? "Finance is locked" : info.attached.length ? `${info.attached.length} attached` : "None attached");
/** The project's Billing card: quotes and invoices from Finance put on the share link, for a client signed in with the
 *  PIN, while "On the share link" is on (off on every link until the owner turns it on). Finance's lock holds here: while
 *  it's locked nothing of Finance shows. So the row keeps only how it stands ("2 attached"); names, numbers and amounts
 *  live in BillingDocs, on the page only while the row can be seen. */
function BillingBlock({ collab, data }: { collab: Collab; data: ProjectCollab }) {
  const [state, setState] = useState("");
  const [gone, setGone] = useState(false);
  const shown = useFoldShown("billing");
  const path = collab.base + "/billing";
  const read = useCallback(async () => {
    try { const info = await api<BillingRead>(path); setState(billingStands(info)); return info; }
    catch (e) { if (e instanceof ApiError && e.status === 404) setGone(true); return null; }
  }, [path]);
  const first = useRef(shown);
  useEffect(() => { if (!first.current) void read(); }, [read]); // (folded: read once for how it stands; open, BillingDocs reads it)
  if (gone) return null;
  return <PageFold id="billing" label={<>Quotes &amp; Invoices</>} state={stands(state, data.share, "showBilling").replace(/^ · /, "")}><div className="pp-in pp-billing">
    {shown && <BillingDocs collab={collab} path={path} read={read} stood={(info) => setState(billingStands(info))} />}
    <OnLink collab={collab} share={data.share} field="showBilling" />
  </div></PageFold>;
}

/** What's attached and what could be. Drawn only while its row can be seen: folded, it's gone from the page with
 *  everything it read, and opened again it asks the server first. Finance locking meanwhile (here, in another tab, or by
 *  itself after its idle time) takes it off the page too. (The lock is watched on its own address: reading the card
 *  counts as using Finance, which would keep it unlocked.) */
function BillingDocs({ collab, path, read, stood }: { collab: Collab; path: string; read: () => Promise<BillingRead | null>; stood: (info: BillingInfo) => void }) {
  const { s } = useStore();
  const confirm = useConfirm();
  const [info, setInfo] = useState<BillingRead | null>(null);
  const [pick, setPick] = useState("");
  const [looked, setLooked] = useState(0);
  useEffect(() => { // back at this window: Finance may have been locked in another one
    const look = () => { if (document.visibilityState === "visible") setLooked((n) => n + 1); };
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => { window.removeEventListener("focus", look); document.removeEventListener("visibilitychange", look); };
  }, []);
  const { unlocked } = useFinanceLock(s.financeRev + looked);
  const asked = useRef(0);
  const load = useCallback(async () => {
    const ask = ++asked.current, next = await read();
    if (ask === asked.current && next) setInfo(next);
  }, [read]);
  useEffect(() => {
    setInfo(null);
    void load();
    return () => { asked.current++; }; // (an answer from before it folded or locked isn't shown)
  }, [load, unlocked]);
  if (!unlocked || info?.locked) return <p className="pp-banner" role="note"><Lock size={13} aria-hidden="true" /> Finance is locked. Unlock it in Finance to see or change what’s on this card.</p>;
  if (!info) return <p className="muted" role="status">Loading…</p>;
  const refs = info.attached.map(({ kind, id }): BillingRef => ({ kind, id }));
  // each change is made on the list as it was shown (its revision): one made on an older list is refused, and the card
  // reads the list again (review round 1)
  const save = (docs: BillingRef[]) => void collab.save(() => put<BillingRead>(path, { docs, revision: info.revision, ...withRef(collab) }), "Couldn’t change the Billing card.",
    (current, next) => { setInfo(next); stood(next); return current; }, (e) => { if (e instanceof ApiError && (e.status === 423 || e.status === 409)) void load(); return false; });
  const label = (r: { kind: string; number: string; client: string }) => `${r.kind === "invoice" ? "Invoice" : "Quote"} ${r.number}${r.client ? ` · ${r.client}` : ""}`;
  const off = async (r: { kind: BillingRef["kind"]; id: string; number: string; client: string }) => {
    if (await confirm({ title: `Take ${label(r)} off the card?`, body: "Your client stops seeing it on the share link. It stays in Finance.", yes: "Take off", danger: true }))
      save(refs.filter((x) => !(x.kind === r.kind && x.id === r.id)));
  };
  return <>
    <p className="pp-hint">Only someone signed in with the collaborator PIN sees these, and only once <b>On the share link</b> is on. Drafts and void ones never show.</p>
    {info.choices.length > 0 && refs.length < BILLING_MAX && <form className="pp-bill-add" onSubmit={(e) => { e.preventDefault(); const at = pick.indexOf(":"); if (at > 0) { save([...refs, { kind: pick.slice(0, at) as BillingRef["kind"], id: pick.slice(at + 1) }]); setPick(""); } }}>
      <label className="field"><span className="label">Attach a quote or invoice from Finance</span><select className="select" value={pick} onChange={(e) => setPick(e.target.value)}>
        <option value="">Choose a quote or an invoice</option>
        {info.choices.map((c) => <option key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>{label(c)} · {BILLING_STATUS_LABELS[c.status] ?? c.status} · {dollars(c.total)}</option>)}
      </select></label>
      <Button size="sm" type="submit" disabled={!pick || collab.busy}>Attach</Button>
    </form>}
    {info.attached.length > 0 && <ul className="pp-list">{info.attached.map((r) => <li key={`${r.kind}:${r.id}`} className="pp-row row-hover">
      <div className="pp-row-top"><strong className="pp-row-title">{label(r)}</strong><span className="pp-meta">{dollars(r.total)}</span>
        <span className={`chip ${r.status === "paid" || r.status === "accepted" ? "ok" : r.status === "overdue" || r.status === "declined" ? "alert" : "quiet"}`}>{BILLING_STATUS_LABELS[r.status] ?? r.status}</span>
        <div className="row-acts"><IconButton icon={<X size={14} />} label={`Take ${label(r)} off the card`} title="Take off" disabled={collab.busy} onClick={() => void off(r)} /></div></div>
      {!r.shown && <p className="pp-meta">Not shown on the link while it’s a {BILLING_STATUS_LABELS[r.status]?.toLowerCase() ?? "draft"}.</p>}
    </li>)}</ul>}
    {info.missing > 0 && <p className="pp-meta">{info.missing === 1 ? "One document" : `${info.missing} documents`} attached here {info.missing === 1 ? "is" : "are"} no longer in Finance.</p>}
    {!info.choices.length && !info.attached.length && <p className="pp-meta">No quotes or invoices in Finance yet.</p>}
  </>;
}
