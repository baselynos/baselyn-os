// What sits on top of one PDF page in the editor: the form's fields (real inputs over the widgets), everything the
// user has placed (drawn as SVG in the page's own coordinates, so it follows every zoom and turn), the box around the
// selected object with its handles, and the surface that takes the pen.
// Rules it keeps:
//  - Objects are only ever changed through the editor's `ctl`; a drag shows a local draft and commits once, on release
//    (one undo step per move).
//  - With a pen tool the surface sets touch-action: none, so drawing never scrolls the page; a finger that isn't
//    drawing scrolls it by hand (pen.ts decides which), and two fingers still pinch (the scroller handles those).
//  - Highlights are multiplied over the page, the same way they are saved, so the text under them stays readable.
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from "react";
import { ASCENT, LINE, at, bounds, boxSize, combCells, daysIn, formatDate, inv, isoDate, own, wholeDate, type Cal, moved, mul, norm, objMatrix, pageTurn, parseDate, textHeight, textLines, viewMatrix, type BoxObj, type FieldValue, type FontName, type Mat, type Obj, type PageRef, type Pt, type Rect, type TextObj } from "./model.ts";
import { inkPath, penInput, type PenState, type PenTool } from "./pen.ts";
import { formatValue, typedProblem } from "./formcalc.ts";
import { radioOn, sharedState, type Look } from "./formview.ts";
import type { FormField } from "./ops.ts";

export type Tool = "select" | "highlight" | "underline" | "strike" | "pen" | "marker" | "eraser" | "text" | "comb" | "check" | "cross" | "dot" | "line" | "date" | "name" | "sigbox" | "redact" | "note" | "edittext";
export const PEN_TOOLS: Tool[] = ["pen", "marker", "eraser"], MARK_TOOLS: Tool[] = ["highlight", "underline", "strike", "redact"], BOX_TOOLS: Tool[] = ["comb", "sigbox"];
export type Style = { penColor: string; penSize: number; markerColor: string; markerSize: number; markColor: string; lineColor: string; textColor: string; textSize: number; font: FontName; combCells: number; dateFormat: string; printedName: string };
export const CSS_FONT: Record<FontName, string> = { Helvetica: 'Helvetica, Arial, "Liberation Sans", sans-serif', Times: '"Times New Roman", Times, "Liberation Serif", serif', Courier: '"Courier New", Courier, "Liberation Mono", monospace' };

/** What a page layer may ask of the editor. One stable object, so layers don't redraw when the editor does. */
export type Ctl = {
  pen: { current: PenState };
  penSeen: () => void;
  scrollBy: (dx: number, dy: number, done: boolean) => void;
  addInk: (page: string, points: Pt[], real: boolean) => void;
  erase: (page: string, x: number, y: number, r: number, gesture: number) => void;
  change: (o: Obj) => void;
  select: (id: string | null) => void;
  edit: (o: TextObj | null, isNew?: boolean) => void;
  commitText: (o: TextObj, text: string) => void;
  place: (page: PageRef, x: number, y: number, rot: number) => void;                 // a click with a placing tool
  box: (page: PageRef, corner: [number, number], w: number, h: number, rot: number) => void; // a box dragged with the comb / sign-block tool, or a mark dragged on a scan
  setField: (name: string, v: FieldValue) => void;
  signHere: (page: PageRef, rect: Rect) => void;
};

let ruler: CanvasRenderingContext2D | null = null;
/** How wide a text box's longest line is, in points. */
export function measureText(o: TextObj): number {
  ruler ??= document.createElement("canvas").getContext("2d");
  if (!ruler) return o.text.length * o.size * 0.5;
  ruler.font = `${o.size}px ${CSS_FONT[o.font]}`;
  return Math.max(...textLines(o).map((l) => ruler!.measureText(l).width), o.size * 0.5);
}
const css = (m: Mat) => `matrix(${m.map((n) => +n.toFixed(5)).join(" ")})`;
const screenRect = (m: Mat, r: Rect) => { const [x0, y0] = at(m, r[0], r[1]), [x1, y1] = at(m, r[0] + r[2], r[1] + r[3]); return { left: Math.min(x0, x1), top: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }; };

