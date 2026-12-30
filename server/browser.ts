// Browser — a real Chrome on this host, streamed into the OS over the DevTools protocol.
// Works for sites that refuse to be iframed (Discord, Gmail, GitHub…). Logins persist in browser.profileDir.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import WebSocket, { type WebSocket as WS } from "ws";
import { config } from "./config.ts";
import { childEnv } from "./child-env.ts";

const PORT = 9333;
// JPEG quality of the stream: 85 reads sharper than 72 for about 1 KB more a frame and no fewer frames
const QUALITY = 85;
let chrome: ChildProcess | null = null;
let xvfb: ChildProcess | null = null;
const XVFB = "/usr/bin/Xvfb";
const DISPLAY = ":97";
let cdp: WebSocket | null = null;
let ready: Promise<void> | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
const clients = new Set<WS>();
let active: { targetId: string; sessionId: string } | null = null;
let viewport = { width: 1280, height: 800 };
let userAgent = "";

function send(method: string, params: any = {}, sessionId?: string): Promise<any> {
  if (!cdp || cdp.readyState !== WebSocket.OPEN) return Promise.reject(new Error("browser not running"));
  const id = ++seq;
  cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    setTimeout(() => pending.delete(id) && reject(new Error(`${method} timed out`)), 15000);
  });
}

const broadcast = (msg: object | Buffer) => {
  const data = Buffer.isBuffer(msg) ? msg : JSON.stringify(msg);
  for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(data);
};

// Chrome on our virtual display only: drop a desktop session's Wayland variables (a family VM ran the OS under the same
// user as its Ubuntu desktop, and the user manager hands every service WAYLAND_DISPLAY).
export function xvfbEnv(env: Record<string, string>): Record<string, string> {
  const { WAYLAND_DISPLAY: _w, XDG_SESSION_TYPE: _s, ...rest } = env;
  return { ...rest, DISPLAY };
}

// Chrome's clock is the owner's time zone (browser.timezone, else jot.timezone), never the server's. Mira's VM runs
// on UTC while its internet address is in San Diego, and Cloudflare reads that mismatch as a bot: on 2026-11-15 the
// same Chrome on Mira sat on "Just a moment…" with UTC and passed with America/Los_Angeles (SwiftShader, the window
// size and WebGL made no difference). Machines already on Los Angeles time passed.
export function chromeEnv(useXvfb: boolean, timezone: string, env: Record<string, string>): Record<string, string> {
  const base = useXvfb ? xvfbEnv(env) : { ...env };
  return timezone ? { ...base, TZ: timezone } : base;
}

