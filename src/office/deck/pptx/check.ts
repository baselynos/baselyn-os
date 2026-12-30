// The last look before a .pptx is saved: anything wrong that an edit brought in refuses the save with a plain message,
// and nothing is written (the file on disk stays as it was). The checks:
//  (a) every part written or changed is well-formed XML with every prefix declared in scope (src/office/xml-check.ts,
//      shared with Documents), and every r:id it uses is one of its own relationships;
//  (b) the package holds together: every relationship's target is there; every part has a content type; the slide
//      list's ids are unique, at least 256, and each reaches a slide; each slide has one layout; each notes page points
//      back at its slide, which points at it; no slide or notes page is left over outside the deck;
//  (c) every shape an animation or a build names (p:spTgt, p:inkTgt, p:bldP, p:bldDgm, p:bldOleChart, p:bldGraphic)
//      is a shape on that slide, every time node a condition names (p:tn) is in its timing, and a node's end sync
//      (p:endSync) names one inside it: PowerPoint needs each target to be there; the slide's shapes have one id each (every form of one in mc:AlternateContent the same, ink's
//      p14:cNvPr too) and hold only what the schema lets them, in its order (native ink: [MS-PPTX]);
//  (d) comments hold together; (e) every attribute value an edit wrote is one its schema type allows (valueProblems);
//  (f) a chart part holds together (chartProblems: its elements in the schema's order, every series' idx and order its
//      own, each cache's points inside its count, numbers in a number cache, every axis a group names there and every
//      axis crossing another, a reference that names a sheet one rectangle of it), and its embedded workbook is a
//      package a reader opens whose tables' ranges are ranges their columns fill (workbookFaults; the workbook's own
//      save checks ran when the chart edit wrote it: chart-edit.ts).
// A problem the opened file already had (PowerPoint and other programs save odd things) isn't held against the edit:
// only new ones refuse a save. Pure.
import { strFromU8, unzipSync } from "fflate";
import { checkXml } from "../../xml-check.ts";
import { CT, NS, RT, bytesOf, contentType, has, mainPart, names, relsOf, sameType, savePkg, slideRefs, xmlOf, type Pkg } from "./pkg.ts";
import { at, deep, elsOf, every, first, isX, parse, textIn, trimS, uriOf, type X } from "./xml.ts";
import { CT_AUTHORS, CT_COMMENTS, RT_AUTHORS, RT_COMMENTS, authors } from "./comments.ts";
import { AXES, AX_ORDER, CHART_ORDER, DLBLS_ORDER, DLBL_ORDER, DPT_ORDER, GROUP_ORDER, LEGEND_ORDER, MANY, MARKER_ORDER, NO_AXES, PLOT_TAIL, SERIES_OF, SER_ORDER, SPACE_ORDER, TITLE_ORDER } from "./chart-schema.ts";
const CT_CHART = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";

const R_NS = new Set([NS.r, "http://purl.oclc.org/ooxml/officeDocument/relationships"]);
const isXmlPart = (p: Pkg, n: string) => /\.(xml|rels)$/i.test(n) || /[+/]xml$/.test(contentType(p, n) ?? "");
const ownerOfRels = (rels: string) => { const m = /^(.*?)_rels\/(.+)\.rels$/.exec(rels); return m ? `${m[1]}${m[2]}` : null; };
const asOpened = (p: Pkg): Pkg => ({ base: p.base, over: {} });

/** Every problem with how the package holds together, each as a plain sentence (the same problem, the same words). */
export function packageProblems(p: Pkg): string[] {
  const out: string[] = [];
  const all = names(p).filter((n) => !n.endsWith("/")), set = new Set(all); // a zip's folder entries aren't parts
  for (const n of all) if (n !== "[Content_Types].xml" && !contentType(p, n)) out.push(`${n} has no content type`);
  // every internal relationship's target is there
  for (const rn of all.filter((n) => n.endsWith(".rels"))) {
    const owner = ownerOfRels(rn);
    if (owner === null || (owner && !set.has(owner))) continue;
    const rels = owner ? relsOf(p, owner) : every(xmlOf(p, rn), "Relationship").map((r) => ({ id: r.attrs.Id ?? "", external: r.attrs.TargetMode === "External", part: (r.attrs.Target ?? "").replace(/^\/+/, "") }));
    for (const r of rels) if (!r.external && r.part && !set.has(r.part)) out.push(`${owner || "the package"} points at ${r.part}, which isn't there (${r.id})`);
  }
  // the slide list
  const main = mainPart(p), presRels = relsOf(p, main), ids = new Set<string>(), listed = new Set<string>();
  for (const s of every(first(xmlOf(p, main), "p:sldIdLst"), "p:sldId")) {
    const id = s.attrs.id ?? "", n = Number(id);
    if (ids.has(id)) out.push(`two slides share the id ${id}`);
    ids.add(id);
    if (!(Number.isInteger(n) && n >= 256 && n < 2147483648)) out.push(`a slide has the id ${id} (slide ids start at 256)`);
    const rel = presRels.find((r) => r.id === s.attrs["r:id"]);
    if (!rel || !sameType(rel.type, RT.slide) || !has(p, rel.part)) out.push(`the slide with id ${id} doesn't reach a slide`);
    else listed.add(rel.part);
  }
  // slides: in the list, one layout each; notes pages: pointing back at their slide, which points at them
  const notesOf = new Map<string, string[]>();
  for (const n of all) {
    const ct = contentType(p, n);
    if (ct === CT.slide) {
      if (!listed.has(n)) out.push(`${n} isn't in the slide list`);
      const layouts = relsOf(p, n).filter((r) => sameType(r.type, RT.layout));
      if (layouts.length !== 1) out.push(`${n} has ${layouts.length} layouts (a slide has one)`);
      for (const r of relsOf(p, n)) if (sameType(r.type, RT.notes)) notesOf.set(r.part, [...(notesOf.get(r.part) ?? []), n]);
    }
  }
  // comments: each comment part one slide's, the authors part the presentation's (one at most), ids unique in the deck
  const cmOwners = new Map<string, number>();
  for (const n of all) if (contentType(p, n) === CT.slide) for (const r of relsOf(p, n)) if (r.type === RT_COMMENTS) cmOwners.set(r.part, (cmOwners.get(r.part) ?? 0) + 1);
  const cmIds = new Map<string, string>();
  for (const n of all.filter((x) => contentType(p, x) === CT_COMMENTS)) {
    const k = cmOwners.get(n) ?? 0;
    if (k !== 1) out.push(k ? `the comment part ${n} is shared by ${k} slides` : `the comment part ${n} belongs to no slide`);
    for (const e of [...deep(xmlOf(p, n), "p188:cm"), ...deep(xmlOf(p, n), "p188:reply")]) { const id = e.attrs.id ?? ""; if (cmIds.has(id) && cmIds.get(id) !== n) out.push(`the comment id ${id} is in both ${cmIds.get(id)} and ${n}`); cmIds.set(id, n); }
  }
  const au = all.filter((x) => contentType(p, x) === CT_AUTHORS);
  if (au.length > 1) out.push(`the deck has ${au.length} authors parts (it may have one)`);
  for (const n of au) if (!relsOf(p, main).some((r) => r.type === RT_AUTHORS && r.part === n)) out.push(`the authors part ${n} isn't named from the presentation`);
  for (const n of all) {
    if (contentType(p, n) !== CT.notes) continue;
    const back = relsOf(p, n).filter((r) => sameType(r.type, RT.slide));
    const claimed = notesOf.get(n) ?? [];
    if (!claimed.length) out.push(`the notes page ${n} belongs to no slide`);
    else if (claimed.length > 1) out.push(`the notes page ${n} is shared by ${claimed.length} slides`);
    else if (back.length !== 1 || back[0].part !== claimed[0]) out.push(`the notes page ${n} doesn't point back at its slide ${claimed[0]}`);
  }
  return out;
}

