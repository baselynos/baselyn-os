// Instagram: plan a carousel, single image or Reel for a brand (Bruce Works, a client's); build panels from uploads,
// a seamless split of one wide image, or Field Manual panels; see the post the way Instagram will show it (ig-preview.tsx:
// the Reel with the app's buttons over it, the feed card, the profile grid and Reels tab tiles); export the numbered
// images + caption; post from the phone; paste the link back. An add-on can put its own box beside the preview
// (addons/ui.ts IgPostBox). server/instagram.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, Download, FileDown, Grid3x3, Image as ImageIcon, Images, LayoutGrid, LayoutTemplate, List, Loader2, Plus, Scissors, Share2, Trash2, Upload, Video } from "lucide-react";
import { api, del, post, put } from "../../lib/api";
import { STOCK } from "../../lib/instance";
import { ask, last } from "../../lib/answers";
import { demoNet, isDemo } from "../../lib/demo-mode";
import { demoFileUrl } from "../../lib/demo-art";
import { toast, useStore } from "../../lib/store";
import { ago } from "../../lib/format";
import { Button, copyText, Empty, EmptyLine, Field, FoldButton, IconButton, Loading, Menu, PageHead, Sec, Seg } from "../../components/ui";
import { MediaViewer } from "../../components/MediaViewer";
import { Dialog, confirmBox } from "../../components/Dialog";
import "./content.css";
import { SlideView } from "../../components/Slide";
import { renderPng } from "../../lib/render-png";
import { LAYOUTS, blankSlide, type Aspect, type LayoutId, type Slide } from "../../lib/slides";
import { Inspector, useWidth } from "./slides";
import { FormError } from "../form-error";
import { PopButton, who } from "./common";
import { DETAIL_FIELDS, type Details } from "../../lib/ig-fields";
import { postedTime } from "../../lib/ig-live";
import { postHasWords } from "../../lib/content-work";
import { FeedGrid, FieldInputs, fromDraft, toDraft } from "./ig-grid";
import { IgPreview, PanelView, fileUrl } from "./ig-preview";
import { ADDON_UIS } from "../../../addons/ui";
import "./social.css";

