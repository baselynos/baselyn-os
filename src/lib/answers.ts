// The last answer of each screen's own questions, kept in this page's memory: coming back to a screen shows it at once
// while the same question is asked again behind it, and a chat's messages can be asked for as the pointer gets to its row
// (lib/chat-ahead.ts) and be there at the press.
// - Memory only, never on disk, and never what's behind a lock or is a secret (NEVER). In demo mode nothing is kept.
// - A change made here takes the answers it may touch with it, the ones still on their way too (watchWrites: every write
//   this page sends, before it goes and when it's done): nothing the owner just deleted or changed is shown again.
// - All of it goes when demo mode or the Space switches, an area is switched on or off, or anything is locked; and when the
//   sign-in ends, however that's told: any request of this page refused (401 or 403), signing out here, or in another tab
//   of this browser signing out or signing in as somebody else (signedInAs). Then the whole page goes too (lib/signed-out.ts).
import { api, ApiError } from "./api.ts";
import { demoNet, isDemo, onDemoChange } from "./demo-mode.ts";
import { INSTANCE, ME, subscribeFeatures } from "./instance.ts";
import { backIn, leave } from "./signed-out.ts";

/** An answer this young is the answer: opening what was just asked for ahead of time asks nothing more. */
const FRESH_MS = 5_000;
const KEEP_MS = 30 * 60_000, KEEP_MAX = 80, CHATS_MAX = 12;
const NEVER = /^\/os\/api\/(finance|secrets|secret-asks|vault|people|keys|agent-keys)\b|password|token/;
const CHAT = /^\/os\/api\/(comms\/[^/]+\/sessions\/[^/]+\/messages|rooms\/[^/]+|messages\/people\/[^/]+)$/; // (whole transcripts: a few of them)
type Kept = { value: unknown; at: number; again?: boolean };
type Asked = { path: string; spoilt: boolean; aged: boolean; n: number }; // spoilt: changed under it; aged: only more came since
type Flight = Asked & { promise: Promise<unknown>; stop: AbortController; wanted: boolean; holders: number; again: boolean };
const kept = new Map<string, Kept>(), asks = new Set<Asked>(), flights = new Map<string, Flight>();
let count = 0; // every ask is numbered as it goes out…
const newest = new Map<string, number>(); // …and this is the newest one answered, for each question asked more than once at a time

const may = (path: string) => !isDemo() && !demoNet() && !NEVER.test(path);
function keep(path: string, value: unknown, again = false) {
  kept.delete(path); // (put last again: the oldest go first)
  kept.set(path, { value, at: Date.now(), again });
  const chats = CHAT.test(path) ? [...kept.keys()].filter((k) => CHAT.test(k)) : [];
  if (chats.length > CHATS_MAX) kept.delete(chats[0]);
  if (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value!);
}
const asking = (path: string): Asked => ({ path, spoilt: false, aged: false, n: ++count });
/** The server says this isn't there for whoever asks: not theirs, or gone. What a screen still shows of it goes too. */
export const refused = (e: unknown) => e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404);
// kept unless something changed it meanwhile (`spoilt`), or a later ask of the same question was answered first (`n`);
// refused, or gone: the last answer isn't one any more either
async function ask1<T>(mine: Asked & { again?: boolean }, init?: Parameters<typeof api>[1]): Promise<T> {
  asks.add(mine);
  const late = () => (newest.get(mine.path) ?? 0) > mine.n;
  try {
    const value = await api<T>(mine.path, init);
    if (!mine.spoilt && !late() && may(mine.path)) { newest.set(mine.path, mine.n); keep(mine.path, value, mine.again || mine.aged); }
    return value;
  } catch (e) {
    if (e instanceof ApiError && e.status >= 400 && e.status < 500 && !late()) { newest.set(mine.path, mine.n); kept.delete(mine.path); }
    throw e;
  } finally {
    asks.delete(mine);
    if (![...asks].some((a) => a.path === mine.path)) newest.delete(mine.path); // nothing left to come in late
  }
}

