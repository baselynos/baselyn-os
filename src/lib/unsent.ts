// What's typed somewhere on the page and would go with a reload: a box somebody typed in, still there and not empty. Only a
// box known to hold plain words is ever read out to be copied: one that says so with `data-draft`, naming where its own
// draft is saved in this browser ("bwos." keys: lib/drafts.ts), or nothing when it isn't. Any other box (a password, a
// secret's, a locked note's, a form nobody marked) is only counted, never read out: the notice says it's left behind.
import { holdsSecretLine } from "./secret-line.ts";
import { keyIn } from "./secret-shape.ts";

const typed = new Set<HTMLElement>();
const NOT_WORDS = new Set(["search", "checkbox", "radio", "range", "color", "file", "button", "submit"]); // (nothing is lost with these)
type Box = HTMLElement & { value?: string; type?: string };

export function noteTyping(e: Pick<Event, "target">) {
  const el = e.target as Box | null;
  if (!el || el.dataset === undefined) return;
  for (const was of typed) if (!was.isConnected) typed.delete(was);
  if (el.isContentEditable || typeof el.value === "string") typed.add(el);
}
const words = (el: Box) => (typeof el.value === "string" ? el.value : el.textContent ?? "");
const plain = (el: Box) => el.dataset.draft !== undefined && el.type !== "password" && !el.closest("[data-secret]")
  && !/password|one-time-code/.test(el.getAttribute("autocomplete") ?? "");
/** Whether this box's own draft, as saved, is what's in it now: the words themselves, or the ones in a saved form. */
function saved(key: string, text: string, stores: readonly Storage[]) {
  for (const store of stores) try {
    const is: unknown = JSON.parse((key && store.getItem(key)) || "null");
    if (is === text || (is && typeof is === "object" && (is as { text?: unknown }).text === text)) return true;
  } catch { /* storage is off, or not a draft: not kept */ }
  return false;
}
/** What would be lost: the plain words, each once, in the order they were first typed in; and whether there's more, in a
 *  box whose words aren't for copying. */
export function unsent(stores: readonly Storage[] = [sessionStorage, localStorage]): { words: string[]; more: boolean } {
  const out = new Set<string>();
  let more = false;
  for (const el of typed as Set<Box>) {
    if (!el.isConnected || NOT_WORDS.has(el.type ?? "")) continue;
    if (!plain(el)) { more ||= words(el).length > 0; continue; }
    const text = words(el);
    if (!text.trim()) continue;
    if (keyIn(text) || holdsSecretLine(text)) more = true; // (a key pasted into a chat's box: never saved, never copied)
    else if (!saved(el.dataset.draft!, text, stores)) out.add(text.trim());
  }
  return { words: [...out], more };
}
