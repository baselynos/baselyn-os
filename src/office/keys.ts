// Keyboard reach for every Office toolbar (the header's buttons, the PDF tools, the document's formatting bar, the
// spreadsheet's, the slide editor's): Tab lands in the toolbar, ← → (Home, End) move along it, Escape goes back to the
// page, slide or grid. Put `onKeyDown={toolbarKeys}` (or `toolbarKeysTo(focusSurface)`) on the element with role="toolbar".
import type { KeyboardEvent } from "react";

const REACH = "button:not(:disabled), select:not(:disabled), input:not(:disabled):not([type=hidden]), a[href], [tabindex]:not([tabindex='-1'])";
const TYPING = "input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=color]), textarea, select, [contenteditable='true']";

export function toolbarKeys(e: KeyboardEvent<HTMLElement>, surface?: () => void) {
  if (e.defaultPrevented) return; // a Seg or a menu inside handled it
  const t = e.target as HTMLElement;
  if (e.key === "Escape") {
    if (!surface) return;
    e.preventDefault();
    e.stopPropagation();
    surface();
    return;
  }
  if (e.altKey || e.metaKey || e.ctrlKey || t.matches(TYPING)) return; // the arrows belong to a field while you type in it
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>(REACH)].filter((el) => el.getClientRects().length > 0);
  if (!all.length) return;
  const at = all.findIndex((el) => el === t || el.contains(t));
  e.preventDefault();
  const next = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : (at + (e.key === "ArrowLeft" ? -1 : 1) + all.length) % all.length;
  all[next].focus();
  all[next].scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

/** The same, with Escape handing the keys back to the editor's surface. */
export const toolbarKeysTo = (surface: () => void) => (e: KeyboardEvent<HTMLElement>) => toolbarKeys(e, surface);
