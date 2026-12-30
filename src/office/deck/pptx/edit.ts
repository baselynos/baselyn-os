// Changing a PowerPoint deck: shapes on a slide, the slides themselves, speaker notes. Each change touches only the parts
// it has to (the slide, its relationships, presentation.xml for the slide list, [Content_Types].xml for new parts) and
// leaves every other part exactly as it was. New XML is what PowerPoint itself writes for the same object (checked
// against files it saved). Shapes are addressed by `key`: element positions inside the slide's p:spTree ("4", or
// "4/2" inside a group). Pure: every function returns a new package (pkg.ts keeps the old one for undo).
import { CT, IMAGE_CT, NS, RT, addRel, sameType, bytesOf, contentType, dropOverride, dropRel, edit, ensureDefault, freeName, has, mainPart, names, relOfType, relative, relsName, relsOf, setOverride, slideRefs, withParts, xmlOf, type Pkg } from "./pkg.ts";
import { at, clone, deep, el, elsOf, ensure, every, first, isX, put, textIn, trimS, writeEl, type X } from "./xml.ts";
import { colorEl, parasFromEdit, parasFromText, readParas, writeParas, type EPara } from "./text.ts";
import { placeholderParents, slideModel } from "./model.ts";
import { relAttr } from "./check.ts";
import { commentPartOf, stripCommentRel } from "./comments.ts";

export const EMU = 12700;
const emu = (pt: number) => Math.round(pt * EMU);
export const GRPSPPR_ORDER = ["a:xfrm", "a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill", "a:effectLst", "a:effectDag", "a:scene3d", "a:extLst"] as const;
export const SPPR_ORDER = ["a:xfrm", "a:custGeom", "a:prstGeom", "a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill", "a:ln", "a:effectLst", "a:effectDag", "a:scene3d", "a:sp3d", "a:extLst"] as const;
const SP_FILLS = ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"];
const LN_ORDER = ["a:noFill", "a:solidFill", "a:gradFill", "a:pattFill", "a:prstDash", "a:custDash", "a:round", "a:bevel", "a:miter", "a:headEnd", "a:tailEnd", "a:extLst"];
// the schema's choices (xsd:choice) that the setters write: one child of each, never two
const LN_FILLS = ["a:noFill", "a:solidFill", "a:gradFill", "a:pattFill"]; // EG_LineFillProperties
const LN_DASHES = ["a:prstDash", "a:custDash"]; // EG_LineDashProperties
/** One of a choice: every rival (and any earlier one of its own kind) goes, then the new one, if any, goes in its place
 *  in the schema's order. */
function putChoice(parent: X, choice: X | null, rivals: readonly string[], order: readonly string[]) {
  parent.kids = parent.kids.filter((k) => !isX(k) || !rivals.includes(k.tag));
  if (choice) put(parent, choice, order as string[]);
}

// ── Finding shapes ───────────────────────────────────────
export const treeOf = (slide: X) => at(slide, "p:cSld", "p:spTree")!;
/** The element at `key` and the element that holds it. */
export function find(slide: X, key: string): { parent: X; el: X } | null {
  let parent = treeOf(slide);
  let cur: X | undefined;
  for (const seg of key.split("/")) {
    if (cur) parent = cur;
    cur = elsOf(parent)[Number(seg)];
    if (!cur) return null;
  }
  return cur ? { parent, el: cur } : null;
}
const keyOf = (parent: X, child: X, prefix = "") => `${prefix}${elsOf(parent).indexOf(child)}`;
/** The key of the shape whose id is `id` (inside groups too), wherever it is now: positions change when shapes are
 *  reordered, added, deleted or grouped; ids don't. */
export function keyOfId(slide: X, id: string): string | null {
  const walk = (parent: X, prefix: string): string | null => {
    const kids = elsOf(parent);
    for (let i = 0; i < kids.length; i++) {
      const e = kids[i], own = shapeId(e);
      if (own === id) return `${prefix}${i}`;
      if (e.tag === "p:grpSp") { const k = walk(e, `${prefix}${i}/`); if (k) return k; }
    }
    return null;
  };
  return walk(treeOf(slide), "");
}
/** Where the shape at `key` in one version of a slide is in another (by its id): a drag or a selection made on the
 *  slide as drawn, after something took a shape away; null when it's gone or has no id. */
export function remapKey(from: Pkg, to: Pkg, part: string, key: string): string | null {
  const a = xmlOf(from, part), b = xmlOf(to, part), id = a ? idOfKey(a, key) : null;
  return id && b ? keyOfId(b, id) : null;
}
/** A text box with nothing in it, which goes when typing in it ends, as in PowerPoint: a text box (txBox), never a
 *  placeholder, whose paragraphs hold only white space and line breaks. A field (even one with nothing cached), an
 *  equation or anything else kept in a paragraph is something. */
export function isEmptyTextBox(slide: X, key: string): boolean {
  const f = find(slide, key);
  if (!f || f.el.tag !== "p:sp") return false;
  const nv = first(f.el, "p:nvSpPr"), tx = first(nv, "p:cNvSpPr")?.attrs.txBox;
  if (first(first(nv, "p:nvPr"), "p:ph") || (tx !== "1" && tx !== "true")) return false;
  for (const p of every(first(f.el, "p:txBody"), "a:p")) for (const k of elsOf(p)) {
    if (k.tag === "a:pPr" || k.tag === "a:endParaRPr" || k.tag === "a:br" || (k.tag === "a:r" && !textIn(first(k, "a:t")).trim())) continue;
    return false;
  }
  return true;
}
/** Typing ends in the shape at `key`: an empty text box goes (isEmptyTextBox). Returns the deck after, and where a key
 *  of the slide before is now (by its shape's id; null for the box taken away), so whatever acts next acts on the
 *  shape it meant, not on the one that moved into its place. */
export function endTyping(pkg: Pkg, part: string, key: string | null): { pkg: Pkg; now: (k: string) => string | null } {
  const x = xmlOf(pkg, part);
  if (key === null || !x || !isEmptyTextBox(x, key)) return { pkg, now: (k) => k };
  const after = removeShapes(pkg, part, [key]);
  return { pkg: after, now: (k) => remapKey(pkg, after, part, k) };
}
/** Whether the shape at `key` is a placeholder (p:ph), whatever kind of shape it is: p:sp, p:pic, p:graphicFrame, p:grpSp
 *  (the first form of one written in mc:AlternateContent). */
export function isPlaceholder(slide: X, key: string): boolean {
  const f = find(slide, key), one = f && formsOf(f.el)[0];
  return !!(one && phOfForm(one));
}
/** The shapes a waiting operation was for (its slide and their ids), as keys of the slide `part` now; null when it was
 *  for another slide, or any of them is gone. Ids are only unique within a slide, so the slide decides first. */
export function targetKeys(pkg: Pkg, part: string, t: { part: string; ids: string[] } | null): string[] | null {
  if (!t || !t.ids.length || t.part !== part) return null;
  const x = xmlOf(pkg, part), ks = t.ids.map((id) => (x ? keyOfId(x, id) : null));
  return ks.every((k): k is string => k !== null) ? ks : null;
}
/** The id (p:cNvPr) of the shape at a key, as the slide is now. */
export function idOfKey(slide: X, key: string): string | null {
  const f = find(slide, key);
  if (!f) return null;
  return shapeId(f.el) || null;
}
// ── A table cell, held (the words being typed in it, the table menu: pending.ts) ──
/** A cell as something waiting holds it: its row's and column's own ids (a16:rowId / a16:colId, [MS-ODRAWXML]) when
 *  the file gives them, and how many rows and columns the table had, which keeps a cell known only by its numbers true:
 *  a row or column put in or taken out (an undo of one too) moves those numbers onto another cell. */
export type CellId = { rowId?: string; colId?: string; rows: number; cols: number };
const tableIn = (slide: X, key: string) => { const f = find(slide, key); return f ? deep(f.el, "a:tbl")[0] : undefined; };
export const rowIdOf = (tr: X | undefined) => deep(first(tr, "a:extLst"), "a16:rowId")[0]?.attrs.val;
export const colIdOf = (gc: X | undefined) => deep(first(gc, "a:extLst"), "a16:colId")[0]?.attrs.val;
/** Hold the cell "row:col" of a table. */
export function cellIdOf(tbl: X, cell: string): CellId | null {
  const [r, c] = cell.split(":").map(Number), trs = every(tbl, "a:tr"), gcs = every(first(tbl, "a:tblGrid"), "a:gridCol");
  return trs[r] && gcs[c] ? { rowId: rowIdOf(trs[r]), colId: colIdOf(gcs[c]), rows: trs.length, cols: gcs.length } : null;
}
/** The held cell in the table now ("row:col"): by its row's and column's ids where it had them, by its numbers only
 *  while the table has as many rows (columns) as it had; null when it's gone or can't be told. */
export function cellNowOf(tbl: X, id: CellId, cell: string): string | null {
  const [r0, c0] = cell.split(":").map(Number), trs = every(tbl, "a:tr"), gcs = every(first(tbl, "a:tblGrid"), "a:gridCol");
  const r = id.rowId !== undefined ? trs.findIndex((tr) => rowIdOf(tr) === id.rowId) : trs.length === id.rows ? r0 : -1;
  const c = id.colId !== undefined ? gcs.findIndex((gc) => colIdOf(gc) === id.colId) : gcs.length === id.cols ? c0 : -1;
  return r >= 0 && c >= 0 && r < trs.length && c < gcs.length ? `${r}:${c}` : null;
}
/** Where typing starts, read from the deck as it is now: the shape with the caller's id when it knows one, else the
 *  shape at the key now, with that shape's id, on this slide (`part`: ids are only unique within a slide); in a table,
 *  the cell held by its row's and column's ids (cellIdOf). Null when there's no such shape, or it has no id: a key alone
 *  is only a place, and the editor never types into a place. */
export function textTarget<T extends { key: string; id?: string; part?: string; cell?: string; cellId?: CellId }>(pkg: Pkg, part: string, t: T): T | null {
  const x = xmlOf(pkg, part);
  if (!x || (t.part && t.part !== part)) return null;
  const key = t.id ? keyOfId(x, t.id) : t.key, id = key !== null ? idOfKey(x, key) : null;
  if (key === null || !id || (t.id && id !== t.id)) return null;
  if (!t.cell) return { ...t, key, id, part };
  const tbl = tableIn(x, key), cellId = tbl ? cellIdOf(tbl, t.cell) : null;
  return cellId ? { ...t, key, id, part, cellId } : null;
}
/** A text being edited, found again after the slide changed under it (by its slide and its shape's id; in a table, its
 *  cell by cellNowOf); null when the shape or the cell is gone or can't be told, when it's another slide's (the same id
 *  on another slide is another shape), and with no id: a key alone is only a place, and another shape may be there now. */
export function retarget<T extends { key: string; id?: string; part?: string; cell?: string; cellId?: CellId }>(pkg: Pkg, part: string, t: T): T | null {
  if (!t.id || (t.part && t.part !== part)) return null;
  const x = xmlOf(pkg, part), key = x ? keyOfId(x, t.id) : null;
  if (key === null) return null;
  if (t.cell) {
    const tbl = tableIn(x!, key), cell = tbl && t.cellId ? cellNowOf(tbl, t.cellId, t.cell) : null;
    if (!cell) return null;
    return key === t.key && cell === t.cell ? t : { ...t, key, cell };
  }
  return key === t.key ? t : { ...t, key };
}
const nvOf = (sp: X) => elsOf(sp).find((k) => /^p:nv/.test(k.tag));
// A shape's id and name are in its p:cNvPr; native ink ([MS-PPTX] p:contentPart, written in mc:AlternateContent with a
// picture to fall back on) keeps them in p14:cNvPr. Every form of one shape carries the same id.
const ID_TAGS = new Set(["p:cNvPr", "p14:cNvPr"]);
export const isIdEl = (x: X) => ID_TAGS.has(x.tag);
/** The element holding one form's id and name. */
export const cNvPrOf = (one: X): X | undefined => (one.tag === "p:contentPart" ? at(one, "p14:nvContentPartPr", "p14:cNvPr") : at(nvOf(one) ?? el("x"), "p:cNvPr"));
/** A shape's id: its own, or for one written in mc:AlternateContent, its forms' (the first that has one). */
export const shapeId = (e: X): string | undefined => formsOf(e).map(cNvPrOf).find((c) => c?.attrs.id)?.attrs.id;
/** Every element holding an id in `x` and everything in it, every form of every shape (what a copy renumbers). */
export const idElsIn = (x: X): X[] => [x, ...allEls(x)].filter(isIdEl);
const SHAPE_TAGS = new Set(["p:sp", "p:grpSp", "p:graphicFrame", "p:cxnSp", "p:pic", "p:contentPart", "mc:AlternateContent"]);
/** The shapes on a slide whose id a shape before them already has (each shape once: one in mc:AlternateContent is one,
 *  a group's shapes in the form drawn). */
function sharedIds(slide: X): X[] {
  const seen = new Set<string>(), out: X[] = [];
  const walk = (parent: X) => {
    for (const e of elsOf(parent)) {
      if (!SHAPE_TAGS.has(e.tag)) continue;
      const id = shapeId(e);
      if (id !== undefined) { if (seen.has(id)) out.push(e); else seen.add(id); }
      const drawn = drawnForm(e);
      if (drawn.tag === "p:grpSp") walk(drawn);
    }
  };
  walk(treeOf(slide));
  return out;
}
/** A deck as the editor works on it: everything it does finds a shape by its id, so on a slide where two shapes share
 *  one (some programs write that), each later one gets an id of its own, in every form of it. Animations and connectors
 *  that named the id keep naming the first shape that has it. The deck is returned as it was when nothing had to. */
export function uniqueIds(pkg: Pkg): Pkg {
  let p = pkg;
  for (const s of slideRefs(pkg)) {
    const x = xmlOf(p, s.part);
    if (!x || !sharedIds(x).length) continue;
    p = edit(p, s.part, (slide) => {
      const next = idMaker(p, s.part, slide);
      for (const e of sharedIds(slide)) { const id = String(next()); for (const one of formsOf(e)) { const c = cNvPrOf(one); if (c) c.attrs.id = id; } }
    });
  }
  return p;
}
// ── Ids in use: one answer for the whole slide ──
// A shape id is in use on a slide while anything names it, whether or not the shape is still there: the shapes
// themselves (every form, ink's p14:cNvPr too), an animation's target or build entry, or any other spid (p:spTgt,
// p:inkTgt, p:bldP…, the same attribute in an extension), a connector's ends (a:stCxn / a:endCxn), and the shape a
// comment is anchored to (ac:spMk, ac:picMk… in the slide's comment part: [MS-PPTX] 2.16, [MS-ODRAWXML] 2.29). PowerPoint
// keeps a comment whose shape was deleted, so a new shape given that id would take the comment over (and an animation
// or a connector the same way).
const NAMES_ID = new Set(["a:stCxn", "a:endCxn"]);
/** Every shape id a slide's XML names: its shapes' own, and every reference to one. */
export function idsNamed(slide: X): number[] {
  const out: number[] = [];
  for (const e of [slide, ...allEls(slide)]) {
    if (isIdEl(e) || NAMES_ID.has(e.tag)) out.push(Number(e.attrs.id) || 0);
    for (const [k, v] of Object.entries(e.attrs)) if (k === "spid" || k.endsWith(":spid")) out.push(Number(v) || 0);
  }
  return out;
}
/** The shape ids a slide's comments are anchored to (the monikers in its current-form comment part). */
export function idsAnchored(pkg: Pkg, part: string): number[] {
  const c = commentPartOf(pkg, part), x = c ? xmlOf(pkg, c.part) : undefined;
  return x ? allEls(x).filter((e) => e.tag.startsWith("ac:") && e.tag.endsWith("Mk") && e.attrs.id !== undefined).map((e) => Number(e.attrs.id) || 0) : [];
}
/** The highest id a slide's XML names (ids must be unique within it). */
export const maxId = (slide: X) => Math.max(1, ...idsNamed(slide));
/** The highest id in use on a slide of this deck: named in its XML (`slide`, the tree being edited) or by its comments. */
export const maxIdInUse = (pkg: Pkg, part: string, slide = xmlOf(pkg, part)) => Math.max(slide ? maxId(slide) : 1, ...idsAnchored(pkg, part));
// ids handed out on each slide while a file is open (by the file as opened), so the id of a shape that was deleted is
// never given to a new one (an animation, a connector or a comment that still named it would take the newcomer)
const issued = new WeakMap<object, Map<string, number>>();
/** The next shape ids for a slide: above every id in use on it now, in use when the file was opened, and given since. */
export function idMaker(pkg: Pkg, part: string, slide: X): () => number {
  let m = issued.get(pkg.base);
  if (!m) issued.set(pkg.base, (m = new Map()));
  const opened = part in pkg.base ? maxIdInUse({ base: pkg.base, over: {} }, part) : 0;
  let id = Math.max(maxIdInUse(pkg, part, slide), opened, m.get(part) ?? 0);
  const book = m;
  book.set(part, id); // every id the slide has now counts as given
  return () => { id++; book.set(part, id); return id; };
}
const prOf = (sp: X): X | undefined => (sp.tag === "p:grpSp" ? first(sp, "p:grpSpPr") : sp.tag === "p:graphicFrame" ? undefined : first(sp, "p:spPr"));

// ── Position, size, rotation ─────────────────────────────
export type Box = { x: number; y: number; w: number; h: number; rot?: number; flipH?: boolean; flipV?: boolean }; // points
/** Set where a shape is (points). A placeholder that inherited its place gets its own a:xfrm, as PowerPoint does. */
export function setBox(pkg: Pkg, part: string, key: string, box: Box): Pkg {
  return edit(pkg, part, (slide) => {
    const f = find(slide, key);
    if (!f) return;
    // a shape in mc:AlternateContent (a text box with an equation, native ink, newer markup) moves in every form
    moveForms(f.el, box);
  });
}
/** The form of a shape the editor draws (model.ts): the Fallback's for one written in mc:AlternateContent, which every
 *  reader understands, else the Choice's; a shape on its own is its own. */
