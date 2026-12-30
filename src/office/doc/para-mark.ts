// A Word paragraph's mark, the ¶ at its end (ECMA-376 §17.3.1.29 rPr in pPr, §17.13.5.16/.20 its insertion or
// deletion, §17.6.17 the section it ends): what it holds is one list, read and written together wherever a mark moves
// (a split, a join, a paste, a decision). A paragraph is one editor node however many page breaks are in it (they're
// inline pieces of it: extensions.ts PageBreak), so its mark is in one place. No DOM.

/** What a paragraph's mark holds: its revision, its formatting and that formatting's change, the section it ends and
 *  that section's change and earlier sectPr. */
export const MARK_ATTRS = ["pIns", "pDel", "pMark", "markRpr", "sect", "pSect", "sectPr"] as const;
/** The mark's properties of a node's attributes (null for each it hasn't). */
export const markOf = (a: Record<string, any> | null | undefined) => Object.fromEntries(MARK_ATTRS.map((k) => [k, a?.[k] ?? null])) as Record<(typeof MARK_ATTRS)[number], any>;
/** The two paragraphs at `jn` one again, the first one's mark gone (the owner's own inserted mark taken out): the
 *  paragraph left is the second, its key, its properties and its mark, the first one's words before its own, as Word
 *  keeps the paragraph whose mark is left (its keep with next, its spacing…); a second one that can't take the first
 *  one's words (a code block's) takes only its mark across. Whether they were joined. */
export function joinIntoNext(tr: import("@tiptap/pm/state").Transaction, jn: number): boolean {
  const $j = tr.doc.resolve(jn), a = $j.nodeBefore, b = $j.nodeAfter;
  if (!a?.isTextblock || !b?.isTextblock) return false;
  try {
    const whole = b.type.validContent(a.content);
    tr.setNodeMarkup(jn - a.nodeSize, whole ? b.type : a.type, whole ? b.attrs : { ...a.attrs, ...markOf(b.attrs) });
    tr.join(jn);
    return true;
  } catch { return false; }
}
