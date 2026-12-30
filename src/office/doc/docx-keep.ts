// What a document remembers about the Word file it came from, so saving can patch that file instead of rebuilding it
// (docx-write.ts). Every block the importer makes carries `wid`, the key of the source element it came from; the
// source keeps that element's XML (written back as it was while the block is unchanged) and its properties (the
// template when the block was edited). A block counts as unchanged when its signature — its content plus where it
// sits (list level, quote) — is the one it had when the file was opened. No DOM: runs in Node too.
import type { X } from "../xml.ts";
import { hash } from "./ooxml.ts";
import type { DocSettings, Mark, PNode } from "./model.ts";
import type { CommentSource, DocComment } from "./docx-comments.ts";
import type { DocNote, NoteKind } from "./notes.ts";

export type Block = {
  xml: string;                     // the source element(s), exactly as written
  tpl?: X;                         // the source element, for its properties (w:p's pPr, w:tbl's tblPr…)
  attrs0?: Record<string, any>;    // the node's attributes as imported: only what the user changed is rewritten
  pre?: string;                    // loose markup that stood before it in the body (a bookmark start between paragraphs)
};
import { modelAtoms, type Atoms } from "./docx-check.ts";
export type DocxSource = {
  tag: string;                                  // this opening's key prefix: a paste from another document never matches
  zip: Record<string, Uint8Array>;              // every part of the package, untouched
  main: string;                                 // word/document.xml (or wherever _rels/.rels points)
  head: string; sect: string; end: string;      // document.xml up to <w:body>, the body's own sectPr, and </w:body> on
  tail: string;                                 // loose markup after the last block (a bookmark end)
  blocks: Record<string, Block>;
  runs: Record<string, { rpr: X; marks: Mark[] }>; // a run's rPr and the marks the importer read from it
  islands: Record<string, string>;              // what the editor shows but doesn't edit (text boxes, fields, charts…): its XML
  sigs: Record<string, string[]>;               // block key → the signatures of the nodes it became, in order
  settings: DocSettings;                        // page setup as opened: written back only where it changed
  comments?: Record<string, CommentSource>;     // each comment as it was in comments.xml (docx-comments.ts)
  placed?: string[];                            // comments whose range the editor holds as marks (the others sit in islands)
  notes?: Partial<Record<NoteKind, { part: string; head: string; tail: string; keep: string; ids: number[]; sig?: string }>>; // footnotes.xml / endnotes.xml around the notes
  atoms?: Atoms;                                // the document's atoms as the editor first held it (docx-check.ts inventory)
};

/** "k:12.2" → "k:12" (the element) and 2 (the third node it became). */
export const baseOf = (wid: string) => { const i = wid.lastIndexOf("."); return i > wid.lastIndexOf(":") ? wid.slice(0, i) : wid; };
export const partOf = (wid: string) => { const i = wid.lastIndexOf("."); return i > wid.lastIndexOf(":") ? Number(wid.slice(i + 1)) : 0; };

// ── where a block sits ──
export type Ctx = { list?: { ordered: boolean; level: number; numId?: string; first: boolean; node?: PNode; parent?: PNode; above?: PNode[] }; quote?: boolean };
export type Flat = { node: PNode; ctx: Ctx };
const LEAF = new Set(["paragraph", "heading", "codeBlock", "horizontalRule", "pageBreak", "table", "islandBlock", "toc", "image"]);
/** A run of blocks the way Word sees them: paragraphs and tables one after another, lists and quotes as context. */
export function flatten(nodes: PNode[] | undefined, ctx: Ctx = {}, out: Flat[] = []): Flat[] {
  for (const n of nodes ?? []) {
    if (n.type === "bulletList" || n.type === "orderedList") {
      const level = ctx.list ? ctx.list.level + 1 : 0;
      for (const item of n.content ?? []) {
        (item.content ?? []).forEach((c, i) => {
          const list = { ordered: n.type === "orderedList", level: Math.min(level, 8), numId: n.attrs?.numId ?? undefined, first: i === 0, node: n, parent: ctx.list?.node, above: [...(ctx.list?.above ?? []), ...(ctx.list?.node ? [ctx.list.node] : [])] };
          if (c.type === "bulletList" || c.type === "orderedList") flatten([c], { ...ctx, list: { ...list, first: false } }, out);
          else if (LEAF.has(c.type)) out.push({ node: c, ctx: { ...ctx, list: { ...list, first: i === 0 && (c.type === "paragraph" || c.type === "heading") } } });
          else flatten(c.content, { ...ctx, list: { ...list, first: false } }, out);
        });
      }
    } else if (n.type === "blockquote") flatten(n.content, { ...ctx, quote: true }, out);
    else if (LEAF.has(n.type)) out.push({ node: n, ctx });
    else flatten(n.content, ctx, out);
  }
  return out;
}
export const ctxKey = (c: Ctx) => `${c.quote ? "q" : ""}${c.list ? `L${c.list.level}${c.list.ordered ? "o" : "b"}${c.list.first ? 1 : 0}:${c.list.numId ?? ""}` : ""}`;

