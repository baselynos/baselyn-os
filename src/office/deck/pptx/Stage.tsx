// The slide being edited: click to select (shift-click for more), drag to move, the handles to resize (shift keeps the
// proportions) and rotate (shift snaps to 15°), double-click to type in a shape or a table cell. While text is being
// edited, the shape's own text is hidden and a contentEditable copy sits exactly on top of it, built from the same
// resolved styles, so what you type looks the way it will on the slide. Words go back as paragraphs and runs
// (text.ts) that keep their original XML properties.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { Body, Crop, Para, PicShape, Run, Shape, SlideModel, TableShape, Xfrm } from "./model";
import { SlideView, type MediaUrl } from "./Render";
import type { EPara, ERun, Pos, Range } from "./text";
import { noteFillers, ownData, placeholderIn, readEditor, settleFillers, typingPlace } from "./read-editor";
import { buildEditor } from "./editor-dom";
export { readEditor };
import type { Box } from "./edit";
import { around, snapBox, type Snap } from "./snap";
import { gestureResult, type End } from "./pointer";

// id: the shape's own id (p:cNvPr), which stays put when shapes are reordered or grouped; key follows it. part: its
// slide, since ids are only unique within one
// cellId: a table cell held by its row's and column's ids (edit.ts cellIdOf), so typing never follows a number onto
// another cell
export type TextTarget = { key: string; cell?: string; id?: string; part?: string; cellId?: import("./edit").CellId };
export type StageApi = {
  select: (keys: string[]) => void;
  /** Open a chart's panel (its data, type, titles…). */
  chart: (key: string) => void;
  commitBoxes: (boxes: { id: string; box: Box }[], part: string, gen: number) => void; // by slide and shape id: keys move when a shape is taken away; gen: the deck the gesture began moving on (pending.ts)
  gen: () => number; // the editor's count of changes to the deck
  startText: (t: TextTarget, at?: { x: number; y: number }) => void;
  /** Ends typing; returns where a key of the slide as drawn is now (an empty text box it took away moves the rest). */
  stopText: () => (key: string) => string | null;
  menu: (x: number, y: number, keys: string[]) => void;
  tabCell: (dir: 1 | -1) => void;
  /** Crop a picture: start (its key), finish (null), or save a crop. */
  crop: (key: string | null) => void;
  commitCrop: (key: string, crop: Crop, box: Box) => void;
};
// orig and the live boxes are by shape id (p:cNvPr), never by key: a key is a place, and places move
type Drag = { kind: "move" | "resize" | "rotate" | "marquee" | "end"; part?: string; keys: string[]; start: { x: number; y: number }; orig: Map<string, Xfrm>; handle?: [number, number]; moved: boolean; shift: boolean; again?: string; client?: { x: number; y: number }; deep?: string; gen?: number }; // gen: the deck when it began to move

const top = (key: string) => key.split(/[/:]/)[0];
export const findShape = (m: SlideModel, key: string): Shape | undefined => m.shapes.find((s) => s.layer === 2 && s.key === key);
/** A shape anywhere on the slide, inside groups too ("4/2"), with where its group puts it. Only through groups that
 *  aren't turned or flipped (typing in a turned group's shape isn't offered). */
export function findDeep(m: SlideModel, key: string): { shape: Shape; dx: number; dy: number } | undefined {
  const parts = key.split("/");
  let list = m.shapes.filter((s) => s.layer === 2), dx = 0, dy = 0, k = "", cur: Shape | undefined;
  for (let i = 0; i < parts.length; i++) {
    k = i ? `${k}/${parts[i]}` : parts[i];
    cur = list.find((s) => s.key === k);
    if (!cur) return undefined;
    if (i < parts.length - 1) {
      if (cur.kind !== "grp" || cur.xfrm.rot || cur.xfrm.flipH || cur.xfrm.flipV) return undefined;
      dx += cur.xfrm.x; dy += cur.xfrm.y; list = cur.kids;
    }
  }
  return cur && { shape: cur, dx, dy };
}
const rad = (d: number) => (d * Math.PI) / 180;

/** Resize a (possibly rotated) box by dragging handle (hx, hy) to point p; the opposite edge stays put. */
function resizeBox(o: Xfrm, h: [number, number], p: { x: number; y: number }, keep: boolean): Xfrm {
  const c = { x: o.x + o.w / 2, y: o.y + o.h / 2 }, t = rad(o.rot), cos = Math.cos(t), sin = Math.sin(t);
  const lx = (p.x - c.x) * cos + (p.y - c.y) * sin, ly = -(p.x - c.x) * sin + (p.y - c.y) * cos;
  const ax = -h[0] * o.w / 2, ay = -h[1] * o.h / 2;
  let w = h[0] ? Math.max(1, (lx - ax) * h[0]) : o.w, hh = h[1] ? Math.max(1, (ly - ay) * h[1]) : o.h;
  if (keep && o.w > 0 && o.h > 0) { const k = h[0] && h[1] ? Math.max(w / o.w, hh / o.h) : h[0] ? w / o.w : hh / o.h; w = o.w * k; hh = o.h * k; }
  const mx = h[0] ? ax + (h[0] * w) / 2 : 0, my = h[1] ? ay + (h[1] * hh) / 2 : 0;
  const nc = { x: c.x + mx * cos - my * sin, y: c.y + mx * sin + my * cos };
  return { ...o, x: nc.x - w / 2, y: nc.y - hh / 2, w, h: hh };
}