/** The last answer (a copy of its own), to show while it's asked for again; null when there's none. */
export function last<T>(path: string): T | null {
  const k = may(path) ? kept.get(path) : undefined;
  return k && Date.now() - k.at < KEEP_MS ? (structuredClone(k.value) as T) : null;
}
const fresh = (path: string) => may(path) && Date.now() - (kept.get(path)?.at ?? 0) < FRESH_MS;
const whole = (path: string) => fresh(path) && !kept.get(path)!.again;
/** Ask now, and keep the answer for the next time. */
export async function ask<T>(path: string): Promise<T> {
  if (!may(path)) return api<T>(path);
  return structuredClone(await ask1<T>(asking(path)));
}
/** For opening a screen: what was already asked for ahead of time (on its way still, or just in), else asked now. When
 *  more came to it after the screen joined, the screen heard that itself and asks again: what's on its way still shows. */
export function open<T>(path: string): Promise<T> {
  const f = flights.get(path);
  if (f && !f.spoilt && !f.aged) { f.wanted = true; return f.promise.then((v) => (f.spoilt || f.again ? ask<T>(path) : structuredClone(v) as T), () => ask<T>(path)); }
  return whole(path) ? Promise.resolve(last<T>(path)!) : ask<T>(path);
}
// Said with every ask ahead, so the server writes nothing for it (it may never be opened). When there was something it
// would have saved first (a room the OS was stopped in the middle of), it says "again": that answer only shows, and the
// open asks for itself.
const AHEAD = "x-bwos-ahead";
/** Ask ahead of time: one at a time for each question, nothing at all when the last answer is young, and nobody is told
 *  when it fails. `stop` lets go of it: it's dropped once nobody who asked still holds it, unless somebody opened it
 *  meanwhile (so a press on a row that was only pointed at takes the running ask over). */
export function ahead(path: string): { done: Promise<unknown>; stop: () => void } {
  const f = flights.get(path);
  if (!may(path) || fresh(path)) return { done: Promise.resolve(), stop: () => {} };
  const go = (): Flight => {
    const mine = Object.assign(asking(path), { wanted: false, holders: 0, again: false, stop: new AbortController() }) as Flight;
    mine.promise = ask1(mine, { signal: mine.stop.signal, headers: { [AHEAD]: "1" }, heard: (r) => { mine.again = r.headers.get(AHEAD) === "again"; } }).finally(() => { if (flights.get(path) === mine) flights.delete(path); });
    mine.promise.catch(() => {});
    flights.set(path, mine);
    return mine;
  };
  const it = f && !f.spoilt && !f.aged ? f : go();
  let held = true;
  it.holders++;
  return {
    done: it.promise.catch(() => {}),
    stop: () => {
      if (!held) return;
      held = false;
      if (!--it.holders && !it.wanted && flights.get(path) === it) { flights.delete(path); it.stop.abort(); }
    },
  };
}

type Which = (path: string) => boolean;
const spoil = (which: Which) => { for (const a of asks) if (which(a.path)) a.spoilt = true; };
/** These answers may be wrong now: not shown again. */
export function drop(which: Which) {
  spoil(which);
  for (const path of [...kept.keys()]) if (which(path)) kept.delete(path);
}
/** There's more to these now (an agent wrote on): still worth showing first, and always asked again. */
export function older(which: Which) {
  for (const a of asks) if (which(a.path)) a.aged = true;
  for (const [path, k] of kept) if (which(path)) k.at = Math.min(k.at, Date.now() - FRESH_MS);
}
export const forget = () => drop(() => true);
let place: string | null = null;
/** Which Space the page is in now (lib/store.tsx, before anything of it is drawn): another one starts with nothing kept. */
export function inSpace(space: string) { if (place !== null && place !== space) forget(); place = space; }

