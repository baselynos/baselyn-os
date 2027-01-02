// One look at a new artifact: the OS's own headless Chrome (config browser.chrome, the one invoices are printed with) opens
// it once, takes the picture for the shelf and hears what goes wrong. A profile of its own that's thrown away, no address
// answers but the public libraries, one at a time, and it's ended after LIMIT whatever it's doing.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";
import WebSocket from "ws";
import { childEnv } from "./child-env.ts";
import { config } from "./config.ts";
import { heard, LIBRARIES, type Said } from "../src/artifacts/box.ts";

const CHROME_MAC = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", LIMIT = 25_000, WAITING = 3;
const HOSTS = [...LIBRARIES.map((x) => new URL(x).host), "fonts.googleapis.com", "fonts.gstatic.com"];
export const chrome = () => { const p = config.browser.chrome || CHROME_MAC; return existsSync(p) ? p : ""; };
export type Seen = { picture: Buffer | null; problems: string[] };
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

let line: Promise<unknown> = Promise.resolve(), waiting = 0;
/** `null`: not looked at, because there's no Chrome here or enough are waiting for it already. */
export function look(page: string): Promise<Seen | null> {
  if (!chrome() || waiting >= WAITING) return Promise.resolve(null);
  waiting++;
  const mine = line.then(() => open(page)).finally(() => { waiting--; });
  line = mine.catch(() => {});
  return mine;
}

async function open(page: string): Promise<Seen> {
  const dir = mkdtempSync(join(tmpdir(), "bwos-artifact-")), file = join(dir, "page.html"), profile = join(dir, "profile");
  // Opened by itself like this, a page's frame is 0 by 0 at its first line, and now and then isn't told when that changes: a
  // game's picture came out with no game in it. The screens don't have this. So the page goes in once its frame has a size.
  writeFileSync(file, page.replace(' srcdoc="', ' data-page="'), { mode: 0o600 });
  const child = spawn(chrome(), [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-background-networking",
    "--disable-component-update", "--mute-audio", "--hide-scrollbars", "--password-store=basic", "--use-mock-keychain", "--autoplay-policy=user-gesture-required",
    // 3D is drawn by the processor: a server has no graphics card
    "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist",
    `--host-resolver-rules=MAP * ~NOTFOUND, ${HOSTS.map((h) => `EXCLUDE ${h}`).join(", ")}`, "--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--dns-prefetch-disable",
    // Chrome's own walls stay up: the page is content from outside. A machine that can't run them doesn't look at it at all
    // (a drawn cover instead), unless whoever runs it says so by this name, as the test machines do.
    ...(process.env.CHROME_NO_SANDBOX ? ["--no-sandbox"] : []), ...(process.platform === "linux" ? ["--disable-dev-shm-usage"] : []), "about:blank",
  ], { stdio: "ignore", detached: process.platform !== "win32", env: childEnv({ bare: true, extra: { LANG: "en_US.UTF-8" } }) });
  const gone = new Promise<never>((_r, no) => { child.on("error", no); child.on("exit", () => no(new Error("Chrome stopped"))); });
  gone.catch(() => {});
  let ws: WebSocket | null = null, limit: ReturnType<typeof setTimeout> | undefined;
  const problems = new Set<string>();
  let picture: Buffer | null = null, done = false;
  try {
    const late = new Promise<"late">((r) => { limit = setTimeout(() => r("late"), LIMIT); });
    const run = (async () => {
      const portFile = join(profile, "DevToolsActivePort");
      while (!existsSync(portFile) || !readFileSync(portFile, "utf8").includes("\n")) { if (done) return "done" as const; await tick(50); }
      const port = readFileSync(portFile, "utf8").split("\n")[0];
      const tabs = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
      const socket = (ws = new WebSocket(tabs.find((t) => t.type === "page")!.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 }));
      await new Promise((ok, no) => { socket.once("open", ok); socket.once("error", no); });
      let id = 0, loaded = () => {};
      const calls = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
      socket.on("message", (raw) => {
        const m = JSON.parse(String(raw));
        if (m.method === "Page.loadEventFired") loaded();
        const c = calls.get(m.id);
        if (c) { calls.delete(m.id); if (m.error) c.no(new Error(m.error.message)); else c.ok(m.result); }
      });
      const send = (method: string, params: object = {}) => new Promise<any>((ok, no) => { calls.set(++id, { ok, no }); socket.send(JSON.stringify({ id, method, params })); });
      const said = async (): Promise<string[]> => (await send("Runtime.evaluate", { expression: "JSON.stringify(window.bwSaid.splice(0))", returnByValue: true })).result?.value ?? "[]";
      const hear = async () => (JSON.parse(String(await said())) as unknown[]).map(heard).filter((x) => x !== null);
      await send("Page.enable");
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
      await send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
      const up = new Promise<void>((r) => { loaded = r; });
      await send("Page.navigate", { url: pathToFileURL(file).href });
      await Promise.race([up, tick(8_000)]);
      const words: Said[] = [];
      await send("Runtime.evaluate", { expression: "(()=>{const f=document.getElementById('f');window.bwSaid=[];void f.offsetWidth;f.srcdoc=f.dataset.page})()" });
      for (let i = 0; i < 80 && !words.some((m) => m.what === "up"); i++) { await tick(100); words.push(...(await hear())); }
      await tick(2200); // its first moments: a game's first drawing, a world coming up
      // and not before it has drawn at all, however busy this machine is
      await send("Runtime.evaluate", { expression: "window.bwAsk('drawn')" });
      for (let i = 0; i < 60 && !words.some((m) => m.what === "drawn"); i++) { await tick(100); words.push(...(await hear())); }
      const shot = Buffer.from((await send("Page.captureScreenshot", { format: "png" })).data, "base64");
      const { channels } = await sharp(shot).removeAlpha().stats();
      if (channels.every((c) => c.stdev < 1.2)) problems.add("The page looks empty: one flat colour, two seconds after it opened.");
      else picture = await sharp(shot).resize(960, 720).webp({ quality: 82 }).toBuffer();
      for (const m of [...words, ...(await hear())]) if (m.what === "wrong") problems.add(m.words);
      await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 760, deviceScaleFactor: 2, mobile: true });
      await tick(500);
      await send("Runtime.evaluate", { expression: "window.bwAsk('size')" });
      await tick(250);
      const last = await hear();
      if (!last.some((m) => m.what === "size")) problems.add("The page stopped answering. Look for a loop that never ends.");
      for (const m of last) {
        if (m.what === "wrong") problems.add(m.words);
        if (m.what === "size" && m.wide > m.room + 1) problems.add(`On a phone (390 wide) the page is ${Math.round(m.wide)} wide, so it scrolls sideways. Make it fit.`);
      }
      return "done" as const;
    })();
    run.catch(() => {});
    if ((await Promise.race([run, late, gone])) === "late") problems.add("The page kept the browser busy for 25 seconds and was stopped. Look for a loop that never ends.");
    return { picture, problems: [...problems].slice(0, 12) };
  } finally {
    done = true;
    clearTimeout(limit);
    (ws as WebSocket | null)?.terminate();
    try { if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); } catch {}
    await Promise.race([new Promise((r) => (child.exitCode !== null || child.signalCode ? r(0) : child.once("close", r))), tick(2000)]);
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
