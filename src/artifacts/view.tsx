// Artifacts (docs/ARTIFACTS.md): the shelf, and one of them opened. A page opens in a frame of its own (box.ts):
// this screen hears what it saved, the colour of its ground and a tapped link, and nothing else of it.
import { ArrowLeft, Boxes, Gamepad2, Maximize2, MonitorPlay, PanelsTopLeft, Pin, Sparkles, X, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, useConfirm, usePrompt } from "../components/Dialog";
import { SideSection, SideTop } from "../components/SideSection";
import { Button, copyText, Empty, IconButton, Loading, Menu, PageHead, Sec, ToolHead } from "../components/ui";
import { api, ApiError, del, patch, post } from "../lib/api";
import { isDemo } from "../lib/demo-mode";
import { has, INSTANCE } from "../lib/instance";
import { plainError } from "../lib/plain-error";
import { toast, useStore } from "../lib/store";
import { dayKey, shiftDay } from "../lib/when";
import { boxed, heard, SANDBOX } from "./box";
import { at, load, put, setOpen, useOpen, useShelf, type Shown } from "./data";
import { DEMO_PAGES } from "./demo";
import { current, ID, inOrder, KINDS, linkTo, SAVED_MAX, type Kind } from "./model";
import { makeSaver, type Send } from "./saver";
import "./artifacts.css";

