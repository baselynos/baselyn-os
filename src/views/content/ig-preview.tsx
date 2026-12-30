// The post as Instagram will show it: a phone-
// shaped preview of a planned post, drawn from what the OS already has (its panels, cover, caption, growth details and
// the account's profile), with no Meta connection, so it works on every OS and in demo mode. Its layout follows
// Instagram's app; it uses plain icons, never Instagram's logo or wordmark.
// - A Reel: the 9:16 video playing (muted, tap for sound) with the app's own buttons drawn over it (the top bar, the
//   right-hand rail, the name, caption and audio line at the bottom, the tab bar under it), so he can see what they
//   cover. Then how its cover sits as a tile on the profile grid and in the Reels tab, and the cover picker (a frame
//   from the video, or the cover picture).
// - A photo or carousel: the feed card (header, the 4:5 image(s) with the dots, the actions, the caption under it).
// - The first comment from the growth details, under the post, when it's filled in.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark, Camera, ChevronLeft, ChevronRight, Clapperboard, Copy, Grid3x3, Heart, Home, MessageCircle, MoreHorizontal, Music2, Pin, Play, PlusSquare,
  Repeat2, Search, Send, SquareUser, Volume2, VolumeX,
} from "lucide-react";
import { api } from "../../lib/api";
import { isDemo } from "../../lib/demo-mode";
import { demoFileUrl } from "../../lib/demo-art";
import { SlideView } from "../../components/Slide";
import { Button, Seg } from "../../components/ui";
import type { Aspect, Slide } from "../../lib/slides";
import type { Profile } from "../../lib/ig-fields";
import { liveGrid } from "../../lib/ig-live";

export type PvPanel = { id: string; kind: "image" | "video" | "slide"; file?: string; fit?: "cover" | "contain"; x?: number; y?: number; zoom?: number; bg?: "night" | "bone" | "white"; slide?: Slide };
export type PvFile = { rel: string; name: string; kind: string; size: number; w?: number; h?: number };
export type PvPost = {
  id: string; code: string; rootId: string; brand: string; format: "carousel" | "image" | "reel"; aspect: string; status: string; caption: string;
  panels: PvPanel[]; postedUrl: string | null; pinned: number; details?: { firstComment?: string; collaborators?: string[]; location?: string };
  coverMs?: number | null;
};
type GridData = { rootId: string; profile: Profile; posts: PvPost[] };
type Mode = "post" | "grid" | "reels";

const BG: Record<string, string> = { night: "#15181C", bone: "#E8E4DA", white: "#FFFFFF" };
/** A post's file; `rev` (the page's video version) makes the browser drop a copy it already loaded and fetch it again. */
export const fileUrl = (pid: string, rel: string, rev = 0) => (isDemo() ? demoFileUrl(`${pid}/${rel}`) : `/os/api/ig/${pid}/file?rel=${encodeURIComponent(rel)}${rev ? `&v=${rev}` : ""}`);
/** A file's thumbnail; for a video, `at` is the frame that many ms in (a Reel's chosen cover), else one second in. */
const thumbUrl = (pid: string, rel: string, w = 320, at?: number | null) => (isDemo() ? demoFileUrl(`${pid}/${rel}`) : `/os/api/ig/${pid}/thumb?rel=${encodeURIComponent(rel)}&w=${w}${at != null ? `&t=${Math.round(at)}` : ""}`);
const profileFileUrl = (rootId: string, rel: string, w = 160) => (isDemo() ? demoFileUrl(`profile/${rel}`) : `/os/api/ig/profile/file?root=${encodeURIComponent(rootId)}&rel=${encodeURIComponent(rel)}&w=${w}`);
const PHONE = 320;

/** The caption as Instagram cuts it before "more": at the first line break, or after about `n` characters (a word's end). */
export function captionCut(caption: string, n: number): { shown: string; more: boolean } {
  const t = caption.trim();
  const line = t.split("\n")[0];
  if (line.length <= n) return { shown: line, more: line.length < t.length };
  const cut = line.slice(0, n).replace(/\s+\S*$/, "");
  return { shown: (cut || line.slice(0, n)).trimEnd().replace(/[.,;:]+$/, ""), more: true }; // "a.m." then "… more" reads as four dots
}
/** "handle" or "handle and other" (Instagram's own way to name a collab post's accounts). */
const byline = (handle: string, collabs: string[] = []) => (collabs.length ? `${handle} and ${collabs.length === 1 ? collabs[0].replace(/^@/, "") : `${collabs.length} others`}` : handle);
const mmss = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;

