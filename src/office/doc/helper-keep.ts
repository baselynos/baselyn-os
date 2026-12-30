// What the helper panel holds for one open document, by the file's address, for as long as the OS is open in this
// browser tab: switching to another document and back (the editor is made again), the Comments tab or the folded
// panel (side.tsx keeps the panel mounted, hidden) find the questions, answers, suggestions and a half-typed question
// as they were, and an answer that arrives meanwhile lands here. A suggestion's words (helper-edit.ts Passage) are
// followed through the edits made while its document is open; if the document comes back reading differently, they
// can't be, and the suggestion says its words have changed. No DOM.
import type { Node as PmNode } from "@tiptap/pm/model";
import type { Passage } from "./helper-edit.ts";

export type Kept<T> = { turns: T[]; q: string; withProject: boolean; seq: number; passages: Map<number, Passage>; doc: PmNode | null; on: Set<() => void> };
const KEPT = new Map<string, Kept<unknown>>();
const MOST = 24; // documents remembered; the one used longest ago goes first

/** The helper's work for the document at `loc` (made empty the first time). */
export function keptFor<T>(loc: string): Kept<T> {
  let k = KEPT.get(loc);
  if (k) KEPT.delete(loc);
  else k = { turns: [], q: "", withProject: false, seq: 0, passages: new Map(), doc: null, on: new Set() };
  KEPT.set(loc, k);
  while (KEPT.size > MOST) KEPT.delete(KEPT.keys().next().value!);
  return k as Kept<T>;
}
/** A change to it, and every panel showing it drawn again. */
export function keep<T>(k: Kept<T>, patch: Partial<Kept<T>>) { Object.assign(k, patch); for (const f of k.on) f(); }
/** Whether a document reads exactly as it did: the same words in the same places. */
export const sameText = (a: PmNode, b: PmNode) => a.eq(b) || (a.content.size === b.content.size && a.textBetween(0, a.content.size, "\n", "￼") === b.textBetween(0, b.content.size, "\n", "￼"));
/** The document opened in an editor (again): the suggestions' places hold only if it reads as it did when last seen. */
export function seen<T>(k: Kept<T>, doc: PmNode) {
  if (k.doc && !sameText(k.doc, doc)) k.passages.clear();
  k.doc = doc;
}