// ── Relationship ids, wherever they are: the one table ──
// An attribute names a relationship when it's in the relationships namespace, under whatever prefix the part binds to
// it (r:id, r:embed, r:link, r:pict, r:dm / lo / qs / cs, p14:media's r:embed, a14's image layers…: [ISO/IEC 29500-1],
// [MS-PPTX]), and in two places outside it: VML's o:relid (the office namespace's), and SmartArt's
// dsp:dataModelExt/@relId ([MS-ODRAWXML]), which sits in the diagram's data part but names a relationship of the part
// that refers to that data (the slide), the one to its saved drawing. Copy and paste (edit.ts) make every one of them
// again from the part that owns it, and the check before a save looks at every one.
const O_NS = "urn:schemas-microsoft-com:office:office";
/** Whether attribute `a` of element `tag` names a relationship: by its namespace (each prefix stands for one, xml.ts). */
export const relAttr = (tag: string, a: string): boolean => {
  const i = a.indexOf(":");
  if (i <= 0) return tag === "dsp:dataModelExt" && a === "relId";
  const u = uriOf(a.slice(0, i)) ?? "";
  return R_NS.has(u) || (u === O_NS && a.slice(i + 1) === "relid");
};
/** The relationship ids a part uses that aren't among its relationships (`attr="value"` each; an empty one is allowed):
 *  every attribute of the table above. (SmartArt's dsp:dataModelExt/@relId belongs to the slide that refers to the
 *  data: diagramRefs.) */
export function danglingRids(p: Pkg, part: string): string[] {
  const x = xmlOf(p, part);
  if (!x) return [];
  const ids = new Set(relsOf(p, part).map((r) => r.id)), out: string[] = [];
  for (const e of [x, ...deepAll(x)]) for (const [k, v] of Object.entries(e.attrs)) if (k.includes(":") && relAttr(e.tag, k) && v && !ids.has(v)) out.push(`${k}="${v}"`);
  return out;
}
const deepAll = (x: X): X[] => x.kids.flatMap((k) => (isX(k) ? [k, ...deepAll(k)] : []));
/** SmartArt on a slide whose data names its saved drawing by an id the slide has no relationship for (the drawing a
 *  diagram is drawn from: [MS-ODRAWXML] dsp:dataModelExt/@relId, a relationship of the slide, not of the data part). */
export function diagramRefs(p: Pkg, part: string): string[] {
  const x = xmlOf(p, part), out: string[] = [];
  if (!x) return out;
  const rels = relsOf(p, part), ids = new Set(rels.map((r) => r.id));
  for (const d of deep(x, "dgm:relIds")) {
    const r = rels.find((rr) => rr.id === d.attrs["r:dm"]), data = r && !r.external ? xmlOf(p, r.part) : undefined;
    for (const e of deep(data, "dsp:dataModelExt")) if (e.attrs.relId && !ids.has(e.attrs.relId)) out.push(`dsp:dataModelExt relId="${e.attrs.relId}"`);
  }
  return out;
}

// what in a slide's timing names a shape: the targets of its animations and its build list
const SHAPE_REFS = new Set(["p:spTgt", "p:inkTgt", "p:bldP", "p:bldDgm", "p:bldOleChart", "p:bldGraphic"]);
const idsOn = (x: X) => new Set([...deep(first(x, "p:cSld"), "p:cNvPr"), ...deep(first(x, "p:cSld"), "p14:cNvPr")].map((c) => c.attrs.id));
/** The shapes a part's animations and builds name that aren't on it (`p:spTgt spid="14"` each). */
export function danglingShapeRefs(p: Pkg, part: string): string[] {
  const x = xmlOf(p, part), timings = x ? deep(x, "p:timing") : [];
  if (!timings.length) return [];
  const ids = idsOn(x!), out: string[] = [];
  const walk = (e: X) => { if (SHAPE_REFS.has(e.tag) && e.attrs.spid !== undefined && !ids.has(e.attrs.spid)) out.push(`${e.tag} spid="${e.attrs.spid}"`); for (const k of e.kids) if (isX(k)) walk(k); };
  for (const t of timings) walk(t);
  return out;
}
/** What in a part's timing names a time node that isn't there (a condition's p:tn: "when node 10 ends"), and two time
 *  nodes with one id: every p:tn val must be the id of a p:cTn in the same timing ([ISO/IEC 29500-1] 19.5.86). */
export function danglingTimeRefs(p: Pkg, part: string): string[] {
  const x = xmlOf(p, part), out: string[] = [];
  for (const t of x ? deep(x, "p:timing") : []) {
    // (a time node may have no id: PowerPoint writes an effect's sound so, its node started from the effect's own)
    const ids = deep(t, "p:cTn").map((c) => c.attrs.id).filter((id) => id !== undefined), have = new Set(ids);
    if (have.size < ids.length) { const seen = new Set<string | undefined>(); for (const id of ids) { if (seen.has(id)) out.push(`two time nodes have the id ${id}`); seen.add(id); } }
    for (const tn of deep(t, "p:tn")) if (!have.has(tn.attrs.val)) out.push(`p:tn val="${tn.attrs.val}"`);
    // a node's end sync names a node inside it (its end is when one of its own ends): one naming a node elsewhere is
    // what a copy that didn't renumber it would leave
    const walk = (e: X) => {
      if (e.tag === "p:cTn") for (const es of elsOf(e).filter((k) => k.tag === "p:endSync")) {
        const inside = new Set(deep(e, "p:cTn").map((c) => c.attrs.id));
        for (const tn of deep(es, "p:tn")) if (have.has(tn.attrs.val) && !inside.has(tn.attrs.val)) out.push(`the end sync of time node ${e.attrs.id ?? "(no id)"} names node ${tn.attrs.val}, which isn't inside it`);
      }
      for (const k of elsOf(e)) walk(k);
    };
    walk(t);
  }
  return out;
}

