// Chat autocomplete in the Crew message box (Settings → Features → Chat autocomplete, off until the owner turns it on;
// src/lib/chat-complete.ts, server/chat-complete.ts). Grey words after what's typed suggest how the sentence ends.
//  - Asked for half a second after the last key typed in the box (DEBOUNCE_MS), only with the cursor at the very end,
//    nothing selected, the box focused, no input method composing, and only for text that may go at all (the whole box
//    is checked: no / command, nothing that looks like an address, a key or a password, even half typed). Text that
//    changes any other way (a chat's draft coming back, a paste, dictation, Tab itself) asks nothing.
//  - Every request is bound to the chat it was asked in, the exact text, and a number that goes up every time anything
//    stops it; its answer is shown only when all three still hold and the cursor is still at the end of the focused box.
//    Esc (even before anything shows), the cursor moving or a selection, leaving the box, another chat, a paste, an input
//    method starting, and every way the box is sent (Enter, Send, a new chat being made) stop the timer and the request.
//  - Tab takes the grey words (so does → with the cursor at the end), read from the box as it is at that moment; Esc
//    drops them, and so does typing anything else. Typing the very words it suggests keeps the rest. A screen reader is
//    told what's suggested and which keys take or drop it (a polite live region) whenever the words show.
//  - Turned off (here, in another tab or on another device: the switches are pushed to every open tab), or refused by
//    the server (404, 403): nothing more is asked from this box until the switches change again.
//  - On a computer with a keyboard only (a fine pointer that can hover, wider than a phone): a touch screen has no Tab.
//  - The grey words are drawn over the box, in its own font and padding, with the typed text see-through in front of
//    them. They're shortened by whole words to stay inside the box's lines, and not drawn at all when the box scrolls
//    (its text taller than the box, or scrolled either way), when adding them would move where the typed text ends (a
//    word they finish wrapping onto the next line), or when the layer can't sit exactly over the box: grey words drawn
//    out of step with the text would mislead. The box moving (attachment chips above it, Expand, the window) draws them
//    again.
// Colours are the skin's (--text-3, a little quieter), nothing of its own.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { api, ApiError } from "../lib/api";
import { useFeatureRev } from "../lib/data";
import { completable, DEBOUNCE_MS, screen } from "../lib/chat-complete";

const DESKTOP = "(hover: hover) and (pointer: fine) and (min-width: 701px)";
function useDesktop() {
  const q = () => typeof matchMedia === "function" && matchMedia(DESKTOP).matches;
  const [ok, setOk] = useState(q);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const mq = matchMedia(DESKTOP), f = () => setOk(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  return ok;
}

// the box's text metrics, copied onto the layer that draws the grey words so the two wrap alike
const METRICS = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "fontVariant", "fontKerning", "fontFeatureSettings", "lineHeight", "letterSpacing", "wordSpacing", "textIndent", "textTransform",
  "tabSize", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "boxSizing", "direction"] as const;

/** Grey words: for which chat, after exactly which text. */
type Ghost = { chat: string; for: string; text: string };
/** The box as it is right now: focused, nothing selected, the cursor at the very end. Read from the page, never from state. */
const atEndNow = (el: HTMLTextAreaElement | null): el is HTMLTextAreaElement =>
  !!el && document.activeElement === el && el.selectionStart === el.selectionEnd && el.selectionEnd === el.value.length;
/** An input method is composing (Japanese, Chinese, Korean…, or a phone's predictive keyboard on a computer). */
const composingKey = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

