// The OS's one dialog (AGENTS.md "UI rules"): every box that sits over a screen and asks or shows something is this, so
// they all open, look and close the same way. Lifted from Project Collab's Modal (src/views/project-collab.tsx), which
// was the best one in the OS: a native <dialog> opened with showModal(), so focus stays inside it and the page behind
// can't be reached; focus goes back where it was when it closes.
//
// It closes with its X (top right), Escape, or a press that both starts and ends on the dark area around it (a drag
// that starts in a field and ends outside never closes it). While `busy` (a save is out) nothing closes it. While
// `unsaved` (words in it that a close would lose) the dark area does nothing and every other way out asks first. On a
// phone (700 and under) it's a sheet from the bottom with a handle, and a swipe down on its top closes it; its footer's
// buttons share the width.
//
// The browser's own confirm(), prompt() and alert() look like the browser, say OK/Cancel whatever the action, and show
// the page's address on an iPhone's Home Screen app. useConfirm() and usePrompt() are the OS's: same promise-shaped
// call, the OS's look. test/ui-guard.test.ts refuses the browser's in new code.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { X } from "lucide-react";
import { Button, IconButton, PasswordInput } from "./ui";

/** The press landed on the dialog's dark area, outside its box (never inside, never a keyboard's 0,0 click). */
function outside(el: HTMLDialogElement, e: { target: EventTarget | null; clientX: number; clientY: number }) {
  if (e.target !== el || (e.clientX === 0 && e.clientY === 0)) return false;
  const r = el.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}

const PHONE = "(max-width: 700px)";
const SWIPE_CLOSE = 80; // px down, or a flick faster than SWIPE_FLICK px/ms
const SWIPE_FLICK = 0.6;

export type DialogProps = {
  /** Title Case, names the thing ("Share Project", "Delete Song?") */
  title: ReactNode;
  /** the dialog's name for a screen reader when the title isn't plain text */
  label?: string;
  icon?: ReactNode;
  onClose: () => void;
  /** a save is out: Escape, the X, the dark area and a swipe do nothing */
  busy?: boolean;
  /** wide: up to 1120 (a preview, a two-column picker) */
  size?: "md" | "wide";
  /** the buttons at the bottom, in order [secondary…] [Cancel] [Primary]: the main one last, at the right. A form with
   *  `unsaved` gives a function: its Cancel calls the `leave` it gets, which asks like the X does */
  footer?: ReactNode | ((leave: () => void) => ReactNode);
  /** the dark area doesn't close it (a form whose words would be lost); Escape and the X still do */
  keepOnOutside?: boolean;
  /** something was written in it and isn't saved: Escape, the X, a swipe down and `leave` ask before they throw it away */
  unsaved?: boolean;
  className?: string;
  bodyClassName?: string;
  children?: ReactNode;
  /** internal: Drawer */
  variant?: "dialog" | "drawer";
};

