// Bookmarks and cross-references. A bookmark (§17.13.6) is a start and an end marker with a name, kept in the editor
// as two zero-width marks; one added here carries its own XML with a placeholder id the writer numbers. A
// cross-reference is Word's REF field (the words a bookmark marks) or PAGEREF field (the page it's on; both §17.16.5),
// pointing at a bookmark the user named or at a heading's: the one Word gave it (_Toc…, _Ref…) or a new _Ref one.
// The field carries what it says now; Word refreshes it when it updates fields (F9, printing). No DOM: runs in Node too.
import type { PNode } from "./model.ts";
import { escAttr, escText } from "./ooxml.ts";
import { accepted, acceptedHeadings, gone, goneRow, pieceWords } from "./accepted.ts";
import { markerOf, rangeOf } from "./marker.ts";

/** A heading a cross-reference can point at: its place among all the headings, and the bookmark it already has. */
export type RefTarget = { index: number; level: number; text: string; mark?: string };
const MARK = /^<w:bookmarkStart\b[^>]*\bw:name="(_(?:Toc|Ref)\d+)"/;
/** The headings a cross-reference can point at: the accepted ones (accepted.ts acceptedHeadings: never one in a
 *  deleted row, never deleted words), each with its place among all the headings now and its bookmark. */
export function refTargets(doc: PNode, islands: Record<string, string>): RefTarget[] {
  return acceptedHeadings(doc, islands).map((h) => {
    let mark: string | undefined = h.node.attrs?.tocMark ?? undefined;
    for (const c of h.node.content ?? []) if (!mark && c.type === "islandMark") mark = MARK.exec(islands[c.attrs?.id] ?? c.attrs?.xml ?? "")?.[1];
    return { index: h.index, level: h.level, text: h.text, mark };
  });
}
/** A bookmark name the way Word makes one for a cross-reference: _Ref and nine digits. */
export const refName = () => `_Ref${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const xt = escText;
/** The field's runs: its code, then `shown` as its result until Word updates it (\h: a link to the bookmark). */
export const refXml = (kind: "text" | "page", name: string, shown: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${kind === "page" ? "PAGEREF" : "REF"} ${name} \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t xml:space="preserve">${xt(shown)}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
/** The island the editor holds a new cross-reference as. */
export const refIsland = (id: string, kind: "text" | "page", name: string, shown: string) =>
  ({ id, kind: "field", label: kind === "page" ? "PAGEREF field" : "REF field", text: shown || null, title: `${kind === "page" ? "PAGEREF" : "REF"} ${name} \\h`, xml: refXml(kind, name, shown) });

// ── bookmarks the user names ──
/** Word's rule for a name: a letter first, then letters, digits or _, 40 at most (a leading _ is Word's hidden kind). */
export const okMarkName = (s: string) => /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(s);
const xa = escAttr;
/** A new bookmark's two markers; `bm:<name>` stands for the number the writer gives it. */
export const markXml = (name: string) => ({ start: `<w:bookmarkStart w:id="bm:${xa(name)}" w:name="${xa(name)}"/>`, end: `<w:bookmarkEnd w:id="bm:${xa(name)}"/>` });
export { markerOf } from "./marker.ts";
/** A story's range markers (a bookmark's, a move's: marker.ts rangeOf) whose other half is gone: the ids of their islands. The editor never leaves one (a
 *  deleted half comes back where the deletion was: marker.ts keepBookmarks, as Word keeps a bookmark with the words
 *  left of it); a model changed some other way might, and the save leaves such a half out (a half alone is no bookmark
 *  to Word: docx-check.ts). The halves inside a kept piece's XML count as there. */
export function orphanMarks(content: PNode[], islands: Record<string, string>): Set<string> {
  const starts = new Map<string, string[]>(), ends = new Map<string, string[]>(), kept = { s: new Set<string>(), e: new Set<string>() };
  const walk = (n: PNode) => {
    const id = n.attrs?.id, xml = String(n.attrs?.xml || (typeof id === "string" ? islands[id] : "") || "");
    if (n.type === "islandMark") {
      const m = rangeOf(xml), k = m ? `${m.kind}:${m.id}` : "";
      if (m?.start) (starts.get(k) ?? starts.set(k, []).get(k)!).push(String(id));
      else if (m) (ends.get(k) ?? ends.set(k, []).get(k)!).push(String(id));
    } else if ((n.type === "island" || n.type === "islandBlock" || n.type === "toc") && xml) {
      for (const x of xml.matchAll(/<w:(bookmark|moveFromRange|moveToRange|perm)(Start|End)\b[^>]*?\bw:id="([^"]*)"/g)) (x[2] === "Start" ? kept.s : kept.e).add(`${x[1]}:${x[3]}`);
    }
    n.content?.forEach(walk);
  };
  content.forEach(walk);
  const out = new Set<string>();
  for (const [bid, ids] of starts) if (!ends.has(bid) && !kept.e.has(bid)) ids.forEach((i) => out.add(i));
  for (const [bid, ids] of ends) if (!starts.has(bid) && !kept.s.has(bid)) ids.forEach((i) => out.add(i));
  return out;
}
/** The content without those halves. */
export function withoutOrphanMarks(content: PNode[], islands: Record<string, string>): PNode[] {
  const gone = orphanMarks(content, islands);
  if (!gone.size) return content;
  const keep = (n: PNode): PNode => (n.content ? { ...n, content: n.content.filter((c) => !(c.type === "islandMark" && gone.has(String(c.attrs?.id)))).map(keep) } : n);
  return content.map(keep);
}
export type Bookmark = { name: string; text: string };
/** The bookmarks a reader sees in Word's Bookmark list (not Word's own hidden _ ones, unless `hidden`), with the words
 *  each marks. */
export function bookmarks(doc: PNode, islands: Record<string, string>, hidden = false): Bookmark[] {
  const open = new Map<string, { i: number; at: number }>(), out: Bookmark[] = [];
  let text = "";
  const walk = (n: PNode) => {
    if (n.type === "text") { if (!gone(n)) text += n.text ?? ""; return; }
    if (goneRow(n)) return; // (a deleted row's words: gone, as accepted)
    if (n.type === "islandMark") {
      const m = markerOf(islands[n.attrs?.id] ?? n.attrs?.xml ?? "");
      if (m?.start && m.name && (hidden || !m.name.startsWith("_"))) { open.set(m.id, { i: out.length, at: text.length }); out.push({ name: m.name, text: "" }); }
      else if (m?.end && open.has(m.id)) { const o = open.get(m.id)!; open.delete(m.id); out[o.i].text = text.slice(o.at).trim(); }
      return;
    }
    if (n.type === "island") { text += pieceWords(n); return; } // (a deleted field's words aren't the bookmark's)
    const block = n.type === "paragraph" || n.type === "heading";
    n.content?.forEach(walk);
    if (block) text += " ";
  };
  walk(doc);
  return out;
}

// ── updating cross-references, as Word's F9 does: each REF / PAGEREF field's result from where its bookmark is now ──
/** A REF or PAGEREF field's kind and bookmark, from its code (which may be split over several runs). */
export function refOf(xml: string): { kind: "text" | "page"; name: string } | null {
  const code = [...xml.matchAll(/<w:instrText\b[^>]*>([^<]*)<\/w:instrText>/g)].map((m) => m[1]).join("");
  const m = /^\s*(REF|PAGEREF)\s+("?)([^\s"\\]+)\2/i.exec(code);
  return m ? { kind: m[1].toUpperCase() === "PAGEREF" ? "page" : "text", name: m[3] } : null;
}
const RUN_WITH = (type: string) => new RegExp(`<w:r\\b[^>]*>(?:(?!<\\/w:r>)[\\s\\S])*?<w:fldChar\\b[^>]*w:fldCharType="${type}"[^>]*\\/>(?:(?!<\\/w:r>)[\\s\\S])*?<\\/w:r>`);
/** The field with a new result: what was between its separator and its end becomes one run in the first one's
 *  formatting. A field holding another field, or a tracked change, is left as it is (null). */
export function setRefResult(xml: string, shown: string): string | null {
  if ((xml.match(/w:fldCharType="begin"/g) ?? []).length !== 1 || /<w:(ins|del|moveFrom|moveTo)\b/.test(xml)) return null;
  const sep = RUN_WITH("separate").exec(xml), end = RUN_WITH("end").exec(xml);
  if (!sep || !end || end.index < sep.index) return null;
  const a = sep.index + sep[0].length, between = xml.slice(a, end.index);
  // the result's formatting: its first run with words (a comment reference's run doesn't count)
  const first = /<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:t\b[\s\S]*?<\/w:r>/.exec(between)?.[0] ?? "";
  const rPr = /rPrChange/.test(first) ? "" : /^<w:r\b[^>]*>(<w:rPr>[\s\S]*?<\/w:rPr>)/.exec(first)?.[1] ?? "";
  // what marks a place in the old result (a comment's range and reference, a bookmark, a permission range) stays:
  // the starts before the new result, the ends and references after it, so nothing they belong to is left dangling
  const starts = [...between.matchAll(/<w:(?:commentRangeStart|bookmarkStart|permStart)\b[^>]*\/>/g)].map((m) => m[0]).join("");
  const ends = [...between.matchAll(/<w:(?:commentRangeEnd|bookmarkEnd|permEnd)\b[^>]*\/>|<w:r\b[^>]*>(?:(?!<\/w:r>)[\s\S])*?<w:commentReference\b[^>]*\/>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g)].map((m) => m[0]).join("");
  return `${xml.slice(0, a)}${starts}<w:r>${rPr}<w:t xml:space="preserve">${xt(shown)}</w:t></w:r>${ends}${xml.slice(end.index)}`;
}
/** Every cross-reference whose result is out of date, by island id: its new words or page, and its new XML.
 *  `headingPages` / `markPages`: the PDF layout's (pdf-export.ts). */
export function refUpdates(doc: PNode, islands: Record<string, string>, headingPages: number[], markPages: Record<string, number>): Map<string, { text: string; xml: string }> {
  // a REF shows the words its bookmark marks (Word's _Toc one may cover less of the heading than it says now), as they
  // read with every change accepted (accepted.ts): a bookmark whose words are all deleted (or in a deleted row) gives
  // nothing, and the field is left as it was, never given the deleted words as live ones. Page numbers come from the
  // headings as they are (the PDF's count, pdf-export.ts).
  const acc = accepted({ doc, source: { islands } }).doc;
  const heads = refTargets(doc, islands), marks = bookmarks(acc, islands, true), out = new Map<string, { text: string; xml: string }>();
  const walk = (n: PNode) => {
    if (n.type === "island" && n.attrs?.kind === "field" && !gone(n)) { // (a deleted field goes on Accept all: left as it is)
      const xml = String(n.attrs.xml || islands[n.attrs.id] || ""), r = refOf(xml);
      if (r) {
        const h = heads.find((t) => t.mark === r.name), b = marks.find((m) => m.name === r.name);
        const page = markPages[r.name] ?? (h ? headingPages[h.index] : undefined);
        const words = b?.text || h?.text || undefined;
        const shown = r.kind === "text" ? words : page ? String(page) : undefined;
        const next = shown !== undefined && shown !== pieceWords(n) ? setRefResult(xml, shown) : null;
        if (next) out.set(String(n.attrs.id), { text: shown!, xml: next });
      }
    }
    n.content?.forEach(walk);
  };
  walk(doc);
  return out;
}
