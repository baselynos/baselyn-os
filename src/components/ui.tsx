import { outsideMarkdown } from "../lib/outside-markdown.ts";
import { Children, cloneElement, isValidElement, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Circle, Eye, EyeOff, Minus, MoreHorizontal, X } from "lucide-react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { AGENT_PICTURE, INSTANCE, SKIN, STOCK } from "../lib/instance";
import { agentPictureUrl } from "../lib/api";
import { fenceLanguage } from "../lib/chat-extras";
import { CHANNEL_RENDER, webHref } from "../lib/channels";
import { LogoLoader } from "./Logo";
import { closeMenu, layerHost, openMenuFrom, useMenuOpenFrom, type MenuItem } from "./ContextMenu";
import { placeNear, pointBox, type Box, type Prefer } from "./place";
import { closeupOf, closeupStyle } from "../lib/crew-closeup";

export function Portrait({ id, name, size = "md", working, local }: { id: string; name: string; size?: "sm" | "md" | "lg"; working?: boolean; local?: boolean }) {
  // a skin's own picture of this agent (skin.json "portraits"); the five crew portraits are the owner's crew, on his OS only
  // the owner's own picture of their agent (Settings → Appearance), then a skin's own picture of this agent
  const own = (id === INSTANCE.agentId ? agentPictureUrl(AGENT_PICTURE) : null) ?? SKIN?.portraits?.[id];
  // an agent with no picture on someone else's OS gets the tinted initial the local builders have (white is for art)
  const cls = `portrait ${size === "md" ? "" : size} ${working ? "working" : ""} ${local || (!STOCK && !own) ? "local" : ""}`;
  if (own) return <div className={cls}><img src={own} alt="" /></div>;
  // the stock crew picture zoomed to head and shoulders (src/lib/crew-closeup.ts: the phone line sends the same closeup)
  const closeup = STOCK ? closeupOf(id) : null;
  return (
    <div className={cls}>
      {closeup ? (
        <img src={`/bots/${id}.png`} alt="" style={closeupStyle(closeup)} />
      ) : (
        <span className="initial">{name.charAt(0)}</span>
      )}
    </div>
  );
}

export const STATUS_LABEL: Record<string, string> = {
  working: "Working", waiting: "Waiting", available: "Idle", online: "Idle", blocked: "Blocked", error: "Error", offline: "Offline",
};

export function StatusDot({ status }: { status: string }) {
  return <span className={`dot ${status === "online" ? "available" : status}`} title={STATUS_LABEL[status] ?? status} />;
}

/* ── The shared parts every screen and add-on is built from (AGENTS.md "UI rules"). Each one draws the OS's existing
   classes and nothing else, so a skin reaches it through the tokens (docs/SKINS.md) and test/ui-guard.test.ts can tell
   a screen that draws its own. ── */

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** A scrolling page's header: the title (the area or the thing open, Title Case) and the page's actions at its right
 *  (they wrap under it on a phone). `help` is what the page is for: it waits behind the title (Help.tsx) and never takes
 *  a line of its own. `sub` is one line of state ("2 need you"), always on screen. Sizes come from --title-size;
 *  `compact` (a page inside a panel, a side list's page) draws the title at --tool-title-size.
 *  A page that comes up, or turns into another one, starts at its top: a section opened from a scrolled one never opens
 *  halfway down. A title that changes by itself (a greeting) is given as an element, and never moves the page. */
export function PageHead({ chips, title, help, sub, actions, back, compact }: {
  chips?: ReactNode; title: ReactNode; help?: ReactNode; sub?: ReactNode; actions?: ReactNode; back?: ReactNode; compact?: boolean;
  /** @deprecated drawn nowhere since the clean look: the title says where you are */
  kicker?: ReactNode;
}) {
  const head = useRef<HTMLElement>(null);
  const name = typeof title === "string" ? title : "";
  useLayoutEffect(() => {
    const page = compact ? null : head.current?.closest<HTMLElement>(".editor");
    // only the page's own header: one further down (a thing opened inside the page) leaves it where it is
    if (page && page.querySelector(".page-head") === head.current) page.scrollTop = 0;
  }, [name, compact]);
  return (
    <header ref={head} className={cx("page-head", compact && "compact")}>
      {back && <div className="page-back">{back}</div>}
      <div className="page-head-row">
        <div className="page-name">
          <h1 className="page-title">{title}</h1>
          {help && <p className="page-sub help">{help}</p>}
        </div>
        {chips && <div className="page-chips">{chips}</div>}
        {actions && <div className="page-actions">{actions}</div>}
      </div>
      {sub && <p className="page-sub">{sub}</p>}
    </header>
  );
}

/** A full-height tool's header (Library, Studio, a chat): its title at the left, then whatever `children` are
 *  (search, filters, buttons) at the right, as the header's own items. `lead` goes before the title (a Back button);
 *  `sub` is one quiet line under the title (who's in a chat, a status). Its sides are --gutter-tool; its title is
 *  --tool-title-size. */
export function ToolHead({ title, sub, lead, className, children }: { /** @deprecated drawn nowhere (PageHead) */ kicker?: ReactNode; title?: ReactNode; sub?: ReactNode; lead?: ReactNode; className?: string; children?: ReactNode }) {
  return (
    <div className={cx("studio-top tool-head", className)}>
      {lead}
      {(title || sub) && <div className="tool-head-title">
        {title && <h1 className="display tool-title">{title}</h1>}
        {sub && <p className="tool-sub">{sub}</p>}
      </div>}
      <div className="grow" />
      {children}
    </div>
  );
}

/** A section's header: its name, with what goes at its right. The words are a heading (h2, or h3 inside a section) so a screen reader gets the page's outline. With `onToggle` the words fold the
 *  section away (a FoldButton inside the heading; `open` says whether it's open, `controls` names what it folds). */
export function Sec({ label, help, right, level = 2, open, onToggle, controls }: {
  /** @deprecated drawn nowhere: sections aren't numbered */
  num?: string; label: ReactNode;
  /** what the section is, when its name isn't enough: it waits behind the name (Help.tsx). Never a state or a warning. */
  help?: ReactNode; right?: ReactNode; level?: 2 | 3; open?: boolean; onToggle?: (open: boolean) => void; controls?: string;
}) {
  const H = level === 3 ? "h3" : "h2";
  return (
    <div className="sec">
      <H className="sec-h">
        {onToggle ? <FoldButton open={open !== false} onToggle={onToggle} label={label} controls={controls} /> : <span className="label">{label}{help && <span className="help">{help}</span>}</span>}
      </H>
      {right && <span className="right">{right}</span>}
    </div>
  );
}

/** A whole area or panel with nothing in it: a short title, one plain line of what to do, and an optional next step. */
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="display">{title}</div>
      {children && <div className="empty-body">{children}</div>}
      {action && <div className="empty-act">{action}</div>}
    </div>
  );
}

