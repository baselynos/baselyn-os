// Site previews on a project's Web tab (server/project-sites.ts, src/lib/project-sites.ts): the built sites in Web/
// (a folder with an index.html), each with Preview and its test run for the people on the project's share link.
// The preview runs the real site on a web address of its own, in a frame here at a phone's, a tablet's or a desktop's
// size, or in a tab (or a sized window) of its own. A site that refuses to be shown inside another page is never
// framed. Nothing here is shown in demo mode (a sample project has no files).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Clock, ExternalLink, Globe, MapPin, Monitor, RefreshCw, Rotate3d, RotateCwSquare, Share2, Smartphone, Square, Tablet, X } from "lucide-react";
import { toast, useStore } from "../lib/store";
import { api, put, siteGoUrl } from "../lib/api";
import { ago } from "../lib/format";
import { openMenu, openMenuFrom, type MenuItem } from "../components/ContextMenu";
import { Button, Empty, IconButton, Menu, Sec, Seg } from "../components/ui";
import { useConfirm } from "../components/Dialog";
import { usePhone } from "../lib/viewport";
import type { BwProject } from "../lib/projects";
import { DEVICES, RUN_CHOICES, siteTitle, type DeviceId, type ProjectSites, type SiteInfo } from "../lib/project-sites";
import { PinComposer, PinLayer, PinList, usePins, useTilt, type Draft } from "./pin-review";
import "./project-sites.css";

type D = (a: any) => void;
const DEVICE_ICON = { phone: Smartphone, tablet: Tablet, desktop: Monitor } as const;
const when = (iso: string) => new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Where a site's test run stands, in a line. */
function runLine(s: SiteInfo): { text: string; tone: "live" | "quiet" } | null {
  if (s.state === "live" && s.until) return { text: `Shared for testing until ${when(s.until)}`, tone: "live" };
  if (s.state === "paused" && s.until) return { text: `Test run paused: the share link is off (ends ${when(s.until)})`, tone: "quiet" };
  if (s.state === "ended" && s.until) return { text: `Test run ended ${when(s.until)}`, tone: "quiet" };
  if (s.state === "stopped") return { text: "Test run stopped", tone: "quiet" };
  return null;
}

/** How this page itself is open: the server can't always tell (a proxy in front may not say), and a site's own frame
 *  rule can depend on it. */
const HTTPS = () => (location.protocol === "https:" ? 1 : 0);

function useSites(p: BwProject, ref: string | undefined) {
  const [data, setData] = useState<ProjectSites | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    if (p.demo) return;
    api<ProjectSites>(`/os/api/projects/${p.id}/sites?https=${HTTPS()}${ref ? `&ref=${encodeURIComponent(ref)}` : ""}`).then((x) => { setData(x); setError(null); }, (e) => setError(e.message));
  }, [p.id, p.demo, ref]);
  useEffect(() => {
    load();
    // a test run ends by the clock, and the share link can change in the Share window: look again when the tab comes back
    const again = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    const timer = window.setInterval(again, 60_000);
    return () => { document.removeEventListener("visibilitychange", again); window.removeEventListener("focus", again); window.clearInterval(timer); };
  }, [load]);
  return { data, error, setData, load };
}

/** Start, move or stop a site's test run; the answer is the project's sites as they now stand. */
async function setRun(d: D, p: BwProject, ref: string | undefined, body: { folder: string; hours?: number; stop?: true }, done: (x: ProjectSites) => void) {
  try {
    done(await put<ProjectSites>(`/os/api/projects/${p.id}/sites/run`, { ...body, projectRef: ref, https: HTTPS() === 1 }));
    toast(d, body.stop ? "Test run stopped. This site is no longer on the share page." : "Open for testing on the project's share page.");
  } catch (e: any) { toast(d, e.message, true); }
}

const stopWords = (s: SiteInfo) => ({ title: `Stop the test run of ${siteTitle(s.folder)}?`, body: "The people on this project’s share link can’t open the site any more. You can share it again later.", yes: "Stop test run", danger: true });

/** The time choices for a test run, as a menu under the button. */
function runMenu(from: HTMLElement, s: SiteInfo, pick: (hours: number) => void) {
  const open = s.state === "live" || s.state === "paused";
  const items: MenuItem[] = RUN_CHOICES.map((c) => ({ label: open ? `End in ${c.label}` : `Open for ${c.label}`, onClick: () => pick(c.hours) }));
  openMenuFrom(from, items, open ? "Change the time" : "Share for testing");
}