export function Stage({ model, width, media, sel, text, api, readOnly, editingParas, onText, textVersion, cropping, part = "" }: {
  model: SlideModel; width: number; media: MediaUrl; sel: string[]; text: TextTarget | null; api: StageApi; readOnly: boolean;
  editingParas: EPara[] | null; onText: (paras: EPara[], height: number | null, fit: Fit | null) => void; textVersion: number; cropping?: string | null; part?: string; // part: the slide drawn, which a drag belongs to
}) {
  const k = width / model.w;
  const host = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [live, setLive] = useState<Map<string, Xfrm> | null>(null);
  const [band, setBand] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [guides, setGuides] = useState<Snap | null>(null);
  // set the moment a gesture ends (synchronously), so the lostpointercapture a pointerup brings with it ends nothing more
  const ended = useRef(true);
  const pt = (e: { clientX: number; clientY: number }) => { const r = host.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) / k, y: (e.clientY - r.top) / k }; };

  // the model with shapes where the drag has them right now
  const shown: SlideModel = live ? { ...model, shapes: model.shapes.map((s) => (s.layer === 2 && s.id && live.has(s.id) ? ({ ...s, xfrm: live.get(s.id)! } as Shape) : s)) } : model;

  const down = (e: React.PointerEvent) => {
    if (readOnly || e.button !== 0) return;
    ended.current = false;
    const t = e.target as HTMLElement;
    if (t.closest("[data-text-editor]") || t.closest("[data-crop]")) return;
    if (cropping) api.crop(null); // a click anywhere but the picture being cropped finishes cropping
    // the slide has no text input of its own: give the editor the keyboard, so Delete, the arrows and ⌘C work
    (host.current?.closest(".pptx") as HTMLElement | null)?.focus({ preventScroll: true });
    const handle = t.closest<HTMLElement>("[data-handle]")?.dataset.handle;
    const p = pt(e);
    if (handle) {
      const key = sel[0], s = findShape(model, key);
      if (!s?.id) return;
      const orig = new Map([[s.id, s.xfrm]]);
      const kind = handle === "rot" ? "rotate" : handle.startsWith("end") ? "end" : "resize";
      setDrag({ kind, part, keys: [key], start: p, orig, handle: kind === "resize" ? (handle.split(",").map(Number) as [number, number]) : kind === "end" ? [handle === "end1" ? 1 : 0, 0] : undefined, moved: false, shift: e.shiftKey });
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    const hit = t.closest<HTMLElement>("[data-key]")?.dataset.key;
    const key = hit !== undefined ? top(hit) : null; // a key of the slide as drawn (model, sel)
    // ending the typing can take away an empty text box, which moves the keys after it: from here on the shapes are
    // read from the slide as drawn by these keys, and handed on by the keys they have now (`now`) or their ids
    const now: (k: string) => string | null = text && (!key || key !== text.key) ? api.stopText() : (k) => k;
    const nows = (ks: string[]) => ks.map(now).filter((k): k is string => k !== null);
    if (key === null || !findShape(model, key)) {
      // an empty spot: drag a box to select every shape inside it
      if (!e.shiftKey) api.select([]);
      setDrag({ kind: "marquee", keys: e.shiftKey ? nows(sel) : [], start: p, orig: new Map(), moved: false, shift: e.shiftKey });
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    const s = findShape(model, key)!, keyNow = now(key);
    if (keyNow === null) return;
    if (s.locked) { api.select([keyNow]); return; }
    let keys = sel;
    if (e.shiftKey) keys = sel.includes(key) ? sel.filter((x) => x !== key) : [...sel, key];
    else if (!sel.includes(key)) keys = [key];
    api.select(nows(keys));
    if (text?.key === key) return;
    const orig = new Map(keys.map((kk) => { const sh = findShape(model, kk); return [sh?.id, sh?.xfrm] as const; }).filter((x): x is [string, Xfrm] => !!x[0] && !!x[1]));
    // a click on the one shape already selected (no drag) puts the caret in its text, as in PowerPoint
    // so does a click on an empty placeholder ("Click to add title")
    const again = !e.shiftKey && ((sel.length === 1 && sel[0] === key) || (s.kind === "sp" && !!s.body?.prompt)) ? keyNow : undefined;
    setDrag({ kind: "move", part, keys: nows(keys), start: p, orig, moved: false, shift: e.shiftKey, again, client: { x: e.clientX, y: e.clientY }, deep: hit !== undefined ? now(hit) ?? undefined : undefined });
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    const p = pt(e), dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (!drag.moved && Math.hypot(dx, dy) * k < 3) return;
    if (drag.kind === "marquee") {
      const b = { x: Math.min(p.x, drag.start.x), y: Math.min(p.y, drag.start.y), w: Math.abs(dx), h: Math.abs(dy) };
      setBand(b);
      const inside = model.shapes.filter((s) => s.layer === 2 && !s.locked && s.xfrm.x >= b.x && s.xfrm.y >= b.y && s.xfrm.x + s.xfrm.w <= b.x + b.w && s.xfrm.y + s.xfrm.h <= b.y + b.h).map((s) => s.key);
      api.select([...new Set([...drag.keys, ...inside])]);
      if (!drag.moved) setDrag({ ...drag, moved: true });
      return;
    }
    const next = new Map<string, Xfrm>();
    // a move: straight across or up and down with shift; smart guides snap it to the slide's edges and middle and to the
    // other shapes (option / alt moves it freely)
    let mx = dx, my = dy;
    if (drag.kind === "move") {
      if (e.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) my = 0; else mx = 0; }
      if (!e.altKey) {
        const sn = snapBox(around([...drag.orig.values()].map((o) => seen({ ...o, x: o.x + mx, y: o.y + my }))), model.shapes.filter((s) => s.layer === 2 && !(s.id && drag.orig.has(s.id))).map((s) => seen(s.xfrm)), model, 6 / k, { x: !e.shiftKey || mx !== 0, y: !e.shiftKey || my !== 0 });
        mx += sn.dx; my += sn.dy;
        setGuides(sn.gx.length || sn.gy.length ? sn : null);
      } else setGuides(null);
    }
    for (const [kk, o] of drag.orig) {
      if (drag.kind === "move") next.set(kk, { ...o, x: o.x + mx, y: o.y + my });
      else if (drag.kind === "resize") next.set(kk, resizeBox(o, drag.handle!, p, e.shiftKey));
      else if (drag.kind === "end") {
        // a line's end: the other end stays; which way it runs is in its flips, as PowerPoint writes it
        const [a, b] = ends(o), moving = drag.handle![0] === 1;
        let q = p;
        if (e.shiftKey) { const f = moving ? a : b, ddx = p.x - f.x, ddy = p.y - f.y, ang = Math.round(Math.atan2(ddy, ddx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(ddx, ddy); q = { x: f.x + len * Math.cos(ang), y: f.y + len * Math.sin(ang) }; }
        const s0 = moving ? a : q, e0 = moving ? q : b;
        next.set(kk, { ...o, x: Math.min(s0.x, e0.x), y: Math.min(s0.y, e0.y), w: Math.abs(e0.x - s0.x), h: Math.abs(e0.y - s0.y), flipH: s0.x > e0.x, flipV: s0.y > e0.y });
      }
      else {
        const c = { x: o.x + o.w / 2, y: o.y + o.h / 2 };
        let a = (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI + 90;
        if (e.shiftKey) a = Math.round(a / 15) * 15;
        next.set(kk, { ...o, rot: ((a % 360) + 360) % 360 });
      }
    }
    setLive(next);
    // the deck it moves on is the one at its first move (a pointerdown may have ended typing, a change of its own)
    if (!drag.moved) setDrag({ ...drag, moved: true, gen: api.gen() });
  };
  // a gesture ends one way only: a pointerup after it moved commits what it did (pointer.ts); a pointercancel, or the
  // pointer lost without a pointerup, puts everything back (a marquee's selection too) and commits nothing
  const end = (how: End) => {
    if (ended.current && how !== "up") return;
    ended.current = true;
    const did = gestureResult(how, !!drag?.moved, live);
    if (did && drag) api.commitBoxes([...did].map(([id, x]) => ({ id, box: { x: x.x, y: x.y, w: x.w, h: x.h, rot: x.rot, ...(drag.kind === "end" ? { flipH: x.flipH, flipV: x.flipV } : {}) } })), drag.part ?? part, drag.gen ?? api.gen());
    // a click (no drag) on its own slide puts the caret in the shape it was on
    else if (how === "up" && drag && !drag.moved && drag.again && drag.client && (drag.part ?? part) === part) typeAt(drag.again, drag.client, drag.deep);
    else if (how !== "up" && drag?.kind === "marquee") api.select(drag.keys);
    setDrag(null);
    setLive(null);
    setBand(null);
    setGuides(null);
  };
  const up = () => end("up"), cancelGesture = () => end("cancel"), lostGesture = () => end("lost");
  const typeAt = (key: string, client: { x: number; y: number }, deepKey?: string) => {
    // a shape with text inside a group: type in it directly
    const inner = deepKey && deepKey !== key ? findDeep(model, deepKey) : undefined;
    if (inner?.shape.kind === "sp" && inner.shape.body && !inner.shape.locked && !inner.shape.alt) { api.startText({ key: deepKey!, id: inner.shape.id, part }, client); return; }
    const s = findShape(model, key);
    if (!s || s.locked || s.alt) return;
    const r = host.current!.getBoundingClientRect(), p = { x: (client.x - r.left) / k, y: (client.y - r.top) / k };
    if (s.kind === "table") { const cell = cellAt(s, p); if (cell) api.startText({ key: s.key, cell, id: s.id, part }, client); return; }
    if (s.kind === "sp" && !s.connector && s.body) api.startText({ key: s.key, id: s.id, part }, client);
  };
  const dbl = (e: React.MouseEvent) => {
    if (readOnly) return;
    // the pointer was captured for dragging, so the event's target is the stage: look at what's under the pointer
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((n) => (n as HTMLElement).closest?.("[data-key]")) as HTMLElement | undefined;
    const hit = under?.closest<HTMLElement>("[data-key]")?.dataset.key;
    if (hit === undefined) return;
    const s = findShape(model, top(hit));
    if (!s || s.locked || (text?.key === s.key && s.kind !== "table") || text?.key === hit) return;
    if (s.kind === "table" || (s.kind === "sp" && !s.connector) || s.kind === "grp") typeAt(s.key, { x: e.clientX, y: e.clientY }, hit);
    else if (s.kind === "pic" && canCrop(s)) api.crop(s.key); // a picture: crop it, as a double-click does in PowerPoint
    else if (s.kind === "frame" && s.what === "chart" && s.chart) api.chart(s.key); // a chart: its data and settings, as PowerPoint's double-click selects it to edit
  };
  const menu = (e: React.MouseEvent) => {
    if (readOnly || (e.target as HTMLElement).closest("[data-text-editor]")) return;
    e.preventDefault();
    const under = document.elementsFromPoint(e.clientX, e.clientY).find((n) => (n as HTMLElement).closest?.("[data-key]")) as HTMLElement | undefined;
    const hit = under?.closest<HTMLElement>("[data-key]")?.dataset.key, key = hit !== undefined ? top(hit) : null;
    const keys = key && findShape(model, key) ? (sel.includes(key) ? sel : [key]) : [];
    if (key) api.select(keys);
    api.menu(e.clientX, e.clientY, keys);
  };

  const editing = text ? findDeep(model, text.key) : undefined;
  return (
    <div ref={host} className="pptx-stage-slide" style={{ width, height: model.h * k, position: "relative" }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancelGesture} onLostPointerCapture={lostGesture} onDoubleClick={dbl} onContextMenu={menu}>
      <SlideView model={shown} width={width} media={media} hideKey={text && !text.cell ? text.key : undefined} readSlide>
        {editing && editingParas && <TextEditor key={`${text!.id ?? text!.key}:${text!.cell ?? ""}:${textVersion}`} shape={editing.shape} dx={editing.dx} dy={editing.dy} cell={text!.cell} paras={editingParas} onChange={onText} onTab={api.tabCell} />}
      </SlideView>
      {!readOnly && !cropping && <Selection model={shown} keys={sel} k={k} single={sel.length === 1 && !text} />}
      {!readOnly && cropping && (() => { const s = findShape(model, cropping); return s?.kind === "pic" && canCrop(s) ? <CropBox key={s.id || cropping} s={s} k={k} url={s.part ? media(s.part) : null} toSlide={(e) => pt(e)} onDone={(c, b) => api.commitCrop(s.key, c, b)} /> : null; })()}
      {band && <div className="pptx-band" style={{ left: band.x * k, top: band.y * k, width: band.w * k, height: band.h * k }} />}
      {guides && (
        <svg className="pptx-guides" width={width} height={model.h * k} aria-hidden>
          {guides.gx.map((x) => <line key={`x${x}`} x1={x * k} x2={x * k} y1={0} y2={model.h * k} />)}
          {guides.gy.map((y) => <line key={`y${y}`} y1={y * k} y2={y * k} x1={0} x2={width} />)}
        </svg>
      )}
    </div>
  );
}

// ── Cropping a picture ───────────────────────────────────
/** Pictures that can be cropped here: drawn ones, not turned or flipped. */
export const canCrop = (s: Shape): s is PicShape => s.kind === "pic" && !!s.part && !s.locked && !s.alt && !s.xfrm.rot && !s.xfrm.flipH && !s.xfrm.flipV;
const CROP_HANDLES: [number, number][] = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
// The whole picture shows faintly where it lies on the slide; the frame's edges are dragged in or out over it (the
// picture never moves), or the picture is dragged inside the frame to choose what shows. A click elsewhere, Esc or
// Enter finishes.
function CropBox({ s, k, url, toSlide, onDone }: { s: PicShape; k: number; url: string | null; toSlide: (e: { clientX: number; clientY: number }) => { x: number; y: number }; onDone: (c: Crop, box: Xfrm) => void }) {
  const [live, setLive] = useState<{ crop: Crop; box: Xfrm } | null>(null);
  const drag = useRef<{ hx: number; hy: number; start: { x: number; y: number }; crop: Crop; box: Xfrm; full: { x: number; y: number; w: number; h: number } } | null>(null);
  const { crop: c, box: x } = live ?? { crop: s.crop, box: s.xfrm };
  const sw = 1 - c.l - c.r || 1, sh = 1 - c.t - c.b || 1;
  const full = { x: x.x - (c.l / sw) * x.w, y: x.y - (c.t / sh) * x.h, w: x.w / sw, h: x.h / sh };
  const MIN = 0.02, clamp = (v: number, hi: number) => Math.max(0, Math.min(hi, v));
  const start = (hx: number, hy: number) => (e: React.PointerEvent) => {
    e.stopPropagation(); e.preventDefault();
    drag.current = { hx, hy, start: toSlide(e), crop: c, box: x, full };
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* a pointer the browser no longer tracks */ }
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = toSlide(e), F = d.full;
    let { l, t, r, b } = d.crop;
    if (d.hx === 0 && d.hy === 0) {
      // the picture slides inside the frame: what's cut off one side is given back on the other
      const dx = (p.x - d.start.x) / F.w, dy = (p.y - d.start.y) / F.h;
      const mx = Math.max(-d.crop.l, Math.min(d.crop.r, -dx)), my = Math.max(-d.crop.t, Math.min(d.crop.b, -dy));
      l = d.crop.l + mx; r = d.crop.r - mx; t = d.crop.t + my; b = d.crop.b - my;
      setLive({ crop: { l, t, r, b }, box: d.box });
      return;
    }
    if (d.hx < 0) l = clamp((p.x - F.x) / F.w, 1 - r - MIN);
    if (d.hx > 0) r = clamp((F.x + F.w - p.x) / F.w, 1 - l - MIN);
    if (d.hy < 0) t = clamp((p.y - F.y) / F.h, 1 - b - MIN);
    if (d.hy > 0) b = clamp((F.y + F.h - p.y) / F.h, 1 - t - MIN);
    setLive({ crop: { l, t, r, b }, box: { ...d.box, x: F.x + l * F.w, y: F.y + t * F.h, w: (1 - l - r) * F.w, h: (1 - t - b) * F.h } });
  };
  // as the slide's gestures end (pointer.ts): a pointerup commits the crop it made; a cancel or a lost pointer puts the
  // picture back as it was and commits nothing (drag.current is cleared at once, so the lost capture after a pointerup
  // finds nothing to end)
  const end = (how: End) => { if (!drag.current) return; const did = gestureResult(how, !!live, live); drag.current = null; setLive(null); if (did) onDone(did.crop, did.box); };
  const up = () => end("up"), cancelCrop = () => end("cancel"), lostCrop = () => end("lost");
  const img = (o: number): CSSProperties => ({ position: "absolute", backgroundImage: url ? `url("${url}")` : undefined, backgroundSize: "100% 100%", opacity: o });
  return (
    <div data-crop="" style={{ position: "absolute", inset: 0, pointerEvents: "none" }} onPointerMove={move} onPointerUp={up} onPointerCancel={cancelCrop} onLostPointerCapture={lostCrop}>
      <div style={{ ...img(0.35), left: full.x * k, top: full.y * k, width: full.w * k, height: full.h * k }} />
      <div className="pptx-crop-frame" style={{ position: "absolute", left: x.x * k, top: x.y * k, width: x.w * k, height: x.h * k, overflow: "hidden", pointerEvents: "auto", cursor: "move" }} onPointerDown={start(0, 0)}>
        <div style={{ ...img(1), left: (full.x - x.x) * k, top: (full.y - x.y) * k, width: full.w * k, height: full.h * k }} />
      </div>
      {CROP_HANDLES.map(([hx, hy]) => (
        <span key={`${hx},${hy}`} className={`pptx-crop-handle ${hx && hy ? "corner" : hx ? "side" : "end"}`} style={{ left: (x.x + ((hx + 1) / 2) * x.w) * k, top: (x.y + ((hy + 1) / 2) * x.h) * k, cursor: `${CURSOR[`${hx},${hy}`]}-resize` }}
          onPointerDown={start(hx, hy)} />
      ))}
    </div>
  );
}

// the box a shape takes up on the slide, turned shapes by their turned corners
function seen(x: Xfrm) {
  if (!x.rot) return { x: x.x, y: x.y, w: x.w, h: x.h };
  const t = rad(x.rot), w = Math.abs(x.w * Math.cos(t)) + Math.abs(x.h * Math.sin(t)), h = Math.abs(x.w * Math.sin(t)) + Math.abs(x.h * Math.cos(t));
  return { x: x.x + x.w / 2 - w / 2, y: x.y + x.h / 2 - h / 2, w, h };
}
function cellAt(t: TableShape, p: { x: number; y: number }): string | null {
  const lx = p.x - t.xfrm.x, ly = p.y - t.xfrm.y;
  let y = 0;
  for (let r = 0; r < t.rows.length; r++) {
    let x = 0;
    for (let c = 0; c < t.cols.length; c++) {
      if (lx >= x && lx < x + t.cols[c] && ly >= y && ly < y + t.rows[r]) { const cell = t.cells.find((cc) => r >= cc.row && r < cc.row + cc.rowSpan && c >= cc.col && c < cc.col + cc.colSpan); return cell ? `${cell.row}:${cell.col}` : null; }
      x += t.cols[c];
    }
    y += t.rows[r];
  }
  return null;
}

// ── Selection boxes and handles ──────────────────────────
const LINES = new Set(["line", "straightConnector1", "bentConnector2", "bentConnector3", "bentConnector4", "bentConnector5", "curvedConnector2", "curvedConnector3", "curvedConnector4", "curvedConnector5"]);
const isLine = (s: Shape) => s.kind === "sp" && (s.connector || LINES.has(s.prst));
/** A line's two ends on the slide: it runs from the top-left corner unless it's flipped. */
const ends = (x: Xfrm) => [{ x: x.flipH ? x.x + x.w : x.x, y: x.flipV ? x.y + x.h : x.y }, { x: x.flipH ? x.x : x.x + x.w, y: x.flipV ? x.y : x.y + x.h }];
const HANDLES: [number, number][] = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]];
const CURSOR: Record<string, string> = { "-1,-1": "nwse", "1,1": "nwse", "1,-1": "nesw", "-1,1": "nesw", "0,-1": "ns", "0,1": "ns", "-1,0": "ew", "1,0": "ew" };
function Selection({ model, keys, k, single }: { model: SlideModel; keys: string[]; k: number; single: boolean }) {
  return (
    <>
      {keys.map((key) => {
        const s = findShape(model, key);
        if (!s) return null;
        const x = s.xfrm, line = isLine(s);
        const box: CSSProperties = { position: "absolute", left: x.x * k, top: x.y * k, width: Math.max(x.w * k, 1), height: Math.max(x.h * k, 1), transform: x.rot ? `rotate(${x.rot}deg)` : undefined, pointerEvents: "none" };
        if (line && !x.rot) {
          // a line: a handle on each end, no box
          const [a, b] = ends(x);
          return <div key={key} style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
            {single && !s.locked && [a, b].map((pnt, i) => <span key={i} data-handle={`end${i}`} className="pptx-handle end" style={{ left: pnt.x * k, top: pnt.y * k, cursor: "crosshair" }} />)}
            {!single && <svg style={{ position: "absolute", inset: 0, overflow: "visible" }} width="1" height="1"><line x1={a.x * k} y1={a.y * k} x2={b.x * k} y2={b.y * k} className="pptx-sel-line" /></svg>}
          </div>;
        }
        return (
          <div key={key} className="pptx-sel" style={box}>
            {single && !s.locked && HANDLES.filter(([hx, hy]) => !line || (hx !== 0 && hy !== 0)).map(([hx, hy]) => (
              <span key={`${hx},${hy}`} data-handle={`${hx},${hy}`} className="pptx-handle" style={{ left: `${(hx + 1) * 50}%`, top: `${(hy + 1) * 50}%`, cursor: `${CURSOR[`${hx},${hy}`]}-resize` }} />
            ))}
            {single && !s.locked && !line && <span data-handle="rot" className="pptx-handle rot" title="Rotate (shift: 15° steps)" />}
          </div>
        );
      })}
    </>
  );
}