/** "Nothing here" inside a list or a panel (one quiet line, not a whole Empty). */
export function EmptyLine({ children }: { children: ReactNode }) {
  return <div className="empty-line">{children}</div>;
}

/** Loading: the OS's loader over one line ("Opening the kitchen…"). An error is a `.banner.alert` with Try again. */
export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="empty" role="status">
      <LogoLoader size={40} title={label} />
      <div className="empty-body">{label}</div>
    </div>
  );
}

// "⌘⇧Z" → "Meta+Shift+Z Control+Shift+Z": a shortcut as written in a tooltip, as aria-keyshortcuts says it (⌘ is also
// Ctrl off a Mac). undefined for what it can't read (it's then only in the tooltip).
const KEY_MODS: Record<string, string> = { "⌃": "Control", "⌥": "Alt", "⇧": "Shift", "⌘": "Meta" };
const KEY_NAMES: Record<string, string> = { "↵": "Enter", "⏎": "Enter", "⌫": "Backspace", "⌦": "Delete", Esc: "Escape", "←": "ArrowLeft", "→": "ArrowRight", "↑": "ArrowUp", "↓": "ArrowDown", Space: "Space", Tab: "Tab" };
export function ariaKeys(glyphs: string): string | undefined {
  let rest = glyphs.trim();
  const mods = new Set<string>();
  while (rest && KEY_MODS[rest[0]]) { mods.add(KEY_MODS[rest[0]]); rest = rest.slice(1); }
  const key = KEY_NAMES[rest] ?? (/^[A-Za-z0-9]$/.test(rest) ? rest.toUpperCase() : /^F\d{1,2}$/.test(rest) ? rest : null);
  if (!key) return undefined;
  // modifiers in one order (Control, Alt, Shift, Meta); a ⌘ shortcut is said twice: Meta on a Mac, Control elsewhere
  const say = (set: Set<string>) => [...Object.values(KEY_MODS).filter((m) => set.has(m)), key].join("+");
  if (!mods.has("Meta") || mods.has("Control")) return say(mods);
  const other = new Set([...mods].map((m) => (m === "Meta" ? "Control" : m)));
  return `${say(mods)} ${say(other)}`;
}
const keyTitle = (label: string, keys?: string) => (keys ? `${label} (${keys})` : label);

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** primary: the one main action of its region (yellow). ghost: quiet, Cancel, Back. danger: a final destructive step
   *  (red); a row's Remove is `kind="ghost" danger`. */
  kind?: "default" | "primary" | "ghost" | "danger";
  /** sm: inside a row, a card or a toolbar. lg: a big standalone action (a clock, a kiosk page). Sizes are tokens. */
  size?: "sm" | "md" | "lg";
  danger?: boolean;
  /** a toggle: sets aria-pressed and the pressed look */
  pressed?: boolean;
  /** how pressed looks when it isn't the yellow outline. solid: the picked one of a row of filters (as in a Seg);
   *  ok: a yes he gave; plain: a quiet fill */
  pressedLook?: "solid" | "ok" | "plain";
  icon?: ReactNode;
  /** its keyboard shortcut as a tooltip writes it ("⌘F"): in the tooltip after the title, and in aria-keyshortcuts;
   *  never in the button's name */
  keys?: string;
  children?: ReactNode;
  ref?: React.Ref<HTMLButtonElement>;
};
/** The one button. Outputs `.btn` with its kind and size; everything else is a normal <button>'s. */
export function Button({ kind = "default", size = "md", danger, pressed, pressedLook, icon, keys, className, type = "button", children, title, ...rest }: ButtonProps) {
  return (
    <button {...rest} type={type} aria-pressed={pressed} title={keys && title ? keyTitle(title, keys) : title} aria-keyshortcuts={keys ? ariaKeys(keys) : undefined} className={cx("btn", kind !== "default" && kind, size !== "md" && size, danger && kind !== "danger" && "danger", pressed && "on", pressed && pressedLook && `on-${pressedLook}`, className)}>
      {icon}{children}
    </button>
  );
}

/** An icon-only button. `label` is required: it's the button's name for a screen reader and its tooltip.
 *  `tone="danger"`: it deletes or removes (red icon). `size="lg"`: a primary control on its own (a play button): 36
 *  square on a computer, 44 at phone width; `size="xl"`: a media player's transport (Previous, Play, Next): 52. The
 *  default is the 24 of a toolbar or a row. `round`: a circle whatever the skin's corners (a player's buttons).
 *  `pressed` (a toggle that's on: Bold, Mirror, Loop): aria-pressed, the accent icon on a quiet filled ground. */
