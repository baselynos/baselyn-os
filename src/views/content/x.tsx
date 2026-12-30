// X: a draft queue, not a feed. Write posts, replies and quotes; the crew (Apollo via the agent API, or "Suggest"
// with Codex / Claude / an agent) drafts from the Digest, Ideas and what's in production; review them in batches;
// "Open in X" fills x.com's own composer and the owner presses Post. Nothing posts by itself (server/x.ts).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AtSign, Bookmark, Check, ExternalLink, Loader2, MessageSquareReply, PencilLine, Plus, RotateCcw, Send, Sparkles, Trash2, Users, X as XIcon } from "lucide-react";
import { HelperPick, useModel, useThinkers } from "../../components/HelperPick";
import { api, del, patch, post, type Preview, type XDraft } from "../../lib/api";
import { stock } from "../../lib/instance";
import { ask, last } from "../../lib/answers";
import { toast, useStore } from "../../lib/store";
import { ago } from "../../lib/format";
import { X_LIMIT, xIntentUrl, xLength, xStatusId } from "../../lib/x-text";
import { Button, EmptyLine, Field, Loading, Menu, PageHead, Sec, Seg } from "../../components/ui";
import type { MenuItem } from "../../components/ContextMenu";
import { confirmBox, Dialog } from "../../components/Dialog";
import { LinkLine } from "./linkcard";
import { FormError } from "../form-error";
import { PopButton, who } from "./common";
import "./social.css";

type XState = { drafts: XDraft[]; previews: Record<string, Preview>; counts: Record<string, number>; today: string };
const keep = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} };
const load = (k: string, d = "") => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const localDay = (d = new Date()) => d.toLocaleDateString("en-CA");
const dayLabel = (day: string | null) => {
  if (!day) return "No day";
  const t = localDay(), tm = new Date(); tm.setDate(tm.getDate() + 1);
  if (day === t) return "Today";
  if (day === localDay(tm)) return "Tomorrow";
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
};

export function useXQueue() {
  const [st, setSt] = useState<XState | null>(() => last<XState>("/os/api/content/x"));
  const reload = useCallback(() => ask<XState>("/os/api/content/x").then(setSt).catch(() => {}), []);
  useEffect(() => { reload(); }, [reload]);
  // link previews for replies/sources arrive in the background
  const waiting = st?.drafts.some((x) => (x.targetUrl && !st.previews[x.targetUrl]) || (x.sourceUrl && !st.previews[x.sourceUrl])) ?? false;
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(reload, 3000);
    return () => clearTimeout(t);
  }, [waiting, st, reload]);
  return { st, reload, setSt };
}

