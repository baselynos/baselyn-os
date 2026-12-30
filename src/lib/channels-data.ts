// Channels in the browser (src/views/channels.tsx; engine: server/channels.ts): the one list of sections and channels
// every part of the view shares, and "File in channel…" for a Crew chat's row menu (src/views/crew-chats.tsx).
import { useSyncExternalStore } from "react";
import { api, post } from "./api";
import { isDemo, onDemoChange } from "./demo-mode";
import { has, VIEW_ONLY } from "./instance";
import { toast, useStore } from "./store";
import { openMenuAt, openMenuFrom, type MenuItem } from "../components/ContextMenu";
import type { ChannelRow, Overview } from "./channels";

// ── the list every part of the view shares ───────────────
// Asked again when the server says a channel moved (`channels-live`), when a Crew chat's mark moved and a channel has
// linked chats (`crew-chats-live`), when the live stream reconnects, and when the tab comes back to the front.
type Snap = { data: Overview | null; error: string | null };
let snap: Snap = { data: null, error: null }, wired = false, timer: ReturnType<typeof setTimeout> | undefined, gen = 0;
const subs = new Set<() => void>();
const off = () => !has("channels") || VIEW_ONLY;
export function reloadChannels(wait = 200) {
  if (off()) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    // an answer counts only while it's still the newest ask AND the page is in the mode it was asked in (a live list
    // that lands after demo mode came on is dropped, never drawn)
    const n = ++gen, demo = isDemo();
    const mine = () => n === gen && demo === isDemo();
    api<Overview>("/os/api/channels").then((data) => { if (mine()) snap = { data, error: null }; }, (e) => { if (mine()) snap = { data: snap.data, error: String(e?.message ?? e) }; })
      .then(() => { if (mine()) subs.forEach((f) => f()); });
  }, wait);
}
function wire() {
  if (wired) return;
  wired = true;
  addEventListener("channels-live", () => reloadChannels());
  addEventListener("crew-chats-live", () => { if (snap.data?.channels.some((c) => c.threads > 0)) reloadChannels(700); });
  addEventListener("notify-hello", () => reloadChannels());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reloadChannels(); });
  // never one mode's channels in the other: every ask still out is dropped the moment the mode changes (gen moves on
  // here, not when the next ask starts), the list is emptied, and it's asked again in the new mode
  onDemoChange(() => { gen++; clearTimeout(timer); snap = { data: null, error: null }; subs.forEach((f) => f()); reloadChannels(0); });
  reloadChannels(0);
}
export function useChannels(): Snap {
  return useSyncExternalStore((f) => { if (!off()) wire(); subs.add(f); return () => { subs.delete(f); }; }, () => snap);
}

export const sorted = <T extends { order: number; name: string }>(list: T[]) => [...list].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

/** For a Crew chat's row menu: "File in channel…" (the channels to pick from, the one it's in ticked), or null. */
export function useChannelFiling(chat: { profile: string; session: string; title: string | null }) {
  const { d } = useStore();
  const { data } = useChannels();
  if (off() || isDemo() || !data) return null;
  const live = data.channels.filter((c) => !c.archived); // as the server lists them: section by section
  if (!live.length) return null;
  const inId = data.filed[`${chat.profile}:${chat.session}`];
  const file = async (c: ChannelRow) => {
    try {
      const r = await post<{ moved: boolean; already: boolean }>(`/os/api/channels/${c.id}/file`, { profile: chat.profile, session: chat.session, title: chat.title ?? undefined });
      reloadChannels(0);
      toast(d, r.already ? `Already in #${c.name}.` : r.moved ? `Moved to #${c.name}.` : `Filed in #${c.name}.`);
    } catch (e: any) { toast(d, typeof e?.message === "string" && e.message ? e.message : "Couldn't file that chat. Try again in a moment.", true); }
  };
  return (from: HTMLElement | null | undefined): MenuItem => ({
    label: "File in channel…", onClick: () => {
      const items: MenuItem[] = live.map((c) => ({ label: `# ${c.name}`, on: c.id === inId, onClick: () => { if (c.id !== inId) void file(c); } }));
      if (from?.isConnected) openMenuFrom(from, items, "File in channel");
      else openMenuAt(40, 42, items, "File in channel");
    },
  });
}