// ── Pieces shared with the post's editor (instagram.tsx) ──
/** What Instagram will get for a panel: the same crop/fit math as the server's export (server/instagram.ts compose()). */
export function PanelView({ pid, panel, files, size, aspect, width, thumb, play = true }: { pid: string; panel: PvPanel; files: Map<string, PvFile>; size: { w: number; h: number }; aspect: string; width: number; thumb?: boolean; play?: boolean }) {
  const W = size.w, H = size.h, k = width / W;
  if (panel.kind === "slide" && panel.slide) return <SlideView slide={panel.slide} aspect={aspect as Aspect} width={width} />;
  const f = panel.file ? files.get(panel.file) : undefined;
  if (panel.kind === "video" && panel.file) return thumb || !play
    ? <img src={thumbUrl(pid, panel.file, thumb ? 200 : 640)} alt="" style={{ width, height: width * H / W, objectFit: "cover", display: "block" }} />
    : <video src={fileUrl(pid, panel.file)} muted loop playsInline autoPlay style={{ width, height: width * H / W, objectFit: "cover", display: "block", background: "#000" }} />;
  if (!f || !f.w || !f.h) return <div style={{ width, height: width * H / W, background: "#20252a" }} />;
  const zoom = panel.zoom ?? 1;
  let sw: number, sh: number, left: number, top: number;
  if ((panel.fit ?? "cover") === "cover") {
    const s = Math.max(W / f.w, H / f.h) * Math.max(1, zoom);
    sw = Math.max(W, f.w * s); sh = Math.max(H, f.h * s);
    left = -(sw - W) * (panel.x ?? 50) / 100; top = -(sh - H) * (panel.y ?? 50) / 100;
  } else {
    const s = Math.min(W / f.w, H / f.h) * Math.min(1, zoom);
    sw = f.w * s; sh = f.h * s;
    left = (W - sw) * (panel.x ?? 50) / 100; top = (H - sh) * (panel.y ?? 50) / 100;
  }
  return (
    <div style={{ position: "relative", width, height: width * H / W, overflow: "hidden", background: BG[panel.bg ?? "night"] }}>
      <img src={thumbUrl(pid, f.rel, thumb ? 240 : 1080)} alt="" draggable={false} style={{ position: "absolute", left: left * k, top: top * k, width: sw * k, height: sh * k, maxWidth: "none" }} />
    </div>
  );
}

function GridCrop({ size }: { size: { w: number; h: number } }) {
  // the profile grid shows a 3:4 window from the middle of the first panel
  const gridW = Math.min(size.w, size.h * 3 / 4), gridH = Math.min(size.h, size.w * 4 / 3);
  const sx = (size.w - gridW) / 2 / size.w * 100, sy = (size.h - gridH) / 2 / size.h * 100;
  return (
    <div className="ig-overlay">
      {sx > 0 && <><i style={{ left: 0, top: 0, bottom: 0, width: `${sx}%` }} /><i style={{ right: 0, top: 0, bottom: 0, width: `${sx}%` }} /></>}
      {sy > 0 && <><i style={{ left: 0, right: 0, top: 0, height: `${sy}%` }} /><i style={{ left: 0, right: 0, bottom: 0, height: `${sy}%` }} /></>}
    </div>
  );
}
function SafeZones() {
  return (
    <div className="ig-overlay">
      <i style={{ left: 0, right: 0, top: 0, height: `${220 / 19.2}%` }}><span>top bar</span></i>
      <i style={{ left: 0, right: 0, bottom: 0, height: `${400 / 19.2}%` }}><span>name · caption · audio</span></i>
      <i style={{ right: 0, bottom: `${400 / 19.2}%`, width: `${140 / 10.8}%`, height: `${560 / 19.2}%` }}><span>buttons</span></i>
    </div>
  );
}

