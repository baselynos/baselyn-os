// The chat box floating over the end of a conversation (Crew chat, src/views/comms.tsx, and Rooms, src/views/rooms.tsx).
// after T3 Code's chat: no strip behind the box; the thread runs to the bottom of the pane, the box
// floats over its end, messages slide behind it, and a Jump to the latest button shows while he's scrolled up.
//
// The host (the view's root, `.chat-float-host`) holds the scroller (`.studio-grid`, its first child the thread) and the
// floating layer (`.composer.chat-float`), and this hook writes the measures styles.css places things by onto the host:
//   --chat-float-h  the layer's real height (the box grows: more lines, file chips, the status note, the read-only
//                   banner), so the thread keeps exactly that much room at its end and the last line clears the box.
//                   components/FindBar.tsx reads it too: a match behind the box isn't on screen.
//   --chat-gutter   the thread's scrollbar width, so the layer stops short of it and the scrollbar stays draggable
//   --chat-box-r / --chat-box-b / --chat-box-t  the box's right, bottom and top edges, from the host's right and bottom:
//                   where Jump to the latest goes (data-jump="side": beside the box, when the pane has the room;
//                   "above": over the box's right end)
// Following the end: a change to the transcript, the thread growing (a tool's details opened, a picture or a live page
// arriving late) or the box growing keeps the end in view only while the reader is at it (within FOLLOW px). Scrolled
// up, nothing moves: the button shows, marked when the transcript itself changed below (`version`; growth alone isn't
// news). Opening or switching a chat starts at the end, and so does anything the reader sends (`toEnd`). Find's jump to
// a match is instant here and says so straight after (the `chat-reveal` event on the scroller, FindBar.tsx), so where
// the reader now is counts before the next word arrives, whether or not the jump moved anything.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ArrowDown, Maximize2, Minimize2 } from "lucide-react";

const FOLLOW = 32; // px from the end that still counts as at the end
const SIDE_ROOM = 64; // px of free pane right of the box that puts the button beside it rather than over it

export type ChatFloat = { away: boolean; fresh: boolean; toEnd: () => void; jump: () => void };

// chat: which conversation is on screen (a new one starts at the end); version: changes exactly when its transcript
// does (compared by identity); ready: the scroller and the layer are mounted (false → true again starts clean)
export function useChatFloat(scroller: RefObject<HTMLElement | null>, layer: RefObject<HTMLElement | null>, chat: string, version: unknown, ready = true): ChatFloat {
  const atEnd = useRef(true);
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const shown = useRef<string | null>(null);
  // where our own move to the end left the scroller (below: telling it from the reader's scrolling)
  const pinned = useRef(-1);
  const toBottom = () => { const el = scroller.current; if (el) { el.scrollTop = el.scrollHeight; pinned.current = el.scrollTop; } };
  const distance = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;
  const toEnd = () => { atEnd.current = true; setAway(false); setFresh(false); toBottom(); };
  // where the reader really is: at the end (the end is followed, the button and its mark go) or away from it
  const place = (el: HTMLElement) => {
    const end = distance(el) <= FOLLOW;
    atEnd.current = end;
    setAway(!end);
    if (end) setFresh(false);
  };
  // the button: to the end, and the focus (it was on the button, which goes away) to the conversation itself, so the
  // keyboard carries on from there; never to the box, which would open a phone's keyboard
  const jump = () => {
    const had = document.activeElement?.classList.contains("chat-jump");
    toEnd();
    if (had) scroller.current?.focus({ preventScroll: true });
  };

  // the reader's own scrolling (and Find's) decides whether the end is followed
  useEffect(() => {
    const el = scroller.current;
    if (!ready || !el) return;
    // a tab stop (the keyboard's way in to scroll a thread with nothing focusable in it), and where the focus lands after
    // Jump to the latest
    if (!el.hasAttribute("tabindex")) el.tabIndex = 0;
    const onReveal = () => place(el);
    // The browser reports a move a frame after it's made, our own moves to the end too. A thread that grew in between
    // (a table, a picture or a live page arriving late) made that report read "a long way from the end", as if the
    // reader had scrolled up, and the chat stopped following for good. A report that hasn't moved up from where we left
    // it isn't the reader's: the end is followed again.
    const onScroll = () => {
      if (atEnd.current && el.scrollTop >= pinned.current - 1) { if (distance(el) > 0) toBottom(); return; }
      place(el);
    };
    // Find has just jumped to a match (instantly): settled now, before the scroll event, which comes a frame later or,
    // when the jump couldn't move, not at all
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("chat-reveal", onReveal);
    return () => { el.removeEventListener("scroll", onScroll); el.removeEventListener("chat-reveal", onReveal); };
  }, [ready]);

  // before paint: a new chat starts at the end; a changed transcript follows the end, or marks the button
  useLayoutEffect(() => {
    if (!ready) { shown.current = null; return; }
    if (shown.current !== chat) { shown.current = chat; toEnd(); return; }
    if (atEnd.current) toBottom(); else setFresh(true);
  }, [chat, version, ready]);

  // the measures, and the end kept in view while the box or the thread grows
  useEffect(() => {
    const el = scroller.current, box = layer.current, host = box?.parentElement;
    if (!ready || !el || !box || !host) return;
    const written = new Map<string, string>();
    const put = (k: string, v: string) => { if (written.get(k) !== v) { written.set(k, v); if (k === "data-jump") host.dataset.jump = v; else host.style.setProperty(k, v); } };
    let frame = 0;
    // A change in pane height or gutter can resize the layer itself. Defer those writes while ResizeObserver
    // delivers, so they don't trigger another resize in the same frame.
    const measure = (late = false) => {
      const h = host.getBoundingClientRect(), l = box.getBoundingClientRect();
      const b = (box.querySelector(":scope > .composer-box, :scope > .banner") ?? box).getBoundingClientRect();
      const px = (n: number) => `${Math.round(n)}px`;
      const pane = px(el.getBoundingClientRect().height);
      put("--chat-float-h", px(Math.ceil(l.height)));
      const gutter = px(Math.max(0, el.offsetWidth - el.clientWidth));
      cancelAnimationFrame(frame);
      const size = () => { put("--chat-pane-h", pane); put("--chat-gutter", gutter); };
      if (late) frame = requestAnimationFrame(size);
      else size();
      put("--chat-box-r", px(h.right - b.right));
      put("--chat-box-b", px(h.bottom - b.bottom));
      put("--chat-box-t", px(h.bottom - b.top));
      put("data-jump", l.right - b.right >= SIDE_ROOM ? "side" : "above");
      if (atEnd.current) toBottom();
      else place(el); // grown or shrunk: where it really is (back at the end: the old mark goes too)
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure(true));
    ro.observe(box);
    ro.observe(el, { box: "border-box" });
    ro.observe(host); // a notice strip above the chat can shrink the host
    // The title and tools can arrive as the draft expands. Use the new room before that frame is painted.
    const header = host.querySelector(":scope > .studio-top");
    const changes = new MutationObserver(() => measure());
    if (header) changes.observe(header, { childList: true, subtree: true, characterData: true });
    if (el.firstElementChild) ro.observe(el.firstElementChild); // the thread itself grew or shrank
    return () => { changes.disconnect(); ro.disconnect(); cancelAnimationFrame(frame); };
  }, [ready]);

  return { away, fresh, toEnd, jump };
}

