// Web view: the self-hosted sites directory + a real Chrome on the host, streamed here. Inside the desktop app
// (desktopPane.ts) the browser is the app's own, on this computer: this page only keeps its slot.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, LayoutGrid, Plus, RotateCw, X, Globe, Bot, Maximize2, Minimize2 } from "lucide-react";
import { useStore } from "../lib/store";
import { clearError, cmd, connect, listeners, openInWeb, openOnServer, useBrowser } from "../lib/remoteBrowser";
import * as pane from "../lib/desktopPane";
import { SitesFolders, SitesMain } from "./services";
import { SideSection, SideTop } from "../components/SideSection";
import { Button, Empty, IconButton, Seg } from "../components/ui";
import { DemoHidden } from "../components/DemoHidden";
import { stock } from "../lib/instance";
import { agentViewUrl, api, post } from "../lib/api";

// The crew's own browser (Camofox on the server, server/agent-browser.ts): the owner signs in there once and the agents
// use those sign-ins. One fetch shared by the side panel and the view.
type AgentState = { on: boolean; name?: string; reachable?: boolean; running?: boolean; tabs?: { id: string; title: string; url: string }[] };
let agentState: AgentState | null = null;
const agentSubs = new Set<(a: AgentState) => void>();
export async function refreshAgentBrowser() {
  try { agentState = await api<AgentState>("/os/api/agent-browser"); } catch { agentState = { on: false }; }
  agentSubs.forEach((f) => f(agentState!));
  return agentState;
}
function useAgentBrowser() {
  const [a, setA] = useState<AgentState>(agentState ?? { on: false });
  useEffect(() => { agentSubs.add(setA); if (!agentState) refreshAgentBrowser(); return () => { agentSubs.delete(setA); }; }, []);
  return a;
}

function AgentSide() {
  const { s, d } = useStore();
  const a = useAgentBrowser();
  if (!a.on) return null;
  return (
    <>
      <div className="side-section"><span className="label">{a.name}'s Browser<span className="help">Passwords: copy from your Vaultwarden app, paste in the viewer's Clipboard tab, then Ctrl+V.</span></span></div>
      <button className={`row ${s.webMode === "agent" ? "selected" : ""}`} onClick={() => d({ type: "web", mode: "agent" })}>
        <Bot size={13} /><span className="ellipsis">{a.running ? `Open ${a.name}'s browser` : `Wake ${a.name}'s browser`}</span>
      </button>
      {(a.tabs ?? []).slice(0, 8).map((t) => (
        <div key={t.id} className="row dim" title={t.url}><Globe size={12} /><span className="ellipsis">{t.title || t.url}</span></div>
      ))}
      <p className="side-warn">Sign in here once and the whole crew uses it. Don't sign in to Vaultwarden itself here.</p>
    </>
  );
}

function AgentView() {
  const { d } = useStore();
  const a = useAgentBrowser();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [fit, setFit] = useState(true);
  const [frame, setFrame] = useState(0); // a new key reconnects the viewer
  const go = async (to: string) => {
    setBusy(true); setMsg("");
    try { await post("/os/api/agent-browser/open", { url: to }); setFrame((n) => n + 1); await refreshAgentBrowser(); }
    catch (e: any) { setMsg(e?.message ?? String(e)); }
    setBusy(false);
  };
  // A browser with no tab draws nothing, so the viewer is a black screen (Camofox also closes a tab left idle for 2 hours). Opening the view with nothing open starts a page; the state is
  // kept fresh while it's on screen, so the line above the viewer says what's going on.
  useEffect(() => {
    let alive = true;
    refreshAgentBrowser().then((st) => { if (alive && st.on && st.reachable && !(st.tabs ?? []).length) go("https://www.google.com"); });
    const t = setInterval(() => { refreshAgentBrowser(); }, 15_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  const name = a.name ?? "Agent";
  const empty = a.on && a.reachable !== false && a.running && !(a.tabs ?? []).length;
  return (
    <div className="studio">
      <div className="studio-top web-bar">
        <Button kind="ghost" size="sm" icon={<LayoutGrid size={13} />} title="Back to the sites directory" onClick={() => d({ type: "web", mode: "sites" })}>Sites</Button>
        <input className="input web-address" value={url} placeholder={`Open a page in ${name}'s browser (a new tab)`} aria-label={`Web address to open in ${name}'s browser`}
          onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !busy) go(url); }} />
        <Button size="sm" disabled={busy} onClick={() => go(url)}>{busy ? "Opening…" : "Open"}</Button>
        <IconButton label={fit ? "Full size" : "Fit to the panel"} title={fit ? "Full size (drag to move around)" : "Fit the whole screen in the panel"} icon={fit ? <Maximize2 size={14} /> : <Minimize2 size={14} />} onClick={() => setFit(!fit)} />
        <IconButton label="Reconnect the viewer" icon={<RotateCw size={14} />} onClick={() => setFrame((n) => n + 1)} />
      </div>
      {(msg || a.reachable === false || (a.on && !a.running) || empty) && (
        <div className="web-say" role="status">
          <span>{msg || (a.reachable === false ? `${name}'s browser service isn't answering on the server.`
            : !a.running ? `${name}'s browser is asleep. Open a page above to wake it.`
              : `No page is open in ${name}'s browser, so the screen is black. Open a page above.`)}</span>
          {!msg && a.reachable !== false && <Button kind="ghost" size="sm" disabled={busy} onClick={() => go("https://www.google.com")}>Open Google</Button>}
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, background: "#111" }}>
        <iframe key={`${frame}-${fit}`} title={`${name}'s browser`} src={agentViewUrl(fit)} style={{ width: "100%", height: "100%", border: 0, display: "block" }} allow="clipboard-read; clipboard-write" />
      </div>
    </div>
  );
}

