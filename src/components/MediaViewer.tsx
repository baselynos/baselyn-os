// The OS's one picture and video viewer (AGENTS.md "UI rules"), on the Library lightbox's frame (.lightbox): the item
// big on a dark screen, an optional details panel beside it (under it on a phone). It closes the same way everywhere:
// the X at the top right of the screen (never inside the details), Escape, a tap on the dark area around the picture,
// and on a touch screen a swipe down (the picture follows the finger and the dark fades; let go past 80px or flick and
// it closes, otherwise it springs back). Left and right (keys or a swipe) go to the last and the next.
// Library's Lightbox (src/views/library.tsx) is this with Library's own details; Studio and Projects use that.
//
// Opened from inside an open Dialog (a picture in the Share dialog), it goes over it: an open modal <dialog> sits in
// the browser's top layer, above every z-index, so the viewer is then a modal <dialog> of its own, opened after it and
// so on top of it. Escape closes the viewer alone, and the focus goes back to the thumbnail inside the dialog. Opened
// over the page, it's the plain full-screen layer it has always been (toasts still show over it).
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { IconButton } from "./ui";

export type MediaItem = {
  /** what's shown: a picture, a video, a sound; "other" draws only what `stage` gives */
  kind: "image" | "video" | "audio" | "other";
  src: string;
  /** its name: the picture's alt text and the viewer's name for a screen reader */
  name: string;
  poster?: string;
};

const CLOSE_AT = 80; // px down, or a flick faster than FLICK px/ms
const FLICK = 0.6;
const STEP_AT = 60; // px sideways for the next / the last

/** `stage`: draw the item yourself (a document's preview, which has its own Back on a phone, so the X stays off it
 *  there) instead of the picture/video/sound. `children`: the details panel beside it (under it on a phone). */
export function MediaViewer({ items, index, onIndex, onClose, stage, className, children, onImageError, modal }: {
  onImageError?: () => void; modal?: boolean;
  items: MediaItem[]; index: number; onIndex: (i: number) => void; onClose: () => void; stage?: ReactNode; className?: string; children?: ReactNode;
}) {
  const a = items[index];
  const root = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const live = useRef({ index, count: items.length, onIndex, onClose });
  live.current = { index, count: items.length, onIndex, onClose };
  // the dialogs open when it opened: it's over them (a <dialog> itself), and they don't take its keys
  const [under] = useState<Element[]>(() => typeof document === "undefined" ? [] : openModals());
  const top = !!modal || under.length > 0;

  // focus moves in when it opens (the X) and back where it was when it closes (the thumbnail). Over a dialog it opens
  // as a modal <dialog> of its own, and is closed before the focus goes back (the dialog under it is inert till then).
  useLayoutEffect(() => {
    const el = root.current;
    const back = document.activeElement as HTMLElement | null;
    if (top && el instanceof HTMLDialogElement && !el.open) el.showModal();
    el?.querySelector<HTMLElement>(".mv-close")?.focus({ preventScroll: true });
    return () => {
      if (el instanceof HTMLDialogElement && el.open) el.close();
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      // something on top has the keys: a menu, the palette, or a dialog opened after it (a question from its details)
      const over = document.querySelector(".ctx-menu, .palette-scrim") ?? [...document.querySelectorAll("dialog[open]")].find((d) => d !== root.current && !under.includes(d) && !d.contains(root.current));
      if (over && !root.current?.contains(over)) return;
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      const { index: i, count, onIndex: go, onClose: close } = live.current;
      if (e.key === "Escape") { e.preventDefault(); close(); }
      else if (typing) return;
      else if (e.key === "ArrowRight" && i < count - 1) { e.preventDefault(); go(i + 1); }
      else if (e.key === "ArrowLeft" && i > 0) { e.preventDefault(); go(i - 1); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  // the swipe: only a finger (or the Pencil), only on the picture or the dark around it, never inside a document
  const drag = useRef<{ x: number; y: number; t: number; id: number; axis: "x" | "y" | null } | null>(null);
  const move = (dx: number, dy: number, animate: boolean) => {
    const el = box.current, bg = root.current;
    if (!el || !bg) return;
    el.style.transition = animate ? "transform 0.18s ease" : "none";
    el.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : "";
    bg.style.setProperty("--mv-fade", String(dy > 0 ? Math.max(0.35, 1 - dy / 400) : 1));
  };
  const swipe = !stage ? {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === "mouse" || !e.isPrimary) return;
      if ((e.target as HTMLElement).closest("audio, video[controls], button, a, input, select, textarea")) return;
      drag.current = { x: e.clientX, y: e.clientY, t: e.timeStamp, id: e.pointerId, axis: null };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y;
      if (!d.axis && Math.hypot(dx, dy) > 8) d.axis = Math.abs(dy) >= Math.abs(dx) ? "y" : "x";
      if (d.axis === "y") move(0, Math.max(0, dy), false);
      else if (d.axis === "x") move(dx, 0, false);
    },
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      drag.current = null;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.x, dy = e.clientY - d.y, ms = Math.max(1, e.timeStamp - d.t);
      const { index: i, count, onIndex: go, onClose: close } = live.current;
      if (d.axis === "y" && dy > 0 && (dy > CLOSE_AT || dy / ms > FLICK)) { move(0, 0, false); close(); return; }
      if (d.axis === "x" && Math.abs(dx) > STEP_AT) {
        const to = dx < 0 ? i + 1 : i - 1;
        move(0, 0, false);
        if (to >= 0 && to < count) go(to);
        return;
      }
      move(0, 0, true);
    },
    onPointerCancel: () => { drag.current = null; move(0, 0, true); },
  } : {};

  if (!a) return null;
  const Root = top ? "dialog" : "div";
  return (
    <Root ref={root as React.Ref<HTMLDivElement & HTMLDialogElement>} className={["lightbox media-viewer", top && "mv-top", className].filter(Boolean).join(" ")}
      role={top ? undefined : "dialog"} aria-modal={top ? undefined : true} aria-label={a.name}
      // (over a dialog the Escape is handled above, which keeps the browser from closing it on its own)
      onCancel={top ? (e: React.SyntheticEvent) => { e.preventDefault(); e.stopPropagation(); } : undefined}
      onClose={top ? (e: React.SyntheticEvent) => e.stopPropagation() : undefined}
      onClick={(e: React.MouseEvent) => { if (e.target === e.currentTarget) onClose(); }}>
      {/* the dark around the picture closes it; the picture itself and the details don't */}
      <div className={stage ? "stage" : "stage mv-stage"} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} {...swipe}>
        {stage ?? <div ref={box} className="mv-item">
          {a.kind === "image" && <img src={a.src} alt={a.name} draggable={false} onError={onImageError} />}
          {a.kind === "video" && <video src={a.src} poster={a.poster} controls autoPlay playsInline />}
          {a.kind === "audio" && <audio src={a.src} controls autoPlay />}
        </div>}
      </div>
      {children && <aside onClick={(e) => e.stopPropagation()}>{children}</aside>}
      <IconButton className="mv-close" label="Close" title="Close (Esc)" icon={<X size={15} />} onClick={onClose} />
    </Root>
  );
}

/** The modal dialogs open right now (each one is in the top layer). */
function openModals() {
  return [...document.querySelectorAll("dialog[open]")].filter((d) => { try { return d.matches(":modal"); } catch { return false; } });
}