// Which answers a write may change. A message to one agent leaves the other chats' alone; anything that isn't a chat's
// own may show anywhere (a project's folder in the Library, a task on the calendar), so everything goes.
const TALK: [RegExp, (m: RegExpExecArray) => RegExp][] = [
  [/^\/os\/api\/comms\/([^/]+)\//, (m) => new RegExp(`^/os/api/(comms/${m[1].replace(/[^\w%-]/g, "\\$&")}/|comms/all$|channels|project)`)],
  [/^\/os\/api\/rooms\b/, () => /^\/os\/api\/(rooms|channels)\b/],
  [/^\/os\/api\/channels\b/, () => /^\/os\/api\/(channels|comms)\b/],
  [/^\/os\/api\/messages\b/, () => /^\/os\/api\/messages\b/],
];
/** Sent all day by themselves, and no answer hangs on them: where the owner is, a chat read. */
const QUIET = /^\/os\/api\/(notify\/(presence|read)|messages\/pulse|comms\/[^/]+\/sessions\/[^/]+\/mark)$/;
/** The answers a write to `path` takes with it. */
export function touched(path: string): Which {
  if (QUIET.test(path)) return () => false;
  for (const [re, hits] of TALK) { const m = re.exec(path); if (m) { const h = hits(m); return (k) => h.test(k); } }
  return () => true;
}
const NOT_YOURS = new Set([401, 403]);
/** On a refusal: nobody is signed in here any more (server/index.ts). Any other refusal is about that one thing. */
export const ENDED = "x-bwos-signed-out";
type Page = { fetch: typeof fetch; location: { href: string; origin: string }; XMLHttpRequest?: typeof XMLHttpRequest };
/** Every request this page sends goes past here (main.tsx, before anything is asked; demo mode's own are answered before
 *  it): a write takes the answers it may touch with it, and a refusal of any kind of request takes them all. When it's
 *  the sign-in that has ended, the page goes. */
export function watchWrites(w: Page = window) {
  const real = w.fetch.bind(w);
  const here = (url: string) => { try { const u = new URL(url, w.location.href); return u.origin === w.location.origin && u.pathname.startsWith("/os/") ? u.pathname : ""; } catch { return ""; } }; // (fetch says what's wrong with it)
  const heard = (status: number, ended: () => boolean) => { if (!NOT_YOURS.has(status)) return; forget(); if (ended()) leave(); };
  w.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : null, method = (init?.method ?? req?.method ?? "GET").toUpperCase();
    const path = here(req ? req.url : String(input));
    if (!path) return real(input, init);
    const reads = method === "GET" || method === "HEAD", hits = reads ? null : touched(path), done = () => { if (hits) drop(hits); };
    done();
    const answer = real(input, init);
    answer.then((r) => { done(); heard(r.status, () => r.headers.has(ENDED)); }, done);
    return answer;
  };
  // (an upload with a progress bar goes the older way)
  const Old = w.XMLHttpRequest?.prototype, open = Old?.open;
  if (Old && open) Old.open = function (this: XMLHttpRequest, ...a: any[]) {
    if (here(String(a[1]))) this.addEventListener("loadend", () => heard(this.status, () => this.getResponseHeader(ENDED) !== null));
    return (open as any).apply(this, a);
  };
}

/** Whose page this is, told to this browser's other tabs as it opens: one that was opened as somebody else, or on another
 *  OS at this address, forgets what it kept and leaves the screen. The sign-in page says "out" the same way (server/instance.ts loginHtml):
 *  signing out in any tab ends at that page. */
export function signedInAs(who: string, Line: typeof BroadcastChannel | undefined = globalThis.BroadcastChannel): () => void {
  if (!Line) return () => {};
  const line = new Line(SIGNED);
  line.onmessage = (e) => { if (e.data === who) return backIn(); forget(); leave(); };
  line.postMessage(who);
  return () => line.close();
}
export const SIGNED = "bwos-signed-in";
export const WHO = JSON.stringify([INSTANCE.product, INSTANCE.owner, ME.role, ME.name]);
/** Signing out here: the page goes with it, and nothing it kept is there if the browser brings the page back. */
export const signOutHere = (e: Pick<Event, "target">) => { if ((e.target as Element | null)?.closest?.('a[href^="/os/logout"]')) forget(); };

onDemoChange(forget);
subscribeFeatures(forget);
if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("click", signOutHere, { capture: true, passive: true });
  // (a page the browser kept whole and brings back: whose it is now is the server's to say)
  addEventListener("pageshow", (e) => { if (e.persisted) { forget(); leave(false, () => location.reload()); } });
}