const BOOKMARKS = [
  { label: "Discord", url: "https://discord.com/app" },
  { label: "Gmail", url: "https://mail.google.com" },
  { label: "YouTube Studio", url: "https://studio.youtube.com" },
  { label: "GitHub", url: "https://github.com" },
  { label: "ChatGPT", url: "https://chatgpt.com" },
];

export function BrowserSide() {
  const { where } = pane.useWhere();
  return where === "here" ? <DesktopSide /> : <StreamSide />;
}

// In the desktop app: which browser the Web view shows. "On This Computer" is the app's own (the default); "On The
// Server" is the OS machine's Chrome, streamed, for what only that machine can reach (an agent's dev server on
// localhost, the home network while away).
function WhereSwitch() {
  const { d } = useStore();
  const { where } = pane.useWhere();
  const pick = (w: pane.Where) => { pane.setWhere(w); d({ type: "web", mode: "browser" }); };
  return (
    <Seg label="Which browser" value={where} onChange={pick} options={[
      { id: "here", label: "On this computer", title: "The app's own browser, on the computer you're using: your sign-ins, no lag" },
      { id: "server", label: "On the server", title: `Chrome on ${stock("Mira Core", "the OS's machine")}, shown here: reaches what only that machine can (localhost, its home network)` },
    ]} />
  );
}

// In the desktop app: the bookmarks open a new tab in the app's browser. Its tabs are in the app's own bar, and
// this page never learns what's open there.
function DesktopSide() {
  const { d } = useStore();
  // a bookmark or New Tab: the app's browser (openInWeb only for an address it won't take: the server's own)
  const open = (url: string) => { if (pane.openTab(url)) d({ type: "web", mode: "browser" }); else openInWeb(d, url); };
  return (
    <>
      <SitesFolders />
      <AgentSide />
      <SideSection id="web.bookmarks" label="Bookmarks">
        {BOOKMARKS.map((x) => <button key={x.url} className="row" onClick={() => open(x.url)} title="Opens in a new tab"><span>{x.label}</span></button>)}
      </SideSection>
      <SideTop help="Sites open in this app's own browser, on this computer. Its tabs are in its own bar. Sign-ins stay on this computer. To be sure it's the real browser, look at the window's title bar: it names the site on screen, or says the browser isn't showing.">
        <IconButton label="New tab" icon={<Plus size={14} />} onClick={() => open(pane.HOME)} />
      </SideTop>
    </>
  );
}

function StreamSide() {
  const { s, d } = useStore();
  const b = useBrowser();
  const show = () => d({ type: "web", mode: "browser" });
  return (
    <>
      <SitesFolders />
      <AgentSide />
      {b.tabs.length > 0 && <SideSection id="web.tabs" label="Open Tabs">
        {b.tabs.map((t) => (
          <button key={t.id} className={`row ${s.webMode === "browser" && b.active === t.id ? "selected" : ""}`} onClick={() => { cmd({ t: "switch", id: t.id }); show(); }} title={t.url}>
            <span className="ellipsis">{t.title || t.url}</span>
          </button>
        ))}
      </SideSection>}
      <SideSection id="web.bookmarks" label="Bookmarks">
        {BOOKMARKS.map((x) => (
          <button key={x.url} className="row" onClick={() => { cmd({ t: "navigate", url: x.url }); show(); }} onDoubleClick={() => { cmd({ t: "newTab", url: x.url }); show(); }} title="Click: open here · double-click: new tab">
            <span>{x.label}</span>
          </button>
        ))}
      </SideSection>
      <SideTop help={`Sites open in a real Chrome on ${stock("Mira Core", "this server")}, streamed here, so home-network names work from anywhere you can reach the OS. Logins stay signed in. Paste with ⌘V.`}>
        <IconButton label="New tab" icon={<Plus size={14} />} onClick={() => { cmd({ t: "newTab", url: "https://www.google.com" }); show(); }} />
      </SideTop>
    </>
  );
}

