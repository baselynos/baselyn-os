// The one test of whether a piece of the document's words is there once every change is accepted, and a text block's
// characters read that way. Every reader of the document's words (accepted.ts, and through it the table of contents,
// cross-references, the helper, the exports, the word count, find, dictation) asks here, on an editor node or on its
// JSON, so none decides for itself which words are deleted. Re-exported by accepted.ts. No DOM, no imports at run time.
import type { Node as PmNode } from "@tiptap/pm/model";

type AnyMark = { type: string | { name: string } };
/** Gone once every change is accepted: a tracked deletion (a move away too). */
export const gone = (n: { marks?: readonly AnyMark[] | null }): boolean => !!n.marks?.some((m) => (typeof m.type === "string" ? m.type : m.type.name) === "deletion");

type AnyNode = { type: string | { name: string }; attrs?: Record<string, any> | null };
/** The words a kept piece shows (a field's result, a symbol, a text box's lines, a kept table's), as they read with
 *  every change accepted: none when the piece itself is deleted. The one way any reader takes them. */
export const pieceWords = (n: AnyNode & { marks?: readonly AnyMark[] | null }): string => (gone(n) ? "" : String(n.attrs?.text ?? ""));
/** A table row gone once every change is accepted: a tracked row deletion (§17.13.5.14), its words with it. */
export const goneRow = (n: AnyNode): boolean => (typeof n.type === "string" ? n.type : n.type.name) === "tableRow" && n.attrs?.rRev?.kind === "del";

/** A text block's characters as they read with every change accepted, offset for offset: deleted words, and pieces that
 *  aren't words (a field, a picture, a marker), as U+FFFC, so a match found in it never takes in deleted words and
 *  every offset is still the block's own (find and replace: extensions.ts). */
export function acceptedChars(block: PmNode): string {
  let s = "";
  block.forEach((c) => { s += c.isText && !gone(c) ? c.text! : "￼".repeat(c.nodeSize); });
  return s;
}