export function useGhostText(o: {
  /** the switch is on (Settings → Features) and the box is one that takes messages */
  on: boolean;
  text: string;
  setText: (v: string) => void;
  box: RefObject<HTMLTextAreaElement | null>;
  /** which conversation's box this is: another one drops what's showing and stops what's asked */
  chat: string;
  /** something else has the keys (the / menu) */
  hold: boolean;
}) {
  const desktop = useDesktop();
  const rev = useFeatureRev();
  const [revoked, setRevoked] = useState(false); // the server said no (off, absent, not the owner): ask nothing more
  const live = o.on && desktop && !revoked;
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [said, setSaid] = useState(""); // what the screen reader was last told
  const layer = useRef<HTMLDivElement>(null);
  const shown = useRef(""); // the grey words as drawn (shortened to fit): what Tab takes
  const asking = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0); // goes up every time anything stops what's on its way: an answer for an older number is dropped
  const coolUntil = useRef(0); // after a 429, a short rest
  const typed = useRef(false); // the next text change came from typing in the box (its change event)
  const pasted = useRef(false); // …unless it came from a paste
  const composing = useRef(false);
  const caretTo = useRef<{ chat: string; value: string } | null>(null); // Tab took the words: the cursor goes to the end
  const now = useRef({ chat: o.chat, text: o.text, live, hold: o.hold });
  now.current = { chat: o.chat, text: o.text, live, hold: o.hold };
  const ghostNow = useRef(ghost);
  ghostNow.current = ghost;
  const draw = useRef<() => void>(() => {});

  /** Stop the timer and the request on its way; nothing asked before now can show. */
  const stop = useCallback(() => { seq.current++; window.clearTimeout(timer.current); timer.current = undefined; asking.current?.abort(); asking.current = null; }, []);
  /** …and take away what's showing. */
  const drop = useCallback(() => { stop(); setSaid(""); if (ghostNow.current) { ghostNow.current = null; setGhost(null); } }, [stop]);

  // another chat, the switch going off, a phone-sized window: nothing stays, nothing is on its way
  useEffect(() => { composing.current = false; }, [o.chat]);
  useEffect(() => { drop(); return stop; }, [o.chat, live, drop, stop]);
  // the switches changed (here, or pushed from another tab): a refusal is forgotten, and asked about again next time
  useEffect(() => { setRevoked(false); }, [rev, o.on]);

  // the text changed (a key, a paste, dictation, Send emptying the box): whatever was on its way is stopped
  const { text, chat: chatNow, hold, box } = o;
  useEffect(() => {
    stop();
    const byKeys = typed.current;
    typed.current = false;
    const g = ghostNow.current;
    let kept: Ghost | null = null;
    if (g && g.chat === chatNow && g.for === text) kept = g;
    else if (g && g.chat === chatNow && text.startsWith(g.for)) { // typed the words it suggests: the rest stays
      const more = text.slice(g.for.length);
      if (g.text.startsWith(more) && g.text.length > more.length) kept = { chat: chatNow, for: text, text: g.text.slice(more.length) };
    }
    if (kept !== g) { ghostNow.current = kept; setGhost(kept); }
    if (!live || hold || kept || !byKeys || composing.current || Date.now() < coolUntil.current || !atEndNow(box.current)) return;
    const ok = completable(text);
    if (!("prefix" in ok)) return;
    const mine = seq.current, chat = chatNow, asked = text;
    const current = () => seq.current === mine && now.current.chat === chat && now.current.text === asked && now.current.live && !now.current.hold && !composing.current && atEndNow(box.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (!current()) return;
      const c = new AbortController();
      asking.current = c;
      api<{ suggestion?: unknown }>("/os/api/crew/complete", { method: "POST", json: { text: ok.prefix }, signal: c.signal })
        .then((r) => {
          if (c.signal.aborted || !current()) return;
          const s = typeof r?.suggestion === "string" ? r.suggestion : "";
          // the words back are checked here too, with the whole box in front of them
          const next = s && !screen(asked + s) ? { chat, for: asked, text: s } : null;
          ghostNow.current = next;
          setGhost(next);
        })
        .catch((e) => {
          if (c.signal.aborted || !(e instanceof ApiError)) return; // stopped, or the network: no grey words, never a message
          if (e.status === 404 || e.status === 403 || e.status === 401) { setRevoked(true); drop(); } // off, or not ours to use
          else if (e.status === 429) coolUntil.current = Date.now() + 3_000;
        })
        .finally(() => { if (asking.current === c) asking.current = null; });
    }, DEBOUNCE_MS);
  }, [text, chatNow, live, hold, box, stop, drop]);

  const want = live && !o.hold && ghost && ghost.chat === o.chat && ghost.for === o.text ? ghost.text : "";

  // draw it: the layer sits exactly over the box, typed text see-through, then the grey words, shortened to fit; nothing
  // when the box scrolls, when the words would move the end of the typed text, or when the layer can't sit over the box
  draw.current = () => {
    const el = o.box.current, ov = layer.current;
    if (!ov) return;
    const tell = (words: string) => {
      const line = words ? `Suggestion: ${words}. Press Tab to accept, Escape to dismiss.` : "";
      setSaid((was) => (was === line ? was : line));
    };
    const none = () => { shown.current = ""; ov.replaceChildren(); ov.hidden = true; tell(""); };
    if (!want || !atEndNow(el) || el.value !== o.text) return none();
    if (el.scrollTop !== 0 || el.scrollLeft !== 0 || el.scrollHeight > el.clientHeight + 1) return none();
    const cs = getComputedStyle(el);
    for (const k of METRICS) ov.style[k] = cs[k];
    // over the box exactly: its own size (to the fraction of a pixel), then nudged by whatever is left between the two
    const a = el.getBoundingClientRect();
    ov.style.boxSizing = "border-box";
    ov.style.width = `${a.width}px`;
    ov.style.height = `${a.height}px`;
    ov.style.top = `${el.offsetTop}px`;
    ov.style.left = `${el.offsetLeft}px`;
    ov.hidden = false;
    let b = ov.getBoundingClientRect();
    ov.style.top = `${el.offsetTop + a.top - b.top}px`;
    ov.style.left = `${el.offsetLeft + a.left - b.left}px`;
    b = ov.getBoundingClientRect();
    if (Math.abs(a.left - b.left) > 0.5 || Math.abs(a.top - b.top) > 0.5 || Math.abs(a.width - b.width) > 0.5 || Math.abs(a.height - b.height) > 0.5) return none();
    const typedSpan = document.createElement("span");
    typedSpan.className = "crew-ghost-typed";
    typedSpan.textContent = o.text;
    const grey = document.createElement("span");
    grey.className = "crew-ghost-text";
    ov.replaceChildren(typedSpan, grey);
    // where the typed text lies, line by line (the box's own caret is at the end of the last line): the grey words may
    // never move it, as a word they finish would when it wraps onto the next line
    const lines = () => [...typedSpan.getClientRects()].map((r) => `${Math.round((r.left - b.left) * 2)},${Math.round((r.top - b.top) * 2)},${Math.round(r.width * 2)}`).join(" ");
    const alone = lines();
    const lead = want.startsWith(" ") ? " " : "";
    const words = want.trim().split(" ");
    for (let n = words.length; n > 0; n--) {
      grey.textContent = lead + words.slice(0, n).join(" ");
      if (lines() !== alone) return none(); // fewer words wouldn't help: it's the first one that moves it
      if (ov.scrollHeight <= ov.clientHeight + 1) { shown.current = grey.textContent; tell(shown.current.trim()); return; }
    }
    none();
  };
  useLayoutEffect(() => { draw.current(); }, [want, o.text]);

  // the box changing size or place (the window, the side panel, Expand, attachment chips above it) or scrolling: draw again
  useEffect(() => {
    const el = o.box.current;
    if (!live || !el) return;
    const again = () => draw.current();
    const parent = el.parentElement;
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(again) : null;
    ro?.observe(el);
    if (parent) ro?.observe(parent);
    const mo = parent && typeof MutationObserver === "function" ? new MutationObserver(again) : null;
    if (parent) mo?.observe(parent, { childList: true }); // chips coming or going above the box (the layer's own drawing is deeper, never seen here)
    el.addEventListener("scroll", again);
    addEventListener("resize", again);
    return () => { ro?.disconnect(); mo?.disconnect(); el.removeEventListener("scroll", again); removeEventListener("resize", again); };
  }, [live, o.box]);

  // Tab took the words: the cursor to the end of the box, only if it's still the same box, focused, holding them
  useLayoutEffect(() => {
    const want = caretTo.current, el = o.box.current;
    if (!want) return;
    caretTo.current = null;
    if (el && want.chat === o.chat && el.value === want.value && document.activeElement === el) el.setSelectionRange(want.value.length, want.value.length);
  }, [o.text, o.chat, o.box]);

  /** The box's keydown, before its own: true when the key was the grey words' (Tab or → takes them, Esc drops them). */
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    pasted.current = false;
    if (composing.current || composingKey(e)) { drop(); return false; } // an input method has the keys: nothing on its way, nothing shown
    const el = e.currentTarget;
    if (e.key === "Escape") {
      const showing = !!(want && shown.current);
      drop(); // before anything shows too: the request on its way is stopped
      if (showing) { e.preventDefault(); e.stopPropagation(); }
      return showing;
    }
    if (!want || !shown.current) return false;
    const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    if (!plain || (e.key !== "Tab" && e.key !== "ArrowRight")) return false;
    // the box as it is at this very moment, not as it was drawn
    if (!atEndNow(el) || el.value !== o.text || ghostNow.current?.chat !== o.chat) { drop(); return false; }
    e.preventDefault();
    const next = el.value + shown.current;
    drop();
    caretTo.current = { chat: o.chat, value: next };
    o.setText(next);
    return true;
  };
  return {
    onKeyDown,
    /** the box's change event: the text that follows was typed (only typing asks for grey words), unless it was pasted */
    typed: () => { typed.current = !pasted.current && !composing.current; pasted.current = false; },
    /** a paste: nothing on its way, nothing shown, and the text it brings asks for nothing */
    paste: () => { pasted.current = true; drop(); },
    /** an input method starting or changing what it's composing: nothing on its way, nothing shown */
    compose: (on: boolean) => { composing.current = on; drop(); },
    /** true while an input method is composing (Enter must not send even if the key event drops isComposing). */
    isComposing: () => composing.current,
    /** Send, or anything else that takes the box's words away: nothing stays and nothing is on its way. */
    drop,
    /** where the cursor is (the box's select, click and key-up): moved off the very end, nothing stays or is on its way */
    caret: () => { if (!atEndNow(o.box.current)) drop(); },
    blur: () => { composing.current = false; drop(); },
    /** the layer, drawn right after the box (its parent must be positioned: .composer-box is), and what a screen
     *  reader is told about it */
    layer: live ? <>
      <div ref={layer} className="crew-ghost" aria-hidden="true" hidden />
      <span className="crew-ghost-sr" role="status" aria-live="polite">{said}</span>
    </> : null,
  };
}
