// What this page knows of each step picture (src/views/chat-steps.tsx): what the route says it is now (kept, copy, gone,
// big, hidden) with its width, height and size, and, for one that's drawn, its bytes. The page follows the screen:
//   • A picture is asked about, and its bytes fetched, only while something drawing it is near the screen (`watch`, then
//     `near(true)`), through a small queue (QUEUE at a time), however often its tile or its step is drawn again (a reply's
//     rows are drawn anew when a streamed run folds into one line). The route marks them no-store, so the browser wouldn't
//     keep them.
//   • A picture's size changes what's near: twelve just-opened steps are twelve small boxes, all near the screen, until
//     each says its size and pushes the next ones away. So no bytes are fetched while a picture near the screen still
//     hasn't said what it is, nor until the screen has been drawn with the last answer (`afterLayout`) and has said
//     again what's near. Before 2026-12-10 the bytes followed each answer at once, and a slow screen fetched all twelve.
//   • The bytes held stay under the page's budget (BUDGET, reserved from the size the route gave before a fetch): when a
//     picture near the screen needs room, the ones nothing near the screen draws are let go, oldest first, their address
//     revoked exactly once; one near the screen (shown, or being decoded) is never let go under it, and a picture that
//     can't get room waits for it. Back near the screen, a let-go picture is fetched again.
//   • A check or a fetch that failed for a moment is asked again (RETRY_MS) while something near the screen still draws it:
//     one sequence per picture, however many tiles draw it; none once nobody is looking; and, the sequence spent, "can't be
//     shown" until it's near the screen again. A fetch the route refuses with a state (gone between the check and the
//     fetch) settles on that state.
//   • An answer is kept only by the entry that asked it: one that comes after the picture was let go and asked again is
//     dropped. What's known of pictures nobody draws is bounded (ENTRIES).
import { useSyncExternalStore } from "react";

export type PictureState = "loading" | "kept" | "copy" | "gone" | "big" | "hidden";
export type Picture = { state: PictureState; width?: number; height?: number; src?: string };

type Deps = {
  fetch: typeof fetch;
  createURL: (b: Blob) => string;
  revokeURL: (u: string) => void;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: any) => void;
  /** Runs `fn` once the page has been drawn again and has said what's near the screen now (none given: at once). */
  afterLayout?: (fn: () => void) => void;
};
type Opts = { budget?: number; queue?: number; entries?: number };
export type Watch = { near: (on: boolean) => void; release: () => void };

const BUDGET = 64 * 1024 * 1024, QUEUE = 3, ENTRIES = 500, RETRY_MS = [1500, 4000, 10_000];
// a picture whose size the route didn't give is budgeted as this much until its bytes say
const UNSIZED = 2 * 1024 * 1024;
const STATES = new Set(["kept", "copy", "gone", "big", "hidden"]);
const NOT_SHOWN = new Set(["gone", "big", "hidden"]);

type Entry = {
  url: string; check: string;
  users: number; near: number; nearBytes: number;
  state: PictureState; width?: number; height?: number; bytes?: number;
  src?: string; size: number; heldAt: number;
  busy: "check" | "load" | null; timer: unknown; attempt: number;
};

