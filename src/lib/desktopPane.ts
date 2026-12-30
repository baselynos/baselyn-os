// The Web view's browser when the OS is open inside the desktop app (the bw-desktop repo; its docs/CONTRACT.md is the
// contract this file keeps, version 2). The app owns that browser: its tabs, its bar (address, back, forward, reload,
// new and close tab) and its sign-ins live in the app, drawn over the Web view's slot. This page never holds it, sees
// into it or learns what's open in it. All this page does is tell the app:
//   - where the slot is and whether it's showing (place),
//   - when something of the OS's own (a menu, a dialog, the palette, a toast) is over the slot (cover), so the app
//     hides the browser until it's gone, keeping its pages as they were,
//   - "open this web address in a new tab" (openTab: the bookmarks and the site list).
// Without the bridge, or with anything that isn't exactly version 2, nothing here runs and the Web view streams the
// server's Chrome exactly as before.
import { useEffect, useState } from "react";
import { demoBlocked, isDemo, onDemoChange } from "./demo-mode.ts";

type Rect = { x: number; y: number; width: number; height: number };
/** window.bwDesktop, contract version 2. */
export type DesktopBridge = {
  version: 2;
  platform: string;
  app: { name: string; version: string };
  pane: { supports: readonly string[]; place(rect: Rect | null, showing: boolean): void; cover(covered: boolean): void; openTab(url: string): void };
};

/** The bridge, when this page is open in the desktop app and it's whole: anything partial or odd counts as none. */
export function desktopBridge(): DesktopBridge | null {
  try {
    const b = (window as any).bwDesktop;
    const p = b?.pane;
    if (!b || typeof b !== "object" || b.version !== 2 || !p || typeof p !== "object") return null;
    if (typeof p.place !== "function" || typeof p.cover !== "function" || typeof p.openTab !== "function") return null;
    return b as DesktopBridge;
  } catch { return null; }
}

export const DESKTOP: DesktopBridge | null = typeof window === "undefined" ? null : desktopBridge();
export const HOME = "https://www.google.com/";

// The first version of the pane kept its tab list in this page's storage. The app keeps it now: clear what's left.
try { localStorage.removeItem("bwos.desktop.tabs"); } catch {}

const call = (f: () => void) => { try { f(); return true; } catch { return false; } };

/** An address on the OS's own machine (localhost, 127.x, [::1]). The app's browser runs on the person's computer, where
 *  that would be the computer itself, so only the server's streamed browser can open these. */
export function isServerLocal(url: string, base = typeof location === "undefined" ? "http://x/" : location.href): boolean {
  try {
    const t = !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && /^[^/\s]+:\d/.test(url) ? `http://${url}` : url; // "localhost:3000"
    const h = new URL(t, base).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0.0.0.0" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
  } catch { return false; }
}

/** A site-list entry's real address, worked out once: "localhost", "localhost:3000", "127.0.0.1:8080", "[::1]:5173"
 *  and the like are this machine over http (never a path on the OS); a bare name with a dot is https; anything else
 *  (a path like /os/x) is on the OS itself. Null when it isn't a web address. */