async function start() {
  const bin = config.browser.chrome;
  if (!bin || !existsSync(bin)) throw new Error("Chrome not found — set browser.chrome in the config");
  mkdirSync(config.browser.profileDir, { recursive: true });
  // A real (headful) Chrome on a virtual display looks like a normal browser to captcha/bot checks;
  // headless is the fallback where no X server exists (e.g. the Mac dev box uses its own display).
  const useXvfb = process.platform === "linux" && existsSync(XVFB);
  if (useXvfb && !xvfb) {
    xvfb = spawn(XVFB, [DISPLAY, "-screen", "0", "2560x1600x24", "-nolisten", "tcp"], { stdio: "ignore", env: childEnv() });
    xvfb.on("exit", () => { xvfb = null; });
    await new Promise((r) => setTimeout(r, 400));
  }
  chrome = spawn(bin, [
    ...(useXvfb ? [] : ["--headless=new"]),
    `--remote-debugging-port=${PORT}`, "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${config.browser.profileDir}`, "--no-first-run", "--no-default-browser-check",
    "--disable-blink-features=AutomationControlled", "--disable-features=Translate,MediaRouter",
    "--password-store=basic", "--hide-scrollbars", "--window-position=0,0",
    // no GPU on the VM: software WebGL (a missing WebGL context is a strong bot signal to captchas), but the page
    // itself composited in software: SwiftShader compositing capped the stream at ~30 fps on one VM and ~45 on
    // another; this way both hold 60 with WebGL still there (measured 2026-10-02)
    ...(useXvfb ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-gpu-compositing"] : []),
    // on a machine that's also someone's desktop, Chrome would pick their Wayland session and draw there: no frames
    ...(useXvfb ? ["--ozone-platform=x11"] : []),
    `--window-size=${viewport.width},${viewport.height}`, "about:blank",
  ], { stdio: "ignore", env: chromeEnv(useXvfb, config.browser.timezone, childEnv({ groups: ["network", "desktop"] })) });
  chrome.on("exit", () => { chrome = null; cdp = null; ready = null; active = null; broadcast({ t: "closed" }); });

  let wsUrl = "";
  for (let i = 0; i < 40 && !wsUrl; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      wsUrl = v.webSocketDebuggerUrl;
      userAgent = String(v["User-Agent"] ?? "").includes("HeadlessChrome") ? String(v["User-Agent"]).replace("HeadlessChrome", "Chrome") : "";
    } catch {}
  }
  if (!wsUrl) throw new Error("Chrome did not start");
  cdp = new WebSocket(wsUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  await new Promise<void>((res, rej) => { cdp!.once("open", () => res()); cdp!.once("error", rej); });
  cdp.on("message", onMessage);
  await send("Target.setDiscoverTargets", { discover: true });
  const { targetInfos } = await send("Target.getTargets");
  const page = targetInfos.find((t: any) => t.type === "page");
  if (page) await activate(page.targetId);
  else await newTab(config.browser.startUrl);
  if (page && page.url === "about:blank") await navigate(config.browser.startUrl);
}

export function ensure() {
  ready ??= start().catch((e) => { ready = null; chrome?.kill(); throw e; });
  return ready;
}

function onMessage(raw: WebSocket.RawData) {
  const msg = JSON.parse(String(raw));
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id)!;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
    return;
  }
  if (msg.method === "Page.screencastFrame" && msg.sessionId === active?.sessionId) {
    send("Page.screencastFrameAck", { sessionId: msg.params.sessionId }, msg.sessionId).catch(() => {});
    broadcast(Buffer.from(msg.params.data, "base64")); // binary JPEG frame
  } else if (msg.method === "Target.targetInfoChanged" || msg.method === "Target.targetCreated" || msg.method === "Target.targetDestroyed") {
    followPopups(msg);
    tabs().then((list) => broadcast({ t: "tabs", tabs: list, active: active?.targetId })).catch(() => {});
  }
}

// Pop-ups: the stream shows one tab, so a "Sign in with Google" window or a link the page opened in
// a new tab used to open where nobody could see it, and when that pop-up closed itself the picture froze on a closed
// tab. Now the stream goes to a page the page opened, as a browser does, and back to its opener when it closes.
const openers = new Map<string, string>();
const closing = new Set<string>(); // closed from the tab strip: closeTab picks the next tab itself
export function followPopups(msg: any) {
  if (msg.method === "Target.targetCreated") {
    const t = msg.params?.targetInfo;
    if (t?.type !== "page" || !t.openerId) return;
    openers.set(t.targetId, t.openerId);
    if (t.targetId !== active?.targetId) activate(t.targetId).catch(() => {});
  } else if (msg.method === "Target.targetDestroyed") {
    const id = String(msg.params?.targetId ?? "");
    const opener = openers.get(id);
    openers.delete(id);
    if (closing.delete(id) || id !== active?.targetId) return;
    active = null;
    tabs().then((list) => {
      const back = list.find((t: { id: string }) => t.id === opener) ?? list[list.length - 1];
      return back ? activate(back.id) : undefined;
    }).catch(() => {});
  }
}

export async function tabs() {
  const { targetInfos } = await send("Target.getTargets");
  return targetInfos.filter((t: any) => t.type === "page").map((t: any) => ({ id: t.targetId, title: t.title, url: t.url }));
}

async function activate(targetId: string) {
  if (active) await send("Page.stopScreencast", {}, active.sessionId).catch(() => {});
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  active = { targetId, sessionId };
  await send("Page.enable", {}, sessionId);
  if (userAgent) await send("Network.setUserAgentOverride", { userAgent }, sessionId).catch(() => {});
  await applyViewport();
  await send("Page.startScreencast", { format: "jpeg", quality: QUALITY, maxWidth: viewport.width, maxHeight: viewport.height, everyNthFrame: 1 }, sessionId);
  await send("Target.activateTarget", { targetId }).catch(() => {});
  broadcast({ t: "tabs", tabs: await tabs(), active: targetId });
}

