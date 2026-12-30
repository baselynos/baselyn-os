// The streamed Chrome on the host (Web view). One socket for the whole app, so the side panel,
// the stream and the sites directory share tabs/state.
import { useEffect, useState } from "react";
import { demoBlocked, isDemo, onDemoChange } from "./demo-mode";
import { DESKTOP, noteOpened, openTab as openInApp, setWhere, siteTarget } from "./desktopPane";

export type BTab = { id: string; title: string; url: string };

let sock: WebSocket | null = null;
export const listeners = new Set<(m: any) => void>();
let lastTabs: { tabs: BTab[]; active: string | null } = { tabs: [], active: null };
let lastError: string | null = null;

export function connect() {
  if (sock && sock.readyState <= 1) return sock;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  sock = new WebSocket(`${proto}://${location.host}/os/browser/ws`);
  sock.binaryType = "blob";
  sock.onmessage = (e) => {
    if (typeof e.data !== "string") return listeners.forEach((f) => f({ t: "frame", blob: e.data }));
    const m = JSON.parse(e.data);
    if (m.t === "tabs") lastTabs = { tabs: m.tabs, active: m.active };
    if (m.t === "error") lastError = m.message;
    listeners.forEach((f) => f(m));
  };
  sock.onclose = () => { listeners.forEach((f) => f({ t: "closed" })); sock = null; };
  return sock;
}

export const clearError = () => { lastError = null; };
// demo mode: the real Chrome is never connected to or shown (its tabs are real pages); what's open stays off screen
onDemoChange((on) => { if (on) { sock?.close(); lastTabs = { tabs: [], active: null }; lastError = null; } });

export const cmd = (m: object) => {
  if (isDemo()) return demoBlocked();
  const s = connect();
  s.readyState === 1 ? s.send(JSON.stringify(m)) : s.addEventListener("open", () => s.send(JSON.stringify(m)), { once: true });
};

export function useBrowser() {
  const [tabs, setTabs] = useState(lastTabs);
  const [error, setError] = useState<string | null>(lastError);
  useEffect(() => {
    if (isDemo()) return;
    connect();
    const f = (m: any) => { if (m.t === "tabs") setTabs({ tabs: m.tabs, active: m.active }); if (m.t === "error") setError(m.message); };
    listeners.add(f);
    return () => { listeners.delete(f); };
  }, []);
  return { ...tabs, error };
}

// Open a URL in the streamed Chrome and switch the Web view to it. Chrome runs on the host (Mira Core),
// so LAN names resolve through Pi-hole there even when this page is opened from elsewhere.
// In the desktop app the Web view's browser is the app's own, on this computer (desktopPane.ts): it opens there, except
// an address on the server's own machine (localhost and the like), which only the streamed Chrome can reach.
export function openInWeb(d: (a: any) => void, url: string) {
  if (!DESKTOP) cmd({ t: "newTab", url }); // a normal browser: exactly as before
  else {
    const t = siteTarget(url, true); // the one address, used for both the choice of browser and the opening
    if (!t) return;
    if (t.where === "here" && openInApp(t.url)) { setWhere("here"); noteOpened(t.url); }
    else { setWhere("server"); cmd({ t: "newTab", url: t.url }); }
  }
  d({ type: "web", mode: "browser" });
  d({ type: "view", view: "browser" });
}

// The site the desktop app's browser was last asked to open, opened in the server's streamed Chrome instead.
export function openOnServer(d: (a: any) => void, url: string) {
  setWhere("server");
  noteOpened(null);
  cmd({ t: "newTab", url });
  d({ type: "web", mode: "browser" });
}