type Panel = { id: string; kind: "image" | "video" | "slide"; file?: string; fit?: "cover" | "contain"; x?: number; y?: number; zoom?: number; bg?: "night" | "bone" | "white"; slide?: Slide };
export type IgPost = {
  id: string; code: string; rootId: string; brand: string; brandName: string; folder: string | null; title: string; format: "carousel" | "image" | "reel";
  aspect: string; status: string; caption: string; panels: Panel[]; cover: number; postedUrl: string | null; postedAt: string | null; exportedAt: string | null;
  author: string; createdAt: string; updatedAt: string; archivedAt: string | null;
  details: Details; gridRank: number | null; pinned: number; coverMs?: number | null;
};
// an add-on's box beside the preview (src/lib/addon-ui.ts IgPostBox), e.g. one that posts it
const ADDON_BOXES = ADDON_UIS.flatMap((u) => (u.IgPostBox ? [u.IgPostBox] : []));
type IgFile = { rel: string; name: string; dir: string; kind: string; size: number; w?: number; h?: number };
type Detail = { post: IgPost; mounted: boolean; folderAbs: string | null; brandName: string; size: { w: number; h: number }; files: IgFile[]; exports: { rel: string; name: string; size: number }[] };
type Brand = { rootId: string; brand: string; name: string; project: string | null; mounted: boolean; derived?: boolean; started?: boolean };
type Meta = { posts: IgPost[]; brands: Brand[]; statuses: { id: string; label: string }[]; sizes: Record<string, { w: number; h: number }>; limits: { panels: number; caption: number; hashtags: number } };
/** A file's thumbnail; for a video, `at` is the frame that many ms in (a Reel's chosen cover frame), else one second in. */
export const thumbUrl = (pid: string, rel: string, w = 320, at?: number | null) => (isDemo() ? demoFileUrl(`${pid}/${rel}`) : `/os/api/ig/${pid}/thumb?rel=${encodeURIComponent(rel)}&w=${w}${at != null ? `&t=${Math.round(at)}` : ""}`);
export const igTab = (p: { id: string; code: string; title: string }) => ({ id: `igpost:${p.id}`, kind: "igpost" as const, view: "content" as const, title: p.title || p.code, payload: { id: p.id } });
const newId = () => Math.random().toString(36).slice(2, 10);
const brandLabel = (name: string) => name.replace(/^Instagram\s*[·:-]\s*/i, "");
const hashtags = (s: string) => (s.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length;

// ── The list (Content → Instagram) ──
// One account per project folder, and no switch. Scoped to a project, it's that
// project's account: the brand that names it in content.roots, else the one kept in its own folder (server/instagram.ts).
// Not scoped ("Bruce Works · everything"), it's the OS's own account, the first configured brand. Only that account's
// posts, grid, profile and new posts are on screen.
export function InstagramView() {
  const { s, d } = useStore();
  const [meta, setMeta] = useState<Meta | null>(() => last<Meta>("/os/api/ig"));
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [archived, setArchived] = useState<IgPost[]>([]);
  const [gridView, setGridView] = useState(false);
  const reload = useCallback(() => ask<Meta>("/os/api/ig").then(setMeta).catch((e) => toast(d, e.message, true)), []);
  useEffect(() => { reload(); }, [reload, s.project]); // a new scope reads the accounts afresh (project ids can shift)
  useEffect(() => { if (showArchived) api<Meta>("/os/api/ig?archived=1").then((m) => setArchived(m.posts)).catch(() => {}); }, [showArchived, meta]);
  if (!meta) return <div className="page"><Loading label="Loading Instagram…" /></div>;
  const brand: Brand | undefined = s.project ? meta.brands.find((b) => b.project === s.project) : meta.brands.find((b) => !b.derived);
  const ours = (p: IgPost) => !!brand && p.rootId === brand.rootId;
  const posts = meta.posts.filter(ours);
  const label = (id: string) => meta.statuses.find((x) => x.id === id)?.label ?? id;
  const lanes = [["In Progress", posts.filter((p) => p.status !== "posted")], ["Posted", posts.filter((p) => p.status === "posted")]] as const;
  return (
    <div className="page wide">
      <PageHead title="Instagram"
        sub="Nothing posts by itself."
        help="Carousels, single images and Reels. Build the panels here, export the numbered images and caption, post from your phone, paste the link back."
        actions={<>
          {brand && <Button icon={gridView ? <List size={13} /> : <LayoutGrid size={13} />} pressed={gridView} onClick={() => { setGridView(!gridView); if (gridView) reload(); }} title="The profile as it'll look on Instagram. Drag posts to plan the order.">
            {gridView ? "List" : "Feed grid"}
          </Button>}
          <Button kind="primary" icon={<Plus size={13} />} disabled={!brand?.mounted} onClick={() => setCreating(true)}>New post</Button>
        </>} />
      {!meta.brands.length && <div className="banner"><span>No Instagram account is set up here yet. Its folder goes in the server's settings, under <span className="code">content.roots</span>.</span></div>}
      {meta.brands.length > 0 && !brand && <div className="banner">{s.project ? "This project has no Instagram account here." : "This OS has no Instagram account of its own. Pick a project in the title bar to work on its account."}</div>}
      {brand && !brand.mounted && <div className="banner alert">{brandLabel(brand.name)} is offline, so its posts can't be opened or made until {brand.derived ? "its project folder" : "the storage"} is back.</div>}
      {creating && brand && <NewPost meta={{ ...meta, brands: [brand] }} rootId={brand.rootId} onClose={() => setCreating(false)} onMade={(p) => { setCreating(false); reload(); d({ type: "open", tab: igTab(p) }); }} />}
      {gridView && brand && <FeedGrid key={brand.rootId} rootId={brand.rootId} brandName={brandLabel(brand.name)} handle={brand.brand} first={brand.rootId === meta.brands[0]?.rootId} />}
      {!gridView && lanes.map(([name, list], i) => list.length > 0 && (
        <section key={name}>
          <Sec label={`${name} · ${list.length}`} />
          <div className="ig-grid">{list.map((p) => <PostCard key={p.id} p={p} status={p.status === "posted" ? "" : label(p.status)} />)}</div>
        </section>
      ))}
      {!gridView && brand && !posts.length && <Empty title="No posts yet" action={<Button kind="primary" icon={<Plus size={13} />} disabled={!brand.mounted} onClick={() => setCreating(true)}>New post</Button>}>Carousels, pictures and Reels are built here and posted from your phone.</Empty>}
      {!gridView && brand && <section>
        <Sec label="Archived" open={showArchived} onToggle={setShowArchived} />
        {showArchived && (archived.some(ours) ? <div className="ig-grid">{archived.filter(ours).map((p) => <PostCard key={p.id} p={p} status="" />)}</div> : <EmptyLine>Nothing archived.</EmptyLine>)}
      </section>}
    </div>
  );
}

function PostCard({ p, status }: { p: IgPost; status: string }) {
  const { d } = useStore();
  const [box, w] = useWidth<HTMLDivElement>();
  // a Reel's cover: its chosen frame when it has one (the rule the preview and the grid follow), else the cover picture
  const frame = p.format === "reel" && p.coverMs != null ? p.panels.find((x) => x.kind === "video" && x.file) : undefined;
  const first = frame ?? (p.format === "reel" ? p.panels.find((x) => x.kind !== "video") : p.panels[0]);
  return (
    <button type="button" className="ig-card" title={`${p.code} · ${p.title}`} onClick={() => d({ type: "open", tab: igTab(p) })}>
      <div className="ig-card-img" ref={box}>
        {(first?.kind === "image" || first?.kind === "video") && first.file ? <img src={thumbUrl(p.id, first.file, 360, frame ? p.coverMs : null)} alt="" loading="lazy" />
          : first?.kind === "slide" && first.slide ? (w > 0 && <SlideView slide={first.slide} aspect={p.aspect as Aspect} width={w} />)
          : <span className="dim">{p.format === "reel" ? <Video size={20} /> : <ImageIcon size={20} />}</span>}
        {p.panels.length > 1 && p.format === "carousel" && <span className="ig-count" title={`${p.panels.length} pictures`}><Images size={12} /> {p.panels.length}</span>}
        {first?.kind === "video" && <span className="ig-video-badge" aria-label="Video"><Video size={12} /></span>}
      </div>
      <span className="ig-card-words"><span className="list-row-title">{p.title}</span>
        {(status || p.author !== "bruce") && <span className="list-row-meta">{[status, p.author !== "bruce" && `from ${who(p.author)}`].filter(Boolean).join(" · ")}</span>}</span>
    </button>
  );
}

function NewPost({ meta, rootId: shown, onClose, onMade }: { meta: Meta; rootId: string; onClose: () => void; onMade: (p: IgPost) => void }) {
  const [err, setErr] = useState("");
  const [title, setTitle] = useState("");
  const [format, setFormat] = useState<IgPost["format"]>("carousel");
  const [aspect, setAspect] = useState("4:5");
  const [rootId, setRootId] = useState(shown || meta.brands[0]?.rootId || "");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setErr("");
    try { onMade(await post<IgPost>("/os/api/ig", { title, format, aspect, rootId })); } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <Dialog title="New Instagram Post" busy={busy} keepOnOutside onClose={onClose}
      footer={<><Button kind="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button kind="primary" disabled={busy} icon={busy ? <Loader2 size={13} className="spin" /> : <Plus size={13} />} onClick={go}>Create</Button></>}>
          <Field label="Working title"><input className="input" data-autofocus value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && go()} /></Field>
          {meta.brands.length > 1 && <Field label="Brand"><select className="select" value={rootId} onChange={(e) => setRootId(e.target.value)}>{meta.brands.map((b) => <option key={b.rootId} value={b.rootId}>{b.name}</option>)}</select></Field>}
          <Field group label="Format"><Seg label="Format" value={format} onChange={setFormat} options={FORMATS} /></Field>
          {format !== "reel" && <Field group label="Shape" hint="The first picture sets it for the whole post."><Seg label="Shape" value={aspect} onChange={setAspect} options={SHAPES} /></Field>}
          <FormError>{err}</FormError>
    </Dialog>
  );
}

const FORMATS = [{ id: "carousel", label: "Carousel" }, { id: "image", label: "Image" }, { id: "reel", label: "Reel" }] as const;
const SHAPES = [{ id: "4:5", label: "Portrait", title: "4:5" }, { id: "3:4", label: "Tall", title: "3:4" }, { id: "1:1", label: "Square", title: "1:1" }] as const;

// ── One post (its own tab) ──
export function IgPostTab({ id }: { id: string }) {
  const { d } = useStore();
  const [det, setDet] = useState<Detail | null>(null);
  const [err, setErr] = useState("");
  const [p, setP] = useState<IgPost | null>(null);
  const [cur, setCur] = useState(0);
  const [meta, setMeta] = useState<Meta | null>(() => last<Meta>("/os/api/ig"));
  const [busy, setBusy] = useState<string | null>(null);
  const [strip, setStrip] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null); // an exported file open in the viewer
  const [saved, setSaved] = useState(0); // bumps on every save, so a box beside the preview reads the post again
  // edits on screen the server doesn't have yet (a box presses nothing meanwhile): the caption, title and panels until
  // their save lands (`unsaved`), any immediate save in flight (`pending`: the cover, the growth details, the format, the
  // status), a cover frame on the slider or a growth detail typed but not saved yet, and a save that failed
  const [unsaved, setUnsaved] = useState(false);
  const [pending, setPending] = useState(0);
  const [coverEditing, setCoverEditing] = useState(false);
  const [detailsEditing, setDetailsEditing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [locked, setLocked] = useState(false); // a box beside the preview has this post on its way up: its video stays put
  const [live, setLive] = useState(false); // …right now: the caption, cover, panels and growth details are read-only
  const liveRef = useRef(false);
  liveRef.current = live;
  const [videoRev, setVideoRev] = useState(0); // bumps to make the preview load the video file again
  const [splitting, setSplitting] = useState(false);
  const dirty = useRef(false);
  const latest = useRef<IgPost | null>(null);
  latest.current = p;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const input = useRef<HTMLInputElement>(null);
  // one request about this post at a time, in the order asked: a save never overtakes another one, and a read never
  // brings back the words from before one
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const inLine = useCallback(<T,>(f: () => Promise<T>): Promise<T> => { const r = line.current.then(f); line.current = r.catch(() => {}); return r; }, []);
  const load = useCallback(() => inLine(async () => { const x = await api<Detail>(`/os/api/ig/${id}`); setDet(x); if (!dirty.current) setP(x.post); }).catch((e) => setErr(e.message)), [id]);
  useEffect(() => { load(); ask<Meta>("/os/api/ig").then(setMeta).catch(() => {}); }, [load]);
  // what's typed, as it stands when its turn comes; false when it didn't get to the server
  const send = useCallback(async () => {
    if (!dirty.current || !latest.current) return true;
    dirty.current = false;
    if (demoNet()) return true; // a sample post: editing works, nothing is kept
    const x = latest.current;
    try { const n = await put<IgPost>(`/os/api/ig/${x.id}`, { title: x.title, caption: x.caption, panels: x.panels, cover: x.cover }); setDet((dd) => (dd ? { ...dd, post: n } : dd)); setSaved((k) => k + 1); setUnsaved(dirty.current); setFailed(false); return true; }
    catch (e: any) { dirty.current = true; setFailed(true); toast(d, `Couldn't save: ${e.message}`, true); return false; }
  }, []);
  const save = useCallback(() => inLine(send), []);
  useEffect(() => () => { clearTimeout(timer.current); save(); }, []);
  // the server changed the post (it went up, or another screen changed it): take the server's copy whole, or, while
  // something is mid-edit here, only its status and link (the edit saves on top)
  const reloadPosted = useCallback(() => { inLine(async () => { const x = await api<Detail>(`/os/api/ig/${id}`); setDet(x); setP((cur) => (cur && dirty.current ? { ...cur, status: x.post.status, postedUrl: x.post.postedUrl, postedAt: x.post.postedAt, updatedAt: x.post.updatedAt } : x.post)); }).catch(() => {}); }, [id]);
  const change = (patch: Partial<IgPost>) => {
    if (liveRef.current && ("caption" in patch || "panels" in patch)) return; // on its way up: read-only
    setP((x) => (x ? { ...x, ...patch } : x)); dirty.current = true; setUnsaved(true); clearTimeout(timer.current); timer.current = setTimeout(save, 700);
  };
  const now = async (body: any, msg?: string) => { // immediate fields (status, format, aspect, cover, details, posted link, archive)
    setPending((k) => k + 1);
    try {
      return await inLine(async () => {
        const kept = await send();
        try {
          const n = await put<IgPost>(`/os/api/ig/${id}`, body), typed = dirty.current;
          // (typed since, or still not saved: those words stay on screen, over the answer's older ones)
          setP((x) => (typed && x ? { ...n, title: x.title, caption: x.caption, panels: x.panels, cover: x.cover } : n));
          setDet((dd) => (dd ? { ...dd, post: n, size: meta?.sizes[n.aspect] ?? dd.size } : dd)); setSaved((k) => k + 1); setUnsaved(typed); setFailed(!kept); if (msg) toast(d, msg); return n;
        } catch (e: any) { setFailed(true); toast(d, e.message, true); return null; }
      });
    } finally { setPending((k) => k - 1); }
  };

  if (err) return <Empty title="Post not found">{err}</Empty>;
  if (!det || !p) return <div className="page"><Loading label="Loading the post…" /></div>;
  const size = meta?.sizes[p.aspect] ?? det.size;
  const panels = p.panels;
  const reel = p.format === "reel";
  const panel = panels[Math.min(cur, panels.length - 1)];
  const files = new Map(det.files.map((f) => [f.rel, f]));
  const setPanel = (patch: Partial<Panel>) => change({ panels: panels.map((x, i) => (i === cur ? { ...x, ...patch } : x)) });
  const limits = meta?.limits ?? { panels: 20, caption: 2200, hashtags: 5 };
  const tags = hashtags(p.caption);
  const fm = p.brand === "bruceworks"; // Field Manual panels are Bruce Works' own brand
  const exported = det.exports.filter((e) => /\.(jpe?g|mp4|mov|m4v)$/i.test(e.name));

  const addPanels = (xs: Panel[]) => { const next = [...panels, ...xs].slice(0, limits.panels); change({ panels: next }); setCur(Math.min(next.length - 1, panels.length)); };
  const uploadFiles = async (list: FileList | File[]) => {
    const made: Panel[] = [];
    for (const f of [...list]) {
      setBusy(`Uploading ${f.name}…`);
      try {
        const r = await xhrUpload(`/os/api/ig/${id}/upload?name=${encodeURIComponent(f.name)}`, f, (pc) => setBusy(`Uploading ${f.name}, ${pc}%`));
        made.push({ id: newId(), kind: r.kind === "video" ? "video" : "image", file: r.rel, fit: "cover", x: 50, y: 50, zoom: 1, bg: "night" });
      } catch (e: any) { toast(d, `${f.name}: ${e.message}`, true); }
    }
    setBusy(null);
    await load();
    if (made.length) addPanels(reel ? made : made.filter((m) => m.kind === "image"));
  };
  const move = (dir: -1 | 1) => { const j = cur + dir; if (j < 0 || j >= panels.length) return; const n = [...panels]; [n[cur], n[j]] = [n[j], n[cur]]; change({ panels: n }); setCur(j); };
  const drop = () => { change({ panels: panels.filter((_, i) => i !== cur) }); setCur(Math.max(0, cur - 1)); };

  const doExport = async () => {
    setBusy("Saving…");
    try {
      if (!await save()) throw new Error("Your last changes couldn't be saved, so nothing was exported. Try again.");
      const slides = panels.filter((x) => x.kind === "slide" && (p.format !== "image" || x === panels[0]));
      for (let i = 0; i < slides.length; i++) {
        setBusy(`Drawing ${i + 1} of ${slides.length}…`);
        const png = await renderPng(<SlideView slide={slides[i].slide!} n={panels.indexOf(slides[i]) + 1} aspect={p.aspect as Aspect} width={size.w} />, size.w, size.h);
        const r = await fetch(`/os/api/ig/${id}/rendered/${slides[i].id}`, { method: "PUT", body: png, headers: { "content-type": "image/png" } });
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `upload failed (${r.status})`);
      }
      setBusy("Exporting…");
      const r = await post<{ dir: string; files: string[] }>(`/os/api/ig/${id}/export`);
      toast(d, `${r.files.length - 1} ${r.files.length === 2 ? "file" : "files"} and the caption are ready to post`);
      await load();
    } catch (e: any) { toast(d, e.message, true); } finally { setBusy(null); }
  };
  const shareToPhone = async () => {
    try {
      // the posting files in order: images and, in a carousel, its videos (the caption goes to the clipboard)
      const media = det.exports.filter((e) => /\.(jpe?g|mp4|mov|m4v)$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name));
      const typeOf = (n: string) => (/\.jpe?g$/i.test(n) ? "image/jpeg" : /\.mov$/i.test(n) ? "video/quicktime" : "video/mp4");
      const fs = await Promise.all(media.map(async (e) => new File([await (await fetch(fileUrl(id, e.rel))).blob()], e.name, { type: typeOf(e.name) })));
      if (!navigator.canShare?.({ files: fs })) return toast(d, "This browser can't share files. Use Download instead.", true);
      await copyText(p.caption);
      await navigator.share({ files: fs, title: p.title });
    } catch (e: any) { if (e?.name !== "AbortError") toast(d, e.message, true); }
  };
  const removePost = async () => {
    const x = latest.current ?? p, close = () => d({ type: "close", id: `igpost:${id}` });
    if (!await save()) return; // (what was typed a moment ago counts; it says so when it couldn't be saved)
    const archive = async () => { if (await confirmBox({ title: `Archive “${x.title}”?`, body: "It leaves your lists. Its words and files stay, and you can restore it from Archived.", yes: "Archive" }) && await now({ archived: true }, "Archived")) close(); };
    if (x.panels.length || det.files.length || detailsEditing || postHasWords(x)) return archive();
    if (!await confirmBox({ title: `Delete “${x.title}”?`, body: "It's empty: no words, pictures or files, so nothing is lost.", yes: "Delete", danger: true })) return;
    try { await del(`/os/api/ig/${id}`); close(); }
    catch (e: any) { if (e.status === 409) return archive(); toast(d, e.message, true); } // (refused: it has something this page hadn't seen)
  };

  return (
    <div className="page wide ig-post">
      <PageHead
        title={<textarea className="p-name ig-title" rows={1} value={p.title} aria-label="Title" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} onChange={(e) => change({ title: e.target.value.replace(/\n+/g, " ") })} />}
        help={`${p.code}${p.author !== "bruce" ? `, suggested by ${who(p.author)}` : ""}. Edited ${ago(p.updatedAt)}.`}
        actions={<div className="ig-head">
          <select className="select ig-status" value={p.status} onChange={(e) => now({ status: e.target.value })} aria-label="Status">{(meta?.statuses ?? []).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
          <PopButton label="Format and shape" text={[FORMATS.find((f) => f.id === p.format)?.label, !reel && SHAPES.find((x) => x.id === p.aspect)?.label.toLowerCase()].filter(Boolean).join(", ")}>
            <Field group label="Format"><Seg label="Format" value={p.format} onChange={(f) => now({ format: f })} options={FORMATS} /></Field>
            {!reel && <Field group label="Shape"><Seg label="Shape" value={p.aspect} onChange={(a) => now({ aspect: a })} options={SHAPES} /></Field>}
            {!reel && <p className="field-hint">The first picture sets the shape for the whole post.</p>}
          </PopButton>
          <Menu label="More" align="end" items={[
            { label: "Copy the caption", icon: <Copy size={13} />, disabled: !p.caption.trim(), onClick: () => void copyText(p.caption).then((ok) => toast(d, ok ? "Caption copied" : "Couldn't copy it. Select the caption and copy it.", !ok)) },
            ...(!reel && panels.length > 1 ? [{ label: "Show the pictures side by side", icon: <Grid3x3 size={13} />, on: strip, onClick: () => setStrip(!strip) }] : []),
            "sep",
            { label: "Delete or archive…", icon: <Trash2 size={13} />, danger: true, onClick: removePost },
          ]} />
        </div>} />
      {p.archivedAt && <div className="banner"><span>Archived. It's out of your lists.</span><Button size="sm" onClick={() => now({ archived: false }, "Restored")}>Restore</Button></div>}
      {!det.mounted && <div className="banner alert">{det.brandName} is offline, so its files can't be read or added.</div>}
      {live && <div className="banner ig-live-line" role="status">This Reel is on its way up to Instagram. Its caption, cover, video and details can't be changed until it's done.</div>}
      {busy && <div className="banner" role="status"><Loader2 size={13} className="spin" /> {busy}</div>}

      {/* laid out by its own width (AGENTS.md 5b): three columns, then the preview beside the files, then one column
          with the preview first, the Post box, the files, then the caption and details */}
      <div className="ig-layout">
      <div className="ig-grid3">
        {/* panels */}
        <div className="ig-panels">
          <fieldset className="ig-ro" disabled={live}>
          <div className="label ig-panels-h" title={reel ? undefined : `${panels.length} of ${limits.panels} at most`}>{reel ? "Video and cover" : `Pictures · ${panels.length}`}</div>
          {panels.map((x, i) => (
            <button key={x.id} type="button" className={`ig-thumb ${i === cur ? "on" : ""}`} aria-current={i === cur || undefined} aria-label={reel ? (x.kind === "video" ? "Video" : "Cover") : `Panel ${i + 1}`} onClick={() => setCur(i)}
              draggable onDragStart={(e) => e.dataTransfer.setData("text/ig-panel", String(i))} onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { const from = Number(e.dataTransfer.getData("text/ig-panel")); if (isNaN(from) || from === i) return; const n = [...panels]; const [m] = n.splice(from, 1); n.splice(i, 0, m); change({ panels: n }); setCur(i); }}>
              <span className="num small dim">{reel ? (x.kind === "video" ? "Video" : "Cover") : i + 1}</span>
              <div className="ig-thumb-img" style={{ aspectRatio: `${size.w} / ${size.h}` }}>
                <PanelView pid={id} panel={x} files={files} size={size} aspect={p.aspect} width={96} thumb />
              </div>
            </button>
          ))}
          {/* a Reel's video stays put while it's on its way up, and once it's posted */}
          {panel && reel && !locked && p.status !== "posted" && <Button kind="ghost" size="sm" className="ig-remove" icon={<Trash2 size={12} />} onClick={drop}>{panel.kind === "video" ? "Remove video" : "Remove cover picture"}</Button>}
          <div className="ig-add">
            <Button size="sm" icon={<Upload size={12} />} disabled={!det.mounted || !!busy} onClick={() => input.current?.click()}>{reel ? "Video or cover" : "Pictures"}</Button>
            <input ref={input} type="file" multiple accept={reel ? "video/*,image/*" : "image/*"} hidden onChange={(e) => { if (e.target.files?.length) uploadFiles(e.target.files); e.target.value = ""; }} />
            {(fm || !reel) && <Menu label="Other ways to add" icon={<Plus size={14} />} title="Add" items={[
              ...(!reel ? [{ label: "Split a wide picture…", icon: <Scissors size={13} />, note: "Into pictures that line up when swiped", onClick: () => setSplitting(true) }] : []),
              ...(fm ? [...(!reel ? ["sep" as const] : []), ...LAYOUTS.map((l) => ({ label: `${l.name} slide`, icon: <LayoutTemplate size={13} />, note: l.hint, onClick: () => addPanels([{ id: newId(), kind: "slide", slide: blankSlide(l.id as LayoutId, 1, STOCK) }]) }))] : []),
            ]} />}
          </div>
          {splitting && <SplitDialog pid={id} files={det.files} onClose={() => setSplitting(false)} onDone={(ps) => { setSplitting(false); load(); addPanels(ps); }} />}
          <UnusedFiles pid={id} files={det.files} panels={panels} reel={reel} onAdd={(f) => addPanels([{ id: newId(), kind: f.kind === "video" ? "video" : "image", file: f.rel, fit: "cover", x: 50, y: 50, zoom: 1, bg: "night" }])} />
          </fieldset>
        </div>

        {/* the post as Instagram will show it */}
        <div className="ig-phone-col">
          <IgPreview p={p} files={files} size={size} cur={cur} onCur={setCur} onCoverMs={det.mounted && !demoNet() ? (ms) => { if (!liveRef.current) now({ coverMs: ms }); } : demoNet() ? (ms) => setP({ ...p, coverMs: ms }) : undefined}
            videoRev={videoRev} coverLocked={live} onCoverEditing={setCoverEditing} />
        </div>

        {/* an add-on's box (Post to Instagram), right after the preview on a phone */}
        {ADDON_BOXES.length > 0 && <div className="ig-addon-box">{ADDON_BOXES.map((Box, i) => <Box key={i} post={p} saved={saved} unsaved={unsaved || pending > 0 || coverEditing || detailsEditing || failed} failed={failed}
          version={det.post.updatedAt} reload={reloadPosted} onBusy={setLocked} onLive={setLive} videoRev={videoRev} newVideo={() => setVideoRev((k) => k + 1)} />)}</div>}

        {/* inspector */}
        <div className="ig-side">
          <fieldset className="ig-ro" disabled={live}>
          {panel && !reel && (
            <div className="ig-panel-acts">
              <span className="label">Picture {cur + 1}</span>
              <IconButton label="Move earlier" icon={<ArrowUp size={14} />} disabled={cur === 0} onClick={() => move(-1)} />
              <IconButton label="Move later" icon={<ArrowDown size={14} />} disabled={cur >= panels.length - 1} onClick={() => move(1)} />
              <IconButton label="Take it out" title="Take it out of the post (the file stays)" icon={<Trash2 size={13} />} onClick={drop} />
            </div>
          )}
          {panel && panel.kind === "image" && <ImageInspector panel={panel} set={setPanel} file={panel.file ? files.get(panel.file) : undefined} size={size} />}
          {panel && panel.kind === "slide" && panel.slide && (
            <Inspector slide={panel.slide} set={(patch) => setPanel({ slide: { ...panel.slide!, ...patch } })}
              images={det.files.filter((f) => f.kind === "image").map((f) => ({ id: f.rel, name: f.name, src: fileUrl(id, f.rel) }))} />
          )}
          {/* Instagram takes 2,200 characters: the box stops there, and says so, rather than cutting it later */}
          <Field label="Caption">
            <textarea data-draft="" className="textarea" rows={7} value={p.caption} maxLength={limits.caption} onChange={(e) => change({ caption: e.target.value })} placeholder="Hook first, then the point" />
          </Field>
          <div className="ig-counts field-hint">
            <span className={p.caption.length >= limits.caption ? "alert-text" : ""} data-testid="ig-caption-count">{p.caption.length.toLocaleString("en-US")} of {limits.caption.toLocaleString("en-US")}{p.caption.length >= limits.caption ? ". That's Instagram's limit." : ""}</span>
            {tags > 0 && <span className={tags > limits.hashtags ? "alert-text" : ""}>{tags} of {limits.hashtags} hashtags{tags > limits.hashtags ? ". Instagram ignores the rest." : ""}</span>}
          </div>

          <DetailsBox p={p} onSave={(patch) => now({ details: patch })} onEditing={setDetailsEditing} />
          </fieldset>

          <div className="ig-export">
            <Button kind="primary" icon={<FileDown size={13} />} disabled={!!busy || !det.mounted || !panels.length} onClick={doExport}>Export for posting</Button>
            {!det.exports.length && <p className="field-hint">Makes the files and the caption. You post them from your phone.</p>}
            {det.exports.length > 0 && <>
              <div className="ig-exports" title={`In ${p.folder}/03-export/`}>{exported.map((e, i) => <button key={e.rel} type="button" className="ig-export-thumb" title={e.name} aria-label={`Open ${e.name}`} onClick={() => setViewing(i)}><img src={thumbUrl(id, e.rel, 160)} alt="" /></button>)}</div>
              {p.exportedAt && <div className="field-hint">Exported {ago(p.exportedAt)}</div>}
              {viewing != null && <MediaViewer items={exported.map((e) => ({ kind: /\.jpe?g$/i.test(e.name) ? "image" as const : "video" as const, src: fileUrl(id, e.rel), name: e.name }))} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} />}
              <div className="ig-export-acts">
                <a className="btn sm" href={`/os/api/ig/${id}/export.zip`}><Download size={12} /> Download</a>
                <Button size="sm" icon={<Share2 size={12} />} onClick={shareToPhone} title="On a phone: save them to Photos, or share them to Instagram. The caption is copied.">Share</Button>
              </div>
            </>}
          </div>
          <fieldset className="ig-ro" disabled={live}><PostedBox p={p} onPosted={(url) => now({ postedUrl: url }, "Marked posted")} /></fieldset>
        </div>
      </div>
      </div>
      {strip && !reel && (
        <div className="ig-strip">{panels.map((x) => <PanelView key={x.id} pid={id} panel={x} files={files} size={size} aspect={p.aspect} width={220} />)}</div>
      )}
    </div>
  );
}