// ── One placed object ────────────────────────────────────
function Shape({ o, m, images }: { o: Obj; m: Mat; images: Record<string, string> }) {
  if (o.type === "ink") return <path d={inkPath(o)} fill={o.color} transform={css(m)} />;
  if (o.type === "mark") return <g transform={css(m)} fill={o.color}>{o.rects.map((r, i) => <rect key={i} x={r[0]} y={r[1]} width={r[2]} height={r[3]} />)}</g>;
  if (o.type === "textedit") { // the old line covered on screen (it's taken out of the file on save), the new words in its place
    const s = Math.hypot(o.trm[2], o.trm[3]) || 1, t = o.trm, tf2 = css(mul(m, mul([t[0] / s, t[1] / s, t[2] / s, t[3] / s, t[4], t[5]], [1, 0, 0, -1, 0, 0])));
    const r = o.rect;
    return <g><rect transform={css(m)} x={r[0] - 0.5} y={r[1] - 0.5} width={r[2] + 1} height={r[3] + 1} fill="#fff" /><text transform={tf2} x={0} y={0} fontSize={s} fontFamily={CSS_FONT[o.font]} fontWeight={o.bold ? 700 : 400} fontStyle={o.italic ? "italic" : undefined} fill={o.color} xmlSpace="preserve">{o.text}</text></g>;
  }
  const [w, h] = boxSize(o, measureText), tf = css(mul(mul(m, objMatrix(o)), [1, 0, 0, -1, 0, h])); // the box's own frame, y down, origin top-left
  if (o.type === "image") return <g transform={tf}>{images[o.image] ? <image href={images[o.image]} width={w} height={h} preserveAspectRatio="none" /> : <rect width={w} height={h} fill="none" stroke="#999" strokeDasharray="3 3" />}</g>;
  if (o.type === "stamp") {
    const t = Math.max(0.8, Math.min(w, h) * 0.13), line = { stroke: o.color, strokeWidth: t, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, fill: "none" };
    return (
      <g transform={tf}>
        {o.kind === "check" && <polyline points={`${0.12 * w},${0.5 * h} ${0.4 * w},${0.84 * h} ${0.9 * w},${0.12 * h}`} {...line} />}
        {o.kind === "cross" && <path d={`M ${0.14 * w} ${0.14 * h} L ${0.86 * w} ${0.86 * h} M ${0.14 * w} ${0.86 * h} L ${0.86 * w} ${0.14 * h}`} {...line} />}
        {o.kind === "line" && <path d={`M 0 ${h / 2} L ${w} ${h / 2}`} {...line} strokeWidth={Math.max(0.6, Math.min(2.5, h * 0.15))} />}
        {o.kind === "dot" && <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} fill={o.color} />}
      </g>
    );
  }
  if (o.type === "note") return ( // a sticky note: the same icon its saved appearance draws
    <g transform={tf}><path d="M1 19 H19 V6 L14 1 H1 Z" fill={o.color} stroke="#595959" strokeWidth={0.8} />
      {[6, 10, 14].map((y) => <path key={y} d={`M4 ${y} H${y === 6 ? 12 : 16}`} stroke="#404040" strokeWidth={1.2} />)}</g>
  );
  const font = { fontSize: o.size, fontFamily: CSS_FONT[o.font], fill: o.color };
  if (o.comb) {
    const cell = w / o.comb;
    return <g transform={tf}>{combCells(o).map((ch, i) => <text key={i} x={(i + 0.5) * cell} y={ASCENT * o.size} textAnchor="middle" {...font}>{ch}</text>)}</g>;
  }
  return <g transform={tf}>{textLines(o).map((l, i) => <text key={i} x={0} y={(i * LINE + ASCENT) * o.size} xmlSpace="preserve" {...font}>{l}</text>)}</g>;
}
const multiplied = (o: Obj) => (o.type === "mark" && o.kind === "highlight") || (o.type === "ink" && o.tool === "highlighter");