export function IconButton({ label, icon, pressed, tone, size, round, keys, className, type = "button", title, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  label: string; icon: ReactNode; pressed?: boolean; tone?: "danger"; size?: "md" | "lg" | "xl"; round?: boolean;
  /** its keyboard shortcut as a tooltip writes it ("⌘Z"): the tooltip says "Undo (⌘Z)", aria-keyshortcuts says it to a
   *  screen reader, and the name stays "Undo" */
  keys?: string; ref?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <button {...rest} type={type} aria-label={label} title={keyTitle(title ?? label, keys)} aria-keyshortcuts={keys ? ariaKeys(keys) : undefined} aria-pressed={pressed} className={cx("icon-btn", pressed && "on", tone === "danger" && "danger", size === "lg" && "lg", size === "xl" && "xl", round && "round", className)}>{icon}</button>
  );
}

/** One control made of two buttons: the action (`label`, `icon`, `onClick`: New slide) and the arrow beside it that opens
 *  its choices (`menuLabel`, `items`: Pick the new slide's layout). Each half is a named icon button; the arrow says it
 *  opens a menu and whether it's open, and the menu is Menu's (keys, a sheet on a phone, the focus back). `pressed`
 *  and `disabled` are the action's; `onMouseDown` goes to both (an editor's toolbar keeps its selection). For one
 *  button that only opens a list (Insert ▾) use `<Menu caret icon=…>`. */
export function SplitButton({ label, icon, onClick, menuLabel, items, title, pressed, disabled, menuDisabled, onMouseDown, className }: {
  label: string; icon: ReactNode; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; menuLabel: string; items: MenuItem[] | (() => MenuItem[]);
  title?: string; pressed?: boolean; disabled?: boolean; menuDisabled?: boolean; onMouseDown?: (e: React.MouseEvent<HTMLButtonElement>) => void; className?: string;
}) {
  return (
    <span className={cx("split-btn", className)} role="group" aria-label={label}>
      <IconButton label={label} title={title} icon={icon} pressed={pressed} disabled={disabled} onMouseDown={onMouseDown} onClick={onClick} />
      <Menu label={menuLabel} items={items} title={label} disabled={disabled || menuDisabled} onMouseDown={onMouseDown} className="split-arrow" icon={<ChevronDown size={11} />} />
    </span>
  );
}

/** An action that reads as a link (Show more, Edit). With `href` it's a real link. */
export function LinkButton({ href, className, children, ...rest }: (Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { href?: undefined }
  | Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "children"> & { href: string }) & { children: ReactNode }) {
  if (href !== undefined) return <a {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)} href={href} className={cx("link-btn", className)}>{children}</a>;
  return <button type="button" {...(rest as ButtonHTMLAttributes<HTMLButtonElement>)} className={cx("link-btn", className)}>{children}</button>;
}

/** Arrow keys, Home and End move between the buttons of a group (tabs, a segmented control), as a screen reader expects. */
function roving(e: ReactKeyboardEvent<HTMLElement>, select: boolean) {
  const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
  if (!keys.includes(e.key)) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > button:not(:disabled)")];
  const at = all.indexOf(document.activeElement as HTMLButtonElement);
  if (!all.length) return;
  e.preventDefault();
  const next = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1
    : (at + (e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1) + all.length) % all.length;
  all[next].focus();
  if (select) all[next].click();
}

type Option<T extends string> = { id: T; label: ReactNode; title?: string; disabled?: boolean };
/** Pick one of 2–5 values (a mode, a filter, Dark / Light / System). For on/off use Switch; to switch a page's sections
 *  use Tabs. */
export function Seg<T extends string>({ value, options, onChange, label, disabled, big, className }: {
  value: T; options: readonly Option<T>[]; onChange: (v: T) => void; label?: string; disabled?: boolean; big?: boolean; className?: string;
}) {
  return (
    <div className={cx("seg", big && "big", className)} role="radiogroup" aria-label={label} onKeyDown={(e) => roving(e, true)}>
      {options.map((o, i) => {
        const on = value === o.id;
        const reach = on || (i === 0 && !options.some((x) => x.id === value)); // (Tab lands on the picked one, or the first)
        return <button key={o.id} type="button" role="radio" aria-checked={on} tabIndex={reach ? 0 : -1} title={o.title}
          className={on ? "on" : ""} disabled={disabled || o.disabled} onClick={() => { if (!on) onChange(o.id); }}>{o.label}</button>;
      })}
    </div>
  );
}

/** A tab's count: a small chip beside its name ("Checks 3"), 99+ past 99; `countNew` (something unread) in the accent.
 *  A screen reader hears `countLabel` ("3 open"), or the number. Nothing at 0. */
export type TabCount = { count?: number; countLabel?: string; countNew?: boolean };
export function TabCountChip({ count, countLabel, countNew }: TabCount) {
  if (!count || count < 0) return null;
  return <><span className={cx("chip ptabs-count", countNew ? "signal" : "quiet")} aria-hidden="true">{count > 99 ? "99+" : count}</span><span className="sr-only">{` (${countLabel ?? count})`}</span></>;
}

/** Switch between a page's sections (Overview / Files / Settings). Selected = the yellow underline. Each tab may carry a
 *  `count` (TabCount); `ref` is the strip's (to scroll it, to fade its edges). `flush`: no room of its own above and under
 *  it (a toolbar, a bar of filters). In a `.panel-head` or a dialog's head it is flush by itself and its underline sits
 *  on the head's bottom line. */
