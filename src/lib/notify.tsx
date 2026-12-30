// Notifications in the browser (server/notify.ts): the live channel every tab keeps open, the bell's list, the banners
// that slide in at the top, this tab's presence (focused? which Crew chat? which device?), and this device's Web Push
// subscription (Settings → Notifications). Demo mode shows made-up ones and never a real banner.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, post, type Notice, type NoticeDevice, type NoticeSettings } from "./api";
import { demoNotices } from "./demo";
import { useStore } from "./store";
import { useFeatureRev } from "./data";
import { has, PRODUCT, VIEW_ONLY } from "./instance";
import { isPhone } from "./viewport";
import { holdLine } from "./live-line";

type Ctx = {
  items: Notice[]; unread: number; banners: Notice[]; device: string | null;
  refresh: () => void; open: (n: Notice) => void; dismiss: (id: string) => void;
  markRead: (ids: string[]) => void; markAll: () => void; clear: (ids?: string[]) => void;
  setDevice: (id: string | null) => void;
};
const C = createContext<Ctx | null>(null);
const MAX_BANNERS = 3, BANNER_MS = 6000;
const BANNERS_KEY = "bwos.notify.banners";
export const bannersOn = () => { try { return localStorage.getItem(BANNERS_KEY) !== "off"; } catch { return true; } };
export const setBannersOn = (on: boolean) => { try { localStorage.setItem(BANNERS_KEY, on ? "on" : "off"); } catch {} };

// what this tab is showing, in the server's words ("comms:<profile>:<session>" in a Crew chat; a new chat not saved yet
// has no session, "comms:<profile>:", so its agent's chat list still keeps up; "project:<id>" / "connected:<id>" on a
// project's page)
const whereOf = (s: ReturnType<typeof useStore>["s"]) =>
  s.view === "agents" && s.active === "view:agents" && s.crewMode === "chat" ? `comms:${s.commsProfile}:${s.commsSession ?? ""}`
    : s.view === "agents" && s.active === "view:agents" && s.crewMode === "channel" && s.crewChannel ? `channel:${s.crewChannel}` // (a channel on screen: server/channels.ts)
      : s.view === "projects" && /^bw(project|connected):/.test(s.active) ? s.active.replace(/^bwproject:/, "project:").replace(/^bwconnected:/, "connected:") : s.view;
const linkWhere = (url: string | null) => {
  if (!url) return "";
  const q = new URL(url, location.origin).searchParams;
  if (q.get("crew") === "chat") return `comms:${q.get("profile")}:${q.get("session")}`;
  if (q.get("project")) return `project:${q.get("project")}`;
  if (q.get("connected")) return `connected:${q.get("connected")}`;
  return "";
};
const focused = () => document.visibilityState === "visible" && document.hasFocus();

