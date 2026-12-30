// Pictures and video in a chat open in the OS's one viewer (src/components/MediaViewer.tsx), never in a new browser tab
// (the phone app does the same). Every chat surface (a Crew chat, a room, a
// channel, Messages) marks what can be viewed with `viewable(...)` and puts `data-media-scope` on its list of messages;
// a tap on one opens the viewer on it, and left / right go through every picture and video in that chat, in the order
// they're on screen. A tile stays a real link where it was one (a middle click or ⌘-click still opens a tab of its own);
// a plain click opens the viewer.
import { createRoot, type Root } from "react-dom/client";
import { useLayoutEffect, useState, type MouseEvent } from "react";
import { MediaViewer, type MediaItem } from "../components/MediaViewer";

const SCOPE = "[data-media-scope]";
const ITEM = "[data-view-src]";

/** The attributes that make an element one of its chat's viewable pictures (or videos). */
export function viewable(src: string, name: string, kind: "image" | "video" = "image") {
  return { "data-view-src": src, "data-view-name": name, "data-view-kind": kind } as const;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
function Viewer({ items, start, done, follow }: { items: MediaItem[]; start: number; done: () => void; follow?: Element }) {
  const [current, setCurrent] = useState(items[start]);
  const [list, setList] = useState(items);
  // Messages can withdraw one picture while another is open. Forget the
  // revoked URL in either direction and keep the current picture if possible.
  useLayoutEffect(() => {
    if (!follow) return;
    const sync = () => {
      const live = new Set([...follow.querySelectorAll<HTMLElement>(ITEM)].map(el => el.dataset.viewSrc));
      if (!follow.isConnected || !live.has(current.src)) return done();
      const kept = list.filter(item => live.has(item.src));
      if (kept.length !== list.length) setList(kept);
    };
    const changes = new MutationObserver(sync);
    changes.observe(document.body, { subtree: true, childList: true });
    sync();
    return () => changes.disconnect();
  }, [follow, current, list, done]);
  return <MediaViewer items={list} index={list.indexOf(current)} onIndex={i => setCurrent(list[i])} onClose={done} />;
}

/** Opens the viewer on `el` with every viewable item of its chat. */
export function openChatMedia(el: Element, follow = false) {
  const scope = el.closest(SCOPE) ?? el.parentElement ?? document.body;
  const all = [...scope.querySelectorAll<HTMLElement>(ITEM)];
  const own = el.matches(ITEM) ? el as HTMLElement : el.querySelector<HTMLElement>(ITEM);
  const list = own && !all.includes(own) ? [own] : all;
  const items: MediaItem[] = list.map((x) => ({ kind: x.dataset.viewKind === "video" ? "video" : "image", src: x.dataset.viewSrc!, name: x.dataset.viewName || "Picture" }));
  const start = Math.max(0, own ? list.indexOf(own) : 0);
  if (!items.length) return;
  if (!host) { host = document.createElement("div"); host.className = "chat-media-host"; document.body.appendChild(host); root = createRoot(host); }
  const done = () => root?.render(null);
  root!.render(<Viewer key={Date.now()} items={items} start={start} done={done} follow={follow ? scope : undefined} />);
}

/** A link's click: a plain click opens the viewer; a modified one (new tab, download) is the browser's. */
export function onViewClick(e: MouseEvent<HTMLElement>, follow = false) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  openChatMedia(e.currentTarget, follow);
}
