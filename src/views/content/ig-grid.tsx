// Feed grid: the brand's Instagram profile as it will look on a phone. Three columns of 3:4
// tiles with hairline gaps, the reel and carousel marks, up to 3 pinned posts first, and the profile around it (name,
// category, bio, links in bio, highlights) that the owner and the crew fill in. Drag a tile to move it (on a phone: hold,
// then drag), or tap it and use the arrows. The IG-NN codes say nothing about order: the yellow numbers are the order
// to post in (1 first), which builds this grid from the bottom up. Server: GET/PUT /os/api/ig/grid, PUT /os/api/ig/profile.
// Plan / Live: Plan is the above, every post the owner is planning;
// Live is only what's up, in the order Instagram shows it (src/lib/ig-live.ts), to look at, not to move. The choice is
// kept per browser.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, Clapperboard, Copy, ExternalLink, Grid3x3, Link2, Loader2, Pencil, Pin, PinOff, SquareUser } from "lucide-react";
import { api, put } from "../../lib/api";
import { stock } from "../../lib/instance";
import { demoNet, isDemo } from "../../lib/demo-mode";
import { demoFileUrl } from "../../lib/demo-art";
import { toast, useStore } from "../../lib/store";
import { SlideView } from "../../components/Slide";
import type { Aspect } from "../../lib/slides";
import type { Field as IgField, Profile } from "../../lib/ig-fields";
import { liveGrid, type Placed } from "../../lib/ig-live";
import { igTab, thumbUrl, type IgPost } from "./instagram";
import { Button, copyText, EmptyLine, Field, IconButton, Loading, Sec, Seg } from "../../components/ui";
import { Dialog } from "../../components/Dialog";
import { FormError } from "../form-error";
import { who as whoIs } from "./common";
import "./content.css";