/** Drag a corner: the opposite corner stays put. Pictures, stamps and text keep their shape; a comb box and a line don't. */
function resized(o: BoxObj, corner: number, u: number, v: number): BoxObj {
  const [w, h] = boxSize(o, measureText), cs: [number, number][] = [[0, h], [w, h], [w, 0], [0, 0]];
  const opp = cs[(corner + 2) % 4], du = Math.sign(cs[corner][0] - opp[0]), dv = Math.sign(cs[corner][1] - opp[1]);
  const free = (o.type === "text" && !!o.comb) || (o.type === "stamp" && o.kind === "line");
  let nw = Math.max(4, (u - opp[0]) * du), nh = Math.max(4, (v - opp[1]) * dv);
  if (!free) { const s = Math.max((nw * w + nh * h) / (w * w + h * h), 4 / Math.min(w, h)); nw = w * s; nh = h * s; } // the pointer, dropped onto the box's diagonal
  const [x, y] = at(objMatrix(o), Math.min(opp[0], opp[0] + du * nw), Math.min(opp[1], opp[1] + dv * nh));
  if (o.type === "text") return o.comb ? { ...o, x, y, w: nw, size: Math.max(4, Math.min(144, nh / LINE)) } : { ...o, x, y, size: Math.max(4, Math.min(144, o.size * (nh / h))) };
  return { ...o, x, y, w: nw, h: nh };
}

// ── Form fields ──────────────────────────────────────────
// Real inputs over the widgets, in the form's tab order (Tab / Shift+Tab), with the keys a reader has: Space ticks a
// check box, arrow keys move within a radio group. A check box or radio answers to a click anywhere in its widget (and a
// little around a tiny one). Calculated fields show their worked-out value; number, date and phone fields show their
// value formatted until they're clicked into.
/** A date field's box (the browser's own date picker and keyboard). What's typed is kept as typed until it's a whole
 *  date: a year typed digit by digit (1, 19, 198, 1980) is never taken as year 1, 19 or 198 and written back over the
 *  typing (it was: "1980" came out as 1901). */
function DateInput({ common, iso, onDate, onLeave }: { common: Record<string, unknown>; iso: string; onDate: (d: Cal | null) => void; onLeave: () => void }) {
  const [raw, setRaw] = useState(iso), sent = useRef(iso);
  useEffect(() => { if (iso !== sent.current) { sent.current = iso; setRaw(iso); } }, [iso]); // (changed from elsewhere: an undo, a load)
  return <input type="date" {...common} autoFocus value={raw} onChange={(e) => {
    const t = e.target.value; setRaw(t);
    if (!t) { sent.current = ""; onDate(null); return; }
    const [y, mo, day] = t.split("-").map(Number);
    if (!(y >= 1000)) return; // (still being typed)
    if (!(mo >= 1 && mo <= 12 && day >= 1 && day <= daysIn(y, mo))) return;
    sent.current = t; onDate({ y, mo, d: day, H: 0, M: 0, S: 0 }); // (the calendar date as picked: no clock, no time zone)
  }} onBlur={() => { setRaw(sent.current); onLeave(); }} />;
}