export function XView() {
  const { d } = useStore();
  const { st, reload, setSt } = useXQueue();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [composing, setComposing] = useState<null | { kind: XDraft["kind"]; targetUrl?: string }>(null);
  const [showPosted, setShowPosted] = useState(false);
  const [picking, setPicking] = useState(false); // choosing several to approve or dismiss at once

  const replace = (x: XDraft) => setSt((s) => (s ? { ...s, drafts: s.drafts.map((y) => (y.id === x.id ? x : y)) } : s));
  const upd = async (x: XDraft, body: Partial<XDraft> & { postedUrl?: string }, msg?: string) => {
    try { replace(await patch<XDraft>(`/os/api/content/x/${x.id}`, body)); if (msg) toast(d, msg); if (body.state || body.postedUrl !== undefined) reload(); }
    catch (e: any) { toast(d, e.message, true); }
  };
  const bulk = async (action: "approve" | "dismiss", ids: string[]) => {
    try { const r = await post<{ changed: number }>("/os/api/content/x/batch", { ids, action }), left = ids.length - r.changed; toast(d, `${action === "approve" ? "Approved" : "Dismissed"} ${r.changed}${left ? `, ${left} left as ${left > 1 ? "they were" : "it was"}` : ""}`); setSel(new Set()); setPicking(false); reload(); }
    catch (e: any) { toast(d, e.message, true); }
  };

  if (!st) return <div className="page"><Loading label="Loading X drafts…" /></div>;
  const by = (s: XDraft["state"]) => st.drafts.filter((x) => x.state === s);
  const suggested = by("suggested"), drafts = by("draft"), approved = by("approved").sort((a, b) => (a.day ?? "9").localeCompare(b.day ?? "9"));
  const posted = by("posted").sort((a, b) => (b.postedAt ?? "").localeCompare(a.postedAt ?? ""));
  const today = localDay();
  const todays = approved.find((x) => x.day === today) ?? suggested.find((x) => x.day === today) ?? null;
  const postedToday = posted.some((x) => x.postedAt && localDay(new Date(x.postedAt)) === today);
  const picked = suggested.filter((x) => sel.has(x.id)).map((x) => x.id); // one that left To Review (kept as a draft, approved) left the pick
  const allSel = suggested.length > 0 && picked.length === suggested.length;

  const card = (x: XDraft) => <DraftCard key={x.id} x={x} st={st} upd={upd} reload={reload} />;
  const toX = (label: string, url: string, icon: ReactNode): MenuItem => ({ label, icon, hint: "x.com", onClick: () => { window.open(url, "_blank", "noopener"); } });

  return (
    <div className="page xq">
      <PageHead title="X Drafts"
        sub="Nothing posts by itself."
        help="Write and review here, then Open in X puts the words in X's own box and you press Post."
        actions={<>
          <Menu label="More" align="end" items={[
            { label: "Reply to a post", icon: <MessageSquareReply size={13} />, onClick: () => setComposing({ kind: "reply" }) },
            "sep",
            toX("Your bookmarks", "https://x.com/i/bookmarks", <Bookmark size={13} />),
            toX("Following", "https://x.com/home", <Users size={13} />),
            toX("Mentions", "https://x.com/notifications/mentions", <AtSign size={13} />),
          ]} />
          <Button kind="primary" icon={<Plus size={13} />} onClick={() => setComposing({ kind: "post" })}>New post</Button>
        </>} />

      {composing && <Composer init={composing} onClose={() => setComposing(null)} onSaved={() => { setComposing(null); reload(); }} />}

      <Sec label="Today" />
      <div className="panel">
        {todays ? <DraftCard x={todays} st={st} upd={upd} reload={reload} big /> : <EmptyLine>{postedToday ? "You posted today." : "Nothing planned for today."}</EmptyLine>}
      </div>

      <Sec label={suggested.length ? `To Review · ${suggested.length}` : "To Review"} right={<>
        {(suggested.length > 1 || picking) && <Button kind="ghost" size="sm" pressed={picking} onClick={() => { setPicking(!picking); setSel(new Set()); }}>Select</Button>}
        <SuggestButton onDone={reload} />
      </>} />
      {picking && (
        <div className="bulk-bar">
          <b>{picked.length} selected</b><Button kind="ghost" size="sm" onClick={() => setSel(allSel ? new Set() : new Set(suggested.map((x) => x.id)))}>{allSel ? "Clear" : "Select all"}</Button><div className="grow" />
          <Button size="sm" icon={<Check size={12} />} disabled={!picked.length} onClick={() => bulk("approve", picked)}>Approve</Button>
          <Button kind="ghost" size="sm" icon={<XIcon size={12} />} disabled={!picked.length} onClick={async () => { if (await confirmBox({ title: `Dismiss ${picked.length} suggestion${picked.length > 1 ? "s" : ""}?`, body: "They leave To Review. Suggest remembers them so it doesn't repeat them.", yes: "Dismiss", danger: true })) bulk("dismiss", picked); }}>Dismiss</Button>
        </div>
      )}
      <div className="panel">
        {suggested.map((x) => (
          <DraftCard key={x.id} x={x} st={st} upd={upd} reload={reload} selected={sel.has(x.id)} onSelect={picking ? () => setSel((s) => { const n = new Set(s); n.has(x.id) ? n.delete(x.id) : n.add(x.id); return n; }) : undefined} />
        ))}
        {!suggested.length && <EmptyLine>Nothing to review. Suggest asks for a few.</EmptyLine>}
      </div>

      {drafts.length > 0 && <><Sec label={`Your Drafts · ${drafts.length}`} /><div className="panel">{drafts.map(card)}</div></>}
      {approved.length > 0 && <><Sec label={`Planned · ${approved.length}`} /><div className="panel">{approved.map(card)}</div></>}
      {posted.length > 0 && <>
        <Sec label={`Posted · ${posted.length}`} open={showPosted} onToggle={setShowPosted} />
        {showPosted && <div className="panel">{posted.slice(0, 40).map(card)}</div>}
      </>}
    </div>
  );
}

