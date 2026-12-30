// The words inside a text box. Word keeps a text box's paragraphs in w:txbxContent, once in the
// DrawingML shape (wps:txbx) and again in its VML fallback (v:textbox) for older readers; both copies are changed
// together. A box's words are edited here only when everything in it is something setBoxLines reads and writes back as
// it was (UNDERSTOOD); anything else (a table, a picture, a field, a link, a comment, a tracked change, a line break, a
// non-breaking or optional hyphen, a symbol, a tab to a position, a change of formatting…) leaves the box to Word:
// rewriting its words would lose it. No DOM.
import { all, isEl, kid, textOf, type X } from "../xml.ts";
import { escAttr, escText, parseAt, xmlOf } from "./ooxml.ts";

const BOX = /<w:txbxContent\b[^>]*>([\s\S]*?)<\/w:txbxContent>/g;
/** What a box's words are edited through: its paragraphs, each with the same paragraph properties (the first one's
 *  are written for every line), runs that all have the same formatting (the first one's is written for every run),
 *  holding words and tabs; a bookmark round all of it (kept round the new words: a cross-reference may point at one);
 *  Word's spelling marks (made again when Word checks it). Nothing else. */
export const UNDERSTOOD = { box: ["w:p"], para: ["w:pPr", "w:r", "w:bookmarkStart", "w:bookmarkEnd", "w:proofErr"], run: ["w:rPr", "w:t", "w:tab"] } as const;
const PARA = new Set<string>(UNDERSTOOD.para), RUN = new Set<string>(UNDERSTOOD.run);
// a property that is itself a tracked change, in a paragraph's or a run's properties (§17.13.5)
const CHANGE = /<w:(?:pPrChange|rPrChange|ins|del|moveFrom|moveTo)\b/;
/** One copy's lines, or null when it holds anything setBoxLines wouldn't write back as it was. */
function linesOf(inner: string): string[] | null {
  const paras = parseAt(`<r>${inner}</r>`).kids.filter((k): k is X => isEl(k) || !!k.trim());
  if (!paras.length || paras.some((p) => !isEl(p) || !UNDERSTOOD.box.includes(p.tag as "w:p"))) return null;
  let pPr: string | null = null, rPr: string | null = null;
  const lines: string[] = [];
  for (const [i, p] of paras.entries()) {
    let line = "", words = false, closed = false;
    for (const k of p.kids) {
      if (!isEl(k)) { if (k.trim()) return null; continue; }
      if (!PARA.has(k.tag)) return null;
      if (k.tag === "w:pPr") { const x = xmlOf(k); if (CHANGE.test(x) || (pPr !== null && pPr !== x)) return null; pPr = x; continue; }
      if (k.tag === "w:proofErr") continue;
      // a bookmark only round all the box's words: its start before the first line's, its end after the last's
      if (k.tag === "w:bookmarkStart") { if (i > 0 || words) return null; continue; }
      if (k.tag === "w:bookmarkEnd") { if (i < paras.length - 1) return null; closed = true; continue; }
      if (closed) return null;
      words = true;
      for (const c of k.kids) {
        if (!isEl(c)) { if (c.trim()) return null; continue; }
        if (!RUN.has(c.tag)) return null;
        if (c.tag === "w:rPr") { const x = xmlOf(c); if (CHANGE.test(x) || (rPr !== null && rPr !== x)) return null; rPr = x; }
        else line += c.tag === "w:t" ? textOf(c) : "\t";
      }
      if (!kid(k, "w:rPr") && rPr !== null && rPr !== "") return null;
      if (!kid(k, "w:rPr")) rPr ??= "";
    }
    if (pPr === null) pPr = "";
    else if (!kid(p, "w:pPr") && pPr !== "") return null;
    lines.push(line);
  }
  return lines;
}
/** The box's paragraphs as lines of text, or null when its words can't be edited here (UNDERSTOOD): both copies (the
 *  shape's and the fallback's) read so, and alike. */
export function boxLines(xml: string): string[] | null {
  const copies = [...xml.matchAll(BOX)].map((m) => linesOf(m[1]));
  if (!copies.length || copies.some((c) => !c || JSON.stringify(c) !== JSON.stringify(copies[0]))) return null;
  return copies[0];
}
const esc = escText;
/** A tracked change made here, for Word XML: `id` a placeholder the writer numbers (`rv:` ids, docx-write.ts). */
export type BoxRev = { id: string; author: string; date: string };
/** The box with new lines: each copy keeps its first paragraph's properties and its runs' formatting. With `rev`,
 *  the change is tracked inside the box, as Word tracks it there (§17.13.5): a line that changed keeps its old words,
 *  deleted, before its new ones, inserted; a line added or taken away inserts or deletes the paragraph mark before it.
 *  `was`: the box's lines before (boxLines), needed with `rev`. */