export function BrowserMain() {
  const { s } = useStore();
  const { where } = pane.useWhere();
  if (s.webMode === "browser" && s.demo) return <DemoHidden what={pane.DESKTOP ? "The browser" : "Streamed browser"} why={pane.DESKTOP ? "it's a real browser, signed in" : "it's a live view of a real Chrome, signed in"} />;
  if (s.webMode === "agent") return s.demo ? <DemoHidden what="The crew's browser" why="it's a live view of a browser signed in to real accounts" /> : <AgentView />;
  if (s.webMode === "browser") return where === "here" ? <PaneSlot /> : <StreamView />;
  return <div className="flush-scroll"><SitesMain /></div>;
}

const PRINTABLE = (e: React.KeyboardEvent) => e.key.length === 1 && !e.metaKey && !e.ctrlKey;

function StreamView() {
  const { s, d } = useStore();
  const b = useBrowser();
  const canvas = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState("");
  const [editing, setEditing] = useState(false);
  const [closed, setClosed] = useState(false);
  const activeTab = b.tabs.find((t) => t.id === b.active);

  useEffect(() => { if (!editing) setUrl(activeTab?.url ?? ""); }, [activeTab?.url, editing]);

  // frames → canvas
  useEffect(() => {
    let busy = false;
    const f = async (m: any) => {
      if (m.t === "closed") setClosed(true);
      if (m.t !== "frame" || busy || !canvas.current) return;
      busy = true;
      try {
        const bmp = await createImageBitmap(m.blob);
        const c = canvas.current;
        if (c.width !== bmp.width || c.height !== bmp.height) { c.width = bmp.width; c.height = bmp.height; }
        c.getContext("2d")!.drawImage(bmp, 0, 0);
        bmp.close();
      } catch {}
      busy = false;
    };
    listeners.add(f);
    return () => { listeners.delete(f); };
  }, []);

  // keep the remote viewport matched to the panel
  useEffect(() => {
    if (!wrap.current) return;
    let t: any;
    const ro = new ResizeObserver(([e]) => {
      clearTimeout(t);
      t = setTimeout(() => cmd({ t: "resize", width: Math.round(e.contentRect.width), height: Math.round(e.contentRect.height) }), 150);
    });
    ro.observe(wrap.current);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, [s.view]);

  const pos = (e: React.MouseEvent | React.WheelEvent) => {
    const c = canvas.current!, r = c.getBoundingClientRect();
    return { x: Math.round(((e.clientX - r.left) / r.width) * c.width), y: Math.round(((e.clientY - r.top) / r.height) * c.height) };
  };
  const mods = (e: React.MouseEvent | React.KeyboardEvent) => ({ alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
  const BTN = ["left", "middle", "right"];

  return (
    <div className="studio">
      <div className="studio-top web-bar">
        <Button kind="ghost" size="sm" icon={<LayoutGrid size={13} />} title="Back to the sites directory" onClick={() => d({ type: "web", mode: "sites" })}>Sites</Button>
        {pane.DESKTOP && <WhereSwitch />}
        <IconButton label="Back" icon={<ArrowLeft size={15} />} onClick={() => cmd({ t: "back" })} />
        <IconButton label="Forward" icon={<ArrowRight size={15} />} onClick={() => cmd({ t: "forward" })} />
        <IconButton label="Reload" icon={<RotateCw size={14} />} onClick={() => cmd({ t: "reload" })} />
        <input className="input web-address" aria-label="Web address" value={url} onFocus={(e) => { setEditing(true); e.target.select(); }} onBlur={() => setEditing(false)}
          onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { cmd({ t: "navigate", url }); (e.target as HTMLInputElement).blur(); } }} />
        <div className="web-tabs">
          {b.tabs.map((t) => (
            <div key={t.id} className={`term-tab web-tab ${b.active === t.id ? "active" : ""}`} onClick={() => cmd({ t: "switch", id: t.id })} title={t.url}>
              <span className="ellipsis">{t.title || "New tab"}</span>
              {b.tabs.length > 1 && <button type="button" className="x" aria-label={`Close ${t.title || "the tab"}`} title="Close tab" onClick={(e) => { e.stopPropagation(); cmd({ t: "closeTab", id: t.id }); }}><X size={11} /></button>}
            </div>
          ))}
          <IconButton label="New tab" icon={<Plus size={14} />} onClick={() => cmd({ t: "newTab", url: "https://www.google.com" })} />
        </div>
      </div>
      <div ref={wrap} style={{ flex: 1, minHeight: 0, position: "relative", background: "#fff", overflow: "hidden" }}>
        <canvas
          ref={canvas} tabIndex={0} style={{ width: "100%", height: "100%", display: "block", outline: "none", cursor: "default" }}
          onMouseDown={(e) => { canvas.current?.focus(); cmd({ t: "mouse", type: "mousePressed", ...pos(e), button: BTN[e.button], clickCount: e.detail, ...mods(e) }); }}
          onMouseUp={(e) => cmd({ t: "mouse", type: "mouseReleased", ...pos(e), button: BTN[e.button], clickCount: e.detail, ...mods(e) })}
          onMouseMove={(e) => cmd({ t: "mouse", type: "mouseMoved", ...pos(e), button: e.buttons & 1 ? "left" : "none", ...mods(e) })}
          onWheel={(e) => cmd({ t: "mouse", type: "mouseWheel", ...pos(e), deltaX: e.deltaX, deltaY: e.deltaY })}
          onContextMenu={(e) => e.preventDefault()}
          onPaste={(e) => { e.preventDefault(); cmd({ t: "text", text: e.clipboardData.getData("text") }); }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") return; // handled by onPaste
            e.preventDefault();
            const text = PRINTABLE(e) ? e.key : e.key === "Enter" ? "\r" : undefined;
            cmd({ t: "key", type: text ? "keyDown" : "rawKeyDown", key: e.key, code: e.code, text, keyCode: e.keyCode, ...mods(e) });
          }}
          onKeyUp={(e) => { e.preventDefault(); cmd({ t: "key", type: "keyUp", key: e.key, code: e.code, keyCode: e.keyCode, ...mods(e) }); }}
        />
        {(b.error || closed) && (
          <div className="term-empty web-down">
            <Empty title={b.error ? "Browser unavailable" : "Browser disconnected"}
              action={<Button kind="primary" onClick={() => { setClosed(false); clearError(); connect(); }}>Reconnect</Button>}>
              {b.error ?? "The Chrome process stopped."}
            </Empty>
          </div>
        )}
      </div>
    </div>
  );
}