// ── Typing on the slide ──────────────────────────────────
/** Where a DOM point is in the paragraphs (characters, a line break counting one). */
export function domPos(root: HTMLElement, node: Node, offset: number): Pos {
  const divs = [...root.children] as HTMLElement[];
  let p = divs.findIndex((d) => d.contains(node));
  if (p < 0) {
    if (node !== root) return { p: 0, o: 0 };
    // a point between paragraphs (a select-all ends after the last): the start of the next one, or the end of the last
    if (offset < divs.length) return { p: Math.max(0, offset), o: 0 };
    const last = divs[divs.length - 1];
    return last ? domPos(root, last, last.childNodes.length) : { p: 0, o: 0 };
  }
  const div = divs[p];
  let o = 0, done = false;
  const seen = new Set<object>(); // the editor's own zero-width spaces aren't characters; the author's are
  const walk = (n: Node) => {
    if (done) return;
    if (n === node && n.nodeType === 3) { const z = placeholderIn(n as Text, seen); o += offset - (z >= 0 && z < offset ? 1 : 0); done = true; return; }
    if (n === node) { for (let i = 0; i < offset && i < n.childNodes.length; i++) walk(n.childNodes[i]); done = true; return; }
    if (n.nodeType === 3) o += ownData(n as Text, seen).length;
    else if (n.nodeName === "BR" || (n as HTMLElement).dataset?.raw) o += 1; // a kept piece (an equation) is one character
    else n.childNodes.forEach(walk);
  };
  walk(div);
  return { p, o };
}
export function setDomPos(root: HTMLElement, pos: Pos): [Node, number] {
  const div = root.children[Math.min(pos.p, root.children.length - 1)] as HTMLElement | undefined;
  if (!div) return [root, 0];
  let left = pos.o;
  let found: [Node, number] | null = null;
  const seen = new Set<object>();
  const walk = (n: Node) => {
    if (found) return;
    if (n.nodeType === 3) { const t = (n as Text).data, z = placeholderIn(n as Text, seen), real = t.length - (z >= 0 ? 1 : 0); if (left <= real) { let i = 0, c = 0; while (c < left && i < t.length) { if (i !== z) c++; i++; } found = [n, i]; return; } left -= real; }
    else if (n.nodeName === "BR") left -= 1;
    else if ((n as HTMLElement).dataset?.raw) { if (left <= 0) { found = [n.parentNode!, [...n.parentNode!.childNodes].indexOf(n as ChildNode)]; return; } left -= 1; }
    else n.childNodes.forEach(walk);
  };
  walk(div);
  return found ?? [div, div.childNodes.length];
}
/** The selection inside the editor as a text range, or null. */
export function editorRange(root: HTMLElement): Range | null {
  const s = getSelection();
  if (!s || !s.rangeCount || !root.contains(s.anchorNode)) return null;
  return { from: domPos(root, s.anchorNode!, s.anchorOffset), to: domPos(root, s.focusNode!, s.focusOffset) };
}