export function Dialog({ title, label, icon, onClose, busy, size = "md", footer, keepOnOutside, unsaved, className, bodyClassName, children, variant = "dialog" }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const downOutside = useRef(false);
  const closing = useRef(false); // closed by us (unmounting), not by the browser
  const asking = useRef(false); // "Throw this away?" is up: one question at a time
  const live = useRef({ onClose, busy, unsaved });
  live.current = { onClose, busy, unsaved };

  // Every way out goes through here (the dark area too, but never with `unsaved`).
  const leave = () => {
    if (live.current.busy || asking.current) return;
    if (!live.current.unsaved) return live.current.onClose();
    asking.current = true;
    void confirmBox({ title: "Throw this away?", body: "What you wrote here isn't saved.", yes: "Throw it away", no: "Keep writing", danger: true }).then((yes) => {
      asking.current = false;
      if (yes && !closing.current) live.current.onClose();
    });
  };

  // Open as it mounts; on the way out close it while it's still in the page, and put focus back where it was. (A layout
  // effect: its clean-up runs before React takes the element out, a plain effect's after.)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const back = document.activeElement as HTMLElement | null;
    if (!el.open) el.showModal();
    // what should have the keys first (React's autoFocus runs before the dialog is open): dialogFocus() below. The
    // browser has already put it on the first thing that takes it (the X) when there's none of those.
    dialogFocus(el)?.focus();
    return () => {
      closing.current = true;
      if (el.open) el.close();
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  // A browser may close a modal dialog on its own (Chrome: a second Escape with no click in between skips `cancel`).
  // Then it's closed but still drawn here: hand it to onClose, or open it again while busy or to ask over it.
  const onNativeClose = () => {
    if (closing.current) return;
    const el = ref.current;
    if ((live.current.busy || live.current.unsaved) && el && !el.open && el.isConnected) { el.showModal(); dialogFocus(el)?.focus(); }
    leave();
  };

  const swipe = useSheetSwipe(ref, leave);

  return (
    <dialog ref={ref} className={["modal dlg", variant === "drawer" && "drawer", size === "wide" && "wide", className].filter(Boolean).join(" ")}
      aria-labelledby={label ? undefined : titleId} aria-label={label}
      // (a viewer or a dialog opened from inside this one is a <dialog> too, and React bubbles its cancel and close up
      // through this one: only this dialog's own close it)
      onCancel={(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); leave(); }}
      onClose={(e) => { if (e.target === e.currentTarget) onNativeClose(); }}
      onPointerDown={(e) => { downOutside.current = !!ref.current && outside(ref.current, e); }}
      onPointerCancel={() => { downOutside.current = false; }}
      onClick={(e) => {
        const hit = downOutside.current;
        downOutside.current = false;
        if (!hit || busy || keepOnOutside || unsaved || !ref.current || !outside(ref.current, e)) return;
        e.stopPropagation(); // (a dialog over another closes only itself)
        leave();
      }}>
      <div className="dlg-grab" aria-hidden {...swipe} />
      <div className="modal-head" {...swipe}>
        {icon}
        <h2 className="modal-title" id={titleId}>{title}</h2>
        <IconButton label="Close" icon={<X size={15} />} disabled={busy} onClick={leave} className="dlg-close" />
      </div>
      <div className={["modal-body", bodyClassName].filter(Boolean).join(" ")}>{children}</div>
      {footer && <div className="modal-foot">{typeof footer === "function" ? footer(leave) : footer}</div>}
    </dialog>
  );
}

const FIELD = "input:not([type=hidden]):not(:disabled):not([readonly]), textarea:not(:disabled):not([readonly]), select:not(:disabled), [contenteditable='true']";
/** Where the focus goes when a dialog opens (focus stays inside while it's open: that's the native modal <dialog>'s
 *  own, and it goes back where it was when it closes, above). In order: a part marked data-autofocus; the first field
 *  in its body (not on a phone: the keyboard would come up over the sheet); the footer's primary button; else nothing,
 *  and the browser's choice stands (the X). */
export function dialogFocus(el: Pick<Element, "querySelector">, phone = typeof matchMedia !== "undefined" && matchMedia(PHONE).matches): HTMLElement | null {
  return el.querySelector<HTMLElement>("[data-autofocus]")
    ?? (phone ? null : el.querySelector<HTMLElement>(`.modal-body :is(${FIELD})`))
    ?? el.querySelector<HTMLElement>(".modal-foot .btn.primary:not(:disabled)");
}

/** A panel from the right (a document, a job's details): the same closing rules as Dialog; the whole screen on a phone. */
export function Drawer(props: Omit<DialogProps, "variant" | "size" | "keepOnOutside">) {
  return <Dialog {...props} variant="drawer" />;
}

/** A panel at the right (details beside a list). The page behind normally stays usable, and focus isn't held inside.
 *  Its X or Escape while focused closes it and restores focus if it had it. `actions` sit in its head before the X; with no `title`
 *  they start at the left (give it a `label` then). On the drawer layer: a Dialog, a menu and the viewer open over it.
 *  With `backdrop`, a click beside it closes it instead of acting on the page. Unlike a modal drawer this still
 *  lets portalled menus (Pages' property pickers) open above it. For a panel that must be answered first, use Drawer. */