// Growth details: what to fill in on Instagram's own screens when posting. The owner or anyone on the crew
// (`bwos ig details IG-02 --cta "…"`); a field an agent set says who. Saved one field at a time, when you leave it.
function DetailsBox({ p, onSave, onEditing }: { p: IgPost; onSave: (patch: Record<string, unknown>) => Promise<IgPost | null>; onEditing?: (editing: boolean) => void }) {
  const fields = DETAIL_FIELDS;
  const [draft, setDraft] = useState(() => toDraft(fields, p.details ?? {}));
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const [open, setOpen] = useState(false);
  const base = useRef(p.details);
  useEffect(() => { // a save (or a reload) brings new values; keep whatever is mid-edit
    const old = toDraft(fields, base.current ?? {}), fresh = toDraft(fields, p.details ?? {});
    base.current = p.details;
    setDraft((dr) => Object.fromEntries(fields.map((f) => [f.key, dr[f.key] === old[f.key] ? fresh[f.key] : dr[f.key]])));
  }, [p.details]);
  // a field typed in and not saved yet (until its save lands; a save that failed keeps it) is an edit the server
  // doesn't have
  const [touched, setTouched] = useState<Set<string>>(() => new Set());
  const typed = (next: typeof draft) => { setTouched((t) => { const n = new Set(t); for (const f of fields) if (next[f.key] !== draft[f.key]) n.add(f.key); return n; }); setDraft(next); };
  const done = (key: string) => setTouched((t) => { const n = new Set(t); n.delete(key); return n; });
  useEffect(() => { onEditing?.(touched.size > 0); }, [touched]);
  useEffect(() => () => onEditing?.(false), []);
  const filled = fields.filter((f) => (p.details as Record<string, unknown> | undefined)?.[f.key] !== undefined).length;
  const blur = (key: string) => {
    const patch = fromDraft(fields.filter((f) => f.key === key), draft, p.details ?? {});
    if (!Object.keys(patch).length) return done(key);
    const sent = draft[key];
    onSave(patch).then((n) => { if (n && latestDraft.current[key] === sent) done(key); }); // typed again meanwhile: still unsaved
  };
  return (
    <div className="igd-box">
      <FoldButton open={open} onToggle={setOpen} label="Growth Details" title="What to add in Instagram when you post. Anyone on the crew can fill these in." count={<span className="dim small">{filled} of {fields.length}</span>} />
      {open && <FieldInputs fields={fields} draft={draft} setDraft={typed} by={p.details?.by} onBlur={blur} />}
    </div>
  );
}