let active: { root: HTMLElement; paras: EPara[]; lastRange: Range | null } | null = null;
let pending: Range | null = null, pendingPoint: { x: number; y: number } | null = null;
/** Where the selection should be when the text editor is next built (after a formatting change redraws it). */
export const keepRange = (r: Range | null) => { pending = r; };
/** Put the caret under this point (screen coordinates) when the text editor opens. */
export const caretAt = (p: { x: number; y: number } | null) => { pendingPoint = p; };
/** The text editor that's open, for the toolbar: its paragraphs as typed and the selection (kept when focus leaves). */
export const activeEditor = () => active;

export type Fit = { scale: number; reduce: number };
// PowerPoint's "shrink text on overflow" steps: the font scale and how much the line spacing is reduced at each
const FITS: Fit[] = [1, 0.925, 0.85, 0.775, 0.7, 0.625, 0.55, 0.475, 0.4, 0.325, 0.25].map((scale) => ({ scale, reduce: scale >= 1 ? 0 : scale > 0.9 ? 0.1 : 0.2 }));
/** The largest step at which the text fits the box: the spans are tried at each size and put back. */
function bestFit(root: HTMLElement, avail: number, cur: number): Fit {
  const spans = [...root.querySelectorAll<HTMLElement>("span")], divs = [...root.children] as HTMLElement[];
  const base = spans.map((sp) => parseFloat(sp.style.fontSize) || 18), bu = divs.map((d) => parseFloat(d.style.getPropertyValue("--bu-size")) || 0);
  const put = (f: number) => { spans.forEach((sp, i) => { sp.style.fontSize = `${(base[i] * f) / cur}px`; }); divs.forEach((d, i) => { if (bu[i]) d.style.setProperty("--bu-size", `${(bu[i] * f) / cur}px`); }); };
  let pick = FITS[FITS.length - 1];
  for (const f of FITS) { put(f.scale); if (root.scrollHeight <= avail + 0.5) { pick = f; break; } }
  put(cur);
  return pick;
}
function TextEditor({ shape, dx, dy, cell, paras, onChange, onTab }: { shape: Shape; dx: number; dy: number; cell?: string; paras: EPara[]; onChange: (p: EPara[], height: number | null, fit: Fit | null) => void; onTab: (dir: 1 | -1) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const body = shape.kind === "sp" ? shape.body : shape.kind === "table" && cell ? shape.cells.find((c) => `${c.row}:${c.col}` === cell)?.body : undefined;
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !body) return;
    buildEditor(root, body);
    active = { root, paras, lastRange: null };
    // which side of the editor's own filler something goes in, noted before it does (read-editor.ts)
    // words typed at the very start of a run that isn't a paragraph's start go where lookAt says they belong (the
    // look of what's right before them: a run, a line break, a field), not into the run after, wherever the browser
    // put the caret (read-editor.ts typingPlace)
    const note = (e: Event) => {
      const sel = getSelection();
      noteFillers(root, sel);
      const ev = e as InputEvent;
      if (ev.inputType !== "insertText" || !ev.data || !sel?.isCollapsed || !sel.anchorNode || !root.contains(sel.anchorNode)) return;
      const place = typingPlace(sel.anchorNode, sel.anchorOffset);
      if (!place) return;
      e.preventDefault();
      let t: Text, at: number;
      if ("into" in place) { t = place.into; at = place.at; t.insertData(at, ev.data); }
      else { t = document.createTextNode(ev.data); at = 0; if ("after" in place) place.after.parentNode!.insertBefore(t, place.after.nextSibling); else place.before.parentNode!.insertBefore(t, place.before); }
      sel.collapse(t, at + ev.data.length);
      root.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ev.data }));
    };
    root.addEventListener("beforeinput", note);
    root.focus();
    const sel = getSelection();
    if (sel) {
      const r = document.createRange();
      const hit = pendingPoint ? (document as any).caretRangeFromPoint?.(pendingPoint.x, pendingPoint.y) as globalThis.Range | null : null;
      if (pending) { const [a, ao] = setDomPos(root, pending.from), [b, bo] = setDomPos(root, pending.to); sel.removeAllRanges(); sel.setBaseAndExtent(a, ao, b, bo); active.lastRange = pending; }
      else if (hit && root.contains(hit.startContainer)) { sel.removeAllRanges(); sel.addRange(hit); }
      else { r.selectNodeContents(root); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
      pending = null; pendingPoint = null;
    }
    return () => { root.removeEventListener("beforeinput", note); if (active?.root === root) active = null; };
  }, []);
  useEffect(() => {
    const on = () => { const root = ref.current; if (root && active?.root === root) { const r = editorRange(root); if (r) active.lastRange = r; } };
    document.addEventListener("selectionchange", on);
    return () => document.removeEventListener("selectionchange", on);
  }, []);
  if (!body) return null;
  // where the body sits: the shape's frame (rotation included), then its text rectangle and insets
  let frame: CSSProperties, box: { l: number; t: number; r: number; b: number };
  if (shape.kind === "table") {
    const c = shape.cells.find((cc) => `${cc.row}:${cc.col}` === cell)!;
    const x = shape.cols.slice(0, c.col).reduce((a, b) => a + b, 0), y = shape.rows.slice(0, c.row).reduce((a, b) => a + b, 0);
    const w = shape.cols.slice(c.col, c.col + c.colSpan).reduce((a, b) => a + b, 0), h = shape.rows.slice(c.row, c.row + c.rowSpan).reduce((a, b) => a + b, 0);
    frame = { position: "absolute", left: shape.xfrm.x + dx + x, top: shape.xfrm.y + dy + y, width: w, height: h };
    box = { l: 0, t: 0, r: w, b: h };
  } else {
    const x = shape.xfrm;
    frame = { position: "absolute", left: x.x + dx, top: x.y + dy, width: x.w, height: x.h, transform: x.rot ? `rotate(${x.rot}deg)` : undefined };
    box = shape.kind === "sp" ? shape.geom.text : { l: 0, t: 0, r: x.w, b: x.h };
  }
  const [li, ti, ri, bi] = body.insets;
  const autofit = shape.kind === "sp" && body.autofit === "shape";
  const changed = () => {
    const root = ref.current;
    if (!root || !active) return;
    settleFillers(root, getSelection()); // the filler beside what was just put in goes; the author's zero-width spaces stay
    const next = readEditor(root, active.paras);
    // a shape that grows with its text (spAutoFit) is as tall as what's typed
    const height = autofit ? root.scrollHeight + ti + bi + (shape.xfrm.h - (box.b - box.t)) : null;
    // "shrink text on overflow" (normAutofit): the step at which it fits now, as PowerPoint works it out when you type
    const fit = body.autofit === "norm" ? bestFit(root, box.b - box.t - ti - bi, body.fontScale) : null;
    onChange(next, height, fit);
  };
  return (
    <div style={{ ...frame, zIndex: 5 }} data-text-editor="">
      <div style={{ position: "absolute", left: box.l, top: box.t, width: box.r - box.l, height: autofit ? "auto" : box.b - box.t, minHeight: box.b - box.t, boxSizing: "border-box", padding: `${ti}px ${ri}px ${bi}px ${li}px`, display: "flex", flexDirection: "column", justifyContent: body.anchor === "ctr" ? "center" : body.anchor === "b" ? "flex-end" : "flex-start" }}>
        <div ref={ref} className="pptx-text-edit" contentEditable suppressContentEditableWarning spellCheck
          style={{ whiteSpace: body.wrap ? "pre-wrap" : "pre", overflowWrap: "break-word", outline: "none", cursor: "text", minHeight: "1em", userSelect: "text" }}
          onInput={changed} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
          onPaste={(e) => { e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n")); }}
          onKeyDown={(e) => { if (e.key === "Tab") { e.preventDefault(); if (cell) onTab(e.shiftKey ? -1 : 1); else document.execCommand("insertText", false, "\t"); } }} />
      </div>
    </div>
  );
}
