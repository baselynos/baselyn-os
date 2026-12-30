// When a tab holds the live channel open (lib/notify.tsx). A browser gives a plain address (HTTP/1.1, as a new owner's OS
// has at http://127.0.0.1) six connections for all its tabs together, and the channel keeps one for as long as it's open:
// with one in every tab, the sixth tab never loaded. There, the tab on screen always has its line and one tab behind it
// keeps one too, for the unread count on its title. The rest let theirs go until they're looked at; whatever moved
// meanwhile is read again when the line is back ("notify-hello"). Over HTTP/2 every tab shares one connection: no limit.
const SETTLE_MS = 3000; // a quick look at another tab and back changes nothing

/** Is this page's address one where a connection is scarce? */
export function scarce(w: Pick<Window, "performance" | "location"> = window): boolean {
  const how = (w.performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.nextHopProtocol;
  return how ? how.startsWith("http/1") : w.location.protocol === "http:";
}

/** Calls `open` and `close` as this tab may have the line; returns the way to stop. Never opens twice or closes twice. */
export function holdLine(open: () => void, close: () => void, few = scarce(), page: Document = document, locks: LockManager | undefined = navigator.locks): () => void {
  let on = false, timer: ReturnType<typeof setTimeout> | undefined, waiting: AbortController | undefined, release: (() => void) | undefined;
  const set = (want: boolean) => { if (want !== on) { on = want; if (want) open(); else close(); } };
  const leave = () => { clearTimeout(timer); waiting?.abort(); release?.(); waiting = release = undefined; };
  const look = () => {
    if (!few || page.visibilityState === "visible") { set(true); return leave(); }
    if (waiting || release) return;
    clearTimeout(timer);
    timer = setTimeout(() => set(false), SETTLE_MS);
    if (!locks) return; // (a plain address that isn't this computer's: no tab behind keeps one)
    const mine = waiting = new AbortController();
    locks.request("bwos-live-line", { signal: mine.signal }, () => new Promise<void>((done) => {
      if (mine.signal.aborted) return done();
      waiting = undefined; release = done; clearTimeout(timer); set(true);
    })).catch(() => {}); // (let go of before its turn came)
  };
  look();
  page.addEventListener("visibilitychange", look);
  return () => { page.removeEventListener("visibilitychange", look); leave(); set(false); };
}
