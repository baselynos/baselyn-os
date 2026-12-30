// A slide's comments: read, and written the way PowerPoint 365 writes its comments ([MS-PPTX] 2.1.5 Comment Part,
// 2.1.2 Author Part, 2.16: p188:cmLst in ppt/comments/modernComment_*.xml, one per slide, named from the slide by a
// relationship and by p188:commentRel in its extLst ({6950BFC3-…}); authors in ppt/authors.xml, named from the
// presentation; replies inside each comment; a comment on a shape anchored by ac:deMkLst, on the slide by
// pc:sldMkLst). The older form (ECMA-376 Part 1 §19.4: p:cmLst with ppt/commentAuthors.xml) is read and shown, never
// written: a file PowerPoint wrote that way keeps those parts exactly as they were, and anything added to that slide is
// added in the current form beside them. Pure.
import { addRel, dropOverride, dropRel, edit, freeName, has, mainPart, relsOf, setOverride, slideRefs, withParts, xmlOf, type Pkg } from "./pkg.ts";
import { deep, el, elsOf, every, first, put, textIn, type X } from "./xml.ts";
import { parasFromEdit, readParas, writeParas } from "./text.ts";

export const P188 = "http://schemas.microsoft.com/office/powerpoint/2018/8/main";
export const RT_COMMENTS = "http://schemas.microsoft.com/office/2018/10/relationships/comments";
export const RT_AUTHORS = "http://schemas.microsoft.com/office/2018/10/relationships/authors";
export const CT_COMMENTS = "application/vnd.ms-powerpoint.comments+xml";
export const CT_AUTHORS = "application/vnd.ms-powerpoint.authors+xml";
export const COMMENT_REL_EXT = "{6950BFC3-D8DA-4A85-94F7-54DA5524770B}";
const LEGACY = /\/officeDocument\/2006\/relationships\/comments$/;

export type Reply = { id: string; author: string; authorId: string; initials: string; when: string; text: string };
/** kind "legacy": the older form, read only. shape: the id of the shape it's on (null: on the slide). */
export type Comment = Reply & { kind: "modern" | "legacy"; part: string; done: boolean; shape: string | null; replies: Reply[] };

// A comment's words, as the panel shows and edits them: its paragraphs and its line breaks (a:br) each a new line, as
// the notes box reads them (text.ts parasFromEdit's lines); edited back through the same diff, so a line break stays a
// line break, a paragraph a paragraph, and a run nobody typed in keeps its own properties (bold, colour, a link).
const fullText = (body: X | undefined) => readParas(body).map((p) => p.runs.map((r) => (r.br ? "\n" : r.raw ? "" : r.text)).join("")).join("\n");
const paraText = (body: X | undefined) => fullText(body).trim();
export const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => [...w][0]!.toUpperCase()).join("").slice(0, 4) || "?";
const authorsPart = (pkg: Pkg) => relsOf(pkg, mainPart(pkg)).find((r) => r.type === RT_AUTHORS && !r.external)?.part;
/** The current-form comment part of a slide, when it has one. */
export const commentPartOf = (pkg: Pkg, slide: string) => relsOf(pkg, slide).find((r) => r.type === RT_COMMENTS && !r.external && has(pkg, r.part));
/** Who wrote what: the authors part's ids → names and initials. */
export function authors(pkg: Pkg): Map<string, { name: string; initials: string }> {
  return new Map(every(xmlOf(pkg, authorsPart(pkg) ?? ""), "p188:author").map((a) => [a.attrs.id ?? "", { name: a.attrs.name ?? "", initials: a.attrs.initials ?? "" }]));
}
/** The shape a comment is anchored to (its moniker's last element: ac:spMk, ac:picMk…), or null for the slide. */
const anchorOf = (cm: X) => { const de = first(cm, "ac:deMkLst"); const mk = elsOf(de).filter((e) => e.tag.startsWith("ac:")).at(-1); return mk?.attrs.id ?? null; };

