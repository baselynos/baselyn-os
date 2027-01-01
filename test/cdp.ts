// A real headless Chrome for the browser tests (test/*-browser.test.ts), driven over the DevTools protocol with the `ws`
// package the OS already depends on (server/browser.ts streams the Web view the same way). No test framework of its
// own: open a page, run JavaScript in it, type with real input events, and wait for what's on screen.
// - Chrome comes from CHROME_PATH, else the usual places on a Mac or Linux. findChrome() says which, or why none.
// - Each launch gets its own throwaway profile, so cookies and storage never leak between runs or into a real browser.
// - Give each test a page of its own (newPage) and close it after: Chrome shares six connections per host across the
//   whole profile, and a page that was only navigated away from can keep its live streams (the OS's notification
//   stream) open, so a few of those plus one held-back answer leave the next request waiting forever.
// - close() asks Chrome to shut down, waits until the process has really exited (SIGTERM, then SIGKILL, if it takes too
//   long), and only then deletes the profile, with retries: Chrome's helpers can hold a file for a moment after it exits.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import WebSocket from "ws";

/** The Chrome to use, or why there's none (CHROME_PATH first, then the usual install places). */
export function findChrome(): { bin: string } | { why: string } {
  const set = process.env.CHROME_PATH?.trim();
  if (set) return existsSync(set) ? { bin: set } : { why: `CHROME_PATH is set to ${set}, and there's no file there` };
  const known = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    join(homedir(), "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
  ];
  for (const f of known) if (existsSync(f)) return { bin: f };
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]) {
    for (const dir of (process.env.PATH ?? "").split(delimiter)) if (dir && existsSync(join(dir, name))) return { bin: join(dir, name) };
  }
  return { why: "no Chrome or Chromium found: set CHROME_PATH to one (or install Google Chrome)" };
}

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A time limit that never keeps the process alive by itself. */
const limit = (ms: number) => new Promise<false>((r) => setTimeout(() => r(false), ms).unref());

export type Browser = Awaited<ReturnType<typeof launch>>;
export type Page = Awaited<ReturnType<Browser["newPage"]>>;