// Shown only while the reader is away from the end; solid and bordered, beside the box's bottom right corner when the
// pane has room, else just over its right end (styles.css .chat-jump). `fresh`: the transcript changed below since
// they scrolled up.
export function JumpToLatest({ float, hidden }: { float: ChatFloat; hidden?: boolean }) {
  if (!float.away || hidden) return null;
  return (
    <button type="button" className="chat-jump" data-new={float.fresh || undefined} title="Jump to the latest"
      aria-label={float.fresh ? "Jump to the latest, new messages below" : "Jump to the latest"} onClick={float.jump}>
      <ArrowDown size={16} aria-hidden />
      {float.fresh && <span className="chat-jump-new" aria-hidden />}
    </button>
  );
}

// Auto-grow fallback + expand/collapse toggle for floating chat composers (Crew chat and Rooms).
// Desktop: auto-grows to ~58% of the pane; toggle expands to ~85% ("full") or restores.
// Mobile (<=700px): auto-grows to ~85% of the pane (iMessage-style, keyboard up or down);
// toggle folds down to ~3 lines ("compact") so the thread above is easy to read, or re-expands.
export type ComposerExpandMode = "normal" | "full" | "compact";

const TALL_THRESHOLD = 112; // px (~4-5 lines) before the corner toggle appears
const FIELD_SIZING_OK = typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

export function useComposerGrow(box: RefObject<HTMLTextAreaElement | null>, value: string) {
  const [mode, setMode] = useState<ComposerExpandMode>("normal");
  const [tall, setTall] = useState(false);

  // Reset expand/collapse when the draft is cleared (e.g. after sending).
  useEffect(() => {
    if (!value) { setMode("normal"); setTall(false); }
  }, [value]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!FIELD_SIZING_OK) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    } else if (el.style.height) {
      el.style.height = "";
    }
    const isTall = el.scrollHeight >= TALL_THRESHOLD;
    setTall((prev) => (prev === isTall ? prev : isTall));
  }, [box, value, mode]);

  const toggle = () => {
    const mobile = typeof window !== "undefined" && window.innerWidth <= 700;
    setMode((cur) => {
      if (mobile) return cur === "compact" ? "normal" : "compact";
      return cur === "full" ? "normal" : "full";
    });
  };

  return { mode, tall, toggle, dataExpand: mode === "normal" ? undefined : mode };
}

export function ComposerExpandToggle({ mode, tall, onToggle }: { mode: ComposerExpandMode; tall: boolean; onToggle: () => void }) {
  if (!tall && mode === "normal") return null;
  const mobile = typeof window !== "undefined" && window.innerWidth <= 700;
  const isShrinkAction = mobile ? mode !== "compact" : mode === "full";
  const label = isShrinkAction ? "Shrink message box" : "Expand message box";
  return (
    <button type="button" className="composer-expand-btn" onClick={onToggle} title={label} aria-label={label}>
      {isShrinkAction ? <Minimize2 size={13} aria-hidden /> : <Maximize2 size={13} aria-hidden />}
    </button>
  );
}
