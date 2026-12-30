// Installs demo mode's two browser hooks (see lib/demo-mode.ts). Imported once, by main.tsx, before anything fetches.
// 1. fetch: while demo mode is on, every same-origin /os/* request is answered by lib/demo-api.ts — sample data, sample
//    art, or "hidden" — and nothing that would change real data reaches the server. <img src>, WebSockets and
//    EventSource don't go through fetch: the URL helpers in lib/api.ts and the views that open sockets handle those.
// 2. WebSocket / EventSource: while it's on, a same-origin /os/* socket or stream isn't opened at all — a stand-in
//    that's already closed is handed back (the terminal and the streamed browser also show a placeholder instead). The one
//    exception is the notifications stream opened as a presence anchor (lib/notify.tsx, "?presence=1"): it reads no
//    events, and keeps the server from pushing a real notification to this machine mid-recording.
// 3. localStorage: the "bwos.*" keys views keep (drafts, focus notes, picked folders…) read and write a separate
//    "bwos.demo:*" copy, so a half-written real draft never shows up on a recording, and comes back afterwards.
import { demoNet, isDemo, setDemoNet, setDemoView } from "./demo-mode";
import { twice } from "./twice";

const realFetch = window.fetch.bind(window);
window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
  if (!demoNet()) return realFetch(input, init);
  const req = input instanceof Request ? input : null;
  let url: URL;
  try { url = new URL(req ? req.url : String(input), location.href); } catch { return realFetch(input, init); }
  if (url.origin !== location.origin || !url.pathname.startsWith("/os/")) return realFetch(input, init);
  return sample(input, init, init?.method ?? req?.method ?? "GET", url.pathname + url.search);
};
/** The samples are a piece of their own: only a page that turns demo mode on loads them. */
async function sample(input: RequestInfo | URL, init: RequestInit | undefined, method: string, path: string) {
  const { demoRoute } = await twice(() => import("./demo-api"));
  const r = demoRoute(method, path, typeof init?.body === "string" ? init.body : undefined);
  if (r.pass === "devices") // which push device this browser is (lib/notify.tsx thisDevice): ids and endpoint hashes only
    return realFetch(input, init).then((x) => x.json()).then((j) => new Response(JSON.stringify({ devices: (j?.devices ?? []).map((v: any) => ({ id: v.id, hash: v.hash })) }), { headers: { "content-type": "application/json" } }));
  if (r.pass) return realFetch(input, init);
  return new Response(r.body ?? JSON.stringify(r.json ?? null), { status: r.status, headers: { "content-type": r.type ?? "application/json" } });
}

const osUrl = (u: string | URL) => { try { const x = new URL(String(u), location.href.replace(/^http/, "ws")); return x.host === location.host && x.pathname.startsWith("/os/") ? x : null; } catch { return null; } };
const blocked = (u: string | URL) => (isDemo() || demoNet()) && !!osUrl(u);
class ClosedSocket extends EventTarget {
  readonly CONNECTING = 0; readonly OPEN = 1; readonly CLOSING = 2; readonly CLOSED = 3;
  readyState = 3; binaryType: BinaryType = "blob"; bufferedAmount = 0; extensions = ""; protocol = ""; url: string; withCredentials = false;
  onopen: ((e: Event) => void) | null = null; onmessage: ((e: MessageEvent) => void) | null = null; onerror: ((e: Event) => void) | null = null; onclose: ((e: Event) => void) | null = null;
  constructor(url: string | URL, close: boolean) {
    super();
    this.url = String(url);
    setTimeout(() => { const e = close ? new CloseEvent("close", { code: 1000, reason: "demo mode" }) : new Event("error"); (close ? this.onclose : this.onerror)?.(e as any); this.dispatchEvent(e); });
  }
  send() {} close() {}
}
window.WebSocket = new Proxy(window.WebSocket, { construct: (T, args) => (blocked(args[0]) ? new ClosedSocket(args[0], true) : Reflect.construct(T, args)) as object });
window.EventSource = new Proxy(window.EventSource, {
  construct: (T, args) => (blocked(args[0]) && osUrl(args[0])!.searchParams.get("presence") !== "1" ? new ClosedSocket(args[0], false) : Reflect.construct(T, args)) as object,
});

// the store's own keys stay real (they hold the demo switch itself); everything else a view keeps is split
const OWN = new Set(["bwos.layout.v1", "bwos.prefs.v1", "bwos.scope.v1"]);
const DEFAULTS: Record<string, string> = {
  "bwos.voice.text": "Welcome back to Operation: Y.O.U. [pause] Today: five agents, one small business, and the one rule that keeps them honest.",
  "bwos.rank.focus": "OP-02 and OP-05 this month: agents, thumbnails",
};
const split = (k: string) => (isDemo() && k.startsWith("bwos.") && !OWN.has(k) ? `bwos.demo:${k.slice(5)}` : null);
const proto = Storage.prototype, get = proto.getItem, set = proto.setItem, remove = proto.removeItem;
proto.getItem = function (this: Storage, k: string) {
  const d = this === window.localStorage ? split(String(k)) : null;
  return d ? get.call(this, d) ?? DEFAULTS[String(k)] ?? null : get.call(this, k);
};
proto.setItem = function (this: Storage, k: string, v: string) { set.call(this, (this === window.localStorage && split(String(k))) || k, v); };
proto.removeItem = function (this: Storage, k: string) { remove.call(this, (this === window.localStorage && split(String(k))) || k); };

// the slide presenter's notes window has no store: it follows the saved switch
if (new URLSearchParams(location.search).has("presenter")) {
  try { const on = !!JSON.parse(localStorage.getItem("bwos.layout.v1") ?? "{}")?.demo; setDemoView(on); setDemoNet(on); } catch {}
}