function Field({ f, widget, m, scale, value, look, ctl, page, disabled, covered }: { f: FormField; widget: FormField["widgets"][number]; m: Mat; scale: number; value: FieldValue; look?: Look; ctl: Ctl; page: PageRef; disabled: boolean; covered: boolean }) {
  const [focus, setFocus] = useState(false);
  const r = screenRect(m, widget.rect), label = f.tooltip || f.name.replace(/[_.]+/g, " ").replace(/\[\d+\]/g, "").replace(/#subform/g, "").trim();
  // the size the saved field will be drawn at: its own, or "auto" (fills a one-line field's height; 11 pt in a multi-line
  // one, and so is a multi-line size that wouldn't fit two lines, as the appearance reads it: form.ts)
  const auto = !f.fontSize || (f.multiline && f.fontSize * 2.4 > widget.rect[3]);
  const size = Math.max(5, Math.min(auto ? (f.multiline ? 11 : 200) : f.fontSize!, widget.rect[3] * (f.multiline || f.type === "list" ? 0.5 : 0.7))) * scale;
  const st: CSSProperties = { ...r, fontSize: size };
  // what a save would refuse, shown at the field as it's typed (typedProblem: its /MaxLen or comb boxes, its standard
  // format: a date, a number, a ZIP code…); a calculated field is worked out from the others, so it's read-only here
  // (round 22) a read-only field is shown too (it isn't typed in): what the save draws in it, a total worked out again
  const ro = f.readOnly || !!f.calc;
  const problem = f.type === "text" && !ro && !disabled && typeof value === "string" && value ? typedProblem(value, f) : null;
  const cls = `pdf-field${f.required ? " req" : ""}${f.calc ? " calc" : ""}${ro ? " ro" : ""}${problem ? " bad" : ""}`;
  const tip = f.locked ? `${label}: ${f.locked}` : f.calc ? `${label}: worked out from other fields` : f.readOnly ? `${label}: read-only` : problem ? `${label}: ${problem}` : label;
  const common = { className: cls, style: st, "data-field": f.name, "aria-label": label, title: tip, disabled: disabled || ro, readOnly: ro, required: f.required, "aria-required": f.required || undefined, "aria-invalid": problem ? true : undefined, "aria-description": f.locked ?? (f.calc ? "worked out from other fields" : f.readOnly ? "read-only" : problem ?? undefined) };
  const msg = problem ? <div className="pdf-field-msg" role="alert" style={{ left: r.left, top: r.top + r.height + 2 }}>{problem.replace(/^./, (c) => c.toUpperCase())}</div> : null;
  if (f.type === "signature") return f.signed || covered ? null : <button type="button" className="pdf-field pdf-field-sign" style={r} disabled={disabled} onClick={() => ctl.signHere(page, widget.rect)} title="Place your signature here">Sign here</button>;
  if (f.type === "checkbox" || f.type === "radio") {
    // the hit area: the whole widget, grown to 20 px around a small one; the box itself is drawn at the widget's size
    const grow = Math.max(0, (20 - Math.min(r.width, r.height)) / 2), hit: CSSProperties = { left: r.left - grow, top: r.top - grow, width: r.width + 2 * grow, height: r.height + 2 * grow };
    // (round 19) a radio button is its own choice: "#<its index>", or its state when no other button shares it (one two
    // share is on when it's the field's picked one, or the first with that state)
    const on = f.type === "checkbox" ? value === true : radioOn(f, widget, value); // (formview.ts: the helper panel's preview reads buttons the same way)
    const input = f.type === "checkbox"
      ? <input type="checkbox" data-field={f.name} className={`${cls} pdf-check`} style={{ left: grow, top: grow, width: r.width, height: r.height }} aria-label={label} title={tip} disabled={disabled || ro} required={f.required} checked={on} onChange={(e) => ctl.setField(f.name, e.target.checked)} />
      : <input type="radio" data-field={f.name} className={`${cls} pdf-check pdf-radio`} style={{ left: grow, top: grow, width: r.width, height: r.height }} aria-label={`${label}: ${widget.label ?? widget.on ?? ""}`} title={`${label}: ${widget.label ?? widget.on ?? ""}`} name={`pdf-${f.name}@${widget.page}`} value={widget.on ?? ""} disabled={disabled || ro} required={f.required} checked={on}
          onChange={() => ctl.setField(f.name, widget.on && sharedState(f, widget.on) && !f.unison ? `#${widget.index}` : widget.on ?? "")} onClick={() => { if (on && !f.noToggleOff) ctl.setField(f.name, ""); }} />;
    return <label className="pdf-hitbox" style={hit}>{input}</label>;
  }
  const labels = f.labels ?? f.options ?? [];
  if (f.type === "dropdown") {
    const v = String(value ?? "");
    return (
      <select {...common} value={v} onChange={(e) => ctl.setField(f.name, e.target.value)}>
        {(!v || !f.options?.includes(v)) && <option value={v}>{v}</option>}
        {f.options?.map((o, i) => <option key={o} value={o}>{labels[i] ?? o}</option>)}
      </select>
    );
  }
  if (f.type === "list") {
    const v = Array.isArray(value) ? value : [];
    return <select {...common} multiple={!!f.multi} size={Math.max(2, Math.min(f.options?.length ?? 2, Math.floor(widget.rect[3] / 13)))} value={f.multi ? v : v[0] ?? ""} onChange={(e) => ctl.setField(f.name, Array.from(e.target.selectedOptions, (o) => o.value))}>{f.options?.map((o, i) => <option key={o} value={o}>{labels[i] ?? o}</option>)}</select>;
  }
  const v = Array.isArray(value) ? value.join(", ") : String(value ?? "");
  // formatted until it's clicked into, as a reader shows it: (round 21) the text and colour the save's own appearance is
  // drawn with (`look`, from the save's steps run on a copy), else what the same generator makes of the value; round
  // 22: every kind of text field, multi-line, comb, date and read-only ones too
  // (round 25) a kept appearance's lines are its look's lines: a multi-line field (a textarea) shows them as drawn; a
  // one-line box can't hold a line break (the browser would join the words), so there each is a space
  const mine = f.format ? formatValue(v, f.format) : { text: v, red: false }, seen = look ?? mine, drawn = f.multiline ? seen : { ...seen, text: seen.text.replace(/\n/g, " ") };
  const typing = focus && !ro, shown = typing ? v : drawn.text, red = !typing && drawn.red, ink = red ? { color: "#ff0000" } : {};
  if (f.dateFormat && wholeDate(f.dateFormat) && !ro) { // (a whole date: the browser's date box while it's typed in, the date as the save writes it otherwise; mm/yy or a date and time: typed, checked at the field)
    const d = v ? parseDate(v, f.dateFormat) : null;
    // (two elements of their own, keyed: the box is made anew, never an input's type changed under the cursor)
    if ((!v || d) && focus) return <DateInput key="date" common={common} iso={d ? isoDate(d) : ""} onDate={(day) => ctl.setField(f.name, day ? formatDate(day, f.dateFormat!) : "")} onLeave={() => setFocus(false)} />;
    if (!v || d) return <input key="shown" type="text" {...common} style={{ ...st, ...ink }} value={drawn.text} readOnly placeholder={f.dateFormat} onFocus={() => setFocus(true)} />;
  }
  if (f.multiline) return <><textarea {...common} style={{ ...st, ...ink }} value={shown} maxLength={typing ? f.maxLength : undefined} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} onChange={(e) => ctl.setField(f.name, e.target.value)} />{msg}</>;
  const comb = f.comb && f.maxLength ? { letterSpacing: `calc(${r.width / f.maxLength}px - 1ch)`, paddingLeft: `calc(${r.width / f.maxLength / 2}px - 0.5ch)`, fontFamily: "var(--mono)" } : {};
  const numeric = f.format?.kind === "number" || f.format?.kind === "percent";
  return <><input type={f.password ? "password" : "text"} {...common} style={{ ...st, ...comb, textAlign: f.align === 1 ? "center" : f.align === 2 ? "right" : undefined, ...ink }} value={shown} maxLength={typing ? f.maxLength : undefined} placeholder={f.dateFormat} autoComplete="off" inputMode={numeric ? "decimal" : undefined}
    onFocus={() => setFocus(true)} onBlur={() => setFocus(false)} onChange={(e) => ctl.setField(f.name, e.target.value)} />{msg}</>;
}