export function NotifyProvider({ children }: { children: ReactNode }) {
  const { s, d } = useStore();
  const [items, setItems] = useState<Notice[]>([]);
  const [unread, setUnread] = useState(0);
  const [banners, setBanners] = useState<Notice[]>([]);
  const [device, setDevice] = useState<string | null>(null);
  const tab = useMemo(() => `t${Math.random().toString(36).slice(2, 12)}`, []);
  const where = whereOf(s);
  const live = useRef({ where, device, demo: s.demo });
  live.current = { where, device, demo: s.demo };

  const refresh = useCallback(() => {
    api<{ items: Notice[]; unread: number }>("/os/api/notify?limit=60").then((r) => {
      setItems(r.items); setUnread(r.unread);
      // read or settled somewhere else: its banner has nothing left to say here
      const read = new Set(r.items.filter((x) => x.readAt).map((x) => x.id));
      setBanners((l) => (l.some((b) => read.has(b.id)) ? l.filter((b) => !read.has(b.id)) : l));
    }).catch(() => {});
  }, []);
  const report = useCallback(() => {
    // demo mode: always "focused", so the server gives this machine a (suppressed) banner, never a push over the recording.
    // A viewer's tab never reports: whether someone's looking is about the owner's phone, and the server refuses it anyway.
    if (VIEW_ONLY) return;
    post("/os/api/notify/presence", { tab, focused: live.current.demo || focused(), where: live.current.where, device: live.current.device }).catch(() => {});
  }, [tab]);
  const dismiss = useCallback((id: string) => setBanners((b) => b.filter((x) => x.id !== id)), []);
  const show = useCallback((n: Notice) => {
    if (live.current.demo || !bannersOn() || document.visibilityState !== "visible") return;
    if (n.category === "crew" && linkWhere(n.url) === live.current.where) return; // that's the chat on screen
    // a routine update on the project on screen: it's right there (a ping or a major drop still shows)
    if (n.category === "projects" && n.urgency === "low" && linkWhere(n.url) === live.current.where) return;
    setBanners((b) => {
      const next = [n, ...b.filter((x) => x.id !== n.id)];
      while (next.length > MAX_BANNERS) { const i = next.map((x) => x.urgency !== "high").lastIndexOf(true); next.splice(i >= 0 ? i : next.length - 1, 1); }
      return next;
    });
    if (n.urgency !== "high") setTimeout(() => dismiss(n.id), BANNER_MS); // high stays until dismissed
  }, [dismiss]);

  // the live channel: EventSource reconnects by itself; a refused stream (logged out) is retried slowly. In demo mode
  // it's only the anchor presence needs (the server counts a tab by its stream), and only where Notifications is on: no
  // event is read, nothing reaches the screen. It also carries Crew's and Messages' live updates, so the owner keeps it for
  // either alone (Notifications off); a view-only sign-in or demo mode doesn't. None on: no channel.
  useFeatureRev(); // drawn again when a switch changes
  const notes = has("notifications"), wanted = notes || ((has("crew") || has("messages")) && !VIEW_ONLY && !s.demo);
  useEffect(() => {
    if (!wanted) return;
    let es: EventSource | null = null, retry: ReturnType<typeof setTimeout> | undefined, gone = false, first = true;
    const connect = () => {
      if (s.demo) {
        if (!notes) return;
        es = new EventSource(`/os/api/notify/stream?tab=${tab}&presence=1`);
        es.addEventListener("hello", () => report());
        es.onerror = () => { if (es?.readyState === EventSource.CLOSED && !gone) retry = setTimeout(connect, 30_000); };
        return;
      }
      es = new EventSource(`/os/api/notify/stream?tab=${tab}`);
      // hello: (re)connected. The bell catches up only where Notifications is on (the channel also runs for Crew alone),
      // and the Crew list reads its marks again (src/lib/chat-marks.ts): whatever moved while it was down.
      es.addEventListener("hello", (e) => {
        if (notes) { setUnread(JSON.parse((e as MessageEvent).data).unread ?? 0); refresh(); }
        const reconnect = !first;
        if (reconnect) dispatchEvent(new Event("bwos:features-stale"));
        first = false;
        report();
        dispatchEvent(new CustomEvent("notify-hello", { detail: { reconnect } }));
      });
      es.addEventListener("note", (e) => {
        const n: Notice = JSON.parse((e as MessageEvent).data);
        setItems((l) => [n, ...l.filter((x) => x.id !== n.id)].slice(0, 200));
        setUnread((u) => u + 1);
        show(n);
      });
      es.addEventListener("sync", (e) => { setUnread(JSON.parse((e as MessageEvent).data).unread); refresh(); });
      // Crew live (server/crew-live.ts): Hermes saved a new step of the chat on screen, or that agent's chat list moved;
      // crew-chats: a mark on the Crew list changed (server/chat-marks.ts); channels: a channel moved (server/channels.ts);
      // secrets: a secret card was asked for, saved or set aside (server/secret-asks.ts)
      // messages: a person's link or thread moved (server/messages.ts: who, never what was said; the owner's tabs only)
      for (const name of ["crew", "crew-sessions", "crew-chats", "channels", "secrets", "messages"]) es.addEventListener(name, (e) => {
        try { dispatchEvent(new CustomEvent(`${name}-live`, { detail: JSON.parse((e as MessageEvent).data) })); } catch {}
      });
      // features: the switches changed (Settings → Features, in this tab or another): read them again now (App.tsx
      // FeatureSync), so an area turned off stops in every open tab at once, not when the tab is next looked at
      es.addEventListener("features", () => dispatchEvent(new Event("bwos:features-stale")));
      es.onerror = () => {
        first = false;
        if (es?.readyState === EventSource.CLOSED && !gone) retry = setTimeout(connect, 30_000);
      };
    };
    // (on an address with few connections, a tab behind the others lets its line go until it's looked at: lib/live-line.ts)
    const stop = holdLine(() => { gone = false; connect(); }, () => { gone = true; first = false; es?.close(); clearTimeout(retry); });
    first = first && !!es; // opened behind the others: what it read as it loaded is read again once it's looked at
    return stop;
  }, [tab, refresh, report, show, s.demo, wanted, notes]);

  // presence: on focus / blur / tab switches / a new chat, and every minute while focused
  useEffect(() => { report(); }, [where, device, report]);
  useEffect(() => {
    const t = setInterval(() => (live.current.demo || focused()) && report(), 60_000);
    addEventListener("focus", report); addEventListener("blur", report); document.addEventListener("visibilitychange", report);
    return () => { clearInterval(t); removeEventListener("focus", report); removeEventListener("blur", report); document.removeEventListener("visibilitychange", report); };
  }, [report]);

  // the service worker (push + notification clicks only, no caching): a tapped notification opens its link here
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !isSecureContext) return;
    registerWorker().then(async (reg) => { if (reg) setDevice(await thisDevice(reg).catch(() => null)); });
    const onMsg = (e: MessageEvent) => { if (e.data?.type === "bwos-open" && typeof e.data.url === "string") { d({ type: "link", url: e.data.url }); refresh(); } };
    navigator.serviceWorker?.addEventListener("message", onMsg);
    return () => navigator.serviceWorker?.removeEventListener("message", onMsg);
  }, []);

  // unread on the tab title and the installed app's icon (Android, Mac)
  useEffect(() => {
    const n = s.demo ? 0 : unread;
    document.title = n ? `(${n > 99 ? "99+" : n}) ${PRODUCT}` : PRODUCT;
    const nav = navigator as any;
    try { if (n) nav.setAppBadge?.(n)?.catch?.(() => {}); else nav.clearAppBadge?.()?.catch?.(() => {}); } catch {}
  }, [unread, s.demo]);

  const markRead = useCallback((ids: string[]) => {
    if (live.current.demo || !ids.length) return;
    const t = new Date().toISOString();
    setItems((l) => l.map((x) => (ids.includes(x.id) && !x.readAt ? { ...x, readAt: t } : x)));
    if (VIEW_ONLY) { setUnread((u) => Math.max(0, u - ids.length)); return; } // a viewer reads without changing the owner's list
    post<{ unread: number }>("/os/api/notify/read", { ids }).then((r) => setUnread(r.unread)).catch(() => {});
  }, []);
  const value = useMemo<Ctx>(() => {
    const demo = s.demo;
    return {
      items: demo ? demoNotices : items, unread: demo ? demoNotices.filter((x) => !x.readAt).length : unread, banners: demo ? [] : banners, device,
      refresh, dismiss, markRead, setDevice,
      // a link followed closes a phone's side panel too: App closes it when the tab changes, and a link to the tab
      // that's already open changes none, which left the page behind the panel, inert
      open: (n) => { if (!n.readAt) markRead([n.id]); dismiss(n.id); if (n.url) { d({ type: "link", url: n.url }); if (isPhone()) d({ type: "side", open: false }); } },
      markAll: () => { if (demo) return; setItems((l) => l.map((x) => ({ ...x, readAt: x.readAt ?? new Date().toISOString() }))); if (VIEW_ONLY) return setUnread(0); post<{ unread: number }>("/os/api/notify/read", { all: true }).then((r) => setUnread(r.unread)).catch(() => {}); },
      clear: (ids) => {
        if (demo) return;
        setItems((l) => (ids ? l.filter((x) => !ids.includes(x.id)) : []));
        if (VIEW_ONLY) return;
        post<{ unread: number }>("/os/api/notify/clear", ids ? { ids } : { all: true }).then((r) => setUnread(r.unread)).catch(() => {});
      },
    };
  }, [s.demo, items, unread, banners, device, refresh, dismiss, markRead]);
  return <C.Provider value={value}>{children}</C.Provider>;
}