const drawnForm = (e: X): X => (e.tag === "mc:AlternateContent" ? elsOf(first(e, "mc:Fallback"))[0] ?? elsOf(first(e, "mc:Choice"))[0] ?? e : e);
/** A form's own place in points, when it has one in full. */
function ownBox(one: X): Box | null {
  const xf = xfrmOfForm(one), off = first(xf, "a:off"), ext = first(xf, "a:ext");
  return off && ext ? { x: Number(off.attrs.x ?? 0) / EMU, y: Number(off.attrs.y ?? 0) / EMU, w: Number(ext.attrs.cx ?? 0) / EMU, h: Number(ext.attrs.cy ?? 0) / EMU } : null;
}
/** Every form of a shape to `box`: the form drawn here to the box itself; each other form with a place of its own by the
 *  same move and stretch, so it keeps where it sits against the drawn one (native ink's frame and its fallback picture
 *  differ by the pen's width); a form without a place of its own gets the box (its turn and flips kept unless the box
 *  says otherwise). One shape, every form, never a new xfrm where the form keeps its own (p14:xfrm for ink). */
function moveForms(e: X, box: Box) {
  const ref = drawnForm(e), from = ownBox(ref);
  for (const one of formsOf(e)) {
    const own = one === ref ? null : ownBox(one);
    if (!from || !own) { place(one, box); continue; }
    const sx = from.w ? box.w / from.w : 1, sy = from.h ? box.h / from.h : 1;
    place(one, { ...box, x: box.x + (own.x - from.x) * sx, y: box.y + (own.y - from.y) * sy, w: own.w * sx, h: own.h * sy });
  }
}
/** A shape as it's written: itself, or, written in mc:AlternateContent, each of its forms (the Choice's and the
 *  Fallback's shape). Everything that reads or writes a shape's placeholder or place walks it through this. */
export const formsOf = (e: X): X[] => (e.tag === "mc:AlternateContent" ? elsOf(e).flatMap(elsOf) : [e]);
const phOfForm = (one: X) => first(first(nvOf(one) ?? el("x"), "p:nvPr"), "p:ph");
/** Where one form of a shape keeps its place: a:xfrm in its spPr (grpSpPr for a group), p:xfrm for a graphic frame, and
 *  p14:xfrm for native ink (a p:contentPart has no spPr: [MS-PPTX]). */
const xfrmOfForm = (one: X) => (one.tag === "p:graphicFrame" ? first(one, "p:xfrm") : one.tag === "p:contentPart" ? first(one, "p14:xfrm") : at(prOf(one), "a:xfrm"));
/** The same, made in its place in the schema's order when the form has none. */
function xfrmMade(one: X): X {
  if (one.tag === "p:graphicFrame") return first(one, "p:xfrm") ?? put(one, el("p:xfrm"), ["p:nvGraphicFramePr", "p:xfrm", "a:graphic", "p:extLst"]);
  if (one.tag === "p:contentPart") return first(one, "p14:xfrm") ?? put(one, el("p14:xfrm"), ["p14:nvContentPartPr", "p14:xfrm", "p14:extLst", "p:extLst"]);
  const pr = prOf(one) ?? put(one, el(one.tag === "p:grpSp" ? "p:grpSpPr" : "p:spPr"), ["p:nvSpPr", "p:nvPicPr", "p:nvCxnSpPr", "p:nvGrpSpPr", "p:blipFill", "p:spPr", "p:grpSpPr", "p:style", "p:txBody"]);
  return ensure(pr, "a:xfrm", one.tag === "p:grpSp" ? GRPSPPR_ORDER : SPPR_ORDER);
}
/** Whether a shape has a place of its own: an xfrm, as PowerPoint reads it, whatever it holds (one missing a:off or
 *  a:ext is at 0 there, never topped up from the layout: model.ts placeOf). With none, a placeholder takes its place
 *  from its layout or master. Every form, for one in mc:AlternateContent. */
export const hasOwnPlace = (e: X): boolean => formsOf(e).every((one) => !!xfrmOfForm(one));
/** Give each form without a place of its own the place it has now (its resolved box, turn and flips too). */
function givePlace(e: X, box: Box) {
  for (const one of formsOf(e)) if (!hasOwnPlace(one)) place(one, box);
}
function place(sp: X, box: Box) {
  {
    const xf = xfrmMade(sp);
    const ext0 = first(xf, "a:ext");
    const off = el("a:off", { x: emu(box.x), y: emu(box.y) }), ext = el("a:ext", { cx: Math.max(0, emu(box.w)), cy: Math.max(0, emu(box.h)) });
    // a group made this way keeps its children's coordinates: they scale with it (chOff / chExt stay)
    if (sp.tag === "p:grpSp" && !first(xf, "a:chOff") && ext0) { xf.kids.push(el("a:chOff", { x: first(xf, "a:off")?.attrs.x ?? 0, y: first(xf, "a:off")?.attrs.y ?? 0 }), el("a:chExt", { cx: ext0.attrs.cx, cy: ext0.attrs.cy })); }
    xf.kids = [off, ext, ...xf.kids.filter((k) => !isX(k) || (k.tag !== "a:off" && k.tag !== "a:ext"))];
    const rot = Math.round(((((box.rot ?? Number(xf.attrs.rot ?? 0) / 60000) % 360) + 360) % 360) * 60000);
    if (rot) xf.attrs.rot = String(rot); else delete xf.attrs.rot;
    if (box.flipH !== undefined) { if (box.flipH) xf.attrs.flipH = "1"; else delete xf.attrs.flipH; }
    if (box.flipV !== undefined) { if (box.flipV) xf.attrs.flipV = "1"; else delete xf.attrs.flipV; }
    // reorder attributes the way the schema lists them (rot, flipH, flipV)
    const { rot: r, flipH: fh, flipV: fv, ...rest } = xf.attrs;
    xf.attrs = { ...(r ? { rot: r } : {}), ...(fh ? { flipH: fh } : {}), ...(fv ? { flipV: fv } : {}), ...rest };
  }
}

// ── Removing, copying, ordering ──────────────────────────
export function removeShapes(pkg: Pkg, part: string, keys: string[]): Pkg {
  idMaker(pkg, part, xmlOf(pkg, part)!); // the ids going now are counted as given, so they're never given again
  return edit(pkg, part, (slide) => {
    const found = keys.map((k) => find(slide, k)).filter((f): f is { parent: X; el: X } => !!f);
    const gone = new Set(found.flatMap((f) => idElsIn(f.el).map((c) => c.attrs.id ?? "")));
    for (const f of found) f.parent.kids = f.parent.kids.filter((k) => k !== f.el);
    dropAnimations(slide, gone);
  });
}
/** Shapes that are gone take their animations with them, and nothing else does: what PowerPoint does when it deletes
 *  them (seen in its own saves, test/office-deck-review.test.ts R10-7):
 *  - each animation naming one goes: the preset effect it's in, its media node (p:video / p:audio with its cMediaNode),
 *    or else the time node holding it; its build entries too; containers it leaves empty go, upward;
 *  - a click group whose effects moved up: an "after previous" effect starts when what's now before it ends, and one
 *    that now leads its group (its click went) joins the group before (or, leading the first, starts with the slide);
 *  - a sequence one of them triggered (clicking it played them) isn't lost: its effects join the main sequence, a
 *    click each, as PowerPoint moves them;
 *  - a condition naming one of them, or a time node that went (p:tn: "when that one ends"), goes; one that was its
 *    list's only condition becomes an empty one;
 *  p:timing goes only when nothing is left in it. */
export function dropAnimations(slide: X, ids: Set<string>) {
  const timings = [...elsOf(slide).filter((k) => k.tag === "p:timing"), ...deep(slide, "mc:AlternateContent").flatMap((m) => deep(m, "p:timing"))];
  const CONTAINERS = new Set(["p:par", "p:seq", "p:excl"]);
  const TIME_NODE = /^p:(par|seq|excl|set|anim|animClr|animEffect|animMotion|animRot|animScale|cmd|audio|video)$/;
  const names = (e: X) => (e.tag === "p:spTgt" || e.tag === "p:inkTgt") && ids.has(e.attrs.spid ?? "");
  for (const timing of timings) {
    const tnLst = first(timing, "p:tnLst");
    const seqs = deep(timing, "p:seq"), main = seqs.find((q) => first(q, "p:cTn")?.attrs.nodeType === "mainSeq");
    // a trigger: an interactive sequence started by clicking a shape that goes
    const triggered = seqs.filter((q) => { const c = first(q, "p:cTn"); return c?.attrs.nodeType === "interactiveSeq" && [...deep(first(c, "p:stCondLst"), "p:cond"), ...deep(first(q, "p:nextCondLst"), "p:cond")].some((cd) => deep(cd, "p:tgtEl").some((t) => elsOf(t).some(names))); });
    const doomed: X[][] = [], conds: X[] = []; // paths from timing down to each node that goes; conditions that go
    const walk = (x: X, path: X[]) => {
      if (names(x)) {
        const full = [...path, x], up = [...full].reverse(), condAt = up.findIndex((a) => WAITS.has(a.tag));
        if (condAt >= 0) { if (!triggered.some((q) => full.includes(q) && !full.slice(full.indexOf(q) + 1).some((a) => a.tag === "p:childTnLst"))) conds.push(up[condAt]); }
        else {
          const media = up.find((a) => a.tag === "p:video" || a.tag === "p:audio");
          const effect = up.find((a) => a.tag === "p:par" && first(a, "p:cTn")?.attrs.presetClass !== undefined);
          const pick = media ?? effect ?? up.find((a) => TIME_NODE.test(a.tag));
          if (pick) doomed.push(full.slice(0, full.indexOf(pick) + 1));
        }
      }
      for (const k of elsOf(x)) walk(k, [...path, x]);
    };
    walk(timing, []);
    const bl = first(timing, "p:bldLst");
    const builds = elsOf(bl).filter((k) => ids.has(k.attrs.spid ?? ""));
    if (!doomed.length && !conds.length && !triggered.length && !builds.length) continue;
    const touched = new Set<X>(); // click groups that lost something
    for (const path of doomed) {
      const g = groupIn(path);
      if (g) touched.add(g);
      // take the node out of its parent, then each container left empty, going up
      for (let i = path.length - 1; i > 0; i--) {
        const node = path[i], parent = path[i - 1];
        if (!parent.kids.includes(node)) break; // gone already (two targets in one effect)
        parent.kids = parent.kids.filter((k) => k !== node);
        const box = path.slice(0, i).reverse().find((a) => CONTAINERS.has(a.tag) || a.tag === "p:tnLst");
        if (!box || box.tag === "p:tnLst") break;
        const left = elsOf(at(box, "p:cTn", "p:childTnLst"));
        if (left.length) break;
        if (box === main) break; // the main sequence stays, if only for what triggers bring into it
        i = path.indexOf(box) + 1; // the empty container goes next
      }
    }
    // a trigger that's gone: its click groups join the main sequence (made if there's none), each on a click
    for (const q of triggered) {
      const groups = elsOf(at(q, "p:cTn", "p:childTnLst")).filter((k) => k.tag === "p:par");
      removeEl(timing, q);
      if (!groups.length) continue;
      const into = main ?? mainSeqIn(timing);
      for (const g of groups) { const c = first(g, "p:cTn"); if (c) put(c, el("p:stCondLst", {}, [el("p:cond", { delay: "indefinite" })]), ["p:stCondLst", "p:endCondLst", "p:endSync", "p:iterate", "p:childTnLst", "p:subTnLst"]); }
      ensure(first(into, "p:cTn")!, "p:childTnLst", ["p:stCondLst", "p:endCondLst", "p:endSync", "p:iterate", "p:childTnLst", "p:subTnLst"]).kids.push(...groups);
    }
    // the groups that lost something, timed again (and joined to the group before when their click went)
    const mainKids = () => elsOf(at(main ?? undefined, "p:cTn", "p:childTnLst"));
    for (const g of [...touched]) {
      const seqKids = (q: X | undefined) => elsOf(at(q, "p:cTn", "p:childTnLst"));
      const owner = seqs.find((q) => seqKids(q).includes(g));
      if (!owner) continue; // gone (it emptied), or moved with a trigger
      const subs = subParsOf(g);
      if (!subs.length) continue;
      const lead = leadOf(subs[0]);
      if (lead !== "clickEffect" && owner === main) {
        const kids = mainKids(), prev = kids[kids.indexOf(g) - 1];
        if (prev && subParsOf(prev).length) {
          // the group before takes them: an effect "with previous" goes in with what plays last there
          const into = first(first(prev, "p:cTn"), "p:childTnLst")!;
          for (const sp of subs) { const last = subParsOf(prev).at(-1)!; if (leadOf(sp) === "withEffect") first(first(last, "p:cTn"), "p:childTnLst")!.kids.push(...elsOf(first(first(sp, "p:cTn"), "p:childTnLst"))); else into.kids.push(sp); }
          removeEl(timing, g);
          retime(prev);
          continue;
        }
        // leading the first group, it starts with the slide (PowerPoint's own way of writing it)
        const c = first(g, "p:cTn")!, mid = first(main, "p:cTn")?.attrs.id;
        put(c, el("p:stCondLst", {}, [el("p:cond", { delay: "indefinite" }), ...(mid ? [el("p:cond", { evt: "onBegin", delay: "0" }, [el("p:tn", { val: mid })])] : [])]), ["p:stCondLst", "p:endCondLst", "p:endSync", "p:iterate", "p:childTnLst", "p:subTnLst"]);
      }
      retime(g);
    }
    // conditions on what went: a shape (not a trigger's), or a time node no longer there
    const live = new Set(deep(timing, "p:cTn").map((c) => c.attrs.id));
    for (const cd of [...deep(timing, "p:cond"), ...deep(timing, "p:endSync")]) if (deep(cd, "p:tn").some((tn) => !live.has(tn.attrs.val))) conds.push(cd);
    for (const cd of new Set(conds)) {
      if (cd.tag === "p:endSync") { cd.attrs = {}; cd.kids = []; continue; } // (as PowerPoint leaves one naming what went)
      const list = (function parentOf(x: X): X | undefined { for (const k of elsOf(x)) { if (k.kids.includes(cd)) return k; const f = parentOf(k); if (f) return f; } })(timing);
      if (!list) continue;
      const left = elsOf(list).filter((k) => k !== cd);
      list.kids = left.length ? list.kids.filter((k) => k !== cd) : list.kids.map((k) => (k === cd ? el("p:cond") : k));
    }
    if (main && !mainKids().length) removeEl(timing, main);
    // what's left with nothing in it goes, upward: a par or seq with no time nodes (but the root)
    for (let again = true; again; ) {
      again = false;
      for (const c of deep(timing, "p:par").concat(deep(timing, "p:seq"))) {
        const kids = at(c, "p:cTn", "p:childTnLst");
        if (kids && !elsOf(kids).length && first(c, "p:cTn")?.attrs.nodeType !== "tmRoot") { removeEl(timing, c); again = true; }
      }
      const root = elsOf(tnLst).find((k) => k.tag === "p:par");
      if (root && !elsOf(at(root, "p:cTn", "p:childTnLst")).length) { tnLst!.kids = tnLst!.kids.filter((k) => k !== root); again = false; }
    }
    if (bl) { bl.kids = bl.kids.filter((k) => !builds.includes(k as X)); if (!elsOf(bl).length) timing.kids = timing.kids.filter((k) => k !== bl); }
    if (!elsOf(first(timing, "p:tnLst")).length && !elsOf(first(timing, "p:bldLst")).length) removeEl(slide, timing);
  }
}
/** The click group a path runs through: the par right under a sequence's own time node. */
function groupIn(path: X[]): X | undefined {
  for (let i = path.length - 1; i >= 0; i--) if (path[i].tag === "p:seq") { const g = path[i + 3]; return g?.tag === "p:par" ? g : undefined; }
}
const subParsOf = (g: X) => elsOf(at(g, "p:cTn", "p:childTnLst")).filter((k) => k.tag === "p:par");
/** How the first effect of a sub-group starts: clickEffect, withEffect or afterEffect. */
const leadOf = (sp: X) => elsOf(at(sp, "p:cTn", "p:childTnLst")).map((e) => first(e, "p:cTn")?.attrs.nodeType).find(Boolean) ?? "";
const msOf = (v: string | undefined) => (v && /^\d+$/.test(v) ? Number(v) : 0);
/** When a time node ends, from its parent's start (ms): its start delay, then its length (its own, or what's in it),
 *  repeated and reversed as it says. */
function endOf(node: X): number {
  const c = /^p:(par|seq|excl)$/.test(node.tag) ? first(node, "p:cTn") : node.tag === "p:video" || node.tag === "p:audio" ? at(node, "p:cMediaNode", "p:cTn") : at(node, "p:cBhvr", "p:cTn");
  if (!c) return 0;
  const start = msOf(elsOf(first(c, "p:stCondLst")).map((cd) => cd.attrs.delay).find((d) => d !== undefined && d !== "indefinite"));
  const inner = Math.max(0, ...elsOf(first(c, "p:childTnLst")).map(endOf));
  const span = Math.max(msOf(c.attrs.dur), inner) * (c.attrs.repeatCount && /^\d+$/.test(c.attrs.repeatCount) ? Number(c.attrs.repeatCount) / 1000 : 1) * (c.attrs.autoRev === "1" || c.attrs.autoRev === "true" ? 2 : 1);
  return start + span;
}
/** A click group timed again, as PowerPoint times it: the first sub-group at once, each "after previous" one when the
 *  one before it ends. */
