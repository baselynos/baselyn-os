// The crew's own browser, shown in Web. It's Camofox on this host, the browser Mira's
// Hermes profiles already drive, seen through its noVNC viewer: the owner signs in there once, and every Hermes profile
// whose browser.camofox.user_id is config agentBrowser.userId uses those sign-ins. Camofox and its viewer answer on
// loopback only and have no key of their own, so this server is their one door: the owner's sign-in (people.may lets
// nobody else through), the Web switch, known hosts, and only the viewer's own files and its one socket.
import net from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { config } from "./config.ts";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const loopback = (u: string) => {
  try { const x = new URL(u); return x.protocol === "http:" && LOOPBACK.has(x.hostname) ? x : null; } catch { return null; }
};

/** This OS's crew browser, or null: none configured, or one that isn't on this machine (never proxied anywhere else). */
export function settings() {
  const a = config.agentBrowser;
  if (!a) return null;
  const camofox = loopback(a.camofox), view = loopback(a.view);
  if (!camofox || !view || !/^[\w.-]{1,80}$/.test(a.userId)) return null;
  return { camofox, view, userId: a.userId, name: a.name || config.hermes.profiles[0]?.name || "Agent" };
}
if (config.agentBrowser && !settings()) console.warn("bwos: agentBrowser not used (camofox and view must be http://127.0.0.1 addresses, userId letters, digits, . _ -)");

/** The viewer's own files (noVNC: vnc.html, app/…, core/…, vendor/…): plain relative paths of known kinds only. */
const VIEW_FILE = /^[\w-]+(\/[\w.-]+)*\.(html|js|mjs|css|json|png|svg|ico|oga|ogg|mp3|wav|woff2?|ttf)$/;
export const viewFileOk = (rel: string) => VIEW_FILE.test(rel) && !rel.split("/").some((p) => p.startsWith(".") || p === "..");

export async function viewFile(res: ServerResponse, rel: string) {
  const s = settings();
  if (!s || !viewFileOk(rel)) return notFound(res);
  let r: Response;
  try { r = await fetch(new URL(rel, s.view.href.replace(/\/?$/, "/")), { redirect: "manual", signal: AbortSignal.timeout(8000) }); }
  catch { return reply(res, 502, { error: `${s.name}'s browser viewer isn't answering on this machine.` }); }
  if (!r.ok) return notFound(res);
  const body = Buffer.from(await r.arrayBuffer());
  res.writeHead(200, { "content-type": r.headers.get("content-type") ?? "application/octet-stream", "content-length": body.length, "cache-control": "no-cache", "x-content-type-options": "nosniff" });
  res.end(body);
}

/** The request line and headers sent on to the viewer's socket: its own path and host, only what a WebSocket handshake
 *  needs (never the OS cookie, an Authorization header or anything else the browser sent). */
export function upstreamRequest(req: IncomingMessage, view: URL): string {
  const lines = ["GET /websockify HTTP/1.1", `Host: ${view.host}`];
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || !/^(upgrade|connection|sec-websocket-(key|version|protocol|extensions))$/i.test(k)) continue;
    lines.push(`${k}: ${Array.isArray(v) ? v.join(", ") : v}`);
  }
  return lines.join("\r\n") + "\r\n\r\n";
}

export const SOCKET_PATH = "/os/agent-browser/view/websockify";

/** The viewer's socket: a byte-for-byte pipe to websockify once the handshake is sent on (frames stay noVNC's own). */
export function pipe(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const s = settings();
  if (!s) return socket.destroy();
  const up = net.connect(Number(s.view.port || 80), s.view.hostname.replace(/^\[|\]$/g, ""), () => {
    up.write(upstreamRequest(req, s.view));
    if (head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  const end = () => { up.destroy(); socket.destroy(); };
  up.on("error", end); socket.on("error", end);
  up.on("close", end); socket.on("close", end);
  up.setTimeout(10_000, () => { if (up.connecting) end(); });
}

async function camofox(path: string, init?: RequestInit) {
  const s = settings()!;
  const r = await fetch(new URL(path, s.camofox), { ...init, headers: { "content-type": "application/json" }, redirect: "manual", signal: AbortSignal.timeout(init?.method === "POST" ? 45_000 : 5_000) });
  const body: any = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(String(body?.error ?? `Camofox answered ${r.status}`).slice(0, 200)), { code: 502 });
  return body;
}

/** What Web shows above the viewer: whether the browser is up and this identity's tabs. */
export async function status() {
  const s = settings();
  if (!s) return { on: false };
  try {
    const t = await camofox(`/tabs?userId=${encodeURIComponent(s.userId)}`);
    const tabs = (Array.isArray(t.tabs) ? t.tabs : []).map((x: any) => ({ id: String(x.tabId ?? ""), title: String(x.title ?? ""), url: String(x.url ?? "") }));
    return { on: true, name: s.name, reachable: true, running: !!t.running, tabs };
  } catch {
    return { on: true, name: s.name, reachable: false, running: false, tabs: [] };
  }
}

/** Typed into the box: an address as it is, a bare name as https://name, words as a search (the Web Chrome's rule). */
export function addressFor(input: string): string {
  const t = String(input ?? "").trim().slice(0, 2000);
  if (!t) return "https://www.google.com";
  if (/^https?:\/\//i.test(t)) return t;
  if (/^[a-z][\w+.-]*:/i.test(t)) throw Object.assign(new Error("Only web addresses (http or https) open here."), { code: 400 });
  return /\s/.test(t) || !t.includes(".") ? `https://www.google.com/search?q=${encodeURIComponent(t)}` : `https://${t}`;
}

/** Open a page in the crew's browser, in the shared identity; this starts the browser when it's asleep. */
export async function open(input: string) {
  const s = settings();
  if (!s) throw Object.assign(new Error("This OS has no crew browser."), { code: 404 });
  const url = addressFor(input);
  const r = await camofox("/tabs", { method: "POST", body: JSON.stringify({ userId: s.userId, listItemId: "owner", url }) });
  return { ok: true, tabId: String(r.tabId ?? ""), url: String(r.url ?? url) };
}

const reply = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};
const notFound = (res: ServerResponse) => reply(res, 404, { error: "not found" });