type GridData = { rootId: string; profile: Profile; posts: IgPost[]; pinMax: number; fields: IgField[] };
type View = "plan" | "live";
const PHONE = 390, GAP = 2; // an iPhone-width profile; Instagram's grid has hairline gaps
const RATIO: Record<string, number> = { "4:5": 4 / 5, "3:4": 3 / 4, "1:1": 1, "9:16": 9 / 16 };
const profileFileUrl = (rootId: string, rel: string, w = 240) => (isDemo() ? demoFileUrl(`profile/${rel}`) : `/os/api/ig/profile/file?root=${encodeURIComponent(rootId)}&rel=${encodeURIComponent(rel)}&w=${w}`);
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
// Plan or Live, remembered in this browser (storage can be off: then it's Plan every time)
const VIEW_KEY = "bwos.ig.grid";
const readView = (): View => { try { return localStorage.getItem(VIEW_KEY) === "live" ? "live" : "plan"; } catch { return "plan"; } };
const keepView = (v: View) => { try { localStorage.setItem(VIEW_KEY, v); } catch {} };
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
/** When a posted post went up, as the side box says it. */
const wentUp = (x: Placed<IgPost> | undefined) => (x?.at != null ? `went up ${day(x.at)}` : x?.post.postedUrl ? "its link doesn't name the post" : "no link yet");
/** The post's own link on Instagram, when it has one the browser can open. */
const linkOf = (p: IgPost) => (p.postedUrl && /^https:\/\//i.test(p.postedUrl) ? p.postedUrl : null);
const joinNames = (names: string[]) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

// `first`: the OS's own brand, whose stand-in picture is the OS icon until a profile picture is set
export function FeedGrid({ rootId, brandName, handle, first }: { rootId: string; brandName: string; handle: string; first: boolean }) {
  const { d } = useStore();
  const [data, setData] = useState<GridData | null>(null);
  const [order, setOrder] = useState<IgPost[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [labels, setLabels] = useState(true);
  const [view, setView] = useState<View>(readView);
  const live = view === "live";
  const [editing, setEditing] = useState(false);
  const [ghost, setGhost] = useState<{ id: string; x: number; y: number } | null>(null);
  const cells = useRef(new Map<string, HTMLElement>());
  const press = useRef<{ id: string; x0: number; y0: number; pid: number; touch: boolean; timer?: ReturnType<typeof setTimeout>; dragging: boolean } | null>(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wrap = useRef<HTMLDivElement>(null);
  const [pw, setPw] = useState(PHONE); // narrower on a phone screen
  const [stacked, setStacked] = useState(false); // the details under the phone, not beside it (.igg-side's 280px and the 24px gap don't fit)
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { setPw(Math.min(PHONE, Math.floor(el.clientWidth))); setStacked(el.clientWidth < PHONE + 24 + 280); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [!!data]);
  const TILE = (pw - 2 - 2 * GAP) / 3, TILE_H = TILE * 4 / 3; // inside the phone's 1 px border

  const load = useCallback(() => api<GridData>(`/os/api/ig/grid?root=${encodeURIComponent(rootId)}`).then((g) => { setData(g); setOrder(g.posts); }).catch((e) => toast(d, e.message, true)), [rootId]);
  useEffect(() => { load(); }, [load]);

  const save = useCallback((next: IgPost[]) => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      if (demoNet() || !data) return; // the sample grid moves, nothing is kept
      try { await put("/os/api/ig/grid", { rootId: data.rootId, order: next.map((p) => p.id), pinned: next.filter((p) => p.pinned).map((p) => p.id) }); }
      catch (e: any) { toast(d, `Couldn't save the grid: ${e.message}`, true); load(); }
    }, 450);
  }, [data]);
  const commit = (next: IgPost[]) => { setOrder(next); save(next); };
  const viewRef = useRef(view);
  viewRef.current = view;
  // a switch ends any press or drag under way (a drag already moved is saved, as letting go would)
  const pick = (v: View) => {
    const p = press.current;
    if (p) { clearTimeout(p.timer); press.current = null; setGhost(null); if (p.dragging) save(orderRef.current); }
    setView(v); keepView(v); setSel(null);
  };

  // pinned posts stay a block at the top; everything else moves below them
  const pinCount = order.filter((p) => p.pinned).length;
  const moveTo = (list: IgPost[], id: string, to: number) => {
    const from = list.findIndex((p) => p.id === id);
    if (from < 0) return list;
    const pinned = !!list[from].pinned;
    const lo = pinned ? 0 : list.filter((p) => p.pinned).length, hi = pinned ? list.filter((p) => p.pinned).length - 1 : list.length - 1;
    const t = Math.max(lo, Math.min(hi, to));
    if (t === from) return list;
    const n = [...list];
    const [m] = n.splice(from, 1);
    n.splice(t, 0, m);
    return n;
  };
  const togglePin = (id: string) => {
    const p = order.find((x) => x.id === id);
    if (!p || !data) return;
    if (!p.pinned && pinCount >= data.pinMax) return toast(d, `Instagram pins ${data.pinMax} posts at most. Unpin one first.`, true);
    const rest = order.filter((x) => x.id !== id);
    const pins = rest.filter((x) => x.pinned);
    const next = p.pinned
      ? [...pins, { ...p, pinned: 0 }, ...rest.filter((x) => !x.pinned)]
      : [...pins, { ...p, pinned: pins.length + 1 }, ...rest.filter((x) => !x.pinned)];
    commit(next.map((x) => (x.pinned ? { ...x, pinned: next.filter((y) => y.pinned).indexOf(x) + 1 } : x)));
  };

  // drag: mouse moves after 5 px; touch holds 250 ms first (so a swipe still scrolls the page)
  const hit = (x: number, y: number) => {
    for (const [id, el] of cells.current) { const r = el.getBoundingClientRect(); if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return id; }
    return null;
  };
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = press.current;
      if (!p || e.pointerId !== p.pid || viewRef.current === "live") return; // nothing moves in Live
      const dist = Math.hypot(e.clientX - p.x0, e.clientY - p.y0);
      if (!p.dragging) {
        if (p.touch) { if (dist > 8) { clearTimeout(p.timer); press.current = null; } return; }
        if (dist < 5) return;
        p.dragging = true;
      }
      setGhost({ id: p.id, x: e.clientX, y: e.clientY });
      const over = hit(e.clientX, e.clientY);
      if (over && over !== p.id) { const list = orderRef.current; const n = moveTo(list, p.id, list.findIndex((x) => x.id === over)); if (n !== list) setOrder(n); }
    };
    const up = (e: PointerEvent) => {
      const p = press.current;
      if (!p || e.pointerId !== p.pid) return;
      clearTimeout(p.timer);
      press.current = null;
      setGhost(null);
      if (p.dragging) save(orderRef.current);
      else if (e.type === "pointerup") setSel((s) => (s === p.id ? null : p.id));
    };
    const noScroll = (e: TouchEvent) => { if (press.current?.dragging) e.preventDefault(); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("touchmove", noScroll, { passive: false });
    return () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); window.removeEventListener("touchmove", noScroll); };
  }, [save]);
  const down = (e: React.PointerEvent, id: string) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const touch = e.pointerType !== "mouse";
    const p = { id, x0: e.clientX, y0: e.clientY, pid: e.pointerId, touch, dragging: false } as NonNullable<typeof press.current>;
    if (touch) p.timer = setTimeout(() => { if (press.current === p) { p.dragging = true; setSel(id); setGhost({ id, x: p.x0, y: p.y0 }); navigator.vibrate?.(10); } }, 250);
    press.current = p;
  };

  const postNo = useMemo(() => {
    const queue = order.filter((p) => p.status !== "posted" && !p.pinned);
    return new Map(queue.map((p, i) => [p.id, queue.length - i]));
  }, [order]);
  const belowPosted = useMemo(() => {
    const firstPosted = order.findIndex((p) => !p.pinned && p.status === "posted");
    return firstPosted >= 0 && order.slice(firstPosted).some((p) => !p.pinned && p.status !== "posted");
  }, [order]);
  // Live: what's up, in Instagram's order; the plan's order only breaks ties
  const liveG = useMemo(() => liveGrid(order), [order]);
  const when = useMemo(() => new Map(liveG.placed.map((x) => [x.post.id, x])), [liveG]);
  const shown = live ? liveG.posts : order;

  if (!data) return <Loading label="Loading the grid…" />;
  const prof = data.profile;
  const selP = shown.find((p) => p.id === sel);
  const selI = selP ? order.indexOf(selP) : -1;
  const selLink = selP ? linkOf(selP) : null;
  const noLink = liveG.placed.filter((x) => x.why === "no-link").map((x) => `“${x.post.title}”`);
  const unread = liveG.placed.filter((x) => x.why === "unreadable").map((x) => `“${x.post.title}”`);
  const links = prof.links ?? [];
  return (
    <div className={`igg-wrap${stacked ? " igg-stacked" : ""}`} ref={wrap}>
      <div className="igg-phone" style={{ width: pw }}>
        <div className="igg-handle"><b>{(prof.handle ?? "").replace(/^@/, "") || handle}</b></div>
        <div className="igg-top">
          {prof.picture ? <img className="igg-avatar photo" src={profileFileUrl(data.rootId, prof.picture, 240)} alt="" />
            : first ? <img className="igg-avatar" src="/icons/favicon.svg" alt="" />
            : <span className="igg-avatar letter">{(prof.name || brandName || "?").charAt(0).toUpperCase()}</span>}
          <div className="igg-stats">
            <div><b>{shown.length}</b><span>posts</span></div>
            <div><b>—</b><span>followers</span></div>
            <div><b>—</b><span>following</span></div>
          </div>
        </div>
        <div className="igg-bio">
          <b>{prof.name || brandName}</b>
          {prof.category && <div className="igg-cat">{prof.category}</div>}
          {prof.bio ? <div className="igg-biotext">{prof.bio}</div> : <div className="igg-empty">No bio yet. Edit profile, or let the crew draft one.</div>}
          {links.length > 0 && <a className="igg-link" href={links[0].url} target="_blank" rel="noreferrer noopener"><Link2 size={13} /> {links[0].label}{links.length > 1 ? ` and ${links.length - 1} more` : ""}</a>}
        </div>
        <div className="igg-btns"><button onClick={() => setEditing(!editing)}><Pencil size={11} /> Edit profile</button><button disabled>Share profile</button></div>
        {(prof.highlights?.length ?? 0) > 0 && (
          <div className="igg-hl">{prof.highlights!.map((h, i) => {
            const c = prof.highlightCovers?.[i];
            return <div key={h}><i>{c && <img src={profileFileUrl(data.rootId, c, 160)} alt="" draggable={false} />}</i><span>{h}</span></div>;
          })}</div>
        )}
        <div className="igg-tabbar"><span className="on"><Grid3x3 size={20} /></span><span><Clapperboard size={20} /></span><span><SquareUser size={20} /></span></div>
        <div className={`igg-grid${live ? " live" : ""}`} style={{ gap: GAP }}>
          {shown.map((p) => (
            <div key={p.id} ref={(el) => { if (el) cells.current.set(p.id, el); else cells.current.delete(p.id); }}
              className={`igg-tile${sel === p.id ? " sel" : ""}${ghost?.id === p.id ? " lifted" : ""}`} data-code={p.code}
              role="button" tabIndex={0} aria-pressed={sel === p.id} aria-label={p.title}
              onKeyDown={(e) => { if (e.key !== "Enter" && e.key !== " ") return; e.preventDefault(); if (!e.repeat) setSel((s) => (s === p.id ? null : p.id)); }}
              title={p.title} onDoubleClick={() => d({ type: "open", tab: igTab(p) })} onContextMenu={(e) => e.preventDefault()}
              // Live is to look at: a tap picks the post, nothing moves (the order is Instagram's)
              {...(live ? { onClick: () => setSel((s) => (s === p.id ? null : p.id)) } : { onPointerDown: (e: React.PointerEvent) => down(e, p.id) })}>
              <Tile p={p} w={TILE} h={TILE_H} />
              <span className="igg-mark">{p.pinned ? <Pin size={15} /> : p.format === "reel" ? <Clapperboard size={15} /> : p.format === "carousel" && p.panels.length > 1 ? <Copy size={15} /> : null}</span>
              {labels && !live && <>
                {p.status === "posted" ? <span className="igg-no posted"><Check size={11} /></span>
                  : p.pinned ? <span className="igg-no" title="Pinned to the top"><Pin size={11} /></span>
                  : <span className="igg-no" title={`Post this ${ordinal(postNo.get(p.id) ?? 0)}`}>{postNo.get(p.id)}</span>}
                {p.status !== "ready" && p.status !== "posted" && <span className="igg-status">{p.status}</span>}
              </>}
            </div>
          ))}
        </div>
        {!shown.length && <div className="igg-empty igg-empty-grid">{live ? "Nothing is marked Posted yet." : "No posts yet."}</div>}
      </div>
      {!live && ghost && (() => { const p = order.find((x) => x.id === ghost.id); return p ? <div className="igg-ghost" style={{ left: ghost.x - TILE / 2, top: ghost.y - TILE_H / 2, width: TILE, height: TILE_H }}><Tile p={p} w={TILE} h={TILE_H} /></div> : null; })()}

      <div className="igg-side">
        <div className="igg-sidehead">
          <Sec label={live ? "Live" : "Plan"}
            help={live ? "Only the posts marked Posted: pinned ones first, then the newest, by when each went up. That's Instagram's own order, unless you've moved posts on the grid there. To move posts, switch to Plan."
              : "How the profile will look. Drag a post to move it (on a phone, hold it first), or tap it and use the arrows. The numbers are the posting order: post 1 first, and the grid builds itself from the bottom up. Pins sit on top."}
            right={<Seg label="Which posts" value={live ? "live" : "plan"} onChange={pick} options={[
              { id: "plan", label: "Plan", title: "Every post you're planning, in the order you set" },
              { id: "live", label: "Live", title: "Only what's up on Instagram, as the profile shows it" },
            ]} />} />
        </div>
        {!live && belowPosted && <div className="banner">A post that isn't up yet sits below one that is. A new post lands on top, so it won't stay there unless you move it on Instagram afterwards.</div>}
        {live && liveG.unplaced.length > 0 && (
          <div className="banner">
            {[noLink.length ? `${joinNames(noLink)} ${noLink.length === 1 ? "is" : "are"} marked Posted with no link` : "",
              unread.length ? (unread.length === 1 ? `${unread[0]}'s link doesn't name the post` : `the links of ${joinNames(unread)} don't name their posts`) : ""]
              .filter(Boolean).join(", and ").replace(/^./, (c) => c.toUpperCase())}, so {liveG.unplaced.length === 1 ? "this post sits" : "these posts sit"} at the end, which may not be where Instagram has {liveG.unplaced.length === 1 ? "it" : "them"}.
            {" "}Paste each one's post link (instagram.com/p/… or /reel/…) to place it.
          </div>
        )}
        {selP ? (
          <div className="panel panel-body igg-selbox">
            <span className="list-row-main"><span className="list-row-title">{selP.title}</span>
              <span className="list-row-meta">{[selP.status === "posted" ? wentUp(when.get(selP.id)) : selP.status, selP.pinned ? "pinned" : !live && postNo.get(selP.id) && `post this ${ordinal(postNo.get(selP.id)!)}`].filter(Boolean).join(" · ").replace(/^./, (c) => c.toUpperCase())}</span></span>
            <div className="igg-arrows">
              {!live && <>
                <IconButton label="Up a row" icon={<ArrowUp size={14} />} onClick={() => commit(moveTo(order, selP.id, selI - 3))} />
                <IconButton label="Earlier" icon={<ArrowLeft size={14} />} onClick={() => commit(moveTo(order, selP.id, selI - 1))} />
                <IconButton label="Later" icon={<ArrowRight size={14} />} onClick={() => commit(moveTo(order, selP.id, selI + 1))} />
                <IconButton label="Down a row" icon={<ArrowDown size={14} />} onClick={() => commit(moveTo(order, selP.id, selI + 3))} />
                <Button size="sm" kind="ghost" icon={selP.pinned ? <PinOff size={12} /> : <Pin size={12} />} onClick={() => togglePin(selP.id)}>{selP.pinned ? "Unpin" : "Pin to top"}</Button>
              </>}
              {selLink && <a className="btn sm" href={selLink} target="_blank" rel="noreferrer noopener" title={selLink}><ExternalLink size={12} /> View on Instagram</a>}
              <Button size="sm" onClick={() => d({ type: "open", tab: igTab(selP) })}>Open</Button>
            </div>
          </div>
        ) : <EmptyLine>{live ? "Tap a post to see when it went up." : "Tap a post to move it, pin it or open it."}</EmptyLine>}
        {!live && <label className="pop-check"><input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} /> Show the posting order</label>}
        {editing && <ProfileEditor rootId={data.rootId} fields={data.fields} profile={prof} onClose={() => setEditing(false)} onSaved={(p) => setData({ ...data, profile: p })} />}
      </div>
    </div>
  );
}