function retime(g: X) {
  let t = 0, prevEnd = 0;
  subParsOf(g).forEach((sp, i) => {
    const c = first(sp, "p:cTn")!, cond = deep(first(c, "p:stCondLst"), "p:cond")[0];
    const at0 = i === 0 ? 0 : leadOf(sp) === "afterEffect" ? prevEnd : msOf(cond?.attrs.delay);
    if (cond && cond.attrs.delay !== String(at0) && cond.attrs.delay !== "indefinite") cond.attrs.delay = String(at0);
    t = at0;
    prevEnd = t + Math.max(0, ...elsOf(first(c, "p:childTnLst")).map(endOf));
  });
}
/** A main sequence, made as PowerPoint writes one, for effects that have none to join. */
function mainSeqIn(timing: X): X {
  const tnLst = ensure(timing, "p:tnLst", ["p:tnLst", "p:bldLst", "p:extLst"]);
  let root = elsOf(tnLst).find((k) => k.tag === "p:par");
  const ids = deep(timing, "p:cTn").map((c) => Number(c.attrs.id) || 0);
  let next = Math.max(0, ...ids) + 1;
  if (!root) { root = el("p:par", {}, [el("p:cTn", { id: next++, dur: "indefinite", restart: "never", nodeType: "tmRoot" }, [el("p:childTnLst")])]); tnLst.kids.push(root); }
  const cond = (evt: string) => el("p:cond", { evt, delay: "0" }, [el("p:tgtEl", {}, [el("p:sldTgt")])]);
  const seq = el("p:seq", { concurrent: "1", nextAc: "seek" }, [el("p:cTn", { id: next++, dur: "indefinite", nodeType: "mainSeq" }, [el("p:childTnLst")]), el("p:prevCondLst", {}, [cond("onPrev")]), el("p:nextCondLst", {}, [cond("onNext")])]);
  const kids = ensure(first(root, "p:cTn")!, "p:childTnLst", ["p:stCondLst", "p:endCondLst", "p:endSync", "p:iterate", "p:childTnLst", "p:subTnLst"]);
  kids.kids.unshift(seq);
  return seq;
}
// ── Animations go with a copy, as PowerPoint's own copy and paste does (seen in its saves: a shape copied or cut and
// pasted, on its own slide and onto another, from decks with click, with-previous, after-previous, triggered,
// conditioned and sounding effects): each effect animating the copied shapes, and nothing else, is copied for the copy
// and joins the end of the destination's main sequence as it was ("on click" a click of its own, "with previous" with
// what plays last, "after previous" when that ends; a triggered effect on a click); a condition on another time node
// or shape is left out; its build entries come along; a video's or sound's media node too, and an effect's own sound,
// its relationship made again where it lands (copyShapes, pasteShapes). A copy is never a trigger. ──
export type ClipAnim = { el: X; node: string };
const SLD_ORDER = ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"];
const CTN_ORDER = ["p:stCondLst", "p:endCondLst", "p:endSync", "p:iterate", "p:childTnLst", "p:subTnLst"];
// What an effect animates and what it waits on are two things, told apart in one place. What it waits on is said by a
// condition: a p:cond in any of its lists, or its p:endSync (the same kind of element, CT_TLTimeCondition: it ends
// when what that names does); a shape (p:tgtEl) or a time node (p:tn) named inside one is waited on. Every other shape
// target in it (a behaviour's, a media node's) is what it animates. What it waits on never decides which effects go
// with a copy, and it's remapped or left with the original in one walk (addAnims), wherever it is in the effect.
const SHAPE_TGT = new Set(["p:spTgt", "p:inkTgt"]);
export const WAITS = new Set(["p:cond", "p:endSync"]);
/** The shape targets an effect (or a media node) animates: every p:spTgt / p:inkTgt in it outside a condition. */
export function animatedTargets(x: X): X[] {
  const out: X[] = [];
  const go = (e: X) => { if (SHAPE_TGT.has(e.tag)) { out.push(e); return; } if (!WAITS.has(e.tag)) for (const k of elsOf(e)) go(k); };
  go(x);
  return out;
}
const targetsOf = (x: X) => animatedTargets(x).map((t) => t.attrs.spid ?? "");
/** The animations on a slide that name only these shapes (ids of every form and group member), in timeline order. */
export function animsOf(slide: X, ids: Set<string>): { anims: ClipAnim[]; builds: X[] } {
  const timing = first(slide, "p:timing"), anims: ClipAnim[] = [];
  if (!timing) return { anims, builds: [] };
  const mine = (x: X) => { const t = targetsOf(x); return t.length > 0 && t.every((id) => ids.has(id)); };
  const walk = (x: X, seq: string) => {
    for (const k of elsOf(x)) {
      if (k.tag === "p:seq") { walk(k, first(k, "p:cTn")?.attrs.nodeType ?? ""); continue; }
      const c = first(k, "p:cTn");
      if (k.tag === "p:par" && c?.attrs.presetClass !== undefined) { if (mine(k)) anims.push({ el: clone(k), node: seq === "interactiveSeq" ? "clickEffect" : c.attrs.nodeType ?? "clickEffect" }); continue; }
      if ((k.tag === "p:video" || k.tag === "p:audio") && mine(k)) { anims.push({ el: clone(k), node: "media" }); continue; }
      walk(k, seq);
    }
  };
  walk(first(timing, "p:tnLst") ?? timing, "");
  return { anims, builds: elsOf(first(timing, "p:bldLst")).filter((b) => ids.has(b.attrs.spid ?? "")).map(clone) };
}
/** Copies of animations for shapes copied onto this slide (`ids`: each copied shape's id → its copy's). */
export function addAnims(slide: X, anims: ClipAnim[], builds: X[], ids: Map<string, string>) {
  if (!anims.length && !builds.length) return;
  const timing = first(slide, "p:timing") ?? put(slide, el("p:timing"), SLD_ORDER);
  const main = deep(timing, "p:seq").find((q) => first(q, "p:cTn")?.attrs.nodeType === "mainSeq") ?? mainSeqIn(timing);
  let next = Math.max(0, ...deep(timing, "p:cTn").map((c) => Number(c.attrs.id) || 0)) + 1;
  const lst = ensure(first(main, "p:cTn")!, "p:childTnLst", CTN_ORDER), root = first(first(first(timing, "p:tnLst"), "p:par"), "p:cTn")!;
  const par = (conds: X[]) => el("p:par", {}, [el("p:cTn", { id: next++, fill: "hold" }, [el("p:stCondLst", {}, conds), el("p:childTnLst")])]);
  const kidsOf = (p: X) => first(first(p, "p:cTn"), "p:childTnLst")!;
  for (const a of anims) {
    const c = clone(a.el);
    if (targetsOf(c).some((id) => !ids.has(id))) continue;
    // its time nodes numbered anew (one PowerPoint left without an id, its sound's, stays without)
    const tn = new Map<string, string>();
    for (const n of [c, ...allEls(c)]) if (n.tag === "p:cTn" && n.attrs.id !== undefined) { const id = String(next++); tn.set(n.attrs.id, id); n.attrs.id = id; }
    // one walk over every target and time node it names, wherever (condition lists, its p:endSync, its sound's node):
    // what it animates goes to the copies; what it waits on follows it when that's a node of its own (its sound starts
    // with it: evt="begin" on the effect's node; it ends with one of its own nodes), stays when it's the slide or a
    // sound (the sound stops with the slide's audio), and else stays with the original: a condition on another time
    // node or on a shape goes from the copy
    const off = new Set<X>();
    const walk = (e: X, cond: X | null) => {
      const w = WAITS.has(e.tag) ? e : cond;
      if (SHAPE_TGT.has(e.tag)) { if (w) off.add(w); else e.attrs.spid = ids.get(e.attrs.spid ?? "")!; }
      else if (e.tag === "p:tn" && w) { const v = tn.get(e.attrs.val ?? ""); if (v) e.attrs.val = v; else off.add(w); }
      for (const k of elsOf(e)) walk(k, w);
    };
    walk(c, null);
    // a start list left with no condition starts at once; an end, next or previous list left with none goes (an empty
    // end condition would cut it off at once); an end sync naming what stays with the original is left empty, as
    // PowerPoint's own copy leaves it (<p:endSync/>)
    for (const w of off) {
      if (w.tag === "p:endSync") { w.attrs = {}; w.kids = []; continue; }
      const l = [c, ...allEls(c)].find((x) => x.kids.includes(w));
      if (!l) continue;
      l.kids = l.kids.filter((k) => k !== w);
      if (elsOf(l).length) continue;
      if (l.tag === "p:stCondLst") l.kids = [el("p:cond", { delay: "0" })];
      else removeEl(c, l);
    }
    if (a.node === "media") { ensure(root, "p:childTnLst", CTN_ORDER).kids.push(c); continue; }
    const fx = first(c, "p:cTn")!;
    fx.attrs.nodeType = a.node === "withEffect" || a.node === "afterEffect" ? a.node : "clickEffect";
    if (fx.attrs.nodeType === "clickEffect") { const g = par([el("p:cond", { delay: "indefinite" })]), s = par([el("p:cond", { delay: "0" })]); kidsOf(s).kids.push(c); kidsOf(g).kids.push(s); lst.kids.push(g); continue; }
    // with or after previous: in the last click group, or a group that starts with the slide when there's none
    let g = elsOf(lst).filter((k) => k.tag === "p:par").at(-1);
    if (!g) { g = par([el("p:cond", { delay: "indefinite" }), el("p:cond", { evt: "onBegin", delay: "0" }, [el("p:tn", { val: first(main, "p:cTn")!.attrs.id })])]); lst.kids.push(g); }
    let s = fx.attrs.nodeType === "withEffect" ? subParsOf(g).at(-1) : undefined;
    if (!s) { s = par([el("p:cond", { delay: "0" })]); kidsOf(g).kids.push(s); }
    kidsOf(s).kids.push(c);
    retime(g);
  }
  if (builds.length) {
    const bl = ensure(timing, "p:bldLst", ["p:tnLst", "p:bldLst", "p:extLst"]);
    for (const b of builds) { const n = ids.get(b.attrs.spid ?? ""); if (n) bl.kids.push({ ...clone(b), attrs: { ...b.attrs, spid: n } }); }
    if (!elsOf(bl).length) timing.kids = timing.kids.filter((k) => k !== bl);
  }
}
const removeEl = (root: X, gone: X) => { const go = (x: X) => { x.kids = x.kids.filter((k) => k !== gone); x.kids.forEach((k) => isX(k) && go(k)); }; go(root); };
/** Copies of the shapes, just above the originals' top one, offset a little. Returns the new keys. */
export function duplicateShapes(pkg: Pkg, part: string, keys: string[], dx = 18, dy = 18): [Pkg, string[]] {
  let out: string[] = [];
  const next = edit(pkg, part, (slide) => {
    const nextId = idMaker(pkg, part, slide);
    const tree = treeOf(slide);
    const copies: X[] = [], ids = new Map<string, string>(); // one shape written twice (AlternateContent) keeps one id
    for (const k of keys) {
      const f = find(slide, k);
      if (!f || f.parent !== tree) continue;
      const c = clone(f.el);
      for (const nv of idElsIn(c)) { const old = nv.attrs.id ?? ""; if (!ids.has(old)) ids.set(old, String(nextId())); nv.attrs.id = ids.get(old)!; nv.attrs.name = nv.attrs.name ? `${nv.attrs.name.replace(/ copy( \d+)?$/, "")} copy` : `Shape ${nv.attrs.id}`; nv.kids = nv.kids.filter((x) => !isX(x) || x.tag !== "a:extLst"); }
      for (const one of formsOf(c)) {
        const off = first(xfrmOfForm(one), "a:off");
        if (off) { off.attrs.x = String(Number(off.attrs.x) + emu(dx)); off.attrs.y = String(Number(off.attrs.y) + emu(dy)); }
      }
      copies.push(c);
    }
    reconnect(copies, ids);
    // their animations too (PowerPoint's Duplicate is its copy and paste)
    const a = animsOf(slide, new Set(ids.keys()));
    insertShapes(tree, copies);
    addAnims(slide, a.anims, a.builds, ids);
    out = copies.map((c) => keyOf(tree, c));
  });
  return [ownParts(pkg, next, part, out), out];
}
/** Shapes just copied onto a slide (`keys`) that point at parts a shape owns (a chart, ink…) get copies of those parts
 *  of their own, as PowerPoint gives every copy: two shapes never share one. */
function ownParts(before: Pkg, pkg: Pkg, part: string, keys: string[]): Pkg {
  const slide = xmlOf(pkg, part)!, rels = relsOf(pkg, part);
  const uses = keys.flatMap((k) => { const f = find(slide, k); return f ? [f.el, ...allEls(f.el)] : []; }).flatMap((x) => Object.keys(x.attrs).filter((a) => x.attrs[a] && isRelAttr(x.tag, a)).map((a) => ({ x, a, rel: rels.find((r) => r.id === x.attrs[a]) })));
  const mine = uses.filter((u) => u.rel && !u.rel.external && owned(u.rel.type) && has(pkg, u.rel.part));
  if (!mine.length) return pkg;
  let p = pkg;
  const seen = new Map<string, string>(), ridFor = new Map<string, string>();
  for (const u of mine) if (!ridFor.has(u.rel!.id)) { let to: string, rid: string; [p, to] = copyInto(before, u.rel!.part, p, seen); p = innerRels(before, part, p, part, to, seen); [p, rid] = addRel(p, part, u.rel!.type, to); ridFor.set(u.rel!.id, rid); }
  return edit(p, part, (x) => { for (const k of keys) { const f = find(x, k); for (const e of f ? [f.el, ...allEls(f.el)] : []) for (const a of Object.keys(e.attrs)) { const n = isRelAttr(e.tag, a) && e.attrs[a] && ridFor.get(e.attrs[a]); if (n) e.attrs[a] = n; } } });
}
/** Connectors among copied shapes: one whose end shape was copied too follows the copy; one whose end shape wasn't lets
 *  go of it (a:stCxn / a:endCxn out), keeping the path it's drawn with. */
function reconnect(copies: X[], ids: Map<string, string>) {
  for (const c of copies) for (const cx of deep(c, "p:cNvCxnSpPr").concat(c.tag === "p:cNvCxnSpPr" ? [c] : [])) {
    cx.kids = cx.kids.filter((k) => {
      if (!isX(k) || (k.tag !== "a:stCxn" && k.tag !== "a:endCxn")) return true;
      const to = ids.get(k.attrs.id ?? "");
      if (!to) return false;
      k.attrs.id = to;
      return true;
    });
  }
}
export type Order = "front" | "back" | "forward" | "backward";
/** Move shapes in the stacking order (the first two children of p:spTree are its own properties and stay first). */
export function reorder(pkg: Pkg, part: string, keys: string[], how: Order): [Pkg, string[]] {
  let out: string[] = [];
  const next = edit(pkg, part, (slide) => {
    const tree = treeOf(slide);
    const els = elsOf(tree), head = els.filter((e) => e.tag === "p:nvGrpSpPr" || e.tag === "p:grpSpPr" ), ext = els.filter((e) => e.tag === "p:extLst");
    let shapes = els.filter((e) => !head.includes(e) && !ext.includes(e));
    const picked = keys.map((k) => elsOf(tree)[Number(k)]).filter((e) => e && shapes.includes(e));
    if (how === "front") shapes = [...shapes.filter((s) => !picked.includes(s)), ...picked];
    else if (how === "back") shapes = [...picked, ...shapes.filter((s) => !picked.includes(s))];
    else if (how === "forward") for (let i = shapes.length - 2; i >= 0; i--) { if (picked.includes(shapes[i]) && !picked.includes(shapes[i + 1])) [shapes[i], shapes[i + 1]] = [shapes[i + 1], shapes[i]]; }
    else for (let i = 1; i < shapes.length; i++) { if (picked.includes(shapes[i]) && !picked.includes(shapes[i - 1])) [shapes[i], shapes[i - 1]] = [shapes[i - 1], shapes[i]]; }
    tree.kids = [...head, ...shapes, ...ext];
    out = picked.map((p) => keyOf(tree, p));
  });
  return [next, out];
}

// ── Text ─────────────────────────────────────────────────
/** The editable paragraphs of a shape (a table cell with `cell` = "row:col"). */
export function shapeParas(pkg: Pkg, part: string, key: string, cell?: string): EPara[] {
  const f = find(xmlOf(pkg, part)!, key);
  return f ? readParas(cell ? cellOf(f.el, cell) && first(cellOf(f.el, cell)!, "a:txBody") : first(f.el, "p:txBody")) : [];
}
const cellOf = (frame: X, cell: string) => { const [r, c] = cell.split(":").map(Number); return every(every(deep(frame, "a:tbl")[0], "a:tr")[r], "a:tc")[c]; };
/** Replace a shape's text with these paragraphs (a placeholder without text gets its own text body). */
export function setParas(pkg: Pkg, part: string, key: string, paras: EPara[], cell?: string): Pkg {
  return edit(pkg, part, (slide) => {
    const f = find(slide, key);
    if (!f) return;
    if (cell) { const tc = cellOf(f.el, cell); if (!tc) return; const tb = first(tc, "a:txBody") ?? put(tc, el("a:txBody", {}, [el("a:bodyPr"), el("a:lstStyle")]), ["a:txBody", "a:tcPr", "a:extLst"]); writeParas(tb, paras); return; }
    let tb = first(f.el, "p:txBody");
    if (!tb) tb = put(f.el, el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle")]), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
    writeParas(tb, paras);
  });
}
/** Change a text body's own properties (anchor, insets, autofit…). */
export function setBodyPr(pkg: Pkg, part: string, key: string, fn: (bodyPr: X) => void): Pkg {
  return edit(pkg, part, (slide) => { const f = find(slide, key); const tb = f && first(f.el, "p:txBody"); if (tb) fn(ensure(tb, "a:bodyPr", ["a:bodyPr", "a:lstStyle", "a:p"])); });
}

// ── Links ────────────────────────────────────────────────
export const HYPERLINK = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
/** What was typed as a link: a web or email address (a bare domain gets https://), null for none, undefined if it's
 *  neither (javascript:, file: and the like are never written or opened). */
export function linkUrl(typed: string): string | null | undefined {
  const t = typed.trim();
  if (!t) return null;
  if (/^(https?:\/\/|mailto:)[^\s]+$/i.test(t)) return t;
  if (/^[\w.-]+@[\w-]+(\.[\w-]+)+$/.test(t)) return `mailto:${t}`;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(t)) return `https://${t}`;
  return undefined;
}
/** A hyperlink relationship from the slide to `url` (reused when the slide already has one to it): the deck and its id. */
export function addLink(pkg: Pkg, part: string, url: string): [Pkg, string] {
  const had = relsOf(pkg, part).find((r) => r.external && sameType(r.type, HYPERLINK) && r.target === url);
  return had ? [pkg, had.id] : addRel(pkg, part, HYPERLINK, url, true);
}