// ── The layer ────────────────────────────────────────────
export type LayerProps = {
  page: PageRef; pageEl: HTMLDivElement | null; scale: number; viewRot: number; show: boolean; canEdit: boolean;
  objects: Obj[]; selected: string | null; editing: TextObj | null;
  tool: Tool; style: Style; images: Record<string, string>;
  fields: FormField[]; form: Record<string, FieldValue>; flat: boolean; // flat = "Flatten form" is on: the fields are about to become page content
  looks?: Record<string, Look>; // (round 21) how each field shows, from the save's own steps (only where worked out for the value there now)
  ctl: Ctl;
};
const sameList = (a: unknown[], b: unknown[]) => a === b || (a.length === b.length && a.every((x, i) => x === b[i]));
let gestures = 0;

export const PageLayer = memo(function PageLayer({ page, pageEl, scale, viewRot, show, canEdit, objects, selected, editing, tool, style, images, fields, form, looks, flat, ctl }: LayerProps) {
  const turn = norm(pageTurn(page) + viewRot);
  const m = useMemo(() => viewMatrix(page.box, turn, scale), [page.box, turn, scale]), im = useMemo(() => inv(m), [m]);
  const [draft, setDraft] = useState<Obj | null>(null);                       // the object being dragged, as it is right now
  const [stroke, setStroke] = useState<{ points: Pt[]; real: boolean } | null>(null);
  const [band, setBand] = useState<{ x: number; y: number; w: number; h: number } | null>(null); // a box being dragged out (screen px)
  const drag = useRef<{ o: Obj; sx: number; sy: number; corner: number; moved: boolean } | null>(null);
  const gesture = useRef(0);
  const live = (o: Obj) => (draft && draft.id === o.id ? draft : o);
  const local = (e: { clientX: number; clientY: number }): [number, number] => { const r = pageEl!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const penTool: PenTool | null = tool === "pen" ? "pen" : tool === "marker" ? "highlighter" : tool === "eraser" ? "eraser" : null;
  const inkStyle = penTool === "highlighter" ? { tool: "highlighter" as const, color: style.markerColor, size: style.markerSize } : { tool: "pen" as const, color: style.penColor, size: style.penSize };

  // ── moving and resizing (select tool) ──
  const grab = (o: Obj, corner = -1) => (e: RPointerEvent) => {
    if (tool !== "select" || !canEdit || e.button > 0) return;
    e.stopPropagation(); e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    ctl.select(o.id);
    drag.current = { o, sx: e.clientX, sy: e.clientY, corner, moved: false };
  };
  const dragMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 3) return;
    d.moved = true;
    if (d.corner < 0) { const [x0, y0] = at(im, 0, 0), [x1, y1] = at(im, e.clientX - d.sx, e.clientY - d.sy); setDraft(moved(d.o, x1 - x0, y1 - y0)); }
    else { const [u, v] = at(inv(objMatrix(d.o as BoxObj)), ...at(im, ...local(e))); setDraft(resized(d.o as BoxObj, d.corner, u, v)); }
  };
  const dragEnd = () => { const d = drag.current; drag.current = null; if (d?.moved && draft) ctl.change(draft); setDraft(null); };

  // ── pen, highlighter pen, eraser ──
  const penEvent = (type: "down" | "move" | "up" | "cancel") => (e: RPointerEvent) => {
    if (!penTool || !pageEl) return;
    const el = e.currentTarget as HTMLElement, r = pageEl.getBoundingClientRect();
    if (type === "down") { try { el.setPointerCapture(e.pointerId); } catch { /* a pointer that's already gone */ } gesture.current = ++gestures; }
    const n = e.nativeEvent, many = type === "move" && typeof n.getCoalescedEvents === "function" ? n.getCoalescedEvents() : [];
    for (const ev of many.length ? many : [n]) {
      const [x, y] = at(im, ev.clientX - r.left, ev.clientY - r.top);
      const step = penInput(ctl.pen.current, { type, pointerType: ev.pointerType || "mouse", pointerId: ev.pointerId, pressure: ev.pressure, x, y, cx: ev.clientX, cy: ev.clientY, buttons: ev.buttons, button: type === "move" ? undefined : ev.button, tiltX: ev.tiltX, tiltY: ev.tiltY }, penTool);
      ctl.pen.current = step.state;
      if (step.penFirstSeen) ctl.penSeen();
      const a = step.action;
      if (a.kind === "draw") { if (a.done) { setStroke(null); ctl.addInk(page.id, a.points, a.real); } else setStroke({ points: a.points, real: a.real }); }
      else if (a.kind === "abort") setStroke(null);
      else if (a.kind === "erase") ctl.erase(page.id, a.x, a.y, 7 / scale, gesture.current);
      else if (a.kind === "pan") ctl.scrollBy(-a.dx, -a.dy, a.done);
    }
  };

  // ── dragging a box: a comb field / a signature block (on the surface), or a mark on a scanned page (off the text) ──
  const bandStart = useRef<[number, number] | null>(null);
  const bandDown = (e: RPointerEvent | PointerEvent, el: Element = e.currentTarget as Element) => {
    if (e.button > 0 || !pageEl) return;
    bandStart.current = local(e);
    try { el.setPointerCapture(e.pointerId); } catch { /* fine */ }
  };
  const bandMove = (e: RPointerEvent | PointerEvent) => {
    const s = bandStart.current;
    if (!s) return;
    const [x, y] = local(e);
    if (Math.hypot(x - s[0], y - s[1]) > 5) setBand({ x: Math.min(x, s[0]), y: Math.min(y, s[1]), w: Math.abs(x - s[0]), h: Math.abs(y - s[1]) });
  };
  const bandUp = (e: RPointerEvent | PointerEvent) => {
    const s = bandStart.current;
    bandStart.current = null;
    if (!s) return;
    const [x, y] = local(e), w = Math.abs(x - s[0]), h = Math.abs(y - s[1]);
    setBand(null);
    if (w > 6 && h > 4) ctl.box(page, at(im, Math.min(x, s[0]), Math.max(y, s[1])), w / scale, h / scale, turn); // the corner is the box's bottom-left as seen
    else if (!MARK_TOOLS.includes(tool)) ctl.place(page, ...at(im, x, y), turn);
  };
  const marking = MARK_TOOLS.includes(tool) && canEdit;
  const bandRef = useRef({ bandDown, bandMove, bandUp });
  bandRef.current = { bandDown, bandMove, bandUp };
  useEffect(() => { // with a marking tool: a drag that starts off the text draws a box (for scans); on the text, the text is selected
    if (!marking || !pageEl) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (e.pointerType === "touch" || t.closest(".textLayer span, .pdf-field, .pdf-obj")) return;
      e.preventDefault();
      bandRef.current.bandDown(e, pageEl);
    };
    const move = (e: PointerEvent) => bandRef.current.bandMove(e), up = (e: PointerEvent) => bandRef.current.bandUp(e);
    pageEl.addEventListener("pointerdown", down); pageEl.addEventListener("pointermove", move); pageEl.addEventListener("pointerup", up); pageEl.addEventListener("pointercancel", up);
    return () => { pageEl.removeEventListener("pointerdown", down); pageEl.removeEventListener("pointermove", move); pageEl.removeEventListener("pointerup", up); pageEl.removeEventListener("pointercancel", up); };
  }, [marking, pageEl]);

  // a signature already placed in a signature field's box: its "Sign here" steps aside
  const signedOver = (r: Rect) => objects.some((o) => { if (o.type !== "image" || !o.sig) return false; const [x, y] = at(objMatrix(o), o.w / 2, o.h / 2); return x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3]; });
  const placing = canEdit && !penTool && !marking && tool !== "select";
  const boxing = BOX_TOOLS.includes(tool);
  const sel = selected ? objects.find((o) => o.id === selected) : undefined, selLive = sel ? live(sel) : undefined;
  const normal = objects.filter((o) => !multiplied(o)), mult = objects.filter(multiplied);
  const hit = (o: Obj) => { // a generous, invisible target so thin things can be picked up
    if (o.type === "ink") return <path d={inkPath(o)} transform={css(m)} className="pdf-hit" strokeWidth={10 / scale} />;
    if (o.type === "mark") return <g transform={css(m)}>{o.rects.map((r, i) => <rect key={i} x={r[0]} y={r[1] - (r[3] < 3 ? 3 : 0)} width={r[2]} height={r[3] < 3 ? r[3] + 6 : r[3]} className="pdf-hit" />)}</g>;
    if (o.type === "textedit") return <rect transform={css(m)} x={o.rect[0]} y={o.rect[1]} width={o.rect[2]} height={o.rect[3]} className="pdf-hit" />;
    const [w, h] = boxSize(o, measureText);
    return <rect width={Math.max(w, 6)} height={Math.max(h, 6)} transform={css(mul(mul(m, objMatrix(o)), [1, 0, 0, -1, 0, h]))} className="pdf-hit" />;
  };
  const draw = (list: Obj[]) => list.filter((o) => !(o.type === "note" && o.replyTo)).map((o0) => { // a reply has no place of its own on the page
    const o = live(o0);
    if (editing && editing.id === o.id) return null;
    return <g key={o.id} className="pdf-obj" data-obj={o.id} onPointerDown={grab(o0)} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd} onDoubleClick={() => { if (o.type === "text" && tool === "select" && canEdit) ctl.edit(o); }}><Shape o={o} m={m} images={images} />{hit(o)}</g>;
  });

  // the box around what's selected, with a handle on each corner of a box object
  let frame = null;
  if (selLive && tool === "select" && !(editing && editing.id === selLive.id)) {
    if (selLive.type === "ink" || selLive.type === "mark" || selLive.type === "textedit") { const b = screenRect(m, bounds(selLive)); frame = <rect x={b.left - 3} y={b.top - 3} width={b.width + 6} height={b.height + 6} className="pdf-frame" />; }
    else {
      const [w, h] = boxSize(selLive, measureText), om = mul(m, objMatrix(selLive)), cs = ([[0, h], [w, h], [w, 0], [0, 0]] as [number, number][]).map((c) => at(om, ...c));
      frame = (
        <>
          <polygon points={cs.map((c) => c.join(",")).join(" ")} className="pdf-frame" />
          {canEdit && cs.map((c, i) => <rect key={i} x={c[0] - 5} y={c[1] - 5} width={10} height={10} className="pdf-handle" onPointerDown={grab(sel!, i)} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd} />)}
        </>
      );
    }
  }

  // typing into a text box
  let editor = null;
  if (editing && editing.page === page.id) {
    const h = textHeight(editing), om = mul(m, objMatrix(editing)), [l, t] = at(om, 0, h), [ax, ay] = at(om, 1, h);
    editor = <TextEditor key={editing.id} o={editing} scale={scale} left={l} top={t} angle={Math.round((Math.atan2(ay - t, ax - l) * 180) / Math.PI)} ctl={ctl} />;
  }

  return (
    <div className={`pdf-layer${tool === "select" && canEdit ? " sel" : ""}`}>
      {fields.length > 0 && page.src === "base" && <div className="pdf-fields">{fields.flatMap((f) => f.widgets.map((w, i) => ({ f, w, i }))).filter(({ w }) => w.page === page.index).sort((a, b) => a.w.order - b.w.order)
        .map(({ f, w, i }) => <Field key={`${f.name}:${i}`} f={f} widget={w} m={m} scale={scale} value={own(form, f.name) ?? f.value} look={own(looks, f.name)} ctl={ctl} page={page} disabled={!canEdit || flat} covered={f.type === "signature" && signedOver(w.rect)} />)}</div>}
      {show && mult.length > 0 && <svg className="pdf-objs mul">{draw(mult)}</svg>}
      {show && (
        <svg className="pdf-objs">
          {draw(normal)}
          {stroke && <path d={inkPath({ points: stroke.points, real: stroke.real, tool: inkStyle.tool, size: inkStyle.size }, false, false)} fill={inkStyle.color} fillOpacity={inkStyle.tool === "highlighter" ? 0.45 : 1} transform={css(m)} />}
          {band && <rect x={band.x} y={band.y} width={band.w} height={band.h} className="pdf-band" />}
          {frame}
        </svg>
      )}
      {canEdit && penTool && <div className={`pdf-cap pen ${penTool}`} onPointerDown={penEvent("down")} onPointerMove={penEvent("move")} onPointerUp={penEvent("up")} onPointerCancel={penEvent("cancel")} onContextMenu={(e) => e.preventDefault()} />}
      {placing && <div className={`pdf-cap${boxing ? " box" : ""}`} onPointerDown={bandDown} onPointerMove={boxing ? bandMove : undefined} onPointerUp={bandUp} onPointerCancel={() => { bandStart.current = null; setBand(null); }} />}
      {editor}
    </div>
  );
}, (a, b) => a.page === b.page && a.pageEl === b.pageEl && a.scale === b.scale && a.viewRot === b.viewRot && a.show === b.show && a.canEdit === b.canEdit && sameList(a.objects, b.objects)
  && a.selected === b.selected && a.editing === b.editing && a.tool === b.tool && a.style === b.style && a.images === b.images && a.fields === b.fields && a.form === b.form && a.looks === b.looks && a.flat === b.flat && a.ctl === b.ctl);