/** `blocked`: why a test run can't start from here yet (the share link is off, or sharing isn't set up), said in place
 *  of a menu whose every choice would be refused. */
function RunButtons({ s, onHours, onStop, blocked, say }: { s: SiteInfo; onHours: (hours: number) => void; onStop: () => void; blocked?: string; say?: (words: string) => void }) {
  const confirm = useConfirm();
  // stopping takes the site away from the people on the share link: asked first
  const stop = async () => { if (await confirm(stopWords(s))) onStop(); };
  // (a run that's waiting on the share link is still a run: it opens again when the link is turned on, unless it's stopped)
  return s.state === "live" || s.state === "paused" ? <>
    <Button icon={<Clock size={12} />} aria-haspopup={blocked ? undefined : "menu"} onClick={(e) => (blocked && say ? say(blocked) : runMenu(e.currentTarget, s, onHours))} title="Move when the test run ends">Change time {!blocked && <ChevronDown size={12} />}</Button>
    <Button kind="ghost" danger icon={<Square size={10} fill="currentColor" />} onClick={() => void stop()} title="Close the site to the share link now">Stop test run</Button>
  </> : <Button icon={<Share2 size={12} />} aria-haspopup={blocked ? undefined : "menu"} onClick={(e) => (blocked && say ? say(blocked) : runMenu(e.currentTarget, s, onHours))}
    title="Let the people on this project's share link open the site, for a set time">Share for testing {!blocked && <ChevronDown size={12} />}</Button>;
}

/** The built sites in a project's Web folder: Preview runs one, its ⋯ shares it for testing. `brief` on the Overview (what
 *  isn't set up is said on the Web tab, and when a press needs it). Nothing when the project has no built site. */
export function ProjectSitesBlock({ p, brief }: { p: BwProject; brief?: boolean }) {
  const { d } = useStore();
  const confirm = useConfirm();
  const [ref] = useState(p.ref); // the folder this block was opened on: another that takes the id meanwhile gets nothing
  const { data, error, setData, load } = useSites(p, ref);
  const [open, setOpen] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  if (p.demo || (!data?.sites.length && !error)) return null;
  const sites = data?.sites ?? [], shown = sites.find((s) => s.folder === open) ?? null;
  const run = (body: { folder: string; hours?: number; stop?: true }) => setRun(d, p, ref, body, setData);
  const blocked = !data ? undefined : !data.shareReady ? "Sharing a site for testing isn't set up for this project's share address yet."
    : !data.shareOn ? "Turn on this project's share link first (Share, at the top of the project). Then pick how long to share the site." : undefined;
  const say = (words: string) => toast(d, words, true);
  const menu = (s: SiteInfo): MenuItem[] => {
    const on = s.state === "live" || s.state === "paused";
    const times = () => {
      const from = list.current?.querySelector<HTMLElement>(`[data-site="${CSS.escape(s.folder)}"] [aria-haspopup="menu"]`);
      if (blocked || !from) say(blocked ?? "Try again."); else runMenu(from, s, (hours) => void run({ folder: s.folder, hours }));
    };
    return [{ label: on ? "Change the time" : "Share for testing", hint: on ? undefined : "for a set time", onClick: times },
      ...(on ? [{ label: "Stop test run", danger: true, onClick: async () => { if (await confirm(stopWords(s))) void run({ folder: s.folder, stop: true }); } }] : [])];
  };
  return (
    <section className="ps-block" aria-label="Sites">
      <Sec label="Sites" help="The built sites in this project's Web folder. Preview runs the real site at phone, tablet or desktop size." />
      {error && <div className="banner alert ps-banner">{error}</div>}
      {!brief && data && !data.ready && <div className="banner ps-banner">Site previews aren’t set up for the address you have this OS open on yet. The setup steps are in the OS guide, under Site previews.</div>}
      {!brief && data && data.ready && !data.shareReady && <div className="banner ps-banner">You can preview here. Sharing a site for testing isn’t set up for this project’s share address yet.</div>}
      <ul className="ps-list panel" ref={list}>
        {sites.map((s) => {
          const line = runLine(s), items = menu(s);
          return (
            <li key={s.folder} className="list-row ps-row" data-site={s.folder} data-ctx="" onContextMenu={(e) => openMenu(e, items, siteTitle(s.folder))}>
              <Globe size={16} className="muted" aria-hidden="true" />
              <div className="list-row-main">
                <span className="list-row-title ps-name">{siteTitle(s.folder)}</span>
                {brief && !data?.ready ? <span className="list-row-meta">Previews aren’t set up for this address yet</span>
                  : line ? <span className={`list-row-meta ps-run ${line.tone}`}>{(s.state === "live" || s.state === "paused") && <span className={`ps-dot ${s.state}`} aria-hidden="true" />}{line.text}</span>
                    : <span className="list-row-meta">Changed {ago(s.updated)}</span>}
              </div>
              <div className="ps-actions">
                <Button size="sm" disabled={!data?.ready} onClick={() => setOpen(s.folder)}>Preview</Button>
                <Menu label={`More for ${siteTitle(s.folder)}`} items={items} title={siteTitle(s.folder)} align="end" />
              </div>
            </li>
          );
        })}
      </ul>
      {shown && <SitePreview p={p} projectRef={ref} site={shown} onClose={() => { setOpen(null); load(); }} blocked={blocked} say={say}
        onHours={(hours) => run({ folder: shown.folder, hours })} onStop={() => run({ folder: shown.folder, stop: true })} />}
    </section>
  );
}