export function SidePanel({ backdrop, title, label, actions, onClose, footer, className, bodyClassName, children }: {
  backdrop?: boolean; title?: ReactNode; label?: string; actions?: ReactNode; onClose: () => void; footer?: ReactNode; className?: string; bodyClassName?: string; children?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const closing = useRef(false);
  const live = useRef(onClose);
  live.current = onClose;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const back = document.activeElement as HTMLElement | null;
    if (!el.open) el.show(); // (not showModal: the page stays live)
    return () => {
      closing.current = true;
      const had = el.contains(document.activeElement);
      if (el.open) el.close();
      if (had && back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);
  return <>
    {backdrop && <div className="side-panel-backdrop" aria-hidden="true" onClick={(e) => { e.stopPropagation(); onClose(); }} />}
    <dialog ref={ref} className={["modal dlg drawer side-panel", className].filter(Boolean).join(" ")}
      aria-labelledby={title !== undefined && !label ? titleId : undefined} aria-label={label}
      onClose={() => { if (!closing.current) live.current(); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <div className="modal-head">
        {title !== undefined && <h2 className="modal-title" id={titleId}>{title}</h2>}
        {actions}
        {title === undefined && <span className="grow" />}
        <IconButton label="Close" icon={<X size={15} />} onClick={onClose} className="dlg-close" />
      </div>
      <div className={["modal-body", bodyClassName].filter(Boolean).join(" ")}>{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </dialog>
  </>;
}

/** The swipe down that closes a sheet on a phone: pointer handlers for its handle and head. The sheet follows the
 *  finger; let go past 80px (or flick) and it closes, otherwise it springs back. Nothing on a computer. */
function useSheetSwipe(ref: React.RefObject<HTMLDialogElement | null>, close: () => void) {
  const start = useRef<{ y: number; t: number; id: number; moved: boolean } | null>(null);
  const set = (dy: number, animate: boolean) => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = animate ? "transform 0.18s ease" : "none";
    el.style.transform = dy ? `translateY(${dy}px)` : "";
  };
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === "mouse" || !matchMedia(PHONE).matches || !ref.current?.querySelector<HTMLElement>(".dlg-grab")?.offsetHeight) return;
      if ((e.target as HTMLElement).closest("button, a, input, select, textarea")) return; // (the X still taps)
      start.current = { y: e.clientY, t: e.timeStamp, id: e.pointerId, moved: false };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const s = start.current;
      if (!s || s.id !== e.pointerId) return;
      const dy = Math.max(0, e.clientY - s.y);
      if (dy > 6) s.moved = true;
      if (s.moved) set(dy, false);
    },
    onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
      const s = start.current;
      start.current = null;
      if (!s || s.id !== e.pointerId) return;
      const dy = Math.max(0, e.clientY - s.y), speed = dy / Math.max(1, e.timeStamp - s.t);
      if (s.moved && (dy > SWIPE_CLOSE || speed > SWIPE_FLICK)) { set(0, false); close(); }
      else set(0, true);
    },
    onPointerCancel: () => { start.current = null; set(0, true); },
  };
}

export type ConfirmOptions = {
  /** the question ("Delete this song for good?") */
  title: string;
  /** one plain line more, if it helps */
  body?: ReactNode;
  /** the yes, repeating the verb ("Delete"); default "OK" */
  yes?: string;
  /** default "Cancel" */
  no?: string;
  /** the yes is destructive: red */
  danger?: boolean;
};

/** A question with Cancel and a yes. Use useConfirm() unless the question has to live in the screen's own tree. */
export function ConfirmDialog({ title, body, yes = "OK", no = "Cancel", danger, busy, onYes, onNo }: ConfirmOptions & { busy?: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <Dialog title={title} onClose={onNo} busy={busy} className="dlg-confirm"
      footer={<>
        {/* (Enter answers what has focus: Cancel when the yes destroys something, the yes otherwise) */}
        <Button kind="ghost" onClick={onNo} disabled={busy} data-autofocus={danger ? "" : undefined}>{no}</Button>
        <Button kind={danger ? "danger" : "primary"} onClick={onYes} disabled={busy} data-autofocus={danger ? undefined : ""}>{yes}</Button>
      </>}>
      {body && <p className="dlg-msg">{body}</p>}
    </Dialog>
  );
}

