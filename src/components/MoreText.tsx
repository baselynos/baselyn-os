// A note cut to a line or two, with More / Less when it's really cut. Tapping or clicking the note, or More, shows all of it,
// wrapped; tapping again folds it. `more`: lines shown only while it's open (a Shazam check's evidence); with `offer`
// (the default) they put More there even when the note itself fits. The whole text stays in the hover title for a
// computer. Words only (bold is fine): a link or a button inside would be a second thing to tap.
import { useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";

export function MoreText({ text, more, lines = 1, className = "", title, offer = true }: {
  text: ReactNode; more?: string | null; lines?: 1 | 2 | 3; className?: string; title?: string; offer?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  const body = useRef<HTMLSpanElement>(null);
  // cut = the folded note doesn't fit its line(s); measured again when its box or its words change
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || open) return;
    const measure = () => setCut(el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [open, text, lines]);
  const extra = (more ?? "").trim();
  const can = open || cut || (!!extra && offer);
  const toggle = (e: MouseEvent) => {
    if (!open && !cut && !extra) return;
    e.stopPropagation(); // a tap here never opens or plays the row under it
    setOpen((o) => !o);
  };
  return (
    <span className={`more-text ${open ? "open" : ""} ${can ? "can" : ""} ${className}`} title={title}>
      <span ref={body} className="more-text-body" style={{ "--more-lines": lines } as CSSProperties} onClick={toggle}>{text}</span>
      {open && extra && <span className="more-text-more" onClick={toggle}>{extra}</span>}
      {can && <button type="button" className="more-text-btn" aria-expanded={open} onClick={toggle}>{open ? "Less" : "More"}</button>}
    </span>
  );
}