// ── Fill and outline ─────────────────────────────────────
/** A shape's fill: a colour ("#RRGGBB" or a theme colour, text.ts colorEl), "none", or null to go back to what it inherits. */
export function setShapeFill(pkg: Pkg, part: string, key: string, fill: string | null): Pkg {
  return edit(pkg, part, (slide) => {
    const f = find(slide, key);
    // every form of the shape that has properties of its own (native ink's p:contentPart has none)
    for (const one of f ? formsOf(f.el) : []) {
      const pr = prOf(one);
      if (pr) putChoice(pr, fill === "none" ? el("a:noFill") : fill ? el("a:solidFill", {}, [colorEl(fill)]) : null, SP_FILLS, one.tag === "p:grpSp" ? GRPSPPR_ORDER : SPPR_ORDER);
    }
  });
}
const TCPR_ORDER = ["a:lnL", "a:lnR", "a:lnT", "a:lnB", "a:lnTlToBr", "a:lnBlToTr", "a:cell3D", ...SP_FILLS, "a:headers", "a:extLst"];
/** Shade table cells: one ("row:col"), or every cell when `cell` is null; "none" for no fill, null for the table style's. */
export function setCellFill(pkg: Pkg, part: string, key: string, cell: string | null, fill: string | null): Pkg {
  return edit(pkg, part, (slide) => {
    const f = find(slide, key);
    if (!f) return;
    const cells = cell ? [cellOf(f.el, cell)].filter((c): c is X => !!c) : every(deep(f.el, "a:tbl")[0], "a:tr").flatMap((tr) => every(tr, "a:tc"));
    for (const tc of cells) {
      const pr = ensure(tc, "a:tcPr", ["a:txBody", "a:tcPr", "a:extLst"]);
      putChoice(pr, fill === "none" ? el("a:noFill") : fill ? el("a:solidFill", {}, [colorEl(fill)]) : null, SP_FILLS, TCPR_ORDER);
    }
  });
}
/** Crop a picture: how much of each side of the picture is cut off (fractions), and where its frame now is. The picture
 *  itself stays where it was on the slide; only the frame and a:srcRect change (none at all: no a:srcRect). */
export function setCrop(pkg: Pkg, part: string, key: string, crop: { l: number; t: number; r: number; b: number }, box: Box): Pkg {
  const p = edit(pkg, part, (slide) => {
    const f = find(slide, key), bf = f && first(f.el, "p:blipFill");
    if (!bf) return;
    const v = (n: number) => Math.round(n * 100000);
    const attrs = Object.fromEntries((["l", "t", "r", "b"] as const).filter((k) => v(crop[k]) !== 0).map((k) => [k, v(crop[k])]));
    bf.kids = bf.kids.filter((k) => !isX(k) || k.tag !== "a:srcRect");
    if (Object.keys(attrs).length) put(bf, el("a:srcRect", attrs), ["a:blip", "a:srcRect", "a:tile", "a:stretch"]);
  });
  return setBox(p, part, key, box);
}
/** A shape's outline: colour ("#RRGGBB" or "none"), width in points, dash. */
export function setShapeLine(pkg: Pkg, part: string, key: string, o: { color?: string | null; width?: number; dash?: string | null }): Pkg {
  return edit(pkg, part, (slide) => {
    const f = find(slide, key);
    for (const one of f ? formsOf(f.el) : []) {
      const pr = one.tag === "p:grpSp" ? undefined : prOf(one); // a group has no outline of its own
      if (!pr) continue;
      const ln = ensure(pr, "a:ln", SPPR_ORDER);
      if (o.width !== undefined) ln.attrs.w = String(emu(o.width));
      if (o.color !== undefined) putChoice(ln, o.color === "none" ? el("a:noFill") : o.color ? el("a:solidFill", {}, [colorEl(o.color)]) : null, LN_FILLS, LN_ORDER);
      // a preset dash and a custom one are one choice: either replaces the other ("solid" too); null takes both away
      if (o.dash !== undefined) putChoice(ln, o.dash ? el("a:prstDash", { val: o.dash }) : null, LN_DASHES, LN_ORDER);
    }
  });
}

// ── New shapes ───────────────────────────────────────────
const xfrm = (b: Box) => el("a:xfrm", {}, [el("a:off", { x: emu(b.x), y: emu(b.y) }), el("a:ext", { cx: emu(b.w), cy: emu(b.h) })]);
const accent = (val: string, kids: X[] = []) => el("a:schemeClr", { val }, kids);
const STYLE = () => el("p:style", {}, [
  el("a:lnRef", { idx: 2 }, [accent("accent1", [el("a:shade", { val: 15000 })])]), el("a:fillRef", { idx: 1 }, [accent("accent1")]),
  el("a:effectRef", { idx: 0 }, [accent("accent1")]), el("a:fontRef", { idx: "minor" }, [accent("lt1")]),
]);
const LINE_STYLE = () => el("p:style", {}, [el("a:lnRef", { idx: 1 }, [accent("accent1")]), el("a:fillRef", { idx: 0 }, [accent("accent1")]), el("a:effectRef", { idx: 0 }, [accent("accent1")]), el("a:fontRef", { idx: "minor" }, [accent("tx1")])]);
const para = (text: string, pPr?: X) => el("a:p", {}, [pPr, text ? el("a:r", {}, [el("a:rPr", { lang: "en-US", dirty: "0" }), el("a:t", {}, [text])]) : null, el("a:endParaRPr", { lang: "en-US", dirty: "0" })]);
const NAMES: Record<string, string> = { rect: "Rectangle", roundRect: "Rounded Rectangle", ellipse: "Oval", triangle: "Isosceles Triangle", rightArrow: "Right Arrow", line: "Straight Connector", star5: "Star: 5 Points", wedgeRectCallout: "Speech Bubble: Rectangle", diamond: "Diamond", chevron: "Arrow: Chevron", hexagon: "Hexagon" };

export type NewShape =
  | { kind: "text"; box: Box; text?: string }
  | { kind: "shape"; prst: string; box: Box }
  | { kind: "line"; box: Box; arrow?: boolean }
  | { kind: "picture"; box: Box; bytes: Uint8Array; ext: string; name?: string }
  | { kind: "table"; box: Box; rows: number; cols: number };
/** Add a shape on top of the slide; returns its key. */
export function addShape(pkg: Pkg, part: string, s: NewShape): [Pkg, string] {
  let p = pkg, rid = "";
  if (s.kind === "picture") {
    const ext = s.ext.toLowerCase().replace("jpg", "jpeg");
    const media = freeName(p, "ppt/media", "image", ext);
    p = ensureDefault(withParts(p, { [media]: s.bytes }), ext, IMAGE_CT[ext] ?? "application/octet-stream");
    [p, rid] = addRel(p, part, RT.image, media);
  }
  if (s.kind === "table") p = ensureTableStyle(p);
  let key = "";
  p = edit(p, part, (slide) => {
    const id = idMaker(p, part, slide)(), tree = treeOf(slide);
    let x: X;
    if (s.kind === "text") {
      x = el("p:sp", {}, [
        el("p:nvSpPr", {}, [el("p:cNvPr", { id, name: `TextBox ${id - 1}` }), el("p:cNvSpPr", { txBox: 1 }), el("p:nvPr")]),
        el("p:spPr", {}, [xfrm(s.box), el("a:prstGeom", { prst: "rect" }, [el("a:avLst")]), el("a:noFill")]),
        el("p:txBody", {}, [el("a:bodyPr", { wrap: "square", rtlCol: 0 }, [el("a:spAutoFit")]), el("a:lstStyle"), para(s.text ?? "")]),
      ]);
    } else if (s.kind === "shape") {
      x = el("p:sp", {}, [
        el("p:nvSpPr", {}, [el("p:cNvPr", { id, name: `${NAMES[s.prst] ?? "Shape"} ${id - 1}` }), el("p:cNvSpPr"), el("p:nvPr")]),
        el("p:spPr", {}, [xfrm(s.box), el("a:prstGeom", { prst: s.prst }, [el("a:avLst")])]), STYLE(),
        el("p:txBody", {}, [el("a:bodyPr", { rtlCol: 0, anchor: "ctr" }), el("a:lstStyle"), para("", el("a:pPr", { algn: "ctr" }))]),
      ]);
    } else if (s.kind === "line") {
      x = el("p:cxnSp", {}, [
        el("p:nvCxnSpPr", {}, [el("p:cNvPr", { id, name: `Straight ${s.arrow ? "Arrow " : ""}Connector ${id - 1}` }), el("p:cNvCxnSpPr"), el("p:nvPr")]),
        el("p:spPr", {}, [xfrm(s.box), el("a:prstGeom", { prst: s.arrow ? "straightConnector1" : "line" }, [el("a:avLst")]), ...(s.arrow ? [el("a:ln", {}, [el("a:tailEnd", { type: "triangle" })])] : [])]), LINE_STYLE(),
      ]);
    } else if (s.kind === "picture") {
      x = el("p:pic", {}, [
        el("p:nvPicPr", {}, [el("p:cNvPr", { id, name: `Picture ${id - 1}`, ...(s.name ? { descr: s.name } : {}) }), el("p:cNvPicPr", {}, [el("a:picLocks", { noChangeAspect: 1 })]), el("p:nvPr")]),
        el("p:blipFill", {}, [el("a:blip", { "r:embed": rid }), el("a:stretch", {}, [el("a:fillRect")])]),
        el("p:spPr", {}, [xfrm(s.box), el("a:prstGeom", { prst: "rect" }, [el("a:avLst")])]),
      ]);
    } else {
      const cw = Math.round(emu(s.box.w) / s.cols), rh = 370840;
      const cell = () => el("a:tc", {}, [el("a:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p", {}, [el("a:endParaRPr", { lang: "en-US", dirty: "0" })])]), el("a:tcPr")]);
      x = el("p:graphicFrame", {}, [
        el("p:nvGraphicFramePr", {}, [el("p:cNvPr", { id, name: `Table ${id - 1}` }), el("p:cNvGraphicFramePr", {}, [el("a:graphicFrameLocks", { noGrp: 1 })]), el("p:nvPr")]),
        el("p:xfrm", {}, [el("a:off", { x: emu(s.box.x), y: emu(s.box.y) }), el("a:ext", { cx: cw * s.cols, cy: rh * s.rows })]),
        el("a:graphic", {}, [el("a:graphicData", { uri: "http://schemas.openxmlformats.org/drawingml/2006/table" }, [el("a:tbl", {}, [
          el("a:tblPr", { firstRow: 1, bandRow: 1 }, [el("a:tableStyleId", {}, [TABLE_STYLE_ID])]),
          el("a:tblGrid", {}, Array.from({ length: s.cols }, () => el("a:gridCol", { w: cw }))),
          ...Array.from({ length: s.rows }, () => el("a:tr", { h: rh }, Array.from({ length: s.cols }, cell))),
        ])])]),
      ]);
    }
    insertShapes(tree, [x]);
    key = keyOf(tree, x);
  });
  return [p, key];
}

// PowerPoint's default table look ("Medium Style 2 - Accent 1"), as PowerPoint writes it into tableStyles.xml
const TABLE_STYLE_ID = "{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}";
const bdr = (side: string, w = 12700) => el(side, {}, [el("a:ln", { w, cmpd: "sng" }, [el("a:solidFill", {}, [accent("lt1")])])]);
const tcStyle = (fill: X | null, borders: X[] = []) => el("a:tcStyle", {}, [el("a:tcBdr", {}, borders), ...(fill ? [el("a:fill", {}, [el("a:solidFill", {}, [fill])])] : [])]);
const txStyle = (clr: string, bold = false) => el("a:tcTxStyle", bold ? { b: "on" } : {}, [el("a:fontRef", { idx: "minor" }, [el("a:prstClr", { val: "black" })]), accent(clr)]);
function defaultTableStyle(): X {
  return el("a:tblStyle", { styleId: TABLE_STYLE_ID, styleName: "Medium Style 2 - Accent 1" }, [
    el("a:wholeTbl", {}, [txStyle("dk1"), tcStyle(accent("accent1", [el("a:tint", { val: 20000 })]), ["a:left", "a:right", "a:top", "a:bottom", "a:insideH", "a:insideV"].map((s) => bdr(s)))]),
    el("a:band1H", {}, [tcStyle(accent("accent1", [el("a:tint", { val: 40000 })]))]), el("a:band2H", {}, [tcStyle(null)]),
    el("a:band1V", {}, [tcStyle(accent("accent1", [el("a:tint", { val: 40000 })]))]), el("a:band2V", {}, [tcStyle(null)]),
    el("a:lastCol", {}, [txStyle("lt1", true), tcStyle(accent("accent1"))]), el("a:firstCol", {}, [txStyle("lt1", true), tcStyle(accent("accent1"))]),
    el("a:lastRow", {}, [txStyle("lt1", true), tcStyle(accent("accent1"), [bdr("a:top", 38100)])]), el("a:firstRow", {}, [txStyle("lt1", true), tcStyle(accent("accent1"), [bdr("a:bottom", 38100)])]),
  ]);
}
/** The deck's table styles part (made when it has none). */
function tableStylesPart(pkg: Pkg): [Pkg, string] {
  const main = mainPart(pkg), rel = relOfType(pkg, main, RT.tableStyles);
  if (rel) return [pkg, rel.part];
  const name = "ppt/tableStyles.xml";
  let p = withParts(pkg, { [name]: el("a:tblStyleLst", { def: TABLE_STYLE_ID }) });
  p = setOverride(p, name, "application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml");
  [p] = addRel(p, main, RT.tableStyles, name);
  return [p, name];
}
const tableStyleLst = (pkg: Pkg) => { const rel = relOfType(pkg, mainPart(pkg), RT.tableStyles); return rel ? xmlOf(pkg, rel.part) : undefined; };
/** A table style the deck defines, by its id. */
const tableStyleIn = (pkg: Pkg, id: string) => every(tableStyleLst(pkg), "a:tblStyle").find((s) => s.attrs.styleId === id);
/** The deck with this table style added to its list. */
function withTableStyle(pkg: Pkg, def: X): Pkg { const [p, part] = tableStylesPart(pkg); return edit(p, part, (x) => { x.kids.push(def); }); }
/** A GUID none of `taken` is, written as Office writes one ({8-4-4-4-12}, upper case). */
export function newGuid(taken: Set<string> = new Set()): string {
  for (;;) {
    const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16).toUpperCase());
    h[12] = "4"; h[16] = "89AB"[Math.floor(Math.random() * 4)];
    const g = `{${h.slice(0, 8).join("")}-${h.slice(8, 12).join("")}-${h.slice(12, 16).join("")}-${h.slice(16, 20).join("")}-${h.slice(20).join("")}}`;
    if (!taken.has(g)) return g;
  }
}
function ensureTableStyle(pkg: Pkg): Pkg {
  if (tableStyleIn(pkg, TABLE_STYLE_ID)) return pkg;
  return withTableStyle(pkg, defaultTableStyle());
}
/** Add or remove a table row / column next to cell (row, col). */
export function tableEdit(pkg: Pkg, part: string, key: string, op: "rowAbove" | "rowBelow" | "colLeft" | "colRight" | "delRow" | "delCol", row: number, col: number): Pkg {
  const p = editTable(pkg, part, key, op, row, col);
  // a row is as tall as its words when the file says less (rows written with h="0" grow to fit, as PowerPoint draws
  // them): the frame is as tall as the rows are drawn, never the 0 their attributes add up to
  const i = slideRefs(p).findIndex((r) => r.part === part), t = i >= 0 ? slideModel(p, i, true).shapes.find((s) => s.layer === 2 && s.key === key) : undefined;
  if (t?.kind !== "table") return p;
  const cy = emu(t.rows.reduce((a, b) => a + b, 0));
  return edit(p, part, (slide) => { const ext = at(find(slide, key)?.el, "p:xfrm", "a:ext"); if (ext && Number(ext.attrs.cy ?? 0) < cy) ext.attrs.cy = String(cy); });
}
function editTable(pkg: Pkg, part: string, key: string, op: "rowAbove" | "rowBelow" | "colLeft" | "colRight" | "delRow" | "delCol", row: number, col: number): Pkg {
  return edit(pkg, part, (slide) => {
    const f = find(slide, key), tbl = f && deep(f.el, "a:tbl")[0];
    if (!tbl) return;
    const trs = every(tbl, "a:tr"), grid = first(tbl, "a:tblGrid")!;
    const blank = (tc: X) => { const c = clone(tc); delete c.attrs.gridSpan; delete c.attrs.rowSpan; delete c.attrs.hMerge; delete c.attrs.vMerge; const tb = first(c, "a:txBody"); if (tb) writeParas(tb, readParas(tb).slice(0, 1).map((p) => ({ ...p, runs: [] }))); return c; };
    // merged cells as boxes (their first cell, how many rows and columns), kept true through the change and written
    // back onto every cell afterwards: the first cell gets gridSpan / rowSpan, the cells it covers hMerge / vMerge
    const merges = mergesOf(tbl);
    const tcAt = (r: number, c: number) => every(every(tbl, "a:tr")[r], "a:tc")[c];
    // the cell that heads a merge goes with its row or column: the next cell inside the merge takes its place (and its words)
    const swap = (a: X, b: X) => { const pa = (every(tbl, "a:tr") as X[]).find((tr) => tr.kids.includes(a))!, pb = (every(tbl, "a:tr") as X[]).find((tr) => tr.kids.includes(b))!; const ia = pa.kids.indexOf(a), ib = pb.kids.indexOf(b); pa.kids[ia] = b; pb.kids[ib] = a; };
    if (op === "rowAbove" || op === "rowBelow") {
      const src = trs[row]; if (!src) return;
      const nr = clone(src); nr.kids = nr.kids.filter((k) => !isX(k) || k.tag !== "a:extLst"); nr.kids = nr.kids.map((k) => (isX(k) && k.tag === "a:tc" ? blank(k) : k));
      const ins = row + (op === "rowBelow" ? 1 : 0);
      tbl.kids.splice(tbl.kids.indexOf(src) + (op === "rowBelow" ? 1 : 0), 0, nr);
      for (const m of merges) { if (ins > m.r && ins < m.r + m.rs) m.rs++; else if (ins <= m.r) m.r++; }
    } else if (op === "colLeft" || op === "colRight") {
      const gc = every(grid, "a:gridCol")[col]; if (!gc) return;
      const ng = clone(gc); ng.kids = []; grid.kids.splice(grid.kids.indexOf(gc) + (op === "colRight" ? 1 : 0), 0, ng);
      for (const tr of trs) { const tc = every(tr, "a:tc")[col]; if (tc) tr.kids.splice(tr.kids.indexOf(tc) + (op === "colRight" ? 1 : 0), 0, blank(tc)); }
      const ins = col + (op === "colRight" ? 1 : 0);
      for (const m of merges) { if (ins > m.c && ins < m.c + m.cs) m.cs++; else if (ins <= m.c) m.c++; }
    } else if (op === "delRow" && trs.length > 1) {
      for (const m of merges) {
        if (row === m.r && m.rs > 1) swap(tcAt(m.r, m.c), tcAt(m.r + 1, m.c));
        if (row >= m.r && row < m.r + m.rs) m.rs--; else if (row < m.r) m.r--;
      }
      tbl.kids = tbl.kids.filter((k) => k !== trs[row]);
    } else if (op === "delCol" && every(grid, "a:gridCol").length > 1) {
      for (const m of merges) {
        if (col === m.c && m.cs > 1) swap(tcAt(m.r, m.c), tcAt(m.r, m.c + 1));
        if (col >= m.c && col < m.c + m.cs) m.cs--; else if (col < m.c) m.c--;
      }
      grid.kids = grid.kids.filter((k) => k !== every(grid, "a:gridCol")[col]);
      for (const tr of every(tbl, "a:tr")) { const tc = every(tr, "a:tc")[col]; tr.kids = tr.kids.filter((k) => k !== tc); }
    }
    writeMerges(tbl, merges.filter((m) => m.rs > 0 && m.cs > 0));
    // the frame's size follows its grid
    const xf = first(f.el, "p:xfrm"), ext = first(xf, "a:ext");
    if (ext) { ext.attrs.cx = String(every(grid, "a:gridCol").reduce((a, g) => a + Number(g.attrs.w ?? 0), 0)); ext.attrs.cy = String(every(tbl, "a:tr").reduce((a, r) => a + Number(r.attrs.h ?? 0), 0)); }
  });
}

