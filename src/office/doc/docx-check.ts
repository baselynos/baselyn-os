// The last two looks before a .docx is saved, besides the XML check (docx-write.ts guard), as Spreadsheets and
// Presentations have them. Both refuse the save with a plain sentence, and nothing is written.
//  (1) The package holds together (ECMA-376 Part 2 §9–10; Part 1 §17.11, §17.13.4, §17.13.6): relationship ids unique
//      in each .rels part; every internal target there; every part with a content type; every r:id a part uses among
//      its own relationships; every comment and note a story refers to there in comments.xml / footnotes.xml /
//      endnotes.xml; every bookmark started once and ended. A problem the opened file already had (Word and other
//      programs save odd things) isn't held against the edit: only those exact occurrences are let through, one more
//      of the same is refused (the Presentations rule).
//  (2) Nothing is lost without the owner's doing (the inventory): note references, comments, bookmarks, fields,
//      drawings and pictures, equations, content controls, text boxes, tables, rows and cells, counted in the stories
//      the file had (the text, the footnotes, the endnotes) and in what the save writes. A count may drop only by as
//      much as the document in the editor dropped it since it was opened (what the owner deleted, accepted or rejected,
//      counted the same way); anything more is something the editor or the writer lost on its own. Pure: parts in, a
//      sentence (or null) out. Every part is read with the XML parser (either quote, spaces around "=").
import { kid, parseXml, type X } from "../xml.ts";
import { readXml, resolveTarget } from "./ooxml.ts";
import type { PNode } from "./model.ts";
import type { DocNote } from "./notes.ts";

type Files = Record<string, Uint8Array>;
const R_NS = new Set(["http://schemas.openxmlformats.org/officeDocument/2006/relationships", "http://purl.oclc.org/ooxml/officeDocument/relationships"]);
const T = (k: string) => `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${k}`;
const isEl = (k: X | string): k is X => typeof k !== "string";
const els = (x: X | undefined) => (x ? x.kids.filter(isEl) : []);
const read = (files: Files, n: string): X | null => { const b = files[n]; if (!b) return null; try { return parseXml(readXml(b)); } catch { return null; } };
const walk = (x: X, f: (e: X) => boolean | void) => { if (f(x) === false) return; for (const k of els(x)) walk(k, f); };