function ImageInspector({ panel, set, file, size }: { panel: Panel; set: (p: Partial<Panel>) => void; file?: IgFile; size: { w: number; h: number } }) {
  const small = file?.w && file.h ? (file.w < size.w || file.h < size.h) : false;
  const fill = (panel.fit ?? "cover") === "cover";
  return (
    <div className="slides-inspector ig-inspector">
      <Seg label="Fit" value={panel.fit ?? "cover"} onChange={(f) => set({ fit: f })} options={[{ id: "cover", label: "Fill", title: "Crops what doesn't fit" }, { id: "contain", label: "Fit", title: "All of it, with bars" }]} />
      <div className="slides-pos">
        <label><span>Across</span><input type="range" min={0} max={100} value={panel.x ?? 50} onChange={(e) => set({ x: Number(e.target.value) })} /></label>
        <label><span>Down</span><input type="range" min={0} max={100} value={panel.y ?? 50} onChange={(e) => set({ y: Number(e.target.value) })} /></label>
        <label><span>{fill ? "Zoom" : "Shrink"}</span><input type="range" min={fill ? 1 : 0.3} max={fill ? 3 : 1} step={0.01} value={panel.zoom ?? 1} onChange={(e) => set({ zoom: Number(e.target.value) })} /></label>
      </div>
      {!fill && <Field group label="Bars"><Seg label="Bars" value={panel.bg ?? "night"} onChange={(b) => set({ bg: b })} options={[{ id: "night", label: "Dark" }, { id: "bone", label: "Light" }, { id: "white", label: "White" }]} /></Field>}
      {file && <div className="field-hint ellipsis" title={`${file.name}, ${file.w}×${file.h}`}>{file.name}</div>}
      {small && <div className="alert-text small" title={`It's ${file!.w}×${file!.h}. Instagram shows ${size.w}×${size.h}.`}>This picture is smaller than Instagram shows it, so it'll look soft.</div>}
    </div>
  );
}

function SplitDialog({ pid, files, onDone, onClose }: { pid: string; files: IgFile[]; onDone: (p: Panel[]) => void; onClose: () => void }) {
  const { d } = useStore();
  const src = files.filter((f) => f.dir === "01-source" && f.kind === "image");
  const [rel, setRel] = useState(src[0]?.rel ?? "");
  const [count, setCount] = useState(3);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const go = async () => {
    setBusy(true); setErr("");
    try { const r = await post<{ panels: Panel[] }>(`/os/api/ig/${pid}/split`, { rel, count }); toast(d, `Split into ${r.panels.length} pictures`); onDone(r.panels); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Dialog title="Split a Wide Picture" busy={busy} onClose={onClose} footer={src.length > 0 && <>
      <Button disabled={busy} onClick={onClose}>Cancel</Button>
      <Button kind="primary" icon={busy ? <Loader2 size={13} className="spin" /> : <Scissors size={13} />} disabled={busy || !rel} onClick={go}>Split</Button></>}>
      {!src.length ? <EmptyLine>Add the wide picture to the post first, then split it here.</EmptyLine> : <>
        <Field label="Picture"><select className="select" value={rel} onChange={(e) => setRel(e.target.value)}>{src.map((f) => <option key={f.rel} value={f.rel}>{f.name}{f.w ? ` (${f.w}×${f.h})` : ""}</option>)}</select></Field>
        <Field label="How many"><input className="input ig-split-n" type="number" min={2} max={20} value={count} onChange={(e) => setCount(Number(e.target.value))} /></Field>
        <FormError>{err}</FormError>
      </>}
    </Dialog>
  );
}

function UnusedFiles({ pid, files, panels, reel, onAdd }: { pid: string; files: IgFile[]; panels: Panel[]; reel: boolean; onAdd: (f: IgFile) => void }) {
  const used = new Set(panels.map((x) => x.file));
  const free = files.filter((f) => !used.has(f.rel) && !/^02-panels\/panel-/.test(f.rel) && (reel || f.kind === "image"));
  if (!free.length) return null;
  return (
    <div className="ig-unused">
      <div className="label">Not used yet</div>
      <div className="ig-unused-grid">{free.map((f) => <button key={f.rel} type="button" aria-label={`Add ${f.name}`} title={`Add ${f.name}`} onClick={() => onAdd(f)}>{f.kind === "video" ? <Video size={16} /> : <img src={thumbUrl(pid, f.rel, 120)} alt={f.name} />}<Plus size={10} className="ig-plus" /></button>)}</div>
    </div>
  );
}

function PostedBox({ p, onPosted }: { p: IgPost; onPosted: (url: string) => void }) {
  const [url, setUrl] = useState(p.postedUrl ?? "");
  // when it went up, read from its link (src/lib/ig-live.ts), else when the link was added here
  const t = postedTime(p);
  if (p.status === "posted" && p.postedUrl) return <div className="small ig-posted-line"><Check size={13} /> <span>Posted {t != null ? ago(new Date(t).toISOString()) : ""}</span> <a href={p.postedUrl} target="_blank" rel="noreferrer noopener">View on Instagram</a></div>;
  return (
    <div className="ig-posted">
      <label className="label" htmlFor={`ig-link-${p.id}`}>Posted it? Paste the link</label>
      <span className="add-line"><input className="input" id={`ig-link-${p.id}`} value={url} placeholder="https://www.instagram.com/p/…" onChange={(e) => setUrl(e.target.value)} />
      <Button disabled={!url.trim()} onClick={() => onPosted(url.trim())}>Mark posted</Button></span>
    </div>
  );
}

function xhrUpload(url: string, file: File, progress: (pc: number) => void): Promise<any> {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.upload.onprogress = (e) => e.lengthComputable && progress(Math.round((e.loaded / e.total) * 100));
    x.onload = () => { let j: any = null; try { j = JSON.parse(x.responseText); } catch {} x.status < 300 ? res(j) : rej(new Error(j?.error ?? `upload failed (${x.status})`)); };
    x.onerror = () => rej(new Error("The connection dropped, so the upload didn't finish."));
    x.send(file);
  });
}