export function Tabs<T extends string>({ value, items, onChange, label, className, flush, ref }: {
  value: T; items: readonly (Option<T> & TabCount & { badge?: ReactNode })[]; onChange: (v: T) => void; label?: string; className?: string; flush?: boolean; ref?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div ref={ref} className={cx("ptabs", flush && "flush", className)} role="tablist" aria-label={label} onKeyDown={(e) => roving(e, true)}>
      {items.map((t, i) => {
        const on = value === t.id;
        const reach = on || (i === 0 && !items.some((x) => x.id === value));
        return <button key={t.id} type="button" role="tab" aria-selected={on} tabIndex={reach ? 0 : -1} title={t.title}
          className={on ? "on" : ""} disabled={t.disabled} onClick={() => { if (!on) onChange(t.id); }}>{t.label}<TabCountChip count={t.count} countLabel={t.countLabel} countNew={t.countNew} />{t.badge}</button>;
      })}
    </div>
  );
}

/** Every on/off setting. `label` names what it turns on ("Answer every message"); the state is read out with it. */
export function Switch({ checked, onChange, label, disabled, waits, title, className }: {
  checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean; waits?: boolean; title?: string; className?: string;
}) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} title={title} disabled={disabled}
      className={cx("switch", checked && "on", waits && "waits", className)} onClick={() => onChange(!checked)}><span /></button>
  );
}

/** A labelled field: the label over the control, a hint under it. Put an .input, .select or .textarea inside.
 *  `error` (what's wrong, in plain words): the control gets the red edge (aria-invalid) and the words under it, tied to
 *  it (aria-describedby) and read out once when they appear (role="alert"). Its name stays the label alone.
 *  `group`: more than one control under the one name (ticks, a Seg, a box with its own button). A <label> can name only
 *  one, and pressing its words would press the first; each control inside needs its own name. */
export function Field({ label, hint, error, group, className, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; group?: boolean; className?: string; children: ReactNode }) {
  const id = useId();
  const ids = { label: `${id}l`, hint: `${id}h`, error: `${id}e` };
  let control = children;
  const only = error && !group && Children.count(children) === 1 && isValidElement(children) ? children as ReactElement<Record<string, unknown>> : null;
  if (only) {
    const p = only.props;
    control = cloneElement(only, {
      "aria-invalid": true,
      "aria-describedby": [p["aria-describedby"], ids.error, hint ? ids.hint : null].filter(Boolean).join(" "),
      // (the label's words alone: the error and the hint inside this <label> would otherwise be read as its name too)
      ...(p["aria-label"] || p["aria-labelledby"] ? {} : { "aria-labelledby": ids.label }),
    });
  }
  const inside = (
    <>
      <span className="label" id={error || group ? ids.label : undefined}>{label}</span>
      {control}
      {hint && <span className="field-hint" id={error || group ? ids.hint : undefined}>{hint}</span>}
      {error && <span className="field-error" id={ids.error} role="alert">{error}</span>}
    </>
  );
  if (!group) return <label className={cx("field", className)}>{inside}</label>;
  return (
    <div role="group" className={cx("field", className)} aria-labelledby={ids.label}
      aria-describedby={[error ? ids.error : null, hint ? ids.hint : null].filter(Boolean).join(" ") || undefined}>{inside}</div>
  );
}

/** A small tag (a state, a count, a kind). `tone`: alert (wrong, blocked), signal (needs you), ok (on, linked,
 *  passed), solid, quiet. Draws the shared .chip; a view never re-colours one. */
export function Chip({ tone, title, className, children }: { tone?: "alert" | "signal" | "ok" | "solid" | "quiet"; title?: string; className?: string; children: ReactNode }) {
  return <span className={cx("chip", tone, className)} title={title}>{children}</span>;
}

/** A check's result or a tick, read only: the icon and its words side by side, never colour alone. `state`: "pass"
 *  (ticked), "fail", "mixed" (some of them), "" (the empty box: not yet). `label` replaces the words ("Linked");
 *  `disabled` dims it (a check that doesn't apply). Checks and a connected project's checks use it. */
export type CheckMarkState = "" | "pass" | "fail" | "mixed";
const CHECK_MARKS: Record<CheckMarkState, [string, typeof Check]> = { pass: ["Passed", Check], fail: ["Failed", X], mixed: ["Some", Minus], "": ["Not yet", Circle] };
export function CheckMark({ state, label, disabled, className }: { state: CheckMarkState; label?: ReactNode; disabled?: boolean; className?: string }) {
  const [words, Icon] = CHECK_MARKS[state] ?? CHECK_MARKS[""];
  return <span className={cx("check-mark", state || "open", disabled && "off", className)} aria-disabled={disabled || undefined}><Icon size={12} aria-hidden="true" />{label ?? words}</span>;
}

/** The chevron and the words that fold a section or a side list away and back. `open` is its state (aria-expanded);
 *  `controls`: the id of what it folds; `count`: a number at its right. `quiet`: the small mono heading of a side list's
 *  group (Channels' sections); the default is a side panel section's heading. `depth` (0, 1, 2…): a folder in a file
 *  list, a row in the list's own words, set in by its depth (a disclosure, not an ARIA tree: its files have their own
 *  buttons, which a tree item can't hold). */
export function FoldButton({ open, onToggle, label, count, controls, quiet, depth, title, className }: {
  open: boolean; onToggle: (open: boolean) => void; label: ReactNode; count?: ReactNode; controls?: string; quiet?: boolean; depth?: number; title?: string; className?: string;
}) {
  const tree = depth !== undefined;
  return (
    <button type="button" className={cx("fold-btn", quiet && "quiet", tree && "tree", className)} aria-expanded={open} aria-controls={controls} title={title}
      style={tree ? { ["--depth" as string]: depth } : undefined} onClick={() => onToggle(!open)}>
      <ChevronDown size={quiet || tree ? 12 : 13} className="fold-chev" aria-hidden="true" />
      <span className={quiet || tree ? "fold-label" : "label fold-label"}>{label}</span>
      {count !== undefined && count !== null && <span className="fold-count">{count}</span>}
    </button>
  );
}