export function siteAddress(raw: string, base = typeof location === "undefined" ? "http://x/" : location.href): string | null {
  const t = String(raw ?? "").trim();
  if (!t) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t);
  let u: URL;
  try {
    if (hasScheme || t.startsWith("/") || t.startsWith(".")) u = new URL(t, base);
    else if (/^(localhost|\[[0-9a-f:.]+\]|\d{1,3}(\.\d{1,3}){3}|[^/\s:?#]+:\d{1,5})(:\d{1,5})?([/?#]|$)/i.test(t)) u = new URL(`http://${t}`);
    else if (/^[^\s/?#]+\.[^\s/?#]+([/?#]|$)/.test(t)) u = new URL(`https://${t}`);
    else u = new URL(t, base);
  } catch { return null; }
  return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
}

/** Where a site from the OS's own lists opens, and the one address used for it: the app's browser on this computer,
 *  except what only the server can reach (its own machine); without the desktop app, always the server's stream. */
export function siteTarget(raw: string, desktop: boolean, base?: string): { where: "here" | "server"; url: string } | null {
  const url = siteAddress(raw, base);
  if (!url) return null;
  return { where: desktop && !isServerLocal(url) ? "here" : "server", url };
}

/** Opens an http(s) address in a new tab of the app's browser. False when there's no app browser to open it in, or
 *  it's an address on the server's own machine (those never go to the app's browser). */
export function openTab(url: string): boolean {
  if (!DESKTOP) return false;
  if (isDemo()) { demoBlocked(); return true; }
  let u: URL;
  try { u = new URL(url, location.href); } catch { return false; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || isServerLocal(u.href)) return false;
  return call(() => DESKTOP.pane.openTab(u.href));
}

// ---- which browser the Web view shows in the desktop app: "here" (the app's own, the default) or "server" (the
// streamed Chrome on the OS's machine, for what only it can reach). Kept per browser, like any view setting.
export type Where = "here" | "server";
const WHERE_KEY = "bwos.web.where";
let where: Where = (() => { try { return DESKTOP && localStorage.getItem(WHERE_KEY) === "server" ? "server" : "here"; } catch { return "here"; } })();
// the last site this page itself asked the app's browser to open (from its own lists), so it can offer the server's
// browser instead (a home-network address the computer can't reach when away). Never anything read from the browser.
let lastOpened: string | null = null;
const whereSubs = new Set<() => void>();
export function setWhere(w: Where) {
  where = w;
  try { localStorage.setItem(WHERE_KEY, w); } catch {}
  whereSubs.forEach((f) => f());
}
export function noteOpened(url: string | null) { lastOpened = url; whereSubs.forEach((f) => f()); }
export function useWhere(): { where: Where; lastOpened: string | null } {
  const [, bump] = useState(0);
  useEffect(() => { const f = () => bump((n) => n + 1); whereSubs.add(f); return () => { whereSubs.delete(f); }; }, []);
  return { where: DESKTOP ? where : "server", lastOpened };
}

/**
 * The Web view's slot is on screen: keep the app told where it is, and whether anything of the OS's own covers it.
 * `probe` is an empty element over the slot, last in it, 4 pixels in from each edge so the OS's own edge controls (the
 * panel resizers) are never under the browser. The app lays its browser exactly over the probe. Covering is the
 * browser's own answer (IntersectionObserver with trackVisibility: anything painted over the probe), with a hit
 * test of the probe's area as a second opinion. Returns the clean-up.
 */
export function attachSlot(slot: HTMLElement, probe: HTMLElement, onCovered: (covered: boolean) => void): () => void {
  if (!DESKTOP) return () => {};
  let alive = true;
  let last = "";
  let covered = false;
  let ioCovered = false;
  let hitCovered = false;
  const report = () => {
    const c = ioCovered || hitCovered;
    if (c === covered) return;
    covered = c;
    onCovered(c);
    call(() => DESKTOP.pane.cover(c));
  };

  // where the slot is: followed every frame (it moves when a side panel is resized, not only when it changes size)
  let raf = 0;
  const tick = () => {
    if (!alive) return;
    const r = probe.getBoundingClientRect();
    const showing = !isDemo() && document.visibilityState !== "hidden" && r.width > 0 && r.height > 0;
    const k = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)},${showing}`;
    if (k !== last) {
      last = k;
      call(() => DESKTOP.pane.place({ x: r.left, y: r.top, width: r.width, height: r.height }, showing));
    }
    raf = requestAnimationFrame(tick);
  };
  tick();

  // covering, the browser's own way
  let io: IntersectionObserver | null = null;
  const v2 = typeof IntersectionObserverEntry !== "undefined" && "isVisible" in IntersectionObserverEntry.prototype;
  if (v2) {
    try {
      io = new IntersectionObserver((entries) => {
        const e = entries[entries.length - 1] as IntersectionObserverEntry & { isVisible?: boolean };
        ioCovered = e.isIntersecting && e.isVisible === false;
        report();
      }, { threshold: [0, 1], trackVisibility: true, delay: 100 } as IntersectionObserverInit);
      io.observe(probe);
    } catch { io = null; }
  }

  // covering, by hit test: points across the slot (closer along its edges), checked when the page changes
  const hit = () => {
    const r = probe.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const xs: number[] = [], ys: number[] = [];
    for (let x = r.left + 2; x < r.right - 1; x += Math.min(48, r.width / 4)) xs.push(x);
    for (let y = r.top + 2; y < r.bottom - 1; y += Math.min(48, r.height / 4)) ys.push(y);
    xs.push(r.right - 2); ys.push(r.bottom - 2);
    for (const y of ys) for (const x of xs) {
      const el = document.elementFromPoint(x, y);
      if (el && el !== probe && !slot.contains(el)) return true;
    }
    return false;
  };
  let pending = 0;
  const check = () => {
    if (pending || !alive) return;
    pending = window.setTimeout(() => { pending = 0; if (!alive) return; hitCovered = hit(); report(); }, 30);
  };
  const mo = new MutationObserver(check);
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open"] });
  window.addEventListener("resize", check);
  const every = window.setInterval(check, 1000);
  check();

  const offDemo = onDemoChange(() => { last = ""; });
  return () => {
    alive = false;
    cancelAnimationFrame(raf);
    io?.disconnect();
    mo.disconnect();
    window.removeEventListener("resize", check);
    clearInterval(every);
    clearTimeout(pending);
    offDemo();
    call(() => DESKTOP.pane.cover(false));
    call(() => DESKTOP.pane.place(null, false));
  };
}