// (the phone layout, a window 700 wide or less, is the OS's one phone breakpoint: usePhone, src/lib/viewport.ts. The
// preview's own width decides it, never the stage's: the notes column takes room from the stage; review round 2, T13)

/** The room the stage has for the site (its own box, measured: the window says little about it). */
function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, box] as const;
}

/** The preview: a bar (which site, the screen size, turn it, load it again, a tab of its own, its test run) over the
 *  site itself. The site is drawn at the device's true size and shrunk to fit with a transform, never zoomed. */
/** A pinned link the owner set to preview in a frame (a live site on the web): the same preview, with no test run.
 *  Whether the site lets itself be framed can't be known from here, so Open Full Tab is always beside it. */
export function LivePreview({ p, projectRef, link, onClose }: { p: BwProject; projectRef?: string; link: { id: string; title: string; url: string }; onClose: () => void }) {
  return <SitePreview p={p} projectRef={projectRef} live={link} onClose={onClose} />;
}

function SitePreview({ p, projectRef, site, live, onClose, onHours, onStop, blocked, say }: { p: BwProject; projectRef?: string; site?: SiteInfo; live?: { id: string; title: string; url: string }; onClose: () => void; onHours?: (hours: number) => void; onStop?: () => void; blocked?: string; say?: (words: string) => void }) {
  const [device, setDevice] = useState<DeviceId>(() => { try { const v = localStorage.getItem("bwos.sitePreview.device"); return DEVICES.some((x) => x.id === v) ? v as DeviceId : "desktop"; } catch { return "desktop"; } });
  const [turned, setTurned] = useState(false);
  const [n, setN] = useState(0);
  const [stage, box] = useBox<HTMLDivElement>();
  const shell = useRef<HTMLDivElement>(null);
  const title = live ? live.title : siteTitle(site!.folder), line = site ? runLine(site) : null;
  // a live site's address is checked again each time its preview opens (null while that's being asked)
  const [liveOk, setLiveOk] = useState<boolean | null>(live ? null : true);
  useEffect(() => {
    if (!live) return;
    let on = true;
    api<{ framed: boolean }>(`/os/api/projects/${encodeURIComponent(p.id)}/links/${encodeURIComponent(live.id)}/frame`)
      .then((r) => { if (on) setLiveOk(r.framed); }).catch(() => { if (on) setLiveOk(false); });
    return () => { on = false; };
  }, [p.id, live]);
  const frames = live ? liveOk === true : site!.frames;
  const target = live ? `url:${live.id}` : `site:${site!.folder}`;
  // click-to-pin and the 3D Showcase (Share Portal Phase 2): Comment mode is flat, the Showcase is the phone in a frame
  const [commenting, setCommenting] = useState(false);
  const [showcase, setShowcase] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const { pins, voice, load } = usePins(p.id, target, live ? true : frames);
  const tilt = useTilt(showcase);
  const pick = (id: DeviceId) => { setDevice(id); setTurned(false); setDraft(null); try { localStorage.setItem("bwos.sitePreview.device", id); } catch { /* private window */ } };
  // Comment is flat and upright: the notes are placed on the page as each size reads it, never turned (review round 1)
  const comment = (on: boolean) => { setCommenting(on); setDraft(null); if (on) { setShowcase(false); setTurned(false); setNotesOpen(true); } };
  const show3d = (on: boolean) => { setShowcase(on); if (on) { setCommenting(false); setDraft(null); setTurned(false); setDevice("phone"); } };
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".ctx-menu")) onClose(); };
    window.addEventListener("keydown", key);
    const before = document.activeElement as HTMLElement | null;
    shell.current?.focus();
    return () => { window.removeEventListener("keydown", key); before?.focus?.(); };
  }, [onClose]);

  const def = DEVICES.find((x) => x.id === device)!;
  const w = turned ? def.height : def.width, h = turned ? def.width : def.height;
  const goSrc = live ? live.url : siteGoUrl(p.id, site!.folder, projectRef, n);
  // a phone-sized window has no room to pretend to be another device: the site fills what there is
  const small = usePhone();
  const pad = 24, roomW = Math.max(0, box.w - pad), roomH = Math.max(0, box.h - pad);
  const scale = small || !roomW || !roomH ? 1 : Math.min(1, roomW / w, roomH / h);
  const src = goSrc;
  // a window of its own at a device's size (for a site that can't be framed): no handle on it is kept
  const windowAt = (id: DeviceId) => { const x = DEVICES.find((y) => y.id === id)!; window.open(live ? live.url : siteGoUrl(p.id, site!.folder, projectRef), "_blank", `popup,noopener,noreferrer,width=${x.width},height=${x.height}`); };
  // Tab stays in the preview: the page behind it is covered. The two ends are empty stops that hand focus round to the
  // other end (a key handler can't do it: while the site itself has focus, its keys never reach this page).
  const round = (to: "first" | "last") => (e: { relatedTarget: EventTarget | null }) => {
    const all = [...(shell.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], iframe") ?? [])].filter((el) => el.offsetParent !== null);
    // (the first Tab after the preview opens comes from the preview's own box: that goes forward, to Close)
    (to === "first" || e.relatedTarget === shell.current ? all[0] : all[all.length - 1])?.focus();
  };

  return (
    <div className="ps-preview" role="dialog" aria-modal="true" aria-label={`Preview of ${title}`} ref={shell} tabIndex={-1}>
      <span className="ps-edge" tabIndex={0} onFocus={round("last")} />
      <header className="ps-bar">
        <IconButton className="ps-close" label="Close the preview" title="Close (Esc)" icon={<X size={16} />} onClick={onClose} />
        <div className="ps-bar-title">
          <span className="ps-name" title={title}>{title}</span>
          <span className="ps-meta">{site?.state === "live" && <span className="ps-dot live" aria-hidden="true" />}{p.name}{live ? ` · Live site · ${URL.parse(live.url)?.host ?? ""}` : line ? ` · ${line.text}` : " · Only you can see this preview"}</span>
        </div>
        {frames && <Seg big className="ps-devices" label="Screen size" value={device} onChange={pick}
          options={DEVICES.map((x) => { const Icon = DEVICE_ICON[x.id]; return { id: x.id, title: `${x.label}: ${x.width} × ${x.height}`, label: <><Icon size={14} aria-hidden /><span className="ps-device-word">{x.label}</span></> }; })} />}
        {frames && <>
          <Button className="ps-mode ps-wide" icon={<MapPin size={13} />} pressed={commenting} onClick={() => comment(!commenting)} title="Click the page to leave a note there">Comment</Button>
          <Button className="ps-mode ps-wide" icon={<Rotate3d size={13} />} pressed={showcase} onClick={() => show3d(!showcase)} title="The phone size in a tilted device frame">3D showcase</Button>
          <Button className="ps-mode" pressed={notesOpen} onClick={() => setNotesOpen((o) => !o)}>Notes{pins.length ? ` · ${pins.length}` : ""}</Button>
          <IconButton className="ps-turn" icon={<RotateCwSquare size={15} />} pressed={turned} onClick={() => setTurned((t) => !t)} disabled={device === "desktop" || showcase || commenting} label="Turn the screen"
            title={commenting ? "Turn is off while Comment is on: notes go on the upright page" : device === "desktop" ? "Turn the screen (Phone and Tablet sizes)" : turned ? "Turn the screen back upright" : "Turn the screen on its side"} />
          <IconButton icon={<RefreshCw size={15} />} label="Load the site again" onClick={() => setN((x) => x + 1)} />
          <span className="ps-sep" aria-hidden="true" />
          <a className="btn" href={src} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Open full tab</a>
        </>}
        {site && onHours && onStop && <span className="ps-bar-run"><RunButtons s={site} onHours={onHours} onStop={onStop} blocked={blocked} say={say} /></span>}
      </header>
      <div className={`ps-main${notesOpen && frames ? " notes" : ""}`}>
      <div className={`ps-stage ${small ? "small" : ""}${showcase ? " is-3d" : ""}${tilt.dragging ? " dragging" : ""}`} ref={stage} {...tilt.handlers}
        aria-label={showcase ? "3D Showcase. Drag, or use the arrow keys, to tilt the phone." : undefined}>
        {frames ? (
          <div className={`ps-device ${device}${showcase ? " showcase" : ""}`} style={{ ...(small || showcase ? {} : { width: Math.round(w * scale), height: Math.round(h * scale) }), ...tilt.style }}>
            {/* a live site on the web runs in a sandbox: its own scripts and forms, never this window, a full screen or the microphone */}
            <iframe key={`${target}:${n}`} className="ps-frame" src={src} title={title} referrerPolicy="no-referrer"
              {...(live ? { sandbox: "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox", allow: "" } : { allow: "fullscreen; autoplay" })}
              style={small || showcase ? undefined : { width: w, height: h, transform: `scale(${scale})` }} />
            {!showcase && !small && !turned && <PinLayer pins={pins} viewport={device} capturing={commenting} draft={draft} active={active}
              onPick={(d) => { setDraft(d); setNotesOpen(true); }} onSelect={(id) => { setActive(id); setNotesOpen(true); }} onLeave={() => comment(false)} />}
          </div>
        ) : (
          <div className="ps-solo panel">
            <Empty title={live && liveOk === null ? "Checking the address…" : "This site opens in its own window"} action={<div className="ps-solo-btns">
              {!small && DEVICES.filter((x) => x.id !== "desktop").map((x) => { const Icon = DEVICE_ICON[x.id]; return <Button key={x.id} icon={<Icon size={14} />} onClick={() => windowAt(x.id)}>{x.label} size window</Button>; })}
              <a className="btn primary" href={src} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Open full tab</a>
            </div>}>
              {live ? liveOk === null ? "One moment." : "Its address can’t be shown inside the OS right now, so it opens in a tab of its own."
                : `It doesn’t let itself be shown inside another page, and the preview leaves that protection on. ${small ? "Open it in a full tab." : "Pick a window size, or open it in a full tab."}`}
            </Empty>
          </div>
        )}
      </div>
      {notesOpen && frames && <aside className="ps-notes" aria-label="Pinned notes">
        {draft ? <PinComposer project={p.id} projectRef={projectRef} target={target} draft={draft} voiceOn={voice} onCancel={() => setDraft(null)}
          onSaved={(id) => { setDraft(null); setActive(id); void load(); }} />
          : commenting ? <p className="ps-notes-hint">Click the page where something should change, or press Tab to reach the page and use the arrow keys and Enter.</p>
          : small ? <Button kind="primary" className="ps-leave" onClick={() => setDraft({ viewport: "phone", x: null, y: null })}>Leave a note</Button> : null}
        <Sec level={3} label="Pinned Notes" />
        <PinList project={p.id} pins={pins} active={active} onShow={(x) => { setShowcase(false); if (x.viewport !== device) pick(x.viewport); else setTurned(false); setActive(x.id); }} />
      </aside>}
      </div>
      {showcase && !tilt.reduced && <div className="ps-tilt" role="group" aria-label="Angle">
        <span className="ps-tilt-label">Angle</span>
        <Button size="sm" onClick={() => tilt.preset("front")}>Front</Button>
        <Button size="sm" onClick={() => tilt.preset("left")}>Left</Button>
        <Button size="sm" onClick={() => tilt.preset("right")}>Right</Button>
        <Button size="sm" onClick={() => tilt.preset("reset")}>Reset</Button>
        <span className="muted">Drag the phone to tilt it.</span>
      </div>}
      {frames && !small && !showcase && <p className="ps-hint">{w} × {h}{scale < 1 ? ` · shown at ${Math.round(scale * 100)}%` : ""} · Not loading? <a className="ps-hint-link" href={src} target="_blank" rel="noopener noreferrer">Open full tab</a></p>}
      <span className="ps-edge" tabIndex={0} onFocus={round("first")} />
    </div>
  );
}
