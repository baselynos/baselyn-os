// A sheet's drawing: the charts, pictures and shapes that float over its cells, each held by an anchor (the cell its
// corner sits in plus an offset). Charts and pictures are the editor's to show, move, resize and delete; anything else
// (shapes, text boxes, controls) is kept as the file wrote it and only moved with its cells. No DOM.
// Built from ECMA-376 Part 1, 20.5 (DrawingML spreadsheet drawing: twoCellAnchor, oneCellAnchor, absoluteAnchor, from /
// to, graphicFrame, pic) and 20.1.2.2 (EMU: 914,400 to the inch, 9,525 to a screen pixel).
import { MAX_COLS, MAX_ROWS, type Book, type Rect, type Sheet } from "./model.ts";
import { all, attrKey, attrOf, edit, kid, kids, local, parse, parseOne, raw, type El, type Fix, type Scope } from "./xml.ts";
import type { Axis } from "./layout.ts";
import { colAxis, indexAt, posOf, rowAxis } from "./layout.ts";

export const EMU = 9525; // per screen pixel
/** A corner of an anchor: the cell and how far into it (EMU). */
export type Corner = { c: number; dx: number; r: number; dy: number };
/** two: both corners follow their cells; one: the top-left follows, the size is fixed (ext); abs: fixed on the page. */
export type Anchor = { k: "two" | "one" | "abs"; from: Corner; to?: Corner; ext?: { cx: number; cy: number }; at?: { x: number; y: number }; editAs?: string };
export type Pic = { path: string; type: string; name?: string; descr?: string; data?: Uint8Array; cx?: number; cy?: number }; // data: a picture added here (cx/cy its size, EMU)
export type Item =
  // raw: the anchor as its drawing wrote it; m: the namespaces in scope where it sat there (what its prefixes mean)
  | { k: "chart"; id: number; anchor: Anchor; chart: import("./chart.ts").Chart; raw?: string; rid?: string; name?: string; m?: Scope }
  | { k: "pic"; id: number; anchor: Anchor; pic: Pic; raw?: string; rid?: string; m?: Scope }
  | { k: "other"; id: number; anchor: Anchor; raw: string; m?: Scope };
export type Drawing = { path?: string; items: readonly Item[] };

