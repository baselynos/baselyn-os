// Baselyn OS service worker: Web Push and notification clicks, nothing else. No fetch handler and no cache, on
// purpose: every page load comes straight from the server, so a deploy can never leave a stale app on a phone. The
// manifest's share target (/os/jot/share-target) is a plain navigation this worker never sees.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// The payload (server/notify.ts): { id, title, body, url, category, urgency, tag, at }, plus icon / badge (a skin's own,
// under /os/skin/) and app (the OS's name) when this isn't the built-in Baselyn OS. Only a path in this app opens.
const path = (u) => (typeof u === "string" && /^\/(?![/\\])/.test(u) ? u : "/");
const skinArt = (u) => (typeof u === "string" && /^\/os\/skin\/[^?#\\]+\.png\?v=\w+$/.test(u) && !u.includes("..") ? u : null);

self.addEventListener("push", (e) => {
  let n = {};
  try { n = e.data ? e.data.json() : {}; } catch { n = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(typeof n.title === "string" && n.title ? n.title : typeof n.app === "string" && n.app ? n.app : "Baselyn OS", {
    body: typeof n.body === "string" ? n.body : "",
    icon: skinArt(n.icon) || "/icons/icon-192.png",
    badge: skinArt(n.badge) || "/icons/badge-96.png",
    tag: n.tag || n.id || undefined,
    renotify: !!(n.tag || n.id),
    requireInteraction: n.urgency === "high",
    timestamp: Number(n.at) || Date.now(),
    data: { url: path(n.url), id: typeof n.id === "string" ? n.id : null },
  }));
});

// Tapped: mark it read, then bring an open OS window forward and hand it the link (no reload), or open one on it.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const { url, id } = e.notification.data || {};
  e.waitUntil((async () => {
    if (id) fetch("/os/api/notify/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [id] }) }).catch(() => {});
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const w = wins.find((c) => c.focused) || wins.find((c) => c.visibilityState === "visible") || wins[0];
    if (w) {
      try { await w.focus(); } catch {}
      w.postMessage({ type: "bwos-open", url: path(url) });
      return;
    }
    await self.clients.openWindow(path(url));
  })());
});

// The browser rotated the subscription: subscribe again with the same server key and tell the server which one it replaces.
self.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil((async () => {
    const old = e.oldSubscription;
    const key = old && old.options && old.options.applicationServerKey;
    const sub = e.newSubscription || (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
    if (!sub || !old) return;
    await fetch("/os/api/notify/devices/renew", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ old: old.endpoint, subscription: sub.toJSON() }) });
  })().catch(() => {}));
});