type Merge = { r: number; c: number; rs: number; cs: number };
/** A table's merged cells: each cell that heads a merge (no hMerge / vMerge of its own) with its gridSpan and rowSpan. */
function mergesOf(tbl: X): Merge[] {
  const out: Merge[] = [];
  every(tbl, "a:tr").forEach((tr, r) => every(tr, "a:tc").forEach((tc, c) => {
    if (tc.attrs.hMerge === "1" || tc.attrs.vMerge === "1" || tc.attrs.hMerge === "true" || tc.attrs.vMerge === "true") return;
    const cs = Number(tc.attrs.gridSpan ?? 1) || 1, rs = Number(tc.attrs.rowSpan ?? 1) || 1;
    if (cs > 1 || rs > 1) out.push({ r, c, rs, cs });
  }));
  return out;
}
/** Write merges (rectangles: first row and column, rows, columns) onto every cell, the way PowerPoint writes them (as a
 *  merge it made itself shows): the first cell has rowSpan and gridSpan; the rest of its first row hMerge and the
 *  merge's rowSpan; the rest of its first column vMerge and the merge's gridSpan; the cells inside both hMerge and
 *  vMerge. Every cell outside a merge has none of the four. */
function writeMerges(tbl: X, merges: Merge[]) {
  const rows = every(tbl, "a:tr"), cols = every(first(tbl, "a:tblGrid"), "a:gridCol").length;
  rows.forEach((tr, r) => every(tr, "a:tc").forEach((tc, c) => {
    const rest = Object.fromEntries(Object.entries(tc.attrs).filter(([k]) => !["gridSpan", "rowSpan", "hMerge", "vMerge"].includes(k)));
    const m = merges.find((x) => r >= x.r && r < x.r + x.rs && c >= x.c && c < x.c + x.cs);
    const rs = m ? Math.min(m.rs, rows.length - m.r) : 1, cs = m ? Math.min(m.cs, cols - m.c) : 1;
    const span: Record<string, string> = {};
    if (m && (rs > 1 || cs > 1)) {
      if (r === m.r && rs > 1) span.rowSpan = String(rs);
      if (c === m.c && cs > 1) span.gridSpan = String(cs);
      if (c > m.c) span.hMerge = "1";
      if (r > m.r) span.vMerge = "1";
    }
    tc.attrs = { ...span, ...rest };
  }));
}

// ── Slides ───────────────────────────────────────────────
const emptyTree = () => el("p:spTree", {}, [
  el("p:nvGrpSpPr", {}, [el("p:cNvPr", { id: 1, name: "" }), el("p:cNvGrpSpPr"), el("p:nvPr")]),
  el("p:grpSpPr", {}, [el("a:xfrm", {}, [el("a:off", { x: 0, y: 0 }), el("a:ext", { cx: 0, cy: 0 }), el("a:chOff", { x: 0, y: 0 }), el("a:chExt", { cx: 0, cy: 0 })])]),
]);
const TEXT_PH = new Set(["title", "ctrTitle", "subTitle", "body", "obj"]);
const PH_NAME: Record<string, string> = { title: "Title", ctrTitle: "Title", subTitle: "Subtitle", body: "Text Placeholder", obj: "Content Placeholder", pic: "Picture Placeholder", tbl: "Table Placeholder", chart: "Chart Placeholder", media: "Media Placeholder", clipArt: "Clip Art Placeholder", dgm: "SmartArt Placeholder" };

