// The shelf as the screen reads it: one list for the page and its side panel, read again when the page comes back and
// every so often while it shows (a new version comes from an agent, not from here).
import { useEffect, useSyncExternalStore } from "react";
import { api } from "../lib/api";
import { onDemoChange } from "../lib/demo-mode";
import { plainError } from "../lib/plain-error";
import type { Item } from "./model";

export const B = "/os/api/artifacts", at = (id: string, more = "") => `${B}/${encodeURIComponent(id)}${more}`;
export type Shown = Item & { /** who made it, by name */ maker?: string };
type State = { items: Shown[] | null; err: string | null };
let state: State = { items: null, err: null }, turn = 0;
const subs = new Set<() => void>();
const set = (s: State) => { state = s; subs.forEach((f) => f()); };
export const put = (items: Shown[]) => { turn++; set({ items, err: null }); };
export async function load() {
  const mine = ++turn;
  try { const r = await api<{ items: Shown[] }>(B); if (mine === turn) set({ items: r.items, err: null }); }
  catch (e) { if (mine === turn) set({ items: state.items, err: plainError(e, "Your artifacts couldn’t be opened just now.") }); }
}
/** Which one is open on this screen: kept while the OS shows another view, and marked in the side list. */
export type Open = { id: string; v?: number } | null;
let opened: Open = null;
const openSubs = new Set<() => void>();
export const setOpen = (x: Open) => { opened = x; openSubs.forEach((f) => f()); };
export const useOpen = (): Open => useSyncExternalStore((f) => { openSubs.add(f); return () => openSubs.delete(f); }, () => opened);
let watching = 0, timer: ReturnType<typeof setInterval> | undefined;
const back = () => { if (document.visibilityState === "visible") void load(); };
let offDemo: unknown;
export function useShelf(): State {
  useEffect(() => {
    if (!watching++) {
      void load();
      timer = setInterval(back, 20_000);
      document.addEventListener("visibilitychange", back);
      offDemo = onDemoChange(() => setTimeout(() => { set({ items: null, err: null }); void load(); }));
    }
    return () => {
      if (--watching) return;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      if (typeof offDemo === "function") offDemo();
    };
  }, []);
  return useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);
}
