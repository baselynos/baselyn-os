import { useLayoutEffect, type RefObject } from "react";
import { post } from "./api";
import type { Thread } from "./messages";

const overlays = 'dialog[open], [aria-modal="true"], .popover-scrim, .lightbox, .ctx-menu, .ctx-scrim';

export function useBrowserMessagesRead(scroller: RefObject<HTMLDivElement | null>, thread: Thread | null,
  unobscured: boolean, path: string, refresh: () => void) {
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!unobscured || !thread || !el) return;
    const unread = new Set(thread.items.filter(row =>
      !row.removed && row.dir === "in" && row.seq > thread.read && !row.mine?.readAt).map(row => row.id));
    if (!unread.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined, waiting = "", posting = false, here = true;
    const sample = () => {
      if (!document.hasFocus() || document.visibilityState !== "visible" || document.querySelector(overlays)) return [];
      const viewport = el.getBoundingClientRect();
      const top = Math.max(0, viewport.top), bottom = Math.min(window.innerHeight, viewport.bottom);
      const ids: string[] = [];
      for (const row of el.querySelectorAll<HTMLElement>("[data-message-row]")) {
        const id = row.dataset.messageRow!;
        if (!unread.has(id)) continue;
        const rect = row.getBoundingClientRect();
        const visible = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
        if (visible > 0 && visible >= Math.min(rect.height, (bottom - top) / 2)) ids.push(id);
      }
      return ids.slice(0, 100);
    };
    const update = () => {
      if (posting || !here) return;
      const ids = sample(), next = ids.join(" ");
      if (next === waiting) return;
      clearTimeout(timer);
      waiting = next;
      if (!ids.length) return;
      timer = setTimeout(() => {
        if (sample().join(" ") !== waiting) { update(); return; }
        posting = true;
        void post(path, { ids }).then(() => { if (here) refresh(); }, () => {
          posting = false;
          waiting = "";
        });
      }, 350);
    };
    const resize = new ResizeObserver(update);
    resize.observe(el);
    if (el.firstElementChild) resize.observe(el.firstElementChild);
    const overlay = new MutationObserver(update);
    overlay.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open", "aria-modal"] });
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    update();
    return () => {
      here = false;
      clearTimeout(timer);
      resize.disconnect(); overlay.disconnect();
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [scroller, thread, unobscured, path, refresh]);
}