// ── The shapes on a slide, against the schema ──
// Each shape element's children, in order: a slot is one child (or one of a choice), `need` must be there, `many` may
// repeat. From PresentationML's CT_Shape, CT_Picture, CT_Connector, CT_GroupShape, CT_GraphicalObjectFrame and their
// non-visual parts ([ISO/IEC 29500-1] 19.3.1), DrawingML's CT_ShapeProperties, CT_GroupShapeProperties, CT_Transform2D
// and CT_GroupTransform2D (20.1), and native ink's p:contentPart with its p14 parts ([MS-PPTX] 2.3).
type Slot = { tags: string[]; need?: boolean; many?: boolean };
const S = (tags: string | string[], o: { need?: boolean; many?: boolean } = {}): Slot => ({ tags: typeof tags === "string" ? [tags] : tags, ...o });
const SHAPE_KIDS = ["p:sp", "p:grpSp", "p:graphicFrame", "p:cxnSp", "p:pic", "p:contentPart", "mc:AlternateContent"];
const FILL = ["a:noFill", "a:solidFill", "a:gradFill", "a:blipFill", "a:pattFill", "a:grpFill"], EFFECT = ["a:effectLst", "a:effectDag"];
const NV = (tag: string, cnv: string, pre = "p") => [S(`${pre}:cNvPr`, { need: true }), S(cnv, { need: true }), S(`${pre}:nvPr`, { need: true })];
const MODEL: Record<string, Slot[]> = {
  "p:sp": [S("p:nvSpPr", { need: true }), S("p:spPr", { need: true }), S("p:style"), S("p:txBody"), S("p:extLst")],
  "p:pic": [S("p:nvPicPr", { need: true }), S("p:blipFill", { need: true }), S("p:spPr", { need: true }), S("p:style"), S("p:extLst")],
  "p:cxnSp": [S("p:nvCxnSpPr", { need: true }), S("p:spPr", { need: true }), S("p:style"), S("p:extLst")],
  "p:grpSp": [S("p:nvGrpSpPr", { need: true }), S("p:grpSpPr", { need: true }), S(SHAPE_KIDS, { many: true }), S("p:extLst")],
  "p:graphicFrame": [S("p:nvGraphicFramePr", { need: true }), S("p:xfrm", { need: true }), S("a:graphic", { need: true }), S("p:extLst")],
  "p:contentPart": [S("p14:nvContentPartPr"), S("p14:xfrm"), S(["p14:extLst", "p:extLst"])],
  "p:nvSpPr": NV("p:nvSpPr", "p:cNvSpPr"), "p:nvPicPr": NV("p:nvPicPr", "p:cNvPicPr"), "p:nvCxnSpPr": NV("p:nvCxnSpPr", "p:cNvCxnSpPr"),
  "p:nvGrpSpPr": NV("p:nvGrpSpPr", "p:cNvGrpSpPr"), "p:nvGraphicFramePr": NV("p:nvGraphicFramePr", "p:cNvGraphicFramePr"),
  "p14:nvContentPartPr": NV("p14:nvContentPartPr", "p14:cNvContentPartPr", "p14"),
  "p:spPr": [S("a:xfrm"), S(["a:custGeom", "a:prstGeom"]), S(FILL), S("a:ln"), S(EFFECT), S("a:scene3d"), S("a:sp3d"), S("a:extLst")],
  "p:grpSpPr": [S("a:xfrm"), S(FILL), S(EFFECT), S("a:scene3d"), S("a:extLst")],
  "a:xfrm": [S("a:off"), S("a:ext"), S("a:chOff"), S("a:chExt")], // a group's has the child frame too (CT_GroupTransform2D)
  "p:xfrm": [S("a:off"), S("a:ext")], "p14:xfrm": [S("a:off"), S("a:ext")],
  "p:cNvPr": [S("a:hlinkClick"), S("a:hlinkHover"), S("a:extLst")], "p14:cNvPr": [S("a:hlinkClick"), S("a:hlinkHover"), S("a:extLst")],
};
/** Where `e`'s children break its content model, if it has one here (mc:AlternateContent may stand anywhere). */
function shapeModelProblems(e: X, part: string, out: string[]) {
  const slots = MODEL[e.tag];
  if (slots) {
    let at = 0, last = -1;
    for (const k of e.kids) {
      if (!isX(k) || k.tag === "mc:AlternateContent") continue;
      let i = at;
      while (i < slots.length && !slots[i].tags.includes(k.tag)) i++;
      if (i === slots.length) { out.push(`${e.tag} on ${part} holds ${k.tag} where it can't`); continue; }
      if (i === last && !slots[i].many) out.push(`${e.tag} on ${part} holds two ${k.tag}`);
      for (let j = at; j < i; j++) if (slots[j].need) out.push(`${e.tag} on ${part} has no ${slots[j].tags.join(" or ")}`);
      at = i; last = i; if (!slots[i].many) at = i + 1;
    }
    for (let j = at; j < slots.length; j++) if (slots[j].need && j !== last) out.push(`${e.tag} on ${part} has no ${slots[j].tags.join(" or ")}`);
  }
  // into its parts (a group's shapes are walked as shapes, by shapeProblems)
  for (const k of e.kids) if (isX(k) && !SHAPE_KIDS.includes(k.tag) && k.tag !== "p:txBody" && k.tag !== "a:graphic" && k.tag !== "p:style") shapeModelProblems(k, part, out);
}
/** The shapes on a slide: two shapes with one id (every form counted, ink's p14:cNvPr too), a shape whose forms (in
 *  mc:AlternateContent) disagree on its id, and anything that breaks a shape element's content model. */
