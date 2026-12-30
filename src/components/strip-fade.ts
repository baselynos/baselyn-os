import { useLayoutEffect } from "react";

/** A tab strip that slides sideways says so: a fade on each side where more tabs are (`data-fade` on the strip, styles.css
 * `.ptabs[data-fade]`), so a tab cut at the edge reads as "more this way", never as a word sliced in half. A strip whose
 * tabs all fit has no fade. Pass the strip itself (a callback ref's state), so a strip that comes back is followed too. */
export function useStripFade(el: HTMLElement | null) {
  useLayoutEffect(() => {
    if (!el) return;
    const read = () => {
      const more = el.scrollWidth - el.clientWidth, start = more > 1 && el.scrollLeft > 1, end = more > 1 && el.scrollLeft < more - 1;
      const v = start && end ? "both" : start ? "start" : end ? "end" : "";
      if (v) el.dataset.fade = v;
      else delete el.dataset.fade;
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = new ResizeObserver(read); // the strip's width, and a tab's (a count changing its label)
    ro.observe(el);
    for (const k of el.children) ro.observe(k);
    // a tab added or taken away (Settings → Features turning an area on or off): what's past the edge changes while
    // the strip and the tabs it had keep their sizes, so read again, and follow a new tab's size too
    const mo = new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n instanceof Element) ro.observe(n);
      read();
    });
    mo.observe(el, { childList: true });
    return () => { el.removeEventListener("scroll", read); ro.disconnect(); mo.disconnect(); };
  }, [el]);
}