export function slideComments(pkg: Pkg, slidePart: string): Comment[] {
  const out: Comment[] = [];
  const rels = relsOf(pkg, slidePart).filter((r) => /\/comments$/.test(r.type) && !r.external);
  if (!rels.length) return out;
  const who = authors(pkg);
  const legacyPart = relsOf(pkg, mainPart(pkg)).find((r) => /\/commentAuthors$/.test(r.type))?.part;
  const legacy = new Map(every(xmlOf(pkg, legacyPart ?? ""), "p:cmAuthor").map((a) => [a.attrs.id, { name: a.attrs.name ?? "", initials: a.attrs.initials ?? "" }]));
  const reply = (x: X): Reply => { const a = who.get(x.attrs.authorId ?? ""); return { id: x.attrs.id ?? "", authorId: x.attrs.authorId ?? "", author: a?.name || "Someone", initials: a?.initials || initialsOf(a?.name ?? ""), when: x.attrs.created ?? "", text: paraText(first(x, "p188:txBody")) }; };
  for (const r of rels) {
    const x = xmlOf(pkg, r.part);
    for (const cm of every(x, "p188:cm")) out.push({ ...reply(cm), kind: "modern", part: r.part, done: cm.attrs.status === "resolved" || cm.attrs.status === "closed", shape: anchorOf(cm), replies: every(first(cm, "p188:replyLst"), "p188:reply").map(reply) });
    for (const cm of every(x, "p:cm")) {
      const a = legacy.get(cm.attrs.authorId);
      out.push({ id: `legacy:${r.part}#${cm.attrs.authorId}:${cm.attrs.idx}`, authorId: cm.attrs.authorId ?? "", author: a?.name || "Someone", initials: a?.initials || initialsOf(a?.name ?? ""), when: cm.attrs.dt ?? "", text: textIn(first(cm, "p:text")).trim(), kind: "legacy", part: r.part, done: false, shape: null, replies: [] });
    }
  }
  return out;
}

// ── Writing ──
/** A GUID as Office writes one ({8-4-4-4-12}, upper case), none of `taken`. */
function guid(taken: Set<string>): string {
  for (;;) {
    const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16).toUpperCase());
    h[12] = "4"; h[16] = "89AB"[Math.floor(Math.random() * 4)];
    const g = `{${h.slice(0, 8).join("")}-${h.slice(8, 12).join("")}-${h.slice(12, 16).join("")}-${h.slice(16, 20).join("")}-${h.slice(20).join("")}}`;
    if (!taken.has(g)) return g;
  }
}
/** Every comment and reply id in the deck's current-form comments (ids are GUIDs, unique across the deck). */
const allIds = (pkg: Pkg) => new Set(slideRefs(pkg).flatMap((s) => { const c = commentPartOf(pkg, s.part); return c ? [...deep(xmlOf(pkg, c.part), "p188:cm"), ...deep(xmlOf(pkg, c.part), "p188:reply")].map((e) => e.attrs.id ?? "") : []; }));
/** xsd:dateTime, in UTC to the millisecond. */
const stamp = (d: Date) => d.toISOString();
/** The author id of `name` in the authors part (the part and the author made when there's none). */
function authorFor(pkg: Pkg, name: string): [Pkg, string] {
  let p = pkg, part = authorsPart(p);
  if (!part) {
    part = "ppt/authors.xml";
    p = setOverride(withParts(p, { [part]: el("p188:authorLst") }), part, CT_AUTHORS);
    [p] = addRel(p, mainPart(p), RT_AUTHORS, part);
  }
  const have = every(xmlOf(p, part), "p188:author").find((a) => a.attrs.name === name);
  if (have) return [p, have.attrs.id ?? ""];
  const id = guid(new Set(every(xmlOf(p, part), "p188:author").map((a) => a.attrs.id ?? "")));
  // (userId and providerId are required: an author with no account is named by its name, provider "None")
  p = edit(p, part, (x) => { x.kids.push(el("p188:author", { id, name, initials: initialsOf(name), userId: name, providerId: "None" })); });
  return [p, id];
}
const SLD_ORDER = ["p:cSld", "p:clrMapOvr", "p:transition", "p:timing", "p:extLst"];
/** The slide's current-form comment part, made (with its relationship, its content type and the slide's commentRel)
 *  when it has none. */
