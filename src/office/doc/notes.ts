// Footnotes and endnotes: what a note is in a document (a reference in the text, its words kept beside the document),
// how they're numbered, and the number formats Word uses (ECMA-376 Part 1 §17.11: footnotePr / endnotePr, numFmt,
// numStart; §17.18.59 ST_NumberFormat). Word's own defaults: footnotes 1, 2, 3; endnotes i, ii, iii. No DOM.
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { PNode } from "./model.ts";
import { gone, goneRow, pieceWords } from "./accepted-text.ts";

export type NoteKind = "footnote" | "endnote";
/** A note's words: blocks like the document's own. `id` is its w:id in the file (none for a note made here). */
/** `numbered`: its words carry its own number (Word's footnoteRef run: a copy of a note from the file), so the writer
 *  never adds one, as it doesn't to the file's own notes. */
export type DocNote = { nid: string; kind: NoteKind; id?: string; numbered?: boolean; content: PNode[] };
export type NoteFormat = { fmt: string; start: number };
export type NotePr = Record<NoteKind, NoteFormat>;
export const NOTE_DEFAULTS: NotePr = { footnote: { fmt: "decimal", start: 1 }, endnote: { fmt: "lowerRoman", start: 1 } };

const roman = (n: number) => [["m", 1000], ["cm", 900], ["d", 500], ["cd", 400], ["c", 100], ["xc", 90], ["l", 50], ["xl", 40], ["x", 10], ["ix", 9], ["v", 5], ["iv", 4], ["i", 1]].reduce((acc, [r, v]) => { while (n >= (v as number)) { acc += r; n -= v as number; } return acc; }, "");
const letters = (n: number) => { const k = Math.floor((n - 1) / 26) + 1; return String.fromCharCode(97 + ((n - 1) % 26)).repeat(k); }; // a … z, aa … zz (Word repeats the letter)
const SYMBOLS = ["*", "†", "‡", "§"];
/** A note's number as Word prints it in that format. */
export function noteLabel(n: number, fmt: string): string {
  switch (fmt) {
    case "lowerRoman": return roman(n);
    case "upperRoman": return roman(n).toUpperCase();
    case "lowerLetter": return letters(n);
    case "upperLetter": return letters(n).toUpperCase();
    case "chicago": { const k = Math.floor((n - 1) / 4) + 1; return SYMBOLS[(n - 1) % 4].repeat(k); }
    case "decimalZero": return n < 10 ? `0${n}` : String(n);
    default: return String(n);
  }
}
/** Each reference's number, in document order, per kind. */
export function noteNumbers(doc: PNode, pr: NotePr = NOTE_DEFAULTS, accepted = false): Map<string, string> {
  const out = new Map<string, string>(), count: Record<NoteKind, number> = { footnote: 0, endnote: 0 };
  const walk = (n: PNode) => {
    if (n.type === "noteRef" && n.attrs?.nid && !(accepted && deletedRef(n))) {
      const k: NoteKind = n.attrs.kind === "endnote" ? "endnote" : "footnote";
      out.set(String(n.attrs.nid), noteLabel(pr[k].start + count[k]++, pr[k].fmt));
    }
    n.content?.forEach(walk);
  };
  walk(doc);
  return out;
}
/** A reference a tracked deletion has taken out: gone in every view that shows the text as if all changes were accepted. */
const deletedRef = (n: PNode) => gone(n);
/** The notes the document refers to, in reference order: footnotes, then endnotes. `accepted`: as the text reads with
 *  every change accepted (the PDF, Markdown and text exports), so a note whose reference is deleted isn't there. */
export function notesInOrder(doc: PNode, notes: Record<string, DocNote>, accepted = false): DocNote[] {
  const seen: DocNote[] = [];
  const walk = (n: PNode) => { if (n.type === "noteRef" && notes[n.attrs?.nid] && !(accepted && deletedRef(n))) seen.push(notes[n.attrs!.nid]); n.content?.forEach(walk); };
  walk(doc);
  return [...seen.filter((n) => n.kind === "footnote"), ...seen.filter((n) => n.kind === "endnote")];
}
/** A note's words as one line of text. */
export const noteText = (n: DocNote) => {
  const t = (x: PNode): string => (x.type === "text" ? (gone(x) ? "" : x.text ?? "") : x.type === "island" ? pieceWords(x) : goneRow(x) ? "" : (x.content ?? []).map(t).join(x.type === "doc" ? "\n" : ""));
  return n.content.map(t).join(" ").trim();
};

/** Deleting a note: its reference comes out of the text as one step of the editor's history, and its words stay with
 *  the document's notes, unreferenced (nothing saves or prints them), so Undo brings back the note whole. */
export function noteRefDeletion(state: EditorState, nid: string): Transaction {
  const tr = state.tr;
  state.doc.descendants((n, pos) => { if (n.type.name === "noteRef" && n.attrs.nid === nid) tr.delete(tr.mapping.map(pos), tr.mapping.map(pos + n.nodeSize)); });
  return tr;
}
