// A table of contents: Word's TOC field (§17.16.5.68) — its switches, the entries it shows (one paragraph per heading in
// the "toc 1"… styles: the heading's words, a tab, its page number as a PAGEREF field to a _Toc bookmark on the
// heading), and Word's own wrapping of it in a "Table of Contents" content control. Read from Word, rebuilt here from
// the document's headings, written the way Word writes one. No DOM: runs in Node too.
import type { PNode } from "./model.ts";
import { escAttr, escText } from "./ooxml.ts";
import { all, kid, textOf, type X } from "../xml.ts";

export type TocEntry = { level: number; text: string; page: string; anchor?: string };
/** A table of contents' entries as its paragraphs show them (the words a tracked deletion took out aren't shown): each
 *  "toc N" paragraph's words, the page after its last tab, the bookmark its link or PAGEREF points at; a "TOC Heading"
 *  paragraph is its title. `levels`: each paragraph style's toc level (0: not an entry); `titles`: the title styles. */
export function tocEntriesOf(paras: X[], levels: Record<string, number>, titles: string[]): { entries: TocEntry[]; title: string } {
  const entries: TocEntry[] = [];
  let title = "";
  const order = function* (x: X): Generator<X> { yield x; for (const k of x.kids) if (typeof k !== "string") yield* order(k); };
  for (const p of paras) {
    const st = kid(kid(p, "w:pPr"), "w:pStyle")?.attrs["w:val"] ?? "", lv = levels[st] ?? 0, tabs = all(kid(p, "w:pPr"), "w:tab");
    let t = "";
    for (const c of order(p)) if (c.tag === "w:t") t += textOf(c); else if (c.tag === "w:tab" && !tabs.includes(c)) t += "\t";
    if (!lv) { if (titles.includes(st) && t.trim()) title = t.trim(); continue; }
    const cut = t.lastIndexOf("\t");
    const anchor = all(p, "w:hyperlink")[0]?.attrs["w:anchor"] ?? /PAGEREF\s+(\S+)/.exec(all(p, "w:instrText").map(textOf).join(""))?.[1];
    const e: TocEntry = { level: lv, text: (cut >= 0 ? t.slice(0, cut) : t).trim(), page: cut >= 0 ? t.slice(cut + 1).trim() : "" };
    if (anchor) e.anchor = anchor;
    entries.push(e);
  }
  return { entries, title };
}
export const TOC_INSTR = 'TOC \\o "1-3" \\h \\z \\u';
/** Which heading levels the field lists (\o "1-3"; Word's default when there's no \o is 1-9 by outline level). */
export function tocLevels(instr: string): [number, number] {
  const m = /\\o\s+"(\d)-(\d)"/.exec(instr);
  return m ? [Number(m[1]), Number(m[2])] : [1, 9];
}
/** \n: the entries carry no page numbers (all levels, or a range like \n "1-1"). */
export const noPages = (instr: string) => /\\n(\s|$)/.test(instr);
/** A bookmark name the way Word makes one for a heading: _Toc and nine digits. */
export const tocName = () => `_Toc${String(Math.floor(100000000 + Math.random() * 899999999))}`;
/** The headings a table of contents lists, in order, with the bookmark each one carries (made when missing). */
export type TocHeading = { node: PNode; index: number; level: number; text: string; anchor: string; made: boolean };
/** The headings a table of contents lists: the accepted ones (accepted.ts acceptedHeadings: never one in a deleted row,
 *  never deleted words) at the levels its field asks for; `index`: the heading's place among all the document's
 *  headings now (what the PDF layout numbers them by). */
export function tocHeadings(heads: { index: number; node: PNode; level: number; text: string }[], instr: string, existing: (heading: PNode) => string | undefined): TocHeading[] {
  const [lo, hi] = tocLevels(instr);
  return heads.filter((h) => h.level >= lo && h.level <= hi).map((h) => { const had = existing(h.node) ?? h.node.attrs?.tocMark; return { node: h.node, index: h.index, level: h.level, text: h.text, anchor: had ?? tocName(), made: !had }; });
}
const xt = escText;
const xa = escAttr;
/** Word's table of contents: the content control, an optional title, one paragraph per entry with its link and page
 *  number, the field's code in the first and its end in a paragraph of its own. `style(level)` names "toc N". */
export function tocXml(entries: TocEntry[], instr: string, width: number, style: (level: number) => string, titleStyle: string, title: string, ins?: string): string {
  const tab = Math.round(width * 20);
  // put in while Track changes was on (`ins`: the revision's attributes): its runs and its paragraph marks inserted,
  // as Word tracks a table of contents it puts in (the runs inside a link: an insertion holds runs only)
  const I = (runs: string) => (ins ? `<w:ins ${ins}>${runs}</w:ins>` : runs), mark = ins ? `<w:rPr><w:ins ${ins}/></w:rPr>` : "";
  const begin = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${xt(instr)} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`;
  const bare = noPages(instr);
  const para = (e: TocEntry, i: number) => {
    const page = bare ? "" : e.anchor
      ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGEREF ${xa(e.anchor)} \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${xt(e.page || "1")}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`
      : `<w:r><w:t>${xt(e.page)}</w:t></w:r>`;
    const body = I(`<w:r><w:t xml:space="preserve">${xt(e.text)}</w:t></w:r>${bare ? "" : "<w:r><w:tab/></w:r>"}${page}`);
    return `<w:p><w:pPr><w:pStyle w:val="${style(e.level)}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${tab}"/></w:tabs>${mark}</w:pPr>${i === 0 ? I(begin) : ""}${e.anchor ? `<w:hyperlink w:anchor="${xa(e.anchor)}" w:history="1">${body}</w:hyperlink>` : body}</w:p>`;
  };
  const rows = entries.length ? entries.map(para).join("") : `<w:p>${mark ? `<w:pPr>${mark}</w:pPr>` : ""}${I(`${begin}<w:r><w:t>No headings yet.</w:t></w:r>`)}</w:p>`;
  const head = title ? `<w:p><w:pPr><w:pStyle w:val="${titleStyle}"/>${mark}</w:pPr>${I(`<w:r><w:t>${xt(title)}</w:t></w:r>`)}</w:p>` : "";
  return `<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${head}${rows}<w:p>${mark ? `<w:pPr>${mark}</w:pPr>` : ""}${I(`<w:r><w:fldChar w:fldCharType="end"/></w:r>`)}</w:p></w:sdtContent></w:sdt>`;
}

/** A table of contents for a document as it is now: its accepted headings (`accepted`: accepted.ts acceptedHeadings) (and the _Toc bookmark each one has from Word, found
 *  among its kept markers, else a new one) and each one's page from the PDF layout (`pages`, by heading). */
export function tocFor(accepted: { index: number; node: PNode; level: number; text: string }[], instr: string, islands: Record<string, string>, pages: number[]): { entries: TocEntry[]; heads: TocHeading[] } {
  const existing = (h: PNode) => { for (const c of h.content ?? []) if (c.type === "islandMark") { const m = /^<w:bookmarkStart\b[^>]*\bw:name="(_Toc\d+)"/.exec(islands[c.attrs?.id] ?? c.attrs?.xml ?? ""); if (m) return m[1]; } return undefined; };
  const heads = tocHeadings(accepted, instr, existing);
  return { heads, entries: heads.map((h) => ({ level: h.level, text: h.text, page: pages[h.index] && !noPages(instr) ? String(pages[h.index]) : "", anchor: h.anchor })) };
}