/** The box you type in. Enter makes a new line; clicking away (or Escape) finishes. */
function TextEditor({ o, scale, left, top, angle, ctl }: { o: TextObj; scale: number; left: number; top: number; angle: number; ctl: Ctl }) {
  const [text, setText] = useState(o.text), ref = useRef<HTMLTextAreaElement>(null), done = useRef(false);
  useEffect(() => { const el = ref.current; if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  const finish = () => { if (!done.current) { done.current = true; ctl.commitText(o, o.comb ? text.replace(/\n/g, "") : text.replace(/\s+$/, "")); } };
  const lines = o.comb ? 1 : text.split("\n").length, w = o.comb ? o.w ?? 120 : Math.max(measureText({ ...o, text }) + o.size * 3, 60), cell = o.comb ? (w / o.comb) * scale : 0;
  const style: CSSProperties = { left, top, width: w * scale, height: `${lines * LINE}em`, fontSize: o.size * scale, fontFamily: CSS_FONT[o.comb ? "Courier" : o.font], color: o.color, transform: `rotate(${angle}deg)`, ...(o.comb ? { letterSpacing: `calc(${cell}px - 1ch)`, paddingLeft: `calc(${cell / 2}px - 0.5ch)` } : {}) };
  return (
    <textarea ref={ref} className="pdf-typing" style={style} value={text} rows={lines} wrap="off" spellCheck={false} maxLength={o.comb || undefined} aria-label="Text on the page"
      onChange={(e) => setText(e.target.value)} onBlur={finish}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape" || (e.key === "Enter" && (o.comb || e.metaKey || e.ctrlKey))) { e.preventDefault(); finish(); } }}
      onPointerDown={(e) => e.stopPropagation()} />
  );
}