export function createPictureStore(deps: Deps, opts: Opts = {}) {
  const budget = opts.budget ?? BUDGET, queue = opts.queue ?? QUEUE, cap = opts.entries ?? ENTRIES;
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let version = 0, running = 0, order = 0, pumping = false, again = false, settling = 0;
  const changed = () => { version++; for (const l of listeners) l(); };

  const drawable = (e: Entry) => e.state === "kept" || e.state === "copy";
  const held = () => { let n = 0; for (const e of entries.values()) n += (e.src ? e.size : 0) + (e.busy === "load" ? e.bytes ?? UNSIZED : 0); return n; };
  const letGo = (e: Entry) => { if (e.src) { deps.revokeURL(e.src); e.src = undefined; e.size = 0; } };
  const stopTimer = (e: Entry) => { if (e.timer !== null) { deps.clearTimeout(e.timer); e.timer = null; } };
  const forget = (e: Entry) => { stopTimer(e); letGo(e); entries.delete(e.url); };
  // an answer changes its tile's box, so what's near: the bytes wait for the screen to be drawn with it
  const settle = () => {
    if (!deps.afterLayout) return;
    settling++;
    deps.afterLayout(() => { settling--; pump(); });
  };
  // a picture near the screen that's being asked about, or is next to be (one waiting out a failed check doesn't count)
  const unknownNear = () => { for (const e of entries.values()) if (e.near > 0 && e.state === "loading" && e.timer === null) return true; return false; };

  // the entries nobody draws, oldest first, past the bound
  function bound() {
    if (entries.size <= cap) return;
    for (const e of [...entries.values()]) {
      if (entries.size <= cap) break;
      if (e.users === 0) forget(e);
    }
  }

  // a moment's failure: asked again while it's near the screen, then "can't be shown"
  function retry(e: Entry) {
    if (entries.get(e.url) !== e) return;
    if (e.attempt >= RETRY_MS.length) { e.state = "hidden"; letGo(e); return; }
    if (e.near === 0) return; // (asked afresh when it's near again)
    e.timer = deps.setTimeout(() => { e.timer = null; pump(); }, RETRY_MS[e.attempt++]);
  }
  const stateOf = (j: unknown): PictureState | null => {
    const s = (j as { state?: unknown } | null)?.state;
    return typeof s === "string" && STATES.has(s) ? (s as PictureState) : null;
  };

  function ask(e: Entry) {
    e.busy = "check"; running++;
    deps.fetch(e.check, { cache: "no-store" }).then(async (r) => {
      const j = await r.json().catch(() => null) as { width?: unknown; height?: unknown; bytes?: unknown } | null;
      const state = stateOf(j);
      if (entries.get(e.url) !== e) return; // let go meanwhile: not this entry's answer any more
      e.busy = null;
      if (!state) return retry(e);
      e.state = state;
      e.attempt = 0;
      if (j && typeof j.width === "number" && typeof j.height === "number" && j.width > 0 && j.height > 0) { e.width = j.width; e.height = j.height; }
      if (j && typeof j.bytes === "number" && Number.isFinite(j.bytes) && j.bytes >= 0) e.bytes = j.bytes;
      if (!drawable(e)) letGo(e);
      settle();
    }, () => { if (entries.get(e.url) === e) { e.busy = null; retry(e); } })
      .finally(() => { running--; changed(); pump(); });
  }

  function load(e: Entry) {
    e.busy = "load"; running++;
    deps.fetch(e.url, { cache: "no-store" }).then(async (r) => {
      if (!r.ok) {
        const state = stateOf(await r.json().catch(() => null));
        if (entries.get(e.url) !== e) return;
        e.busy = null;
        // refused with a state (gone between the check and the fetch, or changed since): that's what it is now
        if ((r.status === 404 || r.status === 403) && state && NOT_SHOWN.has(state)) { e.state = state; e.attempt = 0; return; }
        if (r.status === 404) { e.state = "gone"; return; }
        if (r.status === 403) { e.state = "hidden"; return; }
        return retry(e);
      }
      const b = await r.blob();
      if (entries.get(e.url) !== e) return;
      e.busy = null;
      if (!drawable(e)) return;
      e.src = deps.createURL(b);
      e.size = b.size;
      e.heldAt = ++order;
      e.attempt = 0;
    }, () => { if (entries.get(e.url) === e) { e.busy = null; retry(e); } })
      .finally(() => { running--; changed(); pump(); });
  }

  // room for `need` more bytes: the pictures nothing near the screen draws are let go, oldest first, only when that's enough
  function room(need: number): boolean {
    const now = held();
    if (now + need <= budget || now === 0) return true;
    const spare = [...entries.values()].filter((e) => e.src && e.nearBytes === 0).sort((a, b) => a.heldAt - b.heldAt);
    let free = 0;
    for (const e of spare) free += e.size;
    if (now - free + need > budget) return false;
    let left = now;
    for (const e of spare) { if (left + need <= budget) break; left -= e.size; letGo(e); }
    return true;
  }

  // start what's wanted, up to the queue's size: checks for pictures near the screen not yet known, then, once every one
  // near the screen is known and the screen has been drawn with them, the bytes of the ones near the screen a tile draws
  function pump() {
    if (pumping) { again = true; return; }
    pumping = true;
    try {
      do {
        again = false;
        const hold = settling > 0 || unknownNear();
        for (const e of entries.values()) {
          if (running >= queue) break;
          if (e.near === 0 || e.busy || e.timer !== null) continue;
          if (e.state === "loading") ask(e);
          else if (!hold && drawable(e) && e.nearBytes > 0 && !e.src && room(e.bytes ?? UNSIZED)) load(e);
        }
      } while (again && running < queue);
    } finally { pumping = false; }
  }

  function entry(url: string, check: string): Entry {
    let e = entries.get(url);
    if (!e) {
      e = { url, check, users: 0, near: 0, nearBytes: 0, state: "loading", size: 0, heldAt: 0, busy: null, timer: null, attempt: 0 };
      entries.set(url, e);
      bound();
    }
    return e;
  }

  return {
    /** Something draws this picture (`bytes`: a tile, which draws its bytes; else only what it is, for a strip's count).
     *  Nothing's asked until it says it's near the screen. */
    watch(url: string, check: string, bytes: boolean): Watch {
      let e: Entry | null = null, isNear = false, done = false;
      const current = () => {
        // (an entry let go while nobody drew it is made afresh)
        if (!e || entries.get(url) !== e) { e = entry(url, check); }
        return e;
      };
      current().users++;
      const set = (on: boolean) => {
        if (done || on === isNear) return;
        const x = current();
        isNear = on;
        if (on) {
          x.near++; if (bytes) x.nearBytes++;
          if (x.near === 1 && x.state === "hidden" && x.attempt >= RETRY_MS.length) { x.state = "loading"; x.attempt = 0; } // spent: afresh
          if (x.near === 1 && x.timer === null && x.state === "loading" && !x.busy) x.attempt = 0;
        } else {
          x.near--; if (bytes) x.nearBytes--;
          if (x.near === 0) stopTimer(x); // nobody's looking: nothing asked again
        }
        changed();
        pump();
      };
      return {
        near: set,
        release() {
          if (done) return;
          set(false);
          done = true;
          if (e && entries.get(url) === e) e.users--;
          bound();
          pump();
        },
      };
    },
    /** What a picture is now ("loading" until the route answers; "hidden" for one with no address). */
    picture(url: string | null): Picture {
      if (!url) return { state: "hidden" };
      const e = entries.get(url);
      if (!e) return { state: "loading" };
      return { state: e.state, ...(e.width ? { width: e.width, height: e.height } : {}), ...(e.src ? { src: e.src } : {}) };
    },
    size: () => entries.size,
    version: () => version,
    subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}
export type PictureStore = ReturnType<typeof createPictureStore>;

// ── the page's own ──
let page: PictureStore | null = null;
/** The page's one store (made on first use, in a browser). */
export function pictures(): PictureStore {
  page ??= createPictureStore({
    fetch: (...a) => fetch(...a),
    createURL: (b) => URL.createObjectURL(b),
    revokeURL: (u) => URL.revokeObjectURL(u),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    // two frames: the first draws the page with the answer (a chat at its end moves to stay there), and what's near is
    // said again before the second. A page that isn't being drawn (a tab in the background) gets no frames, so two
    // seconds is the longest it waits. The browser can hand over what's near later than that on a busy machine, so
    // whatever it has already worked out is read first (2026-12-24: pictures far off the screen were fetched).
    afterLayout: (fn) => {
      let done = false;
      const go = () => { if (done) return; done = true; clearTimeout(late); readNear(); fn(); };
      const late = setTimeout(go, 2000);
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(go, 0)));
    },
  });
  return page;
}
const noop = () => () => {};
/** Re-draws whenever any picture's state changes; read pictures with `pictures().picture()`. */
export const usePictures = () => useSyncExternalStore(typeof window === "undefined" ? noop : (l) => pictures().subscribe(l), () => (typeof window === "undefined" ? 0 : pictures().version()));