// The desktop app's browser sits over this slot: the app draws it (its tabs, address, buttons and pages) and this
// page only says where the slot is and when something of its own covers it (desktopPane.ts). While covered, the app
// hides the browser and this quiet line shows instead; the same pages come back after.
function PaneSlot() {
  const { d } = useStore();
  const { lastOpened } = pane.useWhere();
  const slot = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [covered, setCovered] = useState(false);
  useEffect(() => pane.attachSlot(slot.current!, probe.current!, setCovered), []);
  return (
    <div className="studio">
      <div className="studio-top web-bar">
        <Button kind="ghost" size="sm" icon={<LayoutGrid size={13} />} title="Back to the sites directory" onClick={() => d({ type: "web", mode: "sites" })}>Sites</Button>
        <WhereSwitch />
        {lastOpened
          ? <Button kind="ghost" size="sm" className="web-push" title="For an address this computer can't reach (a home-network site while you're away)" onClick={() => openOnServer(d, lastOpened)}>
              Can't reach {hostLabel(lastOpened)}? Open it on the server
            </Button>
          : <span className="muted web-where">The browser below runs on this computer.</span>}
      </div>
      <div ref={slot} data-bw-pane-slot="" style={{ flex: 1, minHeight: 0, position: "relative", background: "var(--bg-1)", overflow: "hidden" }}>
        <div className="term-empty" style={{ position: "absolute", inset: 0 }}>
          <div className="muted" style={{ fontSize: 13 }}>{covered ? "The browser is hidden while this is open." : "Opening the browser…"}</div>
        </div>
        <div ref={probe} data-bw-pane-probe="" style={{ position: "absolute", inset: 4, pointerEvents: "none" }} />
      </div>
    </div>
  );
}

const hostLabel = (url: string) => { try { return new URL(url, location.href).host; } catch { return "it"; } };