// ── what a node is, for comparing: the attributes and marks that mean something, text joined, pictures by hash ──
const NOISE = new Set(["target", "rel", "class", "title", "colwidth_"]);
function canon(n: PNode): any {
  const attrs: Record<string, any> = {};
  for (const k of Object.keys(n.attrs ?? {}).sort()) {
    const v = n.attrs![k];
    if (v === null || v === undefined || NOISE.has(k) || ((k === "colspan" || k === "rowspan") && v === 1) || (k === "start" && v === 1)) continue;
    attrs[k] = k === "src" && typeof v === "string" ? `${v.length}:${hash(v)}` : v;
  }
  const marks = (n.marks ?? []).map((m: any) => {
    const a = Object.entries(m.attrs ?? {}).filter(([k, v]) => v !== null && v !== undefined && !NOISE.has(k)).sort(([a], [b]) => a.localeCompare(b));
    return a.length ? [m.type, Object.fromEntries(a)] : [m.type];
  }).sort((a: any, b: any) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const kids: any[] = [];
  for (const c of n.content ?? []) {
    const x = canon(c), last = kids[kids.length - 1];
    if (c.type === "text" && last?.t !== undefined && JSON.stringify(last.m) === JSON.stringify(x.m)) last.t += x.t;
    else if (c.type !== "text" || x.t) kids.push(x);
  }
  return n.type === "text" ? { t: n.text ?? "", m: marks } : { y: n.type, a: attrs, m: marks.length ? marks : undefined, c: kids.length ? kids : undefined };
}
export const sigOf = (f: Flat, extra = "") => hash(JSON.stringify(canon(f.node)) + "|" + ctxKey(f.ctx) + "|" + extra);

// ── where comments start and end ──
// A comment's range is its mark on the text; in the file it's a start marker before the first marked piece and an end
// marker plus the reference after the last (with its replies' markers beside them). A block whose markers would change
// (a reply added, the range's first words deleted) has to be rewritten even when its own text didn't change.
export type Edges = { first: Map<string, PNode>; last: Map<string, PNode>; at: Map<PNode, string> };
export function commentEdges(doc: PNode, comments: DocComment[] = []): Edges {
  const first = new Map<string, PNode>(), last = new Map<string, PNode>(), block = new Map<PNode, PNode>();
  const walk = (n: PNode, host: PNode | null) => {
    const leaf = n.type === "paragraph" || n.type === "heading" || n.type === "codeBlock" ? n : host;
    if (leaf && n !== leaf) for (const m of n.marks ?? []) if (m.type === "comment") { const id = String((m as any).attrs?.id); if (!first.has(id)) first.set(id, n); last.set(id, n); block.set(n, leaf); }
    for (const c of n.content ?? []) walk(c, leaf);
  };
  walk(doc, null);
  const replies = new Map<string, string[]>();
  for (const c of comments) if (c.parent) (replies.get(c.parent) ?? replies.set(c.parent, []).get(c.parent)!).push(c.id);
  const at = new Map<PNode, string>();
  const add = (n: PNode, s: string) => at.set(n, (at.get(n) ?? "") + s);
  for (const [id, n] of first) add(block.get(n)!, `s${id}${(replies.get(id) ?? []).map((r) => `+${r}`).join("")};`);
  for (const [id, n] of last) add(block.get(n)!, `e${id}${(replies.get(id) ?? []).map((r) => `+${r}`).join("")};`);
  return { first, last, at };
}
/** The comment markers inside a block (a table: inside any of its cells). */
export function edgesOf(n: PNode, e: Edges): string {
  if (n.type !== "table") return e.at.get(n) ?? "";
  let s = "";
  const walk = (x: PNode) => { s += e.at.get(x) ?? ""; x.content?.forEach(walk); };
  walk(n);
  return s;
}

/** Every run of blocks in the document: the body, then each table cell's content (cells can hold tables too). */
export function sequences(doc: PNode, fn: (seq: Flat[]) => void) {
  const walk = (nodes: PNode[] | undefined) => {
    const seq = flatten(nodes);
    fn(seq);
    for (const f of seq) if (f.node.type === "table") for (const row of f.node.content ?? []) for (const cell of row.content ?? []) walk(cell.content);
  };
  walk(doc.content);
}
/** The signatures of every sourced node, as the document is now. Run once after opening (and again once the editor
 *  has the document, since the editor may tidy what the importer made: then "unchanged" means unchanged by the user). */
export function baseline(source: DocxSource, doc: PNode, comments: DocComment[] = [], notes: Record<string, DocNote> = {}) {
  const sigs: Record<string, string[]> = {};
  const e = commentEdges(doc, comments);
  const take = (seq: Flat[]) => { for (const f of seq) { const w = f.node.attrs?.wid; if (typeof w === "string" && source.blocks[baseOf(w)]) (sigs[baseOf(w)] ??= [])[partOf(w)] = sigOf(f, edgesOf(f.node, e)); } };
  sequences(doc, take);
  for (const n of Object.values(notes)) sequences({ type: "doc", content: n.content }, take);
  source.sigs = sigs;
  // what the document holds as the editor first holds it: a save may lose only what's taken out after this
  source.atoms = modelAtoms(doc, notes, source.islands, comments, [source.notes?.footnote?.keep ?? "", source.notes?.endnote?.keep ?? ""]);
  // the notes as a whole: which ones, in which order, with which words (unchanged: the notes parts stay as they were)
  for (const kind of ["footnote", "endnote"] as const) if (source.notes?.[kind]) source.notes[kind]!.sig = notesSig(doc, notes, kind);
}
/** Which notes of one kind the text refers to, in order, and what each says. */
export function notesSig(doc: PNode, notes: Record<string, DocNote>, kind: NoteKind): string {
  const out: string[] = [];
  const walk = (n: PNode) => { if (n.type === "noteRef" && n.attrs?.kind === kind) { const note = notes[n.attrs.nid]; out.push(`${n.attrs.id ?? "new"}:${note ? hash(JSON.stringify(note.content.map((b) => canon(b)))) : "-"}`); } n.content?.forEach(walk); };
  walk(doc);
  return out.join("|");
}
