// A document → Word bytes by patching the file it came from (model.source, docx-keep.ts): every part of the package is
// carried through untouched — styles, numbering, theme, settings, fonts, headers and footers, comments, notes, custom
// XML, properties — and document.xml is rebuilt block by block. A block the user didn't change is written back exactly
// as it was; a changed one is written from its source element as a template (its paragraph and run properties kept,
// only what the user changed rewritten); what the editor doesn't edit (islands) goes back verbatim. A new document is
// the same thing over a fresh package (docx-export.ts makes it), so there is one writer. No DOM: runs in Node too.
//
// Built from ECMA-376 Part 1 (WordprocessingML: §17.3 paragraphs and runs, §17.4 tables, §17.6 sections, §17.9
// numbering, §17.7 styles, §17.16 fields, §20.4 DrawingML pictures in Word) and [MS-OI29500] on how Word reads them.
import { zipSync } from "fflate";
import { decode, els, kid, kids, parseXml, type X } from "../xml.ts";
import { CT, NS, Pkg, REL, appendToRoot, decodeXml, encodingProblem, clone, escAttr, escText, el, hoistNamespaces, insertInRoot, needsPreserve, openRoot, parseAt, put, resolveTarget, setOn, setRootAttr, setRootChild, settingOn, xmlOf, type XS } from "./ooxml.ts";
import { baseOf, commentEdges, edgesOf, flatten, sigOf, type Ctx, type DocxSource, type Edges, type Flat } from "./docx-keep.ts";
import { dropAnchors, writeComments, type DocComment } from "./docx-comments.ts";
import { checkXml } from "../xml-check.ts";
import { docxSaveProblem, modelAtoms } from "./docx-check.ts";
import { readSect as readSectOf } from "./docx-import.ts";
import { decided, headerFooterParts } from "./stories.ts";
import { notesSig } from "./docx-keep.ts";
import { withoutOrphanMarks } from "./xref.ts";
import type { DocNote, NoteKind } from "./notes.ts";
import { TOC_INSTR, tocXml } from "./toc.ts";
import { setBoxLines } from "./textbox.ts";
import { FORMAT_MARKS, HEADING, HEADING_SPACE, LIST_INDENT, OS_AUTHOR, PAGES, PARA_KEYS, dataUrlBytes, listNumbering, ptOf, resolvePara, sectOf, type DocModel, type DocSettings, type Mark, type PNode, type ParaKind, type SectProps } from "./model.ts";