// ── Reading ──────────────────────────────────────────────
const corner = (el: El | undefined): Corner => ({ c: Number(kid(el, "col")?.t ?? 0), dx: Number(kid(el, "colOff")?.t ?? 0), r: Number(kid(el, "row")?.t ?? 0), dy: Number(kid(el, "rowOff")?.t ?? 0) });
export function anchorOf(el: El): Anchor | null {
  const ln = local(el.n), inner = ln === "AlternateContent" ? kid(kid(el, "Choice"), "xdr:twoCellAnchor") ?? kid(kid(el, "Choice"), "xdr:oneCellAnchor") ?? kid(kid(el, "Fallback"), "xdr:twoCellAnchor") : el;
  if (!inner) return null;
  const k = local(inner.n), ext = kid(inner, "ext"), pos = kid(inner, "pos");
  if (k === "twoCellAnchor") return { k: "two", from: corner(kid(inner, "from")), to: corner(kid(inner, "to")), ...(inner.a.editAs ? { editAs: inner.a.editAs } : {}) };
  if (k === "oneCellAnchor") return { k: "one", from: corner(kid(inner, "from")), ext: { cx: Number(ext?.a.cx ?? 0), cy: Number(ext?.a.cy ?? 0) } };
  if (k === "absoluteAnchor") return { k: "abs", from: { c: 0, dx: 0, r: 0, dy: 0 }, at: { x: Number(pos?.a.x ?? 0), y: Number(pos?.a.y ?? 0) }, ext: { cx: Number(ext?.a.cx ?? 0), cy: Number(ext?.a.cy ?? 0) } };
  return null;
}
/** The anchors of a drawing part, each read as a chart (its part through `chartAt`), a picture, or something kept whole. */
export function readDrawing(src: string, rels: { id: string; target: string; type: string }[], chartAt: (path: string) => import("./chart.ts").Chart | null, start: number): Item[] {
  const root = parse(src), out: Item[] = [];
  let id = start;
  for (const el of root.k) {
    const anchor = anchorOf(el);
    if (!anchor) continue;
    const xml = raw(src, el), frame = local(el.n) !== "AlternateContent" ? kid(el, "graphicFrame") : undefined, pic = local(el.n) !== "AlternateContent" ? kid(el, "pic") : undefined;
    const chartRid = frame ? attrOf(all(frame, "c:chart")[0], "r:id") : undefined;
    if (chartRid) {
      const rel = rels.find((r) => r.id === chartRid), chart = rel ? chartAt(rel.target) : null;
      if (chart) { out.push({ k: "chart", id: id++, anchor, chart, raw: xml, rid: chartRid, name: kid(kid(frame, "nvGraphicFramePr"), "cNvPr")?.a.name, m: el.m }); continue; }
    }
    if (pic) {
      // a picture linked to a file outside (r:link anywhere in it) is kept whole, not shown as the editor's own
      const linked = (x: El): boolean => attrKey(x, "r:link") !== undefined || x.k.some(linked);
      const rid = attrOf(all(pic, "a:blip")[0], "r:embed"), rel = rels.find((r) => r.id === rid), nv = kid(kid(pic, "nvPicPr"), "cNvPr");
      if (rel && !linked(pic)) { out.push({ k: "pic", id: id++, anchor, raw: xml, rid, m: el.m, pic: { path: rel.target, type: mimeOf(rel.target), ...(nv?.a.name ? { name: nv.a.name } : {}), ...(nv?.a.descr ? { descr: nv.a.descr } : {}) } }); continue; }
    }
    out.push({ k: "other", id: id++, anchor, raw: xml, m: el.m });
  }
  return out;
}
export const mimeOf = (p: string) => ({ png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", tif: "image/tiff", tiff: "image/tiff", emf: "image/x-emf", wmf: "image/x-wmf", svg: "image/svg+xml", webp: "image/webp" } as Record<string, string>)[p.slice(p.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

// ── Where an anchor sits on screen ───────────────────────
export type Box = { x: number; y: number; w: number; h: number };
export function boxOf(a: Anchor, X: Axis, Y: Axis): Box {
  if (a.k === "abs") return { x: (a.at?.x ?? 0) / EMU, y: (a.at?.y ?? 0) / EMU, w: (a.ext?.cx ?? 0) / EMU, h: (a.ext?.cy ?? 0) / EMU };
  const x = posOf(X, Math.min(a.from.c, X.n)) + a.from.dx / EMU, y = posOf(Y, Math.min(a.from.r, Y.n)) + a.from.dy / EMU;
  if (a.k === "one" || !a.to) return { x, y, w: (a.ext?.cx ?? 0) / EMU, h: (a.ext?.cy ?? 0) / EMU };
  const x2 = posOf(X, Math.min(a.to.c, X.n)) + a.to.dx / EMU, y2 = posOf(Y, Math.min(a.to.r, Y.n)) + a.to.dy / EMU;
  return { x, y, w: Math.max(4, x2 - x), h: Math.max(4, y2 - y) };
}
const cornerAt = (X: Axis, Y: Axis, x: number, y: number): Corner => {
  const c = indexAt(X, Math.max(0, x)), r = indexAt(Y, Math.max(0, y));
  return { c, dx: Math.max(0, Math.round((x - posOf(X, c)) * EMU)), r, dy: Math.max(0, Math.round((y - posOf(Y, r)) * EMU)) };
};
/** The same kind of anchor, moved and sized to a box on screen. */
export function anchorAt(a: Anchor, b: Box, X: Axis, Y: Axis): Anchor {
  const from = cornerAt(X, Y, b.x, b.y);
  if (a.k === "abs") return { ...a, at: { x: Math.round(b.x * EMU), y: Math.round(b.y * EMU) }, ext: { cx: Math.round(b.w * EMU), cy: Math.round(b.h * EMU) } };
  if (a.k === "one") return { ...a, from, ext: { cx: Math.round(b.w * EMU), cy: Math.round(b.h * EMU) } };
  return { ...a, from, to: cornerAt(X, Y, b.x + b.w, b.y + b.h) };
}
/** An anchor for a new chart or picture: both corners on cells, `w` × `h` px from the top-left of a cell. */
export function newAnchor(X: Axis, Y: Axis, r: number, c: number, w: number, h: number): Anchor {
  return anchorAt({ k: "two", from: { r, c, dx: 0, dy: 0 } }, { x: posOf(X, c), y: posOf(Y, r), w, h }, X, Y);
}

// ── Moving with rows and columns ─────────────────────────
function moveCorner(p: Corner, axis: "row" | "col", at: number, n: number): Corner {
  const v = axis === "row" ? p.r : p.c, max = axis === "row" ? MAX_ROWS - 1 : MAX_COLS - 1;
  let next = v, off = axis === "row" ? p.dy : p.dx;
  if (n > 0) { if (v >= at) next = Math.min(max, v + n); }
  else if (v >= at - n) next = v + n;
  else if (v >= at) { next = at; off = 0; } // its row went: it sits at the top of what's left, as in Excel
  return axis === "row" ? { ...p, r: next, dy: off } : { ...p, c: next, dx: off };
}
/** An anchor after rows or columns went in or out, as its editAs says (ECMA-376 Part 1, 20.5.2.33 ST_EditAs; Excel's
 *  "Move and size with cells", "Move but don't size", "Don't move or size"): twoCell (the default) has each corner
 *  follow its own cell, so it stretches; oneCell moves with its top-left cell and keeps its size; absolute keeps its
 *  place on the page, as does an absoluteAnchor; a oneCellAnchor moves with its cell (its size is its own). The place
 *  and size are physical: with rows and columns of uneven sizes they're worked out from those sizes before and after
 *  (`was` / `now`: the sheet's row and column axes on each side; without them, as if every row and column were alike). */
export function shiftAnchor(a: Anchor, axis: "row" | "col", at: number, n: number, was?: { X: Axis; Y: Axis }, now?: { X: Axis; Y: Axis }): Anchor {
  if (a.k === "abs") return a;
  if (a.editAs === "absolute") return was && now ? keepPlace(a, was, now) : a;
  const from = moveCorner(a.from, axis, at, n);
  if (!a.to) return { ...a, from };
  if (a.editAs === "oneCell") {
    if (was && now) return keepSize(a, from, was, now);
    const d = axis === "row" ? from.r - a.from.r : from.c - a.from.c, max = axis === "row" ? MAX_ROWS - 1 : MAX_COLS - 1;
    const to = axis === "row" ? { ...a.to, r: Math.min(max, Math.max(0, a.to.r + d)) } : { ...a.to, c: Math.min(max, Math.max(0, a.to.c + d)) };
    return { ...a, from, to };
  }
  return { ...a, from, to: moveCorner(a.to, axis, at, n) };
}
/** An anchor at the same place on the page and the same size, on rows and columns sized as `now` says. */
function keepPlace(a: Anchor, was: { X: Axis; Y: Axis }, now: { X: Axis; Y: Axis }): Anchor {
  const b = boxOf(a, was.X, was.Y), out = anchorAt(a, b, now.X, now.Y);
  return out.from.r === a.from.r && out.from.c === a.from.c && out.from.dx === a.from.dx && out.from.dy === a.from.dy && (!a.to || (out.to!.r === a.to.r && out.to!.c === a.to.c && out.to!.dx === a.to.dx && out.to!.dy === a.to.dy)) ? a : out;
}
/** An anchor whose top-left corner is `from` (on `now`'s rows and columns) and whose size is what it had on `was`'s. */
function keepSize(a: Anchor, from: Corner, was: { X: Axis; Y: Axis }, now: { X: Axis; Y: Axis }): Anchor {
  const b = boxOf(a, was.X, was.Y), x = posOf(now.X, from.c) + from.dx / EMU, y = posOf(now.Y, from.r) + from.dy / EMU;
  const to = cornerAt(now.X, now.Y, x + b.w, y + b.h);
  return a.to && to.r === a.to.r && to.c === a.to.c && to.dx === a.to.dx && to.dy === a.to.dy && from === a.from ? a : { ...a, from, to };
}
/** A sheet's anchors after its rows' heights or columns' widths changed (or rows were hidden): absolute ones keep their
 *  place on the page, oneCell ones their size, twoCell ones follow their cells (`before` → `after`, the same cells). */
export function resizedDrawing(before: Sheet, after: Sheet): Sheet["drawing"] {
  const d = after.drawing;
  if (!d?.items.some((x) => x.anchor.k === "two" && (x.anchor.editAs === "absolute" || x.anchor.editAs === "oneCell"))) return d;
  const was = { X: colAxis(before, MAX_COLS), Y: rowAxis(before, MAX_ROWS) }, now = { X: colAxis(after, MAX_COLS), Y: rowAxis(after, MAX_ROWS) };
  let changed = false;
  const items = d.items.map((x) => {
    const a = x.anchor;
    if (a.k !== "two" || !a.to || (a.editAs !== "absolute" && a.editAs !== "oneCell")) return x;
    const next = a.editAs === "absolute" ? keepPlace(a, was, now) : keepSize(a, a.from, was, now);
    if (next === a) return x;
    changed = true;
    return { ...x, anchor: next };
  });
  return changed ? { ...d, items } : d;
}
export const sameAnchor = (a: Anchor, b: Anchor) => JSON.stringify(a) === JSON.stringify(b);
/** The anchor elements in an anchor as written: itself, or the ones inside its markup-compatibility choices. */
function anchorEls(root: El): El[] {
  const ln = local(root.n);
  if (ln !== "AlternateContent") return [root];
  return [...kids(root, "mc:Choice"), ...kids(root, "mc:Fallback")].flatMap((b) => b.k.filter((k) => ["twoCellAnchor", "oneCellAnchor", "absoluteAnchor"].includes(local(k.n))));
}
/** An anchor's XML as it was written, with its corners (and size) brought to `a`, read through the scanner (`scope`:
 *  the namespaces where it sits in its drawing). `more` makes other edits in the same pass (a chart's new r:id). */
export function patchAnchor(xml: string, a: Anchor, scope?: Scope, more?: (el: El) => Fix): string {
  const root = parseOne(xml, scope), to = new Map<El, Fix>();
  for (const an of anchorEls(root)) {
    const ends: [El | undefined, Corner | undefined][] = [[kid(an, "from"), a.from], [kid(an, "to"), a.to]];
    for (const [end, p] of ends) {
      if (!end || !p) continue;
      for (const [nm, v] of [["col", p.c], ["colOff", p.dx], ["row", p.r], ["rowOff", p.dy]] as const) { const x = kid(end, nm); if (x) to.set(x, { text: String(v) }); }
    }
    const ext = kid(an, "ext"), pos = kid(an, "pos");
    if (a.ext && ext) to.set(ext, { set: { cx: a.ext.cx, cy: a.ext.cy } });
    if (a.at && pos) to.set(pos, { set: { x: a.at.x, y: a.at.y } });
  }
  return edit(xml, root, (el) => to.get(el) ?? more?.(el));
}
const corner2 = (tagName: string, p: Corner) => `<xdr:${tagName}><xdr:col>${p.c}</xdr:col><xdr:colOff>${p.dx}</xdr:colOff><xdr:row>${p.r}</xdr:row><xdr:rowOff>${p.dy}</xdr:rowOff></xdr:${tagName}>`;
/** A new anchor element around some content (a graphicFrame or a pic). */
export function anchorXml(a: Anchor, body: string): string {
  if (a.k === "abs") return `<xdr:absoluteAnchor><xdr:pos x="${a.at?.x ?? 0}" y="${a.at?.y ?? 0}"/><xdr:ext cx="${a.ext?.cx ?? 0}" cy="${a.ext?.cy ?? 0}"/>${body}<xdr:clientData/></xdr:absoluteAnchor>`;
  if (a.k === "one") return `<xdr:oneCellAnchor>${corner2("from", a.from)}<xdr:ext cx="${a.ext?.cx ?? 0}" cy="${a.ext?.cy ?? 0}"/>${body}<xdr:clientData/></xdr:oneCellAnchor>`;
  return `<xdr:twoCellAnchor${a.editAs ? ` editAs="${a.editAs}"` : ""}>${corner2("from", a.from)}${corner2("to", a.to ?? a.from)}${body}<xdr:clientData/></xdr:twoCellAnchor>`;
}
/** Which cells an anchor covers (for "a chart under these cells"). */
export const anchorRect = (a: Anchor): Rect => ({ r1: a.from.r, c1: a.from.c, r2: a.to?.r ?? a.from.r, c2: a.to?.c ?? a.from.c });

// ── Changing the drawing ─────────────────────────────────
const putItems = (book: Book, si: number, items: Item[]): Book => {
  const sh = book.sheets[si];
  return { ...book, sheets: book.sheets.map((s, i) => (i === si ? { ...sh, drawing: { ...(sh.drawing ?? {}), items } } : s)) };
};
export const nextItemId = (book: Book) => 1 + Math.max(0, ...book.sheets.flatMap((s) => s.drawing?.items.map((x) => x.id) ?? []));
/** An item before it has an id. */
export type NewItem = { [K in Item["k"]]: Omit<Extract<Item, { k: K }>, "id"> }[Item["k"]];
export function addItem(book: Book, si: number, item: NewItem): { book: Book; id: number } {
  const id = nextItemId(book);
  return { book: putItems(book, si, [...(book.sheets[si].drawing?.items ?? []), { ...item, id } as Item]), id };
}
export function setItem(book: Book, si: number, id: number, fn: (it: Item) => Item): Book {
  const items = book.sheets[si].drawing?.items ?? [];
  return items.some((x) => x.id === id) ? putItems(book, si, items.map((x) => (x.id === id ? fn(x) : x))) : book;
}
export function removeItem(book: Book, si: number, id: number): Book {
  const items = book.sheets[si].drawing?.items ?? [];
  return items.some((x) => x.id === id) ? putItems(book, si, items.filter((x) => x.id !== id)) : book;
}
/** A sheet's drawing after rows or columns were inserted or deleted on it: every anchor as its editAs says, physically
 *  (`after`: the sheet with its rows' heights and columns' widths moved too). */
export function shiftDrawing(sh: Sheet, axis: "row" | "col", at: number, n: number, after?: Sheet): Sheet["drawing"] {
  if (!sh.drawing) return undefined;
  const physical = after && sh.drawing.items.some((x) => x.anchor.k === "two" && (x.anchor.editAs === "absolute" || x.anchor.editAs === "oneCell"));
  const was = physical ? { X: colAxis(sh, MAX_COLS), Y: rowAxis(sh, MAX_ROWS) } : undefined, now = physical ? { X: colAxis(after!, MAX_COLS), Y: rowAxis(after!, MAX_ROWS) } : undefined;
  return { ...sh.drawing, items: sh.drawing.items.map((x) => ({ ...x, anchor: shiftAnchor(x.anchor, axis, at, n, was, now) })) };
}
/** Every chart's formulas rewritten (cells moved, a sheet renamed or deleted); the same drawing when none changed. */
export function mapDrawingFormulas(d: Sheet["drawing"], fn: (ch: import("./chart.ts").Chart) => import("./chart.ts").Chart): Sheet["drawing"] {
  if (!d) return d;
  let changed = false;
  const items = d.items.map((x) => { if (x.k !== "chart") return x; const ch = fn(x.chart); if (ch === x.chart) return x; changed = true; return { ...x, chart: ch }; });
  return changed ? { ...d, items } : d;
}