/** One frame of a video, `at` ms in, shown still (the browser seeks there and stops). */
export function Frame({ src, at, width, height }: { src: string; at: number; width: number; height: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    const seek = () => { try { v.currentTime = at / 1000; } catch {} };
    if (v.readyState >= 1) seek(); else v.addEventListener("loadedmetadata", seek, { once: true });
    return () => v.removeEventListener("loadedmetadata", seek);
  }, [at, src]);
  return <video ref={ref} src={`${src}#t=${(at / 1000).toFixed(2)}`} muted playsInline preload="auto" style={{ width, height, objectFit: "cover", display: "block", background: "#000" }} />;
}

// ── The cover: what sits on the grid and in the Reels tab ──
// One rule everywhere (the preview, the profile and Reels-tab tiles, the Feed grid, the post's card, the export): a
// frame of the video, once one is chosen, is the cover; else the cover picture; else the video's opening.
type Cover = { kind: "frame"; src: string; at: number } | { kind: "panel"; panel: PvPanel } | { kind: "none" };
function coverOf(p: PvPost): Cover {
  if (p.format !== "reel") return p.panels[0] ? { kind: "panel", panel: p.panels[0] } : { kind: "none" };
  const video = p.panels.find((x) => x.kind === "video" && x.file);
  const picture = p.panels.find((x) => x.kind !== "video");
  if (video?.file && p.coverMs != null) return { kind: "frame", src: fileUrl(p.id, video.file), at: p.coverMs };
  if (picture) return { kind: "panel", panel: picture };
  if (video?.file) return { kind: "frame", src: fileUrl(p.id, video.file), at: 0 };
  return { kind: "none" };
}
/** A cover cut to a tile's shape from the middle, as Instagram does (`ratio` = width / height). */
function Tile({ p, files, width, ratio, live }: { p: PvPost; files?: Map<string, PvFile>; width: number; ratio: number; live?: boolean }) {
  const c = coverOf(p), height = width / ratio;
  const box = { width, height, overflow: "hidden", position: "relative" as const, background: "#1b1d20" };
  if (c.kind === "frame") return <div style={box}>{live ? <Frame src={c.src} at={c.at} width={width} height={height} /> : <img src={thumbUrl(p.id, p.panels.find((x) => x.kind === "video")!.file!, 360, p.coverMs)} alt="" style={{ width, height, objectFit: "cover" }} />}</div>;
  if (c.kind === "none") return <div style={box} />;
  const x = c.panel, size = p.format === "reel" ? { w: 1080, h: 1920 } : p.aspect === "1:1" ? { w: 1080, h: 1080 } : p.aspect === "3:4" ? { w: 1080, h: 1440 } : { w: 1080, h: 1350 };
  const w = Math.max(width, height * size.w / size.h), h = w * size.h / size.w; // cover the tile, centred
  const inner = files && x.kind === "image" ? <PanelView pid={p.id} panel={x} files={files} size={size} aspect={p.aspect} width={w} thumb />
    : x.kind === "slide" && x.slide ? <SlideView slide={x.slide} aspect={p.aspect as Aspect} width={w} />
      : x.file ? <img src={thumbUrl(p.id, x.file, 360)} alt="" style={{ width: w, height: h, objectFit: "cover", display: "block" }} /> : null;
  return <div style={box}><div style={{ position: "absolute", left: (width - w) / 2, top: (height - h) / 2, width: w, height: h, pointerEvents: "none" }}>{inner}</div></div>;
}

// ── The preview ──
/** `cur`/`onCur`: which panel a carousel shows, shared with the editor's panel list (else its own). */
/** `videoRev`: the page's video version (bumped to load the file again); `coverLocked`: the cover can't change now (the
 *  Reel is on its way up); `onCoverEditing`: the cover slider shows a frame that isn't saved yet. */