// one watcher of the screen per scrolling area (a chat's thread scrolls inside the page, and what its scroller clips is
// never on screen whatever the margin, so the area itself is what's watched): near is within NEAR of what it shows
const NEAR = "800px";
const watchers = new Map<Element | null, IntersectionObserver>();
const seen = new Map<Element, (on: boolean) => void>();
const tell = (list: IntersectionObserverEntry[]) => { for (const x of list) seen.get(x.target)?.(x.isIntersecting); };
/** What the browser has worked out about what's near but hasn't said yet, said now. */
function readNear() { for (const io of watchers.values()) tell(io.takeRecords()); }
function scroller(el: Element): Element | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p);
    if (/(auto|scroll|overlay)/.test(`${o.overflowY} ${o.overflowX}`)) return p;
  }
  return null;
}
/** Says when an element comes near the screen and goes away from it (at once, then on every change); returns the undo. */
export function nearScreen(el: Element, on: (near: boolean) => void): () => void {
  if (typeof IntersectionObserver === "undefined") { on(true); return () => {}; }
  const root = scroller(el);
  let io = watchers.get(root);
  if (!io) {
    io = new IntersectionObserver(tell, { root, rootMargin: NEAR });
    watchers.set(root, io);
  }
  seen.set(el, on);
  io.observe(el);
  const was = io;
  return () => {
    if (seen.get(el) === on) seen.delete(el);
    was.unobserve(el);
    if (!root || root.isConnected) return;
    // (a scrolling area that's gone takes its watcher with it)
    let left = false;
    for (const t of seen.keys()) if (t.isConnected && scroller(t) === root) { left = true; break; }
    if (!left) { was.disconnect(); watchers.delete(root); }
  };
}