/** What a Popover opens from: the element (focus goes back to it), or a point / one line of text (a caret, a right-click). */
export type PopoverAnchor = Element | { x: number; y: number; h?: number };
const isElement = (a: unknown): a is Element => typeof Element !== "undefined" && a instanceof Element;
const anchorBox = (a: PopoverAnchor): Box => {
  if (isElement(a)) { const r = a.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; }
  return pointBox(a.x, a.y, a.h ?? 0);
};
const FOCUSABLE = "button:not(:disabled), [href], input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1']), [contenteditable='true']";

/** A box that floats beside what opened it: under it (above when there's no room), on the menu layer and inside an open
 *  dialog when it opened from one. Escape and a press outside close it; focus goes back to the opener. On a phone it's a
 *  sheet from the bottom over a dim page (`sheet={false}`: one that follows a caret stays beside it, the keyboard would
 *  hide a sheet). `focus`: it takes the focus when it opens (its first control); off, the focus stays where it is (an
 *  editor keeps its caret, and a press inside doesn't take it). For a list of actions use Menu. */
export function Popover({ anchor, onClose, label, width = 300, align = "start", prefer = "below", focus = false, sheet = true, keep, role = "dialog", className, children }: {
  anchor: PopoverAnchor; onClose: () => void; label?: string;
  /** a number: that wide (at most the window less 16), up to 420 tall. "fit": as wide as what's in it (its className's
   *  max-width, at most the window less 16) and as tall as the room there is: a small form, not a picker */
  width?: number | "fit"; align?: "start" | "end";
  /** where it would rather go: under the anchor, above it, or beside it (place.ts Prefer); it flips when there's no room */
  prefer?: Prefer; focus?: boolean; sheet?: boolean;
  keep?: (t: EventTarget | null) => boolean; role?: "dialog" | "menu" | "listbox" | "group"; className?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const [asSheet, setAsSheet] = useState(false);
  const live = useRef({ onClose, keep });
  live.current = { onClose, keep };
  const box = anchorBox(anchor);
  const opener = isElement(anchor) ? anchor : null;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const phone = sheet && typeof matchMedia !== "undefined" && matchMedia("(max-width: 700px)").matches;
    setAsSheet(phone);
    if (phone) return setPos({ left: 0, top: 0, maxHeight: 0 });
    const fit = width === "fit";
    const w = fit ? el.offsetWidth : Math.min(width, innerWidth - 16);
    const p = placeNear(box, { width: w, height: el.offsetHeight }, { width: innerWidth, height: innerHeight }, align, 6, 8, prefer);
    setPos({ left: p.left, top: p.top, maxHeight: fit ? Math.max(160, p.maxHeight) : Math.min(420, Math.max(160, p.maxHeight)) });
  }, [box.left, box.top, box.right, box.bottom, width, align, prefer, sheet]);
  // focus in (and back out to the opener, or to where it was, when it closes)
  useEffect(() => {
    const back = (opener as HTMLElement | null) ?? (document.activeElement as HTMLElement | null);
    if (focus) ref.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
    return () => { if ((focus || ref.current?.contains(document.activeElement)) && back?.isConnected) back.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || opener?.contains(t) || live.current.keep?.(e.target)) return;
      live.current.onClose();
    };
    // (capture: it closes before a dialog or a side panel under it hears the Escape)
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); live.current.onClose(); } };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", down, true); document.removeEventListener("keydown", key, true); };
  }, [opener]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <>
      {asSheet && <div className="popover-scrim" aria-hidden="true" />}
      <div ref={ref} className={cx("popover", asSheet && "sheet", className)} role={role} aria-label={label}
        style={asSheet ? { visibility: pos ? "visible" : "hidden" } : { width: width === "fit" ? "max-content" : Math.min(width, innerWidth - 16), left: pos?.left ?? -9999, top: pos?.top ?? -9999, maxHeight: pos?.maxHeight, visibility: pos ? "visible" : "hidden" }}
        onMouseDown={(e) => { if (!focus && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) e.preventDefault(); }}>
        {children}
      </div>
    </>,
    layerHost(opener),
  );
}

/** A button that opens a list of actions (MenuItem: label, icon, hint, danger, disabled, on, note; "sep" between
 *  groups). With no `text` it's an icon button named `label` (a ⋯ by default); with `text` a Button with those words.
 *  The list opens under it (above when there's no room), is worked with the arrows, Home, End, Enter and Escape, closes
 *  on a press outside, gives the focus back, and is a sheet from the bottom on a phone. `items` may be a function, read
 *  when it opens (it may return null: nothing opens). `title`: a heading over the list. `prefer`: "above" (above
 *  first: a composer at the bottom of the window) or "beside" (at its right: a side rail). `caret`: an icon button
 *  that shows its down arrow after the icon (a toolbar's Insert ▾), a Button after its words. `pressed`: the button is also a state that's on
 *  (Table, while the caret is in one). `onMouseDown`: an editor's toolbar swallows it to keep its selection. The same
 *  list is the right-click menu: openMenu(e, items). */