export function useNotify() {
  const c = useContext(C);
  if (!c) throw new Error("NotifyProvider missing");
  return c;
}

// ── this device and Web Push ─────────────────────────────
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
export const standalone = () => matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;
export type Pushable = { ok: true } | { ok: false; why: "insecure" | "ios-browser" | "unsupported" | "denied" };
/** Can this browser, on this address, get push? (Not whether it's turned on.) */
export function pushable(): Pushable {
  if (!isSecureContext) return { ok: false, why: "insecure" };
  if (isIOS() && !standalone()) return { ok: false, why: "ios-browser" };
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return { ok: false, why: "unsupported" };
  if (Notification.permission === "denied") return { ok: false, why: "denied" };
  return { ok: true };
}
export async function registerWorker() {
  if (!("serviceWorker" in navigator) || !isSecureContext) return null;
  try { return await navigator.serviceWorker.register("/sw.js", { scope: "/" }); } catch { return null; }
}
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const endpointHash = async (endpoint: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint))).slice(0, 16);
const b64u = (buf: ArrayBuffer | null) => (buf ? btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "");
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

/** This browser's device id on the server, if its current subscription is on the list. */
export async function thisDevice(reg?: ServiceWorkerRegistration | null, list?: NoticeDevice[]) {
  const r = reg ?? (await registerWorker());
  const sub = await r?.pushManager?.getSubscription();
  if (!sub) return null;
  const h = await endpointHash(sub.endpoint);
  const devices = list ?? (await api<NoticeSettings>("/os/api/notify/settings")).devices;
  return devices.find((x) => x.hash === h)?.id ?? null;
}

