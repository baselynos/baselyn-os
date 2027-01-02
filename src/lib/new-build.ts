// Is this window still on the screens from before an update? A window left open goes on working through one (the server
// keeps the old files a week, server/ui-files.ts), and nothing in it said so: an open window just looked like an old OS
// (2027-01-01). So it looks at the page the server gives out now and compares the files that page names with its own: when
// the live line comes back (a restart), when the window is looked at again, and every few minutes while it's on screen.
// Only the screens count: an update that changed the server alone asks nobody to refresh. Put back to the old version, it
// stops asking. The title bar and the family screen show a button (shell/RefreshButton.tsx); nothing reloads by itself.
import { useSyncExternalStore } from "react";

const PIECE = /\b(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g;
/** What a page named in its HTML, against the files this window started with: a page with none of its own is another page
 *  (the sign-in, a proxy's "back soon"), and a window with none is a development one. */
export function compare(mine: readonly string[], html: string): "new" | "same" | "else" {
  const now = new Set([...html.matchAll(PIECE)].map((m) => m[1]));
  if (!mine.length) return "same";
  if (![...now].some((f) => f.endsWith(".js"))) return "else";
  return mine.every((f) => now.has(f)) ? "same" : "new";
}
// (read as the program starts, before a screen adds a stylesheet of its own)
const MINE = typeof document === "undefined" ? [] : [...document.querySelectorAll<HTMLElement>('script[type="module"][src^="/assets/"], link[rel~="stylesheet"][href^="/assets/"]')]
  .map((e) => e.getAttribute("src") ?? e.getAttribute("href")!);

/** What the server gives out now: newer screens, the same ones, some other page, or no answer at all. */
export async function servedNow(): Promise<"new" | "same" | "else" | "away"> {
  try {
    const page = await fetch("/", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    return page.ok ? compare(MINE, await page.text()) : "away";
  } catch { return "away"; }
}

const EVERY_MS = 5 * 60_000, SOON_MS = 30_000;
let old = false, askedAt = 0, stop: (() => void) | null = null;
const watchers = new Set<() => void>();
/** Look again, and say whether there are newer screens (an answer that isn't the OS's own page changes nothing). */
export async function lookAgain() {
  askedAt = Date.now();
  const is = await servedNow();
  if ((is === "new" || is === "same") && old !== (is === "new")) { old = is === "new"; for (const f of watchers) f(); }
  return is;
}
function watch() {
  const back = (e: Event) => { if ((e as CustomEvent<{ reconnect?: boolean }>).detail?.reconnect) void lookAgain(); };
  const seen = () => { if (!document.hidden && Date.now() - askedAt > SOON_MS) void lookAgain(); };
  const t = setInterval(() => { if (!document.hidden) void lookAgain(); }, EVERY_MS);
  addEventListener("notify-hello", back); addEventListener("focus", seen); document.addEventListener("visibilitychange", seen);
  askedAt = Date.now(); // (the page that just loaded is the newest)
  return () => { clearInterval(t); removeEventListener("notify-hello", back); removeEventListener("focus", seen); document.removeEventListener("visibilitychange", seen); };
}
function subscribe(f: () => void) {
  watchers.add(f);
  if (MINE.length) stop ??= watch();
  return () => { watchers.delete(f); if (!watchers.size) { stop?.(); stop = null; } };
}
/** True while the server has newer screens than this window. */
export const useNewBuild = () => useSyncExternalStore(subscribe, () => old);