export type PromptOptions = {
  title: string;
  body?: ReactNode;
  /** what's in the box to start with */
  value?: string;
  placeholder?: string;
  /** the field's name ("Folder name") */
  label?: string;
  yes?: string;
  no?: string;
  /** "password": a password (or a PIN) is asked for: dots while typing, a Show button beside it, nothing selected and
   *  no saved password filled in (PasswordInput). What's typed goes back to the caller as it would from a text box. */
  type?: "text" | "password";
  /** a password field's autocomplete: "off" by default; "new-password" when the password is being set */
  autoComplete?: string;
};

function PromptDialog({ title, body, value = "", placeholder, label, yes = "OK", no = "Cancel", type = "text", autoComplete, onDone }: PromptOptions & { onDone: (v: string | null) => void }) {
  const [text, setText] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const form = useId();
  useEffect(() => { if (type !== "password") input.current?.select(); }, []);
  return (
    <Dialog title={title} onClose={() => onDone(null)} keepOnOutside={text !== value}
      footer={<>
        <Button kind="ghost" onClick={() => onDone(null)}>{no}</Button>
        <Button kind="primary" type="submit" form={form}>{yes}</Button>
      </>}>
      <form id={form} className="dlg-prompt" onSubmit={(e) => { e.preventDefault(); onDone(text); }}>
        {body && <p className="dlg-msg">{body}</p>}
        {type === "password"
          ? <PasswordInput ref={input} data-autofocus="" label={label ?? title} autoComplete={autoComplete} placeholder={placeholder} value={text} onChange={setText} />
          : <input ref={input} data-autofocus className="input" aria-label={label ?? title} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} />}
      </form>
    </Dialog>
  );
}

// One host for the asked questions, drawn in a root of its own the first time one is asked, so a question can be asked
// from anywhere (a view, an add-on's own screen, a plain function) without each screen rendering a holder for it.
type Ask = { id: number; kind: "confirm"; o: ConfirmOptions; done: (v: boolean) => void }
  | { id: number; kind: "prompt"; o: PromptOptions; done: (v: string | null) => void };
let asks: Ask[] = [];
let seq = 0;
const listeners = new Set<() => void>();
let mounted = false;
function mount() {
  if (mounted || typeof document === "undefined") return;
  mounted = true;
  const host = document.createElement("div");
  host.className = "dlg-host";
  document.body.appendChild(host);
  createRoot(host).render(<AskHost />);
}
function AskHost() {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return <>{asks.map((a) => a.kind === "confirm"
    ? <ConfirmDialog key={a.id} {...a.o} onYes={() => finish(a, true)} onNo={() => finish(a, false)} />
    : <PromptDialog key={a.id} {...a.o} onDone={(v) => finish(a, v)} />)}</>;
}
function finish(a: Ask, v: boolean | string | null) {
  asks = asks.filter((x) => x !== a);
  listeners.forEach((f) => f());
  (a.done as (v: boolean | string | null) => void)(v);
}
function ask<T>(make: (id: number, done: (v: T) => void) => Ask): Promise<T> {
  mount();
  return new Promise<T>((resolve) => {
    asks = [...asks, make(++seq, resolve)];
    listeners.forEach((f) => f());
  });
}

/** Ask a yes/no question in the OS's own dialog: `if (!(await confirm({ title: "Delete this for good?", yes: "Delete",
 *  danger: true }))) return;`. Resolves true for the yes, false for Cancel, Escape or the dark area. */
export function confirmBox(o: ConfirmOptions): Promise<boolean> {
  return ask<boolean>((id, done) => ({ id, kind: "confirm", o, done }));
}
/** Ask for one line of text: resolves to what was typed, or null when they cancelled. */
export function promptBox(o: PromptOptions): Promise<string | null> {
  return ask<string | null>((id, done) => ({ id, kind: "prompt", o, done }));
}
/** In a component: `const confirm = useConfirm();` then `await confirm({ … })` (see confirmBox). */
export function useConfirm() { return useCallback(confirmBox, []); }
/** In a component: `const prompt = usePrompt();` then `const name = await prompt({ title: "Rename", value: old })`. */
export function usePrompt() { return useCallback(promptBox, []); }