type Rel = { id: string; type: string; target: string; external: boolean };
const relsPath = (part: string) => { const i = part.lastIndexOf("/"); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const ownerOf = (rels: string) => { const m = /^(.*?)_rels\/(.+)\.rels$/.exec(rels); return m ? `${m[1]}${m[2]}` : null; };
function relsOf(files: Files, part: string): Rel[] {
  const x = read(files, relsPath(part));
  return x ? els(x).filter((e) => e.tag === "Relationship").map((e) => ({ id: e.attrs.Id ?? "", type: e.attrs.Type ?? "", target: e.attrs.Target ?? "", external: e.attrs.TargetMode === "External" })) : [];
}
/** The main document part and its story parts (where the text, notes, headers and footers are). */
function storiesOf(files: Files) {
  const root = read(files, "_rels/.rels");
  const main = (root ? els(root).find((e) => /\/officeDocument$/.test(e.attrs.Type ?? ""))?.attrs.Target ?? "" : "").replace(/^\/+/, "") || "word/document.xml";
  const rels = relsOf(files, main), of = (k: string) => rels.filter((r) => !r.external && r.type === T(k)).map((r) => resolveTarget(main, r.target)).filter((p) => files[p]);
  return { main, headers: [...of("header"), ...of("footer")], footnotes: of("footnotes")[0], endnotes: of("endnotes")[0], comments: of("comments")[0] };
}

// ── (1) the package ──
/** Every problem with how the package holds together, each as a plain sentence (the same problem, the same words). */
export function packageProblems(files: Files): string[] {
  const out: string[] = [];
  const all = Object.keys(files).filter((n) => !n.endsWith("/")), set = new Set(all);
  // content types: a Default for the extension, or an Override for the part
  const ct = read(files, "[Content_Types].xml");
  const defaults = new Set(els(ct ?? undefined).filter((e) => e.tag === "Default").map((e) => (e.attrs.Extension ?? "").toLowerCase()));
  const overrides = new Set(els(ct ?? undefined).filter((e) => e.tag === "Override").map((e) => (e.attrs.PartName ?? "").replace(/^\/+/, "").toLowerCase()));
  for (const n of all) if (n !== "[Content_Types].xml" && !overrides.has(n.toLowerCase()) && !defaults.has((n.split(".").pop() ?? "").toLowerCase())) out.push(`${n} has no content type`);
  // relationships: ids unique in their part, internal targets there
  const relIds = new Map<string, Set<string>>();
  for (const rn of all.filter((n) => n.endsWith(".rels"))) {
    const owner = ownerOf(rn);
    if (owner === null || (owner && !set.has(owner))) continue;
    const x = read(files, rn), ids = new Set<string>();
    for (const r of els(x ?? undefined).filter((e) => e.tag === "Relationship")) {
      const id = r.attrs.Id ?? "";
      if (ids.has(id)) out.push(`${rn} has two relationships with the id ${id}`);
      ids.add(id);
      if (r.attrs.TargetMode === "External") continue;
      const target = owner ? resolveTarget(owner, r.attrs.Target ?? "") : (r.attrs.Target ?? "").replace(/^\/+/, "");
      if (target && !set.has(target)) out.push(`${owner || "the package"} points at ${target}, which isn't there (${id})`);
    }
    if (owner) relIds.set(owner, ids);
  }
  // every r:id a part uses is one of its own relationships
  for (const n of all) {
    if (n.endsWith(".rels") || !/\.xml$/i.test(n) || n === "[Content_Types].xml") continue;
    const x = read(files, n);
    if (!x) continue;
    const ids = relIds.get(n) ?? new Set<string>();
    const look = (e: X, scope: Set<string>) => {
      let here = scope;
      for (const [k, v] of Object.entries(e.attrs)) if (k.startsWith("xmlns:") && R_NS.has(v)) { if (here === scope) here = new Set(scope); here.add(k.slice(6)); }
      for (const [k, v] of Object.entries(e.attrs)) { const i = k.indexOf(":"); if (i > 0 && here.has(k.slice(0, i)) && v && !ids.has(v)) out.push(`${n} refers to ${k}="${v}", which it has no relationship for`); }
      for (const c of els(e)) look(c, here);
    };
    look(x, new Set(["r"])); // (Word's own prefix, declared on the root of every part that uses it)
  }
  // comments, notes and bookmarks
  const s = storiesOf(files);
  const idsIn = (part: string | undefined, tag: string) => new Set(part ? els(read(files, part) ?? undefined).filter((e) => e.tag === tag).map((e) => e.attrs["w:id"] ?? "") : []);
  const comments = idsIn(s.comments, "w:comment"), footnotes = idsIn(s.footnotes, "w:footnote"), endnotes = idsIn(s.endnotes, "w:endnote");
  for (const part of [s.main, ...s.headers, s.footnotes, s.endnotes].filter((p): p is string => !!p)) {
    const x = read(files, part);
    if (!x) continue;
    const starts = new Map<string, number>(), ends = new Map<string, number>();
    walk(x, (e) => {
      const id = e.attrs["w:id"] ?? "";
      if (/^w:comment(RangeStart|RangeEnd|Reference)$/.test(e.tag) && !comments.has(id)) out.push(`${part} marks comment ${id}, which the comments part doesn't have`);
      if (e.tag === "w:footnoteReference" && !footnotes.has(id)) out.push(`${part} refers to footnote ${id}, which the footnotes part doesn't have`);
      if (e.tag === "w:endnoteReference" && !endnotes.has(id)) out.push(`${part} refers to endnote ${id}, which the endnotes part doesn't have`);
      if (e.tag === "w:bookmarkStart") starts.set(id, (starts.get(id) ?? 0) + 1);
      if (e.tag === "w:bookmarkEnd") ends.set(id, (ends.get(id) ?? 0) + 1);
    });
    for (const [id, k] of starts) { if (k > 1) out.push(`${part} starts bookmark ${id} ${k} times`); if (!ends.has(id)) out.push(`${part} starts bookmark ${id} and never ends it`); }
    for (const id of ends.keys()) if (!starts.has(id)) out.push(`${part} ends bookmark ${id}, which never starts`);
  }
  // the content model Word holds every story to
  for (const part of [s.main, ...s.headers, s.footnotes, s.endnotes, s.comments].filter((p): p is string => !!p)) {
    const x = read(files, part);
    if (x) out.push(...modelProblems(part, x));
  }
  return out;
}

// what holds blocks (a run directly inside one of these isn't in a paragraph)
const HOSTS = /^w:(document|body|hdr|ftr|footnotes|footnote|endnotes|endnote|comments|comment|txbxContent|tbl|tr|tc)$/;
const BLOCKS = /^w:(p|tbl|sdt|customXml|altChunk)$/;
/** Where a story breaks the content model Word holds it to (ECMA-376 Part 1 §17.3, §17.4), each as a plain sentence: a
 *  run outside a paragraph; a cell with no paragraph at its end; a row with no cell; a row that doesn't reach exactly
 *  across its table's grid (its gridBefore, its cells' spans, its gridAfter); a cell continuing a vertical merge with
 *  no merged cell of its width above it. */
export function modelProblems(part: string, x: X): string[] {
  const out: string[] = [];
  const visit = (e: X, host: string) => {
    if (e.tag === "w:r" && host !== "w:p") out.push(`${part} has a run outside a paragraph (in a ${host.slice(2)})`);
    if (e.tag === "w:tc") {
      const blocks = els(e).filter((k) => BLOCKS.test(k.tag)), last = blocks[blocks.length - 1];
      if (!last || last.tag === "w:tbl" || last.tag === "w:altChunk") out.push(`${part} has a table cell that doesn't end with a paragraph`);
    }
    if (e.tag === "w:tr" && !els(e).some((k) => k.tag === "w:tc" || k.tag === "w:sdt" || k.tag === "w:customXml")) out.push(`${part} has a table row with no cell`);
    if (e.tag === "w:tbl") out.push(...gridProblems(part, e));
    const next = e.tag === "w:p" ? "w:p" : HOSTS.test(e.tag) ? e.tag : host;
    for (const k of els(e)) visit(k, next);
  };
  visit(x, x.tag);
  return out;
}
function gridProblems(part: string, tbl: X): string[] {
  const out: string[] = [];
  const grid = els(kid(tbl, "w:tblGrid")).filter((g) => g.tag === "w:gridCol").length;
  const n = (e: X | undefined) => Math.max(0, Number(e?.attrs["w:val"] ?? 0) || 0);
  let above: { col: number; span: number; vm: string }[] = [];
  for (const tr of els(tbl).filter((k) => k.tag === "w:tr")) {
    const pr = kid(tr, "w:trPr");
    let col = n(kid(pr, "w:gridBefore"));
    const cells: { col: number; span: number; vm: string }[] = [];
    for (const tc of els(tr).filter((k) => k.tag === "w:tc")) {
      const tcPr = kid(tc, "w:tcPr"), span = Math.max(1, n(kid(tcPr, "w:gridSpan")) || 1), vm = kid(tcPr, "w:vMerge");
      const cell = { col, span, vm: vm ? (vm.attrs["w:val"] === "restart" ? "restart" : "continue") : "" };
      if (cell.vm === "continue" && !above.some((a) => a.col === col && a.span === span && a.vm)) out.push(`${part} has a merged cell with nothing above it to continue`);
      cells.push(cell);
      col += span;
    }
    const reach = col + n(kid(pr, "w:gridAfter"));
    if (grid && cells.length && reach !== grid) out.push(`${part} has a table row ${reach} columns wide in a table of ${grid}`);
    above = cells;
  }
  return out;
}

// ── (2) the inventory ──
export type Atoms = { noteRefs: number; comments: number; bookmarks: number; fields: number; drawings: number; equations: number; controls: number; textBoxes: number; tables: number; rows: number; cells: number; pageBreaks: number; columnBreaks: number };
const KINDS: (keyof Atoms)[] = ["noteRefs", "comments", "bookmarks", "fields", "drawings", "equations", "controls", "textBoxes", "tables", "rows", "cells", "pageBreaks", "columnBreaks"];
const NAMES: Record<keyof Atoms, string> = { noteRefs: "a footnote or endnote number", comments: "a comment", bookmarks: "a bookmark", fields: "a field", drawings: "a picture or drawing", equations: "an equation", controls: "a content control", textBoxes: "a text box", tables: "a table", rows: "a table row", cells: "a table cell", pageBreaks: "a page break", columnBreaks: "a column break" };
const zero = (): Atoms => ({ noteRefs: 0, comments: 0, bookmarks: 0, fields: 0, drawings: 0, equations: 0, controls: 0, textBoxes: 0, tables: 0, rows: 0, cells: 0, pageBreaks: 0, columnBreaks: 0 });
const isToc = (sdt: X) => /table of contents/i.test(kid(kid(kid(sdt, "w:sdtPr"), "w:docPartObj"), "w:docPartGallery")?.attrs["w:val"] ?? "");
const TOC = /^\s*TOC\b/i;
/** The atoms in some Word XML (a part, or a kept piece's fragment), in document order. A table of contents counts as
 *  one content control, as a content control or as a bare TOC field: what's inside it is made from the headings, and
 *  changes whenever it's updated. A field counts once its code is known (at its separator or end); comments once each. */
function count(x: X, into: Atoms, comments: Set<string>) {
  const fields: { instr: string; counted: boolean }[] = [];
  const inToc = () => fields.some((f) => TOC.test(f.instr));
  const settle = (f: { instr: string; counted: boolean }) => {
    if (f.counted) return;
    f.counted = true;
    if (TOC.test(f.instr)) { if (!fields.slice(0, -1).some((g) => TOC.test(g.instr))) into.controls++; }
    else if (!inToc()) into.fields++;
  };
  walk(x, (e) => {
    if (e.tag === "w:fldChar") {
      const type = e.attrs["w:fldCharType"];
      if (type === "begin") fields.push({ instr: "", counted: false });
      else if (type === "separate" && fields.length) settle(fields[fields.length - 1]);
      else if (type === "end" && fields.length) { settle(fields[fields.length - 1]); fields.pop(); }
      return;
    }
    if (e.tag === "w:instrText" && fields.length) { fields[fields.length - 1].instr += e.kids.filter((k) => typeof k === "string").join(""); return; }
    if (inToc()) return; // (a table of contents' own entries, links and page fields)
    switch (e.tag) {
      case "w:footnoteReference": case "w:endnoteReference": into.noteRefs++; break;
      case "w:commentRangeStart": case "w:commentReference": comments.add(e.attrs["w:id"] ?? ""); break;
      case "w:bookmarkStart": into.bookmarks++; break;
      case "w:fldSimple": if (TOC.test(e.attrs["w:instr"] ?? "")) { into.controls++; return false; } into.fields++; break;
      case "w:drawing": case "w:pict": case "w:object": into.drawings++; break;
      case "m:oMath": into.equations++; break;
      case "w:sdt": into.controls++; if (isToc(e)) return false; break;
      case "w:txbxContent": into.textBoxes++; break;
      case "w:tbl": into.tables++; break;
      case "w:tr": into.rows++; break;
      case "w:tc": into.cells++; break;
      // breaks by type: a line break is the text's own, a page or column break is an atom (a code block holds neither)
      case "w:br": if (e.attrs["w:type"] === "page") into.pageBreaks++; else if (e.attrs["w:type"] === "column") into.columnBreaks++; break;
    }
  });
}
const fragment = (xml: string): X | null => { try { return parseXml(`<r>${xml}</r>`); } catch { return null; } };
/** The atoms in a document's stories as a file holds them: the text, the footnotes, the endnotes (headers and footers
 *  are written as decided or as the owner set them in Page setup: nothing there is lost on its own). */
export function fileAtoms(files: Files): Atoms {
  const s = storiesOf(files), a = zero(), comments = new Set<string>();
  for (const part of [s.main, s.footnotes, s.endnotes]) { const x = part ? read(files, part) : null; if (x) count(x, a, comments); }
  a.comments = comments.size;
  return a;
}
/** The same atoms in the document as the editor holds it, counted as the writer writes them: its nodes (a note's
 *  number, a picture, a table, its rows and cells, a table of contents) and what its kept pieces' XML holds (each
 *  piece once: a pasted copy of one is written once), in the text and the notes; a comment with its range here, or
 *  inside a kept piece, with its replies. */
export function modelAtoms(doc: PNode, notes: Record<string, DocNote> = {}, islands: Record<string, string> = {}, threads: { id: string; parent?: string }[] = [], kept: string[] = []): Atoms {
  const a = zero(), comments = new Set<string>(), seen = new Set<string>();
  const go = (n: PNode) => {
    for (const m of n.marks ?? []) if (m.type === "comment" && (m as { attrs?: { id?: unknown } }).attrs?.id != null) comments.add(String((m as { attrs: { id: unknown } }).attrs.id));
    switch (n.type) {
      case "noteRef": a.noteRefs++; break;
      case "image": a.drawings++; break;
      case "pageBreak": a.pageBreaks++; break;
      case "table": a.tables++; break;
      case "tableRow": a.rows++; break;
      case "tableCell": case "tableHeader": if (!n.attrs?.gap) a.cells += Math.max(1, Number(n.attrs?.rowspan) || 1); break; // (a row's gridBefore / gridAfter is no cell)
      // a table of contents as Word wrote it is its XML, what it holds counted as the file counts it (the bookmarks before
      // an old-style one's field too); one rebuilt here is the writer's own, a control and nothing more
      case "toc": {
        const old = String(n.attrs?.xml || islands[String(n.attrs?.id ?? "")] || ""), x = !n.attrs?.changed ? fragment(old) : null;
        if (x && x.kids.length) { count(x, a, comments); return; }
        // (rebuilt: the bookmarks that ran on out of the old one go round the new one, docx-write.ts toc)
        a.controls++;
        const ids = (re: RegExp) => new Set([...old.matchAll(re)].map((m) => m[1]));
        const ends = ids(/<w:bookmarkEnd\b[^>]*\bw:id="(-?\d+)"/g);
        for (const id of ids(/<w:bookmarkStart\b[^>]*\bw:id="(-?\d+)"/g)) if (!ends.has(id)) a.bookmarks++;
        return;
      }
      case "island": case "islandBlock": case "islandMark": {
        const id = String(n.attrs?.id ?? "");
        if (id && !n.attrs?.xml) { if (seen.has(id)) return; seen.add(id); }
        const x = fragment(String(n.attrs?.xml || islands[id] || ""));
        if (x) count(x, a, comments);
        return;
      }
    }
    n.content?.forEach(go);
  };
  go(doc);
  // the notes the text refers to: the ones the save writes (a note whose number was deleted goes with it)
  const referred = new Set<string>();
  const refs = (n: PNode) => { if (n.type === "noteRef" && n.attrs?.nid != null) referred.add(String(n.attrs.nid)); n.content?.forEach(refs); };
  refs(doc);
  for (const note of Object.values(notes)) if (referred.has(note.nid)) note.content.forEach(go);
  // the notes kept as they were (a kept table's, a text box's), as they'll be written
  for (const xml of kept) { const x = fragment(xml); if (x) count(x, a, comments); }
  for (const c of threads) if (c.parent && comments.has(c.parent)) comments.add(c.id);
  a.comments = comments.size;
  return a;
}

// ── the decision ──
const tally = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };
/** The problems in `now` beyond what `had` allowed, occurrence by occurrence. */
function beyond(now: string[], had: Map<string, number>): string[] {
  const left = new Map(had), out: string[] = [];
  for (const x of now) { const n = left.get(x) ?? 0; if (n > 0) left.set(x, n - 1); else out.push(x); }
  return out;
}
const refused = (why: string) => `Not saved: ${why}. Nothing was written; the file is as it was. Undo the last change and save again.`;
/** Why this save mustn't go ahead, in a plain sentence, or null. `opened` / `now`: the document's atoms in the editor
 *  when it was opened and as it is (modelAtoms); without `opened` the inventory isn't checked. */
export function docxSaveProblem(original: Files, out: Files, atoms?: { opened: Atoms; now: Atoms }): string | null {
  const fresh = beyond(packageProblems(out), tally(packageProblems(original)));
  if (fresh.length) return refused(`the Word file wouldn't hold together (${fresh[0]}${fresh.length > 1 ? `, and ${fresh.length - 1} more` : ""})`);
  if (atoms) {
    const was = fileAtoms(original), is = fileAtoms(out);
    for (const k of KINDS) {
      const lost = was[k] - is[k], meant = Math.max(0, atoms.opened[k] - atoms.now[k]);
      if (lost > meant) return refused(`${lost - meant === 1 ? NAMES[k] : `${lost - meant} of ${NAMES[k].replace(/^an? /, "the ")}s`} would have been lost (the document had ${was[k]}, the save would write ${is[k]}, and ${meant ? `only ${meant} ${meant === 1 ? "was" : "were"} taken out here` : "none was taken out here"})`);
    }
  }
  return null;
}