/** "Chrome on Android", "Safari on iPhone (app)" — a starting name the owner can change. */
export function guessDevice() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPod/.test(ua) ? "iPhone" : isIOS() ? "iPad" : /Macintosh|Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  return { name: `${browser}${os ? ` on ${os}` : ""}${standalone() ? " (app)" : ""}`, platform: os || browser };
}

/** Ask for permission, subscribe with this server's key, and add (or update) this device on the server. */
export async function turnOn(name: string, publicKey: string) {
  if (Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted")
    throw new Error("Notifications weren't allowed. If you blocked them, allow them for this site in the browser's settings, then try again.");
  const reg = await registerWorker();
  if (!reg) throw new Error("The service worker didn't register, so this browser can't get push here.");
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub && b64u(sub.options.applicationServerKey) !== publicKey) { await sub.unsubscribe(); sub = null; } // made for another server key
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(publicKey) });
  return post<NoticeDevice>("/os/api/notify/devices", { name, platform: guessDevice().platform, subscription: sub.toJSON() });
}
/** Stop push here: the browser's subscription goes, and the device leaves the list. */
export async function turnOff(id: string | null) {
  const reg = await registerWorker();
  const sub = await reg?.pushManager?.getSubscription();
  await sub?.unsubscribe().catch(() => {});
  if (id) await api(`/os/api/notify/devices/${id}`, { method: "DELETE" }).catch(() => {});
}