const tw = (pt: number) => Math.round(pt * 20);   // points → twips
const HL: Record<string, string> = { "#ffff00": "yellow", "#00ff00": "green", "#00ffff": "cyan", "#ff00ff": "magenta", "#0000ff": "blue", "#ff0000": "red", "#000080": "darkBlue", "#008080": "darkCyan", "#008000": "darkGreen", "#800080": "darkMagenta", "#800000": "darkRed", "#808000": "darkYellow", "#808080": "darkGray", "#c0c0c0": "lightGray", "#000000": "black" };
const hex = (c: string | null | undefined) => { const m = /^#?([0-9a-f]{6})$/i.exec(c ?? "") ?? /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c ?? ""); return m ? (m.length === 2 ? m[1] : m[1] + m[1] + m[2] + m[2] + m[3] + m[3]).toUpperCase() : undefined; };
const IMG_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/bmp": "bmp" };

type ListCtx = NonNullable<Ctx["list"]>;
type RevMark = Extract<Mark, { type: "insertion" | "deletion" }>;
const isIsland = (n: PNode) => n.type === "island" || n.type === "islandMark" || n.type === "islandBlock" || n.type === "toc";

/** A save the writer refused: what it would have written isn't well-formed XML. */
export class SaveRefused extends Error {}

/** Guard B: every XML part this save puts out other than exactly as the opened file had it (and every part of a new
 *  package) must be good, or the save is refused and nothing is written: its bytes valid in the encoding they and
 *  their declaration give (`encodingProblem`), and its XML well-formed with its prefixes declared. Written as text or
 *  as bytes, it's what goes out that's checked. A part that goes out byte for byte as it came is the file's own, a
 *  defect it already had included (another program's harmless slip mustn't stop every later save). Returns the
 *  package's files, checked. */
export function guard(pkg: Pkg, original: Record<string, Uint8Array> = {}): Record<string, Uint8Array> {
  const out = pkg.files();
  for (const [part, now] of Object.entries(out)) {
    if (!/\.(xml|rels)$/i.test(part)) continue; // (legacy VML parts may hold HTML-style <br>: never re-checked)
    const was = original[part];
    if (was && sameBytes(was, now)) continue; // as the file had it
    const why = encodingProblem(now) ?? checkXml(decodeXml(now));
    if (why) throw new SaveRefused(`Not saved: the Word file came out broken (${part}: ${why}). Nothing was written; the file is as it was. Undo the last change and save again.`);
  }
  return out;
}
const sameBytes = (a: Uint8Array, b: Uint8Array | undefined) => !!b && a.length === b.length && a.every((x, i) => x === b[i]);
/** `out.revIds`: the number each tracked change made or kept here got in the file (by its id in the editor), for
 *  finding one change again in the written XML (crosscheck.ts). */
/** A move's range markers without their other half, left out: one half sits between two paragraphs (kept with the
 *  paragraph after it), and a join or a deletion that took that paragraph away took the half with it. A range end
 *  with no start would be left in the file whatever is decided (stories.ts decideXml pairs them by the start). */
function unpairedMovesOut(xml: string, around = ""): string {
  const seen = (kind: string, edge: string) => new Set([...(xml + around).matchAll(new RegExp(`<w:${kind}Range${edge}\\b[^>]*?\\bw:id="([^"]*)"`, "g"))].map((m) => m[1]));
  let out = xml;
  for (const kind of ["moveFrom", "moveTo"]) {
    const starts = seen(kind, "Start"), ends = seen(kind, "End");
    out = out.replace(new RegExp(`<w:${kind}Range(Start|End)\\b[^>]*?\\bw:id="([^"]*)"[^>]*\\/>`, "g"), (m, edge: string, id: string) => ((edge === "Start" ? ends : starts).has(id) ? m : ""));
  }
  return out;
}
export function writeDocx(model: DocModel, source: DocxSource, out?: { revIds?: Map<string, string> }): Uint8Array {
  const w = new Writer(model, source), bytes = w.run();
  if (out) out.revIds = w.revIds;
  return bytes;
}

class Writer {
  pkg: Pkg;
  s: DocSettings;
  src: DocxSource;
  base: string;                         // "word/"
  stylesX: X | undefined;
  styleByName = new Map<string, string>(); // lower-case name → id
  styleIds = new Set<string>();
  newStyles: string[] = [];
  numX: X | undefined;
  newAbstract: string[] = []; newNums: string[] = [];
  nextAbstract = 0; nextNum = 1;
  listNum = new Map<PNode, string>();    // a list in the editor → its numId in the file
  occ = new Map<string, number>();      // block key → how many nodes carry it now
  dupIslands = new Set<string>(); dupImages = new Set<string>();
  seen = new Set<string>();             // block keys written so far (ids and loose markup go with the first)
  islandsDone = new Set<string>(); imagesDone = new Set<string>();
  docPr = 0;
  pageChanged: boolean;
  edges: Edges;
  part: string;                         // the part being written (document.xml, or footnotes.xml for a note): its relationships
  noteKind: NoteKind | null = null;     // writing a note's words: new paragraphs take the note text style
  noteIds: Record<NoteKind, Map<string, string>> = { footnote: new Map(), endnote: new Map() }; // a note → its w:id
  nextNote: Record<NoteKind, number> = { footnote: 1, endnote: 1 };
  deadMove: (xml: string) => boolean = () => false;
  comments: DocComment[];               // what goes to comments.xml
  replies = new Map<string, string[]>();

  model: DocModel;
  constructor(model: DocModel, source: DocxSource) {
    // a bookmark half whose other half was deleted goes too (xref.ts orphanMarks), in the text and in each note
    const notes = model.notes ? Object.fromEntries(Object.entries(model.notes).map(([k, n]) => [k, { ...n, content: withoutOrphanMarks(n.content, source.islands) }])) : model.notes;
    this.model = model = { ...model, doc: { ...model.doc, content: withoutOrphanMarks(model.doc.content ?? [], source.islands) }, notes };
    this.src = source;
    this.part = source.main;
    this.pkg = new Pkg(source.zip);
    this.s = model.settings;
    this.base = source.main.includes("/") ? source.main.slice(0, source.main.lastIndexOf("/") + 1) : "";
    this.stylesX = this.pkg.read(`${this.base}styles.xml`) ? parseXml(this.pkg.read(`${this.base}styles.xml`)!) : undefined;
    for (const st of kids(this.stylesX, "w:style")) {
      const id = st.attrs["w:styleId"];
      if (!id) continue;
      this.styleIds.add(id);
      const name = kid(st, "w:name")?.attrs["w:val"];
      if (name && !this.styleByName.has(name.toLowerCase())) this.styleByName.set(name.toLowerCase(), id);
    }
    this.numX = this.pkg.read(`${this.base}numbering.xml`) ? parseXml(this.pkg.read(`${this.base}numbering.xml`)!) : undefined;
    this.nextAbstract = Math.max(-1, ...kids(this.numX, "w:abstractNum").map((a) => Number(a.attrs["w:abstractNumId"]) || 0)) + 1;
    this.nextNum = Math.max(0, ...kids(this.numX, "w:num").map((a) => Number(a.attrs["w:numId"]) || 0)) + 1;
    this.docPr = Math.max(0, ...[...(this.pkg.read(source.main) ?? "").matchAll(/<wp:docPr\b[^>]*\bid="(\d+)"/g)].map((m) => Number(m[1]) % 1e9)) + 1;
    // comments: placed ones go where their mark is now (one whose text is all gone goes too, as in Word); ones the
    // editor couldn't place stay as they are
    const placed = new Set(source.placed ?? []), all = model.comments ?? [];
    this.edges = commentEdges(model.doc, all);
    const ours = (c: DocComment) => placed.has(c.id) || !source.comments?.[c.id]; // its markers are the writer's to place
    const tops = new Set(all.filter((c) => !c.parent && (!ours(c) || this.edges.first.has(c.id))).map((c) => c.id));
    this.comments = all.filter((c) => (!c.parent ? tops.has(c.id) : tops.has(c.parent) || !ours(c)));
    for (const c of this.comments) if (c.parent && ours(c) && this.edges.first.has(c.parent)) (this.replies.get(c.parent) ?? this.replies.set(c.parent, []).get(c.parent)!).push(c.id);
    const a = source.settings, b = this.s;
    this.pageChanged = a.page !== b.page || a.margins.top !== b.margins.top || a.margins.right !== b.margins.right || a.margins.bottom !== b.margins.bottom || a.margins.left !== b.margins.left;
  }

  run(): Uint8Array {
    // count what the document holds now: a block or island that shows up twice (a paste) is written once in full
    const isl = new Map<string, number>(), imgs = new Map<string, number>();
    const visit = (n: PNode) => {
      const w = n.attrs?.wid;
      if (typeof w === "string") { if (n.type === "image") imgs.set(w, (imgs.get(w) ?? 0) + 1); else this.occ.set(baseOf(w), (this.occ.get(baseOf(w)) ?? 0) + 1); }
      if (isIsland(n) && n.attrs?.id) isl.set(n.attrs.id, (isl.get(n.attrs.id) ?? 0) + 1);
      for (const c of n.content ?? []) visit(c);
    };
    visit(this.model.doc);
    for (const n of this.referenced()) for (const b of n.content) visit(b);
    for (const [k, v] of isl) if (v > 1) this.dupIslands.add(k);
    // an updated table of contents is written whole; the old field's end, left at the start of the next paragraph, goes
    const drop = (n: PNode) => { if (n.type === "toc" && n.attrs?.changed && n.attrs?.tail) { this.dupIslands.add(n.attrs.tail); this.islandsDone.add(n.attrs.tail); } n.content?.forEach(drop); };
    drop(this.model.doc);
    // a move's range markers stay only while some of the move is still tracked (accepting or rejecting it ends it)
    const live = new Set<string>();
    const moves = (n: PNode) => {
      for (const m of n.marks ?? []) if ((m.type === "insertion" || m.type === "deletion") && (m as RevMark).attrs.move) live.add(String((m as RevMark).attrs.move));
      for (const k of ["pIns", "pDel"]) if (n.attrs?.[k]?.move) live.add(String(n.attrs[k].move)); // a moved paragraph's mark
      n.content?.forEach(moves);
    };
    moves(this.model.doc);
    for (const note of Object.values(this.model.notes ?? {})) note.content.forEach(moves);
    const names = new Map<string, string>();
    const starts = [...Object.values(this.src.islands), ...Object.values(this.src.blocks).map((b) => b.pre ?? ""), this.src.tail ?? ""];
    for (const x of starts) for (const m of x.matchAll(/<w:move(?:From|To)RangeStart\b[^>]*>/g)) { const id = /\bw:id="([^"]+)"/.exec(m[0])?.[1], name = /\bw:name="([^"]+)"/.exec(m[0])?.[1]; if (id && name) names.set(id, name); }
    this.deadMove = (xml: string) => { const m = /^<w:move(?:From|To)Range(?:Start|End)\b[^>]*?\bw:id="([^"]+)"/.exec(xml); return !!m && names.has(m[1]) && !live.has(names.get(m[1])!); };
    for (const [k, v] of imgs) if (v > 1) this.dupImages.add(k);

    let body = unpairedMovesOut(this.blocks(this.model.doc.content), this.loose(this.src.tail ?? ""));
    if (!/<\/w:p>$|<w:p\/>$/.test(body)) body += "<w:p/>"; // the body ends with a paragraph, never a table
    const doc = this.root(this.src.head) + body + this.loose(this.src.tail) + this.sectXml(this.src.sect, true) + this.src.end;
    this.pkg.write(this.src.main, doc);
    this.finish();
    // every prefix a written part uses is declared on its root (a rebuilt run keeps <w14:glow> but not the xmlns:w14 the
    // original run carried itself)
    // (only a part that needs it: an untouched one stays byte for byte)
    for (const part of this.pkg.touched) if (/\.xml$/i.test(part) && part !== "[Content_Types].xml" && !(this.src.zip[part] && sameBytes(this.src.zip[part], this.pkg.bytes[part])) && /never declared/.test(checkXml(this.pkg.read(part)!) ?? "")) this.pkg.write(part, hoistNamespaces(this.pkg.read(part)!));
    const files = guard(this.pkg, this.src.zip);
    // the package holds together, and nothing the document held is lost without the owner's doing (docx-check.ts)
    const atoms = this.src.atoms ? { opened: this.src.atoms, now: modelAtoms(this.model.doc, this.model.notes, this.src.islands, this.model.comments, [this.keptNotes("footnote"), this.keptNotes("endnote")]) } : undefined;
    const why = docxSaveProblem(this.src.zip, files, atoms);
    if (why) throw new SaveRefused(why);
    const ordered: Record<string, Uint8Array> = {};
    if (files["[Content_Types].xml"]) ordered["[Content_Types].xml"] = files["[Content_Types].xml"];
    for (const [k, v] of Object.entries(files)) if (k !== "[Content_Types].xml") ordered[k] = v;
    return zipSync(ordered, { level: 6 });
  }

  // ── blocks ──
  /** A new section's base (a section break put in here): the whole sectPr of the section it was split from, the next
   *  section's as the file has it (Word copies it whole), the last one's when it's the last section split. */
  sectBase = new Map<PNode, string>();
  /** A section's layout as the model holds it now, the one answer every reader takes (the paragraph that ends it
   *  being written, a new section split from it): Word's earlier sectPr when a change to it was rejected (`sectPr`,
   *  with the header and footer references the section has), else its own from the file (`tplSect`, what its
   *  template's mark holds: `wasSect` its layout then), else, for a section made here, the whole of the section it was
   *  split from (`base`, that one's layout now), then the layout the editor gives it written over that. No change. */
  sectFor(n: PNode, tplSect: X | undefined, wasSect: unknown, base: string | undefined): X {
    const sp = sectOf(n.attrs?.sect)!, back = typeof n.attrs?.sectPr === "string" && n.attrs.sectPr ? parseXml(n.attrs.sectPr) : null;
    const had = back ? el("w:sectPr", {}, ...[...(tplSect ? tplSect.kids : []).filter((k): k is X => typeof k !== "string" && /^w:(headerReference|footerReference)$/.test(k.tag)), ...back.kids.filter((k): k is X => typeof k !== "string" && !/^w:(headerReference|footerReference|sectPrChange)$/.test(k.tag))].map(clone)) : tplSect;
    const was = back ? readSectOf(back) : sectOf(wasSect);
    const x: X = had ? clone(had) : base ? clone(parseXml(base)) : this.src.sect ? clone(parseXml(this.src.sect)) : el("w:sectPr");
    if (!had || !was) this.applySect(x, sp, null);
    else if (JSON.stringify(was) !== JSON.stringify(sp)) this.applySect(x, sp, was);
    put(x, "w:sectPrChange", null);
    return x;
  }
  blocks(nodes: PNode[] | undefined, cell = false): string {
    const seq = flatten(nodes);
    if (!cell) this.owners(nodes);
    if (!cell) {
      // (from the last section back: each one's layout now is the base of a section made here just before it; a
      // paragraph's template is its key's, at its first place in the text)
      const firstAt = new Map<string, number>();
      seq.forEach((f, i) => { const w = f.node.attrs?.wid; if (typeof w === "string" && !firstAt.has(baseOf(w))) firstAt.set(baseOf(w), i); });
      let base = this.src.sect;
      for (let i = seq.length - 1; i >= 0; i--) {
        const n = seq[i].node, w = n.attrs?.wid;
        if (!n.attrs?.sect) continue;
        // (its first place: its template; a copy of it elsewhere is a section made here)
        const b = typeof w === "string" ? baseOf(w) : undefined, blk = b && firstAt.get(b) === i ? this.src.blocks[b] : undefined;
        const own = blk?.tpl?.tag === "w:p" ? kid(kid(blk.tpl, "w:pPr"), "w:sectPr") : undefined;
        if (!own && base) this.sectBase.set(n, base);
        base = xmlOf(this.sectFor(n, own, blk?.attrs0?.sect, base));
      }
    }
    let out = "";
    for (let i = 0; i < seq.length; i++) {
      const f = seq[i], w = f.node.attrs?.wid;
      if (typeof w === "string" && this.ownerOf.get(w) === f.node) {
        const n = this.verbatim(seq, i, w);
        this.ownerOf.delete(w);
        this.owned.delete(w);
        if (n) { out += this.loose(this.src.blocks[w].pre ?? "") + this.src.blocks[w].xml; this.seen.add(w); i += n - 1; continue; }
      }
      out += this.block(f, cell);
    }
    return out;
  }
  /** A block the file had, unchanged, is written back as it was wherever it now sits among its copies (a paragraph
   *  split off it by Enter, before or after it, a paste, a copy of the table it sits in): the first occurrence, in the
   *  order the story is written, cells included, that is unchanged. The copies are written from it as a template,
   *  without its own ids and the markup before it. A table written back whole takes the blocks inside it with it. */
  owners(nodes: PNode[] | undefined) {
    const within = (n: PNode) => { const w = n.attrs?.wid; if (typeof w === "string") { const b = baseOf(w); this.ownerOf.delete(b); this.claimed.add(b); this.owned.add(b); } n.content?.forEach(within); };
    const scan = (ns: PNode[] | undefined) => {
      const seq = flatten(ns);
      for (let i = 0; i < seq.length; i++) {
        const n = seq[i].node, w = n.attrs?.wid;
        if (typeof w === "string" && !w.includes(".", w.lastIndexOf(":")) && this.src.blocks[w] && !this.seen.has(w) && !this.ownerOf.has(w) && !this.claimed.has(w)) {
          const k = this.verbatim(seq, i, w, true);
          if (k) {
            for (let j = 0; j < k; j++) seq[i + j].node.content?.forEach(within);
            this.ownerOf.set(w, n);
            this.owned.add(w);
            i += k - 1;
            continue;
          }
        }
        if (n.type === "table") for (const r of n.content ?? []) for (const c of r.content ?? []) scan(c.content);
      }
    };
    scan(nodes);
  }
  /** Loose markup between blocks, less the range markers of a move that has been decided. */
  loose(xml: string): string { return xml.replace(/<w:move(?:From|To)Range(?:Start|End)\b[^>]*\/>/g, (m) => (this.deadMove(m) ? "" : m)); }
  /** How many nodes, from i on, are the untouched block `w` (0 = it changed). */
  verbatim(seq: Flat[], i: number, w: string, look = false): number {
    const sigs = this.src.sigs[w];
    // (a copy of it elsewhere, a paragraph split off it by Enter or a paste, doesn't stop the first, unchanged, from being
    // written back as it was: the copy is written from it as a template)
    if (!sigs?.length || (this.occ.get(w) ?? 0) < sigs.length) return 0;
    for (let j = 0; j < sigs.length; j++) {
      const f = seq[i + j];
      if (!f || f.node.attrs?.wid !== (j ? `${w}.${j}` : w) || sigOf(f, edgesOf(f.node, this.edges)) !== sigs[j]) return 0;
      if (this.pageChanged && f.node.attrs?.sect) return 0; // its section's page setup is being rewritten
      let dup = false;
      const look = (n: PNode) => { if ((isIsland(n) && this.dupIslands.has(n.attrs?.id)) || (n.type === "image" && this.dupImages.has(n.attrs?.wid)) || (n.type === "noteRef" && !this.model.notes?.[n.attrs?.nid])) dup = true; n.content?.forEach(look); };
      look(f.node);
      if (dup) return 0;
    }
    if (look) return sigs.length; // (only asked whether it could be)
    // what it contains is written with it
    const mark = (n: PNode) => { if (n.type === "noteRef") this.noteRun(n); if (isIsland(n)) this.islandsDone.add(n.attrs?.id); if (n.type === "image" && n.attrs?.wid) this.imagesDone.add(n.attrs.wid); if (typeof n.attrs?.wid === "string") this.seen.add(baseOf(n.attrs.wid)); n.content?.forEach(mark); };
    for (let j = 0; j < sigs.length; j++) mark(seq[i + j].node);
    return sigs.length;
  }
  block(f: Flat, cell = false): string {
    const n = f.node, w = typeof n.attrs?.wid === "string" ? baseOf(n.attrs.wid) : null;
    const pre = w && !this.seen.has(w) && !this.owned.has(w) ? this.loose(this.src.blocks[w]?.pre ?? "") : "";
    switch (n.type) {
      case "paragraph": case "heading": return pre + this.para(n, f.ctx, undefined, cell);
      case "codeBlock": {
        const lines = (n.content ?? []).map((t) => t.text ?? "").join("").split("\n");
        // (a Markdown document's code block, or one the OS made: a paragraph in the Code style a line, the look its style's,
        // as Word holds code; it opens again as those paragraphs, review round 15)
        return pre + lines.map((l) => this.para({ type: "paragraph", attrs: { wid: n.attrs?.wid }, content: l ? [{ type: "text", text: l }] : [] }, f.ctx, "code")).join("");
      }
      case "horizontalRule": return pre + this.para({ type: "paragraph", attrs: { wid: n.attrs?.wid } }, f.ctx, "rule");
      case "pageBreak": {
        if (w) this.seen.add(w);
        // a break that was part of a Word paragraph keeps that paragraph's properties (its style, its mark's look),
        // less what belongs to the paragraph alone: its section, a page break before it, its own tracked changes
        const tpl = w ? this.src.blocks[w]?.tpl : undefined, own = tpl?.tag === "w:p" ? kid(tpl, "w:pPr") : undefined;
        let pPr = '<w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr>';
        if (own) {
          const x = clone(own);
          for (const t of ["w:sectPr", "w:pageBreakBefore", "w:pPrChange"]) put(x, t, null);
          const mark = kid(x, "w:rPr");
          if (mark) mark.kids = mark.kids.filter((k) => typeof k === "string" || !/^w:(ins|del|moveFrom|moveTo|rPrChange)$/.test(k.tag));
          pPr = x.kids.length ? xmlOf(x) : "";
        }
        return `${pre}<w:p>${pPr}<w:r><w:br w:type="page"/></w:r></w:p>`;
      }
      case "table": return pre + this.table(n);
      case "islandBlock": return this.island(n);
      case "toc": return this.toc(n);
    }
    return "";
  }
  /** A table of contents: as Word wrote it until it's updated here; then Word's own structure from its entries. */
  toc(n: PNode): string {
    const id = n.attrs?.id;
    if (id && !n.attrs?.changed && id in this.src.islands) return this.island(n);
    if (id) this.islandsDone.add(id);
    const width = PAGES[this.s.page].w - (this.s.margins.left + this.s.margins.right) * 72;
    // bookmarks that started (or ended) in the old table and run on outside it (Word leaves a heading's older _Toc
    // bookmarks starting just before its table) keep their ends: they go around the new one
    const old = String(n.attrs?.xml || (id && this.src.islands[id]) || ""), ids = (re: RegExp) => [...old.matchAll(re)];
    const starts = ids(/<w:bookmarkStart\b[^>]*\bw:id="(-?\d+)"[^>]*\/>/g), ends = ids(/<w:bookmarkEnd\b[^>]*\bw:id="(-?\d+)"[^>]*\/>/g);
    const open = starts.filter((m) => !ends.some((e) => e[1] === m[1])).map((m) => m[0]).join(""), shut = ends.filter((e) => !starts.some((m) => m[1] === e[1])).map((e) => e[0]).join("");
    const ins = n.attrs?.ins as { id?: unknown; author?: unknown; date?: unknown } | null | undefined;
    const rev = ins ? `w:id="${this.revId(String(ins.id))}" w:author="${xmlAttr(String(ins.author ?? ""))}" w:date="${xmlAttr(String(ins.date ?? ""))}"` : undefined;
    return open + tocXml(n.attrs?.entries ?? [], String(n.attrs?.instr || TOC_INSTR), width, (level) => this.tocStyle(level), this.tocStyle(0), String(n.attrs?.title ?? ""), rev) + shut;
  }
  /** "toc 1"… (and "TOC Heading" for 0): the document's own, else Word's look (each level a little further in). */
  tocStyle(level: number): string {
    const name = level ? `toc ${level}` : "toc heading";
    const id = this.styleByName.get(name);
    if (id) return id;
    const want = level ? `TOC${level}` : "TOCHeading";
    if (this.styleIds.has(want)) return want;
    this.newStyles.push(level
      ? `<w:style w:type="paragraph" w:styleId="${want}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="100"/><w:ind w:left="${(level - 1) * 240}" w:firstLine="0"/></w:pPr></w:style>`
      : `<w:style w:type="paragraph" w:styleId="${want}"><w:name w:val="TOC Heading"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:unhideWhenUsed/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:ind w:firstLine="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="${Math.round(this.s.size * 1.3 * 2)}"/></w:rPr></w:style>`);
    this.styleByName.set(name, want); this.styleIds.add(want);
    return want;
  }
  island(n: PNode): string {
    const id = n.attrs?.id;
    if (!id || this.islandsDone.has(id)) return "";
    this.islandsDone.add(id);
    // made here (a cross-reference, a bookmark), updated here (a cross-reference's result) or decided here (its tracked
    // changes accepted or rejected, stories.ts): it carries its own XML, which an edit of a text box's words then
    // changes as it would the file's; a new bookmark's start and end share a number
    // (a tracked change made inside it here, a text box's: its id numbered as the text's are; a copy's drawing, a
    // number no other drawing in the file has: clipboard.ts copiedXml)
    const made = typeof n.attrs?.xml === "string" && n.attrs.xml ? (n.attrs.xml as string).replace(/\bw:id="bm:([^"]*)"/g, (_: string, k: string) => `w:id="${this.madeMarks.get(k) ?? this.madeMarks.set(k, this.bookmarkId()).get(k)}"`).replace(/\bw:id="rv:([^"]*)"/g, (_: string, k: string) => `w:id="${this.revId(k)}"`).replace(/(<wp:docPr\b[^>]*?\bid=")dp:[^"]*"/g, (_: string, head: string) => `${head}${this.docPr++}"`) : "";
    // never drop one quietly: an island this file doesn't hold (pasted from another document) can't be saved here
    if (!made && !(id in this.src.islands)) {
      throw new Error(`Not saved: this document holds ${n.attrs?.label ? `a ${String(n.attrs.label).toLowerCase()}` : "something"} from another Word file, which can't be written into this one. Undo the paste or delete it, then save.`);
    }
    let xml = made || this.src.islands[id];
    if (n.attrs?.kind === "textbox" && Array.isArray(n.attrs.edit)) xml = setBoxLines(xml, n.attrs.edit.map(String)); // its words, edited here
    // a field's runs say whether they're deleted: w:delText / w:delInstrText inside a deletion, w:t / w:instrText
    // outside one (§17.13.5.14, §17.16.13). A deletion rejected (or one made here) changes which they need.
    if ((n.attrs?.kind === "marker" || n.attrs?.kind === "field") && !/<w:txbxContent\b/.test(xml)) xml = deletedText(xml, (n.marks ?? []).some((m) => m.type === "deletion" && !(m as RevMark).attrs.move));
    return this.deadMove(xml) ? "" : xml;
  }

  // ── paragraphs ──
  para(n: PNode, ctx: Ctx, as?: "code" | "rule", cell = false): string {
    const w = typeof n.attrs?.wid === "string" ? baseOf(n.attrs.wid) : null;
    const blk = w ? this.src.blocks[w] : undefined;
    const tpl = blk?.tpl && blk.tpl.tag === "w:p" ? blk.tpl : undefined;
    const first = !!w && !this.seen.has(w) && !this.owned.has(w);
    if (w) this.seen.add(w);
    let a0 = (tpl ? blk!.attrs0 : undefined) ?? {};
    const level = n.type === "heading" ? Math.min(4, Math.max(1, Number(n.attrs?.level) || 1)) : 0;
    const list = ctx.list as ListCtx | undefined;
    const kind: ParaKind = level ? "heading" : list ? "item" : ctx.quote ? "quote" : cell ? "cell" : n.attrs?.codeStyle && !as ? "code" : "body";
    const pPr = tpl && kid(tpl, "w:pPr") ? clone(kid(tpl, "w:pPr")!) : el("w:pPr");
    // a rejected Word paragraph change: its whole earlier pPr is the template now (the mark's rPr and the section stay),
    // and what the paragraph said when it was rejected is what that pPr says (formatting set since is written over it)
    type Spot = { level: number; ordered: boolean; numId: string | null; first: boolean } | null;
    const given = typeof n.attrs?.ppr === "string" ? { xml: n.attrs.ppr as string, at: null, list: undefined } : n.attrs?.ppr && typeof n.attrs.ppr.xml === "string" ? n.attrs.ppr as { xml: string; at: Record<string, unknown> | null; list?: Spot } : null;
    if (given) {
      const prev = parseXml(given.xml);
      pPr.kids = pPr.kids.filter((k) => typeof k !== "string" && (k.tag === "w:rPr" || k.tag === "w:sectPr"));
      for (const k of prev.kids) if (typeof k !== "string" && k.tag !== "w:rPr" && k.tag !== "w:sectPr" && k.tag !== "w:pPrChange") put(pPr, k.tag, clone(k));
      // (in a code style or not, a quote style or not, as that pPr says: a quote whose earlier pPr was a quote's is
      // that pPr exactly, with no quote's indent of the editor's written over it)
      a0 = { ...a0, ...Object.fromEntries(PARA_KEYS.map((k) => [k, given.at ? given.at[k] ?? null : n.attrs?.[k] ?? null])), codeStyle: this.codeStyleId(kid(prev, "w:pStyle")?.attrs["w:val"]) || null, quote0: this.quoteStyleId(kid(prev, "w:pStyle")?.attrs["w:val"]) };
    }
    // the section this paragraph ends: its own sectPr, with whatever of its layout the user changed; a new section
    // starts from the last section's (its headers, margins) with the layout set here (§17.6.17)
    const sp = sectOf(n.attrs?.sect);
    if (!sp) put(pPr, "w:sectPr", null);
    else {
      let x = this.sectFor(n, kid(pPr, "w:sectPr"), a0.sect, this.sectBase.get(n));
      if (this.pageChanged) x = parseXml(this.sectXml(xmlOf(x), false));
      // its layout's change while it's pending (§17.13.5.32): the earlier layout, without the header and footer
      // references (CT_SectPrBase); decided, none
      put(x, "w:sectPrChange", null);
      const ps = n.attrs?.pSect, old = ps?.was ? sectOf(ps.was) : null;
      // (Word's own earlier sectPr, as the file had it: the whole of it)
      if (ps && typeof ps.xml === "string" && ps.xml) put(x, "w:sectPrChange", el("w:sectPrChange", { "w:id": this.revId(String(ps.id)), "w:author": String(ps.author ?? ""), "w:date": String(ps.date ?? "") }, parseXml(ps.xml)));
      else if (ps && old) {
        const was = clone(x);
        was.kids = was.kids.filter((k) => typeof k === "string" || !/^w:(headerReference|footerReference|sectPrChange)$/.test(k.tag));
        this.applySect(was, old, null);
        put(x, "w:sectPrChange", el("w:sectPrChange", { "w:id": this.revId(String(ps.id)), "w:author": String(ps.author ?? ""), "w:date": String(ps.date ?? "") }, was));
      }
      put(pPr, "w:sectPr", x);
    }
    if (!n.attrs?.breakBefore) put(pPr, "w:pageBreakBefore", null);
    else if (!kid(pPr, "w:pageBreakBefore")) put(pPr, "w:pageBreakBefore", el("w:pageBreakBefore"));

    // the style: a heading's, a quote's, code's; otherwise whatever the paragraph had
    // (a rejected change's earlier pPr says the style itself, whatever it is: kept while the paragraph is still what it
    // was when the change was rejected, its kind and level; one decided before that was remembered, by its style)
    const g = given as { xml: string; type?: string; level?: number } | null, givenStyle = g ? kid(parseXml(g.xml), "w:pStyle")?.attrs["w:val"] : undefined;
    // (a quote then as the pPr being written says: a rejected change's earlier pPr is the template now, review round 20)
    const was = { heading: g ? (g.type ? (g.type === "heading" ? Number(g.level) || 1 : 0) : level && givenStyle === this.headingStyle(level) ? level : 0) : a0.type0 === "heading" ? Number(a0.level) || 1 : 0, quote: g ? this.quoteStyleId(givenStyle) : !!a0.quote0, code: a0.type0 === "codeBlock" };
    if (level) { if (was.heading !== level) { put(pPr, "w:pStyle", el("w:pStyle", { "w:val": this.headingStyle(level) })); put(pPr, "w:outlineLvl", null); } }
    else if (as === "code") { if (!was.code) put(pPr, "w:pStyle", el("w:pStyle", { "w:val": this.style("code") })); }
    else if (as === "rule") { if (!tpl) { if (this.styleIds.has("Rule")) put(pPr, "w:pStyle", el("w:pStyle", { "w:val": "Rule" })); put(pPr, "w:pBdr", el("w:pBdr", {}, el("w:bottom", { "w:val": "single", "w:sz": 6, "w:space": 1, "w:color": "808080" }))); setOn(pPr, "w:spacing", { "w:before": 120, "w:after": 120 }); setOn(pPr, "w:ind", { "w:left": 0, "w:firstLine": 0 }); } }
    else if (ctx.quote && !was.quote) put(pPr, "w:pStyle", el("w:pStyle", { "w:val": this.style("quote") }));
    else if (this.noteKind && !tpl) put(pPr, "w:pStyle", el("w:pStyle", { "w:val": this.style(this.noteKind === "footnote" ? "footnoteText" : "endnoteText") }));
    else if ((was.heading || (was.quote && !ctx.quote) || was.code)) { put(pPr, "w:pStyle", null); put(pPr, "w:outlineLvl", null); }
    // a paragraph in a code style: its own (Source Code, say) while it has one, the code style when it's made code here;
    // made a paragraph again here, its style goes
    if (!level && !as) {
      const isCode = this.codeStyleId(kid(pPr, "w:pStyle")?.attrs["w:val"]);
      if (n.attrs?.codeStyle && !isCode) put(pPr, "w:pStyle", el("w:pStyle", { "w:val": this.style("code") }));
      else if (!n.attrs?.codeStyle && isCode) put(pPr, "w:pStyle", null);
    }

    // tracked changes on the paragraph: its mark inserted / deleted (in the mark's rPr), its properties changed
    const pmark = (() => { let r = kid(pPr, "w:rPr"); if (!r) { r = el("w:rPr"); put(pPr, "w:rPr", r); } return r; })();
    for (const [k, tag, moved] of [["pIns", "w:ins", "w:moveTo"], ["pDel", "w:del", "w:moveFrom"]] as const) {
      const r = n.attrs?.[k], x = r ? el(r.move ? moved : tag, { "w:id": this.revId(String(r.id)), "w:author": r.author ?? "", "w:date": r.date ?? "" }) : null;
      put(pmark, tag, r && !r.move ? x : null);
      put(pmark, moved, r?.move ? x : null);
    }
    // the mark's own formatting: its change kept while it's pending; decided, the formatting it was given (§17.13.5.30)
    if (typeof n.attrs?.markRpr === "string") {
      const keep = pmark.kids.filter((k) => typeof k !== "string" && /^w:(ins|del|moveFrom|moveTo)$/.test(k.tag));
      pmark.kids = keep;
      for (const k of parseXml(`<w:rPr xmlns:w="${NS.w}">${n.attrs.markRpr}</w:rPr>`).kids) if (typeof k !== "string") put(pmark, k.tag, k);
    } else if (n.attrs?.pMark && typeof n.attrs.pMark.now === "string") {
      // pending: written from the change itself (what the mark is now, what it was), so a mark that a paste or a join
      // carried onto another paragraph says its own formatting, not that paragraph's
      const pm = n.attrs.pMark, keep = pmark.kids.filter((k) => typeof k !== "string" && /^w:(ins|del|moveFrom|moveTo)$/.test(k.tag));
      pmark.kids = keep;
      for (const k of parseXml(`<w:rPr xmlns:w="${NS.w}">${pm.now}</w:rPr>`).kids) if (typeof k !== "string") put(pmark, k.tag, k);
      const chg = parseXml(`<w:rPrChange xmlns:w="${NS.w}" w:id="${this.revId(String(pm.id))}" w:author="${xmlAttr(String(pm.author ?? ""))}" w:date="${xmlAttr(String(pm.date ?? ""))}"><w:rPr>${pm.was ?? ""}</w:rPr></w:rPrChange>`);
      delete chg.attrs["xmlns:w"];
      put(pmark, "w:rPrChange", chg);
    } else if (!n.attrs?.pMark) put(pmark, "w:rPrChange", null);
    if (!pmark.kids.length) put(pPr, "w:rPr", null);
    const pc = n.attrs?.pChange;
    if (!pc) put(pPr, "w:pPrChange", null);
    else if (!(a0.pChange && a0.pChange.id === pc.id && kid(pPr, "w:pPrChange"))) {
      // the COMPLETE earlier pPr (§17.13.5.29): Word's own when it recorded the change, else, for one recorded here, this
      // paragraph's own pPr (style, numbering, keep with next… as the file had them) with what it said before
      // (what it was then: in or out of a list as it was then, when the change moved it in the lists)
      const spot = pc.before && "list" in pc.before ? (pc.before.list as Spot) : undefined;
      const listThen = spot === undefined ? list : spot ? ({ ...list, ...spot } as ListCtx) : undefined;
      const kindAt: ParaKind = spot === undefined ? kind : level ? "heading" : spot ? "item" : ctx.quote ? "quote" : cell ? "cell" : "body";
      // (in a code style then or not, as the change remembers it)
      const kindThen: ParaKind = (kindAt === "body" || kindAt === "code") && pc.before && "code0" in pc.before ? (pc.before.code0 ? "code" : "body") : kindAt;
      const earlier = () => {
        const base = given ? parseXml(given.xml) : tpl && kid(tpl, "w:pPr") ? kid(tpl, "w:pPr")! : null;
        if (!base) return this.oldPPr(pc.before ?? {}, kindThen);
        const x = el("w:pPr");
        for (const k of base.kids) if (typeof k !== "string" && k.tag !== "w:rPr" && k.tag !== "w:sectPr" && k.tag !== "w:pPrChange") put(x, k.tag, clone(k));
        // (its style as it was before this change: in a code style or not, as the change remembers it, whatever the
        // pPr it starts from says, the file's own when it was made code or a paragraph again since, review round 16)
        if (pc.before && "code0" in pc.before) {
          const isCode = this.codeStyleId(kid(x, "w:pStyle")?.attrs["w:val"]);
          if (pc.before.code0 && !isCode) put(x, "w:pStyle", el("w:pStyle", { "w:val": this.style("code") }));
          else if (!pc.before.code0 && isCode) put(x, "w:pStyle", null);
        }
        this.paraProps({ type: n.type, attrs: pc.before ?? {} }, kindThen, x, a0, listThen, ctx);
        return xmlOf(x);
      };
      // (one made here that moved the paragraph in the lists: the earlier pPr says where it was, its numPr or none)
      const was = pc.xml ?? (pc.before && "list" in pc.before ? this.numberedAs(earlier(), pc.before.list) : earlier());
      put(pPr, "w:pPrChange", parseXml(`<w:pPrChange xmlns:w="${NS.w}" w:id="${this.revId(String(pc.id))}" w:author="${xmlAttr(pc.author ?? "")}" w:date="${xmlAttr(pc.date ?? "")}">${was}</w:pPrChange>`));
      delete (kid(pPr, "w:pPrChange") as X).attrs["xmlns:w"];
    }

    // numbering: the first paragraph of a list item carries the number; anything else has none. A rejected paragraph
    // change says for itself: the numbering its earlier pPr had (or none) is what it gets.
    // (only while the paragraph stays where it was in the lists then: put in or taken out of a list, a level in or out,
    // into another list, and the list says)
    const stayed = (s: Spot | undefined) => s === undefined || (s === null ? !list : !!list && s.level === list.level && s.ordered === list.ordered && (s.numId ?? null) === (list.numId ?? null) && s.first === list.first);
    if (given && stayed(given.list)) { /* as the earlier pPr has it */ }
    else {
      // (moved in the lists since: the indent that lined it up where it was goes with it; the editor's says)
      if (given?.list) put(pPr, "w:ind", null);
      if (list?.first && !level) {
        put(pPr, "w:numPr", el("w:numPr", {}, el("w:ilvl", { "w:val": list.level }), el("w:numId", { "w:val": this.numFor(list) })));
        if (!a0.list0) put(pPr, "w:ind", null);
      } else if (kid(pPr, "w:numPr") || this.styleHasNumbering(kid(pPr, "w:pStyle")?.attrs["w:val"])) {
        put(pPr, "w:numPr", this.styleHasNumbering(kid(pPr, "w:pStyle")?.attrs["w:val"]) ? el("w:numPr", {}, el("w:numId", { "w:val": 0 })) : null);
      }
    }

    // paragraph formatting: a template keeps its own and rewrites only what the user changed; a new paragraph says
    // what differs from the document's defaults (and everything, for headings, list items and cells)
    // (a paragraph made a heading, a heading of another level or made a paragraph: its spacing is what the editor
    // shows now, written out, so the file opens the same, not whatever the file's own Heading N or Normal style says)
    // (one whose kind changed since the file, a heading made a paragraph, a paragraph quoted or quoted no more: everything
    // written out over the file's pPr, whose direct spacing was the old kind's, review round 19)
    if (as !== "rule") this.paraProps(n, kind, pPr, tpl && was.heading === level ? a0 : null, list, ctx, !!tpl && (was.heading !== level || !!ctx.quote !== was.quote));
    if (as === "code" && !tpl) { setOn(pPr, "w:spacing", { "w:before": 0, "w:after": 0, "w:line": 240, "w:lineRule": "auto" }); setOn(pPr, "w:ind", { "w:left": 0, "w:firstLine": 0 }); }

    const attrs = tpl ? Object.entries(tpl.attrs).filter(([k]) => first || !/^w14:(paraId|textId)$/.test(k)).map(([k, v]) => ` ${k}="${xmlAttr(v)}"`).join("") : "";
    let runs = this.inline(n.content, level > 0);
    // a heading a table of contents points at: its _Toc bookmark around its words (unless it already has it)
    const mark = n.attrs?.tocMark;
    if (level && mark && !runs.includes(`w:name="${xmlAttr(String(mark))}"`)) { const id = this.bookmarkId(); runs = `<w:bookmarkStart w:id="${id}" w:name="${xmlAttr(String(mark))}"/>${runs}<w:bookmarkEnd w:id="${id}"/>`; }
    return `<w:p${attrs}>${pPr.kids.length ? xmlOf(pPr) : ""}${runs}</w:p>`;
  }
  /** An earlier pPr given the numbering a paragraph had then (`spot`: where it was in the lists, null outside them):
   *  its own list's numId while that's still the kind it was, else one numbering for every paragraph that was in a
   *  list of that kind, so they number on from each other as they did. */
  numberedAs(xml: string, spot: { level: number; ordered: boolean; numId: string | null; first: boolean } | null): string {
    const x = parseXml(`<w:pPr xmlns:w="${NS.w}">${xml.replace(/^<w:pPr\b[^>]*>|<\/w:pPr>$|^<w:pPr\/>$/g, "")}</w:pPr>`);
    delete x.attrs["xmlns:w"];
    const had = kid(x, "w:numPr"), hadId = kid(had, "w:numId")?.attrs["w:val"], hadLvl = Number(kid(had, "w:ilvl")?.attrs["w:val"] ?? 0);
    if (!spot || !spot.first) {
      put(x, "w:numPr", null);
      // (lined up under the number: the indent it had, when it had one there already)
      const ind = kid(x, "w:ind"), left = Number(ind?.attrs["w:left"] ?? ind?.attrs["w:start"] ?? NaN);
      if (spot && !(Math.abs(left - tw(LIST_INDENT * (spot.level + 1))) < 1 && !Number(ind?.attrs["w:hanging"] ?? 0))) setOn(x, "w:ind", { "w:left": tw(LIST_INDENT * (spot.level + 1)), "w:firstLine": 0, "w:hanging": undefined, "w:start": undefined });
    } else {
      // the list it was in, itself: the file's numbering while that's still its kind, a list named here its own
      // numbering (one per name: docx-write.ts named), never just "a numbered list" shared by every list
      const own = spot.numId && this.orderedNum(spot.numId, spot.level) === spot.ordered ? spot.numId : null;
      const id = own ?? (spot.numId && this.orderedNum(spot.numId, spot.level) === null ? this.named(spot.numId, spot.ordered) : this.oldNums.get(`${spot.ordered}`) ?? this.oldNums.set(`${spot.ordered}`, this.newNum(this.newAbstract_(spot.ordered), null)).get(`${spot.ordered}`)!);
      // (its numbering then, as the file had it: its own indent too, the whole earlier pPr kept)
      if (hadId === id && hadLvl === spot.level) return xmlOf(x);
      put(x, "w:numPr", el("w:numPr", {}, el("w:ilvl", { "w:val": spot.level }), el("w:numId", { "w:val": id })));
      put(x, "w:ind", null);
    }
    return xmlOf(x);
  }
  oldNums = new Map<string, string>();
  /** A list named here (track.ts listMoves: one made in the editor, remembered by a change) gets one numbering of
   *  its kind, the same wherever the name is: the list itself and the old state of every paragraph it held. */
  namedNums = new Map<string, string>();
  named(name: string, ordered: boolean): string {
    const key = `${name}|${ordered}`;
    return this.namedNums.get(key) ?? this.namedNums.set(key, this.newNum(this.newAbstract_(ordered), null)).get(key)!;
  }
  /** A paragraph's properties before a tracked change made here (only the ones it set; §17.13.5.29). */
  oldPPr(before: Record<string, any>, kind: ParaKind): string {
    const x = el("w:pPr");
    // (a style change: the earlier style, a heading's or none; else the paragraph's kind now)
    const lv = before.level0 === undefined || before.level0 === null ? (kind === "heading" ? -1 : 0) : Number(before.level0) || 0;
    if (lv > 0) put(x, "w:pStyle", el("w:pStyle", { "w:val": this.headingStyle(lv) }));
    else if (before.code0) put(x, "w:pStyle", el("w:pStyle", { "w:val": this.style("code") }));
    this.paraProps({ type: lv > 0 ? "heading" : "paragraph", attrs: before }, lv > 0 ? "heading" : before.code0 ? "code" : kind === "heading" || kind === "code" ? "body" : kind, x, null, undefined, {});
    return xmlOf(x);
  }
  paraProps(n: PNode, kind: ParaKind, pPr: X, a0: Record<string, any> | null, list: ListCtx | undefined, ctx: Ctx, rewrite = false) {
    const a = n.attrs ?? {}, r = resolvePara(a, this.s, kind);
    const changed = (k: string) => !a0 || (a[k] ?? null) !== (a0[k] ?? null);
    if (changed("textAlign") || rewrite) {
      // (left said outright over a pPr or a style that may say otherwise: the file's, a quote's, Word's Quote centres)
      const jc = a.textAlign === "center" ? "center" : a.textAlign === "right" ? "right" : a.textAlign === "justify" ? "both" : a0 || rewrite || kind === "quote" ? "left" : null;
      put(pPr, "w:jc", jc ? el("w:jc", { "w:val": jc }) : null);
    }
    // (made code here or made a paragraph again: its spacing and indent are what the editor shows now, written out, as
    // for a heading made here, so the file opens the same whatever direct spacing the pPr had)
    const recoded = !!a0 && (kind === "code") !== !!a0.codeStyle && kind !== "heading" && kind !== "item" && kind !== "cell";
    // (a quote's too, new: the file's own Quote style may say another alignment and spacing, Word's centres it, and the
    // editor shows the quote as it holds it)
    const always = (!a0 && kind !== "body") || recoded || rewrite;
    const sp: Record<string, string | number | undefined> = {};
    if (always || (a0 ? changed("lineHeight") : a.lineHeight != null)) { sp["w:line"] = Math.round(r.lineHeight * 240); sp["w:lineRule"] = "auto"; }
    if (always || (a0 ? changed("spaceBefore") : a.spaceBefore != null)) { sp["w:before"] = tw(r.spaceBefore); sp["w:beforeAutospacing"] = undefined; sp["w:beforeLines"] = undefined; }
    if (always || (a0 ? changed("spaceAfter") : a.spaceAfter != null)) { sp["w:after"] = tw(r.spaceAfter); sp["w:afterAutospacing"] = undefined; sp["w:afterLines"] = undefined; }
    if (Object.keys(sp).length) setOn(pPr, "w:spacing", sp);
    // indents: a list item's first paragraph takes them from its numbering; later paragraphs line up under its text
    if (list && !list.first) { setOn(pPr, "w:ind", { "w:left": tw(LIST_INDENT * (list.level + 1)), "w:firstLine": 0, "w:hanging": undefined, "w:start": undefined }); return; }
    if (list?.first && !a0) return;
    // (a quote's left indent is its own, written only when it has one, as Word stores a direct indent over its Quote
    // style's; none of its own, none written, the style's own indent in Word and the quote's 36 pt here, review round
    // 23's last check)
    // (and only what the editor holds of w:ind, only what changed: the left indent, and the first line's or the
    // hanging indent; the right indent, an explicit 0 over the style's and the character-count forms of what didn't
    // change stay as the file has them, and w:ind goes only when nothing is left in it; a character-count form of what
    // did change goes with it, since Word would read it over the new value: the check of round 23's last check)
    if (kind === "quote") {
      const left = a0 ? changed("indentLeft") : a.indentLeft != null, first = a0 ? changed("indentFirst") : a.indentFirst != null, set: Record<string, string | number | undefined> = {};
      if (left) Object.assign(set, { "w:left": a.indentLeft != null ? tw(r.indentLeft) : undefined, "w:start": undefined, "w:leftChars": undefined, "w:startChars": undefined });
      if (first) Object.assign(set, { "w:firstLine": undefined, "w:hanging": undefined, "w:firstLineChars": undefined, "w:hangingChars": undefined }, a.indentFirst == null ? {} : r.indentFirst < 0 ? { "w:hanging": tw(-r.indentFirst) } : { "w:firstLine": tw(r.indentFirst) });
      if (Object.keys(set).length) setOn(pPr, "w:ind", set);
      return;
    }
    const wantInd = a0 ? changed("indentLeft") || changed("indentFirst") || recoded : always || a.indentLeft != null || a.indentFirst != null;
    if (wantInd) setOn(pPr, "w:ind", { "w:left": tw(r.indentLeft), "w:start": undefined, ...(r.indentFirst < 0 ? { "w:hanging": tw(-r.indentFirst), "w:firstLine": undefined } : { "w:firstLine": tw(r.indentFirst), "w:hanging": undefined }) });
  }

  // ── runs ──
  inline(nodes: PNode[] | undefined, heading: boolean): string {
    // runs are wrapped as Word nests them: a hyperlink outside, a tracked insertion / deletion inside it, and a
    // deletion made inside someone else's insertion inside that insertion
    let out = "", link: string | null = null, rev = "", close = "";
    for (const n of nodes ?? []) {
      const href = (n.marks?.find((m) => m.type === "link") as Extract<Mark, { type: "link" }> | undefined)?.attrs?.href ?? null;
      const revs = (["insertion", "deletion"] as const).map((t) => n.marks?.find((m) => m.type === t) as RevMark | undefined).filter(Boolean) as RevMark[];
      const key = revs.map((r) => `${r.type}|${r.attrs.id}|${r.attrs.author}|${r.attrs.date}|${r.attrs.move ?? ""}`).join("/");
      if (href !== link || key !== rev) {
        out += close; close = ""; rev = "";
        if (href !== link) {
          if (link) out += "</w:hyperlink>";
          if (href) out += href.startsWith("#") ? `<w:hyperlink w:anchor="${xmlAttr(href.slice(1))}" w:history="1">` : `<w:hyperlink r:id="${this.pkg.addRel(this.part, REL.hyperlink, href, true)}" w:history="1">`;
          link = href;
        }
        for (const r of revs) {
          const tag = r.type === "insertion" ? (r.attrs.move ? "w:moveTo" : "w:ins") : (r.attrs.move ? "w:moveFrom" : "w:del");
          out += `<${tag} w:id="${this.revId(r.attrs.id)}" w:author="${xmlAttr(r.attrs.author ?? "")}" w:date="${xmlAttr(r.attrs.date ?? "")}">`;
          close = `</${tag}>` + close;
        }
        rev = key;
      }
      // deleted text is w:delText; words moved away (a deletion that is a move's source) stay w:t: Word refuses a
      // w:delText inside w:moveFrom as unreadable content
      out += this.starts(n) + this.inlineNode(n, heading, !!href, revs.some((r) => r.type === "deletion" && !r.attrs.move)) + this.ends(n);
    }
    out += close;
    if (link) out += "</w:hyperlink>";
    return out;
  }
  /** A bookmark id no other bookmark in the file uses. */
  nextMark = -1;
  madeMarks = new Map<string, number>();
  bookmarkId(): number {
    if (this.nextMark < 0) this.nextMark = Math.max(0, ...[...(this.pkg.read(this.src.main) ?? "").matchAll(/<w:bookmarkStart\b[^>]*\bw:id="(\d+)"/g)].map((m) => Number(m[1]))) + 5000;
    return this.nextMark++;
  }
  /** A revision's w:id: the file's own, or (for one made here) a number no other annotation in the file uses. */
  revIds = new Map<string, string>();
  owned = new Set<string>(); // (blocks written back as they were further on: their copies before them are copies)
  ownerOf = new Map<string, PNode>(); // (which occurrence of each is: owners())
  claimed = new Set<string>(); // (blocks inside a table written back whole)
  breaksMade = 0;
  nextRev = -1;
  revId(id: string): string {
    if (/^\d+$/.test(id)) return id;
    if (!this.revIds.has(id)) {
      if (this.nextRev < 0) this.nextRev = Math.max(0, ...[...(this.pkg.read(this.src.main) ?? "").matchAll(/\bw:id="(\d+)"/g)].map((m) => Number(m[1]))) + 1000;
      this.revIds.set(id, String(this.nextRev++));
    }
    return this.revIds.get(id)!;
  }
  // a comment's range markers around the first and last piece its mark is on, its replies' nested inside
  // (the way Word writes a thread: start, reply start … reply end, reply reference, end, reference)
  starts(n: PNode): string {
    let out = "";
    for (const m of n.marks ?? []) {
      const id = m.type === "comment" ? String((m as any).attrs?.id) : null;
      if (!id || this.edges.first.get(id) !== n || !this.comments.some((c) => c.id === id)) continue;
      out += `<w:commentRangeStart w:id="${xmlAttr(id)}"/>` + (this.replies.get(id) ?? []).map((r) => `<w:commentRangeStart w:id="${xmlAttr(r)}"/>`).join("");
    }
    return out;
  }
  ends(n: PNode): string {
    let out = "";
    const ref = (id: string) => `<w:commentRangeEnd w:id="${xmlAttr(id)}"/><w:r><w:rPr><w:rStyle w:val="${this.style("commentRef")}"/></w:rPr><w:commentReference w:id="${xmlAttr(id)}"/></w:r>`;
    for (const m of [...(n.marks ?? [])].reverse()) {
      const id = m.type === "comment" ? String((m as any).attrs?.id) : null;
      if (!id || this.edges.last.get(id) !== n || !this.comments.some((c) => c.id === id)) continue;
      // the thread's own end and reference first, then each reply's in order: Word reads a comment whose reference
      // comes before its parent's as a comment of its own (it dropped the reply link on re-saving the other order)
      out += ref(id) + (this.replies.get(id) ?? []).map(ref).join("");
    }
    return out;
  }
  inlineNode(n: PNode, heading: boolean, linked: boolean, deleted = false): string {
    switch (n.type) {
      case "text": {
        if (!n.text) return "";
        const rPr = this.runProps(n.marks ?? [], heading, linked);
        const t = deleted ? "w:delText" : "w:t"; // deleted text is w:delText (§17.3.3.7)
        let body = "";
        for (const part of n.text.split(/(\t|\n|‑|­)/)) {
          if (!part) continue;
          body += part === "\t" ? "<w:tab/>" : part === "\n" ? "<w:br/>" : part === "‑" ? "<w:noBreakHyphen/>" : part === "­" ? "<w:softHyphen/>" : `<${t}${needsPreserve(part) ? ' xml:space="preserve"' : ""}>${xmlText(part)}</${t}>`;
        }
        return `<w:r>${rPr}${body}</w:r>`;
      }
      case "hardBreak": return `<w:r>${this.runProps(n.marks ?? [], heading, linked)}<w:br/></w:r>`;
      case "image": return this.image(n);
      case "island": case "islandMark": return this.island(n);
      case "noteRef": return this.noteRun(n);
    }
    return "";
  }
  /** The notes the text refers to, each once, in order. */
  referenced(kind?: NoteKind): DocNote[] {
    const out: DocNote[] = [], seen = new Set<string>(), notes = this.model.notes ?? {};
    const walk = (n: PNode) => { if (n.type === "noteRef" && notes[n.attrs?.nid] && !seen.has(n.attrs!.nid) && (!kind || notes[n.attrs!.nid].kind === kind)) { seen.add(n.attrs!.nid); out.push(notes[n.attrs!.nid]); } n.content?.forEach(walk); };
    walk(this.model.doc);
    return out;
  }
  /** A note's reference in the text: the run as it was while it keeps its note's id, else Word's own form (§17.11.14). */
  noteRun(n: PNode): string {
    const kind: NoteKind = n.attrs?.kind === "endnote" ? "endnote" : "footnote", nid = String(n.attrs?.nid ?? "");
    if (!this.model.notes?.[nid]) return "";
    const ids = this.noteIds[kind];
    if (!ids.has(nid)) {
      const own = n.attrs?.id, taken = new Set(ids.values());
      if (this.nextNote[kind] === 1 && !taken.size) this.nextNote[kind] = Math.max(0, ...(this.src.notes?.[kind]?.ids ?? [0])) + 1;
      ids.set(nid, own !== undefined && own !== null && !taken.has(String(own)) ? String(own) : String(this.nextNote[kind]++));
    }
    const id = ids.get(nid)!, run = n.attrs?.wid ? this.src.blocks[n.attrs.wid]?.xml : undefined;
    // the run as it was, while its formatting is as it was: a format change accepted or rejected (or new formatting)
    // is written through its properties instead (§17.13.5.31)
    const ms = (n.marks ?? []) as Mark[], wr = ms.find((m) => m.type === "wrun") as Extract<Mark, { type: "wrun" }> | undefined;
    const fmt = (list: Mark[]) => JSON.stringify(list.filter((m) => FORMAT_MARKS.includes(m.type)).map((m) => JSON.stringify([m.type, (m as any).attrs ?? null])).sort()); // (compared as text: an attrs object needn't turn into a string)
    const same = !!run && !wr?.attrs.x && ms.some((m) => m.type === "formatChange") === /<w:rPrChange\b/.test(run) && (!wr || fmt(ms) === fmt(this.src.runs[wr.attrs.k]?.marks ?? []));
    if (run && same && id === String(n.attrs?.id) && !this.seen.has(n.attrs!.wid)) { this.seen.add(n.attrs!.wid); return run; }
    if (run && wr) { this.seen.add(n.attrs!.wid); return `<w:r>${this.runProps(ms, false, false)}<w:${kind}Reference w:id="${id}"/></w:r>`; }
    // one made here: its style (which raises it), and whatever else its marks say (underlined, in a tracked format change)
    const look = { type: "wrun", attrs: { k: "", x: `<w:rPr><w:rStyle w:val="${this.style(kind === "footnote" ? "footnoteRef" : "endnoteRef")}"/></w:rPr>`, xm: [{ type: "superscript" }] } } as unknown as Mark;
    return `<w:r>${this.runProps([...ms.filter((m) => m.type !== "wrun"), look], false, false)}<w:${kind}Reference w:id="${id}"/></w:r>`;
  }
  /** A run's rPr: its source run's properties, with what the user changed (bold, size, colour…) rewritten. */
  runProps(marks: Mark[], heading: boolean, linked: boolean): string {
    const wr = marks.find((m) => m.type === "wrun") as Extract<Mark, { type: "wrun" }> | undefined;
    const given = (wr?.attrs as { x?: string | null; xm?: Mark[] | null } | undefined);
    const from = given?.x ? { rpr: parseAt(given.x), marks: given.xm ?? [] } : wr ? this.src.runs[wr.attrs.k] : undefined;
    const rPr = from ? clone(from.rpr) : el("w:rPr");
    const m0 = from?.marks ?? [];
    const has = (ms: Mark[], t: string) => ms.some((m) => m.type === t);
    const ts = (ms: Mark[]) => ((ms.find((m) => m.type === "textStyle") as any)?.attrs ?? {}) as { color?: string | null; fontSize?: string | null; fontFamily?: string | null };
    const hl = (ms: Mark[]) => ((ms.find((m) => m.type === "highlight") as any)?.attrs?.color ?? null) as string | null;
    const flip = (t: string, tag: string) => { if (has(marks, t) !== has(m0, t)) put(rPr, tag, has(marks, t) ? el(tag) : el(tag, { "w:val": 0 })); };
    flip("bold", "w:b"); flip("italic", "w:i");
    if (has(marks, "bold") !== has(m0, "bold")) put(rPr, "w:bCs", null);
    if (has(marks, "underline") !== has(m0, "underline")) put(rPr, "w:u", el("w:u", { "w:val": has(marks, "underline") ? "single" : "none" }));
    if (has(marks, "strike") !== has(m0, "strike")) { put(rPr, "w:strike", has(marks, "strike") ? el("w:strike") : el("w:strike", { "w:val": 0 })); if (!has(marks, "strike")) put(rPr, "w:dstrike", null); }
    const vert = (ms: Mark[]) => (has(ms, "superscript") ? "superscript" : has(ms, "subscript") ? "subscript" : "baseline");
    if (vert(marks) !== vert(m0)) put(rPr, "w:vertAlign", vert(marks) === "baseline" ? null : el("w:vertAlign", { "w:val": vert(marks) }));
    const t1 = ts(marks), t0 = ts(m0);
    if ((t1.color ?? null) !== (t0.color ?? null)) put(rPr, "w:color", el("w:color", { "w:val": hex(t1.color) ?? "auto" }));
    if (ptOf(t1.fontSize) !== ptOf(t0.fontSize)) {
      const pt = ptOf(t1.fontSize);
      if (pt > 0 || !heading) { put(rPr, "w:sz", el("w:sz", { "w:val": Math.round((pt || this.s.size) * 2) })); put(rPr, "w:szCs", el("w:szCs", { "w:val": Math.round((pt || this.s.size) * 2) })); }
      else { put(rPr, "w:sz", null); put(rPr, "w:szCs", null); }
    }
    const fam = (x: typeof t1, ms: Mark[]) => (has(ms, "code") ? "Courier New" : x.fontFamily ? String(x.fontFamily).split(",")[0].replace(/["']/g, "").trim() : null);
    if (fam(t1, marks) !== fam(t0, m0)) {
      const f = fam(t1, marks) ?? (heading ? null : this.s.font);
      put(rPr, "w:rFonts", f ? el("w:rFonts", { "w:ascii": f, "w:hAnsi": f, "w:cs": f }) : null);
    }
    if (hl(marks) !== hl(m0)) {
      const c = hl(marks);
      put(rPr, "w:highlight", c && HL[c.toLowerCase()] ? el("w:highlight", { "w:val": HL[c.toLowerCase()] }) : null);
      put(rPr, "w:shd", c && !HL[c.toLowerCase()] ? el("w:shd", { "w:val": "clear", "w:color": "auto", "w:fill": hex(c) ?? "FFF59D" }) : null);
    }
    if (linked && !has(m0, "link") && !kid(rPr, "w:rStyle")) put(rPr, "w:rStyle", el("w:rStyle", { "w:val": this.style("hyperlink") }));
    if (!linked && has(m0, "link")) { const st = kid(rPr, "w:rStyle"); if (st && /hyperlink/i.test(st.attrs["w:val"] ?? "")) put(rPr, "w:rStyle", null); }
    // a tracked format change: the formatting before it, last in rPr (§17.13.5.31)
    const fc = marks.find((m) => m.type === "formatChange") as Extract<Mark, { type: "formatChange" }> | undefined;
    put(rPr, "w:rPrChange", null);
    let change = "";
    if (fc) {
      // the COMPLETE earlier rPr (§17.13.5.31): Word's own, else the run's own properties (hidden text, language… as the
      // file had them) with the formatting it had before
      const was = fc.attrs.xml ?? this.runProps([...((fc.attrs.before ?? []) as Mark[]), ...marks.filter((m) => m.type === "wrun")], heading, linked).replace(/^$/, "<w:rPr/>");
      change = `<w:rPrChange w:id="${this.revId(fc.attrs.id)}" w:author="${xmlAttr(fc.attrs.author ?? "")}" w:date="${xmlAttr(fc.attrs.date ?? "")}">${was}</w:rPrChange>`;
    }
    return rPr.kids.length || change ? xmlOf(rPr).replace(/<w:rPr\/>$/, "<w:rPr></w:rPr>").replace(/<\/w:rPr>$/, () => `${change}</w:rPr>`) : "";
  }

  // ── pictures ──
  image(n: PNode): string {
    const w = typeof n.attrs?.wid === "string" ? n.attrs.wid : null;
    const blk = w ? this.src.blocks[w] : undefined;
    const width = Number(n.attrs?.width) || 0, height = Number(n.attrs?.height) || 0;
    if (blk && w && !this.imagesDone.has(w)) {
      this.imagesDone.add(w);
      const a0 = blk.attrs0 ?? {};
      if ((a0.width ?? 0) === (n.attrs?.width ?? 0) && (a0.height ?? 0) === (n.attrs?.height ?? 0)) return blk.xml;
      // resized: the same drawing (floating or not) with the new size
      const d = clone(blk.tpl!), cx = String(Math.round(width * 9525)), cy = String(Math.round(height * 9525));
      const walk = (x: X) => { if (x.tag === "wp:extent" || (x.tag === "a:ext" && "cx" in x.attrs)) { x.attrs.cx = cx; x.attrs.cy = cy; } els(x).forEach(walk); };
      if (width && height) walk(d);
      const rPr = /^<w:r>(<w:rPr>.*?<\/w:rPr>|<w:rPr\/>)?/s.exec(blk.xml)?.[1] ?? "";
      return `<w:r>${rPr}${xmlOf(d)}</w:r>`;
    }
    // a picture added here: a media part, a relationship, and an inline drawing
    const data = dataUrlBytes(String(n.attrs?.src ?? ""));
    const ext = data && IMG_EXT[data.type];
    if (!data || !ext) return "";
    const maxPx = ((PAGES[this.s.page].w - (this.s.margins.left + this.s.margins.right) * 72) / 72) * 96;
    let pw = width || 320, ph = height || Math.round(pw * 0.66);
    if (pw > maxPx) { ph = Math.round((ph * maxPx) / pw); pw = Math.round(maxPx); }
    const part = this.pkg.freeName(`${this.base}media/`, "image", ext);
    this.pkg.write(part, data.bytes);
    this.pkg.contentType(part, data.type, true);
    const rid = this.pkg.addRel(this.part, REL.image, part.slice(this.base.length));
    const id = this.docPr++, alt = xmlAttr(String(n.attrs?.alt ?? "")), cx = Math.round(pw * 9525), cy = Math.round(ph * 9525);
    return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="${NS.wp}"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="Picture ${id}"${alt ? ` descr="${alt}"` : ""}/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${NS.a}" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="${NS.a}"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="${NS.pic}"><pic:nvPicPr><pic:cNvPr id="${id}" name="Picture ${id}"${alt ? ` descr="${alt}"` : ""}/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  }

  // ── tables ──
  table(n: PNode): string {
    const w = typeof n.attrs?.wid === "string" ? baseOf(n.attrs.wid) : null;
    const tpl = w ? this.src.blocks[w]?.tpl : undefined;
    if (w) this.seen.add(w);
    const rows = n.content ?? [];
    // where each cell sits in the grid (§17.4.14, §17.4.17): after the row's gridBefore, around the cells merging down
    // from above, then the row's gridAfter (a row from the file keeps its trPr, so its own gaps); laid out once to find
    // the grid's width, then again with every row filled out to it
    const rowTpl = (r: PNode) => (typeof r.attrs?.wid === "string" ? this.src.blocks[r.attrs.wid]?.tpl : undefined);
    // a row's gaps (docx-import.ts gapCell): the leading ones are its gridBefore, the trailing ones its gridAfter; one
    // anyone typed in (it can't be, but never lose words) is a cell like the rest, and so is one in between
    const isGap = (c: PNode) => !!c.attrs?.gap && !(c.content ?? []).some((b) => (b.content ?? []).length || b.type !== "paragraph");
    const edges = (r: PNode) => {
      const cells = [...(r.content ?? [])];
      let before = 0, after = 0;
      while (cells.length && isGap(cells[0])) before += Number(cells.shift()!.attrs?.colspan) || 1;
      while (cells.length && isGap(cells[cells.length - 1])) after += Number(cells.pop()!.attrs?.colspan) || 1;
      return { cells, before, after };
    };
    type Slot = { col: number; w: number; cell?: PNode; from?: number };
    const layout = (cols: number | null) => {
      const down = new Map<number, { rows: number; w: number }>(); // grid column → the cell merging down from it
      return rows.map((r) => {
        const slots: Slot[] = [], { cells, before, after } = edges(r);
        let col = before;
        for (const k of [...down.keys()]) if (k < col) down.delete(k); // (a gap ends what merged down through it)
        for (;;) {
          const held = down.get(col);
          if (held) { slots.push({ col, w: held.w, from: col }); if (!--held.rows) down.delete(col); col += held.w; continue; }
          if (cols !== null && !cells.length && col < cols - after) { slots.push({ col, w: 1 }); col++; continue; } // a short row: empty cells
          const cell = cells.shift();
          if (!cell) break;
          const cs = Math.max(1, Math.min(cols === null ? Infinity : cols - after - col, Number(cell.attrs?.colspan) || 1)), rs = Number(cell.attrs?.rowspan) || 1;
          slots.push({ col, w: cs, cell });
          if (rs > 1) down.set(col, { rows: rs - 1, w: cs }); else down.delete(col);
          col += cs;
        }
        for (const k of [...down.keys()]) if (k >= col) down.delete(k); // (nor can a merge run on below a row that ends first)
        return { r, slots, end: col + after, before, after };
      });
    };
    let cols = Math.max(1, ...layout(null).map((x) => x.end));
    for (let k = 0; k < 4; k++) { const wider = Math.max(...layout(cols).map((x) => x.end)); if (wider <= cols) break; cols = wider; } // (rows filled out can reach further)
    const textW = PAGES[this.s.page].w - (this.s.margins.left + this.s.margins.right) * 72;
    // column widths: the editor's (px) when every column has one, else the file's grid when it has as many columns, else even shares
    const sized = rows.find((r) => (r.content ?? []).every((c) => (Number(c.attrs?.colspan) || 1) === 1 && Array.isArray(c.attrs?.colwidth) && c.attrs!.colwidth[0]));
    const px = sized ? (sized.content ?? []).map((c) => Number(c.attrs!.colwidth[0])) : [];
    const grid0 = kids(kid(tpl, "w:tblGrid"), "w:gridCol").map((g) => Number(g.attrs["w:w"]) || 0);
    const pxGrid0 = grid0.map((g) => Math.max(25, Math.round(g / 15)));
    const widths = px.length === cols
      ? (grid0.length === cols && px.every((p, i) => p === pxGrid0[i]) ? grid0 : px.map((p) => Math.round(p * 15)))
      : grid0.length === cols ? grid0 : Array.from({ length: cols }, () => Math.round(tw(textW) / cols));
    const sum = (from: number, k: number) => widths.slice(from, from + k).reduce((a, b) => a + b, 0);
    const border = { "w:val": "single", "w:sz": 4, "w:space": 0, "w:color": "808080" };
    const tblPr = tpl && kid(tpl, "w:tblPr") ? xmlOf(kid(tpl, "w:tblPr")!) : xmlOf(el("w:tblPr", {}, el("w:tblW", { "w:w": tw(textW), "w:type": "dxa" }), el("w:tblBorders", {}, ...["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => el(`w:${s}`, border))), el("w:tblLayout", { "w:type": "fixed" }), el("w:tblLook", { "w:val": "04A0", "w:firstRow": 1, "w:lastRow": 0, "w:firstColumn": 1, "w:lastColumn": 0, "w:noHBand": 0, "w:noVBand": 1 })));
    let out = `<w:tbl>${tblPr}<w:tblGrid>${widths.map((g) => `<w:gridCol w:w="${g}"/>`).join("")}</w:tblGrid>`;
    const merging = new Map<number, X>(); // grid column → the tcPr of the cell merging down from it
    for (const { r, slots, before, after } of layout(cols)) {
      const rtpl = rowTpl(r);
      const own = (r.content ?? []).filter((c) => !isGap(c));
      const head = own.length > 0 && own.every((c) => c.type === "tableHeader");
      let trPr = rtpl && kid(rtpl, "w:trPr") ? xmlOf(kid(rtpl, "w:trPr")!) : head ? "<w:trPr><w:tblHeader/></w:trPr>" : "";
      if (rtpl && !head) trPr = trPr.replace(/<w:tblHeader\/>|<w:tblHeader [^>]*\/>/g, "");
      // its gaps as they are now (the trPr's own choices may come in any order, §17.4.82): a width kept only while its
      // count is the one the file had
      const had = (tag: string) => Math.max(0, Number(kid(kid(rtpl, "w:trPr"), tag)?.attrs["w:val"]) || 0);
      const grids = (tag: string, n: number, w: string) => { trPr = trPr.replace(new RegExp(`<w:${tag}\\b[^>]*/>`, "g"), ""); if (n !== had(tag)) trPr = trPr.replace(new RegExp(`<w:${w}\\b[^>]*/>`, "g"), ""); return n ? `<w:${tag} w:val="${n}"/>` : ""; };
      const gaps = grids("gridBefore", before, "wBefore") + grids("gridAfter", after, "wAfter");
      if (gaps) trPr = !trPr || trPr === "<w:trPr/>" ? `<w:trPr>${gaps}</w:trPr>` : trPr.replace(/^<w:trPr([^>]*)>/, `<w:trPr$1>${gaps}`);
      // a row inserted or deleted says so in its trPr, before any property change (§17.4.82); decided, it doesn't
      trPr = trPr.replace(/<w:(?:ins|del)\b[^>]*\/>|<w:(ins|del)\b[^>]*>[\s\S]*?<\/w:\1>/g, "");
      const rr = r.attrs?.rRev;
      if (rr) {
        const m = `<w:${rr.kind === "del" ? "del" : "ins"} w:id="${this.revId(String(rr.id))}" w:author="${xmlAttr(String(rr.author ?? ""))}" w:date="${xmlAttr(String(rr.date ?? ""))}"/>`;
        trPr = !trPr ? `<w:trPr>${m}</w:trPr>` : trPr.includes("<w:trPrChange") ? trPr.replace("<w:trPrChange", `${m}<w:trPrChange`) : trPr.replace(/<\/w:trPr>$/, `${m}</w:trPr>`).replace(/^<w:trPr\/>$/, `<w:trPr>${m}</w:trPr>`);
      }
      if (trPr === "<w:trPr></w:trPr>") trPr = "";
      const rowAttrs = rtpl ? Object.entries(rtpl.attrs).map(([k, v]) => ` ${k}="${xmlAttr(v)}"`).join("") : "";
      let cells = "";
      for (const { col, w: cs, cell, from } of slots) {
        if (from !== undefined) {
          const tcPr = clone(merging.get(from) ?? el("w:tcPr"));
          put(tcPr, "w:vMerge", el("w:vMerge"));
          cells += `<w:tc>${xmlOf(tcPr)}<w:p/></w:tc>`;
          continue;
        }
        if (!cell) { cells += `<w:tc><w:tcPr><w:tcW w:w="${widths[col]}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`; continue; }
        const rs = Number(cell.attrs?.rowspan) || 1;
        const ck = typeof cell.attrs?.wid === "string" ? cell.attrs.wid : null, ctpl = ck ? this.src.blocks[ck]?.tpl : undefined;
        if (ck) this.seen.add(ck);
        const tcPr = ctpl && kid(ctpl, "w:tcPr") ? clone(kid(ctpl, "w:tcPr")!) : el("w:tcPr");
        if (!ctpl || px.length === cols) setOn(tcPr, "w:tcW", { "w:w": sum(col, cs), "w:type": "dxa" });
        put(tcPr, "w:gridSpan", cs > 1 ? el("w:gridSpan", { "w:val": cs }) : null);
        put(tcPr, "w:vMerge", rs > 1 ? el("w:vMerge", { "w:val": "restart" }) : null);
        if (!ctpl && cell.type === "tableHeader") put(tcPr, "w:shd", el("w:shd", { "w:val": "clear", "w:color": "auto", "w:fill": "E7E6E6" }));
        if (!ctpl) put(tcPr, "w:tcMar", el("w:tcMar", {}, el("w:top", { "w:w": 60, "w:type": "dxa" }), el("w:left", { "w:w": 100, "w:type": "dxa" }), el("w:bottom", { "w:w": 60, "w:type": "dxa" }), el("w:right", { "w:w": 100, "w:type": "dxa" })));
        let inner = this.blocks(cell.content, true);
        if (!/<\/w:p>$|<w:p\/>$/.test(inner)) inner += "<w:p/>"; // a cell ends with a paragraph
        const cellAttrs = ctpl ? Object.entries(ctpl.attrs).map(([k, v]) => ` ${k}="${xmlAttr(v)}"`).join("") : "";
        cells += `<w:tc${cellAttrs}>${tcPr.kids.length ? xmlOf(tcPr) : ""}${inner}</w:tc>`;
        if (rs > 1) merging.set(col, tcPr); else merging.delete(col);
      }
      out += `<w:tr${rowAttrs}>${trPr}${cells}</w:tr>`;
    }
    return out + "</w:tbl>";
  }
  // ── styles and numbering the new content needs ──
  style(kind: "quote" | "code" | "hyperlink" | "commentText" | "commentRef" | "footnoteText" | "footnoteRef" | "endnoteText" | "endnoteRef"): string {
    const want = { quote: "Quote", code: "Code", hyperlink: "Hyperlink", commentText: "CommentText", commentRef: "CommentReference", footnoteText: "FootnoteText", footnoteRef: "FootnoteReference", endnoteText: "EndnoteText", endnoteRef: "EndnoteReference" }[kind];
    const name = { quote: "quote", code: "code", hyperlink: "hyperlink", commentText: "annotation text", commentRef: "annotation reference", footnoteText: "footnote text", footnoteRef: "footnote reference", endnoteText: "endnote text", endnoteRef: "endnote reference" }[kind];
    const id = this.styleByName.get(name) ?? (this.styleIds.has(want) ? want : null);
    if (id) return id;
    const s = this.s;
    const xml = kind === "footnoteText" || kind === "endnoteText"
      ? `<w:style w:type="paragraph" w:styleId="${want}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr><w:rPr><w:sz w:val="${Math.round(Math.max(8, s.size - 2) * 2)}"/><w:szCs w:val="${Math.round(Math.max(8, s.size - 2) * 2)}"/></w:rPr></w:style>`
      : kind === "footnoteRef" || kind === "endnoteRef"
        ? `<w:style w:type="character" w:styleId="${want}"><w:name w:val="${name}"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>`
        : kind === "commentText"
      ? `<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>`
      : kind === "commentRef"
        ? `<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:rPr><w:sz w:val="16"/><w:szCs w:val="16"/></w:rPr></w:style>`
        : kind === "quote"
      ? `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="${tw(LIST_INDENT)}" w:firstLine="0"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>`
      : kind === "code"
        ? `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:firstLine="0"/></w:pPr><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/><w:sz w:val="${Math.round(Math.max(8, s.size - 2) * 2)}"/></w:rPr></w:style>`
        : `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>`;
    this.newStyles.push(xml);
    this.styleByName.set(name, want); this.styleIds.add(want);
    return want;
  }
  headingStyle(level: number): string {
    const id = this.styleByName.get(`heading ${level}`);
    if (id) return id;
    const want = `Heading${level}`;
    if (this.styleIds.has(want)) return want;
    const s = this.s;
    this.newStyles.push(`<w:style w:type="paragraph" w:styleId="${want}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${tw(HEADING_SPACE.before)}" w:after="${tw(HEADING_SPACE.after)}"/><w:ind w:left="0" w:firstLine="0"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${Math.round(s.size * HEADING[level] * 2)}"/></w:rPr></w:style>`);
    this.styleByName.set(`heading ${level}`, want); this.styleIds.add(want);
    return want;
  }
  /** Whether a paragraph style is a code style (Code, Source Code, HTML Preformatted, Plain Text: itself or a style
   *  it's based on, as the importer reads one). */
  /** Whether a paragraph style is a quote style (Quote, Intense Quote, Block Text: itself or a style it's based on). */
  quoteStyleId(id: string | undefined): boolean { return this.styleNamed(id, /^(quote|intense quote|block text)$/); }
  styleNamed(id: string | undefined, re: RegExp): boolean {
    for (let n = 0, cur = id; cur && n < 20; n++) {
      const st = kids(this.stylesX, "w:style").find((x) => x.attrs["w:styleId"] === cur);
      const name = (kid(st, "w:name")?.attrs["w:val"] ?? (st ? "" : cur)).toLowerCase();
      if (re.test(name)) return true;
      if (!st) return false;
      cur = kid(st, "w:basedOn")?.attrs["w:val"];
    }
    return false;
  }
  codeStyleId(id: string | undefined): boolean {
    for (let n = 0, cur = id; cur && n < 20; n++) {
      const st = kids(this.stylesX, "w:style").find((x) => x.attrs["w:styleId"] === cur);
      const name = (kid(st, "w:name")?.attrs["w:val"] ?? (st ? "" : cur)).toLowerCase();
      if (/^(code|html preformatted|plain text|source code)$/.test(name)) return true;
      if (!st) return false;
      cur = kid(st, "w:basedOn")?.attrs["w:val"];
    }
    return false;
  }
  styleHasNumbering(id: string | undefined): boolean {
    for (let n = 0, cur = id; cur && n < 20; n++) {
      const st = kids(this.stylesX, "w:style").find((x) => x.attrs["w:styleId"] === cur);
      if (!st) return false;
      const np = kid(kid(st, "w:pPr"), "w:numPr");
      if (np) return kid(np, "w:numId")?.attrs["w:val"] !== "0";
      cur = kid(st, "w:basedOn")?.attrs["w:val"];
    }
    return false;
  }
  orderedNum(numId: string, lvl: number): boolean | null {
    const n = kids(this.numX, "w:num").find((x) => x.attrs["w:numId"] === numId);
    if (!n) return null;
    const over = kids(n, "w:lvlOverride").find((o) => o.attrs["w:ilvl"] === String(lvl));
    const abs = kids(this.numX, "w:abstractNum").find((a) => a.attrs["w:abstractNumId"] === kid(n, "w:abstractNumId")?.attrs["w:val"]);
    const l = kid(over, "w:lvl") ?? kids(abs, "w:lvl").find((x) => x.attrs["w:ilvl"] === String(lvl));
    return !/^(bullet|none)$/.test(kid(l, "w:numFmt")?.attrs["w:val"] ?? "bullet");
  }
  /** The numId a list is written with: its own from the file while it's still that kind of list (a list Word continued
   *  keeps continuing), a nested list's parent's, else a new definition. */
  numFor(list: ListCtx): string {
    const node = list.node;
    if (node && this.listNum.has(node)) return this.listNum.get(node)!;
    // (the lists round it it goes on numbering from, and those standing for levels Word skips on the way: model.ts
    // listNumbering, the rule Track changes names the lists made here by too, review round 23)
    const way = node ? listNumbering(list.above ?? [], node, (n) => this.listNum.has(n), (n) => n.content?.[0]?.content?.[0], (n) => n.type) : { from: null, between: [] };
    let id: string | null = null;
    if (list.numId && this.orderedNum(list.numId, list.level) === list.ordered) id = list.numId;
    // (a list named here: its name's numbering)
    else if (list.numId && /^os-list-/.test(list.numId)) id = this.named(list.numId, list.ordered);
    // (the numbering of the list round it, through lists standing for levels Word skips with none yet, while its
    // definition has this level as this kind: a level it doesn't define reads as bullets; one of another numbering of
    // its own is a list of its own: the importer reads one by its numbering)
    else if (way.from && this.orderedNum(this.listNum.get(way.from)!, list.level) !== !list.ordered && (!list.numId || list.numId === way.from.attrs?.numId)) id = this.listNum.get(way.from)!;
    if (!id) id = this.newNum(this.newAbstract_(list.ordered), null);
    if (node) this.listNum.set(node, id);
    // (the lists round it standing for levels Word skips, no paragraph of their own yet: the file numbers them with
    // this one, as the importer makes them: their own later items go on in the same numbering; only through the lists
    // that open them, the first list inside its first item, review round 19)
    for (const up of way.between) this.listNum.set(up, id);
    return id;
  }
  abstractOf(numId: string) { return kid(kids(this.numX, "w:num").find((x) => x.attrs["w:numId"] === numId), "w:abstractNumId")?.attrs["w:val"] ?? "0"; }
  newAbstract_(ordered: boolean): string {
    const id = String(this.nextAbstract++);
    const lvls = Array.from({ length: 9 }, (_, i) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? ["decimal", "lowerLetter", "lowerRoman"][i % 3] : "bullet"}"/><w:lvlText w:val="${ordered ? `%${i + 1}.` : ["•", "○", "▪"][i % 3]}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${tw(LIST_INDENT * (i + 1))}" w:hanging="${tw(LIST_INDENT / 2)}"/></w:pPr></w:lvl>`).join("");
    this.newAbstract.push(`<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${lvls}</w:abstractNum>`);
    return id;
  }
  newNum(abstractId: string, restartLevel: number | null): string {
    const id = String(this.nextNum++);
    this.newNums.push(`<w:num w:numId="${id}"><w:abstractNumId w:val="${abstractId}"/>${restartLevel !== null ? Array.from({ length: 9 }, (_, i) => `<w:lvlOverride w:ilvl="${i}"><w:startOverride w:val="1"/></w:lvlOverride>`).join("") : ""}</w:num>`);
    return id;
  }

  // ── sections, page setup, header and footer ──
  /** A sectPr with the page size and margins patched when page setup changed (only sections that matched the old setup). */
  /** Set a section's layout in its sectPr: how it starts, orientation, columns, a different first page. `was`: only
   *  what differs from it is touched (null: everything). */
  applySect(x: X, p: SectProps, was: SectProps | null) {
    if (!was || was.type !== p.type) put(x, "w:type", p.type === "nextPage" ? null : el("w:type", { "w:val": p.type }));
    if (!was || was.landscape !== p.landscape) {
      const sz = kid(x, "w:pgSz");
      const W = Number(sz?.attrs["w:w"]) || tw(PAGES[this.s.page].w), H = Number(sz?.attrs["w:h"]) || tw(PAGES[this.s.page].h);
      const long = Math.max(W, H), short = Math.min(W, H);
      setOn(x, "w:pgSz", p.landscape ? { "w:w": long, "w:h": short, "w:orient": "landscape" } : { "w:w": short, "w:h": long, "w:orient": undefined });
      // the margins turn with the page (Word's own rule: top and bottom become left and right)
      const mar = kid(x, "w:pgMar");
      if (mar && was && was.landscape !== p.landscape) { const m = mar.attrs; [m["w:top"], m["w:right"], m["w:bottom"], m["w:left"]] = p.landscape ? [m["w:left"], m["w:top"], m["w:right"], m["w:bottom"]] : [m["w:right"], m["w:bottom"], m["w:left"], m["w:top"]]; for (const k of Object.keys(m)) if (m[k] === undefined) delete m[k]; }
    }
    if (!was || was.cols !== p.cols || was.colSpace !== p.colSpace) setOn(x, "w:cols", { "w:num": p.cols > 1 ? p.cols : undefined, "w:space": tw(p.colSpace) });
    if (!was || was.titlePage !== p.titlePage) put(x, "w:titlePg", p.titlePage ? el("w:titlePg") : null);
  }
  sectXml(xml: string, body: boolean): string {
    const a = this.src.settings, b = this.s;
    const titleChanged = a.titlePage !== b.titlePage;
    const bandChanged = a.header !== b.header || a.footer !== b.footer || a.pageNumber !== b.pageNumber || a.pageNumberPrefix !== b.pageNumberPrefix || a.evenOdd !== b.evenOdd || a.headerEven !== b.headerEven || a.footerEven !== b.footerEven;
    const layoutChanged = a.landscape !== b.landscape || a.columns !== b.columns || a.colSpace !== b.colSpace || a.sectType !== b.sectType;
    if (!this.pageChanged && !(body && (titleChanged || bandChanged || layoutChanged))) return xml;
    const x: X = xml ? clone(parseXml(xml)) : el("w:sectPr");
    if (body && layoutChanged) this.applySect(x, { type: b.sectType, landscape: b.landscape, cols: b.columns, colSpace: b.colSpace, titlePage: b.titlePage }, { type: a.sectType, landscape: a.landscape, cols: a.columns, colSpace: a.colSpace, titlePage: b.titlePage });
    if (this.pageChanged) {
      const sz = kid(x, "w:pgSz"), mar = kid(x, "w:pgMar");
      const W = Number(sz?.attrs["w:w"]) || 12240, H = Number(sz?.attrs["w:h"]) || 15840;
      const P0 = PAGES[a.page], P1 = PAGES[b.page];
      if (Math.abs(Math.min(W, H) - tw(P0.w)) < 40 || !sz) setOn(x, "w:pgSz", W > H ? { "w:w": tw(P1.h), "w:h": tw(P1.w) } : { "w:w": tw(P1.w), "w:h": tw(P1.h) });
      const m0 = a.margins, m1 = b.margins, near = (k: string, v: number) => Math.abs(Math.abs(Number(mar?.attrs[k] ?? NaN)) - tw(v * 72)) < 20;
      if (!mar || (near("w:top", m0.top) && near("w:bottom", m0.bottom) && near("w:left", m0.left) && near("w:right", m0.right)))
        setOn(x, "w:pgMar", { "w:top": tw(m1.top * 72), "w:right": tw(m1.right * 72), "w:bottom": tw(m1.bottom * 72), "w:left": tw(m1.left * 72), "w:header": mar?.attrs["w:header"] ?? 720, "w:footer": mar?.attrs["w:footer"] ?? 720, "w:gutter": mar?.attrs["w:gutter"] ?? 0 });
    }
    if (body && titleChanged) put(x, "w:titlePg", b.titlePage ? el("w:titlePg") : null);
    if (body && (bandChanged || (titleChanged && b.titlePage))) this.bands(x);
    return xmlOf(x);
  }
  /** Rewrite the default header / footer from page setup (only when it changed), and blank first-page ones for a title page. */
  bands(sect: X) {
    const a = this.src.settings, b = this.s;
    const width = PAGES[b.page].w - (b.margins.left + b.margins.right) * 72;
    for (const where of ["header", "footer"] as const) {
      const tagRef = `w:${where}Reference`;
      const changed = a[where] !== b[where] || a.pageNumber !== b.pageNumber || a.pageNumberPrefix !== b.pageNumberPrefix;
      const refs = kids(sect, tagRef);
      if (changed) {
        const ref = refs.find((r) => r.attrs["w:type"] === "default");
        const part = ref ? resolveTarget(this.src.main, this.pkg.rels(this.src.main).find((r) => r.id === ref.attrs["r:id"])?.target ?? "") : "";
        const xml = this.bandPart(where, band(b, where, width));
        if (ref && part && this.pkg.has(part)) this.pkg.write(part, xml);
        else this.addBand(sect, where, "default", xml);
      }
      if (b.titlePage && !refs.some((r) => r.attrs["w:type"] === "first")) this.addBand(sect, where, "first", this.bandPart(where, "<w:p/>"));
      // different odd and even pages: the even pages' own header / footer (§17.10.1, settings' evenAndOddHeaders)
      const evenKey = where === "header" ? "headerEven" : "footerEven";
      if (b.evenOdd && (a[evenKey] !== b[evenKey] || changed || a.evenOdd !== b.evenOdd)) {
        const ref = refs.find((r) => r.attrs["w:type"] === "even");
        const part = ref ? resolveTarget(this.src.main, this.pkg.rels(this.src.main).find((r) => r.id === ref.attrs["r:id"])?.target ?? "") : "";
        const xml = this.bandPart(where, band({ ...b, [where]: b[evenKey] }, where, width));
        if (ref && part && this.pkg.has(part)) this.pkg.write(part, xml); else this.addBand(sect, where, "even", xml);
      }
    }
    if (a.evenOdd !== b.evenOdd) this.settingFlag("evenAndOddHeaders", b.evenOdd);
  }
  /** A yes / no setting in settings.xml, in its place in the settings sequence (§17.15.1). */
  settingFlag(tag: string, on: boolean) {
    const path = `${this.base}settings.xml`, text = this.pkg.read(path);
    if (text) this.pkg.write(path, withSetting(text, tag, on));
  }
  addBand(sect: X, where: "header" | "footer", type: string, xml: string) {
    const part = this.pkg.freeName(this.base, where, "xml");
    this.pkg.write(part, xml);
    this.pkg.contentType(part, CT[where]);
    const rid = this.pkg.addRel(this.src.main, REL[where], part.slice(this.base.length));
    const ref = el(`w:${where}Reference`, { "w:type": type, "r:id": rid });
    const i = sect.kids.findIndex((k) => typeof k !== "string" && !/^w:(header|footer)Reference$/.test(k.tag));
    if (i < 0) sect.kids.push(ref); else sect.kids.splice(i, 0, ref);
  }
  bandPart(where: "header" | "footer", body: string) {
    const tag = where === "header" ? "w:hdr" : "w:ftr";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${tag} xmlns:w="${NS.w}" xmlns:r="${NS.r}">${body || "<w:p/>"}</${tag}>`;
  }

  /** document.xml's root start tag with any namespace the new content uses declared. */
  root(head: string) {
    let h = head;
    for (const [p, uri] of [["w", NS.w], ["r", NS.r]] as const) h = setRootAttr(h, `xmlns:${p}`, uri, true);
    return h;
  }

  /** The notes kept as they were in the file, with the review decisions made so far applied. */
  keptNotes(kind: NoteKind): string {
    const keep = this.src.notes?.[kind]?.keep ?? "";
    return this.model.decisions?.length ? decided(keep, this.model.decisions) : keep;
  }
  /** footnotes.xml / endnotes.xml: as they were while the notes and their words didn't change; else rebuilt with the
   *  separators and any note the text doesn't refer to (a header's, a text box's) kept as they were (§17.11). */
  writeNotes(kind: NoteKind) {
    const src = this.src.notes?.[kind], list = this.referenced(kind);
    if (!src && !list.length) return;
    // the notes the text doesn't refer to itself (a kept table's, a text box's) are decided by Accept all / Reject all
    // the way the headers are (stories.ts keptStories)
    const keep = src ? this.keptNotes(kind) : "";
    if (src && src.sig === notesSig(this.model.doc, this.model.notes ?? {}, kind) && keep === src.keep) return;
    const part = src?.part ?? `${this.base}${kind}s.xml`;
    this.part = part; this.noteKind = kind;
    let body = "";
    for (const note of list) {
      const id = this.noteIds[kind].get(note.nid);
      if (!id) continue;
      let inner = unpairedMovesOut(this.blocks(note.content)); // (a move's range half whose partner went: as in the text)
      // the note's own number comes first (Word's footnoteRef run); a note made here gets one (one from the file whose
      // number was deleted stays as it was decided, as Word leaves it)
      if (!note.id && !note.numbered && !new RegExp(`<w:${kind}Ref/>`).test(inner)) inner = inner.replace(/^(<w:p\b[^>]*>(?:<w:pPr>[\s\S]*?<\/w:pPr>|<w:pPr\/>)?)/, (_: string, head: string) => `${head}<w:r><w:rPr><w:rStyle w:val="${this.style(kind === "footnote" ? "footnoteRef" : "endnoteRef")}"/></w:rPr><w:${kind}Ref/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>`);
      if (!/<\/w:p>$|<w:p\/>$/.test(inner)) inner += "<w:p/>";
      body += `<w:${kind} w:id="${id}">${inner}</w:${kind}>`;
    }
    this.part = this.src.main; this.noteKind = null;
    if (src) { this.pkg.write(part, src.head + keep + body + src.tail); return; }
    // a document's first notes: the part, its separators (ids -1 and 0, as Word numbers them) and where they're listed
    const sep = (type: string, id: number, tag: string) => `<w:${kind} w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${tag}/></w:r></w:p></w:${kind}>`;
    this.pkg.write(part, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:${kind}s xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:w14="${NS.w14}" xmlns:mc="${NS.mc}" mc:Ignorable="w14">${sep("separator", -1, "separator")}${sep("continuationSeparator", 0, "continuationSeparator")}${body}</w:${kind}s>`);
    this.pkg.contentType(part, CT[`${kind}s`]);
    this.pkg.addRel(this.src.main, REL[`${kind}s`], part.slice(this.base.length));
    const st = this.pkg.read(`${this.base}settings.xml`);
    if (st && !kid(parseXml(st), `w:${kind}Pr`)) this.pkg.write(`${this.base}settings.xml`, setRootChild(st, `w:${kind}Pr`, `<w:${kind}Pr><w:${kind} w:id="-1"/><w:${kind} w:id="0"/></w:${kind}Pr>`, settingsAfter(`${kind}Pr`)));
  }

  finish() {
    const b = this.base;
    this.writeNotes("footnote");
    this.writeNotes("endnote");
    writeComments(this.pkg, this.src.main, b, this.comments, this.src.comments ?? {}, { text: () => this.style("commentText"), ref: () => this.style("commentRef") });
    // a comment deleted here whose anchors sit in something the editor keeps whole (a content control, a header, a
    // note): its anchors go too, wherever they are, so none points at a comment comments.xml no longer has
    const gone = Object.keys(this.src.comments ?? {}).filter((id) => !this.comments.some((c) => c.id === id));
    if (gone.length) {
      const stories = [this.src.main, ...this.pkg.rels(this.src.main).filter((r) => !r.external && [REL.header, REL.footer, REL.footnotes, REL.endnotes].includes(r.type)).map((r) => resolveTarget(this.src.main, r.target))];
      for (const part of stories) { const x = this.pkg.read(part); const y = x && dropAnchors(x, gone); if (x && y !== x) this.pkg.write(part, y!); }
    }
    // styles the new content uses
    if (this.newStyles.length) {
      const st = this.pkg.read(`${b}styles.xml`);
      if (st) this.pkg.write(`${b}styles.xml`, appendToRoot(st, this.newStyles.join("")));
      else {
        // a file with no styles part at all (not one Word made): give it one, so the new paragraphs look as meant
        this.pkg.write(`${b}styles.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="${NS.w}">${this.newStyles.join("")}</w:styles>`);
        this.pkg.contentType(`${b}styles.xml`, CT.styles);
        this.pkg.addRel(this.src.main, REL.styles, "styles.xml");
      }
    }
    this.normalStyle();
    this.trackSetting();
    // Accept all / Reject all reach the headers and footers too (their revisions, decided in the XML: stories.ts)
    if (this.model.decisions?.length) for (const part of headerFooterParts(this.pkg, this.src.main)) { const x = this.pkg.read(part)!, y = decided(x, this.model.decisions); if (y !== x) this.pkg.write(part, y); }
    // numbering for new lists: abstract definitions before the first <w:num>, nums after the last
    if (this.newAbstract.length || this.newNums.length) {
      let nx = this.pkg.read(`${b}numbering.xml`);
      if (!nx) {
        nx = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="${NS.w}"></w:numbering>`;
        this.pkg.contentType(`${b}numbering.xml`, CT.numbering);
        this.pkg.addRel(this.src.main, REL.numbering, "numbering.xml");
      }
      nx = insertInRoot(nx, this.newAbstract.join(""), ["w:num", "w:numIdMacAtCleanup"]);
      nx = insertInRoot(nx, this.newNums.join(""), ["w:numIdMacAtCleanup"]);
      this.pkg.write(`${b}numbering.xml`, nx);
    }
    // whose save this was
    const core = this.pkg.read("docProps/core.xml");
    if (core) {
      const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
      let c = /<cp:lastModifiedBy>[\s\S]*?<\/cp:lastModifiedBy>|<cp:lastModifiedBy\/>/.test(core) ? core.replace(/<cp:lastModifiedBy>[\s\S]*?<\/cp:lastModifiedBy>|<cp:lastModifiedBy\/>/, () => `<cp:lastModifiedBy>${xmlText(OS_AUTHOR)}</cp:lastModifiedBy>`) : appendToRoot(core, `<cp:lastModifiedBy>${xmlText(OS_AUTHOR)}</cp:lastModifiedBy>`);
      c = c.replace(/(<dcterms:modified\b[^>]*>)[^<]*(<\/dcterms:modified>)/, (_: string, open: string, close: string) => `${open}${now}${close}`);
      this.pkg.write("docProps/core.xml", c);
    }
  }
  /** Track Changes on or off: settings.xml's trackRevisions (§17.15.1.89), in its place in the settings sequence. */
  trackSetting() {
    if (this.model.track === undefined) return;
    const path = `${this.base}settings.xml`, text = this.pkg.read(path);
    const on = settingOn(text, "trackRevisions");
    if (on === this.model.track) return;
    if (!text) {
      if (!this.model.track) return;
      this.pkg.write(path, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings xmlns:w="${NS.w}"><w:trackRevisions/></w:settings>`);
      this.pkg.contentType(path, CT.settings);
      this.pkg.addRel(this.src.main, REL.settings, "settings.xml");
      return;
    }
    this.pkg.write(path, withSetting(text, "trackRevisions", this.model.track));
  }
  /** Page setup's font, size, spacing and first-line indent live in the Normal style: patched there when they changed. */
  normalStyle() {
    const a = this.src.settings, b = this.s;
    const keys = ["font", "size", "lineHeight", "spaceBefore", "spaceAfter", "indentFirst"] as const;
    if (keys.every((k) => a[k] === b[k])) return;
    const path = `${this.base}styles.xml`, text = this.pkg.read(path);
    if (!text) return;
    const root = parseAt(text);
    const st = kids(root, "w:style").find((x) => x.attrs["w:type"] === "paragraph" && /^(1|true)$/.test(x.attrs["w:default"] ?? "")) ?? kids(root, "w:style").find((x) => x.attrs["w:styleId"] === "Normal");
    if (!st) return;
    const x = clone(st);
    let pPr = kid(x, "w:pPr"), rPr = kid(x, "w:rPr");
    if (!pPr) { pPr = el("w:pPr"); put(x, "w:pPr", pPr); }
    if (!rPr) { rPr = el("w:rPr"); put(x, "w:rPr", rPr); }
    if (a.font !== b.font) put(rPr, "w:rFonts", el("w:rFonts", { "w:ascii": b.font, "w:hAnsi": b.font, "w:cs": b.font }));
    if (a.size !== b.size) { put(rPr, "w:sz", el("w:sz", { "w:val": Math.round(b.size * 2) })); put(rPr, "w:szCs", el("w:szCs", { "w:val": Math.round(b.size * 2) })); }
    const sp: Record<string, string | number | undefined> = {};
    if (a.lineHeight !== b.lineHeight) { sp["w:line"] = Math.round(b.lineHeight * 240); sp["w:lineRule"] = "auto"; }
    if (a.spaceBefore !== b.spaceBefore) sp["w:before"] = tw(b.spaceBefore);
    if (a.spaceAfter !== b.spaceAfter) sp["w:after"] = tw(b.spaceAfter);
    if (Object.keys(sp).length) setOn(pPr, "w:spacing", sp);
    if (a.indentFirst !== b.indentFirst) setOn(pPr, "w:ind", { "w:firstLine": tw(b.indentFirst), "w:hanging": undefined });
    const st2 = st as XS;
    this.pkg.write(path, text.slice(0, st2.s) + xmlOf(x) + text.slice(st2.e));
  }
}

const xmlText = escText;
// settings.xml's children in their schema order (CT_Settings, §17.15.1), for putting one in its place
const SETTINGS_ORDER = ["writeProtection", "view", "zoom", "removePersonalInformation", "removeDateAndTime", "doNotDisplayPageBoundaries", "displayBackgroundShape", "printPostScriptOverText", "printFractionalCharacterWidth", "printFormsData", "embedTrueTypeFonts", "embedSystemFonts", "saveSubsetFonts", "saveFormsData", "mirrorMargins", "alignBordersAndEdges", "bordersDoNotSurroundHeader", "bordersDoNotSurroundFooter", "gutterAtTop", "hideSpellingErrors", "hideGrammaticalErrors", "activeWritingStyle", "proofState", "formsDesign", "attachedTemplate", "linkStyles", "stylePaneFormatFilter", "stylePaneSortMethod", "documentType", "mailMerge", "revisionView", "trackRevisions", "doNotTrackMoves", "doNotTrackFormatting", "documentProtection", "autoFormatOverride", "styleLockTheme", "styleLockQFSet", "defaultTabStop", "autoHyphenation", "consecutiveHyphenLimit", "hyphenationZone", "doNotHyphenateCaps", "showEnvelope", "summaryLength", "clickAndTypeStyle", "defaultTableStyle", "evenAndOddHeaders", "bookFoldRevPrinting", "bookFoldPrinting", "bookFoldPrintingSheets", "drawingGridHorizontalSpacing", "drawingGridVerticalSpacing", "displayHorizontalDrawingGridEvery", "displayVerticalDrawingGridEvery", "doNotUseMarginsForDrawingGridOrigin", "drawingGridHorizontalOrigin", "drawingGridVerticalOrigin", "doNotShadeFormData", "noPunctuationKerning", "characterSpacingControl", "printTwoOnOne", "strictFirstAndLastChars", "noLineBreaksAfter", "noLineBreaksBefore", "savePreviewPicture", "doNotValidateAgainstSchema", "saveInvalidXml", "ignoreMixedContent", "alwaysShowPlaceholderText", "doNotDemarcateInvalidXml", "saveXmlDataOnly", "useXSLTWhenSaving", "saveThroughXslt", "showXMLTags", "alwaysMergeEmptyNamespace", "updateFields", "hdrShapeDefaults", "footnotePr", "endnotePr", "compat", "docVars", "rsids", "m:mathPr", "attachedSchema", "themeFontLang", "clrSchemeMapping", "doNotIncludeSubdocsInStats", "doNotAutoCompressPictures", "forceUpgrade", "captions", "readModeInkLockDown", "smartTagType", "sl:schemaLibrary", "shapeDefaults", "doNotEmbedSmartTags", "decimalSymbol", "listSeparator"];
/** A run's text and field code as a deletion holds them (delText, delInstrText) or as ordinary text (t, instrText). */
export function deletedText(xml: string, deleted: boolean): string {
  return deleted
    ? xml.replace(/<(\/?)w:t(?=[\s>/])/g, (_: string, end: string) => `<${end}w:delText`).replace(/<(\/?)w:instrText(?=[\s>/])/g, (_: string, end: string) => `<${end}w:delInstrText`)
    : xml.replace(/<(\/?)w:delText(?=[\s>/])/g, (_: string, end: string) => `<${end}w:t`).replace(/<(\/?)w:delInstrText(?=[\s>/])/g, (_: string, end: string) => `<${end}w:instrText`);
}
/** settings.xml with one yes / no setting on or off: every copy of it taken out (whatever its value, however it's
 *  written), then, when it's on, one bare element in its place in the settings sequence (§17.15.1). Structural, through
 *  the parser (ooxml.ts setRootChild); a self-closing root is opened first. */
export function withSetting(text: string, tag: string, on: boolean): string {
  return setRootChild(text, `w:${tag}`, on ? `<w:${tag}/>` : null, settingsAfter(tag));
}
/** The settings that come after this one in the sequence (§17.15.1), as element names. */
const settingsAfter = (tag: string) => SETTINGS_ORDER.slice(SETTINGS_ORDER.indexOf(tag) + 1).map((x) => (x.includes(":") ? x : `w:${x}`));
const xmlAttr = escAttr;

/** The header / footer line from page setup: three slots on tab stops, the page number as a PAGE field (§17.16.5.48). */
function band(s: DocSettings, where: "header" | "footer", width: number): string {
  const spot = s.pageNumber.startsWith(where) ? (s.pageNumber.split("-")[1] as "left" | "center" | "right") : null;
  const text = s[where].trim();
  if (!text && !spot) return "<w:p/>";
  const t = (v: string) => (v ? `<w:r><w:t xml:space="preserve">${xmlText(v)}</w:t></w:r>` : "");
  const page = `${t(s.pageNumberPrefix)}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const slots: Record<"left" | "center" | "right", string> = { left: "", center: "", right: "" };
  if (spot) slots[spot] += page;
  if (text) slots[spot === "left" ? "right" : "left"] += t(text);
  const tab = "<w:r><w:tab/></w:r>";
  let runs = slots.left;
  if (slots.center || slots.right) runs += tab + slots.center;
  if (slots.right) runs += tab + slots.right;
  return `<w:p><w:pPr><w:tabs><w:tab w:val="center" w:pos="${tw(width / 2)}"/><w:tab w:val="right" w:pos="${tw(width)}"/></w:tabs><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:firstLine="0"/></w:pPr>${runs}</w:p>`;
}

export { decode, els };