export function setBoxLines(xml: string, lines: string[], rev?: BoxRev, was?: string[]): string {
  return xml.replace(BOX, (whole, inner: string) => {
    const open = /^<w:txbxContent\b[^>]*>/.exec(whole)![0];
    const root = parseAt(`<r>${inner}</r>`), p = all(root, "w:p")[0];
    const pPrX = p ? kid(p, "w:pPr") : undefined, pPr = pPrX ? xmlOf(pPrX) : "";
    const rPr = all(root, "w:r").map((r) => kid(r, "w:rPr")).find(Boolean); // (every run's: boxLines)
    const r = rPr ? xmlOf(rPr) : "";
    const run = (l: string, del = false) => l.split("\t").map((t, i) => `${i ? "<w:tab/>" : ""}${t ? (del ? `<w:delText xml:space="preserve">${esc(t)}</w:delText>` : `<w:t xml:space="preserve">${esc(t)}</w:t>`) : ""}`).join("");
    // bookmarks in the box stay, around its new words (a cross-reference may point at one)
    const starts = [...inner.matchAll(/<w:bookmarkStart\b[^>]*\/>/g)].map((m) => m[0]).join(""), ends = [...inner.matchAll(/<w:bookmarkEnd\b[^>]*\/>/g)].map((m) => m[0]).join("");
    const ls = lines.length ? lines : [""];
    if (!rev || !was) return `${open}${ls.map((l, i) => `<w:p>${pPr}${i === 0 ? starts : ""}${l ? `<w:r>${r}${run(l)}</w:r>` : ""}${i === ls.length - 1 ? ends : ""}</w:p>`).join("")}</w:txbxContent>`;
    const a = `w:id="${rev.id}" w:author="${escAttr(rev.author)}" w:date="${escAttr(rev.date)}"`;
    // the paragraph mark of a line added (inserted) or taken away (deleted): in its pPr's rPr (§17.13.5.16, .14)
    const markPr = (tag: "ins" | "del") => {
      const x = pPrX ? xmlOf(pPrX) : "<w:pPr></w:pPr>";
      const mark = `<w:${tag} ${a}/>`;
      return /<w:rPr\b[^>]*\/>/.test(x) ? x.replace(/<w:rPr\b[^>]*\/>/, `<w:rPr>${mark}</w:rPr>`) : /<w:rPr\b[^>]*>/.test(x) ? x.replace(/(<w:rPr\b[^>]*>)/, `$1${mark}`) : x.replace(/<\/w:pPr>$|<w:pPr\/>$/, (m) => `${m === "<w:pPr/>" ? "<w:pPr>" : ""}<w:rPr>${mark}</w:rPr></w:pPr>`);
    };
    const n = Math.max(ls.length, was.length), paras: string[] = [];
    for (let i = 0; i < n; i++) {
      const o = i < was.length ? was[i] : null, w = i < ls.length ? ls[i] : null;
      const body = o === w ? (o ? `<w:r>${r}${run(o)}</w:r>` : "")
        : `${o ? `<w:del ${a}><w:r>${r}${run(o, true)}</w:r></w:del>` : ""}${w ? `<w:ins ${a}><w:r>${r}${run(w)}</w:r></w:ins>` : ""}`;
      // a line added after this one: this paragraph's mark is new (Enter at its end); one taken away: this paragraph's
      // mark goes (joined, the paragraphs after it end in the box's last mark, which stays)
      const next = i + 1 < n ? { o: i + 1 < was.length, w: i + 1 < ls.length } : null;
      const pp = next && !next.o ? markPr("ins") : next && !next.w ? markPr("del") : pPr;
      paras.push(`<w:p>${pp}${i === 0 ? starts : ""}${body}${i === n - 1 ? ends : ""}</w:p>`);
    }
    return `${open}${paras.join("")}</w:txbxContent>`;
  });
}
/** What a text box shows in the text: its words as Word last left them (inserted ones in, deleted ones out), one line
 *  per paragraph that has any. The importer reads a box's words so (docx-import.ts); an edit here sets them so. */
export function boxShown(xml: string): string {
  const m = BOX.exec(xml);
  BOX.lastIndex = 0;
  if (!m) return "";
  return all(parseAt(`<r>${m[1]}</r>`), "w:p").map((p) => all(p, "w:t").map(textOf).join("")).filter(Boolean).join("\n");
}