export function shapeProblems(p: Pkg, part: string): string[] {
  const x = xmlOf(p, part), tree = at(x, "p:cSld", "p:spTree"), out: string[] = [];
  if (!tree) return out;
  const seen = new Set<string>();
  const nvOf = (one: X) => (one.tag === "p:contentPart" ? at(one, "p14:nvContentPartPr", "p14:cNvPr") : at(elsOf(one).find((k) => /^p:nv/.test(k.tag)), "p:cNvPr"));
  // ids: each shape once (a group's shapes in the form drawn, model.ts); the content model: every form, every shape
  const walk = (parent: X, ids: boolean) => {
    for (const e of elsOf(parent)) {
      if (!SHAPE_KIDS.includes(e.tag)) continue;
      const forms = e.tag === "mc:AlternateContent" ? elsOf(e).flatMap(elsOf) : [e];
      const drawn = e.tag === "mc:AlternateContent" ? elsOf(first(e, "mc:Fallback"))[0] ?? elsOf(first(e, "mc:Choice"))[0] : e;
      if (ids) {
        const own = [...new Set(forms.map((f) => nvOf(f)?.attrs.id).filter((id): id is string => id !== undefined))];
        if (own.length > 1) out.push(`a shape on ${part} has the ids ${own.join(" and ")} in its different forms`);
        for (const id of own.slice(0, 1)) { if (seen.has(id)) out.push(`two shapes on ${part} have the id ${id}`); seen.add(id); }
      }
      for (const f of forms) { shapeModelProblems(f, part, out); if (f.tag === "p:grpSp") walk(f, ids && f === drawn); }
    }
  };
  walk(tree, true);
  return out;
}
// ── Comments ([MS-PPTX] 2.1.2, 2.1.5, 2.16): a comment part named from its slide by a relationship and by the slide's
// p188:commentRel, every comment and reply with a GUID of its own and an author the authors part lists, anchored, and
// naming its own slide; the authors part's authors each with a GUID of their own, a name, a user and a provider ──
const GUID = /^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$/;
const ANCHORS = new Set(["pc:sldMkLst", "ac:deMkLst", "ac:txMkLst", "p188:unknownAnchor"]);
/** What's wrong with the comments a part holds or names: a slide's comment relationships, a comment part, the authors part. */
export function commentProblems(p: Pkg, n: string): string[] {
  const ct = contentType(p, n), out: string[] = [];
  if (ct === CT.slide) {
    const rels = relsOf(p, n).filter((r) => r.type === RT_COMMENTS), named = deep(first(xmlOf(p, n), "p:extLst"), "p188:commentRel").map((c) => c.attrs["r:id"] ?? "");
    for (const r of rels) if (!named.includes(r.id)) out.push(`${n} has a comment part (${r.part}) its p188:commentRel doesn't name`);
    for (const id of named) if (!rels.some((r) => r.id === id)) out.push(`${n}'s p188:commentRel names ${id}, which isn't one of its comment parts`);
    return out;
  }
  if (ct === CT_AUTHORS) {
    const seen = new Set<string>();
    for (const a of every(xmlOf(p, n), "p188:author")) {
      const id = a.attrs.id ?? "";
      if (!GUID.test(id)) out.push(`an author in ${n} has the id ${id || "(none)"}, not a GUID`);
      else if (seen.has(id)) out.push(`two authors in ${n} share the id ${id}`);
      seen.add(id);
      for (const k of ["name", "userId", "providerId"]) if (a.attrs[k] === undefined) out.push(`an author in ${n} has no ${k}`);
    }
    return out;
  }
  if (ct !== CT_COMMENTS) return out;
  const x = xmlOf(p, n);
  if (x?.tag !== "p188:cmLst") return [`${n} isn't a comment list`];
  const slide = names(p).find((s) => contentType(p, s) === CT.slide && relsOf(p, s).some((r) => r.type === RT_COMMENTS && r.part === n)) ?? n;
  const sid = slideRefs(p).find((s) => s.part === slide)?.id, who = authors(p), seen = new Set<string>();
  for (const cm of every(x, "p188:cm")) {
    for (const e of [cm, ...every(first(cm, "p188:replyLst"), "p188:reply")]) {
      const id = e.attrs.id ?? "", by = e.attrs.authorId ?? "";
      if (!GUID.test(id)) out.push(`a comment on ${slide} has the id ${id || "(none)"}, not a GUID`);
      else if (seen.has(id)) out.push(`two comments on ${slide} share the id ${id}`);
      seen.add(id);
      if (!who.has(by)) out.push(`a comment on ${slide} is by an author the authors part doesn't list (${by || "none"})`);
      if (!e.attrs.created) out.push(`a comment on ${slide} doesn't say when it was written`);
      if (e.attrs.status !== undefined && !["active", "resolved", "closed"].includes(e.attrs.status)) out.push(`a comment on ${slide} has the status ${e.attrs.status}`);
    }
    const mk = elsOf(cm)[0];
    if (!mk || !ANCHORS.has(mk.tag)) { out.push(`a comment on ${slide} isn't anchored to anything`); continue; }
    for (const s of deep(mk, "pc:sldMk")) if (sid !== undefined && s.attrs.sldId !== sid) out.push(`a comment on ${slide} names slide ${s.attrs.sldId}, not its own (${sid})`);
  }
  return out;
}
// ── Attribute values, against their schema types ──
// PowerPoint repairs a file whose attribute values its schema's simple types don't allow (an a:srgbClr val="ACCENT2":
// ST_HexColorRGB is six hex digits). So every value an edit writes is checked against its type: DrawingML's colours and
// their transforms, places and sizes, lines, text, tables and crops ([ISO/IEC 29500-1] 20.1, 21.1, Transitional: a
// percentage may be a number or a "50%" string, a coordinate a number or a universal measure), PresentationML's shape
// ids and timing (19.3, 19.5), and comments' times ([MS-PPTX] 2.16). Read by the prefixes the parser gives every namespace (xml.ts).
type VType = { ok: (v: string) => boolean; what: string };
const INT = /^-?\d+$/, UINT = /^\d+$/, num = (lo: number, hi: number) => (v: string) => INT.test(v) && Number(v) >= lo && Number(v) <= hi;
const oneOf = (what: string, xs: string) => { const set = new Set(xs.split(" ")); return { ok: (v: string) => set.has(v), what }; };
const T: Record<string, VType> = {
  hex: { ok: (v) => /^[0-9A-Fa-f]{6}$/.test(v), what: "a colour of six hex digits" },
  bool: { ok: (v) => /^(true|false|1|0)$/.test(v), what: "true or false" },
  coord: { ok: (v) => num(-27273042329600, 27273042316900)(v) || /^-?\d+(\.\d+)?(mm|cm|in|pt|pc|pi)$/.test(v), what: "a coordinate" },
  size: { ok: num(0, 27273042316900), what: "a size (a whole number of EMUs, not below 0)" },
  angle: { ok: (v) => INT.test(v), what: "an angle (a whole number of 60,000ths of a degree)" },
  hue: { ok: num(0, 21599999), what: "a hue (0 to 21,599,999)" },
  pct: { ok: (v) => INT.test(v) || /^-?\d+(\.\d+)?%$/.test(v), what: "a percentage" },
  font: { ok: num(100, 400000), what: "a font size (1 to 4,000 points, in hundredths)" },
  line: { ok: num(0, 20116800), what: "a line width (0 to 1,584 points, in EMUs)" },
  uint: { ok: (v) => UINT.test(v) && Number(v) <= 4294967295, what: "a whole number, not below 0" },
  span: { ok: (v) => UINT.test(v) && Number(v) >= 1, what: "a count of at least 1" },
  lvl: { ok: num(0, 8), what: "a level from 0 to 8" },
  margin: { ok: num(0, 51206400), what: "a margin (0 to 51,206,400 EMUs)" },
  indent: { ok: num(-51206400, 51206400), what: "an indent (within 51,206,400 EMUs)" },
  time: { ok: (v) => v === "indefinite" || (UINT.test(v) && Number(v) <= 4294967295), what: "a time (milliseconds, or indefinite)" },
  when: { ok: (v) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?$/.test(v), what: "a date and time" },
  scheme: oneOf("one of the theme's colour names", "bg1 tx1 bg2 tx2 accent1 accent2 accent3 accent4 accent5 accent6 hlink folHlink phClr dk1 lt1 dk2 lt2"),
  sys: oneOf("one of the system colours", "scrollBar background activeCaption inactiveCaption menu window windowFrame menuText windowText captionText activeBorder inactiveBorder appWorkspace highlight highlightText btnFace btnShadow grayText btnText inactiveCaptionText btnHighlight 3dDkShadow 3dLight infoText infoBk hotLight gradientActiveCaption gradientInactiveCaption menuHighlight menuBar"),
  dash: oneOf("a dash style", "solid dot dash lgDash dashDot lgDashDot lgDashDotDot sysDash sysDot sysDashDot sysDashDotDot"),
  cap: oneOf("a line cap", "rnd sq flat"), cmpd: oneOf("a compound line", "sng dbl thickThin thinThick tri"), lnAlgn: oneOf("a pen alignment", "ctr in"),
  end: oneOf("a line end", "none triangle stealth diamond oval arrow"), endSize: oneOf("a line end size", "sm med lg"),
  algn: oneOf("a paragraph alignment", "l ctr r just justLow dist thaiDist"), anchor: oneOf("a text anchor", "t ctr b just dist"),
  strike: oneOf("a strikethrough", "noStrike sngStrike dblStrike"), wrap: oneOf("a wrap", "none square"),
  status: oneOf("a comment status", "active resolved closed"),
  barDir: oneOf("a bar direction", "bar col"), grouping: oneOf("a grouping", "percentStacked clustered standard stacked"),
  legendPos: oneOf("a legend position", "b tr l r t"), scatterStyle: oneOf("a scatter style", "none line lineMarker marker smooth smoothMarker"),
  axPos: oneOf("an axis position", "b l r t"), crosses: oneOf("where an axis crosses", "autoZero max min"), crossBetween: oneOf("where an axis crosses its categories", "between midCat"),
  orientation: oneOf("an axis' direction", "maxMin minMax"), tickMark: oneOf("a tick mark", "cross in none out"), tickLblPos: oneOf("where the tick labels go", "high low nextTo none"),
  lblAlgn: oneOf("a label alignment", "ctr l r"), dLblPos: oneOf("a data label position", "bestFit b ctr inBase inEnd l outEnd r t"), blanks: oneOf("how blanks show", "span gap zero"),
  symbol: oneOf("a marker symbol", "circle dash diamond dot none picture plus square star triangle x auto"),
  holeSize: { ok: (v) => num(1, 90)(v) || /^0*(?:[1-9]|[1-8][0-9]|90)%$/.test(v), what: "a hole size (1 to 90 percent)" }, sliceAng: { ok: num(0, 360), what: "an angle of 0 to 360 degrees" },
  gapWidth: { ok: (v) => num(0, 500)(v) || /^0*(?:[0-9]{1,2}|[1-4][0-9]{2}|500)%$/.test(v), what: "a gap (0 to 500 percent)" }, overlap: { ok: (v) => num(-100, 100)(v) || /^-?0*(?:[0-9]{1,2}|100)%$/.test(v), what: "an overlap (-100 to 100 percent)" },
  markerSize: { ok: num(2, 72), what: "a marker size (2 to 72)" }, lblOffset: { ok: (v) => num(0, 1000)(v) || /^0*(?:[0-9]{1,3}|1000)%$/.test(v), what: "a label offset (0 to 1,000 percent)" },
};
const RPR = { sz: T.font, b: T.bool, i: T.bool, strike: T.strike, baseline: T.pct, dirty: T.bool, err: T.bool, noProof: T.bool };
const PPR = { algn: T.algn, lvl: T.lvl, marL: T.margin, marR: T.margin, indent: T.indent, rtl: T.bool };
const XFRM = { rot: T.angle, flipH: T.bool, flipV: T.bool }, XY = { x: T.coord, y: T.coord }, CXY = { cx: T.size, cy: T.size }, LTRB = { l: T.pct, t: T.pct, r: T.pct, b: T.pct };
const MOD = ["tint", "shade", "alpha", "alphaOff", "alphaMod", "hueMod", "sat", "satOff", "satMod", "lum", "lumOff", "lumMod", "red", "redOff", "redMod", "green", "greenOff", "greenMod", "blue", "blueOff", "blueMod"];
const VALUES: Record<string, Record<string, VType>> = {
  "a:srgbClr": { val: T.hex }, "a:schemeClr": { val: T.scheme }, "a:sysClr": { val: T.sys, lastClr: T.hex },
  "a:scrgbClr": { r: T.pct, g: T.pct, b: T.pct }, "a:hslClr": { hue: T.hue, sat: T.pct, lum: T.pct }, "a:hue": { val: T.hue }, "a:hueOff": { val: T.angle },
  ...Object.fromEntries(MOD.map((m) => [`a:${m}`, { val: T.pct }])),
  "a:xfrm": XFRM, "p:xfrm": XFRM, "p14:xfrm": XFRM, "a:off": XY, "a:chOff": XY, "a:ext": CXY, "a:chExt": CXY,
  "a:ln": { w: T.line, cap: T.cap, cmpd: T.cmpd, algn: T.lnAlgn }, "a:prstDash": { val: T.dash },
  "a:headEnd": { type: T.end, w: T.endSize, len: T.endSize }, "a:tailEnd": { type: T.end, w: T.endSize, len: T.endSize },
  "a:rPr": RPR, "a:defRPr": RPR, "a:endParaRPr": RPR, "a:pPr": PPR, "a:defPPr": PPR, ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`a:lvl${i + 1}pPr`, PPR])),
  "a:bodyPr": { rot: T.angle, anchor: T.anchor, wrap: T.wrap, lIns: T.coord, tIns: T.coord, rIns: T.coord, bIns: T.coord, anchorCtr: T.bool },
  "a:normAutofit": { fontScale: T.pct, lnSpcReduction: T.pct }, "a:srcRect": LTRB, "a:fillRect": LTRB, "a:fillToRect": LTRB,
  "p:cNvPr": { id: T.uint, hidden: T.bool }, "p14:cNvPr": { id: T.uint, hidden: T.bool }, "a:stCxn": { id: T.uint, idx: T.uint }, "a:endCxn": { id: T.uint, idx: T.uint },
  "a:gridCol": { w: T.coord }, "a:tr": { h: T.coord }, "a:tc": { gridSpan: T.span, rowSpan: T.span, hMerge: T.bool, vMerge: T.bool },
  "a:tcPr": { marL: T.coord, marR: T.coord, marT: T.coord, marB: T.coord, anchor: T.anchor },
  "p:cTn": { id: T.uint, dur: T.time, grpId: T.uint }, "p:cond": { delay: T.time }, "p:spTgt": { spid: T.uint }, "p:inkTgt": { spid: T.uint },
  "p:bldP": { spid: T.uint, grpId: T.uint }, "p:tn": { val: T.uint },
  "p188:cm": { created: T.when, status: T.status }, "p188:reply": { created: T.when, status: T.status },
  // charts (21.2.3): what the chart edits write
  "c:barDir": { val: T.barDir }, "c:grouping": { val: T.grouping }, "c:legendPos": { val: T.legendPos }, "c:scatterStyle": { val: T.scatterStyle },
  "c:axPos": { val: T.axPos }, "c:crosses": { val: T.crosses }, "c:crossBetween": { val: T.crossBetween }, "c:orientation": { val: T.orientation },
  "c:holeSize": { val: T.holeSize }, "c:firstSliceAng": { val: T.sliceAng }, "c:gapWidth": { val: T.gapWidth }, "c:overlap": { val: T.overlap },
  "c:symbol": { val: T.symbol }, "c:size": { val: T.markerSize }, "c:majorTickMark": { val: T.tickMark }, "c:minorTickMark": { val: T.tickMark },
  "c:tickLblPos": { val: T.tickLblPos }, "c:lblAlgn": { val: T.lblAlgn }, "c:lblOffset": { val: T.lblOffset }, "c:dLblPos": { val: T.dLblPos }, "c:dispBlanksAs": { val: T.blanks },
  "c:idx": { val: T.uint }, "c:order": { val: T.uint }, "c:ptCount": { val: T.uint }, "c:axId": { val: T.uint }, "c:crossAx": { val: T.uint }, "c:pt": { idx: T.uint },
  ...Object.fromEntries(["c:varyColors", "c:delete", "c:overlay", "c:autoTitleDeleted", "c:invertIfNegative", "c:smooth", "c:marker", "c:plotVisOnly", "c:roundedCorners", "c:date1904", "c:auto", "c:noMultiLvlLbl", "c:showLeaderLines", "c:autoUpdate", "c:showLegendKey", "c:showVal", "c:showCatName", "c:showSerName", "c:showPercent", "c:showBubbleSize"].map((t) => [t, { val: T.bool }])),
};
/** The attribute values in a part that their schema types don't allow (`a:srgbClr val="ACCENT2" isn't …` each). */
export function valueProblems(p: Pkg, part: string): string[] {
  const out: string[] = [];
  const walk = (e: X) => { const ts = VALUES[e.tag]; if (ts) for (const [a, v] of Object.entries(e.attrs)) { const t = ts[a]; if (t && !t.ok(v)) out.push(`${part} has ${e.tag} ${a}="${v}", which isn't ${t.what}`); } for (const k of e.kids) if (isX(k)) walk(k); };
  const x = xmlOf(p, part);
  if (x) walk(x);
  return out;
}
// ── A chart part ──────────────────────────────────────────
// Its elements in the schema's order (chart-schema.ts), what it says about itself agreeing (series ids, the points in
// each cache, the axes its groups draw on), and its references to its workbook naming cells.
const ORDER_OF: Record<string, string[]> = {
  "c:chartSpace": SPACE_ORDER, "c:chart": CHART_ORDER, "c:title": TITLE_ORDER, "c:legend": LEGEND_ORDER, "c:dLbls": DLBLS_ORDER, "c:dLbl": DLBL_ORDER,
  "c:dPt": DPT_ORDER, ...AX_ORDER, ...GROUP_ORDER,
};
/** Where `e`'s children break the order `order` gives them: one it can't hold, one out of its place, one twice. */
function orderProblems(e: X, order: readonly string[], where: string, out: string[]) {
  let last = -1, prev = "";
  for (const k of elsOf(e)) {
    if (k.tag === "mc:AlternateContent" && e.tag !== "c:chartSpace") continue;
    const i = order.indexOf(k.tag);
    if (i < 0) { out.push(`${e.tag} in ${where} holds ${k.tag}, which it can't`); continue; }
    if (i < last) out.push(`${e.tag} in ${where} has ${k.tag} after ${prev}, out of the schema's order`);
    else if (i === last && !MANY.has(k.tag)) out.push(`${e.tag} in ${where} holds two ${k.tag}`);
    last = i; prev = k.tag;
  }
}
const SHEET_REF = /^(?:'(?:[^']|'')+'|[^'!:()[\],]+)!\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?$/;
/** What's wrong with a chart part, each as a plain sentence. */
export function chartProblems(p: Pkg, part: string): string[] {
  const x = xmlOf(p, part), out: string[] = [];
  if (x?.tag !== "c:chartSpace") return [`${part} isn't a chart`];
  const walk = (e: X) => {
    const order = e.tag === "c:ser" ? null : ORDER_OF[e.tag] ?? (e.tag === "c:plotArea" ? null : e.tag === "c:marker" && !e.attrs.val ? MARKER_ORDER : null);
    if (order) orderProblems(e, order, part, out);
    for (const k of elsOf(e)) if (k.tag !== "c:txPr" && k.tag !== "c:rich" && k.tag !== "c:spPr" && k.tag !== "c:extLst" && k.tag !== "mc:AlternateContent") walk(k);
  };
  walk(x);
  const plot = at(x, "c:chart", "c:plotArea");
  if (!plot) { out.push(`${part} has no plot area`); return out; }
  // the plot area: its layout, its groups (one at least), its axes, then the rest
  const kids = elsOf(plot), kind = (k: X) => (k.tag === "c:layout" ? 0 : GROUP_ORDER[k.tag] ? 1 : AXES.includes(k.tag) ? 2 : PLOT_TAIL.includes(k.tag) ? 3 + PLOT_TAIL.indexOf(k.tag) : -1);
  let lastKind = -1;
  for (const k of kids) { const kd = kind(k); if (kd < 0) out.push(`the plot area in ${part} holds ${k.tag}, which it can't`); else if (kd < lastKind) out.push(`the plot area in ${part} has ${k.tag} out of the schema's order`); else lastKind = kd; }
  const groups = kids.filter((k) => GROUP_ORDER[k.tag]), axes = kids.filter((k) => AXES.includes(k.tag));
  if (!groups.length) out.push(`the plot area in ${part} has no chart in it`);
  // the series: in their group's own order, every idx and every order a chart's own
  const idx = new Set<string>(), ord = new Set<string>();
  for (const g of groups) for (const s of every(g, "c:ser")) {
    orderProblems(s, SER_ORDER[SERIES_OF[g.tag]], part, out);
    const i = first(s, "c:idx")?.attrs.val, o = first(s, "c:order")?.attrs.val;
    if (i === undefined || o === undefined) { out.push(`a series in ${part} has no ${i === undefined ? "idx" : "order"}`); continue; }
    if (idx.has(i)) out.push(`two series in ${part} have the idx ${i}`);
    if (ord.has(o)) out.push(`two series in ${part} have the order ${o}`);
    idx.add(i); ord.add(o);
  }
  // each cache's (and literal's) points: inside its count, one each; a number cache's numbers
  for (const tag of ["c:strCache", "c:numCache", "c:strLit", "c:numLit", "c:lvl"]) for (const c of deep(x, tag)) {
    const n = Number((tag === "c:lvl" ? undefined : first(c, "c:ptCount"))?.attrs.val ?? Infinity), seen = new Set<string>();
    for (const pt of every(c, "c:pt")) {
      const i = pt.attrs.idx ?? "";
      if (!/^\d+$/.test(i) || Number(i) >= n) out.push(`a point in ${part} has the place ${i}, outside its ${n} points`);
      if (seen.has(i)) out.push(`two points in ${part} share the place ${i}`);
      seen.add(i);
      // (a number cache's point is a number, or #N/A: a gap, as Excel and PowerPoint write a cell holding that error)
      const val = trimS(textIn(first(pt, "c:v")));
      if ((tag === "c:numCache" || tag === "c:numLit") && val !== "" && val !== "#N/A" && !isFinite(Number(val))) out.push(`a number in ${part} is ${JSON.stringify(textIn(first(pt, "c:v")))}`);
    }
  }
  // a reference naming a sheet: one rectangle of it (a name, or anything else, is the file's own business)
  for (const f of deep(x, "c:f")) { const t = trimS(textIn(f)); if (t.includes("!") && !t.includes(",") && !t.startsWith("(") && !SHEET_REF.test(t)) out.push(`a reference in ${part} (${t}) isn't one range of a sheet`); }
  // the axes: one id each, every group's there, every one crossing another that's there
  const ids = new Map<string, X>();
  for (const a of axes) { const id = first(a, "c:axId")?.attrs.val ?? ""; if (ids.has(id)) out.push(`two axes in ${part} have the id ${id}`); ids.set(id, a); }
  for (const g of groups) {
    const gids = every(g, "c:axId").map((a) => a.attrs.val ?? "");
    if (NO_AXES.has(g.tag)) { if (gids.length) out.push(`${g.tag} in ${part} names axes, which it has none of`); continue; }
    if (gids.length < 2) out.push(`${g.tag} in ${part} names ${gids.length} axes (it draws on two)`);
    // (a flat chart draws on its first two: a third id it may name, a 3D chart's series axis, isn't drawn on, and
    // PowerPoint opens a file whose third names nothing)
    for (const id of /3D/.test(g.tag) ? gids : gids.slice(0, 2)) if (!ids.has(id)) out.push(`${g.tag} in ${part} names the axis ${id}, which isn't there`);
  }
  for (const a of axes) { const c = first(a, "c:crossAx")?.attrs.val ?? ""; if (!ids.has(c) || ids.get(c) === a) out.push(`an axis in ${part} crosses ${c || "nothing"}, which isn't another axis there`); }
  return out;
}
// ── An embedded workbook ──────────────────────────────────
const PKG_CT = "http://schemas.openxmlformats.org/package/2006/content-types", PKG_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const SML = ["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"];
const TABLE_CT = "application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml";
const nsOf = (e: X) => (e.tag.includes(":") ? uriOf(e.tag.slice(0, e.tag.indexOf(":"))) : e.attrs.xmlns);
const named = (e: X | undefined, ns: readonly string[], local: string): e is X => !!e && e.tag.slice(e.tag.indexOf(":") + 1) === local && ns.includes(nsOf(e) ?? "");
const kidsNamed = (e: X | undefined, ns: readonly string[], local: string) => elsOf(e).filter((k) => named(k, ns, local));
// a table's range as ST_Ref (Part 1, 18.18.62) has it: a cell, or two with a colon, columns A to XFD, rows 1 to 1,048,576
const cellAt = (s: string) => { const m = /^([A-Za-z]{1,3})([1-9][0-9]{0,6})$/.exec(s); if (!m) return null; const c = [...m[1].toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0), r = Number(m[2]); return c <= 16384 && r <= 1048576 ? { r, c } : null; };
const rangeAt = (s: string) => { const ends = s.split(":"); if (ends.length > 2) return null; const a = cellAt(ends[0]), b = ends.length === 2 ? cellAt(ends[1]) : a; return a && b ? { w: Math.abs(b.c - a.c) + 1 } : null; };
/** What an embedded workbook's bytes have wrong, each as what it "has" (a phrase): a package a reader can't open (not
 *  a zip, no content types, no workbook its package relationships name), and a table part whose range isn't one or
 *  whose columns don't fill it (pptxgenjs writes one with ref="A1:C5'": Excel can't open that workbook). The chart
 *  panel says these plainly; the save check refuses any an edit adds. */