export function Menu({ label, items, text, icon, title, align = "start", prefer, caret, pressed, kind, size, disabled, onMouseDown, className }: {
  /** the button's name (an icon button's), or its tooltip when it has `text` */
  label: string; items: MenuItem[] | (() => MenuItem[] | null); text?: ReactNode; icon?: ReactNode; title?: string; align?: "start" | "end";
  prefer?: Prefer; caret?: boolean; pressed?: boolean;
  kind?: "default" | "primary" | "ghost"; size?: "sm" | "md" | "lg"; disabled?: boolean; onMouseDown?: (e: React.MouseEvent<HTMLButtonElement>) => void; className?: string;
}) {
  const [el, setEl] = useState<HTMLButtonElement | null>(null);
  const open = useMenuOpenFrom(el);
  const toggle = (b: HTMLButtonElement) => {
    if (open) return closeMenu();
    const list = typeof items === "function" ? items() : items;
    if (list) openMenuFrom(b, list, title, align, prefer);
  };
  const common = { ref: setEl, disabled, onMouseDown, "aria-haspopup": "menu" as const, "aria-expanded": open, onClick: (e: React.MouseEvent<HTMLButtonElement>) => toggle(e.currentTarget) };
  if (text === undefined) return <IconButton {...common} className={cx(caret && "caret", className)} pressed={pressed} label={label}
    icon={caret ? <>{icon ?? <MoreHorizontal size={14} />}<ChevronDown size={11} className="caret-chev" aria-hidden="true" /></> : icon ?? <MoreHorizontal size={14} />} />;
  return <Button {...common} className={className} pressed={pressed} kind={kind} size={size} icon={icon} title={label === text ? undefined : label}>{text}{caret && <ChevronDown size={14} className="caret-chev" aria-hidden="true" />}</Button>;
}

/** A password (or a PIN, a code) being typed: dots while typing, and a named button at its end that shows it and hides
 *  it again. `autoComplete` defaults to "off" (a file's or a service's password isn't this site's sign-in, so the
 *  browser mustn't fill a saved one in); "new-password" when one is being set, "current-password" for a real sign-in.
 *  Shown, it's still this field: nothing is copied anywhere. Put it in a Field, or give it a `label`. */
export function PasswordInput({ value, onChange, label, autoComplete = "off", placeholder, disabled, autoFocus, className, id, ref, ...aria }: {
  value: string; onChange: (v: string) => void; label?: string; autoComplete?: string; placeholder?: string; disabled?: boolean; autoFocus?: boolean;
  className?: string; id?: string; ref?: React.Ref<HTMLInputElement>; "aria-describedby"?: string; "aria-invalid"?: boolean; "aria-labelledby"?: string; "data-autofocus"?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <span className={cx("pw-field", className)}>
      <input {...aria} ref={ref} id={id} className="input" type={shown ? "text" : "password"} value={value} onChange={(e) => onChange(e.target.value)}
        aria-label={label} placeholder={placeholder} disabled={disabled} autoFocus={autoFocus}
        autoComplete={autoComplete} spellCheck={false} autoCapitalize="off" autoCorrect="off" />
      <IconButton label={shown ? "Hide the password" : "Show the password"} pressed={shown} disabled={disabled}
        icon={shown ? <EyeOff size={14} /> : <Eye size={14} />} onClick={() => setShown((v) => !v)} />
    </span>
  );
}

// Copy text anywhere in the OS: every Copy button uses this (never navigator.clipboard itself, which only exists on
// https/localhost: the OS is also opened over plain http on the LAN, 192.168.50.13:3000). True only when it copied, so say
// what to do when it's false.
export async function copyText(text: string) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch {}
  return copyByHand(text);
}
/** The way without navigator.clipboard: a hidden text box, selected and copied. While a modal dialog is open everything
 *  outside it is inert: a box there can't be selected, and the browser said it copied when it had copied nothing. So the
 *  box goes where the focus can reach it (the dialog in use, else any other open one, else the page), and only the
 *  browser's own copy event from that box counts as copied. Focus and selection go back as they were. */
function copyByHand(text: string) {
  const had = document.activeElement as HTMLElement | null, picked = window.getSelection();
  const ranges = picked ? Array.from({ length: picked.rangeCount }, (_, i) => picked.getRangeAt(i)) : [];
  const modals = [...document.querySelectorAll<HTMLElement>("dialog:modal")].reverse();
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.readOnly = true;
  ta.setAttribute("aria-hidden", "true");
  ta.style.cssText = "position:fixed;top:-1000px;opacity:0;font-size:16px";
  let ok = false;
  ta.addEventListener("copy", (e) => {
    e.stopPropagation(); // (an editor's own copy handling isn't for this)
    if (!e.clipboardData) return;
    e.clipboardData.setData("text/plain", text);
    e.preventDefault();
    ok = true;
  });
  for (const home of new Set([had?.closest<HTMLElement>("dialog:modal"), ...modals, document.body])) {
    if (!home) continue;
    home.appendChild(ta);
    ta.focus({ preventScroll: true });
    if (document.activeElement !== ta) continue;
    ta.setSelectionRange(0, text.length);
    try { document.execCommand("copy"); } catch {}
    break;
  }
  ta.remove();
  if (had?.isConnected && had !== document.body) had.focus({ preventScroll: true });
  if (picked && ranges.length) { picked.removeAllRanges(); for (const r of ranges) picked.addRange(r); }
  return ok;
}
// Copy text that's still on its way (a fetch): Safari copies only inside the tap, so the clipboard is promised the text
// at once and gets it when it lands. Without that (plain http, an older browser), copied once it's here.
export async function copyLater(text: Promise<string>) {
  try {
    if (window.isSecureContext && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })]);
      return true;
    }
  } catch {}
  return copyText(await text);
}