/** A new slide from a layout, at position `at` (0-based). Its placeholders are the layout's, empty, as PowerPoint makes them. */
/** A layout's placeholders that a slide gets (not date, footer, slide number or header): their p:ph elements. */
const layoutPhs = (pkg: Pkg, layoutPart: string) => {
  const lx = xmlOf(pkg, layoutPart);
  return deep(lx && first(first(lx, "p:cSld"), "p:spTree"), "p:sp").map((sp) => first(first(nvOf(sp) ?? el("x"), "p:nvPr"), "p:ph")).filter((ph): ph is X => !!ph && !/^(dt|ftr|sldNum|hdr)$/.test(ph.attrs.type ?? ""));
};
/** An empty placeholder shape for a layout's p:ph, as PowerPoint puts one on a new slide. */
function emptyPh(ph: X, id: number): X {
  const type = ph.attrs.type ?? "obj";
  const phEl = el("p:ph", { ...(ph.attrs.type ? { type: ph.attrs.type } : {}), ...(ph.attrs.orient ? { orient: ph.attrs.orient } : {}), ...(ph.attrs.sz ? { sz: ph.attrs.sz } : {}), ...(ph.attrs.idx ? { idx: ph.attrs.idx } : {}) });
  return el("p:sp", {}, [
    el("p:nvSpPr", {}, [el("p:cNvPr", { id, name: `${PH_NAME[type] ?? "Placeholder"} ${id - 1}` }), el("p:cNvSpPr", {}, [el("a:spLocks", { noGrp: 1 })]), el("p:nvPr", {}, [phEl])]),
    el("p:spPr"),
    ...(TEXT_PH.has(type) ? [el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p", {}, [el("a:endParaRPr", { lang: "en-US", dirty: "0" })])])] : []),
  ]);
}
export function addSlide(pkg: Pkg, layoutPart: string, at: number): Pkg {
  const tree = emptyTree();
  let id = 1;
  for (const ph of layoutPhs(pkg, layoutPart)) tree.kids.push(emptyPh(ph, ++id));
  const slide = el("p:sld", {}, [el("p:cSld", {}, [tree]), el("p:clrMapOvr", {}, [el("a:masterClrMapping")])]);
  return insertSlide(pkg, slide, [{ type: RT.layout, to: layoutPart }], at);
}
/** Give slide `index` another layout. Placeholders the new layout has take its places; one it doesn't have stays where it
 *  was (its place written on the slide, `places` by key); the new layout's other placeholders arrive empty. */
/** Where each placeholder on a slide is now, by its key: its own place, or the one it takes from its layout or master,
 *  for every kind of placeholder (p:sp, a filled picture placeholder's p:pic, p:graphicFrame, p:grpSp). setLayout writes
 *  these into the slide for the ones the new layout has no placeholder for. */
export function placeholderPlaces(pkg: Pkg, index: number): Record<string, Box> {
  const part = slideRefs(pkg)[index]?.part, x = part ? xmlOf(pkg, part) : undefined, places: Record<string, Box> = {};
  if (!x) return places;
  for (const s of slideModel(pkg, index, true).shapes) if (s.layer === 2 && isPlaceholder(x, s.key)) places[s.key] = { x: s.xfrm.x, y: s.xfrm.y, w: s.xfrm.w, h: s.xfrm.h, rot: s.xfrm.rot, ...(s.xfrm.flipH ? { flipH: true } : {}), ...(s.xfrm.flipV ? { flipV: true } : {}) };
  return places;
}
export function setLayout(pkg: Pkg, index: number, layoutPart: string, places: Record<string, Box>): Pkg {
  const s = slideRefs(pkg)[index], rel = s && relOfType(pkg, s.part, RT.layout);
  if (!s || !rel || rel.part === layoutPart) return pkg;
  let p = edit(pkg, relsName(s.part), (x) => { for (const r of every(x, "Relationship")) if (r.attrs.Id === rel.id) r.attrs.Target = relative(s.part, layoutPart); });
  const phs = layoutPhs(p, layoutPart), kind = (t: string) => (t === "ctrTitle" ? "title" : t === "subTitle" || t === "obj" ? "body" : t);
  const taken = new Set<X>(), matched = new Map<number, X>(); // slide shape index → the new layout's placeholder
  const keep = new Map<number, Box>(); // placeholders the new layout has nothing for, with no place of their own: the place they had
  // each shape through the same walker as placeholderPlaces: a placeholder written in mc:AlternateContent is one too
  elsOf(treeOf(xmlOf(p, s.part)!)).forEach((sp, i) => {
    const ph = phOfForm(formsOf(sp)[0]);
    if (!ph || /^(dt|ftr|sldNum|hdr)$/.test(ph.attrs.type ?? "")) return;
    const type = ph.attrs.type ?? "obj";
    const match = phs.find((l) => !taken.has(l) && ph.attrs.idx && l.attrs.idx === ph.attrs.idx && kind(l.attrs.type ?? "obj") === kind(type))
      ?? phs.find((l) => !taken.has(l) && kind(l.attrs.type ?? "obj") === kind(type));
    if (match) { taken.add(match); matched.set(i, match); }
    else if (places[String(i)] && !hasOwnPlace(sp)) keep.set(i, places[String(i)]);
  });
  p = edit(p, s.part, (x) => {
    const nextId = idMaker(p, s.part, x);
    const tree = treeOf(x);
    elsOf(tree).forEach((sp, i) => {
      const m = matched.get(i), box = keep.get(i);
      // a placeholder that found its place follows the new layout's (type and index), so it inherits from it, in every
      // form it's written in; one that didn't keeps the place it had, written into each form that lacks it
      if (m) for (const one of formsOf(sp)) { const ph = phOfForm(one); if (ph) ph.attrs = { ...(m.attrs.type ? { type: m.attrs.type } : {}), ...(m.attrs.orient ? { orient: m.attrs.orient } : {}), ...(m.attrs.sz ? { sz: m.attrs.sz } : {}), ...(m.attrs.idx ? { idx: m.attrs.idx } : {}) }; }
      if (box) givePlace(sp, box);
    });
    for (const l of phs) if (!taken.has(l)) insertShapes(tree, [emptyPh(l, nextId())]);
  });
  return p;
}
function insertSlide(pkg: Pkg, slide: X, rels: { type: string; to: string }[], at: number, after?: string): Pkg {
  const name = freeName(pkg, "ppt/slides", "slide", "xml");
  let p = setOverride(withParts(pkg, { [name]: slide }), name, CT.slide);
  for (const r of rels) [p] = addRel(p, name, r.type, r.to);
  const main = mainPart(p);
  let rid: string;
  [p, rid] = addRel(p, main, RT.slide, name);
  const refs = slideRefs(p);
  const newId = String(Math.max(255, ...refs.map((s) => Number(s.id) || 0)) + 1);
  p = edit(p, main, (pres) => {
    const lst = ensure(pres, "p:sldIdLst", ["p:sldMasterIdLst", "p:notesMasterIdLst", "p:handoutMasterIdLst", "p:sldIdLst", "p:sldSz", "p:notesSz"]);
    const ids = every(lst, "p:sldId");
    const node = el("p:sldId", { id: newId, "r:id": rid });
    const before = ids[at];
    if (before) lst.kids.splice(lst.kids.indexOf(before), 0, node); else lst.kids.push(node);
    sections(pres, (secs) => {
      // the new slide joins the section of the slide it follows (or the first section)
      const prev = after ?? ids[at - 1]?.attrs.id;
      const sec = secs.find((s) => s.ids.includes(prev ?? "")) ?? secs[0];
      if (sec) sec.ids.splice(prev && sec.ids.includes(prev) ? sec.ids.indexOf(prev) + 1 : 0, 0, newId);
    });
  });
  return counts(p);
}
/** PowerPoint 2010+ keeps slide sections in presentation.xml's extension list; they name slides by id and must stay in step. */
function sections(pres: X, fn: (secs: { ids: string[] }[]) => void) {
  const lst = deep(pres, "p14:sectionLst")[0];
  if (!lst) return;
  const secs = every(lst, "p14:section").map((s) => ({ s, ids: every(first(s, "p14:sldIdLst"), "p14:sldId").map((x) => x.attrs.id) }));
  fn(secs);
  for (const { s, ids } of secs) { const l = first(s, "p14:sldIdLst") ?? put(s, el("p14:sldIdLst"), ["p14:sldIdLst", "p14:extLst"]); l.kids = ids.map((id) => el("p14:sldId", { id })); }
}
// ── Sections ([MS-PPTX] p14:sectionLst, as PowerPoint writes it: the first extension of presentation.xml) ──
const SECTIONS_EXT = "{521415D9-36F7-43E2-AB2F-B90AF26B5E84}";
type Sec = { el: X; ids: string[] };
function editSections(pkg: Pkg, fn: (secs: Sec[], ids: string[], pres: X) => Sec[] | null): Pkg {
  return edit(pkg, mainPart(pkg), (pres) => {
    const ids = every(first(pres, "p:sldIdLst"), "p:sldId").map((s) => s.attrs.id);
    const lst = deep(pres, "p14:sectionLst")[0];
    const secs: Sec[] = every(lst, "p14:section").map((el) => ({ el, ids: every(first(el, "p14:sldIdLst"), "p14:sldId").map((x) => x.attrs.id) }));
    const out = fn(secs, ids, pres);
    if (!out) return;
    const ext = every(first(pres, "p:extLst"), "p:ext").find((e) => e.attrs.uri === SECTIONS_EXT);
    if (!out.length) { const xl = first(pres, "p:extLst"); if (xl && ext) { xl.kids = xl.kids.filter((k) => k !== ext); if (!every(xl, "p:ext").length) pres.kids = pres.kids.filter((k) => k !== xl); } return; }
    for (const sec of out) { const l = first(sec.el, "p14:sldIdLst") ?? put(sec.el, el("p14:sldIdLst"), ["p14:sldIdLst", "p14:extLst"]); l.kids = sec.ids.map((id) => el("p14:sldId", { id })); }
    if (lst) { lst.kids = [...lst.kids.filter((k) => !isX(k) || k.tag !== "p14:section"), ...out.map((x) => x.el)]; return; }
    const xl = first(pres, "p:extLst") ?? (pres.kids.push(el("p:extLst")), first(pres, "p:extLst")!);
    xl.kids.unshift(el("p:ext", { uri: SECTIONS_EXT }, [el("p14:sectionLst", {}, out.map((x) => x.el))]));
  });
}
const sectionEl = (name: string) => el("p14:section", { name, id: newGuid() }, [el("p14:sldIdLst")]);
/** A new section starting at slide `index` (the slides after it, up to the next section, go with it). With no sections
 *  yet, the slides before it go into a "Default Section", as PowerPoint does. */
export function addSection(pkg: Pkg, index: number, name: string): Pkg {
  return editSections(pkg, (secs, ids) => {
    const id = ids[index];
    if (!id) return null;
    if (!secs.length) secs = [{ el: sectionEl("Default Section"), ids: [...ids] }];
    const i = secs.findIndex((s) => s.ids.includes(id));
    if (i < 0) return null;
    const at = secs[i].ids.indexOf(id);
    if (at === 0) { secs[i].el.attrs.name = name; return secs; } // it starts a section already: that one is named
    const tail = secs[i].ids.splice(at);
    secs.splice(i + 1, 0, { el: sectionEl(name), ids: tail });
    return secs;
  });
}
/** Rename the section that starts at slide `index`. */
export const renameSection = (pkg: Pkg, index: number, name: string): Pkg => editSections(pkg, (secs, ids) => {
  const s = secs.find((x) => x.ids[0] === ids[index]);
  if (!s) return null;
  s.el.attrs.name = name;
  return secs;
});
/** Take away the section that starts at slide `index`, keeping its slides: they join the section before it (or, for the
 *  first, the one after). The last section going takes the section list with it. */
export const removeSection = (pkg: Pkg, index: number): Pkg => editSections(pkg, (secs, ids) => {
  const i = secs.findIndex((x) => x.ids[0] === ids[index]);
  if (i < 0) return null;
  const [gone] = secs.splice(i, 1);
  if (!secs.length) return [];
  if (i > 0) secs[i - 1].ids.push(...gone.ids); else secs[0].ids.unshift(...gone.ids);
  return secs;
});

// docProps/app.xml counts slides, notes and hidden slides
function counts(pkg: Pkg): Pkg {
  const app = xmlOf(pkg, "docProps/app.xml");
  if (!app) return pkg;
  const refs = slideRefs(pkg);
  const n = { Slides: refs.length, Notes: refs.filter((s) => relOfType(pkg, s.part, RT.notes)).length, HiddenSlides: refs.filter((s) => { const v = xmlOf(pkg, s.part)?.attrs.show; return v === "0" || v === "false"; }).length };
  if (every(app, "Slides").every((e) => textIn(e) === String(n.Slides)) && every(app, "Notes").every((e) => textIn(e) === String(n.Notes)) && every(app, "HiddenSlides").every((e) => textIn(e) === String(n.HiddenSlides))) return pkg;
  return edit(pkg, "docProps/app.xml", (x) => { for (const k of ["Slides", "Notes", "HiddenSlides"] as const) for (const e of every(x, k)) e.kids = [String(n[k])]; });
}

/** A copy of slide `index` right after it (its notes too). */
export function duplicateSlide(pkg: Pkg, index: number): Pkg {
  const refs = slideRefs(pkg), src = refs[index];
  if (!src) return pkg;
  const slide = clone(xmlOf(pkg, src.part)!);
  for (const c of deep(slide, "p14:creationId")) c.attrs.val = String(Math.floor(Math.random() * 4e9));
  stripCommentRel(slide); // (its comments stay with the original: the copy names no comment part)
  const rels = relsOf(pkg, src.part);
  // comments stay with the slide they were made on (a comment part names its slide)
  const keepRids = rels.filter((r) => !sameType(r.type, RT.notes) && !/\/comments$/.test(r.type));
  // same relationship ids, so the copy's r:embed / r:id references still work; notes get a fresh copy below. A chart,
  // SmartArt or embedded object belongs to one slide: the copy gets its own copy of those parts (PowerPoint can't
  // reach the shapes of a slide that shares a chart with another); pictures and media are shared, as PowerPoint does.
  const name = freeName(pkg, "ppt/slides", "slide", "xml");
  let p = setOverride(withParts(pkg, { [name]: slide }), name, CT.slide);
  // what's been copied, by original part: the slide itself first, so its notes page points at the copy
  const seen = new Map<string, string>([[src.part, name]]);
  const targets: { r: typeof keepRids[number]; part: string }[] = [];
  for (const r of keepRids) { if (!r.external && owned(r.type) && has(p, r.part)) { let np: string; [p, np] = copyInto(pkg, r.part, p, seen); targets.push({ r, part: np }); } else targets.push({ r, part: r.part }); }
  p = withParts(p, { [relsName(name)]: el("Relationships", { xmlns: NS.rels }, targets.map(({ r, part }) => el("Relationship", { Id: r.id, Type: r.type, Target: r.external ? r.target : relative(name, part), ...(r.external ? { TargetMode: "External" } : {}) }))) });
  const main = mainPart(p);
  let rid: string;
  [p, rid] = addRel(p, main, RT.slide, name);
  const newId = String(Math.max(255, ...refs.map((s) => Number(s.id) || 0)) + 1);
  p = edit(p, main, (pres) => {
    const lst = first(pres, "p:sldIdLst")!;
    const at = every(lst, "p:sldId")[index];
    lst.kids.splice(lst.kids.indexOf(at) + 1, 0, el("p:sldId", { id: newId, "r:id": rid }));
    sections(pres, (secs) => { const sec = secs.find((s) => s.ids.includes(src.id)); if (sec) sec.ids.splice(sec.ids.indexOf(src.id) + 1, 0, newId); });
  });
  // the notes page is copied whole (its slide image, slide number, links and all), its own relationships with it
  const notes = relOfType(pkg, src.part, RT.notes);
  if (notes && has(pkg, notes.part)) { let np: string; [p, np] = copyInto(pkg, notes.part, p, seen); [p] = addRel(p, name, RT.notes, np); }
  return counts(p);
}
// Parts a relationship's source owns (a copy of the source gets copies of them): a chart and what belongs to a chart
// (its workbook, style, colours, theme override, drawn shapes), SmartArt's parts, embedded objects and controls. Every
// other internal target is a reference that stays shared: slides, layouts, masters, notes masters, themes, pictures and
// media (another deck gets its own copies of pictures and media). A list of what's owned, not of what isn't, so a
// reference never gets copied (a slide linking to a slide with notes once copied in circles).
// parts a shape owns (a chart, its workbook, SmartArt's parts, native ink's InkML): every copy of the shape gets its own
const OWNED = /\/(chart|chartUserShapes|chartStyle|chartColorStyle|themeOverride|package|oleObject|diagramData|diagramLayout|diagramQuickStyle|diagramColors|diagramDrawing|vmlDrawing|control|ink)$/;
const MEDIA = /\/(image|video|audio|media|hdphoto)$/;
const owned = (type: string) => OWNED.test(type);
/** Copy `part` of `src` into `dst` under the next free name beside where it was, with its content type and its own
 *  relationships: parts it owns are copied too (each once: `seen` maps what's been copied, and a part already in it is
 *  pointed at, not copied again); pictures and media are shared within a deck and copied from another; other references
 *  stay as they are within a deck. Another deck can't hold a reference to a slide or layout of this one: that's refused
 *  with a plain message. Returns the new part's name. */
export function copyInto(src: Pkg, part: string, dst: Pkg, seen = new Map<string, string>()): [Pkg, string] {
  const done = seen.get(part);
  if (done) return [dst, done];
  const dir = part.slice(0, part.lastIndexOf("/")), file = part.slice(part.lastIndexOf("/") + 1);
  const m = /^(.*?)(\d*)\.([^.]+)$/.exec(file);
  const name = freeName(dst, dir, m?.[1] || file, m?.[3] ?? "bin");
  seen.set(part, name);
  let p = withParts(dst, { [name]: bytesOf(src, part)! });
  const ct = contentType(src, part), ext = name.split(".").pop()!.toLowerCase();
  if (ct && !every(xmlOf(p, "[Content_Types].xml"), "Default").some((d) => d.attrs.Extension?.toLowerCase() === ext && d.attrs.ContentType === ct)) p = setOverride(p, name, ct);
  const rels = relsOf(src, part), same = src.base === dst.base;
  if (rels.length) {
    const kids: X[] = [];
    for (const r of rels) {
      let to = r.part;
      if (!r.external) {
        if (seen.has(r.part)) to = seen.get(r.part)!;
        else if (!has(src, r.part)) continue; // a target that was missing already: the copy doesn't point at nothing
        // shared within a deck only while the deck still has it (an undo since the copy can have taken it away)
        else if (owned(r.type) || ((!same || !has(p, r.part)) && MEDIA.test(r.type))) [p, to] = copyInto(src, r.part, p, seen);
        else if (!same || !has(p, r.part)) throw new Error("This can't go into another presentation: it refers to slides or designs of the one it came from.");
      }
      kids.push(el("Relationship", { Id: r.id, Type: r.type, Target: r.external ? r.target : relative(name, to), ...(r.external ? { TargetMode: "External" } : {}) }));
    }
    p = withParts(p, { [relsName(name)]: el("Relationships", { xmlns: NS.rels }, kids) });
  }
  return [p, name];
}
/** A copy of a part within its deck (see copyInto). */
export const copyPart = (pkg: Pkg, part: string): [Pkg, string] => copyInto(pkg, part, pkg);
const notesBody = (notes: X | undefined) => deep(at(notes, "p:cSld", "p:spTree"), "p:sp").find((sp) => first(first(nvOf(sp), "p:nvPr"), "p:ph")?.attrs.type === "body");
/** A slide's notes as editable paragraphs (null: no notes page). */
export function notesOf(pkg: Pkg, slidePart: string): EPara[] | null {
  const rel = relOfType(pkg, slidePart, RT.notes);
  if (!rel) return null;
  return readParas(first(notesBody(xmlOf(pkg, rel.part)), "p:txBody"));
}

/** Remove slide `index`, its notes page and its place in sections and custom shows. */
export function deleteSlide(pkg: Pkg, index: number): Pkg {
  const refs = slideRefs(pkg), s = refs[index];
  if (!s || refs.length <= 1) return pkg;
  const main = mainPart(pkg);
  let p = edit(pkg, main, (pres) => {
    const lst = first(pres, "p:sldIdLst")!;
    lst.kids = lst.kids.filter((k) => !isX(k) || k.attrs.id !== s.id);
    for (const show of deep(pres, "p:custShow")) { const l = first(show, "p:sldLst"); if (l) l.kids = l.kids.filter((k) => !isX(k) || k.attrs["r:id"] !== s.rid); }
    sections(pres, (secs) => { for (const sec of secs) sec.ids = sec.ids.filter((id) => id !== s.id); });
  });
  p = dropRel(p, main, s.rid);
  const notes = relOfType(pkg, s.part, RT.notes);
  // its comments go with it (both forms: a comment part names its slide)
  const comments = relsOf(pkg, s.part).filter((r) => /\/comments$/.test(r.type) && !r.external && has(pkg, r.part)).map((r) => r.part);
  const gone = [s.part, relsName(s.part), ...(notes ? [notes.part, relsName(notes.part)] : []), ...comments];
  p = withParts(p, Object.fromEntries(gone.filter((g) => has(p, g)).map((g) => [g, null])));
  p = dropOverride(p, s.part);
  if (notes) p = dropOverride(p, notes.part);
  for (const c of comments) p = dropOverride(p, c);
  p = unlinkFrom(p, new Set(gone));
  return counts(p);
}
/** The part a relationships part belongs to ("ppt/slides/_rels/slide1.xml.rels" → "ppt/slides/slide1.xml"). */
const ownerOfRels = (rels: string) => { const m = /^(.*?)_rels\/(.+)\.rels$/.exec(rels); return m && m[2] !== "" ? `${m[1]}${m[2]}` : null; };
/** Parts that are gone: every relationship anywhere that still points at one goes, and so do the links that used it
 *  (a click-through to a deleted slide: the words stay, the link goes). */
function unlinkFrom(pkg: Pkg, gone: Set<string>): Pkg {
  let p = pkg;
  for (const rn of names(p).filter((n) => n.endsWith(".rels"))) {
    const owner = ownerOfRels(rn);
    if (!owner || !has(p, owner)) continue;
    const dead = relsOf(p, owner).filter((r) => !r.external && gone.has(r.part)).map((r) => r.id);
    if (!dead.length) continue;
    const ids = new Set(dead);
    p = edit(p, rn, (x) => { x.kids = x.kids.filter((k) => !isX(k) || !ids.has(k.attrs.Id)); });
    if (/\.xml$/i.test(owner) && xmlOf(p, owner)) p = edit(p, owner, (x) => {
      const strip = (e: X) => { e.kids = e.kids.filter((k) => !isX(k) || !(/^a:hlink/.test(k.tag) && ids.has(k.attrs["r:id"]))); e.kids.forEach((k) => isX(k) && strip(k)); };
      strip(x);
    });
  }
  return p;
}
/** Move slide `from` to position `to`. */
export function moveSlide(pkg: Pkg, from: number, to: number): Pkg {
  const refs = slideRefs(pkg);
  if (from === to || !refs[from] || to < 0 || to >= refs.length) return pkg;
  return edit(pkg, mainPart(pkg), (pres) => {
    const lst = first(pres, "p:sldIdLst")!;
    const ids = every(lst, "p:sldId"), [m] = ids.splice(from, 1);
    ids.splice(to, 0, m);
    lst.kids = [...lst.kids.filter((k) => !isX(k) || k.tag !== "p:sldId"), ...ids];
    // a slide that moves into another section's run of slides belongs to that section now
    sections(pres, (secs) => {
      const order = ids.map((i) => i.attrs.id), id = m.attrs.id;
      for (const sec of secs) sec.ids = sec.ids.filter((x) => x !== id);
      const prev = order[to - 1], next = order[to + 1];
      const sec = secs.find((s) => prev && s.ids.includes(prev)) ?? secs.find((s) => next && s.ids.includes(next)) ?? secs[0];
      if (sec) { const all = order.filter((x) => sec.ids.includes(x) || x === id); sec.ids = all; }
    });
  });
}
export const setHidden = (pkg: Pkg, index: number, hidden: boolean): Pkg => {
  const s = slideRefs(pkg)[index];
  return s ? counts(edit(pkg, s.part, (x) => { if (hidden) x.attrs = { ...x.attrs, show: "0" }; else delete x.attrs.show; })) : pkg;
};

// ── Speaker notes ────────────────────────────────────────
/** Set a slide's notes (paragraphs, or plain text). Makes the notes page, and a notes master if the deck has none. */
export function setNotes(pkg: Pkg, slidePart: string, notes: EPara[] | string): Pkg {
  const rel = relOfType(pkg, slidePart, RT.notes);
  const was = rel ? notesOf(pkg, slidePart) : null;
  const paras = typeof notes === "string" ? (was?.length ? parasFromEdit(was, notes) : parasFromText(notes)) : notes;
  if (rel && has(pkg, rel.part)) return edit(pkg, rel.part, (x) => {
    let body = notesBody(x);
    if (!body) { body = notesBodySp(idMaker(pkg, rel.part, x)()); insertShapes(treeOf(x), [body]); }
    const tb = first(body, "p:txBody") ?? put(body, el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle")]), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody"]);
    writeParas(tb, paras);
  });
  let p = ensureNotesMaster(pkg);
  const master = relOfType(p, mainPart(p), RT.notesMaster)!.part;
  const name = freeName(p, "ppt/notesSlides", "notesSlide", "xml");
  const tree = emptyTree();
  tree.kids.push(
    el("p:sp", {}, [el("p:nvSpPr", {}, [el("p:cNvPr", { id: 2, name: "Slide Image Placeholder 1" }), el("p:cNvSpPr", {}, [el("a:spLocks", { noGrp: 1, noRot: 1, noChangeAspect: 1 })]), el("p:nvPr", {}, [el("p:ph", { type: "sldImg" })])]), el("p:spPr")]),
    notesBodySp(3),
  );
  writeParas(first(tree.kids[tree.kids.length - 1] as X, "p:txBody")!, paras);
  const x = el("p:notes", {}, [el("p:cSld", {}, [tree]), el("p:clrMapOvr", {}, [el("a:masterClrMapping")])]);
  p = setOverride(withParts(p, { [name]: x }), name, CT.notes);
  [p] = addRel(p, name, RT.notesMaster, master);
  [p] = addRel(p, name, RT.slide, slidePart);
  [p] = addRel(p, slidePart, RT.notes, name);
  return counts(p);
}
const notesBodySp = (id: number) => el("p:sp", {}, [
  el("p:nvSpPr", {}, [el("p:cNvPr", { id, name: `Notes Placeholder ${id - 1}` }), el("p:cNvSpPr", {}, [el("a:spLocks", { noGrp: 1 })]), el("p:nvPr", {}, [el("p:ph", { type: "body", idx: 1 })])]),
  el("p:spPr"), el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p", {}, [el("a:endParaRPr", { lang: "en-US", dirty: "0" })])]),
]);
// A deck saved without any notes has no notes master; PowerPoint needs one before a notes page can exist.
function ensureNotesMaster(pkg: Pkg): Pkg {
  const main = mainPart(pkg);
  if (relOfType(pkg, main, RT.notesMaster)) return pkg;
  const masterPart = relsOf(pkg, main).find((r) => sameType(r.type, RT.master))?.part;
  const themeRel = masterPart ? relOfType(pkg, masterPart, RT.theme) : undefined;
  const themeBytes = themeRel ? bytesOf(pkg, themeRel.part) : undefined;
  if (!themeBytes) throw new Error("This deck has no theme to base its notes pages on.");
  const theme = freeName(pkg, "ppt/theme", "theme", "xml"), name = freeName(pkg, "ppt/notesMasters", "notesMaster", "xml");
  let p = withParts(pkg, { [theme]: themeBytes });
  p = setOverride(p, theme, CT.theme);
  const ph = (id: number, type: string, x: number, y: number, w: number, h: number, extra: Record<string, string | number> = {}) => el("p:sp", {}, [
    el("p:nvSpPr", {}, [el("p:cNvPr", { id, name: `${type} ${id}` }), el("p:cNvSpPr", {}, [el("a:spLocks", { noGrp: 1 })]), el("p:nvPr", {}, [el("p:ph", { type, ...extra })])]),
    el("p:spPr", {}, [el("a:xfrm", {}, [el("a:off", { x, y }), el("a:ext", { cx: w, cy: h })]), el("a:prstGeom", { prst: "rect" }, [el("a:avLst")])]),
    ...(type === "sldImg" ? [] : [el("p:txBody", {}, [el("a:bodyPr", { vert: "horz", lIns: 91440, tIns: 45720, rIns: 91440, bIns: 45720, rtlCol: 0 }), el("a:lstStyle"), el("a:p", {}, [el("a:endParaRPr", { lang: "en-US" })])])]),
  ]);
  const tree = emptyTree();
  tree.kids.push(ph(2, "sldImg", 685800, 1143000, 5486400, 3086100, { idx: 2 }), ph(3, "body", 685800, 4400550, 5486400, 3600450, { sz: "quarter", idx: 3 }));
  const lvl = (n: number) => el(`a:lvl${n}pPr`, { marL: (n - 1) * 457200, algn: "l", defTabSz: 914400, rtl: 0, eaLnBrk: 1, latinLnBrk: 0, hangingPunct: 1 }, [el("a:defRPr", { sz: 1200, kern: 1200 }, [el("a:solidFill", {}, [accent("tx1")]), el("a:latin", { typeface: "+mn-lt" }), el("a:ea", { typeface: "+mn-ea" }), el("a:cs", { typeface: "+mn-cs" })])]);
  const x = el("p:notesMaster", {}, [
    el("p:cSld", {}, [el("p:bg", {}, [el("p:bgRef", { idx: 1001 }, [accent("bg1")])]), tree]),
    el("p:clrMap", { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2", accent1: "accent1", accent2: "accent2", accent3: "accent3", accent4: "accent4", accent5: "accent5", accent6: "accent6", hlink: "hlink", folHlink: "folHlink" }),
    el("p:notesStyle", {}, Array.from({ length: 9 }, (_, i) => lvl(i + 1))),
  ]);
  p = setOverride(withParts(p, { [name]: x }), name, CT.notesMaster);
  [p] = addRel(p, name, RT.theme, theme);
  let rid: string;
  [p, rid] = addRel(p, main, RT.notesMaster, name);
  return edit(p, main, (pres) => { put(pres, el("p:notesMasterIdLst", {}, [el("p:notesMasterId", { "r:id": rid })]), ["p:sldMasterIdLst", "p:notesMasterIdLst", "p:handoutMasterIdLst", "p:sldIdLst", "p:sldSz", "p:notesSz"]); });
}

/** Mark the file as saved by this OS (docProps/core.xml): who last changed it, and when. */
export function stamp(pkg: Pkg, by: string, when = new Date()): Pkg {
  if (!has(pkg, "docProps/core.xml")) return pkg;
  return edit(pkg, "docProps/core.xml", (x) => {
    const set = (tag: string, text: string, attrs: Record<string, string> = {}) => { let e = first(x, tag); if (!e) { e = el(tag, attrs); x.kids.push(e); } e.kids = [text]; };
    set("cp:lastModifiedBy", by);
    set("dcterms:modified", when.toISOString().replace(/\.\d+Z$/, "Z"), { "xsi:type": "dcterms:W3CDTF" });
  });
}

// ── Copy and paste between slides ────────────────────────
/** What a copy carries: the shapes' XML and every relationship they point at (pictures, links, charts). */
// boxes: where each copied placeholder was on its slide (its own place or its layout's), for pasteShapes to give it
// own: each copied placeholder with everything it takes from its layout and master written in (unlinked), for a slide
// it can't be a placeholder on
// els: every relationship id in them a token of the part that owns it (the slide's own, or a layout's or master's in
// what an unlinked placeholder inherited), made again by pasteShapes from that part
// anims, builds: the animations naming only the copied shapes, which their copies get (animsOf)
export type Clip = { from: string; src: Pkg; els: X[]; boxes?: (Box | null)[]; own?: (X | null)[]; anims?: ClipAnim[]; builds?: X[] };
// every attribute that names a relationship (the one table, check.ts relAttr: the relationships namespace's, VML's
// o:relid, SmartArt's dsp:dataModelExt/@relId, which names one of the referring slide's)
export const isRelAttr = (tag: string, a: string) => relAttr(tag, a);
// In a copy every one is held as a token of the part that owns the relationship and its id, so a paste makes each
// again from the part it belongs to: a placeholder's picture fill from its layout, a link from its slide.
const TOKEN = "\u{F8FF}";
const token = (owner: string, id: string) => `${TOKEN}${owner}${TOKEN}${id}`;
const untoken = (v: string): { owner: string; id: string } | null => { if (!v.startsWith(TOKEN)) return null; const i = v.indexOf(TOKEN, TOKEN.length); return { owner: v.slice(TOKEN.length, i), id: v.slice(i + TOKEN.length) }; };
/** Every relationship id in `x` and everything in it, held as a token of `owner` (the part whose relationships they are). */
function tokenize(x: X, owner: string): X {
  for (const e of [x, ...allEls(x)]) for (const [a, v] of Object.entries(e.attrs)) if (v && isRelAttr(e.tag, a) && !v.startsWith(TOKEN)) e.attrs[a] = token(owner, v);
  return x;
}
// relationship ids inside a part that belong to the part referring to it (SmartArt's data names its drawing so)
const INNER = (x: X) => [x, ...allEls(x)].filter((e) => e.tag === "dsp:dataModelExt" && e.attrs.relId);
/** A part just copied (`made`, a copy of `from` in `src`, referred to by `srcOwner` there): the relationships its inner
 *  ids name (SmartArt's drawing) are made again from `dstOwner`, the part that refers to the copy, and the ids in the
 *  copy changed to those. */
function innerRels(src: Pkg, srcOwner: string, dst: Pkg, dstOwner: string, made: string, seen: Map<string, string>): Pkg {
  const x = /\.xml$/.test(made) ? xmlOf(dst, made) : undefined;
  if (!x || !INNER(x).length) return dst;
  let p = dst;
  const ids = new Map<string, string>();
  for (const e of INNER(x)) {
    const r = relsOf(src, srcOwner).find((rr) => rr.id === e.attrs.relId);
    if (!r || ids.has(r.id) || (!r.external && !has(src, r.part))) continue;
    let to = r.part, rid: string;
    if (!r.external) [p, to] = owned(r.type) ? copyInto(src, r.part, p, seen) : [p, r.part];
    [p, rid] = addRel(p, dstOwner, r.type, r.external ? r.target : to, r.external);
    ids.set(r.id, rid);
  }
  return ids.size ? edit(p, made, (y) => { for (const e of INNER(y)) { const n = ids.get(e.attrs.relId); if (n) e.attrs.relId = n; } }) : p;
}
export function copyShapes(pkg: Pkg, part: string, keys: string[]): Clip | null {
  const slide = xmlOf(pkg, part);
  if (!slide) return null;
  // a placeholder that takes its place from its layout or master carries that place along, written out: wherever it's
  // pasted, it stays where it was (pasteShapes lets go of the p:ph when the slide it lands on has no such placeholder)
  const idx = slideRefs(pkg).findIndex((r) => r.part === part), m = idx >= 0 ? slideModel(pkg, idx, true) : null;
  const boxes: (Box | null)[] = [], own: (X | null)[] = [];
  const els = keys.map((k) => {
    const e = find(slide, k)?.el;
    if (!e) return null;
    const c = clone(e), s = m?.shapes.find((x) => x.layer === 2 && x.key === k);
    const box: Box | null = s && isPlaceholder(slide, k) ? { x: s.xfrm.x, y: s.xfrm.y, w: s.xfrm.w, h: s.xfrm.h, rot: s.xfrm.rot || undefined, flipH: s.xfrm.flipH || undefined, flipV: s.xfrm.flipV || undefined } : null;
    // a place it doesn't have in full (no xfrm, or one with only a turn or flips) is written in: a:off and a:ext
    if (box) givePlace(c, box);
    boxes.push(box);
    // and, for a slide it can't be a placeholder on, the copy with everything it inherits written in (what that names
    // by relationship id held as its own part's). Every name in a tree means its one namespace wherever the tree goes
    // (xml.ts), so a copy means the same wherever it's pasted with nothing carried along.
    const u = box ? unlinked(pkg, part, c) : null;
    own.push(u && tokenize(u, part));
    return tokenize(c, part);
  }).filter((e): e is X => !!e);
  // their animations, what those name by relationship id (an effect's sound, p:sndTgt r:embed) held as the slide's too
  const { anims, builds } = animsOf(slide, new Set(els.flatMap((e) => idElsIn(e).map((c) => c.attrs.id ?? ""))));
  return els.length ? { from: part, src: pkg, els, boxes, own, anims: anims.map((a) => ({ ...a, el: tokenize(a.el, part) })), builds: builds.map((b) => tokenize(b, part)) } : null;
}

// ── A placeholder that stops being one ──────────────────
// Pasted onto a slide whose layout has no such placeholder, a placeholder becomes a shape of its own: it loses its p:ph,
// and with it everything it took from its layout and master. So all of that is written into it first: its place
// (givePlace, already), its outline, fill, line and effects, its text body's settings (insets, anchor, autofit…) and,
// level by level, the paragraph and run properties its words take their look from: it looks exactly as it did
// (model.ts draws it the same before and after).
const PPR_GROUPS = [["a:lnSpc"], ["a:spcBef"], ["a:spcAft"], ["a:buClrTx", "a:buClr"], ["a:buSzTx", "a:buSzPct", "a:buSzPts"], ["a:buFontTx", "a:buFont"], ["a:buNone", "a:buAutoNum", "a:buChar", "a:buBlip"], ["a:tabLst"]];
const RPR_GROUPS = [["a:ln"], SP_FILLS, ["a:effectLst", "a:effectDag"], ["a:highlight"], ["a:uLnTx", "a:uLn"], ["a:uFillTx", "a:uFill"], ["a:latin"], ["a:ea"], ["a:cs"], ["a:sym"], ["a:rtl"]];
const BODY_GROUPS = [["a:prstTxWarp"], ["a:noAutofit", "a:normAutofit", "a:spAutoFit"], ["a:scene3d"], ["a:sp3d", "a:flatTx"]];
const BODY_ORDER = ["a:prstTxWarp", "a:noAutofit", "a:normAutofit", "a:spAutoFit", "a:scene3d", "a:sp3d", "a:flatTx", "a:extLst"];
const SPPR_GROUPS = [["a:custGeom", "a:prstGeom"], SP_FILLS, ["a:ln"], ["a:effectLst", "a:effectDag"], ["a:scene3d"], ["a:sp3d"]];
const PPR_ORDER = ["a:lnSpc", "a:spcBef", "a:spcAft", "a:buClrTx", "a:buClr", "a:buSzTx", "a:buSzPct", "a:buSzPts", "a:buFontTx", "a:buFont", "a:buNone", "a:buAutoNum", "a:buChar", "a:buBlip", "a:tabLst", "a:defRPr", "a:extLst"];
const RPR_ORDER = ["a:ln", ...SP_FILLS, "a:effectLst", "a:effectDag", "a:highlight", "a:uLnTx", "a:uLn", "a:uFillTx", "a:uFill", "a:latin", "a:ea", "a:cs", "a:sym", "a:hlinkClick", "a:hlinkMouseOver", "a:rtl", "a:extLst"];
/** One element out of a chain of them, most specific first: each attribute, and each group of children (a choice in the
 *  schema), from the first that has it; the first one's own extLst kept. `owners`: the part each is in. A child is
 *  copied as it is (its names mean the same anywhere, xml.ts), what it names by relationship id held as its part's. */
function mergedEl(tag: string, chain: (X | undefined)[], groups: string[][], order: readonly string[], owners: string[], skip: (g: string[], i: number) => boolean = () => false): X {
  const out = el(tag);
  for (const g of groups) for (let i = 0; i < chain.length; i++) {
    const k = elsOf(chain[i]).find((c) => g.includes(c.tag));
    if (!k || skip(g, i)) continue;
    put(out, tokenize(clone(k), owners[i]), order);
    break;
  }
  const ext = first(chain[0], "a:extLst");
  if (ext) put(out, clone(ext), order);
  // each attribute from the first that has it (a layout's q:x and the slide's q:x are two attributes when q means two
  // namespaces in the files: the parser gave them two prefixes)
  for (let i = chain.length - 1; i >= 0; i--) for (const [k, v] of Object.entries(chain[i]?.attrs ?? {})) if (k !== "xmlns") out.attrs[k] = v;
  return out;
}
const isEmptyEl = (x: X) => !Object.keys(x.attrs).length && !elsOf(x).length;
/** Write everything one form of a placeholder takes from its layout and master into it (it keeps its p:ph; the caller
 *  takes that away). `lsts` are the list styles its words are drawn with, as model.ts reads them: its own, its layout's
 *  and master's placeholders', then the master's text style for its kind. */
function writeInherited(one: X, part: string, parents: { chain: X[]; parts: string[]; style: X | undefined; stylePart: string }) {
  const chain = [one, ...parents.chain], owners = [part, ...parents.parts];
  // the shape: outline, fill, line, effects it has none of its own of (each from the part it's in: a layout's picture
  // fill names the layout's picture). These all come before the shape's own p:style, so written in they still do.
  const prs = chain.map((s) => first(s, "p:spPr"));
  if (one.tag !== "p:graphicFrame" && one.tag !== "p:grpSp") {
    const pr = prs[0] ?? put(one, el("p:spPr"), ["p:nvSpPr", "p:nvPicPr", "p:nvCxnSpPr", "p:blipFill", "p:spPr", "p:style", "p:txBody", "p:extLst"]);
    for (const g of SPPR_GROUPS) if (!elsOf(pr).some((c) => g.includes(c.tag))) for (let i = 1; i < prs.length; i++) { const k = elsOf(prs[i]).find((c) => g.includes(c.tag)); if (k) { put(pr, tokenize(clone(k), owners[i]), SPPR_ORDER); break; } }
  }
  // the words' colour and font: the shape's own list style and its placeholder parents' (the layout's and master's
  // placeholder) come before its p:style's a:fontRef, the master's text style after it (model.ts runProps, as
  // PowerPoint draws them), so the master text style's font (when the fontRef gives one: idx major or minor, never
  // "none") and colour (when the fontRef has one) are never written in above the fontRef
  const fr = at(one, "p:style", "a:fontRef"), frFont = fr?.attrs.idx === "major" || fr?.attrs.idx === "minor", frColour = !!fr && elsOf(fr).length > 0;
  // a text placeholder with nothing typed in it yet has no text body of its own: as a shape it gets an empty one, so
  // what's typed into it later looks as it would have
  const tb = first(one, "p:txBody") ?? (one.tag === "p:sp" ? put(one, el("p:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), el("a:p")]), ["p:nvSpPr", "p:spPr", "p:style", "p:txBody", "p:extLst"]) : undefined);
  if (!tb) return;
  // the text body's settings, then each level's paragraph and run properties
  put(tb, mergedEl("a:bodyPr", chain.map((s) => at(s, "p:txBody", "a:bodyPr")), BODY_GROUPS, BODY_ORDER, owners), ["a:bodyPr", "a:lstStyle", "a:p"]);
  const lsts = [first(tb, "a:lstStyle"), ...parents.chain.map((s) => at(s, "p:txBody", "a:lstStyle")), parents.style], lstOwners = [...owners, parents.stylePart];
  const lst = el("a:lstStyle");
  const def0 = first(lsts[0], "a:defPPr");
  if (def0) lst.kids.push(clone(def0));
  for (let n = 1; n <= 9; n++) {
    const lvl = (s: X | undefined) => first(s, `a:lvl${n}pPr`), def = (s: X | undefined) => first(s, "a:defPPr");
    // as model.ts reads them: a paragraph's settings from every level's own, then every default; its runs' from the
    // shape's own (level, then default) before anything inherited
    const pr = mergedEl(`a:lvl${n}pPr`, [...lsts.map(lvl), ...lsts.map(def)], PPR_GROUPS, PPR_ORDER, [...lstOwners, ...lstOwners]);
    const inh = lsts.slice(1), inhOwners = lstOwners.slice(1);
    const rr = mergedEl("a:defRPr", [lvl(lsts[0]), def(lsts[0]), ...inh.map(lvl), ...inh.map(def)].map((x) => first(x, "a:defRPr")), RPR_GROUPS, RPR_ORDER, [part, part, ...inhOwners, ...inhOwners],
      // (the first two are the shape's own; then its parents' and the master text style's levels, then their defaults:
      // the master text style's are at L and 2L - 1, the ones a fontRef stands above)
      (g, i) => (i === lsts.length || i === 2 * lsts.length - 1) && ((frFont && (g.includes("a:latin") || g.includes("a:ea") || g.includes("a:cs"))) || (frColour && g.includes("a:solidFill"))));
    // the attributes a fontRef doesn't touch (size, bold…) are written as they're inherited; so is the rest
    if (!isEmptyEl(rr)) put(pr, rr, PPR_ORDER);
    if (!isEmptyEl(pr)) lst.kids.push(pr);
  }
  const ext = first(lsts[0], "a:extLst");
  if (ext) lst.kids.push(clone(ext));
  put(tb, lst, ["a:bodyPr", "a:lstStyle", "a:p"]);
}
/** A copy of a placeholder (each form of it) with everything it takes from its layout and master written in, still with
 *  its p:ph; null when nothing on the slide's layout is behind it. */
function unlinked(pkg: Pkg, part: string, c: X): X | null {
  const u = clone(c);
  let any = false;
  for (const one of formsOf(u)) { const parents = phOfForm(one) ? placeholderParents(pkg, part, one) : null; if (parents) { writeInherited(one, part, parents); any = true; } }
  return any ? u : null;
}
const allEls = (x: X): X[] => elsOf(x).flatMap((k) => [k, ...allEls(k)]);
/** Paste a copy onto a slide: new shape ids, every relationship it names made again on this slide from the part that
 *  owns it (the remap keyed by that part and the id: a layout's rId99 and the slide's rId99 are two), parts a shape owns
 *  copied with what they name in turn (a chart's workbook, SmartArt's drawing). Returns the new keys. */
export function pasteShapes(pkg: Pkg, part: string, clip: Clip, dx = 0, dy = 0): [Pkg, string[]] {
  let p = pkg;
  const sameDeck = clip.src.base === pkg.base;
  const seen = new Map<string, string>(), made = new Map<string, string | null>(); // token → the id here (null: nowhere to go)
  // the placeholders this slide's layout has, for a pasted placeholder to belong to (else it's a shape of its own: the
  // copy of it with everything it inherited written in)
  const layout0 = relOfType(p, part, RT.layout)?.part, phs0 = layout0 ? layoutPhs(p, layout0) : [];
  const kind0 = (t: string) => (t === "ctrTitle" ? "title" : t === "subTitle" || t === "obj" ? "body" : t);
  const loses = clip.els.map((e0) => { const ph0 = phOfForm(formsOf(e0)[0]); return !!ph0 && !phs0.some((l) => (ph0.attrs.idx && l.attrs.idx === ph0.attrs.idx) || kind0(l.attrs.type ?? "obj") === kind0(ph0.attrs.type ?? "obj")); });
  const chosen = clip.els.map((e0, n) => (loses[n] && clip.own?.[n] ? clip.own[n]! : e0));
  // a table style the copy names that this deck doesn't define the same way comes along (under an id of its own when
  // this deck means something else by its id); one this deck defines the same is used as it is
  const restyle = new Map<string, string>();
  for (const id of new Set(chosen.flatMap((e) => deep(e, "a:tableStyleId").map((t) => trimS(textIn(t)))).filter(Boolean))) {
    const def = tableStyleIn(clip.src, id), here = tableStyleIn(p, id);
    if (!def || (here && writeEl(here) === writeEl(def))) continue;
    const nid = here ? newGuid(new Set(every(tableStyleLst(p), "a:tblStyle").map((s) => s.attrs.styleId ?? ""))) : id;
    p = withTableStyle(p, { ...clone(def), attrs: { ...def.attrs, styleId: nid } });
    if (nid !== id) restyle.set(id, nid);
  }
  // a link to a custom show of the deck it came from: to this deck's show of the same name, or none
  const showsOf = (q: Pkg) => new Map(deep(first(xmlOf(q, mainPart(q)), "p:custShowLst"), "p:custShow").map((s) => [s.attrs.id ?? "", s.attrs.name ?? ""]));
  const srcShows = showsOf(clip.src), hereShows = showsOf(p);
  const showFor = (id: string) => { if (sameDeck) return hereShows.has(id) ? id : null; const name = srcShows.get(id); return name === undefined ? null : [...hereShows].find(([, n]) => n === name)?.[0] ?? null; };
  // every relationship the copy names, in its shapes and in their animations (one closure for all of it)
  const timing = [...(clip.anims ?? []).map((a) => a.el), ...(clip.builds ?? [])];
  for (const e of [...chosen, ...timing]) for (const x of [e, ...allEls(e)]) for (const v of Object.values(x.attrs)) {
    const t = untoken(v);
    if (!t || made.has(v)) continue;
    const r = relsOf(clip.src, t.owner).find((rr) => rr.id === t.id);
    if (!r || (!r.external && !has(clip.src, r.part))) { made.set(v, null); continue; }
    let to = r.part;
    if (!r.external) {
      // a chart pasted again is a chart of its own, with its workbook (SmartArt with its drawing)
      if (owned(r.type)) { [p, to] = copyInto(clip.src, r.part, p, seen); p = innerRels(clip.src, t.owner, p, part, to, seen); }
      else if (!sameDeck || !has(p, r.part)) {
        // from another deck, or one of this deck's that's gone since the copy (an undo took it away): pictures and media
        // come along as files of this one; a link to a slide that isn't there can't
        if (!MEDIA.test(r.type)) { made.set(v, null); continue; }
        [p, to] = copyInto(clip.src, r.part, p, seen);
      }
    }
    const [np, id] = addRel(p, part, r.type, r.external ? r.target : to, r.external);
    p = np; made.set(v, id);
  }
  let keys: string[] = [];
  p = edit(p, part, (slide) => {
    const nextId = idMaker(p, part, slide), ids = new Map<string, string>(); // one id map for all of them: connectors follow
    const tree = treeOf(slide);
    const added = chosen.map((e0, n) => {
      // a placeholder this slide's layout has nothing for becomes a shape of its own: its copy with everything it
      // inherited written in (copyShapes), then its place in full, then without its p:ph, in every form
      const lose = loses[n], e = clone(e0);
      // a link to a slide that has nowhere to go here: the words stay, the link goes
      const drop = (x: X) => { x.kids = x.kids.filter((k) => !isX(k) || !/^a:hlink/.test(k.tag) || ((!k.attrs["r:id"] || made.get(k.attrs["r:id"]) !== null) && showLink(k))); x.kids.forEach((k) => isX(k) && drop(k)); };
      const showLink = (h: X) => { const m = /^ppaction:\/\/customshow\?id=(\d+)(.*)$/.exec(h.attrs.action ?? ""); if (!m) return true; const to = showFor(m[1]); if (to === null) return false; h.attrs.action = `ppaction://customshow?id=${to}${m[2]}`; return true; };
      drop(e);
      for (const t of deep(e, "a:tableStyleId")) { const n = restyle.get(trimS(textIn(t))); if (n) t.kids = [n]; }
      for (const x of [e, ...allEls(e)]) {
        for (const [a, v] of Object.entries(x.attrs)) if (untoken(v)) { const m = made.get(v); if (m) x.attrs[a] = m; else throw new Error("Part of this didn't come with it (a chart, picture or object it needs), so it wasn't pasted."); }
        if (isIdEl(x)) { const old = x.attrs.id ?? ""; if (!ids.has(old)) ids.set(old, String(nextId())); x.attrs.id = ids.get(old)!; x.kids = x.kids.filter((k) => !isX(k) || k.tag !== "a:extLst"); }
      }
      if (lose && !hasOwnPlace(e) && clip.boxes?.[n]) givePlace(e, clip.boxes[n]!);
      for (const one of formsOf(e)) {
        const ph = phOfForm(one);
        if (lose && ph) { const nvPr = first(nvOf(one)!, "p:nvPr")!; nvPr.kids = nvPr.kids.filter((k) => k !== ph); }
        const off = first(xfrmOfForm(one), "a:off");
        if (off && (dx || dy)) { off.attrs.x = String(Number(off.attrs.x) + emu(dx)); off.attrs.y = String(Number(off.attrs.y) + emu(dy)); }
      }
      return e;
    });
    reconnect(added, ids);
    insertShapes(tree, added);
    addAnims(slide, (clip.anims ?? []).flatMap((a) => { const e = remade(a.el, made); return e ? [{ ...a, el: e }] : []; }), (clip.builds ?? []).flatMap((b) => { const e = remade(b, made); return e ? [e] : []; }), ids);
    keys = added.map((e) => keyOf(tree, e));
  });
  return [p, keys];
}
/** A copied effect (or build entry) with every relationship id in it made here (`made`, by token). A sound that couldn't
 *  come along goes with its media node (the effect plays without it, and a list that leaves empty goes too); an effect
 *  naming anything else that couldn't is left out (null). */
function remade(x: X, made: Map<string, string | null>): X | null {
  const c = clone(x);
  const walk = (e: X, path: X[]): boolean => {
    for (const [a, v] of Object.entries(e.attrs)) {
      if (!untoken(v)) continue;
      const m = made.get(v);
      if (m) { e.attrs[a] = m; continue; }
      const up = [...path, e], i = up.findLastIndex((n) => n.tag === "p:audio" || n.tag === "p:video");
      if (i <= 0) return false;
      const list = up[i - 1];
      list.kids = list.kids.filter((k) => k !== up[i]);
      if (!elsOf(list).length && i >= 2) up[i - 2].kids = up[i - 2].kids.filter((k) => k !== list);
      return true;
    }
    return elsOf(e).every((k) => walk(k, [...path, e]));
  };
  return walk(c, []) ? c : null;
}
/** The relationship attributes in a copy not held as tokens (each one must be: copyShapes holds every one it copies,
 *  in the shapes, in what placeholders inherit and in their animations). */
export function looseRels(clip: Clip): string[] {
  const all = [...clip.els, ...(clip.own ?? []).filter((x): x is X => !!x), ...(clip.anims ?? []).map((a) => a.el), ...(clip.builds ?? [])];
  return all.flatMap((e) => [e, ...allEls(e)]).flatMap((x) => Object.entries(x.attrs).filter(([a, v]) => v && isRelAttr(x.tag, a) && !v.startsWith(TOKEN)).map(([a, v]) => `${x.tag} ${a}="${v}"`));
}
/** Put shapes into a shape tree (a slide's, or a group's) where the schema has them: before its p:extLst, which stays
 *  last; at `at` when that's given and comes before it. */
export function insertShapes(tree: X, shapes: X[], at?: number) {
  const ext = tree.kids.findIndex((k) => isX(k) && k.tag === "p:extLst");
  const i = at !== undefined && (ext < 0 || at <= ext) ? at : ext >= 0 ? ext : tree.kids.length;
  tree.kids.splice(i, 0, ...shapes);
}

/** A picture into an empty picture placeholder: the placeholder becomes a picture that keeps its place (and its link to
 *  the layout), cropped to fill it the way PowerPoint fills one. `box` is the placeholder's size, `img` the picture's. */
export function fillPlaceholder(pkg: Pkg, part: string, key: string, bytes: Uint8Array, ext: string, box: { w: number; h: number }, img: { w: number; h: number }): Pkg {
  ext = ext.toLowerCase().replace("jpg", "jpeg");
  const media = freeName(pkg, "ppt/media", "image", ext);
  let p = ensureDefault(withParts(pkg, { [media]: bytes }), ext, IMAGE_CT[ext] ?? "application/octet-stream");
  let rid: string;
  [p, rid] = addRel(p, part, RT.image, media);
  const ba = box.w / Math.max(box.h, 0.01), ia = img.w / Math.max(img.h, 0.01);
  const cut = (f: number) => String(Math.round(f * 100000));
  const crop = ia > ba ? { l: cut((1 - ba / ia) / 2), r: cut((1 - ba / ia) / 2) } : ia < ba ? { t: cut((1 - ia / ba) / 2), b: cut((1 - ia / ba) / 2) } : null;
  return edit(p, part, (slide) => {
    const f = find(slide, key);
    if (!f) return;
    const nv = first(f.el, "p:nvSpPr"), c = first(nv, "p:cNvPr"), ph = at(nv, "p:nvPr", "p:ph");
    const pic = el("p:pic", {}, [
      el("p:nvPicPr", {}, [el("p:cNvPr", { id: c?.attrs.id ?? idMaker(p, part, slide)(), name: (c?.attrs.name ?? "Picture").replace(/\s*Placeholder\s*/, " ").trim() || "Picture" }), el("p:cNvPicPr", {}, [el("a:picLocks", { noGrp: 1, noChangeAspect: 1 })]), el("p:nvPr", {}, ph ? [clone(ph)] : [])]),
      el("p:blipFill", {}, [el("a:blip", { "r:embed": rid }), crop ? el("a:srcRect", crop) : el("a:srcRect"), el("a:stretch", {}, [el("a:fillRect")])]),
      clone(first(f.el, "p:spPr") ?? el("p:spPr")),
    ]);
    f.parent.kids = f.parent.kids.map((k) => (k === f.el ? pic : k));
  });
}

// ── Group and ungroup ────────────────────────────────────
const xfrmEl = xfrmOfForm;
const boxOf = (e: X) => { const xf = xfrmEl(e), off = first(xf, "a:off"), ext = first(xf, "a:ext"); return off && ext ? { x: +off.attrs.x, y: +off.attrs.y, w: +ext.attrs.cx, h: +ext.attrs.cy, rot: Number(xf!.attrs.rot ?? 0) } : null; };
const isPh = (e: X) => !!first(first(nvOf(e) ?? el("x"), "p:nvPr"), "p:ph");
/** Why these shapes can't be grouped (placeholders, tables, shapes without a place of their own), or null. */
export function cantGroup(pkg: Pkg, part: string, keys: string[]): string | null {
  const slide = xmlOf(pkg, part)!;
  const els = keys.map((k) => find(slide, k)?.el);
  if (els.length < 2) return "Pick two or more shapes to group.";
  if (els.some((e) => !e || e.tag === "mc:AlternateContent")) return "One of these shapes can't be grouped here.";
  if (els.some((e) => isPh(e!))) return "Placeholders can't be grouped (PowerPoint doesn't allow it either).";
  if (els.some((e) => e!.tag === "p:graphicFrame" && deep(e!, "a:tbl").length)) return "Tables can't be grouped.";
  if (els.some((e) => !boxOf(e!))) return "One of these shapes has no place of its own.";
  return null;
}
/** Put shapes in a new group where the top one was; the group's frame is exactly around them (no scaling). */
export function groupShapes(pkg: Pkg, part: string, keys: string[]): [Pkg, string] {
  let key = "";
  const next = edit(pkg, part, (slide) => {
    const tree = treeOf(slide), all = elsOf(tree);
    const els = keys.map((k) => all[Number(k)]).filter(Boolean).sort((a, b) => all.indexOf(a) - all.indexOf(b));
    // the frame around them: a turned shape counts with its turned corners
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
    for (const e of els) {
      const bx = boxOf(e)!, a = (bx.rot / 60000) * Math.PI / 180, cx = bx.x + bx.w / 2, cy = bx.y + bx.h / 2;
      const hw = (Math.abs(bx.w * Math.cos(a)) + Math.abs(bx.h * Math.sin(a))) / 2, hh = (Math.abs(bx.w * Math.sin(a)) + Math.abs(bx.h * Math.cos(a))) / 2;
      l = Math.min(l, cx - hw); t = Math.min(t, cy - hh); r = Math.max(r, cx + hw); b = Math.max(b, cy + hh);
    }
    const [x, y, w, h] = [l, t, r - l, b - t].map(Math.round);
    const id = idMaker(pkg, part, slide)();
    const grp = el("p:grpSp", {}, [
      el("p:nvGrpSpPr", {}, [el("p:cNvPr", { id, name: `Group ${id - 1}` }), el("p:cNvGrpSpPr"), el("p:nvPr")]),
      el("p:grpSpPr", {}, [el("a:xfrm", {}, [el("a:off", { x, y }), el("a:ext", { cx: w, cy: h }), el("a:chOff", { x, y }), el("a:chExt", { cx: w, cy: h })])]),
      ...els,
    ]);
    const at0 = tree.kids.indexOf(els[els.length - 1]);
    tree.kids = tree.kids.filter((k) => !isX(k) || !els.includes(k));
    tree.kids.splice(Math.min(at0 - (els.length - 1), tree.kids.length), 0, grp);
    key = String(elsOf(tree).indexOf(grp));
  });
  return [next, key];
}
/** Take a group apart: its shapes go back on the slide where they're drawn now (its scale, turn and flips applied). */
export function ungroupShapes(pkg: Pkg, part: string, key: string): [Pkg, string[]] {
  idMaker(pkg, part, xmlOf(pkg, part)!); // the group's id, going now, counts as given: a new shape never takes it
  let keys: string[] = [];
  const next = edit(pkg, part, (slide) => {
    const tree = treeOf(slide), g = elsOf(tree)[Number(key)];
    if (!g || g.tag !== "p:grpSp") return;
    const gx = at(g, "p:grpSpPr", "a:xfrm"), off = first(gx, "a:off"), ext = first(gx, "a:ext"), cho = first(gx, "a:chOff"), che = first(gx, "a:chExt");
    const G = { x: +(off?.attrs.x ?? 0), y: +(off?.attrs.y ?? 0), w: +(ext?.attrs.cx ?? 0), h: +(ext?.attrs.cy ?? 0) };
    const C = { x: +(cho?.attrs.x ?? G.x), y: +(cho?.attrs.y ?? G.y), w: +(che?.attrs.cx ?? G.w) || G.w, h: +(che?.attrs.cy ?? G.h) || G.h };
    const sx = C.w ? G.w / C.w : 1, sy = C.h ? G.h / C.h : 1, rot = Number(gx?.attrs.rot ?? 0), fh = on(gx?.attrs.flipH), fv = on(gx?.attrs.flipV);
    const a = (rot / 60000) * Math.PI / 180, gcx = G.x + G.w / 2, gcy = G.y + G.h / 2;
    const kids = elsOf(g).filter((k) => k.tag !== "p:nvGrpSpPr" && k.tag !== "p:grpSpPr" && k.tag !== "p:extLst");
    // what the children took from the group goes into each of them: "the group's fill" (a:grpFill) becomes that fill,
    // and the group's effects (its shadow) go onto each child that has none of its own. A group inside another keeps
    // a:grpFill when this group's own fill was the outer group's, which is still its parent.
    const gpr = first(g, "p:grpSpPr"), gFill = elsOf(gpr).find((k) => SP_FILLS.includes(k.tag)), gFx = first(gpr, "a:effectLst") ?? first(gpr, "a:effectDag");
    for (const k of kids) for (const one of formsOf(k)) {
      const pr = prOf(one), order = one.tag === "p:grpSp" ? GRPSPPR_ORDER : SPPR_ORDER;
      if (!pr) continue;
      const f = elsOf(pr).find((x) => SP_FILLS.includes(x.tag));
      if (f?.tag === "a:grpFill" && gFill?.tag !== "a:grpFill") { pr.kids = pr.kids.filter((x) => x !== f); put(pr, gFill ? clone(gFill) : el("a:noFill"), order); }
      const effRef = Number(at(one, "p:style", "a:effectRef")?.attrs.idx ?? 0);
      if (gFx && elsOf(gFx).length && !first(pr, "a:effectLst") && !first(pr, "a:effectDag") && !effRef) put(pr, clone(gFx), order);
    }
    // a child written in two forms (mc:AlternateContent) moves in every form it's written in
    for (const k of kids.flatMap(formsOf)) {
      const bx = boxOf(k);
      if (!bx) continue;
      // the child's centre in the group's frame, then flipped and turned with it
      let cx = G.x + (bx.x + bx.w / 2 - C.x) * sx, cy = G.y + (bx.y + bx.h / 2 - C.y) * sy;
      if (fh) cx = 2 * gcx - cx;
      if (fv) cy = 2 * gcy - cy;
      const dx = cx - gcx, dy = cy - gcy;
      cx = gcx + dx * Math.cos(a) - dy * Math.sin(a); cy = gcy + dx * Math.sin(a) + dy * Math.cos(a);
      const w = bx.w * sx, h = bx.h * sy;
      const xf = xfrmEl(k)!;
      first(xf, "a:off")!.attrs = { x: String(Math.round(cx - w / 2)), y: String(Math.round(cy - h / 2)) };
      first(xf, "a:ext")!.attrs = { cx: String(Math.round(w)), cy: String(Math.round(h)) };
      // a mirror turns the child's own rotation the other way (a group inside keeps its child frame; its size scales)
      const r = (((((fh !== fv) ? -bx.rot : bx.rot) + rot) % 21600000) + 21600000) % 21600000;
      if (r) xf.attrs.rot = String(r); else delete xf.attrs.rot;
      if (fh) { if (on(xf.attrs.flipH)) delete xf.attrs.flipH; else xf.attrs.flipH = "1"; }
      if (fv) { if (on(xf.attrs.flipV)) delete xf.attrs.flipV; else xf.attrs.flipV = "1"; }
      const { rot: rr, flipH: h1, flipV: v1, ...rest } = xf.attrs;
      xf.attrs = { ...(rr ? { rot: rr } : {}), ...(h1 ? { flipH: h1 } : {}), ...(v1 ? { flipV: v1 } : {}), ...rest };
    }
    const at0 = tree.kids.indexOf(g);
    tree.kids.splice(at0, 1, ...kids);
    // the group's id is gone: its animations go with it, as PowerPoint does when it ungroups (its children keep theirs)
    const gid = first(first(g, "p:nvGrpSpPr"), "p:cNvPr")?.attrs.id;
    if (gid) dropAnimations(slide, new Set([gid]));
    keys = kids.map((k) => String(elsOf(tree).indexOf(k)));
  });
  return [next, keys];
}
const on = (v: string | undefined) => v === "1" || v === "true";

// ── Pictures and text boxes: the smaller settings ────────
/** Swap a picture for another one: same place and size, the new one cropped to fill the same frame. */
export function replacePicture(pkg: Pkg, part: string, key: string, bytes: Uint8Array, ext: string, box: { w: number; h: number }, img: { w: number; h: number }): Pkg {
  ext = ext.toLowerCase().replace("jpg", "jpeg");
  const media = freeName(pkg, "ppt/media", "image", ext);
  let p = ensureDefault(withParts(pkg, { [media]: bytes }), ext, IMAGE_CT[ext] ?? "application/octet-stream");
  let rid: string;
  [p, rid] = addRel(p, part, RT.image, media);
  const ba = box.w / Math.max(box.h, 0.01), ia = img.w / Math.max(img.h, 0.01), cut = (f: number) => String(Math.round(f * 100000));
  const crop = ia > ba ? { l: cut((1 - ba / ia) / 2), r: cut((1 - ba / ia) / 2) } : ia < ba ? { t: cut((1 - ia / ba) / 2), b: cut((1 - ia / ba) / 2) } : {};
  return edit(p, part, (slide) => {
    const f = find(slide, key), bf = f && first(f.el, "p:blipFill"), blip = first(bf, "a:blip");
    if (!bf || !blip) return;
    blip.attrs["r:embed"] = rid;
    delete blip.attrs["r:link"];
    blip.kids = []; // its adjustments and extensions (an SVG version, say) belonged to the old picture
    bf.kids = bf.kids.map((k) => (isX(k) && k.tag === "a:srcRect" ? el("a:srcRect", crop) : k));
    if (!first(bf, "a:srcRect")) bf.kids.splice(bf.kids.indexOf(blip) + 1, 0, el("a:srcRect", crop));
  });
}
/** A shape's description for screen readers (alt text: cNvPr descr). */
export function setAltText(pkg: Pkg, part: string, key: string, text: string): Pkg {
  return edit(pkg, part, (slide) => {
    const f = find(slide, key);
    // every form of the shape says the same (one written in mc:AlternateContent is one shape)
    for (const c of f ? formsOf(f.el).map(cNvPrOf) : []) if (c) { if (text.trim()) c.attrs.descr = text.trim(); else delete c.attrs.descr; }
  });
}
/** How a text box fits its words: "none" (leave them), "shrink" (smaller text, normAutofit), "grow" (taller box, spAutoFit). */
export function setAutofit(pkg: Pkg, part: string, key: string, how: "none" | "shrink" | "grow"): Pkg {
  return setBodyPr(pkg, part, key, (b) => {
    b.kids = b.kids.filter((k) => !isX(k) || !["a:noAutofit", "a:normAutofit", "a:spAutoFit"].includes(k.tag));
    put(b, el(how === "none" ? "a:noAutofit" : how === "shrink" ? "a:normAutofit" : "a:spAutoFit"), ["a:prstTxWarp", "a:noAutofit", "a:normAutofit", "a:spAutoFit", "a:scene3d", "a:sp3d", "a:flatTx", "a:extLst"]);
  });
}
