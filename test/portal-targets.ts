import type { Page } from "./cdp.ts";

/** Measure the centered hit area as well as the track. A 43px target could pass two point checks alone. */
export const smallTargets = (page: Page, sel: string) => page.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})]
  .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
  .filter(el => {
    if (!el.matches(".switch")) return el.getBoundingClientRect().height < 44;
    el.scrollIntoView({ block: "center", behavior: "instant" });
    const label = el.closest("label.pp-onlink");
    if (label?.control !== el || label.getBoundingClientRect().height < 44) return true;
    const r = el.getBoundingClientRect(), hit = getComputedStyle(el, "::before");
    const height = hit.content === "none" || hit.pointerEvents === "none" ? 0 : parseFloat(hit.height);
    if (r.height < 20 || Math.max(r.height, height || 0) < 44) return true;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    return [-21.5, 21.5].some(dy => !el.contains(document.elementFromPoint(x, y + dy)));
  }).map(el => el.textContent.trim() || el.getAttribute("aria-label") || el.tagName)`);