// ── One post, reply or quote: edit in place, then approve / open in X / mark posted ──
function DraftCard({ x, st, upd, reload, big, selected, onSelect }: {
  x: XDraft; st: XState; upd: (x: XDraft, b: any, m?: string) => Promise<void>; reload: () => void; big?: boolean; selected?: boolean; onSelect?: () => void;
}) {
  const { d } = useStore();
  const [body, setBody] = useState(x.body);
  const [postedUrl, setPostedUrl] = useState("");
  const [opened, setOpened] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setBody(x.body), [x.body]);
  useEffect(() => { const t = ta.current; if (t) { t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; } }, [body]);
  const len = xLength(x.kind === "quote" && x.targetUrl ? `${body}\n${x.targetUrl}` : body);
  const over = len > X_LIMIT;
  const locked = x.state === "posted";
  const save = () => { if (body !== x.body) upd(x, { body }); };
  const target = x.targetUrl ? st.previews[x.targetUrl] : null;
  const source = x.sourceUrl ? st.previews[x.sourceUrl] : null;
  const open = () => {
    if (body !== x.body) upd(x, { body });
    window.open(xIntentUrl({ kind: x.kind, body, targetUrl: x.targetUrl }), "_blank", "noopener");
    setOpened(true);
  };
  const remove = async () => {
    if (!await confirmBox({ title: "Delete this draft for good?", yes: "Delete", danger: true })) return;
    try { await del(`/os/api/content/x/${x.id}`); reload(); } catch (e: any) { toast(d, e.message, true); }
  };
  const approve = () => upd(x, { body, state: "approved" }, "Approved, planned for the next open day");
  const openX: MenuItem = { label: "Open in X", note: "You press Post there", icon: <Send size={13} />, disabled: !body.trim(), onClick: open };
  const more: MenuItem[] = x.state === "suggested" ? [...(big ? [openX] : []), { label: "Keep as a draft", icon: <PencilLine size={13} />, onClick: () => { void upd(x, { body, state: "draft" }, "Moved to your drafts"); } }, { label: "Dismiss", icon: <XIcon size={13} />, onClick: () => { void upd(x, { state: "dismissed" }, "Dismissed"); } }]
    : x.state === "draft" ? [openX, "sep", { label: "Delete", icon: <Trash2 size={13} />, danger: true, onClick: () => { void remove(); } }]
    : x.state === "approved" ? [{ label: "Back to draft", icon: <RotateCcw size={13} />, onClick: () => { void upd(x, { state: "draft" }); } }] : [];
  const from = x.author === "bruce" ? "You" : who(x.author);
  return (
    <div className={`xd ${big ? "big" : ""} ${selected ? "selected" : ""}`}>
      {onSelect && <input type="checkbox" checked={!!selected} onChange={onSelect} aria-label="Select this suggestion" />}
      <div className="xd-main">
        {x.targetUrl && <LinkLine url={x.targetUrl} preview={target} fallbackTitle="Post on X" lead={x.kind === "reply" ? "Replying to" : "Quoting"} />}
        {locked ? <div className="xd-body">{x.body}</div> : (
          <textarea data-draft="" ref={ta} className="xd-text" aria-label={x.kind === "reply" ? "Your reply" : "The post"} value={body} rows={1} placeholder={x.kind === "reply" ? "Your reply" : "What's the post?"}
            onChange={(e) => setBody(e.target.value)} onBlur={save} />
        )}
        <div className="xd-foot">
          <span className="xd-meta"><span>{locked ? `Posted ${x.postedAt ? ago(x.postedAt) : ""}` : `${from} · ${ago(x.createdAt)}`}{x.why && <span className="help">{x.why}</span>}</span>
            {x.sourceUrl && <a className="link-btn" href={x.sourceUrl} target="_blank" rel="noreferrer noopener" title={x.sourceUrl}><span className="ellipsis">{source?.title && source.title !== x.sourceUrl ? source.title : "Where it came from"}</span></a>}
            {len > X_LIMIT - 40 && <span className={over ? "alert-text" : ""} title="X counts each link as 23">{len}/{X_LIMIT}{over ? ", too long without X Premium" : ""}</span>}</span>
          {!locked && (
            <select className="select sm" aria-label="Planned for" value={x.day ?? ""} onChange={(e) => upd(x, { day: e.target.value || null })} title="Planned for">
              <option value="">No day</option>
              {Array.from({ length: 14 }, (_, i) => { const t = new Date(); t.setDate(t.getDate() + i); const v = localDay(t); return <option key={v} value={v}>{dayLabel(v)}</option>; })}
              {x.day && x.day < localDay() && <option value={x.day}>{dayLabel(x.day)} (past)</option>}
            </select>
          )}
          {(x.state === "suggested" || x.state === "draft") && <Button size="sm" icon={<Check size={12} />} disabled={!body.trim()} onClick={approve}>Approve</Button>}
          {x.state === "approved" && <Button size="sm" icon={<Send size={12} />} disabled={!body.trim()} onClick={open} title="Opens X's own box with this text. You press Post.">Open in X</Button>}
          {locked && x.postedUrl && <a className="btn sm ghost" href={x.postedUrl} target="_blank" rel="noreferrer noopener"><ExternalLink size={12} /> View on X</a>}
          {more.length > 0 && <Menu label="More" align="end" items={more} />}
        </div>
        {opened && !locked && (
          <div className="xd-posted">
            <input className="input" aria-label="Link of the post" value={postedUrl} placeholder="Posted it? Paste its link (optional)" onChange={(e) => setPostedUrl(e.target.value)} />
            <Button size="sm" icon={<Check size={12} />} onClick={() => upd(x, { postedUrl: postedUrl.trim() }, "Marked posted")}>Mark posted</Button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── New post / reply / quote ──
function Composer({ init, onClose, onSaved }: { init: { kind: XDraft["kind"]; targetUrl?: string }; onClose: () => void; onSaved: () => void }) {
  const { d } = useStore();
  const [kind, setKind] = useState(init.kind);
  const [targetUrl, setTargetUrl] = useState(init.targetUrl ?? "");
  const [body, setBody] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const written = !!body.trim() || !!sourceUrl.trim() || targetUrl.trim() !== (init.targetUrl ?? "");
  const len = xLength(kind === "quote" && targetUrl ? `${body}\n${targetUrl}` : body);
  const needsTarget = kind !== "post";
  const targetOk = !needsTarget || (kind === "reply" ? !!xStatusId(targetUrl) : /^https?:\/\//.test(targetUrl));
  const save = async (state: "draft" | "approved") => {
    setBusy(true); setErr("");
    try {
      await post("/os/api/content/x", { kind, body, targetUrl: needsTarget ? targetUrl : null, sourceUrl: sourceUrl || null, state, day: state === "approved" ? localDay() : null });
      toast(d, state === "approved" ? "Approved for today" : "Saved to your drafts");
      onSaved();
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <Dialog title={kind === "reply" ? "New Reply" : kind === "quote" ? "New Quote" : "New Post"} onClose={onClose} busy={busy} unsaved={written}
      footer={<>
        <span className={`small ${len > X_LIMIT ? "alert-text" : "dim"}`}>{len}/{X_LIMIT}</span><div className="grow" />
        <Button kind="ghost" disabled={busy || !targetOk} onClick={() => save("draft")}>Save draft</Button>
        <Button kind="primary" icon={<Check size={13} />} disabled={busy || !body.trim() || !targetOk} onClick={() => save("approved")}>Approve for today</Button>
      </>}>
      <Field label="Kind"><Seg label="Kind" value={kind} onChange={setKind} options={[{ id: "post", label: "Post" }, { id: "reply", label: "Reply" }, { id: "quote", label: "Quote" }]} /></Field>
      {needsTarget && (
        <Field label={kind === "reply" ? "The post you're replying to" : "What you're quoting"} error={targetUrl && !targetOk ? (kind === "reply" ? "That isn't a link to a post on X." : "Paste a full link.") : undefined}>
          <input className="input" autoFocus value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} placeholder={kind === "reply" ? "https://x.com/name/status/…" : "A post on X, or any page"} />
        </Field>
      )}
      <Field label={kind === "reply" ? "Your reply" : "The post"}><textarea data-draft="" className="textarea" autoFocus={!needsTarget} rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder={kind === "reply" ? "Your reply" : "What's the post?"} /></Field>
      <Field label="Where the idea came from (optional)"><input className="input" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="A link, kept with the draft and never posted" /></Field>
      <FormError>{err}</FormError>
    </Dialog>
  );
}

// ── Suggest: the crew drafts a few from what the owner ticks ──
function SuggestButton({ onDone }: { onDone: () => void }) {
  const { d } = useStore();
  const thinkers = useThinkers() ?? []; // the shared list every picker follows (HelperPick)
  const [via, setVia] = useState(() => load("bwos.x.via", "codex"));
  const [model, setModel] = useModel(via);
  const [count, setCount] = useState(() => Number(load("bwos.x.count", "3")) || 3);
  const [src, setSrc] = useState(() => { try { return JSON.parse(load("bwos.x.src", "")) as { digest: boolean; ideas: boolean; projects: boolean }; } catch { return { digest: true, ideas: true, projects: true }; } });
  const [focus, setFocus] = useState(() => load("bwos.x.focus", ""));
  const [busy, setBusy] = useState(false);
  useEffect(() => { keep("bwos.x.via", via); keep("bwos.x.count", String(count)); keep("bwos.x.src", JSON.stringify(src)); keep("bwos.x.focus", focus); }, [via, count, src, focus]);
  // Apollo is the crew's social voice — offer him first when he's on the API
  const ordered = useMemo(() => [...thinkers].sort((a, b) => Number(b.id.toLowerCase() === "apollo") - Number(a.id.toLowerCase() === "apollo")), [thinkers]);
  const go = async () => {
    setBusy(true);
    try {
      const r = await post<{ made: number; by: string }>("/os/api/content/x/suggest", { via, model, count, focus, ...src });
      toast(d, r.made ? `${r.made} suggestion${r.made > 1 ? "s" : ""} from ${r.by}, ready to review` : `${r.by} didn't come back with any`);
      onDone();
    } catch (e: any) { toast(d, e.message, true); } finally { setBusy(false); }
  };
  const tick = (k: keyof typeof src) => setSrc({ ...src, [k]: !src[k] });
  return (
    <PopButton text={busy ? "Drafting…" : "Suggest"} label="Ask for a few posts" size="sm" align="end" icon={busy ? <Loader2 size={12} className="spin" /> : <Sparkles size={12} />} disabled={busy}>
      <Field label="Angle (optional)"><input className="input" value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="Launch week" /></Field>
      <Field label="How many"><Seg label="How many" value={String(count)} onChange={(v) => setCount(Number(v))} options={["1", "3", "5", "7"].map((n) => ({ id: n, label: n }))} /></Field>
      <Field label="Who drafts them"><HelperPick via={via} onVia={setVia} model={model} onModel={setModel} helpers={ordered.length ? ordered : undefined} title="Who drafts them" /></Field>
      <div>
        <div className="label">What they see<span className="help">Each one lands in To Review, one per open day.</span></div>
        <label className="pop-check"><input type="checkbox" checked={src.digest} onChange={() => tick("digest")} /> {stock("Jade's latest digest", "Latest daily digest")}</label>
        <label className="pop-check"><input type="checkbox" checked={src.ideas} onChange={() => tick("ideas")} /> Your saved ideas</label>
        <label className="pop-check"><input type="checkbox" checked={src.projects} onChange={() => tick("projects")} /> Where your videos stand</label>
      </div>
      <div className="field-hint">Your recent posts go along too, and the ones you turned down, so nothing repeats.</div>
      <Button kind="primary" disabled={busy || (!src.digest && !src.ideas && !src.projects && !focus.trim())} icon={<Sparkles size={13} />} onClick={go}>Suggest {count}</Button>
    </PopButton>
  );
}