// One grid tile: the post's cover (a Reel's cover panel, a carousel's first panel), cropped to the middle 3:4
function Tile({ p, w: TILE, h: TILE_H }: { p: IgPost; w: number; h: number }) {
  // a Reel's cover: its chosen frame once there is one (the rule the post's preview follows), else the cover picture
  const frame = p.format === "reel" && p.coverMs != null ? p.panels.find((x) => x.kind === "video" && x.file) : undefined;
  if (frame?.file) return <img src={thumbUrl(p.id, frame.file, 400, p.coverMs)} alt="" draggable={false} data-cover-ms={p.coverMs ?? undefined} />;
  const first = p.format === "reel" ? p.panels.find((x) => x.kind !== "video") ?? p.panels.find((x) => x.kind === "video") : p.panels[0];
  if (!first) return <div className="igg-blank">{p.title}</div>;
  if (first.kind === "slide" && first.slide) {
    const r = RATIO[p.aspect] ?? 0.8;
    const w = r > 3 / 4 ? TILE_H * r : TILE;
    return <div className="igg-slide" style={{ width: w, left: (TILE - w) / 2, top: (TILE_H - w / r) / 2 }}><SlideView slide={first.slide} aspect={p.aspect as Aspect} width={w} /></div>;
  }
  return first.file ? <img src={thumbUrl(p.id, first.file, 400)} alt="" draggable={false} /> : <div className="igg-blank">{p.title}</div>;
}