/** Chrome, headless, on a profile of its own. `args`: more switches for a test that needs them. */
export async function launch(bin: string, args: string[] = []) {
  const profile = mkdtempSync(join(tmpdir(), "bwos-chrome-"));
  const proc = spawn(bin, [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-default-apps",
    "--disable-background-networking", "--disable-component-update", "--mute-audio", "--password-store=basic", "--use-mock-keychain",
    // a page left for another isn't kept for Back: kept, it holds its live stream open, and six of them are every
    // connection Chrome gives the OS (the next request waited forever, or a minute, 2026-12-25)
    "--disable-features=BackForwardCache",
    // a computer with a mouse (hover, a fine pointer), as Chrome on a Mac says: headless Chrome on a Linux server (Mira)
    // finds no pointer at all (hover: none, pointer: none), so what shows on hover (Studio's Download on a picture) was
    // gone there (2026-12-05). Emulation.setEmulatedMedia can't change these on Chrome 155; this switch can, and a page's
    // touchOnly() still makes it a touch screen.
    "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
    ...args, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let log = "";
  proc.stderr!.on("data", (c) => (log += c));
  // Chrome picks a free port and writes it, with the browser's socket path, to DevToolsActivePort in the profile
  const portFile = join(profile, "DevToolsActivePort");
  let url = "";
  const fail = (why: string) => {
    proc.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    return new Error(`${why} (${bin}):\n${log.slice(-2000)}`);
  };
  for (const until = Date.now() + 20_000; !url && Date.now() < until;) {
    if (proc.exitCode !== null) throw fail("Chrome quit at start");
    if (existsSync(portFile)) {
      const [port, path] = readFileSync(portFile, "utf8").split("\n");
      if (port && path) url = `ws://127.0.0.1:${port.trim()}${path.trim()}`;
    }
    if (!url) await tick(50);
  }
  if (!url) throw fail("Chrome didn't open its DevTools port");

  const exited = new Promise<true>((r) => (proc.exitCode !== null || proc.signalCode !== null ? r(true) : proc.once("exit", () => r(true))));
  const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  // a DevTools connection that fails stops Chrome and deletes its profile too, or the Chrome would outlive the test run
  await new Promise<void>((res, rej) => {
    const failed = (e: Error) => rej(fail(`Chrome's DevTools connection failed: ${e.message}`));
    ws.once("error", failed);
    ws.once("open", () => { ws.off("error", failed); res(); });
  });
  let seq = 0;
  const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; method: string; sessionId?: string }>();
  // Chrome gone: nothing still waiting on it waits forever
  ws.on("close", () => { for (const w of waiting.values()) w.reject(new Error(`${w.method}: Chrome closed`)); waiting.clear(); });
  ws.on("error", () => {});
  const listeners = new Set<(m: any) => void>();
  // A page whose program was stopped (by Linux, when the machine or its container is out of memory) answers nothing ever
  // again: each test on it sat until its own limit, 90 s, and said only that (a 6 GB machine, 2027-01-01). Say it at once.
  const crashed = new Set<string>();
  const gone = (method: string) => new Error(`${method}: the page crashed. Is this machine out of memory?`);
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.method === "Inspector.targetCrashed" && m.sessionId) {
      crashed.add(m.sessionId);
      for (const [id, w] of waiting) if (w.sessionId === m.sessionId) { waiting.delete(id); w.reject(gone(w.method)); }
    }
    if (m.id && waiting.has(m.id)) {
      const w = waiting.get(m.id)!;
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(`${w.method}: ${m.error.message}`)); else w.resolve(m.result);
    } else for (const l of listeners) l(m);
  });
  const send = (method: string, params: object = {}, sessionId?: string): Promise<any> => new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) return reject(new Error(`${method}: Chrome isn't running`));
    if (sessionId && crashed.has(sessionId)) return reject(gone(method));
    const id = ++seq;
    waiting.set(id, { resolve, reject, method, sessionId });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  // what a page saves lands in this Chrome's own folder and goes with it: headless Chrome on a Mac otherwise saves to the
  // Downloads folder of whoever is signed in, whatever HOME says (205 made-up files in the owner's, 2026-12-30)
  const downloads = join(profile, "downloads");
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });

  /** A new tab (its own page, its own connections), at a desktop size unless told otherwise. */
  async function newPage(size = { width: 1280, height: 900 }, look: { scale?: number; mobile?: boolean } = {}) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const on = (method: string, params: object = {}) => send(method, params, sessionId);
    const next = (event: string) => new Promise<any>((res, rej) => {
      const l = (m: any) => {
        if (m.sessionId !== sessionId || (m.method !== event && m.method !== "Inspector.targetCrashed")) return;
        listeners.delete(l);
        if (m.method === event) res(m.params); else rej(gone(event));
      };
      listeners.add(l);
    });
    const dialogs: string[] = []; // a confirm() (before a void, before closing a written draft) is answered yes, and kept to check
    const errors: string[] = []; // an uncaught error in the page, so a test can fail on it
    const fromMemory = new Set<string>();
    const inflight = new Map<string, string>(); // requests still waiting for an answer (shown when a wait fails)
    const sent: string[] = []; // every request the page sent: method, address and body (to check a value never left it)
    const served: string[] = []; // every address the OS itself answered (what this browser had kept is left out)
    const watch = (m: any) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === "Network.responseReceived" && !m.params.response.fromDiskCache && !fromMemory.has(m.params.requestId)) served.push(m.params.response.url);
      if (m.method === "Network.requestServedFromCache") fromMemory.add(m.params.requestId);
      if (m.method === "Page.javascriptDialogOpening") { dialogs.push(m.params.message); on("Page.handleJavaScriptDialog", { accept: true }).catch(() => {}); }
      if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text ?? "error");
      if (m.method === "Network.requestWillBeSent") {
        inflight.set(m.params.requestId, m.params.request.url);
        sent.push(`${m.params.request.method} ${m.params.request.url} ${m.params.request.postData ?? ""}`);
      }
      if (m.method === "Network.loadingFinished" || m.method === "Network.loadingFailed") inflight.delete(m.params.requestId);
    };
    listeners.add(watch);
    await on("Page.enable");
    await on("Runtime.enable");
    await on("Network.enable");
    // scale and mobile: sharper screenshots for a hand-over, and a phone's viewport rules; tests keep 1× desktop
    await on("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: look.scale ?? 1, mobile: look.mobile ?? false });

    // BWOS_TEST_SLOW_PIECES=<ms>: every screen's program comes that much later, as on a slow machine or line. A test that
    // presses or reads before a screen is there fails here first (run the *-browser tests with it after changing one).
    const slow = Number(process.env.BWOS_TEST_SLOW_PIECES) || 0;
    if (slow) await on("Page.addScriptToEvaluateOnNewDocument", { source: `{ const real = window.fetch.bind(window); window.fetch = (u, o) => (/^(https?:\\/\\/[^/]+)?\\/assets\\//.test(String(u?.url ?? u)) ? new Promise((r) => setTimeout(r, ${slow})).then(() => real(u, o)) : real(u, o)); }` });

    const page = {
      dialogs, errors, sent, served,
      offline: (offline: boolean) => on("Network.emulateNetworkConditions", { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
      /** Nothing kept from before, as on a computer that never opened it. */
      clearCache: () => on("Network.clearBrowserCache"),
      /** A link this slow from here on (scripts/speed-check.mjs): the round trip in ms, and megabits a second. */
      link: (l: { ms: number; mbps: number }) => on("Network.emulateNetworkConditions", { offline: false, latency: l.ms, downloadThroughput: (l.mbps * 1e6) / 8, uploadThroughput: (l.mbps * 1e6) / 8 }),
      /** Each time Chrome says this about the page; what comes back stops it. */
      hear: (event: string, f: (params: any) => void) => { const l = (m: any) => { if (m.sessionId === sessionId && m.method === event) f(m.params); }; listeners.add(l); return () => { listeners.delete(l); }; },
      inflight: () => [...inflight.values()],
      /** Run before any of the page's own scripts, on every load. */
      init: (source: string) => on("Page.addScriptToEvaluateOnNewDocument", { source }),
      /** The small-iPad fit (Settings → Appearance, src/lib/ipad-fit.ts) on or off in this tab from its next load on, as
       *  if set in Settings. A test of an iPad's natural layout (701 to 899 wide, a finger) pins it off; only a test about
       *  the fit leaves it on. */
      smallIpadFit: (fit: boolean) => on("Page.addScriptToEvaluateOnNewDocument", { source: `try { const k = "bwos.prefs.v1", v = JSON.parse(localStorage.getItem(k) || "{}") || {}; v.fitSmallIpad = ${fit}; localStorage.setItem(k, JSON.stringify(v)); } catch {}` }),
      /** The window resized, or the iPad turned: a new size for the tab, its screen too (as setDeviceMetricsOverride above). */
      resize: (to: { width: number; height: number }, l: { scale?: number; mobile?: boolean } = look) => on("Emulation.setDeviceMetricsOverride", { width: to.width, height: to.height, deviceScaleFactor: l.scale ?? 1, mobile: l.mobile ?? false }),
      /** Light or dark, as the screen says it prefers (prefers-color-scheme). It sets the page's emulated media features
       *  to just this one, so call it before touchOnly() on a page that needs both. */
      colorScheme: (scheme: "light" | "dark") => on("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }),
      cookie: (c: { name: string; value: string; url: string }) => on("Network.setCookie", { ...c, httpOnly: true, sameSite: "Strict" }),
      async goto(to: string) {
        for (let left = 4; ; left--) {
          const loaded = next("Page.loadEventFired");
          loaded.catch(() => {}); // (a page that crashes first is said by the navigate below, or by the wait for this)
          const r = await on("Page.navigate", { url: to });
          if (!r.errorText) { await loaded; return; }
          // Chrome drops what it's loading, from this machine too, when any network here comes or goes (a container starting
          // or stopping beside the suite, 2026-12-25). That says nothing about the OS under test: open it again.
          if (r.errorText !== "net::ERR_NETWORK_CHANGED" || !left) throw new Error(`Couldn't open ${to}: ${r.errorText}`);
          await Promise.race([loaded, limit(1000)]); // the error page's own load, so it isn't taken for the next one's
        }
      },
      /** The value of a JavaScript expression in the page (promises are awaited). */
      async eval<T = any>(expression: string): Promise<T> {
        const r = await on("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
        if (r.exceptionDetails) throw new Error(`In the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}\n  ${expression.slice(0, 300)}`);
        return r.result.value as T;
      },
      /** Wait until an expression in the page is truthy (checked every 25 ms); an element counts as true. Fails with what
       *  was last seen and what the page was still waiting on. */
      async waitFor<T = any>(expression: string, what: string, ms = 10_000): Promise<T> {
        let last: unknown;
        for (const until = Date.now() + ms; Date.now() < until; await tick(25)) {
          try { last = await page.eval(`(() => { const v = (${expression}); return v instanceof Node ? true : v; })()`); if (last) return last as T; } catch (e: any) { last = e.message; }
        }
        throw new Error(`Waited ${ms / 1000} s for ${what}. Last seen: ${JSON.stringify(last)}. Still loading: ${JSON.stringify(page.inflight())}`);
      },
      /** Wait until an expression's value equals `want` (compared as JSON); fails showing the value it had. */
      async waitValue(expression: string, want: unknown, what: string, ms = 10_000) {
        let last: unknown;
        for (const until = Date.now() + ms; Date.now() < until; await tick(25)) {
          try { last = await page.eval(expression); if (JSON.stringify(last) === JSON.stringify(want)) return; } catch (e: any) { last = e.message; }
        }
        throw new Error(`Waited ${ms / 1000} s for ${what}: wanted ${JSON.stringify(want)}, saw ${JSON.stringify(last)}. Still loading: ${JSON.stringify(page.inflight())}`);
      },
      /** Do `act` to the element an expression finds, as soon as it's there: a screen's program comes when it's first opened
       *  (src/lib/pieces.tsx), so what a person would see a moment later isn't there the moment after the press. It's this
       *  very element that's waited for and nothing else; one that never comes fails as it always did. */
      async reach(element: string, act: string, none: string) {
        for (const until = Date.now() + 10_000; ; await tick(25)) {
          let fault: any;
          try { if (await page.eval<boolean>(`(() => { const el = ${element}; if (!el) return false; el.scrollIntoView({ block: "center" }); ${act} return true; })()`)) return; } catch (e) { fault = e; }
          if (Date.now() > until) throw fault ?? new Error(`${none} (waited 10 s)`);
        }
      },
      /** Click the element an expression finds. */
      click: (element: string, what = element) => page.reach(element, "el.click();", `Nothing to click: ${what}`),
      /** Replace an input's text the way typing does: focus, select all, then real input events from the browser. */
      async fill(element: string, text: string, what = element) {
        await page.reach(element, "el.focus(); el.select?.();", `Nothing to type in: ${what}`);
        if (text) await on("Input.insertText", { text });
        else for (const type of ["rawKeyDown", "keyUp"]) await on("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      },
      /** Press a key on whatever has the focus, as the keyboard does (keydown, the character it types, keyup): "Tab",
       *  "Space", "Enter", "Escape", "Backspace", the arrows, Home, End, or one letter or digit; `shift` held for Shift+Tab. */
      async press(key: string, o: { shift?: boolean } = {}) {
        const named: Record<string, [string, string, number, string?]> = { Tab: ["Tab", "Tab", 9], Space: [" ", "Space", 32, " "], Enter: ["Enter", "Enter", 13, "\r"], Escape: ["Escape", "Escape", 27], Backspace: ["Backspace", "Backspace", 8], ArrowDown: ["ArrowDown", "ArrowDown", 40], ArrowUp: ["ArrowUp", "ArrowUp", 38], ArrowLeft: ["ArrowLeft", "ArrowLeft", 37], ArrowRight: ["ArrowRight", "ArrowRight", 39], Home: ["Home", "Home", 36], End: ["End", "End", 35] };
        const one = key.length === 1 ? [key, /\d/.test(key) ? `Digit${key}` : /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : "", key.toUpperCase().charCodeAt(0), key] as [string, string, number, string] : named[key];
        if (!one) throw new Error(`No such key: ${key}`);
        const [k, code, vk, text] = one, modifiers = o.shift ? 8 : 0;
        // On a Mac, Chrome offers a key the page has no use for to its own menus, and one that types nothing (Escape, an
        // arrow) was taken for the menu item with no shortcut: About Chrome opened in front, and the page behind it never
        // drew another frame (2026-12-25). So there it says what a Mac's keyboard says for that key; the page sees no text.
        const mac = process.platform === "darwin" && !text ? ({ Escape: "\u001b", Backspace: "\u007f", ArrowUp: "\uf700", ArrowDown: "\uf701", ArrowLeft: "\uf702", ArrowRight: "\uf703", Home: "\uf729", End: "\uf72b" } as Record<string, string>)[k] : undefined;
        await on("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers, ...(text ? { text, unmodifiedText: text } : mac ? { text: mac, unmodifiedText: mac } : {}) });
        await on("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
      },
      /** Type text into whatever has the focus, as an input method does (real input events). */
      type: (text: string) => on("Input.insertText", { text }),
      /** Paste text into what an expression finds, as Ctrl+V does: the text put on the browser's own clipboard exactly as
       *  given, then the browser's own paste command (a real paste event carrying it, and whatever the control then does
       *  with it: a one-line box drops line breaks, a text area makes every line break a plain one, a length limit cuts). */
      async paste(element: string, text: string, what = element) {
        const ok = await page.eval<boolean>(`(() => { const el = ${element}; if (!el) return false; el.scrollIntoView({ block: "center" }); el.focus(); return true; })()`);
        if (!ok) throw new Error(`Nothing to paste into: ${what}`);
        await page.front();
        await send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
        await page.eval(`navigator.clipboard.writeText(${JSON.stringify(text)})`);
        await page.pasteKeys();
      },
      /** Ctrl+V on whatever has the focus: the browser pastes what its clipboard holds (what a Copy button put there). */
      async pasteKeys() {
        await on("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, modifiers: 2, commands: ["paste"] });
        await on("Input.dispatchKeyEvent", { type: "keyUp", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, modifiers: 2 });
      },
      /** Drag the mouse from one point to another in the page's viewport (pressed, moved in steps, released). */
      async drag(from: [number, number], to: [number, number]) {
        await on("Input.dispatchMouseEvent", { type: "mousePressed", x: from[0], y: from[1], button: "left", clickCount: 1 });
        for (let k = 1; k <= 8; k++) await on("Input.dispatchMouseEvent", { type: "mouseMoved", x: from[0] + ((to[0] - from[0]) * k) / 8, y: from[1] + ((to[1] - from[1]) * k) / 8, button: "left", buttons: 1 });
        await on("Input.dispatchMouseEvent", { type: "mouseReleased", x: to[0], y: to[1], button: "left", clickCount: 1 });
      },
      /** Click the middle of an element with the mouse (a real press and release there, not el.click()). */
      async mouse(element: string, what = element) {
        const at = await page.eval<[number, number] | null>(`(() => { const el = ${element}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        if (!at) throw new Error(`Nothing to click: ${what}`);
        for (const type of ["mousePressed", "mouseReleased"]) await on("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 });
      },
      /** A touch screen and nothing else, as an iPad is: touch events, no hover and a coarse pointer for media queries,
       *  and the browser's own name with iPadOS's platform (Macintosh with a touch screen, as iPad Safari says), so the
       *  page takes it for an iPad on any machine (the small-iPad fit only applies to one, src/lib/ipad-fit.ts; Chrome on
       *  a Mac already says Macintosh, on Linux it didn't). `system`: what it says it runs on instead, for a phone. */
      async touchOnly(system = "Macintosh; Intel Mac OS X 10_15_7") {
        await on("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
        const { userAgent } = await send("Browser.getVersion");
        await on("Emulation.setUserAgentOverride", { userAgent: String(userAgent).replace(/\([^)]*\)/, `(${system})`) });
        await on("Emulation.setEmulatedMedia", { features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }, { name: "pointer", value: "coarse" }, { name: "any-pointer", value: "coarse" }] });
      },
      /** A finger's tap on the middle of what an expression finds. It waits for the page's own fonts first (5 s at most):
       *  until they come the page is drawn in a stand-in, and it's laid out again when they do. Music's heading went from
       *  156 px to 113 that way, so a tap measured just before landed on the next song (2026-12-25 and 12-27, only on a
       *  busy machine). Then it waits one frame after scrolling so layout is painted, and sends touchStart and touchEnd together over DevTools so a busy test machine never stretches a tap past
       *  ContextMenuHost's 520 ms long-press timer on `[data-ctx]` elements. Chrome still fires pointer, mouse, and click
       *  events as before. Not Input.synthesizeTapGesture: Chrome 155 on Linux (Mira's) sends its touch events but never
       *  the click (2026-12-05). */
      async tap(element: string, what = element) {
        const at = await page.eval<[number, number] | null>(`(async () => { const el = ${element}; if (!el) return null; el.scrollIntoView({ block: "center" }); await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 5000))]); el.scrollIntoView({ block: "center" }); await new Promise((r) => requestAnimationFrame(r)); const b = el.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
        if (!at) throw new Error(`Nothing to tap: ${what}`);
        await Promise.all([
          on("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at[0], y: at[1] }] }),
          on("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }),
        ]);
      },
      /** A finger's tap at a point in the page (its own coordinates, as clientX and clientY), sent together so load
       *  never stretches the tap into a long press.
       *  (With the page zoomed, the small-iPad fit, Chrome takes the page's own coordinates but drops a touch past the
       *  window's edge in its points: a test of the fit taps a point that's in both.) */
      async tapAt(x: number, y: number) {
        await Promise.all([
          on("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }),
          on("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }),
        ]);
      },
      /** One finger across the viewport, in page coordinates. */
      async swipe(from: [number, number], to: [number, number]) {
        await on("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from[0], y: from[1] }] });
        for (const fraction of [0.25, 0.5, 0.75, 1]) {
          const [x, y] = from.map((v, i) => v + (to[i] - v) * fraction);
          await on("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
        }
        await on("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      },
      /** A finger held on the middle of what an expression finds for `ms`, then lifted (a long press, as on an iPad). */
      async longPress(element: string, ms = 700, what = element) {
        const at = await page.eval<[number, number] | null>(`(() => { const el = ${element}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        if (!at) throw new Error(`Nothing to press: ${what}`);
        await on("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: at[0], y: at[1] }] });
        await tick(ms);
        await on("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      },
      /** Move the mouse onto the middle of what an expression finds and leave it there (it's hovered, as with a real mouse). */
      async hover(element: string, what = element) {
        const at = await page.eval<[number, number] | null>(`(() => { const el = ${element}; if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        if (!at) throw new Error(`Nothing to hover: ${what}`);
        await on("Input.dispatchMouseEvent", { type: "mouseMoved", x: at[0], y: at[1] });
      },
      /** Press and release the mouse at a point in the viewport (what's there gets the click, as with a real mouse). */
      async clickAt(x: number, y: number) {
        for (const type of ["mousePressed", "mouseReleased"]) await on("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      },
      /** The names in the page's accessibility tree (what a screen reader would say), for checking words are exposed. */
      ax: async (): Promise<string[]> => ((await on("Accessibility.getFullAXTree")).nodes as { ignored?: boolean; name?: { value?: string } }[])
        .filter((n) => !n.ignored && n.name?.value).map((n) => String(n.name!.value)),
      /** A PNG of what the viewport shows now (screenshots for a hand-over; a test doesn't need one). */
      shot: async (): Promise<Buffer> => Buffer.from((await on("Page.captureScreenshot", { format: "png" })).data, "base64"),
      /** Bring the tab to the front (with several tabs open, only the one in front draws frames: settle() waits on one),
       *  and wait until it has the focus: on a busy machine that comes a moment later, and Chrome refuses a copy before
       *  it ("Document is not focused", about 1 in 100 on the suite machine, 2026-12-23). The browser's own answer is
       *  asked for: a test may have the page say otherwise, to play a window behind another. */
      front: async () => {
        await on("Page.bringToFront");
        await page.waitFor(`Document.prototype.hasFocus.call(document)`, "the tab in front, with the focus");
      },
      /** Let the page finish what it's doing: two animation frames (React commits within them). */
      settle: () => page.eval(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`),
      /** Close the tab, and with it every connection it had open. */
      async close() {
        listeners.delete(watch);
        await send("Target.closeTarget", { targetId }).catch(() => {});
      },
    };
    return page;
  }

  /** Shut Chrome down and wait for it to be gone, then delete its profile. Throws only if the profile can't be deleted. */
  async function close() {
    const gone = (ms: number) => Promise.race([exited, limit(ms)]);
    await Promise.race([send("Browser.close").catch(() => {}), limit(5000)]); // the polite way: it finishes its writes
    if (!(await gone(10_000))) {
      proc.kill("SIGTERM");
      if (!(await gone(5000))) { proc.kill("SIGKILL"); await gone(5000); }
    }
    ws.terminate();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  return { newPage, close, send, pid: proc.pid, downloads };
}