const ICONS: Record<Kind, LucideIcon> = { game: Gamepad2, world: Boxes, demo: MonitorPlay, wireframe: PanelsTopLeft, page: Sparkles };
// The last link followed: an old one isn't followed again.
let usedFocus = 0;
const day = (iso: string) => {
  const k = dayKey(iso), today = dayKey();
  return k === today ? "Today" : k === shiftDay(today, -1) ? "Yesterday" : new Date(`${k}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(k.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }), timeZone: "UTC" });
};
// This tab, to the OS: it tells one tab's saves from another's (saver.ts).
const TAB = [...crypto.getRandomValues(new Uint8Array(6))].map((x) => x.toString(16).padStart(2, "0")).join("");
const UNSAVED = "What you did in it isn’t saved yet. Your OS didn’t answer.";
const sendTo = (id: string): Send => async (json, leaving) => {
  if (isDemo()) return { ok: true, saves: 0, was: 0, start: 0 };
  try { return { ok: true, ...(await api<{ saves: number; was: number; start: number }>(at(id, "/save"), { method: "POST", json, keepalive: leaving })) }; }
  catch (e) { const no = e instanceof ApiError && [400, 404, 413].includes(e.status); return { ok: false, wait: !no, words: plainError(e, UNSAVED) }; }
};
const goOpen = (id: string) => ({ type: "link" as const, url: linkTo(id) });

function Cover({ a }: { a: Shown }) {
  const Icon = ICONS[a.kind], v = current(a), [bad, setBad] = useState(false);
  return (
    <span className={`art-cover k-${a.kind}`} aria-hidden="true">
      {v.picture && !bad && !isDemo() ? <img src={at(a.id, `/picture?v=${v.n}`)} alt="" loading="lazy" onError={() => setBad(true)} /> : <Icon strokeWidth={1.5} />}
    </span>
  );
}

function useActs(a: Shown | null, gone: () => void) {
  const { d } = useStore(), confirm = useConfirm(), prompt = usePrompt();
  const run = async (send: () => Promise<{ items: Shown[] }>, say?: string) => {
    try { const { items } = await send(); put(items); if (say) toast(d, say); return items; }
    catch (e) { toast(d, plainError(e, "That didn’t save. Try again in a moment."), true); return null; }
  };
  const set = (json: object, say?: string) => run(() => patch(at(a!.id), json), say);
  return {
    set,
    rename: async () => { const title = await prompt({ title: "Rename Artifact", value: a!.title }); if (title?.trim()) await set({ title }); },
    clear: async () => ((await confirm({ title: "Start over?", body: "What you did in it goes. The page itself stays.", yes: "Start Over" })) ? (await run(() => post(at(a!.id, "/clear")), "Back to the start."))?.find((x) => x.id === a!.id) : undefined),
    remove: async () => { if ((await confirm({ title: `Delete ${a!.title}?`, body: "Every version of it and what you saved in it go for good.", yes: "Delete", danger: true })) && (await run(() => del(at(a!.id)), "Deleted."))) gone(); },
  };
}

export function ArtifactsMain() {
  const { s } = useStore(), { items, err } = useShelf();
  const open = useOpen(), focus = s.addonFocus.artifact;
  useEffect(() => {
    if (!focus || focus.nonce === usedFocus) return;
    usedFocus = focus.nonce;
    if (ID.test(focus.id)) { setOpen({ id: focus.id }); void load(); }
  }, [focus]);
  if (!has("artifacts")) return <div className="page"><PageHead title="Artifacts" /><Empty title="Artifacts are off">Turn them on in Settings, Features.</Empty></div>;
  const a = open ? items?.find((x) => x.id === open.id) ?? null : null;
  if (open && !items && !err) return <Loading label="Opening it…" />;
  if (open && a) return <Player key={`${a.id}.${open.v ?? ""}`} a={a} v={open.v} close={() => setOpen(null)} openVersion={(v) => setOpen({ id: a.id, v })} />;
  return <Shelf items={items} err={err} gone={!!open && !!items} open={(id) => setOpen({ id })} />;
}

function Shelf({ items, err, gone, open }: { items: Shown[] | null; err: string | null; gone: boolean; open: (id: string) => void }) {
  const { d } = useStore();
  const [folded, setFolded] = useState(true);
  const all = inOrder(items ?? []), on = all.filter((a) => !a.away), away = all.filter((a) => a.away);
  const ask = has("crew") ? <Button kind={on.length ? "default" : "primary"} icon={<Sparkles size={14} />} onClick={() => d({ type: "crewDraft", profile: INSTANCE.agentProfile, text: "Make me an artifact: " })}>Ask for One</Button> : undefined;
  const cards = (list: Shown[]) => (
    <div className="art-grid">{list.map((a) => (
      <button key={a.id} className="art-card" onClick={() => open(a.id)}>
        <Cover a={a} />
        <span className="art-name">{a.pinned && <Pin size={13} aria-label="Pinned" />}{a.title}</span>
        <span className="art-line">{KINDS[a.kind]}{a.maker ? ` by ${a.maker}` : ""} · {day(a.updatedAt)}</span>
      </button>
    ))}</div>
  );
  return (
    <div className="page">
      <PageHead title="Artifacts" help="Small games, 3D worlds, demos and wireframes your crew makes for you. They open full screen here and in the phone app, and remember what you do in them." actions={on.length ? ask : undefined} />
      {err && !items && <div className="banner alert">{err}<Button size="sm" onClick={() => void load()}>Try again</Button></div>}
      {gone && <p className="art-gone" role="status">That one isn’t here any more.</p>}
      {!items && !err && <Loading label="Opening your artifacts…" />}
      {items && !on.length && <Empty title="Nothing here yet" action={ask}>Ask your crew for a game, a 3D world, a demo or a wireframe. It lands here, and opens full screen on your phone too.</Empty>}
      {on.length > 0 && cards(on)}
      {away.length > 0 && <><Sec label={`Put Away (${away.length})`} open={!folded} onToggle={(o) => setFolded(!o)} />{!folded && cards(away)}</>}
    </div>
  );
}

function Player({ a, v, close, openVersion }: { a: Shown; v?: number; close: () => void; openVersion: (v?: number) => void }) {
  const { d } = useStore(), confirm = useConfirm(), acts = useActs(a, close);
  const [doc, setDoc] = useState<string | null>(null), [ground, setGround] = useState<string>();
  const [full, setFull] = useState(false), [list, setList] = useState(false), [did, setDid] = useState(false);
  const box = useRef<HTMLDivElement>(null), frame = useRef<HTMLIFrameElement>(null);

  // What's done in it goes to the OS by itself (saver.ts). The page opens once all of that has arrived, so it starts from
  // the last of it; `round` is a new one each time it opens again.
  const [shown, setShown] = useState<{ version: number; round: number } | null>(null), turn = useRef(0), started = useRef(false);
  const again = useRef(() => {}), [late, setLate] = useState(false);
  const [saver] = useState(() => makeSaver(isDemo() ? `demo|${a.id}` : a.id, TAB, sendTo(a.id), { tell: (w) => toast(d, w, true), old: () => again.current() }));
  const start = useCallback(async (version: number) => {
    const round = ++turn.current;
    // Never without what's still on its way: a page that opened from less would count on from the wrong place.
    for (let all = await saver.settle(); !all; all = await saver.settle()) {
      if (round !== turn.current) return;
      setLate(true);
      await new Promise((r) => setTimeout(r, 3_000));
      if (round !== turn.current) return;
    }
    if (round === turn.current) { started.current = false; setLate(false); setShown({ version, round }); }
  }, [saver]);
  const asked = v ?? a.version;
  useEffect(() => { again.current = () => void start(shown?.version ?? asked); }, [start, shown, asked]);
  const [begin] = useState(asked);
  useEffect(() => { const t = turn; void start(begin); return () => { t.current++; }; }, [start, begin]);
  const back = useRef(0);
  useEffect(() => {
    const here = () => { back.current = Date.now(); saver.now(); void load(); };
    const hide = () => { if (document.visibilityState === "hidden") saver.now(true); else here(); };
    document.addEventListener("visibilitychange", hide); addEventListener("focus", here); addEventListener("online", here);
    return () => { document.removeEventListener("visibilitychange", hide); removeEventListener("focus", here); removeEventListener("online", here); saver.leave(); void load(); };
  }, [saver]);
  // Something was done in it on another screen since: it opens again from there, but never while it's being used here.
  useEffect(() => { if (started.current && saver.behind(a.saves) && (!document.hasFocus() || Date.now() - back.current < 4_000)) again.current(); }, [a, saver]);
  const demo = isDemo() ? DEMO_PAGES[a.id] : undefined, round = shown?.round;
  useEffect(() => {
    if (!demo || !round) return;
    let on = true;
    void import("./samples").then(({ SAMPLES }) => on && setDoc(boxed(SAMPLES[demo], { saved: {}, most: SAVED_MAX, from: { start: 0, saves: 0, saved: {} } })));
    return () => { on = false; };
  }, [demo, round]);
  const link = useCallback(async (url: string) => {
    if (!navigator.userActivation?.isActive) return; // only a real press opens anything
    const { host, origin, pathname, search } = new URL(url);
    if (origin === location.origin) return d({ type: "link", url: pathname + search }); // (this OS's own address, written out)
    if (await confirm({ title: `Open ${host}?`, body: "It opens in a new tab.", yes: "Open" })) window.open(url, "_blank", "noopener,noreferrer");
  }, [confirm, d]);
  useEffect(() => {
    const hear = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = heard(e.data);
      if (m?.what === "from") { saver.open(m.from); started.current = true; }
      else if (m?.what === "save") { saver.changed(m.saved); setDid(true); }
      else if (m?.what === "ground") setGround(m.colour);
      else if (m?.what === "link") void link(m.url).catch(() => {});
      else if (m?.what === "go" && navigator.userActivation?.isActive) d({ type: "link", url: m.at });
    };
    addEventListener("message", hear);
    return () => removeEventListener("message", hear);
  }, [saver, link, d]);

  // Full screen: the browser's own where there is one, else over the whole window (an iPhone's browser has none).
  const leave = useCallback(() => { setFull(false); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); }, []);
  const fill = () => { setFull(true); box.current?.requestFullscreen?.().catch(() => {}); frame.current?.focus(); };
  useEffect(() => {
    if (!full) return;
    const off = () => { if (!document.fullscreenElement) setFull(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") leave(); };
    document.addEventListener("fullscreenchange", off); addEventListener("keydown", key);
    return () => { document.removeEventListener("fullscreenchange", off); removeEventListener("keydown", key); };
  }, [full, leave]);

  const newer = v === undefined && !!shown && a.version !== shown.version, older = v !== undefined && v !== a.version;
  const src = isDemo() ? { srcDoc: doc ?? "" } : { src: at(a.id, `/page?v=${shown?.version}&n=${round}`) };
  return (
    <div className="art-play">
      <ToolHead title={a.title} sub={older ? `Version ${v}. The one that opens is version ${a.version}.` : undefined}
        lead={<IconButton icon={<ArrowLeft size={18} />} label="All artifacts" onClick={close} />}>
        {newer && <Button kind="primary" onClick={() => void start(a.version)}>Open the New Version</Button>}
        {older && <Button onClick={async () => { if (await acts.set({ version: v }, `Version ${v} is the one that opens now.`)) openVersion(undefined); }}>Use This One</Button>}
        <Button icon={<Maximize2 size={14} />} onClick={fill}>Full Screen</Button>
        <Menu label="More" align="end" items={() => [
          { label: a.pinned ? "Unpin" : "Pin to the Top", onClick: () => void acts.set({ pinned: !a.pinned }) },
          { label: "Rename", onClick: () => void acts.rename() },
          { label: "Copy Link", onClick: () => void copyText(new URL(linkTo(a.id), location.origin).href).then((ok) => toast(d, ok ? "Copied." : "Couldn’t copy it.", !ok)) },
          ...(a.versions.length > 1 ? [{ label: "Older Versions", onClick: () => setList(true) }] : []),
          ...(a.savedAt || did ? [{ label: "Start Over", onClick: () => void acts.clear().then((now) => { if (now) { saver.over(now.starts); setDid(false); again.current(); } }) }] : []),
          "sep",
          { label: a.away ? "Put Back on the Shelf" : "Put Away", onClick: () => void acts.set({ away: !a.away }, a.away ? "Back on the shelf." : "Put away.").then((ok) => { if (ok && !a.away) close(); }) },
          { label: "Delete", danger: true, onClick: () => void acts.remove() },
        ]} />
      </ToolHead>
      <div ref={box} className={full ? "art-box full" : "art-box"} style={{ background: ground }}>
        {shown && (!isDemo() || doc !== null) && <iframe key={round} ref={frame} title={a.title} sandbox={SANDBOX} allow="autoplay; camera 'none'; microphone 'none'; geolocation 'none'" {...src} onLoad={() => { if (!document.activeElement || document.activeElement === document.body) frame.current?.focus(); }} />}
        {late && <div className="art-late" role="status">Saving what you did last. It opens once that’s done.</div>}
        {full && <IconButton className="art-leave" size="lg" round icon={<X size={18} />} label="Leave full screen" onClick={leave} />}
      </div>
      {list && <Dialog title="Older Versions" onClose={() => setList(false)}>
        <div className="panel">{a.versions.map((x) => (
          <button key={x.n} className="list-row art-version" onClick={() => { setList(false); openVersion(x.n === a.version ? undefined : x.n); }}>
            <span className="list-row-main"><span className="list-row-title">Version {x.n}</span><span className="list-row-meta">{day(x.at)}{x.n === a.version ? " · The one that opens" : ""}</span></span>
          </button>
        ))}</div>
      </Dialog>}
    </div>
  );
}

export function ArtifactsSide() {
  const { s, d } = useStore(), { items } = useShelf(), open = useOpen(), all = inOrder(items ?? []).filter((a) => !a.away);
  const rows = (list: Shown[]) => list.map((a) => { const Icon = ICONS[a.kind], on = s.active === "view:artifacts" && open?.id === a.id; return <button key={a.id} className={`row ${on ? "selected" : ""}`} aria-current={on ? "true" : undefined} onClick={() => d(goOpen(a.id))}><Icon size={14} aria-hidden="true" /><span className="ellipsis">{a.title}</span></button>; });
  return (
    <>
      <SideTop help="What your crew made for you to play with, try and pick from." />
      {(Object.keys(KINDS) as Kind[]).map((k) => { const mine = all.filter((a) => a.kind === k); return mine.length ? <SideSection key={k} id={`art-${k}`} label={k === "world" ? "3D Worlds" : `${KINDS[k]}s`}>{rows(mine)}</SideSection> : null; })}
    </>
  );
}