function ProfileEditor({ rootId, fields, profile, onClose, onSaved }: { rootId: string; fields: IgField[]; profile: Profile; onClose: () => void; onSaved: (p: Profile) => void }) {
  const { d } = useStore();
  const [draft, setDraft] = useState(() => toDraft(fields, profile));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(""); // said in the window: a toast is drawn under it
  // the picture and the highlight covers save straight away from their own controls, so Save leaves them be
  // (the draft still holds what they were when the editor opened)
  const patch = fromDraft(fields.filter((f) => f.key !== "picture" && f.key !== "highlightCovers"), draft, profile);
  const go = async () => {
    if (!Object.keys(patch).length) return onClose();
    if (demoNet()) return onClose();
    setBusy(true); setErr("");
    try { const r = await put<{ profile: Profile }>("/os/api/ig/profile", { rootId, profile: patch }); onSaved(r.profile); toast(d, "Profile saved"); onClose(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Dialog title="Edit Profile" busy={busy} keepOnOutside unsaved={Object.keys(patch).length > 0} onClose={onClose} footer={(leave) => <><Button disabled={busy} onClick={leave}>Cancel</Button><Button kind="primary" disabled={busy} icon={busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />} onClick={go}>Save</Button></>}>
      <ProfilePicture rootId={rootId} profile={profile} onSaved={onSaved} say={setErr} />
      <FieldInputs fields={fields.filter((f) => f.key !== "highlightCovers" && f.key !== "picture")} draft={draft} setDraft={setDraft} by={profile.by} />
      <HighlightCovers rootId={rootId} names={(draft.highlights ?? "").split("\n").map((s) => s.trim()).filter(Boolean)} profile={profile} onSaved={onSaved} say={setErr} />
      <FormError>{err}</FormError>
    </Dialog>
  );
}

// The round profile picture: upload one into the brand's _profile/ folder and it's set straight away.
function ProfilePicture({ rootId, profile, onSaved, say }: { rootId: string; profile: Profile; onSaved: (p: Profile) => void; say: (err: string) => void }) {
  const [busy, setBusy] = useState(false);
  const upload = async (f: File) => {
    if (demoNet()) return say("Demo mode: nothing was saved");
    setBusy(true); say("");
    try {
      const r = await fetch(`/os/api/ig/profile/upload?root=${encodeURIComponent(rootId)}&name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error ?? `upload failed (${r.status})`);
      const s = await put<{ profile: Profile }>("/os/api/ig/profile", { rootId, profile: { picture: j.rel } });
      onSaved(s.profile);
    } catch (e: any) { say(e.message); } finally { setBusy(false); }
  };
  return (
    <Field group label="Profile picture">
      <div className="igg-hl igg-hl-edit">
        <label title="Pick the profile picture">
          <i>{profile.picture ? <img src={profileFileUrl(rootId, profile.picture, 160)} alt="" /> : null}{busy && <Loader2 size={14} className="spin" />}</i>
          <span>{profile.picture ? "Change" : "Add"}</span>
          <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />
        </label>
      </div>
    </Field>
  );
}

// A cover picture per highlight, left to right: upload one and it shows in the circle (and on Instagram, once you set it
// there: Highlight → Edit highlight → Edit cover). Saved straight away; the files go in the brand's _profile/ folder.
function HighlightCovers({ rootId, names, profile, onSaved, say }: { rootId: string; names: string[]; profile: Profile; onSaved: (p: Profile) => void; say: (err: string) => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  if (!names.length) return <p className="field-hint">Name your highlights and save, then add a cover for each.</p>;
  const covers = profile.highlightCovers ?? [];
  const upload = async (i: number, f: File) => {
    if (demoNet()) return say("Demo mode: nothing was saved");
    setBusy(i); say("");
    try {
      const r = await fetch(`/os/api/ig/profile/upload?root=${encodeURIComponent(rootId)}&name=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      const j = await r.json().catch(() => null);
      if (!r.ok) throw new Error(j?.error ?? `upload failed (${r.status})`);
      const next = names.map((_, k) => (k === i ? j.rel : covers[k] ?? ""));
      const s = await put<{ profile: Profile }>("/os/api/ig/profile", { rootId, profile: { highlightCovers: next } });
      onSaved(s.profile);
    } catch (e: any) { say(e.message); } finally { setBusy(null); }
  };
  return (
    <Field group label={<>Highlight covers<span className="help">A tall 1080 by 1920 picture with the design in the middle works best.</span></>}>
      <div className="igg-hl igg-hl-edit">
        {names.map((n, i) => (
          <label key={n + i} title={`Cover for ${n}`}>
            <i>{covers[i] ? <img src={profileFileUrl(rootId, covers[i], 160)} alt="" /> : null}{busy === i && <Loader2 size={14} className="spin" />}</i>
            <span>{n}</span>
            <input type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(i, f); e.target.value = ""; }} />
          </label>
        ))}
      </div>
    </Field>
  );
}

// ── Shared by the profile editor and the post's Growth details box ──
type Draft = Record<string, string>;
export function toDraft(fields: IgField[], v: Record<string, any>): Draft {
  const out: Draft = {};
  for (const f of fields) {
    const x = v[f.key];
    out[f.key] = x == null ? "" : f.kind === "text" ? x : f.kind === "links" ? (x as { label: string; url: string }[]).map((l) => `${l.label} | ${l.url}`).join("\n") : (x as string[]).join("\n");
  }
  return out;
}
/** Only the fields that changed, as the server takes them (lists from lines; links as "label | url" lines). */
export function fromDraft(fields: IgField[], draft: Draft, v: Record<string, any>) {
  const was = toDraft(fields, v), patch: Record<string, unknown> = {};
  for (const f of fields) {
    if (draft[f.key] === was[f.key]) continue;
    const t = draft[f.key];
    patch[f.key] = f.kind === "text" ? t.trim() : t.split("\n").map((s) => s.trim()).filter((s, i, a) => s || (f.key === "altText" && i < a.length - 1));
  }
  return patch;
}
export function FieldInputs({ fields, draft, setDraft, by, onBlur }: { fields: IgField[]; draft: Draft; setDraft: (d: Draft) => void; by?: Record<string, string>; onBlur?: (key: string) => void }) {
  const { d } = useStore();
  return (
    <div className="igd-fields">
      {fields.map((f) => {
        const long = f.kind !== "text" || f.max > 100;
        const who = by?.[f.key];
        const v = draft[f.key] ?? "";
        const ph = f.kind === "links" ? stock("One per line: Book the audit | https://bruceworks.net/book/", "One per line: Book the audit | https://example.com/book/") : f.kind === "handles" ? "@handles, one per line"
          : (f.kind === "list" && !/one line/.test(f.hint) ? `${f.hint}, one per line` : f.hint).replace(/^./, (c) => c.toUpperCase());
        return (
          <label key={f.key} className="field igd-field">
            <span className="igd-label">
              <span className="label">{f.label}</span>
              {who && who !== "bruce" && <span className="dim small">from {whoIs(who)}</span>}
              {f.kind === "text" && f.max <= 150 && f.max > 40 && v.length > f.max * 0.8 && <span className={`num small ${v.length > f.max ? "alert-text" : "dim"}`}>{v.length} of {f.max}</span>}
              {v && (f.key === "firstComment" || f.key === "altText" || f.key === "bio") && (
                <IconButton label={`Copy ${f.label}`} title="Copy" icon={<Copy size={11} />} onClick={(e) => { e.preventDefault(); void copyText(v).then((ok) => toast(d, ok ? `${f.label} copied` : "Couldn't copy it. Select the text and copy it.", !ok)); }} />
              )}
            </span>
            {long
              ? <textarea className="textarea" rows={f.kind === "text" ? 3 : Math.min(5, Math.max(2, v.split("\n").length))} value={v} placeholder={ph}
                  onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} onBlur={() => onBlur?.(f.key)} />
              : <input className="input" value={v} placeholder={ph} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} onBlur={() => onBlur?.(f.key)} />}
          </label>
        );
      })}
    </div>
  );
}