function commentPart(pkg: Pkg, slide: string): [Pkg, string] {
  const have = commentPartOf(pkg, slide);
  if (have) return [pkg, have.part];
  const ref = slideRefs(pkg).find((s) => s.part === slide), x = xmlOf(pkg, slide)!;
  const cid = Number(deep(x, "p14:creationId")[0]?.attrs.val ?? 0);
  // named as PowerPoint names them: the slide's id and its creation id, in hexadecimal (its re-save of a slide with no
  // creation id: modernComment_105_0.xml)
  let name = `ppt/comments/modernComment_${Number(ref?.id ?? 0).toString(16).toUpperCase()}_${cid.toString(16).toUpperCase()}.xml`;
  if (has(pkg, name)) name = freeName(pkg, "ppt/comments", "modernComment_", "xml");
  let p = setOverride(withParts(pkg, { [name]: el("p188:cmLst") }), name, CT_COMMENTS);
  let rid: string;
  [p, rid] = addRel(p, slide, RT_COMMENTS, name);
  p = edit(p, slide, (s) => {
    const lst = first(s, "p:extLst") ?? put(s, el("p:extLst"), SLD_ORDER);
    lst.kids.push(el("p:ext", { uri: COMMENT_REL_EXT }, [el("p188:commentRel", { "r:id": rid })]));
  });
  return [p, name];
}
/** Text as a comment's body: a paragraph a line. */
const body = (text: string) => el("p188:txBody", {}, [el("a:bodyPr"), el("a:lstStyle"), ...text.split("\n").map((line) => el("a:p", {}, line ? [el("a:r", {}, [el("a:rPr", { lang: "en-US" }), el("a:t", {}, [line])])] : [el("a:endParaRPr", { lang: "en-US" })]))]);
/** The moniker of what a comment is on: the slide, or a shape on it (ac:spMk, ac:picMk… by the shape's own kind). */
function anchor(pkg: Pkg, slide: string, shapeId: string | null): X | null {
  const ref = slideRefs(pkg).find((s) => s.part === slide), x = xmlOf(pkg, slide)!;
  // (a slide with no creation id is cId 0, as PowerPoint writes it)
  const sld = el("pc:sldMk", { cId: deep(x, "p14:creationId")[0]?.attrs.val ?? "0", sldId: ref?.id ?? "" });
  if (shapeId === null) return el("pc:sldMkLst", {}, [el("pc:docMk"), sld]);
  // the shape: the element whose own id it is (in the form drawn, for one in mc:AlternateContent)
  const KIND: Record<string, string> = { "p:sp": "ac:spMk", "p:pic": "ac:picMk", "p:grpSp": "ac:grpSpMk", "p:graphicFrame": "ac:graphicFrameMk", "p:cxnSp": "ac:cxnSpMk", "p:contentPart": "ac:inkMk" };
  const nv = deep(x, "p:cNvPr").find((c) => c.attrs.id === shapeId);
  const shape = nv && (function up(e: X, target: X): X | null { for (const k of elsOf(e)) { if (KIND[k.tag] && deep(k, "p:cNvPr").includes(target) && elsOf(k).some((n) => /^p:nv/.test(n.tag) && elsOf(n).includes(target))) return k; const f = up(k, target); if (f) return f; } return null; })(x, nv);
  if (!shape) return null;
  const created = deep(nv, "a16:creationId")[0]?.attrs.id;
  return el("ac:deMkLst", {}, [el("pc:docMk"), sld, el(KIND[shape.tag], { id: shapeId, ...(created ? { creationId: created } : {}) })]);
}
/** A new comment on a slide (shapeId: on that shape), signed `by`. Its id. */
export function addComment(pkg: Pkg, slide: string, text: string, by: string, shapeId: string | null = null, when = new Date()): [Pkg, string] {
  if (!text.trim()) throw new Error("A comment needs some words.");
  const mk = anchor(pkg, slide, shapeId);
  if (!mk) throw new Error("The shape this comment was for isn't on the slide any more, so the comment wasn't added.");
  let p = pkg, author: string, part: string;
  [p, author] = authorFor(p, by);
  [p, part] = commentPart(p, slide);
  const id = guid(allIds(p));
  p = edit(p, part, (x) => { x.kids.push(el("p188:cm", { id, authorId: author, created: stamp(when) }, [mk, body(text.trim())])); });
  return [p, id];
}
/** Where a comment or reply is: its comment part, its thread, and the reply (null for the thread itself). */
function locate(pkg: Pkg, slide: string, id: string) {
  if (id.startsWith("legacy:")) throw new Error("That comment is in the older form PowerPoint wrote, which is kept exactly as it is: it can't be changed here.");
  const c = commentPartOf(pkg, slide), x = c ? xmlOf(pkg, c.part) : undefined;
  for (const cm of every(x, "p188:cm")) {
    if (cm.attrs.id === id) return { part: c!.part, cm, reply: null as X | null };
    const r = every(first(cm, "p188:replyLst"), "p188:reply").find((e) => e.attrs.id === id);
    if (r) return { part: c!.part, cm, reply: r };
  }
  throw new Error("That comment isn't there any more (an undo or another change took it away), so nothing was done.");
}
const findIn = (x: X, cmId: string, replyId: string | null) => { const cm = every(x, "p188:cm").find((e) => e.attrs.id === cmId)!; return { cm, reply: replyId ? every(first(cm, "p188:replyLst"), "p188:reply").find((e) => e.attrs.id === replyId)! : null }; };
/** A reply to a comment, signed `by`. Its id. */
export function addReply(pkg: Pkg, slide: string, commentId: string, text: string, by: string, when = new Date()): [Pkg, string] {
  if (!text.trim()) throw new Error("A reply needs some words.");
  const at = locate(pkg, slide, commentId);
  if (at.reply) throw new Error("Replies go on the comment, not on another reply.");
  let p = pkg, author: string;
  [p, author] = authorFor(p, by);
  const id = guid(allIds(p));
  p = edit(p, at.part, (x) => {
    const { cm } = findIn(x, commentId, null);
    const lst = first(cm, "p188:replyLst") ?? put(cm, el("p188:replyLst"), ["pc:sldMkLst", "ac:deMkLst", "ac:txMkLst", "p188:unknownAnchor", "p188:pos", "p188:replyLst", "p188:txBody", "p188:extLst"]);
    lst.kids.push(el("p188:reply", { id, authorId: author, created: stamp(when) }, [body(text.trim())]));
  });
  return [p, id];
}
/** New words for a comment or reply `by` wrote (anyone else's stay theirs). */
export function editComment(pkg: Pkg, slide: string, id: string, text: string, by: string): Pkg {
  if (!text.trim()) throw new Error("A comment needs some words: to take it away, delete it.");
  const at = locate(pkg, slide, id), own = at.reply ?? at.cm;
  if (authors(pkg).get(own.attrs.authorId ?? "")?.name !== by) throw new Error("Only what you wrote can be changed here; reply to it instead.");
  return edit(pkg, at.part, (x) => {
    const { cm, reply } = findIn(x, at.cm.attrs.id!, at.reply?.attrs.id ?? null), e = reply ?? cm;
    const old = first(e, "p188:txBody");
    if (!old) { put(e, body(text.trim()), ["pc:sldMkLst", "ac:deMkLst", "ac:txMkLst", "p188:unknownAnchor", "p188:pos", "p188:replyLst", "p188:txBody", "p188:extLst"]); return; }
    // the words shown are the body's without the blank around them: the edit replaces those, and the blank stays
    const full = fullText(old), lead = full.length - full.trimStart().length, core = full.trim();
    writeParas(old, parasFromEdit(readParas(old), full.slice(0, lead) + text.trim() + full.slice(lead + core.length)));
  });
}
/** Resolve a comment, or open it again. */
export function setResolved(pkg: Pkg, slide: string, id: string, done: boolean): Pkg {
  const at = locate(pkg, slide, id);
  if (at.reply) throw new Error("A thread is resolved as a whole, from its comment.");
  return edit(pkg, at.part, (x) => { const { cm } = findIn(x, id, null); if (done) cm.attrs.status = "resolved"; else delete cm.attrs.status; });
}
/** Delete a comment (with its replies) or one reply. A slide left with no comments loses its comment part. */
export function deleteComment(pkg: Pkg, slide: string, id: string): Pkg {
  const at = locate(pkg, slide, id);
  let p = edit(pkg, at.part, (x) => {
    const { cm, reply } = findIn(x, at.cm.attrs.id!, at.reply?.attrs.id ?? null);
    if (reply) { const lst = first(cm, "p188:replyLst")!; lst.kids = lst.kids.filter((k) => k !== reply); if (!elsOf(lst).length) cm.kids = cm.kids.filter((k) => k !== lst); }
    else x.kids = x.kids.filter((k) => k !== cm);
  });
  if (every(xmlOf(p, at.part), "p188:cm").length) return p;
  return dropCommentPart(p, slide);
}
/** The slide's current-form comment part taken away: the part, its content type, the relationship and the commentRel. */
export function dropCommentPart(pkg: Pkg, slide: string): Pkg {
  const r = commentPartOf(pkg, slide);
  if (!r) return pkg;
  let p = dropOverride(withParts(pkg, { [r.part]: null }), r.part);
  p = dropRel(p, slide, r.id);
  return edit(p, slide, (s) => { stripCommentRel(s, r.id); });
}
/** A slide's p188:commentRel extensions (all of them, or the one naming `rid`) taken out, and an extLst left empty. */
export function stripCommentRel(s: X, rid?: string) {
  const lst = first(s, "p:extLst");
  if (!lst) return;
  lst.kids = lst.kids.filter((k) => typeof k === "string" || k.tag !== "p:ext" || k.attrs.uri !== COMMENT_REL_EXT || (rid !== undefined && !deep(k, "p188:commentRel").some((c) => c.attrs["r:id"] === rid)));
  if (!elsOf(lst).length) s.kids = s.kids.filter((k) => k !== lst);
}