async function applyViewport() {
  if (!active) return;
  await send("Emulation.setDeviceMetricsOverride", { ...viewport, deviceScaleFactor: 1, mobile: false }, active.sessionId);
}

async function newTab(url: string) {
  const { targetId } = await send("Target.createTarget", { url: url || "about:blank" });
  await activate(targetId);
}

/** What was typed in the address bar, as an address. A scheme is kept. This machine itself (localhost, 127.x, [::1])
 *  and a private-network IPv4 address (10.x, 172.16-31.x, 192.168.x, 169.254.x, and Tailscale's 100.64-127.x), with
 *  or without a port, open over http: an agent's dev server at localhost:3000, a box on the network at
 *  192.168.1.5:8080 (they were searched, or sent to https). Everything else is as it always was: any other name or
 *  address with a dot opens over https, anything else is searched. */
export function addressFor(url: string): string {
  if (/^[a-z]+:\/\//i.test(url)) return url;
  const t = url.trim();
  const m = /^(localhost|\[::1\]|(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3})(:\d{1,5})?([/?#]\S*)?$/i.exec(t);
  if (m) {
    const [a, b] = [Number(m[2]), Number(m[3])];
    const local = !m[2] || a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
    if (local) return `http://${t}`;
  }
  return /\s/.test(url) || !url.includes(".") ? `https://www.google.com/search?q=${encodeURIComponent(url)}` : `https://${url}`;
}

async function navigate(url: string) {
  if (!active) return;
  await send("Page.navigate", { url: addressFor(url) }, active.sessionId);
}

const MODS = (m: any) => (m.alt ? 1 : 0) | (m.ctrl ? 2 : 0) | (m.meta ? 4 : 0) | (m.shift ? 8 : 0);

async function handle(m: any) {
  const s = active?.sessionId;
  switch (m.t) {
    case "mouse":
      if (!s) return;
      return send("Input.dispatchMouseEvent", {
        type: m.type, x: m.x, y: m.y, button: m.button ?? "none", clickCount: m.clickCount ?? 0,
        deltaX: m.deltaX ?? 0, deltaY: m.deltaY ?? 0, modifiers: MODS(m),
      }, s);
    case "key":
      if (!s) return;
      return send("Input.dispatchKeyEvent", {
        type: m.type, key: m.key, code: m.code, text: m.text, unmodifiedText: m.text,
        windowsVirtualKeyCode: m.keyCode, nativeVirtualKeyCode: m.keyCode, modifiers: MODS(m),
      }, s);
    case "text": return s && send("Input.insertText", { text: String(m.text ?? "") }, s);
    case "navigate": return navigate(String(m.url ?? ""));
    case "back": return s && send("Runtime.evaluate", { expression: "history.back()" }, s);
    case "forward": return s && send("Runtime.evaluate", { expression: "history.forward()" }, s);
    case "reload": return s && send("Page.reload", {}, s);
    case "newTab": return newTab(String(m.url ?? config.browser.startUrl));
    case "switch": return activate(String(m.id));
    case "closeTab": {
      const list = await tabs();
      if (list.length <= 1) return;
      closing.add(String(m.id));
      await send("Target.closeTarget", { targetId: String(m.id) });
      if (m.id === active?.targetId) { active = null; await activate(list.find((t: any) => t.id !== m.id)!.id); }
      return;
    }
    case "resize":
      viewport = { width: Math.max(320, Math.min(2560, m.width | 0)), height: Math.max(240, Math.min(1600, m.height | 0)) };
      await applyViewport();
      if (s) {
        await send("Page.stopScreencast", {}, s).catch(() => {});
        await send("Page.startScreencast", { format: "jpeg", quality: QUALITY, maxWidth: viewport.width, maxHeight: viewport.height }, s);
      }
      return;
  }
}

export async function attach(socket: WS) {
  clients.add(socket);
  socket.on("close", () => clients.delete(socket));
  socket.on("message", (raw) => { try { handle(JSON.parse(String(raw))).catch(() => {}); } catch {} });
  try {
    await ensure();
    socket.send(JSON.stringify({ t: "tabs", tabs: await tabs(), active: active?.targetId }));
  } catch (e: any) {
    socket.send(JSON.stringify({ t: "error", message: e.message }));
  }
}

export function shutdown() {
  chrome?.kill();
  xvfb?.kill();
}