export function workbookFaults(bytes: Uint8Array): string[] {
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(bytes); } catch { return ["nothing a reader can open as a zip"]; }
  const xml = (n: string): X | null => { const b = files[n.replace(/^\//, "")]; if (!b) return null; try { return parse(strFromU8(b)); } catch { return null; } };
  const types = xml("[Content_Types].xml");
  if (!named(types ?? undefined, [PKG_CT], "Types")) return ["no content types"];
  const doc = kidsNamed(xml("_rels/.rels") ?? undefined, [PKG_RELS], "Relationship").find((r) => /\/officeDocument$/.test(r.attrs.Type ?? ""));
  if (!doc || !files[(doc.attrs.Target ?? "").replace(/^\//, "")]) return ["no workbook part its relationships name"];
  const out: string[] = [];
  for (const o of kidsNamed(types!, [PKG_CT], "Override").filter((k) => (k.attrs.ContentType ?? "").toLowerCase() === TABLE_CT)) {
    const t = xml(o.attrs.PartName ?? "");
    if (!named(t ?? undefined, SML, "table")) continue; // (a part listed and not there is the package's own business)
    const label = t!.attrs.displayName ?? t!.attrs.name ?? o.attrs.PartName, ref = t!.attrs.ref ?? "", q = rangeAt(ref);
    if (!q) { out.push(`a table (${label}) whose range "${ref}" isn't a range`); continue; }
    const n = kidsNamed(kidsNamed(t!, SML, "tableColumns")[0], SML, "tableColumn").length;
    if (n !== q.w) out.push(`a table (${label}) with ${n} column${n === 1 ? "" : "s"} over a range ${q.w} wide`);
  }
  return out;
}
const workbookProblems = (bytes: Uint8Array, name: string) => workbookFaults(bytes).map((f) => `${name} has ${f}`);
/** The problems in `now` that `had` didn't have, occurrence by occurrence: what an edit added. The chart edits hold
 *  every chart part and workbook they write to it against the one they were given (chart-edit.ts). */
export const newProblems = (now: string[], had: string[]): string[] => beyond(now, tally(had));

/** Everything about a slide's own XML the save checks: its shapes, and what its timing names. */
export const slideProblems = (p: Pkg, part: string): string[] => [...danglingShapeRefs(p, part), ...danglingTimeRefs(p, part), ...diagramRefs(p, part), ...shapeProblems(p, part)];

// what the opened file already had, worked out once per opened file: each problem with how many times it was there, so
// only those exact occurrences are let through and one more of the same kind is refused
const before = new WeakMap<object, Map<string, number>>();
const tally = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };
const opened = (p: Pkg) => { let b = before.get(p.base); if (!b) before.set(p.base, (b = tally(packageProblems(asOpened(p))))); return b; };
/** The problems in `now` beyond what `had` allowed, occurrence by occurrence. */
function beyond(now: string[], had: Map<string, number>): string[] {
  const left = new Map(had), out: string[] = [];
  for (const x of now) { const n = left.get(x) ?? 0; if (n > 0) left.set(x, n - 1); else out.push(x); }
  return out;
}
const refused = (why: string) => `This presentation wasn't saved: ${why}. Nothing was written, so the file is as it was; undo the last change and try again.`;

/** Why this deck mustn't be saved, in a plain sentence, or null when it's fine. With `since`, a deck that passed this
 *  check and that `p` was made from by edits: only what changed since is looked at again (the parts that aren't the
 *  same tree any more, and how the package holds together when parts, relationships or content types changed). */
export function saveProblem(p: Pkg, since?: Pkg): string | null {
  const same = (n: string) => !!since && since.base === p.base && n in since.over && since.over[n] === p.over[n];
  // (a) every part written or changed
  for (const n of Object.keys(p.over)) {
    if (same(n) || !has(p, n) || !isXmlPart(p, n)) continue;
    const bad = checkXml(strFromU8(bytesOf(p, n)!));
    if (bad) return refused(`${n} came out as broken XML (${bad})`);
    if (n.endsWith(".rels")) continue;
    const had = n in p.base ? tally(danglingRids(asOpened(p), n)) : new Map<string, number>();
    const missing = beyond(danglingRids(p, n), had)[0];
    if (missing) return refused(`${n} refers to ${missing}, which it has no relationship for`);
    // (c) every shape its animations name is on it, every time node its conditions name is in its timing, every shape on
    // it has an id of its own (the same in each of its forms) and holds what the schema lets it; a problem the opened
    // file already had, the same number of times, passes
    const wrong = beyond(slideProblems(p, n), n in p.base ? tally(slideProblems(asOpened(p), n)) : new Map())[0];
    if (wrong) return refused(/^p:tn /.test(wrong) ? `an animation on ${n} waits on a time node that isn't in its timing (${wrong})` : /^the end sync/.test(wrong) ? `an animation on ${n} ends with a time node outside it (${wrong})` : /spid=/.test(wrong) ? `an animation on ${n} names a shape that isn't on it (${wrong})` : /^dsp:/.test(wrong) ? `SmartArt on ${n} names its drawing by a relationship the slide hasn't (${wrong})` : wrong);
    // (d) its comments hold together (a slide's comment relationships, a comment part, the authors part)
    const cmt = beyond(commentProblems(p, n), n in p.base ? tally(commentProblems(asOpened(p), n)) : new Map())[0];
    if (cmt) return refused(cmt);
    // (e) every attribute value is one its schema type allows
    const val = beyond(valueProblems(p, n), n in p.base ? tally(valueProblems(asOpened(p), n)) : new Map())[0];
    if (val) return refused(val);
    // (f) a chart part the opened file had holds together, its own faults let through; one it didn't have is a copy
    // (of one of its charts, or pasted from another deck: what its original had, PowerPoint opened) or a new chart,
    // and the chart edits refuse, as they make one, anything they'd add to the one they were given (chart-edit.ts)
    if (contentType(p, n) === CT_CHART && n in p.base) {
      const ch = beyond(chartProblems(p, n), tally(chartProblems(asOpened(p), n)))[0];
      if (ch) return refused(ch);
    }
  }
  // (f) an embedded workbook the opened file had, written again, opens as one, its tables' ranges ranges (a fault it
  // came with, as often as it was there, isn't held against it); one it didn't have, as a chart part above
  for (const n of Object.keys(p.over)) {
    if (same(n) || !has(p, n) || !/\.xlsx$/i.test(n) || !(n in p.base) || bytesOf(p, n) === p.base[n]) continue;
    const bad = beyond(workbookProblems(bytesOf(p, n)!, n), tally(workbookProblems(p.base[n], n)))[0];
    if (bad) return refused(bad);
  }
  // (b) nothing new wrong with how the package holds together
  // (unless no part came or went, and no relationships, content types or slide list changed)
  const held = !!since && since.base === p.base && Object.keys(since.over).every((n) => n in p.over) && Object.keys(p.over).every((n) => same(n) || (has(p, n) === has(since, n) && !/(\.rels|\[Content_Types\]\.xml)$/.test(n) && n !== mainPart(p)));
  if (held) return null;
  const fresh = beyond(packageProblems(p), opened(p));
  if (fresh.length) return refused(`${fresh[0]}${fresh.length > 1 ? ` (and ${fresh.length - 1} more)` : ""}`);
  return null;
}

/** The file's bytes, only when the deck passes both checks; otherwise an Error with the plain reason (nothing is made). */
export function checkedSave(p: Pkg): Uint8Array {
  const why = saveProblem(p);
  if (why) throw new Error(why);
  return savePkg(p);
}