export function IgPreview({ p, files, size, onCoverMs, cur: curIn, onCur, videoRev = 0, coverLocked = false, onCoverEditing }: { p: PvPost; files: Map<string, PvFile>; size: { w: number; h: number }; onCoverMs?: (ms: number | null) => void; cur?: number; onCur?: (n: number) => void; videoRev?: number; coverLocked?: boolean; onCoverEditing?: (editing: boolean) => void }) {
  const reel = p.format === "reel";
  const [mode, setMode] = useState<Mode>("post");
  const [grid, setGrid] = useState<GridData | null>(null);
  const [ownCur, setOwnCur] = useState(0);
  const cur = curIn ?? ownCur, setCur = onCur ?? setOwnCur;
  const [muted, setMuted] = useState(true);
  const [zones, setZones] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const [pw, setPw] = useState(PHONE); // narrower on a phone screen
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPw(Math.max(240, Math.min(PHONE, Math.floor(el.clientWidth)))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // the account's name and picture (the Feed grid's profile), and its posts for the grid and the Reels tab
  useEffect(() => { let on = true; api<GridData>(`/os/api/ig/grid?root=${encodeURIComponent(p.rootId)}`).then((g) => on && setGrid(g)).catch(() => {}); return () => { on = false; }; }, [p.rootId, p.status]);
  useEffect(() => { if (!reel && mode === "reels") setMode("post"); }, [reel, mode]);
  const handle = (grid?.profile.handle ?? "").replace(/^@/, "") || p.brand || "your.account";
  const avatar = grid?.profile.picture ? profileFileUrl(p.rootId, grid.profile.picture) : null;
  const collabs = p.details?.collaborators ?? [];
  const firstComment = (p.details?.firstComment ?? "").trim();
  const video = p.panels.find((x) => x.kind === "video" && x.file);
  const Avatar = ({ s }: { s: number }) => avatar ? <img className="igp-av" src={avatar} alt="" style={{ width: s, height: s }} /> : <span className="igp-av letter" style={{ width: s, height: s, fontSize: s * 0.5 }}>{handle.charAt(0).toUpperCase()}</span>;
  const tabs: [Mode, string][] = reel ? [["post", "Reel"], ["grid", "Profile grid"], ["reels", "Reels tab"]] : [["post", "Feed"], ["grid", "Profile grid"]];

  return (
    <div className="igp" ref={wrap}>
      <Seg className="igp-tabs" label="Preview" value={mode} onChange={setMode} options={tabs.map(([id, label]) => ({ id, label }))} />
      {mode === "post" && reel && <ReelScreen {...{ p, files, size, pw, muted, setMuted, zones, handle, collabs, Avatar, rev: videoRev }} />}
      {mode === "post" && !reel && <FeedCard {...{ p, files, size, pw, cur, setCur, zones, handle, collabs, Avatar, firstComment }} />}
      {mode !== "post" && <ProfileScreen {...{ p, files, pw, grid, handle, Avatar, mode }} />}

      {mode === "post" && reel && firstComment && (
        <div className="igp-comment" style={{ width: pw }}>
          <div className="label">First comment</div>
          <div className="igp-crow"><Avatar s={24} /><div><b>{handle}</b> <span>{firstComment}</span></div></div>
        </div>
      )}
      {mode === "post" && (reel || p.aspect !== "3:4") && (
        <label className="pop-check igp-check"><input type="checkbox" checked={zones} onChange={(e) => setZones(e.target.checked)} /> {reel ? "Shade what the app covers" : "Shade what the profile grid trims"}</label>
      )}
      {reel && video?.file && onCoverMs && (mode !== "post" || p.coverMs != null) && <CoverPicker p={p} src={fileUrl(p.id, video.file, videoRev)} onCoverMs={onCoverMs} locked={coverLocked} onEditing={onCoverEditing} />}
      {reel && video?.file && onCoverMs && mode === "post" && p.coverMs == null && (
        <Button kind="ghost" size="sm" disabled={coverLocked} onClick={() => onCoverMs(0)}>Pick the cover from the video</Button>
      )}
    </div>
  );
}

type Shared = { p: PvPost; files: Map<string, PvFile>; pw: number; handle: string; Avatar: (p: { s: number }) => React.JSX.Element };

function ReelScreen({ p, files, size, pw, muted, setMuted, zones, handle, collabs, Avatar, rev }: Shared & { size: { w: number; h: number }; muted: boolean; setMuted: (m: boolean) => void; zones: boolean; collabs: string[]; rev: number }) {
  const video = p.panels.find((x) => x.kind === "video" && x.file);
  const still = p.panels.find((x) => x.kind !== "video");
  const ref = useRef<HTMLVideoElement>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => { if (ref.current) ref.current.muted = muted; }, [muted]);
  const h = pw * 16 / 9;
  // the first line runs from the left edge to the rail (pw - 64 px of 13 px type, ~6.3 px a character); "… more" and a
  // little room come off it, so "more" ends that line as it does in the app
  const cap = captionCut(p.caption, Math.max(12, Math.floor((pw - 64) / 6.3) - 10));
  const tap = () => { setMuted(!muted); setFlash(true); setTimeout(() => setFlash(false), 700); };
  return (
    <div className="igp-phone" style={{ width: pw }} data-testid="igp-reel">
      <div className="igp-reel" style={{ height: h }}>
        {video?.file ? <video ref={ref} className="igp-fill" src={fileUrl(p.id, video.file, rev)} muted loop playsInline autoPlay onClick={tap} />
          : still ? <div className="igp-fill"><PanelView pid={p.id} panel={still} files={files} size={size} aspect={p.aspect} width={pw} /></div>
            : <div className="igp-fill igp-none">Add the Reel's video first</div>}
        <div className="igp-shade" />
        <div className="igp-top"><b>Reels</b><Camera size={20} /></div>
        {video?.file && <button className={`igp-sound ${flash ? "show" : ""}`} onClick={tap} aria-label={muted ? "Turn the sound on" : "Turn the sound off"}>{muted ? <VolumeX size={14} /> : <Volume2 size={14} />}</button>}
        <div className="igp-rail" aria-hidden>
          <Heart size={24} /><MessageCircle size={23} /><Repeat2 size={23} /><Send size={22} /><MoreHorizontal size={20} />
          <span className="igp-audio"><Avatar s={22} /></span>
        </div>
        <div className="igp-foot">
          <div className="igp-who"><Avatar s={28} /><b>{byline(handle, collabs)}</b><span className="igp-follow">Follow</span></div>
          {p.caption.trim() ? <div className="igp-cap">{cap.shown}{cap.more && <span className="igp-more">… more</span>}</div> : <div className="igp-cap igp-dim">No caption yet</div>}
          <div className="igp-music"><Music2 size={11} /> {handle} · Original audio</div>
        </div>
        {zones && <SafeZones />}
      </div>
      <NavBar active="reels" Avatar={Avatar} />
    </div>
  );
}

function FeedCard({ p, files, size, pw, cur, setCur, zones, handle, collabs, Avatar, firstComment }: Shared & { size: { w: number; h: number }; cur: number; setCur: (n: number) => void; zones: boolean; collabs: string[]; firstComment: string }) {
  const panels = p.format === "image" ? p.panels.slice(0, 1) : p.panels.filter((x) => x.kind !== "video" || !!x.file);
  const i = Math.min(cur, Math.max(0, panels.length - 1)), panel = panels[i];
  const cap = captionCut(p.caption, Math.round(pw / 3.3));
  const location = (p.details?.location ?? "").trim();
  return (
    <div className="igp-phone" style={{ width: pw }} data-testid="igp-feed">
      <div className="igp-head"><Avatar s={30} /><div className="igp-head-t"><b>{byline(handle, collabs)}</b>{location && <span>{location}</span>}</div><MoreHorizontal size={18} /></div>
      <div className="igp-media" style={{ width: pw, height: pw * size.h / size.w }}>
        {panel ? <PanelView pid={p.id} panel={panel} files={files} size={size} aspect={p.aspect} width={pw} /> : <div className="igp-none">No pictures yet</div>}
        {panels.length > 1 && <span className="igp-count">{i + 1}/{panels.length}</span>}
        {panels.length > 1 && <>
          <button className="ig-nav l" disabled={i === 0} onClick={() => setCur(i - 1)} aria-label="Previous"><ChevronLeft size={16} /></button>
          <button className="ig-nav r" disabled={i >= panels.length - 1} onClick={() => setCur(i + 1)} aria-label="Next"><ChevronRight size={16} /></button>
        </>}
        {zones && p.aspect !== "3:4" && <GridCrop size={size} />}
      </div>
      <div className="igp-acts">
        <span className="igp-acts-l"><Heart size={22} /><MessageCircle size={21} /><Send size={20} /></span>
        {panels.length > 1 && <span className="igp-dots">{panels.map((_, n) => <i key={n} className={n === i ? "on" : ""} />)}</span>}
        <Bookmark size={21} />
      </div>
      <div className="igp-text">
        {p.caption.trim() ? <div><b>{handle}</b> {cap.shown}{cap.more && <span className="igp-more">… more</span>}</div> : <div className="igp-dim">No caption yet</div>}
        {firstComment && <div className="igp-first"><b>{handle}</b> {firstComment.length > 90 ? `${firstComment.slice(0, 88).trimEnd()}…` : firstComment}</div>}
        <div className="igp-when">Just now</div>
      </div>
      <NavBar active="home" Avatar={Avatar} />
    </div>
  );
}

/** The app's tab bar as it is today: Home, Reels, Messages, Search, Profile (no plus). */
function NavBar({ active, Avatar }: { active: "home" | "reels" | "profile"; Avatar: (p: { s: number }) => React.JSX.Element }) {
  return (
    <div className="igp-nav" aria-hidden data-testid="igp-nav">
      <Home size={21} strokeWidth={active === "home" ? 2.6 : 1.8} data-tab="home" /><Clapperboard size={21} strokeWidth={active === "reels" ? 2.6 : 1.8} data-tab="reels" />
      <Send size={21} data-tab="messages" /><Search size={21} data-tab="search" />
      <span className={active === "profile" ? "igp-me on" : "igp-me"} data-tab="profile"><Avatar s={22} /></span>
    </div>
  );
}

/** The profile with this post where Instagram puts it when it goes up: first after the pinned posts, top left; the rest
 *  are the posts already up, in Instagram's order (src/lib/ig-live.ts). A post that's already up keeps its own place
 *  and its pin, among the others by when it went up. The Reels tab shows the Reels only, 9:16. */
export function profileTiles<T extends PvPost>(p: T, posts: T[]): T[] {
  const up = posts.filter((x) => x.id !== p.id && x.status === "posted").map((x) => ({ ...x, postedAt: null }));
  if (p.status === "posted") { // already up: where it is, with its pin (the grid's copy has the pin the owner set), replaced in
    // place in the grid's own order, so among several pins it keeps its own turn
    const own = posts.find((x) => x.id === p.id);
    const mine = { ...p, pinned: own?.pinned ?? p.pinned ?? 0, postedAt: null };
    const list = own ? posts.filter((x) => x.id === p.id || x.status === "posted").map((x) => (x.id === p.id ? mine : { ...x, postedAt: null })) : [...up, mine];
    return liveGrid(list).posts;
  }
  const others = liveGrid(up).posts;
  const pins = others.filter((x) => x.pinned > 0), rest = others.filter((x) => !(x.pinned > 0));
  return [...pins, { ...p, pinned: 0 }, ...rest];
}
function ProfileScreen({ p, files, pw, grid, handle, Avatar, mode }: Shared & { grid: GridData | null; mode: Mode }) {
  const reelsTab = mode === "reels";
  let tiles: PvPost[] = useMemo(() => profileTiles(p, grid?.posts ?? []), [grid, p]);
  if (reelsTab) tiles = tiles.filter((x) => x.format === "reel");
  tiles = tiles.slice(0, reelsTab ? 6 : 9);
  const gap = 2, tw = (pw - 2 * gap) / 3;
  const prof = grid?.profile ?? {};
  return (
    <div className="igp-phone" style={{ width: pw }} data-testid={reelsTab ? "igp-reels-tab" : "igp-grid"}>
      <div className="igp-ptop"><b>{handle}</b><span><PlusSquare size={19} /><MoreHorizontal size={19} /></span></div>
      <div className="igp-prof">
        <Avatar s={64} />
        <div className="igp-prof-t">
          <b>{prof.name || handle}</b>
          {prof.category && <span className="igp-dim">{prof.category}</span>}
          {prof.bio && <span className="igp-bio">{prof.bio.split("\n").slice(0, 2).join(" ")}</span>}
        </div>
      </div>
      <div className="igp-ptabs"><span className={reelsTab ? "" : "on"}><Grid3x3 size={20} /></span><span className={reelsTab ? "on" : ""}><Clapperboard size={20} /></span><span><SquareUser size={20} /></span></div>
      <div className="igp-tiles" style={{ gridTemplateColumns: `repeat(3, ${tw}px)`, gap }}>
        {tiles.map((x) => (
          <div key={x.id} className={`igp-tile ${x.id === p.id ? "mine" : ""}`}>
            <Tile p={x} files={x.id === p.id ? files : undefined} width={tw} ratio={reelsTab ? 9 / 16 : 3 / 4} live={x.id === p.id} />
            {!reelsTab && x.format === "reel" && <Clapperboard size={14} className="igp-mark" />}
            {!reelsTab && x.format === "carousel" && x.panels.length > 1 && <Copy size={14} className="igp-mark" />}
            {!reelsTab && x.pinned > 0 && <Pin size={13} className="igp-pin" />}
            {reelsTab && <Play size={13} className="igp-play" />}
            {x.id === p.id && <span className="igp-this">This post</span>}
          </div>
        ))}
      </div>
      {tiles.length <= 1 && <div className="igp-empty-note">Posts that are already up fill in around it once their links are in.</div>}
      <NavBar active="profile" Avatar={Avatar} />
    </div>
  );
}

/** The Reel's cover: a frame from the video (a slider over its length, saved when let go), or the cover picture. The
 *  slider stops at the last frame Instagram can take as a cover (before the last frame starts, at the slowest frame
 *  rate Instagram takes, 23 a second). A frame on the slider that isn't saved yet is reported (`onEditing`), so nothing
 *  can be posted until it is. */
function CoverPicker({ p, src, onCoverMs, locked, onEditing }: { p: PvPost; src: string; onCoverMs: (ms: number | null) => void; locked?: boolean; onEditing?: (editing: boolean) => void }) {
  const [len, setLen] = useState(0);
  const [at, setAt] = useState(p.coverMs ?? 0);
  useEffect(() => { setAt(p.coverMs ?? 0); }, [p.coverMs]);
  const picture = p.panels.some((x) => x.kind !== "video");
  const frame = p.coverMs != null;
  useEffect(() => { onEditing?.(frame && at !== p.coverMs); }, [frame, at, p.coverMs]);
  useEffect(() => () => onEditing?.(false), []);
  const last = len ? Math.max(0, Math.floor(len - 1000 / 23) - 1) : 0; // the last frame starts one frame before the end
  return (
    <div className="igp-cover">
      <div className="igp-cover-h"><span className="label">Cover</span>
        <Seg label="Cover" disabled={locked} value={frame ? "frame" : "picture"} onChange={(v) => onCoverMs(v === "frame" ? 0 : null)} options={[
          { id: "frame", label: "Frame from the video" },
          { id: "picture", label: "Cover picture", disabled: !picture, title: picture ? undefined : "Add a cover picture first" },
        ]} />
      </div>
      {frame && (
        <div className="igp-cover-row">
          <Frame src={src} at={at} width={54} height={96} />
          <div className="igp-cover-slide">
            <video src={src} preload="metadata" muted style={{ display: "none" }} onLoadedMetadata={(e) => setLen(Math.floor((e.currentTarget.duration || 0) * 1000))} />
            <input type="range" min={0} max={len ? last : Math.max(at, 1000)} step={100} value={at} aria-label="Cover frame" disabled={locked}
              onChange={(e) => setAt(Number(e.target.value))} onPointerUp={() => onCoverMs(at)} onKeyUp={() => onCoverMs(at)} onBlur={() => at !== p.coverMs && onCoverMs(at)} />
            <span className="small num igp-cover-at">{mmss(at)}{len ? ` of ${mmss(len)}` : ""}</span>
          </div>
        </div>
      )}
    </div>
  );
}