// What Markdown may draw. Every caller shows text an agent, a web page or a file wrote (crew replies, rooms, documents,
// schedules, file previews), straight into the OS's own page, so it may not restyle or imitate the OS around it: no
// <style>, no style="", no id, no class but the language-… marked puts on a code block (a reply could otherwise make a
// real CHOICE: button read as something else, or draw a fake one), and no forms or other live HTML. The one input kept
// is marked's own task-list box: a disabled checkbox, nothing else about it. Table alignment (align="…") stays.
// Plain HTML only (DOMPurify's html profile): no SVG and no MathML, which carry their own drawing and styling. No media
// players (audio, video and their parts: a reply's pictures, video and sound come through MEDIA: lines instead), no
// image maps, no marquee, no <base>/<link>/<meta>, and no presentational attributes that paint (background, bgcolor,
// color, face) or data-* ones the OS's own styles could pick up. Pictures stay. Losing in-page id/name anchors is accepted.
const MD_FORBID_TAGS = ["style", "form", "button", "select", "textarea", "option", "optgroup", "datalist", "dialog", "iframe", "frame", "frameset",
  "object", "embed", "applet", "link", "meta", "base", "template", "slot", "fieldset", "legend", "label", "output", "meter", "progress",
  "audio", "video", "source", "track", "picture", "map", "area", "marquee", "blink", "canvas"];
const MD_FORBID_ATTR = ["style", "id", "class", "name", "form", "formaction", "popover", "popovertarget", "popovertargetaction", "tabindex", "accesskey", "contenteditable", "draggable",
  "background", "bgcolor", "color", "face", "usemap", "ismap"];
// its own instance, so these hooks touch nothing else the OS sanitizes
let mdPurify: ReturnType<typeof DOMPurify> | null = null;
// `webOnly` (a channel's posts and replies, src/lib/channels.ts CHANNEL_RENDER): nothing that fetches is drawn, however
// the Markdown spelled it (a picture by reference parses to the same <img>), and a link goes to a web address or is
// only its words. Set for the length of one sanitize call (it's synchronous): the hooks below read it.
let mdWebOnly = false;
// marked's task-list box: <input checked="" disabled="" type="checkbox"> first in an <li>
const mdTask = (el: Element) => el.getAttribute("type") === "checkbox" && el.hasAttribute("disabled") && el.parentElement?.tagName === "LI" && el.parentElement.firstElementChild === el;
function sanitizeMarkdownHtml(html: string, webOnly = false) {
  if (!mdPurify) {
    const p = (mdPurify = DOMPurify(window));
    p.addHook("uponSanitizeElement", (node, data) => {
      if (data.tagName === "input" && !mdTask(node as Element)) (node as Element).remove(); // any other input goes
    });
    p.addHook("afterSanitizeAttributes", (node) => {
      const el = node as Element;
      if (mdWebOnly) {
        for (const a of CHANNEL_RENDER.dropAttrs) el.removeAttribute(a);
        if (el.hasAttribute("href")) {
          const to = el.tagName === "A" ? webHref(el.getAttribute("href")) : null;
          if (to) { el.setAttribute("href", to); el.setAttribute("target", "_blank"); el.setAttribute("rel", "noreferrer noopener"); }
          else el.removeAttribute("href");
        }
      }
      if (el.tagName !== "INPUT") return;
      for (const a of [...el.attributes]) if (!["type", "checked", "disabled"].includes(a.name)) el.removeAttribute(a.name);
      el.setAttribute("type", "checkbox"); el.setAttribute("disabled", "");
    });
    p.addHook("uponSanitizeAttribute", (node, data) => {
      if (data.attrName === "class" && (node as Element).tagName === "CODE" && /^language-[\w+#.-]{1,40}$/.test(data.attrValue)) data.forceKeepAttr = true;
    });
  }
  mdWebOnly = webOnly;
  try {
    return mdPurify.sanitize(html, { USE_PROFILES: { html: true }, ALLOW_DATA_ATTR: false, FORBID_TAGS: webOnly ? [...MD_FORBID_TAGS, ...CHANNEL_RENDER.dropTags] : MD_FORBID_TAGS, FORBID_ATTR: MD_FORBID_ATTR });
  } finally { mdWebOnly = false; }
}

// A coloured code block, from highlight.js's HTML for the block's own text (src/preview/highlight.ts escapes the text and
// only adds <span class="hljs-…">): through DOMPurify again with nothing but spans and classes kept, highlight.js's own
// class names only, and used only when its text is exactly the block's. Otherwise null, and the block stays plain.
let codePurify: ReturnType<typeof DOMPurify> | null = null; // its own instance: no other caller's hooks apply
function colouredCode(html: string, text: string) {
  const frag = (codePurify ??= DOMPurify(window)).sanitize(html, { ALLOWED_TAGS: ["span"], ALLOWED_ATTR: ["class"], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, RETURN_DOM_FRAGMENT: true });
  for (const el of frag.querySelectorAll("*")) {
    if (el.tagName !== "SPAN") return null;
    const keep = [...el.classList].filter((c) => /^hljs-[a-z_-]{1,30}$|^[a-z]{1,20}_$/.test(c));
    if (keep.length) el.setAttribute("class", keep.join(" ")); else el.removeAttribute("class");
  }
  return frag.textContent === text ? frag : null;
}

// Colouring costs something, and a streaming reply is drawn again with every piece that lands, so a block is coloured
// once: the result is kept by its language and text (the newest 300 kept) and put back at once when the reply is drawn
// again, before the page paints, so it never shows plain in between. A block too big to colour stays plain. The colours
// chunk loads the first time a reply shows a block it knows (src/preview/highlight.ts); until then blocks stay plain.
const COLOUR_MAX_CHARS = 50_000, COLOUR_MAX_LINES = 2_000;
let highlighter: typeof import("../preview/highlight") | null = null;
let highlighterLoad: Promise<unknown> | null = null;
const colourCache = new Map<string, DocumentFragment | null>(); // "<language>\n<text>" → its colour spans (null: stays plain)
const tooBig = (text: string) => {
  if (text.length > COLOUR_MAX_CHARS) return true;
  for (let i = -1, lines = 0; (i = text.indexOf("\n", i + 1)) >= 0;) if (++lines >= COLOUR_MAX_LINES) return true;
  return false;
};
function colouredFor(text: string, lang: string): DocumentFragment | null {
  const key = `${lang}\n${text}`;
  let frag = colourCache.get(key);
  if (frag === undefined) {
    const html = highlighter!.colour(text, lang);
    frag = html ? colouredCode(html, text) : null;
  } else colourCache.delete(key); // (to the back: kept longest)
  colourCache.set(key, frag);
  if (colourCache.size > 300) colourCache.delete(colourCache.keys().next().value!);
  return frag ? (frag.cloneNode(true) as DocumentFragment) : null;
}
// nothing after it in the reply (only the Copy button inside it): a block that may still be being written
const atEnd = (el: Element, root: Element) => {
  for (let n: Element | null = el; n && n !== root; n = n.parentElement) {
    let x = n.nextSibling;
    while (x && x.nodeType === Node.TEXT_NODE && !x.textContent!.trim()) x = x.nextSibling;
    if (x) return false;
  }
  return true;
};

/** `fences`: a Crew reply's code blocks also name their language in the header strip and are coloured (the HTML itself
 *  stays the sanitized markup: both are added to the page after it's drawn, as the Copy button is). `streaming`: the
 *  reply is still being written, so a block at its very end may not be finished: it's coloured once the reply is.
 *  `webOnly`: no pictures or anything else that fetches, and links to web addresses only (a channel's posts and replies). */
export function Markdown({ source, textOnly = false, fences = false, streaming = false, webOnly = false, outside = false }: { source: string; textOnly?: boolean; fences?: boolean; streaming?: boolean; webOnly?: boolean; outside?: boolean }) {
  // sanitized: ledger/workspace markdown may contain agent-fetched web content, and this app has a live terminal
  const html = useMemo(() => {
    const raw = outside ? outsideMarkdown(source) : marked.parse(source, { async: false, gfm: true }) as string;
    return textOnly ? DOMPurify.sanitize(raw, { ALLOWED_TAGS: ["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "strong", "em", "blockquote", "br"], ALLOWED_ATTR: [] })
      : sanitizeMarkdownHtml(raw, webOnly || outside);
  }, [source, textOnly, webOnly, outside]);
  const ref = useRef<HTMLDivElement>(null);
  // every code block gets a Copy button (added after render, before the page paints; the HTML itself stays sanitized markup)
  useLayoutEffect(() => {
    const root = ref.current;
    root?.querySelectorAll("pre").forEach((pre) => {
      if (pre.querySelector(":scope > .md-copy")) return;
      const b = document.createElement("button");
      b.type = "button"; b.className = "md-copy"; b.textContent = "Copy"; b.title = "Copy to clipboard";
      pre.appendChild(b);
    });
    if (!fences) return;
    let live = true;
    const blocks = [...(ref.current?.querySelectorAll("pre > code") ?? [])].map((code) => ({ code, lang: fenceLanguage(code.getAttribute("class")) }))
      .filter((b): b is { code: Element; lang: { name: string; colour: string } } => !!b.lang);
    for (const { code, lang } of blocks) {
      const pre = code.parentElement!;
      if (pre.querySelector(":scope > .md-lang")) continue;
      const l = document.createElement("span");
      l.className = "md-lang"; l.textContent = lang.name; // text, never markup
      pre.classList.add("md-has-lang");
      pre.appendChild(l);
    }
    // the blocks to colour: not one that may still be being written, not one too big, not one already done
    const todo = blocks.filter(({ code }) => !code.querySelector("span") && !(streaming && root && atEnd(code.parentElement!, root)) && !tooBig(code.textContent ?? ""));
    const paint = () => {
      for (const { code, lang } of todo) {
        if (!live || !code.isConnected || code.querySelector("span")) continue;
        try { // one block failing never touches another
          const text = code.textContent ?? "";
          const frag = colouredFor(text, lang.colour);
          if (frag && code.textContent === text) code.replaceChildren(frag);
        } catch {}
      }
    };
    if (todo.length) {
      if (highlighter) paint(); // loaded: at once, before the page paints
      else (highlighterLoad ??= import("../preview/highlight").then((m) => { highlighter = m; }, () => { highlighterLoad = null; }))
        .then(() => { if (highlighter) paint(); }); // (not loaded, offline: the code stays plain)
    }
    return () => { live = false; };
  }, [html, fences, streaming]);
  const onClick = async (e: React.MouseEvent) => {
    const b = (e.target as HTMLElement).closest(".md-copy") as HTMLButtonElement | null;
    if (!b) return;
    const pre = b.parentElement!;
    const text = pre.querySelector("code")?.textContent ?? [...pre.childNodes].filter((n) => n !== b).map((n) => n.textContent).join("");
    const ok = await copyText(text.replace(/\n$/, ""));
    b.textContent = ok ? "Copied" : "Copy failed";
    setTimeout(() => { b.textContent = "Copy"; }, 1400);
  };
  return <div ref={ref} className="md" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

export function stateChip(state: string) {
  const cls = ["BLOCKED", "BOUNCED"].includes(state) ? "alert" : ["EVIDENCE", "ACK", "TASKED"].includes(state) ? "signal" : ["DONE", "CLOSED"].includes(state) ? "quiet" : "";
  return <span className={`chip ${cls}`}>{state || "—"}</span>;
}
